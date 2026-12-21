// Runs the console in-process against a temp root. Never touches the project's .env or state.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { main } from '../../src/cli/clo.mjs';
import { providerOfConfig } from '../../src/clo-plugin/lib/core/config.js';
import { ACTIVE_PROVIDER_CONTROL, providerRecord } from '../../src/clo-plugin/lib/core/providers/registry.js';
import { openStore } from '../../src/clo-plugin/lib/core/store.js';
import { NODE } from '../harness/platform.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const ROOT = resolve(HERE, '..', '..');
export { NODE };
export const NET_GUARD = join(ROOT, 'tests', 'harness', 'net-guard.mjs');

export const FAKE_KEY = 'sk-or-v1-FAKE-KEY-FOR-LOCAL-MOCK-ONLY';
export const FAKE_SECRET = 'FAKE-QQ-SECRET-FOR-LOCAL-MOCK-ONLY';
export const APP_ID = 'FAKEAPPID000111';
export const GROUP_ID = 'FAKEGROUPOPENID000AAA';
export const OWNER_ID = 'FAKEOWNEROPENID000BBB';

export const baseConfig = (over = {}) => {
  const cfg = JSON.parse(readFileSync(join(ROOT, 'config.example.json'), 'utf8'));
  cfg.openrouter = { baseUrl: 'http://127.0.0.1:9/api/v1' };
  // The example's monthly budget makes the day's lines depend on today's date. These tests check the fixed lines;
  // tests/unit/budget-month.test.mjs checks the monthly ones at a fixed time.
  delete cfg.budget.monthlyUsd;
  delete cfg.budget.monthResetDay;
  return Object.assign(cfg, over);
};

export function enabledConfig() {
  const cfg = baseConfig();
  cfg.qq.enabled = true;
  cfg.qq.appId = APP_ID;
  cfg.qq.apiBaseUrl = 'http://127.0.0.1:9';
  cfg.qq.tokenBaseUrl = 'http://127.0.0.1:9';
  cfg.qq.allowedGroupIds = [GROUP_ID];
  cfg.qq.groups = { [GROUP_ID]: { label: '测试群', interject: false, nameMention: false, noticeGiven: false } };
  cfg.qq.owner.groupMember = { [GROUP_ID]: [OWNER_ID] };
  return cfg;
}

// A real `clo model refresh` writes the project's lock file. Tests start from the state before that, so what the
// project has locked cannot change their result. The per-kind locks and the hand-entered price books go too: a test
// that needs a book writes its own (writePriceBook).
export function pristineVersionsLock() {
  const lock = JSON.parse(readFileSync(join(ROOT, 'versions.lock.json'), 'utf8').replace(/^\uFEFF/, ''));
  if (lock.models) {
    const { lock: _lock, changes: _changes, locks: _locks, priceBooks: _books, ...rest } = lock.models;
    lock.models = rest;
  }
  return lock;
}

// A fixed Anthropic price book for tests, apart from the project's, which can be re-read and changed.
export const TEST_ANTHROPIC_BOOK = () => ({
  checkedOn: '2000-01-01',
  source: 'test fixture',
  unverified: [],
  models: {
    'claude-opus-5-5': { inputPerM: 4, outputPerM: 20, cacheReadPerM: 0.2, cacheWritePerM: 5, cacheWrite1hPerM: 8 },
    'claude-haiku-5-5': {
      inputPerM: 0.1, outputPerM: 0.5, cacheReadPerM: 0.01, cacheWritePerM: 0.125, cacheWrite1hPerM: 0.2,
      long: { aboveTokens: 100000, inputPerM: 0.5, outputPerM: 2.5, cacheReadPerM: 0.05, cacheWritePerM: 0.625, cacheWrite1hPerM: 1 },
    },
  },
});

// A fixed price book of the Search API for tests: one figure, the price of a request. Written under its search
// provider's name: writePriceBook(root, TEST_PERPLEXITY_BOOK(), 'perplexity-search').
export const TEST_PERPLEXITY_BOOK = () => ({ checkedOn: '2000-01-01', source: 'test fixture', unverified: [], requestUsd: 0.005 });

export function writePriceBook(root, book = TEST_ANTHROPIC_BOOK(), kind = 'anthropic') {
  const file = join(root, 'versions.lock.json');
  const lock = readJson(file);
  lock.models = { ...lock.models, priceBooks: { ...lock.models?.priceBooks, [kind]: book } };
  writeFileSync(file, `${JSON.stringify(lock, null, 2)}\n`);
}

// A config with the providers block that `clo provider add anthropic` writes, active on the given entry. Anthropic can
// be active only on the own runtime, so that entry also sets it.
export function withProviders(cfg, { active = 'openrouter', anthropicBaseUrl } = {}) {
  cfg.providers = {
    openrouter: { kind: 'openrouter', keyEnv: 'CLO_CHAT_API_KEY' },
    anthropic: { kind: 'anthropic', keyEnv: 'CLO_ANTHROPIC_API_KEY', models: { primary: 'claude-opus-5-5', decision: 'claude-haiku-5-5' } },
  };
  if (anthropicBaseUrl) cfg.providers.anthropic.baseUrl = anthropicBaseUrl;
  cfg.activeProvider = active;
  cfg.acks = { ...cfg.acks, provider: { name: active, at: '2000-01-01T00:00:00.000Z' } };
  if (active === 'anthropic') cfg.runtime = 'own';
  return cfg;
}

// What `clo provider use` records in clo.db, for a test that starts from an install already switched to the provider
// its config names. Without it, apply refuses a config whose provider differs from the one the install runs on.
export function recordProvider(root, cfg = configOf(root)) {
  mkdirSync(dirname(dbOf(root)), { recursive: true });
  withDb(root, (store) => store.setControl(ACTIVE_PROVIDER_CONTROL, providerRecord(providerOfConfig(cfg)), 'test'));
}

// The path has a space on purpose. Scripts and the console must cope.
export function makeRoot(label, config = baseConfig()) {
  const base = mkdtempSync(join(tmpdir(), `clo-cli-${label}-`));
  const root = join(base, 'a b');
  mkdirSync(root, { recursive: true });
  if (config) writeFileSync(join(root, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);
  writeFileSync(join(root, 'versions.lock.json'), `${JSON.stringify(pristineVersionsLock(), null, 2)}\n`);
  // 0600 as the README tells users: doctor fails off Windows on a .env others can read.
  writeFileSync(join(root, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nCLO_CHAT_API_KEY=${FAKE_KEY}\n`, { mode: 0o600 });
  return { root, base, cleanup: () => rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) };
}

export function testEnv(root, extra = {}) {
  return {
    CLO_TEST_ROOT: root,
    SystemRoot: process.env.SystemRoot ?? 'C:\\Windows',
    // Every Windows shell has it, and the console passes it to powershell.exe for process lookups. Without it Windows
    // PowerShell searches for the CIM module the slow way: 18 to 30 s a lookup on the CI runner, against 0.3 s.
    ...(process.env.PSModulePath ? { PSModulePath: process.env.PSModulePath } : {}),
    ...extra,
  };
}

// A terminal stand-in for the owner's questions (prompt.mjs): each read takes the next answer, null once they run out.
// An answer that is a function is called at that read (for something the owner does meanwhile) and gives the line.
// asked counts the reads, so a test can prove none happened.
export function fakeTerminal(answers = [], { interactive = true } = {}) {
  const queue = [...answers];
  const t = {
    interactive,
    asked: 0,
    readLine: () => {
      t.asked += 1;
      if (!queue.length) return null;
      const a = queue.shift();
      return typeof a === 'function' ? a() : a;
    },
  };
  return t;
}

// hooks: test-mode stand-ins the console passes to clo upgrade (a peer run in-process, a sleep). envProxy: why Node's
// env proxy would be on in this console (makeContext), for the refusals that depend on it. terminal: fakeTerminal().
// repoRoot: the release directory of an xdg tree a test built (tests/unit/_xdg-helper.mjs); the console then finds the
// layout from that tree as a real one does, and root only switches test mode on.
export async function clo(root, argv, { env = {}, fetch, now, hooks, envProxy, terminal, repoRoot } = {}) {
  let out = '';
  let err = '';
  const code = await main(argv, {
    env: testEnv(root, env),
    fetch: fetch ?? (() => { throw new Error('this test did not expect a network call'); }),
    now,
    hooks,
    ...(envProxy ? { envProxy } : {}),
    ...(terminal ? { terminal } : {}),
    ...(repoRoot ? { repoRoot } : {}),
    stdout: { write: (s) => { out += s; } },
    stderr: { write: (s) => { err += s; } },
  });
  return { code, out, err };
}

export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
export const configOf = (root) => readJson(join(root, 'config.json'));
export const dbOf = (root) => join(root, '.runtime', 'clo', 'clo.db');
export const effectiveOf = (root) => readJson(join(root, '.runtime', 'clo', 'effective.json'));
export const openclawOf = (root) => readJson(join(root, '.runtime', 'state', 'openclaw.json'));

export function withDb(root, fn, opts = {}) {
  const store = openStore(dbOf(root), opts);
  try {
    return fn(store);
  } finally {
    store.close();
  }
}

const reasoning = { mandatory: true, supported_efforts: ['max', 'xhigh', 'high', 'medium', 'low'], default_effort: 'high' };
const opusPrice = { prompt: '0.000005', completion: '0.00002', input_cache_read: '0.0000005', input_cache_write: '0.00000625' };
const row = (id, created, over = {}) => ({
  id, created, pricing: opusPrice, supported_parameters: ['tools', 'reasoning', 'response_format', 'max_tokens'], reasoning,
  top_provider: { max_completion_tokens: 32000, context_length: 200000 }, ...over,
});
export const catalogRow = row;

export const CATALOG = () => [
  row('anthropic/claude-opus-5', 50),
  row('anthropic/claude-opus-5.5', 100),
  row('~anthropic/claude-opus-latest', 100),
  row('anthropic/claude-opus-5.5:thinking', 100),
  row('anthropic/claude-sonnet-5.5', 110, { pricing: { prompt: '0.000003', completion: '0.000015' } }),
  row('openai/gpt-x', 120),
  row('anthropic/claude-haiku-5.5', 90, {
    pricing: { prompt: '0.000001', completion: '0.000005' },
    supported_parameters: ['response_format', 'reasoning', 'max_tokens'],
    reasoning: { mandatory: false, supported_efforts: ['low', 'medium', 'high'] },
  }),
];

const jsonRes = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// A loopback-shaped provider. Records calls, so a test can prove one did or did not happen.
export function fakeProvider({ catalog = CATALOG(), key = { usage: 0, limit: 1.6, limit_remaining: 1.6, limit_reset: 'daily', usage_daily: 0 } } = {}) {
  const calls = [];
  const state = { catalog, key };
  const fetch = async (url, init) => {
    calls.push({ url: String(url), auth: init?.headers?.Authorization ?? null });
    if (String(url).endsWith('/models')) return jsonRes({ data: state.catalog });
    if (String(url).endsWith('/key')) return state.key ? jsonRes({ data: state.key }) : jsonRes({ error: { message: 'no' } }, 401);
    return jsonRes({ error: { message: 'mock: no route' } }, 404);
  };
  return { fetch, calls, state };
}

// Everything `mode live` needs, except the things a test wants to withhold.
export async function readyForLive(root, provider, { d3 = 'test-only decision' } = {}) {
  const cfg = enabledConfig();
  cfg.qq.groups[GROUP_ID].noticeGiven = true;
  cfg.acks = { q0Recorded: true, d3: '', identityConfirmedAppId: APP_ID };
  writeFileSync(join(root, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
  const r = await clo(root, ['model', 'refresh'], { fetch: provider.fetch });
  if (r.code !== 0) throw new Error(`model refresh failed: ${r.err}${r.out}`);
  // A D3 is recorded only for a settled set (d3Records.js), so after the first lock, the way clo ack d3 files it.
  if (d3) {
    const a = await clo(root, ['ack', 'd3', d3]);
    if (a.code !== 0) throw new Error(`ack d3 failed: ${a.err}${a.out}`);
  }
  markRunning(root);
}

export function markRunning(root, at = Date.now()) {
  withDb(root, (store) => {
    store.setControl('heartbeat_at', at, 'test');
    store.setControl('last_ready_at', at, 'test');
    store.setControl('gateway_key', store.key(FAKE_KEY), 'test');
  });
}
