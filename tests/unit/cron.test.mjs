// The five-field cron of prices.fetchCron (src/clo-plugin/lib/core/cron.js), read in Asia/Shanghai. Pure.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cronMatches, cronNextAfter, defaultFetchCron, parseCron, resolveFetchCron } from '../../src/clo-plugin/lib/core/cron.js';

// A Shanghai wall-clock time as epoch milliseconds (UTC+8, no daylight saving).
const sh = (y, mo, d, h, mi) => Date.UTC(y, mo - 1, d, h - 8, mi);
const cron = (expr) => {
  const p = parseCron(expr);
  assert.equal(p.ok, true, `${expr}: ${p.error}`);
  return p.cron;
};

test('parse: numbers, ranges, lists, steps; day of week 7 is Sunday', () => {
  const c = cron('5 */6 1-10/3,20 * 1-5');
  assert.deepEqual([...c.minute], [5]);
  assert.deepEqual([...c.hour].sort((a, b) => a - b), [0, 6, 12, 18]);
  assert.deepEqual([...c.dayOfMonth].sort((a, b) => a - b), [1, 4, 7, 10, 20]);
  assert.equal(c.month.size, 12);
  assert.deepEqual([...c.dayOfWeek].sort(), [1, 2, 3, 4, 5]);
  assert.deepEqual([...cron('0 4 * * 7').dayOfWeek], [0]);
  assert.deepEqual([...cron('0 4 * * 0').dayOfWeek], [0]);
  assert.deepEqual([...cron('0 3/10 * * *').hour], [3, 13, 23]);
});

test('parse: refusals (control: a valid expression parses)', () => {
  assert.equal(parseCron('17 4 * * *').ok, true, 'control');
  for (const bad of ['', '* * * *', '0 4 * * * *', '*/5 * * * *', '0,30 4 * * *', '0-5 4 * * *', '* 4 * * *',
    '60 4 * * *', '0 24 * * *', '0 4 0 * *', '0 4 32 * *', '0 4 * 13 *', '0 4 * * 8', '0 4 * JAN *', '0 4 * * MON',
    '0 5-3 * * *', '0 */0 * * *', null, 42]) {
    assert.equal(parseCron(bad).ok, false, String(bad));
  }
  assert.match(parseCron('*/5 * * * *').error, /one number/);
});

test('parse: an expression no day ever matches is refused; 29 February and rare weekday pairings are not', () => {
  for (const never of ['0 4 31 2 *', '0 4 30 2 *', '0 4 31 4,6,9,11 *']) assert.match(parseCron(never).error ?? '', /no day ever matches/, never);
  // '0 4 31 2 1': both day fields restricted, so any Monday in February; '*/31' is the 1st.
  for (const rare of ['0 4 29 2 *', '0 4 31 2 1', '0 4 */31 2 *', '0 4 31 * *']) assert.equal(parseCron(rare).ok, true, rare);
  assert.equal(parseCron('0 4 30 2 1').ok, true, 'either rule: any Monday in February');
});

test('match: in Shanghai time, across the UTC day boundary', () => {
  const c = cron('0 4 * * *');
  assert.equal(cronMatches(c, sh(2026, 12, 15, 4, 0)), true);
  assert.equal(cronMatches(c, sh(2026, 12, 15, 4, 0) + 59999), true, 'any moment of the minute');
  assert.equal(cronMatches(c, sh(2026, 12, 15, 4, 1)), false);
  assert.equal(cronMatches(c, Date.UTC(2026, 11, 15, 4, 0)), false, 'not 04:00 UTC');
  // 04:00 on the 15th in Shanghai is 20:00 on the 14th UTC.
  const d = cron('0 4 15 * *');
  assert.equal(cronMatches(d, Date.UTC(2026, 11, 14, 20, 0)), true);
  assert.equal(cronMatches(d, Date.UTC(2026, 11, 15, 20, 0)), false);
});

test('match: day of month and day of week both restricted is either; one restricted is that one', () => {
  // 2026-12-15 is a Tuesday (2); the 13th is a Sunday.
  const either = cron('0 4 13 * 2');
  assert.equal(cronMatches(either, sh(2026, 12, 13, 4, 0)), true, 'the 13th');
  assert.equal(cronMatches(either, sh(2026, 12, 15, 4, 0)), true, 'a Tuesday');
  assert.equal(cronMatches(either, sh(2026, 12, 14, 4, 0)), false, 'control: neither');
  const dowOnly = cron('0 4 * * 2');
  assert.equal(cronMatches(dowOnly, sh(2026, 12, 15, 4, 0)), true);
  assert.equal(cronMatches(dowOnly, sh(2026, 12, 13, 4, 0)), false);
  const stepped = cron('0 4 */2 * 2');
  // Starts with *: counts as unrestricted, so both must match.
  assert.equal(cronMatches(stepped, sh(2026, 12, 15, 4, 0)), true, '15 is odd and a Tuesday');
  assert.equal(cronMatches(stepped, sh(2026, 12, 13, 4, 0)), false, '13 is odd but a Sunday');
});

test('nextAfter: the next matching minute, strictly after; none within a year is null', () => {
  const c = cron('30 4 * * *');
  assert.equal(cronNextAfter(c, sh(2026, 12, 15, 4, 0)), sh(2026, 12, 15, 4, 30));
  assert.equal(cronNextAfter(c, sh(2026, 12, 15, 4, 30)), sh(2026, 12, 16, 4, 30), 'strictly after');
  assert.equal(cronNextAfter(cron('0 4 29 2 *'), sh(2026, 12, 15, 0, 0)), null, 'the next 29 February is more than 366 days away');
  assert.equal(cronNextAfter(cron('0 4 29 2 *'), sh(2027, 3, 1, 0, 0)), sh(2028, 2, 29, 4, 0), 'control: within the year it is found');
  assert.equal(cronNextAfter(cron('0 */6 * * *'), sh(2026, 12, 15, 23, 0)), sh(2026, 12, 16, 0, 0));
});

test('default: daily at 04:MM, MM fixed by the install seed; "" is off; anything else is itself', () => {
  assert.equal(defaultFetchCron('00000000'), '0 4 * * *');
  assert.equal(defaultFetchCron('0000003c'), '0 4 * * *');
  assert.equal(defaultFetchCron('0000003b'), '59 4 * * *');
  assert.equal(defaultFetchCron('ffffffff'), `${0xffffffff % 60} 4 * * *`);
  assert.equal(parseCron(defaultFetchCron('abcdef12')).ok, true);
  assert.equal(resolveFetchCron(undefined, '0000000a'), '10 4 * * *');
  assert.equal(resolveFetchCron('default', '0000000a'), '10 4 * * *');
  assert.equal(resolveFetchCron('', '0000000a'), null);
  assert.equal(resolveFetchCron('15 3 * * 1', '0000000a'), '15 3 * * 1');
});
