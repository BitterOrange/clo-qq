// Perplexity's Search API, as an adapter for modelChat.js: the request and the classification of every response
// shape. Pure: no fetch, no cost, no pause. docs/search-contract.md ("Second provider") is the contract.
// POST /search returns ranked results, each { title, url, snippet, date?, last_updated? }, and an id. No model runs on
// Perplexity's side and no answer text comes back: the snippets are page text Perplexity extracted, which the primary
// turn reads as untrusted material in the place Sonar's answer has on the other provider.
// What leaves it: the kept results' titles and snippets as one text cut to a limit, one source name per kept result,
// the HTTP status and two short error scalars. Provider error text never leaves, URLs never leave (a source is named by
// its site name from the title, else its host's main label, as on the Sonar adapter), and the response id never leaves.
// Built from the documentation; the one probe run (2026-12-03, max_results 3, one sample) saw the same shape: id and
// results only, every result with title, url, snippet and last_updated, date on some. The bot's own request has not run.
import { hostLabel, siteNameOf, textOf } from './searchAdapter.js';
import { SEARCH_CEILINGS, SEARCH_DEFAULT_BASE, SEARCH_DEFAULTS, SEARCH_MAX_RESULTS, SEARCH_PERPLEXITY } from './searchRegistry.js';

export const PERPLEXITY_BASE = SEARCH_DEFAULT_BASE[SEARCH_PERPLEXITY];
// What parseError names a 402 by: the prepaid balance is out. The ledger pauses on the status, not on this name.
export const PERPLEXITY_CREDITS = 'perplexity_credits';
const TITLE_MAX_CHARS = 120;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SEPARATOR = '\n\n';
const ERROR_TYPE = /^[a-z_]{1,40}$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// The one real host, or a loopback address for the mock. Anything else is refused before a request is built.
function baseAllowed(baseUrl) {
  if (baseUrl === PERPLEXITY_BASE) return true;
  try {
    const u = new URL(baseUrl);
    return (u.protocol === 'http:' || u.protocol === 'https:') && ['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname)
      && u.username === '' && u.password === '' && u.search === '' && u.hash === '';
  } catch {
    return false;
  }
}

const base = (status) => ({ status, message: null, finishReason: null, usage: null, info: null, text: null, sources: [] });
const cut = (text, limit) => {
  const chars = [...text];
  return chars.length > limit ? chars.slice(0, limit).join('') : text;
};
// One line, for a title: line breaks and tabs are spaces there.
const oneLine = (v) => {
  const t = textOf(typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ') : v, TITLE_MAX_CHARS);
  return t === null ? null : t.replace(/ {2,}/g, ' ');
};

// The one date written for a result, labelled with what it is: the publication date when it is a plain day, else the
// date the page was last updated, else none. The two mean different things (an old article on a page updated last week
// is not news), so the label always says which. In the one probe (2026-12-03) date was on 5 of 9 results and
// last_updated on all 9, so the second label is common.
function dayOf(r) {
  if (typeof r.date === 'string' && DAY.test(r.date)) return `发布 ${r.date}`;
  if (typeof r.last_updated === 'string' && DAY.test(r.last_updated)) return `更新 ${r.last_updated}`;
  return null;
}

// How many code points each part may keep, out of room: the shortest parts keep all they have and what they leave goes
// to the longer ones, each of which gets an equal share of what is left (water-filling). Keeps the result order.
function sharesOf(lengths, room) {
  const order = lengths.map((len, i) => [len, i]).sort((a, b) => a[0] - b[0]);
  const shares = new Array(lengths.length).fill(0);
  let left = room;
  order.forEach(([len, i], k) => {
    const give = Math.min(len, Math.floor(left / (order.length - k)));
    shares[i] = give;
    left -= give;
  });
  return shares;
}

// The results kept, in their order: among the first SEARCH_MAX_RESULTS entries, those with a string title, url and
// snippet, a usable host label and a snippet that is not empty once cleaned. A second result from a host already kept
// is dropped whole, so the text and the source names stay one to one.
function keptOf(results) {
  const kept = [];
  const seen = new Set();
  for (const r of results.slice(0, SEARCH_MAX_RESULTS)) {
    if (!isObj(r) || typeof r.title !== 'string' || typeof r.url !== 'string' || typeof r.snippet !== 'string') continue;
    const name = hostLabel(r.url);
    if (!name || seen.has(name)) continue;
    const snippet = textOf(r.snippet, SEARCH_CEILINGS.resultMaxChars);
    if (snippet === null) continue;
    seen.add(name);
    kept.push({ name: siteNameOf(r.title) ?? name, title: oneLine(r.title), day: dayOf(r), snippet });
  }
  return kept;
}

// kind and reason:
//   ok: null; text and one source per kept result
//   no_source: no_source; a handled, billed answer with no usable result. Nothing of it is handed on.
//   error: bad_body (not an object, or results is not a list), http, provider_error
// The transport adds not_sent, aborted, network and timeout, with no text and no sources.
function classifyWith(limit) {
  return function classify(status, body) {
    const out = base(status);
    if (!isObj(body) || !Array.isArray(body.results)) return { ...out, kind: 'error', reason: 'bad_body' };
    const kept = keptOf(body.results);
    if (kept.length === 0) return { ...out, kind: 'no_source', reason: 'no_source' };
    // Each result gets a share of the limit, its title and date inside it, so one long page cannot crowd the others out
    // of the material. The separators come off the limit first; a short result keeps all of it and leaves the rest to
    // the longer ones.
    const whole = kept.map((k) => [...`${k.title ?? ''}${k.day ? `（${k.day}）` : ''}\n${k.snippet}`.trim()]);
    const shares = sharesOf(whole.map((c) => c.length), Math.max(0, limit - SEPARATOR.length * (kept.length - 1)));
    const parts = whole.map((c, i) => c.slice(0, shares[i]).join(''));
    return { ...out, kind: 'ok', reason: null, text: cut(parts.join(SEPARATOR), limit), sources: kept.map((k) => ({ name: k.name })) };
  };
}

// A non-2xx, or a body with an error key: only the status, a short error type and the limit source. error.message is
// never read. A 402 is named as credits from the documentation's FAQ; what an empty balance really answers is unverified.
function parseError(status, parsed) {
  const type = isObj(parsed?.error) ? parsed.error.type : null;
  const hasStatus = Number.isInteger(status) && status >= 400;
  return {
    ...base(status),
    kind: 'error',
    reason: hasStatus ? 'http' : 'provider_error',
    info: { status, errorType: typeof type === 'string' && ERROR_TYPE.test(type) ? type : null, limitSource: status === 402 ? PERPLEXITY_CREDITS : null },
  };
}

// resultMaxChars: the cut of the whole material, at most the ceiling.
export function createPerplexitySearchAdapter({ resultMaxChars = SEARCH_DEFAULTS.resultMaxChars } = {}) {
  const limit = Number.isInteger(resultMaxChars) && resultMaxChars > 0 ? Math.min(resultMaxChars, SEARCH_CEILINGS.resultMaxChars) : SEARCH_DEFAULTS.resultMaxChars;
  return Object.freeze({
    kind: 'search',
    provider: SEARCH_PERPLEXITY,
    billing: 'per_request',
    retryEvent: 'search_retry',
    resultMaxChars: limit,

    // The Key goes in a header only, and only to the one host. A throw here means nothing was sent (modelChat.js).
    request: (key, baseUrl) => {
      if (!baseAllowed(baseUrl)) throw new Error('perplexity search: base not allowed');
      return { url: `${baseUrl}/search`, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' } };
    },

    // One query and the result count, and nothing else: no search_type, no filters, no history, no ids.
    searchBody: ({ query } = {}) => {
      if (typeof query !== 'string' || !query.trim()) throw new TypeError('searchBody: query');
      return { query, max_results: SEARCH_MAX_RESULTS };
    },
    requestedModel: () => null,

    parseError,
    classify: classifyWith(limit),
  });
}

export const perplexitySearchAdapter = createPerplexitySearchAdapter();
