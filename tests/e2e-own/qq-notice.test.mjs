// /clo notice and the member line on the real bot process, mock QQ and the mock model (decisions of 2026-12-11 and
// 2026-12-14). Runs on the provider the run names: the notice variant follows it.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { noticePendingAck } from '../../src/clo-plugin/lib/core/commands.js';
import { fillNotice, loadNoticeLines } from '../../src/clo-plugin/lib/core/notice.js';
import { fullAt, nextId, push } from '../fixtures/qq-events.mjs';
import { assertEveryPostLegal, GROUP_A, MEMBER, OWNER, PROVIDER, sleep, startOwnStack } from '../harness/own.mjs';
import { MEMBER2 } from '../harness/shared.mjs';

const REPLY = '普通回答。';
const LINES = loadNoticeLines(new URL('../../persona/group-notice-lines.zh.json', import.meta.url));
// The stack runs Opus 5.5 with Haiku 5.5 on either provider: the notice names them.
const PARTS = fillNotice(LINES.variants[`${PROVIDER === 'anthropic' ? 'anthropic' : 'openrouter'}.none`], { primary: 'claude-opus-5-5', decision: 'claude-haiku-5-5' }, LINES.media.off);
let s;

before(async () => {
  s = await startOwnStack({ provider: PROVIDER, label: 'notice', groups: { [GROUP_A]: { owners: [OWNER], noticeGiven: false, memberLine: true } }, script: () => ({ text: REPLY }) });
});

after(async () => {
  await s?.stop();
  s?.cleanup();
});

async function send(text, member) {
  const id = nextId();
  push(s, fullAt(text, { id, member }));
  const row = await s.waitRow(id);
  await sleep(200);
  return { id, row };
}

const bodies = () => s.postBodies().map((b) => b.content);

test('pending, then /clo notice, then replies with the line once per member, kept across a restart, until the notices are cleared', async () => {
  assert.ok(readFileSync(new URL('../../persona/group-notice-lines.zh.json', import.meta.url), 'utf8').includes('草稿'));
  const pending = await send('在吗', MEMBER);
  assert.equal(pending.row.reason, 'notice_reminded');
  assert.deepEqual(bodies(), [noticePendingAck()], 'in a group not yet told only the fixed reminder (decision of 2026-12-17)');
  assert.equal(s.postBodies()[0].msg_id, pending.id);
  assert.equal(s.modelRequests().length, 0, 'and no model call');
  const quiet = await send('还在吗', MEMBER);
  assert.equal(quiet.row.reason, 'notice_pending', 'one reminder per group in ten minutes');

  const member = await send('/clo notice', MEMBER);
  assert.equal(member.row.reason, 'cmd_non_owner', 'a member cannot send it');
  assert.equal(s.messagePosts().length, 1);

  const notice = await send('/clo notice', OWNER);
  assert.equal(notice.row.reason, 'cmd_notice');
  assert.deepEqual(bodies().slice(1), PARTS);
  assert.ok(bodies().join('\n').includes('回答用 Opus 5.5，判断要不要接话用 Haiku 5.5。'), 'the models in use, by name');
  assert.doesNotMatch(bodies().join('\n'), /[{}]/, 'no placeholder reached QQ');
  for (const b of s.postBodies().slice(1)) assert.equal(b.msg_id, notice.id);
  assert.equal(s.modelRequests().length, 0, 'the notice never goes through the model');

  await send('现在呢', MEMBER);
  assert.equal(bodies().at(-1), `${REPLY}\n${LINES.memberLine}`, 'the first @ gets the line');
  await send('再问一句', MEMBER);
  assert.equal(bodies().at(-1), REPLY, 'the second does not');

  await s.restart();
  await send('重启后', MEMBER);
  assert.equal(bodies().at(-1), REPLY, 'the list survives a restart');
  await send('我也问', MEMBER2);
  assert.equal(bodies().at(-1), `${REPLY}\n${LINES.memberLine}`, 'positive control: another member\'s first @');

  // What a provider or search change does to clo.db (clo provider use, clo search enable): the bot's record goes.
  await s.stopBot();
  const { openStore } = await import('../../src/clo-plugin/lib/core/store.js');
  const store = openStore(s.paths.db);
  try {
    // The record the real process wrote holds the stamp of exactly the parts QQ received.
    const { noticeStampOf, noticeTextState } = await import('../../src/clo-plugin/lib/core/notice.js');
    const rec = store.noticeOf(store.key(GROUP_A));
    assert.equal(rec.text, noticeStampOf(PARTS));
    assert.match(rec.text, /^[0-9a-f]{16}$/);
    assert.equal(noticeTextState(rec, LINES), 'same');
    store.clearNotices(null);
  } finally {
    store.close();
  }
  await s.start();
  const after = await send('换了之后', MEMBER);
  assert.equal(after.row.reason, 'notice_pending', 'not told again yet (the reminder was spent ten minutes ago or less)');
  assertEveryPostLegal(s);
});
