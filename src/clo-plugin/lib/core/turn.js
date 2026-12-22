// The own runtime's main turn: one non-streaming request with no tools to the provider the client was built for. The
// client's adapter builds the body; the OpenRouter one is byte for byte what it was before the provider layer. The
// content-policy markers are checked on the exact system string sent. A reply reaches the exit only through collect(),
// once, as the whole text; nothing is posted from here. Provider text never reaches a log, an Error or the ledger.
import { checkSentinels } from './contentPolicy.js';
import { estimateTokens } from './context.js';
import { IMAGE_NOTE_NONE, IMAGE_TOKENS, imageListOf, readImageNote as readImageNoteFile, sentImagesOf } from './images.js';
import { openrouterAdapter } from './providers/openrouterAdapter.js';
import { SEARCH_PERPLEXITY } from './providers/searchRegistry.js';
import { readSearchNote as readNoteFile, replyForExit, SOURCE_MARKER_NOTE, wantsSourceMarker } from './search.js';

// An optional reply this close to the passive window's end would be paid for and then cut off.
const MIN_OPTIONAL_TURN_MS = 15000;
// Room left after the model call for the exit to post the reply inside the passive window.
const DELIVERY_RESERVE_MS = 15000;
// Her own lines in the recent list. A member cannot take this label: display names containing it are rejected and
// member lines are labelled with U codes.
export const OWN_LABEL = '可洛';
// The silent tokens the exit treats as no reply. Kept in step with the exit's own pattern.
const SILENT = /^[\s\p{P}\p{S}]*(?:NO_REPLY|HEARTBEAT_OK|ANNOUNCE_SKIP|REPLY_SKIP)[\s\p{P}\p{S}]*$/iu;

const shanghaiTime = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function stamp(ms) {
  const p = Object.fromEntries(shanghaiTime.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

// Crisis is a routing state only, so the model sees it as an addressed turn.
export function frameLine(turn) {
  const cls = turn.cls === 'crisis' ? 'addressed' : turn.cls;
  return `[clo-turn class=${cls} time=${stamp(turn.msgTs ?? turn.receivedAt)} Asia/Shanghai]`;
}

// Line 1 is the frame. Everything else is one JSON object, so member text cannot start a line or fake a frame.
// History labels are pseudonyms or speaker labels from the gate, never raw IDs.
// A turn that searched also carries search: { status, items } (docs/search-contract.md section 6). Its items are the
// material and the queries that went out, never a URL or a source name: the program writes the source line itself.
// Without a search the key is absent, so such a turn sends the bytes it always did. The same for images: where each
// picture of the message came from and whether she can see it, never an address (images.js).
export function renderUserMessage(turn) {
  const recent = (turn.history ?? []).map((h) => ({
    who: h.own === true ? OWN_LABEL : String(h.sender ?? ''),
    text: String(h.body ?? ''),
  }));
  const speaker = turn.speakerLabel ?? turn.senderLabel ?? null;
  const message = { recent, speaker, text: String(turn.text ?? '') };
  if (Array.isArray(turn.images) && turn.images.length > 0) message.images = imageListOf(turn.images);
  if (turn.search && typeof turn.search === 'object') message.search = searchMaterial(turn.search);
  return `${frameLine(turn)}\n${JSON.stringify(message)}`;
}

// Only the fields the notes describe, as strings.
function searchMaterial(search) {
  const items = (Array.isArray(search.items) ? search.items : []).map((i) => {
    const out = { status: String(i?.status ?? 'failed') };
    if (typeof i?.query === 'string') out.query = i.query;
    if (out.status === 'ok' && typeof i?.text === 'string') out.text = i.text;
    return out;
  });
  return { status: String(search.status ?? 'failed'), items };
}

// note: the search notes and the picture notes, for a turn that has either. Left out, the body is what it always was.
// Exported so the Anthropic probe sends the body the bot builds, not a copy of it.
// webSearch: { maxUses } on a turn with inline searches claimed (anthropic-web-search); only the Anthropic adapter
// takes it.
export function turnBodyFor(adapter, eff, system, turn, note = null, webSearch = null) {
  const { primary } = eff.models;
  const images = sentImagesOf(turn.images).map(({ mediaType, data }) => ({ mediaType, data }));
  return adapter.turnBody({
    model: primary.id, effort: primary.effort, maxTokens: primary.maxTokens, system, user: renderUserMessage(turn), ...(note ? { systemNote: note } : {}),
    ...(webSearch ? { webSearch } : {}), ...(images.length > 0 ? { images } : {}),
  });
}
const turnBodyOf = turnBodyFor;

// The OpenRouter request, as the goldens and the Q5 probe build it.
export function buildTurnRequest(eff, system, turn) {
  return turnBodyOf(openrouterAdapter, eff, system, turn);
}

const failed = (usage, inline = undefined) => ({ started: true, hostError: true, aborted: false, usage, ...(inline ? { inlineSearch: inline } : {}) });

// What the gate settles a turn's inline searches by (anthropic-web-search). used: the searches billed, null when that
// cannot be read (the claims then stay counted at their holds). queries: what the model searched for, for the gate's
// after-the-fact check only; never logged. failed: searches the search service failed. cited: source names.
function inlineOf(r, offered) {
  if (!offered) return undefined;
  const w = r?.webSearch ?? null;
  if (r?.kind === 'not_sent') return { used: 0, queries: [], failed: 0, results: 0, cited: [] };
  if (!w) return { used: r?.usage ? 0 : null, queries: [], failed: 0, results: 0, cited: [] };
  const used = w.requests ?? (w.calls === 0 && r.usage ? 0 : null);
  return { used, queries: w.queries, failed: w.failed, results: w.results, cited: w.cited };
}

// Statuses a request with pictures can be turned away with for what the pictures are.
const IMAGE_REJECT_STATUS = new Set([400, 413, 422]);
// A request with pictures the provider turned away before it ran: 'explicit' when the error names a picture as the
// cause, 'unclear' when it only may be one. Null for anything else, a Key or credit limit first of all.
function imageRejectionOf(r, sent) {
  if (sent === 0 || r.kind !== 'error' || r.reason !== 'http' || r.usage || r.info?.limitSource) return null;
  if (r.imageError === true) return 'explicit';
  return IMAGE_REJECT_STATUS.has(r.status) ? 'unclear' : null;
}

// readSearchNote(eff): the search notes; by default persona/search-notes.zh.md beside the decision prompt.
// [label](http...) -> label, for the inline search's replies only. A link with an empty label is left whole for the exit.
const MD_WEB_LINK = /!?\[([^\]\n]+)\]\(\s*https?:\/\/[^)\s]+(?:\s+"[^"\n]*")?\s*\)/gu;
export function unlinked(text) {
  return String(text).replace(MD_WEB_LINK, (_m, label) => label);
}

export function createTurnRunner({ client, getEffective, readSystemPrompt, getExit, log = () => {}, now = Date.now, ledger = null, addAlert = null, beforeRetry = null, readSearchNote = readNoteFile, readImageNote = readImageNoteFile }) {
  const alert = (kind, data) => {
    try {
      addAlert?.(kind, data);
    } catch {
      // An alert that cannot be written must not change how the turn ends.
    }
  };
  const providerOk = () => {
    try {
      ledger?.noteProviderOk();
    } catch {
      log('ledger_error', { reason: 'provider_ok' });
    }
  };
  const providerError = (data) => {
    try {
      ledger?.noteProviderError(data);
    } catch {
      log('ledger_error', { reason: 'provider_error' });
    }
  };

  // The adapter of the provider the client sends to. A client without one is an OpenRouter client.
  const adapter = client?.adapter ?? openrouterAdapter;

  // reserveRetry: the gate's second hold for the client's one connect retry (gate.js reserveRetryHold), asked after
  // beforeRetry agrees; the retry goes only when both say true. Without it, beforeRetry alone decides, as for a runner
  // used outside the gate.
  return async function dispatchTurn(turn, { signal, reserveRetry = null } = {}) {
    const started = now();
    const { eventKey } = turn;
    // A standalone owner command needs no model: the exit acknowledges it.
    if (turn.cls === 'command') return { started: true, hostError: false, aborted: false, usage: null };

    // A required turn may carry a message from someone in danger, which only the gate can tell, so it tries while any time is left.
    const remaining = turn.deadlineAt - started;
    if (remaining <= (turn.required === false ? MIN_OPTIONAL_TURN_MS : 0)) {
      log('turn_expired', { eventKey, tier: turn.tier });
      return { started: false, reason: 'expired_before_dispatch' };
    }

    let eff;
    try {
      eff = getEffective();
    } catch {
      eff = null;
    }
    const primary = eff?.models?.primary;
    // Only a concrete model under the provider's own id rule: on OpenRouter an anthropic/ model with no router, no
    // :suffix variant and no ~ alias; on Anthropic a 5.x Fable, Opus, Sonnet or Haiku id with no alias and no date. An
    // Anthropic id that is not in the model table (modelLines.js) is then refused by the adapter, as a bad effort is.
    if (!primary || typeof primary.id !== 'string' || !adapter.idRule.test(primary.id)) {
      log('turn_refused', { eventKey, reason: 'model' });
      return { started: false, reason: 'model' };
    }

    // The markers are read on the very string that goes into the request. A checker that fails counts as missing.
    // A turn with search material sends the search notes too. Without them the material would contradict the
    // system prompt, so the turn goes on as one without search: no material, no source line.
    let shown = turn;
    let note = null;
    // anthropic-web-search: the turn offers the web_search tool, with its own notes. Without them the tool is not
    // offered: the turn goes on as one without search, and the gate gives the claims back.
    let webSearch = null;
    if (Number.isInteger(turn.inlineSearch?.maxUses) && turn.inlineSearch.maxUses > 0) {
      try {
        note = readSearchNote(eff, { inline: true });
      } catch {
        note = null;
      }
      if (!note) log('search_note_missing', { eventKey });
      else webSearch = { maxUses: turn.inlineSearch.maxUses };
    } else if (turn.search) {
      try {
        note = readSearchNote(eff);
      } catch {
        note = null;
      }
      if (!note) {
        log('search_note_missing', { eventKey });
        shown = { ...turn, search: undefined, searchSources: [] };
      } else if (wantsSourceMarker(turn)) {
        // perplexity-search material that is ok: the model marks a reply that used it (search.js). Sonar never sees this.
        note = `${note}\n${SOURCE_MARKER_NOTE}`;
      }
    }

    // Pictures: the message has some (turn.images), or could have had (turn.imagesOn). The notes join the search notes in
    // the one block after the cached prompt. Without the notes file the pictures would contradict the system prompt, so
    // the turn goes on as one without.
    const pictures = Array.isArray(turn.images) ? turn.images : [];
    if (pictures.length > 0) {
      let imageNote = null;
      try {
        imageNote = readImageNote(eff);
      } catch {
        log('image_note_missing', { eventKey });
      }
      if (imageNote) note = note ? `${note}\n\n${imageNote}` : imageNote;
      else shown = { ...shown, images: [] };
    } else if (turn.imagesOn === true) {
      note = note ? `${note}\n\n${IMAGE_NOTE_NONE}` : IMAGE_NOTE_NONE;
    }

    let system = null;
    let body = null;
    let check;
    let estimate = 0;
    try {
      system = readSystemPrompt();
      // The deliberately high estimate, with each picture at the most one can take. A picture that does not fit is left
      // out, the last one first: a long talk around her must not cost the person their answer.
      for (;;) {
        body = turnBodyOf(adapter, eff, system, shown, note, webSearch);
        estimate = estimateTokens(adapter.systemTextOf(body)) + estimateTokens(adapter.userTextOf(body)) + sentImagesOf(shown.images).length * IMAGE_TOKENS;
        const last = sentImagesOf(shown.images).at(-1);
        if (estimate <= primary.contextTokens || !last) break;
        log('image_left_out', { eventKey, reason: 'input_bound', count: estimate });
        shown = { ...shown, images: shown.images.map((i) => (i === last ? { from: i.from, status: 'over' } : i)) };
      }
      check = checkSentinels(adapter.systemTextOf(body), eff.contentPolicy.version);
    } catch {
      check = { ok: false, reason: 'unreadable' };
    }
    // A readable prompt the adapter would not build a request around (an effort or a token limit its provider does not
    // take) is a configuration fault, not a missing marker.
    if (body === null && typeof system === 'string' && system !== '') {
      log('turn_refused', { eventKey, reason: 'request' });
      return { started: false, reason: 'model' };
    }
    if (!check.ok) {
      alert('policy_sentinel', { reason: check.reason });
      log('policy_sentinel', { eventKey, reason: check.reason });
      return { started: false, reason: 'policy_sentinel' };
    }

    // The OpenClaw host used to bound input by its own count. Here the estimate above decides, before anything is sent.
    if (estimate > primary.contextTokens) {
      log('turn_refused', { eventKey, reason: 'input_bound', count: estimate });
      return { started: false, reason: 'input_bound' };
    }

    // The call is cut off in time for the reply, or the failure line, to be posted. A required turn too close to the end
    // still tries.
    const turnLimitAt = started + eff.timeouts.turnSeconds * 1000;
    let abortAt = Math.min(turnLimitAt, turn.deadlineAt - DELIVERY_RESERVE_MS);
    if (abortAt <= started) abortAt = turn.deadlineAt;

    const sentImages = sentImagesOf(shown.images).length;
    log('turn_start', { eventKey, groupKey: turn.groupKey, tier: turn.tier, ...(sentImages > 0 ? { kind: 'images', count: sentImages } : {}) });
    let r;
    try {
      const mayRetry = beforeRetry || reserveRetry
        ? { beforeRetry: async () => (!beforeRetry || (await beforeRetry(turn)) === true) && (!reserveRetry || (await reserveRetry()) === true) }
        : {};
      r = await client.post(body, { signal, deadlineAt: abortAt, ...mayRetry });
    } catch {
      // The client does not throw. If it ever does, whether a request left is unknown, so the turn counts as having run.
      log('turn_model', { eventKey, kind: 'error', reason: 'client_error', durationMs: now() - started });
      return failed(null);
    }

    const { usage } = r;
    log('turn_model', {
      eventKey, kind: r.kind, reason: r.reason, status: r.status, model: usage?.model ?? null, durationMs: now() - started,
      error_type: r.info?.error_type, provider_name: r.info?.provider_name ?? r.servedBy ?? undefined, provider_code: r.info?.provider_code,
    });
    // Numbers only, in the line the Q5 tooling reads.
    if (usage) {
      log('turn_usage', {
        eventKey, inputTokens: usage.input, outputTokens: usage.output, cacheReadTokens: usage.cacheRead, cacheWriteTokens: usage.cacheWrite,
        model: usage.model, durationMs: now() - started,
      });
    }

    const inline = inlineOf(r, webSearch !== null);
    if (inline && r.webSearch) {
      // Counts only: never a query, a result or a source name.
      log('search_inline', {
        eventKey, calls: r.webSearch.calls, requests: r.webSearch.requests, failed: r.webSearch.failed, errors: r.webSearch.errors.length,
        results: r.webSearch.results, count: r.webSearch.cited.length, shape: r.webSearch.shape,
      });
    }
    if (r.kind === 'not_sent') {
      // Nothing left this machine, so the hold can go back. A connection that keeps failing still counts as a failure.
      if (r.reason !== 'unavailable') providerError({ httpStatus: null, limitSource: null });
      return { started: false, reason: r.reason === 'unavailable' ? 'unavailable' : 'not_sent', ...(inline ? { inlineSearch: inline } : {}) };
    }
    // Only the caller's signal is an abort: a stop or a shutdown, after which nothing is posted for this turn.
    if (r.kind === 'aborted') return { started: true, hostError: false, aborted: true, usage, ...(inline ? { inlineSearch: inline } : {}) };

    // A request turned away over its pictures says nothing about the provider's health: it is no strike toward the
    // failure pause, and the gate settles it at nothing (user's decision, 2026-12-22).
    const imageRejected = imageRejectionOf(r, sentImages);
    if (imageRejected) return { ...failed(usage, inline), imageRejected };
    // Nor does a moderation refusal of a request with pictures: one person's picture must not pause every group.
    if (r.reason === 'moderation' && sentImages > 0) return failed(usage, inline);

    switch (r.reason) {
      case 'http':
      case 'moderation':
      case 'provider_error':
        providerError({ httpStatus: r.status ?? null, limitSource: r.info?.limitSource ?? null });
        return failed(usage, inline);
      case 'timeout':
        // This call's own deadline: a failed turn, so a required one still gets the failure line in the time kept for
        // it. The provider is blamed only when it had the whole turnSeconds; a cut made early to keep the passive
        // window says nothing about it.
        if (abortAt >= turnLimitAt) providerError({ httpStatus: null, limitSource: null });
        return failed(usage, inline);
      case 'bad_body':
      case 'no_choice':
      case 'finish_error':
      case 'network':
        providerError({ httpStatus: r.status ?? null, limitSource: null });
        return failed(usage, inline);
      case 'model_mismatch':
        // No silent swap to another model: nothing it wrote is used.
        alert('model_mismatch', {});
        providerError({ httpStatus: r.status ?? null, limitSource: null });
        return failed(usage, inline);
      default:
        break;
    }
    // The provider answered. A refusal, a tool call or another odd ending is the model's, not a provider failure.
    providerOk();
    if (r.kind !== 'ok') return failed(usage, inline);

    const content = r.message?.content;
    // Empty text may be a refusal too.
    if (typeof content !== 'string' || !content.trim()) return failed(usage, inline);
    // The source marker comes out first, on every turn and every provider, so it reaches neither the exit nor QQ; what
    // decides the source line is replyForExit's (search.js). A reply that was the marker alone is an empty reply.
    // An inline search's sources are the ones the reply cites, as the response's citations name them: the line goes on
    // when the reply cites at least one (decision of 2026-12-20, names only).
    const exitTurn = inline ? { ...shown, search: { status: inline.cited.length > 0 ? 'ok' : 'none', items: [] }, searchSources: inline.cited } : shown;
    // On a turn that offered the inline search, a Markdown link the model wrote keeps its label and loses its address
    // (2026-12-21: links to the pages it read showed up as "名称 [链接已移除]"). The source line names the sites. A bare
    // URL is left for the exit, which removes it as before.
    const reply = replyForExit(inline ? unlinked(content) : content, exitTurn);
    if (inline) {
      log('turn_source', { eventKey, state: reply.sourceLine ? 'used' : 'not_used', reason: 'citations' });
    } else if (reply.marker || shown.searchProvider === SEARCH_PERPLEXITY) {
      // Whether the source line went on, and whether the marker was there: in the log's own keys, never the text.
      log('turn_source', { eventKey, state: reply.sourceLine ? 'used' : 'not_used', reason: reply.marker ? 'marker' : 'no_marker' });
    }
    if (!reply.body.trim()) return failed(usage, inline);
    if (SILENT.test(reply.body.trim())) return { started: true, hostError: false, aborted: false, usage, ...(inline ? { inlineSearch: inline } : {}) };
    if (r.finishReason === 'length') log('turn_length', { eventKey, reason: 'length' });
    // With material, the program's source line goes on the end (decision D2), and the exit checks the whole text.
    getExit().collect(turn.turnId, { text: reply.text, isError: false }, { kind: 'final' });
    return { started: true, hostError: false, aborted: false, usage, ...(inline ? { inlineSearch: inline } : {}) };
  };
}
