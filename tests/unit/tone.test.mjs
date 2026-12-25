// A group's tone (core/tone.js): the playful text goes only with the turns it may go with, first in the notes after the
// cached prompt, and the cached prompt is the same bytes for both tones. Through the real gate, turn runner and exit,
// on both kinds of provider, over a stubbed fetch; no network. Every "not sent" has a turn beside it that does send it.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { createOwnDispatch } from '../../src/bot/services.mjs';
import { sha256Hex } from '../../src/clo-plugin/lib/core/contentPolicy.js';
import { adapterFor } from '../../src/clo-plugin/lib/core/providers/index.js';
import { createChatClient } from '../../src/clo-plugin/lib/core/providers/modelChat.js';
import { createSearchAdapter } from '../../src/clo-plugin/lib/core/providers/searchAdapter.js';
import { renderWorkspace } from '../../src/clo-plugin/lib/core/render.js';
import { findUrls } from '../../src/clo-plugin/lib/core/urls.js';
import { groupTone, readToneNote, TONE_NOTE_FILE, toneOfWord } from '../../src/clo-plugin/lib/core/tone.js';
import { createTurnRunner, FOLLOWUP_NOTE, GO_ON_NOTE } from '../../src/clo-plugin/lib/core/turn.js';
import { anthropicEffective, decisionOf, GROUP_A, GROUP_B, groupEntry, makeEffective, MEMBER, MEMBER2, ROOT, searchEffective, seamStack } from '../fixtures/inbound.mjs';

const TONE = readFileSync(join(ROOT, 'persona', TONE_NOTE_FILE), 'utf8').trim();
const CRISIS = '我真的不想活了';
const RULE_TEXT = '色情网站分享';
const ROOMY = { sendGroupPerMin: 100, sendAccountPerMin: 100, sendAccountPerHour: 1000 };
const MODELS = { openrouter: 'anthropic/fake-opus', anthropic: 'claude-opus-5-5' };
// A search step that must not be used: the search decisions here ask for nothing.
const NO_SEARCH = { adapter: createSearchAdapter(), post: async () => { throw new Error('no search was asked for'); } };
const open = [];
after(async () => { for (const h of open) await h.close(); });

const wire = {
  openrouter: (text) => ({ id: 'g', model: MODELS.openrouter, choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: text, refusal: null } }], usage: { prompt_tokens: 5000, completion_tokens: 30, cost: 0.02 } }),
  anthropic: (text) => ({ id: 'm', type: 'message', role: 'assistant', model: MODELS.anthropic, stop_reason: 'end_turn', content: [{ type: 'text', text }], usage: { input_tokens: 600, output_tokens: 30, cache_read_input_tokens: 4400, cache_creation_input_tokens: 0, service_tier: 'standard', inference_geo: 'global', speed: 'standard' } }),
};

// The whole chain. Group A playful unless said otherwise, group B steady. asked: the decision for each request.
async function chain(kind, { a = {}, b = {}, over = {}, decide = async () => decisionOf(), search = false, runner = {} } = {}) {
  const base = kind === 'anthropic' ? anthropicEffective : search ? searchEffective : makeEffective;
  const eff = base({ limits: ROOMY, ...over });
  eff.contentPolicy.sha256 = sha256Hex(readFileSync(eff.contentPolicy.policyFile));
  Object.assign(eff.qq.groups, { [GROUP_A]: groupEntry({ tone: 'playful', search, ...a }), [GROUP_B]: groupEntry({ label: 'b', tone: 'steady', search, ...b }) });
  const SYSTEM = renderWorkspace(ROOT, eff).systemPrompt;
  const h = await seamStack({ effective: eff, decide, ...(search ? { searchClient: NO_SEARCH } : {}) });
  open.push(h);
  const adapter = adapterFor(kind);
  const requests = [];
  h.reply = '好的。';
  const client = createChatClient({
    adapter, getKey: () => 'FAKE-KEY', getBaseUrl: () => 'http://127.0.0.1:9', now: h.now,
    fetch: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return new Response(JSON.stringify(wire[kind](h.reply)), { status: 200, headers: { 'Content-Type': 'application/json' } });
    },
  });
  const makeRunner = (o) => createTurnRunner({ ...o, ...runner });
  const run = createOwnDispatch({ makeRunner, client, getEffective: () => h.eff.current, readSystemPrompt: () => SYSTEM, getExit: () => h.exit, log: h.log, now: h.now, store: h.store, ledger: h.ledger });
  h.script = (turn, o) => run(turn, o);
  // One message and its one model request: the system blocks, and the notes after the cached one.
  h.ask = async (e, cls) => {
    h.nextTurn();
    const n = requests.length;
    await h.send(e);
    h.advance(4000);
    await h.gate.idle();
    assert.equal(requests.length, n + 1, `positive control: one request, ${h.state(e)}`);
    assert.equal(h.state(e), 'completed:sent');
    if (cls) assert.equal(h.seen.at(-1).cls, cls, 'positive control: the route it took');
    const body = requests[n];
    const system = kind === 'anthropic' ? body.system : body.messages[0].content;
    assert.deepEqual(system[0], { type: 'text', text: SYSTEM, cache_control: { type: 'ephemeral' } }, 'the cached block is the rendered prompt, whatever the tone');
    assert.equal(JSON.stringify(system.slice(1)).includes('cache_control'), false);
    assert.ok(system.length <= 2);
    return { body, note: system[1]?.text ?? null };
  };
  return h;
}

for (const kind of ['openrouter', 'anthropic']) {
  test(`${kind}: a playful group's turns carry the tone first in their notes; a steady group's request is what it always was; a change counts from the next message`, async () => {
    const h = await chain(kind, { a: { followUp: true }, over: { quietHours: { start: '03:00', end: '03:01', timezone: 'Asia/Shanghai' } } });
    const at = await h.ask(h.at({ text: '今天有点无聊' }), 'at');
    assert.equal(at.note, TONE);
    // The other group, at the same time: not a word of it, and no second block at all.
    const steady = await h.ask(h.at({ text: '今天有点无聊', groupId: GROUP_B, conversationId: GROUP_B }), 'at');
    assert.equal(steady.note, null);
    // Beside another note of the turn, the tone comes first.
    assert.equal((await h.ask(h.at({ text: '继续说第二点' }), 'at')).note, `${TONE}\n\n${GO_ON_NOTE}`);
    assert.equal((await h.ask(h.event({ text: '那换成周末去呢' }), 'followup_addressed')).note, `${TONE}\n\n${FOLLOWUP_NOTE}`);
    assert.equal((await h.ask(h.event({ text: '可洛你觉得呢', senderId: MEMBER2 }), 'name_addressed')).note, TONE);
    h.advance(3600000);
    assert.equal((await h.ask(h.event({ text: '有人知道怎么退货吗', senderId: MEMBER2 }), 'interject')).note, TONE);
    // Read fresh for each message: no restart, and nothing else of the request moves.
    h.eff.current.qq.groups[GROUP_A].tone = 'steady';
    assert.equal((await h.ask(h.at({ text: '今天有点无聊' }), 'at')).note, null);
    h.eff.current.qq.groups[GROUP_A].tone = 'playful';
    assert.equal((await h.ask(h.at({ text: '今天有点无聊' }), 'at')).note, TONE);
    // The usage line says a note block went along, and nothing in the log holds its text.
    assert.equal(h.logs.filter((l) => l.event === 'turn_usage').at(-1).notes, 1);
    assert.equal(JSON.stringify(h.logs).includes('接梗'), false);
  });

  test(`${kind}: someone who may be in danger, by the list or by the model, and a line on a local rule: no tone, though the same group has it a message later`, async () => {
    const asked = [];
    const answers = { ordinary: {}, name: {} };
    const h = await chain(kind, { a: { followUp: true }, over: { quietHours: { start: '03:00', end: '03:01', timezone: 'Asia/Shanghai' } }, decide: async (req) => { asked.push(req.trigger); return decisionOf(answers[req.trigger] ?? {}); } });
    assert.equal((await h.ask(h.at({ text: '在吗' }), 'at')).note, TONE, 'positive control');
    // A real @ with words of danger: nobody judges it, the list alone decides.
    assert.equal((await h.ask(h.at({ text: CRISIS }), 'at')).note, null);
    // The same person's next lines do not name it, and are no time for jokes either: for an hour, in this group. Someone
    // else in it is spoken to as before, unless they quote such a line.
    assert.equal((await h.ask(h.at({ text: '没用的，你不懂' }), 'at')).note, null);
    assert.equal((await h.ask(h.event({ text: '说了你也不懂' }), 'followup_addressed')).note, FOLLOWUP_NOTE);
    assert.equal((await h.ask(h.at({ text: '在吗', senderId: MEMBER2 }), 'at')).note, TONE, 'positive control');
    const quoting = (quoteElemText) => h.at({ text: '可洛你怎么看', senderId: MEMBER2, msgType: 103, refMsgIdx: 'REF-X', quoteElemText });
    const danger = await h.ask(quoting('昨天有人说真的不想活了，怎么办'), 'at');
    assert.ok(danger.note.length > 0 && !danger.note.includes(TONE));
    assert.ok(JSON.stringify(danger.body).includes('昨天有人说真的不想活了'), 'positive control: the quoted line went along');
    assert.ok((await h.ask(quoting('昨天有人说真的不想上班了，怎么办'), 'at')).note.startsWith(TONE), 'positive control');
    h.advance(3600000);
    assert.equal((await h.ask(h.at({ text: '没用的，你不懂' }), 'at')).note, TONE, 'the hour is over');
    assert.equal((await h.ask(h.at({ text: RULE_TEXT }), 'at')).note, null, 'a local rule');
    // Known only once it was judged: a name, a line that would have been an interjection, a follow-up.
    answers.name = { crisis: true };
    assert.equal((await h.ask(h.event({ text: '可洛我撑不下去了', senderId: MEMBER2 }), 'crisis')).note, null);
    answers.name = {};
    assert.equal((await h.ask(h.event({ text: '可洛我撑得下去了', senderId: MEMBER2 }), 'name_addressed')).note, null, 'within the hour, from what the model said');
    h.advance(3600000);
    assert.equal((await h.ask(h.event({ text: '可洛我撑得下去了', senderId: MEMBER2 }), 'name_addressed')).note, TONE, 'positive control');
    h.advance(3600000);
    answers.ordinary = { crisis: true };
    assert.equal((await h.ask(h.event({ text: '有人知道怎么退货吗', senderId: MEMBER2 }), 'crisis')).note, null);
    assert.equal((await h.ask(h.at({ text: '在吗' }), 'at')).note, TONE);
    answers.followup = { crisis: true };
    // The crisis caps are spent by now (two a day are left for the group at most), so it runs as a follow-up the model
    // called danger, or on the crisis route: either way with no tone.
    h.eff.current.limits.crisisRoutePerGroupPerDay = 0;
    const past = await h.ask(h.event({ text: '那换成周末去呢' }), 'followup_addressed');
    assert.equal(past.note, FOLLOWUP_NOTE);
    assert.ok(['name', 'ordinary', 'followup'].every((t) => asked.includes(t)), 'positive control: the model was asked');
  });
}

test('danger named only by the search decision of an @: no tone, and nothing else about the turn moves', async () => {
  const d = { search: { need: false, queries: [], skipClass: 'none' } };
  const h = await chain('openrouter', { search: true, decide: async () => decisionOf(d) });
  assert.equal((await h.ask(h.at({ text: '继续' }), 'at')).note.startsWith(TONE), true, 'positive control');
  d.crisis = true;
  const r = await h.ask(h.at({ text: '继续' }), 'at');
  assert.equal(r.note, GO_ON_NOTE, 'the other notes are what they were');
  assert.equal(h.decideCalls.at(-1).search, true, 'positive control: it was the search decision that said so');
  d.crisis = false;
  h.advance(3600000);
  assert.equal((await h.ask(h.at({ text: '继续' }), 'at')).note, `${TONE}\n\n${GO_ON_NOTE}`);
});

test('the tone file missing or empty: logged, and she answers as in any other group', async () => {
  const state = { read: () => { throw new Error('gone'); } };
  const h = await chain('openrouter', { runner: { readToneNote: (eff) => state.read(eff) } });
  assert.equal((await h.ask(h.at({ text: '在吗' }), 'at')).note, null);
  assert.deepEqual(h.logs.filter((l) => l.event === 'tone_note_missing').length, 1);
  assert.equal((await h.ask(h.at({ text: '继续' }), 'at')).note, GO_ON_NOTE, 'the turn keeps its other notes');
  state.read = readToneNote;
  assert.equal((await h.ask(h.at({ text: '在吗' }), 'at')).note, TONE, 'positive control');
  assert.equal(h.logs.filter((l) => l.event === 'tone_note_missing').length, 2);
  // The real reader: no file, or one with nothing in it.
  const dir = mkdtempSync(join(tmpdir(), 'clo-tone-'));
  try {
    const eff = { paths: { decisionPromptFile: join(dir, 'x.md') } };
    assert.throws(() => readToneNote(eff));
    writeFileSync(join(dir, TONE_NOTE_FILE), ' \n');
    assert.throws(() => readToneNote(eff), /empty/);
    writeFileSync(join(dir, TONE_NOTE_FILE), ' 语气 \n');
    assert.equal(readToneNote(eff), '语气', 'positive control');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the words and the effective field: anything unknown is steady', () => {
  assert.deepEqual(['稳重', 'steady', '风趣', 'playful', '搞笑', true, undefined].map(toneOfWord), ['steady', 'steady', 'playful', 'playful', null, null, null]);
  const eff = (g) => ({ qq: { groups: { g } } });
  assert.deepEqual([eff({ tone: 'playful' }), eff({ tone: 'steady' }), eff({}), eff({ tone: '风趣' }), null].map((e) => groupTone(e, 'g')), ['playful', 'steady', 'steady', 'steady', 'steady']);
  assert.equal(groupTone(eff({ tone: 'playful' }), 'other'), 'steady');
  assert.equal(groupTone(eff({ tone: 'playful' }), 'constructor'), 'steady');
});

test('the text itself: no marker, no placeholder, no address, no raw frame; it puts the content range and the serious cases above itself', () => {
  for (const never of ['clo-policy', 'CLO_SRC', '[clo-turn', '{', '```']) assert.equal(TONE.includes(never), false, never);
  assert.deepEqual(findUrls(TONE), []);
  assert.match(TONE, /不放开的是：内容范围，坦诚是 AI.*一句玩笑都不开的场合。这些先于本段。/);
  assert.ok([...TONE].length < 700);
});
