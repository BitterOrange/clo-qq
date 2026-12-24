// A silent token is the model saying nothing. The host swallows some wrapped forms of it and not others, and shaping can
// reveal one from inside markup, so the exit tests the text it receives and the text it would post.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createExit } from '../../src/clo-plugin/lib/channels/qq/exit.js';
import { isSilentReply } from '../../src/clo-plugin/lib/core/silent.js';
import { makeHarness, ROOT, USAGE } from '../fixtures/inbound.mjs';

const LINES = JSON.parse(readFileSync(join(ROOT, 'persona', 'policy-lines.zh.json'), 'utf8'));
const CHAT = '有人知道怎么退货吗';

const open = [];
after(async () => {
  for (const h of open) await h.close();
});

function stack(reply) {
  const posts = [];
  let h;
  h = makeHarness({ attach: false, dispatch: async (turn) => {
    h.exit.collect(turn.turnId, { text: reply }, { kind: 'final' });
    return { started: true, hostError: false, aborted: false, usage: USAGE };
  } });
  h.exit = createExit({ bot: { appId: 'FAKE-APP', api: { post: async (path, body) => { posts.push(body.content); return { id: 'S' }; } } }, store: h.store, policy: h.policy, getEffective: () => h.eff.current, log: h.log, now: h.now });
  h.gate.attachExit(h.exit);
  h.posted = posts;
  open.push(h);
  return h;
}

// The token wrapped in markup or punctuation.
const WRAPPED = [
  '`NO_REPLY`',
  '~~NO_REPLY~~',
  '~NO_REPLY~',
  '```\nNO_REPLY\n```',
  '``` \nHEARTBEAT_OK\n```',
  '`announce_skip`',
  'REPLY_SKIP。',
];
// Shaping is what reveals these two: the language tag and the mention tag hide the token from the first check.
const REVEALED_BY_SHAPING = [
  '```text\nNO_REPLY\n```',
  '<@ABCDEF> NO_REPLY',
];

for (const reply of [...WRAPPED, ...REVEALED_BY_SHAPING]) {
  const label = JSON.stringify(reply);

  test(`${label} on an interjection: silent, nothing posted`, async () => {
    const h = stack(reply);
    const e = await h.sendAndFlush(h.event({ text: CHAT }));
    assert.equal(h.state(e), 'silent:no_reply');
    assert.deepEqual(h.posted, []);
  });

  test(`${label} on a required turn: the failure line, never the token`, async () => {
    const h = stack(reply);
    const e = await h.sendAndFlush(h.at());
    assert.equal(h.state(e), 'failed:required_no_text');
    assert.deepEqual(h.posted, [LINES.modelFailed]);
  });
}

// A token with words beside it: the model declines an interjection and says why. Silence on an optional turn only (a
// development-time choice of 2026-12-24); the fake dispatch hands the text straight to the exit, so this is the exit's
// own reading, the same function the turn runner asks (core/silent.js).
const DECLINED = [
  'NO_REPLY\n（群友之间的闲聊，不必接话）',
  '这段对话不需要我接话。NO_REPLY',
  '我选择no_reply。',
  '不接话。\n\n```\nREPLY_SKIP\n```',
  // The token in underscore emphasis: the underscores are part of no longer word.
  '_NO_REPLY_ 闲聊',
  '__NO_REPLY__（闲聊）',
];
// A decline whose token only shaping puts together: the raw text holds no token, so neither the turn runner nor
// collect sees one, and only the exit's second reading (finishTurn, on the text it would post) can.
const DECLINED_ONCE_SHAPED = [
  '**NO**_REPLY 不接话',
  '~~NO~~_REPLY 闲聊',
];

for (const reply of DECLINED) {
  const label = JSON.stringify(reply);

  test(`${label} on an interjection: silent, nothing posted`, async () => {
    const h = stack(reply);
    const e = await h.sendAndFlush(h.event({ text: CHAT }));
    assert.equal(h.state(e), 'silent:no_reply');
    assert.deepEqual(h.posted, []);
  });

  test(`${label} on a required turn: an answer, posted as before`, async () => {
    const h = stack(reply);
    const e = await h.sendAndFlush(h.at());
    assert.equal(h.state(e), 'completed:sent');
    assert.equal(h.posted.length, 1);
    assert.match(h.posted[0], /NO_REPLY|no_reply|REPLY_SKIP/);
  });
}

for (const reply of DECLINED_ONCE_SHAPED) {
  const label = JSON.stringify(reply);

  test(`${label} on an interjection: no token until it is shaped, then silent, nothing posted`, async () => {
    assert.equal(isSilentReply(reply, { required: false }), false, 'the raw text is not silence, so collect buffered it');
    const h = stack(reply);
    const e = await h.sendAndFlush(h.event({ text: CHAT }));
    assert.equal(h.state(e), 'silent:no_reply');
    assert.deepEqual(h.posted, []);
  });

  test(`${label} on a required turn: an answer, posted in its shaped form`, async () => {
    const h = stack(reply);
    const e = await h.sendAndFlush(h.at());
    assert.equal(h.state(e), 'completed:sent');
    assert.equal(h.posted.length, 1);
    assert.match(h.posted[0], /^NO_REPLY /);
  });
}

test('positive control on an interjection: an ordinary reply goes out, and so does one with the letters inside a longer word', async () => {
  for (const reply of ['可以先申请七天无理由。', 'NO_REPLYING 这个词我没听过。', 'NO_REPLY_YET', 'XREPLY_SKIP 是什么', 'X_NO_REPLY', 'NO_REPLY_2']) {
    const h = stack(reply);
    const e = await h.sendAndFlush(h.event({ text: CHAT }));
    assert.equal(h.state(e), 'completed:sent', reply);
    assert.deepEqual(h.posted, [reply]);
  }
});

test('the one reading: the bare token on any turn, a token among words on an optional turn only, never inside a longer word', () => {
  const optional = { required: false };
  const required = { required: true };
  for (const text of ['NO_REPLY', ' `no_reply` ', '（HEARTBEAT_OK）', 'ANNOUNCE_SKIP。', 'REPLY_SKIP']) {
    assert.deepEqual([isSilentReply(text, optional), isSilentReply(text, required), isSilentReply(text, undefined)], [true, true, true], text);
  }
  for (const text of DECLINED) assert.deepEqual([isSilentReply(text, optional), isSilentReply(text, required), isSilentReply(text, {})], [true, false, false], text);
  for (const text of ['', '好的。', 'NO_REPLYING', 'NO_REPLY_YET', 'XNO_REPLY', 'no_reply2', 'X_NO_REPLY', 'NO_REPLY_2', 'NO REPLY', 'NOREPLY', ...DECLINED_ONCE_SHAPED, null, undefined, 7]) {
    assert.deepEqual([isSilentReply(text, optional), isSilentReply(text, required)], [false, false], String(text));
  }
});

test('positive control: a sentence that mentions a token is an answer and goes out', async () => {
  for (const reply of ['NO_REPLY 是宿主用的一个标记。', '那个标记叫 `NO_REPLY`，不用管。', 'NO_REPLY_YET']) {
    const h = stack(reply);
    const e = await h.sendAndFlush(h.at());
    assert.equal(h.state(e), 'completed:sent', reply);
    assert.equal(h.posted.length, 1, reply);
    assert.ok(h.posted[0].includes('NO_REPLY'), reply);
  }
});

test('punctuation alone is not a token, and a long run of it does not stall the check', async () => {
  const h = stack('。'.repeat(200));
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'completed:sent');
  assert.equal(h.posted.length, 1);
});
