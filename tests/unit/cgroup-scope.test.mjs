// The warning clo start and clo status give when the bot lives in a systemd unit some other program ends: a desktop
// app's scope or service, or a login session. Pure on cgroup text; the reader runs against a /proc folder built here,
// never the real one, so the result is the same on every machine (a desktop terminal included).
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { cgroupRiskOf, classifyCgroup } from '../../src/cli/platform.mjs';
import { scopeWarning, scopeWarningOf } from '../../src/cli/lifecycle.mjs';
import { formatStatus } from '../../src/cli/status.mjs';
import { ROOT } from './_cli-helper.mjs';

const UM = '/user.slice/user-1000.slice/user@1000.service';
const v2 = (path) => `0::${path}\n`;
// The shape seen on the test machine (the app's name here is made up).
const APP_SCOPE = v2(`${UM}/app.slice/app-gnome-org.example.Editor-4242.scope`);

test('a desktop app\'s scope or service under app.slice is flagged', () => {
  assert.equal(classifyCgroup(APP_SCOPE), 'app-scope');
  assert.equal(classifyCgroup(v2(`${UM}/app.slice/app-flatpak-org.example.Chat-77.scope`)), 'app-scope');
  assert.equal(classifyCgroup(v2(`${UM}/app.slice/app-org.example.Term@a1b2.service`)), 'app-service');
  assert.equal(classifyCgroup(v2(`${UM}/app.slice/app-org.example.slice/app-org.example.Term-9.scope`)), 'app-scope', 'below a nested app slice');
  assert.equal(classifyCgroup(`${APP_SCOPE}\n`), 'app-scope', 'a blank line after it');
});

test('our own unit, a terminal tab, a systemd-run scope and other services are not flagged', () => {
  assert.equal(classifyCgroup(APP_SCOPE), 'app-scope', 'positive control');
  for (const path of [
    `${UM}/app.slice/clo-qq-manual.scope`,
    `${UM}/app.slice/clo-qq.service`,
    `${UM}/clo-qq.service`,
    `${UM}/app.slice/run-r0123abcd.scope`,
    `${UM}/app.slice/app-org.example.Term.slice/vte-spawn-0f0f.scope`,
    `${UM}/app.slice/dbus-:1.2-org.example.Term@0.service`,
    `${UM}/session.slice/pipewire.service`,
    `${UM}/init.scope`,
    `${UM}/app.slice`,
    '/system.slice/ssh.service',
    '/system.slice/app-foo.scope',
    '/app.slice/app-foo.scope',
    '/',
  ]) assert.equal(classifyCgroup(v2(path)), null, path);
});

test('a login session scope is flagged only with the user-<uid>.slice shape', () => {
  assert.equal(classifyCgroup(v2('/user.slice/user-1000.slice/session-3.scope')), 'session');
  assert.equal(classifyCgroup(v2('/user.slice/user-1000.slice/session-c1.scope')), 'session');
  assert.equal(classifyCgroup(v2('/user.slice/session-3.scope')), null);
  assert.equal(classifyCgroup(v2('/user.slice/user-x.slice/session-3.scope')), null);
  assert.equal(classifyCgroup(v2('/machine.slice/user-1000.slice/session-3.scope')), null);
  assert.equal(classifyCgroup(v2('/user.slice/user-1000.slice/session-3.scope/sub')), null);
});

test('cgroup v1, hybrid and unreadable text say nothing', () => {
  assert.equal(classifyCgroup(APP_SCOPE), 'app-scope', 'positive control: pure v2');
  const v1 = '12:pids:/user.slice/user-1000.slice/session-3.scope\n1:name=systemd:/user.slice/user-1000.slice/session-3.scope\n';
  assert.equal(classifyCgroup(v1), null, 'v1');
  assert.equal(classifyCgroup(`${v1}${APP_SCOPE}`), null, 'hybrid');
  for (const bad of ['', '\n', '0::', '0::relative/app-x.scope', '1::/user.slice/user-1000.slice/session-3.scope', null, undefined, 7]) {
    assert.equal(classifyCgroup(bad), null, String(bad));
  }
});

const roots = [];
after(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true });
});
function procWith(entries) {
  const dir = mkdtempSync(join(tmpdir(), 'clo-cgroup-'));
  roots.push(dir);
  const proc = join(dir, 'proc');
  for (const [pid, text] of Object.entries(entries)) {
    mkdirSync(join(proc, pid), { recursive: true });
    writeFileSync(join(proc, pid, 'cgroup'), text);
  }
  return { CLO_TEST_ROOT: dir, CLO_TEST_PROC_ROOT: proc };
}

test('cgroupRiskOf reads the PID\'s own file on Linux only, and in test mode only a test /proc', () => {
  const env = procWith({ 4242: APP_SCOPE, 4343: v2(`${UM}/app.slice/clo-qq-manual.scope`) });
  assert.equal(cgroupRiskOf(4242, env, { platform: 'linux' }), 'app-scope', 'positive control');
  assert.equal(cgroupRiskOf(4343, env, { platform: 'linux' }), null, 'our own scope');
  assert.equal(cgroupRiskOf(4242, env, { platform: 'win32' }), null, 'Windows');
  assert.equal(cgroupRiskOf(4242, env, { platform: 'darwin' }), null, 'macOS');
  assert.equal(cgroupRiskOf(9999, env, { platform: 'linux' }), null, 'no file');
  for (const pid of [0, -1, 1.5, '4242', null]) assert.equal(cgroupRiskOf(pid, env, { platform: 'linux' }), null, String(pid));
  assert.equal(cgroupRiskOf(4242, { CLO_TEST_ROOT: env.CLO_TEST_ROOT }, { platform: 'linux' }), null, 'test mode never reads the real /proc');
});

test('without a test /proc, test mode reads CLO_TEST_CGROUP_FILE for any PID, and only in test mode', () => {
  const dir = mkdtempSync(join(tmpdir(), 'clo-cgroup-file-'));
  roots.push(dir);
  const app = join(dir, 'app');
  const own = join(dir, 'own');
  writeFileSync(app, APP_SCOPE);
  writeFileSync(own, v2(`${UM}/app.slice/clo-qq-manual.scope`));
  assert.equal(cgroupRiskOf(4242, { CLO_TEST_ROOT: dir, CLO_TEST_CGROUP_FILE: app }, { platform: 'linux' }), 'app-scope', 'positive control');
  assert.equal(cgroupRiskOf(4242, { CLO_TEST_ROOT: dir, CLO_TEST_CGROUP_FILE: own }, { platform: 'linux' }), null, 'our own scope');
  assert.equal(cgroupRiskOf(4242, { CLO_TEST_ROOT: dir, CLO_TEST_CGROUP_FILE: join(dir, 'missing') }, { platform: 'linux' }), null, 'no file');
  assert.equal(cgroupRiskOf(4242, { CLO_TEST_ROOT: dir, CLO_TEST_CGROUP_FILE: app }, { platform: 'win32' }), null, 'Windows');
  // A test /proc wins: the PID's own file there is read, not the named one.
  const env = procWith({ 4242: v2(`${UM}/app.slice/clo-qq-manual.scope`) });
  assert.equal(cgroupRiskOf(4242, { ...env, CLO_TEST_CGROUP_FILE: app }, { platform: 'linux' }), null, 'the test /proc entry');
  // Outside test mode the file is ignored and the real /proc/<pid>/cgroup is read; a PID nobody holds there reads nothing.
  assert.equal(cgroupRiskOf(2 ** 22 + 7, { CLO_TEST_CGROUP_FILE: app }, { platform: 'linux' }), null, 'ignored outside test mode');
});

const devCtx = (env = {}) => ({ paths: { repoRoot: ROOT }, env: { CLO_TEST_ROOT: '/nonexistent-clo-root', ...env } });
const serverCtx = () => devCtx({ CLO_TEST_LAYOUT: 'server' });
const RAW = ['1000', 'gnome', 'Editor', '4242', 'org.example'];

test('the warning names the unit kind and the remedy, and no uid or app name', () => {
  const app = scopeWarning(devCtx(), 'app-scope', 'own');
  assert.equal(app, '注意：可洛进程在桌面应用的临时 scope（app-….scope）里。这个单元归那个应用管，不归可洛：那个应用（或者在它里面打开的终端）关闭或重启时，systemd 会结束整个单元，可洛进程也会被停掉。要避开，先 clo stop，再在项目文件夹里用 systemd-run --user --scope --unit=clo-qq-manual bash scripts/clo.sh start 启动；也可以用服务器版的 systemd 用户服务。这两种办法和现在一样都在你的用户 systemd 实例里，没开 linger 时，退出最后一个登录会话后也会停。程序不会替你运行这些命令。');
  const gw = scopeWarning(devCtx(), 'app-service', 'openclaw');
  assert.ok(gw.startsWith('注意：Gateway在桌面应用的服务（app-….service）里。'), gw);
  const session = scopeWarning(devCtx(), 'session', 'own');
  assert.ok(session.includes('登录会话的 scope（session-….scope）') && session.includes('KillUserProcesses=yes') && session.includes('程序没有检查'), session);
  // Both remedies move the bot into the user manager, which without linger stops at the last logout, while with logind's
  // default a process left in the session survives it. So for a session linger is a stated precondition, said before
  // the remedy, and the session text never claims the remedies fail "the same way" (同样) as now.
  const linger = session.indexOf('都要先开 linger（以 root 权限运行 loginctl enable-linger <用户>，要你自己运行，见 README 的“在 Linux 服务器上运行”）');
  assert.ok(linger > 0 && linger < session.indexOf('systemd-run --user --scope'), session);
  assert.ok(session.includes('反而比留在现在的会话里停得早'), session);
  assert.ok(!session.includes('同样') && !session.includes('和现在一样'), session);
  assert.ok(app.includes('和现在一样') && !app.includes('都要先开 linger'), 'positive control: an app unit is in the user manager already');
  const serverSession = scopeWarning(serverCtx(), 'session', 'openclaw');
  assert.ok(serverSession.includes('都要先开 linger') && serverSession.includes('先 bin/clo stop') && serverSession.includes('bin/clo install --start') && !serverSession.includes('scripts/clo.sh'), serverSession);
  const server = scopeWarning(serverCtx(), 'app-scope', 'own');
  assert.ok(server.includes('先 bin/clo stop') && server.includes('bin/clo install --start') && server.includes('systemd-run --user --scope --unit=clo-qq-manual bin/clo start'), server);
  assert.ok(!server.includes('scripts/clo.sh'), 'the server layout has no scripts/clo.sh');
  for (const text of [app, gw, session, server, serverSession]) {
    for (const raw of RAW) assert.ok(!text.includes(raw), `${raw} in ${text}`);
  }
  assert.equal(scopeWarning(devCtx(), null, 'own'), null);
  assert.equal(scopeWarning(devCtx(), 'other', 'own'), null);
});

test('scopeWarningOf reads the recorded PID, and status shows the line only when there is one', () => {
  const env = procWith({ 4242: APP_SCOPE, 4343: v2(`${UM}/app.slice/clo-qq-manual.scope`) });
  const ctx = devCtx(env);
  const expected = scopeWarning(ctx, 'app-scope', 'own');
  // On Linux the test /proc is read; elsewhere the reader is a no-op.
  const linux = process.platform === 'linux';
  assert.equal(scopeWarningOf(ctx, 4242, 'own'), linux ? expected : null);
  assert.equal(scopeWarningOf(ctx, 4343, 'own'), null);
  const base = { groups: [], db: null, pidState: 'running', pid: 4242, runtime: 'own', pidRuntime: 'own' };
  assert.ok(formatStatus({ ...base, scopeWarning: expected }).split('\n').includes(expected), 'positive control');
  assert.ok(!formatStatus({ ...base, scopeWarning: null }).includes('注意：'));
});
