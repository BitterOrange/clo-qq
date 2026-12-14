// Size and age rotation of the two log files in .runtime/logs. Nothing here may throw: a log that cannot be rotated
// now (a reader on Windows holds it, a full disk) is tried again on the next tick, and the bot carries on.
import { closeSync, copyFileSync, openSync, readdirSync, readSync, renameSync, rmSync, statSync, truncateSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const DAY = 86400000;

// events.jsonl: 10 MB a generation, 5 generations. gateway.log: 20 MB, 3. Generations older than logDays go.
export const LOG_LIMITS = Object.freeze({
  events: Object.freeze({ maxBytes: 10 * 1024 * 1024, keep: 5 }),
  output: Object.freeze({ maxBytes: 20 * 1024 * 1024, keep: 3 }),
});
export const DEFAULT_LOG_DAYS = 30;

const sizeOf = (file) => {
  try {
    return statSync(file).size;
  } catch {
    return null;
  }
};

// The t of the first line of a JSONL log, or null. Reads at most 1 KiB.
export function firstLineTime(file) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(1024);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const line = buf.subarray(0, n).toString('utf8').split(/\r?\n/)[0];
    const t = JSON.parse(line)?.t;
    return Number.isFinite(t) ? t : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// The generations file.1 .. file.N that exist, as [n, path], with any number (an older build or a larger keep).
function generations(file) {
  const dir = dirname(file);
  const base = basename(file);
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!name.startsWith(`${base}.`)) continue;
    const rest = name.slice(base.length + 1);
    if (/^[1-9]\d{0,3}$/.test(rest)) out.push([Number(rest), join(dir, name)]);
  }
  return out.sort((a, b) => a[0] - b[0]);
}

const removeQuietly = (file) => {
  try {
    rmSync(file, { force: true });
    return true;
  } catch {
    return false;
  }
};

// Drops generations past keep and those last written more than maxAgeDays ago. Returns how many went.
function pruneGenerations(file, { keep, maxAgeDays, at }) {
  let removed = 0;
  for (const [n, path] of generations(file)) {
    let old = false;
    try {
      old = at - statSync(path).mtimeMs > maxAgeDays * DAY;
    } catch {
      continue;
    }
    if ((n > keep || old) && removeQuietly(path)) removed += 1;
  }
  return removed;
}

// Shifts file.N-1 to file.N (dropping what falls past keep), so file.1 is free.
function shift(file, keep) {
  for (const [n, path] of generations(file).reverse()) {
    if (n >= keep) {
      removeQuietly(path);
      continue;
    }
    renameSync(path, `${file}.${n + 1}`);
  }
}

/**
 * Rotates file when it is larger than maxBytes, or when startedAt(file) says its first entry is older than maxAgeDays.
 * mode 'rename' moves the file to file.1: right for a log every writer opens again for each line (events.jsonl).
 * mode 'copy' copies it to file.1 and truncates it in place: for a log a process holds open with O_APPEND (gateway.log,
 * the bot's own stdout and stderr), whose writes then land at the new end. Called from that process itself, a
 * synchronous copy and truncate leaves no gap for its own writes.
 * Returns { rotated, removed, error }; never throws.
 */
export function rotateLog(file, { maxBytes, keep, maxAgeDays = DEFAULT_LOG_DAYS, mode = 'rename', startedAt = null, now = Date.now } = {}) {
  const at = now();
  const out = { rotated: false, removed: 0, error: null };
  try {
    const size = sizeOf(file);
    const first = size && startedAt ? startedAt(file) : null;
    const due = size !== null && size > 0 && (size > maxBytes || (first !== null && at - first > maxAgeDays * DAY));
    if (due) {
      shift(file, keep);
      if (mode === 'copy') {
        copyFileSync(file, `${file}.1`);
        truncateSync(file, 0);
      } else {
        renameSync(file, `${file}.1`);
      }
      out.rotated = true;
    }
  } catch {
    out.error = 'rotate';
  }
  try {
    out.removed = pruneGenerations(file, { keep, maxAgeDays, at });
  } catch {
    out.error ??= 'prune';
  }
  return out;
}

// The two logs of one .runtime/logs folder, as the bot rotates them on its janitor tick. gatewayLog: the caller is the
// process whose stdout is that file, so it may copy and truncate it.
export function rotateRuntimeLogs({ eventLog, gatewayLog = null, logDays = DEFAULT_LOG_DAYS, now = Date.now }) {
  const events = rotateLog(eventLog, { ...LOG_LIMITS.events, maxAgeDays: logDays, startedAt: firstLineTime, now });
  const output = gatewayLog ? rotateLog(gatewayLog, { ...LOG_LIMITS.output, maxAgeDays: logDays, mode: 'copy', now }) : null;
  return { events, output };
}
