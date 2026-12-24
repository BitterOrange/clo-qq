// Doctor: each check must fail on its own bad state, with the clean state as the control in the same run.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { makeContext } from '../../src/cli/common.mjs';
import { CONFIG_LEVEL, formatDoctor, FULL_LEVEL, insideDir, runDoctor } from '../../src/cli/doctor.mjs';
import { ensureOwnEnvClean, ownEnv, ownEnvForCheck } from '../../src/cli/lifecycle.mjs';
import { FAKE_ANTHROPIC_KEY } from '../harness/fake-keys.mjs';
import { IS_WINDOWS } from '../harness/platform.mjs';
import { APP_ID, baseConfig, clo, enabledConfig, fakeProvider, FAKE_KEY, FAKE_SECRET, GROUP_ID, makeRoot, NET_GUARD, OWNER_ID, ROOT, testEnv, withDb, withProviders, writePriceBook } from './_cli-helper.mjs';

const roots = [];
async function prepared(label, cfg = enabledConfig()) {
  const r = makeRoot(label, cfg);
  roots.push(r);
  const res = await clo(r.root, ['model', 'refresh'], { fetch: fakeProvider().fetch });
  assert.equal(res.code, 0, res.err);
  return r.root;
}
after(() => roots.forEach((r) => r.cleanup()));
const ctxOf = (root, env = {}) => makeContext({ env: testEnv(root, { CLO_TEST_NODE_IMPORT: NET_GUARD, ...env }), fetch: () => { throw new Error('no network'); }, stdout: { write() {} }, stderr: { write() {} } });
const doctor = (root, opts = {}, env = {}) => runDoctor(ctxOf(root, env), { level: CONFIG_LEVEL, ...opts });
const failedIds = (report) => report.failed;
test('a freshly applied install passes every config check (the control for this file)', async () => {
  const root = await prepared('clean');
  const report = doctor(root);
  assert.deepEqual(report.failed, [], formatDoctor(report));
  assert.equal(report.ok, true);
});

test('insideDir: strictly inside, by resolved path; without case only where asked (Windows)', () => {
  const dir = join(tmpdir(), 'clo proj', '.runtime');
  assert.equal(insideDir(dir, join(dir, 'logs', 'host', 'a.log')), true, 'positive control');
  assert.equal(insideDir(dir, join(dir, 'logs', '..', 'a.log')), true, 'resolved, still inside');
  assert.equal(insideDir(dir, dir), false, 'the folder itself is not inside it');
  assert.equal(insideDir(dir, join(dir, '..', 'a.log')), false);
  assert.equal(insideDir(dir, `${dir}-x${join('/', 'a.log')}`), false, 'a sibling with the same prefix');
  assert.equal(insideDir(dir, join('logs', 'a.log')), false, 'relative');
  assert.equal(insideDir(dir, undefined), false);
  assert.equal(insideDir(dir, 42), false);
  const upper = join(dir.toUpperCase(), 'logs', 'a.log');
  assert.equal(insideDir(dir, upper, { caseless: true }), true, 'Windows: case does not matter');
  // Off Windows, case matters unless asked otherwise. On Windows, Node's path.relative itself compares without case,
  // so caseless: false cannot make it matter there, and the default there is caseless anyway.
  assert.equal(insideDir(dir, upper, { caseless: false }), IS_WINDOWS, IS_WINDOWS ? 'Windows: path.relative ignores case itself' : 'elsewhere it does');
});

test('doctor catches a mismatch in effective mode, versions, the DB and the lists', async () => {
  const root = await prepared('misc');

  const effective = join(root, '.runtime', 'clo', 'effective.json');
  const e = JSON.parse(readFileSync(effective, 'utf8'));
  writeFileSync(effective, JSON.stringify({ ...e, mode: 'live' }));
  assert.ok(failedIds(doctor(root)).includes('effective_mode'));
  await clo(root, ['apply']);

  const lockFile = join(root, 'versions.lock.json');
  const lock = JSON.parse(readFileSync(lockFile, 'utf8'));
  const good = JSON.stringify(lock);
  lock.npm['@tencent-connect/qqbot-nodejs'].version = '0.0.1';
  writeFileSync(lockFile, JSON.stringify(lock));
  assert.ok(failedIds(doctor(root)).includes('lock_versions'), 'package version');
  const lock2 = JSON.parse(good);
  lock2.node.version = '20.0.0';
  writeFileSync(lockFile, JSON.stringify(lock2));
  assert.ok(failedIds(doctor(root)).includes('lock_versions'), 'node version');
  const lock3 = JSON.parse(good);
  lock3.npm['@tencent-connect/qqbot-nodejs'].integrity = 'sha512-wrong';
  writeFileSync(lockFile, JSON.stringify(lock3));
  assert.ok(failedIds(doctor(root)).includes('lock_versions'), 'integrity');
  writeFileSync(lockFile, good);

  const { DatabaseSync } = await import('node:sqlite');
  mkdirSync(join(root, '.runtime', 'clo'), { recursive: true });
  const db = new DatabaseSync(join(root, '.runtime', 'clo', 'clo.db'));
  db.exec('PRAGMA user_version=99');
  db.close();
  assert.ok(failedIds(doctor(root)).includes('db_version'));
});

test('a config with DM on, or a search provider this build does not know, fails config_valid', async () => {
  const root = await prepared('dmsearch');
  const file = join(root, 'config.json');
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  const bad = structuredClone(cfg);
  bad.qq.allowedDmUserIds = ['SOMEONE'];
  writeFileSync(file, JSON.stringify(bad));
  const r1 = doctor(root);
  assert.ok(failedIds(r1).includes('config_valid'), formatDoctor(r1));
  assert.ok(failedIds(r1).includes('dm_closed'), formatDoctor(r1));
  const bad2 = structuredClone(cfg);
  bad2.searchProvider = 'perplexity';
  writeFileSync(file, JSON.stringify(bad2));
  const r2 = doctor(root);
  assert.ok(failedIds(r2).includes('config_valid'), formatDoctor(r2));
  assert.ok(!failedIds(r2).includes('dm_closed'), 'control: each bad config fails for its own reason');
});

test('a live config with no D3 fails doctor', async () => {
  const root = await prepared('liveD3');
  const file = join(root, 'config.json');
  const cfg = JSON.parse(readFileSync(file, 'utf8'));
  cfg.mode = 'live';
  writeFileSync(file, JSON.stringify(cfg));
  assert.ok(failedIds(doctor(root)).includes('live_gate'));
});

test('forbidden packages and extension folders are found', async () => {
  const root = await prepared('forbidden');
  const fakeRoots = makeRoot('forbidden-tree', null);
  roots.push(fakeRoots);
  const tree = join(fakeRoots.root, 'tree');
  const plant = join(tree, 'node_modules', '@tencent-connect', 'openclaw-qqbot');
  mkdirSync(plant, { recursive: true });
  assert.ok(failedIds(doctor(root, { packageRoots: [tree] })).includes('forbidden_plugins'), 'official plugin in node_modules');
  assert.ok(!failedIds(doctor(root)).includes('forbidden_plugins'), 'the real trees are clean (control)');
  mkdirSync(join(root, '.runtime', 'state', 'extensions', 'agent-wechat'), { recursive: true });
  assert.ok(failedIds(doctor(root)).includes('forbidden_plugins'), 'extension folder');
});

test('proxy variables in the shell only warn, because the bot env is an allowlist', async () => {
  const root = await prepared('proxyenv');
  const report = doctor(root, {}, { HTTP_PROXY: 'http://127.0.0.1:1', PERPLEXITY_API_KEY: 'x', OPENROUTER_API_KEY: 'PARENT', CLO_CHAT_API_KEY: 'PARENT', CLO_SEARCH_API_KEY: 'PARENT' });
  assert.deepEqual(report.failed, [], formatDoctor(report));
  const warning = report.checks.find((c) => c.id === 'parent_proxy');
  assert.equal(warning.ok, false);
  assert.equal(warning.severity, 'warn');
  assert.ok(!formatDoctor(report).includes('http://127.0.0.1:1'), 'the value is not printed');

  const ctx = ctxOf(root, { HTTP_PROXY: 'http://127.0.0.1:1', https_proxy: 'x', PERPLEXITY_API_KEY: 'x', OPENCLAW_LOG_LEVEL: 'debug', OPENROUTER_API_KEY: 'PARENT', CLO_CHAT_API_KEY: 'PARENT', CLO_SEARCH_API_KEY: 'PARENT' });
  const child = ownEnv(ctx.paths, ctx.env, { secrets: { CLO_CHAT_API_KEY: 'FROM-FILE' } });
  assert.deepEqual(ensureOwnEnvClean(child), []);
  assert.equal(child.OPENROUTER_API_KEY, 'FROM-FILE', 'control: the Key from .env reaches the bot under its child name');
  for (const k of ['CLO_CHAT_API_KEY', 'CLO_SEARCH_API_KEY', 'HTTP_PROXY', 'https_proxy', 'PERPLEXITY_API_KEY', 'OPENCLAW_LOG_LEVEL']) assert.equal(child[k], undefined, k);
  assert.ok(!Object.values(child).includes('PARENT'), 'nothing from the parent');
  assert.deepEqual(ensureOwnEnvClean({ HTTP_PROXY: 'x', https_proxy: 'x', PERPLEXITY_API_KEY: 'x', OPENCLAW_LOG_LEVEL: 'x', PATH: 'x' }).sort(), ['HTTP_PROXY', 'OPENCLAW_LOG_LEVEL', 'PERPLEXITY_API_KEY', 'https_proxy'], 'the detector works (control)');
  assert.deepEqual(ensureOwnEnvClean({ CLO_CHAT_API_KEY: 'x', CLO_SEARCH_API_KEY: 'x', CLO_SEARCH_OPENROUTER_KEY: 'x', CLO_TEST_API_KEY: 'x', OPENROUTER_API_KEY: 'x' }).sort(), ['CLO_CHAT_API_KEY', 'CLO_SEARCH_API_KEY', 'CLO_SEARCH_OPENROUTER_KEY', 'CLO_TEST_API_KEY'], 'the file names are forbidden, the child name is not');
  const checked = ownEnvForCheck(ctx.paths, ctx.env);
  assert.ok(Object.hasOwn(checked, 'OPENROUTER_API_KEY'), 'the check sees the Key under the name start would give it');
  assert.deepEqual(ensureOwnEnvClean(checked), [], 'and that name is clean');
  assert.ok(!Object.values(checked).includes('PARENT'), 'nothing from the parent');
});

test('the full level checks .env by key name and prints no value', async () => {
  const root = await prepared('envfile');
  const ctx = ctxOf(root);
  const report = runDoctor(ctx, { level: FULL_LEVEL });
  assert.ok(report.checks.some((c) => c.id === 'env_file' && c.ok));
  const text = formatDoctor(report);
  for (const raw of [FAKE_KEY, FAKE_SECRET, APP_ID, GROUP_ID, OWNER_ID]) assert.ok(!text.includes(raw), 'leak');
  writeFileSync(join(root, '.env'), `CLO_QQ_APP_ID=${APP_ID}\n`);
  const missing = runDoctor(ctx, { level: FULL_LEVEL });
  assert.ok(failedIds(missing).includes('env_file'));
  assert.match(formatDoctor(missing), /CLO_QQ_APP_SECRET/);
});

test('live: a .env with only the old key name fails doctor, names the new one and prints no value', async () => {
  const root = await prepared('oldkey');
  const old = 'sk-or-v1-OLD-NAME-VALUE-MUST-NOT-BE-USED';
  const cfgFile = join(root, 'config.json');
  const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'));
  writeFileSync(cfgFile, JSON.stringify({ ...cfg, mode: 'live' }));
  writeFileSync(join(root, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nOPENROUTER_API_KEY=${old}\n`);
  const ctx = ctxOf(root, { OPENROUTER_API_KEY: old, CLO_CHAT_API_KEY: old });
  const live = runDoctor(ctx, { level: FULL_LEVEL });
  assert.ok(failedIds(live).includes('env_file'), 'a key in the shell does not count');
  const text = formatDoctor(live);
  assert.match(text, /env_file：.*缺少：CLO_CHAT_API_KEY/);
  assert.match(text, /OPENROUTER_API_KEY 已不再读取，请把这一行改名为 CLO_CHAT_API_KEY/);
  assert.ok(!text.includes(old), 'printed the value');

  // Dry-run needs no key, so the old line is only a warning there.
  writeFileSync(cfgFile, JSON.stringify(cfg));
  const dry = runDoctor(ctx, { level: FULL_LEVEL });
  assert.ok(!failedIds(dry).includes('env_file'), formatDoctor(dry));
  const warned = dry.checks.find((c) => c.id === 'env_old_names');
  assert.equal(warned.ok, false);
  assert.equal(warned.severity, 'warn');
  assert.match(warned.detail, /CLO_CHAT_API_KEY/);
  assert.ok(!formatDoctor(dry).includes(old));

  writeFileSync(join(root, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nCLO_CHAT_API_KEY=${FAKE_KEY}\n`);
  assert.equal(runDoctor(ctx, { level: FULL_LEVEL }).checks.find((c) => c.id === 'env_old_names').ok, true, 'positive control');
});

test('both names in .env: doctor says delete the old line, and reports a duplicate if it was renamed anyway', async () => {
  const root = await prepared('bothkeys');
  const old = 'sk-or-v1-OLD-NAME-VALUE-MUST-NOT-BE-USED';
  const ctx = ctxOf(root);
  const check = (id) => runDoctor(ctx, { level: FULL_LEVEL }).checks.find((c) => c.id === id);
  const base = `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\n`;

  writeFileSync(join(root, '.env'), `${base}CLO_CHAT_API_KEY=${FAKE_KEY}\nOPENROUTER_API_KEY=${old}\n`);
  const warned = check('env_old_names');
  assert.equal(warned.ok, false);
  assert.equal(warned.severity, 'warn');
  assert.match(warned.detail, /可以删掉这一行/);
  assert.doesNotMatch(warned.detail, /请把这一行改名/);
  assert.equal(check('env_duplicates').ok, true, 'no name is on two lines yet');

  writeFileSync(join(root, '.env'), `${base}CLO_CHAT_API_KEY=${FAKE_KEY}\nCLO_CHAT_API_KEY=${old}\n`);
  assert.equal(check('env_old_names').ok, true);
  const dup = check('env_duplicates');
  assert.equal(dup.ok, false);
  assert.equal(dup.severity, 'warn');
  assert.match(dup.detail, /CLO_CHAT_API_KEY 写了不止一行/);
  const text = formatDoctor(runDoctor(ctx, { level: FULL_LEVEL }));
  assert.ok(!text.includes(old) && !text.includes(FAKE_KEY), 'printed a value');

  writeFileSync(join(root, '.env'), `${base}CLO_CHAT_API_KEY=${FAKE_KEY}\n`);
  assert.equal(check('env_duplicates').ok, true, 'positive control');
});

test('doctor is read only: it creates no database, and writes nothing', async () => {
  const r = makeRoot('readonly', baseConfig());
  roots.push(r);
  await clo(r.root, ['apply']);
  const db = join(r.root, '.runtime', 'clo', 'clo.db');
  assert.equal(existsSync(db), false);
  const report = doctor(r.root);
  assert.equal(existsSync(db), false);
  assert.ok(report.checks.some((c) => c.id === 'db_version' && c.ok));
});

test('moved_out: either copy of the moved-out lock fails doctor, with the bundle id; none passes (control); doctor creates no database for it', async () => {
  const root = await prepared('moved');
  const clean = doctor(root);
  assert.equal(clean.checks.find((c) => c.id === 'moved_out').ok, true, 'control: no lock');
  assert.equal(existsSync(join(root, '.runtime', 'clo', 'clo.db')), false);
  const lock = JSON.stringify({ format: 1, kind: 'clo-moved-out', bundleId: '0123456789abcdef', exportedAt: '2026-12-01T00:00:00.000Z' });
  writeFileSync(join(root, 'clo-moved-out.json'), lock);
  const byFile = doctor(root);
  assert.ok(failedIds(byFile).includes('moved_out'));
  assert.match(byFile.checks.find((c) => c.id === 'moved_out').detail, /0123456789abcdef/);
  assert.equal(existsSync(join(root, '.runtime', 'clo', 'clo.db')), false, 'still no database');
  rmSync(join(root, 'clo-moved-out.json'));
  withDb(root, (store) => store.setControl('moved_out', lock, 'test'));
  assert.ok(failedIds(doctor(root)).includes('moved_out'), 'the db row alone');
});

test('the console doctor command exits non-zero on failure', async () => {
  const root = await prepared('exit');
  const pass = await clo(root, ['doctor', '--config-only']);
  assert.equal(pass.code, 0, pass.out);
  writeFileSync(join(root, '.runtime', 'clo', 'system-prompt.md'), 'no markers here');
  const fail = await clo(root, ['doctor', '--config-only']);
  assert.equal(fail.code, 1);
  assert.match(fail.out, /system_prompt/);
});

test('the project files doctor reads are there', () => {
  for (const p of ['CLAUDE.md', 'tests/fixtures/claude-md-7x.sha256', 'persona/CONTENT-POLICY.md', '.gitignore']) assert.ok(existsSync(join(ROOT, p)), p);
});

// --- The bot's own checks. ---

// Check names of the removed OpenClaw host. None of them runs any more.
const HOST_ONLY = ['openclaw_json', 'conversation_access', 'skip_bootstrap', 'context_injection', 'bootstrap_limits', 'node_turn', 'tools_policy', 'silent_reply', 'dm_scope', 'no_fallback_model', 'host_log_level', 'host_log_file', 'policy_section', 'persona_hashes', 'render_fresh', 'gateway_env', 'proxy_config', 'hook_registered', 'search_off', 'server_runtime'];
const OWN_ONLY = ['system_prompt', 'bot_env', 'bot_entry', 'bot_no_listen'];

async function preparedOwn(label) {
  const root = await prepared(label, { ...enabledConfig(), runtime: 'own' });
  const entry = join(root, 'bot', 'main.mjs');
  mkdirSync(join(root, 'bot'), { recursive: true });
  writeFileSync(entry, '// stand-in entry\n');
  return { root, env: { CLO_TEST_BOT_ENTRY: entry }, entry };
}
const ids = (report) => report.checks.map((c) => c.id);

test('own: a fresh install passes with no host file written, runs none of the host checks and all of its own', async () => {
  const { root, env } = await preparedOwn('own-clean');
  for (const leftover of [join('state', 'openclaw.json'), 'workspace', 'state']) assert.equal(existsSync(join(root, '.runtime', leftover)), false, `apply wrote no ${leftover}`);
  assert.ok(existsSync(join(root, '.runtime', 'clo', 'system-prompt.md')), 'control: apply did write the bot\'s files');
  const report = doctor(root, {}, env);
  assert.deepEqual(report.failed, [], formatDoctor(report));
  assert.equal(report.runtime, 'own');
  for (const id of HOST_ONLY) assert.ok(!ids(report).includes(id), id);
  for (const id of [...OWN_ONLY, 'effective_runtime', 'lock_versions', 'private_node', 'claude_md_baseline', 'forbidden_plugins', 'dm_closed', 'search_config', 'db_version', 'live_gate']) assert.ok(ids(report).includes(id), id);

  // A config with no runtime field is the same install: own.
  const cfgFile = join(root, 'config.json');
  const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'));
  const { runtime: _named, ...unnamed } = cfg;
  writeFileSync(cfgFile, JSON.stringify(unnamed));
  const implicit = doctor(root, {}, env);
  assert.deepEqual(implicit.failed, [], formatDoctor(implicit));
  assert.equal(implicit.runtime, 'own');
  // A config that names the removed runtime is not a valid config.
  writeFileSync(cfgFile, JSON.stringify({ ...cfg, runtime: 'openclaw' }));
  const host = doctor(root, {}, env);
  assert.ok(failedIds(host).includes('config_valid'), formatDoctor(host));
  for (const id of HOST_ONLY) assert.ok(!ids(host).includes(id), id);
});

test('config_old_keys: one reminder line naming gatewayPort, privacy.replaceSystemPrompt and claudeModel.cacheRetention when present; never a failure', async () => {
  const { root, env } = await preparedOwn('old-keys');
  const clean = doctor(root, {}, env);
  assert.equal(checkOf(clean, 'config_old_keys').ok, true, 'control: the template carries neither');
  const cfgFile = join(root, 'config.json');
  const cfg = JSON.parse(readFileSync(cfgFile, 'utf8'));
  writeFileSync(cfgFile, JSON.stringify({ ...cfg, gatewayPort: 18790, privacy: { replaceSystemPrompt: true } }));
  const old = doctor(root, {}, env);
  assert.deepEqual(old.failed, [], formatDoctor(old));
  const c = checkOf(old, 'config_old_keys');
  assert.equal(c.ok, false);
  assert.equal(c.severity, 'warn');
  for (const part of ['gatewayPort', 'privacy.replaceSystemPrompt', '不配置可洛的任何行为', '可以删掉', '旧的 Gateway']) assert.ok(c.detail.includes(part), part);
  const lines = formatDoctor(old).split('\n').filter((l) => l.includes('config_old_keys'));
  assert.equal(lines.length, 1, 'one line for both');
  assert.match(lines[0], /^\[提醒\] config_old_keys：/);
  // Only the one present is named, and the port note goes with gatewayPort alone.
  writeFileSync(cfgFile, JSON.stringify({ ...cfg, privacy: { replaceSystemPrompt: false } }));
  const one = checkOf(doctor(root, {}, env), 'config_old_keys');
  assert.ok(one.detail.includes('privacy.replaceSystemPrompt'));
  assert.ok(!one.detail.includes('gatewayPort'), one.detail);
  assert.ok(!one.detail.includes('cacheRetention'), one.detail);
  // claudeModel.cacheRetention (owner, 2026-12-14): named on the same line when present, with its own note.
  writeFileSync(cfgFile, JSON.stringify({ ...cfg, claudeModel: { ...cfg.claudeModel, cacheRetention: 'short' } }));
  const cache = doctor(root, {}, env);
  assert.deepEqual(cache.failed, [], formatDoctor(cache));
  const cc = checkOf(cache, 'config_old_keys');
  assert.equal(cc.ok, false);
  assert.equal(cc.severity, 'warn');
  for (const part of ['claudeModel.cacheRetention', '只能是 short', '可以删掉']) assert.ok(cc.detail.includes(part), part);
  assert.ok(!cc.detail.includes('gatewayPort'), cc.detail);
});

test('openclaw_leftovers: names what an older build left under .runtime as a reminder, deletes none of it, and stays out of a clean install', async () => {
  const { root, env } = await preparedOwn('leftovers');
  const clean = doctor(root, {}, env);
  assert.equal(checkOf(clean, 'openclaw_leftovers').ok, true, 'control: apply leaves nothing of the kind');
  assert.ok(existsSync(join(root, '.runtime', 'home')), 'control: the bot\'s HOME exists, empty, and is not named');
  const rt = (...p) => join(root, '.runtime', ...p);
  const made = [
    [rt('state', 'agents', 'main', 'agent', 'openclaw-agent.sqlite'), '.runtime/state/'],
    [rt('home', '.openclaw', 'x'), '.runtime/home/'],
    [rt('workspace', 'AGENTS.md'), '.runtime/workspace/'],
    [rt('pkg', 'package.json'), '.runtime/pkg/'],
    [rt('logs', 'host', 'openclaw-2026-11-01.log'), '.runtime/logs/host/'],
    [rt('clo', 'gateway.token'), '.runtime/clo/gateway.token'],
    [rt('temp', 'oc-br-abc', 'f'), '.runtime/temp/oc-br-*'],
  ];
  for (const [file] of made) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'left over');
  }
  const report = doctor(root, {}, env);
  assert.deepEqual(report.failed, [], formatDoctor(report));
  const c = checkOf(report, 'openclaw_leftovers');
  assert.equal(c.ok, false);
  assert.equal(c.severity, 'warn');
  for (const [, name] of made) assert.ok(c.detail.includes(name), name);
  for (const part of ['程序不会删', '自己删']) assert.ok(c.detail.includes(part), part);
  for (const [file] of made) assert.equal(readFileSync(file, 'utf8'), 'left over', `${file} is untouched`);
  // A temp folder of the bot's own is not one of them.
  rmSync(rt('temp', 'oc-br-abc'), { recursive: true });
  mkdirSync(rt('temp', 'other'), { recursive: true });
  assert.ok(!checkOf(doctor(root, {}, env), 'openclaw_leftovers').detail.includes('oc-br'));
});

// What `clo search enable` writes to config.json: the switch, its ack, and the search Key's daily limit. Its record in
// clo.db is written apart (recordSearchOn), where a test stands for that command.
function searchOn(cfg) {
  cfg.searchProvider = 'openrouter-sonar';
  cfg.acks = { ...cfg.acks, search: { provider: 'openrouter-sonar', at: '2026-11-17T00:00:00.000Z' } };
  cfg.budget = { ...cfg.budget, searchKeyDailyLimitUsd: 0.5 };
  return cfg;
}
const editConfig = (root, fn) => {
  const file = join(root, 'config.json');
  writeFileSync(file, JSON.stringify(fn(JSON.parse(readFileSync(file, 'utf8')))));
};

test('own: search_config agrees with config.json on and off, and the bot env holds the search Key name only when on', async () => {
  const { root, env } = await preparedOwn('own-search');
  const off = doctor(root, {}, env);
  assert.deepEqual(off.failed, [], formatDoctor(off));
  assert.equal(off.checks.find((c) => c.id === 'search_config').detail, '搜索关闭', 'control: off by default');

  editConfig(root, searchOn);
  withDb(root, (store) => store.setControl('search_enabled', 'openrouter-sonar', 'test'));
  // Not applied yet: effective.json still has no search block.
  const stale = doctor(root, {}, env);
  assert.ok(failedIds(stale).includes('search_config'), formatDoctor(stale));
  assert.match(stale.checks.find((c) => c.id === 'search_config').detail, /effective\.json 的搜索设置/);

  const applied = await clo(root, ['apply'], { env });
  assert.equal(applied.code, 0, applied.err);
  const on = doctor(root, {}, env);
  assert.deepEqual(on.failed, [], formatDoctor(on));
  assert.equal(on.checks.find((c) => c.id === 'search_config').detail, '搜索打开（openrouter-sonar），价格还没锁定，不会搜索（clo search lock）');
  assert.ok(on.checks.find((c) => c.id === 'bot_env').ok, 'the search Key is not a model Key, so bot_env still sees exactly one');
  // With the search price locked (what `clo search lock` writes) and applied, the note goes.
  const lockPath = join(root, 'versions.lock.json');
  const lockFile = JSON.parse(readFileSync(lockPath, 'utf8'));
  lockFile.models = { ...lockFile.models, locks: { ...lockFile.models?.locks, search: { id: 'perplexity/sonar-pro', price: { inputPerM: 3, outputPerM: 15, requestUsd: 0.005 } } } };
  writeFileSync(lockPath, `${JSON.stringify(lockFile, null, 2)}\n`);
  assert.equal((await clo(root, ['apply'], { env })).code, 0);
  assert.equal(doctor(root, {}, env).checks.find((c) => c.id === 'search_config').detail, '搜索打开（openrouter-sonar）');

  // Turned off by the console: off again, nothing left over.
  assert.equal((await clo(root, ['search', 'disable'], { env })).code, 0);
  assert.deepEqual(doctor(root, {}, env).failed, []);
  assert.equal(doctor(root, {}, env).checks.find((c) => c.id === 'search_config').detail, '搜索关闭');
});

test('own: the system prompt is checked whole, by its policy section and by its markers', async () => {
  const { root, env } = await preparedOwn('own-prompt');
  const prompt = join(root, '.runtime', 'clo', 'system-prompt.md');
  const original = readFileSync(prompt, 'utf8');
  assert.deepEqual(failedIds(doctor(root, {}, env)), [], 'control');
  writeFileSync(prompt, original.replace('## 内容范围', '## 内容范围（已改）'));
  assert.ok(failedIds(doctor(root, {}, env)).includes('system_prompt'), 'one edited policy line');
  writeFileSync(prompt, original.replace('<!-- clo-policy-end:1 -->', ''));
  assert.ok(failedIds(doctor(root, {}, env)).includes('system_prompt'), 'no end marker');
  writeFileSync(prompt, 'no markers here');
  assert.ok(failedIds(doctor(root, {}, env)).includes('system_prompt'), 'nothing left');
  assert.equal((await clo(root, ['apply'])).code, 0);
  assert.deepEqual(failedIds(doctor(root, {}, env)), [], 'apply restores it');
});

test('own: a missing entry, a listening bot file and a stale effective runtime each fail', async () => {
  const { root, env, entry } = await preparedOwn('own-entry');
  assert.deepEqual(failedIds(doctor(root, {}, env)), [], 'control');
  const missing = doctor(root, {}, { CLO_TEST_BOT_ENTRY: join(root, 'nowhere', 'main.mjs') });
  assert.ok(failedIds(missing).includes('bot_entry'), formatDoctor(missing));

  writeFileSync(join(dirname(entry), 'side.mjs'), "import { createServer } from 'node:http';\ncreateServer(() => {}).listen(0);\n");
  const listens = doctor(root, {}, env);
  assert.ok(failedIds(listens).includes('bot_no_listen'), formatDoctor(listens));
  assert.match(formatDoctor(listens), /side\.mjs/);
  writeFileSync(join(dirname(entry), 'side.mjs'), "// connects out only: sock.connect(443, 'example.invalid')\n");
  assert.deepEqual(failedIds(doctor(root, {}, env)), [], 'a file that only connects out passes');

  const effective = join(root, '.runtime', 'clo', 'effective.json');
  writeFileSync(effective, JSON.stringify({ ...JSON.parse(readFileSync(effective, 'utf8')), runtime: 'openclaw' }));
  assert.ok(failedIds(doctor(root, {}, env)).includes('effective_runtime'));
});

test('own: lock_versions checks the Node and the SDK; an entry for a package the bot does not load changes nothing', async () => {
  const { root, env } = await preparedOwn('own-lock');
  const lockFile = join(root, 'versions.lock.json');
  const good = readFileSync(lockFile, 'utf8');
  assert.equal(JSON.parse(good).npm.openclaw, undefined, 'the lock names no host package');
  assert.deepEqual(Object.keys(JSON.parse(good).npm), ['@tencent-connect/qqbot-nodejs']);
  const extra = JSON.parse(good);
  extra.npm.openclaw = { version: '2026.1.1', integrity: 'sha512-x' };
  writeFileSync(lockFile, JSON.stringify(extra));
  assert.ok(!failedIds(doctor(root, {}, env)).includes('lock_versions'), 'a leftover entry is not looked at');
  const nodeOff = JSON.parse(good);
  nodeOff.node.version = '20.0.0';
  writeFileSync(lockFile, JSON.stringify(nodeOff));
  assert.ok(failedIds(doctor(root, {}, env)).includes('lock_versions'), 'node');
  const sdkOff = JSON.parse(good);
  sdkOff.npm['@tencent-connect/qqbot-nodejs'].integrity = 'sha512-wrong';
  writeFileSync(lockFile, JSON.stringify(sdkOff));
  assert.ok(failedIds(doctor(root, {}, env)).includes('lock_versions'), 'sdk');
});

test('own: the full level checks .env, and fails when a secret is missing (control)', async () => {
  const { root, env } = await preparedOwn('own-full');
  const report = runDoctor(ctxOf(root, env), { level: FULL_LEVEL });
  assert.deepEqual(report.failed, [], formatDoctor(report));
  assert.ok(report.checks.some((c) => c.id === 'env_file' && c.ok));
  for (const id of HOST_ONLY) assert.ok(!ids(report).includes(id), id);
  writeFileSync(join(root, '.env'), `CLO_QQ_APP_ID=${APP_ID}\n`);
  assert.ok(failedIds(runDoctor(ctxOf(root, env), { level: FULL_LEVEL })).includes('env_file'));
});

// --- The model API provider: by kind, with no network. ---

async function preparedAnthropic(label) {
  const { root, env } = await preparedOwn(label);
  appendFileSync(join(root, '.env'), `CLO_ANTHROPIC_API_KEY=${FAKE_ANTHROPIC_KEY}\n`);
  writePriceBook(root);
  const cfgFile = join(root, 'config.json');
  writeFileSync(cfgFile, JSON.stringify(withProviders(JSON.parse(readFileSync(cfgFile, 'utf8')), { active: 'openrouter', anthropicBaseUrl: 'http://127.0.0.1:9' }), null, 2));
  assert.equal((await clo(root, ['model', 'lock', '--provider', 'anthropic', '--confirm-price'])).code, 0);
  assert.equal((await clo(root, ['provider', 'use', 'anthropic', '--confirm', '--qq-platform-notified'])).code, 0);
  return { root, env, cfgFile };
}
const checkOf = (report, id) => report.checks.find((c) => c.id === id);

test('provider: bot_env asks for the active kind\'s Key name only, and the provider check says what that kind cannot do', async () => {
  const { root, env } = await preparedAnthropic('prov-an');
  const report = doctor(root, {}, env);
  assert.deepEqual(report.failed, [], formatDoctor(report));
  assert.equal(checkOf(report, 'bot_env').ok, true);
  assert.match(checkOf(report, 'provider').detail, /anthropic（anthropic）：已锁定价格；读不到 Key，对账不可用/);
  assert.match(checkOf(report, 'provider').detail, /clo ack hard-cap/);
  // Positive control: the same install on OpenRouter has the OpenRouter name, and says nothing about reconciliation.
  const { root: orRoot, env: orEnv } = await preparedOwn('prov-or');
  const or = doctor(orRoot, {}, orEnv);
  assert.equal(checkOf(or, 'bot_env').ok, true);
  assert.equal(checkOf(or, 'provider').detail, 'OpenRouter（默认）');
});

test('provider: a lock that no longer matches the entry fails, and a matching lock passes (control)', async () => {
  const { root, env } = await preparedAnthropic('prov-lock');
  const lockFile = join(root, 'versions.lock.json');
  const good = readFileSync(lockFile, 'utf8');
  const off = JSON.parse(good);
  off.models.locks.anthropic.decision.id = 'claude-sonnet-5-5';
  writeFileSync(lockFile, JSON.stringify(off));
  const stale = doctor(root, {}, env);
  assert.ok(failedIds(stale).includes('provider'), formatDoctor(stale));
  assert.match(checkOf(stale, 'provider').detail, /clo model lock --provider anthropic/);
  writeFileSync(lockFile, good);
  assert.ok(!failedIds(doctor(root, {}, env)).includes('provider'), 'control: the matching lock passes');

});

test('provider_key: the full level names the active kind\'s Key, warns in dry-run when it is missing, and prints no value', async () => {
  const { root, env } = await preparedAnthropic('prov-key');
  const full = () => runDoctor(ctxOf(root, env), { level: FULL_LEVEL });
  const present = full();
  assert.equal(checkOf(present, 'provider_key').ok, true);
  assert.equal(checkOf(present, 'provider_key').detail, 'CLO_ANTHROPIC_API_KEY');
  const envFile = join(root, '.env');
  writeFileSync(envFile, readFileSync(envFile, 'utf8').replace(/^CLO_ANTHROPIC_API_KEY=.*$/m, ''));
  const missing = full();
  const check = checkOf(missing, 'provider_key');
  assert.equal(check.ok, false);
  assert.equal(check.severity, 'warn', 'dry-run calls no model');
  assert.deepEqual(missing.failed, [], 'a warning does not stop a start');
  assert.match(check.detail, /CLO_ANTHROPIC_API_KEY/);
  for (const raw of [FAKE_KEY, FAKE_SECRET, FAKE_ANTHROPIC_KEY]) assert.ok(!formatDoctor(present).includes(raw) && !formatDoctor(missing).includes(raw), 'a value printed');
});

test('bot_env fails when the bot would hold a model Key it should not (the check works: control)', async () => {
  const { modelKeyNames: names } = await import('../../src/cli/lifecycle.mjs');
  const r = makeRoot('prov-botenv', null);
  roots.push(r);
  const ctx = ctxOf(r.root);
  assert.deepEqual(names(ownEnvForCheck(ctx.paths, ctx.env, { kind: 'anthropic' })), ['CLO_PROVIDER_API_KEY']);
  assert.deepEqual(names(ownEnvForCheck(ctx.paths, ctx.env, { kind: 'openrouter' })), ['OPENROUTER_API_KEY']);
  assert.deepEqual(names({ OPENROUTER_API_KEY: 'x', CLO_PROVIDER_API_KEY: 'x' }), ['OPENROUTER_API_KEY', 'CLO_PROVIDER_API_KEY'], 'positive control: two would be seen');
  for (const kind of ['anthropic', 'openrouter']) assert.deepEqual(ensureOwnEnvClean(ownEnvForCheck(ctx.paths, ctx.env, { kind })), [], `the check env is clean: ${kind}`);
});

test('local_rules: the owner\'s rules file is counted when it is fine, and fails when the bot could not load it; status says the same', async () => {
  const root = await prepared('localrules');
  const check = () => doctor(root).checks.find((c) => c.id === 'local_rules');
  assert.deepEqual([check().ok, check().detail], [true, '默认 13 条（停用 0），自加 0 条'], 'control: no file is the shipped rules alone');
  const file = join(root, 'rules.local.json');
  writeFileSync(file, JSON.stringify({ version: 1, overrides: [{ id: 'privacy.cn_mobile', action: 'disable', reason: '误拦' }], added: [{ id: 'local.auction', terms: ['星辰拍卖会'], reason: '自己定的' }] }));
  assert.deepEqual([check().ok, check().detail], [true, '默认 13 条（停用 1），自加 1 条']);
  const st = await clo(root, ['status']);
  assert.match(st.out, /本地规则：默认 13 条（停用 1），自加 1 条/);
  assert.ok(!st.out.includes('星辰拍卖会'), 'status never prints a term');
  // An override for a rule this release does not ship: a reminder, not a failure.
  writeFileSync(file, JSON.stringify({ version: 1, overrides: [{ id: 'gone.rule', action: 'disable', reason: 'x' }] }));
  assert.deepEqual([check().ok, check().severity], [false, 'warn']);
  assert.match(check().detail, /默认规则已经没有的：gone\.rule/);
  assert.equal(doctor(root).ok, true);
  writeFileSync(file, '{"version":1,"added":[{"id":"bad"}]}');
  assert.deepEqual([check().ok, check().severity], [false, 'error']);
  assert.match(check().detail, /rules\.local\.json 读不出来或格式不对（rule_id）/);
  assert.ok(failedIds(doctor(root)).includes('local_rules'));
  assert.match((await clo(root, ['status'])).out, /本地规则：rules\.local\.json 读不了或格式不对，可洛进程不会启动/);
});

// ---- group_reach and notice_text: two reminders read from clo.db, read-only (decisions of 2026-12-24) ----

const REACH_DAY = 24 * 3600000;
const fullDoctor = (root) => doctor(root, { level: FULL_LEVEL });
const GROUP_IDS = (n) => Array.from({ length: n }, (_, i) => `FAKEGROUPOPENID0REACH${String(i).padStart(2, '0')}`);
// A config with these groups; each entry is [label, switches].
function configWithGroups(groups) {
  const cfg = enabledConfig();
  const ids = GROUP_IDS(groups.length);
  cfg.qq.allowedGroupIds = ids;
  cfg.qq.groups = Object.fromEntries(groups.map(([label, over], i) => [ids[i], { label, interject: false, nameMention: false, noticeGiven: false, ...over }]));
  cfg.qq.owner.groupMember = Object.fromEntries(ids.map((id) => [id, [OWNER_ID]]));
  return { cfg, ids };
}
let rowSerial = 0;
// One event row as the gate leaves it: claimed, classed (null: never sorted, as a stale message), ended.
function addRow(store, groupId, cls, at) {
  rowSerial += 1;
  const eventKey = store.key(`REACHMESSAGE${rowSerial}`);
  store.claimEvent({ eventKey, groupKey: store.key(groupId), receivedAt: at });
  if (cls) store.setClass(eventKey, cls);
  store.transition(eventKey, 'received', cls ? 'dry_run' : 'stale', { reason: cls ? 'would_reply' : 'stale' });
}

test('group_reach: reminds, as an inference, for a group with name call or interjection on that got only real @ in 7 days; every other case stays quiet in the same run; never a failure', async () => {
  const { cfg, ids } = configWithGroups([
    ['只有艾特', { nameMention: true }],
    ['艾特太少', { interject: true }],
    ['有普通消息', { nameMention: true }],
    ['开关都关', {}],
    ['艾特太旧', { nameMention: true }],
    ['接过话', { interject: true }],
    ['叫过名字', { nameMention: true }],
    ['名字算数', { interject: true, nameMention: true }],
    ['回复不算', { interject: true, nameMention: true }],
    ['没有记录', { nameMention: true }],
    ['只开追问', { followUp: true }],
    ['追问到过', { followUp: true }],
  ]);
  const root = await prepared('reach', cfg);
  const db = join(root, '.runtime', 'clo', 'clo.db');
  rmSync(db, { force: true });
  let report = fullDoctor(root);
  assert.deepEqual([checkOf(report, 'group_reach').ok, checkOf(report, 'group_reach').detail], [true, ''], 'no database: nothing to say');
  assert.equal(existsSync(db), false, 'and the check creates none');

  const now = Date.now();
  const hour = 3600000;
  withDb(root, (store) => {
    const rows = (g, cls, n, at = now - hour) => { for (let i = 0; i < n; i += 1) addRow(store, ids[g], cls, at - i * 1000); };
    rows(0, 'at', 3);
    rows(1, 'at', 2);
    rows(2, 'at', 6);
    rows(2, 'ordinary', 1, now - 6 * REACH_DAY);
    rows(3, 'at', 5);
    rows(4, 'at', 4, now - 8 * REACH_DAY);
    rows(5, 'at', 3);
    rows(5, 'interject', 1);
    rows(6, 'at', 3);
    rows(6, 'name', 1);
    rows(7, 'at', 3);
    rows(7, 'name_addressed', 1);
    // A reply to her, an owner command and a message that was never sorted prove nothing about plain messages.
    rows(8, 'at', 4);
    rows(8, 'reply_bot', 2);
    rows(8, 'command', 2);
    rows(8, null, 2);
    rows(10, 'at', 3);
    rows(11, 'at', 3);
    rows(11, 'followup', 1);
  });
  report = fullDoctor(root);
  const c = checkOf(report, 'group_reach');
  assert.deepEqual([c.ok, c.severity], [false, 'warn']);
  assert.match(c.detail, /：只有艾特（点名开着，3 条 @）、回复不算（插话、点名开着，4 条 @）、只开追问（追问开着，3 条 @）。/, 'the groups with only real @, with their switches and counts');
  for (const quiet of ['艾特太少', '有普通消息', '开关都关', '艾特太旧', '接过话', '叫过名字', '名字算数', '没有记录', '追问到过']) assert.ok(!c.detail.includes(quiet), quiet);
  assert.match(c.detail, /最近 7 天/);
  assert.match(c.detail, /^这些群打开了插话、点名或追问，.*插话、点名和追问在这些群不起作用/);
  assert.match(c.detail, /这是推断：群主多半没有给她打开“获取群内全部消息”（全量消息），也可能只是这几天没人说别的话。/, 'worded as an inference, with the other explanation');
  assert.match(c.detail, /程序读不到群的这项设置，只能从收到的消息推断。$/);
  for (const id of ids) assert.ok(!formatDoctor(report).includes(id), 'no raw id');
  assert.match(formatDoctor(report), /^\[提醒\] group_reach：/m);
  assert.equal(report.ok, true, formatDoctor(report));
  assert.ok(!report.failed.includes('group_reach'));
  // One plain message in the period is enough to drop the reminder for that group.
  withDb(root, (store) => addRow(store, ids[0], 'ordinary', now - 2 * hour));
  assert.doesNotMatch(checkOf(fullDoctor(root), 'group_reach').detail, /只有艾特/);
  assert.match(checkOf(fullDoctor(root), 'group_reach').detail, /回复不算/, 'positive control: the other group still reminds');
  // The config level (what clo mode live runs) does not read these two at all.
  assert.equal(checkOf(doctor(root), 'group_reach'), undefined);
  assert.equal(checkOf(doctor(root), 'notice_text'), undefined);
});

test('notice_text: reminds only for a group whose /clo notice text has changed since; a group with no stamp is named in a passing line; "told" is never touched', async () => {
  const { loadNoticeLines, noticePartsOf, noticeStampOf, noticeVariantOf } = await import('../../src/clo-plugin/lib/core/notice.js');
  const { effectiveOf } = await import('./_cli-helper.mjs');
  const { cfg, ids } = configWithGroups([['文字没变', {}], ['文字改过', {}], ['没有标记', {}], ['本人告知', { noticeGiven: true }], ['还没告知', {}]]);
  const root = await prepared('noticetext', cfg);
  const eff = effectiveOf(root);
  const variant = noticeVariantOf(eff, ids[0]);
  assert.deepEqual(variant.models, { primary: 'claude-opus-5-5', decision: 'claude-haiku-5-5' }, 'the locked models have names to show');
  const stamp = noticeStampOf(noticePartsOf(loadNoticeLines(eff.contentPolicy.noticeFile), variant).parts);
  const check = () => checkOf(fullDoctor(root), 'notice_text');
  assert.deepEqual([check().ok, check().detail], [true, ''], 'nobody told by /clo notice: nothing to say');

  withDb(root, (store) => {
    store.markNotice(store.key(ids[0]), { ...variant, text: stamp });
    store.markNotice(store.key(ids[2]), { ...variant });
    // The owner's own mark comes first: this record's stamp is not looked at.
    store.markNotice(store.key(ids[3]), { ...variant, text: '0123456789abcdef' });
  });
  assert.deepEqual([check().ok, check().detail], [true, '1 个群用 /clo notice 告知时的文字没有记下来（记下来是这个版本才有的），那之后改没改过不知道：没有标记。'], 'no reminder while no text has changed');

  // A group told with a text that is not today's (a later release changed the wording).
  withDb(root, (store) => store.markNotice(store.key(ids[1]), { ...variant, text: 'fedcba9876543210' }));
  const before = withDb(root, (store) => ids.map((id) => store.noticeOf(store.key(id))));
  const report = fullDoctor(root);
  const c = checkOf(report, 'notice_text');
  assert.deepEqual([c.ok, c.severity], [false, 'warn']);
  assert.equal(c.detail, '这些群是用 /clo notice 告知的，那之后告知文字改过：文字改过。已告知的记录没有动，重不重发由你定；clo group notice-show <群> 看现在的文字。1 个群用 /clo notice 告知时的文字没有记下来（记下来是这个版本才有的），那之后改没改过不知道：没有标记。');
  assert.match(formatDoctor(report), /^\[提醒\] notice_text：/m);
  assert.equal(report.ok, true, formatDoctor(report));
  assert.deepEqual(withDb(root, (store) => ids.map((id) => store.noticeOf(store.key(id)))), before, 'no record was changed or cleared');
  const list = (await clo(root, ['group', 'list'])).out;
  assert.match(list, /文字改过\t[^\n]*已告知 是（\/clo notice；那之后告知文字改过/, 'the group is still told');
  assert.match(list, /还没告知\t[^\n]*已告知 否\t/, 'positive control: a group that is not told reads so');
  for (const id of ids) assert.ok(!formatDoctor(report).includes(id), 'no raw id');

  // The texts cannot be read at all: said, as a reminder.
  const effFile = join(root, '.runtime', 'clo', 'effective.json');
  writeFileSync(effFile, JSON.stringify({ ...eff, contentPolicy: { ...eff.contentPolicy, noticeFile: join(root, 'no-such-lines.json') } }));
  assert.deepEqual([check().ok, check().severity], [false, 'warn']);
  assert.match(check().detail, /^告知文字读不了/);
});

test('the reminders change nothing else: with config_drift, group_reach and notice_text all reminding, doctor fails exactly what it failed without them', async () => {
  const { mkdirSync: mk } = await import('node:fs');
  const { dbOf } = await import('./_cli-helper.mjs');
  const { noticeVariantOf } = await import('../../src/clo-plugin/lib/core/notice.js');
  const { effectiveOf } = await import('./_cli-helper.mjs');
  // Search on, as `clo search enable` leaves it, so that config_drift has something to read.
  const make = async (label, search) => {
    const cfg = enabledConfig();
    cfg.runtime = 'own';
    cfg.searchProvider = 'openrouter-sonar';
    cfg.acks = { ...cfg.acks, search: { provider: 'openrouter-sonar', at: '2000-01-01T00:00:00.000Z' } };
    cfg.budget.searchKeyDailyLimitUsd = 0.5;
    cfg.search = { ...cfg.search, ...search };
    cfg.qq.groups[GROUP_ID].nameMention = true;
    const r = makeRoot(label, cfg);
    roots.push(r);
    mk(dirname(dbOf(r.root)), { recursive: true });
    withDb(r.root, (store) => store.setControl('search_enabled', 'openrouter-sonar', 'test'));
    const res = await clo(r.root, ['model', 'refresh'], { fetch: fakeProvider().fetch });
    assert.equal(res.code, 0, res.err);
    return r.root;
  };
  const quiet = await make('reminders-off', {});
  const loud = await make('reminders-on', { perAnswer: 2, perDay: 10 });
  withDb(loud, (store) => {
    for (let i = 0; i < 3; i += 1) addRow(store, GROUP_ID, 'at', Date.now() - 3600000);
    store.markNotice(store.key(GROUP_ID), { ...noticeVariantOf(effectiveOf(loud), GROUP_ID), text: 'fedcba9876543210' });
  });
  const a = fullDoctor(quiet);
  const b = fullDoctor(loud);
  const three = ['config_drift', 'group_reach', 'notice_text'];
  assert.deepEqual(three.map((id) => [checkOf(a, id).ok, checkOf(a, id).severity]), [[true, 'warn'], [true, 'warn'], [true, 'warn']], 'control: none reminds in the quiet install');
  assert.deepEqual(three.map((id) => [checkOf(b, id).ok, checkOf(b, id).severity]), [[false, 'warn'], [false, 'warn'], [false, 'warn']], 'all three remind');
  assert.deepEqual(b.failed, a.failed, 'the failed checks are the same with and without the reminders');
  assert.equal(b.ok, a.ok);
  assert.deepEqual(b.checks.filter((c) => !c.ok && c.severity === 'error').map((c) => c.id), a.checks.filter((c) => !c.ok && c.severity === 'error').map((c) => c.id));
  for (const id of three) assert.ok(!b.failed.includes(id), id);
});

test('clo mode live is entered with group_reach and notice_text both reminding, and the group stays told by its /clo notice', async () => {
  const { readyForLive, configOf, effectiveOf } = await import('./_cli-helper.mjs');
  const { noticeVariantOf } = await import('../../src/clo-plugin/lib/core/notice.js');
  const r = makeRoot('reminders-live');
  roots.push(r);
  const provider = fakeProvider();
  await readyForLive(r.root, provider);
  // Told by /clo notice (not by the owner's mark), with a text that has changed since; name call on, only real @.
  const cfg = configOf(r.root);
  cfg.qq.groups[GROUP_ID].noticeGiven = false;
  cfg.qq.groups[GROUP_ID].nameMention = true;
  writeFileSync(join(r.root, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
  assert.equal((await clo(r.root, ['apply'])).code, 0);
  withDb(r.root, (store) => {
    for (let i = 0; i < 3; i += 1) addRow(store, GROUP_ID, 'at', Date.now() - 3600000);
    store.markNotice(store.key(GROUP_ID), { ...noticeVariantOf(effectiveOf(r.root), GROUP_ID), text: 'fedcba9876543210' });
  });
  const report = fullDoctor(r.root);
  assert.deepEqual(['group_reach', 'notice_text'].map((id) => checkOf(report, id).ok), [false, false], 'positive control: both remind');
  const live = await clo(r.root, ['mode', 'live'], { fetch: provider.fetch });
  assert.equal(live.code, 0, `${live.out}${live.err}`);
  assert.equal(configOf(r.root).mode, 'live');
  assert.doesNotMatch(live.out, /还没告知/, 'the group counts as told: a changed text clears nothing');
  assert.doesNotMatch(`${live.out}${live.err}`, /group_reach|notice_text/, 'mode live does not read the two reminders');
  assert.notEqual(withDb(r.root, (store) => store.noticeOf(store.key(GROUP_ID))), null, 'the record is still there');
});
