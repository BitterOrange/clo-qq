// The gate's search step on the second search provider, Perplexity's Search API (docs/search-contract.md, "Second
// provider"): what a real @ sends, what the turn is handed, its money, and what a cap pause or an empty balance does
// to the answer. The real gate, ledger, policy, search step, send loop and adapter over a stub fetch; fake clock; no
// network. Offline only: nothing here has run against the real API. Every negative has its positive control.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createChatClient } from '../../src/clo-plugin/lib/core/providers/modelChat.js';
import { createPerplexitySearchAdapter } from '../../src/clo-plugin/lib/core/providers/perplexitySearchAdapter.js';
import { SEARCH_CAP_PAUSE, SEARCH_PAUSE_KEY, searchCapPauseKey, searchDayCounter } from '../../src/clo-plugin/lib/core/providers/searchRegistry.js';
import { shanghaiDay } from '../../src/clo-plugin/lib/core/ids.js';
import { decisionOf, makeHarness, perplexityEffective, T0 } from '../fixtures/inbound.mjs';
import { FAKE_PERPLEXITY_KEY } from '../harness/fake-keys.mjs';
import { PERPLEXITY_ERROR_MARKER, PERPLEXITY_ID_MARKER } from '../harness/mock-perplexity.mjs';

const PX = 'perplexity-search';
const BASE = 'http://127.0.0.1:9';
const needs = (queries) => decisionOf({ search: { need: true, queries, skipClass: 'none' } });
const hit = (over = {}) => ({ title: 'Mock 标题', url: 'https://news.mocknews.com/a', snippet: 'mock 页面摘录：示例事实。', date: '2026-11-30', ...over });
const answerOf = (results) => ({ id: PERPLEXITY_ID_MARKER, results });

// The harness on this provider. attested: the cap bound to the Key the process holds, as `clo ack search-cap` leaves
// it. rules: injected as recorded by default; null uses this build's own record (recorded for this provider since
// 2026-12-05); () => false stands for a provider whose rules are not recorded.
function pxHarness({ decide = async () => needs(['F1 比赛 结果']), effective = perplexityEffective(), answer = () => answerOf([hit()]), attested = true, rules = () => true, key = FAKE_PERPLEXITY_KEY } = {}) {
  const calls = [];
  const ref = { key };
  const fetch = async (url, init) => {
    calls.push({ url, method: init.method, auth: init.headers.Authorization, raw: init.body, body: JSON.parse(init.body) });
    const a = answer(calls.length);
    if (typeof a === 'function') return a(init);
    return new Response(JSON.stringify(a), { status: 200 });
  };
  const client = createChatClient({ adapter: createPerplexitySearchAdapter(), fetch, getKey: () => ref.key, getBaseUrl: () => BASE, now: () => ref.h.now() });
  const h = makeHarness({ effective, decide, runtime: 'own', searchClient: client, searchSecrets: [key], ...(rules ? { searchRules: rules } : {}), getSearchKey: () => ref.key });
  ref.h = h;
  h.searchCalls = calls;
  h.ref = ref;
  if (attested) h.ledger.attestSearchCap(PX, key, 'test');
  return h;
}
const searchRows = (h) => h.store.q("SELECT * FROM reservations WHERE provider='search' ORDER BY created_at, rowid").all();
const turnOf = (h) => h.dispatched.at(-1);
const lastNote = (h) => h.logs.filter((l) => l.event === 'search_decision').at(-1);

test('a real @: one POST /search with the clean query and the result count alone; page text as material, source names for the line, one request held and settled', async () => {
  const h = pxHarness({ answer: () => answerOf([hit(), hit({ title: '第二条', url: 'https://www.example.org/b', snippet: '另一段摘录。', date: undefined, last_updated: '2026-12-01' })]) });
  const e = await h.sendAndFlush(h.at({ text: '可洛，今天 F1 比赛谁赢了？' }));
  assert.equal(h.state(e), 'completed:sent');
  assert.equal(h.decideCalls.length, 1);
  assert.equal(h.searchCalls.length, 1);
  const sent = h.searchCalls[0];
  assert.deepEqual([sent.url, sent.method, sent.auth], [`${BASE}/search`, 'POST', `Bearer ${FAKE_PERPLEXITY_KEY}`]);
  assert.equal(sent.raw, '{"query":"F1 比赛 结果","max_results":5}', 'the query and the count, byte for byte');
  for (const id of [e.conversationId, e.senderId, e.messageId, 'U1', '谁赢了']) assert.equal(sent.raw.includes(id), false, id);
  const turn = turnOf(h);
  assert.deepEqual(turn.search, { status: 'ok', items: [{ status: 'ok', query: 'F1 比赛 结果', text: 'Mock 标题（发布 2026-11-30）\nmock 页面摘录：示例事实。\n\n第二条（更新 2026-12-01）\n另一段摘录。' }] });
  assert.deepEqual(turn.searchSources, ['mocknews', 'example'], 'names only, never a URL');
  assert.equal(turn.searchProvider, 'perplexity-search', 'the provider rides with the material: the source line waits for the marker');
  assert.equal(JSON.stringify(turn).includes('https://'), false);
  assert.equal(JSON.stringify(turn).includes(PERPLEXITY_ID_MARKER), false, 'the response id goes nowhere');
  const s = h.reservations(e).find((r) => r.category === 'search');
  assert.deepEqual([s.provider, s.model, s.status, s.held_micros, s.actual_micros, s.source], ['search', 'perplexity-search-api', 'settled', 5000, 5000, 'computed']);
  assert.equal(h.store.peekCounter(searchDayCounter(shanghaiDay(T0))), 1);
  const logged = JSON.stringify(h.logs);
  for (const secret of ['F1 比赛 结果', 'mock 页面摘录', 'mocknews', PERPLEXITY_ID_MARKER, FAKE_PERPLEXITY_KEY]) assert.equal(logged.includes(secret), false, `${secret} is in no log line`);
  assert.ok(h.logs.some((l) => l.event === 'search_call' && l.status === 'ok'), 'control: the call is logged');
  await h.close();
});

test('no usable result is said as no source and still paid for; a failure is said as a failure and stays counted; the @ is answered each time', async () => {
  const ctl = { answer: () => answerOf([hit()]) };
  const h = pxHarness({ decide: async () => needs(['新闻']), answer: (n) => ctl.answer(n) });
  // An empty list: billed, nothing handed on.
  ctl.answer = () => answerOf([]);
  const empty = await h.sendAndFlush(h.at({ text: '可洛，新闻？' }));
  assert.equal(h.state(empty), 'completed:sent');
  assert.deepEqual(turnOf(h).search, { status: 'no_source', items: [{ status: 'no_source', query: '新闻' }] });
  assert.deepEqual([searchRows(h).at(-1).status, searchRows(h).at(-1).actual_micros], ['settled', 5000]);
  // Results with no usable source name: the page text is withheld with them.
  ctl.answer = () => answerOf([hit({ url: 'not a url', snippet: 'UNSOURCED-TEXT' })]);
  await h.sendAndFlush(h.at({ text: '可洛，新闻？' }));
  assert.equal(turnOf(h).search.status, 'no_source');
  assert.equal(JSON.stringify(turnOf(h)).includes('UNSOURCED-TEXT'), false);
  // An HTTP error: no provider text anywhere, the hold stays counted.
  ctl.answer = () => () => Promise.resolve(new Response(JSON.stringify({ error: { message: PERPLEXITY_ERROR_MARKER, type: 'internal_error', code: 500 } }), { status: 500 }));
  const failed = await h.sendAndFlush(h.at({ text: '可洛，新闻？' }));
  assert.equal(h.state(failed), 'completed:sent');
  assert.deepEqual(turnOf(h).search, { status: 'failed', items: [{ status: 'failed', query: '新闻' }] });
  assert.deepEqual([searchRows(h).at(-1).status, searchRows(h).at(-1).held_micros], ['unsettled', 5000]);
  assert.equal(JSON.stringify(h.logs).includes(PERPLEXITY_ERROR_MARKER), false);
  assert.equal(JSON.stringify(turnOf(h)).includes(PERPLEXITY_ERROR_MARKER), false);
  // Control: a good answer.
  ctl.answer = () => answerOf([hit()]);
  await h.sendAndFlush(h.at({ text: '可洛，新闻？' }));
  assert.equal(turnOf(h).search.status, 'ok');
  assert.equal(h.store.getControl('paid_paused'), null);
  await h.close();
});

test('web text is material only on this provider too: a rule hit in a snippet withholds it', async () => {
  const h = pxHarness({ decide: async () => needs(['新闻']), answer: (n) => (n === 1 ? answerOf([hit({ snippet: '色情网站分享' })]) : answerOf([hit()])) });
  await h.sendAndFlush(h.at({ text: '可洛，新闻？' }));
  assert.notEqual(turnOf(h).search.status, 'ok');
  assert.equal(JSON.stringify(turnOf(h)).includes('色情网站'), false);
  // Control: clean page text is handed on.
  await h.sendAndFlush(h.at({ text: '可洛，新闻？' }));
  assert.equal(turnOf(h).search.status, 'ok');
  await h.close();
});

test('an empty balance (402) pauses search at once and only search: the next @ buys no search decision and is answered', async () => {
  const h = pxHarness({ decide: async () => needs(['新闻']), answer: () => () => Promise.resolve(new Response(JSON.stringify({ error: { type: 'insufficient_credits' } }), { status: 402 })) });
  const first = await h.sendAndFlush(h.at({ text: '可洛，新闻？' }));
  assert.equal(h.state(first), 'completed:sent', 'the @ that met it is answered');
  assert.equal(turnOf(h).search.status, 'failed');
  assert.equal(h.store.getControl(SEARCH_PAUSE_KEY), 'credits');
  assert.equal(h.store.getControl('paid_paused'), null, 'chat is not paused');
  const calls = h.decideCalls.length;
  const next = await h.sendAndFlush(h.at({ text: '可洛，新闻？' }));
  assert.equal(h.state(next), 'completed:sent');
  assert.equal(h.decideCalls.length, calls, 'no decision bought');
  assert.deepEqual([lastNote(h).state, lastNote(h).reason], ['not_asked', 'search_paused']);
  assert.equal(h.searchCalls.length, 1);
  // Control: cleared by the owner, it searches again.
  h.ledger.clearSearchPause('test');
  await h.sendAndFlush(h.at({ text: '可洛，新闻？' }));
  assert.equal(h.searchCalls.length, 2);
  await h.close();
});

test('a cap that does not stand (another Key, no declaration, unrecorded rules) buys no search decision and sends nothing; the @ is answered', async () => {
  const cases = [
    ['a Key the cap is not bound to', { key: 'pplx-ANOTHER-FAKE-KEY', attested: false }, 'search_hard_cap'],
    ['no declaration bound', { attested: false }, 'search_hard_cap'],
    ['the rules injected as not recorded', { rules: () => false }, 'search_rules'],
  ];
  for (const [label, opts, code] of cases) {
    const h = pxHarness({ decide: async () => needs(['新闻']), ...opts });
    if (opts.key) h.ledger.attestSearchCap(PX, FAKE_PERPLEXITY_KEY, 'test');
    const e = await h.sendAndFlush(h.at({ text: '可洛，新闻？' }));
    assert.equal(h.state(e), 'completed:sent', `${label}: answered`);
    assert.equal(h.decideCalls.length, 0, `${label}: no search decision bought`);
    assert.deepEqual([lastNote(h).state, lastNote(h).reason], ['not_asked', SEARCH_CAP_PAUSE], label);
    assert.equal(h.searchCalls.length, 0, `${label}: nothing sent`);
    assert.equal(turnOf(h).search, undefined, `${label}: the turn carries no search`);
    assert.deepEqual(searchRows(h), [], label);
    assert.equal(h.store.getControl('paid_paused'), null, label);
    // The pause itself is written at the first claim or at start, not by the room read; set, it reads the same.
    h.ledger.pauseSearchCap(PX, code, 'test');
    assert.equal(h.store.getControl(searchCapPauseKey(PX)), code);
    const again = await h.sendAndFlush(h.at({ text: '可洛，新闻？' }));
    assert.equal(h.state(again), 'completed:sent', label);
    assert.equal(h.searchCalls.length, 0, label);
    await h.close();
  }
  // Control: bound, declared, rules injected as recorded; and the same on this build's own record, nothing injected.
  for (const opts of [{}, { rules: null }]) {
    const ok = pxHarness({ decide: async () => needs(['新闻']), ...opts });
    await ok.sendAndFlush(ok.at({ text: '可洛，新闻？' }));
    assert.deepEqual([ok.decideCalls.length, ok.searchCalls.length], [1, 1], JSON.stringify(opts));
    assert.equal(ok.store.getControl(searchCapPauseKey(PX)), null);
    await ok.close();
  }
});

test('a Key changed between the decision and the call: the claim refuses, nothing is sent or held, and the reply still goes', async () => {
  const h = pxHarness({ decide: async () => needs(['新闻']) });
  // The decision is bought on the bound Key; the Key differs by the time the call would be claimed.
  const orig = h.ledger.claimSearch;
  let swapped = false;
  h.ledger.claimSearch = (args) => {
    if (!swapped) {
      swapped = true;
      h.ref.key = 'pplx-ANOTHER-FAKE-KEY';
    }
    return orig(args);
  };
  const e = await h.sendAndFlush(h.at({ text: '可洛，新闻？' }));
  assert.equal(swapped, true, 'control: the claim was reached');
  assert.equal(h.state(e), 'completed:sent');
  assert.equal(h.searchCalls.length, 0);
  assert.deepEqual(searchRows(h), []);
  assert.equal(h.store.peekCounter(searchDayCounter(shanghaiDay(T0))), 0, 'no day count');
  assert.equal(h.store.getControl(searchCapPauseKey(PX)), 'search_hard_cap');
  assert.equal(h.store.getControl('paid_paused'), null);
  await h.close();
});
