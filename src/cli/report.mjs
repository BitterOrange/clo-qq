// clo report: where the money went and how the answers went over the last days, as numbers only, from clo.db and
// events.jsonl. Read-only (journal.mjs). Days are Shanghai days, today's included.
// clo report --cost: the same period, and only the breakdown of what the primary model cost.
// Nothing here prints message text, a raw id, an address or anything a model wrote: counts, fixed sentences, money.
import { CliError, readEffective, readSearchLock, usd } from './common.mjs';
import {
  clock, COST_SQL, DAY_MS, groupName, groupNames, isNum, isOpen, isUnanswered, KIND_TEXT, kindOf, loadCosts, loadEvents, loadSends, readLog, seconds,
  settingsOf, wholeFlag, withJournal,
} from './journal.mjs';
import {
  ALERT_TEXT, CACHE_GAP_MS, CACHE_GAP_TEXT, CACHE_GAPS, FOLDED_ALERT, FOLDED_ALERT_TEXT, FUNNEL_STAGE_TEXT, FUNNEL_STAGES, funnelStageOf, IMAGE_STATES, outcomeText,
  QUOTE_REPORT_STATE, QUOTE_REPORT_VIA, say, SEARCH_REASONS,
} from './reasons.mjs';
import { budgetMonthOf, monthlyOn, resetDayOf } from '../clo-plugin/lib/core/budgetLines.js';
import { shanghaiDay, shanghaiDayStart } from '../clo-plugin/lib/core/ids.js';
import { effectivePrices, PRICE_FETCHED_KEY, readFetchedRow } from '../clo-plugin/lib/core/prices.js';
import { inlineFeeMicros } from '../clo-plugin/lib/core/providers/cost.js';
import { SEARCH_INLINE, SEARCH_LOCK_ID } from '../clo-plugin/lib/core/providers/searchRegistry.js';

const DAYS_DEFAULT = 7;

const num = (v) => (isNum(v) ? v : 0);
const sum = (list) => list.reduce((a, b) => a + b, 0);
const count = (n) => Math.round(n).toLocaleString('en-US');
const share = (part, whole) => (whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : '无');
const add = (map, key, n = 1) => map.set(key, (map.get(key) ?? 0) + n);
const ranked = (map) => [...map].sort((a, b) => b[1] - a[1]);
const startOfDay = (day) => Date.parse(`${day}T00:00:00.000Z`) - 8 * 3600000;

/** Mean and nearest-rank 90th percentile, or null for no values. */
export function spread(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return { mean: sum(sorted) / sorted.length, p90: sorted[Math.ceil(sorted.length * 0.9) - 1] };
}

const LOG_EVENTS = new Set(['turn_usage', 'turn_model', 'turn_length', 'turn_source', 'search_inline_claim', 'search_inline', 'search_decision', 'search_call', 'image_read', 'quote', 'turn_start']);

/** The counts that only the log has. lines: the parsed lines of the period. */
export function logFigures(lines) {
  const usage = { calls: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const cut = new Set();
  const offered = new Set();
  const refused = new Map();
  const sourced = new Set();
  const unsourced = new Set();
  const found = new Set();
  const pictures = new Map();
  // The quoted-line lookups: how each ended, and for a member's line which key found it.
  const quotes = { total: 0, states: new Map(), via: new Map(), errors: 0 };
  let shrunk = 0;
  let made = 0;
  let failed = 0;
  for (const l of lines) {
    const id = typeof l.eventKey === 'string' ? l.eventKey : null;
    switch (l.event) {
      case 'turn_usage':
        usage.calls += 1;
        usage.input += num(l.inputTokens);
        usage.output += num(l.outputTokens);
        usage.cacheRead += num(l.cacheReadTokens);
        usage.cacheWrite += num(l.cacheWriteTokens);
        break;
      case 'turn_model':
        if (l.state === 'length') cut.add(id);
        break;
      case 'turn_length': cut.add(id); break;
      case 'turn_source': (l.state === 'used' ? sourced : unsourced).add(id); break;
      // Offered: the turn could search itself, or a decision was asked whether to search.
      case 'search_inline_claim':
        if (num(l.count) > 0) offered.add(id);
        else add(refused, l.reason);
        break;
      case 'search_decision':
        if (['search', 'none', 'refused'].includes(l.state)) offered.add(id);
        else add(refused, l.reason);
        break;
      // requests is what the provider billed; without it, the tool calls in the answer.
      case 'search_inline':
        made += num(l.requests ?? l.calls);
        failed += num(l.failed ?? l.errors);
        break;
      // Only a call that went out has a duration. The others were kept back here.
      case 'search_call':
        if (!isNum(l.durationMs)) break;
        made += 1;
        // A name asks about search inside its ordinary decision and logs no search_decision.
        offered.add(id);
        if (l.status === 'failed') failed += 1;
        else if (l.status === 'ok') found.add(id);
        break;
      // One line per picture read, or one line with a count for pictures none of which was read ('none' counts 0: the
      // message is counted instead).
      case 'image_read':
        add(pictures, l.state, Math.max(1, l.count === undefined ? 1 : num(l.count)));
        if (l.reason === 'shrunk') shrunk += 1;
        break;
      case 'quote':
        quotes.total += 1;
        add(quotes.states, l.state);
        if (l.state === 'member') add(quotes.via, l.via);
        if (l.state === 'none' && l.reason === 'error') quotes.errors += 1;
        break;
      default: break;
    }
  }
  // Sonar's answers carry a source line whenever its search gave one, and log no turn_source line.
  const cited = sourced.size + [...found].filter((id) => !sourced.has(id) && !unsourced.has(id)).length;
  return { usage, cut: cut.size, search: { offered: offered.size, refused, made, failed, cited }, pictures, shrunk, quotes };
}

/** The one line on quoted-line lookups, from the counts of logFigures. */
export function quoteLine(q) {
  const head = '引用查找（有人引用一条消息并对她说话时）';
  if (q.total === 0) return `${head}：0 次。`;
  const n = (state) => q.states.get(state) ?? 0;
  const via = Object.keys(QUOTE_REPORT_VIA).map((k) => `${QUOTE_REPORT_VIA[k]} ${q.via.get(k) ?? 0}`);
  const otherVia = [...q.via].filter(([k]) => !Object.hasOwn(QUOTE_REPORT_VIA, k ?? '')).reduce((a, [, c]) => a + c, 0);
  // A line from before the key was logged, or a key this build does not know.
  if (otherVia > 0) via.push(`没记下是按什么找到的 ${otherVia}`);
  const attached = n('attached') + n('attached_own');
  const other = q.total - n('own') - n('member') - attached - n('none');
  const parts = [
    `${QUOTE_REPORT_STATE.own} ${n('own')} 次`,
    `${QUOTE_REPORT_STATE.member} ${n('member')} 次（${via.join('，')}）`,
    `${QUOTE_REPORT_STATE.attached} ${attached} 次（其中当作她自己以前发的 ${n('attached_own')} 次）`,
    `${QUOTE_REPORT_STATE.none} ${n('none')} 次（${q.errors > 0 ? `其中程序出错 ${q.errors} 次；` : ''}引用的是图片、或消息其实没有引用别的话时，也记在这里）`,
  ];
  if (other > 0) parts.push(`其他 ${other} 次`);
  return `${head}：${q.total} 次。${parts.join('；')}。`;
}

// ---- ordinary messages, by the step that stopped each ----

const FUNNEL_CLASSES = new Set(['ordinary', 'interject']);
const FOLLOWUP_CLASSES = new Set(['followup', 'followup_addressed']);
// States that name their own step, whatever reason stands beside them.
const QUIET_STATES = new Set(['silent', 'policy_dropped', 'crash_unknown']);
const UNHANDLED_STATES = new Set(['dry_run', 'paused', 'ignored', 'restart_dropped', 'stale']);
// Written both before a turn (the exit refuses everything; the gate threw) and after one.
const TURN_TOO = new Set(['exit_refused', 'gate_error']);
const MERGE_HOPS = 4;

// A follow-up is no ordinary message: how it ended, for the one line of its own beside the steps.
function followUpEnd(ev, send) {
  if (isOpen(ev)) return 'open';
  if (ev.state === 'merged') return 'merged';
  if (ev.state === 'completed' || send?.replied) return 'answered';
  if (ev.reason === 'decision_skip') return 'declined';
  return ev.reason === 'no_reply' ? 'quiet' : 'other';
}

/** The step an ordinary message ended at. turn: it had a primary-model turn (kindOf says interject). */
export function funnelStage(ev, turn) {
  if (ev.state === 'completed') return 'spoke';
  if (QUIET_STATES.has(ev.state)) return 'quiet';
  if (UNHANDLED_STATES.has(ev.state)) return 'unhandled';
  const known = funnelStageOf(ev.reason);
  if (known !== null && !(turn && TURN_TOO.has(ev.reason))) return known;
  return turn ? 'quiet' : 'other';
}

/**
 * Per group, the ordinary messages of the period (rows of class ordinary, and interject: an ordinary message she took
 * up is re-classed) by the step that stopped each. A merged row counts under the ending of the row it was merged
 * into when that one is an ordinary message too; merged into a row of another class (a name), it is counted apart,
 * outside the steps. The group's follow-ups are counted apart too. rows: { ev, kind, send } of the period; byKey: every row; costs: journal.mjs loadCosts.
 * -> Map groupKey -> { total, merged, open, gone, elsewhere: Map kind -> n, stages: Map stage -> Map sentence -> n,
 *    followUps: Map end -> n, ends: Map stage -> Set of the rows the counted ones ended with }. Several messages merged into one end once.
 */
export function funnelFigures(rows, byKey, costs) {
  const groups = new Map();
  for (const { ev, kind, send } of rows) {
    const goesOn = FOLLOWUP_CLASSES.has(ev.cls);
    if (!goesOn && !FUNNEL_CLASSES.has(ev.cls)) continue;
    let g = groups.get(ev.groupKey);
    if (!g) {
      g = { total: 0, merged: 0, open: 0, gone: 0, elsewhere: new Map(), followUps: new Map(), stages: new Map(), ends: new Map() };
      groups.set(ev.groupKey, g);
    }
    if (goesOn) {
      add(g.followUps, followUpEnd(ev, send));
      continue;
    }
    g.total += 1;
    let end = ev;
    let endKind = kind;
    if (ev.state === 'merged') {
      const seen = new Set([ev.key]);
      let target = ev;
      while (target && target.state === 'merged' && seen.size <= MERGE_HOPS) {
        target = typeof target.mergedInto === 'string' ? byKey.get(target.mergedInto) : undefined;
        if (target && seen.has(target.key)) target = undefined;
        else if (target) seen.add(target.key);
      }
      if (!target || target.state === 'merged') {
        g.gone += 1;
        continue;
      }
      endKind = kindOf(target, costs.get(target.key));
      if (!FUNNEL_CLASSES.has(target.cls)) {
        add(g.elsewhere, endKind);
        continue;
      }
      end = target;
      if (!isOpen(end)) g.merged += 1;
    }
    if (isOpen(end)) {
      g.open += 1;
      continue;
    }
    const stage = funnelStage(end, endKind === 'interject');
    if (!g.stages.has(stage)) g.stages.set(stage, new Map());
    add(g.stages.get(stage), outcomeText(end.state, end.reason));
    if (!g.ends.has(stage)) g.ends.set(stage, new Set());
    g.ends.get(stage).add(end.key);
  }
  return groups;
}

const FUNNEL_HEAD = '普通消息各停在哪一步（没有 @ 她、也没有回复她的；没开点名的群里叫她名字的也算）：';
const FUNNEL_NOTE = '每条只记拦下它的那一步，后面几步它过不过得去看不出来，所以下面的数是每一步拦下几条，不是通过率。';
const FUNNEL_NONE = '0 条。这段时间没有收到普通消息：可能没人说话，也可能群主没有打开全量消息（没打开时，不 @ 她的话到不了她）。clo doctor 的 group_reach 一项也看这件事。';

// The steps where one answer or one decision can stand for several messages: said when the two numbers differ.
const FUNNEL_ONCE = { spoke: (n) => `（她说了 ${n} 次）`, declined: (n) => `（判定了 ${n} 次）` };

// The first two are always said; the rest only when there are any.
const FOLLOWUP_ENDS = [['answered', '回答了'], ['declined', '判定模型说不是在问她'], ['quiet', '主模型选择不说话'], ['merged', '并到另一条一起处理'], ['other', '其他（次数或额度用完、出错等）'], ['open', '还在处理']];
function followUpLine(ends) {
  const parts = FOLLOWUP_ENDS.filter(([k], i) => i < 2 || ends.has(k)).map(([k, text]) => `${text} ${ends.get(k) ?? 0} 条`);
  return `    另有 ${sum([...ends.values()])} 条按追问处理，不在上面的数里：${parts.join('，')}。`;
}

function funnelSection(ctx, names, figures) {
  ctx.out(FUNNEL_HEAD);
  ctx.out(`  ${FUNNEL_NOTE}`);
  const keys = [...new Set([...names.keys(), ...figures.keys()])];
  if (keys.length === 0) ctx.out('  无');
  for (const key of keys) {
    const g = figures.get(key);
    const name = groupName(names, key);
    if (!g) {
      ctx.out(`  ${name}：${FUNNEL_NONE}`);
      continue;
    }
    // Follow-ups alone: plain messages do arrive here, so nothing is said about full messages.
    if (g.total === 0) {
      ctx.out(`  ${name}：0 条。`);
      ctx.out(followUpLine(g.followUps));
      continue;
    }
    ctx.out(`  ${name}：${g.total} 条${g.merged > 0 ? `（其中 ${g.merged} 条和同一时间的另一条普通消息并在一起处理，算在那一条的结果里）` : ''}`);
    const size = (stage) => sum([...(g.stages.get(stage)?.values() ?? [])]);
    const once = (stage) => {
      const n = g.ends.get(stage)?.size ?? 0;
      return FUNNEL_ONCE[stage] && n !== size(stage) ? FUNNEL_ONCE[stage](n) : '';
    };
    const shown = FUNNEL_STAGES.filter((s) => s !== 'other' || size(s) > 0);
    ctx.out(`    小计：${shown.map((s) => `${FUNNEL_STAGE_TEXT[s]} ${size(s)}${once(s)}`).join('｜')}`);
    for (const stage of FUNNEL_STAGES) for (const [text, n] of ranked(g.stages.get(stage) ?? new Map())) ctx.out(`    ${n} 条  ${text}`);
    for (const [kind, n] of g.elsewhere) ctx.out(`    另有 ${n} 条并进了一条“${KIND_TEXT[kind]}”的消息，算在那一条里，不在上面的小计里。`);
    if (g.gone > 0) ctx.out(`    另有 ${g.gone} 条并进了另一条消息，那一条已经不在记录里，结果看不出来。`);
    if (g.open > 0) ctx.out(`    另有 ${g.open} 条还在处理。`);
    if (g.followUps.size > 0) ctx.out(followUpLine(g.followUps));
  }
}

// This budget month so far, and at the same pace to its end. The pace is counted from the first day of the month that
// has a row, so an install begun mid-month is not read as half idle; less than one day counts as one.
export function monthFigures(db, budget, at) {
  if (!monthlyOn(budget)) return null;
  const month = budgetMonthOf(shanghaiDay(at), resetDayOf(budget));
  const row = db.prepare(`SELECT MIN(local_day) AS first, COALESCE(SUM(${COST_SQL}), 0) AS micros FROM reservations WHERE local_day>=? AND local_day<?`).get(month.start, month.next);
  const from = startOfDay(row.first ?? month.start);
  const passed = Math.max(1, (at - from) / DAY_MS);
  const left = Math.max(0, (startOfDay(month.next) - at) / DAY_MS);
  return { ...month, spentMicros: row.micros, projectedMicros: row.micros + (row.micros / passed) * left, monthlyMicros: Math.round(budget.monthlyUsd * 1e6) };
}

const CATEGORY = { decision: '判定', reply: '回复', reply_retry: '回复', search: '搜索', search_retry: '搜索', adjustment: '迟到的用量' };
const NO_EVENT = '对不上消息的（消息记录已删掉，或服务方读数里多出来的）';

function section(ctx, title, rows) {
  ctx.out(`${title}：`);
  if (rows.length === 0) ctx.out('  无');
  for (const r of rows) ctx.out(`  ${r}`);
}

function logSection(ctx, f) {
  const input = f.usage.input + f.usage.cacheRead + f.usage.cacheWrite;
  ctx.out(`主模型用量：${count(f.usage.calls)} 次，输入 ${count(input)} token（读自缓存 ${share(f.usage.cacheRead, input)}），输出 ${count(f.usage.output)} token。`);
  ctx.out(`到输出上限被截断的回复：${f.cut} 条。`);
  ctx.out(`搜索：可以搜的回合 ${f.search.offered} 个，实际搜了 ${f.search.made} 次，失败 ${f.search.failed} 次，带来源的回复 ${f.search.cited} 条。`);
  if (f.search.refused.size) section(ctx, '没能搜的回合，按原因', ranked(f.search.refused).map(([k, n]) => `${n} 个  ${say(SEARCH_REASONS, k)}`));
  section(ctx, '图片（每张算一次）', ranked(f.pictures).map(([k, n]) => `${n} 次  ${say(IMAGE_STATES, k)}${k === 'ok' && f.shrunk > 0 ? `，其中 ${f.shrunk} 张太大，先缩小了` : ''}`));
  ctx.out(quoteLine(f.quotes));
}

// ---- clo report --cost ----

// The primary model in force and its prices in USD per million tokens, as the bot counts with them now: the locked
// ones, with the fetched Anthropic ones laid over (prices.js). Read through the open read-only database.
function primaryNow(ctx, db) {
  let eff = readEffective(ctx);
  try {
    eff = effectivePrices(eff, readFetchedRow(db.prepare('SELECT value FROM control WHERE key=?').get(PRICE_FETCHED_KEY)?.value ?? null));
  } catch {
    // The locked prices.
  }
  const m = eff?.models?.primary;
  const p = m?.price;
  const price = p && typeof p === 'object' ? { cacheWrite: p.cacheWritePerM, cacheRead: p.cacheReadPerM, input: p.inputPerM, output: p.outputPerM } : null;
  return { id: typeof m?.id === 'string' ? m.id : null, price: price && Object.values(price).every((v) => isNum(v) && v >= 0) ? price : null };
}

// The fee of one inline search in micro-USD: as the bot counts it now, else as it is locked for that search interface
// (search may be off or elsewhere today while the period's rows are its), or null.
function inlineFeeNow(ctx) {
  const search = readEffective(ctx)?.search;
  const fee = search?.provider === SEARCH_INLINE ? inlineFeeMicros(search.price) : null;
  if (fee !== null) return fee;
  try {
    return inlineFeeMicros(readSearchLock(ctx.paths, SEARCH_INLINE)?.price);
  } catch {
    return null;
  }
}

// What a reply row counts for with no figure behind it: still open, or settled at its hold because none ever came
// (ledger.js: clo budget accept-unsettled, and the two resets of the Key's baseline).
const AT_HOLD = new Set(['manual', 'key_changed', 'baseline_expired']);

/**
 * What each message's primary call cost by the ledger. rows: { k, day, category, status, source, model, held, micros }
 * of the categories reply, reply_retry and search that were not released; fee: inlineFeeNow.
 * With anthropic-web-search the gate settles a reply at its own hold at most and books what its tokens cost above that
 * on the turn's search rows (gate.js settleReply, ledger.js settleInlineSearch): each used one is its fee plus a share
 * of that excess. So the excess is those rows less the fee each, and is added back here. Only rows settled from the
 * response ('computed') carry it; with no count of the searches used, the reply's own row keeps the whole cost.
 * unsplit: the reply stands at its hold, has such rows, and no fee is known to take off them.
 * -> Map message key -> { micros, over, held: whether any of it is a hold, unsplit }; days: the days counted, or null for all
 */
export function primaryCosts(rows, fee, days = null) {
  const inline = new Map();
  for (const r of rows) {
    if (r.category !== 'search' || r.model !== SEARCH_LOCK_ID[SEARCH_INLINE] || r.status !== 'settled' || r.source !== 'computed' || r.k === null) continue;
    add(inline, r.k, fee === null ? 0 : Math.max(0, r.micros - fee));
  }
  const out = new Map();
  rows.forEach((r, i) => {
    if (r.category === 'search' || (days && (r.day < days.first || r.day > days.last))) return;
    const key = r.k ?? `\n${i}`;
    const over = inline.get(r.k) ?? 0;
    const c = out.get(key) ?? { micros: over, over, held: false, unsplit: false };
    const measured = r.status === 'settled' && !AT_HOLD.has(r.source);
    c.micros += r.micros;
    if (!measured) c.held = true;
    else if (fee === null && inline.has(r.k) && r.micros === r.held) c.unsplit = true;
    out.set(key, c);
  });
  return out;
}

const TOKEN_PARTS = [['cacheWrite', '缓存写入'], ['cacheRead', '缓存读取'], ['input', '其他输入'], ['output', '输出']];
const tokensOf = (l) => ({ cacheWrite: num(l.cacheWriteTokens), cacheRead: num(l.cacheReadTokens), input: num(l.inputTokens), output: num(l.outputTokens) });
// Tokens times USD per million tokens is millionths of a dollar.
const pricedOf = (l, price) => {
  const t = tokensOf(l);
  return TOKEN_PARTS.reduce((a, [k]) => a + t[k] * price[k], 0);
};

/** Mean tokens of each part over the usage lines, and each part's money at the price (null without one). */
export function tokenSplit(lines, price) {
  if (lines.length === 0) return null;
  const all = lines.map(tokensOf);
  const mean = Object.fromEntries(TOKEN_PARTS.map(([k]) => [k, sum(all.map((t) => t[k])) / all.length]));
  return { calls: lines.length, mean, micros: price ? Object.fromEntries(TOKEN_PARTS.map(([k]) => [k, mean[k] * price[k]])) : null };
}

// What decides whether two requests can share a cached prompt, as far as the log has it: the search tool's cap and
// whether a note block followed the prompt (turn.js), and the model. Null for a line from before those two were logged.
const shapeOf = (l) => (isNum(l.maxUses) && isNum(l.notes) ? `${l.maxUses}:${l.notes}` : null);

/**
 * Primary calls with usage, by the time from the previous one's start to their own start. lines: every turn_usage
 * line there is, so a call at the start of the period still has its predecessor; a call counts when its line is of the
 * period. read: it read the cache and wrote nothing; both: it did both; rewrote: it read nothing and wrote one. For a rewrite within the cache's 5 minutes:
 * whether the request's shape differed from the previous call's. micros and bothMicros: the cache writes of the rewrites,
 * and of the calls that did both, at the price, for calls of the model given (the others are in unpriced and bothUnpriced).
 */
export function cacheByGap(lines, from, at, primary) {
  const calls = lines.filter((l) => l.event === 'turn_usage').map((l) => ({ l, start: l.t - num(l.durationMs) })).sort((a, b) => a.start - b.start);
  const out = new Map(CACHE_GAPS.map((g) => [g, { calls: 0, read: 0, both: 0, rewrote: 0, neither: 0, micros: 0, unpriced: 0, bothMicros: 0, bothUnpriced: 0, differs: 0, same: 0, unknown: 0 }]));
  let prev = null;
  for (const c of calls) {
    const before = prev;
    prev = c;
    if (c.l.t < from || c.l.t > at) continue;
    const gap = before === null ? null : c.start - before.start;
    const b = out.get(gap === null ? 'first' : gap < CACHE_GAP_MS.short ? 'short' : gap <= CACHE_GAP_MS.long ? 'middle' : 'long');
    b.calls += 1;
    const [readIt, wrote] = [num(c.l.cacheReadTokens) > 0, num(c.l.cacheWriteTokens)];
    if (wrote <= 0) {
      b[readIt ? 'read' : 'neither'] += 1;
      continue;
    }
    const cost = primary.price && primary.id !== null && c.l.model === primary.id ? wrote * primary.price.cacheWrite : null;
    if (readIt) {
      b.both += 1;
      if (cost === null) b.bothUnpriced += 1;
      else b.bothMicros += cost;
      continue;
    }
    b.rewrote += 1;
    if (cost === null) b.unpriced += 1;
    else b.micros += cost;
    if (before === null) continue;
    const [mine, theirs] = [shapeOf(c.l), shapeOf(before.l)];
    if (typeof c.l.model === 'string' && typeof before.l.model === 'string' && c.l.model !== before.l.model) b.differs += 1;
    else if (mine === null || theirs === null) b.unknown += 1;
    else if (mine === theirs) b.same += 1;
    else b.differs += 1;
  }
  return out;
}

const COST_HEAD = '费用拆分（下面每个数都是本机估算）：次数和每次的花费来自本机账本；token 来自日志，token 对应的金额按现在的价格算。和 clo report 里的数、和服务方的账单都可能有出入。';
const COST_KINDS = ['at', 'reply_bot', 'name', 'interject'];
const NO_ROW = 'gone';
const tokenLine = (split) => TOKEN_PARTS.map(([k, name]) => `${name} ${count(split.mean[k])} token${split.micros ? ` ${usd(split.micros[k])}` : ''}`).join('｜');

// p: what report() loaded. Three blocks: by kind of turn, the cache by gap, and what was paid for with nothing sent.
function costSection(ctx, db, p) {
  const primary = primaryNow(ctx, db);
  const inPeriod = p.lines.filter((l) => l.t >= p.from && l.t <= p.at);
  const usage = inPeriod.filter((l) => l.event === 'turn_usage');
  const current = (l) => primary.id !== null && l.model === primary.id;
  const kindOfKey = (key) => {
    const ev = typeof key === 'string' ? p.byKey.get(key) : undefined;
    return ev ? kindOf(ev, p.costs.get(ev.key)) : NO_ROW;
  };
  const kindName = (kind) => (kind === NO_ROW ? NO_EVENT : KIND_TEXT[kind]);

  ctx.out(COST_HEAD);
  if (primary.id === null) ctx.out('读不到运行配置（先运行 clo apply），不知道现在的主模型和价格：下面只有账本里的数和缓存的次数，没有 token 和它对应的金额。');
  else if (primary.price === null) ctx.out('现在的主模型没有锁定的价格，token 对应的金额算不出来，下面只有 token 数。');

  // 1. By kind of turn. The ledger's rows of the primary model, one turn per message, by the day they were booked.
  const replyRows = db.prepare(`SELECT event_key AS k, local_day AS day, category, status, source, model, held_micros AS held, ${COST_SQL} AS micros
                                FROM reservations WHERE category IN ('reply','reply_retry','search') AND status<>'released'`).all();
  const fee = inlineFeeNow(ctx);
  const replyOf = primaryCosts(replyRows, fee);
  const booked = primaryCosts(replyRows, fee, { first: shanghaiDay(p.from), last: shanghaiDay(p.at) });
  const kinds = new Map();
  const slot = (kind) => {
    if (!kinds.has(kind)) kinds.set(kind, { paid: [], held: [], lines: [] });
    return kinds.get(kind);
  };
  for (const [key, c] of booked) slot(kindOfKey(key))[c.held ? 'held' : 'paid'].push(c.micros);
  for (const l of usage) if (current(l)) slot(kindOfKey(l.eventKey)).lines.push(l);
  // A turn offered the search tool: the line says so, and a line from before it did is read off the turn's claim.
  const claimed = new Set(p.lines.filter((l) => l.event === 'search_inline_claim' && num(l.count) > 0).map((l) => l.eventKey));
  const pictured = new Set(p.lines.filter((l) => l.event === 'turn_start' && l.kind === 'images').map((l) => l.eventKey));
  const searched = (l) => (isNum(l.maxUses) ? l.maxUses > 0 : claimed.has(l.eventKey));
  const meanOf = (lines) => (primary.price && lines.length > 0 ? `，平均 ${usd(sum(lines.map((l) => pricedOf(l, primary.price))) / lines.length)}` : '');
  ctx.out('按种类（主模型这一项，本机估算；账本里每条消息算一次，按记账的那一天算）：');
  if (kinds.size === 0) ctx.out('  无');
  for (const kind of [...COST_KINDS, ...[...kinds.keys()].filter((k) => !COST_KINDS.includes(k) && k !== NO_ROW), NO_ROW]) {
    const k = kinds.get(kind);
    if (!k) continue;
    const paid = spread(k.paid);
    const means = paid ? `每次平均 ${usd(paid.mean)}，九成在 ${usd(paid.p90)} 以内` : '';
    const all = k.paid.length + k.held.length;
    // A hold is the worst case, not what a call cost: it is said beside the averages and never in them.
    const atHold = `没收到用量或还在进行，按预留额共 ${usd(sum(k.held))}`;
    if (k.held.length === 0) ctx.out(`  ${kindName(kind)}：账本里 ${all} 次${means ? `，${means}` : ''}。`);
    else if (!paid) ctx.out(`  ${kindName(kind)}：账本里 ${all} 次，都${atHold}，算不出平均。`);
    else ctx.out(`  ${kindName(kind)}：账本里 ${all} 次。有实际花费的 ${k.paid.length} 次，${means}；另有 ${k.held.length} 次${atHold}，不在平均里。`);
    const split = tokenSplit(k.lines, primary.price);
    if (split === null) {
      if (p.since !== null && primary.id !== null) ctx.out('    日志里没有这一类用现在的主模型的用量。');
      continue;
    }
    ctx.out(`    日志里有用量的调用 ${split.calls} 次，每次平均：${tokenLine(split)}`);
    const [withTool, withPictures] = [k.lines.filter(searched), k.lines.filter((l) => pictured.has(l.eventKey))];
    if (withTool.length > 0 || withPictures.length > 0) {
      ctx.out(`    其中带搜索工具的 ${withTool.length} 次${meanOf(withTool)}；带图的 ${withPictures.length} 次${meanOf(withPictures)}${primary.price ? '（按 token 和现在的价格算，搜索按次另收的钱不在内）' : ''}。`);
    }
  }
  const others = usage.filter((l) => !current(l)).length;
  const over = [...booked.values()].filter((c) => !c.held && c.over > 0);
  if (over.length > 0) ctx.out(`  有 ${over.length} 次带搜索的回合，token 花费超过了回复自己的预留，超出的 ${usd(sum(over.map((c) => c.over)))} 在账本里记在搜索上；上面的平均已经把它加回来，搜索按次收的钱不在内。`);
  const unsplit = [...booked.values()].filter((c) => !c.held && c.unsplit).length;
  if (unsplit > 0) ctx.out(`  有 ${unsplit} 次带搜索的回合，token 花费可能超过了回复自己的预留；现在读不到每次搜索的价格，分不出超出多少，没有算进上面的平均，实际可能更高。`);
  if (usage.some(current)) ctx.out('  输出里包含思考，接口不分开报，这里也分不开。');
  if (others > 0 && primary.id !== null) ctx.out(`  有 ${others} 次调用用的不是现在的主模型，没有算进上面的 token 和金额，也没有算进下面缓存写入的金额。`);

  // 2. The cache, by the gap since the previous primary call.
  ctx.out('缓存，按离上一次主模型调用过了多久（本机估算；只看得到这台机器日志里的调用）：');
  const gaps = cacheByGap(p.lines, p.from, p.at, primary);
  const wroteFor = (n, micros, unpriced) => (n === 0 || !primary.price || unpriced === n ? '' : `（缓存写入 ${usd(micros)}）`);
  if (usage.length === 0) ctx.out(p.since === null ? '  没有日志文件，统计不了。' : '  无');
  let unknown = 0;
  for (const g of CACHE_GAPS) {
    const b = gaps.get(g);
    if (b.calls === 0) continue;
    const why = g === 'short' && b.rewrote > 0
      ? `重写的 ${b.rewrote} 次里，请求和上一次不一样的 ${b.differs} 次（能搜的次数、有没有附加说明，或型号不同），一样的 ${b.same} 次，看不出来的 ${b.unknown} 次。`
      : '';
    if (g === 'short') unknown = b.unknown;
    ctx.out(`  ${CACHE_GAP_TEXT[g]}：${b.calls} 次，读到缓存 ${b.read} 次，${b.both > 0 ? `又读又写 ${b.both} 次${wroteFor(b.both, b.bothMicros, b.bothUnpriced)}，` : ''}重写 ${b.rewrote} 次${wroteFor(b.rewrote, b.micros, b.unpriced)}${b.neither > 0 ? `，没读也没写 ${b.neither} 次` : ''}。${why}`);
  }
  if (usage.length > 0) ctx.out(`  “重写”是这一次没有读到缓存、又写了一份。${CACHE_GAPS.some((g) => gaps.get(g).both > 0) ? '“又读又写”不能当作前面的缓存还在：带搜索的回合里，读到的可能是它自己这一次刚写的。' : ''}${unknown > 0 ? '“看不出来”是日志是这个版本之前写的，没有记请求的样子。' : ''}`);

  // 3. Paid for, and no part of a reply confirmed out. By the time the message came in.
  const held = new Map(db.prepare("SELECT event_key AS k, SUM(held_micros) AS m FROM reservations WHERE status IN ('held','unsettled') AND event_key IS NOT NULL GROUP BY event_key").all().map((r) => [r.k, r.m]));
  const lost = p.events.filter((e) => !isOpen(e.ev) && e.ev.state !== 'completed' && e.send?.replied !== true && num(e.cost?.micros) > 0);
  const turned = lost.filter((e) => (replyOf.get(e.ev.key)?.micros ?? 0) > 0);
  const judged = lost.filter((e) => !turned.includes(e));
  const money = (list) => sum(list.map((e) => e.cost.micros));
  ctx.out('花了钱但没有确认发出回复（本机估算；按消息收到的时间算）：');
  ctx.out(`  主模型算了钱，没有一段确认发出：${turned.length} 条，共 ${usd(money(turned))}（这些消息的判定和搜索的钱也在内）。${turned.length > 0 ? '按原因：' : ''}`);
  const reasons = new Map();
  for (const e of turned) {
    const text = outcomeText(e.ev.state, e.ev.reason);
    const r = reasons.get(text) ?? { n: 0, micros: 0 };
    reasons.set(text, { n: r.n + 1, micros: r.micros + e.cost.micros });
  }
  for (const [text, r] of [...reasons].sort((a, b) => b[1].micros - a[1].micros)) ctx.out(`    ${r.n} 条 ${usd(r.micros)}  ${text}`);
  ctx.out(`  没有调用主模型、只花了判定或搜索的钱：${judged.length} 条，共 ${usd(money(judged))}（判定模型说不用回也要付判定的钱，属于正常开销）。`);
  const open = sum(lost.map((e) => held.get(e.ev.key) ?? 0));
  if (open > 0) ctx.out(`  上面的数里有 ${usd(open)} 是预留或没收到用量，按预留额算。`);
  return 0;
}

function report(ctx, db, set, days, { costOnly = false } = {}) {
  const at = ctx.now();
  const from = shanghaiDayStart(at) - (days - 1) * DAY_MS;
  const firstDay = shanghaiDay(from);
  const names = groupNames(db, set.cfg);
  const costs = loadCosts(db);
  const sends = loadSends(db);
  const all = loadEvents(db);
  const byKey = new Map(all.map((e) => [e.key, e]));
  const events = all.filter((e) => e.at >= from && e.at <= at).map((ev) => ({ ev, cost: costs.get(ev.key), send: sends.get(ev.key), kind: kindOf(ev, costs.get(ev.key)) }));
  const { lines, since } = readLog(ctx.paths, (row) => {
    const m = /"event":"([a-z_]+)"/.exec(row);
    return m !== null && LOG_EVENTS.has(m[1]);
  });

  ctx.out(`最近 ${days} 天：${firstDay} 到 ${shanghaiDay(at)}（上海日，含今天）`);
  // What the period should have and no longer has, or never had.
  const kept = at - set.eventDays * DAY_MS;
  if (from < kept) ctx.out(`消息记录只保留 ${set.eventDays} 天，${clock(kept).slice(0, 16)} 之前的已经删掉，不在下面的数里。`);
  else if (all.length > 0 && all[0].at > from) ctx.out(`最早的一条消息记录是 ${clock(all[0].at).slice(0, 16)}，之前没有记录（还没开始用，或已经删掉）。`);
  const shortSends = Number.isInteger(set.sendDays) && set.sendDays < set.eventDays && from < at - set.sendDays * DAY_MS;
  if (costOnly) {
    if (shortSends) ctx.out(`发送记录只保留 ${set.sendDays} 天，“花了钱但没有确认发出回复”一块里，那之前的消息会多算。`);
    if (since === null) ctx.out('没有日志文件，token 和缓存这两块统计不了，只有账本里的次数和金额。');
    else if (since > from) ctx.out(`日志从 ${clock(since).slice(0, 16)} 开始，token 和缓存只从那时算起。`);
    return costSection(ctx, db, { from, at, lines, since, events, byKey, costs });
  }
  if (shortSends) ctx.out(`发送记录只保留 ${set.sendDays} 天，回复条数、每条花费和用时只算那之后的，没回答的条数会偏多。`);
  if (since === null) ctx.out('没有日志文件，token、搜索、图片、引用和截断这几项统计不了。');
  else if (since > from) ctx.out(`日志从 ${clock(since).slice(0, 16)} 开始，token、搜索、图片、引用和截断只从那时算起。`);
  if (set.provider === 'anthropic') ctx.out('金额都是本机按用量和价格估算的，和 Anthropic 控制台的账单可能有出入。');

  // By the day a cost was booked, as the budget counts it.
  const rows = db.prepare(`SELECT event_key AS k, local_day AS day, category, status, ${COST_SQL} AS micros FROM reservations WHERE local_day>=? AND local_day<=?`).all(firstDay, shanghaiDay(at));
  const [groups, kinds, byDay, uses] = [new Map(), new Map(), new Map(), new Map()];
  for (let i = 0; i < days; i += 1) byDay.set(shanghaiDay(from + i * DAY_MS), 0);
  for (const r of rows) {
    const ev = r.k === null ? null : byKey.get(r.k);
    add(groups, ev ? groupName(names, ev.groupKey) : NO_EVENT, r.micros);
    add(kinds, ev ? KIND_TEXT[kindOf(ev, costs.get(ev.key))] : NO_EVENT, r.micros);
    add(byDay, r.day, r.micros);
    add(uses, CATEGORY[r.category] ?? '其他', r.micros);
  }
  const total = sum(rows.map((r) => r.micros));
  const open = rows.filter((r) => r.status === 'held' || r.status === 'unsettled');
  const priced = (map) => ranked(map).filter(([, m]) => m > 0).map(([k, m]) => `${k}  ${usd(m)}  ${share(m, total)}`);
  ctx.out(`花费：共 ${usd(total)}${open.length ? `，其中 ${usd(sum(open.map((r) => r.micros)))} 是预留或没收到用量，按预留额算` : ''}`);
  section(ctx, '按用途', priced(uses));
  section(ctx, '按群', priced(groups));
  section(ctx, '按种类', priced(kinds));
  section(ctx, '按天', [...byDay].map(([d, m]) => `${d}  ${usd(m)}`));

  const replied = events.filter((e) => e.send?.replied);
  const without = events.filter((e) => isUnanswered(e.ev, e.kind, e.send));
  const asked = without.filter((e) => e.kind !== 'none');
  const unsorted = without.filter((e) => e.kind === 'none');
  const byReason = (list) => ranked(list.reduce((m, e) => (add(m, outcomeText(e.ev.state, e.ev.reason)), m), new Map())).map(([k, n]) => `${n} 条  ${k}`);
  ctx.out(`收到 ${events.length} 条消息，回复了 ${replied.length} 条${replied.length ? `（${ranked(replied.reduce((m, e) => (add(m, KIND_TEXT[e.kind]), m), new Map())).map(([k, n]) => `${k} ${n}`).join('，')}）` : ''}。`);
  const cost = spread(replied.map((e) => e.cost?.micros ?? 0));
  const time = spread(replied.map((e) => e.send.firstSentAt - e.ev.at));
  if (cost) ctx.out(`每条回复：花费平均 ${usd(cost.mean)}，九成在 ${usd(cost.p90)} 以内；从收到到发出平均 ${seconds(time.mean)}，九成在 ${seconds(time.p90)}以内。`);
  section(ctx, `没有回答的 @、回复她、叫名字：${asked.length} 条，按原因`, byReason(asked));
  if (unsorted.length > 0) section(ctx, `还没分类就丢掉的（不知道是不是找她）：${unsorted.length} 条，按原因`, byReason(unsorted));
  funnelSection(ctx, names, funnelFigures(events, byKey, costs));

  if (since !== null) logSection(ctx, logFigures(lines.filter((l) => l.t >= from && l.t <= at)));

  const alerts = new Map();
  for (const a of db.prepare('SELECT kind, COUNT(*) + SUM(suppressed) AS n FROM alerts WHERE at>=? GROUP BY kind').all(from)) add(alerts, FOLDED_ALERT.test(a.kind) ? FOLDED_ALERT_TEXT : say(ALERT_TEXT, a.kind), a.n);
  section(ctx, '告警（含合并的）', ranked(alerts).map(([k, n]) => `${n} 次  ${k}`));

  const m = monthFigures(db, set.budget, at);
  if (m) {
    ctx.out(`本期（${m.start} 到 ${m.next} 之前）：已花 ${usd(m.spentMicros)}，是月度预算 ${usd(m.monthlyMicros)} 的 ${share(m.spentMicros, m.monthlyMicros)}。`);
    ctx.out(`照本期到现在的平均速度，到期末约 ${usd(m.projectedMicros)}（只是按天数推算；${m.projectedMicros > m.monthlyMicros ? '会超过预算，但每天的额度会跟着减少' : '在预算以内'}）。`);
  }
  return 0;
}

export function cmdReport(ctx, { positional, flags }) {
  if (positional.length > 0) throw new CliError('用法：clo report [--cost] [--days 7]');
  const set = settingsOf(ctx);
  const days = wholeFlag(flags, '--days', {
    def: Math.min(DAYS_DEFAULT, set.eventDays), min: 1, max: set.eventDays, why: `消息记录只保留 ${set.eventDays} 天（retention.eventDays），更早的已经删掉。`,
  });
  return withJournal(ctx, (db) => {
    if (db === null) {
      ctx.out('还没有数据库（可洛第一次启动时创建），没有数可算。');
      return 0;
    }
    return report(ctx, db, set, days, { costOnly: flags['--cost'] === true });
  });
}
