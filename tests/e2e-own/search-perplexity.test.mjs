// The second search provider, perplexity-search, end to end on the own runtime (docs/search-contract.md, "Second
// provider"): the real bot process, mock QQ, the mock chat provider and a mock of Perplexity's Search API, behind a net
// guard that lets the bot reach those mocks only.
// This build does not let that provider search in live: its rules are not recorded (no paid probe has run, the user has
// not decided), and nothing in a real process can say otherwise. So what a whole process can show is the refusal: on a
// live effective file the mock gets no request at all, the @ is still answered, and the pause is recorded. The send
// path itself is tested in-process with an injected record (tests/unit/gate-search-perplexity.test.mjs). A Sonar stack
// in the same file is the positive control: the same question does search there.
// Mock data only: nothing here says how the real Search API behaves.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fullAt, nextId } from '../fixtures/qq-events.mjs';
import { GROUP_A, MEMBER, MEMBER2 } from '../harness/gateway.mjs';
import { decisionText } from '../harness/mock-openrouter.mjs';
import { FAKE_MODEL_KEY, FAKE_PERPLEXITY_KEY, FAKE_SEARCH_KEY, netAttempts, startOwnStack } from '../harness/own.mjs';

const PX = 'perplexity-search';
const CAP_PAUSE = `search_cap_paused:${PX}`;
const QUERY = 'F1 比赛 结果';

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

test('live on perplexity-search: the bot holds only that Key, sends the mock nothing, answers the @ and records the pause; Sonar searches (control)', { timeout: 300000 }, async () => {
  const s = await stackOf('pplx-live', { search: PX });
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
