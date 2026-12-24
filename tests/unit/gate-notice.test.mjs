// /clo notice, groups not yet told in live, and the one-line notice of a member's first @ (decisions of 2026-12-11 and
// 2026-12-14). The gate with a fake exit; the real exit is in tests/seam/notice-exit.test.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { commandRoute, noticePendingAck, parseCommand } from '../../src/clo-plugin/lib/core/commands.js';
import { NOTICE_REMIND_MS } from '../../src/clo-plugin/lib/core/gate.js';
import { fillNotice, loadNoticeLines, NOTICE_CHATS, NOTICE_MAX_PARTS, NOTICE_SEARCHES, noticeCovers, noticeSearchesOf, noticeVariantOf } from '../../src/clo-plugin/lib/core/notice.js';
import { anthropicEffective, GROUP_A, GROUP_B, loadRealPolicy, makeEffective, makeHarness, MEMBER, MEMBER2, OWNER, perplexityEffective, ROOT, searchEffective, tempDir } from '../fixtures/inbound.mjs';

const NOTICE_FILE = join(ROOT, 'persona', 'group-notice-lines.zh.json');
// The notice names the models in use, so the effective files here run on table ids (the shared fixture's fake ids
// have no name to show).
const MODELS = { primary: { id: 'anthropic/claude-opus-5.5' }, decision: { id: 'anthropic/claude-haiku-5.5' } };
const OH = { primary: 'claude-opus-5-5', decision: 'claude-haiku-5-5' };
const untold = (over = {}) => makeEffective({ models: MODELS, qq: { groups: { [GROUP_A]: { noticeGiven: false, ...over } } } });
const lined = (over = {}) => makeEffective({ models: MODELS, qq: { groups: { [GROUP_A]: { memberLine: true, ...over } } } });
const cmd = (h, text, senderId = OWNER) => h.event({ text, senderId, isRealAt: true });

test('commandRoute: /clo notice alone is the notice command; anything more is ordinary text', () => {
  assert.equal(commandRoute(parseCommand('/clo notice')), 'notice');
  assert.equal(commandRoute(parseCommand('／CLO  NOTICE')), 'notice');
  for (const t of ['/clo notice now', '/clo notice all', '/notice']) assert.equal(commandRoute(parseCommand(t)), 'unknown', t);
});

test('noticeCovers: the same chat provider and models, and the same search provider unless search is off now', () => {
  const r = (chat, search, models = OH) => ({ chat, search, models, at: 1 });
  const c = (chat, search, models = OH) => ({ chat, search, models });
  assert.equal(noticeCovers(r('openrouter', 'none'), c('openrouter', 'none')), true, 'positive control');
  assert.equal(noticeCovers(r('openrouter', 'openrouter-sonar'), c('openrouter', 'openrouter-sonar')), true);
  assert.equal(noticeCovers(r('openrouter', 'openrouter-sonar'), c('openrouter', 'none')), true, 'search turned off asks for no new notice');
  assert.equal(noticeCovers(r('openrouter', 'none'), c('anthropic', 'none')), false, 'another chat provider');
  assert.equal(noticeCovers(r('anthropic', 'none'), c('openrouter', 'none')), false);
  assert.equal(noticeCovers(r('openrouter', 'none'), c('openrouter', 'openrouter-sonar')), false, 'search turned on');
  assert.equal(noticeCovers(r('openrouter', 'openrouter-sonar'), c('openrouter', 'perplexity-search')), false, 'another search provider');
  assert.equal(noticeCovers(null, c('openrouter', 'none')), false);
  assert.equal(noticeCovers(r('openrouter', 'none'), null), false);
});

test('noticeCovers: a notice covers only the models it named; a record from before names covers only Opus with Haiku', () => {
  const other = { primary: 'claude-fable-5-2', decision: 'claude-sonnet-5-5' };
  const opus5 = { primary: 'claude-opus-5', decision: 'claude-haiku-5-5' };
  const r = (models) => ({ chat: 'anthropic', search: 'none', models, at: 1 });
  const c = (models) => ({ chat: 'anthropic', search: 'none', models });
  assert.equal(noticeCovers(r(other), c(other)), true, 'positive control: the same models');
  assert.equal(noticeCovers(r(OH), c(other)), false, 'other models');
  assert.equal(noticeCovers(r(OH), c(opus5)), false, 'another Opus version is another model');
  assert.equal(noticeCovers(r({ primary: OH.primary, decision: 'claude-sonnet-5' }), c(OH)), false, 'another decision model');
  assert.equal(noticeCovers(r(null), c(OH)), true, 'positive control: a record from before covers Opus with Haiku, which its text said');
  assert.equal(noticeCovers(r(null), c(opus5)), true, 'any Opus with a Haiku: that text named no version');
  assert.equal(noticeCovers(r(null), c(other)), false, 'a record from before never covers other lines');
  assert.equal(noticeCovers(r(OH), c({ primary: null, decision: OH.decision })), false, 'a model the table does not know is never covered');
});

test('noticeVariantOf: the chat provider and, when this group has search on, the search provider in use', () => {
  const v = (eff) => noticeVariantOf(eff, GROUP_A);
  assert.deepEqual(v(makeEffective({ models: MODELS })), { chat: 'openrouter', search: 'none', images: false, models: OH });
  assert.deepEqual(v(anthropicEffective()), { chat: 'anthropic', search: 'none', images: false, models: OH });
  assert.deepEqual(v(searchEffective({ models: MODELS })), { chat: 'openrouter', search: 'openrouter-sonar', images: false, models: OH });
  assert.deepEqual(v(perplexityEffective({ models: MODELS })), { chat: 'openrouter', search: 'perplexity-search', images: false, models: OH });
  const off = searchEffective({ models: MODELS });
  off.qq.groups[GROUP_A].search = false;
  assert.deepEqual(v(off), { chat: 'openrouter', search: 'none', images: false, models: OH }, 'search on globally, off in this group');
  assert.deepEqual(v(makeEffective()).models, { primary: null, decision: null }, 'ids the model table does not know name no model');
  assert.equal(v({ ...makeEffective(), apiProvider: { kind: 'other', name: 'x' } }), null);
});

test('every notice variant, filled for several model pairs, passes the real content policy, fits the parts, and names its recipients and models', () => {
  const lines = loadNoticeLines(NOTICE_FILE);
  const policy = loadRealPolicy();
  const eff = makeEffective();
  const maxParts = Math.min(eff.qq.maxPartsGroup, eff.limits.sendGroupPerMin, eff.limits.sendAccountPerMin);
  assert.equal(maxParts, NOTICE_MAX_PARTS);
  const pairs = [
    [OH, 'Opus 5.5', 'Haiku 5.5'],
    [{ primary: 'claude-fable-5-2', decision: 'claude-sonnet-5-5' }, 'Fable 5.2', 'Sonnet 5.5'],
    [{ primary: 'anthropic/claude-sonnet-5', decision: 'anthropic/claude-opus-5' }, 'Sonnet 5', 'Opus 5'],
  ];
  const OLD = '本机的记录只有编号、判定和费用，不存消息正文和显示名。';
  const NEW = '本机的记录只有编号（含收到过提示的成员的加密编号）、判定和费用，不存消息正文和显示名。';
  // Since 2026-12-24 the text QQ attaches to a quote is read when her memory has no such line ("允许读附带原文"), and
  // every variant says so, once, in the part that names who the messages go to. It says the condition too: a line
  // she still keeps is taken from her own record, and the attached text is sent only when she keeps no such line.
  const QUOTED = '有人引用一条消息并 @ 它、回复它或叫它名字时，被引用的那句如果还在它留着的近期群消息里，它用自己留着的那一句；如果不在，QQ 附在引用里的那段文字会发给回答模型，不管那句话是谁说的、多久以前说的；在它暂停期间、或这份说明发出之前群里说过的话，被这样引用时也一样。这段文字用完就丢，本机不存。';
  const QUOTED_UNCONDITIONAL = 'QQ 附在引用里的那段文字也会一起发给回答模型';
  let n = 0;
  for (const chat of NOTICE_CHATS) {
    for (const search of noticeSearchesOf(chat)) {
      const raw = lines.variants[`${chat}.${search}`];
      n += 1;
      assert.ok(raw.length >= 1 && raw.length <= NOTICE_MAX_PARTS, `${chat}.${search}`);
      assert.equal(raw.join('\n').split('{primary}').length, 2, 'one {primary}');
      assert.equal(raw.join('\n').split('{decision}').length, 2, 'one {decision}');
      assert.ok(raw.join('\n').includes(NEW), `${chat}.${search}: the records sentence the owner agreed`);
      assert.equal(raw.join('\n').includes(OLD), false, `${chat}.${search}: the old records sentence is gone`);
      assert.equal(raw[0].split(QUOTED).length, 2, `${chat}.${search}: the sentence about the text attached to a quote, once, in the first part`);
      assert.equal(raw.join('\n').includes(QUOTED_UNCONDITIONAL), false, `${chat}.${search}: the sentence that said it is sent on every quote is gone`);
      assert.doesNotMatch(raw.join('\n'), /联系方式|邮箱|微信号/, 'no contact method was added');
      for (const [models, primary, decision, pictures] of pairs.flatMap((p) => [[...p, 'off'], [...p, 'on']])) {
        const parts = fillNotice(raw, models, lines.media[pictures]);
        assert.ok(parts, `${chat}.${search} fills for ${primary}`);
        const whole = parts.join('\n');
        assert.doesNotMatch(whole, /[{}]/, 'no placeholder left');
        for (const p of parts) {
          assert.ok([...p].length <= eff.qq.maxPartChars, `${chat}.${search} part too long`);
          assert.equal(policy.check(p).hit, false, `${chat}.${search}`);
          assert.equal(policy.checkLeak(p, { secrets: [], rawIds: [] }).hit, false);
          assert.doesNotMatch(p, /https?:|www\./, 'no URL');
        }
        assert.match(whole, /AI/);
        assert.match(whole, /不是真人/);
        if (pictures === 'off') assert.match(whole, /图片、语音、视频和文件不下载。/);
        else assert.match(whole, /已打开看图.*引用的图片.*经过 OpenRouter.*本机不存.*上一条消息.*人脸、聊天截图/);
        assert.ok(whole.includes(`回答用 ${primary}，判断要不要接话用 ${decision}。`), `${chat}.${search}: ${primary}/${decision}`);
        assert.match(whole, chat === 'anthropic' ? /直接发给 Anthropic，不经过 OpenRouter/ : /经 OpenRouter 转给/);
        if (search === 'none') assert.doesNotMatch(whole, /联网搜索/);
        if (search === 'openrouter-sonar') assert.match(whole, /经 OpenRouter 发给 Perplexity/);
        if (search === 'perplexity-search') assert.match(whole, /直接发给 Perplexity 的搜索接口/);
        if (search === 'anthropic-web-search') {
          assert.match(whole, /经 Anthropic 发给它用的搜索服务（是哪家，Anthropic 没有公开）/);
          assert.doesNotMatch(whole, /Perplexity/, 'the inline search names no service it cannot vouch for');
        }
        assert.doesNotMatch(whole, /备案/, 'never claims a filing');
        assert.doesNotMatch(whole, /\d{3,}/, 'no phone number');
      }
    }
  }
  assert.equal(n, 7, 'three search variants on OpenRouter, four on Anthropic (the inline search is Anthropic only)');
  assert.deepEqual(NOTICE_SEARCHES.filter((s) => !noticeSearchesOf('openrouter').includes(s)), ['anthropic-web-search']);
  assert.equal(policy.check(lines.memberLine).hit, false);
  assert.match(lines.memberLine, /AI/);
  assert.match(readFileSync(NOTICE_FILE, 'utf8'), /草稿/, 'marked as a draft until the owner has seen it');
});

test('fillNotice: a model the table does not know, Mythos or 4.x fills nothing', () => {
  const parts = loadNoticeLines(NOTICE_FILE).variants['openrouter.none'];
  const { media } = loadNoticeLines(NOTICE_FILE);
  assert.ok(fillNotice(parts, OH, media.off), 'positive control');
  for (const models of [
    { primary: 'anthropic/fake-opus', decision: OH.decision },
    { primary: OH.primary, decision: 'claude-mythos-5-2' },
    { primary: 'claude-opus-4-8', decision: OH.decision },
    { primary: null, decision: OH.decision },
    null,
  ]) assert.equal(fillNotice(parts, models, media.off), null, JSON.stringify(models));
  assert.equal(fillNotice(['{primary} {other}'], OH), null, 'an unknown placeholder never goes out');
});

test('loadNoticeLines refuses a variant without both placeholders, or with another one', async () => {
  const { writeFileSync } = await import('node:fs');
  const good = JSON.parse(readFileSync(NOTICE_FILE, 'utf8'));
  const file = join(tempDir(), 'lines.json');
  writeFileSync(file, JSON.stringify(good));
  assert.ok(loadNoticeLines(file), 'positive control');
  const bad = (mutate) => {
    const v = structuredClone(good);
    mutate(v);
    writeFileSync(file, JSON.stringify(v));
    return () => loadNoticeLines(file);
  };
  assert.throws(bad((v) => { v.variants['anthropic.none'][0] = v.variants['anthropic.none'][0].replace('{decision}', 'Haiku'); }), /once each/);
  assert.throws(bad((v) => { v.variants['anthropic.none'][1] += '{primary}'; }), /once each/);
  assert.throws(bad((v) => { v.variants['openrouter.none'][1] += '{search}'; }), /once each/);
  assert.throws(bad((v) => { v.memberLine += '{primary}'; }), /memberLine/);
  assert.throws(bad((v) => { delete v.media.on; }), /media.on/);
  assert.throws(bad((v) => { v.variants['openrouter.none'] = v.variants['openrouter.none'].map((t) => t.replace('{media}', '')); }), /once each/);
});

test('the notice texts are pinned: a change shows in review', () => {
  const want = readFileSync(join(ROOT, 'tests', 'fixtures', 'group-notice-lines.sha256'), 'utf8').trim();
  assert.equal(createHash('sha256').update(readFileSync(NOTICE_FILE)).digest('hex'), want);
});

test('live, a group not yet told: an @ gets the one reminder and nothing else; a told group still answers', async () => {
  const h = makeHarness({ effective: untold() });
  const e = await h.sendAndFlush(h.at({ text: '可洛，在吗' }));
  assert.equal(h.state(e), 'skipped:notice_reminded');
  assert.deepEqual(h.exit.acks.map((a) => a.ackText), [noticePendingAck()], 'a fixed line that names /clo notice');
  assert.match(noticePendingAck(), /\/clo notice/);
  assert.equal(h.exit.acks[0].ref.messageId, e.messageId, 'a passive reply to the @');
  const again = await h.sendAndFlush(h.at({ text: '在吗' }));
  assert.equal(h.state(again), 'skipped:notice_pending', 'one reminder per group in NOTICE_REMIND_MS');
  const plain = await h.sendAndFlush(h.event({ text: '大家今天吃什么' }));
  assert.equal(h.state(plain), 'skipped:notice_pending', 'a plain line gets no reminder');
  assert.equal(h.decideCalls.length, 0);
  assert.equal(h.dispatched.length, 0);
  assert.equal(h.reservations(e).length, 0);
  assert.equal(h.exit.finished.length + h.exit.fixed.length + h.exit.notices.length, 0, 'nothing else sent');
  assert.equal(h.exit.acks.length, 1);
  const kinds = h.store.listAlerts().map((a) => a.kind);
  assert.ok(kinds.length >= 1 && kinds.every((k) => k === 'notice_pending_addressed'), 'the @ tells the owner, the plain line does not');
  assert.deepEqual(Object.keys(h.store.listAlerts()[0].detail), ['groupKey']);
  h.advance(NOTICE_REMIND_MS);
  const later = await h.sendAndFlush(h.at({ text: '还在吗' }));
  assert.equal(h.state(later), 'skipped:notice_reminded', 'positive control: the next window reminds again');
  assert.equal(h.exit.acks.length, 2);

  const told = await h.sendAndFlush(h.at({ conversationId: GROUP_B }));
  assert.equal(h.state(told), 'completed:sent', 'positive control: a told group replies');
  assert.deepEqual(h.dispatched[0].history, [], 'what was said before the notice is never uploaded');
  await h.close();
});

test('a group not yet told: no reminder in dry-run, nor while paused, nor for a name', async () => {
  const h = makeHarness({ effective: { ...untold(), mode: 'dry-run' } });
  const d = await h.sendAndFlush(h.at());
  assert.match(h.state(d), /^dry_run:/);
  h.eff.current = untold({ nameMention: true });
  const n = await h.sendAndFlush(h.event({ text: '可洛小姐今天好像很忙' }));
  assert.equal(h.state(n), 'skipped:notice_pending');
  await h.send(cmd(h, '/clo pause'));
  const acksBefore = h.exit.acks.length;
  const p = await h.sendAndFlush(h.at());
  assert.equal(h.state(p), 'paused:paused');
  assert.equal(h.exit.acks.length, acksBefore, 'paused: silent');
  await h.send(cmd(h, '/clo resume'));
  const r = await h.sendAndFlush(h.at());
  assert.equal(h.state(r), 'skipped:notice_reminded', 'positive control');
  await h.close();
});

test('a group not yet told still answers owner commands; /clo status says so', async () => {
  const h = makeHarness({ effective: untold() });
  const e = await h.send(cmd(h, '/clo status'));
  assert.equal(h.state(e), 'completed:cmd_owner');
  assert.equal(h.exit.acks.at(-1).ackText, '模式：正常运行。本群：未暂停，未告知。');
  const p = await h.send(cmd(h, '/clo pause'));
  assert.equal(h.state(p), 'completed:cmd_owner');
  await h.close();
});

test('/clo notice: a non-owner is ignored, dry-run only says it would; nothing is sent or marked', async () => {
  const h = makeHarness({ effective: untold() });
  const m = await h.send(cmd(h, '/clo notice', MEMBER));
  assert.equal(h.state(m), 'ignored:cmd_non_owner');
  h.eff.current = { ...untold(), mode: 'dry-run' };
  const d = await h.send(cmd(h, '/clo notice'));
  assert.equal(h.state(d), 'dry_run:would_cmd');
  assert.equal(h.exit.notices.length, 0);
  assert.equal(h.store.noticeOf(h.store.key(GROUP_A)), null);
  h.eff.current = untold();
  const ok = await h.send(cmd(h, '/clo notice'));
  assert.equal(h.state(ok), 'completed:cmd_notice', 'positive control: the owner in live');
  assert.equal(h.exit.notices.length, 1);
  await h.close();
});

test('/clo notice in live: sent with the variant in use, marked; the group then answers', async () => {
  const h = makeHarness({ effective: untold() });
  const n = await h.send(cmd(h, '/clo notice'));
  assert.equal(h.state(n), 'completed:cmd_notice');
  assert.deepEqual(h.exit.notices[0].variant, { chat: 'openrouter', search: 'none', images: false, models: OH });
  assert.equal(h.exit.notices[0].ref.messageId, n.messageId, 'a passive reply to the owner\'s message');
  const rec = h.store.noticeOf(h.store.key(GROUP_A));
  assert.equal(rec.chat, 'openrouter');
  assert.equal(rec.search, 'none');
  assert.deepEqual(rec.models, OH, 'the models the text named');
  assert.equal(h.decideCalls.length + h.dispatched.length, 0, 'never through the model');
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'completed:sent');
  // A model change leaves the record behind it: it no longer covers.
  h.eff.current = untold();
  h.eff.current.models.primary.id = 'anthropic/claude-fable-5.2';
  const model = await h.sendAndFlush(h.at());
  assert.equal(h.state(model), 'skipped:notice_reminded', 'another model');
  // A provider change likewise.
  h.eff.current = anthropicEffective({ qq: { groups: { [GROUP_A]: { noticeGiven: false } } } });
  const after = await h.sendAndFlush(h.at());
  assert.equal(h.state(after), 'skipped:notice_pending');
  await h.close();
});

test('/clo notice not confirmed sent: not marked, the group stays pending', async () => {
  const h = makeHarness({ effective: untold() });
  for (const reason of ['send_uncertain', 'policy', 'send_rate']) {
    h.exit.noticeResult = { sent: false, reason };
    const n = await h.send(cmd(h, '/clo notice'));
    assert.equal(h.state(n), `failed:notice_${reason}`);
    assert.equal(h.store.noticeOf(h.store.key(GROUP_A)), null, reason);
  }
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'skipped:notice_reminded');
  h.exit.noticeResult = null;
  await h.send(cmd(h, '/clo notice'));
  assert.notEqual(h.store.noticeOf(h.store.key(GROUP_A)), null, 'positive control');
  await h.close();
});

test('the member line: asked for on a member\'s first @ only, kept across a restart', async () => {
  const dbFile = join(tempDir(), 'clo.db');
  const h = makeHarness({ effective: lined(), dbFile });
  h.exit.result = { state: 'completed', reason: 'sent', memberLineSent: true };
  await h.sendAndFlush(h.at());
  assert.equal(h.dispatched[0].memberLine, true, 'the first @');
  await h.sendAndFlush(h.at());
  assert.equal(h.dispatched[1].memberLine, false, 'the second');
  await h.sendAndFlush(h.at({ senderId: MEMBER2 }));
  assert.equal(h.dispatched[2].memberLine, true, 'another member');
  await h.close();
  const again = makeHarness({ effective: lined(), dbFile });
  await again.sendAndFlush(again.at());
  assert.equal(again.dispatched[0].memberLine, false, 'after a restart');
  await again.close();
});

test('the member line is not marked when the part that carried it was not confirmed sent', async () => {
  const h = makeHarness({ effective: lined() });
  h.exit.result = { state: 'failed', reason: 'send_uncertain', memberLineSent: false };
  await h.sendAndFlush(h.at());
  h.exit.result = { state: 'completed', reason: 'sent' };
  await h.sendAndFlush(h.at());
  assert.equal(h.dispatched[1].memberLine, true, 'asked for again');
  await h.close();
});

test('no member line: switched off, for danger, for an interjection', async () => {
  const off = makeHarness({ effective: lined({ memberLine: false }) });
  await off.sendAndFlush(off.at());
  assert.equal(off.dispatched[0].memberLine, false, 'switch off');
  await off.close();

  const h = makeHarness({ effective: lined() });
  await h.sendAndFlush(h.at({ text: '我不想活了' }));
  assert.equal(h.dispatched[0].memberLine, false, 'a person in danger');
  await h.sendAndFlush(h.event({ text: '有人知道这个报错怎么解决吗，一直连不上数据库' }));
  const interject = h.dispatched.find((t) => t.cls === 'interject');
  assert.ok(interject, 'an interjection ran');
  assert.equal(interject.memberLine, false);
  await h.sendAndFlush(h.at({ senderId: MEMBER2 }));
  assert.equal(h.dispatched.at(-1).memberLine, true, 'positive control');
  await h.close();
});

test('store: the member list holds only salted hashes; a clear of all rotates the salt', async () => {
  const h = makeHarness({ effective: lined() });
  const g = h.store.key(GROUP_A);
  h.store.markMemberNoticed(g, GROUP_A, MEMBER);
  h.store.markNotice(g, { chat: 'openrouter', search: 'none' });
  assert.equal(h.store.memberNoticed(g, GROUP_A, MEMBER), true);
  assert.equal(h.store.memberNoticed(g, GROUP_A, MEMBER2), false);
  const cols = h.store.q('PRAGMA table_info(notice_members)').all().map((c) => c.name);
  assert.deepEqual(cols, ['group_key', 'hash', 'at']);
  for (const r of h.store.q('SELECT hash FROM notice_members').all()) assert.match(r.hash, /^[0-9a-f]{64}$/);
  assert.notEqual(h.store.getMeta('notice_salt'), h.store.getMeta('hmac_salt'), 'a salt of its own');
  h.store.q('PRAGMA wal_checkpoint(TRUNCATE)').get();
  assert.equal(readFileSync(h.file).includes(Buffer.from(MEMBER)), false, 'the raw member ID is nowhere in clo.db');
  h.store.armDiscovery(h.now() + 60000);
  h.store.recordDiscovery({ groupId: GROUP_A, memberId: MEMBER, now: h.now() });
  h.store.q('PRAGMA wal_checkpoint(TRUNCATE)').get();
  assert.equal(readFileSync(h.file).includes(Buffer.from(MEMBER)), true, 'positive control: the scan finds a raw ID');
  h.store.clearDiscovery();

  const salt = h.store.getMeta('notice_salt');
  assert.deepEqual(h.store.clearNotices(g), { notices: 1, members: 1 });
  assert.equal(h.store.getMeta('notice_salt'), salt, 'one group: the salt stays');
  h.store.markMemberNoticed(g, GROUP_A, MEMBER);
  h.store.markNotice(g, { chat: 'openrouter', search: 'none' });
  assert.deepEqual(h.store.clearNotices(null), { notices: 1, members: 1 });
  assert.equal(h.store.getMeta('notice_salt'), null);
  h.store.markMemberNoticed(g, GROUP_A, MEMBER);
  assert.notEqual(h.store.getMeta('notice_salt'), salt, 'a new salt');
  await h.close();
});

test('janitor: rows of a group off the list go, old rows go, the rest stay', async () => {
  const h = makeHarness({ effective: lined() });
  const a = h.store.key(GROUP_A);
  const b = h.store.key(GROUP_B);
  h.store.markMemberNoticed(a, GROUP_A, MEMBER);
  h.store.markMemberNoticed(b, GROUP_B, MEMBER);
  h.store.markNotice(b, { chat: 'openrouter', search: 'none' });
  const retention = { eventDays: 14, sendDays: 14, reservationDays: 90 };
  const removed = h.store.janitor(h.now(), retention, { groupIds: [GROUP_A] });
  assert.equal(removed.noticeOffList, 2);
  assert.equal(h.store.memberNoticed(a, GROUP_A, MEMBER), true, 'positive control: the listed group stays');
  assert.equal(h.store.memberNoticed(b, GROUP_B, MEMBER), false);
  assert.equal(h.store.noticeOf(b), null);
  h.advance(91 * 24 * 3600000);
  h.store.janitor(h.now(), retention, { groupIds: [GROUP_A] });
  assert.equal(h.store.memberNoticed(a, GROUP_A, MEMBER), false, 'older than reservationDays');
  await h.close();
});

test('the notice texts never enter the system prompt', async () => {
  const { renderWorkspace } = await import('../../src/clo-plugin/lib/core/render.js');
  const { POLICY_V1_SHA256 } = await import('../../src/clo-plugin/lib/core/contentPolicy.js');
  const lines = loadNoticeLines(NOTICE_FILE);
  const prompt = renderWorkspace(ROOT, makeEffective({ contentPolicy: { sha256: POLICY_V1_SHA256 } })).systemPrompt;
  assert.ok(prompt.length > 1000, 'positive control: a prompt was rendered');
  assert.equal(prompt.includes(lines.memberLine), false);
  for (const parts of Object.values(lines.variants)) for (const p of parts) assert.equal(prompt.includes(p.split('\n')[0]), false);
});

test('pictures: turning them on asks for a new notice, the new one covers, turning them off asks for none', async () => {
  const withImages = (on) => {
    const e = untold();
    e.qq.groups[GROUP_A].images = on;
    return e;
  };
  const h = makeHarness({ effective: withImages(false) });
  await h.send(cmd(h, '/clo notice'));
  assert.equal(h.state(await h.sendAndFlush(h.at())), 'completed:sent', 'told');
  h.eff.current = withImages(true);
  assert.equal(h.state(await h.sendAndFlush(h.at())), 'skipped:notice_reminded', 'the text said pictures are not read');
  await h.send(cmd(h, '/clo notice'));
  assert.equal(h.exit.notices.at(-1).variant.images, true);
  assert.equal(h.store.noticeOf(h.store.key(GROUP_A)).images, true);
  assert.equal(h.state(await h.sendAndFlush(h.at())), 'completed:sent', 'told again');
  h.eff.current = withImages(false);
  assert.equal(h.state(await h.sendAndFlush(h.at())), 'completed:sent', 'less is sent than was said');
  await h.close();
});
