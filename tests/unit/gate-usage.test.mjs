// /clo usage (user's decision, 2026-12-21): anyone in a listed group may ask; it shows what is left of today's lines in
// percent and the searches left, never money. The gate with a fake exit.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commandRoute, leftPct, parseCommand, usageText } from '../../src/clo-plugin/lib/core/commands.js';
import { usdToMicros } from '../../src/clo-plugin/lib/core/ledger.js';
import { GROUP_A, makeEffective, makeHarness, MEMBER, MEMBER2, OWNER } from '../fixtures/inbound.mjs';

const cmd = (h, text, senderId = MEMBER) => h.event({ text, senderId, isRealAt: true });
const spend = (h, usd, eventKey = 'paid') => h.ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: usdToMicros(usd), eventKey });

test('commandRoute: /clo usage alone; anything more is ordinary text', () => {
  assert.equal(commandRoute(parseCommand('/clo usage')), 'usage');
  assert.equal(commandRoute(parseCommand('／CLO USAGE')), 'usage');
  for (const t of ['/clo usage now', '/usage']) assert.equal(commandRoute(parseCommand(t)), 'unknown', t);
});

test('usageText and leftPct: whole percent, no money, the searches as a count', () => {
  assert.equal(leftPct(2500000, 1000000), 60);
  assert.equal(leftPct(2500000, 3000000), 0);
  assert.equal(leftPct(0, 0), 0);
  const t = usageText({ addressed: 62, named: 50, interject: 0, month: 70, search: { left: 8, perDay: 20, spent: false } });
  assert.equal(t, '今日额度剩余：@（全部）62%，点名 50%，插话 0%；搜索还剩 8/20 次；本月预算剩余 70%。');
  assert.doesNotMatch(t, /\$|美元|元/);
  assert.equal(usageText({ addressed: 1, named: 0, interject: 0 }), '今日额度剩余：@（全部）1%，点名 0%，插话 0%。');
});

test('a member gets the line; a second ask within 10 minutes is skipped in silence, another member is answered', async () => {
  const h = makeHarness({ effective: makeEffective() });
  spend(h, 1);
  const a = await h.send(cmd(h, '/clo usage'));
  assert.equal(h.state(a), 'completed:cmd_usage');
  // 1 of 2.5 spent: 60% of @, 55% of named (2.25), interject the lower of its own 100% and the search line's 52%.
  assert.equal(h.exit.acks.at(-1).ackText, '今日额度剩余：@（全部）60%，点名 55%，插话 52%。');
  const acks = h.exit.acks.length;
  const again = await h.send(cmd(h, '/clo usage'));
  assert.equal(h.state(again), 'skipped:usage_limited');
  assert.equal(h.exit.acks.length, acks, 'silent');
  const other = await h.send(cmd(h, '/clo usage', MEMBER2));
  assert.equal(h.state(other), 'completed:cmd_usage', 'positive control: another member');
  const owner = await h.send(cmd(h, '/clo usage', OWNER));
  assert.equal(h.state(owner), 'completed:cmd_owner');
  const owner2 = await h.send(cmd(h, '/clo usage', OWNER));
  assert.equal(h.state(owner2), 'completed:cmd_owner', 'the owner is not limited');
  await h.close();
});

test('a member is not answered in dry-run, while paused, or in a group not yet told; the owner is while paused', async () => {
  const h = makeHarness({ effective: { ...makeEffective(), mode: 'dry-run' } });
  assert.equal(h.state(await h.send(cmd(h, '/clo usage'))), 'dry_run:would_cmd');
  h.eff.current = makeEffective();
  await h.send(cmd(h, '/clo pause', OWNER));
  assert.equal(h.state(await h.send(cmd(h, '/clo usage'))), 'paused:paused');
  assert.equal(h.state(await h.send(cmd(h, '/clo usage', OWNER))), 'completed:cmd_owner');
  await h.send(cmd(h, '/clo resume', OWNER));
  h.eff.current = makeEffective({ qq: { groups: { [GROUP_A]: { noticeGiven: false } } } });
  assert.equal(h.state(await h.send(cmd(h, '/clo usage'))), 'skipped:notice_pending');
  h.eff.current = makeEffective();
  assert.equal(h.state(await h.send(cmd(h, '/clo usage'))), 'completed:cmd_usage', 'positive control');
  await h.close();
});
