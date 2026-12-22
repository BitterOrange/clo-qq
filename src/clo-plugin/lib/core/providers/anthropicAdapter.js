// The Anthropic Messages API, as an adapter for modelChat.js. Raw HTTP, no SDK. Pure: no fetch, no cost, no pause.
// The request carries only whitelisted fields: never stream, fallbacks, beta headers, speed, inference_geo, metadata,
// tool_choice or sampling parameters, and no tools but one: Anthropic's server-side web_search, on a turn the gate has
// claimed inline searches for (search provider anthropic-web-search; user's decision, 2026-12-20). Provider text never leaves: error messages, request ids, stop details,
// thinking text and tool bodies stay here; only short scalars come out. docs/provider-contract.md section 3.2.
// Facts marked unverified there are assumptions until the paid probe has seen the real API.
import { DECISION_OFF_EFFORT, modelRow } from './modelLines.js';
import { ANTHROPIC_VERSION, blocksText, MODEL_ID_RULES, noteBlocks, userContent, userContentText } from './registry.js';
import { hostLabel, siteNameOf, sourceOf, SITE_NAME_MAX } from './searchAdapter.js';
import { SEARCH_INLINE_TOOL } from './searchRegistry.js';

// The server tools an inline search may bring into a response: web_search itself, and the code execution that runs it
// with dynamic filtering (web_search_20260209 and later). Any other server tool, or any client tool, fails the turn.
const INLINE_SERVER_TOOLS = new Set(['web_search', 'code_execution', 'bash_code_execution', 'text_editor_code_execution']);
const INLINE_RESULT_BLOCKS = new Set(['web_search_tool_result', 'code_execution_tool_result', 'bash_code_execution_tool_result', 'text_editor_code_execution_tool_result']);
// At most this many cited source names leave the adapter.
const MAX_CITED = 3;
// The error codes a web search result can carry that say the search service failed (the rest are about the request).
const SEARCH_FAILURE_CODES = new Set(['unavailable', 'too_many_requests']);

const MAX_STRING = 128;
// Matched on error.message, which itself never leaves this module. Unverified wording.
const CREDITS_PREFIX = 'Your credit balance is too low';
const SPEND_LIMIT_PREFIX = 'You have reached your specified';
// The tier cap's 429. Where the code sits in the body is unverified, so each plausible place is read.
const SPEND_LIMIT_CODE = 'enforced_spend_limit_reached';

// The error codes that say a picture itself was refused (error.details.error_code; documented, not seen yet).
const IMAGE_ERROR_CODES = new Set(['media_processing_failed', 'image_dimensions_too_large']);

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const shortString = (v) => (typeof v === 'string' && v.length <= MAX_STRING && /^[\w./:@-]+$/.test(v) ? v : null);
const isCount = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const absent = (v) => v === undefined || v === null;
// A count as it is, absent or null as 0, anything else unreadable. Never read as 0: that would settle billed tokens
// below their hold for good.
const optionalCount = (v) => (absent(v) ? 0 : isCount(v) ? v : null);

const result = (kind, reason, over = {}) => ({ kind, reason, status: null, message: null, finishReason: null, usage: null, info: null, ...over });
const infoOf = (status, errorType = null, limitSource = null) => ({ status, error_type: errorType, provider_name: null, provider_code: null, limitSource });

// The written cache tokens: the five-minute part, and the one-hour part or null when the split is unknown (cost.js
// then prices all of it at the one-hour rate and flags it). Null for cacheWrite when nothing can be read.
function cacheWrites(usage) {
  const total = usage.cache_creation_input_tokens;
  const split = usage.cache_creation;
  if (isObj(split)) {
    const m5 = split.ephemeral_5m_input_tokens;
    const h1 = split.ephemeral_1h_input_tokens;
    if (isCount(m5) && isCount(h1) && (absent(total) || total === m5 + h1)) return { cacheWrite: m5, cacheWrite1h: h1 };
  }
  if (isCount(total)) return { cacheWrite: total, cacheWrite1h: null };
  // A split that is there but cannot be read, with no total beside it, may hide real writes: nothing is read as 0.
  if (absent(total) && absent(split)) return { cacheWrite: 0, cacheWrite1h: null };
  return { cacheWrite: null, cacheWrite1h: null };
}

// Nothing is subtracted: input_tokens already excludes the cache tokens, and output_tokens includes thinking.
// cacheWrite1h, geo and speed are always set, to a value or to null: cost.js reads an absent field as "this provider
// has no such field". The usage field names inference_geo and speed are unverified.
export function mapUsage(usage, model) {
  if (!isObj(usage)) return null;
  return {
    input: isCount(usage.input_tokens) ? usage.input_tokens : null,
    output: isCount(usage.output_tokens) ? usage.output_tokens : null,
    cacheRead: optionalCount(usage.cache_read_input_tokens),
    ...cacheWrites(usage),
    costUsd: null,
    model: shortString(model),
    geo: shortString(usage.inference_geo) ?? null,
    speed: shortString(usage.speed) ?? null,
  };
}

function limitSourceOf(status, error) {
  const type = error?.type;
  const message = typeof error?.message === 'string' ? error.message : '';
  if (status === 402 || type === 'billing_error') return 'anthropic_credits';
  if (status === 400 && message.startsWith(CREDITS_PREFIX)) return 'anthropic_credits';
  if (status === 400 && message.startsWith(SPEND_LIMIT_PREFIX)) return 'anthropic_spend_limit';
  if (status === 429 && [error?.details?.error_code, error?.error_code, error?.code].includes(SPEND_LIMIT_CODE)) return 'anthropic_spend_limit';
  // Region, identity or access. Never a refusal: refusals come as a 200 with stop_reason refusal.
  if (status === 403) return 'anthropic_permission';
  return null;
}

// A non-2xx, or a 2xx carrying an error. The body is {type: 'error', error: {type, message}, request_id}; message and
// request_id are matched or ignored here and never returned.
function parseError(status, parsed) {
  const error = isObj(parsed) && isObj(parsed.error) ? parsed.error : null;
  const ok = status >= 200 && status <= 299;
  return result('error', ok ? 'provider_error' : 'http', {
    status,
    info: infoOf(status, shortString(error?.type), limitSourceOf(status, error)),
    usage: isObj(parsed) ? mapUsage(parsed.usage, parsed.model) : null,
    // Only when the error names a picture as the cause, so every other result keeps its fixed keys.
    ...(IMAGE_ERROR_CODES.has(error?.details?.error_code) ? { imageError: true } : {}),
  });
}

const FINISH = { end_turn: 'stop', max_tokens: 'length', refusal: 'refusal', tool_use: 'tool_use', pause_turn: 'pause_turn' };

const isServerTool = (b) => b?.type === 'server_tool_use';
const isServerResult = (b) => typeof b?.type === 'string' && (INLINE_RESULT_BLOCKS.has(b.type) || b.type.endsWith('_tool_result'));

// What an inline search did in one response: the searches it reports (usage.server_tool_use.web_search_requests, or
// null when that cannot be read), the queries it sent (kept in memory for the gate's after-the-fact check, never
// logged), the error codes of failed searches, whether any search came back, and the names of the sources the reply
// cites, each once, at most MAX_CITED, by host label (never a URL or a title). Null when the request offered no search
// and nothing of one is in the response.
function webSearchOf(body, content, offered, replyText = '') {
  const raw = body?.usage?.server_tool_use?.web_search_requests;
  const reported = isCount(raw) && Number.isInteger(raw) ? raw : null;
  const calls = content.filter((b) => isServerTool(b) && b.name === 'web_search');
  if (!offered && calls.length === 0 && reported === null) return null;
  const queries = calls.map((b) => (isObj(b.input) && typeof b.input.query === 'string' ? b.input.query : null)).filter((q) => q !== null);
  const errors = [];
  let results = 0;
  for (const b of content) {
    if (b?.type !== 'web_search_tool_result') continue;
    if (Array.isArray(b.content)) results += 1;
    else if (isObj(b.content) && typeof b.content.error_code === 'string') errors.push(shortString(b.content.error_code) ?? 'other');
  }
  const cited = [];
  const seen = new Set();
  const add = (src) => {
    if (!src || seen.has(src.key)) return;
    seen.add(src.key);
    if (cited.length < MAX_CITED) cited.push(src.name);
  };
  for (const b of content) {
    if (b?.type !== 'text' || !Array.isArray(b.citations)) continue;
    for (const c of b.citations) {
      if (c?.type === 'web_search_result_location') add(sourceOf(c.title, c.url));
    }
  }
  // With dynamic filtering the results reach the model through its code's output, and the reply may come back with no
  // citations, its sources written as Markdown links instead (seen once on the real API, 2026-12-21). Such a link counts
  // only when its host is one this response's tool results returned: a site the search did not give is never named.
  if (offered) for (const src of linkedSources(replyText, returnedOf(content))) add(src);
  return { requests: reported, calls: calls.length, queries, errors, failed: errors.filter((e) => SEARCH_FAILURE_CODES.has(e)).length, results, cited, shape: shapeOf(content) };
}

// The sites this response's tool results returned, by host label, with the title each first came with (null when the
// result carried none): web_search results' url and title, and every URL in a code execution result's output, where
// dynamic filtering puts what the model's code printed. Read only here; nothing of it leaves but the names.
const URL_IN_TEXT = /https?:\/\/[^\s"'<>()\[\]{}`]+/giu;
function returnedOf(content) {
  const out = new Map();
  const put = (url, title = null) => {
    const key = hostLabel(url);
    if (key && !out.has(key)) out.set(key, typeof title === 'string' ? title : null);
    else if (key && out.get(key) === null && typeof title === 'string') out.set(key, title);
  };
  for (const b of content) {
    if (!isServerResult(b)) continue;
    if (b.type === 'web_search_tool_result' && Array.isArray(b.content)) {
      for (const r of b.content) if (isObj(r) && typeof r.url === 'string') put(r.url, r.title);
      continue;
    }
    const c = b.content;
    for (const field of ['stdout', 'content']) {
      const v = isObj(c) ? c[field] : null;
      if (typeof v === 'string') for (const m of v.matchAll(URL_IN_TEXT)) put(m[0]);
    }
  }
  return out;
}

// The sources a reply links in Markdown, [label](url), whose host is among returned: named by the label when it is a
// short plain name (the model's own words), else by the result's title, else by the host label.
const MD_LINK_IN_REPLY = /\[([^\]\n]{1,80})\]\((https?:\/\/[^)\s]+)\)/gu;
function linkedSources(text, returned) {
  const out = [];
  if (typeof text !== 'string' || returned.size === 0) return out;
  for (const m of text.matchAll(MD_LINK_IN_REPLY)) {
    const key = hostLabel(m[2]);
    if (!key || !returned.has(key)) continue;
    out.push({ key, name: plainLabel(m[1]) ?? siteNameOf(returned.get(key)) ?? key });
  }
  return out;
}
function plainLabel(label) {
  const l = String(label).replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/gu, ' ').trim();
  if (!l || [...l].length > SITE_NAME_MAX || /[a-z0-9-]\.[a-z]{2,}/i.test(l) || /[\/\\<>@\[\]{}()`*#=]/u.test(l) || !/[\p{L}\p{N}]/u.test(l)) return null;
  return l;
}

// The structure of a response with a search, for the log: one token per block, in order, never any text. t text
// (t+cN with N citations), th thinking, s:<tool> a server tool call (by its name, if it is one an inline search brings),
// r:<type> a server tool result (its type without "_tool_result"), with #<n> for a list of n items, !<code> for an
// error code and =<n> for a return code. Cut to the log's value limit. Added after the first real runs (2026-12-20):
// the response of dynamic filtering is unverified.
const SHAPE_MAX = 120;
function shapeOf(content) {
  const tokens = content.map((b) => {
    const type = typeof b?.type === 'string' ? b.type : '?';
    if (type === 'text') return Array.isArray(b.citations) && b.citations.length > 0 ? `t+c${b.citations.length}` : 't';
    if (type === 'thinking' || type === 'redacted_thinking') return 'th';
    if (type === 'server_tool_use') return `s:${INLINE_SERVER_TOOLS.has(b.name) ? b.name : 'other'}`;
    if (isServerResult(b)) {
      let t = `r:${(shortString(type) ?? 'other').replace(/_tool_result$/, '')}`;
      const c = b.content;
      if (isObj(c)) {
        const code = shortString(c.error_code);
        if (code) t += `!${code}`;
        if (Number.isInteger(c.return_code)) t += `=${c.return_code}`;
      } else if (Array.isArray(c)) {
        t += `#${c.length}`;
      }
      return t;
    }
    return (shortString(type) ?? 'other').slice(0, 24);
  });
  const all = tokens.join(',');
  return all.length <= SHAPE_MAX ? all : `${all.slice(0, SHAPE_MAX - 3)}...`;
}

// A 2xx. Text blocks are joined in order; thinking and redacted_thinking blocks, and any other block, are dropped.
// With a web search in the response, only the text after its last server tool block is the reply: what comes before
// is the model saying it will search. stop_details is never read. requested: the adapter's requestInfo of the body.
function classify(status, body, requestedModel, requested = null) {
  if (body === null) return result('error', 'bad_body', { status, info: infoOf(status) });
  if (isObj(body) && body.type === 'error') return parseError(status, body);
  const out = { status, message: null, finishReason: null, usage: null, info: null, webSearch: null };
  if (!isObj(body)) return { ...out, kind: 'error', reason: 'no_choice' };
  out.usage = mapUsage(body.usage, body.model);
  const stop = body.stop_reason;
  out.finishReason = Object.hasOwn(FINISH, stop) ? FINISH[stop] : shortString(stop);
  if (!Array.isArray(body.content)) return { ...out, kind: 'error', reason: 'no_choice' };
  const offered = requested?.webSearch === true;
  let lastServer = -1;
  body.content.forEach((b, i) => {
    if (isServerTool(b) || isServerResult(b)) lastServer = i;
  });
  const texts = body.content.filter((b, i) => i > lastServer && b?.type === 'text' && typeof b.text === 'string').map((b) => b.text);
  out.webSearch = webSearchOf(body, body.content, offered, texts.join(''));
  const toolCalls = body.content.filter((b) => b?.type === 'tool_use').length;
  // A server tool the request did not offer, or one an inline search never brings, is a tool call like any other.
  const strayServer = body.content.filter((b) => isServerTool(b) && (!offered || !INLINE_SERVER_TOOLS.has(b.name))).length;
  out.message = { content: texts.length > 0 ? texts.join('') : null, refusal: stop === 'refusal', toolCalls: toolCalls + strayServer };
  if (stop === 'refusal') return { ...out, kind: 'refusal', reason: 'refusal' };
  if (toolCalls > 0 || strayServer > 0 || stop === 'tool_use') return { ...out, kind: 'error', reason: 'tool_calls' };
  // pause_turn (the server's own loop stopped before the turn ended) falls in here: it is not resumed, and the turn
  // fails with its search counts kept (the user confirmed it, 2026-12-20).
  if (stop !== 'end_turn' && stop !== 'max_tokens') return { ...out, kind: 'error', reason: 'finish_reason' };
  // Unverified: that body.model echoes the bare id that was asked for.
  if (requestedModel && body.model !== requestedModel) return { ...out, kind: 'error', reason: 'model_mismatch' };
  return { ...out, kind: 'ok', reason: null };
}

// The model's row in modelLines.js: only a bare id that is in the table is ever sent.
function checkCommon({ model, maxTokens, system, user }) {
  const row = typeof model === 'string' && MODEL_ID_RULES.anthropic.test(model) ? modelRow(model) : null;
  if (!row || row.id !== model) throw new TypeError('anthropic: model id');
  if (!Number.isInteger(maxTokens) || maxTokens <= 0) throw new TypeError('anthropic: maxTokens');
  if (typeof system !== 'string' || typeof user !== 'string') throw new TypeError('anthropic: system and user are strings');
  return row;
}

export const anthropicAdapter = Object.freeze({
  kind: 'anthropic',
  retryEvent: 'anthropic_retry',
  idRule: MODEL_ID_RULES.anthropic,

  // Exactly these three headers: the Key in a header only, the pinned API version, no beta header.
  request: (key, baseUrl) => ({
    url: `${baseUrl}/v1/messages`,
    headers: { 'x-api-key': key, 'anthropic-version': ANTHROPIC_VERSION, 'content-type': 'application/json' },
  }),

  // The main turn, the same shape on every model: no thinking key (each 5.x model then thinks adaptively; on Fable and
  // Opus 5.5 it cannot be turned off), so effort is the control. One cache breakpoint, at the end of the system block,
  // with the default five-minute lifetime.
  // systemNote: a turn's search notes, as a second block after the cache breakpoint (see the OpenRouter adapter).
  // webSearch: { maxUses } on a turn with inline searches claimed: the one tool, web_search, capped at that many. Its
  // version runs dynamic filtering (code execution on Anthropic's side), the default the user chose (2026-12-20).
  // images: the turn's pictures, as base64 blocks before the message text; the QQ address is never sent.
  turnBody({ model, effort, maxTokens, system, user, systemNote, webSearch, images }) {
    const row = checkCommon({ model, maxTokens, system, user });
    if (!row.primaryEfforts.includes(effort)) throw new TypeError('anthropic: primary effort');
    const body = {
      model,
      max_tokens: maxTokens,
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }, ...noteBlocks(systemNote)],
      messages: [{ role: 'user', content: userContent(user, images, (i) => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } })) }],
      output_config: { effort },
    };
    if (webSearch !== undefined && webSearch !== null) {
      const maxUses = webSearch?.maxUses;
      if (!Number.isInteger(maxUses) || maxUses < 1) throw new TypeError('anthropic: web search max uses');
      body.tools = [{ type: SEARCH_INLINE_TOOL, name: 'web_search', max_uses: maxUses }];
    }
    return body;
  },

  // What the classifier needs to know of the request: whether it offered the web search tool.
  requestInfo: (body) => ({ webSearch: Array.isArray(body?.tools) && body.tools.some((t) => t?.name === 'web_search') }),

  // The decision call. On a model that can turn thinking off, effort 'none' only, sent as that model's thinking-off
  // type (disabled, or between_tools on Sonnet 5.5) at a low effort, so thinking cannot use up the small max_tokens.
  // On a model that cannot (Fable, Opus 5.5), effort low, medium or high with no thinking key: it thinks, and the
  // config needs a larger max_tokens for it. Seen once with a real API (2026-12-03): Haiku 5.5 with disabled and a
  // format. Every other model's decision body is unverified.
  decisionBody({ model, effort, maxTokens, system, user, schema }) {
    const row = checkCommon({ model, maxTokens, system, user });
    if (!row.decisionEfforts.includes(effort)) throw new TypeError('anthropic: decision effort');
    if (!isObj(schema?.schema)) throw new TypeError('anthropic: decision schema');
    const off = effort === 'none';
    if (off && !(row.thinkingOff && row.thinkingOff.efforts.includes(DECISION_OFF_EFFORT))) throw new TypeError('anthropic: decision effort');
    const body = {
      model,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user', content: user }],
    };
    if (off) body.thinking = { type: row.thinkingOff.type };
    body.output_config = { effort: off ? DECISION_OFF_EFFORT : effort, format: { type: 'json_schema', schema: schema.schema } };
    return body;
  },

  // The system string as sent: the plain string of a decision, or the one text block of a turn. '' for anything else,
  // so a check that reads it fails closed.
  systemTextOf(body) {
    const s = body?.system;
    if (typeof s === 'string') return s;
    return blocksText(s);
  },
  userTextOf(body) {
    const m = Array.isArray(body?.messages) ? body.messages[0] : undefined;
    return m?.role === 'user' ? userContentText(m.content) : '';
  },
  requestedModel: (body) => (typeof body?.model === 'string' ? body.model : null),

  parseError,
  classify,
});
