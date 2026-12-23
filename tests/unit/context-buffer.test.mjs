// The context buffer's caps: a very long line must not empty a turn's history, and caps can change while it runs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createContextBuffer, TEXT_KEY_MIN_CHARS, estimateTokens, OWN_IDLE_MS, OWN_LABEL } from '../../src/clo-plugin/lib/core/context.js';
import { atEvent, decisionOf, inbound, makeHarness, MEMBER, MEMBER2, T0 } from '../fixtures/inbound.mjs';

const buffer = (over = {}) => createContextBuffer({ maxItems: 40, maxAgeMs: 3600000, maxTokens: 3000, ...over });
const say = (c, eventKey, text, over = {}) => c.push('g', { senderKey: 's1', text, ts: T0, eventKey, ...over });
const LONG = '长'.repeat(5000);
const SHORT = '先看这一句';

test('a line over the whole cap is shortened, and the lines before it stay', () => {
  const c = buffer();
  say(c, 'before', SHORT);
  say(c, 'long', LONG);
  const out = c.history('g', 'current', T0);
  assert.equal(out.length, 2);
  assert.equal(out[0].body, SHORT);
  assert.ok(out[1].body.startsWith('长长长'));
  assert.match(out[1].body, /后面省略/, 'the reader is told the line was cut');
  assert.ok(estimateTokens(out[1].body) <= 1500, 'held to half the cap');
  assert.ok(out.reduce((n, l) => n + estimateTokens(l.body), 0) <= 3000);
});

test('ASCII is cut by its own cost, and a character outside the BMP is not split', () => {
  const c = buffer();
  say(c, 'ascii', 'a'.repeat(30000));
  const ascii = c.history('g', 'current', T0)[0].body;
  assert.ok(estimateTokens(ascii) <= 1500);
  assert.ok(ascii.length > 4000, 'three ASCII characters cost one token');

  const d = buffer();
  say(d, 'emoji', '😀'.repeat(5000));
  const emoji = d.history('g', 'current', T0)[0].body;
  assert.ok(estimateTokens(emoji) <= 1500);
  assert.doesNotMatch(emoji, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
});

test('shortening is only in what history returns: lines and later reads see the stored line', () => {
  const c = buffer();
  say(c, 'long', LONG);
  c.history('g', 'current', T0);
  assert.equal(c.lines('g', 'current', 15, 6000, T0)[0].text, LONG);
});

test('a line at the per-line cap comes through untouched, one over it does not', () => {
  const at = '字'.repeat(750);
  assert.equal(estimateTokens(at), 1500);
  const c = buffer();
  say(c, 'at', at);
  assert.equal(c.history('g', 'current', T0)[0].body, at);
  const d = buffer();
  say(d, 'over', `${at}字`);
  assert.notEqual(d.history('g', 'current', T0)[0].body, `${at}字`);
});

test('two long lines fit, and the walk still stops at the cap for older lines', () => {
  const c = buffer();
  say(c, 'oldest', '一'.repeat(100));
  say(c, 'long1', LONG);
  say(c, 'long2', LONG);
  const out = c.history('g', 'current', T0);
  assert.equal(out.length, 2, 'the shortened lines leave too little room for the oldest');
  assert.ok(out.every((l) => /后面省略/.test(l.body)));
});

test('with names shown, a long line keeps its label and the total stays under the cap', () => {
  const c = buffer();
  say(c, 'long', LONG, { displayName: '小明' });
  const out = c.history('g', 'current', T0, { showNames: true });
  assert.equal(out.length, 1);
  assert.match(out[0].sender, /小明/);
  assert.ok(estimateTokens(out[0].body) + estimateTokens(out[0].sender) <= 3000);
});

test('a hidden long line still takes no room and is not returned', () => {
  const c = buffer();
  say(c, 'before', SHORT);
  say(c, 'long', LONG);
  assert.deepEqual(c.history('g', 'current', T0, { hide: new Set(['long']) }).map((l) => l.body), [SHORT]);
});

test('through the gate: an ended long line leaves the next turn with its history', async () => {
  const h = makeHarness({ decide: async () => decisionOf({ action: 'skip' }) });
  await h.send(inbound({ text: SHORT, senderId: MEMBER2 }));
  await h.send(inbound({ text: LONG, senderId: MEMBER2 }));
  h.advance(4000);
  await h.gate.idle();
  assert.equal(h.dispatched.length, 0, 'neither line got a turn of its own');

  await h.send(atEvent({ senderId: MEMBER }));
  await h.gate.idle();
  assert.equal(h.dispatched.length, 1);
  const { history } = h.dispatched[0];
  assert.equal(history.length, 2);
  assert.equal(history[0].body, SHORT);
  assert.match(history[1].body, /后面省略/);
  assert.ok(estimateTokens(history[1].body) <= 1500);
  await h.close();
});

test('configure: a lower item cap drops the oldest lines at once, and stays for later pushes', () => {
  const c = buffer();
  for (let i = 1; i <= 5; i += 1) say(c, `e${i}`, `消息${i}`);
  c.configure({ maxItems: 2 });
  assert.deepEqual(c.history('g', null, T0).map((l) => l.body), ['消息4', '消息5']);
  say(c, 'e6', '消息6');
  assert.deepEqual(c.history('g', null, T0).map((l) => l.body), ['消息5', '消息6']);
  assert.deepEqual(c.lines('g', null, 15, 200, T0).map((l) => l.text), ['消息5', '消息6']);
});

test('configure: a raised item cap keeps more from then on', () => {
  const c = buffer({ maxItems: 1 });
  say(c, 'e1', '消息1');
  say(c, 'e2', '消息2');
  c.configure({ maxItems: 3 });
  say(c, 'e3', '消息3');
  assert.deepEqual(c.history('g', null, T0).map((l) => l.body), ['消息2', '消息3']);
});

test('configure: a lower age cap applies at the next sweep and the next read', () => {
  const c = buffer();
  say(c, 'e1', '消息1');
  c.configure({ maxAgeMs: 1000 });
  assert.equal(c.sweep(T0 + 1000), 1);
  assert.equal(c.sweep(T0 + 1001), 0, 'a sweep alone clears a quiet group');
  const d = buffer();
  say(d, 'e1', '消息1');
  d.configure({ maxAgeMs: 1000 });
  assert.deepEqual(d.history('g', null, T0 + 1001), []);
});

test('configure: a new token cap sets both the total and the per-line cap', () => {
  const c = buffer();
  for (let i = 1; i <= 4; i += 1) say(c, `e${i}`, `消息${i}`);
  c.configure({ maxTokens: estimateTokens('消息1') * 2 });
  assert.deepEqual(c.history('g', null, T0).map((l) => l.body), ['消息3', '消息4']);

  const d = buffer();
  const line = '长'.repeat(1000);
  say(d, 'long', line);
  assert.notEqual(d.history('g', null, T0)[0].body, line, 'over half of the first cap');
  d.configure({ maxTokens: 6000 });
  assert.equal(d.history('g', null, T0)[0].body, line, 'within half of the raised cap');
  d.configure({ maxTokens: 1000 });
  assert.ok(estimateTokens(d.history('g', null, T0)[0].body) <= 500);
});

test('configure: a missing cap stays as it is, and pseudonyms and names survive', () => {
  const c = buffer({ maxItems: 2 });
  say(c, 'e1', '消息1', { displayName: '小明' });
  c.configure();
  c.configure({ maxTokens: 2000 });
  assert.deepEqual(c.history('g', null, T0, { showNames: true }).map((l) => l.sender), ['U1（显示名：小明）']);
  say(c, 'e2', '消息2');
  say(c, 'e3', '消息3');
  assert.equal(c.history('g', null, T0).length, 2, 'the item cap was not touched');
  assert.equal(c.pseudonym('g', 's1'), 'U1');
});

// ---- her own lines (own runtime) ----

test('her own line reads as hers in history, never in the decision lines, and never takes a member label', () => {
  const c = buffer();
  say(c, 'q1', '第一个问题', { displayName: '小明', arrival: 1 });
  c.pushOwn('g', { text: '她的回复', ts: T0 });
  const plain = c.history('g', 'current', T0);
  assert.deepEqual(plain, [
    { sender: 'U1', body: '第一个问题', timestamp: T0 },
    { sender: OWN_LABEL, body: '她的回复', timestamp: T0, own: true },
  ]);
  const named = c.history('g', 'current', T0, { showNames: true });
  assert.equal(named[1].sender, OWN_LABEL, 'no display-name suffix on her line');
  assert.match(named[0].sender, /小明/, 'positive control: the member keeps theirs');
  assert.deepEqual(c.lines('g', 'current', 15, 200, T0).map((l) => l.sender), ['U1']);
  assert.deepEqual(c.ownEarlier('g', 's1', 99), ['q1']);
});

test('her own lines go after the idle time with no turn; a touch restarts it; members stay', () => {
  const c = buffer({ maxAgeMs: 24 * 3600000 });
  say(c, 'q1', '问题');
  c.pushOwn('g', { text: '回复', ts: T0 });
  c.touch('g', T0 + OWN_IDLE_MS);
  assert.equal(c.history('g', 'x', T0 + OWN_IDLE_MS + 1000).length, 2, 'the touch kept her line');
  assert.equal(c.history('g', 'x', T0 + 2 * OWN_IDLE_MS + 1000).length, 1);
  assert.equal(c.history('g', 'x', T0 + 2 * OWN_IDLE_MS + 1000)[0].sender, 'U1');
  // The sweep applies it too, so a quiet group does not keep her text in memory.
  const d = buffer({ maxAgeMs: 24 * 3600000 });
  d.pushOwn('g', { text: '回复', ts: T0 });
  assert.equal(d.sweep(T0 + OWN_IDLE_MS - 1), 1, 'positive control: held until the idle time is up');
  assert.equal(d.sweep(T0 + OWN_IDLE_MS), 0, 'gone at exactly the idle time');
});

test('ownDeadline: the earliest idle deadline of a group holding her lines, moved by a touch; none once they are gone', () => {
  const c = buffer({ maxAgeMs: 24 * 3600000 });
  assert.equal(c.ownDeadline(), null);
  say(c, 'q1', '问题');
  c.touch('g', T0);
  assert.equal(c.ownDeadline(), null, "members' lines alone set no deadline");
  c.pushOwn('g', { text: '回复', ts: T0 });
  c.pushOwn('h', { text: '另一个群的回复', ts: T0 + 5000 });
  assert.equal(c.ownDeadline(), T0 + OWN_IDLE_MS);
  assert.equal(c.ownHeld(), 2);
  c.touch('g', T0 + 10000);
  assert.equal(c.ownDeadline(), T0 + 5000 + OWN_IDLE_MS, 'the touch moved g past h');
  c.sweep(T0 + 5000 + OWN_IDLE_MS);
  assert.equal(c.ownHeld(), 1, 'h went at its deadline, g stays');
  assert.equal(c.ownDeadline(), T0 + 10000 + OWN_IDLE_MS);
  c.sweep(T0 + 10000 + OWN_IDLE_MS);
  assert.equal(c.ownHeld(), 0);
  assert.equal(c.ownDeadline(), null);
  assert.equal(c.history('g', 'x', T0 + 10000 + OWN_IDLE_MS).length, 1, "the member's line stays");
});

test('her own lines share the item cap, and clear() takes them with the rest', () => {
  const c = buffer({ maxItems: 2 });
  say(c, 'q1', '问题一');
  c.pushOwn('g', { text: '回复一', ts: T0 });
  say(c, 'q2', '问题二');
  assert.deepEqual(c.history('g', 'x', T0).map((l) => l.body), ['回复一', '问题二']);
  c.clear('g');
  assert.deepEqual(c.history('g', 'x', T0), []);
});

test('her newest answer keeps both ends and its own room; an older one is cut as any line is', () => {
  const c = buffer();
  const answer = `开头。${'中'.repeat(1400)}第三点到这里停下。`;
  say(c, 'q0', '更早的话');
  c.pushOwn('g', { text: `旧的开头。${'旧'.repeat(1400)}旧的结尾。`, ts: T0 });
  c.pushOwn('g', { text: answer, ts: T0 });
  const [old, newest] = c.history('g', 'x', T0).filter((l) => l.own);
  assert.ok(newest.body.startsWith('开头。') && newest.body.endsWith('第三点到这里停下。') && newest.body.includes('（中间省略）'), newest.body.slice(-30));
  assert.ok(estimateTokens(newest.body) <= 2000);
  assert.ok(old.body.endsWith('（太长，后面省略）'), 'control: the older one keeps only its beginning');
  // Twenty ordinary lines after it once pushed it out of the token cap.
  for (let i = 0; i < 38; i += 1) say(c, `m${i}`, '普'.repeat(60));
  const later = c.history('g', 'x', T0);
  assert.equal(later.find((l) => l.own)?.body, newest.body, 'still there');
  assert.ok(later.filter((l) => !l.own).reduce((n, l) => n + estimateTokens(l.body), 0) <= 3000, 'and the others keep the cap they had');
  // It is one line of the ring like any other: the count and the idle limit still take it.
  say(c, 'm98', '一');
  say(c, 'm99', '二');
  assert.equal(c.history('g', 'x', T0).some((l) => l.own), false, 'past forty lines');
  c.pushOwn('g', { text: '短的', ts: T0 });
  assert.equal(c.history('g', 'x', T0).at(-1).body, '短的', 'a short one is whole');
  assert.equal(c.history('g', 'x', T0 + OWN_IDLE_MS).some((l) => l.own), false);
});

test('quoted: only a line still held in the same group, hers by the event it answered, a member\'s by its own index', () => {
  const c = buffer({ maxItems: 3 });
  say(c, 'a', '第一句', { refKey: 'ra' });
  c.pushOwn('g', { text: '她的回答', ts: T0, answers: 'a' });
  const find = (o, at = T0, g = 'g') => c.quoted(g, o, at);
  // indexed, idxShape: for the log line, whether a member's line has an index of its own and that index's shape.
  assert.deepEqual(find({ refKey: 'ra' }), { own: false, newest: false, sender: 'U1', body: '第一句', indexed: true, idxShape: null });
  assert.deepEqual(find({ refKey: 'rx', answers: 'a' }), { own: true, newest: true, sender: OWN_LABEL, body: '她的回答', indexed: null, idxShape: null });
  assert.equal(find({ refKey: 'rx' }), null);
  assert.equal(find({}), null, 'lines with no index of their own never match nothing');
  assert.equal(find({ refKey: 'ra' }, T0, 'other'), null, 'another group holds nothing of it');
  assert.equal(find({ answers: 'a' }, T0 + OWN_IDLE_MS + 1), null, 'gone with the idle limit');
  for (const k of ['b', 'c', 'd']) say(c, k, k);
  assert.equal(find({ refKey: 'ra' }), null, 'gone with the count');
});

test('quoted: the asking message is never its own quote, and skipping it leaves her lines and the others alone', () => {
  const c = buffer();
  say(c, 'a', '第一句', { refKey: 'ra' });
  c.pushOwn('g', { text: '她的回答', ts: T0, answers: 'a' });
  say(c, 'ask', '问这句', { refKey: 'rask' });
  const find = (o, skipEventKey) => c.quoted('g', o, T0, { skipEventKey });
  assert.equal(find({ refKey: 'rask' }).body, '问这句', 'positive control: found when nothing is skipped');
  assert.equal(find({ refKey: 'rask' }, 'ask'), null);
  assert.equal(find({ refKey: 'ra' }, 'ask').body, '第一句');
  assert.equal(find({ refKey: 'rx', answers: 'a' }, 'ask').own, true);
  // An older line with the same index is what the skip leaves.
  say(c, 'twin', '同一个序号的旧话', { refKey: 'rtwin' });
  say(c, 'ask2', '又问', { refKey: 'rtwin' });
  assert.equal(find({ refKey: 'rtwin' }).body, '又问', 'positive control: the newest wins');
  assert.equal(find({ refKey: 'rtwin' }, 'ask2').body, '同一个序号的旧话');
});

test('memberIndexes: counts of member lines, of those with an index, and the newest index shape; never hers, never the skipped one', () => {
  const c = buffer({ maxAgeMs: 1000 });
  assert.deepEqual(c.memberIndexes('g', T0), { held: 0, keyed: 0, newest: null });
  say(c, 'a', '没有序号');
  assert.deepEqual(c.memberIndexes('g', T0), { held: 1, keyed: 0, newest: null });
  say(c, 'b', '有序号', { refKey: 'rb', refShape: { refLen: 20, refPrefix: 'REFIDX_' } });
  say(c, 'c', '也有', { refKey: 'rc', refShape: { refLen: 9, refPrefix: null } });
  c.pushOwn('g', { text: '她的回答', ts: T0, answers: 'a' });
  assert.deepEqual(c.memberIndexes('g', T0), { held: 3, keyed: 2, newest: { refLen: 9, refPrefix: null } });
  assert.deepEqual(c.memberIndexes('g', T0, { skipEventKey: 'c' }), { held: 2, keyed: 1, newest: { refLen: 20, refPrefix: 'REFIDX_' } });
  assert.deepEqual(c.memberIndexes('other', T0), { held: 0, keyed: 0, newest: null }, 'per group');
  // A shape with no key is not kept: there is nothing it could be found by.
  say(c, 'd', '只有形状', { refShape: { refLen: 5, refPrefix: null } });
  assert.deepEqual(c.memberIndexes('g', T0).newest, { refLen: 9, refPrefix: null });
  assert.deepEqual(c.memberIndexes('g', T0 + 2000), { held: 0, keyed: 0, newest: null }, 'gone with the age cap');
});

// Compare only (owner's decision, 2026-12-24): a text is a key into the ring, and what comes back is the held line.
test('quotedByText: the newest member line whose own words are equal after collapsing whitespace; whole texts only', () => {
  const c = buffer();
  const find = (text, opts) => c.quotedByText('g', text, T0, opts);
  assert.deepEqual(find('明天下雨的概率是八成'), { line: null, equal: 0, near: 0, short: false }, 'an empty ring');
  say(c, 'a', '  明天\n下雨  的概率是八成 [图片]', { said: '  明天\n下雨  的概率是八成', refKey: 'ra', refShape: { refLen: 20, refPrefix: 'REFIDX_' } });
  say(c, 'b', '另一句话，没有序号');
  // Whitespace runs are one space on both sides; the line comes back as the ring holds it, placeholder and all.
  const hit = find('明天 下雨\t\t的概率是八成\u3000');
  assert.deepEqual(hit, { line: { own: false, newest: false, sender: 'U1', body: '  明天\n下雨  的概率是八成 [图片]', indexed: true, idxShape: { refLen: 20, refPrefix: 'REFIDX_' } }, equal: 1, near: 0, short: false });
  assert.deepEqual(find('另一句话，没有序号').line, { own: false, newest: false, sender: 'U1', body: '另一句话，没有序号', indexed: false, idxShape: null }, 'a line with no index is found, and said to have none');
  // Nothing fuzzy: one character more or less, a part of a line, another case, and no whitespace at all are misses.
  // Each is long enough to be a key (short: false), so it is the words that miss.
  for (const text of ['明天 下雨 的概率是八成。', '明天 下雨 的概率是八', '下雨 的概率是八成', '明天下雨的概率是八成', '另一句话，没有序号 [图片]']) {
    assert.deepEqual({ ...find(text), near: 0 }, { line: null, equal: 0, near: 0, short: false }, JSON.stringify(text));
  }
  for (const text of ['', '   ']) assert.deepEqual(find(text), { line: null, equal: 0, near: 0, short: true }, JSON.stringify(text));
  say(c, 'c', 'Hello World');
  assert.equal(find('hello world').line, null, 'case is not folded');
  assert.equal(find('Hello  World').line.body, 'Hello World', 'positive control');
  // Nor are full-width forms folded into the ordinary ones.
  say(c, 'd', 'ＡＢＣ１２３４５');
  assert.deepEqual(find('ABC12345'), { line: null, equal: 0, near: 0, short: false });
  assert.equal(find('ＡＢＣ１２３４５').line.body, 'ＡＢＣ１２３４５', 'positive control: the exact text finds it');
  // Without said, the stored text is what is compared.
  assert.equal(find('另一句话，没有序号').equal, 1);
  assert.equal(find('明天 下雨 的概率是八成 [图片]').line, null, 'with said, the placeholder is not part of the words');
});

test('quotedByText: never her own lines, never the asking message, never another group; two equal lines give the newest and a count of 2', () => {
  const c = buffer({ maxAgeMs: 1000 });
  const find = (text, opts, at = T0, g = 'g') => c.quotedByText(g, text, at, opts);
  c.pushOwn('g', { text: '她说过的一句完整的话', ts: T0, answers: 'q' });
  assert.deepEqual(find('她说过的一句完整的话'), { line: null, equal: 0, near: 0, short: false }, 'her line is not compared, and is not counted as near either');
  say(c, 'm', '她说过的一句完整的话');
  assert.equal(find('她说过的一句完整的话').line.own, false, 'positive control: a member saying the same words is found');
  assert.equal(find('她说过的一句完整的话').equal, 1);

  say(c, 'ask', '问的就是上面这一句');
  assert.equal(find('问的就是上面这一句').line.body, '问的就是上面这一句', 'positive control: found when nothing is skipped');
  assert.deepEqual(find('问的就是上面这一句', { skipEventKey: 'ask' }), { line: null, equal: 0, near: 0, short: false });
  assert.equal(find('她说过的一句完整的话', { skipEventKey: 'ask' }).line.body, '她说过的一句完整的话', 'the skip leaves the others');
  assert.equal(find('她说过的一句完整的话', {}, T0, 'other').line, null, 'another group holds nothing of it');

  c.push('g', { senderKey: 's1', text: '重复说了两遍的话', ts: T0, eventKey: 'old', refKey: 'rold', refShape: { refLen: 9, refPrefix: null } });
  c.push('g', { senderKey: 's2', text: '重复说了两遍的话', ts: T0, eventKey: 'new' });
  const twice = find('重复说了两遍的话');
  assert.deepEqual([twice.equal, twice.line.sender, twice.line.indexed], [2, 'U2', false], 'the newest of the two');
  assert.deepEqual([find('重复说了两遍的话', { skipEventKey: 'new' }).equal, find('重复说了两遍的话', { skipEventKey: 'new' }).line.sender], [1, 'U1']);
  // Names, when the group shows them, as for a line found by index.
  c.push('g', { senderKey: 's3', text: '带着名字说的一句话', ts: T0, eventKey: 'named', displayName: '小明' });
  assert.match(find('带着名字说的一句话', { showNames: true }).line.sender, /小明/);
  assert.equal(find('带着名字说的一句话').line.sender, 'U3');
  assert.deepEqual(find('重复说了两遍的话', {}, T0 + 2000), { line: null, equal: 0, near: 0, short: false }, 'gone with the age cap');
});

test('quotedByText: on a miss, near counts the member lines that begin alike, from 8 characters; a count and nothing else', () => {
  const c = buffer();
  const near = (text, opts) => c.quotedByText('g', text, T0, opts).near;
  say(c, 'a', '这是一句相当长的群友说的话，后面还有很多内容');
  say(c, 'b', '这是一句相当长的群友说的话');
  say(c, 'c', '短的一句');
  c.pushOwn('g', { text: '这是一句相当长的群友说的话，她也说过', ts: T0 });
  // The given text is the beginning of two held lines (a shortened text), her line not counted.
  assert.equal(near('这是一句相当长的'), 2);
  assert.equal(near('这是一句相当长的', { skipEventKey: 'a' }), 1, 'the asking message is not counted');
  // A held line is the beginning of the given text (a text with something added).
  assert.equal(near('这是一句相当长的群友说的话，后面还有很多内容，再加一点'), 2);
  // Under 8 characters on the shorter side nothing counts, whichever side is shorter. A given text that short is not
  // used at all (short), so the floor itself shows on held lines: 7 characters against 8.
  assert.deepEqual(c.quotedByText('g', '这是一句相当长', T0), { line: null, equal: 0, near: 0, short: true }, '7 characters');
  assert.equal(near('短的一句，再加上后面的话'), 0, 'the held line is the shorter one, 4 characters');
  say(c, 'd', '只有七个字的话');
  say(c, 'e', '恰好八个字的一句');
  assert.equal(near('只有七个字的话，后面加了话'), 0, 'the held line is the shorter one, 7 characters');
  assert.equal(near('恰好八个字的一句，后面加了话'), 1, 'positive control: 8 characters');
  // Characters are code points: seven of an astral one are 14 UTF-16 units and still 7.
  say(c, 'f', '😀'.repeat(7));
  say(c, 'g', '😀'.repeat(8));
  assert.equal(near(`${'😀'.repeat(8)}后面加了话`), 1, 'the line of 8 counts, the line of 7 does not');
  assert.equal(near('完全不相干的另外一句话'), 0);
  // An equal line is a hit, with no near count.
  assert.deepEqual([c.quotedByText('g', '这是一句相当长的群友说的话', T0).equal, near('这是一句相当长的群友说的话')], [1, 0]);
});

// Short common lines repeat in a group, so equal words do not show which line was quoted (TEXT_KEY_MIN_CHARS).
test('quotedByText: a text under 8 characters is not used as a key and finds nothing; equal is still the count', () => {
  assert.equal(TEXT_KEY_MIN_CHARS, 8);
  const c = buffer();
  const find = (text, opts) => c.quotedByText('g', text, T0, opts);
  say(c, 'a', '好的');
  c.push('g', { senderKey: 's2', text: '好的', ts: T0, eventKey: 'b' });
  c.pushOwn('g', { text: '好的', ts: T0, answers: 'a' });
  assert.deepEqual(find('好的'), { line: null, equal: 2, near: 0, short: true }, 'two members said it, her own line is not counted');
  assert.deepEqual(find('好的', { skipEventKey: 'b' }), { line: null, equal: 1, near: 0, short: true }, 'nor is the asking message');
  assert.deepEqual(find('好吧'), { line: null, equal: 0, near: 0, short: true });
  // 7 characters against 8.
  say(c, 'c', '一二三四五六七');
  say(c, 'd', '一二三四五六七八');
  assert.deepEqual(find('一二三四五六七'), { line: null, equal: 1, near: 0, short: true });
  const eight = find('一二三四五六七八');
  assert.deepEqual([eight.line.body, eight.equal, eight.short], ['一二三四五六七八', 1, false], 'positive control: 8 characters are a key');
  // Counted after the normalization: whitespace runs are one character, the ends none.
  say(c, 'e', '甲乙丙 丁戊己');
  say(c, 'f', '甲乙丙丁 戊己庚');
  assert.deepEqual(find('  甲乙丙 \t\n 丁戊己  '), { line: null, equal: 1, near: 0, short: true }, '13 characters as given, 7 as compared');
  assert.equal(find(' 甲乙丙丁\n戊己庚 ').line.body, '甲乙丙丁 戊己庚', 'positive control: 8 as compared');
  // Counted in code points: an astral character is one, though it is two UTF-16 units.
  say(c, 'g', '😀'.repeat(7));
  say(c, 'h', '😀'.repeat(8));
  assert.equal('😀'.repeat(7).length, 14, 'positive control: 14 units');
  assert.deepEqual(find('😀'.repeat(7)), { line: null, equal: 1, near: 0, short: true });
  assert.equal(find('😀'.repeat(8)).line.body, '😀'.repeat(8), 'positive control: 8 of them are a key');
});
