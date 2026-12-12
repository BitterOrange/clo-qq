// Spawns the real Gateway in the foreground with the private Node and per-test temp state.
// Business config goes through the same buildEffective and render the console uses.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolvePaths } from '../../src/clo-plugin/lib/core/config.js';
import { hmacKey } from '../../src/clo-plugin/lib/core/ids.js';
import { gatewayArgs, gatewayEnv } from '../../src/cli/lifecycle.mjs';
import { cleanChildEnv } from './clean-env.mjs';
import { endSpawnedChild } from '../../src/cli/platform.mjs';
import { IS_WINDOWS, NODE, pidAliveLinux } from './platform.mjs';

import {
  allocPort, APP_ID, cleanupTmp, deepMerge, DECISION_ID, FAKE_MODEL_KEY, FAKE_QQ_SECRET, GROUP_A, makeTmp, OWNER, pidAlive, PRIMARY_ID, readJsonl,
  ROOT, TERMINAL, until,
} from './shared.mjs';

export * from './shared.mjs';
const HERE = dirname(fileURLToPath(import.meta.url));
export const OPENCLAW = join(ROOT, '.runtime', 'pkg', 'node_modules', 'openclaw', 'openclaw.mjs');
export const PLUGIN_DIR = join(ROOT, 'src', 'clo-plugin');
const NET_GUARD = join(HERE, 'net-guard.mjs');
const FAKE_GATEWAY_TOKEN = 'FAKE-GATEWAY-TOKEN-FOR-LOCAL-MOCK-ONLY';
const MODEL_LOCK = {
  primary: { id: PRIMARY_ID, selector: 'opus-latest', price: { inputPerM: 5, outputPerM: 20, cacheReadPerM: 0.5, cacheWritePerM: 6.25 } },
  decision: { id: DECISION_ID, price: { inputPerM: 1, outputPerM: 5, cacheReadPerM: 0.1, cacheWritePerM: 1.25 } },
};
// Real caps are unit-tested. A test that is about a cap passes its own `effective`.
const E2E_RELAXED = {
  window: { windowMs: 300 },
  limits: { sendGroupPerMin: 200, sendAccountPerMin: 200, sendAccountPerHour: 2000, perSenderAddressedPerHour: 500, failureLinePerGroupPerHour: 100 },
};

function portOpen(port) {
  return new Promise((res) => {
    const socket = connect({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      res(true);
    });
    socket.once('error', () => res(false));
  });
}

// The environment clo start builds, from the same builder, so a Gateway here runs the way the console starts it.
// Only the temp folders stay in the test root, where tests look for them. Built from an allowlist, so no proxy
// variable or real key in the parent can reach the child.
// parentExtra goes into the parent env that gatewayEnv reads, so a test-mode seam is reached the way clo start reaches it.
export function e2eGatewayEnv(tmp, paths, extra = {}, parentExtra = {}) {
  const parent = { CLO_TEST_ROOT: tmp, CLO_NET_GUARD_LOG: join(tmp, 'net-guard.jsonl'), ...parentExtra };
  for (const k of ['SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'ComSpec', 'COMSPEC', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS']) {
    if (process.env[k]) parent[k] = process.env[k];
  }
  const secrets = { CLO_QQ_APP_ID: APP_ID, CLO_QQ_APP_SECRET: FAKE_QQ_SECRET, CLO_CHAT_API_KEY: FAKE_MODEL_KEY };
  return {
    ...gatewayEnv(paths, parent, { secrets, token: FAKE_GATEWAY_TOKEN }),
    APPDATA: join(tmp, 'appdata', 'Roaming'),
    LOCALAPPDATA: join(tmp, 'appdata', 'Local'),
    TEMP: join(tmp, 'temp'),
    TMP: join(tmp, 'temp'),
    // Off Windows this is the name the temp folder is read from.
    ...(IS_WINDOWS ? {} : { TMPDIR: join(tmp, 'temp') }),
    ...extra,
  };
}

// The arguments clo start passes, from the same builder: Node flags, output filter, net guard, entry, gateway run.
export function e2eGatewayArgs(tmp, port) {
  return gatewayArgs(resolvePaths({ CLO_TEST_ROOT: tmp }), { CLO_TEST_ROOT: tmp, CLO_TEST_NODE_IMPORT: NET_GUARD }, port);
}

export async function startGateway({ tmp, env, port, label = 'gateway', waitReady = true, cwd }) {
  const logPath = join(tmp, `${label}.log`);
  const guardArg = `--import=${pathToFileURL(NET_GUARD).href}`;
  const child = spawn(NODE, e2eGatewayArgs(tmp, port), {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let exited = null;
  child.on('exit', (code, signal) => { exited = { code, signal }; });
  const write = (d) => appendFileSync(logPath, d);
  child.stdout.on('data', write);
  child.stderr.on('data', write);

  const logs = () => (existsSync(logPath) ? readFileSync(logPath, 'utf8') : '');
  const gw = {
    pid: child.pid,
    tmp,
    port,
    env,
    configPath: env.OPENCLAW_CONFIG_PATH,
    logs,
    exited: () => exited,
    netViolations: () => readJsonl(env.CLO_NET_GUARD_LOG),
    writeConfig(next) { writeFileSync(env.OPENCLAW_CONFIG_PATH, JSON.stringify(next, null, 2)); },
    readConfig() { return JSON.parse(readFileSync(env.OPENCLAW_CONFIG_PATH, 'utf8')); },
    /** Runs one CLI command against this Gateway's state and waits for it. */
    cli(cliArgs, { timeoutMs = 90000 } = {}) {
      const r = spawnSync(NODE, [guardArg, OPENCLAW, ...cliArgs], { cwd, env, encoding: 'utf8', timeout: timeoutMs, windowsHide: true });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr };
    },
    async stop() {
      if (exited) return exited;
      // /T also ends any child the Gateway started. Only this handle's own process tree is touched.
      // Off Windows the tree is ended through the handle, which still owns the PID.
      if (!IS_WINDOWS) endSpawnedChild(child);
      else spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { cwd: tmpdir(), env: cleanChildEnv(), windowsHide: true });
      await until(() => exited, `gateway pid ${child.pid} to exit`, 15000);
      return exited;
    },
    async waitExit(timeoutMs = 60000) {
      await until(() => exited, `gateway pid ${child.pid} to exit by itself`, timeoutMs);
      return exited;
    },
  };

  if (waitReady) {
    try {
      // Not /readyz or the "ready" line: neither arrives while a channel is down, which some tests do on purpose.
      // The rendered log level hides the host's startup lines, so readiness is the port answering.
      await until(async () => {
        if (exited) throw new Error(`gateway exited early ${JSON.stringify(exited)}:\n${logs().slice(-4000)}`);
        return portOpen(port);
      }, 'gateway port to answer', 120000, 250);
    } catch (err) {
      await gw.stop().catch(() => {});
      throw err;
    }
  }
  return gw;
}

function businessConfig({ qq, model, port, groups, mode, over }) {
  const cfg = JSON.parse(readFileSync(join(ROOT, 'config.example.json'), 'utf8'));
  cfg.mode = mode;
  cfg.gatewayPort = port;
  cfg.openrouter = { baseUrl: model.base };
  cfg.qq.enabled = true;
  cfg.qq.appId = APP_ID;
  cfg.qq.apiBaseUrl = qq.base;
  cfg.qq.tokenBaseUrl = qq.base;
  cfg.qq.allowedGroupIds = Object.keys(groups);
  cfg.qq.groups = {};
  cfg.qq.owner.groupMember = {};
  for (const [id, g] of Object.entries(groups)) {
    cfg.qq.groups[id] = { label: g.label ?? id, interject: g.interject ?? false, nameMention: g.nameMention ?? false, noticeGiven: true };
    for (const k of ['cooldownMinutes', 'perHour', 'perDay', 'displayNames']) if (g[k] !== undefined) cfg.qq.groups[id][k] = g[k];
    cfg.qq.owner.groupMember[id] = g.owners ?? [OWNER];
  }
  return deepMerge(cfg, over);
}

/** Mocks, temp state and the real Gateway for one test file. */
export async function startStack({ label, groups = { [GROUP_A]: {} }, mode = 'live', config = {}, effective = {}, overrides = {}, script, decision, env = {}, parentEnv = {}, ready = true, start = true, editWorkspace } = {}) {
  const tmp = makeTmp(label);
  const { startMockQq } = await import('./mock-qq.mjs');
  const { startMockOpenRouter } = await import('./mock-openrouter.mjs');
  const qq = await startMockQq({ ready });
  const model = await startMockOpenRouter();
  if (script) model.setScript(script);
  if (decision) model.setDecision(decision);
  const port = await allocPort();

  const { buildEffective } = await import('../../src/clo-plugin/lib/core/config.js');
  const { renderOpenclaw, renderWorkspace, writeAtomic } = await import('../../src/clo-plugin/lib/core/render.js');
  const paths = resolvePaths({ CLO_TEST_ROOT: tmp });
  for (const d of [paths.home, paths.stateDir, paths.workspace, paths.cloDir, paths.logsDir, paths.gatewayCwd]) mkdirSync(d, { recursive: true });
  const cfg = businessConfig({ qq, model, port, groups, mode, over: config });
  const built = buildEffective(cfg, { paths, modelsLock: MODEL_LOCK, env: { CLO_TEST_ROOT: tmp } });
  const eff = deepMerge(deepMerge(built, E2E_RELAXED), effective);
  const writeEffective = (next) => writeAtomic(paths.effectiveJson, JSON.stringify(next, null, 2));
  writeEffective(eff);
  const rendered = renderWorkspace(ROOT, eff);
  const edited = editWorkspace ? editWorkspace(rendered) : rendered;
  for (const [name, text] of Object.entries(edited.files)) writeAtomic(join(paths.workspace, name), text);
  writeAtomic(paths.systemPromptFile, edited.systemPrompt);
  const openclaw = deepMerge(renderOpenclaw(cfg, eff, paths, { testMode: { apiKey: FAKE_MODEL_KEY } }), overrides);
  writeAtomic(paths.openclawJson, JSON.stringify(openclaw, null, 2));

  const environment = e2eGatewayEnv(tmp, paths, env, parentEnv);
  let gw = null;
  let generations = 0;
  let readyBase = 0;
  const pids = new Set();
  const openDb = () => new DatabaseSync(paths.db, { readOnly: true });
  const withDb = (fn) => {
    const db = openDb();
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  const key = (rawId) => withDb((db) => hmacKey(db.prepare("SELECT value FROM meta WHERE key='hmac_salt'").get().value, rawId));

  const stack = {
    tmp,
    qq,
    model,
    port,
    config: openclaw,
    cfg,
    paths,
    /** The env the Gateway child gets. Holds only fake keys. */
    childEnv: environment,
    eff,
    get gw() { return gw; },
    key,
    db: openDb,
    withDb,
    events: () => readJsonl(paths.eventLog),
    event: (name) => readJsonl(paths.eventLog).filter((e) => e.event === name),
    logs: () => gw?.logs() ?? '',
    /** Message POSTs only. */
    messagePosts: () => qq.messagePosts(),
    postBodies: () => qq.messagePosts().map((r) => ({ path: r.path, ...JSON.parse(r.body) })),
    dbExists: () => existsSync(paths.db),
    row: (messageId) => (existsSync(paths.db) ? withDb((db) => db.prepare('SELECT * FROM events WHERE event_key=?').get(key(messageId)) ?? null) : null),
    rowCount: () => (existsSync(paths.db) ? withDb((db) => db.prepare('SELECT COUNT(*) AS n FROM events').get().n) : 0),
    sends: (messageId) => withDb((db) => db.prepare('SELECT * FROM sends WHERE event_key=? ORDER BY msg_seq').all(key(messageId))),
    allSends: () => withDb((db) => db.prepare('SELECT * FROM sends ORDER BY created_at, msg_seq').all()),
    reservations: (messageId) => withDb((db) => db.prepare('SELECT * FROM reservations WHERE event_key=? ORDER BY created_at').all(key(messageId))),
    allReservations: () => withDb((db) => db.prepare('SELECT * FROM reservations ORDER BY created_at').all()),
    claims: () => withDb((db) => db.prepare('SELECT * FROM interject_log ORDER BY at').all()),
    control: (name) => withDb((db) => db.prepare('SELECT value FROM control WHERE key=?').get(name)?.value ?? null),
    alerts: () => withDb((db) => db.prepare('SELECT kind, detail FROM alerts').all()),
    counter: (name) => withDb((db) => db.prepare('SELECT value FROM counters WHERE key=?').get(name)?.value ?? 0),
    /** Short writes from the test, as the console would make them. */
    async writeStore(fn) {
      const { openStore } = await import('../../src/clo-plugin/lib/core/store.js');
      const store = openStore(paths.db, { runGen: 'test-console' });
      try {
        return fn(store);
      } finally {
        store.close();
      }
    },
    /** Clears a paid pause and whatever unsettled rows caused it, as `clo budget accept-unsettled` does. */
    async acceptUnsettled() {
      const { createLedger } = await import('../../src/clo-plugin/lib/core/ledger.js');
      return stack.writeStore((store) => {
        const ledger = createLedger({ store, getEffective: () => stack.eff, fetch: async () => { throw new Error('no network here'); }, getKey: () => null });
        ledger.acceptUnsettled('test');
        store.delControl('paid_paused');
        store.q('DELETE FROM counters WHERE key=?').run('provider_fail_streak');
      });
    },
    async waitRow(messageId, timeoutMs = 120000) {
      return until(() => {
        const r = stack.row(messageId);
        return r && TERMINAL.has(r.state) ? r : null;
      }, `${messageId} to reach a terminal state`, timeoutMs, 100);
    },
    // Counts connections since the last restart unless told otherwise, so a dying socket cannot satisfy it.
    async waitConnected(n = readyBase + 1, timeoutMs = 90000) {
      await until(() => qq.connected() === 1 && stack.event('connection_ready').length + stack.event('connection_resumed').length >= n, `connection ${n}`, timeoutMs);
    },
    updateEffective(patch) {
      stack.eff = deepMerge(stack.eff, patch);
      writeEffective(stack.eff);
    },
    /** Replaces the running Gateway, keeping every byte of temp state and the mocks. */
    async restart({ env: more = {}, waitReady = true } = {}) {
      for (const e of readJsonl(paths.eventLog)) pids.add(e.pid);
      if (gw) {
        pids.add(gw.pid);
        await gw.stop();
      }
      readyBase = stack.event('connection_ready').length + stack.event('connection_resumed').length;
      generations += 1;
      gw = await startGateway({ tmp, env: { ...environment, ...more }, port, label: `gateway-${generations}`, waitReady, cwd: paths.gatewayCwd });
      pids.add(gw.pid);
      return gw;
    },
    async stop() {
      for (const e of readJsonl(paths.eventLog)) pids.add(e.pid);
      if (gw) {
        pids.add(gw.pid);
        await gw.stop();
      }
      await qq.stop();
      await model.stop();
      const alive = [...pids].filter(pidAlive);
      if (alive.length) throw new Error(`gateway process still alive after stop: ${alive.join(',')}`);
    },
    cleanup() { cleanupTmp(tmp); },
  };
  if (start) {
    gw = await startGateway({ tmp, env: environment, port, cwd: paths.gatewayCwd }).catch(async (err) => {
      await qq.stop();
      await model.stop();
      throw err;
    });
    pids.add(gw.pid);
  }
  return stack;
}

/** Everything the net guard refused, except the Gateway's own unconditional startup catalog lookup. */
export function unexpectedNetAttempts(gw) {
  return gw.netViolations().filter((v) => v.host !== 'clawhub.ai').map((v) => `${v.kind} ${v.host}`);
}

