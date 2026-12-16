// D3 per recipient set (owner, 2026-12-15: "那可以分模型记录D3，如果换回旧的模型就不用再询问了"; "告知不用按组合保留，照旧
// 清除"; "搬机器时 D3 记录照旧清除就行"; "关掉搜索算换组合，按你的倾向来"). src/clo-plugin/lib/core/d3Records.js and the
// console commands that record D3 or change the set. The rules: a D3 is recorded only for a settled set, filed under
// exactly that set; any change of the set leaves every record where it is, and the new set's record applies, else none.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { d3InForce, d3Legacy, d3RecordsProblems, d3SetOf, d3Settle, d3SettleLines, forgetD3In, recordD3In } from '../../src/clo-plugin/lib/core/d3Records.js';
import { RECIPIENTS_V, sameRecipients } from '../../src/clo-plugin/lib/core/recipients.js';
import { liveConfigProblems } from '../../src/clo-plugin/lib/core/config.js';
import { importConfig } from '../../src/cli/move.mjs';
import { switchConfig } from '../../src/cli/upgrade.mjs';
import { APP_ID, baseConfig, clo, configOf, effectiveOf, enabledConfig, FAKE_KEY, FAKE_SECRET, fakeProvider, fakeTerminal, GROUP_ID, makeRoot, markRunning, readyForLive, recordProvider, TEST_ANTHROPIC_BOOK, TEST_PERPLEXITY_BOOK, withDb, withProviders, writePriceBook } from './_cli-helper.mjs';
import { FAKE_PERPLEXITY_KEY, FAKE_SEARCH_KEY } from '../harness/fake-keys.mjs';

const D3_ENV = { CLO_QQ_APP_ID: APP_ID, CLO_QQ_APP_SECRET: FAKE_SECRET, CLO_CHAT_API_KEY: FAKE_KEY, CLO_SEARCH_API_KEY: FAKE_SEARCH_KEY, CLO_SEARCH_PERPLEXITY_API_KEY: FAKE_PERPLEXITY_KEY };
const PX = 'perplexity-search';

const roots = [];
const root = (label, cfg) => {
  const r = makeRoot(label, cfg);
  roots.push(r);
  return r.root;
};
after(() => roots.forEach((r) => r.cleanup()));

const A = { chat: 'openrouter', chatHost: 'openrouter.ai', primary: 'anthropic/claude-opus-5.5', decision: 'anthropic/claude-haiku-5.5', search: 'none', searchModel: 'none', searchHost: 'none' };
const B = { ...A, primary: 'anthropic/claude-sonnet-5.5' };
const AT = '2026-12-15T00:00:00.000Z';
const texts = (acks) => (acks.d3Records ?? []).map((r) => [r.set.primary, r.text]).sort();

const editConfig = (r, f) => {
  const c = configOf(r);
  f(c);
  writeFileSync(join(r, 'config.json'), `${JSON.stringify(c, null, 2)}\n`);
};
const liveOk = async (r, p, opts = {}) => clo(r, ['mode', 'live'], { fetch: p.fetch, ...opts });

test('d3SetOf: chat kind and host, both model ids, the search provider with its model and host; an unsettled model gives none', () => {
  const rec = { v: RECIPIENTS_V, chat: { kind: 'anthropic', host: 'api.anthropic.com', primary: 'claude-opus-5-5', decision: 'claude-haiku-5-5' }, search: { provider: 'perplexity-search', model: null, host: 'api.perplexity.ai' } };
  assert.deepEqual(d3SetOf(rec), { chat: 'anthropic', chatHost: 'api.anthropic.com', primary: 'claude-opus-5-5', decision: 'claude-haiku-5-5', search: 'perplexity-search', searchModel: 'none', searchHost: 'api.perplexity.ai' });
  assert.deepEqual([d3SetOf({ ...rec, search: null }).search, d3SetOf({ ...rec, search: null }).searchHost], ['none', 'none']);
  assert.equal(d3SetOf({ ...rec, chat: { ...rec.chat, primary: null } }), null);
  assert.equal(d3SetOf({ ...rec, v: 99 }), null);
});

test('recordD3In: only for a settled set, filed under exactly that set; a fresh decision replaces that set\'s record only', () => {
  assert.throws(() => recordD3In({}, null, 'x', AT), /settled set/);
  const a = recordD3In({ q0Recorded: true }, A, ' for A ', AT);
  assert.deepEqual([a.d3, a.d3Records], ['for A', [{ set: A, text: 'for A', at: AT }]]);
  const ab = recordD3In(a, B, 'for B', AT);
  assert.deepEqual(texts(ab), [[A.primary, 'for A'], [B.primary, 'for B']]);
  const again = recordD3In(ab, A, 'for A, again', '2026-12-16T00:00:00.000Z');
  assert.deepEqual(texts(again), [[A.primary, 'for A, again'], [B.primary, 'for B']], 'A replaced, B untouched (control)');
  assert.equal(recordD3In(a, A, 'for A', '2026-12-16T00:00:00.000Z').d3Records[0].at, AT, 'the same text keeps its date');
  assert.equal(recordD3In({ d3For: { names: {} } }, A, 'x', AT).d3For, undefined, 'acks.d3For goes with any write');
});

test('d3Settle: A to B is empty, back to A applies; every record stays under its own set; nothing is filed under a set it was not recorded for', () => {
  const a = recordD3In({ q0Recorded: true }, A, 'for A', AT);
  const toB = d3Settle(a, { from: A, to: B, at: AT });
  assert.deepEqual([toB.acks.d3, toB.changed, toB.empty, toB.kept, toB.restored], ['', true, true, true, false]);
  assert.deepEqual(texts(toB.acks), [[A.primary, 'for A']], 'no record made for B: nothing was decided for it');
  const back = d3Settle(toB.acks, { from: B, to: A, at: AT });
  assert.deepEqual([back.acks.d3, back.restored, back.empty], ['for A', true, false]);
  // Control: no change of the set changes nothing.
  const same = d3Settle(a, { from: A, to: A, at: AT });
  assert.deepEqual([same.acks.d3, same.changed, same.restored, same.strayDropped], ['for A', false, false, false]);
  // To an unsettled set: no D3, records kept.
  const unsettled = d3Settle(a, { from: A, to: null, at: AT });
  assert.deepEqual([unsettled.acks.d3, unsettled.empty, texts(unsettled.acks).length], ['', true, 1]);
  // A text in acks.d3 that is no record at all (a hand edit) is stray: dropped, never filed.
  const stray = d3Settle({ ...a, d3: 'typed by hand' }, { from: A, to: B, at: AT });
  // A's own record stays filed under A, so the line that says so is true here too.
  assert.deepEqual([stray.acks.d3, stray.strayDropped, stray.kept], ['', true, true]);
  assert.deepEqual(texts(stray.acks), [[A.primary, 'for A']]);
  // acks.d3 emptied by an earlier settle on an unsettled set: leaving A still says A's record stays there; leaving a set
  // with no record of its own does not (control).
  const emptied = d3Settle({ ...a, d3: '' }, { from: A, to: B, at: AT });
  assert.deepEqual([emptied.kept, emptied.empty], [true, true]);
  assert.match(d3SettleLines(emptied, { to: B }).join(''), /原来那条 D3 留在原来的接收方组合下/);
  const noOwn = d3Settle({ ...a, d3: '' }, { from: B, to: { ...B, decision: 'anthropic/claude-sonnet-5' }, at: AT });
  assert.equal(noOwn.kept, false);
  assert.doesNotMatch(d3SettleLines(noOwn, { to: B }).join(''), /原来那条 D3 留在/);
  // Same, without a change: the set's own record takes its place (control: the record is what counts).
  const strayHere = d3Settle({ ...a, d3: 'typed by hand' }, { from: A, to: A, at: AT });
  assert.deepEqual([strayHere.acks.d3, strayHere.strayDropped], ['for A', true]);
  // A text that is some set's record is never called stray, settled or not: it stays filed there.
  const unsettledHere = d3Settle(a, { from: null, to: null, at: AT });
  assert.deepEqual([unsettledHere.acks.d3, unsettledHere.strayDropped, unsettledHere.moved], ['', false, true]);
  assert.match(d3SettleLines(unsettledHere).join(''), /还定不下来.*按组合记下的记录都还在/);
  assert.doesNotMatch(d3SettleLines(unsettledHere).join(''), /不算数/);
  const otherSet = d3Settle(a, { from: B, to: B, at: AT });
  assert.deepEqual([otherSet.acks.d3, otherSet.strayDropped, otherSet.moved, otherSet.empty], ['', false, true, true]);
  assert.match(d3SettleLines(otherSet, { to: B }).join(''), /原来是别的接收方组合的记录（那条还在它自己的组合下）/);
  const fromUnsettled = d3Settle(a, { from: null, to: B, at: AT });
  assert.equal(fromUnsettled.strayDropped, false);
  assert.deepEqual(texts(fromUnsettled.acks), [[A.primary, 'for A']]);
});

test('d3Settle migration: a single acks.d3 from before the records is filed under its settled home, else dropped; acks.d3For is a development version\'s and files nothing', () => {
  const legacy = { q0Recorded: true, d3: 'from before' };
  assert.equal(d3Legacy(legacy), true);
  const filed = d3Settle(legacy, { from: A, to: A, legacyHome: A, at: AT });
  assert.deepEqual([filed.acks.d3, filed.migrated, filed.changed], ['from before', true, false]);
  assert.deepEqual(filed.acks.d3Records, [{ set: A, text: 'from before', at: AT }]);
  const moved = d3Settle(legacy, { from: A, to: B, legacyHome: A, at: AT });
  assert.deepEqual([moved.acks.d3, moved.migrated, moved.kept], ['', true, true]);
  assert.deepEqual(texts(moved.acks), [[A.primary, 'from before']], 'filed under A, the set it applied to; not under B');
  const dropped = d3Settle(legacy, { from: null, to: B, legacyHome: null, at: AT });
  assert.deepEqual([dropped.acks.d3, dropped.legacyDropped, dropped.acks.d3Records], ['', true, undefined]);
  // A text with acks.d3For (bound to names, or carried) is not legacy: dropped as stray, d3For gone.
  const dev = { q0Recorded: true, d3: 'typed for names', d3For: { names: { chat: 'openrouter' } } };
  assert.equal(d3Legacy(dev), false);
  const devOut = d3Settle(dev, { from: A, to: A, legacyHome: A, at: AT });
  assert.deepEqual([devOut.acks.d3, devOut.strayDropped, devOut.acks.d3For, devOut.acks.d3Records], ['', true, undefined, undefined]);
  // Once records exist, a hand-written acks.d3 is never legacy (control).
  assert.equal(d3Legacy({ d3: 'x', d3Records: [] }), false);
});

test('forgetD3In and the config rules for acks.d3Records', () => {
  const two = recordD3In(recordD3In({}, A, 'a', AT), B, 'b', AT);
  const noA = forgetD3In(two, A, B);
  assert.deepEqual(texts(noA), [[B.primary, 'b']]);
  assert.equal(noA.d3, 'b', 'control: forgetting another set leaves the one in use');
  assert.equal(forgetD3In(two, B, B).d3, '', 'forgetting the current set\'s record empties acks.d3');
  assert.deepEqual(d3RecordsProblems(undefined), []);
  assert.deepEqual(d3RecordsProblems(two.d3Records), [], 'control');
  assert.equal(d3RecordsProblems('x').length, 1);
  assert.equal(d3RecordsProblems([{ set: A, text: '', at: AT }]).length, 1);
  assert.equal(d3RecordsProblems([{ set: A, text: 'a', at: AT }, { set: { ...A }, text: 'b', at: AT }]).length, 1, 'one record per set');
});

test('console: record for A, switch to B (empty: live refused, asked at a terminal), back to A (applies, no question); notices cleared on every switch; forget', async () => {
  const r = root('d3sets');
  const p = fakeProvider();
  await readyForLive(r, p);
  assert.deepEqual(texts(configOf(r).acks), [[A.primary, 'test-only decision']]);
  const first = await liveOk(r, p);
  assert.equal(first.code, 0, `control: A goes live: ${first.out}${first.err}`);
  assert.equal((await clo(r, ['mode', 'dry-run'])).code, 0);

  const toB = await clo(r, ['model', 'set-primary', 'anthropic/claude-sonnet-5.5', '--qq-platform-notified'], { fetch: p.fetch });
  assert.equal(toB.code, 0, `${toB.out}${toB.err}`);
  assert.equal(configOf(r).acks.d3, '');
  assert.equal(configOf(r).qq.groups[GROUP_ID].noticeGiven, false, 'notices are cleared');
  assert.match(toB.out, /原来那条 D3 留在原来的接收方组合下/);
  assert.match(toB.out, /D3：现在的接收方组合还没有记录/);
  const refused = await liveOk(r, p);
  assert.equal(refused.code, 1);
  assert.match(`${refused.out}${refused.err}`, /D3 没有记录/);
  const term = fakeTerminal([]);
  await liveOk(r, p, { terminal: term });
  assert.ok(term.asked > 0, 'at a terminal the D3 question comes for B');
  assert.equal(configOf(r).acks.d3, '', 'an empty answer records nothing');
  assert.deepEqual(texts(configOf(r).acks), [[A.primary, 'test-only decision']]);

  // The group is told again for B (by hand here); the way back to A clears that mark, as every switch does.
  editConfig(r, (c) => { c.qq.groups[GROUP_ID].noticeGiven = true; });
  const back = await clo(r, ['model', 'set-primary', 'opus-latest', '--qq-platform-notified'], { fetch: p.fetch });
  assert.equal(back.code, 0, `${back.out}${back.err}`);
  assert.equal(configOf(r).acks.d3, 'test-only decision', 'A has its record: it applies again');
  assert.match(back.out, /D3：现在的接收方组合以前记录过/);
  assert.equal(configOf(r).qq.groups[GROUP_ID].noticeGiven, false, 'notices are still cleared on the way back');
  editConfig(r, (c) => { c.qq.groups[GROUP_ID].noticeGiven = true; });
  const term2 = fakeTerminal(['never read', 'y']);
  const live = await liveOk(r, p, { terminal: term2 });
  assert.equal(live.code, 0, `${live.out}${live.err}`);
  assert.equal(term2.asked, 0, 'no question for A');

  // status and clo d3 list say which set is current and whether it has a record.
  const status = await clo(r, ['status']);
  assert.match(status.out, /D3：已记录；接收方组合：对话 OpenRouter，主模型 Opus 5\.5（anthropic\/claude-opus-5\.5）/);
  const list = await clo(r, ['d3', 'list']);
  assert.match(list.out, /现在的接收方组合：对话 OpenRouter，主模型 Opus 5\.5/);
  assert.match(list.out, /D3：现在的组合已记录/);
  assert.match(list.out, /1\. ［现在的组合］对话 OpenRouter，主模型 Opus 5\.5/);
  assert.match(list.out, /原话：test-only decision/);

  // The record in use cannot be forgotten while live (control), and can in dry-run.
  const liveForget = await clo(r, ['d3', 'forget', '1']);
  assert.equal(liveForget.code, 1);
  assert.match(liveForget.err, /live 下不能删正在用或现在适用的这条 D3/);
  assert.equal(configOf(r).acks.d3, 'test-only decision');
  // An unsaved edit to config.json (another model, no refresh) leaves no current set, but the running effective.json
  // still sends to A: its record cannot be forgotten while live either.
  const savedPrimary = configOf(r).claudeModel.id;
  editConfig(r, (c) => { c.claudeModel.id = 'anthropic/claude-sonnet-5.5'; });
  const editedForget = await clo(r, ['d3', 'forget', '1']);
  assert.equal(editedForget.code, 1, `${editedForget.out}${editedForget.err}`);
  assert.match(editedForget.err, /live 下不能删正在用或现在适用的这条 D3/);
  assert.deepEqual(texts(configOf(r).acks), [[A.primary, 'test-only decision']]);
  editConfig(r, (c) => { c.claudeModel.id = savedPrimary; });
  assert.equal((await clo(r, ['mode', 'dry-run'])).code, 0);
  const forgot = await clo(r, ['d3', 'forget', '1']);
  assert.equal(forgot.code, 0, `${forgot.out}${forgot.err}`);
  assert.equal(configOf(r).acks.d3, '');
  assert.deepEqual(configOf(r).acks.d3Records, []);
  const afterForget = await liveOk(r, p);
  assert.equal(afterForget.code, 1, 'with the record gone, live needs D3 again');
  assert.equal((await clo(r, ['d3', 'forget', '1'])).code, 1, 'no such record now');
  const list2 = await clo(r, ['d3', 'list']);
  assert.match(list2.out, /D3：现在的组合没有记录，live 会被拒绝/);
});

test('console: no settled set, no D3: clo ack d3 is refused, nothing is asked at a terminal; after the lock it is recorded (control)', async () => {
  const r = root('d3-unsettled', null);
  const cfg = enabledConfig();
  cfg.qq.groups[GROUP_ID].noticeGiven = true;
  cfg.acks = { ...cfg.acks, q0Recorded: true, d3: '', identityConfirmedAppId: APP_ID };
  writeFileSync(join(r, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
  const p = fakeProvider();
  const ack = await clo(r, ['ack', 'd3', 'too early']);
  assert.equal(ack.code, 1);
  assert.match(ack.err, /先锁定模型（clo model refresh \/ clo model lock …），再记录 D3/);
  assert.equal(configOf(r).acks.d3, '');
  assert.deepEqual(configOf(r).acks.d3Records ?? [], []);
  const list = await clo(r, ['d3', 'list']);
  assert.match(list.out, /现在的接收方组合还定不下来/);
  const term = fakeTerminal(['too early', 'y']);
  const live = await liveOk(r, p, { terminal: term });
  assert.equal(live.code, 1);
  assert.equal(term.asked, 0, 'no question while nothing can be filed');
  assert.match(live.out, /没有问 D3：.*先锁定模型/);
  assert.match(live.out, /d3：D3 没有记录.*先锁定模型/);
  // Control: once the models are locked, the same ack is filed under the locked set.
  assert.equal((await clo(r, ['model', 'refresh'], { fetch: p.fetch })).code, 0);
  const ok = await clo(r, ['ack', 'd3', 'after the lock']);
  assert.equal(ok.code, 0, `${ok.out}${ok.err}`);
  assert.match(ok.out, /这条 D3 记在现在的接收方组合下（对话 OpenRouter，主模型 Opus 5\.5/);
  assert.deepEqual(texts(configOf(r).acks), [[A.primary, 'after the lock']]);
  // A config edited by hand to other models than the lock: not settled again, refused again.
  editConfig(r, (c) => { c.claudeModel.id = 'anthropic/claude-sonnet-5.5'; });
  const edited = await clo(r, ['ack', 'd3', 'for sonnet']);
  assert.equal(edited.code, 1);
  assert.match(edited.err, /先锁定模型/);
  assert.deepEqual(texts(configOf(r).acks), [[A.primary, 'after the lock']]);
});

test('console, Anthropic: the ids in config.json are not a settled set without a lock: clo ack d3 is refused before the first lock and after an edit the lock does not match; after the lock it is recorded (control)', async () => {
  const cfg = withProviders(enabledConfig(), { active: 'anthropic' });
  cfg.qq.groups[GROUP_ID].noticeGiven = true;
  cfg.acks = { ...cfg.acks, q0Recorded: true, d3: '', identityConfirmedAppId: APP_ID };
  const r = root('d3-anth-unsettled', cfg);
  recordProvider(r, cfg);
  const book = TEST_ANTHROPIC_BOOK();
  book.models['claude-sonnet-5-5'] = { inputPerM: 2, outputPerM: 10, cacheReadPerM: 0.1, cacheWritePerM: 2.5, cacheWrite1hPerM: 4 };
  writePriceBook(r, book);
  const early = await clo(r, ['ack', 'd3', 'too early']);
  assert.equal(early.code, 1, `${early.out}${early.err}`);
  assert.match(early.err, /先锁定模型/);
  assert.equal(configOf(r).acks.d3, '');
  assert.deepEqual(configOf(r).acks.d3Records ?? [], [], 'nothing filed under the unlocked ids');
  assert.match((await clo(r, ['d3', 'list'])).out, /现在的接收方组合还定不下来/);
  assert.match((await clo(r, ['status'])).out, /D3：未记录，live 会被拒绝（接收方组合还定不下来/);
  // Control: the first lock settles the set, and the same ack is filed under it.
  const lock = await clo(r, ['model', 'lock', '--provider', 'anthropic', '--confirm-price', '--qq-platform-notified']);
  assert.equal(lock.code, 0, `${lock.out}${lock.err}`);
  const ok = await clo(r, ['ack', 'd3', 'after the lock']);
  assert.equal(ok.code, 0, `${ok.out}${ok.err}`);
  assert.match(ok.out, /这条 D3 记在现在的接收方组合下（对话 直连 Anthropic，主模型 Opus 5\.5/);
  assert.deepEqual(texts(configOf(r).acks), [['claude-opus-5-5', 'after the lock']]);
  assert.match((await clo(r, ['d3', 'list'])).out, /D3：现在的组合已记录/);
  // config.json edited to another model, not locked yet: not settled again, refused again, the record stays.
  editConfig(r, (c) => { c.providers.anthropic.models.primary = 'claude-sonnet-5-5'; });
  const edited = await clo(r, ['ack', 'd3', 'for sonnet unlocked']);
  assert.equal(edited.code, 1, `${edited.out}${edited.err}`);
  assert.match(edited.err, /先锁定模型/);
  assert.deepEqual(texts(configOf(r).acks), [['claude-opus-5-5', 'after the lock']]);
  assert.match((await clo(r, ['status'])).out, /D3：未记录，live 会被拒绝（接收方组合还定不下来/);
  // Locking the edited model settles the new set (a change of set: empty), then it can be recorded (control).
  const relock = await clo(r, ['model', 'lock', '--provider', 'anthropic', '--confirm-price', '--qq-platform-notified']);
  assert.equal(relock.code, 0, `${relock.out}${relock.err}`);
  assert.equal(configOf(r).acks.d3, '');
  assert.equal((await clo(r, ['ack', 'd3', 'for sonnet locked'])).code, 0);
  assert.deepEqual(texts(configOf(r).acks), [['claude-opus-5-5', 'after the lock'], ['claude-sonnet-5-5', 'for sonnet locked']]);
});

test('console: a fresh clo ack d3 replaces the current set\'s record and says so (control: the first one replaces nothing)', async () => {
  const r = root('d3-fresh');
  const p = fakeProvider();
  await readyForLive(r, p, { d3: '' });
  const first = await clo(r, ['ack', 'd3', 'first']);
  assert.equal(first.code, 0, `${first.out}${first.err}`);
  assert.doesNotMatch(first.out, /替换了/);
  const second = await clo(r, ['ack', 'd3', 'second']);
  assert.equal(second.code, 0, `${second.out}${second.err}`);
  assert.match(second.out, /替换了这个组合以前的那条/);
  assert.equal(configOf(r).acks.d3, 'second');
  assert.deepEqual(texts(configOf(r).acks), [[A.primary, 'second']]);
});

test('console: a hand-written acks.d3 that is no set\'s record never counts, the same in status, d3 list, doctor, apply and mode live; the set\'s own record does (control)', async () => {
  const p = fakeProvider();
  const r = root('d3-stray');
  await readyForLive(r, p);
  editConfig(r, (c) => { c.acks.d3 = 'typed into config.json'; });
  // The set's own record is kept: it is what counts, and every reader says so.
  const status = await clo(r, ['status']);
  assert.match(status.out, /D3：已记录/);
  assert.match(status.out, /config\.json 里的 acks\.d3 不是任何接收方组合的记录.*不算数/);
  const list = await clo(r, ['d3', 'list']);
  assert.match(list.out, /D3：现在的组合已记录/);
  assert.match(list.out, /config\.json 里的 acks\.d3 不是任何接收方组合的记录.*不算数/);
  const live = await liveOk(r, p);
  assert.equal(live.code, 0, `the set's own record applies: ${live.out}${live.err}`);
  assert.match(live.out, /config\.json 里的 acks\.d3 不是任何接收方组合的记录.*不算数，已清除/);
  assert.equal(configOf(r).acks.d3, 'test-only decision');

  // Live, then the record gone and a typed text in its place: no reader counts it.
  editConfig(r, (c) => { c.acks.d3 = 'typed by hand'; c.acks.d3Records = []; });
  const st2 = await clo(r, ['status']);
  assert.match(st2.out, /D3：未记录，live 会被拒绝/);
  assert.match(st2.out, /不是任何接收方组合的记录.*不算数/);
  const doc = await clo(r, ['doctor']);
  assert.match(doc.out, /live_gate.*现在的接收方组合没有 D3 记录/);
  const applied = await clo(r, ['apply']);
  assert.equal(applied.code, 1);
  assert.match(applied.err, /前置条件（d3）/);
  assert.equal((await clo(r, ['mode', 'dry-run'])).code, 0);
  const refused = await liveOk(r, p);
  assert.equal(refused.code, 1);
  assert.match(refused.out, /d3：D3 没有记录/);
  assert.equal(configOf(r).acks.d3, '');
});

test('console: config.json edited to other models before clo model refresh: nothing is called stray, D3 is not settled, and the record applies again once the config is back (no question)', async () => {
  const p = fakeProvider();
  const r = root('d3-window');
  await readyForLive(r, p);
  const original = configOf(r).claudeModel.id;
  editConfig(r, (c) => { c.claudeModel.id = 'anthropic/claude-sonnet-5.5'; });
  const list = await clo(r, ['d3', 'list']);
  assert.match(list.out, /现在的接收方组合还定不下来/);
  assert.match(list.out, /D3：现在没有，live 会被拒绝/);
  assert.doesNotMatch(list.out, /不算数/);
  assert.equal((list.out.match(/定不下来/g) ?? []).length, 1, 'said once');
  const status = await clo(r, ['status']);
  assert.match(status.out, /D3：未记录，live 会被拒绝（接收方组合还定不下来/, 'status reads the same set as d3 list');
  const live = await liveOk(r, p);
  assert.equal(live.code, 1);
  assert.doesNotMatch(live.out, /不算数/);
  assert.match(live.out, /现在的接收方组合还定不下来.*现在没有 D3；按组合记下的记录都还在/);
  assert.deepEqual(texts(configOf(r).acks), [[A.primary, 'test-only decision']], 'the record stays under its set');
  // Back to the locked models: the record applies; status and d3 list say so before any settle, and live asks nothing.
  editConfig(r, (c) => { c.claudeModel.id = original; });
  assert.equal(configOf(r).acks.d3, '', 'acks.d3 was emptied while the set was not settled');
  assert.match((await clo(r, ['status'])).out, /D3：已记录/);
  assert.match((await clo(r, ['d3', 'list'])).out, /D3：现在的组合已记录/);
  const term = fakeTerminal([]);
  const back = await liveOk(r, p, { terminal: term });
  assert.equal(back.code, 0, `${back.out}${back.err}`);
  assert.equal(term.asked, 0);
  assert.equal(configOf(r).acks.d3, 'test-only decision');
});

test('d3InForce: only the record of the set in use counts; a legacy text counts until filed; unsettled is none; no set passed takes acks.d3 only as a record\'s text', () => {
  const a = recordD3In({ q0Recorded: true }, A, 'for A', AT);
  assert.equal(d3InForce({ acks: a }, A), 'for A', 'control');
  assert.equal(d3InForce({ acks: { ...a, d3: '' } }, A), 'for A', 'the record counts, not the copy in acks.d3');
  assert.equal(d3InForce({ acks: { ...a, d3: 'typed' } }, A), 'for A');
  assert.equal(d3InForce({ acks: a }, B), '');
  assert.equal(d3InForce({ acks: a }, null), '');
  assert.equal(d3InForce({ acks: { ...a, d3: 'typed' } }), '');
  assert.equal(d3InForce({ acks: a }), 'for A');
  assert.equal(d3InForce({ acks: { d3: 'typed', d3Records: [] } }, A), '');
  // A legacy text counts only for the settled set it applied to (legacyHome, by default the set in use).
  assert.equal(d3InForce({ acks: { d3: 'from before' } }, A), 'from before', 'legacy: control');
  assert.equal(d3InForce({ acks: { d3: 'from before' } }, A, A), 'from before', 'legacy: its own set');
  assert.equal(d3InForce({ acks: { d3: 'from before' } }, null), '', 'legacy: not settled, nothing counts');
  assert.equal(d3InForce({ acks: { d3: 'from before' } }, A, B), '', 'legacy: applied to another set');
  assert.equal(d3InForce({ acks: { d3: 'from before' } }, A, null), '', 'legacy: no set it can have applied to');
  assert.equal(d3InForce({ acks: { d3: 'from before' } }), 'from before', 'legacy: no set passed (config rules only)');
  assert.equal(d3InForce({ acks: { d3: 'dev', d3For: {} } }, A), '', 'a development version\'s');
  // liveConfigProblems (clo apply, clo start) takes the same legacyHome as status and doctor.
  const legacyCfg = { acks: { d3: 'from before' } };
  assert.ok(!liveConfigProblems(legacyCfg, { d3Set: A }).includes('d3'), 'control: its own set by default');
  assert.ok(!liveConfigProblems(legacyCfg, { d3Set: A, legacyHome: A }).includes('d3'), 'control: its own set');
  assert.ok(liveConfigProblems(legacyCfg, { d3Set: A, legacyHome: null }).includes('d3'), 'no set it can have applied to');
  assert.ok(liveConfigProblems(legacyCfg, { d3Set: A, legacyHome: B }).includes('d3'), 'applied to another set');
});

test('console migration: a single acks.d3 from before the records is filed under the set it applied to at clo mode live; before any lock, the first lock drops it and says so', async () => {
  const p = fakeProvider();
  const r = root('d3-legacy');
  await readyForLive(r, p, { d3: '' });
  editConfig(r, (c) => { c.acks.d3 = 'from an older version'; delete c.acks.d3Records; });
  const status = await clo(r, ['status']);
  assert.match(status.out, /D3：已记录.*是以前的版本记的（只有 acks\.d3）/);
  const live = await liveOk(r, p);
  assert.equal(live.code, 0, `${live.out}${live.err}`);
  assert.match(live.out, /以前的版本记的那条 D3.*已记到它适用的那个接收方组合下/);
  assert.deepEqual(texts(configOf(r).acks), [[A.primary, 'from an older version']]);

  // Before any lock there is no set it can have applied to.
  const r2 = root('d3-legacy-unsettled', null);
  const cfg = enabledConfig();
  cfg.acks = { ...cfg.acks, q0Recorded: true, d3: 'from an older version' };
  delete cfg.acks.d3Records;
  writeFileSync(join(r2, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
  const locked = await clo(r2, ['model', 'refresh'], { fetch: p.fetch });
  assert.equal(locked.code, 0, `${locked.out}${locked.err}`);
  assert.match(locked.out, /以前的版本记的那条 D3（只有 acks\.d3）定不下是给哪个接收方组合记的.*已清除/);
  assert.match(locked.out, /D3：现在的接收方组合还没有记录/);
  assert.equal(configOf(r2).acks.d3, '');
  assert.equal(configOf(r2).acks.d3Records, undefined);
  // acks.d3For from a development version is accepted (apply passes) and dropped at the next D3 write.
  editConfig(r2, (c) => { c.acks.d3For = { set: { chat: 'openrouter' } }; });
  assert.equal((await clo(r2, ['apply'])).code, 0);
  assert.equal((await clo(r2, ['ack', 'd3', 'now'])).code, 0);
  assert.equal(configOf(r2).acks.d3For, undefined);
});

test('config: a hand-written bad D3 record is refused by apply (control: the one the console wrote applies)', async () => {
  const r = root('d3bad');
  const p = fakeProvider();
  await readyForLive(r, p);
  assert.equal((await clo(r, ['apply'])).code, 0, 'control');
  editConfig(r, (c) => { c.acks.d3Records = [{ set: { chat: 'openrouter' }, text: 'x', at: AT }]; });
  const refused = await clo(r, ['apply']);
  assert.equal(refused.code, 1);
  assert.match(`${refused.out}${refused.err}`, /acks\.d3Records\.0/);
});

test('clo move import clears every D3 record with acks.d3: another host, maybe another region (control: Q0 stays)', () => {
  const cfg = { mode: 'dry-run', qq: { groups: {} }, acks: { q0Recorded: true, d3: 'a', d3Records: [{ set: A, text: 'a', at: AT }], d3For: { set: A }, identityConfirmedAppId: 'x' } };
  const next = importConfig(cfg);
  assert.equal(next.acks.d3, '');
  assert.deepEqual(next.acks.d3Records, [], 'the list stays, empty: a text typed into acks.d3 later is no legacy text');
  assert.equal(next.acks.d3For, undefined);
  assert.equal(next.acks.q0Recorded, true);
  const typed = { ...next, acks: { ...next.acks, d3: 'typed by hand' } };
  assert.equal(d3Legacy(typed.acks), false);
  assert.equal(d3InForce(typed, A), '', 'a hand-typed acks.d3 on an imported config never counts');
  const kept = { ...next, acks: recordD3In(next.acks, A, 'recorded here', AT) };
  assert.equal(d3InForce(kept, A), 'recorded here', 'control: one recorded on the new host counts');
});

test('a fresh config from config.example.json: acks.d3 typed by hand is no legacy text, never counts and is never filed; the same with the key deleted is (control)', () => {
  const fresh = baseConfig();
  assert.deepEqual(fresh.acks.d3Records, [], 'the template has the list');
  const typed = { ...fresh, acks: { ...fresh.acks, d3: 'typed by hand' } };
  assert.equal(d3Legacy(typed.acks), false);
  assert.equal(d3InForce(typed, A), '');
  const r = d3Settle(typed.acks, { from: A, to: A, legacyHome: A, at: AT });
  assert.equal(r.migrated, false);
  assert.equal(r.strayDropped, true);
  assert.deepEqual(r.acks.d3Records, []);
  assert.equal(r.acks.d3, '');
  assert.doesNotMatch(d3SettleLines(r, { to: A }).join('\n'), /以前的版本记的/);
  // Control: a config from before the records (no key at all) is legacy, counts for its set and is filed there.
  const old = { ...typed, acks: { ...typed.acks } };
  delete old.acks.d3Records;
  assert.equal(d3Legacy(old.acks), true);
  assert.equal(d3InForce(old, A), 'typed by hand');
  const m = d3Settle(old.acks, { from: A, to: A, legacyHome: A, at: AT });
  assert.equal(m.migrated, true);
  assert.deepEqual(texts(m.acks), [[A.primary, 'typed by hand']]);
});

test('console: a fresh install (template acks) with acks.d3 typed by hand: status and d3 list say it does not count, mode live is refused and files nothing (control: clo ack d3 goes live)', async () => {
  const p = fakeProvider();
  const r = root('d3-fresh-typed');
  await readyForLive(r, p, { d3: '' });
  editConfig(r, (c) => { c.acks = { ...baseConfig().acks, ...c.acks, d3Records: [], d3: 'typed by hand' }; });
  const status = await clo(r, ['status']);
  assert.match(status.out, /D3：未记录，live 会被拒绝/);
  assert.match(status.out, /不是任何接收方组合的记录.*不算数/);
  assert.doesNotMatch(status.out, /以前的版本记的/);
  const list = await clo(r, ['d3', 'list']);
  assert.match(list.out, /D3：现在的组合没有记录/);
  assert.doesNotMatch(list.out, /以前的版本记的/);
  const refused = await liveOk(r, p);
  assert.equal(refused.code, 1, `${refused.out}${refused.err}`);
  assert.match(refused.out, /d3：D3 没有记录/);
  assert.doesNotMatch(refused.out, /以前的版本记的/);
  assert.deepEqual(configOf(r).acks.d3Records, [], 'nothing filed');
  assert.equal(configOf(r).acks.d3, '');
  assert.equal((await clo(r, ['ack', 'd3', 'recorded by the owner'])).code, 0);
  const live = await liveOk(r, p);
  assert.equal(live.code, 0, `control: ${live.out}${live.err}`);
});

test('console: a legacy acks.d3 does not count while the set is not settled (status, d3 list, doctor); once the lock matches again it does (control)', async () => {
  const p = fakeProvider();
  const r = root('d3-legacy-unsettled-live');
  await readyForLive(r, p);
  assert.equal((await liveOk(r, p)).code, 0);
  const original = configOf(r).claudeModel.id;
  editConfig(r, (c) => { c.acks = { ...c.acks, d3: 'from an older version' }; delete c.acks.d3Records; c.claudeModel.id = 'anthropic/claude-sonnet-5.5'; });
  const status = await clo(r, ['status']);
  assert.match(status.out, /D3：未记录，live 会被拒绝/);
  assert.match(status.out, /以前的版本记的一条.*不算数/);
  const list = await clo(r, ['d3', 'list']);
  assert.match(list.out, /以前的版本记的一条.*现在不算数/);
  const doc = await clo(r, ['doctor']);
  assert.match(doc.out, /live_gate.*接收方组合还定不下来/);
  editConfig(r, (c) => { c.claudeModel.id = original; });
  assert.match((await clo(r, ['status'])).out, /D3：已记录.*是以前的版本记的/, 'control');
  assert.doesNotMatch((await clo(r, ['doctor'])).out, /live_gate.*(定不下来|没有 D3 记录)/, 'control');
});

// clo upgrade counts a new search model or host as a change of recipients; the set changes too.
test('a version switch: a change of the search model or a host alone is a change of the set; back to the old set its record applies (control: same recipients keep D3)', () => {
  const rec = (over = {}) => ({ v: RECIPIENTS_V, chat: { kind: 'openrouter', host: 'openrouter.ai', primary: A.primary, decision: A.decision, ...over.chat }, search: { provider: 'openrouter-sonar', model: 'perplexity/sonar-pro', host: 'openrouter.ai', ...over.search } });
  const from = rec();
  const set = d3SetOf(from);
  const cfg = { mode: 'live', qq: { groups: {} }, acks: recordD3In({ q0Recorded: true }, set, 'for sonar-pro', AT) };
  for (const to of [rec({ search: { model: 'perplexity/sonar-new' } }), rec({ chat: { host: 'elsewhere.example' } }), rec({ search: { host: 'elsewhere.example' } })]) {
    assert.equal(sameRecipients(from, to), false);
    const next = switchConfig(cfg, { recipientsChanged: true, from, to, at: AT });
    assert.equal(next.acks.d3, '', `D3 not kept for ${JSON.stringify(d3SetOf(to))}`);
    assert.deepEqual(next.acks.d3Records.map((r) => r.text), ['for sonar-pro'], 'the old record stays for the old set');
    const back = switchConfig(next, { recipientsChanged: true, from: to, to: from, at: AT });
    assert.equal(back.acks.d3, 'for sonar-pro', 'back to the old set: its record applies');
  }
  const same = switchConfig(cfg, { recipientsChanged: false, from, to: rec(), at: AT });
  assert.equal(same.acks.d3, 'for sonar-pro', 'control');
  // The models the target renders are not settled (no matching lock): no set, so no record applies there (control above: settled).
  const unsettled = switchConfig(cfg, { recipientsChanged: false, from, to: rec(), toSettled: false, at: AT });
  assert.equal(unsettled.acks.d3, '');
  assert.deepEqual(unsettled.acks.d3Records.map((r) => r.text), ['for sonar-pro'], 'the record stays under its set');
});

// Search on and off are changes of the set (owner: "关掉搜索算换组合，按你的倾向来").
async function searchRoot(label) {
  const cfg = enabledConfig();
  cfg.qq.groups[GROUP_ID].noticeGiven = true;
  cfg.search = { baseUrl: 'http://127.0.0.1:19' };
  cfg.acks = { ...cfg.acks, q0Recorded: true, d3: '', identityConfirmedAppId: APP_ID };
  const r = root(label, cfg);
  writeFileSync(join(r, '.env'), `${Object.entries(D3_ENV).map(([k, v]) => `${k}=${v}`).join('\n')}\n`, { mode: 0o600 });
  const p = fakeProvider();
  assert.equal((await clo(r, ['model', 'refresh'], { fetch: p.fetch })).code, 0);
  writePriceBook(r, TEST_PERPLEXITY_BOOK(), PX);
  assert.equal((await clo(r, ['search', 'lock', '--provider', PX, '--confirm-price'])).code, 0);
  return { r, p };
}
const ENABLE = ['search', 'enable', '--provider', PX, '--confirm', '--qq-platform-notified'];

test('console: search on and off change the set: each side keeps its own record and takes it back; no record means no D3', async () => {
  const { r } = await searchRoot('d3-search');
  assert.equal((await clo(r, ['ack', 'd3', 'without search'])).code, 0);
  const on = await clo(r, ENABLE);
  assert.equal(on.code, 0, `${on.out}${on.err}`);
  assert.equal(configOf(r).acks.d3, '', 'the set with search has no record yet');
  assert.match(on.out, /D3：现在的接收方组合还没有记录/);
  assert.equal((await clo(r, ['ack', 'd3', 'with search'])).code, 0);
  assert.deepEqual(configOf(r).acks.d3Records.map((x) => [x.set.search, x.text]).sort(), [['none', 'without search'], [PX, 'with search']]);

  const off = await clo(r, ['search', 'disable']);
  assert.equal(off.code, 0, `${off.out}${off.err}`);
  assert.equal(configOf(r).acks.d3, 'without search', 'the set without search takes its own record back');
  assert.match(off.out, /原来那条 D3 留在原来的接收方组合下/);
  assert.match(off.out, /D3：现在的接收方组合以前记录过/);
  const on2 = await clo(r, ENABLE);
  assert.equal(on2.code, 0, `${on2.out}${on2.err}`);
  assert.equal(configOf(r).acks.d3, 'with search', 'and back');

  // The set without search forgotten: turning search off leaves no D3 and says so (the safest: ask again).
  const list = await clo(r, ['d3', 'list', '--json']);
  const n = JSON.parse(list.out).records.find((x) => x.set.search === 'none').n;
  assert.equal((await clo(r, ['d3', 'forget', String(n)])).code, 0);
  assert.equal(configOf(r).acks.d3, 'with search', 'control: forgetting another set leaves the current one');
  const off2 = await clo(r, ['search', 'disable']);
  assert.equal(off2.code, 0, `${off2.out}${off2.err}`);
  assert.equal(configOf(r).acks.d3, '');
  assert.match(off2.out, /D3：现在的接收方组合还没有记录/);
  assert.deepEqual(configOf(r).acks.d3Records.map((x) => [x.set.search, x.text]), [[PX, 'with search']], 'nothing filed under the set without search');
});

// Live with search on, then search off to a set with no record: always allowed, but live needs D3.
async function liveWithSearch(label) {
  const { r, p } = await searchRoot(label);
  assert.equal((await clo(r, ENABLE)).code, 0);
  editConfig(r, (c) => { c.qq.groups[GROUP_ID].noticeGiven = true; });
  assert.equal((await clo(r, ['ack', 'd3', 'with search'])).code, 0);
  assert.equal((await clo(r, ['ack', 'search-cap', PX, '--usd', '20', '--prepaid-no-reload'])).code, 0);
  markRunning(r);
  withDb(r, (store) => store.setControl('search_key', store.key(FAKE_PERPLEXITY_KEY), 'start'));
  const live = await liveOk(r, p);
  assert.equal(live.code, 0, `${live.out}${live.err}`);
  return r;
}

test('search disable in live to a set with no record: without a terminal the bot goes to dry-run; at a terminal the decision is recorded for the new set and live stays (control)', async () => {
  const r = await liveWithSearch('d3-search-live');
  const off = await clo(r, ['search', 'disable']);
  assert.equal(off.code, 0, `${off.out}${off.err}`);
  assert.equal(configOf(r).searchProvider, 'none');
  assert.equal(configOf(r).mode, 'dry-run');
  assert.equal(effectiveOf(r).mode, 'dry-run');
  assert.equal(configOf(r).acks.d3, '');
  assert.match(off.out, /已切到 dry-run/);

  const r2 = await liveWithSearch('d3-search-live-tty');
  const term = fakeTerminal(['关掉搜索后的决定', 'y']);
  const off2 = await clo(r2, ['search', 'disable'], { terminal: term });
  assert.equal(off2.code, 0, `${off2.out}${off2.err}`);
  assert.equal(term.asked, 2);
  assert.equal(configOf(r2).mode, 'live');
  assert.equal(effectiveOf(r2).mode, 'live');
  assert.equal(configOf(r2).acks.d3, '关掉搜索后的决定');
  assert.deepEqual(configOf(r2).acks.d3Records.map((x) => [x.set.search, x.text]).sort(), [['none', '关掉搜索后的决定'], [PX, 'with search']]);
  assert.match(off2.out, /已记录 D3（记在没有搜索的这个接收方组合下/);
  assert.doesNotMatch(off2.out, /已切到 dry-run/);
});
