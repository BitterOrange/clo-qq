// Local cost arithmetic: usageMicros, token pricing with its flags, settlement by kind and runtime
// (own-runtime OpenRouter at the reported cost, tokens only without one) and the static bound a probe uses. The
// arithmetic is pure. One case runs the real ledger on a temp database with a mock Key read, to show why an
// OpenRouter settlement must not exceed the reported cost. No network.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import {
  COST_ABOVE_COMPUTED_ALERT, computeMicros, FAST_MULTIPLIER, GEO_US_MULTIPLIER, REPORTED_ABOVE_COMPUTED_MARGIN, searchHoldMicros, searchMicros, searchRequestMicros, searchWorstMicros, settleMicros, usageMicros, worstCaseMicros,
} from '../../src/clo-plugin/lib/core/providers/cost.js';
import { createLedger } from '../../src/clo-plugin/lib/core/ledger.js';
import { createLog } from '../../src/clo-plugin/lib/core/log.js';
import { openStore } from '../../src/clo-plugin/lib/core/store.js';
import { FAKE_OPENROUTER_KEY } from '../harness/fake-keys.mjs';

// The price book's figures for the two models, per million tokens.
const OPUS = { inputPerM: 4, outputPerM: 20, cacheReadPerM: 0.2, cacheWritePerM: 5, cacheWrite1hPerM: 8 };
const HAIKU = {
  inputPerM: 0.1, outputPerM: 0.5, cacheReadPerM: 0.01, cacheWritePerM: 0.125, cacheWrite1hPerM: 0.2,
  long: { aboveTokens: 100000, inputPerM: 0.5, outputPerM: 2.5, cacheReadPerM: 0.05, cacheWritePerM: 0.625, cacheWrite1hPerM: 1 },
};
// The OpenRouter lock's shape: no 1h rate, no long card.
const OR_PRICE = { inputPerM: 4, outputPerM: 20, cacheReadPerM: 0.2, cacheWritePerM: 5 };
const std = (over = {}) => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, geo: 'global', speed: 'standard', ...over });

test('usageMicros: reported cost first, tokens at the locked price as the fallback, on every input', () => {
  const bare = { inputPerM: 4, outputPerM: 20 };
  const mixed = { input: 50, output: 40, cacheRead: 1000, cacheWrite: 150, costUsd: null };
  for (const p of [OR_PRICE, bare, null, undefined]) {
    for (const u of [null, undefined, {}, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, { costUsd: 'x' }]) assert.equal(usageMicros(u, p), null, JSON.stringify([u, p]));
    // A reported cost needs no price, and rounds up.
    assert.deepEqual(usageMicros({ costUsd: 0.0123 }, p), { micros: 12300, source: 'model.usage' });
    assert.deepEqual(usageMicros({ costUsd: 0.0000001 }, p), { micros: 1, source: 'model.usage' });
  }
  // Zero, negative or unreadable is not a reported cost: the tokens are priced, and with no price there is no figure.
  assert.deepEqual(usageMicros({ costUsd: 0, input: 100 }, OR_PRICE), { micros: 400, source: 'computed' });
  assert.deepEqual(usageMicros({ costUsd: -1, output: 5 }, OR_PRICE), { micros: 100, source: 'computed' });
  assert.deepEqual(usageMicros({ costUsd: 'x', input: 3 }, OR_PRICE), { micros: 12, source: 'computed' });
  assert.equal(usageMicros({ costUsd: 0, input: 100 }, null), null);
  assert.deepEqual(usageMicros(mixed, OR_PRICE), { micros: 50 * 4 + 40 * 20 + 1000 * 0.2 + 150 * 5, source: 'computed' });
  // Without cache rates the cached parts are priced as input.
  assert.deepEqual(usageMicros(mixed, bare), { micros: 50 * 4 + 40 * 20 + 1000 * 4 + 150 * 4, source: 'computed' });
  // Reported first: it ignores geo, speed and 1h writes.
  assert.deepEqual(usageMicros({ costUsd: 0.0123, input: 9e9, geo: 'us' }, OPUS), { micros: 12300, source: 'model.usage' });
});

test('computeMicros: Opus at the standard rates', () => {
  assert.deepEqual(computeMicros(std({ input: 1000, output: 500, cacheRead: 2000, cacheWrite: 4000 }), OPUS),
    { micros: 1000 * 4 + 500 * 20 + 2000 * 0.2 + 4000 * 5, source: 'computed', flags: [] });
  // output already holds the thinking tokens; nothing is added for them.
  assert.equal(computeMicros(std({ output: 1000 }), OPUS).micros, 20000);
  // Fractions round up to the next micro.
  assert.equal(computeMicros(std({ cacheRead: 3 }), OPUS).micros, 1);
});

test('computeMicros: five-minute and one-hour writes, and writes with no split', () => {
  const five = computeMicros(std({ cacheWrite: 4000 }), OPUS);
  assert.deepEqual(five, { micros: 20000, source: 'computed', flags: [] });
  const hour = computeMicros(std({ cacheWrite1h: 4000 }), OPUS);
  assert.deepEqual(hour, { micros: 32000, source: 'computed', flags: ['cache_1h'] });
  const both = computeMicros(std({ cacheWrite: 1000, cacheWrite1h: 1000 }), OPUS);
  assert.deepEqual(both, { micros: 5000 + 8000, source: 'computed', flags: ['cache_1h'] });
  // Reported without the split: all of it at the dearer rate, and flagged.
  const unsplit = computeMicros(std({ cacheWrite: 4000, cacheWrite1h: null }), OPUS);
  assert.deepEqual(unsplit, { micros: 32000, source: 'computed', flags: ['cache_unsplit'] });
  // No split concept at all (the OpenRouter usage shape): five minutes, no flag.
  const { cacheWrite1h, ...noSplit } = std({ cacheWrite: 4000 });
  assert.equal(cacheWrite1h, 0);
  assert.deepEqual(computeMicros(noSplit, OPUS), { micros: 20000, source: 'computed', flags: [] });
  // A null split with no writes has nothing to flag.
  assert.deepEqual(computeMicros(std({ input: 10, cacheWrite1h: null }), OPUS).flags, []);
});

test('computeMicros: the Haiku long-prompt card starts above 100000 prompt tokens', () => {
  assert.deepEqual(computeMicros(std({ input: 100000, output: 100 }), HAIKU), { micros: 10000 + 50, source: 'computed', flags: [] });
  assert.deepEqual(computeMicros(std({ input: 100001, output: 100 }), HAIKU), { micros: Math.ceil(100001 * 0.5 + 100 * 2.5), source: 'computed', flags: [] });
  // The prompt counts cached tokens too.
  const mixed = computeMicros(std({ input: 50000, cacheRead: 50001 }), HAIKU);
  assert.equal(mixed.micros, Math.ceil(50000 * 0.5 + 50001 * 0.05));
  const under = computeMicros(std({ input: 50000, cacheRead: 50000 }), HAIKU);
  assert.equal(under.micros, Math.ceil(50000 * 0.1 + 50000 * 0.01));
  // Opus has no long card: the same count stays on its one card.
  assert.equal(computeMicros(std({ input: 200000 }), OPUS).micros, 800000);
});

test('computeMicros: US-only inference is x1.1 and only noted; fast mode is x2 and flagged', () => {
  assert.equal(GEO_US_MULTIPLIER, 1.1);
  assert.equal(FAST_MULTIPLIER, 2);
  const base = computeMicros(std({ input: 1000 }), OPUS);
  assert.deepEqual(base, { micros: 4000, source: 'computed', flags: [] });
  // US-only is accepted: priced, noted, and never a flag (a flag pauses paid work).
  assert.deepEqual(computeMicros(std({ input: 1000, geo: 'us' }), OPUS), { micros: 4400, source: 'computed', flags: [], notes: ['geo_us'] });
  assert.equal('notes' in base, false, 'a standard figure carries no note');
  assert.deepEqual(computeMicros(std({ input: 1000, speed: 'fast' }), OPUS), { micros: 8000, source: 'computed', flags: ['speed_fast'] });
  assert.deepEqual(computeMicros(std({ input: 1000, geo: 'us', speed: 'fast' }), OPUS), { micros: 8800, source: 'computed', flags: ['speed_fast'], notes: ['geo_us'] });
  // Reported but unreadable is priced at the dearer known rate, and flagged as unknown.
  assert.deepEqual(computeMicros(std({ input: 1000, geo: null }), OPUS), { micros: 4400, source: 'computed', flags: ['geo_unknown'] });
  assert.deepEqual(computeMicros(std({ input: 1000, geo: 'eu' }), OPUS), { micros: 4400, source: 'computed', flags: ['geo_unknown'] });
  // Only the exact string is accepted.
  for (const geo of ['US', 'us ', 'usa', '', 0, {}]) assert.deepEqual(computeMicros(std({ input: 1000, geo }), OPUS).flags, ['geo_unknown'], JSON.stringify(geo));
  assert.deepEqual(computeMicros(std({ input: 1000, speed: null }), OPUS), { micros: 8000, source: 'computed', flags: ['speed_unknown'] });
  // Not reported at all (absent): the standard rate, as for a provider that has no such field.
  const { geo, speed, ...bare } = std({ input: 1000 });
  assert.ok(geo && speed);
  assert.deepEqual(computeMicros(bare, OPUS), base);
});

test('computeMicros: zero or missing usage and an unusable price give null, never zero', () => {
  for (const u of [null, undefined, 'x', {}, std(), std({ geo: 'us' }), std({ input: -5, output: Number.NaN, cacheRead: Infinity })]) {
    assert.equal(computeMicros(u, OPUS), null, JSON.stringify(u));
  }
  for (const p of [null, undefined, {}, { inputPerM: 4 }, { outputPerM: 20 }, { inputPerM: 'x', outputPerM: 20 }, { inputPerM: -1, outputPerM: 20 }]) {
    assert.equal(computeMicros(std({ input: 10 }), p), null, JSON.stringify(p));
  }
  // A long card that cannot be read prices nothing, above or below its threshold.
  assert.equal(computeMicros(std({ input: 200000 }), { ...HAIKU, long: { aboveTokens: 100000, inputPerM: 0.5 } }), null);
  assert.equal(computeMicros(std({ input: 10 }), { ...HAIKU, long: { inputPerM: 0.5, outputPerM: 2.5 } }), null);
  // Positive control: the same usage with a usable price is priced.
  assert.equal(computeMicros(std({ input: 10 }), OPUS).micros, 40);
  assert.equal(computeMicros(std({ input: 200000 }), HAIKU).micros, 100000);
});

test('computeMicros: rates missing from the book fall back to the documented multiples of the input rate', () => {
  const thin = { inputPerM: 4, outputPerM: 20 };
  assert.equal(computeMicros(std({ cacheRead: 1000 }), thin).micros, 4000);
  assert.equal(computeMicros(std({ cacheWrite: 1000 }), thin).micros, 5000);
  assert.equal(computeMicros(std({ cacheWrite1h: 1000 }), thin).micros, 8000);
});

test('settleMicros, no runtime named: OpenRouter is today\'s reported-first order; Anthropic prices tokens', () => {
  const reported = { input: 50, output: 40, cacheRead: 1000, cacheWrite: 150, costUsd: 0.0123, model: 'anthropic/claude-opus-5.5' };
  assert.deepEqual(settleMicros(reported, OR_PRICE, { kind: 'openrouter' }), { micros: 12300, source: 'model.usage', flags: [] });
  const tokensOnly = { ...reported, costUsd: null };
  assert.deepEqual(settleMicros(tokensOnly, OR_PRICE, { kind: 'openrouter' }), { ...usageMicros(tokensOnly, OR_PRICE), flags: [] });
  assert.equal(settleMicros({ ...reported, costUsd: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, OR_PRICE, { kind: 'openrouter' }), null);
  // Anthropic reports no cost; a costUsd that turned up anyway is not trusted over the tokens.
  const an = std({ input: 1000, output: 100, geo: 'us' });
  assert.deepEqual(settleMicros({ ...an, costUsd: 0.000001 }, OPUS, { kind: 'anthropic' }), computeMicros(an, OPUS));
  assert.deepEqual(settleMicros(an, OPUS, { kind: 'anthropic' }), { micros: 6600, source: 'computed', flags: [], notes: ['geo_us'] });
  assert.equal(settleMicros(std(), OPUS, { kind: 'anthropic' }), null);
  // An unknown kind settles nothing.
  assert.equal(settleMicros(reported, OR_PRICE, { kind: 'openai' }), null);
  assert.equal(settleMicros(reported, OR_PRICE), null);
});

test('worstCaseMicros: every input token at the dearer input-side rate, times 1.1 unless told otherwise', () => {
  assert.equal(worstCaseMicros({ input: 5000, output: 1200 }, OPUS, { geoUs: false }), 5000 * 5 + 1200 * 20);
  assert.equal(worstCaseMicros({ input: 5000, output: 1200 }, OPUS), 53900, 'the float 53900.00000000001 is not a micro more');
  assert.equal(worstCaseMicros({ input: 10500, output: 200 }, HAIKU), 1554);
  // Above 100000 input tokens, the long card.
  assert.equal(worstCaseMicros({ input: 100001, output: 0 }, HAIKU, { geoUs: false }), 62501);
  // Two Opus turns and one Haiku decision at 5000/1200 pass $0.10 once the 1.1 is in; at 4500/1000 they do not.
  const plan = (input, output) => 2 * worstCaseMicros({ input, output }, OPUS) + worstCaseMicros({ input: 10500, output: 200 }, HAIKU);
  assert.ok(plan(5000, 1200) > 100000);
  assert.ok(plan(4500, 1000) <= 100000);
  assert.throws(() => worstCaseMicros({ input: 1, output: 1 }, null), /price is not locked/);
});

test('computeMicros: a required count that is missing or not a number settles nothing, never below the bill', () => {
  const full = { input: 4000, output: 3000, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, geo: 'global', speed: 'standard' };
  // Positive control: every count present prices the output too.
  assert.deepEqual(computeMicros(full, OPUS), { micros: 4000 * 4 + 3000 * 20, source: 'computed', flags: [] });
  for (const field of ['input', 'output', 'cacheRead', 'cacheWrite']) {
    const { [field]: dropped, ...missing } = full;
    assert.equal(typeof dropped, 'number');
    assert.equal(computeMicros(missing, OPUS), null, `${field} missing`);
    for (const bad of ['3000', null, -1, Number.NaN, Infinity, {}]) assert.equal(computeMicros({ ...full, [field]: bad }, OPUS), null, `${field}: ${String(bad)}`);
  }
  // The split is optional, but present and unreadable is not read as no split or as 0.
  for (const bad of ['10', -1, Number.NaN, {}]) assert.equal(computeMicros({ ...full, cacheWrite1h: bad }, OPUS), null, String(bad));
  assert.notEqual(computeMicros({ ...full, cacheWrite1h: null }, OPUS), null);
  // Zero is a count: a call billed only for output has 0 input.
  assert.equal(computeMicros({ ...full, input: 0 }, OPUS).micros, 60000);
  assert.equal(settleMicros({ ...full, output: undefined }, OPUS, { kind: 'anthropic' }), null);
});

test('worstCaseMicros: a count it cannot read throws instead of counting as 0', () => {
  assert.equal(worstCaseMicros({ input: 0, output: 10 }, OPUS, { geoUs: false }), 200);
  for (const bad of [undefined, '10', -1, Number.NaN]) {
    assert.throws(() => worstCaseMicros({ input: bad, output: 10 }, OPUS), TypeError, String(bad));
    assert.throws(() => worstCaseMicros({ input: 10, output: bad }, OPUS), TypeError, String(bad));
  }
});

// OpenRouter usage as its adapter maps it: no split by lifetime, no geo, no speed. 1000 input at $4/M, 100 output at
// $20/M, 2000 five-minute writes at $5/M: 4000 + 2000 + 10000.
const OR_USAGE = Object.freeze({ input: 1000, output: 100, cacheRead: 0, cacheWrite: 2000, costUsd: null, model: 'anthropic/claude-opus-5.5' });
const OR_COMPUTED = 16000;
const own = (usage, price = OR_PRICE) => settleMicros(usage, price, { kind: 'openrouter', runtime: 'own' });

test('settleMicros, own runtime on OpenRouter: a reported cost settles, above or below the tokens at the lock', () => {
  assert.equal(computeMicros(OR_USAGE, OR_PRICE).micros, OR_COMPUTED);
  // Reported above computed: the reported figure.
  assert.deepEqual(own({ ...OR_USAGE, costUsd: 0.017 }), { micros: 17000, source: 'model.usage', flags: [] });
  // Reported below computed: still the reported figure, which is what the Key is charged. The tokens are dearer here,
  // so the equality is not vacuous.
  assert.ok(computeMicros({ ...OR_USAGE, costUsd: 0.012 }, OR_PRICE).micros > 12000);
  assert.deepEqual(own({ ...OR_USAGE, costUsd: 0.012 }), { micros: 12000, source: 'model.usage', flags: [] });
  assert.deepEqual(own({ ...OR_USAGE, costUsd: 0.001 }), { micros: 1000, source: 'model.usage', flags: [] });
  // A tie is the reported figure.
  assert.deepEqual(own({ ...OR_USAGE, costUsd: 0.016 }), { micros: OR_COMPUTED, source: 'model.usage', flags: [] });
  // Reported rounds up as usageMicros rounds it.
  assert.equal(own({ ...OR_USAGE, costUsd: 0.0160000001 }).micros, 16001);
});

test('settleMicros, own runtime on OpenRouter: one figure alone settles at it, none settles nothing', () => {
  // No cost reported (null, 0, negative, not a number): the tokens.
  for (const costUsd of [null, undefined, 0, -1, 'x']) {
    assert.deepEqual(own({ ...OR_USAGE, costUsd }), { micros: OR_COMPUTED, source: 'computed', flags: [] }, String(costUsd));
  }
  // Tokens that cannot be priced (no counts, or no price): the reported cost.
  assert.deepEqual(own({ costUsd: 0.0123 }), { micros: 12300, source: 'model.usage', flags: [] });
  assert.deepEqual(own({ ...OR_USAGE, costUsd: 0.0123 }, null), { micros: 12300, source: 'model.usage', flags: [] });
  // Neither: null, never zero.
  for (const u of [null, undefined, {}, { costUsd: 0 }, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: null }]) assert.equal(own(u), null, JSON.stringify(u));
  assert.equal(own({ ...OR_USAGE, costUsd: null }, null), null);
  // Positive control: the same usage with a price or a cost settles.
  assert.notEqual(own({ ...OR_USAGE, costUsd: null }), null);
  assert.notEqual(own({ costUsd: 0.000001 }), null);
});

test('settleMicros, own runtime on OpenRouter: reported above 1.1x computed raises cost_above_computed, and no flag', () => {
  assert.equal(COST_ABOVE_COMPUTED_ALERT, 'cost_above_computed');
  assert.equal(REPORTED_ABOVE_COMPUTED_MARGIN, 1.1);
  // Exactly 1.1x is not above it.
  const at = own({ ...OR_USAGE, costUsd: 0.0176 });
  assert.deepEqual(at, { micros: 17600, source: 'model.usage', flags: [] });
  assert.equal(at.alerts, undefined);
  // One micro above is.
  assert.deepEqual(own({ ...OR_USAGE, costUsd: 0.017601 }), { micros: 17601, source: 'model.usage', flags: [], alerts: ['cost_above_computed'] });
  assert.deepEqual(own({ ...OR_USAGE, costUsd: 0.05 }).alerts, ['cost_above_computed']);
  // Computed above reported raises nothing: the route was cheaper than the lock, and the bill settles.
  assert.equal(own({ ...OR_USAGE, costUsd: 0.001 }).alerts, undefined);
  // A reported cost with no computed figure to compare against raises nothing.
  assert.equal(own({ costUsd: 0.5 }).alerts, undefined);
  // Flags are what pause paid work; an OpenRouter settlement never carries one, alert or not.
  for (const costUsd of [null, 0.001, 0.016, 0.0176, 0.017601, 0.05]) assert.deepEqual(own({ ...OR_USAGE, costUsd }).flags, [], String(costUsd));
});

test('settleMicros on OpenRouter with no runtime named (the decision call) is exactly usageMicros (control: own differs)', () => {
  const usages = [
    { ...OR_USAGE, costUsd: 0.012 }, { ...OR_USAGE, costUsd: 0.05 }, { ...OR_USAGE, costUsd: null }, { costUsd: 0.0123 }, null, {},
    { input: 1000, output: 500, cacheRead: 2000, cacheWrite: 4000, cacheWrite1h: 3000, geo: 'us', speed: 'fast', costUsd: 0.001 },
    // Counts missing and no cost: usageMicros reads them as 0, computeMicros prices nothing.
    { input: 1000, output: 100 },
  ];
  let differs = 0;
  for (const u of usages) {
    const today = usageMicros(u, OR_PRICE);
    const want = today ? { ...today, flags: [] } : null;
    assert.deepEqual(settleMicros(u, OR_PRICE, { kind: 'openrouter' }), want, JSON.stringify(u));
    if (JSON.stringify(own(u)) !== JSON.stringify(want)) differs += 1;
  }
  // The same inputs give a different figure on the own runtime, so the equality above is not vacuous.
  assert.ok(differs >= 2);
  // Anthropic is priced the same way with or without the runtime named.
  const an = std({ input: 1000, output: 100, geo: 'us' });
  assert.deepEqual(settleMicros(an, OPUS, { kind: 'anthropic', runtime: 'own' }), settleMicros(an, OPUS, { kind: 'anthropic' }));
  assert.equal(settleMicros({ ...OR_USAGE, costUsd: 0.05 }, OR_PRICE, { kind: 'openai', runtime: 'own' }), null);
});

// The ledger explains the Key's figure with the settled rows. A reply settled above its bill leaves a surplus that
// covers later charges: a lost row the Key did charge is cleared at 0, and no residual is written.
const dir = mkdtempSync(join(tmpdir(), 'clo-provider-cost-'));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const LEDGER_BUDGET = { dailyUsd: 2.5, interjectUsd: 0.75, searchUsd: 2.1, namedUsd: 2.25, addressedUsd: 2.5, residualMinUsd: 0.25, residualPct: 0.15, providerFailStreakPause: 3 };
let dbs = 0;

// 50 replies each billed $0.03, settled at `figure`; then a turn whose usage was lost while the Key charged $0.04 for it.
async function lostRowAfterReplies(figure) {
  const MIN = 60000;
  const clock = { t: Date.UTC(2026, 10, 3, 4, 0, 0) };
  const n = ++dbs;
  const store = openStore(join(dir, `c${n}.db`), { runGen: `g${n}`, now: () => clock.t });
  const eff = {
    runtime: 'own', mode: 'live', budget: { ...LEDGER_BUDGET }, openrouter: { baseUrl: 'http://mock/api/v1' },
    apiProvider: { name: 'or-main', kind: 'openrouter', baseUrl: 'http://mock/api/v1' },
  };
  const key = { usage: 10, limit: 3.25, limit_remaining: 3.25, limit_reset: 'daily', usage_daily: 0 };
  const fetch = async () => ({ ok: true, status: 200, json: async () => ({ data: { ...key } }) });
  const ledger = createLedger({ store, getEffective: () => eff, fetch, getKey: () => FAKE_OPENROUTER_KEY, log: createLog(join(dir, `c${n}.jsonl`)), now: () => clock.t, runtime: 'own' });
  try {
    await ledger.reconcile(clock.t);
    for (let i = 0; i < 50; i += 1) {
      const { id } = ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 360000, eventKey: `R${i}` });
      ledger.settle(id, { actualMicros: figure.micros, source: figure.source, model: 'm' });
      key.usage = Number((key.usage + 0.03).toFixed(6));
    }
    clock.t += MIN;
    await ledger.reconcile(clock.t);
    const { id: lost } = ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 360000, eventKey: 'LOST' });
    ledger.markUnsettled(lost);
    key.usage = Number((key.usage + 0.04).toFixed(6));
    for (let i = 0; i < 20; i += 1) {
      clock.t += MIN;
      await ledger.reconcile(clock.t);
    }
    const r = store.q('SELECT status, actual_micros, source FROM reservations WHERE id=?').get(lost);
    return { status: r.status, micros: r.actual_micros, source: r.source };
  } finally {
    store.close();
  }
}

test('own-runtime OpenRouter settlement keeps the ledger reconcilable: a lost billed row settles at the Key delta', async () => {
  // Reported $0.03 against tokens at the lock of $0.04 (1000 input at $4/M, 1800 output at $20/M).
  const usage = { input: 1000, output: 1800, cacheRead: 0, cacheWrite: 0, costUsd: 0.03 };
  const price = { inputPerM: 4, outputPerM: 20 };
  const figure = settleMicros(usage, price, { kind: 'openrouter', runtime: 'own' });
  assert.deepEqual(figure, { micros: 30000, source: 'model.usage', flags: [] });
  assert.deepEqual(await lostRowAfterReplies(figure), { status: 'settled', micros: 40000, source: 'key_delta' });
  // Control: the same replies settled at the larger, computed figure hide the lost charge, so the case has teeth.
  const computed = computeMicros(usage, price);
  assert.equal(computed.micros, 40000);
  assert.deepEqual(await lostRowAfterReplies(computed), { status: 'settled', micros: 0, source: 'key_delta_none' });
});

// ---- Search (docs/search-contract.md section 7) ----
const SONAR = { inputPerM: 3, outputPerM: 15, requestUsd: 0.005 };

test('searchMicros: the reported cost first; without one, tokens at the lock plus the per-call fee; neither is never 0', () => {
  assert.deepEqual(searchMicros({ input: 20, output: 40, costUsd: 0.0056 }, SONAR), { micros: 5600, source: 'model.usage' });
  // 20 x 3 + 40 x 15 + 5000 = 5660.
  assert.deepEqual(searchMicros({ input: 20, output: 40, cacheRead: 0, cacheWrite: 0, costUsd: null }, SONAR), { micros: 5660, source: 'computed' });
  assert.deepEqual(searchMicros({ input: 20, output: 40, costUsd: 0 }, SONAR), { micros: 5660, source: 'computed' }, 'a reported 0 is not free');
  assert.deepEqual(searchMicros({ input: 10, output: 0, cacheRead: 10, costUsd: null }, SONAR), { micros: 5060, source: 'computed' }, 'cached tokens at the input rate');
  assert.equal(searchMicros({ input: 20, output: 40 }, null), null, 'no lock, no figure');
  assert.equal(searchMicros({ input: 20, output: 40 }, { inputPerM: 3, outputPerM: 15 }), null, 'a lock without its fee prices nothing');
  assert.equal(searchMicros({ input: 'x', output: 40 }, SONAR), null, 'an unreadable count is never read as 0');
  assert.equal(searchMicros({ output: 40 }, SONAR), null);
  assert.equal(searchMicros({ input: 0, output: 0 }, SONAR), null, 'no tokens and no cost: unknown, not just the fee');
  assert.equal(searchMicros(null, SONAR), null);
});

test('searchWorstMicros: the held prompt, the output cap and the fee; it throws rather than read a gap as 0', () => {
  assert.equal(searchWorstMicros({ inputTokens: 4000, maxTokens: 600 }, SONAR), 26000);
  assert.equal(searchWorstMicros({ inputTokens: 4000, maxTokens: 600 }, { ...SONAR, requestUsd: 0 }), 21000);
  assert.throws(() => searchWorstMicros({ inputTokens: 4000, maxTokens: 600 }, null), /not locked/);
  assert.throws(() => searchWorstMicros({ inputTokens: 4000, maxTokens: 600 }, { inputPerM: 3, outputPerM: 15 }), /not locked/);
  assert.throws(() => searchWorstMicros({ inputTokens: undefined, maxTokens: 600 }, SONAR), TypeError);
  // The bound is above any computed settlement within it, so only a reported figure can pass the hold.
  assert.ok(searchMicros({ input: 4000, output: 600, costUsd: null }, SONAR).micros <= searchWorstMicros({ inputTokens: 4000, maxTokens: 600 }, SONAR));
});

// ---- The Search API: one locked price per request (docs/search-contract.md, "Second provider") ----
const PER_REQUEST = { requestUsd: 0.005 };

test('searchRequestMicros: a handled 200 settles at the locked price, results or none or unreadable; everything else is unknown, never 0', () => {
  const at = { micros: 5000, source: 'computed' };
  assert.deepEqual(searchRequestMicros({ status: 200, kind: 'ok', reason: null }, PER_REQUEST), at);
  assert.deepEqual(searchRequestMicros({ status: 200, kind: 'no_source', reason: 'no_source' }, PER_REQUEST), at, 'an empty result list is billed');
  assert.deepEqual(searchRequestMicros({ status: 200, kind: 'error', reason: 'bad_body' }, PER_REQUEST), at, 'handled, though this code cannot read it');
  for (const r of [
    { status: 200, kind: 'error', reason: 'provider_error' },
    { status: 400, kind: 'error', reason: 'http' },
    { status: 401, kind: 'error', reason: 'http' },
    { status: 402, kind: 'error', reason: 'http' },
    { status: 429, kind: 'error', reason: 'http' },
    { status: 500, kind: 'error', reason: 'http' },
    { status: 201, kind: 'ok', reason: null },
    { status: null, kind: 'error', reason: 'timeout' },
    { status: null, kind: 'error', reason: 'aborted' },
    { status: null, kind: 'error', reason: 'network' },
    null, undefined, 'ok',
  ]) assert.equal(searchRequestMicros(r, PER_REQUEST), null, JSON.stringify(r));
  // No lock, no figure: never a 0.
  for (const price of [null, {}, { requestUsd: 0 }, { requestUsd: -1 }, { requestUsd: '0.005' }, { inputPerM: 3, outputPerM: 15 }]) {
    assert.equal(searchRequestMicros({ status: 200, kind: 'ok' }, price), null, JSON.stringify(price));
  }
  assert.deepEqual(searchRequestMicros({ status: 200, kind: 'ok' }, { requestUsd: 0.0000001 }), { micros: 1, source: 'computed' }, 'rounded up, never down to 0');
});

test('searchHoldMicros: the locked request price on the Search API, the token worst case on Sonar; an unlocked price throws', () => {
  assert.equal(searchHoldMicros({ provider: 'perplexity-search', price: PER_REQUEST }, { inputTokens: 4000 }), 5000);
  assert.equal(searchHoldMicros({ provider: 'perplexity-search', price: PER_REQUEST }), 5000, 'tokens play no part');
  // The hold is exactly what a handled request settles at.
  assert.equal(searchRequestMicros({ status: 200, kind: 'ok' }, PER_REQUEST).micros, searchHoldMicros({ provider: 'perplexity-search', price: PER_REQUEST }));
  for (const price of [null, undefined, {}, { requestUsd: 0 }, { inputPerM: 3, outputPerM: 15 }]) {
    assert.throws(() => searchHoldMicros({ provider: 'perplexity-search', price }), /not locked/, JSON.stringify(price));
  }
  // Control: the Sonar block is held as before, and a block with no provider reads as Sonar did.
  assert.equal(searchHoldMicros({ provider: 'openrouter-sonar', maxTokens: 600, price: SONAR }, { inputTokens: 4000 }), 26000);
  assert.equal(searchHoldMicros({ maxTokens: 600, price: SONAR }, { inputTokens: 4000 }), 26000);
  assert.throws(() => searchHoldMicros({ provider: 'openrouter-sonar', maxTokens: 600, price: PER_REQUEST }, { inputTokens: 4000 }), /not locked/, 'a per-request price is no Sonar lock');
  assert.throws(() => searchHoldMicros(null, { inputTokens: 4000 }));
});
