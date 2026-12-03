// The Perplexity Search API adapter (docs/search-contract.md, "Second provider"): the request, the classification of
// every response shape, and the adapter on the one send loop against the loopback mock. Offline only: the shapes are
// the documentation's, and no request here reaches Perplexity. Every refusal has its accepted control in the same test.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createChatClient } from '../../src/clo-plugin/lib/core/providers/modelChat.js';
import {
  createPerplexitySearchAdapter, PERPLEXITY_BASE, PERPLEXITY_CREDITS, perplexitySearchAdapter as adapter,
} from '../../src/clo-plugin/lib/core/providers/perplexitySearchAdapter.js';
import { searchAdapter } from '../../src/clo-plugin/lib/core/providers/searchAdapter.js';
import { SEARCH_CEILINGS, SEARCH_DEFAULTS, SEARCH_MAX_RESULTS } from '../../src/clo-plugin/lib/core/providers/searchRegistry.js';
import { searchAdapterFor } from '../../src/bot/services.mjs';
import { FAKE_PERPLEXITY_KEY, FAKE_SEARCH_KEY } from '../harness/fake-keys.mjs';
import { PERPLEXITY_ERROR_MARKER, PERPLEXITY_ID_MARKER, result, startMockPerplexity } from '../harness/mock-perplexity.mjs';

const classify = (body, a = adapter) => a.classify(200, body, null);
const noUrl = (r) => !/https?:|example\.org|\.org|\.com/i.test(JSON.stringify(r));

test('the request: POST target /search on the one host, a Bearer Key, and a body of exactly query and max_results', () => {
  const body = adapter.searchBody({ query: '今天的天气', model: 'ignored', maxTokens: 600 });
  assert.deepEqual(body, { query: '今天的天气', max_results: SEARCH_MAX_RESULTS });
  assert.equal(JSON.stringify(body), '{"query":"今天的天气","max_results":5}', 'the bytes, in this key order');
  assert.equal(SEARCH_MAX_RESULTS, 5);
  for (const never of ['model', 'max_tokens', 'search_type', 'messages', 'user', 'country', 'search_domain_filter']) assert.equal(never in body, false, never);
  for (const bad of [{ query: '' }, { query: '   ' }, { query: 5 }, { query: ['a'] }, {}]) assert.throws(() => adapter.searchBody(bad), TypeError, JSON.stringify(bad));
  assert.equal(adapter.requestedModel(body), null, 'no model is called on the other side');

  const { url, headers } = adapter.request(FAKE_PERPLEXITY_KEY, PERPLEXITY_BASE);
  assert.equal(PERPLEXITY_BASE, 'https://api.perplexity.ai');
  assert.equal(url, 'https://api.perplexity.ai/search');
  assert.deepEqual(Object.keys(headers).sort(), ['Authorization', 'Content-Type']);
  assert.equal(headers.Authorization, `Bearer ${FAKE_PERPLEXITY_KEY}`);
  assert.equal(adapter.request('k', 'http://127.0.0.1:9').url, 'http://127.0.0.1:9/search', 'control: loopback, for the mock');
  assert.deepEqual([adapter.kind, adapter.provider, adapter.billing, adapter.retryEvent], ['search', 'perplexity-search', 'per_request', 'search_retry']);
  assert.deepEqual([searchAdapter.provider, searchAdapter.billing], ['openrouter-sonar', 'usage'], 'the Sonar adapter names itself too');
});

test('any other host is refused before a request is built, and the send loop then sends nothing', async () => {
  for (const base of ['https://openrouter.ai/api/v1', 'https://api.perplexity.ai/v1', 'http://api.perplexity.ai', 'https://api.perplexity.ai.evil.example', 'https://evil.example', 'http://user:pw@127.0.0.1:9', 'not a url', '']) {
    assert.throws(() => adapter.request('k', base), /base not allowed/, base);
  }
  assert.doesNotThrow(() => adapter.request('k', PERPLEXITY_BASE), 'control');
  const seen = [];
  const fetch = async (url) => {
    seen.push(url);
    return new Response(JSON.stringify({ id: 'x', results: [result()] }), { status: 200 });
  };
  const wrong = createChatClient({ adapter, fetch, getKey: () => FAKE_PERPLEXITY_KEY, getBaseUrl: () => 'https://openrouter.ai/api/v1' });
  const r = await wrong.post(adapter.searchBody({ query: '查' }), { deadlineAt: Date.now() + 5000 });
  assert.deepEqual([r.kind, r.reason, seen.length], ['not_sent', 'unavailable', 0], 'a Perplexity Key never goes to another host');
  const right = createChatClient({ adapter, fetch, getKey: () => FAKE_PERPLEXITY_KEY, getBaseUrl: () => PERPLEXITY_BASE });
  assert.equal((await right.post(adapter.searchBody({ query: '查' }), { deadlineAt: Date.now() + 5000 })).kind, 'ok', 'control: the one host');
  assert.deepEqual(seen, ['https://api.perplexity.ai/search']);
});

test('success: titles and snippets as one text, one host-label name per kept result, and no URL or id leaves', () => {
  const r = classify({ id: `${PERPLEXITY_ID_MARKER}-1`, results: [
    result({ title: 'Python 3.15 新特性', url: 'https://docs.python.org/3/whatsnew/3.15.html', snippet: '这是第一段正文。\r\n第二行。', date: '2026-10-09', last_updated: '2026-11-19' }),
    result({ title: '下载页', url: 'https://www.example.org/downloads', snippet: '第二个结果的正文。', date: undefined, last_updated: '2026-11-18' }),
  ] });
  assert.equal(r.kind, 'ok');
  assert.equal(r.reason, null);
  assert.equal(r.text, 'Python 3.15 新特性（发布 2026-10-09）\n这是第一段正文。\n第二行。\n\n下载页（更新 2026-11-18）\n第二个结果的正文。');
  assert.deepEqual(r.sources, [{ name: 'python' }, { name: 'example' }]);
  assert.deepEqual([r.message, r.usage, r.finishReason, r.info, r.status], [null, null, null, null, 200], 'no model, no usage, nothing raw');
  assert.equal('parts' in r, false);
  assert.ok(noUrl({ ...r, text: '' }), 'no URL in the names');
  assert.equal(JSON.stringify(r).includes(PERPLEXITY_ID_MARKER), false, 'the response id stays in the adapter');
  // Control: the id was in what was classified.
  assert.ok(PERPLEXITY_ID_MARKER.length > 0 && `${PERPLEXITY_ID_MARKER}-1`.includes(PERPLEXITY_ID_MARKER));
});

test('which results are kept: the first five, with a title, a URL with a usable host and a snippet; one per host', () => {
  const names = (results) => classify({ id: 'x', results }).sources.map((s) => s.name);
  assert.deepEqual(names([result({ url: 'https://a.example.org/1' }), result({ url: 'https://b.example.org/2', snippet: '另一页' })]), ['example'], 'a second result from a host already kept is dropped whole');
  const twice = classify({ id: 'x', results: [result({ url: 'https://example.org/1', snippet: '第一' }), result({ url: 'https://example.org/2', snippet: '第二SECOND' })] });
  assert.equal(twice.text.includes('第二SECOND'), false, 'and its text with it: text and names stay one to one');
  assert.equal(twice.text.includes('第一'), true, 'control: the first one is there');
  const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((h) => result({ url: `https://www.${h}host.com/x`, snippet: `正文${h}` }));
  assert.deepEqual(names(six), ['ahost', 'bhost', 'chost', 'dhost', 'ehost'], 'the sixth is not read');
  const dropped = [
    result({ url: 'https://127.0.0.1/x' }), result({ url: 'ftp://files.example.net/x' }), result({ url: 'not a url' }), result({ url: 7 }),
    result({ title: null, url: 'https://www.notitle.com/x' }), result({ snippet: '   ', url: 'https://www.blank.com/x' }), result({ snippet: undefined, url: 'https://www.nosnippet.com/x' }),
    'a string', null,
  ];
  for (const d of dropped) {
    const r = classify({ id: 'x', results: [d] });
    assert.deepEqual([r.kind, r.reason, r.text, r.sources], ['no_source', 'no_source', null, []], JSON.stringify(d));
  }
  assert.equal(classify({ id: 'x', results: [result()] }).kind, 'ok', 'control: a usable result');
  assert.equal(classify({ id: 'x', results: [] }).kind, 'no_source', 'an empty list is a handled answer with nothing usable');
  // The date is labelled with what it is: a publication date, or else the date the page was last updated. The two are
  // never written the same way, so an old article on a recently updated page does not read as news.
  const both = classify({ id: 'x', results: [result({ date: '2026-11-30', last_updated: '2026-12-01' })] });
  assert.equal(both.text, '示例标题（发布 2026-11-30）\n示例正文。', 'the publication date wins');
  const onlyUpdated = classify({ id: 'x', results: [result({ title: '旧闻：2019 年某事件', date: undefined, last_updated: '2026-12-01' })] });
  assert.equal(onlyUpdated.text, '旧闻：2019 年某事件（更新 2026-12-01）\n示例正文。', 'last_updated is labelled as an update, not as a publication');
  assert.equal(onlyUpdated.text.includes('（2026-12-01）'), false, 'never the bare form');
  assert.equal(classify({ id: 'x', results: [result({ date: null })] }).text, '示例标题（更新 2026-12-01）\n示例正文。', 'null date: the update date, labelled');
  // A date that is not a plain day is not written as one; the update date stands in, labelled. Neither: no date.
  const odd = classify({ id: 'x', results: [result({ date: '<b>2026</b>', last_updated: '2026-12-01' })] });
  assert.equal(odd.text, '示例标题（更新 2026-12-01）\n示例正文。');
  const none = classify({ id: 'x', results: [result({ date: '<b>2026</b>', last_updated: 'yesterday' })] });
  assert.equal(none.text, '示例标题\n示例正文。', 'nothing in another shape is written');
});

test('the cuts: each kept result gets an equal share of resultMaxChars, the whole stays inside it, control characters go', () => {
  const small = createPerplexitySearchAdapter({ resultMaxChars: 100 });
  assert.equal(small.resultMaxChars, 100);
  const long = (c, host) => result({ title: `标题${c}`, url: `https://www.${host}.com/x`, snippet: c.repeat(500), date: undefined, last_updated: undefined });
  const r = classify({ id: 'x', results: [long('甲', 'one'), long('乙', 'two')] }, small);
  const parts = r.text.split('\n\n');
  assert.equal(parts.length, 2);
  assert.equal([...parts[0]].length, 49, 'the separator comes off the limit first, then floor(98 / 2), title inside it');
  assert.equal([...parts[1]].length, 49, 'the last result is not cut by the separator');
  assert.ok(parts[0].startsWith('标题甲\n甲'));
  assert.ok(parts[1].startsWith('标题乙\n乙'), 'the second result is not crowded out by the first');
  assert.ok([...r.text].length <= 100, 'the whole is cut to the limit');
  assert.deepEqual(r.sources, [{ name: 'one' }, { name: 'two' }]);
  // A short result keeps all of it; what it leaves goes to the longer ones. Lengths like the probe's (2026-12-03, one
  // sample: Chinese snippets of 1121 to 4487 characters), five results as the bot asks for, the default limit.
  const real = classify({ id: 'x', results: [
    long('甲', 'one'), result({ title: '短', url: 'https://www.short.com/x', snippet: '只有一句。', date: undefined, last_updated: undefined }),
    ...[['乙', 'two', 4487], ['丙', 'three', 1121], ['丁', 'four', 2076]].map(([c, host, n]) => result({ title: `标题${c}`, url: `https://www.${host}.com/x`, snippet: c.repeat(n), date: undefined, last_updated: undefined })),
  ] });
  const rp = real.text.split('\n\n');
  assert.equal(rp.length, 5);
  assert.equal(rp[1], '短\n只有一句。', 'the short one is whole');
  const room = SEARCH_DEFAULTS.resultMaxChars - 2 * 4;
  assert.equal(rp.reduce((a, p) => a + [...p].length, 0), room, 'the room is used in full');
  assert.equal([...real.text].length, SEARCH_DEFAULTS.resultMaxChars);
  const longShare = Math.floor((room - [...rp[1]].length) / 4);
  for (const i of [0, 2, 3, 4]) assert.ok([...rp[i]].length >= longShare, `long result ${i} got at least ${longShare}, more than an even ${room / 5 | 0}`);
  assert.ok(longShare > Math.floor(SEARCH_DEFAULTS.resultMaxChars / 5), 'control: water-filling gives the long ones more than the equal share');
  assert.deepEqual(real.sources.map((x) => x.name), ['one', 'short', 'two', 'three', 'four'], 'order kept');
  // Astral characters are counted as one each, never split.
  const astral = classify({ id: 'x', results: [result({ title: 't', snippet: '😀'.repeat(300), date: undefined, last_updated: undefined })] }, small);
  assert.equal([...astral.text].length, 100);
  assert.equal(astral.text.isWellFormed(), true);
  // The ceiling holds whatever is asked for; nonsense falls back to the default.
  assert.equal(createPerplexitySearchAdapter({ resultMaxChars: 999999 }).resultMaxChars, SEARCH_CEILINGS.resultMaxChars);
  assert.equal(createPerplexitySearchAdapter({ resultMaxChars: -1 }).resultMaxChars, SEARCH_DEFAULTS.resultMaxChars);
  const ctl = classify({ id: 'x', results: [result({ title: 'a\u0000b​c\nd', snippet: 'x\u0007y‮z', date: undefined, last_updated: undefined })] });
  assert.equal(ctl.text, 'abc d\nxyz', 'control and format characters are removed; a title is one line');
  const titled = classify({ id: 'x', results: [result({ title: '长'.repeat(500), date: undefined, last_updated: undefined })] });
  assert.equal(titled.text.split('\n')[0].length, 120, 'a title is at most 120 code points');
});

test('bad bodies and errors: short scalars only, never the provider\'s words', () => {
  for (const body of [null, 'text', 7, [], { id: 'x' }, { results: 'none' }, { results: { 0: result() } }]) {
    const r = classify(body);
    assert.deepEqual([r.kind, r.reason, r.status, r.text, r.sources], ['error', 'bad_body', 200, null, []], JSON.stringify(body));
  }
  const err = (status, type) => adapter.parseError(status, { error: { message: `words ${PERPLEXITY_ERROR_MARKER}`, type, code: status } });
  assert.deepEqual(err(401, 'unauthorized'), {
    status: 401, message: null, finishReason: null, usage: null, text: null, sources: [], kind: 'error', reason: 'http',
    info: { status: 401, errorType: 'unauthorized', limitSource: null },
  });
  assert.deepEqual(err(402, 'insufficient_credits').info, { status: 402, errorType: 'insufficient_credits', limitSource: PERPLEXITY_CREDITS });
  assert.equal(err(429, 'request_rate_limit_exceeded').info.errorType, 'request_rate_limit_exceeded');
  assert.equal(err(500, `Type With ${PERPLEXITY_ERROR_MARKER}`).info.errorType, null, 'a type that is not a short lower-case word is not kept');
  assert.equal(err(400, 'x'.repeat(41)).info.errorType, null);
  assert.deepEqual([adapter.parseError(200, { error: { message: 'm', type: 'oops' } }).reason, adapter.parseError(500, null).reason], ['provider_error', 'http'], 'an error key in a 200 is a provider error');
  assert.equal(adapter.parseError(500, 'not json').info.errorType, null);
  for (const r of [err(401, 'unauthorized'), err(402, 'x'), err(500, 'y'), adapter.parseError(200, { error: { message: PERPLEXITY_ERROR_MARKER } })]) {
    assert.equal(JSON.stringify(r).includes(PERPLEXITY_ERROR_MARKER), false);
  }
});

test('one adapter per search provider, fixed when the services open', () => {
  assert.equal(searchAdapterFor({ provider: 'perplexity-search', resultMaxChars: 200 }).provider, 'perplexity-search');
  assert.equal(searchAdapterFor({ provider: 'perplexity-search', resultMaxChars: 200 }).resultMaxChars, 200);
  assert.equal(searchAdapterFor({ provider: 'openrouter-sonar', resultMaxChars: 200 }).provider, 'openrouter-sonar', 'control');
  assert.equal(searchAdapterFor(null).provider, 'openrouter-sonar', 'search off: the Sonar adapter stands in, under a Key that is always null');
});

// ---- On the one send loop, against the mock ----

let m;
before(async () => { m = await startMockPerplexity(); });
after(async () => { await m?.stop(); });
const clientOn = (opts = {}) => createChatClient({ adapter, getKey: () => FAKE_PERPLEXITY_KEY, getBaseUrl: () => m.base, retryDelayMs: 1, ...opts });
const post = (c, query = '查一下', opts = {}) => c.post(adapter.searchBody({ query }), { deadlineAt: Date.now() + 5000, ...opts });

test('through the send loop: one POST /search with the Key in its header and the exact body; nothing else is asked', async () => {
  m.setScript(() => ({ results: [result({ title: 'Mock 标题', url: 'https://news.mocknews.com/a', snippet: 'mock 正文' })] }));
  const before = m.requests.length;
  const r = await post(clientOn(), '今天的新闻');
  assert.equal(r.kind, 'ok', JSON.stringify(r));
  assert.deepEqual(r.sources, [{ name: 'mocknews' }]);
  assert.equal(m.requests.length, before + 1);
  const rec = m.requests.at(-1);
  assert.equal(rec.rejected, null, 'the mock accepts only the exact request');
  assert.equal(rec.raw, '{"query":"今天的新闻","max_results":5}');
  assert.equal(rec.headers.authorization, `Bearer ${FAKE_PERPLEXITY_KEY}`);
  assert.notEqual(rec.headers.authorization, `Bearer ${FAKE_SEARCH_KEY}`, 'control: not the OpenRouter search Key');
  assert.equal(rec.url, '/search');
  assert.deepEqual(m.violations, [], 'no /key, no model list, no GET');
});

test('through the send loop: empty, unreadable, each error status and a hang, classified; no status is retried', async () => {
  const cases = [
    [{ results: [] }, ['no_source', 'no_source', 200]],
    [{ rawBody: '<html>not json</html>' }, ['error', 'bad_body', 200]],
    [{ body: { id: 'x' } }, ['error', 'bad_body', 200]],
    [{ body: { error: { message: PERPLEXITY_ERROR_MARKER, type: 'odd' } } }, ['error', 'provider_error', 200]],
    [{ bad400: true }, ['error', 'http', 400]],
    [{ auth401: true }, ['error', 'http', 401]],
    [{ credits402: true }, ['error', 'http', 402]],
    [{ forbidden403: true }, ['error', 'http', 403]],
    [{ rate429: true }, ['error', 'http', 429]],
    [{ error500: true }, ['error', 'http', 500]],
  ];
  for (const [step, want] of cases) {
    m.setScript(() => step);
    const n = m.requests.length;
    const r = await post(clientOn());
    assert.deepEqual([r.kind, r.reason, r.status], want, JSON.stringify(step));
    assert.equal(m.requests.length, n + 1, `${JSON.stringify(step)}: sent once, never again`);
    assert.equal(JSON.stringify(r).includes(PERPLEXITY_ERROR_MARKER), false);
    assert.deepEqual([r.text ?? null, r.sources ?? []], [null, []]);
  }
  m.setScript(() => ({ hang: true }));
  const n = m.requests.length;
  const t = await clientOn().post(adapter.searchBody({ query: '查' }), { deadlineAt: Date.now() + 150 });
  assert.deepEqual([t.kind, t.reason], ['error', 'timeout'], 'the call\'s own deadline');
  assert.equal(m.requests.length, n + 1, 'a request that may have been handled is never sent again');
  const ctl = new AbortController();
  const aborted = clientOn().post(adapter.searchBody({ query: '查' }), { deadlineAt: Date.now() + 5000, signal: ctl.signal });
  setTimeout(() => ctl.abort(), 50);
  assert.equal((await aborted).kind, 'aborted');
  // Control: the same client answers when the mock does.
  m.setScript(() => ({ results: [result()] }));
  assert.equal((await post(clientOn())).kind, 'ok');
  assert.deepEqual(m.violations, []);
});

test('through the send loop: only a connection that provably sent nothing is retried, once, and only when allowed', async () => {
  const refused = () => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect'), { code: 'ECONNREFUSED', syscall: 'connect' }) });
  let calls = 0;
  const flaky = async (url, init) => {
    calls += 1;
    if (calls === 1) throw refused();
    return globalThis.fetch(url, init);
  };
  m.setScript(() => ({ results: [result()] }));
  const n = m.requests.length;
  const r = await createChatClient({ adapter, fetch: flaky, getKey: () => FAKE_PERPLEXITY_KEY, getBaseUrl: () => m.base, retryDelayMs: 1, retryMinMs: 10 })
    .post(adapter.searchBody({ query: '查' }), { deadlineAt: Date.now() + 5000, beforeRetry: () => true });
  assert.deepEqual([r.kind, calls, m.requests.length - n], ['ok', 2, 1], 'control: retried once, one request reached the mock');
  calls = 0;
  const no = await createChatClient({ adapter, fetch: flaky, getKey: () => FAKE_PERPLEXITY_KEY, getBaseUrl: () => m.base, retryDelayMs: 1, retryMinMs: 10 })
    .post(adapter.searchBody({ query: '查' }), { deadlineAt: Date.now() + 5000, beforeRetry: () => false });
  assert.deepEqual([no.kind, no.reason, calls], ['not_sent', 'connect', 1], 'the retry check said no: nothing was sent');
  const none = await createChatClient({ adapter, fetch: async () => { throw refused(); }, getKey: () => null, getBaseUrl: () => m.base }).post(adapter.searchBody({ query: '查' }));
  assert.deepEqual([none.kind, none.reason], ['not_sent', 'unavailable'], 'no Key: nothing leaves');
});
