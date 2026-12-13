// G4 and design section 5.4. Admin rights are checked by stable ID, separately from chat rights.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commandRoute, forwardAck, listedCommand, parseCommand } from '../../src/clo-plugin/lib/core/commands.js';
import { deferred, makeEffective, makeHarness, MEMBER, OWNER, USAGE } from '../fixtures/inbound.mjs';

const cmd = (h, text, senderId = OWNER) => h.event({ text, senderId, isRealAt: true });

test('parseCommand: prefix after normalize, names, args, standalone', () => {
  assert.equal(parseCommand('你好'), null);
  assert.equal(parseCommand('帮我 /reset 一下'), null);
  assert.equal(parseCommand(''), null);
  assert.equal(parseCommand(null), null);
  assert.equal(parseCommand('stop'), null);
  assert.equal(parseCommand('停止'), null);
  assert.deepEqual(parseCommand('/status'), { name: 'status', args: [], standalone: true });
  assert.deepEqual(parseCommand('／STATUS'), { name: 'status', args: [], standalone: true });
  assert.deepEqual(parseCommand('​/new'), { name: 'new', args: [], standalone: true });
  assert.deepEqual(parseCommand(' /clo　pause  all'), { name: 'clo', args: ['pause', 'all'], standalone: false });
  assert.deepEqual(parseCommand('/reset now'), { name: 'reset', args: ['now'], standalone: false });
  assert.deepEqual(parseCommand('/model x'), { name: 'other', args: ['x'], standalone: false });
  assert.equal(parseCommand('/').name, 'other');
  assert.equal(parseCommand('/ status').name, 'other');
  assert.equal(parseCommand('/new@bot').name, 'other');
});

test('commandRoute: only the listed shapes do anything', () => {
  const route = (t) => commandRoute(parseCommand(t));
  for (const t of ['/status', '/clo status', '/clo pause', '/clo pause all', '/clo resume', '/clo resume all', '/clo resume interject', '/CLO PAUSE']) assert.equal(route(t), 'local', t);
  for (const t of ['/new', '/reset', '/stop']) assert.equal(route(t), 'forward', t);
  for (const t of ['/new x', '/reset x', '/stop x', '/status x', '/clo', '/clo model set x', '/clo status x', '/clo pause foo', '/clo pause all x', '/clo resume foo', '/model', '/think', '/help']) assert.equal(route(t), 'unknown', t);
});

test('a non-owner running a listed command is ignored: no effect, no reply, not buffered; their other slash text is ordinary text', async () => {
  const h = makeHarness();
  const texts = ['/status', '/clo status', '/clo pause', '/clo pause all', '/clo resume interject', '/new', '/reset', '/stop', '／clo pause', '​/clo pause'];
  const before = h.control();
  for (const t of texts) {
    const e = await h.send(cmd(h, t, MEMBER));
    assert.equal(h.state(e), 'ignored:cmd_non_owner', t);
  }
  await h.gate.idle();
  assert.deepEqual(h.control().filter((c) => c.key !== 'last_event_at'), before.filter((c) => c.key !== 'last_event_at'));
  assert.equal(h.dispatched.length, 0);
  assert.equal(h.exit.acks.length, 0);

  const ok = await h.sendAndFlush(h.at({ text: '现在问问题' }));
  assert.equal(h.state(ok), 'completed:sent', 'positive control: not paused');
  assert.deepEqual(h.dispatched[0].history, [], 'none of the commands entered context');
  // Only a listed command is a command. Any other slash text is what the member said, and an @ with it is answered.
  for (const t of ['/help', '/model x']) {
    const n = h.dispatched.length;
    const e = await h.sendAndFlush(cmd(h, t, MEMBER));
    assert.equal(h.row(e).cls, 'at', t);
    assert.equal(h.dispatched.length, n + 1, t);
    assert.equal(h.dispatched.at(-1).text, t);
    assert.equal(h.dispatched.at(-1).authorizedCommand, null, t);
  }
  assert.equal(h.exit.acks.length, 0);
  await h.close();
});

test('a non-owner can still chat', async () => {
  const h = makeHarness();
  await h.sendAndFlush(h.at({ senderId: MEMBER }));
  assert.equal(h.dispatched.length, 1);
  assert.equal(h.dispatched[0].authorizedCommand, null);
  await h.close();
});

test('owner /status and /clo status: fixed one line, local only, no figures', async () => {
  const h = makeHarness();
  for (const t of ['/status', '/clo status']) {
    const e = await h.send(cmd(h, t));
    assert.equal(h.state(e), 'completed:cmd_owner');
  }
  assert.equal(h.dispatched.length, 0, 'never reaches the model');
  assert.equal(h.exit.acks.length, 2);
  for (const { ackText } of h.exit.acks) {
    assert.equal(ackText, '模式：正常运行。本群：未暂停。');
    assert.doesNotMatch(ackText, /\d|\$|token|agent:|session|opus|haiku|usd/i);
    assert.equal(h.policy.check(ackText).hit, false);
  }
  await h.close();
});

test('every fixed ack passes the content rules', () => {
  const h = makeHarness();
  for (const c of ['/new', '/reset', '/stop']) {
    assert.ok(forwardAck(c));
    assert.equal(h.policy.check(forwardAck(c)).hit, false);
  }
  return h.close();
});

test('pause and resume: this group, then everything, and an owner can always resume', async () => {
  const h = makeHarness();
  await h.send(cmd(h, '/clo pause'));
  assert.equal(h.exit.acks.at(-1).ackText, '本群已暂停。');
  const blocked = await h.sendAndFlush(h.at());
  assert.equal(h.state(blocked), 'paused:paused');
  assert.equal(h.dispatched.length, 0);
  assert.equal(h.exit.fixed.length, 0, 'a pause sends no fixed line');

  await h.send(cmd(h, '/status'));
  assert.equal(h.exit.acks.at(-1).ackText, '模式：正常运行。本群：已暂停。');

  await h.send(cmd(h, '/clo resume'));
  assert.equal(h.exit.acks.at(-1).ackText, '本群已恢复。');
  await h.sendAndFlush(h.at());
  assert.equal(h.dispatched.length, 1);

  await h.send(cmd(h, '/clo pause all'));
  assert.equal(h.store.pauseState('anything').global, true);
  const blocked2 = await h.sendAndFlush(h.at());
  assert.equal(h.state(blocked2), 'paused:paused');
  await h.send(cmd(h, '/clo resume all'));
  assert.equal(h.store.pauseState('anything').global, false);
  await h.sendAndFlush(h.at());
  assert.equal(h.dispatched.length, 2);
  await h.close();
});

test('/clo resume interject clears the latch and nothing else', async () => {
  const h = makeHarness();
  h.store.setControl('interject_paused', '1', 'test');
  await h.send(cmd(h, '/clo pause'));
  await h.send(cmd(h, '/clo resume interject'));
  assert.equal(h.store.getControl('interject_paused'), null);
  assert.equal(h.exit.acks.at(-1).ackText, '已恢复插话。');
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'paused:paused', 'the group pause is still on');
  await h.close();
});

test('an owner\'s slash text that is not a listed command is ordinary text: no effect, no ack, answered like any @', async () => {
  const h = makeHarness({ effective: makeEffective({ limits: { perSenderAddressedPerHour: 100 } }) });
  let last;
  for (const t of ['/clo model set x', '/clo', '/clo pause foo', '/new now', '/reset me', '/stop it', '/status x', '/model x', '/think hard', '/help']) {
    const n = h.dispatched.length;
    last = await h.sendAndFlush(cmd(h, t));
    assert.equal(h.row(last).cls, 'at', t);
    assert.equal(h.state(last), 'completed:sent', t);
    assert.equal(h.dispatched.length, n + 1, t);
    assert.equal(h.dispatched.at(-1).text, t);
    assert.equal(h.dispatched.at(-1).authorizedCommand, null, t);
  }
  assert.equal(h.exit.acks.length, 0);
  assert.equal(h.exit.finished.every((f) => f.aborted === false), true, 'nothing was stopped');
  const pauseKey = `group_paused:${h.row(last).group_key}`;
  assert.equal(h.store.getControl(pauseKey), null, 'and nothing was paused');
  assert.equal(h.control().some((c) => c.key.startsWith('owner_stop:')), false);
  // Positive control: the listed form of the same words does take effect.
  await h.send(cmd(h, '/clo pause'));
  assert.equal(h.store.getControl(pauseKey), '1');
  await h.close();
});

test('/new and /reset never leave the gate: no turn, no hold, the fixed ack, and the group\'s lines are cleared', async () => {
  const h = makeHarness();
  await h.sendAndFlush(h.at({ text: '第一个问题', senderId: MEMBER }));
  await h.sendAndFlush(h.at({ text: '第二个问题', senderId: MEMBER }));
  assert.ok(h.dispatched.at(-1).history.length > 0, 'positive control: the second turn carries the first as history');
  for (const [t, ack] of [['/new', '已开始新的对话。'], ['/reset', '已重置本群对话。']]) {
    const n = h.dispatched.length;
    const e = await h.send(cmd(h, t));
    assert.equal(h.state(e), 'completed:cmd_owner', t);
    assert.equal(h.row(e).cls, 'command');
    assert.equal(h.dispatched.length, n, `${t}: no model turn`);
    assert.equal(h.exit.acks.at(-1).ackText, ack);
    assert.equal(h.reservations(e).length, 0, `${t}: nothing held or spent`);
    await h.sendAndFlush(h.at({ text: '清空之后的问题', senderId: MEMBER }));
    assert.deepEqual(h.dispatched.at(-1).history, [], `${t}: the lines from before are gone`);
  }
  await h.close();
});

test('/stop bypasses the queue and aborts the in-flight turn, which sends no fixed line', async () => {
  const hold = deferred();
  const signals = [];
  const h = makeHarness({
    dispatch: async (turn, opts) => {
      signals.push(opts.signal);
      await hold.promise;
      return { started: true, hostError: false, aborted: false, usage: USAGE };
    },
  });
  const talk = await h.send(h.at({ text: '讲个长故事' }));
  const queued = await h.send(h.at({ text: '排队的问题' }));
  await new Promise((r) => setImmediate(r));
  assert.equal(h.dispatched.length, 1);
  assert.equal(h.state(queued), 'queued');
  assert.equal(signals[0].aborted, false, 'positive control: running, not yet aborted');

  const stop = await h.send(cmd(h, '/stop'));
  assert.equal(h.state(stop), 'completed:cmd_owner', 'it ran while the lane was busy');
  assert.equal(signals[0].aborted, true, 'and aborted the running call');
  assert.equal(h.dispatched.length, 1, '/stop itself is no model turn');
  assert.equal(h.exit.acks.at(-1).ackText, '已停止当前回复。');

  hold.resolve();
  await h.gate.idle();
  assert.equal(h.state(talk), 'failed:aborted');
  assert.equal(h.exit.fixed.length, 0);
  assert.equal(h.exit.finished[0].aborted, true, 'the exit was told');
  assert.equal(h.reservations(talk)[0].status, 'settled', 'the money was still spent');
  assert.equal(h.state(queued), 'skipped:owner_stop', 'older than the stop: see fix2-stop.test.mjs');
  assert.equal(h.dispatched.length, 1);
  await h.close();
});

test('a /stop arriving while the reply is being sent does not relabel it', async () => {
  const posting = deferred();
  const h = makeHarness();
  const realFinish = h.exit.finishTurn;
  let calls = 0;
  h.exit.finishTurn = async (id, flags) => {
    calls += 1;
    if (calls === 1) await posting.promise;
    return realFinish(id, flags);
  };
  const e = await h.send(h.at());
  await new Promise((r) => setImmediate(r));
  await h.send(cmd(h, '/stop'));
  posting.resolve();
  await h.gate.idle();
  assert.equal(h.state(e), 'completed:sent');
  await h.close();
});

test('dry-run: every listed owner command is would_cmd, with no effect and nothing sent', async () => {
  const h = makeHarness({ effective: makeEffective({ mode: 'dry-run' }) });
  for (const t of ['/status', '/clo pause', '/new', '/stop']) {
    const e = await h.send(cmd(h, t));
    assert.equal(h.state(e), 'dry_run:would_cmd', t);
  }
  assert.equal(h.state(await h.send(cmd(h, '/help'))), 'dry_run:would_at', 'slash text that is no listed command is an @ like any other');
  assert.equal(h.control().some((c) => c.key.startsWith('owner_stop:') || c.key.startsWith('group_paused:')), false);
  const member = await h.send(cmd(h, '/clo pause', MEMBER));
  assert.equal(h.state(member), 'ignored:cmd_non_owner');
  assert.equal(h.store.getControl(`group_paused:${h.row(member).group_key}`), null);
  assert.equal(h.dispatched.length, 0);
  assert.equal(h.exit.acks.length, 0);
  await h.close();
});

test('mid-text commands and bare stop words are plain text, from anyone', async () => {
  const h = makeHarness();
  for (const senderId of [MEMBER, OWNER]) {
    for (const text of ['帮我 /reset 一下', '用 /model 换一下', '/think 不是这样 这句不是命令'.slice(7), 'stop', '停止']) {
      await h.sendAndFlush(h.at({ text, senderId }));
      const t = h.dispatched.at(-1);
      assert.equal(t.cls, 'at', text);
      assert.equal(t.authorizedCommand, null, text);
    }
  }
  assert.equal(h.exit.finished.every((f) => f.aborted === false), true);
  await h.close();
});

test('the owner check is exact case', async () => {
  const h = makeHarness();
  const e = await h.send(cmd(h, '/clo pause', OWNER.toLowerCase()));
  assert.equal(h.state(e), 'ignored:cmd_non_owner');
  await h.close();
});

test('a command with no exit attached fails closed before any effect', async () => {
  const h = makeHarness({ attach: false });
  const e = await h.send(cmd(h, '/clo pause'));
  assert.equal(h.state(e), 'failed:exit_refused');
  assert.equal(h.store.getControl(`group_paused:${h.row(e).group_key}`), null);
  await h.close();
});

// ---- slash text that is not shaped like a command ----

const CRISIS = '我真的不想活了';
const PLAIN_SLASH = ['/(ㄒoㄒ)/~~ 我不开心', '/usr/bin 是什么', '/usr/bin', '/开始 帮我看看', '/ status', '/', '//注释 是什么', '/stop了', '/stop!', '/new。', '/new,你好', '/think高 你好', '/1 是什么'];
const SHAPED = ['/help', '/x', '/foo bar', '/usr 是什么', '/new@bot', '/help@bot 你好', '/think:high 你好', '/model x', '/think high 你好', '/a-b_c1', '/NEW 你好'];

test('slash text whose first word is not shaped like a command is plain text, from a member and from an owner', async () => {
  const h = makeHarness({ effective: makeEffective({ limits: { perSenderAddressedPerHour: 100 } }) });
  for (const senderId of [MEMBER, OWNER]) {
    for (const text of PLAIN_SLASH) {
      const n = h.dispatched.length;
      const e = await h.sendAndFlush(h.at({ text, senderId }));
      assert.equal(h.dispatched.length, n + 1, text);
      const t = h.dispatched.at(-1);
      assert.equal(t.cls, 'at', text);
      assert.equal(t.authorizedCommand, null, text);
      assert.equal(t.text, text);
      assert.equal(h.row(e).cls, 'at', text);
    }
  }
  assert.equal(h.exit.finished.every((f) => f.aborted === false), true, 'and it stops nothing');
  await h.close();
});

test('a first word shaped like a command but not listed is plain text too, from a member and from an owner', async () => {
  const h = makeHarness({ effective: makeEffective({ limits: { perSenderAddressedPerHour: 100 } }) });
  for (const senderId of [MEMBER, OWNER]) {
    for (const text of SHAPED) {
      const n = h.dispatched.length;
      const e = await h.sendAndFlush(cmd(h, text, senderId));
      assert.equal(h.dispatched.length, n + 1, text);
      assert.equal(h.dispatched.at(-1).cls, 'at', text);
      assert.equal(h.dispatched.at(-1).authorizedCommand, null, text);
      assert.equal(h.dispatched.at(-1).text, text);
      assert.equal(h.row(e).cls, 'at', text);
    }
  }
  assert.equal(h.exit.acks.length, 0);
  assert.equal(h.exit.finished.every((f) => f.aborted === false), true, 'and it stops nothing');
  await h.close();
});

test('the forms that hide a listed command from the eye still count as commands', async () => {
  const h = makeHarness();
  for (const text of ['\uff0fclo pause', '\u200b/clo pause', ' /status', '/\u00adstop', '\uff0fSTOP']) {
    assert.equal(h.state(await h.send(cmd(h, text, MEMBER))), 'ignored:cmd_non_owner', JSON.stringify(text));
  }
  assert.equal(h.dispatched.length, 0);
  const owner = await h.send(cmd(h, '\u200b\uff0fclo pause'));
  assert.equal(h.state(owner), 'completed:cmd_owner', 'positive control: from the owner the hidden form takes effect');
  assert.equal(h.store.getControl(`group_paused:${h.row(owner).group_key}`), '1');
  await h.close();
});

test('plain slash text that is not addressed goes the ordinary way, and is no command row', async () => {
  const h = makeHarness();
  const e = await h.sendAndFlush(h.event({ text: '/usr/bin 是什么东西' }));
  assert.equal(h.decideCalls.length, 1);
  assert.equal(h.decideCalls[0].trigger, 'ordinary');
  assert.equal(h.row(e).cls, 'interject');
  await h.close();
});

test('danger words after a slash word are never a command, whoever says them and whatever the word', async () => {
  const h = makeHarness({ effective: makeEffective({ limits: { perSenderAddressedPerHour: 100 } }) });
  for (const senderId of [MEMBER, OWNER]) {
    for (const text of [`/(ㄒoㄒ)/~~ ${CRISIS}`, `/help ${CRISIS}`, `/think high ${CRISIS}`, `/stop ${CRISIS}`, `/clo pause ${CRISIS}`]) {
      const n = h.dispatched.length;
      await h.sendAndFlush(h.at({ text, senderId }));
      assert.equal(h.dispatched.length, n + 1, text);
      assert.equal(h.dispatched.at(-1).authorizedCommand, null, text);
      assert.equal(h.dispatched.at(-1).cls, 'at', text);
    }
  }
  assert.equal(h.store.getControl(`group_paused:${h.store.key(h.dispatched[0].groupId)}`), null);
  assert.equal(h.exit.finished.every((f) => f.aborted === false), true);
  await h.close();
});

test('positive control: the same words of danger with no slash, and the owner\'s real commands, are untouched', async () => {
  const h = makeHarness();
  await h.sendAndFlush(h.at({ text: CRISIS }));
  assert.equal(h.dispatched.at(-1).text, CRISIS);
  const stop = await h.send(cmd(h, '/stop'));
  await h.gate.idle();
  assert.equal(h.state(stop), 'completed:cmd_owner');
  assert.equal(h.exit.acks.at(-1).ackText, forwardAck('/stop'));
  assert.equal(h.dispatched.length, 1, 'the command itself is no model turn');
  await h.close();
});

test('listedCommand: only the listed shapes are commands', () => {
  for (const t of ['/status', '/clo status', '/clo pause all', '/clo resume interject', '/new', '/reset', '/stop', '／STOP', '​/new']) assert.ok(listedCommand(t), t);
  for (const t of ['/think 一下', '/help', '/model x', '/stop now', '/new x', '/clo', '/clo pause foo', '/new@bot', '/', '你好', '']) assert.equal(listedCommand(t), null, t);
});
