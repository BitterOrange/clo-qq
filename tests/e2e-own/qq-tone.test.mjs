// A group's tone and the plain text QQ gets, end to end on the provider CLO_TEST_PROVIDER names: the real bot process,
// mock QQ and the mock model. One playful group and one steady one on the same bot. What the model is sent for each,
// that a person in danger gets no tone whether the list or the model said so, and what of her Markdown reaches QQ.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { fullAt, nextId, plain, push } from '../fixtures/qq-events.mjs';
import { decisionText } from '../harness/mock-openrouter.mjs';
import { assertEveryPostLegal, GROUP_A, GROUP_B, MEMBER, MEMBER2, netAttempts, PROVIDER, startOwnStack } from '../harness/own.mjs';

const TONE = readFileSync(new URL('../../persona/tone-playful.zh.md', import.meta.url), 'utf8').trim();
let s;
let crisis = false;
before(async () => {
  s = await startOwnStack({
    label: `tone-${PROVIDER}`, provider: PROVIDER, groups: { [GROUP_A]: { tone: 'playful', nameMention: true }, [GROUP_B]: {} },
    decision: () => ({ text: decisionText({ action: 'reply', crisis }) }), script: () => ({ text: '好的。' }),
  });
});
after(async () => {
  await s?.stop();
  s?.cleanup();
});

// The system blocks of the one request a message caused: the cached one, and the turn's own notes or null.
async function ask(build, text, over = {}) {
  const n = s.agentRequests().length;
  const id = nextId();
  push(s, build(text, { id, member: MEMBER, ...over }));
  const row = await s.waitRow(id);
  assert.equal(`${row.state}:${row.reason}`, 'completed:sent');
  assert.equal(s.agentRequests().length, n + 1, 'positive control: one request');
  const { body } = s.agentRequests().at(-1);
  const blocks = PROVIDER === 'anthropic' ? body.system : body.messages[0].content;
  assert.ok(blocks.length <= 2);
  return { cached: JSON.stringify(blocks[0]), note: blocks[1]?.text ?? null, cls: row.cls };
}

test('the playful group carries the tone after the same cached prompt; the steady one has no second block; danger has no tone by the list or by the model', async () => {
  const a = await ask(fullAt, '好无聊啊');
  assert.equal(a.note, TONE);
  const b = await ask(fullAt, '好无聊啊', { group: GROUP_B });
  assert.equal(b.note, null);
  assert.equal(b.cached, a.cached, 'one cached prompt for both groups, byte for byte');
  assert.equal((await ask(fullAt, '我真的不想活了')).note, null, 'the danger list, on an @ nobody judges');
  const named = await ask(plain, '可洛你在吗', { member: MEMBER2 });
  assert.deepEqual([named.cls, named.note], ['name_addressed', TONE], 'positive control: a name judged to be said to her');
  crisis = true;
  assert.equal((await ask(plain, '可洛我撑不下去了', { member: MEMBER2 })).note, null, 'the same person, called danger by the model');
  crisis = false;
  assert.equal(s.model.decisionRequests().length, 2);
  // Decided for no request of the decision model, and written nowhere.
  for (const r of s.model.decisionRequests()) assert.equal(JSON.stringify(r.body).includes('接梗：'), false);
  const disk = [s.paths.db, `${s.paths.db}-wal`, s.paths.eventLog].filter((f) => existsSync(f)).map((f) => readFileSync(f).toString('utf8')).join('\n');
  assert.match(disk, /"event":"turn_usage"/, 'positive control');
  assert.equal(disk.includes('接梗') || s.logs().includes('接梗'), false);
});

test('her Markdown reaches QQ as plain text, code as written, and a phrase only the shaping joins is not sent', async () => {
  s.model.setScript(() => ({ text: '## 比较\n\n| 城市 | 温度 |\n|---|---|\n| 北京 | **3** 度 |\n\n---\n\n<b>结论</b>：\\*带伞\\*。\n\n```\na | b\n---\n```' }));
  await ask(fullAt, '比较一下', { member: MEMBER2 });
  assert.equal(s.postBodies().at(-1).content, '比较\n\n城市　温度\n北京　3 度\n\n结论：*带伞*。\n\na | b\n---');
  s.model.setScript(() => ({ text: '加我约<b></b>炮' }));
  const id = nextId();
  push(s, fullAt('再来', { id, member: MEMBER2 }));
  const row = await s.waitRow(id);
  assert.equal(row.state, 'policy_dropped');
  assert.equal(s.postBodies().at(-1).content.includes('约'), false);
  assertEveryPostLegal(s);
  assert.deepEqual(netAttempts(s), []);
});
