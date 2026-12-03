// The Perplexity mock answers the documented shapes, refuses what the project must never send, and counts as a
// violation every request that is not POST /search (a Key read, a model list, a GET). Loopback only; the Keys are fakes.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { FAKE_PERPLEXITY_KEY } from '../harness/fake-keys.mjs';
import { BODY_KEYS, PERPLEXITY_ERROR_MARKER, PERPLEXITY_ID_MARKER, PERPLEXITY_STEP_NAMES, PERPLEXITY_STEPS, result, startMockPerplexity } from '../harness/mock-perplexity.mjs';

let m;
before(async () => { m = await startMockPerplexity(); });
after(async () => { await m?.stop(); });

const call = async (body, { headers = {}, method = 'POST', path = '/search' } = {}) => {
  const res = await fetch(`${m.base}${path}`, {
    method,
    headers: { Authorization: `Bearer ${FAKE_PERPLEXITY_KEY}`, 'Content-Type': 'application/json', ...headers },
    ...(method === 'POST' ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, text, json };
};
const GOOD = { query: '查', max_results: 5 };

test('the default answer is the documented shape: an id and results with title, url, snippet and dates', async () => {
  const r = await call(GOOD);
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json), ['id', 'results']);
  assert.ok(r.json.id.includes(PERPLEXITY_ID_MARKER));
  assert.deepEqual(Object.keys(r.json.results[0]).sort(), ['date', 'last_updated', 'snippet', 'title', 'url']);
  assert.deepEqual(result({ title: 't' }).title, 't');
  const rec = m.requests.at(-1);
  assert.deepEqual([rec.kind, rec.rejected, rec.reply.status, rec.url], ['perplexity', null, 200, '/search']);
  assert.deepEqual(rec.body, GOOD);
  assert.deepEqual(BODY_KEYS, ['query', 'max_results']);
});

test('only the exact request is answered as a search: a Bearer Key and a body of query and max_results', async () => {
  const cases = [
    ['no_key', GOOD, { headers: { Authorization: '' } }, 401],
    ['x_api_key', GOOD, { headers: { 'x-api-key': 'k' } }, 400],
    ['bad_json', '{not json', {}, 400],
    ['bad_json', [GOOD], {}, 400],
    ['field:search_type', { ...GOOD, search_type: 'fast' }, {}, 400],
    ['field:model', { ...GOOD, model: 'sonar' }, {}, 400],
    ['missing_field', { query: '查' }, {}, 400],
    ['query', { query: ['a', 'b'], max_results: 5 }, {}, 400],
    ['query', { query: ' ', max_results: 5 }, {}, 400],
    ['max_results', { query: '查', max_results: 0 }, {}, 400],
    ['max_results', { query: '查', max_results: '5' }, {}, 400],
  ];
  for (const [why, body, opts, status] of cases) {
    const before = m.rejected().length;
    const r = await call(body, opts);
    assert.equal(r.status, status, why);
    assert.equal(m.rejected().length, before + 1, why);
    assert.equal(m.rejected().at(-1).rejected, why);
  }
  const before = m.rejected().length;
  assert.equal((await call(GOOD)).status, 200, 'control: the exact request');
  assert.equal(m.rejected().length, before);
  assert.equal(m.searchRequests().at(-1).body.query, '查');
});

test('every scripted step answers as named, with the leak marker in each error message', async () => {
  const statuses = { bad400: 400, auth401: 401, credits402: 402, forbidden403: 403, rate429: 429, error500: 500 };
  assert.deepEqual([...PERPLEXITY_STEP_NAMES].sort(), Object.keys(statuses).sort());
  for (const name of PERPLEXITY_STEP_NAMES) {
    m.setScript(() => ({ [name]: true }));
    const r = await call(GOOD);
    assert.equal(r.status, statuses[name], name);
    assert.equal(r.json.error.code, statuses[name], name);
    assert.ok(r.json.error.message.includes(PERPLEXITY_ERROR_MARKER), name);
    assert.match(r.json.error.type, /^[a-z_]+$/, name);
    assert.equal(PERPLEXITY_STEPS[name]().status, statuses[name]);
  }
  m.setScript(() => ({ results: [] }));
  assert.deepEqual((await call(GOOD)).json.results, [], 'a 200 with no results');
  m.setScript(() => ({ rawBody: 'plain text' }));
  const raw = await call(GOOD);
  assert.deepEqual([raw.status, raw.text, raw.json], [200, 'plain text', null]);
  m.setScript(() => ({ body: { unexpected: true } }));
  assert.deepEqual((await call(GOOD)).json, { unexpected: true });
  m.setScript(() => ({ error: { status: 503, body: { error: { message: 'x', type: 'unavailable', code: 503 } } } }));
  assert.equal((await call(GOOD)).status, 503);
  m.setScript((rec, n) => ({ results: [result({ title: `${rec.body.query}-${n}` })] }));
  const scripted = await call(GOOD);
  assert.equal(scripted.json.results[0].title, `查-${m.requests.length}`, 'the script sees the request and its number');
});

test('a hang is never answered until the caller gives up', async () => {
  m.setScript(() => ({ hang: true }));
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 150);
  await assert.rejects(fetch(`${m.base}/search`, { method: 'POST', headers: { Authorization: `Bearer ${FAKE_PERPLEXITY_KEY}` }, body: JSON.stringify(GOOD), signal: ctl.signal }));
  clearTimeout(t);
  assert.equal(m.requests.at(-1).reply.status, null);
  m.setScript(() => ({ results: [result()] }));
  assert.equal((await call(GOOD)).status, 200, 'control: answered again');
});

test('anything but POST /search is a violation: a Key read, a model list, a GET, a query string', async () => {
  const fresh = await startMockPerplexity();
  try {
    assert.deepEqual(fresh.violations, [], 'control: none yet');
    assert.equal((await fetch(`${fresh.base}/search`, { method: 'POST', headers: { Authorization: 'Bearer k' }, body: JSON.stringify(GOOD) })).status, 200);
    assert.deepEqual(fresh.violations, [], 'control: a search is not one');
    const tries = [['GET', '/key'], ['GET', '/v1/key'], ['GET', '/models'], ['GET', '/search'], ['POST', '/chat/completions'], ['POST', '/v1/responses'], ['POST', '/search?x=1'], ['DELETE', '/search']];
    for (const [method, path] of tries) {
      const res = await fetch(`${fresh.base}${path}`, { method, headers: { Authorization: 'Bearer k' }, ...(method === 'POST' ? { body: JSON.stringify(GOOD) } : {}) });
      assert.equal(res.status, 404, `${method} ${path}`);
    }
    assert.deepEqual(fresh.violations, tries.map(([method, url]) => ({ method, url })));
    assert.equal(fresh.requests.length, 1, 'none of them was recorded as a search');
  } finally {
    await fresh.stop();
  }
});
