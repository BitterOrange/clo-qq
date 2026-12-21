// The console on the second search provider, perplexity-search (docs/search-contract.md, "Second provider"): the price
// lock from the hand-entered book, enabling it and moving between the two providers as a model change, the cap
// declaration `clo ack search-cap`, the live checks, and what budget, status, show and doctor say.
// In-process against a temp root: no network (the default fetch throws), no real .env. Offline only: nothing here has
// run against the real Search API. Every refusal has its accepted control in the same test.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import {
  APP_ID, CATALOG, clo, dbOf, effectiveOf, enabledConfig, FAKE_KEY, FAKE_SECRET, fakeProvider, makeRoot, readJson, TEST_PERPLEXITY_BOOK, testEnv, withDb,
  writePriceBook,
} from './_cli-helper.mjs';
import { gatherLiveFacts } from '../../src/cli/clo.mjs';
import { makeContext } from '../../src/cli/common.mjs';
import { CONSUMER_LEASE_KEY } from '../../src/clo-plugin/lib/channels/qq/lease.js';
import { livePreconditions } from '../../src/clo-plugin/lib/core/config.js';
import { createLedger } from '../../src/clo-plugin/lib/core/ledger.js';
import { SEARCH_RULES_RECORDED, searchCapControlKey, searchCapPauseKey } from '../../src/clo-plugin/lib/core/providers/searchRegistry.js';
import { FAKE_PERPLEXITY_KEY, FAKE_PERPLEXITY_PROBE_KEY, FAKE_SEARCH_KEY } from '../harness/fake-keys.mjs';
import { sonarRow } from '../harness/mock-openrouter.mjs';

const PX = 'perplexity-search';
const SONAR = 'openrouter-sonar';
const GROUP_ID = 'FAKEGROUPOPENID000AAA';
// Not the port the chat base of these configs uses, so a request to either can be told from the other.
const PX_BASE = 'http://127.0.0.1:19';

const roots = [];
const root = (label, cfg = ready()) => {
  const r = makeRoot(label, cfg);
  roots.push(r);
  mkdirSync(dirname(dbOf(r.root)), { recursive: true });
  writeEnv(r.root);
  return r.root;
};
after(() => roots.forEach((r) => r.cleanup()));

// An own install in dry-run with QQ enabled, its group told and D3 recorded. No budget.searchKeyDailyLimitUsd: this
// provider has no Key limit to write down. search.baseUrl: a test must name the mock's address for it.
function ready() {
  const cfg = enabledConfig();
  cfg.runtime = 'own';
  cfg.qq.groups[GROUP_ID].noticeGiven = true;
  cfg.acks = { ...cfg.acks, d3: 'my decision', q0Recorded: true, identityConfirmedAppId: APP_ID };
  cfg.search = { baseUrl: PX_BASE };
  return cfg;
}
const ENV_BASE = { CLO_QQ_APP_ID: APP_ID, CLO_QQ_APP_SECRET: FAKE_SECRET, CLO_CHAT_API_KEY: FAKE_KEY, CLO_SEARCH_API_KEY: FAKE_SEARCH_KEY, CLO_SEARCH_PERPLEXITY_API_KEY: FAKE_PERPLEXITY_KEY };
const writeEnv = (r, vars = ENV_BASE) => writeFileSync(join(r, '.env'), `${Object.entries(vars).map(([k, v]) => `${k}=${v}`).join('\n')}\n`, { mode: 0o600 });
const lockFile = (r) => join(r, 'versions.lock.json');
const locksOf = (r) => readJson(lockFile(r)).models?.locks ?? {};
const changesOf = (r) => readJson(lockFile(r)).models?.changes ?? [];
const cfgOf = (r) => readJson(join(r, 'config.json'));
const writeCfg = (r, cfg) => writeFileSync(join(r, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
const control = (r, key) => withDb(r, (store) => store.getControl(key));
const withSonar = () => fakeProvider({ catalog: [...CATALOG(), sonarRow()] });
async function lockPx(r) {
  writePriceBook(r, TEST_PERPLEXITY_BOOK(), PX);
  const res = await clo(r, ['search', 'lock', '--provider', PX, '--confirm-price']);
  assert.equal(res.code, 0, `${res.out}${res.err}`);
}
async function lockSonar(r) {
  const res = await clo(r, ['search', 'lock', '--provider', SONAR, '--confirm-price'], { fetch: withSonar().fetch });
  assert.equal(res.code, 0, `${res.out}${res.err}`);
}
const ENABLE_PX = ['search', 'enable', '--provider', PX, '--confirm', '--qq-platform-notified'];
const ENABLE_SONAR = ['search', 'enable', '--provider', SONAR, '--confirm', '--qq-platform-notified'];
async function enabledPx(label) {
  const r = root(label);
  await lockPx(r);
  const res = await clo(r, ENABLE_PX);
  assert.equal(res.code, 0, `${res.out}${res.err}`);
  return r;
}
const ACK_PX = ['ack', 'search-cap', PX, '--usd', '20', '--prepaid-no-reload'];
// A ledger on the root's own files, as the bot would build it, for planting rows.
const ledgerOf = (r, store, key = FAKE_PERPLEXITY_KEY) => createLedger({ store, getEffective: () => effectiveOf(r), fetch: null, getKey: () => null, getSearchKey: () => key, runtime: 'own' });
const searchRows = (r) => withDb(r, (store) => store.q("SELECT status, held_micros AS held, actual_micros AS actual, model FROM reservations WHERE provider='search' ORDER BY id").all());

test('search lock --provider perplexity-search: from the hand-entered book, with no network, into a lock of its own', async () => {
  const r = root('pplx-lock');
  // No book in this root yet (tests never see the project's): nothing to lock, and nothing written.
  const before = readFileSync(lockFile(r), 'utf8');
  const none = await clo(r, ['search', 'lock', '--provider', PX, '--confirm-price']);
  assert.equal(none.code, 1);
  assert.match(none.err, /no price book/);
  writePriceBook(r, TEST_PERPLEXITY_BOOK(), PX);
  const booked = readFileSync(lockFile(r), 'utf8');
  assert.notEqual(booked, before, 'positive control: the book is in the file now');
  const refused = await clo(r, ['search', 'lock', '--provider', PX]);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /a first lock needs --confirm-price/);
  assert.match(refused.err, /价格表里的价格（perplexity-search）：每次请求 \$0\.005，核对日期 2000-01-01/, 'the refusal shows the price the flag would confirm');
  assert.equal(readFileSync(lockFile(r), 'utf8'), booked, 'a refusal writes nothing');
  // The default fetch of these tests throws on any call: the lock below made none.
  const ok = await clo(r, ['search', 'lock', '--provider', PX, '--confirm-price']);
  assert.equal(ok.code, 0, `${ok.out}${ok.err}`);
  assert.deepEqual(locksOf(r), { searchPerplexity: { id: 'perplexity-search-api', price: { requestUsd: 0.005 } } }, 'only its own lock; Sonar has none');
  assert.deepEqual(changesOf(r), [], 'a price lock is not a model change');
  assert.match(ok.out, /每次请求 \$0\.005/);
  assert.match(ok.out, /手抄的价格表（核对日期 2000-01-01）.*没有用真实请求核对过/);
  assert.match(ok.out, /单次搜索预留：\$0\.0050/);
  assert.match(ok.out, /搜索现在没有打开/);
  // The same price relocks without the flag; a rise needs it; a fall does not.
  assert.equal((await clo(r, ['search', 'lock', '--provider', PX])).code, 0, 'control: the same price');
  writePriceBook(r, { ...TEST_PERPLEXITY_BOOK(), requestUsd: 0.006 }, PX);
  const up = await clo(r, ['search', 'lock', '--provider', PX]);
  assert.equal(up.code, 1);
  assert.match(up.err, /above the locked one/);
  assert.equal(locksOf(r).searchPerplexity.price.requestUsd, 0.005, 'the refusal left the lock');
  assert.equal((await clo(r, ['search', 'lock', '--provider', PX, '--confirm-price'])).code, 0);
  assert.equal(locksOf(r).searchPerplexity.price.requestUsd, 0.006);
  writePriceBook(r, { ...TEST_PERPLEXITY_BOOK(), requestUsd: 0.004 }, PX);
  assert.equal((await clo(r, ['search', 'lock', '--provider', PX])).code, 0, 'a fall locks without the flag');
  // A figure marked unverified in the book cannot be locked, flag or not.
  writePriceBook(r, { ...TEST_PERPLEXITY_BOOK(), unverified: ['requestUsd'] }, PX);
  assert.equal((await clo(r, ['search', 'lock', '--provider', PX, '--confirm-price'])).code, 1);
  // The Sonar lock still comes from the catalog and lands beside it, untouched by the other.
  const p = withSonar();
  assert.equal((await clo(r, ['search', 'lock', '--confirm-price'], { fetch: p.fetch })).code, 0);
  assert.ok(p.calls.length > 0, 'control: the Sonar lock reads the catalog');
  assert.deepEqual(Object.keys(locksOf(r)).sort(), ['search', 'searchPerplexity']);
  assert.equal(locksOf(r).searchPerplexity.price.requestUsd, 0.004);
  // A name that is no search provider.
  for (const bad of ['none', 'perplexity', 'brave']) {
    const res = await clo(r, ['search', 'lock', '--provider', bad, '--confirm-price']);
    assert.equal(res.code, 1, bad);
    assert.match(res.err, /--provider 只能是 openrouter-sonar 或 perplexity-search/);
  }
});

test('search enable --provider perplexity-search: each refusal writes nothing; then it is a model change that clears every notice and D3', async () => {
  const r = root('pplx-enable');
  const before = readFileSync(join(r, 'config.json'), 'utf8');
  const noConfirm = await clo(r, ['search', 'enable', '--provider', PX]);
  assert.equal(noConfirm.code, 1);
  assert.match(noConfirm.err, /打开搜索算一次模型变更.*Perplexity（直连，不经过 OpenRouter）.*--confirm/);
  const noLock = await clo(r, ENABLE_PX);
  assert.equal(noLock.code, 1);
  assert.match(noLock.err, /clo search lock --provider perplexity-search --confirm-price/);
  // A Sonar lock does not stand in for this provider's.
  await lockSonar(r);
  assert.equal((await clo(r, ENABLE_PX)).code, 1, 'the other provider\'s lock is not this one\'s');
  await lockPx(r);
  const noFlag = await clo(r, ['search', 'enable', '--provider', PX, '--confirm']);
  assert.equal(noFlag.code, 1);
  assert.match(noFlag.err, /--qq-platform-notified/);
  writeCfg(r, { ...ready(), mode: 'live' });
  const live = await clo(r, ENABLE_PX);
  assert.equal(live.code, 1);
  assert.match(live.err, /live 下不能打开搜索/);
  writeCfg(r, { ...ready(), runtime: 'openclaw' });
  assert.match((await clo(r, ENABLE_PX)).err, /配置无效：\n\s+runtime: /, 'a config naming the removed runtime is refused');
  writeCfg(r, ready());
  withDb(r, (store) => store.setControl(CONSUMER_LEASE_KEY, `${process.pid}:test`, 'bot'));
  const running = await clo(r, ENABLE_PX);
  assert.equal(running.code, 1);
  assert.match(running.err, /先 clo stop/);
  withDb(r, (store) => store.delControl(CONSUMER_LEASE_KEY));
  assert.equal(readFileSync(join(r, 'config.json'), 'utf8'), before, 'the refusals wrote nothing');
  assert.equal(control(r, 'search_enabled'), null);
  assert.deepEqual(changesOf(r), []);

  // No budget.searchKeyDailyLimitUsd is asked for: that is the other provider's cap.
  const ok = await clo(r, ENABLE_PX);
  assert.equal(ok.code, 0, `${ok.out}${ok.err}`);
  const cfg = cfgOf(r);
  assert.equal(cfg.searchProvider, PX);
  assert.equal(cfg.acks.search.provider, PX);
  assert.equal(cfg.acks.d3, '', 'D3 is cleared');
  assert.equal(cfg.acks.q0Recorded, true, 'the rest of the acks stay');
  assert.ok(Object.values(cfg.qq.groups).every((g) => g.noticeGiven === false), 'every group has to be told again');
  assert.equal(cfg.budget.searchKeyDailyLimitUsd, undefined, 'and none was invented');
  assert.equal(control(r, 'search_enabled'), PX);
  assert.equal(control(r, 'search_last_provider'), PX);
  const change = changesOf(r).at(-1);
  assert.deepEqual(change, { at: change.at, kind: 'search', model: 'perplexity-search-api', state: 'on', qqPlatformNotified: true });
  const search = effectiveOf(r).search;
  assert.deepEqual([search.provider, search.model, search.baseUrl, search.price, search.hardCap], [PX, null, PX_BASE, { requestUsd: 0.005 }, null]);
  assert.equal('maxTokens' in search, false);
  assert.equal(effectiveOf(r).budget.searchKeyDailyLimitUsd, undefined);
  assert.match(ok.out, /已打开搜索（perplexity-search，Perplexity Search API，对方不调用模型）。检索词发给 Perplexity（直连，不经过 OpenRouter）/);
  assert.match(ok.out, /clo ack search-cap perplexity-search --usd <余额> --prepaid-no-reload/);
  assert.match(ok.out, /这个搜索接口可以进入 live（用户定的，2026-12-05），clo mode live 照常逐项检查。可洛进程只在测试群里用它跑过一次（2026-12-09，一次样本），真实群没有跑过；付费探测只跑过一次（2026-12-03，一次样本）。/);
  assert.doesNotMatch(ok.out, /clo mode live 会拒绝（search_rules）|只做了离线实现/, 'its rules are recorded in this build');
  // The old status (never sent a real request) is gone; positive control: the same pattern catches the old text.
  const neverSent = /还没有用它发过真实请求|没有在 QQ 上跑过/;
  assert.match('但可洛进程还没有用它发过真实请求，也没有在 QQ 上跑过', neverSent, 'positive control');
  assert.doesNotMatch(ok.out, neverSent, 'the note no longer says the bot never used it');
  assert.match(ok.out, /已清除每个群的“已告知”/);
  // Nothing locked in this root: no settled set, so no D3 and none can be recorded yet (d3Records.js).
  assert.match(ok.out, /D3：现在的接收方组合还定不下来.*先锁定模型/);
  // Enabled again: nothing more happens.
  const again = await clo(r, ENABLE_PX);
  assert.equal(again.code, 0);
  assert.match(again.out, /搜索已经打开（perplexity-search）/);
  assert.equal(changesOf(r).length, 1, 'once');
  // The bare command still means Sonar, and here that is a switch, refused without its own lock... which exists, so
  // it asks for confirmation as a switch.
  const bare = await clo(r, ['search', 'enable']);
  assert.equal(bare.code, 1);
  assert.match(bare.err, /换搜索接口算一次模型变更：搜索从 perplexity-search 换到 openrouter-sonar/);
});

test('moving between the two search providers is a model change, refused in live, and clears the old provider\'s pause and read state', async () => {
  const cfg0 = ready();
  cfg0.budget.searchKeyDailyLimitUsd = 0.5;
  const r = root('pplx-switch', cfg0);
  await lockSonar(r);
  await lockPx(r);
  assert.equal((await clo(r, ENABLE_SONAR)).code, 0);
  // The install is told and decided again, and the Sonar side has left a pause only a read of its Key lifts.
  const told = cfgOf(r);
  told.acks.d3 = 'again';
  for (const g of Object.values(told.qq.groups)) g.noticeGiven = true;
  writeCfg(r, told);
  assert.equal((await clo(r, ['apply'])).code, 0);
  withDb(r, (store) => {
    store.setControl('search_paused', 'key_limit', 'ledger');
    store.setControl('search_key_last_read', JSON.stringify({ day: '2026-12-03', providerMicros: 1, localMicros: 1 }), 'ledger');
  });
  const kept = await clo(r, ['budget', 'clear-search-pause']);
  assert.equal(kept.code, 1, 'control: no console command lifts that pause on Sonar');

  // Each refusal leaves the config, the record and the pause as they were.
  const before = readFileSync(join(r, 'config.json'), 'utf8');
  const noConfirm = await clo(r, ['search', 'enable', '--provider', PX]);
  assert.equal(noConfirm.code, 1);
  assert.match(noConfirm.err, /换搜索接口算一次模型变更：搜索从 openrouter-sonar 换到 perplexity-search.*“已告知”会清除.*D3 换成新的接收方组合以前的记录/);
  assert.match((await clo(r, ['search', 'enable', '--provider', PX, '--confirm'])).err, /--qq-platform-notified/);
  writeCfg(r, { ...cfgOf(r), mode: 'live' });
  const live = await clo(r, ENABLE_PX);
  assert.equal(live.code, 1);
  assert.match(live.err, /live 下不能换搜索接口/);
  writeFileSync(join(r, 'config.json'), before);
  withDb(r, (store) => store.setControl(CONSUMER_LEASE_KEY, `${process.pid}:test`, 'bot'));
  assert.match((await clo(r, ENABLE_PX)).err, /进程运行时不能换搜索接口/);
  withDb(r, (store) => store.delControl(CONSUMER_LEASE_KEY));
  // A hand edit of searchProvider and its ack, the two fields that sit in config.json, is caught by apply.
  const hand = cfgOf(r);
  hand.searchProvider = PX;
  hand.acks.search = { provider: PX, at: '2000-01-01T00:00:00.000Z' };
  writeCfg(r, hand);
  const handRefused = await clo(r, ['apply']);
  assert.equal(handRefused.code, 1);
  assert.match(handRefused.err, /换搜索接口算一次模型变更，只能用 clo search enable --provider <接口> --confirm。先把 searchProvider 改回 openrouter-sonar/);
  assert.equal(effectiveOf(r).search.provider, SONAR, 'the running file is as it was');
  writeFileSync(join(r, 'config.json'), before);
  assert.equal((await clo(r, ['apply'])).code, 0, 'control: the config as the console left it applies');
  assert.equal(control(r, 'search_enabled'), SONAR);
  assert.equal(control(r, 'search_paused'), 'key_limit');

  // While a search row is open the move is refused: that money is the old provider's. It is never settled at 0.
  const id = withDb(r, (store) => {
    // Claimed before the pause, as a real row would have been.
    store.delControl('search_paused');
    const c = ledgerOf(r, store, FAKE_SEARCH_KEY).claimSearch({ eventKey: 'E1' });
    assert.equal(c.ok, true, JSON.stringify(c));
    store.setControl('search_paused', 'key_limit', 'ledger');
    return c.id;
  });
  assert.deepEqual(searchRows(r).map((x) => x.status), ['held'], 'positive control: a row of a run that is gone');
  const open = await clo(r, ENABLE_PX);
  assert.equal(open.code, 1);
  assert.match(open.err, /还有预留中或未结算的搜索记录，它们属于旧的搜索接口。先 clo budget accept-unsettled（按预留额结清），再换。/);
  assert.equal(readFileSync(join(r, 'config.json'), 'utf8'), before);
  assert.equal(control(r, 'search_enabled'), SONAR);
  assert.equal(control(r, 'search_paused'), 'key_limit', 'nothing was cleared');
  assert.equal(control(r, 'search_last_provider'), null);
  assert.deepEqual(searchRows(r).map((x) => [x.status, x.actual]), [['unsettled', null]], 'no process runs, so the held row became unsettled; it was not settled');
  const accepted = await clo(r, ['budget', 'accept-unsettled']);
  assert.equal(accepted.code, 0);
  const row = searchRows(r)[0];
  assert.deepEqual([row.status, row.actual], ['settled', row.held], 'settled at its hold by the owner');
  assert.ok(row.held > 0 && id);

  const ok = await clo(r, ENABLE_PX);
  assert.equal(ok.code, 0, `${ok.out}${ok.err}`);
  const cfg = cfgOf(r);
  assert.equal(cfg.searchProvider, PX);
  assert.equal(cfg.acks.search.provider, PX);
  assert.equal(cfg.acks.d3, '', 'D3 is cleared');
  assert.ok(Object.values(cfg.qq.groups).every((g) => g.noticeGiven === false), 'every group has to be told again');
  assert.equal(control(r, 'search_enabled'), PX);
  assert.equal(control(r, 'search_last_provider'), PX);
  assert.equal(control(r, 'search_paused'), null, 'the Sonar pause went with the provider');
  assert.equal(control(r, 'search_key_last_read'), null, 'and its last read');
  assert.deepEqual(changesOf(r).map((c) => [c.state, c.model]), [['on', 'perplexity/sonar-pro'], ['switch', 'perplexity-search-api']]);
  assert.equal(effectiveOf(r).search.provider, PX);
  assert.match(ok.out, /搜索接口从 openrouter-sonar 换成了 perplexity-search/);
  assert.match(ok.out, /旧搜索接口留下的搜索暂停、读数记录和失败计数已清除/);

  // And back: the rollback path. A pause this provider left (credits) goes the same way.
  withDb(r, (store) => store.setControl('search_paused', 'credits', 'ledger'));
  const back = await clo(r, ENABLE_SONAR);
  assert.equal(back.code, 0, `${back.out}${back.err}`);
  assert.equal(cfgOf(r).searchProvider, SONAR);
  assert.equal(control(r, 'search_paused'), null);
  assert.equal(control(r, 'search_last_provider'), SONAR);
  assert.equal(effectiveOf(r).search.provider, SONAR);
  assert.equal(effectiveOf(r).search.model, 'perplexity/sonar-pro');
  assert.equal(changesOf(r).at(-1).state, 'switch');
});

test('a disable in between does not keep the old provider\'s pause alive: the next enable of the other provider clears it', async () => {
  const cfg0 = ready();
  cfg0.budget.searchKeyDailyLimitUsd = 0.5;
  const r = root('pplx-disable-between', cfg0);
  await lockSonar(r);
  await lockPx(r);
  assert.equal((await clo(r, ENABLE_SONAR)).code, 0);
  withDb(r, (store) => store.setControl('search_paused', 'key_limit', 'ledger'));
  // Disable clears nothing (it runs in live and beside a process too).
  const offSonar = await clo(r, ['search', 'disable']);
  assert.equal(offSonar.code, 0);
  assert.match(offSonar.out, /（少了搜索模型和一个接收方）/, 'control: Sonar had a search model');
  assert.equal(control(r, 'search_paused'), 'key_limit', 'positive control: disable left the pause');
  // Enabling the same provider again keeps it: that pause is still about this provider's Key.
  assert.equal((await clo(r, ENABLE_SONAR)).code, 0);
  assert.equal(control(r, 'search_paused'), 'key_limit', 'the same provider: kept');
  assert.equal((await clo(r, ['search', 'disable'])).code, 0);
  // The other provider: gone.
  const ok = await clo(r, ENABLE_PX);
  assert.equal(ok.code, 0, `${ok.out}${ok.err}`);
  assert.equal(control(r, 'search_paused'), null);
  assert.deepEqual(changesOf(r).map((c) => c.state), ['on', 'off', 'on', 'off', 'on'], 'after a disable it is an enable, not a switch');
  assert.equal(changesOf(r).at(-1).model, 'perplexity-search-api');
  // Off again: the history names what was turned off, and the owner is not told a search model went away.
  const offPx = await clo(r, ['search', 'disable']);
  assert.equal(offPx.code, 0);
  assert.match(offPx.out, /（少了一个接收方：Perplexity 的搜索接口，对方不调用模型）/);
  assert.doesNotMatch(offPx.out, /少了搜索模型/);
  assert.deepEqual([changesOf(r).at(-1).state, changesOf(r).at(-1).model], ['off', 'perplexity-search-api']);
});

test('ack search-cap: refusals record nothing; the declaration is bound to the Key in .env and never says search is usable', async () => {
  const r = await enabledPx('pplx-ack');
  const before = readFileSync(join(r, 'config.json'), 'utf8');
  const refusals = [
    [['ack', 'search-cap'], /缺少搜索接口名称/],
    [['ack', 'search-cap', 'brave', '--usd', '20', '--prepaid-no-reload'], /没有叫 brave 的搜索接口/],
    [['ack', 'search-cap', SONAR, '--usd', '20', '--prepaid-no-reload'], /搜索 Key 自己的每日限额.*不用声明/],
    [['ack', 'search-cap', PX, '--usd', '20'], /prepaid_no_reload/],
    [['ack', 'search-cap', PX, '--prepaid-no-reload'], /usd/],
    [['ack', 'search-cap', PX, '--usd', '0', '--prepaid-no-reload'], /usd/],
    [['ack', 'search-cap', PX, '--usd', 'abc', '--prepaid-no-reload'], /usd/],
    [['ack', 'search-cap', PX, '--usd', '100', '--prepaid-no-reload'], /超过本地日预算的 31 倍.*--confirm/],
  ];
  for (const [argv, why] of refusals) {
    const res = await clo(r, argv);
    assert.equal(res.code, 1, argv.join(' '));
    assert.match(res.err, why, argv.join(' '));
  }
  // The Key must be there and must be no other Key in .env: names are printed, values never.
  writeEnv(r, { ...ENV_BASE, CLO_SEARCH_PERPLEXITY_API_KEY: '' });
  assert.match((await clo(r, ACK_PX)).err, /\.env 里没有 CLO_SEARCH_PERPLEXITY_API_KEY/);
  const SHARED = 'pplx-FAKE-SHARED-VALUE-FOR-TEST';
  for (const name of ['CLO_CHAT_API_KEY', 'CLO_SEARCH_API_KEY', 'CLO_ANTHROPIC_API_KEY', 'CLO_TEST_API_KEY', 'CLO_TEST_ANTHROPIC_API_KEY', 'CLO_TEST_PERPLEXITY_API_KEY']) {
    writeEnv(r, { ...ENV_BASE, [name]: SHARED, CLO_SEARCH_PERPLEXITY_API_KEY: SHARED });
    const res = await clo(r, ACK_PX);
    assert.equal(res.code, 1, name);
    assert.match(res.err, new RegExp(`CLO_SEARCH_PERPLEXITY_API_KEY 和 ${name} 是同一个 Key`), name);
    assert.ok(!`${res.out}${res.err}`.includes(SHARED), 'names only');
  }
  writeEnv(r, { ...ENV_BASE, CLO_TEST_PERPLEXITY_API_KEY: FAKE_PERPLEXITY_PROBE_KEY });
  // Never in live, never beside a process.
  writeCfg(r, { ...cfgOf(r), mode: 'live' });
  assert.match((await clo(r, ACK_PX)).err, /live 下不能声明搜索的硬上限/);
  writeFileSync(join(r, 'config.json'), before);
  withDb(r, (store) => store.setControl(CONSUMER_LEASE_KEY, `${process.pid}:test`, 'bot'));
  assert.match((await clo(r, ACK_PX)).err, /先 clo stop/);
  withDb(r, (store) => store.delControl(CONSUMER_LEASE_KEY));
  assert.equal(readFileSync(join(r, 'config.json'), 'utf8'), before, 'the refusals wrote nothing');
  assert.equal(control(r, searchCapControlKey(PX)), null, 'and bound nothing');

  // A cap pause from an earlier run is lifted by the declaration, and only by it.
  withDb(r, (store) => store.setControl(searchCapPauseKey(PX), 'search_hard_cap', 'start'));
  const ok = await clo(r, ACK_PX);
  assert.equal(ok.code, 0, `${ok.out}${ok.err}`);
  const ack = cfgOf(r).acks.searchCap[PX];
  assert.deepEqual(ack, { kind: 'prepaid_balance', usd: 20, prepaidNoReload: true, at: ack.at });
  assert.deepEqual(effectiveOf(r).search.hardCap, ack, 'the bot re-checks the same declaration at start');
  assert.equal(control(r, searchCapControlKey(PX)), withDb(r, (store) => store.key(FAKE_PERPLEXITY_KEY)), 'bound to the fingerprint of the Key in .env');
  assert.notEqual(control(r, searchCapControlKey(PX)), FAKE_PERPLEXITY_KEY, 'never the Key itself');
  assert.equal(control(r, searchCapPauseKey(PX)), null);
  assert.ok(!`${ok.out}${ok.err}`.includes(FAKE_PERPLEXITY_KEY), 'the Key is never printed');
  assert.match(ok.out, /预付余额 \$20，自动充值已关闭。声明绑定 \.env 里现在这个 CLO_SEARCH_PERPLEXITY_API_KEY/);
  assert.match(ok.out, /这只是你本人的声明（声明当天的余额，不是读数），程序读不到余额也核实不了。余额是整个 Perplexity 项目共用的，同一项目下的其他 Key（包括探测 Key）也会花它。出错时最多可能把余额花完。充值后要按新的余额重新声明。打开了自动充值，这个声明就不成立了，余额不再是上限：关掉自动充值再声明，否则不要用这个搜索接口。/);
  assert.doesNotMatch(ok.out, /充值或打开自动充值后要重新/, 'auto-reload is not a state a declaration can cover');
  assert.doesNotMatch(ok.out, /可以搜索|可以 live|已核实/, 'it does not say search is usable or anything was verified');
  // The rules are recorded in this build (2026-12-05); the declaration is still what search_hard_cap checks.
  assert.equal(SEARCH_RULES_RECORDED[PX], true);
  // Above 31 days of the local budget it wants --confirm, and then takes it.
  const high = await clo(r, ['ack', 'search-cap', PX, '--usd', '100', '--prepaid-no-reload', '--confirm']);
  assert.equal(high.code, 0, `${high.out}${high.err}`);
  assert.equal(cfgOf(r).acks.searchCap[PX].usd, 100);
});

test('mode live on perplexity-search: search_hard_cap refuses without the declaration or with it bound to another Key; with it in place no search check refuses; the Key goes nowhere', async () => {
  const r = await enabledPx('pplx-live');
  // Told and decided again, so those do not stand in the way and the chat Key is read (the control for "no request").
  // A D3 is recorded only for a settled set (d3Records.js): the models are locked first.
  const p = fakeProvider();
  assert.equal((await clo(r, ['model', 'refresh'], { fetch: p.fetch })).code, 0);
  const told = cfgOf(r);
  for (const g of Object.values(told.qq.groups)) g.noticeGiven = true;
  writeCfg(r, told);
  assert.equal((await clo(r, ['ack', 'd3', 'again'])).code, 0);
  const first = await clo(r, ['mode', 'live'], { fetch: p.fetch });
  assert.equal(first.code, 1);
  assert.doesNotMatch(first.out, /search_rules：/, 'its rules are recorded in this build');
  assert.match(first.out, /search_hard_cap：.*clo ack search-cap perplexity-search --usd <余额> --prepaid-no-reload/);
  assert.match(first.out, /search_process_key：.*CLO_SEARCH_PERPLEXITY_API_KEY/);
  assert.doesNotMatch(first.out, /search_key_limit：|search_lock：|search_ack：|search_key：/, 'no Key-limit check on this provider; the lock, the record and the Key are fine');
  assert.doesNotMatch(first.out, /d3：|notice：/);
  assert.equal(cfgOf(r).mode, 'dry-run');
  // With the cap declared and the running process recorded as holding this Key, no search check refuses; live is still
  // refused here by checks that have nothing to do with search (no process heartbeat in this test root).
  assert.equal((await clo(r, ACK_PX)).code, 0);
  withDb(r, (store) => store.setControl('search_key', store.key(FAKE_PERPLEXITY_KEY), 'start'));
  const second = await clo(r, ['mode', 'live'], { fetch: p.fetch });
  assert.equal(second.code, 1);
  assert.match(second.out, /heartbeat：/, 'live is refused on a check outside search');
  assert.doesNotMatch(second.out, /search_[a-z_]+：/, 'positive control: the declaration and the process Key satisfy their checks, and the rules are recorded');
  assert.equal(cfgOf(r).mode, 'dry-run');
  assert.equal(effectiveOf(r).mode, 'dry-run');
  // A Key that is not the attested one fails search_hard_cap again.
  writeEnv(r, { ...ENV_BASE, CLO_SEARCH_PERPLEXITY_API_KEY: `${FAKE_PERPLEXITY_KEY}-OTHER` });
  const changed = await clo(r, ['mode', 'live'], { fetch: p.fetch });
  assert.match(changed.out, /search_hard_cap：/);
  assert.doesNotMatch(changed.out, /search_rules：/);
  // The declaration removed (as a hand edit would): search_hard_cap again.
  writeEnv(r);
  const undeclared = cfgOf(r);
  delete undeclared.acks.searchCap;
  writeCfg(r, undeclared);
  const missing = await clo(r, ['mode', 'live'], { fetch: p.fetch });
  assert.equal(missing.code, 1);
  assert.match(missing.out, /search_hard_cap：/);
  assert.equal(cfgOf(r).mode, 'dry-run');
  assert.equal((await clo(r, ACK_PX)).code, 0);
  const back = await clo(r, ['mode', 'live'], { fetch: p.fetch });
  assert.doesNotMatch(back.out, /search_[a-z_]+：/, 'positive control: declared again, no search check refuses');
  // Nothing went out with either search Key, to any path; the chat Key's read did happen.
  assert.ok(p.calls.some((c) => c.url.endsWith('/key') && c.auth === `Bearer ${FAKE_KEY}`), 'positive control: the chat Key was read');
  for (const c of p.calls) {
    assert.ok(!String(c.auth).includes('pplx-'), `a Perplexity Key left: ${c.url}`);
    assert.ok(!c.url.includes('/search'), c.url);
    assert.ok(!c.url.startsWith(PX_BASE), c.url);
  }
  assert.ok(!`${first.out}${second.out}${changed.out}${missing.out}${back.out}`.includes(FAKE_PERPLEXITY_KEY));
  // A config hand-edited to live is refused by apply: only clo mode live turns live on, after its checks.
  writeEnv(r);
  writeCfg(r, { ...cfgOf(r), mode: 'live' });
  const hand = await clo(r, ['apply']);
  assert.equal(hand.code, 1);
  assert.match(hand.err, /live 只能由 clo mode live 开启/);
  assert.equal(effectiveOf(r).mode, 'dry-run');

  // Sonar is still allowed: on the same install moved back, search_rules is not among the refusals.
  writeCfg(r, { ...cfgOf(r), mode: 'dry-run', budget: { ...cfgOf(r).budget, searchKeyDailyLimitUsd: 0.5 } });
  await lockSonar(r);
  assert.equal((await clo(r, ENABLE_SONAR)).code, 0);
  const sonar = await clo(r, ['mode', 'live'], { fetch: withSonar().fetch });
  assert.equal(sonar.code, 1, 'D3 and the notices were cleared by the switch');
  assert.doesNotMatch(sonar.out, /search_rules：|search_hard_cap：/, 'openrouter-sonar keeps its recorded rules and its own cap check');
  assert.match(sonar.out, /search_key_limit：/);
});

test('gatherLiveFacts on perplexity-search makes no read with injected rules either, and tells the attested Key from another', async () => {
  const r = await enabledPx('pplx-facts');
  // A D3 counts only as the record of the settled set in use (models locked too): written the way the console writes
  // it (a hand edit never counts).
  const locked = await clo(r, ['model', 'refresh', '--qq-platform-notified'], { fetch: fakeProvider().fetch });
  assert.equal(locked.code, 0, `${locked.out}${locked.err}`);
  const acked = await clo(r, ['ack', 'd3', 'again']);
  assert.equal(acked.code, 0, `${acked.out}${acked.err}`);
  assert.equal((await clo(r, ACK_PX)).code, 0);
  withDb(r, (store) => store.setControl('search_key', store.key(FAKE_PERPLEXITY_KEY), 'start'));
  const quiet = { write: () => {} };
  const factsWith = async (rules) => {
    const p = fakeProvider();
    const facts = await gatherLiveFacts(makeContext({ env: testEnv(r), fetch: p.fetch, stdout: quiet, stderr: quiet }), cfgOf(r), { searchRules: rules });
    return { facts, calls: p.calls };
  };
  for (const rules of [() => true, () => false]) {
    const { facts, calls } = await factsWith(rules);
    assert.equal(facts.searchKeyRead, 'unsupported');
    assert.equal(facts.searchKey, null);
    assert.equal(facts.searchCapKeyMatches, true);
    assert.equal(facts.searchLocked, true);
    assert.equal(facts.searchHoldMicros, 5000, 'one request at the locked price');
    assert.equal(facts.searchKeyOk, true);
    assert.equal(facts.searchAckMatches, true);
    assert.equal(facts.searchProcessKeyMatches, true);
    assert.ok(calls.some((c) => c.auth === `Bearer ${FAKE_KEY}`), 'positive control: the chat Key read was recorded');
    assert.ok(calls.every((c) => !String(c.auth).includes('pplx-')), 'no request carried the Perplexity Key');
  }
  // On this build's own rules (recorded since 2026-12-05) the search checks pass; injected as not recorded, search_rules
  // refuses, so the gate still bites for a provider whose rules are not recorded.
  const { facts } = await factsWith(() => true);
  const real = livePreconditions(cfgOf(r), facts);
  assert.ok(!real.failed.some((c) => c.startsWith('search_')), real.failed.join(','));
  const unrecorded = livePreconditions(cfgOf(r), facts, { searchRules: () => false });
  assert.deepEqual(unrecorded.failed.filter((c) => c.startsWith('search_')), ['search_rules']);
  // Another Key in .env: not the attested one, and not the one the process holds.
  writeEnv(r, { ...ENV_BASE, CLO_SEARCH_PERPLEXITY_API_KEY: `${FAKE_PERPLEXITY_KEY}-OTHER` });
  const other = (await factsWith(() => true)).facts;
  assert.equal(other.searchCapKeyMatches, false);
  assert.equal(other.searchProcessKeyMatches, false);
  assert.ok(livePreconditions(cfgOf(r), other, { searchRules: () => true }).failed.includes('search_hard_cap'));
  // The same value as the probe's Key: not a Key of its own.
  writeEnv(r, { ...ENV_BASE, CLO_TEST_PERPLEXITY_API_KEY: FAKE_PERPLEXITY_KEY });
  assert.equal((await factsWith(() => true)).facts.searchKeyOk, false);
  // A declared balance below one hold does not cover it.
  writeEnv(r);
  const low = cfgOf(r);
  low.acks.searchCap[PX].usd = 0.004;
  assert.ok(livePreconditions(low, (await factsWith(() => true)).facts, { searchRules: () => true }).failed.includes('search_hard_cap'));
});

test('budget, status and show say the spend is a local count that cannot be reconciled and that a fault could spend the balance', async () => {
  const r = await enabledPx('pplx-budget');
  // Before the declaration.
  let budget = await clo(r, ['budget', 'show']);
  assert.equal(budget.code, 0, budget.err);
  assert.match(budget.out, /搜索（perplexity-search）：今日 0\/20 次，搜索花费（本地计数） \$0\.0000 \/ 全部到 \$2\.10 停。搜索暂停：否/);
  assert.match(budget.out, /硬上限：还没有声明（clo ack search-cap）/);
  assert.equal((await clo(r, ACK_PX)).code, 0);
  budget = await clo(r, ['budget', 'show']);
  assert.match(budget.out, /硬上限：你声明的预付余额 \$20（声明时的数，不是现在的余额）。Perplexity 没有按 Key 的限额，也读不到用量：搜索花费只是本地计数，没法对账；每次按手抄的锁定价 \$0\.005 计，Perplexity 改价的话会少算，直到重新核对价格表；出错时最多可能把余额花完。/);
  assert.doesNotMatch(budget.out, /undefined|搜索 Key 日限额|最近一次读到的当日用量/, 'no Key-limit or last-read line, and nothing unset printed');
  assert.match(budget.out, /现在用的搜索接口：perplexity-search/);
  let status = await clo(r, ['status']);
  assert.match(status.out, /搜索：打开（perplexity-search，0 个群）；今日 0\/20 次，搜索花费（本地计数） \$0\.0000.*搜索暂停：否；硬上限：你声明的预付余额 \$20（声明时的数，不是现在的余额）。这个接口没有按 Key 的限额，也读不到用量：搜索花费只是本地计数，按手抄的锁定价计，没法对账，出错时最多可能把余额花完/);
  assert.doesNotMatch(status.out, /undefined|搜索 Key 日限额/);
  const json = JSON.parse((await clo(r, ['status', '--json'])).out);
  assert.deepEqual([json.search.provider, json.search.attested, json.search.capUsd, json.search.capPaused], [PX, true, 20, null]);

  // A settled search shows in the count and the spend.
  withDb(r, (store) => {
    const ledger = ledgerOf(r, store);
    const c = ledger.claimSearch({ eventKey: 'E1' });
    assert.equal(c.ok, true, JSON.stringify(c));
    ledger.settleSearch(c.id, { actualMicros: 5000, source: 'computed' });
  });
  assert.match((await clo(r, ['budget', 'show'])).out, /今日 1\/20 次，搜索花费（本地计数） \$0\.0050/);
  assert.deepEqual(searchRows(r).map((x) => x.model), ['perplexity-search-api']);

  // credits and key_rejected: only the owner clears them, with what to check first.
  assert.match((await clo(r, ['budget', 'clear-search-pause'])).out, /现在没有搜索暂停/);
  for (const [reason, note] of [['credits', /充值之后解除才有用/], ['key_rejected', /余额用完也可能表现为 401（没有核实过）/]]) {
    withDb(r, (store) => store.setControl('search_paused', reason, 'ledger'));
    assert.match((await clo(r, ['budget', 'show'])).out, new RegExp(`搜索暂停：${reason}`));
    assert.match((await clo(r, ['status'])).out, new RegExp(`搜索暂停：${reason}`));
    const lifted = await clo(r, ['budget', 'clear-search-pause']);
    assert.equal(lifted.code, 0, reason);
    assert.match(lifted.out, new RegExp(`已解除搜索暂停 ${reason}`));
    assert.match(lifted.out, note);
    assert.equal(control(r, 'search_paused'), null);
  }

  // The cap pause: shown, named, and no budget command lifts it; a new declaration does.
  withDb(r, (store) => store.setControl(searchCapPauseKey(PX), 'search_hard_cap', 'request'));
  budget = await clo(r, ['budget', 'show']);
  assert.match(budget.out, /搜索暂停：search_cap_paused（search_hard_cap）/);
  assert.match(budget.out, /搜索的硬上限声明没有通过核对（search_hard_cap），搜索已暂停，回答照常。只有在 dry-run、进程停止时重新 clo ack search-cap perplexity-search 才解除。/);
  status = await clo(r, ['status']);
  assert.match(status.out, /搜索暂停：search_cap_paused/);
  assert.match(status.out, /搜索硬上限未核实：perplexity-search 的搜索已暂停（search_hard_cap），回答照常，只是不搜索。.*重新 clo ack search-cap perplexity-search 才解除/);
  const kept = await clo(r, ['budget', 'clear-search-pause']);
  assert.equal(kept.code, 1);
  assert.match(kept.out, /只有在 dry-run、进程停止时重新 clo ack search-cap perplexity-search 才解除/);
  assert.equal(control(r, searchCapPauseKey(PX)), 'search_hard_cap');
  assert.equal((await clo(r, ['budget', 'accept-unsettled'])).code, 0);
  assert.equal(control(r, searchCapPauseKey(PX)), 'search_hard_cap', 'nor does accept-unsettled');
  assert.equal(control(r, 'paid_paused'), null, 'and it never was a paid pause');
  assert.equal((await clo(r, ACK_PX)).code, 0);
  assert.equal(control(r, searchCapPauseKey(PX)), null, 'positive control: the declaration lifts it');
  assert.doesNotMatch((await clo(r, ['status'])).out, /搜索硬上限未核实/);

  // search_rules: the declaration is fine, the build has not recorded the rules. This build records them for every
  // provider, so the pause is planted here as one left by a build that did not (or by a provider added later). No text
  // calls it an unverified cap or says a new declaration lifts it; each says what does (moving back to openrouter-sonar).
  withDb(r, (store) => store.setControl(searchCapPauseKey(PX), 'search_rules', 'request'));
  budget = await clo(r, ['budget', 'show']);
  assert.match(budget.out, /搜索暂停：search_cap_paused（search_rules）/);
  assert.match(budget.out, /perplexity-search 的搜索在 live 下暂停（search_rules），回答照常。这个搜索接口进入 live 的项目规则在这个版本里没有记录，live 下不搜索；声明本身没有问题，重新声明也不会让它在 live 里搜索。要 live 里搜索，换回 openrouter-sonar。/);
  status = await clo(r, ['status']);
  assert.match(status.out, /搜索在 live 下暂停：perplexity-search 的搜索已暂停（search_rules）[^\n]*重新声明也不会让它在 live 里搜索。要 live 里搜索，换回 openrouter-sonar。/);
  const rulesKept = await clo(r, ['budget', 'clear-search-pause']);
  assert.equal(rulesKept.code, 1);
  assert.match(rulesKept.out, /重新声明也不会让它在 live 里搜索/);
  for (const out of [budget.out, status.out, rulesKept.out]) {
    assert.doesNotMatch(out, /搜索硬上限未核实|声明没有通过核对|才解除/, 'no cap wording for search_rules');
  }
  withDb(r, (store) => store.delControl(searchCapPauseKey(PX)));

  // show: the provider, the per-request price, the Key by name, the cap and which Key it is bound to, the recipient.
  const show = await clo(r, ['search', 'show']);
  assert.equal(show.code, 0, show.err);
  assert.match(show.out, /搜索：开（perplexity-search，Perplexity Search API，对方不调用模型）/);
  assert.match(show.out, /价格：已锁定，每次请求 \$0\.005（手抄的价格表，没有用真实请求核对过）。单次预留 \$0\.0050。/);
  assert.match(show.out, /搜索 Key：\.env 的 CLO_SEARCH_PERPLEXITY_API_KEY，已填。/);
  assert.match(show.out, /硬上限：你声明的预付余额 \$20，自动充值关闭/);
  assert.match(show.out, /硬上限声明绑定的 Key：就是 \.env 里现在这个/);
  assert.match(show.out, /检索词发给 Perplexity（直连，不经过 OpenRouter）/);
  assert.match(show.out, /这个搜索接口可以进入 live（用户定的，2026-12-05）[^\n]*可洛进程只在测试群里用它跑过一次（2026-12-09，一次样本），真实群没有跑过/);
  assert.doesNotMatch(show.out, /还没有用它发过真实请求/, 'the old status is gone (the enable test above has the positive control)');
  assert.doesNotMatch(show.out, /只做了离线实现|会拒绝（search_rules）/);
  assert.doesNotMatch(show.out, /undefined|模型 perplexity|输入 \$|budget\.searchKeyDailyLimitUsd/, 'no token prices, no model, no Key limit');
  assert.ok(!show.out.includes(FAKE_PERPLEXITY_KEY));
  writeEnv(r, { ...ENV_BASE, CLO_SEARCH_PERPLEXITY_API_KEY: `${FAKE_PERPLEXITY_KEY}-OTHER` });
  assert.match((await clo(r, ['search', 'show'])).out, /硬上限声明绑定的 Key：不是 \.env 里现在这个，要重新声明/);
  writeEnv(r, { ...ENV_BASE, CLO_SEARCH_PERPLEXITY_API_KEY: FAKE_SEARCH_KEY });
  assert.match((await clo(r, ['search', 'show'])).out, /已填，但和 CLO_SEARCH_API_KEY 是同一个，不能用/);
  // The other provider's lines on request, and the Sonar wording is as it was.
  writeEnv(r);
  const other = await clo(r, ['search', 'show', '--provider', SONAR]);
  assert.match(other.out, /下面是 openrouter-sonar 的情况，它现在没在用/);
  assert.match(other.out, /CLO_SEARCH_API_KEY，已填。/);
  assert.match(other.out, /检索词发给 OpenRouter 和 Perplexity/);
  // A Sonar search Key equal to another Key is named by that Key's name, not called the chat or probe Key.
  writeEnv(r, { ...ENV_BASE, CLO_SEARCH_API_KEY: FAKE_PERPLEXITY_KEY });
  const clash = await clo(r, ['search', 'show', '--provider', SONAR]);
  assert.match(clash.out, /CLO_SEARCH_API_KEY，已填，但和 CLO_SEARCH_PERPLEXITY_API_KEY 是同一个，不能用/);
  assert.doesNotMatch(clash.out, /对话 Key 或探测 Key/);
  assert.ok(!clash.out.includes(FAKE_PERPLEXITY_KEY));
  writeEnv(r);
});

test('doctor: search_config follows the search provider; group set --search names the recipient of the provider in use', async () => {
  const r = root('pplx-doctor');
  writePriceBook(r, TEST_PERPLEXITY_BOOK(), PX);
  const check = async () => JSON.parse((await clo(r, ['doctor', '--config-only', '--json'])).out).checks.find((c) => c.id === 'search_config');
  assert.equal((await clo(r, ['apply'])).code, 0);
  assert.equal((await check()).detail, '搜索关闭', 'control: off');
  await lockPx(r);
  assert.equal((await clo(r, ENABLE_PX)).code, 0);
  const on = await check();
  assert.equal(on.ok, true, on.detail);
  assert.equal(on.detail, '搜索打开（perplexity-search）');
  // An effective file left on the other provider is caught.
  const effFile = join(r, '.runtime', 'clo', 'effective.json');
  const eff = readJson(effFile);
  writeFileSync(effFile, JSON.stringify({ ...eff, search: { ...eff.search, provider: SONAR, model: 'perplexity/sonar-pro', baseUrl: 'http://127.0.0.1:9/api/v1', maxTokens: 600, price: null } }, null, 2));
  const stale = await check();
  assert.equal(stale.ok, false);
  assert.match(stale.detail, /effective\.json 的搜索接口与 config\.json 不一致/);
  assert.equal((await clo(r, ['apply'])).code, 0);
  assert.equal((await check()).ok, true, 'positive control: apply puts it right');
  const set = await clo(r, ['group', 'set', '测试群', '--search', 'on']);
  assert.equal(set.code, 0, `${set.out}${set.err}`);
  assert.match(set.out, /检索词发给 Perplexity（直连，不经过 OpenRouter）/);
  assert.doesNotMatch(set.out, /OpenRouter 和 Perplexity/);
});
