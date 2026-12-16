// The server layout: how it is detected, the Node range, the host runtime refused, and the doctor checks that change.
// Every refusal has its control in the same test. Offline: nothing here reaches a network or runs systemd.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createHash } from 'node:crypto';
import { assertNoEnvProxy, envProxyMessage, makeContext } from '../../src/cli/common.mjs';
import { CONFIG_LEVEL, formatDoctor, releaseManifestProblems, runDoctor } from '../../src/cli/doctor.mjs';
import { layoutOf, NODE_ENGINES, nodeGateMessage, nodeInEngines, SERVER_MARKER } from '../../src/cli/layout.mjs';
import { assertNoRecordedGateway, ownEnv, privateNode, processInfo, runtimeNode, digestOf } from '../../src/cli/lifecycle.mjs';
import { NO_RESTART_EXITS, RUN_EXIT } from '../../src/cli/run.mjs';
import { STOP_TIMEOUT_SEC, stopCommandFor, supervisorOf, SYSTEMCTL_STOP, UNIT_MARKER, UNIT_NAME, unitRootOf } from '../../src/cli/service.mjs';
import { ABORT_GRACE_MS, STOP_GRACE_MS } from '../../src/clo-plugin/lib/core/gate.js';
import { LIVENESS_RESTARTS_PER_DAY as FROM_STARTUP, takeRestartSlot as slotFromStartup } from '../../src/clo-plugin/lib/channels/qq/startup.js';
import { LIVENESS_RESTARTS_PER_DAY, takeRestartSlot } from '../../src/clo-plugin/lib/channels/qq/restartCap.js';
import { clo, configOf, enabledConfig, fakeProvider, makeRoot, NET_GUARD, ROOT, testEnv } from './_cli-helper.mjs';

const roots = [];
const temps = [];
after(() => {
  roots.forEach((r) => r.cleanup());
  temps.forEach((d) => rmSync(d, { recursive: true, force: true }));
});
const temp = (label) => {
  const d = mkdtempSync(join(tmpdir(), `clo-layout-${label}-`));
  temps.push(d);
  return d;
};
const quiet = { write() {} };
const ctxOf = (root, env = {}) => makeContext({ env: testEnv(root, { CLO_TEST_NODE_IMPORT: NET_GUARD, ...env }), fetch: () => { throw new Error('no network'); }, stdout: quiet, stderr: quiet });
const SERVER = { CLO_TEST_LAYOUT: 'server' };
// The console refuses the server layout anywhere but Linux (exit 78), so a test that runs a command there runs on Linux
// only. The layout detection, the Node range and doctor called in-process are not commands and run everywhere.
const LINUX_ONLY = process.platform === 'linux' ? false : 'Linux only: the server layout';

test('layout: the marker or a missing scripts/ makes the server layout; test mode alone may ask for it', () => {
  const dev = temp('dev');
  mkdirSync(join(dev, 'scripts'));
  assert.equal(layoutOf(dev, {}), 'dev', 'control: a tree with scripts/ and no marker is the repository');
  writeFileSync(join(dev, SERVER_MARKER), '{}');
  assert.equal(layoutOf(dev, {}), 'server', 'the marker wins');
  rmSync(join(dev, SERVER_MARKER));
  assert.equal(layoutOf(dev, {}), 'dev');

  // A release with its marker deleted is still a release: scripts/ is never shipped.
  const release = temp('release');
  assert.equal(layoutOf(release, {}), 'server');

  assert.equal(layoutOf(dev, { CLO_TEST_LAYOUT: 'server' }), 'dev', 'CLO_TEST_LAYOUT means nothing outside test mode');
  assert.equal(layoutOf(dev, { CLO_TEST_ROOT: dev, CLO_TEST_LAYOUT: 'server' }), 'server', 'test mode may ask for it');
  assert.equal(layoutOf(dev, { CLO_TEST_ROOT: dev, CLO_TEST_LAYOUT: 'dev' }), 'dev');
  assert.equal(layoutOf(ROOT, {}), 'dev', 'the repository itself is the dev layout');
  assert.match(readFileSync(join(ROOT, '.gitignore'), 'utf8'), /^\/clo-server\.json$/m, 'a stray marker never reaches the repository');
});

test('Node range: >=24.22.1 <25, strict x.y.z, and the same numbers in package.json and the launcher', () => {
  const table = [['24.22.1', true], ['24.22.2', true], ['24.23.0', true], ['24.99.9', true], ['24.22.0', false], ['24.21.9', false], ['25.0.0', false], ['22.11.0', false], ['23.99.99', false], ['v24.22.1', false], ['24.22', false], ['24.22.1-pre', false], ['', false], [undefined, false], ['junk', false]];
  for (const [v, want] of table) assert.equal(nodeInEngines(v), want, String(v));
  assert.equal(nodeInEngines(process.versions.node), true, 'control: the Node these tests run on is in range');
  assert.equal(JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).engines.node, NODE_ENGINES);
  assert.match(nodeGateMessage('22.1.0'), /需要 Node 24（>=24\.22\.1 <25），现在是 22\.1\.0/);
  const launcher = readFileSync(join(ROOT, 'server', 'bin', 'clo'), 'utf8');
  assert.ok(launcher.includes(NODE_ENGINES), 'the launcher names the range');
  assert.match(launcher, /"\$major" -eq 24 \] && \{ \[ "\$minor" -gt 22 \] \|\| \{ \[ "\$minor" -eq 22 \] && \[ "\$patch" -ge 1 \]/, 'and checks the same numbers');
  assert.ok(readFileSync(join(ROOT, 'server', 'bin', 'clo')).every((b) => b < 128), 'the launcher is ASCII');
  assert.match(readFileSync(join(ROOT, '.gitattributes'), 'utf8'), /^server\/bin\/clo text eol=lf$/m);
});

test('the bot env: INVOCATION_ID and JOURNAL_STREAM never reach it, so it keeps writing to gateway.log only', () => {
  const r = makeRoot('journal', null);
  roots.push(r);
  const ctx = ctxOf(r.root, SERVER);
  const parent = { ...ctx.env, INVOCATION_ID: 'abc', JOURNAL_STREAM: '8:123', MANAGERPID: '1', NOTIFY_SOCKET: '/run/x' };
  const env = ownEnv(ctx.paths, parent, { secrets: { CLO_QQ_APP_ID: 'APP' } });
  for (const k of ['INVOCATION_ID', 'JOURNAL_STREAM', 'MANAGERPID', 'NOTIFY_SOCKET']) assert.equal(env[k], undefined, k);
  assert.equal(env.CLO_TEST_ROOT, r.root, 'control: an allowlisted test name does pass');
  assert.equal(env.CLO_QQ_APP_ID, 'APP', 'control: and the secret it was given');
});

test('runtimeNode: the system Node (this process) in the server layout, the private Node in dev', () => {
  const r = makeRoot('node', null);
  roots.push(r);
  const server = ctxOf(r.root, SERVER);
  const dev = ctxOf(r.root);
  assert.equal(runtimeNode(server.paths, server.env), process.execPath);
  assert.equal(runtimeNode(dev.paths, dev.env), privateNode(dev.paths));
  assert.notEqual(privateNode(dev.paths), '', 'control: the private path is a path');
  if (process.platform !== 'win32') {
    assert.equal(ownEnv(server.paths, server.env).PATH, join(process.execPath, '..'), 'the child PATH follows the Node it runs on');
    assert.equal(ownEnv(dev.paths, dev.env).PATH, join(privateNode(dev.paths), '..'));
  }
});

test('dev layout: a config that names another runtime is refused by apply; own applies', async () => {
  const r = makeRoot('hostdev', enabledConfig());
  roots.push(r);
  const env = { CLO_TEST_NODE_IMPORT: NET_GUARD };
  const cfg = configOf(r.root);
  cfg.runtime = 'openclaw';
  writeFileSync(join(r.root, 'config.json'), JSON.stringify(cfg, null, 2));
  const refused = await clo(r.root, ['apply'], { env });
  assert.notEqual(refused.code, 0);
  assert.match(refused.err, /runtime/);
  cfg.runtime = 'own';
  writeFileSync(join(r.root, 'config.json'), JSON.stringify(cfg, null, 2));
  const own = await clo(r.root, ['apply'], { env });
  assert.equal(own.code, 0, `control: own applies in the dev layout: ${own.err}`);
});

test('server layout: a config that names another runtime is refused; own, named or not, applies and doctor passes', { skip: LINUX_ONLY }, async () => {
  const r = makeRoot('host', enabledConfig());
  roots.push(r);
  const env = { CLO_TEST_NODE_IMPORT: NET_GUARD, ...SERVER };
  // A config that names no runtime runs on own, so the server layout takes its writes.
  assert.equal(configOf(r.root).runtime, undefined, 'control: no runtime named');
  assert.equal((await clo(r.root, ['model', 'refresh'], { fetch: fakeProvider().fetch, env })).code, 0);
  const cfg = configOf(r.root);
  cfg.runtime = 'openclaw';
  writeFileSync(join(r.root, 'config.json'), JSON.stringify(cfg, null, 2));
  const refused = await clo(r.root, ['model', 'refresh'], { fetch: fakeProvider().fetch, env });
  assert.notEqual(refused.code, 0, 'a config write refuses a runtime this build does not have');
  const applied = await clo(r.root, ['apply'], { env });
  assert.notEqual(applied.code, 0);
  assert.match(applied.err, /runtime/);
  const devApplied = await clo(r.root, ['apply'], { env: { CLO_TEST_NODE_IMPORT: NET_GUARD } });
  assert.notEqual(devApplied.code, 0, 'the dev layout refuses it the same way');

  cfg.runtime = 'own';
  writeFileSync(join(r.root, 'config.json'), JSON.stringify(cfg, null, 2));
  const own = await clo(r.root, ['apply'], { env });
  assert.equal(own.code, 0, `control: own applies in the server layout: ${own.err}`);
  const ownReport = runDoctor(ctxOf(r.root, SERVER), { level: CONFIG_LEVEL });
  assert.equal(ownReport.layout, 'server');
  assert.deepEqual(ownReport.failed, [], formatDoctor(ownReport));
});

test('doctor in the server layout: node_engines instead of private_node; CLAUDE.md and .gitignore are not checked', { skip: LINUX_ONLY }, async () => {
  const r = makeRoot('doctorserver', { ...enabledConfig(), runtime: 'own' });
  roots.push(r);
  assert.equal((await clo(r.root, ['model', 'refresh'], { fetch: fakeProvider().fetch, env: SERVER })).code, 0);
  const ids = (env) => runDoctor(ctxOf(r.root, env), { level: CONFIG_LEVEL }).checks.map((c) => c.id);
  const server = ids(SERVER);
  const dev = ids({});
  for (const id of ['claude_md_baseline', 'gitignore', 'private_node']) {
    assert.ok(dev.includes(id), `control: dev runs ${id}`);
    assert.ok(!server.includes(id), `server skips ${id}`);
  }
  for (const id of ['node_engines', 'release_manifest']) {
    assert.ok(server.includes(id), `server runs ${id}`);
    assert.ok(!dev.includes(id), `dev does not run ${id}`);
  }
  const check = (id) => runDoctor(ctxOf(r.root, SERVER), { level: CONFIG_LEVEL }).checks.find((c) => c.id === id);
  assert.equal(check('node_engines').ok, true);
  assert.equal(check('lock_versions').ok, true, check('lock_versions').detail);
  // The repository put into the server layout by a test is not a release (no marker file): a reminder only. In a real
  // release the same finding fails and stops a start (tests/unit/release-integrity.test.mjs).
  assert.equal(check('release_manifest').severity, 'warn');
  assert.equal(check('release_modules').severity, 'warn');
});

test('doctor in the dev layout: private_node, CLAUDE.md and .gitignore are checked; node_engines and release_manifest are not', async () => {
  // The dev half of the test above, which runs on Windows too (the server half needs a console that only runs on Linux).
  const r = makeRoot('doctordev', { ...enabledConfig(), runtime: 'own' });
  roots.push(r);
  assert.equal((await clo(r.root, ['model', 'refresh'], { fetch: fakeProvider().fetch })).code, 0);
  const dev = runDoctor(ctxOf(r.root), { level: CONFIG_LEVEL }).checks.map((c) => c.id);
  assert.ok(dev.includes('config_valid'), 'control: doctor ran its checks');
  for (const id of ['claude_md_baseline', 'gitignore', 'private_node']) assert.ok(dev.includes(id), `dev runs ${id}`);
  for (const id of ['node_engines', 'release_manifest']) assert.ok(!dev.includes(id), `dev does not run ${id}`);
});

test('the release smoke test only requires doctor checks that the server layout runs', { skip: LINUX_ONLY }, async () => {
  // tests/smoke/server-release-smoke.sh runs in the release workflow, not here; a check id it needs that doctor no
  // longer has would only fail on a tag. So its list is read and held against the checks doctor runs.
  const script = readFileSync(join(ROOT, 'tests', 'smoke', 'server-release-smoke.sh'), 'utf8');
  const m = script.match(/const need = (\[[^\]]*\]);/);
  assert.ok(m, 'the smoke script has a need list');
  const need = JSON.parse(m[1]);
  assert.ok(need.length >= 5 && need.includes('config_valid'), `control: the list was read: ${need}`);
  const r = makeRoot('smokeneed', { ...enabledConfig(), runtime: 'own' });
  roots.push(r);
  assert.equal((await clo(r.root, ['model', 'refresh'], { fetch: fakeProvider().fetch, env: SERVER })).code, 0);
  const report = runDoctor(ctxOf(r.root, SERVER), { level: CONFIG_LEVEL });
  const ids = report.checks.map((c) => c.id);
  assert.ok(ids.includes('node_engines'), 'control: this is the server layout');
  for (const id of need) assert.ok(ids.includes(id), `doctor in the server layout runs ${id}, which the smoke test needs`);
  assert.ok(!ids.includes('server_runtime'), 'the removed check is not run');
});

test('the env-proxy refusal names bin/clo in the server layout (a release has no scripts/) and scripts/clo.sh in dev', { skip: LINUX_ONLY }, async () => {
  const r = makeRoot('proxyhint', { ...enabledConfig(), runtime: 'own' });
  roots.push(r);
  assert.equal((await clo(r.root, ['model', 'refresh'], { fetch: fakeProvider().fetch, env: SERVER })).code, 0);
  const withProxy = (env) => makeContext({ env: testEnv(r.root, { CLO_TEST_NODE_IMPORT: NET_GUARD, ...env }), envProxy: 'NODE_USE_ENV_PROXY', fetch: () => { throw new Error('no network'); }, stdout: quiet, stderr: quiet });
  const refusal = (env) => {
    try {
      assertNoEnvProxy(withProxy(env));
    } catch (e) {
      return e.message;
    }
    return null;
  };
  const server = refusal(SERVER);
  assert.match(server, /用 bin\/clo 运行/);
  assert.doesNotMatch(server, /scripts\/clo\.sh/);
  assert.match(refusal({}), /用 scripts\/clo\.sh 运行/, 'control: the dev layout keeps scripts/clo.sh');
  await assert.rejects(withProxy(SERVER).fetch('http://127.0.0.1:1'), /用 bin\/clo 运行/);
  assert.match(envProxyMessage('X', true), /bin\/clo/);
  const note = (env) => runDoctor(withProxy(env), { level: CONFIG_LEVEL }).checks.find((c) => c.id === 'parent_proxy').detail;
  assert.match(note(SERVER), /用 bin\/clo 运行/);
  assert.doesNotMatch(note(SERVER), /scripts\/clo\.sh/);
  assert.match(note({}), /用 scripts\/clo\.sh 运行/, 'control: dev doctor keeps scripts/clo.sh');
});

test('release_manifest: matching files pass; a changed or missing file is named; versions.lock.json is left out', () => {
  const dir = temp('manifest');
  const sha = (t) => createHash('sha256').update(t).digest('hex');
  writeFileSync(join(dir, 'a.txt'), 'a');
  mkdirSync(join(dir, 'sub'));
  writeFileSync(join(dir, 'sub', 'b.txt'), 'b');
  writeFileSync(join(dir, 'versions.lock.json'), '{}');
  writeFileSync(join(dir, 'MANIFEST.sha256'), `${sha('a')}  a.txt\n${sha('b')}  sub/b.txt\n${sha('old')}  versions.lock.json\n`);
  assert.equal(releaseManifestProblems(dir), true, 'control: a matching tree passes, whatever versions.lock.json holds');
  writeFileSync(join(dir, 'sub', 'b.txt'), 'changed');
  assert.match(String(releaseManifestProblems(dir)), /sub\/b\.txt/);
  rmSync(join(dir, 'a.txt'));
  assert.match(String(releaseManifestProblems(dir)), /a\.txt/);
  writeFileSync(join(dir, 'MANIFEST.sha256'), `${sha('x')}  ../outside.txt\n`);
  assert.match(String(releaseManifestProblems(dir)), /outside/, 'a path out of the release counts as a problem');
  rmSync(join(dir, 'MANIFEST.sha256'));
  assert.match(String(releaseManifestProblems(dir)), /没有 MANIFEST\.sha256/);
});

test('exit codes: the no-restart set, and the unit stop budget above the gate grace times', () => {
  assert.deepEqual([...NO_RESTART_EXITS].sort((a, b) => a - b), [2, 3, 4, 78, 79]);
  for (const restartable of [RUN_EXIT.failed, RUN_EXIT.fatal, RUN_EXIT.internal, RUN_EXIT.foreignSignal, RUN_EXIT.transient]) {
    assert.ok(!NO_RESTART_EXITS.includes(restartable), `control: ${restartable} may restart`);
  }
  assert.equal(new Set(Object.values(RUN_EXIT)).size, Object.values(RUN_EXIT).length, 'every code means one thing');
  // Assumed from the code, not measured: the gate's stop and abort grace, plus 10 s for the rest of the stop.
  assert.ok(STOP_TIMEOUT_SEC * 1000 >= STOP_GRACE_MS + ABORT_GRACE_MS + 10000, `${STOP_TIMEOUT_SEC}s`);
});

test('the daily start cap is the bot\'s own counter, shared through restartCap.js', () => {
  assert.equal(FROM_STARTUP, LIVENESS_RESTARTS_PER_DAY);
  assert.equal(LIVENESS_RESTARTS_PER_DAY, 100);
  assert.equal(slotFromStartup, takeRestartSlot, 'one function, not a copy');
});

test('supervisor: systemd only with the flag and the unit cgroup; foreground without the flag; refused otherwise', () => {
  const dir = temp('cgroup');
  const file = join(dir, 'cgroup');
  const env = { CLO_TEST_ROOT: dir, CLO_TEST_CGROUP_FILE: file };
  writeFileSync(file, `0::/user.slice/user-1000.slice/user@1000.service/app.slice/${UNIT_NAME}\n`);
  assert.equal(supervisorOf(UNIT_NAME, env), 'systemd');
  assert.equal(supervisorOf(undefined, { ...env, INVOCATION_ID: 'x' }), 'foreground', 'INVOCATION_ID alone means nothing');
  assert.equal(supervisorOf('other.service', env), null, 'the flag names only this unit');
  assert.equal(supervisorOf(true, env), null, 'a bare flag');
  writeFileSync(file, '0::/user.slice/user-1000.slice/user@1000.service/app.slice/other.service\n');
  assert.equal(supervisorOf(UNIT_NAME, env), null, 'the flag outside the unit cgroup');
  writeFileSync(file, `0::/x/${UNIT_NAME}.d\n`);
  assert.equal(supervisorOf(UNIT_NAME, env), null, 'the last component must match exactly');
  assert.equal(supervisorOf(UNIT_NAME, { CLO_TEST_CGROUP_FILE: file }), null, 'outside test mode the real /proc/self/cgroup is read');
});

test('the unit root is read only from a marked unit file', () => {
  const text = `${UNIT_MARKER} Run clo install again to change it; clo uninstall removes it.\n[Service]\nExecStart=/srv/clo-a/bin/clo run --supervised-by ${UNIT_NAME}\n`;
  assert.equal(unitRootOf(text), '/srv/clo-a');
  assert.equal(unitRootOf(text.replace(UNIT_MARKER, '# hand written')), null, 'an unmarked file is not ours');
  assert.equal(unitRootOf(`${UNIT_MARKER}\n[Service]\nExecStart=/usr/bin/node x\n`), null);
});

test('stop hints name systemctl for a bot the service runs, clo stop otherwise', () => {
  assert.equal(stopCommandFor({ pid: 1, supervisor: 'systemd' }), SYSTEMCTL_STOP);
  assert.equal(stopCommandFor({ pid: 1 }), 'clo stop', 'control: a clo start record');
  assert.equal(stopCommandFor({ pid: 1, supervisor: 'foreground' }), 'clo stop');
  assert.equal(stopCommandFor(null, { installed: true, active: 'active', root: '/srv/a' }, '/srv/a'), SYSTEMCTL_STOP, 'the unit of this directory runs');
  assert.equal(stopCommandFor(null, { installed: true, active: 'inactive', root: '/srv/a' }, '/srv/a'), 'clo stop');
  assert.equal(stopCommandFor(null, { installed: true, active: 'active', root: '/srv/b' }, '/srv/a'), 'clo stop', 'another directory\'s unit does not run this bot');

  // Through a real refusal: a process an older build recorded (no runtime field) still runs.
  const r = makeRoot('hint', null);
  roots.push(r);
  const ctx = ctxOf(r.root);
  const info = processInfo(process.pid);
  mkdirSync(join(r.root, '.runtime', 'pids'), { recursive: true });
  const record = (extra) => writeFileSync(join(r.root, '.runtime', 'pids', 'gateway.json'), JSON.stringify({ pid: process.pid, startTime: info.startTime, commandDigest: digestOf(info.commandLine), ...extra }));
  record({ supervisor: 'systemd' });
  assert.throws(() => assertNoRecordedGateway(ctx), (e) => e.message.includes(SYSTEMCTL_STOP));
  record({});
  assert.throws(() => assertNoRecordedGateway(ctx), (e) => e.message.includes('先 clo stop') && !e.message.includes('systemctl'));
  record({ runtime: 'own' });
  assert.doesNotThrow(() => assertNoRecordedGateway(ctx), 'control: the bot\'s own record is not such a process');
});
