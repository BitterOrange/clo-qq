// Search, step 1: config, the effective file, the live checks and the env. Nothing here calls a network or reads a
// real .env. Each refusal has its accepted control in the same test.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildEffective, createEffectiveReader, liveConfigProblems, livePreconditions, OPENROUTER_BASE_URL, resolvePaths, validateBusinessConfig } from '../../src/clo-plugin/lib/core/config.js';
import {
  groupSearchOn, SEARCH_CEILINGS, SEARCH_CHILD_KEY, SEARCH_DEFAULTS, SEARCH_KEY_ENV, SEARCH_KEY_TAG, SEARCH_MODEL, SEARCH_RULES_RECORDED, searchOfEffective,
} from '../../src/clo-plugin/lib/core/providers/searchRegistry.js';
import { CliError } from '../../src/cli/common.mjs';
import { ensureGatewayEnvClean, ensureOwnEnvClean, gatewayEnv, gatewayEnvForCheck, modelKeyNames, ownEnv, ownEnvForCheck, requireSecrets } from '../../src/cli/lifecycle.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'clo-search-config-'));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const sample = () => JSON.parse(readFileSync(join(HERE, '..', 'fixtures', 'render', 'config.sample.json'), 'utf8'));
const paths = { repoRoot: 'C:\\repo', db: 'db', eventLog: 'log', systemPromptFile: 'sp' };
const errorsOf = (cfg, env = {}) => validateBusinessConfig(cfg, { env }).errors.map((e) => e.path);
const GROUP = 'FAKE_GROUP_A';
const ACK = { provider: 'openrouter-sonar', at: '2026-11-17T00:00:00.000Z' };

// Search off, on the own runtime: the control every case starts from.
const ownCfg = () => ({ ...sample(), runtime: 'own' });
// What `clo search enable` will write.
function searchOn(cfg = ownCfg()) {
  cfg.searchProvider = 'openrouter-sonar';
  cfg.acks = { ...cfg.acks, search: { ...ACK } };
  cfg.budget.searchKeyDailyLimitUsd = 0.5;
  return cfg;
}

test('search on is valid on the own runtime with its record and Key limit, and refused on the OpenClaw runtime', () => {
  assert.deepEqual(errorsOf(ownCfg()), [], 'control: off');
  assert.deepEqual(errorsOf(searchOn()), [], 'control: on, complete');
  const host = searchOn({ ...sample(), runtime: 'openclaw' });
  const v = validateBusinessConfig(host, { env: {} });
  assert.deepEqual(v.errors.map((e) => e.path), ['searchProvider']);
  assert.match(v.errors[0].message, /own runtime only; the OpenClaw runtime has no search in this build/);
  const implicit = searchOn(sample());
  assert.deepEqual(errorsOf(implicit), ['searchProvider'], 'a config with no runtime field is the OpenClaw runtime');
});

test('search on needs the console record and the Key limit; neither is guessed', () => {
  const cases = [
    ['acks.search', (c) => { delete c.acks.search; }],
    ['acks.search', (c) => { c.acks.search = { provider: 'none', at: ACK.at }; }],
    ['acks.search', (c) => { c.acks.search = { provider: 'openrouter-sonar' }; }],
    ['acks.search', (c) => { c.acks.search = 'yes'; }],
    ['budget.searchKeyDailyLimitUsd', (c) => { delete c.budget.searchKeyDailyLimitUsd; }],
    ['budget.searchKeyDailyLimitUsd', (c) => { c.budget.searchKeyDailyLimitUsd = 0; }],
    ['budget.searchKeyDailyLimitUsd', (c) => { c.budget.searchKeyDailyLimitUsd = '0.5'; }],
  ];
  for (const [path, mutate] of cases) {
    const cfg = searchOn();
    mutate(cfg);
    assert.deepEqual(errorsOf(cfg), [path], `${path}: ${JSON.stringify(cfg.acks.search ?? null)} / ${cfg.budget.searchKeyDailyLimitUsd}`);
  }
  // Off, the record and the limit are not needed, and a leftover record is harmless.
  const off = ownCfg();
  off.acks.search = { ...ACK };
  assert.deepEqual(errorsOf(off), []);
  // A limit that is set must be positive even with search off.
  off.budget.searchKeyDailyLimitUsd = -1;
  assert.deepEqual(errorsOf(off), ['budget.searchKeyDailyLimitUsd']);
});

test('searchProvider names only what this build knows', () => {
  for (const bad of ['perplexity', 'openrouter', '', null, true]) {
    const cfg = searchOn();
    cfg.searchProvider = bad;
    assert.ok(errorsOf(cfg).includes('searchProvider'), String(bad));
  }
  const missing = ownCfg();
  delete missing.searchProvider;
  assert.ok(errorsOf(missing).includes('searchProvider'), 'left out');
});

test('the limits can be lowered, never raised: at most 2 calls per answer and 10 a day', () => {
  const low = searchOn();
  low.search = { perAnswer: 1, perDay: 3, maxTokens: 300, resultMaxChars: 800, queryMaxChars: 40 };
  low.timeouts.searchMs = 10000;
  assert.deepEqual(errorsOf(low), [], 'control: lower values pass');
  const atCeiling = searchOn();
  atCeiling.search = Object.fromEntries(['perAnswer', 'perDay', 'maxTokens', 'resultMaxChars', 'queryMaxChars'].map((f) => [f, SEARCH_CEILINGS[f]]));
  atCeiling.timeouts.searchMs = SEARCH_CEILINGS.searchMs;
  assert.deepEqual(errorsOf(atCeiling), [], 'control: the ceilings themselves pass');
  assert.equal(SEARCH_CEILINGS.perAnswer, 2);
  assert.equal(SEARCH_CEILINGS.perDay, 10);
  for (const f of ['perAnswer', 'perDay', 'maxTokens', 'resultMaxChars', 'queryMaxChars']) {
    for (const bad of [SEARCH_CEILINGS[f] + 1, 0, -1, 1.5, '2', null]) {
      const cfg = searchOn();
      cfg.search = { [f]: bad };
      assert.deepEqual(errorsOf(cfg), [`search.${f}`], `${f}=${bad}`);
    }
  }
  for (const bad of [SEARCH_CEILINGS.searchMs + 1, 0, 1.5, '20000']) {
    const cfg = searchOn();
    cfg.timeouts.searchMs = bad;
    assert.deepEqual(errorsOf(cfg), ['timeouts.searchMs'], String(bad));
  }
  const unknown = searchOn();
  unknown.search = { perAnswer: 2, model: 'perplexity/sonar' };
  assert.deepEqual(errorsOf(unknown), ['search.model'], 'the model is not configurable');
  const notObj = searchOn();
  notObj.search = [];
  assert.deepEqual(errorsOf(notObj), ['search']);
});

test('search.baseUrl only in test mode, on loopback, and live refuses it outside test mode', () => {
  const cfg = searchOn();
  cfg.search = { baseUrl: 'http://127.0.0.1:9' };
  assert.deepEqual(errorsOf(cfg, { CLO_TEST_ROOT: dir }), [], 'control: test mode, loopback');
  assert.deepEqual(errorsOf(cfg), ['search.baseUrl'], 'not in test mode');
  cfg.search.baseUrl = 'https://openrouter.ai/api/v1';
  assert.deepEqual(errorsOf(cfg, { CLO_TEST_ROOT: dir }), ['search.baseUrl'], 'not loopback');
});

test('the per-group switch is a boolean; on with search off globally it only warns', () => {
  const cfg = searchOn();
  cfg.qq.groups[GROUP].search = true;
  const on = validateBusinessConfig(cfg, { env: {} });
  assert.deepEqual(on.errors, []);
  assert.ok(!on.warnings.some((w) => w.path.endsWith('.search')), 'control: no warning with search on');
  const off = ownCfg();
  off.qq.groups[GROUP].search = true;
  const v = validateBusinessConfig(off, { env: {} });
  assert.deepEqual(v.errors, []);
  assert.ok(v.warnings.some((w) => w.path === 'qq.groups.测试群.search' && /不起作用/.test(w.message)));
  off.qq.groups[GROUP].search = 'yes';
  assert.deepEqual(errorsOf(off), ['qq.groups.测试群.search']);
});

test('effective: no search field at all while off, so every file written with it off stays as it was', () => {
  const before = buildEffective(sample(), { paths, env: {}, now: () => 0 });
  const offOwn = buildEffective(ownCfg(), { paths, env: {}, now: () => 0 });
  const withTunables = ownCfg();
  withTunables.search = { perAnswer: 1 };
  withTunables.timeouts.searchMs = 10000;
  withTunables.budget.searchKeyDailyLimitUsd = 0.5;
  withTunables.qq.groups[GROUP].search = true;
  const tuned = buildEffective(withTunables, { paths, env: {}, now: () => 0 });
  assert.deepEqual(tuned, offOwn, 'tunables and switches left behind change nothing while off');
  for (const e of [before, offOwn]) {
    assert.equal('search' in e, false);
    assert.equal('searchKeyDailyLimitUsd' in e.budget, false);
    assert.equal('search' in e.qq.groups[GROUP], false);
    assert.deepEqual(e.timeouts, { decisionMs: 8000, turnSeconds: 90 });
    assert.equal(searchOfEffective(e), null);
    assert.equal(groupSearchOn(e, GROUP), false);
  }
  // Positive control: on, the block is there.
  assert.notEqual(searchOfEffective(buildEffective(searchOn(), { paths, env: {}, now: () => 0 })), null);
});

test('effective: on, the block has the one model, the defaults, the Key limit and each group\'s switch', () => {
  const cfg = searchOn();
  cfg.qq.groups.FAKE_GROUP_B = { label: '另一个群', interject: false, nameMention: false, noticeGiven: false };
  cfg.qq.allowedGroupIds.push('FAKE_GROUP_B');
  cfg.qq.owner.groupMember.FAKE_GROUP_B = ['FAKE_OWNER_B'];
  cfg.qq.groups[GROUP].search = true;
  const e = buildEffective(cfg, { paths, env: {}, now: () => 0 });
  assert.deepEqual(e.search, {
    provider: 'openrouter-sonar', model: SEARCH_MODEL['openrouter-sonar'], baseUrl: OPENROUTER_BASE_URL,
    perAnswer: 2, perDay: 10, maxTokens: SEARCH_DEFAULTS.maxTokens, resultMaxChars: SEARCH_DEFAULTS.resultMaxChars, queryMaxChars: 80, searchMs: SEARCH_DEFAULTS.searchMs,
    price: null,
  });
  assert.equal(e.search.model, 'perplexity/sonar-pro');
  assert.equal(e.budget.searchKeyDailyLimitUsd, 0.5);
  assert.equal(e.qq.groups[GROUP].search, true);
  assert.equal(e.qq.groups.FAKE_GROUP_B.search, false, 'a group without the switch is off');
  assert.equal(groupSearchOn(e, GROUP), true);
  assert.equal(groupSearchOn(e, 'FAKE_GROUP_B'), false, 'control: the other group');
  assert.deepEqual(e.timeouts, { decisionMs: 8000, turnSeconds: 90 }, 'the search timeout lives in the search block');
  assert.equal(JSON.stringify(e).includes('CLO_SEARCH'), false, 'no Key name or value in the file');

  // Lowered limits and the test-mode address reach it; with an OpenRouter test address and no search one, search follows it.
  const tuned = searchOn();
  tuned.search = { perAnswer: 1, perDay: 4, baseUrl: 'http://127.0.0.1:7' };
  tuned.timeouts.searchMs = 9000;
  const t = buildEffective(tuned, { paths, env: { CLO_TEST_ROOT: dir }, now: () => 0 });
  assert.equal(t.search.perAnswer, 1);
  assert.equal(t.search.perDay, 4);
  assert.equal(t.search.searchMs, 9000);
  assert.equal(t.search.baseUrl, 'http://127.0.0.1:7');
  const viaOr = searchOn();
  viaOr.openrouter = { baseUrl: 'http://127.0.0.1:8' };
  assert.equal(buildEffective(viaOr, { paths, env: { CLO_TEST_ROOT: dir }, now: () => 0 }).search.baseUrl, 'http://127.0.0.1:8');
});

test('effective: the search price comes from a lock of the search model only, and only while search is on', () => {
  const LOCK = { id: 'perplexity/sonar-pro', price: { inputPerM: 3, outputPerM: 15, requestUsd: 0.005 } };
  const locked = buildEffective(searchOn(), { paths, env: {}, now: () => 0, searchLock: LOCK });
  assert.deepEqual(locked.search.price, LOCK.price, 'control: a lock of the search model is the price');
  assert.notEqual(locked.search.price, LOCK.price, 'a copy, not the lock object');
  for (const bad of [
    { ...LOCK, id: 'perplexity/sonar' },
    { ...LOCK, price: { ...LOCK.price, inputPerM: 0 } },
    { ...LOCK, price: { ...LOCK.price, requestUsd: -1 } },
    { ...LOCK, price: { inputPerM: 3, outputPerM: 15 } },
    null,
  ]) {
    assert.equal(buildEffective(searchOn(), { paths, env: {}, now: () => 0, searchLock: bad }).search.price, null, JSON.stringify(bad));
  }
  const off = buildEffective(ownCfg(), { paths, env: {}, now: () => 0, searchLock: LOCK });
  assert.equal('search' in off, false, 'off: no block, lock or not');
});

test('the effective reader refuses a search block it does not know, or one on the OpenClaw runtime', () => {
  const sub = join(dir, 'eff');
  mkdirSync(sub, { recursive: true });
  const file = join(sub, 'effective.json');
  const read = createEffectiveReader(file);
  const good = buildEffective(searchOn(), { paths, env: {}, now: () => 0 });
  let tick = 0;
  const write = (obj) => {
    writeFileSync(file, JSON.stringify(obj));
    tick += 10;
    utimesSync(file, new Date(), new Date(Date.now() + tick * 1000));
  };
  write(good);
  assert.equal(read()?.search?.provider, 'openrouter-sonar', 'control: a good file reads');
  write({ ...good, search: { ...good.search, provider: 'perplexity' } });
  assert.equal(read(), null, 'unknown provider');
  write({ ...good, search: { ...good.search, provider: 'none' } });
  assert.equal(read(), null, 'a block that says off is not a shape this build writes');
  write({ ...good, runtime: 'openclaw' });
  assert.equal(read(), null, 'search on the OpenClaw runtime');
  write({ ...good, search: 'on' });
  assert.equal(read(), null, 'not an object');
  write({ ...good, search: { ...good.search, price: { inputPerM: 3, outputPerM: 15, requestUsd: 0.005 } } });
  assert.deepEqual(read()?.search?.price, { inputPerM: 3, outputPerM: 15, requestUsd: 0.005 }, 'control: a locked price reads');
  write({ ...good, search: { ...good.search, price: { inputPerM: 3, outputPerM: 15 } } });
  assert.equal(read(), null, 'a price without its per-call fee');
  write({ ...good, search: { ...good.search, price: { inputPerM: 0, outputPerM: 15, requestUsd: 0 } } });
  assert.equal(read(), null, 'a free token price');
  const { search, ...off } = good;
  assert.ok(search);
  write(off);
  assert.equal(read()?.mode, 'dry-run', 'control: without the block it reads again');
});

// The live facts that pass everything else (as config.test.mjs), on the own runtime.
const NOW = 1000000;
const goodFacts = () => ({ now: NOW, key: { limitMicros: 3250000, limitReset: 'daily' }, reconciled: true, heartbeatAt: NOW - 30000, lastReadyAt: NOW - 60000, gatewayKeyMatches: true, policyOk: true, doctorOk: true, paidPaused: null, env: {} });
const liveReady = (cfg) => {
  cfg.qq.groups[GROUP].noticeGiven = true;
  cfg.acks = { ...cfg.acks, q0Recorded: true, d3: 'a', identityConfirmedAppId: 'FAKE-APP-ID' };
  return cfg;
};

// What gatherLiveFacts finds with search on and everything in order: the record, the lock, a Key of its own held by the
// process, and that Key's daily limit equal to budget.searchKeyDailyLimitUsd (0.5) and above one hold.
const searchFacts = () => ({ searchAckMatches: true, searchLocked: true, searchHoldMicros: 26000, searchKeyOk: true, searchProcessKeyMatches: true, searchKey: { limitMicros: 500000, limitReset: 'daily', usageDailyMicros: 0 } });

test('live with search on depends on the recorded search rules: recorded in this build, refused without them', () => {
  assert.equal(SEARCH_RULES_RECORDED['openrouter-sonar'], true, 'recorded on 2026-12-02, after the paid probe and the user\'s decision');
  assert.deepEqual(livePreconditions(liveReady(ownCfg()), goodFacts()).failed, [], 'control: off, live passes');
  const on = liveReady(searchOn());
  assert.deepEqual(livePreconditions(on, { ...goodFacts(), ...searchFacts() }).failed, [], 'recorded: it passes');
  assert.deepEqual(livePreconditions(on, { ...goodFacts(), ...searchFacts() }, { searchRules: () => false }).failed, ['search_rules'], 'the gate still bites when the rules are not recorded');
  // The part a hand edit can break while live no longer names the rules.
  assert.deepEqual(liveConfigProblems(liveReady(ownCfg())), []);
  assert.deepEqual(liveConfigProblems(on), []);
});

test('live: base_urls covers the search address', () => {
  const cfg = liveReady(searchOn());
  cfg.search = { baseUrl: 'http://127.0.0.1:9' };
  const rules = { searchRules: () => true };
  assert.deepEqual(livePreconditions(cfg, { ...goodFacts(), ...searchFacts() }, rules).failed, ['base_urls']);
  assert.deepEqual(livePreconditions(cfg, { ...goodFacts(), ...searchFacts(), env: { CLO_TEST_ROOT: dir } }, rules).failed, [], 'control: test mode');
});

test('live with search on: each search fact alone refuses with its own code; all of them pass (control)', () => {
  const on = liveReady(searchOn());
  const rules = { searchRules: () => true };
  const facts = (over) => ({ ...goodFacts(), ...searchFacts(), ...over });
  assert.deepEqual(livePreconditions(on, facts({}), rules).failed, [], 'control');
  const cases = [
    ['search_ack', { searchAckMatches: false }],
    ['search_lock', { searchLocked: false }],
    ['search_key', { searchKeyOk: false }],
    ['search_process_key', { searchProcessKeyMatches: false }],
    ['search_key_limit', { searchKey: null }],
    ['search_key_limit', { searchKey: { limitMicros: 500000, limitReset: 'monthly', usageDailyMicros: 0 } }],
    ['search_key_limit', { searchKey: { limitMicros: 400000, limitReset: 'daily', usageDailyMicros: 0 } }],
    ['search_key_limit', { searchHoldMicros: 600000 }],
    ['search_key_limit', { searchHoldMicros: null }],
  ];
  for (const [code, over] of cases) assert.deepEqual(livePreconditions(on, facts(over), rules).failed, [code], JSON.stringify(over));
  // The same facts with search off are not looked at.
  assert.deepEqual(livePreconditions(liveReady(ownCfg()), { ...goodFacts(), searchAckMatches: false, searchKey: null }).failed, []);
  // On the OpenClaw runtime validation refuses search already; the live check says so too.
  assert.deepEqual(livePreconditions({ ...on, runtime: 'openclaw' }, facts({}), rules).failed, ['search_runtime']);
});

// --- The env: the search Key reaches the bot alone, under its child name, and only with search on. ---

const envPaths = resolvePaths({ CLO_TEST_ROOT: join(dir, 'env root') });
const parent = { CLO_TEST_ROOT: join(dir, 'env root'), SystemRoot: 'C:\\Windows', CLO_SEARCH_API_KEY: 'PARENT', CLO_SEARCH_KEY: 'PARENT', PERPLEXITY_API_KEY: 'PARENT' };
const SECRETS = { CLO_QQ_APP_ID: 'FAKE-APP-ID', CLO_QQ_APP_SECRET: 'FAKE-SECRET', CLO_CHAT_API_KEY: 'FAKE-CHAT-KEY', CLO_ANTHROPIC_API_KEY: 'FAKE-ANTHROPIC-KEY', CLO_SEARCH_API_KEY: 'FAKE-SEARCH-KEY' };

test('ownEnv passes the search Key as CLO_SEARCH_KEY only with search on, on either chat kind', () => {
  assert.equal(SEARCH_KEY_ENV, 'CLO_SEARCH_API_KEY');
  assert.equal(SEARCH_CHILD_KEY, 'CLO_SEARCH_KEY');
  for (const kind of ['openrouter', 'anthropic']) {
    const off = ownEnv(envPaths, parent, { secrets: SECRETS, kind });
    assert.equal(off[SEARCH_CHILD_KEY], undefined, `${kind}: off, no search Key, not even the parent's`);
    assert.ok(!Object.values(off).includes('FAKE-SEARCH-KEY'), `${kind}: the value is nowhere`);
    const on = ownEnv(envPaths, parent, { secrets: SECRETS, kind, search: 'openrouter-sonar' });
    assert.equal(on[SEARCH_CHILD_KEY], 'FAKE-SEARCH-KEY', `${kind}: on, it is there`);
    assert.equal(on.CLO_SEARCH_API_KEY, undefined, `${kind}: never under the .env name`);
    assert.equal(on.PERPLEXITY_API_KEY, undefined);
    assert.deepEqual(ensureOwnEnvClean(on), [], `${kind}: the bot env is clean with it`);
    assert.equal(modelKeyNames(on).length, 1, `${kind}: still exactly one model Key; the search Key is not one`);
    // The rest of the env is the same as with search off.
    const { [SEARCH_CHILD_KEY]: added, [SEARCH_KEY_TAG]: tag, ...rest } = on;
    assert.ok(added);
    assert.equal(tag, 'openrouter-sonar', `${kind}: the Key comes with the name of the provider it belongs to`);
    assert.equal(off[SEARCH_KEY_TAG], undefined, `${kind}: and no name without a Key`);
    assert.deepEqual(rest, off, `${kind}: nothing else changes`);
  }
  // On, but no search Key in .env: nothing stands in for it.
  const { CLO_SEARCH_API_KEY: _, ...noSearch } = SECRETS;
  assert.equal(ownEnv(envPaths, parent, { secrets: noSearch, search: 'openrouter-sonar' })[SEARCH_CHILD_KEY], undefined);
  assert.equal(ownEnvForCheck(envPaths, parent, { search: 'openrouter-sonar' })[SEARCH_CHILD_KEY], 'check-only:CLO_SEARCH_API_KEY', 'control: the check env has the name when on');
  assert.equal(ownEnvForCheck(envPaths, parent)[SEARCH_CHILD_KEY], undefined, 'and not when off');
});

test('ownEnv hands over only the Key of the search provider named, with its name, and nothing for anything else', () => {
  const both = { ...SECRETS, CLO_SEARCH_PERPLEXITY_API_KEY: 'FAKE-PPLX-KEY' };
  for (const kind of ['openrouter', 'anthropic']) {
    const sonar = ownEnv(envPaths, parent, { secrets: both, kind, search: 'openrouter-sonar' });
    assert.equal(sonar[SEARCH_CHILD_KEY], 'FAKE-SEARCH-KEY', `${kind}: Sonar gets the OpenRouter search Key`);
    assert.equal(sonar[SEARCH_KEY_TAG], 'openrouter-sonar');
    assert.ok(!Object.values(sonar).includes('FAKE-PPLX-KEY'), `${kind}: and the Perplexity Key is nowhere in it`);
    const px = ownEnv(envPaths, parent, { secrets: both, kind, search: 'perplexity-search' });
    assert.equal(px[SEARCH_CHILD_KEY], 'FAKE-PPLX-KEY', `${kind}: the Search API gets the Perplexity Key`);
    assert.equal(px[SEARCH_KEY_TAG], 'perplexity-search');
    assert.ok(!Object.values(px).includes('FAKE-SEARCH-KEY'), `${kind}: and the OpenRouter search Key is nowhere in it`);
    for (const k of ['CLO_SEARCH_PERPLEXITY_API_KEY', 'CLO_TEST_PERPLEXITY_API_KEY', 'CLO_SEARCH_API_KEY']) assert.equal(px[k], undefined, `${kind}: ${k} never under its .env name`);
    assert.deepEqual(ensureOwnEnvClean(px), [], `${kind}: the bot env is clean with it`);
    assert.equal(modelKeyNames(px).length, 1, `${kind}: still exactly one model Key`);
    // And it is that kind's Key, with either search provider.
    const [modelName, modelValue] = kind === 'anthropic' ? ['CLO_PROVIDER_API_KEY', 'FAKE-ANTHROPIC-KEY'] : ['OPENROUTER_API_KEY', 'FAKE-CHAT-KEY'];
    for (const [label, e] of [['perplexity-search', px], ['openrouter-sonar', sonar]]) {
      assert.deepEqual(modelKeyNames(e), [modelName], `${kind} with ${label}: the model Key is ${modelName}`);
      assert.equal(e[modelName], modelValue, `${kind} with ${label}`);
      const other = kind === 'anthropic' ? 'FAKE-CHAT-KEY' : 'FAKE-ANTHROPIC-KEY';
      assert.ok(!Object.values(e).includes(other), `${kind} with ${label}: the other kind's Key is nowhere`);
    }
    // Anything that is not a search provider's name hands over nothing: a bare true, off, an unknown name.
    for (const search of [true, false, 'none', 'perplexity', undefined, null, {}]) {
      const none = ownEnv(envPaths, parent, { secrets: both, kind, search });
      assert.equal(none[SEARCH_CHILD_KEY], undefined, `${kind}: ${String(search)} gets no Key`);
      assert.equal(none[SEARCH_KEY_TAG], undefined, `${kind}: ${String(search)} gets no name`);
      assert.ok(!Object.values(none).includes('FAKE-PPLX-KEY') && !Object.values(none).includes('FAKE-SEARCH-KEY'));
    }
  }
  // A search Key that is also another value read from .env is not handed over, in any mode: it would be spent or sent
  // where it does not belong. Control: the same secrets with a Key of its own pass it (above).
  for (const [name, why] of [['CLO_CHAT_API_KEY', 'the chat Key'], ['CLO_ANTHROPIC_API_KEY', 'the Anthropic Key'], ['CLO_SEARCH_API_KEY', 'the other search Key']]) {
    const shared = ownEnv(envPaths, parent, { secrets: { ...both, CLO_SEARCH_PERPLEXITY_API_KEY: both[name] }, search: 'perplexity-search' });
    assert.equal(shared[SEARCH_CHILD_KEY], undefined, `equal to ${why}`);
    assert.equal(shared[SEARCH_KEY_TAG], undefined, `equal to ${why}: no name either`);
  }
  assert.equal(ownEnv(envPaths, parent, { secrets: { ...both, CLO_SEARCH_API_KEY: 'FAKE-PPLX-KEY' }, search: 'openrouter-sonar' })[SEARCH_CHILD_KEY], undefined, 'the same holds for Sonar');
  // The check env has each provider's name when on, told apart, and the env is clean.
  const check = ownEnvForCheck(envPaths, parent, { search: 'perplexity-search' });
  assert.equal(check[SEARCH_CHILD_KEY], 'check-only:CLO_SEARCH_PERPLEXITY_API_KEY');
  assert.equal(check[SEARCH_KEY_TAG], 'perplexity-search');
  // Neither new .env name may sit in a child env; the Gateway also refuses the provider name.
  assert.deepEqual(ensureOwnEnvClean({ CLO_SEARCH_PERPLEXITY_API_KEY: 'x', CLO_TEST_PERPLEXITY_API_KEY: 'x', PATH: 'x' }).sort(), ['CLO_SEARCH_PERPLEXITY_API_KEY', 'CLO_TEST_PERPLEXITY_API_KEY']);
  assert.deepEqual(ensureGatewayEnvClean({ CLO_SEARCH_PERPLEXITY_API_KEY: 'x', CLO_TEST_PERPLEXITY_API_KEY: 'x', [SEARCH_KEY_TAG]: 'perplexity-search', PATH: 'x' }).sort(), ['CLO_SEARCH_KEY_PROVIDER', 'CLO_SEARCH_PERPLEXITY_API_KEY', 'CLO_TEST_PERPLEXITY_API_KEY']);
  const host = gatewayEnv(envPaths, parent, { secrets: both, token: 'T' });
  assert.equal(host.OPENROUTER_API_KEY, 'FAKE-CHAT-KEY', 'control: the chat Key passes to the Gateway');
  assert.ok(!Object.values(host).includes('FAKE-PPLX-KEY'), 'the Gateway never gets the Perplexity Key');
});

test('requireSecrets in live asks only for the Key of the search provider in use, and refuses one shared with another Key', () => {
  const base = { CLO_QQ_APP_ID: 'FAKE-APP-ID', CLO_QQ_APP_SECRET: 'FAKE-SECRET', CLO_CHAT_API_KEY: 'FAKE-CHAT-KEY' };
  const px = { ...searchOn(), mode: 'live', searchProvider: 'perplexity-search' };
  assert.throws(() => requireSecrets(px, { ...base, CLO_SEARCH_API_KEY: 'FAKE-SEARCH-KEY' }), /缺少：CLO_SEARCH_PERPLEXITY_API_KEY/, 'the OpenRouter search Key does not stand in');
  assert.doesNotThrow(() => requireSecrets(px, { ...base, CLO_SEARCH_PERPLEXITY_API_KEY: 'FAKE-PPLX-KEY' }), 'control: its own Key, and the other provider\'s is not asked for');
  for (const name of ['CLO_CHAT_API_KEY', 'CLO_SEARCH_API_KEY', 'CLO_ANTHROPIC_API_KEY']) {
    let caught;
    try {
      requireSecrets(px, { ...base, CLO_SEARCH_API_KEY: 'FAKE-SEARCH-KEY', CLO_ANTHROPIC_API_KEY: 'FAKE-ANTHROPIC-KEY', [name]: 'SAME-VALUE', CLO_SEARCH_PERPLEXITY_API_KEY: 'SAME-VALUE' });
    } catch (e) {
      caught = e;
    }
    assert.ok(caught instanceof CliError, name);
    assert.match(caught.message, new RegExp(`CLO_SEARCH_PERPLEXITY_API_KEY 和 ${name} 是同一个 Key`));
    assert.ok(!caught.message.includes('SAME-VALUE'), 'names only');
  }
  // Sonar in live does not need the Perplexity Key. Control: it does need its own.
  const sonar = { ...searchOn(), mode: 'live' };
  assert.doesNotThrow(() => requireSecrets(sonar, { ...base, CLO_SEARCH_API_KEY: 'FAKE-SEARCH-KEY' }));
  assert.throws(() => requireSecrets(sonar, { ...base, CLO_SEARCH_PERPLEXITY_API_KEY: 'FAKE-PPLX-KEY' }), /缺少：CLO_SEARCH_API_KEY/);
  // Dry-run asks for neither.
  assert.doesNotThrow(() => requireSecrets({ ...px, mode: 'dry-run' }, base));
});

test('the Gateway never gets the search Key under any name, and its check refuses the child name', () => {
  const host = gatewayEnv(envPaths, parent, { secrets: SECRETS, token: 'T' });
  assert.equal(host.OPENROUTER_API_KEY, 'FAKE-CHAT-KEY', 'control: the chat Key passes');
  for (const k of ['CLO_SEARCH_API_KEY', SEARCH_CHILD_KEY, 'PERPLEXITY_API_KEY']) assert.equal(host[k], undefined, k);
  assert.ok(!Object.values(host).includes('FAKE-SEARCH-KEY'));
  assert.deepEqual(ensureGatewayEnvClean(gatewayEnvForCheck(envPaths, parent)), [], 'control: the real Gateway env is clean');
  assert.deepEqual(ensureGatewayEnvClean({ ...host, [SEARCH_CHILD_KEY]: 'x' }), [SEARCH_CHILD_KEY]);
  assert.deepEqual(ensureGatewayEnvClean({ ...host, [SEARCH_KEY_TAG]: 'openrouter-sonar' }), [SEARCH_KEY_TAG], 'nor the name that goes with it');
  assert.deepEqual(ensureGatewayEnvClean({ ...host, CLO_SEARCH_API_KEY: 'x' }), ['CLO_SEARCH_API_KEY']);
  assert.deepEqual(ensureOwnEnvClean({ CLO_SEARCH_API_KEY: 'x' }), ['CLO_SEARCH_API_KEY'], 'the .env name never reaches the bot either');
});

test('requireSecrets in live with search on asks for a search Key of its own', () => {
  const live = { ...searchOn(), mode: 'live' };
  const base = { CLO_QQ_APP_ID: 'FAKE-APP-ID', CLO_QQ_APP_SECRET: 'FAKE-SECRET', CLO_CHAT_API_KEY: 'FAKE-CHAT-KEY' };
  assert.throws(() => requireSecrets(live, base), /缺少：CLO_SEARCH_API_KEY/);
  assert.doesNotThrow(() => requireSecrets(live, { ...base, CLO_SEARCH_API_KEY: 'FAKE-SEARCH-KEY' }), 'control: its own Key');
  let caught;
  try {
    requireSecrets(live, { ...base, CLO_SEARCH_API_KEY: 'FAKE-CHAT-KEY' });
  } catch (e) {
    caught = e;
  }
  assert.ok(caught instanceof CliError);
  assert.match(caught.message, /CLO_SEARCH_API_KEY 和 CLO_CHAT_API_KEY 是同一个 Key/);
  assert.ok(!caught.message.includes('FAKE-CHAT-KEY'), 'no value in the message');
  assert.doesNotThrow(() => requireSecrets({ ...live, mode: 'dry-run' }, base), 'dry-run spends nothing');
  assert.doesNotThrow(() => requireSecrets({ ...ownCfg(), mode: 'live' }, base), 'control: search off needs no search Key');
});

// --- The second provider, Perplexity's Search API (docs/search-contract.md, "Second provider"). Offline only. ---
const PX = 'perplexity-search';
const PX_HOST = 'https://api.perplexity.ai';
const PX_MOCK = 'http://127.0.0.1:7';
const CAP = { kind: 'prepaid_balance', usd: 20, prepaidNoReload: true, at: '2026-12-03T00:00:00.000Z' };
// What `clo search enable` and `clo ack search-cap` will write for it. No Key limit: its cap is the declared balance.
function pxOn(cfg = ownCfg()) {
  cfg.searchProvider = PX;
  cfg.acks = { ...cfg.acks, search: { provider: PX, at: ACK.at }, searchCap: { [PX]: { ...CAP } } };
  return cfg;
}
const TEST_ENV = { CLO_TEST_ROOT: dir };
const pxMock = (cfg = pxOn()) => {
  cfg.search = { ...cfg.search, baseUrl: PX_MOCK };
  return cfg;
};

test('perplexity-search: valid with its record and no Key limit; the base is its own host, or loopback in test mode only', () => {
  assert.deepEqual(errorsOf(pxOn()), [], 'control: on, no searchKeyDailyLimitUsd needed');
  assert.deepEqual(errorsOf(searchOn()), [], 'control: Sonar as before');
  const noLimit = searchOn();
  delete noLimit.budget.searchKeyDailyLimitUsd;
  assert.deepEqual(errorsOf(noLimit), ['budget.searchKeyDailyLimitUsd'], 'Sonar still needs its Key limit');
  // The record must name this provider: Sonar's record does not turn this one on, nor the reverse.
  const wrongAck = pxOn();
  wrongAck.acks.search = { ...ACK };
  assert.deepEqual(errorsOf(wrongAck), ['acks.search']);
  const reverse = searchOn();
  reverse.acks.search = { provider: PX, at: ACK.at };
  assert.deepEqual(errorsOf(reverse), ['acks.search']);
  assert.deepEqual(errorsOf({ ...pxOn(), runtime: 'openclaw' }), ['searchProvider'], 'the own runtime only');
  // The base.
  const own = pxOn();
  own.search = { baseUrl: PX_HOST };
  assert.deepEqual(errorsOf(own), [], 'its own host may be written out');
  for (const bad of ['https://api.perplexity.ai/', 'https://openrouter.ai/api/v1', 'https://example.com', PX_MOCK]) {
    const c = pxOn();
    c.search = { baseUrl: bad };
    assert.deepEqual(errorsOf(c), ['search.baseUrl'], bad);
  }
  assert.deepEqual(errorsOf(pxMock(), TEST_ENV), [], 'control: loopback in test mode');
  // In test mode the mock has to be named, so no test can reach the real host by default.
  assert.deepEqual(errorsOf(pxOn(), TEST_ENV), ['search.baseUrl']);
  assert.deepEqual(errorsOf(own, TEST_ENV), ['search.baseUrl']);
  // Sonar may not be pointed at the other provider's host.
  const sonarAtPx = searchOn();
  sonarAtPx.search = { baseUrl: PX_HOST };
  assert.deepEqual(errorsOf(sonarAtPx), ['search.baseUrl']);
});

test('acks.searchCap: only a provider with an attested cap, and only an object; its content is the live check\'s business', () => {
  assert.deepEqual(errorsOf(pxOn()), [], 'control');
  const forSonar = pxOn();
  forSonar.acks.searchCap = { 'openrouter-sonar': { ...CAP } };
  assert.deepEqual(errorsOf(forSonar), ['acks.searchCap.openrouter-sonar']);
  const notObj = pxOn();
  notObj.acks.searchCap = { [PX]: true };
  assert.deepEqual(errorsOf(notObj), [`acks.searchCap.${PX}`]);
  const list = pxOn();
  list.acks.searchCap = [];
  assert.deepEqual(errorsOf(list), ['acks.searchCap']);
  // Without the declaration the config is still valid (dry-run needs none); live refuses it.
  const none = pxOn();
  delete none.acks.searchCap;
  assert.deepEqual(errorsOf(none), []);
  // The declaration may stay in the file while Sonar is the provider.
  const kept = searchOn();
  kept.acks.searchCap = { [PX]: { ...CAP } };
  assert.deepEqual(errorsOf(kept), []);
});

test('effective on perplexity-search: no model, its own base, no maxTokens, one price per request, the declared cap, and no Key limit', () => {
  const LOCK = { id: 'perplexity-search-api', price: { requestUsd: 0.005 } };
  const cfg = pxOn();
  cfg.qq.groups[GROUP].search = true;
  const e = buildEffective(cfg, { paths, env: {}, now: () => 0, searchLock: LOCK });
  assert.deepEqual(e.search, {
    provider: PX, model: null, baseUrl: PX_HOST, perAnswer: 2, perDay: 10, resultMaxChars: SEARCH_DEFAULTS.resultMaxChars, queryMaxChars: 80,
    searchMs: SEARCH_DEFAULTS.searchMs, price: { requestUsd: 0.005 }, hardCap: { ...CAP },
  });
  assert.equal('searchKeyDailyLimitUsd' in e.budget, false);
  assert.equal(e.qq.groups[GROUP].search, true);
  assert.equal(JSON.stringify(e).includes('CLO_SEARCH'), false, 'no Key name or value in the file');
  // A stale Sonar limit left in config.json does not reach this provider's file.
  const stale = pxOn();
  stale.budget.searchKeyDailyLimitUsd = 0.5;
  assert.equal('searchKeyDailyLimitUsd' in buildEffective(stale, { paths, env: {}, now: () => 0 }).budget, false);
  assert.equal(buildEffective(searchOn(), { paths, env: {}, now: () => 0 }).budget.searchKeyDailyLimitUsd, 0.5, 'control: Sonar carries it');
  // The price: only this provider's own lock.
  for (const bad of [null, { id: 'perplexity/sonar-pro', price: { inputPerM: 3, outputPerM: 15, requestUsd: 0.005 } }, { ...LOCK, price: { requestUsd: 0 } }, { ...LOCK, id: 'x' }]) {
    assert.equal(buildEffective(pxOn(), { paths, env: {}, now: () => 0, searchLock: bad }).search.price, null, JSON.stringify(bad));
  }
  // And this provider's lock prices nothing on Sonar.
  assert.equal(buildEffective(searchOn(), { paths, env: {}, now: () => 0, searchLock: LOCK }).search.price, null);
  // No declaration: null, never a guessed cap. The OpenRouter test address is not this provider's.
  const none = pxOn();
  delete none.acks.searchCap;
  assert.equal(buildEffective(none, { paths, env: {}, now: () => 0 }).search.hardCap, null);
  const viaOr = pxMock();
  viaOr.openrouter = { baseUrl: 'http://127.0.0.1:8' };
  viaOr.search.perDay = 4;
  const t = buildEffective(viaOr, { paths, env: TEST_ENV, now: () => 0 });
  assert.deepEqual([t.search.baseUrl, t.search.perDay], [PX_MOCK, 4], 'search does not follow the OpenRouter test address');
});

test('the Sonar effective file is what it was before the second provider (golden)', () => {
  const cfg = searchOn();
  cfg.qq.groups[GROUP].search = true;
  const LOCK = { id: 'perplexity/sonar-pro', price: { inputPerM: 3, outputPerM: 15, requestUsd: 0.005 } };
  const e = buildEffective(cfg, { paths, env: {}, now: () => 0, searchLock: LOCK });
  assert.equal(JSON.stringify(e.search), '{"provider":"openrouter-sonar","model":"perplexity/sonar-pro","baseUrl":"https://openrouter.ai/api/v1","perAnswer":2,"perDay":10,"maxTokens":600,"resultMaxChars":1500,"queryMaxChars":80,"searchMs":20000,"price":{"inputPerM":3,"outputPerM":15,"requestUsd":0.005}}');
  assert.equal('hardCap' in e.search, false);
  assert.equal(e.budget.searchKeyDailyLimitUsd, 0.5);
  // Positive control: the other provider's block differs.
  assert.notEqual(JSON.stringify(buildEffective(pxOn(), { paths, env: {}, now: () => 0 }).search), JSON.stringify(e.search));
});

test('the effective reader takes a perplexity-search block, and refuses one whose provider, base and price do not belong together', () => {
  const sub = join(dir, 'eff-px');
  mkdirSync(sub, { recursive: true });
  const file = join(sub, 'effective.json');
  const read = createEffectiveReader(file);
  const good = buildEffective(pxOn(), { paths, env: {}, now: () => 0, searchLock: { id: 'perplexity-search-api', price: { requestUsd: 0.005 } } });
  const sonar = buildEffective(searchOn(), { paths, env: {}, now: () => 0 });
  let tick = 0;
  const write = (obj) => {
    writeFileSync(file, JSON.stringify(obj));
    tick += 10;
    utimesSync(file, new Date(), new Date(Date.now() + tick * 1000));
  };
  const withSearch = (base, over) => ({ ...base, search: { ...base.search, ...over } });
  write(good);
  assert.equal(read()?.search?.provider, PX, 'control: the block reads');
  assert.deepEqual(read().search.price, { requestUsd: 0.005 });
  write(withSearch(good, { baseUrl: PX_MOCK }));
  assert.equal(read()?.search?.baseUrl, PX_MOCK, 'control: a loopback base (the mock) reads');
  write(withSearch(good, { price: null }));
  assert.equal(read()?.search?.price, null, 'control: no lock yet reads; the hold refuses it');
  for (const [label, over] of [
    ['the OpenRouter base', { baseUrl: 'https://openrouter.ai/api/v1' }],
    ['another host', { baseUrl: 'https://example.com' }],
    ['a model on a provider that has none', { model: 'perplexity/sonar-pro' }],
    ['a Sonar price', { price: { inputPerM: 3, outputPerM: 15 } }],
    ['a free request', { price: { requestUsd: 0 } }],
  ]) {
    write(withSearch(good, over));
    assert.equal(read(), null, label);
  }
  write({ ...good, runtime: 'openclaw' });
  assert.equal(read(), null, 'on the OpenClaw runtime');
  // The Sonar block: reads, but never on the other provider's host, where its Key would go to Perplexity.
  write(sonar);
  assert.equal(read()?.search?.provider, 'openrouter-sonar', 'control');
  write(withSearch(sonar, { baseUrl: PX_HOST }));
  assert.equal(read(), null, 'a Sonar block on api.perplexity.ai');
  write(withSearch(sonar, { baseUrl: `${PX_HOST}/v1` }));
  assert.equal(read(), null, 'or anywhere on that host');
});

// The facts with this provider on and everything in order: the record, the lock, a Key of its own held by the process,
// and the cap bound to that Key. One hold is one request at the locked price.
const pxFacts = () => ({ searchAckMatches: true, searchLocked: true, searchHoldMicros: 5000, searchKeyOk: true, searchProcessKeyMatches: true, searchCapKeyMatches: true });

test('live on perplexity-search: allowed by this build\'s rules since 2026-12-05; search_hard_cap stands in for search_key_limit; search_rules still refuses a provider whose rules are not recorded', () => {
  assert.equal(SEARCH_RULES_RECORDED[PX], true, 'recorded on 2026-12-05, after the probe of 2026-12-03 and the user\'s decision');
  const on = liveReady(pxOn());
  const facts = (over = {}) => ({ ...goodFacts(), ...pxFacts(), ...over });
  // This build, nothing injected: everything in order, live passes.
  assert.deepEqual(livePreconditions(on, facts()).failed, [], 'this build: everything in order passes');
  assert.deepEqual(liveConfigProblems(on), [], 'and a hand edit to it while live is not refused on the rules');
  assert.deepEqual(liveConfigProblems(liveReady(searchOn())), [], 'control: Sonar');
  // The cap still guards it in this build: a declaration bound to another Key, or none, refuses.
  assert.deepEqual(livePreconditions(on, facts({ searchCapKeyMatches: false })).failed, ['search_hard_cap'], 'this build: bound to another Key');
  const undeclared = liveReady(pxOn());
  delete undeclared.acks.searchCap;
  assert.deepEqual(livePreconditions(undeclared, facts()).failed, ['search_hard_cap'], 'this build: no declaration');
  // The search_rules gate stays, for a provider whose rules are not recorded: injected as not recorded for this one,
  // live is refused even with everything else in order, and both show when both fail.
  const notRecorded = { searchRules: (p) => p !== PX };
  assert.deepEqual(livePreconditions(on, facts(), notRecorded).failed, ['search_rules']);
  assert.deepEqual(livePreconditions(on, facts({ searchCapKeyMatches: false }), notRecorded).failed, ['search_hard_cap', 'search_rules']);
  // The rules are asked about the provider in the file: Sonar passes under the same injection (positive control).
  assert.deepEqual(livePreconditions(liveReady(searchOn()), { ...goodFacts(), ...searchFacts() }, notRecorded).failed, []);
  const rules = { searchRules: (p) => p === PX };
  assert.deepEqual(livePreconditions(on, facts(), rules).failed, [], 'control: rules injected as recorded');
  assert.deepEqual(livePreconditions(liveReady(searchOn()), { ...goodFacts(), ...searchFacts() }, rules).failed, ['search_rules']);
  const capCases = [
    ['the Key is not the attested one', {}, { searchCapKeyMatches: false }],
    ['the Key match unknown', {}, { searchCapKeyMatches: undefined }],
    ['no hold figure', {}, { searchHoldMicros: null }],
    ['a balance below one hold', { usd: 0.004 }, {}],
    ['auto-reload not declared off', { prepaidNoReload: false }, {}],
    ['another kind', { kind: 'workspace_monthly' }, {}],
    ['no balance', { usd: 0 }, {}],
  ];
  for (const [label, ackOver, factOver] of capCases) {
    const c = liveReady(pxOn());
    c.acks.searchCap[PX] = { ...CAP, ...ackOver };
    assert.deepEqual(livePreconditions(c, facts(factOver), rules).failed, ['search_hard_cap'], label);
  }
  const none = liveReady(pxOn());
  delete none.acks.searchCap;
  assert.deepEqual(livePreconditions(none, facts(), rules).failed, ['search_hard_cap'], 'no declaration');
  // A Key read is never asked of this provider: Sonar's Key facts play no part, good or bad.
  assert.deepEqual(livePreconditions(on, facts({ searchKey: null }), rules).failed, []);
  assert.deepEqual(livePreconditions(liveReady(searchOn()), { ...goodFacts(), ...searchFacts(), searchKey: null }, { searchRules: () => true }).failed, ['search_key_limit'], 'control: Sonar needs its Key read');
  // And Sonar is never asked for a cap declaration.
  assert.deepEqual(livePreconditions(liveReady(searchOn()), { ...goodFacts(), ...searchFacts(), searchCapKeyMatches: false }, { searchRules: () => true }).failed, []);
  // The other search facts refuse on this provider as on Sonar.
  for (const [code, over] of [['search_ack', { searchAckMatches: false }], ['search_lock', { searchLocked: false }], ['search_key', { searchKeyOk: false }], ['search_process_key', { searchProcessKeyMatches: false }]]) {
    assert.deepEqual(livePreconditions(on, facts(over), rules).failed, [code], code);
  }
});

test('live: base_urls takes the provider\'s own host as no override, and a loopback search base only in test mode', () => {
  const rules = { searchRules: () => true };
  const facts = (over = {}) => ({ ...goodFacts(), ...pxFacts(), ...over });
  const own = liveReady(pxOn());
  own.search = { baseUrl: PX_HOST };
  assert.deepEqual(livePreconditions(own, facts(), rules).failed, [], 'its own host written out');
  const mock = liveReady(pxMock());
  assert.deepEqual(livePreconditions(mock, facts(), rules).failed, ['base_urls']);
  assert.deepEqual(livePreconditions(mock, facts({ env: TEST_ENV }), rules).failed, [], 'control: test mode');
});
