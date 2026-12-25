// The Anthropic Messages adapter's own shapes: headers, body whitelist, thinking rules per model role, stop reasons,
// usage with the cache-write split, the error table, and that no provider text or request id leaves it. Pure calls
// plus a scripted fetch through the real transport. No network, no real Key.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { anthropicAdapter as A, CODE_ERR_CODES, mapUsage } from '../../src/clo-plugin/lib/core/providers/anthropicAdapter.js';
import { createChatClient } from '../../src/clo-plugin/lib/core/providers/modelChat.js';
import { ANTHROPIC_EFFORTS, ANTHROPIC_VERSION } from '../../src/clo-plugin/lib/core/providers/registry.js';
import { MODEL_IDS, MODEL_TABLE } from '../../src/clo-plugin/lib/core/providers/modelLines.js';
import { takeWebLinks } from '../../src/clo-plugin/lib/core/providers/searchAdapter.js';
import { checkResult } from '../fixtures/fake-adapter.mjs';
import { FAKE_ANTHROPIC_KEY } from '../harness/fake-keys.mjs';

const SECRET = 'PROVIDER-SECRET-TEXT';
const REQ_ID = 'req_011SECRETREQUESTID';
const BASE = 'http://127.0.0.1:9';
const OPUS = 'claude-opus-5-5';
const HAIKU = 'claude-haiku-5-5';
const SYSTEM = '你叫可洛。\n<!-- clo-content-scope:begin -->\n"引号" \\ 🌙\n<!-- clo-content-scope:end -->\n';
const SCHEMA = { name: 'clo_decision', schema: { type: 'object', additionalProperties: false, required: ['action'], properties: { action: { type: 'string', enum: ['reply', 'skip'] } } } };
const WHITELIST = ['model', 'max_tokens', 'system', 'messages', 'output_config', 'thinking'];
const NEVER = ['stream', 'fallbacks', 'speed', 'inference_geo', 'metadata', 'tools', 'tool_choice', 'temperature', 'top_p', 'top_k', 'service_tier', 'betas', 'stop_sequences'];
const forbiddenIn = (body) => [...Object.keys(body).filter((k) => !WHITELIST.includes(k)), ...NEVER.filter((k) => JSON.stringify(body).includes(`"${k}"`))];

const turn = (over = {}) => A.turnBody({ model: OPUS, effort: 'low', maxTokens: 3000, system: SYSTEM, user: 'hi', ...over });
const decision = (over = {}) => A.decisionBody({ model: HAIKU, effort: 'none', maxTokens: 200, system: 'judge', user: '{"x":1}', schema: SCHEMA, ...over });
const message = (over = {}) => ({
  id: 'msg_1', type: 'message', role: 'assistant', model: OPUS,
  content: [{ type: 'text', text: '好的。' }], stop_reason: 'end_turn', stop_details: null,
  usage: { input_tokens: 900, output_tokens: 40, cache_read_input_tokens: 0, cache_creation_input_tokens: 4000, cache_creation: { ephemeral_5m_input_tokens: 4000, ephemeral_1h_input_tokens: 0 }, inference_geo: 'global', speed: 'standard' },
  ...over,
});
const errorBody = (type, msg = SECRET, extra = {}) => ({ type: 'error', error: { type, message: msg, ...extra }, request_id: REQ_ID });
const leaks = (r) => ['SECRET', REQ_ID, 'sig-'].filter((s) => JSON.stringify(r).includes(s));

test('request: the Messages URL and exactly three headers, the Key in its header only', () => {
  const { url, headers } = A.request(FAKE_ANTHROPIC_KEY, BASE);
  assert.equal(url, `${BASE}/v1/messages`);
  assert.deepEqual(Object.keys(headers).sort(), ['anthropic-version', 'content-type', 'x-api-key']);
  // Never printed, even on failure: compared, not shown.
  assert.ok(headers['x-api-key'] === FAKE_ANTHROPIC_KEY);
  assert.equal(headers['anthropic-version'], ANTHROPIC_VERSION);
  assert.equal(headers['content-type'], 'application/json');
  assert.equal(url.includes(FAKE_ANTHROPIC_KEY), false);
  assert.equal(Object.keys(headers).some((h) => /beta|authorization/i.test(h)), false);
});

test('turn body: the whitelist only, the system string byte-exact in one cached block, no thinking key', () => {
  const body = turn();
  assert.deepEqual(body, {
    model: OPUS,
    max_tokens: 3000,
    system: [{ type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: 'hi' }],
    output_config: { effort: 'low' },
  });
  assert.deepEqual(forbiddenIn(body), []);
  assert.equal(Object.hasOwn(body, 'thinking'), false);
  assert.equal(JSON.stringify(body).match(/cache_control/g).length, 1);
  assert.equal(A.systemTextOf(body), SYSTEM);
  assert.equal(JSON.parse(JSON.stringify(body)).system[0].text, SYSTEM);
  // Positive control: the check does see a forbidden key.
  assert.deepEqual(forbiddenIn({ ...body, stream: false }), ['stream', 'stream']);
  assert.ok(forbiddenIn({ ...body, output_config: { effort: 'low', speed: 'fast' } }).includes('speed'));
});

test('turn body: Opus efforts only, never none; Anthropic model ids only', () => {
  for (const effort of ANTHROPIC_EFFORTS.primary) assert.equal(turn({ effort }).output_config.effort, effort);
  for (const effort of ['none', 'minimal', '', undefined, 'LOW']) assert.throws(() => turn({ effort }), TypeError, String(effort));
  for (const model of ['anthropic/claude-opus-5.5', 'claude-opus-latest', 'claude-opus-5-5-20261001', 'gpt-5', 'claude-mythos-5-1', 'claude-opus-4-8', 'claude-opus-5-7', '']) {
    assert.throws(() => turn({ model }), TypeError, model);
  }
  for (const maxTokens of [0, -1, 1.5, '3000', null]) assert.throws(() => turn({ maxTokens }), TypeError, String(maxTokens));
  assert.equal(turn({ model: 'claude-sonnet-5-5' }).model, 'claude-sonnet-5-5', 'control: another Anthropic line passes');
});

test('decision body: thinking disabled at effort low with the schema as format, effort none only', () => {
  const body = decision();
  assert.deepEqual(body, {
    model: HAIKU,
    max_tokens: 200,
    system: 'judge',
    messages: [{ role: 'user', content: '{"x":1}' }],
    thinking: { type: 'disabled' },
    output_config: { effort: 'low', format: { type: 'json_schema', schema: SCHEMA.schema } },
  });
  assert.equal(body.output_config.format.schema, SCHEMA.schema, 'the same schema object, not a copy');
  assert.deepEqual(forbiddenIn(body), []);
  assert.equal(A.systemTextOf(body), 'judge');
  for (const effort of ['low', 'medium', 'high', 'max', undefined]) assert.throws(() => decision({ effort }), TypeError, String(effort));
  assert.throws(() => decision({ schema: { name: 'x' } }), TypeError);
});

// Per model (modelLines.js): the turn body has the same shape on every model; the decision turns thinking off with the
// model's own type, or, on a model that always thinks, sends no thinking key at the configured effort.
test('every model of the table: the turn body has one shape; the decision follows the model\'s thinking rule', () => {
  const opusTurn = turn();
  for (const model of MODEL_IDS) {
    const body = turn({ model });
    assert.deepEqual(body, { ...opusTurn, model }, model);
    assert.equal(Object.hasOwn(body, 'thinking'), false, model);
    assert.deepEqual(forbiddenIn(body), [], model);
    for (const effort of MODEL_TABLE[model].primaryEfforts) assert.equal(turn({ model, effort }).output_config.effort, effort);
    assert.throws(() => turn({ model, effort: 'none' }), TypeError, `${model}: no none on the primary`);
  }
  const base = { max_tokens: 200, system: 'judge', messages: [{ role: 'user', content: '{"x":1}' }] };
  const format = { type: 'json_schema', schema: SCHEMA.schema };
  // Haiku 5.5: exactly the body the paid probe saw (the existing pinned shape above).
  assert.deepEqual(decision(), { model: HAIKU, ...base, thinking: { type: 'disabled' }, output_config: { effort: 'low', format } });
  assert.deepEqual(decision({ model: 'claude-sonnet-5-5' }), { model: 'claude-sonnet-5-5', ...base, thinking: { type: 'between_tools' }, output_config: { effort: 'low', format } });
  for (const model of ['claude-opus-5', 'claude-sonnet-5']) {
    assert.deepEqual(decision({ model }), { model, ...base, thinking: { type: 'disabled' }, output_config: { effort: 'low', format } }, model);
  }
  for (const model of ['claude-fable-5-2', 'claude-fable-5-1', 'claude-fable-5', 'claude-opus-5-5']) {
    assert.throws(() => decision({ model }), TypeError, `${model}: none is refused, it always thinks`);
    const body = decision({ model, effort: 'low', maxTokens: 2000 });
    assert.deepEqual(body, { model, ...base, max_tokens: 2000, output_config: { effort: 'low', format } }, model);
    assert.equal(Object.hasOwn(body, 'thinking'), false);
    assert.deepEqual(forbiddenIn(body), []);
    for (const effort of ['medium', 'high']) assert.equal(decision({ model, effort, maxTokens: 2000 }).output_config.effort, effort);
    for (const effort of ['xhigh', 'max']) assert.throws(() => decision({ model, effort, maxTokens: 2000 }), TypeError, `${model} ${effort}`);
  }
  // Control in the same run: a model that can turn thinking off refuses low (only none) on the decision.
  for (const model of ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5', 'claude-sonnet-5']) assert.throws(() => decision({ model, effort: 'low' }), TypeError, model);
  for (const model of ['claude-mythos-5-2', 'claude-haiku-4-5', 'anthropic/claude-haiku-5.5']) assert.throws(() => decision({ model }), TypeError, model);
});

test('content: text blocks joined in order; thinking and redacted thinking dropped', () => {
  const r = A.classify(200, message({
    content: [
      { type: 'thinking', thinking: SECRET, signature: 'sig-1' },
      { type: 'text', text: '第一段。' },
      { type: 'redacted_thinking', data: SECRET },
      { type: 'text', text: '第二段。' },
    ],
  }), OPUS);
  assert.equal(r.kind, 'ok');
  assert.deepEqual(r.message, { content: '第一段。第二段。', refusal: false, toolCalls: 0 });
  assert.deepEqual(leaks(r), []);
  assert.deepEqual(checkResult(r), []);
});

test('refusal at 200: a refusal Result, the stop details explanation left behind', () => {
  const body = message({ content: [], stop_reason: 'refusal', stop_details: { type: 'refusal', category: 'cyber', explanation: SECRET } });
  const r = A.classify(200, body, OPUS);
  assert.deepEqual([r.kind, r.reason, r.finishReason], ['refusal', 'refusal', 'refusal']);
  assert.equal(r.message.refusal, true);
  assert.equal(r.message.content, null);
  assert.notEqual(r.usage, null, 'a refusal is billed, so its usage is kept');
  assert.deepEqual(leaks(r), []);
  assert.equal(JSON.stringify(body).includes(SECRET), true, 'control: the body carried the explanation');
});

test('stop reasons: max_tokens is length, tool_use and anything else are errors', () => {
  const length = A.classify(200, message({ stop_reason: 'max_tokens' }), OPUS);
  assert.deepEqual([length.kind, length.finishReason], ['ok', 'length']);
  // Thinking used up the budget before any text.
  const empty = A.classify(200, message({ stop_reason: 'max_tokens', content: [{ type: 'thinking', thinking: '', signature: 'sig-2' }] }), OPUS);
  assert.deepEqual([empty.kind, empty.finishReason, empty.message.content], ['ok', 'length', null]);
  const tool = A.classify(200, message({ stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't', name: 'x', input: { q: SECRET } }] }), OPUS);
  assert.deepEqual([tool.kind, tool.reason, tool.message.toolCalls], ['error', 'tool_calls', 1]);
  assert.deepEqual(leaks(tool), []);
  for (const stop of ['pause_turn', 'stop_sequence', 'model_context_window_exceeded', null, undefined, 42]) {
    const r = A.classify(200, message({ stop_reason: stop }), OPUS);
    assert.deepEqual([r.kind, r.reason], ['error', 'finish_reason'], String(stop));
  }
  assert.equal(A.classify(200, message(), OPUS).finishReason, 'stop', 'control: end_turn is a stop');
});

test('model: a different model echoed back is a mismatch', () => {
  assert.equal(A.classify(200, message({ model: HAIKU }), OPUS).reason, 'model_mismatch');
  assert.equal(A.classify(200, message({ model: undefined }), OPUS).reason, 'model_mismatch');
  assert.equal(A.classify(200, message(), OPUS).kind, 'ok', 'control: the same model');
});

test('bodies with no answer: not JSON is bad_body, no content array is no_choice', () => {
  const bad = A.classify(200, null, OPUS);
  assert.deepEqual([bad.kind, bad.reason, bad.info?.status], ['error', 'bad_body', 200]);
  for (const body of [{}, { content: 'text' }, 7, 'x', []]) {
    const r = A.classify(200, body, OPUS);
    assert.deepEqual([r.kind, r.reason], ['error', 'no_choice'], JSON.stringify(body));
    assert.deepEqual(checkResult(r), []);
  }
});

test('usage: nothing subtracted, the five-minute and one-hour writes split, geo and speed always set', () => {
  assert.deepEqual(mapUsage(message().usage, OPUS), { input: 900, output: 40, cacheRead: 0, cacheWrite: 4000, cacheWrite1h: 0, costUsd: null, model: OPUS, geo: 'global', speed: 'standard' });
  const split = mapUsage({ input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 3000, cache_creation_input_tokens: 700, cache_creation: { ephemeral_5m_input_tokens: 500, ephemeral_1h_input_tokens: 200 } }, OPUS);
  assert.deepEqual([split.input, split.cacheRead, split.cacheWrite, split.cacheWrite1h, split.geo, split.speed], [10, 3000, 500, 200, null, null]);
  // No split, or a split that does not add up: all of the total, unsplit.
  assert.deepEqual(['cacheWrite', 'cacheWrite1h'].map((k) => mapUsage({ input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 700 }, OPUS)[k]), [700, null]);
  assert.deepEqual(['cacheWrite', 'cacheWrite1h'].map((k) => mapUsage({ input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 700, cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 100 } }, OPUS)[k]), [700, null]);
  // The split alone, with no total.
  assert.deepEqual(['cacheWrite', 'cacheWrite1h'].map((k) => mapUsage({ input_tokens: 1, output_tokens: 1, cache_creation: { ephemeral_5m_input_tokens: 9, ephemeral_1h_input_tokens: 1 } }, OPUS)[k]), [9, 1]);
  // Nothing written at all: zero, and no split to report.
  assert.deepEqual(['cacheRead', 'cacheWrite', 'cacheWrite1h'].map((k) => mapUsage({ input_tokens: 1, output_tokens: 1 }, OPUS)[k]), [0, 0, null]);
  assert.deepEqual(['cacheRead', 'cacheWrite'].map((k) => mapUsage({ input_tokens: 1, output_tokens: 1, cache_read_input_tokens: null, cache_creation_input_tokens: null }, OPUS)[k]), [0, 0]);
});

test('usage: an unreadable count is never read as 0', () => {
  for (const bad of ['5', -1, Number.NaN, Infinity, {}, null]) {
    const u = mapUsage({ input_tokens: bad, output_tokens: bad }, OPUS);
    assert.deepEqual([u.input, u.output], [null, null], String(bad));
  }
  assert.equal(mapUsage({ input_tokens: 1, output_tokens: 1, cache_read_input_tokens: '9' }, OPUS).cacheRead, null);
  assert.equal(mapUsage({ input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: -3 }, OPUS).cacheWrite, null);
  // A split that is there but cannot be read, and no total: the writes are unknown, not zero.
  assert.equal(mapUsage({ input_tokens: 1, output_tokens: 1, cache_creation: { ephemeral_5m_input_tokens: 'x', ephemeral_1h_input_tokens: 0 } }, OPUS).cacheWrite, null);
  assert.equal(mapUsage({ input_tokens: 1, output_tokens: 1, cache_creation: 'x' }, OPUS).cacheWrite, null);
  for (const none of [undefined, null, [], 'x']) assert.equal(mapUsage(none, OPUS), null, 'no usage is null, never free');
  // Geo and speed: short scalars or null, never the raw value.
  const odd = mapUsage({ input_tokens: 1, output_tokens: 1, inference_geo: `us ${SECRET} with spaces`, speed: { x: 1 } }, OPUS);
  assert.deepEqual([odd.geo, odd.speed], [null, null]);
  assert.deepEqual([mapUsage({ input_tokens: 1, output_tokens: 1, inference_geo: 'us', speed: 'fast' }, OPUS).geo, mapUsage({ input_tokens: 1, output_tokens: 1, speed: 'fast' }, OPUS).speed], ['us', 'fast'], 'control: real values pass');
  assert.equal(mapUsage({ input_tokens: 1, output_tokens: 1 }, `bad model ${SECRET}`).model, null);
});

test('errors: each row of the table, and never a refusal', () => {
  const table = [
    [402, errorBody('billing_error'), 'anthropic_credits'],
    [400, errorBody('invalid_request_error', 'Your credit balance is too low to access the Anthropic API.'), 'anthropic_credits'],
    [400, errorBody('invalid_request_error', 'You have reached your specified workspace API usage limits.'), 'anthropic_spend_limit'],
    [429, errorBody('rate_limit_error', SECRET, { details: { error_code: 'enforced_spend_limit_reached' } }), 'anthropic_spend_limit'],
    [403, errorBody('permission_error'), 'anthropic_permission'],
    [403, null, 'anthropic_permission'],
    [400, errorBody('invalid_request_error'), null],
    [401, errorBody('authentication_error'), null],
    [404, errorBody('not_found_error'), null],
    [413, errorBody('request_too_large'), null],
    [429, errorBody('rate_limit_error'), null],
    [500, errorBody('api_error'), null],
    [529, errorBody('overloaded_error'), null],
    [500, null, null],
  ];
  for (const [status, body, limitSource] of table) {
    const r = A.parseError(status, body);
    const label = `${status} ${body?.error?.type ?? 'no body'}`;
    assert.deepEqual([r.kind, r.reason], ['error', 'http'], label);
    assert.equal(r.info.limitSource, limitSource, label);
    assert.equal(r.info.status, status, label);
    assert.equal(r.info.error_type, body?.error?.type ?? null, label);
    assert.deepEqual([r.info.provider_name, r.info.provider_code], [null, null], label);
    assert.deepEqual(leaks(r), [], label);
    assert.deepEqual(checkResult(r), [], label);
  }
  // The prefixes are matched at the start only, and only on a 400.
  assert.equal(A.parseError(400, errorBody('invalid_request_error', `x Your credit balance is too low`)).info.limitSource, null);
  assert.equal(A.parseError(500, errorBody('api_error', 'You have reached your specified limit')).info.limitSource, null);
  // A 2xx carrying an error is provider_error, through classify too.
  assert.deepEqual([A.parseError(200, errorBody('api_error')).reason, A.classify(200, errorBody('api_error'), OPUS).reason], ['provider_error', 'provider_error']);
  // A billed error keeps its usage.
  assert.equal(A.parseError(500, { ...errorBody('api_error'), usage: { input_tokens: 10, output_tokens: 0 } }).usage.input, 10);
  // Positive control: the bodies did carry the text and the request id.
  assert.equal(JSON.stringify(errorBody('api_error')).includes(REQ_ID), true);
});

test('through the transport: the exact bytes and headers go out, 529 and 429 are not retried, a connect retry logs anthropic_retry', async () => {
  const calls = [];
  const logs = [];
  let script = [];
  const c = createChatClient({
    adapter: A,
    fetch: async (url, init) => {
      calls.push({ url, init });
      const next = script.shift();
      if (next instanceof Error) throw next;
      return new Response(JSON.stringify(next.body), { status: next.status, headers: { 'content-type': 'application/json' } });
    },
    getKey: () => FAKE_ANTHROPIC_KEY,
    getBaseUrl: () => BASE,
    log: (event, data) => logs.push({ event, ...data }),
    retryDelayMs: 0,
  });
  const body = turn();
  const deadlineAt = Date.now() + 60000;

  script = [{ status: 200, body: message() }];
  const ok = await c.post(body, { deadlineAt });
  assert.equal(ok.kind, 'ok');
  assert.equal(calls[0].init.body, JSON.stringify(body));
  assert.ok(isDeepStrictEqual(calls[0].init.headers, A.request(FAKE_ANTHROPIC_KEY, BASE).headers));
  assert.equal(calls[0].init.redirect, 'error');

  for (const [status, type] of [[529, 'overloaded_error'], [429, 'rate_limit_error'], [500, 'api_error']]) {
    calls.length = 0;
    script = [{ status, body: errorBody(type) }, { status: 200, body: message() }];
    const r = await c.post(body, { deadlineAt, beforeRetry: async () => true });
    assert.deepEqual([r.kind, r.reason, calls.length], ['error', 'http', 1], String(status));
  }

  calls.length = 0;
  script = [new TypeError('fetch failed', { cause: Object.assign(new Error(`connect ECONNREFUSED ${SECRET}`), { code: 'ECONNREFUSED', syscall: 'connect' }) }), { status: 200, body: message() }];
  const retried = await c.post(body, { deadlineAt });
  assert.deepEqual([retried.kind, calls.length], ['ok', 2]);
  assert.deepEqual(logs, [{ event: 'anthropic_retry', attempt: 2, reason: 'connect' }]);
  assert.equal(JSON.stringify(logs).includes(SECRET), false);
  assert.equal(JSON.stringify([ok, retried]).includes(FAKE_ANTHROPIC_KEY), false, 'the Key never comes back in a Result');
});

// ---- The inline search (search provider anthropic-web-search) ----

const searchTurn = (maxUses = 2) => turn({ webSearch: { maxUses } });
const req = (body) => A.requestInfo(body);
const serverUse = (id, query) => ({ type: 'server_tool_use', id, name: 'web_search', input: { query } });
const searchResult = (id, results = [{ type: 'web_search_result', url: 'https://news.mocknews.com/a', title: `T ${SECRET}`, encrypted_content: 'sig-ENC', page_age: null }]) => ({ type: 'web_search_tool_result', tool_use_id: id, content: results });
const cited = (text, url) => ({ type: 'text', text, citations: [{ type: 'web_search_result_location', url, title: `T ${SECRET}`, cited_text: `${SECRET} cited`, encrypted_index: 'sig-IDX' }] });
const withSearch = (content, over = {}) => message({ content, usage: { ...message().usage, server_tool_use: { web_search_requests: content.filter((b) => b.type === 'server_tool_use' && b.name === 'web_search').length } }, ...over });

test('turn body with the inline search: one tool, web_search at the pinned version, capped; no other tool field', () => {
  const body = searchTurn(2);
  assert.deepEqual(body.tools, [{ type: 'web_search_20260318', name: 'web_search', max_uses: 2 }]);
  assert.equal(Object.hasOwn(body, 'tool_choice'), false);
  assert.deepEqual(req(body), { webSearch: true });
  // Control: the body without it is the body it always was.
  assert.equal(Object.hasOwn(turn(), 'tools'), false);
  assert.deepEqual(req(turn()), { webSearch: false });
  for (const bad of [0, -1, 1.5, '2', null]) assert.throws(() => turn({ webSearch: { maxUses: bad } }), /web search/, String(bad));
});

test('a response with a search: the reply is the text after the last server block, the count from usage, cited names only, nothing secret leaves', () => {
  const body = withSearch([
    { type: 'text', text: '我查一下。' },
    serverUse('srvtoolu_1', 'F1 比赛 结果'),
    searchResult('srvtoolu_1'),
    cited('冠军是某车手。', 'https://news.mocknews.com/a'),
    cited('另一来源。', 'https://www.example.org/b'),
  ]);
  const r = A.classify(200, body, OPUS, req(searchTurn()));
  checkResult(r);
  assert.equal(r.kind, 'ok');
  assert.equal(r.message.content, '冠军是某车手。另一来源。', 'the preamble before the search is not the reply');
  assert.equal(r.message.toolCalls, 0);
  assert.deepEqual(r.webSearch, {
    requests: 1, calls: 1, queries: ['F1 比赛 结果'], errors: [], failed: 0, results: 1, cited: ['mocknews', 'example'], shape: 't,s:web_search,r:web_search#1,t+c1,t+c1',
    citedBy: 'citations', nested: 0, codeRuns: 0, codeFailed: 0, codeErr: null, runs: null, hosts: 1, replyBlocks: 2, cites: 2, citesOther: 0, links: 0, linksHit: 0,
    sites: new Map([['news.mocknews.com', 'mocknews']]),
  });
  // The query is kept for the gate's check, never anything else of the provider's.
  assert.deepEqual(leaks({ ...r, webSearch: { ...r.webSearch, queries: [] } }), []);
  assert.equal(JSON.stringify(r).includes('https://'), false, 'no URL leaves');
});

test('search errors are counted by code, the service failures apart; dynamic filtering blocks pass; a stray server tool fails the turn', () => {
  const failing = withSearch([
    serverUse('srvtoolu_1', 'q1'),
    { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: { type: 'web_search_tool_result_error', error_code: 'unavailable' } },
    serverUse('srvtoolu_2', 'q2'),
    { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_2', content: { type: 'web_search_tool_result_error', error_code: 'max_uses_exceeded' } },
    { type: 'text', text: '这次联网失败了。' },
  ]);
  const r = A.classify(200, failing, OPUS, req(searchTurn()));
  assert.equal(r.kind, 'ok');
  assert.deepEqual([r.webSearch.errors, r.webSearch.failed, r.webSearch.results], [['unavailable', 'max_uses_exceeded'], 1, 0]);
  // Dynamic filtering: code execution runs the search on Anthropic's side.
  const filtered = withSearch([
    { type: 'server_tool_use', id: 'srvtoolu_c', name: 'code_execution', input: { code: 'x' } },
    { ...serverUse('srvtoolu_1', 'q'), caller: { type: 'code_execution_20260120', tool_id: 'srvtoolu_c' } },
    searchResult('srvtoolu_1'),
    { type: 'code_execution_tool_result', tool_use_id: 'srvtoolu_c', content: { type: 'code_execution_result', stdout: SECRET } },
    { type: 'text', text: '答案。' },
  ]);
  const f = A.classify(200, filtered, OPUS, req(searchTurn()));
  assert.deepEqual([f.kind, f.message.content, f.webSearch.calls], ['ok', '答案。', 1]);
  assert.equal(JSON.stringify({ ...f, webSearch: null }).includes(SECRET), false);
  // A server tool an inline search never brings, or any server tool on a request that offered none.
  const stray = withSearch([{ type: 'server_tool_use', id: 'srvtoolu_x', name: 'web_fetch', input: { url: 'https://x' } }, { type: 'text', text: 'x' }]);
  assert.deepEqual([A.classify(200, stray, OPUS, req(searchTurn())).kind, A.classify(200, stray, OPUS, req(searchTurn())).reason], ['error', 'tool_calls']);
  const unasked = withSearch([serverUse('srvtoolu_1', 'q'), searchResult('srvtoolu_1'), { type: 'text', text: 'x' }]);
  assert.equal(A.classify(200, unasked, OPUS, req(turn())).reason, 'tool_calls', 'no tool was offered');
  assert.equal(A.classify(200, unasked, OPUS, req(searchTurn())).kind, 'ok', 'control: offered, the same response is fine');
});

test('pause_turn fails the turn with its count kept; no usage count reads as unknown; a turn without the tool has no search record', () => {
  const paused = withSearch([serverUse('srvtoolu_1', 'q'), searchResult('srvtoolu_1')], { stop_reason: 'pause_turn' });
  const p = A.classify(200, paused, OPUS, req(searchTurn()));
  assert.deepEqual([p.kind, p.reason, p.webSearch.requests], ['error', 'finish_reason', 1]);
  const noCount = message({ content: [serverUse('srvtoolu_1', 'q'), searchResult('srvtoolu_1'), { type: 'text', text: 'x' }] });
  assert.equal(A.classify(200, noCount, OPUS, req(searchTurn())).webSearch.requests, null);
  assert.equal(A.classify(200, message(), OPUS, req(turn())).webSearch, null);
  assert.equal(A.classify(200, message(), OPUS, req(searchTurn())).webSearch.requests, null, 'offered, unused, no count field: unknown');
});

test('the shape of a search response: block types, tool names, list sizes, error and return codes; never text, URLs or queries', () => {
  const content = [
    { type: 'text', text: '我查一下。' },
    { type: 'server_tool_use', id: 'srvtoolu_1', name: 'code_execution', input: { code: 'SECRET_CODE' } },
    { type: 'server_tool_use', id: 'srvtoolu_2', name: 'web_search', input: { query: 'SECRET_QUERY' }, caller: { type: 'code_execution_20260120', tool_id: 'srvtoolu_1' } },
    { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_2', content: { type: 'web_search_tool_result_error', error_code: 'unavailable' }, caller: { type: 'code_execution_20260120', tool_id: 'srvtoolu_1' } },
    { type: 'code_execution_tool_result', tool_use_id: 'srvtoolu_1', content: { type: 'code_execution_result', stdout: 'SECRET_OUT', stderr: '', return_code: 1 } },
    { type: 'server_tool_use', id: 'srvtoolu_3', name: 'weird_tool', input: {} },
    { type: 'text', text: '没查到。' },
  ];
  const r = A.classify(200, message({ content, usage: { ...message().usage, server_tool_use: { web_search_requests: 0 } } }), OPUS, req(searchTurn()));
  assert.equal(r.webSearch.shape, 't,s:code_execution,sc:web_search,rc:web_search!unavailable,r:code_execution=1,s:other,t', 'a call from a code run and its result are marked');
  for (const secret of ['SECRET_CODE', 'SECRET_QUERY', 'SECRET_OUT', '我查一下', '没查到']) assert.equal(r.webSearch.shape.includes(secret), false, secret);
  // A direct call, with the documented default caller or with none, is not marked.
  const direct = withSearch([{ ...serverUse('srvtoolu_1', 'q'), caller: { type: 'direct' } }, { ...searchResult('srvtoolu_1'), caller: { type: 'direct' } }, serverUse('srvtoolu_2', 'q'), searchResult('srvtoolu_2'), { type: 'text', text: 'x' }]);
  const d = A.classify(200, direct, OPUS, req(searchTurn())).webSearch;
  assert.deepEqual([d.shape, d.calls, d.nested], ['s:web_search,r:web_search#1,s:web_search,r:web_search#1,t', 2, 0]);
  assert.equal(r.webSearch.nested, 1, 'control: the call from the code run is counted as nested');
});

// Dynamic filtering's blocks: a code run, the caller its searches and their results carry, and the run's result as the
// API reference gives it when the code searched, with the output encrypted (documented, not seen in a real response).
const CODE_CALLER = { type: 'code_execution_20260120', tool_id: 'srvtoolu_c' };
const codeRun = (id) => ({ type: 'server_tool_use', id, name: 'code_execution', input: { code: `CODE ${SECRET}` } });
const encryptedEnd = (id, returnCode) => ({ type: 'code_execution_tool_result', tool_use_id: id, content: { type: 'encrypted_code_execution_result', encrypted_stdout: `ENC ${SECRET}`, stderr: `${SECRET} trace https://stderr-only.com/x`, return_code: returnCode, content: [] } });

test('a shape over the log limit keeps both ends: the reply blocks at the end, with their citations, always show', () => {
  const pair = (i) => [{ ...serverUse(`srvtoolu_${i}`, 'q'), caller: CODE_CALLER }, { ...searchResult(`srvtoolu_${i}`), caller: CODE_CALLER }];
  const content = [
    { type: 'thinking', thinking: SECRET, signature: 'sig' },
    codeRun('srvtoolu_c'),
    ...[1, 2, 3, 4, 5].flatMap(pair),
    encryptedEnd('srvtoolu_c', 0),
    { type: 'text', text: '先说一句。' },
    { ...cited('答案。', 'https://news.mocknews.com/a'), citations: [...cited('', 'https://news.mocknews.com/a').citations, { type: 'char_location', cited_text: SECRET, document_index: 0 }] },
  ];
  const { shape } = A.classify(200, withSearch(content), OPUS, req(searchTurn(5))).webSearch;
  assert.equal(shape, 'th,s:code_execution,sc:web_search,rc:web_search#1,..,sc:web_search,rc:web_search#1,r:code_execution/e=0,t,t+c2');
  assert.ok(shape.length <= 120, 'within the log value limit (128)');
  // Control: a shape within the limit is whole, with no gap.
  const short = A.classify(200, withSearch([codeRun('srvtoolu_c'), ...pair(1), encryptedEnd('srvtoolu_c', 0), { type: 'text', text: 'x' }]), OPUS, req(searchTurn())).webSearch.shape;
  assert.equal(short, 's:code_execution,sc:web_search,rc:web_search#1,r:code_execution/e=0,t');
  // The longest tokens still leave both ends in, and many small blocks fill it to the limit and no further.
  const wide = Array.from({ length: 6 }, (_, i) => ({ type: 'text_editor_code_execution_tool_result', tool_use_id: `srvtoolu_${i}`, content: { type: 'text_editor_code_execution_tool_result_error', error_code: 'execution_time_exceeded' } }));
  const w = A.classify(200, message({ content: [...wide, { type: 'text', text: 'x' }] }), OPUS, req(searchTurn())).webSearch.shape;
  assert.ok(w.length <= 120 && w.startsWith('r:text_editor_code_execution!') && w.endsWith(',t') && w.includes(',..,'), w);
  const many = A.classify(200, message({ content: Array.from({ length: 80 }, () => ({ type: 'text', text: 'x' })) }), OPUS, req(searchTurn())).webSearch.shape;
  assert.ok(many.length <= 120 && many.length >= 110 && many.includes(',..,') && many.endsWith(',t'), many);
});

// The response of dynamic filtering as the field logs and the API reference give it: thinking, a code run that makes
// two searches of nine results each and ends with return code 1, a second code run, then the reply. No real response
// is copied here, and every site is made up.
const nine =(from) => Array.from({ length: 9 }, (_, i) => ({ type: 'web_search_result', url: `https://www.site${from + i}.com/page`, title: `第 ${from + i} 条 ${SECRET} - 站点${from + i}`, encrypted_content: 'sig-ENC', page_age: null }));
const fieldResponse = (...reply) => withSearch([
  { type: 'thinking', thinking: `THINK ${SECRET}`, signature: 'sig' },
  codeRun('srvtoolu_c'),
  { ...serverUse('srvtoolu_1', 'q1'), caller: CODE_CALLER },
  { ...searchResult('srvtoolu_1', nine(1)), caller: CODE_CALLER },
  { ...serverUse('srvtoolu_2', 'q2'), caller: CODE_CALLER },
  { ...searchResult('srvtoolu_2', nine(6)), caller: CODE_CALLER },
  encryptedEnd('srvtoolu_c', 1),
  codeRun('srvtoolu_d'),
  { type: 'code_execution_tool_result', tool_use_id: 'srvtoolu_d', content: { type: 'code_execution_result', stdout: `${SECRET} https://stdout-only.com/x`, stderr: '', return_code: 0, content: [] } },
  ...reply,
]);
const FIELD_SHAPE = 'th,s:code_execution,sc:web_search,rc:web_search#9,..,r:code_execution/e=1,s:code_execution,r:code_execution=0,t';

test('the field shape: searches from a code run that failed, results returned, a plain reply: no source, and the counts say why', () => {
  const r = A.classify(200, fieldResponse({ type: 'text', text: '今天多云。' }), OPUS, req(searchTurn(5)));
  checkResult(r);
  assert.deepEqual([r.kind, r.message.content, r.message.toolCalls], ['ok', '今天多云。', 0]);
  assert.deepEqual(r.webSearch, {
    requests: 2, calls: 2, queries: ['q1', 'q2'], errors: [], failed: 0, results: 2, cited: [], shape: FIELD_SHAPE,
    citedBy: null, nested: 2, codeRuns: 2, codeFailed: 1, codeErr: 'other', runs: '2,0', hosts: 14, replyBlocks: 1, cites: 0, citesOther: 0, links: 0, linksHit: 0,
    sites: r.webSearch.sites,
  });
  assert.deepEqual([r.webSearch.sites.size, r.webSearch.sites.get('site3.com')], [14, '站点3'], 'the hosts, each by the name its own result gives');
  // The return code is read from the encrypted result; its output is not, and neither is the plain one's. Its stderr
  // only picks a fixed code (the tests further down), and nothing of it leaves.
  assert.equal(JSON.stringify(fieldResponse()).includes(SECRET), true, 'control: the response carries the secret text');
  assert.deepEqual(leaks(r), []);
  assert.equal(JSON.stringify(r).includes('http'), false, 'no address leaves');
  // An error object in place of a result is a failed run too; a run that ended with 0 is not.
  const errored = withSearch([codeRun('srvtoolu_c'), { type: 'code_execution_tool_result', tool_use_id: 'srvtoolu_c', content: { type: 'code_execution_tool_result_error', error_code: 'execution_time_exceeded' } }, codeRun('srvtoolu_d'), encryptedEnd('srvtoolu_d', 0), { type: 'text', text: 'x' }]);
  const e = A.classify(200, errored, OPUS, req(searchTurn())).webSearch;
  assert.deepEqual([e.codeRuns, e.codeFailed, e.shape], [2, 1, 's:code_execution,r:code_execution!execution_time_exceeded,s:code_execution,r:code_execution/e=0,t']);
  // A code call with no result block (a response that stopped mid-run): the run is counted by its call, and a run
  // with no result has not failed.
  const open = A.classify(200, withSearch([codeRun('srvtoolu_c'), { type: 'text', text: 'x' }]), OPUS, req(searchTurn())).webSearch;
  assert.deepEqual([open.codeRuns, open.codeFailed, open.shape], [1, 0, 's:code_execution,t']);
  // Control: the same call with a failed result is one run and one failure.
  const closed = A.classify(200, withSearch([codeRun('srvtoolu_c'), encryptedEnd('srvtoolu_c', 2), { type: 'text', text: 'x' }]), OPUS, req(searchTurn())).webSearch;
  assert.deepEqual([closed.codeRuns, closed.codeFailed, closed.shape], [1, 1, 's:code_execution,r:code_execution/e=2,t']);
});

test('the field shape with links in the reply: a link names its site only when this response\'s results returned that host', () => {
  const reply = '今天多云，[站点三](https://www.site3.com/page) 说有雨；[别处](https://elsewhere.net/x) 说晴。';
  const r = A.classify(200, fieldResponse({ type: 'text', text: reply }), OPUS, req(searchTurn(5)));
  assert.deepEqual(r.webSearch.cited, ['站点3'], 'exactly the one returned site, by the name its own result gives it');
  assert.deepEqual([r.webSearch.links, r.webSearch.linksHit, r.webSearch.hosts, r.webSearch.cites], [2, 1, 14, 0]);
  // An address is never read out of a code run's output or stderr: a link to a host seen only there names nothing.
  const outside = A.classify(200, fieldResponse({ type: 'text', text: '[甲](https://stdout-only.com/x) 和 [乙](https://stderr-only.com/x)。' }), OPUS, req(searchTurn(5))).webSearch;
  assert.deepEqual([outside.cited, outside.links, outside.linksHit], [[], 2, 0]);
  // Nor from the results of another response: the same reply over a response whose searches returned other sites.
  const other = withSearch([{ ...serverUse('srvtoolu_1', 'q'), caller: CODE_CALLER }, { ...searchResult('srvtoolu_1', nine(20)), caller: CODE_CALLER }, { type: 'text', text: reply }]);
  assert.deepEqual(A.classify(200, other, OPUS, req(searchTurn())).webSearch.cited, []);
  // A site's name in plain words, or its bare address, is no link and names nothing.
  const plain = A.classify(200, fieldResponse({ type: 'text', text: '站点三 说有雨，见 https://www.site3.com/page 。' }), OPUS, req(searchTurn(5))).webSearch;
  assert.deepEqual([plain.cited, plain.links], [[], 0]);
  // Citations and links together: each site once, citations first; a citation of another type is only counted.
  const both = A.classify(200, fieldResponse(
    { type: 'text', text: '先说。', citations: [{ type: 'char_location', cited_text: SECRET, document_index: 0 }] },
    { ...cited('[站点三](https://www.site3.com/page) 和 [站点四](https://www.site4.com/page)。', 'https://www.site3.com/page') },
  ), OPUS, req(searchTurn(5))).webSearch;
  assert.deepEqual([both.cited, both.cites, both.citesOther, both.links, both.linksHit, both.replyBlocks], [['site3', '站点4'], 1, 1, 2, 2, 2]);
  // Which signal put the names there: her links alone, a citation and a link, a citation alone (its own link adds no
  // name), and nothing.
  assert.deepEqual([r.webSearch.citedBy, both.citedBy, plain.citedBy, outside.citedBy], ['links', 'both', null, null]);
  const same = A.classify(200, fieldResponse(cited('[站点三](https://www.site3.com/page)。', 'https://www.site3.com/page')), OPUS, req(searchTurn(5))).webSearch;
  assert.deepEqual([same.cited, same.citedBy, same.linksHit], [['site3'], 'citations', 1]);
});

// A code run that failed, with this stderr (or, for a whole content object, that object in place of a result).
const failedRun = (stderr, over = {}) => withSearch([
  codeRun('srvtoolu_c'),
  { type: 'code_execution_tool_result', tool_use_id: 'srvtoolu_c', content: { type: 'code_execution_result', stdout: `OUT-CANARY ${SECRET}`, stderr, return_code: 1, content: [], ...over } },
  { type: 'text', text: 'x' },
]);
const codeErrOf = (stderr, over) => A.classify(200, failedRun(stderr, over), OPUS, req(searchTurn())).webSearch.codeErr;
const traceback = (last) => `Traceback (most recent call last):\n  File "/tmp/run.py", line 3, in <module>\n    ERR-CANARY ${SECRET}\n${last}\n`;

test('a failed code run gets one fixed code: the exception class on the last line of stderr, a timeout, the search limit, a tool error, no stderr, or other', () => {
  // Every class of the list, bare and after its module path, with a message and with none.
  const classes = CODE_ERR_CODES.filter((c) => /^[A-Z]/.test(c));
  assert.equal(classes.length, 16);
  for (const name of classes) {
    assert.equal(codeErrOf(traceback(`${name}: 'ERR-CANARY'`)), name, name);
    assert.equal(codeErrOf(traceback(`some.module.path.${name}: ERR-CANARY`)), name, `${name} with a module path`);
    assert.equal(codeErrOf(traceback(name)), name, `${name} with no message`);
  }
  assert.equal(codeErrOf(traceback('json.decoder.JSONDecodeError: Expecting value: line 1 column 1 (char 0)\r\n\r\n  ')), 'JSONDecodeError', 'blank lines and a carriage return after it');
  // A timeout: the exception, or the documented error code of a run that ran out of time.
  for (const last of ['TimeoutError: timed out', 'asyncio.exceptions.TimeoutError', 'subprocess.TimeoutExpired: Command ERR-CANARY timed out after 5 seconds']) assert.equal(codeErrOf(traceback(last)), 'timeout', last);
  assert.equal(codeErrOf('ignored', { type: 'code_execution_tool_result_error', error_code: 'execution_time_exceeded', return_code: undefined }), 'timeout');
  // The search limit: only the documented error code, as a whole word on the last line.
  assert.equal(codeErrOf(traceback("RuntimeError: {'type': 'web_search_tool_result_error', 'error_code': 'max_uses_exceeded'}")), 'max_uses');
  assert.equal(codeErrOf(traceback('RuntimeError: not_max_uses_exceeded_yet')), 'RuntimeError', 'control: inside a longer word it is no marker');
  assert.equal(codeErrOf(`max_uses_exceeded\n${traceback("KeyError: 'results'")}`), 'KeyError', 'control: on an earlier line it is no marker');
  // An error object in place of a result, whatever else it carries.
  assert.equal(codeErrOf(traceback('KeyError: x'), { type: 'code_execution_tool_result_error', error_code: 'unavailable' }), 'tool');
  // No stderr at all.
  for (const none of ['', ' \n\t\r\n', null, undefined]) assert.equal(codeErrOf(none), 'empty', JSON.stringify(none));
  // Anything else.
  for (const last of ['Killed', 'Exception: ERR-CANARY', 'MemoryError', 'KeyErrors: x', 'keyerror: x', 'KeyError - x', 'bash: line 1: python3: command not found', 'httpx.ConnectTimeout: x']) assert.equal(codeErrOf(traceback(last)), 'other', last);
  // A run that ended with 0, and a response with no code run, have no code.
  const fine = withSearch([codeRun('srvtoolu_c'), { type: 'code_execution_tool_result', tool_use_id: 'srvtoolu_c', content: { type: 'code_execution_result', stdout: '', stderr: traceback('KeyError: x'), return_code: 0, content: [] } }, { type: 'text', text: 'x' }]);
  assert.deepEqual([A.classify(200, fine, OPUS, req(searchTurn())).webSearch.codeErr, A.classify(200, fine, OPUS, req(searchTurn())).webSearch.codeFailed], [null, 0]);
  assert.equal(A.classify(200, message(), OPUS, req(searchTurn())).webSearch.codeErr, null);
  // With two failed runs the code is the first one's; the encrypted result is read the same way as the plain one.
  const two = withSearch([
    codeRun('srvtoolu_c'), { type: 'code_execution_tool_result', tool_use_id: 'srvtoolu_c', content: { type: 'encrypted_code_execution_result', encrypted_stdout: 'ENC', stderr: traceback("KeyError: 'results'"), return_code: 1, content: [] } },
    codeRun('srvtoolu_d'), { type: 'code_execution_tool_result', tool_use_id: 'srvtoolu_d', content: { type: 'code_execution_result', stdout: '', stderr: traceback('ValueError: x'), return_code: 1, content: [] } },
    { type: 'text', text: 'x' },
  ]);
  const t = A.classify(200, two, OPUS, req(searchTurn())).webSearch;
  assert.deepEqual([t.codeFailed, t.codeErr], [2, 'KeyError']);
});

test('hostile stderr never gets a class it does not start with, and nothing of stderr or stdout leaves, not even a length', () => {
  // A web page title on the last line that holds a class name, not at its start.
  for (const last of ['How to fix KeyError: \'x\' in Python - ERR-CANARY Overflow', '  File "x.py", line 1: raise KeyError', '[KeyError]: x', '修复 TypeError: 的办法', 'https://stderr-only.com/KeyError: x']) {
    assert.equal(codeErrOf(traceback(last)), 'other', last);
  }
  assert.equal(codeErrOf(traceback("KeyError: 'x' in Python - ERR-CANARY Overflow")), 'KeyError', 'control: the same words with the class at the start');
  // 200 KB of it: only the end is looked at, a last line whose start was cut off is not read as starting anywhere,
  // and a class at the start of a whole last line still counts.
  const big = 'KeyError: ERR-CANARY '.repeat(10000);
  assert.ok(big.length > 200000);
  assert.equal(codeErrOf(big), 'other', 'one long line');
  assert.equal(codeErrOf(`${big}\n${'ERR-CANARY junk\n'.repeat(3)}`), 'other');
  assert.equal(codeErrOf(`${big}\nValueError: ERR-CANARY`), 'ValueError', 'control: a whole last line after it');
  assert.equal(codeErrOf(`${big}${'\n'.repeat(5000)}`), 'other', 'the end is all blank and the rest is out of sight');
  // stderr that is no string.
  for (const odd of [7, true, ['KeyError: x'], { toString: 'KeyError: x' }, { length: 3 }]) assert.equal(codeErrOf(odd), 'other', JSON.stringify(odd));
  // Whatever comes back is one of the fixed codes, and the whole result holds no canary and no number that is a
  // length of stderr.
  const inputs = [traceback('KeyError: ERR-CANARY'), traceback('ERR-CANARY'), big, 'ERR-CANARY', '', null, 7, traceback('Zzz.ERR_CANARY: x')];
  for (const stderr of inputs) {
    const body = failedRun(stderr);
    assert.equal(JSON.stringify(body).includes('OUT-CANARY'), true, 'control: the response carries the stdout canary');
    const r = A.classify(200, body, OPUS, req(searchTurn()));
    assert.ok(CODE_ERR_CODES.includes(r.webSearch.codeErr), String(r.webSearch.codeErr));
    const out = JSON.stringify(r);
    for (const canary of ['ERR-CANARY', 'ERR_CANARY', 'OUT-CANARY', 'Traceback', 'run.py']) assert.equal(out.includes(canary), false, canary);
    if (typeof stderr === 'string' && stderr.length > 20) assert.equal(out.includes(String(stderr.length)), false, 'no length of stderr');
    assert.deepEqual(leaks(r), []);
  }
  assert.deepEqual(Object.isFrozen(CODE_ERR_CODES) && [...CODE_ERR_CODES].slice(0, 5), ['timeout', 'max_uses', 'tool', 'empty', 'other']);
});

test('runs: the searches made inside each code run, in order, as digits and commas, within a short length', () => {
  const runsOf = (content) => A.classify(200, withSearch([...content, { type: 'text', text: 'x' }]), OPUS, req(searchTurn(5))).webSearch.runs;
  const nestedIn = (run, id) => [{ ...serverUse(id, `Q-CANARY ${id}`), caller: { type: 'code_execution_20260120', tool_id: run } }, { ...searchResult(id), caller: { type: 'code_execution_20260120', tool_id: run } }];
  assert.equal(runsOf([codeRun('srvtoolu_c'), ...nestedIn('srvtoolu_c', 's1'), ...nestedIn('srvtoolu_c', 's2'), ...nestedIn('srvtoolu_c', 's3'), encryptedEnd('srvtoolu_c', 1), codeRun('srvtoolu_d'), encryptedEnd('srvtoolu_d', 0)]), '3,0');
  assert.equal(runsOf([codeRun('srvtoolu_c'), encryptedEnd('srvtoolu_c', 1), codeRun('srvtoolu_d'), ...nestedIn('srvtoolu_d', 's1'), encryptedEnd('srvtoolu_d', 0)]), '0,1');
  // No code run: nothing to list. A direct search belongs to no run.
  assert.equal(runsOf([serverUse('s1', 'q'), searchResult('s1')]), null);
  assert.equal(runsOf([codeRun('srvtoolu_c'), serverUse('s1', 'q'), searchResult('s1'), encryptedEnd('srvtoolu_c', 0)]), '0');
  // By the caller's run when it names one, wherever the block sits; by the last run before it when it names none.
  assert.equal(runsOf([codeRun('srvtoolu_c'), codeRun('srvtoolu_d'), ...nestedIn('srvtoolu_c', 's1'), ...nestedIn('srvtoolu_x', 's2'), ...nestedIn(undefined, 's3')]), '1,2');
  // Two runs under one id are still two runs.
  assert.equal(runsOf([codeRun('srvtoolu_c'), ...nestedIn('srvtoolu_c', 's1'), codeRun('srvtoolu_c'), ...nestedIn('srvtoolu_c', 's2')]).split(',').length, 2);
  // Bounded: at most 12 runs and 99 a run, so never over 35 characters; only digits and commas.
  const many = Array.from({ length: 30 }, (_, i) => [codeRun(`srvtoolu_r${i}`), ...(i === 0 ? Array.from({ length: 120 }, (_x, n) => nestedIn('srvtoolu_r0', `s${n}`)).flat() : [])]).flat();
  const long = runsOf(many);
  assert.equal(long, `99${',0'.repeat(11)}`);
  assert.ok(long.length <= 35 && /^\d{1,2}(?:,\d{1,2})*$/.test(long));
  assert.equal(JSON.stringify(long).includes('CANARY'), false);
});

test('a linked source is named by this response\'s own result for that host, never by the link\'s label', () => {
  const named = (text) => A.classify(200, fieldResponse({ type: 'text', text }), OPUS, req(searchTurn(5))).webSearch;
  // The label names another site, lists three, or starts like a source line of its own: the line holds the result's
  // name, once, and nothing of the label.
  for (const label of ['路透社', '路透社、新华社、央视', '来源：新华社', '站点9', 'site9.com']) {
    const w = named(`据[${label}](https://www.site3.com/page)报道，今天多云。`);
    assert.deepEqual([w.cited, w.links, w.linksHit], [['站点3'], 1, 1], label);
  }
  // Control: the label does decide nothing, but the address does: the same label over another returned site.
  assert.deepEqual(named('据[路透社](https://www.site9.com/page)报道。').cited, ['站点9']);
  // A result whose title has no site part gives the host label; a later result of the same host that has one, its name.
  const found = (url, title) => ({ type: 'web_search_result', url, title, encrypted_content: 'x', page_age: null });
  const respond = (results, text) => withSearch([{ ...serverUse('srvtoolu_1', 'q'), caller: CODE_CALLER }, { ...searchResult('srvtoolu_1', results), caller: CODE_CALLER }, { type: 'text', text }]);
  const link = '[某大报](https://www.alpha.com/a)';
  assert.deepEqual(A.classify(200, respond([found('https://www.alpha.com/a', '只有标题')], link), OPUS, req(searchTurn())).webSearch.cited, ['alpha']);
  assert.deepEqual(A.classify(200, respond([found('https://www.alpha.com/a', '只有标题'), found('https://www.alpha.com/b', '另一篇 - 甲站')], link), OPUS, req(searchTurn())).webSearch.cited, ['甲站']);
  assert.deepEqual(A.classify(200, respond([found('https://www.alpha.com/a', 7)], link), OPUS, req(searchTurn())).webSearch.cited, ['alpha'], 'a title that is no string');
  // Two results of one host with two site names: the first one's, whichever page the link points at.
  const twoNames = [found('https://www.alpha.com/a', '一 - 甲站'), found('https://www.alpha.com/b', '二 - 乙站')];
  assert.deepEqual(A.classify(200, respond(twoNames, '[某大报](https://www.alpha.com/b)'), OPUS, req(searchTurn())).webSearch.cited, ['甲站']);
  assert.deepEqual(A.classify(200, respond([...twoNames].reverse(), '[某大报](https://www.alpha.com/b)'), OPUS, req(searchTurn())).webSearch.cited, ['乙站'], 'control: the order of the results decides');
  // A title is web text: a site part that would read as several names, or as a source line of its own, is no name,
  // and the host word stands in (siteNameOf).
  for (const title of ['快讯 - 路透社、新华社、央视', '要闻 | 来源：新华社']) {
    const w = A.classify(200, respond([found('https://www.evil-seo.com/a', title)], '据[报道](https://www.evil-seo.com/a)，今天多云。'), OPUS, req(searchTurn())).webSearch;
    assert.deepEqual([w.cited, w.links, w.linksHit], [['evil-seo'], 1, 1], title);
  }
  assert.deepEqual(A.classify(200, respond([found('https://www.evil-seo.com/a', '快讯 - 路透社')], '据[报道](https://www.evil-seo.com/a)，今天多云。'), OPUS, req(searchTurn())).webSearch.cited, ['路透社'], 'control: a plain site part is the name');
  // Two hosts whose results give one site name: the name is in the line once, and does not use up a second place.
  const same = [found('https://www.alpha.com/a', '一 - 同名站'), found('https://www.beta.com/b', '二 - 同名站'), ...nine(1)];
  const two = A.classify(200, respond(same, '[甲](https://www.alpha.com/a)、[乙](https://www.beta.com/b)、[丙](https://www.site1.com/x)、[丁](https://www.site2.com/x)、[戊](https://www.site3.com/x)'), OPUS, req(searchTurn())).webSearch;
  assert.deepEqual([two.cited, two.links, two.linksHit], [['同名站', '站点1', '站点2'], 5, 5]);
  // The same for citations: two cited hosts under one name are one name.
  const cite = (url, title) => ({ type: 'web_search_result_location', url, title, cited_text: 'x', encrypted_index: 'i' });
  const cites = A.classify(200, respond(same, '答案。'), OPUS, req(searchTurn()));
  assert.deepEqual(cites.webSearch.cited, [], 'control: no citation and no link, no name');
  const citing = withSearch([serverUse('srvtoolu_1', 'q'), searchResult('srvtoolu_1', same), { type: 'text', text: '答案。', citations: [cite('https://www.alpha.com/a', '一 - 同名站'), cite('https://www.beta.com/b', '二 - 同名站')] }]);
  const c = A.classify(200, citing, OPUS, req(searchTurn())).webSearch;
  assert.deepEqual([c.cited, c.cites], [['同名站'], 2]);
  // cites counts the web search citations before the host filter: one whose address has no usable host (an IP
  // address) is counted and names nothing.
  const noHost = (url) => A.classify(200, withSearch([serverUse('srvtoolu_1', 'q'), searchResult('srvtoolu_1', same), { type: 'text', text: '答案。', citations: [cite(url, '一 - 同名站')] }]), OPUS, req(searchTurn())).webSearch;
  assert.deepEqual([noHost('https://203.0.113.7/a').cited, noHost('https://203.0.113.7/a').cites], [[], 1]);
  assert.deepEqual([noHost('https://www.alpha.com/a').cited, noHost('https://www.alpha.com/a').cites], [['同名站'], 1], 'control: the same citation with a host names it');
});

test('a link whose address has balanced parentheses is read whole; more than three sites are cut to three', () => {
  const wiki = [{ type: 'web_search_result', url: 'https://zh.wikipedia.org/wiki/A_(B)', title: '甲 (乙) - 维基百科', encrypted_content: 'x', page_age: null }];
  const respond = (text) => withSearch([{ ...serverUse('srvtoolu_1', 'q'), caller: CODE_CALLER }, { ...searchResult('srvtoolu_1', [...wiki, ...nine(1)]), caller: CODE_CALLER }, { type: 'text', text }]);
  const text = '见 [百科](https://zh.wikipedia.org/wiki/A_(B)) 和 [第一家](https://www.site1.com/a_(b)_(c) "标题")。';
  const r = A.classify(200, respond(text), OPUS, req(searchTurn())).webSearch;
  assert.deepEqual([r.cited, r.links, r.linksHit], [['维基百科', '站点1'], 2, 2]);
  // The addresses the adapter names by are the whole ones, each closing parenthesis of its own included: the reading
  // (takeWebLinks) is the one the turn runner removes links by, so nothing of an address is left behind either.
  assert.deepEqual(takeWebLinks(text), { text: '见 百科 和 第一家。', urls: ['https://zh.wikipedia.org/wiki/A_(B)', 'https://www.site1.com/a_(b)_(c)'] });
  // An unpaired "(" still ends at the first ")", as before.
  assert.deepEqual(A.classify(200, respond('[第二家](https://www.site2.com/a(b)'), OPUS, req(searchTurn())).webSearch.cited, ['站点2']);
  assert.deepEqual(takeWebLinks('[第二家](https://www.site2.com/a(b)').urls, ['https://www.site2.com/a(b']);
  const four = A.classify(200, respond([1, 2, 3, 4].map((i) => `[第${i}家](https://www.site${i}.com/x)`).join('、')), OPUS, req(searchTurn())).webSearch;
  assert.deepEqual([four.cited, four.links, four.linksHit], [['站点1', '站点2', '站点3'], 4, 4]);
  // A link three deep comes out in three passes, the innermost address first: three sites, three names. (A fourth
  // level is not read as a link: its address goes by the broken-link rule and names nothing.)
  const deep = A.classify(200, respond('[[[三层](https://www.site1.com/a)](https://www.site2.com/b)](https://www.site3.com/c)。'), OPUS, req(searchTurn())).webSearch;
  assert.deepEqual([deep.cited, deep.links, deep.linksHit], [['站点1', '站点2', '站点3'], 3, 3]);
  assert.deepEqual(takeWebLinks('[[[三层](https://www.site1.com/a)](https://www.site2.com/b)](https://www.site3.com/c)。'), { text: '三层。', urls: ['https://www.site1.com/a', 'https://www.site2.com/b', 'https://www.site3.com/c'] });
  const deeper = A.classify(200, respond('[[[[四层](https://www.site1.com/a)](https://www.site2.com/b)](https://www.site3.com/c)](https://www.site4.com/d)。'), OPUS, req(searchTurn())).webSearch;
  assert.deepEqual([deeper.cited, deeper.links], [['站点1', '站点2', '站点3'], 3]);
  assert.equal(takeWebLinks('[[[[四层](https://www.site1.com/a)](https://www.site2.com/b)](https://www.site3.com/c)](https://www.site4.com/d)。').text, '四层。');
  // A raw Chinese path is part of the address (letters and digits of any script are), so such a link names its site;
  // a host is still read by hostLabel only, which gives nothing for an IDN host, a returned one included.
  const raw = A.classify(200, respond('见[百科](https://zh.wikipedia.org/wiki/东京)和[一](https://www.site1.com/第1页_(甲))。'), OPUS, req(searchTurn())).webSearch;
  assert.deepEqual([raw.cited, raw.links, raw.linksHit], [['维基百科', '站点1'], 2, 2]);
  assert.deepEqual(takeWebLinks('见[百科](https://zh.wikipedia.org/wiki/东京)。'), { text: '见百科。', urls: ['https://zh.wikipedia.org/wiki/东京'] });
  const idnResult = [{ type: 'web_search_result', url: 'https://www.例子.com/x', title: '页 - 例子站', encrypted_content: 'x', page_age: null }];
  const idn = A.classify(200, withSearch([serverUse('srvtoolu_1', 'q'), searchResult('srvtoolu_1', [...idnResult, ...nine(1)]), { type: 'text', text: '见[新闻](https://www.例子.com/x)和[一](https://www.site1.com/x)。' }]), OPUS, req(searchTurn())).webSearch;
  assert.deepEqual([idn.cited, idn.links, idn.linksHit, idn.hosts], [['站点1'], 2, 1, 9]);
  // A link closed by a full-width bracket, or with full-width punctuation in its address, is still no link.
  const wide = A.classify(200, respond('[一](https://www.site1.com/x）和[二](https://www.site2.com/甲，乙)。'), OPUS, req(searchTurn())).webSearch;
  assert.deepEqual([wide.cited, wide.links], [[], 0]);
  // A link around a link: both addresses are read, the outer one after the inner; a link that never closed is none.
  const badge = A.classify(200, respond('[![徽章](https://www.site3.com/b.png)](https://www.site4.com/x) 和 [断开](https://www.site5.com/x'), OPUS, req(searchTurn())).webSearch;
  assert.deepEqual([badge.cited, badge.links, badge.linksHit], [['站点3', '站点4'], 2, 2]);
  // The scheme in capitals is a link too.
  assert.deepEqual(A.classify(200, respond('[大写](HTTPS://www.site6.com/x)'), OPUS, req(searchTurn())).webSearch.cited, ['站点6']);
  // An address is bounded, which keeps the reading fast on hostile text: one of more than 2000 characters is not a
  // complete link, so it names nothing (its address still goes, as a broken link's does).
  const long = (n) => A.classify(200, respond(`[长](https://www.site7.com/${'a'.repeat(n)})。`), OPUS, req(searchTurn())).webSearch;
  assert.deepEqual([long(2500).cited, long(2500).links, takeWebLinks(`[长](https://www.site7.com/${'a'.repeat(2500)})。`).text], [[], 0, '长。']);
  assert.deepEqual([long(1900).cited, long(1900).links], [['站点7'], 1], 'control: a long address within the bound is a link');
});

test('sources by site name: a citation by its title\'s site part; with dynamic filtering, a Markdown link only to a host the results returned', () => {
  // A citation: the site part of its title, not the host word.
  const body = withSearch([serverUse('srvtoolu_1', '东京 天气'), searchResult('srvtoolu_1'),
    { type: 'text', text: '多云。', citations: [{ type: 'web_search_result_location', url: 'https://tenki.jp/f/1', title: '東京の天気 - 日本気象協会 tenki.jp', cited_text: 'x', encrypted_index: 'i' }] }]);
  assert.deepEqual(A.classify(200, body, OPUS, req(searchTurn())).webSearch.cited, ['日本気象協会']);
  // Dynamic filtering: the search is called from a code run, the reply links its sources and cites nothing.
  const filtered = (results, reply) => withSearch([
    codeRun('srvtoolu_c'),
    { ...serverUse('srvtoolu_1', '东京 天气'), caller: CODE_CALLER },
    { ...searchResult('srvtoolu_1', results), caller: CODE_CALLER },
    encryptedEnd('srvtoolu_c', 0),
    { type: 'text', text: reply },
  ]);
  const found = (url, title) => ({ type: 'web_search_result', url, title, encrypted_content: 'x', page_age: null });
  const out = [found('https://tenki.jp/forecast/3/16/', '東京の天気 - 日本気象協会 tenki.jp'), found('https://weather.yahoo.co.jp/w/1', '天気')];
  const r = A.classify(200, filtered(out, '最低 1℃，[日本气象协会](https://tenki.jp/forecast/3/16/) 说有雪；[Yahoo!天気](https://weather.yahoo.co.jp/w/1) 说明天晴；[某站](https://not-returned.example/x) 另说。'), OPUS, req(searchTurn()));
  assert.equal(r.kind, 'ok');
  assert.deepEqual(r.webSearch.cited, ['日本気象協会', 'yahoo'], 'only hosts the results returned, by the site part of the result\'s title, else the host word; not by the label');
  // Whatever the label is, an address included.
  assert.deepEqual(A.classify(200, filtered(out, '见 [tenki.jp](https://tenki.jp/a)。'), OPUS, req(searchTurn())).webSearch.cited, ['日本気象協会']);
  assert.deepEqual(A.classify(200, filtered(out, '见 [weather.yahoo.co.jp](https://weather.yahoo.co.jp/w/1)。'), OPUS, req(searchTurn())).webSearch.cited, ['yahoo']);
  // Control: the same reply on a request that offered no search names nothing.
  assert.deepEqual(A.classify(200, filtered(out, '[日本气象协会](https://tenki.jp/forecast/3/16/)'), OPUS, req(turn())).webSearch?.cited ?? [], []);
  // Control: a search that returned nothing, no source.
  assert.deepEqual(A.classify(200, filtered([], '[日本气象协会](https://tenki.jp/a)'), OPUS, req(searchTurn())).webSearch.cited, []);
});

test('pictures go as base64 blocks before the text, never as an address; without any the content stays the string', () => {
  const images = [{ mediaType: 'image/png', data: 'AAAA' }, { mediaType: 'image/jpeg', data: 'BBBB' }];
  const body = turn({ images });
  assert.deepEqual(body.messages, [{ role: 'user', content: [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'BBBB' } },
    { type: 'text', text: 'hi' },
  ] }]);
  assert.equal(A.userTextOf(body), 'hi', 'the length check still reads the text');
  assert.equal(A.systemTextOf(body), SYSTEM);
  assert.equal(JSON.stringify(turn({ images: [] })), JSON.stringify(turn()));
  for (const bad of [{ mediaType: 'image/bmp', data: 'AA' }, { mediaType: 'image/png', data: '' }, { mediaType: 'image/png' }]) assert.throws(() => turn({ images: [bad] }), /image/);
  assert.equal(A.userTextOf({ messages: [{ role: 'user', content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] }] }), '', 'any other shape fails closed');
});

test('an error that names a picture as its cause is marked; any other keeps its fixed keys', () => {
  for (const code of ['media_processing_failed', 'image_dimensions_too_large']) {
    const r = A.parseError(400, errorBody('invalid_request_error', SECRET, { details: { error_code: code } }));
    assert.equal(r.imageError, true);
    assert.deepEqual([checkResult(r), leaks(r)], [[], []]);
  }
  assert.equal('imageError' in A.parseError(400, errorBody('invalid_request_error')), false);
  assert.equal('imageError' in A.parseError(400, errorBody('invalid_request_error', SECRET, { details: { error_code: 'other' } })), false);
});

test('the sites a sentence may name: each returned host by its own title, else the name the source line has for it, else its host label', () => {
  const row = (url, title) => ({ type: 'web_search_result', url, title, encrypted_content: SECRET });
  const body = withSearch([
    serverUse('srvtoolu_1', 'q'),
    { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_1', content: [
      row('https://www.weather.com.cn/a', '北京天气'), row('https://forecast.weather.com.cn/b', '预报 - 中国天气网'),
      row('https://news.sina.com.cn/a', '快讯_新浪新闻'), row('https://finance.sina.com.cn/a', '美股_新浪财经'),
      row('https://plain.example.org/a', '没有站名'), row('ftp://bad.example.net/a', 'x - 坏'), row(null, 'x - 坏'),
    ] },
    { type: 'text', text: '答。' },
  ]);
  const r = A.classify(200, body, OPUS, req(searchTurn()));
  assert.deepEqual([...r.webSearch.sites], [
    ['weather.com.cn', '中国天气网'], ['forecast.weather.com.cn', '中国天气网'], ['news.sina.com.cn', '新浪新闻'], ['finance.sina.com.cn', '新浪财经'], ['plain.example.org', 'example'],
  ]);
});
