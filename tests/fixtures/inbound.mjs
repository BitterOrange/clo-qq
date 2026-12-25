// Builders for gate tests: InboundEvent shapes, an Effective, and a real gate on real SQLite with a
// fake clock, fake timers, a fake decide, a fake dispatch and a fake exit. No network, no sleeps.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadPolicy } from '../../src/clo-plugin/lib/core/contentPolicy.js';
import { createGate } from '../../src/clo-plugin/lib/core/gate.js';
import { createLedger } from '../../src/clo-plugin/lib/core/ledger.js';
import { openStore } from '../../src/clo-plugin/lib/core/store.js';
import { createSearchStep } from '../../src/clo-plugin/lib/core/search.js';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
// 12:00 in Shanghai.
export const T0 = Date.UTC(2026, 10, 3, 4, 0, 0);
export const GROUP_A = 'GROUPAAAA11112222333344445555';
export const GROUP_B = 'GROUPBBBB11112222333344445555';
export const OWNER = 'OWNERMEMBER111122223333';
export const MEMBER = 'PLAINMEMBER111122223333';
export const MEMBER2 = 'OTHERMEMBER111122223333';

const dirs = [];
const openStores = new Set();
const openMocks = new Set();
after(async () => {
  // A failed test may not have reached its own close. Windows keeps an open file from being removed,
  // and an open mock server keeps the test process alive.
  for (const m of openMocks) await m.stop();
  for (const s of openStores) s.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

export function tempDir(prefix = 'clo-gate-') {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

const PRIMARY_PRICE = { inputPerM: 5, outputPerM: 20, cacheReadPerM: 0.5, cacheWritePerM: 6.25 };
const DECISION_PRICE = { inputPerM: 1, outputPerM: 5, cacheReadPerM: 0.1, cacheWritePerM: 1.25 };

export function groupEntry(over = {}) {
  return { label: 'g', interject: true, nameMention: true, noticeGiven: true, cooldownMinutes: 8, perHour: 6, perDay: 8, ownerMemberIds: [OWNER], ...over };
}

export function makeEffective(over = {}) {
  const eff = {
    version: 1,
    generatedAt: new Date(T0).toISOString(),
    mode: 'live',
    qq: {
      enabled: true, appId: 'FAKE-APP', apiBaseUrl: '', tokenBaseUrl: '', urlMode: 'names',
      maxPartChars: 1500, maxPartsGroup: 5, interjectMaxChars: 400,
      groups: { [GROUP_A]: groupEntry(), [GROUP_B]: groupEntry({ label: 'b' }) },
    },
    names: ['可洛', '可洛小姐', 'Clo'],
    quietHours: { start: '23:00', end: '08:00', timezone: 'Asia/Shanghai' },
    window: { windowMs: 4000, maxPending: 20, maxConcurrentTurns: 2, staleMs: 120000, futureSkewMs: 300000, dispatchDeadlineMs: 180000 },
    limits: {
      nameWindowMax: 3, nameDecisionsPerGroupPerHour: 12, decisionsPerGroupPerHour: 60, decisionsPerDay: 300,
      perSenderAddressedPerHour: 20, picturesPerSenderPerHour: 10, crisisRoutePerGroupPerDay: 3, crisisRoutePerSenderPerHour: 2,
      failureLinePerGroupPerHour: 2, floodPerWindow: 10, minTextChars: 2,
      sendAccountPerMin: 12, sendAccountPerHour: 120, sendGroupPerMin: 4,
    },
    budget: { dailyUsd: 2.5, interjectUsd: 0.75, searchUsd: 2.1, namedUsd: 2.25, addressedUsd: 2.5, keyDailyLimitUsd: 3.25, residualMinUsd: 0.25, residualPct: 0.15, providerFailStreakPause: 3 },
    models: {
      primary: { id: 'anthropic/fake-opus', selector: 'opus-latest', effort: 'low', maxTokens: 3000, contextTokens: 24000, cacheRetention: 'short', price: PRIMARY_PRICE },
      decision: { id: 'anthropic/fake-haiku', effort: 'none', maxTokens: 200, price: DECISION_PRICE },
    },
    openrouter: { baseUrl: 'http://127.0.0.1:9/api/v1' },
    timeouts: { decisionMs: 8000, turnSeconds: 90 },
    retention: { eventDays: 14, sendDays: 14, reservationDays: 90, contextMaxItems: 40, contextMaxAgeHours: 24, contextMaxTokens: 3000, decisionLines: 15, decisionLineChars: 200, decisionCurrentChars: 800 },
    contentPolicy: {
      enabled: true, version: '1', sha256: '',
      policyFile: join(ROOT, 'persona', 'CONTENT-POLICY.md'),
      rulesFile: join(ROOT, 'policy', 'rules.json'),
      crisisFile: join(ROOT, 'policy', 'crisis-route.json'),
      linesFile: join(ROOT, 'persona', 'policy-lines.zh.json'),
      noticeFile: join(ROOT, 'persona', 'group-notice-lines.zh.json'),
    },
    privacy: { replaceSystemPrompt: false },
    paths: { db: '', eventLog: '', systemPromptFile: '', decisionPromptFile: join(ROOT, 'persona', 'decision-prompt.zh.md') },
  };
  return deepMerge(eff, over);
}

// The Anthropic book prices of versions.lock.json, by hand: these tests must not move when the lock does.
export const OPUS_PRICE = Object.freeze({ inputPerM: 4, outputPerM: 20, cacheReadPerM: 0.2, cacheWritePerM: 5, cacheWrite1hPerM: 8 });
export const HAIKU_PRICE = Object.freeze({ inputPerM: 0.1, outputPerM: 0.5, cacheReadPerM: 0.01, cacheWritePerM: 0.125, cacheWrite1hPerM: 0.2 });
export const ANTHROPIC_BASE = 'http://127.0.0.1:9';

// An effective file of the own runtime on the Anthropic kind, as config.js writes it: apiProvider, and the entry's ids
// with their locked prices. hardCap is the copied ack, null when there is none.
// The prices are fresh copies set after the merge: merging into the shared default price objects would change them for
// every later test.
// The search block as config.js writes it with search on (docs/search-contract.md section 2), with mock prices.
export const SEARCH_PRICE = Object.freeze({ inputPerM: 3, outputPerM: 15, requestUsd: 0.005 });
export const searchBlock = (over = {}) => ({
  provider: 'openrouter-sonar', model: 'perplexity/sonar-pro', baseUrl: 'http://127.0.0.1:9/api/v1', perAnswer: 2, perDay: 10, maxTokens: 600,
  resultMaxChars: 1500, queryMaxChars: 80, searchMs: 20000, price: { ...SEARCH_PRICE }, ...over,
});

// The search block config.js writes on the Search API provider: no model, its own base, one price per request, and the
// owner's cap declaration. The base is a loopback address nothing listens on; a test with a mock passes its own.
export const PERPLEXITY_CAP_ACK = Object.freeze({ kind: 'prepaid_balance', usd: 20, prepaidNoReload: true, at: '2000-01-01T00:00:00.000Z' });
export const perplexitySearchBlock = (over = {}) => ({
  provider: 'perplexity-search', model: null, baseUrl: 'http://127.0.0.1:9', perAnswer: 2, perDay: 10, resultMaxChars: 1500, queryMaxChars: 80,
  searchMs: 20000, price: { requestUsd: 0.005 }, hardCap: { ...PERPLEXITY_CAP_ACK }, ...over,
});

// The same on the Search API provider. Its hard cap is attested, so the budget carries no search Key limit.
export function perplexityEffective(over = {}) {
  const eff = makeEffective({ runtime: 'own' });
  eff.search = perplexitySearchBlock();
  for (const g of Object.values(eff.qq.groups)) g.search = true;
  return deepMerge(eff, over);
}

// An effective file of the own runtime with search on, and on in both groups unless over says otherwise.
export function searchEffective(over = {}) {
  const eff = makeEffective({ runtime: 'own', budget: { searchKeyDailyLimitUsd: 0.5 } });
  eff.search = searchBlock();
  for (const g of Object.values(eff.qq.groups)) g.search = true;
  return deepMerge(eff, over);
}

export function anthropicEffective(over = {}, { hardCap = null } = {}) {
  const { models, ...rest } = over;
  const eff = makeEffective({ runtime: 'own', apiProvider: { name: 'anthropic', kind: 'anthropic', baseUrl: ANTHROPIC_BASE, hardCap }, ...rest });
  eff.models.primary = { ...eff.models.primary, id: 'claude-opus-5-5', selector: 'claude-opus-5-5', price: { ...OPUS_PRICE } };
  eff.models.decision = { ...eff.models.decision, id: 'claude-haiku-5-5', effort: 'none', price: { ...HAIKU_PRICE } };
  return models ? deepMerge(eff, { models }) : eff;
}

function deepMerge(base, over) {
  for (const [k, v] of Object.entries(over)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') deepMerge(base[k], v);
    else base[k] = v;
  }
  return base;
}

// localRulesFile: the owner's rules file (rules.local.json) to load with the shipped rules, as the bot does.
export const loadRealPolicy = ({ localRulesFile } = {}) => loadPolicy({
  policyFile: join(ROOT, 'persona', 'CONTENT-POLICY.md'),
  sha256: '',
  rulesFile: join(ROOT, 'policy', 'rules.json'),
  crisisFile: join(ROOT, 'policy', 'crisis-route.json'),
  localRulesFile,
});

let msgCounter = 0;

// The InboundEvent of design section 2.1. Default: ordinary text from a plain member in group A.
export function inbound(over = {}, at = T0) {
  msgCounter += 1;
  const placeholders = over.placeholders ?? [];
  const text = over.text ?? '今天的讨论挺有意思';
  return {
    kind: 'group',
    eventType: 'GROUP_MESSAGE_CREATE',
    messageId: `MSGID${String(msgCounter).padStart(8, '0')}UPPER`,
    conversationId: GROUP_A,
    senderId: MEMBER,
    senderIsBot: false,
    text,
    hasUserText: placeholders.length === 0 ? text.length > 0 : text.replace(placeholders.join(' '), '').trim().length > 0,
    placeholders,
    timestampMs: at,
    receivedAt: at,
    isRealAt: false,
    mentionsAll: false,
    mentionsOther: false,
    ambiguousMention: false,
    refMsgIdx: null,
    msgIdx: null,
    msgType: 0,
    ...over,
  };
}

export const atEvent = (over = {}, at = T0) => inbound({ isRealAt: true, text: '你好，帮我看个问题', ...over }, at);

export const decisionOf = (over = {}) => ({
  action: 'reply', skipClass: 'none', crisis: false, invalid: null, paid: true,
  actualMicros: 3000, model: 'anthropic/fake-haiku', httpStatus: 200, limitSource: null, ...over,
});

export function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// The cost is the tokens at the primary's locked price (1000 x $5/M + 250 x $20/M), so a settlement on OpenRouter finds
// the reported cost and the computed one equal and raises no cost_above_computed.
export const USAGE = { costUsd: 0.01, input: 1000, output: 250, cacheRead: 0, cacheWrite: 0, model: 'anthropic/fake-opus' };

export function fakeExit(over = {}) {
  const exit = {
    begun: [],
    finished: [],
    fixed: [],
    acks: [],
    beginTurn(turn) {
      exit.begun.push(turn);
    },
    async finishTurn(turnId, flags) {
      exit.finished.push({ turnId, ...flags });
      if (flags.aborted) return { state: 'failed', reason: 'aborted' };
      return exit.result ?? { state: 'completed', reason: 'sent' };
    },
    async sendFixed(ref, lineKey) {
      exit.fixed.push({ ref, lineKey });
      return { sent: true, reason: null };
    },
    async commandAck(ref, ackText) {
      exit.acks.push({ ref, ackText });
      return { sent: true, reason: null };
    },
    // The one line a private message gets: the refs the gate handed over, and what the exit answers.
    direct: [],
    directResult: null,
    async sendDirectLine(ref) {
      exit.direct.push(ref);
      return exit.directResult ?? { state: 'sent', reason: null, qqCode: null, httpStatus: 200 };
    },
    notices: [],
    noticeResult: null,
    async sendNotice(ref, variant) {
      exit.notices.push({ ref, variant });
      return exit.noticeResult ?? { sent: true, reason: null };
    },
    result: null,
    ...over,
  };
  return exit;
}

// runtime: the process's own runtime for the gate and the ledger; left out, their default (own).
// searchClient: with runtime 'own', the gate gets the real search step (search.js) over this client, the harness's
// ledger and the real policy. searchSecrets: what the step treats as the process's secrets.
// searchRules and getSearchKey go to the ledger: what a provider with an attested cap is checked against at each claim.
export function makeHarness({ effective, decide, dispatch, exit, dbFile, start = T0, attach = true, runGen = 'gen-1', log, runtime, searchClient, searchSecrets = [], searchRules, getSearchKey, localRulesFile, readImages, secrets } = {}) {
  const clock = { t: start };
  const now = () => clock.t;
  const eff = { current: effective === undefined ? makeEffective() : effective };
  const getEffective = () => eff.current;

  let timerId = 0;
  const timerList = new Map();
  const timers = {
    setTimer(fn, ms) {
      timerId += 1;
      timerList.set(timerId, { at: clock.t + ms, fn });
      return timerId;
    },
    clearTimer(id) {
      timerList.delete(id);
    },
  };

  const file = dbFile ?? join(tempDir(), 'clo.db');
  const store = openStore(file, { runGen, now });
  openStores.add(store);
  const logs = [];
  const logFn = log ?? ((event, data) => logs.push({ event, ...data }));
  const pinned = runtime === undefined ? {} : { runtime };
  const ledger = createLedger({ store, getEffective, fetch: async () => { throw new Error('no network in this test'); }, getKey: () => 'FAKE-KEY', now, log: logFn, ...pinned, ...(searchRules ? { searchRules } : {}), ...(getSearchKey ? { getSearchKey } : {}) });
  const policy = loadRealPolicy({ localRulesFile });

  const decideCalls = [];
  const decideFn = decide ?? (async () => decisionOf());
  const dispatched = [];
  const dispatchFn = dispatch ?? (async () => ({ started: true, hostError: false, aborted: false, usage: USAGE }));
  const exitObj = exit ?? fakeExit();

  const gate = createGate({
    store,
    ledger,
    policy,
    getEffective,
    decide: async (req) => {
      decideCalls.push(req);
      return decideFn(req);
    },
    dispatchTurn: async (turn, opts) => {
      dispatched.push(turn);
      return dispatchFn(turn, opts);
    },
    log: logFn,
    now,
    timers,
    ...pinned,
    ...(readImages ? { readImages } : {}),
    ...(secrets ? { secrets } : {}),
    ...(searchClient ? { search: createSearchStep({ client: searchClient, ledger, policy, getEffective, log: logFn, now, secrets: () => searchSecrets }) } : {}),
  });
  if (attach) gate.attachExit(exitObj);

  const h = {
    clock, now, eff, store, ledger, policy, gate, logs, timers, file,
    exit: exitObj,
    decideCalls,
    dispatched,
    // Fires due timers in order, moving the clock as it goes.
    advance(ms) {
      const target = clock.t + ms;
      for (;;) {
        const due = [...timerList.entries()].filter(([, v]) => v.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timerList.delete(due[0]);
        clock.t = Math.max(clock.t, due[1].at);
        due[1].fn();
      }
      clock.t = target;
    },
    async send(evt) {
      await gate.onInbound(evt);
      return evt;
    },
    // Sends one event, then closes its window and waits for everything to end.
    async sendAndFlush(evt, flushMs = 4000) {
      await gate.onInbound(evt);
      h.advance(flushMs);
      await gate.idle();
      return evt;
    },
    event: (over) => inbound(over, clock.t),
    at: (over) => atEvent(over, clock.t),
    row: (evt) => store.getEvent(store.key(evt.messageId)),
    state: (evt) => {
      const r = store.getEvent(store.key(evt.messageId));
      return r ? `${r.state}${r.reason ? `:${r.reason}` : ''}` : null;
    },
    log: logFn,
    reservations: (evt) => store.q('SELECT * FROM reservations WHERE event_key=? ORDER BY created_at, category').all(store.key(evt.messageId)),
    allEvents: () => store.q('SELECT * FROM events').all(),
    counters: () => store.q('SELECT key, value FROM counters').all().map((r) => ({ ...r })),
    control: () => store.q('SELECT key, value FROM control').all().map((r) => ({ ...r })),
    claims: () => store.q('SELECT * FROM interject_log ORDER BY at').all().map((r) => ({ ...r })),
    async close() {
      await gate.stop();
      store.close();
    },
  };
  return h;
}

export const FAKE_SECRET = 'FAKE-SECRET-VALUE-123456';

// Seam stack: real gate, store, ledger, policy and exit, with the real SDK talking to mock-qq.
// Only the host is fake: h.script(turn) stands in for what a model run delivers. Set h.nextPostError
// to make the next message POST fail the way the SDK reports it, before it reaches the mock.
export async function seamMock() {
  const { startMockQq } = await import('../harness/mock-qq.mjs');
  const mock = await startMockQq();
  const stop = mock.stop;
  mock.stop = async () => {
    openMocks.delete(mock);
    await stop();
  };
  openMocks.add(mock);
  return mock;
}

export async function seamStack(opts = {}) {
  const { createExit } = await import('../../src/clo-plugin/lib/channels/qq/exit.js');
  const { QQBot } = await import('@tencent-connect/qqbot-nodejs');
  const mock = opts.mock ?? await seamMock();
  const sdk = new QQBot({
    appId: 'FAKE-APP', appSecret: FAKE_SECRET, accountId: 'default',
    baseUrl: mock.base, tokenBaseUrl: mock.base, intents: 1 << 25, userAgent: 'clo-seam-test',
  });
  let h = null;
  const bot = new Proxy(sdk, {
    get(target, prop) {
      if (prop !== 'api') return Reflect.get(target, prop);
      const { api } = target;
      return {
        ...api,
        post: async (path, body) => {
          if (h?.nextPostError) {
            const err = h.nextPostError;
            h.nextPostError = null;
            throw err;
          }
          return api.post(path, body);
        },
      };
    },
  });
  h = makeHarness({
    ...opts,
    attach: false,
    dispatch: async (turn, opts) => {
      h.seen.push(turn);
      return h.script(turn, opts);
    },
  });
  const exit = createExit({ bot, store: h.store, policy: h.policy, getEffective: () => h.eff.current, secrets: [FAKE_SECRET], log: h.log, now: h.now, sleep: async (ms) => h.advance(ms) });
  for (const name of ['beginTurn', 'collect', 'finishTurn', 'sendFixed', 'commandAck', 'stop']) {
    assert.equal(typeof exit[name], 'function', `exit.js has no ${name}: the section 3.10 exit is not on disk yet`);
  }
  h.exit = exit;
  h.gate.attachExit(exit);
  h.mock = mock;
  h.seen = [];
  h.nextPostError = null;
  h.replyText = '这是一条普通的回复。';
  h.usage = USAGE;
  h.script = async (turn) => {
    if (h.replyText !== null) exit.collect(turn.turnId, { text: h.replyText }, { kind: 'final' });
    return { started: true, hostError: false, aborted: false, usage: h.usage };
  };
  h.posts = () => mock.requests
    .filter((r) => r.method === 'POST' && r.path.endsWith('/messages'))
    .map((r) => ({ path: r.path, body: JSON.parse(r.body) }));
  const closeStore = h.close;
  let closed = false;
  h.close = async () => {
    if (closed) return;
    closed = true;
    await h.gate.stop();
    exit.stop();
    await closeStore();
    if (!opts.mock) await mock.stop();
  };
  // Crossing the per-group send limit is not what these tests are about.
  h.nextTurn = () => h.advance(20000);
  return h;
}

// R3: run last. Every message POST maps to one sends row, carries msg_id, and msg_seq only rises.
export function assertEveryPostLegal(h, { minPosts = 1 } = {}) {
  const posts = h.posts();
  assert.ok(posts.length >= minPosts, 'positive control: this stack did post');
  const rows = h.store.q("SELECT * FROM sends WHERE state IN ('sent','failed','uncertain')").all();
  const bySha = new Map();
  for (const r of rows) {
    const list = bySha.get(r.text_sha) ?? [];
    list.push(r);
    bySha.set(r.text_sha, list);
  }
  const lastSeq = new Map();
  for (const { path, body } of posts) {
    assert.ok(body.msg_id, 'msg_id is always present');
    assert.equal(body.msg_type, 0);
    assert.match(path, /^\/v2\/groups\/[^/]+\/messages$/);
    const sha = createHash('sha256').update(body.content, 'utf8').digest('hex');
    const list = bySha.get(sha);
    assert.ok(list?.length, 'a sends row exists for this POST');
    list.shift();
    assert.ok(body.msg_seq > (lastSeq.get(body.msg_id) ?? 0), 'msg_seq rises per msg_id');
    lastSeq.set(body.msg_id, body.msg_seq);
  }
}
