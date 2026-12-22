// The Anthropic Messages adapter's own shapes: headers, body whitelist, thinking rules per model role, stop reasons,
// usage with the cache-write split, the error table, and that no provider text or request id leaves it. Pure calls
// plus a scripted fetch through the real transport. No network, no real Key.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { anthropicAdapter as A, mapUsage } from '../../src/clo-plugin/lib/core/providers/anthropicAdapter.js';
import { createChatClient } from '../../src/clo-plugin/lib/core/providers/modelChat.js';
import { ANTHROPIC_EFFORTS, ANTHROPIC_VERSION } from '../../src/clo-plugin/lib/core/providers/registry.js';
import { MODEL_IDS, MODEL_TABLE } from '../../src/clo-plugin/lib/core/providers/modelLines.js';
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
  assert.deepEqual(r.webSearch, { requests: 1, calls: 1, queries: ['F1 比赛 结果'], errors: [], failed: 0, results: 1, cited: ['mocknews', 'example'], shape: 't,s:web_search,r:web_search#1,t+c1,t+c1' });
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
    { type: 'web_search_tool_result', tool_use_id: 'srvtoolu_2', content: { type: 'web_search_tool_result_error', error_code: 'unavailable' } },
    { type: 'code_execution_tool_result', tool_use_id: 'srvtoolu_1', content: { type: 'code_execution_result', stdout: 'SECRET_OUT', stderr: '', return_code: 1 } },
    { type: 'server_tool_use', id: 'srvtoolu_3', name: 'weird_tool', input: {} },
    { type: 'text', text: '没查到。' },
  ];
  const r = A.classify(200, message({ content, usage: { ...message().usage, server_tool_use: { web_search_requests: 0 } } }), OPUS, req(searchTurn()));
  assert.equal(r.webSearch.shape, 't,s:code_execution,s:web_search,r:web_search!unavailable,r:code_execution=1,s:other,t');
  for (const secret of ['SECRET_CODE', 'SECRET_QUERY', 'SECRET_OUT', '我查一下', '没查到']) assert.equal(r.webSearch.shape.includes(secret), false, secret);
  const long = A.classify(200, message({ content: Array.from({ length: 80 }, () => ({ type: 'text', text: 'x' })) }), OPUS, req(searchTurn()));
  assert.ok(long.webSearch.shape.length <= 120 && long.webSearch.shape.endsWith('...'), 'cut to the log limit');
});

test('sources by site name: a citation by its title\'s site part; with dynamic filtering, a Markdown link only to a host the results returned', () => {
  // A citation: the site part of its title, not the host word.
  const body = withSearch([serverUse('srvtoolu_1', '东京 天气'), searchResult('srvtoolu_1'),
    { type: 'text', text: '多云。', citations: [{ type: 'web_search_result_location', url: 'https://tenki.jp/f/1', title: '東京の天気 - 日本気象協会 tenki.jp', cited_text: 'x', encrypted_index: 'i' }] }]);
  assert.deepEqual(A.classify(200, body, OPUS, req(searchTurn())).webSearch.cited, ['日本気象協会']);
  // Dynamic filtering: the results come through the code's output, the reply links its sources and cites nothing.
  const filtered = (stdout, reply) => message({
    content: [
      { type: 'server_tool_use', id: 'srvtoolu_c', name: 'code_execution', input: { code: 'r = web_search("东京 天气")' } },
      { type: 'code_execution_tool_result', tool_use_id: 'srvtoolu_c', content: { type: 'code_execution_result', stdout, stderr: '', return_code: 0 } },
      { type: 'text', text: reply },
    ],
    usage: { ...message().usage, server_tool_use: { web_search_requests: 1 } },
  });
  const out = 'https://tenki.jp/forecast/3/16/ 東京の天気\nhttps://weather.yahoo.co.jp/w/1 天気';
  const r = A.classify(200, filtered(out, '最低 1℃，[日本气象协会](https://tenki.jp/forecast/3/16/) 说有雪；[Yahoo!天気](https://weather.yahoo.co.jp/w/1) 说明天晴；[某站](https://not-returned.example/x) 另说。'), OPUS, req(searchTurn()));
  assert.equal(r.kind, 'ok');
  assert.deepEqual(r.webSearch.cited, ['日本气象协会', 'Yahoo!天気'], 'only hosts the results returned, by the label the model wrote');
  // A label that is itself an address is not a name: the host word stands in.
  assert.deepEqual(A.classify(200, filtered(out, '见 [tenki.jp](https://tenki.jp/a)。'), OPUS, req(searchTurn())).webSearch.cited, ['tenki']);
  // Control: the same reply on a request that offered no search names nothing.
  assert.deepEqual(A.classify(200, filtered(out, '[日本气象协会](https://tenki.jp/forecast/3/16/)'), OPUS, req(turn())).webSearch?.cited ?? [], []);
  // Control: no URL in the output, no source.
  assert.deepEqual(A.classify(200, filtered('no urls here', '[日本气象协会](https://tenki.jp/a)'), OPUS, req(searchTurn())).webSearch.cited, []);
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
