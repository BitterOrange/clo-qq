// provider_fail on direct Anthropic ends by itself (owner's decision, 2026-12-25): ten minutes after the pause began, one
// real @ or reply to her goes through as a trial, without search, and a good answer lifts the pause. And a request the
// provider answered with an error status and no usage settles at nothing there, so three quick 529s neither take the day
// nor leave rows that pause again. The real gate, ledger, store, exit, turn runner and send loop under the bot's own
// wiring; mock QQ, a fake fetch, a fake clock. Offline only. Every negative has its positive control.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import '../harness/net-guard.mjs';
import { createOwnDispatch, retryAllowed } from '../../src/bot/services.mjs';
import { paidTrialLine } from '../../src/cli/status.mjs';
import { sha256Hex } from '../../src/clo-plugin/lib/core/contentPolicy.js';
import { shanghaiDay } from '../../src/clo-plugin/lib/core/ids.js';
import { createLedger, PROVIDER_RETRY_MS } from '../../src/clo-plugin/lib/core/ledger.js';
import { adapterFor } from '../../src/clo-plugin/lib/core/providers/index.js';
import { createChatClient } from '../../src/clo-plugin/lib/core/providers/modelChat.js';
import { hardCapPauseKey, PROVIDER_PAUSES } from '../../src/clo-plugin/lib/core/providers/registry.js';
import { searchDayCounter } from '../../src/clo-plugin/lib/core/providers/searchRegistry.js';
import { renderWorkspace } from '../../src/clo-plugin/lib/core/render.js';
import { openStore } from '../../src/clo-plugin/lib/core/store.js';
import { createTurnRunner } from '../../src/clo-plugin/lib/core/turn.js';
import { anthropicEffective, decisionOf, deferred, GROUP_A, GROUP_B, makeEffective, makeHarness, MEMBER, MEMBER2, OWNER, ROOT, seamStack, searchBlock, T0 } from '../fixtures/inbound.mjs';
import { FAKE_ANTHROPIC_KEY } from '../harness/fake-keys.mjs';

const LINES = JSON.parse(readFileSync(join(ROOT, 'persona', 'policy-lines.zh.json'), 'utf8'));
const CRISIS = JSON.parse(readFileSync(join(ROOT, 'policy', 'crisis-route.json'), 'utf8')).terms[0];
const MIN = 60000;
const REPLY = '好，我在。';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const good = {
  anthropic: () => json({
    id: 'msg_fake', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: REPLY }],
    usage: { input_tokens: 900, output_tokens: 30, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, inference_geo: 'global', speed: 'standard' },
  }),
  openrouter: () => json({
    id: 'gen-1', model: 'anthropic/fake-opus', choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: REPLY, refusal: null } }],
    usage: { prompt_tokens: 5000, completion_tokens: 30, cost: 0.0256, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } },
  }),
};
const errorAt = (status, type = 'overloaded_error') => () => json({ type: 'error', error: { type, message: 'provider text' }, request_id: 'req_x' }, status);
const refusedConnect = () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED', syscall: 'connect' }) }); };
const lostConnection = () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }) }); };

const open = [];
after(async () => {
  for (const h of open) await h.close();
});

// search: the inline search on in both groups, 2 per answer.
async function stack({ kind = 'anthropic', search = false, seam = {}, over = {} } = {}) {
  const eff = kind === 'anthropic' ? anthropicEffective(over) : makeEffective(over);
  eff.contentPolicy.sha256 = sha256Hex(readFileSync(eff.contentPolicy.policyFile));
  // No line of the failure kind is held back for its hourly count here, nor a person for theirs.
  Object.assign(eff.limits, { failureLinePerGroupPerHour: 100, perSenderAddressedPerHour: 100 });
  if (search) {
    eff.search = { provider: 'anthropic-web-search', model: null, baseUrl: eff.apiProvider.baseUrl, perAnswer: 2, perDay: 20, price: { requestUsd: 0.01 } };
    for (const g of Object.values(eff.qq.groups)) g.search = true;
  }
  const system = renderWorkspace(ROOT, eff).systemPrompt;
  const h = await seamStack({ effective: eff, ...seam });
  const wire = { respond: good[kind], sent: [] };
  const client = createChatClient({
    adapter: adapterFor(kind),
    fetch: async (url, init) => {
      wire.sent.push(JSON.parse(init.body));
      return wire.respond(init);
    },
    getKey: () => (kind === 'anthropic' ? FAKE_ANTHROPIC_KEY : 'FAKE-KEY'),
    getBaseUrl: () => (kind === 'anthropic' ? eff.apiProvider.baseUrl : eff.openrouter.baseUrl),
    now: h.now,
    retryDelayMs: 0,
  });
  const run = createOwnDispatch({ makeRunner: createTurnRunner, client, getEffective: () => h.eff.current, readSystemPrompt: () => system, getExit: () => h.exit, log: h.log, now: h.now, store: h.store, ledger: h.ledger });
  h.script = (turn, opts) => run(turn, opts);
  h.wire = wire;
  h.paused = () => h.store.getControl('paid_paused');
  h.ask = async (o = {}) => {
    h.nextTurn();
    return h.sendAndFlush(h.at({ conversationId: GROUP_A, senderId: MEMBER, text: '在吗', ...o }));
  };
  // Three failures in a row with this answer, which is what pauses.
  h.failThrice = async (respond = errorAt(529)) => {
    wire.respond = respond;
    for (let i = 0; i < 3; i += 1) await h.ask();
    assert.equal(h.paused(), 'provider_fail', 'control: three failures in a row pause');
  };
  h.trials = () => h.logs.filter((l) => l.event === 'paid_trial').map((l) => l.state);
  open.push(h);
  return h;
}
const streak = (h) => h.store.peekCounter('provider_fail_streak');
const statuses = (h, evt) => h.reservations(evt).map((r) => `${r.category}:${r.status}`);

test('three 529s, silence, the trial after the wait, recovery: the pause and the streak end, for every group', async () => {
  const h = await stack();
  await h.failThrice();
  h.wire.respond = good.anthropic;
  const sent = h.wire.sent.length;
  h.advance(PROVIDER_RETRY_MS - 2 * MIN);
  const early = await h.ask();
  assert.equal(h.state(early), 'skipped:paid_paused', 'before the wait: as under any pause');
  assert.equal(h.posts().at(-1).body.content, LINES.modelFailed);
  assert.equal(h.wire.sent.length, sent, 'and nothing was sent');
  h.advance(3 * MIN);
  const trial = await h.ask({ conversationId: GROUP_B, senderId: MEMBER2 });
  assert.equal(h.state(trial), 'completed:sent');
  assert.equal(h.posts().at(-1).body.content, REPLY);
  assert.equal(h.wire.sent.length, sent + 1);
  assert.equal(h.paused(), null, 'a good call ended the pause, whichever group it was in');
  assert.equal(streak(h), 0);
  assert.deepEqual(h.trials(), ['started', 'resumed']);
  assert.ok(h.logs.some((l) => l.event === 'paid_resumed' && l.reason === 'provider_fail' && l.source === 'provider_ok'));
  assert.equal(h.state(await h.ask()), 'completed:sent', 'everybody is answered again');
  // The streak started again from nothing.
  h.wire.respond = errorAt(529);
  await h.ask();
  await h.ask();
  assert.equal(h.paused(), null, 'two failures pause nothing');
});

test('a failed trial leaves the pause and starts the wait again: one trial per ten minutes, the wait never longer', async () => {
  const h = await stack();
  await h.failThrice();
  for (let round = 1; round <= 3; round += 1) {
    h.advance(PROVIDER_RETRY_MS);
    const sent = h.wire.sent.length;
    const t = await h.ask();
    assert.equal(h.state(t), 'failed:host_error', `round ${round}: the trial went out and failed`);
    assert.equal(h.wire.sent.length, sent + 1);
    assert.equal(h.paused(), 'provider_fail');
    h.advance(PROVIDER_RETRY_MS - 2 * MIN);
    assert.equal(h.state(await h.ask()), 'skipped:paid_paused', 'nobody else before the wait is over again');
    assert.equal(h.wire.sent.length, sent + 1);
  }
  assert.deepEqual(h.trials(), ['started', 'still_paused', 'started', 'still_paused', 'started', 'still_paused']);
  assert.ok(h.logs.filter((l) => l.event === 'paid_trial' && l.state === 'still_paused').every((l) => l.reason === 'provider_fail'));
  assert.equal(h.store.listAlerts().filter((a) => a.kind === 'paid_paused').length, 1, 'one pause, one alert');
});

test('while the trial runs nobody else gets in, in any group or class', async () => {
  const h = await stack({ seam: { decide: async () => decisionOf() } });
  await h.failThrice();
  h.advance(PROVIDER_RETRY_MS);
  const gateOpen = deferred();
  h.wire.respond = async () => {
    await gateOpen.promise;
    return good.anthropic();
  };
  h.nextTurn();
  const trial = await h.send(h.at({ conversationId: GROUP_A, senderId: MEMBER, text: '在吗' }));
  for (let i = 0; i < 200 && h.wire.sent.length < 4; i += 1) await new Promise((r) => { setImmediate(r); });
  assert.equal(h.wire.sent.length, 4, 'the trial is on the wire');
  assert.equal(h.paused(), 'provider_fail', 'the pause stands while it runs');
  const decisions = h.decideCalls.length;
  const others = [
    await h.send(h.at({ conversationId: GROUP_B, senderId: MEMBER2, text: '也在吗' })),
    await h.send(h.event({ conversationId: GROUP_B, senderId: OWNER, text: '可洛，在不在' })),
    await h.send(h.event({ conversationId: GROUP_B, senderId: MEMBER, text: CRISIS })),
  ];
  h.advance(4000);
  for (let i = 0; i < 200 && others.some((e) => !/^(skipped|completed)/.test(h.state(e) ?? '')); i += 1) await new Promise((r) => { setImmediate(r); });
  for (const e of others) assert.equal(h.state(e), 'skipped:paid_paused');
  assert.equal(h.wire.sent.length, 4);
  assert.equal(h.decideCalls.length, decisions, 'and no decision was bought');
  gateOpen.resolve();
  await h.gate.idle();
  assert.equal(h.state(trial), 'completed:sent', 'control: the trial itself was answered');
  assert.equal(h.paused(), null);
});

test('only a real @ or a reply to her is a trial: a name, an ordinary line and the crisis route are refused after the wait too', async () => {
  const h = await stack({ seam: { decide: async () => decisionOf({ crisis: true }) }, over: { qq: { groups: { [GROUP_A]: { interject: true } } } } });
  await h.failThrice();
  h.wire.respond = good.anthropic;
  h.advance(PROVIDER_RETRY_MS);
  const sent = h.wire.sent.length;
  for (const text of ['可洛，在不在', '有人知道这个怎么弄吗，急', CRISIS]) {
    h.nextTurn();
    const e = await h.sendAndFlush(h.event({ conversationId: GROUP_A, text }));
    assert.equal(h.state(e), 'skipped:paid_paused', text);
  }
  assert.equal(h.decideCalls.length, 0, 'no decision is bought as a trial');
  assert.equal(h.wire.sent.length, sent);
  assert.deepEqual(h.trials(), [], 'and none of them used the trial up');
  // A reply to her.
  h.store.addBotRef(h.store.key('REF-1'), h.store.key(GROUP_A), 'some-event');
  h.nextTurn();
  const reply = await h.sendAndFlush(h.event({ conversationId: GROUP_A, text: '那后来呢', refMsgIdx: 'REF-1' }));
  assert.equal(h.state(reply), 'completed:sent', 'control: a reply to her is one');
  assert.equal(h.paused(), null);
});

test('the ledger takes only an addressed reply its caller names as one: nothing else starts a trial or uses it up', async () => {
  const h = await stack();
  await h.failThrice();
  h.advance(PROVIDER_RETRY_MS);
  const base = { tier: 'addressed', category: 'reply', heldMicros: 1000, eventKey: 'T', trial: true };
  for (const over of [{ trial: undefined }, { trial: false }, { category: 'decision' }, { category: 'reply_retry' }, { tier: 'named' }, { tier: 'interject' }, { eventKey: null }]) {
    assert.deepEqual(h.ledger.reserve({ ...base, ...over }), { ok: false, reason: 'paid_paused' }, JSON.stringify(over));
  }
  assert.equal(h.ledger.paidTrialState().lastTrialAt, null);
  assert.equal(h.ledger.reserve(base).trial, true, 'control');
});

// The pause as an older one that ends its wait while something of this turn's was still running.
const longPaused = (h) => {
  const t = h.clock.t;
  h.clock.t = t - 2 * PROVIDER_RETRY_MS;
  h.store.setControl('paid_paused', 'provider_fail', 'ledger');
  h.clock.t = t;
};

test('danger the model saw in a line without an @, judged before the pause, is no trial', async () => {
  let h = null;
  let pause = true;
  h = await stack({ seam: { decide: async () => { if (pause) longPaused(h); return decisionOf({ crisis: true }); } } });
  const e = await h.sendAndFlush(h.event({ conversationId: GROUP_A, text: '可洛，我真的撑不住了' }));
  assert.equal(h.decideCalls.length, 1, 'control: it was judged');
  assert.equal(h.state(e), 'skipped:paid_paused');
  assert.equal(h.wire.sent.length, 0);
  h.store.delControl('paid_paused');
  pause = false;
  h.nextTurn();
  assert.equal(h.state(await h.sendAndFlush(h.event({ conversationId: GROUP_A, text: '可洛，我真的撑不住了' }))), 'completed:sent', 'control: with no pause it is answered');
});

test('a search decided before the pause is dropped by the trial, and a trial whose pause ended meanwhile still claims none', async () => {
  const eff = anthropicEffective();
  eff.search = searchBlock();
  for (const g of Object.values(eff.qq.groups)) g.search = true;
  let h = null;
  let pause = true;
  const searched = [];
  h = makeHarness({
    effective: eff, runtime: 'own', searchClient: { post: async (body) => { searched.push(body); return { kind: 'error', reason: 'http', status: 500 }; } },
    decide: async () => { if (pause) longPaused(h); return decisionOf({ search: { need: true, skipClass: 'none', queries: ['上海 天气'] } }); },
  });
  await h.sendAndFlush(h.at({ text: '上海天气怎么样' }));
  assert.equal(h.decideCalls.length, 1, 'control: the search decision was bought before the pause');
  assert.equal(h.dispatched.at(-1).trial, true);
  assert.equal(h.dispatched.at(-1).search, undefined, 'a plain call: no search and no note about one');
  assert.equal(searched.length, 0);
  pause = false;
  await h.sendAndFlush(h.at({ text: '上海天气怎么样' }));
  assert.equal(searched.length, 1, 'control: the same @ with no pause searches');
  assert.notEqual(h.dispatched.at(-1).search, undefined);
  await h.close();

  let during = () => {};
  const inline = await stack({
    search: true, seam: { readImages: async (list) => { during(); return list.map((i) => ({ from: i.from, status: 'failed' })); } },
    over: { qq: { groups: { [GROUP_A]: { images: true } } } },
  });
  await inline.failThrice();
  inline.advance(PROVIDER_RETRY_MS);
  inline.wire.respond = good.anthropic;
  during = () => { inline.ledger.clearOwnerPause(); };
  const images = [{ url: 'https://gchat.qpic.cn/x', from: 'own' }];
  const t = await inline.ask({ images });
  assert.equal(inline.state(t), 'completed:sent');
  assert.equal('tools' in inline.wire.sent.at(-1), false);
  during = () => {};
  await inline.ask({ images });
  assert.ok(Array.isArray(inline.wire.sent.at(-1).tools), 'control: the next one offers it');
});

test('somebody in danger who @s her may be the trial, as any @', async () => {
  const h = await stack();
  await h.failThrice();
  h.wire.respond = good.anthropic;
  const before = await h.ask({ text: CRISIS });
  assert.equal(h.state(before), 'skipped:paid_paused', 'control: not before the wait');
  h.advance(PROVIDER_RETRY_MS);
  assert.equal(h.state(await h.ask({ text: CRISIS })), 'completed:sent');
});

test('the trial offers no search and claims none; the next @ after recovery does', async () => {
  const h = await stack({ search: true });
  await h.failThrice();
  assert.equal(h.store.peekCounter(searchDayCounter(shanghaiDay(T0))), 0, 'the failed turns gave their searches back');
  assert.ok(h.wire.sent.every((b) => Array.isArray(b.tools)), 'control: a turn before the pause offered the tool');
  h.wire.respond = good.anthropic;
  h.advance(PROVIDER_RETRY_MS);
  const t = await h.ask();
  assert.equal(h.state(t), 'completed:sent');
  assert.equal('tools' in h.wire.sent.at(-1), false);
  assert.deepEqual(statuses(h, t), ['reply:settled'], 'no search row');
  const next = await h.ask();
  assert.equal(h.state(next), 'completed:sent');
  assert.ok(Array.isArray(h.wire.sent.at(-1).tools), 'control: search is offered again');
});

test('the trial may take its connect retry inside the pause; a failed trial\'s hold is back', async () => {
  const h = await stack();
  await h.failThrice();
  h.advance(PROVIDER_RETRY_MS);
  let n = 0;
  h.wire.respond = () => {
    n += 1;
    return n === 1 ? refusedConnect() : good.anthropic();
  };
  const t = await h.ask();
  assert.equal(n, 2, 'the retry went');
  assert.equal(h.state(t), 'completed:sent');
  assert.deepEqual(statuses(h, t).sort(), ['reply:released', 'reply_retry:settled']);
  assert.equal(h.paused(), null);
  // The same check says no for a search call and for any other turn in the same pause.
  await h.failThrice();
  h.advance(PROVIDER_RETRY_MS);
  const deps = { getEffective: () => h.eff.current, store: h.store, ledger: h.ledger };
  const r = h.ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 1000, eventKey: 'T', trial: true });
  assert.equal(r.trial, true);
  assert.equal(retryAllowed(deps, { groupKey: null, eventKey: 'T' }), true, 'control: the trial');
  assert.equal(retryAllowed(deps, { groupKey: null, eventKey: 'U' }), false);
  assert.equal(retryAllowed(deps, { groupKey: null }), false, 'a search call names no turn');
  assert.equal(retryAllowed({ ...deps, ledger: undefined }, { groupKey: null, eventKey: 'T' }), false);
  assert.deepEqual(h.ledger.reserve({ tier: 'addressed', category: 'reply_retry', heldMicros: 1000, eventKey: 'U' }), { ok: false, reason: 'paid_paused' });
  assert.equal(h.ledger.reserve({ tier: 'addressed', category: 'reply_retry', heldMicros: 1000, eventKey: 'T' }).ok, true);
  h.ledger.release(r.id);
});

test('a trial that never got an answer wedges nothing: a /stop, a connection that never opened and one lost on the way each cost one wait', async () => {
  const h = await stack();
  await h.failThrice();
  // An owner's /stop while the request is out.
  h.advance(PROVIDER_RETRY_MS);
  let init = null;
  h.wire.respond = (i) => {
    init = i;
    return new Promise((_, reject) => { i.signal.addEventListener('abort', () => reject(i.signal.reason), { once: true }); });
  };
  h.nextTurn();
  const stopped = await h.send(h.at({ conversationId: GROUP_A, senderId: MEMBER, text: '在吗' }));
  for (let i = 0; i < 200 && init === null; i += 1) await new Promise((r) => { setImmediate(r); });
  await h.send(h.at({ conversationId: GROUP_A, senderId: OWNER, text: '/stop' }));
  await h.gate.idle();
  assert.equal(h.state(stopped), 'failed:aborted');
  assert.equal(h.paused(), 'provider_fail');
  // A connection that never opens, retry included.
  h.advance(PROVIDER_RETRY_MS);
  h.wire.respond = refusedConnect;
  const unsent = await h.ask();
  assert.equal(h.state(unsent), 'skipped:not_sent');
  assert.equal(h.paused(), 'provider_fail');
  // A connection lost after the request left: unknown money, still no usage_missing.
  h.advance(PROVIDER_RETRY_MS);
  h.wire.respond = lostConnection;
  const lost = await h.ask();
  assert.deepEqual(statuses(h, lost), ['reply:unsettled']);
  assert.equal(h.paused(), 'provider_fail');
  // And the next one brings her back, though that row is still unsettled.
  h.advance(PROVIDER_RETRY_MS);
  h.wire.respond = good.anthropic;
  assert.equal(h.state(await h.ask()), 'completed:sent');
  assert.equal(h.paused(), null, 'lifted, and not turned into usage_missing');
  assert.equal(h.ledger.spent().unsettled, 2, 'the /stop and the lost connection stay counted');
  assert.deepEqual(h.trials(), ['started', 'still_paused', 'started', 'still_paused', 'started', 'still_paused', 'started', 'resumed']);
});

test('a trial refused after its pictures were read gives its hold back; the pause stays and the next trial comes', async () => {
  const images = [{ url: 'https://gchat.qpic.cn/x', from: 'own' }];
  let during = () => {};
  const h = await stack({
    seam: { readImages: async (list) => { during(); return list.map((i) => ({ from: i.from, status: 'failed' })); } },
    over: { qq: { groups: { [GROUP_A]: { images: true } } } },
  });
  await h.failThrice();
  h.wire.respond = good.anthropic;
  h.advance(PROVIDER_RETRY_MS);
  const sent = h.wire.sent.length;
  during = () => h.store.setControl(`group_paused:${h.store.key(GROUP_A)}`, '1', 'test');
  const t = await h.ask({ images });
  assert.equal(h.state(t), 'paused:paused');
  assert.deepEqual(statuses(h, t), ['reply:released']);
  assert.equal(h.wire.sent.length, sent);
  h.store.delControl(`group_paused:${h.store.key(GROUP_A)}`);
  // Read again after the pictures, the pause lets the trial itself pass.
  during = () => {};
  h.advance(PROVIDER_RETRY_MS);
  assert.equal(h.state(await h.ask({ images })), 'completed:sent');
  assert.equal(h.paused(), null);
});

test('a restart while a trial runs: the pause and its clock are in the store, and the next process waits, then tries', async () => {
  const h = await stack();
  await h.failThrice();
  h.advance(PROVIDER_RETRY_MS);
  const at = h.now();
  const t = h.ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 1000, eventKey: 'T', trial: true });
  assert.equal(t.trial, true);
  const clock = { t: at + MIN };
  const store = openStore(h.file, { runGen: 'next', now: () => clock.t });
  const ledger = createLedger({ store, getEffective: () => h.eff.current, fetch: null, getKey: () => null, now: () => clock.t });
  store.recoverOnStart(clock.t);
  const tryOne = (eventKey) => ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 1000, eventKey, trial: true });
  assert.equal(ledger.paidTrial('T'), false, 'the trial ended with its process');
  assert.deepEqual(ledger.reserve({ tier: 'addressed', category: 'reply_retry', heldMicros: 1000, eventKey: 'T' }), { ok: false, reason: 'paid_paused' });
  assert.deepEqual(tryOne('A'), { ok: false, reason: 'paid_paused' }, 'the wait runs from the trial, across the restart');
  assert.deepEqual(ledger.paidTrialState(), { nextAt: at + PROVIDER_RETRY_MS, lastTrialAt: at, blocked: null, unsettled: 1 });
  clock.t = at + PROVIDER_RETRY_MS;
  assert.equal(tryOne('A').trial, true);
  assert.deepEqual(tryOne('B'), { ok: false, reason: 'paid_paused' }, 'one, not two');
  ledger.noteProviderOk();
  assert.equal(store.getControl('paid_paused'), null);
  store.close();
});

test('the budget line and the other pauses still win; none of them starts a trial', async () => {
  const h = await stack();
  await h.failThrice();
  h.wire.respond = good.anthropic;
  h.advance(PROVIDER_RETRY_MS);
  const sent = h.wire.sent.length;
  const since = h.store.controlUpdatedAt('paid_paused');
  const line = h.eff.current.budget.addressedUsd;
  h.eff.current.budget.addressedUsd = 0;
  assert.equal(h.state(await h.ask()), 'skipped:paid_paused', 'the day is used up: as everybody under the pause');
  h.eff.current.budget.addressedUsd = line;
  h.store.setControl(hardCapPauseKey('anthropic'), 'hard_cap', 'test');
  assert.equal(h.state(await h.ask()), 'skipped:paid_paused');
  h.store.delControl(hardCapPauseKey('anthropic'));
  assert.equal(h.store.controlUpdatedAt('paid_paused'), since, 'the clock was left alone');
  for (const reason of [...PROVIDER_PAUSES, 'usage_missing', 'crash_unsettled', 'usage_unavailable']) {
    h.store.setControl('paid_paused', reason, 'test');
    h.advance(PROVIDER_RETRY_MS * 3);
    assert.equal(h.state(await h.ask()), 'skipped:paid_paused', reason);
    h.ledger.noteProviderOk();
    assert.equal(h.paused(), reason, 'a good call that was already running lifts only provider_fail');
    assert.equal(h.ledger.paidTrialState(), null, reason);
  }
  assert.equal(h.wire.sent.length, sent);
  h.store.setControl('paid_paused', 'provider_fail', 'test');
  h.advance(PROVIDER_RETRY_MS);
  assert.equal(h.state(await h.ask()), 'completed:sent', 'control: provider_fail, with room and an attested cap');
});

test('a trial that meets a limit leaves that pause in place of provider_fail, and no trial follows', async () => {
  const h = await stack();
  await h.failThrice();
  h.advance(PROVIDER_RETRY_MS);
  h.wire.respond = errorAt(402, 'billing_error');
  const t = await h.ask();
  assert.equal(h.posts().at(-1).body.content, LINES.quotaOut);
  assert.equal(h.paused(), 'anthropic_credits');
  assert.deepEqual(statuses(h, t), ['reply:released'], 'turned away: nothing left to accept later');
  assert.deepEqual(h.logs.filter((l) => l.event === 'paid_trial').at(-1).reason, 'anthropic_credits');
  h.advance(PROVIDER_RETRY_MS * 2);
  h.wire.respond = good.anthropic;
  assert.equal(h.state(await h.ask()), 'skipped:paid_paused');
  assert.deepEqual(h.ledger.clearOwnerPause(), { cleared: true, reason: 'anthropic_credits' });
  assert.equal(h.paused(), null, 'and clearing it lands on nothing else');
});

test('OpenRouter is as it was: no trial after any wait, and a good call does not lift its pause', async () => {
  const h = await stack({ kind: 'openrouter' });
  await h.failThrice(() => json({ error: { code: 529, message: 'x' } }, 529));
  h.wire.respond = good.openrouter;
  const sent = h.wire.sent.length;
  h.advance(PROVIDER_RETRY_MS * 6);
  assert.equal(h.state(await h.ask()), 'skipped:paid_paused');
  assert.equal(h.wire.sent.length, sent);
  h.ledger.noteProviderOk();
  assert.equal(h.paused(), 'provider_fail');
  assert.equal(h.ledger.paidTrialState(), null);
  h.store.delControl('paid_paused');
  assert.equal(h.state(await h.ask()), 'completed:sent', 'control');
});

test('the owner clears it at once, as before: one more failure pauses again, and the clock starts from there', async () => {
  const h = await stack();
  await h.failThrice();
  assert.deepEqual(h.ledger.clearOwnerPause(), { cleared: true, reason: 'provider_fail' });
  assert.equal(h.paused(), null, 'three 529s left nothing unsettled, so it is not usage_missing');
  const failed = await h.ask();
  assert.equal(h.state(failed), 'failed:host_error');
  assert.equal(h.paused(), 'provider_fail');
  assert.equal(h.ledger.paidTrial(h.store.key(failed.messageId)), false);
  assert.deepEqual(h.ledger.paidTrialState(), { nextAt: h.store.controlUpdatedAt('paid_paused') + PROVIDER_RETRY_MS, lastTrialAt: null, blocked: null, unsettled: 0 });
});

test('a pause taken again is nobody\'s trial, not even the one that ran before it', async () => {
  const h = await stack();
  await h.failThrice();
  h.advance(PROVIDER_RETRY_MS);
  assert.equal(h.ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 1000, eventKey: 'T', trial: true }).trial, true);
  assert.equal(h.ledger.paidTrial('T'), true, 'control');
  h.ledger.clearOwnerPause();
  assert.equal(h.ledger.paidTrial('T'), false, 'no pause, no trial');
  h.advance(MIN);
  h.ledger.noteProviderError({ httpStatus: 529 });
  h.store.setControl('paid_paused', 'provider_fail', 'ledger');
  assert.equal(h.ledger.paidTrial('T'), false);
});

test('a hold whose event is gone rolls the trial back with it: the next @ still has it', async () => {
  const h = await stack();
  await h.failThrice();
  h.advance(PROVIDER_RETRY_MS);
  const since = h.store.controlUpdatedAt('paid_paused');
  assert.throws(() => h.store.tx(() => {
    assert.equal(h.ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 1000, eventKey: 'T', trial: true }).trial, true);
    throw new Error('gone');
  }), /gone/);
  assert.equal(h.store.controlUpdatedAt('paid_paused'), since);
  assert.equal(h.ledger.paidTrial('T'), false);
  h.wire.respond = good.anthropic;
  assert.equal(h.state(await h.ask()), 'completed:sent');
});

// ---- an explicit error costs nothing (R3) ----

test('an error status with no usage settles at nothing on direct Anthropic; 408, 502, 504, a lost connection and an error in a 200 keep the hold', async () => {
  const cases = [
    ...[400, 401, 404, 413, 422, 429, 500, 503, 529].map((s) => [String(s), errorAt(s, 'api_error'), 'released']),
    ...[408, 502, 504].map((s) => [String(s), errorAt(s, 'api_error'), 'unsettled']),
    ['a lost connection', lostConnection, 'unsettled'],
    ['an error in a 200', errorAt(200, 'api_error'), 'unsettled'],
    ['a 200 with a body that cannot be read', () => new Response('<html>', { status: 200 }), 'unsettled'],
    ['a 500 with a body that cannot be read', () => new Response('<html>', { status: 500 }), 'released'],
    ['a 529 whose body was lost', () => ({ ok: false, status: 529, text: async () => { throw new TypeError('terminated'); } }), 'unsettled'],
  ];
  for (const [name, respond, want] of cases) {
    const h = await stack({ search: true });
    h.wire.respond = respond;
    const e = await h.ask();
    assert.equal(h.state(e), 'failed:host_error', name);
    assert.deepEqual([...new Set(h.reservations(e).map((r) => r.status))], [want], name);
    assert.equal(h.reservations(e).length, 3, `${name}: the reply and two searches`);
    assert.equal(h.store.peekCounter(searchDayCounter(shanghaiDay(T0))), want === 'released' ? 0 : 2, name);
    assert.equal(h.ledger.spent().localMicros === 0, want === 'released', name);
    assert.equal(streak(h), 1, `${name}: still a failure of the provider's`);
    assert.equal(h.logs.some((l) => l.event === 'settle_http_error'), want === 'released', name);
  }
});

test('an error that does report usage settles at that usage', async () => {
  const h = await stack();
  h.wire.respond = () => json({ type: 'error', error: { type: 'api_error', message: 'x' }, model: 'claude-opus-5-5', usage: { input_tokens: 1000, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, inference_geo: 'global', speed: 'standard' } }, 500);
  const e = await h.ask();
  const [r] = h.reservations(e);
  assert.equal(r.status, 'settled');
  assert.ok(r.actual_micros > 0);
});

test('on OpenRouter the same error keeps its hold for the Key to settle', async () => {
  const h = await stack({ kind: 'openrouter' });
  h.wire.respond = () => json({ error: { code: 529, message: 'x' } }, 529);
  assert.deepEqual(statuses(h, await h.ask()), ['reply:unsettled']);
});

test('after a connect retry the error of the retry settles the retry\'s hold, and the first is back as before', async () => {
  const h = await stack();
  let n = 0;
  h.wire.respond = () => {
    n += 1;
    return n === 1 ? refusedConnect() : errorAt(529)();
  };
  assert.deepEqual(statuses(h, await h.ask()).sort(), ['reply:released', 'reply_retry:released']);
  assert.equal(n, 2);
});

test('what would keep the next @ from being a trial is named, and is what the ledger does', async () => {
  const h = await stack();
  await h.failThrice(lostConnection);
  h.advance(PROVIDER_RETRY_MS);
  const eff = h.eff.current;
  // On a throwaway: a trial that begins rewrites the clock.
  const wouldTry = () => {
    let r;
    try {
      h.store.tx(() => {
        r = h.ledger.reserve({ tier: 'addressed', category: 'reply', heldMicros: 1000, eventKey: 'T', trial: true });
        throw new Error('undo');
      });
    } catch { /* undone */ }
    return r.ok;
  };
  const state = () => [h.ledger.paidTrialState().blocked, wouldTry()];
  assert.deepEqual(state(), [null, true], 'positive control');
  assert.equal(h.ledger.paidTrialState().unsettled, 3, 'three lost connections: three rows nobody settles');
  // The day's line, by the figure the reservation reads: another turn still running fills nothing.
  const line = eff.budget.addressedUsd;
  eff.budget.addressedUsd = h.ledger.spent().effectiveMicros / 1e6;
  assert.deepEqual(state(), ['budget', false]);
  eff.budget.addressedUsd += 0.01;
  assert.equal(h.store.q("INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, status, event_key, run_gen, created_at) VALUES ('run', ?, 'x', 'addressed', 'reply', 900000, 'held', 'other', 'g', ?)").run(shanghaiDay(h.now()), h.now()).changes, 1);
  assert.deepEqual(state(), [null, true]);
  eff.budget.addressedUsd = line;
  h.store.setControl(hardCapPauseKey('anthropic'), 'hard_cap', 'test');
  assert.deepEqual(state(), ['hard_cap', false]);
  h.store.delControl(hardCapPauseKey('anthropic'));
  // These two the gate stops before the ledger is asked.
  h.store.setControl('global_paused', 'true', 'test');
  assert.equal(h.ledger.paidTrialState().blocked, 'paused');
  h.store.delControl('global_paused');
  eff.mode = 'dry-run';
  assert.equal(h.ledger.paidTrialState().blocked, 'mode');
  eff.mode = 'live';
  assert.deepEqual(state(), [null, true], 'control: each of them was the reason');
  // The two commands in the order status names them end it. The other way round leaves usage_missing between them.
  h.ledger.acceptUnsettled('test');
  assert.deepEqual([h.paused(), h.ledger.paidTrialState().unsettled], ['provider_fail', 0], 'an owner who stops here still has the pause that ends by itself');
  h.ledger.clearOwnerPause();
  assert.equal(h.paused(), null);
});

test('a clock that was ahead when the pause began and was then set back does not put the trial off', async () => {
  const h = await stack();
  const right = h.clock.t;
  h.clock.t = right + 30 * 24 * 60 * MIN;
  h.store.setControl('paid_paused', 'provider_fail', 'ledger');
  h.clock.t = right;
  assert.equal(h.ledger.paidTrialState().nextAt, right, 'status names no time a month away');
  h.wire.respond = errorAt(529);
  assert.equal(h.state(await h.ask()), 'failed:host_error', 'the trial went out');
  assert.equal(h.state(await h.ask()), 'skipped:paid_paused', 'control: one, and the wait counts from it');
  h.advance(PROVIDER_RETRY_MS);
  h.wire.respond = good.anthropic;
  assert.equal(h.state(await h.ask()), 'completed:sent');
});

test('what the owner reads: when she tries next, when she last tried, and nothing for any other pause', () => {
  const at = Date.UTC(2026, 11, 25, 4, 0, 0);
  const free = { blocked: null, unsettled: 0 };
  const first = paidTrialLine({ ...free, nextAt: at + 4 * MIN, lastTrialAt: null }, at);
  assert.match(first, /^付费暂停 provider_fail：主模型连续失败。她会自己再试：2026-12-25 12:04:00 起，/);
  assert.match(first, /不想等就 clo budget clear-pause。$/);
  assert.doesNotMatch(first, /上一次/);
  assert.match(paidTrialLine({ ...free, nextAt: at - 1, lastTrialAt: at - 11 * MIN }, at), /上一次试在 2026-12-25 11:49:00 开始，到现在还没有恢复。她会自己再试：现在起，/);
  assert.equal(paidTrialLine(null, at), null);
  // With rows nobody settles, clearing alone leaves a pause that never ends by itself: the rows first.
  const next = { nextAt: at - 1, lastTrialAt: null };
  assert.match(paidTrialLine({ ...next, blocked: null, unsettled: 3 }, at), /不想等就先 clo budget accept-unsettled，再 clo budget clear-pause（有 3 笔没收到用量/);
  assert.match(paidTrialLine({ ...next, blocked: 'mode', unsettled: 3 }, at), /先 clo budget accept-unsettled，再 clo budget clear-pause，再 clo mode live/);
  for (const [blocked, why] of [['mode', /现在是 dry-run/], ['paused', /全局暂停.*clo resume/], ['hard_cap', /硬上限/], ['budget', /今天的额度也用完了.*额度恢复之前/]]) {
    const said = paidTrialLine({ ...next, blocked, unsettled: 0 }, at);
    assert.match(said, why);
    assert.doesNotMatch(said, /现在起|会放过去试一次/, `${blocked}: no promise`);
  }
});
