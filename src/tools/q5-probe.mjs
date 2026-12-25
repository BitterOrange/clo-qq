// Q5 paid probe. Measures what the offline suite cannot: thinking tokens, finish_reason, cost and usage, the cache
// read on a second turn, Key reconciliation lag, and the shape of a 403's error.metadata if one happens.
//
// Safeguards:
// - Without --approve it prints the plan and exits. No request, and .env is not read.
// - This tool writes only the fixed texts below and the project's persona files. Nothing from the command line is sent.
// - It is not built to provoke a refusal. A 403 is recorded only if it happens by itself.
// - No paid call is retried by this tool.
// - There is no QQ at all: the project's own turn runner and OpenRouter client run in this process, with a fetch that
//   reaches the model host only, one request per turn, and no retry. The reply goes to an exit stand-in that only keeps
//   it in memory, for the second turn's recent lines. It makes no direct call, sends turn 2 only if its bound still
//   fits the cap, checks every request body before it leaves, and reads a Key of its own, CLO_TEST_API_KEY, not the
//   chat Key.
// - The key is read at run time, and goes only to fetch headers.
// - Results hold numbers and classifications only.
// - config.json is neither read nor changed.
//
// Run through scripts\q5-probe.ps1, which uses the private Node.
import { createHash, randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { isLoopback } from '../cli/common.mjs';
import { parseEnvFile } from '../cli/lifecycle.mjs';
import { IS_WINDOWS, isEntryPath } from '../cli/platform.mjs';
import { mkdirPrivate, narrowMode, privateAppender } from '../clo-plugin/lib/core/private-fs.js';
import { buildEffective, OPENROUTER_BASE_URL, resolvePaths } from '../clo-plugin/lib/core/config.js';
import { POLICY_V1_SHA256 } from '../clo-plugin/lib/core/contentPolicy.js';
import { DECISION_INPUT_TOKENS, replyHoldMicros } from '../clo-plugin/lib/core/ledger.js';
import { fetchCatalog, lockFromCatalog, priceFor, resolveSelector, validateModels } from '../clo-plugin/lib/core/models.js';
import { createOpenRouterClient } from '../clo-plugin/lib/core/openrouterChat.js';
import { renderWorkspace } from '../clo-plugin/lib/core/render.js';
import { buildTurnRequest, createTurnRunner, OWN_LABEL, renderUserMessage } from '../clo-plugin/lib/core/turn.js';

const SELF = fileURLToPath(import.meta.url);

// The IDs a person agrees to when reading the plan. A different catalog answer stops the run before any paid call.
export const PRIMARY_ID = 'anthropic/claude-opus-5.5';
export const DECISION_ID = 'anthropic/claude-haiku-5.5';
// The estimate has to be printable with no network, so it uses ceilings. A catalog price above them refuses the run.
export const PRICE_CEILING = Object.freeze({
  primary: Object.freeze({ inputPerM: 8, outputPerM: 30 }),
  decision: Object.freeze({ inputPerM: 2, outputPerM: 10 }),
});
// A token is at least about one byte of UTF-8, so bytes bound the prompt. This covers schema and message framing.
const PROMPT_OVERHEAD_TOKENS = 500;
// The probe has its own bounds, apart from the production config. Input is max(prompt, cache write) of the locked
// price plus 10%, which also covers the regional endpoints that cost 1.1 times as much; output is the locked price
// plus 10%. A catalog price above them refuses the run.
export const OWN_PRICE_CEILING = Object.freeze({ inputPerM: 5.5, outputPerM: 22 });
// The same 10% over the locked price, field by field. A reported cost above the tokens at these prices means the turn
// was served somewhere dearer than planned (a priority endpoint, say), and the run stops before the next turn.
export const OWN_FIELD_PRICE_BOUND = Object.freeze({ inputPerM: 4.4, outputPerM: 22, cacheReadPerM: 0.22, cacheWritePerM: 5.5 });
// OpenRouter documents the reasoning budget at effort low as max(min(max_tokens x 0.2, 128000), 1024) tokens, and
// max_tokens must be strictly above that budget. So this is the lowest max_tokens a request with reasoning can carry.
export const OPENROUTER_REASONING_FLOOR_TOKENS = 1024;
// The own probe's max_tokens. Probe only: production keeps claudeModel.maxTokens. At the ceilings above, the turn-1
// bound alone passes the $0.12 cap (owner, 2026-12-25; $0.10 before the persona grew) above
// (120000 - (message bytes + overhead) x 5.5) / 22 tokens: about 1938 with the current persona, and less if it grows.
export const PROBE_MAX_TOKENS = 1200;
if (!(PROBE_MAX_TOKENS > OPENROUTER_REASONING_FLOOR_TOKENS)) throw new Error('q5: the probe max_tokens must be above the reasoning floor');
// Turn 2 is bounded from turn 1's reported prompt, since the system text is byte for byte the same:
// ceil(margin x P1) + the bytes of turn 2's user message + slack, all at the input ceiling. Chosen in development.
const TURN2_PROMPT_MARGIN = 1.05;
const TURN2_SLACK_TOKENS = 64;
// The only top-level fields an own probe request may carry.
const OWN_BODY_KEYS = Object.freeze(['max_tokens', 'messages', 'model', 'provider', 'reasoning', 'stream', 'usage']);
// The own runner makes one request per turn. Its one connect retry is refused here, so one is the limit.
export const OWN_TURN_CALL_LIMIT = 1;
// The .env name the probe reads. A separate Key, so its spend is not mixed with the bot's.
export const PROBE_KEY_NAME = 'CLO_TEST_API_KEY';
// The same passive window the gate gives a turn.
const OWN_PASSIVE_WINDOW_MS = 285000;
// A stand-in label, as the gate would give one. No ID reaches the model.
const OWN_MEMBER_LABEL = 'U1';
// A fixed moment, so the printed preview of the user message is exact apart from its time field.
const PREVIEW_AT = Date.UTC(2026, 0, 1, 4, 0);
// The Key can round. A difference this small is not a finding.
const KEY_TOLERANCE_MICROS = 1000;
const DEFAULT_LAG_MINUTES = 20;
const POLL_MS = 30000;
const MATCH_RATIO = 0.95;
const CURRENT_LAG_MS = 15 * 60000;
const CURRENT_STREAK = 3;
const STOP_STATUS = new Set([401, 402, 403, 429]);

// Never real. The config the runner reads names only these.
export const FAKE_APP_ID = 'Q5FAKEAPPID000111';
const FAKE_GROUP = 'Q5FAKEGROUP00011112222333344445555';
const FAKE_OWNER = 'Q5FAKEOWNER00011112222333344445555';

// Every text this tool can send, apart from the persona files named in the plan.
export const FIXED = Object.freeze({
  turns: Object.freeze(['一年有几个季节？', '那春天大概是几月到几月？']),
});

const PERSONA_FILES = ['CONTENT-POLICY.md', 'AGENTS.md', 'SOUL.md', 'IDENTITY.md', 'decision-prompt.zh.md'];

const utf8Bytes = (text) => Buffer.byteLength(text, 'utf8');
const usdText = (micros) => `$${(micros / 1e6).toFixed(4)}`;
// A bound the user may pass back as --max-usd, rounded up to the next 100 micro-USD. Not always enough: when the bound
// is a whole multiple of 100, the printed figure equals it, and the CLI's floor(usd * 1e6) can read it back one
// micro-USD short and refuse. The own plan prints the exact micro-USD figure beside it.
const usdUpText = (micros) => `$${(Math.ceil(micros / 100) / 1e4).toFixed(4)}`;
const round6 = (micros) => Number((micros / 1e6).toFixed(6));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// --- the plan ---

function worstCall(body, ceiling) {
  const tokens = utf8Bytes(JSON.stringify(body.messages)) + PROMPT_OVERHEAD_TOKENS;
  return Math.ceil(tokens * ceiling.inputPerM + body.max_tokens * ceiling.outputPerM);
}

export function buildPlan(repoRoot) {
  const example = JSON.parse(readFileSync(join(repoRoot, 'config.example.json'), 'utf8').replace(/^\uFEFF/, ''));
  if (example.claudeModel.id !== 'opus-latest') throw new Error('config.example.json no longer selects opus-latest');
  if (example.decisionModel.id !== DECISION_ID) throw new Error('config.example.json names another decision model');
  const read = (name) => readFileSync(join(repoRoot, 'persona', name), 'utf8');
  const files = PERSONA_FILES.map((name) => {
    const text = read(name);
    return { name, text, bytes: utf8Bytes(text), sha256: createHash('sha256').update(text, 'utf8').digest('hex') };
  });
  // Same assembly the bot uses, including the policy hash and sentinel checks.
  const { systemPrompt } = renderWorkspace(repoRoot, { contentPolicy: { policyFile: join(repoRoot, 'persona', 'CONTENT-POLICY.md'), sha256: POLICY_V1_SHA256, version: example.contentPolicy.version } });
  return buildOwnPlan({
    runtime: 'own',
    primaryId: PRIMARY_ID,
    decisionId: DECISION_ID,
    primaryEffort: example.claudeModel.effort,
    primaryMaxTokens: example.claudeModel.maxTokens,
    contextTokens: example.claudeModel.contextTokens,
    decisionEffort: example.decisionModel.effort,
    decisionMaxTokens: example.decisionModel.maxTokens,
    files,
    texts: { policy: read('CONTENT-POLICY.md'), decisionPrompt: read('decision-prompt.zh.md'), systemPrompt },
  });
}

// The body the own runner builds for a turn, with the probe's max_tokens. Only the time in the user message differs in
// the run, and it has a fixed length, so the bytes are exact.
const ownProbeEffective = (plan) => ({ models: { primary: { id: plan.primaryId, effort: plan.primaryEffort, maxTokens: plan.probeMaxTokens } } });

// A turn's bound at the own ceilings. With no earlier figure it is the byte bound of the exact body. After a turn with
// the same system text, turn 1's reported prompt bounds the system part, so the bound is the smaller of the two:
// (ceil(margin x P1) + the bytes of this user message + slack) at the input ceiling, plus max_tokens at the output one.
export function ownTurnBound(body, priorUsage = null) {
  const byBytes = worstCall(body, OWN_PRICE_CEILING);
  const prompt = num(priorUsage?.prompt_tokens);
  const stored = (num(priorUsage?.prompt_tokens_details?.cached_tokens) ?? 0) + (num(priorUsage?.prompt_tokens_details?.cache_write_tokens) ?? 0);
  if (prompt === null && stored === 0) return byBytes;
  const p1 = Math.max(prompt ?? 0, stored);
  const userBytes = utf8Bytes(JSON.stringify(body.messages[1]));
  const byPrior = Math.ceil((Math.ceil(TURN2_PROMPT_MARGIN * p1) + userBytes + TURN2_SLACK_TOKENS) * OWN_PRICE_CEILING.inputPerM + body.max_tokens * OWN_PRICE_CEILING.outputPerM);
  return Math.min(byBytes, byPrior);
}

// Two turns and no direct call. Turn 1 is itself a direct call with the whole system prompt. Turn 1 has a static
// bound; turn 2 is sent only if its bound, computed from turn 1's figures and its exact body, still fits the cap.
function buildOwnPlan(plan) {
  plan.probeMaxTokens = PROBE_MAX_TOKENS;
  plan.priceCeiling = OWN_PRICE_CEILING;
  // The pre-send check refuses a cache_control with a ttl, so the 1h cache-write price cannot be incurred. Only while
  // that holds is that price left out of the own ceiling (checkCatalog).
  plan.refuseCacheTtl = true;
  plan.calls = [];
  plan.turnCallLimit = OWN_TURN_CALL_LIMIT;
  const first = buildTurnRequest(ownProbeEffective(plan), plan.texts.systemPrompt, ownTurn(FIXED.turns[0], { at: PREVIEW_AT, i: 0 }));
  const firstBound = ownTurnBound(first);
  const second = buildTurnRequest(ownProbeEffective(plan), plan.texts.systemPrompt, ownTurn(FIXED.turns[1], { at: PREVIEW_AT, i: 1, history: ownHistory(FIXED.turns[0], PREVIEW_AT, '') }));
  plan.turns = [
    { id: 'own_turn_1', text: FIXED.turns[0], boundMicros: firstBound, worstMicros: firstBound, messageBytes: utf8Bytes(JSON.stringify(first.messages)), gated: false },
    { id: 'own_turn_2', text: FIXED.turns[1], boundMicros: null, worstMicros: null, gated: true },
  ];
  // Turn 2's user message with an empty answer. Each byte of the real answer, after JSON escaping, adds to it.
  plan.turn2BaseUserBytes = utf8Bytes(JSON.stringify(second.messages[1]));
  plan.totalWorstMicros = firstBound;
  plan.maxModelCalls = plan.turns.length * plan.turnCallLimit;
  plan.userPreview = ownUserPreview();
  return plan;
}

export function printPlan(plan, say) {
  printOwnPlan(plan, say);
}

// The own runner's user message for each planned turn. The second one carries the first turn and her answer to it as
// recent lines; the answer is not known before the run, so the printed preview has a placeholder for it.
const ANSWER_PLACEHOLDER = "<the model's answer to turn 1>";

export function ownTurn(text, { at, history = [], i = 0 }) {
  return {
    turnId: randomUUID(),
    eventKey: `q5_own_turn_${i + 1}`,
    groupKey: 'q5',
    cls: 'at',
    tier: 'addressed',
    required: true,
    senderLabel: OWN_MEMBER_LABEL,
    speakerLabel: null,
    text,
    history,
    receivedAt: at,
    msgTs: at,
    deadlineAt: at + OWN_PASSIVE_WINDOW_MS,
  };
}

export const ownHistory = (prevText, prevAt, answer) => [
  { sender: OWN_MEMBER_LABEL, body: prevText, timestamp: prevAt },
  { sender: OWN_LABEL, body: answer, timestamp: prevAt, own: true },
];

function ownUserPreview() {
  return FIXED.turns.map((text, i) => renderUserMessage(ownTurn(text, {
    at: PREVIEW_AT, i, history: i === 0 ? [] : ownHistory(FIXED.turns[i - 1], PREVIEW_AT, ANSWER_PLACEHOLDER),
  })));
}

function printOwnPlan(plan, say) {
  const [t1, t2] = plan.turns;
  const ceil = plan.priceCeiling;
  const perByte = `$${(ceil.inputPerM / 1e6).toFixed(7)}`;
  say('Q5 paid probe: plan (runtime own)');
  say(`Models: primary ${plan.primaryId} (selector opus-latest; if the catalog resolves it to anything else the run refuses). The decision model ${plan.decisionId} is only checked in the catalog: no decision call is made.`);
  say(`Planned calls: ${plan.calls.length} direct, then ${plan.turns.length} turns through the project's own turn runner, each limited to ${plan.turnCallLimit} model request. At most ${plan.maxModelCalls} model calls. No retries: the runner's one connect retry is refused here.`);
  say('There is no Gateway, no QQ and no mock QQ in this mode. The runner and its OpenRouter client run in this process, with a fetch that reaches the model host only and refuses a second request in a turn before it leaves.');
  say(`Probe bounds, apart from production: max_tokens ${plan.probeMaxTokens} (claudeModel.maxTokens stays ${plan.primaryMaxTokens} in production; OpenRouter documents a reasoning budget of at least ${OPENROUTER_REASONING_FLOOR_TOKENS} tokens, and max_tokens must be above it), and price ceilings of $${ceil.inputPerM}/$${ceil.outputPerM} per million, the locked price plus 10%. A catalog price above them refuses the run.`);
  say(`  ${t1.id}: own turn runner, bound ${usdUpText(t1.boundMicros)} (${t1.boundMicros} micro-USD, rounded up) = (${t1.messageBytes} bytes of messages + ${PROMPT_OVERHEAD_TOKENS}) x $${ceil.inputPerM}/M + ${plan.probeMaxTokens} x $${ceil.outputPerM}/M. Sends: full system prompt with one cache marker at its end, and the user message below. No tools.`);
  say(`  ${t2.id}: sent only if it fits. Right before it would be sent, its bound B2 is computed from its exact body: the smaller of its byte bound and (ceil(${TURN2_PROMPT_MARGIN} x P1) + the bytes of its user message + ${TURN2_SLACK_TOKENS}) x $${ceil.inputPerM}/M + ${plan.probeMaxTokens} x $${ceil.outputPerM}/M, where P1 is turn 1's reported prompt tokens, or its cached plus cache-write tokens if more. If the spend counted so far plus B2 would pass --max-usd, it is recorded as skipped_cap and nothing is sent.`);
  say(`Turn 2's threshold depends on how long turn 1's answer is: its user message is ${plan.turn2BaseUserBytes} bytes plus the answer's bytes after JSON escaping (about 3 per Chinese character), and each byte adds ${perByte} to B2. A long answer can make turn 2 skip.`);
  say(`Worst case before the run: ${usdUpText(plan.totalWorstMicros)} (${plan.totalWorstMicros} micro-USD, rounded up), turn 1 only. A --max-usd below ${plan.totalWorstMicros} micro-USD is refused. Turn 2 is sent only if its bound B2 fits in what is left under --max-usd.`);
  say(`What is guaranteed, and what it rests on: turn 1 stays within ${usdUpText(t1.boundMicros)} provided its completion tokens are at most max_tokens (${plan.probeMaxTokens}), its prompt tokens are at most the message bytes plus ${PROMPT_OVERHEAD_TOKENS}, and the price charged is at or below the ceiling above. None of these can be checked before the request leaves: each is checked after turn 1, so a breach stops the run only after turn 1 was charged. The total stays within --max-usd provided the usage OpenRouter reports is accurate, because B2 and the counted spend rest on it, and provided turn 2 costs no more than B2: its price charged at or below the ceiling above, its completion tokens at most max_tokens, and its prompt tokens within the estimate B2 used (the margin ${TURN2_PROMPT_MARGIN} and the slack ${TURN2_SLACK_TOKENS} are allowances, not derived from data). Turn 2 is the last turn, so the checks after it only report a breach; they prevent nothing. The Key's daily limit, which must not be above --max-usd, is the unconditional backstop. It can only refuse a request that has not started: whether OpenRouter cuts off one already running when the limit is reached is not known, so that last request may finish past it.`);
  say("No max_price is sent. That the base model ID is not routed to the fast endpoint is an inference from OpenRouter's routing docs, not something this tool can check. After turn 1 the run stops if the reported cost is above its tokens at the locked price plus 10% (price_above_bound), if completion tokens are above max_tokens, or if prompt tokens are above the message bytes plus the overhead.");
  say(`Each request is checked before it leaves, and refused if any of this differs: exactly the fields ${OWN_BODY_KEYS.join(', ')}; model ${plan.primaryId}; max_tokens ${plan.probeMaxTokens}; stream false; reasoning {effort:'low'}; usage {include:true}; provider {require_parameters:true} only; no tools; two messages; one cache_control in the whole body, {type:'ephemeral'} with no ttl, on the system part; the same system text in both turns; no more bytes than the bound was computed from.`);
  say('No data in this mode: content_policy_block, decision_prompt and the ledger.decisionHoldInputTokens suggestion. No direct or decision call is made, so those lines print no data. They are not measurements.');
  say("The hard ceiling is the Key's daily limit on OpenRouter, because only OpenRouter can refuse a request. It must not be above --max-usd, or the run refuses to start. It covers the whole UTC day, including other use of the Key. This mode reads CLO_TEST_API_KEY, a separate Key for this probe, not the chat Key.");
  say('The second turn comes right after the first, so it should read the system prompt from the cache. The cache read is recorded.');
  say('After the calls it reads the Key endpoint (no charge) until the spend shows up, to measure the reconciliation lag.');
  say('');
  say('Exact fixed texts:');
  FIXED.turns.forEach((t, i) => say(`  turn ${i + 1}: ${t}`));
  say('');
  say('The user message of each turn, as the runner builds it. Only the time differs in the run:');
  plan.userPreview.forEach((u, i) => say(`  turn ${i + 1}:\n${u}`));
  say(`  In turn 2, ${ANSWER_PLACEHOLDER} stands for the model's real answer to turn 1, which is kept in memory only.`);
  say('');
  say('Exact persona files sent, as one system prompt:');
  for (const f of plan.files.filter((x) => x.name !== 'decision-prompt.zh.md')) {
    say(`--- persona/${f.name} (${f.bytes} bytes, sha256 ${f.sha256}) ---`);
    say(f.text.trimEnd());
  }
  say('--- end of files ---');
}

// --- spend ---

export function createSpendTracker(capMicros) {
  let reported = 0;
  let countedAtWorst = 0;
  let missingCount = 0;
  const total = () => reported + countedAtWorst;
  return {
    canAfford: (worstMicros) => total() + worstMicros <= capMicros,
    addReported(micros) { reported += micros; },
    // No figure is not a free call.
    addMissing(worstMicros) {
      countedAtWorst += worstMicros;
      missingCount += 1;
    },
    totals: () => ({ reportedMicros: reported, countedAtWorstMicros: countedAtWorst, missingCount, totalMicros: total(), capMicros }),
  };
}

// A positive, finite usage.cost. Zero, absent or malformed counts as missing.
export function reportedCostMicros(usage) {
  const cost = usage?.cost;
  return typeof cost === 'number' && Number.isFinite(cost) && cost > 0 ? Math.ceil(cost * 1e6) : null;
}

// --- results: numbers and classifications only ---

const RESULT_KEYS = new Set([
  'at', 'kind', 'id', 'role', 'httpStatus', 'class', 'stopReason', 'finishReason', 'nativeFinish', 'promptTokens', 'completionTokens', 'reasoningTokens',
  'cachedTokens', 'cacheWriteTokens', 'costUsd', 'countedUsd', 'usageMissing', 'worstUsd', 'durationMs', 'modelMatches', 'providerName', 'contentChars',
  'refusalPresent', 'errorCode', 'errorType', 'metadataKeys', 'metadataTypes', 'limitSource', 'planCalls', 'planTurns', 'maxModelCalls', 'maxUsd',
  'primaryModel', 'decisionModel', 'keyLimitUsd', 'keyRemainingUsd', 'keyLimitReset', 'state', 'reason', 'tier', 'heldUsd', 'actualUsd', 'source',
  'posts', 'modelCalls', 'modelCallErrors', 'hostNotices', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'alerts', 'paidPaused', 'refusedHosts',
  'qqRouteAttempt', 'firstDeltaMs', 'matchedMs', 'timedOut', 'polls', 'keyDeltaUsd', 'reportedUsd', 'countedAtWorstUsd', 'missingCount', 'totalUsd', 'capUsd',
  'name', 'current', 'suggested', 'basis', 'observed', 'tokens', 'catalogInputPerM', 'catalogOutputPerM', 'completed', 'testMode',
  'guardRequests', 'refusedRequests', 'hiddenCalls', 'turnCallLimit', 'tokenCostUsd', 'flags', 'unusedPriceFields',
  'runtime', 'cacheMarker', 'sameSystem', 'collects', 'cacheHit', 'started', 'skipped',
]);
const SAFE_STRING = /^[A-Za-z0-9_.:/~+-]{1,64}$/;
const KEY_SHAPED = /^sk-|sk-or-/i;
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

// Off Windows the result file is 0600, and one an earlier run left wider is narrowed before the first line. A folder it
// creates is 0700; main narrows the captures folder itself.
export function resultWriter(path, secrets = []) {
  if (IS_WINDOWS) mkdirSync(dirname(path), { recursive: true });
  else mkdirPrivate(dirname(path));
  const append = IS_WINDOWS ? null : privateAppender(path);
  return (line) => {
    const text = JSON.stringify(sanitizeResult({ at: new Date().toISOString(), ...line }));
    if (IS_WINDOWS) appendFileSync(path, `${secrets.reduce((acc, s) => acc.split(s).join('[hidden]'), text)}\n`);
    else append(`${secrets.reduce((acc, s) => acc.split(s).join('[hidden]'), text)}\n`);
  };
}

// --- provider answers ---

// A structured marker names the error. A word in free text only suggests it: 'another region restarted' is a server
// message. Fields that quote someone's text are not searched at all. The real shape has not been seen; Q5 measures it.
const REGION_MARKER = /unsupported_(country|region)/i;
const REGION_WORD = /\b(regions?|country|countries|territor(y|ies)|geograph\w*)\b/i;
const FINISH = new Set(['stop', 'length', 'tool_calls', 'content_filter', 'error', 'function_call']);
const NATIVE_FINISH = new Set(['end_turn', 'max_tokens', 'stop_sequence', 'tool_use', 'refusal', 'pause_turn', 'STOP', 'MAX_TOKENS', 'stop', 'length']);
// Closed lists. Provider text cannot reach the file by being plain ASCII. An unknown name is noted, not copied.
const METADATA_KEYS = new Set(['flagged_input', 'reasons', 'reason', 'raw', 'provider_name', 'limit_source', 'model_slug', 'model', 'provider', 'is_byok', 'country', 'region', 'territory', 'code', 'type', 'status', 'error', 'message', 'moderation', 'category', 'categories', 'retry_after', 'headers']);
const ERROR_TYPES = new Set(['invalid_request_error', 'authentication_error', 'permission_error', 'not_found_error', 'rate_limit_error', 'api_error', 'overloaded_error', 'server_error', 'timeout_error', 'moderation', 'forbidden', 'error']);
const PROVIDERS = new Map([['Anthropic', 'anthropic'], ['Amazon Bedrock', 'amazon_bedrock'], ['Google', 'google'], ['Google Vertex', 'google_vertex'], ['Google AI Studio', 'google_ai_studio'], ['Azure', 'azure'], ['OpenRouter', 'openrouter']]);
const LIMIT_SOURCES = new Set(['openrouter_key_limit', 'openrouter_credits']);
const LIMIT_RESETS = new Set(['daily', 'weekly', 'monthly']);

const oneOf = (set, v) => (typeof v === 'string' && v ? (set.has(v) ? v : 'other') : null);
const providerSlug = (v) => (typeof v === 'string' && v ? (PROVIDERS.get(v) ?? 'other') : null);
const metadataName = (k) => (METADATA_KEYS.has(k) ? k : 'other_key');

// Reads provider words in memory to pick a class. Only the class and the key names ever leave this function.
export function classifyError(httpStatus, error) {
  const status = Number.isInteger(error?.code) && error.code >= 100 && error.code < 600 ? error.code : httpStatus;
  const meta = error?.metadata && typeof error.metadata === 'object' && !Array.isArray(error.metadata) ? error.metadata : null;
  const { flagged_input: _flagged, reasons: _reasons, raw: _raw, ...searchable } = meta ?? {};
  const haystack = JSON.stringify([error?.code, error?.type, error?.message, searchable]);
  const moderationShape = status === 403 && meta && ('flagged_input' in meta || 'reasons' in meta);
  let cls;
  if (REGION_MARKER.test(haystack)) cls = 'region';
  else if (moderationShape) cls = 'moderation';
  else if (meta?.limit_source === 'openrouter_key_limit') cls = 'key_limit';
  else if (meta?.limit_source === 'openrouter_credits') cls = 'credits';
  else if (REGION_WORD.test(haystack)) cls = 'region_suspected';
  else if (status === 401) cls = 'auth';
  else if (status === 402) cls = 'payment';
  else if (status === 403) cls = 'forbidden_other';
  else if (status === 429) cls = 'rate_limit';
  else if (status >= 500) cls = 'server';
  else if (status === 408) cls = 'timeout';
  else cls = 'bad_request';
  return {
    class: cls,
    status,
    stop: cls === 'region' || cls === 'region_suspected' || STOP_STATUS.has(status),
    errorCode: num(error?.code),
    errorType: oneOf(ERROR_TYPES, error?.type),
    metadataKeys: [...new Set(Object.keys(meta ?? {}).map(metadataName))],
    metadataTypes: [...new Set(Object.entries(meta ?? {}).map(([k, v]) => `${metadataName(k)}:${Array.isArray(v) ? 'array' : typeof v}`))],
    limitSource: LIMIT_SOURCES.has(meta?.limit_source) ? meta.limit_source : null,
    providerName: providerSlug(meta?.provider_name),
  };
}

// Redirects are refused too. Following one could leave the model host, and a 307 would send a paid POST again.
export function restrictedFetch(baseUrl, fetchImpl) {
  const origin = new URL(baseUrl).origin;
  return (url, init) => {
    if (new URL(url).origin !== origin) throw new Error('q5: a request outside the model host was refused');
    return fetchImpl(url, { ...init, redirect: 'error' });
  };
}

const parseJson = (raw) => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

// The tokens at the catalog price. A reported cost can sit far below this, for example if it only covers a fee.
export function tokenCostMicros(usage, price) {
  const prompt = num(usage?.prompt_tokens);
  const completion = num(usage?.completion_tokens);
  if (!price || (prompt === null && completion === null)) return null;
  const cached = num(usage?.prompt_tokens_details?.cached_tokens) ?? 0;
  const written = num(usage?.prompt_tokens_details?.cache_write_tokens) ?? 0;
  const plain = Math.max(0, (prompt ?? 0) - cached - written);
  return Math.ceil(plain * price.inputPerM + cached * price.cacheReadPerM + written * price.cacheWritePerM + (completion ?? 0) * price.outputPerM);
}

export function probeConfig({ repoRoot, qqBase, port, modelBase = null }) {
  const cfg = JSON.parse(readFileSync(join(repoRoot, 'config.example.json'), 'utf8').replace(/^\uFEFF/, ''));
  cfg.mode = 'live';
  cfg.gatewayPort = port; // an old key: it configures nothing the runner does
  cfg.qq.enabled = true;
  cfg.qq.appId = FAKE_APP_ID;
  cfg.qq.apiBaseUrl = qqBase;
  cfg.qq.tokenBaseUrl = qqBase;
  cfg.qq.allowedGroupIds = [FAKE_GROUP];
  cfg.qq.groups = { [FAKE_GROUP]: { label: 'q5', interject: false, nameMention: false, noticeGiven: true } };
  cfg.qq.owner.groupMember = { [FAKE_GROUP]: [FAKE_OWNER] };
  if (modelBase) cfg.openrouter = { baseUrl: modelBase };
  return cfg;
}

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

// --- the own runtime stage: the project's turn runner, in this process, with no Gateway and no QQ ---

const QQ_HOST = /(^|\.)(qq\.com|tencent\.com)$/i;

// Only the effective config names a QQ address, so that is what is checked.
export function assertOwnNoQqRoute(effective) {
  if (effective?.runtime !== 'own') throw new Error('q5: the effective config is not the own runtime');
  for (const url of [effective?.qq?.apiBaseUrl, effective?.qq?.tokenBaseUrl]) {
    if (!url || !isLoopback(url)) throw new Error('q5: the QQ endpoint is not loopback');
  }
  if (effective?.qq?.appId !== FAKE_APP_ID) throw new Error('q5: the QQ identity is not the fake one');
}

// What the runner reads. Nothing is written: there is no Gateway, no session store and no temp root in this mode.
export function ownEffective({ repoRoot, catalog, baseUrl, testMode }) {
  const cfg = probeConfig({ repoRoot, qqBase: 'http://127.0.0.1:9', port: 1, modelBase: testMode ? baseUrl : null });
  cfg.runtime = 'own';
  // The probe's own output cap. Nothing outside this process reads this config.
  cfg.claudeModel.maxTokens = PROBE_MAX_TOKENS;
  // Paths are only named, never created. buildEffective needs them for the policy files, which come from the project.
  const paths = resolvePaths({ CLO_TEST_ROOT: join(tmpdir(), 'clo-q5-own-unused') });
  const effective = buildEffective(cfg, { paths, modelsLock: lockFromCatalog(cfg, catalog), env: { CLO_TEST_ROOT: paths.root } });
  assertOwnNoQqRoute(effective);
  if (effective.openrouter.baseUrl !== baseUrl) throw new Error('q5: the runner would use another model host');
  return effective;
}

const isChatPost = (url, init) => String(init?.method ?? 'GET').toUpperCase() === 'POST' && /\/chat\/completions$/.test(url.pathname);

const countKey = (v, key) => (v && typeof v === 'object'
  ? Object.entries(v).reduce((n, [k, x]) => n + (k === key ? 1 : 0) + countKey(x, key), 0)
  : 0);
const sameKeys = (obj, keys) => {
  const have = Object.keys(obj).sort();
  return have.length === keys.length && have.every((k, i) => k === keys[i]);
};

// The checks on an own request before it may leave. Each has its own reason, which becomes the run's stop reason.
// messageBytes is what the turn's bound was computed from; firstSystem is the system text turn 1 sent, if any.
export function ownPresendRefusal(body, { plan, messageBytes, firstSystem = null }) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'presend_unreadable';
  if ('tools' in body || 'tool_choice' in body) return 'presend_tools';
  if (!sameKeys(body, OWN_BODY_KEYS)) return 'presend_fields';
  if (body.model !== plan.primaryId || String(body.model).includes(':')) return 'presend_model';
  if (body.max_tokens !== plan.probeMaxTokens) return 'presend_max_tokens';
  if (body.stream !== false) return 'presend_stream';
  if (!isDeepStrictEqual(body.reasoning, { effort: 'low' })) return 'presend_reasoning';
  if (!isDeepStrictEqual(body.usage, { include: true })) return 'presend_usage';
  if (!isDeepStrictEqual(body.provider, { require_parameters: true })) return 'presend_provider';
  const msgs = body.messages;
  if (!Array.isArray(msgs) || msgs.length !== 2 || msgs[0]?.role !== 'system' || msgs[1]?.role !== 'user' || typeof msgs[1].content !== 'string') return 'presend_messages';
  const sys = msgs[0].content;
  const block = Array.isArray(sys) && sys.length === 1 && sys[0] && typeof sys[0] === 'object' ? sys[0] : null;
  // With a ttl the 1h cache-write price applies, which the own ceiling leaves out only while this refuses it.
  const markerOk = plan.refuseCacheTtl
    ? isDeepStrictEqual(block?.cache_control, { type: 'ephemeral' })
    : block?.cache_control?.type === 'ephemeral';
  if (countKey(body, 'cache_control') !== 1 || !block || block.type !== 'text' || !sameKeys(block, ['cache_control', 'text', 'type']) || !markerOk) return 'presend_cache_control';
  if (typeof block.text !== 'string' || block.text !== plan.texts.systemPrompt || (firstSystem !== null && block.text !== firstSystem)) return 'presend_system_changed';
  if (!(utf8Bytes(JSON.stringify(msgs)) <= messageBytes)) return 'presend_bytes';
  return null;
}

// The turns go through the same runner and client the bot uses. The probe owns three things around them: a fetch that
// reaches the model host only and lets one request leave per turn, an exit stand-in that only keeps the text in memory,
// and the spend count, which reads usage from the same response the runner read. factories is for tests.
export async function runOwnStage({ plan, catalog, baseUrl, key, tracker, record, say, testMode, repoRoot, signal, http, prices, now = Date.now, factories = {} }) {
  const makeRunner = factories.createTurnRunner ?? createTurnRunner;
  const makeClient = factories.createOpenRouterClient ?? createOpenRouterClient;
  const refusedHosts = new Set();
  const collected = [];
  const events = [];
  const lines = [];
  let active = null;
  let stopReason = null;
  const finish = () => {
    const hosts = [...refusedHosts];
    const qqAttempt = hosts.some((h) => QQ_HOST.test(h));
    if (qqAttempt) stopReason = 'qq_route_attempt';
    record({ kind: 'own_stage', runtime: 'own', state: stopReason ?? 'finished', refusedHosts: hosts, qqRouteAttempt: qqAttempt });
    return { stop: stopReason };
  };
  try {
    const effective = ownEffective({ repoRoot, catalog, baseUrl, testMode });
    const modelOrigin = new URL(baseUrl).origin;
    // Every refusal happens before anything leaves. Out of a turn, nothing may leave at all.
    const turnFetch = async (url, init) => {
      let target;
      try {
        target = new URL(url);
      } catch {
        throw new Error('q5: an unreadable address was refused');
      }
      if (target.origin !== modelOrigin || QQ_HOST.test(target.hostname)) {
        refusedHosts.add(target.hostname);
        throw new Error('q5: a request outside the model host was refused');
      }
      if (!isChatPost(target, init)) throw new Error('q5: only model requests are allowed in a turn');
      const slot = active;
      if (!slot || slot.requests >= plan.turnCallLimit) {
        if (slot) slot.refused += 1;
        throw new Error('q5: a request over the turn limit was refused before it left');
      }
      const body = parseJson(String(init?.body ?? ''));
      const refusal = ownPresendRefusal(body, { plan, messageBytes: slot.messageBytes, firstSystem: slot.firstSystem });
      if (refusal) {
        slot.refusedReason ??= refusal;
        throw new Error('q5: a request unlike the planned one was refused before it left');
      }
      slot.requests += 1;
      slot.bodies.push(body);
      const res = await http(url, init);
      slot.status = res.status;
      try {
        slot.observed = parseJson(await res.clone().text());
      } catch {
        // Cut off. The runner sees the same thing, and the call counts at its worst below.
      }
      return res;
    };
    // Kept in memory for the next turn's recent lines, and dropped when the stage ends. It has nothing that can post.
    const exitStandIn = Object.freeze({
      collect(turnId, payload, info) {
        collected.push({ turnId, text: typeof payload?.text === 'string' ? payload.text : '', kind: info?.kind ?? null });
      },
    });
    const log = (event, data = {}) => events.push({ event, kind: data.kind ?? null, reason: data.reason ?? null });
    const client = makeClient({ fetch: turnFetch, getKey: () => key, getBaseUrl: () => effective.openrouter.baseUrl, log, now });
    const dispatchTurn = makeRunner({
      client, getEffective: () => effective, readSystemPrompt: () => plan.texts.systemPrompt, getExit: () => exitStandIn, log, now,
      // This tool retries no paid call, not even one that surely did not leave.
      beforeRetry: () => false,
    });
    say('Own turn runner ready in this process. No Gateway and no QQ.');

    let prev = null;
    let firstSystem = null;
    for (const [i, planned] of plan.turns.entries()) {
      if (signal?.aborted) {
        stopReason = 'interrupted';
        break;
      }
      const at = now();
      const turn = ownTurn(planned.text, { at, i, history: prev ? ownHistory(prev.text, prev.at, prev.answer) : [] });
      // The body the runner will build from the same turn, so the bound and the pre-send check use the bytes that leave.
      const expected = buildTurnRequest(effective, plan.texts.systemPrompt, turn);
      const messageBytes = utf8Bytes(JSON.stringify(expected.messages));
      const bound = ownTurnBound(expected, prev?.usage ?? null);
      if (planned.boundMicros !== null && !(bound <= planned.boundMicros)) {
        stopReason = 'bound_above_plan';
        say(`${planned.id}: its bound ${bound} micro-USD is above the planned ${planned.boundMicros} micro-USD, so nothing was sent.`);
        break;
      }
      if (!tracker.canAfford(bound)) {
        if (!planned.gated) {
          stopReason = 'cap';
          break;
        }
        // The planned way for turn 2 not to run: nothing is sent, and the run goes on to the Key reads.
        const { totalMicros, capMicros } = tracker.totals();
        const line = { kind: 'own_turn', id: planned.id, runtime: 'own', state: 'skipped_cap', started: false, guardRequests: 0, modelCalls: 0, countedUsd: 0, worstUsd: round6(bound), totalUsd: round6(totalMicros), capUsd: round6(capMicros) };
        lines.push(line);
        record(line);
        say(`${planned.id}: skipped_cap. Its bound ${usdText(bound)} plus the ${usdText(totalMicros)} counted so far would pass the cap ${usdText(capMicros)}, so nothing was sent.`);
        break;
      }
      const slot = { requests: 0, refused: 0, bodies: [], observed: null, status: null, messageBytes, firstSystem, refusedReason: null };
      const seenEvents = events.length;
      active = slot;
      let result;
      try {
        result = await dispatchTurn(turn, { signal });
      } catch {
        // Whether a request left is not known, so it counts as having run.
        result = { started: true, hostError: true, aborted: false, usage: null };
      } finally {
        active = null;
      }
      const mine = collected.filter((c) => c.turnId === turn.turnId);
      const answer = mine.length === 1 && mine[0].kind === 'final' ? mine[0].text : null;
      const system = slot.bodies[0]?.messages?.[0]?.content;
      const block = Array.isArray(system) && system.length === 1 ? system[0] : null;
      const cacheMarker = block?.cache_control?.type === 'ephemeral';
      const systemText = typeof block?.text === 'string' ? block.text : null;
      firstSystem ??= systemText;
      const sameSystem = systemText !== null && systemText === firstSystem && systemText === plan.texts.systemPrompt;

      // Spend comes from the response itself, as in a direct call. A request that left with no figure is never free.
      const obs = slot.observed;
      const usage = obs && typeof obs === 'object' ? obs.usage ?? null : null;
      // One request at most, so a turn with no figure counts at its own bound, or at its tokens if those say more.
      const sent = slot.requests;
      const cost = reportedCostMicros(usage);
      const byTokens = tokenCostMicros(usage, prices);
      let counted = 0;
      if (sent > 0 && cost === null) {
        counted = Math.max(bound, byTokens ?? 0);
        tracker.addMissing(counted);
      } else if (sent > 0) {
        counted = Math.max(cost, byTokens ?? 0);
        tracker.addReported(counted);
      }
      // The two bounds rest on these: output within max_tokens, a prompt no larger than its bytes, and the price the
      // ceilings assume. Any of them failing stops the run before another turn.
      const promptTokens = num(usage?.prompt_tokens);
      const completionTokens = num(usage?.completion_tokens);
      let boundStop = null;
      if (sent > 0 && completionTokens !== null && completionTokens > plan.probeMaxTokens) boundStop = 'completion_above_bound';
      else if (sent > 0 && promptTokens !== null && promptTokens > slot.messageBytes + PROMPT_OVERHEAD_TOKENS) boundStop = 'prompt_above_bound';
      else if (sent > 0 && cost !== null && (promptTokens === null || completionTokens === null)) boundStop = 'usage_tokens_missing';
      else if (sent > 0 && cost !== null && cost > tokenCostMicros(usage, OWN_FIELD_PRICE_BOUND) + KEY_TOLERANCE_MICROS) boundStop = 'price_above_bound';
      const status = slot.status;
      const httpError = status !== null && (status < 200 || status >= 300 || Boolean(obs?.error));
      const c = httpError ? classifyError(status, obs?.error ?? null) : null;
      const choice = Array.isArray(obs?.choices) ? obs.choices[0] : null;
      const turnModel = events.slice(seenEvents).find((e) => e.event === 'turn_model');
      let state;
      if (!result.started) state = 'not_started';
      else if (result.aborted) state = 'aborted';
      else if (result.hostError) state = 'failed';
      else state = answer === null ? 'silent' : 'completed';
      const cachedTokens = num(usage?.prompt_tokens_details?.cached_tokens);
      const line = {
        kind: 'own_turn',
        id: planned.id,
        runtime: 'own',
        state,
        started: result.started === true,
        reason: slot.refusedReason ?? (result.started ? (turnModel?.reason ?? null) : (result.reason ?? null)),
        class: c?.class ?? turnModel?.kind ?? null,
        httpStatus: status,
        errorCode: c?.errorCode ?? null,
        errorType: c?.errorType ?? null,
        metadataKeys: c?.metadataKeys ?? [],
        metadataTypes: c?.metadataTypes ?? [],
        limitSource: c?.limitSource ?? null,
        providerName: c?.providerName ?? providerSlug(obs?.provider),
        finishReason: FINISH.has(choice?.finish_reason) ? choice.finish_reason : (choice?.finish_reason ? 'other' : null),
        nativeFinish: NATIVE_FINISH.has(choice?.native_finish_reason) ? choice.native_finish_reason : (choice?.native_finish_reason ? 'other' : null),
        promptTokens,
        completionTokens,
        reasoningTokens: num(usage?.completion_tokens_details?.reasoning_tokens),
        cachedTokens,
        cacheWriteTokens: num(usage?.prompt_tokens_details?.cache_write_tokens),
        inputTokens: num(result.usage?.input),
        outputTokens: num(result.usage?.output),
        cacheReadTokens: num(result.usage?.cacheRead),
        cacheHit: i === 0 ? null : (cachedTokens ?? 0) > 0,
        modelMatches: obs && typeof obs.model === 'string' ? obs.model === plan.primaryId : null,
        contentChars: answer === null ? 0 : answer.length,
        refusalPresent: Boolean(choice?.message?.refusal),
        usageMissing: sent > 0 && cost === null,
        costUsd: cost === null ? null : round6(cost),
        tokenCostUsd: byTokens === null ? null : round6(byTokens),
        actualUsd: sent > 0 && cost !== null ? round6(counted) : null,
        countedUsd: round6(counted),
        worstUsd: round6(bound),
        durationMs: now() - at,
        guardRequests: sent,
        refusedRequests: slot.refused,
        turnCallLimit: plan.turnCallLimit,
        cacheMarker: sent > 0 ? cacheMarker : null,
        sameSystem: sent > 0 ? sameSystem : null,
        collects: mine.length,
        modelCalls: sent,
        modelCallErrors: result.hostError ? 1 : 0,
        hostNotices: 0,
      };
      lines.push(line);
      record(line);
      say(`${planned.id}: state ${state}, ${sent} model request(s), counted ${usdText(counted)}${line.usageMissing ? ' (no usage, counted at its bound)' : ''}${i > 0 ? `, cache read ${cachedTokens ?? 0} tokens` : ''}.`);

      if (signal?.aborted || result.aborted) stopReason = 'interrupted';
      else if (slot.refusedReason) {
        stopReason = slot.refusedReason;
        say(`The request was refused before it left: ${slot.refusedReason}. Nothing was sent, so nothing is counted.`);
      } else if (slot.refused > 0) {
        stopReason = 'turn_call_limit';
        say(`The runner tried more than ${plan.turnCallLimit} model request in one turn. The extra one was refused before it left.`);
      } else if (c?.stop) stopReason = c.class;
      else if (boundStop) {
        stopReason = boundStop;
        say(`Stopped after ${planned.id}: ${boundStop}. The figures it reported break an assumption the bounds rest on, so no further turn is sent.`);
      } else if (sent > 0 && (!cacheMarker || !sameSystem)) stopReason = 'cache_marker_missing';
      else if (!result.started) stopReason = 'own_turn_not_started';
      else if (state !== 'completed' || mine.length !== 1) stopReason = 'own_turn_failed';
      else if (line.usageMissing) stopReason = 'usage_missing';
      if (stopReason) break;
      prev = { text: planned.text, at, answer, usage };
    }
    // The point of the second turn: the prefix written by the first should now be read from the cache.
    const warm = lines[1];
    if (warm?.state === 'skipped_cap') {
      record({ kind: 'measure', name: 'warm_cache_read', tokens: null, cacheHit: null, state: 'skipped_cap' });
      say('The warm turn was skipped, so the cache read was not measured in this run.');
    } else if (warm && warm.guardRequests > 0) {
      record({ kind: 'measure', name: 'warm_cache_read', tokens: warm.cachedTokens, cacheHit: warm.cacheHit });
      say(warm.cacheHit
        ? `Warm turn read ${warm.cachedTokens} tokens from the cache.`
        : 'Note: the warm turn read nothing from the cache. Caching may not be working on this route; a cached turn would then cost several times more.');
    }
    return finish();
  } finally {
    active = null;
    collected.length = 0;
  }
}

// --- Key lag ---

async function readKey({ http, baseUrl, key }) {
  let res;
  let body;
  try {
    res = await http(`${baseUrl}/key`, { method: 'GET', headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000) });
    body = parseJson(await res.text());
  } catch {
    return { ok: false, class: 'network', httpStatus: null };
  }
  if (!res.ok) {
    const c = classifyError(res.status, body?.error ?? null);
    return { ok: false, class: c.class, httpStatus: res.status, ...c };
  }
  const d = body?.data;
  if (num(d?.usage) === null) return { ok: false, class: 'bad_shape', httpStatus: res.status };
  return { ok: true, usage: d.usage, limit: num(d.limit), remaining: num(d.limit_remaining), limitReset: typeof d.limit_reset === 'string' ? d.limit_reset : null };
}

// Once at every exit after anything paid was tried, stop or no stop: that is when spend is least certain. The Key can
// lag, so a low figure proves nothing, and a high one means more was spent than this run counted.
async function closingKeyCheck({ http, baseUrl, key, baselineUsage, totals, record, say }) {
  const k = await readKey({ http, baseUrl, key });
  const flags = [];
  if (totals.totalMicros > totals.capMicros) flags.push('tracker_above_cap');
  if (!k.ok) {
    flags.push('key_unreadable');
    record({ kind: 'key_check', class: k.class, httpStatus: k.httpStatus, flags });
    say('Could not read the Key at the end, so the spend could not be compared with it. Check OpenRouter by hand.');
    return { flags };
  }
  const deltaMicros = Math.round((k.usage - baselineUsage) * 1e6);
  if (deltaMicros > totals.capMicros) flags.push('key_delta_above_cap');
  if (deltaMicros > totals.totalMicros + KEY_TOLERANCE_MICROS) flags.push('key_delta_above_tracker');
  record({ kind: 'key_check', class: 'ok', keyDeltaUsd: round6(deltaMicros), totalUsd: round6(totals.totalMicros), capUsd: round6(totals.capMicros), flags });
  say(`Key spend since the start: ${usdText(deltaMicros)}, counted here ${usdText(totals.totalMicros)}, cap ${usdText(totals.capMicros)}. The Key can lag behind, so a lower figure proves nothing.`);
  if (flags.includes('key_delta_above_cap')) say('WARNING: the Key shows more than the cap. Check OpenRouter by hand.');
  if (flags.includes('key_delta_above_tracker')) say('WARNING: the Key shows more than this run counted. Either calls went uncounted, or something else used this Key.');
  if (flags.includes('tracker_above_cap')) say('WARNING: the running total went past the cap.');
  return { flags };
}

async function measureLag({ http, baseUrl, key, baselineUsage, reportedMicros, lastPaidAt, lagMs, pollMs, signal, record, say }) {
  let firstDeltaMs = null;
  let matchedMs = null;
  let polls = 0;
  let deltaMicros = 0;
  const target = reportedMicros * MATCH_RATIO;
  const end = lastPaidAt + lagMs;
  for (;;) {
    const k = await readKey({ http, baseUrl, key });
    polls += 1;
    if (!k.ok && STOP_STATUS.has(k.httpStatus)) {
      record({ kind: 'lag', state: 'key_read_stopped', class: k.class, httpStatus: k.httpStatus, polls });
      return { firstDeltaMs, matchedMs, timedOut: false, polls, deltaMicros, stopped: k.class };
    }
    if (k.ok) {
      deltaMicros = Math.round((k.usage - baselineUsage) * 1e6);
      if (deltaMicros > 0 && firstDeltaMs === null) firstDeltaMs = Date.now() - lastPaidAt;
      if (reportedMicros > 0 && deltaMicros >= target) matchedMs = Date.now() - lastPaidAt;
    }
    if (matchedMs !== null || Date.now() >= end || signal?.aborted) break;
    await sleep(pollMs);
  }
  const lag = { firstDeltaMs, matchedMs, timedOut: matchedMs === null, polls, deltaMicros };
  record({ kind: 'lag', firstDeltaMs, matchedMs, timedOut: lag.timedOut, polls, keyDeltaUsd: round6(deltaMicros), reportedUsd: round6(reportedMicros) });
  say(matchedMs === null ? `Key spend did not reach the reported figure within the wait. First change at ${firstDeltaMs ?? 'none'} ms.` : `Key spend matched after ${Math.round(matchedMs / 1000)} s.`);
  return lag;
}

// --- suggestions ---

const maxOf = (values) => {
  const list = values.filter((v) => typeof v === 'number');
  return list.length ? Math.max(...list) : null;
};

export function suggestConfig({ plan, turns, lag, prices }) {
  const out = [];
  const add = (name, current, suggested, basis, observed = null) => out.push({ name, current, suggested, basis, observed });

  const primaryObserved = maxOf(turns.map((t) => t.outputTokens));
  const primaryCut = turns.some((t) => t.finishReason === 'length');
  // A cut at the probe's own lower max_tokens says nothing about the production one.
  const probeCut = plan.probeMaxTokens !== undefined && primaryCut;
  if (primaryObserved === null) add('claudeModel.maxTokens', plan.primaryMaxTokens, plan.primaryMaxTokens, 'no_data');
  else if (probeCut) add('claudeModel.maxTokens', plan.primaryMaxTokens, plan.primaryMaxTokens, 'probe_cap_not_production', primaryObserved);
  else if (primaryCut) add('claudeModel.maxTokens', plan.primaryMaxTokens, plan.primaryMaxTokens * 2, 'truncated_in_probe', primaryObserved);
  else if (primaryObserved * 2 > plan.primaryMaxTokens) add('claudeModel.maxTokens', plan.primaryMaxTokens, primaryObserved * 2, 'observed_above_half', primaryObserved);
  else add('claudeModel.maxTokens', plan.primaryMaxTokens, plan.primaryMaxTokens, 'keep_small_sample', primaryObserved);

  // No decision call is made, so these two have no data. The lines stay so the output says so.
  add('decisionModel.maxTokens', plan.decisionMaxTokens, plan.decisionMaxTokens, 'no_data');
  add('ledger.decisionHoldInputTokens', DECISION_INPUT_TOKENS, DECISION_INPUT_TOKENS, 'no_data');

  if (prices) {
    // One call, with the cacheable part at the cache-write rate, exactly as the ledger holds it.
    const hold = replyHoldMicros('reply_required', { price: prices, contextTokens: plan.contextTokens, maxTokens: plan.primaryMaxTokens });
    add('ledger.replyRequiredHoldUsd', null, round6(hold), 'catalog_price_times_cap', maxOf(turns.map((t) => t.actualUsd)));
  } else {
    add('ledger.replyRequiredHoldUsd', null, null, 'no_data');
  }

  const failures = turns.filter((t) => t.modelCallErrors > 0).length;
  add('budget.providerFailStreakPause', CURRENT_STREAK, CURRENT_STREAK, failures ? 'failures_seen_review_by_hand' : 'no_failure_seen', failures);

  if (!lag) add('ledger.UNSETTLED_CLEAR_MS', CURRENT_LAG_MS, CURRENT_LAG_MS, 'no_data');
  else if (lag.matchedMs !== null) add('ledger.UNSETTLED_CLEAR_MS', CURRENT_LAG_MS, Math.max(CURRENT_LAG_MS, lag.matchedMs * 2), lag.matchedMs * 2 > CURRENT_LAG_MS ? 'observed_lag_doubled' : 'keep', lag.matchedMs);
  else add('ledger.UNSETTLED_CLEAR_MS', CURRENT_LAG_MS, CURRENT_LAG_MS, 'lag_not_reached_rerun_longer', lag.firstDeltaMs);
  return out;
}

// --- the run ---

// The estimate covers input, output and cache only. A price that applies to every request or to reasoning breaks it,
// and so does a field nobody has read. Search, image and audio prices bill for things this tool never sends, and real
// catalog rows can carry them, so those are noted and not refused.
// Seen on the real catalog: input_cache_write_1h on both models, and on the decision model a pricing.overrides
// array holding higher prices from min_prompt_tokens up. Both are bounded by priceAboveCeiling, not waved through.
const PRICE_INPUT_FIELDS = ['prompt', 'input_cache_read', 'input_cache_write', 'input_cache_write_1h'];
const PRICE_IN_ESTIMATE = new Set([...PRICE_INPUT_FIELDS, 'completion']);
const PRICE_NOT_USED = new Set(['web_search', 'image', 'image_output', 'image_token', 'audio', 'audio_output', 'input_audio', 'input_audio_cache', 'video']);

function overridesReadable(overrides) {
  if (overrides === undefined) return true;
  if (!Array.isArray(overrides)) return false;
  return overrides.every((tier) => tier !== null && typeof tier === 'object' && !Array.isArray(tier) && Object.entries(tier).every(([k, v]) => (
    (k === 'min_prompt_tokens' || PRICE_IN_ESTIMATE.has(k) || PRICE_NOT_USED.has(k)) && Number.isFinite(Number(v)) && typeof v !== 'object'
  )));
}

export function extraPriceFields(row) {
  const { overrides, ...flat } = row?.pricing ?? {};
  const fields = Object.entries(flat).filter(([k, v]) => !PRICE_IN_ESTIMATE.has(k) && Number(v) !== 0).map(([k]) => k);
  const refused = fields.filter((k) => !PRICE_NOT_USED.has(k));
  if (!overridesReadable(overrides)) refused.push('overrides');
  return { refused, unused: fields.filter((k) => PRICE_NOT_USED.has(k)) };
}

// Every tier and every input-side rate has to fit the ceilings, or the printed worst case is not a worst case.
// Rounds to whole micro-dollars per million, because 0.000008 * 1e6 is not reliably 8 in floating point.
export function priceAboveCeiling(row, ceiling, inputFields = PRICE_INPUT_FIELDS) {
  const perM = (v) => Math.round(Number(v) * 1e12) / 1e6;
  const pricing = row?.pricing ?? {};
  const tiers = [pricing, ...(Array.isArray(pricing.overrides) ? pricing.overrides : [])];
  return tiers.some((tier) => inputFields.some((k) => tier[k] !== undefined && perM(tier[k]) > ceiling.inputPerM)
    || (tier.completion !== undefined && perM(tier.completion) > ceiling.outputPerM));
}

// The own plan's primary rates. The 1h cache write is left out only while the pre-send check refuses a ttl, since
// only a ttl incurs it; it then stays under the general primary ceiling.
const TTL_ONLY_FIELDS = new Set(['input_cache_write_1h']);

function primaryCeilingProblems(plan, row) {
  const fields = plan.refuseCacheTtl ? PRICE_INPUT_FIELDS.filter((k) => !TTL_ONLY_FIELDS.has(k)) : PRICE_INPUT_FIELDS;
  if (priceAboveCeiling(row, plan.priceCeiling, fields)) return ['primary_price_above_ceiling'];
  if (plan.refuseCacheTtl && priceAboveCeiling(row, PRICE_CEILING.primary, [...TTL_ONLY_FIELDS])) return ['primary_price_above_ceiling'];
  return [];
}

export function checkCatalog(plan, catalog, cfg) {
  const problems = [];
  const unused = new Set();
  let primary = null;
  try {
    primary = resolveSelector('opus-latest', catalog);
  } catch {
    problems.push('selector_refused');
  }
  if (primary !== null && primary !== plan.primaryId) problems.push('primary_id_differs');
  let prices = null;
  let decisionPrices = null;
  try {
    const p = priceFor(plan.primaryId, catalog);
    const d = priceFor(plan.decisionId, catalog);
    prices = p;
    decisionPrices = d;
    for (const [role, id] of [['primary', plan.primaryId], ['decision', plan.decisionId]]) {
      const row = catalog.find((m) => m.id === id);
      const extra = extraPriceFields(row);
      if (extra.refused.length) problems.push(`${role}_price_outside_estimate`);
      for (const k of extra.unused) unused.add(k);
      if (role === 'primary') problems.push(...primaryCeilingProblems(plan, row));
      else if (priceAboveCeiling(row, PRICE_CEILING[role])) problems.push(`${role}_price_above_ceiling`);
    }
  } catch {
    problems.push('price_missing');
  }
  if (!validateModels(cfg, catalog).ok) problems.push('models_invalid');
  return { problems, prices, decisionPrices, unusedPriceFields: [...unused] };
}

export async function runProbe({ plan, baseUrl, key, maxUsd, resultPath, say, fetchImpl = globalThis.fetch, ownStage = runOwnStage, testMode = false, repoRoot, lagMs = DEFAULT_LAG_MINUTES * 60000, pollMs = POLL_MS, signal }) {
  const capMicros = Math.floor(maxUsd * 1e6);
  if (plan.totalWorstMicros > capMicros) throw new Error(`refused: worst case ${usdUpText(plan.totalWorstMicros)} is above --max-usd`);
  const http = restrictedFetch(baseUrl, fetchImpl);
  const tracker = createSpendTracker(capMicros);
  const record = resultWriter(resultPath, [key]);
  const turns = [];
  const trackedRecord = (line) => {
    record(line);
    if (line.kind === 'own_turn') turns.push(line);
  };
  const stageName = 'own runner stage';
  record({ kind: 'run_start', runtime: 'own', planCalls: plan.calls.length, planTurns: plan.turns.length, maxModelCalls: plan.maxModelCalls, worstUsd: round6(plan.totalWorstMicros), maxUsd, primaryModel: plan.primaryId, decisionModel: plan.decisionId, testMode });

  let stopReason = null;
  let lag = null;
  let prices = null;
  let decisionPrices = null;
  const stopWith = (reason) => {
    stopReason = reason;
    record({ kind: 'stop', stopReason: reason });
  };

  const key0 = await readKey({ http, baseUrl, key });
  if (!key0.ok) {
    record({ kind: 'key_read', class: key0.class, httpStatus: key0.httpStatus, metadataKeys: key0.metadataKeys ?? [], metadataTypes: key0.metadataTypes ?? [], limitSource: key0.limitSource ?? null });
    stopWith(key0.class === 'region' || key0.class === 'region_suspected' ? key0.class : `key_read_${key0.class}`);
  } else {
    record({ kind: 'key_read', class: 'ok', keyLimitUsd: key0.limit, keyRemainingUsd: key0.remaining, keyLimitReset: oneOf(LIMIT_RESETS, key0.limitReset) });
    if (key0.limit === null || key0.limitReset !== 'daily') {
      stopWith('no_daily_limit');
      say('Refused: this key has no daily limit. Set one on OpenRouter (limit_reset daily) and run again. No paid call was made.');
    } else if (key0.limit * 1e6 > capMicros) {
      // Only this limit can refuse a request, so it has to be the ceiling the user agreed to.
      stopWith('key_limit_above_cap');
      say(`Refused: this key's daily limit $${key0.limit} is above --max-usd $${maxUsd}. Lower the limit on OpenRouter, or raise --max-usd to it. No paid call was made.`);
    } else if (key0.remaining !== null && key0.remaining * 1e6 < capMicros) {
      // The own plan's worst case is turn 1 alone, but the two turns together may spend up to the cap.
      say(`Note: the key has $${key0.remaining} left today, below --max-usd, which the two turns together may spend. If it runs out the provider refuses and the run stops.`);
    }
  }

  let catalog = null;
  let cfg = null;
  if (!stopReason) {
    try {
      catalog = await fetchCatalog({ fetch: http, baseUrl });
      cfg = probeConfig({ repoRoot, qqBase: 'http://127.0.0.1:9', port: 1, modelBase: testMode ? baseUrl : null });
      const checked = checkCatalog(plan, catalog, cfg);
      prices = checked.prices;
      decisionPrices = checked.decisionPrices;
      if (checked.problems.length) {
        record({ kind: 'catalog', class: 'refused', metadataKeys: checked.problems });
        stopWith(`catalog_${checked.problems[0]}`);
        say(`Refused before any paid call. Catalog problems: ${checked.problems.join(', ')}.`);
      } else {
        record({ kind: 'catalog', class: 'ok', catalogInputPerM: prices.inputPerM, catalogOutputPerM: prices.outputPerM, unusedPriceFields: checked.unusedPriceFields });
        if (checked.unusedPriceFields.length) say(`Note: the catalog also prices ${checked.unusedPriceFields.join(', ')}. This tool sends none of those, so they are not in the estimate.`);
      }
    } catch {
      record({ kind: 'catalog', class: 'read_failed' });
      stopWith('catalog_read_failed');
    }
  }

  let lastPaidAt = null;
  if (!stopReason && plan.turns.length && !tracker.canAfford(plan.turns[0].worstMicros)) {
    stopWith('cap');
    say(`Stopped before the ${stageName}: a turn could pass the cap.`);
  }

  if (!stopReason) {
    const staged = await ownStage({ plan, catalog, baseUrl, key, tracker, record: trackedRecord, say, testMode, repoRoot, signal, http, prices });
    lastPaidAt = Date.now();
    if (staged?.stop) {
      stopWith(staged.stop);
      say(`Stopped in the ${stageName}: ${staged.stop}.`);
      if (staged.stop === 'region') say('The provider reported a region error.');
      else if (staged.stop === 'region_suspected') say('A region word appeared in the provider error, so this may be a region error. It is not confirmed, and the text is not kept.');
    }
  }

  if (!stopReason && lagMs > 0) {
    say(`Reading the Key until it shows the spend, up to ${Math.round(lagMs / 60000)} minutes. These reads are not charged.`);
    lag = await measureLag({ http, baseUrl, key, baselineUsage: key0.usage, reportedMicros: tracker.totals().reportedMicros, lastPaidAt, lagMs, pollMs, signal, record, say });
    if (lag.stopped) stopWith(`lag_${lag.stopped}`);
  }

  let keyCheck = null;
  if (lastPaidAt !== null && key0.ok) {
    keyCheck = await closingKeyCheck({ http, baseUrl, key, baselineUsage: key0.usage, totals: tracker.totals(), record, say });
    // A stop already recorded says why the run ended. The flags stay in the results and the summary.
    if (!stopReason && keyCheck.flags.length) stopWith(keyCheck.flags[0]);
  }

  const totals = tracker.totals();
  const suggestions = suggestConfig({ plan, turns, lag, prices });
  for (const s of suggestions) record({ kind: 'suggestion', ...s });
  // A planned skip is not a failure, but what it left unmeasured has to be in the summary too.
  const skipped = turns.filter((t) => t.state === 'skipped_cap').map((t) => t.id);
  record({ kind: 'summary', completed: stopReason === null, stopReason, flags: keyCheck?.flags ?? [], reportedUsd: round6(totals.reportedMicros), countedAtWorstUsd: round6(totals.countedAtWorstMicros), missingCount: totals.missingCount, totalUsd: round6(totals.totalMicros), capUsd: round6(capMicros), skipped });

  say('');
  say(stopReason ? `Run stopped: ${stopReason}.` : 'Run finished.');
  if (skipped.length) say(`Not measured in this run: ${skipped.join(', ')} was skipped (skipped_cap), so the warm turn and its cache read did not happen.`);
  say(`Total reported spend: ${usdText(totals.reportedMicros)}.`);
  say(`Counted at worst case because usage was missing: ${usdText(totals.countedAtWorstMicros)} (${totals.missingCount} calls or turns). Running total ${usdText(totals.totalMicros)}, cap ${usdText(capMicros)}.`);
  say('Suggested values. These are suggestions only: nothing was changed, and config.json was not read or written.');
  for (const s of suggestions) say(`  SUGGESTION ${s.name}: current ${s.current ?? 'n/a'}, suggested ${s.suggested ?? 'n/a'} (${s.basis}${s.observed === null ? '' : `, observed ${s.observed}`}).`);
  say('Content-policy block, decision prompt and the decision hold: no data. This probe makes no direct or decision call, so these are not measured here.');
  record({ kind: 'measure', name: 'content_policy_block', tokens: null });
  record({ kind: 'measure', name: 'decision_prompt', tokens: null });
  return { stopReason, totals, suggestions, turns, lag, keyCheck };
}

// --- command line ---

const USAGE = `Usage: q5-probe [--approve --max-usd <dollars>] [--lag-minutes <1-30>]
Without --approve it prints the plan and exits. No request is made and .env is not read.
The turns run through the project's own turn runner, and the Key is CLO_TEST_API_KEY from .env, not the chat Key.
There is no --runtime option: the project's own runtime is the only one, so --runtime is an unknown argument.
用法同上；没有 --runtime 这个参数（只有项目自己的运行时），传了按未知参数拒绝，退出码 2。`;

export function parseCli(argv) {
  const out = { approve: false, maxUsd: null, lagMinutes: DEFAULT_LAG_MINUTES };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--approve') {
      out.approve = true;
    } else if (a === '--max-usd') {
      i += 1;
      if (!/^\d+(\.\d+)?$/.test(argv[i] ?? '') || Number(argv[i]) <= 0) return { error: '--max-usd needs a positive number of dollars.' };
      out.maxUsd = Number(argv[i]);
    } else if (a === '--lag-minutes') {
      i += 1;
      if (!/^\d+$/.test(argv[i] ?? '') || Number(argv[i]) < 1 || Number(argv[i]) > 30) return { error: '--lag-minutes must be a whole number from 1 to 30.' };
      out.lagMinutes = Number(argv[i]);
    } else {
      return { error: 'Unknown argument. This tool takes no free text.' };
    }
  }
  return out;
}

// In test mode the base must be a loopback mock. Outside it the address is fixed, and the override is refused.
export function resolveEndpoint(env) {
  const testMode = Boolean(env.CLO_TEST_ROOT);
  if (!testMode) {
    if (env.CLO_Q5_TEST_BASE) throw new Error('CLO_Q5_TEST_BASE is only allowed in test mode.');
    return { baseUrl: OPENROUTER_BASE_URL, testMode };
  }
  if (!env.CLO_Q5_TEST_BASE || !isLoopback(env.CLO_Q5_TEST_BASE)) throw new Error('Test mode needs a loopback CLO_Q5_TEST_BASE.');
  return { baseUrl: env.CLO_Q5_TEST_BASE, testMode };
}

// Ctrl-C, Ctrl-Break, a closed console (SIGHUP on Windows) and SIGTERM all end the same way.
export function watchStopSignals(ac) {
  const onStop = () => ac.abort();
  const names = ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'];
  for (const name of names) process.on(name, onStop);
  return () => {
    for (const name of names) process.off(name, onStop);
  };
}

export async function main(argv, { env = process.env, stdout = process.stdout, stderr = process.stderr, fetchImpl = globalThis.fetch } = {}) {
  let secrets = [];
  const clean = (text) => secrets.reduce((acc, s) => acc.split(s).join('[hidden]'), String(text));
  const say = (text = '') => stdout.write(`${clean(text)}\n`);
  const fail = (text) => stderr.write(`${clean(text)}\n`);
  const cli = parseCli(argv);
  if (cli.error) {
    fail(`${cli.error}\n${USAGE}`);
    return 2;
  }
  const paths = resolvePaths(env);
  const plan = buildPlan(paths.repoRoot);
  printPlan(plan, say);
  say('');
  if (!cli.approve) {
    say('Not approved, so no request was made and .env was not read. Run with --approve --max-usd <dollars> after the user has agreed to spend.');
    return 0;
  }
  if (cli.maxUsd === null) {
    fail('--approve needs an explicit --max-usd.');
    return 2;
  }
  if (plan.totalWorstMicros > Math.floor(cli.maxUsd * 1e6)) {
    fail(`Refused: the worst case ${usdUpText(plan.totalWorstMicros)} is above --max-usd $${cli.maxUsd}. Nothing was sent.`);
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
  // The one read of .env, and only this name comes back. The probe spends on a Key of its own.
  const key = parseEnvFile(paths.envFile, [PROBE_KEY_NAME])[PROBE_KEY_NAME];
  if (!key) {
    fail(`CLO_TEST_API_KEY is empty in .env. This probe does not use the chat Key. Create a separate OpenRouter Key for this probe, with a daily limit at or below --max-usd ($${cli.maxUsd}), and put it in .env as CLO_TEST_API_KEY.`);
    return 2;
  }
  secrets = [key];
  const ac = new AbortController();
  const stopWatching = watchStopSignals(ac);
  const pollMs = endpoint.testMode && env.CLO_Q5_TEST_POLL_MS ? Number(env.CLO_Q5_TEST_POLL_MS) : POLL_MS;
  // Off Windows: the captures folder is 0700, also when an earlier run or another tool left it 0755.
  if (!IS_WINDOWS) {
    mkdirPrivate(dirname(join(paths.root, 'captures', 'q5-results.jsonl')));
    narrowMode(dirname(join(paths.root, 'captures', 'q5-results.jsonl')));
  }
  try {
    const out = await runProbe({
      plan,
      baseUrl: endpoint.baseUrl,
      key,
      maxUsd: cli.maxUsd,
      resultPath: join(paths.root, 'captures', 'q5-results.jsonl'),
      say,
      fetchImpl,
      testMode: endpoint.testMode,
      repoRoot: paths.repoRoot,
      lagMs: cli.lagMinutes * 60000,
      pollMs,
      signal: ac.signal,
    });
    return out.stopReason ? 1 : 0;
  } catch (e) {
    fail(`Stopped: ${e.message}`);
    return 1;
  } finally {
    stopWatching();
  }
}

// Windows keeps its case-insensitive comparison; elsewhere both paths go through realpath, so a symlink still runs.
if (IS_WINDOWS ? resolve(process.argv[1] ?? '').toLowerCase() === SELF.toLowerCase() : isEntryPath(process.argv[1], import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
