// Identifiers and time buckets. Pure, except crashpoint.
import { createHmac } from 'node:crypto';

const SHANGHAI_OFFSET_MS = 8 * 3600000;

export function hmacKey(salt, value) {
  if (typeof salt !== 'string' || !salt) throw new TypeError('hmacKey: salt required');
  if (typeof value !== 'string' || !value) throw new TypeError('hmacKey: value required');
  return createHmac('sha256', salt).update(value, 'utf8').digest('hex').slice(0, 32);
}

// The sender id of a private message goes into the path of the one request that answers it
// (/v2/users/{id}/messages). An id that is only dots is not kept as a path segment by the HTTP client, so the request
// would go to another path. An id with a slash, a backslash, a control character or whitespace, or one longer than
// this, is refused with it. None of these is a usable identity: the message gets nothing (hardening, 2026-12-24; what
// a real sender id looks like beyond the ones seen is not known).
export const DIRECT_ID_MAX_CHARS = 128;
export function usableDirectId(id) {
  if (typeof id !== 'string' || id.length === 0 || id.length > DIRECT_ID_MAX_CHARS) return false;
  return !/^\.+$/.test(id) && !/[/\\\s\p{Cc}]/u.test(id);
}

export function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function shanghaiDay(ms) {
  return new Date(ms + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
}

// Epoch ms of 00:00 Asia/Shanghai on the day containing ms.
export function shanghaiDayStart(ms) {
  return Date.parse(`${shanghaiDay(ms)}T00:00:00.000Z`) - SHANGHAI_OFFSET_MS;
}

export function hourBucket(ms) {
  return Math.floor(ms / 3600000);
}

// The once-a-day usage warning (owner's decision, 2026-12-24): one counter per group and Shanghai day, claimed by the
// exit and read by the console, and one day-wide counter set when QQ judged a part carrying the line a violation
// (40034006), after which no group gets the line that day. Both are kept until the day after has ended.
export const usageWarnCounter = (groupKey, ms) => `usage_warn:${groupKey}:${shanghaiDay(ms)}`;
export const usageWarnHoldCounter = (ms) => `usage_warn_violation:${shanghaiDay(ms)}`;
export const usageWarnExpiry = (ms) => shanghaiDayStart(ms) + 2 * 24 * 3600000;

function minutesOf(hhmm) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm ?? '');
  if (!m) throw new RangeError(`bad time ${hhmm}`);
  return Number(m[1]) * 60 + Number(m[2]);
}

export function isQuietHours(ms, quietHours) {
  if (quietHours.timezone !== 'Asia/Shanghai') throw new RangeError(`unsupported timezone ${quietHours.timezone}`);
  const start = minutesOf(quietHours.start);
  const end = minutesOf(quietHours.end);
  if (start === end) return false;
  const d = new Date(ms + SHANGHAI_OFFSET_MS);
  const t = d.getUTCHours() * 60 + d.getUTCMinutes();
  return start < end ? t >= start && t < end : t >= start || t < end;
}

export const CRASH_POINTS = ['after_claim', 'deciding', 'approved', 'dispatching', 'before_post', 'after_post', 'before_settle'];

export function crashpoint(name) {
  if (process.env.CLO_TEST_ROOT && process.env.CLO_TEST_CRASH_AT === name) process.exit(77);
}
