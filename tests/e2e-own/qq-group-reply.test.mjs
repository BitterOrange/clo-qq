// TQ12, TQ21 and the required-turn rows of the test map on the own runtime: QQ events through the real bot process,
// one direct model request per turn, and back through the exit. Mock QQ and a mock model only, of either provider kind:
// the body is read through the model view, and the Key and request checks are each kind's own.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { atAll, atBotAndAll, atImage, atOther, dm, fullAt, groupAtOff, imageOnly, nextId, push, quoted } from '../fixtures/qq-events.mjs';
import { assertAgentRequest } from '../harness/shared.mjs';
import { NEVER_SENT } from '../harness/model-view.mjs';
import {
  assertEveryPostLegal, BOT_MEMBER, FAKE_ANTHROPIC_KEY, FAKE_MODEL_KEY, FAKE_QQ_SECRET, GROUP_A, GROUP_B, MEMBER, MEMBER2, netAttempts, PROVIDER, sleep, startOwnStack, TEST_IDS, until, view,
} from '../harness/own.mjs';

const PRIMARY_ID = TEST_IDS.primary;
const LINES = JSON.parse(readFileSync(new URL('../../persona/policy-lines.zh.json', import.meta.url), 'utf8'));
const QUIET_MS = 1500;
const userContent = (rec) => view(rec).user;
// Line 1 is the frame; the rest is one JSON object.
const payloadOf = (rec) => {
  const c = userContent(rec);
  return JSON.parse(c.slice(c.indexOf('\n') + 1));
};

let s;

// Pushes one private message and waits for its log line.
const PRIVATE_CANARY = 'CANARYPRIVATE7731';
async function privately(event) {
  const seen = s.event('dm_notice').length;
  const id = push(s, event);
  await until(() => s.event('dm_notice').length > seen, 'the private message\'s log line');
  assert.equal(s.event('dm_notice').at(-1).eventKey, s.key(id));
  return id;
}

// A positive control for every negative below: this stack replies when it should.
async function askAndReply(text) {
  s.model.setScript(() => ({ text: '对照回复。' }));
  const posts = s.messagePosts().length;
  const id = push(s, fullAt(text));
  await s.waitRow(id);
  assert.equal(s.messagePosts().length, posts + 1, 'positive control: this stack replies');
}

before(async () => {
  s = await startOwnStack({ provider: PROVIDER, label: 'group', groups: { [GROUP_A]: {} } });
});

after(async () => {
  await s?.stop();
  s?.cleanup();
});

describe('real @', () => {
  test('full-message mode: a real @ reaches the provider and is delivered once with msg_id and msg_seq', async () => {
    s.model.setScript(() => ({ text: '可洛的测试回复。' }));
    const id = nextId();
    push(s, fullAt('今天怎么样', { id }));
    const row = await s.waitRow(id);
    assert.equal(`${row.state}:${row.reason}`, 'completed:sent');
    assert.equal(row.cls, 'at');

    assert.equal(s.model.agentRequests().length, 1, 'one model request');
    const req = s.model.agentRequests()[0];
    if (s.kind === 'openrouter') {
      assertAgentRequest(req);
      assert.equal(req.body.stream, false, 'the own runtime sends one non-streaming request');
      assert.equal(req.headers.authorization, `Bearer ${FAKE_MODEL_KEY}`);
    } else {
      assert.equal(req.body.model, PRIMARY_ID);
      assert.equal(req.body.max_tokens, 3000);
      assert.deepEqual(req.body.output_config, { effort: 'low' });
      for (const k of NEVER_SENT.anthropic) assert.equal(req.body[k], undefined, `no ${k}: one non-streaming request, nothing to fall back to`);
      assert.ok(s.keySent(req, FAKE_ANTHROPIC_KEY), 'the Anthropic Key, in x-api-key only');
      assert.ok(!JSON.stringify(req.headers).includes(FAKE_MODEL_KEY), 'the inactive Key is not sent');
    }
    assert.equal(payloadOf(req).text, '今天怎么样');
    const prompt = JSON.stringify(req.body.messages);
    assert.ok(!prompt.includes(BOT_MEMBER), 'the mention tag never reaches the model');
    assert.ok(!prompt.includes('<@'), 'no tag at all');

    const posts = s.postBodies();
    assert.equal(posts.length, 1, 'exactly one message POST');
    assert.equal(posts[0].path, `/v2/groups/${GROUP_A}/messages`);
    assert.equal(posts[0].msg_id, id);
    assert.equal(posts[0].msg_seq, 1);
    assert.equal(posts[0].msg_type, 0);
    assert.equal(posts[0].content, '可洛的测试回复。');
    assert.equal(s.sends(id)[0].state, 'sent');
    assert.equal(s.reservations(id)[0].status, 'settled');
  });

  test('the request carries no tools at all, so nothing can be forced or called', () => {
    // Replaces the host test of an exact one-tool list: the own runtime sends no tool surface.
    const req = s.model.agentRequests()[0];
    for (const k of ['tools', 'tool_choice', 'functions']) assert.equal(req.body[k], undefined, `no ${k}`);
    // Anthropic carries the system text beside one user message.
    assert.ok(Array.isArray(req.body.messages) && req.body.messages.length === (s.kind === 'anthropic' ? 1 : 2), 'positive control: the body was read');
  });

  test('GROUP_AT mode (full-message off): leading space, no mentions, still a real @', async () => {
    s.model.setScript(() => ({ text: '收到。' }));
    const before_ = s.messagePosts().length;
    const id = nextId();
    push(s, groupAtOff('全量关着的问题', { id }));
    const row = await s.waitRow(id);
    assert.equal(row.cls, 'at');
    assert.equal(`${row.state}:${row.reason}`, 'completed:sent');
    assert.equal(s.messagePosts().length, before_ + 1);
    assert.equal(payloadOf(s.model.agentRequests().at(-1)).text, '全量关着的问题');
  });

  // An @ with a picture in one message, with the fixture exactly as it was captured, nothing changed. It is the only
  // type-103 payload captured from real QQ, and it quotes nothing. What its element carries on real QQ (which index,
  // which text) was not recorded, so what such a message gets in the field is not known: it is a field check of this
  // release. This pins what the program does now: the element's text goes to the model as an attached text of an
  // unknown speaker, under a note that allows for a text sent with the message and asks for no remark on it.
  // It runs before the next test, whose message is then held under the very index this element carries.
  test('@ plus image, the fixture as captured: the element\'s text is read as an attached text; the note does not call it a wrong quote', async () => {
    s.model.setScript(() => ({ text: '看不到图。' }));
    const id = nextId();
    const lines = s.event('quote').length;
    push(s, atImage('看这个', { id }));
    const row = await s.waitRow(id);
    assert.equal(`${row.cls}:${row.state}:${row.reason}`, 'at:completed:sent');
    const req = s.model.agentRequests().at(-1);
    assert.equal(payloadOf(req).text, '看这个 [图片]');
    assert.deepEqual(payloadOf(req).quoted, { who: '不知道是谁', from: 'QQ 附带的文字', text: 'QUOTED-ELEMENT-TEXT' });
    const prompt = JSON.stringify(req.body);
    assert.ok(prompt.includes('它可能是对方引用的那一条（那一条不在你对这个群的记忆里），也可能只是上一条消息，或者就是对方和这句话一起发的。'), 'the note for an attached text');
    assert.ok(prompt.includes('就当它不在，照对方自己的话回答，不用提它，也不要说对方引用错了'));
    assert.ok(!prompt.includes('告诉对方你看到的引用'), 'she is not asked to tell the person that the quote looks wrong');
    assert.ok(!prompt.includes('PARALLEL-NODE-TEXT'));
    assert.ok(!prompt.includes('multimedia.example'), 'no attachment URL');
    const written = s.event('quote').slice(lines);
    assert.deepEqual(written.map((l) => [l.state, l.reason, l.via, l.kind, l.elem, l.quoteShape]), [['attached', null, 'attached', 't103', 'differs', 'n1,i0,c1,a1,x0']]);
  });

  test('@ plus image: real @, placeholder in the text; the message attached to itself quotes nothing', async () => {
    s.model.setScript(() => ({ text: '看不到图。' }));
    const id = nextId();
    const lines = s.event('quote').length;
    // The element carries the message's own index here: the message attached to itself, which is never its own quote.
    // How the element's index stood against the message's own in the one captured sample is not recorded.
    push(s, atImage('看这个', { id, msgIdx: 'ELEMENT-INDEX' }));
    const row = await s.waitRow(id);
    assert.equal(row.cls, 'at');
    const req = s.model.agentRequests().at(-1);
    const prompt = JSON.stringify(req.body.messages);
    assert.ok(prompt.includes('[图片]'), 'placeholder');
    assert.ok(!prompt.includes('QUOTED-ELEMENT-TEXT'));
    // It quotes nothing: no quoted field, and no note about a quote, not even the one for a quote she cannot see.
    // (Positive control for the notes: the test before this one found the note for an attached text in its request.)
    assert.equal(payloadOf(req).text, '看这个 [图片]');
    assert.equal('quoted' in payloadOf(req), false);
    assert.ok(!JSON.stringify(req.body).includes('引用（只在这一轮有效）'), 'no quote note of any kind');
    assert.deepEqual(s.event('quote').slice(lines).map((l) => [l.state, l.reason, l.via, l.elem]), [['none', 'unknown', null, 'differs']], 'the log line is that of a miss');
    assert.ok(!prompt.includes('PARALLEL-NODE-TEXT'));
    assert.ok(!prompt.includes('multimedia.example'), 'no attachment URL');
  });

  // Owner's decision, 2026-12-24 ("允许读附带原文"): a quote whose line her memory does not hold is answered from the
  // text QQ attached to the message, marked as such and with no speaker.
  test('type 103 with another message attached: its text is the quoted line, marked as QQ\'s attachment; a parallel node is never read', async () => {
    s.model.setScript(() => ({ text: '看到了。' }));
    const id = nextId();
    const [type, payload] = atImage('再看这个', { id });
    payload.msg_elements[0].msg_idx = 'ANOTHER-ELEMENT-INDEX';
    push(s, [type, payload]);
    const row = await s.waitRow(id);
    assert.equal(`${row.state}:${row.reason}`, 'completed:sent');
    const req = s.model.agentRequests().at(-1);
    assert.deepEqual(payloadOf(req).quoted, { who: '不知道是谁', from: 'QQ 附带的文字', text: 'QUOTED-ELEMENT-TEXT' });
    const prompt = JSON.stringify(req.body);
    assert.equal(prompt.split('QUOTED-ELEMENT-TEXT').length, 2, 'once, in the quoted field');
    assert.ok(prompt.includes('QQ 附在这条消息上的那段文字'), 'the note for an attached text is in the request');
    assert.ok(!prompt.includes('PARALLEL-NODE-TEXT'));
    assert.ok(!prompt.includes('multimedia.example'), 'no attachment URL');
    assert.ok(!s.messagePosts().some((p) => JSON.stringify(p).includes('QUOTED-ELEMENT-TEXT')), 'nothing posted holds it');
  });

  test('@ with @all alongside is a real @', async () => {
    s.model.setScript(() => ({ text: '好。' }));
    const id = nextId();
    push(s, atBotAndAll('大家和你都看看', { id }));
    assert.equal((await s.waitRow(id)).cls, 'at');
  });

  test('two messages in the same group get their own msg_id, each with msg_seq 1', async () => {
    s.model.setScript(() => ({ text: '第二条。' }));
    const posts = s.messagePosts().length;
    const a = push(s, fullAt('再问一句'));
    await s.waitRow(a);
    const b = push(s, fullAt('还有一句'));
    await s.waitRow(b);
    const fresh = s.postBodies().slice(posts);
    assert.deepEqual(fresh.map((p) => [p.msg_id, p.msg_seq]), [[a, 1], [b, 1]]);
  });
});

describe('no model, no reply', () => {
  test('@all alone is an ordinary message: interjection is off here, so no model and no reply', async () => {
    await askAndReply('对照一');
    const model = s.model.requests.length;
    const posts = s.messagePosts().length;
    const id = push(s, atAll('都来看看'));
    const row = await s.waitRow(id);
    assert.equal(row.cls, 'ordinary');
    await sleep(QUIET_MS);
    assert.equal(s.model.requests.length, model);
    assert.equal(s.messagePosts().length, posts);
  });

  test("another member's @ is not a real @", async () => {
    const model = s.model.requests.length;
    const id = push(s, atOther('你看这个'));
    const row = await s.waitRow(id);
    assert.equal(row.cls, 'ordinary');
    assert.equal(s.model.requests.length, model);
  });

  test('a group that is not admitted leaves no row and reaches nothing', async () => {
    const model = s.model.requests.length;
    const posts = s.messagePosts().length;
    const drops = s.event('gate_drop').length;
    const id = push(s, fullAt('外面的群', { group: GROUP_B }));
    await until(() => s.event('gate_drop').length > drops, 'gate drop');
    await sleep(QUIET_MS);
    assert.equal(s.row(id), null);
    assert.equal(s.event('gate_drop').at(-1).reason, 'not_admitted');
    assert.equal(s.model.requests.length, model);
    assert.equal(s.messagePosts().length, posts);
  });

  test('author.bot in the admitted group leaves no row', async () => {
    const drops = s.event('gate_drop').length;
    const id = push(s, fullAt('机器人说话', { bot: true }));
    await until(() => s.event('gate_drop').length > drops, 'gate drop');
    assert.equal(s.row(id), null);
    assert.equal(s.event('gate_drop').at(-1).reason, 'bot');
  });

  // Owner's decision of 2026-12-24: a private message gets one fixed line saying that private chat is not supported
  // yet, and nothing else of private chat exists.
  test('a private message: exactly one fixed line to its sender as a passive reply; no model call, no group post, no row', async () => {
    const model = s.model.requests.length;
    const posts = s.messagePosts().length;
    const id = await privately(dm(`私聊一句${PRIVATE_CANARY}`, { member: MEMBER }));
    await sleep(QUIET_MS);
    assert.deepEqual(s.postBodies().slice(posts), [{ path: `/v2/users/${MEMBER}/messages`, content: LINES.noPrivateChat, msg_type: 0, msg_id: id, msg_seq: 1 }]);
    assert.equal(LINES.noPrivateChat, '我暂未支持私聊功能，请到群里 @ 我。\n如果你正处在危险中，请直接联系当地急救或报警电话，或找身边信任的人。');
    const line = s.event('dm_notice').at(-1);
    assert.deepEqual([line.eventKey, line.state, line.reason, line.httpStatus], [s.key(id), 'sent', null, 200]);
    assert.equal(s.row(id), null, 'no event row');
    assert.equal(s.model.requests.length, model, 'no model request and no decision request');
    assert.deepEqual(s.sends(id).map((r) => [r.kind, r.group_key, r.state, r.msg_seq]), [['dm_notice', 'direct', 'sent', 1]]);
    assert.equal(s.reservations(id).length, 0);
    assert.ok(s.qq.identifies.length >= 1, 'positive control: the bot identified');
    assert.ok(s.qq.identifies.every((i) => i.intents === 1 << 25));
  });

  test('the same sender again and the same message delivered again get nothing; a line QQ refuses is posted once and never again', async () => {
    const model = s.model.requests.length;
    const posts = s.messagePosts().length;
    const first = s.postBodies().findLast((p) => p.path === `/v2/users/${MEMBER}/messages`).msg_id;
    await privately(dm('再说一句', { member: MEMBER }));
    assert.equal(s.event('dm_notice').at(-1).reason, 'rate_sender');
    await privately(dm('同一条又送来一次', { member: MEMBER, id: first }));
    assert.equal(s.event('dm_notice').at(-1).reason, 'duplicate');
    assert.equal(s.messagePosts().length, posts);

    s.qq.setSendScript(() => ({ status: 400, body: { code: 40034105, message: 'platform says 40034105' } }));
    const refused = await privately(dm('另一个人', { member: MEMBER2 }));
    const line = s.event('dm_notice').at(-1);
    assert.deepEqual([line.state, line.reason, line.qqCode, line.httpStatus], ['failed', 'qq_refused', 40034105, 400]);
    s.qq.setSendScript(null);
    await privately(dm('另一个人再说一句', { member: MEMBER2 }));
    assert.equal(s.event('dm_notice').at(-1).reason, 'rate_sender', 'a refused line is not made up for');
    await sleep(QUIET_MS);
    assert.deepEqual(s.postBodies().slice(posts).map((p) => [p.path, p.msg_id]), [[`/v2/users/${MEMBER2}/messages`, refused]], 'one POST, no retry');
    assert.deepEqual(s.sends(refused).map((r) => [r.kind, r.state, r.qq_code]), [['dm_notice', 'failed', 40034105]]);
    assert.equal(s.control(`group_paused:${s.key(GROUP_A)}`), null, 'no group is paused over it');
    assert.equal(s.model.requests.length, model);
    assert.ok(!readFileSync(s.paths.eventLog, 'utf8').includes('platform says'), 'the platform\'s text is not logged');
    // Positive control: a group reply in the same run still goes out.
    await askAndReply('私聊之后群里再问一句');
  });

  test('a replayed message id gets no second model call', async () => {
    s.model.setScript(() => ({ text: '只一次。' }));
    const event = fullAt('重放测试');
    const id = push(s, event);
    await s.waitRow(id);
    const model = s.model.requests.length;
    const posts = s.messagePosts().length;
    const dups = s.event('gate_dup').length;
    push(s, event);
    await until(() => s.event('gate_dup').length > dups, 'dup logged');
    await sleep(QUIET_MS);
    assert.equal(s.model.requests.length, model);
    assert.equal(s.messagePosts().length, posts);
  });

  test('image with no text and no mention is noise', async () => {
    const id = push(s, imageOnly());
    const row = await s.waitRow(id);
    assert.equal(`${row.state}:${row.reason}`, 'skipped:rule');
  });

  test('a quote that does not match a bot ref is ordinary', async () => {
    const id = push(s, quoted('引用别人', 'NOT-A-BOT-REF'));
    assert.equal((await s.waitRow(id)).cls, 'ordinary');
  });
});

describe('reply to the bot', () => {
  test('a quote of a recorded bot message is answered; ref is matched verbatim', async () => {
    s.model.setScript(() => ({ text: '第一句。' }));
    const refIdx = s.qq.nextRefIdx();
    s.qq.setSendScript(() => ({ status: 200, body: { id: 'SENT-REF', timestamp: new Date().toISOString(), ext_info: { ref_idx: refIdx } } }));
    const first = push(s, fullAt('先问一句'));
    await s.waitRow(first);
    s.qq.setSendScript(null);
    assert.ok(s.sends(first)[0].ref_key, 'the ref was recorded');

    s.model.setScript(() => ({ text: '接着说。' }));
    const posts = s.messagePosts().length;
    const id = push(s, quoted('你刚才说的是什么意思', refIdx));
    const row = await s.waitRow(id);
    assert.equal(row.cls, 'reply_bot');
    assert.equal(s.messagePosts().length, posts + 1);
  });
});

describe('required turn that returns nothing', () => {
  test('NO_REPLY on a real @: one model call, no retry, the fixed line once, alert', async () => {
    s.model.setScript(() => ({ text: '  NO_REPLY\n' }));
    const model = s.model.agentRequests().length;
    const posts = s.messagePosts().length;
    const id = push(s, fullAt('不用回'));
    const row = await s.waitRow(id);
    assert.equal(row.state, 'failed');
    assert.ok(['host_error', 'required_no_text'].includes(row.reason), row.reason);
    // The host retried this once at a cost. The own runtime sends exactly one request.
    assert.equal(s.model.agentRequests().length - model, 1, 'one request, no paid retry');
    const fresh = s.postBodies().slice(posts);
    assert.equal(fresh.length, 1);
    assert.equal(fresh[0].content, LINES.modelFailed);
    assert.equal(fresh[0].msg_id, id);
    assert.ok(s.alerts().some((a) => a.kind === 'model_failed'));
    assert.ok(!fresh.some((p) => /NO_REPLY/.test(p.content)), 'the silent token itself never goes out');
  });
});

describe('at rest', () => {
  test('TQ21: no canary body or raw ID in the event log, database or bot log', async () => {
    const canary = '金丝雀正文CANARYBODY7731';
    s.model.setScript(() => ({ text: '金丝雀回复CANARYREPLY7731' }));
    const id = push(s, fullAt(canary, { id: 'CANARYMESSAGEID7731' }));
    await s.waitRow(id);
    const posted = s.postBodies().at(-1);
    assert.equal(posted.content, '金丝雀回复CANARYREPLY7731', 'positive control: the text passed through');
    const logText = readFileSync(s.paths.eventLog, 'utf8');
    const botLog = s.logs();
    const dbText = readFileSync(s.paths.db).toString('latin1') + readWal(s.paths.db);
    assert.ok(logText.includes(s.key(id)), 'positive control: the event log names this event by its key');
    assert.ok(logText.includes('"event":"dm_notice"') && dbText.includes('dm_notice'), 'positive control: the private messages of this run left their lines and rows');
    for (const c of [canary, 'CANARYBODY7731', 'CANARYREPLY7731', 'CANARYMESSAGEID7731', PRIVATE_CANARY, MEMBER2, GROUP_A, MEMBER, BOT_MEMBER, 'SENDER-DISPLAY-NAME', FAKE_QQ_SECRET, FAKE_MODEL_KEY, FAKE_ANTHROPIC_KEY]) {
      assert.ok(!logText.includes(c), `${c} in the event log`);
      assert.ok(!botLog.includes(c), `${c} in the bot log`);
      assert.ok(!dbText.includes(c), `${c} in the database`);
    }
  });

  test('no network beyond the two mocks', () => {
    assert.deepEqual(netAttempts(s), []);
  });

  test('last: every POST on this stack is legal', () => {
    assertEveryPostLegal(s, { minPosts: 5 });
  });
});

function readWal(file) {
  try {
    return readFileSync(`${file}-wal`).toString('latin1');
  } catch {
    return '';
  }
}
