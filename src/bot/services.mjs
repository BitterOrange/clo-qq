// The durable services of the own runtime, one set per process, built from effective.json. No host import.
// The main reply and the judging model share one chat client, for the provider the effective file names when the
// services open; the turn runner hands its text to the exit.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createEffectiveReader, resolvePaths } from '../clo-plugin/lib/core/config.js';
import { loadPolicy } from '../clo-plugin/lib/core/contentPolicy.js';
import { createDecider } from '../clo-plugin/lib/core/decision.js';
import { createLedger } from '../clo-plugin/lib/core/ledger.js';
import { createLog } from '../clo-plugin/lib/core/log.js';
import { createPriceScheduler } from '../clo-plugin/lib/core/priceFetch.js';
import { createPricedReader } from '../clo-plugin/lib/core/prices.js';
import { adapterFor } from '../clo-plugin/lib/core/providers/index.js';
import { createChatClient } from '../clo-plugin/lib/core/providers/modelChat.js';
import { createPerplexitySearchAdapter } from '../clo-plugin/lib/core/providers/perplexitySearchAdapter.js';
import { createSearchAdapter } from '../clo-plugin/lib/core/providers/searchAdapter.js';
import {
  SEARCH_CAP_CODES, SEARCH_CHILD_KEY, SEARCH_KEY_TAG, SEARCH_PERPLEXITY, searchCapControlKey, searchCapsOf, searchOfEffective,
  searchRulesRecorded, searchStartCheck,
} from '../clo-plugin/lib/core/providers/searchRegistry.js';
import {
  CHILD_KEY, hardCapControlKey, hardCapPauseKey, LIVE_CODES, liveStartCheck, providerOfEffective, providerRulesRecorded,
} from '../clo-plugin/lib/core/providers/registry.js';
import { fetchImages, IMAGE_MAX_BYTES } from '../clo-plugin/lib/channels/qq/imageFetch.js';
import { createSearchStep } from '../clo-plugin/lib/core/search.js';
import { openStore } from '../clo-plugin/lib/core/store.js';
import { createTurnRunner } from '../clo-plugin/lib/core/turn.js';

// clo start passes the active kind's Key under that kind's child name (OPENROUTER_API_KEY for OpenRouter, the
// name the removed OpenClaw Gateway read). Every caller names the kind it runs on: without it this reads the
// OpenRouter name, which an Anthropic run does not have.
export const keyOf = (env, kind = 'openrouter') => (typeof kind === 'string' && Object.hasOwn(CHILD_KEY, kind) ? env[CHILD_KEY[kind]] || null : null);

/** Every secret this process holds. The exit refuses text that contains one. The search Key too, when it was given. */
export function liveSecrets(env) {
  return [env.CLO_QQ_APP_SECRET, env.OPENROUTER_API_KEY, env.CLO_PROVIDER_API_KEY, env[SEARCH_CHILD_KEY]].filter(Boolean);
}

/**
 * The search block the process may still act on: the effective file's, only while it names the search provider the
 * services opened with. opened undefined means the caller did not pin one (a read-only question about the file as it
 * is now). Null with search off, an unreadable file, or another provider.
 */
function searchNow(getEffective, opened) {
  try {
    const search = searchOfEffective(getEffective());
    if (!search) return null;
    return opened === undefined || search.provider === opened ? search : null;
  } catch {
    return null;
  }
}

/**
 * The search Key, only while the effective file has search on (own runtime, a known provider) and only when it is not
 * the chat Key: a search spend on the chat Key would read as the chat Key's unexplained residual. clo start refuses
 * the same Key already; this holds for a process started any other way.
 * And only for the provider it was handed over for: clo start names that provider beside the Key (CLO_SEARCH_KEY_PROVIDER),
 * and the Key is given out only while that name, the provider the services opened with and the provider the file names
 * now are one and the same. So an OpenRouter Key never goes to Perplexity's host, or the other way round, after the
 * file changes under a running process. A Key with no name beside it is given to nobody. Null otherwise.
 */
export function searchKeyOf(env, getEffective, opened) {
  const key = env[SEARCH_CHILD_KEY];
  if (typeof key !== 'string' || key === '') return null;
  if (key === env.OPENROUTER_API_KEY || key === env.CLO_PROVIDER_API_KEY) return null;
  const search = searchNow(getEffective, opened);
  return search && env[SEARCH_KEY_TAG] === search.provider ? key : null;
}

/**
 * Where a search request may go: the search block's own base, whatever the chat provider is (decision D5: with an
 * Anthropic chat provider, search still goes to its own provider on its own Key). Null with search off, or once the
 * file names another search provider than the one the services opened with.
 */
export function searchBaseOf(getEffective, opened) {
  const base = searchNow(getEffective, opened)?.baseUrl;
  return typeof base === 'string' && base !== '' ? base : null;
}

/** The adapter of the search provider the services open with. One per provider, fixed here. */
export function searchAdapterFor(search) {
  const make = search?.provider === SEARCH_PERPLEXITY ? createPerplexitySearchAdapter : createSearchAdapter;
  return make({ resultMaxChars: search?.resultMaxChars });
}

/**
 * The search start check again, at the last point before the search Key leaves this process: true when it may be used
 * now. A provider whose cap is its Key's own limit needs nothing more. On a provider whose cap is the owner's
 * attestation, unless the file reads dry-run (where the gate searches nothing), the check runs as in live mode on the
 * file as it is now and on the Key held: the ack still a prepaid balance with auto-reload off, bound to this very Key,
 * and the rules recorded for that provider. A failure pauses search under that provider's cap pause and gives no Key:
 * the turn is answered without a search. Any failure to read says no.
 */
export function searchKeyUseAllowed({ getEffective, store, ledger, key, opened, rulesRecorded = searchRulesRecorded }) {
  try {
    const eff = getEffective();
    const search = searchOfEffective(eff);
    if (!search || (opened !== undefined && search.provider !== opened)) return false;
    if (searchCapsOf(search.provider)?.hardCap !== 'attested') return true;
    if (eff.mode === 'dry-run') return true;
    const check = searchStartCheck({
      search, mode: 'live', ack: search.hardCap ?? null,
      control: store.getControl(searchCapControlKey(search.provider)),
      keyFp: key ? store.key(key) : null,
      rulesRecorded,
    });
    if (check.ok) return true;
    if (Object.values(SEARCH_CAP_CODES).includes(check.code)) ledger?.pauseSearchCap(search.provider, check.code, 'request');
    return false;
  } catch {
    return false;
  }
}

/**
 * Where this process may send a request for kind: the base URL of the provider the effective file names now, or null
 * when the file is unreadable, names no provider or names another kind. So a Key never goes to another provider, or to
 * a default address, after the file changes under a running process.
 */
export function providerBaseOf(getEffective, kind) {
  const eff = getEffective();
  if (!eff) return null;
  const p = providerOfEffective(eff);
  if (!p || p.kind !== kind) return null;
  // The implicit OpenRouter entry sends where it always did, to openrouter.baseUrl, and to no default when that is unset.
  const base = p.implicit ? eff.openrouter?.baseUrl : p.baseUrl;
  return typeof base === 'string' && base !== '' ? base : null;
}

// The provider's answer as the runner judged it. The gate counts the streak from the result of a turn that started,
// so the runner reports to this recorder instead of the ledger, and nothing is counted twice.
function providerRecorder() {
  let noted = null;
  return {
    sink: {
      noteProviderOk() {
        noted = { ok: true };
      },
      noteProviderError({ httpStatus = null, limitSource = null } = {}) {
        noted = { ok: false, httpStatus, limitSource };
      },
    },
    get: () => noted,
  };
}

/**
 * The start check again, at the last point before a Key leaves this process: true when the Key may be used now.
 * A kind whose spend rests on the Key's own limit and whose rules are recorded (OpenRouter) needs nothing more. On any
 * other kind, unless the file reads dry-run (where the gate sends nothing), the check runs as in live mode on the file
 * as it is now and on the Key held. So a file edited to live while the process runs, or a start check that saw no
 * live file, cannot carry paid work past an unattested cap or an unrecorded rule (docs/provider-contract.md 11.3).
 * A failure pauses paid work under the hard-cap pause, as the start check does. Any failure to read says no.
 */
export function keyUseAllowed({ getEffective, store, ledger, provider, key }) {
  if (!provider) return false;
  if (provider.caps?.hardCap !== 'attested' && providerRulesRecorded(provider.kind)) return true;
  try {
    const eff = getEffective();
    if (!eff) return false;
    if (eff.mode === 'dry-run') return true;
    const check = liveStartCheck({
      provider,
      mode: 'live',
      ack: eff.apiProvider?.hardCap ?? null,
      control: store.getControl(hardCapControlKey(provider.kind)),
      keyFp: key ? store.key(key) : null,
    });
    if (check.ok) return true;
    if (check.code === LIVE_CODES.hardCap || check.code === LIVE_CODES.providerRules) ledger?.pauseHardCap(provider.kind, 'request', check.code);
    return false;
  } catch {
    return false;
  }
}

/**
 * Before the client's one retry of a request that never left: the turn may go on only while the bot is live and
 * nothing it belongs to is paused. The one turn the ledger let past provider_fail as its trial may retry in that pause;
 * a search call names no turn, so it never may. Any failure to read says no. When this says yes, the retry still needs
 * a hold of its own: the gate's reserveRetry for a turn, the ledger's claimSearchRetry for a search call.
 */
export function retryAllowed({ getEffective, store, ledger = null }, turn) {
  try {
    const eff = getEffective();
    if (!eff || eff.mode !== 'live' || eff.qq?.enabled !== true) return false;
    const p = store.pauseState(turn?.groupKey ?? null);
    if (p.global || p.group || p.terminal) return false;
    if (p.paid && ledger?.paidTrial?.(turn?.eventKey) !== true) return false;
    // The hard-cap pause of the kind spending now, which lives beside paid_paused.
    const prov = providerOfEffective(eff);
    return Boolean(prov) && store.getControl(hardCapPauseKey(prov.kind)) === null;
  } catch {
    return false;
  }
}

/**
 * The own runtime's dispatchTurn: the turn runner with the alerts, the retry check and the provider verdict wired in.
 * A started turn the runner judged a provider failure carries { info: { status, limitSource } } for the gate, which
 * counts the streak and pauses on a Key or credit limit. A turn that did not start is not counted by the gate, so a
 * failure the runner still blames on the provider (a connection that keeps failing) is counted here.
 */
export function createOwnDispatch({ makeRunner, client, getEffective, readSystemPrompt, getExit, log, now, store, ledger, policy = null, secrets = () => [] }) {
  // A check that fails counts as a hit, as in the exit.
  const checkName = (name) => {
    try {
      return !policy || (policy.check(name).hit === false && policy.checkLeak(name, { secrets: secrets() }).hit === false);
    } catch {
      return false;
    }
  };
  const addAlert = (kind, detail) => store.addAlert(kind, detail);
  const beforeRetry = (turn) => retryAllowed({ getEffective, store, ledger }, turn);
  return async function dispatchTurn(turn, opts) {
    const verdict = providerRecorder();
    const runner = makeRunner({ client, getEffective, readSystemPrompt, getExit, log, now, ledger: verdict.sink, addAlert, beforeRetry, checkName });
    const result = await runner(turn, opts);
    const noted = verdict.get();
    if (!noted || noted.ok || !result || typeof result !== 'object') return result;
    if (result.started === false) {
      try {
        ledger.noteProviderError({ httpStatus: noted.httpStatus, limitSource: noted.limitSource });
      } catch {
        log('ledger_error', { reason: 'provider_error' });
      }
      return result;
    }
    return { ...result, info: result.info ?? { status: noted.httpStatus, limitSource: noted.limitSource } };
  };
}

// The hand-entered Anthropic price book of this install's versions.lock.json, for the fetcher's bounds; null when
// unreadable. The file's place comes from effective.json (clo apply renders it): this process's HOME is a folder of
// its own, so in the xdg layout it cannot find the configuration directory itself. An effective.json without the
// field is an older one of the plain layout, where the file is at the root.
export function handBookOf(env, effective) {
  try {
    const rendered = effective?.paths?.versionsLock;
    const file = typeof rendered === 'string' && rendered ? rendered : resolvePaths(env).versionsLock;
    const book = JSON.parse(readFileSync(file, 'utf8'))?.models?.priceBooks?.anthropic?.models;
    return book && typeof book === 'object' ? book : null;
  } catch {
    return null;
  }
}

/**
 * Opens the services, or throws before anything is open when effective.json is missing or invalid.
 * The provider is the one effective.json names now; a later change to it reaches no request (providerBaseOf), and
 * the process must be restarted to use another. With no provider named, nothing is ever sent.
 * factories replaces the client and turn-runner constructors, for tests only.
 */
export function openBotServices(effectivePath, { env = process.env, fetch = globalThis.fetch, now = Date.now, factories = {} } = {}) {
  if (!effectivePath) throw new Error('effective path is not set');
  const readEffective = createEffectiveReader(effectivePath);
  const eff = readEffective();
  if (!eff) throw new Error('effective config is missing or invalid');
  const cp = eff.contentPolicy;
  const policy = loadPolicy({ policyFile: cp.policyFile, sha256: cp.sha256, rulesFile: cp.rulesFile, crisisFile: cp.crisisFile, localRulesFile: cp.localRulesFile });
  const runGen = randomUUID();
  const log = createLog(eff.paths.eventLog, { gen: runGen.slice(0, 8) });
  const store = openStore(eff.paths.db, { runGen });
  // Everything that counts money reads the file with the fetched Anthropic prices laid over the locked ones (prices.js).
  // The price fetcher itself reads the file as written.
  const getEffective = createPricedReader(readEffective, store, log);
  const provider = providerOfEffective(eff);
  const kind = provider?.kind ?? null;
  // The Key of the kind opened with, and only while the file still names that kind: the ledger's Key read and the
  // decider both go through this too. On a kind whose cap is attested it is also the start check again (keyUseAllowed).
  let ledger;
  const getKey = () => {
    if (kind === null || providerBaseOf(getEffective, kind) === null) return null;
    const key = keyOf(env, kind);
    return key !== null && keyUseAllowed({ getEffective, store, ledger, provider, key }) ? key : null;
  };
  const getBaseUrl = () => (kind === null ? null : providerBaseOf(getEffective, kind));
  // With no provider there is no adapter to pick. The OpenRouter one stands in, under a Key that is always null.
  const adapter = adapterFor(kind ?? 'openrouter');
  const makeClient = factories.createChatClient ?? createChatClient;
  const makeRunner = factories.createTurnRunner ?? createTurnRunner;
  // Search has a client of its own, on the same send loop, with its own Key and base. Its provider, and with it the
  // adapter and the adapter's text cut, is fixed when the services open, as the chat provider is: a file that names
  // another search provider later gets no Key and no base from this process.
  const searchProvider = searchOfEffective(eff)?.provider ?? null;
  // Only a test replaces this (factories): whether live with search is recorded as allowed for a provider.
  const searchRules = factories.searchRulesRecorded ?? searchRulesRecorded;
  const getSearchKey = () => searchKeyOf(env, getEffective, searchProvider);
  const getSearchBaseUrl = () => searchBaseOf(getEffective, searchProvider);
  // The client's own getter is the start check again; the ledger keeps the plain one, which it only fingerprints and,
  // on a provider whose Key can be read, reads the Key with.
  const getSearchKeyToSend = () => {
    const key = getSearchKey();
    return key !== null && searchKeyUseAllowed({ getEffective, store, ledger, key, opened: searchProvider, rulesRecorded: searchRules }) ? key : null;
  };
  try {
    ledger = createLedger({ store, getEffective, fetch, getKey, getSearchKey, log, now, searchRules });
    const searchClient = makeClient({
      adapter: searchAdapterFor(searchOfEffective(eff)), fetch, getKey: getSearchKeyToSend, getBaseUrl: getSearchBaseUrl, log, now,
    });
    const client = makeClient({ adapter, fetch, getKey, getBaseUrl, log, now });
    // The gate's search step. A connect retry asks what a turn's retry asks, and that search is not paused.
    const searchStep = createSearchStep({
      client: searchClient, ledger, policy, getEffective, log, now,
      secrets: () => liveSecrets(env),
      beforeRetry: (groupKey) => retryAllowed({ getEffective, store }, { groupKey }) && ledger.searchPaused() === null,
    });
    const decide = createDecider({ fetch, client, getKey, getEffective, log, now });
    // Read at each turn, so the bytes the runner checks are the bytes on disk now. Missing reads as null.
    const readSystemPrompt = () => {
      const file = getEffective()?.paths?.systemPromptFile;
      if (!file) return null;
      try {
        return readFileSync(file, 'utf8');
      } catch {
        return null;
      }
    };
    // The Anthropic price fetcher (priceFetch.js): its own schedule, GET only, no Key. Off on any other kind.
    const testMode = Boolean(env.CLO_TEST_ROOT);
    // The pictures of a message in a group that reads them (imageFetch.js): GET only, no Key and no QQ token.
    const readImages = (images, { signal, deadlineAt, eventKey }) => fetchImages(images, {
      fetch, hosts: getEffective()?.images?.hosts ?? [], maxBytes: IMAGE_MAX_BYTES[kind] ?? IMAGE_MAX_BYTES.openrouter, signal, deadlineAt, now, testMode, log, eventKey,
    });
    const prices = (factories.createPriceScheduler ?? createPriceScheduler)({
      store, fetch, getEffective: readEffective, now, log, testMode, handBook: () => handBookOf(env, readEffective()),
    });
    prices.start();
    let closed = false;
    return {
      effectivePath, store, ledger, policy, getEffective, decide, log, runGen, client, getKey, readSystemPrompt, provider, searchClient, getSearchKey, searchStep,
      searchProvider, searchRules, prices, readImages,
      secrets: () => liveSecrets(env),
      /** The dispatchTurn the gate calls. getExit returns the exit once the connection has made it. */
      createDispatch(getExit) {
        return createOwnDispatch({ makeRunner, client, getEffective, readSystemPrompt, getExit, log, now, store, ledger, policy, secrets: () => liveSecrets(env) });
      },
      close() {
        if (closed) return;
        closed = true;
        try {
          prices.stop();
          ledger.stopTimers();
        } finally {
          store.close();
        }
      },
    };
  } catch (err) {
    ledger?.stopTimers();
    store.close();
    throw err;
  }
}
