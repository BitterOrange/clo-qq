// Modes, live preconditions, pause, status, targets, budget, policy. In-process, temp root, fake provider.
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { after, test } from 'node:test';
import { processInfo } from '../../src/cli/lifecycle.mjs';
import { gatherLiveFacts } from '../../src/cli/clo.mjs';
import { UNIT_MARKER, UNIT_NAME } from '../../src/cli/service.mjs';
import { makeContext, readConfig } from '../../src/cli/common.mjs';
import { createEffectiveReader, livePreconditions, runtimeOf, validateBusinessConfig } from '../../src/clo-plugin/lib/core/config.js';
import { createLedger } from '../../src/clo-plugin/lib/core/ledger.js';
import { FAKE_ANTHROPIC_KEY } from '../harness/fake-keys.mjs';
import { IS_WINDOWS, withheldCmdlinePid } from '../harness/platform.mjs';
import { APP_ID, baseConfig, clo, configOf, dbOf, effectiveOf, enabledConfig, fakeProvider, FAKE_KEY, FAKE_SECRET, GROUP_ID, makeRoot, markRunning, OWNER_ID, readJson, readyForLive, recordProvider, ROOT, testEnv, withDb, withProviders, writePriceBook } from './_cli-helper.mjs';

// The server layout refuses to run anywhere but Linux (clo.mjs, exit 78), so its halves of these tests run there only.
const LINUX_ONLY = process.platform === 'linux' ? false : 'Linux only: the server layout';

const roots = [];
const root = (label, cfg) => {
  const r = makeRoot(label, cfg);
  roots.push(r);
  return r.root;
};
after(() => roots.forEach((r) => r.cleanup()));
// A root with no space in its path: a unit's ExecStart never holds one (clo install refuses it), so only such a root can
// be named by a unit file.
const spacelessRoot = (label, cfg) => {
  const r = makeRoot(label, cfg);
  roots.push(r);
  renameSync(join(r.base, 'a b'), join(r.base, 'ab'));
  return join(r.base, 'ab');
};

test('config.example.json is valid, dry-run and fully closed', () => {
  const cfg = JSON.parse(readFileSync(join(ROOT, 'config.example.json'), 'utf8'));
  assert.deepEqual(validateBusinessConfig(cfg, { env: {} }).errors, []);
  assert.equal(cfg.mode, 'dry-run');
  assert.equal(cfg.qq.enabled, false);
  assert.deepEqual(cfg.qq.allowedGroupIds, []);
  assert.deepEqual(cfg.qq.allowedDmUserIds, []);
  assert.deepEqual(cfg.qq.groups, {});
  assert.equal(cfg.searchProvider, 'none');
  assert.equal(cfg.acks.d3, '', 'D3 ships unrecorded');
});

test('.env.example holds placeholders only, under the current names', () => {
  const text = readFileSync(join(ROOT, '.env.example'), 'utf8');
  const names = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    assert.match(line, /^[A-Z_]+=$/, 'a value in .env.example');
    names.push(line.slice(0, -1));
  }
  assert.deepEqual(names, ['CLO_QQ_APP_ID', 'CLO_QQ_APP_SECRET', 'CLO_CHAT_API_KEY', 'CLO_SEARCH_API_KEY', 'CLO_SEARCH_PERPLEXITY_API_KEY', 'CLO_TEST_API_KEY', 'CLO_ANTHROPIC_API_KEY', 'CLO_TEST_ANTHROPIC_API_KEY', 'CLO_TEST_PERPLEXITY_API_KEY', 'CLO_ALERT_WEBHOOK_URL']);
  assert.match(text, /only with OpenRouter/);
  assert.match(text, /OpenAI-compatible endpoints are not\s+(# )?supported yet/);
  // The search key is read now, only with search on, and goes to the bot alone under its child name.
  assert.doesNotMatch(text, /Nothing reads it/);
  assert.match(text, /Search key: only with search turned on/);
  // The only runtime left is the bot: no comment may still say a Gateway gets a key (the bot line above is the control).
  assert.doesNotMatch(text, /Gateway/);
  assert.match(text, /clo start gives the bot this value under that name/);
  assert.match(text, /never the same as CLO_CHAT_API_KEY or CLO_TEST_API_KEY/);
  assert.match(text, /clo start gives it only to the\s+(# )?bot, as CLO_SEARCH_KEY/);
});

test('config.example.json has the example Key limit', () => {
  assert.equal(JSON.parse(readFileSync(join(ROOT, 'config.example.json'), 'utf8')).budget.keyDailyLimitUsd, 1.6);
});

test('apply generates the files the bot reads, no host config, and a second apply renders the same', async () => {
  const r = root('apply');
  const first = await clo(r, ['apply']);
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /已生成运行配置。模式：dry-run。/);
  for (const p of ['.runtime/clo/effective.json', '.runtime/clo/system-prompt.md', '.runtime/temp']) {
    assert.ok(existsSync(join(r, p)), p);
  }
  for (const p of ['.runtime/state/openclaw.json', '.runtime/workspace/AGENTS.md', '.runtime/workspace/SOUL.md', '.runtime/workspace/IDENTITY.md']) {
    assert.ok(!existsSync(join(r, p)), `${p} is a host file and is not written`);
  }
  const rendered = () => ({ prompt: readFileSync(join(r, '.runtime/clo/system-prompt.md'), 'utf8'), effective: { ...effectiveOf(r), generatedAt: null } });
  const before = rendered();
  const second = await clo(r, ['apply']);
  assert.equal(second.code, 0, second.err);
  assert.deepEqual(rendered(), before, 'the same but for the time it was generated');
  assert.equal(effectiveOf(r).mode, 'dry-run');
  assert.equal(effectiveOf(r).runtime, 'own', 'a config that names no runtime runs on own');
});

test('a missing config gives directions and no stack trace', async () => {
  const r = makeRoot('noconfig', null);
  roots.push(r);
  const out = await clo(r.root, ['apply']);
  assert.equal(out.code, 1);
  assert.match(out.err, /config\.example\.json/);
});

test('unknown commands: usage and a non-zero exit; prototype names are not commands', async () => {
  const r = root('usage');
  assert.equal((await clo(r, ['nope'])).code, 2);
  assert.equal((await clo(r, ['constructor'])).code, 2);
  assert.equal((await clo(r, [])).code, 0);
});

test('live is refused while D3 is unrecorded, and OpenRouter is not contacted', async () => {
  const r = root('d3');
  const provider = fakeProvider();
  await readyForLive(r, provider, { d3: '' });
  const before = provider.calls.length;
  const res = await clo(r, ['mode', 'live'], { fetch: provider.fetch });
  assert.equal(res.code, 1);
  assert.match(res.out, /d3：/);
  assert.equal(configOf(r).mode, 'dry-run', 'config unchanged');
  assert.equal(effectiveOf(r).mode, 'dry-run', 'effective unchanged');
  assert.equal(provider.calls.length, before, 'no provider call before D3 is recorded');
});

test('with every precondition met, mode live succeeds; the same provider is contacted (control for the test above)', async () => {
  const r = root('live');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  withDb(r, (store) => {
    store.armDiscovery(Date.now() + 60000);
    store.recordDiscovery({ groupId: 'RAWGROUPTOBEWIPED', memberId: 'RAWMEMBERTOBEWIPED' });
  });
  const res = await clo(r, ['mode', 'live'], { fetch: provider.fetch });
  assert.equal(res.code, 0, `${res.out}${res.err}`);
  assert.equal(configOf(r).mode, 'live');
  assert.equal(effectiveOf(r).mode, 'live');
  const keyCalls = provider.calls.filter((c) => c.url.endsWith('/key'));
  assert.ok(keyCalls.length >= 1);
  assert.equal(keyCalls[0].auth, `Bearer ${FAKE_KEY}`, 'the key comes from the temp .env');
  assert.deepEqual(withDb(r, (s) => s.listDiscovery()), [], 'any mode live wipes discovery');
  assert.ok(!res.out.includes(FAKE_KEY));

  const again = await clo(r, ['apply']);
  assert.equal(again.code, 0, 'apply keeps an already-live install live');
  assert.equal((await clo(r, ['mode', 'dry-run'])).code, 0);
  assert.equal(configOf(r).mode, 'dry-run');
  assert.equal(effectiveOf(r).mode, 'dry-run');
});

test('each live precondition refuses on its own', async () => {
  const cases = {
    identity: (cfg) => { cfg.acks.identityConfirmedAppId = 'OTHER'; },
    q0: (cfg) => { cfg.acks.q0Recorded = false; },
    policy: (cfg) => { cfg.contentPolicy.enabled = false; },
  };
  for (const [code, mutate] of Object.entries(cases)) {
    const r = root(`pre-${code}`);
    const provider = fakeProvider();
    await readyForLive(r, provider);
    const cfg = configOf(r);
    mutate(cfg);
    writeFileSync(join(r, 'config.json'), JSON.stringify(cfg));
    const res = await clo(r, ['mode', 'live'], { fetch: provider.fetch });
    assert.equal(res.code, 1, code);
    assert.deepEqual([...res.out.matchAll(/^ {2}(\w+)：/gm)].map((m) => m[1]), [code]);
    assert.equal(configOf(r).mode, 'dry-run');
  }
});

test('live is refused while doctor fails, and config-level doctor runs on a fresh render', async () => {
  const r = root('doctorfail');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  const file = join(r, 'versions.lock.json');
  const lock = readJson(file);
  lock.npm['@tencent-connect/qqbot-nodejs'].version = '0.0.1';
  writeFileSync(file, JSON.stringify(lock));
  const res = await clo(r, ['mode', 'live'], { fetch: provider.fetch });
  assert.equal(res.code, 1);
  assert.match(res.out, /doctor：/);
  assert.equal(configOf(r).mode, 'dry-run');
});

test('live is refused on a key with no daily limit, a failed key read, a stale heartbeat, or a paid pause', async () => {
  const noLimit = root('nolimit');
  let p = fakeProvider({ key: { usage: 0, limit: null, limit_remaining: null, limit_reset: null, usage_daily: 0 } });
  await readyForLive(noLimit, p);
  assert.match((await clo(noLimit, ['mode', 'live'], { fetch: p.fetch })).out, /key_readable：/);

  const badKey = root('badkey');
  p = fakeProvider();
  await readyForLive(badKey, p);
  p.state.key = null;
  const bad = await clo(badKey, ['mode', 'live'], { fetch: p.fetch });
  assert.equal(bad.code, 1);
  assert.match(bad.out, /key_readable：/);
  assert.doesNotMatch(bad.out, /key_readable：[^\n]*\.env/, 'the file has the key, so the hint does not blame the file');
  assert.match(bad.out, /reconciled：/);

  const stale = root('stale');
  p = fakeProvider();
  await readyForLive(stale, p);
  markRunning(stale, Date.now() - 91000);
  assert.match((await clo(stale, ['mode', 'live'], { fetch: p.fetch })).out, /heartbeat：/);

  const paused = root('paidpause');
  p = fakeProvider();
  await readyForLive(paused, p);
  // usage_unavailable never clears on a clean read, unlike the reconcile-settled reasons.
  withDb(paused, (s) => s.setControl('paid_paused', 'usage_unavailable', 'test'));
  assert.match((await clo(paused, ['mode', 'live'], { fetch: p.fetch })).out, /no_paid_pause：/);
});

test('live without a locked model is refused', async () => {
  const r = root('nolock');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  const lockFile = join(r, 'versions.lock.json');
  const lock = readJson(lockFile);
  delete lock.models.lock;
  writeFileSync(lockFile, JSON.stringify(lock));
  const res = await clo(r, ['mode', 'live'], { fetch: provider.fetch });
  assert.equal(res.code, 1);
  assert.match(res.out, /models：/);
});

test('hand-editing config.json to live does not turn it live, and start refuses it too', async () => {
  const r = root('handedit');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  const cfg = configOf(r);
  cfg.mode = 'live';
  writeFileSync(join(r, 'config.json'), JSON.stringify(cfg));
  const res = await clo(r, ['apply']);
  assert.equal(res.code, 1);
  assert.match(res.err, /clo mode live/);
  assert.equal(effectiveOf(r).mode, 'dry-run');
  const start = await clo(r, ['start'], { env: { CLO_TEST_NODE_IMPORT: join(ROOT, 'tests', 'harness', 'net-guard.mjs') } });
  assert.equal(start.code, 1);
  assert.match(start.err, /clo mode live/);
});

test('pause and resume: global, per group by key, interject', async () => {
  const r = root('pause', enabledConfig());
  assert.equal((await clo(r, ['pause', '--all'])).code, 0);
  assert.equal(withDb(r, (s) => s.pauseState(null)).global, true);
  assert.equal((await clo(r, ['resume', '--all'])).code, 0);
  assert.equal(withDb(r, (s) => s.pauseState(null)).global, false);

  assert.equal((await clo(r, ['pause'])).code, 0, 'no flag means all');
  assert.equal(withDb(r, (s) => s.pauseState(null)).global, true);
  await clo(r, ['resume']);

  assert.equal((await clo(r, ['pause', '--group', '测试群'])).code, 0);
  const paused = withDb(r, (s) => s.pauseState(s.key(GROUP_ID)));
  assert.equal(paused.group, true);
  assert.equal(paused.global, false);
  const raw = withDb(r, (s) => s.q('SELECT key FROM control').all().map((x) => x.key).join());
  assert.ok(!raw.includes(GROUP_ID), 'the control row holds a key, not the raw id');
  assert.equal((await clo(r, ['resume', '--group', '测试群'])).code, 0);
  assert.equal(withDb(r, (s) => s.pauseState(s.key(GROUP_ID))).group, false);

  withDb(r, (s) => s.setControl('interject_paused', 'violation', 'test'));
  await clo(r, ['resume', '--interject']);
  assert.equal(withDb(r, (s) => s.pauseState(null)).interject, false);

  const unknown = await clo(r, ['pause', '--group', '不存在']);
  assert.equal(unknown.code, 1);
  assert.equal((await clo(r, ['pause', '--all', '--group', '测试群'])).code, 1);
});

test('status masks every ID and prints no secret, in text and JSON', async () => {
  const r = root('status', enabledConfig());
  await clo(r, ['apply']);
  withDb(r, (s) => {
    s.addAlert('terminal', { closeCode: 4914 });
    s.setControl('terminal_close', '4914', 'test');
    s.setControl('paid_paused', 'usage_missing', 'test');
  });
  for (const args of [['status'], ['status', '--json']]) {
    const res = await clo(r, args);
    assert.equal(res.code, 0, res.err);
    for (const raw of [APP_ID, GROUP_ID, OWNER_ID, FAKE_KEY, FAKE_SECRET]) assert.ok(!res.out.includes(raw), `leak in ${args}`);
  }
  const text = (await clo(r, ['status'])).out;
  assert.match(text, /模式：dry-run/);
  assert.match(text, /测试群/);
  assert.match(text, /D3：未记录/);
  assert.match(text, /付费 usage_missing/);
  assert.match(text, /关闭码 4914/);
  assert.match(text, /告警 #1/);
  assert.match(text, /判定存活：否/);
});

test('status still reports liveness when config.json is broken', async () => {
  const r = root('badcfg');
  writeFileSync(join(r, 'config.json'), '{ not json');
  const res = await clo(r, ['status']);
  assert.equal(res.code, 0, res.err);
  assert.match(res.out, /读不了/);
  assert.match(res.out, /可洛进程：没有 PID 文件/);
});

test('status --ack clears the listed alerts; ack terminal clears the latch', async () => {
  const r = root('ack', enabledConfig());
  await clo(r, ['apply']);
  withDb(r, (s) => {
    s.addAlert('x', {});
    s.setControl('terminal_close', '4915', 'test');
  });
  await clo(r, ['status', '--ack']);
  assert.equal(withDb(r, (s) => s.statusSnapshot().alerts.length), 0);
  const res = await clo(r, ['ack', 'terminal']);
  assert.match(res.out, /4915/);
  assert.equal(withDb(r, (s) => s.pauseState(null).terminal), null);
});

test('ack records exactly what it says', async () => {
  const r = root('acks', enabledConfig());
  assert.equal((await clo(r, ['ack', 'd3'])).code, 1, 'D3 needs a value');
  assert.equal(configOf(r).acks.d3, '');
  assert.equal((await clo(r, ['ack', 'd3', '   '])).code, 1, 'D3 cannot be blank');
  assert.equal(configOf(r).acks.d3, '');
  // No settled recipient set yet (nothing locked): nothing to file a D3 under (d3Records.js).
  const unsettled = await clo(r, ['ack', 'd3', 'a：问过客服后继续']);
  assert.equal(unsettled.code, 1);
  assert.match(unsettled.err, /先锁定模型（clo model refresh/);
  assert.equal(configOf(r).acks.d3, '');
  assert.equal((await clo(r, ['model', 'refresh'], { fetch: fakeProvider().fetch })).code, 0);
  assert.equal((await clo(r, ['ack', 'd3', 'a：问过客服后继续'])).code, 0, 'control: recorded once the set is settled');
  assert.equal(configOf(r).acks.d3, 'a：问过客服后继续');
  const id = await clo(r, ['ack', 'identity']);
  assert.equal(configOf(r).acks.identityConfirmedAppId, APP_ID);
  assert.ok(!id.out.includes(APP_ID), 'masked');
  await clo(r, ['ack', 'q0']);
  assert.equal(configOf(r).acks.q0Recorded, true);
  assert.equal((await clo(r, ['ack', 'nope'])).code, 1);
});

test('targets: dry-run only, 15 minutes at most, masked unless asked, and clear wipes', async () => {
  const r = root('targets', enabledConfig());
  await clo(r, ['apply']);
  assert.equal((await clo(r, ['targets', 'arm', '--minutes', '16'])).code, 1);
  assert.equal((await clo(r, ['targets', 'arm', '--minutes', 'x'])).code, 1);
  assert.equal((await clo(r, ['targets', 'arm', '--minutes', '5'])).code, 0);
  assert.ok(withDb(r, (s) => s.recordDiscovery({ groupId: GROUP_ID, memberId: OWNER_ID })));
  const masked = await clo(r, ['targets', 'list']);
  assert.ok(!masked.out.includes(GROUP_ID));
  assert.ok(!masked.out.includes(OWNER_ID));
  const shown = await clo(r, ['targets', 'list', '--reveal']);
  assert.ok(shown.out.includes(GROUP_ID));
  assert.ok(shown.out.includes(OWNER_ID));
  await clo(r, ['targets', 'clear']);
  assert.deepEqual(withDb(r, (s) => s.listDiscovery()), []);
  assert.equal(withDb(r, (s) => s.getControl('discovery_until')), null);

  const cfg = configOf(r);
  cfg.mode = 'live';
  cfg.acks.d3 = 'x';
  writeFileSync(join(r, 'config.json'), JSON.stringify(cfg));
  assert.equal((await clo(r, ['targets', 'arm', '--minutes', '5'])).code, 1, 'never in live');
});

test('budget show and accept-unsettled', async () => {
  const r = root('budget', enabledConfig());
  const provider = fakeProvider();
  await clo(r, ['model', 'refresh'], { fetch: provider.fetch });
  withDb(r, (s) => {
    s.setControl('paid_paused', 'crash_unsettled', 'test');
    s.q(`INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, status, run_gen, created_at)
         VALUES ('r1', '2026-11-03', '2026-11-03', 'addressed', 'reply', 360000, 'unsettled', 'g', 1)`).run();
  });
  const show = await clo(r, ['budget', 'show'], { now: () => Date.parse('2026-11-03T04:00:00Z') });
  assert.match(show.out, /未结算：1 笔/);
  assert.match(show.out, /\$0\.3600/);
  const accept = await clo(r, ['budget', 'accept-unsettled']);
  assert.match(accept.out, /1 笔/);
  assert.equal(withDb(r, (s) => s.getControl('paid_paused')), null);
  assert.equal(withDb(r, (s) => s.q("SELECT status, source FROM reservations WHERE id='r1'").get()).source, 'manual');
});

test('budget clear-pause lifts what only the owner can lift, says so in status, and leaves the rest', async () => {
  const r = root('clearpause', enabledConfig());
  const provider = fakeProvider();
  await clo(r, ['model', 'refresh'], { fetch: provider.fetch });
  const none = await clo(r, ['budget', 'clear-pause']);
  assert.equal(none.code, 0);
  assert.match(none.out, /没有付费暂停/);

  for (const reason of ['usage_unavailable', 'openrouter_credits']) {
    withDb(r, (s) => s.setControl('paid_paused', reason, 'test'));
    assert.match((await clo(r, ['status'])).out, new RegExp(`${reason}：.*clo budget clear-pause`), 'status names the way out');
    const res = await clo(r, ['budget', 'clear-pause']);
    assert.equal(res.code, 0, reason);
    assert.ok(res.out.includes(reason));
    assert.equal(withDb(r, (s) => s.getControl('paid_paused')), null, reason);
  }

  withDb(r, (s) => s.setControl('paid_paused', 'openrouter_key_limit', 'test'));
  const refused = await clo(r, ['budget', 'clear-pause']);
  assert.equal(refused.code, 1);
  assert.equal(withDb(r, (s) => s.getControl('paid_paused')), 'openrouter_key_limit');
});

test('policy test names rules and line numbers and never echoes the text', async () => {
  const r = root('policy');
  const hits = readFileSync(join(ROOT, 'tests', 'fixtures', 'policy-hit.zh.txt'), 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t'));
  const [ruleId, hitText] = hits[0];
  const file = join(r, 'sample.txt');
  writeFileSync(file, `今天天气不错\n${hitText}\n`);
  const res = await clo(r, ['policy', 'test', file]);
  assert.equal(res.code, 1);
  assert.match(res.out, new RegExp(`第 2 行：命中 ${ruleId}`));
  assert.ok(!res.out.includes(hitText), 'never echoes');
  writeFileSync(file, '今天天气不错\n');
  assert.equal((await clo(r, ['policy', 'test', file])).code, 0, 'clean text passes (control)');
});

test('policy rules: disable, enable, add and remove go into rules.local.json; the shipped rules file is never written', async () => {
  const shipped = readFileSync(join(ROOT, 'policy', 'rules.json'), 'utf8');
  const rules = JSON.parse(shipped);
  const r = root('ruledisable');
  const copy = join(r, 'rules.json');
  writeFileSync(copy, shipped);
  const cfg = baseConfig();
  cfg.contentPolicy.outputFilter.rulesFile = copy;
  writeFileSync(join(r, 'config.json'), JSON.stringify(cfg));
  const local = join(r, 'rules.local.json');

  const hits = readFileSync(join(ROOT, 'tests', 'fixtures', 'policy-hit.zh.txt'), 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t'));
  const id = rules.rules.find((x) => x.status === 'active').id;
  const text = hits.find(([rid]) => rid === id)[1];
  const sample = join(r, 'one.txt');
  writeFileSync(sample, `${text}\n`);
  assert.equal((await clo(r, ['policy', 'test', sample])).code, 1, 'hits before');

  assert.equal((await clo(r, ['policy', 'rule', 'disable', id])).code, 1, 'needs a reason');
  assert.equal((await clo(r, ['policy', 'rule', 'disable', 'no.such', '--reason', 'x'])).code, 1);
  assert.equal(existsSync(local), false, 'a refused command writes nothing');
  const off = await clo(r, ['policy', 'rule', 'disable', id, '--reason', '误拦了正常回答']);
  assert.equal(off.code, 0, off.err);
  assert.match(off.out, /升级后保留/);
  assert.equal(readFileSync(copy, 'utf8'), shipped, 'the shipped rules file is byte for byte the same');
  const rec = readJson(local);
  assert.deepEqual([rec.version, rec.overrides.length, rec.overrides[0].id, rec.overrides[0].reason, rec.overrides[0].action], [1, 1, id, '误拦了正常回答', 'disable']);
  if (process.platform !== 'win32') assert.equal(statSync(local).mode & 0o777, 0o600);
  assert.equal((await clo(r, ['policy', 'test', sample])).code, 0, 'no longer hits');
  assert.equal((await clo(r, ['policy', 'rule', 'disable', id, '--reason', 'again'])).code, 1, 'already off');

  // enable puts it back; enabling it again is refused.
  assert.equal((await clo(r, ['policy', 'rule', 'enable', id])).code, 0);
  assert.equal((await clo(r, ['policy', 'test', sample])).code, 1, 'hits again');
  assert.equal((await clo(r, ['policy', 'rule', 'enable', id])).code, 1);

  // add: literal terms, matched through spacing and full-width forms; refusals next to an accepted neighbour.
  const term = '星辰拍卖会';
  writeFileSync(sample, `欢迎来 星 辰 拍 卖 会 看看\n`);
  assert.equal((await clo(r, ['policy', 'test', sample])).code, 0, 'control: the term is no rule yet');
  for (const [args, re] of [
    [['bad name', term], /名字只能是/],
    [['ok', '星'], /词太短/],
    [['ok', 'x'.repeat(41)], /词太长/],
    [['ok', term, '--reason'], /--reason/],
    [['ok', ...Array.from({ length: 9 }, (_, i) => `词语${i}`)], /最多 8 个词/],
  ]) {
    const res = await clo(r, ['policy', 'rule', 'add', ...args, ...(args.includes('--reason') ? [] : ['--reason', '自己定的'])]);
    assert.equal(res.code, 1, args.join(' '));
    assert.match(res.err, re, args.join(' '));
  }
  const crisisTerm = JSON.parse(readFileSync(join(ROOT, 'policy', 'crisis-route.json'), 'utf8')).terms[0];
  const crisis = await clo(r, ['policy', 'rule', 'add', 'ok', crisisTerm, '--reason', '自己定的']);
  assert.equal(crisis.code, 1);
  assert.match(crisis.err, /危险信号短表重叠/);
  const okLine = readFileSync(join(ROOT, 'policy', 'self-test-ok.zh.txt'), 'utf8').split('\n').find((l) => [...l].length >= 4);
  const selfTest = await clo(r, ['policy', 'rule', 'add', 'ok', [...okLine].slice(0, 4).join(''), '--reason', '自己定的']);
  assert.equal(selfTest.code, 1);
  assert.match(selfTest.err, /自检文本/);
  // A term inside one of her own fixed texts: the refusal sentence, the group notice, a command's acknowledgement.
  const fixedLines = JSON.parse(readFileSync(join(ROOT, 'persona', 'policy-lines.zh.json'), 'utf8'));
  const notice = JSON.parse(readFileSync(join(ROOT, 'persona', 'group-notice-lines.zh.json'), 'utf8'));
  // Four characters in a row from the text, CJK only, so the piece is a real substring of it.
  const piece = (s) => /\p{Script=Han}{4}/u.exec(s)[0];
  for (const text of [fixedLines.policyDropped, notice.memberLine, '本群已暂停']) {
    const res = await clo(r, ['policy', 'rule', 'add', 'ok', piece(text), '--reason', '自己定的']);
    assert.equal(res.code, 1, text);
    assert.match(res.err, /固定句/, text);
  }
  const add = await clo(r, ['policy', 'rule', 'add', 'auction', term, '--reason', '自己定的']);
  assert.equal(add.code, 0, add.err);
  assert.match(add.out, /已加 local\.auction（1 个词）/);
  assert.equal((await clo(r, ['policy', 'rule', 'add', 'local.auction', '别的词语', '--reason', 'x'])).code, 1, 'already there');
  assert.equal((await clo(r, ['policy', 'test', sample])).code, 1, 'the added term hits through the spaces');
  writeFileSync(sample, '欢迎来ｓｔａｒ\n');
  assert.equal((await clo(r, ['policy', 'rule', 'add', 'star', 'STAR', '--reason', 'x'])).code, 0);
  assert.equal((await clo(r, ['policy', 'test', sample])).code, 1, 'full-width and case fold to the same copy');

  // rules lists both kinds and never prints a shipped pattern.
  const list = await clo(r, ['policy', 'rules']);
  assert.equal(list.code, 0, list.err);
  assert.match(list.out, new RegExp(`local\\.auction：${term}（自己定的）`));
  assert.match(list.out, /默认 \d+ 条（停用 0），自加 2 条/);
  for (const rule of rules.rules) assert.ok(!list.out.includes(rule.pattern), rule.id);

  assert.equal((await clo(r, ['policy', 'rule', 'remove', 'star'])).code, 0);
  assert.equal((await clo(r, ['policy', 'test', sample])).code, 0, 'removed');
  assert.equal((await clo(r, ['policy', 'rule', 'remove', 'star'])).code, 1);
  assert.equal(readFileSync(copy, 'utf8'), shipped, 'still never written');
  assert.equal(readFileSync(join(ROOT, 'policy', 'rules.json'), 'utf8'), shipped);

  // A broken file stops apply with one sentence, and policy test too; moving it away is the way out.
  writeFileSync(local, '{"version":1,"added":[{"id":"bad"}]}');
  const broken = await clo(r, ['apply']);
  assert.equal(broken.code, 1);
  assert.match(broken.err, /rules\.local\.json 读不出来或格式不对（rule_id），不启动/);
  rmSync(local);
  assert.equal((await clo(r, ['apply'])).code, 0, 'control: without the file apply works');
});

test('apply copies disables an earlier build wrote into the shipped file into rules.local.json, once, and leaves that file as it is', async () => {
  const rules = JSON.parse(readFileSync(join(ROOT, 'policy', 'rules.json'), 'utf8'));
  const id = rules.rules[0].id;
  Object.assign(rules.rules[0], { status: 'disabled', disabledReason: '旧的停用', disabledAt: '2026-11-20T00:00:00.000Z', disabledBy: 'cli' });
  const r = root('legacydisable');
  const copy = join(r, 'rules.json');
  const text = `${JSON.stringify(rules, null, 2)}\n`;
  writeFileSync(copy, text);
  const cfg = baseConfig();
  cfg.contentPolicy.outputFilter.rulesFile = copy;
  writeFileSync(join(r, 'config.json'), JSON.stringify(cfg));
  const first = await clo(r, ['apply']);
  assert.equal(first.code, 0, first.err);
  assert.match(first.out, /以前停用的 1 条已记进/);
  assert.deepEqual(readJson(join(r, 'rules.local.json')).overrides.map((o) => [o.id, o.reason, o.at]), [[id, '旧的停用', '2026-11-20T00:00:00.000Z']]);
  assert.equal(readFileSync(copy, 'utf8'), text, 'the shipped file is not restored or written');
  const second = await clo(r, ['apply']);
  assert.doesNotMatch(second.out, /以前停用的/, 'once');
  assert.equal(readJson(join(r, 'rules.local.json')).overrides.length, 1);
  // The shipped file still says disabled: that is the earlier build's edit, which only restoring the file undoes.
  const enable = await clo(r, ['policy', 'rule', 'enable', id]);
  assert.equal(enable.code, 1);
  assert.match(enable.err, /恢复成发布时的样子/);
  // A release whose shipped file is as published (an upgrade): the adopted override keeps the rule off there, and
  // enable then works. Positive control for the record being what an upgrade carries.
  writeFileSync(copy, readFileSync(join(ROOT, 'policy', 'rules.json'), 'utf8'));
  writeFileSync(join(r, 'one.txt'), `${readFileSync(join(ROOT, 'tests', 'fixtures', 'policy-hit.zh.txt'), 'utf8').split('\n').map((l) => l.split('\t')).find(([rid]) => rid === id)[1]}\n`);
  assert.equal((await clo(r, ['policy', 'test', join(r, 'one.txt')])).code, 0, 'still off after the shipped file is restored');
  assert.equal((await clo(r, ['policy', 'rule', 'enable', id])).code, 0);
  assert.equal((await clo(r, ['policy', 'test', join(r, 'one.txt')])).code, 1, 'on again');
});

test('policy hash reports the block and the workspace section', async () => {
  const r = root('hash');
  await clo(r, ['apply']);
  const res = await clo(r, ['policy', 'hash']);
  assert.equal(res.code, 0);
  assert.match(res.out, /f0ed566dc5f7b4e0b0c84111faf24d32f59c40cd8871ef0ba7bd23b938b70048/);
  assert.match(res.out, /一致/);
});

test('the console never reads the shell environment for a key', async () => {
  const r = root('shellkey');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  await clo(r, ['mode', 'live'], { fetch: provider.fetch, env: { OPENROUTER_API_KEY: 'SHELL-KEY-MUST-NOT-BE-USED', CLO_CHAT_API_KEY: 'SHELL-KEY-MUST-NOT-BE-USED' } });
  assert.ok(provider.calls.some((c) => c.auth === `Bearer ${FAKE_KEY}`), 'used the file');
  assert.ok(!provider.calls.some((c) => String(c.auth).includes('SHELL-KEY')));
});

test('live is refused on a .env with only the old key name: no OpenRouter call with it, and the new name in the hint', async () => {
  const r = root('oldname');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  const old = 'sk-or-v1-OLD-NAME-VALUE-MUST-NOT-BE-USED';
  writeFileSync(join(r, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nOPENROUTER_API_KEY=${old}\n`);
  const res = await clo(r, ['mode', 'live'], { fetch: provider.fetch, env: { OPENROUTER_API_KEY: old, CLO_CHAT_API_KEY: old } });
  assert.equal(res.code, 1);
  assert.match(res.out, /key_readable：\.env 里没有 CLO_CHAT_API_KEY/);
  assert.match(res.out, /gateway_key：.*CLO_CHAT_API_KEY/);
  assert.match(res.out, /OPENROUTER_API_KEY 已不再读取，请把这一行改名为 CLO_CHAT_API_KEY/);
  assert.ok(!`${res.out}${res.err}`.includes(old), 'printed the value');
  assert.ok(!provider.calls.some((c) => String(c.auth).includes(old)), 'sent the old value');
  assert.equal(configOf(r).mode, 'dry-run');
});

test('while live, apply takes a hand-edited group not yet told (it stays pending) but refuses one with no owner, and blank acks', async () => {
  const s = makeRoot('liveapply');
  const provider = fakeProvider();
  try {
    await readyForLive(s.root, provider);
    assert.equal((await clo(s.root, ['mode', 'live'], { fetch: provider.fetch })).code, 0);
    assert.equal((await clo(s.root, ['apply'], { fetch: provider.fetch })).code, 0, 'positive control: a clean config applies');

    const good = configOf(s.root);
    const edited = configOf(s.root);
    edited.qq.groups.NEWGROUPNOTICEFALSE00 = { label: '新群', interject: true, nameMention: true, noticeGiven: false };
    edited.qq.allowedGroupIds.push('NEWGROUPNOTICEFALSE00');
    edited.qq.owner.groupMember.NEWGROUPNOTICEFALSE00 = ['SOMEOWNER000000'];
    writeFileSync(join(s.root, 'config.json'), JSON.stringify(edited));
    // A group not yet told is no refusal (decision of 2026-12-14): in live it answers only owner commands and /clo notice.
    const taken = await clo(s.root, ['apply'], { fetch: provider.fetch });
    assert.equal(taken.code, 0, taken.err);
    assert.equal(effectiveOf(s.root).qq.groups.NEWGROUPNOTICEFALSE00.noticeGiven, false, 'admitted, and not told');
    const ownerless = structuredClone(edited);
    delete ownerless.qq.owner.groupMember.NEWGROUPNOTICEFALSE00;
    writeFileSync(join(s.root, 'config.json'), JSON.stringify(ownerless));
    const refused = await clo(s.root, ['apply'], { fetch: provider.fetch });
    assert.equal(refused.code, 1);
    assert.match(refused.err, /needs at least one owner/);

    // D3 counts only as the record of the set in use (d3Records.js d3InForce): acks.d3 blanked by hand with the record
    // kept still applies (control), the record gone does not, nor a hand-written acks.d3 that is no record.
    const blank = structuredClone(good);
    blank.acks.d3 = '   ';
    writeFileSync(join(s.root, 'config.json'), JSON.stringify(blank));
    assert.equal((await clo(s.root, ['apply'], { fetch: provider.fetch })).code, 0, 'the record kept: D3 still applies');
    for (const [mutate, code] of [
      [(c) => { c.acks.d3 = '   '; c.acks.d3Records = []; }, 'd3'],
      [(c) => { c.acks.d3 = 'typed by hand'; c.acks.d3Records = []; }, 'd3'],
      [(c) => { c.acks.q0Recorded = false; }, 'q0'],
      [(c) => { c.acks.identityConfirmedAppId = ''; }, 'identity'],
    ]) {
      const c = structuredClone(good);
      mutate(c);
      writeFileSync(join(s.root, 'config.json'), JSON.stringify(c));
      const r = await clo(s.root, ['apply'], { fetch: provider.fetch });
      assert.equal(r.code, 1, code);
      assert.match(r.err, new RegExp(code));
    }
    writeFileSync(join(s.root, 'config.json'), JSON.stringify({ ...edited, mode: 'dry-run' }));
    assert.equal((await clo(s.root, ['apply'], { fetch: provider.fetch })).code, 0, 'the same edit is fine in dry-run');
    const again = await clo(s.root, ['mode', 'live'], { fetch: provider.fetch });
    assert.equal(again.code, 0, again.out);
    assert.match(again.out, /这些群还没告知：新群。live 下它们只回 owner 命令和 \/clo notice/);
    assert.doesNotMatch(again.out, /测试群。live/, 'a group told by hand is not listed');
  } finally {
    s.cleanup();
  }
});

test('live is refused when the running Gateway does not hold the Key in .env, with a hint to restart', async () => {
  const s = makeRoot('gatewaykey');
  const provider = fakeProvider();
  try {
    await readyForLive(s.root, provider);
    withDb(s.root, (store) => store.setControl('gateway_key', 'none', 'start'));
    const none = await clo(s.root, ['mode', 'live'], { fetch: provider.fetch });
    assert.equal(none.code, 1);
    assert.match(none.out, /gateway_key/);
    assert.match(none.out, /clo stop/);
    withDb(s.root, (store) => store.setControl('gateway_key', store.key('sk-or-v1-SOME-OTHER-KEY'), 'start'));
    assert.equal((await clo(s.root, ['mode', 'live'], { fetch: provider.fetch })).code, 1, 'another key');
    withDb(s.root, (store) => store.setControl('gateway_key', store.key(FAKE_KEY), 'start'));
    assert.equal((await clo(s.root, ['mode', 'live'], { fetch: provider.fetch })).code, 0, 'positive control');
    const dump = withDb(s.root, (store) => JSON.stringify(store.q('SELECT * FROM control').all()));
    assert.ok(!dump.includes(FAKE_KEY), 'the value itself is never stored');
  } finally {
    s.cleanup();
  }
});

test('status shows the decision breaker, open or closed', async () => {
  const r = root('breaker', enabledConfig());
  await clo(r, ['apply']);
  withDb(r, (s) => s.setControl('paid_paused', 'residual', 'test'));
  assert.match((await clo(r, ['status'])).out, /判定 否/);
  withDb(r, (s) => s.setControl('decision_paused', 'open', 'test'));
  const text = (await clo(r, ['status'])).out;
  assert.match(text, /判定 熔断中/);
  assert.match(text, /付费 residual/, 'the two are separate states');
  const json = JSON.parse((await clo(r, ['status', '--json'])).out);
  assert.equal(typeof json.db.decisionPausedAt, 'number');
});

const liveRoot = async (label) => {
  const r = root(label);
  const provider = fakeProvider();
  await readyForLive(r, provider);
  const res = await clo(r, ['mode', 'live'], { fetch: provider.fetch });
  assert.equal(res.code, 0, `${res.out}${res.err}`);
  return { r, provider };
};
const effectiveFile = (r) => join(r, '.runtime', 'clo', 'effective.json');
const editConfig = (r, mutate) => {
  const cfg = configOf(r);
  mutate(cfg);
  writeFileSync(join(r, 'config.json'), JSON.stringify(cfg));
};
const failedCodes = (out) => [...out.matchAll(/^ {2}(\w+)：/gm)].map((m) => m[1]);

test('mode dry-run stops first: a config it cannot apply leaves the same reader on dry-run, and no platform claim is needed', async () => {
  const { r } = await liveRoot('forcedry');
  const reader = createEffectiveReader(effectiveFile(r));
  assert.equal(reader().mode, 'live', 'positive control: it was live');
  editConfig(r, (c) => { c.claudeModel.id = 'anthropic/claude-sonnet-5.5'; });
  const res = await clo(r, ['mode', 'dry-run']);
  assert.equal(res.code, 1);
  assert.match(res.err, /已经进入 dry-run/);
  assert.match(res.err, /clo model refresh/);
  assert.equal(reader().mode, 'dry-run');
  assert.equal(configOf(r).mode, 'dry-run');
});

test('mode dry-run still stops when config.json cannot be read at all', async () => {
  const { r } = await liveRoot('forcedrybroken');
  writeFileSync(join(r, 'config.json'), '{ not json');
  const res = await clo(r, ['mode', 'dry-run']);
  assert.equal(res.code, 1);
  assert.match(res.err, /已经进入 dry-run/);
  assert.equal(effectiveOf(r).mode, 'dry-run');
});

// Off Windows a read-only file is still replaced by a rename; what stops the write is a folder that takes no new
// entry. A user who can write there all the same (root) cannot be stopped that way. True when the folder is shut.
function shutFolder(folder) {
  chmodSync(folder, 0o555);
  const probe = join(folder, 'probe');
  try {
    writeFileSync(probe, '');
  } catch {
    return true;
  }
  rmSync(probe);
  chmodSync(folder, 0o755);
  return false;
}

test('mode dry-run does not claim to have stopped when the effective file cannot be written', async (t) => {
  const { r } = await liveRoot('forcedryro');
  if (!IS_WINDOWS) {
    if (!shutFolder(dirname(effectiveFile(r)))) return t.skip('this user can write into a read-only folder, so the write cannot be made to fail');
    try {
      const res = await clo(r, ['mode', 'dry-run']);
      assert.equal(res.code, 1);
      assert.match(res.err, /还是 live/);
      assert.doesNotMatch(res.err, /已经进入/);
      assert.equal(effectiveOf(r).mode, 'live');
    } finally {
      chmodSync(dirname(effectiveFile(r)), 0o755);
    }
    assert.equal((await clo(r, ['mode', 'dry-run'])).code, 0, 'positive control: writable again, it goes through');
    assert.equal(effectiveOf(r).mode, 'dry-run');
    return;
  }
  chmodSync(effectiveFile(r), 0o444);
  try {
    const res = await clo(r, ['mode', 'dry-run']);
    assert.equal(res.code, 1);
    assert.match(res.err, /还是 live/);
    assert.doesNotMatch(res.err, /已经进入/);
    assert.equal(effectiveOf(r).mode, 'live');
  } finally {
    chmodSync(effectiveFile(r), 0o644);
  }
  assert.equal((await clo(r, ['mode', 'dry-run'])).code, 0, 'positive control: writable again, it goes through');
  assert.equal(effectiveOf(r).mode, 'dry-run');
});

test('apply refuses live with no model lock, and leaves the effective file as it was', async () => {
  const { r } = await liveRoot('livenolock');
  assert.equal((await clo(r, ['apply'])).code, 0, 'positive control: with the lock it applies');
  const lockFile = join(r, 'versions.lock.json');
  const saved = readFileSync(lockFile, 'utf8');
  const lock = readJson(lockFile);
  delete lock.models.lock;
  writeFileSync(lockFile, JSON.stringify(lock));
  const before = readFileSync(effectiveFile(r), 'utf8');
  const res = await clo(r, ['apply']);
  assert.equal(res.code, 1);
  assert.match(res.err, /没有锁定的模型/);
  assert.match(res.err, /clo model refresh/);
  assert.equal(readFileSync(effectiveFile(r), 'utf8'), before);
  writeFileSync(lockFile, saved);
});

test('a hand-edited live that mode live refuses goes back to dry-run, so apply works again', async () => {
  const r = root('halfstate');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  editConfig(r, (c) => { c.mode = 'live'; c.acks.q0Recorded = false; });
  assert.equal((await clo(r, ['apply'])).code, 1, 'positive control: the half state refuses apply');
  const res = await clo(r, ['mode', 'live'], { fetch: provider.fetch });
  assert.equal(res.code, 1);
  assert.deepEqual(failedCodes(res.out), ['q0']);
  assert.equal(configOf(r).mode, 'dry-run');
  assert.equal(effectiveOf(r).mode, 'dry-run');
  assert.equal((await clo(r, ['apply'])).code, 0);
});

test('a daily budget below one required reply is refused, using the same hold as the ledger', async () => {
  const r = root('dailyhold');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  const holdUsd = withDb(r, (store) => createLedger({ store, getEffective: () => effectiveOf(r), fetch: provider.fetch, getKey: () => null, log: () => {}, now: Date.now }).holdMicros('reply_required')) / 1e6;
  const setDaily = (x) => editConfig(r, (c) => { Object.assign(c.budget, { dailyUsd: x, addressedUsd: x, namedUsd: x, searchUsd: x, interjectUsd: x }); });

  setDaily(holdUsd - 0.000001);
  const low = await clo(r, ['mode', 'live'], { fetch: provider.fetch });
  assert.equal(low.code, 1);
  assert.deepEqual(failedCodes(low.out), ['daily_hold']);
  assert.match(low.out, /daily_hold：[^\n]*dailyUsd/, 'the hint is not empty');

  setDaily(holdUsd);
  const exact = await clo(r, ['mode', 'live'], { fetch: provider.fetch });
  assert.equal(exact.code, 0, `${exact.out}${exact.err}`);
});

test('a Key limit that differs from keyDailyLimitUsd is refused with a hint and no key in it; a lower limit that matches passes', async () => {
  const r = root('keylimit');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  provider.state.key = { usage: 0, limit: 3.25, limit_remaining: 3.25, limit_reset: 'daily', usage_daily: 0 };
  const res = await clo(r, ['mode', 'live'], { fetch: provider.fetch });
  assert.equal(res.code, 1);
  assert.deepEqual(failedCodes(res.out), ['key_limit']);
  assert.match(res.out, /key_limit：[^\n]*keyDailyLimitUsd/);
  assert.ok(!res.out.includes(FAKE_KEY));

  provider.state.key = { usage: 0, limit: 1.6, limit_remaining: 1.6, limit_reset: 'daily', usage_daily: 0 };
  assert.ok(configOf(r).budget.dailyUsd > 1.6, 'this limit is below the local budget');
  assert.equal((await clo(r, ['mode', 'live'], { fetch: provider.fetch })).code, 0);
});

test('a non-empty localNumbers is refused before any write', async () => {
  const r = root('numbers');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  editConfig(r, (c) => { c.contentPolicy.crisis.localNumbers = ['12345']; });
  const res = await clo(r, ['mode', 'live'], { fetch: provider.fetch });
  assert.equal(res.code, 1);
  assert.match(res.err, /contentPolicy\.crisis\.localNumbers/);
  assert.equal(effectiveOf(r).mode, 'dry-run');
});

test('with another Key in the bot process, mode live reads the Key but does not reconcile, so the baseline is not flipped', async () => {
  const r = root('skipreconcile');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  const keyReads = () => provider.calls.filter((c) => c.url.endsWith('/key')).length;
  const baseline = withDb(r, (store) => {
    const other = store.key('sk-or-v1-SOME-OTHER-KEY');
    store.setControl('gateway_key', other, 'start');
    const text = JSON.stringify({ usage: 0, at: Date.now() - 1000, keyId: other });
    store.setMeta('key_baseline', text);
    return text;
  });
  const reads = keyReads();
  const res = await clo(r, ['mode', 'live'], { fetch: provider.fetch });
  assert.equal(res.code, 1);
  assert.deepEqual(failedCodes(res.out), ['reconciled', 'gateway_key']);
  assert.match(res.out, /reconciled：这次没有对账/);
  assert.match(res.out, /gateway_key：[^\n]*刚启动的进程要先连接完成/);
  assert.equal(keyReads(), reads + 1, 'one read for the limit');
  withDb(r, (store) => {
    assert.equal(store.getMeta('key_baseline'), baseline);
    assert.equal(store.q("SELECT COUNT(*) AS n FROM alerts WHERE kind='key_changed'").get().n, 0);
  });

  withDb(r, (store) => store.setControl('gateway_key', store.key(FAKE_KEY), 'start'));
  const matched = keyReads();
  await clo(r, ['mode', 'live'], { fetch: provider.fetch });
  assert.ok(keyReads() > matched + 1, 'positive control: with the same Key it does reconcile');
});

test('the gateway_key and reconciled hints name the bot process, not a Gateway, with the runtime named or left out', async () => {
  const r = root('ownkeyhint');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  withDb(r, (store) => store.setControl('gateway_key', store.key('sk-or-v1-SOME-OTHER-KEY'), 'start'));

  assert.equal(configOf(r).runtime, undefined, 'control: this config names no runtime');
  const unnamed = await clo(r, ['mode', 'live'], { fetch: provider.fetch });
  assert.equal(unnamed.code, 1);
  assert.deepEqual(failedCodes(unnamed.out), ['reconciled', 'gateway_key']);
  assert.match(unnamed.out, /reconciled：这次没有对账：可洛进程用的 Key/);
  assert.match(unnamed.out, /gateway_key：运行中的可洛进程还没有记录 \.env 里这个 CLO_CHAT_API_KEY/);

  editConfig(r, (c) => { c.runtime = 'own'; });
  const own = await clo(r, ['mode', 'live'], { fetch: provider.fetch, env: ownEntryEnv(r) });
  assert.equal(own.code, 1, `${own.out}${own.err}`);
  assert.deepEqual(failedCodes(own.out), ['reconciled', 'gateway_key'], 'positive control: own refuses on the same two');
  assert.match(own.out, /reconciled：这次没有对账：可洛进程用的 Key/);
  assert.match(own.out, /gateway_key：运行中的可洛进程还没有记录 \.env 里这个 CLO_CHAT_API_KEY/);
  const hints = own.out.split('\n').filter((l) => /^\s+(reconciled|gateway_key)：/.test(l));
  assert.equal(hints.length, 2);
  for (const line of hints) assert.doesNotMatch(line, /Gateway/, line);
  assert.equal(effectiveOf(r).mode, 'dry-run');
});

test('the heartbeat hint names the bot process and the command that starts it here', async () => {
  const r = spacelessRoot('ownheartbeat');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  markRunning(r, Date.now() - 91000);
  editConfig(r, (c) => { c.runtime = 'own'; });
  const own = await clo(r, ['mode', 'live'], { fetch: provider.fetch, env: ownEntryEnv(r) });
  assert.equal(own.code, 1, `${own.out}${own.err}`);
  assert.match(own.out, /heartbeat：可洛进程没有在运行，或还没收到过 READY（先在 dry-run 下 clo start）/);
  assert.doesNotMatch(own.out.split('\n').find((l) => /heartbeat：/.test(l)), /Gateway/);
  assert.equal(effectiveOf(r).mode, 'dry-run');
});

test('the heartbeat hint in the server layout names the start command by whether the unit of this directory is installed', { skip: LINUX_ONLY }, async () => {
  const r = spacelessRoot('ownheartbeatsrv');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  markRunning(r, Date.now() - 91000);
  editConfig(r, (c) => { c.runtime = 'own'; });
  const home = join(dirname(r), 'home');
  mkdirSync(home, { recursive: true });
  const serverEnv = { ...ownEntryEnv(r), CLO_TEST_LAYOUT: 'server', HOME: home };
  const heartbeatLine = (out) => out.split('\n').find((l) => /heartbeat：/.test(l)) ?? '';
  const noUnit = await clo(r, ['mode', 'live'], { fetch: provider.fetch, env: serverEnv });
  assert.equal(noUnit.code, 1);
  assert.match(heartbeatLine(noUnit.out), /先在 dry-run 下 bin\/clo install --start 或手动 bin\/clo run）/, noUnit.out);
  writeOwnUnit(home, r);
  const unit = await clo(r, ['mode', 'live'], { fetch: provider.fetch, env: serverEnv });
  assert.equal(unit.code, 1);
  assert.match(heartbeatLine(unit.out), /先在 dry-run 下 systemctl --user start clo-qq）/, unit.out);
  assert.equal(effectiveOf(r).mode, 'dry-run');
});

test('without config.json the error names the copy command of this platform', async () => {
  const r = root('noconfig');
  const shown = await clo(r, ['mode', 'show']);
  assert.equal(shown.code, 0, 'positive control: with config.json the same command works');
  rmSync(join(r, 'config.json'));
  const res = await clo(r, ['mode', 'show']);
  assert.equal(res.code, 1);
  assert.match(res.err, /没有 config\.json。先复制模板：/);
  if (IS_WINDOWS) {
    assert.match(res.err, /Copy-Item config\.example\.json config\.json，再填写 qq\.appId/);
  } else {
    assert.match(res.err, /cp -n config\.example\.json config\.json，再填写 qq\.appId/);
    assert.doesNotMatch(res.err, /Copy-Item/);
  }
});

test('resume refuses anything it cannot read, since that would otherwise resume every group; bare resume still works', async () => {
  const r = root('resumeargs', enabledConfig());
  await clo(r, ['apply']);
  assert.equal((await clo(r, ['pause', '--all'])).code, 0);
  withDb(r, (s) => s.setControl('interject_paused', '1', 'test'));
  for (const args of [['--group'], ['--group=测试群'], ['测试群'], ['--nope'], ['--all', '测试群'], ['--interject', 'x'], ['--interject', '--all'], ['--interject', '--group', '测试群']]) {
    const res = await clo(r, ['resume', ...args]);
    assert.equal(res.code, 1, args.join(' '));
    assert.match(res.err, /什么都没有恢复/);
    assert.equal(withDb(r, (s) => s.getControl('global_paused')), 'console', args.join(' '));
    assert.equal(withDb(r, (s) => s.getControl('interject_paused')), '1', args.join(' '));
  }
  assert.equal((await clo(r, ['resume'])).code, 0);
  assert.equal(withDb(r, (s) => s.getControl('global_paused')), null);
  assert.equal((await clo(r, ['resume', '--interject'])).code, 0);
  assert.equal(withDb(r, (s) => s.getControl('interject_paused')), null);
  assert.equal((await clo(r, ['resume', '--group', '测试群'])).code, 0);
  assert.equal((await clo(r, ['resume', '--all'])).code, 0);
});

test('accept-unsettled says what actually happened to the pause', async () => {
  const r = root('acceptnote', enabledConfig());
  await clo(r, ['model', 'refresh'], { fetch: fakeProvider().fetch });
  const none = await clo(r, ['budget', 'accept-unsettled']);
  assert.match(none.out, /现在没有付费暂停/);
  assert.doesNotMatch(none.out, /随之解除/);

  withDb(r, (s) => s.setControl('paid_paused', 'openrouter_credits', 'test'));
  const other = await clo(r, ['budget', 'accept-unsettled']);
  assert.match(other.out, /还没有恢复：现在的暂停原因是 openrouter_credits/);
  assert.doesNotMatch(other.out, /随之解除/);

  withDb(r, (s) => s.setControl('paid_paused', 'crash_unsettled', 'test'));
  const lifted = await clo(r, ['budget', 'accept-unsettled']);
  assert.match(lifted.out, /随之解除/);
  assert.equal(withDb(r, (s) => s.getControl('paid_paused')), null);
});

test('status --json --ack keeps standard output one JSON document', async () => {
  const r = root('jsonack', enabledConfig());
  await clo(r, ['apply']);
  withDb(r, (s) => s.addAlert('x', {}));
  const res = await clo(r, ['status', '--json', '--ack']);
  assert.equal(res.code, 0);
  assert.equal(JSON.parse(res.out).db.alerts.length, 1);
  assert.match(res.err, /已把 1 条告警/);
  withDb(r, (s) => s.addAlert('y', {}));
  assert.match((await clo(r, ['status', '--ack'])).out, /已把 1 条告警/, 'as text it stays with the report');
});

const NO_SUCH_PID = 999999;
const pidFileOf = (r) => join(r, '.runtime', 'pids', 'gateway.json');
const lockFileOf = (r) => join(r, '.runtime', 'pids', 'start.lock');
const writeInPids = (file, value) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
};
const guarded = { env: { CLO_TEST_NODE_IMPORT: join(ROOT, 'tests', 'harness', 'net-guard.mjs') } };

test('stop drops the heartbeat, so a stopped Gateway does not read as fresh', async () => {
  const r = root('stopbeat', enabledConfig());
  await clo(r, ['apply']);
  markRunning(r);
  assert.equal(JSON.parse((await clo(r, ['status', '--json'])).out).heartbeatFresh, true, 'positive control');
  writeInPids(pidFileOf(r), { pid: NO_SUCH_PID, startTime: 'x', commandDigest: 'y' });
  const res = await clo(r, ['stop']);
  assert.equal(res.code, 0, `${res.out}${res.err}`);
  assert.equal(withDb(r, (s) => s.getControl('heartbeat_at')), null);
  assert.equal(withDb(r, (s) => s.getControl('connected')), 'false');
  assert.equal(JSON.parse((await clo(r, ['status', '--json'])).out).heartbeatFresh, false);
});

test('a start under way: another start and a stop both refuse and touch nothing; a dead holder blocks neither', { timeout: 120000 }, async () => {
  const r = root('startlock');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  // Hand-edited live stops a start right after the lock, so this never reaches a Gateway.
  editConfig(r, (c) => { c.mode = 'live'; });
  writeInPids(pidFileOf(r), { pid: NO_SUCH_PID, startTime: 'x', commandDigest: 'y' });

  writeInPids(lockFileOf(r), { pid: process.pid, startTime: null, token: 't', startedAt: 'x' });
  const start = await clo(r, ['start'], guarded);
  assert.equal(start.code, 1);
  assert.match(start.err, /另一个 clo start 正在运行/);
  const stop = await clo(r, ['stop']);
  assert.equal(stop.code, 1);
  assert.match(stop.out, /clo start 可能还在运行/);
  assert.ok(existsSync(pidFileOf(r)), 'nothing was touched');
  assert.ok(existsSync(lockFileOf(r)), 'nor the lock');

  writeInPids(lockFileOf(r), { pid: NO_SUCH_PID, startTime: null, token: 't', startedAt: 'x' });
  const afterDead = await clo(r, ['start'], guarded);
  assert.equal(afterDead.code, 1);
  assert.match(afterDead.err, /clo mode live/, 'it went past the lock, to the next refusal');
  assert.equal(existsSync(lockFileOf(r)), false, 'reclaimed, and released after the refusal');

  writeInPids(lockFileOf(r), { pid: NO_SUCH_PID, startTime: null, token: 't', startedAt: 'x' });
  assert.equal((await clo(r, ['stop'])).code, 0, 'a stale lock does not block a stop');
  assert.equal(existsSync(pidFileOf(r)), false);
});

test('a Gateway whose command line the OS withholds: stop and start say to use the shell that started it', { timeout: 90000 }, async (t) => {
  // The System process shows a start time and no command line to every caller. Off Windows it is the first process
  // whose exe link cannot be read.
  const withheld = withheldCmdlinePid();
  if (withheld === null) return t.skip('no process here withholds what it is from this user');
  const r = root('cmdlinehint', enabledConfig());
  await clo(r, ['apply']);
  const info = processInfo(withheld);
  assert.ok(info?.startTime, 'positive control: the start time is readable');
  writeInPids(pidFileOf(r), { pid: withheld, startTime: info.startTime, commandDigest: 'digest' });
  const stop = await clo(r, ['stop']);
  assert.equal(stop.code, 1);
  assert.match(stop.out, /从启动它的 shell 里运行/);
  assert.ok(existsSync(pidFileOf(r)));
  const start = await clo(r, ['start'], guarded);
  assert.equal(start.code, 1);
  assert.match(start.err, /从启动它的 shell 里运行/);
  assert.ok(existsSync(pidFileOf(r)));
});

test('ack terminal also clears a close that only reached the file', async () => {
  const r = root('closefile', enabledConfig());
  await clo(r, ['apply']);
  assert.match((await clo(r, ['ack', 'terminal'])).out, /没有锁存/, 'positive control: nothing latched yet');
  const file = `${dbOf(r)}.terminal_close`;
  writeFileSync(file, '4915');
  const res = await clo(r, ['ack', 'terminal']);
  assert.match(res.out, /4915/);
  assert.equal(existsSync(file), false);
  assert.match((await clo(r, ['ack', 'terminal'])).out, /没有锁存/);
});

// The server layout names the command that starts the bot there: systemctl when this directory's unit is installed,
// else clo install --start. The dev layout keeps clo start (positive control).
const writeOwnUnit = (home, unitRoot) => {
  mkdirSync(join(home, '.config', 'systemd', 'user'), { recursive: true });
  writeFileSync(join(home, '.config', 'systemd', 'user', UNIT_NAME), `${UNIT_MARKER} Run clo install again to change it; clo uninstall removes it.\n[Service]\nExecStart=${unitRoot}/bin/clo run --supervised-by ${UNIT_NAME}\n`);
};

test('ack terminal names the start command of the layout', async () => {
  const r = spacelessRoot('acktermlayout', enabledConfig());
  await clo(r, ['apply']);
  const file = `${dbOf(r)}.terminal_close`;
  writeFileSync(file, '4914');
  const dev = await clo(r, ['ack', 'terminal']);
  assert.match(dev.out, /已解除关闭码 4914/);
  assert.match(dev.out, /下次 clo start 会再连接/, 'the dev layout says clo start');
  assert.equal(existsSync(file), false, 'the latch is cleared');
});

test('ack terminal in the server layout names bin/clo install, --move or systemctl by the unit installed', { skip: LINUX_ONLY }, async () => {
  const r = spacelessRoot('acktermlayoutsrv', enabledConfig());
  await clo(r, ['apply']);
  const file = `${dbOf(r)}.terminal_close`;
  writeFileSync(file, '4914');
  const dev = await clo(r, ['ack', 'terminal']);
  assert.match(dev.out, /下次 clo start 会再连接/, 'positive control: the dev layout says clo start');
  const home = join(dirname(r), 'home');
  mkdirSync(home, { recursive: true });
  const server = { env: { CLO_TEST_LAYOUT: 'server', HOME: home } };
  writeFileSync(file, '4914');
  const noUnit = await clo(r, ['ack', 'terminal'], server);
  assert.match(noUnit.out, /已解除关闭码 4914/);
  assert.match(noUnit.out, /下次 bin\/clo install --start 或手动 bin\/clo run 会再连接/);
  assert.doesNotMatch(noUnit.out, /clo start 会/);
  writeOwnUnit(home, join(dirname(r), 'other'));
  writeFileSync(file, '4914');
  const other = await clo(r, ['ack', 'terminal'], server);
  // Plain install is refused while another directory's unit is installed, so the hint names --move.
  assert.match(other.out, /下次 bin\/clo install --move --start 或手动 bin\/clo run 会再连接/, "another directory's unit is not this one's service");
  writeOwnUnit(home, r);
  writeFileSync(file, '4914');
  const unit = await clo(r, ['ack', 'terminal'], server);
  assert.match(unit.out, /下次 systemctl --user start clo-qq 会再连接/);
  assert.doesNotMatch(unit.out, /clo start 会/);
});

// --- The own runtime ---

test('config.example.json names no runtime, which means own', () => {
  const template = JSON.parse(readFileSync(join(ROOT, 'config.example.json'), 'utf8'));
  assert.equal(template.runtime, undefined);
  assert.equal(runtimeOf(template), 'own');
  assert.equal(runtimeOf({ runtime: 'openclaw' }), 'openclaw', 'control: a named runtime is read as named');
});

// A stand-in for src/bot/main.mjs, which doctor needs to see under own.
function ownEntryEnv(r) {
  const entry = join(r, 'bot', 'main.mjs');
  mkdirSync(dirname(entry), { recursive: true });
  writeFileSync(entry, '// stand-in entry\n');
  return { CLO_TEST_BOT_ENTRY: entry };
}

// The reply_required hold the ledger computes from this site's effective config, in dollars.
const holdOf = (r, provider) => withDb(r, (store) => createLedger({ store, getEffective: () => effectiveOf(r), fetch: provider.fetch, getKey: () => null, log: () => {}, now: Date.now }).holdMicros('reply_required')) / 1e6;
const setBudget = (r, x) => editConfig(r, (c) => { Object.assign(c.budget, { dailyUsd: x, addressedUsd: x, namedUsd: x, searchUsd: x, interjectUsd: x }); });

test('mode live works under own with no host config at all, and refuses when its doctor checks fail', async () => {
  const r = root('ownlive');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  editConfig(r, (c) => { c.runtime = 'own'; });
  const openclawJson = join(r, '.runtime', 'state', 'openclaw.json');
  rmSync(openclawJson, { force: true });
  const env = ownEntryEnv(r);

  const noEntry = await clo(r, ['mode', 'live'], { fetch: provider.fetch, env: { CLO_TEST_BOT_ENTRY: join(r, 'nowhere.mjs') } });
  assert.equal(noEntry.code, 1, 'positive control: the own doctor checks are part of the gate');
  assert.deepEqual(failedCodes(noEntry.out), ['doctor']);
  assert.equal(effectiveOf(r).mode, 'dry-run');

  const res = await clo(r, ['mode', 'live'], { fetch: provider.fetch, env });
  assert.equal(res.code, 0, `${res.out}${res.err}`);
  assert.equal(effectiveOf(r).mode, 'live');
  assert.equal(effectiveOf(r).runtime, 'own');
  assert.equal(existsSync(openclawJson), false, 'no host config was needed or written');
  const status = await clo(r, ['status', '--json']);
  assert.equal(JSON.parse(status.out).runtime, 'own');
  assert.match((await clo(r, ['status'])).out, /可洛进程：没有 PID 文件/);
});

test('under own the daily budget is checked against the hold the ledger computes for that runtime', async () => {
  const r = root('owndailyhold');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  editConfig(r, (c) => { c.runtime = 'own'; });
  const env = ownEntryEnv(r);
  assert.equal((await clo(r, ['apply'], { env })).code, 0);
  assert.equal(effectiveOf(r).runtime, 'own', 'positive control: the hold below is the own one');
  const holdUsd = holdOf(r, provider);
  assert.ok(holdUsd > 0.000001, 'positive control: a real hold, so the two figures below differ');
  const setDaily = (x) => setBudget(r, x);

  setDaily(holdUsd - 0.000001);
  const low = await clo(r, ['mode', 'live'], { fetch: provider.fetch, env });
  assert.equal(low.code, 1);
  assert.deepEqual(failedCodes(low.out), ['daily_hold']);
  assert.match(low.out, /永远得不到额度/, 'positive control for the text checked below');
  // At the own hold, which is below the host one: the bot reserves only this much, so clo mode live lets it through.
  setDaily(holdUsd);
  const exact = await clo(r, ['mode', 'live'], { fetch: provider.fetch, env });
  assert.equal(exact.code, 0, `${exact.out}${exact.err}`);
  assert.doesNotMatch(exact.out, /永远得不到额度/, 'no budget warning at the own hold');
});

// --- A provider whose Key cannot be read: Anthropic, on the own runtime. Mock only; nothing leaves loopback. ---

const OTHER_ANTHROPIC_KEY = 'sk-ant-FAKE-OTHER-KEY-FOR-LOCAL-MOCK-ONLY';
const ANTHROPIC_RAW = [FAKE_KEY, FAKE_SECRET, FAKE_ANTHROPIC_KEY, OTHER_ANTHROPIC_KEY];
const jsonOf = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
// The capability leaves models.js reads, all supported. Their paths are unverified against the real API.
const ANTHROPIC_CAPS = {
  effort: Object.fromEntries(['low', 'medium', 'high', 'xhigh', 'max'].map((e) => [e, { supported: true }])),
  structured_outputs: { supported: true },
  thinking: { types: { disabled: { supported: true } } },
};

function fakeAnthropic({ status = 200 } = {}) {
  const calls = [];
  const state = { status };
  const fetch = async (url, init) => {
    const u = String(url);
    const key = init?.headers?.['x-api-key'];
    let who = null;
    if (key === FAKE_ANTHROPIC_KEY) who = 'active';
    else if (key === OTHER_ANTHROPIC_KEY) who = 'other';
    else if (key) who = 'unknown';
    calls.push({ url: u, key: who, auth: init?.headers?.Authorization ?? null });
    const m = /\/v1\/models\/([^/?]+)$/.exec(u);
    if (!m) return jsonOf({ error: 'mock: no route' }, 404);
    if (state.status !== 200) return jsonOf({ type: 'error', error: { type: 'authentication_error', message: 'mock' } }, state.status);
    return jsonOf({ id: decodeURIComponent(m[1]), max_tokens: 64000, capabilities: ANTHROPIC_CAPS });
  };
  return { fetch, calls, state };
}

function noKeyIn(res) {
  const text = `${res.out}${res.err}`;
  for (const raw of ANTHROPIC_RAW) assert.ok(!text.includes(raw), 'a Key in the output');
  assert.doesNotMatch(text, /sk-(ant|or-v1)-/, 'a Key-shaped string in the output');
}

async function anthropicRoot(label) {
  const r = root(label, null);
  appendFileSync(join(r, '.env'), `CLO_ANTHROPIC_API_KEY=${FAKE_ANTHROPIC_KEY}\n`);
  writePriceBook(r);
  const cfg = enabledConfig();
  cfg.qq.groups[GROUP_ID].noticeGiven = true;
  cfg.acks = { q0Recorded: true, d3: '', identityConfirmedAppId: APP_ID };
  writeFileSync(join(r, 'config.json'), JSON.stringify(withProviders(cfg, { active: 'anthropic', anthropicBaseUrl: 'http://127.0.0.1:9' }), null, 2));
  recordProvider(r);
  const env = ownEntryEnv(r);
  const locked = await clo(r, ['model', 'lock', '--provider', 'anthropic', '--confirm-price'], { env });
  assert.equal(locked.code, 0, `${locked.out}${locked.err}`);
  // Recorded once the set is settled (d3Records.js).
  assert.equal((await clo(r, ['ack', 'd3', 'test-only decision'], { env })).code, 0);
  withDb(r, (store) => {
    store.setControl('heartbeat_at', Date.now(), 'test');
    store.setControl('last_ready_at', Date.now(), 'test');
    store.setControl('gateway_key', store.key(FAKE_ANTHROPIC_KEY), 'test');
  });
  return { r, env };
}

// gatherLiveFacts in this process with a given rule record (recorded by default, as the registry ships): the checks
// `clo mode live` runs, without turning the mode live.
async function factsWithRules(r, env, fetch, rulesRecorded = () => true) {
  const sink = { write: () => {} };
  const ctx = makeContext({ env: testEnv(r, env), fetch, stdout: sink, stderr: sink });
  const cfg = readConfig(ctx);
  const record = { rulesRecorded };
  const facts = await gatherLiveFacts(ctx, cfg, record);
  return { facts, failed: livePreconditions(cfg, facts, record).failed };
}

test('anthropic live: hard_cap and key_valid decide with the project rules recorded; a record that says otherwise sends no Key (control)', async () => {
  const { r, env } = await anthropicRoot('anthropic-live');
  const an = fakeAnthropic({ status: 401 });
  const live = () => clo(r, ['mode', 'live'], { fetch: an.fetch, env });

  // D3 first: until it is recorded nothing is sent to the provider at all.
  // No D3: no record for the set either (acks.d3 is that record).
  editConfig(r, (c) => { c.acks.d3 = ''; delete c.acks.d3Records; });
  const noD3 = await live();
  assert.equal(noD3.code, 1);
  assert.ok(failedCodes(noD3.out).includes('d3'));
  assert.ok(failedCodes(noD3.out).includes('key_valid'));
  assert.equal(an.calls.length, 0, 'no call before D3');
  const noD3Facts = await factsWithRules(r, env, an.fetch);
  assert.equal(an.calls.length, 0, 'no call before D3, even with the rules recorded');
  assert.equal(noD3Facts.facts.keyValid, false);
  editConfig(r, (c) => { c.acks.d3 = 'test-only decision'; });

  // A rule record that says the rules are unrecorded: live is refused whatever the Key says, and the Key stays here.
  const unrecorded = await factsWithRules(r, env, an.fetch, () => false);
  for (const code of ['hard_cap', 'key_valid', 'provider_rules']) assert.ok(unrecorded.failed.includes(code), `${code} in ${unrecorded.failed}`);
  assert.equal(an.calls.length, 0, 'no provider call while the project rules are unrecorded');

  // This build records the rules: the two locked models are read, and the 401 fails key_valid.
  const first = await live();
  assert.equal(first.code, 1);
  const codes = failedCodes(first.out);
  for (const code of ['hard_cap', 'key_valid']) assert.ok(codes.includes(code), `${code} in ${codes}`);
  assert.ok(!codes.includes('provider_rules'), 'the rules are recorded');
  for (const code of ['key_readable', 'key_limit', 'reconciled']) assert.ok(!codes.includes(code), `${code} is not checked on a Key that cannot be read`);
  assert.equal(an.calls.length, 2, 'with the rules recorded the two locked models are read');
  assert.ok(an.calls.every((c) => c.key === 'active' && c.auth === null && /^http:\/\/127\.0\.0\.1:9\/v1\/models\//.test(c.url)), 'the Key goes in x-api-key, to the entry base only');
  assert.ok(!an.calls.some((c) => c.url.endsWith('/key')), 'an Anthropic Key never reaches a Key-read endpoint');
  const recorded = await factsWithRules(r, env, an.fetch);
  assert.equal(recorded.facts.keyValid, false);
  assert.ok(recorded.facts.keyProblems.includes('primary:http_401'), 'the short code is named');
  noKeyIn(first);

  an.state.status = 200;
  const acked = await clo(r, ['ack', 'hard-cap', 'anthropic', '--kind', 'workspace_monthly', '--usd', '20', '--prepaid-no-reload'], { env });
  assert.equal(acked.code, 0, `${acked.out}${acked.err}`);
  const passing = await factsWithRules(r, env, an.fetch);
  assert.equal(passing.facts.keyValid, true);
  assert.deepEqual(passing.failed, [], 'the hard cap passes and so does the Key');
  const second = await live();
  assert.equal(second.code, 0, `${second.out}${second.err}`);
  assert.equal(effectiveOf(r).mode, 'live');
  noKeyIn(second);
  noKeyIn(acked);
});

test('anthropic live: a Key changed after the ack fails hard_cap, and so does a running process holding another Key (controls: the bound Key passes)', async () => {
  const { r, env } = await anthropicRoot('anthropic-rekey');
  const an = fakeAnthropic();
  const live = () => clo(r, ['mode', 'live'], { fetch: an.fetch, env });
  // The bound-Key controls read the facts in this process, so the mode never turns live between the runs below.
  const bound = async () => (await factsWithRules(r, env, an.fetch)).failed;
  assert.equal((await clo(r, ['ack', 'hard-cap', 'anthropic', '--kind', 'workspace_monthly', '--usd', '20', '--prepaid-no-reload'], { env })).code, 0);
  assert.deepEqual(await bound(), [], 'control: the bound Key');

  const envFile = join(r, '.env');
  const original = readFileSync(envFile, 'utf8');
  writeFileSync(envFile, original.replace(FAKE_ANTHROPIC_KEY, OTHER_ANTHROPIC_KEY));
  const seen = an.calls.length;
  const rekeyed = await live();
  assert.equal(rekeyed.code, 1);
  assert.deepEqual(failedCodes(rekeyed.out).sort(), ['gateway_key', 'hard_cap']);
  assert.match(rekeyed.out, /CLO_ANTHROPIC_API_KEY/, 'the hint names the Key by its .env name');
  assert.ok(an.calls.length > seen && an.calls.slice(seen).every((c) => c.key === 'other'), 'the new Key is the one checked');
  noKeyIn(rekeyed);
  writeFileSync(envFile, original);
  assert.deepEqual(await bound(), [], 'control: the bound Key again');

  // The process holds another Key. With no process recorded only gateway_key sees it; with one recorded, hard_cap does too.
  withDb(r, (store) => store.setControl('gateway_key', store.key(OTHER_ANTHROPIC_KEY), 'test'));
  assert.deepEqual(failedCodes((await live()).out).sort(), ['gateway_key']);
  const pidFile = join(r, '.runtime', 'pids', 'gateway.json');
  mkdirSync(dirname(pidFile), { recursive: true });
  writeFileSync(pidFile, JSON.stringify({ pid: 2147483000, runtime: 'own' }));
  assert.deepEqual(failedCodes((await live()).out).sort(), ['gateway_key', 'hard_cap']);
  rmSync(pidFile);
  assert.equal(effectiveOf(r).mode, 'dry-run');
});

test('an explicit OpenRouter entry goes live on the same checks as the implicit one', async () => {
  const r = root('explicit-or');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  editConfig(r, (c) => { withProviders(c); });
  const res = await clo(r, ['mode', 'live'], { fetch: provider.fetch });
  assert.equal(res.code, 0, `${res.out}${res.err}`);
  assert.equal(effectiveOf(r).mode, 'live');
  assert.ok(provider.calls.some((c) => c.url.endsWith('/key')), 'the OpenRouter Key is read');
});
