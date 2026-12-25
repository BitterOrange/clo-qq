// The inline search (search provider anthropic-web-search, docs/search-contract.md "Inline search"): the gate claims the
// searches a turn may make before the primary call, the turn offers the tool capped at that many, and the response's
// count settles them. The real gate, ledger, policy and store; a fake dispatchTurn standing in for the turn runner; fake
// clock; no network. Offline only: nothing here has run against the real API. Every negative has its positive control.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { shanghaiDay } from '../../src/clo-plugin/lib/core/ids.js';
import { SEARCH_PAUSE_KEY, searchDayCounter } from '../../src/clo-plugin/lib/core/providers/searchRegistry.js';
import { anthropicEffective, decisionOf, GROUP_A, GROUP_B, makeHarness, MEMBER, MEMBER2, T0 } from '../fixtures/inbound.mjs';

const INLINE = 'anthropic-web-search';
const FEE = 10000;
// Opus 5.5 at $4 / M input: 20000 result tokens are 80000 micro-USD, the US rate on top.
const HOLD = Math.ceil((FEE + 20000 * 4) * 1.1);
const usage = (input = 1000, output = 200) => ({ input, output, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, costUsd: null, model: 'claude-opus-5-5', geo: 'global', speed: 'standard' });

function inlineEffective({ perAnswer = 2, perDay = 20, groupSearch = true } = {}) {
  const eff = anthropicEffective({}, { hardCap: { kind: 'workspace_monthly', usd: 20, prepaidNoReload: true, at: '2000-01-01T00:00:00.000Z' } });
  eff.search = { provider: INLINE, model: null, baseUrl: eff.apiProvider.baseUrl, perAnswer, perDay, price: { requestUsd: 0.01 } };
  for (const g of Object.values(eff.qq.groups)) g.search = groupSearch;
  return eff;
}

// result: what the fake turn runner answers with, given the turn.
function inlineHarness({ result = () => ({ started: true, hostError: false, aborted: false, usage: usage(), inlineSearch: { used: 0, queries: [], failed: 0, results: 0, cited: [] } }), effective = inlineEffective(), decide, secrets } = {}) {
  return makeHarness({ effective, runtime: 'own', secrets, decide: decide ?? (async () => decisionOf()), dispatch: async (turn) => result(turn) });
}
const searchRows = (h, e) => h.reservations(e).filter((r) => r.provider === 'search');
const dayCount = (h) => h.store.peekCounter(searchDayCounter(shanghaiDay(T0)));
const turnOf = (h) => h.dispatched.at(-1);
const flaggedAlerts = (h) => h.store.listAlerts().filter((a) => a.kind === 'search_query_flagged').map((a) => a.detail);

test('a real @ in a group with search on: two searches claimed and offered, no search decision bought; one used settles at the fee, the other goes back', async () => {
  const h = inlineHarness({ result: () => ({ started: true, hostError: false, aborted: false, usage: usage(), inlineSearch: { used: 1, queries: ['F1 比赛 结果'], failed: 0, results: 1, cited: ['example'] } }) });
  const e = await h.sendAndFlush(h.at({ text: '可洛，今天 F1 比赛谁赢了？' }));
  assert.equal(h.state(e), 'completed:sent');
  assert.equal(h.decideCalls.length, 0, 'the model decides inside its own turn: no decision is bought');
  assert.deepEqual(turnOf(h).inlineSearch, { maxUses: 2 });
  const rows = searchRows(h, e);
  assert.deepEqual(rows.map((r) => [r.status, r.held_micros]).sort(), [['released', HOLD], ['settled', HOLD]].sort());
  assert.equal(rows.find((r) => r.status === 'settled').actual_micros, FEE, 'within the reply hold: the search row takes the fee alone');
  assert.equal(dayCount(h), 1, 'the unused claim gives its day count back');
  assert.ok(h.logs.some((l) => l.event === 'search_inline_claim' && l.count === 2));
  assert.equal(JSON.stringify(h.logs).includes('F1 比赛 结果'), false, 'no query in any log line');
  await h.close();
});

test('the result tokens above the reply hold go on the used search rows, so the day total stays exact', async () => {
  // 80000 input tokens: far above the reply's hold of 24000 context tokens.
  const h = inlineHarness({ result: () => ({ started: true, hostError: false, aborted: false, usage: usage(80000, 300), inlineSearch: { used: 2, queries: ['a', 'b'], failed: 0, results: 2, cited: [] } }) });
  const e = await h.sendAndFlush(h.at({ text: '可洛，查一下新闻' }));
  const rows = h.reservations(e);
  const reply = rows.find((r) => r.category === 'reply');
  const search = rows.filter((r) => r.provider === 'search');
  assert.equal(search.length, 2);
  assert.ok(search.every((r) => r.status === 'settled' && r.actual_micros >= FEE));
  const total = rows.filter((r) => r.status === 'settled').reduce((n, r) => n + r.actual_micros, 0);
  // Settlement prices input at the input rate (the hold used the dearer cache-write rate).
  const tokens = Math.ceil(80000 * 4 + 300 * 20);
  assert.equal(total, tokens + 2 * FEE, 'tokens plus two fees, split between the rows');
  assert.ok(reply.actual_micros <= reply.held_micros, 'the reply row stays within its hold');
  assert.equal(h.store.getControl(SEARCH_PAUSE_KEY), null, 'no pause for result tokens');
  await h.close();
});

test('a count that cannot be read keeps the claims counted at their holds; nothing offered when nothing could be claimed', async () => {
  const h = inlineHarness({ result: () => ({ started: true, hostError: true, aborted: false, usage: null }) });
  const e = await h.sendAndFlush(h.at({ text: '可洛，查一下' }));
  assert.deepEqual(searchRows(h, e).map((r) => r.status), ['unsettled', 'unsettled']);
  assert.equal(dayCount(h), 2);
  await h.close();
  // The day count used up: no tool is offered, the @ is answered.
  const full = inlineHarness({ effective: inlineEffective({ perDay: 1 }) });
  const first = await full.sendAndFlush(full.at({ text: '可洛，查一下' }));
  assert.deepEqual(turnOf(full).inlineSearch, { maxUses: 1 }, 'control: one left, one offered');
  assert.equal(searchRows(full, first).length, 1);
  // used 0: the claim went back, so the next one can claim again.
  full.store.q('UPDATE counters SET value=1 WHERE key=?').run(searchDayCounter(shanghaiDay(T0)));
  const second = await full.sendAndFlush(full.at({ text: '可洛，再查一下' }));
  assert.equal(full.state(second), 'completed:sent');
  assert.equal(turnOf(full).inlineSearch, undefined, 'no tool: the day count is used up');
  assert.equal(searchRows(full, second).length, 0);
  await full.close();
});

test('search off in the group offers nothing; dry-run sends nothing', async () => {
  const off = inlineHarness({ effective: inlineEffective({ groupSearch: false }) });
  await off.sendAndFlush(off.at({ text: '可洛，查一下' }));
  assert.equal(turnOf(off).inlineSearch, undefined, 'the group switch is off');
  await off.close();
  const on = inlineHarness();
  await on.sendAndFlush(on.at({ text: '可洛，查一下' }));
  assert.deepEqual(turnOf(on).inlineSearch, { maxUses: 2 }, 'control: on in the group');
  await on.close();
  const dry = inlineHarness({ effective: { ...inlineEffective(), mode: 'dry-run' } });
  await dry.sendAndFlush(dry.at({ text: '可洛，查一下' }));
  assert.equal(dry.dispatched.length, 0, 'dry-run sends nothing');
  await dry.close();
});

// Owner's decision, 2026-12-25: only an id of QQ's, a secret or QQ's own mention markup ends search. Up to rc10 every shape did, so
// one question about a stock code ended it for all groups.
test('a query with an id, a secret or an @ mark alerts and pauses search, whatever else is in it; the owner clears it', async () => {
  const ctl = { queries: ['今天 天气 上海'] };
  const h = inlineHarness({ secrets: () => ['FAKE-SECRET-VALUE-123456'], result: () => ({ started: true, hostError: false, aborted: false, usage: usage(), inlineSearch: { used: 1, queries: ctl.queries, failed: 0, results: 1, cited: [] } }) });
  await h.sendAndFlush(h.at({ text: '可洛，查一下天气' }));
  assert.equal(h.store.getControl(SEARCH_PAUSE_KEY), null, 'control: a clean query pauses nothing');
  const digits = MEMBER.replace(/\D/g, '');
  assert.ok(digits.length >= 6, 'positive control: cleanQuery reads these ids as long digits first');
  for (const [q, reason] of [
    [`${MEMBER} 是谁`, 'digits leak'],
    [`site:example.com ${GROUP_A.toLowerCase()} 群`, 'leak url'],
    [`${MEMBER.slice(0, 8)} ${MEMBER.slice(8)}`, 'digits leak'],
    ['FAKE-SECRET-VALUE-123456', 'digits leak'],
    ['<@abc> 说的 新闻', 'mention'],
    ['https://example.com <qqbot-at-user id="1" /> 新闻', 'mention url'],
    ['< @all> 新闻', 'mention'],
  ]) {
    ctl.queries = ['上海 天气', q];
    await h.sendAndFlush(h.at({ text: '可洛，查一下' }));
    assert.equal(h.store.getControl(SEARCH_PAUSE_KEY), 'query_flagged', q);
    const line = h.logs.filter((l) => l.event === 'search_query_flagged').at(-1);
    assert.deepEqual([line.reason, line.state], [reason, 'paused'], q);
    assert.deepEqual(flaggedAlerts(h).at(-1), { reason, state: 'paused' });
    assert.equal(JSON.stringify(h.logs).includes(q), false, 'the query is in no log line');
    // Paused: the next @ offers no tool and is answered.
    ctl.queries = [];
    const next = await h.sendAndFlush(h.at({ text: '可洛，查一下' }));
    assert.equal(h.state(next), 'completed:sent');
    assert.equal(turnOf(h).inlineSearch, undefined);
    assert.deepEqual(h.ledger.clearSearchPause('test'), { cleared: true, reason: 'query_flagged' });
    h.advance(3600000);
  }
  await h.close();
});

test('a query that only looks private alerts and search goes on, for every group; a check that throws counts as a leak', async () => {
  const ctl = { queries: [] };
  const eff = inlineEffective();
  eff.qq.groups[GROUP_A].displayNames = true;
  const h = inlineHarness({ effective: eff, result: () => ({ started: true, hostError: false, aborted: false, usage: usage(), inlineSearch: { used: 1, queries: ctl.queries, failed: 0, results: 1, cited: [] } }) });
  const cases = [
    ['贵州茅台 600519 最新股价', 'digits'], ['CVE-2026-123456', 'digits'], ['20261225 赛果', 'digits'], ['1234567890 是谁', 'digits'],
    ['U23亚洲杯 赛程', 'speaker'], ['site:weather.com 上海 天气', 'url'], ['上海 天气 今天', 'name'],
    // A public handle and a mail address are no mark of QQ's.
    ['@OpenAI 最新消息', 'mention'], ['me@outlook.com 登录不上', 'mention'],
  ];
  for (const [q, reason] of cases) {
    ctl.queries = [q];
    await h.sendAndFlush(h.at({ text: '可洛，查一下', displayNameRaw: '天气' }));
    const line = h.logs.filter((l) => l.event === 'search_query_flagged').at(-1);
    assert.deepEqual([line?.reason, line?.state], [reason, 'noted'], q);
    assert.deepEqual(flaggedAlerts(h).at(-1), { reason, state: 'noted' }, q);
    assert.equal(h.store.getControl(SEARCH_PAUSE_KEY), null, q);
    assert.equal(JSON.stringify([h.logs, h.store.listAlerts()]).includes(q), false, 'the query is in no log line and no alert');
    h.advance(3600000);
  }
  ctl.queries = [];
  await h.sendAndFlush(h.at({ text: '可洛，查一下', conversationId: GROUP_B }));
  assert.deepEqual(turnOf(h).inlineSearch, { maxUses: 2 }, 'the other group still searches');
  assert.equal(h.store.listAlerts().some((a) => a.kind === 'search_paused'), false);
  // The check itself failing.
  ctl.queries = ['上海 天气预报'];
  const real = h.policy.checkLeak;
  h.policy.checkLeak = () => { throw new Error('broken'); };
  await h.sendAndFlush(h.at({ text: '查一下', senderId: MEMBER2 }));
  h.policy.checkLeak = real;
  assert.equal(h.store.getControl(SEARCH_PAUSE_KEY), 'query_flagged');
  await h.close();
});

test('a turn refused before it started gives every claim back', async () => {
  const h = inlineHarness({ result: () => ({ started: false, reason: 'model' }) });
  const e = await h.sendAndFlush(h.at({ text: '可洛，查一下' }));
  assert.deepEqual(searchRows(h, e).map((r) => r.status), ['released', 'released']);
  assert.equal(dayCount(h), 0);
  await h.close();
});

test('the search service failing three times pauses search alone; a search that came back lifts the streak', async () => {
  const ctl = { failed: 1, results: 0 };
  const h = inlineHarness({ result: () => ({ started: true, hostError: false, aborted: false, usage: usage(), inlineSearch: { used: 1, queries: [], failed: ctl.failed, results: ctl.results, cited: [] } }) });
  for (let i = 0; i < 2; i += 1) await h.sendAndFlush(h.at({ text: '可洛，查一下' }));
  ctl.failed = 0;
  ctl.results = 1;
  await h.sendAndFlush(h.at({ text: '可洛，查一下' }));
  ctl.failed = 1;
  ctl.results = 0;
  for (let i = 0; i < 2; i += 1) await h.sendAndFlush(h.at({ text: '可洛，查一下' }));
  assert.equal(h.store.getControl(SEARCH_PAUSE_KEY), null, 'control: a success between them reset the streak');
  await h.sendAndFlush(h.at({ text: '可洛，查一下' }));
  assert.equal(h.store.getControl(SEARCH_PAUSE_KEY), 'fail');
  assert.equal(h.store.getControl('paid_paused'), null, 'chat is not paused');
  await h.close();
});
