// clo report: where the money went and how the answers went over the last days, as numbers only, from clo.db and
// events.jsonl. Read-only (journal.mjs). Days are Shanghai days, today's included.
import { CliError, usd } from './common.mjs';
import {
  clock, COST_SQL, DAY_MS, groupName, groupNames, isNum, isUnanswered, KIND_TEXT, kindOf, loadCosts, loadEvents, loadSends, readLog, seconds,
  settingsOf, wholeFlag, withJournal,
} from './journal.mjs';
import { ALERT_TEXT, FOLDED_ALERT, FOLDED_ALERT_TEXT, IMAGE_STATES, outcomeText, say, SEARCH_REASONS } from './reasons.mjs';
import { budgetMonthOf, monthlyOn, resetDayOf } from '../clo-plugin/lib/core/budgetLines.js';
import { shanghaiDay, shanghaiDayStart } from '../clo-plugin/lib/core/ids.js';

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

const LOG_EVENTS = new Set(['turn_usage', 'turn_model', 'turn_length', 'turn_source', 'search_inline_claim', 'search_inline', 'search_decision', 'search_call', 'image_read']);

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
      default: break;
    }
  }
  // Sonar's answers carry a source line whenever its search gave one, and log no turn_source line.
  const cited = sourced.size + [...found].filter((id) => !sourced.has(id) && !unsourced.has(id)).length;
  return { usage, cut: cut.size, search: { offered: offered.size, refused, made, failed, cited }, pictures, shrunk };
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
}

function report(ctx, db, set, days) {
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
  if (Number.isInteger(set.sendDays) && set.sendDays < set.eventDays && from < at - set.sendDays * DAY_MS) {
    ctx.out(`发送记录只保留 ${set.sendDays} 天，回复条数、每条花费和用时只算那之后的，没回答的条数会偏多。`);
  }
  if (since === null) ctx.out('没有日志文件，token、搜索、图片和截断这几项统计不了。');
  else if (since > from) ctx.out(`日志从 ${clock(since).slice(0, 16)} 开始，token、搜索、图片和截断只从那时算起。`);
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
  if (positional.length > 0) throw new CliError('用法：clo report [--days 7]');
  const set = settingsOf(ctx);
  const days = wholeFlag(flags, '--days', {
    def: Math.min(DAYS_DEFAULT, set.eventDays), min: 1, max: set.eventDays, why: `消息记录只保留 ${set.eventDays} 天（retention.eventDays），更早的已经删掉。`,
  });
  return withJournal(ctx, (db) => {
    if (db === null) {
      ctx.out('还没有数据库（可洛第一次启动时创建），没有数可算。');
      return 0;
    }
    return report(ctx, db, set, days);
  });
}
