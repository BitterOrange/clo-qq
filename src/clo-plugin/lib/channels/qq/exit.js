// The only module that POSTs messages, and the only one that uses the SDK object after connection.js
// built it. A reply is buffered for the whole turn, checked once as a whole, then sent as passive parts.
import { createHash } from 'node:crypto';
import {
  DIRECT_GROUP_KEY, DIRECT_KIND, DIRECT_LINE_KEY, DIRECT_PER_HOUR, DIRECT_PER_SENDER_MS, DROPPED_LINE_KEYS, loadFixedLines, loadTailLines, QUOTA_LINE_KEYS,
  USAGE_WARN_LINE_KEY,
} from '../../core/contentPolicy.js';
import { crashpoint, hourBucket, shanghaiDay, usableDirectId, usageWarnCounter, usageWarnExpiry, usageWarnHoldCounter } from '../../core/ids.js';
import { refShape } from '../../core/log.js';
import { loadNoticeLines, NOTICE_FAILED_ACK, noticeFits, noticePartsOf, noticeStampOf } from '../../core/notice.js';
import { isSilentReply } from '../../core/silent.js';
import { checkFormForQq, clipToSentence, removeUrls, shapeForQq, splitParts } from './text.js';

const PASSIVE_WINDOW_MS = 285000;
// Room kept before every deadline. A check that passes with a few ms left still has the POST ahead of it, and the
// clocks that set msgTs and decide the window are not this one, so nothing starts closer to the end than this.
export const SEND_MARGIN_MS = 1000;
const HOUR = 3600000;
const VIOLATIONS_TO_LATCH = 2;
// The quota lines have counts of their own (dev choice, 2026-12-22), so they neither use up nor wait for the failure
// line's: one per person and six per group in a clock hour.
const QUOTA_LINE_PER_PERSON = 1;
const QUOTA_LINE_PER_GROUP = 6;
// The lines for a dropped message (askedOften, missed): counted together, apart from the quota lines, the same limits.
const COUNTED_LINES = { quota: 'quotaline', dropped: 'droppedline' };
// Read-only, for the liveness probe.
const PROBE_PATH = '/gateway';

const CODE_URL_REFUSED = 40054010;
const CODE_DEDUPE = 40054005;
const CODE_VIOLATION = 40034006;
const CODES_PASSIVE = new Set([40034128, 40034005, 304103]);
const CODES_GROUP = new Set([40054002, 40034101, 40054003]);
const CODES_DM = new Set([40034105, 40034100, 40054013]);
// How a code QQ answered the private line with is named in its log line. The line is never posted again, whatever it is.
function directRefusal(qqCode) {
  if (CODES_PASSIVE.has(qqCode)) return 'passive_expired';
  if (qqCode === CODE_VIOLATION) return 'platform_violation';
  if (CODES_DM.has(qqCode) || CODES_GROUP.has(qqCode) || qqCode === CODE_URL_REFUSED) return 'qq_refused';
  return null;
}

// New TCP connects to the QQ hosts can time out often on a lossy path, while long-lived sockets stay up. Assuming up to
// about 25% per try, four tries keep the combined failure rate under 0.5%, and take at most about 45 s.
const SEND_CONNECT_ATTEMPTS = 4;
const PROBE_CONNECT_ATTEMPTS = 3;
const CONNECT_RETRY_DELAY_MS = 1000;
// How soon a wait for send-rate room notices that the owner stopped the turn.
const WAKE_POLL_MS = 250;

// The SDK keeps no error object, only the cause's text, so this reads that text. It lists failures that happen before
// any byte of the request can leave: the socket never connected, or the token needed for the request was never fetched.
// Anything else, including a timeout or a socket lost after connecting, may have reached the platform and stays uncertain.
// SDK 1.0.5 on Node 24.22.2. Seen on the real host: the connect timeout. Pinned against the real SDK by tests: a refused
// connection and a token that could not be fetched. Taken on trust, as a literal in tests: getaddrinfo. A change in this
// text ends the retries and nothing fails loudly, but it fails safe: the send becomes uncertain and is not repeated.
// One gap in "before any byte": fetch follows redirects, so a server that processed a POST, then redirected to a host that
// cannot be reached, would match. The same msg_seq is reused so the platform can refuse that as a duplicate.
const NOT_SENT_MESSAGES = [
  /^Network error \[[^\]]*\]: fetch failed \| Connect Timeout Error\b/,
  /^Network error \[[^\]]*\]: fetch failed \| connect E(?:CONNREFUSED|TIMEDOUT|NETUNREACH|HOSTUNREACH)\b/,
  /^Network error \[[^\]]*\]: fetch failed \| getaddrinfo /,
  /^Network error getting access_token: /,
];

export function isDefinitelyNotSent(err) {
  if (err?.bizCode !== undefined && err?.bizCode !== null) return false;
  if (err?.httpStatus !== undefined && err?.httpStatus !== 0) return false;
  return typeof err?.message === 'string' && NOT_SENT_MESSAGES.some((re) => re.test(err.message));
}

const shaOf = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const refuse = (reason) => ({ state: 'failed', reason });

const realSleep = (ms) => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  t.unref?.();
});

const suppressed = (cancelReason) => ({ visibleReplySent: false, suppression: { reason: 'channel_transform', cancelReason } });

export function classifySendError(err) {
  const qqCode = Number.isInteger(err?.bizCode) ? err.bizCode : null;
  const httpStatus = Number.isInteger(err?.httpStatus) ? err.httpStatus : null;
  return { qqCode, httpStatus };
}

export function createExit({ bot, store, policy, getEffective, secrets = [], log = () => {}, now = Date.now, appId = null, sleep = realSleep }) {
  const turns = new Map();
  const wakers = new Set();
  let stopped = false;
  let lines = null;
  let linesFile = null;
  let notices = null;
  let noticesFile = null;

  const fixedLine = (eff, key) => {
    const file = eff.contentPolicy.linesFile;
    if (lines === null || linesFile !== file) {
      lines = loadFixedLines(file);
      linesFile = file;
    }
    return lines[key];
  };
  // The lines added to the end of an answer (the usage warning), from the same file but read apart from the fixed
  // lines: a file without one gives undefined here and still gives every fixed line above.
  let tails = null;
  let tailsFile = null;
  const tailLine = (eff, key) => {
    const file = eff.contentPolicy.linesFile;
    if (tails === null || tailsFile !== file) {
      tails = loadTailLines(file);
      tailsFile = file;
    }
    return tails[key];
  };
  // The notice texts, read again when the file named changes. A file that fails its checks throws.
  const noticeLines = (eff) => {
    const file = eff.contentPolicy?.noticeFile;
    if (typeof file !== 'string' || !file) throw new Error('no notice file');
    if (notices === null || noticesFile !== file) {
      notices = loadNoticeLines(file);
      noticesFile = file;
    }
    return notices;
  };
  const currentSecrets = () => (typeof secrets === 'function' ? secrets() : secrets) ?? [];
  // QQ switched off counts the same as the group coming off the list, as in the gate. The channel closes only after a running turn ends.
  const groupOf = (eff, id) => (eff?.qq?.enabled && eff.qq.groups && Object.hasOwn(eff.qq.groups, id) ? eff.qq.groups[id] : null);
  const rateOf = (eff) => ({
    accountPerMin: eff.limits.sendAccountPerMin,
    accountPerHour: eff.limits.sendAccountPerHour,
    groupPerMin: eff.limits.sendGroupPerMin,
  });
  const boundAppId = () => appId ?? bot?.appId ?? null;
  const accountOk = (eff) => Boolean(boundAppId()) && eff?.qq?.appId === boundAppId();

  function endOfWindow(ref) {
    return Math.min(ref.msgTs ?? ref.receivedAt, ref.receivedAt) + PASSIVE_WINDOW_MS;
  }
  // True when a send, or a wait of waitMs before one, would start inside the margin before the deadline.
  const tooLate = (deadline, waitMs = 0) => now() + waitMs + SEND_MARGIN_MS >= deadline;

  // The private line's ref names no group, and a key with no value would count as one the log dropped.
  function alertOnce(kind, ref, extra = {}) {
    const about = { eventKey: ref.eventKey, ...(ref.groupKey ? { groupKey: ref.groupKey } : {}) };
    store.addAlert(kind, { ...about, ...extra });
    log('exit_alert', { ...about, kind, ...extra });
  }

  function noteViolation(ref) {
    const at = now();
    const { value } = store.bumpCounter(`violation:${shanghaiDay(at)}`, at + 2 * 24 * HOUR);
    if (value >= VIOLATIONS_TO_LATCH && store.getControl('interject_paused') === null) {
      store.setControl('interject_paused', 'platform_violation', 'exit');
      alertOnce('interject_latched', ref, { count: value });
    }
  }

  // A wait the exit can cut short: stop() ends it at once, and wake() is polled, because nothing tells the exit about a /stop.
  function sleepUnless(ms, wake = () => false) {
    return new Promise((resolve) => {
      const done = () => {
        clearInterval(poll);
        wakers.delete(done);
        resolve();
      };
      const poll = setInterval(() => {
        if (wake()) done();
      }, WAKE_POLL_MS);
      poll.unref?.();
      wakers.add(done);
      Promise.resolve(sleep(ms)).then(done, done);
    });
  }

  // What stops a send right now, or null. A retry or a later part can come many seconds after the checks that let
  // the reply out, so these are read again.
  function hardStop(ref, pausable) {
    if (stopped) return 'exit_refused';
    if (tooLate(endOfWindow(ref))) return 'deadline';
    const eff = getEffective();
    if (eff?.mode !== 'live' || store.getControl('terminal_close') !== null || !accountOk(eff) || !groupOf(eff, ref.groupId)) return 'exit_refused';
    if (!pausable) return null;
    const p = store.pauseState(ref.groupKey);
    return p.global || p.group ? 'paused' : null;
  }

  const mayRetrySend = (ref, pausable) => hardStop(ref, pausable) === null;

  // The one POST of this module, for a group part and for the private line alike: a passive text reply. There is no
  // request without msg_id.
  const postText = (path, content, messageId, msgSeq) => bot.api.post(path, { content, msg_type: 0, msg_id: messageId, msg_seq: msgSeq });

  // One logical POST: durable before and after. Returns what the send table says should happen next. It is posted again,
  // with the same msg_seq, only after an error that shows the earlier attempt never left this machine.
  async function postPart(ref, row, content, { pausable = true, connectAttempts = SEND_CONNECT_ATTEMPTS, ownerStopped = () => false } = {}) {
    // Read again right before the first POST: a part can wait here after the checks that let it out.
    if (tooLate(endOfWindow(ref))) {
      store.markSend(row.sendId, 'aborted');
      log('exit_post', { eventKey: ref.eventKey, seq: row.msgSeq, part: row.part, state: 'deadline' });
      return { ok: false, action: 'stop', reason: 'deadline' };
    }
    crashpoint('before_post');
    store.markSend(row.sendId, 'sending');
    const path = `/v2/groups/${encodeURIComponent(ref.groupId)}/messages`;
    let res;
    for (let attempt = 1; ; attempt += 1) {
      try {
        res = await postText(path, content, ref.messageId, row.msgSeq);
        break;
      } catch (err) {
        crashpoint('after_post');
        const { qqCode, httpStatus } = classifySendError(err);
        if (!isDefinitelyNotSent(err)) {
          log('exit_post', { eventKey: ref.eventKey, seq: row.msgSeq, part: row.part, qqCode, httpStatus, state: 'error' });
          return { ok: false, ...resolveFailure(ref, row, content, qqCode, httpStatus) };
        }
        log('exit_post', { eventKey: ref.eventKey, seq: row.msgSeq, part: row.part, attempt, state: 'not_connected' });
        const again = attempt < connectAttempts && mayRetrySend(ref, pausable) && !ownerStopped();
        if (again) await sleep(CONNECT_RETRY_DELAY_MS);
        if (ownerStopped()) {
          store.markSend(row.sendId, 'failed', { qqCode, httpStatus });
          return { ok: false, action: 'stop', reason: 'aborted' };
        }
        if (!again || !mayRetrySend(ref, pausable)) {
          store.markSend(row.sendId, 'failed', { qqCode, httpStatus });
          alertOnce('send_not_connected', ref);
          return { ok: false, action: 'stop', reason: 'send_not_connected' };
        }
      }
    }
    crashpoint('after_post');
    if (typeof res?.id !== 'string' || !res.id) {
      store.markSend(row.sendId, 'uncertain', { httpStatus: 200 });
      alertOnce('send_uncertain', ref);
      log('exit_post', { eventKey: ref.eventKey, seq: row.msgSeq, part: row.part, httpStatus: 200, state: 'uncertain' });
      return { ok: false, action: 'stop', reason: 'send_uncertain' };
    }
    const refIdx = res?.ext_info?.ref_idx;
    const refKey = typeof refIdx === 'string' && refIdx ? store.key(refIdx) : null;
    store.markSend(row.sendId, 'sent', { httpStatus: 200, refKey });
    if (refKey) store.addBotRef(refKey, ref.groupKey, ref.eventKey);
    const refFacts = refKey ? { refState: 'present', refKey, ...refShape(refIdx) }
      : { refState: refIdx === undefined || refIdx === null || refIdx === '' ? 'absent' : 'not_string' };
    log('exit_post', { eventKey: ref.eventKey, seq: row.msgSeq, part: row.part, httpStatus: 200, state: 'sent', ...refFacts });
    return { ok: true };
  }

  // Section 6.3. Text from the platform is never read here: codes and status only.
  function resolveFailure(ref, row, content, qqCode, httpStatus) {
    const fail = { qqCode, httpStatus };
    if (qqCode === CODE_URL_REFUSED) {
      store.markSend(row.sendId, 'failed', fail);
      return { action: 'url_refused', reason: 'group_error' };
    }
    if (qqCode === CODE_DEDUPE) {
      const sha = shaOf(content);
      const seen = store.sendsForEvent(ref.eventKey).some((s) => s.state === 'sent' && s.text_sha === sha);
      if (seen) {
        store.markSend(row.sendId, 'sent', fail);
        return { action: 'continue' };
      }
      store.markSend(row.sendId, 'uncertain', fail);
      alertOnce('send_uncertain', ref, { qqCode });
      return { action: 'stop', reason: 'send_uncertain' };
    }
    if (CODES_PASSIVE.has(qqCode)) {
      store.markSend(row.sendId, 'failed', fail);
      return { action: 'stop', reason: 'passive_expired', passive: true };
    }
    if (qqCode === CODE_VIOLATION) {
      store.markSend(row.sendId, 'failed', fail);
      noteViolation(ref);
      return { action: 'stop', reason: 'platform_violation' };
    }
    if (CODES_GROUP.has(qqCode)) {
      store.markSend(row.sendId, 'failed', fail);
      store.setControl(`group_paused:${ref.groupKey}`, String(qqCode), 'exit');
      alertOnce('group_error', ref, { qqCode });
      return { action: 'stop', reason: 'group_error' };
    }
    if (CODES_DM.has(qqCode)) {
      store.markSend(row.sendId, 'failed', fail);
      alertOnce('group_error', ref, { qqCode });
      return { action: 'stop', reason: 'group_error' };
    }
    store.markSend(row.sendId, 'uncertain', fail);
    alertOnce('send_uncertain', ref, fail);
    return { action: 'stop', reason: 'send_uncertain' };
  }

  function abortRest(rows, from) {
    for (const r of rows.slice(from)) store.markSend(r.sendId, 'aborted');
  }

  function insertParts(ref, kind, parts, eff) {
    return store.insertSendParts({
      eventKey: ref.eventKey,
      groupKey: ref.groupKey,
      kind,
      parts: parts.map((p) => ({ textSha: shaOf(p) })),
      rate: rateOf(eff),
      now: now(),
    });
  }

  // The hourly limits of a fixed line, as [counter, limit, afterPost]. The failure line: per group. A quota line, or one
  // for a dropped message: per group and,
  // when the gate named the person (ref.senderKey), per person; perPerson false leaves the person's count out, for
  // someone in danger. The person's one is spent only by a line that went out or may have (afterPost), so a post that
  // failed does not leave them with silence for the hour.
  function lineLimits(ref, eff, limited, perPerson) {
    const hour = hourBucket(now());
    if (limited === 'failure') return [[`failline:${ref.groupKey}:${hour}`, eff.limits.failureLinePerGroupPerHour]];
    const name = Object.hasOwn(COUNTED_LINES, limited ?? '') ? COUNTED_LINES[limited] : null;
    if (!name) return [];
    const out = [[`${name}:${ref.groupKey}:${hour}`, QUOTA_LINE_PER_GROUP]];
    if (perPerson && ref.senderKey) out.push([`${name}_sender:${ref.groupKey}:${ref.senderKey}:${hour}`, QUOTA_LINE_PER_PERSON, true]);
    return out;
  }

  // The per-person limits of lines on their way: a member's dropped messages are refused side by side, outside the group's
  // lane, and each would find the limit unspent until the first line is out.
  const linesOnTheWay = new Set();

  // Sends a fixed line or an ack. One part. It applies its own checks and never touches the event row.
  async function sendOneLine(ref, { kind, text, pausable, limited = null, perPerson = true }) {
    if (stopped) return { sent: false, reason: 'stopped' };
    const eff = getEffective();
    if (!eff) return { sent: false, reason: 'no_effective' };
    if (eff.mode !== 'live') return { sent: false, reason: 'not_live' };
    if (store.getControl('terminal_close') !== null) return { sent: false, reason: 'terminal' };
    if (!accountOk(eff)) return { sent: false, reason: 'account' };
    if (!groupOf(eff, ref.groupId)) return { sent: false, reason: 'not_admitted' };
    if (pausable) {
      const p = store.pauseState(ref.groupKey);
      if (p.global || p.group) return { sent: false, reason: 'paused' };
    }
    if (tooLate(endOfWindow(ref))) return { sent: false, reason: 'deadline' };
    let hit;
    try {
      hit = policy.check(text).hit;
    } catch {
      hit = true;
    }
    if (hit) return { sent: false, reason: 'policy' };
    const limits = lineLimits(ref, eff, limited, perPerson);
    const late = limits.filter(([, , afterPost]) => afterPost);
    if (limits.some(([key, max]) => store.peekCounter(key) >= max) || late.some(([key]) => linesOnTheWay.has(key))) return { sent: false, reason: limited === 'failure' ? 'failline_rate' : `${COUNTED_LINES[limited]}_rate` };
    const inserted = insertParts(ref, kind, [text], eff);
    if (!inserted.ok) {
      log('exit_drop', { eventKey: ref.eventKey, reason: inserted.reason, kind });
      return { sent: false, reason: 'send_rate' };
    }
    // The hourly limits are spent last, once the line has its send row.
    const spendLimits = (list) => {
      for (const [key, max] of list) store.bumpCounter(key, (hourBucket(now()) + 2) * HOUR, max);
    };
    spendLimits(limits.filter(([, , afterPost]) => !afterPost));
    let result;
    for (const [key] of late) linesOnTheWay.add(key);
    try {
      result = await postPart(ref, inserted.rows[0], text, { pausable });
      if (late.length > 0 && store.sendsForEvent(ref.eventKey).some((s) => s.state === 'sent' || s.state === 'uncertain')) spendLimits(late);
    } finally {
      for (const [key] of late) linesOnTheWay.delete(key);
    }
    return { sent: result.ok === true || result.action === 'continue', reason: result.reason ?? null };
  }

  // A line that must not be lost to a full minute waits for room once, inside the passive window. Every check runs
  // again when it is sent.
  async function sendWaitingOnce(ref, line, why) {
    const first = await sendOneLine(ref, line);
    if (first.reason !== 'send_rate') return first;
    const eff = getEffective();
    if (!eff) return first;
    const waitMs = store.sendWaitMs({ groupKey: ref.groupKey, need: 1, rate: rateOf(eff), now: now() });
    if (!Number.isFinite(waitMs) || tooLate(endOfWindow(ref), waitMs)) return first;
    log('exit_wait', { eventKey: ref.eventKey, groupKey: ref.groupKey, reason: why, durationMs: waitMs });
    await sleepUnless(waitMs);
    return sendOneLine(ref, line);
  }

  // The ack is the group's only word that a command took, and /stop tends to come in a burst, when the rate is full.
  // It waits for room once. If it still cannot go out, the operator hears of it.
  async function sendAck(ref, text) {
    const ack = await sendWaitingOnce(ref, { kind: 'command_ack', text, pausable: false }, 'command_ack');
    if (ack.reason === 'send_rate') alertOnce('command_ack_refused', ref);
    return ack;
  }

  // exemptFromCap is for one case, decided by the gate: the failure line after /stop aborts a running turn for a person in danger.
  // That line comes right behind the stop ack, often in a full minute, so it also waits for room once. Whether it went
  // out is the gate's to report.
  // inDanger: a quota line goes out to a person in danger past their own hourly one; the group's limit still holds.
  async function sendFixed(ref, lineKey, { exemptFromCap = false, inDanger = false } = {}) {
    let text;
    try {
      const eff = getEffective();
      if (!eff) return { sent: false, reason: 'no_effective' };
      // The private line has its own way out (sendDirectLine) and is never a group's.
      if (lineKey === DIRECT_LINE_KEY) return { sent: false, reason: 'unknown_line' };
      text = fixedLine(eff, lineKey);
    } catch {
      log('exit_drop', { eventKey: ref.eventKey, reason: 'fixed_line_unreadable' });
      return { sent: false, reason: 'fixed_line_unreadable' };
    }
    if (typeof text !== 'string' || !text) return { sent: false, reason: 'unknown_line' };
    const line = { kind: 'fixed_line', text, pausable: true, limited: null, perPerson: !inDanger };
    if (QUOTA_LINE_KEYS.includes(lineKey)) line.limited = 'quota';
    else if (DROPPED_LINE_KEYS.includes(lineKey)) line.limited = 'dropped';
    else if (lineKey === 'modelFailed' && !exemptFromCap) line.limited = 'failure';
    if (exemptFromCap) return sendWaitingOnce(ref, line, 'fixed_line');
    const out = await sendOneLine(ref, line);
    // A rule the owner added before this line existed may hold a word of it (rules.local.json). The failure line, which
    // such a rule was checked against, says less but keeps the person from silence.
    if (line.limited !== 'quota' || out.reason !== 'policy') return out;
    log('fixed_line', { eventKey: ref.eventKey, kind: lineKey, reason: 'policy' });
    return sendFixed(ref, 'modelFailed');
  }

  // /clo notice (decision of 2026-12-14): the fixed parts for the variant, passive replies to the owner's message, through
  // the same checks as any line. Every part is checked before any is sent; a hit sends nothing and is never reworded.
  // {sent:true} only when every part is confirmed sent. Not pausable: the owner asked for it. A failure before any part
  // went out gets one fixed ack, but only when the refusal was local (content rule, rate, unreadable or oversized text).
  // After QQ answered a part with an error code nothing more is said (section 8.3: no fixed line after 40034006, the group
  // paused after a group code, the msg_id spent after a passive-window code); after an uncertain or partial send neither.
  async function sendNotice(ref, variant) {
    const fail = async (reason, alert = null, extra = {}, { ack = true } = {}) => {
      if (alert) alertOnce(alert, ref, extra);
      log('exit_drop', { eventKey: ref.eventKey, groupKey: ref.groupKey, reason, kind: 'notice' });
      if (ack) {
        const sent = await sendAck(ref, NOTICE_FAILED_ACK);
        log('command_ack', { eventKey: ref.eventKey, reason: sent?.reason ?? null });
      }
      return { sent: false, reason };
    };
    if (stopped) return { sent: false, reason: 'stopped' };
    const eff = getEffective();
    if (!eff) return { sent: false, reason: 'no_effective' };
    if (eff.mode !== 'live') return { sent: false, reason: 'not_live' };
    if (store.getControl('terminal_close') !== null) return { sent: false, reason: 'terminal' };
    if (!accountOk(eff)) return { sent: false, reason: 'account' };
    if (!groupOf(eff, ref.groupId)) return { sent: false, reason: 'not_admitted' };
    if (tooLate(endOfWindow(ref))) return { sent: false, reason: 'deadline' };
    let lines;
    try {
      lines = noticeLines(eff);
    } catch {
      return fail('notice_unreadable', 'notice_unreadable');
    }
    // The parts for the variant with the model names in place, from the models the gate named (noticePartsOf, the
    // function clo group notice-show prints from); a model the table does not know leaves the notice unsent, so a
    // placeholder never reaches QQ. Length and policy are checked on the filled text.
    const filled = noticePartsOf(lines, variant);
    if (filled.reason === 'unknown_variant') return fail('unknown_variant');
    if (!filled.parts) return fail('unknown_model', 'notice_unknown_model');
    const { parts } = filled;
    const maxParts = Math.min(eff.qq.maxPartsGroup, eff.limits.sendGroupPerMin, eff.limits.sendAccountPerMin);
    if (!noticeFits(parts, { maxParts, maxPartChars: eff.qq.maxPartChars })) return fail('notice_too_long', 'notice_too_long');
    const rawIds = [ref.groupId, ref.messageId, eff.qq.appId].filter(Boolean);
    for (const part of parts) {
      let hit;
      try {
        hit = policy.checkLeak(part, { secrets: currentSecrets(), rawIds });
        if (!hit.hit) hit = policy.check(part);
      } catch {
        hit = { hit: true, ruleId: 'check_error' };
      }
      if (hit.hit) return fail('policy', 'notice_policy', { ruleId: hit.ruleId });
    }
    let inserted = insertParts(ref, 'notice', parts, eff);
    if (!inserted.ok) {
      const waitMs = store.sendWaitMs({ groupKey: ref.groupKey, need: parts.length, rate: rateOf(eff), now: now() });
      if (Number.isFinite(waitMs) && !tooLate(endOfWindow(ref), waitMs)) {
        log('exit_wait', { eventKey: ref.eventKey, groupKey: ref.groupKey, reason: 'notice', durationMs: waitMs });
        await sleepUnless(waitMs);
        const again = hardStop(ref, false);
        if (again) return { sent: false, reason: again };
        inserted = insertParts(ref, 'notice', parts, getEffective());
      }
    }
    if (!inserted.ok) return fail('send_rate', 'notice_rate');
    const { rows } = inserted;
    for (let i = 0; i < parts.length; i += 1) {
      const halt = hardStop(ref, false);
      if (halt) {
        abortRest(rows, i);
        if (i > 0) alertOnce('notice_incomplete', ref);
        return { sent: false, reason: halt };
      }
      const result = await postPart(ref, rows[i], parts[i], { pausable: false });
      if (result.ok || result.action === 'continue') continue;
      abortRest(rows, i + 1);
      // A part QQ refused outright, with nothing before it out, is a failure before any part went out, but not a local one:
      // no ack.
      const outBefore = store.sendsForEvent(ref.eventKey).some((r) => r.kind === 'notice' && (r.state === 'sent' || r.state === 'uncertain'));
      if (!outBefore) return fail(result.reason ?? 'send_failed', null, {}, { ack: false });
      if (i > 0 || result.reason !== 'send_uncertain') alertOnce('notice_incomplete', ref);
      return { sent: false, reason: result.reason ?? 'send_failed' };
    }
    // textSha: the stamp of the text that went out, for the group's notice record (null when it cannot be made; the
    // notice is sent all the same and the gate marks the group told without it).
    let textSha = null;
    try {
      textSha = noticeStampOf(parts);
    } catch {
      textSha = null;
    }
    return { sent: true, reason: null, textSha };
  }

  // ---- the one line a private message gets ----

  // Owner's decision of 2026-12-24: a private message is answered with one fixed line saying that private chat is not
  // supported yet. Nothing else of private chat exists, and the message's own words never reach this module.
  // ref: { eventKey, senderKey, userId, messageId, receivedAt, msgTs } from the gate; userId is the sender of that very
  // message, and the only place the line can go.
  // A passive reply on the C2C route, the request a group part is (SDK 1.0.5: routes.ts messagePath gives
  // /v2/users/{openid}/messages, messages.ts buildMessageBody the body), through the same client. One POST and never a
  // second: no connect retry, no wait for send room, no other line in its place, never a proactive message. A result that
  // is not known is uncertain and stays so.
  // Limits, spent with the send row and before the POST, so a failure cannot repeat itself: one line to a sender in any
  // 60 minutes, DIRECT_PER_HOUR in a clock hour over all senders (so up to twice that within one hour across an hour
  // boundary), and the send limits every row counts toward: the
  // account's two, and a group's per-minute one for all private lines together, so a burst of private messages cannot
  // use up the minute that group replies need. One message is answered once, whatever QQ delivers again. After QQ
  // judged the line a violation (40034006) no more go out that Shanghai day (a development-time choice of 2026-12-24);
  // no group is paused and the interjection latch is not touched.
  // Returns { state: 'sent' | 'skipped' | 'failed' | 'uncertain', reason, qqCode, httpStatus }.
  async function sendDirectLine(ref) {
    const ended = (state, reason, { qqCode = null, httpStatus = null } = {}) => ({ state, reason, qqCode, httpStatus });
    const skipped = (reason) => ended('skipped', reason);
    if (stopped) return skipped('stopped');
    const eff = getEffective();
    if (!eff) return skipped('no_effective');
    if (!eff.qq?.enabled) return skipped('qq_disabled');
    if (eff.mode !== 'live') return skipped('not_live');
    if (store.getControl('terminal_close') !== null) return skipped('terminal');
    if (!accountOk(eff)) return skipped('account');
    const named = [ref?.eventKey, ref?.senderKey, ref?.userId, ref?.messageId].every((v) => typeof v === 'string' && v);
    // The sender id is a path segment of the POST below: only dots, a slash, a backslash, a control character,
    // whitespace or over 128 characters is no identity (ids.js usableDirectId), checked here again after the gate.
    if (!named || !usableDirectId(ref.userId) || !Number.isFinite(ref.receivedAt)) return skipped('no_identity');
    if (store.pauseState(null).global) return skipped('paused');
    if (tooLate(endOfWindow(ref))) return skipped('deadline');
    let text;
    try {
      text = fixedLine(eff, DIRECT_LINE_KEY);
    } catch {
      return skipped('fixed_line_unreadable');
    }
    if (typeof text !== 'string' || !text) return skipped('unknown_line');
    // Checked like every fixed text. A hit sends nothing: the line is never reworded, and no other line goes in its place.
    let hit;
    try {
      hit = policy.checkLeak(text, { secrets: currentSecrets(), rawIds: [ref.userId, ref.messageId, eff.qq.appId].filter(Boolean) });
      if (!hit.hit) hit = policy.check(text);
    } catch {
      hit = { hit: true, ruleId: 'check_error' };
    }
    if (hit.hit) {
      alertOnce('dm_notice_policy', ref, { ruleId: hit.ruleId });
      return skipped('policy');
    }

    const at = now();
    const senderCap = `dm_notice_sender:${ref.senderKey}`;
    const allCap = `dm_notice_all:${hourBucket(at)}`;
    if (store.sendsForEvent(ref.eventKey).length > 0) return skipped('duplicate');
    if (store.peekCounter(`dm_notice_violation:${shanghaiDay(at)}`) > 0) return skipped('violation_hold');
    if (store.peekCounter(senderCap) > 0) return skipped('rate_sender');
    if (store.peekCounter(allCap) >= DIRECT_PER_HOUR) return skipped('rate_all');
    // The row and both counts together. All private lines share one key in the group column, so the per-group minute
    // limit holds them together. A refusal spends neither count.
    const reserved = store.tx(() => {
      const r = store.insertSendParts({ eventKey: ref.eventKey, groupKey: DIRECT_GROUP_KEY, kind: DIRECT_KIND, parts: [{ textSha: shaOf(text) }], rate: rateOf(eff), now: at });
      if (!r.ok) return r;
      store.bumpCounter(senderCap, at + DIRECT_PER_SENDER_MS);
      store.bumpCounter(allCap, (hourBucket(at) + 2) * HOUR);
      return r;
    });
    if (!reserved.ok) return skipped(reserved.reason === 'group_minute' ? 'rate_minute' : 'account_rate');

    const row = reserved.rows[0];
    crashpoint('before_post');
    store.markSend(row.sendId, 'sending');
    let res;
    try {
      res = await postText(`/v2/users/${encodeURIComponent(ref.userId)}/messages`, text, ref.messageId, row.msgSeq);
    } catch (err) {
      crashpoint('after_post');
      const fail = classifySendError(err);
      // Never left this machine. Still not tried again: the person can write once more after the hour.
      if (isDefinitelyNotSent(err)) {
        store.markSend(row.sendId, 'failed', fail);
        return ended('failed', 'send_not_connected', fail);
      }
      const refusal = directRefusal(fail.qqCode);
      if (!refusal) {
        store.markSend(row.sendId, 'uncertain', fail);
        alertOnce('dm_notice_uncertain', ref, fail);
        return ended('uncertain', 'send_uncertain', fail);
      }
      store.markSend(row.sendId, 'failed', fail);
      if (fail.qqCode === CODE_VIOLATION) store.bumpCounter(`dm_notice_violation:${shanghaiDay(at)}`, at + 2 * 24 * HOUR);
      alertOnce('dm_notice_failed', ref, fail);
      return ended('failed', refusal, fail);
    }
    crashpoint('after_post');
    if (typeof res?.id !== 'string' || !res.id) {
      store.markSend(row.sendId, 'uncertain', { httpStatus: 200 });
      alertOnce('dm_notice_uncertain', ref, { httpStatus: 200 });
      return ended('uncertain', 'send_uncertain', { httpStatus: 200 });
    }
    // The answer's ref_idx is not read: a later private message that quotes this line is not looked up anywhere.
    store.markSend(row.sendId, 'sent', { httpStatus: 200 });
    return ended('sent', null, { httpStatus: 200 });
  }

  // The one-line notice at the end of a member's first reply. It goes into the last part when it fits, or as a part of
  // its own while there is room, or not at all. Checked on its own: a hit drops the line, never the reply.
  function placeMemberLine(turn, parts, eff, maxParts) {
    if (turn.memberLine !== true || parts.length === 0) return null;
    let line;
    try {
      line = noticeLines(eff).memberLine;
    } catch {
      log('exit_drop', { eventKey: turn.eventKey, reason: 'member_line_unreadable' });
      return null;
    }
    if (policyHit(line, turn, eff).hit) {
      log('exit_drop', { eventKey: turn.eventKey, reason: 'member_line_policy' });
      return null;
    }
    const last = parts.length - 1;
    if ([...parts[last]].length + 1 + [...line].length <= eff.qq.maxPartChars) {
      parts[last] = `${parts[last]}\n${line}`;
      return { line, own: false };
    }
    if (parts.length < maxParts) {
      parts.push(line);
      return { line, own: true };
    }
    log('exit_drop', { eventKey: turn.eventKey, reason: 'member_line_no_room' });
    return null;
  }

  // Whether the part that carried the line was confirmed sent, in its first form or after a URL-free resend.
  function memberLineWentOut(turn, placed, parts) {
    if (!placed) return false;
    const carrier = parts.at(-1);
    const shas = new Set([shaOf(carrier), shaOf(removeUrls(carrier))]);
    return store.sendsForEvent(turn.eventKey).some((r) => r.state === 'sent' && shas.has(r.text_sha));
  }

  // The once-a-day usage warning (owner's decision, 2026-12-24), asked for by the gate when today's usage has reached
  // budget.warnAtPercent. It is the last line of the last part when that part has room, and nothing otherwise: never a
  // part of its own, so it costs no send, and the group's next answer tries again. Checked on its own: a hit drops the
  // line, never the reply, and the line is never reworded. Nothing is logged when the group has had its line today.
  // The group's counter for the Shanghai day is claimed last, right before delivery (max 1), so two answers cannot both
  // carry the line and a crash after the claim leaves it spent. While the day-wide hold is set (settleUsageWarn) no
  // group gets it. No store or file error here may cost the answer: any of them places nothing.
  function placeUsageWarn(turn, parts, eff) {
    // Each reason is written out in its log call, so the scan in tests/unit/cli-why.test.mjs finds it.
    const { eventKey } = turn;
    try {
      const at = now();
      const key = usageWarnCounter(turn.groupKey, at);
      if (store.peekCounter(key) > 0) return null;
      if (store.peekCounter(usageWarnHoldCounter(at)) > 0) {
        log('exit_drop', { eventKey, reason: 'usage_warn_hold' });
        return null;
      }
      let line = null;
      try {
        line = tailLine(eff, USAGE_WARN_LINE_KEY);
      } catch {
        // The file could not be read: only this line is lost.
      }
      if (typeof line !== 'string' || !line) {
        log('exit_drop', { eventKey, reason: 'usage_warn_unreadable' });
        return null;
      }
      if (policyHit(line, turn, eff).hit) {
        log('exit_drop', { eventKey, reason: 'usage_warn_policy' });
        return null;
      }
      const last = parts.length - 1;
      if ([...parts[last]].length + 1 + [...line].length > eff.qq.maxPartChars) {
        log('exit_drop', { eventKey, reason: 'usage_warn_no_room' });
        return null;
      }
      if (!store.bumpCounter(key, usageWarnExpiry(at), 1).ok) return null;
      parts[last] = `${parts[last]}\n${line}`;
      return { line, key };
    } catch {
      log('exit_drop', { eventKey, reason: 'usage_warn_error' });
      return null;
    }
  }

  // After delivery: whether the group's warning of the day stays spent, and what became of it. The rule is over every
  // send row of this event whose text is the carrying part's, as first reserved or after the URL-free resend (a resend
  // leaves the first rows aborted beside the new ones). Any such row sent, uncertain, sending or failed: it stays spent,
  // so an uncertain line counts as given and a part QQ refused is not attached to later answers that day. Every such
  // row aborted or pending, or no row at all: the part was never posted, and the counter is given back for the next
  // answer. A carrier QQ judged a violation (40034006) also sets the day-wide hold, for every group until the Shanghai
  // day ends, with one alert. A store error leaves the counter spent and never changes how the reply itself ended.
  function settleUsageWarn(turn, warn, parts) {
    try {
      const carrier = parts.at(-1);
      const shas = new Set([shaOf(carrier), shaOf(removeUrls(carrier))]);
      const rows = store.sendsForEvent(turn.eventKey).filter((r) => shas.has(r.text_sha));
      const any = (...states) => rows.some((r) => states.includes(r.state));
      if (rows.some((r) => r.qq_code === CODE_VIOLATION)) {
        const at = now();
        if (store.bumpCounter(usageWarnHoldCounter(at), usageWarnExpiry(at)).value === 1) alertOnce('usage_warn_violation', refOf(turn));
      }
      if (!any('sent', 'uncertain', 'sending', 'failed')) {
        store.q('DELETE FROM counters WHERE key=?').run(warn.key);
        return 'not_sent';
      }
      if (any('sent')) return 'sent';
      return any('uncertain', 'sending') ? 'uncertain' : 'failed';
    } catch {
      return 'unknown';
    }
  }

  // An answer to what someone said to her: it keeps the addressed length, its parts and its send retries. A follow-up
  // has this without being required, so a failure, a refusal or silence says nothing in the group.
  const fullAnswer = (turn) => turn.required === true || turn.fullAnswer === true;

  function refOf(turn) {
    return { eventKey: turn.eventKey, groupKey: turn.groupKey, groupId: turn.groupId, messageId: turn.messageId, receivedAt: turn.receivedAt, msgTs: turn.msgTs };
  }

  // Section 6.2 step 3, in order. Each failure is a drop with a logged reason.
  function authorizeReply(turn) {
    const eff = getEffective();
    const drop = (state, reason, why) => {
      log('exit_drop', { eventKey: turn.eventKey, groupKey: turn.groupKey, reason: why });
      return { eff: null, stop: { state, reason } };
    };
    if (!eff) return drop('failed', 'exit_refused', 'no_effective');
    if (eff.mode !== 'live') return drop('failed', 'exit_refused', 'not_live');
    if (store.getControl('terminal_close') !== null) return drop('failed', 'exit_refused', 'terminal');
    if (!accountOk(eff)) return drop('failed', 'exit_refused', 'account');
    if (store.getEvent(turn.eventKey)?.state !== 'dispatching') return drop('failed', 'exit_refused', 'event_state');
    if (!groupOf(eff, turn.groupId)) return drop('failed', 'exit_refused', 'not_admitted');
    const p = store.pauseState(turn.groupKey);
    if (p.global || p.group) return drop('paused', 'paused', 'paused');
    if (tooLate(turn.deadlineAt)) return drop('failed', 'deadline', 'deadline');
    return { eff, stop: null };
  }

  function policyHit(text, turn, eff) {
    const rawIds = [turn.groupId, turn.senderId, turn.messageId, eff.qq.appId].filter(Boolean);
    try {
      const leak = policy.checkLeak(text, { secrets: currentSecrets(), rawIds });
      if (leak.hit) return leak;
      return policy.check(text);
    } catch {
      return { hit: true, ruleId: 'check_error', category: 'error' };
    }
  }

  async function dropForPolicy(t, hit) {
    const { turn } = t;
    const at = now();
    store.bumpCounter(`policy_drop:${shanghaiDay(at)}:${hit.ruleId}:${turn.tier}`, at + 2 * 24 * HOUR);
    log('exit_policy_drop', { eventKey: turn.eventKey, groupKey: turn.groupKey, ruleId: hit.ruleId, path: turn.tier, tier: turn.tier });
    if (turn.required) {
      const fixed = await sendFixed(refOf(turn), 'policyDropped');
      log('fixed_line', { eventKey: turn.eventKey, kind: 'policyDropped', reason: fixed.reason ?? null });
    }
    return { state: 'policy_dropped', reason: hit.ruleId };
  }

  function reserveParts(turn, ref, parts, kind, eff) {
    return store.tx(() => {
      const r = insertParts(ref, kind, parts, eff);
      if (r.ok && !store.transition(turn.eventKey, 'dispatching', 'delivering')) throw new Error('event moved');
      return r;
    });
  }

  // Waits until this many parts could fit. False when that cannot happen inside the passive window.
  async function waitOutRate(turn, ref, need, eff, reason, ownerStopped) {
    const waitMs = store.sendWaitMs({ groupKey: ref.groupKey, need, rate: rateOf(eff), now: now() });
    if (!Number.isFinite(waitMs) || tooLate(turn.deadlineAt, waitMs)) return false;
    log('exit_wait', { eventKey: turn.eventKey, groupKey: turn.groupKey, reason, durationMs: waitMs });
    await sleepUnless(waitMs, ownerStopped);
    return true;
  }

  // The money for a full answer is already spent, so it waits for room inside the passive window.
  async function waitForRoom(turn, ref, parts, kind, firstEff, refused, ownerStopped) {
    let eff = firstEff;
    let inserted = refused;
    while (!inserted.ok) {
      if (!(await waitOutRate(turn, ref, parts.length, eff, inserted.reason, ownerStopped))) return inserted;
      if (stopped) return { ok: false, stop: refuse('exit_refused') };
      if (ownerStopped()) return { ok: false, stop: refuse('aborted') };
      const again = authorizeReply(turn);
      if (again.stop) return { ok: false, stop: again.stop };
      eff = again.eff;
      inserted = reserveParts(turn, ref, parts, kind, eff);
    }
    return inserted;
  }

  // Someone who asked hears that the answer failed, unless some of it has reached them or the owner stopped the turn.
  async function tellFailedIfNothingOut(turn, ref, ownerStopped) {
    if (!turn.required || ownerStopped()) return;
    if (store.sendsForEvent(ref.eventKey).some((s) => s.state === 'sent' || s.state === 'uncertain')) return;
    const fixed = await sendFixed(ref, 'modelFailed');
    log('fixed_line', { eventKey: turn.eventKey, kind: 'modelFailed', reason: fixed.reason ?? null });
  }

  async function refuseForRate(turn, ref, reason, ownerStopped) {
    log('exit_drop', { eventKey: turn.eventKey, groupKey: turn.groupKey, reason });
    store.addAlert('send_rate', { eventKey: turn.eventKey, groupKey: turn.groupKey, reason });
    await tellFailedIfNothingOut(turn, ref, ownerStopped);
    return refuse('send_rate');
  }

  // Why the rest of this reply must not go out, or null. The deadline comes first, so a reply that ran out of time says so.
  function partStop(turn, ref, ownerStopped) {
    if (stopped) return refuse('exit_refused');
    if (tooLate(turn.deadlineAt)) return refuse('deadline');
    if (ownerStopped()) return refuse('aborted');
    const why = hardStop(ref, true);
    if (!why) return null;
    log('exit_drop', { eventKey: turn.eventKey, groupKey: turn.groupKey, reason: why });
    return why === 'paused' ? { state: 'paused', reason: 'paused' } : refuse(why);
  }

  // The refused row and the rows sent before it stay on the rate, so a long reply can need room it does not have yet.
  // A full answer waits once. Whether QQ counts a refused request is not known, so the row keeps counting.
  async function reserveResend(turn, ref, parts, ownerStopped) {
    const before = partStop(turn, ref, ownerStopped);
    if (before) return { ok: false, stop: before };
    const inserted = insertParts(ref, 'reply_url_stripped', parts, getEffective());
    if (inserted.ok || !fullAnswer(turn)) return inserted;
    if (!(await waitOutRate(turn, ref, parts.length, getEffective(), inserted.reason, ownerStopped))) return inserted;
    const after = partStop(turn, ref, ownerStopped);
    if (after) return { ok: false, stop: after };
    return insertParts(ref, 'reply_url_stripped', parts, getEffective());
  }

  // Steps 8 and 9, with one URL-free resend for 40054010. posted collects each part that reached the group or may have:
  // sent, or uncertain. A part refused for its content, or one never sent, is not in it.
  async function deliver(turn, firstParts, kind, eff, ownerStopped, posted = []) {
    const ref = refOf(turn);
    let parts = firstParts;
    let urlsRemoved = false;
    let inserted;
    try {
      inserted = reserveParts(turn, ref, parts, kind, eff);
      if (!inserted.ok && fullAnswer(turn)) inserted = await waitForRoom(turn, ref, parts, kind, eff, inserted, ownerStopped);
    } catch {
      return refuse('exit_refused');
    }
    if (inserted.stop) return inserted.stop;
    if (!inserted.ok) return refuseForRate(turn, ref, inserted.reason, ownerStopped);
    let { rows } = inserted;

    for (let i = 0; i < parts.length; i += 1) {
      const halt = partStop(turn, ref, ownerStopped);
      if (halt) {
        abortRest(rows, i);
        return halt;
      }
      // Nobody asked for an interjection, and one that arrives 45 s late has missed the conversation.
      const result = await postPart(ref, rows[i], parts[i], { connectAttempts: fullAnswer(turn) ? SEND_CONNECT_ATTEMPTS : 1, ownerStopped });
      if (result.ok || result.action === 'continue' || result.reason === 'send_uncertain') posted.push(parts[i]);
      if (result.ok || result.action === 'continue') continue;
      abortRest(rows, i + 1);
      if (result.action === 'url_refused') {
        const stripped = parts.slice(i).map(removeUrls);
        const changed = stripped.some((p, n) => p !== parts[i + n]);
        if (urlsRemoved || !changed) {
          alertOnce('group_error', ref, { qqCode: CODE_URL_REFUSED });
          await tellFailedIfNothingOut(turn, ref, ownerStopped);
          return refuse('group_error');
        }
        urlsRemoved = true;
        const again = await reserveResend(turn, ref, stripped, ownerStopped);
        if (again.stop) return again.stop;
        if (!again.ok) return refuseForRate(turn, ref, again.reason, ownerStopped);
        parts = stripped;
        rows = again.rows;
        i = -1;
        continue;
      }
      if (result.passive && turn.required) alertOnce('passive_expired', ref);
      return refuse(result.reason);
    }
    return { state: 'completed', reason: 'sent' };
  }

  // quotaLine: { lineKey, senderKey, inDanger } from the gate when the provider said its limit or balance is used up, so
  // the turn that met it says so instead of the failure line. Null otherwise.
  async function finishEmpty(t, hostError, quotaLine = null) {
    const { turn } = t;
    if (!turn.required) return { state: 'silent', reason: hostError ? 'host_error' : 'no_reply' };
    const reason = hostError ? 'host_error' : 'required_no_text';
    const p = store.pauseState(turn.groupKey);
    if (p.global || p.group) return { state: 'failed', reason };
    alertOnce('model_failed', refOf(turn), { reason });
    const lineKey = hostError && quotaLine ? quotaLine.lineKey : 'modelFailed';
    const ref = lineKey === 'modelFailed' ? refOf(turn) : { ...refOf(turn), senderKey: quotaLine.senderKey };
    const fixed = await sendFixed(ref, lineKey, { inDanger: quotaLine?.inDanger === true });
    log('fixed_line', { eventKey: turn.eventKey, kind: lineKey, reason: fixed.reason ?? null });
    return { state: 'failed', reason };
  }

  return {
    beginTurn(turn) {
      turns.set(turn.turnId, { turn, buffer: [], hostError: false });
    },

    // The turn runner's deliver callback. It only buffers: nothing is posted until the turn has ended.
    collect(turnId, { text, isError } = {}, { kind } = {}) {
      const t = turns.get(turnId);
      if (stopped || !t) return suppressed('not_active');
      if (kind !== 'final') return suppressed('non_final');
      if (isError === true) {
        t.hostError = true;
        log('exit_drop', { eventKey: t.turn.eventKey, reason: 'host-error-text' });
        return suppressed('host_error');
      }
      const body = typeof text === 'string' ? text.trim() : '';
      // A silent token (core/silent.js, the reading the turn runner uses): alone on any turn, anywhere on an optional one.
      if (!body || isSilentReply(body, t.turn)) return suppressed('silent');
      // What arrives here is the model's text; the checks at the end of the turn apply to all of it.
      t.buffer.push(body);
      log('exit_collect', { eventKey: t.turn.eventKey, count: t.buffer.length });
      return { messageIds: [], visibleReplySent: true };
    },

    // Whether the run has handed this turn a reply that would be posted. Read-only: nothing is sent through it.
    hasReply(turnId) {
      return (turns.get(turnId)?.buffer.length ?? 0) > 0;
    },

    // usageWarn: true when the gate found today's usage at the warning threshold for this answer (placeUsageWarn).
    async finishTurn(turnId, { hostError = false, aborted = false, ownerStopped = () => false, quotaLine = null, usageWarn = false } = {}) {
      const t = turns.get(turnId);
      turns.delete(turnId);
      if (!t || stopped) return refuse('exit_refused');
      const { turn } = t;
      if (aborted) return refuse('aborted');
      const failed = hostError || t.hostError;
      const whole = t.buffer.join('\n\n');
      if (!whole) return finishEmpty(t, failed, quotaLine);

      const { eff, stop } = authorizeReply(turn);
      if (stop) return stop;

      const hit = policyHit(whole, turn, eff);
      if (hit.hit) return dropForPolicy(t, hit);

      const plain = shapeForQq(whole, turn.inboundUrls);
      // Shaping can reveal a token from inside backticks, tildes or a code block, so the posted form is asked about too.
      if (isSilentReply(plain, turn)) return finishEmpty(t, failed, quotaLine);
      // What is posted is what counts: markup inside a phrase or number hid it from the check above.
      const shapedHit = policyHit(plain, turn, eff);
      if (shapedHit.hit) return dropForPolicy(t, shapedHit);
      // Code keeps its characters when shaped, so markup there can still split a match. This form is never posted.
      const checkForm = checkFormForQq(whole, turn.inboundUrls);
      if (checkForm !== plain) {
        const checkHit = policyHit(checkForm, turn, eff);
        if (checkHit.hit) return dropForPolicy(t, checkHit);
      }

      // One reply must fit the send rate, or it could never go out at all.
      const maxParts = Math.min(eff.qq.maxPartsGroup, eff.limits.sendGroupPerMin, eff.limits.sendAccountPerMin);
      const parts = fullAnswer(turn)
        ? splitParts(plain, eff.qq.maxPartChars, maxParts)
        : clipToSentence(plain, Math.min(eff.qq.interjectMaxChars, eff.qq.maxPartChars));
      if (parts.length === 0) return finishEmpty(t, failed, quotaLine);
      const placed = turn.required ? placeMemberLine(turn, parts, eff, maxParts) : null;
      // The usage warning: on an answer someone asked for, and never beside the member line (two program lines on one
      // answer; the group's next answer carries the warning). Claimed here, as the last thing before delivery.
      const warn = usageWarn === true && turn.required && !placed ? placeUsageWarn(turn, parts, eff) : null;
      // Her posted words are kept in the group's memory ring, so the gate is told which ones went out. The notice line
      // and the usage warning are not her words, and stay out of it. At most one of the two is on an answer.
      const posted = [];
      const out = await deliver(turn, parts, 'reply', eff, ownerStopped, posted);
      const tail = placed?.line ?? warn?.line ?? null;
      const said = tail !== null
        ? posted.filter((p) => p !== tail).map((p) => (p.endsWith(`\n${tail}`) ? p.slice(0, -(tail.length + 1)) : p))
        : posted;
      const withMember = placed ? { ...out, memberLineSent: memberLineWentOut(turn, placed, parts) } : out;
      const withLine = warn ? { ...withMember, usageWarn: settleUsageWarn(turn, warn, parts) } : withMember;
      return said.length > 0 ? { ...withLine, posted: said } : withLine;
    },

    sendFixed,

    sendNotice,

    sendDirectLine,

    accountOk: () => accountOk(getEffective()),

    isStopped: () => stopped,

    commandAck(ref, ackText) {
      return sendAck(ref, ackText);
    },

    // Read-only liveness probe. Nothing else is reachable through it. A failed new connection says little on a lossy
    // path, so it is tried again here: three such ticks in a row had been rebuilding working sockets every hour or two.
    async probe() {
      for (let attempt = 1; !stopped; attempt += 1) {
        try {
          await bot.api.get(PROBE_PATH);
          return true;
        } catch (err) {
          // Logged so the classifier can be seen working on a real connection.
          const notSent = isDefinitelyNotSent(err);
          log('liveness_probe', { state: notSent ? 'not_connected' : 'error_other', attempt, httpStatus: Number.isInteger(err?.httpStatus) ? err.httpStatus : null });
          if (!notSent || attempt >= PROBE_CONNECT_ATTEMPTS) return false;
          await sleep(CONNECT_RETRY_DELAY_MS);
        }
      }
      return false;
    },

    stop() {
      stopped = true;
      for (const wake of [...wakers]) wake();
    },
  };
}
