// What clo why and clo report read: clo.db and events.jsonl with its rotated files. Strictly read-only: the database is
// opened read-only (never created, migrated or narrowed, as openStore would), nothing is logged, and a missing file is a
// state to say, not an error. Works beside a running bot.
// Also here, read the same way: what the kept rows say about each listed group (groupReach, for clo status and doctor's
// group_reach), and how each group was told (noticeTold, for clo group list, clo group notice-show and doctor's notice_text).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { providerOfConfig, providerOfEffective } from '../clo-plugin/lib/core/config.js';
import { hmacKey } from '../clo-plugin/lib/core/ids.js';
import { noticeVariantOf } from '../clo-plugin/lib/core/notice.js';
import { NON_TERMINAL_STATES, NOTICE_SENT_PREFIX, parseNoticeRecord, SCHEMA_VERSION } from '../clo-plugin/lib/core/store.js';
import { CliError, noticeToldOf, readConfig, readEffective, readNoticeLines } from './common.mjs';

export const DAY_MS = 24 * 3600000;
export const EVENT_DAYS_DEFAULT = 14;
const SHANGHAI_MS = 8 * 3600000;
const OPEN = new Set(NON_TERMINAL_STATES);

export const clock = (ms) => new Date(ms + SHANGHAI_MS).toISOString().replace('T', ' ').slice(0, 19);
export const timeOf = (ms) => clock(ms).slice(11);
export const seconds = (ms) => `${(ms / 1000).toFixed(1)} 秒`;
export const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
// A code from a log line or a row, as it may be printed: a short token, or a question mark. The log and the store hold
// tokens only, so this is for a line something else wrote.
export const code = (v) => (typeof v === 'string' && /^[A-Za-z0-9_.:/-]{1,64}$/.test(v) ? v : '?');
export const shortKey = (key) => code(String(key).slice(0, 8));

/** Runs fn on the database read-only, in one read transaction. fn gets null when there is nothing to read yet. */
export function withJournal(ctx, fn) {
  const file = ctx.paths.db;
  if (!existsSync(file)) return fn(null);
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA busy_timeout=5000');
    db.prepare('SELECT COUNT(*) AS n FROM sqlite_master').get();
  } catch {
    db?.close();
    throw new CliError('clo.db 打不开，什么都没有改。运行 clo doctor 看原因。');
  }
  try {
    const { user_version: found } = db.prepare('PRAGMA user_version').get();
    if (found > SCHEMA_VERSION) throw new CliError('clo.db 是更新的版本写的，这个版本读不了。什么都没有改。');
    // An empty file has no tables until the bot first opens it.
    if (!db.prepare("SELECT 1 AS y FROM sqlite_master WHERE type='table' AND name='events'").get()) return fn(null);
    // One moment of the ledger for every query below, whatever the bot writes meanwhile.
    db.exec('BEGIN');
    return fn(db);
  } finally {
    db.close();
  }
}

/** The settings both commands need. A broken or missing config.json only costs the group names. */
export function settingsOf(ctx) {
  let cfg = null;
  try {
    cfg = readConfig(ctx);
  } catch {
    cfg = null;
  }
  const effective = readEffective(ctx);
  let provider = null;
  try {
    provider = cfg ? providerOfConfig(cfg) : effective ? providerOfEffective(effective) : null;
  } catch {
    provider = null;
  }
  const eventDays = effective?.retention?.eventDays ?? cfg?.retention?.eventDays;
  return {
    cfg, provider: provider?.kind ?? null, budget: effective?.budget ?? cfg?.budget ?? null,
    eventDays: Number.isInteger(eventDays) && eventDays > 0 ? eventDays : EVENT_DAYS_DEFAULT,
    sendDays: effective?.retention?.sendDays ?? cfg?.retention?.sendDays ?? null,
  };
}

/** group key -> the owner's name for the group. The rows hold keyed hashes, so the configured ids are hashed the same way. */
export function groupNames(db, cfg) {
  const names = new Map();
  const salt = db.prepare("SELECT value FROM meta WHERE key='hmac_salt'").get()?.value;
  if (salt) for (const [id, g] of Object.entries(cfg?.qq?.groups ?? {})) names.set(hmacKey(salt, id), String(g?.label ?? '没有名字的群'));
  return names;
}
export const groupName = (names, key) => names.get(key) ?? `不在名单的群 ${shortKey(key)}`;

/** Every row of `events`, oldest first, each with its place counted back from the newest (n, 1 is the newest). */
// An @ or a reply ends on a decision only when its sender was over the hourly count and the words were looked at once
// more: the count is why there was no answer, and any other wording would mark that message out (docs/group-chat-design.md, "Messages in danger").
const OVER_COUNT = new Set(['decision_skip', 'decision_invalid', 'decision_cap']);
const reasonOf = (r) => ((r.cls === 'at' || r.cls === 'reply_bot') && OVER_COUNT.has(r.reason) ? 'sender_rate' : r.reason);
export function loadEvents(db) {
  const rows = db.prepare('SELECT event_key, group_key, cls, state, reason, merged_into, received_at FROM events ORDER BY received_at, rowid').all();
  return rows.map((r, i) => ({
    n: rows.length - i, key: r.event_key, groupKey: r.group_key, cls: r.cls, state: r.state, reason: reasonOf(r), mergedInto: r.merged_into, at: r.received_at,
  }));
}

const REPLY_KINDS = new Set(['reply', 'reply_url_stripped']);
/** event key -> { replied, firstSentAt, line }: whether a part of a reply is confirmed out, when, and whether a fixed line is. */
export function loadSends(db) {
  const out = new Map();
  for (const s of db.prepare("SELECT event_key, kind, updated_at FROM sends WHERE state='sent' ORDER BY msg_seq").all()) {
    const e = out.get(s.event_key) ?? { replied: false, firstSentAt: null, line: false };
    if (REPLY_KINDS.has(s.kind)) {
      e.replied = true;
      e.firstSentAt ??= s.updated_at;
    } else if (s.kind === 'fixed_line') e.line = true;
    out.set(s.event_key, e);
  }
  return out;
}

// What a reservation counts for, as the ledger counts it: settled at the figure, given back at nothing, else its hold.
export const COST_SQL = "CASE status WHEN 'settled' THEN COALESCE(actual_micros, 0) WHEN 'released' THEN 0 ELSE held_micros END";

/** event key -> { micros, open, turn }: open says part of it is still a hold, turn that a reply was paid for or tried. */
export function loadCosts(db) {
  const rows = db.prepare(`SELECT event_key AS k, SUM(${COST_SQL}) AS micros, SUM(status IN ('held','unsettled')) AS open, SUM(category='reply') AS turn
                           FROM reservations WHERE event_key IS NOT NULL GROUP BY event_key`).all();
  return new Map(rows.map((r) => [r.k, { micros: r.micros, open: r.open > 0, turn: r.turn > 0 }]));
}

export const KIND_TEXT = { at: '@ 她', reply_bot: '回复她', name: '叫名字', followup: '追问', ordinary: '普通消息', interject: '插话', command: '命令', none: '没分类' };
/**
 * The kind shown for a row. name and name_addressed are one: the row takes the second only once she is about to answer.
 * followup and followup_addressed are one the same way: a follow-up answered on the crisis route keeps the first, and
 * must not stand out.
 * An ordinary message she took up is an interjection to whoever looks at the group; the row may still say ordinary.
 */
export function kindOf(ev, cost) {
  if (ev.cls === 'name_addressed') return 'name';
  if (ev.cls === 'followup_addressed') return 'followup';
  if (ev.cls === 'ordinary' && cost?.turn) return 'interject';
  return Object.hasOwn(KIND_TEXT, ev.cls ?? '') ? ev.cls : 'none';
}

const ASKED = new Set(['at', 'reply_bot', 'name', 'none']);
/**
 * An @, a reply to her or her name (or a message dropped before it was sorted) that has ended with no part of an answer.
 * Not a follow-up: nobody called her, and she may stay silent.
 */
export const isUnanswered = (ev, kind, send) => ASKED.has(kind) && !OPEN.has(ev.state) && ev.state !== 'merged' && ev.state !== 'completed' && send?.replied !== true;
export const isOpen = (ev) => OPEN.has(ev.state);

// events.jsonl first, then events.jsonl.1 and on. In that order a rotation between two reads repeats a file instead of
// losing one, and a repeated file is known by its first line.
function logFiles(file) {
  const base = basename(file);
  let names = [];
  try {
    names = readdirSync(dirname(file));
  } catch {
    // No log folder yet.
  }
  const old = names.map((n) => (n.startsWith(`${base}.`) && /^[1-9]\d{0,3}$/.test(n.slice(base.length + 1)) ? Number(n.slice(base.length + 1)) : null)).filter((n) => n !== null);
  return [file, ...old.sort((a, b) => a - b).map((n) => join(dirname(file), `${base}.${n}`))];
}

/**
 * The log lines that pass keep(text) (cheap, on the raw line) and parse, oldest first.
 * -> { lines, since }: since is the time of the oldest line there is, or null without any.
 */
export function readLog(paths, keep) {
  const seen = new Set();
  const lines = [];
  let since = null;
  for (const file of logFiles(paths.eventLog)) {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const rows = text.split('\n');
    if (!rows[0] || seen.has(rows[0])) continue;
    seen.add(rows[0]);
    const parse = (row) => {
      try {
        const v = JSON.parse(row);
        return v && typeof v === 'object' && typeof v.event === 'string' && isNum(v.t) ? v : null;
      } catch {
        // A line being written now, or a damaged one.
        return null;
      }
    };
    for (const row of rows) {
      const first = parse(row);
      if (!first) continue;
      since = since === null ? first.t : Math.min(since, first.t);
      break;
    }
    for (const row of rows) {
      const v = row && keep(row) ? parse(row) : null;
      if (v) lines.push(v);
    }
  }
  return { lines: lines.sort((a, b) => a.t - b.t), since };
}

export function wholeFlag(flags, name, { def, min, max, why = '' }) {
  if (flags[name] === undefined) return def;
  const raw = flags[name];
  const n = typeof raw === 'string' && /^\d{1,6}$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < min || n > max) throw new CliError(`${name} 要写 ${min} 到 ${max} 的整数。${why}`);
  return n;
}

// ---- what the kept rows say about a listed group ----

const saltOf = (db) => db.prepare("SELECT value FROM meta WHERE key='hmac_salt'").get()?.value ?? null;

export const GROUP_REACH_DAYS = 7;
export const GROUP_REACH_MIN_AT = 3;
// The classes a row takes only when the message reached her with no real @ and was not a reply to her: a plain line, a
// plain line she took up, her name, a follow-up without an @. QQ delivers such a message only when the group's owner has turned on reading all
// messages, so one row of these shows that the switch was on at that time. A reply to her (reply_bot) is left out:
// whether QQ delivers one without an @ while the switch is off is not known.
export const PLAIN_CLASSES = Object.freeze(['ordinary', 'interject', 'name', 'name_addressed', 'followup', 'followup_addressed']);
// The group switches that do nothing unless plain messages arrive.
const NEEDS_PLAIN = Object.freeze([['interject', '插话'], ['nameMention', '点名'], ['followUp', '追问']]);
const PLAIN_SQL = PLAIN_CLASSES.map((c) => `'${c}'`).join(',');

/**
 * Per listed group, from the rows still kept: when the newest plain message came, when the newest part of a reply was
 * confirmed sent, and the counts doctor's group_reach reads. Used by clo status and by doctor, so both say the same.
 * db: a database opened by withJournal. opts.at: now. opts.eventDays: how long event rows are kept.
 * -> Map of group id -> { label, lastOrdinaryAt, lastAnswerAt, days, atCount, plainCount, switches, suspect }
 *    lastOrdinaryAt, lastAnswerAt: milliseconds, or null when no kept row says so.
 *    days: the period the counts cover, GROUP_REACH_DAYS or the event retention when that is shorter.
 *    atCount: rows of class at in the period; plainCount: rows of PLAIN_CLASSES in the period.
 *    switches: the names of the group's switches that need plain messages and are on.
 *    suspect: such a switch is on, at least GROUP_REACH_MIN_AT real @ came in the period and no plain message did.
 *             That is an inference (the owner of the group may not have turned on reading all messages, or nobody said
 *             anything else); the program cannot read the group's setting.
 * The ids are for the caller to look a group up; nothing here is printed.
 */
export function groupReach(db, cfg, { at, eventDays = EVENT_DAYS_DEFAULT } = {}) {
  const out = new Map();
  const salt = saltOf(db);
  const days = Math.max(1, Math.min(GROUP_REACH_DAYS, Number.isInteger(eventDays) && eventDays > 0 ? eventDays : EVENT_DAYS_DEFAULT));
  const since = at - days * DAY_MS;
  const lastPlain = db.prepare(`SELECT MAX(received_at) AS t FROM events WHERE group_key=? AND cls IN (${PLAIN_SQL})`);
  const lastAnswer = db.prepare("SELECT MAX(updated_at) AS t FROM sends WHERE group_key=? AND state='sent' AND kind IN ('reply','reply_url_stripped')");
  const counts = db.prepare(`SELECT COALESCE(SUM(cls='at'), 0) AS n_at, COALESCE(SUM(cls IN (${PLAIN_SQL})), 0) AS n_plain FROM events WHERE group_key=? AND received_at>=? AND received_at<=?`);
  for (const [id, g] of Object.entries(cfg?.qq?.groups ?? {})) {
    const key = salt ? hmacKey(salt, id) : null;
    const c = key ? counts.get(key, since, at) : { n_at: 0, n_plain: 0 };
    const switches = NEEDS_PLAIN.filter(([name]) => g?.[name] === true).map(([, word]) => word);
    out.set(id, {
      label: String(g?.label ?? '没有名字的群'),
      lastOrdinaryAt: key ? lastPlain.get(key)?.t ?? null : null,
      lastAnswerAt: key ? lastAnswer.get(key)?.t ?? null : null,
      days, atCount: Number(c.n_at), plainCount: Number(c.n_plain), switches,
      suspect: switches.length > 0 && Number(c.n_at) >= GROUP_REACH_MIN_AT && Number(c.n_plain) === 0,
    });
  }
  return out;
}

/**
 * doctor's group_reach, a reminder only: true, or the sentence naming the groups groupReach finds suspect. Nothing to
 * say without a config, a database or such a group.
 */
export function groupReachCheck(ctx, cfg) {
  if (!cfg) return true;
  const { eventDays } = settingsOf(ctx);
  const reach = withJournal(ctx, (db) => (db ? groupReach(db, cfg, { at: ctx.now(), eventDays }) : null));
  const found = reach ? [...reach.values()].filter((r) => r.suspect) : [];
  if (found.length === 0) return true;
  const items = found.map((r) => `${r.label}（${r.switches.join('、')}开着，${r.atCount} 条 @）`).join('、');
  return `这些群打开了插话、点名或追问，可最近 ${found[0].days} 天只记到 @ 她的消息，没有一条普通消息（没有 @ 她、也没有回复她的）：${items}。这是推断：群主多半没有给她打开“获取群内全部消息”（全量消息），也可能只是这几天没人说别的话。没打开的话，不带 @ 的话到不了她：插话、点名和追问在这些群不起作用，那些话她也记不住。程序读不到群的这项设置，只能从收到的消息推断。`;
}

// ---- how each listed group was told ----

/** group id -> the /clo notice record of that group, or null. db may be null (no database yet). */
export function noticeRecords(db, cfg) {
  const out = new Map();
  const salt = db ? saltOf(db) : null;
  const row = db ? db.prepare('SELECT value FROM control WHERE key=?') : null;
  for (const id of Object.keys(cfg?.qq?.groups ?? {})) {
    out.set(id, salt ? parseNoticeRecord(row.get(`${NOTICE_SENT_PREFIX}${hmacKey(salt, id)}`)?.value ?? null) : null);
  }
  return out;
}

/**
 * How each listed group counts as told under the effective file, and how the text it was told compares with the text
 * in force (common.mjs noticeToldOf). Read-only.
 * -> { effective, lines, groups }: the effective file and the notice texts it names (either may be null), and a Map of
 *    group id -> noticeToldOf's answer.
 */
export function noticeTold(ctx, cfg) {
  const effective = readEffective(ctx);
  const lines = readNoticeLines(effective);
  const records = withJournal(ctx, (db) => noticeRecords(db, cfg));
  const groups = new Map();
  for (const [id, g] of Object.entries(cfg?.qq?.groups ?? {})) {
    let variant = null;
    try {
      variant = effective ? noticeVariantOf(effective, id) : null;
    } catch {
      variant = null;
    }
    groups.set(id, noticeToldOf(g, records.get(id) ?? null, variant, lines));
  }
  return { effective, lines, groups };
}

/**
 * doctor's notice_text, a reminder only. It reminds for a group told by /clo notice whose text has changed since; a
 * group whose text was not recorded is named in the detail of a passing line. "Told" is never changed by this.
 */
export function noticeTextCheck(ctx, cfg) {
  if (!cfg) return true;
  const { effective, lines, groups } = noticeTold(ctx, cfg);
  if (!effective) return true;
  if (!lines) return '告知文字读不了（persona/group-notice-lines.zh.json）：/clo notice 现在发不出，clo group notice-show 也看不了。';
  const labelsOf = (pick) => Object.entries(cfg.qq?.groups ?? {}).filter(([id]) => pick(groups.get(id))).map(([, g]) => String(g.label));
  const changed = labelsOf((t) => t?.by === 'bot' && t.text === 'changed');
  const unknown = labelsOf((t) => t?.by === 'bot' && t.text === 'unknown');
  const unknownText = unknown.length ? `${unknown.length} 个群用 /clo notice 告知时的文字没有记下来（记下来是这个版本才有的），那之后改没改过不知道：${unknown.join('、')}。` : '';
  if (changed.length === 0) return { ok: true, detail: unknownText };
  return `这些群是用 /clo notice 告知的，那之后告知文字改过：${changed.join('、')}。已告知的记录没有动，重不重发由你定；clo group notice-show <群> 看现在的文字。${unknownText}`;
}
