// The own runtime on the Anthropic kind with models other than Opus 5.5 and Haiku 5.5 (modelLines.js): the real bot
// process, mock QQ and the Anthropic mock, which answers 400 to a thinking type the model does not take (disabled on
// Sonnet 5.5 and Fable, between_tools on any other model, any thinking-off type at xhigh or max). A reply that is sent
// proves the mock took the request shape. Offline only: what the real API accepts for these models is unverified.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { fullAt, nextId, plain, push } from '../fixtures/qq-events.mjs';
import { decisionText } from '../harness/model-view.mjs';
import { assertEveryPostLegal, GROUP_A, MEMBER, startOwnStack } from '../harness/own.mjs';

const ROOMY = { budget: { addressedUsd: 100, dailyUsd: 100 } };
const REPLY = decisionText({ action: 'reply' });

async function ask(s, event) {
  const id = event[1].id;
  push(s, event);
  return s.waitRow(id);
}

describe('Fable 5.2 answers, Sonnet 5.5 decides (thinking off by between_tools)', () => {
  let s;
  before(async () => {
    s = await startOwnStack({
      label: 'anth-lines-a', provider: 'anthropic', effective: ROOMY,
      anthropicModels: { primary: 'claude-fable-5-2', decision: 'claude-sonnet-5-5' },
      groups: { [GROUP_A]: { nameMention: true } },
      decision: () => ({ text: REPLY }),
      script: () => ({ text: '回答了。' }),
    });
  });
  after(async () => {
    await s?.stop();
    s?.cleanup();
  });

  test('a name message: the decision goes out with between_tools at effort low, the turn to Fable with no thinking key', async () => {
    assert.deepEqual(s.ids, { primary: 'claude-fable-5-2', decision: 'claude-sonnet-5-5' });
    const row = await ask(s, plain('可洛，今天下雨吗 LINESNAME4471', { id: nextId(), member: MEMBER }));
    assert.equal(`${row.state}:${row.reason}`, 'completed:sent');
    const [d] = s.model.decisionRequests();
    assert.equal(d.body.model, 'claude-sonnet-5-5');
    assert.deepEqual(d.body.thinking, { type: 'between_tools' });
    assert.equal(d.body.output_config.effort, 'low');
    const turns = s.model.agentRequests();
    assert.equal(turns.length, 1);
    assert.equal(turns[0].body.model, 'claude-fable-5-2');
    assert.equal(Object.hasOwn(turns[0].body, 'thinking'), false);
    assert.equal(turns[0].body.output_config.effort, s.eff.models.primary.effort);
    assertEveryPostLegal(s);
  });

  test('a real @: answered by Fable, no decision bought', async () => {
    const before = s.model.decisionRequests().length;
    const row = await ask(s, fullAt('在吗 LINESAT4471', { id: nextId() }));
    assert.equal(`${row.state}:${row.reason}`, 'completed:sent');
    assert.equal(s.model.decisionRequests().length, before);
    assert.equal(s.model.agentRequests().at(-1).body.model, 'claude-fable-5-2');
  });
});

describe('Sonnet 5 answers, Fable 5.1 decides (it always thinks: no thinking key, effort low, room for thinking)', () => {
  let s;
  before(async () => {
    s = await startOwnStack({
      label: 'anth-lines-b', provider: 'anthropic', effective: ROOMY,
      anthropicModels: { primary: 'claude-sonnet-5', decision: 'claude-fable-5-1' },
      config: { decisionModel: { effort: 'low', maxTokens: 2000 } },
      groups: { [GROUP_A]: { nameMention: true } },
      decision: () => ({ text: REPLY }),
      script: () => ({ text: '回答了。' }),
    });
  });
  after(async () => {
    await s?.stop();
    s?.cleanup();
  });

  test('the decision to Fable 5.1 carries no thinking key, effort low and max_tokens 2000; the reply is sent', async () => {
    const row = await ask(s, plain('可洛，几点了 LINESFABLE4471', { id: nextId(), member: MEMBER }));
    assert.equal(`${row.state}:${row.reason}`, 'completed:sent');
    const [d] = s.model.decisionRequests();
    assert.equal(d.body.model, 'claude-fable-5-1');
    assert.equal(Object.hasOwn(d.body, 'thinking'), false);
    assert.equal(d.body.output_config.effort, 'low');
    assert.equal(d.body.max_tokens, 2000);
    assert.equal(s.model.agentRequests()[0].body.model, 'claude-sonnet-5');
    assertEveryPostLegal(s);
  });
});
