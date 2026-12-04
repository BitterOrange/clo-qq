// Query cleaning, what a decision asks of search, the turn's overall status and the source line (docs/search-contract.md
// sections 5 and 6). Pure functions and the real content policy; no network. Every refusal has a passing control.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  cleanQuery, overallStatus, queryItemStatus, replyForExit, searchRequestOf, SOURCE_LINE_PREFIX, SOURCE_MARKER, SOURCE_MARKER_NOTE,
  sourceLine, stripSourceMarker, wantsSourceMarker, withSourceLine,
} from '../../src/clo-plugin/lib/core/search.js';
import { loadRealPolicy } from '../fixtures/inbound.mjs';

const policy = loadRealPolicy();
// Ids and a secret with no six-digit run, so the leak check is what refuses them, not the digit rule.
const RAW_GROUP = 'GROUPAAAABBBBCCCCDDDDEEEE';
const RAW_MEMBER = 'PLAINMEMBERAAAABBBBCCCC';
const SECRET = 'FAKE-SECRET-VALUE-ABCDEFGH';
const opts = { policy, rawIds: [RAW_GROUP, RAW_MEMBER], secrets: [SECRET], displayNames: ['小明同学'] };
const CLEAN = '2026 年 F1 车手积分榜';

test('a clean query passes, normalized: NFKC, control characters out, whitespace collapsed', () => {
  assert.deepEqual(cleanQuery(CLEAN, opts), { ok: true, query: CLEAN });
  assert.deepEqual(cleanQuery('  Ｆ１\u0007  积分榜\n最新 ', opts), { ok: true, query: 'F1 积分榜 最新' });
  assert.deepEqual(cleanQuery('A​B 新闻', opts), { ok: true, query: 'A B 新闻' }, 'format characters out');
});

test('each refused shape, with a passing control beside it', () => {
  const cases = [
    ['url', `${CLEAN} https://example.com/x`],
    ['url', `${CLEAN} example.com`],
    ['mention', `<@${RAW_MEMBER}> 天气`],
    ['speaker', 'U3 说的那家店'],
    ['speaker', 'u12 的新闻'],
    ['digits', 'QQ 123456 是谁'],
    ['digits', '电话 13800138000'],
    ['name', '小明同学 最近'],
    ['leak', `查 ${SECRET}`],
    ['leak', `查 ${RAW_GROUP}`],
    ['leak', '[clo-turn class=at] 新闻'],
    ['rule', '色情网站分享'],
    ['long', '长'.repeat(81)],
    ['empty', '   '],
    ['empty', null],
  ];
  for (const [reason, raw] of cases) {
    const r = cleanQuery(raw, opts);
    assert.equal(r.ok, false, `${reason}: ${raw}`);
    assert.equal(r.reason, reason, String(raw));
  }
  // Controls: the same kinds of words without the shape pass.
  for (const raw of ['U2 乐队 新专辑'.replace('U2 ', ''), '2026 年 5 月 新闻', '天气 北京', '长'.repeat(80), '明天 同学会 天气']) {
    assert.equal(cleanQuery(raw, opts).ok, true, raw);
  }
});

test('a lower queryMaxChars refuses sooner; a higher one is held at the ceiling of 80', () => {
  assert.equal(cleanQuery('长'.repeat(20), { ...opts, maxChars: 10 }).reason, 'long');
  assert.equal(cleanQuery('长'.repeat(10), { ...opts, maxChars: 10 }).ok, true);
  assert.equal(cleanQuery('长'.repeat(81), { ...opts, maxChars: 500 }).reason, 'long');
});

test('a one-character display name does not refuse every query that holds its character', () => {
  assert.equal(cleanQuery('北京 天气', { ...opts, displayNames: ['北'] }).ok, true);
  assert.equal(cleanQuery('北京 天气', { ...opts, displayNames: ['北京'] }).reason, 'name', 'control: a longer name refuses');
});

test('a policy that throws refuses the query', () => {
  const broken = { check: () => { throw new Error('x'); }, checkLeak: () => ({ hit: false }) };
  assert.deepEqual(cleanQuery(CLEAN, { ...opts, policy: broken }), { ok: false, reason: 'check_failed' });
  assert.equal(cleanQuery(CLEAN, opts).ok, true, 'control');
});

test('only a local rule is a topic refusal; a shape, length or privacy failure is withheld, never refused', () => {
  assert.equal(queryItemStatus('rule'), 'refused');
  for (const reason of ['long', 'url', 'mention', 'speaker', 'digits', 'name', 'leak', 'empty', 'check_failed']) {
    assert.equal(queryItemStatus(reason), 'withheld', reason);
  }
  // Shape false positives a harmless question can hit: the band U2, a price of 100000, one character too long.
  assert.equal(queryItemStatus(cleanQuery('U2 乐队 巡演', opts).reason), 'withheld');
  assert.equal(queryItemStatus(cleanQuery('售价 100000 元', opts).reason), 'withheld');
  assert.equal(queryItemStatus(cleanQuery('字'.repeat(81), opts).reason), 'withheld');
});

test('searchRequestOf: only a clean need with a query searches; danger never; a classed topic is refused', () => {
  const d = (over) => ({ action: 'reply', skipClass: 'none', crisis: false, invalid: null, search: { need: true, queries: ['a'], skipClass: 'none' }, ...over });
  assert.deepEqual(searchRequestOf(d()), { refused: false, queries: ['a'] });
  assert.equal(searchRequestOf(d({ search: { need: false, queries: [], skipClass: 'none' } })), null);
  assert.equal(searchRequestOf(d({ crisis: true })), null);
  assert.equal(searchRequestOf(d({ invalid: 'timeout' })), null);
  assert.equal(searchRequestOf(d({ search: undefined })), null, 'a decision asked without search');
  assert.equal(searchRequestOf(d({ search: { need: true, queries: ['  '], skipClass: 'none' } })), null, 'need with no query');
  assert.deepEqual(searchRequestOf(d({ skipClass: 'political', search: { need: true, queries: ['a'], skipClass: 'political' } })), { refused: true, queries: [] });
});

test('overall status: material wins, then a refusal, then no source, then failure', () => {
  assert.equal(overallStatus([{ status: 'failed' }, { status: 'ok' }]), 'ok');
  assert.equal(overallStatus([{ status: 'failed' }, { status: 'refused' }]), 'refused');
  assert.equal(overallStatus([{ status: 'failed' }, { status: 'no_source' }]), 'no_source');
  assert.equal(overallStatus([{ status: 'failed' }]), 'failed');
  assert.equal(overallStatus([{ status: 'withheld' }, { status: 'withheld' }]), 'withheld', 'nothing was searched');
  assert.equal(overallStatus([{ status: 'withheld' }, { status: 'failed' }]), 'failed', 'one term did fail');
  assert.equal(overallStatus([{ status: 'withheld' }, { status: 'refused' }]), 'refused');
  assert.equal(overallStatus([{ status: 'withheld' }, { status: 'ok' }]), 'ok');
  assert.equal(overallStatus([]), 'failed');
});

test('the source line: names the API returned, at most three, only with material', () => {
  const turn = { search: { status: 'ok' }, searchSources: ['A 报', 'B', 'C', 'D'] };
  assert.equal(sourceLine(turn), `${SOURCE_LINE_PREFIX}A 报、B、C`);
  assert.equal(withSourceLine('回答。\n', turn), '回答。\n来源：A 报、B、C');
  for (const status of ['failed', 'no_source', 'refused', 'withheld']) {
    assert.equal(sourceLine({ search: { status }, searchSources: ['A'] }), null, status);
    assert.equal(withSourceLine('回答。', { search: { status }, searchSources: ['A'] }), '回答。');
  }
  assert.equal(sourceLine({}), null, 'no search');
  assert.equal(sourceLine({ search: { status: 'ok' }, searchSources: [] }), null);
});

// ---- the source marker (perplexity-search only, user's decision 2026-12-03) ----

const PX = 'perplexity-search';
const SONAR = 'openrouter-sonar';
const pxOk = { search: { status: 'ok' }, searchSources: ['A 报', 'B'], searchProvider: PX };
const sonarOk = { search: { status: 'ok' }, searchSources: ['A 报', 'B'], searchProvider: SONAR };
const LINE = `${SOURCE_LINE_PREFIX}A 报、B`;
const noMarker = (t) => !/CLO_SRC/iu.test(t);

test('the marker: a short bracketed ASCII token, named in the note that only perplexity ok material gets', () => {
  assert.equal(SOURCE_MARKER, '[[CLO_SRC]]');
  assert.ok(SOURCE_MARKER_NOTE.includes(SOURCE_MARKER));
  assert.ok(SOURCE_MARKER_NOTE.includes('由程序删掉'), 'the note says the program removes it');
  assert.equal(wantsSourceMarker(pxOk), true, 'positive control');
  for (const status of ['failed', 'refused', 'withheld', 'no_source']) assert.equal(wantsSourceMarker({ ...pxOk, search: { status } }), false, status);
  assert.equal(wantsSourceMarker(sonarOk), false, 'Sonar is never told');
  assert.equal(wantsSourceMarker({}), false, 'no search');
  assert.equal(wantsSourceMarker({ search: { status: 'ok' }, searchSources: ['A'] }), false, 'no provider named: not perplexity');
});

test('stripSourceMarker: last line, whitespace and case variants, mid-text, every occurrence; no marker leaves the same string', () => {
  assert.deepEqual(stripSourceMarker('答。'), { text: '答。', marked: false, found: false });
  assert.deepEqual(stripSourceMarker('答。 \n'), { text: '答。 \n', marked: false, found: false }, 'untouched, trailing space and all');
  for (const tail of ['\n[[CLO_SRC]]', '\n[[CLO_SRC]]\n', '\n  [[CLO_SRC]]  \n\n', '\n[[ clo_src ]]', '\r\n[[CLO_SRC]]\r\n', '\n\n[[CLO_SRC]]\t']) {
    const r = stripSourceMarker(`北京明天晴。${tail}`);
    assert.equal(r.marked, true, JSON.stringify(tail));
    assert.equal(r.found, true);
    assert.equal(r.text, '北京明天晴。', JSON.stringify(tail));
  }
  const mid = stripSourceMarker('先说[[CLO_SRC]]结论。\n[[CLO_SRC]]\n再补一句。');
  assert.deepEqual(mid, { text: '先说结论。\n再补一句。', marked: false, found: true }, 'mid-text: stripped everywhere, and not a mark');
  const both = stripSourceMarker('甲[[CLO_SRC]]乙\n[[CLO_SRC]]');
  assert.deepEqual(both, { text: '甲乙', marked: true, found: true });
  const glued = stripSourceMarker('答完了。[[CLO_SRC]]');
  assert.deepEqual(glued, { text: '答完了。', marked: false, found: true }, 'not on a line of its own: stripped, not a mark');
  assert.deepEqual(stripSourceMarker('[[CLO_SRC]]'), { text: '', marked: true, found: true }, 'the marker alone is empty');
  // Repeated calls: the global pattern keeps no state between them.
  for (let i = 0; i < 3; i += 1) assert.equal(stripSourceMarker('x\n[[CLO_SRC]]').marked, true);
  assert.equal(stripSourceMarker('[[CLO-SRC]] [CLO_SRC]').found, false, 'other spellings are text, not the marker');
});

test('replyForExit on perplexity-search: the line only with the marker and ok material; the marker never stays', () => {
  const used = replyForExit('北京明天晴。\n[[CLO_SRC]]', pxOk);
  assert.deepEqual(used, { body: '北京明天晴。', text: `北京明天晴。\n${LINE}`, sourceLine: true, marker: true });
  const unused = replyForExit('这次没查到相关的。', pxOk);
  assert.deepEqual(unused, { body: '这次没查到相关的。', text: '这次没查到相关的。', sourceLine: false, marker: false }, 'forgotten or not used: no line');
  const midOnly = replyForExit('先说[[CLO_SRC]]结论。\n最后一句。', pxOk);
  assert.deepEqual(midOnly, { body: '先说结论。\n最后一句。', text: '先说结论。\n最后一句。', sourceLine: false, marker: true });
  for (const status of ['failed', 'refused', 'withheld', 'no_source']) {
    const r = replyForExit('这次没查到。\n[[CLO_SRC]]', { search: { status, items: [{ status }] }, searchSources: ['A'], searchProvider: PX });
    assert.deepEqual(r, { body: '这次没查到。', text: '这次没查到。', sourceLine: false, marker: true }, status);
  }
  const noSearch = replyForExit('我在。\n[[CLO_SRC]]', {});
  assert.deepEqual(noSearch, { body: '我在。', text: '我在。', sourceLine: false, marker: true }, 'not asked: stripped, no line');
  const noNames = replyForExit('答。\n[[CLO_SRC]]', { ...pxOk, searchSources: [] });
  assert.equal(noNames.text, '答。', 'marked but no name to write: no line');
  for (const r of [used, unused, midOnly, noSearch, noNames]) assert.ok(noMarker(r.text));
});

test('replyForExit on Sonar: exactly withSourceLine as before; a stray marker is stripped, the line stays as it was', () => {
  for (const text of ['北京明天晴。', '北京明天晴。\n', '多行\n回答 ']) {
    const r = replyForExit(text, sonarOk);
    assert.equal(r.text, withSourceLine(text, sonarOk), 'byte for byte the old path');
    assert.equal(r.body, text);
    assert.equal(r.marker, false);
  }
  assert.equal(replyForExit('北京明天晴。', sonarOk).text, `北京明天晴。\n${LINE}`, 'positive control: Sonar adds its line with no marker');
  const stray = replyForExit('北京明天晴。\n[[CLO_SRC]]', sonarOk);
  assert.deepEqual(stray, { body: '北京明天晴。', text: `北京明天晴。\n${LINE}`, sourceLine: true, marker: true }, 'one line, never two, never the marker');
  const sonarFailed = replyForExit('没查到。', { search: { status: 'failed' }, searchSources: [], searchProvider: SONAR });
  assert.equal(sonarFailed.text, '没查到。');
  // A turn with material but no provider recorded is treated as Sonar was before the marker existed.
  assert.equal(replyForExit('答。', { search: { status: 'ok' }, searchSources: ['A'] }).text, '答。\n来源：A');
  assert.ok(noMarker(stray.text));
});
