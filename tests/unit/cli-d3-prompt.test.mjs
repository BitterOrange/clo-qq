// The D3 question in a terminal: clo mode live shows the §4.2 points and records what the owner types, only after an
// exact y. Without a terminal nothing is asked and the refusal names d3 as before. A fake terminal stands in for the
// owner; no real terminal is read.
import assert from 'node:assert/strict';
import { closeSync, existsSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { d3Points } from '../../src/cli/prompt.mjs';
import { readLineSync, terminalOf } from '../../src/cli/terminal.mjs';
import { clo, configOf, enabledConfig, fakeProvider, fakeTerminal, makeRoot, readyForLive, ROOT, withProviders } from './_cli-helper.mjs';

const roots = [];
const root = (label, cfg) => {
  const r = makeRoot(label, cfg);
  roots.push(r);
  return r.root;
};
after(() => roots.forEach((r) => r.cleanup()));

const events = (r) => {
  const file = join(r, '.runtime', 'logs', 'events.jsonl');
  return existsSync(file) ? readFileSync(file, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)) : [];
};
const failedCodes = (out) => [...out.matchAll(/^ {2}([a-z_0-9]+)：/gm)].map((m) => m[1]);

test('a terminal, a decision and y: D3 is recorded as typed and mode live goes on to pass (positive control)', async () => {
  const r = root('d3-yes');
  const provider = fakeProvider();
  await readyForLive(r, provider, { d3: '' });
  const term = fakeTerminal(['问过平台后继续，风险自担', 'y']);
  const res = await clo(r, ['mode', 'live'], { fetch: provider.fetch, terminal: term });
  assert.equal(res.code, 0, `${res.out}${res.err}`);
  assert.equal(term.asked, 2, 'the decision and the y');
  assert.match(res.out, /§4\.2/);
  assert.match(res.out, /不是法律意见/);
  assert.match(res.out, /你输入的是：问过平台后继续，风险自担/);
  assert.equal(configOf(r).acks.d3, '问过平台后继续，风险自担');
  assert.equal(configOf(r).mode, 'live');
  const ack = events(r).filter((e) => e.event === 'cli_ack_d3');
  assert.deepEqual(ack.map((e) => e.source), ['prompt']);
  assert.ok(!JSON.stringify(ack).includes('风险自担'), 'the decision text is not logged');
});

for (const [label, answers] of [
  ['an answer other than y', ['我的决定', 'n']],
  ['Y in capitals', ['我的决定', 'Y']],
  ['an empty decision', ['']],
  ['end of input before the decision', []],
  ['end of input before the y', ['我的决定']],
]) {
  test(`no D3 is recorded on ${label}; live is refused and names d3`, async () => {
    const r = root('d3-no');
    const provider = fakeProvider();
    await readyForLive(r, provider, { d3: '' });
    const term = fakeTerminal(answers);
    const res = await clo(r, ['mode', 'live'], { fetch: provider.fetch, terminal: term });
    assert.equal(res.code, 1);
    assert.ok(term.asked >= 1, 'the question was asked');
    assert.match(res.out, /没有记录 D3/);
    assert.ok(failedCodes(res.out).includes('d3'));
    assert.equal(configOf(r).acks.d3, '');
    assert.equal(configOf(r).mode, 'dry-run');
  });
}

test('no terminal: nothing is asked or read, even with answers waiting; the refusal points at the terminal', async () => {
  const r = root('d3-notty');
  const provider = fakeProvider();
  await readyForLive(r, provider, { d3: '' });
  const term = fakeTerminal(['我的决定', 'y'], { interactive: false });
  const res = await clo(r, ['mode', 'live'], { fetch: provider.fetch, terminal: term });
  assert.equal(res.code, 1);
  assert.equal(term.asked, 0);
  assert.doesNotMatch(res.out, /请输入你的决定/);
  assert.match(res.out, /d3：.*clo ack d3 <决定>，或在终端里运行 clo mode live，按提示填写/);
  assert.equal(configOf(r).acks.d3, '');
  // The console's own default: a stdout that is not the process's is no terminal.
  assert.equal(terminalOf({ write() {} }).interactive, false);
  assert.equal(terminalOf({ write() {} }).readLine(), null);
});

test('D3 already recorded: no question; ack d3 logs its source', async () => {
  const r = root('d3-has');
  const provider = fakeProvider();
  await readyForLive(r, provider);
  const before = events(r).filter((e) => e.event === 'cli_ack_d3').length;
  const term = fakeTerminal(['should not be read', 'y']);
  const res = await clo(r, ['mode', 'live'], { fetch: provider.fetch, terminal: term });
  assert.equal(res.code, 0, `${res.out}${res.err}`);
  assert.equal(term.asked, 0);
  assert.equal(configOf(r).acks.d3, 'test-only decision');
  const ack = await clo(r, ['ack', 'd3', '另一个决定']);
  assert.equal(ack.code, 0);
  assert.deepEqual(events(r).filter((e) => e.event === 'cli_ack_d3').slice(before).map((e) => e.source), ['ack']);
});

test('the points follow the chat provider and the search provider in use', () => {
  const cfg = enabledConfig();
  assert.match(d3Points(cfg), /经 OpenRouter/);
  assert.doesNotMatch(d3Points(cfg), /搜索/);
  const anth = withProviders(enabledConfig(), { active: 'anthropic' });
  assert.match(d3Points(anth), /直连 Anthropic/);
  assert.match(d3Points({ ...cfg, searchProvider: 'openrouter-sonar' }), /Sonar 模型，经 OpenRouter/);
  assert.match(d3Points({ ...anth, searchProvider: 'perplexity-search' }), /直连 Perplexity 的搜索接口，那边不调用模型/);
});

test('the points name the models in use: the Anthropic entry, the OpenRouter lock, or the selector before a lock', () => {
  const cfg = enabledConfig();
  cfg.claudeModel.id = 'opus-latest';
  cfg.decisionModel.id = 'anthropic/claude-haiku-5.5';
  assert.match(d3Points(cfg), /回答用 Opus（opus-latest，clo model refresh 后固定），判定用 Haiku 5\.5/, 'a selector not locked yet');
  const lock = { primary: { id: 'anthropic/claude-opus-5.5', selector: 'opus-latest' }, decision: { id: 'anthropic/claude-haiku-5.5' } };
  assert.match(d3Points(cfg, lock), /回答用 Opus 5\.5，判定用 Haiku 5\.5/, 'the resolved id from the lock');
  const stale = { primary: { id: 'anthropic/claude-opus-5', selector: 'claude-opus-5' }, decision: lock.decision };
  cfg.claudeModel.id = 'anthropic/claude-fable-5.2';
  assert.match(d3Points(cfg, stale), /回答用 Fable 5\.2/, 'a lock for another id is not what the config names');
  const anth = withProviders(enabledConfig(), { active: 'anthropic' });
  anth.providers.anthropic.models = { primary: 'claude-sonnet-5-5', decision: 'claude-opus-5' };
  assert.match(d3Points(anth, lock), /回答用 Sonnet 5\.5，判定用 Opus 5/, 'Anthropic: the entry ids, whatever the lock says');
  assert.doesNotMatch(d3Points(anth, lock), /Haiku/);
});

test('clo run and the bot never ask: neither imports the prompt (control: clo.mjs and upgrade.mjs do)', () => {
  const src = (p) => readFileSync(join(ROOT, p), 'utf8');
  assert.match(src('src/cli/clo.mjs'), /from '\.\/prompt\.mjs'/);
  assert.match(src('src/cli/upgrade.mjs'), /from '\.\/prompt\.mjs'/);
  for (const p of ['src/cli/run.mjs', 'src/cli/lifecycle.mjs', 'src/bot/main.mjs']) {
    assert.doesNotMatch(src(p), /prompt\.mjs|terminal\.mjs|readLine/, p);
  }
});

test('clo run with a terminal stand-in reads nothing', async () => {
  const r = root('d3-run');
  const term = fakeTerminal(['x', 'y']);
  const res = await clo(r, ['run'], { terminal: term });
  assert.notEqual(res.code, 0, 'refused: this is no server release');
  assert.equal(term.asked, 0);
});

test('the line reader: one line per read without its line end, CRLF too, null at the end of input', () => {
  const r = root('d3-reader');
  const file = join(r, 'answers.txt');
  writeFileSync(file, '第一行\r\nsecond\n\nlast without end');
  const fd = openSync(file, 'r');
  try {
    assert.deepEqual([readLineSync(fd), readLineSync(fd), readLineSync(fd), readLineSync(fd), readLineSync(fd)], ['第一行', 'second', '', 'last without end', null]);
  } finally {
    closeSync(fd);
  }
});
