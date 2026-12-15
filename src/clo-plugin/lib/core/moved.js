// The moved-out lock of `clo move export`: once a directory has handed its clo.db to a release elsewhere, nothing in
// it may connect to the AppID again, or there would be two consumers and two ledgers. The lock has three copies: a file
// at the project root, a row in clo.db and a "movedOut" field in config.json. The first two are git-ignored state that
// one cleanup (git clean -fdX, deleting .runtime/) can remove together; config.json is the file no start can run
// without, so the lock lasts as long as the configuration it guards. Any one copy locks.
// Every reader fails closed: a copy that exists but cannot be read counts as the lock. A config.json that is not JSON
// at all is not read as a lock: every start refuses such a file on its own.
// Nothing here imports the SDK: the console, the bot and the Q0 tools all read it.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const MOVED_OUT_FILE = 'clo-moved-out.json';
export const MOVED_OUT_CONTROL = 'moved_out';
export const MOVED_IN_CONTROL = 'moved_in';
export const MOVED_OUT_KIND = 'clo-moved-out';
// The config.json field. Written by export, removed only by cancel; import never carries it.
export const MOVED_OUT_CONFIG_KEY = 'movedOut';
const BUNDLE_ID = /^[0-9a-f]{16}$/;

// Where the file copy and config.json are when only the database path is known: the plain layout, where clo.db is at
// <root>/.runtime/clo/clo.db. Used for another directory's lock (the Q0 tools, clo install --move reading the old
// root) and as the bot's fallback for an effective.json written before the paths were rendered into it. In the xdg
// layout the paths are explicit (resolvePaths: movedOutFile, configJson); the same derivation still finds the file
// copy there (<stateDir>/runtime/clo/clo.db), but not config.json.
export const rootOfDb = (dbPath) => resolve(dirname(dbPath), '..', '..');
export const movedOutFileOf = (dbPath) => join(rootOfDb(dbPath), MOVED_OUT_FILE);
export const configFileOf = (dbPath) => join(rootOfDb(dbPath), 'config.json');

// { bundleId, at } from the text of either copy, or null when it does not read as one.
export function parseMovedOut(text) {
  let v;
  try {
    v = JSON.parse(String(text));
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object' || !BUNDLE_ID.test(v.bundleId ?? '') || typeof v.exportedAt !== 'string') return null;
  return { bundleId: v.bundleId, at: v.exportedAt };
}

export const movedOutRecord = (bundleId, exportedAt) => ({ format: 1, kind: MOVED_OUT_KIND, bundleId, exportedAt });
export const movedOutText = (bundleId, exportedAt) => `${JSON.stringify(movedOutRecord(bundleId, exportedAt))}\n`;

// The config.json copy: null when the file is missing, is not JSON or has no field; otherwise the field's value.
// Throws when the file exists and cannot be read.
export function readMovedOutConfig(configFile) {
  let text;
  try {
    text = readFileSync(configFile, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
  let cfg;
  try {
    cfg = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    return null;
  }
  if (!cfg || typeof cfg !== 'object' || !Object.hasOwn(cfg, MOVED_OUT_CONFIG_KEY)) return null;
  return cfg[MOVED_OUT_CONFIG_KEY];
}

/**
 * Whether this directory is locked. file: the root file's path (null or missing reads as locked: a caller that cannot
 * name it cannot prove the lock absent). readDb: returns the clo.db row's value or null, and throws when the database
 * cannot be read. config: config.json's path, or null when the caller has none (then that copy is not read).
 * Returns { latched, bundleId, at, sources }: sources names each copy seen ('file', 'db', 'config'), or what made it
 * fail closed ('path', 'file_unreadable', 'db_unreadable', 'config_unreadable').
 */
export function movedOutState({ file, readDb = () => null, config = null }) {
  const sources = [];
  let found = null;
  if (typeof file !== 'string' || !file) {
    sources.push('path');
  } else {
    try {
      const parsed = parseMovedOut(readFileSync(file, 'utf8'));
      sources.push(parsed ? 'file' : 'file_unreadable');
      found = parsed;
    } catch (err) {
      if (err?.code !== 'ENOENT') sources.push('file_unreadable');
    }
  }
  try {
    const row = readDb();
    if (row !== null && row !== undefined) {
      const parsed = parseMovedOut(row);
      sources.push('db');
      found ??= parsed;
    }
  } catch {
    sources.push('db_unreadable');
  }
  if (typeof config === 'string' && config) {
    try {
      const value = readMovedOutConfig(config);
      if (value !== null && value !== undefined) {
        const parsed = parseMovedOut(JSON.stringify(value));
        sources.push(parsed ? 'config' : 'config_unreadable');
        found ??= parsed;
      }
    } catch {
      sources.push('config_unreadable');
    }
  }
  return { latched: sources.length > 0, bundleId: found?.bundleId ?? null, at: found?.at ?? null, sources };
}

// The row of a clo.db that may not exist, read without creating or migrating anything. A missing file has no row; one
// that exists and cannot be opened throws, which movedOutState reads as locked.
export function readMovedOutRow(dbPath) {
  if (!existsSync(dbPath)) return null;
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    // An empty file is a database with no tables yet (the store creates them on first open): it holds no row.
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='control'").get()) return null;
    return db.prepare('SELECT value FROM control WHERE key=?').get(MOVED_OUT_CONTROL)?.value ?? null;
  } finally {
    db.close();
  }
}

// The lock of another plain-layout root, all three copies, for a process with no store open and no path object of that
// root (the Q0 tools, clo install --move reading the directory the unit names). dbPath defaults to where the plain
// layout puts it.
export const movedOutAtRoot = (root, dbPath = join(root, '.runtime', 'clo', 'clo.db')) => movedOutState({
  file: join(root, MOVED_OUT_FILE), readDb: () => readMovedOutRow(dbPath), config: join(root, 'config.json'),
});

// The lock of this install, all three copies, from its path object (resolvePaths), in either layout. Nothing is
// derived from the database path. A clo.db that exists and cannot be opened counts as locked.
export const movedOutAt = (paths) => movedOutState({
  file: paths.movedOutFile, readDb: () => readMovedOutRow(paths.db), config: paths.configJson,
});

// The one refusal every start path prints. refused: what is not done here, in the caller's words (clo install installs
// no unit, clo mode live does not turn live; every start path keeps the default).
export function movedOutMessage(state, { refused = '这里不启动' } = {}) {
  if (!state.bundleId) {
    return `这个目录有迁出锁，但锁的内容读不出来（${state.sources.join('、')}）。同一个 AppID 只能有一个消费者，${refused}。先查清 ${MOVED_OUT_FILE}、clo.db 和 config.json 的权限和内容，再用 clo move show 查看。`;
  }
  return `这个目录已经迁出（迁移包 ${state.bundleId}，${state.at}），同一个 AppID 只能有一个消费者，${refused}。迁移没成、要回到这里运行：clo move cancel ${state.bundleId} --confirm --bundle <包目录>。`;
}

// clo install's wording: the unit would start a bot here at every boot, and each start would be refused.
export const INSTALL_REFUSED = '这里不装服务单元（装了也会在每次开机时被拒绝启动）';
// clo mode live's wording.
export const LIVE_REFUSED = '这里不能切到 live';
