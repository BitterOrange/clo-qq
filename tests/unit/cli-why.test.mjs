// clo why: how each message ended, the steps of one, and a Chinese sentence for every code the source can write.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { nextOf, stepOf } from '../../src/cli/why.mjs';
import {
  ALERT_TEXT, CALL_REASONS, CODE_ERR_TEXT, DECISION_REASONS, FOLDED_ALERT, IMAGE_REASONS, IMAGE_STATES, LINE_TEXT, outcomeText, SEARCH_REASONS, SEND_REASONS,
  SOURCE_BY_TEXT,
} from '../../src/cli/reasons.mjs';
import { FOLLOWUP_CLOSED, FOLLOWUP_NOT, FOLLOWUP_REOPEN, FUNNEL_STAGE, FUNNEL_STAGE_TEXT, FUNNEL_STAGES, funnelStageOf, QUOTE_REPORT_STATE, QUOTE_REPORT_VIA } from '../../src/cli/reasons.mjs';
import { CODE_ERR_CODES } from '../../src/clo-plugin/lib/core/providers/anthropicAdapter.js';
import { FIXED_LINE_KEYS } from '../../src/clo-plugin/lib/core/contentPolicy.js';
import { TEXT_KEY_MIN_CHARS } from '../../src/clo-plugin/lib/core/context.js';
import { NON_TERMINAL_STATES, SCHEMA_VERSION, TERMINAL_STATES } from '../../src/clo-plugin/lib/core/store.js';
import { RESULT_REASONS } from '../../src/clo-plugin/lib/core/providers/registry.js';
import { clo, dbOf, enabledConfig, GROUP_ID, makeRoot, ROOT, withDb } from './_cli-helper.mjs';

const { parse } = await import(pathToFileURL(join(ROOT, 'tests', 'tooling', 'node_modules', 'acorn', 'dist', 'acorn.mjs')).href);

const NOW = Date.parse('2026-12-22T12:00:00Z');
const OTHER_GROUP = 'FAKEOTHERGROUP000CCC';
const cleanups = [];
after(() => cleanups.forEach((f) => f()));

const logOf = (root) => join(root, '.runtime', 'logs', 'events.jsonl');
const lineOf = (event, t, data) => `${JSON.stringify({ ...data, event, pid: 1, t, gen: 'g' })}\n`;

// Rows as the bot leaves them: one event per entry of list, oldest first, a minute apart.
function seed(label, list, { config = enabledConfig() } = {}) {
  const r = makeRoot(label, config);
  cleanups.push(r.cleanup);
  mkdirSync(dirname(dbOf(r.root)), { recursive: true });
  const keys = [];
  let at = NOW - list.length * 60000;
  withDb(r.root, (store) => {
    for (const [i, e] of list.entries()) {
      const eventKey = store.key(`FAKEMESSAGEID${i}`);
      const groupKey = store.key(e.group ?? GROUP_ID);
      keys.push(eventKey);
      store.claimEvent({ eventKey, groupKey, msgTs: at, receivedAt: at });
      if (e.cls) store.setClass(eventKey, e.cls);
      for (const kind of e.sends ?? []) {
        const { rows } = store.insertSendParts({ eventKey, groupKey, kind: kind.kind, parts: [{ textSha: 'x' }], now: at });
        store.markSend(rows[0].sendId, 'sending');
        store.markSend(rows[0].sendId, kind.state ?? 'sent', { qqCode: kind.qqCode ?? null });
      }
      for (const [n, c] of (e.costs ?? []).entries()) {
        store.q(`INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, event_key, model, run_gen, created_at)
                 VALUES (?, '2026-12-22', '2026-12-22', ?, ?, ?, ?, ?, ?, ?, 'g', ?)`)
          .run(`${eventKey}:${n}`, c.tier ?? 'addressed', c.category, c.held ?? 900000, c.actual ?? null, c.status ?? 'settled', eventKey, c.model ?? null, at);
      }
      store.transition(eventKey, 'received', e.state, { reason: e.reason ?? null, mergedInto: e.mergedInto === undefined ? null : keys[e.mergedInto] });
      at += 60000;
    }
  }, { now: () => at });
  mkdirSync(dirname(logOf(r.root)), { recursive: true });
  return { root: r.root, keys };
}
const why = (root, ...args) => clo(root, ['why', ...args], { now: () => NOW });
const rowsOf = (out) => out.split('\n').filter((l) => /^\s*\d+  \d\d-\d\d /.test(l));

describe('the list', () => {
  const answered = { cls: 'at', state: 'completed', reason: 'sent', sends: [{ kind: 'reply' }], costs: [{ category: 'reply', actual: 21300 }, { category: 'decision', actual: 200 }] };
  const over = { cls: 'reply_bot', state: 'skipped', reason: 'sender_rate', sends: [{ kind: 'fixed_line' }] };
  const chat = { cls: 'ordinary', state: 'skipped', reason: 'cooldown' };

  test('newest last, numbered back from the newest, with kind, group, outcome and cost', async () => {
    const { root, keys } = seed('why-list', [answered, { ...chat, group: OTHER_GROUP }, over, { cls: 'name_addressed', state: 'failed', reason: 'host_error', costs: [{ category: 'reply', status: 'unsettled', held: 500000 }] }]);
    const { code, out, err } = await why(root);
    assert.equal(code, 0, err);
    const rows = rowsOf(out);
    assert.equal(rows.length, 4);
    assert.match(rows[0], /^4  12-22 19:56:00  测试群  @ 她  已回复  \$0\.0215  \[[0-9a-f]{8}\]$/);
    assert.match(rows[1], /^3 .*不在名单的群 [0-9a-f]{8}  普通消息  刚插过话，还在冷却  \$0\.0000/);
    assert.match(rows[2], /^2 .*回复她  这个人这个钟点的回答次数用完了；发了一句固定说明/);
    assert.match(rows[3], /^1 .*叫名字  模型接口出错.*\$0\.5000（含预留）/);
    assert.ok(rows[0].endsWith(`[${keys[0].slice(0, 8)}]`));
    assert.match(out, /不留记录/);
    assert.match(out, /默认保留 14 天/);
    for (const raw of [GROUP_ID, OTHER_GROUP, 'FAKEMESSAGEID', root]) assert.ok(!out.includes(raw), `printed ${raw}`);
  });

  test('--unanswered, --group and --n narrow it without changing the numbers', async () => {
    const { root } = seed('why-filter', [over, chat, answered, { cls: 'name', state: 'merged', reason: 'merged', mergedInto: 2 }, { state: 'stale', reason: 'old' }, { cls: 'at', state: 'queued' }, { ...over, group: OTHER_GROUP }]);
    const nums = (out) => rowsOf(out).map((l) => Number(l.trim().split(' ')[0]));
    assert.deepEqual(nums((await why(root)).out), [7, 6, 5, 4, 3, 2, 1]);
    // Not the chat, not the answered one, not the merged one, not the one still under way.
    assert.deepEqual(nums((await why(root, '--unanswered')).out), [7, 3, 1]);
    assert.deepEqual(nums((await why(root, '--group', '测试群', '--unanswered')).out), [7, 3]);
    assert.deepEqual(nums((await why(root, '--n', '2')).out), [2, 1]);
    assert.match((await why(root, '7')).out, /^第 7 条/);
    for (const bad of [['--n', '0'], ['--n', 'x'], ['--n', '201'], ['--group', '没有的群'], ['99'], ['zz!'], ['1', '2']]) {
      const r = await why(root, ...bad);
      assert.equal(r.code, 1, bad.join(' '));
      assert.equal(r.out, '');
    }
  });

  test('a crisis reply reads like any other, and its alert is not shown beside it', async () => {
    const turn = { state: 'completed', reason: 'sent', sends: [{ kind: 'reply' }] };
    const { root, keys } = seed('why-neutral', [
      { ...turn, cls: 'interject', costs: [{ category: 'reply', actual: 9000, tier: 'interject' }] },
      { ...turn, cls: 'ordinary', costs: [{ category: 'reply', actual: 9000, tier: 'addressed' }] },
      { cls: 'at', state: 'skipped', reason: 'sender_rate' },
      { cls: 'ordinary', state: 'skipped', reason: 'budget' },
      { cls: 'ordinary', state: 'skipped', reason: 'budget', sends: [{ kind: 'fixed_line' }] },
    ]);
    withDb(root, (store) => {
      store.addAlert('crisis_refused', { eventKey: keys[2], reason: 'sender_rate' });
      store.addAlert('model_failed', { eventKey: keys[2] });
    }, { now: () => NOW });
    const rows = rowsOf((await why(root)).out).map((l) => l.replace(/^\S+ {2}\S+ \S+/, '').replace(/\[.*/, ''));
    assert.equal(rows[0], rows[1]);
    assert.equal(rows[3], rows[4]);
    const one = (await why(root, '3')).out;
    assert.match(one, /模型没有给出回复/, 'the other alert is shown');
    assert.doesNotMatch(one, /crisis|危险|代码/);
    const steps = (await why(root, '4')).out;
    assert.match(steps, /插话/);
    assert.doesNotMatch(steps, /addressed|interject|crisis/);
  });

  test('no database, an empty one and one from a newer build', async () => {
    const r = makeRoot('why-none');
    cleanups.push(r.cleanup);
    const none = await why(r.root);
    assert.equal(none.code, 0);
    assert.match(none.out, /还没有数据库/);
    assert.throws(() => readFileSync(dbOf(r.root)), /ENOENT/);
    mkdirSync(dirname(dbOf(r.root)), { recursive: true });
    writeFileSync(dbOf(r.root), '');
    assert.match((await why(r.root)).out, /还没有数据库/);
    writeFileSync(dbOf(r.root), 'not a database at all, but long enough to be read as a header, or so it says here.');
    const broken = await why(r.root);
    assert.equal(broken.code, 1);
    assert.match(broken.err, /打不开/);
    const { root } = seed('why-newer', [chat]);
    assert.equal((await why(root)).code, 0);
    withDb(root, (store) => store.db.exec(`PRAGMA user_version=${SCHEMA_VERSION + 1}`));
    const newer = await why(root);
    assert.equal(newer.code, 1);
    assert.match(newer.err, /更新的版本/);
  });

  test('a broken config.json costs the group names only', async () => {
    const { root } = seed('why-config', [answered]);
    writeFileSync(join(root, 'config.json'), '{');
    const { code, out } = await why(root);
    assert.equal(code, 0);
    assert.match(out, /不在名单的群/);
    assert.equal((await why(root, '--group', '测试群')).code, 1);
  });
});

describe('one message', () => {
  test('its steps, sends, costs, alerts and the next command', async () => {
    const { root, keys } = seed('why-one', [
      { cls: 'at', state: 'skipped', reason: 'paid_paused' },
      { cls: 'at', state: 'completed', reason: 'sent', sends: [{ kind: 'reply' }], costs: [{ category: 'reply', actual: 21300, model: 'claude-opus-5-5' }, { category: 'search', status: 'released' }, { category: 'search', status: 'released' }] },
    ]);
    const [paused, key] = keys;
    const t = NOW - 60000;
    const all = [
      ['quote', { state: 'member' }], ['decision', { reason: null, durationMs: 800 }], ['search_inline_claim', { count: 5, reason: null }],
      ['image_read', { kind: 'quoted', state: 'too_long', reason: 'side', host: 'multimedia.nt.qq.com.cn', bytes: null }],
      ['turn_model', { kind: 'ok', reason: null, status: 200, model: 'claude-opus-5-5', durationMs: 12300, state: 'length' }],
      ['turn_usage', { inputTokens: 1000, cacheReadTokens: 3000, cacheWriteTokens: 0, outputTokens: 500 }],
      ['search_inline', { calls: 3, requests: 3, failed: 1, errors: 1, results: 20, count: 2, shape: 'x' }],
      ['turn_length', { reason: 'length' }], ['turn_source', { state: 'used', reason: 'citations' }], ['gate_end', { state: 'x' }],
    ];
    // The older half sits in a rotated file, with a damaged line, and another message's line is beside them.
    const text = all.map(([event, data], i) => lineOf(event, t + i * 1000, { eventKey: key, ...data }));
    writeFileSync(`${logOf(root)}.1`, `{broken\n${text.slice(0, 4).join('')}`);
    writeFileSync(logOf(root), text.slice(4).join('') + lineOf('turn_model', t, { eventKey: paused, kind: 'error', reason: 'network' }) + '{"eventKey":"');
    withDb(root, (store) => {
      store.setControl('paid_paused', 'usage_missing', 'test');
      store.addAlert('image_rejected', { eventKey: key });
    }, { now: () => NOW });

    const { out, err, code } = await why(root, key.slice(0, 10));
    assert.equal(code, 0, err);
    for (const want of ['引用的是群友的话', '判定模型：答复正常，0.8 秒', '这一轮她可以自己搜，最多 5 次', '引用的图：尺寸太大，没看（边长太大）',
      '模型答完：claude-opus-5-5，12.3 秒，到输出上限，被截断', '输入 4000 token（75% 读自缓存），输出 500 token', '搜了 3 次，失败 1 次，结果 20 条，回复引用了 2 个来源',
      '末尾加了来源', '回复，第 1 段：已发出', '回复（claude-opus-5-5）：$0.0213', '搜索：没有用，预留已退回（这样的 2 笔）', '带图的请求被服务方拒收']) assert.ok(out.includes(want), `${want}\n${out}`);
    assert.doesNotMatch(out, /网络中断|代码|undefined|null|gate_end|multimedia/);
    assert.equal(out.match(/截断/g).length, 1);

    const other = (await why(root, '2')).out;
    assert.match(other, /网络中断/);
    assert.match(other, /下一步：.*usage_missing.*clo budget accept-unsettled/);
    withDb(root, (store) => store.delControl('paid_paused'));
    assert.match((await why(root, '2')).out, /下一步：现在已经不在暂停/);
  });

  test('without logs the rows still tell it, and a partial or doubtful send says so', async () => {
    const { root } = seed('why-nolog', [
      { cls: 'at', state: 'failed', reason: 'deadline', sends: [{ kind: 'reply' }, { kind: 'reply', state: 'aborted' }] },
      { cls: 'at', state: 'failed', reason: 'send_uncertain', sends: [{ kind: 'reply', state: 'uncertain', qqCode: 1234 }] },
    ]);
    const partial = (await why(root, '2')).out;
    assert.match(partial, /结果：只发出了一部分：快到 5 分钟/);
    assert.match(partial, /没有日志文件/);
    const doubt = (await why(root, '1')).out;
    assert.match(doubt, /结果：发送结果不确定/);
    assert.match(doubt, /结果不确定（QQ 错误码 1234）/);
    writeFileSync(logOf(root), lineOf('bot_stop', NOW, {}));
    assert.match((await why(root, '1')).out, /日志里没有这条消息的记录/);
  });

  test('a decision line with no event key, as older builds wrote it, is not taken for this message', async () => {
    const { root, keys } = seed('why-old', [{ cls: 'name', state: 'skipped', reason: 'decision_skip', costs: [{ category: 'decision', actual: 150 }] }]);
    writeFileSync(logOf(root), lineOf('decision', NOW, { reason: 'timeout' }) + lineOf('turn_end', NOW, { eventKey: keys[0], tier: 'named' }));
    const { out } = await why(root, '1');
    assert.match(out, /判定：\$0\.0001|判定：\$0\.0002/);
    assert.doesNotMatch(out, /超时|named/);
  });

  test('works beside an open store and changes neither the database nor the log', async () => {
    const { root } = seed('why-readonly', [{ cls: 'at', state: 'completed', reason: 'sent' }]);
    appendFileSync(logOf(root), lineOf('bot_stop', NOW, {}));
    const files = () => [dbOf(root), logOf(root)].map((f) => readFileSync(f).toString('base64')).join('|');
    const before = files();
    const effective = readdirSync(join(root, '.runtime'));
    await why(root);
    await why(root, '1');
    assert.equal(files(), before);
    assert.deepEqual(readdirSync(join(root, '.runtime')), effective);
    // The bot holds the file and has just written: the new row is seen, and the writer is not blocked.
    const { openStore } = await import('../../src/clo-plugin/lib/core/store.js');
    const store = openStore(dbOf(root), { now: () => NOW });
    try {
      store.claimEvent({ eventKey: store.key('FAKEMESSAGEIDLIVE'), groupKey: store.key(GROUP_ID), receivedAt: NOW });
      assert.match((await why(root)).out, /1 .*还在处理/);
      store.setControl('x', '1');
    } finally {
      store.close();
    }
  });

  test('an unknown code is shown as itself, and text that is no code is not shown at all', () => {
    assert.equal(outcomeText('skipped', 'brand_new_reason'), '原因代码 brand_new_reason');
    assert.equal(outcomeText('skipped', 'sender_rate'), '这个人这个钟点的回答次数用完了');
    assert.equal(stepOf({ event: 'brand_new', state: 'on', reason: '谁说的一句话' }), 'brand_new state=on reason=?');
    assert.match(stepOf({ event: 'image_read', state: 'shrunk_new', reason: null }), /代码 shrunk_new/);
    assert.match(outcomeText('policy_dropped', 'leak.secret'), /规则 leak\.secret/);
  });
});

// ---- every code in the source has a sentence ----

const LIB = join(ROOT, 'src', 'clo-plugin', 'lib');
const sourceOf = (rel) => readFileSync(join(LIB, rel), 'utf8');
const EVENT_FILES = ['core/gate.js', 'core/rules.js', 'core/decision.js', 'core/store.js', 'core/turn.js', 'channels/qq/exit.js'];

function walk(node, visit, parents = []) {
  if (!node || typeof node.type !== 'string') return;
  visit(node, parents);
  for (const v of Object.values(node)) {
    for (const child of Array.isArray(v) ? v : [v]) if (child && typeof child === 'object') walk(child, visit, [...parents, node]);
  }
}
const treeOf = (text) => parse(text, { ecmaVersion: 'latest', sourceType: 'module', allowHashBang: true });
// The strings an expression can come to, as far as they are written in it.
function strings(node) {
  if (!node) return [];
  if (node.type === 'Literal') return typeof node.value === 'string' ? [node.value] : [];
  if (node.type === 'ConditionalExpression') return [...strings(node.consequent), ...strings(node.alternate)];
  if (node.type === 'LogicalExpression') return [...strings(node.left), ...strings(node.right)];
  return [];
}
const nameOf = (callee) => callee.name ?? callee.property?.name;
const prop = (obj, name) => obj.properties.find((p) => p.type === 'Property' && !p.computed && (p.key.name ?? p.key.value) === name)?.value;

// What can reach events.reason. Broad on purpose: a reason is wherever a { reason } is built or an ending is called with
// one, outside a log line and an alert.
const ENDING_ARG = { end: 3, stop: 1, endAll: 1, finishRefused: 1, refuse: 'last', drop: 1, Refused: 0 };
function eventReasons(text) {
  const out = new Set();
  walk(treeOf(text), (node, parents) => {
    if (node.type === 'CallExpression' || node.type === 'NewExpression') {
      const at = Object.hasOwn(ENDING_ARG, nameOf(node.callee) ?? '') ? ENDING_ARG[nameOf(node.callee)] : null;
      if (at !== null) for (const s of strings(at === 'last' ? node.arguments.at(-1) : node.arguments[at])) out.add(s);
    }
    // A const reason = ... goes into an ending built further down.
    if (node.type === 'VariableDeclarator' && node.id.name === 'reason') strings(node.init).forEach((s) => out.add(s));
    // { sent, reason } is how a single line went: it is logged, or stored as notice_<reason> (the next test).
    if (node.type === 'ObjectExpression' && prop(node, 'reason') && !prop(node, 'sent')) {
      const call = parents.at(-1)?.type === 'CallExpression' ? nameOf(parents.at(-1).callee) : null;
      if (!['log', 'addAlert', 'alertOnce', 'alert'].includes(call)) for (const s of strings(prop(node, 'reason'))) out.add(s);
    }
    if (node.type === 'FunctionDeclaration' && node.id.name === 'staleReason') walk(node.body, (n) => { if (n.type === 'ReturnStatement') strings(n.argument).forEach((s) => out.add(s)); });
    if (node.type === 'VariableDeclarator' && ['WOULD', 'STORED_REASON'].includes(node.id.name)) node.init.properties.forEach((p) => strings(p.value).forEach((s) => out.add(s)));
  });
  for (const m of text.matchAll(/SET [^"`]*reason='([a-z_]+)'/g)) out.add(m[1]);
  return out;
}

// Found by the scan, but never on a row.
const NOT_IN_A_ROW = new Set([
  'gone', 'prerule', 'noise', 'flood', // never written, or stored as rule
  'no_parts', 'account_minute', 'account_hour', 'group_minute', // the store's answers to the exit, which ends as send_rate
  'unreadable', 'channel_transform', // a check's and the reply buffer's own answers
  'error', // of the log line the next test reads
]);
const missingEvents = (codes) => [...codes].filter((c) => /^原因代码/.test(outcomeText('skipped', c)) && !NOT_IN_A_ROW.has(c));

test('every reason the source can put on a row has a sentence', () => {
  const codes = new Set(EVENT_FILES.flatMap((f) => [...eventReasons(sourceOf(f))]));
  // The scan sees each way a reason is written.
  for (const known of ['sender_rate', 'cmd_owner', 'old', 'restart', 'would_at', 'rule', 'cooldown', 'interject_off', 'decision_skip', 'budget', 'policy_sentinel', 'send_uncertain', 'required_no_text', 'deadline', 'sent', 'paused']) {
    assert.ok(codes.has(known), `the scan missed ${known}`);
  }
  assert.ok(codes.size > 70, String(codes.size));
  assert.deepEqual(missingEvents(codes), []);
  // Planted: a new reason in any of those shapes is caught.
  const planted = "end(rec, 'queued', 'skipped', x ? 'new_a' : 'budget'); refuse('new_b'); throw new Refused('new_c'); const r = { state: 'failed', reason: 'new_d' }; log('x', { reason: 'only_logged' });";
  assert.deepEqual(missingEvents(eventReasons(planted)), ['new_a', 'new_b', 'new_c', 'new_d']);
  for (const s of [...TERMINAL_STATES, ...NON_TERMINAL_STATES]) assert.doesNotMatch(outcomeText(s, 'sender_rate'), /代码/);
});

test('every refusal of a line, notice or send has a sentence', () => {
  const codes = new Set();
  walk(treeOf(sourceOf('channels/qq/exit.js')), (node) => {
    if (node.type === 'ObjectExpression' && ['sent', 'action', 'ok'].some((k) => prop(node, k))) strings(prop(node, 'reason')).forEach((s) => codes.add(s));
    if (node.type !== 'CallExpression') return;
    const at = { fail: 0, drop: 2 }[nameOf(node.callee)];
    if (at !== undefined) strings(node.arguments[at]).forEach((s) => codes.add(s));
    if (nameOf(node.callee) === 'log' && ['exit_drop', 'fixed_line', 'command_ack', 'exit_wait'].includes(node.arguments[0].value)) strings(prop(node.arguments[1], 'reason')).forEach((s) => codes.add(s));
  });
  walk(treeOf(sourceOf('core/store.js')), (node) => {
    if (node.type === 'FunctionDeclaration' && node.id.name === 'insertSendParts') walk(node, (n) => { if (n.type === 'ObjectExpression') strings(prop(n, 'reason')).forEach((s) => codes.add(s)); });
  });
  for (const known of ['stopped', 'failline_rate', 'group_minute', 'notice_too_long', 'event_state', 'member_line_policy']) assert.ok(codes.has(known), known);
  assert.deepEqual([...codes].filter((c) => !Object.hasOwn(SEND_REASONS, c)), []);
  assert.match(outcomeText('failed', 'notice_send_rate'), /群告知没有发完：到了发送上限/);
  assert.deepEqual(FIXED_LINE_KEYS.filter((k) => !Object.hasOwn(LINE_TEXT, k)), []);
});

test('every decision, search, picture and model code has a sentence', () => {
  const gather = (rel, pick) => {
    const codes = new Set();
    walk(treeOf(sourceOf(rel)), (node, parents) => pick(node, parents).forEach((s) => codes.add(s)));
    return codes;
  };
  const args = (name, at) => (n) => ((n.type === 'CallExpression' || n.type === 'NewExpression') && nameOf(n.callee) === name ? strings(n.arguments[at]) : []);
  const inside = (fn) => (n, parents) => (n.type === 'ObjectExpression' && parents.some((p) => p.type === 'FunctionDeclaration' && p.id.name === fn) ? strings(prop(n, 'reason')) : []);
  const miss = (codes, ...tables) => [...codes].filter((c) => !tables.some((t) => Object.hasOwn(t, c)));

  const decision = gather('core/decision.js', args('skip', 0));
  assert.ok(decision.has('timeout'));
  assert.deepEqual(miss(decision, DECISION_REASONS), []);

  const claims = new Set([...gather('core/ledger.js', args('SearchRefused', 0)), ...['claimSearch', 'claimSearchRetry', 'reserveRow'].flatMap((f) => [...gather('core/ledger.js', inside(f))])]);
  walk(treeOf(sourceOf('core/ledger.js')), (n) => {
    if (n.type === 'FunctionDeclaration' && n.id.name === 'searchRoomReason') walk(n, (m) => { if (m.type === 'ReturnStatement') strings(m.argument).forEach((s) => claims.add(s)); });
  });
  for (const known of ['day_cap', 'search_off', 'total', 'paid_paused']) assert.ok(claims.has(known), known);
  assert.deepEqual(miss(claims, SEARCH_REASONS), []);
  assert.deepEqual(miss(['search_cap_paused', 'hard_cap_unverified'], SEARCH_REASONS), []);

  const queries = gather('core/search.js', inside('cleanQuery'));
  assert.ok(queries.has('digits'));
  assert.deepEqual(miss(queries, SEARCH_REASONS), []);
  const calls = gather('core/search.js', (n) => (n.type === 'CallExpression' && nameOf(n.callee) === 'log' && n.arguments[0].value === 'search_call' ? strings(prop(n.arguments[1], 'reason')) : []));
  assert.ok(calls.has('turn_refused'));
  assert.deepEqual(miss(calls, SEARCH_REASONS), []);

  assert.deepEqual(miss(Object.values(RESULT_REASONS).flat().filter(Boolean), CALL_REASONS), []);
  for (const f of ['searchAdapter.js', 'perplexitySearchAdapter.js', 'anthropicAdapter.js', 'openrouterAdapter.js']) {
    assert.deepEqual(miss(gather(`core/providers/${f}`, (n) => (n.type === 'ObjectExpression' && prop(n, 'kind') ? strings(prop(n, 'reason')) : [])), CALL_REASONS), [], f);
  }

  // The inline search: the class of a failed code run (every code of the list, and every string codeErrOf returns),
  // and the signal that named a reply's sources.
  const inFunction = (fn) => (n, parents) => (n.type === 'ReturnStatement' && parents.some((p) => p.type === 'FunctionDeclaration' && p.id.name === fn) ? strings(n.argument) : []);
  const codeErrs = gather('core/providers/anthropicAdapter.js', inFunction('codeErrOf'));
  for (const known of ['timeout', 'tool', 'empty', 'other', 'max_uses']) assert.ok(codeErrs.has(known), known);
  assert.deepEqual(miss(codeErrs, CODE_ERR_TEXT), []);
  assert.equal(CODE_ERR_CODES.length, 21);
  assert.deepEqual(miss(CODE_ERR_CODES, CODE_ERR_TEXT), []);
  assert.deepEqual(Object.keys(CODE_ERR_TEXT).filter((k) => !CODE_ERR_CODES.includes(k)), [], 'and no sentence for a code that does not exist');
  const sourceBy = gather('core/providers/anthropicAdapter.js', (n) => [...(n.type === 'ObjectExpression' && prop(n, 'citedBy') ? strings(prop(n, 'citedBy')) : []), ...args('add', 1)(n)]);
  assert.deepEqual([...sourceBy].sort(), ['both', 'citations', 'links']);
  assert.deepEqual(miss(sourceBy, SOURCE_BY_TEXT), []);

  const image = (at) => gather('channels/qq/imageFetch.js', args('out', at));
  assert.ok(image(0).has('too_big') && image(1).has('redirect'));
  assert.deepEqual(miss(image(0), IMAGE_STATES), []);
  assert.deepEqual(miss(image(1), IMAGE_REASONS), []);
});

test('the follow-up step: every code of its log line has a sentence, and none stands for a code that does not exist', () => {
  const [closed, not, states] = [new Set(['none', 'gone', 'off']), new Set(), new Set()];
  walk(treeOf(sourceOf('core/followup.js')), (n, parents) => {
    if (n.type === 'ObjectExpression' && prop(n, 'anchor')) strings(prop(n, 'why')).forEach((s) => closed.add(s));
    if (n.type === 'ReturnStatement' && parents.some((p) => p.type === 'FunctionDeclaration' && p.id.name === 'notFollowUp')) strings(n.argument).forEach((s) => not.add(s));
  });
  const [gate, counts] = [new Set(), new Set()];
  walk(treeOf(sourceOf('core/gate.js')), (n, parents) => {
    if (n.type === 'AssignmentExpression' && n.left.name === 'why' && parents.some((p) => p.type === 'FunctionDeclaration' && p.id.name === 'betterPlain')) strings(n.right).forEach((s) => counts.add(s));
    if (n.type === 'ObjectExpression' && parents.some((p) => p.type === 'FunctionDeclaration' && p.id.name === 'followUpOf')) strings(prop(n, 'why')).forEach((s) => gate.add(s));
    if (n.type === 'CallExpression' && nameOf(n.callee) === 'logFollowUp') strings(n.arguments[1]).forEach((s) => states.add(s));
  });
  assert.deepEqual([...gate].sort(), ['gone', 'off']);
  assert.deepEqual([...counts].sort(), ['decision_cap', 'sender_rate']);
  counts.forEach((s) => closed.add(s));
  assert.deepEqual([...closed].sort(), Object.keys(FOLLOWUP_CLOSED).sort());
  assert.deepEqual([...not].sort(), Object.keys(FOLLOWUP_NOT).sort());
  assert.deepEqual([...states].sort(), ['closed', 'judged', 'not_candidate']);
  const step = (over) => stepOf({ event: 'followup', reason: null, count: null, durationMs: null, ...over });
  assert.equal(step({ state: 'judged', count: 2, durationMs: 41000 }), '当成追问：她回答这个人 41.0 秒之后说的，连着的第 2 次，交给判定模型看是不是在接着问她');
  assert.equal(step({ state: 'closed', reason: 'chain', count: 4, durationMs: 1000 }), '没当成追问，按普通消息处理：一次最多连着 3 次，已经用完。要接着问，重新 @ 她或回复她（打开了点名的群也可以叫她名字）');
  for (const r of closed) assert.equal(/重新 @ 她/.test(step({ state: 'closed', reason: r })), !['earlier', 'sender_rate', 'decision_cap'].includes(r), `${r}: a fresh @ is what helps, or it is not`);
  for (const r of FOLLOWUP_REOPEN) assert.ok(closed.has(r), r);
  assert.match(step({ state: 'closed', reason: 'window' }), /已经超过 180 秒/);
  assert.equal(step({ state: 'not_candidate', reason: 'quote' }), '没当成追问，按普通消息处理：它引用了另一条消息');
  for (const s of states) for (const r of [null, ...closed, ...not]) assert.doesNotMatch(step({ state: s, reason: r }), /undefined|null|NaN/);
});

test('a follow-up in clo why: one kind for both classes, answered or not; it is never in --unanswered, and a fixed line on it is not pointed out in the list', async () => {
  const { root } = seed('why-followup', [
    { cls: 'followup_addressed', state: 'completed', reason: 'sent', sends: [{ kind: 'reply' }], costs: [{ category: 'reply', actual: 9000, tier: 'named' }] },
    { cls: 'followup', state: 'completed', reason: 'sent', sends: [{ kind: 'reply' }], costs: [{ category: 'reply', actual: 9000 }] },
    { cls: 'followup', state: 'skipped', reason: 'decision_skip', costs: [{ category: 'decision', actual: 900 }] },
    { cls: 'followup_addressed', state: 'silent', reason: 'no_reply' },
    { cls: 'followup_addressed', state: 'failed', reason: 'host_error' },
    { cls: 'followup', state: 'failed', reason: 'host_error', sends: [{ kind: 'fixed_line' }] },
    { cls: 'at', state: 'failed', reason: 'host_error', sends: [{ kind: 'fixed_line' }] },
  ]);
  const rows = rowsOf((await why(root)).out).map((l) => l.replace(/^\S+ {2}\S+ \S+/, '').replace(/ {2}\[.*/, ''));
  assert.equal(rows[0], '  测试群  追问  已回复  $0.0090');
  assert.equal(rows[0], rows[1], 'one answered on the crisis route reads like any other');
  assert.match(rows[2], /追问 {2}判定模型认为不用回/);
  assert.match(rows[3], /追问 {2}模型选择不说话/);
  assert.equal(rows[4], rows[5]);
  assert.match(rows[6], /@ 她.*发了一句固定说明/, 'positive control: an @ says its fixed line');
  const un = (await why(root, '--unanswered')).out;
  assert.equal(rowsOf(un).length, 1, 'the @ only');
  assert.match(un, /追问没回答不算/);
});

test('every alert kind has a sentence, or is one of those folded together', () => {
  const kinds = new Set();
  const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.m?js$/.test(e.name) ? [join(dir, e.name)] : []));
  for (const f of files(join(ROOT, 'src'))) {
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/_ALERT = '([a-z0-9_]+)'/g)) kinds.add(m[1]);
    if (!/alert/i.test(text)) continue;
    walk(treeOf(text), (n) => {
      if (n.type !== 'CallExpression') return;
      const name = nameOf(n.callee);
      if (['addAlert', 'alertOnce', 'alert'].includes(name)) strings(n.arguments[0]).forEach((s) => kinds.add(s));
      if (name === 'fail' && f.endsWith('exit.js')) strings(n.arguments[1]).forEach((s) => kinds.add(s));
    });
  }
  for (const known of ['paid_paused', 'send_uncertain', 'price_changed', 'crisis_refused', 'notice_rate']) assert.ok(kinds.has(known), known);
  assert.deepEqual([...kinds].filter((k) => !Object.hasOwn(ALERT_TEXT, k) && !FOLDED_ALERT.test(k)), []);
});

test('the inline search line: how many searches ran, what the cited count rests on, and a failed run of the search script', async () => {
  const done = { cls: 'at', state: 'completed', reason: 'sent', sends: [{ kind: 'reply' }] };
  const { root, keys } = seed('why-inline', [done, done, done, done, done, done]);
  const base = { calls: 2, requests: 2, failed: 0, errors: 0, results: 2, shape: 'x', nested: 2, hosts: 14, replyBlocks: 1, citesOther: 0 };
  const lines = [
    // Searched, cited nothing, the first script run failed: the field result.
    { ...base, count: 0, codeRuns: 2, codeFailed: 1, cites: 0, links: 0, linksHit: 0 },
    // Two links, one to a site the search returned.
    { ...base, count: 1, codeRuns: 1, codeFailed: 0, cites: 0, links: 2, linksHit: 1 },
    // The provider's own citations, one of another type.
    { ...base, count: 2, codeRuns: 0, codeFailed: 0, cites: 3, citesOther: 1, links: 0, linksHit: 0 },
    // No search at all, and the script failed before any.
    { calls: 0, requests: 0, failed: 0, errors: 0, results: 0, count: 0, shape: 'x', nested: 0, codeRuns: 1, codeFailed: 1, hosts: 0, replyBlocks: 1, cites: 0, citesOther: 0, links: 0, linksHit: 0 },
    // A newer line: the class of the first failed run and the searches each run made.
    { ...base, count: 0, codeRuns: 2, codeFailed: 1, codeErr: 'KeyError', runs: '2,0', cites: 0, links: 0, linksHit: 0 },
    // A class this build has no sentence for, and a runs value that is not digits and commas: shown as a code, and not at all.
    { ...base, count: 0, codeRuns: 1, codeFailed: 1, codeErr: 'brand_new', runs: '3,x', cites: 0, links: 0, linksHit: 0 },
  ];
  writeFileSync(logOf(root), lines.map((data, i) => lineOf('search_inline', NOW - 1000, { eventKey: keys[i], ...data })).join(''));
  const want = [
    '搜了 2 次，失败 0 次，结果 2 条，回复引用了 0 个来源（接口标出的引用 0 处；她写的链接 0 个）；搜索用的脚本运行了 2 次，其中 1 次出错',
    '搜了 2 次，失败 0 次，结果 2 条，回复引用了 1 个来源（接口标出的引用 0 处；她写的链接 2 个，其中 1 个指向搜到的网站）',
    '搜了 2 次，失败 0 次，结果 2 条，回复引用了 2 个来源（接口标出的引用 3 处，别的类型 1 处；她写的链接 0 个）',
    '她没有搜；搜索用的脚本运行了 1 次，其中 1 次出错',
    '搜了 2 次，失败 0 次，结果 2 条，回复引用了 0 个来源（接口标出的引用 0 处；她写的链接 0 个）；搜索用的脚本运行了 2 次，其中 1 次出错，第一次出错的原因：取了字典里没有的键（KeyError）；每次运行里搜索的次数依次是 2、0',
    '搜了 2 次，失败 0 次，结果 2 条，回复引用了 0 个来源（接口标出的引用 0 处；她写的链接 0 个）；搜索用的脚本运行了 1 次，其中 1 次出错，第一次出错的原因：代码 brand_new',
  ];
  for (const [i, text] of want.entries()) {
    const { out, code } = await why(root, keys[i].slice(0, 10));
    assert.equal(code, 0);
    assert.ok(out.split('\n').some((l) => l.trim().endsWith(text)), `${text}\n${out}`);
    assert.doesNotMatch(out, i === 5 ? /undefined|null|NaN/ : /undefined|null|NaN|代码/);
  }
  // Every fixed code reads as a sentence, and none as a code.
  for (const c of CODE_ERR_CODES) {
    const said = stepOf({ event: 'search_inline', calls: 1, requests: 1, codeRuns: 1, codeFailed: 1, codeErr: c, runs: '1' });
    assert.match(said, /第一次出错的原因：[^；]+；每次运行里搜索的次数依次是 1$/, c);
    assert.doesNotMatch(said, /代码|undefined/, c);
  }
  // Text where a code should be is never printed.
  assert.match(stepOf({ event: 'search_inline', calls: 1, requests: 1, codeRuns: 1, codeFailed: 1, codeErr: 'Traceback (most recent call last)', runs: '谁说的一句话' }), /第一次出错的原因：代码 \?$/);
  // Control: a run that did not fail is not mentioned, and a failed one is.
  assert.equal((await why(root, keys[1].slice(0, 10))).out.includes('脚本'), false);
  assert.equal((await why(root, keys[0].slice(0, 10))).out.includes('脚本'), true);
});

test('the trial past provider_fail, an error settled at nothing, and a search query that was only noted', () => {
  assert.match(stepOf({ event: 'paid_trial', state: 'started' }), /^付费暂停中，放这一条过去试/);
  assert.equal(stepOf({ event: 'paid_trial', state: 'resumed', reason: null }), '付费暂停已解除');
  assert.equal(stepOf({ event: 'paid_trial', state: 'still_paused', reason: 'provider_fail' }), '没试成，付费还在暂停（provider_fail）');
  // Another pause stands: she may well have answered.
  assert.equal(stepOf({ event: 'paid_trial', state: 'still_paused', reason: 'usage_missing' }), '试过了，但付费现在因为别的原因暂停（usage_missing）');
  assert.equal(stepOf({ event: 'settle_http_error', httpStatus: 529 }), '模型接口返回错误（HTTP 529），没有用量，这次记 0');
  assert.equal(stepOf({ event: 'search_query_flagged', reason: 'digits', state: 'noted' }), '搜索词提醒：搜索词里有长串数字（只记一条，搜索照常）');
  assert.match(stepOf({ event: 'search_query_flagged', reason: 'digits leak', state: 'paused' }), /^搜索已暂停：/);
  assert.match(stepOf({ event: 'search_query_flagged', reason: 'digits' }), /^搜索已暂停：/, 'a line an older build wrote: every kind paused then');
});

test('a paid pause that lifts itself says so as the next step; one that does not names the owner\'s command', () => {
  const ev = { state: 'skipped', reason: 'paid_paused', groupKey: 'g' };
  const next = (reason, provider) => nextOf(ev, { control: new Map([['paid_paused', reason]]), label: null, provider });
  assert.match(next('provider_fail', 'anthropic'), /clo status 看她什么时候自己再试.*clo budget clear-pause（.*先 clo budget accept-unsettled/);
  assert.match(next('anthropic_credits', 'anthropic'), /处理完再 clo budget clear-pause/);
  assert.doesNotMatch(next('provider_fail', 'openrouter'), /自己再试/);
});

test('the source line step says which signal named the sources: the API\'s citations, her links, or both', () => {
  const said = (data) => stepOf({ event: 'turn_source', ...data });
  assert.equal(said({ state: 'not_used', reason: 'none', count: 2 }), '没有加来源（回复没有引用或没用到）；句子里有 2 处网址换成了网站名称');
  assert.equal(said({ state: 'used', reason: 'citations' }), '末尾加了来源（按接口标出的引用）');
  assert.equal(said({ state: 'used', reason: 'links' }), '末尾加了来源（按她写的指向搜到的网站的链接）');
  assert.equal(said({ state: 'used', reason: 'both' }), '末尾加了来源（按接口标出的引用和她写的链接）');
  // The marker of the other search provider, and a reason this build does not know, add nothing.
  for (const reason of ['marker', 'brand_new', undefined, null, 'toString']) assert.equal(said({ state: 'used', reason }), '末尾加了来源', String(reason));
  for (const reason of ['none', 'no_marker', 'citations']) assert.equal(said({ state: 'not_used', reason }), '没有加来源（回复没有引用或没用到）', reason);
});

test('a log rotated between two reads is not counted twice', async () => {
  const { readLog } = await import('../../src/cli/journal.mjs');
  const { root } = seed('why-rotate', []);
  const file = logOf(root);
  writeFileSync(file, lineOf('a', 1, {}) + lineOf('b', 2, {}));
  assert.equal(readLog({ eventLog: file }, () => true).lines.length, 2);
  // What the second read finds when the file moved to .1 after it was read.
  writeFileSync(`${file}.1`, readFileSync(file));
  assert.equal(readLog({ eventLog: file }, () => true).lines.length, 2);
  renameSync(`${file}.1`, `${file}.2`);
  writeFileSync(`${file}.1`, lineOf('c', 0, {}));
  const read = readLog({ eventLog: file }, () => true);
  assert.deepEqual(read.lines.map((l) => l.event), ['c', 'a', 'b']);
  assert.equal(read.since, 0);
});

test('an @ over the hourly count reads the same whether or not its words were looked at once more', async () => {
  const over = { cls: 'at', state: 'skipped', reason: 'sender_rate', sends: [{ kind: 'fixed_line' }] };
  const { root } = seed('why-same', [over, { ...over, reason: 'decision_skip' }, { ...over, reason: 'decision_invalid' }, { cls: 'name', state: 'skipped', reason: 'decision_skip' }]);
  const outcome = (l) => l.split('  ').slice(3, -2).join('  ').trim();
  const rows = rowsOf((await why(root)).out).map(outcome);
  assert.match(rows[0], /次数用完了/);
  assert.deepEqual([rows[1], rows[2]], [rows[0], rows[0]]);
  assert.match(rows[3], /判定模型认为不用回/, 'control: a name really is decided on');
});

test('numbers past 9999 are numbers; eight digits are a mark', async () => {
  const r = makeRoot('why-many', enabledConfig());
  cleanups.push(r.cleanup);
  mkdirSync(dirname(dbOf(r.root)), { recursive: true });
  withDb(r.root, (store) => {
    const put = store.q("INSERT INTO events(event_key, group_key, cls, state, reason, run_gen, received_at, updated_at) VALUES (?, 'g', 'ordinary', 'skipped', 'cooldown', 'g', ?, ?)");
    store.q('BEGIN').run();
    for (let i = 0; i < 10010; i += 1) put.run(i === 0 ? '12345678abcdef' : `f${String(i).padStart(13, '0')}`, NOW - 1e6 + i, NOW);
    store.q('COMMIT').run();
  });
  assert.match((await why(r.root, '10010')).out, /^第 10010 条 \[12345678\]/);
  assert.match((await why(r.root, '12345678')).out, /^第 10010 条/);
  assert.equal((await why(r.root, '99999')).code, 1);
});

test('the quote line: every code the gate can write has a sentence, and the step says what the lookup saw', async () => {
  const codes = { state: new Set(), kind: new Set(), via: new Set(), elem: new Set(), ownIdx: new Set(), foundIdx: new Set(), textCmp: new Set() };
  const known = (name) => (Object.hasOwn(codes, name ?? '') ? codes[name] : null);
  walk(treeOf(sourceOf('core/gate.js')), (node, parents) => {
    if (!parents.some((p) => p.type === 'FunctionDeclaration' && ['quotedOf', 'quoteFacts'].includes(p.id.name))) return;
    if (node.type === 'Property' && !node.computed) strings(node.value).forEach((s) => known(node.key.name)?.add(s));
    if (node.type === 'VariableDeclarator') strings(node.init).forEach((s) => known(node.id.name)?.add(s));
    if (node.type === 'AssignmentExpression') strings(node.right).forEach((s) => known(node.left.name)?.add(s));
  });
  // The scan sees each way a code is written: in the line's object, at a declaration and at an assignment.
  for (const [name, value] of [['state', 'own'], ['state', 'member'], ['state', 'none'], ['state', 'attached'], ['state', 'attached_own'], ['via', 'attached'],
    ['kind', 't103'], ['kind', 'other'], ['via', 'ext'], ['via', 'elem'], ['via', 'text'], ['elem', 'differs'], ['ownIdx', 'absent'],
    ['foundIdx', 'present'], ['foundIdx', 'absent'], ['textCmp', 'none'], ['textCmp', 'hit'], ['textCmp', 'miss'], ['textCmp', 'short']]) assert.ok(codes[name].has(value), `the scan missed ${name} ${value}`);
  const line = { event: 'quote', state: 'member', reason: null };
  for (const [name, values] of Object.entries(codes)) for (const value of values) assert.doesNotMatch(stepOf({ ...line, [name]: value }), /代码|\?/, `${name} ${value}`);
  for (const name of Object.keys(codes)) assert.match(stepOf({ ...line, [name]: 'brand_new' }), name === 'state' ? /^引用：brand_new/ : /代码 brand_new/, `planted: a new ${name} is shown as itself`);

  // What the asking message carried, the same whether a line was found or not.
  const seen = { kind: 't103', elem: 'differs', elemLen: 18, elemPrefix: 'ELEMIDX_', ownIdx: 'present', refLen: 19, refPrefix: null, quoteShape: 'n2,i0,c1,a0,x0', extKeys: 'msg_idx,auth_token,ref_msg_idx' };
  // A found line: what is said of an index is said of that line, and the newest-line shape is not on it.
  const foundFacts = { foundIdx: 'present', foundLen: 17, foundPrefix: 'MSGIDX_', newestLen: null, newestPrefix: null, textCmp: 'none', textEq: null, textNear: null };
  const found = stepOf({ ...line, ...seen, ...foundFacts, via: 'elem', held: 3, keyed: 2 });
  for (const want of ['引用的是群友的话，还在内存里（引用序号（ref_msg_idx）没对上，按消息里附带的那一段的序号找到）', '消息类型 103', '消息里附带的那一段的序号和引用序号不同，附带的序号长 18，开头 ELEMIDX_',
    '这条消息自己带着序号（msg_idx），长 19；', '找到的那一句自己带着序号（msg_idx），长 17，开头 MSGIDX_；', '没有拿消息里附带的文字去比对；',
    '消息里附带了 2 段内容，第 1 段带序号；第 1 段有文字（只用来比对，不交给模型）、没有附件、里面没有再套一层',
    'QQ 给的附加字段（ext）：msg_idx、auth_token、ref_msg_idx']) assert.ok(found.includes(want), `${want}\n${found}`);
  assert.doesNotMatch(found, /都对不上|看不出来|最新一句|被引用消息/, 'the counts and the newest line are for a line that was not found, and the element is not called the quoted message');
  assert.match(stepOf({ ...line, ...seen, ...foundFacts, via: 'ext' }), /还在内存里（按引用序号（ref_msg_idx）找到）/);
  // Found by comparing the attached text: said so, with the count of equal lines and whether that line had an index.
  const byText = stepOf({ ...line, ...seen, ...foundFacts, via: 'text', textCmp: 'hit', textEq: 1, foundIdx: 'absent', foundLen: null, foundPrefix: null });
  for (const want of ['引用的是群友的话，还在内存里（按序号没找到，拿消息里附带的那一段文字和内存里群友的话整句比对找到；交给模型的是内存里的那一句，附带的文字只用来比对）',
    '找到的那一句自己没有带序号（msg_idx），按序号找不到它；', '拿消息里附带的那一段文字比对过，内存里整句一样的群友的话有 1 句；']) assert.ok(byText.includes(want), `${want}\n${byText}`);
  assert.match(stepOf({ ...line, ...seen, ...foundFacts, via: 'text', textCmp: 'hit', textEq: 2 }), /整句一样的群友的话有 2 句，取的是最新的一句；/);
  // Her own line: nothing is said of an index of it.
  assert.doesNotMatch(stepOf({ ...line, ...seen, ...foundFacts, state: 'own', via: 'ext', foundIdx: null, foundLen: null }), /找到的那一句/);

  // Not found: the counts are about every other member line, the shape is the newest indexed line's, and both say so.
  const missFacts = { foundIdx: null, foundLen: null, foundPrefix: null, newestLen: 17, newestPrefix: 'MSGIDX_', textCmp: 'miss', textEq: null, textNear: 0 };
  const missed = (held, keyed, over = {}) => stepOf({ ...line, ...seen, ...missFacts, state: 'none', reason: 'unknown', via: null, held, keyed, ...over });
  assert.match(missed(3, 3), /^引用的那句没有找到（可能不在内存里，也可能在内存里但没对上），她看不到。查找时看到的：除了这一条，当时内存里有这个群 3 句群友的话，都带序号，和引用的都对不上；/);
  assert.match(missed(3, 2), /有这个群 3 句群友的话，其中 2 句带序号，带序号的和引用的都对不上；被引用的那一句带不带序号，从这两个数看不出来；/);
  assert.match(missed(3, 0, { newestLen: null, newestPrefix: null }), /有这个群 3 句群友的话，都没有带序号，按序号找不到；/);
  assert.match(missed(0, 0, { newestLen: null, newestPrefix: null }), /除了这一条，当时内存里没有这个群群友的话/);
  assert.match(missed(3, 2), /内存里最新一句带序号的群友的话（不一定是被引用的那一句），序号长 17，开头 MSGIDX_；/);
  assert.doesNotMatch(missed(3, 0, { newestLen: null, newestPrefix: null }), /最新一句|找到的那一句/);
  assert.match(missed(3, 2), /拿消息里附带的那一段文字比对过，内存里没有整句一样的群友的话；开头相同、只是长短不一样的有 0 句；/);
  assert.match(missed(3, 2, { textNear: 2 }), /开头相同、只是长短不一样的有 2 句（QQ 附带的文字可能是截短过的）；/);
  assert.match(missed(3, 2, { textCmp: 'none', textNear: null }), /没有拿消息里附带的文字去比对（附带的那一段没有可比对的文字，或文字太长）；/);
  // A text too short to tell one line from another: not used, said so with the length from the code and the count of
  // equal lines, and the quoted line is said to be not found, never to be one of those.
  assert.equal(TEXT_KEY_MIN_CHARS, 8);
  const brief = missed(3, 2, { textCmp: 'short', textEq: 1, textNear: null });
  assert.match(brief, /^引用的那句没有找到（[^）]*），她看不到。/);
  assert.match(brief, /；消息里附带的那一段文字不到 8 个字，太短，容易和别人说的同样的话混淆，没有拿它来认；内存里整句一样的群友的话有 1 句；/);
  assert.match(missed(3, 2, { textCmp: 'short', textEq: 0, textNear: null }), /没有拿它来认；内存里整句一样的群友的话有 0 句；/);
  assert.doesNotMatch(brief, /比对找到|取的是最新的一句|开头相同|还在内存里/, 'nothing that is said of a hit or of a miss');
  assert.match(missed(3, 2), /开头相同/, 'positive control: a miss does say it');

  // elem "absent" is three different things, and each is said as what it is: a type-103 list with no index in it, a
  // type 103 with no list, and a message of another type, whose attached content was never looked at.
  assert.match(stepOf({ ...line, ...seen, ownIdx: 'absent', refLen: null, elem: 'absent', elemLen: null, quoteShape: 'n1,i-,c0,a1,x1', extKeys: '' }),
    /消息类型 103；消息里附带的内容没有带序号；这条消息自己没有带序号（msg_idx）；.*消息里附带了 1 段内容，都没有带序号；第 1 段没有文字（只用来比对，不交给模型）、有附件、里面还套着一层；QQ 没有给附加字段（ext）$/);
  const unseen = stepOf({ ...line, ...seen, ...missFacts, state: 'none', reason: 'unknown', via: null, held: 1, keyed: 1, kind: 't0', elem: 'absent', elemLen: null, quoteShape: null, textCmp: 'none', textNear: null });
  assert.match(unseen, /消息类型 0；这条消息不是类型 103，程序没有看消息里附带的内容；/);
  assert.match(unseen, /；没有拿消息里附带的文字去比对；/);
  assert.doesNotMatch(unseen, /没有带序号；这条消息自己|附带的内容没有带序号|消息里附带了/, 'nothing is said of content that was not looked at');
  assert.match(stepOf({ ...line, ...seen, kind: 'other', elem: 'absent', quoteShape: null }), /消息类型不是 0 也不是 103；这条消息不是类型 103，程序没有看消息里附带的内容；/);
  assert.match(stepOf({ ...line, ...seen, elem: 'absent', quoteShape: null }), /消息类型 103；消息里没有附带内容；/);

  // The attached text was read (owner's decision, 2026-12-24): memory gave no line, so the counts are said as on a
  // miss, and the first element's text is said to have gone to the model. Nothing says she cannot see it.
  const readFacts = { ...missFacts, state: 'attached', reason: null, via: 'attached' };
  const read = stepOf({ ...line, ...seen, ...readFacts, held: 3, keyed: 2 });
  assert.match(read, /^引用的那句在内存里没有找到（可能不在内存里，也可能在内存里但没对上），读的是 QQ 附在消息里的那段文字（说话人不明，可能不完整）。查找时看到的：除了这一条，当时内存里有这个群 3 句群友的话，其中 2 句带序号，/);
  assert.ok(read.includes('；拿消息里附带的那一段文字比对过，内存里没有整句一样的群友的话；开头相同、只是长短不一样的有 0 句；消息里附带了 2 段内容，第 1 段带序号；第 1 段有文字（内存里没找到那一句，这段文字交给了模型）、没有附件'), read);
  assert.doesNotMatch(read, /她看不到|只用来比对，不交给模型|没有交给模型|还在内存里|代码/);
  assert.match(missed(3, 2), /她看不到.*只用来比对，不交给模型/, 'positive control: a miss says both');
  // The two sentences, pinned, as a line with nothing else on it reads.
  assert.equal(stepOf({ event: 'quote', state: 'attached', reason: null, via: 'attached' }), '引用的那句不在内存里，读的是 QQ 附在消息里的那段文字（说话人不明，可能不完整）');
  assert.equal(stepOf({ ...line, ...seen, ...readFacts, state: 'attached_own', held: 3, keyed: 2 }), '引用的是她自己以前说的一条，已不在内存里，读的是 QQ 附带的文字', 'her own: nothing about members\' lines is said');
  assert.equal(stepOf({ event: 'quote', state: 'member', reason: null, via: 'attached' }), '引用的是群友的话，还在内存里（内存里没有找到，读的是 QQ 附在消息里的那段文字）', 'the via code has a sentence of its own');
  // A text that was there to read, on a line that says none: nothing says why it was not read, and nothing names a
  // local check. Such a line reads as it did before attached texts were read (the pinned rc7 lines below).
  for (const none of [missed(3, 2), brief, missed(0, 0)]) assert.doesNotMatch(none, /没有交给模型|本地|规则|检查|这一版|自己的话/, none);
  assert.match(missed(3, 2), /第 1 段有文字（只用来比对，不交给模型）/, 'positive control: what a none line does say about the text');

  // A line of an older build, an error, and her own line that has left memory read as they did or as what happened.
  assert.equal(stepOf({ event: 'quote', state: 'member', reason: null }), '引用的是群友的话，还在内存里');
  assert.equal(stepOf({ event: 'quote', state: 'none', reason: 'unknown' }), '引用的那句不在内存里（重启过、太久，或当时就没留），她看不到');
  assert.match(stepOf({ ...line, ...seen, state: 'none', reason: 'own_gone' }), /^引用了她自己的一条，但那条不在内存里（[^）]*）$/);
  assert.equal(stepOf({ event: 'quote', state: 'none', reason: 'error' }), '查引用的那一句时出错，按没有引用回答');
  // Text that is no code or shape is not shown.
  const odd = stepOf({ ...line, kind: '谁说的一句话', quoteShape: '谁说的一句话', extKeys: 'msg_idx,谁说的=话', refPrefix: '谁说的', refLen: 5, ownIdx: 'present' });
  assert.match(odd, /msg_idx、\?/, 'positive control: the known name is shown');
  assert.doesNotMatch(odd, /谁说的/);

  // And in the view of one message, as the command prints it.
  const { root, keys } = seed('why-quote', [{ cls: 'at', state: 'completed', reason: 'sent' }]);
  writeFileSync(logOf(root), lineOf('quote', NOW, { eventKey: keys[0], ...line, ...seen, ...missFacts, newestLen: null, newestPrefix: null, state: 'none', reason: 'unknown', via: null, held: 4, keyed: 0 }));
  const { out, code } = await why(root, '1');
  assert.equal(code, 0);
  assert.match(out, /引用的那句没有找到（[^）]*），她看不到。查找时看到的：除了这一条，当时内存里有这个群 4 句群友的话，都没有带序号，按序号找不到；消息类型 103；/);
  assert.doesNotMatch(out, /引用的那句不在内存里/, 'a line that was only not found is not said to be gone');
  assert.doesNotMatch(out, /代码|undefined|null/);
});

// The quote lines the owner pasted from v1.0.1-rc7 (2026-12-24): a member's line quoted after a restart, and one that
// had never reached her. Lines an older build wrote read exactly as that build's `clo why` read them: the strings
// below are what stepOf of commit b845e67 printed for the same lines (run from `git show HEAD:src/cli/why.mjs`).
test('quote lines written by v1.0.1-rc7 read word for word as they did before attached texts were read', () => {
  const rc7 = {
    event: 'quote', state: 'none', reason: 'unknown', via: null, textCmp: 'miss', textEq: null, textNear: 0, kind: 't103', elem: 'same', elemLen: 135, elemPrefix: 'REFIDX_',
    ownIdx: 'present', refLen: 135, refPrefix: 'REFIDX_', foundIdx: null, foundLen: null, foundPrefix: null, quoteShape: 'n1,i0,c1,a0,x0', extKeys: 'ref_msg_idx,msg_idx,auth_token',
  };
  const TAIL = '；拿消息里附带的那一段文字比对过，内存里没有整句一样的群友的话；开头相同、只是长短不一样的有 0 句；消息里附带了 1 段内容，第 1 段带序号；第 1 段有文字（只用来比对，不交给模型）、没有附件、里面没有再套一层；QQ 给的附加字段（ext）：ref_msg_idx、msg_idx、auth_token';
  const HEAD = '引用的那句没有找到（可能不在内存里，也可能在内存里但没对上），她看不到。查找时看到的：';
  const SEEN = '；消息类型 103；消息里附带的那一段的序号和引用序号相同；这条消息自己带着序号（msg_idx），长 135，开头 REFIDX_';
  // An empty memory, and one other member line held with an index.
  assert.equal(stepOf({ ...rc7, held: 0, keyed: 0, newestLen: null, newestPrefix: null }), `${HEAD}除了这一条，当时内存里没有这个群群友的话${SEEN}${TAIL}`);
  assert.equal(stepOf({ ...rc7, held: 1, keyed: 1, newestLen: 135, newestPrefix: 'REFIDX_' }),
    `${HEAD}除了这一条，当时内存里有这个群 1 句群友的话，都带序号，和引用的都对不上${SEEN}；内存里最新一句带序号的群友的话（不一定是被引用的那一句），序号长 135，开头 REFIDX_${TAIL}`);
  // The same with the held line unindexed, which the pasted values also allow.
  assert.equal(stepOf({ ...rc7, held: 1, keyed: 0, newestLen: null, newestPrefix: null }), `${HEAD}除了这一条，当时内存里有这个群 1 句群友的话，都没有带序号，按序号找不到${SEEN}${TAIL}`);
  // Positive control: the same message on a build that read the text says so, and is told apart by this comparison.
  const read = stepOf({ ...rc7, state: 'attached', reason: null, via: 'attached', held: 0, keyed: 0, newestLen: null, newestPrefix: null });
  assert.match(read, /^引用的那句在内存里没有找到（[^）]*），读的是 QQ 附在消息里的那段文字（说话人不明，可能不完整）。查找时看到的：除了这一条，当时内存里没有这个群群友的话；/);
  assert.ok(read.includes('第 1 段有文字（内存里没找到那一句，这段文字交给了模型）') && !read.includes('她看不到'));
});

test('no step says a thing that may be false: an uncertain line, a quoted picture, a closed connection, late usage', async () => {
  assert.equal(/没发/.test(stepOf({ event: 'fixed_line', kind: 'missed', reason: 'send_uncertain' })), false);
  assert.match(stepOf({ event: 'fixed_line', kind: 'missed', reason: 'send_rate' }), /没发/, 'control');
  const { root, keys } = seed('why-true', [
    { cls: 'at', state: 'completed', reason: 'sent', costs: [{ category: 'adjustment', actual: 5000 }] },
    { cls: 'at', state: 'paused', reason: 'paused' },
  ]);
  writeFileSync(logOf(root), lineOf('quote', NOW, { eventKey: keys[0], state: 'none', reason: 'unknown' }) + lineOf('image_read', NOW, { eventKey: keys[0], kind: 'quoted', state: 'ok', bytes: 4000 }));
  const one = (await why(root, '2')).out;
  assert.match(one, /引用的图/);
  assert.doesNotMatch(one, /不在内存里/);
  assert.match(one, /迟到的用量/);
  assert.match((await why(root, '1')).out, /现在已经不在暂停/, 'control');
  withDb(root, (store) => store.setControl('terminal_close', '4914', 'test'));
  assert.match((await why(root, '1')).out, /clo ack terminal/);
});

// ---- clo report: every reason has its step in the block on ordinary messages ----

// Reasons no ordinary message ends with. A new reason in the source is in FUNNEL_STAGE (reasons.mjs) or here, and the
// test below fails until it is in one of the two.
const NOT_ON_ORDINARY = new Set([
  'no_timestamp', 'old', 'future', // dropped before a class is known
  'cmd_owner', 'cmd_usage', 'cmd_notice', 'cmd_non_owner', 'cmd_unknown', 'usage_limited', 'usage_unreadable', 'would_cmd', 'notice_unknown_variant', // commands
  'would_at', 'would_reply_bot', 'would_name', 'notice_reminded', 'sender_rate', 'name_off', 'followup_closed', // an @, a reply to her, a name, a follow-up
  'merged', // counted under the row it was merged into
]);

test('clo report, ordinary messages: every reason the source can put on a row has a step, or is listed as never ending one', () => {
  const codes = new Set(EVENT_FILES.flatMap((f) => [...eventReasons(sourceOf(f))]));
  const unplaced = (list) => [...list].filter((c) => funnelStageOf(c) === null && !NOT_ON_ORDINARY.has(c) && !NOT_IN_A_ROW.has(c));
  // The scan sees the reasons this is about.
  for (const known of ['interject_off', 'cooldown', 'decision_skip', 'no_reply', 'would_window', 'notice_pending', 'queue_full', 'merged', 'sender_rate']) assert.ok(codes.has(known), `the scan missed ${known}`);
  assert.deepEqual(unplaced(codes), []);
  // Planted: a new reason with neither a step nor a place in the list is caught.
  assert.deepEqual(unplaced(eventReasons("end(rec, 'queued', 'skipped', flag ? 'new_gate_reason' : 'cooldown'); refuse('new_exit_reason');")), ['new_gate_reason', 'new_exit_reason']);
  // The table holds real steps only, each with its words; every reason in it has a sentence; and no reason is both
  // given a step and listed as never ending an ordinary message.
  const states = new Set([...TERMINAL_STATES, ...NON_TERMINAL_STATES]);
  for (const [reason, stage] of Object.entries(FUNNEL_STAGE)) {
    assert.ok(FUNNEL_STAGES.includes(stage) && stage !== 'other', `${reason}: ${stage}`);
    assert.doesNotMatch(outcomeText('skipped', reason), /代码/, reason);
    assert.ok(!NOT_ON_ORDINARY.has(reason), `${reason} is in both lists`);
    // No entry for a reason that is gone from the source (a state's own name stands in for a missing reason).
    assert.ok(codes.has(reason) || states.has(reason), `${reason} is in the table and nowhere in the source`);
  }
  for (const reason of NOT_ON_ORDINARY) assert.ok(codes.has(reason), `${reason} is listed and nowhere in the source`);
  assert.deepEqual(FUNNEL_STAGES.filter((s) => typeof FUNNEL_STAGE_TEXT[s] !== 'string' || FUNNEL_STAGE_TEXT[s] === ''), []);
  assert.equal(funnelStageOf('toString'), null, 'an inherited name is no reason');
});

test('clo report, the quote line: every state and every key of a found line the gate can log has its words', () => {
  const found = { state: new Set(), via: new Set() };
  walk(treeOf(sourceOf('core/gate.js')), (node, parents) => {
    if (!parents.some((p) => p.type === 'FunctionDeclaration' && p.id.name === 'quotedOf')) return;
    const take = (name, value) => { if (Object.hasOwn(found, name ?? '')) strings(value).forEach((s) => found[name].add(s)); };
    if (node.type === 'Property' && !node.computed) take(node.key.name, node.value);
    if (node.type === 'VariableDeclarator') take(node.id.name, node.init);
    if (node.type === 'AssignmentExpression') take(node.left.name, node.right);
  });
  assert.deepEqual([...found.state].sort(), ['attached', 'attached_own', 'member', 'none', 'own']);
  assert.deepEqual([...found.via].sort(), ['attached', 'elem', 'ext', 'text']);
  assert.deepEqual([...found.state].filter((s) => !Object.hasOwn(QUOTE_REPORT_STATE, s)), []);
  // via "attached" goes with the two attached states, which the line counts by state.
  assert.deepEqual([...found.via].filter((v) => v !== 'attached' && !Object.hasOwn(QUOTE_REPORT_VIA, v)), []);
});
