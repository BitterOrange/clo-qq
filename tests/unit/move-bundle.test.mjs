// The parts of clo move that need no console: the snapshot's cleaning, the salt that travels with it, recovery on the
// copy, the config rewrites, the model-lock merge, bundle and db checks, the moved-out lock's two copies, the privacy
// lines, and the bot and the Q0 tools refusing a locked directory. Temp databases only; nothing is sent anywhere.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import {
  assertBundleDb, BUNDLE_FILES, BUNDLE_FORMAT, BUNDLE_KIND, bundlePrivacyLines, IMPORTED_MARK, importConfig, importPlaceExists, importPlaceOf, MANIFEST_FILE, manifestOf, mergeModels,
  MODEL_LOCK_KEYS, priorImport, registryFile, rewriteBundleConfig, sanitizeSnapshot, SUMS_FILE, TRANSIENT_CONTROL_KEYS, verifyBundle,
} from '../../src/cli/move.mjs';
import { EXIT, runBot } from '../../src/bot/main.mjs';
import { CONSUMER_LEASE_KEY } from '../../src/clo-plugin/lib/channels/qq/lease.js';
import { checkMovedOut } from '../../src/clo-plugin/lib/channels/qq/startup.js';
import { resolvePaths } from '../../src/clo-plugin/lib/core/config.js';
import { MOVED_OUT_CONTROL, MOVED_OUT_FILE, movedOutAtRoot, movedOutFileOf, movedOutState, movedOutText, rootOfDb } from '../../src/clo-plugin/lib/core/moved.js';
import { hardCapControlKey } from '../../src/clo-plugin/lib/core/providers/registry.js';
import { openStore, SCHEMA_VERSION } from '../../src/clo-plugin/lib/core/store.js';
import { makeEffective } from '../fixtures/inbound.mjs';
import { startMockQq } from '../harness/mock-qq.mjs';
import { ROOT } from './_cli-helper.mjs';
import { bareTree, XDG_LINUX_ONLY as LINUX_ONLY } from './_xdg-helper.mjs';

const dirs = [];
const mocks = [];
after(async () => {
  for (const m of mocks) await m.stop();
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
});
const temp = (label) => {
  const d = mkdtempSync(join(tmpdir(), `clo-move-${label}-`));
  dirs.push(d);
  return d;
};
const IS_ROOT = process.getuid?.() === 0;
const LOCK = movedOutText('0123456789abcdef', '2026-12-01T00:00:00.000Z');
const FAKE_KEY = 'FAKE-ANTHROPIC-KEY-FOR-MOVE-TEST';

// An old clo.db with every kind of row: what one process leaves (lease, heartbeat, stop request, connection, Key
// fingerprints, a capture with raw IDs), and what the install keeps (a pause, the hard-cap binding, a restart counter,
// reply references, a sending send, a held reservation, an event mid-dispatch).
function oldDb(dir) {
  const file = join(dir, 'clo.db');
  const store = openStore(file, { runGen: 'old-run' });
  const now = Date.now();
  for (const k of TRANSIENT_CONTROL_KEYS) store.setControl(k, k === 'heartbeat_at' ? now : 'x', 'test');
  store.q("INSERT INTO discovery(group_id, member_id, first_seen, last_seen, count) VALUES ('RAWGROUP-CANARY', 'RAWMEMBER-CANARY', 1, 1, 1)").run();
  store.setControl('paid_paused', 'usage_missing', 'test');
  store.setControl(hardCapControlKey('anthropic'), store.key(FAKE_KEY), 'test');
  store.q("INSERT INTO counters(key, value, expires_at) VALUES ('conn_restart:2026-12-01', 3, 9999999999999)").run();
  store.q("INSERT INTO bot_refs(ref_key, group_key, event_key, created_at) VALUES ('ref1', 'g1', 'e1', 1)").run();
  store.q("INSERT INTO events(event_key, group_key, cls, state, reason, merged_into, run_gen, msg_ts, received_at, updated_at) VALUES ('e1', 'g1', 'at', 'dispatching', NULL, NULL, 'old-run', 1, ?, ?)").run(now, now);
  store.q("INSERT INTO sends(send_id, event_key, group_key, kind, msg_seq, part, text_sha, state, qq_code, http_status, ref_key, run_gen, created_at, updated_at) VALUES ('s1', 'e1', 'g1', 'reply', 1, 0, 'abc', 'sending', NULL, NULL, NULL, 'old-run', ?, ?)").run(now, now);
  store.q("INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, source, event_key, model, run_gen, created_at, settled_at, provider) VALUES ('h1', '2026-12-01', '2026-12-01', 'addressed', 'reply', 5000, NULL, 'held', NULL, 'e1', 'm', 'old-run', ?, NULL, NULL)").run(now);
  const salt = store.key('k');
  store.close();
  return { file, salt };
}

const snapshot = (src, dest) => {
  const db = new DatabaseSync(src);
  db.exec(`VACUUM INTO '${dest}'`);
  db.close();
};
const rows = (file, table) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all().map((r) => ({ ...r }));
  } finally {
    db.close();
  }
};

test('sanitizeSnapshot: the rows of one process and the capture go, a filed latch is folded in, everything else is kept as it was', () => {
  const d = temp('sanitize');
  const { file, salt } = oldDb(d);
  const copy = join(d, 'copy.db');
  snapshot(file, copy);
  // Control: the raw copy still has them.
  assert.equal(rows(copy, 'discovery').length, 1);
  assert.ok(rows(copy, 'control').some((r) => r.key === 'bot_consumer'));
  const db = new DatabaseSync(copy);
  const latched = sanitizeSnapshot(db, { closeCode: '4915' });
  db.close();
  assert.equal(latched, '4915');
  assert.equal(rows(copy, 'discovery').length, 0);
  const control = rows(copy, 'control');
  for (const k of TRANSIENT_CONTROL_KEYS) assert.ok(!control.some((r) => r.key === k), k);
  assert.equal(control.find((r) => r.key === 'terminal_close').value, '4915');
  // Everything else, row for row.
  const kept = (f) => rows(f, 'control').filter((r) => !TRANSIENT_CONTROL_KEYS.includes(r.key) && r.key !== 'terminal_close');
  assert.deepEqual(kept(copy), kept(file));
  assert.ok(kept(file).some((r) => r.key === 'paid_paused') && kept(file).some((r) => r.key === hardCapControlKey('anthropic')), 'control: the kept rows are there');
  for (const t of ['events', 'sends', 'reservations', 'counters', 'bot_refs', 'meta', 'alerts']) assert.deepEqual(rows(copy, t), rows(file, t), t);
  // No page of the capture is left in the file.
  assert.ok(!readFileSync(copy).includes('RAWGROUP-CANARY'));
  assert.ok(readFileSync(file).includes('RAWGROUP-CANARY') || readFileSync(`${file}-wal`).includes('RAWGROUP-CANARY'), 'control: the source has it');
  // Rollback-journal mode: the file travels alone.
  const j = new DatabaseSync(copy, { readOnly: true });
  assert.equal(j.prepare('PRAGMA journal_mode').get().journal_mode, 'delete');
  j.close();

  // The salt travels: the copy keys a value as the source did; a fresh db does not (control). The hard-cap binding
  // therefore still matches the same Key, and not another.
  const s = openStore(copy);
  assert.equal(s.key('k'), salt);
  assert.equal(s.getControl(hardCapControlKey('anthropic')), s.key(FAKE_KEY));
  assert.notEqual(s.getControl(hardCapControlKey('anthropic')), s.key('ANOTHER-KEY'));
  // Recovery on the copy, as the first start runs it: sending -> uncertain, held -> unsettled, the event -> crash_unknown.
  const counts = s.recoverOnStart();
  assert.equal(counts.sends_uncertain, 1);
  assert.equal(counts.holds_unsettled, 1);
  assert.equal(s.q("SELECT state FROM sends WHERE send_id='s1'").get().state, 'uncertain');
  assert.equal(s.q("SELECT status FROM reservations WHERE id='h1'").get().status, 'unsettled');
  assert.equal(s.q("SELECT state FROM events WHERE event_key='e1'").get().state, 'crash_unknown');
  s.close();
  const fresh = openStore(join(d, 'fresh.db'));
  assert.notEqual(fresh.key('k'), salt);
  fresh.close();
});

test('a latch already in the rows is kept over a filed one; no latch stays none', () => {
  const d = temp('latch');
  const { file } = oldDb(d);
  const s = openStore(file);
  s.setControl('terminal_close', '4914', 'test');
  s.close();
  const a = join(d, 'a.db');
  snapshot(file, a);
  let db = new DatabaseSync(a);
  assert.equal(sanitizeSnapshot(db, { closeCode: '4915' }), '4914');
  db.close();
  const d2 = temp('nolatch');
  const b = join(d2, 'b.db');
  snapshot(oldDb(d2).file, b);
  db = new DatabaseSync(b);
  assert.equal(sanitizeSnapshot(db, { closeCode: null }), null);
  db.close();
});

test('config: the bundle is dry-run on own; import clears notices, D3 and identity, and keeps every other field', () => {
  const cfg = JSON.parse(readFileSync(join(ROOT, 'config.example.json'), 'utf8'));
  cfg.mode = 'live';
  // A config naming the removed runtime is refused, not rewritten (owner, 2026-12-14, item 6).
  assert.throws(() => rewriteBundleConfig({ ...cfg, runtime: 'openclaw' }), (e) => e.message.includes('不替你改它') && e.message.includes('"runtime": "own"'));
  cfg.runtime = 'own';
  cfg.qq.groups = { G1: { label: 'a', noticeGiven: true }, G2: { label: 'b', noticeGiven: true } };
  cfg.acks = { q0Recorded: true, d3: 'decided', identityConfirmedAppId: 'APP', hardCap: { anthropic: { usd: 20 } }, searchCap: { 'perplexity-search': { usd: 20 } }, provider: { name: 'openrouter' }, search: { provider: 'off' } };
  const bundle = rewriteBundleConfig(cfg);
  assert.equal(bundle.mode, 'dry-run');
  assert.equal(bundle.runtime, 'own');
  assert.equal(cfg.mode, 'live', 'the input is not changed');
  const { mode: _m, runtime: _r, ...rest } = bundle;
  const { mode: _m2, runtime: _r2, ...restIn } = cfg;
  assert.deepEqual(rest, restIn, 'every other field as it was');
  const imported = importConfig(bundle);
  assert.deepEqual(Object.values(imported.qq.groups).map((g) => g.noticeGiven), [false, false]);
  assert.equal(imported.acks.d3, '');
  assert.deepEqual(imported.acks.d3Records, [], 'every D3 record cleared; the list stays, empty');
  assert.equal(imported.acks.identityConfirmedAppId, '');
  for (const k of ['q0Recorded', 'hardCap', 'searchCap', 'provider', 'search']) assert.deepEqual(imported.acks[k], cfg.acks[k], k);
  const strip = (c) => {
    const x = structuredClone(c);
    delete x.acks.d3;
    delete x.acks.d3Records;
    delete x.acks.identityConfirmedAppId;
    for (const g of Object.values(x.qq.groups)) delete g.noticeGiven;
    return x;
  };
  assert.deepEqual(strip(imported), strip(bundle));
  assert.equal(bundle.qq.groups.G1.noticeGiven, true, 'the bundle itself is the user\'s config');
  // The template names no runtime (own): the bundle still writes runtime own and dry-run, in the same bundle format.
  const tpl = JSON.parse(readFileSync(join(ROOT, 'config.example.json'), 'utf8'));
  assert.equal(Object.hasOwn(tpl, 'runtime'), false, 'control: no runtime field in the input');
  const plain = rewriteBundleConfig({ ...tpl, mode: 'live' });
  assert.equal(plain.runtime, 'own');
  assert.equal(plain.mode, 'dry-run');
  assert.equal(BUNDLE_FORMAT, 1, 'the bundle format is unchanged');
});

test('mergeModels: only the install\'s lock keys come from the bundle; price books and the rest stay the release\'s', () => {
  const release = { node: { version: '24' }, npm: { sdk: 1 }, models: { $comment: 'release', priceBooks: { anthropic: { v: 'new' } }, lock: { from: 'release' }, changes: [{ release: true }] } };
  const carried = { primarySelector: 'opus-latest', primaryResolved: 'p', decision: 'd', lock: { from: 'install' }, locks: { anthropic: { x: 1 } }, changes: [{ install: true }], priceBooks: { anthropic: { v: 'old' } } };
  const out = mergeModels(release, carried);
  assert.deepEqual(out.node, release.node);
  assert.deepEqual(out.npm, release.npm);
  assert.deepEqual(out.models.priceBooks, { anthropic: { v: 'new' } });
  assert.equal(out.models.$comment, 'release');
  for (const k of MODEL_LOCK_KEYS) assert.deepEqual(out.models[k], carried[k], k);
  // A key the install never had does not keep the release's.
  const bare = mergeModels(release, { changes: [] });
  assert.equal(Object.hasOwn(bare.models, 'lock'), false);
  assert.deepEqual(bare.models.changes, []);
  assert.deepEqual(release.models.lock, { from: 'release' }, 'the input is not changed');
});

function bundleDir() {
  const d = temp('bundle');
  const { file } = oldDb(d);
  const b = join(d, 'b');
  mkdirSync(b);
  snapshot(file, join(b, 'clo.db'));
  const db = new DatabaseSync(join(b, 'clo.db'));
  sanitizeSnapshot(db);
  db.close();
  writeFileSync(join(b, 'config.json'), '{}\n');
  writeFileSync(join(b, 'models.json'), '{"models":{}}\n');
  const sha = (f) => createHash('sha256').update(readFileSync(join(b, f))).digest('hex');
  const files = Object.fromEntries(BUNDLE_FILES.map((f) => [f, sha(f)]));
  writeFileSync(join(b, MANIFEST_FILE), JSON.stringify({ format: 1, kind: 'clo-move', bundleId: '0123456789abcdef', exportedAt: new Date().toISOString(), files }));
  writeFileSync(join(b, SUMS_FILE), manifestOf({ ...files, [MANIFEST_FILE]: sha(MANIFEST_FILE) }));
  return b;
}

test('verifyBundle: a whole bundle passes; a changed byte, a missing file, another format or kind is refused', () => {
  const b = bundleDir();
  assert.equal(verifyBundle(b).ok, true);
  const cases = [
    ['a changed byte', (d) => writeFileSync(join(d, 'config.json'), '{ }\n'), /config\.json 和 move\.json/],
    ['a missing file', (d) => rmSync(join(d, 'models.json')), /models\.json/],
    ['no sums', (d) => rmSync(join(d, SUMS_FILE)), /缺 SHA256SUMS/],
    ['format 2', (d) => { const m = JSON.parse(readFileSync(join(d, MANIFEST_FILE))); m.format = 2; writeFileSync(join(d, MANIFEST_FILE), JSON.stringify(m)); }, /不是 clo move export 做的迁移包/],
    ['another kind', (d) => { const m = JSON.parse(readFileSync(join(d, MANIFEST_FILE))); m.kind = 'other'; writeFileSync(join(d, MANIFEST_FILE), JSON.stringify(m)); }, /不是 clo move export 做的迁移包/],
    ['an edited manifest', (d) => { const m = JSON.parse(readFileSync(join(d, MANIFEST_FILE))); m.exportedAt = '2020-01-01T00:00:00.000Z'; writeFileSync(join(d, MANIFEST_FILE), JSON.stringify(m)); }, /move\.json 和 SHA256SUMS/],
  ];
  for (const [what, edit, re] of cases) {
    const d = bundleDir();
    edit(d);
    const v = verifyBundle(d);
    assert.equal(v.ok, false, what);
    assert.match(v.message, re, what);
  }
  assert.equal(verifyBundle(join(b, 'nowhere')).ok, false);
});

test('assertBundleDb: this schema and older pass; a newer one, leftover rows or a broken file are refused', () => {
  const b = bundleDir();
  const db = join(b, 'clo.db');
  assert.deepEqual(assertBundleDb(db, { maxVersion: SCHEMA_VERSION }), { userVersion: SCHEMA_VERSION, terminalClose: null });
  assert.equal(assertBundleDb(db, { maxVersion: SCHEMA_VERSION + 1 }).userVersion, SCHEMA_VERSION, 'an older bundle passes');
  assert.throws(() => assertBundleDb(db, { maxVersion: SCHEMA_VERSION - 1 }), /来自更新的版本/);
  const w = new DatabaseSync(db);
  w.prepare("INSERT INTO control(key, value, updated_at, updated_by) VALUES ('heartbeat_at', '1', 1, 't')").run();
  w.close();
  assert.throws(() => assertBundleDb(db), /连接租约、心跳或采集到的 ID/);
  writeFileSync(db, 'not a database at all, just some bytes that are long enough to look like a header of something');
  assert.throws(() => assertBundleDb(db), /损坏或不完整/);
});

test('movedOutState: none, only the file, only the row, both, an unreadable file, an unreadable db, no path', () => {
  const d = temp('state');
  const file = join(d, MOVED_OUT_FILE);
  const none = movedOutState({ file, readDb: () => null });
  assert.equal(none.latched, false, 'control: nothing');
  writeFileSync(file, LOCK);
  const byFile = movedOutState({ file, readDb: () => null });
  assert.deepEqual([byFile.latched, byFile.bundleId, byFile.sources], [true, '0123456789abcdef', ['file']]);
  rmSync(file);
  const byRow = movedOutState({ file, readDb: () => LOCK.trim() });
  assert.deepEqual([byRow.latched, byRow.bundleId, byRow.sources], [true, '0123456789abcdef', ['db']]);
  writeFileSync(file, LOCK);
  assert.deepEqual(movedOutState({ file, readDb: () => LOCK.trim() }).sources, ['file', 'db']);
  writeFileSync(file, 'garbage');
  const garbled = movedOutState({ file, readDb: () => null });
  assert.deepEqual([garbled.latched, garbled.bundleId], [true, null]);
  if (!IS_ROOT && process.platform !== 'win32') {
    writeFileSync(file, LOCK);
    chmodSync(file, 0o000);
    const unreadable = movedOutState({ file, readDb: () => null });
    assert.deepEqual([unreadable.latched, unreadable.sources], [true, ['file_unreadable']]);
    chmodSync(file, 0o600);
  }
  rmSync(file);
  const dbBroken = movedOutState({ file, readDb: () => { throw new Error('locked'); } });
  assert.deepEqual([dbBroken.latched, dbBroken.sources], [true, ['db_unreadable']]);
  assert.equal(movedOutState({ file: null, readDb: () => null }).latched, true, 'no path: fail closed');
});

test('the root file sits next to .runtime/, derived from the db path; movedOutAtRoot reads both copies without creating clo.db', () => {
  const root = temp('root');
  const db = join(root, '.runtime', 'clo', 'clo.db');
  assert.equal(rootOfDb(db), root);
  assert.equal(movedOutFileOf(db), join(root, MOVED_OUT_FILE));
  assert.equal(movedOutAtRoot(root).latched, false, 'control: a fresh checkout, no db');
  assert.equal(existsSync(db), false, 'no database created');
  mkdirSync(join(root, '.runtime', 'clo'), { recursive: true });
  const s = openStore(db);
  s.setControl(MOVED_OUT_CONTROL, LOCK.trim(), 'test');
  s.close();
  assert.equal(movedOutAtRoot(root).latched, true, 'the row alone: the file was deleted');
  // A clo.db that exists but is not a database: the Q0 tools must not take it as unlocked.
  rmSync(join(root, '.runtime'), { recursive: true, force: true });
  mkdirSync(join(root, '.runtime', 'clo'), { recursive: true });
  writeFileSync(db, 'this is not a sqlite file, and it is long enough to have a header of its own here');
  assert.deepEqual(movedOutAtRoot(root).sources, ['db_unreadable']);
  // An empty file is a database with no tables: no row.
  writeFileSync(db, '');
  assert.equal(movedOutAtRoot(root).latched, false);
});

test('the bundle format is the one layout 1 wrote: format 1, kind clo-move, three files; no layout decides it', () => {
  // v1.0.0-rc1 and -rc2 export exactly this, and an xdg install must take their bundles (design section 8). A change
  // here is a change of the contract between two installs, not a refactoring.
  assert.equal(BUNDLE_FORMAT, 1);
  assert.equal(BUNDLE_KIND, 'clo-move');
  assert.deepEqual([...BUNDLE_FILES], ['clo.db', 'config.json', 'models.json']);
  assert.deepEqual([MANIFEST_FILE, SUMS_FILE, IMPORTED_MARK], ['move.json', 'SHA256SUMS', 'move.imported.json']);
});

test('the place an import record names: the root in the plain layout; the runtime folder and config.json in the xdg layout; a layout 1 record reads as before', { skip: LINUX_ONLY }, () => {
  const t = bareTree('place');
  dirs.push(t.tmp);
  const xdg = resolvePaths({ HOME: t.home }, { repoRoot: t.repoRoot });
  assert.equal(xdg.layoutKind, 'xdg', 'positive control: the tree is an xdg install');
  assert.equal(importPlaceOf(xdg), join(t.home, '.local', 'state', 'clo-qq', 'runtime'));
  const plainRoot = temp('plain');
  const plain = resolvePaths({ CLO_TEST_ROOT: plainRoot });
  assert.equal(importPlaceOf(plain), plainRoot);
  // The registry is in the state directory, beside the runtime folder and never inside it: deleting what an import
  // landed does not delete the record of the import.
  const env = { HOME: t.home };
  const id = '0123456789abcdef';
  const reg = registryFile(env, id);
  assert.equal(reg, join(t.home, '.local', 'state', 'clo-qq', 'moves', `${id}.json`));
  assert.ok(!reg.startsWith(`${importPlaceOf(xdg)}/`));

  // An xdg record: still there while either the runtime folder or config.json exists.
  mkdirSync(join(t.home, '.local', 'state', 'clo-qq', 'moves'), { recursive: true });
  mkdirSync(importPlaceOf(xdg), { recursive: true });
  mkdirSync(xdg.configDir, { recursive: true });
  writeFileSync(xdg.configJson, '{}');
  writeFileSync(reg, JSON.stringify({ bundleId: id, root: importPlaceOf(xdg), config: xdg.configJson, at: '2026-12-01T00:00:00.000Z' }));
  const both = priorImport(env, null, id);
  assert.deepEqual([both.seen, both.root, both.config, both.done], [true, importPlaceOf(xdg), xdg.configJson, false]);
  assert.equal(importPlaceExists(both), true);
  rmSync(importPlaceOf(xdg), { recursive: true });
  assert.equal(importPlaceExists(priorImport(env, null, id)), true, 'config.json alone: the install could still start');
  mkdirSync(importPlaceOf(xdg));
  rmSync(xdg.configJson);
  assert.equal(importPlaceExists(priorImport(env, null, id)), true, 'the runtime folder alone');
  rmSync(importPlaceOf(xdg), { recursive: true });
  assert.equal(importPlaceExists(priorImport(env, null, id)), false, 'control: both gone');

  // A record as layout 1 wrote it (no config field): only its root counts, as before.
  writeFileSync(reg, JSON.stringify({ bundleId: id, root: plainRoot, at: '2026-12-01T00:00:00.000Z', done: true }));
  const old = priorImport(env, null, id);
  assert.deepEqual([old.root, old.config, old.done], [plainRoot, null, true]);
  assert.equal(importPlaceExists(old), true);
  rmSync(plainRoot, { recursive: true });
  assert.equal(importPlaceExists(old), false);
  // A config field in a record of another place is not taken over (the bundle's own mark and the registry disagree).
  const bundle = temp('bundle-mark');
  writeFileSync(join(bundle, IMPORTED_MARK), JSON.stringify({ bundleId: id, root: '/somewhere/else', config: xdg.configJson, at: 'x' }));
  assert.equal(priorImport(env, bundle, id).config, null);
});

test('the Q0 tools check the lock first, before they read .env', () => {
  for (const f of ['qq-listener.mjs', 'qq-send-probe.mjs']) {
    const text = readFileSync(join(ROOT, 'src', 'tools', f), 'utf8');
    const main = text.slice(text.indexOf('async function main()'));
    const check = main.indexOf('movedOutAtRoot(ROOT)');
    const env = main.indexOf("'.env'");
    assert.ok(check > 0 && env > 0, `${f}: positive control`);
    assert.ok(check < env, `${f}: the lock comes before .env`);
    assert.match(main.slice(check, env), /process\.exit\(2\)/, f);
  }
});

test('privacy lines: no mode claim on Windows, a warning for synced and network folders, a verify hint without sha256sum', () => {
  const win = bundlePrivacyLines({ platform: 'win32', out: 'C:\\Users\\me\\bundle' }).join('\n');
  assert.doesNotMatch(win, /0700|0600|sha256sum/);
  assert.match(win, /文件夹的权限决定/);
  assert.match(win, /clo move verify/);
  const linux = bundlePrivacyLines({ platform: 'linux', out: '/home/me/bundle' }).join('\n');
  assert.match(linux, /0700/, 'control: the Linux lines name the modes');
  assert.doesNotMatch(linux, /云同步/);
  for (const out of ['C:\\Users\\me\\OneDrive\\bundle', '\\\\server\\share\\bundle', '/home/me/Dropbox/b']) {
    assert.match(bundlePrivacyLines({ platform: out.startsWith('/') ? 'linux' : 'win32', out }).join('\n'), /云同步或网络共享/, out);
  }
});

// The bot itself: a locked directory is refused before the lease, so nothing is taken; without the lock the same site
// takes the lease and connects (control).
test('the bot refuses a moved-out directory (3, moved_out) before taking the lease, by each copy of the lock', async () => {
  const qq = await startMockQq();
  mocks.push(qq);
  const site = () => {
    const root = temp('bot');
    const db = join(root, '.runtime', 'clo', 'clo.db');
    mkdirSync(join(root, '.runtime', 'clo'), { recursive: true });
    const prompt = join(root, 'prompt.md');
    writeFileSync(prompt, 'P');
    const eff = makeEffective({ paths: { db, eventLog: join(root, 'events.jsonl'), systemPromptFile: prompt }, qq: { apiBaseUrl: qq.base, tokenBaseUrl: qq.base }, openrouter: { baseUrl: `${qq.base}/none` } });
    eff.runtime = 'own';
    writeFileSync(join(root, 'effective.json'), JSON.stringify(eff));
    return { root, db, env: { CLO_EFFECTIVE_PATH: join(root, 'effective.json'), CLO_QQ_APP_ID: eff.qq.appId, CLO_QQ_APP_SECRET: 'FAKE-SECRET', OPENROUTER_API_KEY: 'FAKE-KEY' } };
  };
  const peek = (s, fn) => {
    const store = openStore(s.db);
    try {
      return fn(store);
    } finally {
      store.close();
    }
  };
  const byRow = site();
  peek(byRow, (store) => store.setControl(MOVED_OUT_CONTROL, LOCK.trim(), 'test'));
  assert.deepEqual(await runBot({ env: byRow.env }), { code: EXIT.refused, reason: 'moved_out' });
  peek(byRow, (store) => {
    assert.equal(store.getControl(CONSUMER_LEASE_KEY), null, 'no lease taken');
    assert.equal(checkMovedOut({ store, dbPath: byRow.db }).latched, true);
  });
  const byFile = site();
  writeFileSync(join(byFile.root, MOVED_OUT_FILE), LOCK);
  assert.deepEqual(await runBot({ env: byFile.env }), { code: EXIT.refused, reason: 'moved_out' });
  // The third copy alone: the field in the root's config.json, with no row and no root file.
  const byConfig = site();
  writeFileSync(join(byConfig.root, 'config.json'), JSON.stringify({ movedOut: JSON.parse(LOCK) }));
  assert.deepEqual(await runBot({ env: byConfig.env }), { code: EXIT.refused, reason: 'moved_out' });
  peek(byConfig, (store) => {
    assert.equal(store.getControl(CONSUMER_LEASE_KEY), null, 'no lease taken');
    assert.deepEqual(checkMovedOut({ store, dbPath: byConfig.db }).sources, ['config']);
  });
  assert.equal(qq.opened(), 0, 'no connection');

  // Control: the same site with no lock connects and holds the lease.
  const free = site();
  const ctl = new AbortController();
  const run = runBot({ env: free.env, signal: ctl.signal });
  const end = Date.now() + 15000;
  while (qq.identifies.length < 1) {
    if (Date.now() > end) assert.fail('no identify');
    await new Promise((r) => setTimeout(r, 20));
  }
  peek(free, (store) => assert.ok(store.getControl(CONSUMER_LEASE_KEY)));
  ctl.abort();
  assert.deepEqual(await run, { code: EXIT.ok, reason: 'stopped' });
});
