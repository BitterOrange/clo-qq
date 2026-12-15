// D3 kept per recipient set (owner, 2026-12-15: "那可以分模型记录D3，如果换回旧的模型就不用再询问了"; "告知不用按组合保留，照旧
// 清除"). src/clo-plugin/lib/core/d3Records.js and the console commands that change the set.
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { d3ForProblems, d3RecordsProblems, d3SetOf, forgetD3In, moveD3, recordD3In } from '../../src/clo-plugin/lib/core/d3Records.js';
import { RECIPIENTS_V, sameRecipients } from '../../src/clo-plugin/lib/core/recipients.js';
import { importConfig } from '../../src/cli/move.mjs';
import { adoptConfig } from '../../src/cli/upgrade.mjs';
import { baseConfig, clo, configOf, enabledConfig, fakeProvider, fakeTerminal, GROUP_ID, makeRoot, readyForLive, recordProvider, TEST_ANTHROPIC_BOOK, withProviders, writePriceBook } from './_cli-helper.mjs';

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

test('d3SetOf: chat kind and host, both model ids, the search provider with its model and host; an unsettled model gives none', () => {
  const rec = { v: RECIPIENTS_V, chat: { kind: 'anthropic', host: 'api.anthropic.com', primary: 'claude-opus-5-5', decision: 'claude-haiku-5-5' }, search: { provider: 'perplexity-search', model: null, host: 'api.perplexity.ai' } };
  assert.deepEqual(d3SetOf(rec), { chat: 'anthropic', chatHost: 'api.anthropic.com', primary: 'claude-opus-5-5', decision: 'claude-haiku-5-5', search: 'perplexity-search', searchModel: 'none', searchHost: 'api.perplexity.ai' });
  assert.deepEqual([d3SetOf({ ...rec, search: null }).search, d3SetOf({ ...rec, search: null }).searchHost], ['none', 'none']);
  assert.equal(d3SetOf({ ...rec, chat: { ...rec.chat, primary: null } }), null);
  assert.equal(d3SetOf({ ...rec, v: 99 }), null);
});

test('moveD3: the text in use is saved under the old set; the new set takes its own record, else none (keep: the text stays)', () => {
  const recorded = recordD3In({ q0Recorded: true }, A, ' decided for A ', AT);
  assert.equal(recorded.d3, 'decided for A');
  assert.deepEqual(recorded.d3Records, [{ set: A, text: 'decided for A', at: AT }]);

  const toB = moveD3(recorded, A, B, AT);
  assert.equal(toB.acks.d3, '');
  assert.equal(toB.restored, false);
  const back = moveD3(toB.acks, B, A, AT);
  assert.equal(back.acks.d3, 'decided for A', 'switching back restores the record');
  assert.equal(back.restored, true);
  assert.equal(back.acks.d3Records.length, 1, 'no record made for B: nothing was decided for it');

  // keep (a first lock, search turned off): the text stays and is recorded for the new set.
  const kept = moveD3(recorded, A, B, AT, { keep: true });
  assert.equal(kept.acks.d3, 'decided for A');
  assert.equal(kept.acks.d3Records.length, 2);
  // An unsettled old set: the text cannot be kept for a set and goes (a model change), or stays (keep).
  const legacy = { d3: 'from before' };
  assert.deepEqual([moveD3(legacy, null, B, AT).acks.d3, moveD3(legacy, null, B, AT).dropped], ['', true]);
  assert.equal(moveD3(legacy, null, B, AT, { keep: true }).acks.d3, 'from before');
  // Migration: a legacy single D3 (no records) is kept for the set it applied to.
  const migrated = moveD3(legacy, A, B, AT);
  assert.deepEqual(migrated.acks.d3Records, [{ set: A, text: 'from before', at: AT }]);
  assert.equal(migrated.saved, true);
});

test('forgetD3In and the config rules for acks.d3Records', () => {
  const two = moveD3(recordD3In({}, A, 'a', AT), A, B, AT, { keep: true }).acks;
  const noA = forgetD3In(two, A, B);
  assert.deepEqual(noA.d3Records.map((r) => r.set.primary), [B.primary]);
  assert.equal(noA.d3, 'a', 'control: forgetting another set leaves the one in use');
  assert.equal(forgetD3In(two, B, B).d3, '', 'forgetting the set in use empties acks.d3');
  assert.deepEqual(d3RecordsProblems(undefined), []);
  assert.deepEqual(d3RecordsProblems(two.d3Records), [], 'control');
  assert.equal(d3RecordsProblems('x').length, 1);
  assert.equal(d3RecordsProblems([{ set: A, text: '', at: AT }]).length, 1);
  assert.equal(d3RecordsProblems([{ set: A, text: 'a', at: AT }, { set: { ...A }, text: 'b', at: AT }]).length, 1, 'one record per set');
});

const liveOk = async (r, p, opts = {}) => clo(r, ['mode', 'live'], { fetch: p.fetch, ...opts });

test('console: record for A, switch to B (no record: live refused, asked at a terminal), back to A (live without a question); notices cleared on every switch; forget', async () => {
  const r = root('d3sets');
  const p = fakeProvider();
  await readyForLive(r, p);
  // The first lock carried the D3 in config.json to the set it locked.
  assert.deepEqual(configOf(r).acks.d3Records.map((x) => [x.set.primary, x.text]), [[A.primary, 'test-only decision']]);
  const first = await liveOk(r, p);
  assert.equal(first.code, 0, `control: A goes live: ${first.out}${first.err}`);
  assert.equal((await clo(r, ['mode', 'dry-run'])).code, 0);

  const toB = await clo(r, ['model', 'set-primary', 'anthropic/claude-sonnet-5.5', '--qq-platform-notified'], { fetch: p.fetch });
  assert.equal(toB.code, 0, `${toB.out}${toB.err}`);
  assert.equal(configOf(r).acks.d3, '');
  assert.equal(configOf(r).qq.groups[GROUP_ID].noticeGiven, false, 'notices are cleared');
  assert.match(toB.out, /D3：现在的接收方组合还没有记录/);
  const refused = await liveOk(r, p);
  assert.equal(refused.code, 1);
  assert.match(`${refused.out}${refused.err}`, /D3 没有记录/);
  const term = fakeTerminal([]);
  await liveOk(r, p, { terminal: term });
  assert.ok(term.asked > 0, 'at a terminal the D3 question comes for B');
  assert.equal(configOf(r).acks.d3, '', 'an empty answer records nothing');

  // The group is told again for B (by hand here); the way back to A clears that mark, as every switch does.
  const cfgB = configOf(r);
  cfgB.qq.groups[GROUP_ID].noticeGiven = true;
  writeFileSync(join(r, 'config.json'), `${JSON.stringify(cfgB, null, 2)}\n`);

  const back = await clo(r, ['model', 'set-primary', 'opus-latest', '--qq-platform-notified'], { fetch: p.fetch });
  assert.equal(back.code, 0, `${back.out}${back.err}`);
  assert.equal(configOf(r).acks.d3, 'test-only decision', 'A has its record: it applies again');
  assert.match(back.out, /D3：现在的接收方组合以前记录过/);
  assert.equal(configOf(r).qq.groups[GROUP_ID].noticeGiven, false, 'notices are still cleared on the way back');
  const term2 = fakeTerminal(['never read', 'y']);
  const live = await liveOk(r, p, { terminal: term2 });
  assert.equal(live.code, 0, `${live.out}${live.err}`);
  assert.equal(term2.asked, 0, 'no question for A');

  // status and clo d3 list say which record applies.
  const status = await clo(r, ['status']);
  assert.match(status.out, /D3：已记录；接收方组合：对话 OpenRouter，主模型 Opus 5\.5（anthropic\/claude-opus-5\.5）/);
  const list = await clo(r, ['d3', 'list']);
  assert.match(list.out, /1\. ［现在的组合］对话 OpenRouter，主模型 Opus 5\.5/);
  assert.match(list.out, /原话：test-only decision/);

  // The record in use cannot be forgotten while live (control), and can in dry-run.
  const liveForget = await clo(r, ['d3', 'forget', '1']);
  assert.equal(liveForget.code, 1);
  assert.match(liveForget.err, /live 下不能删现在适用的这条 D3/);
  assert.equal(configOf(r).acks.d3, 'test-only decision');
  assert.equal((await clo(r, ['mode', 'dry-run'])).code, 0);
  const forgot = await clo(r, ['d3', 'forget', '1']);
  assert.equal(forgot.code, 0, `${forgot.out}${forgot.err}`);
  assert.equal(configOf(r).acks.d3, '');
  assert.deepEqual(configOf(r).acks.d3Records, []);
  const after = await liveOk(r, p);
  assert.equal(after.code, 1, 'with the record gone, live needs D3 again');
  assert.equal((await clo(r, ['d3', 'forget', '1'])).code, 1, 'no such record now');
});

test('config: a hand-written bad D3 record is refused by apply (control: the one the console wrote applies)', async () => {
  const r = root('d3bad');
  const p = fakeProvider();
  await readyForLive(r, p);
  assert.equal((await clo(r, ['apply'])).code, 0, 'control');
  const bad = configOf(r);
  bad.acks.d3Records = [{ set: { chat: 'openrouter' }, text: 'x', at: AT }];
  writeFileSync(join(r, 'config.json'), `${JSON.stringify(bad, null, 2)}\n`);
  const refused = await clo(r, ['apply']);
  assert.equal(refused.code, 1);
  assert.match(`${refused.out}${refused.err}`, /acks\.d3Records\.0/);
});

test('clo move import clears every D3 record with acks.d3: another host, maybe another region (control: Q0 stays)', () => {
  const cfg = { mode: 'dry-run', qq: { groups: {} }, acks: { q0Recorded: true, d3: 'a', d3Records: [{ set: A, text: 'a', at: AT }], identityConfirmedAppId: 'x' } };
  const next = importConfig(cfg);
  assert.equal(next.acks.d3, '');
  assert.equal(next.acks.d3Records, undefined);
  assert.equal(next.acks.q0Recorded, true);
});

// Review finding (blocking): a later change filed acks.d3 under the set of the last apply, replacing that set's own
// record. acks.d3For now says what the text was decided for, and no change replaces a record kept for a set.
test('moveD3: the text in use goes only to the set it was decided for and never replaces another record', () => {
  const opus = recordD3In({}, A, 'for opus', AT);
  const sonnet = recordD3In(opus, B, 'for sonnet', AT);
  assert.deepEqual(sonnet.d3For, { set: B });
  // The apply before this change ran on A; the text in use was decided for B.
  const moved = moveD3(sonnet, A, B, AT);
  assert.equal(moved.acks.d3, 'for sonnet');
  assert.deepEqual(moved.acks.d3Records.map((r) => [r.set.primary, r.text]), [[A.primary, 'for opus'], [B.primary, 'for sonnet']], 'the Opus record is untouched');
  // Control: the same text decided for A (bound) moving to B saves nothing new and B has no record.
  const fromA = moveD3(opus, A, B, AT);
  assert.equal(fromA.acks.d3, '');
  assert.deepEqual(fromA.acks.d3Records.map((r) => r.text), ['for opus']);
  // A legacy text (no d3For) is filed under `from` only when `from` has no record yet.
  const legacy = moveD3({ d3: 'legacy', d3Records: opus.d3Records }, A, B, AT);
  assert.deepEqual(legacy.acks.d3Records.map((r) => r.text), ['for opus'], 'an existing record is not replaced');
  // Names: a text typed while no set was settled goes to `to` only when the config's names are the ones it was typed for.
  const names = { chat: 'openrouter', primary: 'anthropic/claude-sonnet-5.5', decision: 'anthropic/claude-haiku-5.5', search: 'none' };
  const typed = recordD3In(opus, null, 'for sonnet', AT, names);
  assert.deepEqual(typed.d3For, { names });
  assert.deepEqual(typed.d3Records.map((r) => r.text), ['for opus'], 'no record before the set is settled');
  const locked = moveD3(typed, A, B, AT, { toNames: names });
  assert.equal(locked.acks.d3, 'for sonnet');
  assert.deepEqual(locked.acks.d3Records.map((r) => [r.set.primary, r.text]), [[A.primary, 'for opus'], [B.primary, 'for sonnet']]);
  assert.deepEqual(locked.acks.d3For, { set: B });
  const other = moveD3(typed, A, B, AT, { toNames: { ...names, primary: 'opus-latest' } });
  assert.deepEqual([other.acks.d3, other.dropped], ['', true], 'other names: the text is not this set\'s');
  assert.deepEqual(other.acks.d3Records.map((r) => r.text), ['for opus']);
  // d3For rules: the console's forms pass, anything else is refused.
  assert.deepEqual([...d3ForProblems(undefined), ...d3ForProblems({ set: A }), ...d3ForProblems({ names })], [], 'control');
  assert.equal(d3ForProblems({ set: { chat: 'x' } }).length, 1);
  assert.equal(d3ForProblems({ set: A, names }).length, 1);
  // forget: emptying acks.d3 follows what it was decided for.
  assert.equal(forgetD3In(sonnet, A, A).d3, 'for sonnet', 'A is not what the text was decided for');
  assert.equal(forgetD3In(sonnet, B, A).d3, '');
});

// Review finding: clo upgrade counts a new search model or host as a change of recipients; the set must change too.
test('upgrade: a change of the search model or a host alone is a change of the set (control: same recipients keep D3)', () => {
  const rec = (over = {}) => ({ v: RECIPIENTS_V, chat: { kind: 'openrouter', host: 'openrouter.ai', primary: A.primary, decision: A.decision, ...over.chat }, search: { provider: 'openrouter-sonar', model: 'perplexity/sonar-pro', host: 'openrouter.ai', ...over.search } });
  const from = rec();
  const set = d3SetOf(from);
  const cfg = { mode: 'live', qq: { groups: {} }, acks: recordD3In({ q0Recorded: true }, set, 'for sonar-pro', AT) };
  for (const to of [rec({ search: { model: 'perplexity/sonar-new' } }), rec({ chat: { host: 'elsewhere.example' } }), rec({ search: { host: 'elsewhere.example' } })]) {
    assert.equal(sameRecipients(from, to), false);
    const next = adoptConfig(cfg, { recipientsChanged: true, from, to, at: AT });
    assert.equal(next.acks.d3, '', `D3 not kept for ${JSON.stringify(d3SetOf(to))}`);
    assert.deepEqual(next.acks.d3Records.map((r) => r.text), ['for sonar-pro'], 'the old record stays for the old set');
  }
  const same = adoptConfig(cfg, { recipientsChanged: false, from, to: rec(), at: AT });
  assert.equal(same.acks.d3, 'for sonar-pro', 'control');
});

// The documented way to change models: edit config.json, record D3, then lock. Each provider.
test('console, Anthropic: edit the model, clo ack d3, then lock: the Opus record stays Opus\'s and the new one applies', async () => {
  const r = root('d3edit-anthropic', withProviders(enabledConfig(), { active: 'anthropic', anthropicBaseUrl: 'http://127.0.0.1:9' }));
  recordProvider(r);
  const book = TEST_ANTHROPIC_BOOK();
  book.models['claude-sonnet-5-5'] = { inputPerM: 2, outputPerM: 10, cacheReadPerM: 0.1, cacheWritePerM: 2.5, cacheWrite1hPerM: 4 };
  writePriceBook(r, book);
  assert.equal((await clo(r, ['model', 'lock', '--provider', 'anthropic', '--confirm-price'])).code, 0);
  assert.equal((await clo(r, ['ack', 'd3', 'for opus'])).code, 0);
  const cfg = configOf(r);
  cfg.providers.anthropic.models.primary = 'claude-sonnet-5-5';
  writeFileSync(join(r, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
  const acked = await clo(r, ['ack', 'd3', 'for sonnet']);
  assert.equal(acked.code, 0, `${acked.out}${acked.err}`);
  const locked = await clo(r, ['model', 'lock', '--provider', 'anthropic', '--confirm-price', '--qq-platform-notified']);
  assert.equal(locked.code, 0, `${locked.out}${locked.err}`);
  const after = configOf(r).acks;
  assert.equal(after.d3, 'for sonnet');
  assert.deepEqual(after.d3Records.map((x) => [x.set.primary, x.text]).sort(), [['claude-opus-5-5', 'for opus'], ['claude-sonnet-5-5', 'for sonnet']]);
  // Back to Opus: its own text applies again.
  const back = configOf(r);
  back.providers.anthropic.models.primary = 'claude-opus-5-5';
  writeFileSync(join(r, 'config.json'), `${JSON.stringify(back, null, 2)}\n`);
  assert.equal((await clo(r, ['model', 'lock', '--provider', 'anthropic', '--confirm-price', '--qq-platform-notified'])).code, 0);
  assert.equal(configOf(r).acks.d3, 'for opus');
});

test('console, OpenRouter: edit the model, clo ack d3, then refresh: the text goes to the locked Sonnet set, Opus keeps its own', async () => {
  const r = root('d3edit-openrouter');
  const p = fakeProvider();
  await readyForLive(r, p, { d3: 'for opus' });
  const cfg = configOf(r);
  cfg.claudeModel.id = 'anthropic/claude-sonnet-5.5';
  writeFileSync(join(r, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
  const acked = await clo(r, ['ack', 'd3', 'for sonnet']);
  assert.equal(acked.code, 0, `${acked.out}${acked.err}`);
  assert.match(acked.out, /锁定这些模型时，它记到锁定的组合下/);
  const refreshed = await clo(r, ['model', 'refresh', '--qq-platform-notified'], { fetch: p.fetch });
  assert.equal(refreshed.code, 0, `${refreshed.out}${refreshed.err}`);
  const after = configOf(r).acks;
  assert.equal(after.d3, 'for sonnet');
  assert.deepEqual(after.d3Records.map((x) => [x.set.primary, x.text]).sort(), [['anthropic/claude-opus-5.5', 'for opus'], ['anthropic/claude-sonnet-5.5', 'for sonnet']]);
  // Control: a text typed for one model, then the config edited again before the lock, is not filed anywhere.
  const r2 = root('d3edit-openrouter-2');
  await readyForLive(r2, p, { d3: 'for opus' });
  const c2 = configOf(r2);
  c2.claudeModel.id = 'anthropic/claude-sonnet-5.5';
  writeFileSync(join(r2, 'config.json'), `${JSON.stringify(c2, null, 2)}\n`);
  assert.equal((await clo(r2, ['ack', 'd3', 'for sonnet'])).code, 0);
  const c3 = configOf(r2);
  c3.claudeModel.id = 'anthropic/claude-opus-5';
  writeFileSync(join(r2, 'config.json'), `${JSON.stringify(c3, null, 2)}\n`);
  const other = await clo(r2, ['model', 'refresh', '--qq-platform-notified'], { fetch: p.fetch });
  assert.equal(other.code, 0, `${other.out}${other.err}`);
  assert.equal(configOf(r2).acks.d3, '');
  assert.deepEqual(configOf(r2).acks.d3Records.map((x) => [x.set.primary, x.text]), [['anthropic/claude-opus-5.5', 'for opus']]);
});

// Review finding (blocking): a text bound to names went to `to` on a keep change (a first lock, search off) even when
// the names were not `to`'s. Now it is dropped; the matching names are the control.
test('moveD3, keep: a text bound to other names is dropped; bound to `to`\'s names it is kept (control)', () => {
  const opusNames = { chat: 'openrouter', primary: 'opus-latest', decision: 'anthropic/claude-haiku-5.5', search: 'none' };
  const typed = recordD3In({}, null, 'typed for opus', AT, opusNames);
  const control = moveD3(typed, null, A, AT, { keep: true, toNames: opusNames });
  assert.deepEqual([control.acks.d3, control.dropped], ['typed for opus', false]);
  assert.deepEqual(control.acks.d3For, { set: A });
  assert.deepEqual(control.acks.d3Records.map((r) => [r.set.primary, r.text]), [[A.primary, 'typed for opus']]);
  const edited = moveD3(typed, null, B, AT, { keep: true, toNames: { ...opusNames, primary: 'anthropic/claude-sonnet-5.5' } });
  assert.deepEqual([edited.acks.d3, edited.dropped], ['', true]);
  assert.equal(edited.acks.d3For, undefined);
  assert.deepEqual(edited.acks.d3Records ?? [], []);
  // Search off: names that held a search provider are not the names without search.
  const withSearch = recordD3In({}, null, 'typed with search', AT, { ...opusNames, search: 'perplexity-search' });
  const off = moveD3(withSearch, null, A, AT, { keep: true, toNames: opusNames });
  assert.deepEqual([off.acks.d3, off.dropped], ['', true]);
  // Not settled yet (no `to`): matching names keep the binding, other names drop the text.
  assert.deepEqual(moveD3(typed, null, null, AT, { keep: true, toNames: opusNames }).acks.d3For, { names: opusNames });
  assert.equal(moveD3(typed, null, null, AT, { keep: true, toNames: { ...opusNames, decision: 'anthropic/claude-sonnet-5' } }).acks.d3, '');
});

// Review finding (should-fix): a text bound to `to`'s names is a fresh decision for `to` and replaces its older record.
test('moveD3: a fresh text for `to`\'s names replaces `to`\'s older record (control: a text bound to another set does not)', () => {
  const names = { chat: 'openrouter', primary: 'opus-latest', decision: 'anthropic/claude-haiku-5.5', search: 'none' };
  const old = recordD3In(recordD3In({}, A, 'opus old', AT), B, 'sonnet', AT);
  const typed = recordD3In(old, null, 'opus new', AT, names);
  const moved = moveD3(typed, B, A, AT, { toNames: names });
  assert.deepEqual([moved.acks.d3, moved.restored, moved.replaced], ['opus new', false, true]);
  assert.deepEqual(moved.acks.d3Records.map((r) => [r.set.primary, r.text]).sort(), [[A.primary, 'opus new'], [B.primary, 'sonnet']]);
  // Control: the text bound to B (a set) moving to A restores A's own record and leaves it as it was.
  const back = moveD3(old, B, A, AT);
  assert.deepEqual([back.acks.d3, back.restored, back.replaced], ['opus old', true, false]);
  assert.deepEqual(back.acks.d3Records.map((r) => [r.set.primary, r.text]).sort(), [[A.primary, 'opus old'], [B.primary, 'sonnet']]);
});

const editConfig = (r, f) => {
  const c = configOf(r);
  f(c);
  writeFileSync(join(r, 'config.json'), `${JSON.stringify(c, null, 2)}\n`);
};

test('console, OpenRouter: clo ack d3 before the first lock, then the model edited: the first lock drops it (control: not edited, kept)', async () => {
  const p = fakeProvider();
  const fresh = (label) => {
    const r = root(label, null);
    const cfg = enabledConfig();
    cfg.acks = { ...cfg.acks, q0Recorded: true, d3: '' };
    writeFileSync(join(r, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
    return r;
  };
  const control = fresh('d3-firstlock-control');
  const ackC = await clo(control, ['ack', 'd3', 'typed for opus']);
  assert.equal(ackC.code, 0, `${ackC.out}${ackC.err}`);
  assert.ok(configOf(control).acks.d3For?.names, 'bound to the names before the first lock');
  const lockedC = await clo(control, ['model', 'refresh', '--qq-platform-notified'], { fetch: p.fetch });
  assert.equal(lockedC.code, 0, `${lockedC.out}${lockedC.err}`);
  assert.equal(configOf(control).acks.d3, 'typed for opus');
  assert.deepEqual(configOf(control).acks.d3Records.map((x) => [x.set.primary, x.text]), [['anthropic/claude-opus-5.5', 'typed for opus']]);

  const r = fresh('d3-firstlock-edited');
  const acked = await clo(r, ['ack', 'd3', 'typed for opus']);
  assert.equal(acked.code, 0, `${acked.out}${acked.err}`);
  assert.match(acked.out, /锁定之前又改了模型的话，它不算数/);
  editConfig(r, (c) => { c.claudeModel.id = 'anthropic/claude-sonnet-5.5'; });
  const locked = await clo(r, ['model', 'refresh', '--qq-platform-notified'], { fetch: p.fetch });
  assert.equal(locked.code, 0, `${locked.out}${locked.err}`);
  const acks = configOf(r).acks;
  assert.equal(acks.d3, '');
  assert.equal(acks.d3For, undefined);
  assert.deepEqual(acks.d3Records ?? [], []);
  assert.match(locked.out, /存不成按组合的记录，已清除/);
  assert.match(locked.out, /要重新 clo ack d3/);
});

test('console, OpenRouter: a fresh clo ack d3 for edited-back names replaces the set\'s older record (control: back without a new ack restores)', async () => {
  const p = fakeProvider();
  const r = root('d3-fresh-replaces');
  await readyForLive(r, p, { d3: 'opus old' });
  editConfig(r, (c) => { c.claudeModel.id = 'anthropic/claude-sonnet-5.5'; });
  assert.equal((await clo(r, ['ack', 'd3', 'sonnet'])).code, 0);
  assert.equal((await clo(r, ['model', 'refresh', '--qq-platform-notified'], { fetch: p.fetch })).code, 0);
  editConfig(r, (c) => { c.claudeModel.id = 'opus-latest'; });
  assert.equal((await clo(r, ['ack', 'd3', 'opus new'])).code, 0);
  const refreshed = await clo(r, ['model', 'refresh', '--qq-platform-notified'], { fetch: p.fetch });
  assert.equal(refreshed.code, 0, `${refreshed.out}${refreshed.err}`);
  const acks = configOf(r).acks;
  assert.equal(acks.d3, 'opus new');
  assert.deepEqual(acks.d3Records.map((x) => [x.set.primary, x.text]).sort(), [['anthropic/claude-opus-5.5', 'opus new'], ['anthropic/claude-sonnet-5.5', 'sonnet']]);
  assert.match(refreshed.out, /已替换这个组合以前的记录/);
  assert.doesNotMatch(refreshed.out, /那条记录现在适用/);
  // Control: back to Sonnet without a new ack, the Sonnet record applies (restored, not replaced).
  editConfig(r, (c) => { c.claudeModel.id = 'anthropic/claude-sonnet-5.5'; });
  const back = await clo(r, ['model', 'refresh', '--qq-platform-notified'], { fetch: p.fetch });
  assert.equal(back.code, 0, `${back.out}${back.err}`);
  assert.equal(configOf(r).acks.d3, 'sonnet');
  assert.match(back.out, /那条记录现在适用/);
  assert.doesNotMatch(back.out, /已替换/);
});
