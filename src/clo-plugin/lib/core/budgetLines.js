// Today's budget lines (CLAUDE.md 8.2). Pure: the ledger, clo status and /clo usage read the same lines.
//
// Without budget.monthlyUsd the lines are the configured ones, fixed every day. With it (user's decision, 2026-12-21),
// today's whole line is what is left of the month spread over the days left, the reset day's included:
//   (monthlyUsd - spent this month before today) / days left
// Set once a Shanghai day starts and the same all day, as only days before today count. A day that spent more leaves
// less for the days after, one that spent less leaves more. The tiers keep the configured shares of dailyUsd:
// interjectUsd / dailyUsd of today's line, and so on, so dailyUsd and the tiers say only how a day is split.
// A reply is let through while the day's spend is below a line (ledger.js), so a day can end above its line by about
// one turn; the next days take that back.

const DAY_MS = 24 * 3600000;

export const MONTH_RESET_DAY_DEFAULT = 1;
const TIERS = ['interjectUsd', 'searchUsd', 'namedUsd', 'addressedUsd', 'dailyUsd'];

const ymd = (day) => day.split('-').map(Number);
const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const dayOf = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
// The reset day in a month: a day the month does not have is its last.
const resetIn = (y, m, resetDay) => dayOf(y, m, Math.min(resetDay, daysInMonth(y, m)));

export const monthlyOn = (budget) => typeof budget?.monthlyUsd === 'number' && Number.isFinite(budget.monthlyUsd) && budget.monthlyUsd > 0;
export const resetDayOf = (budget) => (Number.isInteger(budget?.monthResetDay) ? budget.monthResetDay : MONTH_RESET_DAY_DEFAULT);

// The budget month a Shanghai day (YYYY-MM-DD) is in: its first day, the next month's first day, and the days left
// from day on (day included). resetDay 1..31.
export function budgetMonthOf(day, resetDay = MONTH_RESET_DAY_DEFAULT) {
  const [y, m] = ymd(day);
  const here = resetIn(y, m, resetDay);
  let start;
  if (day >= here) start = here;
  else start = m === 1 ? resetIn(y - 1, 12, resetDay) : resetIn(y, m - 1, resetDay);
  const [sy, sm] = ymd(start);
  const next = sm === 12 ? resetIn(sy + 1, 1, resetDay) : resetIn(sy, sm + 1, resetDay);
  const daysLeft = Math.round((Date.parse(`${next}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / DAY_MS);
  return { start, next, daysLeft };
}

// budget: the effective budget block. monthSpentBeforeMicros: the month's spend on the days before today (the ledger's
// figure), used only with monthlyUsd. -> micro-USD lines { interject, search, named, addressed, daily }, and with
// monthlyUsd also { monthly, monthSpentBefore, daysLeft, start, next }.
export function budgetLinesOf(budget, { day, monthSpentBeforeMicros = 0 } = {}) {
  const fixed = Object.fromEntries(TIERS.map((k) => [k, Math.round((budget?.[k] ?? 0) * 1e6)]));
  const out = {
    interject: fixed.interjectUsd,
    search: fixed.searchUsd,
    named: fixed.namedUsd,
    addressed: fixed.addressedUsd,
    daily: fixed.dailyUsd,
  };
  if (!monthlyOn(budget) || typeof day !== 'string') return out;
  const month = budgetMonthOf(day, resetDayOf(budget));
  const monthly = Math.round(budget.monthlyUsd * 1e6);
  const spentBefore = Math.max(0, Math.round(monthSpentBeforeMicros));
  const daily = Math.floor(Math.max(0, monthly - spentBefore) / month.daysLeft);
  // The configured split, as shares of dailyUsd. A dailyUsd of 0 leaves every line at 0.
  const share = (k) => (fixed.dailyUsd > 0 ? Math.floor((daily * fixed[k]) / fixed.dailyUsd) : 0);
  return {
    interject: share('interjectUsd'),
    search: share('searchUsd'),
    named: share('namedUsd'),
    addressed: daily,
    daily,
    monthly,
    monthSpentBefore: spentBefore,
    daysLeft: month.daysLeft,
    start: month.start,
    next: month.next,
  };
}
