// The Q5 paid probe, with a mock OpenRouter and fake keys. Nothing here can reach OpenRouter or QQ.
// The turns run through the project's own turn runner in this process. Where a test is about the steps around the
// turns (the Key reads, the catalog, the lag), a stand-in stage keeps it quick.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  assertOwnNoQqRoute, buildPlan, checkCatalog, OPENROUTER_REASONING_FLOOR_TOKENS, OWN_FIELD_PRICE_BOUND, OWN_PRICE_CEILING, OWN_TURN_CALL_LIMIT, ownEffective, ownHistory, ownPresendRefusal, ownTurn, ownTurnBound,
  PROBE_KEY_NAME, PROBE_MAX_TOKENS, runOwnStage, classifyError, createSpendTracker, extraPriceFields, FAKE_APP_ID, FIXED, parseCli, priceAboveCeiling, PRICE_CEILING, PRIMARY_ID,
  probeConfig, reportedCostMicros, resolveEndpoint, restrictedFetch, runProbe, sanitizeResult, suggestConfig, tokenCostMicros, watchStopSignals,
} from '../../src/tools/q5-probe.mjs';
import { DECISION_INPUT_TOKENS, replyHoldMicros } from '../../src/clo-plugin/lib/core/ledger.js';
import { buildTurnRequest } from '../../src/clo-plugin/lib/core/turn.js';
import { endSpawnedChild } from '../../src/cli/platform.mjs';
import { cleanChildEnv } from '../harness/clean-env.mjs';
import { decisionText, defaultCatalog, startMockOpenRouter } from '../harness/mock-openrouter.mjs';
import { IS_WINDOWS, WINDOWS_ONLY } from '../harness/platform.mjs';
import { NODE, ROOT } from './_cli-helper.mjs';

const PROBE = join(ROOT, 'src', 'tools', 'q5-probe.mjs');
const NET_GUARD = pathToFileURL(join(ROOT, 'tests', 'harness', 'net-guard.mjs')).href;
const FAKE_KEY = 'sk-or-v1-CANARYKEY-Q5-UNIT-NEVER-PRINT';
const CANARY = 'CANARYTEXT可洛不该落盘';

const dirs = [];
const mocks = [];
after(async () => {
  for (const m of mocks) await m.stop();
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const tempDir = (label) => {
  const d = mkdtempSync(join(tmpdir(), `clo-q5u-${label}-`));
  dirs.push(d);
  return d;
};

// The cap the user agreed to for the probe, and a Key whose daily limit is not above it, as the tool requires.
const OWN_CAP = 0.12;
const WITHIN_CAP = { limit: 0.12, limit_remaining: 0.12 };
// The real catalog row at the locked price. The mock's default row has a $6.25 cache write, above the probe's ceiling.
const LOCKED = Object.freeze({ prompt: '0.000004', completion: '0.00002', input_cache_read: '0.0000002', input_cache_write: '0.000005', input_cache_write_1h: '0.000008' });
const LOCKED_PRICE = { inputPerM: 4, outputPerM: 20, cacheReadPerM: 0.2, cacheWritePerM: 5 };
const lockedCatalog = (pricing = LOCKED) => defaultCatalog().map((r) => (r.id.includes('opus') ? { ...r, pricing } : r));

async function mock() {
  const m = await startMockOpenRouter();
  mocks.push(m);
  const setKey = m.setKey;
  m.setKey = (over) => setKey({ ...WITHIN_CAP, ...over });
  m.setKey({});
  m.setCatalog(lockedCatalog());
  m.setScript(() => ({ text: '四个。', usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.001 } }));
  m.setDecision(() => ({ text: decisionText(), usage: { prompt_tokens: 50, completion_tokens: 5, cost: 0.0001 } }));
  return m;
}

const plan = buildPlan(ROOT);
const ownPlan = plan;

// A stage that makes no request and notes it was reached. With spend it counts that much as reported, as a turn would.
const stage = ({ spend = 0, then = null, stop = null } = {}) => {
  const calls = [];
  const fn = async (args) => {
    calls.push(args);
    if (spend) args.tracker.addReported(spend);
    then?.(args);
    return { stop };
  };
  fn.calls = calls;
  return fn;
};

// The stand-in stage unless a test passes the real one (ownRun below).
async function run(m, over = {}) {
  const dir = tempDir('run');
  const said = [];
  const ownStage = over.ownStage ?? stage();
  const resultPath = join(dir, 'captures', 'q5-results.jsonl');
  const out = await runProbe({
    plan, baseUrl: m.base, key: FAKE_KEY, maxUsd: OWN_CAP, resultPath, say: (s) => said.push(s), ownStage, repoRoot: ROOT, testMode: true,
    lagMs: 0, pollMs: 1, ...over,
  });
  const raw = existsSync(resultPath) ? readFileSync(resultPath, 'utf8') : '';
  const lines = raw.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { ...out, said: said.join('\n'), raw, lines, ownStage };
}

const paid = (m) => m.requests.length;

// Fails closed: the .env under the test root is recorded by any read, and the record stays outside it.
function tracker(dir) {
  const file = join(dir, 'fs-tracker.mjs');
  writeFileSync(file, `
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const LOG = process.env.CLO_FS_LOG;
const seen = (p) => { if (typeof p === 'string' && /[\\\\/]\\.env$/i.test(p)) fs.appendFileSync(LOG, p + '\\n'); };
for (const name of ['readFileSync', 'openSync', 'statSync', 'existsSync']) {
  const orig = fs[name];
  fs[name] = function tracked(p, ...rest) { seen(p); return orig.call(this, p, ...rest); };
}
syncBuiltinESMExports();
`);
  return pathToFileURL(file).href;
}

// Not spawnSync: the mock lives in this process and has to answer while the child waits.
function cli(args, { root, base = 'http://127.0.0.1:9/api/v1', extra = {}, imports = [] }) {
  return new Promise((res, rej) => {
    const child = spawn(NODE, [...imports.map((i) => `--import=${i}`), '--disable-warning=ExperimentalWarning', PROBE, ...args], {
      cwd: tmpdir(),
      env: cleanChildEnv({ CLO_TEST_ROOT: root, CLO_Q5_TEST_BASE: base, ...extra }),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    // None of these runs should take this long. If one does, fail and take its whole tree down.
    const limit = setTimeout(() => {
      // Off Windows the tree is ended through the child's own handle.
      if (!IS_WINDOWS) return endSpawnedChild(child);
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { cwd: tmpdir(), env: cleanChildEnv(), windowsHide: true });
    }, 45000);
    child.on('error', rej);
    child.on('close', (status) => {
      clearTimeout(limit);
      res({ status, stdout, stderr });
    });
  });
}

// The chat Key and a QQ secret are in the file on purpose: the probe must take neither.
function cliRoot(label, envText = `CLO_TEST_API_KEY=${FAKE_KEY}\nCLO_CHAT_API_KEY=sk-or-v1-CHATKEY-NOT-FOR-THE-PROBE\nCLO_QQ_APP_SECRET=REAL-LOOKING-QQ-SECRET\n`) {
  const root = tempDir(label);
  writeFileSync(join(root, '.env'), envText);
  return root;
}

// --- without approval ---

test('positive control: the watchers do see the .env read and the request once it is approved', async () => {
  const m = await mock();
  m.setKey({ limit: null, limit_reset: null });
  const root = cliRoot('control');
  const fsLog = join(root, 'fs.log');
  const r = await cli(['--approve', '--max-usd', '100'], { root, base: m.base, imports: [tracker(root)], extra: { CLO_FS_LOG: fsLog } });
  assert.equal(r.status, 1);
  assert.ok(readFileSync(fsLog, 'utf8').includes('.env'), 'the tracker works');
  assert.ok(m.other.some((o) => o.url.endsWith('/key')), 'the mock counts requests');
  assert.equal(paid(m), 0, 'a key with no daily limit gets no paid call');
  assert.match(r.stdout, /no daily limit/);
});

test('--approve needs --max-usd, and a cap under the worst case refuses, both with no request and no .env read', async () => {
  const m = await mock();
  const root = cliRoot('nocap');
  const fsLog = join(root, 'fs.log');
  const noCap = await cli(['--approve'], { root, base: m.base, imports: [tracker(root), NET_GUARD], extra: { CLO_FS_LOG: fsLog, CLO_NET_GUARD_LOG: join(root, 'net.jsonl') } });
  assert.equal(noCap.status, 2);
  assert.match(noCap.stderr, /--max-usd/);
  const tooLow = await cli(['--approve', '--max-usd', '0.01'], { root, base: m.base, imports: [tracker(root)], extra: { CLO_FS_LOG: fsLog } });
  assert.equal(tooLow.status, 2);
  assert.match(tooLow.stderr, /above --max-usd/);
  assert.equal(paid(m) + m.other.length, 0);
  assert.equal(existsSync(fsLog), false);
});

test('no free text: an unknown argument stops it, and --runtime is an unknown argument now (owner, 2026-12-14)', () => {
  for (const args of [['--text', '你好'], ['你好'], ['--max-usd', 'lots'], ['--lag-minutes', '99'], ['--approve', '--prompt', 'x']]) {
    assert.ok(parseCli(args).error, args.join(' '));
  }
  assert.deepEqual(parseCli(['--approve', '--max-usd', '2.5', '--lag-minutes', '5']), { approve: true, maxUsd: 2.5, lagMinutes: 5 });
  assert.deepEqual(parseCli([]), { approve: false, maxUsd: null, lagMinutes: 20 }, 'positive control: no argument parses');
  const unknown = parseCli(['--bogus']).error;
  assert.ok(unknown, 'control: an unknown option is refused');
  for (const args of [['--runtime'], ['--runtime', 'own'], ['--runtime', 'OWN'], ['--runtime', 'openclaw'], ['--approve', '--runtime', 'own']]) assert.equal(parseCli(args).error, unknown, args.join(' '));
  const src = readFileSync(PROBE, 'utf8');
  assert.ok(!/process\.argv\[[2-9]\]/.test(src), 'no positional text');
});

test('the persona files in the plan still carry the policy text', () => {
  assert.ok(plan.texts.systemPrompt.includes(plan.texts.policy));
});

// --- cap ---

test('tracker: reported cost and missing usage both count, and it refuses what could pass the cap', () => {
  const t = createSpendTracker(1000);
  assert.equal(t.canAfford(1000), true);
  t.addReported(400);
  assert.equal(t.canAfford(600), true);
  assert.equal(t.canAfford(601), false);
  t.addMissing(500);
  assert.equal(t.canAfford(101), false, 'missing usage is not free');
  assert.equal(t.canAfford(100), true);
  assert.deepEqual(t.totals(), { reportedMicros: 400, countedAtWorstMicros: 500, missingCount: 1, totalMicros: 900, capMicros: 1000 });
  for (const usage of [null, undefined, {}, { cost: 0 }, { cost: -1 }, { cost: 'x' }, { cost: NaN }]) assert.equal(reportedCostMicros(usage), null);
  assert.equal(reportedCostMicros({ cost: 0.0012 }), 1200);
});

test('positive control for the stand-in stage: the run reaches it once, and what it spends is counted', async () => {
  const m = await mock();
  const r = await run(m, { ownStage: stage({ spend: 3200 }) });
  assert.equal(r.stopReason, null);
  assert.equal(r.ownStage.calls.length, 1);
  assert.equal(r.totals.reportedMicros, 3200);
  assert.match(r.said, /Total reported spend: \$0\.0032/);
});

test('a plan above the cap throws before any request', async () => {
  const m = await mock();
  await assert.rejects(run(m, { maxUsd: 0.01 }), /above --max-usd/);
  assert.equal(paid(m) + m.other.length, 0);
});

// --- stop rules ---

test('a region word in a 200 body also stops, as suspected', () => {
  const c = classifyError(200, { code: 403, message: 'not available in your region' });
  assert.equal(c.class, 'region_suspected');
  assert.equal(c.stop, true);
});

test('only a structured marker is a confirmed region error: a word in free text is suspected, and quoted text does not count', () => {
  assert.equal(classifyError(400, { code: 400, type: 'unsupported_country_region_territory' }).class, 'region');
  assert.equal(classifyError(500, { code: 500, message: 'upstream server in another region restarted' }).class, 'region_suspected');
  assert.equal(classifyError(403, { code: 403, metadata: { reasons: ['text mentions a country'], flagged_input: 'x' } }).class, 'moderation');
  assert.equal(classifyError(403, { code: 403, metadata: { raw: 'the country is mentioned here' } }).class, 'forbidden_other', 'raw is quoted provider text');
  assert.equal(classifyError(400, { code: 400, message: 'bad', metadata: { reasons: ['region'] } }).class, 'bad_request');
  assert.equal(classifyError(500, { code: 500, message: 'plain failure' }).class, 'server', 'positive control');
});

test('classifier controls: an ordinary 403 is not region, and the metadata shape comes back as names and types only', () => {
  const c = classifyError(403, { code: 403, type: 'forbidden', message: `flagged ${CANARY}`, metadata: { reasons: [CANARY], flagged_input: CANARY, provider_name: 'Anthropic', 'has space': 1, raw: CANARY } });
  assert.equal(c.class, 'moderation');
  assert.equal(c.stop, true);
  assert.deepEqual(c.metadataKeys, ['reasons', 'flagged_input', 'provider_name', 'other_key', 'raw']);
  assert.deepEqual(c.metadataTypes, ['reasons:array', 'flagged_input:string', 'provider_name:string', 'other_key:number', 'raw:string']);
  assert.ok(!JSON.stringify(c).includes(CANARY));
  // A region word inside the flagged text is the user's text, not the provider's verdict.
  assert.equal(classifyError(403, { code: 403, metadata: { flagged_input: 'which country is it' } }).class, 'moderation');
  assert.equal(classifyError(402, { code: 402, metadata: { limit_source: 'openrouter_credits' } }).class, 'credits');
  assert.equal(classifyError(403, { code: 403, metadata: { limit_source: 'openrouter_key_limit' } }).limitSource, 'openrouter_key_limit');
  assert.equal(classifyError(500, { code: 500 }).stop, false);
});

test('a stage that reports a stop ends the run, with no lag wait', async () => {
  const m = await mock();
  const r = await run(m, { ownStage: stage({ stop: 'own_turn_failed' }), lagMs: 60000 });
  assert.equal(r.stopReason, 'own_turn_failed');
  assert.equal(r.lag, null);
  assert.equal(m.other.filter((o) => o.url.endsWith('/key')).length, 2, 'the opening read and one closing read');
  assert.equal(r.lines.filter((l) => l.kind === 'key_check').length, 1);
});

// --- the Key is the real ceiling ---

test('a daily limit above --max-usd refuses the run with no paid call', async () => {
  const m = await mock();
  m.setKey({ limit: 1000000, limit_remaining: 1000000 });
  const r = await run(m);
  assert.equal(r.stopReason, 'key_limit_above_cap');
  assert.equal(paid(m), 0);
  assert.equal(r.ownStage.calls.length, 0);
  assert.match(r.said, /above --max-usd/);
  const atCap = await mock();
  atCap.setKey({ limit: OWN_CAP, limit_remaining: OWN_CAP });
  const ok = await run(atCap);
  assert.equal(ok.stopReason, null, 'positive control: a limit equal to the cap passes');
  assert.equal(ok.ownStage.calls.length, 1);
});

test('Key spend above the cap or the tracker ends the run as not completed, even when the lag matched at once', async () => {
  const m = await mock();
  m.setKey({ usage: 10 });
  const r = await run(m, { lagMs: 60000, pollMs: 1, ownStage: stage({ spend: 3200, then: () => m.setKey({ usage: 510 }) }) });
  assert.equal(r.stopReason, 'key_delta_above_cap');
  assert.ok(r.lag.matchedMs !== null, 'the lag did match early, which is what hid this before');
  assert.deepEqual(r.keyCheck.flags, ['key_delta_above_cap', 'key_delta_above_tracker']);
  assert.match(r.said, /WARNING: the Key shows more than the cap/);
  const summary = r.lines.find((l) => l.kind === 'summary');
  assert.equal(summary.completed, false);
  assert.deepEqual(summary.flags, ['key_delta_above_cap', 'key_delta_above_tracker']);
  assert.equal(r.lines.find((l) => l.kind === 'key_check').keyDeltaUsd, 500);
});

test('Key spend above the tracker alone is flagged, and a figure matching it is not', async () => {
  const over = await mock();
  over.setKey({ usage: 10 });
  const r = await run(over, { ownStage: stage({ spend: 3200, then: () => over.setKey({ usage: 10.05 }) }) });
  assert.equal(r.stopReason, 'key_delta_above_tracker');
  assert.match(r.said, /something else used this Key/);
  const fine = await mock();
  fine.setKey({ usage: 10 });
  const ok = await run(fine, { ownStage: stage({ spend: 3200, then: () => fine.setKey({ usage: 10.0032 }) }) });
  assert.equal(ok.stopReason, null, 'positive control');
  assert.deepEqual(ok.keyCheck.flags, []);
});

test('the Key is read after a stop too, and a stop keeps its reason while the flag is recorded', async () => {
  const m = await mock();
  m.setKey({ usage: 10 });
  const r = await run(m, { ownStage: stage({ stop: 'own_turn_failed', then: () => m.setKey({ usage: 510 }) }) });
  assert.equal(r.stopReason, 'own_turn_failed');
  assert.ok(r.keyCheck.flags.includes('key_delta_above_cap'));
  assert.match(r.said, /WARNING: the Key shows more than the cap/);
});

test('a Key that cannot be read at the end means an unknown spend, so the run is not completed', async () => {
  const m = await mock();
  const r = await run(m, { ownStage: stage({ then: () => m.setKeyStatus(500) }) });
  assert.equal(r.stopReason, 'key_unreadable');
  assert.match(r.said, /Could not read the Key at the end/);
});

test('with nothing paid tried, there is no closing read', async () => {
  const m = await mock();
  m.setKey({ limit: null, limit_remaining: null });
  const r = await run(m);
  assert.equal(r.stopReason, 'no_daily_limit');
  assert.equal(m.other.filter((o) => o.url.endsWith('/key')).length, 1);
  assert.equal(r.keyCheck, null);
});

// --- prices ---

test('a price the estimate does not cover refuses the run; one for something never sent is noted', async () => {
  for (const [field, value] of [['request', '5'], ['internal_reasoning', '0.001'], ['some_new_price', '1']]) {
    const m = await mock();
    m.setCatalog(lockedCatalog().map((r) => (r.id.includes('opus') ? { ...r, pricing: { ...r.pricing, [field]: value } } : r)));
    const r = await run(m);
    assert.equal(r.stopReason, 'catalog_primary_price_outside_estimate', field);
    assert.equal(paid(m), 0, field);
    assert.equal(r.ownStage.calls.length, 0, field);
  }
  const m = await mock();
  m.setCatalog(lockedCatalog().map((r) => (r.id.includes('haiku') ? { ...r, pricing: { ...r.pricing, request: '1' } } : r)));
  assert.equal((await run(m)).stopReason, 'catalog_decision_price_outside_estimate');

  const unused = await mock();
  unused.setCatalog(lockedCatalog().map((r) => (r.id.includes('opus') ? { ...r, pricing: { ...r.pricing, web_search: '0.01', image: '1', request: '0', internal_reasoning: '0' } } : r)));
  const passed = await run(unused);
  assert.equal(passed.stopReason, null, 'real rows carry these, and this tool sends no search or image');
  assert.equal(passed.ownStage.calls.length, 1);
  assert.match(passed.said, /also prices web_search, image/);
  assert.deepEqual(passed.lines.find((l) => l.kind === 'catalog').unusedPriceFields, ['web_search', 'image']);
  assert.deepEqual(extraPriceFields({ pricing: { prompt: '1', completion: '1', input_cache_read: '1', input_cache_write: '1' } }), { refused: [], unused: [] });
  assert.deepEqual(extraPriceFields({ pricing: { discount: 'x' } }).refused, ['discount'], 'unreadable is not zero');
});

test('real catalog rows pass, and their extra fields are still bounded by the ceilings', async () => {
  // Copied from the real catalog. An earlier version refused these, because the mock had neither field.
  const opus = { prompt: '0.000004', completion: '0.00002', web_search: '0.01', input_cache_read: '0.0000002', input_cache_write: '0.000005', input_cache_write_1h: '0.000008' };
  const haiku = { prompt: '0.0000001', completion: '0.0000005', web_search: '0.01', input_cache_read: '0.00000001', input_cache_write: '0.000000125', input_cache_write_1h: '0.0000002', overrides: [{ min_prompt_tokens: 100000, prompt: '0.0000005', completion: '0.0000025', input_cache_read: '0.00000005', input_cache_write: '0.000000625', input_cache_write_1h: '0.000001' }] };
  const priced = (o, h) => defaultCatalog().map((r) => {
    if (r.id.includes('opus')) return { ...r, pricing: o };
    if (r.id.includes('haiku')) return { ...r, pricing: h };
    return r;
  });
  const real = await mock();
  real.setCatalog(priced(opus, haiku));
  const ran = await run(real);
  assert.equal(ran.stopReason, null, 'the exact real rows run');
  assert.equal(ran.ownStage.calls.length, 1);
  assert.deepEqual(extraPriceFields({ pricing: haiku }), { refused: [], unused: ['web_search'] });
  assert.equal(priceAboveCeiling({ pricing: opus }, PRICE_CEILING.primary), false, 'exactly at the $8 ceiling is not above it');

  const refusals = [
    ['a 1h write above the ceiling', { ...opus, input_cache_write_1h: '0.000009' }, haiku, 'catalog_primary_price_above_ceiling'],
    ['an override input above the ceiling', opus, { ...haiku, overrides: [{ min_prompt_tokens: 1, prompt: '0.000003' }] }, 'catalog_decision_price_above_ceiling'],
    ['an override output above the ceiling', opus, { ...haiku, overrides: [{ min_prompt_tokens: 1, completion: '0.000011' }] }, 'catalog_decision_price_above_ceiling'],
    ['a later override above the ceiling', opus, { ...haiku, overrides: [...haiku.overrides, { min_prompt_tokens: 200000, input_cache_write_1h: '0.000003' }] }, 'catalog_decision_price_above_ceiling'],
    ['an override with an unknown rate', opus, { ...haiku, overrides: [{ min_prompt_tokens: 1, request: '1' }] }, 'catalog_decision_price_outside_estimate'],
    ['overrides that are not a list', opus, { ...haiku, overrides: { prompt: '0.0000001' } }, 'catalog_decision_price_outside_estimate'],
    ['an override rate that cannot be read', opus, { ...haiku, overrides: [{ prompt: 'cheap' }] }, 'catalog_decision_price_outside_estimate'],
    ['a nested override', opus, { ...haiku, overrides: [{ prompt: ['0.1'] }] }, 'catalog_decision_price_outside_estimate'],
  ];
  for (const [name, o, h, stop] of refusals) {
    const m = await mock();
    m.setCatalog(priced(o, h));
    const r = await run(m);
    assert.equal(r.stopReason, stop, name);
    assert.equal(paid(m), 0, name);
  }
});

test('the tokens at the catalog price: plain, cached and written parts each at their own rate', () => {
  const price = { inputPerM: 5, outputPerM: 20, cacheReadPerM: 0.5, cacheWritePerM: 6.25 };
  assert.equal(tokenCostMicros({ prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 40, cache_write_tokens: 20 } }, price), 40 * 5 + 40 * 0.5 + 20 * 6.25 + 10 * 20);
  assert.equal(tokenCostMicros({}, price), null);
});

// --- redirects ---

function redirectServer(routes) {
  const server = createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      const route = routes(req);
      res.writeHead(route.status ?? 200, { 'Content-Type': 'application/json', ...(route.location ? { Location: route.location } : {}) });
      res.end(JSON.stringify(route.body ?? {}));
    });
  });
  return new Promise((r) => {
    server.listen(0, '127.0.0.1', () => r({ origin: `http://127.0.0.1:${server.address().port}`, stop: () => new Promise((d) => { server.closeAllConnections(); server.close(d); }) }));
  });
}

test('a redirect is refused: nothing reaches another origin, and a 307 does not send a paid POST again', async () => {
  const elsewhere = [];
  const other = await redirectServer((req) => {
    elsewhere.push(`${req.method} ${req.url}`);
    return { body: {} };
  });
  const posts = [];
  const first = await redirectServer((req) => {
    if (req.url.endsWith('/key')) return { body: { data: { usage: 0, limit: 0.12, limit_remaining: 0.12, limit_reset: 'daily' } } };
    if (req.url.endsWith('/models')) return { body: { data: lockedCatalog() } };
    posts.push(req.url);
    return { status: 307, location: `${other.origin}/api/v1/chat/completions` };
  });
  try {
    const r = await run({ base: `${first.origin}/api/v1` }, { baseUrl: `${first.origin}/api/v1`, ownStage: runOwnStage });
    assert.deepEqual(elsewhere, [], 'the other origin saw nothing');
    assert.equal(posts.length, 1, 'positive control: the turn was sent, once');
    assert.ok(r.stopReason, 'and the run stopped there');
    assert.equal(r.totals.missingCount, 1, 'and it counts at its bound');

    const keyMoved = await redirectServer(() => ({ status: 302, location: `${other.origin}/api/v1/key` }));
    const moved = await run({ base: `${keyMoved.origin}/api/v1` }, { baseUrl: `${keyMoved.origin}/api/v1` });
    await keyMoved.stop();
    assert.equal(moved.stopReason, 'key_read_network');
    assert.deepEqual(elsewhere, []);
  } finally {
    await first.stop();
    await other.stop();
  }
});

test('its fetch refuses another origin before calling anything, and always asks for no redirects', async () => {
  const seen = [];
  const http = restrictedFetch('http://127.0.0.1:5/api/v1', (url, init) => {
    seen.push({ url, init });
    return 'called';
  });
  assert.throws(() => http('http://127.0.0.1:6/api/v1/key', {}), /outside the model host/);
  assert.throws(() => http('https://example.invalid/key'), /outside the model host/);
  assert.equal(seen.length, 0);
  assert.equal(http('http://127.0.0.1:5/api/v1/key', { method: 'GET' }), 'called');
  assert.equal(http('http://127.0.0.1:5/api/v1/key'), 'called');
  assert.deepEqual(seen.map((c) => c.init.redirect), ['error', 'error']);
});

// --- stopping ---

test('every way of being told to stop aborts the run, and the handlers come off', () => {
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) {
    const ac = new AbortController();
    const before = process.listenerCount(name);
    const off = watchStopSignals(ac);
    assert.equal(process.listenerCount(name), before + 1, name);
    process.emit(name);
    assert.equal(ac.signal.aborted, true, name);
    off();
    assert.equal(process.listenerCount(name), before, name);
  }
  const src = readFileSync(PROBE, 'utf8');
  assert.match(src, /const stopWatching = watchStopSignals\(ac\);/, 'main uses it');
  assert.match(src, /signal: ac\.signal/, 'and passes the signal on');
});

// --- the key ---

test('a key with no recognisable shape is still kept out of the results file', async () => {
  const plainKey = 'PLAINLOOKINGKEY12345';
  // The gate passes this as an identifier, so only the writer's own scrub can catch it.
  assert.equal(sanitizeResult({ state: plainKey }).state, plainKey);
  const m = await mock();
  const dir = tempDir('plainkey');
  const resultPath = join(dir, 'r.jsonl');
  const ownStage = async ({ record }) => {
    record({ kind: 'own_stage', state: plainKey, reason: 'visible_control' });
    return { stop: null };
  };
  await runProbe({ plan, baseUrl: m.base, key: plainKey, maxUsd: OWN_CAP, resultPath, say: () => {}, ownStage, repoRoot: ROOT, testMode: true, lagMs: 0, pollMs: 1 });
  const raw = readFileSync(resultPath, 'utf8');
  assert.ok(raw.includes('visible_control'), 'positive control: the line was written');
  assert.ok(!raw.includes(plainKey));
});

test('the CLI keeps the key out of stdout, stderr and results, and takes only that name from .env', async () => {
  const m = await mock();
  m.setKey({ limit: null });
  const root = cliRoot('clikey');
  const r = await cli(['--approve', '--max-usd', '100'], { root, base: m.base });
  assert.equal(r.status, 1);
  assert.ok(m.other.some((o) => o.url.endsWith('/key')), 'positive control: the key was read and the Key endpoint asked');
  for (const text of [r.stdout, r.stderr, readFileSync(join(root, 'captures', 'q5-results.jsonl'), 'utf8')]) {
    assert.ok(!text.includes(FAKE_KEY));
    assert.ok(!text.includes('REAL-LOOKING-QQ-SECRET'));
    assert.ok(!text.includes('CHATKEY'));
  }
  const src = readFileSync(PROBE, 'utf8');
  assert.equal(src.match(/parseEnvFile\(/g).length, 1, 'one read of .env');
  assert.ok(src.includes('parseEnvFile(paths.envFile, [PROBE_KEY_NAME])'), 'one name');
  assert.equal(PROBE_KEY_NAME, 'CLO_TEST_API_KEY');
  const ownEnvWrite = /process\.env\.(OPENROUTER_API_KEY|CLO_CHAT_API_KEY|CLO_TEST_API_KEY)\s*=/;
  assert.ok(ownEnvWrite.test('process.env.CLO_TEST_API_KEY = key'), 'positive control: the pattern sees a write of the probe Key');
  assert.ok(!ownEnvWrite.test(src), 'never put into its own environment');
});

test('an empty key is refused with no request', async () => {
  const m = await mock();
  const root = cliRoot('emptykey', 'CLO_TEST_API_KEY=\n');
  const r = await cli(['--approve', '--max-usd', '100'], { root, base: m.base });
  assert.equal(r.status, 2);
  assert.equal(paid(m) + m.other.length, 0);
});

test('a proxy variable refuses the run before .env is read', async () => {
  const m = await mock();
  const root = cliRoot('proxy');
  const fsLog = join(root, 'fs.log');
  const r = await cli(['--approve', '--max-usd', '100'], { root, base: m.base, imports: [tracker(root)], extra: { CLO_FS_LOG: fsLog, HTTPS_PROXY: 'http://127.0.0.1:1' } });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /proxy/i);
  assert.equal(existsSync(fsLog), false);
});

for (const [name, key] of [['no limit', { limit: null, limit_remaining: null }], ['a monthly limit', { limit_reset: 'monthly' }], ['no reset', { limit_reset: null }]]) {
  test(`a key with ${name} is refused, with no paid call`, async () => {
    const m = await mock();
    m.setKey(key);
    const r = await run(m);
    assert.equal(r.stopReason, 'no_daily_limit');
    assert.equal(paid(m), 0);
    assert.equal(r.ownStage.calls.length, 0);
  });
}

test('a key endpoint that refuses stops the run with no paid call', async () => {
  const m = await mock();
  m.setKeyStatus(401);
  const r = await run(m);
  assert.equal(r.stopReason, 'key_read_auth');
  assert.equal(paid(m), 0);
});

// --- the catalog ---

test('the catalog can stop the run before any paid call', async () => {
  const cases = [
    // A newer major is not in the model table, so the selector itself refuses it.
    ['a newer Opus', (c) => [...c, { ...c[0], id: 'anthropic/claude-opus-6', created: 200 }], 'catalog_selector_refused'],
    // The selector resolves to another table model than the probe's.
    ['another Opus', (c) => c.map((r) => (r.id === 'anthropic/claude-opus-5.5' ? { ...r, id: 'anthropic/claude-opus-5' } : r)), 'catalog_primary_id_differs'],
    ['no alias row', (c) => c.filter((r) => !r.id.startsWith('~')), 'catalog_selector_refused'],
    ['alias price differs', (c) => c.map((r) => (r.id.startsWith('~') ? { ...r, pricing: { ...r.pricing, completion: '0.0001' } } : r)), 'catalog_selector_refused'],
    ['price above the ceiling', (c) => c.map((r) => (r.id.includes('opus') ? { ...r, pricing: { ...r.pricing, completion: '0.00005' } } : r)), 'catalog_primary_price_above_ceiling'],
    ['no decision model', (c) => c.filter((r) => !r.id.includes('haiku')), 'catalog_price_missing'],
  ];
  for (const [what, edit, reason] of cases) {
    const m = await mock();
    m.setCatalog(edit(lockedCatalog()));
    const r = await run(m);
    assert.equal(r.stopReason, reason, what);
    assert.equal(paid(m), 0, what);
    assert.equal(r.ownStage.calls.length, 0, what);
  }
  const fine = await mock();
  assert.equal((await run(fine)).ownStage.calls.length, 1, 'positive control: the unedited catalog reaches the stage');
});

// --- QQ and project state ---

test('the probe has no QQ SDK, no QQ address, no mock QQ, and takes no QQ secret', () => {
  const src = readFileSync(PROBE, 'utf8');
  assert.ok(src.includes('createTurnRunner'), 'positive control: the source was read');
  for (const bad of ['@tencent-connect', 'sgroup.qq.com', 'bots.qq.com', 'CLO_QQ_API_BASE', "'.env'", 'mock-qq', 'CLO_QQ_APP_SECRET', 'node:child_process']) assert.ok(!src.includes(bad), bad);
});

test('the config the runner reads: fake identity, live, and config.json is never named', () => {
  const cfg = probeConfig({ repoRoot: ROOT, qqBase: 'http://127.0.0.1:5', port: 7 });
  assert.equal(cfg.qq.appId, FAKE_APP_ID);
  assert.equal(cfg.openrouter, undefined, 'the real run names no other model host');
  assert.equal(cfg.mode, 'live');
  assert.ok(!readFileSync(PROBE, 'utf8').includes("'config.json'"), 'never named as a file to read');
});

test('the endpoint is fixed outside test mode, and test mode takes loopback only', () => {
  assert.deepEqual(resolveEndpoint({}), { baseUrl: 'https://openrouter.ai/api/v1', testMode: false });
  assert.throws(() => resolveEndpoint({ CLO_Q5_TEST_BASE: 'http://127.0.0.1:1' }), /only allowed in test mode/);
  assert.throws(() => resolveEndpoint({ CLO_TEST_ROOT: 'x' }), /loopback/);
  assert.throws(() => resolveEndpoint({ CLO_TEST_ROOT: 'x', CLO_Q5_TEST_BASE: 'https://openrouter.ai/api/v1' }), /loopback/);
  assert.equal(resolveEndpoint({ CLO_TEST_ROOT: 'x', CLO_Q5_TEST_BASE: 'http://127.0.0.1:1/api/v1' }).testMode, true);
});

// --- results hold no text ---

test('the writer gate refuses anything shaped like a key, even in a field that takes short identifiers', () => {
  const key = `sk-or-v1-${'a1b2c3d4'.repeat(8)}`;
  assert.equal(key.length, 73);
  const out = sanitizeResult({ kind: 'x', reason: key, keyLimitReset: key, source: 'sk-short', refusedHosts: [key, 'clawhub.ai', 'sk-or-v1-x'], state: 'fine_value' });
  assert.deepEqual(out, { kind: 'x', refusedHosts: ['clawhub.ai'], state: 'fine_value' });
});

test('a /key answer echoing the key cannot put it in the results file', async () => {
  const m = await mock();
  m.setKey({ limit_reset: FAKE_KEY });
  const r = await run(m);
  assert.equal(r.stopReason, 'no_daily_limit');
  assert.ok(!r.raw.includes(FAKE_KEY));
  assert.equal(r.lines.find((l) => l.kind === 'key_read').keyLimitReset, 'other', 'a value outside the list is noted, not copied');
});

test('provider words in plain ASCII stay out of errorType, providerName and the metadata names', () => {
  const words = 'ascii_text_as_key_name';
  const c = classifyError(500, { code: 500, type: 'ASCII-provider-words_here', metadata: { provider_name: 'ascii-provider-words', [words]: 1, provider_name_2: 2 } });
  assert.equal(c.errorType, 'other');
  assert.equal(c.providerName, 'other');
  assert.deepEqual(c.metadataKeys, ['provider_name', 'other_key']);
  assert.ok(!JSON.stringify(c).includes('ascii'));
  assert.ok(!JSON.stringify(c).includes('ASCII'));
  // Positive controls: known names still come through, which is what Q5 is there to read.
  const known = classifyError(403, { code: 403, type: 'forbidden', metadata: { provider_name: 'Amazon Bedrock', limit_source: 'openrouter_key_limit', model_slug: 'x' } });
  assert.equal(known.errorType, 'forbidden');
  assert.equal(known.providerName, 'amazon_bedrock');
  assert.deepEqual(known.metadataKeys, ['provider_name', 'limit_source', 'model_slug']);
});

test('the writer gate: unknown keys, text with spaces and non-ASCII never pass, and plain figures do', () => {
  const out = sanitizeResult({
    kind: 'call', costUsd: 0.5, usageMissing: false, class: 'ok', state: 'a b', reason: CANARY, model: 'x', message: 'y', metadataKeys: ['fine', 'not fine', CANARY], tier: null, durationMs: Infinity, id: { a: 1 },
  });
  assert.deepEqual(out, { kind: 'call', costUsd: 0.5, usageMissing: false, class: 'ok', metadataKeys: ['fine'], tier: null });
});

// --- lag and suggestions ---

test('the lag: from the last paid turn until the Key shows the reported spend', async () => {
  const m = await mock();
  m.setKey({ usage: 10 });
  const r = await run(m, { lagMs: 60000, pollMs: 10, ownStage: stage({ spend: 3200, then: () => { setTimeout(() => m.setKey({ usage: 10.0032 }), 60); } }) });
  assert.equal(r.stopReason, null);
  assert.ok(r.lag.matchedMs >= 40, `matched at ${r.lag.matchedMs}`);
  assert.equal(r.lag.timedOut, false);
  assert.ok(r.lag.polls >= 2);
  const line = r.lines.find((l) => l.kind === 'lag');
  assert.equal(line.keyDeltaUsd, 0.0032);
  assert.equal(line.reportedUsd, 0.0032);
});

test('a Key that never catches up times out, and a suggestion says so', async () => {
  const m = await mock();
  m.setKey({ usage: 10 });
  const r = await run(m, { lagMs: 60, pollMs: 10, ownStage: stage({ spend: 3200 }) });
  assert.equal(r.lag.timedOut, true);
  assert.equal(r.lag.matchedMs, null);
  assert.equal(r.suggestions.find((s) => s.name === 'ledger.UNSETTLED_CLEAR_MS').basis, 'lag_not_reached_rerun_longer');
});

test('suggestions come from the figures, and are only ever labelled and printed', async () => {
  const base = { plan, turns: [], lag: null, prices: null };
  const pick = (list, name) => list.find((s) => s.name === name);
  const empty = suggestConfig(base);
  assert.equal(pick(empty, 'claudeModel.maxTokens').basis, 'no_data');
  assert.equal(pick(empty, 'claudeModel.maxTokens').suggested, plan.primaryMaxTokens);
  assert.equal(pick(empty, 'ledger.UNSETTLED_CLEAR_MS').basis, 'no_data');
  assert.equal(pick(empty, 'ledger.decisionHoldInputTokens').current, DECISION_INPUT_TOKENS, 'the current hold is the ledger\'s');

  const turn = (over) => ({ outputTokens: 100, finishReason: 'stop', modelCallErrors: 0, ...over });
  assert.equal(pick(suggestConfig({ ...base, turns: [turn({})] }), 'claudeModel.maxTokens').basis, 'keep_small_sample');
  assert.equal(pick(suggestConfig({ ...base, turns: [turn({ outputTokens: 2000 })] }), 'claudeModel.maxTokens').suggested, 4000);
  assert.equal(pick(suggestConfig({ ...base, turns: [turn({})] }), 'budget.providerFailStreakPause').basis, 'no_failure_seen');
  assert.equal(pick(suggestConfig({ ...base, turns: [turn({ modelCallErrors: 1 })] }), 'budget.providerFailStreakPause').basis, 'failures_seen_review_by_hand');
  assert.equal(pick(suggestConfig({ ...base, lag: { matchedMs: 20 * 60000, firstDeltaMs: 1 } }), 'ledger.UNSETTLED_CLEAR_MS').suggested, 40 * 60000);
  assert.equal(pick(suggestConfig({ ...base, lag: { matchedMs: 1000, firstDeltaMs: 1 } }), 'ledger.UNSETTLED_CLEAR_MS').suggested, 15 * 60000);

  const m = await mock();
  const r = await run(m);
  assert.match(r.said, /SUGGESTION claudeModel\.maxTokens/);
  assert.match(r.said, /suggestions only: nothing was changed/);
  assert.ok(!/writeConfig|writeFileSync\([^)]*configJson|writeAtomic\([^)]*configJson/.test(readFileSync(PROBE, 'utf8')), 'no route to writing config.json');
});

// --- the wrapper ---

const POWERSHELL = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function ps(args, root) {
  return spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-File', join(ROOT, 'scripts', 'q5-probe.ps1'), ...args], {
    cwd: tmpdir(),
    env: cleanChildEnv({ CLO_TEST_ROOT: root, CLO_Q5_TEST_BASE: 'http://127.0.0.1:9/api/v1', PSModulePath: process.env.PSModulePath }),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 120000,
  });
}

// The text checks need no PowerShell, so they run on every platform. The test below repeats them next to the runs.
test('the wrapper text is ASCII and uses the private Node', () => {
  const text = readFileSync(join(ROOT, 'scripts', 'q5-probe.ps1'));
  assert.ok(text.length > 0, 'positive control: the wrapper was read');
  assert.ok(text.every((b) => b < 128), 'scripts/q5-probe.ps1 must be ASCII');
  const src = text.toString();
  assert.ok(src.includes('_env.ps1'), 'clears proxy variables');
  assert.ok(src.includes('$NodeExe'));
  // Without CmdletBinding an undeclared -Runtime would land unread in $args and the plan would print with exit 0.
  assert.match(src, /^\[CmdletBinding\(\)\]\r?\nparam\(/m, 'the wrapper is an advanced script, so unknown parameters are refused');
  assert.match(src, /\[switch\]\$Approve/, 'positive control: the param block was found');
});

test('the wrapper is ASCII, uses the private Node, and carries output and exit codes', { skip: WINDOWS_ONLY }, () => {
  const text = readFileSync(join(ROOT, 'scripts', 'q5-probe.ps1'));
  assert.ok(text.every((b) => b < 128), 'scripts/q5-probe.ps1 must be ASCII');
  const src = text.toString();
  assert.ok(src.includes('_env.ps1'), 'clears proxy variables');
  assert.ok(src.includes('$NodeExe'));

  const root = cliRoot('ps');
  const plain = ps([], root);
  assert.equal(plain.status, 0, plain.stderr);
  assert.ok(plain.stdout.includes(FIXED.turns[0]), 'UTF-8 survives the pipe');
  assert.match(plain.stdout, /no request was made/);
  const noCap = ps(['-Approve'], root);
  assert.equal(noCap.status, 2);
  assert.match(`${noCap.stdout}${noCap.stderr}`, /--max-usd/);
  const low = ps(['-Approve', '-MaxUsd', '0.01'], root);
  assert.equal(low.status, 2);
});

// --- the turns: the project's turn runner in this process, against the mock OpenRouter ---

const isOwnTurn = (rec) => Array.isArray(rec.body?.messages?.[0]?.content);
const ownRequests = (m) => m.requests.filter(isOwnTurn);
const FAKE_IDS = ['Q5FAKEGROUP', 'Q5FAKEOWNER', 'Q5FAKEMEMBER', 'Q5FAKEBOT', FAKE_APP_ID, '127.0.0.1'];
// The turns answer this unless a test says otherwise.
const ANSWER = '四个：春夏秋冬。';
// Near the real shape: a cold turn writes the system prompt to the cache, a warm one reads it. Both costs sit at the
// locked price, so the price check passes.
const COLD = Object.freeze({ prompt_tokens: 4500, completion_tokens: 150, prompt_tokens_details: { cache_write_tokens: 4400 }, cost: 0.025 });
const WARM = Object.freeze({ prompt_tokens: 4700, completion_tokens: 150, prompt_tokens_details: { cached_tokens: 4400 }, cost: 0.006 });
// The turn-1 figure counted for COLD: the tokens at the catalog price, which are more than the reported cost.
const COLD_COUNTED = 100 * 4 + 4400 * 5 + 150 * 20;
const T1_BOUND = ownPlan.turns[0].boundMicros;

async function ownMock(turnStep) {
  const m = await mock();
  m.setScript((rec) => {
    if (!isOwnTurn(rec)) return { text: '四个。', usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.001 } };
    const n = ownRequests(m).length;
    return turnStep?.(rec, n) ?? { text: ANSWER, usage: n === 1 ? COLD : WARM };
  });
  return m;
}

const ownRun = (m, over = {}) => run(m, { ownStage: runOwnStage, ...over });
const ownLines = (r) => r.lines.filter((l) => l.kind === 'own_turn');
// Turn 2's gate figure, computed here from the body the mock received and the formula the plan prints.
const gateFormula = (body, p1) => Math.ceil((Math.ceil(1.05 * p1) + Buffer.byteLength(JSON.stringify(body.messages[1]), 'utf8') + 64) * 5.5 + 1200 * 22);
const byteBound = (body) => Math.ceil((Buffer.byteLength(JSON.stringify(body.messages), 'utf8') + 500) * 5.5 + body.max_tokens * 22);

test('own plan: no direct call, two turns of one request, turn 1 bounded from its exact bytes, and turn 2 gated', () => {
  assert.equal(ownPlan.runtime, 'own');
  assert.equal(ownPlan.calls.length, 0);
  assert.equal(OWN_TURN_CALL_LIMIT, 1);
  assert.equal(ownPlan.turnCallLimit, 1);
  assert.equal(ownPlan.maxModelCalls, 2);
  assert.deepEqual(ownPlan.turns.map((t) => t.id), ['own_turn_1', 'own_turn_2']);
  assert.deepEqual(OWN_PRICE_CEILING, { inputPerM: 5.5, outputPerM: 22 });
  assert.equal(PROBE_MAX_TOKENS, 1200);
  assert.equal(ownPlan.probeMaxTokens, PROBE_MAX_TOKENS);
  assert.ok(PROBE_MAX_TOKENS > OPENROUTER_REASONING_FLOOR_TOKENS, 'max_tokens must be above the reasoning floor');
  assert.equal(OPENROUTER_REASONING_FLOOR_TOKENS, 1024);
  // Turn 1's bound, computed here from the exact body the runner would build.
  const body = buildTurnRequest({ models: { primary: { id: PRIMARY_ID, effort: 'low', maxTokens: 1200 } } }, ownPlan.texts.systemPrompt, ownTurn(FIXED.turns[0], { at: Date.now(), i: 0 }));
  const bytes = Buffer.byteLength(JSON.stringify(body.messages), 'utf8');
  assert.equal(ownPlan.turns[0].messageBytes, bytes);
  assert.equal(T1_BOUND, Math.ceil((bytes + 500) * 5.5 + 1200 * 22));
  assert.equal(T1_BOUND, 103752, 'the figure the docs carry (95486 before the 2026-12-25 change to persona/AGENTS.md)');
  assert.equal(ownPlan.turns[0].worstMicros, T1_BOUND);
  assert.equal(ownPlan.turns[1].boundMicros, null, 'turn 2 has no static bound: it is gated at run time');
  assert.equal(ownPlan.turns[1].gated, true);
  assert.equal(ownPlan.totalWorstMicros, T1_BOUND);
  assert.ok(ownPlan.totalWorstMicros <= 120000, 'within the agreed $0.12');
  // The production fields stay as they are, for suggestConfig only, and no turn figure is derived from them.
  assert.equal(ownPlan.primaryMaxTokens, 3000);
  assert.equal(ownPlan.contextTokens, 24000);
  assert.equal(ownPlan.turnCallWorstMicros, undefined);
  // The field bound is the locked price plus 10%, so a new lock cannot leave it behind.
  const lock = JSON.parse(readFileSync(join(ROOT, 'versions.lock.json'), 'utf8')).models.lock.primary.price;
  for (const k of ['inputPerM', 'outputPerM', 'cacheReadPerM', 'cacheWritePerM']) assert.ok(Math.abs(OWN_FIELD_PRICE_BOUND[k] - lock[k] * 1.1) < 1e-9, k);
  assert.equal(OWN_PRICE_CEILING.inputPerM, Math.max(OWN_FIELD_PRICE_BOUND.inputPerM, OWN_FIELD_PRICE_BOUND.cacheWritePerM));
  assert.equal(ownPlan.tool, undefined, 'the own runner sends no tools');
  assert.equal(ownPlan.userPreview.length, 2);
  const [first, second] = ownPlan.userPreview.map((u) => u.split('\n'));
  assert.match(first[0], /^\[clo-turn class=at time=\S+ \S+ Asia\/Shanghai\]$/);
  assert.equal(JSON.parse(first[1]).text, FIXED.turns[0]);
  assert.deepEqual(JSON.parse(second[1]).recent.map((r) => r.who), ['U1', '可洛']);
  for (const id of FAKE_IDS) assert.ok(!ownPlan.userPreview.join('\n').includes(id), id);
});

test('the turn bound: the byte bound with no earlier figure, else the smaller of it and the one from turn 1', () => {
  const body = buildTurnRequest({ models: { primary: { id: PRIMARY_ID, effort: 'low', maxTokens: 1200 } } }, ownPlan.texts.systemPrompt, ownTurn(FIXED.turns[1], { at: Date.now(), i: 1, history: ownHistory(FIXED.turns[0], Date.now(), ANSWER) }));
  assert.equal(ownTurnBound(body), byteBound(body));
  assert.equal(ownTurnBound(body, COLD), gateFormula(body, 4500));
  assert.ok(ownTurnBound(body, COLD) < byteBound(body), 'from turn 1 it is tighter');
  // P1 is the larger of the prompt and what the cache holds.
  assert.equal(ownTurnBound(body, { prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 3000, cache_write_tokens: 1000 } }), gateFormula(body, 4000));
  // A turn 1 that reported more than its bytes cannot raise the bound above the byte bound.
  assert.equal(ownTurnBound(body, { prompt_tokens: 50000 }), byteBound(body));
});

test('own plan without --approve: the bounds, the gate and the guarantees are printed, with no request and no .env read', async () => {
  const m = await mock();
  const root = cliRoot('ownplan');
  const fsLog = join(root, 'fs.log');
  const r = await cli([], { root, base: m.base, imports: [tracker(root)], extra: { CLO_FS_LOG: fsLog } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /plan \(runtime own\)/);
  assert.match(r.stdout, /no Gateway, no QQ and no mock QQ/);
  for (const u of ownPlan.userPreview) assert.ok(r.stdout.includes(u), 'the exact user message');
  assert.ok(!r.stdout.includes('OpenClaw runtime context'), 'nothing a host would add');
  assert.ok(r.stdout.includes('Planned calls: 0 direct, then 2 turns'));
  assert.ok(r.stdout.includes('At most 2 model calls'));
  assert.ok(r.stdout.includes(`own_turn_1: own turn runner, bound $0.1038 (103752 micro-USD, rounded up) = (${ownPlan.turns[0].messageBytes} bytes of messages + 500) x $5.5/M + 1200 x $22/M`));
  // The printed bound is rounded up, so passing it back as --max-usd is enough; the exact threshold is printed too.
  assert.ok(r.stdout.includes('Worst case before the run: $0.1038 (103752 micro-USD, rounded up), turn 1 only. A --max-usd below 103752 micro-USD is refused.'));
  assert.ok(!r.stdout.includes('$0.1037'), 'no figure rounded down below the bound');
  assert.ok(r.stdout.includes('recorded as skipped_cap and nothing is sent'));
  assert.ok(r.stdout.includes(`its user message is ${ownPlan.turn2BaseUserBytes} bytes plus the answer's bytes`), 'the threshold moves with the answer');
  // Turn 1's bound is conditional: it rests on three things only checked after turn 1 is charged.
  assert.ok(r.stdout.includes('turn 1 stays within $0.1038 provided its completion tokens are at most max_tokens (1200), its prompt tokens are at most the message bytes plus 500, and the price charged is at or below the ceiling above'));
  assert.ok(r.stdout.includes('each is checked after turn 1, so a breach stops the run only after turn 1 was charged'));
  assert.doesNotMatch(r.stdout, /provably|strictly/, 'no unconditional claim for turn 1');
  assert.ok(r.stdout.includes('provided the usage OpenRouter reports is accurate'));
  // The total also rests on turn 2 itself: nothing checks its price or its prompt before it leaves, and it is the last turn.
  assert.ok(r.stdout.includes('and provided turn 2 costs no more than B2: its price charged at or below the ceiling above, its completion tokens at most max_tokens, and its prompt tokens within the estimate B2 used (the margin 1.05 and the slack 64 are allowances, not derived from data)'));
  assert.ok(r.stdout.includes('Turn 2 is the last turn, so the checks after it only report a breach; they prevent nothing.'));
  assert.ok(r.stdout.includes('Turn 2 is sent only if its bound B2 fits in what is left under --max-usd.'));
  assert.doesNotMatch(r.stdout, /Turn 2 can use at most what is left/, 'no claim that turn 2 is capped by what is left');
  assert.ok(r.stdout.includes('unconditional backstop'));
  assert.ok(r.stdout.includes('It can only refuse a request that has not started'), 'the backstop says what it cannot stop');
  assert.ok(r.stdout.includes('No max_price is sent'));
  assert.ok(r.stdout.includes("an inference from OpenRouter's routing docs"));
  assert.ok(r.stdout.includes('No data in this mode: content_policy_block, decision_prompt and the ledger.decisionHoldInputTokens suggestion'));
  assert.ok(r.stdout.includes('CLO_TEST_API_KEY'));
  assert.ok(!r.stdout.includes('你是一个聊天助手。'), 'no direct call text');
  assert.ok(!r.stdout.includes(plan.texts.decisionPrompt.trimEnd()), 'and no decision prompt');
  assert.equal(paid(m) + m.other.length, 0);
  assert.equal(existsSync(fsLog), false);
  // --runtime own, which older docs showed, is an unknown argument now: exit 2 with the usage, no plan, no request, no .env read.
  const old = await cli(['--runtime', 'own'], { root, base: m.base, imports: [tracker(root)], extra: { CLO_FS_LOG: fsLog } });
  assert.equal(old.status, 2);
  assert.match(old.stderr, /Unknown argument/);
  assert.match(old.stderr, /There is no --runtime option/);
  assert.match(old.stderr, /没有 --runtime 这个参数/);
  assert.doesNotMatch(old.stdout, /Q5 paid probe: plan/);
  const bogus = await cli(['--bogus'], { root, base: m.base });
  assert.equal(bogus.status, 2, 'control: the same exit as any other unknown option');
  assert.equal(bogus.stderr, old.stderr);
  assert.equal(paid(m) + m.other.length, 0);
  assert.equal(existsSync(fsLog), false);
});

test('own run: both turns go through the runner, one request each, with the probe max_tokens, the cache marker and no ID', async () => {
  const m = await ownMock();
  const parent = tempDir('ownparent');
  const r = await ownRun(m, { tempParent: parent });
  assert.equal(r.stopReason, null, r.said);
  assert.equal(m.requests.length, 2, 'no direct call: only the two turns');
  const reqs = ownRequests(m);
  assert.equal(reqs.length, 2, 'exactly one request per turn');
  for (const rec of reqs) {
    const b = rec.body;
    assert.deepEqual(Object.keys(b).sort(), ['max_tokens', 'messages', 'model', 'provider', 'reasoning', 'stream', 'usage']);
    assert.equal(b.model, PRIMARY_ID);
    assert.equal(b.stream, false);
    assert.equal(b.max_tokens, 1200, 'the probe cap, not the production one');
    assert.notEqual(b.max_tokens, ownPlan.primaryMaxTokens);
    assert.deepEqual(b.reasoning, { effort: 'low' });
    assert.deepEqual(b.provider, { require_parameters: true });
    assert.deepEqual(b.usage, { include: true });
    assert.equal(b.messages.length, 2);
    assert.deepEqual(b.messages[0].content, [{ type: 'text', text: ownPlan.texts.systemPrompt, cache_control: { type: 'ephemeral' } }]);
    assert.equal(typeof b.messages[1].content, 'string');
    assert.equal(rec.headers['http-referer'], undefined, 'no attribution header');
    assert.equal(rec.headers['x-title'], undefined);
    assert.equal(rec.headers.authorization, `Bearer ${FAKE_KEY}`);
    for (const id of FAKE_IDS) assert.ok(!b.messages[1].content.includes(id), id);
  }
  const [u1, u2] = reqs.map((rec) => JSON.parse(rec.body.messages[1].content.split('\n')[1]));
  assert.equal(u1.text, FIXED.turns[0]);
  assert.deepEqual(u1.recent, []);
  assert.equal(u2.text, FIXED.turns[1]);
  assert.deepEqual(u2.recent, [{ who: 'U1', text: FIXED.turns[0] }, { who: '可洛', text: ANSWER }], 'her answer to turn 1 is in turn 2 as her own line');
  const lines = ownLines(r);
  assert.deepEqual(lines.map((l) => [l.state, l.guardRequests, l.collects, l.cacheMarker, l.sameSystem]), [['completed', 1, 1, true, true], ['completed', 1, 1, true, true]]);
  assert.deepEqual(lines.map((l) => l.countedUsd), [COLD_COUNTED / 1e6, 0.006]);
  // Each line carries the bound the turn was let through on: turn 1's static one, turn 2's gate figure.
  assert.equal(lines[0].worstUsd, T1_BOUND / 1e6);
  assert.equal(lines[1].worstUsd, gateFormula(reqs[1].body, 4500) / 1e6);
  assert.ok(gateFormula(reqs[1].body, 4500) < byteBound(reqs[1].body));
  assert.equal(r.totals.countedAtWorstMicros, 0);
  assert.ok(r.totals.totalMicros <= OWN_CAP * 1e6);
  assert.equal(r.lines.find((l) => l.kind === 'own_stage').state, 'finished');
  assert.equal(r.lines.find((l) => l.kind === 'run_start').runtime, 'own');
  assert.match(r.said, /Content-policy block, decision prompt and the decision hold: no data/);
  assert.doesNotMatch(r.said, /tokens above baseline/);
  assert.ok(!r.raw.includes(ANSWER), 'the answer is not in the results');
  assert.ok(!r.raw.includes(FAKE_KEY));
  assert.deepEqual(readdirSync(parent), [], 'no temp root: nothing on disk in this mode');
  assert.equal(existsSync(join(tmpdir(), 'clo-q5-own-unused')), false);
});

test('the turn 2 gate: a cheap short turn 1 lets it through; a dear or a long-answer turn 1 skips it with nothing sent', async () => {
  // Turn 1 counted at its catalog tokens, and close to a full 1200-token answer.
  const dear = await ownMock((rec, n) => (n === 1 ? { text: ANSWER, usage: { prompt_tokens: 6500, completion_tokens: 1200, prompt_tokens_details: { cache_write_tokens: 6400 }, cost: 0.056 } } : undefined));
  const d = await ownRun(dear);
  assert.equal(d.stopReason, null, 'a skip is a planned branch, not a failure');
  assert.equal(ownRequests(dear).length, 1, 'turn 2 never left');
  const [d1, d2] = ownLines(d);
  assert.equal(d1.countedUsd, (100 * 4 + 6400 * 5 + 1200 * 20) / 1e6);
  assert.equal(d2.state, 'skipped_cap');
  assert.equal(d2.guardRequests, 0);
  assert.equal(d2.countedUsd, 0);
  assert.ok(d1.countedUsd * 1e6 + d2.worstUsd * 1e6 > OWN_CAP * 1e6, 'it would have passed the cap');
  assert.match(d.said, /own_turn_2: skipped_cap\. Its bound \$\d\.\d{4} plus the \$0\.0564 counted so far would pass the cap \$0\.1200, so nothing was sent\./);
  assert.match(d.said, /warm turn was skipped, so the cache read was not measured/);
  const measure = d.lines.find((l) => l.name === 'warm_cache_read');
  assert.equal(measure.state, 'skipped_cap');
  assert.equal(measure.tokens, null);
  assert.equal(d.totals.totalMicros, (100 * 4 + 6400 * 5 + 1200 * 20));
  // The summary says what the skip left unmeasured, though the run completed.
  const dSummary = d.lines.find((x) => x.kind === 'summary');
  assert.equal(dSummary.completed, true);
  assert.deepEqual(dSummary.skipped, ['own_turn_2']);
  assert.match(d.said, /Run finished\.\nNot measured in this run: own_turn_2 was skipped \(skipped_cap\), so the warm turn and its cache read did not happen\./);

  // The same cheap turn 1 with a long answer: turn 2's user message carries it, so its bound grows past the room left.
  const LONG = '春'.repeat(3000);
  const long = await ownMock((rec, n) => (n === 1 ? { text: LONG, usage: COLD } : undefined));
  const l = await ownRun(long);
  assert.equal(l.stopReason, null);
  assert.equal(ownRequests(long).length, 1, 'turn 2 never left');
  const [l1, l2] = ownLines(l);
  assert.equal(l1.countedUsd, COLD_COUNTED / 1e6);
  assert.equal(l2.state, 'skipped_cap');
  assert.ok(COLD_COUNTED + l2.worstUsd * 1e6 > OWN_CAP * 1e6);

  // Positive control: the same turn 1 with the short answer sends turn 2.
  const short = await ownMock((rec, n) => (n === 1 ? { text: ANSWER, usage: COLD } : undefined));
  const s = await ownRun(short);
  assert.equal(s.stopReason, null);
  assert.equal(ownRequests(short).length, 2);
  assert.equal(ownLines(s)[1].state, 'completed');
  assert.ok(ownLines(s)[1].worstUsd < l2.worstUsd, 'the bound moved with the answer length');
  assert.deepEqual(s.lines.find((x) => x.kind === 'summary').skipped, [], 'positive control: nothing skipped, nothing listed');
  assert.doesNotMatch(s.said, /Not measured in this run/);
});

test('a turn with no usage counts at its own bound, not a production worst, and stops the run with no cap flag', async () => {
  for (const usage of [null, { prompt_tokens: 4000, completion_tokens: 20, cost: 0 }]) {
    const m = await ownMock(() => ({ text: ANSWER, usage }));
    const r = await ownRun(m);
    assert.equal(r.stopReason, 'usage_missing', JSON.stringify(usage));
    assert.equal(ownRequests(m).length, 1, 'the second turn did not run');
    const line = ownLines(r)[0];
    assert.equal(line.usageMissing, true);
    assert.equal(line.countedUsd, T1_BOUND / 1e6);
    assert.equal(r.totals.countedAtWorstMicros, T1_BOUND);
    assert.equal(r.totals.missingCount, 1);
    assert.ok(r.totals.totalMicros <= r.totals.capMicros);
    assert.deepEqual(r.keyCheck.flags, [], 'no tracker_above_cap');
    assert.doesNotMatch(r.said, /running total went past the cap/);
  }
  // Positive control: a turn with usage counts what it reported, at the catalog tokens.
  const fine = await ownMock();
  const ok = await ownRun(fine);
  assert.equal(ownLines(ok)[0].usageMissing, false);
  assert.equal(ownLines(ok)[0].countedUsd, COLD_COUNTED / 1e6);
  assert.equal(ok.totals.countedAtWorstMicros, 0);
});

test('after turn 1: a cost above the tokens at the locked price plus 10%, too many output or prompt tokens, each stop', async () => {
  const fieldBound = tokenCostMicros(COLD, OWN_FIELD_PRICE_BOUND);
  assert.equal(fieldBound, Math.ceil(100 * 4.4 + 4400 * 5.5 + 150 * 22));
  const cases = [
    // About what a 2x priority endpoint would charge.
    ['price_above_bound', { ...COLD, cost: 0.05 }],
    ['price_above_bound', { ...COLD, cost: (fieldBound + 1100) / 1e6 }],
    ['completion_above_bound', { ...COLD, completion_tokens: 1201 }],
    ['prompt_above_bound', { ...COLD, prompt_tokens: ownPlan.turns[0].messageBytes + 501 }],
    ['usage_tokens_missing', { ...COLD, prompt_tokens: undefined }],
  ];
  for (const [stop, usage] of cases) {
    const m = await ownMock((rec, n) => (n === 1 ? { text: ANSWER, usage } : undefined));
    const r = await ownRun(m);
    assert.equal(r.stopReason, stop, JSON.stringify(usage));
    assert.equal(ownRequests(m).length, 1, `${stop}: no turn 2`);
    assert.match(r.said, new RegExp(`Stopped after own_turn_1: ${stop}`));
  }
  // Positive controls: within the tolerance, and exactly at the token bounds, passes.
  const atBounds = [
    { ...COLD, cost: (fieldBound + 900) / 1e6 },
    { ...COLD, completion_tokens: 1200 },
    { ...COLD, prompt_tokens: ownPlan.turns[0].messageBytes + 500, cost: 0.06 },
  ];
  for (const usage of atBounds) {
    const m = await ownMock((rec, n) => (n === 1 ? { text: ANSWER, usage } : undefined));
    const r = await ownRun(m);
    assert.equal(r.stopReason, null, JSON.stringify(usage));
    assert.equal(ownLines(r)[0].state, 'completed');
  }
});

test('the total rests on turn 2 too: accurate usage at twice the price, or a prompt past the B2 estimate, passes the cap after the fact', async () => {
  // Turn 2 at about a 2x endpoint, no cache, a full answer, reported accurately. Nothing checks its price before it leaves.
  const dear = await ownMock((rec, n) => (n === 2 ? { text: ANSWER, usage: { prompt_tokens: 6000, completion_tokens: 1200, cost: (6000 * 8 + 1200 * 40) / 1e6 } } : undefined));
  const d = await ownRun(dear);
  assert.equal(ownRequests(dear).length, 2, 'the gate let turn 2 through');
  const [d1, d2] = ownLines(d);
  assert.equal(d1.countedUsd, COLD_COUNTED / 1e6);
  assert.ok(COLD_COUNTED + d2.worstUsd * 1e6 <= OWN_CAP * 1e6, 'B2 fitted under the cap');
  assert.equal(d2.countedUsd, (6000 * 8 + 1200 * 40) / 1e6, 'the accurate figure is what is counted');
  assert.ok(d2.countedUsd > d2.worstUsd, 'turn 2 cost more than its bound');
  assert.ok(d.totals.totalMicros > OWN_CAP * 1e6, 'the total passed --max-usd');
  assert.equal(d.stopReason, 'price_above_bound', 'reported only after turn 2 was charged');
  assert.ok(d.keyCheck.flags.includes('tracker_above_cap'));
  assert.match(d.said, /running total went past the cap/);

  // Turn 2 at the locked price, but its prompt at the most the post-turn check allows, which is far past B2's estimate.
  const T1 = { prompt_tokens: 4500, completion_tokens: 900, prompt_tokens_details: { cache_write_tokens: 4400 }, cost: (100 * 4 + 4400 * 5 + 900 * 20) / 1e6 };
  const wide = await ownMock((rec, n) => {
    if (n === 1) return { text: ANSWER, usage: T1 };
    const prompt = Buffer.byteLength(JSON.stringify(rec.body.messages), 'utf8') + 500;
    return { text: ANSWER, usage: { prompt_tokens: prompt, completion_tokens: 1200, cost: (prompt * 4 + 1200 * 20) / 1e6 } };
  });
  const w = await ownRun(wide);
  assert.equal(ownRequests(wide).length, 2, 'the gate let turn 2 through');
  const [, w2] = ownLines(w);
  assert.ok(w2.promptTokens > Math.ceil(1.05 * 4500) + 64, 'past the estimate B2 used');
  assert.ok(w2.countedUsd > w2.worstUsd, 'turn 2 cost more than its bound');
  assert.ok(w.totals.totalMicros > OWN_CAP * 1e6, 'the total passed --max-usd at the locked price');
  assert.ok(w.keyCheck.flags.includes('tracker_above_cap'));

  // Positive control: turn 2 at the locked price and within the estimate stays under its bound and the cap.
  const fine = await ownMock();
  const f = await ownRun(fine);
  assert.equal(f.stopReason, null);
  assert.equal(ownRequests(fine).length, 2);
  assert.ok(ownLines(f)[1].countedUsd <= ownLines(f)[1].worstUsd);
  assert.ok(f.totals.totalMicros <= OWN_CAP * 1e6);
  assert.deepEqual(f.keyCheck.flags, []);
});

// The body the runner builds for turn 1, and the context the check gets for it.
const presendCtx = (over = {}) => ({ plan: ownPlan, messageBytes: ownPlan.turns[0].messageBytes, firstSystem: null, ...over });
const baselineBody = () => buildTurnRequest({ models: { primary: { id: PRIMARY_ID, effort: 'low', maxTokens: 1200 } } }, ownPlan.texts.systemPrompt, ownTurn(FIXED.turns[0], { at: Date.now(), i: 0 }));
const PRESEND = [
  ['a tools field', (b) => { b.tools = []; }, 'presend_tools'],
  ['a tool_choice field', (b) => { b.tool_choice = 'none'; }, 'presend_tools'],
  ['an extra field', (b) => { b.response_format = { type: 'json_object' }; }, 'presend_fields'],
  ['a missing field', (b) => { delete b.usage; }, 'presend_fields'],
  ['a :suffix model', (b) => { b.model = `${PRIMARY_ID}:nitro`; }, 'presend_model'],
  ['another model', (b) => { b.model = 'anthropic/claude-haiku-5.5'; }, 'presend_model'],
  ['the production max_tokens', (b) => { b.max_tokens = 3000; }, 'presend_max_tokens'],
  ['streaming', (b) => { b.stream = true; }, 'presend_stream'],
  ['another effort', (b) => { b.reasoning = { effort: 'high' }; }, 'presend_reasoning'],
  ['a reasoning budget', (b) => { b.reasoning = { effort: 'low', max_tokens: 5000 }; }, 'presend_reasoning'],
  ['no usage report', (b) => { b.usage = { include: false }; }, 'presend_usage'],
  ['a provider order', (b) => { b.provider = { require_parameters: true, order: ['anthropic'] }; }, 'presend_provider'],
  ['a provider sort', (b) => { b.provider = { require_parameters: true, sort: 'price' }; }, 'presend_provider'],
  ['a service tier', (b) => { b.provider = { require_parameters: true, service_tier: 'priority' }; }, 'presend_provider'],
  ['a max_price', (b) => { b.provider = { require_parameters: true, max_price: { prompt: 4.4 } }; }, 'presend_provider'],
  ['no require_parameters', (b) => { b.provider = {}; }, 'presend_provider'],
  ['three messages', (b) => { b.messages.push({ role: 'user', content: 'x' }); }, 'presend_messages'],
  ['a second cache marker', (b) => { b.messages[0].content.push({ type: 'text', text: '', cache_control: { type: 'ephemeral' } }); }, 'presend_cache_control'],
  ['a 1h ttl', (b) => { b.messages[0].content[0].cache_control = { type: 'ephemeral', ttl: '1h' }; }, 'presend_cache_control'],
  ['no cache marker', (b) => { delete b.messages[0].content[0].cache_control; }, 'presend_cache_control'],
  ['another system text of the same length', (b) => { const t = b.messages[0].content[0].text; b.messages[0].content[0].text = `${t.slice(0, -1)}x`; }, 'presend_system_changed'],
  ['more bytes than the bound', (b) => { b.messages[1].content += 'x'; }, 'presend_bytes'],
];

test('pre-send checks: each difference from the planned body has its own reason, next to the accepted body', () => {
  assert.equal(ownPresendRefusal(baselineBody(), presendCtx()), null, 'positive control: the runner body passes');
  for (const [name, mutate, reason] of PRESEND) {
    const b = baselineBody();
    mutate(b);
    assert.equal(ownPresendRefusal(b, presendCtx()), reason, name);
  }
  // Turn 2 must carry turn 1's system text byte for byte.
  assert.equal(ownPresendRefusal(baselineBody(), presendCtx({ firstSystem: ownPlan.texts.systemPrompt })), null);
  assert.equal(ownPresendRefusal(baselineBody(), presendCtx({ firstSystem: `${ownPlan.texts.systemPrompt} ` })), 'presend_system_changed');
  assert.equal(ownPresendRefusal(null, presendCtx()), 'presend_unreadable');
});

test('a refused body never reaches http(): the run stops with that reason and counts nothing', async () => {
  // A stand-in runner that sends what the real one would, changed by one check's worth.
  const standIn = (mutate) => (args) => runOwnStage({
    ...args,
    factories: {
      createTurnRunner: ({ client, getEffective, readSystemPrompt }) => async (turn, { signal } = {}) => {
        const body = buildTurnRequest(getEffective(), readSystemPrompt(), turn);
        mutate(body);
        const r = await client.post(body, { signal });
        return { started: true, hostError: r.kind !== 'ok', aborted: false, usage: r.usage };
      },
    },
  });
  for (const [name, mutate, reason] of PRESEND) {
    const m = await ownMock();
    const r = await ownRun(m, { ownStage: standIn(mutate) });
    assert.equal(ownRequests(m).length, 0, `${name}: nothing reached the model host`);
    assert.equal(r.stopReason, reason, name);
    const line = ownLines(r)[0];
    assert.equal(line.reason, reason, name);
    assert.equal(line.guardRequests, 0, name);
    assert.equal(line.countedUsd, 0, name);
    assert.equal(r.totals.totalMicros, 0, name);
  }
  // Positive control: the same stand-in with nothing changed does reach the host.
  const m = await ownMock();
  const r = await ownRun(m, { ownStage: standIn(() => {}) });
  assert.equal(ownRequests(m).length >= 1, true);
  assert.ok(!String(r.stopReason).startsWith('presend_'), String(r.stopReason));
  assert.equal(ownLines(r)[0].guardRequests, 1);
});

test('own catalog check: the own ceiling on every input and output rate and tier, and the 1h write only while ttl is refused', () => {
  const cfg = probeConfig({ repoRoot: ROOT, qqBase: 'http://127.0.0.1:9', port: 1 });
  const check = (p, pricing) => checkCatalog(p, lockedCatalog(pricing), cfg).problems;
  assert.deepEqual(check(ownPlan, LOCKED), [], 'positive control: the locked row, with its $8 1h write, passes');
  for (const [name, pricing] of [
    ['prompt', { ...LOCKED, prompt: '0.0000056' }],
    ['cache read', { ...LOCKED, input_cache_read: '0.0000056' }],
    ['cache write (the mock default)', { ...LOCKED, input_cache_write: '0.00000625' }],
    ['completion', { ...LOCKED, completion: '0.000023' }],
    ['an override prompt', { ...LOCKED, overrides: [{ min_prompt_tokens: 1, prompt: '0.000006' }] }],
    ['an override cache write', { ...LOCKED, overrides: [{ min_prompt_tokens: 1, input_cache_write: '0.000006' }] }],
    ['an override completion', { ...LOCKED, overrides: [{ min_prompt_tokens: 1, completion: '0.000023' }] }],
    ['a 1h write above even the general ceiling', { ...LOCKED, input_cache_write_1h: '0.000009' }],
  ]) assert.deepEqual(check(ownPlan, pricing), ['primary_price_above_ceiling'], name);
  // Exactly at the ceiling is not above it.
  assert.deepEqual(check(ownPlan, { ...LOCKED, prompt: '0.0000055', input_cache_write: '0.0000055', completion: '0.000022' }), []);
  // With the ttl check off, the 1h write is no longer exempt, and the same locked row is refused.
  const noTtlCheck = { ...ownPlan, refuseCacheTtl: false };
  assert.deepEqual(check(noTtlCheck, LOCKED), ['primary_price_above_ceiling']);
  const ttl = baselineBody();
  ttl.messages[0].content[0].cache_control = { type: 'ephemeral', ttl: '1h' };
  const ttlBytes = Buffer.byteLength(JSON.stringify(ttl.messages), 'utf8');
  assert.equal(ownPresendRefusal(ttl, presendCtx({ plan: noTtlCheck, messageBytes: ttlBytes })), null, 'that is the case where a ttl could leave');
  assert.equal(ownPresendRefusal(ttl, presendCtx({ messageBytes: ttlBytes })), 'presend_cache_control');
  assert.equal(ownPresendRefusal(ttl, presendCtx()), 'presend_cache_control');
  // The mock's default row has a $6.25 write: above the probe's ceiling, and passing with the locked row.
  assert.deepEqual(checkCatalog(ownPlan, lockedCatalog(), cfg).problems, []);
  assert.deepEqual(checkCatalog(ownPlan, defaultCatalog(), cfg).problems, ['primary_price_above_ceiling']);
});

test('an own run against a catalog above the own ceiling is refused before any paid call', async () => {
  const m = await ownMock();
  m.setCatalog(defaultCatalog());
  const r = await ownRun(m);
  assert.equal(r.stopReason, 'catalog_primary_price_above_ceiling');
  assert.equal(paid(m), 0);
  const ok = await ownMock();
  assert.equal((await ownRun(ok)).stopReason, null, 'positive control: the locked row runs');
});

test('the test Key: its daily limit must not be above --max-usd either', async () => {
  const m = await ownMock();
  m.setKey({ limit: 0.5, limit_remaining: 0.5 });
  const r = await ownRun(m);
  assert.equal(r.stopReason, 'key_limit_above_cap');
  assert.equal(paid(m), 0);
  const ok = await ownMock();
  ok.setKey({ limit: 0.12, limit_remaining: 0.12 });
  assert.equal((await ownRun(ok)).stopReason, null, 'positive control: a limit at the cap runs');
});

test('a Key with less left than --max-usd is noted on the own runtime, though turn 1 alone fits', async () => {
  const low = await ownMock();
  // Above turn 1's bound, below the cap the two turns may use.
  low.setKey({ limit: 0.12, limit_remaining: 0.11 });
  const r = await ownRun(low);
  assert.match(r.said, /Note: the key has \$0\.11 left today, below --max-usd, which the two turns together may spend\./);
  assert.doesNotMatch(r.said, /below the worst case/);
  // Positive control: a Key with the whole cap left draws no note.
  const full = await ownMock();
  full.setKey({ limit: 0.12, limit_remaining: 0.12 });
  assert.doesNotMatch((await ownRun(full)).said, /Note: the key has/);
});

test('a run-time turn-1 bound above the printed one sends nothing and stops with bound_above_plan', async () => {
  const [t1, t2] = ownPlan.turns;
  const tight = { ...ownPlan, turns: [{ ...t1, boundMicros: t1.boundMicros - 1 }, t2] };
  const m = await ownMock();
  const r = await ownRun(m, { plan: tight });
  assert.equal(r.stopReason, 'bound_above_plan');
  assert.equal(paid(m), 0, 'nothing was sent');
  assert.match(r.said, new RegExp(`own_turn_1: its bound ${t1.boundMicros} micro-USD is above the planned ${t1.boundMicros - 1} micro-USD, so nothing was sent\.`));
  assert.equal(r.totals.totalMicros, 0);
  // Positive control: the plan as built, whose bound equals the run-time one, sends both turns.
  const ok = await ownMock();
  const fine = await ownRun(ok, { plan: { ...ownPlan, turns: [{ ...t1 }, t2] } });
  assert.equal(fine.stopReason, null, fine.said);
  assert.equal(ownRequests(ok).length, 2);
});

test('the CLI refusal is consistent with the printed own worst case: the printed figure is enough, one below it is not', async () => {
  const m = await mock();
  const root = cliRoot('ownedge', `CLO_CHAT_API_KEY=${FAKE_KEY}\n`);
  const fsLog = join(root, 'fs.log');
  const below = await cli(['--approve', '--max-usd', '0.1037'], { root, base: m.base, imports: [tracker(root)], extra: { CLO_FS_LOG: fsLog } });
  assert.equal(below.status, 2);
  assert.match(below.stderr, /Refused: the worst case \$0\.1038 is above --max-usd \$0\.1037\. Nothing was sent\./);
  assert.equal(existsSync(fsLog), false, '.env not read');
  // Positive control: the printed figure passes the cap check; with no CLO_TEST_API_KEY in this .env it then stops there.
  const at = await cli(['--approve', '--max-usd', '0.1038'], { root, base: m.base });
  assert.equal(at.status, 2);
  assert.doesNotMatch(at.stderr, /above --max-usd/);
  assert.match(at.stderr, /CLO_TEST_API_KEY is empty in \.env/);
  assert.equal(paid(m) + m.other.length, 0);
});

test('the CLI reads CLO_TEST_API_KEY and nothing else, and refuses without it', async () => {
  const TEST_KEY = 'sk-or-v1-CANARYTESTKEY-Q5-OWN-NEVER-PRINT';
  // Only the chat Key: own refuses with no request and says what to create.
  const m = await mock();
  const chatOnly = cliRoot('ownnokey', `CLO_CHAT_API_KEY=${FAKE_KEY}\nCLO_QQ_APP_SECRET=REAL-LOOKING-QQ-SECRET\n`);
  const refused = await cli(['--approve', '--max-usd', '0.12'], { root: chatOnly, base: m.base });
  assert.equal(refused.status, 2);
  assert.match(refused.stderr, /CLO_TEST_API_KEY is empty in \.env/);
  assert.match(refused.stderr, /separate OpenRouter Key for this probe, with a daily limit at or below --max-usd \(\$0\.12\)/);
  assert.ok(!`${refused.stdout}${refused.stderr}`.includes(FAKE_KEY));
  assert.equal(paid(m) + m.other.length, 0, 'no request');

  // Both keys: own uses the test Key. Turn 1 reports no usage, so the run stops before the lag wait.
  const both = await ownMock(() => ({ text: ANSWER, usage: null }));
  const root = cliRoot('ownkey', `CLO_CHAT_API_KEY=${FAKE_KEY}\nCLO_TEST_API_KEY=${TEST_KEY}\n`);
  const r = await cli(['--approve', '--max-usd', '0.12', '--lag-minutes', '1'], { root, base: both.base });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /Run stopped: usage_missing/);
  const reqs = ownRequests(both);
  assert.equal(reqs.length, 1, 'positive control: the run got as far as a turn');
  assert.equal(reqs[0].headers.authorization, `Bearer ${TEST_KEY}`);
  assert.ok(!both.requests.some((q) => q.headers.authorization?.includes(FAKE_KEY)), 'the chat Key is not used');
  for (const text of [r.stdout, r.stderr, readFileSync(join(root, 'captures', 'q5-results.jsonl'), 'utf8')]) {
    assert.ok(!text.includes(TEST_KEY));
    assert.ok(!text.includes(FAKE_KEY));
  }

  assert.equal(PROBE_KEY_NAME, 'CLO_TEST_API_KEY');
});

test('the wrapper takes no -Runtime any more: without it the plan prints, with it PowerShell refuses', { skip: WINDOWS_ONLY }, () => {
  const root = cliRoot('psown');
  const plain = ps([], root);
  assert.equal(plain.status, 0, plain.stderr);
  assert.match(plain.stdout, /plan \(runtime own\)/, 'positive control: the wrapper runs the probe');
  for (const name of ['own', 'openclaw']) {
    const bad = ps(['-Runtime', name], root);
    assert.notEqual(bad.status, 0, name);
    assert.doesNotMatch(bad.stdout, /Q5 paid probe: plan/, name);
  }
});

test('a warm turn reads the cache marker: the cache read is recorded, and its absence is said', async () => {
  const warm = await ownMock((rec, n) => ({
    text: ANSWER,
    usage: { prompt_tokens: 4400, completion_tokens: 20, cost: n === 1 ? 0.024 : 0.0015, prompt_tokens_details: n === 1 ? { cache_write_tokens: 4350 } : { cached_tokens: 4350, cache_write_tokens: 0 } },
  }));
  const r = await ownRun(warm);
  assert.equal(r.stopReason, null, r.said);
  const [t1, t2] = ownLines(r);
  assert.equal(t1.cacheWriteTokens, 4350);
  assert.equal(t1.cacheHit, null, 'the first turn is cold by definition');
  assert.equal(t2.cachedTokens, 4350);
  assert.equal(t2.cacheReadTokens, 4350, 'the runner read it from the same response');
  assert.equal(t2.cacheHit, true);
  const measure = r.lines.find((l) => l.name === 'warm_cache_read');
  assert.equal(measure.tokens, 4350);
  assert.equal(measure.cacheHit, true);
  assert.match(r.said, /Warm turn read 4350 tokens from the cache/);
  // The marker was on both requests, so a miss is the route's doing, not ours.
  const [b1, b2] = ownRequests(warm).map((q) => q.body.messages[0].content);
  assert.deepEqual(b1, b2, 'the cached prefix is byte for byte the same');

  const cold = await ownMock(() => ({ text: ANSWER, usage: COLD }));
  const c = await ownRun(cold);
  assert.equal(c.stopReason, null);
  assert.equal(c.lines.find((l) => l.name === 'warm_cache_read').cacheHit, false);
  assert.match(c.said, /warm turn read nothing from the cache/);
  assert.doesNotMatch(c.said, /Warm turn read \d+/);
});

test('no retry on the own runtime: a 500, a 429 or a refused connection is one request, counted at its bound', async () => {
  for (const [status, stop] of [[500, 'own_turn_failed'], [429, 'rate_limit']]) {
    const m = await ownMock(() => ({ error: { status, body: { error: { code: status, message: `no ${CANARY}` } } } }));
    const r = await ownRun(m);
    assert.equal(r.stopReason, stop, String(status));
    assert.equal(ownRequests(m).length, 1, `${status}: one request, no retry`);
    const line = ownLines(r)[0];
    assert.equal(line.httpStatus, status);
    assert.equal(line.state, 'failed');
    assert.equal(line.collects, 0, 'nothing reached the exit');
    assert.equal(line.usageMissing, true);
    assert.equal(line.countedUsd, T1_BOUND / 1e6);
    assert.ok(!r.raw.includes(CANARY));
  }
  // A connection refused before anything left is the one case the runner would retry. The probe refuses even that.
  const m = await ownMock();
  let attempts = 0;
  const fetchImpl = (url, init) => {
    if (url.endsWith('/chat/completions') && Array.isArray(JSON.parse(init.body).messages[0].content)) {
      attempts += 1;
      const err = new TypeError('fetch failed');
      err.cause = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED', syscall: 'connect' });
      return Promise.reject(err);
    }
    return fetch(url, init);
  };
  const r = await ownRun(m, { fetchImpl });
  assert.equal(attempts, 1, 'the connect retry was refused');
  assert.equal(r.stopReason, 'own_turn_not_started');
  assert.equal(ownLines(r)[0].countedUsd, T1_BOUND / 1e6, 'an attempt is counted at its bound all the same');
});

test('a second request in one turn is refused before it leaves, and stops the run', async () => {
  const twice = (n) => (args) => runOwnStage({
    ...args,
    factories: {
      createTurnRunner: ({ client, getEffective, readSystemPrompt }) => async (turn, { signal } = {}) => {
        let r;
        for (let i = 0; i < n; i += 1) r = await client.post(buildTurnRequest(getEffective(), readSystemPrompt(), turn), { signal });
        return { started: true, hostError: r.kind !== 'ok', aborted: false, usage: r.usage };
      },
    },
  });
  const m = await ownMock();
  const r = await ownRun(m, { ownStage: twice(2) });
  assert.equal(r.stopReason, 'turn_call_limit');
  assert.equal(ownRequests(m).length, 1, 'the second request never arrived');
  const line = ownLines(r)[0];
  assert.equal(line.guardRequests, 1);
  assert.equal(line.refusedRequests, 1);
  // Positive control: the same stand-in runner with one request passes the limit.
  const ok = await ownMock();
  const single = await ownRun(ok, { ownStage: twice(1) });
  assert.equal(ownLines(single)[0].refusedRequests, 0);
  assert.equal(ownRequests(ok).length, 1);
  assert.notEqual(single.stopReason, 'turn_call_limit');
});

test('no QQ route on the own runtime: a QQ address is refused before it leaves, and the config is fake and loopback', async () => {
  const seen = [];
  const fetchImpl = (url, init) => {
    seen.push(url);
    return fetch(url, init);
  };
  const qqClient = (args) => runOwnStage({
    ...args,
    factories: {
      createOpenRouterClient: ({ fetch: f }) => ({
        post: async () => {
          await f('https://api.sgroup.qq.com/v2/groups/x/messages', { method: 'POST', body: '{}' }).catch(() => {});
          return { kind: 'not_sent', reason: 'connect', status: null, message: null, finishReason: null, usage: null, info: null };
        },
      }),
    },
  });
  const m = await ownMock();
  const r = await ownRun(m, { fetchImpl, ownStage: qqClient });
  assert.equal(r.stopReason, 'qq_route_attempt');
  const stage = r.lines.find((l) => l.kind === 'own_stage');
  assert.equal(stage.qqRouteAttempt, true);
  assert.deepEqual(stage.refusedHosts, ['api.sgroup.qq.com']);
  assert.ok(seen.length > 0, 'positive control: the probe did fetch');
  assert.ok(!seen.some((u) => u.includes('qq.com')), 'nothing went to QQ');

  const eff = ownEffective({ repoRoot: ROOT, catalog: lockedCatalog(), baseUrl: 'https://openrouter.ai/api/v1', testMode: false });
  assert.equal(eff.runtime, 'own');
  assert.equal(eff.openrouter.baseUrl, 'https://openrouter.ai/api/v1');
  assert.equal(eff.models.primary.id, PRIMARY_ID);
  assert.equal(eff.models.primary.maxTokens, PROBE_MAX_TOKENS, 'the probe cap is what the runner sends');
  assertOwnNoQqRoute(eff);
  for (const edit of [(e) => { e.qq.apiBaseUrl = 'https://api.sgroup.qq.com'; }, (e) => { e.qq.tokenBaseUrl = ''; }, (e) => { e.qq.appId = 'REALAPPID'; }, (e) => { e.runtime = 'other'; }]) {
    const e = structuredClone(eff);
    edit(e);
    assert.throws(() => assertOwnNoQqRoute(e), /loopback|identity|own runtime/);
  }
  assert.throws(() => ownEffective({ repoRoot: ROOT, catalog: lockedCatalog(), baseUrl: 'http://127.0.0.1:6/api/v1', testMode: false }), /another model host/, 'outside test mode only the real host');
  assert.doesNotMatch(readFileSync(PROBE, 'utf8').split('// --- the own runtime stage')[1].split('// --- Key lag ---')[0], /mock-qq|qqbot|@tencent-connect|connectAccount|runConnection/, 'the own stage has no QQ client of any kind');
});

test('an interrupt during an own turn aborts the request: nothing reaches the exit, it counts at its bound, and no turn follows', async () => {
  const ac = new AbortController();
  const m = await ownMock(() => {
    setTimeout(() => ac.abort(), 20);
    return { text: ANSWER, delayMs: 2000, usage: { cost: 0.002 } };
  });
  const started = Date.now();
  const r = await ownRun(m, { signal: ac.signal });
  assert.ok(Date.now() - started < 1900, 'the runner gave up at the abort, not at the answer');
  assert.equal(r.stopReason, 'interrupted');
  assert.equal(ownRequests(m).length, 1);
  const line = ownLines(r)[0];
  assert.equal(line.state, 'aborted');
  assert.equal(line.collects, 0);
  assert.equal(line.contentChars, 0);
  assert.equal(line.countedUsd, T1_BOUND / 1e6, 'an aborted request may still be billed');
  assert.equal(r.lag, null);
});

test('a system prompt without the policy markers sends nothing on the own runtime', async () => {
  const broken = { ...ownPlan, texts: { ...ownPlan.texts, systemPrompt: ownPlan.texts.systemPrompt.replace(/<!-- clo-policy:1 -->/g, '') } };
  assert.notEqual(broken.texts.systemPrompt, ownPlan.texts.systemPrompt, 'the marker was there to remove');
  const m = await ownMock();
  const r = await ownRun(m, { plan: broken });
  assert.equal(r.stopReason, 'own_turn_not_started');
  assert.equal(ownRequests(m).length, 0);
  const line = ownLines(r)[0];
  assert.equal(line.reason, 'policy_sentinel');
  assert.equal(line.countedUsd, 0, 'nothing left, so nothing is counted');
});

test('own suggestions: the required hold is the own ledger figure, and a cut at the probe cap suggests nothing', () => {
  const prices = { inputPerM: 5, outputPerM: 20, cacheReadPerM: 0.5, cacheWritePerM: 6.25 };
  const pick = (list, name) => list.find((s) => s.name === name);
  const own = pick(suggestConfig({ plan: ownPlan, turns: [], lag: null, prices }), 'ledger.replyRequiredHoldUsd').suggested;
  const expected = replyHoldMicros('reply_required', { price: prices, contextTokens: ownPlan.contextTokens, maxTokens: ownPlan.primaryMaxTokens });
  assert.equal(own, expected / 1e6);
  assert.equal(own, (24000 * 6.25 + 3000 * 20) / 1e6);
  const cutTurn = { outputTokens: 1200, finishReason: 'length', hostNotices: 0 };
  const cut = pick(suggestConfig({ plan: ownPlan, turns: [cutTurn], lag: null, prices: null }), 'claudeModel.maxTokens');
  assert.equal(cut.basis, 'probe_cap_not_production');
  assert.equal(cut.suggested, 3000, 'no 6000 from a probe-only cap');
  assert.equal(cut.current, 3000);
  // Positive control: the same cut with no probe-only cap, that is at the production cap, asks for more.
  const gw = pick(suggestConfig({ plan: { ...ownPlan, probeMaxTokens: undefined }, turns: [cutTurn], lag: null, prices: null }), 'claudeModel.maxTokens');
  assert.equal(gw.basis, 'truncated_in_probe');
  assert.equal(gw.suggested, 6000);
  const whole = suggestConfig({ plan: ownPlan, turns: [{ outputTokens: 100, finishReason: 'stop', hostNotices: 0 }], lag: null, prices: null });
  assert.equal(pick(whole, 'claudeModel.maxTokens').basis, 'keep_small_sample');
  // The decision figures have no source in this mode.
  assert.equal(pick(whole, 'ledger.decisionHoldInputTokens').basis, 'no_data');
});

// --- provider errors and text on a turn ---

for (const [status, cls] of [[401, 'auth'], [402, 'payment'], [403, 'forbidden_other'], [429, 'rate_limit']]) {
  test(`HTTP ${status} on a turn stops the run after one request, and is recorded`, async () => {
    const m = await ownMock(() => ({ error: { status, body: { error: { code: status, message: `no ${CANARY}`, metadata: { provider_name: 'Anthropic' } } } } }));
    const r = await ownRun(m);
    assert.equal(r.stopReason, cls);
    assert.equal(ownRequests(m).length, 1, 'one request, no retry and no second turn');
    const line = ownLines(r)[0];
    assert.equal(line.httpStatus, status);
    assert.equal(line.class, cls);
    assert.equal(line.providerName, 'anthropic', 'positive control: a known name did arrive');
    assert.ok(r.lines.some((l) => l.kind === 'summary' && l.completed === false && l.stopReason === cls));
    assert.ok(!r.raw.includes('CANARYTEXT'));
    assert.ok(!r.said.includes('CANARYTEXT'));
  });
}

test('a region error on a turn stops at once, on any status, with no lag wait; a suspected one says it is not confirmed', async () => {
  for (const [status, body, cls] of [
    [403, { error: { code: 403, message: 'This model is not available in your region.', metadata: { provider_name: 'Anthropic' } } }, 'region_suspected'],
    [400, { error: { code: 400, message: 'unsupported_country_region_territory' } }, 'region'],
    [403, { error: { code: 403, message: 'blocked', metadata: { reason: 'country not allowed' } } }, 'region_suspected'],
    [500, { error: { code: 500, message: 'upstream server in another region restarted' } }, 'region_suspected'],
  ]) {
    const m = await ownMock(() => ({ error: { status, body } }));
    const r = await ownRun(m, { lagMs: 60000 });
    assert.equal(r.stopReason, cls);
    assert.equal(ownRequests(m).length, 1);
    assert.equal(m.other.filter((o) => o.url.endsWith('/key')).length, 2, 'the opening read and one closing read, with no lag polling');
    assert.equal(r.lag, null);
    if (cls === 'region') {
      assert.match(r.said, /reported a region error/);
    } else {
      assert.match(r.said, /may be a region error/);
      assert.doesNotMatch(r.said, /reported a region error/);
    }
  }
});

test('results hold numbers and classes: no prompt, model text, flagged input, raw or provider message', async () => {
  const m = await ownMock((rec, n) => (n === 1
    ? { text: `模型的回答 ${CANARY}`, usage: COLD }
    : { error: { status: 403, body: { error: { code: 403, message: `provider said ${CANARY}`, metadata: { flagged_input: CANARY, raw: `raw ${CANARY}`, reasons: [CANARY], provider_name: CANARY } } } } }));
  const r = await ownRun(m);
  assert.equal(r.stopReason, 'moderation');
  assert.ok(!r.raw.includes('CANARYTEXT'), 'a canary reached the results');
  assert.ok(!r.said.includes('CANARYTEXT'), 'a canary reached the output');
  for (const text of [FIXED.turns[0], FIXED.turns[1], ownPlan.texts.policy.slice(0, 40)]) assert.ok(!r.raw.includes(text));
  // Positive control: the mock did send the canary, and the numbers did arrive.
  assert.ok(JSON.stringify(ownRequests(m)[1].body.messages[1]).includes('CANARYTEXT'), 'turn 2 carried the answer with the canary');
  const [first, refused] = ownLines(r);
  assert.equal(first.promptTokens, COLD.prompt_tokens);
  assert.equal(first.completionTokens, COLD.completion_tokens);
  assert.equal(first.finishReason, 'stop');
  assert.ok(first.contentChars > 0);
  assert.equal(refused.class, 'moderation');
  assert.deepEqual(refused.metadataKeys, ['flagged_input', 'raw', 'reasons', 'provider_name']);
  assert.equal(refused.providerName, 'other', 'a provider name outside the list is noted, not copied');
});

test('the key never reaches output or results, even when the provider echoes it', async () => {
  const m = await ownMock((rec, n) => ({ text: `echo ${FAKE_KEY}`, usage: n === 1 ? COLD : WARM }));
  const r = await ownRun(m);
  assert.equal(ownRequests(m).length, 2, 'positive control: both turns ran');
  assert.equal(ownRequests(m)[0].headers.authorization, `Bearer ${FAKE_KEY}`, 'positive control: the key did go to the provider');
  assert.ok(!r.said.includes(FAKE_KEY));
  assert.ok(!r.raw.includes(FAKE_KEY));
});

test('its own fetch cannot leave the model host', async () => {
  const m = await ownMock();
  const hits = [];
  const fetchImpl = (url, init) => {
    hits.push(url);
    return fetch(url, init);
  };
  await ownRun(m, { fetchImpl });
  assert.ok(hits.some((u) => u.endsWith('/chat/completions')), 'positive control: the turns went through it');
  assert.ok(hits.every((u) => u.startsWith(m.base)));
});
