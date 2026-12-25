// Search money on the second provider, Perplexity's Search API (docs/search-contract.md, "Second provider"): the hold
// and settlement at one locked price per request, the pauses of a provider whose Key cannot be read, the attested cap
// bound to one Key, no Key read ever, and the reset when the install moves between search providers. A temp database, a
// stub fetch and the real search step; no network. Offline only. Every refusal has its accepted control in the same test.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createLedger, SEARCH_LAST_READ, usdToMicros } from '../../src/clo-plugin/lib/core/ledger.js';
import { createLog } from '../../src/clo-plugin/lib/core/log.js';
import { createChatClient } from '../../src/clo-plugin/lib/core/providers/modelChat.js';
import { createPerplexitySearchAdapter } from '../../src/clo-plugin/lib/core/providers/perplexitySearchAdapter.js';
import { createSearchAdapter } from '../../src/clo-plugin/lib/core/providers/searchAdapter.js';
import {
  SEARCH_CAP_PAUSE, SEARCH_ENABLED_CONTROL, SEARCH_LAST_PROVIDER, SEARCH_LOCK_ID, SEARCH_OWNER_CLEARS, SEARCH_PAUSE_KEY, SEARCH_PAUSE_RANK,
  SEARCH_ROW_PROVIDER, searchCapControlKey, searchCapPauseKey, searchDayCounter, searchEventCounter, searchLastProviderOf,
} from '../../src/clo-plugin/lib/core/providers/searchRegistry.js';
import { createSearchStep } from '../../src/clo-plugin/lib/core/search.js';
import { openStore } from '../../src/clo-plugin/lib/core/store.js';
import { loadRealPolicy } from '../fixtures/inbound.mjs';
import { FAKE_OPENROUTER_KEY, FAKE_PERPLEXITY_KEY, FAKE_SEARCH_KEY } from '../harness/fake-keys.mjs';
import { PERPLEXITY_ERROR_MARKER } from '../harness/mock-perplexity.mjs';

const PX = 'perplexity-search';
const SONAR = 'openrouter-sonar';
const dir = mkdtempSync(join(tmpdir(), 'clo-ledger-pplx-'));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
let n = 0;
const T0 = Date.UTC(2026, 10, 3, 4, 0, 0); // 12:00 Asia/Shanghai, the same date in UTC
const MIN = 60000;
const DAY_SH = '2026-11-03';
const BUDGET = { dailyUsd: 2.5, interjectUsd: 0.75, searchUsd: 2.1, namedUsd: 2.25, addressedUsd: 2.5, residualMinUsd: 0.25, residualPct: 0.15, providerFailStreakPause: 3 };
// One request at the locked price, in micros.
const HOLD = 5000;
const PX_BASE = 'http://127.0.0.1:9';
const OR_BASE = 'http://mock-search/api/v1';
const ACK = Object.freeze({ kind: 'prepaid_balance', usd: 20, prepaidNoReload: true, at: '2026-12-03T00:00:00.000Z' });
const pxBlock = (over = {}) => ({
  provider: PX, model: null, baseUrl: PX_BASE, perAnswer: 2, perDay: 10, resultMaxChars: 1500, queryMaxChars: 80, searchMs: 20000,
  price: { requestUsd: 0.005 }, hardCap: { ...ACK }, ...over,
});
const sonarBlock = (over = {}) => ({
  provider: SONAR, model: 'perplexity/sonar-pro', baseUrl: OR_BASE, perAnswer: 2, perDay: 10, maxTokens: 600, resultMaxChars: 1500, queryMaxChars: 80,
  searchMs: 20000, price: { inputPerM: 3, outputPerM: 15, requestUsd: 0.005 }, ...over,
});
const effOf = ({ search = pxBlock(), mode = 'live', budget = {} } = {}) => ({
  runtime: 'own', mode, budget: { ...BUDGET, ...(search?.provider === SONAR ? { searchKeyDailyLimitUsd: 0.5 } : {}), ...budget },
  openrouter: { baseUrl: 'http://mock-chat/api/v1' }, ...(search ? { search } : {}),
});
const policy = loadRealPolicy();
const pxAnswer = (results = [{ title: '标题', url: 'https://www.example.org/a', snippet: '正文。', date: '2026-11-30' }]) => new Response(JSON.stringify({ id: 'r1', results }), { status: 200 });

// attest: bind the cap to the Key the process holds (what `clo ack search-cap` does). rules: the injected record of
// whether live is allowed on a provider; the registry's own says no for perplexity-search in this build.
function setup({ attest = true, rules = () => true, key = FAKE_PERPLEXITY_KEY, ...opts } = {}) {
  const clock = { t: T0 };
  const file = join(dir, `s${++n}.db`);
  const store = openStore(file, { runGen: `g${n}`, now: () => clock.t });
  const h = { store, clock, file, eff: effOf(opts), searchKey: key, keyReads: 0, calls: [], answer: () => pxAnswer(), logFile: join(dir, `s${n}.jsonl`) };
  h.fetch = async (url, init) => {
    h.calls.push({ url, method: init?.method ?? 'GET', auth: init?.headers?.Authorization ?? null, body: init?.body ?? null });
    if (String(url).endsWith('/key')) return { ok: true, status: 200, json: async () => ({ data: { usage: 0, limit: 0.5, limit_remaining: 0.5, limit_reset: 'daily', usage_daily: h.keyUsageDaily ?? 0 } }) };
    return h.answer(url, init);
  };
  const getSearchKey = () => {
    h.keyReads += 1;
    return h.searchKey;
  };
  h.ledger = createLedger({
    store, getEffective: () => h.eff, fetch: h.fetch, getKey: () => FAKE_OPENROUTER_KEY, getSearchKey, log: createLog(h.logFile), now: () => clock.t, runtime: 'own',
    ...(rules ? { searchRules: rules } : {}),
  });
  if (attest) h.ledger.attestSearchCap(PX, FAKE_PERPLEXITY_KEY, 'test');
  // The real step over the real send loop and the adapter of the provider in the file.
  h.step = () => {
    const adapter = h.eff.search.provider === PX ? createPerplexitySearchAdapter() : createSearchAdapter();
    const client = createChatClient({ adapter, fetch: h.fetch, getKey: () => h.searchKey, getBaseUrl: () => h.eff.search.baseUrl, now: () => clock.t });
    return createSearchStep({ client, ledger: h.ledger, policy, getEffective: () => h.eff, now: () => clock.t });
  };
  h.search = (eventKey, signal) => h.step().run({ eventKey, request: { refused: false, queries: ['今天的新闻'] }, deadlineAt: clock.t + 280000, signal });
  return h;
}
const row = (store, id) => store.q('SELECT * FROM reservations WHERE id=?').get(id);
const searchRows = (store) => store.q('SELECT * FROM reservations WHERE provider=? ORDER BY created_at, rowid').all(SEARCH_ROW_PROVIDER);
const dayCount = (store) => store.peekCounter(searchDayCounter(DAY_SH));
const searchPause = (store) => store.getControl(SEARCH_PAUSE_KEY);
const capPause = (store) => store.getControl(searchCapPauseKey(PX));
const alerts = (store) => store.q('SELECT kind, detail FROM alerts ORDER BY rowid').all();
const logText = (h) => {
  try {
    return readFileSync(h.logFile, 'utf8');
  } catch {
    return '';
  }
};

test('the hold is the locked price of one request, and the row is named by the provider\'s lock id', () => {
  const h = setup();
  assert.equal(h.ledger.holdMicros('search'), HOLD);
  const c = h.ledger.claimSearch({ eventKey: 'E1', model: 'whatever-the-caller-says' });
  assert.deepEqual([c.ok, c.heldMicros], [true, HOLD]);
  const r = row(h.store, c.id);
  assert.deepEqual([r.tier, r.category, r.provider, r.model, r.status, r.held_micros], ['search', 'search', SEARCH_ROW_PROVIDER, 'perplexity-search-api', 'held', HOLD]);
  assert.equal(SEARCH_LOCK_ID[PX], 'perplexity-search-api');
  assert.deepEqual([dayCount(h.store), h.store.peekCounter(searchEventCounter('E1'))], [1, 1], 'the shared day and per-answer counts');
  h.eff.search = pxBlock({ price: null });
  assert.throws(() => h.ledger.holdMicros('search'), /not locked/);
  assert.deepEqual(h.ledger.claimSearch({ eventKey: 'E2' }), { ok: false, reason: 'price' }, 'no price, no call');
  for (const bad of [{ requestUsd: 0 }, { requestUsd: -1 }, { inputPerM: 3, outputPerM: 15 }, { requestUsd: '0.005' }]) {
    h.eff.search = pxBlock({ price: bad });
    assert.throws(() => h.ledger.holdMicros('search'), /not locked/, JSON.stringify(bad));
  }
  // Control: the Sonar hold is the token worst case, as before.
  h.eff = effOf({ search: sonarBlock() });
  assert.equal(h.ledger.holdMicros('search'), 4000 * 3 + 600 * 15 + 5000);
  h.store.close();
});

test('the shared limits hold on this provider too: 2 per answer, 10 a day, the search tier', () => {
  const h = setup({ search: pxBlock({ perDay: 3 }) });
  assert.equal(h.ledger.claimSearch({ eventKey: 'E1' }).ok, true);
  assert.equal(h.ledger.claimSearch({ eventKey: 'E1' }).ok, true, 'control: the second call of one answer');
  assert.deepEqual(h.ledger.claimSearch({ eventKey: 'E1' }), { ok: false, reason: 'answer_cap' });
  assert.equal(h.ledger.claimSearch({ eventKey: 'E2' }).ok, true);
  assert.deepEqual(h.ledger.claimSearch({ eventKey: 'E3' }), { ok: false, reason: 'day_cap' });
  assert.equal(h.ledger.searchRoomReason(), 'day_cap');
  h.store.close();
  const t = setup();
  // Both have ended with their cost unknown: a running turn's hold would not count (2026-12-25).
  assert.equal(t.ledger.markUnsettled(t.ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: usdToMicros(2.1) - HOLD, eventKey: 'F' }).id), true);
  assert.equal(t.ledger.markUnsettled(t.ledger.claimSearch({ eventKey: 'E1' }).id), true, 'control: the last hold under $2.10');
  assert.deepEqual(t.ledger.claimSearch({ eventKey: 'E2' }), { ok: false, reason: 'total' });
  t.store.close();
});

test('settlement: a handled 200 settles at the locked price, results or none or unreadable; nothing is ever free', async () => {
  const cases = [
    ['results', () => pxAnswer(), 'ok'],
    ['an empty list is billed', () => pxAnswer([]), 'no_source'],
    ['a body that cannot be read', () => new Response('<html>', { status: 200 }), 'failed'],
    ['a body without results', () => new Response(JSON.stringify({ id: 'x' }), { status: 200 }), 'failed'],
  ];
  for (const [label, answer, status] of cases) {
    const h = setup();
    h.answer = answer;
    const out = await h.search('E1');
    assert.equal(out.status, status, label);
    const [r] = searchRows(h.store);
    assert.deepEqual([r.status, r.actual_micros, r.held_micros, r.source, r.model], ['settled', HOLD, HOLD, 'computed', 'perplexity-search-api'], label);
    assert.equal(searchPause(h.store), null, `${label}: settled at the hold, not above it`);
    assert.equal(h.ledger.spent().byTier.search, HOLD, label);
    h.store.close();
  }
});

test('settlement: 400, 401, 429, 500, a timeout and an abort stay counted at the hold, then settle at it; only a connection that sent nothing is released', async () => {
  const errorOf = (status) => () => new Response(JSON.stringify({ error: { message: PERPLEXITY_ERROR_MARKER, type: 'some_type', code: status } }), { status });
  const hang = (_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
  const cases = [['400', errorOf(400)], ['401', errorOf(401)], ['429', errorOf(429)], ['500', errorOf(500)], ['an error key in a 200', () => new Response(JSON.stringify({ error: { type: 'x' } }), { status: 200 })]];
  for (const [label, answer] of cases) {
    const h = setup();
    h.answer = answer;
    const out = await h.search('E1');
    assert.equal(out.status, 'failed', label);
    const [r] = searchRows(h.store);
    assert.deepEqual([r.status, r.held_micros, r.actual_micros], ['unsettled', HOLD, null], `${label}: documented as not billed, kept counted all the same`);
    assert.equal(h.ledger.spent().byTier.search, HOLD, `${label}: counted at the hold`);
    h.clock.t += 16 * MIN;
    assert.equal(h.ledger.settleExpiredSearch(), 1, label);
    const [s] = searchRows(h.store);
    assert.deepEqual([s.status, s.actual_micros, s.source], ['settled', HOLD, 'search_hold'], `${label}: never at 0`);
    assert.equal(logText(h).includes(PERPLEXITY_ERROR_MARKER), false, 'no provider text in the log');
    h.store.close();
  }
  // A timeout: the call's own deadline, on a real timer.
  const t = setup({ search: pxBlock({ searchMs: 60 }) });
  t.answer = hang;
  const realNow = Date.now();
  t.clock.t = realNow;
  const client = createChatClient({ adapter: createPerplexitySearchAdapter(), fetch: t.fetch, getKey: () => t.searchKey, getBaseUrl: () => PX_BASE });
  const step = createSearchStep({ client, ledger: t.ledger, policy, getEffective: () => t.eff, now: () => Date.now() });
  assert.equal((await step.run({ eventKey: 'E1', request: { refused: false, queries: ['今天的新闻'] }, deadlineAt: Date.now() + 280000 })).status, 'failed');
  assert.deepEqual(searchRows(t.store).map((r) => [r.status, r.held_micros]), [['unsettled', HOLD]], 'a timeout: unknown whether billed, counted');
  t.store.close();
  // An abort (a /stop).
  const a = setup();
  a.answer = hang;
  const ctl = new AbortController();
  const pending = a.search('E1', ctl.signal);
  await new Promise((r) => setTimeout(r, 20));
  ctl.abort();
  await pending;
  assert.deepEqual(searchRows(a.store).map((r) => [r.status, r.held_micros]), [['unsettled', HOLD]], 'an abort: counted');
  a.store.close();
  // A lost connection after connecting: may have been handled.
  const l = setup();
  l.answer = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }) }); };
  await l.search('E1');
  assert.deepEqual(searchRows(l.store).map((r) => r.status), ['unsettled'], 'a lost connection: counted');
  l.store.close();
  // Control: a connection that never opened sent nothing, so its row is released and costs nothing. Its one retry took
  // a hold of its own (search_retry), and never opened either: released too.
  const c = setup();
  c.answer = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED', syscall: 'connect' }) }); };
  await c.search('E1');
  assert.deepEqual(searchRows(c.store).map((r) => [r.category, r.status]).sort(), [['search', 'released'], ['search_retry', 'released']]);
  assert.equal(c.ledger.spent().byTier.search, 0);
  c.store.close();
});

test('402 pauses search as credits and 401 or 403 as key_rejected: at once, no trial, only the owner clears them; chat goes on', async () => {
  for (const [status, reason] of [[402, 'credits'], [401, 'key_rejected'], [403, 'key_rejected']]) {
    const h = setup();
    h.answer = () => new Response(JSON.stringify({ error: { message: PERPLEXITY_ERROR_MARKER, type: 'x', code: status } }), { status });
    assert.equal((await h.search('E1')).status, 'failed');
    assert.equal(searchPause(h.store), reason, `${status}: paused at the first one, not after a streak`);
    assert.equal(h.store.getControl('paid_paused'), null, `${status}: chat is not paused`);
    assert.equal(h.ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 1000, eventKey: 'C' }).ok, true, `${status}: chat still reserves`);
    assert.deepEqual(h.ledger.claimSearch({ eventKey: 'E2' }), { ok: false, reason: 'search_paused' });
    assert.equal(h.ledger.searchRoomReason(), 'search_paused');
    // No trial, however long the wait; a fail pause would admit one after ten minutes.
    h.clock.t += 24 * 60 * MIN;
    assert.deepEqual(h.ledger.claimSearch({ eventKey: 'E3' }), { ok: false, reason: 'search_paused' }, `${status}: no trial`);
    assert.equal(h.calls.filter((c) => c.method === 'POST').length, 1, `${status}: one request in all`);
    // No Key read lifts it: none is ever made.
    await h.ledger.searchTick();
    assert.equal(searchPause(h.store), reason);
    assert.deepEqual(h.ledger.clearSearchPause('test'), { cleared: true, reason });
    assert.equal(searchPause(h.store), null);
    assert.equal(h.ledger.claimSearch({ eventKey: 'E4' }).ok, true, 'control: cleared by the owner, it claims again');
    assert.ok(alerts(h.store).some((a) => a.kind === 'search_paused' && a.detail.includes(reason)));
    h.store.close();
  }
  assert.ok(SEARCH_OWNER_CLEARS.includes('credits') && SEARCH_OWNER_CLEARS.includes('key_rejected'));
  assert.deepEqual([SEARCH_PAUSE_RANK.credits, SEARCH_PAUSE_RANK.key_rejected], [3, 3]);
  // Control: a fail pause does admit a trial after the wait, on this provider too. 429 and 500 count in the streak.
  const f = setup();
  f.answer = () => new Response(JSON.stringify({ error: { type: 'request_rate_limit_exceeded' } }), { status: 429 });
  for (const e of ['A', 'B', 'C']) await f.search(e);
  assert.equal(searchPause(f.store), 'fail');
  assert.deepEqual(f.ledger.claimSearch({ eventKey: 'D' }), { ok: false, reason: 'search_paused' });
  f.clock.t += 11 * MIN;
  assert.equal(f.ledger.claimSearch({ eventKey: 'D' }).ok, true, 'one trial after the wait');
  f.store.close();
  // Control: the same 402 on the Sonar provider is still key_limit, lifted by a Key read.
  const s = setup({ search: sonarBlock(), key: FAKE_SEARCH_KEY });
  s.ledger.noteSearchError({ httpStatus: 402 });
  assert.equal(searchPause(s.store), 'key_limit');
  s.ledger.noteSearchError({ httpStatus: 401 });
  assert.equal(searchPause(s.store), 'key_limit', 'and a 401 there only counts in the streak');
  s.store.close();
});

test('an error is sorted by the provider the call went to: search turned off while a Perplexity request is in flight still pauses as credits or key_rejected', async () => {
  for (const [status, reason] of [[402, 'credits'], [401, 'key_rejected'], [403, 'key_rejected']]) {
    // Positive control in the same run: the same answer with search still on.
    const on = setup();
    on.answer = () => new Response(JSON.stringify({ error: { type: 'x', code: status } }), { status });
    assert.equal((await on.search('E1')).status, 'failed');
    assert.equal(searchPause(on.store), reason, `${status} with search on`);
    on.store.close();
    // `clo search disable` lands while the request is in flight: the file has no search block when the answer arrives.
    const h = setup();
    h.answer = () => {
      delete h.eff.search;
      return new Response(JSON.stringify({ error: { type: 'x', code: status } }), { status });
    };
    assert.equal((await h.search('E1')).status, 'failed');
    assert.equal(h.calls.filter((c) => c.method === 'POST').length, 1, 'the request was sent');
    assert.equal(searchPause(h.store), reason, `${status} with search turned off mid-flight: not key_limit, not the streak`);
    // Search back on, the same provider: the owner can clear it, and search claims again.
    h.eff.search = pxBlock();
    assert.deepEqual(h.ledger.clearSearchPause('test'), { cleared: true, reason });
    assert.equal(h.ledger.claimSearch({ eventKey: 'E2' }).ok, true);
    h.store.close();
  }
  // Backstop: a pause only a Key read lifts, left on a provider whose Key cannot be read, is the owner's to clear there;
  // on Sonar it is not (control).
  for (const reason of ['key_limit', 'residual', 'key_read_failed']) {
    const h = setup();
    h.store.setControl(SEARCH_PAUSE_KEY, reason, 'ledger');
    await h.ledger.searchTick();
    assert.equal(searchPause(h.store), reason, 'no read lifts it here');
    assert.deepEqual(h.ledger.clearSearchPause('test'), { cleared: true, reason });
    assert.equal(searchPause(h.store), null);
    h.store.close();
    const s = setup({ search: sonarBlock(), key: FAKE_SEARCH_KEY });
    s.store.setControl(SEARCH_PAUSE_KEY, reason, 'ledger');
    assert.deepEqual(s.ledger.clearSearchPause('test'), { cleared: false, reason }, `${reason} on Sonar: a read lifts it`);
    s.store.close();
  }
  // An explicit provider wins over the file in the other direction too: a Sonar 402 with the file on Perplexity.
  const x = setup();
  x.ledger.noteSearchError({ httpStatus: 402, provider: SONAR });
  assert.equal(searchPause(x.store), 'key_limit');
  x.store.close();
});

test('a Key the cap is not bound to searches nothing: refused before any count or hold, paused under the cap pause, and chat goes on', () => {
  const h = setup();
  assert.equal(h.ledger.claimSearch({ eventKey: 'E1' }).ok, true, 'control: the attested Key claims');
  assert.equal(h.ledger.searchRoomReason(), null, 'control');
  assert.equal(h.ledger.searchCapKeyMatches(PX, FAKE_PERPLEXITY_KEY), true);
  // The Key in the process changes (a new Key in .env and a restart).
  h.searchKey = 'pplx-ANOTHER-FAKE-KEY';
  assert.equal(h.ledger.searchCapKeyMatches(PX, h.searchKey), false);
  assert.equal(h.ledger.searchRoomReason(), SEARCH_CAP_PAUSE, 'the room read says so');
  assert.equal(capPause(h.store), null, 'and writes nothing');
  const before = { day: dayCount(h.store), rows: searchRows(h.store).length };
  assert.deepEqual(h.ledger.claimSearch({ eventKey: 'E2' }), { ok: false, reason: SEARCH_CAP_PAUSE });
  assert.deepEqual({ day: dayCount(h.store), rows: searchRows(h.store).length }, before, 'no day count, no row');
  assert.equal(h.store.peekCounter(searchEventCounter('E2')), 0, 'no per-answer count');
  assert.equal(capPause(h.store), 'search_hard_cap');
  assert.equal(searchPause(h.store), null, 'search_paused is not touched');
  assert.equal(h.store.getControl('paid_paused'), null, 'nor paid_paused');
  assert.ok(alerts(h.store).some((a) => a.kind === 'search_paused' && a.detail.includes('search_hard_cap')));
  assert.equal(h.ledger.searchPaused(), SEARCH_CAP_PAUSE, 'the retry check sees it');
  assert.equal(h.ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 1000, eventKey: 'C' }).ok, true, 'the answer is not held up: chat reserves');
  assert.deepEqual(h.ledger.reserve({ tier: 'search', category: 'search', heldMicros: HOLD, eventKey: 'R', provider: SEARCH_ROW_PROVIDER }), { ok: false, reason: SEARCH_CAP_PAUSE });
  // The old Key back does not lift it: only a new attestation does.
  h.searchKey = FAKE_PERPLEXITY_KEY;
  assert.deepEqual(h.ledger.claimSearch({ eventKey: 'E3' }), { ok: false, reason: SEARCH_CAP_PAUSE });
  assert.deepEqual(h.ledger.clearSearchPause('test'), { cleared: false, reason: null }, 'the owner\'s pause clear does not lift it either');
  assert.equal(capPause(h.store), 'search_hard_cap');
  h.ledger.attestSearchCap(PX, FAKE_PERPLEXITY_KEY, 'test');
  assert.equal(capPause(h.store), null);
  assert.equal(h.ledger.claimSearch({ eventKey: 'E3' }).ok, true, 'control: attested again, it claims');
  h.store.close();
});

test('the start check runs again at every claim: no attestation, no Key, a weaker ack and unrecorded rules each refuse in live; dry-run and Sonar need none', () => {
  const cases = [
    ['no attestation', { attest: false }, 'search_hard_cap'],
    ['no Key in the process', { key: null }, 'search_hard_cap'],
    ['auto-reload not declared off', { search: pxBlock({ hardCap: { ...ACK, prepaidNoReload: false } }) }, 'search_hard_cap'],
    ['no balance declared', { search: pxBlock({ hardCap: { ...ACK, usd: 0 } }) }, 'search_hard_cap'],
    ['another kind of cap', { search: pxBlock({ hardCap: { ...ACK, kind: 'workspace_monthly' } }) }, 'search_hard_cap'],
    ['no ack in the file', { search: pxBlock({ hardCap: null }) }, 'search_hard_cap'],
    ['the rules not recorded', { rules: () => false }, 'search_rules'],
  ];
  for (const [label, opts, code] of cases) {
    const h = setup(opts);
    assert.deepEqual(h.ledger.claimSearch({ eventKey: 'E1' }), { ok: false, reason: SEARCH_CAP_PAUSE }, label);
    assert.equal(capPause(h.store), code, label);
    assert.equal(h.ledger.searchCapPaused(PX), code, label);
    assert.deepEqual([dayCount(h.store), searchRows(h.store).length], [0, 0], `${label}: nothing counted or held`);
    h.store.close();
  }
  const ok = setup();
  assert.equal(ok.ledger.claimSearch({ eventKey: 'E1' }).ok, true, 'control: attested, bound, rules injected as recorded');
  ok.store.close();
  // The registry's own record, with nothing injected: perplexity-search is allowed live since 2026-12-05, so a cap in
  // order claims; the same with no attestation still refuses on the cap.
  const own = setup({ rules: null });
  assert.equal(own.ledger.claimSearch({ eventKey: 'E1' }).ok, true, 'this build\'s own rules: attested and bound, it claims');
  assert.equal(capPause(own.store), null);
  own.store.close();
  const ownNoCap = setup({ rules: null, attest: false });
  assert.deepEqual(ownNoCap.ledger.claimSearch({ eventKey: 'E1' }), { ok: false, reason: SEARCH_CAP_PAUSE }, 'this build\'s own rules: no attestation still refuses');
  assert.equal(capPause(ownNoCap.store), 'search_hard_cap');
  ownNoCap.store.close();
  // Dry-run sends nothing, so nothing is checked or paused there.
  const dry = setup({ attest: false, rules: null, mode: 'dry-run' });
  assert.equal(dry.ledger.claimSearch({ eventKey: 'E1' }).ok, true);
  assert.equal(capPause(dry.store), null);
  dry.store.close();
  // The Sonar provider stands on its Key's own limit: it never reads the cap controls, even when one is set.
  const s = setup({ search: sonarBlock(), attest: false, rules: () => false, key: FAKE_SEARCH_KEY });
  s.store.setControl(searchCapPauseKey(PX), 'search_hard_cap', 'test');
  assert.equal(s.ledger.claimSearch({ eventKey: 'E1' }).ok, true, 'Sonar ignores the other provider\'s cap pause');
  assert.equal(s.ledger.searchRoomReason(), null);
  assert.equal(s.ledger.searchPaused(), null);
  s.eff = effOf({ search: pxBlock() });
  assert.equal(s.ledger.searchPaused(), SEARCH_CAP_PAUSE, 'control: the same store on the attested provider is blocked by it');
  s.store.close();
});

test('the cap helpers take only a provider with an attested cap, and a pause only under a known code', () => {
  const h = setup();
  assert.throws(() => h.ledger.pauseSearchCap(SONAR, 'search_hard_cap'), TypeError);
  assert.throws(() => h.ledger.attestSearchCap(SONAR, 'k'), TypeError);
  assert.throws(() => h.ledger.searchCapKeyMatches('none', 'k'), TypeError);
  assert.throws(() => h.ledger.pauseSearchCap(PX, 'hard_cap'), /unknown code/);
  assert.throws(() => h.ledger.attestSearchCap(PX, ''), /no key/);
  h.ledger.pauseSearchCap(PX, 'search_rules', 'test');
  assert.equal(capPause(h.store), 'search_rules', 'control');
  const before = alerts(h.store).length;
  h.ledger.pauseSearchCap(PX, 'search_rules', 'test');
  assert.equal(alerts(h.store).length, before, 'the same pause again alerts once');
  assert.equal(h.ledger.searchCapKeyMatches(PX, null), false);
  assert.notEqual(h.store.getControl(searchCapControlKey(PX)), FAKE_PERPLEXITY_KEY, 'the binding is a fingerprint, never the Key');
  assert.equal(h.store.getControl(searchCapControlKey(PX)), h.store.key(FAKE_PERPLEXITY_KEY));
  h.store.close();
});

test('no Key read ever goes to Perplexity: no reconciliation, nothing at the tick, and the Key is not even fetched for one', async () => {
  const h = setup();
  const c = h.ledger.claimSearch({ eventKey: 'E1' });
  h.ledger.settleSearch(c.id, { actualMicros: HOLD, source: 'computed' });
  const reads = h.keyReads;
  assert.deepEqual(await h.ledger.reconcileSearch(), { ok: false, unsupported: true });
  await assert.rejects(h.ledger.readSearchKey(), /search key read unsupported/);
  await h.ledger.searchTick();
  h.clock.t += 11 * MIN;
  await h.ledger.searchTick();
  assert.equal(h.calls.length, 0, 'not one request, to /key or anywhere');
  assert.equal(h.keyReads, reads, 'and the Key was not taken out for one');
  assert.equal(h.store.getControl(SEARCH_LAST_READ), null);
  assert.equal(searchPause(h.store), null, 'no key_read_failed either');
  // Control: the same ledger on the Sonar provider reads its Key at the tick.
  h.eff = effOf({ search: sonarBlock() });
  h.searchKey = FAKE_SEARCH_KEY;
  await h.ledger.searchTick();
  assert.deepEqual(h.calls.map((x) => [x.url, x.auth]), [[`${OR_BASE}/key`, `Bearer ${FAKE_SEARCH_KEY}`]]);
  assert.ok(h.keyReads > reads);
  h.store.close();
});

test('rows of this provider never explain the OpenRouter search Key\'s day figure, though they are the same UTC day', async () => {
  const h = setup();
  const p = h.ledger.claimSearch({ eventKey: 'P1' });
  h.ledger.settleSearch(p.id, { actualMicros: HOLD, source: 'computed' });
  const held = h.ledger.claimSearch({ eventKey: 'P2' });
  assert.equal(held.ok, true);
  // The install moves to Sonar the same day; its Key reports $0.30 used, and no Sonar row exists.
  h.eff = effOf({ search: sonarBlock() });
  h.searchKey = FAKE_SEARCH_KEY;
  h.keyUsageDaily = 0.3;
  const first = await h.ledger.reconcileSearch(h.clock.t);
  assert.deepEqual([first.ok, first.localMicros, first.gapMicros], [true, 0, 300000], 'the $0.005 rows of the other provider explain none of it');
  assert.deepEqual(JSON.parse(h.store.getControl(SEARCH_LAST_READ)), { day: DAY_SH, providerMicros: 300000, localMicros: 0 });
  // Control: a Sonar row of the day is counted.
  const s = h.ledger.claimSearch({ eventKey: 'S1' });
  h.ledger.settleSearch(s.id, { actualMicros: 5600, source: 'model.usage', model: 'perplexity/sonar-pro' });
  const second = await h.ledger.reconcileSearch(h.clock.t);
  assert.equal(second.localMicros, 5600);
  // Both providers' rows still count in the day's spend and the search tier.
  assert.equal(h.ledger.spent().byTier.search, HOLD + HOLD + 5600);
  h.store.close();
});

test('moving between search providers: open rows refuse it until they settle at their hold, then the old provider\'s pause and reads go', async () => {
  const h = setup({ search: sonarBlock(), key: FAKE_SEARCH_KEY });
  assert.equal(searchLastProviderOf(h.store.getControl(SEARCH_LAST_PROVIDER)), SONAR, 'unset reads as the only provider there was');
  const c = h.ledger.claimSearch({ eventKey: 'E1' });
  assert.equal(c.ok, true);
  h.ledger.pauseSearch('key_limit');
  h.store.setControl(SEARCH_LAST_READ, JSON.stringify({ day: DAY_SH, providerMicros: 1, localMicros: 1 }), 'test');
  h.store.setControl('search_residual_over', 1, 'test');
  h.store.setControl('search_key_limit_seen', 'amount:1:2', 'test');
  h.store.bumpCounter('search_fail_streak', h.clock.t + MIN);
  h.ledger.attestSearchCap(PX, FAKE_PERPLEXITY_KEY, 'test');
  h.ledger.pauseSearchCap(PX, 'search_rules', 'test');
  // A row still held belongs to a run that is gone: it becomes unsettled, and the move is refused while it is open.
  assert.deepEqual(h.ledger.resetSearchForSwitch(PX), { ok: false, reason: 'reservations' });
  assert.equal(row(h.store, c.id).status, 'unsettled');
  assert.equal(searchPause(h.store), 'key_limit', 'nothing was cleared');
  assert.equal(h.store.getControl(SEARCH_LAST_PROVIDER), null);
  // After the wait it settles at its hold, never at 0, and the move goes through.
  h.clock.t += 16 * MIN;
  assert.deepEqual(h.ledger.resetSearchForSwitch(PX), { ok: true });
  const r = row(h.store, c.id);
  assert.deepEqual([r.status, r.actual_micros, r.source], ['settled', r.held_micros, 'search_hold']);
  assert.ok(r.actual_micros > 0);
  for (const k of [SEARCH_PAUSE_KEY, SEARCH_LAST_READ, 'search_residual_over', 'search_key_limit_seen']) assert.equal(h.store.getControl(k), null, k);
  assert.equal(h.store.peekCounter('search_fail_streak'), 0);
  assert.equal(h.store.getControl(SEARCH_LAST_PROVIDER), PX);
  // Attestations and cap pauses belong to their provider and stay.
  assert.equal(h.ledger.searchCapKeyMatches(PX, FAKE_PERPLEXITY_KEY), true);
  assert.equal(capPause(h.store), 'search_rules');
  // A chat row left open does not hold a search move back.
  const chat = h.ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 1000, eventKey: 'C' });
  h.ledger.markUnsettled(chat.id);
  assert.deepEqual(h.ledger.resetSearchForSwitch(SONAR), { ok: true }, 'control: back again, with only a chat row open');
  assert.equal(row(h.store, chat.id).status, 'unsettled', 'and that chat row is not touched');
  assert.equal(h.store.getControl(SEARCH_LAST_PROVIDER), SONAR);
  assert.throws(() => h.ledger.resetSearchForSwitch('none'), TypeError);
  assert.throws(() => h.ledger.resetSearchForSwitch('brave'), TypeError);
  h.store.close();
});

test('the snapshot says which provider, that its Key cannot be read, the declared balance and the cap pause', () => {
  const h = setup();
  const c = h.ledger.claimSearch({ eventKey: 'E1' });
  h.ledger.settleSearch(c.id, { actualMicros: HOLD, source: 'computed' });
  assert.deepEqual(h.ledger.searchSnapshot(), {
    on: true, provider: PX, keyReadable: false, capUsd: 20, capPaused: null,
    paused: null, countToday: 1, perDay: 10, spentMicros: HOLD, searchUsd: 2.1, keyDailyLimitUsd: null, priceLocked: true,
  });
  h.ledger.pauseSearchCap(PX, 'search_hard_cap', 'test');
  assert.equal(h.ledger.searchSnapshot().capPaused, 'search_hard_cap');
  // The store's own view follows the provider the console turned on.
  assert.equal(h.store.statusSnapshot().searchPaused, null, 'control: nothing recorded as turned on');
  h.store.setControl(SEARCH_ENABLED_CONTROL, PX, 'cli');
  assert.deepEqual([h.store.statusSnapshot().searchPaused, h.store.statusSnapshot().searchCapPaused], [SEARCH_CAP_PAUSE, 'search_hard_cap']);
  assert.equal(h.store.pauseState(null).search, SEARCH_CAP_PAUSE);
  assert.equal(h.store.pauseState(null).paid, null, 'a cap pause on search is not a paid pause');
  h.store.setControl(SEARCH_ENABLED_CONTROL, SONAR, 'cli');
  assert.deepEqual([h.store.statusSnapshot().searchPaused, h.store.statusSnapshot().searchCapPaused], [null, null], 'on Sonar the other provider\'s cap pause is not shown as stopping search');
  h.store.setControl(SEARCH_ENABLED_CONTROL, PX, 'cli');
  h.ledger.pauseSearch('credits');
  assert.equal(h.store.statusSnapshot().searchPaused, 'credits', 'search_paused is shown first');
  // Off: no provider, nothing claimed about its Key.
  delete h.eff.search;
  assert.deepEqual([h.ledger.searchSnapshot().on, h.ledger.searchSnapshot().provider, h.ledger.searchSnapshot().keyReadable, h.ledger.searchSnapshot().capUsd], [false, null, null, null]);
  h.store.close();
});
