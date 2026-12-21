// The inline search, anthropic-web-search, end to end on the own runtime (docs/search-contract.md, "Inline search"):
// the real bot process, mock QQ and the mock Anthropic API, which answers a turn that offers the web_search tool with
// scripted server-tool blocks, behind a net guard that lets the bot reach those mocks only.
// Mock data only: nothing here says how the real web search tool behaves; no paid probe has run.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fullAt, nextId } from '../fixtures/qq-events.mjs';
import { GROUP_A, GROUP_B, MEMBER, MEMBER2 } from '../harness/shared.mjs';
import { THINKING_MARKER, WEB_SEARCH_TOOL } from '../harness/mock-anthropic.mjs';
import { FAKE_ANTHROPIC_KEY, netAttempts, startOwnStack } from '../harness/own.mjs';

const IN = 'anthropic-web-search';
const QUERY = 'F1 比赛 结果';
const stacks = [];
after(async () => {
  for (const s of stacks) {
    await s.stop().catch(() => {});
    s.cleanup();
  }
});

async function ask(s, text, { member = MEMBER, posts, group = GROUP_A } = {}) {
  const id = nextId();
  s.send(fullAt(text, { id, member, group }));
  const row = await s.waitRow(id);
  if (posts) await s.waitPosts(posts);
  return { id, row };
}

test('inline search in live: the @ turn offers the tool, the reply names the cited site, the used search settles and the spare claim goes back; no search Key, no decision bought', { timeout: 300000 }, async () => {
  const s = await startOwnStack({
    label: 'inline-send', provider: 'anthropic', search: IN, groups: { [GROUP_A]: {}, [GROUP_B]: { search: false } },
    script: (rec) => (rec.body.tools ? { text: '可洛的回复。', webSearch: { queries: [QUERY], cited: ['https://news.example.com/a'] } } : { text: '不查也能答。' }),
  });
  stacks.push(s);
  assert.equal(s.eff.mode, 'live');
  assert.deepEqual([s.eff.search.provider, s.eff.search.model, s.eff.search.perAnswer, s.eff.search.perDay], [IN, null, 5, 20], 'the example writes no perAnswer, so this provider\'s 5 applies');
  assert.equal(s.eff.search.baseUrl, s.eff.apiProvider.baseUrl, 'the chat provider\'s own base');
  assert.equal(s.env.CLO_SEARCH_KEY, undefined, 'no search Key is handed over');
  assert.equal(s.env.CLO_PROVIDER_API_KEY, FAKE_ANTHROPIC_KEY);

  const r = await ask(s, '可洛，今天 F1 比赛谁赢了？', { posts: 1 });
  assert.equal(r.row.state, 'completed');
  const turns = s.agentRequests();
  assert.equal(turns.length, 1);
  assert.deepEqual(turns[0].body.tools, [{ type: WEB_SEARCH_TOOL, name: 'web_search', max_uses: 5 }]);
  assert.equal(s.model.decisionRequests().length, 0, 'no search decision is bought: the model decides');
  assert.equal(s.model.rejected().length, 0);
  const post = s.postBodies().at(-1).content;
  assert.equal(post, '可洛的回复。\n来源：example');
  assert.equal(post.includes(THINKING_MARKER), false, 'no result title or cited text reaches QQ');
  const rows = s.reservations(r.id).filter((x) => x.provider === 'search');
  assert.equal(rows.length, 5, 'five claims for one answer');
  assert.deepEqual(rows.map((x) => x.status).sort(), ['released', 'released', 'released', 'released', 'settled'], 'one used, four given back');
  assert.equal(s.control('search_paused'), null);
  assert.equal(s.logs().includes(QUERY), false, 'the query is in no log');
  assert.equal(s.logs().includes(FAKE_ANTHROPIC_KEY), false);

  // A group with its switch off: no tool offered, no claim.
  const off = await ask(s, '可洛，再查一下', { group: GROUP_B, posts: 2 });
  assert.equal(off.row.state, 'completed');
  assert.equal('tools' in s.agentRequests().at(-1).body, false);
  assert.equal(s.reservations(off.id).filter((x) => x.provider === 'search').length, 0);
  assert.equal(s.postBodies().at(-1).content, '不查也能答。', 'control: no line without a search');
  assert.deepEqual(netAttempts(s), [], 'nothing tried to leave the allowlist');
});

test('inline search: a query shaped like a URL pauses search after the fact and alerts; the next @ is answered without the tool', { timeout: 300000 }, async () => {
  let n = 0;
  const s = await startOwnStack({
    label: 'inline-flag', provider: 'anthropic', search: IN,
    script: (rec) => {
      n += 1;
      if (!rec.body.tools) return { text: '不查也能答。' };
      return { text: '可洛的回复。', webSearch: { queries: [n === 1 ? 'site https://x.example.com 资料' : QUERY], cited: ['https://news.example.com/a'] } };
    },
  });
  stacks.push(s);
  const first = await ask(s, '可洛，查一下这个网站', { posts: 1 });
  assert.equal(first.row.state, 'completed', 'the reply itself still goes out: the check is after the fact');
  assert.equal(s.control('search_paused'), 'query_flagged');
  assert.ok(s.alerts().some((a) => a.kind === 'search_query_flagged'));
  assert.equal(JSON.stringify(s.alerts()).includes('x.example.com'), false, 'the alert names the reason, not the query');
  const second = await ask(s, '可洛，再查一下', { member: MEMBER2, posts: 2 });
  assert.equal(second.row.state, 'completed');
  assert.equal('tools' in s.agentRequests().at(-1).body, false, 'search is paused: no tool');
  assert.equal(s.postBodies().at(-1).content, '不查也能答。');
});
