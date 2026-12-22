// One short line instead of silence when a real @ or a reply to her is dropped (user's decision, 2026-12-23): over the
// person's hourly count, a full queue, or too long a wait. The real gate, exit and ledger over a mock QQ.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import '../harness/net-guard.mjs';
import { decisionOf, GROUP_A, makeEffective, MEMBER2, OWNER, ROOT, seamStack } from '../fixtures/inbound.mjs';

const LINES = JSON.parse(readFileSync(join(ROOT, 'persona', 'policy-lines.zh.json'), 'utf8'));
const once = (over = {}) => makeEffective({ limits: { perSenderAddressedPerHour: 1, sendGroupPerMin: 100, sendAccountPerMin: 100, ...over } });
const texts = (h) => h.posts().map((p) => p.body.content);
const CRISIS = '我真的不想活了';

test('over the hourly count: one line a person an hour, passive, then silence; a name alone stays silent', async () => {
  const h = await seamStack({ effective: once(), decide: async () => decisionOf() });
  await h.sendAndFlush(h.at());
  assert.deepEqual(texts(h), [h.replyText], 'control: the first is answered');
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'skipped:sender_rate', 'the reason is what it was');
  assert.deepEqual(texts(h).slice(1), [LINES.askedOften]);
  assert.equal(h.posts()[1].body.msg_id, e.messageId, 'a passive reply to that message');
  assert.equal(h.seen.length, 1, 'no model call');
  await h.sendAndFlush(h.at());
  assert.equal(texts(h).length, 2, 'once an hour');
  await h.sendAndFlush(h.event({ text: '可洛你知道吗' }));
  assert.equal(texts(h).length, 2, 'a name is no real @');
  await h.sendAndFlush(h.at({ senderId: MEMBER2 }));
  await h.sendAndFlush(h.at({ senderId: MEMBER2 }));
  assert.deepEqual(texts(h).slice(2), [h.replyText, LINES.askedOften], 'another person has their own');
  h.advance(3600000);
  await h.sendAndFlush(h.at());
  assert.equal(texts(h).at(-1), h.replyText, 'the next hour starts again');
  await h.close();
});

test('at most six a group an hour, and they take nothing from the failure lines', async () => {
  const h = await seamStack({ effective: once() });
  const members = Array.from({ length: 8 }, (_, i) => `MEMBER_DROPPED_${i}_AAAAAAAAAAAAAAAA`);
  for (const senderId of members) {
    await h.sendAndFlush(h.at({ senderId }));
    await h.sendAndFlush(h.at({ senderId }));
  }
  assert.equal(texts(h).filter((t) => t === LINES.askedOften).length, 6);
  assert.ok(h.logs.some((l) => l.event === 'fixed_line' && l.reason === 'droppedline_rate'));
  h.replyText = null;
  await h.sendAndFlush(h.at({ senderId: MEMBER2 }));
  assert.equal(texts(h).at(-1), LINES.modelFailed);
  await h.close();
});

test('waited too long: the other line; nothing in a pause, in dry-run or after a /stop', async () => {
  const run = async (between) => {
    const h = await seamStack({ effective: once({ perSenderAddressedPerHour: 50 }) });
    let release;
    const held = new Promise((r) => { release = r; });
    const first = h.script;
    h.script = async (turn) => { await held; return first(turn); };
    const a = h.send(h.at());
    const second = h.at({ senderId: MEMBER2 });
    const b = h.send(second);
    await new Promise((r) => setImmediate(r));
    h.advance(200000);
    await between?.(h);
    release();
    await Promise.all([a, b]);
    await h.gate.idle();
    const out = { state: h.state(second), texts: texts(h).filter((t) => t === LINES.missed) };
    await h.close();
    return out;
  };
  assert.deepEqual(await run(), { state: 'skipped:expired_before_dispatch', texts: [LINES.missed] });
  assert.deepEqual((await run((h) => h.store.setControl(`group_paused:${h.store.key(GROUP_A)}`, '1', 'test'))).texts, []);
  assert.deepEqual((await run((h) => { h.eff.current = { ...h.eff.current, mode: 'dry-run' }; })).texts, []);
  assert.deepEqual((await run((h) => h.send(h.at({ text: '/stop', body: '/stop', senderId: OWNER })))).texts, []);
});

test('danger over the count that the model does not confirm gets the line too, with the help sentence; a confirmed one gets its answer', async () => {
  for (const [crisis, want] of [[false, LINES.askedOften], [true, '这是一条普通的回复。']]) {
    const h = await seamStack({ effective: once(), decide: async () => decisionOf({ action: 'skip', crisis }) });
    await h.sendAndFlush(h.at());
    await h.sendAndFlush(h.at({ text: CRISIS }));
    assert.equal(texts(h)[1], want, String(crisis));
    await h.close();
  }
  assert.match(LINES.askedOften, /急救或报警电话/);
});

test('a full queue: many dropped at once from one member get one line between them, and another member theirs', async () => {
  const h = await seamStack({ effective: makeEffective({ limits: { perSenderAddressedPerHour: 100, sendGroupPerMin: 100, sendAccountPerMin: 100 } }) });
  let release;
  const held = new Promise((r) => { release = r; });
  const first = h.script;
  h.script = async (turn) => { await held; return first(turn); };
  const mine = Array.from({ length: 40 }, () => h.at());
  const sends = mine.map((e) => h.send(e));
  const other = Array.from({ length: 3 }, () => h.at({ senderId: MEMBER2 }));
  sends.push(...other.map((e) => h.send(e)));
  await new Promise((r) => setTimeout(r, 200));
  const full = (list) => list.filter((e) => h.state(e) === 'skipped:queue_full').length;
  assert.ok(full(mine) >= 2, 'positive control: several of theirs were dropped');
  assert.ok(full(other) >= 1, 'positive control: and one of the other\'s');
  assert.equal(texts(h).filter((t) => t === LINES.missed).length, 2, 'one each');
  release();
  await Promise.all(sends);
  await h.gate.idle();
  assert.equal(texts(h).filter((t) => t === LINES.missed).length, 2);
  await h.close();
});
