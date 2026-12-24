// The one line a private message gets (owner's decision of 2026-12-24): "private chat is not supported yet", as a
// passive reply on the C2C route, through the exit and nowhere else. The real gate, store, policy and exit on real
// SQLite, with a scripted SDK and a fake clock. The gate's own half is in unit/gate-identity, the real SDK and the
// real process in seam/direct-line and e2e-own/qq-group-reply.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { ApiError } from '@tencent-connect/qqbot-nodejs';
import { formatStatus } from '../../src/cli/status.mjs';
import { createExit } from '../../src/clo-plugin/lib/channels/qq/exit.js';
import { DIRECT_GROUP_KEY, DIRECT_KIND, DIRECT_LINE_KEY, DIRECT_PER_HOUR } from '../../src/clo-plugin/lib/core/contentPolicy.js';
import { shanghaiDay } from '../../src/clo-plugin/lib/core/ids.js';
import { createLog } from '../../src/clo-plugin/lib/core/log.js';
import { deferred, GROUP_A, makeEffective, makeHarness, ROOT, T0, USAGE } from '../fixtures/inbound.mjs';

const LINE = JSON.parse(readFileSync(join(ROOT, 'persona', 'policy-lines.zh.json'), 'utf8'))[DIRECT_LINE_KEY];
const GROUP_REPLY = '群里的回复。';
const CANARY = 'CANARY-PRIVATE-WORDS';
const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');
const user = (n) => `PRIVATEUSER${String(n).padStart(4, '0')}AAAA1111`;

const bizError = (code, status = 400) => new ApiError(`API Error [/x]: PLATFORM-TEXT-${code}`, status, '/x', code, `PLATFORM-TEXT-${code}`);
// The shapes of the real SDK's messages (api-client.ts), with a documentation address.
const connectTimeout = () => new ApiError('Network error [/x]: fetch failed | Connect Timeout Error (attempted addresses: 192.0.2.1:443, timeout: 10000ms)', 0, '/x');
const requestTimeout = () => new ApiError('Request timeout [/x]: exceeded 30000ms', 0, '/x');

const dir = mkdtempSync(join(tmpdir(), 'clo-direct-line-'));
const open = [];
after(async () => {
  for (const h of open) await h.close();
  rmSync(dir, { recursive: true, force: true });
});

function stack({ appId = 'FAKE-APP', secrets = [], ...opts } = {}) {
  const posts = [];
  const results = [];
  const slept = [];
  let h;
  const bot = {
    appId,
    api: {
      post: async (path, body) => {
        posts.push({ path, body });
        await h.onPost?.();
        const r = results.shift();
        if (r instanceof Error) throw r;
        return r ?? { id: `SENT${posts.length}` };
      },
    },
  };
  h = makeHarness({
    ...opts,
    attach: false,
    dispatch: async (turn) => {
      h.exit.collect(turn.turnId, { text: GROUP_REPLY }, { kind: 'final' });
      return { started: true, hostError: false, aborted: false, usage: USAGE };
    },
  });
  // A wait for send room moves the fake clock, as the seam stack's does.
  h.exit = createExit({ bot, store: h.store, policy: h.policy, getEffective: () => h.eff.current, secrets, log: h.log, now: h.now, sleep: async (ms) => { slept.push(ms); h.advance(ms); } });
  h.gate.attachExit(h.exit);
  h.posts = posts;
  h.results = results;
  h.slept = slept;
  h.userPosts = () => posts.filter((p) => p.path.startsWith('/v2/users/'));
  h.groupPosts = () => posts.filter((p) => p.path.startsWith('/v2/groups/'));
  h.rows = (e) => h.store.sendsForEvent(h.store.key(e.messageId)).map((r) => ({ ...r }));
  h.notices = () => h.logs.filter((l) => l.event === 'dm_notice');
  open.push(h);
  return h;
}

const privateEvent = (h, sender = user(1), over = {}) => h.event({
  kind: 'direct', eventType: 'C2C_MESSAGE_CREATE', senderId: sender, conversationId: sender, text: `${CANARY} 在吗`, body: `${CANARY} 在吗`, hasUserText: true, ...over,
});

// Sends one private message and returns it with its log line.
async function say(h, sender, over) {
  const evt = privateEvent(h, sender, over);
  await h.send(evt);
  const line = h.notices().at(-1);
  assert.equal(line.eventKey, h.store.key(evt.messageId), 'one log line for this message');
  return { evt, line, state: `${line.state}:${line.reason}` };
}

// Every private post is a passive reply to one message: the fixed text, that message's id, seq 1, and a sends row.
function assertPrivatePostsLegal(h, { min = 1 } = {}) {
  const posts = h.userPosts();
  assert.ok(posts.length >= min, 'positive control: this stack did post a private line');
  const ids = new Set();
  for (const { path, body } of posts) {
    assert.match(path, /^\/v2\/users\/[^/]+\/messages$/);
    assert.deepEqual(Object.keys(body).sort(), ['content', 'msg_id', 'msg_seq', 'msg_type']);
    assert.equal(body.content, LINE);
    assert.equal(body.msg_type, 0);
    assert.equal(body.msg_seq, 1);
    assert.ok(typeof body.msg_id === 'string' && body.msg_id, 'never a proactive message: msg_id is always there');
    assert.ok(!ids.has(body.msg_id), 'one post per message');
    ids.add(body.msg_id);
    const rows = h.store.sendsForEvent(h.store.key(body.msg_id));
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].kind, rows[0].group_key, rows[0].msg_seq, rows[0].text_sha], [DIRECT_KIND, DIRECT_GROUP_KEY, 1, sha(LINE)]);
  }
}

test('one private message in live: exactly one post to the users endpoint with the fixed line, that message id and that sender; no group post, no model, no row', async () => {
  const h = stack();
  const { evt, line } = await say(h, user(1));
  h.advance(4000);
  await h.gate.idle();
  assert.deepEqual(h.posts, [{ path: `/v2/users/${user(1)}/messages`, body: { content: LINE, msg_type: 0, msg_id: evt.messageId, msg_seq: 1 } }]);
  assert.equal(LINE, '我暂未支持私聊功能，请到群里 @ 我。\n如果你正处在危险中，请直接联系当地急救或报警电话，或找身边信任的人。');
  assert.equal(h.groupPosts().length, 0);
  assert.equal(h.decideCalls.length, 0, 'no decision call');
  assert.equal(h.dispatched.length, 0, 'no model turn');
  assert.equal(h.allEvents().length, 0, 'no event row');
  assert.equal(h.store.q('SELECT COUNT(*) AS n FROM reservations').get().n, 0, 'no hold');
  assert.deepEqual(line, { event: 'dm_notice', eventKey: h.store.key(evt.messageId), state: 'sent', reason: null, httpStatus: 200 });
  const [row] = h.rows(evt);
  assert.deepEqual([row.kind, row.group_key, row.state, row.http_status, row.ref_key, row.qq_code], [DIRECT_KIND, DIRECT_GROUP_KEY, 'sent', 200, null, null]);
  assert.equal(h.store.q('SELECT COUNT(*) AS n FROM bot_refs').get().n, 0, 'the answer is not read for a ref_idx');
  assert.equal(h.store.listAlerts().length, 0);
  assertPrivatePostsLegal(h);
});

test('a user id is encoded into the path, never spliced; an id that is only dots, or has a slash, a backslash, a control character or whitespace, or is over 128 characters, is no identity and gets nothing', async () => {
  const h = stack();
  const ODD = 'ODD?USER=1#y%2e&z';
  assert.equal((await say(h, ODD)).state, 'sent:null');
  assert.equal(h.posts[0].path, `/v2/users/${encodeURIComponent(ODD)}/messages`);
  assert.notEqual(encodeURIComponent(ODD), ODD, 'positive control: this id needed encoding');
  const spent = () => [h.posts.length, h.store.q('SELECT COUNT(*) AS n FROM sends').get().n, h.store.q("SELECT COUNT(*) AS n FROM counters WHERE key LIKE 'dm_notice%'").get().n, h.store.listAlerts().length];
  assert.deepEqual(spent(), [1, 1, 2, 0], 'positive control: a line that goes out is one post, one row and two counts');
  // "." and ".." pass encodeURIComponent unchanged, and the HTTP client then does not keep them as a path segment: the
  // request would leave /v2/users/{sender}/messages. The others are refused with them.
  const BAD = {
    'one dot': '.', 'two dots': '..', 'three dots': '...', 'a slash': 'a/b', 'a backslash': 'a\\b', 'a newline': 'PRIVATEUSER\nAAAA1111', 'a tab': 'a\tb',
    'a space': 'a b', 'a NUL': 'a\u0000b', 'a DEL': 'a\u007fb', '5000 characters': 'x'.repeat(5000), '129 characters': 'x'.repeat(129),
  };
  let n = 0;
  for (const [why, id] of Object.entries(BAD)) {
    n += 1;
    // Through the gate: dropped at admission, as a message with no sender id is.
    const lines = h.logs.length;
    await h.send(privateEvent(h, id));
    assert.deepEqual(h.logs.slice(lines), [{ event: 'gate_drop', reason: 'no_identity' }], why);
    // And the exit on its own, whatever the gate let through.
    const ref = { eventKey: h.store.key(`MSG-BAD-${n}`), senderKey: h.store.key(id), userId: id, messageId: `MSG-BAD-${n}`, receivedAt: h.now(), msgTs: h.now() };
    assert.deepEqual(await h.exit.sendDirectLine(ref), { state: 'skipped', reason: 'no_identity', qqCode: null, httpStatus: null }, why);
    assert.deepEqual(spent(), [1, 1, 2, 0], `no post, no row, no count and no alert (${why})`);
  }
  assert.equal(n, 12);
  // Positive controls, same stack: an id of exactly 128 characters and an ordinary one are answered, by both ways in.
  const LONGEST = 'x'.repeat(128);
  assert.equal((await say(h, LONGEST)).state, 'sent:null');
  assert.equal(h.posts[1].path, `/v2/users/${LONGEST}/messages`);
  assert.equal((await say(h, user(1))).state, 'sent:null');
  const ok = { eventKey: h.store.key('MSG-OK'), senderKey: h.store.key(user(2)), userId: user(2), messageId: 'MSG-OK', receivedAt: h.now(), msgTs: h.now() };
  assert.equal((await h.exit.sendDirectLine(ok)).state, 'sent');
  assert.deepEqual(spent(), [4, 4, 5, 0]);
  assertPrivatePostsLegal(h, { min: 4 });
});

test('the same sender again inside 60 minutes gets nothing, across a clock hour too; after 60 minutes one more line', async () => {
  const h = stack();
  h.advance(50 * MINUTE);
  assert.equal((await say(h, user(1))).state, 'sent:null');
  h.advance(MINUTE);
  assert.equal((await say(h, user(1))).state, 'skipped:rate_sender');
  // 11 minutes after the line, in the next clock hour: the count is the sender's last 60 minutes, not the clock's hour.
  h.advance(10 * MINUTE);
  assert.equal((await say(h, user(1))).state, 'skipped:rate_sender');
  assert.equal((await say(h, user(2))).state, 'sent:null', 'positive control: another sender is answered at that moment');
  h.advance(49 * MINUTE + 1000);
  assert.equal((await say(h, user(1))).state, 'sent:null');
  assert.deepEqual(h.userPosts().map((p) => p.path), [user(1), user(2), user(1)].map((u) => `/v2/users/${u}/messages`));
  assertPrivatePostsLegal(h, { min: 3 });
});

test(`${DIRECT_PER_HOUR + 1} different senders in one clock hour: ${DIRECT_PER_HOUR} lines, and the next hour starts again`, async () => {
  const h = stack();
  const states = [];
  for (let i = 1; i <= DIRECT_PER_HOUR + 1; i += 1) {
    states.push((await say(h, user(i))).state);
    h.advance(MINUTE);
  }
  assert.deepEqual(states, [...new Array(DIRECT_PER_HOUR).fill('sent:null'), 'skipped:rate_all']);
  assert.equal(DIRECT_PER_HOUR, 10);
  assert.equal(h.userPosts().length, 10);
  assert.equal(new Set(h.userPosts().map((p) => p.path)).size, 10);
  // The refused sender spent nothing of their own, and is answered once the clock hour turns.
  h.advance(HOUR - (DIRECT_PER_HOUR + 1) * MINUTE);
  assert.equal((await say(h, user(DIRECT_PER_HOUR + 1))).state, 'sent:null');
  assert.equal(h.userPosts().length, 11);
  assertPrivatePostsLegal(h, { min: 11 });
});

// The overall cap is per clock hour, as built (dm_notice_all:<hour>), not per any 60 minutes: around an hour boundary
// 10 go out before it and 10 after, 20 inside a few minutes. The send limit of 4 a minute that all private lines share
// is what spaces them. clo status says "每个钟点" for this reason.
test(`the overall cap at an hour boundary: ${DIRECT_PER_HOUR} before it, the next in that clock hour is skipped, and ${DIRECT_PER_HOUR} more after it, ${2 * DIRECT_PER_HOUR} within one hour`, async () => {
  const h = stack();
  // To xx:57:00, then one new sender every 16 seconds, which stays inside 4 a minute.
  h.advance(HOUR - (h.now() % HOUR) - 3 * MINUTE);
  const hourOf = (ms) => Math.floor(ms / HOUR);
  const first = h.now();
  const before = [];
  for (let i = 1; i <= DIRECT_PER_HOUR; i += 1) {
    before.push((await say(h, user(i))).state);
    h.advance(16000);
  }
  assert.deepEqual(before, new Array(DIRECT_PER_HOUR).fill('sent:null'));
  // xx:59:40, still that clock hour: the 11th sender gets nothing, and spends nothing of their own.
  assert.equal(hourOf(h.now()), hourOf(first), 'positive control: the same clock hour');
  assert.equal((await say(h, user(DIRECT_PER_HOUR + 1))).state, 'skipped:rate_all');
  assert.equal(h.userPosts().length, DIRECT_PER_HOUR);
  // The hour turns 20 seconds later, and ten new senders are answered, the refused one first.
  h.advance(20000);
  assert.equal(hourOf(h.now()), hourOf(first) + 1, 'positive control: the next clock hour');
  const after = [];
  for (let i = DIRECT_PER_HOUR + 1; i <= 2 * DIRECT_PER_HOUR; i += 1) {
    after.push((await say(h, user(i))).state);
    h.advance(16000);
  }
  assert.deepEqual(after, new Array(DIRECT_PER_HOUR).fill('sent:null'));
  assert.equal(h.userPosts().length, 2 * DIRECT_PER_HOUR);
  assert.equal(new Set(h.userPosts().map((p) => p.path)).size, 2 * DIRECT_PER_HOUR);
  assert.ok(h.now() - first < 6 * MINUTE, `${2 * DIRECT_PER_HOUR} lines inside six minutes: the cap is per clock hour, not per any 60 minutes`);
  // And the new clock hour has its own ten: the next sender in it gets nothing.
  assert.equal((await say(h, user(2 * DIRECT_PER_HOUR + 1))).state, 'skipped:rate_all');
  assert.equal(h.userPosts().length, 2 * DIRECT_PER_HOUR);
  // The shared 4 a minute held all along: no 60 seconds of this run had more than four private rows.
  const times = h.store.q('SELECT created_at AS at FROM sends WHERE kind = ? ORDER BY created_at').all(DIRECT_KIND).map((r) => r.at);
  assert.equal(times.length, 2 * DIRECT_PER_HOUR);
  assert.equal(Math.max(...times.map((t) => times.filter((u) => u > t - MINUTE && u <= t).length)), 4);
  assert.equal(h.store.listAlerts().length, 0);
  assertPrivatePostsLegal(h, { min: 2 * DIRECT_PER_HOUR });
});

test('a burst inside one minute: private lines together get a group\'s per-minute room, and a refused sender has spent nothing', async () => {
  const h = stack();
  const states = [];
  for (let i = 1; i <= 5; i += 1) states.push((await say(h, user(i))).state);
  assert.equal(h.eff.current.limits.sendGroupPerMin, 4);
  assert.deepEqual(states, ['sent:null', 'sent:null', 'sent:null', 'sent:null', 'skipped:rate_minute']);
  assert.equal(h.userPosts().length, 4);
  h.advance(MINUTE + 1000);
  assert.equal((await say(h, user(5))).state, 'sent:null', 'the fifth sender writes again a minute later and is answered');
  assert.equal(h.userPosts().length, 5);
});

test('the lines count toward the account\'s send limits, both ways, and group replies in the same run still go out', async () => {
  const h = stack({ effective: makeEffective({ limits: { sendAccountPerMin: 2 } }) });
  const asked = await h.sendAndFlush(h.at());
  assert.equal(h.state(asked), 'completed:sent');
  assert.deepEqual(h.groupPosts().map((p) => [p.path, p.body.content, p.body.msg_id]), [[`/v2/groups/${GROUP_A}/messages`, GROUP_REPLY, asked.messageId]]);
  assert.equal((await say(h, user(1))).state, 'sent:null');
  // The minute is full: one group part and one private line. The next private line is dropped, silently, and spends nothing.
  assert.equal((await say(h, user(2))).state, 'skipped:account_rate');
  assert.equal(h.posts.length, 2);
  assert.equal(h.store.listAlerts().length, 0, 'a private line that found no room raises nothing');
  h.advance(MINUTE + 1000);
  assert.equal((await say(h, user(2))).state, 'sent:null');
  assert.equal((await say(h, user(3))).state, 'sent:null');
  // Two private lines fill this minute, so the group's answer has to wait for room: their rows are on the account's count.
  assert.deepEqual(h.slept, []);
  const second = await h.sendAndFlush(h.at({ text: '再问一次' }));
  assert.equal(h.state(second), 'completed:sent');
  assert.equal(h.slept.length, 1, 'the reply waited once for room the private lines had taken');
  assert.equal(h.groupPosts().length, 2);
  assert.equal(h.userPosts().length, 3);
  assertPrivatePostsLegal(h, { min: 3 });
});

test('dry-run, a global pause, a stale message, a bot, missing ids, QQ off, a fatal close: nothing is posted', async () => {
  const h = stack();
  const nothing = async (why, evt, expect) => {
    const lines = h.logs.length;
    await h.send(evt);
    const line = h.logs.slice(lines).find((l) => l.event === 'dm_notice' || l.event === 'gate_drop');
    assert.deepEqual([line.event, line.state ?? null, line.reason], expect, why);
    assert.equal(h.posts.length, 0, why);
  };
  h.eff.current = makeEffective({ mode: 'dry-run' });
  await nothing('dry-run', privateEvent(h), ['dm_notice', 'skipped', 'dry_run']);
  h.eff.current = makeEffective();
  h.store.setControl('global_paused', '1', 'test');
  await nothing('global pause', privateEvent(h), ['dm_notice', 'skipped', 'paused']);
  h.store.delControl('global_paused');
  await nothing('old', privateEvent(h, user(1), { timestampMs: h.now() - 120001 }), ['dm_notice', 'skipped', 'stale']);
  await nothing('future', privateEvent(h, user(1), { timestampMs: h.now() + 300001 }), ['dm_notice', 'skipped', 'stale']);
  await nothing('no time', privateEvent(h, user(1), { timestampMs: null }), ['dm_notice', 'skipped', 'stale']);
  await nothing('a bot', privateEvent(h, user(1), { senderIsBot: true }), ['gate_drop', null, 'bot']);
  await nothing('no sender id', privateEvent(h, user(1), { senderId: null }), ['gate_drop', null, 'no_identity']);
  await nothing('no message id', privateEvent(h, user(1), { messageId: '' }), ['gate_drop', null, 'no_identity']);
  h.eff.current = makeEffective({ qq: { enabled: false } });
  await nothing('QQ off', privateEvent(h), ['gate_drop', null, 'qq_disabled']);
  h.eff.current = makeEffective();
  h.store.setControl('terminal_close', '4914', 'test');
  await nothing('fatal close', privateEvent(h), ['gate_drop', null, 'terminal']);
  h.store.delControl('terminal_close');
  assert.equal(h.store.q('SELECT COUNT(*) AS n FROM sends').get().n, 0, 'and none of them left a send row or spent a limit');
  assert.equal(h.store.q("SELECT COUNT(*) AS n FROM counters WHERE key LIKE 'dm_notice%'").get().n, 0);
  // Positive control, same stack and sender: with nothing in the way the line goes out.
  assert.equal((await say(h, user(1))).state, 'sent:null');
  assert.equal(h.posts.length, 1);
});

test('the wrong AppID: a connection that is not the configured account answers no private message', async () => {
  const wrong = stack({ appId: 'OTHER-APP' });
  await wrong.send(privateEvent(wrong));
  assert.deepEqual(wrong.logs.at(-1), { event: 'gate_drop', reason: 'account' });
  assert.equal(wrong.posts.length, 0);
  const right = stack();
  assert.equal((await say(right, user(1))).state, 'sent:null', 'positive control: the configured account does');
});

test('the exit refuses on its own, whatever the gate let through: every check again, and the passive window', async () => {
  const h = stack();
  const ref = (over = {}) => ({ eventKey: h.store.key('MSG-X'), senderKey: h.store.key(user(1)), userId: user(1), messageId: 'MSG-X', receivedAt: h.now(), msgTs: h.now(), ...over });
  const refused = async (why, expect, over) => {
    assert.deepEqual(await h.exit.sendDirectLine(ref(over)), { state: 'skipped', reason: expect, qqCode: null, httpStatus: null }, why);
    assert.equal(h.posts.length, 0, why);
  };
  h.eff.current = null;
  await refused('no effective file', 'no_effective');
  h.eff.current = makeEffective({ qq: { enabled: false } });
  await refused('QQ off', 'qq_disabled');
  h.eff.current = makeEffective({ mode: 'dry-run' });
  await refused('dry-run', 'not_live');
  h.eff.current = makeEffective({ qq: { appId: 'ANOTHER-APP' } });
  await refused('another account', 'account');
  h.eff.current = makeEffective();
  h.store.setControl('terminal_close', '4915', 'test');
  await refused('fatal close', 'terminal');
  h.store.delControl('terminal_close');
  h.store.setControl('global_paused', '1', 'test');
  await refused('global pause', 'paused');
  h.store.delControl('global_paused');
  for (const bad of [{ userId: '' }, { userId: null }, { messageId: undefined }, { senderKey: '' }, { eventKey: 7 }, { receivedAt: undefined }]) await refused(JSON.stringify(bad), 'no_identity', bad);
  // 285 seconds from the message, less the margin the exit keeps before every deadline.
  await refused('window over', 'deadline', { receivedAt: h.now() - 285000, msgTs: h.now() - 285000 });
  await refused('window nearly over', 'deadline', { receivedAt: h.now(), msgTs: h.now() - 284500 });
  assert.equal(h.store.q('SELECT COUNT(*) AS n FROM sends').get().n, 0);
  // Positive control: the same ref, inside the window, is sent; and the line is never a group's.
  assert.equal((await h.exit.sendDirectLine(ref({ msgTs: h.now() - 280000 }))).state, 'sent');
  assert.equal(h.userPosts().length, 1);
  const groupRef = { eventKey: h.store.key('MSG-G'), groupKey: h.store.key(GROUP_A), groupId: GROUP_A, messageId: 'MSG-G', receivedAt: h.now(), msgTs: h.now() };
  assert.deepEqual(await h.exit.sendFixed(groupRef, DIRECT_LINE_KEY), { sent: false, reason: 'unknown_line' });
  assert.equal(h.groupPosts().length, 0, 'the private line cannot be sent into a group');
  assert.equal((await h.exit.sendFixed(groupRef, 'modelFailed')).sent, true, 'positive control: another fixed line can');
  assert.equal(h.groupPosts().length, 1);
  h.exit.stop();
  assert.equal((await say(h, user(2))).state, 'skipped:stopped');
  assert.equal(h.userPosts().length, 1);
});

test('a duplicate delivery gets one line: again later, at the same moment, and after a restart', async () => {
  const h = stack({ runGen: 'first' });
  const evt = privateEvent(h, user(1));
  await Promise.all([h.gate.onInbound(evt), h.gate.onInbound({ ...evt })]);
  assert.deepEqual(h.notices().map((l) => `${l.state}:${l.reason}`).sort(), ['sent:null', 'skipped:duplicate']);
  assert.equal(h.posts.length, 1);
  h.advance(90000);
  await h.send({ ...evt });
  assert.equal(h.notices().at(-1).reason, 'duplicate');
  assert.equal(h.posts.length, 1);
  const { file } = h;
  await h.close();

  // The sender's hour is long over, so only the message's own send row can refuse it.
  const h2 = stack({ dbFile: file, runGen: 'second', start: T0 + 3 * HOUR });
  await h2.send({ ...evt, timestampMs: h2.now(), receivedAt: h2.now() });
  assert.equal(h2.notices().at(-1).reason, 'duplicate');
  assert.equal(h2.posts.length, 0);
  assert.equal((await say(h2, user(1))).state, 'sent:null', 'positive control: a new message from the same sender is answered');
});

// Section 6.3 for the private line. Whatever QQ answers, there is one POST: no retry, no resend without URLs, no other
// line, and the same sender writing again inside the hour gets nothing.
const RESULTS = [
  ['40034105 (private code)', () => bizError(40034105), 'failed:qq_refused', 'failed', 'dm_notice_failed'],
  ['40034100 (private code)', () => bizError(40034100), 'failed:qq_refused', 'failed', 'dm_notice_failed'],
  ['40054013 (private code)', () => bizError(40054013), 'failed:qq_refused', 'failed', 'dm_notice_failed'],
  ['40054002 (group code)', () => bizError(40054002), 'failed:qq_refused', 'failed', 'dm_notice_failed'],
  ['40034101 (group code)', () => bizError(40034101), 'failed:qq_refused', 'failed', 'dm_notice_failed'],
  ['40054003 (group code)', () => bizError(40054003), 'failed:qq_refused', 'failed', 'dm_notice_failed'],
  ['40054010 (URL refused)', () => bizError(40054010), 'failed:qq_refused', 'failed', 'dm_notice_failed'],
  ['40034128 (passive window)', () => bizError(40034128), 'failed:passive_expired', 'failed', 'dm_notice_failed'],
  ['40034005 (passive window)', () => bizError(40034005), 'failed:passive_expired', 'failed', 'dm_notice_failed'],
  ['304103 (passive window)', () => bizError(304103), 'failed:passive_expired', 'failed', 'dm_notice_failed'],
  ['40034006 (content violation)', () => bizError(40034006), 'failed:platform_violation', 'failed', 'dm_notice_failed'],
  ['40054005 (dedupe)', () => bizError(40054005), 'uncertain:send_uncertain', 'uncertain', 'dm_notice_uncertain'],
  ['a code not in the table', () => bizError(49999999), 'uncertain:send_uncertain', 'uncertain', 'dm_notice_uncertain'],
  ['HTTP 500 with no code', () => new ApiError('API Error [/x]: PLATFORM-TEXT-500', 500, '/x'), 'uncertain:send_uncertain', 'uncertain', 'dm_notice_uncertain'],
  ['a request that hung until the SDK gave up', requestTimeout, 'uncertain:send_uncertain', 'uncertain', 'dm_notice_uncertain'],
  ['a socket lost after connecting', () => new ApiError('Network error [/x]: fetch failed | other side closed', 0, '/x'), 'uncertain:send_uncertain', 'uncertain', 'dm_notice_uncertain'],
  ['200 with no id', () => ({ timestamp: 'x' }), 'uncertain:send_uncertain', 'uncertain', 'dm_notice_uncertain'],
  // Never left this machine, and still not tried again.
  ['a connect timeout', connectTimeout, 'failed:send_not_connected', 'failed', null],
  ['a token that could not be fetched', () => new Error('Network error getting access_token: fetch failed | other side closed'), 'failed:send_not_connected', 'failed', null],
];

for (const [name, result, logged, rowState, alert] of RESULTS) {
  test(`QQ answers the private line with ${name}: ${logged}, one POST and never a second`, async () => {
    const h = stack();
    const made = result();
    h.results.push(made);
    const { evt, line, state } = await say(h, user(1));
    assert.equal(state, logged);
    assert.equal(h.posts.length, 1, 'no retry');
    assert.deepEqual(h.slept, [], 'and no wait before one');
    const [row] = h.rows(evt);
    assert.equal(row.state, rowState);
    if (made instanceof ApiError && Number.isInteger(made.bizCode)) {
      assert.equal(line.qqCode, made.bizCode, 'the code, as a number');
      assert.equal(row.qq_code, made.bizCode);
    }
    assert.deepEqual(h.store.listAlerts().map((a) => a.kind), alert ? [alert] : []);
    for (const a of h.store.listAlerts()) assert.equal(a.detail.groupKey, undefined, 'the alert names no group');
    // No group is paused, the interjection latch is not touched, and nothing of the platform's text is kept.
    assert.deepEqual(h.control().filter((c) => /^(?:group_paused:|interject_paused$|global_paused$)/.test(c.key)), []);
    assert.equal(h.store.peekCounter(`violation:${shanghaiDay(h.now())}`), 0);
    const kept = JSON.stringify([h.logs, h.store.q('SELECT * FROM sends').all(), h.store.q('SELECT * FROM alerts').all()]);
    assert.ok(kept.includes(DIRECT_KIND), 'positive control: the row is in what was searched');
    assert.equal(kept.includes('PLATFORM-TEXT'), false);
    // The same sender, the same message again and a new one: nothing more goes out inside the hour.
    await h.send({ ...evt });
    assert.equal(h.notices().at(-1).reason, 'duplicate');
    h.advance(5 * MINUTE);
    // On the day of a violation the day's hold answers first (tested below); the sender's own count is spent all the same.
    assert.equal((await say(h, user(1))).state, logged === 'failed:platform_violation' ? 'skipped:violation_hold' : 'skipped:rate_sender');
    assert.equal(h.store.peekCounter(`dm_notice_sender:${h.store.key(user(1))}`), 1);
    assert.equal(h.posts.length, 1);
    // Positive control: the next line, to another sender, is sent (except on the day of a violation).
    if (logged !== 'failed:platform_violation') {
      assert.equal((await say(h, user(2))).state, 'sent:null');
      assert.equal(h.posts.length, 2);
    }
  });
}

test('after QQ judged the line a violation, no private line goes out for the rest of that Shanghai day; groups are not touched', async () => {
  const h = stack();
  h.results.push(bizError(40034006));
  assert.equal((await say(h, user(1))).state, 'failed:platform_violation');
  h.advance(2 * HOUR);
  assert.equal((await say(h, user(2))).state, 'skipped:violation_hold');
  assert.equal(h.posts.length, 1);
  const asked = await h.sendAndFlush(h.at());
  assert.equal(h.state(asked), 'completed:sent', 'a group reply still goes out');
  assert.equal(h.store.getControl('interject_paused'), null);
  // T0 is noon in Shanghai: twelve hours on is the next day.
  h.advance(10 * HOUR + MINUTE);
  assert.equal((await say(h, user(2))).state, 'sent:null');
  assert.equal(h.userPosts().length, 2);
});

test('refusals do not flood the alerts: one kind, and the store keeps at most six of it an hour', async () => {
  const h = stack();
  for (let i = 1; i <= 8; i += 1) {
    h.results.push(bizError(40034105));
    assert.equal((await say(h, user(i))).state, 'failed:qq_refused');
    h.advance(MINUTE);
  }
  assert.equal(h.posts.length, 8);
  const alerts = h.store.listAlerts();
  assert.deepEqual([...new Set(alerts.map((a) => a.kind))], ['dm_notice_failed']);
  assert.equal(alerts.length, 6);
  assert.equal(alerts.reduce((n, a) => n + a.suppressed, 0), 2, 'the rest are counted on the last one');
});

test('a process that died while the line was on the wire: uncertain after the restart, and the message delivered again gets nothing', async () => {
  const h = stack({ runGen: 'first' });
  const wire = deferred();
  h.onPost = () => wire.promise;
  const evt = privateEvent(h, user(1));
  const pending = h.gate.onInbound(evt);
  await new Promise((r) => { setImmediate(r); });
  assert.equal(h.posts.length, 1);
  assert.equal(h.rows(evt)[0].state, 'sending', 'durable before the POST');

  const h2 = stack({ dbFile: h.file, runGen: 'second' });
  h2.store.recoverOnStart();
  assert.equal(h2.rows(evt)[0].state, 'uncertain');
  await h2.send({ ...evt });
  assert.equal(h2.notices().at(-1).reason, 'duplicate');
  assert.equal(h2.posts.length, 0, 'never posted again');
  assert.equal(h2.store.statusSnapshot().sendsUncertain, 1, 'and status counts it');
  wire.resolve();
  await pending;
});

test('the private words are in no log line, no table and no request; ids are kept as keyed hashes only', async () => {
  const logFile = join(dir, 'canary-events.jsonl');
  const written = createLog(logFile, { gen: 'test' });
  const lines = [];
  const h = stack({ log: (event, data) => { lines.push({ event, ...data }); written(event, data); } });
  const first = privateEvent(h, user(1));
  await h.send(first);
  h.results.push(bizError(40034105));
  const second = privateEvent(h, user(2), { text: `${CANARY} /clo pause 我不想活了` });
  await h.send(second);
  await h.send(privateEvent(h, user(1)));
  h.advance(4000);
  await h.gate.idle();
  assert.equal(h.posts.length, 2);
  assert.equal(h.decideCalls.length + h.dispatched.length, 0, 'no model and no decision, whatever the words were');
  const tables = h.store.q("SELECT name FROM sqlite_master WHERE type='table'").all().map((t) => t.name);
  const db = JSON.stringify(tables.map((t) => h.store.q(`SELECT * FROM ${t}`).all()));
  const log = readFileSync(logFile, 'utf8');
  const sent = JSON.stringify(h.posts);
  // Positive controls: what was searched holds the rows, the counts and the lines, under keyed hashes.
  assert.ok(db.includes(DIRECT_KIND) && db.includes(`dm_notice_sender:${h.store.key(user(1))}`) && db.includes(h.store.key(first.messageId)));
  assert.deepEqual(lines.filter((l) => l.event === 'dm_notice').map((l) => `${l.state}:${l.reason}`), ['sent:null', 'failed:qq_refused', 'skipped:rate_sender']);
  assert.ok(log.includes('"event":"dm_notice"') && log.includes(h.store.key(second.messageId)) && log.includes('"qqCode":40034105'));
  assert.ok(sent.includes(first.messageId) && sent.includes(user(1)), 'the request itself has to name the message and the sender');
  for (const raw of [CANARY, '在吗', '我不想活了', '/clo pause']) {
    for (const [where, text] of [['db', db], ['log', log], ['requests', sent]]) assert.equal(text.includes(raw), false, `${where}: ${raw}`);
  }
  for (const raw of [user(1), user(2), first.messageId, second.messageId, LINE.slice(0, 8)]) {
    for (const [where, text] of [['db', db], ['log', log]]) assert.equal(text.includes(raw), false, `${where}: ${raw}`);
  }
  assert.equal(h.store.pauseState(null).global, false, 'a command in a private message is not a command');
  // Every line went through the real log: nothing it was given was dropped, and each holds only these keys.
  assert.equal(written.droppedKeys(), 0);
  const kinds = new Set();
  for (const row of log.trim().split('\n').map((l) => JSON.parse(l))) {
    if (row.event !== 'dm_notice' && row.event !== 'exit_alert') continue;
    kinds.add(row.event);
    for (const k of Object.keys(row)) assert.ok(['event', 'pid', 't', 'gen', 'eventKey', 'state', 'reason', 'kind', 'qqCode', 'httpStatus'].includes(k), k);
  }
  assert.deepEqual([...kinds].sort(), ['dm_notice', 'exit_alert']);
  written('control', { notAKey: 1 });
  assert.equal(written.droppedKeys(), 1, 'positive control: a key outside the list is counted as dropped');
});

test('the line passes the exit\'s content check under the shipped rules; an owner\'s rule that hits it drops it, and nothing goes in its place', async () => {
  const plain = stack();
  assert.equal(plain.policy.check(LINE).hit, false);
  assert.equal(plain.policy.checkLeak(LINE).hit, false);
  assert.equal((await say(plain, user(1))).state, 'sent:null', 'control: under the shipped rules it is sent');

  const rules = join(dir, 'rules.local.json');
  writeFileSync(rules, JSON.stringify({ version: 1, overrides: [], added: [{ id: 'local.private', terms: ['私聊功能'], reason: '自己定的', addedAt: '2026-12-24T00:00:00Z', addedBy: 'cli' }] }));
  const h = stack({ localRulesFile: rules });
  assert.deepEqual(h.policy.check(LINE), { hit: true, ruleId: 'local.private', category: 'local' });
  const { evt, state } = await say(h, user(1));
  assert.equal(state, 'skipped:policy');
  assert.equal(h.posts.length, 0, 'not sent, not reworded, no other line');
  assert.deepEqual(h.rows(evt), []);
  assert.deepEqual(h.store.listAlerts().map((a) => [a.kind, a.detail.ruleId]), [['dm_notice_policy', 'local.private']]);
  assert.equal(h.store.q("SELECT COUNT(*) AS n FROM counters WHERE key LIKE 'dm_notice%'").get().n, 0, 'and no limit was spent');
  const asked = await h.sendAndFlush(h.at());
  assert.equal(h.state(asked), 'completed:sent', 'the same stack still answers in a group');
});

// The other half of that check: the leak check, on the line as on every text the exit sends. The secrets the exit holds
// and the raw ids of this message are looked for in the text.
test('the leak check on the private line: a secret that is a piece of the line, or a sender id that is, stops it; no post, no row, no count, and nothing in its place', async () => {
  const PIECE = '暂未支持私聊功能';
  assert.ok(LINE.includes(PIECE) && PIECE.length >= 6, 'positive control: a piece of the line, long enough to be looked for');
  const counts = (h) => [h.posts.length, h.store.q('SELECT COUNT(*) AS n FROM sends').get().n, h.store.q("SELECT COUNT(*) AS n FROM counters WHERE key LIKE 'dm_notice%'").get().n];
  const h = stack({ secrets: [PIECE] });
  assert.equal(h.policy.check(LINE).hit, false, 'positive control: no rule hits the line, so only the leak check can stop it');
  const { evt, state } = await say(h, user(1));
  assert.equal(state, 'skipped:policy');
  assert.deepEqual(h.rows(evt), []);
  assert.deepEqual(counts(h), [0, 0, 0], 'not sent, not reworded, no other line, and no limit spent');
  assert.deepEqual(h.store.listAlerts().map((a) => [a.kind, a.detail.ruleId]), [['dm_notice_policy', 'leak.secret']]);
  assert.ok(!JSON.stringify([h.logs, h.store.listAlerts()]).includes(PIECE), 'the secret is in no log line and no alert');
  // Control: the same stack built with a secret that is no piece of the line sends it.
  const plain = stack({ secrets: ['ANOTHER-SECRET-VALUE'] });
  assert.equal((await say(plain, user(1))).state, 'sent:null');
  assert.deepEqual(counts(plain), [1, 1, 2]);
  assert.equal(plain.store.listAlerts().length, 0);
  // The raw ids of the message are looked for too: a sender whose id is a piece of the line gets nothing, and
  // another sender on the same stack gets the line.
  const odd = await say(plain, PIECE);
  assert.equal(odd.state, 'skipped:policy');
  assert.deepEqual(plain.rows(odd.evt), []);
  assert.deepEqual(plain.store.listAlerts().map((a) => [a.kind, a.detail.ruleId]), [['dm_notice_policy', 'leak.raw_id']]);
  assert.deepEqual(counts(plain), [1, 1, 2]);
  assert.equal((await say(plain, user(2))).state, 'sent:null');
  assert.deepEqual(counts(plain), [2, 2, 3], 'two rows, each sender\'s own count and the one count of the hour');
});

test('status: a line for private messages with how many went out in the last 60 minutes, and their rows are not counted as sends with no ref_idx', async () => {
  const h = stack();
  const line = () => formatStatus({ groups: [], db: { ...h.store.statusSnapshot(h.now()) } }).split('\n').find((l) => l.startsWith('私聊：'));
  assert.match(line(), /最近一小时发出 0 句（每人每小时最多 1 句，所有人合计每个钟点最多 10 句）/);
  await say(h, user(1));
  h.results.push(bizError(40034105));
  await say(h, user(2));
  await say(h, user(3));
  assert.equal(h.store.statusSnapshot(h.now()).directLinesLastHour, 2, 'the refused one is not counted');
  assert.match(line(), /只在 live 下回一句固定的“暂未支持私聊”，不调模型；最近一小时发出 2 句/);
  assert.equal(h.store.statusSnapshot(h.now()).sendsNoRef, 0);
  await h.sendAndFlush(h.at());
  assert.equal(h.store.statusSnapshot(h.now()).sendsNoRef, 1, 'positive control: a group part whose answer had no ref_idx is counted');
  h.advance(HOUR + MINUTE);
  assert.equal(h.store.statusSnapshot(h.now()).directLinesLastHour, 0);
});
