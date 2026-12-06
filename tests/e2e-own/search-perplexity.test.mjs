// The second search provider, perplexity-search, end to end on the own runtime (docs/search-contract.md, "Second
// provider"): the real bot process, mock QQ, the mock chat provider and a mock of Perplexity's Search API, behind a net
// guard that lets the bot reach those mocks only.
// This build lets that provider search in live: its rules are recorded since 2026-12-05 (the user's decision). So clo
// start's own entry, on a live effective file with the cap declared and bound, sends the exact body on the wire, hands
// the material to the turn, adds the source line through the exit and settles at the price. The search_rules refusal
// stays for a provider whose rules are not recorded: a test-only entry (tests/fixtures/bot-entry-search-rules.mjs,
// through CLO_TEST_BOT_ENTRY, honoured in test mode only) runs the same bot with the record injected as false, and a
// whole process then shows the refusal: the mock gets no request at all, the @ is still answered, the pause is
// recorded. A Sonar stack is a further control.
// Mock data only: nothing here says how the real Search API behaves.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { after, test } from 'node:test';
import { fullAt, nextId } from '../fixtures/qq-events.mjs';
import { GROUP_A, MEMBER, MEMBER2 } from '../harness/gateway.mjs';
import { decisionText } from '../harness/mock-openrouter.mjs';
import { result } from '../harness/mock-perplexity.mjs';
import { FAKE_ANTHROPIC_KEY, FAKE_MODEL_KEY, FAKE_PERPLEXITY_KEY, FAKE_SEARCH_KEY, netAttempts, startOwnStack } from '../harness/own.mjs';

const PX = 'perplexity-search';
const CAP_PAUSE = `search_cap_paused:${PX}`;
const QUERY = 'F1 比赛 结果';
const RULES_ENTRY = fileURLToPath(new URL('../fixtures/bot-entry-search-rules.mjs', import.meta.url));
const SNIPPET = 'mock 页面摘录：示例事实。';

const stacks = [];
after(async () => {
  for (const s of stacks) {
    await s.stop().catch(() => {});
    s.cleanup();
  }
});

// A decision that always wants a search: if the gate asked, it would be told to search.
const wantsSearch = (rec) => {
  const schema = rec.body?.response_format?.json_schema?.schema ?? rec.body?.output_config?.format?.schema;
  if (!schema?.properties?.search_query_1) return { text: decisionText({ action: 'reply' }) };
  return { text: decisionText({ action: 'reply', needSearch: true, queries: [QUERY] }) };
};

async function stackOf(label, opts = {}) {
  const s = await startOwnStack({ label, groups: { [GROUP_A]: {} }, decision: wantsSearch, script: () => ({ text: '可洛的回复。' }), ...opts });
  stacks.push(s);
  return s;
}

async function ask(s, text, { member = MEMBER, posts } = {}) {
  const id = nextId();
  s.send(fullAt(text, { id, member }));
  const row = await s.waitRow(id);
  if (posts) await s.waitPosts(posts);
  return { id, row };
}

const userTextOf = (rec) => {
  const m = rec.body?.messages?.find((x) => x.role === 'user');
  if (typeof m?.content === 'string') return m.content;
  return Array.isArray(m?.content) ? m.content.map((b) => b.text ?? '').join('') : '';
};

test('live on perplexity-search with the rules injected as not recorded (test entry): the bot holds only that Key, sends the mock nothing, answers the @ and records the pause; Sonar searches (control)', { timeout: 300000 }, async () => {
  const s = await stackOf('pplx-live', { search: PX, entry: RULES_ENTRY });
  assert.equal(s.search.kind, 'perplexity', 'a mock of the Search API answers search');
  assert.equal(s.eff.mode, 'live');
  assert.deepEqual([s.eff.search.provider, s.eff.search.model, s.eff.search.baseUrl], [PX, null, s.search.base]);
  assert.deepEqual(s.eff.search.price, { requestUsd: 0.005 });
  assert.equal(s.eff.search.hardCap.kind, 'prepaid_balance');
  assert.equal(s.eff.budget.searchKeyDailyLimitUsd, undefined, 'no Key limit on this provider');
  // The hand-off: the Perplexity Key under the one child name, with its provider beside it, and no other search Key.
  assert.equal(s.env.CLO_SEARCH_KEY, FAKE_PERPLEXITY_KEY);
  assert.equal(s.env.CLO_SEARCH_KEY_PROVIDER, PX);
  assert.equal(Object.values(s.env).includes(FAKE_SEARCH_KEY), false, 'the OpenRouter search Key is not handed over');
  for (const k of ['CLO_SEARCH_PERPLEXITY_API_KEY', 'CLO_SEARCH_API_KEY', 'CLO_TEST_PERPLEXITY_API_KEY', 'PERPLEXITY_API_KEY']) assert.equal(k in s.env, false, k);

  const first = await ask(s, '可洛，今天 F1 比赛谁赢了？', { posts: 1 });
  assert.equal(first.row.state, 'completed', 'the @ is answered');
  const turns = s.agentRequests();
  assert.equal(turns.length, 1, 'control: the @ reached the chat model');
  assert.equal(turns[0].headers.authorization, `Bearer ${FAKE_MODEL_KEY}`);
  assert.equal(userTextOf(turns[0]).includes('"search"'), false, 'no search material, and no claim of one, reaches the model');
  assert.equal(s.postBodies().at(-1).content, '可洛的回复。', 'no source line');
  // The declaration is bound to the Key held, so what refuses is the rules: recorded as that provider's cap pause.
  assert.equal(s.control(CAP_PAUSE), 'search_rules');
  assert.equal(s.control('search_paused'), null, 'not a search_paused reason');
  assert.equal(s.control('paid_paused'), null, 'and never a paid pause: chat goes on');
  assert.equal(s.alerts().some((a) => a.kind === 'search_paused'), true, 'the owner is told');
  assert.equal(s.allReservations().filter((r) => r.provider === 'search').length, 0, 'nothing was held or counted for a search');
  // A second @ from someone else: still answered, still nothing sent.
  const second = await ask(s, '可洛，再查一下', { member: MEMBER2, posts: 2 });
  assert.equal(second.row.state, 'completed');
  assert.equal(s.search.requests.length, 0, 'the Search API mock got no request');
  assert.deepEqual(s.search.violations, [], 'and nothing else either: no Key read, no model list');
  assert.equal(s.model.searchRequests().length, 0, 'nor was a search sent to the chat provider instead');
  assert.equal(s.logs().includes(FAKE_PERPLEXITY_KEY), false, 'the Key is in no log');
  assert.deepEqual(netAttempts(s), [], 'nothing tried to leave the allowlist');

  // Positive control: a Sonar stack with the same decision and the same question does search.
  const c = await stackOf('pplx-sonar-control', { search: true });
  c.search.setKey({ limit: 0.5, limit_remaining: 0.5, usage_daily: 0 }, FAKE_SEARCH_KEY);
  c.search.setSearch(() => ({ text: 'mock 检索结果：示例事实。', searchResults: [{ title: 'Mock News', url: 'https://news.example.com/a' }] }));
  assert.equal(c.env.CLO_SEARCH_KEY, FAKE_SEARCH_KEY);
  assert.equal(c.env.CLO_SEARCH_KEY_PROVIDER, 'openrouter-sonar');
  assert.equal(Object.values(c.env).includes(FAKE_PERPLEXITY_KEY), false);
  const ok = await ask(c, '可洛，今天 F1 比赛谁赢了？', { posts: 1 });
  assert.equal(ok.row.state, 'completed');
  const searches = c.search.searchRequests();
  assert.equal(searches.length, 1, 'the same question searches on Sonar');
  assert.equal(searches[0].headers.authorization, `Bearer ${FAKE_SEARCH_KEY}`);
  assert.equal(c.postBodies().at(-1).content, '可洛的回复。\n来源：example');
  assert.equal(userTextOf(c.agentRequests().at(-1)).includes('"search"'), true, 'positive control: material is visible to this check when a search ran');
});

test('live on perplexity-search on clo start\'s own entry (rules recorded since 2026-12-05): the real bot sends one exact POST /search, hands the excerpts to the turn, adds the source line and settles at the price', { timeout: 300000 }, async () => {
  // The model says it used the material: it ends the reply with the marker (user's decision 2026-12-03).
  const s = await stackOf('pplx-send', { search: PX, script: () => ({ text: '可洛的回复。\n[[CLO_SRC]]' }) });
  assert.equal(s.eff.mode, 'live');
  // The common real shape (probe, 2026-12-03, one sample): no publication date, a last-updated date.
  s.search.setScript(() => ({ results: [result({ title: 'Mock 标题', url: 'https://www.mocknews.com/a', snippet: SNIPPET, date: undefined, last_updated: '2026-12-01' })] }));
  const r = await ask(s, '可洛，今天 F1 比赛谁赢了？', { posts: 1 });
  assert.equal(r.row.state, 'completed');
  const reqs = s.search.searchRequests();
  assert.equal(reqs.length, 1, 'the Search API mock got the one request');
  assert.equal(reqs[0].raw, JSON.stringify({ query: QUERY, max_results: 5 }), 'the body on the wire, byte for byte');
  assert.equal(reqs[0].headers.authorization, `Bearer ${FAKE_PERPLEXITY_KEY}`);
  assert.deepEqual(s.search.rejected(), []);
  assert.deepEqual(s.search.violations, [], 'no Key read, no other route');
  assert.equal(s.model.searchRequests().length, 0, 'nothing went to the chat provider as a search');
  const text = userTextOf(s.agentRequests().at(-1));
  assert.equal(text.includes('"search"'), true, 'the material reaches the turn');
  assert.equal(text.includes(SNIPPET), true);
  assert.equal(text.includes('Mock 标题（更新 2026-12-01）'), true, 'the update date, labelled as one');
  assert.equal(text.includes('https://'), false, 'no URL in the turn');
  assert.equal(s.postBodies().at(-1).content, '可洛的回复。\n来源：mocknews', 'the source line through the exit, a name only');
  const turnBody = JSON.stringify(s.agentRequests().at(-1).body);
  assert.equal(turnBody.includes('[[CLO_SRC]]'), true, 'the turn was told about the marker');
  const rows = s.allReservations().filter((x) => x.provider === 'search');
  assert.deepEqual(rows.map((x) => [x.status, x.held_micros, x.actual_micros, x.source, x.model]), [['settled', 5000, 5000, 'computed', 'perplexity-search-api']]);
  assert.equal(s.control(CAP_PAUSE), null, 'no cap pause: the declaration is bound and the rules are recorded');
  assert.equal(s.control('search_paused'), null);
  assert.equal(s.logs().includes(FAKE_PERPLEXITY_KEY), false);
  assert.deepEqual(netAttempts(s), []);
});

test('chat on Anthropic with perplexity-search: the bot holds the Anthropic Key and the Perplexity Key only; it searches on its own entry, and refuses the same with the rules injected as not recorded', { timeout: 300000 }, async () => {
  const s = await stackOf('pplx-anthropic', { provider: 'anthropic', search: PX });
  s.search.setScript(() => ({ results: [result({ title: 'Mock 标题', url: 'https://www.mocknews.com/a', snippet: SNIPPET })] }));
  assert.equal(s.env.CLO_PROVIDER_API_KEY, FAKE_ANTHROPIC_KEY);
  assert.equal(s.env.CLO_SEARCH_KEY, FAKE_PERPLEXITY_KEY);
  assert.equal(s.env.CLO_SEARCH_KEY_PROVIDER, PX);
  assert.equal('OPENROUTER_API_KEY' in s.env, false, 'no OpenRouter chat Key');
  for (const v of [FAKE_SEARCH_KEY, FAKE_MODEL_KEY]) assert.equal(Object.values(s.env).includes(v), false, 'no OpenRouter Key of any kind');
  const a = await ask(s, '可洛，今天 F1 比赛谁赢了？', { posts: 1 });
  assert.equal(a.row.state, 'completed', 'the @ is answered over Anthropic');
  const chat = s.agentRequests();
  assert.equal(chat.length, 1);
  assert.equal(chat[0].headers['x-api-key'], FAKE_ANTHROPIC_KEY);
  const reqs = s.search.searchRequests();
  assert.equal(reqs.length, 1, 'the search went to the Search API mock');
  assert.equal(reqs[0].headers.authorization, `Bearer ${FAKE_PERPLEXITY_KEY}`);
  assert.equal(reqs[0].raw, JSON.stringify({ query: QUERY, max_results: 5 }));
  assert.equal(userTextOf(chat[0]).includes(SNIPPET), true, 'the material reached the Anthropic turn');
  assert.equal(s.control(CAP_PAUSE), null);
  assert.deepEqual(s.search.violations, []);
  assert.equal(s.control('paid_paused'), null);
  assert.deepEqual(netAttempts(s), []);

  // The same stack shape on the test entry, rules injected as not recorded: nothing sent, the @ still answered.
  const n = await stackOf('pplx-anthropic-unrecorded', { provider: 'anthropic', search: PX, entry: RULES_ENTRY });
  const b = await ask(n, '可洛，今天 F1 比赛谁赢了？', { posts: 1 });
  assert.equal(b.row.state, 'completed');
  assert.equal(userTextOf(n.agentRequests()[0]).includes('"search"'), false);
  assert.equal(n.control(CAP_PAUSE), 'search_rules');
  assert.equal(n.search.requests.length, 0);
  assert.deepEqual(n.search.violations, []);
  assert.equal(n.control('paid_paused'), null);
  assert.deepEqual(netAttempts(n), []);
});

test('a Key that is not the attested one, or no declaration at all: no search, the @ is answered, the cap pause says search_hard_cap', { timeout: 300000 }, async () => {
  // The declaration is bound to another Key than the one the bot holds.
  const other = await stackOf('pplx-other-key', { search: PX, searchCapKey: `${FAKE_PERPLEXITY_KEY}-OTHER` });
  const a = await ask(other, '可洛，今天 F1 比赛谁赢了？', { posts: 1 });
  assert.equal(a.row.state, 'completed', 'a changed Key means no search, never no answer');
  assert.equal(other.control(CAP_PAUSE), 'search_hard_cap');
  assert.equal(other.search.requests.length, 0);
  assert.deepEqual(other.search.violations, []);
  assert.equal(other.agentRequests().length, 1, 'control: the chat model was asked');
  assert.equal(other.control('paid_paused'), null);

  // No declaration in config.json, and nothing bound.
  const none = await stackOf('pplx-no-ack', { search: PX, searchCapAck: null, searchCapKey: null });
  assert.equal(none.eff.search.hardCap, null);
  const b = await ask(none, '可洛，今天 F1 比赛谁赢了？', { posts: 1 });
  assert.equal(b.row.state, 'completed');
  assert.equal(none.control(CAP_PAUSE), 'search_hard_cap');
  assert.equal(none.search.requests.length, 0);
  assert.deepEqual(none.search.violations, []);
  assert.equal(none.allReservations().filter((r) => r.provider === 'search').length, 0);
  assert.deepEqual(netAttempts(none), []);
});

test('the source marker in a real process (clo start\'s own entry): marked -> the line, never the marker; unmarked -> no line; a failed search with the marker -> stripped, no line; Sonar unchanged', { timeout: 300000 }, async () => {
  let reply = '';
  const s = await stackOf('pplx-marker', { search: PX, script: () => ({ text: reply }) });
  s.search.setScript(() => ({ results: [result({ title: 'Mock 标题', url: 'https://www.mocknews.com/a', snippet: SNIPPET })] }));
  const noMarkerIn = () => s.postBodies().every((b) => !/CLO_SRC/iu.test(JSON.stringify(b)));

  reply = '查到了，示例事实。\n  [[CLO_SRC]]  \n';
  await ask(s, '可洛，今天 F1 比赛谁赢了？', { posts: 1 });
  assert.equal(s.postBodies().at(-1).content, '查到了，示例事实。\n来源：mocknews', 'marked: the source line, the marker gone');
  assert.equal(JSON.stringify(s.agentRequests().at(-1).body).includes('[[CLO_SRC]]'), true, 'the ok turn carried the note');

  reply = '这次没查到相关的。';
  await ask(s, '可洛，再查一下 F1', { member: MEMBER2, posts: 2 });
  assert.equal(s.postBodies().at(-1).content, '这次没查到相关的。', 'no marker: no source line though the search had results');
  assert.equal(s.search.searchRequests().length, 2, 'control: the second @ did search');

  // A failed search: the model wrongly writes the marker anyway, and mid-text too.
  s.search.setScript(() => ({ error500: true }));
  reply = '联网[[CLO_SRC]]失败了。\n[[CLO_SRC]]';
  await ask(s, '可洛，F1 最新消息？', { posts: 3 });
  assert.equal(s.postBodies().at(-1).content, '联网失败了。', 'stripped everywhere, no source line');
  assert.equal(s.search.searchRequests().length, 3, 'control: the third @ searched and failed');
  assert.equal(JSON.stringify(s.agentRequests().at(-1).body).includes('[[CLO_SRC]]'), false, 'a failed search gets no marker note');

  assert.equal(noMarkerIn(), true, 'the marker reached the QQ mock in no post');
  const evlog = JSON.stringify(s.events());
  for (const text of [s.logs(), evlog]) {
    assert.equal(/CLO_SRC/iu.test(text), false, 'nor any log');
    assert.equal(text.includes('查到了'), false, 'the log keeps no reply text');
  }
  const marks = s.events().filter((e) => e.event === 'turn_source').map((e) => [e.state, e.reason]);
  assert.deepEqual(marks, [['used', 'marker'], ['not_used', 'no_marker'], ['not_used', 'marker']], 'only whether the line went on, and whether the marker was there');
  assert.deepEqual(netAttempts(s), []);

  // Sonar control: no marker, and its source line goes on as before; a stray marker is stripped.
  const c = await stackOf('pplx-marker-sonar', { search: true, script: () => ({ text: reply }) });
  c.search.setKey({ limit: 0.5, limit_remaining: 0.5, usage_daily: 0 }, FAKE_SEARCH_KEY);
  c.search.setSearch(() => ({ text: 'mock 检索结果：示例事实。', searchResults: [{ title: 'Mock News', url: 'https://news.example.com/a' }] }));
  reply = '可洛的回复。';
  await ask(c, '可洛，今天 F1 比赛谁赢了？', { posts: 1 });
  assert.equal(c.postBodies().at(-1).content, '可洛的回复。\n来源：example', 'Sonar: the line with no marker');
  assert.equal(JSON.stringify(c.agentRequests().at(-1).body).includes('CLO_SRC'), false, 'Sonar is never told');
  reply = '可洛的回复。\n[[CLO_SRC]]';
  await ask(c, '可洛，再查一下 F1', { member: MEMBER2, posts: 2 });
  assert.equal(c.postBodies().at(-1).content, '可洛的回复。\n来源：example', 'a stray marker: stripped, one line as before');
  assert.equal(c.postBodies().every((b) => !/CLO_SRC/iu.test(JSON.stringify(b))), true);
});
