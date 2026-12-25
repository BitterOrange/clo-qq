import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { budgetLinesOf, budgetMonthOf } from '../../src/clo-plugin/lib/core/budgetLines.js';
import { createLedger, usdToMicros } from '../../src/clo-plugin/lib/core/ledger.js';
import { openStore } from '../../src/clo-plugin/lib/core/store.js';
import { validateBusinessConfig } from '../../src/clo-plugin/lib/core/config.js';

const dir = mkdtempSync(join(tmpdir(), 'clo-month-'));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
let n = 0;

const FIXED = { dailyUsd: 3, interjectUsd: 0.75, searchUsd: 2.5, namedUsd: 2.75, addressedUsd: 3 };

test('the budget month: the reset day, a day the month lacks, days left with today counted', () => {
  assert.deepEqual(budgetMonthOf('2026-12-21', 1), { start: '2026-12-01', next: '2027-01-01', daysLeft: 11 });
  assert.deepEqual(budgetMonthOf('2026-12-01', 1), { start: '2026-12-01', next: '2027-01-01', daysLeft: 31 });
  assert.deepEqual(budgetMonthOf('2026-12-31', 1), { start: '2026-12-01', next: '2027-01-01', daysLeft: 1 });
  assert.deepEqual(budgetMonthOf('2026-12-14', 15), { start: '2026-11-15', next: '2026-12-15', daysLeft: 1 });
  assert.deepEqual(budgetMonthOf('2026-12-15', 15), { start: '2026-12-15', next: '2027-01-15', daysLeft: 31 });
  assert.deepEqual(budgetMonthOf('2027-01-10', 15), { start: '2026-12-15', next: '2027-01-15', daysLeft: 5 });
  // 31 in a month of 28: its last day.
  assert.deepEqual(budgetMonthOf('2027-02-27', 31), { start: '2027-01-31', next: '2027-02-28', daysLeft: 1 });
  assert.deepEqual(budgetMonthOf('2027-02-28', 31), { start: '2027-02-28', next: '2027-03-31', daysLeft: 31 });
});

test('without monthlyUsd the lines are the configured ones; with it, what is left over the days left, split as configured', () => {
  const fixed = budgetLinesOf(FIXED, { day: '2026-12-21' });
  assert.deepEqual(fixed, { interject: 750000, search: 2500000, named: 2750000, addressed: 3000000, daily: 3000000 });
  const month = budgetLinesOf({ ...FIXED, monthlyUsd: 90, monthResetDay: 1 }, { day: '2026-12-21', monthSpentBeforeMicros: usdToMicros(57) });
  // (90 - 57) / 11 = 3 a day, split 0.25 / 0.8333 / 0.9167 / 1.
  assert.equal(month.daily, 3000000);
  assert.equal(month.addressed, 3000000);
  assert.equal(month.interject, 750000);
  assert.equal(month.search, 2500000);
  assert.equal(month.named, 2750000);
  assert.equal(month.daysLeft, 11);
  // Spent more before today: less today. Spent less: more.
  assert.equal(budgetLinesOf({ ...FIXED, monthlyUsd: 90 }, { day: '2026-12-21', monthSpentBeforeMicros: usdToMicros(68) }).daily, 2000000);
  assert.equal(budgetLinesOf({ ...FIXED, monthlyUsd: 90 }, { day: '2026-12-21', monthSpentBeforeMicros: usdToMicros(46) }).daily, 4000000);
  // Over the month: nothing.
  assert.equal(budgetLinesOf({ ...FIXED, monthlyUsd: 90 }, { day: '2026-12-21', monthSpentBeforeMicros: usdToMicros(95) }).daily, 0);
});

const PRIMARY = { id: 'claude-fable-5-2', effort: 'medium', maxTokens: 3000, contextTokens: 24000, price: { inputPerM: 8, outputPerM: 40, cacheReadPerM: 0.2, cacheWritePerM: 10 } };

function setup(budget, t0) {
  const clock = { t: t0 };
  const store = openStore(join(dir, `m${++n}.db`), { runGen: 'g', now: () => clock.t });
  const eff = { mode: 'live', budget: { ...budget, residualMinUsd: 0.25, residualPct: 0.15, providerFailStreakPause: 3 }, models: { primary: PRIMARY, decision: PRIMARY }, openrouter: { baseUrl: 'http://mock' } };
  const ledger = createLedger({ store, getEffective: () => eff, fetch: async () => { throw new Error('no network'); }, getKey: () => 'FAKE', now: () => clock.t });
  return { store, ledger, clock, eff };
}

// 2026-12-21 12:00 Shanghai.
const DEC21 = Date.UTC(2026, 11, 21, 4, 0, 0);
const DAY = 24 * 3600000;

test('a turn is let through while the day spent before it is below the line, whatever its hold (the last one may cross)', () => {
  const { store, ledger } = setup(FIXED, DEC21);
  const a = ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: usdToMicros(2.6), eventKey: 'A' });
  assert.equal(a.ok, true);
  // What A holds counts once A has ended and its cost is known, or stays unknown (owner's decision, 2026-12-25).
  ledger.markUnsettled(a.id);
  // 2.6 spent of 3: a hold of 0.4 no longer has to fit, and this one takes the day past its line.
  const b = ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: usdToMicros(0.4), eventKey: 'B' });
  assert.equal(b.ok, true, 'below the line: let through');
  assert.equal(ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: usdToMicros(0.01), eventKey: 'C0' }).ok, true, 'B is still running: its hold stops nobody');
  ledger.markUnsettled(b.id);
  const c = ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: usdToMicros(0.01), eventKey: 'C' });
  assert.deepEqual(c, { ok: false, reason: 'total' }, 'at the line: refused');
  // A turn's own earlier holds do not stop it: what B already holds is not counted against B's next claim.
  store.q("DELETE FROM reservations WHERE event_key<>'A'").run();
  const b1 = ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: usdToMicros(0.39), eventKey: 'B' });
  assert.equal(b1.ok, true);
  const b2 = ledger.reserve({ tier: 'addressed', category: 'search', heldMicros: usdToMicros(0.2), eventKey: 'B' });
  assert.equal(b2.ok, true, '2.6 before B, below 3: B\'s second hold is let through too');
  for (const x of [b1, b2]) ledger.markUnsettled(x.id);
  assert.deepEqual(ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 1, eventKey: 'D' }), { ok: false, reason: 'total' }, 'control: another event counts what B left behind');
  store.close();
});

test('the named line: 2.6 before the turn is below 2.75, so a named turn is let through; at 2.75 it is not', () => {
  const { store, ledger } = setup(FIXED, DEC21);
  for (const [tier, usd, eventKey] of [['addressed', 2.6, 'A'], ['named', 0.4, 'N']]) {
    const r = ledger.reserve({ tier, category: 'reply', heldMicros: usdToMicros(usd), eventKey });
    assert.equal(r.ok, true);
    assert.equal(ledger.settle(r.id, { actualMicros: usdToMicros(usd), source: 'test' }).status, 'settled');
  }
  assert.deepEqual(ledger.reserve({ tier: 'named', category: 'reply', heldMicros: usdToMicros(0.01), eventKey: 'M' }), { ok: false, reason: 'total' });
  store.close();
});

test('with monthlyUsd, today follows what the month left: a dear yesterday leaves less today', () => {
  const { store, ledger, clock } = setup({ ...FIXED, monthlyUsd: 90, monthResetDay: 1 }, DEC21 - DAY);
  // 57 spent before Dec 20.
  const old = ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 1, eventKey: 'X' });
  assert.equal(old.ok, true);
  ledger.release(old.id);
  store.q("INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, status, actual_micros, run_gen, created_at) VALUES ('p1','2026-12-05','2026-12-05','addressed','reply',1,'settled',?, 'g', 0)").run(usdToMicros(57));
  const lines20 = ledger.lines();
  assert.equal(lines20.daysLeft, 12);
  assert.equal(lines20.daily, Math.floor(usdToMicros(33) / 12));
  // Dec 20 spends 5.75 (crossing its line of 2.75 by one turn).
  store.q("INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, status, actual_micros, run_gen, created_at) VALUES ('p2','2026-12-20','2026-12-20','addressed','reply',1,'settled',?, 'g', 0)").run(usdToMicros(5.75));
  assert.equal(ledger.lines().daily, lines20.daily, 'today\'s own spend does not move today\'s line');
  clock.t = DEC21;
  const lines21 = ledger.lines();
  assert.equal(lines21.daysLeft, 11);
  assert.equal(lines21.monthSpentBefore, usdToMicros(62.75));
  assert.equal(lines21.daily, Math.floor(usdToMicros(27.25) / 11));
  assert.ok(lines21.daily < lines20.daily, 'the day after a dear day has less');
  // A row from before the month does not count.
  store.q("INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, status, actual_micros, run_gen, created_at) VALUES ('p0','2026-11-30','2026-11-30','addressed','reply',1,'settled',?, 'g', 0)").run(usdToMicros(40));
  assert.equal(ledger.lines().monthSpentBefore, usdToMicros(62.75));
  store.close();
});

test('config: monthlyUsd positive, monthResetDay 1 to 31, reservations already kept above 30 days', () => {
  const example = JSON.parse(readFileSync(new URL('../../config.example.json', import.meta.url), 'utf8'));
  const errs = (budget, retention = {}) => validateBusinessConfig({ ...example, budget: { ...FIXED, ...budget }, retention: { ...example.retention, ...retention } }, { env: {} }).errors.map((e) => e.path);
  assert.deepEqual(validateBusinessConfig(example, { env: {} }).errors, [], 'the example itself, with monthlyUsd 90 and monthResetDay 1, is valid');
  assert.ok(!errs({ monthlyUsd: 90, monthResetDay: 1 }, { reservationDays: 90 }).some((p) => p.startsWith('budget.month')), 'positive control');
  assert.ok(errs({ monthlyUsd: 0 }).includes('budget.monthlyUsd'));
  assert.ok(errs({ monthlyUsd: 90, monthResetDay: 0 }).includes('budget.monthResetDay'));
  assert.ok(errs({ monthlyUsd: 90, monthResetDay: 32 }).includes('budget.monthResetDay'));
});
