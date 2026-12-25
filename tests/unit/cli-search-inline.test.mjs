// The console on the inline search, anthropic-web-search (docs/search-contract.md, "Inline search"): the price lock from
// the hand-entered book, enabling it only on the direct Anthropic chat provider as a model change, and what show says.
// In-process against a temp root: no network (the default fetch throws), no real .env. Offline only: nothing here has
// run against the real web search tool. Every refusal has its accepted control in the same test.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import {
  APP_ID, clo, configOf, dbOf, effectiveOf, enabledConfig, FAKE_KEY, FAKE_SECRET, makeRoot, readJson, recordProvider, withDb, withProviders, writePriceBook,
} from './_cli-helper.mjs';
import { livePreconditions } from '../../src/clo-plugin/lib/core/config.js';
import { SEARCH_RULES_RECORDED } from '../../src/clo-plugin/lib/core/providers/searchRegistry.js';
import { FAKE_ANTHROPIC_KEY } from '../harness/fake-keys.mjs';

const IN = 'anthropic-web-search';
const GROUP_ID = 'FAKEGROUPOPENID000AAA';
const BOOK = () => ({ checkedOn: '2000-01-01', source: 'test fixture', unverified: [], requestUsd: 0.01 });
const roots = [];
after(() => roots.forEach((r) => r.cleanup()));

function root(label, { active = 'anthropic' } = {}) {
  const cfg = withProviders(enabledConfig(), { active, anthropicBaseUrl: active === 'anthropic' ? 'http://127.0.0.1:9' : undefined });
  cfg.runtime = 'own';
  cfg.qq.groups[GROUP_ID].noticeGiven = true;
  cfg.acks = { ...cfg.acks, q0Recorded: true, identityConfirmedAppId: APP_ID };
  const r = makeRoot(label, cfg);
  roots.push(r);
  mkdirSync(dirname(dbOf(r.root)), { recursive: true });
  writeFileSync(join(r.root, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nCLO_CHAT_API_KEY=${FAKE_KEY}\nCLO_ANTHROPIC_API_KEY=${FAKE_ANTHROPIC_KEY}\n`, { mode: 0o600 });
  recordProvider(r.root);
  return r.root;
}
const locksOf = (r) => readJson(join(r, 'versions.lock.json')).models?.locks ?? {};
const changesOf = (r) => readJson(join(r, 'versions.lock.json')).models?.changes ?? [];
const ENABLE = ['search', 'enable', '--provider', IN, '--confirm', '--qq-platform-notified'];

test('search lock --provider anthropic-web-search: from the hand-entered book, no network, its own lock; the hold needs the primary price', async () => {
  const r = root('inline-lock');
  const none = await clo(r, ['search', 'lock', '--provider', IN, '--confirm-price']);
  assert.equal(none.code, 1);
  assert.match(none.err, /no price book/);
  writePriceBook(r, BOOK(), IN);
  const first = await clo(r, ['search', 'lock', '--provider', IN]);
  assert.equal(first.code, 1);
  assert.match(first.err, /a first lock needs --confirm-price/);
  const ok = await clo(r, ['search', 'lock', '--provider', IN, '--confirm-price']);
  assert.equal(ok.code, 0, `${ok.out}${ok.err}`);
  assert.deepEqual(locksOf(r).searchAnthropic, { id: 'anthropic-web-search', price: { requestUsd: 0.01 } });
  assert.deepEqual(changesOf(r), [], 'a price lock is not a model change');
  assert.match(ok.out, /每次搜索 \$0\.01，另加搜到的内容按主模型的输入价计的 token/);
  assert.match(ok.out, /归 Anthropic 工作区的月度上限管/);
  assert.match(ok.out, /搜索现在没有打开/);
  // The chat models locked: the hold is the fee plus the result tokens at the primary's input price ($4/M), x1.1.
  writePriceBook(r);
  assert.equal((await clo(r, ['model', 'lock', '--provider', 'anthropic', '--confirm-price'])).code, 0);
  assert.equal((await clo(r, ['apply'])).code, 0);
  const again = await clo(r, ['search', 'lock', '--provider', IN]);
  assert.equal(again.code, 0, 'control: the same price relocks without the flag');
  assert.match(again.out, /单次搜索预留：\$0\.0990/, '(0.01 + 20000 x 4/1e6) x 1.1');
});

test('search enable --provider anthropic-web-search: refused on OpenRouter chat; on Anthropic a model change that clears notices and D3 and needs no search Key', async () => {
  const or = root('inline-or', { active: 'openrouter' });
  writePriceBook(or, BOOK(), IN);
  assert.equal((await clo(or, ['search', 'lock', '--provider', IN, '--confirm-price'])).code, 0);
  const refused = await clo(or, ENABLE);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /Anthropic/);
  assert.equal(configOf(or).searchProvider ?? 'none', 'none', 'nothing written');

  const r = root('inline-enable');
  const noConfirm = await clo(r, ['search', 'enable', '--provider', IN]);
  assert.equal(noConfirm.code, 1);
  assert.match(noConfirm.err, /--confirm/);
  const noLock = await clo(r, ENABLE);
  assert.equal(noLock.code, 1);
  assert.match(noLock.err, /clo search lock --provider anthropic-web-search --confirm-price/);
  writePriceBook(r, BOOK(), IN);
  assert.equal((await clo(r, ['search', 'lock', '--provider', IN, '--confirm-price'])).code, 0);
  const noFlag = await clo(r, ['search', 'enable', '--provider', IN, '--confirm']);
  assert.equal(noFlag.code, 1);
  assert.match(noFlag.err, /--qq-platform-notified/);
  const ok = await clo(r, ENABLE);
  assert.equal(ok.code, 0, `${ok.out}${ok.err}`);
  const cfg = configOf(r);
  assert.equal(cfg.searchProvider, IN);
  assert.equal(cfg.budget.searchKeyDailyLimitUsd, undefined, 'no search Key limit: there is no search Key');
  assert.ok(Object.values(cfg.qq.groups).every((g) => g.noticeGiven === false), 'every group has to be told again');
  assert.equal(withDb(r, (store) => store.getControl('search_enabled')), IN);
  const search = effectiveOf(r).search;
  // The config's own perDay stands (the example writes 20). There is no ceiling on it (user's decision, 2026-12-21).
  assert.deepEqual([search.provider, search.model, search.baseUrl, search.perAnswer, search.perDay], [IN, null, 'http://127.0.0.1:9', cfg.search?.perAnswer ?? 5, cfg.search?.perDay ?? 20]);
  const raised = configOf(r);
  raised.search = { ...raised.search, perDay: 40 };
  writeFileSync(join(r, 'config.json'), JSON.stringify(raised, null, 2));
  assert.equal((await clo(r, ['apply'])).code, 0, '40 a day is allowed: the config decides');
  assert.equal(effectiveOf(r).search.perDay, 40);
  raised.search.perDay = 0;
  writeFileSync(join(r, 'config.json'), JSON.stringify(raised, null, 2));
  assert.equal((await clo(r, ['apply'])).code, 1, 'control: 0 is no count and is refused');
  delete raised.search.perDay;
  writeFileSync(join(r, 'config.json'), JSON.stringify(raised, null, 2));
  assert.equal((await clo(r, ['apply'])).code, 0);
  assert.equal(effectiveOf(r).search.perDay, 20, 'unset, it is 20');
  raised.search.perDay = 20;
  writeFileSync(join(r, 'config.json'), JSON.stringify(raised, null, 2));
  // 5 searches per answer on this provider (user's decision, 2026-12-21); 6 is refused, as 3 is on Sonar.
  raised.search.perAnswer = 5;
  writeFileSync(join(r, 'config.json'), JSON.stringify(raised, null, 2));
  assert.equal((await clo(r, ['apply'])).code, 0, '5 per answer is allowed on this provider');
  assert.equal(effectiveOf(r).search.perAnswer, 5);
  raised.search.perAnswer = 6;
  writeFileSync(join(r, 'config.json'), JSON.stringify(raised, null, 2));
  assert.equal((await clo(r, ['apply'])).code, 1, 'above its per-answer ceiling is refused');
  delete raised.search.perAnswer;
  writeFileSync(join(r, 'config.json'), JSON.stringify(raised, null, 2));
  assert.equal((await clo(r, ['apply'])).code, 0);
  assert.equal(effectiveOf(r).search.perAnswer, 5, 'unset, it is 5 here');
  raised.search.perAnswer = 2;
  writeFileSync(join(r, 'config.json'), JSON.stringify(raised, null, 2));
  assert.equal((await clo(r, ['apply'])).code, 0);
  assert.deepEqual(search.price, { requestUsd: 0.01 });
  assert.match(ok.out, /Anthropic 和它用的搜索服务（是哪家，Anthropic 没有公开）/);
  assert.match(ok.out, /可以进入 live（用户确认了，2026-12-20）/);
  assert.match(ok.out, /已清除每个群的“已告知”/);
  // show: no Key, the chat Key's bill and the workspace cap, the after-the-fact query check, 20 a day.
  const show = await clo(r, ['search', 'show']);
  assert.equal(show.code, 0);
  assert.match(show.out, /搜索 Key：不用/);
  assert.match(show.out, /clo ack hard-cap/);
  assert.match(show.out, /事后检查/);
  assert.match(show.out, /每天（上海日）最多 20 次/);
  const sonarCfg = structuredClone(raised);
  sonarCfg.searchProvider = 'openrouter-sonar';
  sonarCfg.budget.searchKeyDailyLimitUsd = 0.5;
  sonarCfg.acks.search = { provider: 'openrouter-sonar', at: '2000-01-01T00:00:00.000Z' };
  assert.equal((await import('../../src/clo-plugin/lib/core/config.js')).validateBusinessConfig({ ...sonarCfg, search: { ...sonarCfg.search, perAnswer: 2, perDay: 30 } }, { env: {} }).errors.some((e) => e.path === 'search.perDay'), false, 'no ceiling on Sonar\'s calls a day either');
  assert.ok((await import('../../src/clo-plugin/lib/core/config.js')).validateBusinessConfig({ ...sonarCfg, search: { ...sonarCfg.search, perDay: 10, perAnswer: 5 } }, { env: {} }).errors.some((e) => e.path === 'search.perAnswer'), 'control: 5 per answer is above Sonar\'s ceiling of 2');
  assert.match(show.out, /它在测试群里跑过几次（.*），付费探测和真实群没有跑过/);
  // A switch of the chat provider back to OpenRouter with this search on is refused by the config check.
  const back = configOf(r);
  back.activeProvider = 'openrouter';
  writeFileSync(join(r, 'config.json'), JSON.stringify(back, null, 2));
  const apply = await clo(r, ['apply']);
  assert.equal(apply.code, 1, 'the inline search on OpenRouter chat is no valid config');
  assert.match(apply.err, /searchProvider/);
});

test('live on the inline search: its rules are recorded (confirmed by the user), no search Key or cap fact is asked, the chat hard cap stands', () => {
  assert.equal(SEARCH_RULES_RECORDED[IN], true, 'set during the build, confirmed by the user on 2026-12-20');
  const cfg = withProviders(enabledConfig(), { active: 'anthropic' });
  cfg.searchProvider = IN;
  cfg.acks = { ...cfg.acks, search: { provider: IN, at: '2000-01-01T00:00:00.000Z' } };
  const failedOf = (facts) => livePreconditions(cfg, { searchAckMatches: true, searchLocked: true, searchHoldMicros: 99000, searchKeyOk: true, searchProcessKeyMatches: true, ...facts }).failed;
  const failed = failedOf({});
  for (const code of ['search_key_limit', 'search_hard_cap', 'search_rules', 'search_key', 'search_process_key', 'search_ack', 'search_lock']) {
    assert.equal(failed.includes(code), false, code);
  }
  assert.ok(failedOf({ searchLocked: false }).includes('search_lock'), 'control: the lock is still checked');
  assert.ok(failedOf({ searchAckMatches: false }).includes('search_ack'), 'control: and the record');
});
