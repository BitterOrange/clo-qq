import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildEffective, ConfigError, createEffectiveReader, ignoredKeysIn, liveConfigProblems, livePreconditions, loadBusinessConfig, OPENROUTER_BASE_URL, resolvePaths, runtimeOf, validateBusinessConfig } from '../../src/clo-plugin/lib/core/config.js';
import { IS_WINDOWS } from '../harness/platform.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '..', '..');
const dir = mkdtempSync(join(tmpdir(), 'clo-config-'));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const sample = () => JSON.parse(readFileSync(join(HERE, '..', 'fixtures', 'render', 'config.sample.json'), 'utf8'));
const paths = { repoRoot: 'C:\\repo', db: 'db', eventLog: 'log', systemPromptFile: 'sp' };
const errorsOf = (cfg, env = {}) => validateBusinessConfig(cfg, { env }).errors.map((e) => e.path);

test('budget waits reach the effective file when set, and stay out of it otherwise', () => {
  const plain = buildEffective(sample(), { paths, modelsLock: null });
  for (const f of ['decisionRetryMs', 'creditsRetryMs', 'unsettledClearMs', 'unsettledClearReads']) assert.equal(f in plain.budget, false, f);
  const cfg = sample();
  Object.assign(cfg.budget, { decisionRetryMs: 120000, creditsRetryMs: 600000, unsettledClearMs: 60000, unsettledClearReads: 1 });
  assert.deepEqual(errorsOf(cfg), []);
  const e = buildEffective(cfg, { paths, modelsLock: null });
  assert.equal(e.budget.decisionRetryMs, 120000);
  assert.equal(e.budget.creditsRetryMs, 600000);
  assert.equal(e.budget.unsettledClearMs, 60000);
  assert.equal(e.budget.unsettledClearReads, 1);
  for (const bad of [0, -1, 1.5, '600000', null]) {
    const c = sample();
    c.budget.creditsRetryMs = bad;
    assert.ok(errorsOf(c).includes('budget.creditsRetryMs'), String(bad));
  }
});

test('resolvePaths: real mode sits under the repo and .runtime', () => {
  const p = resolvePaths({});
  assert.equal(p.repoRoot, ROOT);
  assert.equal(p.root, ROOT);
  assert.equal(p.envFile, join(ROOT, '.env'));
  assert.equal(p.configJson, join(ROOT, 'config.json'));
  assert.equal(p.db, join(ROOT, '.runtime', 'clo', 'clo.db'));
  assert.equal(p.effectiveJson, join(ROOT, '.runtime', 'clo', 'effective.json'));
  assert.notEqual(p.gatewayCwd, ROOT, 'the Gateway never runs in the project root');
  for (const k of ['layoutKind', 'repoRoot', 'root', 'configDir', 'stateDir', 'unitRoot', 'runtime', 'configJson', 'envFile', 'versionsLock', 'movedOutFile', 'legacyStateDir', 'home', 'gatewayCwd', 'cloDir', 'effectiveJson', 'db', 'logsDir', 'eventLog', 'gatewayLog', 'pidFile', 'systemPromptFile']) {
    assert.equal(typeof p[k], 'string', k);
  }
});

test('resolvePaths: CLO_TEST_ROOT moves all but repoRoot, and a path with spaces works', () => {
  const tmp = join(dir, 'a b');
  const p = resolvePaths({ CLO_TEST_ROOT: tmp });
  assert.equal(p.repoRoot, ROOT);
  // layoutKind is a word and base is null in the plain layout (tests/unit/xdg-layout.test.mjs has both layouts in full).
  assert.equal(p.layoutKind, 'plain');
  assert.equal(p.base, null);
  for (const [k, v] of Object.entries(p)) {
    if (!['repoRoot', 'layoutKind', 'base'].includes(k)) assert.ok(v.startsWith(tmp), `${k} = ${v}`);
  }
});

test('resolvePaths: test mode never resolves to the real .env, however it is spelled', () => {
  assert.throws(() => resolvePaths({ CLO_TEST_ROOT: ROOT }), /real project \.env/);
  // Off Windows a path is spelled with '/' and its case counts, so the other spellings of the same folder differ.
  if (!IS_WINDOWS) {
    for (const spelled of [`${ROOT}/tests/..`, `${ROOT}/`, `${ROOT}//`, `${ROOT}/./`, `${ROOT}/tests/../`]) {
      assert.throws(() => resolvePaths({ CLO_TEST_ROOT: spelled }), (e) => e instanceof ConfigError && /real project \.env/.test(e.message), spelled);
    }
    assert.equal(resolvePaths({ CLO_TEST_ROOT: `${ROOT}/tests` }).envFile, `${ROOT}/tests/.env`, 'positive control: a folder inside the repo is accepted');
    return;
  }
  assert.throws(() => resolvePaths({ CLO_TEST_ROOT: ROOT.toUpperCase() }), /real project \.env/);
  assert.throws(() => resolvePaths({ CLO_TEST_ROOT: `${ROOT}\\tests\\..` }), /real project \.env/);
  assert.throws(() => resolvePaths({ CLO_TEST_ROOT: `${ROOT}\\` }), ConfigError);
});

test('loadBusinessConfig throws ConfigError on a missing file or bad JSON, and accepts a BOM', () => {
  assert.throws(() => loadBusinessConfig(join(dir, 'none.json')), ConfigError);
  const bad = join(dir, 'bad.json');
  writeFileSync(bad, '{ nope');
  assert.throws(() => loadBusinessConfig(bad), ConfigError);
  writeFileSync(bad, '\uFEFF{"mode":"dry-run"}');
  assert.deepEqual(loadBusinessConfig(bad), { mode: 'dry-run' });
});

test('the sample is valid', () => {
  assert.deepEqual(validateBusinessConfig(sample(), { env: {} }).errors, []);
});

test('rejected always', () => {
  const cases = [
    ['mode', (c) => { c.mode = 'run'; }],
    ['qq.urlMode', (c) => { c.qq.urlMode = 'links'; }],
    ['claudeModel.id', (c) => { c.claudeModel.id = 'openrouter/auto'; }],
    ['claudeModel.id', (c) => { c.claudeModel.id = 'openai/gpt-x'; }],
    ['claudeModel.id', (c) => { c.claudeModel.id = 'anthropic/claude-opus-5.5:thinking'; }],
    ['decisionModel.id', (c) => { c.decisionModel.id = 'openrouter/auto'; }],
    ['qq.allowedDmUserIds', (c) => { c.qq.allowedDmUserIds = ['SOMEONE']; }],
    ['searchProvider', (c) => { c.searchProvider = 'perplexity'; }],
    ['qq.apiBaseUrl', (c) => { c.qq.apiBaseUrl = 'http://127.0.0.1:9'; }],
    ['qq.tokenBaseUrl', (c) => { c.qq.tokenBaseUrl = 'https://bots.qq.com'; }],
    ['openrouter.baseUrl', (c) => { c.openrouter = { baseUrl: 'http://127.0.0.1:9' }; }],
    ['contentPolicy.crisis.localNumbers', (c) => { c.contentPolicy.crisis.localNumbers = '110'; }],
    ['contentPolicy.crisis.localNumbers', (c) => { c.contentPolicy.crisis.localNumbers = '110'; c.contentPolicy.crisis.numbersVerifiedOn = 'a date'; }],
    ['contentPolicy.crisis.localNumbers', (c) => { c.contentPolicy.crisis.localNumbers = 110; }],
    ['contentPolicy.crisis.localNumbers', (c) => { c.contentPolicy.crisis.localNumbers = '  '; }],
    ['retention.reservationDays', (c) => { c.retention.reservationDays = 30; }],
    ['budget.maxOutputUsdPerMtok', (c) => { c.budget.maxOutputUsdPerMtok = 0; }],
    ['budget.maxOutputUsdPerMtok', (c) => { c.budget.maxOutputUsdPerMtok = null; }],
    ['budget.maxOutputUsdPerMtok', (c) => { c.budget.maxOutputUsdPerMtok = '50'; }],
    ['claudeModel.cacheRetention', (c) => { c.claudeModel.cacheRetention = 'long'; }],
    ['claudeModel.cacheRetention', (c) => { c.claudeModel.cacheRetention = null; }],
    ['quietHours.timezone', (c) => { c.quietHours.timezone = 'UTC'; }],
    ['quietHours', (c) => { c.quietHours.start = '25:00'; }],
    ['budget', (c) => { c.budget.addressedUsd = 3; }],
    ['budget', (c) => { c.budget.interjectUsd = 2.2; }],
    ['budget', (c) => { c.budget.dailyUsd = -1; }],
    ['retention.contextMaxItems', (c) => { c.retention.contextMaxItems = 41; }],
    ['retention.contextMaxAgeHours', (c) => { c.retention.contextMaxAgeHours = 25; }],
    ['qq.appId', (c) => { c.qq.appId = ''; }],
    ['qq.allowedGroupIds', (c) => { c.qq.allowedGroupIds = ['HAS SPACE']; }],
    ['qq.allowedGroupIds', (c) => { c.qq.allowedGroupIds.push('NO_ENTRY'); }],
    ['qq.groups', (c) => { c.qq.groups.EXTRA = { label: 'x', interject: false, nameMention: false, noticeGiven: false }; }],
    ['qq.owner.groupMember', (c) => { c.qq.owner.groupMember.FAKE_GROUP_A = ['HAS SPACE']; }],
    ['contentPolicy.version', (c) => { c.contentPolicy.version = '2'; }],
    ['contentPolicy.sha256', (c) => { c.contentPolicy.sha256 = 'abc'; }],
    ['contentPolicy.outputFilter.categories', (c) => { c.contentPolicy.outputFilter.categories = ['political']; }],
    ['timeouts', (c) => { c.timeouts.turnSeconds = 0; }],
    ['names', (c) => { c.names = []; }],
    ['qq.clientSecret', (c) => { c.qq.clientSecret = 'x'; }],
    ['budget.apiKey', (c) => { c.budget.apiKey = 'x'; }],
  ];
  for (const [path, mutate] of cases) {
    const cfg = sample();
    mutate(cfg);
    assert.ok(errorsOf(cfg).includes(path), `expected an error at ${path}, got ${errorsOf(cfg)}`);
  }
});

test('accepted at the edges of the newer rules', () => {
  const cases = [
    (c) => { c.retention.reservationDays = 31; },
    (c) => { c.budget.maxOutputUsdPerMtok = 50; },
    (c) => { delete c.budget.maxOutputUsdPerMtok; },
    (c) => { c.claudeModel.cacheRetention = 'short'; },
    (c) => { delete c.claudeModel.cacheRetention; },
    (c) => { c.contentPolicy.crisis.localNumbers = ''; },
    (c) => { delete c.contentPolicy.crisis.localNumbers; },
  ];
  for (const mutate of cases) {
    const cfg = sample();
    mutate(cfg);
    assert.deepEqual(errorsOf(cfg), [], String(mutate));
  }
});

test('appId must match the environment when QQ is on', () => {
  assert.ok(errorsOf(sample(), { CLO_QQ_APP_ID: 'ANOTHER' }).includes('qq.appId'));
  assert.deepEqual(errorsOf(sample(), { CLO_QQ_APP_ID: 'FAKE-APP-ID' }), []);
  const off = sample();
  off.qq.enabled = false;
  assert.deepEqual(errorsOf(off, { CLO_QQ_APP_ID: 'ANOTHER' }), []);
});

test('base URL overrides need test mode and loopback', () => {
  const cfg = sample();
  cfg.qq.apiBaseUrl = 'http://127.0.0.1:9';
  cfg.openrouter = { baseUrl: 'http://localhost:9/v1' };
  assert.deepEqual(errorsOf(cfg, { CLO_TEST_ROOT: dir }), []);
  cfg.qq.apiBaseUrl = 'https://api.sgroup.qq.com';
  assert.ok(errorsOf(cfg, { CLO_TEST_ROOT: dir }).includes('qq.apiBaseUrl'));
});

test('a group with no owner blocks live, but not dry-run, where the owner is still being found', () => {
  const cfg = sample();
  cfg.qq.owner.groupMember = {};
  const dry = validateBusinessConfig(cfg, { env: {} });
  assert.equal(dry.ok, true);
  assert.equal(dry.warnings.length, 1);
  cfg.mode = 'live';
  assert.equal(validateBusinessConfig(cfg, { env: {} }).ok, false);
});

test('buildEffective holds what the design lists, no secret, and exact-case IDs', () => {
  const lock = { primary: { id: 'anthropic/claude-opus-5.5', selector: 'opus-latest', price: { inputPerM: 5, outputPerM: 20, cacheReadPerM: 1, cacheWritePerM: 1 } }, decision: { id: 'anthropic/claude-haiku-5.5', price: { inputPerM: 1, outputPerM: 5, cacheReadPerM: 1, cacheWritePerM: 1 } } };
  const e = buildEffective(sample(), { paths, modelsLock: lock, env: {}, now: () => 0 });
  assert.equal(e.version, 1);
  assert.equal(e.generatedAt, '1970-01-01T00:00:00.000Z');
  assert.equal(e.mode, 'dry-run');
  assert.deepEqual(e.qq.groups.FAKE_GROUP_A, { label: '测试群', interject: false, nameMention: false, noticeGiven: false, displayNames: false, memberLine: true, cooldownMinutes: 8, perHour: 6, perDay: 8, ownerMemberIds: ['FAKE_OWNER_A'] });
  assert.equal(e.qq.maxPartsGroup, 5);
  assert.equal(e.qq.interjectMaxChars, 400);
  assert.equal(e.qq.urlMode, 'names');
  assert.deepEqual(e.window, { windowMs: 4000, maxPending: 20, maxConcurrentTurns: 2, staleMs: 120000, futureSkewMs: 300000, dispatchDeadlineMs: 180000 });
  assert.equal(e.limits.sendAccountPerMin, 12);
  assert.equal(e.limits.nameWindowMax, 3);
  assert.equal(e.limits.crisisRoutePerGroupPerDay, 3);
  assert.equal(e.budget.residualMinUsd, 0.25);
  assert.equal(e.budget.providerFailStreakPause, 3);
  assert.equal(e.models.primary.id, 'anthropic/claude-opus-5.5');
  assert.equal(e.models.primary.selector, 'opus-latest');
  assert.equal(e.models.primary.price.inputPerM, 5);
  assert.equal(e.models.decision.id, 'anthropic/claude-haiku-5.5');
  assert.equal(e.openrouter.baseUrl, OPENROUTER_BASE_URL);
  assert.equal(e.retention.decisionLines, 15);
  assert.equal(e.retention.decisionLineChars, 200);
  assert.equal(e.retention.decisionCurrentChars, 800);
  assert.equal(e.contentPolicy.sha256, 'f0ed566dc5f7b4e0b0c84111faf24d32f59c40cd8871ef0ba7bd23b938b70048');
  // Off Windows the made-up Windows root is one path segment, and the parts under it are joined with '/'.
  if (!IS_WINDOWS) {
    assert.equal(e.contentPolicy.policyFile, 'C:\\repo/persona/CONTENT-POLICY.md');
    assert.equal(e.paths.decisionPromptFile, 'C:\\repo/persona/decision-prompt.zh.md');
    assert.ok(!/secret|sk-or/i.test(JSON.stringify({ ...e, qq: { ...e.qq } })), 'no secret field or value');
    return;
  }
  assert.equal(e.contentPolicy.policyFile, 'C:\\repo\\persona\\CONTENT-POLICY.md');
  assert.equal(e.paths.decisionPromptFile, 'C:\\repo\\persona\\decision-prompt.zh.md');
  assert.ok(!/secret|sk-or/i.test(JSON.stringify({ ...e, qq: { ...e.qq } })), 'no secret field or value');
});

test('buildEffective: per-group overrides win; no lock leaves models unresolved, which holds refuse', () => {
  const cfg = sample();
  Object.assign(cfg.qq.groups.FAKE_GROUP_A, { cooldownMinutes: 1, perHour: 2, perDay: 3 });
  const e = buildEffective(cfg, { paths, env: {} });
  assert.equal(e.qq.groups.FAKE_GROUP_A.cooldownMinutes, 1);
  assert.equal(e.qq.groups.FAKE_GROUP_A.perHour, 2);
  assert.equal(e.qq.groups.FAKE_GROUP_A.perDay, 3);
  assert.equal(e.models.primary.id, null);
  assert.equal(e.models.primary.price, null);
});

test('buildEffective refuses an invalid config', () => {
  const cfg = sample();
  cfg.mode = 'nope';
  assert.throws(() => buildEffective(cfg, { paths, env: {} }), ConfigError);
});

test('the effective reader caches by mtime, picks up a change, and fails to null', () => {
  const sub = join(dir, 'eff');
  mkdirSync(sub, { recursive: true });
  const file = join(sub, 'effective.json');
  const read = createEffectiveReader(file);
  assert.equal(read(), null, 'missing');
  const eff = buildEffective(sample(), { paths, env: {} });
  writeFileSync(file, JSON.stringify(eff));
  assert.equal(read().mode, 'dry-run');
  assert.equal(read(), read(), 'the same object while unchanged');
  writeFileSync(file, JSON.stringify({ ...eff, mode: 'live' }));
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.equal(read().mode, 'live');
  writeFileSync(file, '{ broken');
  assert.equal(read(), null, 'corrupt');
  writeFileSync(file, JSON.stringify({ version: 2, mode: 'live' }));
  assert.equal(read(), null, 'wrong shape');
  rmSync(file);
  assert.equal(read(), null, 'removed after a good read');
});

const goodCfg = () => {
  const c = sample();
  c.mode = 'dry-run';
  c.qq.groups.FAKE_GROUP_A.noticeGiven = true;
  c.acks = { q0Recorded: true, d3: 'a', identityConfirmedAppId: 'FAKE-APP-ID' };
  return c;
};
const NOW = 1000000;
const goodFacts = () => ({ now: NOW, key: { limitMicros: 3250000, limitReset: 'daily' }, reconciled: true, heartbeatAt: NOW - 30000, lastReadyAt: NOW - 60000, gatewayKeyMatches: true, policyOk: true, doctorOk: true, paidPaused: null, env: {} });

test('live preconditions: all hold', () => {
  assert.deepEqual(livePreconditions(goodCfg(), goodFacts()), { ok: true, failed: [] });
});

test('live preconditions: each code fails on its own', () => {
  const cases = {
    budget: [(c) => { c.budget = { dailyUsd: 0, interjectUsd: 0, searchUsd: 0, namedUsd: 0, addressedUsd: 0 }; }],
    targets: [(c) => { c.qq.owner.groupMember = {}; }],
    dm_closed: [(c) => { c.qq.allowedDmUserIds = ['X']; }],
    key_readable: [null, (f) => { f.key = null; }],
    reconciled: [null, (f) => { f.reconciled = false; }],
    heartbeat: [null, (f) => { f.heartbeatAt = NOW - 90001; }],
    gateway_key: [null, (f) => { f.gatewayKeyMatches = false; }],
    identity: [(c) => { c.acks.identityConfirmedAppId = 'OTHER'; }],
    q0: [(c) => { c.acks.q0Recorded = false; }],
    d3: [(c) => { c.acks.d3 = '   '; }],
    policy: [null, (f) => { f.policyOk = false; }],
    numbers: [(c) => { c.contentPolicy.crisis.localNumbers = '110'; c.contentPolicy.crisis.numbersVerifiedOn = 'a date'; }],
    key_limit: [(c) => { c.budget.keyDailyLimitUsd = 1.6; }],
    doctor: [null, (f) => { f.doctorOk = false; }],
    base_urls: [(c) => { c.qq.apiBaseUrl = 'http://127.0.0.1:9'; }],
    no_paid_pause: [null, (f) => { f.paidPaused = 'residual'; }],
    models: [null, (f) => { f.modelsLocked = false; }],
  };
  // A group not yet told is no refusal (decision of 2026-12-14): it answers only owner commands and /clo notice in live.
  const untold = goodCfg();
  untold.qq.groups.FAKE_GROUP_A.noticeGiven = false;
  assert.deepEqual(livePreconditions(untold, goodFacts()).failed, [], 'a group not yet told');
  for (const [code, [mutateCfg, mutateFacts]] of Object.entries(cases)) {
    const cfg = goodCfg();
    const facts = goodFacts();
    if (mutateCfg) mutateCfg(cfg);
    if (mutateFacts) mutateFacts(facts);
    assert.deepEqual(livePreconditions(cfg, facts).failed, [code], code);
  }
});

test('live preconditions: the finer cases', () => {
  const unlimited = goodFacts();
  unlimited.key = { limitMicros: null, limitReset: 'daily' };
  assert.deepEqual(livePreconditions(goodCfg(), unlimited).failed, ['key_readable'], 'a key with no limit');
  const monthly = goodFacts();
  monthly.key = { limitMicros: 1, limitReset: 'monthly' };
  assert.deepEqual(livePreconditions(goodCfg(), monthly).failed, ['key_readable'], 'not a daily limit');
  const noReady = goodFacts();
  noReady.lastReadyAt = null;
  assert.deepEqual(livePreconditions(goodCfg(), noReady).failed, ['heartbeat']);
  const off = goodCfg();
  off.contentPolicy.enabled = false;
  assert.deepEqual(livePreconditions(off, goodFacts()).failed, ['policy']);
  const urls = goodCfg();
  urls.qq.apiBaseUrl = 'http://127.0.0.1:9';
  assert.deepEqual(livePreconditions(urls, { ...goodFacts(), env: { CLO_TEST_ROOT: dir } }).failed, [], 'allowed in test mode');
  const empty = goodCfg();
  empty.qq.allowedGroupIds = [];
  empty.qq.groups = {};
  assert.deepEqual(livePreconditions(empty, goodFacts()).failed.sort(), ['targets']);
});

const atUsd = (usd) => {
  const c = goodCfg();
  Object.assign(c.budget, { dailyUsd: usd, interjectUsd: usd, searchUsd: usd, namedUsd: usd, addressedUsd: usd, keyDailyLimitUsd: usd });
  return c;
};

test('key_limit: the declared limit must be the real one, and a limit below the local budget is fine', () => {
  const low = goodCfg();
  low.budget.keyDailyLimitUsd = 1.6;
  assert.deepEqual(livePreconditions(low, { ...goodFacts(), key: { limitMicros: 1600000, limitReset: 'daily' } }), { ok: true, failed: [] });
  assert.equal(validateBusinessConfig(low, { env: {} }).warnings.length, 0);
  for (const limitMicros of [1599999, 1600001, 3250000]) {
    assert.deepEqual(livePreconditions(low, { ...goodFacts(), key: { limitMicros, limitReset: 'daily' } }).failed, ['key_limit'], String(limitMicros));
  }
});

test('key_limit: compared in whole micros, since 2.01 * 1e6 falls just short of 2010000', () => {
  assert.deepEqual(livePreconditions(atUsd(2.01), { ...goodFacts(), key: { limitMicros: 2010000, limitReset: 'daily' } }).failed, []);
});

test('key_limit: only key_readable speaks when there is no daily limit to compare', () => {
  for (const key of [null, undefined, { limitMicros: null, limitReset: 'daily' }, { limitMicros: 1, limitReset: 'monthly' }]) {
    assert.deepEqual(livePreconditions(goodCfg(), { ...goodFacts(), key }).failed, ['key_readable'], JSON.stringify(key));
  }
});

test('key_limit: a config that declares no limit has nothing to compare', () => {
  const cfg = goodCfg();
  delete cfg.budget.keyDailyLimitUsd;
  assert.deepEqual(livePreconditions(cfg, goodFacts()).failed, []);
});

test('no daily_hold check (decision of 2026-12-21): a turn goes ahead while the day is below the line, so a hold above the daily budget refuses nothing', () => {
  for (const requiredHoldMicros of [undefined, 1, 2500000, 2500001, 99000000]) {
    assert.deepEqual(livePreconditions(goodCfg(), { ...goodFacts(), requiredHoldMicros }).failed, [], String(requiredHoldMicros));
  }
  // Control in the same run: the budget check still speaks.
  const zero = goodCfg();
  zero.budget = { dailyUsd: 0, interjectUsd: 0, searchUsd: 0, namedUsd: 0, addressedUsd: 0 };
  assert.deepEqual(livePreconditions(zero, { ...goodFacts(), requiredHoldMicros: 2500001 }).failed, ['budget']);
});

test('a hand edit while live: the budget and the content policy count as config problems', () => {
  assert.deepEqual(liveConfigProblems(goodCfg()), []);
  const cases = {
    budget: [
      (c) => { c.budget = { dailyUsd: 0, interjectUsd: 0, searchUsd: 0, namedUsd: 0, addressedUsd: 0 }; },
      (c) => { c.budget.interjectUsd = 2.4; },
      (c) => { delete c.budget; },
    ],
    policy: [
      (c) => { c.contentPolicy.enabled = false; },
      (c) => { delete c.contentPolicy; },
    ],
  };
  for (const [code, mutations] of Object.entries(cases)) {
    for (const mutate of mutations) {
      const cfg = goodCfg();
      mutate(cfg);
      assert.deepEqual(liveConfigProblems(cfg), [code], String(mutate));
      assert.deepEqual(livePreconditions(cfg, goodFacts()).failed, [code], String(mutate));
    }
  }
});

test('nothing passes on empty facts, and the shipped defaults are not ready for live: D3 is pending', () => {
  const r = livePreconditions(sample(), {});
  assert.equal(r.ok, false);
  for (const code of ['d3', 'q0', 'identity', 'key_readable', 'reconciled', 'heartbeat', 'policy', 'doctor']) {
    assert.ok(r.failed.includes(code), code);
  }
});

// Anthropic direct: a Key that cannot be read. The hard cap, the model check and the recorded rules replace the Key
// read, the Key limit and the reconciliation.
const anthropicCfg = () => {
  const c = goodCfg();
  c.runtime = 'own';
  c.providers = {
    openrouter: { kind: 'openrouter', keyEnv: 'CLO_CHAT_API_KEY' },
    anthropic: { kind: 'anthropic', keyEnv: 'CLO_ANTHROPIC_API_KEY', models: { primary: 'claude-opus-5-5', decision: 'claude-haiku-5-5' } },
  };
  c.activeProvider = 'anthropic';
  c.acks.provider = { name: 'anthropic', at: 'x' };
  c.acks.hardCap = { anthropic: { kind: 'workspace_monthly', usd: 20, prepaidNoReload: true, at: 'x' } };
  return c;
};
const anthropicFacts = () => ({ ...goodFacts(), key: null, reconciled: false, hardCapKeyMatches: true, keyValid: true, providerRulesRecorded: true, requiredHoldMicros: 180000 });
const flipped = { rulesRecorded: () => true };

test('live on Anthropic: with the attested cap, the model check and recorded rules, no Key read is required', () => {
  assert.deepEqual(validateBusinessConfig(anthropicCfg(), { env: {} }).errors, []);
  assert.deepEqual(livePreconditions(anthropicCfg(), anthropicFacts(), flipped), { ok: true, failed: [] });
  // The same facts on OpenRouter still need the Key read, its limit and the reconciliation.
  const or = anthropicCfg();
  or.activeProvider = 'openrouter';
  or.acks.provider.name = 'openrouter';
  assert.deepEqual(livePreconditions(or, anthropicFacts(), flipped).failed, ['key_readable', 'reconciled']);
});

test('live on Anthropic: provider_rules follows the registry record, and needs the fact as well', () => {
  // The registry as shipped records the rules for Anthropic; a record that says otherwise refuses whatever the facts say.
  assert.deepEqual(livePreconditions(anthropicCfg(), anthropicFacts()).failed, [], 'as shipped');
  assert.deepEqual(livePreconditions(anthropicCfg(), anthropicFacts(), { rulesRecorded: () => false }).failed, ['provider_rules']);
  // Once flipped, the fact is still needed: a caller that did not look refuses.
  for (const providerRulesRecorded of [false, undefined, 'true']) {
    assert.deepEqual(livePreconditions(anthropicCfg(), { ...anthropicFacts(), providerRulesRecorded }, flipped).failed, ['provider_rules'], String(providerRulesRecorded));
  }
  assert.deepEqual(livePreconditions(anthropicCfg(), anthropicFacts(), flipped).failed, [], 'positive control: flipped and true');
  // OpenRouter never checks it: its codes are as before.
  assert.deepEqual(livePreconditions(goodCfg(), goodFacts()).failed, []);
});

test('live on Anthropic: hard_cap needs the D2 ack, a cap above one hold, and the attested Key', () => {
  const cases = [
    (c) => { delete c.acks.hardCap; },
    (c) => { c.acks.hardCap = { openrouter: c.acks.hardCap.anthropic }; },
    (c) => { c.acks.hardCap.anthropic.prepaidNoReload = false; },
    (c) => { delete c.acks.hardCap.anthropic.prepaidNoReload; },
    (c) => { c.acks.hardCap.anthropic.kind = 'prepaid_no_reload'; },
    (c) => { c.acks.hardCap.anthropic.usd = 0; },
    (c) => { c.acks.hardCap.anthropic.usd = '20'; },
    (c) => { c.acks.hardCap.anthropic.usd = 0.17; },
  ];
  for (const mutate of cases) {
    const c = anthropicCfg();
    mutate(c);
    assert.deepEqual(livePreconditions(c, anthropicFacts(), flipped).failed, ['hard_cap'], String(mutate));
  }
  for (const hardCapKeyMatches of [false, undefined, 'yes']) {
    assert.deepEqual(livePreconditions(anthropicCfg(), { ...anthropicFacts(), hardCapKeyMatches }, flipped).failed, ['hard_cap'], String(hardCapKeyMatches));
  }
  const exact = anthropicCfg();
  exact.acks.hardCap.anthropic.usd = 0.18;
  assert.deepEqual(livePreconditions(exact, anthropicFacts(), flipped).failed, [], 'a cap of exactly one hold');
  assert.deepEqual(livePreconditions(exact, { ...anthropicFacts(), requiredHoldMicros: 180001 }, flipped).failed, ['hard_cap'], 'one micro above it');
});

test('live on Anthropic: key_valid needs the model check, and a config naming no provider fails on provider', () => {
  for (const keyValid of [false, undefined, 1]) {
    assert.deepEqual(livePreconditions(anthropicCfg(), { ...anthropicFacts(), keyValid }, flipped).failed, ['key_valid'], String(keyValid));
  }
  const stray = anthropicCfg();
  stray.apiProvider = { name: 'anthropic', kind: 'anthropic' };
  const r = livePreconditions(stray, anthropicFacts(), flipped);
  assert.equal(r.ok, false);
  assert.deepEqual(r.failed, ['provider']);
});

test('live: base_urls covers every provider entry', () => {
  const c = anthropicCfg();
  c.providers.anthropic.baseUrl = 'http://127.0.0.1:9';
  assert.deepEqual(livePreconditions(c, anthropicFacts(), flipped).failed, ['base_urls']);
  assert.deepEqual(livePreconditions(c, { ...anthropicFacts(), env: { CLO_TEST_ROOT: dir } }, flipped).failed, [], 'test mode');
});

test('runtime: own only, and left out it means own', () => {
  for (const bad of ['openclaw', 'gateway', 'OWN', '', 1, null, true]) {
    const c = sample();
    c.runtime = bad;
    assert.ok(errorsOf(c).includes('runtime'), String(bad));
  }
  for (const good of ['own', undefined]) {
    const c = sample();
    if (good === undefined) delete c.runtime;
    else c.runtime = good;
    assert.deepEqual(errorsOf(c), [], String(good));
  }
  const plain = sample();
  delete plain.runtime;
  assert.equal(buildEffective(plain, { paths, env: {} }).runtime, 'own');
  assert.equal(buildEffective({ ...sample(), runtime: 'own' }, { paths, env: {} }).runtime, 'own');
  assert.throws(() => buildEffective({ ...sample(), runtime: 'openclaw' }, { paths, env: {} }), /runtime/);
  assert.equal(runtimeOf(null), 'own');
  assert.equal(runtimeOf({}), 'own');
  assert.equal(runtimeOf({ runtime: 'own' }), 'own');
  assert.equal(runtimeOf({ runtime: 'openclaw' }), 'openclaw', 'control: a named runtime is read as named');
});

test('runtime "openclaw" is refused in Chinese with the way out; the fixed config keeps its mode, live included', () => {
  const msgOf = (c) => validateBusinessConfig(c, { env: {} }).errors.find((e) => e.path === 'runtime')?.message;
  const live = { ...sample(), mode: 'live', runtime: 'openclaw' };
  const said = msgOf(live);
  assert.ok(said, 'refused');
  for (const part of ['OpenClaw', '"own"', '删掉这一行', 'clo apply']) assert.ok(said.includes(part), part);
  assert.notEqual(msgOf({ ...sample(), runtime: 'gateway' }), said, 'another value gets the plain rule');
  assert.match(msgOf({ ...sample(), runtime: 'gateway' }), /只能写 "own"/);
  // Positive controls: changed to own, or the line deleted, the same live config validates and stays live.
  const own = { ...live, runtime: 'own' };
  assert.equal(msgOf(own), undefined);
  assert.equal(buildEffective(own, { paths, env: {} }).mode, 'live', 'not sent back to dry-run');
  const { runtime: _gone, ...unnamed } = live;
  assert.equal(msgOf(unnamed), undefined);
  assert.equal(buildEffective(unnamed, { paths, env: {} }).mode, 'live');
  assert.equal(buildEffective(unnamed, { paths, env: {} }).runtime, 'own');
});

test('gatewayPort and privacy.replaceSystemPrompt: accepted, ignored, named for doctor; the template carries neither', () => {
  const old = sample();
  assert.equal(old.gatewayPort, 18790, 'control: the older-shape fixture carries both');
  assert.equal(old.privacy.replaceSystemPrompt, true);
  assert.deepEqual(errorsOf(old), []);
  assert.equal(old.claudeModel.cacheRetention, 'short', 'control: the older-shape fixture carries claudeModel.cacheRetention too');
  assert.deepEqual(ignoredKeysIn(old), ['gatewayPort', 'privacy.replaceSystemPrompt', 'claudeModel.cacheRetention']);
  // Whatever privacy.replaceSystemPrompt holds, it is not checked any more, and nothing of it reaches the effective file.
  for (const v of [false, 'yes', 0, null]) assert.deepEqual(errorsOf({ ...sample(), privacy: { replaceSystemPrompt: v } }), [], String(v));
  const e = buildEffective(old, { paths, env: {} });
  assert.equal(Object.hasOwn(e, 'privacy'), false);
  assert.ok(!JSON.stringify(e).includes('replaceSystemPrompt'));
  assert.ok(!JSON.stringify(e).includes('gatewayPort'));
  // Left out, the config is just as valid, and nothing is named.
  const { gatewayPort: _p, privacy: _q, ...plain } = sample();
  plain.claudeModel = { ...plain.claudeModel };
  delete plain.claudeModel.cacheRetention;
  assert.deepEqual(errorsOf(plain), []);
  assert.deepEqual(ignoredKeysIn(plain), []);
  assert.deepEqual(ignoredKeysIn({ ...plain, privacy: {} }), [], 'an empty privacy block names nothing');
  assert.deepEqual(ignoredKeysIn({ ...plain, gatewayPort: 1 }), ['gatewayPort']);
  // Written, gatewayPort is still a port: clo start looks there for a Gateway an older build left.
  assert.ok(errorsOf({ ...plain, gatewayPort: 'x' }).includes('gatewayPort'));
  const tpl = JSON.parse(readFileSync(join(ROOT, 'config.example.json'), 'utf8'));
  assert.deepEqual(errorsOf(tpl), [], 'control: the template is a valid config');
  assert.deepEqual(ignoredKeysIn(tpl), []);
  assert.equal(Object.hasOwn(tpl, 'runtime'), false, 'the template names no runtime, which is own');
  assert.equal(Object.hasOwn(tpl.claudeModel, 'cacheRetention'), false, 'the template no longer carries claudeModel.cacheRetention');
  assert.equal(Object.hasOwn(tpl.claudeModel, 'contextTokens'), true, 'control: the rest of the claudeModel block is still there');
});

test('claudeModel.cacheRetention (owner, 2026-12-14): still accepted as short, still refused otherwise, named for doctor, and the effective file is the same with or without it', () => {
  const withKey = sample();
  assert.equal(withKey.claudeModel.cacheRetention, 'short', 'control: the fixture carries it');
  const without = sample();
  delete without.claudeModel.cacheRetention;
  assert.deepEqual(errorsOf(withKey), [], 'a config with it still applies');
  assert.deepEqual(errorsOf(without), []);
  assert.ok(ignoredKeysIn(withKey).includes('claudeModel.cacheRetention'));
  assert.ok(!ignoredKeysIn(without).includes('claudeModel.cacheRetention'));
  const bad = sample();
  bad.claudeModel.cacheRetention = 'long';
  assert.ok(errorsOf(bad).includes('claudeModel.cacheRetention'), 'validation is unchanged');
  // Requests and holds read the effective file; it is byte-for-byte the same either way.
  // One clock for both, so the two differ only by the key under test (generatedAt was a millisecond apart once in CI).
  const now = () => Date.parse('2026-12-14T00:00:00Z');
  const a = buildEffective(withKey, { paths, env: {}, now });
  const b = buildEffective(without, { paths, env: {}, now });
  assert.equal(a.models.primary.cacheRetention, 'short');
  assert.deepEqual(a, b);
});

test('the effective reader refuses a runtime it does not know, and reads a file that names none as own', () => {
  const sub = join(dir, 'eff-runtime');
  mkdirSync(sub, { recursive: true });
  const file = join(sub, 'effective.json');
  const read = createEffectiveReader(file);
  const eff = buildEffective({ ...sample(), runtime: 'own' }, { paths, env: {} });
  writeFileSync(file, JSON.stringify(eff));
  assert.equal(read().runtime, 'own', 'positive control');
  const { runtime: _r, ...before } = eff;
  writeFileSync(file, JSON.stringify(before));
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.equal(runtimeOf(read()), 'own', 'a file that names none still reads, as own');
  writeFileSync(file, JSON.stringify({ ...eff, runtime: 'something-else' }));
  utimesSync(file, new Date(), new Date(Date.now() + 10000));
  assert.equal(read(), null, 'an unknown runtime is no config');
});

test('follow-up: a boolean per group, and only a file with a group that has it on carries the switch', () => {
  const cfg = sample();
  const id = cfg.qq.allowedGroupIds[0];
  const build = () => buildEffective(cfg, { paths, modelsLock: null, now: () => 0 });
  const was = JSON.stringify(build());
  assert.equal(was.includes('followUp'), false);
  cfg.qq.groups[id].followUp = false;
  assert.equal(JSON.stringify(build()), was, 'off is the file as it was');
  cfg.qq.groups[id].followUp = true;
  assert.equal(validateBusinessConfig(cfg, { env: {} }).ok, true);
  const on = build();
  assert.equal(on.qq.groups[id].followUp, true);
  delete on.qq.groups[id].followUp;
  assert.equal(JSON.stringify(on), was, 'and nothing else changes');
  for (const bad of ['on', 1, null]) {
    cfg.qq.groups[id].followUp = bad;
    assert.deepEqual(errorsOf(cfg), [`qq.groups.${cfg.qq.groups[id].label}.followUp`], String(bad));
  }
});

test('tone: steady or playful per group, and only a file with a playful group carries it', () => {
  const cfg = sample();
  const id = cfg.qq.allowedGroupIds[0];
  const build = () => buildEffective(cfg, { paths, modelsLock: null, now: () => 0 });
  const was = JSON.stringify(build());
  assert.equal(was.includes('tone'), false);
  cfg.qq.groups[id].tone = 'steady';
  assert.equal(validateBusinessConfig(cfg, { env: {} }).ok, true);
  assert.equal(JSON.stringify(build()), was, 'steady is the file as it was');
  cfg.qq.groups[id].tone = 'playful';
  assert.equal(validateBusinessConfig(cfg, { env: {} }).ok, true);
  const on = build();
  assert.equal(on.qq.groups[id].tone, 'playful');
  for (const [other, g] of Object.entries(on.qq.groups)) if (other !== id) assert.equal(g.tone, 'steady');
  for (const g of Object.values(on.qq.groups)) delete g.tone;
  assert.equal(JSON.stringify(on), was, 'and nothing else changes');
  for (const bad of ['风趣', 'funny', true, null, '']) {
    cfg.qq.groups[id].tone = bad;
    assert.deepEqual(errorsOf(cfg), [`qq.groups.${cfg.qq.groups[id].label}.tone`], String(bad));
  }
});

test('pictures: a boolean per group; images.hosts only takes exact names under QQ\'s suffixes', () => {
  const cfg = sample();
  const [id] = Object.keys(cfg.qq.groups);
  assert.ok(id, 'positive control: the sample has a group');
  assert.equal(buildEffective(cfg, { paths, modelsLock: null }).images, undefined);
  cfg.qq.groups[id].images = true;
  cfg.images = { hosts: ['gchat.qpic.cn', 'multimedia2.nt.qq.com.cn'] };
  assert.deepEqual(errorsOf(cfg), []);
  assert.deepEqual(buildEffective(cfg, { paths, modelsLock: null }).images, { hosts: cfg.images.hosts });
  for (const hosts of ['gchat.qpic.cn', ['*.qpic.cn'], ['qq.com'], ['evil.example'], ['gchat.qpic.cn:8080'], ['https://gchat.qpic.cn'], Array(9).fill('gchat.qpic.cn')]) {
    assert.deepEqual(errorsOf({ ...cfg, images: { hosts } }), ['images.hosts'], JSON.stringify(hosts));
  }
  assert.deepEqual(errorsOf({ ...cfg, images: { host: [] } }), ['images.host']);
  assert.deepEqual(errorsOf({ ...cfg, images: [] }), ['images']);
  cfg.qq.groups[id].images = 'on';
  assert.equal(errorsOf(cfg).length, 1);
});

test('limits: what one person gets in an hour; optional, positive integers, nothing else in the block', () => {
  const cfg = sample();
  delete cfg.limits;
  const of = (c) => {
    const { perSenderAddressedPerHour, picturesPerSenderPerHour } = buildEffective(c, { paths, modelsLock: null }).limits;
    return [perSenderAddressedPerHour, picturesPerSenderPerHour];
  };
  assert.deepEqual(of(cfg), [20, 10], 'the defaults');
  cfg.limits = { repliesPerPersonPerHour: 3 };
  assert.deepEqual(errorsOf(cfg), []);
  assert.deepEqual(of(cfg), [3, 10]);
  cfg.limits = { repliesPerPersonPerHour: 500, picturesPerPersonPerHour: 1 };
  assert.deepEqual(errorsOf(cfg), [], 'no ceiling');
  assert.deepEqual(of(cfg), [500, 1]);
  for (const v of [0, -1, 1.5, '10', null]) {
    assert.deepEqual(errorsOf({ ...cfg, limits: { picturesPerPersonPerHour: v } }), ['limits.picturesPerPersonPerHour'], String(v));
    assert.deepEqual(errorsOf({ ...cfg, limits: { repliesPerPersonPerHour: v } }), ['limits.repliesPerPersonPerHour'], String(v));
  }
  assert.deepEqual(errorsOf({ ...cfg, limits: { perHour: 1 } }), ['limits.perHour']);
  assert.deepEqual(errorsOf({ ...cfg, limits: [] }), ['limits']);
});
