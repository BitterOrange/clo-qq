// The model table (src/clo-plugin/lib/core/providers/modelLines.js): which Claude models this build sends, in both id
// forms, why the others are refused, and the display names the notice and D3 texts will use. Pure; no network.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  canonicalId, DECISION_OFF_EFFORT, displayNameOf, effortsFor, isSelector, MODEL_IDS, MODEL_TABLE, modelRow, REFUSALS, refusalOf, SELECTORS,
} from '../../src/clo-plugin/lib/core/providers/modelLines.js';
import { MODEL_ID_RULES } from '../../src/clo-plugin/lib/core/providers/registry.js';

const EXPECTED = {
  'claude-fable-5-2': ['anthropic/claude-fable-5.2', 'Fable 5.2', null],
  'claude-fable-5-1': ['anthropic/claude-fable-5.1', 'Fable 5.1', null],
  'claude-fable-5': ['anthropic/claude-fable-5', 'Fable 5', null],
  'claude-opus-5-5': ['anthropic/claude-opus-5.5', 'Opus 5.5', null],
  'claude-opus-5': ['anthropic/claude-opus-5', 'Opus 5', 'disabled'],
  'claude-sonnet-5-5': ['anthropic/claude-sonnet-5.5', 'Sonnet 5.5', 'between_tools'],
  'claude-sonnet-5': ['anthropic/claude-sonnet-5', 'Sonnet 5', 'disabled'],
  'claude-haiku-5-5': ['anthropic/claude-haiku-5.5', 'Haiku 5.5', 'disabled'],
};

test('the table: the eight 5.x models, both id forms, the thinking rule of each', () => {
  assert.deepEqual([...MODEL_IDS].sort(), Object.keys(EXPECTED).sort());
  for (const [id, [orId, name, off]] of Object.entries(EXPECTED)) {
    const row = MODEL_TABLE[id];
    assert.equal(row.id, id);
    assert.equal(row.openrouterId, orId);
    assert.equal(row.name, name);
    assert.equal(row.thinkingOff?.type ?? null, off, id);
    assert.equal(row.mandatoryThinking, off === null, id);
    assert.equal(canonicalId(id), id);
    assert.equal(canonicalId(orId), id, 'the OpenRouter form maps back');
    assert.equal(modelRow(orId), row);
    assert.equal(MODEL_ID_RULES.anthropic.test(id), true, id);
    assert.equal(MODEL_ID_RULES.openrouter.test(orId), true, orId);
    assert.equal(refusalOf(id), null);
    assert.equal(refusalOf(orId), null);
    assert.deepEqual([...row.primaryEfforts], ['low', 'medium', 'high', 'xhigh', 'max']);
    // A decision with thinking off is sent at DECISION_OFF_EFFORT, which every thinking-off model must accept.
    if (row.thinkingOff) {
      assert.deepEqual([...effortsFor('decision', id)], ['none']);
      assert.ok(row.thinkingOff.efforts.includes(DECISION_OFF_EFFORT), id);
      assert.equal(row.thinkingOff.efforts.includes('xhigh') || row.thinkingOff.efforts.includes('max'), false, id);
    } else {
      assert.deepEqual([...effortsFor('decision', id)], ['low', 'medium', 'high']);
    }
  }
  assert.deepEqual([...MODEL_TABLE['claude-sonnet-5'].thinkingOff.efforts], ['low'], 'Sonnet 5: low only (its limit is undocumented)');
  assert.deepEqual(effortsFor('primary', 'claude-haiku-4-5'), []);
  assert.ok(Object.isFrozen(MODEL_TABLE) && Object.isFrozen(MODEL_TABLE['claude-opus-5-5']));
});

test('refused ids say why: Mythos, 4.x and older, aliases and snapshots, and 5.x ids the table lacks', () => {
  const cases = {
    'claude-opus-4-8': REFUSALS.old,
    'claude-sonnet-4-6': REFUSALS.old,
    'claude-haiku-4-5': REFUSALS.old,
    'claude-haiku-4-5-20251001': REFUSALS.old,
    'claude-3-haiku-20240307': REFUSALS.old,
    'anthropic/claude-opus-4.8': REFUSALS.old,
    'claude-mythos-5-2': REFUSALS.mythos,
    'claude-mythos-5': REFUSALS.mythos,
    'anthropic/claude-mythos-5.1': REFUSALS.mythos,
    'claude-mythos-preview': REFUSALS.mythos,
    'claude-opus-5-5-20261101': REFUSALS.alias,
    'claude-opus-latest': REFUSALS.alias,
    '~anthropic/claude-opus-latest': REFUSALS.alias,
    'anthropic/claude-opus-5.5:thinking': REFUSALS.alias,
    'claude-opus-5-7': REFUSALS.unknown,
    'anthropic/claude-opus-6': REFUSALS.unknown,
    'gpt-5': REFUSALS.other,
    '': REFUSALS.other,
  };
  for (const [id, why] of Object.entries(cases)) {
    assert.equal(refusalOf(id), why, id);
    assert.equal(canonicalId(id), null, id);
  }
  assert.equal(refusalOf(undefined), REFUSALS.other);
  assert.equal(refusalOf('claude-opus-5-5'), null, 'control: a table id has no refusal');
  assert.match(REFUSALS.mythos, /Mythos/);
  assert.match(REFUSALS.old, /4\.x/);
});

test('displayNameOf goes by the prefix: any 5.x line and version, in either form; null for Mythos and 4.x', () => {
  for (const [id, [orId, name]] of Object.entries(EXPECTED)) {
    assert.equal(displayNameOf(id), name);
    assert.equal(displayNameOf(orId), name);
  }
  assert.equal(displayNameOf('claude-opus-5-7'), 'Opus 5.7', 'a version the table lacks is still named');
  for (const id of ['claude-mythos-5-2', 'anthropic/claude-mythos-5.1', 'claude-opus-4-8', 'claude-haiku-4-5', 'claude-3-haiku-20240307', 'opus-latest', 'claude-opus-5-5-20261101', null, 5]) {
    assert.equal(displayNameOf(id), null, String(id));
  }
});

test('the four selectors are OpenRouter primary selectors, one per line', () => {
  assert.deepEqual(SELECTORS, { 'fable-latest': 'fable', 'opus-latest': 'opus', 'sonnet-latest': 'sonnet', 'haiku-latest': 'haiku' });
  for (const s of Object.keys(SELECTORS)) assert.equal(isSelector(s), true);
  for (const s of ['mythos-latest', 'claude-opus-latest', 'latest', '']) assert.equal(isSelector(s), false, s);
});
