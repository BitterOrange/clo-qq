// Start, stop and status with a stand-in bot entry and project-owned PIDs: the start lock, the PID record, .env
// parsing, and the .ps1 and .sh wrappers. Nothing here can reach QQ or OpenRouter; other Node processes must survive.
// The real bot under clo start is in tests/e2e-own (qq-first-run, qq-model-live); the own runtime's own rules are in
// lifecycle-own.test.mjs.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { assertTestModeWired, digestOf, duplicateEnvNames, duplicateLinesHint, inspectGateway, lookupProcess, oldLinesHint, ownArgs, ownEnv, parseEnvFile, inspectStartLock, processInfo, PROVIDER_ENV_FILE_KEYS, readPidRecord, renamedEnvNames, requireSecrets, startLockFile, startOwn, stopGateway, withStartLock } from '../../src/cli/lifecycle.mjs';
import { makeContext } from '../../src/cli/common.mjs';
import { cleanChildEnv } from '../harness/clean-env.mjs';
import { e2eOwnArgs, e2eOwnEnv } from '../harness/own.mjs';
import { endRecordedTree } from '../../src/cli/platform.mjs';
import { brokenLookupEnv, IS_WINDOWS, killIfSame, LINUX_ONLY, otherStartTime, startTicksOf, WINDOWS_ONLY, withheldCmdlinePid } from '../harness/platform.mjs';
import { APP_ID, baseConfig, clo, configOf, enabledConfig, fakeProvider, FAKE_KEY, FAKE_SECRET, makeRoot, NET_GUARD, NODE, readJson, ROOT, testEnv, withDb, withProviders } from './_cli-helper.mjs';

const roots = [];
const cleanups = [];
after(() => {
  for (const fn of cleanups) {
    try { fn(); } catch { /* best effort */ }
  }
  roots.forEach((r) => r.cleanup());
});

const OLD_NAME_VALUE = 'sk-or-v1-OLD-NAME-VALUE-MUST-NOT-BE-USED';
const POWERSHELL = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const alive = (pid) => processInfo(pid) !== null;
// Off Windows only: the process group, session and controlling terminal of a live PID, from /proc.
function procStat(pid) {
  const text = readFileSync(`/proc/${pid}/stat`, 'utf8');
  const [, , pgrp, session, tty] = text.slice(text.lastIndexOf(')') + 1).trim().split(/\s+/).map(Number);
  return { pgrp, session, tty };
}
async function until(cond, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await cond();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

// Stands in for src/bot/main.mjs: reports what it was started with, then stays up with a child of its own, so a stop
// has a tree to end.
const FAKE_BOT = `
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: process.cwd(), env: { SystemRoot: process.env.SystemRoot }, stdio: 'ignore', windowsHide: true });
writeFileSync(join(process.env.CLO_TEST_ROOT, 'fake-bot.json'), JSON.stringify({ pid: process.pid, childPid: child.pid, cwd: process.cwd(), args: process.argv.slice(2), execArgv: process.execArgv, execPath: process.execPath, env: process.env }));
console.log('fake bot up');
setInterval(() => {}, 1000);
`;
const FAKE_FAILS = "console.error('boom'); process.exit(9);";

async function freePort() {
  return new Promise((res) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });
}

async function stack(label, { config = enabledConfig(), bot = FAKE_BOT, extraEnv = {}, parentProxy = true } = {}) {
  const r = makeRoot(label, config);
  roots.push(r);
  const botFile = join(r.root, 'fake-bot.mjs');
  writeFileSync(botFile, bot);
  const cfg = configOf(r.root);
  cfg.runtime = 'own';
  // Never the default port: start checks it for an unrecorded Gateway, and a test must not depend on the machine's.
  cfg.gatewayPort = await freePort();
  writeFileSync(join(r.root, 'config.json'), JSON.stringify(cfg, null, 2));
  const env = {
    CLO_TEST_NODE_IMPORT: NET_GUARD,
    CLO_TEST_BOT_ENTRY: botFile,
    CLO_NET_GUARD_LOG: join(r.root, 'net-guard.jsonl'),
    // A hostile parent: none of these may reach the child.
    HTTP_PROXY: 'http://127.0.0.1:1',
    https_proxy: 'http://127.0.0.1:1',
    OPENROUTER_API_KEY: 'PARENT-KEY-MUST-NOT-PASS',
    CLO_CHAT_API_KEY: 'PARENT-KEY-MUST-NOT-PASS',
    CLO_SEARCH_API_KEY: 'PARENT-KEY-MUST-NOT-PASS',
    PERPLEXITY_API_KEY: 'PARENT-KEY-MUST-NOT-PASS',
    ...extraEnv,
  };
  // Without the proxies, for the control of the parent_proxy reminder that start prints.
  if (!parentProxy) { delete env.HTTP_PROXY; delete env.https_proxy; }
  const run = (argv, opts = {}) => clo(r.root, argv, { env, ...opts });
  assert.equal((await run(['model', 'refresh'], { fetch: fakeProvider().fetch })).code, 0);
  cleanups.push(() => {
    const rec = readPidRecord(makeContext({ env: testEnv(r.root), stdout: { write() {} }, stderr: { write() {} } }).paths);
    // Off Windows the record goes to the stop the console itself uses, which matches it to the process first.
    if (rec && !IS_WINDOWS) return endRecordedTree(rec, testEnv(r.root));
    if (rec) spawnSync('taskkill', ['/PID', String(rec.pid), '/T', '/F'], { cwd: tmpdir(), env: cleanChildEnv(), windowsHide: true });
  });
  return { root: r.root, run, env };
}

const pidFileOf = (root) => join(root, '.runtime', 'pids', 'gateway.json');
const fakeInfo = (root) => until(() => existsSync(join(root, 'fake-bot.json')) && readJson(join(root, 'fake-bot.json')), 'fake bot to report');

// A Node process this test owns, to prove stop leaves others alone.
function bystander() {
  const child = spawn(NODE, ['-e', 'setInterval(() => {}, 1000)'], { cwd: tmpdir(), env: cleanChildEnv(), stdio: 'ignore', windowsHide: true });
  cleanups.push(() => child.kill());
  return child;
}

test('parseEnvFile reads named keys only, with quotes, BOM and CRLF, and survives a missing file', () => {
  const r = makeRoot('env', null);
  roots.push(r);
  const f = join(r.root, 'x.env');
  writeFileSync(f, `\uFEFF# comment\r\nCLO_QQ_APP_ID="abc"\r\nCLO_QQ_APP_SECRET='s p'\r\nCLO_CHAT_API_KEY= k \r\nOPENROUTER_API_KEY=old\r\nOTHER_SECRET=nope\r\nCLO_SEARCH_API_KEY=nope\r\nCLO_SEARCH_OPENROUTER_KEY=old\r\nHTTP_PROXY=nope\r\n`);
  // The search key is read too; only the own runtime's env builder passes it on, and only with search on.
  assert.deepEqual(parseEnvFile(f), { CLO_QQ_APP_ID: 'abc', CLO_QQ_APP_SECRET: 's p', CLO_CHAT_API_KEY: 'k', CLO_SEARCH_API_KEY: 'nope' });
  assert.deepEqual(renamedEnvNames(f).sort(), ['CLO_SEARCH_OPENROUTER_KEY', 'OPENROUTER_API_KEY'], 'old names are found, and only their names come back');
  writeFileSync(f, 'OPENROUTER_API_KEY=\nCLO_SEARCH_OPENROUTER_KEY=\n');
  assert.deepEqual(renamedEnvNames(f), [], 'an empty old line holds nothing to move');
  assert.deepEqual(parseEnvFile(join(r.root, 'none.env')), {});
});

test('the child env is an allowlist: no proxy, no parent key, only what .env gave', () => {
  const r = makeRoot('allow', null);
  roots.push(r);
  const ctx = makeContext({ env: testEnv(r.root), stdout: { write() {} }, stderr: { write() {} } });
  const parent = { ...ctx.env, HTTP_PROXY: 'x', NODE_OPTIONS: '--require=x', OPENROUTER_API_KEY: 'PARENT', CLO_CHAT_API_KEY: 'PARENT', CLO_SEARCH_API_KEY: 'PARENT', CLO_QQ_APP_SECRET: 'PARENT', PERPLEXITY_API_KEY: 'x', USERNAME: 'someone', RANDOM_VAR: 'x', OPENCLAW_STATE_DIR: 'PARENT' };
  const child = ownEnv(ctx.paths, parent, { secrets: { CLO_CHAT_API_KEY: 'FROMFILE' } });
  assert.equal(child.OPENROUTER_API_KEY, 'FROMFILE', 'the file name is handed on under the name the bot reads');
  assert.equal(child.CLO_CHAT_API_KEY, undefined);
  assert.equal(child.CLO_SEARCH_API_KEY, undefined);
  assert.equal(ownEnv(ctx.paths, parent, { secrets: { OPENROUTER_API_KEY: 'OLDNAME' } }).OPENROUTER_API_KEY, undefined, 'the old name is not a way in');
  assert.equal(ownEnv(ctx.paths, parent).OPENROUTER_API_KEY, undefined, 'nothing from the parent stands in for the file');
  for (const k of ['HTTP_PROXY', 'NODE_OPTIONS', 'CLO_QQ_APP_SECRET', 'PERPLEXITY_API_KEY', 'USERNAME', 'RANDOM_VAR']) assert.equal(child[k], undefined, k);
  assert.deepEqual(Object.keys(child).filter((k) => k.startsWith('OPENCLAW_')), [], 'no host setting, from the builder or from the parent');
  assert.ok(child.USERPROFILE.startsWith(r.root));
  assert.ok(child.CLO_EFFECTIVE_PATH.startsWith(r.root));
  assert.ok(!child.PATH.toLowerCase().includes('nodejs'), 'the system Node is not on PATH');
});

// The semi-space flag must be a Node argument: NODE_OPTIONS never reaches the child.
test('the bot runs with the compile cache off and a small semi-space', () => {
  const r = makeRoot('memtune', null);
  roots.push(r);
  const ctx = makeContext({ env: testEnv(r.root), stdout: { write() {} }, stderr: { write() {} } });
  const child = ownEnv(ctx.paths, ctx.env);
  assert.equal(child.NODE_DISABLE_COMPILE_CACHE, '1');
  assert.equal('NODE_COMPILE_CACHE' in child, false, 'no cache folder is handed on');
  assert.equal(child.CLO_EFFECTIVE_PATH, ctx.paths.effectiveJson, 'positive control: the env under test is the one start builds');
  assert.equal(ownEnv(ctx.paths, { ...ctx.env, NODE_COMPILE_CACHE: 'x' }).NODE_COMPILE_CACHE, undefined, 'and none comes from the parent');
  const args = ownArgs(ctx.paths, ctx.env);
  const entry = args.indexOf(join(ROOT, 'src', 'bot', 'main.mjs'));
  assert.ok(entry > 0, 'positive control: the entry script is in the args');
  const flag = args.indexOf('--max-semi-space-size=8');
  assert.ok(flag >= 0 && flag < entry, 'the flag comes before the entry script, so Node takes it');
  assert.deepEqual(args.slice(entry + 1), [], 'nothing after the entry: no port, no bind');
});

test('the e2e harness starts the bot with the same env and args as clo start', () => {
  const r = makeRoot('harness-drift', null);
  roots.push(r);
  const ctx = makeContext({ env: testEnv(r.root), stdout: { write() {} }, stderr: { write() {} } });
  const harnessEnv = e2eOwnEnv(r.root, ctx.paths);
  const startEnv = ownEnv(ctx.paths, ctx.env);
  for (const k of ['NODE_DISABLE_COMPILE_CACHE', 'NODE_COMPILE_CACHE', 'NODE_OPTIONS', 'NODE_NO_WARNINGS', 'PATH', 'HOME', 'CLO_EFFECTIVE_PATH']) {
    assert.equal(harnessEnv[k], startEnv[k], k);
  }
  assert.equal(harnessEnv.NODE_DISABLE_COMPILE_CACHE, '1', 'positive control: the compared value is set');
  assert.deepEqual(Object.keys(harnessEnv).filter((k) => k.startsWith('OPENCLAW_')), []);
  const harnessArgs = e2eOwnArgs(r.root, NET_GUARD);
  assert.deepEqual(harnessArgs, ownArgs(ctx.paths, { ...ctx.env, CLO_TEST_NODE_IMPORT: NET_GUARD }));
  assert.ok(harnessArgs.includes('--max-semi-space-size=8'));
  assert.ok(harnessArgs.some((a) => /net-guard\.mjs$/.test(a)), 'the harness still loads the net guard');
});

test('start, status, a second start, stop: own PID only, secrets by env, bystander unharmed', { timeout: 180000 }, async () => {
  const s = await stack('start');
  const other = bystander();
  await until(() => alive(other.pid), 'bystander');

  const started = await s.run(['start']);
  assert.equal(started.code, 0, `${started.out}${started.err}`);
  for (const raw of [FAKE_KEY, FAKE_SECRET]) assert.ok(!`${started.out}${started.err}`.includes(raw), 'printed a secret');
  // doctor's parent_proxy warning does not stop a start, but start shows it. The control is the clean .env test below.
  assert.match(started.out, /提醒：当前 shell 设了代理变量（HTTP_PROXY、https_proxy）/);

  const info = await fakeInfo(s.root);
  const rec = readJson(pidFileOf(s.root));
  assert.equal(rec.pid, info.pid);
  assert.ok(rec.startTime);
  assert.ok(rec.commandDigest);

  assert.equal(info.cwd.toLowerCase(), join(s.root, '.runtime', 'gateway-cwd').toLowerCase(), 'never the project root');
  assert.equal(info.execPath.toLowerCase(), NODE.toLowerCase(), 'the private Node');
  assert.deepEqual(info.args, [], 'no arguments after the entry: no port, no bind');
  assert.ok(info.execArgv.includes('--max-semi-space-size=8'), 'positive control: these are the arguments start built');
  assert.equal(info.env.CLO_QQ_APP_SECRET, FAKE_SECRET);
  assert.equal(info.env.OPENROUTER_API_KEY, FAKE_KEY, 'from the temp .env, not the parent');
  assert.equal(info.env.CLO_EFFECTIVE_PATH.toLowerCase(), join(s.root, '.runtime', 'clo', 'effective.json').toLowerCase());
  assert.deepEqual(Object.keys(info.env).filter((k) => k.startsWith('OPENCLAW_')), [], 'no host setting reaches the bot');
  for (const k of ['HTTP_PROXY', 'https_proxy', 'PERPLEXITY_API_KEY', 'NODE_OPTIONS', 'CLO_CHAT_API_KEY', 'CLO_SEARCH_API_KEY']) assert.equal(info.env[k], undefined, k);

  const cmd = processInfo(rec.pid).commandLine;
  for (const raw of [FAKE_KEY, FAKE_SECRET]) assert.ok(!cmd.includes(raw), 'a secret on the command line');
  // Off Windows that text is an identity and holds no argument, so the same is asked of the arguments themselves.
  if (!IS_WINDOWS) {
    const { argv } = processInfo(rec.pid);
    assert.ok(argv.includes('--max-semi-space-size=8') && argv.includes('fake-bot.mjs'), 'positive control: these are the arguments it was started with');
    for (const raw of [FAKE_KEY, FAKE_SECRET]) assert.ok(!argv.includes(raw), 'a secret among the arguments');
  }
  if (IS_WINDOWS) {
    // No console window for the bot: no main window handle at all.
    const handle = spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', `(Get-Process -Id ${rec.pid}).MainWindowHandle.ToInt64()`], { cwd: tmpdir(), env: cleanChildEnv({ PSModulePath: process.env.PSModulePath }), encoding: 'utf8', windowsHide: true });
    assert.equal(handle.stdout.trim(), '0', 'the bot has a visible window');
  } else {
    // Off Windows there is no window to have. The bot leads a session of its own with no terminal, so nothing
    // sent to the terminal that ran `clo start` reaches it.
    const stat = procStat(rec.pid);
    assert.deepEqual({ pgrp: stat.pgrp, session: stat.session, tty: stat.tty }, { pgrp: rec.pid, session: rec.pid, tty: 0 }, 'the bot is not detached');
    assert.notEqual(procStat(process.pid).session, rec.pid, 'positive control: this process is in another session');
  }

  assert.equal(existsSync(join(s.root, '.runtime', 'clo', 'gateway.token')), false, 'no control-port token is made: nothing listens');

  // Alive needs both the PID and a fresh heartbeat.
  let status = await s.run(['status', '--json']);
  let report = JSON.parse(status.out);
  assert.equal(report.pidState, 'running');
  assert.equal(report.alive, false, 'no heartbeat yet');
  withDb(s.root, (store) => {
    store.setControl('heartbeat_at', Date.now(), 'test');
    store.setControl('connected', 'true', 'test');
  });
  status = await s.run(['status', '--json']);
  report = JSON.parse(status.out);
  assert.equal(report.alive, true);
  assert.equal(report.db.connected, true);

  const second = await s.run(['start']);
  assert.equal(second.code, 1);
  assert.match(second.err, /已在运行/);
  assert.equal(readJson(pidFileOf(s.root)).pid, rec.pid, 'the record is unchanged');

  const stopped = await s.run(['stop']);
  assert.equal(stopped.code, 0, stopped.err);
  assert.equal(alive(info.pid), false, 'the bot is gone');
  await until(() => !alive(info.childPid), 'the child it started to go', 10000);
  assert.equal(existsSync(pidFileOf(s.root)), false);
  assert.equal(alive(other.pid), true, 'another Node process is untouched');
  assert.equal(withDb(s.root, (store) => store.getControl('connected')), 'false');

  const again = await s.run(['stop']);
  assert.equal(again.code, 0);
  assert.match(again.out, /没有 PID 文件/);
  const after_ = JSON.parse((await s.run(['status', '--json'])).out);
  assert.equal(after_.pidState, 'none');
  assert.equal(after_.alive, false);
});

test('stop refuses a reused PID: a process with the wrong identity is left alive', { timeout: 60000 }, async () => {
  const s = await stack('reuse');
  const other = bystander();
  await until(() => alive(other.pid), 'bystander');
  const info = processInfo(other.pid);
  mkdirSync(dirname(pidFileOf(s.root)), { recursive: true });

  writeFileSync(pidFileOf(s.root), JSON.stringify({ pid: other.pid, startTime: info.startTime, commandDigest: 'not-the-same' }));
  let res = await s.run(['stop']);
  assert.equal(res.code, 1);
  assert.match(res.out, /没有动它/);
  assert.equal(alive(other.pid), true);
  assert.equal(existsSync(pidFileOf(s.root)), false);

  writeFileSync(pidFileOf(s.root), JSON.stringify({ pid: other.pid, startTime: '2001-01-01T00:00:00.0000000Z', commandDigest: 'x' }));
  res = await s.run(['stop']);
  assert.equal(res.code, 1);
  assert.equal(alive(other.pid), true, 'the wrong start time is refused too');

  writeFileSync(pidFileOf(s.root), 'garbage');
  assert.equal((await s.run(['stop'])).code, 0, 'an unreadable record kills nothing');
  assert.equal(alive(other.pid), true);
});

test('a dead PID record is cleaned up, and start then works', { timeout: 90000 }, async () => {
  const s = await stack('stale');
  const gone = spawn(NODE, ['-e', ''], { cwd: tmpdir(), env: cleanChildEnv(), stdio: 'ignore', windowsHide: true });
  await new Promise((res) => gone.on('exit', res));
  mkdirSync(dirname(pidFileOf(s.root)), { recursive: true });
  writeFileSync(pidFileOf(s.root), JSON.stringify({ pid: gone.pid, startTime: 'x', commandDigest: 'x' }));
  assert.equal(JSON.parse((await s.run(['status', '--json'])).out).pidState, 'gone');
  const started = await s.run(['start']);
  assert.equal(started.code, 0, `${started.out}${started.err}`);
  assert.notEqual(readJson(pidFileOf(s.root)).pid, gone.pid);
  assert.equal((await s.run(['stop'])).code, 0);
});

test('start reports a bot that dies at once, and leaves no PID file', { timeout: 60000 }, async () => {
  const s = await stack('dies', { bot: FAKE_FAILS });
  const res = await s.run(['start']);
  assert.equal(res.code, 1);
  assert.match(res.err, /退出码 9/);
  assert.equal(existsSync(pidFileOf(s.root)), false);
});

test('start refuses missing secrets by name, without printing any value', { timeout: 60000 }, async () => {
  const s = await stack('nosecret');
  writeFileSync(join(s.root, '.env'), `CLO_QQ_APP_ID=${APP_ID}\n`);
  const res = await s.run(['start']);
  assert.equal(res.code, 1);
  assert.match(res.err, /CLO_QQ_APP_SECRET/);
  writeFileSync(join(s.root, '.env'), `CLO_QQ_APP_ID=SOMEOTHERAPP\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\n`);
  const mismatch = await s.run(['start']);
  assert.equal(mismatch.code, 1);
  assert.match(mismatch.err, /不一致/);
  assert.ok(!mismatch.err.includes(APP_ID) && !mismatch.err.includes('SOMEOTHERAPP') && !mismatch.err.includes(FAKE_SECRET));
  assert.equal(existsSync(pidFileOf(s.root)), false);
});

test('dry-run needs no OpenRouter key, and passes none on, whatever old line is left in .env', { timeout: 60000 }, async () => {
  const s = await stack('nokey');
  writeFileSync(join(s.root, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nOPENROUTER_API_KEY=${OLD_NAME_VALUE}\nCLO_SEARCH_OPENROUTER_KEY=${OLD_NAME_VALUE}\nCLO_SEARCH_API_KEY=${OLD_NAME_VALUE}\n`);
  const res = await s.run(['start']);
  assert.equal(res.code, 0, `${res.out}${res.err}`);
  assert.match(res.out, /OPENROUTER_API_KEY 已不再读取，请把这一行改名为 CLO_CHAT_API_KEY/, 'start says the line is ignored');
  assert.ok(!`${res.out}${res.err}`.includes(OLD_NAME_VALUE), 'printed the old value');
  const info = await fakeInfo(s.root);
  for (const k of ['OPENROUTER_API_KEY', 'CLO_CHAT_API_KEY', 'CLO_SEARCH_API_KEY', 'CLO_SEARCH_OPENROUTER_KEY']) assert.equal(info.env[k], undefined, k);
  assert.equal((await s.run(['stop'])).code, 0);
});

test('a clean .env and a shell with no proxy start with no reminder at all', { timeout: 60000 }, async () => {
  const s = await stack('cleanenv', { parentProxy: false });
  writeFileSync(join(s.root, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\n`);
  const res = await s.run(['start']);
  assert.equal(res.code, 0, `${res.out}${res.err}`);
  assert.doesNotMatch(res.out, /已不再读取|不止一行/);
  assert.doesNotMatch(res.out, /提醒：/, 'the parent_proxy control: start in the test above prints it');
  assert.equal((await s.run(['stop'])).code, 0);
});

test('old line next to a filled new name: the advice is to delete it, and following a rename anyway is reported', () => {
  const r = makeRoot('oldhint', null);
  roots.push(r);
  const f = join(r.root, 'x.env');
  writeFileSync(f, `CLO_CHAT_API_KEY=${FAKE_KEY}\nOPENROUTER_API_KEY=${OLD_NAME_VALUE}\nCLO_SEARCH_API_KEY=${FAKE_KEY}\nCLO_SEARCH_OPENROUTER_KEY=${OLD_NAME_VALUE}\n`);
  const both = oldLinesHint(f);
  assert.match(both, /OPENROUTER_API_KEY 已不再读取，可以删掉这一行/);
  assert.match(both, /CLO_SEARCH_OPENROUTER_KEY 已不再读取，可以删掉这一行/);
  assert.doesNotMatch(both, /请把这一行改名/);
  assert.ok(!both.includes(OLD_NAME_VALUE) && !both.includes(FAKE_KEY), 'printed a value');

  writeFileSync(f, `CLO_CHAT_API_KEY=\nOPENROUTER_API_KEY=${OLD_NAME_VALUE}\n`);
  assert.match(oldLinesHint(f), /请把这一行改名为 CLO_CHAT_API_KEY/, 'an empty new line is not a value');
  assert.equal(duplicateLinesHint(f), '', 'one filled line is not a duplicate');

  writeFileSync(f, `CLO_CHAT_API_KEY=${FAKE_KEY}\nCLO_CHAT_API_KEY=${OLD_NAME_VALUE}\nOTHER=a\nOTHER=b\nCLO_QQ_APP_ID=x\n`);
  assert.equal(parseEnvFile(f).CLO_CHAT_API_KEY, OLD_NAME_VALUE, 'the last line wins, which is why this is worth a warning');
  assert.deepEqual(duplicateEnvNames(f), ['CLO_CHAT_API_KEY'], 'only names this project knows');
  assert.match(duplicateLinesHint(f), /CLO_CHAT_API_KEY 写了不止一行/);
  assert.ok(!duplicateLinesHint(f).includes(OLD_NAME_VALUE) && !duplicateLinesHint(f).includes(FAKE_KEY), 'printed a value');
  assert.equal(oldLinesHint(join(r.root, 'none.env')), '');
  assert.equal(duplicateLinesHint(join(r.root, 'none.env')), '');
});

test('live refuses to start on a .env with only the old key name, names the new one and prints no value', { timeout: 60000 }, async () => {
  const s = await stack('oldname');
  const file = join(s.root, 'config.json');
  writeFileSync(file, JSON.stringify({ ...configOf(s.root), mode: 'live' }));
  writeFileSync(join(s.root, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nOPENROUTER_API_KEY=${OLD_NAME_VALUE}\n`);
  const res = await s.run(['start']);
  assert.equal(res.code, 1);
  assert.match(res.err, /缺少：CLO_CHAT_API_KEY/);
  assert.match(res.err, /OPENROUTER_API_KEY 已不再读取，请把这一行改名为 CLO_CHAT_API_KEY/);
  assert.ok(!`${res.out}${res.err}`.includes(OLD_NAME_VALUE), 'printed the old value');
  assert.equal(existsSync(pidFileOf(s.root)), false);
  assert.equal(existsSync(join(s.root, 'fake-bot.json')), false);

  // The parent of stack() holds OPENROUTER_API_KEY and CLO_CHAT_API_KEY. Neither stands in for the file.
  writeFileSync(join(s.root, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\n`);
  const ambient = await s.run(['start']);
  assert.equal(ambient.code, 1, 'a key in the shell does not count');
  assert.match(ambient.err, /缺少：CLO_CHAT_API_KEY/);
  assert.ok(!ambient.err.includes('已不再读取'), 'no old line, so no rename hint');
  assert.ok(!`${ambient.out}${ambient.err}`.includes('PARENT-KEY'), 'printed the parent value');
  assert.equal(existsSync(pidFileOf(s.root)), false);
});

test('the new name wins over a leftover old line in the key the bot gets', () => {
  const r = makeRoot('bothnames', null);
  roots.push(r);
  const ctx = makeContext({ env: testEnv(r.root), stdout: { write() {} }, stderr: { write() {} } });
  writeFileSync(ctx.paths.envFile, `OPENROUTER_API_KEY=${OLD_NAME_VALUE}\nCLO_CHAT_API_KEY=${FAKE_KEY}\n`);
  const child = ownEnv(ctx.paths, ctx.env, { secrets: parseEnvFile(ctx.paths.envFile) });
  assert.equal(child.OPENROUTER_API_KEY, FAKE_KEY);
  assert.ok(!Object.values(child).includes(OLD_NAME_VALUE));
});

test('test mode cannot start without the net guard or against a non-loopback endpoint', { timeout: 60000 }, async () => {
  const s = await stack('wired');
  const noGuard = await clo(s.root, ['start'], { env: { ...s.env, CLO_TEST_NODE_IMPORT: '' } });
  assert.equal(noGuard.code, 1);
  assert.match(noGuard.err, /CLO_TEST_NODE_IMPORT/);

  const file = join(s.root, 'config.json');
  const cfg = configOf(s.root);
  cfg.qq.apiBaseUrl = '';
  cfg.qq.tokenBaseUrl = '';
  writeFileSync(file, JSON.stringify(cfg));
  const real = await s.run(['start']);
  assert.equal(real.code, 1);
  assert.match(real.err, /loopback/);
  assert.equal(existsSync(join(s.root, 'fake-bot.json')), false);
});

function ps(script, args, env) {
  return spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-File', script, ...args], {
    env, encoding: 'utf8', windowsHide: true, timeout: 120000, cwd: tmpdir(),
  });
}

const psEnv = (root, extra = {}) => {
  const keep = {};
  for (const k of ['SystemRoot', 'windir', 'ComSpec', 'PATHEXT', 'PSModulePath', 'OS', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS']) {
    if (process.env[k]) keep[k] = process.env[k];
  }
  return { ...keep, PATH: join(process.env.SystemRoot ?? 'C:\\Windows', 'System32'), CLO_TEST_ROOT: root, CLO_TEST_NODE_IMPORT: NET_GUARD, ...extra };
};

test('the PowerShell wrappers carry output and exit codes, with a temp root that has spaces', { timeout: 180000, skip: WINDOWS_ONLY }, async () => {
  const r = makeRoot('ps', baseConfig());
  roots.push(r);
  const scripts = join(ROOT, 'scripts');
  const env = psEnv(r.root);

  const usage = ps(join(scripts, 'clo.ps1'), [], env);
  assert.equal(usage.status, 0, usage.stderr);
  assert.match(usage.stdout, /用法：clo/, 'UTF-8 survives the pipe');

  const apply = ps(join(scripts, 'clo.ps1'), ['apply'], env);
  assert.equal(apply.status, 0, apply.stderr);
  assert.ok(existsSync(join(r.root, '.runtime', 'clo', 'effective.json')), 'state went to CLO_TEST_ROOT');

  const added = ps(join(scripts, 'clo.ps1'), ['group', 'add', '有 空 格', '--id', 'SPACEDLABELGROUP'], env);
  assert.equal(added.status, 0, added.stderr);
  assert.equal(configOf(r.root).qq.groups.SPACEDLABELGROUP.label, '有 空 格', 'an argument with spaces arrives whole');

  const status = ps(join(scripts, 'status.ps1'), [], env);
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /模式：dry-run/);

  const refused = ps(join(scripts, 'clo.ps1'), ['mode', 'live'], env);
  assert.equal(refused.status, 1, 'the refusal reaches the shell');
  assert.match(refused.stdout, /d3：/);

  const doctor = ps(join(scripts, 'doctor.ps1'), ['--config-only'], env);
  assert.match(doctor.stdout, /doctor：/);

  const stop = ps(join(scripts, 'stop.ps1'), [], env);
  assert.equal(stop.status, 0, stop.stderr);
  assert.match(stop.stdout, /没有 PID 文件/);
});

test('start.ps1 returns promptly and leaves the bot up after PowerShell exits; stop.ps1 ends it', { timeout: 180000, skip: WINDOWS_ONLY }, async () => {
  const s = await stack('pswrap');
  const scripts = join(ROOT, 'scripts');
  const env = psEnv(s.root, { CLO_TEST_BOT_ENTRY: join(s.root, 'fake-bot.mjs'), CLO_NET_GUARD_LOG: join(s.root, 'net-guard.jsonl') });
  const t0 = Date.now();
  const started = ps(join(scripts, 'start.ps1'), [], env);
  assert.equal(started.status, 0, `${started.stdout}${started.stderr}`);
  assert.equal(started.error, undefined, 'a caller capturing the output must not wait for the bot');
  assert.ok(Date.now() - t0 < 60000, 'returned without waiting for the bot');
  assert.match(started.stdout, /已启动/, 'the output still reaches the caller');
  const info = await fakeInfo(s.root);
  assert.equal(info.env.CLO_TEST_ROOT, s.root);
  await sleep(1000);
  assert.equal(alive(info.pid), true, 'outlives the shell that started it');
  const status = ps(join(scripts, 'status.ps1'), [], env);
  assert.match(status.stdout, new RegExp(`进程 ${info.pid} 在运行`));
  const second = ps(join(scripts, 'start.ps1'), [], env);
  assert.equal(second.status, 1);
  assert.match(second.stdout, /已在运行/);
  assert.equal(alive(info.pid), true);
  const stopped = ps(join(scripts, 'stop.ps1'), [], env);
  assert.equal(stopped.status, 0, stopped.stderr);
  assert.equal(alive(info.pid), false);
  await until(() => !alive(info.childPid), 'the child to go', 10000);
});

test('_env.ps1 clears proxy variables and moves only project state in test mode', { timeout: 60000, skip: WINDOWS_ONLY }, () => {
  const r = makeRoot('psenv', null);
  roots.push(r);
  const probe = join(r.root, 'probe.ps1');
  writeFileSync(probe, `. '${join(ROOT, 'scripts', '_env.ps1').replace(/'/g, "''")}'\n[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)\n@{ rt=$Rt; node=$NodeExe; state=$env:OPENCLAW_STATE_DIR; root=$Root; proxy=$env:HTTP_PROXY; lower=$env:all_proxy } | ConvertTo-Json -Compress\n`);
  const res = ps(probe, [], psEnv(r.root, { HTTP_PROXY: 'http://127.0.0.1:1', all_proxy: 'http://127.0.0.1:1' }));
  assert.equal(res.status, 0, res.stderr);
  const v = JSON.parse(res.stdout);
  assert.equal(v.proxy, null);
  assert.equal(v.lower, null);
  assert.equal(v.rt, join(r.root, '.runtime'));
  assert.equal(v.node, NODE);
  assert.equal(v.state, null, 'no host setting is exported');
  assert.equal(v.root, ROOT, 'control: a value the file does set');
});

test('the scripts work from a folder whose path has spaces', { timeout: 60000, skip: WINDOWS_ONLY }, () => {
  const base = mkdtempSync(join(tmpdir(), 'clo-spaced-'));
  cleanups.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const repo = join(base, 'my project (copy)');
  for (const d of ['scripts', join('src', 'cli'), join('.runtime', 'node')]) mkdirSync(join(repo, d), { recursive: true });
  for (const f of ['_env.ps1', 'clo.ps1', 'status.ps1']) writeFileSync(join(repo, 'scripts', f), readFileSync(join(ROOT, 'scripts', f)));
  // A hard link, so this needs no copy of the Node binary. Same volume as temp is expected here.
  try {
    linkSync(NODE, join(repo, '.runtime', 'node', 'node.exe'));
  } catch (e) {
    assert.fail(`cannot link the private Node into temp: ${e.code}`);
  }
  writeFileSync(join(repo, 'src', 'cli', 'clo.mjs'), 'console.log(JSON.stringify(process.argv.slice(2))); process.exit(7);\n');
  const env = psEnv(join(base, 'state'));
  const res = ps(join(repo, 'scripts', 'clo.ps1'), ['a b', '--reason', '两个 词'], env);
  assert.equal(res.status, 7, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout), ['a b', '--reason', '两个 词']);
  const st = ps(join(repo, 'scripts', 'status.ps1'), ['--json'], env);
  assert.equal(st.status, 7, st.stderr);
  assert.deepEqual(JSON.parse(st.stdout), ['status', '--json']);

  // start goes through Start-Process, whose argument quoting is its own. The test root must arrive too.
  writeFileSync(join(repo, 'src', 'cli', 'clo.mjs'), "import { appendFileSync } from 'node:fs'; const [flag, file, ...rest] = process.argv.slice(2); appendFileSync(file, JSON.stringify({ flag, rest, testRoot: process.env.CLO_TEST_ROOT, hasFile: Boolean(file) })); process.exit(5);");
  writeFileSync(join(repo, 'scripts', 'start.ps1'), readFileSync(join(ROOT, 'scripts', 'start.ps1')));
  const startRes = ps(join(repo, 'scripts', 'start.ps1'), [], env);
  assert.equal(startRes.status, 5, startRes.stderr);
  const seen = JSON.parse(startRes.stdout);
  assert.equal(seen.flag, '--output-file');
  assert.deepEqual(seen.rest, ['start']);
  assert.equal(seen.testRoot, env.CLO_TEST_ROOT, 'Start-Process passes the environment on');
  const viaClo = ps(join(repo, 'scripts', 'clo.ps1'), ['start'], env);
  assert.equal(viaClo.status, 5, 'clo start takes the same path');
});

// The bash wrappers, run by bash with the private Node folder as the whole PATH: no system node or tool is found.
function sh(script, args, env, cwd = tmpdir()) {
  return spawnSync('/bin/bash', [script, ...args], { env, encoding: 'utf8', timeout: 120000, cwd });
}
const shEnv = (root, extra = {}) => cleanChildEnv({ CLO_TEST_ROOT: root, CLO_TEST_NODE_IMPORT: NET_GUARD, ...extra });

test('the bash wrappers carry output and exit codes, with a temp root that has spaces', { timeout: 180000, skip: LINUX_ONLY }, async () => {
  const r = makeRoot('sh', baseConfig());
  roots.push(r);
  const scripts = join(ROOT, 'scripts');
  const env = shEnv(r.root);
  assert.equal(env.PATH, join(ROOT, '.runtime', 'node', 'bin'), 'only the private Node folder is on PATH');

  const usage = sh(join(scripts, 'clo.sh'), [], env);
  assert.equal(usage.status, 0, usage.stderr);
  assert.match(usage.stdout, /用法：clo/);

  const apply = sh(join(scripts, 'clo.sh'), ['apply'], env);
  assert.equal(apply.status, 0, apply.stderr);
  assert.ok(existsSync(join(r.root, '.runtime', 'clo', 'effective.json')), 'state went to CLO_TEST_ROOT');

  const added = sh(join(scripts, 'clo.sh'), ['group', 'add', '有 空 格', '--id', 'SPACEDLABELGROUP'], env);
  assert.equal(added.status, 0, added.stderr);
  assert.equal(configOf(r.root).qq.groups.SPACEDLABELGROUP.label, '有 空 格', 'an argument with spaces arrives whole');

  const status = sh(join(scripts, 'status.sh'), [], env);
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /模式：dry-run/);

  const refused = sh(join(scripts, 'clo.sh'), ['mode', 'live'], env);
  assert.equal(refused.status, 1, 'the refusal reaches the shell');
  assert.match(refused.stdout, /d3：/);

  const doctor = sh(join(scripts, 'doctor.sh'), ['--config-only'], env);
  assert.match(doctor.stdout, /doctor：/);

  const stop = sh(join(scripts, 'stop.sh'), [], env);
  assert.equal(stop.status, 0, stop.stderr);
  assert.match(stop.stdout, /没有 PID 文件/);
});

test('clo.sh start returns promptly and leaves the bot up after bash exits; stop.sh ends it', { timeout: 180000, skip: LINUX_ONLY }, async () => {
  const s = await stack('shwrap');
  const scripts = join(ROOT, 'scripts');
  const env = shEnv(s.root, { CLO_TEST_BOT_ENTRY: join(s.root, 'fake-bot.mjs'), CLO_NET_GUARD_LOG: join(s.root, 'net-guard.jsonl') });
  const t0 = Date.now();
  const started = sh(join(scripts, 'clo.sh'), ['start'], env);
  assert.equal(started.status, 0, `${started.stdout}${started.stderr}`);
  assert.equal(started.error, undefined, 'a caller capturing the output must not wait for the bot');
  assert.ok(Date.now() - t0 < 60000, 'returned without waiting for the bot');
  assert.match(started.stdout, /已启动/, 'the output still reaches the caller');
  const info = await fakeInfo(s.root);
  assert.equal(info.env.CLO_TEST_ROOT, s.root);
  await sleep(1000);
  assert.equal(alive(info.pid), true, 'outlives the shell that started it');
  const status = sh(join(scripts, 'status.sh'), [], env);
  assert.match(status.stdout, new RegExp(`进程 ${info.pid} 在运行`));
  const second = sh(join(scripts, 'start.sh'), [], env);
  assert.equal(second.status, 1);
  assert.match(`${second.stdout}${second.stderr}`, /已在运行/);
  assert.equal(alive(info.pid), true);
  const stopped = sh(join(scripts, 'stop.sh'), [], env);
  assert.equal(stopped.status, 0, stopped.stderr);
  assert.equal(alive(info.pid), false);
  await until(() => !alive(info.childPid), 'the child to go', 10000);
});

test('_env.sh clears proxy variables and moves only project state in test mode', { timeout: 60000, skip: LINUX_ONLY }, () => {
  const r = makeRoot('shenv', null);
  roots.push(r);
  const probe = join(r.root, 'probe.sh');
  const quoted = `'${join(ROOT, 'scripts', '_env.sh').replace(/'/g, "'\\''")}'`;
  writeFileSync(probe, `printf 'before=%s|%s|%s|%s\\n' "\${HTTP_PROXY-unset}" "\${all_proxy-unset}" "\${NODE_USE_ENV_PROXY-unset}" "\${NODE_OPTIONS-unset}"\n. ${quoted}\nprintf '%s\\n' "$CLO_RT" "$CLO_NODE" "\${OPENCLAW_STATE_DIR-unset}" "\${HTTP_PROXY-unset}" "\${all_proxy-unset}" "$CLO_ROOT" "\${NODE_USE_ENV_PROXY-unset}" "\${NODE_OPTIONS-unset}"\n`);
  const res = sh(probe, [], shEnv(r.root, { HTTP_PROXY: 'http://127.0.0.1:1', all_proxy: 'http://127.0.0.1:1', NODE_USE_ENV_PROXY: '1', NODE_OPTIONS: '--use-env-proxy' }));
  assert.equal(res.status, 0, res.stderr);
  const [before, rt, node, state, proxy, lower, root, useEnvProxy, nodeOptions] = res.stdout.trim().split('\n');
  assert.equal(before, 'before=http://127.0.0.1:1|http://127.0.0.1:1|1|--use-env-proxy', 'positive control: the proxies were set');
  assert.equal(proxy, 'unset');
  assert.equal(lower, 'unset');
  assert.equal(useEnvProxy, 'unset');
  assert.equal(nodeOptions, 'unset');
  assert.equal(rt, join(r.root, '.runtime'));
  assert.equal(node, NODE, 'the private Node stays in the repo');
  assert.equal(root, ROOT);
  assert.equal(state, 'unset', 'no host setting is exported');
});

test('the bash scripts work from a folder whose path has spaces, called by any path', { timeout: 60000, skip: LINUX_ONLY }, () => {
  const base = mkdtempSync(join(tmpdir(), 'clo-spaced-sh-'));
  cleanups.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const repo = join(base, 'my project (copy)');
  for (const d of ['scripts', join('src', 'cli'), join('.runtime', 'node', 'bin')]) mkdirSync(join(repo, d), { recursive: true });
  for (const f of ['_env.sh', 'clo.sh', 'status.sh', 'start.sh']) writeFileSync(join(repo, 'scripts', f), readFileSync(join(ROOT, 'scripts', f)));
  // A link, so this needs no copy of the Node binary.
  symlinkSync(NODE, join(repo, '.runtime', 'node', 'bin', 'node'));
  writeFileSync(join(repo, 'src', 'cli', 'clo.mjs'), 'console.log(JSON.stringify({ argv: process.argv.slice(2), testRoot: process.env.CLO_TEST_ROOT, script: process.argv[1] })); process.exit(7);\n');
  const env = shEnv(join(base, 'state'));
  const res = sh(join(repo, 'scripts', 'clo.sh'), ['a b', '--reason', '两个 词'], env);
  assert.equal(res.status, 7, res.stderr);
  assert.deepEqual(JSON.parse(res.stdout).argv, ['a b', '--reason', '两个 词']);
  const st = sh(join(repo, 'scripts', 'status.sh'), ['--json'], env);
  assert.equal(st.status, 7, st.stderr);
  assert.deepEqual(JSON.parse(st.stdout).argv, ['status', '--json']);
  // Called by a bare name from the scripts folder, and by a relative path from the repo.
  const bare = sh('clo.sh', ['start'], env, join(repo, 'scripts'));
  assert.equal(bare.status, 7, bare.stderr);
  assert.deepEqual(JSON.parse(bare.stdout), { argv: ['start'], testRoot: env.CLO_TEST_ROOT, script: join(repo, 'src', 'cli', 'clo.mjs') });
  const rel = sh(join('scripts', 'start.sh'), [], env, repo);
  assert.equal(rel.status, 7, rel.stderr);
  assert.deepEqual(JSON.parse(rel.stdout).argv, ['start']);
  // Called through a symlinked folder: _env.sh resolves the root with pwd -P, so Node gets the real path.
  const real = sh(join(repo, 'scripts', 'clo.sh'), ['x'], env);
  assert.equal(JSON.parse(real.stdout).script, join(repo, 'src', 'cli', 'clo.mjs'), 'positive control: the real path');
  symlinkSync(repo, join(base, 'linked repo'), 'dir');
  const linked = sh(join(base, 'linked repo', 'scripts', 'clo.sh'), ['x'], env);
  assert.equal(linked.status, 7, linked.stderr);
  assert.equal(JSON.parse(linked.stdout).script, join(repo, 'src', 'cli', 'clo.mjs'));
  // A link to the script file in the same folder works: _env.sh is next to it.
  symlinkSync('clo.sh', join(repo, 'scripts', 'clo'));
  const sameDir = sh(join(repo, 'scripts', 'clo'), ['y'], env);
  assert.equal(sameDir.status, 7, sameDir.stderr);
  assert.deepEqual(JSON.parse(sameDir.stdout).argv, ['y']);
  // A link to the script file from another folder cannot be followed with builtins only: each wrapper stops, says
  // why, and runs nothing.
  mkdirSync(join(base, 'bin'));
  for (const f of ['clo.sh', 'status.sh', 'start.sh']) {
    symlinkSync(join(repo, 'scripts', f), join(base, 'bin', f));
    const fileLink = sh(join(base, 'bin', f), ['z'], env);
    assert.equal(fileLink.status, 2, `${f}: ${fileLink.stdout}`);
    assert.match(fileLink.stderr, /No _env\.sh next to .*Link the project folder, not the script file/, f);
    assert.equal(fileLink.stdout, '', `${f}: the console did not run`);
  }
  // Without the private Node the wrappers stop and say why, and run nothing else.
  rmSync(join(repo, '.runtime', 'node', 'bin', 'node'));
  const missing = sh(join(repo, 'scripts', 'clo.sh'), ['status'], env);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Private Node is missing\. Run scripts\/setup\.sh first\./);
  assert.equal(missing.stdout, '');
});

test('the test file itself sits in the repo it claims', () => {
  assert.equal(dirname(dirname(dirname(fileURLToPath(import.meta.url)))), ROOT);
});

test('a failed process lookup is not read as gone: the record stays, nothing is signalled, stop and start say so', { timeout: 90000 }, async () => {
  const s = await stack('lookup');
  const other = bystander();
  await until(() => alive(other.pid), 'bystander');
  const info = processInfo(other.pid);
  mkdirSync(dirname(pidFileOf(s.root)), { recursive: true });
  writeFileSync(pidFileOf(s.root), JSON.stringify({ pid: other.pid, startTime: info.startTime, commandDigest: digestOf(info.commandLine), port: 1 }));
  const ctx = makeContext({ env: testEnv(s.root), stdout: { write() {} }, stderr: { write() {} } });
  assert.equal(inspectGateway(ctx.paths, ctx.env).state, 'running', 'positive control: the lookup works');

  const broken = brokenLookupEnv(s.root);
  assert.equal(lookupProcess(other.pid, broken).outcome, 'unknown');
  assert.equal(inspectGateway(ctx.paths, broken).state, 'unknown');
  const stopped = await s.run(['stop'], { env: { ...s.env, ...broken } });
  assert.equal(stopped.code, 1);
  assert.match(stopped.out, /PID 文件保留/);
  assert.equal(existsSync(pidFileOf(s.root)), true);
  assert.equal(alive(other.pid), true);
  const started = await s.run(['start'], { env: { ...s.env, ...broken } });
  assert.equal(started.code, 1);
  assert.match(started.err, /可能还在运行/);
  assert.equal(existsSync(pidFileOf(s.root)), true, 'start does not forget it either');
  assert.equal(JSON.parse((await s.run(['status', '--json'], { env: { ...s.env, ...broken } })).out).pidState, 'unknown');

  rmSync(pidFileOf(s.root));
  const gone = spawn(NODE, ['-e', ''], { cwd: tmpdir(), env: cleanChildEnv(), stdio: 'ignore', windowsHide: true });
  await new Promise((res) => gone.on('exit', res));
  assert.equal(lookupProcess(gone.pid).outcome, 'gone', 'a process that really ended is gone');
});

test('start kills what it spawned when it cannot record the PID, so nothing is left running with no record', { timeout: 60000 }, async () => {
  const s = await stack('startlookup');
  const ctx = makeContext({ env: { ...testEnv(s.root), ...s.env }, stdout: { write() {} }, stderr: { write() {} } });
  const cfg = configOf(s.root);
  await assert.rejects(startOwn(ctx, cfg, { secrets: {}, lookup: () => null }), /已结束刚启动的进程/);
  assert.equal(existsSync(pidFileOf(s.root)), false);
  const { pid } = await fakeInfo(s.root);
  await until(() => !alive(pid), 'the stand-in to be gone');
});

// Lock tests use a bare context: the lock needs only the PID file's folder, the env and a clock.
function lockCtx(label) {
  const dir = mkdtempSync(join(tmpdir(), `clo-lock-${label}-`));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return { paths: { pidFile: join(dir, 'pids', 'gateway.json') }, env: process.env, now: Date.now };
}
function placeLock(ctx, text) {
  mkdirSync(dirname(startLockFile(ctx.paths)), { recursive: true });
  writeFileSync(startLockFile(ctx.paths), text);
}
const SELF_FOUND = { outcome: 'found', info: { startTime: 'self-start', commandLine: 'x' } };
async function endedPid() {
  const gone = spawn(NODE, ['-e', ''], { cwd: tmpdir(), env: cleanChildEnv(), stdio: 'ignore', windowsHide: true });
  await new Promise((res) => gone.on('exit', res));
  return gone.pid;
}

test('a process whose command line the OS withholds is unknown: the record stays and nothing is signalled', { timeout: 90000 }, async (t) => {
  // The System process is the one every caller can see only partly: a start time and no command line. Off Windows
  // it is the first process whose exe link cannot be read.
  const withheld = withheldCmdlinePid();
  if (withheld === null) return t.skip('no process here withholds what it is from this user');
  const s = await stack('cmdline');
  const ctx = makeContext({ env: testEnv(s.root), stdout: { write() {} }, stderr: { write() {} } });
  const info = processInfo(withheld);
  assert.ok(info?.startTime, 'positive control: the start time is readable');
  assert.equal(info.commandLine, null, 'positive control: the command line is withheld');
  mkdirSync(dirname(pidFileOf(s.root)), { recursive: true });

  writeFileSync(pidFileOf(s.root), JSON.stringify({ pid: withheld, startTime: info.startTime, commandDigest: 'digest-from-when-it-could-be-read' }));
  const seen = inspectGateway(ctx.paths, ctx.env);
  assert.equal(seen.state, 'unknown');
  assert.equal(seen.cause, 'cmdline_unreadable');
  const stopped = stopGateway(ctx);
  assert.equal(stopped.reason, 'lookup_failed', 'the reason the CLI already handles');
  assert.equal(stopped.cause, 'cmdline_unreadable');
  assert.equal(existsSync(pidFileOf(s.root)), true, 'the record is kept');

  writeFileSync(pidFileOf(s.root), JSON.stringify({ pid: withheld, startTime: otherStartTime(), commandDigest: 'x' }));
  assert.equal(inspectGateway(ctx.paths, ctx.env).state, 'mismatch', 'another start time still proves the PID changed hands');
});

test('start lock: runs fn, returns its value, holds the file meanwhile, and releases after a throw too', async () => {
  const ctx = lockCtx('basic');
  const lookup = () => SELF_FOUND;
  const value = await withStartLock(ctx, async () => {
    const rec = readJson(startLockFile(ctx.paths));
    assert.equal(rec.pid, process.pid);
    assert.equal(rec.startTime, 'self-start');
    return 'done';
  }, { lookup });
  assert.equal(value, 'done');
  assert.equal(existsSync(startLockFile(ctx.paths)), false);
  await assert.rejects(withStartLock(ctx, async () => { throw new Error('inner'); }, { lookup }), /inner/);
  assert.equal(existsSync(startLockFile(ctx.paths)), false);
});

test('start lock: a second caller is refused and its fn never runs', async () => {
  const ctx = lockCtx('second');
  const lookup = () => SELF_FOUND;
  let ran = false;
  await withStartLock(ctx, async () => {
    await assert.rejects(withStartLock(ctx, async () => { ran = true; }, { lookup }), /另一个 clo start 正在运行/);
    assert.equal(inspectStartLock(ctx, { lookup }).state, 'held');
    assert.equal(existsSync(startLockFile(ctx.paths)), true, 'the refused caller leaves the lock alone');
  }, { lookup });
  assert.equal(ran, false);
  assert.equal(inspectStartLock(ctx, { lookup }).state, 'free');
});

test('start lock: only a provable end frees it: a gone or reused PID does, an unknown or unreadable holder does not', { timeout: 60000 }, async () => {
  const ctx = lockCtx('stale');
  let ran = 0;
  const enter = async () => { ran += 1; };

  // The real lookup, on a process that really ended.
  placeLock(ctx, JSON.stringify({ pid: await endedPid(), startTime: 'x' }));
  assert.equal(inspectStartLock(ctx).state, 'stale');
  await withStartLock(ctx, enter);
  assert.equal(ran, 1);

  // The real lookup, on a live process with another start time: its PID was reused, and it is left alive.
  const other = bystander();
  await until(() => alive(other.pid), 'bystander');
  placeLock(ctx, JSON.stringify({ pid: other.pid, startTime: '2001-01-01T00:00:00.0000000Z' }));
  await withStartLock(ctx, enter);
  assert.equal(ran, 2);
  assert.equal(alive(other.pid), true);

  // The same process, its start time matching: held.
  placeLock(ctx, JSON.stringify({ pid: other.pid, startTime: processInfo(other.pid).startTime }));
  await assert.rejects(withStartLock(ctx, enter), /另一个 clo start 正在运行/);

  // No start time on record, so a live PID proves nothing.
  placeLock(ctx, JSON.stringify({ pid: other.pid, startTime: null }));
  await assert.rejects(withStartLock(ctx, enter), /另一个 clo start 正在运行/);

  // A lookup that failed says nothing about the holder.
  placeLock(ctx, JSON.stringify({ pid: other.pid, startTime: 'x' }));
  await assert.rejects(withStartLock(ctx, enter, { lookup: () => ({ outcome: 'unknown' }) }), /查不到持有启动锁/);
  assert.equal(existsSync(startLockFile(ctx.paths)), true);

  // A holder may be between creating the file and writing it.
  for (const text of ['', 'garbage', '{"pid":"x"}']) {
    placeLock(ctx, text);
    await assert.rejects(withStartLock(ctx, enter, { lookup: () => SELF_FOUND }), /启动锁读不出内容/);
    assert.equal(readFileSync(startLockFile(ctx.paths), 'utf8'), text);
  }
  assert.equal(ran, 2);
});

test('start lock: a lock that changed after it was judged stale is not removed', async () => {
  const ctx = lockCtx('reclaimrace');
  const fresh = JSON.stringify({ pid: 222, startTime: 'fresh' });
  placeLock(ctx, JSON.stringify({ pid: 111, startTime: 'old' }));
  let swapped = false;
  const lookup = (pid) => {
    if (pid === process.pid) return SELF_FOUND;
    if (pid === 111) {
      // The other start has just reclaimed the same stale lock and taken it.
      if (!swapped) { swapped = true; placeLock(ctx, fresh); }
      return { outcome: 'gone' };
    }
    return { outcome: 'found', info: { startTime: 'fresh', commandLine: 'x' } };
  };
  let ran = false;
  await assert.rejects(withStartLock(ctx, async () => { ran = true; }, { lookup }), /另一个 clo start 正在运行/);
  assert.equal(ran, false);
  assert.equal(readFileSync(startLockFile(ctx.paths), 'utf8'), fresh);
  assert.equal(existsSync(`${startLockFile(ctx.paths)}.reclaim`), false);
});

test('start lock: release leaves a lock that is no longer its own', async () => {
  const ctx = lockCtx('release');
  const other = JSON.stringify({ pid: 222, startTime: 'other' });
  await withStartLock(ctx, async () => { placeLock(ctx, other); }, { lookup: () => SELF_FOUND });
  assert.equal(readFileSync(startLockFile(ctx.paths), 'utf8'), other);
});

test('start lock across real processes: one wins, the rest are refused, and a killed holder can be reclaimed', { timeout: 120000 }, async () => {
  const ctx = lockCtx('procs');
  const dir = dirname(dirname(startLockFile(ctx.paths)));
  const lifecycleUrl = new URL('../../src/cli/lifecycle.mjs', import.meta.url).href;
  const script = `
    import { existsSync, writeFileSync } from 'node:fs';
    import { join } from 'node:path';
    import { withStartLock } from ${JSON.stringify(lifecycleUrl)};
    const dir = process.argv[1];
    const ctx = { paths: { pidFile: join(dir, 'pids', 'gateway.json') }, env: process.env, now: Date.now };
    try {
      await withStartLock(ctx, async () => {
        writeFileSync(join(dir, 'winner-' + process.pid), '');
        while (!existsSync(join(dir, 'release'))) await new Promise((r) => { setTimeout(r, 50); });
      });
    } catch (e) {
      console.log(e.message);
      process.exit(3);
    }
  `;
  const contender = () => {
    const child = spawn(NODE, ['--input-type=module', '-e', script, dir], { cwd: tmpdir(), env: cleanChildEnv(), stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    cleanups.push(() => child.kill());
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    const exit = new Promise((res) => { child.on('exit', (code) => res({ code, out: () => out })); });
    return { child, exit };
  };
  const winners = () => readdirSync(dir).filter((n) => n.startsWith('winner-'));

  const all = [contender(), contender(), contender()];
  await until(() => winners().length > 0, 'a winner', 60000);
  const winnerPid = Number(winners()[0].slice('winner-'.length));
  const losers = all.filter((c) => c.child.pid !== winnerPid);
  assert.equal(losers.length, 2);
  for (const l of losers) {
    const { code, out } = await l.exit;
    assert.equal(code, 3);
    // On Windows the holder is looked up through PowerShell (30 s limit). On a loaded runner, with three contenders
    // looking it up at once, that lookup can fail, and then the lock is kept and the start refused with the
    // lookup_failed text instead (seen once on GitHub Actions, 2026-12-14). Both are the same refusal. Each text has
    // its own stubbed test above; off Windows the lookup reads /proc and the running text is required.
    assert.match(out(), IS_WINDOWS ? /另一个 clo start 正在运行|查不到持有启动锁的进程 \d+ 的状态/ : /另一个 clo start 正在运行/);
  }
  assert.equal(winners().length, 1);

  // The holder dies without releasing. The next one proves that and takes over.
  all.find((c) => c.child.pid === winnerPid).child.kill();
  await all.find((c) => c.child.pid === winnerPid).exit;
  assert.equal(existsSync(startLockFile(ctx.paths)), true);
  const next = contender();
  await until(() => winners().length === 2, 'the next start to take over', 60000);
  writeFileSync(join(dir, 'release'), '');
  assert.equal((await next.exit).code, 0);
  assert.equal(existsSync(startLockFile(ctx.paths)), false);
});

// Registered before anything is asserted, so a failing run still ends both processes and the test file can exit.
async function cleanUpStandIn(root) {
  const { pid, childPid } = await fakeInfo(root);
  // Off Windows these are bare PIDs with no record and no handle, so each is ended only if it still has the start
  // time it has now.
  if (!IS_WINDOWS) {
    for (const p of [childPid, pid]) {
      const ticks = startTicksOf(p);
      cleanups.push(() => killIfSame(p, ticks));
    }
    return pid;
  }
  for (const p of [childPid, pid]) cleanups.push(() => spawnSync('taskkill', ['/PID', String(p), '/F'], { cwd: tmpdir(), env: cleanChildEnv(), windowsHide: true }));
  return pid;
}

test('start ends what it spawned when the PID file cannot be written, and reports it', { timeout: 60000 }, async () => {
  const s = await stack('pidwrite');
  const ctx = makeContext({ env: { ...testEnv(s.root), ...s.env }, stdout: { write() {} }, stderr: { write() {} } });
  mkdirSync(pidFileOf(s.root), { recursive: true }); // A folder in its place, so the final rename fails.
  const failure = await startOwn(ctx, configOf(s.root), { secrets: {} }).then(() => null, (e) => e);
  const pid = await cleanUpStandIn(s.root);
  assert.match(String(failure?.message), /写不进 PID 文件.*已结束刚启动的进程/);
  await until(() => !alive(pid), 'the stand-in to be gone');
});

test('start treats a lookup with no command line as no information: it ends the child and writes no record', { timeout: 60000 }, async () => {
  const s = await stack('startnocmd');
  const ctx = makeContext({ env: { ...testEnv(s.root), ...s.env }, stdout: { write() {} }, stderr: { write() {} } });
  const failure = await startOwn(ctx, configOf(s.root), { secrets: {}, lookup: () => ({ startTime: 'x', commandLine: null }) }).then(() => null, (e) => e);
  const pid = await cleanUpStandIn(s.root);
  assert.match(String(failure?.message), /已结束刚启动的进程/);
  assert.equal(existsSync(pidFileOf(s.root)), false);
  await until(() => !alive(pid), 'the stand-in to be gone');
});

// --- Provider Keys: read from .env by their own names; a bot on OpenRouter with search off gets none of them. ---

test('the Anthropic Key is read from .env and counted for duplicates, but a bot on OpenRouter never gets it under any name', () => {
  const r = makeRoot('env-anthropic', null);
  roots.push(r);
  const f = join(r.root, 'x.env');
  writeFileSync(f, `CLO_CHAT_API_KEY=k\nCLO_ANTHROPIC_API_KEY=a1\nCLO_ANTHROPIC_API_KEY=a2\nANTHROPIC_API_KEY=nope\nCLO_TEST_ANTHROPIC_API_KEY=nope\n`);
  const secrets = parseEnvFile(f);
  assert.deepEqual(secrets, { CLO_CHAT_API_KEY: 'k', CLO_ANTHROPIC_API_KEY: 'a2' }, 'the last line wins; the SDK name and the probe name are not read');
  assert.ok(PROVIDER_ENV_FILE_KEYS.includes('CLO_ANTHROPIC_API_KEY'));
  assert.deepEqual(duplicateEnvNames(f), ['CLO_ANTHROPIC_API_KEY']);
  const ctx = makeContext({ env: testEnv(r.root), stdout: { write() {} }, stderr: { write() {} } });
  const host = ownEnv(ctx.paths, { ...ctx.env, ANTHROPIC_API_KEY: 'parent', CLO_PROVIDER_API_KEY: 'parent' }, { secrets });
  assert.equal(host.OPENROUTER_API_KEY, 'k', 'positive control: the chat key passes');
  assert.ok(!Object.values(host).includes('a2'), 'the Anthropic Key value is nowhere in the env of a bot on OpenRouter');
  for (const k of ['CLO_ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY', 'CLO_PROVIDER_API_KEY', 'CLO_TEST_ANTHROPIC_API_KEY']) assert.equal(host[k], undefined, k);
});

test('both search Keys are read from .env by their own names, and a bot with search off never gets either under any name', () => {
  const r = makeRoot('env-search-keys', null);
  roots.push(r);
  const f = join(r.root, 'x.env');
  writeFileSync(f, `CLO_CHAT_API_KEY=k\nCLO_SEARCH_API_KEY=s1\nCLO_SEARCH_PERPLEXITY_API_KEY=p1\nCLO_SEARCH_PERPLEXITY_API_KEY=p2\nPERPLEXITY_API_KEY=nope\nCLO_TEST_PERPLEXITY_API_KEY=nope\n`);
  const secrets = parseEnvFile(f);
  assert.deepEqual(secrets, { CLO_CHAT_API_KEY: 'k', CLO_SEARCH_API_KEY: 's1', CLO_SEARCH_PERPLEXITY_API_KEY: 'p2' }, 'the last line wins; the upstream name and the probe name are not read');
  assert.deepEqual(duplicateEnvNames(f), ['CLO_SEARCH_PERPLEXITY_API_KEY']);
  const ctx = makeContext({ env: testEnv(r.root), stdout: { write() {} }, stderr: { write() {} } });
  const parent = { ...ctx.env, PERPLEXITY_API_KEY: 'parent', CLO_SEARCH_KEY: 'parent', CLO_SEARCH_KEY_PROVIDER: 'perplexity-search', CLO_SEARCH_PERPLEXITY_API_KEY: 'parent', CLO_TEST_PERPLEXITY_API_KEY: 'parent' };
  const host = ownEnv(ctx.paths, parent, { secrets });
  assert.equal(host.OPENROUTER_API_KEY, 'k', 'positive control: the chat key passes');
  for (const v of ['s1', 'p2', 'parent']) assert.ok(!Object.values(host).includes(v), `${v} is nowhere in the env of a bot with search off`);
  for (const k of ['CLO_SEARCH_API_KEY', 'CLO_SEARCH_PERPLEXITY_API_KEY', 'CLO_TEST_PERPLEXITY_API_KEY', 'PERPLEXITY_API_KEY', 'CLO_SEARCH_KEY', 'CLO_SEARCH_KEY_PROVIDER']) assert.equal(host[k], undefined, k);
});

test('requireSecrets in live asks for the active kind\'s Key; test mode refuses a non-loopback Anthropic base', () => {
  const live = { ...withProviders(enabledConfig(), { active: 'anthropic', anthropicBaseUrl: 'http://127.0.0.1:9' }), mode: 'live' };
  const base = { CLO_QQ_APP_ID: APP_ID, CLO_QQ_APP_SECRET: FAKE_SECRET };
  assert.throws(() => requireSecrets(live, { ...base, CLO_CHAT_API_KEY: FAKE_KEY }), /缺少：CLO_ANTHROPIC_API_KEY/);
  assert.doesNotThrow(() => requireSecrets(live, { ...base, CLO_ANTHROPIC_API_KEY: 'x' }), 'control: the Anthropic Key alone is enough');
  const orLive = { ...enabledConfig(), mode: 'live' };
  assert.throws(() => requireSecrets(orLive, { ...base, CLO_ANTHROPIC_API_KEY: 'x' }), /缺少：CLO_CHAT_API_KEY/);
  assert.doesNotThrow(() => requireSecrets({ ...live, mode: 'dry-run' }, base), 'dry-run calls no model');

  const env = testEnv('x', { CLO_TEST_NODE_IMPORT: NET_GUARD });
  assert.doesNotThrow(() => assertTestModeWired(live, env), 'control: a loopback base');
  const real = structuredClone(live);
  delete real.providers.anthropic.baseUrl;
  assert.throws(() => assertTestModeWired(real, env), /anthropic 接口的 baseUrl 必须是 loopback/);
});
