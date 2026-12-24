// The three model and search mocks keep an idle connection for two minutes and keep keep-alive itself
// (tests/harness/keep-alive.mjs says why: with Node's default of 5 seconds, a request sent about that long after the
// one before it could go out on a connection the mock had just closed). This file checks the setting only, and
// nothing in it waits: it reads the servers' settings and the headers of their answers, and counts connections. The
// reproduction that blocks the process for 6 seconds is not part of the suite. Loopback only.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Agent, createServer, request } from 'node:http';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import '../harness/net-guard.mjs';
import { holdKeepAlive, MOCK_HEADERS_TIMEOUT_MS, MOCK_KEEP_ALIVE_MS } from '../harness/keep-alive.mjs';
import { startMockAnthropic } from '../harness/mock-anthropic.mjs';
import { startMockOpenRouter } from '../harness/mock-openrouter.mjs';
import { startMockPerplexity } from '../harness/mock-perplexity.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

// One route per mock; the status does not matter here (a catalog, a refused read without a Key, a route that is not
// there), only how the connection is treated.
const MOCKS = [
  ['mock-openrouter', startMockOpenRouter, (base) => `${base}/models`],
  ['mock-anthropic', startMockAnthropic, (base) => `${base}/v1/models/claude-haiku-5-5`],
  ['mock-perplexity', startMockPerplexity, (base) => `${base}/nothing-here`],
];

// A plain HTTP GET that returns the answer's own headers; the body is read to the end so the connection is free.
const get = (url, agent) => new Promise((ok, fail) => {
  const req = request(url, { agent, method: 'GET' }, (res) => {
    res.resume();
    res.on('end', () => ok({ status: res.statusCode, headers: res.headers }));
  });
  req.on('error', fail);
  req.end();
});

test('the settings: two minutes of keep-alive, and the wait for headers above it', () => {
  assert.equal(MOCK_KEEP_ALIVE_MS, 120000);
  assert.ok(MOCK_HEADERS_TIMEOUT_MS > MOCK_KEEP_ALIVE_MS);
});

for (const [name, start, urlOf] of MOCKS) {
  test(`${name}: says timeout=120 in every answer, closes no connection, and three requests arrive on one`, async () => {
    const mock = await start();
    const agent = new Agent({ keepAlive: true, maxSockets: 1 });
    try {
      const t = mock.timeouts();
      assert.equal(t.keepAliveTimeout, MOCK_KEEP_ALIVE_MS);
      assert.equal(t.headersTimeout, MOCK_HEADERS_TIMEOUT_MS);
      assert.ok(t.requestTimeout === 0 || t.requestTimeout >= t.headersTimeout, 'the whole-request limit is not below the wait for headers');
      assert.equal(mock.connections(), 0);
      const url = urlOf(mock.base);
      for (let i = 0; i < 3; i += 1) {
        const res = await get(url, agent);
        assert.equal(res.headers.connection, 'keep-alive', `answer ${i + 1} (HTTP ${res.status})`);
        assert.equal(res.headers['keep-alive'], `timeout=${MOCK_KEEP_ALIVE_MS / 1000}`, `answer ${i + 1}`);
      }
      assert.equal(mock.connections(), 1, 'three requests, one connection');
      // Control for the counter: a client that asks for no keep-alive opens a connection per request.
      const oneShot = new Agent({ keepAlive: false });
      for (let i = 0; i < 2; i += 1) assert.equal((await get(url, oneShot)).headers.connection, 'close');
      assert.equal(mock.connections(), 3, 'control: two requests without keep-alive, two more connections');
      oneShot.destroy();
      // The process's own fetch, which the in-process `clo` commands of the e2e tests use: it reads the same header
      // and reuses connections too. It may open a second one when a request starts before the connection of the one
      // before it is handed back (seen here: 6 fetches in a row, 2 connections), so the count is bounded, not exact.
      const before = mock.connections();
      const FETCHES = 6;
      for (let i = 0; i < FETCHES; i += 1) {
        const res = await fetch(url);
        await res.arrayBuffer();
        assert.equal(res.headers.get('keep-alive'), `timeout=${MOCK_KEEP_ALIVE_MS / 1000}`);
      }
      const opened = mock.connections() - before;
      assert.ok(opened >= 1 && opened < FETCHES, `${FETCHES} fetches reused a connection (${opened} opened)`);
    } finally {
      agent.destroy();
      // With idle connections held for two minutes, stop() must still end at once: it closes them itself.
      await mock.stop();
    }
    await assert.rejects(fetch(urlOf(mock.base)), 'after stop() nothing listens');
  });
}

test('control: a server without the setting says its own shorter time, so the header read above follows the setting', async () => {
  const bare = createServer((req, res) => res.end('ok'));
  const held = createServer((req, res) => res.end('ok'));
  const kept = holdKeepAlive(held);
  await Promise.all([bare, held].map((s) => new Promise((r) => { s.listen(0, '127.0.0.1', r); })));
  const agent = new Agent({ keepAlive: true });
  try {
    assert.ok(bare.keepAliveTimeout < MOCK_KEEP_ALIVE_MS, 'Node\'s default is shorter (5 seconds on Node 24)');
    const plain = await get(`http://127.0.0.1:${bare.address().port}/`, agent);
    assert.equal(plain.headers['keep-alive'], `timeout=${Math.floor(bare.keepAliveTimeout / 1000)}`);
    assert.notEqual(plain.headers['keep-alive'], `timeout=${MOCK_KEEP_ALIVE_MS / 1000}`);
    const long = await get(`http://127.0.0.1:${held.address().port}/`, agent);
    assert.equal(long.headers['keep-alive'], `timeout=${MOCK_KEEP_ALIVE_MS / 1000}`);
    assert.deepEqual(kept.timeouts(), { keepAliveTimeout: MOCK_KEEP_ALIVE_MS, headersTimeout: MOCK_HEADERS_TIMEOUT_MS, requestTimeout: held.requestTimeout });
    assert.equal(kept.connections(), 1);
  } finally {
    agent.destroy();
    for (const s of [bare, held]) {
      s.closeAllConnections();
      await new Promise((r) => { s.close(r); });
    }
  }
});

test('the three mocks take the setting from keep-alive.mjs and none sends Connection: close', () => {
  const closes = /['"`]connection['"`]\s*[,:]\s*['"`]close['"`]/i;
  assert.match("res.setHeader('Connection', 'close')", closes, 'positive control');
  assert.match('{ connection: "close" }'.replace('connection', '"connection"'), closes, 'positive control');
  for (const file of ['mock-openrouter.mjs', 'mock-anthropic.mjs', 'mock-perplexity.mjs']) {
    const src = readFileSync(join(ROOT, 'tests', 'harness', file), 'utf8');
    assert.equal(src.split('holdKeepAlive(server)').length - 1, 1, `${file} sets it once`);
    assert.ok(src.indexOf('holdKeepAlive(server)') < src.indexOf('server.listen('), `${file} sets it before it listens`);
    assert.doesNotMatch(src, closes, file);
    assert.doesNotMatch(src, /keepAliveTimeout|headersTimeout/, `${file} sets no timeout of its own`);
  }
});
