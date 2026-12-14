// /clo notice, groups not yet told in live, and the one-line notice of a member's first @ (decisions of 2026-12-11 and
// 2026-12-14). The gate with a fake exit; the real exit is in tests/seam/notice-exit.test.mjs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { commandRoute, parseCommand } from '../../src/clo-plugin/lib/core/commands.js';
import { loadNoticeLines, NOTICE_CHATS, NOTICE_MAX_PARTS, NOTICE_SEARCHES, noticeCovers, noticeVariantOf } from '../../src/clo-plugin/lib/core/notice.js';
import { anthropicEffective, GROUP_A, GROUP_B, loadRealPolicy, makeEffective, makeHarness, MEMBER, MEMBER2, OWNER, perplexityEffective, ROOT, searchEffective, tempDir } from '../fixtures/inbound.mjs';

const NOTICE_FILE = join(ROOT, 'persona', 'group-notice-lines.zh.json');
const untold = (over = {}) => makeEffective({ qq: { groups: { [GROUP_A]: { noticeGiven: false, ...over } } } });
const lined = (over = {}) => makeEffective({ qq: { groups: { [GROUP_A]: { memberLine: true, ...over } } } });
const cmd = (h, text, senderId = OWNER) => h.event({ text, senderId, isRealAt: true });

test('commandRoute: /clo notice alone is the notice command; anything more is ordinary text', () => {
  assert.equal(commandRoute(parseCommand('/clo notice')), 'notice');
  assert.equal(commandRoute(parseCommand('／CLO  NOTICE')), 'notice');
  for (const t of ['/clo notice now', '/clo notice all', '/notice']) assert.equal(commandRoute(parseCommand(t)), 'unknown', t);
});

test('noticeCovers: the same chat provider, and the same search provider unless search is off now', () => {
  const r = (chat, search) => ({ chat, search, at: 1 });
  const c = (chat, search) => ({ chat, search });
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

test('the variant follows the chat provider in use and this group\'s search', () => {
  assert.deepEqual(noticeVariantOf(makeEffective(), GROUP_A), { chat: 'openrouter', search: 'none' });
  assert.deepEqual(noticeVariantOf(anthropicEffective(), GROUP_A), { chat: 'anthropic', search: 'none' });
  assert.deepEqual(noticeVariantOf(searchEffective(), GROUP_A), { chat: 'openrouter', search: 'openrouter-sonar' });
  assert.deepEqual(noticeVariantOf(perplexityEffective(), GROUP_A), { chat: 'openrouter', search: 'perplexity-search' });
  const off = searchEffective();
  off.qq.groups[GROUP_A].search = false;
  assert.deepEqual(noticeVariantOf(off, GROUP_A), { chat: 'openrouter', search: 'none' }, 'search on globally, off in this group');
  assert.equal(noticeVariantOf({ ...makeEffective(), apiProvider: { kind: 'other', name: 'x' } }, GROUP_A), null);
});

test('every notice variant passes the real content policy, fits the parts, and names its recipients', () => {
  const lines = loadNoticeLines(NOTICE_FILE);
  const policy = loadRealPolicy();
  const eff = makeEffective();
  const maxParts = Math.min(eff.qq.maxPartsGroup, eff.limits.sendGroupPerMin, eff.limits.sendAccountPerMin);
  assert.equal(maxParts, NOTICE_MAX_PARTS);
  let n = 0;
  for (const chat of NOTICE_CHATS) {
    for (const search of NOTICE_SEARCHES) {
      const parts = lines.variants[`${chat}.${search}`];
      n += 1;
      assert.ok(parts.length >= 1 && parts.length <= NOTICE_MAX_PARTS, `${chat}.${search}`);
      for (const p of parts) {
        assert.ok(p.length <= eff.qq.maxPartChars, `${chat}.${search} part too long`);
        assert.equal(policy.check(p).hit, false, `${chat}.${search}`);
        assert.equal(policy.checkLeak(p, { secrets: [], rawIds: [] }).hit, false);
        assert.doesNotMatch(p, /https?:|www\./, 'no URL');
      }
      const whole = parts.join('\n');
      assert.match(whole, /AI/);
      assert.match(whole, /不是真人/);
      assert.match(whole, /Opus/);
      assert.match(whole, /Haiku/);
      assert.match(whole, chat === 'anthropic' ? /直接发给 Anthropic，不经过 OpenRouter/ : /经 OpenRouter 转给/);
      if (search === 'none') assert.doesNotMatch(whole, /联网搜索/);
      if (search === 'openrouter-sonar') assert.match(whole, /经 OpenRouter 发给 Perplexity/);
      if (search === 'perplexity-search') assert.match(whole, /直接发给 Perplexity 的搜索接口/);
      assert.doesNotMatch(whole, /备案/, 'never claims a filing');
      assert.doesNotMatch(whole, /\d{3,}/, 'no phone number');
    }
  }
  assert.equal(n, 6);
  assert.equal(policy.check(lines.memberLine).hit, false);
  assert.match(lines.memberLine, /AI/);
  assert.match(readFileSync(NOTICE_FILE, 'utf8'), /草稿/, 'marked as a draft until the owner has seen it');
});

test('the notice texts are pinned: a change shows in review', () => {
  const want = readFileSync(join(ROOT, 'tests', 'fixtures', 'group-notice-lines.sha256'), 'utf8').trim();
  assert.equal(createHash('sha256').update(readFileSync(NOTICE_FILE)).digest('hex'), want);
});

test('live, a group not yet told: an @ is skipped before any decision, hold, buffer or send; a told group still answers', async () => {
  const h = makeHarness({ effective: untold() });
  const e = await h.sendAndFlush(h.at({ text: '可洛，在吗' }));
  assert.equal(h.state(e), 'skipped:notice_pending');
  const plain = await h.sendAndFlush(h.event({ text: '大家今天吃什么' }));
  assert.equal(h.state(plain), 'skipped:notice_pending');
  assert.equal(h.decideCalls.length, 0);
  assert.equal(h.dispatched.length, 0);
  assert.equal(h.reservations(e).length, 0);
  assert.equal(h.exit.finished.length + h.exit.fixed.length + h.exit.acks.length + h.exit.notices.length, 0, 'nothing sent');
  assert.deepEqual(h.store.listAlerts().map((a) => a.kind), ['notice_pending_addressed'], 'the @ tells the owner, the plain line does not');
  assert.deepEqual(Object.keys(h.store.listAlerts()[0].detail), ['groupKey']);

  const told = await h.sendAndFlush(h.at({ conversationId: GROUP_B }));
  assert.equal(h.state(told), 'completed:sent', 'positive control: a told group replies');
  assert.deepEqual(h.dispatched[0].history, [], 'what was said before the notice is never uploaded');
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
  assert.deepEqual(h.exit.notices[0].variant, { chat: 'openrouter', search: 'none' });
  assert.equal(h.exit.notices[0].ref.messageId, n.messageId, 'a passive reply to the owner\'s message');
  const rec = h.store.noticeOf(h.store.key(GROUP_A));
  assert.equal(rec.chat, 'openrouter');
  assert.equal(rec.search, 'none');
  assert.equal(h.decideCalls.length + h.dispatched.length, 0, 'never through the model');
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'completed:sent');
  // A provider change leaves the record behind it: it no longer covers.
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
  assert.equal(h.state(e), 'skipped:notice_pending');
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

test('no member line: switched off, in a group told by hand, for danger, for an interjection', async () => {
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
