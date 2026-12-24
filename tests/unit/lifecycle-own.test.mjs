// The own runtime's side of clo start, stop, apply and status, with a stand-in bot entry and project-owned PIDs.
// Nothing here can reach QQ or OpenRouter; other Node processes must survive.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { makeContext } from '../../src/cli/common.mjs';
import { BOT_NODE_FLAGS, botEntry, digestOf, ensureOwnEnvClean, forbiddenOwnArgs, modelKeyNames, ownArgs, ownEnv, processInfo, readPidRecord, scopeWarning, startLockFile } from '../../src/cli/lifecycle.mjs';
import { CONSUMER_LEASE_KEY, STOP_REQUEST_KEY } from '../../src/clo-plugin/lib/channels/qq/lease.js';
import { endRecordedTree } from '../../src/cli/platform.mjs';
import { cleanChildEnv } from '../harness/clean-env.mjs';
import { FAKE_ANTHROPIC_KEY } from '../harness/fake-keys.mjs';
import { IS_WINDOWS, LINUX_ONLY } from '../harness/platform.mjs';
import { clo, configOf, dbOf, effectiveOf, enabledConfig, fakeProvider, FAKE_KEY, FAKE_SECRET, makeRoot, NET_GUARD, NODE, readJson, testEnv, withDb, withProviders, writePriceBook } from './_cli-helper.mjs';

const roots = [];
const cleanups = [];
after(() => {
  for (const fn of cleanups) {
    try { fn(); } catch { /* best effort */ }
  }
  roots.forEach((r) => r.cleanup());
});

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const alive = (pid) => processInfo(pid) !== null;
async function until(cond, what, ms = 20000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await cond();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await sleep(100);
  }
}

// Stands in for src/bot/main.mjs: reports what it was started with, then stays up.
const FAKE_BOT = `
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
writeFileSync(join(process.env.CLO_TEST_ROOT, 'fake-bot.json'), JSON.stringify({ pid: process.pid, cwd: process.cwd(), args: process.argv.slice(2), execArgv: process.execArgv, execPath: process.execPath, env: process.env }));
setInterval(() => {}, 1000);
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

const pidFileOf = (root) => join(root, '.runtime', 'pids', 'gateway.json');
const openclawJsonOf = (root) => join(root, '.runtime', 'state', 'openclaw.json');
const setRuntime = (root, runtime) => writeFileSync(join(root, 'config.json'), JSON.stringify({ ...configOf(root), runtime }, null, 2));
// What a build that still ran the OpenClaw Gateway left behind: a PID record with no runtime field, for a live process.
function recordOldGateway(root, pid) {
  const info = processInfo(pid);
  mkdirSync(dirname(pidFileOf(root)), { recursive: true });
  const record = { pid, startTime: info.startTime, commandDigest: digestOf(info.commandLine) };
  writeFileSync(pidFileOf(root), JSON.stringify(record));
  return record;
}

async function stack(label) {
  const r = makeRoot(label, enabledConfig());
  roots.push(r);
  const botDir = join(r.root, 'bot');
  mkdirSync(botDir, { recursive: true });
  writeFileSync(join(botDir, 'main.mjs'), FAKE_BOT);
  const cfg = configOf(r.root);
  cfg.gatewayPort = await freePort();
  cfg.runtime = 'own';
  writeFileSync(join(r.root, 'config.json'), JSON.stringify(cfg, null, 2));
  const env = {
    CLO_TEST_NODE_IMPORT: NET_GUARD,
    CLO_TEST_BOT_ENTRY: join(botDir, 'main.mjs'),
    CLO_NET_GUARD_LOG: join(r.root, 'net-guard.jsonl'),
    // A hostile parent: none of these may reach the child.
    HTTP_PROXY: 'http://127.0.0.1:1',
    https_proxy: 'http://127.0.0.1:1',
    NODE_OPTIONS: '--inspect=127.0.0.1:9229',
    OPENROUTER_API_KEY: 'PARENT-KEY-MUST-NOT-PASS',
    CLO_CHAT_API_KEY: 'PARENT-KEY-MUST-NOT-PASS',
    CLO_SEARCH_API_KEY: 'PARENT-KEY-MUST-NOT-PASS',
    PERPLEXITY_API_KEY: 'PARENT-KEY-MUST-NOT-PASS',
    OPENCLAW_STATE_DIR: 'PARENT-MUST-NOT-PASS',
  };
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

const fakeBot = (root) => until(() => existsSync(join(root, 'fake-bot.json')) && readJson(join(root, 'fake-bot.json')), 'fake bot to report');

function bystander() {
  const child = spawn(NODE, ['-e', 'setInterval(() => {}, 1000)'], { cwd: tmpdir(), env: cleanChildEnv(), stdio: 'ignore', windowsHide: true });
  cleanups.push(() => child.kill());
  return child;
}

test('the bot env is an allowlist: the secrets from .env under their child names, the effective path, no host setting', () => {
  const r = makeRoot('ownenv', null);
  roots.push(r);
  const ctx = makeContext({ env: testEnv(r.root, { CLO_TEST_CRASH_AT: 'x', CLO_NET_GUARD_LOG: 'g' }), stdout: { write() {} }, stderr: { write() {} } });
  const parent = { ...ctx.env, HTTP_PROXY: 'x', NODE_OPTIONS: '--require=x', OPENROUTER_API_KEY: 'PARENT', CLO_CHAT_API_KEY: 'PARENT', CLO_SEARCH_API_KEY: 'PARENT', CLO_QQ_APP_SECRET: 'PARENT', PERPLEXITY_API_KEY: 'x', OPENCLAW_HOME: 'x', OPENCLAW_GATEWAY_TOKEN: 'x', USERNAME: 'someone' };
  const secrets = { CLO_CHAT_API_KEY: 'FROMFILE', CLO_QQ_APP_ID: 'APP', CLO_QQ_APP_SECRET: 'SECRET' };
  const own = ownEnv(ctx.paths, parent, { secrets });
  assert.deepEqual(Object.keys(own).filter((k) => k.startsWith('OPENCLAW_')), [], 'no host setting and no token');
  assert.equal(own.OPENROUTER_API_KEY, 'FROMFILE', 'the chat Key under its child name');
  assert.equal(own.CLO_QQ_APP_ID, 'APP');
  assert.equal(own.CLO_QQ_APP_SECRET, 'SECRET');
  assert.equal(own.CLO_EFFECTIVE_PATH, ctx.paths.effectiveJson);
  for (const k of ['CLO_TEST_ROOT', 'CLO_TEST_CRASH_AT', 'CLO_NET_GUARD_LOG']) assert.equal(own[k], parent[k], k);
  for (const k of ['HTTP_PROXY', 'NODE_OPTIONS', 'CLO_CHAT_API_KEY', 'CLO_SEARCH_API_KEY', 'PERPLEXITY_API_KEY', 'USERNAME']) assert.equal(own[k], undefined, k);
  assert.ok(!Object.values(own).includes('PARENT'), 'no value of the parent');
  assert.deepEqual(ensureOwnEnvClean(own), []);
  assert.equal(ownEnv(ctx.paths, parent).OPENROUTER_API_KEY, undefined, 'nothing from the parent stands in for the file');
});

test('the bot args: the node flags, the net guard in test mode, the entry, and nothing that listens', () => {
  const r = makeRoot('ownargs', null);
  roots.push(r);
  const ctx = makeContext({ env: testEnv(r.root), stdout: { write() {} }, stderr: { write() {} } });
  const real = ownArgs(ctx.paths, {});
  assert.deepEqual(real, [...BOT_NODE_FLAGS, botEntry(ctx.paths)]);
  assert.match(botEntry(ctx.paths), /[\\/]src[\\/]bot[\\/]main\.mjs$/);
  const guarded = ownArgs(ctx.paths, { ...ctx.env, CLO_TEST_NODE_IMPORT: NET_GUARD, CLO_TEST_BOT_ENTRY: join(r.root, 'x.mjs') });
  assert.ok(guarded.some((a) => /net-guard\.mjs$/.test(a)), 'test mode loads the net guard');
  assert.equal(guarded.at(-1), join(r.root, 'x.mjs'));
  assert.equal(ownArgs(ctx.paths, { CLO_TEST_BOT_ENTRY: join(r.root, 'x.mjs') }).at(-1), botEntry(ctx.paths), 'outside test mode the entry is fixed');
  assert.deepEqual(forbiddenOwnArgs(real), []);
  assert.deepEqual(forbiddenOwnArgs(['--inspect=0', '--use-env-proxy', '--port', '--max-semi-space-size=8']), ['--inspect=0', '--use-env-proxy', '--port'], 'positive control: the check finds them');
});

test('apply writes effective.json and the system prompt, and no host file; a config that names openclaw is refused and nothing is rewritten', async () => {
  const s = await stack('apply');
  assert.equal((await s.run(['apply'])).code, 0);
  assert.equal(effectiveOf(s.root).runtime, 'own');
  assert.ok(readFileSync(join(s.root, '.runtime', 'clo', 'system-prompt.md'), 'utf8').includes('<!-- clo-policy:1 -->'));
  assert.equal(existsSync(openclawJsonOf(s.root)), false, 'no openclaw.json');
  assert.equal(existsSync(join(s.root, '.runtime', 'workspace')), false, 'no host workspace');

  // What an older build left under .runtime is not touched (R4): apply neither reads nor removes it.
  mkdirSync(dirname(openclawJsonOf(s.root)), { recursive: true });
  writeFileSync(openclawJsonOf(s.root), '{"left":"over"}');
  const before = readFileSync(join(s.root, '.runtime', 'clo', 'effective.json'), 'utf8');
  setRuntime(s.root, 'openclaw');
  const back = await s.run(['apply']);
  assert.equal(back.code, 1);
  assert.match(back.err, /配置无效：\n\s+runtime: /);
  assert.match(back.err, /没有 OpenClaw 运行时。把 config\.json 里的 "runtime": "openclaw" 改成 "own"（或者删掉这一行），再运行 clo apply/);
  assert.equal(readFileSync(join(s.root, '.runtime', 'clo', 'effective.json'), 'utf8'), before, 'effective.json is untouched');
  const started = await s.run(['start']);
  assert.equal(started.code, 1, 'and nothing starts on it');
  assert.equal(existsSync(join(s.root, 'fake-bot.json')), false);

  // No runtime field at all is own.
  const { runtime: _named, ...unnamed } = configOf(s.root);
  writeFileSync(join(s.root, 'config.json'), JSON.stringify(unnamed, null, 2));
  const own = await s.run(['apply']);
  assert.equal(own.code, 0, own.err);
  assert.equal(effectiveOf(s.root).runtime, 'own');
  assert.equal(readFileSync(openclawJsonOf(s.root), 'utf8'), '{"left":"over"}', 'the leftover host file is as it was');
});

test('search: start gives the bot the search Key as CLO_SEARCH_KEY only while search is on', { timeout: 120000 }, async () => {
  const s = await stack('search');
  const SEARCH_VALUE = 'FAKE-SEARCH-KEY-FOR-TEST';
  appendFileSync(join(s.root, '.env'), `CLO_SEARCH_API_KEY=${SEARCH_VALUE}\n`);
  const cfgFile = join(s.root, 'config.json');
  const report = join(s.root, 'fake-bot.json');
  const startOnce = async (searchOn) => {
    const cfg = configOf(s.root);
    cfg.searchProvider = searchOn ? 'openrouter-sonar' : 'none';
    if (searchOn) {
      cfg.acks = { ...cfg.acks, search: { provider: 'openrouter-sonar', at: '2026-11-17T00:00:00.000Z' } };
      cfg.budget = { ...cfg.budget, searchKeyDailyLimitUsd: 0.5 };
    }
    writeFileSync(cfgFile, JSON.stringify(cfg, null, 2));
    rmSync(report, { force: true });
    const started = await s.run(['start']);
    assert.equal(started.code, 0, `${started.out}${started.err}`);
    assert.ok(!`${started.out}${started.err}`.includes(SEARCH_VALUE), 'printed the search Key');
    const info = await fakeBot(s.root);
    assert.equal((await s.run(['stop'])).code, 0);
    return info;
  };
  const off = await startOnce(false);
  assert.equal(off.env.CLO_SEARCH_KEY, undefined, 'off: no search Key, though .env has one');
  assert.equal(off.env.OPENROUTER_API_KEY, FAKE_KEY, 'control: the chat Key passes');
  // Search turned on by hand, with no record of `clo search enable`: start refuses before any process.
  const hand = configOf(s.root);
  hand.searchProvider = 'openrouter-sonar';
  hand.acks = { ...hand.acks, search: { provider: 'openrouter-sonar', at: '2026-11-17T00:00:00.000Z' } };
  hand.budget = { ...hand.budget, searchKeyDailyLimitUsd: 0.5 };
  writeFileSync(cfgFile, JSON.stringify(hand, null, 2));
  const refused = await s.run(['start']);
  assert.notEqual(refused.code, 0);
  assert.match(`${refused.out}${refused.err}`, /clo search enable/);
  // What `clo search enable` records, then the same config starts.
  withDb(s.root, (store) => store.setControl('search_enabled', 'openrouter-sonar', 'test'));
  const on = await startOnce(true);
  assert.equal(on.env.CLO_SEARCH_KEY, SEARCH_VALUE, 'on: from the temp .env, not the parent');
  assert.equal(on.env.OPENROUTER_API_KEY, FAKE_KEY);
  for (const k of ['CLO_SEARCH_API_KEY', 'PERPLEXITY_API_KEY']) assert.equal(on.env[k], undefined, k);
  assert.deepEqual(effectiveOf(s.root).search?.provider, 'openrouter-sonar', 'start applied the search block');
  assert.equal(on.env.CLO_SEARCH_KEY_PROVIDER, 'openrouter-sonar', 'with the name of the provider the Key belongs to');

  // The second search provider: only its own Key is handed over, with its name, and the OpenRouter search Key stays
  // behind. What `clo search enable --provider perplexity-search` records is written here by hand.
  const PPLX_VALUE = 'pplx-FAKE-SEARCH-KEY-FOR-TEST';
  appendFileSync(join(s.root, '.env'), `CLO_SEARCH_PERPLEXITY_API_KEY=${PPLX_VALUE}\nCLO_TEST_PERPLEXITY_API_KEY=pplx-FAKE-PROBE-KEY-FOR-TEST\n`);
  const px = configOf(s.root);
  px.searchProvider = 'perplexity-search';
  px.acks = { ...px.acks, search: { provider: 'perplexity-search', at: '2026-12-03T00:00:00.000Z' } };
  px.search = { ...px.search, baseUrl: 'http://127.0.0.1:9' };
  writeFileSync(cfgFile, JSON.stringify(px, null, 2));
  const handPx = await s.run(['start']);
  assert.notEqual(handPx.code, 0, 'a hand edit to the other search provider is refused before any process');
  assert.match(`${handPx.out}${handPx.err}`, /换搜索接口算一次模型变更/);
  withDb(s.root, (store) => store.setControl('search_enabled', 'perplexity-search', 'test'));
  rmSync(report, { force: true });
  const startedPx = await s.run(['start']);
  assert.equal(startedPx.code, 0, `${startedPx.out}${startedPx.err}`);
  assert.ok(!`${startedPx.out}${startedPx.err}`.includes(PPLX_VALUE), 'printed the Perplexity Key');
  const onPx = await fakeBot(s.root);
  assert.equal((await s.run(['stop'])).code, 0);
  assert.equal(onPx.env.CLO_SEARCH_KEY, PPLX_VALUE, 'the Perplexity Key, under the one child name');
  assert.equal(onPx.env.CLO_SEARCH_KEY_PROVIDER, 'perplexity-search');
  assert.ok(!Object.values(onPx.env).includes(SEARCH_VALUE), 'the OpenRouter search Key is not handed over then');
  assert.ok(!Object.values(onPx.env).includes('pplx-FAKE-PROBE-KEY-FOR-TEST'), 'the probe Key never is');
  for (const k of ['CLO_SEARCH_PERPLEXITY_API_KEY', 'CLO_TEST_PERPLEXITY_API_KEY', 'CLO_SEARCH_API_KEY', 'PERPLEXITY_API_KEY']) assert.equal(onPx.env[k], undefined, k);
  assert.equal(onPx.env.OPENROUTER_API_KEY, FAKE_KEY, 'control: the chat Key still passes');
  assert.equal(effectiveOf(s.root).search?.provider, 'perplexity-search');
});

test('start, status, second start, stop under own: private Node, allowlisted env, no port, own PID only', { timeout: 120000 }, async () => {
  const s = await stack('start');
  const other = bystander();
  await until(() => alive(other.pid), 'bystander');

  const started = await s.run(['start']);
  assert.equal(started.code, 0, `${started.out}${started.err}`);
  assert.match(started.out, /不监听端口/);
  for (const raw of [FAKE_KEY, FAKE_SECRET]) assert.ok(!`${started.out}${started.err}`.includes(raw), 'printed a secret');
  assert.equal(existsSync(openclawJsonOf(s.root)), false, 'start needed no host config');

  const info = await fakeBot(s.root);
  const rec = readJson(pidFileOf(s.root));
  assert.equal(rec.pid, info.pid);
  assert.equal(rec.runtime, 'own');
  assert.equal(rec.port, null);
  assert.ok(rec.startTime && rec.commandDigest);
  assert.equal(info.execPath.toLowerCase(), NODE.toLowerCase(), 'the private Node');
  assert.equal(info.cwd.toLowerCase(), join(s.root, '.runtime', 'gateway-cwd').toLowerCase(), 'never the project root');
  assert.deepEqual(info.args, [], 'no gateway, port or bind argument');
  assert.ok(info.execArgv.includes('--max-semi-space-size=8'));
  assert.ok(info.execArgv.some((a) => /net-guard\.mjs/.test(a)), 'the net guard is loaded');
  assert.ok(!info.execArgv.some((a) => /inspect|use-env-proxy/.test(a)));
  assert.equal(info.env.OPENROUTER_API_KEY, FAKE_KEY, 'from the temp .env, not the parent');
  assert.equal(info.env.CLO_QQ_APP_SECRET, FAKE_SECRET);
  assert.equal(info.env.CLO_EFFECTIVE_PATH.toLowerCase(), join(s.root, '.runtime', 'clo', 'effective.json').toLowerCase());
  assert.equal(info.env.CLO_TEST_ROOT, s.root);
  for (const k of ['HTTP_PROXY', 'https_proxy', 'NODE_OPTIONS', 'PERPLEXITY_API_KEY', 'CLO_CHAT_API_KEY', 'CLO_SEARCH_API_KEY']) assert.equal(info.env[k], undefined, k);
  assert.deepEqual(Object.keys(info.env).filter((k) => k.startsWith('OPENCLAW_')), []);
  assert.ok(!processInfo(rec.pid).commandLine.includes(FAKE_KEY), 'a secret on the command line');

  const report = JSON.parse((await s.run(['status', '--json'])).out);
  assert.equal(report.pidState, 'running');
  assert.equal(report.runtime, 'own');
  assert.equal(report.pidRuntime, 'own');
  assert.match((await s.run(['status'])).out, /可洛进程：进程 \d+ 在运行/);
  // Her group memory lives in this process: status says when it started, from the PID record.
  assert.equal(report.processStartedAt, Date.parse(rec.startedAt), 'the start time of the PID record');
  assert.ok(Number.isFinite(report.processStartedAt));
  const startedShown = new Date(report.processStartedAt + 8 * 3600000).toISOString().replace('T', ' ').slice(0, 19);
  assert.ok((await s.run(['status'])).out.includes(`内存：可洛进程 ${startedShown} 启动，她记得的群聊最早从那时算起（重启就清空）。`));

  const second = await s.run(['start']);
  assert.equal(second.code, 1);
  assert.match(second.err, /已在运行/);
  assert.equal(readJson(pidFileOf(s.root)).pid, rec.pid);

  const stopped = await s.run(['stop']);
  assert.equal(stopped.code, 0, stopped.err);
  assert.match(stopped.out, /已停止 可洛进程/);
  await until(() => !alive(info.pid), 'the bot to go', 10000);
  assert.equal(existsSync(pidFileOf(s.root)), false);
  assert.match((await s.run(['status'])).out, /^内存：可洛进程没有在运行，她的群聊记忆是空的。$/m, 'stopped: the memory went with the process');
  assert.equal(JSON.parse((await s.run(['status', '--json'])).out).processStartedAt, null);
  assert.equal(alive(other.pid), true, 'another Node process is untouched');
});

// The unit lifetime warning, end to end: clo start reads the started process's cgroup and prints the warning, and clo
// status prints it for a recorded process it matched, and for nothing else. Test mode never reads the real cgroup;
// CLO_TEST_CGROUP_FILE stands for the unit clo start runs in, which the child stays in.
test('scope warning: start and status print it in a desktop app scope, not in our own scope, and status only for a matched PID', { timeout: 120000, skip: LINUX_ONLY }, async () => {
  const s = await stack('scope');
  const dir = join(s.root, 'cgroups');
  mkdirSync(dir, { recursive: true });
  const appScope = join(dir, 'app');
  const ownScope = join(dir, 'own');
  writeFileSync(appScope, '0::/user.slice/user-1000.slice/user@1000.service/app.slice/app-gnome-org.example.Editor-4242.scope\n');
  writeFileSync(ownScope, '0::/user.slice/user-1000.slice/user@1000.service/app.slice/clo-qq-manual.scope\n');
  const expected = scopeWarning(makeContext({ env: testEnv(s.root), stdout: { write() {} }, stderr: { write() {} } }), 'app-scope', 'own');
  assert.ok(expected.startsWith('注意：可洛进程在桌面应用的临时 scope'), expected);
  const inApp = (argv) => s.run(argv, { env: { ...s.env, CLO_TEST_CGROUP_FILE: appScope } });
  const inOwn = (argv) => s.run(argv, { env: { ...s.env, CLO_TEST_CGROUP_FILE: ownScope } });

  const started = await inApp(['start']);
  assert.equal(started.code, 0, `${started.out}${started.err}`);
  assert.ok(started.out.split('\n').includes(expected), started.out);
  await fakeBot(s.root);
  let report = JSON.parse((await inApp(['status', '--json'])).out);
  assert.equal(report.pidState, 'running');
  assert.equal(report.scopeWarning, expected, 'status, for the matched PID');
  assert.ok((await inApp(['status'])).out.split('\n').includes(expected), 'status text');
  assert.equal(JSON.parse((await inOwn(['status', '--json'])).out).scopeWarning, null, 'the same running PID in our own scope');

  // A record the PID no longer matches (reused PID): the cgroup is not read, whatever it says.
  const rec = readJson(pidFileOf(s.root));
  writeFileSync(pidFileOf(s.root), JSON.stringify({ ...rec, commandDigest: '0'.repeat(64) }));
  report = JSON.parse((await inApp(['status', '--json'])).out);
  assert.equal(report.pidState, 'mismatch');
  assert.equal(report.scopeWarning, null, 'a mismatched PID');
  assert.ok(!(await inApp(['status'])).out.includes('注意：'), 'no line in the text');
  writeFileSync(pidFileOf(s.root), JSON.stringify(rec));
  assert.equal(JSON.parse((await inApp(['status', '--json'])).out).scopeWarning, expected, 'positive control: the record restored');

  assert.equal((await inApp(['stop'])).code, 0);
  await until(() => !existsSync(pidFileOf(s.root)), 'the record to go', 10000);
  assert.equal(JSON.parse((await inApp(['status', '--json'])).out).scopeWarning, null, 'no process');

  // Control: a start in our own scope prints no warning, in the same run as the one above that did.
  const clean = await inOwn(['start']);
  assert.equal(clean.code, 0, `${clean.out}${clean.err}`);
  assert.match(clean.out, /可洛进程已启动/);
  assert.ok(!clean.out.includes('注意：'), clean.out);
  assert.equal((await inOwn(['stop'])).code, 0);
});

test('one consumer: a Gateway an older build recorded (no runtime field) blocks start and every apply; clo stop ends it; then the bot starts, and blocks a second start', { timeout: 180000 }, async () => {
  const s = await stack('cross');
  assert.equal((await s.run(['apply'])).code, 0, 'control: with nothing recorded, apply goes through');
  const old = bystander();
  await until(() => alive(old.pid), 'the stand-in Gateway');
  const gwRec = recordOldGateway(s.root, old.pid);
  assert.equal(gwRec.runtime, undefined, 'the record is the old shape');

  const blocked = await s.run(['start']);
  assert.equal(blocked.code, 1);
  assert.match(blocked.err, /Gateway（openclaw 运行时，进程 \d+）还在运行/);
  assert.match(blocked.err, /只能有一个消费者/);
  assert.equal(existsSync(join(s.root, 'fake-bot.json')), false, 'no bot was spawned');
  assert.deepEqual(readJson(pidFileOf(s.root)), gwRec, 'the record is unchanged');
  assert.equal(alive(old.pid), true, 'the Gateway is left running');
  const st = (await s.run(['status'])).out;
  assert.match(st, /记录的进程是 openclaw/);
  // A running Gateway reads effective.json for each event, so no write may reach it.
  const effBefore = readFileSync(join(s.root, '.runtime', 'clo', 'effective.json'), 'utf8');
  const applyBlocked = await s.run(['apply']);
  assert.equal(applyBlocked.code, 1);
  assert.match(applyBlocked.err, /Gateway（openclaw 运行时，进程 \d+）还在运行/);
  assert.equal(readFileSync(join(s.root, '.runtime', 'clo', 'effective.json'), 'utf8'), effBefore, 'effective.json is untouched');
  const cfgBefore = readFileSync(join(s.root, 'config.json'), 'utf8');
  const groupBlocked = await s.run(['group', 'set', '测试群', '--interject', 'on']);
  assert.equal(groupBlocked.code, 1, 'every apply path is guarded, not only clo apply');
  assert.equal(readFileSync(join(s.root, 'config.json'), 'utf8'), cfgBefore, 'refused before config.json was written');

  // clo stop ends the recorded process, whatever wrote the record; then the bot starts.
  const stopped = await s.run(['stop']);
  assert.equal(stopped.code, 0, stopped.err);
  assert.match(stopped.out, /已停止 Gateway/);
  await until(() => !alive(old.pid), 'the stand-in Gateway to end');
  const own = await s.run(['start']);
  assert.equal(own.code, 0, `${own.out}${own.err}`);
  const botRec = readJson(pidFileOf(s.root));
  assert.equal(botRec.runtime, 'own');
  assert.doesNotMatch((await s.run(['status'])).out, /记录的进程是 openclaw/);

  const blocked2 = await s.run(['start']);
  assert.equal(blocked2.code, 1);
  assert.match(blocked2.err, /可洛进程 已在运行（进程 \d+）/);
  assert.equal(readJson(pidFileOf(s.root)).pid, botRec.pid);
  assert.equal(alive(botRec.pid), true);
  // Under the bot's own record an apply goes through: the guard is for the old Gateway only.
  assert.equal((await s.run(['apply'])).code, 0);
  assert.equal((await s.run(['stop'])).code, 0);
});

test('an own start is refused while another clo start holds the shared lock', { timeout: 60000 }, async () => {
  const s = await stack('lock');
  const ctx = makeContext({ env: testEnv(s.root), stdout: { write() {} }, stderr: { write() {} } });
  const self = processInfo(process.pid);
  mkdirSync(dirname(startLockFile(ctx.paths)), { recursive: true });
  writeFileSync(startLockFile(ctx.paths), JSON.stringify({ pid: process.pid, startTime: self.startTime, token: 'x' }));
  const res = await s.run(['start']);
  assert.equal(res.code, 1);
  assert.match(res.err, /另一个 clo start 正在运行/);
  assert.equal(existsSync(join(s.root, 'fake-bot.json')), false);
  // Positive control: the same start goes through once the lock is gone.
  rmSync(startLockFile(ctx.paths));
  assert.equal((await s.run(['start'])).code, 0);
  assert.equal((await s.run(['stop'])).code, 0);
});

test('an own start refuses while something listens on the Gateway port, and leaves it alone', { timeout: 60000 }, async () => {
  const s = await stack('port');
  const holder = createServer();
  await new Promise((res) => { holder.listen(configOf(s.root).gatewayPort, '127.0.0.1', res); });
  cleanups.push(() => holder.close());
  const res = await s.run(['start']);
  assert.equal(res.code, 1);
  assert.match(res.err, /可能是没有记录的 OpenClaw Gateway/);
  assert.equal(holder.listening, true);
  assert.equal(existsSync(pidFileOf(s.root)), false);
  assert.equal(existsSync(join(s.root, 'fake-bot.json')), false);
  await new Promise((r) => { holder.close(r); });
  assert.equal((await s.run(['start'])).code, 0, 'positive control: with the port free it starts');
  assert.equal((await s.run(['stop'])).code, 0);
});

test('an own start with no bot entry is refused by doctor, and nothing is spawned', { timeout: 60000 }, async () => {
  const s = await stack('noentry');
  const res = await s.run(['start'], { env: { ...s.env, CLO_TEST_BOT_ENTRY: join(s.root, 'missing', 'main.mjs') } });
  assert.equal(res.code, 1);
  assert.match(res.out, /bot_entry/);
  assert.match(res.err, /doctor 没有通过/);
  assert.equal(existsSync(pidFileOf(s.root)), false);
});

test('a bot that dies at once is reported under its own name, and leaves no PID file', { timeout: 60000 }, async () => {
  const s = await stack('dies');
  writeFileSync(join(s.root, 'bot', 'main.mjs'), "console.error('boom'); process.exit(7);");
  const res = await s.run(['start']);
  assert.equal(res.code, 1);
  assert.match(res.err, /可洛进程 启动后立刻退出，退出码 7/);
  assert.equal(existsSync(pidFileOf(s.root)), false);
});

// Item A on the clo start path: a stale effective.json (runtime openclaw, or none) cannot reach the bot through clo start,
// because start applies config.json first. The control is the same file left alone by a bot that reads it as written.
test('a stale effective.json (runtime openclaw or none) is rewritten by clo start before the bot starts', { timeout: 120000 }, async () => {
  for (const stale of ['openclaw', undefined]) {
    const s = await stack(`stale-${stale ?? 'none'}`);
    assert.equal((await s.run(['apply'])).code, 0);
    const eff = join(s.root, '.runtime', 'clo', 'effective.json');
    const { runtime: _r, ...rest } = readJson(eff);
    writeFileSync(eff, JSON.stringify(stale ? { ...rest, runtime: stale } : rest, null, 2));
    assert.equal(readJson(eff).runtime, stale, 'control: the file on disk is stale before start');
    const started = await s.run(['start']);
    assert.equal(started.code, 0, `${started.out}${started.err}`);
    const info = await fakeBot(s.root);
    assert.equal(info.env.CLO_EFFECTIVE_PATH.toLowerCase(), eff.toLowerCase());
    assert.equal(readJson(eff).runtime, 'own', `${stale ?? 'none'}: start rewrote effective.json before the bot read it`);
    assert.equal((await s.run(['stop'])).code, 0);
  }
});

// The early-exit note: a bot that exits 3 (refused) on an effective.json that is stale gets the same message the bot prints;
// an exit 3 on a current file, and another exit code on a stale one, do not.
test('a bot that exits at once with code 3 on a stale effective.json is reported with the stale-file message; controls do not get it', { timeout: 120000 }, async () => {
  const { EFFECTIVE_RUNTIME_STALE_MESSAGE } = await import('../../src/clo-plugin/lib/core/config.js');
  // Stands in for a bot whose effective.json went stale after start applied it, then refused (exit 3).
  const staleThenExit = (code, staleIt) => `
import { readFileSync, writeFileSync } from 'node:fs';
const p = process.env.CLO_EFFECTIVE_PATH;
if (${staleIt}) writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p, 'utf8')), runtime: 'openclaw' }));
process.exit(${code});`;
  const cases = [
    { code: 3, staleIt: true, note: true },
    { code: 3, staleIt: false, note: false },
    { code: 7, staleIt: true, note: false },
  ];
  for (const c of cases) {
    const s = await stack(`exit-${c.code}-${c.staleIt}`);
    writeFileSync(join(s.root, 'bot', 'main.mjs'), staleThenExit(c.code, c.staleIt));
    const res = await s.run(['start']);
    assert.equal(res.code, 1);
    assert.match(res.err, new RegExp(`可洛进程 启动后立刻退出，退出码 ${c.code}`));
    assert.equal(res.err.includes(EFFECTIVE_RUNTIME_STALE_MESSAGE), c.note, JSON.stringify(c));
    assert.equal(existsSync(pidFileOf(s.root)), false);
  }
});

test('one consumer: an untracked bot (fresh lease, live PID, no record) blocks a start; clo stop asks it to stop; once its lease is gone the bot starts (control)', { timeout: 120000 }, async () => {
  const s = await stack('untracked');
  const orphan = bystander();
  await until(() => alive(orphan.pid), 'the stand-in bot');
  mkdirSync(dirname(dbOf(s.root)), { recursive: true });
  withDb(s.root, (store) => store.setControl(CONSUMER_LEASE_KEY, `${orphan.pid}:orphan-run`, 'bot'));

  const blocked = await s.run(['start']);
  assert.equal(blocked.code, 1);
  assert.match(blocked.err, new RegExp(`可洛进程（进程 ${orphan.pid}）还连着这个 AppID，PID 文件里没有它`));
  assert.match(blocked.err, /只能有一个消费者/);
  assert.equal(existsSync(join(s.root, 'fake-bot.json')), false, 'no bot was spawned');
  assert.equal(existsSync(pidFileOf(s.root)), false);

  const stopped = await s.run(['stop']);
  assert.equal(stopped.code, 0, stopped.err);
  assert.match(stopped.out, /已请它自己停下，没有结束任何进程/);
  withDb(s.root, (store) => assert.equal(store.getControl(STOP_REQUEST_KEY), String(orphan.pid), 'the request names the lease holder'));
  assert.equal(alive(orphan.pid), true, 'no process was signalled');

  // The bot's own stop drops its lease. Then the same start goes through.
  withDb(s.root, (store) => store.delControl(CONSUMER_LEASE_KEY));
  const up = await s.run(['start']);
  assert.equal(up.code, 0, `${up.out}${up.err}`);
  await fakeBot(s.root);
  const plain = await s.run(['stop']);
  assert.equal(plain.code, 0, plain.err);
  assert.match(plain.out, /已停止 可洛进程/);
});

test('clo stop drops the consumer lease of the bot it stopped, and leaves a lease naming another live process alone (control)', { timeout: 120000 }, async () => {
  const s = await stack('lease-release');
  const other = bystander();
  await until(() => alive(other.pid), 'bystander');

  // Control first: the lease names a different live process, so this stop must not touch it.
  assert.equal((await s.run(['start'])).code, 0);
  const first = await fakeBot(s.root);
  withDb(s.root, (store) => {
    store.setControl(CONSUMER_LEASE_KEY, `${other.pid}:other-run`, 'bot');
    store.setControl('heartbeat_at', String(Date.now()), 'heartbeat');
  });
  const one = await s.run(['stop']);
  assert.equal(one.code, 0, one.err);
  await until(() => !alive(first.pid), 'the first bot to go', 10000);
  withDb(s.root, (store) => {
    assert.equal(store.getControl('heartbeat_at'), null, 'the stop did note the bot down');
    assert.equal(store.getControl(CONSUMER_LEASE_KEY), `${other.pid}:other-run`, 'another process\'s lease is left alone');
    store.delControl(CONSUMER_LEASE_KEY);
  });
  assert.equal(alive(other.pid), true, 'the other process is untouched');

  // The bot it stops is killed hard and cannot drop its own lease: clo stop does.
  rmSync(join(s.root, 'fake-bot.json'), { force: true });
  assert.equal((await s.run(['start'])).code, 0);
  const second = await fakeBot(s.root);
  withDb(s.root, (store) => store.setControl(CONSUMER_LEASE_KEY, `${second.pid}:gen-1`, 'bot'));
  const two = await s.run(['stop']);
  assert.equal(two.code, 0, two.err);
  assert.equal(alive(second.pid), false);
  withDb(s.root, (store) => assert.equal(store.getControl(CONSUMER_LEASE_KEY), null, 'the stopped bot\'s lease is gone'));
  assert.equal(alive(other.pid), true);
});

// --- The provider kind: exactly one model Key reaches the bot, the active kind's, and the Gateway never gets another. ---

const ANTHROPIC_PARENT = { ANTHROPIC_API_KEY: 'PARENT-KEY-MUST-NOT-PASS', CLO_ANTHROPIC_API_KEY: 'PARENT-KEY-MUST-NOT-PASS', CLO_TEST_ANTHROPIC_API_KEY: 'PARENT-KEY-MUST-NOT-PASS', CLO_PROVIDER_API_KEY: 'PARENT-KEY-MUST-NOT-PASS' };

test('ownEnv by kind: anthropic gets CLO_PROVIDER_API_KEY and no OpenRouter Key; openrouter the reverse; an unknown kind gets none', () => {
  const r = makeRoot('ownenv-kind', null);
  roots.push(r);
  const ctx = makeContext({ env: testEnv(r.root), stdout: { write() {} }, stderr: { write() {} } });
  const parent = { ...ctx.env, ...ANTHROPIC_PARENT, OPENROUTER_API_KEY: 'PARENT' };
  const secrets = { CLO_CHAT_API_KEY: FAKE_KEY, CLO_ANTHROPIC_API_KEY: FAKE_ANTHROPIC_KEY, CLO_QQ_APP_ID: 'APP', CLO_QQ_APP_SECRET: 'SECRET' };
  const an = ownEnv(ctx.paths, parent, { secrets, kind: 'anthropic' });
  assert.equal(an.CLO_PROVIDER_API_KEY, FAKE_ANTHROPIC_KEY);
  assert.deepEqual(modelKeyNames(an), ['CLO_PROVIDER_API_KEY'], 'exactly one model Key');
  for (const k of ['OPENROUTER_API_KEY', 'CLO_CHAT_API_KEY', 'CLO_ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY', 'CLO_TEST_ANTHROPIC_API_KEY']) assert.equal(an[k], undefined, k);
  const or = ownEnv(ctx.paths, parent, { secrets, kind: 'openrouter' });
  assert.equal(or.OPENROUTER_API_KEY, FAKE_KEY, 'positive control: the OpenRouter Key arrives on its kind');
  assert.deepEqual(modelKeyNames(or), ['OPENROUTER_API_KEY']);
  assert.deepEqual(ownEnv(ctx.paths, parent, { secrets }), or, 'the default kind is openrouter, as before');
  assert.deepEqual(modelKeyNames(ownEnv(ctx.paths, parent, { secrets, kind: 'nobody' })), [], 'an unknown kind gets no Key');
  assert.deepEqual(modelKeyNames(ownEnv(ctx.paths, parent, { secrets: { CLO_CHAT_API_KEY: FAKE_KEY }, kind: 'anthropic' })), [], 'nothing stands in for a missing Anthropic Key');
  assert.deepEqual(ensureOwnEnvClean({ CLO_PROVIDER_API_KEY: 'x', OPENROUTER_API_KEY: 'x' }), [], 'the child names are allowed');
  assert.deepEqual(ensureOwnEnvClean(ANTHROPIC_PARENT).sort(), ['ANTHROPIC_API_KEY', 'CLO_ANTHROPIC_API_KEY', 'CLO_TEST_ANTHROPIC_API_KEY'], 'no child may hold the .env names or the SDK name');
});

async function anthropicStack(label) {
  const s = await stack(label);
  appendFileSync(join(s.root, '.env'), `CLO_ANTHROPIC_API_KEY=${FAKE_ANTHROPIC_KEY}\n`);
  writePriceBook(s.root);
  writeFileSync(join(s.root, 'config.json'), JSON.stringify(withProviders(configOf(s.root), { active: 'openrouter', anthropicBaseUrl: 'http://127.0.0.1:9' }), null, 2));
  assert.equal((await s.run(['model', 'lock', '--provider', 'anthropic', '--confirm-price'])).code, 0);
  const used = await s.run(['provider', 'use', 'anthropic', '--confirm', '--qq-platform-notified']);
  assert.equal(used.code, 0, `${used.out}${used.err}`);
  return { ...s, env: { ...s.env, ...ANTHROPIC_PARENT } };
}

test('start on anthropic: the bot gets the Anthropic Key as CLO_PROVIDER_API_KEY only, from .env and not the parent', { timeout: 120000 }, async () => {
  const s = await anthropicStack('start-anthropic');
  const started = await clo(s.root, ['start'], { env: s.env });
  assert.equal(started.code, 0, `${started.out}${started.err}`);
  for (const raw of [FAKE_KEY, FAKE_SECRET, FAKE_ANTHROPIC_KEY]) assert.ok(!`${started.out}${started.err}`.includes(raw), 'printed a Key');
  const info = await fakeBot(s.root);
  assert.equal(info.env.CLO_PROVIDER_API_KEY, FAKE_ANTHROPIC_KEY, 'from the temp .env');
  assert.deepEqual(modelKeyNames(info.env), ['CLO_PROVIDER_API_KEY'], 'exactly one model Key');
  for (const k of ['OPENROUTER_API_KEY', 'CLO_CHAT_API_KEY', 'CLO_ANTHROPIC_API_KEY', 'ANTHROPIC_API_KEY', 'CLO_TEST_ANTHROPIC_API_KEY']) assert.equal(info.env[k], undefined, k);
  assert.equal(info.env.CLO_QQ_APP_SECRET, FAKE_SECRET, 'positive control: the rest of .env still arrives');
  assert.ok(!processInfo(info.pid).commandLine.includes(FAKE_ANTHROPIC_KEY), 'a Key on the command line');
  assert.equal(effectiveOf(s.root).apiProvider.kind, 'anthropic');
  assert.equal((await clo(s.root, ['stop'], { env: s.env })).code, 0);
});

test('start in live re-checks the hard cap against the Key in .env: an unbound or changed Key is refused, the bound one passes the start check (control)', { timeout: 60000 }, async () => {
  const s = await anthropicStack('start-hardcap');
  const run = (argv) => clo(s.root, argv, { env: s.env });
  const toLive = () => writeFileSync(join(s.root, 'config.json'), JSON.stringify({ ...configOf(s.root), mode: 'live' }, null, 2));
  const toDry = () => writeFileSync(join(s.root, 'config.json'), JSON.stringify({ ...configOf(s.root), mode: 'dry-run' }, null, 2));

  toLive();
  const unbound = await run(['start']);
  assert.equal(unbound.code, 1);
  assert.match(unbound.err, /硬上限声明不完整，或绑定的不是 \.env 里现在这个 CLO_ANTHROPIC_API_KEY/);
  assert.equal(existsSync(pidFileOf(s.root)), false, 'nothing was spawned');

  toDry();
  assert.equal((await run(['ack', 'hard-cap', 'anthropic', '--kind', 'workspace_monthly', '--usd', '20', '--prepaid-no-reload'])).code, 0);
  toLive();
  const bound = await run(['start']);
  assert.equal(bound.code, 1);
  assert.match(bound.err, /config\.json 写着 live，但当前不是 live/, 'control: past the start check, refused where a hand edit always was');
  assert.doesNotMatch(bound.err, /项目规则还没有记录/, 'the rules are recorded');
  assert.doesNotMatch(bound.err, /硬上限/);

  // A weaker ack bound to the right Key is refused as hard_cap too.
  const cfg = configOf(s.root);
  writeFileSync(join(s.root, 'config.json'), JSON.stringify({ ...cfg, acks: { ...cfg.acks, hardCap: { anthropic: { ...cfg.acks.hardCap.anthropic, prepaidNoReload: false } } } }, null, 2));
  assert.match((await run(['start'])).err, /硬上限声明不完整/);
  writeFileSync(join(s.root, 'config.json'), JSON.stringify(cfg, null, 2));

  const envFile = join(s.root, '.env');
  writeFileSync(envFile, readFileSync(envFile, 'utf8').replace(FAKE_ANTHROPIC_KEY, 'sk-ant-FAKE-OTHER-KEY-FOR-LOCAL-MOCK-ONLY'));
  const changed = await run(['start']);
  assert.equal(changed.code, 1);
  assert.match(changed.err, /绑定的不是 \.env 里现在这个/);
  for (const r of [unbound, bound, changed]) assert.doesNotMatch(`${r.out}${r.err}`, /sk-(ant|or-v1)-/);
  assert.equal(existsSync(join(s.root, 'fake-bot.json')), false, 'no bot started in live on any of these');

  // OpenRouter in live: the start check passes, and the hand-edited live is refused by apply as before.
  toDry();
  writeFileSync(envFile, readFileSync(envFile, 'utf8').replace('sk-ant-FAKE-OTHER-KEY-FOR-LOCAL-MOCK-ONLY', FAKE_ANTHROPIC_KEY));
  assert.equal((await run(['provider', 'use', 'openrouter', '--confirm', '--qq-platform-notified'])).code, 0);
  toLive();
  const orLive = await run(['start']);
  assert.equal(orLive.code, 1);
  assert.match(orLive.err, /config\.json 写着 live，但当前不是 live/, 'past the start check, refused where a hand edit always was');
});
