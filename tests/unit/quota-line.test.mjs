// The quota lines (user's decision, 2026-12-22): when the usage is used up, an addressed message is told so, and only
// then. Everything else that stops a paid turn keeps the failure line. The real gate, ledger and exit, over a mock QQ.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ApiError } from '@tencent-connect/qqbot-nodejs';
import '../harness/net-guard.mjs';
import { commandAck, usageOutText } from '../../src/clo-plugin/lib/core/commands.js';
import { hardCapPauseKey, limitPauseOf } from '../../src/clo-plugin/lib/core/providers/registry.js';
import { anthropicEffective, decisionOf, makeEffective, makeHarness, MEMBER2, ROOT, seamStack } from '../fixtures/inbound.mjs';

const LINES = JSON.parse(readFileSync(join(ROOT, 'persona', 'policy-lines.zh.json'), 'utf8'));
const TODAY = '2026-11-03';
let n = 0;
const spend = (h, micros, day = TODAY, tier = 'addressed') => {
  n += 1;
  h.store.q(`INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, run_gen, created_at, settled_at)
    VALUES (?, ?, ?, ?, 'reply', ?, ?, 'settled', 'other', ?, ?)`).run(`spent-${n}`, day, day, tier, micros, micros, h.now?.() ?? 0, h.now?.() ?? 0);
};
const texts = (h) => h.posts().map((p) => p.body.content);

test('limitPauseOf: each kind takes only its own limits, a bare 402 is money, a bare 403 is nothing', () => {
  assert.equal(limitPauseOf('openrouter', 403, 'openrouter_key_limit'), 'openrouter_key_limit');
  assert.equal(limitPauseOf('openrouter', 402, null), 'openrouter_credits');
  assert.equal(limitPauseOf('openrouter', 403, null), null);
  assert.equal(limitPauseOf('openrouter', 429, 'openrouter_key_limit'), null);
  assert.equal(limitPauseOf('openrouter', 400, 'anthropic_credits'), null);
  assert.equal(limitPauseOf('anthropic', 400, 'anthropic_spend_limit'), 'anthropic_spend_limit');
  assert.equal(limitPauseOf('anthropic', 402, null), 'anthropic_credits');
  assert.equal(limitPauseOf('anthropic', 403, 'openrouter_key_limit'), null);
  assert.equal(limitPauseOf(undefined, 402, null), null);
});

test('every pause: the four limits say the usage is used up, every fault keeps the failure line', async () => {
  const expected = {
    openrouter_key_limit: 'quotaOut', openrouter_credits: 'quotaOut', anthropic_credits: 'quotaOut', anthropic_spend_limit: 'quotaOut',
    anthropic_permission: 'modelFailed', anthropic_price_unexpected: 'modelFailed', provider_fail: 'modelFailed', residual: 'modelFailed',
    key_read_failed: 'modelFailed', usage_missing: 'modelFailed', crash_unsettled: 'modelFailed', usage_unavailable: 'modelFailed',
  };
  for (const [reason, line] of Object.entries(expected)) {
    const h = await seamStack();
    // The day's own line is reached as well: a fault still speaks for itself, since midnight does not lift it.
    spend(h, 2500000);
    h.store.setControl('paid_paused', reason, 'test');
    const e = await h.sendAndFlush(h.at());
    assert.equal(h.state(e), 'skipped:paid_paused', reason);
    assert.deepEqual(texts(h), [LINES[line]], reason);
    await h.close();
  }
});

test('the hard-cap pause keeps the failure line even with the day used up', async () => {
  const h = await seamStack({ effective: anthropicEffective() });
  spend(h, 2500000);
  h.store.setControl(hardCapPauseKey('anthropic'), '1', 'test');
  await h.sendAndFlush(h.at());
  assert.deepEqual(texts(h), [LINES.modelFailed]);
  h.store.delControl(hardCapPauseKey('anthropic'));
  h.nextTurn();
  await h.sendAndFlush(h.at());
  assert.equal(texts(h).at(-1), LINES.quotaDay, 'control: without it, the day is what stops the turn');
  await h.close();
});

test('quotaOut reads the line as reserve does: one micro below it is not used up', async () => {
  const h = makeHarness();
  spend(h, 2499999);
  assert.equal(h.ledger.quotaOut({ eventKey: 'e' }), null);
  const r = h.ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 1000, eventKey: 'e' });
  assert.equal(r.ok, true);
  assert.equal(h.ledger.quotaOut({ eventKey: 'e' }), null, 'its own hold does not count');
  const other = h.ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 1000, eventKey: 'other' });
  assert.equal(other.ok, true, 'reserve lets the next turn through beside a running one (owner\'s decision, 2026-12-25)');
  assert.equal(h.ledger.quotaOut({ eventKey: 'other' }), null, 'a running turn\'s worst case is not usage used up');
  h.ledger.release(other.id);
  h.ledger.settle(r.id, { actualMicros: 1, source: 'usage', model: 'm' });
  assert.equal(h.ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 1000, eventKey: 'other' }).ok, false, 'what it really cost stops the next turn');
  assert.equal(h.ledger.quotaOut({ eventKey: 'other' }), 'day', 'what it really cost is');
  await h.close();
});

test('a budget of 0 is not usage used up', async () => {
  const h = makeHarness({ effective: makeEffective({ budget: { dailyUsd: 0, addressedUsd: 0, namedUsd: 0, searchUsd: 0, interjectUsd: 0 } }) });
  assert.equal(h.ledger.quotaOut(), null);
  await h.close();
});

test('the month: used up with days left promises no midnight; on its last day midnight is true', async () => {
  // The month runs from the 1st; today is 2026-11-03, or the last day with a reset day of 4.
  for (const [resetDay, want] of [[1, 'out'], [4, 'day']]) {
    const before = makeHarness({ effective: makeEffective({ budget: { monthlyUsd: 10, monthResetDay: resetDay } }) });
    spend(before, 10000000, '2026-11-02');
    assert.equal(before.ledger.lines().addressed, 0, 'today has no allowance at all');
    assert.equal(before.ledger.quotaOut(), want, `spent before today, reset day ${resetDay}`);
    await before.close();
    const today = makeHarness({ effective: makeEffective({ budget: { monthlyUsd: 10, monthResetDay: resetDay } }) });
    spend(today, 10000000);
    assert.equal(today.ledger.quotaOut(), want, `spent today, reset day ${resetDay}`);
    await today.close();
  }
  const day = makeHarness({ effective: makeEffective({ budget: { monthlyUsd: 28, monthResetDay: 1 } }) });
  spend(day, day.ledger.lines().addressed);
  assert.equal(day.ledger.quotaOut(), 'day', 'control: only today is used up');
  await day.close();
});

test('only the named line reached: she may still answer an @, so nothing says the usage is used up', async () => {
  const h = await seamStack({ decide: async () => {
    // Other spend reaches the named line while the decision runs, and not the line for an @.
    spend(h, 2300000);
    return decisionOf();
  } });
  const e = await h.sendAndFlush(h.event({ text: '可洛，这个怎么弄' }));
  assert.equal(h.state(e), 'skipped:budget');
  assert.deepEqual(texts(h), [LINES.modelFailed]);
  await h.close();
});

test('the turn that itself meets the provider limit says so; a plain provider error does not', async () => {
  for (const [info, line] of [
    [{ status: 403, limitSource: 'openrouter_key_limit' }, 'quotaOut'],
    [{ status: 402, limitSource: null }, 'quotaOut'],
    [{ status: 500, limitSource: null }, 'modelFailed'],
    [{ status: 403, limitSource: null }, 'modelFailed'],
  ]) {
    const h = await seamStack();
    h.script = async () => ({ started: true, hostError: true, aborted: false, usage: null, info });
    const e = await h.sendAndFlush(h.at());
    assert.equal(h.state(e), 'failed:host_error');
    assert.deepEqual(texts(h), [LINES[line]], JSON.stringify(info));
    await h.close();
  }
});

test('one quota line per person an hour and six per group, beside the failure line and not out of it', async () => {
  const h = await seamStack();
  spend(h, 2500000);
  const ask = async (senderId, text = '在吗') => {
    const e = await h.sendAndFlush(h.at({ senderId, text }));
    h.nextTurn();
    return e;
  };
  await ask('PERSON-1');
  await ask('PERSON-1');
  assert.deepEqual(texts(h), [LINES.quotaDay], 'the same person hears it once');
  assert.ok(h.logs.some((l) => l.event === 'fixed_line' && l.kind === 'quotaDay' && l.reason === 'quotaline_rate'), 'and the log says why not twice');
  for (let i = 2; i <= 8; i += 1) await ask(`PERSON-${i}`);
  assert.equal(texts(h).length, 6, 'six per group');
  // The failure line still has its own two.
  h.store.setControl('paid_paused', 'provider_fail', 'test');
  await ask('PERSON-9');
  await ask('PERSON-9');
  await ask('PERSON-9');
  assert.equal(texts(h).filter((t) => t === LINES.modelFailed).length, 2);
  h.store.delControl('paid_paused');
  h.advance(3600000);
  await ask('PERSON-1');
  assert.equal(texts(h).at(-1), LINES.quotaDay, 'the next hour has room');
  await h.close();
});

test('someone in danger hears it past their own hourly one', async () => {
  const crisis = JSON.parse(readFileSync(join(ROOT, 'policy', 'crisis-route.json'), 'utf8')).terms[0];
  const h = await seamStack();
  spend(h, 2500000);
  await h.sendAndFlush(h.at({ text: '在吗' }));
  h.nextTurn();
  await h.sendAndFlush(h.at({ text: '还在吗' }));
  h.nextTurn();
  assert.equal(texts(h).length, 1, 'control: the second is held back');
  await h.sendAndFlush(h.at({ text: crisis }));
  assert.deepEqual(texts(h), [LINES.quotaDay, LINES.quotaDay]);
  assert.ok(h.store.listAlerts().some((a) => a.kind === 'crisis_refused'), 'and the owner is alerted as before');
  await h.close();
});

test('/clo usage under a limit pause says it is used up, not that there is room; a fault does not', async () => {
  const h = makeHarness();
  h.store.setControl('paid_paused', 'openrouter_key_limit', 'test');
  await h.send(h.event({ text: '/clo usage', isRealAt: true }));
  assert.equal(h.exit.acks.at(-1).ackText, usageOutText());
  assert.doesNotMatch(usageOutText(), /\$|元|OpenRouter|Anthropic|余额/);
  assert.equal(commandAck('usageOut'), usageOutText(), 'among the texts an owner rule may not stop');
  h.store.setControl('paid_paused', 'provider_fail', 'test');
  await h.send(h.event({ text: '/clo usage', isRealAt: true, senderId: MEMBER2 }));
  assert.match(h.exit.acks.at(-1).ackText, /今日额度剩余/);
  await h.close();
});

test('a quota line QQ refused does not use up the person\'s one for the hour', async () => {
  const h = await seamStack();
  spend(h, 2500000);
  h.nextPostError = new ApiError('API Error [/x]: expired', 400, '/x', 40034128, 'detail');
  await h.sendAndFlush(h.at());
  h.nextTurn();
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'skipped:budget');
  assert.equal(texts(h).at(-1), LINES.quotaDay);
  assert.ok(!h.logs.some((l) => l.reason === 'quotaline_rate'));
  await h.close();
});

test('an owner rule from before the quota lines that holds a word of them: the failure line goes out instead', async () => {
  const localRulesFile = join(mkdtempSync(join(tmpdir(), 'clo-quota-')), 'rules.local.json');
  writeFileSync(localRulesFile, JSON.stringify({ version: 1, overrides: [], added: [{ id: 'local.words', reason: '测试', terms: ['北京'] }] }));
  const h = await seamStack({ localRulesFile });
  assert.equal(h.policy.check(LINES.quotaDay).hit, true, 'positive control: the rule is in force');
  spend(h, 2500000);
  await h.sendAndFlush(h.at());
  assert.deepEqual(texts(h), [LINES.modelFailed]);
  await h.close();
});

test('the Key\'s own figure over the line is used up whatever is running; under it, only the running holds are taken out', async () => {
  for (const [keyDay, want] of [[2550000, 'day'], [2450000, null]]) {
    const h = makeHarness();
    spend(h, 2400000);
    h.store.q(`INSERT INTO reservations(id, local_day, utc_day, tier, category, event_key, held_micros, status, run_gen, created_at)
      VALUES ('running', ?, ?, 'addressed', 'reply', 'another', 200000, 'held', 'other', ?)`).run(TODAY, TODAY, h.now());
    const snap = h.store.q('INSERT INTO key_snapshots(taken_at, usage_micros) VALUES (?, ?)');
    snap.run(h.now() - 1000, 0);
    snap.run(h.now(), keyDay);
    assert.equal(h.ledger.spent().providerMicros, keyDay, 'positive control');
    assert.equal(h.ledger.quotaOut({ eventKey: 'e' }), want, String(keyDay));
    // The holds come out of the local rows before the Key's figure is compared, so they never lower that figure.
    assert.equal(h.ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 1000, eventKey: 'e' }).ok, want === null, 'reserve reads the same figure');
    await h.close();
  }
});
