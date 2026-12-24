// Normalize on the captured shapes, plus classify on its output: the facts in DECISIONS.md, end to end.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalize } from '../../src/clo-plugin/lib/channels/qq/normalize.js';
import { classify } from '../../src/clo-plugin/lib/core/gate.js';
import { ambiguousBot, atAll, atBotAndAll, atImage, atOther, dm, fullAt, groupAtOff, image103, imageOnly, plain, quoted, quotedText } from '../fixtures/qq-events.mjs';
import { BOT_MEMBER, GROUP_A, MEMBER, MEMBER2 } from '../harness/shared.mjs';

const run = ([type, raw]) => normalize(type, structuredClone(raw), { receivedAt: 1000 });
const NAMES = ['可洛', '可洛小姐', 'Clo'];
const classOf = (evt, refs = new Set()) => classify(evt, { hasBotRef: (idx) => refs.has(idx), names: NAMES }).cls;

test('GROUP_AT_MESSAGE_CREATE, leading space and no mentions: a real @', () => {
  const e = run(groupAtOff('今天怎么样'));
  assert.equal(e.isRealAt, true);
  assert.equal(e.text, '今天怎么样');
  assert.equal(classOf(e), 'at');
  assert.equal(e.kind, 'group');
  assert.equal(e.conversationId, GROUP_A);
  assert.equal(e.senderId, MEMBER);
});

test('full mode, scope single and is_you: a real @, with the tag gone and the ID nowhere in the text', () => {
  const e = run(fullAt('今天怎么样'));
  assert.equal(e.isRealAt, true);
  assert.equal(e.text, '今天怎么样');
  assert.ok(!JSON.stringify(e).includes(`<@`));
  assert.ok(!e.text.includes(BOT_MEMBER));
  assert.equal(classOf(e), 'at');
});

test('@all: is_you true and no bot field, and it is not a real @', () => {
  const e = run(atAll('都看看'));
  assert.equal(e.isRealAt, false);
  assert.equal(e.mentionsAll, true);
  assert.equal(e.text, '@所有人 都看看');
  assert.equal(classOf(e), 'ordinary');
});

test('@ of the bot plus <@all> is a real @', () => {
  const e = run(atBotAndAll('都看看'));
  assert.equal(e.isRealAt, true);
  assert.equal(e.mentionsAll, true);
  assert.equal(e.text, '@所有人 都看看');
  assert.equal(classOf(e), 'at');
});

test('another member: not a real @, and the tag becomes a neutral word', () => {
  const e = run(atOther('你看这个'));
  assert.equal(e.isRealAt, false);
  assert.equal(e.mentionsOther, true);
  assert.equal(e.text, '@群友 你看这个');
  assert.ok(!e.text.includes(MEMBER2));
  assert.equal(classOf(e), 'ordinary');
});

test('mentions[].bot alone is never a fallback: it is logged as ambiguous and stays ordinary', () => {
  const e = run(ambiguousBot('这是谁'));
  assert.equal(e.isRealAt, false);
  assert.equal(e.ambiguousMention, true);
  assert.equal(classOf(e), 'ordinary');
  assert.ok(!e.text.includes(BOT_MEMBER));
});

test('a hand-typed @ or a name word is not a real @', () => {
  const e = run(plain('@可洛 在吗'));
  assert.equal(e.isRealAt, false);
  assert.equal(classOf(e), 'name');
  assert.equal(classOf(run(plain('Clo 在吗'))), 'name');
  assert.equal(classOf(run(plain('include this'))), 'ordinary', 'word boundary');
});

test('type 103, @ plus image: real @, placeholder; the element\'s text is never in the text, and the parallel node is never read', () => {
  const e = run(atImage('看这个'));
  assert.equal(e.isRealAt, true);
  assert.equal(e.msgType, 103);
  assert.deepEqual(e.placeholders, ['[图片]']);
  assert.equal(e.text, '看这个 [图片]');
  assert.equal(e.hasUserText, true);
  assert.ok(!e.text.includes('QUOTED-ELEMENT-TEXT') && !e.body.includes('QUOTED-ELEMENT-TEXT'));
  assert.ok(!e.text.includes('PARALLEL-NODE-TEXT'));
  // The first element's text is on the event for the quoted-line lookup (quoteElemText); a parallel node's is nowhere.
  assert.ok(JSON.stringify(e).includes('QUOTED-ELEMENT-TEXT'), 'positive control: a text held on the event shows in this read');
  assert.ok(!JSON.stringify(e).includes('PARALLEL-NODE-TEXT'));
  assert.ok(!e.text.includes('multimedia'));
  assert.equal(classOf(e), 'at');
});

// What is known: in the one captured sample, an @ with a picture in one message, the element index was not a quoted
// message. Whether it is one on a real quote of a text line is not known. So it never decides reply-to-bot, and it is
// passed on beside refMsgIdx, as an index only, for the quoted-line lookup to try second.
test('type 103 is not reply-to-bot unless ref_msg_idx matches; the element index is passed on apart, and never as refMsgIdx', () => {
  const e = run(image103('这个呢', null));
  assert.equal(e.refMsgIdx, null, 'the SDK would have reported the element index here');
  assert.equal(e.quoteElemIdx, 'ELEMENT-INDEX');
  assert.equal(classOf(e, new Set(['ELEMENT-INDEX'])), 'ordinary');
  const quoting = run(image103('这个呢', 'REAL-REF'));
  assert.equal(quoting.refMsgIdx, 'REAL-REF');
  assert.equal(classOf(quoting), 'ordinary', 'no match');
  assert.equal(classOf(quoting, new Set(['REAL-REF'])), 'reply_bot');
});

test('type 0 with a ref: matched verbatim, and msg_idx is parsed too', () => {
  const e = run(quoted('你刚才说的', 'REF=WITH=EQUALS', { msgIdx: 'OWN=INDEX' }));
  assert.equal(e.refMsgIdx, 'REF=WITH=EQUALS');
  assert.equal(e.msgIdx, 'OWN=INDEX');
  assert.equal(classOf(e, new Set(['REF=WITH=EQUALS'])), 'reply_bot');
  assert.equal(run(plain('没有序号', { msgIdx: null })).msgIdx, null);
  const [a, b] = [run(plain('一')), run(plain('二'))];
  assert.ok(a.msgIdx && b.msgIdx && a.msgIdx !== b.msgIdx, 'the fixture gives each event its own index');
});

test('quoteElemIdx and quoteShape: type 103 with an element list only, the first element that has an index, flags and no text', () => {
  const q = run(quotedText('这句对吗', { refIdx: 'REF-ONE', elemIdx: 'ELEM-ONE' }));
  assert.deepEqual([q.msgType, q.refMsgIdx, q.quoteElemIdx, q.quoteShape], [103, 'REF-ONE', 'ELEM-ONE', 'n1,i0,c1,a0,x0']);
  assert.equal(q.text, '这句对吗');
  assert.ok(JSON.stringify(run(atImage('看这个'))).includes('ELEMENT-INDEX'), 'positive control: an element index is on the event');
  // The element text is on the event in one field, for the quoted-line lookup, and in no other.
  assert.equal(q.quoteElemText, 'QUOTED-ELEMENT-TEXT');
  assert.ok(!JSON.stringify({ ...q, quoteElemText: undefined }).includes('QUOTED-ELEMENT-TEXT'), 'the element text is in no other field');
  assert.equal(run(atImage('看这个')).quoteShape, 'n1,i0,c1,a1,x0');

  const shaped = (over) => {
    const [type, raw] = quotedText('x', { refIdx: 'R' });
    return normalize(type, { ...raw, ...over }, { receivedAt: 1000 });
  };
  const second = shaped({ msg_elements: [{ content: '', attachments: 'no' }, { msg_idx: '' }, { msg_idx: 'SECOND' }, { msg_idx: 'THIRD' }] });
  assert.deepEqual([second.quoteElemIdx, second.quoteShape], ['SECOND', 'n4,i2,c0,a0,x0'], 'an empty index is no index');
  const nested = shaped({ msg_elements: [{ content: 7, msg_idx: 12345, msg_elements: [] }] });
  assert.deepEqual([nested.quoteElemIdx, nested.quoteShape], [null, 'n1,i-,c0,a0,x1'], 'an index that is not a string is none');
  assert.deepEqual([shaped({ msg_elements: [] }).quoteElemIdx, shaped({ msg_elements: [] }).quoteShape], [null, 'n0,i-,c0,a0,x0']);
  const many = shaped({ msg_elements: [...Array(11).fill(null), { msg_idx: 'LATE' }] });
  assert.deepEqual([many.quoteElemIdx, many.quoteShape], ['LATE', 'n9,i9,c0,a0,x0'], 'counts stop at 9');

  // Not type 103, or no element list: nothing is read.
  for (const over of [{ message_type: 0 }, { message_type: undefined }, { msg_elements: undefined }, { msg_elements: { 0: { msg_idx: 'X' } } }]) {
    const e = shaped(over);
    assert.deepEqual([e.quoteElemIdx, e.quoteShape, e.quoteElemText], [null, null, null], JSON.stringify(over));
  }
  const direct = run(dm('私聊'));
  assert.equal('quoteElemIdx' in direct, false);
  assert.equal('quoteElemText' in direct, false);
  assert.equal('extKeys' in direct, false);
});

// Owner's decisions of 2026-12-24: the text of element 0 leaves normalize in one field, which the gate uses as a key
// into the group's memory ("允许只做比对") and, when the memory has no such line, reads as the quoted line
// ("允许读附带原文"). Nothing else uses it.
test('quoteElemText: the text of element 0 on type 103, tags stripped as the body\'s are, trimmed; null when empty or over the cap', () => {
  const textOf = (elements, over = {}) => {
    const [type, raw] = quotedText('x', { refIdx: 'R' });
    return normalize(type, { ...raw, msg_elements: elements, ...over }, { receivedAt: 1000 }).quoteElemText;
  };
  assert.equal(textOf([{ content: '  明天  下雨\n吗  ' }]), '明天  下雨\n吗', 'trimmed at the ends, the inside as it came');
  // The same stripping as the body: the tag of the bot goes, another member's becomes the neutral word, no ID stays.
  assert.equal(textOf([{ content: `<@${BOT_MEMBER}> 你看 <@OTHER-MEMBER-ID> 说的` }]), '你看 @群友 说的');
  assert.equal(run(quotedText(`你看 <@OTHER-MEMBER-ID> 说的`, { refIdx: 'R' })).body, '你看 @群友 说的', 'positive control: the body of a message with the same tags reads the same');
  assert.equal(textOf([{ content: '<@all> 开会' }]), '@所有人 开会');
  // Element 0 only, and only a string.
  assert.equal(textOf([{ content: '第一段' }, { content: '第二段' }]), '第一段');
  assert.equal(textOf([{ msg_idx: 'X' }, { content: '第二段' }]), null, 'the second element is never used');
  // The text is element 0's also when a later element is the one that carries the index.
  const [splitType, splitRaw] = quotedText('x', { refIdx: 'R' });
  const split = normalize(splitType, { ...splitRaw, msg_elements: [{ content: 'FIRST' }, { content: 'SECOND', msg_idx: 'E2' }] }, { receivedAt: 1000 });
  assert.deepEqual([split.quoteElemText, split.quoteElemIdx, split.quoteShape], ['FIRST', 'E2', 'n2,i1,c1,a0,x0']);
  for (const content of [undefined, null, 7, ['数组'], { text: '对象' }, '', '   \n ', `<@${BOT_MEMBER}>`]) assert.equal(textOf([{ content }]), null, JSON.stringify(content));
  assert.equal(textOf([]), null);
  assert.equal(textOf([null]), null);
  // The cap: 4000 characters after stripping and trimming.
  assert.equal(textOf([{ content: `  ${'长'.repeat(4000)}  ` }])?.length, 4000, 'positive control: at the cap it is kept');
  assert.equal(textOf([{ content: '长'.repeat(4001) }]), null);
  // Not type 103, or no element list: nothing is read.
  assert.equal(textOf([{ content: '第一段' }], { message_type: 0 }), null);
  assert.equal(textOf({ 0: { content: '第一段' } }), null);
  // Nothing else of the event changes with it: the body, the text and the placeholders are what they were.
  const [type, raw] = quotedText('问一句', { refIdx: 'R' });
  const withText = normalize(type, raw, { receivedAt: 1000 });
  const without = normalize(type, { ...raw, msg_elements: [{ ...raw.msg_elements[0], content: undefined }] }, { receivedAt: 1000 });
  assert.deepEqual({ ...withText, quoteElemText: null, quoteShape: null }, { ...without, quoteShape: null });
  assert.equal(withText.text, '问一句');
});

test('extKeys: the names of message_scene.ext entries, never a value, short enough for one log value', () => {
  assert.equal(run(quoted('你刚才说的', 'REF-VALUE-CANARY', { msgIdx: 'OWN-VALUE-CANARY' })).extKeys, 'msg_idx,auth_token,ref_msg_idx');
  assert.equal(run(plain('没有序号', { msgIdx: null })).extKeys, 'auth_token');
  const withExt = (ext) => {
    const [type, raw] = plain('x');
    return normalize(type, { ...raw, message_scene: ext === undefined ? undefined : { ext } }, { receivedAt: 1000 }).extKeys;
  };
  // Only what looks like a field name, in order, a repeated name as often as it came.
  assert.equal(withExt(['msg_idx=', 'msg_idx=A', 'NoName=VALUE-CANARY', 'VALUE-CANARY', '=VALUE-CANARY', 'has space=1', 'a1=2', `${'n'.repeat(25)}=1`, 7, null, 'ok_name=VALUE=CANARY']), 'msg_idx,msg_idx,ok_name');
  assert.equal(withExt(['a=1', 'b=2', 'c=3', 'd=4', 'e=5', 'f=6', 'g=7']), 'a,b,c,d,e,f', 'six at most');
  const long = withExt(Array.from({ length: 6 }, (_, i) => `${String.fromCharCode(97 + i).repeat(24)}=1`));
  assert.ok(long.length <= 96 && long.split(',').length === 3, long);
  for (const none of [undefined, [], 'msg_idx=A', { 0: 'msg_idx=A' }]) assert.equal(withExt(none), '', JSON.stringify(none));
});

test('an image with no text is placeholder-only', () => {
  const e = run(imageOnly());
  assert.equal(e.text, '[图片]');
  assert.equal(e.hasUserText, false);
  assert.deepEqual(e.placeholders, ['[图片]']);
});

test('a lone mention word is not user text', () => {
  const e = run(atOther(''));
  assert.equal(e.text, '@群友');
  assert.equal(e.hasUserText, false);
});

test('attachment types map to placeholders; unknown types do not leak names', () => {
  const [type, raw] = plain('x');
  raw.attachments = [
    { content_type: 'audio/silk', filename: 'SECRET-NAME-A' },
    { content_type: 'video/mp4', filename: 'SECRET-NAME-B' },
    { content_type: 'application/pdf', filename: 'SECRET-NAME-C' },
    { content_type: 'image/png' },
    { content_type: 'image/png' },
    {},
  ];
  const e = normalize(type, raw, {});
  assert.deepEqual(e.placeholders, ['[语音]', '[视频]', '[文件]', '[图片]', '[非文字消息]']);
  assert.ok(!e.text.includes('SECRET-NAME'));
});

// The boundary moved on purpose: a group whose switch is on gets author.username, unchecked, for the gate to sanitize.
test('with the switch off, or no answer, no display name passes the boundary', () => {
  for (const event of [fullAt('x'), atAll('x'), atOther('x'), groupAtOff('x')]) {
    for (const opts of [{}, { keepDisplayName: () => false }, { keepDisplayName: () => undefined }, { keepDisplayName: () => 'yes' }]) {
      const dump = JSON.stringify(normalize(event[0], structuredClone(event[1]), { receivedAt: 1000, ...opts }));
      assert.ok(!dump.includes('DISPLAY-NAME'), dump);
      assert.ok(!dump.includes('displayNameRaw'), dump);
    }
  }
  // Positive control: the raw payload did hold one.
  assert.ok(JSON.stringify(fullAt('x')[1]).includes('DISPLAY-NAME'));
});

test('with the switch on, only author.username of a group event passes, and never a mention\'s username', () => {
  const asked = [];
  const keepDisplayName = (id) => {
    asked.push(id);
    return true;
  };
  for (const event of [fullAt('x'), atAll('x'), atOther('x'), groupAtOff('x'), ambiguousBot('x')]) {
    const e = normalize(event[0], structuredClone(event[1]), { receivedAt: 1000, keepDisplayName });
    assert.equal(e.displayNameRaw, 'SENDER-DISPLAY-NAME');
    const dump = JSON.stringify(e);
    for (const other of ['BOT-DISPLAY-NAME', 'OTHER-DISPLAY-NAME', 'ALL-DISPLAY-NAME']) assert.ok(!dump.includes(other), dump);
  }
  assert.ok(asked.every((id) => id === GROUP_A), 'the switch is asked about this event\'s own group');
  const mentionOnly = fullAt('x', { username: null });
  assert.equal(normalize(mentionOnly[0], mentionOnly[1], { keepDisplayName }).displayNameRaw, undefined, 'a mention is no fallback when the author has none');
  const notText = fullAt('x', { username: 12345 });
  assert.equal(normalize(notText[0], notText[1], { keepDisplayName }).displayNameRaw, undefined);
  const direct = dm('你好');
  direct[1].author.username = 'DM-DISPLAY-NAME';
  assert.ok(!JSON.stringify(normalize(direct[0], direct[1], { keepDisplayName })).includes('DM-DISPLAY-NAME'), 'a direct message never carries one');
});

test('C2C is direct and has its own IDs; none of what the message said or carried leaves normalize', () => {
  const e = run(dm('你好'));
  assert.equal(e.kind, 'direct');
  assert.equal(e.conversationId, MEMBER);
  assert.equal(e.senderId, MEMBER);
  assert.equal(e.isRealAt, false);
  assert.equal(typeof e.messageId, 'string');
  assert.ok(Number.isFinite(e.timestampMs), 'who, which message and when are kept: the gate needs them for the one fixed line');
  // A private message gets one fixed line (owner's decision of 2026-12-24), so its words, pictures, quote and indexes
  // stay behind here.
  const [type, raw] = dm('CANARY-WORDS /clo pause');
  Object.assign(raw, {
    message_type: 103,
    attachments: [{ content_type: 'image/png', url: 'https://multimedia.example/CANARY-URL', filename: 'CANARY-FILE.png' }],
    message_scene: { ext: ['ref_msg_idx=CANARY-REF', 'msg_idx=CANARY-IDX'] },
    msg_elements: [{ content: 'CANARY-ELEMENT', msg_idx: 'CANARY-ELEM-IDX' }],
  });
  raw.author.username = 'CANARY-NAME';
  const bare = normalize(type, raw, { keepDisplayName: () => true, keepImages: () => true });
  assert.deepEqual([bare.text, bare.body, bare.hasUserText, bare.placeholders, bare.refMsgIdx, bare.msgIdx, bare.msgType], ['', '', false, [], null, null, null]);
  assert.equal(JSON.stringify(bare).includes('CANARY'), false);
  assert.ok(JSON.stringify(bare).includes(MEMBER) && JSON.stringify(raw).includes('CANARY-WORDS'), 'positive control: the sender is kept, and the input did carry the words');
  const group = normalize(...fullAt('CANARY-WORDS'), {});
  assert.ok(group.text.includes('CANARY-WORDS'), 'positive control: a group message keeps its words');
});

test('unknown event types return null; the input is not mutated; bad timestamps are null', () => {
  assert.equal(normalize('GROUP_ADD_ROBOT', {}, {}), null);
  assert.equal(normalize('GROUP_MESSAGE_CREATE', null, {}), null);
  const [type, raw] = fullAt('x');
  const before_ = JSON.stringify(raw);
  normalize(type, raw, {});
  assert.equal(JSON.stringify(raw), before_);
  assert.equal(normalize(type, { ...raw, timestamp: 'nonsense' }, {}).timestampMs, null);
  assert.equal(normalize(type, { ...raw, timestamp: undefined }, {}).timestampMs, null);
  assert.equal(normalize(type, { ...raw, timestamp: '2026-11-02T20:00:00+08:00' }, {}).timestampMs, Date.parse('2026-11-02T12:00:00Z'));
});

test('author.bot is carried for the gate; missing IDs stay null, exact case is kept', () => {
  assert.equal(run(fullAt('x', { bot: true })).senderIsBot, true);
  const [type, raw] = fullAt('x', { group: 'MixedCaseGroupId' });
  assert.equal(normalize(type, raw, {}).conversationId, 'MixedCaseGroupId');
  delete raw.author.member_openid;
  assert.equal(normalize(type, raw, {}).senderId, null);
});

test('pictures: no address unless the group reads them; own ones, then the first element of a type 103 only', () => {
  const on = ([type, raw]) => normalize(type, structuredClone(raw), { receivedAt: 1000, keepImages: (id) => id === GROUP_A });
  const URL_RE = /multimedia\.example/;
  for (const e of [atImage('看看'), imageOnly(), image103('看看', 'R')]) {
    assert.doesNotMatch(JSON.stringify(run(e)), URL_RE, 'off: nothing of it leaves');
    assert.equal('images' in run(e), false);
  }
  assert.deepEqual(on(imageOnly()).images.map((i) => i.from), ['own']);
  assert.deepEqual(on(atImage('看看')).images.map((i) => i.from), ['quoted']);
  assert.equal('images' in on(plain('没有图')), false);
  const mix = image103('看看', 'R');
  const [pic] = mix[1].msg_elements[0].attachments;
  mix[1].attachments = [{ ...pic, url: 'https://multimedia.example/OWN' }, { ...pic, content_type: 'video/mp4', url: 'https://multimedia.example/VIDEO' }];
  mix[1].msg_elements.push({ message_type: 0, attachments: [{ ...pic, url: 'https://multimedia.example/SECOND' }] });
  assert.deepEqual(on(mix).images, [{ from: 'own', url: 'https://multimedia.example/OWN' }, { from: 'quoted', url: pic.url }], 'a video never; no second element');
  mix[1].message_type = 0;
  assert.deepEqual(on(mix).images.map((i) => i.from), ['own'], 'elements of another type are not a quote');
});

test('body is the person\'s own words: a quoted picture does not change a command', () => {
  const e = run(image103('/stop', 'R'));
  assert.equal(e.body, '/stop');
  assert.equal(e.text, '/stop [图片]');
  assert.equal(run(imageOnly()).body, '');
});
