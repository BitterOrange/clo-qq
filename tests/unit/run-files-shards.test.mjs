// tests/run-files.mjs --shard: files are split by recorded duration (tests/shard-times.json), longest first into the
// least-loaded shard. Checks the partition, determinism, the median fallback, the balance on the real table, --exclude
// and the CI matrix that uses it. Offline: nothing runs but run-files --list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanChildEnv } from '../harness/clean-env.mjs';
import { assignShards, buildTable, DEFAULT_SECONDS, envKey, median, parseDurations, readTable, timesFor } from '../tools/shards.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const TABLE = readTable(join(ROOT, 'tests', 'shard-times.json'));
const ls = (d) => readdirSync(join(ROOT, d)).filter((n) => n.endsWith('.test.mjs')).map((n) => `${d}/${n}`);
const ALL = ['tests/e2e-own', 'tests/seam', 'tests/unit'].flatMap(ls).sort();
const E2E = ls('tests/e2e-own').sort();

function roundRobin(files, times, n) {
  return Array.from({ length: n }, (_, k) => files.filter((_, i) => i % n === k).reduce((a, f) => a + times.get(f), 0));
}

function runList(args) {
  const r = spawnSync(process.execPath, [join(ROOT, 'tests', 'run-files.mjs'), '--list', ...args], { cwd: ROOT, encoding: 'utf8', env: cleanChildEnv() });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  return { header: lines[0], files: lines.slice(1).map((l) => l.trim().split(/\s+/).pop()) };
}

test('every file lands in exactly one shard, for several N, on each table key', () => {
  for (const key of ['linux-openrouter', 'linux-anthropic', 'windows', 'no-such-key']) {
    const { times } = timesFor(ALL, TABLE, key);
    for (const n of [1, 2, 3, 4, 7, ALL.length + 3]) {
      const shards = assignShards(ALL, times, n);
      assert.equal(shards.length, n);
      const seen = shards.flatMap((s) => s.files);
      assert.equal(seen.length, ALL.length, `${key} ${n}: no file twice`);
      assert.deepEqual([...new Set(seen)].sort(), ALL, `${key} ${n}: union is every file`);
      for (const s of shards) assert.deepEqual(s.files, [...s.files].sort(), 'each shard runs in path order');
    }
  }
});

test('the split is deterministic: same list and table, same shards, whatever order the list came in', () => {
  const { times } = timesFor(ALL, TABLE, 'linux-openrouter');
  const a = assignShards(ALL, times, 3);
  const b = assignShards([...ALL].reverse(), new Map([...times].reverse()), 3);
  assert.deepEqual(a, b);
  // Ties go by path, then to the lowest shard: equal times reduce to round-robin over the sorted list.
  const eq = new Map(ALL.map((f) => [f, 5]));
  assert.deepEqual(assignShards(ALL, eq, 2)[0].files, ALL.filter((_, i) => i % 2 === 0));
});

test('a file the table does not know gets the median of that key; an empty key gets the default', () => {
  const table = { k: { 'tests/a.test.mjs': 1, 'tests/b.test.mjs': 4, 'tests/c.test.mjs': 100 } };
  const { times, fallback } = timesFor(['tests/a.test.mjs', 'tests/new.test.mjs'], table, 'k');
  assert.equal(fallback, 4);
  assert.equal(times.get('tests/new.test.mjs'), 4);
  assert.equal(times.get('tests/a.test.mjs'), 1, 'positive control: a known file keeps its own time');
  assert.equal(timesFor(['tests/x.test.mjs'], {}, 'k').times.get('tests/x.test.mjs'), DEFAULT_SECONDS);
  assert.equal(median([3, 1, 2, 10]), 2.5);
  assert.equal(median([]), null);
});

test('the environment key follows the platform and the provider', () => {
  assert.equal(envKey('linux', undefined), 'linux-openrouter');
  assert.equal(envKey('linux', 'anthropic'), 'linux-anthropic');
  assert.equal(envKey('win32', null), 'windows');
  for (const key of ['linux-openrouter', 'linux-anthropic', 'windows']) assert.ok(Object.keys(TABLE[key] ?? {}).length > 0, `the table has ${key}`);
});

test('on the recorded table the split is far more even than round-robin', () => {
  for (const [key, files, n] of [['linux-openrouter', ALL, 2], ['linux-anthropic', E2E, 2], ['windows', ALL, 3]]) {
    const { times } = timesFor(files, TABLE, key);
    const lpt = assignShards(files, times, n).map((s) => s.seconds);
    const rr = roundRobin(files, times, n);
    const spread = (v) => Math.max(...v) - Math.min(...v);
    const longest = Math.max(...files.map((f) => times.get(f)));
    assert.ok(Math.max(...lpt) < Math.max(...rr), `${key}: the longest shard is shorter than round-robin's (${Math.max(...lpt)} vs ${Math.max(...rr)})`);
    assert.ok(spread(lpt) <= longest, `${key}: shards differ by at most one file's time`);
    assert.ok(spread(lpt) < spread(rr), `${key}: tighter than round-robin`);
    assert.ok(lpt.every((s) => s > 0), `${key}: no shard is empty`);
  }
});

test('--list prints each shard; the Anthropic e2e shards are non-empty, disjoint, and close in expected time', () => {
  const one = runList(['--provider', 'anthropic', '--shard', '1/2', 'tests/e2e-own']);
  const two = runList(['--provider', 'anthropic', '--shard', '2/2', 'tests/e2e-own']);
  const whole = runList(['--provider', 'anthropic', 'tests/e2e-own']);
  assert.ok(one.files.length > 0 && two.files.length > 0);
  assert.deepEqual([...one.files, ...two.files].sort(), whole.files);
  assert.equal(new Set([...one.files, ...two.files]).size, whole.files.length);
  const secs = [one, two].map(({ header }) => Number(/expected about (\d+) s/.exec(header)?.[1]));
  const key = envKey(process.platform, 'anthropic');
  assert.ok(one.header.includes(`by recorded duration (tests/shard-times.json, key ${key}`), one.header);
  const { times } = timesFor(whole.files, TABLE, key);
  assert.ok(Math.abs(secs[0] - secs[1]) <= Math.max(...whole.files.map((f) => times.get(f))) + 1, `close: ${secs}`);
  if (key === 'linux-anthropic') assert.ok(Math.abs(secs[0] - secs[1]) <= 0.1 * Math.max(...secs), `within 10% on Linux: ${secs}`);
  assert.doesNotMatch(whole.header, /shard/, 'without --shard nothing about shards is said');
});

test('--exclude drops the file after the split, so no other file changes shard', () => {
  const before = [1, 2, 3].map((k) => runList(['--shard', `${k}/3`, 'tests/e2e-own', 'tests/unit']).files);
  // The victim comes from the shard with most files, so that shard is not left empty.
  const big = before.reduce((best, f, i) => (f.length > before[best].length ? i : best), 0);
  const victim = before[big][0];
  const after = [1, 2, 3].map((k) => runList(['--exclude', victim, '--shard', `${k}/3`, 'tests/e2e-own', 'tests/unit']).files);
  for (let i = 0; i < 3; i += 1) assert.deepEqual(after[i], before[i].filter((f) => f !== victim), `shard ${i + 1}`);
  assert.ok(before[big].includes(victim) && !after[big].includes(victim), 'positive control: the file was there and is gone');
});

test('the table builder reads run-files summary lines out of a CI log and averages runs', () => {
  const log = [
    '﻿2026-01-01T00:00:00.0Z Current runner version',
    '2026-01-01T00:00:01.0Z PASS  tests/unit/a.test.mjs  12 s  3 pass, 0 fail, 0 cancelled, 0 not run, 0 todo',
    '2026-01-01T00:00:01.0Z FAIL  tests/e2e-own/b.test.mjs  5 s  1 pass, 1 fail, 0 cancelled, 0 not run, 0 todo  (exit 1)\r',
    '2026-01-01T00:00:01.0Z === tests/unit/c.test.mjs',
  ].join('\n');
  assert.deepEqual(parseDurations(log), [{ file: 'tests/unit/a.test.mjs', seconds: 12 }, { file: 'tests/e2e-own/b.test.mjs', seconds: 5 }]);
  const t = buildTable([{ key: 'x', text: log }, { key: 'x', text: log.replace('12 s', '13 s') }], { y: { 'tests/q.test.mjs': 2 } });
  assert.deepEqual(t, { x: { 'tests/e2e-own/b.test.mjs': 5, 'tests/unit/a.test.mjs': 12.5 }, y: { 'tests/q.test.mjs': 2 } });
});

test('the table holds only test paths and seconds', () => {
  for (const [key, m] of Object.entries(TABLE)) {
    assert.match(key, /^(linux-openrouter|linux-anthropic|windows)$/);
    for (const [f, s] of Object.entries(m)) {
      assert.match(f, /^tests\/(e2e-own|seam|unit)\/[\w.-]+\.test\.mjs$/);
      assert.ok(typeof s === 'number' && s >= 0, f);
    }
  }
});

test('CI: the Anthropic e2e run is two shards, and every Linux shard set covers 1..N', () => {
  const yml = readFileSync(join(ROOT, '.github', 'workflows', 'tests.yml'), 'utf8');
  const rows = [...yml.matchAll(/^ {10}- \{ label: (.+?), provider: (\w+), shard: (\d+), of: (\d+), paths: ([^}]+?) \}$/gm)]
    .map((m) => ({ label: m[1].replace(/^'|'$/g, ''), provider: m[2], shard: Number(m[3]), of: Number(m[4]), paths: m[5] }));
  const anth = rows.filter((r) => r.provider === 'anthropic');
  assert.deepEqual(anth.map((r) => r.label), ['mock Anthropic, e2e only (1/2)', 'mock Anthropic, e2e only (2/2)']);
  assert.deepEqual(anth.map((r) => [r.shard, r.of, r.paths]), [[1, 2, 'tests/e2e-own'], [2, 2, 'tests/e2e-own']]);
  for (const p of ['openrouter', 'anthropic']) {
    const r = rows.filter((x) => x.provider === p);
    assert.deepEqual(r.map((x) => x.shard), Array.from({ length: r[0].of }, (_, i) => i + 1), p);
  }
  assert.match(yml, /tests\/run-files\.mjs --provider \$\{\{ matrix\.provider \}\} --shard \$\{\{ matrix\.shard \}\}\/\$\{\{ matrix\.of \}\}/);
});
