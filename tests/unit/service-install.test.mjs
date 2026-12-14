// clo install and clo uninstall: the unit file against its golden, the systemctl and loginctl calls, idempotence, the
// refusals while a bot runs or another directory owns the service, and what they never touch. A temp HOME and
// XDG_RUNTIME_DIR, stub systemctl, loginctl and sudo on PATH; nothing reaches the real systemd. Linux only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { digestOf, processInfo, startLockFile } from '../../src/cli/lifecycle.mjs';
import { NO_RESTART_EXITS, RUN_EXIT } from '../../src/cli/run.mjs';
import { ALERT_SERVICE, ALERT_TIMER, alertServiceText, alertTimerText, STOP_TIMEOUT_SEC, UNIT_MARKER, UNIT_NAME, unitPath, unitText } from '../../src/cli/service.mjs';
import { CONSUMER_LEASE_KEY } from '../../src/clo-plugin/lib/channels/qq/lease.js';
import { cleanChildEnv } from '../harness/clean-env.mjs';
import { clo, dbOf, NODE, ROOT, withDb } from './_cli-helper.mjs';

const LINUX_ONLY = process.platform === 'linux' ? false : 'Linux only: systemd user units';
const BASH = ['/bin/bash', '/usr/bin/bash'].find((p) => existsSync(p));
const GOLDEN = join(ROOT, 'tests', 'fixtures', 'server', 'clo-qq.service');
const bases = [];
const children = [];
after(() => {
  for (const c of children) {
    try { process.kill(c.pid, 'SIGKILL'); } catch { /* gone */ }
  }
  bases.forEach((b) => rmSync(b, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
});

// Each stub logs its argv to <test root>/<name>.log. systemctl answers is-active from unit-state.txt (default
// inactive), and fails stop when stop-fails exists. loginctl answers from linger.txt, or fails when it is absent.
const SYSTEMCTL = `#!${BASH}
printf '%s\\n' "$*" >> "$CLO_TEST_ROOT/systemctl.log"
s=inactive
[ -f "$CLO_TEST_ROOT/unit-state.txt" ] && read -r s < "$CLO_TEST_ROOT/unit-state.txt"
case "$2" in
  is-active) echo "$s"; [ "$s" = active ] && exit 0; exit 3 ;;
  stop) [ -f "$CLO_TEST_ROOT/stop-fails" ] && exit 1; exit 0 ;;
esac
exit 0
`;
const LOGINCTL = `#!${BASH}
printf '%s\\n' "$*" >> "$CLO_TEST_ROOT/loginctl.log"
if [ -f "$CLO_TEST_ROOT/linger.txt" ]; then read -r v < "$CLO_TEST_ROOT/linger.txt"; echo "$v"; exit 0; fi
echo "Failed to get user: User clo-test is not logged in or lingering" >&2
exit 1
`;
const SUDO = `#!${BASH}
printf '%s\\n' "$*" >> "$CLO_TEST_ROOT/sudo.log"
exit 0
`;

function setup(label, { rootName = 'root' } = {}) {
  const base = mkdtempSync(join(tmpdir(), `clo-svc-${label}-`));
  bases.push(base);
  const stubs = join(base, 'stubs');
  const home = join(base, 'home');
  const xdg = join(base, 'xdg');
  for (const d of [stubs, home, xdg]) mkdirSync(d, { recursive: true });
  writeFileSync(join(xdg, 'bus'), '');
  for (const [name, text] of Object.entries({ systemctl: SYSTEMCTL, loginctl: LOGINCTL, sudo: SUDO })) {
    writeFileSync(join(stubs, name), text);
    chmodSync(join(stubs, name), 0o755);
  }
  const unitDir = join(home, '.config', 'systemd', 'user');
  const env = { CLO_TEST_LAYOUT: 'server', CLO_TEST_UID: '1000', CLO_TEST_USER: 'clo-test', PATH: stubs, HOME: home, XDG_RUNTIME_DIR: xdg };
  const s = { base, stubs, home, xdg, unitDir, unitFile: join(unitDir, UNIT_NAME), env };
  s.makeRoot = (name = rootName) => {
    const root = join(base, name);
    mkdirSync(join(root, 'bin'), { recursive: true });
    writeFileSync(join(root, 'bin', 'clo'), '#!/bin/sh\n');
    // A canary: install and uninstall never read .env. Mode 000 holds only against a non-root reader; the static
    // check in script-bans covers the rest.
    writeFileSync(join(root, '.env'), 'CLO_QQ_APP_SECRET=CANARY-SECRET-NEVER-READ\n', { mode: 0o000 });
    return root;
  };
  s.root = s.makeRoot();
  s.cli = (argv, { root = s.root, extra = {} } = {}) => clo(root, argv, { env: { ...env, ...extra } });
  s.log = (name, root = s.root) => (existsSync(join(root, `${name}.log`)) ? readFileSync(join(root, `${name}.log`), 'utf8').trim().split('\n').filter(Boolean) : []);
  s.clearLogs = (root = s.root) => ['systemctl', 'loginctl', 'sudo'].forEach((n) => rmSync(join(root, `${n}.log`), { force: true }));
  s.state = (state, root = s.root) => writeFileSync(join(root, 'unit-state.txt'), `${state}\n`);
  return s;
}

const NODE_REAL = realpathSync(process.execPath);
const expectedUnit = (root) => unitText({ root, node: NODE_REAL, noRestart: NO_RESTART_EXITS });

function bystander() {
  const child = spawn(NODE, ['-e', 'setInterval(() => {}, 1000)'], { cwd: tmpdir(), env: cleanChildEnv(), stdio: 'ignore', detached: true });
  children.push(child);
  return child;
}
function recordFor(root, pid, extra = {}) {
  const info = processInfo(pid);
  mkdirSync(join(root, '.runtime', 'pids'), { recursive: true });
  writeFileSync(join(root, '.runtime', 'pids', 'gateway.json'), JSON.stringify({ pid, startTime: info.startTime, commandDigest: digestOf(info.commandLine), port: null, runtime: 'own', ...extra }));
}
const dropRecord = (root) => rmSync(join(root, '.runtime', 'pids', 'gateway.json'), { force: true });

test('the golden unit: restart policy, no secrets, no sandboxing a user manager cannot do', () => {
  const golden = readFileSync(GOLDEN, 'utf8');
  assert.equal(unitText({ root: '/srv/clo/clo-server-0000000', node: '/usr/bin/node', noRestart: NO_RESTART_EXITS }), golden);
  assert.ok(golden.startsWith(UNIT_MARKER), 'the marker is the first line');
  assert.match(golden, /^Restart=on-failure$/m, 'positive control: the restart line is there');
  for (const banned of ['RestartSteps', 'RestartMaxDelaySec', 'ProtectSystem', 'PrivateTmp', 'EnvironmentFile', 'After=time-sync.target', 'After=network-online.target']) {
    assert.ok(!golden.includes(banned), banned);
  }
  const prevent = /^RestartPreventExitStatus=(.+)$/m.exec(golden)[1].split(' ').map(Number);
  assert.deepEqual(prevent, [RUN_EXIT.config, RUN_EXIT.refused, RUN_EXIT.terminal, RUN_EXIT.refusedStart, RUN_EXIT.startCap]);
  assert.deepEqual(prevent, [2, 3, 4, 78, 79]);
  assert.ok(!prevent.includes(RUN_EXIT.transient) && !prevent.includes(RUN_EXIT.failed), 'control: 75 and 5 are restarted');
  assert.deepEqual(golden.split('\n').filter((l) => l.startsWith('Environment')), ['Environment=CLO_NODE=/usr/bin/node']);
  assert.match(golden, new RegExp(`^TimeoutStopSec=${STOP_TIMEOUT_SEC}$`, 'm'));
  assert.match(golden, /^UMask=0077$/m);
  assert.match(golden, /^ExecStart=\/srv\/clo\/clo-server-0000000\/bin\/clo run --supervised-by clo-qq\.service$/m);
  assert.throws(() => unitText({ root: '/srv/a b', node: '/usr/bin/node', noRestart: NO_RESTART_EXITS }));
});

// The path is built with the platform's separators, and only a Linux user manager ever reads it.
test('the unit path is under HOME/.config/systemd/user', { skip: LINUX_ONLY }, () => {
  // The unit lives where the user manager reads it, whatever the shell's XDG_CONFIG_HOME says.
  assert.equal(unitPath({ HOME: '/h/u' }), '/h/u/.config/systemd/user/clo-qq.service');
  assert.equal(unitPath({ HOME: '/h/u', XDG_CONFIG_HOME: '/h/u/dots' }), '/h/u/.config/systemd/user/clo-qq.service');
});

test('install writes the unit, reloads and enables it, prints the linger step and never runs sudo', { skip: LINUX_ONLY }, async () => {
  const s = setup('first');
  const r = await s.cli(['install']);
  assert.equal(r.code, 0, r.err);
  assert.equal(readFileSync(s.unitFile, 'utf8'), expectedUnit(s.root));
  assert.equal(statSync(s.unitFile).mode & 0o777, 0o644);
  assert.deepEqual(s.log('systemctl'), ['--user daemon-reload', `--user enable ${UNIT_NAME}`], 'exactly these: no is-active for a unit that did not exist');
  assert.deepEqual(s.log('loginctl'), ['show-user clo-test --property=Linger --value']);
  assert.match(r.out, /没有开启 linger/);
  assert.match(r.out, /退出最后一个登录会话/);
  assert.match(r.out, /开机后也不会自动运行/);
  assert.match(r.out, /sudo loginctl enable-linger clo-test/);
  assert.deepEqual(s.log('sudo'), [], 'sudo is only named');

  // Linger on: no hint. Off: the hint.
  writeFileSync(join(s.root, 'linger.txt'), 'yes\n');
  const on = await s.cli(['install']);
  assert.equal(on.code, 0, on.err);
  assert.doesNotMatch(on.out, /linger/);
  writeFileSync(join(s.root, 'linger.txt'), 'no\n');
  assert.match((await s.cli(['install'])).out, /sudo loginctl enable-linger clo-test/);
  assert.deepEqual(s.log('sudo'), []);
  for (const line of s.log('systemctl')) assert.doesNotMatch(line, /import-environment|set-environment/);
});

test('a re-run changes nothing; --start adds a start; a changed unit while active gets the restart hint and no restart', { skip: LINUX_ONLY }, async () => {
  const s = setup('idem');
  writeFileSync(join(s.root, 'linger.txt'), 'yes\n');
  assert.equal((await s.cli(['install'])).code, 0);
  const past = new Date(Date.now() - 3600 * 1000);
  utimesSync(s.unitFile, past, past);
  const mtime = statSync(s.unitFile).mtimeMs;
  s.clearLogs();
  const again = await s.cli(['install']);
  assert.equal(again.code, 0, again.err);
  assert.match(again.out, /没有变化/);
  assert.equal(statSync(s.unitFile).mtimeMs, mtime, 'not rewritten');
  assert.deepEqual(s.log('systemctl'), [`--user is-active ${UNIT_NAME}`, '--user daemon-reload', `--user enable ${UNIT_NAME}`]);

  s.clearLogs();
  const started = await s.cli(['install', '--start']);
  assert.equal(started.code, 0, started.err);
  assert.deepEqual(s.log('systemctl'), [`--user is-active ${UNIT_NAME}`, '--user daemon-reload', `--user enable ${UNIT_NAME}`, `--user start ${UNIT_NAME}`]);

  // An older unit of this directory, running: rewritten, with the hint, and neither restarted nor started.
  writeFileSync(s.unitFile, `${expectedUnit(s.root)}# older\n`);
  s.state('active');
  s.clearLogs();
  const changed = await s.cli(['install', '--start']);
  assert.equal(changed.code, 0, changed.err);
  assert.equal(readFileSync(s.unitFile, 'utf8'), expectedUnit(s.root));
  assert.match(changed.out, /systemctl --user restart clo-qq 后生效/);
  assert.match(changed.out, /--start 不会重启它/);
  const calls = s.log('systemctl');
  assert.ok(calls.includes(`--user enable ${UNIT_NAME}`), 'positive control: it did call systemctl');
  assert.ok(!calls.some((c) => /\b(start|restart)\b/.test(c)), calls.join(' | '));
});

test("another unit file is never touched; a clo-qq.service clo install did not write is refused and left as it is", { skip: LINUX_ONLY }, async () => {
  const s = setup('other');
  mkdirSync(s.unitDir, { recursive: true });
  const other = join(s.unitDir, 'other.service');
  writeFileSync(other, '[Service]\nExecStart=/bin/true\n');
  const past = new Date(Date.now() - 3600 * 1000);
  utimesSync(other, past, past);
  const ok = await s.cli(['install']);
  assert.equal(ok.code, 0, ok.err);
  const un = await s.cli(['uninstall']);
  assert.equal(un.code, 0, un.err);
  assert.equal(readFileSync(other, 'utf8'), '[Service]\nExecStart=/bin/true\n');
  assert.equal(Math.floor(statSync(other).mtimeMs / 1000), Math.floor(past.getTime() / 1000));
  assert.ok(s.log('systemctl').length > 0, 'positive control: systemctl was called');
  assert.ok(!s.log('systemctl').some((l) => l.includes('other')), 'never named');

  const foreign = '[Unit]\nDescription=someone else\n[Service]\nExecStart=/opt/x\n';
  writeFileSync(s.unitFile, foreign);
  s.clearLogs();
  const refused = await s.cli(['install']);
  assert.notEqual(refused.code, 0);
  assert.match(refused.err, /不是 clo install 写的/);
  assert.equal(readFileSync(s.unitFile, 'utf8'), foreign);
  const unRefused = await s.cli(['uninstall']);
  assert.notEqual(unRefused.code, 0);
  assert.equal(readFileSync(s.unitFile, 'utf8'), foreign);
  assert.deepEqual(s.log('systemctl'), [], 'no call for a foreign unit');
});

test('install refuses while a bot runs outside systemd, a lease is live or unreadable, or a start is under way', { timeout: 120000, skip: LINUX_ONLY }, async () => {
  const s = setup('busy');
  writeFileSync(join(s.root, 'linger.txt'), 'yes\n');
  const other = bystander();
  const installs = async (what) => {
    const r = await s.cli(['install']);
    assert.equal(r.code, 0, `${what}: ${r.err}`);
    rmSync(s.unitFile, { force: true });
  };
  const refuses = async (what, re) => {
    const r = await s.cli(['install']);
    assert.notEqual(r.code, 0, what);
    assert.match(r.err, re, what);
    assert.equal(existsSync(s.unitFile), false, `${what}: no unit written`);
  };

  // A bot clo start runs.
  recordFor(s.root, other.pid);
  await refuses('clo start bot', /先 clo stop/);
  dropRecord(s.root);
  await installs('control: after it is gone');
  // A manual clo run.
  recordFor(s.root, other.pid, { supervisor: 'foreground', runner: process.pid });
  await refuses('foreground record', /先 clo stop/);
  // The service itself runs it: a re-install is allowed.
  recordFor(s.root, other.pid, { supervisor: 'systemd', runner: process.pid });
  withDb(s.root, (store) => store.setControl(CONSUMER_LEASE_KEY, `${other.pid}:t`, 'test'));
  await installs('control: the systemd record and its own lease');
  dropRecord(s.root);
  // The same lease with no record: an untracked bot.
  await refuses('live untracked lease', new RegExp(`进程 ${other.pid}`));
  withDb(s.root, (store) => store.delControl(CONSUMER_LEASE_KEY));
  await installs('control: lease gone');
  // A lease that cannot be read.
  withDb(s.root, (store) => store.setControl(CONSUMER_LEASE_KEY, `${other.pid}:t`, 'test'));
  const db = new DatabaseSync(dbOf(s.root));
  db.exec("ALTER TABLE control RENAME TO control_real; CREATE VIEW control AS SELECT key, value, json('not json') AS updated_at, updated_by FROM control_real;");
  db.close();
  await refuses('unreadable lease', /读不出来/);
  const fix = new DatabaseSync(dbOf(s.root));
  fix.exec('DROP VIEW control; ALTER TABLE control_real RENAME TO control;');
  fix.exec(`DELETE FROM control WHERE key = '${CONSUMER_LEASE_KEY}'`);
  fix.close();
  await installs('control: readable again');
  // A start lock held by a live process.
  mkdirSync(join(s.root, '.runtime', 'pids'), { recursive: true });
  const ctxPaths = { pidFile: join(s.root, '.runtime', 'pids', 'gateway.json') };
  writeFileSync(startLockFile(ctxPaths), JSON.stringify({ pid: other.pid, startTime: null }));
  await refuses('start lock', /正在启动/);
  rmSync(startLockFile(ctxPaths));
  await installs('control: lock released');
});

test('one installed root: another directory cannot take over while it runs, and needs --move with the data copied when it is stopped', { skip: LINUX_ONLY }, async () => {
  const s = setup('roots');
  const a = s.root;
  const b = s.makeRoot('rootB');
  writeFileSync(join(a, 'linger.txt'), 'yes\n');
  writeFileSync(join(b, 'linger.txt'), 'yes\n');
  assert.equal((await s.cli(['install'], { root: a })).code, 0);
  const unitA = readFileSync(s.unitFile, 'utf8');

  s.state('active', b);
  const busy = await s.cli(['install'], { root: b });
  assert.notEqual(busy.code, 0);
  assert.match(busy.err, /systemctl --user stop clo-qq/);
  s.state('unknown', b);
  assert.notEqual((await s.cli(['install'], { root: b })).code, 0, 'a state that cannot be read counts as running');

  s.state('inactive', b);
  const noMove = await s.cli(['install'], { root: b });
  assert.notEqual(noMove.code, 0);
  assert.match(noMove.err, /--move/);
  const noData = await s.cli(['install', '--move'], { root: b });
  assert.notEqual(noData.code, 0);
  assert.match(noData.err, /clo\.db/);
  assert.equal(readFileSync(s.unitFile, 'utf8'), unitA, 'the unit still names A');

  const unFromB = await s.cli(['uninstall'], { root: b });
  assert.notEqual(unFromB.code, 0);
  assert.match(unFromB.err, /另一个目录/);
  assert.ok(existsSync(s.unitFile));

  // The data copied over (as cp -a would), but the old directory runs a bot of its own, started by clo start while the
  // unit was stopped: --move --start would be a second consumer. Refused, with no systemctl start.
  mkdirSync(join(b, '.runtime', 'clo'), { recursive: true });
  writeFileSync(dbOf(b), '');
  writeFileSync(join(b, 'config.json'), '{}\n');
  const oldBot = bystander();
  recordFor(a, oldBot.pid);
  s.clearLogs(b);
  const oldRuns = await s.cli(['install', '--move', '--start'], { root: b });
  assert.notEqual(oldRuns.code, 0);
  assert.match(oldRuns.err, new RegExp(`进程 ${oldBot.pid} 正在运行`));
  assert.match(oldRuns.err, /bin\/clo stop/);
  assert.ok(!s.log('systemctl', b).some((l) => /\b(start|enable|daemon-reload)\b/.test(l)), s.log('systemctl', b).join(' | '));
  assert.equal(readFileSync(s.unitFile, 'utf8'), unitA, 'the unit still names A');
  dropRecord(a);
  // A start under way in the old directory: refused too.
  mkdirSync(join(a, '.runtime', 'pids'), { recursive: true });
  const lockA = startLockFile({ pidFile: join(a, '.runtime', 'pids', 'gateway.json') });
  writeFileSync(lockA, JSON.stringify({ pid: oldBot.pid, startTime: null }));
  const oldStarting = await s.cli(['install', '--move'], { root: b });
  assert.notEqual(oldStarting.code, 0);
  assert.match(oldStarting.err, /启动正在进行/);
  rmSync(lockA);

  // Control: the old directory is idle, so it moves. It has no moved-out lock (a copy by hand), which is only noted.
  const moved = await s.cli(['install', '--move'], { root: b });
  assert.equal(moved.code, 0, moved.err);
  assert.equal(readFileSync(s.unitFile, 'utf8'), expectedUnit(b));
  assert.match(moved.out, /没有迁出锁.*clo move export \/ import/);

  // The next move away from B, after clo move export locked it: the same install, and no such note. The locked
  // directory itself refuses to install.
  const c = s.makeRoot('rootC');
  writeFileSync(join(c, 'linger.txt'), 'yes\n');
  mkdirSync(join(c, '.runtime', 'clo'), { recursive: true });
  writeFileSync(dbOf(c), '');
  writeFileSync(join(c, 'config.json'), '{}\n');
  writeFileSync(join(b, 'clo-moved-out.json'), JSON.stringify({ format: 1, kind: 'clo-moved-out', bundleId: '0123456789abcdef', exportedAt: '2026-12-01T00:00:00.000Z' }));
  const lockedOld = await s.cli(['install'], { root: b });
  assert.notEqual(lockedOld.code, 0);
  assert.match(lockedOld.err, /已经迁出/);
  const movedC = await s.cli(['install', '--move'], { root: c });
  assert.equal(movedC.code, 0, movedC.err);
  assert.doesNotMatch(movedC.out, /没有迁出锁/);
  assert.equal(readFileSync(s.unitFile, 'utf8'), expectedUnit(c));
});

test('uninstall stops through systemd, then disables, resets and removes the unit; it keeps the unit when the stop fails', { skip: LINUX_ONLY }, async () => {
  const s = setup('uninstall');
  writeFileSync(join(s.root, 'linger.txt'), 'yes\n');
  assert.equal((await s.cli(['install'])).code, 0);
  s.clearLogs();
  const un = await s.cli(['uninstall']);
  assert.equal(un.code, 0, un.err);
  assert.deepEqual(s.log('systemctl'), [`--user stop ${UNIT_NAME}`, `--user is-active ${UNIT_NAME}`, `--user disable ${UNIT_NAME}`, `--user reset-failed ${UNIT_NAME}`, '--user daemon-reload']);
  assert.equal(existsSync(s.unitFile), false);
  s.clearLogs();
  const twice = await s.cli(['uninstall']);
  assert.equal(twice.code, 0);
  assert.match(twice.out, /没有安装/);
  assert.deepEqual(s.log('systemctl'), []);

  // Stop fails.
  assert.equal((await s.cli(['install'])).code, 0);
  writeFileSync(join(s.root, 'stop-fails'), '');
  s.clearLogs();
  const failed = await s.cli(['uninstall']);
  assert.notEqual(failed.code, 0);
  assert.ok(existsSync(s.unitFile), 'the unit file is kept');
  assert.ok(!s.log('systemctl').some((l) => /disable|daemon-reload/.test(l)), s.log('systemctl').join(' | '));
  rmSync(join(s.root, 'stop-fails'));
  // Stop returns, but the unit still reads active.
  s.state('active');
  s.clearLogs();
  const still = await s.cli(['uninstall']);
  assert.notEqual(still.code, 0);
  assert.ok(existsSync(s.unitFile));
  assert.ok(!s.log('systemctl').some((l) => /disable/.test(l)));
  s.state('inactive');
  assert.equal((await s.cli(['uninstall'])).code, 0, 'control: once it is down');
  assert.equal(existsSync(s.unitFile), false);
  assert.deepEqual(s.log('sudo'), []);
});

test('refused: root, no user bus, the dev layout, a missing launcher, and paths systemd would mangle', { skip: LINUX_ONLY }, async () => {
  const s = setup('refuse');
  writeFileSync(join(s.root, 'linger.txt'), 'yes\n');
  const asRoot = await s.cli(['install'], { extra: { CLO_TEST_UID: '0' } });
  assert.notEqual(asRoot.code, 0);
  assert.match(asRoot.err, /root/);
  const noBus = await s.cli(['install'], { extra: { XDG_RUNTIME_DIR: '' } });
  assert.notEqual(noBus.code, 0);
  assert.match(noBus.err, /machinectl shell/);
  rmSync(join(s.xdg, 'bus'));
  assert.match((await s.cli(['install'])).err, /连不上你的 systemd 用户实例/);
  // XDG_CONFIG_HOME pointing away from ~/.config: the manager would not find a unit written there.
  for (const cmd of ['install', 'uninstall']) {
    const r = await s.cli([cmd], { extra: { XDG_CONFIG_HOME: join(s.home, 'dotfiles') } });
    assert.notEqual(r.code, 0, cmd);
    assert.match(r.err, /XDG_CONFIG_HOME/, cmd);
  }
  assert.equal(existsSync(join(s.home, 'dotfiles')), false, 'nothing written under it');
  writeFileSync(join(s.xdg, 'bus'), '');
  const dev = await s.cli(['install'], { extra: { CLO_TEST_LAYOUT: 'dev' } });
  assert.notEqual(dev.code, 0);
  assert.match(dev.err, /clo start/);
  const devUn = await s.cli(['uninstall'], { extra: { CLO_TEST_LAYOUT: 'dev' } });
  assert.notEqual(devUn.code, 0);
  assert.deepEqual(s.log('systemctl'), [], 'no call for any of these');
  assert.equal(existsSync(s.unitFile), false);

  for (const name of ['a b', 'a%b', 'a$b', 'a\\b']) {
    const root = s.makeRoot(name);
    const r = await s.cli(['install'], { root });
    assert.notEqual(r.code, 0, name);
    assert.match(r.err, /处理不了的字符/, name);
    assert.equal(existsSync(s.unitFile), false, name);
  }
  // Only the manager's private socket, no session bus (no dbus-user-session): systemctl --user still reaches the
  // manager, so install and uninstall go ahead. XDG_CONFIG_HOME equal to ~/.config is the default and passes.
  rmSync(join(s.xdg, 'bus'));
  mkdirSync(join(s.xdg, 'systemd'), { recursive: true });
  writeFileSync(join(s.xdg, 'systemd', 'private'), '');
  const privateOnly = await s.cli(['install'], { extra: { XDG_CONFIG_HOME: join(s.home, '.config') } });
  assert.equal(privateOnly.code, 0, privateOnly.err);
  assert.ok(existsSync(s.unitFile));
  const unPrivate = await s.cli(['uninstall']);
  assert.equal(unPrivate.code, 0, unPrivate.err);
  assert.equal(existsSync(s.unitFile), false);
  rmSync(join(s.xdg, 'systemd'), { recursive: true });
  assert.match((await s.cli(['install'])).err, /连不上你的 systemd 用户实例/, 'neither socket: refused');
  writeFileSync(join(s.xdg, 'bus'), '');
  rmSync(join(s.root, 'bin', 'clo'));
  assert.match((await s.cli(['install'])).err, /没有 bin\/clo/);
  writeFileSync(join(s.root, 'bin', 'clo'), '#!/bin/sh\n');
  const ok = await s.cli(['install']);
  assert.equal(ok.code, 0, `control: a plain root installs: ${ok.err}`);
  // The canary .env is still there, unread and unchanged.
  assert.equal(statSync(join(s.root, '.env')).mode & 0o777, 0o000);
  assert.ok(!ok.out.includes('CANARY') && !ok.err.includes('CANARY'));
});

// The optional failure webhook units (clo install --alert-webhook). Offline only: stub systemctl, no real timer.
test('install --alert-webhook adds the push service, its timer and OnFailure; a plain re-run keeps them; --no-alert-webhook removes them', { skip: LINUX_ONLY }, async () => {
  const s = setup('alert');
  writeFileSync(join(s.root, 'linger.txt'), 'yes\n');
  const plain = await s.cli(['install']);
  assert.equal(plain.code, 0, plain.err);
  const svc = join(s.unitDir, ALERT_SERVICE);
  const timer = join(s.unitDir, ALERT_TIMER);
  assert.equal(existsSync(svc) || existsSync(timer), false, 'off unless asked for');
  assert.doesNotMatch(readFileSync(s.unitFile, 'utf8'), /OnFailure/, 'and no OnFailure line');
  s.clearLogs();

  const on = await s.cli(['install', '--alert-webhook']);
  assert.equal(on.code, 0, on.err);
  assert.equal(readFileSync(s.unitFile, 'utf8'), unitText({ root: s.root, node: NODE_REAL, noRestart: NO_RESTART_EXITS, alert: true }));
  assert.match(readFileSync(s.unitFile, 'utf8'), new RegExp(`^OnFailure=${ALERT_SERVICE.replace('.', '\\.')}$`, 'm'));
  assert.equal(readFileSync(svc, 'utf8'), alertServiceText({ root: s.root, node: NODE_REAL }));
  assert.equal(readFileSync(timer, 'utf8'), alertTimerText());
  assert.match(readFileSync(svc, 'utf8'), /^ExecStart=.+\/bin\/clo alerts push --by systemd$/m);
  assert.match(readFileSync(svc, 'utf8'), /^Type=oneshot$/m);
  assert.match(readFileSync(timer, 'utf8'), /^OnUnitActiveSec=5min$/m);
  for (const t of [readFileSync(svc, 'utf8'), readFileSync(timer, 'utf8')]) {
    assert.ok(t.startsWith(UNIT_MARKER));
    assert.doesNotMatch(t, /EnvironmentFile|WEBHOOK|CANARY/, 'no address and no secret in a unit');
  }
  assert.deepEqual(s.log('systemctl').filter((l) => l.includes('alert')), [`--user enable ${ALERT_TIMER}`, `--user start ${ALERT_TIMER}`]);
  assert.match(on.out, /只做了离线测试/);

  // A plain re-run (as clo upgrade and clo install --move do) keeps them.
  s.clearLogs();
  const again = await s.cli(['install']);
  assert.equal(again.code, 0, again.err);
  assert.ok(existsSync(svc) && existsSync(timer), 'kept');
  assert.match(readFileSync(s.unitFile, 'utf8'), /OnFailure/, 'kept in the bot unit too');

  const off = await s.cli(['install', '--no-alert-webhook']);
  assert.equal(off.code, 0, off.err);
  assert.equal(existsSync(svc) || existsSync(timer), false, 'removed');
  assert.doesNotMatch(readFileSync(s.unitFile, 'utf8'), /OnFailure/);
  assert.ok(s.log('systemctl').includes(`--user disable ${ALERT_TIMER}`));
  assert.equal((await s.cli(['install', '--alert-webhook', '--no-alert-webhook'])).code, 1, 'not both');

  // A file clo install did not write is never touched.
  writeFileSync(timer, '[Timer]\n');
  const foreign = await s.cli(['install', '--alert-webhook']);
  assert.notEqual(foreign.code, 0);
  assert.match(foreign.err, /不是 clo install 写的/);
  assert.equal(readFileSync(timer, 'utf8'), '[Timer]\n');
  assert.deepEqual(s.log('sudo'), []);
});

test('uninstall removes the failure webhook units with the service', { skip: LINUX_ONLY }, async () => {
  const s = setup('alert-un');
  writeFileSync(join(s.root, 'linger.txt'), 'yes\n');
  assert.equal((await s.cli(['install', '--alert-webhook'])).code, 0);
  assert.ok(existsSync(join(s.unitDir, ALERT_TIMER)), 'positive control: installed');
  s.clearLogs();
  const r = await s.cli(['uninstall']);
  assert.equal(r.code, 0, r.err);
  assert.equal(existsSync(join(s.unitDir, ALERT_SERVICE)) || existsSync(join(s.unitDir, ALERT_TIMER)) || existsSync(s.unitFile), false);
  assert.ok(s.log('systemctl').includes(`--user stop ${ALERT_TIMER}`));
  assert.ok(s.log('systemctl').includes(`--user disable ${ALERT_TIMER}`));
});

test('a push in the server layout adds bot_failed once per failed spell, and bot_down after two runs on the same stale heartbeat', { skip: LINUX_ONLY }, async () => {
  const s = setup('alert-watch');
  writeFileSync(join(s.root, 'linger.txt'), 'yes\n');
  assert.equal((await s.cli(['install', '--alert-webhook'])).code, 0);
  // No address in .env: the watch still runs, nothing is sent.
  rmSync(join(s.root, '.env'), { force: true });
  writeFileSync(join(s.root, '.env'), 'CLO_QQ_APP_ID=x\n', { mode: 0o600 });
  const kinds = () => withDb(s.root, (st) => st.listAlerts({ unackedOnly: true }).map((a) => a.kind));
  const push = async () => {
    const r = await s.cli(['alerts', 'push', '--from', 'systemd']);
    assert.equal(r.code, 0, r.err);
  };
  s.state('active');
  withDb(s.root, (st) => st.setControl('heartbeat_at', Date.now(), 'test'));
  await push();
  assert.deepEqual(kinds(), [], 'fresh heartbeat: nothing');
  s.state('failed');
  await push();
  await push();
  assert.deepEqual(kinds(), ['bot_failed'], 'once per spell');
  s.state('inactive');
  await push();
  s.state('failed');
  await push();
  assert.deepEqual(kinds(), ['bot_failed', 'bot_failed'], 'a new spell after it left failed');

  s.state('active');
  withDb(s.root, (st) => st.setControl('heartbeat_at', Date.now() - 10 * 60000, 'test'));
  await push();
  assert.deepEqual(kinds().filter((k) => k === 'bot_down'), [], 'one stale run is not enough (a bot that just started)');
  await push();
  await push();
  assert.deepEqual(kinds().filter((k) => k === 'bot_down'), ['bot_down'], 'two runs on the same stale value: one alert');
  withDb(s.root, (st) => st.setControl('heartbeat_at', Date.now(), 'test'));
  await push();
  withDb(s.root, (st) => st.setControl('heartbeat_at', Date.now() - 10 * 60000, 'test'));
  await push();
  await push();
  assert.deepEqual(kinds().filter((k) => k === 'bot_down'), ['bot_down', 'bot_down'], 'a new spell after a fresh beat');
});
