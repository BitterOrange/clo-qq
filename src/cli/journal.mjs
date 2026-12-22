// What clo why and clo report read: clo.db and events.jsonl with its rotated files. Strictly read-only: the database is
// opened read-only (never created, migrated or narrowed, as openStore would), nothing is logged, and a missing file is a
// state to say, not an error. Works beside a running bot.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { providerOfConfig, providerOfEffective } from '../clo-plugin/lib/core/config.js';
import { hmacKey } from '../clo-plugin/lib/core/ids.js';
import { NON_TERMINAL_STATES, SCHEMA_VERSION } from '../clo-plugin/lib/core/store.js';
import { CliError, readConfig, readEffective } from './common.mjs';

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

export const KIND_TEXT = { at: '@ 她', reply_bot: '回复她', name: '叫名字', ordinary: '普通消息', interject: '插话', command: '命令', none: '没分类' };
/**
 * The kind shown for a row. name and name_addressed are one: the row takes the second only once she is about to answer.
 * An ordinary message she took up is an interjection to whoever looks at the group; the row may still say ordinary.
 */
export function kindOf(ev, cost) {
  if (ev.cls === 'name_addressed') return 'name';
  if (ev.cls === 'ordinary' && cost?.turn) return 'interject';
  return Object.hasOwn(KIND_TEXT, ev.cls ?? '') ? ev.cls : 'none';
}

const ASKED = new Set(['at', 'reply_bot', 'name', 'none']);
/** An @, a reply to her or her name (or a message dropped before it was sorted) that has ended with no part of an answer. */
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
