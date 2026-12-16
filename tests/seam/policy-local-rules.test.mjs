// The owner's own rules (rules.local.json, the owner's decision of 2026-12-16) take part in the same checks as the
// shipped rules: an added term stops the bot's reply at the exit and an ordinary message on the interject path before
// any model; a shipped rule the owner switched off no longer stops either. Each case has its control in the same file.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import '../harness/net-guard.mjs';
import { assertEveryPostLegal, loadRealPolicy, ROOT, seamStack } from '../fixtures/inbound.mjs';

const dir = mkdtempSync(join(tmpdir(), 'clo-local-rules-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const LINES = JSON.parse(readFileSync(join(ROOT, 'persona', 'policy-lines.zh.json'), 'utf8'));
const TERM = '星辰拍卖会';
const SHIPPED_HIT = '加我 约炮';

function rulesFile(name, body) {
  const file = join(dir, `${name}.json`);
  writeFileSync(file, JSON.stringify({ version: 1, ...body }));
  return file;
}
const added = rulesFile('added', { added: [{ id: 'local.auction', terms: [TERM], reason: '自己定的', addedAt: '2026-12-16T00:00:00Z', addedBy: 'cli' }] });

test('an added term: the reply that carries it is not sent (the fixed line instead); the same reply without it is', async () => {
  const h = await seamStack({ localRulesFile: added });
  assert.deepEqual(h.policy.check(`去 星 辰 拍 卖 会 吧`), { hit: true, ruleId: 'local.auction', category: 'local' });
  h.replyText = '可以去星辰拍卖会看看。';
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.posts().length, 1);
  assert.equal(h.posts()[0].body.content, LINES.policyDropped, 'the fixed line, never the text');
  assert.ok(!JSON.stringify(h.allEvents()).includes(TERM), 'the term is not written anywhere');
  assert.equal(h.state(e), 'policy_dropped:local.auction', 'recorded by rule id, like a shipped hit');
  // Control, same stack: a reply without the term goes out as written.
  h.nextTurn();
  h.replyText = '可以去集市看看。';
  await h.sendAndFlush(h.at({ text: '再问一次' }));
  assert.equal(h.posts().at(-1).body.content, '可以去集市看看。');
  assertEveryPostLegal(h);
  await h.close();
});

test('an added term on an ordinary message stops the interject path before any model; a clean message decides', async () => {
  const h = await seamStack({ localRulesFile: added });
  const e = await h.sendAndFlush(h.event({ text: `周末有${TERM}` }));
  assert.equal(h.state(e), 'skipped:rule');
  assert.equal(h.decideCalls.length, 0);
  assert.equal(h.posts().length, 0);
  h.nextTurn();
  await h.sendAndFlush(h.event({ text: '有人知道怎么退货吗' }));
  assert.equal(h.decideCalls.length, 1, 'control: the same path reaches the decision model');
  await h.close();
});

test('a shipped rule the owner switched off no longer stops a reply; without the file it does', async () => {
  const base = loadRealPolicy();
  const hit = base.check(SHIPPED_HIT);
  assert.equal(hit.hit, true, 'control: the shipped rule hits');
  const off = rulesFile('off', { overrides: [{ id: hit.ruleId, action: 'disable', reason: '误拦', at: '2026-12-16T00:00:00Z', by: 'cli' }] });
  const p = loadRealPolicy({ localRulesFile: off });
  assert.equal(p.check(SHIPPED_HIT).hit, false);
  assert.equal(p.ruleCount, base.ruleCount - 1);
  // A stale override (a rule this release does not ship) is kept and ignored.
  const stale = loadRealPolicy({ localRulesFile: rulesFile('stale', { overrides: [{ id: 'gone.rule', action: 'disable', reason: 'x' }] }) });
  assert.deepEqual(stale.counts.staleOverrides, ['gone.rule']);
  assert.equal(stale.check(SHIPPED_HIT).hit, true);
});

test('a file that cannot be used stops the load (the bot does not start); a missing file is the shipped rules alone', () => {
  for (const [name, body, code] of [
    ['badid', '{"version":1,"added":[{"id":"auction","terms":["星辰拍卖会"],"reason":"x"}]}', /rule_id/],
    ['dup', `{"version":1,"added":[{"id":"local.a","terms":["星辰拍卖"],"reason":"x"},{"id":"local.a","terms":["月光集市"],"reason":"x"}]}`, /duplicate/],
    ['version', '{"version":2}', /version/],
    ['key', '{"version":1,"extra":[]}', /unknown_key/],
    ['json', '{', /json/],
    ['short', '{"version":1,"added":[{"id":"local.a","terms":["星"],"reason":"x"}]}', /term_short/],
    ['crisis', `{"version":1,"added":[{"id":"local.a","terms":[${JSON.stringify(JSON.parse(readFileSync(join(ROOT, 'policy', 'crisis-route.json'), 'utf8')).terms[0])}],"reason":"x"}]}`, /term_crisis/],
  ]) {
    const file = join(dir, `${name}.bad.json`);
    writeFileSync(file, body);
    assert.throws(() => loadRealPolicy({ localRulesFile: file }), code, name);
  }
  assert.equal(loadRealPolicy({ localRulesFile: join(dir, 'missing.json') }).ruleCount, loadRealPolicy().ruleCount);
});
