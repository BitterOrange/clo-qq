// clo status: the memory sentence and each group's "近况" line, and groupReach, the one function that line and
// doctor's group_reach both read (decisions of 2026-12-24). Rows are written through the store, as the gate writes them.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { after, test } from 'node:test';
import { makeContext } from '../../src/cli/common.mjs';
import { GROUP_REACH_DAYS, GROUP_REACH_MIN_AT, groupReach, PLAIN_CLASSES, withJournal } from '../../src/cli/journal.mjs';
import { collectStatus, formatStatus } from '../../src/cli/status.mjs';
import { clo, dbOf, enabledConfig, fakeProvider, GROUP_ID, makeRoot, NET_GUARD, OWNER_ID, testEnv, withDb } from './_cli-helper.mjs';

const roots = [];
after(() => roots.forEach((r) => r.cleanup()));
const NOW = Date.UTC(2026, 11, 24, 6, 0, 0);
const HOUR = 3600000;
const DAY = 24 * HOUR;
const QUIET = 'FAKEGROUPOPENID0QUIET0';
const ctxOf = (root) => makeContext({ env: testEnv(root, { CLO_TEST_NODE_IMPORT: NET_GUARD }), now: () => NOW, fetch: () => { throw new Error('no network'); }, stdout: { write() {} }, stderr: { write() {} } });

function twoGroups(over = {}) {
  const cfg = enabledConfig();
  cfg.qq.groups[GROUP_ID] = { ...cfg.qq.groups[GROUP_ID], nameMention: true, ...over };
  cfg.qq.allowedGroupIds.push(QUIET);
  cfg.qq.groups[QUIET] = { label: '安静群', interject: false, nameMention: false, noticeGiven: false };
  cfg.qq.owner.groupMember[QUIET] = [OWNER_ID];
  return cfg;
}
async function rootWith(label, cfg, fill = null) {
  const r = makeRoot(label, cfg);
  roots.push(r);
  assert.equal((await clo(r.root, ['model', 'refresh'], { fetch: fakeProvider().fetch })).code, 0);
  if (fill) {
    mkdirSync(dirname(dbOf(r.root)), { recursive: true });
    withDb(r.root, fill, { now: () => NOW });
  }
  return r.root;
}
let serial = 0;
// One event row as the gate leaves it. cls null: never sorted (a stale message). sent: a send row of that kind, in
// that state, last touched `sentAfter` after the message.
function addEvent(store, { group = GROUP_ID, cls, at, kind = null, sendState = 'sent', sentAfter = 5000 }) {
  serial += 1;
  const eventKey = store.key(`STATUSMESSAGE${serial}`);
  store.claimEvent({ eventKey, groupKey: store.key(group), receivedAt: at });
  if (cls) store.setClass(eventKey, cls);
  if (kind) {
    const { rows } = store.insertSendParts({ eventKey, groupKey: store.key(group), kind, parts: [{ textSha: 'x' }], now: at });
    store.markSend(rows[0].sendId, 'sending');
    if (sendState !== 'sending') store.markSend(rows[0].sendId, sendState);
    store.q('UPDATE sends SET updated_at=? WHERE event_key=?').run(at + sentAfter, eventKey);
  }
  store.transition(eventKey, 'received', cls ? 'completed' : 'stale', { reason: cls ? 'sent' : 'stale' });
}
const reachOf = (root, cfg, opts = {}) => withJournal(ctxOf(root), (db) => groupReach(db, cfg, { at: NOW, ...opts }));

test('groupReach: the newest plain message and the newest reply confirmed sent, per group, from the kept rows; null when there is none', async () => {
  const cfg = twoGroups();
  const root = await rootWith('reach-times', cfg, (store) => {
    addEvent(store, { cls: 'ordinary', at: NOW - 5 * HOUR });
    addEvent(store, { cls: 'name', at: NOW - 3 * HOUR });
    addEvent(store, { cls: 'at', at: NOW - 2 * HOUR, kind: 'reply' });
    addEvent(store, { cls: 'at', at: NOW - HOUR, kind: 'reply_url_stripped', sentAfter: 9000 });
    // Newer, and none of them a plain message or a reply that is out: an @, a reply to her, an owner command, a stale
    // message; a fixed line, a notice and a command ack that were sent; a reply whose result is not known.
    addEvent(store, { cls: 'at', at: NOW - 600000, kind: 'fixed_line' });
    addEvent(store, { cls: 'reply_bot', at: NOW - 500000, kind: 'reply', sendState: 'uncertain' });
    addEvent(store, { cls: 'command', at: NOW - 400000, kind: 'notice' });
    addEvent(store, { cls: 'command', at: NOW - 300000, kind: 'command_ack' });
    addEvent(store, { cls: null, at: NOW - 200000 });
  });
  const reach = reachOf(root, cfg);
  assert.deepEqual([...reach.keys()], [GROUP_ID, QUIET], 'every listed group, in the order of the list');
  const a = reach.get(GROUP_ID);
  assert.equal(a.lastOrdinaryAt, NOW - 3 * HOUR, 'her name is a plain message: it came with no @');
  assert.equal(a.lastAnswerAt, NOW - HOUR + 9000, 'a reply resent without its URL is a reply');
  assert.deepEqual([a.label, a.days, a.atCount, a.plainCount, a.switches, a.suspect], ['测试群', GROUP_REACH_DAYS, 3, 2, ['点名'], false]);
  assert.deepEqual(reach.get(QUIET), { label: '安静群', lastOrdinaryAt: null, lastAnswerAt: null, days: 7, atCount: 0, plainCount: 0, switches: [], suspect: false });
  assert.deepEqual([...PLAIN_CLASSES], ['ordinary', 'interject', 'name', 'name_addressed', 'followup', 'followup_addressed']);
  // Each plain class moves the time; no other class does.
  for (const [cls, counts] of [['interject', true], ['name_addressed', true], ['ordinary', true], ['name', true], ['followup', true], ['followup_addressed', true], ['at', false], ['reply_bot', false], ['command', false]]) {
    withDb(root, (store) => addEvent(store, { group: QUIET, cls, at: NOW - 1000 }), { now: () => NOW });
    assert.equal(reachOf(root, cfg).get(QUIET).lastOrdinaryAt, counts ? NOW - 1000 : null, cls);
    withDb(root, (store) => store.q('DELETE FROM events WHERE group_key=?').run(store.key(QUIET)), { now: () => NOW });
  }
});

test('groupReach.suspect: a switch that needs plain messages is on, at least 3 real @ in the period and no plain message; the period is 7 days or the event retention when shorter', async () => {
  const cfg = twoGroups();
  const root = await rootWith('reach-suspect', cfg, (store) => {
    for (let i = 0; i < GROUP_REACH_MIN_AT; i += 1) addEvent(store, { cls: 'at', at: NOW - 5 * DAY - i * 1000 });
    for (let i = 0; i < 6; i += 1) addEvent(store, { group: QUIET, cls: 'at', at: NOW - HOUR - i * 1000 });
    addEvent(store, { cls: 'ordinary', at: NOW - 8 * DAY });
  });
  const got = (c = cfg, opts = {}) => {
    const r = reachOf(root, c, opts).get(GROUP_ID);
    return [r.suspect, r.days, r.atCount, r.plainCount];
  };
  assert.deepEqual(got(), [true, 7, 3, 0], 'positive: 3 real @ and nothing plain in 7 days (the plain message of 8 days ago is outside)');
  assert.equal(reachOf(root, cfg).get(GROUP_ID).lastOrdinaryAt, NOW - 8 * DAY, 'the last plain message is still shown, from the kept rows');
  assert.equal(reachOf(root, cfg).get(QUIET).suspect, false, 'no switch on: 6 real @ and nothing plain says nothing');
  assert.deepEqual(got(twoGroups({ nameMention: false })), [false, 7, 3, 0], 'the same rows with the switch off');
  assert.deepEqual(got(twoGroups({ nameMention: false, interject: true })), [true, 7, 3, 0], 'interjection needs plain messages too');
  assert.deepEqual(got(twoGroups({ nameMention: false, followUp: true })), [true, 7, 3, 0], 'so does the follow-up');
  assert.deepEqual(reachOf(root, twoGroups({ followUp: true })).get(GROUP_ID).switches, ['点名', '追问']);
  assert.deepEqual(got(cfg, { eventDays: 3 }), [false, 3, 0, 0], 'rows are kept 3 days: the period is 3 days, and the @ of 5 days ago are outside');
  assert.deepEqual(got(cfg, { eventDays: 30 }), [true, 7, 3, 0], 'never more than 7 days');
  withDb(root, (store) => store.q('DELETE FROM events WHERE rowid IN (SELECT rowid FROM events WHERE cls=\'at\' AND group_key=? LIMIT 1)').run(store.key(GROUP_ID)), { now: () => NOW });
  assert.deepEqual(got(), [false, 7, 2, 0], 'two real @ are too few to say anything');
  withDb(root, (store) => {
    addEvent(store, { cls: 'at', at: NOW - DAY });
    addEvent(store, { cls: 'name', at: NOW - DAY });
  }, { now: () => NOW });
  assert.deepEqual(got(), [false, 7, 3, 1], 'one plain message in the period: they do arrive');
});

test('clo status: one line per group with the last plain message and the last reply, the --json fields, and no line at all without a database', async () => {
  const cfg = twoGroups();
  const bare = await rootWith('status-nodb', cfg);
  const none = collectStatus(ctxOf(bare));
  assert.equal(none.groupRecordsRead, false);
  assert.doesNotMatch(formatStatus(none), /近况/, 'no database: nothing is said about the rows');
  assert.match(formatStatus(none), /^内存：可洛进程没有在运行，她的群聊记忆是空的。$/m, 'the memory sentence does not need the database');
  assert.deepEqual(none.groups.map((g) => [g.lastOrdinaryAt, g.lastAnswerAt, g.noticeText]), [[null, null, null], [null, null, null]]);

  const root = await rootWith('status-reach', cfg, (store) => {
    addEvent(store, { cls: 'ordinary', at: NOW - 3 * HOUR });
    addEvent(store, { cls: 'at', at: NOW - 2 * HOUR, kind: 'reply' });
  });
  const report = collectStatus(ctxOf(root));
  assert.equal(report.groupRecordsRead, true);
  assert.deepEqual(report.groups.map((g) => [g.label, g.lastOrdinaryAt, g.lastAnswerAt]), [['测试群', NOW - 3 * HOUR, NOW - 2 * HOUR + 5000], ['安静群', null, null]]);
  assert.equal(report.processStartedAt, null, 'no process is running');
  const text = formatStatus(report).split('\n');
  const lineAfter = (label) => text[text.findIndex((l) => l.startsWith(`群 ${label}（`)) + 1];
  assert.equal(lineAfter('测试群'), '  近况（只看还留着的记录）：最近一条普通消息（没有 @ 她、也没有回复她的）在 2026-12-24 11:00:00；她最近一次发出回复（回答或接话）在 2026-12-24 12:00:05。');
  assert.equal(lineAfter('安静群'), '  近况（只看还留着的记录）：没有普通消息（没有 @ 她、也没有回复她的）；没有她发出的回复。');
  // The two mixed forms.
  const one = (over) => formatStatus({ ...report, groups: [{ ...report.groups[0], ...over }] }).split('\n').find((l) => l.startsWith('  近况'));
  assert.equal(one({ lastAnswerAt: null }), '  近况（只看还留着的记录）：最近一条普通消息（没有 @ 她、也没有回复她的）在 2026-12-24 11:00:00；没有她发出的回复。');
  assert.equal(one({ lastOrdinaryAt: null }), '  近况（只看还留着的记录）：没有普通消息（没有 @ 她、也没有回复她的）；她最近一次发出回复（回答或接话）在 2026-12-24 12:00:05。');

  // The console command, text and --json.
  const json = JSON.parse((await clo(root, ['status', '--json'])).out);
  assert.deepEqual(json.groups.map((g) => [g.lastOrdinaryAt, g.lastAnswerAt]), [[NOW - 3 * HOUR, NOW - 2 * HOUR + 5000], [null, null]]);
  assert.equal(json.processStartedAt, null);
  assert.ok('noticeText' in json.groups[0]);
  assert.deepEqual(json.groups.map((g) => g.followUp), [false, false], 'not written in config.json is off');
  const shown = (await clo(root, ['status'])).out;
  assert.match(shown, /^ {2}近况（只看还留着的记录）：最近一条普通消息/m);
  for (const id of [GROUP_ID, QUIET, OWNER_ID]) assert.ok(!`${shown}${JSON.stringify(json)}`.includes(id), 'no raw id');
});

test('clo status: the memory sentence says when the running process started, and says so when none runs or it cannot be told', async () => {
  const root = await rootWith('status-memory', twoGroups(), () => {});
  const report = collectStatus(ctxOf(root));
  const memory = (over) => formatStatus({ ...report, ...over }).split('\n').filter((l) => l.startsWith('内存：'));
  assert.deepEqual(memory({}), ['内存：可洛进程没有在运行，她的群聊记忆是空的。'], 'no PID record');
  for (const pidState of ['gone', 'mismatch']) assert.deepEqual(memory({ pidState }), ['内存：可洛进程没有在运行，她的群聊记忆是空的。'], pidState);
  assert.deepEqual(memory({ pidState: 'running', pid: 4242, processStartedAt: Date.UTC(2026, 11, 24, 6, 5, 10) }), ['内存：可洛进程 2026-12-24 14:05:10 启动，她记得的群聊最早从那时算起（重启就清空）。'], 'Shanghai time, from the PID record');
  assert.deepEqual(memory({ pidState: 'running', pid: 4242, processStartedAt: null }), ['内存：可洛进程在运行，启动时间读不出来；她记得的群聊最早从启动时算起（重启就清空）。']);
  assert.deepEqual(memory({ pidState: 'unknown' }), ['内存：查不到可洛进程在不在运行，她记得的群聊从什么时候算起不知道。']);
  const text = formatStatus({ ...report, pidState: 'running', pid: 4242, processStartedAt: NOW }).split('\n');
  assert.match(text[text.findIndex((l) => l.startsWith('内存：')) - 1], /^可洛进程：进程 4242 在运行/, 'right after the process line');
});
