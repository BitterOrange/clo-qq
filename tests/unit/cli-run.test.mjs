// clo run, the foreground entry of the server layout: exit codes, refusals before the spawn, the clock wait, the daily
// start cap, signals, the supervisor record, the guard against another directory's service, and clo stop under
// systemd. Stand-in bots and stub systemctl/timedatectl only; nothing reaches QQ, a model or the real systemd. Linux only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { prepareStart, serviceRefusal } from '../../src/cli/clo.mjs';
import { makeContext } from '../../src/cli/common.mjs';
import { digestOf, processInfo, readPidRecord, startLockFile, startOwn } from '../../src/cli/lifecycle.mjs';
import { endRecordedTree } from '../../src/cli/platform.mjs';
import { RUN_EXIT, runForeground } from '../../src/cli/run.mjs';
import { SYSTEMCTL_STOP, UNIT_MARKER, UNIT_NAME } from '../../src/cli/service.mjs';
import { CONSUMER_LEASE_KEY, LEASE_STALE_MS, STOP_REQUEST_KEY } from '../../src/clo-plugin/lib/channels/qq/lease.js';
import { restartCounterKey } from '../../src/clo-plugin/lib/channels/qq/restartCap.js';
import { MOVED_OUT_FILE, movedOutText } from '../../src/clo-plugin/lib/core/moved.js';
import { cleanChildEnv } from '../harness/clean-env.mjs';
import { APP_ID, clo, dbOf, enabledConfig, fakeProvider, FAKE_KEY, FAKE_SECRET, GROUP_ID, NET_GUARD, NODE, OWNER_ID, pristineVersionsLock, ROOT, testEnv, withDb, withProviders } from './_cli-helper.mjs';

const LINUX_ONLY = process.platform === 'linux' ? false : 'Linux only: the server layout';
const BASH = ['/bin/bash', '/usr/bin/bash'].find((p) => existsSync(p));
const bases = [];
const cleanups = [];
after(() => {
  for (const fn of cleanups) {
    try { fn(); } catch { /* best effort */ }
  }
  bases.forEach((b) => rmSync(b, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
});

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
async function until(cond, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await cond();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(50);
  }
}
const alive = (pid) => processInfo(pid) !== null;

// Stand-in bots. Each reports its PID; a stop signal is written down, and it exits 1.5 s later with 0.
const BOT = (body) => `
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.env.CLO_TEST_ROOT;
writeFileSync(join(root, 'fake-bot.json'), JSON.stringify({ pid: process.pid }));
process.on('SIGTERM', () => { appendFileSync(join(root, 'signals.txt'), 'TERM\\n'); setTimeout(() => process.exit(0), 1500); });
${body}
`;
const BOTS = {
  stay: BOT('setInterval(() => {}, 1000);'),
  selfkill: BOT('setTimeout(() => process.kill(process.pid, "SIGKILL"), 2000); setInterval(() => {}, 1000);'),
  now0: BOT('process.exit(0);'),
  now4: BOT('process.exit(4);'),
  ...Object.fromEntries([0, 2, 3, 4, 5, 70].map((c) => [`late${c}`, BOT(`setTimeout(() => process.exit(${c}), 1800); setInterval(() => {}, 1000);`)])),
  // Notes the runtime of the file it was started on, then has the file name openclaw under it, as an older build's
  // file would, and refuses it as the bot does (exit 3, reason runtime).
  stale3: BOT(`
import { readFileSync as r } from 'node:fs';
const p = process.env.CLO_EFFECTIVE_PATH;
const eff = JSON.parse(r(p, 'utf8'));
writeFileSync(join(root, 'seen-runtime.txt'), String(eff.runtime));
setTimeout(() => { writeFileSync(p, JSON.stringify({ ...eff, runtime: 'openclaw' })); process.exit(3); }, 1800);
setInterval(() => {}, 1000);`),
};

// Stubs found through PATH. timedatectl answers from clock.txt one line per call (the last line repeats); systemctl
// logs its argv and answers is-active from unit-state.txt.
const TIMEDATECTL = `#!${BASH}
f="$CLO_TEST_ROOT/clock.txt"
[ -f "$f" ] || { echo yes; exit 0; }
mapfile -t L < "$f"
v="\${L[0]}"
[ "\${#L[@]}" -gt 1 ] && printf '%s\\n' "\${L[@]:1}" > "$f"
[ "$v" = fail ] && exit 1
echo "$v"
`;
const SYSTEMCTL = `#!${BASH}
printf '%s\\n' "$*" >> "$CLO_TEST_ROOT/systemctl.log"
s=inactive
[ -f "$CLO_TEST_ROOT/unit-state.txt" ] && read -r s < "$CLO_TEST_ROOT/unit-state.txt"
if [ "$2" = is-active ]; then
  echo "$s"
  [ "$s" = active ] && exit 0
  exit 3
fi
exit 0
`;

async function freePort() {
  return new Promise((res) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });
}

// A test root with no space in its path: a unit's ExecStart can never hold one (clo install refuses it).
async function stack(label, { bot = 'late0', cfg: over = (c) => c } = {}) {
  const base = mkdtempSync(join(tmpdir(), `clo-run-${label}-`));
  bases.push(base);
  const root = join(base, 'root');
  const stubs = join(base, 'stubs');
  const noClock = join(base, 'stubs-noclock');
  const home = join(base, 'home');
  for (const d of [root, stubs, noClock, home, join(root, 'bot')]) mkdirSync(d, { recursive: true });
  for (const [name, text] of Object.entries(BOTS)) writeFileSync(join(root, 'bot', `${name}.mjs`), text);
  for (const [dir, files] of [[stubs, { timedatectl: TIMEDATECTL, systemctl: SYSTEMCTL }], [noClock, { systemctl: SYSTEMCTL }]]) {
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(join(dir, name), text);
      chmodSync(join(dir, name), 0o755);
    }
  }
  const cfg = over({ ...enabledConfig(), runtime: 'own', gatewayPort: await freePort() });
  writeFileSync(join(root, 'config.json'), JSON.stringify(cfg, null, 2));
  writeFileSync(join(root, 'versions.lock.json'), `${JSON.stringify(pristineVersionsLock(), null, 2)}\n`);
  writeFileSync(join(root, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nCLO_CHAT_API_KEY=${FAKE_KEY}\n`, { mode: 0o600 });
  const env = {
    CLO_TEST_NODE_IMPORT: NET_GUARD,
    CLO_TEST_LAYOUT: 'server',
    CLO_NET_GUARD_LOG: join(root, 'net-guard.jsonl'),
    CLO_TEST_CLOCK_POLL_MS: '100',
    CLO_TEST_CLOCK_WAIT_MS: '2000',
    PATH: stubs,
    HOME: home,
  };
  const s = { base, root, stubs, noClock, home, env };
  s.botEnv = (name) => ({ ...env, CLO_TEST_BOT_ENTRY: join(root, 'bot', `${name}.mjs`) });
  s.run = (argv, extra = {}, name = bot) => clo(root, argv, { env: { ...s.botEnv(name), ...extra } });
  s.ctx = (extra = {}) => makeContext({ env: testEnv(root, { ...s.botEnv(bot), ...extra }), stdout: { write() {} }, stderr: { write() {} } });
  s.spawned = () => existsSync(join(root, 'fake-bot.json'));
  s.reset = () => ['fake-bot.json', 'signals.txt', 'systemctl.log', 'clock.txt'].forEach((f) => rmSync(join(root, f), { force: true }));
  s.writeUnit = (unitRoot, state) => {
    mkdirSync(join(home, '.config', 'systemd', 'user'), { recursive: true });
    writeFileSync(join(home, '.config', 'systemd', 'user', UNIT_NAME), `${UNIT_MARKER} Run clo install again to change it; clo uninstall removes it.\n[Service]\nExecStart=${unitRoot}/bin/clo run --supervised-by ${UNIT_NAME}\n`);
    writeFileSync(join(root, 'unit-state.txt'), `${state}\n`);
  };
  s.dropUnit = () => rmSync(join(home, '.config', 'systemd', 'user', UNIT_NAME), { force: true });
  // The model lock, so doctor passes; in the dev layout, which would refuse nothing here either.
  const refreshed = await clo(root, ['model', 'refresh'], { fetch: fakeProvider().fetch, env: s.botEnv(bot) });
  assert.equal(refreshed.code, 0, refreshed.err);
  cleanups.push(() => {
    const rec = readPidRecord(s.ctx().paths);
    if (rec) endRecordedTree(rec, testEnv(root));
  });
  return s;
}

function bystander() {
  const child = spawn(NODE, ['-e', 'setInterval(() => {}, 1000)'], { cwd: tmpdir(), env: cleanChildEnv(), stdio: 'ignore', detached: true });
  cleanups.push(() => { try { process.kill(child.pid, 'SIGKILL'); } catch { /* gone */ } });
  return child;
}

function recordFor(s, pid, extra = {}) {
  const info = processInfo(pid);
  mkdirSync(join(s.root, '.runtime', 'pids'), { recursive: true });
  writeFileSync(join(s.root, '.runtime', 'pids', 'gateway.json'), JSON.stringify({ pid, startTime: info.startTime, commandDigest: digestOf(info.commandLine), port: null, runtime: 'own', ...extra }));
}

const control = (s, key) => withDb(s.root, (store) => store.getControl(key));

test("the bot's codes pass through; the PID record goes and the connection reads down afterwards", { timeout: 120000, skip: LINUX_ONLY }, async () => {
  const s = await stack('codes');
  for (const code of [0, 2, 3, 4, 5, 70]) {
    s.reset();
    const r = await s.run(['run'], {}, `late${code}`);
    assert.equal(r.code, code, `${code}: ${r.err}`);
    assert.ok(s.spawned(), `${code}: the bot ran`);
    assert.equal(existsSync(join(s.root, '.runtime', 'pids', 'gateway.json')), false, `${code}: no PID file left`);
    assert.equal(control(s, 'connected'), 'false');
  }
  s.reset();
  const early = await s.run(['run'], {}, 'now4');
  assert.equal(early.code, 4, 'an exit inside the start watch passes through too, with no record written');
  assert.ok(s.spawned());
  s.reset();
  const killed = await s.run(['run'], {}, 'selfkill');
  assert.equal(killed.code, RUN_EXIT.foreignSignal, 'a signal clo run did not send');
});

test('a stale effective.json: clo run applies before the spawn; a file changed to openclaw under the bot gets the same words as the bot (control: a plain 3 does not)', { timeout: 120000, skip: LINUX_ONLY }, async () => {
  const s = await stack('stale');
  const effPath = s.ctx().paths.effectiveJson;
  // An effective.json an older build wrote: clo run rewrites it from config.json before it starts the bot.
  const applied = JSON.parse(readFileSync(effPath, 'utf8'));
  writeFileSync(effPath, JSON.stringify({ ...applied, runtime: 'openclaw' }));
  const r = await s.run(['run'], {}, 'stale3');
  assert.equal(r.code, 3, r.err);
  assert.equal(readFileSync(join(s.root, 'seen-runtime.txt'), 'utf8'), 'own', 'the bot was started on a file clo run had just applied');
  assert.match(r.err, /effective\.json 不是这一版的 clo apply 写的（里面的 "runtime" 是 "openclaw"，或者没有写），可洛进程不在它上面连接。运行 clo apply/);
  // Control: a bot that refuses for another reason leaves the file as applied, and nothing about the runtime is said.
  s.reset();
  const plain = await s.run(['run'], {}, 'late3');
  assert.equal(plain.code, 3);
  assert.doesNotMatch(plain.err, /不是这一版的 clo apply 写的/);
  // A config.json that still names openclaw is refused before the spawn, with what to change.
  s.reset();
  const cfgPath = join(s.root, 'config.json');
  writeFileSync(cfgPath, JSON.stringify({ ...JSON.parse(readFileSync(cfgPath, 'utf8')), runtime: 'openclaw' }, null, 2));
  const removed = await s.run(['run'], {}, 'late0');
  assert.equal(removed.code, RUN_EXIT.refusedStart);
  assert.equal(s.spawned(), false);
  assert.match(removed.err, /没有 OpenClaw 运行时。把 config\.json 里的 "runtime": "openclaw" 改成 "own"（或者删掉这一行），再运行 clo apply/);
});

test('refusals before the spawn: 78 for definitive ones, with no spawn', { timeout: 120000, skip: LINUX_ONLY }, async () => {
  const s = await stack('refuse78');
  rmSync(join(s.root, 'config.json'));
  const noConfig = await s.run(['run']);
  assert.equal(noConfig.code, RUN_EXIT.refusedStart);
  assert.match(noConfig.err, /没有 config\.json/);
  assert.equal(s.spawned(), false);

  const dev = await clo(s.root, ['run'], { env: { ...s.botEnv('late0'), CLO_TEST_LAYOUT: 'dev' } });
  assert.equal(dev.code, RUN_EXIT.refusedStart, 'the dev layout has clo start');
  assert.match(dev.err, /服务器版/);
});

test('a second clo run of the same directory is refused while the first runs; a kill from outside gives 72', { timeout: 120000, skip: LINUX_ONLY }, async () => {
  const s = await stack('second', { bot: 'stay' });
  const first = s.run(['run']);
  await until(() => readPidRecord(s.ctx().paths), 'the first run to record its bot');
  const rec = readPidRecord(s.ctx().paths);
  assert.equal(rec.supervisor, 'foreground', 'no flag: a manual foreground run');
  assert.equal(rec.runner, process.pid);
  const second = await s.run(['run']);
  assert.equal(second.code, RUN_EXIT.refusedStart);
  assert.match(second.err, /已在运行/);
  endRecordedTree(rec, testEnv(s.root));
  assert.equal((await first).code, RUN_EXIT.foreignSignal);
});

test('transient refusals give 75 with no spawn: lookup failed, start lock held, lease unreadable, live untracked lease', { timeout: 120000, skip: LINUX_ONLY }, async () => {
  const s = await stack('transient');
  const other = bystander();

  // inspectGateway cannot tell: the process lookup itself fails.
  recordFor(s, other.pid);
  const lookup = await s.run(['run'], { CLO_TEST_PROC_ROOT: join(s.base, 'no-such-proc') });
  assert.equal(lookup.code, RUN_EXIT.transient, lookup.err);
  assert.equal(s.spawned(), false);
  rmSync(join(s.root, '.runtime', 'pids', 'gateway.json'));

  // A start lock held by a live process.
  writeFileSync(startLockFile(s.ctx().paths), JSON.stringify({ pid: other.pid, startTime: null }));
  const locked = await s.run(['run']);
  assert.equal(locked.code, RUN_EXIT.transient, locked.err);
  assert.equal(s.spawned(), false);
  rmSync(startLockFile(s.ctx().paths));

  // A live lease of a process with no record: fresh, so a hard-killed bot's lease may still look held.
  withDb(s.root, (store) => store.setControl(CONSUMER_LEASE_KEY, `${other.pid}:t`, 'test'));
  const leased = await s.run(['run']);
  assert.equal(leased.code, RUN_EXIT.transient, leased.err);
  assert.equal(s.spawned(), false);
  // Control: the same lease, older than LEASE_STALE_MS, no longer holds the account.
  withDb(s.root, (store) => store.setControl(CONSUMER_LEASE_KEY, `${other.pid}:t`, 'test'), { now: () => Date.now() - LEASE_STALE_MS - 5000 });
  const stale = await s.run(['run']);
  assert.equal(stale.code, 0, stale.err);
  assert.ok(s.spawned(), 'control: a stale lease lets the bot start');
  s.reset();

  // A lease row that cannot be read: its time column raises an error when selected.
  withDb(s.root, (store) => store.setControl(CONSUMER_LEASE_KEY, `${other.pid}:t`, 'test'));
  const db = new DatabaseSync(dbOf(s.root));
  db.exec("ALTER TABLE control RENAME TO control_real; CREATE VIEW control AS SELECT key, value, json('not json') AS updated_at, updated_by FROM control_real;");
  db.close();
  const unreadable = await s.run(['run']);
  assert.equal(unreadable.code, RUN_EXIT.transient, unreadable.err);
  assert.match(unreadable.err, /读不出来/);
  assert.equal(s.spawned(), false);
});

test('the daily start cap: at 100 the run is refused with 79 and an alert; at 99 it starts and takes the last slot', { timeout: 120000, skip: LINUX_ONLY }, async () => {
  const s = await stack('cap');
  const key = restartCounterKey(Date.now());
  const fill = (n) => withDb(s.root, (store) => {
    for (let i = 0; i < n; i += 1) store.bumpCounter(key, Date.now() + 86400000, 1000);
  });
  mkdirSync(join(s.root, '.runtime', 'clo'), { recursive: true });
  fill(99);
  const ok = await s.run(['run']);
  assert.equal(ok.code, 0, ok.err);
  assert.ok(s.spawned(), 'control: a slot was left');
  assert.equal(withDb(s.root, (store) => store.peekCounter(key)), 100);
  s.reset();
  const capped = await s.run(['run']);
  assert.equal(capped.code, RUN_EXIT.startCap, capped.err);
  assert.equal(s.spawned(), false);
  assert.ok(withDb(s.root, (store) => store.listAlerts({ unackedOnly: true }).some((a) => a.kind === 'process_start_cap')));
  assert.equal(withDb(s.root, (store) => store.peekCounter(key)), 100, 'a refused run takes nothing');
});

test('refusals that waiting cannot change come before the clock wait: a manual run beside the service, a moved-out directory', { timeout: 120000, skip: LINUX_ONLY }, async () => {
  const s = await stack('earlyrefuse', { bot: 'now0' });
  // timedatectl consumes the first line of a two-line clock.txt, so an untouched file proves it was never asked.
  const unsynced = 'no\nyes\n';
  const clockFile = join(s.root, 'clock.txt');
  const runTimed = async () => {
    s.reset();
    writeFileSync(clockFile, unsynced);
    const t0 = Date.now();
    const r = await s.run(['run'], { CLO_TEST_CLOCK_WAIT_MS: '5000', CLO_TEST_CLOCK_POLL_MS: '1500' });
    return { ...r, ms: Date.now() - t0, clock: readFileSync(clockFile, 'utf8') };
  };
  // Control: with no unit, the unsynced clock is waited for, then the run goes on.
  const control = await runTimed();
  assert.equal(control.code, 0, control.err);
  assert.match(control.out, /时钟还没有同步/);
  assert.notEqual(control.clock, unsynced, 'control: timedatectl was asked');
  // This directory's unit is active: a manual run is refused at once, without asking for the clock.
  s.writeUnit(s.root, 'active');
  const beside = await runTimed();
  assert.equal(beside.code, RUN_EXIT.refusedStart, beside.err);
  assert.match(beside.err, /由 systemd 用户服务 clo-qq 管理/);
  assert.doesNotMatch(`${beside.out}${beside.err}`, /时钟/);
  assert.equal(beside.clock, unsynced, 'the clock was not asked');
  assert.ok(beside.ms < 1500, `refused before any clock poll (${beside.ms} ms)`);
  assert.equal(s.spawned(), false);
  // A unit state that cannot be read: transient, and also before the clock.
  s.writeUnit(s.root, 'garbage');
  const unknown = await runTimed();
  assert.equal(unknown.code, RUN_EXIT.transient, unknown.err);
  assert.equal(unknown.clock, unsynced);
  s.dropUnit();
  rmSync(join(s.root, 'unit-state.txt'), { force: true });
  // A moved-out directory: 78 at once.
  writeFileSync(join(s.root, MOVED_OUT_FILE), movedOutText('0123456789abcdef', new Date().toISOString()));
  const moved = await runTimed();
  assert.equal(moved.code, RUN_EXIT.refusedStart, moved.err);
  assert.match(moved.err, /已经迁出（迁移包 0123456789abcdef/);
  assert.equal(moved.clock, unsynced, 'the clock was not asked');
  assert.equal(s.spawned(), false);
  rmSync(join(s.root, MOVED_OUT_FILE));
  // Control again: with both gone, the run goes on.
  const after = await runTimed();
  assert.equal(after.code, 0, after.err);
});

test('the clock wait: synced goes on; unsynced waits until synced; unreadable and a timeout go on with a note', { timeout: 120000, skip: LINUX_ONLY }, async () => {
  const s = await stack('clock', { bot: 'now0' });
  const runWith = async (lines, extra = {}) => {
    s.reset();
    if (lines) writeFileSync(join(s.root, 'clock.txt'), `${lines.join('\n')}\n`);
    const r = await s.run(['run'], extra);
    assert.equal(r.code, 0, r.err);
    assert.ok(s.spawned(), 'the bot ran');
    return r.out;
  };
  const synced = await runWith(['yes']);
  assert.doesNotMatch(synced, /时钟/, 'control: a synced clock says nothing');
  const waited = await runWith(['no', 'no', 'yes']);
  assert.match(waited, /时钟还没有同步，最多等 120 秒/);
  assert.doesNotMatch(waited, /等了 120 秒/);
  const missing = await runWith(null, { PATH: s.noClock });
  assert.match(missing, /读不到时钟同步状态，不等待/);
  const failing = await runWith(['fail']);
  assert.match(failing, /读不到时钟同步状态/);
  const timeout = await runWith(['no'], { CLO_TEST_CLOCK_WAIT_MS: '300' });
  assert.match(timeout, /等了 120 秒，时钟还没有同步。照常启动/);
  const events = readFileSync(join(s.root, '.runtime', 'logs', 'events.jsonl'), 'utf8');
  assert.match(events, /"event":"clock_unsynced"/);
});

test('supervisor: systemd with the flag inside the unit cgroup; refused with the flag elsewhere; foreground without it', { timeout: 120000, skip: LINUX_ONLY }, async () => {
  const s = await stack('supervisor');
  const cgroup = join(s.base, 'cgroup');
  const recordDuring = async (argv, extra) => {
    s.reset();
    const running = s.run(argv, extra);
    const rec = await until(() => readPidRecord(s.ctx().paths), 'a record');
    assert.equal((await running).code, 0);
    return rec;
  };
  writeFileSync(cgroup, `0::/user.slice/user@1000.service/app.slice/${UNIT_NAME}\n`);
  assert.equal((await recordDuring(['run', '--supervised-by', UNIT_NAME], { CLO_TEST_CGROUP_FILE: cgroup })).supervisor, 'systemd');
  assert.equal((await recordDuring(['run'], { CLO_TEST_CGROUP_FILE: cgroup, INVOCATION_ID: 'abc' })).supervisor, 'foreground');
  writeFileSync(cgroup, '0::/user.slice/user@1000.service/app.slice/other.service\n');
  s.reset();
  const refused = await s.run(['run', '--supervised-by', UNIT_NAME], { CLO_TEST_CGROUP_FILE: cgroup });
  assert.equal(refused.code, RUN_EXIT.refusedStart);
  assert.equal(s.spawned(), false);
});

test("another directory's service: clo run and clo start refuse while it runs or cannot be asked; the same directory passes", { timeout: 120000, skip: LINUX_ONLY }, async () => {
  const s = await stack('crossroot');
  const otherRoot = join(s.base, 'other-root');
  s.writeUnit(otherRoot, 'active');
  const run = await s.run(['run']);
  assert.equal(run.code, RUN_EXIT.refusedStart);
  assert.ok(run.err.includes(SYSTEMCTL_STOP), run.err);
  const start = await s.run(['start']);
  assert.notEqual(start.code, 0);
  assert.ok(start.err.includes(SYSTEMCTL_STOP), start.err);
  assert.equal(s.spawned(), false);

  s.writeUnit(otherRoot, 'garbage');
  assert.equal((await s.run(['run'])).code, RUN_EXIT.transient, 'a state that cannot be read may clear');
  assert.notEqual((await s.run(['start'])).code, 0);
  assert.equal(s.spawned(), false);

  s.writeUnit(otherRoot, 'inactive');
  const idle = await s.run(['run']);
  assert.equal(idle.code, 0, `control: a stopped unit of another directory blocks nothing: ${idle.err}`);
  s.reset();

  // This directory's own unit: clo run under it passes; a manual clo run or clo start beside it is refused.
  const cgroup = join(s.base, 'cgroup');
  writeFileSync(cgroup, `0::/user.slice/user@1000.service/app.slice/${UNIT_NAME}\n`);
  s.writeUnit(s.root, 'activating');
  const own = await s.run(['run', '--supervised-by', UNIT_NAME], { CLO_TEST_CGROUP_FILE: cgroup });
  assert.equal(own.code, 0, own.err);
  assert.ok(s.spawned());
  s.reset();
  for (const state of ['activating', 'active']) {
    s.writeUnit(s.root, state);
    const beside = await s.run(['run']);
    assert.equal(beside.code, RUN_EXIT.refusedStart, `${state}: ${beside.err}`);
    assert.match(beside.err, /由 systemd 用户服务 clo-qq 管理/);
    assert.equal(s.spawned(), false, state);
  }
  s.writeUnit(s.root, 'garbage');
  assert.equal((await s.run(['run'])).code, RUN_EXIT.transient, 'a manual run beside a unit that cannot be asked may clear');
  assert.equal(s.spawned(), false);
  s.writeUnit(s.root, 'inactive');
  const stoppedUnit = await s.run(['run']);
  assert.equal(stoppedUnit.code, 0, `control: beside a stopped unit a manual run starts: ${stoppedUnit.err}`);
  assert.ok(s.spawned());
  s.reset();
  s.writeUnit(s.root, 'active');
  const manual = await s.run(['start']);
  assert.notEqual(manual.code, 0);
  assert.match(manual.err, /由 systemd 用户服务 clo-qq 管理/);
  assert.equal(s.spawned(), false);
  s.dropUnit();
  assert.equal(serviceRefusal(s.ctx()), null, 'control: no unit, nothing in the way');
});

test("clo stop under systemd: refuses for a live systemd record or this directory's running unit; a plain record stops", { timeout: 120000, skip: LINUX_ONLY }, async () => {
  const s = await stack('stop');
  const a = bystander();
  recordFor(s, a.pid, { supervisor: 'systemd' });
  const refused = await s.run(['stop']);
  assert.equal(refused.code, 1);
  assert.ok(refused.out.includes(`由 systemd 用户服务管理，用 ${SYSTEMCTL_STOP} 停止。没有动任何进程。`), refused.out);
  await sleep(200);
  assert.ok(alive(a.pid), 'nothing was signalled');
  const status = await s.run(['status']);
  assert.match(status.out, /由 systemd 管理/);

  // No record, a live lease, and this directory's unit active: no stop request is written either.
  rmSync(join(s.root, '.runtime', 'pids', 'gateway.json'));
  mkdirSync(join(s.root, '.runtime', 'clo'), { recursive: true });
  withDb(s.root, (store) => store.setControl(CONSUMER_LEASE_KEY, `${a.pid}:t`, 'test'));
  s.writeUnit(s.root, 'active');
  const unitRefused = await s.run(['stop']);
  assert.equal(unitRefused.code, 1);
  assert.equal(control(s, STOP_REQUEST_KEY), null);
  s.dropUnit();
  const asked = await s.run(['stop']);
  assert.equal(asked.code, 0, 'control: without the unit, the stop request is written');
  assert.equal(control(s, STOP_REQUEST_KEY), String(a.pid));
  withDb(s.root, (store) => { store.delControl(STOP_REQUEST_KEY); store.delControl(CONSUMER_LEASE_KEY); });

  // Control: a clo start record is stopped as before.
  recordFor(s, a.pid);
  const stopped = await s.run(['stop']);
  assert.equal(stopped.code, 0, stopped.out);
  await until(() => !alive(a.pid), 'the plain record to be stopped');
});

// The output of clo run goes to the journal. Plant every ID and Key, then run each path that prints.
test("nothing secret or identifying reaches clo run's output, on success and on every refusal", { timeout: 180000, skip: LINUX_ONLY }, async () => {
  const GROUP2 = 'FAKEGROUPOPENID000CCC';
  const MEMBER = 'FAKEMEMBEROPENID000DDD';
  const SEARCH = 'FAKE-SEARCH-CANARY-0001';
  const ANTH = 'FAKE-ANTHROPIC-CANARY-0002';
  const s = await stack('journal', {
    cfg: (c) => {
      c.qq.allowedGroupIds.push(GROUP2);
      c.qq.groups[GROUP2] = { label: '第二群', interject: false, nameMention: false, noticeGiven: false };
      c.qq.owner.groupMember[GROUP2] = [MEMBER, OWNER_ID];
      return c;
    },
  });
  const envText = `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nCLO_CHAT_API_KEY=${FAKE_KEY}\nCLO_SEARCH_API_KEY=${SEARCH}\nCLO_ANTHROPIC_API_KEY=${ANTH}\n`;
  writeFileSync(join(s.root, '.env'), envText, { mode: 0o600 });
  const canaries = [APP_ID, GROUP_ID, GROUP2, MEMBER, OWNER_ID, FAKE_SECRET, FAKE_KEY, SEARCH, ANTH];
  const outputs = [];
  const expect = async (what, code, fn) => {
    const r = await fn();
    assert.equal(r.code, code, `${what}: ${r.err}${r.out}`);
    outputs.push([what, `${r.out}${r.err}`]);
  };

  await expect('success', 0, () => s.run(['run']));
  s.reset();
  chmodSync(join(s.root, '.env'), 0o644);
  await expect('doctor failure', RUN_EXIT.refusedStart, () => s.run(['run']));
  assert.match(outputs.at(-1)[1], /doctor 没有通过/, 'the doctor report was printed');
  chmodSync(join(s.root, '.env'), 0o600);
  writeFileSync(join(s.root, '.env'), envText.replace(/^CLO_QQ_APP_SECRET=.*\n/m, ''), { mode: 0o600 });
  await expect('missing secrets', RUN_EXIT.refusedStart, () => s.run(['run']));
  writeFileSync(join(s.root, '.env'), envText, { mode: 0o600 });
  const cfgFile = join(s.root, 'config.json');
  const saved = readFileSync(cfgFile, 'utf8');
  const live = withProviders(JSON.parse(saved), { active: 'anthropic', anthropicBaseUrl: 'http://127.0.0.1:9' });
  live.mode = 'live';
  writeFileSync(cfgFile, JSON.stringify(live, null, 2));
  await expect('hard cap not attested', RUN_EXIT.refusedStart, () => s.run(['run']));
  writeFileSync(cfgFile, saved);
  const other = bystander();
  writeFileSync(startLockFile(s.ctx().paths), JSON.stringify({ pid: other.pid, startTime: null }));
  await expect('transient refusal', RUN_EXIT.transient, () => s.run(['run']));
  rmSync(startLockFile(s.ctx().paths));

  // An internal error whose message holds a Key: only its class is printed.
  let out = '';
  const ctx = makeContext({ env: testEnv(s.root, s.botEnv('late0')), stdout: { write: (t) => { out += t; } }, stderr: { write: (t) => { out += t; } } });
  const code = await runForeground(ctx, { flags: {} }, { prepareStart: () => { throw new TypeError(`boom ${FAKE_KEY} ${APP_ID}`); }, serviceRefusal: () => null, startOwn });
  assert.equal(code, RUN_EXIT.internal, 'never 3 or 1');
  assert.match(out, /内部错误（TypeError）/);
  outputs.push(['internal error', out]);

  for (const [what, text] of outputs) {
    for (const c of canaries) assert.ok(!text.includes(c), `${what} printed a planted value`);
  }
  assert.ok(outputs.length >= 6);
});

test('a real prepareStart error passes through the class mapping: ConfigError is definitive', { timeout: 60000, skip: LINUX_ONLY }, async () => {
  const s = await stack('configerror');
  writeFileSync(join(s.root, 'config.json'), '{ not json');
  const r = await s.run(['run']);
  assert.equal(r.code, RUN_EXIT.refusedStart, r.err);
  assert.throws(() => prepareStart(s.ctx()));
});

// Signals need a process of their own: one SIGTERM is forwarded once, a second is ignored, and clo run ends after its bot.
function spawnRun(s, bot, extra = {}) {
  const env = cleanChildEnv({ ...testEnv(s.root, s.botEnv(bot)), ...extra });
  env.PATH = s.stubs;
  const child = spawn(NODE, [join(ROOT, 'src', 'cli', 'clo.mjs'), 'run'], { cwd: s.base, env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const done = new Promise((res) => child.on('exit', (code, signal) => res({ code, signal })));
  cleanups.push(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } });
  return { child, done, out: () => out };
}

test('SIGTERM while running: exactly one SIGTERM reaches the bot, a second is not forwarded, exit 0 after the bot', { timeout: 120000, skip: LINUX_ONLY }, async () => {
  const s = await stack('sigterm', { bot: 'stay' });
  const r = spawnRun(s, 'stay');
  const rec = await until(() => readPidRecord(s.ctx().paths), 'the bot record');
  await until(() => s.spawned(), 'the bot');
  r.child.kill('SIGTERM');
  await until(() => existsSync(join(s.root, 'signals.txt')), 'the bot to see the stop');
  r.child.kill('SIGTERM');
  const end = await r.done;
  assert.equal(alive(rec.pid), false, 'the bot was gone when clo run ended');
  assert.deepEqual(end, { code: 0, signal: null }, r.out());
  assert.equal(readFileSync(join(s.root, 'signals.txt'), 'utf8'), 'TERM\n', 'one SIGTERM, not two');
  assert.equal(existsSync(join(s.root, '.runtime', 'pids', 'gateway.json')), false);
  assert.equal(control(s, 'connected'), 'false');
});

test('SIGTERM during the clock wait: exit 0 with no spawn', { timeout: 120000, skip: LINUX_ONLY }, async () => {
  const s = await stack('sigclock', { bot: 'stay' });
  writeFileSync(join(s.root, 'clock.txt'), 'no\n');
  const r = spawnRun(s, 'stay', { CLO_TEST_CLOCK_WAIT_MS: '60000', CLO_TEST_CLOCK_POLL_MS: '200' });
  await until(() => /时钟还没有同步/.test(r.out()), 'the clock wait');
  r.child.kill('SIGTERM');
  const end = await r.done;
  assert.deepEqual(end, { code: 0, signal: null }, r.out());
  assert.equal(s.spawned(), false);
  assert.match(r.out(), /启动前收到停止信号，没有启动/);
});
