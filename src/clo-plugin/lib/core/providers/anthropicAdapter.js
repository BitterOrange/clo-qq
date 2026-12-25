// The Anthropic Messages API, as an adapter for modelChat.js. Raw HTTP, no SDK. Pure: no fetch, no cost, no pause.
// The request carries only whitelisted fields: never stream, fallbacks, beta headers, speed, inference_geo, metadata,
// tool_choice or sampling parameters, and no tools but one: Anthropic's server-side web_search, on a turn the gate has
// claimed inline searches for (search provider anthropic-web-search; user's decision, 2026-12-20). Provider text never leaves: error messages, request ids, stop details,
// thinking text and tool bodies stay here; only short scalars come out. docs/provider-contract.md section 3.2.
// Facts marked unverified there are assumptions until the paid probe has seen the real API.
import { DECISION_OFF_EFFORT, modelRow } from './modelLines.js';
import { ANTHROPIC_VERSION, blocksText, MODEL_ID_RULES, noteBlocks, userContent, userContentText } from './registry.js';
import { hostLabel, hostOf, siteNameOf, sourceOf, takeWebLinks } from './searchAdapter.js';
import { SEARCH_INLINE_TOOL } from './searchRegistry.js';

// The server tools an inline search may bring into a response: web_search itself, and the code execution that runs it
// with dynamic filtering (web_search_20260209 and later). Any other server tool, or any client tool, fails the turn.
const CODE_TOOLS = new Set(['code_execution', 'bash_code_execution', 'text_editor_code_execution']);
const INLINE_SERVER_TOOLS = new Set(['web_search', ...CODE_TOOLS]);
const CODE_RESULT_BLOCKS = new Set([...CODE_TOOLS].map((name) => `${name}_tool_result`));
const INLINE_RESULT_BLOCKS = new Set(['web_search_tool_result', ...CODE_RESULT_BLOCKS]);
// The content type of a code run's result when the code called web search: the API sends it in place of
// code_execution_result, with the output encrypted (documented, not seen in a real response).
const ENCRYPTED_CODE_RESULT = 'encrypted_code_execution_result';
// At most this many cited source names leave the adapter.
const MAX_CITED = 3;
// The error codes a web search result can carry that say the search service failed (the rest are about the request).
const SEARCH_FAILURE_CODES = new Set(['unavailable', 'too_many_requests']);

const MAX_STRING = 128;
// Matched on error.message, which itself never leaves this module. Unverified wording.
const CREDITS_PREFIX = 'Your credit balance is too low';
const SPEND_LIMIT_PREFIX = 'You have reached your specified';
// The tier cap's 429. Where the code sits in the body is unverified, so each plausible place is read.
const SPEND_LIMIT_CODE = 'enforced_spend_limit_reached';

// The error codes that say a picture itself was refused (error.details.error_code; documented, not seen yet).
const IMAGE_ERROR_CODES = new Set(['media_processing_failed', 'image_dimensions_too_large']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const shortString = (v) => (typeof v === 'string' && v.length <= MAX_STRING && /^[\w./:@-]+$/.test(v) ? v : null);
const isCount = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const absent = (v) => v === undefined || v === null;
// A count as it is, absent or null as 0, anything else unreadable. Never read as 0: that would settle billed tokens
// below their hold for good.
const optionalCount = (v) => (absent(v) ? 0 : isCount(v) ? v : null);

const result = (kind, reason, over = {}) => ({ kind, reason, status: null, message: null, finishReason: null, usage: null, info: null, ...over });
const infoOf = (status, errorType = null, limitSource = null) => ({ status, error_type: errorType, provider_name: null, provider_code: null, limitSource });

// The written cache tokens: the five-minute part, and the one-hour part or null when the split is unknown (cost.js
// then prices all of it at the one-hour rate and flags it). Null for cacheWrite when nothing can be read.
function cacheWrites(usage) {
  const total = usage.cache_creation_input_tokens;
  const split = usage.cache_creation;
  if (isObj(split)) {
    const m5 = split.ephemeral_5m_input_tokens;
    const h1 = split.ephemeral_1h_input_tokens;
    if (isCount(m5) && isCount(h1) && (absent(total) || total === m5 + h1)) return { cacheWrite: m5, cacheWrite1h: h1 };
  }
  if (isCount(total)) return { cacheWrite: total, cacheWrite1h: null };
  // A split that is there but cannot be read, with no total beside it, may hide real writes: nothing is read as 0.
  if (absent(total) && absent(split)) return { cacheWrite: 0, cacheWrite1h: null };
  return { cacheWrite: null, cacheWrite1h: null };
}

// Nothing is subtracted: input_tokens already excludes the cache tokens, and output_tokens includes thinking.
// cacheWrite1h, geo and speed are always set, to a value or to null: cost.js reads an absent field as "this provider
// has no such field". The usage field names inference_geo and speed are unverified.
export function mapUsage(usage, model) {
  if (!isObj(usage)) return null;
  return {
    input: isCount(usage.input_tokens) ? usage.input_tokens : null,
    output: isCount(usage.output_tokens) ? usage.output_tokens : null,
    cacheRead: optionalCount(usage.cache_read_input_tokens),
    ...cacheWrites(usage),
    costUsd: null,
    model: shortString(model),
    geo: shortString(usage.inference_geo) ?? null,
    speed: shortString(usage.speed) ?? null,
  };
}

function limitSourceOf(status, error) {
  const type = error?.type;
  const message = typeof error?.message === 'string' ? error.message : '';
  if (status === 402 || type === 'billing_error') return 'anthropic_credits';
  if (status === 400 && message.startsWith(CREDITS_PREFIX)) return 'anthropic_credits';
  if (status === 400 && message.startsWith(SPEND_LIMIT_PREFIX)) return 'anthropic_spend_limit';
  if (status === 429 && [error?.details?.error_code, error?.error_code, error?.code].includes(SPEND_LIMIT_CODE)) return 'anthropic_spend_limit';
  // Region, identity or access. Never a refusal: refusals come as a 200 with stop_reason refusal.
  if (status === 403) return 'anthropic_permission';
  return null;
}

// A non-2xx, or a 2xx carrying an error. The body is {type: 'error', error: {type, message}, request_id}; message and
// request_id are matched or ignored here and never returned.
function parseError(status, parsed) {
  const error = isObj(parsed) && isObj(parsed.error) ? parsed.error : null;
  const ok = status >= 200 && status <= 299;
  return result('error', ok ? 'provider_error' : 'http', {
    status,
    info: infoOf(status, shortString(error?.type), limitSourceOf(status, error)),
    usage: isObj(parsed) ? mapUsage(parsed.usage, parsed.model) : null,
    // Only when the error names a picture as the cause, so every other result keeps its fixed keys.
    ...(IMAGE_ERROR_CODES.has(error?.details?.error_code) ? { imageError: true } : {}),
  });
}

const FINISH = { end_turn: 'stop', max_tokens: 'length', refusal: 'refusal', tool_use: 'tool_use', pause_turn: 'pause_turn' };

const isServerTool = (b) => b?.type === 'server_tool_use';
const isServerResult = (b) => typeof b?.type === 'string' && (INLINE_RESULT_BLOCKS.has(b.type) || b.type.endsWith('_tool_result'));
// A call made from inside a code run, and its result, carry a caller that is not the direct one (the documented
// default is { type: 'direct' }). With dynamic filtering every search is such a call.
const isNested = (b) => isObj(b?.caller) && typeof b.caller.type === 'string' && b.caller.type !== 'direct';
// A code run that ended badly: an error object, or a return code that is not 0. The return code sits in the same
// field of the plain result and of the encrypted one. stdout and encrypted_stdout are never read. stderr is read in
// one place, codeErrOf below, and only to pick one of this module's own fixed codes.
const codeRunFailed = (b) => isObj(b?.content) && (typeof b.content.error_code === 'string' || (Number.isInteger(b.content.return_code) && b.content.return_code !== 0));

// Why a failed code run failed, as one of the fixed codes below and nothing else (a development-time choice of
// 2026-12-24, not confirmed by the owner: every real response so far had a first run end with return code 1 and the
// log could not say why). Only these constants ever leave: never a piece of stderr, and never its length.
//   tool      an error object in place of a result (timeout when its documented code says the run ran out of time)
//   empty     a return code that is not 0 and no stderr
//   timeout, max_uses, or one of PY_ERRORS: read off the last non-empty line of stderr, which in a Python traceback
//             names the exception: the class at the very start of the line, after its module path if it has one
//             (json.decoder.JSONDecodeError), followed by ":" or the end of the line
//   other     anything else, a stderr that is not a string included
// What a run that hit the search limit writes to stderr is not documented. The one documented string is the search
// error code max_uses_exceeded, so that exact word on the last line is the only marker taken for it; a limit that
// shows up in other words is filed under its exception class or as other.
const PY_ERRORS = Object.freeze([
  'KeyError', 'TypeError', 'AttributeError', 'IndexError', 'ValueError', 'JSONDecodeError', 'NameError', 'SyntaxError', 'ImportError',
  'ModuleNotFoundError', 'RuntimeError', 'ConnectionError', 'URLError', 'OSError', 'AssertionError', 'UnicodeDecodeError',
]);
// Every code codeErrOf can give, for the table clo why reads them out by (src/cli/reasons.mjs).
export const CODE_ERR_CODES = Object.freeze(['timeout', 'max_uses', 'tool', 'empty', 'other', ...PY_ERRORS]);
const PY_TIMEOUTS = new Set(['TimeoutError', 'TimeoutExpired']);
const CODE_TIMEOUT_ERROR = 'execution_time_exceeded';
const MAX_USES_MARK = /(?<![A-Za-z0-9_])max_uses_exceeded(?![A-Za-z0-9_])/;
const PY_LAST_LINE = /^(?:[A-Za-z_][A-Za-z0-9_]{0,40}\.){0,6}([A-Za-z_][A-Za-z0-9_]{0,40})(?::|$)/;
// Only this much of the end of stderr is looked at, whatever its size.
const STDERR_TAIL = 4096;
function codeErrOf(result) {
  if (typeof result.error_code === 'string') return result.error_code === CODE_TIMEOUT_ERROR ? 'timeout' : 'tool';
  const { stderr } = result;
  if (absent(stderr)) return 'empty';
  if (typeof stderr !== 'string') return 'other';
  const lines = stderr.slice(-STDERR_TAIL).split(/\r?\n/);
  let at = lines.length - 1;
  while (at >= 0 && lines[at].trim() === '') at -= 1;
  if (at < 0) return stderr.length > STDERR_TAIL ? 'other' : 'empty';
  // The first line of the tail may have lost its beginning to the cut, and then nothing starts where it seems to.
  if (at === 0 && stderr.length > STDERR_TAIL) return 'other';
  const line = lines[at].trim();
  if (MAX_USES_MARK.test(line)) return 'max_uses';
  const name = PY_LAST_LINE.exec(line)?.[1];
  if (PY_TIMEOUTS.has(name)) return 'timeout';
  // The list's own entry, not the piece of the line that equals it.
  return PY_ERRORS.find((e) => e === name) ?? 'other';
}

// The searches made from inside each code run, in the order of the runs, as digits and commas ("3,0"); null with no
// code run. A search belongs to the run its caller names, or, when that names none of them, to the last run before it.
// One run's count stops at 99 and the list at RUNS_MAX runs, so the string stays short.
const RUNS_MAX = 12;
function runsOf(content) {
  const counts = new Map();
  let last = null;
  for (const b of content) {
    if (!isServerTool(b)) continue;
    if (CODE_TOOLS.has(b.name)) {
      last = typeof b.id === 'string' && !counts.has(b.id) ? b.id : Symbol('run');
      counts.set(last, 0);
    } else if (b.name === 'web_search' && isNested(b)) {
      const run = counts.has(b.caller.tool_id) ? b.caller.tool_id : last;
      if (run !== null) counts.set(run, counts.get(run) + 1);
    }
  }
  return counts.size === 0 ? null : [...counts.values()].slice(0, RUNS_MAX).map((n) => Math.min(n, 99)).join(',');
}

// What an inline search did in one response: the searches it reports (usage.server_tool_use.web_search_requests, or
// null when that cannot be read), the queries it sent (kept in memory for the gate's after-the-fact check, never
// logged), the error codes of failed searches, whether any search came back, and the names of the sources the reply
// cites, each once, at most MAX_CITED, by site name or host label (never a URL, a whole title or a link's label). Null
// when the request offered no search and nothing of one is in the response. citedBy: which signal put those names
// there, 'citations', 'links' or 'both'; null with no name.
// The rest are counts for the log, there to tell why a reply named no source: nested (searches called from a code
// run), codeRuns and codeFailed, hosts (distinct sites the results returned), replyBlocks (text blocks after the last
// server block), cites (web_search_result_location citations on any text block, before the host filter), citesOther
// (citations of any other type), links (Markdown web links in the reply) and linksHit (those to a returned site).
// And two that are not counts: codeErr, the fixed code of the first failed code run (codeErrOf; null with none), and
// runs, the searches made inside each code run (runsOf).
// reply: { text, blocks } of the text after the last server block.
function webSearchOf(body, content, offered, reply = { text: '', blocks: 0 }) {
  const raw = body?.usage?.server_tool_use?.web_search_requests;
  const reported = isCount(raw) && Number.isInteger(raw) ? raw : null;
  const calls = content.filter((b) => isServerTool(b) && b.name === 'web_search');
  if (!offered && calls.length === 0 && reported === null) return null;
  const queries = calls.map((b) => (isObj(b.input) && typeof b.input.query === 'string' ? b.input.query : null)).filter((q) => q !== null);
  const errors = [];
  let results = 0;
  for (const b of content) {
    if (b?.type !== 'web_search_tool_result') continue;
    if (Array.isArray(b.content)) results += 1;
    else if (isObj(b.content) && typeof b.content.error_code === 'string') errors.push(shortString(b.content.error_code) ?? 'other');
  }
  // Each site once and each name once, before the cap: two sites that go by one name take one place in the line.
  // by: the signal that put a name on the list, 'citations' or 'links'. A link to a site a citation already named, or
  // one past the cap, adds no name and so is no signal here.
  const cited = [];
  const seen = new Set();
  const named = new Set();
  const add = (src, by) => {
    if (!src || seen.has(src.key)) return;
    seen.add(src.key);
    if (cited.length >= MAX_CITED || cited.includes(src.name)) return;
    cited.push(src.name);
    named.add(by);
  };
  let cites = 0;
  let citesOther = 0;
  for (const b of content) {
    if (b?.type !== 'text' || !Array.isArray(b.citations)) continue;
    for (const c of b.citations) {
      if (c?.type !== 'web_search_result_location') {
        citesOther += 1;
        continue;
      }
      cites += 1;
      add(sourceOf(c.title, c.url), 'citations');
    }
  }
  // With dynamic filtering the results reach the model through its code's output, not as blocks it can cite, and no
  // real turn that searched has come back with a citation that counts (as of 2026-12-24). The other signal is a
  // Markdown link in the reply, which the turn's notes ask for. Such a link counts only when its host is one this
  // response's search results returned: a site the search did not give is never named. The link only points at the
  // site: the name is the one this response's own result gives it, as a citation's is, never the link's label, which
  // is the model's text and can say anything.
  const returned = returnedOf(content);
  const links = linksOf(reply.text, returned);
  if (offered) for (const l of links) add(l.source, 'links');
  const failedRuns = content.filter((b) => CODE_RESULT_BLOCKS.has(b?.type) && codeRunFailed(b));
  return {
    requests: reported, calls: calls.length, queries, errors, failed: errors.filter((e) => SEARCH_FAILURE_CODES.has(e)).length, results, cited, shape: shapeOf(content),
    citedBy: named.size === 0 ? null : named.size === 2 ? 'both' : [...named][0],
    nested: calls.filter(isNested).length,
    codeRuns: content.filter((b) => isServerTool(b) && CODE_TOOLS.has(b.name)).length,
    codeFailed: failedRuns.length, codeErr: failedRuns.length > 0 ? codeErrOf(failedRuns[0].content) : null, runs: runsOf(content),
    hosts: returned.size, replyBlocks: reply.blocks, cites, citesOther,
    links: links.length, linksHit: links.filter((l) => l.source !== null).length,
    sites: sitesOf(content, returned),
  };
}

// The hosts this response's results came from, without www, each with the name a sentence calls it by: the site name
// one of its own results gives it, else the name the source line has for it. For nameSites; the names go nowhere else.
function sitesOf(content, returned) {
  const out = new Map();
  for (const b of content) {
    if (b?.type !== 'web_search_tool_result' || !Array.isArray(b.content)) continue;
    for (const r of b.content) {
      const key = isObj(r) && typeof r.url === 'string' ? hostLabel(r.url) : null;
      const host = key ? hostOf(r.url) : null;
      if (host && out.get(host) == null) out.set(host, siteNameOf(r.title));
    }
  }
  for (const [host, name] of out) if (name === null) out.set(host, returned.get(hostLabel(`https://${host}`)) ?? hostLabel(`https://${host}`));
  return out;
}

// The sites this response's search results returned, by host label, each with the site name its results give it: the
// site part of the title (siteNameOf, the function a citation is named by) of the first of its results that has one,
// null when none has. From the url and title of every web_search result, nested or direct. Read only here; nothing of
// it leaves but the names. A code run's output is never read for addresses: when the code searched it comes encrypted
// (documented), and when it did not, an address in it did not come from a search.
function returnedOf(content) {
  const out = new Map();
  for (const b of content) {
    if (b?.type !== 'web_search_tool_result' || !Array.isArray(b.content)) continue;
    for (const r of b.content) {
      const key = isObj(r) && typeof r.url === 'string' ? hostLabel(r.url) : null;
      if (!key) continue;
      if (out.get(key) == null) out.set(key, siteNameOf(r.title));
    }
  }
  return out;
}

// The Markdown web links of a reply, in the order takeWebLinks gives them, each with its source when its host is among
// returned and null when it is not. The source is named by the result's own site name, else by the host label. The
// label is not read at all: it stays in the reply's text and nowhere else.
function linksOf(text, returned) {
  if (typeof text !== 'string') return [];
  return takeWebLinks(text).urls.map((url) => {
    const key = hostLabel(url);
    return { source: key && returned.has(key) ? { key, name: returned.get(key) ?? key } : null };
  });
}

// The structure of a response with a search, for the log: one token per block, in order, never any text. t text
// (t+cN with N citations of any type), th thinking, s:<tool> a server tool call (by its name, if it is one an inline
// search brings), r:<type> a server tool result (its type without "_tool_result"), with #<n> for a list of n items,
// !<code> for an error code, /e for a code run whose output came encrypted and =<n> for a return code. A call made
// from a code run, and its result, are sc: and rc: instead. Within the log's value limit: a longer one keeps its first
// and its last tokens with ".." between, so the reply's own blocks at the end always show (until 2026-12-24 the end
// was what got cut, and the real lines stopped before the reply). Added after the first real runs (2026-12-20).
const SHAPE_MAX = 120;
const SHAPE_TOKEN_MAX = 48;
const SHAPE_GAP = '..';
function shapeOf(content) {
  const tokens = content.map((b) => {
    const type = typeof b?.type === 'string' ? b.type : '?';
    if (type === 'text') return Array.isArray(b.citations) && b.citations.length > 0 ? `t+c${b.citations.length}` : 't';
    if (type === 'thinking' || type === 'redacted_thinking') return 'th';
    const from = isNested(b) ? 'c' : '';
    if (type === 'server_tool_use') return `s${from}:${INLINE_SERVER_TOOLS.has(b.name) ? b.name : 'other'}`;
    if (isServerResult(b)) {
      let t = `r${from}:${(shortString(type) ?? 'other').replace(/_tool_result$/, '')}`;
      const c = b.content;
      if (isObj(c)) {
        const code = shortString(c.error_code);
        if (code) t += `!${code}`;
        if (c.type === ENCRYPTED_CODE_RESULT) t += '/e';
        if (Number.isInteger(c.return_code)) t += `=${c.return_code}`;
      } else if (Array.isArray(c)) {
        t += `#${c.length}`;
      }
      return t.slice(0, SHAPE_TOKEN_MAX);
    }
    return (shortString(type) ?? 'other').slice(0, 24);
  });
  const all = tokens.join(',');
  if (all.length <= SHAPE_MAX) return all;
  // Whole tokens from each end, the head and the tail each within half of what the gap leaves.
  const half = Math.floor((SHAPE_MAX - SHAPE_GAP.length) / 2);
  const take = (list) => {
    const out = [];
    let used = 0;
    for (const t of list) {
      if (used + t.length + 1 > half) break;
      out.push(t);
      used += t.length + 1;
    }
    return out;
  };
  const head = take(tokens);
  const tail = take(tokens.slice(head.length).reverse()).reverse();
  return [...head, SHAPE_GAP, ...tail].join(',');
}

// A 2xx. Text blocks are joined in order; thinking and redacted_thinking blocks, and any other block, are dropped.
// With a web search in the response, only the text after its last server tool block is the reply: what comes before
// is the model saying it will search. stop_details is never read. requested: the adapter's requestInfo of the body.
function classify(status, body, requestedModel, requested = null) {
  if (body === null) return result('error', 'bad_body', { status, info: infoOf(status) });
  if (isObj(body) && body.type === 'error') return parseError(status, body);
  const out = { status, message: null, finishReason: null, usage: null, info: null, webSearch: null };
  if (!isObj(body)) return { ...out, kind: 'error', reason: 'no_choice' };
  out.usage = mapUsage(body.usage, body.model);
  const stop = body.stop_reason;
  out.finishReason = Object.hasOwn(FINISH, stop) ? FINISH[stop] : shortString(stop);
  if (!Array.isArray(body.content)) return { ...out, kind: 'error', reason: 'no_choice' };
  const offered = requested?.webSearch === true;
  let lastServer = -1;
  body.content.forEach((b, i) => {
    if (isServerTool(b) || isServerResult(b)) lastServer = i;
  });
  const texts = body.content.filter((b, i) => i > lastServer && b?.type === 'text' && typeof b.text === 'string').map((b) => b.text);
  out.webSearch = webSearchOf(body, body.content, offered, { text: texts.join(''), blocks: texts.length });
  const toolCalls = body.content.filter((b) => b?.type === 'tool_use').length;
  // A server tool the request did not offer, or one an inline search never brings, is a tool call like any other.
  const strayServer = body.content.filter((b) => isServerTool(b) && (!offered || !INLINE_SERVER_TOOLS.has(b.name))).length;
  out.message = { content: texts.length > 0 ? texts.join('') : null, refusal: stop === 'refusal', toolCalls: toolCalls + strayServer };
  if (stop === 'refusal') return { ...out, kind: 'refusal', reason: 'refusal' };
  if (toolCalls > 0 || strayServer > 0 || stop === 'tool_use') return { ...out, kind: 'error', reason: 'tool_calls' };
  // pause_turn (the server's own loop stopped before the turn ended) falls in here: it is not resumed, and the turn
  // fails with its search counts kept (the user confirmed it, 2026-12-20).
  if (stop !== 'end_turn' && stop !== 'max_tokens') return { ...out, kind: 'error', reason: 'finish_reason' };
  // Unverified: that body.model echoes the bare id that was asked for.
  if (requestedModel && body.model !== requestedModel) return { ...out, kind: 'error', reason: 'model_mismatch' };
  return { ...out, kind: 'ok', reason: null };
}

// The model's row in modelLines.js: only a bare id that is in the table is ever sent.
function checkCommon({ model, maxTokens, system, user }) {
  const row = typeof model === 'string' && MODEL_ID_RULES.anthropic.test(model) ? modelRow(model) : null;
  if (!row || row.id !== model) throw new TypeError('anthropic: model id');
  if (!Number.isInteger(maxTokens) || maxTokens <= 0) throw new TypeError('anthropic: maxTokens');
  if (typeof system !== 'string' || typeof user !== 'string') throw new TypeError('anthropic: system and user are strings');
  return row;
}

export const anthropicAdapter = Object.freeze({
  kind: 'anthropic',
  retryEvent: 'anthropic_retry',
  idRule: MODEL_ID_RULES.anthropic,

  // Exactly these three headers: the Key in a header only, the pinned API version, no beta header.
  request: (key, baseUrl) => ({
    url: `${baseUrl}/v1/messages`,
    headers: { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION, 'content-type': 'application/json' },
  }),

  // The main turn, the same shape on every model: no thinking key (each 5.x model then thinks adaptively; on Fable and
  // Opus 5.5 it cannot be turned off), so effort is the control. One cache breakpoint, at the end of the system block,
  // with the default five-minute lifetime.
  // systemNote: a turn's search notes, as a second block after the cache breakpoint (see the OpenRouter adapter).
  // webSearch: { maxUses } on a turn with inline searches claimed: the one tool, web_search, capped at that many. Its
  // version runs dynamic filtering (code execution on Anthropic's side), the default the user chose (2026-12-20).
  // images: the turn's pictures, as base64 blocks before the message text; the QQ address is never sent.
  turnBody({ model, effort, maxTokens, system, user, systemNote, webSearch, images }) {
    const row = checkCommon({ model, maxTokens, system, user });
    if (!row.primaryEfforts.includes(effort)) throw new TypeError('anthropic: primary effort');
    const body = {
      model,
      max_tokens: maxTokens,
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }, ...noteBlocks(systemNote)],
      messages: [{ role: 'user', content: userContent(user, images, (i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } })) }],
      output_config: { effort },
    };
    if (webSearch !== undefined && webSearch !== null) {
      const maxUses = webSearch?.maxUses;
      if (!Number.isInteger(maxUses) || maxUses < 1) throw new TypeError('anthropic: web search max uses');
      body.tools = [{ type: SEARCH_INLINE_TOOL, name: 'web_search', max_uses: maxUses }];
    }
    return body;
  },

  // What the classifier needs to know of the request: whether it offered the web search tool.
  requestInfo: (body) => ({ webSearch: Array.isArray(body?.tools) && body.tools.some((t) => t?.name === 'web_search') }),

  // The decision call. On a model that can turn thinking off, effort 'none' only, sent as that model's thinking-off
  // type (disabled, or between_tools on Sonnet 5.5) at a low effort, so thinking cannot use up the small max_tokens.
  // On a model that cannot (Fable, Opus 5.5), effort low, medium or high with no thinking key: it thinks, and the
  // config needs a larger max_tokens for it. Seen once with a real API (2026-12-03): Haiku 5.5 with disabled and a
  // format. Every other model's decision body is unverified.
  decisionBody({ model, effort, maxTokens, system, user, schema }) {
    const row = checkCommon({ model, maxTokens, system, user });
    if (!row.decisionEfforts.includes(effort)) throw new TypeError('anthropic: decision effort');
    if (!isObj(schema?.schema)) throw new TypeError('anthropic: decision schema');
    const off = effort === 'none';
    if (off && !(row.thinkingOff && row.thinkingOff.efforts.includes(DECISION_OFF_EFFORT))) throw new TypeError('anthropic: decision effort');
    const body = {
      model,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: user }],
    };
    if (off) body.thinking = { type: row.thinkingOff.type };
    body.output_config = { effort: off ? DECISION_OFF_EFFORT : effort, format: { type: 'json_schema', schema: schema.schema } };
    return body;
  },

  // The system string as sent: the plain string of a decision, or the one text block of a turn. '' for anything else,
  // so a check that reads it fails closed.
  systemTextOf(body) {
    const s = body?.system;
    if (typeof s === 'string') return s;
    return blocksText(s);
  },
  userTextOf(body) {
    const m = Array.isArray(body?.messages) ? body.messages[0] : undefined;
    return m?.role === 'user' ? userContentText(m.content) : '';
  },
  requestedModel: (body) => (typeof body?.model === 'string' ? body.model : null),

  parseError,
  classify,
});
