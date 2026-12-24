// clo report: sums over the last days from clo.db and events.jsonl, as numbers only.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { cacheByGap, funnelFigures, funnelStage, logFigures, monthFigures, primaryCosts, quoteLine, spread, tokenSplit } from '../../src/cli/report.mjs';
import { FUNNEL_STAGE_TEXT, FUNNEL_STAGES } from '../../src/cli/reasons.mjs';
import { createLog } from '../../src/clo-plugin/lib/core/log.js';
import { PRICE_FETCHED_KEY } from '../../src/clo-plugin/lib/core/prices.js';
import { anthropicEffective, decisionOf, GROUP_A, GROUP_B, groupEntry, makeEffective, makeHarness, MEMBER, MEMBER2, OWNER, seamStack } from '../fixtures/inbound.mjs';
import { baseConfig, clo, configOf, dbOf, enabledConfig, fakeProvider, GROUP_ID, makeRoot, recordProvider, withDb, withProviders, writePriceBook } from './_cli-helper.mjs';
import { makeXdgInstall, XDG_LINUX_ONLY } from './_xdg-helper.mjs';

const HOUR = 3600000;
const DAY = 24 * HOUR;
// 20:00 in Shanghai on 2026-12-22.
const NOW = Date.parse('2026-12-22T12:00:00Z');
const OTHER_GROUP = 'FAKEOTHERGROUP000CCC';
const shanghaiDay = (ms) => new Date(ms + 8 * HOUR).toISOString().slice(0, 10);
const cleanups = [];
after(() => cleanups.forEach((f) => f()));
const FUNNEL_HEAD = '普通消息各停在哪一步（没有 @ 她、也没有回复她的；没开点名的群里叫她名字的也算）：';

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
  assert.doesNotMatch(out, /主模型用量|引用查找|费用拆分|7\.77|cooldown|crisis|代码|undefined|NaN/);
  // The ordinary message is no unanswered question: its reason shows only in the block on ordinary messages.
  const [head, funnel] = out.split(FUNNEL_HEAD);
  assert.doesNotMatch(head, /冷却/);
  assert.match(funnel, /^\n  每条只记拦下它的那一步[^\n]*不是通过率。\n  测试群：1 条\n    小计：没有处理 0｜被开关、时段、次数、本地检查或额度挡下 1｜判定模型说不用回 0｜主模型没说话，或没有确认发出 0｜接了话 0\n    1 条  刚插过话，还在冷却\n告警/);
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

// ---- ordinary messages by the step that stopped each ----

const GROUP_C = 'GROUPCCCC11112222333344445555';
// The store of this test is written by the real gate, exit and ledger (seamStack), so each row has the class and the
// ending the program gives it: an ordinary message she takes up is re-classed interject, and one said in the same
// window as a name is merged into the name's row.
test('ordinary messages per group, by the step that stopped each, from rows the real gate wrote', async () => {
  const cfg = enabledConfig();
  cfg.qq.allowedGroupIds = [GROUP_A, GROUP_B, GROUP_C];
  cfg.qq.groups = { [GROUP_A]: { label: '甲群' }, [GROUP_B]: { label: '乙群' }, [GROUP_C]: { label: '丙群' } };
  cfg.qq.owner.groupMember = { [GROUP_A]: [OWNER], [GROUP_B]: [OWNER], [GROUP_C]: [OWNER] };
  const r = makeRoot('report-funnel', cfg);
  cleanups.push(r.cleanup);
  mkdirSync(dirname(dbOf(r.root)), { recursive: true });
  let verdict = decisionOf();
  // The gate's own log lines go to the file the report reads, through the real allowlist.
  const clock = { now: () => 0 };
  const fileLog = createLog(logOf(r.root), { gen: 'seam', now: () => clock.now() });
  const h = await seamStack({
    dbFile: dbOf(r.root),
    effective: makeEffective({ qq: { groups: { [GROUP_B]: groupEntry({ label: 'b', interject: false, nameMention: false }), [GROUP_C]: groupEntry({ label: 'c' }) } } }),
    decide: async () => verdict,
    log: fileLog,
  });
  clock.now = h.now;
  const said = [];
  const say = (over) => {
    const evt = h.event(over);
    said.push(evt.text);
    return evt;
  };
  const MINUTES = 60000;

  // 甲群, interjections and the name call on. One window of two plain lines: the later speaks for both, the decision
  // says reply, and she interjects. This is the positive control for "接了话".
  const first = await h.send(say({ text: '周末去哪里玩比较好', senderId: MEMBER2 }));
  const lead = await h.sendAndFlush(say({ text: '有人知道怎么退货吗' }));
  assert.equal(h.state(lead), 'completed:sent');
  assert.equal(h.row(lead).cls, 'interject', 'the gate re-classes an ordinary message she takes up');
  assert.equal(h.state(first), 'merged:merged');
  assert.equal(h.posts().length, 1, 'the interjection was posted');
  h.nextTurn();
  // Right after it: stopped by the cooldown.
  assert.equal(h.state(await h.sendAndFlush(say({ text: '刚才那个问题还有别的办法吗' }))), 'skipped:cooldown');
  // After the cooldown the decision model says no.
  h.advance(9 * MINUTES);
  verdict = decisionOf({ action: 'skip', skipClass: 'none' });
  assert.equal(h.state(await h.send(say({ text: '食堂今天开到几点呀', senderId: MEMBER2 }))), 'queued', 'waits in the window');
  assert.equal(h.state(await h.sendAndFlush(say({ text: '今天食堂的菜还行' }))), 'skipped:decision_skip');
  // The decision says reply and the primary model stays silent.
  verdict = decisionOf();
  h.replyText = null;
  const quiet = await h.sendAndFlush(say({ text: '明天要不要一起去图书馆' }));
  assert.equal(h.state(quiet), 'silent:no_reply');
  assert.equal(h.row(quiet).cls, 'interject');
  h.replyText = '这是一条普通的回复。';
  h.advance(9 * MINUTES);
  // A plain line in the same window as a name call: merged into the name's row, which is no ordinary message.
  const beside = await h.send(say({ text: '我先去吃饭了各位', senderId: MEMBER2 }));
  const named = await h.sendAndFlush(say({ text: '可洛，这道题你怎么看' }));
  assert.equal(h.state(named), 'completed:sent');
  assert.equal(h.row(named).cls, 'name_addressed');
  assert.equal(h.state(beside), 'merged:merged');
  assert.equal(h.row(beside).merged_into, h.row(named).event_key);
  h.nextTurn();
  // An @ and its answer: not an ordinary message, counted nowhere in the block. It quotes a line she does not hold.
  assert.equal(h.state(await h.sendAndFlush(h.at({ text: '帮我看看这个', refMsgIdx: 'REFIDX_NOT_HELD_0001' }))), 'completed:sent');
  // 乙群, interjections and the name call off: a plain line, and her name, which is an ordinary message there.
  assert.equal(h.state(await h.sendAndFlush(say({ text: '乙群里随便说一句话', conversationId: GROUP_B }))), 'skipped:interject_off');
  const nameOff = await h.sendAndFlush(say({ text: '可洛在不在呀', conversationId: GROUP_B }));
  assert.equal(h.state(nameOff), 'skipped:interject_off');
  assert.equal(h.row(nameOff).cls, 'ordinary');
  // 丙群: an @ only, no ordinary message.
  h.nextTurn();
  assert.equal(h.state(await h.sendAndFlush(h.at({ text: '丙群的一个问题', conversationId: GROUP_C }))), 'completed:sent');
  const at = h.now();
  const posted = h.posts().map((p) => p.body.content);
  assert.equal(posted.length, 4, 'an interjection, the name answer and two @ answers');
  await h.close();

  const { code, out, err } = await clo(r.root, ['report', '--days', '1'], { now: () => at });
  assert.equal(code, 0, err);
  const block = out.slice(out.indexOf(FUNNEL_HEAD), out.indexOf('主模型用量'));
  assert.equal(block, [
    FUNNEL_HEAD,
    '  每条只记拦下它的那一步，后面几步它过不过得去看不出来，所以下面的数是每一步拦下几条，不是通过率。',
    '  甲群：7 条（其中 2 条和同一时间的另一条普通消息并在一起处理，算在那一条的结果里）',
    '    小计：没有处理 0｜被开关、时段、次数、本地检查或额度挡下 1｜判定模型说不用回 2（判定了 1 次）｜主模型没说话，或没有确认发出 1｜接了话 2（她说了 1 次）',
    '    1 条  刚插过话，还在冷却',
    '    2 条  判定模型认为不用回',
    '    1 条  模型选择不说话',
    '    2 条  已回复',
    '    另有 1 条并进了一条“叫名字”的消息，算在那一条里，不在上面的小计里。',
    '  乙群：2 条',
    '    小计：没有处理 0｜被开关、时段、次数、本地检查或额度挡下 2｜判定模型说不用回 0｜主模型没说话，或没有确认发出 0｜接了话 0',
    '    2 条  这个群没有打开插话',
    '  丙群：0 条。这段时间没有收到普通消息：可能没人说话，也可能群主没有打开全量消息（没打开时，不 @ 她的话到不了她）。clo doctor 的 group_reach 一项也看这件事。',
    '',
  ].join('\n'));
  // The rest of the report agrees: 12 rows, four answers, and the interjection is one of them.
  assert.match(out, /收到 12 条消息，回复了 4 条（/);
  assert.match(out, /插话 1/);
  // The gate's own quote line, read back.
  assert.match(out, /引用查找（有人引用一条消息并对她说话时）：1 次。在内存里找到她自己的话 0 次；在内存里找到群友的话 0 次（按引用序号 0，按消息里附带的那一段的序号 0，按文字比对 0）；内存里没有、读了 QQ 附带的文字 0 次（其中当作她自己以前发的 0 次）；没找到 1 次（引用的是图片、或消息其实没有引用别的话时，也记在这里）。/);
  // Nothing a member or she said, no raw id, no address.
  for (const raw of [...said, ...posted, '帮我看看这个', '丙群的一个问题', GROUP_A, GROUP_B, GROUP_C, MEMBER, MEMBER2, OWNER, 'REFIDX', 'http', r.root]) assert.ok(!out.includes(raw), raw);
  assert.doesNotMatch(out, /代码|undefined|NaN|估算/);
});

test('follow-ups have a line of their own beside the steps, from rows the real gate wrote; clo why tells each', async () => {
  const cfg = enabledConfig();
  cfg.qq.allowedGroupIds = [GROUP_A, GROUP_B];
  cfg.qq.groups = { [GROUP_A]: { label: '甲群', followUp: true }, [GROUP_B]: { label: '乙群', followUp: true } };
  cfg.qq.owner.groupMember = { [GROUP_A]: [OWNER], [GROUP_B]: [OWNER] };
  const r = makeRoot('report-followup', cfg);
  cleanups.push(r.cleanup);
  mkdirSync(dirname(dbOf(r.root)), { recursive: true });
  const clock = { now: () => 0 };
  let verdict = decisionOf();
  const on = (label) => groupEntry({ label, interject: false, nameMention: false, followUp: true });
  const h = await seamStack({
    dbFile: dbOf(r.root), effective: makeEffective({ qq: { groups: { [GROUP_A]: on('a'), [GROUP_B]: on('b') } } }),
    decide: async () => verdict, log: createLog(logOf(r.root), { gen: 'seam', now: () => clock.now() }),
  });
  clock.now = h.now;
  const ask = async (over) => {
    h.nextTurn();
    h.advance(61000);
    assert.equal(h.state(await h.sendAndFlush(h.at(over))), 'completed:sent', 'positive control: she answered');
  };
  await ask({ text: '周末去哪里好' });
  // Another member's plain line in the same window is merged into the follow-up.
  h.nextTurn();
  const beside = await h.send(h.event({ text: '我先去吃饭了各位', senderId: MEMBER2 }));
  const yes = await h.sendAndFlush(h.event({ text: '那如果换成下周呢' }));
  assert.deepEqual([h.state(yes), h.row(yes).cls, h.state(beside)], ['completed:sent', 'followup_addressed', 'merged:merged']);
  h.nextTurn();
  h.replyText = null;
  const silent = await h.sendAndFlush(h.event({ text: '那再下周呢可以吗' }));
  assert.equal(h.state(silent), 'silent:no_reply');
  h.replyText = '这是一条普通的回复。';
  // Her silence closed it: plain chat again, stopped by the interjection switch.
  const closed = await h.sendAndFlush(h.event({ text: '你觉得哪个更好一些' }));
  assert.deepEqual([h.state(closed), h.row(closed).cls], ['skipped:interject_off', 'ordinary']);
  await ask({ text: '再问一个问题' });
  const quoting = await h.sendAndFlush(h.event({ text: '他说的这个对不对呢', refMsgIdx: 'REFIDX_OTHER_0001' }));
  assert.equal(h.row(quoting).cls, 'ordinary');
  verdict = decisionOf({ action: 'skip', skipClass: 'none' });
  const no = await h.sendAndFlush(h.event({ text: '小王你明天来不来' }));
  assert.deepEqual([h.state(no), h.row(no).cls], ['skipped:decision_skip', 'followup']);
  // 乙群: an answer, a follow-up and no other plain message.
  verdict = decisionOf();
  await ask({ text: '乙群的一个问题', conversationId: GROUP_B });
  h.nextTurn();
  assert.equal(h.state(await h.sendAndFlush(h.event({ text: '那第二种办法呢', conversationId: GROUP_B }))), 'completed:sent');
  const at = h.now();
  const keyOf = (e) => h.row(e).event_key;
  const [kYes, kSilent, kClosed, kQuoting, kNo] = [yes, silent, closed, quoting, no].map(keyOf);
  await h.close();

  const { code, out, err } = await clo(r.root, ['report', '--days', '1'], { now: () => at });
  assert.equal(code, 0, err);
  const block = out.slice(out.indexOf(FUNNEL_HEAD), out.indexOf('主模型用量')).split('\n').slice(2, -1);
  assert.deepEqual(block, [
    '  甲群：3 条',
    '    小计：没有处理 0｜被开关、时段、次数、本地检查或额度挡下 2｜判定模型说不用回 0｜主模型没说话，或没有确认发出 0｜接了话 0',
    '    2 条  这个群没有打开插话',
    '    另有 1 条并进了一条“追问”的消息，算在那一条里，不在上面的小计里。',
    '    另有 3 条按追问处理，不在上面的数里：回答了 1 条，判定模型说不是在问她 1 条，主模型选择不说话 1 条。',
    '  乙群：0 条。',
    '    另有 1 条按追问处理，不在上面的数里：回答了 1 条，判定模型说不是在问她 0 条。',
  ]);
  assert.match(out, /没有回答的 @、回复她、叫名字：0 条/, 'a follow-up she let go is no unanswered question');
  assert.match(out, /追问 2/, 'the replies by kind');

  const steps = async (key) => (await clo(r.root, ['why', key.slice(0, 12)], { now: () => at })).out;
  assert.match(await steps(kYes), /追问\n结果：已回复[^]*当成追问：她回答这个人 .* 秒之后说的，连着的第 1 次，交给判定模型/);
  assert.match(await steps(kSilent), /结果：模型选择不说话[^]*连着的第 2 次/);
  assert.match(await steps(kClosed), /普通消息\n[^]*没当成追问，按普通消息处理：这个人之前有一句没被当成追问，或她没有接。要接着问，重新 @ 她/);
  assert.match(await steps(kQuoting), /没当成追问，按普通消息处理：它引用了另一条消息/);
  assert.match(await steps(kNo), /追问\n结果：判定模型认为不用回/);
  for (const raw of ['那如果换成下周呢', '这是一条普通的回复', GROUP_A, MEMBER]) assert.ok(!`${out}${await steps(kYes)}`.includes(raw), raw);
});

test('the follow-up line: every ending is counted once, and the rare ones are named only when there are any', () => {
  const ev = (key, over) => ({ key, groupKey: 'g', cls: 'followup', state: 'skipped', reason: 'decision_skip', mergedInto: null, at: NOW, ...over });
  const rows = [
    ev('a'), ev('b', { cls: 'followup_addressed', state: 'completed', reason: 'sent' }), ev('c', { state: 'merged', reason: 'merged', mergedInto: 'b' }),
    ev('d', { reason: 'sender_rate' }), ev('e', { reason: 'decision_invalid' }), ev('f', { cls: 'followup_addressed', state: 'failed', reason: 'host_error' }),
    ev('g', { state: 'deciding', reason: null }), ev('h', { cls: 'followup_addressed', state: 'silent', reason: 'no_reply' }),
  ];
  const g = funnelFigures(rows.map((e) => ({ ev: e, kind: 'followup' })), new Map(rows.map((e) => [e.key, e])), new Map()).get('g');
  assert.equal(g.total, 0, 'none of them is an ordinary message');
  assert.deepEqual(Object.fromEntries(g.followUps), { declined: 1, answered: 1, merged: 1, other: 3, open: 1, quiet: 1 });
  // A part that went out before the rest failed is an answer.
  const partly = funnelFigures([{ ev: rows[5], kind: 'followup', send: { replied: true } }], new Map(), new Map()).get('g');
  assert.deepEqual([...partly.followUps], [['answered', 1]]);
});

test('ordinary messages: a row merged into one that is gone or still open, an unknown reason, and the steps of the endings a turn can have', () => {
  const ev = (key, over = {}) => ({ key, groupKey: 'g', cls: 'ordinary', state: 'skipped', reason: 'cooldown', mergedInto: null, at: NOW, ...over });
  const rows = [
    ev('a', { state: 'merged', reason: 'merged', mergedInto: 'missing' }),
    ev('b', { state: 'merged', reason: 'merged', mergedInto: 'open' }),
    ev('open', { state: 'deciding', reason: null }),
    ev('c', { reason: 'brand_new_reason' }),
    // Merged into a row that was itself merged into an answered one: followed to the end.
    ev('d', { state: 'merged', reason: 'merged', mergedInto: 'e' }),
    ev('e', { state: 'merged', reason: 'merged', mergedInto: 'f' }),
    ev('f', { cls: 'interject', state: 'completed', reason: 'sent' }),
    // A loop in the links never hangs the report.
    ev('x', { state: 'merged', reason: 'merged', mergedInto: 'y' }),
    ev('y', { state: 'merged', reason: 'merged', mergedInto: 'x' }),
    // Not ordinary messages.
    ev('at', { cls: 'at', state: 'completed', reason: 'sent' }),
    ev('cmd', { cls: 'command', state: 'completed', reason: 'cmd_owner' }),
    ev('stale', { cls: null, state: 'stale', reason: 'old' }),
  ];
  const byKey = new Map(rows.map((e) => [e.key, e]));
  const g = funnelFigures(rows.map((e) => ({ ev: e, kind: 'ordinary' })), byKey, new Map()).get('g');
  assert.deepEqual({ total: g.total, merged: g.merged, open: g.open, gone: g.gone, elsewhere: [...g.elsewhere] }, { total: 9, merged: 2, open: 2, gone: 3, elsewhere: [] });
  assert.deepEqual([...g.stages].map(([stage, m]) => [stage, [...m]]), [['other', [['原因代码 brand_new_reason', 1]]], ['spoke', [['已回复', 3]]]]);
  // Three messages, one time she spoke.
  assert.deepEqual([...g.ends].map(([stage, keys]) => [stage, [...keys]]), [['other', ['c']], ['spoke', ['f']]]);
  // Every row is somewhere: the steps, or one of the lines beside them.
  const inSteps = [...g.stages.values()].flatMap((m) => [...m.values()]).reduce((a, b) => a + b, 0);
  assert.equal(inSteps + g.open + g.gone, g.total);

  const stage = (state, reason, turn = false) => funnelStage({ state, reason }, turn);
  assert.equal(stage('completed', 'sent', true), 'spoke');
  assert.equal(stage('completed', 'restart', true), 'spoke');
  for (const [state, reason] of [['silent', 'no_reply'], ['policy_dropped', 'leak.secret'], ['crash_unknown', 'restart'], ['failed', 'host_error'], ['failed', 'send_uncertain'], ['skipped', 'not_sent']]) {
    assert.equal(stage(state, reason, true), 'quiet', `${state} ${reason}`);
  }
  // The same two reasons before a turn and after one.
  assert.deepEqual([stage('failed', 'exit_refused'), stage('failed', 'exit_refused', true), stage('failed', 'gate_error'), stage('failed', 'gate_error', true)], ['unhandled', 'quiet', 'unhandled', 'quiet']);
  // dry-run keeps the rule's reason on the row, and is still a message nobody handled.
  for (const [state, reason] of [['dry_run', 'interject_off'], ['dry_run', 'would_window'], ['paused', 'paused'], ['ignored', 'admission'], ['restart_dropped', 'restart'], ['skipped', 'notice_pending'], ['skipped', 'owner_stop']]) {
    assert.equal(stage(state, reason), 'unhandled', `${state} ${reason}`);
  }
  // A refusal after the decision said yes is still the step that stopped it.
  assert.deepEqual([stage('skipped', 'inflight', true), stage('skipped', 'budget', true), stage('skipped', 'decision_invalid')], ['blocked', 'blocked', 'declined']);
  assert.equal(stage('skipped', 'never_seen'), 'other');
  assert.deepEqual(FUNNEL_STAGES.map((s) => typeof FUNNEL_STAGE_TEXT[s]), FUNNEL_STAGES.map(() => 'string'));
});

// ---- the quote line ----

test('the quote line: lookups by how they ended, a member line by the key that found it, inside the period only', async () => {
  const l = (data) => ({ event: 'quote', t: NOW, ...data });
  const f = logFigures([
    l({ state: 'own', via: 'ext' }), l({ state: 'own', via: 'ext' }),
    l({ state: 'member', via: 'ext' }), l({ state: 'member', via: 'elem' }), l({ state: 'member', via: 'text' }), l({ state: 'member', via: 'text' }),
    // A member line from before the key was logged.
    l({ state: 'member' }),
    l({ state: 'attached', via: 'attached' }), l({ state: 'attached_own', via: 'attached' }),
    l({ state: 'none', reason: 'unknown', via: null }), l({ state: 'none', reason: 'own_gone' }), l({ state: 'none', reason: 'error' }),
    l({ state: 'brand_new' }),
  ]).quotes;
  assert.deepEqual({ total: f.total, states: [...f.states], via: [...f.via], errors: f.errors }, {
    total: 13, states: [['own', 2], ['member', 5], ['attached', 1], ['attached_own', 1], ['none', 3], ['brand_new', 1]], via: [['ext', 1], ['elem', 1], ['text', 2], [undefined, 1]], errors: 1,
  });
  assert.equal(quoteLine(f), '引用查找（有人引用一条消息并对她说话时）：13 次。在内存里找到她自己的话 2 次；在内存里找到群友的话 5 次（按引用序号 1，按消息里附带的那一段的序号 1，按文字比对 2，没记下是按什么找到的 1）；'
    + '内存里没有、读了 QQ 附带的文字 2 次（其中当作她自己以前发的 1 次）；没找到 3 次（其中程序出错 1 次；引用的是图片、或消息其实没有引用别的话时，也记在这里）；其他 1 次。');
  assert.equal(quoteLine(logFigures([]).quotes), '引用查找（有人引用一条消息并对她说话时）：0 次。');
  // Printed from the log of the period; without a log file the line is not there and the report says what is missing.
  const root = rootWith('report-quote', (store) => addEvent(store, 'M1', { at: NOW - HOUR, cls: 'at' }));
  assert.doesNotMatch((await report(root)).out, /引用查找/);
  assert.match((await report(root)).out, /没有日志文件，token、搜索、图片、引用和截断这几项统计不了。/);
  writeFileSync(logOf(root), line('quote', { state: 'own', via: 'ext' }, NOW - 3 * DAY) + line('quote', { state: 'member', via: 'text' }) + line('quote', { state: 'none', reason: 'unknown' }));
  assert.match((await report(root, '--days', '2')).out, /引用查找（[^）]*）：2 次。在内存里找到她自己的话 0 次；在内存里找到群友的话 1 次（按引用序号 0，按消息里附带的那一段的序号 0，按文字比对 1）/);
  assert.match((await report(root, '--days', '7')).out, /引用查找（[^）]*）：3 次。在内存里找到她自己的话 1 次/);
});

// ---- clo report --cost ----

const OPUS = 'anthropic/claude-opus-5.5';
// The fake catalog's price for it, USD per million tokens (tests/unit/_cli-helper.mjs).
const OPUS_RATES = { cacheWrite: 6.25, cacheRead: 0.5, input: 5, output: 20 };
const MIN = 60000;
// One usage line as turn.js writes it: t is when the call ended.
const usage = (start, data = {}) => ({ event: 'turn_usage', t: start + 10000, durationMs: 10000, model: OPUS, inputTokens: 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 4000, ...data });
const READ = { cacheReadTokens: 4000, cacheWriteTokens: 0 };

test('--cost, the cache by gap: the gap is counted from the previous call, and a rewrite within 5 minutes says whether the request differed', () => {
  const primary = { id: OPUS, price: OPUS_RATES };
  const t0 = NOW - 6 * HOUR;
  const shape = { maxUses: 0, notes: 0 };
  const lines = [
    usage(t0, shape), // the first in the log: nothing to compare with
    usage(t0 + 3 * MIN, { ...shape, ...READ }), // 3 minutes later: reads the cache
    usage(t0 + 23 * MIN, shape), // 20 minutes later: gone, written again
    usage(t0 + 23 * MIN + 2 * HOUR, shape), // 2 hours later: written again
    usage(t0 + 24 * MIN + 2 * HOUR, { maxUses: 3, notes: 1 }), // within 5 minutes, another shape
    usage(t0 + 25 * MIN + 2 * HOUR, { maxUses: 3, notes: 1 }), // within 5 minutes, the same shape
    usage(t0 + 26 * MIN + 2 * HOUR), // a line from before the two fields
    usage(t0 + 27 * MIN + 2 * HOUR, shape), // its predecessor has no fields
    usage(t0 + 28 * MIN + 2 * HOUR, { ...shape, cacheWriteTokens: 0 }), // neither read nor written
    usage(t0 + 29 * MIN + 2 * HOUR, { ...shape, model: 'anthropic/claude-opus-5' }), // another model: differs, and no price
    { event: 'turn_model', t: t0 + MIN, durationMs: 1 }, // not a usage line
  ];
  const got = Object.fromEntries(cacheByGap(lines, NOW - DAY, NOW, primary));
  const zero = { calls: 0, read: 0, both: 0, rewrote: 0, neither: 0, micros: 0, unpriced: 0, bothMicros: 0, bothUnpriced: 0, differs: 0, same: 0, unknown: 0 };
  assert.deepEqual(got, {
    short: { ...zero, calls: 7, read: 1, rewrote: 5, neither: 1, micros: 4 * 25000, unpriced: 1, differs: 2, same: 1, unknown: 2 },
    middle: { ...zero, calls: 1, rewrote: 1, micros: 25000, same: 1 },
    long: { ...zero, calls: 1, rewrote: 1, micros: 25000, same: 1 },
    first: { ...zero, calls: 1, rewrote: 1, micros: 25000 },
  });
  // A call at the start of the period is compared with the one before the period, and is not "the first".
  const edge = Object.fromEntries(cacheByGap([usage(NOW - DAY - 2 * MIN, shape), usage(NOW - DAY + MIN, { ...shape, ...READ })], NOW - DAY, NOW, primary));
  assert.deepEqual([edge.short.calls, edge.short.read, edge.first.calls], [1, 1, 0]);
  // A call that read the cache and wrote one is neither a hit nor a rewrite, and its write has a cost.
  const mixed = [usage(t0, shape), usage(t0 + 2 * HOUR, { ...shape, cacheReadTokens: 4359, cacheWriteTokens: 9000 }), usage(t0 + 2 * HOUR + MIN, { ...shape, cacheReadTokens: 10, cacheWriteTokens: 10, model: 'anthropic/claude-opus-5' })];
  const both = Object.fromEntries(cacheByGap(mixed, NOW - DAY, NOW, primary));
  assert.deepEqual(both.long, { ...zero, calls: 1, both: 1, bothMicros: 56250 });
  assert.deepEqual(both.short, { ...zero, calls: 1, both: 1, bothUnpriced: 1 });
  // The gap runs from start to start: 4 minutes 30 seconds from the end of a call that took 40 seconds is over 5 minutes.
  const long = { ...usage(t0, shape), t: t0 + 40000, durationMs: 40000 };
  const next = Object.fromEntries(cacheByGap([long, usage(long.t + 4.5 * MIN, { ...shape, ...READ })], NOW - DAY, NOW, primary));
  assert.deepEqual([next.short.calls, next.middle.calls], [0, 1]);
  // Without a price the counts stay and no money is made up.
  const bare = Object.fromEntries(cacheByGap(lines, NOW - DAY, NOW, { id: OPUS, price: null }));
  assert.deepEqual([bare.short.rewrote, bare.short.micros, bare.short.unpriced], [5, 0, 5]);
});

test('--cost, the token split: mean tokens of each part and their money at the price', () => {
  const lines = [usage(NOW), usage(NOW, { inputTokens: 2000, outputTokens: 300, ...READ })];
  assert.deepEqual(tokenSplit(lines, OPUS_RATES), {
    calls: 2, mean: { cacheWrite: 2000, cacheRead: 2000, input: 1500, output: 400 }, micros: { cacheWrite: 12500, cacheRead: 1000, input: 7500, output: 8000 },
  });
  assert.equal(tokenSplit(lines, null).micros, null);
  assert.equal(tokenSplit([], OPUS_RATES), null);
});

test('--cost: by kind of turn, the cache by gap, and what was paid for with nothing sent; every block says it is a local estimate', async () => {
  const keys = {};
  const t0 = NOW - 5 * HOUR;
  const root = rootWith('report-cost', (store) => {
    keys.m1 = addEvent(store, 'M1', { at: t0, cls: 'at', answeredAfter: 12000, costs: [{ actual: 30000 }] });
    keys.m2 = addEvent(store, 'M2', { at: t0 + 3 * MIN, cls: 'at', answeredAfter: 12000, costs: [{ actual: 50000 }, { category: 'search', actual: 10000 }] });
    keys.m3 = addEvent(store, 'M3', { at: t0 + 2 * HOUR, cls: 'name_addressed', answeredAfter: 12000, costs: [{ category: 'decision', actual: 1000 }, { actual: 20000 }] });
    // The decision said reply and the model said nothing: paid, nothing sent.
    keys.m4 = addEvent(store, 'M4', { at: t0 + 2 * HOUR + 2 * MIN, cls: 'interject', state: 'silent', reason: 'no_reply', costs: [{ category: 'decision', actual: 1000 }, { actual: 8000 }] });
    // A turn that failed with no usage: counted at its hold.
    keys.m5 = addEvent(store, 'M5', { at: t0 + 3 * HOUR, cls: 'at', state: 'failed', reason: 'host_error', costs: [{ status: 'unsettled', held: 60000 }] });
    // Only a decision was paid.
    addEvent(store, 'M6', { at: t0 + 3 * HOUR, cls: 'ordinary', state: 'skipped', reason: 'decision_skip', costs: [{ category: 'decision', actual: 1000 }] });
    // The request never left: the hold went back, so nothing was paid and it is no turn.
    addEvent(store, 'M7', { at: t0 + 3 * HOUR, cls: 'at', state: 'skipped', reason: 'not_sent', costs: [{ status: 'released' }] });
    // A reply row whose message is gone.
    addCost(store, { eventKey: 'gone-event-key', at: t0, actual: 7000 });
    // Before the period.
    addEvent(store, 'M8', { at: NOW - 5 * DAY, cls: 'at', state: 'failed', reason: 'host_error', costs: [{ actual: 9990000 }] });
  });
  assert.equal((await clo(root, ['model', 'refresh'], { fetch: fakeProvider().fetch })).code, 0);
  const row = (event, data, t) => line(event, data, t);
  const use = (key, start, data) => {
    const u = usage(start, { eventKey: key, ...data });
    return row('turn_usage', u, u.t);
  };
  writeFileSync(logOf(root), [
    // Before the period, a line of the old format: the predecessor of nothing here, and counted nowhere.
    use('old', NOW - 5 * DAY, {}),
    use(keys.m1, t0, { maxUses: 0, notes: 0 }),
    row('turn_start', { eventKey: keys.m2, kind: 'images', count: 1 }, t0 + 3 * MIN),
    use(keys.m2, t0 + 3 * MIN, { maxUses: 2, notes: 1, inputTokens: 2000, outputTokens: 300, ...READ }),
    use(keys.m3, t0 + 2 * HOUR, { maxUses: 0, notes: 0 }),
    use(keys.m4, t0 + 2 * HOUR + 2 * MIN, { maxUses: 0, notes: 1, outputTokens: 100 }),
    // Another model's call, for a message of the period.
    use(keys.m3, t0 + 4 * HOUR, { model: 'anthropic/claude-opus-5', maxUses: 0, notes: 0, ...READ }),
  ].join(''));

  const { code, out, err } = await report(root, '--cost', '--days', '2');
  assert.equal(code, 0, err);
  assert.equal(out, [
    '最近 2 天：2026-12-21 到 2026-12-22（上海日，含今天）',
    '费用拆分（下面每个数都是本机估算）：次数和每次的花费来自本机账本；token 来自日志，token 对应的金额按现在的价格算。和 clo report 里的数、和服务方的账单都可能有出入。',
    '按种类（主模型这一项，本机估算；账本里每条消息算一次，按记账的那一天算）：',
    '  @ 她：账本里 3 次。有实际花费的 2 次，每次平均 $0.0400，九成在 $0.0500 以内；另有 1 次没收到用量或还在进行，按预留额共 $0.0600，不在平均里。',
    '    日志里有用量的调用 2 次，每次平均：缓存写入 2,000 token $0.0125｜缓存读取 2,000 token $0.0010｜其他输入 1,500 token $0.0075｜输出 400 token $0.0080',
    '    其中带搜索工具的 1 次，平均 $0.0180；带图的 1 次，平均 $0.0180（按 token 和现在的价格算，搜索按次另收的钱不在内）。',
    '  叫名字：账本里 1 次，每次平均 $0.0200，九成在 $0.0200 以内。',
    '    日志里有用量的调用 1 次，每次平均：缓存写入 4,000 token $0.0250｜缓存读取 0 token $0.0000｜其他输入 1,000 token $0.0050｜输出 500 token $0.0100',
    '  插话：账本里 1 次，每次平均 $0.0080，九成在 $0.0080 以内。',
    '    日志里有用量的调用 1 次，每次平均：缓存写入 4,000 token $0.0250｜缓存读取 0 token $0.0000｜其他输入 1,000 token $0.0050｜输出 100 token $0.0020',
    '  对不上消息的（消息记录已删掉，或服务方读数里多出来的）：账本里 1 次，每次平均 $0.0070，九成在 $0.0070 以内。',
    '    日志里没有这一类用现在的主模型的用量。',
    '  输出里包含思考，接口不分开报，这里也分不开。',
    '  有 1 次调用用的不是现在的主模型，没有算进上面的 token 和金额，也没有算进下面缓存写入的金额。',
    '缓存，按离上一次主模型调用过了多久（本机估算；只看得到这台机器日志里的调用）：',
    '  不到 5 分钟：2 次，读到缓存 1 次，重写 1 次（缓存写入 $0.0250）。重写的 1 次里，请求和上一次不一样的 1 次（能搜的次数、有没有附加说明，或型号不同），一样的 0 次，看不出来的 0 次。',
    '  超过 60 分钟：3 次，读到缓存 1 次，重写 2 次（缓存写入 $0.0500）。',
    '  “重写”是这一次没有读到缓存、又写了一份。',
    '花了钱但没有确认发出回复（本机估算；按消息收到的时间算）：',
    '  主模型算了钱，没有一段确认发出：2 条，共 $0.0690（这些消息的判定和搜索的钱也在内）。按原因：',
    '    1 条 $0.0600  模型接口出错、没有正常答完，或给了空的答复',
    '    1 条 $0.0090  模型选择不说话',
    '  没有调用主模型、只花了判定或搜索的钱：1 条，共 $0.0010（判定模型说不用回也要付判定的钱，属于正常开销）。',
    '  上面的数里有 $0.0600 是预留或没收到用量，按预留额算。',
    '',
  ].join('\n'));
  for (const raw of [GROUP_ID, root, ...Object.values(keys), OPUS]) assert.ok(!out.includes(raw), raw);
  // The two views do not mix: no block on ordinary messages here, no cost breakdown in the plain report.
  assert.doesNotMatch(out, /普通消息各停在哪一步|引用查找|按用途|告警/);
  const plain = (await report(root, '--days', '2')).out;
  assert.match(plain, /普通消息各停在哪一步/);
  assert.doesNotMatch(plain, /费用拆分|按离上一次主模型调用|花了钱但没有确认发出回复/);
  // OpenRouter here: the plain report does not call its figures estimates, and --cost does, in its head and each block.
  assert.doesNotMatch(plain, /估算/);
  assert.equal(out.match(/本机估算/g).length, 4);
});

test('--cost with no log, no locked price or nothing at all says so and makes up no figure; nothing is written', async () => {
  const root = rootWith('report-cost-bare', (store) => addEvent(store, 'M1', { at: NOW - HOUR, cls: 'at', answeredAfter: 1000, costs: [{ actual: 30000 }] }));
  const files = () => [dbOf(root), join(root, 'config.json')].map((f) => readFileSync(f).toString('base64')).join('|');
  const before = files();
  const bare = await report(root, '--cost');
  assert.equal(bare.code, 0, bare.err);
  for (const want of ['没有日志文件，token 和缓存这两块统计不了，只有账本里的次数和金额。', '读不到运行配置（先运行 clo apply），不知道现在的主模型和价格：下面只有账本里的数和缓存的次数，没有 token 和它对应的金额。',
    '  @ 她：账本里 1 次，每次平均 $0.0300，九成在 $0.0300 以内。', '  没有日志文件，统计不了。', '  主模型算了钱，没有一段确认发出：0 条，共 $0.0000（这些消息的判定和搜索的钱也在内）。\n']) assert.ok(bare.out.includes(want), `${want}\n${bare.out}`);
  assert.doesNotMatch(bare.out, /undefined|NaN|代码|日志里有用量|日志里没有这一类|token \$/);
  assert.equal(files(), before);
  // A log and no effective file: the cache counts, with no token split and no money.
  writeFileSync(logOf(root), line('turn_usage', usage(NOW - HOUR, { eventKey: 'nobody' }), NOW - HOUR + 10000));
  const unpriced = (await report(root, '--cost')).out;
  assert.match(unpriced, /日志里的第一次（前面没有可比的调用）：1 次，读到缓存 0 次，重写 1 次。\n/);
  assert.doesNotMatch(unpriced, /缓存写入 \$|token \$|日志里有用量|不是现在的主模型|undefined|NaN/);
  // The usage is said for a wrong argument.
  const wrong = await report(root, '--cost', 'x');
  assert.equal(wrong.code, 1);
  assert.match(wrong.err, /用法：clo report \[--cost\] \[--days 7\]/);
  // A log that begins inside the period.
  assert.match((await report(root, '--cost')).out, /日志从 2026-12-22 19:00 开始，token 和缓存只从那时算起。/);
  const none = makeRoot('report-cost-none');
  cleanups.push(none.cleanup);
  assert.match((await report(none.root, '--cost')).out, /还没有数据库/);
});

// anthropic-web-search as config.js writes it: $0.01 a search, up to 5 in one answer.
function inlineEffective() {
  const eff = anthropicEffective({}, { hardCap: { kind: 'workspace_monthly', usd: 20, prepaidNoReload: true, at: '2000-01-01T00:00:00.000Z' } });
  eff.search = { provider: 'anthropic-web-search', model: null, baseUrl: eff.apiProvider.baseUrl, perAnswer: 5, perDay: 20, price: { requestUsd: 0.01 } };
  for (const g of Object.values(eff.qq.groups)) g.search = true;
  return eff;
}
const effectiveFile = (root) => join(root, '.runtime', 'clo', 'effective.json');

test('--cost: what a search turn costs above the hold of its reply is booked on the search rows by the real gate, and is added back', async () => {
  const r = makeRoot('report-inline', withProviders(enabledConfig(), { active: 'anthropic' }));
  cleanups.push(r.cleanup);
  mkdirSync(dirname(dbOf(r.root)), { recursive: true });
  mkdirSync(dirname(logOf(r.root)), { recursive: true });
  const eff = inlineEffective();
  // By hand at $4, $20 and $5 per million: 80,000 input, 1,500 output and 4,359 cache-write tokens are $0.371795.
  const big = { input: 80000, output: 1500, cacheRead: 0, cacheWrite: 4359, cacheWrite1h: 0, costUsd: null, model: 'claude-opus-5-5', geo: 'global', speed: 'standard' };
  // $0.004 + $0.002 + $0.02 = $0.026, below the hold.
  const small = { ...big, input: 1000, output: 100, cacheWrite: 4000 };
  let next;
  const h = makeHarness({
    dbFile: dbOf(r.root), effective: eff, runtime: 'own', decide: async () => decisionOf(),
    dispatch: async () => ({ started: true, hostError: false, aborted: false, usage: next.usage, inlineSearch: { used: next.used, queries: [], failed: 0, results: 3, cited: [] } }),
  });
  const ask = async (usageOf, used) => {
    next = { usage: usageOf, used };
    const e = await h.sendAndFlush(h.at({ text: '查一下今天的美股指数' }));
    h.advance(20000);
    return h.reservations(e).map((x) => [x.category, x.status, x.held_micros, x.actual_micros]);
  };
  const rows = await ask(big, 3);
  const reply = rows.find(([category]) => category === 'reply');
  const searches = rows.filter(([category, status]) => category === 'search' && status === 'settled');
  // The gate's own rows: the reply stops at its hold, and the searches carry the rest above their fees.
  assert.equal(reply[3], reply[2], 'the reply row stands at its hold');
  assert.ok(reply[3] < 371795);
  assert.equal(searches.length, 3);
  assert.equal(reply[3] + searches.reduce((a, s) => a + s[3], 0), 371795 + 30000, 'nothing is lost between the rows');
  const printed = async () => {
    const { code, out, err } = await clo(r.root, ['report', '--cost', '--days', '1'], { now: () => h.now() + 1000 });
    assert.equal(code, 0, err);
    return out;
  };
  writeFileSync(effectiveFile(r.root), JSON.stringify(eff));
  const one = await printed();
  assert.match(one, /  @ 她：账本里 1 次，每次平均 \$0\.3718，九成在 \$0\.3718 以内。\n/);
  assert.ok(one.includes(`  有 1 次带搜索的回合，token 花费超过了回复自己的预留，超出的 $${((371795 - reply[3]) / 1e6).toFixed(4)} 在账本里记在搜索上；上面的平均已经把它加回来，搜索按次收的钱不在内。`), one);

  // Control: a search turn below its hold adds nothing. Mean of $0.371795 and $0.026.
  const cheap = await ask(small, 2);
  assert.deepEqual(cheap.filter(([c, s]) => c === 'search' && s === 'settled').map((s) => s[3]), [10000, 10000]);
  const two = await printed();
  assert.match(two, /  @ 她：账本里 2 次，每次平均 \$0\.1989，九成在 \$0\.3718 以内。\n/);
  assert.match(two, /  有 1 次带搜索的回合/);
  assert.doesNotMatch(two, /分不出/);

  // A response whose search count cannot be read: the reply's own row keeps the whole cost, and nothing is added twice.
  await ask(big, null);
  const three = await printed();
  assert.match(three, /  @ 她：账本里 3 次，每次平均 \$0\.2565，九成在 \$0\.3718 以内。\n/);
  assert.match(three, /  有 1 次带搜索的回合，token 花费超过了/);

  // Search off today, and its lock still there: the fee comes from the lock. With neither, no figure is made up.
  const off = structuredClone(eff);
  delete off.search;
  writeFileSync(effectiveFile(r.root), JSON.stringify(off));
  const lockFile = join(r.root, 'versions.lock.json');
  const lock = JSON.parse(readFileSync(lockFile, 'utf8'));
  assert.match(await printed(), /  有 1 次带搜索的回合，token 花费可能超过了回复自己的预留；现在读不到每次搜索的价格，分不出超出多少，没有算进上面的平均，实际可能更高。/);
  lock.models = { ...lock.models, locks: { ...lock.models?.locks, searchAnthropic: { id: 'anthropic-web-search', price: { requestUsd: 0.01 } } } };
  writeFileSync(lockFile, JSON.stringify(lock));
  assert.match(await printed(), /  有 1 次带搜索的回合，token 花费超过了回复自己的预留/);
  await h.close();
});

test('--cost, the ledger figures: a hold is never in an average, whether it is open or was settled at the hold', () => {
  const row = (k, over) => ({ k, day: '2026-12-22', category: 'reply', status: 'settled', source: 'computed', model: OPUS, held: 100, micros: 40, ...over });
  const got = primaryCosts([
    row('a'), row('b', { status: 'unsettled', source: null, micros: 100 }), row('c', { status: 'held', source: null, micros: 100 }), row('d', { source: 'manual', micros: 100 }),
    row('e', { source: 'key_changed', micros: 100 }), row('f', { source: 'baseline_expired', micros: 100 }), row('g', { source: 'usage' }), row('g', { category: 'reply_retry', source: 'usage', micros: 2 }),
    // Another search interface's rows never touch the reply's figure.
    row('a', { category: 'search', model: 'perplexity-search-api', micros: 50000 }), row(null), row('old', { day: '2026-12-01' }),
  ], 10000, { first: '2026-12-22', last: '2026-12-22' });
  assert.deepEqual([...got].map(([k, c]) => [k.trim(), c.held, c.micros, c.over, c.unsplit]), [
    ['a', false, 40, 0, false], ['b', true, 100, 0, false], ['c', true, 100, 0, false], ['d', true, 100, 0, false], ['e', true, 100, 0, false], ['f', true, 100, 0, false],
    ['g', false, 42, 0, false], ['9', false, 40, 0, false],
  ]);
});

test('--cost on Anthropic: the fetched price counts over the locked one; an old line is a search turn by its claim; a model with no locked price', async () => {
  const cfg = withProviders(baseConfig(), { active: 'anthropic', anthropicBaseUrl: 'http://127.0.0.1:9' });
  const r = makeRoot('report-anthropic', cfg);
  cleanups.push(r.cleanup);
  const { root } = r;
  recordProvider(root);
  writePriceBook(root);
  mkdirSync(dirname(logOf(root)), { recursive: true });
  const lock = await clo(root, ['model', 'lock', '--provider', 'anthropic', '--confirm-price']);
  assert.equal(lock.code, 0, lock.err);
  assert.equal((await clo(root, ['apply'])).code, 0);
  const keys = withDb(root, (store) => [
    addEvent(store, 'A1', { at: NOW - 2 * HOUR, cls: 'at', answeredAfter: 1000, costs: [{ actual: 30000 }] }),
    addEvent(store, 'A2', { at: NOW - HOUR, cls: 'at', answeredAfter: 1000, costs: [{ actual: 30000 }] }),
  ], { now: () => NOW });
  const call = (key, start) => {
    const { event, ...data } = usage(start, { eventKey: key, model: 'claude-opus-5-5', inputTokens: 0, outputTokens: 0 });
    return line(event, data, data.t);
  };
  // Lines from before maxUses was logged. The first had claims for its searches, the second was refused them.
  writeFileSync(logOf(root), [
    line('search_inline_claim', { eventKey: keys[0], count: 3 }, NOW - 2 * HOUR), call(keys[0], NOW - 2 * HOUR),
    line('search_inline_claim', { eventKey: keys[1], count: 0, reason: 'day_cap' }, NOW - HOUR), call(keys[1], NOW - HOUR),
  ].join(''));
  // Control: 4,000 cache-write tokens at the locked $5 per million.
  const locked = (await report(root, '--cost', '--days', '1')).out;
  assert.match(locked, /缓存写入 4,000 token \$0\.0200/);
  assert.match(locked, /    其中带搜索工具的 1 次，平均 \$0\.0200；带图的 0 次/);
  // A fetched card: $6 per million.
  const card = { inputPerM: 5, outputPerM: 25, cacheReadPerM: 0.5, cacheWritePerM: 6, cacheWrite1hPerM: 10 };
  withDb(root, (store) => store.setControl(PRICE_FETCHED_KEY, JSON.stringify({ fetchedAt: NOW - HOUR, url: 'http://127.0.0.1:9/pricing.md', cards: { 'claude-opus-5-5': card } }), 'test'));
  const fetched = (await report(root, '--cost', '--days', '1')).out;
  assert.match(fetched, /缓存写入 4,000 token \$0\.0240/);
  assert.match(fetched, /重写 1 次（缓存写入 \$0\.0240）/);
  // The same install with its price gone: token counts, and no money beside them.
  const eff = JSON.parse(readFileSync(effectiveFile(root), 'utf8'));
  eff.models.primary.price = null;
  writeFileSync(effectiveFile(root), JSON.stringify(eff));
  const bare = (await report(root, '--cost', '--days', '1')).out;
  assert.match(bare, /现在的主模型没有锁定的价格，token 对应的金额算不出来，下面只有 token 数。/);
  assert.match(bare, /每次平均：缓存写入 4,000 token｜缓存读取 0 token｜/);
  assert.doesNotMatch(bare, /token \$|缓存写入 \$|undefined|NaN/);
  assert.equal(configOf(root).activeProvider, 'anthropic');
});

test('--cost: a send record kept for less than the period is said; an uncertain send is not called unsent; a call that read and wrote the cache has its own figure', async () => {
  const cfg = enabledConfig();
  const fill = (store) => {
    const key = addEvent(store, 'U1', { at: NOW - HOUR, cls: 'at', state: 'failed', reason: 'send_uncertain', costs: [{ actual: 35000 }] });
    const { rows } = store.insertSendParts({ eventKey: key, groupKey: store.key(GROUP_ID), kind: 'reply', parts: [{ textSha: 'x' }], now: NOW - HOUR });
    store.markSend(rows[0].sendId, 'sending');
    store.markSend(rows[0].sendId, 'uncertain');
    addEvent(store, 'U2', { at: NOW - HOUR, cls: 'interject', state: 'failed', reason: 'send_uncertain', costs: [{ actual: 5000 }] });
    // Every call of this kind stands at its hold: there is no average to give.
    addEvent(store, 'U3', { at: NOW - HOUR, cls: 'name_addressed', state: 'failed', reason: 'host_error', costs: [{ status: 'unsettled', held: 60000 }] });
  };
  const root = rootWith('report-uncertain', fill, cfg);
  writeFileSync(logOf(root), [usage(NOW - 5 * HOUR), usage(NOW - HOUR, { cacheReadTokens: 4359, cacheWriteTokens: 8000 })].map((u) => line('turn_usage', u, u.t)).join(''));
  assert.equal((await clo(root, ['model', 'refresh'], { fetch: fakeProvider().fetch })).code, 0);
  const { out } = await report(root, '--cost');
  assert.match(out, /花了钱但没有确认发出回复（[^\n]*\n  主模型算了钱，没有一段确认发出：3 条，共 \$0\.1000/);
  assert.match(out, /    2 条 \$0\.0400  发送结果不确定，可能已经发出，没有重发/);
  assert.doesNotMatch(out, /没发出去|没有发出回复/);
  assert.match(out, /  叫名字：账本里 1 次，都没收到用量或还在进行，按预留额共 \$0\.0600，算不出平均。/);
  assert.match(out, /  超过 60 分钟：1 次，读到缓存 0 次，又读又写 1 次（缓存写入 \$0\.0500），重写 0 次。\n/);
  assert.match(out, /“又读又写”不能当作前面的缓存还在：带搜索的回合里，读到的可能是它自己这一次刚写的。/);
  assert.doesNotMatch(out, /发送记录只保留/, 'control: sends are kept as long as events');
  assert.match((await report(root)).out, /主模型没说话，或没有确认发出 1｜接了话 0/);

  const short = enabledConfig();
  short.retention = { ...short.retention, sendDays: 2 };
  const cut = rootWith('report-cost-sends', fill, short);
  assert.match((await report(cut, '--cost', '--days', '7')).out, /发送记录只保留 2 天，“花了钱但没有确认发出回复”一块里，那之前的消息会多算。/);
  assert.doesNotMatch((await report(cut, '--cost', '--days', '1')).out, /发送记录只保留/);
});
