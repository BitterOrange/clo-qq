// Durable state on node:sqlite. Identifiers at rest are HMAC keys; only `discovery` and `pairing` hold raw IDs.
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DIRECT_KIND } from './contentPolicy.js';
import { hmacKey, shanghaiDay, shanghaiDayStart } from './ids.js';
import { sanitizeData } from './log.js';
import { mkdirPrivate, PRIVATE_FILE_MODE, PRIVATE_MODES, tryNarrowMode } from './private-fs.js';
import { SEARCH_CAP_PAUSE, SEARCH_ENABLED_CONTROL, SEARCH_PAUSE_KEY, searchCapPauseKey, searchCapsOf, searchDayCounter } from './providers/searchRegistry.js';

export const SCHEMA_VERSION = 2;
export const NON_TERMINAL_STATES = ['received', 'queued', 'deciding', 'approved', 'dispatching', 'delivering'];
export const TERMINAL_STATES = ['ignored', 'stale', 'merged', 'paused', 'dry_run', 'skipped', 'completed', 'silent',
  'policy_dropped', 'failed', 'restart_dropped', 'crash_unknown'];
const ALL_STATES = new Set([...NON_TERMINAL_STATES, ...TERMINAL_STATES]);
const TERMINAL = new Set(TERMINAL_STATES);
const SEND_MOVES = {
  pending: new Set(['sending', 'aborted', 'failed']),
  sending: new Set(['sent', 'failed', 'uncertain', 'aborted']),
};
// A reason or class is a token. This keeps message text out of the database even on a caller's mistake.
const TOKEN = /^[A-Za-z0-9_:.-]{1,64}$/;
const HOUR = 3600000;
const DAY = 24 * HOUR;
const ALERTS_PER_HOUR = 6;
const DISCOVERY_MAX_MS = 15 * 60000;
const DISCOVERY_MAX_ROWS = 1000;
const SNAPSHOT_KEEP_MS = 14 * DAY;
// clo group pair: a code lasts at most this long, and this many wrong tries spend it.
export const PAIRING_MAX_MS = 10 * 60000;
export const PAIRING_MAX_TRIES = 5;
const WAL_WAIT_MS = 5000;
// Starts of a day that found a reply cut off with its money unknown (recoverOnStart).
const CRASH_DAY = 'crash_day:';
// The one order for paid_paused. A lower rank never overwrites a higher one; an equal rank overwrites.
// The provider pauses (registry PROVIDER_PAUSES) sit beside the OpenRouter limits: no settlement pause may replace them.
// The hard-cap pause has no rank: it is not a paid_paused reason, it lives in a control of its own per kind.
const PAUSE_RANK = {
  usage_unavailable: 4,
  openrouter_key_limit: 3, openrouter_credits: 3,
  anthropic_credits: 3, anthropic_spend_limit: 3, anthropic_permission: 3, anthropic_price_unexpected: 3,
  crash_unsettled: 2, usage_missing: 2,
};
export const pauseRank = (reason) => PAUSE_RANK[reason] ?? 1;

const SCHEMA = `
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE events(
  event_key TEXT PRIMARY KEY, group_key TEXT NOT NULL, cls TEXT,
  state TEXT NOT NULL, reason TEXT, merged_into TEXT,
  run_gen TEXT NOT NULL, msg_ts INTEGER, received_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX events_state ON events(state);
CREATE INDEX events_received ON events(received_at);
CREATE TABLE sends(
  send_id TEXT PRIMARY KEY,
  event_key TEXT NOT NULL, group_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  msg_seq INTEGER NOT NULL, part INTEGER NOT NULL, text_sha TEXT NOT NULL,
  state TEXT NOT NULL,
  qq_code INTEGER, http_status INTEGER, ref_key TEXT, run_gen TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  UNIQUE(event_key, msg_seq));
CREATE INDEX sends_created ON sends(created_at);
CREATE INDEX sends_group ON sends(group_key, created_at);
CREATE TABLE reservations(
  id TEXT PRIMARY KEY, local_day TEXT NOT NULL, utc_day TEXT NOT NULL,
  tier TEXT NOT NULL,
  category TEXT NOT NULL,
  held_micros INTEGER NOT NULL, actual_micros INTEGER,
  status TEXT NOT NULL,
  source TEXT,
  event_key TEXT, model TEXT, run_gen TEXT NOT NULL,
  created_at INTEGER NOT NULL, settled_at INTEGER,
  provider TEXT);
CREATE INDEX reservations_day ON reservations(local_day, status);
CREATE TABLE interject_log(
  id TEXT PRIMARY KEY, group_key TEXT NOT NULL, event_key TEXT NOT NULL,
  status TEXT NOT NULL,
  local_day TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX interject_group ON interject_log(group_key, at);
CREATE TABLE counters(key TEXT PRIMARY KEY, value INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE control(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL);
CREATE TABLE bot_refs(ref_key TEXT PRIMARY KEY, group_key TEXT NOT NULL, event_key TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE key_snapshots(taken_at INTEGER PRIMARY KEY, usage_micros INTEGER, usage_daily_micros INTEGER,
  limit_micros INTEGER, remaining_micros INTEGER, limit_reset TEXT);
CREATE TABLE alerts(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL,
  detail TEXT NOT NULL, suppressed INTEGER NOT NULL DEFAULT 0, acked_at INTEGER);
CREATE TABLE discovery(group_id TEXT NOT NULL, member_id TEXT, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
  count INTEGER NOT NULL, PRIMARY KEY(group_id, member_id));
`;

const placeholders = (n) => new Array(n).fill('?').join(',');

// Who has had the one-line notice of their first @, per group (decision of 2026-12-14). Only a hash of group and member
// under a salt of its own (meta notice_salt, not hmac_salt), so a row cannot be joined with any other key. Created at open,
// so the schema stays at 2 and an older build opens the file and ignores the table.
const NOTICE_SCHEMA = `CREATE TABLE IF NOT EXISTS notice_members(group_key TEXT NOT NULL, hash TEXT NOT NULL, at INTEGER NOT NULL,
  PRIMARY KEY(group_key, hash))`;
// clo group pair (decision of 2026-12-17): one code at a time. The CLI writes the code's hash; the bot, on a real @ with
// `/clo pair <code>` from a group not on the list, writes that group and member there for the CLI, which adds them to
// config.json and deletes the row. The raw IDs stay only that long; the backup, an export and an import drop the row.
// Created at open, so the schema stays at 2 and an older build opens the file and ignores the table.
const PAIRING_SCHEMA = `CREATE TABLE IF NOT EXISTS pairing(slot INTEGER PRIMARY KEY CHECK(slot=1), label TEXT NOT NULL,
  salt TEXT NOT NULL, code_hash TEXT NOT NULL, until INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0,
  group_id TEXT, member_id TEXT, claimed_at INTEGER)`;
export const pairingCodeHash = (salt, code) => createHash('sha256').update(`${salt}:${code}`).digest('hex');
// The table of a file opened by an older build, or a snapshot, may not exist.
export function dropPairingRows(db) {
  if (db.prepare("SELECT 1 AS y FROM sqlite_master WHERE type='table' AND name='pairing'").get()) db.exec('DELETE FROM pairing');
}
export function countPairingRows(db) {
  return db.prepare("SELECT 1 AS y FROM sqlite_master WHERE type='table' AND name='pairing'").get()
    ? db.prepare('SELECT COUNT(*) AS n FROM pairing').get().n : 0;
}

export const NOTICE_SENT_PREFIX = 'notice_sent:';
// The stamp of the text a /clo notice sent (notice.js noticeStampOf): 16 hex of a hash of the program's own fixed text.
const NOTICE_TEXT_STAMP = /^[0-9a-f]{16}$/;
// A notice record as the control row holds it -> {chat, search, images, models, at, text}, or null for anything else.
// images: whether it said that pictures are read (false for a record from before there was such a switch). models is
// {primary, decision} (the model ids the text named), or null for a record written before the notice named its models.
// text: the stamp of the text that was sent, or null for a record without a usable one (a build before stamps).
// Pure, so a reader that opens the file read-only (clo doctor, clo group notice-show) reads a record the same way.
export function parseNoticeRecord(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const v = JSON.parse(raw);
    if (!(v && typeof v === 'object' && typeof v.chat === 'string' && typeof v.search === 'string')) return null;
    const m = v.models;
    const models = m && typeof m === 'object' && typeof m.primary === 'string' && typeof m.decision === 'string' ? { primary: m.primary, decision: m.decision } : null;
    const text = typeof v.text === 'string' && NOTICE_TEXT_STAMP.test(v.text) ? v.text : null;
    return { chat: v.chat, search: v.search, images: v.images === true, models, at: Number(v.at), text };
  } catch {
    return null;
  }
}
const NOTICE_SALT = 'notice_salt';

// Changing the journal mode can report a lock at once, without waiting for busy_timeout (observed
// when two processes create the file together), so it gets its own bounded wait.
function enableWal(db) {
  const deadline = Date.now() + WAL_WAIT_MS;
  for (;;) {
    try {
      db.exec('PRAGMA journal_mode=WAL');
      return;
    } catch (err) {
      if (!/locked|busy/i.test(err.message) || Date.now() > deadline) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}

// The v1 copy kept for going back to a build that reads only v1. It is first written to <backup>.<pid>.tmp.
export const backupFileOf = (dbFile) => `${dbFile}.v1.bak`;
const MIGRATE_TRIES = 5;
const sqlString = (v) => `'${String(v).replaceAll("'", "''")}'`;

function createFresh(db, version) {
  db.exec('BEGIN IMMEDIATE');
  try {
    // Another process may have created it while this one waited for the lock.
    if (version() === 0) {
      db.exec(SCHEMA);
      db.prepare('INSERT INTO meta(key, value) VALUES (?, ?)').run('hmac_salt', randomBytes(32).toString('hex'));
      db.prepare('INSERT INTO meta(key, value) VALUES (?, ?)').run('schema', String(SCHEMA_VERSION));
      db.exec(`PRAGMA user_version=${SCHEMA_VERSION}`);
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

// The backup outlives `clo mode live` and `clo targets clear`, which empty `discovery` in clo.db only, so the copy
// never holds the raw IDs: a capture lasts minutes, and a build going back to v1 can capture again. secure_delete and
// VACUUM leave no page of the deleted rows in the file. It is rewritten in rollback-journal mode, so closing it leaves
// no -wal or -shm beside it.
function scrubBackup(file) {
  const b = new DatabaseSync(file);
  try {
    b.exec('PRAGMA journal_mode=DELETE');
    b.exec('PRAGMA secure_delete=ON');
    b.exec('DELETE FROM discovery');
    b.prepare('DELETE FROM control WHERE key=?').run('discovery_until');
    dropPairingRows(b);
    b.exec('VACUUM');
  } finally {
    b.close();
  }
}

// Schema 1 to 2: reservations.provider, the provider kind of a row (NULL is the implicit OpenRouter entry).
// The db runs in WAL mode, so committed rows can sit in -wal and a copy of the main file alone would miss them.
// VACUUM INTO writes a consistent snapshot with them, but not inside a transaction, so the step takes the snapshot
// first and then, under the write lock, checks that no other connection committed since (data_version). The
// backup is put in place under that lock, so a db at v2 always has the copy of the v1 it came from.
function migrateV1(db, dbFile, version, at, onSnapshot) {
  const bak = backupFileOf(dbFile);
  const tmp = `${bak}.${process.pid}.tmp`;
  const dataVersion = () => db.prepare('PRAGMA data_version').get().data_version;
  for (let attempt = 0; attempt < MIGRATE_TRIES; attempt += 1) {
    const dv = dataVersion();
    rmSync(tmp, { force: true });
    db.exec(`VACUUM INTO ${sqlString(tmp)}`);
    try {
      // SQLite makes a new file 0644 less the umask. The copy holds the ledger's salt, so it is narrowed first.
      if (PRIVATE_MODES) tryNarrowMode(tmp);
      scrubBackup(tmp);
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
    onSnapshot?.(attempt);
    db.exec('BEGIN IMMEDIATE');
    try {
      if (version() !== 1) {
        // Another process migrated, and made the backup, while this one took its snapshot.
        db.exec('ROLLBACK');
        rmSync(tmp, { force: true });
        return;
      }
      if (dataVersion() !== dv) {
        db.exec('ROLLBACK');
        rmSync(tmp, { force: true });
        continue;
      }
      renameSync(tmp, bak);
      db.exec('ALTER TABLE reservations ADD COLUMN provider TEXT');
      db.prepare("UPDATE meta SET value=? WHERE key='schema'").run('2');
      db.prepare('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run('migrated_v2_at', String(at));
      db.exec('PRAGMA user_version=2');
      db.exec('COMMIT');
      return;
    } catch (err) {
      if (db.isTransaction) db.exec('ROLLBACK');
      rmSync(tmp, { force: true });
      throw err;
    }
  }
  throw new Error(`clo.db migration to schema 2 kept meeting other writers (${MIGRATE_TRIES} tries); it stays at schema 1`);
}

// Off Windows: the ledger holds raw IDs, so the file is made 0600 before SQLite opens it (SQLite gives the -wal and
// -shm files the main file's mode), and a file an earlier build left wider is narrowed, with its -wal and -shm.
// A file this user cannot chmod is left as it is: doctor's secret_modes reports it.
function narrowDbFiles(dbFile) {
  for (const f of [dbFile, `${dbFile}-wal`, `${dbFile}-shm`, `${dbFile}-journal`, backupFileOf(dbFile)]) tryNarrowMode(f);
}

function openDb(dbFile, { now = Date.now, onMigrationSnapshot } = {}) {
  if (PRIVATE_MODES) {
    mkdirPrivate(dirname(dbFile));
    if (!existsSync(dbFile)) {
      try {
        closeSync(openSync(dbFile, 'wx', PRIVATE_FILE_MODE));
      } catch (e) {
        // Another opener made it first. Its mode is narrowed below either way.
        if (e.code !== 'EEXIST') throw e;
      }
    }
    narrowDbFiles(dbFile);
  } else {
    mkdirSync(dirname(dbFile), { recursive: true });
  }
  const db = new DatabaseSync(dbFile);
  try {
    db.exec('PRAGMA busy_timeout=5000');
    enableWal(db);
    db.exec('PRAGMA synchronous=FULL');
    db.exec('PRAGMA foreign_keys=ON');
    const version = () => db.prepare('PRAGMA user_version').get().user_version;
    for (;;) {
      const found = version();
      if (found > SCHEMA_VERSION) throw new Error(`clo.db schema ${found} is newer than this build (${SCHEMA_VERSION})`);
      if (found === SCHEMA_VERSION) {
        if (PRIVATE_MODES) narrowDbFiles(dbFile);
        return db;
      }
      if (found === 0) createFresh(db, version);
      else if (found === 1) migrateV1(db, dbFile, version, now(), onMigrationSnapshot);
      else throw new Error(`clo.db schema ${found} has no migration in this build`);
    }
  } catch (err) {
    db.close();
    throw err;
  }
}

export function openStore(dbFile, { runGen = randomUUID(), now = Date.now, onMigrationSnapshot } = {}) {
  const db = openDb(dbFile, { now, onMigrationSnapshot });
  try {
    db.exec(NOTICE_SCHEMA);
    db.exec(PAIRING_SCHEMA);
  } catch (err) {
    db.close();
    throw err;
  }
  const statements = new Map();
  const q = (sql) => {
    let s = statements.get(sql);
    if (!s) {
      s = db.prepare(sql);
      statements.set(sql, s);
    }
    return s;
  };
  const salt = q("SELECT value FROM meta WHERE key='hmac_salt'").get().value;
  let depth = 0;
  let closed = false;

  function tx(fn) {
    const nested = depth > 0;
    const sp = `clo_sp_${depth}`;
    db.exec(nested ? `SAVEPOINT ${sp}` : 'BEGIN IMMEDIATE');
    depth += 1;
    try {
      const out = fn();
      if (out && typeof out.then === 'function') throw new TypeError('store.tx: fn must be synchronous');
      db.exec(nested ? `RELEASE ${sp}` : 'COMMIT');
      return out;
    } catch (err) {
      db.exec(nested ? `ROLLBACK TO ${sp}; RELEASE ${sp}` : 'ROLLBACK');
      throw err;
    } finally {
      depth -= 1;
    }
  }

  const checkToken = (v, what) => {
    if (v !== undefined && v !== null && !(typeof v === 'string' && TOKEN.test(v))) throw new TypeError(`store: bad ${what}`);
  };

  function getControl(key) {
    return q('SELECT value FROM control WHERE key=?').get(key)?.value ?? null;
  }
  function controlUpdatedAt(key) {
    return q('SELECT updated_at FROM control WHERE key=?').get(key)?.updated_at ?? null;
  }
  function setControl(key, value, by = 'system') {
    q(`INSERT INTO control(key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by`)
      .run(key, String(value), now(), String(by));
  }
  function delControl(key) {
    q('DELETE FROM control WHERE key=?').run(key);
  }

  function noticeSalt(create) {
    const found = q('SELECT value FROM meta WHERE key=?').get(NOTICE_SALT)?.value ?? null;
    if (found || !create) return found;
    const made = randomBytes(32).toString('hex');
    q('INSERT INTO meta(key, value) VALUES (?, ?)').run(NOTICE_SALT, made);
    return made;
  }
  const noticeHash = (salt, groupId, memberId) => {
    if (typeof groupId !== 'string' || !groupId || typeof memberId !== 'string' || !memberId) throw new TypeError('store: notice member needs ids');
    return createHmac('sha256', salt).update(`${groupId}\n${memberId}`, 'utf8').digest('hex');
  };

  function addAlert(kind, detail = {}) {
    checkToken(kind, 'alert kind');
    const at = now();
    return tx(() => {
      const recent = q('SELECT COUNT(*) AS n, MAX(id) AS last FROM alerts WHERE kind=? AND at>?').get(kind, at - HOUR);
      if (recent.n >= ALERTS_PER_HOUR) {
        q('UPDATE alerts SET suppressed=suppressed+1 WHERE id=?').run(recent.last);
        return null;
      }
      const { kept } = sanitizeData(detail);
      return Number(q('INSERT INTO alerts(at, kind, detail) VALUES (?, ?, ?)').run(at, kind, JSON.stringify(kept)).lastInsertRowid);
    });
  }

  function peekInterject({ groupKey, limits, now: at = now() }) {
    const day = shanghaiDay(at);
    const consumed = q(`SELECT MAX(at) AS last, SUM(at>?) AS hour, SUM(local_day=?) AS day
                        FROM interject_log WHERE group_key=? AND status='consumed'`).get(at - HOUR, day, groupKey);
    if (consumed.last !== null && limits.cooldownMs > 0 && at - consumed.last < limits.cooldownMs) return { ok: false, reason: 'cooldown' };
    if ((consumed.hour ?? 0) >= limits.perHour) return { ok: false, reason: 'hour' };
    if ((consumed.day ?? 0) >= limits.perDay) return { ok: false, reason: 'day' };
    const live = q("SELECT COUNT(*) AS n FROM interject_log WHERE group_key=? AND status='claimed' AND at>?").get(groupKey, at - limits.leaseMs);
    if (live.n > 0) return { ok: false, reason: 'inflight' };
    return { ok: true };
  }

  function claimInterject({ groupKey, eventKey, limits, now: at = now() }) {
    return tx(() => {
      q("UPDATE interject_log SET status='released' WHERE group_key=? AND status='claimed' AND at<=?").run(groupKey, at - limits.leaseMs);
      const peek = peekInterject({ groupKey, limits, now: at });
      if (!peek.ok) return peek;
      const id = randomUUID();
      q("INSERT INTO interject_log(id, group_key, event_key, status, local_day, at) VALUES (?, ?, ?, 'claimed', ?, ?)")
        .run(id, groupKey, eventKey, shanghaiDay(at), at);
      return { ok: true, id };
    });
  }

  function peekCounter(key) {
    const row = q('SELECT value, expires_at FROM counters WHERE key=?').get(key);
    return row && row.expires_at > now() ? row.value : 0;
  }

  function bumpCounter(key, expiresAt, max) {
    return tx(() => {
      const value = peekCounter(key);
      if (max !== undefined && max !== null && value >= max) return { ok: false, value };
      q(`INSERT INTO counters(key, value, expires_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at`).run(key, value + 1, expiresAt);
      return { ok: true, value: value + 1 };
    });
  }

  function insertSendParts({ eventKey, groupKey, kind, parts, rate, now: at = now() }) {
    if (!Array.isArray(parts) || parts.length === 0) return { ok: false, reason: 'no_parts' };
    return tx(() => {
      if (rate) {
        const live = "state<>'aborted'";
        const minute = q(`SELECT COUNT(*) AS n FROM sends WHERE created_at>? AND ${live}`).get(at - 60000).n;
        if (minute + parts.length > rate.accountPerMin) return { ok: false, reason: 'account_minute' };
        const hour = q(`SELECT COUNT(*) AS n FROM sends WHERE created_at>? AND ${live}`).get(at - HOUR).n;
        if (hour + parts.length > rate.accountPerHour) return { ok: false, reason: 'account_hour' };
        const group = q(`SELECT COUNT(*) AS n FROM sends WHERE group_key=? AND created_at>? AND ${live}`).get(groupKey, at - 60000).n;
        if (group + parts.length > rate.groupPerMin) return { ok: false, reason: 'group_minute' };
      }
      let seq = q('SELECT COALESCE(MAX(msg_seq), 0) AS m FROM sends WHERE event_key=?').get(eventKey).m;
      const rows = parts.map((p, part) => {
        seq += 1;
        const sendId = `${eventKey}:${seq}`;
        q(`INSERT INTO sends(send_id, event_key, group_key, kind, msg_seq, part, text_sha, state, run_gen, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`)
          .run(sendId, eventKey, groupKey, kind, seq, part, p.textSha, runGen, at, at);
        return { sendId, msgSeq: seq, part };
      });
      return { ok: true, rows };
    });
  }

  // How long until `need` more parts would fit every send limit. Infinity if they never could.
  function sendWaitMs({ groupKey, need, rate, now: at = now() }) {
    const live = "state<>'aborted'";
    const windows = [
      { limit: rate.accountPerMin, span: 60000, rows: q(`SELECT created_at AS t FROM sends WHERE created_at>? AND ${live} ORDER BY created_at`).all(at - 60000) },
      { limit: rate.accountPerHour, span: HOUR, rows: q(`SELECT created_at AS t FROM sends WHERE created_at>? AND ${live} ORDER BY created_at`).all(at - HOUR) },
      { limit: rate.groupPerMin, span: 60000, rows: q(`SELECT created_at AS t FROM sends WHERE group_key=? AND created_at>? AND ${live} ORDER BY created_at`).all(groupKey, at - 60000) },
    ];
    let wait = 0;
    for (const { limit, span, rows } of windows) {
      if (need > limit) return Infinity;
      const over = rows.length + need - limit;
      if (over > 0) wait = Math.max(wait, rows[over - 1].t + span - at);
    }
    return wait;
  }

  function markHolds(eventKey, fromCategory, status, counts, label) {
    const cond = fromCategory ? ' AND category=?' : '';
    const args = fromCategory ? [status, eventKey, fromCategory] : [status, eventKey];
    const r = q(`UPDATE reservations SET status=? WHERE event_key=? AND status='held'${cond}`).run(...args);
    counts[label] += Number(r.changes);
    return Number(r.changes);
  }

  function setPaidPaused(reason) {
    const old = getControl('paid_paused');
    if (old !== null && pauseRank(old) > pauseRank(reason)) return false;
    setControl('paid_paused', reason, 'recovery');
    addAlert('paid_paused', { reason });
    return true;
  }

  // Section 4.4. Runs on rows left by an earlier generation only.
  // firstCrashGoesOn: where nothing but the owner could ever lift the crash pause (a provider whose Key cannot be read),
  // the first start in a Shanghai day that finds a reply cut off with its money unknown pauses nothing (owner's
  // decision, 2026-12-25): its rows stay unsettled and counted at their hold, and an alert says that she goes on. The
  // second such start of the day pauses, as every one does without the option. The count is written with the rows.
  function recoverOnStart(at = now(), { firstCrashGoesOn = false } = {}) {
    return tx(() => {
      const counts = {
        restart_dropped: 0, crash_unknown: 0, completed: 0, holds_unsettled: 0, holds_released: 0,
        claims_released: 0, sends_uncertain: 0, sends_aborted: 0, paid_paused: 0, paid_went_on: 0,
      };
      const uncertainEvents = new Set();
      for (const s of q("SELECT send_id, event_key, state FROM sends WHERE state IN ('pending','sending') AND run_gen<>?").all(runGen)) {
        const next = s.state === 'sending' ? 'uncertain' : 'aborted';
        q('UPDATE sends SET state=?, updated_at=? WHERE send_id=?').run(next, at, s.send_id);
        counts[next === 'uncertain' ? 'sends_uncertain' : 'sends_aborted'] += 1;
        if (next === 'uncertain') uncertainEvents.add(s.event_key);
      }
      const end = (key, state) => {
        q("UPDATE events SET state=?, reason='restart', updated_at=? WHERE event_key=?").run(state, at, key);
        counts[state] += 1;
      };
      const releaseClaim = (key) => {
        counts.claims_released += Number(q("UPDATE interject_log SET status='released' WHERE event_key=? AND status='claimed'").run(key).changes);
      };
      const open = q(`SELECT event_key, state FROM events WHERE state IN (${placeholders(NON_TERMINAL_STATES.length)}) AND run_gen<>?`)
        .all(...NON_TERMINAL_STATES, runGen);
      let replyUnsettled = 0;
      for (const ev of open) {
        const key = ev.event_key;
        if (ev.state === 'received' || ev.state === 'queued') {
          end(key, 'restart_dropped');
        } else if (ev.state === 'deciding') {
          markHolds(key, null, 'unsettled', counts, 'holds_unsettled');
          releaseClaim(key);
          end(key, 'restart_dropped');
        } else if (ev.state === 'approved') {
          // The reply model never ran, so its hold is released. Anything else held stays conservative.
          markHolds(key, 'reply', 'released', counts, 'holds_released');
          markHolds(key, null, 'unsettled', counts, 'holds_unsettled');
          releaseClaim(key);
          end(key, 'restart_dropped');
        } else if (ev.state === 'dispatching') {
          replyUnsettled += markHolds(key, null, 'unsettled', counts, 'holds_unsettled');
          end(key, 'crash_unknown');
          addAlert('crash_unknown', { eventKey: key, state: ev.state });
        } else {
          replyUnsettled += markHolds(key, null, 'unsettled', counts, 'holds_unsettled');
          const parts = q('SELECT state FROM sends WHERE event_key=?').all(key);
          if (parts.length > 0 && parts.every((p) => p.state === 'sent')) {
            end(key, 'completed');
          } else {
            end(key, 'crash_unknown');
            if (uncertainEvents.has(key)) addAlert('crash_send_uncertain', { eventKey: key, state: ev.state });
          }
        }
      }
      // An old hold with no open event (for example a crash inside finish) is unknown money, never free.
      counts.holds_unsettled += Number(q("UPDATE reservations SET status='unsettled' WHERE status='held' AND run_gen<>?").run(runGen).changes);
      if (replyUnsettled > 0) {
        const nth = firstCrashGoesOn ? bumpCounter(`${CRASH_DAY}${shanghaiDay(at)}`, at + 2 * DAY).value : null;
        if (nth === 1) {
          addAlert('crash_went_on', { count: replyUnsettled });
          counts.paid_went_on = 1;
        } else if (setPaidPaused('crash_unsettled')) {
          counts.paid_paused = 1;
        }
      }
      setControl('connected', 'false', 'recovery');
      return counts;
    });
  }

  // The cap pause of the search provider the console turned on (search_enabled), or null. Only a provider whose cap
  // is the owner's attestation has one; it sits in a control of its own, beside search_paused.
  function searchCapPause() {
    const provider = getControl(SEARCH_ENABLED_CONTROL);
    return searchCapsOf(provider)?.hardCap === 'attested' ? getControl(searchCapPauseKey(provider)) : null;
  }

  // What stops search now, as status and the pause state show it: the search_paused value, else that cap pause's name.
  function searchBlock() {
    return getControl(SEARCH_PAUSE_KEY) ?? (searchCapPause() !== null ? SEARCH_CAP_PAUSE : null);
  }

  function spendByTier(localDay) {
    const out = { interject: 0, named: 0, addressed: 0, search: 0, none: 0 };
    for (const r of q(`SELECT tier, COALESCE(SUM(CASE status WHEN 'settled' THEN actual_micros WHEN 'released' THEN 0 ELSE held_micros END), 0) AS m
                       FROM reservations WHERE local_day=? GROUP BY tier`).all(localDay)) {
      out[r.tier] = r.m;
    }
    return out;
  }

  // The v1 copy lives for retention.eventDays after the migration; a scratch copy a killed migration left, one hour.
  function sweepBackups(at, retention) {
    const out = { backup: 0, backupTmp: 0 };
    const migratedAt = Number(store.getMeta('migrated_v2_at'));
    const bak = backupFileOf(dbFile);
    if (Number.isFinite(migratedAt) && migratedAt > 0 && at - migratedAt > retention.eventDays * DAY) {
      try {
        statSync(bak);
        rmSync(bak, { force: true });
        out.backup = 1;
      } catch {
        // Already gone.
      }
    }
    const prefix = `${basename(bak)}.`;
    let names = [];
    try {
      names = readdirSync(dirname(bak));
    } catch {
      return out;
    }
    for (const name of names) {
      if (!name.startsWith(prefix) || !name.endsWith('.tmp')) continue;
      const file = join(dirname(bak), name);
      try {
        if (at - statSync(file).mtimeMs > HOUR) {
          rmSync(file, { force: true });
          out.backupTmp += 1;
        }
      } catch {
        // Gone, or held by a migration that is running now.
      }
    }
    return out;
  }

  const store = {
    db,
    q,
    runGen,
    now,
    close() {
      if (closed) return;
      closed = true;
      statements.clear();
      db.close();
    },
    tx,
    key: (rawId) => hmacKey(salt, rawId),
    getMeta: (key) => q('SELECT value FROM meta WHERE key=?').get(key)?.value ?? null,
    setMeta(key, value) {
      q('INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
    },

    claimEvent({ eventKey, groupKey, msgTs = null, receivedAt }) {
      const at = receivedAt ?? now();
      const r = q(`INSERT OR IGNORE INTO events(event_key, group_key, state, run_gen, msg_ts, received_at, updated_at)
                   VALUES (?, ?, 'received', ?, ?, ?, ?)`).run(eventKey, groupKey, runGen, msgTs, at, at);
      if (Number(r.changes) === 1) return { fresh: true };
      return { fresh: false, state: q('SELECT state FROM events WHERE event_key=?').get(eventKey)?.state ?? null };
    },
    getEvent(eventKey) {
      return q('SELECT * FROM events WHERE event_key=?').get(eventKey) ?? null;
    },
    setClass(eventKey, cls) {
      checkToken(cls, 'class');
      q('UPDATE events SET cls=?, updated_at=? WHERE event_key=?').run(cls, now(), eventKey);
    },
    // One group's events of these classes, received since then, that have not ended. Reads only. No new index: events_state
    // and events_received both narrow it to few rows.
    openEventKeys(groupKey, classes, since) {
      return q(`SELECT event_key FROM events WHERE state IN (${placeholders(NON_TERMINAL_STATES.length)}) AND group_key=? AND cls IN (${placeholders(classes.length)}) AND received_at>=?`)
        .all(...NON_TERMINAL_STATES, groupKey, ...classes, since)
        .map((r) => r.event_key);
    },
    // The same for events already merged into one that has not ended. Reads only. merged_into has no index, so this starts
    // from the merged rows received since then and finds each target by its primary key.
    mergedIntoOpen(groupKey, classes, since) {
      return q(`SELECT m.event_key, m.merged_into FROM events m JOIN events t ON t.event_key=m.merged_into WHERE m.state='merged' AND m.group_key=? AND m.cls IN (${placeholders(classes.length)}) AND m.received_at>=? AND t.state IN (${placeholders(NON_TERMINAL_STATES.length)}) AND t.received_at>=?`)
        .all(groupKey, ...classes, since, ...NON_TERMINAL_STATES, since)
        .map((r) => ({ eventKey: r.event_key, mergedInto: r.merged_into }));
    },
    transition(eventKey, fromStates, toState, { reason = null, mergedInto = null } = {}) {
      const from = Array.isArray(fromStates) ? fromStates : [fromStates];
      if (!ALL_STATES.has(toState)) throw new TypeError(`store.transition: unknown state ${toState}`);
      for (const s of from) {
        if (!ALL_STATES.has(s)) throw new TypeError(`store.transition: unknown state ${s}`);
        if (TERMINAL.has(s)) throw new TypeError(`store.transition: ${s} is terminal`);
      }
      checkToken(reason, 'reason');
      const r = q(`UPDATE events SET state=?, reason=?, merged_into=?, updated_at=? WHERE event_key=? AND state IN (${placeholders(from.length)})`)
        .run(toState, reason, mergedInto, now(), eventKey, ...from);
      return Number(r.changes) === 1;
    },
    recoverOnStart,

    getControl,
    controlUpdatedAt,
    setControl,
    delControl,
    pauseState(groupKey) {
      return {
        global: getControl('global_paused') !== null,
        group: groupKey ? getControl(`group_paused:${groupKey}`) !== null : false,
        interject: getControl('interject_paused') !== null,
        paid: getControl('paid_paused'),
        terminal: getControl('terminal_close'),
        // Search's own pause (docs/search-contract.md section 7): it stops search, never chat.
        search: searchBlock(),
      };
    },

    peekInterject,
    claimInterject,
    consumeInterject(id, at = now()) {
      const r = q("UPDATE interject_log SET status='consumed', at=?, local_day=? WHERE id=? AND status='claimed'").run(at, shanghaiDay(at), id);
      return Number(r.changes) === 1;
    },
    releaseInterject(id) {
      return Number(q("UPDATE interject_log SET status='released' WHERE id=? AND status='claimed'").run(id).changes) === 1;
    },
    bumpCounter,
    peekCounter,

    insertSendParts,
    sendWaitMs,
    markSend(sendId, state, { qqCode = null, httpStatus = null, refKey = null } = {}) {
      return tx(() => {
        const row = q('SELECT state FROM sends WHERE send_id=?').get(sendId);
        if (!row || !SEND_MOVES[row.state]?.has(state)) return false;
        q(`UPDATE sends SET state=?, qq_code=COALESCE(?, qq_code), http_status=COALESCE(?, http_status),
           ref_key=COALESCE(?, ref_key), updated_at=? WHERE send_id=?`).run(state, qqCode, httpStatus, refKey, now(), sendId);
        return true;
      });
    },
    getSend(sendId) {
      return q('SELECT * FROM sends WHERE send_id=?').get(sendId) ?? null;
    },
    sendsForEvent(eventKey) {
      return q('SELECT * FROM sends WHERE event_key=? ORDER BY msg_seq').all(eventKey);
    },
    addBotRef(refKey, groupKey, eventKey) {
      q('INSERT OR IGNORE INTO bot_refs(ref_key, group_key, event_key, created_at) VALUES (?, ?, ?, ?)').run(refKey, groupKey, eventKey, now());
    },
    // The event one of her messages answered, by the hash of that message's QQ index, or null.
    botRefEvent(refKey, groupKey) {
      return q('SELECT event_key AS e FROM bot_refs WHERE ref_key=? AND group_key=?').get(refKey, groupKey)?.e ?? null;
    },
    hasBotRef(refKey, groupKey) {
      return q('SELECT 1 AS y FROM bot_refs WHERE ref_key=? AND group_key=?').get(refKey, groupKey) !== undefined;
    },

    addAlert,
    listAlerts({ sinceMs = 0, unackedOnly = false } = {}) {
      const rows = q(`SELECT id, at, kind, detail, suppressed, acked_at FROM alerts WHERE at>=?${unackedOnly ? ' AND acked_at IS NULL' : ''} ORDER BY id`).all(sinceMs);
      return rows.map((a) => ({ id: a.id, at: a.at, kind: a.kind, detail: JSON.parse(a.detail), suppressed: a.suppressed, ackedAt: a.acked_at }));
    },
    ackAlerts(ids) {
      tx(() => {
        for (const id of ids) q('UPDATE alerts SET acked_at=? WHERE id=? AND acked_at IS NULL').run(now(), id);
      });
    },

    spendByTier,
    statusSnapshot(at = now()) {
      const day = shanghaiDay(at);
      const events = {};
      for (const r of q('SELECT state, COUNT(*) AS n FROM events WHERE received_at>=? GROUP BY state').all(shanghaiDayStart(at))) events[r.state] = r.n;
      const number = (key) => {
        const v = getControl(key);
        return v === null ? null : Number(v);
      };
      const unsettled = q("SELECT COUNT(*) AS n, COALESCE(SUM(held_micros), 0) AS m FROM reservations WHERE status='unsettled'").get();
      return {
        paused: {
          global: getControl('global_paused') !== null,
          interject: getControl('interject_paused') !== null,
          groups: q("SELECT key FROM control WHERE key LIKE 'group_paused:%'").all().map((r) => r.key.slice('group_paused:'.length)),
        },
        paidPaused: getControl('paid_paused'),
        // The hard-cap pause of each kind that has one: {kind: code}. Which kind is active is the caller's to know.
        hardCapPaused: Object.fromEntries(q("SELECT key, value FROM control WHERE key LIKE 'hard_cap_paused:%' ORDER BY key").all()
          .map((r) => [r.key.slice('hard_cap_paused:'.length), r.value])),
        decisionPausedAt: controlUpdatedAt('decision_paused'),
        terminalClose: getControl('terminal_close'),
        connected: getControl('connected') === 'true',
        lastReadyAt: number('last_ready_at'),
        lastEventAt: number('last_event_at'),
        heartbeatAt: number('heartbeat_at'),
        spendToday: spendByTier(day),
        unsettled: unsettled.n,
        unsettledMicros: unsettled.m,
        eventsToday: events,
        sendsUncertain: q("SELECT COUNT(*) AS n FROM sends WHERE state='uncertain'").get().n,
        alerts: store.listAlerts({ unackedOnly: true }),
        botRefsSeen: q('SELECT COUNT(*) AS n FROM bot_refs').get().n,
        // A dedupe answer (qq_code set) is marked sent with no response body, so it says nothing about ref_idx.
        // The private line's answer is never read for a ref_idx, so its rows say nothing about one either.
        sendsNoRef: q("SELECT COUNT(*) AS n FROM sends WHERE state='sent' AND ref_key IS NULL AND qq_code IS NULL AND kind<>?").get(DIRECT_KIND).n,
        // The fixed line for private messages: how many went out in the last 60 minutes.
        directLinesLastHour: q("SELECT COUNT(*) AS n FROM sends WHERE kind=? AND state='sent' AND created_at>?").get(DIRECT_KIND, at - HOUR).n,
        skipClassToday: peekCounter(`skip_class:${day}`),
        searchPaused: searchBlock(),
        // The code of that cap pause (search_hard_cap or search_rules), for status to say which.
        searchCapPaused: searchCapPause(),
        searchCountToday: peekCounter(searchDayCounter(day)),
      };
    },

    // The notice a /clo notice sent to a group: {chat, search, images, models, at, text} (parseNoticeRecord), or null.
    noticeOf(groupKey) {
      return parseNoticeRecord(getControl(`${NOTICE_SENT_PREFIX}${groupKey}`));
    },
    // text: the stamp of the text that was sent. Kept only when it is a stamp; anything else (none, a bad value) is
    // left out and the record is written without it, so the group is told all the same and its text reads "unknown".
    markNotice(groupKey, { chat, search, images = false, models = null, text = null }) {
      checkToken(chat, 'notice chat');
      checkToken(search, 'notice search');
      const rec = { chat, search, ...(images === true ? { images: true } : {}), at: now() };
      if (models !== null) {
        if (typeof models !== 'object' || typeof models.primary !== 'string' || typeof models.decision !== 'string') throw new TypeError('store: bad notice models');
        checkToken(models.primary, 'notice model');
        checkToken(models.decision, 'notice model');
        rec.models = { primary: models.primary, decision: models.decision };
      }
      if (typeof text === 'string' && NOTICE_TEXT_STAMP.test(text)) rec.text = text;
      setControl(`${NOTICE_SENT_PREFIX}${groupKey}`, JSON.stringify(rec), 'gate');
    },
    // One group's notice and member rows, or with null every group's, and a new salt, so no old hash can match again.
    clearNotices(groupKey = null) {
      return tx(() => {
        if (groupKey === null) {
          const a = q('DELETE FROM control WHERE key LIKE ?').run(`${NOTICE_SENT_PREFIX}%`).changes;
          const b = q('DELETE FROM notice_members').run().changes;
          q('DELETE FROM meta WHERE key=?').run(NOTICE_SALT);
          return { notices: Number(a), members: Number(b) };
        }
        const a = q('DELETE FROM control WHERE key=?').run(`${NOTICE_SENT_PREFIX}${groupKey}`).changes;
        const b = q('DELETE FROM notice_members WHERE group_key=?').run(groupKey).changes;
        return { notices: Number(a), members: Number(b) };
      });
    },
    memberNoticed(groupKey, groupId, memberId) {
      const salt = noticeSalt(false);
      if (!salt) return false;
      return q('SELECT 1 AS y FROM notice_members WHERE group_key=? AND hash=?').get(groupKey, noticeHash(salt, groupId, memberId)) !== undefined;
    },
    markMemberNoticed(groupKey, groupId, memberId) {
      tx(() => {
        const salt = noticeSalt(true);
        q('INSERT INTO notice_members(group_key, hash, at) VALUES (?, ?, ?) ON CONFLICT(group_key, hash) DO UPDATE SET at=excluded.at')
          .run(groupKey, noticeHash(salt, groupId, memberId), now());
      });
    },

    armDiscovery(untilMs) {
      setControl('discovery_until', Math.min(untilMs, now() + DISCOVERY_MAX_MS), 'cli');
    },
    recordDiscovery({ groupId, memberId = null, now: at = now() }) {
      const until = getControl('discovery_until');
      if (until === null || Number(until) <= at) return false;
      const member = memberId ?? '';
      return tx(() => {
        const known = q('SELECT 1 AS y FROM discovery WHERE group_id=? AND member_id=?').get(groupId, member);
        if (!known && q('SELECT COUNT(*) AS n FROM discovery').get().n >= DISCOVERY_MAX_ROWS) return false;
        q(`INSERT INTO discovery(group_id, member_id, first_seen, last_seen, count) VALUES (?, ?, ?, ?, 1)
           ON CONFLICT(group_id, member_id) DO UPDATE SET last_seen=excluded.last_seen, count=count+1`).run(groupId, member, at, at);
        return true;
      });
    },
    listDiscovery() {
      return q('SELECT group_id, member_id, first_seen, last_seen, count FROM discovery ORDER BY first_seen').all()
        .map((r) => ({ groupId: r.group_id, memberId: r.member_id || null, firstSeen: r.first_seen, lastSeen: r.last_seen, count: r.count }));
    },
    clearDiscovery() {
      tx(() => {
        q('DELETE FROM discovery').run();
        delControl('discovery_until');
      });
    },

    // clo group pair. One code at a time: arming again replaces the last one, claimed or not.
    armPairing({ label, salt, codeHash, untilMs }) {
      tx(() => {
        q('DELETE FROM pairing').run();
        q('INSERT INTO pairing(slot, label, salt, code_hash, until, tries) VALUES (1, ?, ?, ?, ?, 0)')
          .run(String(label), String(salt), String(codeHash), Math.min(untilMs, now() + PAIRING_MAX_MS));
      });
    },
    // The bot's side. 'none' (no code waiting, or one already claimed), 'expired', 'wrong', 'spent' (the wrong try that
    // used up the code) or 'ok'. Only 'ok' writes the IDs. An expired or spent code is deleted.
    claimPairing({ code, groupId, memberId, at = now() }) {
      return tx(() => {
        const row = q('SELECT * FROM pairing WHERE slot=1').get();
        if (!row || row.claimed_at !== null) return 'none';
        if (row.until <= at) {
          q('DELETE FROM pairing').run();
          return 'expired';
        }
        const want = Buffer.from(row.code_hash, 'hex');
        const got = Buffer.from(pairingCodeHash(row.salt, String(code ?? '')), 'hex');
        if (want.length === got.length && timingSafeEqual(want, got)) {
          q('UPDATE pairing SET group_id=?, member_id=?, claimed_at=? WHERE slot=1').run(String(groupId), String(memberId), at);
          return 'ok';
        }
        if (row.tries + 1 >= PAIRING_MAX_TRIES) {
          q('DELETE FROM pairing').run();
          return 'spent';
        }
        q('UPDATE pairing SET tries=tries+1 WHERE slot=1').run();
        return 'wrong';
      });
    },
    readPairing() {
      const r = q('SELECT * FROM pairing WHERE slot=1').get();
      if (!r) return null;
      return { label: r.label, until: r.until, tries: r.tries, groupId: r.group_id ?? null, memberId: r.member_id ?? null, claimedAt: r.claimed_at ?? null };
    },
    clearPairing() {
      q('DELETE FROM pairing').run();
    },

    // groupIds: the groups on the list now. With it, notice records and member rows of any other group go.
    janitor(at, retention, { groupIds } = {}) {
      const removed = tx(() => {
        const removed = {};
        const count = (name, r) => { removed[name] = Number(r.changes); };
        const terminal = [...TERMINAL];
        count('events', q(`DELETE FROM events WHERE received_at<? AND state IN (${placeholders(terminal.length)})`)
          .run(at - retention.eventDays * DAY, ...terminal));
        count('sends', q("DELETE FROM sends WHERE created_at<? AND state NOT IN ('pending','sending')").run(at - retention.sendDays * DAY));
        count('botRefs', q('DELETE FROM bot_refs WHERE created_at<?').run(at - retention.sendDays * DAY));
        count('reservations', q("DELETE FROM reservations WHERE created_at<? AND status IN ('settled','released')").run(at - retention.reservationDays * DAY));
        count('interject', q('DELETE FROM interject_log WHERE at<?').run(at - 2 * DAY));
        count('counters', q('DELETE FROM counters WHERE expires_at<=?').run(at));
        count('alerts', q('DELETE FROM alerts WHERE acked_at IS NOT NULL AND acked_at<?').run(at - retention.eventDays * DAY));
        // An alert nobody acknowledged goes after reservationDays (90 by default), so the table stays bounded.
        count('alertsUnacked', q('DELETE FROM alerts WHERE acked_at IS NULL AND at<?').run(at - retention.reservationDays * DAY));
        count('snapshots', q('DELETE FROM key_snapshots WHERE taken_at<?').run(at - SNAPSHOT_KEEP_MS));
        // A code whose clo group pair died (killed, not Ctrl+C) leaves its row, raw IDs too if it was claimed.
        count('pairing', q('DELETE FROM pairing WHERE until<?').run(at - PAIRING_MAX_MS));
        // A member whose row is gone sees the one line again, which is harmless.
        count('noticeMembers', q('DELETE FROM notice_members WHERE at<?').run(at - retention.reservationDays * DAY));
        if (Array.isArray(groupIds)) {
          const keep = new Set(groupIds.filter((id) => typeof id === 'string' && id).map((id) => hmacKey(salt, id)));
          let n = 0;
          for (const r of q('SELECT DISTINCT group_key FROM notice_members').all()) {
            if (!keep.has(r.group_key)) n += Number(q('DELETE FROM notice_members WHERE group_key=?').run(r.group_key).changes);
          }
          for (const r of q('SELECT key FROM control WHERE key LIKE ?').all(`${NOTICE_SENT_PREFIX}%`)) {
            if (!keep.has(r.key.slice(NOTICE_SENT_PREFIX.length))) n += Number(q('DELETE FROM control WHERE key=?').run(r.key).changes);
          }
          removed.noticeOffList = n;
        }
        return removed;
      });
      return Object.assign(removed, sweepBackups(at, retention));
    },
  };
  return store;
}
