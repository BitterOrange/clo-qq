// How tests/run-files.mjs splits test files into CI shards, and how the timing table it uses is built.
//
// The table is tests/shard-times.json: { "<environment key>": { "<repo-relative test path>": seconds } }. The keys are
// "linux-openrouter", "linux-anthropic" (the --provider the files run with, off Windows) and "windows". The seconds come
// from the per-file summary lines run-files prints ("PASS  tests/x.test.mjs  12 s  ..."), read out of GitHub Actions job
// logs by tests/tools/shard-times.mjs; a failing file's time counts too. They are what the CI runner took, not a bound.
//
// Assignment: greedy longest-processing-time first. Every file of the full sorted list gets a time from the table (a file
// the table does not know gets the median of that environment's table, or DEFAULT_SECONDS when it is empty); the files
// are taken longest first (ties by path, ascending) and each goes into the shard with the smallest total so far (ties to
// the lowest shard). The result depends only on the file list, the table and N, so every machine computes the same split.
import { readFileSync } from 'node:fs';

export const DEFAULT_SECONDS = 10;

// The table key for this platform and provider.
export function envKey(platform, provider) {
  if (platform === 'win32') return 'windows';
  return `linux-${provider ?? 'openrouter'}`;
}

export function median(values) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (v.length === 0) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 === 1 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

// Reads the table; a missing or unreadable file is an empty table (every file then gets DEFAULT_SECONDS).
export function readTable(file) {
  try {
    const t = JSON.parse(readFileSync(file, 'utf8'));
    return t && typeof t === 'object' && !Array.isArray(t) ? t : {};
  } catch {
    return {};
  }
}

// seconds for each file under one environment key, with the fallback for unknown files.
export function timesFor(files, table, key) {
  const known = table?.[key] && typeof table[key] === 'object' ? table[key] : {};
  const fallback = median(Object.values(known)) ?? DEFAULT_SECONDS;
  const out = new Map();
  for (const f of files) {
    const s = known[f];
    out.set(f, typeof s === 'number' && Number.isFinite(s) && s >= 0 ? s : fallback);
  }
  return { times: out, fallback };
}

// Splits files into n shards. Returns an array of n { files (sorted), seconds }.
export function assignShards(files, times, n) {
  if (!Number.isInteger(n) || n < 1) throw new Error('n must be a positive integer');
  const shards = Array.from({ length: n }, () => ({ files: [], seconds: 0 }));
  const order = [...new Set(files)].sort((a, b) => (times.get(b) - times.get(a)) || (a < b ? -1 : a > b ? 1 : 0));
  for (const f of order) {
    let best = 0;
    for (let i = 1; i < n; i += 1) if (shards[i].seconds < shards[best].seconds) best = i;
    shards[best].files.push(f);
    shards[best].seconds += times.get(f);
  }
  for (const s of shards) s.files.sort();
  return shards;
}

// The per-file lines of run-files' summary in a log (a GitHub Actions log puts a timestamp first). Returns
// [{ file, seconds }] in log order.
export function parseDurations(text) {
  const out = [];
  for (const line of text.replace(/^﻿/, '').split(/\r?\n/)) {
    const m = /(?:^|\s)(?:PASS|FAIL) {2}(tests\/\S+\.test\.mjs) {2}(\d+) s {2}/.exec(line);
    if (m) out.push({ file: m[1], seconds: Number(m[2]) });
  }
  return out;
}

// Builds the table from runs. runs: [{ key, text }], one per log; a file seen in several logs of the same key (two runs)
// gets the mean, rounded to 0.1 s. Keys and paths come out sorted so the JSON diff stays small.
export function buildTable(runs, base = {}) {
  const acc = new Map();
  for (const { key, text } of runs) {
    if (!acc.has(key)) acc.set(key, new Map());
    const m = acc.get(key);
    for (const { file, seconds } of parseDurations(text)) {
      if (!m.has(file)) m.set(file, []);
      m.get(file).push(seconds);
    }
  }
  const table = {};
  for (const key of [...new Set([...Object.keys(base), ...acc.keys()])].sort()) {
    if (!acc.has(key)) {
      table[key] = base[key];
      continue;
    }
    table[key] = {};
    for (const file of [...acc.get(key).keys()].sort()) {
      const v = acc.get(key).get(file);
      table[key][file] = Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10;
    }
  }
  return table;
}
