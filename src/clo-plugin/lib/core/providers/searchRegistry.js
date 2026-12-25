// The web search this build knows: pure, frozen data and readers. No I/O, no config import.
// docs/search-contract.md is the contract. The gate calls the one search provider
// config.json names, directly, with that provider's own Key, before the primary model, and the primary model still
// gets no tools. Two providers work that way: OpenRouter's Sonar (a model that answers with sources) and Perplexity's
// Search API (ranked results, no model on their side). The third, anthropic-web-search, is different: no gate call and
// no Key of its own. On a direct Anthropic chat provider the primary model's own request carries Anthropic's server-side
// web_search tool, and the model decides whether to search (user's decision, 2026-12-20). Never two at once, and no
// failover between them.

// searchProvider in config.json. 'none' is the default.
export const SEARCH_OFF = 'none';
export const SEARCH_SONAR = 'openrouter-sonar';
export const SEARCH_PERPLEXITY = 'perplexity-search';
export const SEARCH_INLINE = 'anthropic-web-search';
export const SEARCH_PROVIDERS = Object.freeze([SEARCH_OFF, SEARCH_SONAR, SEARCH_PERPLEXITY, SEARCH_INLINE]);
// The one model each search provider calls. Not configurable: a different model is a model change. The Search API
// calls no model, so it has no entry.
export const SEARCH_MODEL = Object.freeze({ [SEARCH_SONAR]: 'perplexity/sonar-pro' });
// What each provider's lock and its reservation rows are named by. For Sonar it is the model id; the Search API has no
// model, so its rows carry this fixed name, which is also how the ledger tells the two providers' rows apart.
export const SEARCH_LOCK_ID = Object.freeze({ [SEARCH_SONAR]: 'perplexity/sonar-pro', [SEARCH_PERPLEXITY]: 'perplexity-search-api', [SEARCH_INLINE]: 'anthropic-web-search' });
// Where a provider is sent when config.json gives no base of its own. Sonar has none here: it goes to the OpenRouter
// base the chat side uses. The Search API never falls back to that one.
export const SEARCH_DEFAULT_BASE = Object.freeze({ [SEARCH_PERPLEXITY]: 'https://api.perplexity.ai' });
// How many results one Search API request asks for. Fixed: it is in the request body, and the body is pinned.
export const SEARCH_MAX_RESULTS = 5;
// keyReadable: the Key's day figure and limit can be read with the Key itself (OpenRouter /key).
// hardCap: what stops spend on the provider's side. 'key_daily_limit' is read from the Key; 'attested' rests on the
//   owner's `clo ack search-cap`, a prepaid balance with auto-reload off, which no program read can check.
//   'chat' is the chat provider's own cap: the search is billed on the chat Key, so the hard cap the owner declared for
//   the Anthropic workspace (clo ack hard-cap) covers it, and nothing else is declared.
// billing: 'usage' settles at the reported cost or the tokens; 'per_request' at one fixed price per handled request;
//   'inline' at the locked fee per search the chat response reports, the result tokens being part of the reply's own.
// inline: the search runs inside the primary turn (no search client, no search Key, no gate call).
// chatKind: the chat provider kind the search provider needs; null for any.
export const SEARCH_CAPS = Object.freeze({
  [SEARCH_SONAR]: Object.freeze({ keyReadable: true, hardCap: 'key_daily_limit', billing: 'usage', inline: false, chatKind: null }),
  [SEARCH_PERPLEXITY]: Object.freeze({ keyReadable: false, hardCap: 'attested', billing: 'per_request', inline: false, chatKind: null }),
  [SEARCH_INLINE]: Object.freeze({ keyReadable: false, hardCap: 'chat', billing: 'inline', inline: true, chatKind: 'anthropic' }),
});
export const searchCapsOf = (provider) => SEARCH_CAPS[provider] ?? null;
// Whether a provider searches inside the primary turn (anthropic-web-search).
export const searchInline = (provider) => searchCapsOf(provider)?.inline === true;
// Whether a provider is billed at a fixed fee per search, taken from a hand-entered price book (no model of its own).
export const searchFeeBilled = (provider) => ['per_request', 'inline'].includes(searchCapsOf(provider)?.billing);

// The .env name of each provider's search Key, and the one name the Key in use has in the bot's environment.
// Only the Key of the provider config.json names is handed over, with the tag beside it
// naming that provider, so a Key is never sent to the other provider's host after the file changes.
export const SEARCH_KEY_ENV = 'CLO_SEARCH_API_KEY';
export const SEARCH_KEY_ENVS = Object.freeze({ [SEARCH_SONAR]: SEARCH_KEY_ENV, [SEARCH_PERPLEXITY]: 'CLO_SEARCH_PERPLEXITY_API_KEY' });
export const SEARCH_CHILD_KEY = 'CLO_SEARCH_KEY';
export const SEARCH_KEY_TAG = 'CLO_SEARCH_KEY_PROVIDER';
// The paid probes' own Keys. Never passed to the bot.
export const SEARCH_PROBE_KEY_ENV = Object.freeze({ [SEARCH_PERPLEXITY]: 'CLO_TEST_PERPLEXITY_API_KEY' });

// CLAUDE.md section 6: at most 2 calls per answer. Config may lower that, never raise it. A day's calls have no ceiling:
// config.json's search.perDay decides, 20 when not written (user's decision, 2026-12-21; it was 10, and 20 on
// anthropic-web-search). The budget's search line and each provider's own hard cap still bound what they cost. The other
// ceilings bound what one call can cost and how long it can hold a reply back.
export const SEARCH_CEILINGS = Object.freeze({ perAnswer: 2, perDay: Infinity, maxTokens: 1000, resultMaxChars: 3000, queryMaxChars: 80, searchMs: 30000 });
export const SEARCH_DEFAULTS = Object.freeze({ perAnswer: 2, perDay: 20, maxTokens: 600, resultMaxChars: 1500, queryMaxChars: 80, searchMs: 20000 });
// anthropic-web-search: 5 per answer, ceiling and default (user's decision, 2026-12-21: with dynamic filtering the
// model's code may send several searches at once, and at 2 a question on several stock indices failed). The other
// providers keep 2.
const OWN_CEILINGS = Object.freeze({ [SEARCH_INLINE]: Object.freeze({ perAnswer: 5 }) });
const ownOf = (provider, field) => (Object.hasOwn(OWN_CEILINGS, provider) && Object.hasOwn(OWN_CEILINGS[provider], field) ? OWN_CEILINGS[provider][field] : null);
export const searchCeilingOf = (provider, field) => ownOf(provider, field) ?? SEARCH_CEILINGS[field];
export const searchDefaultOf = (provider, field) => ownOf(provider, field) ?? SEARCH_DEFAULTS[field];
// anthropic-web-search: the tool sent, and the input tokens one search's results are held at. Results count as input
// tokens and nothing caps them on Anthropic's side, so this is a guess (dev choice, 2026-12-20): a turn whose input
// comes out above its holds settles at what it cost and alerts (search_cost_above_hold), and only the owner lifts that.
export const SEARCH_INLINE_TOOL = 'web_search_20260318';
export const SEARCH_INLINE_RESULT_TOKENS = 20000;
// The fields the optional search block of config.json may hold. Each is a positive integer up to its ceiling, except
// baseUrl, which only test mode may set, on loopback.
export const SEARCH_BLOCK_LIMITS = Object.freeze(['perAnswer', 'perDay', 'maxTokens', 'resultMaxChars', 'queryMaxChars']);
export const SEARCH_BLOCK_FIELDS = Object.freeze([...SEARCH_BLOCK_LIMITS, 'baseUrl']);

// Whether the project's recorded rules allow live with search on, per provider. openrouter-sonar: true since
// 2026-12-02: the paid probe ran once against the real Sonar API and the user then allowed live with search on
// (DECISIONS.md, "用户定的（2026-12-02，搜索）"; docs/search-contract.md section 9 says what that one sample did and did
// not show). perplexity-search: true since 2026-12-05: its probe ran once (2026-12-03, one sample) and the user then
// allowed live with it (DECISIONS.md, "用户定的（2026-12-05，perplexity-search 可以 live）"). The bot itself has used it once,
// in the test group on 2026-12-09 (one sample), not in a real group; every other live check for it (search_hard_cap, search_key,
// search_lock, search_process_key, D3, notices) still applies. A provider added later starts at false: while its
// value is false, search on it can be turned on in dry-run and offline only, and `clo mode live` refuses
// (search_rules); tests exercise that side through an injected value, never through the environment.
// anthropic-web-search: true since 2026-12-20, set during the build and confirmed by the user the same day ("保留这几项"),
// with no paid probe first. Offline tests only.
export const SEARCH_RULES_RECORDED = Object.freeze({ [SEARCH_SONAR]: true, [SEARCH_PERPLEXITY]: true, [SEARCH_INLINE]: true });
export const searchRulesRecorded = (provider = SEARCH_SONAR) => Object.hasOwn(SEARCH_RULES_RECORDED, provider) && SEARCH_RULES_RECORDED[provider] === true;

// clo.db controls. The first is written only by `clo search enable` and `clo search disable`: the search provider the
// install runs with, so a hand edit of searchProvider (and acks.search with it) is refused by apply and start, the way
// active_provider guards the chat provider. The second is the salted hash of the search Key the running bot holds, or
// 'none', written at each start, so `clo mode live` can tell it is the Key in .env.
export const SEARCH_ENABLED_CONTROL = 'search_enabled';
export const SEARCH_KEY_CONTROL = 'search_key';
// The search provider whose pause, last read and streak clo.db holds now. Written when the provider changes, so a
// later `clo search enable` of another provider knows the old one's state has to go. Unset reads as openrouter-sonar,
// the only provider there was before this control.
export const SEARCH_LAST_PROVIDER = 'search_last_provider';
export const searchLastProviderOf = (value) => (typeof value === 'string' && Object.hasOwn(SEARCH_CAPS, value) ? value : SEARCH_SONAR);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const nonEmpty = (v) => typeof v === 'string' && v !== '';

// config.json: the search provider it names. A missing field reads as off.
export const searchProviderOf = (cfg) => cfg?.searchProvider ?? SEARCH_OFF;
// config.json: whether search is turned on globally. Per-group switches count only when this is true.
export const searchOnInConfig = (cfg) => searchProviderOf(cfg) !== SEARCH_OFF;
// effective.json: the search block is written only when search is on, so its presence is the switch.
export const searchOfEffective = (e) => (isObj(e?.search) && SEARCH_PROVIDERS.includes(e.search.provider) && e.search.provider !== SEARCH_OFF ? e.search : null);
// effective.json: whether this group may search. Both switches, and the group's own defaults to off.
export const groupSearchOn = (e, groupId) => searchOfEffective(e) !== null && e?.qq?.groups?.[groupId]?.search === true;

// ---- Money (docs/search-contract.md section 7) ----

// What a search reservation's provider column holds. It is neither 'openrouter' nor NULL, so a search row never explains
// the chat Key's reading, and the chat side's reconciliation never settles one.
export const SEARCH_ROW_PROVIDER = 'search';
// The tier and category of a search reservation.
export const SEARCH_TIER = 'search';
// Where versions.lock.json keeps each search provider's lock: models.locks.<key>, beside the chat kinds' locks.
export const SEARCH_LOCK_KEY = 'search';
export const SEARCH_LOCK_KEYS = Object.freeze({ [SEARCH_SONAR]: SEARCH_LOCK_KEY, [SEARCH_PERPLEXITY]: 'searchPerplexity', [SEARCH_INLINE]: 'searchAnthropic' });
// The prompt tokens one search call is held at. What we send is a fixed instruction and one query of at most 80 code
// points, a few hundred tokens; the rest is room for retrieved content, in case Sonar counts it as prompt tokens
// (unverified). A settlement above the hold pauses search (cost_above_hold), so a wrong guess shows.
export const SEARCH_HOLD_INPUT_TOKENS = 4000;

// The control that pauses search alone. Chat never reads it; paid_paused still stops search too.
export const SEARCH_PAUSE_KEY = 'search_paused';
// Why search is paused, and how each one ends:
//   fail             3 failures in a row; one trial after the wait, a success lifts it, the owner can lift it
//   key_limit        the search Key's limit or credits (402); a Key read with room left lifts it
//   residual         the search Key's day figure above what the local search rows explain, twice; a clean read lifts it
//   key_read_failed  the search Key could not be read (at start, or twice in a row); a clean read lifts it
//   cost_above_hold  a call settled above its hold: the hold is wrong; only the owner lifts it
//   credits          a provider whose Key cannot be read answered 402: the prepaid balance is out; only the owner lifts it
//   key_rejected     a provider whose Key cannot be read answered 401 or 403; only the owner lifts it
//   query_flagged    an inline search's query held an id of QQ's, a secret or QQ's mention markup (up to v1.0.1-rc10
//                    any @, a URL, a speaker code, long digits or a member's name too); only the owner lifts it
// The last two admit no trial: nothing but a person can top up or replace a Key, and each try is counted as billed.
// A lower rank never replaces a higher one; an equal rank replaces.
export const SEARCH_PAUSE_RANK = Object.freeze({ cost_above_hold: 3, credits: 3, key_rejected: 3, query_flagged: 3, key_limit: 2, residual: 2, key_read_failed: 1, fail: 1 });
export const SEARCH_PAUSE_REASONS = Object.freeze(Object.keys(SEARCH_PAUSE_RANK));
export const SEARCH_OWNER_CLEARS = Object.freeze(['cost_above_hold', 'fail', 'credits', 'key_rejected', 'query_flagged']);
export const searchPauseRank = (reason) => SEARCH_PAUSE_RANK[reason] ?? 1;

// ---- The attested cap of a provider whose Key cannot be read (docs/search-contract.md, "Second provider") ----
// Modelled on the chat side's hard cap (registry.js): the owner declares what stops spend on the provider's side, the
// declaration is bound to one Key's fingerprint in clo.db, and a Key that is not that one searches nothing. It stops
// search only: the answer goes ahead without one.

// The declaration: a prepaid balance with auto-reload off. usd is the balance the owner saw when declaring, not a reading.
export const SEARCH_CAP_KINDS = Object.freeze(['prepaid_balance']);
export const searchCapControlKey = (provider) => `search_cap_key:${provider}`;
// Its pause sits in a control of its own per provider, beside search_paused: it never replaces another pause, lifting
// it never clears one, and it binds only while its provider is the one in use. Its value is one of SEARCH_CAP_CODES.
export const searchCapPauseKey = (provider) => `search_cap_paused:${provider}`;
export const SEARCH_CAP_CODES = Object.freeze({ hardCap: 'search_hard_cap', rules: 'search_rules' });
// What a claim or a room read answers while that pause is set. Never hard_cap_unverified, which is the chat cap.
export const SEARCH_CAP_PAUSE = 'search_cap_paused';

// What is wrong with a search-cap ack, recorded or asked for: [] when it is a prepaid balance above 0 with auto-reload off.
export function searchCapAckProblems(ack) {
  if (!isObj(ack)) return ['missing'];
  const problems = [];
  if (!SEARCH_CAP_KINDS.includes(ack.kind)) problems.push('kind');
  if (ack.prepaidNoReload !== true) problems.push('prepaid_no_reload');
  if (typeof ack.usd !== 'number' || !Number.isFinite(ack.usd) || ack.usd <= 0) problems.push('usd');
  return problems;
}

// Whether `clo ack search-cap` may run: null, or why not. Never in live mode or beside a process, as with the chat
// cap: a running process holds the Key it started with, and `clo mode live` must re-check the ack.
export function searchCapAckRefusal({ provider, ack, mode, processRunning }) {
  if (searchCapsOf(provider)?.hardCap !== 'attested') return 'not_attested';
  if (mode === 'live') return 'live';
  if (processRunning !== false) return 'process';
  if (searchCapAckProblems(ack).length > 0) return 'ack';
  return null;
}

// The check the bot runs at start and again before the search Key leaves it: {ok: true} or {ok: false, code}, code a
// SEARCH_CAP_CODES value. search: the effective file's search block, or null with search off. Outside live nothing is
// sent, and a provider whose cap is its Key's own limit needs nothing here. Else the whole ack is checked again, not
// only the fingerprint, and then the recorded rules. keyFp is store.key() of the Key that process holds.
// rulesRecorded is replaced only by tests.
export function searchStartCheck({ search, mode, ack, control, keyFp, rulesRecorded = searchRulesRecorded }) {
  if (!isObj(search) || mode !== 'live') return { ok: true };
  if (searchCapsOf(search.provider)?.hardCap !== 'attested') return { ok: true };
  if (searchCapAckProblems(ack).length > 0) return { ok: false, code: SEARCH_CAP_CODES.hardCap };
  if (!nonEmpty(control) || !nonEmpty(keyFp) || control !== keyFp) return { ok: false, code: SEARCH_CAP_CODES.hardCap };
  if (rulesRecorded(search.provider) !== true) return { ok: false, code: SEARCH_CAP_CODES.rules };
  return { ok: true };
}

// The daily and per-answer counters. Day: the Shanghai day, as the 10-a-day rule reads. The Key's own limit resets on
// the UTC day; the light reconciliation compares on that day.
export const searchDayCounter = (shanghaiDay) => `search_day:${shanghaiDay}`;
export const searchEventCounter = (eventKey) => `search_event:${eventKey}`;
