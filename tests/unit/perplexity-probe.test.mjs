// The Perplexity Search API probe (src/tools/perplexity-probe.mjs), entirely against a loopback mock server: no real
// network, no real .env. Every refusal has its accepted run in the same file, and every "not in the results" has the
// proof that the mock did return it.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import {
  BODY_KEYS, buildPlan, CALLS, main, MAX_CALLS, PERPLEXITY_HOST, presendRefusal, PRICE_MICROS, PROBE_KEY_NAME, resolveEndpoint, RESULT_FILE,
  sanitizeResult, searchFacts, searchOnlyFetch, TEST_BASE_NAME,
} from '../../src/tools/perplexity-probe.mjs';
import { perplexitySearchAdapter } from '../../src/clo-plugin/lib/core/providers/perplexitySearchAdapter.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TEST_KEY = 'pplx-FAKE-PROBE-KEY-FOR-LOCAL-MOCK-ONLY';
const OTHER_KEY = 'pplx-FAKE-SEARCH-KEY-NEVER-READ';
const TITLE = 'Planted-Title-Olympics';
const TITLE_ZH = '奥运会官方新闻稿';
const SNIPPET = 'Planted snippet text about Paris 巴黎举办了最近一届夏季奥运会。';
const URL_A = 'https://planted-host.example.org/olympics/paris';
const URL_B = 'https://planted-host.example.org/other';
const URL_C = 'https://second-host.example.net/page';
const RESPONSE_ID = 'f5b2dc0f-0b81-4a70-b8b0-10be52b8ce08';
const ERROR_TEXT = 'Invalid API key provided. Ensure your API key is correct.';

const roots = [];
const servers = [];
after(() => {
  roots.forEach((r) => rmSync(r, { recursive: true, force: true }));
  servers.forEach((s) => s.close());
});

function makeRoot({ env = `${PROBE_KEY_NAME}=${TEST_KEY}\nCLO_SEARCH_PERPLEXITY_API_KEY=${OTHER_KEY}\n` } = {}) {
  const root = join(mkdtempSync(join(tmpdir(), 'clo-pplx-probe-')), 'a b');
  mkdirSync(root, { recursive: true });
  roots.push(root);
  if (env !== null) writeFileSync(join(root, '.env'), env, { mode: 0o600 });
  return root;
}

const okBody = () => ({
  id: RESPONSE_ID,
  results: [
    { title: TITLE, url: URL_A, snippet: SNIPPET, date: '2026-06-10', last_updated: '2026-11-18' },
    { title: TITLE_ZH, url: URL_B, snippet: 'abcde', last_updated: '2026-11-19' },
    { title: 'Third', url: URL_C, snippet: '0123456789' },
  ],
  usage: { cost: 0.005 },
});

// A loopback mock of api.perplexity.ai. Records every request; `answer(n, request)` scripts request n (from 1).
async function mockPerplexity(answer = () => ({ status: 200, body: okBody() })) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      const request = { method: req.method, url: req.url, headers: req.headers, raw, body: raw ? JSON.parse(raw) : null };
      requests.push(request);
      const a = answer(requests.length, request);
      const text = typeof a.body === 'string' ? a.body : JSON.stringify(a.body);
      res.writeHead(a.status, { 'Content-Type': 'application/json' });
      res.end(text);
      request.sent = text;
    });
  });
  servers.push(server);
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return { base: `http://127.0.0.1:${server.address().port}`, requests };
}

async function run(argv, { root = makeRoot(), env = {}, mock } = {}) {
  let out = '';
  let err = '';
  const code = await main(argv, {
    env: { CLO_TEST_ROOT: root, ...(mock ? { [TEST_BASE_NAME]: mock.base } : {}), ...env },
    stdout: { write: (s) => { out += s; } },
    stderr: { write: (s) => { err += s; } },
  });
  return { code, out, err, root, results: () => resultLines(root), raw: () => readFileSync(resultFile(root), 'utf8') };
}

const resultFile = (root) => join(root, 'captures', RESULT_FILE);
function resultLines(root) {
  try {
    return readFileSync(resultFile(root), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}

const APPROVED = ['--approve', '--max-usd', '0.015', '--balance-attested'];

test('the plan: three fixed bodies of query and max_results only, and a bound of three times the price', () => {
  const plan = buildPlan();
  assert.equal(MAX_CALLS, 3);
  assert.equal(PRICE_MICROS, 5000);
  assert.deepEqual(plan.calls.map((c) => c.id), ['zh_news', 'en', 'few_results']);
  for (const c of plan.calls) {
    assert.deepEqual(Object.keys(c.body).sort(), [...BODY_KEYS]);
    assert.equal(typeof c.body.query, 'string');
    assert.ok(Number.isInteger(c.body.max_results) && c.body.max_results >= 1 && c.body.max_results <= 5, c.id);
  }
  assert.equal(plan.totalWorstMicros, 15000);
  // Each body is exactly what the bot's adapter would send for that query: the probe sees the bot's request shape.
  for (const c of plan.calls) assert.deepEqual(c.body, perplexitySearchAdapter.searchBody({ query: c.body.query }), c.id);
  assert.equal(plan.calls[0].body.max_results, 5, 'the bot asks for 5');
  assert.ok(/[一-鿿]/.test(plan.calls[0].body.query) && /^[\x20-\x7e]+$/.test(plan.calls[1].body.query), 'one Chinese query and one English');
});

test('without --approve it prints the plan, makes no request and does not read .env', async () => {
  const mock = await mockPerplexity();
  // .env as a folder: a read would throw. Control below: the same root fails once the approved run reads it.
  const root = makeRoot({ env: null });
  mkdirSync(join(root, '.env'));
  const r = await run([], { root, mock });
  assert.equal(r.code, 0, r.err);
  for (const c of CALLS) assert.ok(r.out.includes(JSON.stringify(c.body)), `the exact body of ${c.id} is printed`);
  assert.ok(r.out.includes(PERPLEXITY_HOST) && /POST \/search/.test(r.out), 'the host and the request');
  assert.match(r.out, /Headers \(names\): Authorization, Content-Type/);
  assert.match(r.out, /^Bound: \$0\.0150 = 3 requests x \$0\.0050/m);
  assert.match(r.out, /NO key-limit check and no \/key request/);
  assert.match(r.out, /--balance-attested/);
  assert.match(r.out, /no request was made and \.env was not read/);
  assert.equal(mock.requests.length, 0);
  assert.deepEqual(resultLines(root), [], 'no capture either');
  const approved = await run(APPROVED, { root, mock }).catch(() => ({ code: 'threw' }));
  assert.notEqual(approved.code, 0, 'control: an approved run does read .env');
  assert.equal(mock.requests.length, 0);
});

test('refusals before any request: no cap, a cap below the bound, no attestation, a proxy, no probe Key, free text', async () => {
  const mock = await mockPerplexity();
  const noCap = await run(['--approve', '--balance-attested'], { mock });
  assert.equal(noCap.code, 2);
  assert.match(noCap.err, /--max-usd/);
  const low = await run(['--approve', '--max-usd', '0.014', '--balance-attested'], { mock });
  assert.equal(low.code, 2);
  assert.match(low.err, /bound \$0\.0150 is above --max-usd/);
  // Not attested: refused before .env is read (.env is a folder here, a read would throw).
  const folderRoot = makeRoot({ env: null });
  mkdirSync(join(folderRoot, '.env'));
  const bare = await run(['--approve', '--max-usd', '0.015'], { mock, root: folderRoot });
  assert.equal(bare.code, 2);
  assert.match(bare.err, /--balance-attested/);
  assert.match(bare.err, /\.env was not read/);
  const proxy = await run(APPROVED, { mock, env: { HTTPS_PROXY: 'http://127.0.0.1:1' } });
  assert.equal(proxy.code, 2);
  assert.match(proxy.err, /proxy/);
  // Another Perplexity Key alone is not enough: the probe never borrows it.
  const noKey = await run(APPROVED, { mock, root: makeRoot({ env: `CLO_SEARCH_PERPLEXITY_API_KEY=${OTHER_KEY}\nCLO_TEST_API_KEY=${OTHER_KEY}x\n` }) });
  assert.equal(noKey.code, 2);
  assert.match(noKey.err, /CLO_TEST_PERPLEXITY_API_KEY is empty/);
  assert.ok(!noKey.err.includes(OTHER_KEY));
  const text = await run([...APPROVED, 'search this for me'], { mock });
  assert.equal(text.code, 2);
  assert.match(text.err, /no free text/);
  assert.equal(mock.requests.length, 0, 'none of them sent anything');
  // Control: the same mock, the cap equal to the bound, attested, and the run goes through.
  const ok = await run(APPROVED, { mock });
  assert.equal(ok.code, 0, `${ok.out}${ok.err}`);
  assert.equal(mock.requests.length, 3);
});

test('a full run against the mock: three exact POST /search bodies with the probe Key, and a capture of names and numbers only', async () => {
  const mock = await mockPerplexity((n) => ({ status: 200, body: n === 3 ? { id: RESPONSE_ID, results: [] } : okBody() }));
  const r = await run(APPROVED, { mock });
  assert.equal(r.code, 0, `${r.out}${r.err}`);
  assert.equal(mock.requests.length, 3, 'three requests, nothing retried, no /key');
  assert.deepEqual(mock.requests.map((q) => [q.method, q.url]), [['POST', '/search'], ['POST', '/search'], ['POST', '/search']]);
  assert.deepEqual(mock.requests.map((q) => q.body), CALLS.map((c) => c.body));
  assert.deepEqual(mock.requests.map((q) => q.raw), CALLS.map((c) => JSON.stringify(c.body)), 'the bytes are the planned body and nothing else');
  assert.ok(mock.requests.every((q) => q.headers.authorization === `Bearer ${TEST_KEY}`), 'the probe Key, never another');
  assert.ok(mock.requests.every((q) => q.headers['content-type'] === 'application/json'));

  // Positive control: the mock did return the planted texts, and it did receive the Key and the query.
  for (const planted of [TITLE, TITLE_ZH, SNIPPET, URL_A, 'planted-host', RESPONSE_ID]) assert.ok(mock.requests[0].sent.includes(planted), planted);
  assert.ok(mock.requests[0].raw.includes(CALLS[0].body.query));

  const raw = r.raw();
  const hidden = [TEST_KEY, OTHER_KEY, 'pplx-', TITLE, TITLE_ZH, 'Planted', SNIPPET, '巴黎', URL_A, URL_B, URL_C, 'planted-host', 'second-host', 'example', 'https://', RESPONSE_ID,
    ...CALLS.map((c) => c.body.query), '夏季奥运会', 'Python'];
  for (const secret of hidden) {
    assert.ok(!raw.includes(secret), `capture: ${secret}`);
    // The plan on the console names the real host and prints the fixed queries; nothing else from this list.
    if (secret !== 'https://' && !CALLS.some((c) => c.body.query.includes(secret) || secret.includes(c.body.query))) assert.ok(!r.out.includes(secret) && !r.err.includes(secret), `console: ${secret}`);
  }

  const lines = r.results();
  const start = lines.find((l) => l.kind === 'run_start');
  assert.equal(start.keyPreflight, 'none');
  assert.equal(start.balanceAttested, true);
  assert.equal(start.testMode, true);
  const first = lines.find((l) => l.id === 'zh_news');
  assert.equal(first.httpStatus, 200);
  assert.equal(first.class, 'ok');
  assert.equal(first.resultCount, 3);
  assert.deepEqual([first.titleCount, first.urlCount, first.snippetCount, first.dateCount, first.lastUpdatedCount], [3, 3, 3, 1, 2]);
  assert.deepEqual(first.resultKeys, ['title', 'url', 'snippet', 'date', 'last_updated']);
  assert.ok(first.resultTypes.includes('snippet:string'));
  assert.deepEqual([first.snippetCharsMin, first.snippetCharsMax, first.snippetCharsTotal], [5, [...SNIPPET].length, [...SNIPPET].length + 15]);
  assert.equal(first.snippetCharsMean, Math.round(([...SNIPPET].length + 15) / 3));
  assert.equal(first.distinctHosts, 2, 'hosts are counted, never named');
  assert.equal(first.idPresent, true);
  assert.deepEqual(first.usageLikeKeys, ['usage'], 'a usage-like top-level key is recorded by name');
  assert.deepEqual(first.usageKeys, ['cost']);
  assert.equal(first.countedUsd, 0.005);
  assert.equal(first.billing, 'fixed_price');
  assert.equal(typeof first.durationMs, 'number');
  const few = lines.find((l) => l.id === 'few_results');
  assert.deepEqual([few.class, few.resultCount, few.distinctHosts, few.snippetCharsMin], ['empty', 0, 0, null]);
  assert.deepEqual(few.usageLikeKeys, []);
  const summary = lines.at(-1);
  assert.deepEqual([summary.kind, summary.completed, summary.sentCount, summary.okCount, summary.totalUsd], ['summary', true, 3, 3, 0.015]);
  assert.match(r.out, /Counted spend: \$0\.0150/);
});

test('400, 401 and 429 are listed as documented not billed and counted at 0; 401 stops the run and nothing is retried', async () => {
  const mock = await mockPerplexity(() => ({ status: 401, body: { error: { message: ERROR_TEXT, type: 'invalid_api_key', code: 401 } } }));
  const r = await run(APPROVED, { mock });
  assert.equal(r.code, 1);
  assert.equal(mock.requests.length, 1, 'sent once, and the run stopped');
  assert.ok(mock.requests[0].sent.includes(ERROR_TEXT), 'control: the mock sent the provider text');
  const call = r.results().find((l) => l.kind === 'call');
  assert.deepEqual([call.httpStatus, call.class, call.billing, call.countedUsd, call.errorType, call.errorCode], [401, 'key_rejected', 'documented_not_billed', 0, 'invalid_api_key', 401]);
  assert.ok(!r.raw().includes('Invalid API key') && !r.out.includes('Invalid API key'), 'no provider text');
  assert.match(r.out, /documented as not billed/);
  const summary = r.results().at(-1);
  assert.deepEqual([summary.stopReason, summary.notBilledCount, summary.totalUsd], ['key_rejected', 1, 0]);

  // A 400 does not stop the run; the others still go out, each once.
  const mixed = await mockPerplexity((n) => (n === 1 ? { status: 400, body: { error: { message: 'query validation', type: 'invalid_request', code: 400 } } } : { status: 200, body: okBody() }));
  const m = await run(APPROVED, { mock: mixed });
  assert.equal(m.code, 0, `${m.out}${m.err}`);
  assert.equal(mixed.requests.length, 3);
  assert.deepEqual(m.results().filter((l) => l.kind === 'call').map((l) => l.countedUsd), [0, 0.005, 0.005]);

  const limited = await mockPerplexity(() => ({ status: 429, body: { error: { message: 'slow down', type: 'rate_limited', code: 429 } } }));
  const l = await run(APPROVED, { mock: limited });
  assert.equal(l.code, 1);
  assert.equal(limited.requests.length, 1);
  assert.equal(l.results().find((x) => x.kind === 'call').billing, 'documented_not_billed');
});

test('any other answer that is not HTTP 200 is counted at its bound and never retried; 402 stops the run', async () => {
  const mock = await mockPerplexity((n) => (n === 1 ? { status: 500, body: 'upstream <html> failure' } : { status: 200, body: okBody() }));
  const r = await run(APPROVED, { mock });
  assert.equal(r.code, 0, `${r.out}${r.err}`);
  assert.equal(mock.requests.length, 3, 'the 500 was not sent again');
  const calls = r.results().filter((l) => l.kind === 'call');
  assert.deepEqual([calls[0].httpStatus, calls[0].class, calls[0].billing, calls[0].countedUsd], [500, 'server_error', 'counted_at_bound', 0.005]);
  assert.ok(!r.raw().includes('upstream'));
  const summary = r.results().at(-1);
  assert.deepEqual([summary.missingCount, summary.countedAtWorstUsd, summary.totalUsd], [1, 0.005, 0.015]);

  const empty = await mockPerplexity(() => ({ status: 402, body: { error: { message: 'out of credits', type: 'insufficient_credits', code: 402 } } }));
  const e = await run(APPROVED, { mock: empty });
  assert.equal(e.code, 1);
  assert.equal(empty.requests.length, 1);
  const call = e.results().find((l) => l.kind === 'call');
  assert.deepEqual([call.class, call.billing, call.countedUsd], ['credits', 'counted_at_bound', 0.005]);

  // A 200 that is not JSON, or has no results list, is still a billed 200.
  const odd = await mockPerplexity((n) => (n === 1 ? { status: 200, body: 'not json' } : { status: 200, body: { id: RESPONSE_ID, results: 'none' } }));
  const o = await run(APPROVED, { mock: odd });
  assert.deepEqual(o.results().filter((l) => l.kind === 'call').map((l) => [l.class, l.countedUsd]), [['bad_json', 0.005], ['bad_body', 0.005], ['bad_body', 0.005]]);
});

test('a network failure is counted at its bound, stops the run and is not retried', async () => {
  // A loopback port with nothing listening.
  const dead = await mockPerplexity();
  const base = dead.base;
  await new Promise((done) => servers.pop().close(done));
  const r = await run(APPROVED, { mock: { base } });
  assert.equal(r.code, 1);
  const calls = r.results().filter((l) => l.kind === 'call');
  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0].httpStatus, calls[0].class, calls[0].billing, calls[0].countedUsd], [null, 'network', 'counted_at_bound', 0.005]);
  // Control: a listening mock gets all three.
  const live = await mockPerplexity();
  assert.equal((await run(APPROVED, { mock: live })).code, 0);
  assert.equal(live.requests.length, 3);
});

test('the fetch wrapper lets through POST /search on the one host only', async () => {
  const seen = [];
  const inner = async (url, init) => { seen.push([url, init.method, init.redirect]); return new Response('{}'); };
  const http = searchOnlyFetch('http://127.0.0.1:9', inner);
  assert.throws(() => http('http://127.0.0.1:9/search', { method: 'GET' }), /only POST/);
  assert.throws(() => http('http://127.0.0.1:9/search'), /only POST/);
  assert.throws(() => http('http://127.0.0.1:9/key', { method: 'POST' }), /refused/);
  assert.throws(() => http('http://127.0.0.1:9/search/x', { method: 'POST' }), /refused/);
  assert.throws(() => http('http://127.0.0.1:9/search?a=1', { method: 'POST' }), /refused/);
  assert.throws(() => http('http://127.0.0.1:10/search', { method: 'POST' }), /refused/);
  assert.throws(() => http('https://api.perplexity.ai/search', { method: 'POST' }), /refused/);
  assert.equal(seen.length, 0);
  // Control: the one allowed request passes, with redirects refused.
  await http('http://127.0.0.1:9/search', { method: 'POST' });
  assert.deepEqual(seen, [['http://127.0.0.1:9/search', 'POST', 'error']]);
  assert.throws(() => searchOnlyFetch(PERPLEXITY_HOST, inner)('https://api.perplexity.ai/key', { method: 'GET' }), /refused/);
});

test('a body that differs from the plan, or carries another field, is not sent; the planned body passes', () => {
  const [call] = buildPlan().calls;
  assert.equal(presendRefusal({ ...call.body }, call), null, 'control');
  assert.equal(presendRefusal({ ...call.body, query: 'other' }, call), 'body_changed');
  assert.equal(presendRefusal({ ...call.body, max_results: 20 }, call), 'body_changed');
  assert.equal(presendRefusal({ ...call.body, country: 'US' }, call), 'body_field');
  const widened = { ...call, body: { ...call.body, search_domain_filter: ['x'] } };
  assert.equal(presendRefusal(widened.body, widened), 'body_field', 'also when the plan itself was widened');
  const swapped = { ...call, body: { query: 'not a fixed text', max_results: 3 } };
  assert.equal(presendRefusal(swapped.body, swapped), 'body_not_fixed');
});

test('results keep listed keys and plain ASCII scalars only, and facts never carry text', () => {
  const out = sanitizeResult({ kind: 'call', class: 'ok', reason: '巴黎', errorType: 'pplx-abc', text: 'answer', title: 'x', resultKeys: ['title', 'pplx-x', '标题', 'has space'], resultCount: 3 });
  assert.deepEqual(out, { kind: 'call', class: 'ok', resultKeys: ['title'], resultCount: 3 });
  const facts = JSON.stringify(searchFacts(okBody()));
  for (const planted of [TITLE, SNIPPET, 'planted-host', RESPONSE_ID]) assert.ok(!facts.includes(planted), planted);
  assert.ok(JSON.stringify(okBody()).includes('planted-host'), 'control');
});

test('the address: fixed outside test mode, loopback only inside it', async () => {
  assert.equal(resolveEndpoint({}).baseUrl, 'https://api.perplexity.ai');
  assert.throws(() => resolveEndpoint({ [TEST_BASE_NAME]: 'http://127.0.0.1:9' }), /only allowed in test mode/);
  assert.throws(() => resolveEndpoint({ CLO_TEST_ROOT: '/x', [TEST_BASE_NAME]: 'https://api.perplexity.ai' }), /loopback/);
  assert.throws(() => resolveEndpoint({ CLO_TEST_ROOT: '/x', [TEST_BASE_NAME]: 'http://192.0.2.1:80' }), /loopback/);
  assert.throws(() => resolveEndpoint({ CLO_TEST_ROOT: '/x' }), /loopback/);
  assert.throws(() => resolveEndpoint({ CLO_TEST_ROOT: '/x', [TEST_BASE_NAME]: 'http://127.0.0.1:9/v1' }), /loopback/);
  assert.equal(resolveEndpoint({ CLO_TEST_ROOT: '/x', [TEST_BASE_NAME]: 'http://127.0.0.1:9' }).baseUrl, 'http://127.0.0.1:9');
  // Through the command line: a non-loopback test base is refused before .env is read and before any request.
  const mock = await mockPerplexity();
  const folderRoot = makeRoot({ env: null });
  mkdirSync(join(folderRoot, '.env'));
  const r = await run(APPROVED, { root: folderRoot, env: { [TEST_BASE_NAME]: 'https://api.perplexity.ai' } });
  assert.equal(r.code, 2);
  assert.match(r.err, /loopback/);
  assert.deepEqual(r.results(), []);
  // Control: the loopback base is accepted.
  assert.equal((await run(APPROVED, { mock })).code, 0);
});

test('the wrappers are ASCII with LF, go through _env and run the tool on the private Node', () => {
  for (const name of ['perplexity-probe.ps1', 'perplexity-probe.sh']) {
    const bytes = readFileSync(join(ROOT, 'scripts', name));
    assert.ok(bytes.length > 0 && bytes.every((b) => b < 128), `${name} is ASCII`);
    assert.ok(!bytes.includes(13), `${name} has no CR`);
    const text = bytes.toString();
    assert.match(text, /_env\.(ps1|sh)/, name);
    assert.match(text, /src[\\/]tools[\\/]perplexity-probe\.mjs/, name);
  }
  assert.ok(Buffer.from('a\r\n').includes(13), 'positive control: a CR is caught');
  const ps1 = readFileSync(join(ROOT, 'scripts', 'perplexity-probe.ps1'), 'utf8');
  assert.match(ps1, /\$NodeExe/);
  assert.match(ps1, /\$BalanceAttested\) \{ \$probeArgs \+= '--balance-attested' \}/);
  const sh = readFileSync(join(ROOT, 'scripts', 'perplexity-probe.sh'), 'utf8');
  assert.equal(sh.split('\n')[0], '#!/usr/bin/env bash');
  assert.match(sh, /exec "\$CLO_NODE"/);
});
