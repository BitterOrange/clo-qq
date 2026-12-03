// Perplexity Search API probe. Measures what the offline suite cannot about POST https://api.perplexity.ai/search:
// that the request body is accepted, what a result carries (title, url, snippet, date, last_updated), how long the
// snippets are, whether an id comes back, and whether any usage or cost field exists at all.
//
// Safeguards, shaped like search-probe's:
// - Without --approve it prints the plan and exits. No request, and .env is not read.
// - It sends only the fixed queries below. Nothing from the command line, no group text, no ID.
// - It reads one Key of its own, CLO_TEST_PERPLEXITY_API_KEY, never the chat or a search Key.
// - Perplexity has no per-key or daily limit and no usage read, so there is NO key-limit preflight and no /key
//   request. The only stop on the provider side is the project's prepaid balance with auto-reload off, which no
//   program can read: the run needs --balance-attested, the user's own statement.
// - At most MAX_CALLS requests at a fixed price each, so the bound is known with no network. --max-usd below the
//   bound refuses the run.
// - Every request body is compared with the planned one just before it leaves. The fetch wrapper lets through POST
//   to <host>/search only, redirects refused. Nothing is retried, whatever the answer.
// - A request that left and did not come back with HTTP 200 is counted at its bound, except 400, 401 and 429, which
//   Perplexity documents as not billed: those are listed, marked as such, and counted at 0.
// - Results hold field names, counts, numbers and classifications only: no query, no title, no snippet, no URL, no
//   host name, no response id, no provider error text. The Key never reaches the file or the console.
// - config.json is neither read nor changed. The bot and the Gateway are not started.
//
// Run once (2026-12-03, one sample, by the user, with --max-usd 0.05), from the version that asked for 3 results: all
// three requests HTTP 200, see DECISIONS.md. Another run needs the user's agreement on the amount first.
//
// Run through scripts/perplexity-probe.sh or scripts\perplexity-probe.ps1, which use the private Node.
import { dirname, join, resolve } from 'node:path';
import { appendFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { isLoopback } from '../cli/common.mjs';
import { parseEnvFile } from '../cli/lifecycle.mjs';
import { IS_WINDOWS, isEntryPath } from '../cli/platform.mjs';
import { mkdirPrivate, privateAppender } from '../clo-plugin/lib/core/private-fs.js';
import { resolvePaths } from '../clo-plugin/lib/core/config.js';
import { SEARCH_MAX_RESULTS } from '../clo-plugin/lib/core/providers/searchRegistry.js';
import { createSpendTracker, watchStopSignals } from './q5-probe.mjs';

const SELF = fileURLToPath(import.meta.url);

export const PERPLEXITY_HOST = 'https://api.perplexity.ai';
export const SEARCH_PATH = '/search';
// The .env name this tool reads. All Keys of one Perplexity project draw on one balance, so a Key of its own does
// not isolate the spend; it only keeps the bot's Key out of this tool.
export const PROBE_KEY_NAME = 'CLO_TEST_PERPLEXITY_API_KEY';
export const TEST_BASE_NAME = 'CLO_PERPLEXITY_PROBE_TEST_BASE';
// Search API: $5.00 per 1,000 requests, "per successful request" (docs, getting-started/pricing, read 2026-12-03).
export const PRICE_MICROS = 5000;
export const MAX_CALLS = 3;
// Documented as not billed: "Invalid and rate-limited requests are not billed" (search overview), 401 is an invalid Key.
export const NOT_BILLED_STATUS = Object.freeze([400, 401, 429]);
// The run ends on these: the Key, the balance or the rate limit will answer the next call the same way.
const STOP_STATUS = new Set([401, 402, 403, 429]);
// The only fields a request may carry.
export const BODY_KEYS = Object.freeze(['max_results', 'query']);
const HEADER_NAMES = Object.freeze(['Authorization', 'Content-Type']);
const CALL_TIMEOUT_MS = 30000;
export const RESULT_FILE = 'perplexity-probe-results.jsonl';
const RESULT_FIELDS = Object.freeze(['title', 'url', 'snippet', 'date', 'last_updated']);

// Every text this tool can send. Harmless: one Chinese news-style query, one English one, and one that should find
// little. The result count is the bot's own (SEARCH_MAX_RESULTS, 5), so a run sees the body the bot sends. The one
// run so far (2026-12-03) was of the earlier version, which asked for 3.
export const CALLS = Object.freeze([
  Object.freeze({ id: 'zh_news', body: Object.freeze({ query: '最近一届夏季奥运会的举办城市', max_results: SEARCH_MAX_RESULTS }) }),
  Object.freeze({ id: 'en', body: Object.freeze({ query: 'latest stable Python release version', max_results: SEARCH_MAX_RESULTS }) }),
  Object.freeze({ id: 'few_results', body: Object.freeze({ query: 'qzxv7kjw9 plmtr4yq vbnh82zzk', max_results: SEARCH_MAX_RESULTS }) }),
]);

const round6 = (micros) => Number((micros / 1e6).toFixed(6));
const usdText = (micros) => `$${(micros / 1e6).toFixed(4)}`;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// --- the plan ---

export function buildPlan() {
  if (CALLS.length > MAX_CALLS) throw new Error('the plan holds more calls than MAX_CALLS');
  const calls = CALLS.map((c) => ({ id: c.id, body: { ...c.body }, worstMicros: PRICE_MICROS }));
  return { calls, totalWorstMicros: calls.length * PRICE_MICROS };
}

export function printPlan(plan, say) {
  say('Perplexity Search API probe plan. Each request is sent once and never retried.');
  say(`Host: ${PERPLEXITY_HOST}   Request: POST ${SEARCH_PATH}   Headers (names): ${HEADER_NAMES.join(', ')} (Bearer ${PROBE_KEY_NAME}, application/json)`);
  say('Request bodies, exactly as sent:');
  for (const c of plan.calls) say(`  ${c.id}: ${JSON.stringify(c.body)}`);
  say(`Bound: ${usdText(plan.totalWorstMicros)} = ${plan.calls.length} requests x ${usdText(PRICE_MICROS)}, the documented price per successful request. --max-usd below it refuses the run.`);
  say(`Counting: HTTP 200 counts ${usdText(PRICE_MICROS)}. A request that left and got anything else (another status, a timeout, a network error, an interrupt) also counts ${usdText(PRICE_MICROS)}, except HTTP ${NOT_BILLED_STATUS.join(', ')}: those are documented as not billed, so they are listed and counted at $0. The run stops on HTTP 401, 402, 403, 429, a network error or an interrupt. Timeout ${CALL_TIMEOUT_MS / 1000} s per request.`);
  say('Perplexity has no per-key or daily limit and no usage read. So this tool makes NO key-limit check and no /key request, and its count is local arithmetic that cannot be compared with the account.');
  say(`The only stop on the provider side is the prepaid balance of the project ${PROBE_KEY_NAME} belongs to. A separate probe Key does not isolate spend: every Key of that project draws on the same balance. The run needs --balance-attested: your statement that this project has a prepaid balance, auto-reload off, that you accept to lose. No program reads it.`);
  say(`Results: captures/${RESULT_FILE}, field names, counts, numbers and classifications only. No query, title, snippet, URL, host name, response id or Key.`);
}

// --- results: numbers and classifications only ---

const RESULT_KEYS = new Set([
  'at', 'kind', 'id', 'class', 'reason', 'billing', 'httpStatus', 'durationMs', 'worstUsd', 'countedUsd', 'queryBytes', 'maxResults',
  'bodyKeys', 'idPresent', 'serverTimePresent', 'resultsIsArray', 'resultCount', 'resultKeys', 'resultTypes', 'titleCount', 'urlCount',
  'snippetCount', 'dateCount', 'lastUpdatedCount', 'snippetCharsMin', 'snippetCharsMax', 'snippetCharsMean', 'snippetCharsTotal',
  'snippetBytesTotal', 'distinctHosts', 'usageLikeKeys', 'usageKeys', 'errorType', 'errorCode', 'errorKeys', 'planCalls', 'maxUsd',
  'balanceAttested', 'keyPreflight', 'stopReason', 'completed', 'sentCount', 'okCount', 'notBilledCount', 'reportedUsd',
  'countedAtWorstUsd', 'missingCount', 'totalUsd', 'capUsd', 'testMode',
]);
const SAFE_STRING = /^[A-Za-z0-9_.:/~+-]{1,64}$/;
const KEY_SHAPED = /^sk-|sk-or-|pplx-/i;
const safeText = (v) => typeof v === 'string' && SAFE_STRING.test(v) && !KEY_SHAPED.test(v);
const safeScalar = (v) => v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v)) || safeText(v);

// The last gate: a key outside the list, a string with a space or any non-ASCII text, or anything shaped like a
// provider key never reaches the file.
export function sanitizeResult(line) {
  const out = {};
  for (const [k, v] of Object.entries(line)) {
    if (!RESULT_KEYS.has(k)) continue;
    if (Array.isArray(v)) out[k] = v.filter(safeText).slice(0, 32);
    else if (safeScalar(v)) out[k] = v;
  }
  return out;
}

const scrub = (text, secrets) => secrets.reduce((acc, s) => acc.split(s).join('[hidden]'), text);

// Off Windows the file is 0600 and its folder 0700, as the other probes' results are.
export function resultWriter(path, secrets = []) {
  if (IS_WINDOWS) mkdirSync(dirname(path), { recursive: true });
  else mkdirPrivate(dirname(path));
  const append = IS_WINDOWS ? (text) => appendFileSync(path, text) : privateAppender(path);
  return (line) => append(`${scrub(JSON.stringify(sanitizeResult({ at: new Date().toISOString(), ...line })), secrets)}\n`);
}

const FIELD_NAME = /^[a-z][a-z0-9_]{0,40}$/;
const fieldNames = (o) => (isObj(o) ? Object.keys(o).filter((k) => FIELD_NAME.test(k)).slice(0, 32) : []);
const USAGE_LIKE = /usage|cost|price|bill|credit|charge|token|quota|balance/;
const typeName = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const filled = (v) => typeof v === 'string' && v.trim() !== '';

function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

// What a 200 answer looks like, as names and counts. The texts, URLs and host names stay in memory here and are
// dropped; hosts are only counted.
export function searchFacts(body) {
  const facts = { bodyKeys: fieldNames(body), idPresent: filled(body?.id), serverTimePresent: isObj(body) && 'server_time' in body,
    usageLikeKeys: fieldNames(body).filter((k) => USAGE_LIKE.test(k)), usageKeys: fieldNames(body?.usage), resultsIsArray: Array.isArray(body?.results) };
  if (!facts.resultsIsArray) return { ...facts, class: 'bad_body' };
  const results = body.results.filter(isObj);
  const keys = new Set();
  const types = new Set();
  for (const r of results) {
    for (const k of fieldNames(r)) {
      keys.add(k);
      if (RESULT_FIELDS.includes(k)) types.add(`${k}:${typeName(r[k])}`);
    }
  }
  const lengths = results.filter((r) => filled(r.snippet)).map((r) => [...r.snippet].length);
  const total = lengths.reduce((a, n) => a + n, 0);
  const hosts = new Set(results.map((r) => (typeof r.url === 'string' ? hostOf(r.url) : null)).filter(Boolean));
  const count = (name) => results.filter((r) => filled(r[name])).length;
  return {
    ...facts,
    class: body.results.length ? 'ok' : 'empty',
    resultCount: body.results.length,
    resultKeys: [...keys].slice(0, 32),
    resultTypes: [...types].slice(0, 32),
    titleCount: count('title'),
    urlCount: count('url'),
    snippetCount: lengths.length,
    dateCount: count('date'),
    lastUpdatedCount: count('last_updated'),
    snippetCharsMin: lengths.length ? Math.min(...lengths) : null,
    snippetCharsMax: lengths.length ? Math.max(...lengths) : null,
    snippetCharsMean: lengths.length ? Math.round(total / lengths.length) : null,
    snippetCharsTotal: total,
    snippetBytesTotal: results.reduce((a, r) => a + (filled(r.snippet) ? Buffer.byteLength(r.snippet, 'utf8') : 0), 0),
    distinctHosts: hosts.size,
  };
}

const ERROR_TYPE = /^[a-z_]{1,40}$/;
// An error answer: the status decides the class. Only two short scalars and field names are kept, never the message.
export function errorFacts(status, body) {
  const e = isObj(body?.error) ? body.error : null;
  return {
    class: status === 400 ? 'bad_request' : status === 401 ? 'key_rejected' : status === 402 ? 'credits' : status === 403 ? 'forbidden'
      : status === 429 ? 'rate_limited' : status >= 500 ? 'server_error' : 'http',
    errorType: typeof e?.type === 'string' && ERROR_TYPE.test(e.type) ? e.type : null,
    errorCode: Number.isInteger(e?.code) ? e.code : null,
    errorKeys: fieldNames(e),
    bodyKeys: fieldNames(body),
  };
}

// --- sending ---

// A body differing in anything from the plan, or carrying a field outside the list, is not sent.
export function presendRefusal(body, call) {
  if (!isObj(body) || Object.keys(body).some((k) => !BODY_KEYS.includes(k))) return 'body_field';
  if (!isDeepStrictEqual(body, call.body)) return 'body_changed';
  if (typeof body.query !== 'string' || body.query === '' || !Number.isInteger(body.max_results) || body.max_results < 1 || body.max_results > 5) return 'body_shape';
  if (!CALLS.some((c) => c.id === call.id && isDeepStrictEqual(c.body, body))) return 'body_not_fixed';
  return null;
}

// The only request this tool can make: POST <base>/search, no query string, redirects refused. A GET, /key or any
// other path throws before anything is sent.
export function searchOnlyFetch(baseUrl, fetchImpl) {
  const allowed = new URL(`${baseUrl}${SEARCH_PATH}`);
  return (url, init = {}) => {
    const u = new URL(url);
    if (u.origin !== allowed.origin || u.pathname !== allowed.pathname || u.search !== '' || u.hash !== '' || u.username !== '' || u.password !== '') {
      throw new Error('perplexity-probe: a request outside POST /search on the search host was refused');
    }
    if (init.method !== 'POST') throw new Error('perplexity-probe: only POST is allowed');
    return fetchImpl(u.href, { ...init, redirect: 'error' });
  };
}

const parseJson = (raw) => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

async function paidCall({ http, baseUrl, key, call, tracker, record, signal }) {
  const line = { kind: 'call', id: call.id, worstUsd: round6(call.worstMicros), queryBytes: Buffer.byteLength(call.body.query, 'utf8'), maxResults: call.body.max_results };
  const body = { ...call.body };
  const refusal = presendRefusal(body, call);
  if (refusal) {
    record({ ...line, class: 'not_sent', reason: refusal, countedUsd: 0 });
    return { line: { ...line, class: 'not_sent', countedUsd: 0 }, stop: refusal };
  }
  const started = Date.now();
  let status = null;
  let answer = null;
  try {
    const timeout = AbortSignal.timeout(CALL_TIMEOUT_MS);
    const res = await http(`${baseUrl}${SEARCH_PATH}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    status = res.status;
    answer = parseJson(await res.text());
  } catch (e) {
    // It may have left and been billed. Counted at its bound below, and not sent again. A status that did arrive
    // (the body was cut off) is kept.
    line.reason = signal?.aborted ? 'interrupted' : e?.name === 'TimeoutError' ? 'timeout' : 'network';
  }
  line.durationMs = Date.now() - started;
  line.httpStatus = status;
  let stop = null;
  if (status === 200 && !line.reason) {
    Object.assign(line, answer === null ? { class: 'bad_json' } : searchFacts(answer));
    line.billing = 'fixed_price';
    tracker.addReported(call.worstMicros);
    line.countedUsd = round6(call.worstMicros);
  } else if (status !== null && NOT_BILLED_STATUS.includes(status)) {
    Object.assign(line, errorFacts(status, answer));
    line.billing = 'documented_not_billed';
    line.countedUsd = 0;
  } else {
    if (status === null) line.class = line.reason;
    else if (line.reason) line.class = 'body_cut';
    else Object.assign(line, errorFacts(status, answer));
    line.billing = 'counted_at_bound';
    tracker.addMissing(call.worstMicros);
    line.countedUsd = round6(call.worstMicros);
  }
  if (line.reason) stop = line.reason;
  else if (STOP_STATUS.has(status)) stop = line.class;
  record(line);
  return { line, stop };
}

// --- the run ---

export async function runPerplexityProbe({ plan, baseUrl, key, maxUsd, resultPath, say, fetchImpl = globalThis.fetch, signal, testMode = false }) {
  const capMicros = Math.floor(maxUsd * 1e6 + 1e-6);
  if (plan.calls.length > MAX_CALLS) throw new Error('refused: the plan holds more calls than allowed');
  if (plan.totalWorstMicros > capMicros) throw new Error(`refused: the bound ${usdText(plan.totalWorstMicros)} is above --max-usd`);
  const http = searchOnlyFetch(baseUrl, fetchImpl);
  const tracker = createSpendTracker(capMicros);
  const record = resultWriter(resultPath, [key]);
  let stopReason = null;
  const stopWith = (reason) => {
    stopReason = reason;
    record({ kind: 'stop', stopReason: reason });
  };
  record({ kind: 'run_start', planCalls: plan.calls.length, worstUsd: round6(plan.totalWorstMicros), maxUsd, balanceAttested: true, keyPreflight: 'none', testMode });

  let sent = 0;
  let ok = 0;
  let notBilled = 0;
  for (const call of plan.calls) {
    if (signal?.aborted) {
      stopWith('interrupted');
      break;
    }
    if (sent >= MAX_CALLS || !tracker.canAfford(call.worstMicros)) {
      stopWith('cap');
      say(`Stopped before ${call.id}: it could pass the cap.`);
      break;
    }
    const { line, stop } = await paidCall({ http, baseUrl, key, call, tracker, record, signal });
    if (line.class !== 'not_sent') sent += 1;
    if (line.httpStatus === 200) ok += 1;
    if (line.billing === 'documented_not_billed') notBilled += 1;
    const how = line.billing === 'documented_not_billed' ? ' (documented as not billed)' : line.billing === 'counted_at_bound' ? ' (no HTTP 200, counted at its bound)' : '';
    say(`${call.id}: ${line.class}${line.httpStatus ? ` (HTTP ${line.httpStatus})` : ''}${line.resultCount === undefined ? '' : `, ${line.resultCount} results`}, counted $${line.countedUsd}${how}.`);
    if (stop) {
      stopWith(stop);
      say(`Stopped: ${stop}. Not retried.`);
      break;
    }
  }

  const totals = tracker.totals();
  record({ kind: 'summary', completed: stopReason === null, stopReason, sentCount: sent, okCount: ok, notBilledCount: notBilled, reportedUsd: round6(totals.reportedMicros),
    countedAtWorstUsd: round6(totals.countedAtWorstMicros), missingCount: totals.missingCount, totalUsd: round6(totals.totalMicros), capUsd: round6(capMicros) });
  say(stopReason ? `Run stopped: ${stopReason}.` : 'Run finished.');
  say(`Requests sent: ${sent}. Counted spend: ${usdText(totals.totalMicros)} (${totals.missingCount} counted at the bound without an HTTP 200, ${notBilled} documented as not billed), cap ${usdText(capMicros)}.`);
  say('This count is local arithmetic at the documented price. Perplexity offers no usage read, so it was not compared with the account: check the balance in the Perplexity console by hand.');
  say('Nothing was changed: config.json, versions.lock.json and .env were not written. Record the findings in DECISIONS.md by hand, as one sample.');
  return { stopReason, totals, sent };
}

// --- command line ---

const USAGE = `Usage: perplexity-probe [--approve --max-usd <dollars> --balance-attested]
Without --approve it prints the plan and exits. No request is made and .env is not read.
With --approve it reads ${PROBE_KEY_NAME} from .env. --balance-attested is your statement that the Key's Perplexity project has a prepaid balance, auto-reload off, that you accept to lose.`;

export function parseCli(argv) {
  const out = { approve: false, maxUsd: null, balanceAttested: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--approve') {
      out.approve = true;
    } else if (a === '--balance-attested') {
      out.balanceAttested = true;
    } else if (a === '--max-usd') {
      i += 1;
      if (!/^\d+(\.\d+)?$/.test(argv[i] ?? '') || Number(argv[i]) <= 0) return { error: '--max-usd needs a positive number of dollars.' };
      out.maxUsd = Number(argv[i]);
    } else {
      return { error: 'Unknown argument. This tool takes no free text.' };
    }
  }
  return out;
}

// In test mode the base must be a loopback mock. Outside it the address is fixed, and the override is refused.
export function resolveEndpoint(env) {
  const testMode = Boolean(env.CLO_TEST_ROOT);
  const base = env[TEST_BASE_NAME];
  if (!testMode) {
    if (base) throw new Error(`${TEST_BASE_NAME} is only allowed in test mode.`);
    return { baseUrl: PERPLEXITY_HOST, testMode };
  }
  let plain = false;
  try {
    const u = new URL(base);
    plain = u.protocol === 'http:' && u.pathname === '/' && u.search === '' && u.hash === '' && u.username === '' && u.password === '' && !base.endsWith('/');
  } catch {
    plain = false;
  }
  if (!base || !isLoopback(base) || !plain) throw new Error(`Test mode needs a loopback ${TEST_BASE_NAME} (http, host and port only).`);
  return { baseUrl: base, testMode };
}

export async function main(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr, fetchImpl = globalThis.fetch } = {}) {
  let secrets = [];
  const say = (text = '') => stdout.write(`${scrub(String(text), secrets)}\n`);
  const fail = (text) => stderr.write(`${scrub(String(text), secrets)}\n`);
  const cli = parseCli(argv);
  if (cli.error) {
    fail(`${cli.error}\n${USAGE}`);
    return 2;
  }
  const paths = resolvePaths(env);
  const plan = buildPlan();
  printPlan(plan, say);
  say('');
  if (!cli.approve) {
    say('Not approved, so no request was made and .env was not read. Run with --approve --max-usd <dollars> --balance-attested after the user has agreed to spend.');
    return 0;
  }
  if (cli.maxUsd === null) {
    fail('--approve needs an explicit --max-usd.');
    return 2;
  }
  if (plan.totalWorstMicros > Math.floor(cli.maxUsd * 1e6 + 1e-6)) {
    fail(`Refused: the bound ${usdText(plan.totalWorstMicros)} is above --max-usd $${cli.maxUsd}. Nothing was sent and .env was not read.`);
    return 2;
  }
  if (!cli.balanceAttested) {
    fail('Refused: Perplexity has no per-key or daily limit and no usage read, so the prepaid balance of the Key\'s project (auto-reload off) is the only stop on the provider side. Set it up, then attest it with --balance-attested. Nothing was sent and .env was not read.');
    return 2;
  }
  const proxies = Object.keys(env).filter((k) => /proxy/i.test(k));
  if (proxies.length) {
    fail(`Refused: proxy variables are set (${proxies.join(', ')}). This project does not use a proxy.`);
    return 2;
  }
  let endpoint;
  try {
    endpoint = resolveEndpoint(env);
  } catch (e) {
    fail(e.message);
    return 2;
  }
  // The one read of .env, and only this name comes back.
  const key = parseEnvFile(paths.envFile, [PROBE_KEY_NAME])[PROBE_KEY_NAME];
  if (!key) {
    fail(`${PROBE_KEY_NAME} is empty in .env. This probe does not use the chat or a search Key. Create a Perplexity API Key for it and put it in .env as ${PROBE_KEY_NAME}. Every Key of the same Perplexity project spends the same balance.`);
    return 2;
  }
  secrets = [key];
  const ac = new AbortController();
  const stopWatching = watchStopSignals(ac);
  try {
    const out = await runPerplexityProbe({ plan, baseUrl: endpoint.baseUrl, key, maxUsd: cli.maxUsd, resultPath: join(paths.root, 'captures', RESULT_FILE), say, fetchImpl, signal: ac.signal, testMode: endpoint.testMode });
    return out.stopReason ? 1 : 0;
  } catch (e) {
    fail(`Stopped: ${e.message}`);
    return 1;
  } finally {
    stopWatching();
  }
}

if (IS_WINDOWS ? resolve(process.argv[1] ?? '').toLowerCase() === SELF.toLowerCase() : isEntryPath(process.argv[1], import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
