// The inline search, anthropic-web-search, end to end on the own runtime (docs/search-contract.md, "Inline search"):
// the real bot process, mock QQ and the mock Anthropic API, which answers a turn that offers the web_search tool with
// scripted server-tool blocks, behind a net guard that lets the bot reach those mocks only.
// Mock data only: nothing here says how the real web search tool behaves; no paid probe has run.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fullAt, nextId } from '../fixtures/qq-events.mjs';
import { GROUP_A, GROUP_B, MEMBER, MEMBER2 } from '../harness/shared.mjs';
import { THINKING_MARKER, WEB_SEARCH_TOOL } from '../harness/mock-anthropic.mjs';
import { FAKE_ANTHROPIC_KEY, FAKE_QQ_SECRET, netAttempts, startOwnStack, until } from '../harness/own.mjs';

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

test('inline search as dynamic filtering returns it: no citations; a link to a returned site gives the source line, QQ gets the label and no address; without a link, no line', { timeout: 300000 }, async () => {
  const PAGE = 'https://news.example.com/wiki/F1_(2026)';
  const replies = [
    `冠军是某车手，据[某体育站](${PAGE})；[别处](https://elsewhere.net/a_(b)) 说法不同。`,
    '冠军是某车手。',
    // Addresses that are not all ASCII: an IDN host closed by a full-width bracket, a zero-width character in a host,
    // and a raw Chinese path on the returned site.
    '详见[新闻](https://www.例子.com/x）的报道，另见[快讯](https://www\u200b.evil.com/x)和[百科](https://news.example.com/wiki/东京)。',
  ];
  let n = 0;
  const s = await startOwnStack({
    label: 'inline-nested', provider: 'anthropic', search: IN,
    script: (rec) => {
      if (!rec.body.tools) return { text: '不查也能答。' };
      const text = replies[n];
      n += 1;
      // The first response's code run fails the way a Python script does, with the marker in its traceback.
      return { text, thinking: 'x', webSearch: { queries: [QUERY, `${QUERY} 积分`], cited: [PAGE], title: 'F1 赛果 - 某体育台', nested: true, returnCode: n === 1 ? 1 : 0, stderr: `Traceback (most recent call last):\n  ${THINKING_MARKER} ${PAGE}\nKeyError: '${THINKING_MARKER}'\n` } };
    },
  });
  stacks.push(s);
  const first = await ask(s, '可洛，今天 F1 比赛谁赢了？', { posts: 1 });
  assert.equal(first.row.state, 'completed');
  assert.equal(s.model.rejected().length, 0);
  const system = s.agentRequests()[0].body.system;
  assert.equal(system.length, 2, 'the cached prompt, then this turn\'s notes');
  assert.ok(system[1].text.includes('写成指向那个网页的 Markdown 链接'), 'the notes ask for the link');
  const post = s.postBodies().at(-1).content;
  // The label she wrote stays in her sentence; the line names the site as the search's own result does.
  assert.equal(post, '冠军是某车手，据某体育站；别处 说法不同。\n来源：某体育台');
  for (const never of ['http', '](', 'example', 'elsewhere', '链接已移除', THINKING_MARKER]) assert.equal(post.includes(never), false, never);
  for (const had of ['http', '](', 'example', 'elsewhere']) assert.equal(replies[0].includes(had), true, `control: the model's text had ${had}`);

  // The line the real process wrote, through the real log: every count is there, so no key was dropped.
  const [line] = s.event('search_inline');
  const { event: _e, pid: _p, t: _t, gen: _g, eventKey, ...counts } = line;
  assert.equal(typeof eventKey, 'string');
  assert.deepEqual(counts, {
    calls: 2, requests: 2, failed: 0, errors: 0, results: 2, count: 1, shape: 's:code_execution,sc:web_search,rc:web_search#1,sc:web_search,rc:web_search#1,r:code_execution/e=1,th,t',
    nested: 2, codeRuns: 1, codeFailed: 1, codeErr: 'KeyError', runs: '2', hosts: 1, replyBlocks: 1, cites: 0, citesOther: 0, links: 2, linksHit: 1,
  });
  // Her link named the source, not a citation of the API's.
  assert.deepEqual([s.event('turn_source').at(-1).state, s.event('turn_source').at(-1).reason], ['used', 'links']);
  const rows = s.reservations(first.id).filter((x) => x.provider === 'search');
  assert.deepEqual(rows.map((x) => x.status).sort(), ['released', 'released', 'released', 'settled', 'settled'], 'two used, three given back');

  // The same searches, a reply that links nothing: no source line (the rule is unchanged).
  const second = await ask(s, '可洛，再查一下 F1', { member: MEMBER2, posts: 2 });
  assert.equal(second.row.state, 'completed');
  assert.equal(s.postBodies().at(-1).content, '冠军是某车手。');
  const last = s.event('search_inline').at(-1);
  assert.deepEqual([last.results, last.count, last.cites, last.links, last.linksHit, last.codeFailed, last.codeErr, last.runs], [2, 0, 0, 0, 0, 0, null, '2']);
  assert.deepEqual([s.event('turn_source').at(-1).state, s.event('turn_source').at(-1).reason], ['not_used', 'none']);

  // Nothing of an address reaches QQ, whole or in part, and the exit has nothing to replace; the Chinese path is a
  // link to the returned site, so that site is named.
  const third = await ask(s, '可洛，F1 还有什么报道', { posts: 3 });
  assert.equal(third.row.state, 'completed');
  const odd = s.postBodies().at(-1).content;
  assert.equal(odd, '详见新闻的报道，另见快讯和百科。\n来源：某体育台');
  for (const never of ['http', '](', '例子', 'evil', '.com', '/x', 'example', 'wiki', '东京', '\u200b', '链接已移除']) assert.equal(odd.includes(never), false, never);
  for (const had of ['例子', 'evil', '.com', '/x', '东京', '\u200b']) assert.equal(replies[2].includes(had), true, `control: the model's text had ${had}`);
  const oddLine = s.event('search_inline').at(-1);
  assert.deepEqual([oddLine.links, oddLine.linksHit, oddLine.count], [1, 1, 1], 'the two broken links are no links');
  for (const never of [QUERY, 'example', 'elsewhere', '某体育站', '某体育台', '赛果', '例子', 'evil', '东京', 'Traceback', THINKING_MARKER]) assert.equal(JSON.stringify(s.events()).includes(never), false, `${never} is in no log line`);
  assert.equal(JSON.stringify(s.events()).includes('sc:web_search'), true, 'control: the same read finds what the lines do hold');
  assert.equal(s.control('search_paused'), null);
  assert.deepEqual(netAttempts(s), [], 'nothing tried to leave the allowlist');
});

test('inline search: a query that looks like a URL only alerts, one that holds a secret of this process pauses search after the fact; the next @ is answered without the tool', { timeout: 300000 }, async () => {
  let n = 0;
  // The secret is one only the bot process holds: main.mjs has to hand the gate its list. (Ids: unit/gate-search-inline.)
  const flagged = ['site https://x.example.com 资料', `${FAKE_QQ_SECRET} 是什么`];
  const s = await startOwnStack({
    label: 'inline-flag', provider: 'anthropic', search: IN,
    script: (rec) => {
      n += 1;
      if (!rec.body.tools) return { text: '不查也能答。' };
      return { text: '可洛的回复。', webSearch: { queries: [flagged[n - 1] ?? QUERY], cited: ['https://news.example.com/a'] } };
    },
  });
  stacks.push(s);
  const first = await ask(s, '可洛，查一下这个网站', { posts: 1 });
  assert.equal(first.row.state, 'completed', 'the reply itself still goes out: the check is after the fact');
  const alerts = () => s.alerts().filter((a) => a.kind === 'search_query_flagged').map((a) => JSON.parse(a.detail));
  await until(() => alerts().length === 1, 'the alert', 15000);
  assert.deepEqual(alerts(), [{ reason: 'url', state: 'noted' }]);
  assert.equal(s.control('search_paused'), null, 'a site\'s name ends nobody\'s search');
  const held = await ask(s, '可洛，这是什么', { posts: 2 });
  assert.equal(held.row.state, 'completed');
  await until(() => s.control('search_paused') === 'query_flagged', 'the pause', 15000);
  assert.equal(alerts().at(-1).state, 'paused');
  assert.ok(alerts().at(-1).reason.split(' ').includes('leak'));
  for (const never of ['x.example.com', FAKE_QQ_SECRET]) assert.equal(JSON.stringify(s.alerts()).includes(never), false, 'the alert names the reason, not the query');
  const second = await ask(s, '可洛，再查一下', { member: MEMBER2, posts: 3 });
  assert.equal(second.row.state, 'completed');
  assert.equal('tools' in s.agentRequests().at(-1).body, false, 'search is paused: no tool');
  assert.equal(s.postBodies().at(-1).content, '不查也能答。');
});
