// Inbound gate: everything between normalize and the model turn, in the order of design section 5.1.
// Non-admitted traffic leaves before any write or buffer. Writes commit before the effect they allow.
import { randomUUID } from 'node:crypto';
import { commandAck, commandRoute, leftPct, listedCommand, noticePendingAck, pairAck, pairCodeIn, runLocalCommand, usageOutText, usageText } from './commands.js';
import { comparable, createContextBuffer, fitBothEnds, QUOTED_TOKENS } from './context.js';
import { namePattern, routeDecision, shapeCurrentText } from './decision.js';
import { checkDisplayName, speakerLabel } from './displayName.js';
import { answerExcerpt, createAnchors, groupFollowUpOn, namesToCodes, notFollowUp } from './followup.js';
import { crashpoint, hourBucket, isQuietHours, shanghaiDay, usableDirectId } from './ids.js';
import { groupImagesOn, IMAGE_CLASSES, PICTURES_PER_PERSON_DEFAULT } from './images.js';
import { refShape } from './log.js';
import { groupNoticed, noticeVariantOf } from './notice.js';
import { settleDearer, settleMicros } from './providers/cost.js';
import { HARD_CAP_PAUSE, hardCapPauseKey, limitPauseOf, PRICE_ALERT, PRICE_PAUSE, providerOfEffective, QUOTA_PAUSES } from './providers/registry.js';
import { groupSearchOn, SEARCH_INLINE, searchInline, searchOfEffective } from './providers/searchRegistry.js';
import { CRISIS_ELIGIBLE, evaluateOrdinary, extractUrls, pickRepresentative, selectJudgedRecords } from './rules.js';
import { cleanQuery, hasMentionMarkup, plainQuery, searchRequestOf } from './search.js';
import { groupTone } from './tone.js';
import { createGroupQueues } from './window.js';

const HOUR = 3600000;
const PASSIVE_WINDOW_MS = 285000;
const INTERJECT_LEASE_MS = 120000;
export const STOP_GRACE_MS = 5000;
// After a /clo pair the CLI claims, how long the bot waits for the group to be on the list with the sender as its owner,
// and how often it looks. The message itself must still be fresh then (the stale check runs again).
export const PAIR_WAIT_MS = 60000;
const PAIR_POLL_MS = 500;
// A real @ or a reply to her in a group not yet told gets one fixed reminder per group in this long (decision of
// 2026-12-17); the rest of them are skipped as before.
export const NOTICE_REMIND_MS = 10 * 60000;
// How long an aborted run gets to end before its group's queue moves on without it.
export const ABORT_GRACE_MS = 5000;
const ABANDONED = Symbol('abandoned');
const abortReason = (why) => new DOMException(why, 'AbortError');
const INVALID_STREAK_ALERT = 5;
const NON_TERMINAL = ['received', 'queued', 'deciding', 'approved', 'dispatching', 'delivering'];
const TERMINAL = new Set(['ignored', 'stale', 'merged', 'paused', 'dry_run', 'skipped', 'completed', 'silent',
  'policy_dropped', 'failed', 'restart_dropped', 'crash_unknown']);

const REPLY_PLANS = {
  at: { tier: 'addressed', hold: 'reply_required', required: true },
  reply_bot: { tier: 'addressed', hold: 'reply_required', required: true },
  crisis: { tier: 'addressed', hold: 'reply_required', required: true },
  name_addressed: { tier: 'named', hold: 'reply_required', required: true },
  // Nobody asked by @ or by name, so she may stay silent and nothing is said for a turn that fails; an answer she does
  // give is as long and as persistent as an addressed one (fullAnswer, exit.js).
  followup_addressed: { tier: 'named', hold: 'reply_optional', required: false, fullAnswer: true },
  interject: { tier: 'interject', hold: 'reply_optional', required: false },
};
const DECISION_TIERS = { ordinary: 'interject', name: 'named', followup: 'named', crisis_route: 'addressed' };
// The hard-cap pause sits in a control of its own, but a turn it refuses ends as any paid pause does.
const pausedRefusal = (reason) => reason === 'paid_paused' || reason === HARD_CAP_PAUSE;
const NO_OUTPUT = new Set(['host_error', 'required_no_text', 'aborted', 'no_reply']);
// The classes whose turns may offer the inline search (anthropic-web-search): a real @, a reply to her, a name judged to
// be addressed to her. Never an interjection or the crisis route.
// A follow-up judged to be going on with her answer may too (owner's decision, 2026-12-24).
const INLINE_SEARCH_CLASSES = new Set(['at', 'reply_bot', 'name_addressed', 'followup_addressed']);
// What the after-the-fact check of an inline search's queries flags: the shapes the gate would have kept on this
// machine had it written the query itself (search.js cleanQuery). Length and local rules are not flagged.
const FLAGGED_QUERY = new Set(['url', 'mention', 'speaker', 'digits', 'name', 'leak']);
// The classes whose reply may be the trial past a provider_fail pause (ledger.js; owner's decision, 2026-12-25).
const TRIAL_CLASSES = new Set(['at', 'reply_bot']);
// Error statuses that say the request was turned away or fell over before an answer, so with no usage reported it is
// settled at nothing (owner's decision, 2026-12-25). Not 408, 502 or 504: a time limit, or a gateway speaking for a
// server that may have gone on working.
const settledAtNothing = (status) => (status >= 400 && status <= 499 && status !== 408) || status === 500 || status === 503 || status === 529;
// Endings where a running turn's reply is lost to a stop: an abort, a pause, the deadline, or the exit refusing it.
// Send errors raise alerts of their own, and content refusals keep their own rules.
const REPLY_LOST = new Set(['aborted', 'paused', 'deadline', 'exit_refused']);
// A follow-up already judged is not answered any more after one of these.
const FOLLOWUP_ENDED = new Set(['off', 'none']);
// Send rows that reached the group, or may have.
const MAY_BE_OUT = new Set(['sending', 'sent', 'uncertain']);
// Classes whose line gets its own decision or turn. Plain chat normally gets neither, so it stays in others' history.
const OWN_TURN_CLASSES = ['at', 'reply_bot', 'name', 'name_addressed', 'followup', 'followup_addressed'];
// After an answer to one of these the person may go on without an @, in a group with the switch on.
const ANCHOR_CLASSES = new Set(['at', 'reply_bot', 'name_addressed', 'followup_addressed', 'crisis']);
// One shared reason, so a row or log line cannot be counted as a content hit (plan: no hit record).
const STORED_REASON = { prerule: 'rule', noise: 'rule', flood: 'rule' };
const storedReason = (reason) => STORED_REASON[reason] ?? reason;
// Reasons a message in danger can leave its own path for the crisis route, which pays and counts apart.
const CRISIS_FALLBACK = new Set(['budget', 'decision_cap']);
// /clo usage from a member: once per person per 10 minutes, 6 per group per clock hour (dev choice, 2026-12-21).
const USAGE_SENDER_MS = 10 * 60000;
const USAGE_GROUP_PER_HOUR = 6;
// Classes that get the one-line notice on a member's first reply (decision of 2026-12-14). Never an interjection.
// Classes whose turn is told which message was quoted.
const QUOTE_CLASSES = new Set(['at', 'reply_bot', 'name_addressed']);
// What attachedQuote answers for a message that arrives attached to itself: it quotes nothing.
const SELF_ATTACHED = Symbol('self-attached');
const MEMBER_LINE_CLASSES = new Set(['at', 'reply_bot', 'name_addressed']);
// Requests turned away with pictures in them and no word that a picture was the cause: at this many in a day no more
// pictures are read until the next day.
const IMAGE_UNCLEAR_PER_DAY = 3;
// How long a picture posted by itself is remembered, by who and when only, so that an @ right after it is told to quote it.
const RECENT_PICTURE_MS = 2 * 60000;
const RECENT_PICTURES = 8;
// Left for the model call after the pictures are read.
const IMAGE_TURN_RESERVE_MS = 60000;
// Lines addressed to her: in a group not yet told, these raise an alert for the owner.
const ADDRESSED_CLASSES = new Set(['at', 'reply_bot', 'name']);
const WOULD = { at: 'would_at', reply_bot: 'would_reply_bot', name: 'would_name', crisis: 'would_window', name_addressed: 'would_name', followup_addressed: 'would_window', interject: 'would_window' };

class Refused extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

function attempt(store, fn) {
  try {
    return { ok: true, value: store.tx(fn) };
  } catch (err) {
    if (err instanceof Refused) return { ok: false, reason: err.reason };
    throw err;
  }
}

const groupOf = (eff, id) => (eff?.qq?.groups && Object.hasOwn(eff.qq.groups, id) ? eff.qq.groups[id] : null);
// For work that waited: QQ switched off since then counts the same as the group coming off the list.
const stillAdmitted = (eff, id) => (eff?.qq?.enabled ? groupOf(eff, id) : null);
const showsNames = (group) => group?.displayNames === true;

function mentionsName(text, names) {
  const hay = String(text ?? '').normalize('NFKC');
  return (names ?? []).some((raw) => namePattern(raw)?.test(hay) === true);
}

// hasBotRef takes the raw refMsgIdx. Priority: at, reply_bot, name, ordinary.
export function classify(evt, { hasBotRef, names }) {
  const ambiguous = evt.ambiguousMention === true;
  if (evt.isRealAt === true) return { cls: 'at', ambiguous };
  if (evt.refMsgIdx !== null && evt.refMsgIdx !== undefined && hasBotRef(evt.refMsgIdx)) return { cls: 'reply_bot', ambiguous };
  if (evt.hasUserText && mentionsName(evt.text, names)) return { cls: 'name', ambiguous };
  return { cls: 'ordinary', ambiguous };
}

// What admissionDrop answers for a private message from a person: not a drop, and not admitted either. It gets the one
// fixed line (directNotice) and goes no further.
const DIRECT = Symbol('direct');

function admissionDrop(evt, eff, store, exit) {
  if (!eff) return 'no_effective';
  if (!eff.qq?.enabled) return 'qq_disabled';
  if (store.getControl('terminal_close') !== null) return 'terminal';
  if (exit?.accountOk?.() === false) return 'account';
  if (evt.kind === 'direct') {
    // The sender id becomes a path segment of the answer's request: one that is not a plain id is no identity (ids.js).
    if (typeof evt.messageId !== 'string' || !evt.messageId || !usableDirectId(evt.senderId)) return 'no_identity';
    return evt.senderIsBot ? 'bot' : DIRECT;
  }
  if (evt.kind !== 'group') return 'unknown_kind';
  if (!evt.messageId || !evt.conversationId || !evt.senderId) return 'no_identity';
  if (evt.senderIsBot) return 'bot';
  if (!groupOf(eff, evt.conversationId)) return 'not_admitted';
  return null;
}

function staleReason(evt, receivedAt, { staleMs, futureSkewMs }) {
  const ts = evt.timestampMs;
  if (ts === null || ts === undefined || !Number.isFinite(ts)) return 'no_timestamp';
  if (receivedAt - ts > staleMs) return 'old';
  if (ts - receivedAt > futureSkewMs) return 'future';
  return null;
}

const interjectLimits = (group) => ({
  cooldownMs: group.cooldownMinutes * 60000,
  perHour: group.perHour,
  perDay: group.perDay,
  leaseMs: INTERJECT_LEASE_MS,
});

// Ordinary messages get five sixths of each decision cap, which leaves room for names. The crisis route is counted
// against the same totals and has no cap of its own here: its own caps are the crisis ones.
function decisionCap(trigger, cap) {
  if (trigger === 'crisis_route') return undefined;
  return trigger === 'ordinary' ? Math.ceil((cap * 5) / 6) : cap;
}

const hourExpiry = (at) => (hourBucket(at) + 2) * HOUR;
const dayExpiry = (at) => at + 2 * 24 * HOUR;

// search: the search step (search.js createSearchStep), or null for a gate that never searches.
// readImages(images, { signal, deadlineAt, eventKey }): reads a message's pictures (channels/qq/imageFetch.js), or null
// for a gate that never reads any.
// secrets(): the secrets this process holds, for the check of an inline search's queries.
export function createGate({ store, ledger, policy, getEffective, decide, dispatchTurn, log = () => {}, now = Date.now, timers = {}, search = null, readImages = null, secrets = () => [] }) {
  const searchStep = search && typeof search.run === 'function' ? search : null;
  const setTimer = timers.setTimer ?? setTimeout;
  const clearTimer = timers.clearTimer ?? clearTimeout;
  let exit = null;
  let stopped = false;
  let stopping = null;
  let queues = null;
  let context = null;
  let sweepTimer = null;
  let ownSweepTimer = null;
  let invalidStreak = 0;
  let arrivals = 0;
  const flights = new Map();
  // Every model turn from its start to its very end, for the shutdown grace. Held in memory only.
  const running = new Set();
  const ownerStops = new Map();
  // Pictures posted a moment ago, per group: who and when, never an address. In memory only.
  const recentPictures = new Map();
  // Whom she has just answered, for a follow-up without an @ (followup.js). In memory only, and never her words.
  const anchors = createAnchors();
  const adhoc = new Set();
  const crisisSenders = new Map();
  // Who said, in which group, something that sounded like danger, and when: no playful tone for them for an hour.
  const dangerSaid = new Map();
  const bypassSenders = new Map();
  const abort = new AbortController();
  // The effective file can change under a running process (clo apply). One that names a runtime other than own was not
  // written for this build: it is logged once per change, and the process goes on as what it is.
  let fileRuntimeSeen = 'own';
  function noteFileRuntime(eff) {
    const named = eff?.runtime ?? 'own';
    if (named === fileRuntimeSeen) return;
    fileRuntimeSeen = named;
    if (named !== 'own') log('runtime_mismatch', { process: 'own', file: named });
  }

  const contextCaps = (eff) => ({
    maxItems: eff.retention.contextMaxItems,
    maxAgeMs: eff.retention.contextMaxAgeHours * HOUR,
    maxTokens: eff.retention.contextMaxTokens,
  });

  function ensureRuntime(eff) {
    if (context) context.configure(contextCaps(eff));
    else context = createContextBuffer(contextCaps(eff));
    if (!queues) {
      queues = createGroupQueues({
        windowMs: eff.window.windowMs,
        maxPending: eff.window.maxPending,
        maxConcurrentTurns: eff.window.maxConcurrentTurns,
        // The queues' only timer is a window's, so a changed length applies from the next window that opens.
        setTimer: (fn, ms) => setTimer(fn, getEffective()?.window?.windowMs ?? ms),
        clearTimer,
        onError: () => log('gate_error', { reason: 'queue_task' }),
        onDrop: (rec) => tryQuietly(() => {
          end(rec, 'queued', 'restart_dropped', 'restart');
          if (isCrisis(rec)) alertDropped(rec);
        }),
        isUrgent: (records) => records.some(isCrisis),
        urgentKey: (rec) => rec.senderKey,
      });
    }
  }

  function tryQuietly(fn) {
    try {
      return fn();
    } catch {
      log('gate_error', { reason: 'cleanup' });
      return undefined;
    }
  }

  // The kind whose rules price a reply: the provider the effective file names. None named prices nothing, which leaves
  // the hold counted.
  const settleKind = (eff) => providerOfEffective(eff)?.kind ?? null;

  // A figure the price could not take at an accepted rate (fast mode, an unknown inference geo, a one-hour or unsplit
  // cache write) still settles as computed, which only over-counts, and pauses paid work until the owner has looked.
  // US-only inference is accepted: cost.js prices it at x1.1 and reports it as a note, never as a flag.
  function priceUnexpected(flags) {
    if (!Array.isArray(flags) || flags.length === 0) return;
    tryQuietly(() => {
      // The flags are cost.js's own short names. Alert details keep only log keys and scalars, so they travel as one
      // string under reason.
      store.addAlert(PRICE_ALERT, { reason: flags.join(' ') });
      ledger.pausePaid(PRICE_PAUSE, 'gate');
    });
  }

  // Alerts a settlement carries apart from its flags: on OpenRouter, `cost_above_computed` for a
  // reported cost above 1.10x the tokens at the lock. Each is recorded for status; nothing pauses, the figure settled.
  function costAlerts(known, eventKey) {
    if (!Array.isArray(known?.alerts) || known.alerts.length === 0) return;
    tryQuietly(() => {
      for (const kind of known.alerts) store.addAlert(kind, { eventKey });
    });
  }

  // {micros, source, flags} for a reply's usage, or null. The price is the primary's of the effective file given (the
  // one the hold was made under). On Anthropic the price can change during a call (the price fetcher), so the usage is
  // also priced at the current price and the dearer settlement counts (settleDearer).
  const replyCost = (usage, eff) => {
    const kind = settleKind(eff);
    const held = settleMicros(usage, eff?.models?.primary?.price, { kind, runtime: 'own' });
    if (kind !== 'anthropic') return held;
    const nowEff = getEffective();
    if (!nowEff || nowEff === eff || settleKind(nowEff) !== kind || nowEff.models?.primary?.id !== eff?.models?.primary?.id) return held;
    return settleDearer(held, settleMicros(usage, nowEff.models.primary.price, { kind, runtime: 'own' }));
  };

  function armSweep() {
    if (sweepTimer || stopped) return;
    sweepTimer = setTimer(() => {
      sweepTimer = null;
      if (stopped) return;
      const eff = getEffective();
      if (eff) context.configure(contextCaps(eff));
      const groups = Object.entries(eff?.qq?.groups ?? {});
      context.retainNames(new Set(groups.filter(([, g]) => showsNames(g)).map(([id]) => store.key(id))));
      if (context.sweep(now()) > 0) armSweep();
    }, HOUR);
    sweepTimer?.unref?.();
  }

  // Her own lines leave the moment a group has been idle for OWN_IDLE_MS, not at the next hourly sweep.
  // One timer, set for the earliest such deadline. A turn that moved a deadline later finds it early, and it sets
  // itself again.
  function armOwnSweep() {
    if (stopped) return;
    if (ownSweepTimer) clearTimer(ownSweepTimer);
    ownSweepTimer = null;
    const due = context?.ownDeadline() ?? null;
    if (due === null) return;
    ownSweepTimer = setTimer(() => {
      ownSweepTimer = null;
      if (stopped) return;
      tryQuietly(() => {
        const held = context.ownHeld();
        context.sweep(now());
        const gone = held - context.ownHeld();
        if (gone > 0) log('own_lines_expired', { count: gone });
      });
      armOwnSweep();
    }, Math.max(due - now(), 1));
    ownSweepTimer?.unref?.();
  }

  function end(rec, from, state, reason, extra = {}) {
    const moved = store.transition(rec.eventKey, from, state, { reason, ...extra });
    log('gate_end', { eventKey: rec.eventKey, groupKey: rec.groupKey, state, reason });
    return moved;
  }

  // Danger the shutdown took with it. The next start does not pick it up.
  const alertDropped = (rec) => store.addAlert('crisis_dropped_on_stop', { eventKey: rec.eventKey, groupKey: rec.groupKey });
  // Danger with no reply and no decision that could lead to one.
  const alertRefused = (rec, reason) => store.addAlert('crisis_refused', { eventKey: rec.eventKey, groupKey: rec.groupKey, reason });
  const alertMissed = (rec, reason) => (stopped ? alertDropped(rec) : alertRefused(rec, reason));

  // The fixed line of an addressed turn refused for money, or because paid work is paused: the quota lines when the
  // usage is used up (ledger.quotaOut; user's decision, 2026-12-22), the failure line for everything else.
  function refusedLineOf(rec) {
    try {
      const out = ledger.quotaOut?.({ eventKey: rec.eventKey }) ?? null;
      if (out === 'day') return 'quotaDay';
      if (out === 'out') return 'quotaOut';
    } catch {
      // A read that failed says nothing about the usage.
    }
    return 'modelFailed';
  }
  async function sendRefusedLine(rec, cls) {
    const lineKey = refusedLineOf(rec);
    const fixed = await exit.sendFixed(refOf(rec), lineKey, { inDanger: inDanger(rec, cls) });
    log('fixed_line', { eventKey: rec.eventKey, kind: lineKey, reason: fixed?.reason ?? null });
    return fixed?.sent === true;
  }
  // A real @ or a reply to her that is dropped over the person's hourly count, by a full queue or after too long a wait
  // gets one short line instead of silence (user's decision, 2026-12-23), under limits of its own (exit.js). A name
  // alone stays silent, and so does everything in a pause, dry-run or after a /stop.
  async function sayDropped(rec, lineKey) {
    if (!exit || (rec.cls !== 'at' && rec.cls !== 'reply_bot') || stoppedByOwner(rec)) return;
    try {
      const fixed = await exit.sendFixed(refOf(rec), lineKey, { inDanger: inDanger(rec, rec.cls) });
      log('fixed_line', { eventKey: rec.eventKey, kind: lineKey, reason: fixed?.reason ?? null });
    } catch {
      log('fixed_line', { eventKey: rec.eventKey, kind: lineKey, reason: 'error' });
    }
  }
  // For the turn that itself met the provider's limit: the pause that error is about to take. Null for any other end.
  function quotaLineOf(rec, turn, result, eff) {
    if (result?.hostError !== true || !result.info) return null;
    const pause = limitPauseOf(providerOfEffective(eff)?.kind, result.info.status, result.info.limitSource);
    return QUOTA_PAUSES.includes(pause) ? { lineKey: 'quotaOut', senderKey: rec.senderKey, inDanger: inDanger(rec, turn.cls) } : null;
  }

  const refOf = (rec) => ({
    eventKey: rec.eventKey,
    senderKey: rec.senderKey,
    groupKey: rec.groupKey,
    groupId: rec.evt.conversationId,
    messageId: rec.evt.messageId,
    receivedAt: rec.receivedAt,
    msgTs: rec.evt.timestampMs,
  });

  function dropClaim(rec) {
    if (rec.claimId) store.releaseInterject(rec.claimId);
    rec.claimId = null;
  }

  // Anything escaping a step ends the event rather than leaving it open. Held money stays counted.
  async function guarded(rec, fn) {
    try {
      await fn();
      return true;
    } catch (err) {
      log('gate_error', { eventKey: rec.eventKey, groupKey: rec.groupKey, reason: 'exception', kind: String(err?.name ?? 'Error').slice(0, 32) });
      tryQuietly(() => {
        store.q("UPDATE reservations SET status='unsettled' WHERE event_key=? AND status='held'").run(rec.eventKey);
        dropClaim(rec);
        store.transition(rec.eventKey, NON_TERMINAL, 'failed', { reason: 'gate_error' });
        store.addAlert('gate_error', { eventKey: rec.eventKey });
      });
      return false;
    }
  }

  // ---- the group notice ----

  // Whether the group counts as told now: the owner's mark in config.json, or a /clo notice that still covers the
  // recipients in use. A failed read counts as not told.
  function noticedNow(rec, eff, group) {
    if (group?.noticeGiven === true) return true;
    try {
      return groupNoticed(group, store.noticeOf(rec.groupKey), noticeVariantOf(eff, rec.evt.conversationId));
    } catch {
      return false;
    }
  }

  // /clo notice: the fixed text for the recipients in use now, as passive parts through the exit. Marked told only once
  // every part is confirmed sent. Not pausable, like an ack: the owner asked for it.
  async function runNotice(rec, eff) {
    const variant = noticeVariantOf(eff, rec.evt.conversationId);
    if (!variant || typeof exit.sendNotice !== 'function') return end(rec, 'received', 'failed', 'notice_unknown_variant');
    let out;
    try {
      out = await exit.sendNotice(refOf(rec), variant);
    } catch {
      out = { sent: false, reason: 'exit_refused' };
    }
    log('notice_send', { eventKey: rec.eventKey, groupKey: rec.groupKey, state: out?.sent === true ? 'sent' : 'not_sent', reason: out?.reason ?? null });
    if (out?.sent !== true) return end(rec, 'received', 'failed', `notice_${out?.reason ?? 'failed'}`.slice(0, 64));
    // text: the stamp of the text that went out, for the console to say later whether the text has changed. The store
    // keeps it only when it is a stamp: a missing or bad one never stops the group from being marked told.
    store.markNotice(rec.groupKey, { ...variant, text: out.textSha });
    return end(rec, 'received', 'completed', 'cmd_notice');
  }

  // ---- owner commands ----

  const stopControl = (groupKey) => `owner_stop:${groupKey}`;

  // The cutoff is kept across a restart, or a late message older than /stop would be answered after one.
  function stopOf(groupKey) {
    if (ownerStops.has(groupKey)) return ownerStops.get(groupKey);
    const msgTs = Number(store.getControl(stopControl(groupKey)));
    const stop = Number.isFinite(msgTs) && msgTs > 0 ? { arrival: null, msgTs } : null;
    ownerStops.set(groupKey, stop);
    return stop;
  }

  // The person's own words, without the placeholder of a picture they sent or quoted with them.
  const ownWords = (evt) => evt.body ?? evt.text;

  // A text in danger is never taken for a command: no exact owner command matches the list, and a slash word
  // in front of those words must not cost the person their answer. Only a listed owner command is a command.
  function commandIn(rec) {
    const listed = listedCommand(ownWords(rec.evt));
    return listed && !isCrisis(rec) ? listed : null;
  }

  // /stop marks every running turn of the group and aborts the run, except where a reply for a person in danger has
  // already been handed over: that one still goes out.
  function stopFlights(groupKey) {
    for (const flight of flights.get(groupKey) ?? []) {
      flight.aborted = true;
      // A reply already handed over was written before this /stop. For a person in danger it still goes out.
      flight.replyBeforeStop = exit?.hasReply?.(flight.turnId) === true;
      if (!(flight.replyBeforeStop && inDanger(flight.rec, flight.cls))) flight.controller.abort(abortReason('owner_stop'));
    }
  }

  function recordStop(rec) {
    store.setControl(stopControl(rec.groupKey), rec.evt.timestampMs, 'owner');
    ownerStops.set(rec.groupKey, { arrival: rec.arrival, msgTs: rec.evt.timestampMs });
  }

  // /new, /reset and /stop never leave the gate. The ack is a fixed line.
  async function runGateCommand(rec, cmd) {
    if (cmd.name === 'new' || cmd.name === 'reset') {
      context.clear(rec.groupKey);
      recentPictures.delete(rec.groupKey);
    }
    anchors.clear(rec.groupKey, rec.arrival);
    if (cmd.name === 'stop') {
      stopFlights(rec.groupKey);
      recordStop(rec);
    }
    const ack = await exit.commandAck(refOf(rec), commandAck(`/${cmd.name}`));
    log('command_ack', { eventKey: rec.eventKey, reason: ack?.reason ?? null });
    return end(rec, 'received', 'completed', 'cmd_owner');
  }

  // ---- /clo usage ----

  // Anyone in a listed group may ask it (user's decision, 2026-12-21). A member's is answered only where a member's
  // message would be (live, not paused, group told), once per USAGE_SENDER_MS per person and USAGE_GROUP_PER_HOUR per
  // group per clock hour; past either it is skipped in silence. A fixed-shape line through the exit: no model, no hold.
  function usageLine(eff, rec) {
    const at = now();
    const s = ledger.spent(at);
    const L = ledger.lines(at);
    const total = s.effectiveMicros;
    let search = null;
    if (groupSearchOn(eff, rec.evt.conversationId)) {
      const sr = ledger.searchSnapshot(at);
      search = { left: Math.max(0, sr.perDay - sr.countToday), perDay: sr.perDay, spent: total >= L.search };
    }
    return usageText({
      addressed: leftPct(L.addressed, total),
      named: leftPct(L.named, total),
      interject: Math.min(leftPct(L.interject, s.byTier.interject), leftPct(L.search, total)),
      month: L.monthly !== undefined ? leftPct(L.monthly, L.monthSpentBefore + total) : null,
      search,
    });
  }

  async function runUsage(rec, eff, group) {
    const owner = group.ownerMemberIds?.includes(rec.evt.senderId) === true;
    if (eff.mode !== 'live') return end(rec, 'received', 'dry_run', 'would_cmd');
    if (!owner) {
      const p = store.pauseState(rec.groupKey);
      if (p.global || p.group || p.terminal) return end(rec, 'received', 'paused', 'paused');
      if (!noticedNow(rec, eff, group)) return end(rec, 'received', 'skipped', 'notice_pending');
      const at = now();
      if (!store.bumpCounter(`usage_sender:${rec.groupKey}:${rec.senderKey}`, at + USAGE_SENDER_MS, 1).ok) return end(rec, 'received', 'skipped', 'usage_limited');
      const hour = hourBucket(at);
      if (!store.bumpCounter(`usage_group:${rec.groupKey}:${hour}`, (hour + 1) * 3600000, USAGE_GROUP_PER_HOUR).ok) return end(rec, 'received', 'skipped', 'usage_limited');
    }
    if (!exit) return end(rec, 'received', 'failed', 'exit_refused');
    let text;
    try {
      text = ledger.quotaPaused?.() === true ? usageOutText() : usageLine(eff, rec);
    } catch {
      return end(rec, 'received', 'failed', 'usage_unreadable');
    }
    const ack = await exit.commandAck(refOf(rec), text);
    log('command_ack', { eventKey: rec.eventKey, reason: ack?.reason ?? null });
    return end(rec, 'received', 'completed', owner ? 'cmd_owner' : 'cmd_usage');
  }

  async function handleCommand(rec, cmd, eff, group) {
    store.setClass(rec.eventKey, 'command');
    if (commandRoute(cmd) === 'usage') return runUsage(rec, eff, group);
    if (!group.ownerMemberIds?.includes(rec.evt.senderId)) return end(rec, 'received', 'ignored', 'cmd_non_owner');
    if (eff.mode !== 'live') return end(rec, 'received', 'dry_run', 'would_cmd');
    const route = commandRoute(cmd);
    if (route === 'unknown') return end(rec, 'received', 'ignored', 'cmd_unknown');
    if (!exit) return end(rec, 'received', 'failed', 'exit_refused');
    if (route === 'notice') return runNotice(rec, eff);
    if (route === 'pair') {
      const ack = await exit.commandAck(refOf(rec), pairAck(pairedEvents.delete(rec.evt.messageId), noticedNow(rec, eff, group)));
      log('command_ack', { eventKey: rec.eventKey, reason: ack?.reason ?? null });
      return end(rec, 'received', 'completed', 'cmd_owner');
    }
    if (route === 'local') {
      const { ackText } = runLocalCommand(cmd, { store, group, groupKey: rec.groupKey, effective: eff, noticed: noticedNow(rec, eff, group) });
      const ack = await exit.commandAck(refOf(rec), ackText);
      log('command_ack', { eventKey: rec.eventKey, reason: ack?.reason ?? null });
      return end(rec, 'received', 'completed', 'cmd_owner');
    }
    return runGateCommand(rec, cmd);
  }

  // ---- turns ----

  function readDisplayName(raw, rec, eff) {
    const { evt } = rec;
    const { name, reason } = checkDisplayName(raw, { policy, names: eff.names, rawIds: [evt.conversationId, evt.senderId, evt.messageId, eff.qq?.appId].filter(Boolean) });
    // One shared reason, so a line cannot be read as a content hit against a member. The value is never logged.
    if (!name) log('display_name', { eventKey: rec.eventKey, reason: reason === 'absent' ? 'absent' : 'rejected' });
    return name;
  }

  function buildTurn(rec, { cls, tier, required, fullAnswer = false, history, holdId, speaker = null }) {
    const { evt } = rec;
    return {
      turnId: randomUUID(),
      eventKey: rec.eventKey,
      groupKey: rec.groupKey,
      groupId: evt.conversationId,
      messageId: evt.messageId,
      senderId: evt.senderId,
      senderLabel: context.pseudonym(rec.groupKey, rec.senderKey),
      speakerLabel: speaker,
      cls,
      tier,
      required,
      ...(fullAnswer ? { fullAnswer: true } : {}),
      text: evt.text,
      history,
      inboundUrls: extractUrls(evt.text),
      replyReservationId: holdId,
      interjectLogId: rec.claimId ?? null,
      receivedAt: rec.receivedAt,
      msgTs: evt.timestampMs,
      deadlineAt: Math.min(evt.timestampMs ?? rec.receivedAt, rec.receivedAt) + PASSIVE_WINDOW_MS,
    };
  }

  // fin is how the turn ended. A turn that produced nothing because the provider or an abort stopped it
  // leaves its hold unsettled, and only the failure streak pauses paid work (plan: repeated failures).
  // An abort after a part went out is not that case: a reply reached the group and its cost is unknown.
  // retryHoldId: the hold of the client's one connect retry, if it took one (reserveRetryHold). A retry goes only after
  // the first request provably never left, which is the proof a turn that did not start is released on, so the first
  // hold is released and the retry's hold is settled from what the retry reports, as the one hold would be.
  function settleReply(turn, holdId, result, eff, fin, retryHoldId = null, inlineIds = []) {
    if (retryHoldId) {
      ledger.release(holdId);
      holdId = retryHoldId;
    }
    // Turned away before it ran, or never started: nothing was billed.
    if (result.started === false || (result.imageRejected && !result.usage)) {
      ledger.release(holdId);
      if (inlineIds.length > 0) tryQuietly(() => ledger.settleInlineSearch({ ids: inlineIds, used: 0, eventKey: turn.eventKey }));
      return;
    }
    // Direct Anthropic only (owner's decision, 2026-12-25): nothing there could ever settle such a row but the owner, and
    // three quick 529s took the day with them. On OpenRouter the Key's figure settles it. Whether Anthropic bills an
    // error it answers with no usage is not known (docs/provider-contract.md); the workspace's cap stands either way.
    if (result.httpError !== undefined && !result.usage && settleKind(eff) === 'anthropic' && settledAtNothing(result.httpError)) {
      ledger.release(holdId);
      if (inlineIds.length > 0) tryQuietly(() => ledger.settleInlineSearch({ ids: inlineIds, used: 0, eventKey: turn.eventKey }));
      log('settle_http_error', { eventKey: turn.eventKey, tier: turn.tier, httpStatus: result.httpError });
      return;
    }
    const known = replyCost(result.usage, eff);
    // anthropic-web-search: the turn's searches first. Their fees, and what the turn's tokens cost above the reply's own
    // hold (the result tokens), go on the search rows; the reply's row keeps the rest. Unknown counts stay at the holds.
    if (inlineIds.length > 0) {
      const used = result.inlineSearch ? result.inlineSearch.used : null;
      let overflow = 0;
      if (known) {
        const held = ledger.heldMicrosOf(holdId);
        overflow = Number.isInteger(held) ? Math.max(0, known.micros - held) : 0;
      }
      let leftover = overflow;
      try {
        leftover = ledger.settleInlineSearch({ ids: inlineIds, used, overflowMicros: overflow, eventKey: turn.eventKey }).leftoverMicros;
      } catch {
        log('ledger_error', { reason: 'search_settle' });
      }
      if (known && overflow > 0) known.micros = known.micros - overflow + leftover;
    }
    if (known) {
      ledger.settle(holdId, { actualMicros: known.micros, source: known.source, model: result.usage.model });
      priceUnexpected(known.flags);
      costAlerts(known, turn.eventKey);
      return;
    }
    log('settle_missing', { eventKey: turn.eventKey, tier: turn.tier });
    // False means a late usage event has already settled it.
    if (!ledger.markUnsettled(holdId)) return;
    const aborted = result.aborted === true || fin?.reason === 'aborted';
    const partSent = aborted && store.sendsForEvent(turn.eventKey).some((s) => s.state === 'sent');
    if (partSent || (!result.aborted && !result.hostError && !NO_OUTPUT.has(fin?.reason))) ledger.pausePaid('usage_missing', 'gate');
  }

  async function runTurn(rec, turn, holdId, eff) {
    const started = now();
    // The signal belongs to the gate: /stop, gate.stop() and the turn's deadline abort it.
    const flight = { aborted: false, replyBeforeStop: false, turnId: turn.turnId, rec, cls: turn.cls, droppedOnStop: false, controller: new AbortController(), retryHoldId: null, retryRefusal: null, inlineIds: [] };
    if (!flights.has(rec.groupKey)) flights.set(rec.groupKey, new Set());
    flights.get(rec.groupKey).add(flight);
    context.touch(rec.groupKey, started);
    if (stopped) flight.controller.abort(abortReason('shutdown'));
    running.add(flight);
    try {
      await runFlight(rec, turn, holdId, eff, flight, started);
    } finally {
      running.delete(flight);
      if (turn.trial === true) tryQuietly(() => noteTrialEnd(rec));
    }
  }

  // Whether the trial brought her back, for the log: a good call has lifted the pause by now (ledger.noteProviderOk),
  // and a failed one, or one that never got an answer (a stop, a refusal, a timeout), has left it, or a graver one.
  function noteTrialEnd(rec) {
    const left = store.getControl('paid_paused');
    log('paid_trial', { eventKey: rec.eventKey, groupKey: rec.groupKey, state: left === null ? 'resumed' : 'still_paused', reason: left });
  }

  async function runFlight(rec, turn, holdId, eff, flight, started) {
    let result;
    let fin;
    let hostRefused = false;
    // For a reply already being delivered: read while it waits for send-rate room, before each part, on a connect retry
    // and before it says it failed. One written for a person in danger still goes out.
    const ownerStopped = () => flight.aborted && !inDanger(rec, turn.cls);
    // The run may have handed over the whole reply while dispatchTurn has not returned yet. A /stop in that gap
    // aborts nothing for a person in danger: their reply goes out as it would once delivery had begun.
    const stopAborts = () => flight.aborted && !(flight.replyBeforeStop && inDanger(rec, turn.cls));
    let refusal = null;
    try {
      // A search asked for: before the primary call, under the turn's own signal. The search may take a
      // while, so what approveAndRun checked is checked again before the primary call is paid for.
      // Pictures are read beside it. A stop while they were read ends the turn here: nothing was paid for.
      const toRead = picturesOf(rec, turn);
      if (rec.search || toRead) {
        await Promise.all([rec.search ? runSearch(rec, turn, flight) : null, toRead ? readPictures(rec, turn, flight, toRead) : null]);
        if (toRead && flight.controller.signal.aborted) refusal = { state: 'failed', reason: 'aborted' };
        else if (!flight.aborted) refusal = refusalNow(rec, turn.cls);
        if (turn.imagesOn && !groupImagesOn(getEffective(), turn.groupId)) {
          turn.images = undefined;
          turn.imagesOn = false;
        }
      }
      if (!refusal) flight.inlineIds = claimInline(rec, turn);
      if (!refusal) {
        exit.beginTurn(turn);
        try {
          result = await callDispatch(turn, flight, eff);
        } catch {
          // Whether the model ran is unknown, so settlement treats it as having run.
          log('dispatch_error', { eventKey: rec.eventKey });
          result = { started: true, hostError: true, aborted: false, usage: null };
        }
        turn.images = undefined;
        if (result?.imageRejected) noteImageRejected(rec, result.imageRejected);
        hostRefused = result?.started === false;
        try {
          fin = await exit.finishTurn(turn.turnId, {
            hostError: !hostRefused && result?.hostError === true,
            // A turn that was refused before it started has nothing to send. This also clears it from the exit.
            aborted: hostRefused || result?.aborted === true || stopAborts(),
            ownerStopped,
            quotaLine: quotaLineOf(rec, turn, result, eff),
            usageWarn: !hostRefused && wantsUsageWarn(rec, turn, result, eff),
          });
        } catch {
          fin = { state: 'failed', reason: 'exit_refused' };
        }
      }
    } finally {
      // A /stop arriving after this point finds the reply already out.
      flights.get(rec.groupKey)?.delete(flight);
    }
    if (refusal) {
      if (refusal.reason === 'aborted') log('turn_end', { eventKey: rec.eventKey, groupKey: rec.groupKey, state: refusal.state, reason: refusal.reason, tier: turn.tier, durationMs: now() - started });
      return endAfterSearch(rec, turn, holdId, refusal);
    }
    if (flight.inlineIds.length > 0) noteInline(rec, result?.inlineSearch);
    // The first request never left and its retry was refused its own hold: the turn ends as a refused first hold ends it.
    const retryRefused = hostRefused && flight.retryRefusal ? flight.retryRefusal : null;
    if (retryRefused) fin = { state: retryRefused.state, reason: retryRefused.reason };
    else if (hostRefused) fin = { state: 'skipped', reason: result.reason ?? 'ingress' };
    rec.spoke = fin?.state === 'completed' || wentOut(rec.eventKey);
    rec.contentDropped = fin?.state === 'policy_dropped' || fin?.reason === 'platform_violation';
    crashpoint('before_settle');
    settleReply(turn, holdId, result ?? { started: true, usage: null }, eff, fin, flight.retryHoldId ?? null, flight.inlineIds);
    const state = TERMINAL.has(fin?.state) ? fin.state : 'failed';
    const reason = fin?.reason ?? (TERMINAL.has(fin?.state) ? fin.state : 'exit_refused');
    store.transition(rec.eventKey, ['dispatching', 'delivering'], state, { reason });
    log('turn_end', { eventKey: rec.eventKey, groupKey: rec.groupKey, state, reason, tier: turn.tier, durationMs: now() - started });
    if (turn.memberLine === true && fin?.memberLineSent === true) tryQuietly(() => store.markMemberNoticed(rec.groupKey, rec.evt.conversationId, rec.evt.senderId));
    // The usage warning was on this answer: what became of the part that carried it (exit.js settleUsageWarn).
    if (typeof fin?.usageWarn === 'string') log('usage_warn', { eventKey: rec.eventKey, groupKey: rec.groupKey, state: fin.usageWarn });
    noteOwnTurn(rec, turn, result, fin);
    if (retryRefused) {
      if (await noteRetryRefused(rec, turn, retryRefused.reason, ownerStopped())) rec.spoke = true;
    } else if (hostRefused) {
      if (await noteHostRefused(rec, turn, reason, ownerStopped())) rec.spoke = true;
    } else if (inDanger(rec, turn.cls) && !flight.droppedOnStop && await noteDangerLost(rec, turn, reason, stopAborts())) {
      rec.spoke = true;
    }
  }

  // Before the client's one connect retry of this turn's request: a second worst-case hold for that call, through the
  // same checks and in one transaction, as approveAndRun takes the first (decision of 2026-11-06, followed since
  // 2026-12-14). The first hold stays held until the turn settles. Refused, the client does not retry, and the turn ends
  // as approveAndRun ends a turn refused its hold (flight.retryRefusal). A failed read refuses, as budget.
  function reserveRetryHold(rec, turn, flight) {
    if (flight.retryHoldId || flight.retryRefusal) return false;
    const refuse = (state, reason) => {
      flight.retryRefusal = { state, reason };
      log('retry_hold', { eventKey: rec.eventKey, tier: turn.tier, state: 'refused', reason });
      return false;
    };
    const plan = REPLY_PLANS[turn.cls];
    if (!plan) return refuse('skipped', 'budget');
    let heldMicros;
    let eff;
    try {
      eff = getEffective();
      heldMicros = ledger.holdMicros(plan.hold);
    } catch {
      return refuse('skipped', 'budget');
    }
    if (!eff) return refuse('skipped', 'no_effective');
    if (eff.mode !== 'live') return refuse('dry_run', WOULD[turn.cls] ?? 'dry_run');
    let held;
    try {
      held = attempt(store, () => {
        const p = store.pauseState(rec.groupKey);
        if (p.global || p.group || p.terminal) throw new Refused('paused');
        if (turn.cls === 'interject' && p.interject) throw new Refused('interject_latch');
        const r = ledger.reserve({ tier: plan.tier, category: 'reply_retry', heldMicros, eventKey: rec.eventKey, model: eff.models.primary.id });
        if (!r.ok) throw new Refused(pausedRefusal(r.reason) ? 'paid_paused' : 'budget');
        return r.id;
      });
    } catch {
      return refuse('skipped', 'budget');
    }
    if (!held.ok) return refuse(held.reason === 'paused' ? 'paused' : 'skipped', held.reason);
    flight.retryHoldId = held.value;
    log('retry_hold', { eventKey: rec.eventKey, tier: turn.tier, state: 'held', heldMicros });
    return true;
  }

  // What approveAndRun's refusal does once the event has ended: a budget or paid pause tells the operator when the
  // person is in danger, and a required turn gets the line that names the reason. A pause says nothing.
  async function noteRetryRefused(rec, turn, reason, ownerStopped) {
    if (reason !== 'budget' && reason !== 'paid_paused') return false;
    if (inDanger(rec, turn.cls)) alertRefused(rec, reason);
    if (!turn.required || !exit || ownerStopped) return false;
    return sendRefusedLine(rec, turn.cls);
  }

  // What approveAndRun refuses a turn for, read again now: null when the turn may go on, else { state, reason } as
  // approveAndRun would end it. A failed read refuses.
  function refusalNow(rec, cls) {
    try {
      const eff = getEffective();
      if (!eff) return { state: 'skipped', reason: 'no_effective' };
      if (!stillAdmitted(eff, rec.evt.conversationId)) return { state: 'ignored', reason: 'admission' };
      if (eff.mode !== 'live') return { state: 'dry_run', reason: WOULD[cls] ?? 'dry_run' };
      const p = store.pauseState(rec.groupKey);
      if (p.global || p.group || p.terminal) return { state: 'paused', reason: 'paused' };
      const prov = providerOfEffective(eff);
      if (!prov || store.getControl(hardCapPauseKey(prov.kind)) !== null) return { state: 'skipped', reason: 'paid_paused' };
      // The trial past provider_fail passes here too, and nobody else.
      if (p.paid && ledger.paidTrial?.(rec.eventKey) !== true) return { state: 'skipped', reason: 'paid_paused' };
      return null;
    } catch {
      return { state: 'skipped', reason: 'no_effective' };
    }
  }

  // A turn refused after its search, before the primary call: the reply's hold is given back, as when approveAndRun
  // refuses one, and a paid pause gets the same line and alert.
  async function endAfterSearch(rec, turn, holdId, { state, reason }) {
    tryQuietly(() => ledger.release(holdId));
    end(rec, 'dispatching', state, reason);
    if (reason !== 'paid_paused') return;
    if (inDanger(rec, turn.cls)) alertRefused(rec, reason);
    if (turn.required && exit && await sendRefusedLine(rec, turn.cls)) rec.spoke = true;
  }

  // The search step (docs/search-contract.md section 6). The event is dispatching and the flight is registered, so a
  // /stop, a shutdown or the turn's deadline aborts it through the flight's signal. Both switches are read again here:
  // a search turned off while this waited does not run. Whatever happens, the turn goes on, with or without material.
  async function runSearch(rec, turn, flight) {
    const request = rec.search;
    rec.search = null;
    if (!searchStep) return;
    const eff = getEffective();
    if (!eff || eff.mode !== 'live' || !groupSearchOn(eff, turn.groupId)) return;
    const { evt } = rec;
    let out = null;
    try {
      out = await searchStep.run({
        eventKey: rec.eventKey,
        groupKey: rec.groupKey,
        request,
        prerule: rec.prerule === true,
        rawIds: [evt.conversationId, evt.senderId, evt.messageId, eff.qq?.appId].filter(Boolean),
        displayNames: [...(context?.displayNames(rec.groupKey) ?? []), rec.displayName].filter(Boolean),
        signal: flight.controller.signal,
        deadlineAt: turn.deadlineAt,
        // Before each call: a pause, dry-run or the group's switch that came during the search stops it.
        mayGoOn: () => refusalNow(rec, turn.cls) === null && groupSearchOn(getEffective(), turn.groupId),
      });
    } catch {
      log('search_error', { eventKey: rec.eventKey });
      out = { status: 'failed', items: [{ status: 'failed' }], sources: [] };
    }
    if (!out) return;
    turn.search = { status: out.status, items: out.items };
    turn.searchSources = out.sources;
    // Which provider gave the material: on perplexity-search the source line waits for the model's marker (search.js).
    if (typeof out.provider === 'string') turn.searchProvider = out.provider;
  }

  // ---- pictures (user's decision, 2026-12-22) ----

  const imageBadKey = (rec) => `image_bad:${rec.senderKey}:${shanghaiDay(now())}`;
  const imageUnclearKey = () => `image_unclear:${shanghaiDay(now())}`;

  // What this turn may read, in a group with the switch on: a real @, a reply to her or an addressed name, not a line
  // that hit a local rule and not one from a person in danger, whose answer waits for nothing. Sets turn.imagesOn, and
  // turn.images when no picture is to be read: over the person's hourly count, stopped for the day, or posted a moment
  // ago without being quoted. -> the pictures to read, or null
  function picturesOf(rec, turn) {
    if (!readImages || !groupImagesOn(getEffective(), turn.groupId)) return null;
    // A follow-up's pictures are not read; the note that she did not see one goes with it all the same.
    if (turn.cls === 'followup_addressed' && !inDanger(rec, turn.cls)) turn.imagesOn = true;
    if (!IMAGE_CLASSES.has(turn.cls) || rec.prerule === true || inDanger(rec, turn.cls)) return null;
    turn.imagesOn = true;
    const list = rec.evt.images ?? [];
    if (list.length === 0) {
      const by = pictureJustPosted(rec);
      if (by) turn.images = [{ from: 'earlier', by, status: 'not_read' }];
      // A quote, or a picture by its placeholder, with none to read: QQ gave it in a shape normalize does not take.
      if (rec.evt.msgType === 103 || rec.evt.placeholders?.includes('[图片]')) log('image_read', { eventKey: rec.eventKey, state: 'none', count: 0 });
      return null;
    }
    let refused = null;
    try {
      const at = now();
      if (store.peekCounter(imageBadKey(rec)) > 0 || store.peekCounter(imageUnclearKey()) >= IMAGE_UNCLEAR_PER_DAY) refused = 'off';
      else if (!store.bumpCounter(`image_sender:${rec.senderKey}:${hourBucket(at)}`, hourExpiry(at), getEffective()?.limits?.picturesPerSenderPerHour ?? PICTURES_PER_PERSON_DEFAULT).ok) refused = 'limited';
    } catch {
      refused = 'off';
    }
    if (!refused) return list;
    log('image_read', { eventKey: rec.eventKey, state: refused, count: list.length });
    turn.images = list.map((i) => ({ from: i.from, status: refused }));
    return null;
  }

  async function readPictures(rec, turn, flight, list) {
    try {
      turn.images = await readImages(list, { signal: flight.controller.signal, deadlineAt: turn.deadlineAt - IMAGE_TURN_RESERVE_MS, eventKey: rec.eventKey });
    } catch {
      log('image_error', { eventKey: rec.eventKey });
      turn.images = list.map((i) => ({ from: i.from, status: 'failed' }));
    }
    // Seen now: a follow-up must not be told that this picture was posted by itself and never read.
    if (turn.images.some((i) => i.from === 'own' && i.status === 'ok')) {
      recentPictures.set(rec.groupKey, (recentPictures.get(rec.groupKey) ?? []).filter((p) => p.arrival !== rec.arrival));
    }
  }

  function notePicture(rec) {
    if (!(rec.evt.images ?? []).some((i) => i.from === 'own')) return;
    const kept = [...(recentPictures.get(rec.groupKey) ?? []), { senderKey: rec.senderKey, at: now(), arrival: rec.arrival }];
    recentPictures.set(rec.groupKey, kept.slice(-RECENT_PICTURES));
  }

  // 'self' when the person posted one just before, else 'other' when someone did, else null.
  function pictureJustPosted(rec) {
    const fresh = (recentPictures.get(rec.groupKey) ?? []).filter((p) => p.arrival < rec.arrival && rec.receivedAt - p.at <= RECENT_PICTURE_MS);
    if (fresh.length === 0) return null;
    return fresh.some((p) => p.senderKey === rec.senderKey) ? 'self' : 'other';
  }

  // The provider turned the request away. A picture named as the cause: this person's pictures are not read again today.
  // Unclear: nobody is blamed, and at IMAGE_UNCLEAR_PER_DAY no picture is read until tomorrow. The turn costs nothing
  // either way (settleReply), so without these the same picture could be tried without end.
  function noteImageRejected(rec, how) {
    tryQuietly(() => {
      const at = now();
      store.addAlert('image_rejected', { eventKey: rec.eventKey, groupKey: rec.groupKey, reason: how });
      if (how === 'explicit') store.bumpCounter(imageBadKey(rec), dayExpiry(at));
      else if (store.bumpCounter(imageUnclearKey(), dayExpiry(at)).value === IMAGE_UNCLEAR_PER_DAY) store.addAlert('image_paused', { count: IMAGE_UNCLEAR_PER_DAY });
    });
  }

  // anthropic-web-search (docs/search-contract.md, "Inline search"): the searches a turn may make, claimed before the
  // primary call, each through claimSearch (the per-answer and day counts, the search pauses, the search tier and its
  // hold), so the request offers the tool capped at what was claimed. None claimed: no tool, and the turn is answered
  // without one. Only in a group with search on, in live, for a real @, a reply to her or an addressed name, not for a
  // line that hit a local rule and never for the crisis route. -> the claims' ids
  function claimInline(rec, turn) {
    const eff = getEffective();
    const search = searchOfEffective(eff);
    if (!search || !searchInline(search.provider) || eff.mode !== 'live' || !groupSearchOn(eff, turn.groupId)) return [];
    // The trial past a provider_fail pause carries no search, even when the pause ended since it began.
    if (turn.trial === true) return [];
    if (!INLINE_SEARCH_CLASSES.has(turn.cls) || rec.prerule === true || isCrisis(rec) || !rec.evt.hasUserText) return [];
    const ids = [];
    let reason = null;
    for (let i = 0; i < search.perAnswer; i += 1) {
      let c;
      try {
        c = ledger.claimSearch({ eventKey: rec.eventKey });
      } catch {
        c = { ok: false, reason: 'error' };
      }
      if (!c.ok) {
        reason = c.reason;
        break;
      }
      ids.push(c.id);
    }
    log('search_inline_claim', { eventKey: rec.eventKey, groupKey: rec.groupKey, count: ids.length, reason });
    if (ids.length > 0) turn.inlineSearch = { maxUses: ids.length };
    return ids;
  }

  // After an inline search: the search service's health, and the queries checked after the fact for the shapes the
  // gate would have kept on this machine: the program cannot stop the model's query before it leaves. A flagged query
  // alerts. One that holds an id of QQ's or a secret of this process, or QQ's own mention markup, also pauses search for
  // every group until the owner clears it (clo budget clear-search-pause). The rest only look like something private (a
  // stock code, U23, a site's name, a public handle, a member called 天气), and one ordinary question must not end search
  // in every group (owner's decision, 2026-12-25). The two that pause are looked for on their own: cleanQuery answers
  // with its first reason only, a member id is a long number to it before it is a leak, and any @ is a mention to it.
  function noteInline(rec, inline) {
    if (!inline) return;
    tryQuietly(() => {
      if (inline.failed > 0) ledger.noteSearchError({ provider: SEARCH_INLINE });
      else if (inline.results > 0) ledger.noteSearchOk();
    });
    const eff = getEffective();
    const { evt } = rec;
    const rawIds = [evt.conversationId, evt.senderId, evt.messageId, eff?.qq?.appId].filter(Boolean);
    const displayNames = [...(context?.displayNames(rec.groupKey) ?? []), rec.displayName].filter(Boolean);
    const reasons = new Set();
    let pause = false;
    for (const q of Array.isArray(inline.queries) ? inline.queries : []) {
      if (typeof q !== 'string') continue;
      for (const [found, why] of [[leaksId(q, rawIds), 'leak'], [hasMentionMarkup(q), 'mention']]) {
        if (!found) continue;
        reasons.add(why);
        pause = true;
      }
      const c = cleanQuery(q, { policy, rawIds, displayNames, lengthCheck: false });
      if (!c.ok && FLAGGED_QUERY.has(c.reason)) reasons.add(c.reason);
    }
    if (reasons.size === 0) return;
    const reason = [...reasons].sort().join(' ');
    const state = pause ? 'paused' : 'noted';
    if (pause) tryQuietly(() => ledger.pauseSearch('query_flagged', 'gate'));
    tryQuietly(() => store.addAlert('search_query_flagged', { reason, state }));
    log('search_query_flagged', { eventKey: rec.eventKey, groupKey: rec.groupKey, reason, state });
  }

  // A check that fails counts as a leak: what could not be read is not taken for harmless.
  function leaksId(query, rawIds) {
    try {
      return policy.checkLeak(plainQuery(query), { secrets: secrets(), rawIds }).hit === true;
    } catch {
      return true;
    }
  }

  // The gate's deadline aborts the run, and
  // a run that has not ended within the grace after any abort is left behind: its hold stays unsettled, any late text
  // finds the turn closed at the exit, and late usage still settles the hold.
  // eff: the effective config the turn's hold was made under, so late usage is priced as settleReply prices it (the
  // dearer of that price and the current one).
  async function callDispatch(turn, flight, eff) {
    const { signal } = flight.controller;
    let run;
    try {
      // reserveRetry: asked before the client's one connect retry, which goes only if it says true.
      run = Promise.resolve(dispatchTurn(turn, { signal, reserveRetry: () => reserveRetryHold(flight.rec, turn, flight) }));
    } catch (err) {
      run = Promise.reject(err);
    }
    let graceTimer = null;
    let onAbort = null;
    const abandoned = new Promise((resolve) => {
      onAbort = () => {
        graceTimer = setTimer(() => resolve(ABANDONED), ABORT_GRACE_MS);
        graceTimer?.unref?.();
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort, { once: true });
    });
    const deadline = setTimer(() => flight.controller.abort(abortReason('deadline')), Math.max(turn.deadlineAt - now(), 0));
    deadline?.unref?.();
    try {
      const outcome = await Promise.race([run, abandoned]);
      if (outcome !== ABANDONED) return outcome;
      log('turn_abandoned', { eventKey: turn.eventKey, groupKey: turn.groupKey, tier: turn.tier });
      run.then((late) => tryQuietly(() => {
        const known = replyCost(late?.usage, eff ?? getEffective());
        if (known) {
          ledger.applyLateUsage(turn.eventKey, { actualMicros: known.micros, source: known.source, model: late.usage.model });
          priceUnexpected(known.flags);
          costAlerts(known, turn.eventKey);
        }
      }), () => {});
      return { started: true, hostError: false, aborted: true, usage: null };
    } finally {
      clearTimer(deadline);
      if (graceTimer) clearTimer(graceTimer);
      signal.removeEventListener('abort', onAbort);
    }
  }

  // After the turn's row is closed. The provider streak is counted here: an abort says nothing about the model, and a
  // refused start ran nothing. Only a failure the runner blamed on the provider (it carries info) counts against it. A
  // refusal, a tool call, an odd ending or empty text is a failed turn the provider still answered (it reports usage),
  // which counts as a good call. A failed turn with neither, such as a call cut early to keep the passive
  // window, says nothing about the provider and leaves the streak alone. Then her
  // posted words join the group's memory ring. Only parts the exit reports as sent or possibly out are kept: a reply
  // dropped for its content, one QQ refused, a fixed line and provider text never get there.
  // A posted answer to someone also opens their follow-up anchor, and her declining a follow-up closes it.
  function noteOwnTurn(rec, turn, result, fin) {
    if (result && result.started !== false && result.aborted !== true) {
      tryQuietly(() => {
        const info = result.info && typeof result.info === 'object' ? result.info : null;
        if (result.hostError !== true) ledger.noteProviderOk();
        else if (info) ledger.noteProviderError({ httpStatus: info.status ?? null, limitSource: info.limitSource ?? null });
        else if (result.usage) ledger.noteProviderOk();
      });
    }
    const posted = Array.isArray(fin?.posted) ? fin.posted.filter((p) => typeof p === 'string' && p) : [];
    if (posted.length > 0) {
      context.pushOwn(rec.groupKey, { text: posted.join('\n'), ts: now(), answers: rec.eventKey });
      armSweep();
      armOwnSweep();
      if (ANCHOR_CLASSES.has(turn.cls) && groupFollowUpOn(getEffective(), turn.groupId) && !notNewerThanStop(rec)) {
        anchors.open(rec.groupKey, rec.senderKey, {
          at: now(), chain: turn.cls === 'followup_addressed' ? rec.inRow : 0, answersEventKey: rec.eventKey, arrival: rec.arrival, upTo: rec.seenUpTo,
        });
      }
    } else if (turn.cls === 'followup_addressed' && fin?.state === 'silent' && fin.reason === 'no_reply') {
      anchors.close(rec.groupKey, rec.senderKey);
    }
  }

  // A running turn for a person in danger that ended without its reply: an abort, a pause, the deadline or a refusal at
  // the exit. The operator always hears, and a shutdown has its own alert. A /stop is the one abort that leaves time to
  // say anything, so the person gets the failure line unless some of the reply reached them. That line alone passes the
  // hourly cap, and does not use it up. Its alert is raised once the line is settled and says whether it went out.
  // Returns whether it went out.
  async function noteDangerLost(rec, turn, reason, ownerAborted) {
    if (reason === 'exit_refused' && (stopped || exit?.isStopped?.() === true)) {
      alertDropped(rec);
      return false;
    }
    if (!REPLY_LOST.has(reason)) {
      // An @ would have a fixed line here. A follow-up has nothing, whether it failed, was dropped for its content or she
      // declined, so the operator at least hears.
      if (turn.cls === 'followup_addressed' && !rec.spoke) alertRefused(rec, rec.contentDropped ? 'reply_dropped' : reason);
      return false;
    }
    if (reason !== 'aborted') {
      alertRefused(rec, reason);
      return false;
    }
    const why = ownerAborted ? 'owner_stop' : 'aborted';
    // gate.stop() aborts the run itself, so an abort that was not a /stop may be the shutdown.
    if (!ownerAborted) {
      alertMissed(rec, why);
      return false;
    }
    if (!turn.required || wentOut(rec.eventKey)) {
      alertRefused(rec, why);
      return false;
    }
    let fixed = null;
    try {
      fixed = await exit.sendFixed(refOf(rec), 'modelFailed', { exemptFromCap: true });
    } finally {
      const state = fixed?.sent === true ? 'line_sent' : 'line_refused';
      store.addAlert('crisis_refused', { eventKey: rec.eventKey, groupKey: rec.groupKey, reason: why, state });
    }
    log('fixed_line', { eventKey: rec.eventKey, kind: 'modelFailed', reason: fixed?.reason ?? null });
    return fixed?.sent === true;
  }

  // Read from the sends, not the turn's reason: a reply cut off after its first part, a post nobody can confirm and a
  // failure line that really went out all count, and one that was held back does not. A failed read costs at worst a
  // double answer.
  function wentOut(eventKey) {
    try {
      return store.sendsForEvent(eventKey).some((s) => MAY_BE_OUT.has(s.state));
    } catch {
      return false;
    }
  }

  // Nothing ran and nothing was said. The hold is released, and anything already spent stays spent: giving it back
  // would buy a decision for every message while turns keep being refused. Returns whether a line went out after all.
  async function noteHostRefused(rec, turn, reason, ownerStopped) {
    const kind = reason === 'expired_before_dispatch' ? reason : 'host_refused';
    store.addAlert(kind, { eventKey: rec.eventKey, groupKey: rec.groupKey, reason });
    if (!turn.required || ownerStopped) return false;
    const fixed = await exit.sendFixed(refOf(rec), 'modelFailed');
    log('fixed_line', { eventKey: rec.eventKey, kind: 'modelFailed', reason: fixed?.reason ?? null });
    return fixed?.sent === true;
  }

  // G14's refusal. Work that waited reads it too, so no decision is bought for a turn G14 would refuse.
  const exitRefuses = () => !exit || exit.accountOk?.() === false;

  // A line with its own decision or turn still to come stays out of this turn's history, or the group sees it answered
  // twice. So does a line merged into such a line, which that turn speaks for, and no other. Each comes back when that
  // event ends, merged or skipped included. A row older than the dispatch deadline can get no turn any more, so one stuck
  // open hides nothing for long. The same person's earlier lines stay in, even at the cost of a double answer: a reply to
  // someone in danger, or an @ saying "that one above", must not be written without the words just before it.
  // Nor does a later line of theirs that only waits as a follow-up: without the switch it is chat and stays in, and an
  // @ is often finished in a second message. This turn then answers both (rec.seenUpTo), and that line is judged no more.
  // This runs with a hold taken, so a failed read costs at worst a double answer, never the turn.
  function hiddenLines(rec, eff, cls) {
    rec.seenUpTo = rec.arrival;
    try {
      const since = now() - eff.window.dispatchDeadlineMs;
      const hide = new Set(store.openEventKeys(rec.groupKey, OWN_TURN_CLASSES, since));
      for (const { eventKey, mergedInto } of store.mergedIntoOpen(rec.groupKey, OWN_TURN_CLASSES, since)) {
        if (mergedInto !== rec.eventKey) hide.add(eventKey);
      }
      for (const key of context.ownEarlier(rec.groupKey, rec.senderKey, rec.arrival)) hide.delete(key);
      if (cls !== 'followup_addressed' && ANCHOR_CLASSES.has(cls)) {
        const theirs = new Set(context.ownEarlier(rec.groupKey, rec.senderKey));
        const waiting = store.openEventKeys(rec.groupKey, ['followup'], since).filter((key) => theirs.has(key));
        for (const key of waiting) hide.delete(key);
        for (const { eventKey, mergedInto } of store.mergedIntoOpen(rec.groupKey, ['followup'], since)) if (waiting.includes(mergedInto)) hide.delete(eventKey);
        rec.seenUpTo = arrivals;
      }
      for (const key of rec.heldBack) hide.add(key);
      return hide;
    } catch (err) {
      log('history_hide_error', { eventKey: rec.eventKey, groupKey: rec.groupKey, kind: String(err?.name ?? 'Error').slice(0, 32) });
      return new Set();
    }
  }

  // G14, G15, G16. rec.claimId is the interject claim, if any.
  async function approveAndRun(rec, cls, from) {
    const plan = REPLY_PLANS[cls];
    const finishRefused = async (state, reason) => {
      dropClaim(rec);
      end(rec, from, state, reason);
      if (reason !== 'budget' && reason !== 'paid_paused') return;
      // The failure line has an hourly cap and tells the operator nothing, so danger raises an alert as well.
      if (inDanger(rec, cls)) alertRefused(rec, reason);
      if (plan.required && exit) await sendRefusedLine(rec, cls);
    };

    if (stopped) {
      if (inDanger(rec, cls)) alertDropped(rec);
      return finishRefused('restart_dropped', 'restart');
    }
    const eff = getEffective();
    if (!eff) return finishRefused('skipped', 'no_effective');
    if (!stillAdmitted(eff, rec.evt.conversationId)) return finishRefused('ignored', 'admission');
    if (eff.mode !== 'live') return finishRefused('dry_run', WOULD[cls]);
    if (exitRefuses()) return finishRefused('failed', 'exit_refused');
    const at = now();
    if (at - rec.receivedAt > eff.window.dispatchDeadlineMs) {
      store.addAlert('expired_before_dispatch', { eventKey: rec.eventKey, groupKey: rec.groupKey });
      await finishRefused('skipped', 'expired_before_dispatch');
      return sayDropped(rec, 'missed');
    }
    let heldMicros;
    try {
      heldMicros = ledger.holdMicros(plan.hold);
    } catch {
      return finishRefused('skipped', 'budget');
    }

    const approved = attempt(store, () => {
      const p = store.pauseState(rec.groupKey);
      if (p.global || p.group || p.terminal) throw new Refused('paused');
      if (cls === 'interject' && p.interject) throw new Refused('interject_latch');
      const r = ledger.reserve({ tier: plan.tier, category: 'reply', heldMicros, eventKey: rec.eventKey, model: eff.models.primary.id, trial: TRIAL_CLASSES.has(cls) });
      if (!r.ok) throw new Refused(pausedRefusal(r.reason) ? 'paid_paused' : 'budget');
      if (!store.transition(rec.eventKey, from, 'approved')) throw new Refused('gone');
      // Crisis stays a routing state: its class is not kept on the row.
      if (cls !== 'crisis') store.setClass(rec.eventKey, cls);
      return r;
    });
    if (!approved.ok) {
      if (approved.reason === 'gone') return dropClaim(rec);
      return finishRefused(approved.reason === 'paused' ? 'paused' : 'skipped', approved.reason);
    }
    const holdId = approved.value.id;
    // Let through a provider_fail pause to see whether the provider answers again. A search asked for before the pause
    // began is dropped: the trial is one plain call.
    const isTrial = approved.value.trial === true;
    if (isTrial) {
      rec.search = null;
      log('paid_trial', { eventKey: rec.eventKey, groupKey: rec.groupKey, state: 'started' });
    }
    crashpoint('approved');

    const dispatching = attempt(store, () => {
      if (!store.transition(rec.eventKey, 'approved', 'dispatching')) throw new Refused('gone');
      if (rec.claimId && !store.consumeInterject(rec.claimId, now())) throw new Refused('inflight');
    });
    if (!dispatching.ok) {
      ledger.release(holdId);
      dropClaim(rec);
      if (dispatching.reason !== 'gone') end(rec, 'approved', 'skipped', dispatching.reason);
      return undefined;
    }
    crashpoint('dispatching');

    // Read from the effective just checked above, so a switch turned off while this waited counts.
    const showNames = showsNames(groupOf(eff, rec.evt.conversationId));
    const code = context.pseudonym(rec.groupKey, rec.senderKey);
    const displayName = showNames ? rec.displayName : null;
    const hide = hiddenLines(rec, eff, cls);
    const turn = buildTurn(rec, {
      cls, tier: plan.tier, required: plan.required, fullAnswer: plan.fullAnswer, holdId,
      history: showNames
        ? context.history(rec.groupKey, rec.eventKey, now(), { showNames: true, current: { sender: code, displayName }, hide })
        : context.history(rec.groupKey, rec.eventKey, now(), { hide }),
      speaker: displayName ? speakerLabel(code, displayName) : null,
    });
    turn.memberLine = wantsMemberLine(rec, cls, eff);
    const quoted = quotedOf(rec, cls, { showNames, current: { sender: code, displayName } });
    if (quoted) turn.quoted = quoted;
    if (inDanger(rec, cls)) turn.noGoOn = true;
    if (wantsPlayful(rec, cls, eff, quoted)) turn.tone = 'playful';
    if (isTrial) turn.trial = true;
    return runTurn(rec, turn, holdId, eff);
  }

  // Whether this turn carries the playful tone (tone.js). From the effective checked just before, so a change of tone
  // counts from the next message. Never where someone may be in danger by any sign this gate has, nor on a line that
  // hit a local rule: she has to be serious there, and the program does not leave that to the tone's own text. The signs:
  // this message; what the same person said in this group within the last hour, since the line after such a one ("你不懂")
  // seldom names it; and the line this one quotes, whoever said it.
  function wantsPlayful(rec, cls, eff, quoted) {
    if (groupTone(eff, rec.evt.conversationId) !== 'playful') return false;
    if (inDanger(rec, cls) || rec.prerule === true || soundsLikeDanger(quoted?.body)) return false;
    return !(now() - (dangerSaid.get(dangerKey(rec)) ?? -Infinity) < HOUR);
  }

  const dangerKey = (rec) => `${rec.groupKey}|${rec.senderKey}`;

  function noteDanger(rec) {
    const at = now();
    if (dangerSaid.size > 1000) {
      for (const [k, t] of dangerSaid) if (at - t >= HOUR) dangerSaid.delete(k);
    }
    dangerSaid.set(dangerKey(rec), at);
  }

  // The message this one quotes, for a real @, a reply to her or an addressed name: a line still in this group's memory
  // first (user's decision, 2026-12-23), and when the memory has none, the text QQ attaches to the quote (owner's
  // decision, 2026-12-24: "允许读附带原文"; attachedQuote below). { found: false }: it quotes something she cannot see.
  // Null: it quotes nothing, which is also what a message that arrives attached to itself gets (attachedQuote).
  // A picture that is quoted has its own note. Not for a person in danger, whose turn is what it always was.
  // Three keys, all only ever matched against lines in the ring. The ref_msg_idx of message_scene.ext: her lines through
  // bot_refs, a member's by the hash of that line's own msg_idx. Then, on type 103 when that found nothing and the
  // index is not one of hers (one exception, below): the index of the first element that has one, against members'
  // lines only. Then, under the same conditions and when that found nothing either: the text QQ attaches, compared
  // whole against members' own words (owner's decision, 2026-12-24, compare only). There it is a key and no more: what
  // the model gets is the line the ring holds. A text under 8 characters is not used as a key: short lines repeat in a
  // group. With a longer one a limit stays: when the quoted line is not held and another member's held line has
  // exactly the same words, that line is handed on as the quoted one, under its own speaker, and not the line that is
  // not held. The asking message is in the ring by now and is never its own quote. That any of the three finds a
  // member's line on real QQ is not known (docs/group-chat-design.md, "Quoted line"); the log line carries what the
  // next test needs.
  // Last, when the ring gave nothing: the attached text itself is read as the quoted line (attachedQuote). It is her
  // own earlier answer, or a line the program sent for her, only when bot_refs knows the ext index and the element
  // carries no index or that same one. Otherwise nobody knows who said it, and the turn says so. One case of that:
  // the ext index is hers and the element carries a text under another index. That text is some other message's, so
  // the element index and the text are first tried against members' lines, as for an index that is not hers, and a
  // held member line wins. The log says state attached or attached_own and via attached, and nothing of the text: no
  // length, no hash.
  function quotedOf(rec, cls, { showNames, current }) {
    const idx = rec.evt.refMsgIdx;
    if (typeof idx !== 'string' || !idx || !QUOTE_CLASSES.has(cls) || inDanger(rec, cls)) return null;
    try {
      const at = now();
      const refKey = store.key(idx);
      const answers = store.botRefEvent(refKey, rec.groupKey);
      const opts = { showNames, current, skipEventKey: rec.eventKey };
      let line = context.quoted(rec.groupKey, { refKey, answers }, at, opts);
      let via = line ? 'ext' : null;
      const elemIdx = quoteElemOf(rec.evt);
      const elemText = quoteTextOf(rec.evt);
      // The ext index is hers, and the element carries a text under another index: by QQ's own data that text is some
      // other message's. The two member lookups then run as for an index that is not hers, so a held member line wins,
      // and the text is never handed on as her words.
      const elsewhere = answers !== null && elemIdx !== null && elemIdx !== idx && elemText !== null;
      const members = answers === null || elsewhere;
      if (!line && members && elemIdx !== null && elemIdx !== idx) {
        line = context.quoted(rec.groupKey, { refKey: store.key(elemIdx) }, at, opts);
        if (line) via = 'elem';
      }
      // textCmp short: the attached text is under the length a key needs (context.js TEXT_KEY_MIN_CHARS), so it was
      // not used and no line came from it; textEq is still how many held member lines were equal, for the field test.
      let textCmp = 'none';
      let textEq = null;
      let textNear = null;
      if (!line && members && elemText !== null) {
        const byText = context.quotedByText(rec.groupKey, elemText, at, opts);
        line = byText.line;
        if (line) via = 'text';
        textCmp = byText.short ? 'short' : line ? 'hit' : 'miss';
        if (textCmp === 'miss') textNear = byText.near;
        else textEq = byText.equal;
      }
      const attached = line ? null : attachedQuote(rec, elemIdx);
      const self = attached === SELF_ATTACHED;
      const read = attached !== null && !self;
      // Hers only when QQ's own data does not say otherwise: bot_refs knows the ext index, and the element carries no
      // index or that same one.
      const hers = answers !== null && !elsewhere;
      const state = line ? (line.own ? 'own' : 'member') : !read ? 'none' : hers ? 'attached_own' : 'attached';
      log('quote', {
        eventKey: rec.eventKey, groupKey: rec.groupKey, state, reason: line || read ? null : answers ? 'own_gone' : 'unknown', via: read ? 'attached' : via,
        textCmp, textEq, textNear,
        ...quoteFacts(rec, idx, elemIdx, at, line),
      });
      if (line) return { found: true, own: line.own, newest: line.newest, sender: line.sender, body: line.body };
      // No sender: the element names no author. own: a message of hers, by the rule above.
      if (read) return { found: true, attached: true, own: hers, newest: false, body: attached };
      // The message is attached to itself: it quotes nothing, so the turn gets no quote and no note about one. The log
      // line above is the one any miss gets.
      if (self) return null;
      // Hers, but not kept: an older answer, or a line the program sent, which never enters the memory.
      return (rec.evt.images ?? []).some((i) => i.from === 'quoted') ? null : { found: false, own: answers !== null };
    } catch {
      log('quote', { eventKey: rec.eventKey, groupKey: rec.groupKey, state: 'none', reason: 'error' });
      return null;
    }
  }

  // The element index of a type-103 message, or null. Other types carry none that means a quote.
  const quoteElemOf = (evt) => (evt.msgType === 103 && typeof evt.quoteElemIdx === 'string' && evt.quoteElemIdx ? evt.quoteElemIdx : null);

  // The text QQ attaches to a type-103 message, or null. normalize.js has left out an empty one and one over its cap.
  const quoteTextOf = (evt) => (evt.msgType === 103 && typeof evt.quoteElemText === 'string' && evt.quoteElemText ? evt.quoteElemText : null);

  // The last step of quotedOf: the attached text as the quoted line, when the ring had none (owner's decision,
  // 2026-12-24: "允许读附带原文", which relaxes the rule of 2026-12-23 that this text is never read). What comes back
  // goes to the primary turn only, at most QUOTED_TOKENS, shortened as a quoted line from the ring is. It is never put
  // on the ring, stored, logged or measured for the log, and the decision model never gets it. Any length is read: the
  // 8 characters are for using a text as a key.
  // Null, which the caller treats as any miss, when there is no such text, or when the text hits a local rule,
  // checked as a member's line is before it enters the ring, a throw counting as a hit: then it is not read.
  // SELF_ATTACHED when the text is this message's own: the element carries this message's index, or its words are
  // this message's words (an @ with a picture is reported to arrive with itself attached). A message is never its own
  // quote, and such a message quotes nothing: the caller gives the turn no quote at all. Nothing here logs, counts or
  // stores which of these it was: the log line is the same for all of them, and the project keeps no record of rule
  // hits.
  function attachedQuote(rec, elemIdx) {
    const { evt } = rec;
    const text = quoteTextOf(evt);
    if (text === null) return null;
    if (elemIdx !== null && elemIdx === evt.msgIdx) return SELF_ATTACHED;
    if (comparable(text) === comparable(evt.body)) return SELF_ATTACHED;
    try {
      if (policy.check(text).hit === true) return null;
    } catch {
      return null;
    }
    return fitBothEnds(text, QUOTED_TOKENS);
  }

  // What the quote line says beside the result, for telling why a member's line was or was not found: shapes and
  // counts only, never an index, a hash of a member line, any text or a length of text. kind: the message type. elem:
  // the element index against the ext value, with elemLen, elemPrefix. held, keyed: the group's other member lines in
  // memory, and how many have an index; they are about all of those lines, not about the quoted one. ownIdx, refLen,
  // refPrefix: whether this message, a member's like any other, carries its own msg_idx, and that index's shape.
  // About the line that was found, and only then: foundIdx, whether that member line has an index of its own, with
  // foundLen, foundPrefix (null for her own line). When no line was found: newestLen, newestPrefix, the index shape of
  // the newest held member line that has one, which need not be the quoted line. A failure here leaves the line
  // without them and the lookup's result as it is.
  function quoteFacts(rec, idx, elemIdx, at, line) {
    try {
      const { evt } = rec;
      const own = typeof evt.msgIdx === 'string' && evt.msgIdx ? refShape(evt.msgIdx) : null;
      const elemShape = elemIdx === null ? null : refShape(elemIdx);
      const { held, keyed, newest } = context.memberIndexes(rec.groupKey, at, { skipEventKey: rec.eventKey });
      const member = line && !line.own ? line : null;
      const foundIdx = member ? (member.indexed ? 'present' : 'absent') : null;
      return {
        kind: evt.msgType === 103 ? 't103' : evt.msgType === 0 ? 't0' : 'other',
        elem: elemIdx === null ? 'absent' : elemIdx === idx ? 'same' : 'differs',
        elemLen: elemShape?.refLen ?? null,
        elemPrefix: elemShape?.refPrefix ?? null,
        held,
        keyed,
        ownIdx: own ? 'present' : 'absent',
        refLen: own?.refLen ?? null,
        refPrefix: own?.refPrefix ?? null,
        foundIdx,
        foundLen: member?.idxShape?.refLen ?? null,
        foundPrefix: member?.idxShape?.refPrefix ?? null,
        newestLen: line ? null : newest?.refLen ?? null,
        newestPrefix: line ? null : newest?.refPrefix ?? null,
        quoteShape: typeof evt.quoteShape === 'string' ? evt.quoteShape : null,
        extKeys: typeof evt.extKeys === 'string' ? evt.extKeys : null,
      };
    } catch {
      return {};
    }
  }

  // The one-line notice at the end of a member's first reply in a told group. Not for a person in danger, and not once
  // their salted hash is on the list. A failed read gives no line.
  function wantsMemberLine(rec, cls, eff) {
    if (!MEMBER_LINE_CLASSES.has(cls) || inDanger(rec, cls)) return false;
    const group = groupOf(eff, rec.evt.conversationId);
    if (group?.memberLine !== true || !noticedNow(rec, eff, group)) return false;
    try {
      return !store.memberNoticed(rec.groupKey, rec.evt.conversationId, rec.evt.senderId);
    } catch {
      return false;
    }
  }

  // The once-a-day usage warning (owner's decision, 2026-12-24): whether this answer should end with it. Only an answer
  // someone asked for (a real @, a reply to her, a name judged addressed to her), never an interjection and never an
  // answer to a person in danger. Due when today's usage has reached budget.warnAtPercent of the line it is compared
  // with (ledger.usedBefore): what was used before this message, plus what this answer's own model call has just
  // reported, so the answer that crosses the threshold carries the line itself. The worst-case holds of turns still
  // running, this one's included, are not usage. The percent is read now, so clo config set takes effect at once; an
  // effective file without the key, or with 0, means off. A failed read gives no line. The exit places and claims it.
  function wantsUsageWarn(rec, turn, result, eff) {
    if (turn.required !== true || inDanger(rec, turn.cls)) return false;
    try {
      const percent = getEffective()?.budget?.warnAtPercent;
      if (!Number.isInteger(percent) || percent < 1 || percent > 99) return false;
      const used = ledger.usedBefore?.({ eventKey: rec.eventKey }) ?? null;
      if (!used || !(used.warnLineMicros > 0)) return false;
      const own = replyCost(result?.usage, eff)?.micros ?? 0;
      return (used.usedMicros + own) * 100 >= percent * used.warnLineMicros;
    } catch {
      return false;
    }
  }

  // ---- addressed lane ----

  // One count per person per hour, shared by @, reply-to-bot and named replies.
  const senderCounter = (rec, at) => `sender_addr:${rec.senderKey}:${hourBucket(at)}`;
  const nameDecisions = (rec, at) => `name_dec:${rec.groupKey}:${hourBucket(at)}`;

  function takeSenderSlot(rec, eff) {
    const at = now();
    return store.bumpCounter(senderCounter(rec, at), hourExpiry(at), eff.limits.perSenderAddressedPerHour).ok;
  }

  function runAddressed(rec) {
    return guarded(rec, async () => {
      if (stoppedByOwner(rec)) return end(rec, 'queued', 'skipped', 'owner_stop');
      const eff = getEffective();
      if (eff && !takeSenderSlot(rec, eff)) {
        if (isCrisis(rec)) return judgeOverRate(rec);
        end(rec, 'queued', 'skipped', 'sender_rate');
        return sayDropped(rec, 'askedOften');
      }
      if (eff && wantsSearchDecision(rec, eff)) return searchThenRun(rec, eff);
      return approveAndRun(rec, rec.cls, 'queued');
    });
  }

  // ---- search ----

  // Whether a decision may ask about search for this message: a search step, search on in this group,
  // live, and a search that could be claimed now. Not for a person in danger: their answer is not held up for it.
  // cls: the class the reply will have. Its hold and the decision's are taken before the search is claimed, so the
  // search tier is read with both in it.
  function searchable(rec, eff, cls) {
    if (!searchStep || !eff || eff.mode !== 'live' || !groupSearchOn(eff, rec.evt.conversationId)) return false;
    // The inline search buys no decision: the primary model decides inside its own turn.
    if (searchInline(searchOfEffective(eff)?.provider)) return false;
    if (isCrisis(rec) || !rec.evt.hasUserText) return false;
    let extraMicros;
    try {
      extraMicros = ledger.holdMicros('search_decision') + ledger.holdMicros(REPLY_PLANS[cls].hold);
    } catch {
      return false;
    }
    const reason = ledger.searchRoomReason?.({ extraMicros });
    if (reason === null) return true;
    // Says why no search was asked about (the daily count used up, a pause, the tier), so the log does not leave it
    // to be inferred from a missing line.
    if (typeof reason === 'string') log('search_decision', { eventKey: rec.eventKey, groupKey: rec.groupKey, reason, state: 'not_asked' });
    return false;
  }

  // A real @ or a reply to her buys one decision that only asks whether to search (decision D1). Not while the group
  // is paused, where the reply would be refused anyway. Not for a line that hit a local rule either: the step would
  // refuse its search anyway, and the decision would send the line and its context out once more for nothing.
  function wantsSearchDecision(rec, eff) {
    if (rec.prerule === true) return false;
    const p = store.pauseState(rec.groupKey);
    if (p.global || p.group || p.terminal) return false;
    return searchable(rec, eff, rec.cls);
  }

  // Claim, caps and hold commit together, as for any decision. It counts against the decision caps, pays from the
  // addressed tier, and a decision breaker that is open means no search, never no answer.
  function claimSearchDecision(rec, eff) {
    let heldMicros;
    try {
      heldMicros = ledger.holdMicros('search_decision');
    } catch {
      return { ok: false, reason: 'budget' };
    }
    const at = now();
    const hour = hourBucket(at);
    const day = shanghaiDay(at);
    const { limits } = eff;
    return attempt(store, () => {
      if (!ledger.admitDecision()) throw new Refused('decision_paused');
      if (!store.bumpCounter(`dec_group:${rec.groupKey}:${hour}`, hourExpiry(at), limits.decisionsPerGroupPerHour).ok) throw new Refused('decision_cap');
      if (!store.bumpCounter(`dec_day:${day}`, dayExpiry(at), limits.decisionsPerDay).ok) throw new Refused('decision_cap');
      const r = ledger.reserve({ tier: 'addressed', category: 'decision', heldMicros, eventKey: rec.eventKey, model: eff.models.decision.id });
      if (!r.ok) throw new Refused(pausedRefusal(r.reason) ? 'paid_paused' : 'budget');
      if (!store.transition(rec.eventKey, 'queued', 'deciding')) throw new Refused('gone');
      return { holdId: r.id };
    });
  }

  // The decision never decides whether to answer: any failure means no search, and the reply goes ahead.
  async function searchThenRun(rec, eff) {
    const claim = claimSearchDecision(rec, eff);
    if (!claim.ok) {
      if (claim.reason === 'gone') return undefined;
      log('search_decision', { eventKey: rec.eventKey, groupKey: rec.groupKey, reason: claim.reason });
      return approveAndRun(rec, rec.cls, 'queued');
    }
    crashpoint('deciding');
    const d = await askDecision(rec, 'addressed', eff, { search: true });
    settleDecision(claim.value.holdId, d);
    noteDecisionHealth(d);
    rec.search = searchRequestOf(d);
    // This decision only asks about search, so its verdict on danger moves nothing about the turn but its tone.
    if (d.crisis === true) noteDanger(rec);
    log('search_decision', { eventKey: rec.eventKey, groupKey: rec.groupKey, reason: d.invalid ?? null, state: rec.search ? (rec.search.refused ? 'refused' : 'search') : 'none' });
    // A /stop that came while the decision ran.
    if (stoppedByOwner(rec)) {
      rec.search = null;
      return end(rec, 'deciding', 'skipped', 'owner_stop');
    }
    return approveAndRun(rec, rec.cls, 'deciding');
  }

  // Danger past the hourly count buys one decision on the crisis route, and is answered only if the model agrees.
  function judgeOverRate(rec) {
    const ready = readyToJudge(rec, WOULD[rec.cls]);
    if (!ready) return undefined;
    if (endIfExpired(rec, ready.eff)) return sayDropped(rec, 'missed');
    if (!crisisRoom(rec.senderKey, now(), ready.eff)) {
      end(rec, 'queued', 'skipped', 'sender_rate');
      alertRefused(rec, 'sender_rate');
      return sayDropped(rec, 'askedOften');
    }
    return decideAndRun(rec, 'crisis_route', ready.eff, ready.group, 'sender_rate');
  }

  // ---- window lane ----

  function crisisRoom(senderKey, at, eff, senders = crisisSenders) {
    const cutoff = at - HOUR;
    if (senders.size > 1000) {
      for (const [k, list] of senders) {
        if (list.every((t) => t <= cutoff)) senders.delete(k);
      }
    }
    const list = (senders.get(senderKey) ?? []).filter((t) => t > cutoff);
    if (list.length === 0) senders.delete(senderKey);
    else senders.set(senderKey, list);
    return list.length < eff.limits.crisisRoutePerSenderPerHour;
  }

  function noteCrisis(senderKey, at, senders = crisisSenders) {
    senders.set(senderKey, [...(senders.get(senderKey) ?? []), at]);
  }

  const crisisGroupKey = (rec, at) => `crisis_group:${rec.groupKey}:${shanghaiDay(at)}`;

  function bumpCrisisGroup(rec, at, eff) {
    return store.bumpCounter(crisisGroupKey(rec, at), dayExpiry(at), eff.limits.crisisRoutePerGroupPerDay).ok;
  }

  // Danger past a failing decision model. Most of these will fail, so they are counted apart, the same size:
  // the crisis caps are only read here, and are still whole for the person who needs a reply after the outage.
  // With those spent no answer could reach a crisis reply, so nothing is bought.
  function takeBypass(rec, at, eff) {
    const { crisisRoutePerGroupPerDay: perDay } = eff.limits;
    if (!crisisRoom(rec.senderKey, at, eff) || store.peekCounter(crisisGroupKey(rec, at)) >= perDay) return false;
    if (!crisisRoom(rec.senderKey, at, eff, bypassSenders)) return false;
    return store.bumpCounter(`decision_bypass:${rec.groupKey}:${shanghaiDay(at)}`, dayExpiry(at), perDay).ok;
  }

  // G12: claim, caps and hold commit together, or none of them do.
  // withSearch: the decision asks about search too, and is held at that request's worst case.
  function claimDecision(rec, trigger, eff, group, crisisRefusal, withSearch = false) {
    let heldMicros;
    try {
      heldMicros = ledger.holdMicros(trigger === 'followup' ? 'followup_decision' : withSearch ? 'search_decision' : 'decision');
    } catch {
      return { ok: false, reason: 'budget' };
    }
    const at = now();
    const hour = hourBucket(at);
    const day = shanghaiDay(at);
    const { limits } = eff;
    const claimed = attempt(store, () => {
      const bypassed = trigger !== 'crisis_route' && !ledger.admitDecision();
      if (bypassed && (!isCrisis(rec) || !takeBypass(rec, at, eff))) throw new Refused('decision_paused');
      let claimId = null;
      if (trigger === 'ordinary') {
        const c = store.claimInterject({ groupKey: rec.groupKey, eventKey: rec.eventKey, limits: interjectLimits(group), now: at });
        if (!c.ok) throw new Refused(c.reason);
        claimId = c.id;
      }
      // One count for every judgement of whether a line without an @ is said to her.
      if ((trigger === 'name' || trigger === 'followup') && !store.bumpCounter(nameDecisions(rec, at), hourExpiry(at), limits.nameDecisionsPerGroupPerHour).ok) throw new Refused('decision_cap');
      if (trigger === 'crisis_route' && !bumpCrisisGroup(rec, at, eff)) throw new Refused(crisisRefusal);
      if (!store.bumpCounter(`dec_group:${rec.groupKey}:${hour}`, hourExpiry(at), decisionCap(trigger, limits.decisionsPerGroupPerHour)).ok) throw new Refused('decision_cap');
      if (!store.bumpCounter(`dec_day:${day}`, dayExpiry(at), decisionCap(trigger, limits.decisionsPerDay)).ok) throw new Refused('decision_cap');
      const r = ledger.reserve({ tier: DECISION_TIERS[trigger], category: 'decision', heldMicros, eventKey: rec.eventKey, model: eff.models.decision.id });
      if (!r.ok) throw new Refused(pausedRefusal(r.reason) ? 'paid_paused' : 'budget');
      if (!store.transition(rec.eventKey, 'queued', 'deciding')) throw new Refused('gone');
      return { claimId, holdId: r.id, bypassed };
    });
    if (claimed.ok && trigger === 'crisis_route') noteCrisis(rec.senderKey, at);
    if (claimed.ok && claimed.value.bypassed) noteCrisis(rec.senderKey, at, bypassSenders);
    return claimed;
  }

  function settleDecision(holdId, d) {
    if (d.paid === false) {
      ledger.release(holdId);
    } else if (d.actualMicros) {
      // A provider that reports no cost settles from tokens: the decider says so in costSource.
      ledger.settle(holdId, { actualMicros: d.actualMicros, source: d.costSource ?? 'usage.cost', model: d.model });
      priceUnexpected(d.costFlags);
    } else {
      ledger.markUnsettled(holdId);
    }
  }

  function noteDecisionHealth(d) {
    // Our own stop cancelled it, which says nothing about the model.
    if (d.invalid === 'timeout' && abort.signal.aborted) return;
    if (d.invalid === 'http' || d.invalid === 'timeout') {
      ledger.noteDecisionError({ httpStatus: d.httpStatus, limitSource: d.limitSource });
    } else if (d.paid !== false) {
      ledger.noteDecisionOk();
    }
    if (d.invalid && d.paid !== false) {
      invalidStreak += 1;
      if (invalidStreak === INVALID_STREAK_ALERT) store.addAlert('decision_invalid_streak', { count: invalidStreak });
    } else if (!d.invalid) {
      invalidStreak = 0;
    }
  }

  function crisisSpan(rec) {
    try {
      return policy.lastCrisisSpan(rec.evt.text);
    } catch {
      return null;
    }
  }

  async function askDecision(rec, trigger, eff, { search: withSearch = false } = {}) {
    const at = now();
    const lines = context.lines(rec.groupKey, rec.eventKey, eff.retention.decisionLines, eff.retention.decisionLineChars, at);
    const current = { sender: context.pseudonym(rec.groupKey, rec.senderKey), text: shapeCurrentText(eff, rec.evt.text, crisisSpan(rec)) };
    try {
      return await decide({
        trigger, lines, current, signal: abort.signal, eventKey: rec.eventKey, ...(withSearch ? { search: true } : {}),
        ...(trigger === 'followup' ? { lastAnswer: followUpOf(rec).excerpt } : {}),
      });
    } catch {
      return { action: 'skip', skipClass: 'none', crisis: false, invalid: 'http', paid: true, actualMicros: null, model: null, httpStatus: null, limitSource: null };
    }
  }

  async function decideAndRun(rec, trigger, eff, group, crisisRefusal) {
    // A name in a group with search on asks about search in the decision it buys anyway, and holds for that request.
    // Interjections never search.
    const withSearch = trigger === 'name' && searchable(rec, eff, 'name_addressed');
    const claim = claimDecision(rec, trigger, eff, group, crisisRefusal, withSearch);
    if (!claim.ok) {
      // A spent tier or decision cap is no reason to miss a person in danger. The crisis route pays from its own tier,
      // on its own caps, and answers nothing but crisis.
      if (trigger !== 'crisis_route' && CRISIS_FALLBACK.has(claim.reason) && isCrisis(rec) && crisisRoom(rec.senderKey, now(), eff)) {
        return decideAndRun(rec, 'crisis_route', eff, group, claim.reason);
      }
      if (claim.reason !== 'gone') {
        // Over the hourly count, that is why there is no answer, as for anyone over it. The alert has the refusal itself.
        end(rec, 'queued', 'skipped', crisisRefusal === 'sender_rate' ? 'sender_rate' : claim.reason);
        if (isCrisis(rec)) alertRefused(rec, claim.reason);
      }
      return crisisRefusal === 'sender_rate' ? sayDropped(rec, 'askedOften') : undefined;
    }
    rec.claimId = claim.value.claimId;
    crashpoint('deciding');

    const d = await askDecision(rec, trigger, eff, { search: withSearch });
    settleDecision(claim.value.holdId, d);
    noteDecisionHealth(d);
    rec.modelCrisis = d.crisis === true;
    if (rec.modelCrisis) noteDanger(rec);
    const route = routeDecision(trigger, d, {
      takeCrisisCap: () => {
        const at = now();
        if (!crisisRoom(rec.senderKey, at, eff) || !bumpCrisisGroup(rec, at, eff)) return false;
        noteCrisis(rec.senderKey, at);
        return true;
      },
    });
    if (route.next === 'skip') {
      // Only here: a crisis reply on a flagged topic leaves no class count.
      if (!d.invalid && d.skipClass !== 'none') {
        const at = now();
        store.bumpCounter(`skip_class:${shanghaiDay(at)}`, dayExpiry(at));
      }
      // One line judged not to go on with her answer, or no usable judgement: a fresh @ is needed.
      if (trigger === 'followup') anchors.close(rec.groupKey, rec.senderKey);
      dropClaim(rec);
      end(rec, 'deciding', 'skipped', route.reason);
      // The model said danger with the caps spent, or could not answer about a line on the list. Nobody else will look.
      if (d.crisis === true || (d.invalid && isCrisis(rec))) alertMissed(rec, route.reason);
      // Over the hourly count and not judged to be in danger: the same line as anyone over it.
      return crisisRefusal === 'sender_rate' ? sayDropped(rec, 'askedOften') : undefined;
    }
    if (route.next === 'crisis') {
      dropClaim(rec);
    } else if (route.next === 'interject' ? interjectionRefused(rec) : stoppedByOwner(rec)) {
      dropClaim(rec);
      end(rec, 'deciding', 'skipped', 'owner_stop');
      if (d.crisis === true) alertMissed(rec, 'owner_stop');
      return undefined;
    }
    // Switched off, or her memory cleared, while it was judged. Someone in danger is still answered.
    if (route.next === 'followup_addressed' && !isCrisis(rec) && FOLLOWUP_ENDED.has(followUpOf(rec).why)) {
      end(rec, 'deciding', 'skipped', 'followup_closed');
      if (d.crisis === true) alertMissed(rec, 'followup_closed');
      return undefined;
    }
    if ((route.next === 'name_addressed' || route.next === 'followup_addressed') && !takeSenderSlot(rec, eff)) {
      end(rec, 'deciding', 'skipped', 'sender_rate');
      // Past the crisis caps a reply and a skip are the same verdict, and nobody else will look at either.
      if (d.crisis === true) alertMissed(rec, 'sender_rate');
      return undefined;
    }
    rec.search = withSearch && route.next === 'name_addressed' ? searchRequestOf(d) : null;
    return approveAndRun(rec, route.next, 'deciding');
  }

  function soundsLikeDanger(text) {
    try {
      return policy.isCrisisRoute(text);
    } catch {
      return false;
    }
  }
  const isCrisis = (rec) => soundsLikeDanger(rec.evt.text);

  // A turn on the crisis route, a line the model called danger past the caps, or a line on the list.
  const inDanger = (rec, cls) => cls === 'crisis' || rec.modelCrisis === true || isCrisis(rec);

  // A message older than the owner's /stop gets no turn. A person in danger still goes on (stoppedByOwner).
  const olderThanStop = (rec) => {
    const stop = stopOf(rec.groupKey);
    if (!stop) return false;
    // Arrival order ends with the process. After a restart only the message time is left, and a message from the same
    // whole second may be newer, so it is not counted as older.
    return stop.arrival === null ? rec.evt.timestampMs < stop.msgTs : rec.arrival < stop.arrival;
  };

  // Timestamps are compared too, and QQ's are whole seconds: arriving after /stop does not save a message from the same
  // second, or one sent before it and delivered late.
  const notNewerThanStop = (rec) => olderThanStop(rec) || rec.evt.timestampMs <= stopOf(rec.groupKey)?.msgTs;
  // Nobody is owed an interjection, so this drops no question.
  const interjectionRefused = notNewerThanStop;

  // A message from the same second as /stop is not newer, and is skipped. Words of danger still go on.
  const stoppedByOwner = (rec) => notNewerThanStop(rec) && !isCrisis(rec);

  // Everything is read here and now: queued work may have waited behind several turns. Null means the event has ended.
  function readyToJudge(rec, wouldReason) {
    const eff = getEffective();
    const group = stillAdmitted(eff, rec.evt.conversationId);
    const stop = (state, reason) => {
      end(rec, 'queued', state, reason);
      return null;
    };
    if (!eff || !group) return stop('ignored', 'admission');
    const pause = store.pauseState(rec.groupKey);
    if (pause.global || pause.group || pause.terminal) return stop('paused', 'paused');
    if (eff.mode !== 'live') return stop('dry_run', wouldReason);
    if (exitRefuses()) return stop('failed', 'exit_refused');
    return { eff, group, pause };
  }

  function endIfExpired(rec, eff) {
    if (now() - rec.receivedAt <= eff.window.dispatchDeadlineMs) return false;
    store.addAlert('expired_before_dispatch', { eventKey: rec.eventKey, groupKey: rec.groupKey });
    end(rec, 'queued', 'skipped', 'expired_before_dispatch');
    return true;
  }

  // ---- a follow-up without a second @ (owner's decision, 2026-12-24) ----

  // Whether a candidate can be judged now: the switch, the person's anchor, and her answer still in the group's memory.
  // { why, inRow, sinceMs, excerpt }: why is null when it can, and then excerpt holds the two ends of her answer
  // to this very person, cut from the ring by the message it answered and kept nowhere.
  function followUpOf(rec) {
    if (!groupFollowUpOn(getEffective(), rec.evt.conversationId)) return { why: 'off' };
    const { anchor, why } = anchors.read(rec.groupKey, rec.senderKey, rec.receivedAt, rec.arrival);
    if (!anchor) return { why };
    const facts = { inRow: anchor.chain + 1, sinceMs: Math.max(rec.receivedAt - anchor.at, 0) };
    if (why) return { ...facts, why };
    const answer = context.ownAnswer(rec.groupKey, anchor.answersEventKey, now());
    if (answer === null) return { ...facts, why: 'gone' };
    // A decision gets codes and no names (persona/group-notice.zh.md), and she may have called people by theirs.
    const names = context.displayNameCodes(rec.groupKey);
    if (rec.displayName) names.set(rec.displayName, context.pseudonym(rec.groupKey, rec.senderKey));
    return { ...facts, why: null, excerpt: answerExcerpt(namesToCodes(answer, names)) };
  }

  // A candidate whose judgement would be refused for a count, while the group's interjection rules would take the line
  // now: it goes back to them, and its window's other lines with it, so nobody loses the chance they had without this
  // feature. Where they would not, it is refused as a name is. Danger with room on its own route is not held to either
  // count: it is judged, or goes there. -> why, or null
  function betterPlain(rec, { eff, group, pause }, windowCount) {
    const at = now();
    if (isCrisis(rec) && crisisRoom(rec.senderKey, at, eff) && store.peekCounter(crisisGroupKey(rec, at)) < eff.limits.crisisRoutePerGroupPerDay) return null;
    let why = null;
    if (store.peekCounter(senderCounter(rec, at)) >= eff.limits.perSenderAddressedPerHour) why = 'sender_rate';
    else if (store.peekCounter(nameDecisions(rec, at)) >= eff.limits.nameDecisionsPerGroupPerHour) why = 'decision_cap';
    return why && ruleFor(rec, { eff, group, pause, at, windowCount }).ok ? why : null;
  }

  // Codes and counts only. state: judged (goes to the decision model), closed (an anchor there was, or a candidate that
  // is one no more) or not_candidate (someone who could go on said something not for her on its face).
  const logFollowUp = (rec, state, reason, { inRow = null, sinceMs = null } = {}) => log('followup', { eventKey: rec.eventKey, groupKey: rec.groupKey, state, reason, count: inRow, durationMs: sinceMs });

  // At admission, for a line that would be plain chat: whether it waits as a follow-up instead. Nothing is spent and
  // nothing kept. With the switch off the person's anchor goes too.
  function takesAsFollowUp(rec, eff) {
    if (rec.cls !== 'ordinary') return false;
    const f = followUpOf(rec);
    if (f.why === 'off') {
      anchors.clear(rec.groupKey);
      return false;
    }
    if (f.why === 'chain' || f.why === 'missed') logFollowUp(rec, 'closed', f.why, f);
    if (f.why) return false;
    const not = notFollowUp(rec.evt, rec.prerule, eff.limits);
    if (not) logFollowUp(rec, 'not_candidate', not, f);
    return !not;
  }

  // A candidate that can no longer be judged is plain chat again, on its row as well: it goes where it would have gone
  // without this feature, and its window's other lines with it.
  function backToPlain(rec, f, why = f.why) {
    logFollowUp(rec, 'closed', why, f);
    rec.cls = 'ordinary';
    store.setClass(rec.eventKey, 'ordinary');
  }

  // A name, or a follow-up: a line without an @ that gets a decision of its own.
  function judgeName(rec, windowCount) {
    return guarded(rec, async () => {
      const goesOn = rec.cls === 'followup';
      const ready = readyToJudge(rec, goesOn ? 'would_window' : WOULD.name);
      if (!ready) return undefined;
      const { eff, group } = ready;
      const f = goesOn ? followUpOf(rec) : null;
      const closed = f && (f.why ?? betterPlain(rec, ready, windowCount));
      if (closed) {
        backToPlain(rec, f, closed);
        return judgeCrisis(rec, windowCount);
      }
      // With the switch off a name is ordinary, and an ordinary message in danger is still looked at.
      if (!goesOn && !group.nameMention) return isCrisis(rec) ? judgeCrisis(rec, windowCount) : end(rec, 'queued', 'skipped', 'name_off');
      if (stoppedByOwner(rec)) return end(rec, 'queued', 'skipped', 'owner_stop');
      if (endIfExpired(rec, eff)) return undefined;
      const at = now();
      // No decision is bought for someone already at their limit, unless the words suggest danger.
      if (!isCrisis(rec) && store.peekCounter(senderCounter(rec, at)) >= eff.limits.perSenderAddressedPerHour) {
        return end(rec, 'queued', 'skipped', 'sender_rate');
      }
      if (!goesOn) return decideAndRun(rec, 'name', eff, group);
      rec.inRow = f.inRow;
      logFollowUp(rec, 'judged', null, f);
      return decideAndRun(rec, 'followup', eff, group);
    });
  }

  // Danger that even its own room could not take is a person missed, and the owner should hear of it.
  function refuseFull(rec) {
    const moved = end(rec, 'queued', 'skipped', 'queue_full');
    if (isCrisis(rec)) store.addAlert('crisis_queue_full', { eventKey: rec.eventKey, groupKey: rec.groupKey });
    return moved;
  }

  // Yielding, so a real @ arriving later is still not held behind them. Danger does not yield, and has a little room of
  // its own. A sender over their share of that room is still refused with the alert: this line may be the one that matters.
  function queueJudged(rec, task, refuse = refuseFull) {
    const danger = isCrisis(rec);
    const lane = queues.addressed(rec.groupKey, task, rec, { urgent: danger, yielding: !danger });
    if (lane.ok) return;
    if (lane.reason === 'stopped') {
      end(rec, 'queued', 'restart_dropped', 'restart');
      if (danger) alertDropped(rec);
    } else {
      refuse(rec);
    }
  }

  // No alert: the same person's later line is judged either way, and raises its own if it finds no room.
  const refuseFolded = (rec) => end(rec, 'queued', 'skipped', 'queue_full');

  const ruleFor = (r, { eff, group, pause, at, windowCount }) => evaluateOrdinary({
    group,
    evt: r.evt,
    prerule: r.prerule,
    quiet: isQuietHours(at, eff.quietHours),
    interjectPeek: store.peekInterject({ groupKey: r.groupKey, limits: interjectLimits(group), now: at }),
    pause,
    windowCount,
    limits: eff.limits,
    now: at,
  });

  // Whether the crisis list may lift a message over the rules that would keep it quiet.
  function isRescued(r, ctx) {
    if (!isCrisis(r) || !crisisRoom(r.senderKey, ctx.at, ctx.eff)) return false;
    const rule = ruleFor(r, ctx);
    return rule.ok || CRISIS_ELIGIBLE.has(rule.reason);
  }

  function runWindowRep(rep, ctx, rescue) {
    return guarded(rep, async () => {
      if (endIfExpired(rep, ctx.eff)) return undefined;
      const rule = ruleFor(rep, ctx);
      if (rule.ok) return interjectionRefused(rep) && !isCrisis(rep) ? end(rep, 'queued', 'skipped', 'owner_stop') : decideAndRun(rep, 'ordinary', ctx.eff, ctx.group);
      if (rescue) return decideAndRun(rep, 'crisis_route', ctx.eff, ctx.group, storedReason(rule.reason));
      return end(rep, 'queued', 'skipped', storedReason(rule.reason));
    });
  }

  // A second person in danger from the same window, read fresh once the lane reaches them. Also a waiting follow-up that
  // is one no more, which then stands for its window as any plain line would.
  function judgeCrisis(rec, windowCount) {
    return guarded(rec, async () => {
      const ready = readyToJudge(rec, 'would_window');
      if (!ready) return undefined;
      const ctx = { ...ready, at: now(), windowCount };
      return runWindowRep(rec, ctx, isRescued(rec, ctx));
    });
  }

  // Queued behind the line that speaks for it, so that line's fate is known by now. If its turn said nothing, the name
  // message is judged itself. The exception is a reply a content check refused: a second turn on the same words would be
  // another try at it, so that stays closed, and the operator hears if the person heard nothing.
  function judgeFolded(rec, later, windowCount) {
    if (!later.spoke && !later.contentDropped) return judgeName(rec, windowCount);
    return guarded(rec, async () => {
      end(rec, 'queued', 'merged', 'merged', { mergedInto: later.eventKey });
      if (!later.spoke) alertRefused(rec, 'reply_dropped');
    });
  }

  async function flushWindow(arrived) {
    const first = arrived[0];
    const clean = await guarded(first, async () => {
      const eff = getEffective();
      const group = stillAdmitted(eff, first.evt.conversationId);
      const endAll = (state, reason, list = arrived) => {
        for (const r of list) end(r, 'queued', state, reason);
      };
      if (!eff || !group) return endAll('ignored', 'admission');
      const p = store.pauseState(first.groupKey);
      if (p.global || p.group || p.terminal) return endAll('paused', 'paused');
      if (eff.mode !== 'live') return endAll('dry_run', 'would_window');
      if (exitRefuses()) return endAll('failed', 'exit_refused');
      // A follow-up that is one no more goes on below as the plain line it would have been.
      for (const r of arrived) {
        const f = r.cls === 'followup' ? followUpOf(r) : null;
        const closed = f && (f.why ?? betterPlain(r, { eff, group, pause: p }, arrived.length));
        if (closed) backToPlain(r, f, closed);
      }
      // The classes with a decision of their own.
      const judged = (r) => (r.cls === 'name' && group.nameMention) || r.cls === 'followup';
      // A name from before /stop ends here. As lead it would take with it what was said after the stop.
      const stoppedName = (r) => judged(r) && stoppedByOwner(r);
      endAll('skipped', 'owner_stop', arrived.filter(stoppedName));
      const records = arrived.filter((r) => !stoppedName(r));
      const plain = pickRepresentative(records, eff.limits);
      if (!plain) return endAll('skipped', storedReason('noise'), records);
      const ctx = { eff, group, pause: p, at: now(), windowCount: records.length };
      // A person in danger must not lose to whoever else spoke in the same 4 seconds. One turn per person:
      // each one's last such message speaks for the earlier ones.
      const lastCrisis = new Map(records.filter(isCrisis).map((r) => [r.senderKey, r]));
      const crises = records.filter((r) => lastCrisis.get(r.senderKey) === r);
      const rescued = crises.filter((r) => isRescued(r, ctx));
      // A person's later danger line speaks for their earlier one even if that one said her name: one turn, one cap slot.
      const laterLine = (r) => (isCrisis(r) ? rescued.find((c) => c !== r && c.senderKey === r.senderKey) : undefined);
      const selected = selectJudgedRecords(records.filter((r) => judged(r) && !laterLine(r)), eff.limits);
      // Only if that line's turn says something, so each such name message stays open until then, outside the cap of names.
      const folded = selectJudgedRecords(records.filter((r) => judged(r) && laterLine(r)), { nameWindowMax: records.length });
      // A name message in danger the rules cannot rescue is still a name message, so the window cap does not push it
      // out, nor does a later word from the same person. The decision caps still count it.
      const named = selected.length === 0 ? [] : records.filter((r) => selected.includes(r) || (judged(r) && crises.includes(r) && !rescued.includes(r)));
      const elsewhere = rescued.filter((r) => !named.includes(r));
      const lead = rescued.at(-1) ?? named.find(isCrisis) ?? named[0] ?? plain;
      // Crisis is not kept on the row, so a danger line of plain class still waiting cannot be told from chat there.
      // These run in this order, so each turn holds back the lines queued behind it.
      const dangerOrder = [lead, ...elsewhere.filter((r) => r !== lead)];
      dangerOrder.forEach((r, i) => {
        r.heldBack = dangerOrder.slice(i + 1).map((w) => w.eventKey);
      });
      const follow = (r) => (isCrisis(r) && rescued.find((c) => c.senderKey === r.senderKey))
        || selected.find((n) => n.senderKey === r.senderKey)
        || selected.at(-1)
        || lead;
      for (const r of records) {
        if (r !== lead && !named.includes(r) && !elsewhere.includes(r) && !folded.includes(r)) end(r, 'queued', 'merged', 'merged', { mergedInto: follow(r).eventKey });
      }

      // This flush holds the group for one turn, the most urgent. Whatever else has a question waits in the lane.
      // A folded line goes after every line that can speak for it: those are rescued, so here or among the named in danger.
      const queueNames = (list) => {
        for (const r of list) if (r !== lead) queueJudged(r, () => judgeName(r, records.length));
      };
      for (const r of elsewhere) if (r !== lead) queueJudged(r, () => judgeCrisis(r, records.length));
      queueNames(named.filter(isCrisis));
      for (const r of folded) queueJudged(r, () => judgeFolded(r, laterLine(r), records.length), refuseFolded);
      queueNames(named.filter((n) => !isCrisis(n)));
      return named.includes(lead) ? judgeName(lead, records.length) : runWindowRep(lead, ctx, rescued.includes(lead));
    });
    if (!clean) {
      for (const r of arrived) tryQuietly(() => store.transition(r.eventKey, 'queued', 'failed', { reason: 'gate_error' }));
    }
  }

  // ---- dry-run ----

  function dryRunReason(rec, eff, group) {
    if (rec.cls === 'at' || rec.cls === 'reply_bot') return WOULD[rec.cls];
    if (rec.cls === 'name') {
      const key = nameDecisions(rec, now());
      return store.peekCounter(key) < eff.limits.nameDecisionsPerGroupPerHour ? 'would_name' : 'decision_cap';
    }
    const at = now();
    const rule = evaluateOrdinary({
      group,
      evt: rec.evt,
      prerule: rec.prerule,
      quiet: isQuietHours(at, eff.quietHours),
      interjectPeek: store.peekInterject({ groupKey: rec.groupKey, limits: interjectLimits(group), now: at }),
      pause: store.pauseState(rec.groupKey),
      windowCount: 1,
      limits: eff.limits,
      now: at,
    });
    return rule.ok ? 'would_window' : storedReason(rule.reason);
  }

  // ---- clo group pair (decision of 2026-12-17) ----

  // Message IDs that come back into admit after their own /clo pair put the group on the list: their ack says so.
  const pairedEvents = new Set();
  const pairTimers = new Set();

  // A group not on the list: a real @ whose text is `/clo pair <code>` goes to the store, nothing else does. Nothing is
  // sent here, right or wrong: the group is not on the list. The log line carries the outcome only, no ID.
  function tryPair(evt, eff) {
    const code = pairCodeIn(ownWords(evt));
    if (code === null || evt.isRealAt !== true) return;
    const at = now();
    if (staleReason(evt, evt.receivedAt ?? at, eff.window)) return;
    let result;
    try {
      result = store.claimPairing({ code, groupId: evt.conversationId, memberId: evt.senderId, at });
    } catch {
      result = 'error';
    }
    log('pair_attempt', { reason: result });
    if (result === 'spent') tryQuietly(() => store.addAlert('pair_code_spent', {}));
    if (result === 'ok') waitForPairing(evt);
  }

  // The CLI adds the group and its owner and applies. Once the effective file has both, the message goes through admit
  // as an owner command of a listed group, so its ack takes the usual path and checks (exit, notice, pause, mode).
  function waitForPairing(evt) {
    const until = now() + PAIR_WAIT_MS;
    const look = () => {
      pairTimers.delete(timer);
      if (stopped) return;
      const eff = getEffective();
      const group = eff ? groupOf(eff, evt.conversationId) : null;
      if (group?.ownerMemberIds?.includes(evt.senderId) && !admissionDrop(evt, eff, store, exit)) {
        pairedEvents.add(evt.messageId);
        const work = admit(evt, eff).finally(() => {
          adhoc.delete(work);
          pairedEvents.delete(evt.messageId);
        });
        adhoc.add(work);
        return;
      }
      if (now() >= until) {
        log('pair_unconfirmed', {});
        return;
      }
      timer = setTimer(look, PAIR_POLL_MS);
      pairTimers.add(timer);
    };
    let timer = setTimer(look, PAIR_POLL_MS);
    pairTimers.add(timer);
  }

  // ---- entry ----

  // A log line only. A quote of a human's message is unmatched too, and classify never looks the ref up for a real @.
  function logReplyRef(evt, eventKey, groupKey) {
    const idx = evt.refMsgIdx;
    if (typeof idx !== 'string' || !idx) return;
    const refKey = store.key(idx);
    log('reply_ref', { eventKey, groupKey, state: store.hasBotRef(refKey, groupKey) ? 'matched' : 'unmatched', refKey, ...refShape(idx) });
  }

  async function admit(evt, eff) {
    const group = groupOf(eff, evt.conversationId);
    // The unchecked name goes no further than the event: only what the sanitizer returns is kept, on rec.
    const rawName = evt.displayNameRaw;
    delete evt.displayNameRaw;
    const receivedAt = evt.receivedAt ?? now();
    const eventKey = store.key(evt.messageId);
    const groupKey = store.key(evt.conversationId);
    // Whatever this event turns out to be: a command, a stale or paused message must not leave old names for a later "on".
    if (!showsNames(group)) context?.forgetNames(groupKey);
    const claim = store.claimEvent({ eventKey, groupKey, msgTs: evt.timestampMs ?? null, receivedAt });
    if (!claim.fresh) {
      log('gate_dup', { eventKey, state: claim.state });
      return;
    }
    crashpoint('after_claim');
    store.setControl('last_event_at', receivedAt, 'gate');
    arrivals += 1;
    const rec = { evt, eventKey, groupKey, senderKey: store.key(evt.senderId), receivedAt, arrival: arrivals, cls: null, prerule: false, claimId: null, displayName: null, spoke: false, contentDropped: false, modelCrisis: false, heldBack: [], search: null, inRow: 0, seenUpTo: 0 };

    await guarded(rec, async () => {
      ensureRuntime(eff);
      logReplyRef(evt, eventKey, groupKey);
      const stale = staleReason(evt, receivedAt, eff.window);
      if (stale) return end(rec, 'received', 'stale', stale);

      const cmd = commandIn(rec);
      if (cmd) return handleCommand(rec, cmd, eff, group);

      const { cls, ambiguous } = classify(evt, {
        hasBotRef: (idx) => store.hasBotRef(store.key(idx), groupKey),
        names: eff.names,
      });
      if (ambiguous) log('ambiguous_mention', { eventKey, groupKey });
      rec.cls = cls === 'name' && !group.nameMention ? 'ordinary' : cls;
      store.setClass(eventKey, rec.cls);

      try {
        rec.prerule = policy.check(evt.text).hit === true;
      } catch {
        rec.prerule = true;
      }
      // Before the buffer: what was said while paused, or before live and its notice, is never uploaded later.
      const p = store.pauseState(groupKey);
      if (p.global || p.group) return end(rec, 'received', 'paused', 'paused');
      if (eff.mode !== 'live') return end(rec, 'received', 'dry_run', dryRunReason(rec, eff, group));
      // A group not yet told answers owner commands and /clo notice only (decision of 2026-12-14). Before the buffer, so
      // nothing said before the notice is uploaded later. No decision, hold or model call.
      if (!noticedNow(rec, eff, group)) {
        if (ADDRESSED_CLASSES.has(rec.cls)) tryQuietly(() => store.addAlert('notice_pending_addressed', { groupKey }));
        // A real @ or a reply to her is told why she is silent, once per group per NOTICE_REMIND_MS (decision of
        // 2026-12-17). A fixed line through the exit; a name is not, as it may only be about her.
        if ((rec.cls === 'at' || rec.cls === 'reply_bot') && exit) {
          const at = now();
          if (store.bumpCounter(`notice_remind:${groupKey}`, at + NOTICE_REMIND_MS, 1).ok) {
            const ack = await exit.commandAck(refOf(rec), noticePendingAck());
            log('notice_remind', { eventKey, groupKey, reason: ack?.reason ?? null });
            return end(rec, 'received', 'skipped', 'notice_reminded');
          }
        }
        return end(rec, 'received', 'skipped', 'notice_pending');
      }

      if (showsNames(group)) rec.displayName = readDisplayName(rawName, rec, eff);
      if (isCrisis(rec)) noteDanger(rec);

      if (takesAsFollowUp(rec, eff)) {
        rec.cls = 'followup';
        store.setClass(eventKey, 'followup');
      }

      notePicture(rec);
      if (!rec.prerule && evt.hasUserText) {
        context.push(groupKey, { senderKey: rec.senderKey, text: evt.text, said: evt.body, ts: evt.timestampMs, eventKey, displayName: rec.displayName, arrival: rec.arrival, ...(typeof evt.msgIdx === 'string' && evt.msgIdx ? { refKey: store.key(evt.msgIdx), refShape: refShape(evt.msgIdx) } : {}) });
        armSweep();
      }

      store.transition(eventKey, 'received', 'queued');
      const lane = rec.cls === 'at' || rec.cls === 'reply_bot'
        ? queues.addressed(groupKey, () => runAddressed(rec), rec, { urgent: isCrisis(rec) })
        : queues.ordinary(groupKey, rec, flushWindow);
      if (lane.ok) return undefined;
      if (lane.reason !== 'stopped') {
        refuseFull(rec);
        return sayDropped(rec, 'missed');
      }
      end(rec, 'queued', 'skipped', 'restart');
      if (isCrisis(rec)) alertDropped(rec);
      return undefined;
    });
  }

  // A private message (owner's decision of 2026-12-24): one fixed line through the exit, saying that private chat is not
  // supported yet, and nothing else. No row, no decision, no hold, no model, no search, no command, no memory, and
  // qq.allowedDmUserIds stays empty. The event carries none of the message's words (normalize.js leaves them behind)
  // and nothing here reads any. The same staleness rule as a group message, so an old message delivered again gets
  // nothing. The limits and the send are the exit's (sendDirectLine). One log line says how it went: the keyed hash of
  // the message id, a state and one of our own fixed reasons.
  async function directNotice(evt, eff) {
    const receivedAt = evt.receivedAt ?? now();
    const eventKey = store.key(evt.messageId);
    const done = (state, why, codes = {}) => log('dm_notice', { eventKey, state, reason: why, ...codes });
    let ref;
    try {
      if (staleReason(evt, receivedAt, eff.window)) return done('skipped', 'stale');
      if (store.pauseState(null).global) return done('skipped', 'paused');
      if (eff.mode !== 'live') return done('skipped', 'dry_run');
      if (typeof exit?.sendDirectLine !== 'function') return done('skipped', 'no_exit');
      ref = { eventKey, senderKey: store.key(evt.senderId), userId: evt.senderId, messageId: evt.messageId, receivedAt, msgTs: evt.timestampMs };
    } catch {
      return done('failed', 'gate_error');
    }
    try {
      const out = await exit.sendDirectLine(ref);
      return done(out.state, out.reason ?? null, {
        ...(Number.isInteger(out.qqCode) ? { qqCode: out.qqCode } : {}),
        ...(Number.isInteger(out.httpStatus) ? { httpStatus: out.httpStatus } : {}),
      });
    } catch {
      // Thrown inside the exit, before or after its one POST: which is not known here, so the line is not called unsent.
      return done('uncertain', 'exit_error');
    }
  }

  return {
    attachExit(next) {
      exit = next;
    },

    async onInbound(evt) {
      if (stopped || !evt) return;
      const eff = getEffective();
      if (eff) noteFileRuntime(eff);
      if (eff?.mode === 'dry-run' && evt.kind === 'group' && evt.conversationId && !evt.senderIsBot) {
        tryQuietly(() => store.recordDiscovery({ groupId: evt.conversationId, memberId: evt.senderId, now: now() }));
      }
      const drop = admissionDrop(evt, eff, store, exit);
      if (drop && drop !== DIRECT) {
        // A group taken off the list is off, and adding it back must not bring its old names with it.
        if (drop === 'not_admitted') {
          context?.forgetNames(store.key(evt.conversationId));
          anchors.clear(store.key(evt.conversationId));
        }
        log('gate_drop', { reason: drop });
        if (drop === 'not_admitted') tryPair(evt, eff);
        return;
      }
      const work = drop === DIRECT ? directNotice(evt, eff) : admit(evt, eff);
      adhoc.add(work);
      try {
        await work;
      } finally {
        adhoc.delete(work);
      }
    },

    async idle() {
      for (;;) {
        await Promise.allSettled([...adhoc]);
        if (queues) await queues.idle();
        if (adhoc.size === 0) return;
      }
    },

    stop() {
      if (stopping) return stopping;
      stopped = true;
      abort.abort();
      for (const flight of running) flight.controller.abort(abortReason('shutdown'));
      if (sweepTimer) clearTimer(sweepTimer);
      sweepTimer = null;
      for (const t of pairTimers) clearTimer(t);
      pairTimers.clear();
      if (ownSweepTimer) clearTimer(ownSweepTimer);
      ownSweepTimer = null;
      const done = (async () => {
        if (queues) await queues.stop();
        await Promise.allSettled([...adhoc]);
      })();
      // Whatever is still running past the grace ends after the store has closed, where its own alert cannot be written.
      // A person in danger among them is reported now, once, and their turn raises nothing more when it ends.
      const reportOutlasting = () => {
        for (const flight of running) {
          if (flight.droppedOnStop || !inDanger(flight.rec, flight.cls)) continue;
          flight.droppedOnStop = true;
          tryQuietly(() => alertDropped(flight.rec));
        }
      };
      stopping = new Promise((resolve) => {
        const grace = setTimer(() => {
          reportOutlasting();
          resolve();
        }, STOP_GRACE_MS);
        grace?.unref?.();
        done.finally(() => {
          clearTimer(grace);
          reportOutlasting();
          resolve();
        });
      });
      return stopping;
    },
  };
}
