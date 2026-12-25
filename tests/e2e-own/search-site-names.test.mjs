// A search answer that names a site by its address, end to end on the provider CLO_TEST_PROVIDER names. On Anthropic,
// where the reply comes with the search's own results (anthropic-web-search), a returned site's address becomes its name
// before the exit, which then has nothing to remove ("按 [链接已移除] 上午10点发布的预报", the owner, 2026-12-25). On OpenRouter
// the search is Sonar and the reply carries no results, so the exit removes the address as it always did.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fullAt, nextId } from '../fixtures/qq-events.mjs';
import { decisionText } from '../harness/mock-openrouter.mjs';
import { FAKE_SEARCH_KEY, GROUP_A, netAttempts, PROVIDER, startOwnStack } from '../harness/own.mjs';

const PAGE = 'https://www.weather.com.cn/weather1d/101010100.shtml';
const QUERY = '北京 天气 预报';
const INLINE = PROVIDER === 'anthropic';
// [what she writes, what QQ gets from an inline search, what QQ gets without one, the page's title when not the usual]
const CASES = [
  [`按 [weather.com.cn](${PAGE}) 上午10点发布的预报，明天多云。`, '按 中国天气网 上午10点发布的预报，明天多云。\n来源：中国天气网', '按 [链接已移除] [链接已移除] 上午10点发布的预报，明天多云。\n来源：中国天气网'],
  [`按 [中国天气网](${PAGE}) 上午10点发布的预报，www.weather.com.cn 说多云。`, '按 中国天气网 上午10点发布的预报，中国天气网 说多云。\n来源：中国天气网', '按 中国天气网 [链接已移除] 上午10点发布的预报，[链接已移除] 说多云。\n来源：中国天气网'],
  // A site no result came from stays for the exit in both.
  ['按 elsewhere.net 的预报，明天多云。', '按 [链接已移除] 的预报，明天多云。', '按 [链接已移除] 的预报，明天多云。\n来源：中国天气网'],
  // A title whose site part hits a local rule: the name stays out, and the answer goes out all the same.
  ['按 weather.com.cn 的预报，明天多云。', '按 [链接已移除] 的预报，明天多云。', '按 [链接已移除] 的预报，明天多云。\n来源：中国天气网', '北京天气 - 色情网站分享'],
];
let s;
after(async () => {
  await s?.stop();
  s?.cleanup();
});

test('a site she names by its address: in words where the reply came with the search\'s results, removed by the exit where it did not', { timeout: 300000 }, async () => {
  let n = 0;
  const title = '北京天气预报 - 中国天气网';
  s = await startOwnStack({
    label: `site-names-${PROVIDER}`, provider: PROVIDER, search: INLINE ? 'anthropic-web-search' : true, groups: { [GROUP_A]: {} },
    decision: () => ({ text: decisionText({ action: 'reply', needSearch: true, queries: [QUERY] }) }),
    script: () => {
      const [text, , , pageTitle = title] = CASES[n];
      n += 1;
      return INLINE ? { text, webSearch: { queries: [QUERY], cited: [PAGE], title: pageTitle, nested: true, returnCode: 0, stderr: '' } } : { text };
    },
  });
  if (!INLINE) {
    s.search.setKey({ limit: 0.5, limit_remaining: 0.5, usage_daily: 0 }, FAKE_SEARCH_KEY);
    s.search.setSearch(() => ({ text: '多云。', searchResults: [{ title, url: PAGE }] }));
  }
  for (const [i, [, inline, other]] of CASES.entries()) {
    const id = nextId();
    s.send(fullAt('明天北京天气怎么样', { id }));
    const row = await s.waitRow(id);
    assert.equal(`${row.state}:${row.reason}`, 'completed:sent');
    await s.waitPosts(i + 1);
    assert.equal(s.postBodies().at(-1).content, INLINE ? inline : other);
  }
  if (INLINE) assert.deepEqual(s.event('turn_source').map((e) => [e.state, e.count]), [['used', 1], ['used', 1], ['not_used', undefined], ['not_used', undefined]]);
  for (const never of ['weather', '天气网', 'elsewhere', QUERY]) assert.equal(JSON.stringify(s.events()).includes(never), false, `${never} is in no log line`);
  assert.equal(JSON.stringify(s.events()).includes('turn_usage'), true, 'positive control');
  assert.deepEqual(netAttempts(s), []);
});
