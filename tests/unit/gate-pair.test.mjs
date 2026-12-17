// clo group pair (decision of 2026-12-17): a one-use code puts a group and its owner on the list. The parse, the store's
// side, the gate's side (a group not on the list, then the same message as an owner command once it is) and the console.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { commandRoute, pairAck, pairCodeIn, parseCommand } from '../../src/clo-plugin/lib/core/commands.js';
import { PAIR_WAIT_MS } from '../../src/clo-plugin/lib/core/gate.js';
import { openStore, PAIRING_MAX_MS, PAIRING_MAX_TRIES, pairingCodeHash } from '../../src/clo-plugin/lib/core/store.js';
import { GROUP_A, makeEffective, makeHarness, MEMBER, OWNER, tempDir } from '../fixtures/inbound.mjs';
import { clo, configOf, dbOf, effectiveOf, enabledConfig, GROUP_ID, makeRoot, markRunning, OWNER_ID } from './_cli-helper.mjs';

const NEW_GROUP = 'FAKEGROUPOPENID000NEW';
const SALT = 'test-salt';
const arm = (store, code, untilMs) => store.armPairing({ label: '新群', salt: SALT, codeHash: pairingCodeHash(SALT, code), untilMs });

test('/clo pair <code> is the pair command; without a code, or with more, it is not', () => {
  assert.equal(commandRoute(parseCommand('/clo pair 123456')), 'pair');
  assert.equal(pairCodeIn('/clo pair 123456'), '123456');
  assert.equal(pairCodeIn('／CLO PAIR 123456'), '123456', 'full-width forms as for any command');
  for (const t of ['/clo pair', '/clo pair 1 2', '/clo notice', '/pair 123456', 'clo pair 123456']) assert.equal(pairCodeIn(t), null, t);
  assert.notEqual(pairAck(true, false), pairAck(false, true));
  assert.match(pairAck(true, false), /\/clo notice/, 'the paired ack says how to tell the group');
  assert.match(pairAck(false, false), /\/clo notice/);
});

test('store: a wrong code counts, the last allowed wrong try spends it, the right one is written once', () => {
  let t = 1000;
  const store = openStore(join(tempDir(), 'clo.db'), { now: () => t });
  try {
    assert.equal(store.claimPairing({ code: '123456', groupId: NEW_GROUP, memberId: OWNER, at: t }), 'none', 'no code armed');
    store.armPairing({ label: '新群', salt: SALT, codeHash: pairingCodeHash(SALT, '123456'), untilMs: t + 60 * PAIRING_MAX_MS });
    assert.equal(store.readPairing().until, t + PAIRING_MAX_MS, 'never longer than the cap');
    for (let i = 1; i < PAIRING_MAX_TRIES; i += 1) assert.equal(store.claimPairing({ code: '000000', groupId: NEW_GROUP, memberId: MEMBER, at: t }), 'wrong');
    assert.equal(store.readPairing().groupId, null, 'a wrong try writes no ID');
    assert.equal(store.claimPairing({ code: '123456', groupId: NEW_GROUP, memberId: OWNER, at: t }), 'ok', 'positive control: right before the cap');
    assert.deepEqual([store.readPairing().groupId, store.readPairing().memberId], [NEW_GROUP, OWNER]);
    assert.equal(store.claimPairing({ code: '123456', groupId: 'OTHER', memberId: MEMBER, at: t }), 'none', 'one use');
    assert.equal(store.readPairing().groupId, NEW_GROUP);

    store.armPairing({ label: '新群', salt: SALT, codeHash: pairingCodeHash(SALT, '123456'), untilMs: t + PAIRING_MAX_MS });
    assert.equal(store.readPairing().claimedAt, null, 'arming again replaces the row');
    for (let i = 1; i < PAIRING_MAX_TRIES; i += 1) store.claimPairing({ code: '000000', groupId: NEW_GROUP, memberId: MEMBER, at: t });
    assert.equal(store.claimPairing({ code: '000000', groupId: NEW_GROUP, memberId: MEMBER, at: t }), 'spent');
    assert.equal(store.readPairing(), null);
    assert.equal(store.claimPairing({ code: '123456', groupId: NEW_GROUP, memberId: OWNER, at: t }), 'none', 'a spent code is gone');

    store.armPairing({ label: '新群', salt: SALT, codeHash: pairingCodeHash(SALT, '123456'), untilMs: t + 1000 });
    assert.equal(store.claimPairing({ code: '123456', groupId: NEW_GROUP, memberId: OWNER, at: t + 1000 }), 'expired');
    assert.equal(store.readPairing(), null);

    store.armPairing({ label: '新群', salt: SALT, codeHash: pairingCodeHash(SALT, '123456'), untilMs: t + 1000 });
    store.claimPairing({ code: '123456', groupId: NEW_GROUP, memberId: OWNER, at: t });
    store.janitor(t + 1000 + PAIRING_MAX_MS - 1, { eventDays: 14, sendDays: 14, reservationDays: 90 });
    assert.notEqual(store.readPairing(), null, 'positive control: kept while its console may still read it');
    t += 1000 + PAIRING_MAX_MS + 1;
    store.janitor(t, { eventDays: 14, sendDays: 14, reservationDays: 90 });
    assert.equal(store.readPairing(), null, 'a row a killed console left goes, raw IDs and all');
  } finally {
    store.close();
  }
});

const pairEvent = (h, text, over = {}) => h.event({ conversationId: NEW_GROUP, senderId: OWNER, isRealAt: true, text, ...over });
const withNewGroup = (owners = [OWNER]) => {
  const eff = makeEffective();
  eff.qq.groups[NEW_GROUP] = { ...eff.qq.groups[GROUP_A], label: '新群', noticeGiven: false, interject: false, nameMention: false, ownerMemberIds: owners };
  return eff;
};

test('gate: in a group not on the list only a real @ with /clo pair reaches the store, and nothing is sent', async () => {
  const h = makeHarness();
  arm(h.store, '123456', h.now() + PAIRING_MAX_MS);
  await h.send(pairEvent(h, '/clo pair 123456', { isRealAt: false }));
  assert.equal(h.store.readPairing().claimedAt, null, 'not a real @: no try');
  await h.send(pairEvent(h, '大家好'));
  await h.send(pairEvent(h, '/clo pair 654321'));
  assert.equal(h.store.readPairing().tries, 1, 'a wrong code counts');
  await h.send(pairEvent(h, '/clo pair 123456', { timestampMs: h.now() - 10 * 60000 }));
  assert.equal(h.store.readPairing().claimedAt, null, 'a stale message is no try');
  assert.equal(h.exit.acks.length + h.exit.finished.length + h.exit.fixed.length, 0, 'nothing goes to a group off the list');
  const ok = await h.send(pairEvent(h, '/clo pair 123456'));
  assert.deepEqual([h.store.readPairing().groupId, h.store.readPairing().memberId], [NEW_GROUP, OWNER], 'positive control');
  assert.equal(h.row(ok), null, 'no event row while off the list');
  assert.ok(h.logs.filter((l) => l.event === 'pair_attempt').every((l) => !JSON.stringify(l).includes(NEW_GROUP)), 'no raw ID in the log');

  // The console adds the group and its owner; the bot sees it and answers the same message as an owner command.
  h.eff.current = withNewGroup();
  h.advance(1000);
  await h.gate.idle();
  assert.equal(h.state(ok), 'completed:cmd_owner');
  assert.deepEqual(h.exit.acks.map((a) => a.ackText), [pairAck(true, false)]);
  assert.equal(h.exit.acks[0].ref.messageId, ok.messageId, 'a passive reply to the code');
  await h.close();
});

test('gate: a claimed code the console never finishes gives up after PAIR_WAIT_MS; an owner added late does not count', async () => {
  const h = makeHarness();
  arm(h.store, '123456', h.now() + PAIRING_MAX_MS);
  await h.send(pairEvent(h, '/clo pair 123456'));
  h.eff.current = withNewGroup([]);
  h.advance(PAIR_WAIT_MS + 1000);
  await h.gate.idle();
  h.eff.current = withNewGroup();
  h.advance(5000);
  await h.gate.idle();
  assert.equal(h.exit.acks.length, 0);
  assert.equal(h.logs.filter((l) => l.event === 'pair_unconfirmed').length, 1);
  await h.close();
});

test('gate: /clo pair in a listed group: the owner gets a fixed ack, a member nothing', async () => {
  const h = makeHarness();
  const m = await h.send(h.event({ text: '/clo pair 123456', senderId: MEMBER, isRealAt: true }));
  assert.equal(h.state(m), 'ignored:cmd_non_owner');
  const o = await h.send(h.event({ text: '/clo pair 123456', senderId: OWNER, isRealAt: true }));
  assert.equal(h.state(o), 'completed:cmd_owner');
  assert.deepEqual(h.exit.acks.map((a) => a.ackText), [pairAck(false, true)]);
  await h.close();
});

// --- the console ---

const roots = [];
after(() => roots.forEach((r) => r.cleanup()));
// QQ on, no group yet.
const freshRoot = (label) => {
  const cfg = enabledConfig();
  cfg.qq.allowedGroupIds = [];
  cfg.qq.groups = {};
  cfg.qq.owner.groupMember = {};
  const r = makeRoot(label, cfg);
  roots.push(r);
  return r.root;
};
// What the bot writes for a right code, done here by hand (the code itself is only in the console's output).
const claimByHand = (root, groupId = GROUP_ID, memberId = OWNER_ID) => {
  const db = new DatabaseSync(dbOf(root));
  try {
    return db.prepare('UPDATE pairing SET group_id=?, member_id=?, claimed_at=? WHERE slot=1 AND claimed_at IS NULL').run(groupId, memberId, Date.now()).changes;
  } finally {
    db.close();
  }
};

test('clo group pair: refused without a fresh heartbeat; with one, the claimed group and owner are added and the row goes', async () => {
  const r = freshRoot('pair');
  const cold = await clo(r, ['group', 'pair', '新群']);
  assert.equal(cold.code, 1);
  assert.match(cold.err, /心跳/);
  markRunning(r);
  let claimed = 0;
  const run = await clo(r, ['group', 'pair', '新群', '--minutes', '3'], { hooks: { sleep: async () => { claimed += claimByHand(r); } } });
  assert.equal(run.code, 0, run.err);
  assert.equal(claimed, 1);
  assert.match(run.out, /配对码：\d{6}/);
  assert.match(run.out, /\/clo pair \d{6}/);
  assert.match(run.out, /\/clo notice/, 'says how to tell the group');
  assert.ok(!run.out.includes(GROUP_ID) && !run.out.includes(OWNER_ID), 'IDs masked');
  const cfg = configOf(r);
  assert.deepEqual(cfg.qq.allowedGroupIds, [GROUP_ID]);
  assert.equal(cfg.qq.groups[GROUP_ID].label, '新群');
  assert.equal(cfg.qq.groups[GROUP_ID].noticeGiven, false);
  assert.deepEqual(cfg.qq.owner.groupMember[GROUP_ID], [OWNER_ID]);
  assert.deepEqual(effectiveOf(r).qq.groups[GROUP_ID].ownerMemberIds, [OWNER_ID], 'applied');
  const db = new DatabaseSync(dbOf(r));
  try {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pairing').get().n, 0, 'the raw IDs do not stay');
  } finally {
    db.close();
  }
});

test('clo group pair: a taken name, a bad --minutes, a code nobody sends, a group already listed', async () => {
  const r = freshRoot('pair-refusals');
  markRunning(r);
  assert.equal((await clo(r, ['group', 'pair', '新群', '--minutes', '11'])).code, 1);
  assert.equal((await clo(r, ['group', 'pair', 'a b'])).code, 1);
  let t = Date.now();
  const expired = await clo(r, ['group', 'pair', '新群', '--minutes', '1'], { now: () => t, hooks: { sleep: async () => { t += 30000; } } });
  assert.equal(expired.code, 1);
  assert.match(expired.out, /作废/);
  assert.deepEqual(configOf(r).qq.allowedGroupIds, []);

  assert.equal((await clo(r, ['group', 'add', '老群', '--id', GROUP_ID])).code, 0);
  assert.equal((await clo(r, ['group', 'pair', '老群'])).code, 1, 'a label in use');
  const listed = await clo(r, ['group', 'pair', '新群'], { hooks: { sleep: async () => { claimByHand(r); } } });
  assert.equal(listed.code, 1);
  assert.match(listed.err, /已经在名单里/);
  assert.deepEqual(configOf(r).qq.allowedGroupIds, [GROUP_ID], 'config unchanged');
  assert.equal(configOf(r).qq.owner?.groupMember?.[GROUP_ID], undefined);
});
