// Config drift (rc9, item 3): values config.json still has from an older template, where the default is now another
// one. `clo doctor` reminds (config_drift); nothing rewrites config.json, the reminder never fails doctor and never
// stands in the way of live. Also the pin that asks for a new CONFIG_DRIFT row when the template changes a value.
// Offline: temp roots, no .env of the project read, no network.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import '../harness/net-guard.mjs';
import { makeContext } from '../../src/cli/common.mjs';
import { CONFIG_DRIFT, CONFIG_FIELDS, configDriftCheck, configDriftLines } from '../../src/cli/config.mjs';
import { CONFIG_LEVEL, formatDoctor, FULL_LEVEL, runDoctor } from '../../src/cli/doctor.mjs';
import { SEARCH_BLOCK_LIMITS, SEARCH_INLINE, SEARCH_OFF, SEARCH_PERPLEXITY, SEARCH_PROVIDERS, SEARCH_SONAR, searchDefaultOf } from '../../src/clo-plugin/lib/core/providers/searchRegistry.js';
import { sonarRow } from '../harness/mock-openrouter.mjs';
import { APP_ID, CATALOG, clo, configOf, dbOf, enabledConfig, fakeProvider, FAKE_KEY, FAKE_SECRET, GROUP_ID, makeRoot, markRunning, NET_GUARD, readJson, ROOT, testEnv, withDb } from './_cli-helper.mjs';

const TEMPLATE = () => JSON.parse(readFileSync(join(ROOT, 'config.example.json'), 'utf8'));
const FIXTURE = readJson(join(ROOT, 'tests', 'fixtures', 'config-template-values.json'));
const ON = SEARCH_PROVIDERS.filter((p) => p !== SEARCH_OFF);
const HEAD = (n) => `config.json 有 ${n} 项的值和以前的模板（config.example.json）一样、和现在的默认值不一样。这不算错，是你有意这样写的就不用管：`;
const PER_ANSWER_INLINE = 'search.perAnswer = 2：现在的搜索接口（anthropic-web-search）默认 5；写着 2，每次回答就最多搜 2 次。要用默认值：clo config unset search.perAnswer';
const PER_DAY = 'search.perDay = 10：现在默认 20；写着 10，每天就最多搜 10 次。要用默认值：clo config unset search.perDay';

const withSearch = (provider, search) => ({ ...TEMPLATE(), searchProvider: provider, search });

test('search.perAnswer 2: reported on the inline search (default 5), not where 2 is the default, not with search off', () => {
  assert.deepEqual(configDriftLines(withSearch(SEARCH_INLINE, { perAnswer: 2 })), [PER_ANSWER_INLINE]);
  for (const p of [SEARCH_SONAR, SEARCH_PERPLEXITY]) assert.deepEqual(configDriftLines(withSearch(p, { perAnswer: 2 })), [], `${p}: 2 is the default there`);
  assert.deepEqual(configDriftLines(withSearch(SEARCH_OFF, { perAnswer: 2 })), [], 'search off: the key is not in use');
  const noProvider = withSearch(SEARCH_INLINE, { perAnswer: 2 });
  delete noProvider.searchProvider;
  assert.deepEqual(configDriftLines(noProvider), [], 'no searchProvider written: off');
  // A value the owner chose, the default written out, a key left out, and a value of another type are not drift.
  for (const perAnswer of [1, 3, 5, undefined, '2', null]) assert.deepEqual(configDriftLines(withSearch(SEARCH_INLINE, { perAnswer })), [], `perAnswer ${perAnswer}`);
});

test('search.perDay 10: reported on every search interface while search is on; 20, another number or no key is not', () => {
  for (const p of ON) assert.deepEqual(configDriftLines(withSearch(p, { perDay: 10 })), [PER_DAY], p);
  assert.deepEqual(configDriftLines(withSearch(SEARCH_OFF, { perDay: 10 })), [], 'search off');
  for (const perDay of [20, 15, 50, undefined, '10']) assert.deepEqual(configDriftLines(withSearch(SEARCH_INLINE, { perDay })), [], `perDay ${perDay}`);
  // Both at once: one line each, in the table's order.
  assert.deepEqual(configDriftLines(withSearch(SEARCH_INLINE, { perAnswer: 2, perDay: 10, maxTokens: 600 })), [PER_ANSWER_INLINE, PER_DAY]);
  assert.deepEqual(configDriftLines(withSearch(SEARCH_SONAR, { perAnswer: 2, perDay: 10 })), [PER_DAY]);
});

test('the template as it is today gives no line on any search interface (the control), and the check words what it found', () => {
  assert.deepEqual(configDriftLines(TEMPLATE()), []);
  for (const p of ON) assert.deepEqual(configDriftLines({ ...TEMPLATE(), searchProvider: p }), [], p);
  assert.equal(configDriftCheck(TEMPLATE()), true);
  assert.equal(configDriftCheck(null), true, 'no readable config: nothing to say (config_valid says it)');
  assert.equal(configDriftCheck(undefined), true);
  assert.equal(configDriftCheck(withSearch(SEARCH_INLINE, { perAnswer: 2, perDay: 10 })), `${HEAD(2)}\n  ${PER_ANSWER_INLINE}\n  ${PER_DAY}`);
  assert.equal(configDriftCheck(withSearch(SEARCH_SONAR, { perDay: 10 })), `${HEAD(1)}\n  ${PER_DAY}`);
  // It never calls a value wrong.
  assert.doesNotMatch(String(configDriftCheck(withSearch(SEARCH_INLINE, { perAnswer: 2, perDay: 10 }))), /错误|不对|必须|应该/);
});

// ---- the table and the pin ----

const flatten = (obj, prefix = '', out = {}) => {
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0) flatten(v, path, out);
    else out[path] = v;
  }
  return out;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// The paths whose value differs between two flat maps, a missing key included.
const changedPaths = (now, pinned) => [...new Set([...Object.keys(now), ...Object.keys(pinned)])].filter((p) => !same(now[p], pinned[p]) || Object.hasOwn(now, p) !== Object.hasOwn(pinned, p)).sort();
const getAt = (obj, path) => path.split('.').reduce((v, k) => (v !== null && typeof v === 'object' && Object.hasOwn(v, k) ? v[k] : undefined), obj);
const HOW = 'An owner who copied the old template still has the old value written. If the old value now behaves differently from the new default, add it to CONFIG_DRIFT in src/cli/config.mjs (clo doctor then tells them); then update tests/fixtures/config-template-values.json.';

test('config.example.json writes what the fixture pins: a changed, added or removed template value asks for a look at CONFIG_DRIFT', () => {
  const now = flatten(TEMPLATE());
  // Positive control: the comparison sees a changed value, a removed key and an added one.
  const planted = { ...now, 'search.perDay': 30, 'budget.newKey': 1 };
  delete planted['search.maxTokens'];
  assert.deepEqual(changedPaths(planted, now), ['budget.newKey', 'search.maxTokens', 'search.perDay']);
  const changed = changedPaths(now, FIXTURE.template);
  assert.deepEqual(changed, [], `config.example.json no longer writes what the fixture pins at: ${changed.join(', ')}. ${HOW}`);
  // Every setting clo config shows is either pinned here or not written by the template at all.
  for (const f of CONFIG_FIELDS) assert.equal(Object.hasOwn(FIXTURE.template, f.path), getAt(TEMPLATE(), f.path) !== undefined, f.path);
});

test('the search defaults the program applies are the ones the fixture pins, for every search interface', () => {
  const now = Object.fromEntries(ON.map((p) => [p, Object.fromEntries(SEARCH_BLOCK_LIMITS.map((f) => [f, searchDefaultOf(p, f)]))]));
  assert.deepEqual(now, FIXTURE.searchDefaults, `a search default changed. A config.json that has the old number written keeps it. ${HOW}`);
  assert.equal(searchDefaultOf(SEARCH_INLINE, 'perAnswer'), 5, 'the number the perAnswer line names');
  assert.equal(searchDefaultOf(SEARCH_SONAR, 'perDay'), 20, 'the number the perDay line names');
});

test('CONFIG_DRIFT: two rows, each on a key clo config can unset, each old value still different from a default of today', () => {
  assert.deepEqual(CONFIG_DRIFT.map((r) => [r.path, [...r.old]]), [['search.perAnswer', [2]], ['search.perDay', [10]]]);
  for (const row of CONFIG_DRIFT) {
    const field = CONFIG_FIELDS.find((f) => f.path === row.path);
    assert.ok(field, `${row.path} is a setting clo config shows`);
    assert.equal(field.set, undefined, `${row.path} is changed with clo config`);
    assert.notEqual(field.def, null, `${row.path} may be left out, so unset works`);
    assert.equal(row.fix, `clo config unset ${row.path}`);
    // A row that can no longer fire is stale: each old value must differ from today's default on some interface, and
    // must not be what the template writes today.
    for (const old of row.old) {
      assert.ok(ON.some((p) => row.now({ searchProvider: p }) !== old), `${row.path} ${old}: differs from today's default somewhere`);
      assert.notDeepEqual(getAt(TEMPLATE(), row.path), old, `${row.path} ${old}: not what the template writes today`);
    }
    assert.ok(Object.isFrozen(row) && Object.isFrozen(row.old));
  }
  assert.ok(Object.isFrozen(CONFIG_DRIFT));
});

// ---- doctor and live ----

const roots = [];
after(() => roots.forEach((r) => r.cleanup()));
const SEARCH_KEY = 'sk-or-v1-FAKE-SEARCH-KEY-FOR-LOCAL-MOCK-ONLY';
const withSonar = () => fakeProvider({ catalog: [...CATALOG(), sonarRow()] });
const writeCfg = (r, cfg) => writeFileSync(join(r, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
const ctxOf = (root) => makeContext({ env: testEnv(root, { CLO_TEST_NODE_IMPORT: NET_GUARD }), fetch: () => { throw new Error('no network'); }, stdout: { write() {} }, stderr: { write() {} } });
const driftOf = (report) => report.checks.find((c) => c.id === 'config_drift');

// An install in dry-run with search on (openrouter-sonar) the way the console's own commands leave it: models
// locked, the search price locked, search enabled, the group told and D3 recorded again, the bot seen running with the
// search Key. Then search.perDay is written by hand as the old template had it.
async function searchOnRoot(label, { perDay } = {}) {
  const made = makeRoot(label, enabledConfig());
  roots.push(made);
  const r = made.root;
  const p = withSonar();
  const cfg = enabledConfig();
  cfg.qq.groups[GROUP_ID].noticeGiven = true;
  cfg.acks = { q0Recorded: true, d3: '', identityConfirmedAppId: APP_ID };
  cfg.budget.searchKeyDailyLimitUsd = 1.6;
  writeCfg(r, cfg);
  writeFileSync(join(r, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nCLO_CHAT_API_KEY=${FAKE_KEY}\nCLO_SEARCH_API_KEY=${SEARCH_KEY}\n`, { mode: 0o600 });
  const ok = async (args, opts) => {
    const res = await clo(r, args, opts);
    assert.equal(res.code, 0, `${args.join(' ')}: ${res.out}${res.err}`);
  };
  await ok(['model', 'refresh'], { fetch: p.fetch });
  await ok(['search', 'lock', '--confirm-price'], { fetch: p.fetch });
  await ok(['search', 'enable', '--confirm', '--qq-platform-notified']);
  const told = configOf(r);
  told.qq.groups[GROUP_ID].noticeGiven = true;
  if (perDay !== undefined) told.search.perDay = perDay;
  writeCfg(r, told);
  await ok(['apply']);
  await ok(['ack', 'd3', 'test-only decision']);
  mkdirSync(dirname(dbOf(r)), { recursive: true });
  markRunning(r);
  withDb(r, (store) => store.setControl('search_key', store.key(SEARCH_KEY), 'start'));
  return { r, p };
}

test('doctor config_drift: a reminder at both levels that leaves doctor passing; gone once the value is the default (the control)', async () => {
  const { r } = await searchOnRoot('drift-doctor', { perDay: 10 });
  for (const level of [CONFIG_LEVEL, FULL_LEVEL]) {
    const report = runDoctor(ctxOf(r), { level });
    const check = driftOf(report);
    assert.ok(check, `${level}: the check runs`);
    assert.deepEqual([check.ok, check.severity, check.detail], [false, 'warn', `${HEAD(1)}\n  ${PER_DAY}`], level);
    assert.ok(!report.failed.includes('config_drift'), `${level}: not among the failed checks`);
    if (level === CONFIG_LEVEL) {
      assert.deepEqual(report.failed, [], formatDoctor(report));
      assert.equal(report.ok, true, 'doctor passes with the reminder');
      const text = formatDoctor(report);
      assert.ok(text.includes(`[提醒] config_drift：${HEAD(1)}\n  ${PER_DAY}\n`), text);
      assert.ok(text.endsWith('doctor：没有发现阻止启动的问题。'), text);
    }
  }
  const cli = await clo(r, ['doctor', '--config-only']);
  assert.equal(cli.code, 0, `${cli.out}${cli.err}`);
  assert.match(cli.out, /\[提醒\] config_drift：/);
  // The command the line names takes the reminder away, and writes nothing else.
  const before = configOf(r);
  const unset = await clo(r, ['config', 'unset', 'search.perDay']);
  assert.equal(unset.code, 0, `${unset.out}${unset.err}`);
  const { search: s1, ...rest1 } = before;
  const { search: s2, ...rest2 } = configOf(r);
  assert.deepEqual(rest2, rest1);
  assert.equal(s1.perDay, 10);
  assert.deepEqual(s2, Object.fromEntries(Object.entries(s1).filter(([k]) => k !== 'perDay')), 'only search.perDay is gone');
  const after_ = driftOf(runDoctor(ctxOf(r), { level: CONFIG_LEVEL }));
  assert.deepEqual([after_.ok, after_.severity, after_.detail], [true, 'warn', '']);
  assert.doesNotMatch((await clo(r, ['doctor', '--config-only'])).out, /\[提醒\] config_drift/);
});

test('doctor config_drift: with no readable config, or one with nothing to compare, it says nothing', async () => {
  const made = makeRoot('drift-noconfig', enabledConfig());
  roots.push(made);
  writeFileSync(join(made.root, 'config.json'), '{ not json');
  const report = runDoctor(ctxOf(made.root), { level: CONFIG_LEVEL });
  assert.ok(report.failed.includes('config_valid'), 'control: the unreadable file is reported by its own check');
  assert.deepEqual([driftOf(report).ok, driftOf(report).severity], [true, 'warn']);
  // A config whose `search` is missing or is not an object: the reminder has nothing to compare and stays quiet.
  for (const search of [undefined, 'x', null, [2, 10], 10]) assert.equal(configDriftCheck({ searchProvider: SEARCH_INLINE, search }), true, JSON.stringify(search));
  assert.equal(configDriftCheck([]), true);
  assert.equal(configDriftCheck('config'), true);
});

test('mode live goes through with the reminder standing; the same install with a failing doctor check is refused (the control)', async () => {
  const { r, p } = await searchOnRoot('drift-live', { perDay: 10 });
  assert.equal(driftOf(runDoctor(ctxOf(r), { level: CONFIG_LEVEL })).ok, false, 'the reminder stands');
  // Control first: a real doctor failure refuses live and is named.
  const lockFile = join(r, 'versions.lock.json');
  const lockText = readFileSync(lockFile, 'utf8');
  const broken = JSON.parse(lockText);
  broken.npm['@tencent-connect/qqbot-nodejs'].version = '0.0.1';
  writeFileSync(lockFile, JSON.stringify(broken));
  const refused = await clo(r, ['mode', 'live'], { fetch: p.fetch });
  assert.equal(refused.code, 1);
  assert.match(refused.out, /doctor：/);
  assert.equal(configOf(r).mode, 'dry-run');
  writeFileSync(lockFile, lockText);
  const live = await clo(r, ['mode', 'live'], { fetch: p.fetch });
  assert.equal(live.code, 0, `${live.out}${live.err}`);
  assert.doesNotMatch(`${live.out}${live.err}`, /doctor：|config_drift/, 'live neither refuses on it nor prints it');
  assert.equal(configOf(r).mode, 'live');
  assert.equal(configOf(r).search.perDay, 10, 'nothing rewrote the value');
});
