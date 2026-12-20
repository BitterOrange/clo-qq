// OpenRouter's Sonar search, as an adapter for modelChat.js: the request body and the classification of every response
// shape. Pure: no fetch, no cost, no pause. docs/search-contract.md section 4 is the contract.
// What leaves it: the answer text cut to a limit, up to MAX_SOURCES source names, usage, the HTTP status and the same
// short error scalars the chat adapter gives. Provider error text never leaves, and URLs never leave: a source is named
// by its site name, the last part of its title with host-like words taken out (siteNameOf), or else by its host's main
// label, which carries no dot. Until 2026-12-21 titles were never read, as free web text that no model judges before
// the program posts the source line (CLAUDE.md 8.4 leaves political content to the model alone); the user chose site
// names then, so a short part of a title now goes out, through the exit's checks like the rest of the reply.
// The field names of the citations are unverified (section 9): all three shapes seen in documentation are read.
import { mapUsage, openrouterAdapter } from './openrouterAdapter.js';
import { SEARCH_CEILINGS, SEARCH_DEFAULTS, SEARCH_SONAR } from './searchRegistry.js';

export const MAX_SOURCES = 5;

// The one instruction sent with every query. Fixed text: nothing from the group, the turn or the config is in it.
export const SEARCH_INSTRUCTION = '用简体中文简要回答这个检索问题，只写来源支持的事实，说明信息的时间。纯文本，不要 Markdown，不要网址。';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Labels under which a country's registrable names sit (news.bbc.co.uk -> bbc).
const SECOND_LEVEL = new Set(['co', 'com', 'net', 'org', 'gov', 'edu', 'ac', 'or', 'ne', 'go']);

// The main label of a URL's host: lower case, no dot, no punycode, no IP. Null when there is none.
export function hostLabel(url) {
  let host;
  try {
    const u = new URL(String(url));
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    host = u.hostname.toLowerCase();
  } catch {
    return null;
  }
  if (!host || /^[\d.]+$/.test(host) || host.includes(':') || host.startsWith('[')) return null;
  const labels = host.split('.').filter(Boolean);
  if (labels[0] === 'www') labels.shift();
  if (labels.length < 2) return null;
  let i = labels.length - 2;
  if (labels.length >= 3 && SECOND_LEVEL.has(labels[i])) i -= 1;
  const label = labels[i];
  return /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label) && !label.startsWith('xn--') ? label : null;
}

// The site's display name, read from a page title, for the source line (user's decision, 2026-12-21: names as people
// write them, not the bare host word). Most titles end with the site's name after a separator ("東京の天気 - 日本気象
// 協会 tenki.jp", "... | Reuters", "..._新浪财经"): that last part is the name, with any word that reads as a host or
// carries link or tag characters taken out. A title with no separator is the page's headline, not a name, so it gives
// nothing; neither does a name longer than SITE_NAME_MAX code points. The caller then names the source by its host label.
// The title is free web text: what is kept is short, one line, and goes through the exit's checks with the whole reply.
export const SITE_NAME_MAX = 20;
const SITE_SEPARATOR = /\s+[-–—|｜·:：]\s+|\s*[|｜]\s*|\s*_\s*|\s+[-–—]\s*$/u;
const HOSTISH = /[a-z0-9-]\.[a-z]{2,}/i;
const LINKISH = /[\/\\<>@\[\]{}()`*#=]|:\/\//u;
export function siteNameOf(title) {
  if (typeof title !== 'string') return null;
  const clean = title.replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/gu, ' ').trim();
  const parts = clean.split(SITE_SEPARATOR).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const name = parts[parts.length - 1].split(' ').filter((w) => !HOSTISH.test(w) && !LINKISH.test(w)).join(' ').trim();
  if (!name || [...name].length > SITE_NAME_MAX || !/[\p{L}\p{N}]/u.test(name)) return null;
  return name;
}

// A source as the line names it: key, the host label, so one site is named once; name, the site name from the title
// when there is one, else the host label. Null when the URL has no usable host.
export function sourceOf(title, url) {
  const key = hostLabel(url);
  if (!key) return null;
  return { key, name: siteNameOf(title) ?? key };
}

// Every citation the body carries, in its order, as { title, url }. Unknown shapes are skipped.
function citationsOf(body, message) {
  const out = [];
  const annotations = Array.isArray(message?.annotations) ? message.annotations : [];
  for (const a of annotations) {
    const c = isObj(a?.url_citation) ? a.url_citation : null;
    if (a?.type === 'url_citation' && c) out.push({ title: c.title, url: c.url });
  }
  for (const r of Array.isArray(body?.search_results) ? body.search_results : []) {
    if (isObj(r)) out.push({ title: r.title, url: r.url });
  }
  for (const u of Array.isArray(body?.citations) ? body.citations : []) {
    if (typeof u === 'string') out.push({ title: null, url: u });
  }
  return out;
}

// Source names, each site once, at most MAX_SOURCES: the site name from each citation's title, else its host label. A
// citation with no usable host is dropped.
export function sourceNames(body, message) {
  const names = [];
  const seen = new Set();
  for (const c of citationsOf(body, message)) {
    const src = sourceOf(c.title, c.url);
    if (!src || seen.has(src.key)) continue;
    seen.add(src.key);
    names.push({ name: src.name });
    if (names.length >= MAX_SOURCES) break;
  }
  return names;
}

// The answer text: control characters but line breaks out, at most limit code points. Null when empty. The Search API
// adapter cleans its snippets with it too.
export function textOf(content, limit) {
  if (typeof content !== 'string') return null;
  const text = content.replace(/\r\n?/g, '\n').replace(/[\p{Cf}]|(?![\n\t])\p{Cc}/gu, '').trim();
  if (!text) return null;
  const chars = [...text];
  return chars.length > limit ? chars.slice(0, limit).join('') : text;
}

const base = (status) => ({ status, message: null, finishReason: null, usage: null, info: null, text: null, sources: [] });

// kind and reason:
//   ok: null; text and 1 to MAX_SOURCES sources
//   no_source: no_source; a handled, billed answer with no usable source name. Its text is withheld here.
//   error: bad_body, no_choice, tool_calls, finish_error, finish_reason, model_mismatch, empty, http, provider_error
//   refusal: moderation (a 403 with no limit source), refusal (message.refusal), content_filter
// The transport adds not_sent, aborted, network and timeout, with no text and no sources.
function classifyWith(limit) {
  return function classify(status, body, requestedModel) {
    const out = base(status);
    if (body === null || !isObj(body)) return { ...out, kind: 'error', reason: 'bad_body' };
    const choice = Array.isArray(body.choices) ? body.choices[0] : undefined;
    const message = isObj(choice?.message) ? choice.message : null;
    out.finishReason = typeof choice?.finish_reason === 'string' ? choice.finish_reason : null;
    out.usage = mapUsage(body.usage, body.model);
    if (!choice) return { ...out, kind: 'error', reason: 'no_choice' };
    if (message?.refusal) return { ...out, kind: 'refusal', reason: 'refusal' };
    if (out.finishReason === 'content_filter') return { ...out, kind: 'refusal', reason: 'content_filter' };
    if ((Array.isArray(message?.tool_calls) && message.tool_calls.length > 0) || out.finishReason === 'tool_calls') return { ...out, kind: 'error', reason: 'tool_calls' };
    if (out.finishReason === 'error') return { ...out, kind: 'error', reason: 'finish_error' };
    if (out.finishReason !== 'stop' && out.finishReason !== 'length') return { ...out, kind: 'error', reason: 'finish_reason' };
    if (requestedModel && body.model !== requestedModel) return { ...out, kind: 'error', reason: 'model_mismatch' };
    const text = textOf(message?.content, limit);
    if (text === null) return { ...out, kind: 'error', reason: 'empty' };
    const sources = sourceNames(body, message);
    if (sources.length === 0) return { ...out, kind: 'no_source', reason: 'no_source' };
    return { ...out, kind: 'ok', reason: null, text, sources };
  };
}

// The chat adapter's reading of a non-2xx or an error body: only status, error type, provider name and code, and the
// limit source. The Key's own limits are not moderation.
function parseError(status, parsed) {
  return { ...base(status), ...openrouterAdapter.parseError(status, parsed), message: null, text: null, sources: [] };
}

// resultMaxChars: the cut of the answer text, at most the ceiling.
export function createSearchAdapter({ resultMaxChars = SEARCH_DEFAULTS.resultMaxChars } = {}) {
  const limit = Number.isInteger(resultMaxChars) && resultMaxChars > 0 ? Math.min(resultMaxChars, SEARCH_CEILINGS.resultMaxChars) : SEARCH_DEFAULTS.resultMaxChars;
  return Object.freeze({
    kind: 'search',
    provider: SEARCH_SONAR,
    // Settled at the reported cost, else the tokens at the lock (cost.js searchMicros).
    billing: 'usage',
    retryEvent: 'search_retry',
    resultMaxChars: limit,

    // The Key goes in a header only. No attribution headers, as with chat requests.
    request: (key, baseUrl) => ({ url: `${baseUrl}/chat/completions`, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' } }),

    // One query, with the fixed instruction and nothing else: no history, no speaker codes, no ids, no user field.
    searchBody: ({ model, maxTokens, query }) => {
      if (typeof model !== 'string' || !model) throw new TypeError('searchBody: model');
      if (!(Number.isInteger(maxTokens) && maxTokens > 0 && maxTokens <= SEARCH_CEILINGS.maxTokens)) throw new TypeError('searchBody: maxTokens');
      if (typeof query !== 'string' || !query.trim()) throw new TypeError('searchBody: query');
      return {
        model,
        stream: false,
        max_tokens: maxTokens,
        usage: { include: true },
        messages: [
          { role: 'system', content: SEARCH_INSTRUCTION },
          { role: 'user', content: query },
        ],
      };
    },
    requestedModel: (body) => (typeof body?.model === 'string' ? body.model : null),

    parseError,
    classify: classifyWith(limit),
  });
}

export const searchAdapter = createSearchAdapter();
