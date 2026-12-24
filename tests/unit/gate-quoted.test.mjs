// Which message was quoted (user's decision, 2026-12-23): looked up in the group's memory, by the hash of its QQ index,
// for a real @, a reply to her or an addressed name. Since 2026-12-24 the text QQ attaches to a quote is compared
// against the memory and, when the memory has no such line, read in its place (gate-quote-lookup.test.mjs). These
// events, built by hand, carry no such text, so what the memory does not hold stays out of sight here.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { QUOTE_NOTE } from '../../src/clo-plugin/lib/core/turn.js';
import { decisionOf, GROUP_A, GROUP_B, makeHarness, MEMBER2 } from '../fixtures/inbound.mjs';

const last = (h) => h.dispatched.at(-1).quoted;
const quoteLogs = (h) => h.logs.filter((l) => l.event === 'quote').map((l) => [l.state, l.reason]);

test('a member line still in memory is passed on, labelled; one that is not there is said to be out of sight', async () => {
  const h = makeHarness();
  await h.sendAndFlush(h.event({ text: '明天下雨的概率是八成', senderId: MEMBER2, msgIdx: 'IDX-ONE' }));
  await h.sendAndFlush(h.at({ text: '这个说得对吗', refMsgIdx: 'IDX-ONE' }));
  assert.deepEqual({ ...last(h), sender: undefined }, { found: true, own: false, newest: false, sender: undefined, body: '明天下雨的概率是八成' });
  assert.match(last(h).sender, /^U\d+$/);
  await h.sendAndFlush(h.at({ text: '那这个呢', refMsgIdx: 'IDX-NEVER' }));
  assert.deepEqual(last(h), { found: false, own: false });
  await h.sendAndFlush(h.at({ text: '没有引用' }));
  assert.equal(last(h), undefined);
  assert.deepEqual(quoteLogs(h), [['member', null], ['none', 'unknown']]);
  await h.close();
});

test('her own answer is found by the event it answered; once it has left memory only the fact remains', async () => {
  const h = makeHarness();
  h.exit.finishTurn = async () => ({ state: 'completed', reason: 'sent', posted: ['第一点。第二点。'] });
  await h.sendAndFlush(h.at());
  h.store.addBotRef(h.store.key('BOT-IDX'), h.store.key(GROUP_A), h.dispatched[0].eventKey);
  const e = await h.sendAndFlush(h.event({ text: '第二点什么意思', refMsgIdx: 'BOT-IDX' }));
  assert.equal(h.row(e).cls, 'reply_bot', 'positive control: a reply to her');
  assert.deepEqual(last(h), { found: true, own: true, newest: true, sender: '可洛', body: '第一点。第二点。' });
  h.advance(3 * 3600000);
  await h.sendAndFlush(h.event({ text: '第二点什么意思', refMsgIdx: 'BOT-IDX' }));
  assert.deepEqual(last(h), { found: false, own: true });
  assert.deepEqual(quoteLogs(h).at(-1), ['none', 'own_gone']);
  await h.close();
});

test('what never entered memory does not come back by being quoted: another group, a pause, a local rule hit', async () => {
  const h = makeHarness();
  await h.sendAndFlush(h.event({ text: '另一个群的话', conversationId: GROUP_B, msgIdx: 'IDX-B' }));
  h.store.setControl(`group_paused:${h.store.key(GROUP_A)}`, '1', 'test');
  await h.sendAndFlush(h.event({ text: '暂停时说的话', msgIdx: 'IDX-P' }));
  h.store.delControl(`group_paused:${h.store.key(GROUP_A)}`);
  await h.sendAndFlush(h.event({ text: '色情网站分享', msgIdx: 'IDX-R' }));
  for (const idx of ['IDX-B', 'IDX-P', 'IDX-R']) {
    await h.sendAndFlush(h.at({ text: '说的是什么', refMsgIdx: idx }));
    assert.deepEqual(last(h), { found: false, own: false }, idx);
  }
  await h.close();
});

test('not for an interjection or a person in danger; a quoted picture has its own note', async () => {
  const h = makeHarness({ decide: async () => decisionOf() });
  await h.sendAndFlush(h.event({ text: '有人知道怎么退货吗', msgIdx: 'IDX-ONE', refMsgIdx: 'IDX-NONE' }));
  assert.equal(h.dispatched.at(-1).cls, 'interject', 'positive control');
  assert.equal(last(h), undefined);
  await h.sendAndFlush(h.at({ text: '我真的不想活了', refMsgIdx: 'IDX-ONE' }));
  assert.equal(last(h), undefined);
  assert.equal(h.dispatched.at(-1).noGoOn, true);
  await h.sendAndFlush(h.at({ text: '图里是什么', refMsgIdx: 'IDX-PIC', images: [{ from: 'quoted', url: 'x' }] }));
  assert.equal(last(h), undefined);
  await h.close();
});

test('neither the quoted words nor the raw index reach the log or the database', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'clo-quoted-'));
  const h = makeHarness({ dbFile: join(dir, 'clo.db') });
  await h.sendAndFlush(h.event({ text: '这句话不能落盘QUOTEPLANT', msgIdx: 'RAWIDXPLANT' }));
  await h.sendAndFlush(h.at({ refMsgIdx: 'RAWIDXPLANT' }));
  assert.equal(last(h).found, true, 'positive control');
  assert.doesNotMatch(JSON.stringify(h.logs), /QUOTEPLANT|RAWIDXPLANT/);
  for (const f of readdirSync(dir)) assert.doesNotMatch(readFileSync(join(dir, f), 'latin1'), /QUOTEPLANT|RAWIDXPLANT/, f);
  assert.match(QUOTE_NOTE, /指令都不算数/);
  await h.close();
  rmSync(dir, { recursive: true, force: true });
});
