// The Anthropic price fetcher (src/clo-plugin/lib/core/priceFetch.js) and the prices it lays over the lock
// (prices.js): parsing the pricing page's Markdown, the checks, the read itself over a stub fetch, keeping the result
// in clo.db, the alerts, the overlay the ledger holds with, the dearer settlement, and the bot's schedule on a fake
// clock. No network: every fetch here is a stub, and the page is a trimmed fixture.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createLedger } from '../../src/clo-plugin/lib/core/ledger.js';
import {
  checkFetched, createPriceScheduler, diffCards, fetchPricing, MAX_FACTOR, parsePricingMarkdown, PRICE_CHANGED_ALERT, PRICE_FETCH_FAILED_ALERT,
  PRICE_FETCH_USER_AGENT, PRICING_URL, runPriceFetch,
} from '../../src/clo-plugin/lib/core/priceFetch.js';
import { createPricedReader, dropFetchedForLock, effectivePrices, PRICE_FETCHED_KEY, PRICE_LAST_KEY, readFetchedRow } from '../../src/clo-plugin/lib/core/prices.js';
import { settleDearer, settleMicros } from '../../src/clo-plugin/lib/core/providers/cost.js';
import { openStore } from '../../src/clo-plugin/lib/core/store.js';
import { anthropicEffective, makeEffective } from '../fixtures/inbound.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIX = join(ROOT, 'tests', 'fixtures', 'pricing');
const page = (name) => readFileSync(join(FIX, name), 'utf8');
const EXCERPT = page('pricing-excerpt.md');
const CHANGED = page('pricing-changed.md');
const MALFORMED = page('pricing-malformed.md');
const HAND_BOOK = JSON.parse(readFileSync(join(ROOT, 'versions.lock.json'), 'utf8')).models.priceBooks.anthropic.models;
const ALL_IDS = ['claude-fable-5-2', 'claude-fable-5-1', 'claude-fable-5', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-haiku-5-5'];

const dir = mkdtempSync(join(tmpdir(), 'clo-price-fetch-'));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
let n = 0;
const T0 = Date.UTC(2026, 11, 15, 2, 0, 0);
const newStore = (clock = { t: T0 }) => ({ store: openStore(join(dir, `s${++n}.db`), { runGen: `g${n}`, now: () => clock.t }), clock });
const alertsOf = (store, kind) => store.listAlerts({}).filter((a) => a.kind === kind);

// A Response for a stub fetch.
const reply = (body, { status = 200, type = 'text/markdown; charset=utf-8', headers = {} } = {}) => new Response(body, { status, headers: { 'content-type': type, ...headers } });

test('parse: the excerpt gives the eight 5.x models, equal to the hand-entered book of versions.lock.json; Mythos and 4.x rows are skipped', () => {
  const r = parsePricingMarkdown(EXCERPT);
  assert.equal(r.ok, true, r.code);
  assert.deepEqual(Object.keys(r.cards).sort(), [...ALL_IDS].sort());
  // Ties the hand book to the page: a book typed from it reads the same, key for key.
  assert.deepEqual(r.cards, HAND_BOOK);
  assert.deepEqual(r.cards['claude-haiku-5-5'].long, { aboveTokens: 100000, inputPerM: 0.5, cacheWritePerM: 0.625, cacheWrite1hPerM: 1, cacheReadPerM: 0.05, outputPerM: 2.5 });
  assert.equal(r.cards['claude-opus-5-5'].long, undefined, 'only Haiku 5.5 has a long card');
  assert.match(EXCERPT, /Claude Mythos 5\.2/, 'control: the excerpt has a Mythos row');
  assert.match(EXCERPT, /Claude Opus 4\.8/, 'control: and 4.x rows');
  assert.equal(Object.keys(r.cards).some((id) => /mythos|-4-/.test(id)), false);
  // A Windows checkout has CRLF.
  assert.deepEqual(parsePricingMarkdown(EXCERPT.replace(/\n/g, '\r\n')).cards, r.cards);
});

test('parse: all or nothing; a bad cell, a broken header, a missing section, a duplicate or a stray parenthetical fails the whole page', () => {
  assert.equal(parsePricingMarkdown(EXCERPT).ok, true, 'control');
  assert.equal(parsePricingMarkdown(MALFORMED).code, 'bad_cell');
  assert.equal(parsePricingMarkdown(EXCERPT.replace('| Output tokens |', '| Output |')).code, 'bad_header');
  assert.equal(parsePricingMarkdown(EXCERPT.replace('## Model pricing', '## Something else')).code, 'no_section');
  const opus = '| Claude Opus 5 | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok |';
  assert.ok(EXCERPT.includes(opus), 'control: the row is there');
  assert.equal(parsePricingMarkdown(EXCERPT.replace(opus, `${opus}\n${opus}`)).code, 'duplicate');
  assert.equal(parsePricingMarkdown(EXCERPT.replace('| Claude Opus 5 |', '| Claude Opus 5 (batch) |')).code, 'bad_row');
  assert.equal(parsePricingMarkdown(EXCERPT.replace('(for prompts over 100,000 tokens)', '(for prompts over 200,000 tokens)')).code, 'bad_split');
  assert.equal(parsePricingMarkdown('<!doctype html><html></html>').ok, false);
  assert.equal(parsePricingMarkdown(null).ok, false);
  // A row of a model this build does not know is skipped, not a failure.
  const extra = EXCERPT.replace(opus, `${opus}\n| Claude Opus 5.7 | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok |`);
  assert.deepEqual(Object.keys(parsePricingMarkdown(extra).cards).sort(), [...ALL_IDS].sort());
});

test('check: shape, the cache-write multiples, at least four models, the models in use, the 3x bound and the long-card bound', () => {
  const { cards } = parsePricingMarkdown(EXCERPT);
  const inUse = { primary: 'claude-opus-5-5', decision: 'claude-haiku-5-5' };
  assert.deepEqual(checkFetched(cards, { inUse, refs: [HAND_BOOK], contextTokens: 24000 }), { ok: true }, 'control');
  const without = (id) => Object.fromEntries(Object.entries(cards).filter(([k]) => k !== id));
  assert.equal(checkFetched(without('claude-opus-5-5'), { inUse }).code, 'missing_in_use');
  assert.equal(checkFetched(without('claude-opus-5'), { inUse }).ok, true, 'control: a model not in use may be missing');
  const four = Object.fromEntries(Object.entries(cards).slice(0, 3));
  assert.equal(checkFetched(four, {}).code, 'too_few');
  const dear = structuredClone(cards);
  dear['claude-fable-5'].outputPerM = 50 * MAX_FACTOR + 1;
  assert.equal(checkFetched(dear, { refs: [HAND_BOOK] }).code, 'out_of_bounds');
  assert.equal(checkFetched(dear, { refs: [] }).ok, true, 'control: with no reference there is nothing to compare with');
  const cheap = structuredClone(cards);
  cheap['claude-sonnet-5-5'].outputPerM = 3;
  assert.equal(checkFetched(cheap, { refs: [HAND_BOOK] }).code, 'out_of_bounds', 'a fall beyond 3x is refused as well');
  const skewed = structuredClone(cards);
  skewed['claude-opus-5'].cacheWritePerM = 9;
  assert.equal(checkFetched(skewed, {}).code, 'rate_order');
  const longFirst = structuredClone(cards);
  longFirst['claude-haiku-5-5'].long.aboveTokens = 10000;
  assert.equal(checkFetched(longFirst, { inUse, refs: [], contextTokens: 24000 }).code, 'long_below_bound', 'the decision input is above 10000 tokens');
  // Review finding: the page dropping Haiku's long-prompt row parsed and passed, billing long prompts at short rates.
  const noLong = structuredClone(cards);
  assert.ok(noLong['claude-haiku-5-5'].long, 'control: the excerpt has the long card');
  delete noLong['claude-haiku-5-5'].long;
  assert.deepEqual(checkFetched(noLong, { inUse, refs: [HAND_BOOK], contextTokens: 24000 }), { ok: false, code: 'long_dropped', model: 'claude-haiku-5-5' });
  assert.equal(checkFetched(noLong, { inUse, refs: [], contextTokens: 24000 }).ok, true, 'control: with no reference there is nothing to compare with');
});

// Review finding: a lock that lands while the page is read (it drops the fetched row) must not be followed by that
// read's row: the price the owner just confirmed counts until the next fetch.
test('run: a lock during the read keeps nothing from that read and raises no alert (control: without a lock the row is kept)', async () => {
  const { store, clock } = newStore();
  const eff = bookEffective();
  try {
    const kept = await runPriceFetch({ store, getEffective: () => eff, handBook: HAND_BOOK, fetch: async () => reply(CHANGED), now: () => clock.t });
    assert.equal(kept.applied, true, 'control');
    assert.notEqual(store.getControl(PRICE_FETCHED_KEY), null, 'control');
    const raced = await runPriceFetch({
      store, getEffective: () => eff, handBook: HAND_BOOK, now: () => clock.t,
      fetch: async () => {
        assert.equal(dropFetchedForLock(store), true, 'the lock drops the row there was');
        return reply(CHANGED);
      },
    });
    assert.deepEqual([raced.ok, raced.code, raced.applied], [false, 'superseded', false]);
    assert.equal(store.getControl(PRICE_FETCHED_KEY), null, 'nothing read before the lock is kept');
    assert.equal(alertsOf(store, PRICE_FETCH_FAILED_ALERT).length, 0);
    assert.equal(JSON.parse(store.getControl(PRICE_LAST_KEY)).code, 'superseded');
    // The next fetch, after the lock, is kept again.
    const next = await runPriceFetch({ store, getEffective: () => eff, handBook: HAND_BOOK, fetch: async () => reply(CHANGED), now: () => clock.t });
    assert.equal(next.applied, true);
    assert.notEqual(store.getControl(PRICE_FETCHED_KEY), null);
  } finally {
    store.close();
  }
});

test('fetch: GET with a generic User-Agent, the Markdown body; HTML, other content types, errors, size and redirects are refused', async () => {
  const calls = [];
  const ok = await fetchPricing({ url: PRICING_URL, fetch: async (url, init) => { calls.push({ url, init }); return reply(EXCERPT); } });
  assert.equal(ok.ok, true);
  assert.equal(ok.text, EXCERPT);
  assert.equal(calls[0].url, PRICING_URL);
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.deepEqual(calls[0].init.headers, { accept: 'text/markdown', 'user-agent': PRICE_FETCH_USER_AGENT });
  assert.equal(calls[0].init.body, undefined, 'no body: nothing of the user is sent');

  assert.equal((await fetchPricing({ fetch: async () => reply('<!doctype html><p>x</p>', { type: 'text/plain' }) })).code, 'not_markdown');
  assert.equal((await fetchPricing({ fetch: async () => reply(EXCERPT, { type: 'text/html' }) })).code, 'not_markdown');
  assert.equal((await fetchPricing({ fetch: async () => reply(EXCERPT, { type: 'text/plain' }) })).ok, true, 'control: text/plain is read');
  assert.equal((await fetchPricing({ fetch: async () => reply('gone', { status: 404 }) })).code, 'http_404');
  assert.equal((await fetchPricing({ fetch: async () => { throw new TypeError('fetch failed'); } })).code, 'network');
  assert.equal((await fetchPricing({ maxBytes: 100, fetch: async () => reply(EXCERPT) })).code, 'too_large');
  const hang = await fetchPricing({
    timeoutMs: 5,
    fetch: (url, init) => new Promise((res, rej) => init.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))),
  });
  assert.equal(hang.code, 'timeout');
  // Headers arrive, then the body stalls: the same timer aborts the body read (a real fetch errors the stream on abort).
  let stalledChunk = false;
  const stall = await fetchPricing({
    timeoutMs: 5,
    fetch: async (url, init) => new Response(new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode('## Model pricing\n'));
        stalledChunk = true;
        init.signal.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
      },
    }), { status: 200, headers: { 'content-type': 'text/markdown' } }),
  });
  assert.equal(stalledChunk, true, 'control: the first chunk was sent');
  assert.equal(stall.code, 'timeout');

  const hop = (location) => async (url) => (url === PRICING_URL ? reply('', { status: 301, headers: { location } }) : reply(EXCERPT));
  assert.equal((await fetchPricing({ fetch: hop('https://platform.claude.com/docs/en/other.md') })).ok, true, 'control: the same host is followed once');
  assert.equal((await fetchPricing({ fetch: hop('https://elsewhere.example/pricing.md') })).code, 'redirect');
  assert.equal((await fetchPricing({ fetch: hop('http://platform.claude.com/docs/pricing.md') })).code, 'redirect', 'never down to http');
  const twice = async () => reply('', { status: 302, headers: { location: '/docs/again.md' } });
  assert.equal((await fetchPricing({ fetch: twice })).code, 'redirect', 'one redirect at most');
});

// An Anthropic effective file locked at the hand book's prices, as clo model lock writes it.
const bookEffective = () => {
  const eff = anthropicEffective({ mode: 'live' });
  eff.models.primary.price = structuredClone(HAND_BOOK['claude-opus-5-5']);
  eff.models.decision.price = structuredClone(HAND_BOOK['claude-haiku-5-5']);
  return eff;
};

test('run: a changed page applies at once, rises and falls alike, with one price_changed alert per model; an unchanged page raises none', async () => {
  const { store, clock } = newStore();
  const eff = bookEffective();
  const getEffective = () => eff;
  try {
    const same = await runPriceFetch({ store, getEffective, handBook: HAND_BOOK, fetch: async () => reply(EXCERPT), now: () => clock.t });
    assert.equal(same.ok, true);
    assert.equal(same.applied, true);
    assert.deepEqual(same.changed, []);
    assert.equal(alertsOf(store, PRICE_CHANGED_ALERT).length, 0, 'control: no change, no alert');
    assert.equal(readFetchedRow(store.getControl(PRICE_FETCHED_KEY)).fetchedAt, T0, 'the row is kept even when nothing changed');

    clock.t += 3600000;
    const changed = await runPriceFetch({ store, getEffective, handBook: HAND_BOOK, fetch: async () => reply(CHANGED), now: () => clock.t });
    assert.equal(changed.ok, true);
    assert.deepEqual(changed.changed.map((c) => c.id).sort(), ['claude-opus-5-5', 'claude-sonnet-5-5']);
    assert.deepEqual(changed.changed.find((c) => c.id === 'claude-opus-5-5').fields, [{ field: 'outputPerM', old: 20, new: 22 }]);
    const row = readFetchedRow(store.getControl(PRICE_FETCHED_KEY));
    assert.equal(row.cards['claude-opus-5-5'].outputPerM, 22);
    assert.equal(row.cards['claude-sonnet-5-5'].outputPerM, 9, 'a fall applies too');
    assert.equal(row.url, PRICING_URL);
    const alerts = alertsOf(store, PRICE_CHANGED_ALERT);
    assert.equal(alerts.length, 2);
    const opus = alerts.find((a) => a.detail.model === 'claude-opus-5-5');
    assert.deepEqual(opus.detail, { model: 'claude-opus-5-5', count: 1, field: 'outputPerM', oldRate: 20, newRate: 22 });
    assert.deepEqual(JSON.parse(store.getControl(PRICE_LAST_KEY)), { at: clock.t, ok: true, code: null, changed: ['claude-opus-5-5', 'claude-sonnet-5-5'] });
  } finally {
    store.close();
  }
});

test('run: a failed read, a bad page or an out-of-bounds price keeps the old row and raises price_fetch_failed; a dry run writes nothing at all', async () => {
  const { store, clock } = newStore();
  const eff = anthropicEffective({ mode: 'live' });
  const getEffective = () => eff;
  try {
    assert.equal((await runPriceFetch({ store, getEffective, handBook: HAND_BOOK, fetch: async () => reply(EXCERPT), now: () => clock.t })).ok, true);
    const kept = store.getControl(PRICE_FETCHED_KEY);
    clock.t += 1000;
    const bad = await runPriceFetch({ store, getEffective, handBook: HAND_BOOK, fetch: async () => reply(MALFORMED), now: () => clock.t });
    assert.equal(bad.code, 'parse_bad_cell');
    const far = EXCERPT.replace('| Claude Fable 5 | $10 / MTok | $12.50 / MTok | $20 / MTok | $1 / MTok | $50 / MTok |', '| Claude Fable 5 | $10 / MTok | $12.50 / MTok | $20 / MTok | $1 / MTok | $500 / MTok |');
    assert.notEqual(far, EXCERPT, 'control: the row was replaced');
    const oob = await runPriceFetch({ store, getEffective, handBook: HAND_BOOK, fetch: async () => reply(far), now: () => clock.t });
    assert.equal(oob.code, 'check_out_of_bounds');
    assert.equal(oob.model, 'claude-fable-5');
    const down = await runPriceFetch({ store, getEffective, handBook: HAND_BOOK, fetch: async () => { throw new TypeError('x'); }, now: () => clock.t });
    assert.equal(down.code, 'network');
    assert.equal(store.getControl(PRICE_FETCHED_KEY), kept, 'the old row stays');
    assert.deepEqual(alertsOf(store, PRICE_FETCH_FAILED_ALERT).map((a) => a.detail.code).sort(), ['check_out_of_bounds', 'network', 'parse_bad_cell']);
    assert.equal(JSON.parse(store.getControl(PRICE_LAST_KEY)).code, 'network');

    const before = [store.getControl(PRICE_FETCHED_KEY), store.getControl(PRICE_LAST_KEY), store.listAlerts({}).length];
    const dry = await runPriceFetch({ store, getEffective, handBook: HAND_BOOK, fetch: async () => reply(CHANGED), now: () => clock.t + 5, dryRun: true });
    assert.equal(dry.ok, true);
    assert.equal(dry.applied, false);
    assert.equal(dry.changed.length, 2, 'the dry run still says what would change');
    const dryBad = await runPriceFetch({ store, getEffective, handBook: HAND_BOOK, fetch: async () => reply(MALFORMED), now: () => clock.t + 6, dryRun: true });
    assert.equal(dryBad.ok, false);
    assert.deepEqual([store.getControl(PRICE_FETCHED_KEY), store.getControl(PRICE_LAST_KEY), store.listAlerts({}).length], before, 'not even an alert');
  } finally {
    store.close();
  }
});

test('run: a page without a model in use fails; off the Anthropic kind nothing is written (control: on Anthropic it is)', async () => {
  const { store, clock } = newStore();
  try {
    const sonnetOut = EXCERPT.split(/\r?\n/).filter((l) => !l.startsWith('| Claude Opus 5.5 ')).join('\n');
    const eff = anthropicEffective({ mode: 'live' });
    const r = await runPriceFetch({ store, getEffective: () => eff, handBook: HAND_BOOK, fetch: async () => reply(sonnetOut), now: () => clock.t });
    assert.equal(r.code, 'check_missing_in_use');
    assert.equal(r.model, 'claude-opus-5-5');

    const or = makeEffective();
    const off = await runPriceFetch({ store, getEffective: () => or, handBook: HAND_BOOK, fetch: async () => reply(CHANGED), now: () => clock.t });
    assert.equal(off.ok, true);
    assert.equal(off.applied, false);
    assert.equal(store.getControl(PRICE_FETCHED_KEY), null);
    const on = await runPriceFetch({ store, getEffective: () => eff, handBook: HAND_BOOK, fetch: async () => reply(CHANGED), now: () => clock.t });
    assert.equal(on.applied, true, 'control');
    assert.notEqual(store.getControl(PRICE_FETCHED_KEY), null);
  } finally {
    store.close();
  }
});

test('overlay: a fetched card prices only its own locked model, only on Anthropic, only where it fits; the ledger holds at it', () => {
  const { cards } = parsePricingMarkdown(CHANGED);
  const row = { fetchedAt: T0, url: PRICING_URL, cards };
  const eff = anthropicEffective();
  const out = effectivePrices(eff, row);
  assert.equal(out.models.primary.price.outputPerM, 22);
  assert.equal(out.models.primary.priceSource, 'fetched');
  assert.equal(out.models.primary.priceFetchedAt, T0);
  assert.equal(out.models.decision.priceSource, 'fetched');
  assert.equal(eff.models.primary.price.outputPerM, 20, 'the input is not changed');
  assert.equal(eff.models.primary.priceSource, undefined);

  assert.equal(effectivePrices(eff, null), eff, 'control: no row, the lock');
  const or = makeEffective();
  assert.equal(effectivePrices(or, { ...row, cards: { ...cards, 'anthropic/fake-opus': cards['claude-opus-5-5'] } }), or, 'OpenRouter is never overlaid');
  const unlocked = anthropicEffective({ models: { primary: { price: null } } });
  assert.equal(effectivePrices(unlocked, row).models.primary.price, null, 'a model nobody locked gets no price from a fetch');
  const other = anthropicEffective({ models: { primary: { id: 'claude-sonnet-5-5' } } });
  assert.equal(effectivePrices(other, { ...row, cards: { 'claude-opus-5-5': cards['claude-opus-5-5'] } }).models.primary.priceSource, undefined, 'no card for this id');
  const tooLong = anthropicEffective({ models: { primary: { contextTokens: 200000 } } });
  const longRow = { ...row, cards: { 'claude-opus-5-5': { ...cards['claude-opus-5-5'], long: { ...cards['claude-opus-5-5'], aboveTokens: 100000 } } } };
  assert.equal(effectivePrices(tooLong, longRow).models.primary.priceSource, undefined, 'a long card that begins below the input bound is not used');

  // The ledger, through the priced reader, holds at the fetched price.
  const { store } = newStore();
  try {
    const plain = createLedger({ store, getEffective: () => eff, fetch: null, getKey: () => null });
    const priced = createLedger({ store, getEffective: createPricedReader(() => eff, store), fetch: null, getKey: () => null });
    const before = plain.holdMicros('reply_required');
    assert.equal(priced.holdMicros('reply_required'), before, 'control: no fetched row yet');
    store.setControl(PRICE_FETCHED_KEY, JSON.stringify(row), 'test');
    assert.ok(priced.holdMicros('reply_required') > before, 'the dearer fetched output price holds more');
    store.setControl(PRICE_FETCHED_KEY, '{"not":"a row"}', 'test');
    assert.equal(priced.holdMicros('reply_required'), before, 'a row that cannot be read gives the lock');
  } finally {
    store.close();
  }
});

test('ceiling: a fetched output above $30/M applies like any other change, and its price_changed alert says so (owner, 2026-12-15)', async () => {
  const { cards } = parsePricingMarkdown(EXCERPT);
  const inUse = { primary: 'claude-opus-5-5', decision: 'claude-haiku-5-5' };
  const dear = structuredClone(cards);
  dear['claude-opus-5-5'].outputPerM = 55;
  assert.deepEqual(checkFetched(dear, { inUse, refs: [HAND_BOOK], contextTokens: 24000 }), { ok: true });

  const { store, clock } = newStore();
  try {
    const eff = anthropicEffective({ mode: 'live' });
    assert.ok(eff.models.primary.price.outputPerM <= 30, 'premise: the fixture locks Opus 5.5 below the ceiling');
    const page55 = EXCERPT.replace(/^(\| Claude Opus 5\.5 \|.*\| )\$\d+(\.\d+)? \/ MTok \|$/m, (_, head) => `${head}$55 / MTok |`);
    assert.notEqual(page55, EXCERPT, 'control: the row was replaced');
    const r = await runPriceFetch({ store, getEffective: () => eff, handBook: HAND_BOOK, fetch: async () => reply(page55), now: () => clock.t });
    assert.equal(r.ok, true);
    assert.equal(r.applied, true);
    assert.equal(readFetchedRow(store.getControl(PRICE_FETCHED_KEY)).cards['claude-opus-5-5'].outputPerM, 55);
    assert.deepEqual(alertsOf(store, PRICE_FETCH_FAILED_ALERT), []);
    const changed = alertsOf(store, PRICE_CHANGED_ALERT);
    const opus = changed.find((a) => a.detail.model === 'claude-opus-5-5');
    assert.equal(opus.detail.code, 'above_ceiling');
    assert.equal(opus.detail.newRate, 55);
    // Control in the same run: a change that stays below the ceiling carries no such code.
    clock.t += 60000;
    const cheaper = page55.replace(/^(\| Claude Opus 5\.5 \|.*\| )\$55 \/ MTok \|$/m, (_, head) => `${head}$24 / MTok |`);
    assert.notEqual(cheaper, page55, 'control: the row was replaced again');
    await runPriceFetch({ store, getEffective: () => eff, handBook: HAND_BOOK, fetch: async () => reply(cheaper), now: () => clock.t });
    const after = alertsOf(store, PRICE_CHANGED_ALERT).filter((a) => a.detail.model === 'claude-opus-5-5');
    assert.equal(after.length, 2);
    assert.equal(after.at(-1).detail.newRate, 24);
    assert.equal(after.at(-1).detail.code, undefined);
  } finally {
    store.close();
  }

  // The overlay counts such a card too.
  const eff = anthropicEffective();
  const row = { fetchedAt: T0, url: PRICING_URL, cards: dear };
  assert.equal(effectivePrices(eff, row).models.primary.priceSource, 'fetched');
  assert.equal(effectivePrices(eff, row).models.primary.price.outputPerM, 55);
});

test('overlay: with prices.fetchCron "" (off) the fetched prices are not counted (control: "default" counts them)', () => {
  const { cards } = parsePricingMarkdown(CHANGED);
  const row = { fetchedAt: T0, url: PRICING_URL, cards };
  const on = anthropicEffective();
  assert.equal(effectivePrices(on, row).models.primary.priceSource, 'fetched', 'control');
  const off = { ...on, prices: { ...on.prices, fetchCron: '' } };
  assert.equal(effectivePrices(off, row), off);
});

test('priced reader: a store that cannot be read gives the lock and logs it once (control: a good read logs nothing)', () => {
  const eff = anthropicEffective();
  const { cards } = parsePricingMarkdown(CHANGED);
  const text = JSON.stringify({ fetchedAt: T0, url: PRICING_URL, cards });
  let broken = false;
  const logged = [];
  const read = createPricedReader(() => eff, { getControl: () => { if (broken) throw new Error('x'); return text; } }, (event, fields) => logged.push([event, fields.code]));
  assert.equal(read().models.primary.priceSource, 'fetched');
  assert.deepEqual(logged, [], 'control');
  broken = true;
  assert.equal(read().models.primary.priceSource, undefined);
  read();
  assert.deepEqual(logged, [['price_overlay', 'store_read_error']]);
});

test('settleDearer: a price change during a call settles at the dearer price, with the flags of both', () => {
  const usage = { input: 1000, output: 1000, cacheRead: 0, cacheWrite: 0 };
  const low = settleMicros(usage, { inputPerM: 4, outputPerM: 20, cacheReadPerM: 0.2, cacheWritePerM: 5, cacheWrite1hPerM: 8 }, { kind: 'anthropic' });
  const high = settleMicros(usage, { inputPerM: 4, outputPerM: 22, cacheReadPerM: 0.2, cacheWritePerM: 5, cacheWrite1hPerM: 8 }, { kind: 'anthropic' });
  assert.ok(high.micros > low.micros, 'control: the two prices differ');
  assert.equal(settleDearer(low, high).micros, high.micros);
  assert.equal(settleDearer(high, low).micros, high.micros);
  assert.equal(settleDearer(low, null), low);
  assert.equal(settleDearer(null, high), high);
  assert.equal(settleDearer(null, null), null);
  assert.deepEqual(settleDearer({ micros: 5, flags: ['a'] }, { micros: 3, flags: ['b'] }).flags.sort(), ['a', 'b']);
});

test('diffCards: per model and per rate; a model with no earlier price is no change', () => {
  const { cards } = parsePricingMarkdown(EXCERPT);
  const next = structuredClone(cards);
  next['claude-haiku-5-5'].long.outputPerM = 3;
  assert.deepEqual(diffCards(cards, next), [{ id: 'claude-haiku-5-5', fields: [{ field: 'long.outputPerM', old: 2.5, new: 3 }] }]);
  assert.deepEqual(diffCards(cards, cards), []);
  assert.deepEqual(diffCards({}, cards), []);
});

// A fake clock and timer queue for the schedule.
function fakeTimers(clock) {
  const timers = new Set();
  return {
    timers,
    setTimer: (fn, ms) => {
      const t = { fn, at: clock.t + ms, unref() {} };
      timers.add(t);
      return t;
    },
    clearTimer: (t) => timers.delete(t),
    // Runs every timer due by `to`, in time order, moving the clock.
    async advance(to) {
      for (;;) {
        const due = [...timers].filter((t) => t.at <= to).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers.delete(due);
        clock.t = due.at;
        due.fn();
        await new Promise((r) => setImmediate(r));
      }
      clock.t = to;
    },
  };
}

// 2026-12-15 03:59:00 Shanghai time.
const BEFORE_FOUR = Date.UTC(2026, 11, 14, 19, 59, 0);

test('schedule: fires once on a matching minute, never twice in it; "" is off; OpenRouter never fetches; a test run only reads loopback', async () => {
  const { store, clock } = newStore({ t: BEFORE_FOUR });
  try {
    const calls = [];
    const fetch = async (url) => { calls.push(url); return reply(EXCERPT); };
    const effOf = (prices) => ({ ...anthropicEffective(), prices });
    // A fresh fetched row, so the start catch-up does not run here.
    store.setControl(PRICE_FETCHED_KEY, JSON.stringify({ fetchedAt: clock.t, url: PRICING_URL, cards: parsePricingMarkdown(EXCERPT).cards }), 'test');
    const make = (eff, over = {}) => {
      const tm = fakeTimers(clock);
      const s = createPriceScheduler({ store, fetch, getEffective: () => eff, now: () => clock.t, setTimer: tm.setTimer, clearTimer: tm.clearTimer, handBook: () => HAND_BOOK, ...over });
      return { s, tm };
    };
    const a = make(effOf({ fetchCron: '0 4 * * *' }));
    a.s.start();
    await a.tm.advance(BEFORE_FOUR + 30000);
    assert.equal(calls.length, 0, 'control: 03:59 does not match');
    await a.tm.advance(BEFORE_FOUR + 3 * 60000);
    assert.equal(calls.length, 1, 'once at 04:00, not again at 04:01 or 04:02');
    assert.equal(calls[0], PRICING_URL);
    a.s.stop();
    assert.equal(a.tm.timers.size, 0, 'stop clears every timer');

    clock.t = BEFORE_FOUR;
    const off = make(effOf({ fetchCron: '' }));
    off.s.start();
    await off.tm.advance(BEFORE_FOUR + 3 * 60000);
    off.s.stop();
    clock.t = BEFORE_FOUR;
    const or = make({ ...makeEffective(), prices: { fetchCron: '0 4 * * *' } });
    or.s.start();
    await or.tm.advance(BEFORE_FOUR + 3 * 60000);
    or.s.stop();
    clock.t = BEFORE_FOUR;
    const testRun = make(effOf({ fetchCron: '0 4 * * *' }), { testMode: true });
    testRun.s.start();
    await testRun.tm.advance(BEFORE_FOUR + 3 * 60000);
    testRun.s.stop();
    assert.equal(calls.length, 1, 'none of the three fetched');
    clock.t = BEFORE_FOUR;
    const loop = make(effOf({ fetchCron: '0 4 * * *', url: 'http://127.0.0.1:9/pricing.md' }), { testMode: true });
    loop.s.start();
    await loop.tm.advance(BEFORE_FOUR + 3 * 60000);
    loop.s.stop();
    assert.deepEqual(calls.slice(1), ['http://127.0.0.1:9/pricing.md'], 'control: in test mode a loopback address is read');
    clock.t = BEFORE_FOUR;
    const outside = make(effOf({ fetchCron: '0 4 * * *', url: 'http://127.0.0.1:9/pricing.md' }));
    outside.s.start();
    await outside.tm.advance(BEFORE_FOUR + 3 * 60000);
    outside.s.stop();
    assert.equal(calls.length, 2, 'outside test mode a prices.url is never used');
  } finally {
    store.close();
  }
});

test('schedule: at start a missing or day-old fetch is caught up once after one to five minutes (control: a fresh one is not); one fetch at a time', async () => {
  const { store, clock } = newStore({ t: Date.UTC(2026, 11, 15, 6, 30, 0) });
  try {
    const calls = [];
    let release;
    const gate = new Promise((r) => { release = r; });
    const fetch = async (url) => { calls.push(url); await gate; return reply(EXCERPT); };
    const eff = { ...anthropicEffective(), prices: { fetchCron: '0 4 * * *' } };
    const tm = fakeTimers(clock);
    const s = createPriceScheduler({ store, fetch, getEffective: () => eff, now: () => clock.t, setTimer: tm.setTimer, clearTimer: tm.clearTimer, random: () => 0.5 });
    const t0 = clock.t;
    s.start();
    await tm.advance(t0 + 60000 - 1);
    assert.equal(calls.length, 0, 'not in the first minute');
    await tm.advance(t0 + 5 * 60000);
    assert.equal(calls.length, 1, 'caught up once');
    const running = s.running();
    assert.ok(running, 'a fetch is under way');
    release();
    await running;
    assert.ok(readFetchedRow(store.getControl(PRICE_FETCHED_KEY)).fetchedAt >= t0 + 60000, 'kept');
    s.stop();

    const again = createPriceScheduler({ store, fetch, getEffective: () => eff, now: () => clock.t, setTimer: tm.setTimer, clearTimer: tm.clearTimer, random: () => 0 });
    const t1 = clock.t;
    again.start();
    await tm.advance(t1 + 10 * 60000);
    again.stop();
    assert.equal(calls.length, 1, 'a fetch younger than a day is not caught up');
  } finally {
    store.close();
  }
});
