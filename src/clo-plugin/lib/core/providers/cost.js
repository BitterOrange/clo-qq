// Money arithmetic for model calls: pure, no I/O, no pause, no log. Adapters only normalise usage; this prices it.
// usageMicros: reported cost first, tokens at the locked price as the fallback.
// computeMicros prices tokens only and says, in flags, what it could not price at the standard rate.
// settleMicros: a reply on OpenRouter (runtime 'own') settles at the reported cost, prices the tokens only when none was
// reported, and compares the two for an alert; a caller that names no runtime (the decision call) keeps usageMicros.

import { SEARCH_INLINE_RESULT_TOKENS, searchCapsOf } from './searchRegistry.js';

// Inference served from the US only, and fast mode. Both are priced here and never requested. US-only is accepted and
// only noted; fast mode is flagged when seen.
export const GEO_US_MULTIPLIER = 1.1;
export const FAST_MULTIPLIER = 2;
// Cache writes when the price book gives no rate of its own: 1.25x the input rate for five minutes, 2x for an hour.
const CACHE_WRITE_5M_FACTOR = 1.25;
const CACHE_WRITE_1H_FACTOR = 2;

// Costs come from the reported figure. Tokens at the locked price are the fallback. Zero is never free.
export function usageMicros(usage, price) {
  if (!usage) return null;
  if (typeof usage.costUsd === 'number' && usage.costUsd > 0) return { micros: Math.ceil(usage.costUsd * 1e6), source: 'model.usage' };
  const tokens = (usage.input ?? 0) + (usage.output ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
  if (tokens <= 0 || !price) return null;
  const micros = (usage.input ?? 0) * price.inputPerM + (usage.output ?? 0) * price.outputPerM
    + (usage.cacheRead ?? 0) * (price.cacheReadPerM ?? price.inputPerM) + (usage.cacheWrite ?? 0) * (price.cacheWritePerM ?? price.inputPerM);
  return micros > 0 ? { micros: Math.ceil(micros), source: 'computed' } : null;
}

const rate = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
// A token count: a finite number at or above 0, or undefined. A count that is missing or unreadable is never read as 0,
// because tokens that were billed but not readable would then settle below their hold for good.
const tokens = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
// Float sums like 0.2 * n are rounded to a millionth of a micro before rounding up, so 1100.0000000000002 is 1100.
const ceilMicros = (x) => Math.ceil(Math.round(x * 1e6) / 1e6);

// One rate card with every rate filled in, or null when the input or output rate is missing.
function card(c) {
  if (!c || typeof c !== 'object') return null;
  const inputPerM = rate(c.inputPerM);
  const outputPerM = rate(c.outputPerM);
  if (inputPerM === null || outputPerM === null) return null;
  return {
    inputPerM,
    outputPerM,
    cacheReadPerM: rate(c.cacheReadPerM) ?? inputPerM,
    cacheWritePerM: rate(c.cacheWritePerM) ?? inputPerM * CACHE_WRITE_5M_FACTOR,
    cacheWrite1hPerM: rate(c.cacheWrite1hPerM) ?? inputPerM * CACHE_WRITE_1H_FACTOR,
  };
}

// The card a prompt of this many tokens is billed on. A long card that is present but incomplete prices nothing.
function cardFor(price, promptTokens) {
  const base = card(price);
  if (!base) return null;
  const long = price.long;
  if (long === undefined || long === null) return base;
  if (typeof long !== 'object' || rate(long.aboveTokens) === null) return null;
  if (promptTokens <= long.aboveTokens) return base;
  return card(long);
}

// usage: {input, output, cacheRead, cacheWrite, cacheWrite1h?, geo?, speed?}. output already counts reasoning tokens.
// input, output, cacheRead and cacheWrite are required: any of them missing, or not a finite number at or above 0,
// gives null, so the row stays unsettled and counted at its hold.
// Reported presence matters:
//   cacheWrite1h: a number when the split by lifetime is known; null when writes were reported without the split, which
//     prices all of cacheWrite at the 1h rate; absent when the provider has no such split, which prices it at 5 minutes.
//   geo: 'global' or absent is standard; 'us' is x1.1 and accepted (the user took US-region pricing, and the holds
//     on Anthropic carry the multiplier); null or anything else is unknown and priced as 'us'.
//   speed: 'standard' or absent is standard; 'fast' is x2; null or anything else is unknown and priced as 'fast'.
// Flags: 'geo_unknown', 'speed_fast', 'speed_unknown', 'cache_1h', 'cache_unsplit'. Any flag means the figure is not
// a price the holds assume, and the caller pauses paid work on it.
// Notes: 'geo_us', present only when there is one. A note says how the figure was priced and pauses nothing.
export function computeMicros(usage, price) {
  if (!usage || typeof usage !== 'object' || !price || typeof price !== 'object') return null;
  const input = tokens(usage.input);
  const output = tokens(usage.output);
  const cacheRead = tokens(usage.cacheRead);
  const cacheWrite = tokens(usage.cacheWrite);
  if (input === undefined || output === undefined || cacheRead === undefined || cacheWrite === undefined) return null;
  const split = usage.cacheWrite1h;
  const cacheWrite1h = split === undefined || split === null ? 0 : tokens(split);
  if (cacheWrite1h === undefined) return null;
  const prompt = input + cacheRead + cacheWrite + cacheWrite1h;
  if (prompt + output <= 0) return null;
  const c = cardFor(price, prompt);
  if (!c) return null;
  const flags = [];
  const notes = [];
  let writeRate = c.cacheWritePerM;
  if (split === null && cacheWrite > 0) {
    writeRate = c.cacheWrite1hPerM;
    flags.push('cache_unsplit');
  }
  if (cacheWrite1h > 0) flags.push('cache_1h');
  let micros = input * c.inputPerM + output * c.outputPerM + cacheRead * c.cacheReadPerM
    + cacheWrite * writeRate + cacheWrite1h * c.cacheWrite1hPerM;
  if (usage.geo !== undefined && usage.geo !== 'global') {
    micros *= GEO_US_MULTIPLIER;
    if (usage.geo === 'us') notes.push('geo_us');
    else flags.push('geo_unknown');
  }
  if (usage.speed !== undefined && usage.speed !== 'standard') {
    micros *= FAST_MULTIPLIER;
    flags.push(usage.speed === 'fast' ? 'speed_fast' : 'speed_unknown');
  }
  const total = ceilMicros(micros);
  return total > 0 ? { micros: total, source: 'computed', flags, ...(notes.length ? { notes } : {}) } : null;
}

// The alert an OpenRouter reply settlement raises when the reported cost is above the computed one by more than
// this margin: the route was dearer than the lock. The reported figure already settles; the alert is for a look.
export const COST_ABOVE_COMPUTED_ALERT = 'cost_above_computed';
export const REPORTED_ABOVE_COMPUTED_MARGIN = 1.1;

// The reported cost in micros, rounded up as usageMicros rounds it, or null when none above 0 was reported.
const reportedMicros = (usage) => (typeof usage?.costUsd === 'number' && usage.costUsd > 0 ? Math.ceil(usage.costUsd * 1e6) : null);

// A reply on OpenRouter: the reported cost settles whenever there is one, above or below the tokens at the
// locked price. It is what the Key is charged, and the ledger reconciles the Key against the settled figures: a figure
// above the bill would read as spend the Key explains, hide later charges that were billed, and clear a lost row at 0.
// So a dearer route settles at its bill and a cheaper one does not over-count. The tokens at the lock settle only when
// no cost was reported; neither settles nothing. Never flags: nothing here pauses paid work.
function openrouterOwnMicros(usage, price) {
  if (!usage) return null;
  const reported = reportedMicros(usage);
  const computed = computeMicros(usage, price)?.micros ?? null;
  if (reported === null && computed === null) return null;
  if (reported === null) return { micros: computed, source: 'computed', flags: [] };
  if (computed === null) return { micros: reported, source: 'model.usage', flags: [] };
  // Integers on both sides: reported > 1.1 x computed, without a float in the comparison.
  const above = reported * 10 > computed * Math.round(REPORTED_ABOVE_COMPUTED_MARGIN * 10);
  return { micros: reported, source: 'model.usage', flags: [], ...(above ? { alerts: [COST_ABOVE_COMPUTED_ALERT] } : {}) };
}

// What one settled call costs.
//   OpenRouter with no runtime named (the decision call, decision.js): reported cost first, exactly usageMicros.
//   OpenRouter with runtime 'own' (a reply, gate.js): the reported cost, else the tokens at the lock (computeMicros,
//     not usageMicros), with alerts ['cost_above_computed'] when reported is above 1.1x computed. alerts is a separate
//     field from flags, which pause paid work; an alert does not. The settlement sites in gate.js record each one as
//     an alert row.
//   Anthropic: tokens at the locked price, either way.
// An unknown kind settles nothing, which leaves the row unsettled and counted at its hold.
export function settleMicros(usage, price, { kind, runtime } = {}) {
  if (kind === 'openrouter') {
    if (runtime === 'own') return openrouterOwnMicros(usage, price);
    const r = usageMicros(usage, price);
    return r ? { ...r, flags: [] } : null;
  }
  if (kind === 'anthropic') return computeMicros(usage, price);
  return null;
}

// A static upper bound for one call, for a probe's budget: every input token at the dearest standard input-side rate
// (input or five-minute cache write) of the card that many tokens fall on, all output at the output rate, times the
// US-only multiplier unless geoUs is false. One-hour writes and fast mode are never requested, so they are not in it.
// A count that is not a finite number at or above 0 throws: a bound must never read it as 0.
export function worstCaseMicros({ input, output }, price, { geoUs = true } = {}) {
  const inTokens = tokens(input);
  const outTokens = tokens(output);
  if (inTokens === undefined || outTokens === undefined) throw new TypeError('worstCaseMicros: token counts must be numbers');
  const c = cardFor(price, inTokens);
  if (!c) throw new Error('worstCaseMicros: price is not locked');
  const micros = inTokens * Math.max(c.inputPerM, c.cacheWritePerM) + outTokens * c.outputPerM;
  return ceilMicros(geoUs ? micros * GEO_US_MULTIPLIER : micros);
}

// ---- Search (docs/search-contract.md section 7) ----
// The search lock's price: { inputPerM, outputPerM, requestUsd }, requestUsd being what one call adds on top of its
// tokens (the catalog's per-request fields together). Whether the reported cost includes that fee is unverified.

const searchRates = (price) => {
  if (!price || typeof price !== 'object') return null;
  const inputPerM = rate(price.inputPerM);
  const outputPerM = rate(price.outputPerM);
  const requestUsd = rate(price.requestUsd);
  return inputPerM === null || outputPerM === null || requestUsd === null ? null : { inputPerM, outputPerM, requestUsd };
};

// What one search call settles at: the reported cost when there is one above 0 (what the search Key is charged), else
// its tokens at the locked price plus the per-call fee. Null when neither can be had, which leaves the row unsettled and
// counted at its hold. Cached tokens are priced as input: the search lock has no cache rates.
export function searchMicros(usage, price) {
  if (!usage || typeof usage !== 'object') return null;
  const reported = reportedMicros(usage);
  if (reported !== null) return { micros: reported, source: 'model.usage' };
  const r = searchRates(price);
  const input = tokens(usage.input);
  const output = tokens(usage.output);
  const cacheRead = tokens(usage.cacheRead ?? 0);
  const cacheWrite = tokens(usage.cacheWrite ?? 0);
  if (!r || input === undefined || output === undefined || cacheRead === undefined || cacheWrite === undefined) return null;
  if (input + output + cacheRead + cacheWrite <= 0) return null;
  const micros = (input + cacheRead + cacheWrite) * r.inputPerM + output * r.outputPerM + r.requestUsd * 1e6;
  const total = ceilMicros(micros);
  return total > 0 ? { micros: total, source: 'computed' } : null;
}

// ---- A search provider billed per request (the Perplexity Search API) ----
// Its lock's price is { requestUsd }: one fixed price for each request the provider handled, whatever came back.

const requestRate = (price) => {
  const usd = price && typeof price === 'object' ? rate(price.requestUsd) : null;
  return usd !== null && usd > 0 ? ceilMicros(usd * 1e6) : null;
};

// What one request settles at, from the adapter's result: the locked price for any answer the provider handled with a
// 200 (results, no usable result, or a body this code cannot read: all are billed, an empty result list included). Null
// for everything else, which leaves the row unsettled and counted at its hold: an error status is documented as not
// billed but is kept counted (nothing can check it), and a timeout, an abort or a lost connection may have been billed.
export function searchRequestMicros(r, price) {
  if (!r || typeof r !== 'object' || r.status !== 200) return null;
  const handled = r.kind === 'ok' || r.kind === 'no_source' || (r.kind === 'error' && r.reason === 'bad_body');
  if (!handled) return null;
  const micros = requestRate(price);
  return micros === null ? null : { micros, source: 'computed' };
}

// The fee of one inline search at the locked price, in micro-USD, or null when the price is not locked.
export const inlineFeeMicros = (price) => requestRate(price);

// What one search call is held at before it is sent. search: the effective file's search block, whose provider says
// how it is billed. Per request: the locked
// price, which is also all a handled request can settle at. Else the token worst case. Throws when the price is not
// locked: a hold must never read it as 0.
// anthropic-web-search: the locked fee plus SEARCH_INLINE_RESULT_TOKENS of input at the primary model's input price
// (primaryPrice; the result tokens are billed as the reply's input), so the turn's holds cover what its searches bring in.
export function searchHoldMicros(search, { inputTokens, primaryPrice } = {}) {
  if (searchCapsOf(search?.provider)?.billing === 'inline') {
    const fee = requestRate(search.price);
    const inputPerM = rate(primaryPrice?.inputPerM);
    if (fee === null || inputPerM === null) throw new Error('searchHoldMicros: search or primary price is not locked');
    return ceilMicros(fee + SEARCH_INLINE_RESULT_TOKENS * inputPerM);
  }
  if (searchCapsOf(search?.provider)?.billing === 'per_request') {
    const micros = requestRate(search.price);
    if (micros === null) throw new Error('searchHoldMicros: search price is not locked');
    return micros;
  }
  return searchWorstMicros({ inputTokens, maxTokens: search?.maxTokens }, search?.price);
}

// One search call at its worst: inputTokens of prompt, maxTokens of output, and the per-call fee. Throws when the price
// is not locked or a count is not a number: a hold must never read it as 0.
export function searchWorstMicros({ inputTokens, maxTokens }, price) {
  const r = searchRates(price);
  if (!r) throw new Error('searchWorstMicros: search price is not locked');
  const input = tokens(inputTokens);
  const output = tokens(maxTokens);
  if (input === undefined || output === undefined) throw new TypeError('searchWorstMicros: token counts must be numbers');
  return ceilMicros(input * r.inputPerM + output * r.outputPerM + r.requestUsd * 1e6);
}

// A call held at one price that settles after the price changed (the price fetcher, prices.js): both settlements are
// worked out and the dearer one counts, with the flags of both, so a change during a call never under-counts. Either
// side may be null (that price could not settle the usage); both null is null.
export function settleDearer(a, b) {
  if (!a) return b ?? null;
  if (!b || b === a) return a;
  const [hi, lo] = b.micros > a.micros ? [b, a] : [a, b];
  const flags = [...new Set([...(hi.flags ?? []), ...(lo.flags ?? [])])];
  return { ...hi, flags };
}
