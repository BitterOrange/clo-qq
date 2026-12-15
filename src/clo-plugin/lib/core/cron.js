// Five-field cron expressions for the price fetch (prices.fetchCron), read in Asia/Shanghai. Pure, no dependency.
// Fields: minute hour day-of-month month day-of-week. Each takes *, n, a-b, lists of those, */n and a-b/n.
// Day of week is 0-7, 0 and 7 both Sunday. Month and weekday names are refused. As in Vixie cron, when both
// day-of-month and day-of-week are restricted (do not start with *), a day matching either one is enough.
// Project rule: the minute field is one number, so an expression runs at most 24 times a day.

const SHANGHAI_OFFSET_MS = 8 * 3600000;
const MINUTE = 60000;
const DAY = 86400000;
const SEARCH_DAYS = 366;

const FIELDS = [
  { name: 'minute', min: 0, max: 59 },
  { name: 'hour', min: 0, max: 23 },
  { name: 'dayOfMonth', min: 1, max: 31 },
  { name: 'month', min: 1, max: 12 },
  { name: 'dayOfWeek', min: 0, max: 7 },
];

const NUM = /^\d{1,2}$/;

function parseField(text, { min, max }) {
  const out = new Set();
  for (const part of text.split(',')) {
    const m = /^(\*|\d{1,2}(?:-\d{1,2})?)(?:\/(\d{1,2}))?$/.exec(part);
    if (!m) return null;
    let lo = min;
    let hi = max;
    if (m[1] !== '*') {
      const [a, b] = m[1].split('-');
      lo = Number(a);
      hi = b === undefined ? (m[2] === undefined ? lo : max) : Number(b);
    }
    const step = m[2] === undefined ? 1 : Number(m[2]);
    if (!(lo >= min && hi <= max && lo <= hi && step >= 1)) return null;
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

/**
 * { ok: true, cron } or { ok: false, error }. cron: { minute, hour, dayOfMonth, month, dayOfWeek } as sets, and
 * domRestricted / dowRestricted for the either-day rule.
 */
export function parseCron(expr) {
  if (typeof expr !== 'string') return { ok: false, error: 'must be a string' };
  const parts = expr.trim().split(/\s+/);
  if (parts.length !== 5 || parts[0] === '') return { ok: false, error: 'must have 5 fields: minute hour day-of-month month day-of-week' };
  if (!NUM.test(parts[0])) return { ok: false, error: 'the minute field must be one number (at most 24 runs a day)' };
  const cron = {};
  for (let i = 0; i < 5; i += 1) {
    const set = parseField(parts[i], FIELDS[i]);
    if (!set) return { ok: false, error: `bad ${FIELDS[i].name} field: ${parts[i].slice(0, 20)}` };
    cron[FIELDS[i].name] = set;
  }
  if (cron.dayOfWeek.has(7)) {
    cron.dayOfWeek.delete(7);
    cron.dayOfWeek.add(0);
  }
  cron.domRestricted = !parts[2].startsWith('*');
  cron.dowRestricted = !parts[4].startsWith('*');
  // An expression no day can match (e.g. "0 4 31 2 *") would leave the fetcher silently off: refused.
  if (!matchesSomeDay(cron)) return { ok: false, error: 'no day ever matches this expression' };
  return { ok: true, cron };
}

// 28 years hold every pairing of a date (29 February too) with a weekday, so a day that never comes in them never comes.
const CYCLE_START = Date.UTC(2000, 0, 1);
const CYCLE_DAYS = Math.round((Date.UTC(2028, 0, 1) - CYCLE_START) / DAY);
function matchesSomeDay(cron) {
  for (let i = 0; i < CYCLE_DAYS; i += 1) if (dayMatches(cron, new Date(CYCLE_START + i * DAY))) return true;
  return false;
}

function dayMatches(cron, d) {
  if (!cron.month.has(d.getUTCMonth() + 1)) return false;
  const dom = cron.dayOfMonth.has(d.getUTCDate());
  const dow = cron.dayOfWeek.has(d.getUTCDay());
  if (cron.domRestricted && cron.dowRestricted) return dom || dow;
  return dom && dow;
}

/** Whether the minute that holds ms matches, read in Asia/Shanghai (UTC+8, no daylight saving). */
export function cronMatches(cron, ms) {
  const d = new Date(ms + SHANGHAI_OFFSET_MS);
  return cron.minute.has(d.getUTCMinutes()) && cron.hour.has(d.getUTCHours()) && dayMatches(cron, d);
}

/** The start of the next matching minute strictly after ms, searched at most 366 days ahead; null when none. */
export function cronNextAfter(cron, ms) {
  const local = ms + SHANGHAI_OFFSET_MS;
  const dayStart = Math.floor(local / DAY) * DAY;
  const hours = [...cron.hour].sort((a, b) => a - b);
  const minutes = [...cron.minute].sort((a, b) => a - b);
  for (let i = 0; i <= SEARCH_DAYS; i += 1) {
    const start = dayStart + i * DAY;
    if (!dayMatches(cron, new Date(start))) continue;
    for (const h of hours) {
      for (const m of minutes) {
        const t = start + h * 3600000 + m * MINUTE;
        if (t > local) return t - SHANGHAI_OFFSET_MS;
      }
    }
  }
  return null;
}

/** The default schedule: daily at 04:MM Shanghai time, MM taken from a per-install hex seed so installs spread out. */
export function defaultFetchCron(seedHex) {
  const n = typeof seedHex === 'string' && /^[0-9a-f]{8}/i.test(seedHex) ? Number.parseInt(seedHex.slice(0, 8), 16) : 0;
  return `${n % 60} 4 * * *`;
}

/** prices.fetchCron as the bot runs it: absent or "default" gives the default, "" gives null (off), else itself. */
export function resolveFetchCron(value, seedHex) {
  if (value === undefined || value === null || value === 'default') return defaultFetchCron(seedHex);
  if (value === '') return null;
  return value;
}
