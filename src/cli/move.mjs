// clo move: carries one directory's state to a fresh server release, and locks the directory it came from.
//   export --out <dir>   (dev or server layout) locks this directory, then writes a bundle: a sanitized clo.db, the
//                        config in dry-run on the own runtime, and the model-lock history. No .env, logs or host state.
//   import <dir>         (server layout, fresh release only) consumes the bundle and puts its state in place.
// "This directory" is one root in the plain layout (a dev checkout, a release unpacked by hand, a layout 1 server
// directory). In the xdg layout (docs/server-layout.md section 9a) it is the install: export reads the
// configuration and state directories and import writes there, never into a release directory. The bundle format is
// the same in both, so a bundle from a layout 1 directory imports into an xdg install. The xdg side is offline-tested
// only.
//   cancel <id> --confirm --bundle <dir> | --bundle-gone   lifts the lock again, for a move that did not happen.
//   show | verify <dir>
// One consumer per AppID holds throughout: the old directory is locked before anything is copied (all three copies of
// the lock, see core/moved.js), and a bundle is marked used before its state lands anywhere, and done once it has. Nothing here reads a value
// from .env or prints a raw ID.
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LEASE_STALE_MS } from '../clo-plugin/lib/channels/qq/lease.js';
import { LAYOUT_XDG, localRulesFileOf, providerOfConfig, runtimeOf, shownPath } from '../clo-plugin/lib/core/config.js';
import { LOCAL_RULES_FILE } from '../clo-plugin/lib/core/localRules.js';
import {
  MOVED_IN_CONTROL, MOVED_OUT_CONFIG_KEY, MOVED_OUT_CONTROL, MOVED_OUT_FILE, movedOutRecord, movedOutState, movedOutText, parseMovedOut, readMovedOutRow,
} from '../clo-plugin/lib/core/moved.js';
import { ensurePrivateDirs, mkdirPrivate, PRIVATE_MODES, tryNarrowMode, writeFilePrivate } from '../clo-plugin/lib/core/private-fs.js';
import { writeAtomic } from '../clo-plugin/lib/core/render.js';
import { countPairingRows, dropPairingRows, openStore, SCHEMA_VERSION } from '../clo-plugin/lib/core/store.js';
import { assertValid, CliError, MODEL_LOCK_KEYS, OPENCLAW_LEFTOVER_NOTE, openclawLeftovers, readConfig, readEffective, readVersionsLock, withStore, writeConfig } from './common.mjs';
import { CLOUD_DIR } from './doctor.mjs';
import { isServerLayout, SERVER_MARKER } from './layout.mjs';
import { inspectGateway, withStartLock } from './lifecycle.mjs';
import { stopHint, unitNamesRoot, unitState } from './service.mjs';

export const BUNDLE_FORMAT = 1;
export const BUNDLE_KIND = 'clo-move';
export const MANIFEST_FILE = 'move.json';
export const SUMS_FILE = 'SHA256SUMS';
export const BUNDLE_FILES = Object.freeze(['clo.db', 'config.json', 'models.json']);
// Written into the bundle directory by import (before any state lands) and by cancel --bundle. Neither is in the sums.
export const IMPORTED_MARK = 'move.imported.json';
export const VOIDED_MARK = 'move.voided.json';
// Beyond this, import asks for --stale-ok: the old directory may have been unlocked and run since.
export const STALE_MS = 24 * 3600000;
// The rows of one running process on one machine: its lease, heartbeat and connection, the Key fingerprints it started
// with, a stop request, a capture window and the move records of the directory itself. None may travel: a lease or a
// fresh heartbeat would read as a live consumer, and a Key fingerprint as the Key a process holds. Real names
// (connection.js: conn_down_since, conn_down_alerted; searchRegistry.js: search_key).
export const TRANSIENT_CONTROL_KEYS = Object.freeze([
  'bot_consumer', 'heartbeat_at', 'bot_stop_request', 'connected', 'last_ready_at', 'ready_username', 'last_event_at',
  'conn_down_since', 'conn_down_alerted', 'gateway_key', 'search_key', 'discovery_until', MOVED_OUT_CONTROL, MOVED_IN_CONTROL,
  // What the clo upgrade of layout 1 (v1.0.0-rc1, -rc2) kept in a directory's database: an unfinished adopt and
  // where the state came from. This build writes neither; a database exported from such a directory may hold them.
  'upgrade_pending', 'upgrade_chain',
]);
// The install's own keys of versions.lock.json's models section: defined in common.mjs, which doctor reads too.
export { MODEL_LOCK_KEYS };
const BUNDLE_ID = /^[0-9a-f]{16}$/;
const SHA = /^[0-9a-f]{64}$/;

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const fileSha = (file) => sha256(readFileSync(file));
const insideOrSame = (dir, p) => {
  const rel = relative(resolve(dir), resolve(p));
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
};

// ---- pure parts ----

// The bundle's config: the user's file with the two fields a move must set. dry-run, so neither end replies until the
// user turns live on again with every check; own, the only runtime (written out, as the server layout expects).
// A config that still names the removed runtime is not rewritten to own (owner's decision, 2026-12-14, item 6): the
// owner changes that line by hand first, so the file they edit is the file that moves.
// The lock field of config.json never travels: it belongs to the directory that exported.
export const MOVE_RUNTIME_REMOVED_MESSAGE = 'config.json 里还写着 "runtime": "openclaw"，这一版已经没有 OpenClaw 运行时，clo move export 不替你改它。把这一行改成 "runtime": "own"（或者整行删掉），运行 clo apply，再重新运行 clo move export';
export function rewriteBundleConfig(cfg) {
  if (cfg?.runtime === 'openclaw') throw new CliError(MOVE_RUNTIME_REMOVED_MESSAGE);
  const next = { ...structuredClone(cfg), mode: 'dry-run', runtime: 'own' };
  delete next[MOVED_OUT_CONFIG_KEY];
  return next;
}

// What import writes: every group's notice, D3 and the identity ack cleared. The notice draft names the computer it
// runs on and where data is kept; D3 is the deployer's word on protocol section 4.2 for one deployment, whose region may
// change with the host; the identity ack is given after seeing the READY username, which has not happened on this
// host. Everything else (Q0, the hard-cap and search-cap acks, the provider and search records) is kept.
export function importConfig(cfg) {
  const next = structuredClone(cfg);
  delete next[MOVED_OUT_CONFIG_KEY];
  for (const g of Object.values(next.qq?.groups ?? {})) {
    if (g && typeof g === 'object') g.noticeGiven = false;
  }
  next.acks = { ...next.acks, d3: '', identityConfirmedAppId: '' };
  // D3 is kept per recipient set (d3Records.js), but every record was given for the host left behind: they all go
  // (owner, 2026-12-15: "搬机器时 D3 记录照旧清除就行"). The list stays, empty: without it a text typed into acks.d3
  // later would read as one from before the records (d3Records.js d3Legacy) and count.
  next.acks.d3Records = [];
  delete next.acks.d3For;
  // The READY username the ack was given for (clo ack identity) goes with the ack.
  delete next.acks.identityConfirmedUsername;
  return next;
}

// The release's versions.lock.json with the install's own lock keys from the bundle. A key the bundle lacks is dropped,
// so a lock committed with the release never stands for this install's.
export function mergeModels(lockJson, models) {
  const out = structuredClone(lockJson ?? {});
  const merged = { ...out.models };
  for (const k of MODEL_LOCK_KEYS) {
    delete merged[k];
    if (models && Object.hasOwn(models, k)) merged[k] = structuredClone(models[k]);
  }
  out.models = merged;
  return out;
}

// sha256sum -c format, sorted by name.
export function manifestOf(files) {
  return `${Object.keys(files).sort().map((name) => `${files[name]}  ${name}`).join('\n')}\n`;
}

const bad = (message) => ({ ok: false, message });

// { ok: true, manifest } or { ok: false, message }. Every file is hashed: move.json against SHA256SUMS, the rest against
// both. Files beyond these (the markers) are not looked at here.
export function verifyBundle(dir) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(dir, MANIFEST_FILE), 'utf8'));
  } catch {
    return bad(`${dir} 不是 clo move export 做的迁移包。`);
  }
  if (!manifest || manifest.format !== BUNDLE_FORMAT || manifest.kind !== BUNDLE_KIND || !BUNDLE_ID.test(manifest.bundleId ?? '')
    || typeof manifest.exportedAt !== 'string' || !manifest.files || typeof manifest.files !== 'object') {
    return bad(`${dir} 不是 clo move export 做的迁移包。`);
  }
  const names = Object.keys(manifest.files).sort();
  if (names.join(',') !== [...BUNDLE_FILES].sort().join(',') || names.some((n) => !SHA.test(manifest.files[n]))) {
    return bad(`${dir} 不是 clo move export 做的迁移包。`);
  }
  const mismatch = (name) => bad(`包里的 ${name} 和 ${name === MANIFEST_FILE ? SUMS_FILE : MANIFEST_FILE} 记的校验值不一致，可能没传完整或被改过。从旧目录重新复制这个包（不用重新导出，同一个包可以再传一次）。`);
  let sums;
  try {
    sums = readFileSync(join(dir, SUMS_FILE), 'utf8');
  } catch {
    return bad(`包里缺 ${SUMS_FILE}，可能没传完整。从旧目录重新复制这个包（不用重新导出，同一个包可以再传一次）。`);
  }
  const listed = new Map();
  for (const line of sums.split('\n')) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
    if (m) listed.set(m[2], m[1]);
  }
  const want = { ...manifest.files };
  try {
    want[MANIFEST_FILE] = fileSha(join(dir, MANIFEST_FILE));
  } catch {
    return mismatch(MANIFEST_FILE);
  }
  for (const name of [MANIFEST_FILE, ...BUNDLE_FILES]) {
    if (listed.get(name) !== want[name]) return mismatch(name);
    let got;
    try {
      got = fileSha(join(dir, name));
    } catch {
      return mismatch(name);
    }
    if (got !== want[name]) return mismatch(name);
  }
  return { ok: true, manifest };
}

// Checks a bundle's clo.db before it lands: intact, salted, a schema this build reads, and none of the rows export
// removes. Returns { userVersion, terminalClose }. Throws CliError.
export function assertBundleDb(file, { maxVersion = SCHEMA_VERSION } = {}) {
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
  } catch {
    throw new CliError('包里的 clo.db 损坏或不完整，没有导入。');
  }
  try {
    let check;
    let userVersion;
    let salt;
    try {
      check = db.prepare('PRAGMA integrity_check').get();
      userVersion = db.prepare('PRAGMA user_version').get().user_version;
      salt = db.prepare("SELECT value FROM meta WHERE key='hmac_salt'").get()?.value;
    } catch {
      throw new CliError('包里的 clo.db 损坏或不完整，没有导入。');
    }
    if (Object.values(check ?? {})[0] !== 'ok' || !salt || !userVersion) throw new CliError('包里的 clo.db 损坏或不完整，没有导入。');
    if (userVersion > maxVersion) throw new CliError(`这个包来自更新的版本（数据库版本 ${userVersion}），这里的程序只认到 ${maxVersion}。用同一版或更新的发布包导入。`);
    let leftover;
    try {
      const marks = TRANSIENT_CONTROL_KEYS.map(() => '?').join(',');
      leftover = db.prepare(`SELECT COUNT(*) AS n FROM control WHERE key IN (${marks})`).get(...TRANSIENT_CONTROL_KEYS).n
        + db.prepare('SELECT COUNT(*) AS n FROM discovery').get().n
        + countPairingRows(db);
    } catch {
      throw new CliError('包里的 clo.db 损坏或不完整，没有导入。');
    }
    if (leftover > 0) throw new CliError('包里还有连接租约、心跳或采集到的 ID，不是 clo move export 做的，或者被改过。没有导入。');
    const terminalClose = db.prepare("SELECT value FROM control WHERE key='terminal_close'").get()?.value ?? null;
    return { userVersion, terminalClose };
  } finally {
    db.close();
  }
}

// The export's own cleaning of its snapshot: a latch waiting in the file beside clo.db is folded into the rows, the
// rows of one process and the raw IDs of a capture go, and the pages they held are overwritten (secure_delete, VACUUM).
// Rollback-journal mode, so the file travels alone. Returns the latched close code, or null.
export function sanitizeSnapshot(db, { closeCode = null, now = Date.now() } = {}) {
  db.exec('PRAGMA journal_mode=DELETE');
  db.exec('PRAGMA secure_delete=ON');
  if (closeCode !== null && !db.prepare("SELECT 1 FROM control WHERE key='terminal_close'").get()) {
    db.prepare('INSERT INTO control(key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)').run('terminal_close', String(closeCode), now, 'move');
  }
  const del = db.prepare('DELETE FROM control WHERE key=?');
  for (const k of TRANSIENT_CONTROL_KEYS) del.run(k);
  db.exec('DELETE FROM discovery');
  dropPairingRows(db);
  db.exec('VACUUM');
  const check = db.prepare('PRAGMA integrity_check').get();
  if (Object.values(check ?? {})[0] !== 'ok') throw new Error('integrity_check failed on the snapshot');
  return db.prepare("SELECT value FROM control WHERE key='terminal_close'").get()?.value ?? null;
}

// What a bundle directory says about where it may go. A cloud-synced or network folder sends it on to a third party;
// on Windows there are no mode bits, so nothing here claims any.
export function bundlePrivacyLines({ platform = process.platform, out }) {
  const lines = [];
  if (platform === 'win32') {
    lines.push('Windows 上没有文件权限位：谁能读这个迁移包，由它所在文件夹的权限决定。包里有真实 ID 和账本的盐，放在只有你自己能读的本机文件夹里。');
  } else {
    lines.push('迁移包目录只有你自己能进（0700），里面的文件只有你自己能读（0600）。');
  }
  if (CLOUD_DIR.test(out) || /^(\\\\|\/\/)[^\\/]/.test(out)) {
    lines.push(`提醒：${out} 像是云同步或网络共享的文件夹，迁移包会被同步出去。换一个本机文件夹更稳妥：先 clo move cancel <包编号> --confirm --bundle ${out}，删掉它，再重新导出。`);
  }
  lines.push(`自查完整性：clo move verify <包目录>${platform === 'win32' ? '' : '，或在包目录里 sha256sum -c SHA256SUMS'}。`);
  return lines;
}

// ---- reading state ----

const closeFileOf = (dbPath) => `${dbPath}.terminal_close`;
// The latch waiting in the file beside clo.db, as the bot reads it: unreadable counts as latched.
function filedCloseCode(dbPath) {
  try {
    return readFileSync(closeFileOf(dbPath), 'utf8').trim() || 'unknown';
  } catch (e) {
    return e.code === 'ENOENT' ? null : 'unknown';
  }
}

// This directory's lock, all three copies. A clo.db that exists but cannot be opened counts as locked.
export function movedOutOf(ctx) {
  return movedOutState({ file: ctx.paths.movedOutFile, readDb: () => readMovedOutRow(ctx.paths.db), config: ctx.paths.configJson });
}

// config.json with the lock field set (a record) or removed (null), everything else byte for byte as parsed. Raw JSON,
// not readConfig/writeConfig: the field is the lock's, not part of the configuration the validator checks.
export function setConfigLock(ctx, record) {
  const file = ctx.paths.configJson;
  if (!existsSync(file)) return false;
  let cfg;
  try {
    cfg = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    // Lifting the lock from a config.json that is not JSON: there is no field to remove (movedOutState reads none).
    if (record === null && e instanceof SyntaxError) return false;
    throw e;
  }
  if (record === null) {
    if (!Object.hasOwn(cfg, MOVED_OUT_CONFIG_KEY)) return false;
    delete cfg[MOVED_OUT_CONFIG_KEY];
  } else {
    cfg[MOVED_OUT_CONFIG_KEY] = record;
  }
  writeAtomic(file, `${JSON.stringify(cfg, null, 2)}\n`);
  return true;
}

// The check every start path runs first: clo start, clo run (78, never restarted), clo install and clo mode live.
export function assertNotMovedOut(ctx, movedMessage) {
  const state = movedOutOf(ctx);
  if (state.latched) throw new CliError(movedMessage(state));
}

function readJsonQuiet(file) {
  try {
    return { ok: true, value: JSON.parse(readFileSync(file, 'utf8')) };
  } catch (e) {
    return { ok: e.code === 'ENOENT', value: null, missing: e.code === 'ENOENT' };
  }
}

// The registry of imports on this machine, outside every release root, so a second fresh root sees the first.
// HOME is the user the service runs as; XDG_STATE_HOME is not used, as service.mjs does not use XDG_CONFIG_HOME.
export function registryFile(env, bundleId) {
  if (!env.HOME) return null;
  return join(env.HOME, '.local', 'state', 'clo-qq', 'moves', `${bundleId}.json`);
}

// Where a bundle went before: { seen, root, config, at, done } from the registry and the bundle's own mark. A record that
// cannot be read is seen, with no root, so nothing can name it. done: either record says the import finished, so its
// root has had every chance to run, and whatever it did since is not in the bundle.
export function priorImport(env, dir, bundleId) {
  const reg = registryFile(env, bundleId);
  const r = reg ? readJsonQuiet(reg) : { ok: true, value: null, missing: true };
  const m = dir ? readJsonQuiet(join(dir, IMPORTED_MARK)) : { ok: true, value: null, missing: true };
  const records = [r, m].filter((x) => !x.missing);
  if (!records.length) return { seen: false, done: false };
  const good = records.find((x) => x.ok && typeof x.value?.root === 'string');
  const done = records.some((x) => x.ok && x.value?.done === true);
  // config: from any readable record of the same place (the two are written together; either may be the older build's).
  const config = records.find((x) => x.ok && typeof x.value?.config === 'string' && x.value.root === good?.value.root)?.value.config ?? null;
  return { seen: true, root: good?.value.root ?? null, config, at: good?.value.at ?? null, done };
}

const isXdg = (paths) => paths.layoutKind === LAYOUT_XDG;
// How a file of this install is named in a message: the plain layout's fixed text (as before, on Windows too), or
// where the xdg layout keeps it, under ~.
const named = (paths, plain, file) => (isXdg(paths) ? shownPath(paths, file) : plain);
// What an import record calls the place a bundle went to, and what --again-from names. Plain layout: the root. xdg
// layout: the runtime folder under the state directory, where clo.db lands. Not the state directory itself: the
// registry is in it, so "that place is gone" could never be true there.
export const importPlaceOf = (paths) => (isXdg(paths) ? paths.runtime : paths.root);
// config: xdg layout only, the config.json an import writes outside that place. An install whose runtime folder was
// deleted but whose config.json stayed can still start (on a new, empty clo.db), so it counts as still there.
const importRecord = (id, paths, at, done) => `${JSON.stringify({ bundleId: id, root: importPlaceOf(paths), ...(isXdg(paths) ? { config: paths.configJson } : {}), at, ...(done ? { done: true } : {}) })}\n`;
// Whether the place an import record names still exists. prior: priorImport's answer, with a root.
export const importPlaceExists = (prior) => existsSync(prior.root) || (typeof prior.config === 'string' && existsSync(prior.config));
// Which of the two is still there, for the refusal that names it.
const importPlaceLeft = (prior) => (existsSync(prior.root) || typeof prior.config !== 'string' ? prior.root : prior.config);

const ageHours = (ms) => Math.max(0, Math.round(ms / 360000) / 10);

// ---- export ----

// What stays behind in the directory a move leaves, named only where it exists. Retention runs only in a running bot,
// so none of it is cleaned any more.
function leftBehind(paths) {
  const items = [];
  const rt = named(paths, '.runtime', paths.runtime);
  if (existsSync(paths.db)) items.push(`${rt}/clo/clo.db（账本、去重、盐；ID 采集表里可能有原始 ID）`);
  if (existsSync(`${paths.db}.v1.bak`)) items.push(`${rt}/clo/clo.db.v1.bak（升级前的数据库副本）`);
  // The two logs and their rotated generations (logRotate.js): events.jsonl.1, gateway.log.1 and so on.
  let logs = [];
  try {
    logs = readdirSync(paths.logsDir).filter((f) => /^(events\.jsonl|gateway\.log)(\.[1-9]\d{0,3})?$/.test(f)).sort();
  } catch {
    // No logs folder.
  }
  if (logs.length) items.push(`${rt}/logs/（${logs.join('、')}）`);
  const q0 = ['q0-salt', 'q0b-dm-target'].filter((f) => existsSync(join(paths.runtime, f)));
  if (q0.length) items.push(`${rt}/${q0.join(`、${rt}/`)}（Q0 探测留下的；q0b-dm-target 是一个私聊目标）`);
  if (existsSync(paths.envFile)) items.push(`${named(paths, '.env', paths.envFile)}（里面的 Key 还能用）`);
  const host = openclawLeftovers(paths);
  if (host.length) items.push(`OpenClaw 状态 ${host.join('、')}（${OPENCLAW_LEFTOVER_NOTE}）`);
  return items;
}

function sourceCommit(paths) {
  try {
    const c = JSON.parse(readFileSync(join(paths.repoRoot, SERVER_MARKER), 'utf8')).commit;
    return typeof c === 'string' && /^[0-9a-f]{7,}$/.test(c) ? c.slice(0, 7) : null;
  } catch {
    return null;
  }
}

function removeQuietly(dir) {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Reported below.
  }
  return !existsSync(dir);
}

// An export that failed after the lock was written: the lock stays (the safe side) and out is removed where possible.
export class ExportFailed extends Error {
  constructor(bundleId, kind, gone) {
    super(`export failed: ${kind}`);
    this.bundleId = bundleId;
    this.kind = kind;
    this.gone = gone;
  }
}

// The core of an export: locks this directory (all three copies) and then writes the bundle into out, which must not
// exist. The caller holds the start lock and has checked that nothing runs here. cfg: the config the bundle carries
// (rewriteBundleConfig's). Returns { bundleId, exportedAt, carried }; throws ExportFailed once the lock is written.
export function exportBundle(ctx, { out, cfg, bundleId = randomBytes(8).toString('hex'), sourceRuntime = runtimeOf(cfg), hooks = {} }) {
  const { paths } = ctx;
  const server = isServerLayout(ctx);
  const exportedAt = new Date(ctx.now()).toISOString();
  const closeCode = filedCloseCode(paths.db);
  const lockText = movedOutText(bundleId, exportedAt);
  // 1. The lock first, all three copies: the row, the root file, then config.json (the copy that survives a cleanup of
  // ignored state). A failure anywhere after leaves it locked, the safe side.
  withStore(ctx, (store) => store.setControl(MOVED_OUT_CONTROL, lockText.trim(), 'cli'));
  writeAtomic(paths.movedOutFile, lockText);
  setConfigLock(ctx, movedOutRecord(bundleId, exportedAt));
  ctx.log('cli_move_export', { kind: sourceRuntime });

  let made = false;
  let carried;
  try {
    if (PRIVATE_MODES) mkdirPrivate(out);
    else mkdirSync(out, { recursive: true });
    made = true;
    // 2. A consistent copy, WAL included, then narrowed: it holds the salt and, until step 3, raw IDs.
    const tmp = join(out, 'clo.db.tmp');
    const src = new DatabaseSync(paths.db);
    let userVersion;
    try {
      src.exec('PRAGMA busy_timeout=5000');
      userVersion = src.prepare('PRAGMA user_version').get().user_version;
      src.exec(`VACUUM INTO '${tmp.replaceAll("'", "''")}'`);
    } finally {
      src.close();
    }
    tryNarrowMode(tmp);
    hooks.afterSnapshot?.(tmp);
    // 3. Cleaned in place, checked, then named.
    const db = new DatabaseSync(tmp);
    try {
      carried = sanitizeSnapshot(db, { closeCode, now: ctx.now() });
    } finally {
      db.close();
    }
    renameSync(tmp, join(out, 'clo.db'));
    // 4, 5. The config as the user wrote it, but dry-run on own; the install's model-lock history.
    writeFilePrivate(join(out, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
    writeFilePrivate(join(out, 'models.json'), `${JSON.stringify({ models: readVersionsLock(paths)?.models ?? {} }, null, 2)}\n`);
    // 6. The manifest, then the sums over all four.
    const files = Object.fromEntries(BUNDLE_FILES.map((f) => [f, fileSha(join(out, f))]));
    const manifest = {
      format: BUNDLE_FORMAT,
      kind: BUNDLE_KIND,
      bundleId,
      exportedAt,
      source: { layout: server ? 'server' : 'dev', runtime: sourceRuntime, commit: sourceCommit(paths) },
      db: { userVersion: userVersion || SCHEMA_VERSION, bytes: statSync(join(out, 'clo.db')).size },
      files,
      carried: { terminalClose: carried },
      rewritten: { mode: 'dry-run', runtime: sourceRuntime === 'own' ? null : 'own' },
    };
    writeFilePrivate(join(out, MANIFEST_FILE), `${JSON.stringify(manifest, null, 2)}\n`);
    writeFilePrivate(join(out, SUMS_FILE), manifestOf({ ...files, [MANIFEST_FILE]: fileSha(join(out, MANIFEST_FILE)) }));
  } catch (e) {
    const gone = !made || removeQuietly(out);
    const kind = e?.code ?? e?.constructor?.name ?? '未知错误';
    ctx.log('cli_move_export_failed', { kind: e?.code ?? e?.constructor?.name ?? 'Error' });
    throw new ExportFailed(bundleId, kind, gone);
  }
  return { bundleId, exportedAt, carried };
}

// Lifts this directory's lock, all three copies. The caller holds the start lock and has decided the move did not
// happen (clo move cancel).
export function liftMovedOutLock(ctx) {
  if (existsSync(ctx.paths.db)) withStore(ctx, (store) => store.delControl(MOVED_OUT_CONTROL));
  rmSync(ctx.paths.movedOutFile, { force: true });
  setConfigLock(ctx, null);
}

// deps: untrackedBot, systemdOwnsBot and movedMessage from clo.mjs. hooks.afterSnapshot: a test's way to fail between
// the raw copy and its cleaning.
async function cmdExport(ctx, flags, deps, hooks) {
  const { paths } = ctx;
  if (typeof flags['--out'] !== 'string' || !flags['--out']) throw new CliError('要写 --out <目录>：迁移包放在哪里。这个目录必须还不存在。');
  const out = resolve(flags['--out']);
  if (existsSync(out)) throw new CliError(`${out} 已经存在。迁移包只写进新目录，不覆盖。`);
  const xdg = isXdg(paths);
  // Not inside anything of this install: the bundle leaves it. xdg layout: the program base (every release), the
  // configuration directory and the state directory.
  const own = xdg ? [paths.base, paths.configDir, paths.stateDir] : [paths.root, paths.repoRoot, paths.runtime];
  if (own.some((d) => insideOrSame(d, out))) {
    throw new CliError(xdg
      ? '迁移包不能放在程序、配置或状态目录里面（~/.local/share/clo-qq、~/.config/clo-qq、~/.local/state/clo-qq）。换一个目录。'
      : '迁移包不能放在这个目录里面。换一个目录。');
  }
  const moved = movedOutOf(ctx);
  if (moved.latched) {
    throw new CliError(moved.bundleId
      ? `这个目录已经迁出过（迁移包 ${moved.bundleId}，${moved.at}）。要重新导出，先 clo move cancel ${moved.bundleId} --confirm --bundle <包目录>。`
      : deps.movedMessage(moved));
  }
  const cfg = readConfig(ctx);
  if (cfg?.runtime === 'openclaw') throw new CliError(MOVE_RUNTIME_REMOVED_MESSAGE);
  assertValid(ctx, cfg);
  const rewritten = rewriteBundleConfig(cfg);
  assertValid(ctx, rewritten);
  if (cfg.mode !== 'dry-run' || readEffective(ctx)?.mode === 'live') throw new CliError('先 clo mode dry-run。导出前这里必须已经是 dry-run，撤销迁移后回到这里也是 dry-run。');
  const server = isServerLayout(ctx);
  if (server && deps.systemdOwnsBot(ctx)) throw new CliError('由 systemd 用户服务管理。先 systemctl --user stop clo-qq，再导出。');
  if (!existsSync(paths.db)) throw new CliError('这里还没有 clo.db（可洛没有运行过），没有要搬的状态。在服务器上直接按 README 配置就行。');

  return withStartLock(ctx, async () => {
    const seen = inspectGateway(paths, ctx.env);
    if (seen.state === 'running' || seen.state === 'unknown') {
      throw new CliError(`可洛进程 ${seen.record.pid} ${seen.state === 'running' ? '还在运行' : '查不到状态，可能还在运行'}。先 ${stopHint(ctx, seen.record)}，再导出。`);
    }
    const beat = withStore(ctx, (store) => Number(store.getControl('heartbeat_at')));
    if (deps.untrackedBot(ctx) || (Number.isFinite(beat) && beat > 0 && ctx.now() - beat < LEASE_STALE_MS)) {
      throw new CliError('clo.db 里还有活着的连接租约或新鲜的心跳，可能有进程连着这个 AppID。不导出，等它停下再试。');
    }

    let bundleId;
    let carried;
    try {
      ({ bundleId, carried } = exportBundle(ctx, { out, cfg: rewritten, sourceRuntime: runtimeOf(cfg), hooks }));
    } catch (e) {
      if (!(e instanceof ExportFailed)) throw e;
      throw new CliError([
        `导出没做完（${e.kind}）。`,
        e.gone ? '' : `${out} 里可能留着没清理的 clo.db 副本（有盐，也可能有原始 ID），请你本人删掉这个目录。`,
        `这个目录的迁出锁还在。迁移包没有写成，要回到这里运行或者重新导出：clo move cancel ${e.bundleId} --confirm --bundle-gone。`,
      ].filter(Boolean).join(''));
    }

    ctx.out(`已导出迁移包 ${bundleId} 到 ${out}。`);
    ctx.out('包里有：clo.db（账本、去重、计数、锁存、声明的指纹）、config.json（含真实 ID，模式 dry-run，运行时 own）、models.json（模型和搜索价格的锁定记录）。');
    if (carried !== null) ctx.out(`clo.db 里锁存着关闭码 ${carried}。到了服务器也不会连接：先处理完平台那边的事，再在服务器上 clo ack terminal。`);
    if (existsSync(localRulesFileOf(paths))) ctx.out(`${LOCAL_RULES_FILE}（你停用的默认规则和自己加的词）不在包里。要保留就自己把 ${shownPath(paths, localRulesFileOf(paths))} 拷到新位置的配置目录（单目录的安装是它的根目录）。`);
    ctx.out('包里没有 .env。到服务器上照这里的键名自己填写；Key 和这里相同时，hard-cap 和 search-cap 的声明还对得上，换了 Key 就要在 dry-run 下重新声明。');
    ctx.out('导入时会清除每个群的“已告知”、D3 记录（包括按接收方组合保存的每一条）和机器人身份确认：换了运行的机器，这三样要你本人在服务器上重新做。');
    ctx.out('这个目录已经锁住：clo start、clo run、clo install、clo mode live 都会拒绝，同一个 AppID 只能有一个消费者。');
    ctx.out(xdg
      ? `锁有三份：${shownPath(paths, paths.movedOutFile)}、clo.db 里的一行、${shownPath(paths, paths.configJson)} 里的 "${MOVED_OUT_CONFIG_KEY}"。任何一份还在，这里就不启动；三份都删了，这里就不再锁住。要清理这一份安装，至少先删 ${shownPath(paths, paths.envFile)}。`
      : `锁有三份：${MOVED_OUT_FILE}、clo.db 里的一行、config.json 里的 "${MOVED_OUT_CONFIG_KEY}"。前两份是 git 忽略的文件，git clean -X 或删掉 .runtime/ 会一起删掉它们，那时只剩 config.json 这一份；config.json 也删了，这个目录就不再锁住。要清理旧目录，就整个删掉，至少先删 .env。`);
    ctx.out(`导入没成、要回到这里运行：clo move cancel ${bundleId} --confirm --bundle ${out}（同时作废这个包）。已经在服务器上导入过的，不要撤销：别的机器上的导入，这里看不到。`);
    if (server && unitState(ctx).installed && unitNamesRoot(unitState(ctx), paths.unitRoot)) {
      ctx.out('这台机器上的服务单元还指向这里，开机时会因为迁出锁拒绝启动（返回 78，不重启）。新目录在同一台机器上的话，在新目录 clo install --move；不在的话，在这里 clo uninstall。');
    }
    for (const line of bundlePrivacyLines({ out })) ctx.out(line);
    ctx.out(`迁移包只用 scp 传到你自己的服务器，导入后两边各删一份（这里的 ${out}，服务器上的那份）。`);
    const left = leftBehind(paths);
    if (left.length) {
      ctx.out('这个目录里还留着下面这些，程序没有删。保留期清理只在可洛运行时做，锁住以后这里不会再清理：');
      for (const item of left) ctx.out(`  ${item}`);
      ctx.out(xdg
        ? '删不删由你决定；要删，等新的那边跑起来以后再删。只删 clo.db 会少一份迁出锁，最稳妥是配置和状态两个目录一起删。'
        : '删不删由你决定；要删，等服务器上跑起来以后再删。只删 clo.db 会少一份迁出锁，最稳妥是整个目录一起删。');
    }
    return 0;
  });
}

// ---- import ----

// What makes an install not fresh: a database (or what one leaves beside it), a config.json, a moved-out lock. In the
// xdg layout these are in the state and configuration directories; a release directory holds none of them.
const IMPORT_BLOCKERS = (paths) => [
  [named(paths, '.runtime/clo/clo.db', paths.db), paths.db], ['clo.db-wal', `${paths.db}-wal`], ['clo.db-shm', `${paths.db}-shm`], ['clo.db-journal', `${paths.db}-journal`],
  [named(paths, 'config.json', paths.configJson), paths.configJson], [named(paths, MOVED_OUT_FILE, paths.movedOutFile), paths.movedOutFile],
];

class RecoveryPreview extends Error {
  constructor(counts) {
    super('preview');
    this.counts = counts;
  }
}

// What the first start's recovery will do to the carried rows, worked out in a transaction that is rolled back. The
// bot's own beginRun does it for real, under its lease and run generation.
function previewRecovery(store, firstCrashGoesOn) {
  try {
    store.tx(() => {
      throw new RecoveryPreview(store.recoverOnStart(undefined, { firstCrashGoesOn }));
    });
  } catch (e) {
    if (e instanceof RecoveryPreview) return e.counts;
    throw e;
  }
  return null;
}

// An import that failed after the bundle was marked used: state may have landed in part.
export class ImportFailed extends Error {
  constructor(detail) {
    super(`import failed: ${detail}`);
    this.detail = detail;
  }
}

// The core of an import: stages the bundle under the runtime folder (.runtime/, or the state directory's runtime/),
// checks the staged copy, marks the bundle used (its own mark and this machine's registry), then lands clo.db, the
// model locks and the config (importConfig's), and marks it done. In the xdg layout all of it goes to the state and
// configuration directories; nothing is written into a release directory. The landed database's /clo notice records and member list go, as config.json's notices do. The caller holds
// the start lock, has verified the bundle (manifest) and has checked that nothing runs here. A CliError means nothing
// landed and the bundle is unused; ImportFailed comes after the mark.
// Returns { counts, dbInfo, cfg, importedAt, unmarked }.
export function importBundle(ctx, dir, manifest, { apply }) {
  const { paths } = ctx;
  const id = manifest.bundleId;
  const reg = registryFile(ctx.env, id);
  if (!reg) throw new CliError('没有 HOME，记不下这台机器的导入记录，没有导入。');
  // Staged under .runtime/ and checked again there: the copy that lands is the copy that was checked.
  const staging = join(paths.cloDir, `import-${id}.tmp`);
  ensurePrivateDirs(paths.runtime, [paths.cloDir]);
  rmSync(staging, { recursive: true, force: true });
  ensurePrivateDirs(paths.runtime, [staging]);
  let cfg;
  let dbInfo;
  let models;
  try {
    for (const f of BUNDLE_FILES) {
      copyFileSync(join(dir, f), join(staging, f));
      tryNarrowMode(join(staging, f));
      if (fileSha(join(staging, f)) !== manifest.files[f]) throw new CliError(`包里的 ${f} 和 move.json 记的校验值不一致，可能没传完整或被改过。从旧目录重新复制这个包（不用重新导出，同一个包可以再传一次）。`);
    }
    dbInfo = assertBundleDb(join(staging, 'clo.db'));
    let carriedCfg;
    try {
      carriedCfg = JSON.parse(readFileSync(join(staging, 'config.json'), 'utf8'));
      models = JSON.parse(readFileSync(join(staging, 'models.json'), 'utf8')).models ?? {};
    } catch {
      throw new CliError(`包里的 config.json 或 models.json 读不出来，没有导入。`);
    }
    if (carriedCfg?.mode !== 'dry-run' || runtimeOf(carriedCfg) !== 'own') throw new CliError('包里的 config.json 不是 dry-run 加 own 运行时，不是 clo move export 做的，或者被改过。没有导入。');
    cfg = importConfig(carriedCfg);
    if (cfg.mode !== 'dry-run' || runtimeOf(cfg) !== 'own') throw new CliError('包里的 config.json 不是 dry-run 加 own 运行时，不是 clo move export 做的，或者被改过。没有导入。');
    assertValid(ctx, cfg);
  } catch (e) {
    rmSync(staging, { recursive: true, force: true });
    throw e;
  }

  // The bundle is used from here on: marked before any state lands, so a failure below still counts as an import.
  const importedAt = new Date(ctx.now()).toISOString();
  const record = importRecord(id, paths, importedAt, false);
  try {
    writeFilePrivate(join(dir, IMPORTED_MARK), record);
    writeAtomic(reg, record);
  } catch (e) {
    rmSync(staging, { recursive: true, force: true });
    throw new CliError(`记不下导入记录（${e.code ?? e.constructor.name}），没有导入：包目录和 ~/.local/state/clo-qq/ 要能写。`);
  }

  let counts;
  try {
    renameSync(join(staging, 'clo.db'), paths.db);
    tryNarrowMode(paths.db);
    // openStore migrates an older schema as any start would. No recovery runs here: only a rolled-back preview.
    const store = openStore(paths.db, { now: ctx.now });
    try {
      // As beginRun asks it: only on a provider whose Key cannot be read may the first crash of the day pause nothing.
      counts = previewRecovery(store, providerOfConfig(cfg)?.caps?.keyReadable === false);
      store.setControl(MOVED_IN_CONTROL, JSON.stringify({ bundleId: id, at: new Date(ctx.now()).toISOString() }), 'cli');
      store.clearNotices(null);
    } finally {
      store.close();
    }
    writeAtomic(paths.versionsLock, `${JSON.stringify(mergeModels(readVersionsLock(paths), models), null, 2)}\n`);
    // Last: a config.json is what makes this a configured root.
    writeConfig(ctx, cfg);
    apply(ctx, cfg);
    rmSync(staging, { recursive: true, force: true });
  } catch (e) {
    ctx.log('cli_move_import_failed', { kind: e?.code ?? e?.constructor?.name ?? 'Error' });
    throw new ImportFailed(e instanceof CliError ? e.message : (e?.code ?? e?.constructor?.name ?? '未知错误'));
  }
  ctx.log('cli_move_import', { kind: manifest.source?.runtime === 'own' ? 'own' : 'openclaw' });
  // Done: from here this root can run, so the bundle may never be imported again, even with --again-from, and the old
  // directory's cancel refuses where it can see either record.
  const doneRecord = importRecord(id, paths, importedAt, true);
  const unmarked = [];
  for (const [file, write] of [[join(dir, IMPORTED_MARK), writeFilePrivate], [reg, writeAtomic]]) {
    try {
      write(file, doneRecord);
    } catch {
      unmarked.push(file);
    }
  }
  return { counts, dbInfo, cfg, importedAt, unmarked };
}

async function cmdImport(ctx, positional, flags, deps) {
  const { paths } = ctx;
  if (!isServerLayout(ctx)) throw new CliError(`导入只能在服务器版发布目录里做（有 ${SERVER_MARKER} 的目录）。`);
  if (typeof positional[1] !== 'string' || !positional[1]) throw new CliError('要写迁移包的目录：clo move import <包目录>。');
  const dir = resolve(positional[1]);
  const present = IMPORT_BLOCKERS(paths).filter(([, p]) => existsSync(p)).map(([n]) => n);
  const xdg = isXdg(paths);
  if (present.length) {
    throw new CliError(xdg
      ? `这里已经有 ${present.join('、')}。导入只往还没有配置过、也没有运行过的安装里放，不合并也不覆盖。config.json 只是你刚照模板复制的、可洛也没有在这里运行过的话，删掉它再导入（按迁移包导入时不用自己复制 config.json）；已经运行过的安装不能导入。`
      : `这里已经有 ${present.join('、')}。导入只往刚解包的发布目录里放，不合并也不覆盖。换一个新解包的目录。`);
  }
  const blocked = deps.serviceRefusal(ctx);
  if (blocked) throw new CliError(blocked.message);
  const v = verifyBundle(dir);
  if (!v.ok) throw new CliError(v.message);
  const { manifest } = v;
  const id = manifest.bundleId;
  // The clo upgrade of layout 1 (v1.0.0-rc1, -rc2) handed its state over in a bundle of this format with an "upgrade"
  // block. This build makes none; one found on disk belongs to an upgrade between two directories of that layout.
  if (manifest.upgrade !== undefined) throw new CliError('这是旧布局的 clo upgrade 的内部包，不能用 clo move import 导入。那次升级没做完的话，在旧目录 bin/clo upgrade --status 看该怎么继续；要搬到这里，在旧目录 bin/clo move export。');
  if (existsSync(join(dir, VOIDED_MARK))) throw new CliError(`迁移包 ${id} 已经在旧目录撤销时作废了，不能导入。要搬，就在旧目录重新导出一个。`);
  const prior = priorImport(ctx.env, dir, id);
  if (prior.seen) {
    const again = flags['--again-from'];
    const head = `迁移包 ${id} 已经导入过（${prior.root ?? '记录读不出来'}${prior.at ? `，${prior.at}` : ''}）。同一个包导入两次，就可能有两个目录连同一个 AppID，账本也会分叉。`;
    if (!prior.root) throw new CliError(`${head}导入记录读不出来，没有导入。`);
    if (prior.done) throw new CliError(`${head}那次导入已经做完，那个目录可能已经运行过：账本、去重和锁存都比这个包新。不能再导入这个包。要再搬，就在正在用的那个目录 clo move export，导入新的包。`);
    if (typeof again !== 'string') throw new CliError(`${head}第一次导入没有做完时，只要那个目录已经删掉、或者就是这个重新解包的目录，才能再导入：clo move import <包目录> --again-from <第一次导入的目录>。`);
    if (resolve(again) !== resolve(prior.root)) throw new CliError(`${head}--again-from 写的不是第一次导入的目录。`);
    if (resolve(prior.root) !== resolve(importPlaceOf(paths)) && importPlaceExists(prior)) throw new CliError(`${head}第一次导入的目录还在${existsSync(prior.root) ? '' : `（它的 ${importPlaceLeft(prior)} 还在）`}。先停掉它（systemctl --user stop clo-qq 或 clo stop）并删掉，再导入。`);
  }
  const at = Date.parse(manifest.exportedAt);
  const age = ctx.now() - at;
  if (!Number.isFinite(at) || age > STALE_MS || age < -600000) {
    if (!flags['--stale-ok']) {
      throw new CliError(`迁移包是 ${Number.isFinite(at) ? (age < 0 ? '在未来的时间' : `${ageHours(age)} 小时前`) : '在读不出的时间'}导出的。导出之后旧目录如果撤销过锁、又运行过，这个包里的账本、去重和锁存就是旧的，再用会重复花费、丢掉之后的锁存。确认旧目录导出后没有再运行过，再加 --stale-ok。`);
    }
  }
  const reg = registryFile(ctx.env, id);
  if (!reg) throw new CliError('没有 HOME，记不下这台机器的导入记录，没有导入。');

  return withStartLock(ctx, async () => {
    const seen = inspectGateway(paths, ctx.env);
    if (seen.state === 'running' || seen.state === 'unknown') throw new CliError(`可洛进程 ${seen.record.pid} ${seen.state === 'running' ? '正在运行' : '查不到状态'}，不导入。`);
    let landed;
    try {
      landed = importBundle(ctx, dir, manifest, { apply: deps.apply });
    } catch (e) {
      if (!(e instanceof ImportFailed)) throw e;
      // Whatever landed has to go before the bundle is imported again: the freshness check would refuse it. In the
      // xdg layout that is the runtime folder and config.json; the release directory holds nothing of it.
      throw new CliError(xdg
        ? `导入没做完（${e.detail}）。把 ${shownPath(paths, paths.runtime)} 和 ${shownPath(paths, paths.configJson)}（有的话）删掉，再导入同一个包：clo move import ${dir} --again-from ${importPlaceOf(paths)}。`
        : `导入没做完（${e.detail}）。把这个发布目录删掉，重新解包后再导入同一个包：clo move import ${dir} --again-from ${paths.root}。`);
    }
    const { counts, dbInfo, unmarked } = landed;

    const terminal = dbInfo.terminalClose;
    ctx.out(`已导入迁移包 ${id}（${ageHours(Math.max(0, age))} 小时前导出）。模式：dry-run。运行时：own。`);
    ctx.out('保留：账本和未结算额、去重、每日计数、4914/4915 锁存、暂停、告警、回复引用、Q0、hard-cap/search-cap 声明（绑定 Key 的指纹）。');
    ctx.out('已清除：每个群的“已告知”、D3 记录（包括按接收方组合保存的每一条）、机器人身份确认。运行的机器换成了服务器，数据放在主机商那里，所在地区也可能变了，这三样要你本人重新做：');
    ctx.out('  确认服务器所在地区，重新告知各群（live 后在群里 @可洛 发 /clo notice，或按告知草稿改好、你本人告知后 clo group notice-done <群>）；');
    ctx.out('  重新判断 QQ 协议 §4.2 的问题，再 clo ack d3 <决定>；');
    ctx.out('  在服务器上看到 READY 用户名后，再 clo ack identity。');
    if (counts) {
      ctx.out(`重启恢复（可洛第一次启动时做，这里只是预计）：${counts.sends_uncertain} 条发送会记成不确定，${counts.holds_unsettled} 笔预留会记成未结算（不重发，不当作没花）。`);
      if (counts.paid_paused) ctx.out('有未结算的付费，第一次启动时会暂停付费（crash_unsettled），见 clo status 和 clo budget。');
      if (counts.paid_went_on) ctx.out('有未结算的付费，第一次启动时按预留的最坏数计入当天，不会因此暂停付费（同一天再有一次才暂停），见 clo status 和 clo budget。');
    }
    // The command as the owner types it: ~/.local/bin/clo in the xdg layout, the directory's own launcher otherwise.
    const cmd = xdg ? 'clo' : 'bin/clo';
    if (terminal !== null) ctx.out(`clo.db 里锁存着关闭码 ${terminal}。可洛在这里也不会连接（返回 4），要先处理完平台那边的事，再 ${cmd} ack terminal。`);
    ctx.out('接下来：');
    ctx.out(`  1. ${xdg ? `新建 ${shownPath(paths, paths.envFile)}` : '在这里新建 .env'}（权限 600），键名和旧目录相同；Key 换了的话，在 dry-run 下 clo ack hard-cap / clo ack search-cap 重新声明。`);
    ctx.out('  2. 服务器的所在地区、QQ 开放平台的 IP 白名单由你确认，程序不检查。');
    ctx.out(`  3. ${cmd} doctor`);
    ctx.out(terminal !== null
      ? `  4. ${cmd} install（这台机器第一次装）或 ${cmd} install --move（换掉同机的旧目录）。先不要 --start：关闭码解除之前它不会连接`
      : `  4. ${cmd} install --start（这台机器第一次装）或 ${cmd} install --move --start（换掉同机的旧目录）`);
    ctx.out(`  5. ${cmd} status：看到已连接、心跳新鲜、READY 用户名正确，再 ${cmd} ack identity`);
    ctx.out(`  6. 各群重新告知、重新记录 D3 后：${cmd} mode live`);
    ctx.out('旧目录还锁着。那边还留着 clo.db（ID 采集表里可能有原始 ID）、可能有的 clo.db.v1.bak、events.jsonl 和 gateway.log、Q0 留下的 q0-salt 和 q0b-dm-target、还能用的 .env，以及 OpenClaw 状态（会话库里有被派发回合的正文）。程序没有动它们，那边也不再做保留期清理，删不删由你决定。');
    ctx.out(`迁移包用完了：两边各删一份（这里的 ${dir}，旧机器上的那份）。`);
    if (unmarked.length) ctx.out(`注意：没能在 ${unmarked.join('、')} 记下“导入已完成”，这个包还可能被 --again-from 再导入一次。现在就把这个包的每一份都删掉。`);
    return 0;
  });
}

// ---- cancel, show, verify ----

// The move did not happen, so the old directory may run again. What this machine can check: the import records under
// this HOME and the bundle copy named by --bundle. An import on another machine leaves no trace here, so the user's
// word (--confirm) is what covers that, and the texts say so.
async function cmdCancel(ctx, positional, flags) {
  const state = movedOutOf(ctx);
  if (!state.latched) throw new CliError('这个目录没有迁出锁。');
  if (state.sources.some((s) => s.endsWith('_unreadable')) || !state.bundleId) {
    throw new CliError(`${MOVED_OUT_FILE}、clo.db 或 config.json 里的迁出锁读不出来，没有撤销。先修好这个文件的权限或内容。`);
  }
  const id = state.bundleId;
  if (positional[1] !== id) throw new CliError(`迁移包编号不对。这个目录导出的是 ${id}。`);
  const bundleArg = typeof flags['--bundle'] === 'string' && flags['--bundle'] ? resolve(flags['--bundle']) : null;
  if (!bundleArg && !flags['--bundle-gone']) {
    throw new CliError(`要写 --bundle <包目录>：撤销时同时作废这一份迁移包。迁移包根本没写成（导出没做完），或者每一份都已经删掉、哪里都没导入过，才改写 --bundle-gone。`);
  }
  if (!flags['--confirm']) {
    throw new CliError('撤销后这个目录又能连这个 AppID。只在迁移包没有在任何地方导入过、或者导入的目录已经停掉并删掉时才撤销。别的机器上的导入，这里查不到：先到服务器上确认那边没有导入，或者已经停掉并删掉。确认就加 --confirm。');
  }
  const at = Date.parse(state.at);
  if ((!Number.isFinite(at) || ctx.now() - at > STALE_MS) && !flags['--stale-ok']) {
    throw new CliError(`迁出锁是 ${Number.isFinite(at) ? `${ageHours(ctx.now() - at)} 小时前` : '在读不出的时间'}加的。这么久了，迁移包很可能已经在别处导入并运行，这里的状态是旧的。确认没有任何地方导入过它，再加 --stale-ok。`);
  }
  if (bundleArg) {
    const m = readJsonQuiet(join(bundleArg, MANIFEST_FILE));
    if (m.value?.bundleId !== id) throw new CliError(`${bundleArg} 不是迁移包 ${id}，没有撤销。`);
  }
  // An import recorded on this machine or in the bundle copy named: finished, it is the consumer now (even if its root
  // has since moved on or been deleted, its state is newer than this directory's); unfinished, only once its root is gone.
  const prior = priorImport(ctx.env, bundleArg, id);
  if (prior.seen && prior.done) {
    throw new CliError(`迁移包 ${id} 已经导入到 ${prior.root ?? '（记录读不出来）'}，导入做完了。之后的账本、去重和锁存都在那边，这里的是旧的，不撤销。要继续运行，就从正在用的那个目录往下搬（clo move export）。`);
  }
  if (prior.seen && (!prior.root || importPlaceExists(prior))) {
    throw new CliError(`迁移包 ${id} 已经导入到 ${prior.root ?? '（记录读不出来）'}，那个目录还在${prior.root && !existsSync(prior.root) ? `（它的 ${importPlaceLeft(prior)} 还在）` : ''}。它现在是这个 AppID 的消费者，这里不撤销。真要回到这里，先停掉并删掉那个目录。`);
  }
  if (bundleArg) {
    writeFilePrivate(join(bundleArg, VOIDED_MARK), `${JSON.stringify({ bundleId: id, at: new Date(ctx.now()).toISOString() })}\n`);
  }
  return withStartLock(ctx, async () => {
    liftMovedOutLock(ctx);
    ctx.log('cli_move_cancel', {});
    ctx.out(`已撤销迁出锁 ${id}。这里仍是 dry-run。`);
    ctx.out(bundleArg
      ? '这一份迁移包已经作废，不能再导入。别处还有副本的话，也删掉。'
      : '迁移包本身没有作废：哪里还有一份，就删掉，不然它可能被导入到别处，和这里同时连同一个 AppID、账本也会分叉。');
    ctx.out('这里查不到别的机器上的导入。服务器上要是已经导入过这个包，那边的目录要先停掉并删掉，再在这里启动。');
    return 0;
  });
}

function cmdShow(ctx) {
  const state = movedOutOf(ctx);
  if (!state.latched) ctx.out('迁出：无');
  else {
    ctx.out(`迁出：${state.bundleId ?? '（读不出编号）'}${state.at ? `，${state.at}` : ''}`);
    const copies = ['file', 'db', 'config'].filter((s) => state.sources.includes(s));
    if (copies.length < 3 || state.sources.some((s) => s.endsWith('_unreadable'))) {
      ctx.out(`  三份锁不一致（看到的：${state.sources.join('、')}）。照“已锁住”处理；撤销用 clo move cancel <编号> --confirm --bundle <包目录>。`);
    }
  }
  let movedIn = null;
  if (existsSync(ctx.paths.db)) movedIn = withStore(ctx, (store) => store.getControl(MOVED_IN_CONTROL));
  const parsed = movedIn ? readMovedIn(movedIn) : null;
  ctx.out(parsed ? `迁入：${parsed.bundleId}，${parsed.at}` : '迁入：无');
  return 0;
}

function readMovedIn(text) {
  try {
    const v = JSON.parse(text);
    return BUNDLE_ID.test(v?.bundleId ?? '') ? v : null;
  } catch {
    return null;
  }
}

function cmdVerify(ctx, positional) {
  if (typeof positional[1] !== 'string' || !positional[1]) throw new CliError('要写迁移包的目录：clo move verify <包目录>。');
  const dir = resolve(positional[1]);
  const v = verifyBundle(dir);
  if (!v.ok) {
    ctx.out(v.message);
    return 1;
  }
  ctx.out(`迁移包 ${v.manifest.bundleId} 完整：${[MANIFEST_FILE, ...BUNDLE_FILES].join('、')} 的校验值都对得上。导出于 ${v.manifest.exportedAt}。`);
  if (existsSync(join(dir, VOIDED_MARK))) ctx.out('它已经作废（旧目录撤销迁出锁时），不能导入。');
  else if (existsSync(join(dir, IMPORTED_MARK))) ctx.out(priorImport({}, dir, v.manifest.bundleId).done ? '它已经导入过一次，导入做完了。' : '它已经导入过一次（没有记下做完）。');
  return 0;
}

// deps: { untrackedBot, systemdOwnsBot, serviceRefusal, apply, movedMessage } from clo.mjs. hooks: tests only.
export async function cmdMove(ctx, { positional, flags }, deps, hooks = {}) {
  const sub = positional[0] ?? 'show';
  if (sub === 'export') return cmdExport(ctx, flags, deps, hooks);
  if (sub === 'import') return cmdImport(ctx, positional, flags, deps);
  if (sub === 'cancel') return cmdCancel(ctx, positional, flags);
  if (sub === 'show') return cmdShow(ctx);
  if (sub === 'verify') return cmdVerify(ctx, positional);
  throw new CliError('用法：clo move export --out <目录> | import <包目录> [--again-from <目录>] [--stale-ok] | cancel <包编号> --confirm (--bundle <包目录> | --bundle-gone) [--stale-ok] | show | verify <包目录>');
}

// For a test: the names a bundle directory holds after export.
export const bundleNames = (dir) => readdirSync(dir).sort();
export { parseMovedOut };
