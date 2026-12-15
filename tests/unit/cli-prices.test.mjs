// clo prices (src/cli/prices.mjs): show and fetch from the console on a stub fetch, the dry run that writes nothing,
// the page file read offline, the prices block of config.json, and the status and doctor lines. No network.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { makeContext } from '../../src/cli/common.mjs';
import { CONFIG_LEVEL, runDoctor } from '../../src/cli/doctor.mjs';
import { PRICE_FETCHED_KEY, PRICE_LAST_KEY } from '../../src/clo-plugin/lib/core/prices.js';
import { validateBusinessConfig } from '../../src/clo-plugin/lib/core/config.js';
import { baseConfig, clo, configOf, dbOf, effectiveOf, makeRoot, NET_GUARD, recordProvider, ROOT, testEnv, withDb, withProviders, writePriceBook } from './_cli-helper.mjs';

const roots = [];
after(() => roots.forEach((r) => r.cleanup()));
const FIX = join(ROOT, 'tests', 'fixtures', 'pricing');
const EXCERPT = readFileSync(join(FIX, 'pricing-excerpt.md'), 'utf8');
const CHANGED = readFileSync(join(FIX, 'pricing-changed.md'), 'utf8');
const MALFORMED = readFileSync(join(FIX, 'pricing-malformed.md'), 'utf8');
const PROJECT_BOOK = JSON.parse(readFileSync(join(ROOT, 'versions.lock.json'), 'utf8')).models.priceBooks.anthropic;
const LOOPBACK = 'http://127.0.0.1:9/pricing.md';

// A stub fetch serving one page at the loopback address, recording every call.
const serve = (body, calls = []) => {
  const fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/markdown' } });
  };
  return { fetch, calls };
};

// An install on the Anthropic kind, locked at the project's hand book, with the fetcher on a loopback address.
async function anthropicRoot(label, prices = { url: LOOPBACK, fetchCron: '17 4 * * *' }) {
  const cfg = withProviders(baseConfig(), { active: 'anthropic', anthropicBaseUrl: 'http://127.0.0.1:9' });
  if (prices) cfg.prices = prices;
  const r = makeRoot(label, cfg);
  roots.push(r);
  recordProvider(r.root);
  writePriceBook(r.root, PROJECT_BOOK);
  const lock = await clo(r.root, ['model', 'lock', '--provider', 'anthropic', '--confirm-price']);
  assert.equal(lock.code, 0, `${lock.out}${lock.err}`);
  return r.root;
}
const rowOf = (root) => withDb(root, (store) => [store.getControl(PRICE_FETCHED_KEY), store.getControl(PRICE_LAST_KEY), store.listAlerts({}).length]);

test('config: prices takes fetchCron ("default", "" or a five-field expression) and, in test mode on loopback only, url', () => {
  const env = { CLO_TEST_ROOT: '/tmp/x' };
  const errorsOf = (prices, e = env) => validateBusinessConfig({ ...baseConfig(), prices }, { env: e }).errors.map((x) => x.path);
  assert.deepEqual(errorsOf(undefined), [], 'control: no block');
  for (const ok of [{ fetchCron: 'default' }, { fetchCron: '' }, { fetchCron: '17 4 * * *' }, { url: LOOPBACK }]) assert.deepEqual(errorsOf(ok), [], JSON.stringify(ok));
  assert.deepEqual(errorsOf({ fetchCron: '*/5 * * * *' }), ['prices.fetchCron']);
  assert.deepEqual(errorsOf({ fetchCron: 'daily' }), ['prices.fetchCron']);
  assert.deepEqual(errorsOf({ other: 1 }), ['prices.other']);
  assert.deepEqual(errorsOf([]), ['prices']);
  assert.deepEqual(errorsOf({ url: 'https://example.com/p.md' }), ['prices.url']);
  assert.ok(errorsOf({ url: LOOPBACK }, {}).includes('prices.url'), 'not outside test mode');
  assert.equal(errorsOf({ fetchCron: '' }, {}).includes('prices.url'), false, 'control: without url');
  const tpl = JSON.parse(readFileSync(join(ROOT, 'config.example.json'), 'utf8'));
  assert.deepEqual(tpl.prices, { fetchCron: 'default' }, 'the template names the default schedule');
});

test('effective: the prices block is written on the Anthropic kind only (control: OpenRouter has none)', async () => {
  const a = await anthropicRoot('eff-a', { fetchCron: '17 4 * * *', url: LOOPBACK });
  assert.deepEqual(effectiveOf(a).prices, { fetchCron: '17 4 * * *', url: LOOPBACK });
  const b = await anthropicRoot('eff-b', null);
  assert.deepEqual(effectiveOf(b).prices, { fetchCron: 'default' });
  const o = makeRoot('eff-o', { ...baseConfig(), prices: { fetchCron: '' } });
  roots.push(o);
  assert.equal((await clo(o.root, ['apply'])).code, 0);
  assert.equal(Object.hasOwn(effectiveOf(o.root), 'prices'), false);
});

test('fetch --dry-run says what would change and writes nothing, not even clo.db rows or an alert (control: fetch writes and alerts)', async () => {
  const r = await anthropicRoot('dry');
  const before = rowOf(r);
  const { fetch, calls } = serve(CHANGED);
  const dry = await clo(r, ['prices', 'fetch', '--dry-run'], { fetch });
  assert.equal(dry.code, 0, dry.err);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, LOOPBACK);
  assert.match(dry.out, /变化 claude-opus-5-5：outputPerM 20 → 22/);
  assert.match(dry.out, /试运行，什么都没写/);
  assert.deepEqual(rowOf(r), before);

  const real = await clo(r, ['prices', 'fetch'], { fetch });
  assert.equal(real.code, 0, real.err);
  assert.match(real.out, /已生效/);
  const [row, last, alerts] = rowOf(r);
  assert.equal(JSON.parse(row).cards['claude-opus-5-5'].outputPerM, 22);
  assert.equal(JSON.parse(last).ok, true);
  assert.equal(alerts, before[2] + 2, 'one price_changed per model');

  const show = await clo(r, ['prices', 'show']);
  assert.match(show.out, /主模型按抓取的价格/);
  assert.match(show.out, /定时抓取：17 4 \* \* \*（上海时间）/);
  assert.match(show.out, /claude-opus-5-5：输入 \$4，输出 \$22/);
  const status = await clo(r, ['status']);
  assert.match(status.out, /价格：主模型按抓取的价格，判定模型按抓取的价格（抓取于 /);
  const json = JSON.parse((await clo(r, ['prices', 'show', '--json'])).out);
  assert.equal(json.roles.primary.source, 'fetched');
});

test('fetch: a bad page keeps the old prices, raises price_fetch_failed and exits 1; doctor warns (control: after a good fetch it does not)', async () => {
  const r = await anthropicRoot('bad');
  const ctx = () => makeContext({ env: testEnv(r, { CLO_TEST_NODE_IMPORT: NET_GUARD }), fetch: () => { throw new Error('no network'); }, stdout: { write() {} }, stderr: { write() {} } });
  const check = () => runDoctor(ctx(), { level: CONFIG_LEVEL }).checks.find((c) => c.id === 'prices');
  assert.match(check().detail, /还没有抓过/);
  assert.equal((await clo(r, ['prices', 'fetch'], { fetch: serve(EXCERPT).fetch })).code, 0);
  assert.equal(check().ok, true, 'control');
  assert.match(check().detail, /按抓取的价格算钱/);
  // A row whose card for the locked primary does not apply (here: none for it) is named, as a warning; a card above
  // $30/M output applies like any other (owner, 2026-12-15).
  const good = rowOf(r)[0];
  const dear = JSON.parse(good);
  dear.cards['claude-opus-5-5'].outputPerM = 55;
  withDb(r, (store) => store.setControl(PRICE_FETCHED_KEY, JSON.stringify(dear), 'test'));
  assert.equal(check().ok, true, 'above $30 still counts the fetched price');
  const gone = JSON.parse(good);
  delete gone.cards['claude-opus-5-5'];
  withDb(r, (store) => store.setControl(PRICE_FETCHED_KEY, JSON.stringify(gone), 'test'));
  assert.match(check().detail, /claude-opus-5-5 按手抄表（锁定价）算钱/);
  withDb(r, (store) => store.setControl(PRICE_FETCHED_KEY, good, 'test'));
  assert.equal(check().ok, true, 'control: the good row again');
  const bad = await clo(r, ['prices', 'fetch'], { fetch: serve(MALFORMED).fetch });
  assert.equal(bad.code, 1);
  assert.match(bad.out, /页面格式和预期不符（parse_bad_cell）/);
  assert.match(bad.out, /保留原来的价格/);
  assert.equal(rowOf(r)[0], good);
  assert.equal(withDb(r, (store) => store.listAlerts({}).filter((a) => a.kind === 'price_fetch_failed').length), 1);
  const c = check();
  assert.equal(c.ok, false);
  assert.equal(c.severity, 'warn');
  assert.match(c.detail, /parse_bad_cell/);
  const status = await clo(r, ['status']);
  assert.match(status.out, /失败（parse_bad_cell），保留原来的价格/);
});

test('fetch: --from-file reads a saved page with --dry-run only; without a dry run it is refused; off Anthropic only a dry run', async () => {
  const r = await anthropicRoot('file');
  const file = join(r, 'page.md');
  writeFileSync(file, EXCERPT);
  const alone = await clo(r, ['prices', 'fetch', '--from-file', file]);
  assert.equal(alone.code, 1);
  assert.match(alone.err, /只能和 --dry-run 一起用/);
  const before = rowOf(r);
  const dry = await clo(r, ['prices', 'fetch', '--dry-run', '--from-file', file]);
  assert.equal(dry.code, 0, dry.err);
  assert.match(dry.out, /读到 8 个型号/);
  assert.match(dry.out, /和现在计费用的价格相同/);
  assert.deepEqual(rowOf(r), before);

  const o = makeRoot('file-or', baseConfig());
  roots.push(o);
  assert.equal((await clo(o.root, ['apply'])).code, 0);
  const refused = await clo(o.root, ['prices', 'fetch']);
  assert.equal(refused.code, 1);
  assert.match(refused.err, /只在模型接口是 Anthropic 时用/);
  const ofile = join(o.root, 'page.md');
  writeFileSync(ofile, EXCERPT);
  const orDry = await clo(o.root, ['prices', 'fetch', '--dry-run', '--from-file', ofile]);
  assert.equal(orDry.code, 0, 'control: a dry run reads it');
  assert.equal(existsSync(dbOf(o.root)), false, 'and creates no clo.db');
  assert.match((await clo(o.root, ['prices', 'show'])).out, /不抓取价格页面/);
});

test('fetch in test mode reads only a loopback prices.url (control: with one it reads)', async () => {
  const r = await anthropicRoot('noloop', { fetchCron: '17 4 * * *' });
  const { fetch, calls } = serve(EXCERPT);
  const res = await clo(r, ['prices', 'fetch'], { fetch });
  assert.equal(res.code, 1);
  assert.match(res.err, /回环地址/);
  assert.equal(calls.length, 0);
  const cfg = configOf(r);
  cfg.prices.url = LOOPBACK;
  writeFileSync(join(r, 'config.json'), JSON.stringify(cfg, null, 2));
  assert.equal((await clo(r, ['apply'])).code, 0);
  assert.equal((await clo(r, ['prices', 'fetch'], { fetch })).code, 0);
  assert.equal(calls.length, 1);
});

test('fetch with prices.fetchCron "" (off) is refused but a dry run works; the overlay is off too (control: with a schedule it applies)', async () => {
  const r = await anthropicRoot('off', { url: LOOPBACK, fetchCron: '' });
  const { fetch, calls } = serve(CHANGED);
  const res = await clo(r, ['prices', 'fetch'], { fetch });
  assert.equal(res.code, 1);
  assert.match(res.err, /价格抓取关着/);
  assert.equal(calls.length, 0);
  assert.equal((await clo(r, ['prices', 'fetch', '--dry-run'], { fetch })).code, 0, 'control: the dry run reads');
  assert.equal(calls.length, 1);
  // A row kept from before the schedule was turned off is not counted.
  const on = await anthropicRoot('off-on');
  assert.equal((await clo(on, ['prices', 'fetch'], { fetch })).code, 0);
  const row = withDb(on, (store) => store.getControl(PRICE_FETCHED_KEY));
  withDb(r, (store) => store.setControl(PRICE_FETCHED_KEY, row, 'test'));
  assert.match((await clo(on, ['prices', 'show'])).out, /主模型按抓取的价格/, 'control');
  const shown = await clo(r, ['prices', 'show']);
  assert.match(shown.out, /主模型按手抄表（锁定价）/);
  assert.match(shown.out, /抓到过的价格也不算/);
});

test('clo model lock drops the fetched prices, so the bot counts the price just confirmed until the next fetch (control: before the lock it counts the fetched one)', async () => {
  const r = await anthropicRoot('relock');
  const { fetch } = serve(CHANGED);
  assert.equal((await clo(r, ['prices', 'fetch'], { fetch })).code, 0);
  assert.match((await clo(r, ['prices', 'show'])).out, /主模型按抓取的价格/, 'control');
  assert.notEqual(rowOf(r)[0], null);
  const lock = await clo(r, ['model', 'lock', '--provider', 'anthropic', '--confirm-price']);
  assert.equal(lock.code, 0, `${lock.out}${lock.err}`);
  assert.match(lock.out, /之前从价格页抓到的价格已清掉/);
  assert.equal(rowOf(r)[0], null);
  assert.match((await clo(r, ['prices', 'show'])).out, /主模型按手抄表（锁定价）/);
  // With no row a lock says nothing about it.
  const again = await clo(r, ['model', 'lock', '--provider', 'anthropic', '--confirm-price']);
  assert.equal(again.code, 0);
  assert.doesNotMatch(again.out, /抓到的价格已清掉/);
});
