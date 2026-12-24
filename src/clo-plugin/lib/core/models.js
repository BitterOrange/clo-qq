// Catalog validation, the OpenRouter selectors (fable-latest, opus-latest, sonnet-latest, haiku-latest), prices and
// hold arithmetic. For Anthropic direct: the price book, its lock, and the model capability read.
import { canonicalId, DECISION_OFF_EFFORT, modelRow, refusalOf, SELECTORS } from './providers/modelLines.js';
import { ANTHROPIC_VERSION, MODEL_ID_RULES } from './providers/registry.js';
import { SEARCH_LOCK_ID, SEARCH_PERPLEXITY, SEARCH_SONAR, searchFeeBilled } from './providers/searchRegistry.js';

// A concrete row of one model line on OpenRouter, and the alias row OpenRouter keeps for the line's newest model.
// Whether OpenRouter has an alias row for every line is unverified; without one the selector refuses.
const lineRow = (line) => new RegExp(`^anthropic\\/claude-${line}-(\\d+)(?:\\.(\\d+))?$`);
const aliasRow = (line) => `~anthropic/claude-${line}-latest`;
const ANTHROPIC_ID = /^anthropic\/[^:\s~]+$/;
const DEFAULT_MAX_OUTPUT_PER_M = 30;
const MANDATORY_REASONING_MIN_TOKENS = 2000;

export const CATALOG_TIMEOUT_MS = 15000;
export const NETWORK_TIMEOUT = 'TIMEOUT';
export const NETWORK_UNKNOWN = 'UNKNOWN';
const NETWORK_CODE = /^[A-Z][A-Z0-9_]{2,40}$/;
const CAUSE_DEPTH = 4;

// The fixed code of a request that got no answer: the first `code` on the error or down its cause chain that looks
// like one of Node's or undici's (ECONNRESET, UND_ERR_SOCKET, ENOTFOUND ...), for a list of errors (several addresses
// tried) the first of them. Only the code is taken: an error's message may hold an address or the other side's text.
export function networkCodeOf(err) {
  let e = err;
  for (let depth = 0; depth <= CAUSE_DEPTH && e !== null && typeof e === 'object'; depth += 1) {
    if (typeof e.code === 'string' && NETWORK_CODE.test(e.code)) return e.code;
    e = Array.isArray(e.errors) && e.errors.length > 0 ? e.errors[0] : e.cause;
  }
  return NETWORK_UNKNOWN;
}

// A request that was not answered throws `model catalog read failed: network (<CODE>)`, with the code also on the
// error as `networkCode`: TIMEOUT when this call's own time limit ended it, else networkCodeOf. A timeout keeps the
// name TimeoutError, which callers already read.
function catalogNetworkError(e, signal) {
  const timedOut = signal.aborted || e?.name === 'TimeoutError' || e?.name === 'AbortError';
  const code = timedOut ? NETWORK_TIMEOUT : networkCodeOf(e);
  const err = new Error(`model catalog read failed: network (${code})`);
  err.networkCode = code;
  if (timedOut) err.name = 'TimeoutError';
  return err;
}

export async function fetchCatalog({ fetch, baseUrl, timeoutMs = CATALOG_TIMEOUT_MS }) {
  const signal = AbortSignal.timeout(timeoutMs);
  let res;
  try {
    res = await fetch(`${baseUrl}/models`, { method: 'GET', signal });
  } catch (e) {
    // A refusal by the caller's own fetch (the console's test-mode guard throws an error with an exit code) is not a
    // network failure: it passes as it is.
    if (e?.exitCode) throw e;
    throw catalogNetworkError(e, signal);
  }
  if (!res.ok) throw new Error(`model catalog read failed: HTTP ${res.status}`);
  let body;
  try {
    body = await res.json();
  } catch (e) {
    // A body that is not JSON is the wrong shape; one that stopped arriving is the network. Neither error's text is
    // kept: a parse error quotes the body.
    if (e instanceof SyntaxError) throw new Error('model catalog read failed: unexpected shape');
    throw catalogNetworkError(e, signal);
  }
  if (!Array.isArray(body?.data)) throw new Error('model catalog read failed: unexpected shape');
  return body.data;
}

const rowOf = (id, catalog) => catalog.find((m) => m.id === id) ?? null;

function reasoningEqual(a, b) {
  const shape = (m) => JSON.stringify({
    supported: (m.supported_parameters ?? []).includes('reasoning'),
    mandatory: m.reasoning?.mandatory ?? null,
    efforts: [...(m.reasoning?.supported_efforts ?? [])].sort(),
  });
  return shape(a) === shape(b);
}

function pricingEqual(a, b) {
  const shape = (m) => JSON.stringify(['prompt', 'completion', 'input_cache_read', 'input_cache_write'].map((k) => Number(m.pricing?.[k] ?? -1)));
  return shape(a) === shape(b);
}

// A selector resolves to the highest version of its line in the catalog. That row must be the newest of the line, match
// the line's alias row in price and reasoning, and be in the model table (modelLines.js): a newer major, or any model
// the table does not list, is refused, never sent. Mythos rows never match (the line names leave it out).
export function resolveSelector(id, catalog) {
  if (id === 'openrouter/auto') throw new Error('openrouter/auto is not allowed');
  if (!Object.hasOwn(SELECTORS, id)) {
    if (!ANTHROPIC_ID.test(id)) throw new Error(`refused model id ${id}: anthropic/ only, no :suffix, no ~ alias`);
    return id;
  }
  const line = SELECTORS[id];
  const pattern = lineRow(line);
  const versions = catalog
    .map((m) => ({ m, match: pattern.exec(m.id ?? '') }))
    .filter((r) => r.match)
    .map((r) => ({ m: r.m, major: Number(r.match[1]), minor: Number(r.match[2] ?? 0) }))
    .sort((a, b) => b.major - a.major || b.minor - a.minor);
  if (versions.length === 0) throw new Error(`${id}: no concrete ${line[0].toUpperCase()}${line.slice(1)} row in the catalog`);
  const top = versions[0].m;
  if (versions.some((v) => v.m !== top && (v.m.created ?? 0) > (top.created ?? 0))) {
    throw new Error(`${id}: ${top.id} is the highest version but not the newest row. Choose an id explicitly.`);
  }
  if (!canonicalId(top.id)) throw new Error(`${id}: ${top.id} is not in the model table (${refusalOf(top.id)}). Choose an id explicitly.`);
  const alias = rowOf(aliasRow(line), catalog);
  if (!alias) throw new Error(`${id}: the alias row is absent, so the choice cannot be checked. Choose an id explicitly.`);
  if (!pricingEqual(top, alias) || !reasoningEqual(top, alias)) {
    throw new Error(`${id}: ${top.id} differs from the alias row in price or reasoning. Choose an id explicitly.`);
  }
  return top.id;
}

function perMillion(value, what, id) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error(`model ${id}: bad ${what} price`);
  return Number((n * 1e6).toFixed(6));
}

export function priceFor(id, catalog) {
  const row = rowOf(id, catalog);
  if (!row) throw new Error(`model ${id} is not in the catalog`);
  const p = row.pricing ?? {};
  if (p.prompt === undefined || p.completion === undefined) throw new Error(`model ${id}: price missing`);
  const inputPerM = perMillion(p.prompt, 'input', id);
  return {
    inputPerM,
    outputPerM: perMillion(p.completion, 'output', id),
    // Without a cache price, assume no discount. Holds and computed cost must not understate.
    cacheReadPerM: p.input_cache_read === undefined ? inputPerM : perMillion(p.input_cache_read, 'cache read', id),
    cacheWritePerM: p.input_cache_write === undefined ? inputPerM : perMillion(p.input_cache_write, 'cache write', id),
  };
}

export function callWorstMicros(price, { contextTokens, maxTokens }) {
  if (!price) throw new Error('callWorstMicros: price is not locked');
  return Math.ceil(contextTokens * price.inputPerM + maxTokens * price.outputPerM);
}

function checkRow(path, id, block, catalog, err) {
  const row = rowOf(id, catalog);
  if (!row) {
    err(path, `${id} is not in the catalog`);
    return null;
  }
  if (!ANTHROPIC_ID.test(id)) err(path, `${id} is refused: anthropic/ only, no :suffix, no ~ alias`);
  else if (refusalOf(id)) err(path, `${id} is refused: ${refusalOf(id)}`);
  const limit = row.top_provider?.max_completion_tokens;
  if (Number.isFinite(limit) && block.maxTokens > limit) err(`${path}.maxTokens`, `above the provider limit ${limit}`);
  return row;
}

export function validateModels(cfg, catalog, { confirmPrice = false, qqPlatformNotified = false, change = false } = {}) {
  const errors = [];
  const warnings = [];
  const err = (path, message) => { errors.push({ path, message }); };

  let primaryId = null;
  try {
    primaryId = resolveSelector(cfg.claudeModel.id, catalog);
  } catch (e) {
    err('claudeModel.id', e.message);
  }
  if (primaryId) {
    const row = checkRow('claudeModel', primaryId, cfg.claudeModel, catalog, err);
    if (row) {
      const params = row.supported_parameters ?? [];
      if (!params.includes('tools')) err('claudeModel', 'the model does not support tools');
      if (!params.includes('reasoning')) err('claudeModel', 'the model does not support reasoning');
      const r = row.reasoning ?? {};
      const effort = cfg.claudeModel.effort;
      // Mandatory by the catalog, or by the model table (Fable, Opus 5.5), whatever the catalog says.
      if (effort === 'none' && (r.mandatory === true || modelRow(primaryId)?.mandatoryThinking)) err('claudeModel.effort', 'none is refused: reasoning is mandatory on this model');
      // On the others too: how OpenRouter would send 'none' for a reply turn is unverified, and the model table allows
      // thinking off only at set efforts (Sonnet 5.5 not with 'disabled' at all). The Anthropic kind refuses it as well.
      else if (effort === 'none') err('claudeModel.effort', 'none is refused for the primary: reply turns run with an effort level');
      if (effort !== 'none' && !(r.supported_efforts ?? []).includes(effort)) err('claudeModel.effort', `${effort} is not a supported effort`);
      try {
        const ceiling = cfg.budget?.maxOutputUsdPerMtok ?? DEFAULT_MAX_OUTPUT_PER_M;
        if (priceFor(primaryId, catalog).outputPerM > ceiling && !confirmPrice) err('claudeModel', `output price is above $${ceiling}/M; pass --confirm-price`);
      } catch (e) {
        err('claudeModel', e.message);
      }
    }
  }

  const decisionId = cfg.decisionModel.id;
  const row = checkRow('decisionModel', decisionId, cfg.decisionModel, catalog, err);
  if (row) {
    if (!(row.supported_parameters ?? []).includes('response_format')) err('decisionModel', 'the model does not support response_format');
    const r = row.reasoning ?? {};
    const effort = cfg.decisionModel.effort;
    const tableRow = modelRow(decisionId);
    // How OpenRouter turns 'none' into a request for Sonnet 5.5, which refuses thinking disabled, is unverified: refused.
    if (effort === 'none' && tableRow?.thinkingOff?.type === 'between_tools') err('decisionModel.effort', 'none is refused on OpenRouter for this model: how it would be sent is unverified');
    if (r.mandatory === true || tableRow?.mandatoryThinking) {
      if (effort === 'none') err('decisionModel.effort', 'none is refused: reasoning is mandatory on this model');
      else {
        warnings.push({ path: 'decisionModel', message: 'reasoning is mandatory on this model, so decisions cost more' });
        if (cfg.decisionModel.maxTokens < MANDATORY_REASONING_MIN_TOKENS) err('decisionModel.maxTokens', `must be at least ${MANDATORY_REASONING_MIN_TOKENS} when reasoning is mandatory`);
      }
    }
    if (effort !== 'none' && r.supported_efforts && !r.supported_efforts.includes(effort)) err('decisionModel.effort', `${effort} is not a supported effort`);
    try {
      priceFor(decisionId, catalog);
    } catch (e) {
      err('decisionModel', e.message);
    }
  }

  if (change && cfg.qq?.enabled && !qqPlatformNotified) err('qq', 'a model change needs --qq-platform-notified while QQ is enabled');
  return { ok: errors.length === 0, errors, warnings };
}

// What buildEffective takes as modelsLock, and what the CLI records in versions.lock.json.
export function lockFromCatalog(cfg, catalog) {
  const primaryId = resolveSelector(cfg.claudeModel.id, catalog);
  const decisionId = resolveSelector(cfg.decisionModel.id, catalog);
  return {
    primary: { id: primaryId, selector: cfg.claudeModel.id, price: priceFor(primaryId, catalog) },
    decision: { id: decisionId, price: priceFor(decisionId, catalog) },
  };
}

// ---- Anthropic, direct (the own runtime only) ----
// The Messages API returns no price, so prices come from a price book entered by hand into versions.lock.json and
// reviewed against the published rates. A lock takes them from the book for exactly the configured ids.

export const ANTHROPIC_PRICE_FIELDS = Object.freeze(['inputPerM', 'outputPerM', 'cacheReadPerM', 'cacheWritePerM', 'cacheWrite1hPerM']);
const BOOK_MODEL_FIELDS = [...ANTHROPIC_PRICE_FIELDS, 'long'];
const LONG_FIELDS = ['aboveTokens', ...ANTHROPIC_PRICE_FIELDS];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isRate = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

// Every rate is written out: a reviewed book never leans on a default multiple.
function cardProblems(card, at, fields, out) {
  if (!isObj(card)) {
    out.push({ path: at, message: 'must be an object' });
    return;
  }
  for (const f of Object.keys(card)) if (!fields.includes(f)) out.push({ path: `${at}.${f}`, message: 'unknown field' });
  for (const f of ANTHROPIC_PRICE_FIELDS) if (!isRate(card[f])) out.push({ path: `${at}.${f}`, message: 'must be a positive number of USD per million tokens' });
  rateOrderProblems(card, at, out);
}

// The rates of one card must fit together, so a slipped digit shows: a cache read is no dearer than input, a
// five-minute write no cheaper than input, a one-hour write no cheaper than a five-minute one, and output no cheaper
// than input. Checked only once each rate is itself valid.
const RATE_ORDER = [
  ['cacheReadPerM', 'inputPerM', 'a cache read must not cost more than input'],
  ['inputPerM', 'cacheWritePerM', 'a five-minute cache write must not cost less than input'],
  ['cacheWritePerM', 'cacheWrite1hPerM', 'a one-hour cache write must not cost less than a five-minute one'],
  ['inputPerM', 'outputPerM', 'output must not cost less than input'],
];
function rateOrderProblems(card, at, out) {
  for (const [low, high, message] of RATE_ORDER) {
    if (isRate(card[low]) && isRate(card[high]) && card[low] > card[high]) out.push({ path: `${at}.${high}`, message });
  }
}

// { checkedOn, source, unverified: [], models: { <id>: price } }. unverified lists ids, or id.field paths, whose rates
// were not found in the source; nothing listed there can be locked.
export function priceBookProblems(book) {
  const out = [];
  if (!isObj(book)) return [{ path: '', message: 'no price book' }];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(book.checkedOn ?? '')) out.push({ path: 'checkedOn', message: 'must be YYYY-MM-DD' });
  if (!(typeof book.source === 'string' && book.source.trim())) out.push({ path: 'source', message: 'required' });
  if (!(Array.isArray(book.unverified) && book.unverified.every((p) => typeof p === 'string' && p))) out.push({ path: 'unverified', message: 'must be a list of ids or id.field paths' });
  if (!isObj(book.models) || Object.keys(book.models).length === 0) {
    out.push({ path: 'models', message: 'must list at least one model' });
    return out;
  }
  for (const [id, price] of Object.entries(book.models)) {
    const at = `models.${id}`;
    if (!MODEL_ID_RULES.anthropic.test(id) || !modelRow(id)) out.push({ path: at, message: 'not a concrete Anthropic model id in the model table' });
    cardProblems(price, at, BOOK_MODEL_FIELDS, out);
    if (isObj(price) && price.long !== undefined) {
      cardProblems(price.long, `${at}.long`, LONG_FIELDS, out);
      if (!(Number.isInteger(price.long?.aboveTokens) && price.long.aboveTokens > 0)) out.push({ path: `${at}.long.aboveTokens`, message: 'must be a positive integer' });
      // Long prompts cost at least the short rates: a cheaper long card would under-count the dearest calls.
      if (isObj(price.long)) for (const f of ANTHROPIC_PRICE_FIELDS) {
        if (isRate(price[f]) && isRate(price.long[f]) && price.long[f] < price[f]) out.push({ path: `${at}.long.${f}`, message: 'must not cost less than the short-prompt rate' });
      }
    }
  }
  return out;
}

const unverifiedFor = (book, id) => (Array.isArray(book?.unverified) ? book.unverified : []).filter((p) => p === id || p.startsWith(`${id}.`));

function ratesOf(price) {
  const flat = ANTHROPIC_PRICE_FIELDS.map((f) => [f, price?.[f]]);
  if (isObj(price?.long)) for (const f of LONG_FIELDS) flat.push([`long.${f}`, price.long[f]]);
  return Object.fromEntries(flat);
}

// Any difference in any rate, or a long-prompt card that appears or goes away. A fall needs a confirmation as much as a
// rise: nothing reconciles an Anthropic lock, so a book typed too low would under-count every reply in silence.
function priceChanged(oldPrice, price) {
  const a = ratesOf(oldPrice);
  const b = ratesOf(price);
  if (isObj(price?.long) !== isObj(oldPrice?.long)) return true;
  return Object.keys(b).some((k) => b[k] !== a[k]);
}

// The Anthropic lock for ids { primary, decision }: { ok, errors, lock }. Nothing in versions.lock.json changes here.
// --confirm-price is needed on the first lock, on a different id, on any change of price and above the output
// ceiling; only a relock of the same ids at exactly the locked prices passes without it.
export function lockFromPriceBook(ids, book, { previous = null, confirmPrice = false, maxOutputPerM = DEFAULT_MAX_OUTPUT_PER_M } = {}) {
  const errors = [];
  const err = (path, message) => { errors.push({ path, message }); };
  for (const p of priceBookProblems(book)) err(`priceBook.${p.path}`, p.message);
  const lock = {};
  for (const role of ['primary', 'decision']) {
    const id = ids?.[role];
    if (!(typeof id === 'string' && MODEL_ID_RULES.anthropic.test(id) && modelRow(id)?.id === id)) {
      err(role, `not a supported Anthropic model id: ${refusalOf(id) ?? 'not the bare id'}`);
      continue;
    }
    const price = isObj(book?.models) && Object.hasOwn(book.models, id) ? book.models[id] : null;
    if (!price) {
      err(role, `${id} has no reviewed price in the book`);
      continue;
    }
    const unverified = unverifiedFor(book, id);
    if (unverified.length) err(role, `${id}: rates not found in the source cannot be locked (${unverified.join(', ')})`);
    if (isRate(price.outputPerM) && price.outputPerM > maxOutputPerM && !confirmPrice) err(role, `output price is above $${maxOutputPerM}/M; pass --confirm-price`);
    lock[role] = role === 'primary' ? { id, selector: id, price: structuredClone(price) } : { id, price: structuredClone(price) };
  }
  if (errors.length === 0 && !confirmPrice) {
    const same = previous?.primary?.id === lock.primary.id && previous?.decision?.id === lock.decision.id;
    if (!same) err('price', 'a first lock or a different model needs --confirm-price');
    else if (priceChanged(previous.primary.price, lock.primary.price) || priceChanged(previous.decision.price, lock.decision.price)) err('price', 'the book price differs from the locked one; pass --confirm-price');
  }
  return errors.length ? { ok: false, errors, lock: null } : { ok: true, errors, lock };
}

// The decision is sent with thinking off and this effort (decision D9): config effort 'none' maps here.
export const ANTHROPIC_DECISION_SENT_EFFORT = DECISION_OFF_EFFORT;

// Where GET /v1/models/{id} says a model can do what this project sends. The API documents a full capability tree
// with `supported` at each leaf; a path marked documented: false is not in the reference, so a model whose answer
// lacks it fails as unknown until the free call has shown the real path. Confirm every path before relying on it.
// '<effort>' stands for the effort level sent. No tools leaf is checked: the Anthropic adapter never sends tools.
export const ANTHROPIC_CAPABILITY_LEAVES = Object.freeze({
  effort: Object.freeze({ path: Object.freeze(['capabilities', 'effort', '<effort>', 'supported']), documented: true }),
  structured_outputs: Object.freeze({ path: Object.freeze(['capabilities', 'structured_outputs', 'supported']), documented: true }),
  thinking_disabled: Object.freeze({ path: Object.freeze(['capabilities', 'thinking', 'types', 'disabled', 'supported']), documented: false }),
  // Sonnet 5.5 turns thinking off with between_tools. Not in the reference's capability example either.
  thinking_between_tools: Object.freeze({ path: Object.freeze(['capabilities', 'thinking', 'types', 'between_tools', 'supported']), documented: false }),
});

function leaf(body, name, effort) {
  let node = body;
  for (const step of ANTHROPIC_CAPABILITY_LEAVES[name].path) {
    if (!isObj(node)) return null;
    node = node[step === '<effort>' ? effort : step];
  }
  return typeof node === 'boolean' ? node : null;
}

// The checks for the active Anthropic entry: [{ role, id, effort, maxTokens }], or null on another kind.
export function anthropicModelChecks(cfg) {
  const entry = cfg?.providers?.[cfg?.activeProvider];
  if (entry?.kind !== 'anthropic' || !isObj(entry.models)) return null;
  return [
    { role: 'primary', id: entry.models.primary, effort: cfg.claudeModel?.effort, maxTokens: cfg.claudeModel?.maxTokens },
    { role: 'decision', id: entry.models.decision, effort: cfg.decisionModel?.effort, maxTokens: cfg.decisionModel?.maxTokens },
  ];
}

const sentEffort = (role, effort) => (role === 'decision' && effort === 'none' ? ANTHROPIC_DECISION_SENT_EFFORT : effort);
// A decision with thinking off needs that model's thinking-off type; on a model that always thinks, only effort and the
// format. The primary needs effort.
function needsOf(role, id) {
  if (role !== 'decision') return ['effort'];
  const off = modelRow(id)?.thinkingOff;
  if (!off) return ['effort', 'structured_outputs'];
  return ['effort', 'structured_outputs', off.type === 'between_tools' ? 'thinking_between_tools' : 'thinking_disabled'];
}

// Reads each model with the Key in one header, never in the URL, and never follows a redirect. Whether this call is free
// is not documented. It never throws, and its problems are short codes: no provider text and no Key leaves it.
// models: anthropicModelChecks(cfg). -> { ok, rows: [{ role, id, maxTokens, caps }], problems }
export async function checkAnthropicModels({ fetch, baseUrl, key, models, signal }) {
  const problems = [];
  const rows = [];
  if (!(typeof key === 'string' && key)) problems.push('key_missing');
  if (!(typeof baseUrl === 'string' && baseUrl)) problems.push('base_url_missing');
  if (!Array.isArray(models) || models.length === 0) problems.push('models_missing');
  if (problems.length) return { ok: false, rows, problems };
  const bodies = new Map();
  for (const m of models) {
    const role = m?.role === 'decision' ? 'decision' : 'primary';
    const id = m?.id;
    if (!(typeof id === 'string' && MODEL_ID_RULES.anthropic.test(id) && modelRow(id)?.id === id)) {
      problems.push(`${role}:bad_id`);
      continue;
    }
    if (!bodies.has(id)) bodies.set(id, await readModel({ fetch, baseUrl, key, id, signal }));
    const got = bodies.get(id);
    if (got.problem) {
      problems.push(`${role}:${got.problem}`);
      continue;
    }
    const body = got.body;
    const maxTokens = Number.isInteger(body.max_tokens) && body.max_tokens > 0 ? body.max_tokens : null;
    if (maxTokens === null) problems.push(`${role}:max_tokens_unknown`);
    else if (!(Number.isInteger(m.maxTokens) && m.maxTokens <= maxTokens)) problems.push(`${role}:max_tokens_above_limit`);
    const effort = sentEffort(role, m.effort);
    const caps = {};
    for (const name of needsOf(role, id)) {
      caps[name] = leaf(body, name, effort);
      if (caps[name] === null) problems.push(`${role}:capability_unknown:${name}`);
      else if (caps[name] === false) problems.push(`${role}:capability_missing:${name}`);
    }
    rows.push({ role, id, maxTokens, caps });
  }
  return { ok: problems.length === 0, rows, problems };
}

async function readModel({ fetch, baseUrl, key, id, signal }) {
  let res;
  try {
    res = await fetch(`${baseUrl}/v1/models/${encodeURIComponent(id)}`, {
      method: 'GET',
      headers: { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION },
      redirect: 'error',
      signal: signal ?? AbortSignal.timeout(15000),
    });
  } catch {
    return { problem: 'network' };
  }
  if (!res.ok) return { problem: `http_${Number.isInteger(res.status) ? res.status : 'error'}` };
  let body;
  try {
    body = await res.json();
  } catch {
    return { problem: 'bad_body' };
  }
  if (!isObj(body)) return { problem: 'bad_body' };
  if (body.id !== id) return { problem: 'model_mismatch' };
  return { body };
}

// ---- Search (the own runtime only; docs/search-contract.md) ----
// The search model's price comes from the OpenRouter catalog, like the chat models'. The catalog's field names for
// a per-call fee are unverified: 'request' and 'web_search' are read, both USD per call, and added together. Any other
// price field that is not zero refuses the lock, so a fee this code does not know can never be priced at 0.

export const SEARCH_PRICE_FIELDS = Object.freeze(['prompt', 'completion', 'request', 'web_search']);
const SEARCH_PRICE_KEYS = ['inputPerM', 'outputPerM', 'requestUsd'];

function perCall(value, what, id) {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error(`model ${id}: bad ${what} price`);
  return n;
}

// { inputPerM, outputPerM, requestUsd } for one catalog row, or a thrown Error naming what is wrong.
export function searchPriceFor(id, catalog) {
  const row = rowOf(id, catalog);
  if (!row) throw new Error(`model ${id} is not in the catalog`);
  const p = row.pricing;
  if (!isObj(p) || p.prompt === undefined || p.completion === undefined) throw new Error(`model ${id}: price missing`);
  for (const [k, v] of Object.entries(p)) {
    if (SEARCH_PRICE_FIELDS.includes(k)) continue;
    const n = typeof v === 'number' || typeof v === 'string' ? Number(v) : NaN;
    if (!(Number.isFinite(n) && n === 0)) throw new Error(`model ${id}: unknown price field ${k}`);
  }
  return {
    inputPerM: perMillion(p.prompt, 'input', id),
    outputPerM: perMillion(p.completion, 'output', id),
    requestUsd: Number((perCall(p.request ?? 0, 'request', id) + perCall(p.web_search ?? 0, 'web search', id)).toFixed(9)),
  };
}

// The search lock for model: { ok, errors, lock: { id, price } }. Nothing is written here. --confirm-price is needed
// on the first lock, for a different model, for any change of price and above the output ceiling: nothing but the
// light reconciliation checks a search price, so a fall needs a look as much as a rise.
export function lockSearchFromCatalog(model, catalog, { previous = null, confirmPrice = false, maxOutputPerM = DEFAULT_MAX_OUTPUT_PER_M } = {}) {
  const errors = [];
  const err = (path, message) => { errors.push({ path, message }); };
  if (typeof model !== 'string' || !model) return { ok: false, errors: [{ path: 'search', message: 'no search model' }], lock: null };
  let price = null;
  try {
    price = searchPriceFor(model, catalog);
  } catch (e) {
    err('search', e.message);
  }
  if (price) {
    if (price.inputPerM <= 0 || price.outputPerM <= 0) err('search', 'a token price of 0 cannot be locked');
    if (price.outputPerM > maxOutputPerM && !confirmPrice) err('search', `output price is above $${maxOutputPerM}/M; pass --confirm-price`);
    if (!confirmPrice) {
      if (!previous || previous.id !== model) err('price', 'a first lock or a different model needs --confirm-price');
      else if (SEARCH_PRICE_KEYS.some((k) => previous.price?.[k] !== price[k])) err('price', 'the catalog price differs from the locked one; pass --confirm-price');
    }
  }
  // The catalog price goes back on a refusal too, so the console can show what --confirm-price would confirm.
  return errors.length ? { ok: false, errors, lock: null, price } : { ok: true, errors, lock: { id: model, price }, price };
}

// The Search API's hand-entered price book: { checkedOn, source, unverified: [], requestUsd }. The API returns no
// price, so the figure is typed in from the pricing page, with the day it was read and where.
export function searchPriceBookProblems(book) {
  const out = [];
  if (!isObj(book)) return [{ path: '', message: 'no price book' }];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(book.checkedOn ?? '')) out.push({ path: 'checkedOn', message: 'must be YYYY-MM-DD' });
  if (!(typeof book.source === 'string' && book.source.trim())) out.push({ path: 'source', message: 'required' });
  if (!(Array.isArray(book.unverified) && book.unverified.every((p) => typeof p === 'string' && p))) out.push({ path: 'unverified', message: 'must be a list of field names' });
  else if (book.unverified.length > 0) out.push({ path: 'unverified', message: `a price not found in the source cannot be locked (${book.unverified.join(', ')})` });
  if (!(typeof book.requestUsd === 'number' && Number.isFinite(book.requestUsd) && book.requestUsd > 0)) out.push({ path: 'requestUsd', message: 'must be a positive number' });
  return out;
}

// The Search API's lock from that book: { ok, errors, lock: { id, price: { requestUsd } }, price }. Nothing is written
// here. --confirm-price is needed on the first lock and on any increase: every request is counted at this figure and
// nothing reconciles it, so a rise has to be seen. A fall locks without it; it only over-counts until relocked.
// provider: a search provider billed at a fee from a book (perplexity-search, anthropic-web-search).
export function lockSearchFromPriceBook(book, { previous = null, confirmPrice = false, provider = SEARCH_PERPLEXITY } = {}) {
  const errors = [];
  const err = (path, message) => { errors.push({ path, message }); };
  const problems = searchPriceBookProblems(book);
  for (const p of problems) err(`priceBook.${p.path}`, p.message);
  if (!searchFeeBilled(provider)) err('provider', 'not a search provider with a price book');
  const id = SEARCH_LOCK_ID[provider];
  const price = problems.length === 0 ? { requestUsd: book.requestUsd } : null;
  if (price && !confirmPrice) {
    if (!searchLockUsable(previous, id, provider)) err('price', 'a first lock needs --confirm-price');
    else if (price.requestUsd > previous.price.requestUsd) err('price', 'the book price is above the locked one; pass --confirm-price');
  }
  return errors.length ? { ok: false, errors, lock: null, price } : { ok: true, errors, lock: { id, price }, price };
}

// Whether a lock record is a usable search lock for id (the model on Sonar, the fixed lock id on the Search API).
// provider says which price shape counts: the Search API's lock has one figure, the price of a request, above 0.
export function searchLockUsable(lock, model, provider = SEARCH_SONAR) {
  const p = lock?.price;
  const pos = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
  if (searchFeeBilled(provider)) return isObj(lock) && lock.id === model && isObj(p) && pos(p.requestUsd);
  if (provider !== SEARCH_SONAR) return false;
  return isObj(lock) && lock.id === model && isObj(p) && pos(p.inputPerM) && pos(p.outputPerM)
    && typeof p.requestUsd === 'number' && Number.isFinite(p.requestUsd) && p.requestUsd >= 0;
}
