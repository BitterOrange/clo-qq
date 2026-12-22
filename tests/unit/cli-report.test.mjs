// clo report: sums over the last days from clo.db and events.jsonl, as numbers only.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { logFigures, monthFigures, spread } from '../../src/cli/report.mjs';
import { clo, dbOf, enabledConfig, GROUP_ID, makeRoot, withDb, withProviders } from './_cli-helper.mjs';
import { makeXdgInstall, XDG_LINUX_ONLY } from './_xdg-helper.mjs';

const HOUR = 3600000;
const DAY = 24 * HOUR;
// 20:00 in Shanghai on 2026-12-22.
const NOW = Date.parse('2026-12-22T12:00:00Z');
const OTHER_GROUP = 'FAKEOTHERGROUP000CCC';
const shanghaiDay = (ms) => new Date(ms + 8 * HOUR).toISOString().slice(0, 10);
const cleanups = [];
after(() => cleanups.forEach((f) => f()));

const report = (root, ...args) => clo(root, ['report', ...args], { now: () => NOW });
const logOf = (root) => join(root, '.runtime', 'logs', 'events.jsonl');
const line = (event, data, t = NOW - HOUR) => `${JSON.stringify({ ...data, event, pid: 1, t, gen: 'g' })}\n`;

let serial = 0;
function addCost(store, { eventKey = null, at, category = 'reply', status = 'settled', actual = null, held = 900000 }) {
  serial += 1;
  store.q(`INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, event_key, run_gen, created_at) VALUES (?, ?, ?, 'addressed', ?, ?, ?, ?, ?, 'g', ?)`)
    .run(`r${serial}`, shanghaiDay(at), new Date(at).toISOString().slice(0, 10), category, held, actual, status, eventKey, at);
}
function addEvent(store, id, { at, group = GROUP_ID, cls, state = 'completed', reason = 'sent', answeredAfter = null, costs = [] }) {
  const eventKey = store.key(id);
  store.claimEvent({ eventKey, groupKey: store.key(group), receivedAt: at });
  if (cls) store.setClass(eventKey, cls);
  if (answeredAfter !== null) {
    const { rows } = store.insertSendParts({ eventKey, groupKey: store.key(group), kind: 'reply', parts: [{ textSha: 'x' }], now: at });
    store.markSend(rows[0].sendId, 'sending');
    store.markSend(rows[0].sendId, 'sent');
    store.q('UPDATE sends SET updated_at=? WHERE event_key=?').run(at + answeredAfter, eventKey);
  }
  for (const c of costs) addCost(store, { eventKey, at, ...c });
  store.transition(eventKey, 'received', state, { reason });
  return eventKey;
}
function rootWith(label, fill, config = enabledConfig()) {
  const r = makeRoot(label, config);
  cleanups.push(r.cleanup);
  mkdirSync(dirname(dbOf(r.root)), { recursive: true });
  mkdirSync(dirname(logOf(r.root)), { recursive: true });
  withDb(r.root, fill, { now: () => NOW });
  return r.root;
}

test('costs by use, group, kind and day; answers, and what went unanswered', async () => {
  const root = rootWith('report-sums', (store) => {
    addEvent(store, 'M1', { at: NOW - HOUR, cls: 'at', answeredAfter: 10000, costs: [{ actual: 20000 }, { category: 'search', actual: 10000 }] });
    addEvent(store, 'M2', { at: NOW - DAY, cls: 'name_addressed', answeredAfter: 20000, costs: [{ category: 'decision', actual: 10000 }] });
    addEvent(store, 'M3', { at: NOW - DAY, group: OTHER_GROUP, cls: 'at', state: 'failed', reason: 'host_error', costs: [{ status: 'unsettled', held: 60000 }, { status: 'released' }] });
    addEvent(store, 'M4', { at: NOW - 2 * HOUR, cls: 'reply_bot', state: 'skipped', reason: 'sender_rate' });
    addEvent(store, 'M5', { at: NOW - 3 * HOUR, cls: 'at', state: 'skipped', reason: 'sender_rate' });
    addEvent(store, 'M6', { at: NOW - 3 * HOUR, cls: 'ordinary', state: 'skipped', reason: 'cooldown' });
    // Before the period: counted nowhere.
    addEvent(store, 'M7', { at: NOW - 5 * DAY, cls: 'at', answeredAfter: 90000, costs: [{ actual: 7777777 }] });
    addCost(store, { at: NOW, category: 'unattributed', actual: 5000 });
    store.addAlert('send_rate', { eventKey: 'x' });
    store.addAlert('crisis_refused', { eventKey: 'x' });
  });
  const { code, out, err } = await report(root, '--days', '2');
  assert.equal(code, 0, err);
  for (const want of ['2026-12-21 到 2026-12-22', '花费：共 $0.1050，其中 $0.0600 是预留', '回复  $0.0800  76.2%', '搜索  $0.0100', '判定  $0.0100', '其他  $0.0050',
    '测试群  $0.0400', '不在名单的群', '@ 她  $0.0900', '叫名字  $0.0100', '对不上消息的', '2026-12-21  $0.0700', '2026-12-22  $0.0350',
    '收到 6 条消息，回复了 2 条（', '花费平均 $0.0200，九成在 $0.0300 以内；从收到到发出平均 15.0 秒，九成在 20.0 秒以内',
    '叫名字：3 条', '2 条  这个人这个钟点的回答次数用完了', '1 条  模型接口出错', '1 次  到了发送上限', '1 次  有消息没能照顾到', '没有日志文件']) assert.ok(out.includes(want), `${want}\n${out}`);
  assert.doesNotMatch(out, /主模型用量|7\.77|cooldown|冷却|crisis|代码|undefined|NaN/);
  for (const raw of [GROUP_ID, OTHER_GROUP, root]) assert.ok(!out.includes(raw));
  // The same rows with the old one inside the period.
  assert.match((await report(root)).out, /花费：共 \$7\.8828/);
});

test('--days follows the retention, and says what is not there', async () => {
  const root = rootWith('report-days', (store) => addEvent(store, 'M1', { at: NOW - DAY, cls: 'at', answeredAfter: 1000 }));
  assert.match((await report(root, '--days', '14')).out, /最早的一条消息记录是 2026-12-21 20:00/);
  assert.doesNotMatch((await report(root, '--days', '1')).out, /最早的一条/);
  for (const bad of ['0', '15', 'x']) {
    const r = await report(root, '--days', bad);
    assert.equal(r.code, 1, bad);
    assert.match(r.err, /1 到 14 的整数。消息记录只保留 14 天/);
  }
  const cfg = enabledConfig();
  cfg.retention.eventDays = 3;
  const short = rootWith('report-days3', (store) => addEvent(store, 'M1', { at: NOW - DAY, cls: 'at' }), cfg);
  assert.match((await report(short)).out, /最近 3 天/);
  assert.equal((await report(short, '--days', '4')).code, 1);
  writeFileSync(logOf(root), line('bot_stop', {}, NOW - HOUR));
  assert.match((await report(root)).out, /日志从 2026-12-22 19:00 开始/);
  const none = makeRoot('report-none');
  cleanups.push(none.cleanup);
  const empty = await report(none.root);
  assert.equal(empty.code, 0);
  assert.match(empty.out, /还没有数据库/);
});

test('tokens, searches, pictures and cut replies from the log, as its lines are written', () => {
  const l = (event, data) => ({ event, t: NOW, ...data });
  const f = logFigures([
    l('turn_usage', { eventKey: 'a', inputTokens: 1000, cacheReadTokens: 3000, cacheWriteTokens: 0, outputTokens: 400 }),
    l('turn_usage', { eventKey: 'b', inputTokens: 500, outputTokens: 100 }),
    // Both lines of one cut reply, an older one with only turn_length, and one that ended by itself.
    l('turn_model', { eventKey: 'a', state: 'length' }), l('turn_length', { eventKey: 'a' }), l('turn_length', { eventKey: 'b' }), l('turn_model', { eventKey: 'c', state: 'stop' }), l('turn_model', { eventKey: 'd' }),
    // Inline: offered three times, twice used; one line without the billed count.
    l('search_inline_claim', { eventKey: 'a', count: 5, reason: null }), l('search_inline_claim', { eventKey: 'b', count: 2, reason: 'day_cap' }), l('search_inline_claim', { eventKey: 'c', count: 5 }),
    l('search_inline_claim', { eventKey: 'd', count: 0, reason: 'day_cap' }),
    l('search_inline', { eventKey: 'a', calls: 3, requests: 2, failed: 1, errors: 1, results: 10, count: 2 }), l('search_inline', { eventKey: 'b', calls: 1, requests: null, failed: 0, errors: 0, results: 0, count: 0 }),
    l('turn_source', { eventKey: 'a', state: 'used', reason: 'citations' }), l('turn_source', { eventKey: 'b', state: 'not_used', reason: 'citations' }),
    // Searches the gate made: one with a source, one failed, one never sent.
    l('search_decision', { eventKey: 'e', state: 'search' }), l('search_decision', { eventKey: 'f', state: 'none' }), l('search_decision', { eventKey: 'g', state: 'not_asked', reason: 'budget' }),
    l('search_call', { eventKey: 'e', status: 'ok', count: 2, durationMs: 900 }), l('search_call', { eventKey: 'e', status: 'failed', reason: 'http', durationMs: 900 }), l('search_call', { eventKey: 'f', status: 'failed', reason: 'time' }),
    // One line per picture read, one line with a count for two that were not, and a quote with none to read.
    l('image_read', { eventKey: 'a', kind: 'own', state: 'ok', reason: null }), l('image_read', { eventKey: 'a', kind: 'quoted', state: 'ok', reason: 'shrunk' }),
    l('image_read', { eventKey: 'b', state: 'limited', count: 2 }), l('image_read', { eventKey: 'c', state: 'none', count: 0 }),
  ]);
  assert.deepEqual(f.usage, { calls: 2, input: 1500, output: 500, cacheRead: 3000, cacheWrite: 0 });
  assert.equal(f.cut, 2);
  assert.deepEqual({ ...f.search, refused: [...f.search.refused] }, { offered: 5, refused: [['day_cap', 1], ['budget', 1]], made: 5, failed: 2, cited: 2 });
  assert.deepEqual([...f.pictures], [['ok', 2], ['limited', 2], ['none', 1]]);
  assert.equal(f.shrunk, 1);
  assert.deepEqual(logFigures([]).usage, { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
});

test('the log lines are read from every generation, inside the period only', async () => {
  const root = rootWith('report-log', (store) => addEvent(store, 'M1', { at: NOW - 3 * DAY, cls: 'at' }));
  const use = { eventKey: 'a', inputTokens: 1000, cacheReadTokens: 1000, cacheWriteTokens: 0, outputTokens: 10 };
  writeFileSync(`${logOf(root)}.1`, line('turn_usage', use, NOW - 3 * DAY) + line('turn_usage', use, NOW - DAY));
  writeFileSync(logOf(root), `${line('turn_usage', use)}{"broken":`);
  const { out } = await report(root, '--days', '2');
  assert.match(out, /主模型用量：2 次，输入 4,000 token（读自缓存 50\.0%），输出 20 token/);
  assert.match((await report(root, '--days', '7')).out, /主模型用量：3 次/);
});

test('average and nearest-rank 90th percentile', () => {
  assert.equal(spread([]), null);
  assert.deepEqual(spread([5]), { mean: 5, p90: 5 });
  assert.deepEqual(spread([10, 1, 2, 3, 4, 5, 6, 7, 8, 9]), { mean: 5.5, p90: 9 });
});

test('a monthly budget: what is spent and where the pace leads', async () => {
  const monthly = (usd) => {
    const cfg = enabledConfig();
    cfg.budget.monthlyUsd = usd;
    cfg.budget.monthResetDay = 1;
    return cfg;
  };
  const fill = (store) => {
    // The month before is not this one's.
    addCost(store, { at: Date.parse('2026-11-30T12:00:00Z'), actual: 50e6 });
    addCost(store, { at: Date.parse('2026-12-02T12:00:00Z'), actual: 20e6 });
    addCost(store, { at: NOW, actual: 1.0e6 });
  };
  const root = rootWith('report-month', fill, monthly(90));
  // First day with a row is the 2nd: 20.8333 days to now, then 9.1667 to the end of the 31st.
  const want = 21e6 + (21e6 / (20 + 20 / 24)) * (9 + 4 / 24);
  withDb(root, (store) => {
    const m = monthFigures(store.db, monthly(90).budget, NOW);
    assert.equal(m.spentMicros, 21e6);
    assert.ok(Math.abs(m.projectedMicros - want) < 1, `${m.projectedMicros} ${want}`);
    assert.equal(monthFigures(store.db, enabledConfig().budget, NOW), null);
  });
  const { out } = await report(root);
  assert.match(out, /本期（2026-12-01 到 2027-01-01 之前）：已花 \$21\.0000，是月度预算 \$90\.0000 的 23\.3%/);
  assert.match(out, /到期末约 \$30\.2400（.*在预算以内/);
  assert.match((await report(rootWith('report-month-over', fill, monthly(25)))).out, /会超过预算/);
  assert.doesNotMatch((await report(rootWith('report-month-none', fill))).out, /本期/);
});

test('on Anthropic the figures are called estimates; on OpenRouter they are not', async () => {
  const fill = (store) => addEvent(store, 'M1', { at: NOW, cls: 'at' });
  assert.match((await report(rootWith('report-anthropic', fill, withProviders(enabledConfig(), { active: 'anthropic' })))).out, /本机按用量和价格估算/);
  assert.doesNotMatch((await report(rootWith('report-openrouter', fill))).out, /估算/);
});

test('nothing is written', async () => {
  const root = rootWith('report-readonly', (store) => addEvent(store, 'M1', { at: NOW, cls: 'at' }));
  writeFileSync(logOf(root), line('bot_stop', {}));
  const files = () => [dbOf(root), logOf(root), join(root, 'config.json')].map((f) => readFileSync(f).toString('base64')).join('|');
  const before = files();
  assert.equal((await report(root)).code, 0);
  assert.equal(files(), before);
});

test('both commands run from an installed release', { skip: XDG_LINUX_ONLY }, () => {
  const x = makeXdgInstall('why-report');
  cleanups.push(() => x.cleanup());
  x.writeConfig(enabledConfig());
  for (const argv of [['why'], ['report']]) {
    const r = x.clo(argv);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /还没有数据库/);
    assert.ok(!r.out.includes('/home/'));
  }
});

test('messages dropped before they were sorted are not called unanswered questions; a shorter send retention is said', async () => {
  const root = rootWith('report-unsorted', (store) => {
    addEvent(store, 'M1', { at: NOW - HOUR, cls: 'at', state: 'skipped', reason: 'sender_rate' });
    for (let i = 0; i < 3; i += 1) addEvent(store, `S${i}`, { at: NOW - HOUR, state: 'stale', reason: 'old' });
  });
  const { out } = await report(root);
  assert.match(out, /没有回答的 @、回复她、叫名字：1 条/);
  assert.match(out, /不知道是不是找她）：3 条/);
  assert.doesNotMatch(out, /发送记录只保留/, 'control: both kept as long');
  const cfg = enabledConfig();
  cfg.retention = { ...cfg.retention, eventDays: 14, sendDays: 3 };
  const short = rootWith('report-sends', (store) => addEvent(store, 'M1', { at: NOW - HOUR, cls: 'at', answeredAfter: 1000 }), cfg);
  assert.match((await report(short)).out, /发送记录只保留 3 天/);
  assert.doesNotMatch((await report(short, '--days', '2')).out, /发送记录只保留/);
});

test('a name that searched counts as a turn that could', () => {
  const f = logFigures([{ event: 'search_call', eventKey: 'n', status: 'ok', durationMs: 900 }]);
  assert.deepEqual([f.search.offered, f.search.made, f.search.cited], [1, 1, 1]);
});
