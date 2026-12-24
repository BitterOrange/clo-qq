// The one line a private message gets (owner's decision of 2026-12-24), over the wire: the real gate, store, policy
// and exit, and the real SDK talking to mock QQ. What the SDK puts on the C2C route, and how the exit reads the errors
// the SDK raises from QQ's answers. The limits and every state are in unit/direct-line.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import '../harness/net-guard.mjs';
import { DIRECT_KIND, DIRECT_LINE_KEY } from '../../src/clo-plugin/lib/core/contentPolicy.js';
import { GROUP_A, ROOT, seamStack } from '../fixtures/inbound.mjs';

const LINE = JSON.parse(readFileSync(join(ROOT, 'persona', 'policy-lines.zh.json'), 'utf8'))[DIRECT_LINE_KEY];
const CANARY = 'CANARY-PRIVATE-WORDS';
const user = (n) => `PRIVATEUSER${String(n).padStart(4, '0')}AAAA1111`;
const privateEvent = (h, sender) => h.event({ kind: 'direct', eventType: 'C2C_MESSAGE_CREATE', senderId: sender, conversationId: sender, text: `${CANARY} 在吗` });
const notices = (h) => h.logs.filter((l) => l.event === 'dm_notice').map((l) => `${l.state}:${l.reason}`);
const userPosts = (h) => h.posts().filter((p) => p.path.startsWith('/v2/users/'));
const groupPosts = (h) => h.posts().filter((p) => p.path.startsWith('/v2/groups/'));

test('a private message: the SDK posts the fixed line once to /v2/users/{sender}/messages as a passive reply; a group @ in the same run goes to the group', async () => {
  const h = await seamStack();
  const evt = await h.send(privateEvent(h, user(1)));
  h.advance(4000);
  await h.gate.idle();
  assert.deepEqual(h.posts(), [{ path: `/v2/users/${user(1)}/messages`, body: { content: LINE, msg_type: 0, msg_id: evt.messageId, msg_seq: 1 } }]);
  assert.deepEqual(notices(h), ['sent:null']);
  assert.equal(h.seen.length + h.decideCalls.length, 0, 'no model, no decision');
  assert.equal(h.allEvents().length, 0, 'no event row');
  assert.equal(h.store.sendsForEvent(h.store.key(evt.messageId))[0].state, 'sent');

  // The same sender again: nothing more reaches QQ.
  await h.send(privateEvent(h, user(1)));
  assert.deepEqual(notices(h), ['sent:null', 'skipped:rate_sender']);
  assert.equal(h.posts().length, 1);

  // A group reply in the same run still goes out, to the group, and the private line took nothing from it.
  const asked = await h.sendAndFlush(h.at());
  assert.equal(h.state(asked), 'completed:sent');
  assert.deepEqual(groupPosts(h).map((p) => [p.path, p.body.content, p.body.msg_id]), [[`/v2/groups/${GROUP_A}/messages`, h.replyText, asked.messageId]]);
  assert.equal(userPosts(h).length, 1);
  assert.equal(JSON.stringify(h.mock.requests).includes(CANARY), false, 'the private words reached nothing');
  assert.ok(JSON.stringify(h.mock.requests).includes(LINE.slice(0, 8)), 'positive control: the requests were searched');
  await h.close();
});

// QQ's answer as an HTTP error with a code, which the real SDK raises as ApiError: one POST each, and the mock never
// sees a second.
const ANSWERS = [
  [40034105, 400, 'failed:qq_refused', 'failed'],
  [40034100, 400, 'failed:qq_refused', 'failed'],
  [40054013, 400, 'failed:qq_refused', 'failed'],
  [40034128, 400, 'failed:passive_expired', 'failed'],
  [40034006, 400, 'failed:platform_violation', 'failed'],
  [null, 500, 'uncertain:send_uncertain', 'uncertain'],
];

for (const [code, status, logged, rowState] of ANSWERS) {
  test(`QQ answers the private line with ${code ?? `HTTP ${status} and no code`}: ${logged}, and one POST in all`, async () => {
    const h = await seamStack();
    h.mock.setSendScript(() => ({ status, body: code === null ? { message: 'PLATFORM-TEXT' } : { code, message: 'PLATFORM-TEXT' } }));
    const evt = await h.send(privateEvent(h, user(1)));
    assert.deepEqual(notices(h), [logged]);
    const [row] = h.store.sendsForEvent(h.store.key(evt.messageId));
    assert.deepEqual([row.kind, row.state, row.qq_code, row.http_status], [DIRECT_KIND, rowState, code, status]);
    // The same message again, and the same sender again: no second POST.
    await h.send({ ...evt });
    h.advance(60000);
    await h.send(privateEvent(h, user(1)));
    assert.equal(h.mock.messagePosts().length, 1);
    assert.equal(h.store.q("SELECT COUNT(*) AS n FROM control WHERE key LIKE 'group_paused:%'").get().n, 0, 'no group is paused');
    const kept = JSON.stringify([h.logs, h.store.q('SELECT * FROM sends').all(), h.store.q('SELECT * FROM alerts').all()]);
    assert.ok(kept.includes(DIRECT_KIND), 'positive control: the row is in what was searched');
    assert.equal(kept.includes('PLATFORM-TEXT'), false, 'the platform\'s text is kept nowhere');
    // Positive control: with QQ answering 200 again, another sender gets the line (not on the day of a violation).
    h.mock.setSendScript(null);
    await h.send(privateEvent(h, user(2)));
    assert.equal(h.mock.messagePosts().length, code === 40034006 ? 1 : 2);
    await h.close();
  });
}

test('a connection that never opened: failed, not uncertain, and not tried again', async () => {
  const h = await seamStack();
  // The SDK's own message for a connect timeout (exit.js NOT_SENT_MESSAGES), raised before the request reaches the mock.
  const err = new Error('Network error [/v2/users/x/messages]: fetch failed | Connect Timeout Error (attempted addresses: 192.0.2.1:443, timeout: 10000ms)');
  err.httpStatus = 0;
  h.nextPostError = err;
  await h.send(privateEvent(h, user(1)));
  assert.deepEqual(notices(h), ['failed:send_not_connected']);
  assert.equal(h.mock.messagePosts().length, 0);
  h.advance(60000);
  await h.send(privateEvent(h, user(2)));
  assert.equal(h.mock.messagePosts().length, 1, 'positive control: the next sender\'s line reaches QQ');
  await h.close();
});

// A sender id that is only dots passes encodeURIComponent unchanged, and the HTTP client under the real SDK does not
// keep "." or ".." as a path segment: the POST would go to /v2/users/messages or /v2/messages. Such an id is no
// identity (ids.js usableDirectId), so nothing is sent for it at all.
test('a sender id that is only dots, or holds a slash: no request of any kind reaches QQ for it, and an ordinary sender\'s line arrives on its own path', async () => {
  const h = await seamStack();
  const posted = () => h.mock.requests.filter((r) => r.method === 'POST' && r.path.includes('messages')).map((r) => r.path);
  for (const id of ['.', '..', 'a/b']) {
    const lines = h.logs.length;
    await h.send(privateEvent(h, id));
    assert.deepEqual(h.logs.slice(lines).filter((l) => l.event === 'gate_drop' || l.event === 'dm_notice').map((l) => [l.event, l.reason]), [['gate_drop', 'no_identity']]);
    // The exit as well, handed the id directly.
    const ref = { eventKey: h.store.key(`MSG-DOTS-${id.length}`), senderKey: h.store.key(id), userId: id, messageId: `MSG-DOTS-${id.length}`, receivedAt: h.now(), msgTs: h.now() };
    assert.equal((await h.exit.sendDirectLine(ref)).reason, 'no_identity');
    assert.deepEqual(posted(), [], JSON.stringify(id));
  }
  assert.equal(h.store.q('SELECT COUNT(*) AS n FROM sends').get().n, 0);
  // Positive control: the same stack and the same check of the wire see an ordinary sender's line.
  await h.send(privateEvent(h, user(1)));
  assert.deepEqual(posted(), [`/v2/users/${user(1)}/messages`]);
  assert.deepEqual(notices(h), ['sent:null']);
  await h.close();
});
