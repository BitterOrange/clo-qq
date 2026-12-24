// /clo notice and the member line through the real exit and SDK against mock QQ (decisions of 2026-12-11 and 2026-12-14).
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { ApiError } from '@tencent-connect/qqbot-nodejs';
import '../harness/net-guard.mjs';
import { noticePendingAck } from '../../src/clo-plugin/lib/core/commands.js';
import { fillNotice, loadNoticeLines, NOTICE_FAILED_ACK, noticeStampOf, noticeTextState } from '../../src/clo-plugin/lib/core/notice.js';
import { anthropicEffective, assertEveryPostLegal, GROUP_A, makeEffective, MEMBER2, OWNER, ROOT, searchEffective, seamStack } from '../fixtures/inbound.mjs';
import { clo, dbOf, enabledConfig, makeRoot } from '../unit/_cli-helper.mjs';

const LINES = loadNoticeLines(join(ROOT, 'persona', 'group-notice-lines.zh.json'));
// The notice names the models in use: the effective file runs on table ids (the shared fixture's fake ids have no name).
const MODELS = { primary: { id: 'anthropic/claude-opus-5.5' }, decision: { id: 'anthropic/claude-haiku-5.5' } };
const PARTS = fillNotice(LINES.variants['openrouter.none'], { primary: 'claude-opus-5-5', decision: 'claude-haiku-5-5' }, LINES.media.off);
const untold = (over = {}, models = MODELS) => makeEffective({ models, qq: { groups: { [GROUP_A]: { noticeGiven: false, memberLine: true, ...over } } } });
const noticeCmd = (h) => h.event({ text: '/clo notice', senderId: OWNER, isRealAt: true });
const contents = (h) => h.posts().map((p) => p.body.content);

test('/clo notice: every part goes out as a passive reply to the owner\'s message, then the group is told', async () => {
  const h = await seamStack({ effective: untold() });
  const pending = await h.sendAndFlush(h.at());
  assert.equal(h.state(pending), 'skipped:notice_reminded');
  assert.deepEqual(contents(h), [noticePendingAck()], 'only the fixed reminder, through the real exit');
  assert.equal(h.posts()[0].body.msg_id, pending.messageId, 'a passive reply');
  h.nextTurn();
  const second = await h.sendAndFlush(h.at());
  assert.equal(h.state(second), 'skipped:notice_pending', 'one reminder per group in ten minutes');
  assert.equal(h.posts().length, 1);
  const before = h.posts().length;

  const n = await h.send(noticeCmd(h));
  assert.equal(h.state(n), 'completed:cmd_notice');
  assert.deepEqual(contents(h).slice(before), PARTS, 'the fixed text, unchanged, in order');
  for (const p of h.posts().slice(before)) assert.equal(p.body.msg_id, n.messageId);
  assert.equal(h.seen.length, 0, 'never through the model');
  assert.notEqual(h.store.noticeOf(h.store.key(GROUP_A)), null);

  h.nextTurn();
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'completed:sent');
  assert.equal(contents(h).at(-1), `${h.replyText}\n${LINES.memberLine}`, 'the first @ ends with the line');
  h.nextTurn();
  await h.sendAndFlush(h.at());
  assert.equal(contents(h).at(-1), h.replyText, 'the second does not');
  assert.ok(!h.seen.at(-1).history.some((l) => String(l.body ?? '').includes(LINES.memberLine)), 'the line is not in her memory ring');
  assert.ok(h.seen.at(-1).history.some((l) => l.own === true && String(l.body ?? '').includes(h.replyText)), 'positive control: her reply is');
  h.nextTurn();
  await h.sendAndFlush(h.at({ senderId: MEMBER2 }));
  assert.equal(contents(h).at(-1), `${h.replyText}\n${LINES.memberLine}`, 'another member\'s first @');
  assertEveryPostLegal(h, { minPosts: 5 });
  await h.close();
});

test('/clo notice names the models in use; a model the table does not know sends no part and no placeholder', async () => {
  const h = await seamStack({ effective: untold({}, { primary: { id: 'anthropic/fake-opus' }, decision: { id: 'anthropic/claude-haiku-5.5' } }) });
  const bad = await h.send(noticeCmd(h));
  assert.equal(h.state(bad), 'failed:notice_unknown_model');
  assert.deepEqual(contents(h), [NOTICE_FAILED_ACK], 'only the fixed ack');
  assert.ok(h.store.listAlerts().some((a) => a.kind === 'notice_unknown_model'));
  assert.equal(h.store.noticeOf(h.store.key(GROUP_A)), null);
  h.eff.current = untold({}, { primary: { id: 'anthropic/claude-fable-5.2' }, decision: { id: 'anthropic/claude-sonnet-5.5' } });
  h.nextTurn();
  const ok = await h.send(noticeCmd(h));
  assert.equal(h.state(ok), 'completed:cmd_notice', 'positive control: a model in the table');
  const sent = contents(h).slice(1);
  assert.ok(sent.join('\n').includes('回答用 Fable 5.2，判断要不要接话用 Sonnet 5.5。'));
  for (const p of contents(h)) assert.doesNotMatch(p, /\{primary\}|\{decision\}|[{}]/);
  assert.deepEqual(h.store.noticeOf(h.store.key(GROUP_A)).models, { primary: 'claude-fable-5-2', decision: 'claude-sonnet-5-5' });
  await h.close();
});

test('/clo notice with a part not confirmed: not marked, nothing more said', async () => {
  const h = await seamStack({ effective: untold() });
  h.mock.setSendScript(({ nth }) => (nth === 2 ? { body: {} } : null));
  const n = await h.send(noticeCmd(h));
  assert.equal(h.state(n), 'failed:notice_send_uncertain');
  assert.equal(h.posts().length, 2, 'part 1 sent, part 2 uncertain, no ack after it');
  assert.equal(h.store.noticeOf(h.store.key(GROUP_A)), null);
  assert.ok(h.store.listAlerts().some((a) => a.kind === 'send_uncertain'));
  assert.ok(h.store.listAlerts().some((a) => a.kind === 'notice_incomplete'));
  h.mock.setSendScript(null);
  h.nextTurn();
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'skipped:notice_reminded', 'the group stays pending: the reminder, not a reply');
  assert.equal(contents(h).at(-1), noticePendingAck());
  await h.close();
});

test('/clo notice hit by a content rule: no part sent, never reworded, one fixed ack; without the rule it goes', async () => {
  const h = await seamStack({ effective: untold() });
  const check = h.policy.check.bind(h.policy);
  h.policy.check = (text) => (String(text).includes('可洛说明') ? { hit: true, ruleId: 'test.notice', category: 'privacy' } : check(text));
  const n = await h.send(noticeCmd(h));
  assert.equal(h.state(n), 'failed:notice_policy');
  assert.deepEqual(contents(h), [NOTICE_FAILED_ACK]);
  assert.deepEqual(h.store.listAlerts().filter((a) => a.kind === 'notice_policy').map((a) => a.detail.ruleId), ['test.notice']);
  assert.equal(h.store.noticeOf(h.store.key(GROUP_A)), null);
  h.policy.check = check;
  h.nextTurn();
  const ok = await h.send(noticeCmd(h));
  assert.equal(h.state(ok), 'completed:cmd_notice', 'positive control');
  assert.deepEqual(contents(h).slice(1), PARTS);
  await h.close();
});

for (const [code, reason] of [[40034006, 'platform_violation'], [40054002, 'group_error'], [40034128, 'passive_expired']]) {
  test(`/clo notice refused by QQ with ${code}: no ack after a QQ error code; a local refusal still gets one`, async () => {
    const h = await seamStack({ effective: untold() });
    const check = h.policy.check.bind(h.policy);
    h.policy.check = (text) => (String(text).includes('可洛说明') ? { hit: true, ruleId: 'test.notice', category: 'privacy' } : check(text));
    const local = await h.send(noticeCmd(h));
    assert.equal(h.state(local), 'failed:notice_policy');
    assert.deepEqual(contents(h), [NOTICE_FAILED_ACK], 'positive control: a local refusal gets the ack');
    h.policy.check = check;
    h.nextTurn();
    h.nextPostError = new ApiError('refused', 400, '/v2/groups/x/messages', code, 'detail');
    const n = await h.send(noticeCmd(h));
    assert.equal(h.state(n), `failed:notice_${reason}`);
    assert.deepEqual(contents(h), [NOTICE_FAILED_ACK], 'nothing more reached the mock: no ack, no second part');
    assert.equal(h.store.noticeOf(h.store.key(GROUP_A)), null);
    await h.close();
  });
}

test('/clo notice in a full minute waits for room once, then goes', async () => {
  const h = await seamStack({ effective: untold() });
  h.store.insertSendParts({ eventKey: 'OTHER', groupKey: h.store.key(GROUP_A), kind: 'reply', parts: [{ textSha: 'a' }, { textSha: 'b' }, { textSha: 'c' }], now: h.now() });
  const n = await h.send(noticeCmd(h));
  assert.equal(h.state(n), 'completed:cmd_notice');
  assert.ok(h.logs.some((l) => l.event === 'exit_wait' && l.reason === 'notice'));
  assert.deepEqual(contents(h), PARTS);
  await h.close();
});

test('the member line: into the last part when it fits, its own part while there is room, else dropped and not marked', async () => {
  const h = await seamStack({ effective: makeEffective({ qq: { maxPartChars: 60, groups: { [GROUP_A]: { memberLine: true } } } }) });
  h.replyText = 'a'.repeat(100);
  await h.sendAndFlush(h.at());
  assert.deepEqual(contents(h), ['a'.repeat(60), 'a'.repeat(40), LINES.memberLine], 'its own part');
  h.nextTurn();
  h.replyText = 'b'.repeat(300);
  await h.sendAndFlush(h.at({ senderId: MEMBER2 }));
  assert.equal(contents(h).length, 7, 'four full parts, no line');
  assert.ok(!contents(h).slice(3).includes(LINES.memberLine));
  assert.equal(h.store.memberNoticed(h.store.key(GROUP_A), GROUP_A, MEMBER2), false, 'not marked');
  h.nextTurn();
  h.replyText = '好。';
  await h.sendAndFlush(h.at({ senderId: MEMBER2 }));
  assert.equal(contents(h).at(-1), `好。\n${LINES.memberLine}`, 'asked for again, and it fits now');
  await h.close();
});

// ---- clo group notice-show against the real exit (decision of 2026-12-24) ----

// The parts clo group notice-show printed, between its part headers and its end line.
function shownParts(out) {
  const parts = [];
  let cur = null;
  for (const line of out.split('\n')) {
    if (/^—— 第 \d+ 段（\d+ 字，上限 \d+）——$/.test(line)) {
      if (cur) parts.push(cur.join('\n'));
      cur = [];
    } else if (/^—— 以上 \d+ 段 ——$/.test(line)) {
      parts.push(cur.join('\n'));
      cur = null;
    } else if (cur) cur.push(line);
  }
  return parts;
}

// A console root whose group is the seam stack's group, whose effective file is the very object the exit reads, and
// whose clo.db is the file the stack writes: the preview and the send see the same group, variant and record.
function consoleFor(effective) {
  const cfg = enabledConfig();
  const [oldId] = cfg.qq.allowedGroupIds;
  cfg.qq.allowedGroupIds = [GROUP_A];
  cfg.qq.groups = { [GROUP_A]: { ...cfg.qq.groups[oldId], label: '测试群' } };
  cfg.qq.owner.groupMember = { [GROUP_A]: [OWNER] };
  const r = makeRoot('notice-show-seam', cfg);
  mkdirSync(dirname(dbOf(r.root)), { recursive: true });
  writeFileSync(join(dirname(dbOf(r.root)), 'effective.json'), JSON.stringify(effective));
  return r;
}

const SHOWN = [
  ['OpenRouter, no search, pictures off', () => untold(), /对话接口 openrouter，这个群的搜索 关，看图 关；主模型 Opus 5\.5，判定模型 Haiku 5\.5/],
  ['OpenRouter, no search, pictures on', () => untold({ images: true }), /这个群的搜索 关，看图 开/],
  ['OpenRouter with Sonar', () => searchEffective({ models: MODELS, qq: { groups: { [GROUP_A]: { noticeGiven: false, memberLine: true } } } }), /这个群的搜索 openrouter-sonar，看图 关/],
  ['Anthropic direct', () => anthropicEffective({ qq: { groups: { [GROUP_A]: { noticeGiven: false, memberLine: false } } } }), /对话接口 anthropic，这个群的搜索 关/],
];
for (const [name, effectiveOf, setting] of SHOWN) {
  test(`clo group notice-show prints, part by part, what the exit then posts for the same group and variant: ${name}`, async () => {
    const effective = effectiveOf();
    const r = consoleFor(effective);
    const h = await seamStack({ effective, dbFile: dbOf(r.root) });
    try {
      const before = await clo(r.root, ['group', 'notice-show', '测试群']);
      assert.equal(before.code, 0, before.err);
      const shown = shownParts(before.out);
      assert.ok(shown.length >= 1, 'positive control: parts were printed');
      assert.match(before.out, setting);
      assert.match(before.out, /这个群：还没有告知/);
      assert.equal(h.posts().length, 0, 'the preview sent nothing');

      const n = await h.send(noticeCmd(h));
      assert.equal(h.state(n), 'completed:cmd_notice');
      assert.deepEqual(contents(h), shown, 'what QQ received is what the console printed, part by part');
      const stamp = /文字标记 ([0-9a-f]{16})。/.exec(before.out)?.[1];
      assert.equal(stamp, noticeStampOf(contents(h)), 'the printed stamp is the stamp of what was posted');
      const rec = h.store.noticeOf(h.store.key(GROUP_A));
      assert.equal(rec.text, stamp, 'and it is the stamp in the notice record');
      assert.equal(noticeTextState(rec, LINES), 'same');

      const after = await clo(r.root, ['group', 'notice-show', '测试群']);
      assert.deepEqual(shownParts(after.out), shown, 'the same text again');
      assert.match(after.out, /这个群：已告知（\/clo notice，\d{4}-\d\d-\d\d \d\d:\d\d:\d\d）。当时发的就是上面这几段。/);
      assert.match(after.out, effective.qq.groups[GROUP_A].memberLine ? new RegExp(`回复末尾另加一行：${LINES.memberLine}`) : /这个群的提示行关着/);
      assert.equal(h.posts().length, shown.length, 'the second preview sent nothing either');
      for (const raw of [GROUP_A, OWNER, 'FAKE-APP']) assert.ok(!`${before.out}${after.out}`.includes(raw), 'no raw id is printed');
    } finally {
      await h.close();
      r.cleanup();
    }
  });
}
