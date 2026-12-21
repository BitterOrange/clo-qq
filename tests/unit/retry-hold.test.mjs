// The one connect retry of a paid call takes a hold of its own (owner's decision of 2026-11-06, followed in the code
// since 2026-12-14): a chat turn through the real gate, exit, ledger, SQLite, turn runner and send loop on both chat
// providers, and a search call through the real search step and ledger on both search providers. Only fetch and the
// QQ API are fakes (mock-qq on loopback). No network beyond loopback, no model, no .env. Every refusal has its
// accepted control in the same test.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createOwnDispatch } from '../../src/bot/services.mjs';
import { sha256Hex } from '../../src/clo-plugin/lib/core/contentPolicy.js';
import { createLedger } from '../../src/clo-plugin/lib/core/ledger.js';
import { adapterFor } from '../../src/clo-plugin/lib/core/providers/index.js';
import { createChatClient } from '../../src/clo-plugin/lib/core/providers/modelChat.js';
import { createPerplexitySearchAdapter } from '../../src/clo-plugin/lib/core/providers/perplexitySearchAdapter.js';
import { createSearchAdapter } from '../../src/clo-plugin/lib/core/providers/searchAdapter.js';
import { SEARCH_ROW_PROVIDER, searchDayCounter } from '../../src/clo-plugin/lib/core/providers/searchRegistry.js';
import { renderWorkspace } from '../../src/clo-plugin/lib/core/render.js';
import { createSearchStep } from '../../src/clo-plugin/lib/core/search.js';
import { openStore } from '../../src/clo-plugin/lib/core/store.js';
import { createTurnRunner } from '../../src/clo-plugin/lib/core/turn.js';
import { anthropicEffective, GROUP_A, GROUP_B, loadRealPolicy, makeEffective, MEMBER, MEMBER2, ROOT, seamStack } from '../fixtures/inbound.mjs';
import { FAKE_ANTHROPIC_KEY, FAKE_PERPLEXITY_KEY, FAKE_SEARCH_KEY } from '../harness/fake-keys.mjs';

const LINES = JSON.parse(readFileSync(join(ROOT, 'persona', 'policy-lines.zh.json'), 'utf8'));
const KINDS = ['openrouter', 'anthropic'];

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
// A connection that never opened: the one failure the send loop retries.
const refused = () => new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED', syscall: 'connect' }) });
// A connection lost after it opened: the request may have been handled, so it is never retried.
const reset = () => new TypeError('fetch failed', { cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) });

const REPLY = '好，我在。';
const OR_COST_USD = 0.021;
const WIRE = {
  openrouter: () => json({
    id: 'gen-1', model: 'anthropic/fake-opus',
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: REPLY, refusal: null } }],
    usage: { prompt_tokens: 5000, completion_tokens: 30, cost: OR_COST_USD, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 4400 } },
  }),
  anthropic: () => json({
    id: 'msg_fake', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn',
    content: [{ type: 'text', text: REPLY }],
    usage: {
      input_tokens: 900, output_tokens: 30, cache_read_input_tokens: 0, cache_creation_input_tokens: 4000,
      cache_creation: { ephemeral_5m_input_tokens: 4000, ephemeral_1h_input_tokens: 0 }, inference_geo: 'global', speed: 'standard',
    },
  }),
};

function kindEffective(kind) {
  const eff = kind === 'anthropic' ? anthropicEffective() : makeEffective();
  eff.contentPolicy.sha256 = sha256Hex(readFileSync(eff.contentPolicy.policyFile));
  return eff;
}

// The bot's own wiring (createOwnDispatch over the real runner and send loop) under the seam stack's gate and exit.
// respond(n, url, init) answers the n-th fetch, or throws to fail it.
async function chatStack(kind, { respond } = {}) {
  const eff = kindEffective(kind);
  const system = renderWorkspace(ROOT, eff).systemPrompt;
  const h = await seamStack({ effective: eff });
  const state = { fetched: 0, respond: respond ?? (() => WIRE[kind]()) };
  const client = createChatClient({
    adapter: adapterFor(kind),
    fetch: async (url, init) => {
      state.fetched += 1;
      return state.respond(state.fetched, url, init);
    },
    getKey: () => (kind === 'anthropic' ? FAKE_ANTHROPIC_KEY : 'FAKE-KEY'),
    getBaseUrl: () => (kind === 'anthropic' ? eff.apiProvider.baseUrl : eff.openrouter.baseUrl),
    now: h.now,
    retryDelayMs: 0,
  });
  const run = createOwnDispatch({ makeRunner: createTurnRunner, client, getEffective: () => h.eff.current, readSystemPrompt: () => system, getExit: () => h.exit, log: h.log, now: h.now, store: h.store, ledger: h.ledger });
  h.script = (turn, opts) => run(turn, opts);
  h.hold = h.ledger.holdMicros('reply_required');
  // The addressed tier with room for n holds: a hold is let through while the day spent before it is below the line
  // (user's decision, 2026-12-21), so a line of n - 0.5 holds lets n through and refuses the next.
  h.room = (n) => {
    h.eff.current.budget.addressedUsd = ((n - 0.5) * h.hold) / 1e6;
  };
  return { h, state };
}

const rows = (h, evt) => h.reservations(evt).map((r) => ({ category: r.category, status: r.status, held: r.held_micros, actual: r.actual_micros }));
const byCategory = (list) => Object.fromEntries(list.map((r) => [r.category, r]));

for (const kind of KINDS) {
  test(`${kind}: the connect retry takes a second hold before it goes; the first is released, the retry's settles from its own usage`, async () => {
    let during = null;
    const { h, state } = await chatStack(kind);
    state.respond = (n) => {
      if (n === 1) throw refused();
      // While the retry is in flight both holds are held: the day counts two worst cases.
      during = { spent: h.ledger.spent().effectiveMicros, held: h.store.q("SELECT category FROM reservations WHERE status='held' ORDER BY created_at").all().map((r) => r.category) };
      return WIRE[kind]();
    };
    try {
      h.room(2);
      const evt = await h.sendAndFlush(h.at({ conversationId: GROUP_A, senderId: MEMBER }));
      assert.equal(state.fetched, 2, 'the request went once more');
      assert.equal(h.state(evt), 'completed:sent');
      assert.deepEqual(h.posts().map((p) => p.body.content), [REPLY], 'one reply, once');
      assert.deepEqual(during, { spent: 2 * h.hold, held: ['reply', 'reply_retry'] });
      const r = byCategory(rows(h, evt));
      assert.deepEqual(Object.keys(r).sort(), ['reply', 'reply_retry']);
      assert.equal(r.reply.status, 'released', 'the first request provably never left');
      assert.equal(r.reply_retry.status, 'settled');
      assert.equal(r.reply_retry.held, h.hold, 'the retry is held at the same worst case');
      assert.ok(r.reply_retry.actual > 0);
      if (kind === 'openrouter') assert.equal(r.reply_retry.actual, Math.round(OR_COST_USD * 1e6), 'settled at the reported cost');
      // The ledger's totals after the retried turn: the retry's cost alone.
      const spent = h.ledger.spent();
      assert.equal(spent.localMicros, r.reply_retry.actual);
      assert.equal(spent.byTier.addressed, r.reply_retry.actual);
      assert.equal(spent.unsettled, 0);
      assert.deepEqual(h.logs.filter((l) => l.event === 'retry_hold').map((l) => [l.state, l.heldMicros]), [['held', h.hold]]);
    } finally {
      await h.close();
    }
  });

  test(`${kind}: a retry whose own hold does not fit does not go, and the turn ends as a refused hold ends it (control: room, it goes)`, async () => {
    // Control: room for two holds, the retry goes and the reply is posted.
    const ok = await chatStack(kind, { respond: (n) => { if (n === 1) throw refused(); return WIRE[kind](); } });
    try {
      ok.h.room(2);
      const evt = await ok.h.sendAndFlush(ok.h.at({ conversationId: GROUP_A, senderId: MEMBER }));
      assert.equal(ok.state.fetched, 2);
      assert.equal(ok.h.state(evt), 'completed:sent');
    } finally {
      await ok.h.close();
    }
    // Room for one hold only: the first fits, the retry's does not.
    const { h, state } = await chatStack(kind, { respond: (n) => { if (n === 1) throw refused(); return WIRE[kind](); } });
    try {
      h.room(1);
      const evt = await h.sendAndFlush(h.at({ conversationId: GROUP_A, senderId: MEMBER }));
      assert.equal(state.fetched, 1, 'no retry without its own hold');
      assert.equal(h.state(evt), 'skipped:budget', 'the ending of a turn refused its hold for budget');
      assert.deepEqual(h.posts().map((p) => p.body.content), [LINES.modelFailed], 'a required turn gets the failure line, as approveAndRun gives it');
      assert.deepEqual(rows(h, evt).map((r) => [r.category, r.status]), [['reply', 'released']], 'no retry row; the first hold back, nothing left');
      assert.equal(h.ledger.spent().effectiveMicros, 0);
      assert.deepEqual(h.logs.filter((l) => l.event === 'retry_hold').map((l) => [l.state, l.reason]), [['refused', 'budget']]);
      // The same turn refused its first hold ends the same way: a line of 0 has no room at all.
      h.eff.current.budget.addressedUsd = 0;
      h.nextTurn();
      const first = await h.sendAndFlush(h.at({ conversationId: GROUP_A, senderId: MEMBER, text: '再问一次' }));
      assert.equal(h.state(first), 'skipped:budget');
      assert.equal(state.fetched, 1, 'nothing sent for a turn refused its first hold');
      assert.deepEqual(h.posts().map((p) => p.body.content), [LINES.modelFailed, LINES.modelFailed]);
    } finally {
      await h.close();
    }
  });

  test(`${kind}: an error that may have reached the provider is never retried and takes no second hold (control: a refused connection is)`, async () => {
    const { h, state } = await chatStack(kind, { respond: () => { throw reset(); } });
    try {
      h.room(2);
      const evt = await h.sendAndFlush(h.at({ conversationId: GROUP_A, senderId: MEMBER }));
      assert.equal(state.fetched, 1, 'a lost connection is not retried');
      assert.equal(h.state(evt), 'failed:host_error');
      assert.deepEqual(rows(h, evt).map((r) => [r.category, r.status]), [['reply', 'unsettled']], 'counted at its hold: it may have been billed');
      assert.equal(h.logs.some((l) => l.event === 'retry_hold'), false);
      // Control, same stack: a connection that never opened is retried, on its own hold. The lost one stays counted
      // at its hold, so the tier needs room for three.
      h.room(3);
      state.respond = (n) => { if (n === 2) throw refused(); return WIRE[kind](); };
      h.nextTurn();
      const again = await h.sendAndFlush(h.at({ conversationId: GROUP_A, senderId: MEMBER, text: '再问一次' }));
      assert.equal(state.fetched, 3);
      assert.equal(h.state(again), 'completed:sent');
      assert.deepEqual(rows(h, again).map((r) => [r.category, r.status]).sort(), [['reply', 'released'], ['reply_retry', 'settled']]);
    } finally {
      await h.close();
    }
  });

  test(`${kind}: two groups retrying at once share the tier atomically: only the retry that fits goes (control: room for both)`, async () => {
    for (const [room, retries] of [[3, 1], [4, 2]]) {
      // Both first requests fail together, once both are in flight, so the two retries ask for their holds at once.
      const waiting = [];
      let peak = 0;
      const { h, state } = await chatStack(kind);
      state.respond = (n) => {
        if (n <= 2) {
          return new Promise((_, reject) => {
            waiting.push(reject);
            if (waiting.length === 2) for (const fail of waiting) fail(refused());
          });
        }
        peak = Math.max(peak, h.ledger.spent().effectiveMicros);
        return WIRE[kind]();
      };
      try {
        h.room(room);
        const budget = Math.round(h.eff.current.budget.addressedUsd * 1e6);
        const a = await h.send(h.at({ conversationId: GROUP_A, senderId: MEMBER }));
        const b = await h.send(h.at({ conversationId: GROUP_B, senderId: MEMBER2 }));
        h.advance(4000);
        await h.gate.idle();
        assert.equal(waiting.length, 2, 'both first requests were in flight at once');
        const retryRows = h.store.q("SELECT status FROM reservations WHERE category='reply_retry'").all();
        assert.equal(retryRows.length, retries, `room for ${room} holds: ${retries} retr${retries === 1 ? 'y' : 'ies'}`);
        assert.equal(state.fetched, 2 + retries);
        // A hold goes while the day before it is below the line, so the day may end above it by one hold, never more.
        assert.ok(peak <= budget + h.hold, `never more than one hold past the line (${peak} > ${budget} + ${h.hold})`);
        const states = [h.state(a), h.state(b)].sort();
        assert.deepEqual(states, retries === 1 ? ['completed:sent', 'skipped:budget'] : ['completed:sent', 'completed:sent']);
        assert.ok(h.ledger.spent().effectiveMicros <= budget + h.hold);
      } finally {
        await h.close();
      }
    }
  });
}

// ---- Search ----

const dir = mkdtempSync(join(tmpdir(), 'clo-retry-hold-'));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
let dbs = 0;
const T0 = Date.UTC(2026, 10, 3, 4, 0, 0);
const BUDGET = { dailyUsd: 2.5, interjectUsd: 0.75, searchUsd: 2.1, namedUsd: 2.25, addressedUsd: 2.5, residualMinUsd: 0.25, residualPct: 0.15, providerFailStreakPause: 3 };
const ACK = Object.freeze({ kind: 'prepaid_balance', usd: 20, prepaidNoReload: true, at: '2026-12-03T00:00:00.000Z' });
const SEARCH_BLOCKS = {
  'openrouter-sonar': () => ({
    provider: 'openrouter-sonar', model: 'perplexity/sonar-pro', baseUrl: 'http://mock-search/api/v1', perAnswer: 2, perDay: 10, maxTokens: 600,
    resultMaxChars: 1500, queryMaxChars: 80, searchMs: 20000, price: { inputPerM: 3, outputPerM: 15, requestUsd: 0.005 },
  }),
  'perplexity-search': () => ({
    provider: 'perplexity-search', model: null, baseUrl: 'http://127.0.0.1:9', perAnswer: 2, perDay: 10, resultMaxChars: 1500, queryMaxChars: 80,
    searchMs: 20000, price: { requestUsd: 0.005 }, hardCap: { ...ACK },
  }),
};
const SEARCH_ANSWERS = {
  'openrouter-sonar': () => json({
    id: 'gen-s', model: 'perplexity/sonar-pro',
    choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: '一段检索结果。', annotations: [{ type: 'url_citation', url_citation: { url: 'https://www.example.org/a', title: '示例来源' } }] } }],
    usage: { prompt_tokens: 20, completion_tokens: 40, cost: 0.0062 },
  }),
  'perplexity-search': () => json({ id: 'r1', results: [{ title: '标题', url: 'https://www.example.org/a', snippet: '正文。', date: '2026-11-30' }] }),
};
const policy = loadRealPolicy();

function searchSetup(provider, respond) {
  const clock = { t: T0 };
  const store = openStore(join(dir, `s${++dbs}.db`), { runGen: `g${dbs}`, now: () => clock.t });
  const h = { store, clock, fetched: 0, logs: [] };
  h.eff = {
    runtime: 'own', mode: 'live', budget: { ...BUDGET, ...(provider === 'openrouter-sonar' ? { searchKeyDailyLimitUsd: 0.5 } : {}) },
    openrouter: { baseUrl: 'http://mock-chat/api/v1' }, search: SEARCH_BLOCKS[provider](),
  };
  const key = provider === 'perplexity-search' ? FAKE_PERPLEXITY_KEY : FAKE_SEARCH_KEY;
  const fetch = async (url, init) => {
    if (String(url).endsWith('/key')) throw new Error('no Key read in this test');
    h.fetched += 1;
    return respond(h.fetched, h);
  };
  const log = (event, data) => h.logs.push({ event, ...data });
  h.ledger = createLedger({ store, getEffective: () => h.eff, fetch, getKey: () => 'FAKE-KEY', getSearchKey: () => key, log, now: () => clock.t, searchRules: () => true });
  if (provider === 'perplexity-search') h.ledger.attestSearchCap(provider, key, 'test');
  h.hold = h.ledger.holdMicros('search');
  const adapter = provider === 'perplexity-search' ? createPerplexitySearchAdapter() : createSearchAdapter();
  const client = createChatClient({ adapter, fetch, getKey: () => key, getBaseUrl: () => h.eff.search.baseUrl, now: () => clock.t, retryDelayMs: 0 });
  h.step = createSearchStep({ client, ledger: h.ledger, policy, getEffective: () => h.eff, log, now: () => clock.t, beforeRetry: () => true });
  h.search = (eventKey) => h.step.run({ eventKey, request: { refused: false, queries: ['今天的新闻'] }, deadlineAt: clock.t + 280000 });
  h.rows = () => store.q('SELECT category, status, held_micros AS held, actual_micros AS actual FROM reservations WHERE provider=? ORDER BY created_at, rowid').all(SEARCH_ROW_PROVIDER).map((r) => ({ ...r }));
  return h;
}

for (const provider of Object.keys(SEARCH_BLOCKS)) {
  test(`${provider}: a search call's connect retry takes a hold of its own; the first is released, the retry's settles (control: no room, no retry)`, async () => {
    let during = null;
    const h = searchSetup(provider, (n, s) => {
      if (n === 1) throw refused();
      during = { spent: s.ledger.spent().byTier.search, held: s.rows().filter((r) => r.status === 'held').map((r) => r.category) };
      return SEARCH_ANSWERS[provider]();
    });
    const out = await h.search('E1');
    assert.equal(h.fetched, 2);
    assert.equal(out.status, 'ok');
    assert.deepEqual(during, { spent: 2 * h.hold, held: ['search', 'search_retry'] }, 'both held while the retry is in flight');
    const [first, second] = h.rows();
    assert.deepEqual([first.category, first.status], ['search', 'released']);
    assert.deepEqual([second.category, second.status, second.held], ['search_retry', 'settled', h.hold]);
    assert.ok(second.actual > 0);
    assert.equal(h.ledger.spent().byTier.search, second.actual, 'the day counts the retry alone');
    assert.equal(h.store.peekCounter(searchDayCounter('2026-11-03')), 1, 'the retry is the same call: counted once');
    h.store.close();

    // No room for a second hold: the retry does not go, and the call ends failed, as a refused claim ends it.
    const tight = searchSetup(provider, (n) => {
      if (n === 1) throw refused();
      return SEARCH_ANSWERS[provider]();
    });
    // The first hold goes (0 is below the line), the retry does not (one hold is not).
    tight.eff.budget.searchUsd = (0.5 * tight.hold) / 1e6;
    const refusedOut = await tight.search('E1');
    assert.equal(tight.fetched, 1, 'no retry without its own hold');
    assert.equal(refusedOut.status, 'failed');
    assert.deepEqual(tight.rows().map((r) => [r.category, r.status]), [['search', 'released']]);
    assert.equal(tight.ledger.spent().byTier.search, 0);
    assert.deepEqual(tight.logs.filter((l) => l.event === 'search_retry_hold').map((l) => [l.state, l.reason]), [['refused', 'total']]);
    tight.store.close();

    // A search pause that came while the first request failed refuses the retry too (control above: none, it goes).
    const paused = searchSetup(provider, (n, s) => {
      if (n === 1) {
        s.ledger.pauseSearch('fail');
        throw refused();
      }
      return SEARCH_ANSWERS[provider]();
    });
    assert.equal((await paused.search('E1')).status, 'failed');
    assert.equal(paused.fetched, 1);
    assert.deepEqual(paused.rows().map((r) => r.category), ['search']);
    paused.store.close();
  });

  test(`${provider}: a lost connection is not retried and takes no second hold (control: a refused one is)`, async () => {
    const h = searchSetup(provider, () => { throw reset(); });
    assert.equal((await h.search('E1')).status, 'failed');
    assert.equal(h.fetched, 1);
    assert.deepEqual(h.rows().map((r) => [r.category, r.status]), [['search', 'unsettled']]);
    h.store.close();
    const c = searchSetup(provider, () => { throw refused(); });
    await c.search('E1');
    assert.equal(c.fetched, 2);
    assert.deepEqual(c.rows().map((r) => [r.category, r.status]), [['search', 'released'], ['search_retry', 'released']], 'neither left: both released');
    c.store.close();
  });
}

test('late usage of an abandoned retried turn settles the retry\'s hold, not the first (control: no retry, the reply hold)', () => {
  const h = searchSetup('openrouter-sonar', () => { throw new Error('no fetch here'); });
  const first = h.ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 1000, eventKey: 'EV1', model: 'm' });
  h.clock.t += 1;
  const retry = h.ledger.reserve({ tier: 'addressed', category: 'reply_retry', heldMicros: 1000, eventKey: 'EV1', model: 'm' });
  assert.equal(h.ledger.applyLateUsage('EV1', { actualMicros: 700, source: 'usage.cost', model: 'm' }).id, retry.id);
  const status = (id) => h.store.q('SELECT status, actual_micros AS a FROM reservations WHERE id=?').get(id);
  assert.deepEqual({ ...status(retry.id) }, { status: 'settled', a: 700 });
  assert.equal(status(first.id).status, 'held', 'the first is the gate\'s to release');
  const lone = h.ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 1000, eventKey: 'EV2', model: 'm' });
  assert.equal(h.ledger.applyLateUsage('EV2', { actualMicros: 600, source: 'usage.cost', model: 'm' }).id, lone.id);
  h.store.close();
});
