// clo prices: the Anthropic price fetcher from the console (decision of 2026-12-15). show prints what the bot counts
// with; fetch reads the pricing page now (or, with --dry-run, only says what it would change).
import { existsSync, readFileSync, statSync } from 'node:fs';
import { providerOfEffective } from '../clo-plugin/lib/core/config.js';
import { cronNextAfter, parseCron, resolveFetchCron } from '../clo-plugin/lib/core/cron.js';
import { cronSeedOf, isLoopbackUrl, PRICE_FETCH_MAX_BYTES, PRICING_URL, runPriceFetch } from '../clo-plugin/lib/core/priceFetch.js';
import { aboveCeiling, effectivePrices, PRICE_FETCHED_KEY, PRICE_LAST_KEY, readFetchedRow, readLastRun } from '../clo-plugin/lib/core/prices.js';
import { assertNoEnvProxy, CliError, isTestMode, readEffective, readPriceBook, withStore, withStoreAsync } from './common.mjs';

const clock = (ms) => (Number.isInteger(ms) ? new Date(ms + 8 * 3600000).toISOString().replace('T', ' ').slice(0, 16) : '无');
const isAnthropic = (eff) => providerOfEffective(eff)?.kind === 'anthropic';

const PRICES_USAGE = '用法：clo prices show [--json] | fetch [--dry-run] [--from-file <页面文件>] [--json]';

/**
 * What the bot counts with on the Anthropic kind, for status and clo prices show. null on another kind or with no
 * effective file. store may be null (no clo.db yet).
 */
export function priceStatusOf(store, effective, at) {
  if (!effective || !isAnthropic(effective)) return null;
  const row = store ? readFetchedRow(store.getControl(PRICE_FETCHED_KEY)) : null;
  const last = store ? readLastRun(store.getControl(PRICE_LAST_KEY)) : null;
  const priced = effectivePrices(effective, row);
  const roles = {};
  for (const role of ['primary', 'decision']) {
    const m = priced.models?.[role];
    roles[role] = { id: m?.id ?? null, source: !m?.price ? 'none' : m.priceSource === 'fetched' ? 'fetched' : 'locked', price: m?.price ?? null };
  }
  // Without clo.db the per-install minute of the default is not known yet.
  const fc = effective.prices?.fetchCron;
  const expr = store ? resolveFetchCron(fc, cronSeedOf(store)) : (fc === '' ? null : fc ?? 'default');
  const parsed = expr && expr !== 'default' ? parseCron(expr) : null;
  return {
    roles,
    fetchedAt: row?.fetchedAt ?? null,
    last,
    cron: expr,
    next: parsed?.ok ? cronNextAfter(parsed.cron, at) : null,
  };
}

const sourceText = (r) => (r.source === 'fetched' ? '抓取的价格' : r.source === 'locked' ? '手抄表（锁定价）' : '还没锁定');

/** The status line(s) for the Anthropic prices. */
export function priceStatusLines(p) {
  if (!p) return [];
  const last = p.last ? `${clock(p.last.at)}：${p.last.ok ? `成功${p.last.changed?.length ? `，变了 ${p.last.changed.join('、')}` : ''}` : `失败（${p.last.code}），保留原来的价格`}` : '还没抓过';
  const sched = p.cron === null ? '定时抓取：关（prices.fetchCron 是 ""，抓到过的价格也不算）' : `定时抓取：${p.cron}（上海时间）${p.next ? `，下次 ${clock(p.next)}` : ''}`;
  return [
    `价格：主模型按${sourceText(p.roles.primary)}，判定模型按${sourceText(p.roles.decision)}${p.fetchedAt ? `（抓取于 ${clock(p.fetchedAt)}）` : ''}；上次抓取 ${last}；${sched}。抓到的价格只改本地估算，不改外部硬上限。`,
  ];
}

const rateText = (c) => (c ? `输入 $${c.inputPerM}，输出 $${c.outputPerM}，缓存读 $${c.cacheReadPerM}，5 分钟缓存写 $${c.cacheWritePerM}，1 小时缓存写 $${c.cacheWrite1hPerM}${c.long ? `；超过 ${c.long.aboveTokens} token 时 输入 $${c.long.inputPerM}，输出 $${c.long.outputPerM}` : ''}` : '无');

function readPageFile(file) {
  if (typeof file !== 'string' || !file) throw new CliError('--from-file 后面写保存下来的页面文件（Markdown）。');
  if (!existsSync(file)) throw new CliError('找不到 --from-file 给的文件。');
  if (statSync(file).size > PRICE_FETCH_MAX_BYTES) throw new CliError(`文件太大（超过 ${PRICE_FETCH_MAX_BYTES} 字节），不像价格页面。`);
  return readFileSync(file, 'utf8');
}

// Where this console may read the page: the fixed address, or in test mode only a loopback prices.url.
function fetchUrlOf(ctx, effective) {
  const url = effective?.prices?.url ?? PRICING_URL;
  if (isTestMode(ctx.env)) {
    if (!isLoopbackUrl(url)) throw new CliError('测试模式下只从回环地址的 prices.url 读价格页面。');
    return url;
  }
  if (url !== PRICING_URL) throw new CliError('prices.url 只在测试模式下可用。');
  return url;
}

const FAIL_TEXT = {
  superseded: '读页面时你锁定了模型，这次读到的不用', network: '连不上', timeout: '超时', redirect: '跳转到了别的地址', not_markdown: '返回的不是 Markdown（不解析网页）', too_large: '页面太大',
};
const failText = (code) => {
  if (FAIL_TEXT[code]) return FAIL_TEXT[code];
  if (/^http_\d+$/.test(code)) return `HTTP ${code.slice(5)}`;
  if (code.startsWith('parse_')) return `页面格式和预期不符（${code}）`;
  if (code.startsWith('check_')) return `解析结果没通过检查（${code}）`;
  return code;
};

async function cmdFetch(ctx, flags) {
  const dryRun = flags['--dry-run'] === true;
  const fromFile = flags['--from-file'];
  if (fromFile !== undefined && !dryRun) throw new CliError('--from-file 只能和 --dry-run 一起用：保存下来的页面只用来看解析结果，不会生效。');
  const effective = readEffective(ctx);
  if (!effective) throw new CliError('没有可用的运行配置（effective.json），先运行 clo apply。');
  if (!dryRun && !isAnthropic(effective)) throw new CliError('价格抓取只在模型接口是 Anthropic 时用。OpenRouter 的价格来自它的模型目录（clo model refresh）。要先看看解析结果，用 --dry-run。');
  if (!dryRun && effective.prices?.fetchCron === '') throw new CliError('价格抓取关着（prices.fetchCron 是 ""），抓到的价格也不算钱。只看解析结果用 --dry-run；要让抓到的价格生效，先把 prices.fetchCron 改成 "default" 或一个 cron 表达式，再 clo apply。');
  const text = fromFile !== undefined ? readPageFile(fromFile) : null;
  let url = PRICING_URL;
  if (text === null) {
    url = fetchUrlOf(ctx, effective);
    assertNoEnvProxy(ctx);
  }
  const handBook = readPriceBook(ctx.paths, 'anthropic')?.models ?? null;
  const go = (store) => runPriceFetch({ store, fetch: ctx.fetch, getEffective: () => effective, handBook, url, now: ctx.now, log: ctx.log, dryRun, text });
  // A dry run writes nothing, so it does not create clo.db either: with none yet there is no earlier fetch to compare with.
  const r = dryRun && !existsSync(ctx.paths.db) ? await go({ getControl: () => null }) : await withStoreAsync(ctx, go);
  if (flags['--json']) {
    ctx.out(JSON.stringify({ ok: r.ok, code: r.code ?? null, model: r.model ?? null, applied: r.applied, dryRun, changed: r.changed, cards: r.cards ?? null }, null, 2));
    return r.ok ? 0 : 1;
  }
  if (!r.ok) {
    ctx.out(`价格抓取失败：${failText(r.code)}${r.model ? `（${r.model}）` : ''}。${dryRun ? '这是试运行，什么都没写。' : (r.code === 'superseded' ? '保留锁定的价格，没有告警。' : '保留原来的价格，已记一条告警 price_fetch_failed。')}`);
    return 1;
  }
  ctx.out(`读到 ${Object.keys(r.cards).length} 个型号的价格（每百万 token）：`);
  for (const [id, c] of Object.entries(r.cards)) ctx.out(`  ${id}：${rateText(c)}`);
  if (r.changed.length === 0) ctx.out('和现在计费用的价格相同。');
  for (const c of r.changed) ctx.out(`  变化 ${c.id}：${c.fields.map((f) => `${f.field} ${f.old} → ${f.new}`).join('，')}${aboveCeiling(r.cards[c.id]) ? '（输出超过每百万 token $30：超过也自动生效，告警里标出来）' : ''}`);
  if (dryRun) ctx.out('这是试运行，什么都没写。');
  else if (r.applied) ctx.out(`已生效：可洛进程下一次算钱就按这些价格${r.changed.length ? '（每个变了的型号记一条告警 price_changed）' : ''}。外部硬上限不受影响。`);
  return 0;
}

function cmdShow(ctx, flags) {
  const effective = readEffective(ctx);
  if (!effective) throw new CliError('没有可用的运行配置（effective.json），先运行 clo apply。');
  if (!isAnthropic(effective)) {
    ctx.out('模型接口不是 Anthropic：价格来自 OpenRouter 的模型目录（clo model refresh），不抓取价格页面。');
    return 0;
  }
  const p = existsSync(ctx.paths.db) ? withStore(ctx, (store) => priceStatusOf(store, effective, ctx.now())) : priceStatusOf(null, effective, ctx.now());
  if (flags['--json']) {
    ctx.out(JSON.stringify(p, null, 2));
    return 0;
  }
  for (const line of priceStatusLines(p)) ctx.out(line);
  for (const role of ['primary', 'decision']) ctx.out(`${role === 'primary' ? '主模型' : '判定模型'} ${p.roles[role].id}：${rateText(p.roles[role].price)}`);
  return 0;
}

export async function cmdPrices(ctx, { positional, flags }) {
  const sub = positional[0] ?? 'show';
  if (sub === 'show') return cmdShow(ctx, flags);
  if (sub === 'fetch') return cmdFetch(ctx, flags);
  throw new CliError(PRICES_USAGE);
}
