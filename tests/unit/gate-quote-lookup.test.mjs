// The quoted-line lookup on raw payloads, through normalize and the gate together: the ext ref_msg_idx first, then on
// type 103 the element index, then the text QQ attaches, compared whole against members' own words (owner's decision,
// 2026-12-24, compare only), all only against lines in the group's memory. Whether any of the three finds a member's
// line on real QQ is not known; these are the cases the next field test tells apart, and the log line it is read from.
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { normalize } from '../../src/clo-plugin/lib/channels/qq/normalize.js';
import { createLog, sanitizeData } from '../../src/clo-plugin/lib/core/log.js';
import { renderUserMessage } from '../../src/clo-plugin/lib/core/turn.js';
import { GROUP_A, GROUP_B, makeEffective, makeHarness, MEMBER, MEMBER2, OWNER } from '../fixtures/inbound.mjs';
import { atImage, fullAt, image103, plain, quoted, quotedText } from '../fixtures/qq-events.mjs';

const dir = mkdtempSync(join(tmpdir(), 'clo-quote-lookup-'));
const open = [];
after(async () => {
  for (const h of open) await h.close();
  rmSync(dir, { recursive: true, force: true });
});

// Interjections off: a member's line is kept and nothing else happens to it.
const quiet = (over = {}) => makeEffective({ qq: { groups: { [GROUP_A]: { interject: false, ...over }, [GROUP_B]: { interject: false } } } });
function harness(opts = {}) {
  const h = makeHarness({ effective: quiet(), ...opts });
  open.push(h);
  return h;
}

// One raw payload, normalized as the connection does it and sent through the gate. o: what the fixture takes.
const here = (h, o = {}) => ({ group: GROUP_A, member: MEMBER, timestamp: new Date(h.now()).toISOString(), ...o });
const through = (h, [type, payload]) => h.sendAndFlush(normalize(type, structuredClone(payload), { receivedAt: h.now() }));
const says = (h, text, o) => through(h, plain(text, here(h, { member: MEMBER2, ...o })));
const asks = (h, text, o) => through(h, quotedText(text, here(h, o)));

const turnOf = (h, e) => h.dispatched.find((t) => t.eventKey === h.store.key(e.messageId));
const quotedOf = (h, e) => {
  const turn = turnOf(h, e);
  assert.ok(turn, 'positive control: the asking message got a turn');
  return turn.quoted;
};
const lineOf = (h, e) => h.logs.find((l) => l.event === 'quote' && l.eventKey === h.store.key(e.messageId));
const facts = (h, e, ...keys) => {
  const line = lineOf(h, e);
  assert.ok(line, 'positive control: a quote line was logged');
  return keys.map((k) => line[k]);
};
const NOT_FOUND = { found: false, own: false };

test('equal ext indexes: the member line is found by the ext key, on type 103 and on type 0', async () => {
  const h = harness();
  await says(h, '明天下雨的概率是八成', { msgIdx: 'IDX-ONE' });
  const a = await asks(h, '这个说得对吗', { refIdx: 'IDX-ONE' });
  assert.deepEqual({ ...quotedOf(h, a), sender: undefined }, { found: true, own: false, newest: false, sender: undefined, body: '明天下雨的概率是八成' });
  assert.match(quotedOf(h, a).sender, /^U\d+$/);
  assert.deepEqual(facts(h, a, 'state', 'reason', 'via', 'kind', 'elem'), ['member', null, 'ext', 't103', 'absent']);
  // The element says the same: nothing more to try, and it is the ext key that found it.
  const b = await asks(h, '再问一次', { refIdx: 'IDX-ONE', elemIdx: 'IDX-ONE' });
  assert.equal(quotedOf(h, b).body, '明天下雨的概率是八成');
  assert.deepEqual(facts(h, b, 'state', 'via', 'elem'), ['member', 'ext', 'same']);
  const c = await through(h, fullAt('类型 0 的引用', here(h, { ext: ['ref_msg_idx=IDX-ONE'] })));
  assert.equal(quotedOf(h, c).body, '明天下雨的概率是八成');
  assert.deepEqual(facts(h, c, 'state', 'via', 'kind', 'elem', 'quoteShape'), ['member', 'ext', 't0', 'absent', null]);
});

test('the ext index differs but the element index is the member line\'s own: found by the element key', async () => {
  const h = harness();
  await says(h, '明天下雨的概率是八成', { msgIdx: 'IDX-ONE' });
  await says(h, '另一句不相干的话', { msgIdx: 'IDX-TWO' });
  const a = await asks(h, '这个说得对吗', { refIdx: 'REF-ELSE', elemIdx: 'IDX-ONE' });
  assert.deepEqual({ ...quotedOf(h, a), sender: undefined }, { found: true, own: false, newest: false, sender: undefined, body: '明天下雨的概率是八成' });
  assert.deepEqual(facts(h, a, 'state', 'reason', 'via', 'kind', 'elem', 'quoteShape'), ['member', null, 'elem', 't103', 'differs', 'n1,i0,c1,a0,x0']);
  // Both miss: said to be out of sight, as before.
  const b = await asks(h, '那这个呢', { refIdx: 'REF-ELSE', elemIdx: 'IDX-NEVER' });
  assert.deepEqual(quotedOf(h, b), NOT_FOUND);
  assert.deepEqual(facts(h, b, 'state', 'reason', 'via', 'elem'), ['none', 'unknown', null, 'differs']);
  // On type 0 an element index is not read at all.
  const [type, payload] = quotedText('类型 0', here(h, { refIdx: 'REF-ELSE', elemIdx: 'IDX-ONE', extra: { message_type: 0 } }));
  const c = await through(h, [type, payload]);
  assert.deepEqual(quotedOf(h, c), NOT_FOUND);
  assert.deepEqual(facts(h, c, 'state', 'via', 'kind', 'elem'), ['none', null, 't0', 'absent']);
  // The gate holds to type 103 itself, whatever an event object carries: an element index put on the event by hand.
  const byHand = (msgType) => {
    const evt = normalize(...quotedText('手工放的序号', here(h, { refIdx: 'REF-ELSE', extra: { message_type: msgType } })), { receivedAt: h.now() });
    assert.deepEqual([evt.msgType, evt.quoteElemIdx], [msgType, null], 'positive control: normalize put no element index on it');
    return h.sendAndFlush({ ...evt, quoteElemIdx: 'IDX-ONE' });
  };
  const handZero = await byHand(0);
  assert.deepEqual(quotedOf(h, handZero), NOT_FOUND);
  assert.deepEqual(facts(h, handZero, 'state', 'via', 'kind', 'elem'), ['none', null, 't0', 'absent']);
  const hand103 = await byHand(103);
  assert.equal(quotedOf(h, hand103).body, '明天下雨的概率是八成', 'positive control: the same index on type 103 finds the line');
  assert.deepEqual(facts(h, hand103, 'via', 'kind', 'elem'), ['elem', 't103', 'differs']);
});

test('a member line that carried no msg_idx cannot be found, and the line says so in counts', async () => {
  const h = harness();
  await says(h, '这句没有序号', { msgIdx: null });
  const a = await asks(h, '这个说得对吗', { refIdx: 'REF-X', elemIdx: 'ELEM-X' });
  assert.deepEqual(quotedOf(h, a), NOT_FOUND);
  assert.deepEqual(facts(h, a, 'state', 'reason', 'held', 'keyed', 'ownIdx', 'newestLen', 'newestPrefix', 'foundIdx'), ['none', 'unknown', 1, 0, 'present', null, null, null]);
  // The asking message is not counted, though it is held and has an index: one more line with an index moves both counts.
  await says(h, '这句有序号', { msgIdx: 'MSGIDX_abcdefgh12' });
  const b = await asks(h, '再问', { refIdx: 'REF-X', elemIdx: 'ELEM-X', msgIdx: null });
  assert.deepEqual(facts(h, b, 'held', 'keyed', 'ownIdx', 'refLen', 'newestLen', 'newestPrefix'), [3, 2, 'absent', null, 17, 'MSGIDX_']);
});

test('an @ with a picture in one message, whose element index is its own: it is never its own quote', async () => {
  const h = harness();
  const self = await through(h, atImage('看这个', here(h, { msgIdx: 'ELEMENT-INDEX' })));
  assert.deepEqual(quotedOf(h, self), NOT_FOUND);
  assert.deepEqual(facts(h, self, 'state', 'reason', 'via', 'kind', 'elem', 'held', 'quoteShape'), ['none', 'unknown', null, 't103', 'differs', 0, 'n1,i0,c1,a1,x0']);
  // The same for an ext value that names the message itself.
  const loop = await through(h, fullAt('引用自己', here(h, { msgIdx: 'SELF-IDX', ext: ['ref_msg_idx=SELF-IDX'] })));
  assert.deepEqual(quotedOf(h, loop), NOT_FOUND);
  // Positive control: both are in memory under those indexes, and another message finds them there.
  const other = await asks(h, '上面那张图呢', { member: MEMBER2, refIdx: 'REF-ELSE', elemIdx: 'ELEMENT-INDEX' });
  assert.equal(quotedOf(h, other).body, '看这个 [图片]');
  assert.deepEqual(facts(h, other, 'state', 'via'), ['member', 'elem']);
  const again = await asks(h, '那句呢', { member: MEMBER2, refIdx: 'SELF-IDX' });
  assert.equal(quotedOf(h, again).body, '引用自己');
});

test('the element key never brings back a line that was kept out of memory', async () => {
  const h = harness();
  const groupKey = h.store.key(GROUP_A);
  await says(h, '留在内存里的话', { msgIdx: 'IDX-KEPT' });

  h.store.setControl(`group_paused:${groupKey}`, '1', 'test');
  const paused = await says(h, '暂停时说的话', { msgIdx: 'IDX-PAUSED' });
  h.store.delControl(`group_paused:${groupKey}`);
  assert.equal(h.policy.check('色情网站分享').hit, true, 'positive control: this text hits a local rule');
  await says(h, '色情网站分享', { msgIdx: 'IDX-RULE' });
  const elsewhere = await says(h, '另一个群的话', { group: GROUP_B, msgIdx: 'IDX-OTHER' });
  h.eff.current = { ...quiet(), mode: 'dry-run' };
  const dry = await says(h, '试运行时说的话', { msgIdx: 'IDX-DRY' });
  h.eff.current = quiet({ noticeGiven: false });
  const untold = await says(h, '告知之前说的话', { msgIdx: 'IDX-UNTOLD' });
  h.eff.current = quiet();
  assert.deepEqual([paused, dry, untold].map((e) => h.row(e).state), ['paused', 'dry_run', 'skipped'], 'positive control: each was kept out for its own reason');
  assert.equal(h.row(untold).reason, 'notice_pending');
  assert.equal(h.row(elsewhere).state, 'skipped', 'positive control: the other group took its line');

  for (const idx of ['IDX-PAUSED', 'IDX-RULE', 'IDX-OTHER', 'IDX-DRY', 'IDX-UNTOLD']) {
    const miss = await asks(h, '说的是什么', { refIdx: `REF-${idx}`, elemIdx: idx });
    assert.deepEqual(quotedOf(h, miss), NOT_FOUND, idx);
    assert.deepEqual(facts(h, miss, 'state', 'reason', 'via', 'elem'), ['none', 'unknown', null, 'differs'], idx);
    // Positive control beside each: the same question about a kept line is answered through the element key.
    const hit = await asks(h, '说的是什么', { refIdx: `REF-${idx}`, elemIdx: 'IDX-KEPT' });
    assert.equal(quotedOf(h, hit).body, '留在内存里的话', idx);
    assert.equal(facts(h, hit, 'via')[0], 'elem', idx);
    // Past the hour, so the count of answers per person is never what keeps a line back.
    h.advance(3600000);
  }
  // Positive control: the other group's line is in that group's memory, and the same key finds it there.
  const there = await asks(h, '说的是什么', { group: GROUP_B, refIdx: 'REF-B', elemIdx: 'IDX-OTHER' });
  assert.equal(quotedOf(h, there).body, '另一个群的话');
});

test('the element index alone never makes a reply to her, and never brings her own line back', async () => {
  const h = harness();
  h.exit.finishTurn = async () => ({ state: 'completed', reason: 'sent', posted: ['第一点。第二点。'] });
  const first = await through(h, fullAt('讲讲这件事', here(h)));
  h.store.addBotRef(h.store.key('BOT-IDX'), h.store.key(GROUP_A), h.store.key(first.messageId));

  // No @: only the ext value can make it a reply to her.
  const withElem = (refIdx) => {
    const [type, payload] = image103('第二点什么意思', refIdx, here(h));
    payload.msg_elements[0].msg_idx = 'BOT-IDX';
    return through(h, [type, payload]);
  };
  const byElem = await withElem('REF-ELSE');
  assert.equal(h.row(byElem).cls, 'ordinary');
  assert.equal(turnOf(h, byElem), undefined);
  assert.equal(lineOf(h, byElem), undefined, 'no lookup for a message that is not to her');
  const byExt = await through(h, quoted('第二点什么意思', 'BOT-IDX', here(h)));
  assert.equal(h.row(byExt).cls, 'reply_bot', 'positive control: the ext value does');
  // Her own line, through the ext key and bot_refs as before.
  assert.deepEqual(quotedOf(h, byExt), { found: true, own: true, newest: true, sender: '可洛', body: '第一点。第二点。' });
  assert.deepEqual(facts(h, byExt, 'state', 'reason', 'via', 'kind', 'elem'), ['own', null, 'ext', 't0', 'absent']);

  // With a real @ the lookup runs, and the element key is for members' lines only.
  const at = await asks(h, '第二点什么意思', { refIdx: 'REF-ELSE', elemIdx: 'BOT-IDX' });
  assert.equal(h.row(at).cls, 'at');
  assert.deepEqual(quotedOf(h, at), NOT_FOUND);
  assert.deepEqual(facts(h, at, 'state', 'reason', 'via', 'elem'), ['none', 'unknown', null, 'differs']);

  // Hers by the ext value but no longer held: the element key is not tried, whatever it names.
  await says(h, '群友的一句话', { msgIdx: 'IDX-MEMBER' });
  const control = await asks(h, '这句呢', { refIdx: 'REF-ELSE', elemIdx: 'IDX-MEMBER' });
  assert.equal(quotedOf(h, control).body, '群友的一句话', 'positive control: the element key finds this line');
  h.advance(3 * 3600000);
  const gone = await asks(h, '第二点什么意思', { refIdx: 'BOT-IDX', elemIdx: 'IDX-MEMBER' });
  assert.deepEqual(quotedOf(h, gone), { found: false, own: true });
  assert.deepEqual(facts(h, gone, 'state', 'reason', 'via', 'elem'), ['none', 'own_gone', null, 'differs']);
  const still = await asks(h, '这句呢', { refIdx: 'REF-ELSE', elemIdx: 'IDX-MEMBER' });
  assert.equal(quotedOf(h, still).body, '群友的一句话', 'positive control: that member line was still held');
});

test('the quote line goes through the real log whole, and holds no index, no hash of a member line and no text', async () => {
  const sub = mkdtempSync(join(dir, 'log-'));
  const logFile = join(sub, 'events.jsonl');
  const log = createLog(logFile);
  const h = harness({ log, dbFile: join(sub, 'clo.db') });
  const read = () => readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const written = (e) => read().find((l) => l.event === 'quote' && l.eventKey === h.store.key(e.messageId));

  await says(h, '这句话不能落盘QUOTEPLANT', { msgIdx: 'MSGIDX_RAWIDXPLANT1' });
  const miss = await asks(h, '问这句ASKPLANT', { refIdx: 'REFIDX_REFPLANT22', elemIdx: 'ELEMIDX_ELEMPLANT3', msgIdx: 'MSGIDX_OWNPLANT4444' });
  const hit = await asks(h, '再问这句ASKPLANT', { refIdx: 'REFIDX_REFPLANT22', elemIdx: 'MSGIDX_RAWIDXPLANT1', msgIdx: 'MSGIDX_OWNPLANT5555' });
  assert.equal(turnOf(h, hit).quoted.body, '这句话不能落盘QUOTEPLANT', 'positive control: the line was found');

  const KEYS = ['eventKey', 'groupKey', 'state', 'reason', 'via', 'textCmp', 'textEq', 'textNear', 'kind', 'elem', 'elemLen', 'elemPrefix', 'held', 'keyed', 'ownIdx', 'refLen', 'refPrefix',
    'foundIdx', 'foundLen', 'foundPrefix', 'newestLen', 'newestPrefix', 'quoteShape', 'extKeys'];
  const own = ['event', 'pid', 't', 'gen'];
  for (const e of [miss, hit]) assert.deepEqual(Object.keys(written(e)).sort(), [...KEYS, ...own].sort(), 'every key the gate gave is in the written line');
  assert.equal(log.droppedKeys(), 0, 'no line of this run lost a key');
  const { pid, t, gen, ...missLine } = written(miss);
  assert.deepEqual(missLine, {
    event: 'quote', eventKey: h.store.key(miss.messageId), groupKey: h.store.key(GROUP_A), state: 'none', reason: 'unknown', via: null,
    textCmp: 'miss', textEq: null, textNear: 0,
    kind: 't103', elem: 'differs', elemLen: 18, elemPrefix: 'ELEMIDX_', held: 1, keyed: 1, ownIdx: 'present', refLen: 19, refPrefix: 'MSGIDX_',
    foundIdx: null, foundLen: null, foundPrefix: null, newestLen: 19, newestPrefix: 'MSGIDX_', quoteShape: 'n1,i0,c1,a0,x0', extKeys: 'msg_idx,auth_token,ref_msg_idx',
  });
  // A found line: the index shape is that line's own, and the newest-line shape is left out.
  const hitLine = written(hit);
  assert.deepEqual([hitLine.state, hitLine.via, hitLine.held, hitLine.keyed, hitLine.textCmp, hitLine.textEq, hitLine.textNear], ['member', 'elem', 2, 2, 'none', null, null]);
  assert.deepEqual([hitLine.foundIdx, hitLine.foundLen, hitLine.foundPrefix, hitLine.newestLen, hitLine.newestPrefix], ['present', 19, 'MSGIDX_', null, null]);
  assert.equal(sanitizeData(missLine).dropped, 1, 'positive control: the sanitizer counts a key it does not know (event)');
  log('quote', { eventKey: 'x', notAKey: 1 });
  assert.equal(log.droppedKeys(), 1, 'positive control: a dropped key is counted');

  const text = readFileSync(logFile, 'utf8');
  for (const present of ['auth_token', 'MSGIDX_', 'ELEMIDX_', h.store.key(miss.messageId)]) assert.ok(text.includes(present), `positive control: ${present}`);
  const PLANTS = /QUOTEPLANT|ASKPLANT|RAWIDXPLANT|REFPLANT|ELEMPLANT|OWNPLANT|AUTH1|QUOTED-ELEMENT-TEXT/;
  assert.doesNotMatch(text, PLANTS);
  // Nor a keyed hash of the member line's index or of the element index: only reply_ref hashes an index, the ext one.
  for (const idx of ['MSGIDX_RAWIDXPLANT1', 'ELEMIDX_ELEMPLANT3', 'MSGIDX_OWNPLANT4444']) assert.ok(!text.includes(h.store.key(idx)), idx);
  assert.ok(text.includes(h.store.key('REFIDX_REFPLANT22')), 'positive control: reply_ref has the hash of the ext value, as before');
  // The database files, read the same way for the control and for the scan.
  const dbBytes = () => {
    const files = readdirSync(sub).filter((n) => n.startsWith('clo.db'));
    return { files, bytes: files.map((n) => readFileSync(join(sub, n), 'latin1')).join('\n') };
  };
  const db = dbBytes();
  assert.ok(db.files.includes('clo.db'), 'positive control: the database file is in the scanned folder');
  assert.ok(db.bytes.includes(h.store.key(miss.messageId)), 'positive control: a value known to be stored is found by this read');
  assert.doesNotMatch(db.bytes, PLANTS);
});

// ---- compare only (owner's decision, 2026-12-24): the text QQ attaches is a key into the group's memory ----

const textFacts = (h, e) => facts(h, e, 'state', 'reason', 'via', 'textCmp', 'textEq', 'textNear');
// What the model is sent for a turn, as turn.js writes it.
const sentFor = (h, e) => renderUserMessage(turnOf(h, e));

test('both indexes differ but the attached text equals a held member line: found by text, and the model gets the memory line', async () => {
  const h = harness();
  // The two differ in whitespace only, so the test can tell which of them went on.
  const MEMORY = '明天下雨的概率  是八成\n记得带伞';
  const ATTACHED = ' \t明天下雨的概率\t是八成 记得带伞\u3000';
  await says(h, MEMORY, { msgIdx: 'IDX-ONE' });
  await says(h, '另一句不相干的话', { msgIdx: 'IDX-TWO' });
  const a = await asks(h, '这个说得对吗', { refIdx: 'REF-ELSE', elemIdx: 'ELEM-ELSE', elemText: ATTACHED });
  assert.deepEqual({ ...quotedOf(h, a), sender: undefined }, { found: true, own: false, newest: false, sender: undefined, body: MEMORY }, 'exactly as a line found by index');
  assert.match(quotedOf(h, a).sender, /^U\d+$/);
  assert.deepEqual(textFacts(h, a), ['member', null, 'text', 'hit', 1, null]);
  assert.deepEqual(facts(h, a, 'kind', 'elem', 'foundIdx', 'foundLen', 'foundPrefix', 'newestLen', 'newestPrefix'), ['t103', 'differs', 'present', 7, null, null, null]);
  const sent = sentFor(h, a);
  assert.ok(sent.includes('明天下雨的概率  是八成\\n记得带伞'), 'the line as memory holds it');
  assert.ok(!sent.includes('\\t') && !sent.includes('\u3000') && !sent.includes('是八成 记得带伞'), 'neither the attached text nor its compared form');

  // No element index at all: the text is still tried.
  const noElem = await asks(h, '再问一次', { refIdx: 'REF-ELSE', elemText: ATTACHED });
  assert.equal(quotedOf(h, noElem).body, MEMORY);
  assert.deepEqual(facts(h, noElem, 'via', 'elem', 'textCmp'), ['text', 'absent', 'hit']);

  // One character more, one character changed, a part of the line: not found. Nothing fuzzy.
  const longer = await asks(h, '那这个呢', { refIdx: 'REF-ELSE', elemIdx: 'ELEM-ELSE', elemText: '明天下雨的概率 是八成 记得带伞。' });
  assert.deepEqual(quotedOf(h, longer), NOT_FOUND);
  assert.deepEqual(textFacts(h, longer), ['none', 'unknown', null, 'miss', null, 1], 'the held line is the beginning of the attached text: counted as near, not found');
  const changed = await asks(h, '那这个呢', { refIdx: 'REF-ELSE', elemIdx: 'ELEM-ELSE', elemText: '明天下雨的概率 是七成 记得带伞' });
  assert.deepEqual(quotedOf(h, changed), NOT_FOUND);
  assert.deepEqual(textFacts(h, changed), ['none', 'unknown', null, 'miss', null, 0]);
  const part = await asks(h, '那这个呢', { refIdx: 'REF-ELSE', elemIdx: 'ELEM-ELSE', elemText: '是八成 记得带伞' });
  assert.deepEqual(quotedOf(h, part), NOT_FOUND);
  assert.deepEqual(textFacts(h, part), ['none', 'unknown', null, 'miss', null, 0]);
  assert.ok(sentFor(h, part).includes('是八成\\n记得带伞'), 'positive control: the held line is in the history, as memory holds it');
  assert.ok(!sentFor(h, longer).includes('记得带伞。') && !sentFor(h, changed).includes('七成') && !sentFor(h, part).includes('是八成 记得带伞'), 'a text that found nothing is not handed on');

  // The indexes come first: with an index that matches, the text is not compared at all.
  const byElem = await asks(h, '按序号', { refIdx: 'REF-ELSE', elemIdx: 'IDX-TWO', elemText: ATTACHED });
  assert.equal(quotedOf(h, byElem).body, '另一句不相干的话');
  assert.deepEqual(facts(h, byElem, 'via', 'textCmp', 'textEq'), ['elem', 'none', null]);
  // Type 0 carries nothing that is compared, whatever its elements hold.
  const typeZero = await through(h, quotedText('类型 0', here(h, { refIdx: 'REF-ELSE', elemText: ATTACHED, extra: { message_type: 0 } })));
  assert.deepEqual(quotedOf(h, typeZero), NOT_FOUND);
  assert.deepEqual(facts(h, typeZero, 'kind', 'textCmp', 'textNear'), ['t0', 'none', null]);
  // The gate holds to type 103 itself, whatever an event object carries: the same event with the type changed by hand.
  const byHand = (msgType) => {
    const evt = normalize(...quotedText('手工改的类型', here(h, { refIdx: 'REF-ELSE', elemText: ATTACHED })), { receivedAt: h.now() });
    assert.equal(evt.quoteElemText, ATTACHED.trim(), 'positive control: the text is on the event');
    return h.sendAndFlush({ ...evt, msgType });
  };
  assert.deepEqual(quotedOf(h, await byHand(0)), NOT_FOUND);
  assert.equal(quotedOf(h, await byHand(103)).body, MEMORY, 'positive control: the same event as type 103 finds the line');
});

test('a member line with no index of its own is found by text, and the line says that it had none', async () => {
  const h = harness();
  await says(h, '这一句话没有带序号', { msgIdx: null });
  const a = await asks(h, '这个说得对吗', { refIdx: 'REF-X', elemIdx: 'ELEM-X', elemText: '这一句话没有带序号' });
  assert.equal(quotedOf(h, a).body, '这一句话没有带序号');
  assert.deepEqual(textFacts(h, a), ['member', null, 'text', 'hit', 1, null]);
  assert.deepEqual(facts(h, a, 'foundIdx', 'foundLen', 'foundPrefix', 'held', 'keyed'), ['absent', null, null, 1, 0]);
  // The reviewer's scenario: quoted a second time, when the first asking message, which has an index, is held too.
  // The counts now speak of two lines, one indexed; what the found line had is still said of that line.
  const b = await asks(h, '再问一次', { refIdx: 'REF-X', elemIdx: 'ELEM-X', elemText: '这一句话没有带序号' });
  assert.deepEqual(facts(h, b, 'via', 'foundIdx', 'held', 'keyed', 'newestLen'), ['text', 'absent', 2, 1, null]);
  // Positive control: an indexed line found the same way says present, with that line's own shape.
  await says(h, '这一句话带着序号', { msgIdx: 'MSGIDX_abcdefgh12' });
  const c = await asks(h, '那这句呢', { refIdx: 'REF-X', elemIdx: 'ELEM-X', elemText: '这一句话带着序号' });
  assert.deepEqual(facts(h, c, 'via', 'foundIdx', 'foundLen', 'foundPrefix'), ['text', 'present', 17, 'MSGIDX_']);
  // A line that came with a picture is held with a placeholder; its own words are what is compared, and the line
  // comes back as it is held.
  const pictured = await through(h, image103('看这张图里写的字', null, here(h, { member: MEMBER2, msgIdx: null })));
  assert.equal(h.row(pictured).cls, 'ordinary');
  const d = await asks(h, '图里写的什么', { refIdx: 'REF-X', elemIdx: 'ELEM-X', elemText: '看这张图里写的字' });
  assert.equal(quotedOf(h, d).body, '看这张图里写的字 [图片]');
  assert.equal(facts(h, d, 'via')[0], 'text');
  const withPlaceholder = await asks(h, '图里写的什么', { refIdx: 'REF-X', elemIdx: 'ELEM-X', elemText: '看这张图里写的字 [图片]' });
  assert.deepEqual(quotedOf(h, withPlaceholder), NOT_FOUND, 'the placeholder is the program\'s word, not the member\'s');
});

test('the attached text never brings back a line that was kept out of memory', async () => {
  const h = harness();
  const groupKey = h.store.key(GROUP_A);
  await says(h, '留在内存里的一句话');

  h.store.setControl(`group_paused:${groupKey}`, '1', 'test');
  const paused = await says(h, '暂停的时候说的话');
  h.store.delControl(`group_paused:${groupKey}`);
  assert.equal(h.policy.check('色情网站分享给大家').hit, true, 'positive control: this text hits a local rule');
  await says(h, '色情网站分享给大家');
  const elsewhere = await says(h, '另一个群里说的话', { group: GROUP_B });
  h.eff.current = { ...quiet(), mode: 'dry-run' };
  const dry = await says(h, '试运行的时候说的话');
  h.eff.current = quiet({ noticeGiven: false });
  const untold = await says(h, '告知之前说的一句话');
  h.eff.current = quiet();
  assert.deepEqual([paused, dry, untold].map((e) => h.row(e).state), ['paused', 'dry_run', 'skipped'], 'positive control: each was kept out for its own reason');
  assert.equal(h.row(untold).reason, 'notice_pending');
  assert.equal(h.row(elsewhere).state, 'skipped', 'positive control: the other group took its line');

  // Each text is 8 characters or more, so it is used as a key and it is the memory that has no such line.
  for (const text of ['暂停的时候说的话', '色情网站分享给大家', '另一个群里说的话', '试运行的时候说的话', '告知之前说的一句话']) {
    const miss = await asks(h, '说的是什么', { refIdx: 'REF-ELSE', elemIdx: 'ELEM-ELSE', elemText: text });
    assert.deepEqual(quotedOf(h, miss), NOT_FOUND, text);
    assert.deepEqual(textFacts(h, miss), ['none', 'unknown', null, 'miss', null, 0], text);
    assert.ok(!sentFor(h, miss).includes(text), text);
    // Positive control beside each: the same question with the text of a kept line is answered by text.
    const hit = await asks(h, '说的是什么', { refIdx: 'REF-ELSE', elemIdx: 'ELEM-ELSE', elemText: '留在内存里的一句话' });
    assert.equal(quotedOf(h, hit).body, '留在内存里的一句话', text);
    assert.equal(facts(h, hit, 'via')[0], 'text', text);
    // Past the hour, so the count of answers per person is never what keeps a line back.
    h.advance(3600000);
  }
  // Positive control: the other group's line is in that group's memory, and the same text finds it there.
  const there = await asks(h, '说的是什么', { group: GROUP_B, refIdx: 'REF-B', elemText: '另一个群里说的话' });
  assert.equal(quotedOf(h, there).body, '另一个群里说的话');
  assert.equal(facts(h, there, 'via')[0], 'text');
});

test('the attached text equal only to the asking message itself, or only to one of her lines, finds nothing', async () => {
  const h = harness();
  h.exit.finishTurn = async () => ({ state: 'completed', reason: 'sent', posted: ['第一点。第二点。'] });
  // Its own words attached to itself, as an @ with a picture is reported to arrive.
  const self = await asks(h, '这个说得到底对不对', { refIdx: 'REF-ELSE', elemText: '这个说得到底对不对' });
  assert.deepEqual(quotedOf(h, self), NOT_FOUND);
  assert.deepEqual(textFacts(h, self), ['none', 'unknown', null, 'miss', null, 0]);
  // Positive control: that message is in memory under those words, and another message finds it by them.
  const other = await asks(h, '上面那句', { member: MEMBER2, refIdx: 'REF-ELSE', elemText: '这个说得到底对不对' });
  assert.equal(quotedOf(h, other).body, '这个说得到底对不对');
  assert.deepEqual(textFacts(h, other), ['member', null, 'text', 'hit', 1, null]);

  // Her answer to the first message is in memory: the ext index and bot_refs find it.
  h.store.addBotRef(h.store.key('BOT-IDX'), h.store.key(GROUP_A), h.store.key(self.messageId));
  const byExt = await asks(h, '第二点什么意思', { refIdx: 'BOT-IDX', elemText: '第一点。第二点。' });
  assert.deepEqual({ ...quotedOf(h, byExt), newest: undefined }, { found: true, own: true, newest: undefined, sender: '可洛', body: '第一点。第二点。' }, 'positive control: her line is held with these words');
  assert.deepEqual(facts(h, byExt, 'state', 'via', 'textCmp', 'foundIdx'), ['own', 'ext', 'none', null]);
  // The same words attached with an index that is not hers: her lines are never compared.
  const byText = await asks(h, '第二点什么意思', { refIdx: 'REF-ELSE', elemText: '第一点。第二点。' });
  assert.deepEqual(quotedOf(h, byText), NOT_FOUND);
  assert.deepEqual(textFacts(h, byText), ['none', 'unknown', null, 'miss', null, 0]);
  // Positive control: once a member has said the same words, it is the member's line that is found.
  await says(h, '第一点。第二点。');
  const member = await asks(h, '第二点什么意思', { refIdx: 'REF-ELSE', elemText: '第一点。第二点。' });
  assert.deepEqual({ ...quotedOf(h, member), sender: undefined }, { found: true, own: false, newest: false, sender: undefined, body: '第一点。第二点。' });
  assert.match(quotedOf(h, member).sender, /^U\d+$/);

  // Hers by the ext value but no longer held: the text is not tried, whatever it equals.
  h.advance(3 * 3600000);
  await says(h, '群友说的另外一句话');
  const gone = await asks(h, '第二点什么意思', { refIdx: 'BOT-IDX', elemText: '群友说的另外一句话' });
  assert.deepEqual(quotedOf(h, gone), { found: false, own: true });
  assert.deepEqual(textFacts(h, gone), ['none', 'own_gone', null, 'none', null, null]);
  const still = await asks(h, '这句呢', { refIdx: 'REF-ELSE', elemText: '群友说的另外一句话' });
  assert.equal(quotedOf(h, still).body, '群友说的另外一句话', 'positive control: that member line was held and is found by text');
});

test('two equal member lines: the newest is returned, and the line says 2', async () => {
  const h = harness();
  // The older one has an index and two spaces, the newer one neither: what comes back shows which it was.
  await says(h, '说的是同样的  一句话', { msgIdx: 'MSGIDX_abcdefgh12' });
  await says(h, '完全不一样的一句话');
  await says(h, '说的是同样的 一句话', { member: OWNER, msgIdx: null });
  const a = await asks(h, '哪一句', { refIdx: 'REF-ELSE', elemIdx: 'ELEM-ELSE', elemText: '说的是同样的\t一句话' });
  assert.equal(quotedOf(h, a).body, '说的是同样的 一句话');
  assert.deepEqual(textFacts(h, a), ['member', null, 'text', 'hit', 2, null]);
  assert.equal(facts(h, a, 'foundIdx')[0], 'absent');
  // Positive control: with one of the two it says 1.
  const b = await asks(h, '哪一句', { refIdx: 'REF-ELSE', elemIdx: 'ELEM-ELSE', elemText: '完全不一样的一句话' });
  assert.deepEqual(textFacts(h, b), ['member', null, 'text', 'hit', 1, null]);
});

test('an attached text over the cap is not compared; at the cap it is', async () => {
  const h = harness();
  const atCap = `开头${'长'.repeat(3998)}`;
  const over = `开头${'长'.repeat(3999)}`;
  await says(h, atCap);
  await says(h, over, { member: OWNER });
  const hit = await asks(h, '这一长段', { refIdx: 'REF-ELSE', elemText: atCap });
  assert.deepEqual(textFacts(h, hit), ['member', null, 'text', 'hit', 1, null], 'positive control: 4000 characters are compared');
  const miss = await asks(h, '这一长段', { refIdx: 'REF-ELSE', elemText: over });
  assert.deepEqual(quotedOf(h, miss), NOT_FOUND);
  assert.deepEqual(textFacts(h, miss), ['none', 'unknown', null, 'none', null, null], 'not tried: no miss and no near count');
  assert.equal(facts(h, miss, 'quoteShape')[0], 'n1,i-,c1,a0,x0', 'the element did have content');
});

test('the attached text is in no log line, no database file, no turn and no exit call', async () => {
  const sub = mkdtempSync(join(dir, 'text-'));
  const logFile = join(sub, 'events.jsonl');
  const log = createLog(logFile);
  const h = harness({ log, dbFile: join(sub, 'clo.db') });
  const written = (e) => readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((l) => l.event === 'quote' && l.eventKey === h.store.key(e.messageId));

  await says(h, '内存里的一句相当长的话MEMPLANT', { msgIdx: 'MSGIDX_RAWIDXPLANT1' });
  await says(h, '比对得上  的一句HITPLANT', { msgIdx: null });
  // A miss, a miss that begins like a held line, a text over the cap, and a hit whose attached form differs in whitespace.
  const miss = await asks(h, '问这句ASKPLANT', { refIdx: 'REFIDX_REFPLANT22', elemIdx: 'ELEMIDX_ELEMPLANT3', elemText: '附带的文字ATTACHPLANT' });
  const near = await asks(h, '问这句ASKPLANT', { refIdx: 'REFIDX_REFPLANT22', elemText: '内存里的一句相当长的话MEMPLANT后面是ATTACHPLANT' });
  const long = await asks(h, '问这句ASKPLANT', { refIdx: 'REFIDX_REFPLANT22', elemText: `ATTACHPLANT${'长'.repeat(4000)}` });
  const hit = await asks(h, '问这句ASKPLANT', { refIdx: 'REFIDX_REFPLANT22', elemText: '比对得上\t的一句HITPLANT' });
  assert.deepEqual([miss, near, long].map((e) => turnOf(h, e).quoted), [NOT_FOUND, NOT_FOUND, NOT_FOUND]);
  assert.equal(turnOf(h, hit).quoted.body, '比对得上  的一句HITPLANT', 'positive control: the memory line was found by text');
  // A text too short to be a key, equal to a held line: not found, and the line says short with the count.
  await says(h, 'SHPLANT', { msgIdx: null });
  const brief = await asks(h, '问这句ASKPLANT', { refIdx: 'REFIDX_REFPLANT22', elemText: 'SHPLANT' });
  assert.deepEqual(turnOf(h, brief).quoted, NOT_FOUND);

  // The lines through the real log, whole: every key the gate gave is written, and none was dropped.
  const KEYS = ['eventKey', 'groupKey', 'state', 'reason', 'via', 'textCmp', 'textEq', 'textNear', 'kind', 'elem', 'elemLen', 'elemPrefix', 'held', 'keyed', 'ownIdx', 'refLen', 'refPrefix',
    'foundIdx', 'foundLen', 'foundPrefix', 'newestLen', 'newestPrefix', 'quoteShape', 'extKeys', 'event', 'pid', 't', 'gen'];
  for (const e of [miss, near, long, hit, brief]) assert.deepEqual(Object.keys(written(e)).sort(), [...KEYS].sort());
  assert.equal(log.droppedKeys(), 0, 'no line of this run lost a key');
  const cmp = (e) => [written(e).state, written(e).via, written(e).textCmp, written(e).textEq, written(e).textNear];
  assert.deepEqual([cmp(miss), cmp(near), cmp(long), cmp(hit), cmp(brief)], [
    ['none', null, 'miss', null, 0], ['none', null, 'miss', null, 1], ['none', null, 'none', null, null], ['member', 'text', 'hit', 1, null], ['none', null, 'short', 1, null],
  ]);
  const { pid, t, gen, ...hitLine } = written(hit);
  assert.deepEqual(hitLine, {
    event: 'quote', eventKey: h.store.key(hit.messageId), groupKey: h.store.key(GROUP_A), state: 'member', reason: null, via: 'text',
    textCmp: 'hit', textEq: 1, textNear: null,
    kind: 't103', elem: 'absent', elemLen: null, elemPrefix: null, held: 5, keyed: 4, ownIdx: 'present', refLen: hit.msgIdx.length, refPrefix: null,
    foundIdx: 'absent', foundLen: null, foundPrefix: null, newestLen: null, newestPrefix: null, quoteShape: 'n1,i-,c1,a0,x0', extKeys: 'msg_idx,auth_token,ref_msg_idx',
  });
  log('quote', { eventKey: 'x', quoteElemText: 'a text given to the log by mistake' });
  assert.equal(log.droppedKeys(), 1, 'positive control: a key that is not on the list is dropped and counted');

  // Nothing of the attached text anywhere it could rest or go, each beside something known to be there.
  const PLANT = /ATTACHPLANT/;
  const logText = readFileSync(logFile, 'utf8');
  assert.ok(logText.includes('"textCmp":"miss"') && logText.includes(h.store.key(miss.messageId)), 'positive control: the log was read');
  assert.doesNotMatch(logText, PLANT);
  assert.doesNotMatch(logText, /MEMPLANT|HITPLANT|ASKPLANT|SHPLANT|a text given/, 'nor any other text');
  assert.ok(logText.includes('"textCmp":"short"'), 'positive control: the short line is in the log that was read');
  const dbFiles = readdirSync(sub).filter((n) => n.startsWith('clo.db'));
  const dbBytes = dbFiles.map((n) => readFileSync(join(sub, n), 'latin1')).join('\n');
  assert.ok(dbFiles.includes('clo.db') && dbBytes.includes(h.store.key(miss.messageId)), 'positive control: the database was read, and a stored value is found by this read');
  assert.doesNotMatch(dbBytes, PLANT);
  const turns = JSON.stringify(h.dispatched) + h.dispatched.map((turn) => renderUserMessage(turn)).join('\n');
  assert.ok(turns.includes('ASKPLANT') && turns.includes('比对得上  的一句HITPLANT'), 'positive control: the asking words and the memory line are in the turns');
  assert.doesNotMatch(turns, PLANT);
  assert.ok(!turns.includes('比对得上\\t') && !turns.includes('比对得上 的一句'), 'the hit went on as memory holds it, not as it was attached or compared');
  const exitCalls = JSON.stringify([h.exit.begun, h.exit.finished, h.exit.fixed, h.exit.acks, h.exit.notices]);
  assert.ok(h.exit.begun.length >= 4 && exitCalls.includes('ASKPLANT'), 'positive control: the exit was called with these turns');
  assert.doesNotMatch(exitCalls, PLANT);
  // Nor in what the harness's own log would have been given: the event object keeps it, and only there.
  assert.equal(miss.quoteElemText, '附带的文字ATTACHPLANT', 'positive control: the text was on the event the gate got');
});

// ---- the least a text needs to be a key (context.js TEXT_KEY_MIN_CHARS, 8 characters) ----
// From the review of step (d): short common lines repeat in a group, so equal words do not show which line was quoted.

// A line said while the group is paused is kept out of memory. o: what says() takes.
async function saysPaused(h, text, o) {
  const groupKey = h.store.key(GROUP_A);
  h.store.setControl(`group_paused:${groupKey}`, '1', 'test');
  const e = await says(h, text, o);
  h.store.delControl(`group_paused:${groupKey}`);
  assert.equal(h.row(e).state, 'paused', 'positive control: the pause kept this line out');
  return e;
}

test('a quote of a line that is not held, when another member holds the same words: short words find nothing', async () => {
  const h = harness();
  await says(h, '好的', { msgIdx: 'IDX-HELD' });
  await saysPaused(h, '好的', { member: OWNER, msgIdx: 'IDX-PAUSED' });
  // Quoted by the paused line's own index, in the ext value and on the element, and by its text.
  const a = await asks(h, '她这句是什么意思', { refIdx: 'IDX-PAUSED', elemIdx: 'IDX-PAUSED', elemText: '好的' });
  assert.deepEqual(quotedOf(h, a), NOT_FOUND, 'the other member\'s line is not handed on as the quoted one');
  assert.deepEqual(textFacts(h, a), ['none', 'unknown', null, 'short', 1, null], 'not used, and the one equal line is still counted');
  assert.deepEqual(facts(h, a, 'elem', 'held', 'keyed', 'foundIdx'), ['same', 1, 1, null]);
  // Positive control: the held line is there, and its index finds it.
  const byIdx = await asks(h, '那这句呢', { refIdx: 'IDX-HELD', elemText: '好的' });
  assert.equal(quotedOf(h, byIdx).body, '好的');
  assert.deepEqual(facts(h, byIdx, 'via', 'textCmp', 'textEq'), ['ext', 'none', null], 'an index hit does not depend on the length of the text');
  // A short text with no equal line says 0.
  const none = await asks(h, '那这句呢', { refIdx: 'REF-ELSE', elemText: '没人说过' });
  assert.deepEqual(textFacts(h, none), ['none', 'unknown', null, 'short', 0, null]);
});

// The limit that stays (docs/group-chat-design.md, "Quoted line"): with 8 characters or more the same scenario is
// answered with the held line of the same words, under that line's speaker. textEq 1 does not show that the held line
// is the quoted one. What is pinned here is what the program does, not what would be right.
test('the same with words of 8 characters or more: the held line of the same words is handed on, under its own speaker', async () => {
  const h = harness();
  // The two differ in whitespace only, so the test can tell which of them went on.
  const HELD = '明天下午  三点开会';
  const PAUSED = '明天下午 三点开会';
  await says(h, HELD, { msgIdx: 'IDX-HELD' });
  await saysPaused(h, PAUSED, { member: OWNER, msgIdx: 'IDX-PAUSED' });
  // The speaker of the paused line says something that is held, so that both speakers have a label.
  await says(h, '第三个人说的另一句话', { member: OWNER, msgIdx: 'IDX-THIRD' });
  const a = await asks(h, '她这句是什么意思', { refIdx: 'IDX-PAUSED', elemIdx: 'IDX-PAUSED', elemText: PAUSED });
  assert.deepEqual({ ...quotedOf(h, a), sender: undefined }, { found: true, own: false, newest: false, sender: undefined, body: HELD });
  assert.deepEqual(textFacts(h, a), ['member', null, 'text', 'hit', 1, null], 'the line reads as any hit by text');
  assert.deepEqual(facts(h, a, 'elem', 'foundIdx'), ['same', 'present']);
  // Whose line it is said to be: the held line's speaker, not the one who said the line that was quoted.
  const heldSpeaker = quotedOf(h, await asks(h, '按序号问一次', { refIdx: 'IDX-HELD' })).sender;
  const pausedSpeaker = quotedOf(h, await asks(h, '按序号问一次', { refIdx: 'IDX-THIRD' })).sender;
  assert.match(heldSpeaker, /^U\d+$/);
  assert.notEqual(heldSpeaker, pausedSpeaker, 'positive control: two speakers with two labels');
  assert.equal(quotedOf(h, a).sender, heldSpeaker);
  // The line that was kept out is still not sent: the model gets the held line as memory holds it.
  const sent = sentFor(h, a);
  assert.ok(sent.includes(HELD), 'positive control: the held line is in what is sent');
  assert.ok(!sent.includes(PAUSED), 'the paused line, as it was said and attached, is not');
  // Positive control: with no held line of those words, the same quote finds nothing.
  await saysPaused(h, '后天上午九点半开会', { member: OWNER, msgIdx: 'IDX-PAUSED-2' });
  const b = await asks(h, '她这句是什么意思', { refIdx: 'IDX-PAUSED-2', elemIdx: 'IDX-PAUSED-2', elemText: '后天上午九点半开会' });
  assert.deepEqual(quotedOf(h, b), NOT_FOUND);
  assert.deepEqual(textFacts(h, b), ['none', 'unknown', null, 'miss', null, 0]);
});

test('7 characters are too short and 8 are a key, counted in code points after the normalization', async () => {
  const h = harness();
  const SEVEN = '一二三四五六七';
  const EIGHT = '一二三四五六七八';
  const FACES_7 = '😀'.repeat(7);
  const FACES_8 = '😀'.repeat(8);
  assert.deepEqual([[...SEVEN].length, [...EIGHT].length, FACES_7.length, [...FACES_7].length, [...FACES_8].length], [7, 8, 14, 7, 8], 'positive control: the lengths');
  for (const text of [SEVEN, EIGHT, FACES_7, FACES_8, '甲乙丙 丁戊己', '甲乙丙丁 戊己庚']) await says(h, text, { msgIdx: null });
  const ask = (elemText) => asks(h, '这句是什么意思', { refIdx: 'REF-ELSE', elemText });

  const seven = await ask(SEVEN);
  assert.deepEqual(quotedOf(h, seven), NOT_FOUND);
  assert.deepEqual(textFacts(h, seven), ['none', 'unknown', null, 'short', 1, null]);
  const eight = await ask(EIGHT);
  assert.equal(quotedOf(h, eight).body, EIGHT);
  assert.deepEqual(textFacts(h, eight), ['member', null, 'text', 'hit', 1, null]);
  // Seven astral characters are 14 UTF-16 units and still seven.
  const faces7 = await ask(FACES_7);
  assert.deepEqual(quotedOf(h, faces7), NOT_FOUND);
  assert.deepEqual(textFacts(h, faces7), ['none', 'unknown', null, 'short', 1, null]);
  const faces8 = await ask(FACES_8);
  assert.equal(quotedOf(h, faces8).body, FACES_8);
  assert.deepEqual(textFacts(h, faces8), ['member', null, 'text', 'hit', 1, null]);
  // Counted as compared: 11 characters as attached, 7 once the whitespace run is one space.
  const spaced7 = await ask('甲乙丙 \t\u3000  丁戊己');
  assert.deepEqual(quotedOf(h, spaced7), NOT_FOUND);
  assert.deepEqual(textFacts(h, spaced7), ['none', 'unknown', null, 'short', 1, null]);
  const spaced8 = await ask('甲乙丙丁\t戊己庚');
  assert.equal(quotedOf(h, spaced8).body, '甲乙丙丁 戊己庚');
  assert.deepEqual(textFacts(h, spaced8), ['member', null, 'text', 'hit', 1, null]);
});

// The procedure docs/group-chat-design.md gives for the next field test ("Quoted line"), offline: the owner's /new
// empties the memory, member A says one line, member B quotes it with an @, and the first quote line is read.
test('the field procedure: after /new, one member line and one quote, held is 1 and the line reads one way only', async () => {
  const h = harness();
  await says(h, '之前群里说过的话', { msgIdx: 'MSGIDX_abcdefgh12' });
  const before = await asks(h, '之前的一次提问', { refIdx: 'REF-OLD', elemIdx: 'ELEM-OLD' });
  assert.deepEqual(facts(h, before, 'held', 'keyed'), [1, 1], 'positive control: lines are counted before the /new');
  const cmd = await through(h, fullAt('/new', here(h, { member: OWNER })));
  assert.equal(h.state(cmd), 'completed:cmd_owner', 'positive control: the owner\'s /new was taken as a command');
  assert.equal(h.exit.acks.length, 1, 'and acknowledged');

  // Cause A: member events carry no msg_idx. Found by text, and the found line is said to have no index.
  await says(h, '成员甲说的一句完整的话', { msgIdx: null });
  const b = await asks(h, '这句话对吗', { refIdx: 'REF-X', elemIdx: 'ELEM-X', elemText: '成员甲说的一句完整的话' });
  assert.equal(quotedOf(h, b).body, '成员甲说的一句完整的话');
  assert.deepEqual(facts(h, b, 'state', 'via', 'held', 'keyed', 'foundIdx', 'textCmp', 'textEq', 'newestLen'), ['member', 'text', 1, 0, 'absent', 'hit', 1, null]);

  // Cause B: it carries one that neither index equals, and QQ shortens the attached text: not found, near 1, keyed 1.
  await through(h, fullAt('/new', here(h, { member: OWNER })));
  await says(h, '成员甲说的另一句完整的话', { msgIdx: 'MSGIDX_ijklmnop34' });
  const c = await asks(h, '这句话对吗', { refIdx: 'REF-X', elemIdx: 'ELEM-X', elemText: '成员甲说的另一句完整' });
  assert.deepEqual(quotedOf(h, c), NOT_FOUND);
  assert.deepEqual(facts(h, c, 'state', 'via', 'held', 'keyed', 'foundIdx', 'textCmp', 'textNear', 'newestLen', 'newestPrefix'), ['none', null, 1, 1, null, 'miss', 1, 17, 'MSGIDX_']);
});
