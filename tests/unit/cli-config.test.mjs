// clo config show | set | unset (user's decision, 2026-12-21). Offline: a temp root, no .env read, no network.
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import '../harness/net-guard.mjs';
import { baseConfig, clo, configOf, effectiveOf, makeRoot } from './_cli-helper.mjs';

const roots = [];
const root = (label, cfg = baseConfig()) => {
  const r = makeRoot(label, cfg);
  roots.push(r);
  return r.root;
};
after(() => roots.forEach((r) => r.cleanup()));

test('show: every setting with its value or its default and what it means', async () => {
  const r = root('cfg-show');
  const res = await clo(r, ['config', 'show']);
  assert.equal(res.code, 0, res.err);
  assert.match(res.out, /\[budget\]/);
  assert.match(res.out, /budget\.monthlyUsd = 未写，默认 不写：不按月/, 'the test config leaves the monthly budget out');
  assert.match(res.out, /budget\.monthResetDay = 未写，默认 1/);
  assert.match(res.out, /budget\.addressedUsd = 2\.5（配置）/);
  assert.match(res.out, /search\.perDay = 20（配置）/);
  assert.match(res.out, /search\.perAnswer = 未写，默认 2（按在用的搜索接口）/);
  assert.match(res.out, /mode = "dry-run"（配置）\n {6}模式[^\n]*改：clo mode live/);
  // One section.
  const one = await clo(r, ['config', 'show', 'search']);
  assert.equal(one.code, 0);
  assert.match(one.out, /search\.perDay/);
  assert.doesNotMatch(one.out, /budget\./);
  assert.equal((await clo(r, ['config', 'show', 'nosuch'])).code, 1);
});

test('set: one key, a backup of the file before, the whole file checked and applied', async () => {
  const r = root('cfg-set');
  const before = readFileSync(join(r, 'config.json'), 'utf8');
  assert.equal(existsSync(join(r, 'config.json.bak')), false);
  const res = await clo(r, ['config', 'set', 'budget.monthlyUsd', '90']);
  assert.equal(res.code, 0, `${res.out}${res.err}`);
  assert.match(res.out, /已改：budget\.monthlyUsd （未写） → 90/);
  assert.equal(configOf(r).budget.monthlyUsd, 90);
  assert.equal(effectiveOf(r).budget.monthlyUsd, 90, 'applied');
  assert.equal(effectiveOf(r).budget.monthResetDay, 1, 'the reset day defaults to 1');
  assert.equal(readFileSync(join(r, 'config.json.bak'), 'utf8'), before, 'the backup is the file before');
  if (process.platform !== 'win32') assert.equal(statSync(join(r, 'config.json.bak')).mode & 0o777, 0o600);
  // Every other key is as it was.
  const { budget: b1, ...rest1 } = JSON.parse(before);
  const { budget: b2, ...rest2 } = configOf(r);
  assert.deepEqual(rest2, rest1);
  assert.deepEqual({ ...b2, monthlyUsd: undefined }, { ...b1, monthlyUsd: undefined });

  assert.equal((await clo(r, ['config', 'set', 'budget.monthResetDay', '15'])).code, 0);
  assert.equal(effectiveOf(r).budget.monthResetDay, 15);
  assert.equal((await clo(r, ['config', 'set', 'search.perDay', '50'])).code, 0, 'no ceiling on the searches a day');
  assert.equal(configOf(r).search.perDay, 50);
  assert.equal((await clo(r, ['config', 'set', 'names', '["可洛","Clo"]'])).code, 0);
  assert.deepEqual(configOf(r).names, ['可洛', 'Clo']);
});

test('set: a bad value changes nothing; a value the whole-file check refuses changes nothing', async () => {
  const r = root('cfg-bad');
  const before = readFileSync(join(r, 'config.json'), 'utf8');
  for (const [path, value] of [['budget.monthlyUsd', 'abc'], ['budget.monthResetDay', '1.5'], ['names', '[oops']]) {
    const res = await clo(r, ['config', 'set', path, value]);
    assert.equal(res.code, 1, `${path}=${value}`);
    assert.equal(readFileSync(join(r, 'config.json'), 'utf8'), before, `${path}=${value}`);
  }
  for (const [path, value] of [['budget.monthResetDay', '32'], ['budget.monthlyUsd', '-1'], ['search.perDay', '0'], ['search.perAnswer', '3']]) {
    const res = await clo(r, ['config', 'set', path, value]);
    assert.equal(res.code, 1, `${path}=${value}`);
    assert.equal(readFileSync(join(r, 'config.json'), 'utf8'), before, `${path}=${value}: the file is unchanged`);
  }
  // Control in the same run: a good value goes in.
  assert.equal((await clo(r, ['config', 'set', 'budget.monthResetDay', '31'])).code, 0);
  assert.equal(configOf(r).budget.monthResetDay, 31);
});

test('set refuses what other commands own, and keys it does not know', async () => {
  const r = root('cfg-owned');
  const before = readFileSync(join(r, 'config.json'), 'utf8');
  for (const [path, hint] of [['mode', /clo mode live/], ['claudeModel.id', /clo model set-primary/], ['searchProvider', /clo search enable/]]) {
    const res = await clo(r, ['config', 'set', path, 'x']);
    assert.equal(res.code, 1, path);
    assert.match(res.err, hint, path);
  }
  const unknown = await clo(r, ['config', 'set', 'qq.appId', 'X']);
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /不改这一项/);
  assert.equal(readFileSync(join(r, 'config.json'), 'utf8'), before);
});

test('unset: back to the default; a required key cannot be unset', async () => {
  const cfg = baseConfig();
  cfg.search = { ...cfg.search, perAnswer: 2 };
  const r = root('cfg-unset', cfg);
  const res = await clo(r, ['config', 'unset', 'search.perAnswer']);
  assert.equal(res.code, 0, `${res.out}${res.err}`);
  assert.equal('perAnswer' in configOf(r).search, false);
  assert.match((await clo(r, ['config', 'show', 'search'])).out, /search\.perAnswer = 未写，默认 2/);
  const before = readFileSync(join(r, 'config.json'), 'utf8');
  const required = await clo(r, ['config', 'unset', 'budget.dailyUsd']);
  assert.equal(required.code, 1);
  assert.match(required.err, /必填项/);
  assert.equal(readFileSync(join(r, 'config.json'), 'utf8'), before);
});

test('the hourly limits per person: shown with their defaults, set, refused when bad, and unset again', async () => {
  const r = root('cfg-limits');
  const show = await clo(r, ['config', 'show', 'limits']);
  assert.match(show.out, /limits\.repliesPerPersonPerHour = 未写，默认 20/);
  assert.match(show.out, /limits\.picturesPerPersonPerHour = 未写，默认 10/);
  assert.equal((await clo(r, ['config', 'set', 'limits.picturesPerPersonPerHour', '15'])).code, 0, 'a block the file does not have yet');
  assert.equal((await clo(r, ['config', 'set', 'limits.repliesPerPersonPerHour', '30'])).code, 0);
  assert.deepEqual(configOf(r).limits, { picturesPerPersonPerHour: 15, repliesPerPersonPerHour: 30 });
  assert.equal(effectiveOf(r).limits.picturesPerSenderPerHour, 15);
  assert.equal(effectiveOf(r).limits.perSenderAddressedPerHour, 30);
  assert.equal((await clo(r, ['config', 'set', 'limits.repliesPerPersonPerHour', '0'])).code, 1);
  assert.equal(configOf(r).limits.repliesPerPersonPerHour, 30, 'unchanged');
  assert.equal((await clo(r, ['config', 'unset', 'limits.repliesPerPersonPerHour'])).code, 0);
  assert.equal(effectiveOf(r).limits.perSenderAddressedPerHour, 20);
});
