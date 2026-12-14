// clo move export / import / cancel / show / verify through the console, in-process against temp roots, and the
// moved-out lock at every start path: clo start, run, install, mode live, the bot itself and doctor. Nothing reaches a
// network, and no real .env is read: each root has its own fake one.
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { IMPORTED_MARK, MANIFEST_FILE, STALE_MS, TRANSIENT_CONTROL_KEYS, VOIDED_MARK } from '../../src/cli/move.mjs';
import { CONSUMER_LEASE_KEY } from '../../src/clo-plugin/lib/channels/qq/lease.js';
import { MOVED_IN_CONTROL, MOVED_OUT_CONTROL, MOVED_OUT_FILE } from '../../src/clo-plugin/lib/core/moved.js';
import { APP_ID, clo, configOf, dbOf, effectiveOf, enabledConfig, FAKE_KEY, FAKE_SECRET, GROUP_ID, makeRoot, OWNER_ID, readJson, withDb } from './_cli-helper.mjs';

const roots = [];
after(() => roots.forEach((r) => r.cleanup()));
const IS_ROOT = process.getuid?.() === 0;
// Export, cancel and verify run in a dev checkout, Windows too. Import runs in the server layout, which the console
// refuses anywhere but Linux (exit 78), so the import halves run there only.
const LINUX_ONLY = process.platform === 'linux' ? false : 'Linux only: the server layout';

// A dev root that has run: clo.db with a ledger row, the leftovers a real one keeps, a hard-cap-free openclaw config.
function devRoot(label, { mutate } = {}) {
  const cfg = enabledConfig();
  cfg.acks = { q0Recorded: true, d3: 'test-only decision', identityConfirmedAppId: APP_ID };
  cfg.qq.groups[GROUP_ID].noticeGiven = true;
  mutate?.(cfg);
  const r = makeRoot(label, cfg);
  roots.push(r);
  mkdirSync(join(r.root, '.runtime', 'clo'), { recursive: true });
  withDb(r.root, (store) => {
    store.setControl('global_paused', '1', 'test');
    store.q("INSERT INTO discovery(group_id, member_id, first_seen, last_seen, count) VALUES ('RAWGROUPID-CANARY', 'RAWMEMBER-CANARY', 1, 1, 1)").run();
  });
  return r;
}

const serverEnv = (home, extra = {}) => ({ CLO_TEST_LAYOUT: 'server', HOME: home, ...extra });

function serverRoot(label) {
  const r = makeRoot(label, null);
  roots.push(r);
  // A fresh release: no config.json, no clo.db. makeRoot wrote a .env; the user writes theirs after the import.
  rmSync(join(r.root, '.env'));
  const home = join(r.base, 'home');
  mkdirSync(home, { recursive: true });
  return { ...r, home, cli: (argv, opts = {}) => clo(r.root, argv, { ...opts, env: serverEnv(home, opts.env) }) };
}

const outDir = (r, name = 'bundle') => join(r.base, name);

test('export refuses each unsafe state, and each control without that one condition passes', async () => {
  // No --out, an existing --out, an --out inside the root.
  const r = devRoot('exp-refuse');
  assert.match((await clo(r.root, ['move', 'export'])).err, /要写 --out/);
  mkdirSync(join(r.base, 'there'));
  assert.match((await clo(r.root, ['move', 'export', '--out', join(r.base, 'there')])).err, /已经存在/);
  assert.match((await clo(r.root, ['move', 'export', '--out', join(r.root, 'inside')])).err, /不能放在这个目录里面/);
  assert.match((await clo(r.root, ['move', 'export', '--out', join(r.root, '.runtime', 'x')])).err, /不能放在这个目录里面/);
  // live.
  const live = { ...configOf(r.root), mode: 'live' };
  writeFileSync(join(r.root, 'config.json'), JSON.stringify(live));
  const inLive = await clo(r.root, ['move', 'export', '--out', outDir(r, 'b1')]);
  assert.equal(inLive.code, 1);
  assert.match(inLive.err, /先 clo mode dry-run/);
  assert.equal(existsSync(join(r.root, MOVED_OUT_FILE)), false, 'nothing written');
  writeFileSync(join(r.root, 'config.json'), JSON.stringify({ ...live, mode: 'dry-run' }));
  // A fresh untracked lease and a fresh heartbeat.
  withDb(r.root, (store) => store.setControl(CONSUMER_LEASE_KEY, `${process.pid}:other`, 'test'));
  const leased = await clo(r.root, ['move', 'export', '--out', outDir(r, 'b2')]);
  assert.equal(leased.code, 1);
  assert.match(leased.err, /连接租约或新鲜的心跳/);
  withDb(r.root, (store) => store.delControl(CONSUMER_LEASE_KEY));
  withDb(r.root, (store) => store.setControl('heartbeat_at', Date.now(), 'test'));
  const beating = await clo(r.root, ['move', 'export', '--out', outDir(r, 'b3')]);
  assert.match(beating.err, /连接租约或新鲜的心跳/);
  assert.equal(existsSync(outDir(r, 'b3')), false);
  // An old heartbeat is not fresh.
  withDb(r.root, (store) => store.setControl('heartbeat_at', Date.now() - 10 * 60000, 'test'));
  // A PID record of a process that runs (this test process, recorded as the bot).
  mkdirSync(join(r.root, '.runtime', 'pids'), { recursive: true });
  const { processInfo, digestOf } = await import('../../src/cli/lifecycle.mjs');
  const info = processInfo(process.pid);
  writeFileSync(join(r.root, '.runtime', 'pids', 'gateway.json'), JSON.stringify({ pid: process.pid, startTime: info.startTime, commandDigest: digestOf(info.commandLine), port: null, runtime: 'own' }));
  const running = await clo(r.root, ['move', 'export', '--out', outDir(r, 'b4')]);
  assert.equal(running.code, 1);
  assert.match(running.err, /还在运行/);
  rmSync(join(r.root, '.runtime', 'pids', 'gateway.json'));
  // The start lock held by a live process.
  writeFileSync(join(r.root, '.runtime', 'pids', 'start.lock'), JSON.stringify({ pid: process.pid, startTime: info.startTime }));
  const locked = await clo(r.root, ['move', 'export', '--out', outDir(r, 'b5')]);
  assert.equal(locked.code, 1);
  assert.equal(existsSync(join(r.root, MOVED_OUT_FILE)), false);
  rmSync(join(r.root, '.runtime', 'pids', 'start.lock'));
  // Control: with every condition gone, the export goes through.
  const ok = await clo(r.root, ['move', 'export', '--out', outDir(r, 'b6')]);
  assert.equal(ok.code, 0, ok.err);
  // A second export while locked.
  const again = await clo(r.root, ['move', 'export', '--out', outDir(r, 'b7')]);
  assert.equal(again.code, 1);
  assert.match(again.err, /已经迁出过/);
});

test('a root that never ran has nothing to move', async () => {
  const r = makeRoot('exp-nodb', enabledConfig());
  roots.push(r);
  const res = await clo(r.root, ['move', 'export', '--out', outDir(r)]);
  assert.equal(res.code, 1);
  assert.match(res.err, /还没有 clo\.db/);
  assert.equal(existsSync(join(r.root, MOVED_OUT_FILE)), false);
});

test('after export: start, run, install and mode live refuse with the bundle id; stop, status, doctor, uninstall and mode dry-run still work', async () => {
  const r = devRoot('exp-lock');
  // Control first: before the export, start gets past the lock check to a later one (no QQ secret in this .env), and
  // status has no moved-out line.
  const statusBefore = await clo(r.root, ['status']);
  assert.equal(statusBefore.code, 0, statusBefore.err);
  assert.doesNotMatch(statusBefore.out, /迁出|迁入/);
  writeFileSync(join(r.root, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_CHAT_API_KEY=${FAKE_KEY}\n`, { mode: 0o600 });
  const before = await clo(r.root, ['start']);
  assert.equal(before.code, 1);
  assert.doesNotMatch(before.err, /已经迁出/);
  assert.match(before.err, /CLO_TEST_NODE_IMPORT/, 'the next check after the lock refused instead');
  writeFileSync(join(r.root, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nCLO_CHAT_API_KEY=${FAKE_KEY}\n`, { mode: 0o600 });

  const ex = await clo(r.root, ['move', 'export', '--out', outDir(r)]);
  assert.equal(ex.code, 0, ex.err);
  const id = /已导出迁移包 ([0-9a-f]{16})/.exec(ex.out)[1];
  const file = readJson(join(r.root, MOVED_OUT_FILE));
  assert.equal(file.bundleId, id);
  withDb(r.root, (store) => assert.equal(JSON.parse(store.getControl(MOVED_OUT_CONTROL)).bundleId, id));

  // Each says what it does not do here, in its own words.
  for (const [argv, refused] of [[['start'], /这里不启动/], [['mode', 'live'], /这里不能切到 live/], [['install'], /这里不装服务单元/]]) {
    const res = await clo(r.root, argv);
    assert.equal(res.code, 1, argv.join(' '));
    assert.match(res.err, /已经迁出/, argv.join(' '));
    assert.ok(res.err.includes(id), argv.join(' '));
    assert.match(res.err, refused, argv.join(' '));
    if (argv[0] !== 'start') assert.doesNotMatch(res.err, /这里不启动/, argv.join(' '));
  }
  // clo run in the server layout: 78, never restarted. The clock wait is skipped by an unreadable timedatectl.
  const run = await clo(r.root, ['run'], { env: { CLO_TEST_LAYOUT: 'server', PATH: '/nonexistent' } });
  if (process.platform === 'linux') {
    assert.equal(run.code, 78, run.err);
    assert.match(run.err, /已经迁出/);
  }
  // What still works.
  assert.equal((await clo(r.root, ['stop'])).code, 0);
  const status = await clo(r.root, ['status']);
  assert.equal(status.code, 0);
  assert.match(status.out, new RegExp(`迁出：这个目录已经迁出（迁移包 ${id}，`));
  assert.match(status.out, new RegExp(`clo move cancel ${id} --confirm --bundle`));
  assert.doesNotMatch(status.out, /三份锁不一致/, 'all three copies agree');
  assert.equal(JSON.parse((await clo(r.root, ['status', '--json'])).out).movedOut.bundleId, id);
  assert.equal((await clo(r.root, ['mode', 'dry-run'])).code, 0);
  if (process.platform === 'linux') {
    const xdg = join(r.base, 'xdg');
    mkdirSync(xdg);
    writeFileSync(join(xdg, 'bus'), '');
    const un = await clo(r.root, ['uninstall'], { env: { CLO_TEST_LAYOUT: 'server', CLO_TEST_UID: '1000', HOME: join(r.base, 'home'), XDG_RUNTIME_DIR: xdg } });
    assert.equal(un.code, 0, un.err);
    assert.match(un.out, /没有安装/);
  }
  const doctor = await clo(r.root, ['doctor', '--json']);
  const report = JSON.parse(doctor.out);
  const moved = report.checks.find((c) => c.id === 'moved_out');
  assert.equal(moved.ok, false);
  assert.ok(moved.detail.includes(id));
  const show = await clo(r.root, ['move', 'show']);
  assert.match(show.out, new RegExp(`迁出：${id}`));
  assert.match(show.out, /迁入：无/);
});

test('each copy of the lock alone still locks; an unreadable file fails closed', async () => {
  const r = devRoot('exp-copies');
  const ex = await clo(r.root, ['move', 'export', '--out', outDir(r)]);
  assert.equal(ex.code, 0, ex.err);
  const text = readFileSync(join(r.root, MOVED_OUT_FILE), 'utf8');
  const lockedCfg = configOf(r.root);
  assert.equal(lockedCfg.movedOut.bundleId, JSON.parse(text).bundleId, 'the third copy is in config.json');
  const { movedOut: _drop, ...plainCfg } = lockedCfg;
  const writeCfg = (c) => writeFileSync(join(r.root, 'config.json'), `${JSON.stringify(c, null, 2)}\n`);
  // Show: all three copies agree.
  assert.doesNotMatch((await clo(r.root, ['move', 'show'])).out, /不一致/);
  // Only the db row.
  rmSync(join(r.root, MOVED_OUT_FILE));
  writeCfg(plainCfg);
  assert.match((await clo(r.root, ['start'])).err, /已经迁出/);
  assert.match((await clo(r.root, ['move', 'show'])).out, /三份锁不一致/);
  const dbOnly = (await clo(r.root, ['status'])).out;
  assert.match(dbOnly, /迁出：这个目录已经迁出/);
  assert.match(dbOnly, /三份锁不一致（看到的：clo\.db）/);
  assert.match(dbOnly, /只剩 clo\.db 这一份/);
  // Only the file: clo.db deleted, and then .runtime/ as a whole.
  writeFileSync(join(r.root, MOVED_OUT_FILE), text);
  rmSync(join(r.root, '.runtime'), { recursive: true, force: true });
  assert.match((await clo(r.root, ['start'])).err, /已经迁出/);
  // Only config.json: what a cleanup of every ignored file but .env and config.json leaves (git clean -fdX with those
  // two kept). Doctor reports it too.
  rmSync(join(r.root, MOVED_OUT_FILE));
  writeCfg(lockedCfg);
  assert.match((await clo(r.root, ['start'])).err, /已经迁出/);
  const doc = JSON.parse((await clo(r.root, ['doctor', '--json'])).out).checks.find((c) => c.id === 'moved_out');
  assert.equal(doc.ok, false);
  assert.match((await clo(r.root, ['status'])).out, /只剩 config\.json 这一份：它也删了，这个目录就不再锁住/);
  // A malformed field fails closed too.
  writeCfg({ ...plainCfg, movedOut: { bundleId: 'nope' } });
  assert.match((await clo(r.root, ['start'])).err, /迁出锁，但锁的内容读不出来/);
  assert.match((await clo(r.root, ['status'])).out, /迁出：有迁出锁，但锁的内容读不出来（config\.json（读不出来））/);
  writeCfg(plainCfg);
  writeFileSync(join(r.root, MOVED_OUT_FILE), text);
  if (!IS_ROOT && process.platform !== 'win32') {
    chmodSync(join(r.root, MOVED_OUT_FILE), 0o000);
    const unreadable = await clo(r.root, ['start']);
    assert.match(unreadable.err, /迁出锁，但锁的内容读不出来/);
    const cancel = await clo(r.root, ['move', 'cancel', JSON.parse(text).bundleId, '--confirm', '--bundle-gone']);
    assert.equal(cancel.code, 1);
    assert.match(cancel.err, /读不出来，没有撤销/);
    chmodSync(join(r.root, MOVED_OUT_FILE), 0o600);
  }
  // Control: with all three copies gone, start gets past the lock.
  rmSync(join(r.root, MOVED_OUT_FILE));
  assert.equal(Object.hasOwn(configOf(r.root), 'movedOut'), false);
  const free = await clo(r.root, ['start']);
  assert.doesNotMatch(free.err, /迁出/);
  assert.match(free.err, /CLO_TEST_NODE_IMPORT/);
});

test('cancel: wrong id, no --confirm refuse; the right one removes both copies and voids the bundle named', async () => {
  const r = devRoot('cancel');
  const ex = await clo(r.root, ['move', 'export', '--out', outDir(r)]);
  const id = /已导出迁移包 ([0-9a-f]{16})/.exec(ex.out)[1];
  assert.match((await clo(r.root, ['move', 'cancel', '0000000000000000', '--confirm'])).err, /编号不对/);
  assert.match((await clo(r.root, ['move', 'cancel', id, '--bundle', outDir(r)])).err, /--confirm/);
  // Neither --bundle nor --bundle-gone.
  const bare = await clo(r.root, ['move', 'cancel', id, '--confirm']);
  assert.equal(bare.code, 1);
  assert.match(bare.err, /要写 --bundle <包目录>.*--bundle-gone/);
  assert.match((await clo(r.root, ['move', 'cancel', id, '--confirm', '--bundle', r.base])).err, /不是迁移包/);
  // A lock older than a day needs --stale-ok (now moved forward); the confirm text says another machine is not seen.
  const later = () => Date.now() + STALE_MS + 3600000;
  const stale = await clo(r.root, ['move', 'cancel', id, '--confirm', '--bundle', outDir(r)], { now: later });
  assert.equal(stale.code, 1);
  assert.match(stale.err, /小时前加的.*--stale-ok/);
  assert.equal(existsSync(join(outDir(r), VOIDED_MARK)), false, 'a refused cancel voids nothing');
  assert.ok(existsSync(join(r.root, MOVED_OUT_FILE)), 'still locked after the refusals');
  const ok = await clo(r.root, ['move', 'cancel', id, '--confirm', '--bundle', outDir(r)]);
  assert.equal(ok.code, 0, ok.err);
  assert.match(ok.out, /已撤销迁出锁/);
  assert.match(ok.out, /查不到别的机器上的导入/);
  assert.equal(existsSync(join(r.root, MOVED_OUT_FILE)), false);
  assert.equal(Object.hasOwn(configOf(r.root), 'movedOut'), false, 'the config.json copy is gone');
  withDb(r.root, (store) => assert.equal(store.getControl(MOVED_OUT_CONTROL), null));
  assert.ok(existsSync(join(outDir(r), VOIDED_MARK)));
  const reopened = await clo(r.root, ['start']);
  assert.doesNotMatch(reopened.err, /迁出/, 'start gets past the lock again');
  assert.match(reopened.err, /CLO_TEST_NODE_IMPORT/);
  assert.match((await clo(r.root, ['move', 'cancel', id, '--confirm', '--bundle-gone'])).err, /没有迁出锁/);
});

test('a voided bundle never imports', { skip: LINUX_ONLY }, async () => {
  const r = devRoot('cancel-void');
  const ex = await clo(r.root, ['move', 'export', '--out', outDir(r)]);
  const id = /已导出迁移包 ([0-9a-f]{16})/.exec(ex.out)[1];
  const ok = await clo(r.root, ['move', 'cancel', id, '--confirm', '--bundle', outDir(r)]);
  assert.equal(ok.code, 0, ok.err);
  assert.ok(existsSync(join(outDir(r), VOIDED_MARK)), 'control: the bundle is voided');
  const s = serverRoot('cancel-srv');
  const imp = await s.cli(['move', 'import', outDir(r)]);
  assert.equal(imp.code, 1);
  assert.match(imp.err, /作废/);
  assert.equal(existsSync(dbOf(s.root)), false);
});

test('export: a config naming the removed runtime exports nothing; a good one writes the five files; the dev layout refuses import', async () => {
  // A config that still names the removed runtime is not a valid config, so nothing is exported from it.
  const old = devRoot('imp-old', { mutate: (cfg) => { cfg.runtime = 'openclaw'; } });
  const refused = await clo(old.root, ['move', 'export', '--out', outDir(old)]);
  assert.equal(refused.code, 1);
  // The refusal says exactly what to change, and that export does not change it (owner, 2026-12-14, item 6).
  for (const part of ['"runtime": "openclaw"', '不替你改它', '改成 "runtime": "own"', '整行删掉', 'clo apply', '再重新运行 clo move export']) assert.ok(refused.err.includes(part), part);
  assert.equal(existsSync(outDir(old)), false, 'nothing was written');
  assert.equal(JSON.parse(readFileSync(join(old.root, 'config.json'), 'utf8')).runtime, 'openclaw', 'config.json was not rewritten');
  const r = devRoot('exp-dev');
  const ex = await clo(r.root, ['move', 'export', '--out', outDir(r)]);
  assert.equal(ex.code, 0, ex.err);
  assert.match(ex.out, /已导出迁移包 [0-9a-f]{16}/);
  const b = outDir(r);
  assert.deepEqual(readdirSync(b).sort(), ['SHA256SUMS', 'clo.db', 'config.json', 'models.json', 'move.json']);
  // The dev layout refuses an import; the server layout is the control in the next test.
  const dev = await clo(r.root, ['move', 'import', b]);
  assert.equal(dev.code, 1);
  assert.match(dev.err, /只能在服务器版发布目录里做/);
  assert.equal(existsSync(join(b, IMPORTED_MARK)), false, 'a refused import does not consume the bundle');
});

test('import: only into a fresh server release; a tampered, newer or dirty bundle is refused; a good one lands in dry-run', { skip: LINUX_ONLY }, async () => {
  const r = devRoot('imp');
  withDb(r.root, (store) => {
    store.markNotice(store.key(GROUP_ID), { chat: 'openrouter', search: 'none' });
    store.markMemberNoticed(store.key(GROUP_ID), GROUP_ID, OWNER_ID);
  });
  assert.notEqual(withDb(r.root, (store) => store.noticeOf(store.key(GROUP_ID))), null, 'positive control: a /clo notice record to carry');
  const ex = await clo(r.root, ['move', 'export', '--out', outDir(r)]);
  assert.equal(ex.code, 0, ex.err);
  const id = /已导出迁移包 ([0-9a-f]{16})/.exec(ex.out)[1];
  const b = outDir(r);
  assert.deepEqual(readdirSync(b).sort(), ['SHA256SUMS', 'clo.db', 'config.json', 'models.json', 'move.json']);

  // The dev layout refuses; the server layout is the control below.
  const dev = await clo(r.root, ['move', 'import', b]);
  assert.match(dev.err, /只能在服务器版发布目录里做/);

  // A root that already has a config.json, or a clo.db.
  const s0 = serverRoot('imp-has');
  writeFileSync(join(s0.root, 'config.json'), '{}');
  assert.match((await s0.cli(['move', 'import', b])).err, /这里已经有 config\.json/);
  rmSync(join(s0.root, 'config.json'));
  mkdirSync(join(s0.root, '.runtime', 'clo'), { recursive: true });
  writeFileSync(dbOf(s0.root), '');
  assert.match((await s0.cli(['move', 'import', b])).err, /clo\.db/);

  // A tampered copy: one byte of the config.
  const t = join(r.base, 'tampered');
  mkdirSync(t);
  for (const f of readdirSync(b)) writeFileSync(join(t, f), readFileSync(join(b, f)));
  writeFileSync(join(t, 'config.json'), readFileSync(join(t, 'config.json'), 'utf8').replace('dry-run', 'dry_run'));
  const s1 = serverRoot('imp-tamper');
  const tampered = await s1.cli(['move', 'import', t]);
  assert.equal(tampered.code, 1);
  assert.match(tampered.err, /config\.json 和 move\.json 记的校验值不一致/);
  assert.equal(existsSync(join(t, IMPORTED_MARK)), false, 'a refused bundle is not consumed');

  // The good one, in a fresh server root.
  const s = serverRoot('imp-ok');
  const imp = await s.cli(['move', 'import', b]);
  assert.equal(imp.code, 0, imp.err);
  assert.match(imp.out, new RegExp(`已导入迁移包 ${id}`));
  const cfg = configOf(s.root);
  assert.equal(cfg.mode, 'dry-run');
  assert.equal(cfg.runtime, 'own');
  assert.equal(cfg.qq.groups[GROUP_ID].noticeGiven, false);
  assert.equal(cfg.acks.d3, '');
  assert.equal(cfg.acks.identityConfirmedAppId, '');
  assert.equal(cfg.acks.q0Recorded, true, 'Q0 is kept');
  assert.equal(effectiveOf(s.root).mode, 'dry-run');
  withDb(s.root, (store) => {
    assert.equal(store.getControl('global_paused'), '1', 'a pause travels');
    assert.equal(JSON.parse(store.getControl(MOVED_IN_CONTROL)).bundleId, id);
    assert.equal(store.q('SELECT COUNT(*) AS n FROM discovery').get().n, 0);
    assert.equal(store.noticeOf(store.key(GROUP_ID)), null, 'the /clo notice record is cleared with the notices');
    assert.equal(store.q('SELECT COUNT(*) AS n FROM notice_members').get().n, 0);
    for (const k of TRANSIENT_CONTROL_KEYS.filter((x) => x !== MOVED_IN_CONTROL)) assert.equal(store.getControl(k), null, k);
  });
  const show = await s.cli(['move', 'show']);
  assert.match(show.out, new RegExp(`迁入：${id}`));
  assert.match(show.out, /迁出：无/);
  assert.ok(existsSync(join(b, IMPORTED_MARK)), 'the bundle is marked used');
  assert.ok(existsSync(join(s.home, '.local', 'state', 'clo-qq', 'moves', `${id}.json`)), 'and recorded for this user');
  const status = await s.cli(['status']);
  assert.equal(status.code, 0, status.err);
  assert.match(status.out, new RegExp(`迁入：从迁移包 ${id} 导入（`));
  assert.doesNotMatch(status.out, /迁出：/, 'an imported root is not locked');
  assert.match(status.out, /身份已确认：否/);
  assert.match(status.out, /D3：未记录/);

  // The same bundle into a second fresh root: refused, and again with a wrong --again-from.
  const s2 = { ...serverRoot('imp-second') };
  const second = await clo(s2.root, ['move', 'import', b], { env: serverEnv(s.home) });
  assert.equal(second.code, 1);
  assert.match(second.err, /已经导入过/);
  assert.match((await clo(s2.root, ['move', 'import', b, '--again-from', s.root], { env: serverEnv(s.home) })).err, /已经做完/);
  // That import finished: even with its root gone, the bundle never imports again, and the old directory may not cancel
  // (the finished root's state is newer than either). The half-done control is the next test.
  const cancelWhile = await clo(r.root, ['move', 'cancel', id, '--confirm', '--bundle', b]);
  assert.equal(cancelWhile.code, 1);
  assert.match(cancelWhile.err, /已经导入到/);
  rmSync(s.root, { recursive: true, force: true });
  const replaced = await clo(s2.root, ['move', 'import', b, '--again-from', s.root], { env: serverEnv(s.home) });
  assert.equal(replaced.code, 1);
  assert.match(replaced.err, /导入已经做完|已经做完/);
  assert.equal(existsSync(dbOf(s2.root)), false);
  // The finished mark is in the bundle copy, so cancel refuses with the root deleted, through --bundle alone (no
  // registry under this HOME for the dev side) ...
  const cancel = await clo(r.root, ['move', 'cancel', id, '--confirm', '--bundle', b]);
  assert.equal(cancel.code, 1);
  assert.match(cancel.err, /导入做完了/);
  // ... and through the registry alone, with a bundle copy that has no mark (a copy left on the old machine).
  const copy = join(r.base, 'copy');
  mkdirSync(copy);
  for (const f of readdirSync(b).filter((n) => n !== IMPORTED_MARK)) writeFileSync(join(copy, f), readFileSync(join(b, f)));
  const viaReg = await clo(r.root, ['move', 'cancel', id, '--confirm', '--bundle', copy], { env: { HOME: s.home } });
  assert.equal(viaReg.code, 1);
  assert.match(viaReg.err, /导入做完了/);
  assert.ok(existsSync(join(r.root, MOVED_OUT_FILE)), 'still locked');
});

test('an import that did not finish can be redone with --again-from once its root is gone; a finished one cannot', { skip: LINUX_ONLY }, async () => {
  const { cmdMove } = await import('../../src/cli/move.mjs');
  const { makeContext } = await import('../../src/cli/common.mjs');
  const { testEnv } = await import('./_cli-helper.mjs');
  const r = devRoot('imp-half');
  const ex = await clo(r.root, ['move', 'export', '--out', outDir(r)]);
  assert.equal(ex.code, 0, ex.err);
  const id = /已导出迁移包 ([0-9a-f]{16})/.exec(ex.out)[1];
  const b = outDir(r);
  const s = serverRoot('imp-half-1');
  // The first import fails at its last step.
  const ctx = makeContext({ env: testEnv(s.root, serverEnv(s.home)), stdout: { write() {} }, stderr: { write() {} }, fetch: () => { throw new Error('no network'); } });
  const deps = { untrackedBot: () => null, systemdOwnsBot: () => false, serviceRefusal: () => null, movedMessage: () => 'locked', apply: () => { throw new Error('injected'); } };
  await assert.rejects(cmdMove(ctx, { positional: ['import', b], flags: {} }, deps), /导入没做完.*--again-from/);
  const mark = readJson(join(b, IMPORTED_MARK));
  assert.equal(mark.done, undefined, 'marked used, not done');
  assert.equal(readJson(join(s.home, '.local', 'state', 'clo-qq', 'moves', `${id}.json`)).done, undefined);
  assert.match((await clo(r.root, ['move', 'verify', b])).out, /没有记下做完/);
  // Refusals while the half-done root is there, or with the wrong root named.
  const s2 = serverRoot('imp-half-2');
  assert.match((await clo(s2.root, ['move', 'import', b], { env: serverEnv(s.home) })).err, /--again-from/);
  assert.match((await clo(s2.root, ['move', 'import', b, '--again-from', s2.root], { env: serverEnv(s.home) })).err, /不是第一次导入的目录/);
  assert.match((await clo(s2.root, ['move', 'import', b, '--again-from', s.root], { env: serverEnv(s.home) })).err, /第一次导入的目录还在/);
  // Control: the half-done root deleted, --again-from imports.
  rmSync(s.root, { recursive: true, force: true });
  const again = await clo(s2.root, ['move', 'import', b, '--again-from', s.root], { env: serverEnv(s.home) });
  assert.equal(again.code, 0, again.err);
  assert.equal(readJson(join(b, IMPORTED_MARK)).done, true, 'done once it finished');
  assert.equal(readJson(join(s.home, '.local', 'state', 'clo-qq', 'moves', `${id}.json`)).done, true);
  assert.match((await clo(r.root, ['move', 'verify', b])).out, /导入做完了/);
  // The finished one, deleted: refused.
  rmSync(s2.root, { recursive: true, force: true });
  const s3 = serverRoot('imp-half-3');
  const third = await clo(s3.root, ['move', 'import', b, '--again-from', s2.root], { env: serverEnv(s.home) });
  assert.equal(third.code, 1);
  assert.match(third.err, /已经做完/);
  assert.equal(existsSync(dbOf(s3.root)), false);
});

test('cancel after a half-done import whose root is gone is allowed; with that root still there it is not', async () => {
  const { cmdMove } = await import('../../src/cli/move.mjs');
  const { makeContext } = await import('../../src/cli/common.mjs');
  const { testEnv } = await import('./_cli-helper.mjs');
  const r = devRoot('cancel-half');
  const ex = await clo(r.root, ['move', 'export', '--out', outDir(r)]);
  const id = /已导出迁移包 ([0-9a-f]{16})/.exec(ex.out)[1];
  const s = serverRoot('cancel-half-srv');
  const ctx = makeContext({ env: testEnv(s.root, serverEnv(s.home)), stdout: { write() {} }, stderr: { write() {} }, fetch: () => { throw new Error('no network'); } });
  const deps = { untrackedBot: () => null, systemdOwnsBot: () => false, serviceRefusal: () => null, movedMessage: () => 'locked', apply: () => { throw new Error('injected'); } };
  await assert.rejects(cmdMove(ctx, { positional: ['import', outDir(r)], flags: {} }, deps), /导入没做完/);
  const there = await clo(r.root, ['move', 'cancel', id, '--confirm', '--bundle', outDir(r)]);
  assert.equal(there.code, 1);
  assert.match(there.err, /那个目录还在/);
  rmSync(s.root, { recursive: true, force: true });
  const ok = await clo(r.root, ['move', 'cancel', id, '--confirm', '--bundle', outDir(r)]);
  assert.equal(ok.code, 0, ok.err);
  assert.ok(existsSync(join(outDir(r), VOIDED_MARK)));
});

test('import checks the db: a newer schema, leftover lease rows, and a stale bundle without --stale-ok', { skip: LINUX_ONLY }, async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { createHash } = await import('node:crypto');
  const r = devRoot('imp-db');
  const ex = await clo(r.root, ['move', 'export', '--out', outDir(r)]);
  assert.equal(ex.code, 0, ex.err);
  const b = outDir(r);
  // Rewrites a copy's db and its two sums, as an editor of the bundle would, so only the db checks can catch it.
  const variant = (name, edit) => {
    const d = join(r.base, name);
    mkdirSync(d);
    for (const f of readdirSync(b)) writeFileSync(join(d, f), readFileSync(join(b, f)));
    const db = new DatabaseSync(join(d, 'clo.db'));
    edit(db);
    db.close();
    const sha = (f) => createHash('sha256').update(readFileSync(join(d, f))).digest('hex');
    const m = readJson(join(d, MANIFEST_FILE));
    m.files['clo.db'] = sha('clo.db');
    edit.manifest?.(m);
    writeFileSync(join(d, MANIFEST_FILE), JSON.stringify(m));
    writeFileSync(join(d, 'SHA256SUMS'), ['clo.db', 'config.json', 'models.json', MANIFEST_FILE].sort().map((f) => `${sha(f)}  ${f}`).join('\n') + '\n');
    return d;
  };
  const newer = variant('newer', (db) => db.exec('PRAGMA user_version=99'));
  assert.match((await serverRoot('imp-newer').cli(['move', 'import', newer])).err, /数据库版本 99/);
  const leased = variant('leased', (db) => db.prepare("INSERT INTO control(key, value, updated_at, updated_by) VALUES ('bot_consumer', '1:x', 1, 't')").run());
  assert.match((await serverRoot('imp-leased').cli(['move', 'import', leased])).err, /连接租约、心跳或采集到的 ID/);
  const raw = variant('raw', (db) => db.prepare("INSERT INTO discovery(group_id, member_id, first_seen, last_seen, count) VALUES ('G', 'M', 1, 1, 1)").run());
  assert.match((await serverRoot('imp-raw').cli(['move', 'import', raw])).err, /连接租约、心跳或采集到的 ID/);
  const oldEdit = () => {};
  oldEdit.manifest = (m) => { m.exportedAt = new Date(Date.now() - STALE_MS - 3600000).toISOString(); };
  const old = variant('old', oldEdit);
  const sOld = serverRoot('imp-old');
  const stale = await sOld.cli(['move', 'import', old]);
  assert.equal(stale.code, 1);
  assert.match(stale.err, /小时前导出的.*--stale-ok/);
  // Control: the same bundle with --stale-ok.
  const okStale = await sOld.cli(['move', 'import', old, '--stale-ok']);
  assert.equal(okStale.code, 0, okStale.err);
  // Dated in the future (more than 10 minutes ahead): refused, then accepted with --stale-ok.
  const futureEdit = () => {};
  futureEdit.manifest = (m) => { m.exportedAt = new Date(Date.now() + 3600000).toISOString(); };
  const future = variant('future', futureEdit);
  const sFuture = serverRoot('imp-future');
  const ahead = await sFuture.cli(['move', 'import', future]);
  assert.equal(ahead.code, 1);
  assert.match(ahead.err, /在未来的时间导出的.*--stale-ok/);
  assert.equal(existsSync(join(future, IMPORTED_MARK)), false, 'a refused bundle is not consumed');
  assert.equal((await sFuture.cli(['move', 'import', future, '--stale-ok'])).code, 0);
  // No salt: the ledger's HMAC keys would not match. The untouched bundle is the control, in the same run.
  const unsalted = variant('unsalted', (db) => db.exec("DELETE FROM meta WHERE key='hmac_salt'"));
  const sSalt = serverRoot('imp-unsalted');
  const noSalt = await sSalt.cli(['move', 'import', unsalted]);
  assert.equal(noSalt.code, 1);
  assert.match(noSalt.err, /损坏或不完整/);
  assert.equal(existsSync(dbOf(sSalt.root)), false);
  const control = await serverRoot('imp-salted').cli(['move', 'import', b]);
  assert.equal(control.code, 0, control.err);
});

// What the one-consumer tests share: the console called in-process with stand-in deps, and a PID record of this process.
async function consumerKit() {
  const { cmdMove } = await import('../../src/cli/move.mjs');
  const { makeContext } = await import('../../src/cli/common.mjs');
  const { testEnv } = await import('./_cli-helper.mjs');
  const { processInfo, digestOf } = await import('../../src/cli/lifecycle.mjs');
  const { brokenLookupEnv } = await import('../harness/platform.mjs');
  const sink = { write() {} };
  const ctxOf = (root, env) => makeContext({ env: testEnv(root, env), stdout: sink, stderr: sink, fetch: () => { throw new Error('no network'); } });
  const depsWith = (over) => ({ untrackedBot: () => null, systemdOwnsBot: () => false, serviceRefusal: () => null, apply: () => {}, movedMessage: () => 'locked', ...over });
  const info = processInfo(process.pid);
  const pidRecord = (root) => {
    mkdirSync(join(root, '.runtime', 'pids'), { recursive: true });
    writeFileSync(join(root, '.runtime', 'pids', 'gateway.json'), JSON.stringify({ pid: process.pid, startTime: info.startTime, commandDigest: digestOf(info.commandLine), port: null, runtime: 'own' }));
  };
  return { cmdMove, brokenLookupEnv, ctxOf, depsWith, pidRecord };
}

test('the one-consumer refusals of export: systemd, a bot whose state is unknown; the control passes', async () => {
  const { cmdMove, brokenLookupEnv, ctxOf, depsWith, pidRecord } = await consumerKit();
  // Export, server layout: systemd owns the bot.
  const r = devRoot('one-exp', { mutate: (cfg) => { cfg.runtime = 'own'; } });
  const srvCtx = ctxOf(r.root, { CLO_TEST_LAYOUT: 'server', HOME: join(r.base, 'home') });
  await assert.rejects(cmdMove(srvCtx, { positional: ['export'], flags: { '--out': outDir(r, 'sd') } }, depsWith({ systemdOwnsBot: () => true })), /由 systemd 用户服务管理/);
  assert.equal(existsSync(join(r.root, MOVED_OUT_FILE)), false, 'nothing written');
  // Export: a bot whose state cannot be looked up.
  pidRecord(r.root);
  const broken = await clo(r.root, ['move', 'export', '--out', outDir(r, 'unk')], { env: brokenLookupEnv(r.root) });
  assert.equal(broken.code, 1);
  assert.match(broken.err, /查不到状态，可能还在运行/);
  assert.equal(existsSync(join(r.root, MOVED_OUT_FILE)), false);
  rmSync(join(r.root, '.runtime', 'pids', 'gateway.json'));
  // Control: the same server-layout export with systemd not owning it and no PID record.
  assert.equal(await cmdMove(srvCtx, { positional: ['export'], flags: { '--out': outDir(r, 'ok') } }, depsWith()), 0);
  assert.ok(existsSync(join(outDir(r, 'ok'), MANIFEST_FILE)));
});

test("the one-consumer refusals of import: another root's unit, an unknown or running bot, no HOME; the control passes", { skip: LINUX_ONLY }, async () => {
  const { cmdMove, brokenLookupEnv, ctxOf, depsWith, pidRecord } = await consumerKit();
  const r = devRoot('one-exp-imp', { mutate: (cfg) => { cfg.runtime = 'own'; } });
  const ex = await clo(r.root, ['move', 'export', '--out', outDir(r, 'ok')]);
  assert.equal(ex.code, 0, ex.err);
  const b = outDir(r, 'ok');

  // Import: another root's unit is active.
  const s = serverRoot('one-imp');
  const sEnv = serverEnv(s.home);
  await assert.rejects(cmdMove(ctxOf(s.root, sEnv), { positional: ['import', b], flags: {} }, depsWith({ serviceRefusal: () => ({ message: 'UNIT-ACTIVE-ELSEWHERE' }) })), /UNIT-ACTIVE-ELSEWHERE/);
  assert.equal(existsSync(join(b, IMPORTED_MARK)), false, 'a refused import does not consume the bundle');
  // Import: a bot of this root runs, then one whose state is unknown.
  pidRecord(s.root);
  const running = await s.cli(['move', 'import', b]);
  assert.equal(running.code, 1);
  assert.match(running.err, /正在运行，不导入/);
  const unknown = await clo(s.root, ['move', 'import', b], { env: { ...sEnv, ...brokenLookupEnv(s.root) } });
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /查不到状态，不导入/);
  assert.equal(existsSync(join(b, IMPORTED_MARK)), false);
  rmSync(join(s.root, '.runtime', 'pids', 'gateway.json'));
  // Import: no HOME, so no registry of this machine's imports.
  const noHome = await clo(s.root, ['move', 'import', b], { env: { CLO_TEST_LAYOUT: 'server', HOME: '' } });
  assert.equal(noHome.code, 1);
  assert.match(noHome.err, /没有 HOME/);
  assert.equal(existsSync(dbOf(s.root)), false);
  // Control: the same root and bundle with every condition gone.
  assert.equal(await cmdMove(ctxOf(s.root, sEnv), { positional: ['import', b], flags: {} }, depsWith()), 0);
  assert.ok(existsSync(dbOf(s.root)));
});

test('a latched close travels: the export says so', async () => {
  const r = devRoot('imp-latch');
  writeFileSync(`${dbOf(r.root)}.terminal_close`, '4914');
  const ex = await clo(r.root, ['move', 'export', '--out', outDir(r)]);
  assert.equal(ex.code, 0, ex.err);
  assert.match(ex.out, /锁存着关闭码 4914/);
  // Control: without a latch the export does not say so.
  const r2 = devRoot('exp-nolatch');
  const ex2 = await clo(r2.root, ['move', 'export', '--out', outDir(r2)]);
  assert.equal(ex2.code, 0, ex2.err);
  assert.doesNotMatch(ex2.out, /锁存着关闭码/);
});

test('a latched close is imported, and the import says so and drops --start', { skip: LINUX_ONLY }, async () => {
  const r = devRoot('imp-latch-l');
  writeFileSync(`${dbOf(r.root)}.terminal_close`, '4914');
  const ex = await clo(r.root, ['move', 'export', '--out', outDir(r)]);
  assert.equal(ex.code, 0, ex.err);
  const s = serverRoot('imp-latch-srv');
  const imp = await s.cli(['move', 'import', outDir(r)]);
  assert.equal(imp.code, 0, imp.err);
  assert.match(imp.out, /锁存着关闭码 4914/);
  assert.match(imp.out, /先不要 --start/);
  assert.doesNotMatch(imp.out, /install --start/);
  withDb(s.root, (store) => assert.equal(store.getControl('terminal_close'), '4914'));
  // Control: without a latch the step says --start.
  const r2 = devRoot('imp-nolatch');
  await clo(r2.root, ['move', 'export', '--out', outDir(r2)]);
  const imp2 = await serverRoot('imp-nolatch-srv').cli(['move', 'import', outDir(r2)]);
  assert.match(imp2.out, /install --start/);
  assert.doesNotMatch(imp2.out, /锁存着关闭码/);
});

const MOVE_CANARY = 'sk-or-v1-MOVE-CANARY-NEVER-SHOWN';
const SECRETS = [MOVE_CANARY, FAKE_SECRET, APP_ID, GROUP_ID, OWNER_ID, 'RAWGROUPID-CANARY', 'RAWMEMBER-CANARY', 'GATEWAY-TOKEN-CANARY'];

// A dev root with a Key canary in .env, the leftovers that stay behind and an old Gateway token, exported.
async function exportedSecretRoot(label) {
  const r = devRoot(label);
  writeFileSync(join(r.root, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nCLO_CHAT_API_KEY=${MOVE_CANARY}\n`, { mode: 0o600 });
  for (const f of ['q0-salt', 'q0b-dm-target']) writeFileSync(join(r.root, '.runtime', f), 'x');
  mkdirSync(join(r.root, '.runtime', 'logs'), { recursive: true });
  writeFileSync(join(r.root, '.runtime', 'logs', 'events.jsonl'), '{}\n');
  mkdirSync(join(r.root, '.runtime', 'state'), { recursive: true });
  mkdirSync(join(r.root, '.runtime', 'pkg'), { recursive: true });
  writeFileSync(join(r.root, '.runtime', 'clo', 'gateway.token'), 'GATEWAY-TOKEN-CANARY', { mode: 0o600 });
  // Controls: the canary is in the old .env, the IDs are in the config that travels.
  assert.ok(readFileSync(join(r.root, '.env'), 'utf8').includes(MOVE_CANARY));
  const ex = await clo(r.root, ['move', 'export', '--out', outDir(r)]);
  assert.equal(ex.code, 0, ex.err);
  assert.ok(readFileSync(join(outDir(r), 'config.json'), 'utf8').includes(GROUP_ID), 'control: the raw group ID travels in config.json');
  return { r, ex };
}

test('no Key and no raw ID in the export output or in the bundle; the export names what stays behind', async () => {
  const { r, ex } = await exportedSecretRoot('exp-secret');
  for (const text of [ex.out, ex.err]) {
    for (const bad of SECRETS) assert.ok(!text.includes(bad), bad);
  }
  for (const f of readdirSync(outDir(r))) {
    const bytes = readFileSync(join(outDir(r), f));
    for (const bad of [MOVE_CANARY, FAKE_SECRET, 'RAWGROUPID-CANARY', 'RAWMEMBER-CANARY']) assert.ok(!bytes.includes(bad), `${f}: ${bad}`);
  }
  // The old db still holds the capture (control for the scan above), and the export says what stays.
  const old = readFileSync(dbOf(r.root));
  assert.ok(old.includes('RAWGROUPID-CANARY') || readFileSync(`${dbOf(r.root)}-wal`).includes('RAWGROUPID-CANARY'), 'control: the source keeps its capture');
  for (const item of ['.runtime/clo/clo.db', 'events.jsonl', 'q0-salt', 'q0b-dm-target', '.env', 'OpenClaw 状态', '保留期清理']) assert.ok(ex.out.includes(item), item);
  // The OpenClaw leftovers in doctor's words, each named, none deleted, and the token's value never shown.
  for (const item of ['.runtime/state/', '.runtime/pkg/', '.runtime/clo/gateway.token', '程序不会删']) assert.ok(ex.out.includes(item), item);
  assert.ok(!ex.out.includes('.runtime/workspace/'), 'only what exists is named');
  assert.equal(readFileSync(join(r.root, '.runtime', 'clo', 'gateway.token'), 'utf8'), 'GATEWAY-TOKEN-CANARY', 'control: the token is still there');
  assert.ok(existsSync(join(r.root, '.runtime', 'pkg')) && existsSync(join(r.root, '.runtime', 'state')));
});

test('no Key and no raw ID in the import output; the import names what stays behind', { skip: LINUX_ONLY }, async () => {
  const { r } = await exportedSecretRoot('imp-secret');
  const s = serverRoot('imp-secret-srv');
  const imp = await s.cli(['move', 'import', outDir(r)]);
  assert.equal(imp.code, 0, imp.err);
  assert.ok(readFileSync(join(s.root, 'config.json'), 'utf8').includes(GROUP_ID), 'control: the raw group ID arrived in config.json');
  for (const text of [imp.out, imp.err]) {
    for (const bad of SECRETS) assert.ok(!text.includes(bad), bad);
  }
  for (const item of ['q0-salt', 'q0b-dm-target', '.env', 'OpenClaw 状态', '两边各删一份']) assert.ok(imp.out.includes(item), item);
});

test('export: a failure after the raw copy leaves no copy behind, and says the lock stays; the control run succeeds', async () => {
  const { cmdMove } = await import('../../src/cli/move.mjs');
  const { makeContext } = await import('../../src/cli/common.mjs');
  const r = devRoot('exp-fail');
  let out = '';
  let err = '';
  const ctx = makeContext({ env: { CLO_TEST_ROOT: r.root }, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } }, fetch: () => { throw new Error('no network'); } });
  const deps = { untrackedBot: () => null, systemdOwnsBot: () => false, serviceRefusal: () => null, apply: () => {}, movedMessage: () => 'locked' };
  let seenTmp = null;
  await assert.rejects(
    cmdMove(ctx, { positional: ['export'], flags: { '--out': outDir(r) } }, deps, { afterSnapshot: (tmp) => { seenTmp = tmp; throw new Error('injected'); } }),
    (e) => /导出没做完/.test(e.message) && /迁出锁还在/.test(e.message) && /move cancel [0-9a-f]{16} --confirm --bundle-gone/.test(e.message),
  );
  assert.ok(seenTmp, 'the hook ran after the raw copy');
  assert.equal(existsSync(seenTmp), false);
  assert.equal(existsSync(outDir(r)), false);
  assert.ok(existsSync(join(r.root, MOVED_OUT_FILE)), 'the lock stays');
  // Control: after a cancel, the same call without the hook writes the bundle.
  const id = readJson(join(r.root, MOVED_OUT_FILE)).bundleId;
  assert.equal((await clo(r.root, ['move', 'cancel', id, '--confirm', '--bundle-gone'])).code, 0);
  assert.equal(await cmdMove(ctx, { positional: ['export'], flags: { '--out': outDir(r) } }, deps), 0, err);
  assert.ok(existsSync(join(outDir(r), 'clo.db')));
  assert.ok(out.includes('已导出迁移包'));
});

test('verify: a whole bundle passes, a cut one does not', async () => {
  const r = devRoot('verify');
  await clo(r.root, ['move', 'export', '--out', outDir(r)]);
  const good = await clo(r.root, ['move', 'verify', outDir(r)]);
  assert.equal(good.code, 0, good.out);
  assert.match(good.out, /完整/);
  const db = readFileSync(join(outDir(r), 'clo.db'));
  writeFileSync(join(outDir(r), 'clo.db'), db.subarray(0, db.length - 1));
  const cut = await clo(r.root, ['move', 'verify', outDir(r)]);
  assert.equal(cut.code, 1);
  assert.match(cut.out, /clo\.db 和 move\.json 记的校验值不一致/);
});
