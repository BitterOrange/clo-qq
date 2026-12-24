// The once-a-day usage warning (owner's decision, 2026-12-24): when today's usage has reached budget.warnAtPercent of
// the line it is compared with, the next answer she sends in each group ends with one fixed line, once a group a
// Shanghai day. It rides on a passive reply she is sending anyway and is never a message of its own.
// The real gate, ledger and exit over a mock QQ (seamStack), the exit alone where a case cannot be reached through the
// gate, and the console. Offline: no key, no network beyond the loopback mock. In the fixture today's @ line is
// 2,500,000 micro-USD and one answer costs 10,000.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import '../harness/net-guard.mjs';
import { ALERT_TEXT, SEND_REASONS } from '../../src/cli/reasons.mjs';
import { usageWarnLine } from '../../src/cli/status.mjs';
import { stepOf } from '../../src/cli/why.mjs';
import { createExit } from '../../src/clo-plugin/lib/channels/qq/exit.js';
import { removeUrls } from '../../src/clo-plugin/lib/channels/qq/text.js';
import { noticePendingAck } from '../../src/clo-plugin/lib/core/commands.js';
import { buildEffective, USAGE_WARN_PERCENT_DEFAULT, validateBusinessConfig } from '../../src/clo-plugin/lib/core/config.js';
import { FIXED_LINE_KEYS, DIRECT_LINE_KEY, loadFixedLines, loadTailLines, TAIL_LINE_KEYS, USAGE_WARN_LINE_KEY } from '../../src/clo-plugin/lib/core/contentPolicy.js';
import { shanghaiDay, shanghaiDayStart, usageWarnCounter, usageWarnExpiry, usageWarnHoldCounter, utcDay } from '../../src/clo-plugin/lib/core/ids.js';
import {
  anthropicEffective, assertEveryPostLegal, deferred, GROUP_A, GROUP_B, makeEffective, makeHarness, MEMBER, MEMBER2, OWNER, ROOT, seamStack, T0, tempDir, USAGE,
} from '../fixtures/inbound.mjs';
import { baseConfig, clo, configOf, effectiveOf, enabledConfig, GROUP_ID, makeRoot, recordProvider, withDb, withProviders, writePriceBook } from './_cli-helper.mjs';

const LINES_FILE = join(ROOT, 'persona', 'policy-lines.zh.json');
const LINES = JSON.parse(readFileSync(LINES_FILE, 'utf8'));
const NOTICE = JSON.parse(readFileSync(join(ROOT, 'persona', 'group-notice-lines.zh.json'), 'utf8'));
const WARN = LINES.usageWarn;
const TODAY = '2026-11-03';
const LINE = 2500000;
const REPLY = 10000;
const HOUR = 3600000;
const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

const scratch = mkdtempSync(join(tmpdir(), 'clo-usage-warn-'));
const cleanups = [() => rmSync(scratch, { recursive: true, force: true })];
after(() => cleanups.forEach((f) => f()));

// An effective file with the warning on at 80, as clo apply writes it by default. The shared fixture has no such key,
// which means off, so every other test file runs as before.
const eff80 = (over = {}) => {
  const eff = makeEffective(over);
  eff.budget.warnAtPercent ??= 80;
  return eff;
};
let n = 0;
// A settled row of another message: what the day had used before.
const spend = (h, micros, day = TODAY) => {
  n += 1;
  h.store.q(`INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, run_gen, created_at, settled_at)
    VALUES (?, ?, ?, 'addressed', 'reply', ?, ?, 'settled', 'other', ?, ?)`).run(`spent-${n}`, day, day, micros, micros, h.now(), h.now());
};
const contents = (h) => h.posts().map((p) => p.body.content);
const counter = (h, group = GROUP_A) => h.store.peekCounter(usageWarnCounter(h.store.key(group), h.now()));
const drops = (h) => h.logs.filter((l) => l.event === 'exit_drop').map((l) => l.reason);
const warnLogs = (h) => h.logs.filter((l) => l.event === 'usage_warn').map((l) => l.state);
// Every key of the feature's log lines, as the gate and the exit hand them to the log: nothing beside these. A key the
// log's own list lets through (an amount) or drops (a text) is caught here all the same.
const assertWarnLogShape = (h) => {
  for (const l of h.logs) {
    if (l.event === 'usage_warn') assert.deepEqual(Object.keys(l).sort(), ['event', 'eventKey', 'groupKey', 'state']);
    if (l.event === 'exit_drop' && l.reason.startsWith('usage_warn_')) assert.deepEqual(Object.keys(l).sort(), ['event', 'eventKey', 'reason']);
  }
};
const holdCounter = (h) => h.store.peekCounter(usageWarnHoldCounter(h.now()));
const violationAlerts = (h) => h.store.listAlerts().filter((a) => a.kind === 'usage_warn_violation');
// What OpenRouter says the chat Key has spent today: a reading of 0 before now and this one.
const keySpent = (h, micros) => {
  const snap = h.store.q('INSERT INTO key_snapshots(taken_at, usage_micros) VALUES (?, ?)');
  snap.run(h.now() - 1000, 0);
  snap.run(h.now(), micros);
  assert.equal(h.ledger.spent().providerMicros, micros, 'positive control: the Key figure is read');
};
const ask = async (h, over = {}) => {
  h.nextTurn();
  return h.sendAndFlush(h.at(over));
};
const inRing = (h, text) => JSON.stringify(h.seen.at(-1).history).includes(text);
const until = async (cond) => {
  for (let i = 0; i < 2000 && !cond(); i += 1) await new Promise((r) => setImmediate(r));
  assert.ok(cond(), 'the awaited state was reached');
};
const refused = (code) => ({ status: 400, body: { code, message: 'PLATFORM-TEXT' } });

// ---- the text and where it is kept ----

test('the line: the lead\'s final wording, one line, no amount, percent, model or command; it passes the shipped rules and loses nothing to URL removal', () => {
  assert.equal(WARN, '提示：我今天的用量额度快用完了，用完之后要等额度恢复才能再回答。');
  assert.doesNotMatch(WARN, /[\n$%0-9]|\/clo|Claude|Opus|Haiku|OpenRouter|Anthropic|零点/);
  const h = makeHarness();
  assert.equal(h.policy.check(WARN).hit, false);
  assert.equal(h.policy.checkLeak(WARN).hit, false);
  assert.equal(removeUrls(`看 https://a.example/x\n${WARN}`).endsWith(`\n${WARN}`), true, 'a URL-free resend keeps the line as it is');
  return h.close();
});

test('the line is read apart from the fixed lines: a file without it loads every fixed line; sendFixed knows no such line', async () => {
  assert.deepEqual(TAIL_LINE_KEYS, [USAGE_WARN_LINE_KEY]);
  assert.equal(FIXED_LINE_KEYS.includes(USAGE_WARN_LINE_KEY), false);
  assert.deepEqual(loadTailLines(LINES_FILE), { usageWarn: WARN });
  assert.equal(Object.hasOwn(loadFixedLines(LINES_FILE), USAGE_WARN_LINE_KEY), false);
  const { usageWarn: _gone, ...rest } = LINES;
  const without = join(scratch, 'lines-without.json');
  writeFileSync(without, JSON.stringify(rest));
  assert.deepEqual(loadTailLines(without), {});
  assert.deepEqual(Object.keys(loadFixedLines(without)).sort(), [...FIXED_LINE_KEYS].sort(), 'every fixed line still loads');
  writeFileSync(without, JSON.stringify({ ...rest, usageWarn: 7 }));
  assert.deepEqual(loadTailLines(without), {}, 'a value that is no text is no line');

  // Through the exit: every fixed line of a group goes out exactly as written with the pot above the threshold, and the
  // warning's own key is refused.
  const h = await seamStack({ effective: eff80() });
  spend(h, 2400000);
  const ref = (i) => ({ eventKey: `fixed-${i}`, senderKey: `sender-${i}`, groupKey: h.store.key(GROUP_A), groupId: GROUP_A, messageId: `FIXEDMSG${i}`, receivedAt: h.now(), msgTs: h.now() });
  const groupLines = FIXED_LINE_KEYS.filter((k) => k !== DIRECT_LINE_KEY);
  for (const [i, key] of groupLines.entries()) {
    h.advance(61000);
    assert.equal((await h.exit.sendFixed(ref(i), key)).sent, true, key);
    assert.equal(contents(h).at(-1), LINES[key], key);
  }
  const before = contents(h).length;
  assert.equal(before, groupLines.length, 'positive control: each was posted');
  assert.deepEqual(await h.exit.sendFixed(ref(99), USAGE_WARN_LINE_KEY), { sent: false, reason: 'unknown_line' });
  assert.equal(contents(h).length, before, 'nothing was posted for it');
  assert.equal(counter(h), 0);
  await h.close();
});

// ---- the figure ----

test('ledger.usedBefore is quotaOut\'s figure: own rows out, running holds of others out, unsettled at the hold, released at 0', async () => {
  const h = makeHarness();
  const row = h.store.q(`INSERT INTO reservations(id, local_day, utc_day, tier, category, event_key, held_micros, actual_micros, status, provider, run_gen, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'other', ?)`);
  const add = (id, o) => row.run(id, TODAY, TODAY, o.tier ?? 'addressed', o.category ?? 'reply', o.eventKey ?? null, o.held, o.actual ?? null, o.status, o.provider ?? null, h.now());
  spend(h, 1000000);
  add('own-held', { eventKey: 'e', held: 180000, status: 'held' });
  add('own-decision', { eventKey: 'e', held: 5000, actual: 3000, status: 'settled', category: 'decision' });
  add('other-running', { eventKey: 'another', held: 200000, status: 'held' });
  add('other-unsettled', { eventKey: 'third', held: 70000, status: 'unsettled' });
  add('other-released', { eventKey: 'fourth', held: 90000, status: 'released' });
  add('search-settled', { eventKey: 'fifth', held: 9000, actual: 4000, status: 'settled', tier: 'search', category: 'search', provider: 'search' });
  add('search-running', { eventKey: 'another', held: 6000, status: 'held', tier: 'search', category: 'search', provider: 'search' });
  add('yesterday', { eventKey: 'old', held: 900000, actual: 900000, status: 'settled' });
  h.store.q("UPDATE reservations SET local_day='2026-11-02' WHERE id='yesterday'").run();
  const expected = 1000000 + 70000 + 4000;
  assert.deepEqual(h.ledger.usedBefore({ eventKey: 'e' }), { usedMicros: expected, lineMicros: LINE, warnLineMicros: LINE });
  assert.ok(h.ledger.spent().effectiveMicros > expected + 380000, 'positive control: the figure reserve reads holds all of them');
  assert.equal(h.ledger.usedBefore().usedMicros, expected + 3000, 'with no message of its own (the console): every hold still running is left out, every settled row counts');
  // One micro below the line and at it: the function that picks the quota lines flips exactly where this figure says.
  spend(h, LINE - expected - 1);
  assert.equal(h.ledger.usedBefore({ eventKey: 'e' }).usedMicros, LINE - 1);
  assert.equal(h.ledger.quotaOut({ eventKey: 'e' }), null);
  spend(h, 1);
  assert.equal(h.ledger.usedBefore({ eventKey: 'e' }).usedMicros, LINE);
  assert.equal(h.ledger.quotaOut({ eventKey: 'e' }), 'day');
  await h.close();
});

test('ledger.usedBefore on OpenRouter takes the larger of the local chat rows and the Key\'s own figure, as quotaOut does', async () => {
  for (const [keyDay, out] of [[LINE - 1, null], [LINE, 'day']]) {
    const h = makeHarness();
    spend(h, 400000);
    const snap = h.store.q('INSERT INTO key_snapshots(taken_at, usage_micros) VALUES (?, ?)');
    snap.run(h.now() - 1000, 0);
    snap.run(h.now(), keyDay);
    assert.equal(h.ledger.spent().providerMicros, keyDay, 'positive control');
    assert.equal(h.ledger.usedBefore({ eventKey: 'e' }).usedMicros, keyDay);
    assert.equal(h.ledger.quotaOut({ eventKey: 'e' }), out, String(keyDay));
    await h.close();
  }
});

test('ledger.usedBefore on OpenRouter with this message\'s own hold open: the hold is not taken off the Key\'s figure', async () => {
  const h = makeHarness();
  const row = h.store.q(`INSERT INTO reservations(id, local_day, utc_day, tier, category, event_key, held_micros, actual_micros, status, provider, run_gen, created_at)
    VALUES (?, ?, ?, 'addressed', ?, ?, ?, ?, ?, ?, 'other', ?)`);
  spend(h, 1850000);
  row.run('own-held', TODAY, TODAY, 'reply', 'e', 210000, null, 'held', null, h.now());
  row.run('own-search-held', TODAY, TODAY, 'search', 'e', 9000, null, 'held', 'search', h.now());
  assert.equal(h.ledger.usedBefore({ eventKey: 'e' }).usedMicros, 1850000, 'the local rows alone: neither hold is usage');
  keySpent(h, 2050000);
  assert.equal(h.ledger.usedBefore({ eventKey: 'e' }).usedMicros, 2050000, 'the Key\'s figure is the larger, and has no hold in it');
  assert.equal(h.ledger.usedBefore().usedMicros, 2050000, 'the console shows the same');
  // Its own settled and unsettled rows are in the figure and do come off: what was used before this message.
  row.run('own-decision', TODAY, TODAY, 'decision', 'e', 5000, 3000, 'settled', null, h.now());
  row.run('own-unsettled', TODAY, TODAY, 'reply', 'e', 7000, null, 'unsettled', null, h.now());
  assert.equal(h.ledger.usedBefore({ eventKey: 'e' }).usedMicros, 2050000 - 3000 - 7000);
  await h.close();
});

test('ledger.usedBefore: what the percent is taken of, per provider; null when nothing can be said', async () => {
  const line = (effective) => {
    const h = makeHarness({ effective });
    const u = h.ledger.usedBefore();
    return h.close().then(() => u);
  };
  assert.deepEqual(await line(makeEffective()), { usedMicros: 0, lineMicros: LINE, warnLineMicros: LINE }, 'a Key limit above the line: the line');
  assert.equal((await line(makeEffective({ budget: { keyDailyLimitUsd: 1.6 } }))).warnLineMicros, 1600000, 'OpenRouter: the Key limit when it is the smaller');
  assert.equal((await line(makeEffective({ budget: { keyDailyLimitUsd: 0 } }))).warnLineMicros, LINE, 'a limit of 0 is not a limit written');
  assert.equal((await line(makeEffective({ budget: { keyDailyLimitUsd: null } }))).warnLineMicros, LINE);
  assert.deepEqual(await line(anthropicEffective({ budget: { keyDailyLimitUsd: 1.6 } })), { usedMicros: 0, lineMicros: LINE, warnLineMicros: LINE }, 'Anthropic: the @ line only');
  assert.equal(await line(makeEffective({ budget: { dailyUsd: 0, interjectUsd: 0, searchUsd: 0, namedUsd: 0, addressedUsd: 0 } })), null, 'a line of 0');
  assert.equal(await line(null), null, 'no effective file');
});

// ---- when it is due ----

test('the threshold: 79.6% with this answer gives no line, the answer that reaches 80% carries it itself, the next one does not', async () => {
  const h = await seamStack({ effective: eff80() });
  spend(h, 1980000);
  const first = await h.sendAndFlush(h.at());
  assert.equal(h.state(first), 'completed:sent');
  assert.deepEqual(contents(h), [h.replyText], '1,980,000 + 10,000 is below 2,000,000');
  assert.equal(counter(h), 0);
  const second = await ask(h);
  assert.equal(h.reservations(first)[0].actual_micros, REPLY, 'positive control: what an answer costs here');
  assert.equal(contents(h).at(-1), `${h.replyText}\n${WARN}`, '1,990,000 before it, 10,000 of its own');
  assert.equal(h.posts().at(-1).body.msg_id, second.messageId, 'inside the passive reply to that message');
  assert.equal(h.state(second), 'completed:sent');
  assert.equal(counter(h), 1);
  assert.deepEqual(warnLogs(h), ['sent']);
  await ask(h);
  assert.equal(contents(h).at(-1), h.replyText, 'once a day in this group');
  assert.equal(contents(h).length, 3);
  assert.equal(inRing(h, h.replyText), true, 'positive control: her own words are in the memory ring');
  assert.equal(inRing(h, WARN), false, 'the line is not her words');
  assert.deepEqual(drops(h), [], 'nothing is logged once the group has had its line');
  const kept = h.store.q('SELECT expires_at FROM counters WHERE key=?').get(usageWarnCounter(h.store.key(GROUP_A), h.now())).expires_at;
  assert.equal(kept, shanghaiDayStart(h.now()) + 48 * HOUR, 'kept until the day after has ended');
  assert.equal(usageWarnExpiry(h.now()), kept);
  assertEveryPostLegal(h);
  await h.close();
});

test('worst-case holds are not usage: neither this turn\'s own hold nor another group\'s running one brings the line', async () => {
  const h = await seamStack({ effective: eff80() });
  spend(h, 1975000);
  const bRunning = deferred();
  const bMayEnd = deferred();
  let during = null;
  h.script = async (turn) => {
    if (turn.groupId === GROUP_B) {
      bRunning.resolve();
      await bMayEnd.promise;
    } else {
      during = h.ledger.spent().effectiveMicros;
    }
    h.exit.collect(turn.turnId, { text: h.replyText }, { kind: 'final' });
    return { started: true, hostError: false, aborted: false, usage: h.usage };
  };
  const b = h.at({ conversationId: GROUP_B, senderId: MEMBER2 });
  await h.send(b);
  h.advance(4000);
  await bRunning.promise;
  const a = h.at();
  await h.send(a);
  h.advance(4000);
  await until(() => h.state(a) === 'completed:sent');
  assert.ok(during * 100 >= 80 * LINE, 'positive control: with the holds, the day reads above the threshold while the turn runs');
  assert.deepEqual(contents(h), [h.replyText]);
  bMayEnd.resolve();
  await h.gate.idle();
  assert.equal(h.state(b), 'completed:sent');
  assert.deepEqual(contents(h), [h.replyText, h.replyText], '1,985,000 before it and 10,000 of its own');
  assert.equal(counter(h) + counter(h, GROUP_B), 0);
  await h.close();
});

test('OpenRouter, the Key\'s own figure above the local rows: the answer carries the line although its own hold is open', async () => {
  const h = await seamStack({ effective: eff80() });
  spend(h, 1850000);
  keySpent(h, 2050000);
  let hold = null;
  h.script = async (turn) => {
    hold = h.store.q("SELECT held_micros AS m FROM reservations WHERE event_key=? AND status='held'").get(turn.eventKey)?.m ?? null;
    h.exit.collect(turn.turnId, { text: h.replyText }, { kind: 'final' });
    return { started: true, hostError: false, aborted: false, usage: h.usage };
  };
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'completed:sent');
  assert.ok((2050000 - hold + REPLY) * 100 < 80 * LINE, `positive control: taking the hold (${hold}) off the Key's figure would stay below the threshold`);
  assert.deepEqual(contents(h), [`${h.replyText}\n${WARN}`], '82% used before it');
  await h.close();
});

test('two groups, one pot: each gets the line once, on its own next answer, only inside a passive reply', async () => {
  const h = await seamStack({ effective: eff80() });
  spend(h, 2000000);
  const a1 = await h.sendAndFlush(h.at());
  const a2 = await ask(h);
  const b1 = await ask(h, { conversationId: GROUP_B });
  const b2 = await ask(h, { conversationId: GROUP_B });
  assert.deepEqual(contents(h), [`${h.replyText}\n${WARN}`, h.replyText, `${h.replyText}\n${WARN}`, h.replyText]);
  assert.deepEqual([counter(h, GROUP_A), counter(h, GROUP_B)], [1, 1]);
  assert.deepEqual(h.logs.filter((l) => l.event === 'usage_warn').map((l) => [l.eventKey, l.groupKey, l.state]), [
    [h.store.key(a1.messageId), h.store.key(GROUP_A), 'sent'], [h.store.key(b1.messageId), h.store.key(GROUP_B), 'sent'],
  ]);
  // No message of its own: every POST that holds the line answers the message that asked, as a reply row of that event.
  const carrying = h.posts().filter((p) => p.body.content.includes(WARN));
  assert.deepEqual(carrying.map((p) => p.body.msg_id), [a1.messageId, b1.messageId]);
  for (const [p, e] of [[carrying[0], a1], [carrying[1], b1]]) {
    assert.deepEqual(h.store.sendsForEvent(h.store.key(e.messageId)).map((r) => [r.kind, r.state, r.text_sha]), [['reply', 'sent', sha(p.body.content)]]);
  }
  assert.equal(h.posts().length, 4, 'one POST per answered message, none besides');
  for (const e of [a2, b2]) assert.equal(h.state(e), 'completed:sent');
  // Nothing of it in the log or the tables: no text, amount or percent.
  assert.equal(JSON.stringify(h.logs).includes('用量'), false);
  assert.equal(JSON.stringify(h.allEvents()).includes('用量'), false);
  assertWarnLogShape(h);
  assertEveryPostLegal(h);
  await h.close();
});

test('a restart: a group warned today is not warned again, a group not yet warned still is', async () => {
  const dbFile = join(tempDir(), 'clo.db');
  const a = await seamStack({ effective: eff80(), dbFile });
  spend(a, 2000000);
  await a.sendAndFlush(a.at());
  assert.deepEqual(contents(a), [`${a.replyText}\n${WARN}`]);
  await a.close();
  const b = await seamStack({ effective: eff80(), dbFile, runGen: 'gen-2', start: T0 + 60000 });
  await b.sendAndFlush(b.at());
  await ask(b, { conversationId: GROUP_B });
  assert.deepEqual(contents(b), [b.replyText, `${b.replyText}\n${WARN}`]);
  await b.close();
});

test('the day is Shanghai\'s: once more after 00:00 there, while the UTC date has not changed', async () => {
  const h = await seamStack({ effective: eff80(), start: Date.UTC(2026, 10, 3, 15, 58, 0) });
  spend(h, 2000000, '2026-11-03');
  await h.sendAndFlush(h.at());
  await ask(h);
  assert.deepEqual(contents(h), [`${h.replyText}\n${WARN}`, h.replyText]);
  assert.deepEqual([utcDay(h.now()), shanghaiDay(h.now())], ['2026-11-03', '2026-11-03']);
  h.advance(3 * 60000);
  assert.deepEqual([utcDay(h.now()), shanghaiDay(h.now())], ['2026-11-03', '2026-11-04']);
  await h.sendAndFlush(h.at());
  assert.equal(contents(h).at(-1), h.replyText, 'the new day has used nothing yet');
  spend(h, 2000000, '2026-11-04');
  await ask(h);
  assert.equal(contents(h).at(-1), `${h.replyText}\n${WARN}`);
  await ask(h);
  assert.equal(contents(h).at(-1), h.replyText);
  await h.close();
});

test('off: 0, or an effective file without the key; the percent is read at each answer', async () => {
  for (const effective of [eff80({ budget: { warnAtPercent: 0 } }), makeEffective()]) {
    const h = await seamStack({ effective });
    spend(h, 2400000);
    await h.sendAndFlush(h.at());
    assert.deepEqual(contents(h), [h.replyText]);
    assert.equal(counter(h), 0);
    // clo config set applies while the process runs: the next answer reads the new value.
    h.eff.current = eff80();
    await ask(h);
    assert.equal(contents(h).at(-1), `${h.replyText}\n${WARN}`, 'control: on at 80');
    await h.close();
  }
  for (const bad of [100, -1, 80.5, '80', null]) {
    const effective = eff80();
    effective.budget.warnAtPercent = bad;
    const h = await seamStack({ effective });
    spend(h, 2490000);
    await h.sendAndFlush(h.at());
    assert.deepEqual(contents(h), [h.replyText], `a value that is no percent from 1 to 99 is off: ${bad}`);
    await h.close();
  }
});

test('OpenRouter with a Key limit below the line: the percent is of the Key limit', async () => {
  const h = await seamStack({ effective: eff80({ budget: { keyDailyLimitUsd: 1 } }) });
  spend(h, 780000);
  await h.sendAndFlush(h.at());
  assert.deepEqual(contents(h), [h.replyText], '790,000 of 1,000,000');
  await ask(h);
  assert.equal(contents(h).at(-1), `${h.replyText}\n${WARN}`, '800,000 of 1,000,000, which is 32% of the @ line');
  await h.close();
  // Control: the same day under a Key limit above the line.
  const c = await seamStack({ effective: eff80() });
  spend(c, 780000);
  await c.sendAndFlush(c.at());
  await ask(c);
  assert.deepEqual(contents(c), [c.replyText, c.replyText]);
  await c.close();
});

test('Anthropic: a Key limit written in the config is not looked at, the percent is of the @ line', async () => {
  const h = await seamStack({ effective: anthropicEffective({ budget: { warnAtPercent: 80, keyDailyLimitUsd: 1 } }) });
  // 1000 input at $4/M and 300 output at $20/M: 10,000.
  h.usage = { input: 1000, output: 300, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, costUsd: null, model: 'claude-opus-5-5', geo: 'global', speed: 'standard' };
  spend(h, 900000);
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'completed:sent');
  assert.equal(h.reservations(e)[0].actual_micros, REPLY, 'positive control: the cost of an answer here');
  assert.deepEqual(contents(h), [h.replyText], '91% of the written Key limit, 36% of the line');
  spend(h, 1080000);
  await ask(h);
  assert.equal(contents(h).at(-1), `${h.replyText}\n${WARN}`, '1,990,000 before it and 10,000 of its own');
  await h.close();
});

test('a month\'s budget: with a tiny line the first answer carries it; with a line of 0 no turn runs and the used-up line is as it was', async () => {
  const monthly = (over = {}) => eff80({ budget: { monthlyUsd: 3, monthResetDay: 1, ...over } });
  const h = await seamStack({ effective: monthly() });
  spend(h, 2990000, '2026-11-02');
  assert.ok(h.ledger.lines().addressed > 0 && h.ledger.lines().addressed < 1000, 'positive control: a tiny line');
  await h.sendAndFlush(h.at());
  assert.deepEqual(contents(h), [`${h.replyText}\n${WARN}`]);
  await ask(h);
  assert.equal(contents(h).at(-1), LINES.quotaOut, 'the next one is told the usage is used up, in the line\'s own words');
  await h.close();

  const z = await seamStack({ effective: monthly() });
  spend(z, 3000000, '2026-11-02');
  assert.equal(z.ledger.lines().addressed, 0);
  assert.equal(z.ledger.usedBefore(), null);
  await z.sendAndFlush(z.at());
  assert.deepEqual(contents(z), [LINES.quotaOut]);
  assert.equal(z.seen.length, 0);
  assert.equal(counter(z), 0);
  await z.close();
});

// ---- which sends may carry it ----

test('never on an interjection: the gate does not ask for it and the post is the reply alone', async () => {
  const h = await seamStack({ effective: eff80() });
  // Above the threshold and below the line where interjections stop (searchUsd 2.1).
  spend(h, 2050000);
  const asked = [];
  const finish = h.exit.finishTurn;
  h.exit.finishTurn = (turnId, opts) => {
    asked.push(opts.usageWarn);
    return finish(turnId, opts);
  };
  const e = await h.sendAndFlush(h.event({ text: '有人知道这个报错怎么解决吗，一直连不上数据库' }));
  assert.equal(h.state(e), 'completed:sent');
  assert.equal(h.seen.at(-1).cls, 'interject', 'positive control: an interjection ran');
  assert.deepEqual(contents(h), [h.replyText]);
  assert.deepEqual(asked, [false]);
  assert.equal(counter(h), 0);
  await ask(h);
  assert.equal(contents(h).at(-1), `${h.replyText}\n${WARN}`, 'control: the day is above the threshold, and an answer to an @ carries it');
  assert.deepEqual(asked, [false, true]);
  await h.close();
});

test('never on an answer to a person in danger, and their answer does not spend the group\'s line', async () => {
  const crisis = JSON.parse(readFileSync(join(ROOT, 'policy', 'crisis-route.json'), 'utf8')).terms[0];
  const h = await seamStack({ effective: eff80() });
  spend(h, 2400000);
  const e = await h.sendAndFlush(h.at({ text: crisis }));
  assert.equal(h.state(e), 'completed:sent');
  assert.equal(h.seen[0].noGoOn, true, 'positive control: the gate took this turn as one for a person in danger');
  assert.deepEqual(contents(h), [h.replyText]);
  assert.equal(counter(h), 0);
  assert.deepEqual(drops(h), []);
  await ask(h, { senderId: MEMBER2 });
  assert.notEqual(h.seen[1].noGoOn, true);
  assert.equal(contents(h).at(-1), `${h.replyText}\n${WARN}`, 'control');
  await h.close();
});

test('never on a fixed line, a command\'s answer, /clo usage, /clo notice or the reminder of an untold group', async () => {
  const MODELS = { primary: { id: 'anthropic/claude-opus-5.5' }, decision: { id: 'anthropic/claude-haiku-5.5' } };
  const h = await seamStack({ effective: eff80({ models: MODELS }) });
  spend(h, 2400000);
  const said = async (over) => {
    const before = contents(h).length;
    h.advance(61000);
    await h.sendAndFlush(h.at(over));
    const out = contents(h).slice(before);
    assert.ok(out.length > 0, `positive control: something was posted for ${over.text ?? 'the message'}`);
    return out;
  };
  for (const text of ['/clo status', '/clo notice', '/clo pause', '/clo resume']) {
    for (const part of await said({ text, senderId: OWNER })) assert.equal(part.includes(WARN), false, text);
  }
  for (const part of await said({ text: '/clo usage' })) assert.equal(part.includes(WARN), false, '/clo usage');
  // A reply that failed: the failure line as written.
  h.replyText = null;
  assert.deepEqual(await said({}), [LINES.modelFailed]);
  // A reply the local rules stopped: its line as written.
  h.replyText = '可以，加我 约炮';
  assert.deepEqual(await said({}), [LINES.policyDropped]);
  assert.equal(counter(h), 0, 'none of them spent the group\'s line');
  h.replyText = '好的。';
  assert.deepEqual(await said({}), [`好的。\n${WARN}`], 'control: the day is above the threshold');
  // The day's own line reached: the used-up line as written.
  spend(h, 200000);
  assert.deepEqual(await said({ senderId: MEMBER2 }), [LINES.quotaDay]);
  await h.close();

  const u = await seamStack({ effective: eff80({ models: MODELS, qq: { groups: { [GROUP_A]: { noticeGiven: false } } } }) });
  spend(u, 2400000);
  const e = await u.sendAndFlush(u.at());
  assert.equal(u.state(e), 'skipped:notice_reminded');
  assert.deepEqual(contents(u), [noticePendingAck()]);
  assert.equal(counter(u), 0);
  await u.close();
});

test('nothing is claimed in dry-run or in a pause; the next answer after it carries the line', async () => {
  const h = await seamStack({ effective: eff80() });
  spend(h, 2400000);
  h.eff.current.mode = 'dry-run';
  assert.equal(h.state(await h.sendAndFlush(h.at())), 'dry_run:would_at');
  h.eff.current.mode = 'live';
  h.store.setControl(`group_paused:${h.store.key(GROUP_A)}`, 'test', 'test');
  assert.equal(h.state(await ask(h)), 'paused:paused');
  h.store.delControl(`group_paused:${h.store.key(GROUP_A)}`);
  h.store.setControl('global_paused', 'test', 'test');
  assert.equal(h.state(await ask(h)), 'paused:paused');
  h.store.delControl('global_paused');
  assert.deepEqual(contents(h), []);
  assert.equal(counter(h), 0);
  await ask(h);
  assert.deepEqual(contents(h), [`${h.replyText}\n${WARN}`]);
  await h.close();
});

test('the member line and the warning due together: the member line only, the warning on the group\'s next answer', async () => {
  const h = await seamStack({ effective: eff80({ qq: { groups: { [GROUP_A]: { memberLine: true } } } }) });
  spend(h, 2400000);
  await h.sendAndFlush(h.at());
  assert.deepEqual(contents(h), [`${h.replyText}\n${NOTICE.memberLine}`]);
  assert.equal(counter(h), 0, 'not claimed');
  assert.deepEqual(warnLogs(h), []);
  assert.equal(h.store.memberNoticed(h.store.key(GROUP_A), GROUP_A, MEMBER), true, 'the member line is marked as before');
  await ask(h);
  assert.equal(contents(h).at(-1), `${h.replyText}\n${WARN}`);
  assert.equal(counter(h), 1);
  await ask(h);
  assert.equal(contents(h).at(-1), h.replyText);
  assert.equal(inRing(h, WARN) || inRing(h, NOTICE.memberLine), false, 'neither program line is in her memory ring');
  assert.equal(inRing(h, h.replyText), true);
  await h.close();
});

// ---- placement ----

test('append only: a last part without room gets nothing, nothing is claimed, and the next answer tries again', async () => {
  const h = await seamStack({ effective: eff80({ qq: { maxPartChars: 60 } }) });
  spend(h, 2400000);
  h.replyText = 'a'.repeat(50);
  await h.sendAndFlush(h.at());
  assert.deepEqual(contents(h), ['a'.repeat(50)], 'one part: the line is never a part of its own');
  assert.deepEqual(drops(h), ['usage_warn_no_room']);
  assert.equal(counter(h), 0);
  assert.deepEqual(warnLogs(h), []);
  // An answer cut at four parts, the last one full.
  h.advance(61000);
  h.replyText = 'b'.repeat(300);
  await h.sendAndFlush(h.at());
  assert.deepEqual(contents(h).slice(1), Array(4).fill('b'.repeat(60)));
  assert.deepEqual(drops(h), ['usage_warn_no_room', 'usage_warn_no_room']);
  assert.equal(counter(h), 0);
  // Four parts, the last with room: the line is in the fourth post.
  h.advance(61000);
  h.replyText = `${'c'.repeat(180)}${'d'.repeat(10)}`;
  await h.sendAndFlush(h.at());
  assertWarnLogShape(h);
  assert.deepEqual(contents(h).slice(5), ['c'.repeat(60), 'c'.repeat(60), 'c'.repeat(60), `${'d'.repeat(10)}\n${WARN}`]);
  assert.equal(counter(h), 1);
  assert.deepEqual(warnLogs(h), ['sent']);
  await h.close();
});

test('exactly at the part limit it fits; one character over it does not', async () => {
  const size = [...WARN].length;
  for (const [room, placed] of [[0, true], [-1, false]]) {
    const h = await seamStack({ effective: eff80({ qq: { maxPartChars: 60 } }) });
    spend(h, 2400000);
    h.replyText = 'e'.repeat(60 - size - 1 - room);
    await h.sendAndFlush(h.at());
    assert.deepEqual(contents(h), [placed ? `${h.replyText}\n${WARN}` : h.replyText], String(room));
    assert.equal(counter(h), placed ? 1 : 0);
    await h.close();
  }
});

test('an owner rule that holds a word of the line: the answer goes out without it and nothing is claimed', async () => {
  const localRulesFile = join(scratch, 'rules.local.json');
  writeFileSync(localRulesFile, JSON.stringify({ version: 1, overrides: [], added: [{ id: 'local.words', reason: '测试', terms: ['快用完了'] }] }));
  const h = await seamStack({ effective: eff80(), localRulesFile });
  assert.equal(h.policy.check(WARN).hit, true, 'positive control: the rule is in force');
  spend(h, 2400000);
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'completed:sent');
  assert.deepEqual(contents(h), [h.replyText]);
  assert.deepEqual(drops(h), ['usage_warn_policy']);
  assertWarnLogShape(h);
  assert.equal(counter(h), 0);
  await h.close();
});

test('a lines file without the line: the answer and the fixed lines go out, only the warning is dropped', async () => {
  const { usageWarn: _gone, ...rest } = LINES;
  const linesFile = join(scratch, 'lines-no-warn.json');
  writeFileSync(linesFile, JSON.stringify(rest));
  const h = await seamStack({ effective: eff80({ contentPolicy: { linesFile } }) });
  spend(h, 2400000);
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'completed:sent');
  assert.deepEqual(contents(h), [h.replyText]);
  assert.deepEqual(drops(h), ['usage_warn_unreadable']);
  assertWarnLogShape(h);
  assert.equal(counter(h), 0);
  h.replyText = null;
  await ask(h);
  assert.equal(contents(h).at(-1), LINES.modelFailed, 'a fixed line from the same file');
  await h.close();
});

// ---- what became of the carrying part ----

test('an uncertain carrier counts as given: no second warning that day', async () => {
  const h = await seamStack({ effective: eff80() });
  spend(h, 2400000);
  h.mock.setSendScript(() => ({ status: 200, body: {} }));
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'failed:send_uncertain');
  assert.deepEqual(contents(h), [`${h.replyText}\n${WARN}`]);
  assert.deepEqual(warnLogs(h), ['uncertain']);
  assert.equal(counter(h), 1);
  h.mock.setSendScript(null);
  await ask(h);
  assert.equal(contents(h).at(-1), h.replyText);
  // Uncertain words may have reached the group, so they are in her memory, without the line.
  assert.equal(inRing(h, WARN), false);
  await h.close();
});

test('a carrier whose row still reads as on its way counts as given', async () => {
  const h = await seamStack({ effective: eff80() });
  spend(h, 2400000);
  const sends = h.store.sendsForEvent;
  h.store.sendsForEvent = (key) => sends(key).map((r) => ({ ...r, state: 'sending' }));
  await h.sendAndFlush(h.at());
  h.store.sendsForEvent = sends;
  assert.deepEqual(contents(h), [`${h.replyText}\n${WARN}`]);
  assert.deepEqual(warnLogs(h), ['uncertain']);
  assert.equal(counter(h), 1, 'not given back');
  await h.close();
});

test('a carrier QQ judged a violation: spent for that group, and no group gets the line for the rest of the Shanghai day', async () => {
  const h = await seamStack({ effective: eff80(), start: Date.UTC(2026, 10, 3, 15, 50, 0) });
  spend(h, 2000000);
  h.mock.setSendScript(() => refused(40034006));
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'failed:platform_violation');
  assert.deepEqual(contents(h), [`${h.replyText}\n${WARN}`], 'posted once: not sent again, not reworded, no fixed line');
  assert.deepEqual(warnLogs(h), ['failed']);
  assert.equal(counter(h), 1);
  assert.equal(h.store.peekCounter(usageWarnHoldCounter(h.now())), 1);
  const alerts = () => h.store.listAlerts().filter((a) => a.kind === 'usage_warn_violation');
  assert.deepEqual(alerts().map((a) => a.detail), [{ eventKey: h.store.key(e.messageId), groupKey: h.store.key(GROUP_A) }], 'one alert: the event and group keys, nothing else');
  h.mock.setSendScript(null);
  await ask(h);
  assert.equal(contents(h).at(-1), h.replyText, 'group A: not attached again');
  assert.deepEqual(drops(h), [], 'and nothing logged for a group that has had its turn');
  // Group B is above the threshold and has not had its line: held.
  await ask(h, { conversationId: GROUP_B });
  assert.equal(contents(h).at(-1), h.replyText);
  assert.deepEqual(drops(h), ['usage_warn_hold'], 'once for that answer');
  assert.equal(counter(h, GROUP_B), 0);
  await ask(h, { conversationId: GROUP_B });
  assert.deepEqual(drops(h), ['usage_warn_hold', 'usage_warn_hold']);
  assertWarnLogShape(h);
  assert.equal(alerts().length, 1, 'still one alert');
  // The next Shanghai day: the hold is over.
  h.advance(10 * 60000);
  assert.equal(shanghaiDay(h.now()), '2026-11-04');
  spend(h, 2000000, '2026-11-04');
  await ask(h, { conversationId: GROUP_B });
  assert.equal(contents(h).at(-1), `${h.replyText}\n${WARN}`);
  await h.close();
});

test('a carrier refused for another reason: spent for that group, and every other group still gets the line', async () => {
  // 40034128: the passive window. 40034101: a group error, which also pauses that group.
  for (const code of [40034128, 40034101]) {
    const h = await seamStack({ effective: eff80() });
    spend(h, 2400000);
    h.mock.setSendScript(() => refused(code));
    await h.sendAndFlush(h.at());
    assert.deepEqual(contents(h)[0], `${h.replyText}\n${WARN}`, 'positive control: the refused part carried the line');
    assert.deepEqual(warnLogs(h), ['failed'], String(code));
    assert.equal(counter(h), 1);
    assert.equal(holdCounter(h), 0, `${code} sets no day-wide hold`);
    assert.deepEqual(violationAlerts(h), []);
    h.mock.setSendScript(null);
    await ask(h, { conversationId: GROUP_B });
    assert.equal(contents(h).at(-1), `${h.replyText}\n${WARN}`, `group B after ${code}`);
    assert.equal(counter(h, GROUP_B), 1);
    assert.deepEqual(drops(h).filter((r) => r.startsWith('usage_warn')), []);
    await h.close();
  }
});

test('an earlier part judged a violation: no day-wide hold and no alert of this kind, and the line is given back', async () => {
  const h = await seamStack({ effective: eff80({ qq: { maxPartChars: 100 } }) });
  spend(h, 2400000);
  h.replyText = 'a'.repeat(150);
  h.mock.setSendScript(() => refused(40034006));
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'failed:platform_violation');
  assert.deepEqual(contents(h), ['a'.repeat(100)], 'positive control: the first part was the one refused, the second never went');
  assert.deepEqual(h.store.sendsForEvent(h.store.key(e.messageId)).map((r) => [r.state, r.qq_code]), [['failed', 40034006], ['aborted', null]]);
  assert.deepEqual(warnLogs(h), ['not_sent']);
  assert.equal(counter(h), 0, 'given back');
  assert.equal(holdCounter(h), 0);
  assert.deepEqual(violationAlerts(h), []);
  h.mock.setSendScript(null);
  h.replyText = '好的。';
  await ask(h);
  assert.equal(contents(h).at(-1), `好的。\n${WARN}`);
  await h.close();
});

test('two groups\' carriers judged a violation while both are on their way: one alert', async () => {
  const h = await seamStack({ effective: eff80() });
  // Room for both turns' holds below the line.
  spend(h, 2000000);
  let waiting = 0;
  const both = deferred();
  h.mock.setSendScript(async () => {
    waiting += 1;
    if (waiting === 2) both.resolve();
    await both.promise;
    return refused(40034006);
  });
  const a = h.at();
  const b = h.at({ conversationId: GROUP_B, senderId: MEMBER2 });
  await h.send(a);
  await h.send(b);
  h.advance(4000);
  await h.gate.idle();
  assert.deepEqual([a, b].map((e) => h.state(e)), ['failed:platform_violation', 'failed:platform_violation']);
  assert.deepEqual(contents(h), Array(2).fill(`${h.replyText}\n${WARN}`), 'positive control: both carried the line, neither saw a hold');
  assert.equal(holdCounter(h), 2);
  assert.equal(violationAlerts(h).length, 1);
  await h.close();
});

test('a carrier that was never posted gives the line back: the next answer carries it', async () => {
  const h = await seamStack({ effective: eff80({ qq: { maxPartChars: 100 } }) });
  spend(h, 2400000);
  h.replyText = 'a'.repeat(150);
  const paused = `group_paused:${h.store.key(GROUP_A)}`;
  // The group is paused while the first part is on its way: the second part, which carries the line, is not sent.
  h.mock.setSendScript(() => {
    h.store.setControl(paused, 'test', 'test');
    return {};
  });
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'paused:paused');
  assert.deepEqual(contents(h), ['a'.repeat(100)], 'positive control: the first part went out');
  assert.deepEqual(h.store.sendsForEvent(h.store.key(e.messageId)).map((r) => r.state), ['sent', 'aborted']);
  assert.deepEqual(warnLogs(h), ['not_sent']);
  assert.equal(counter(h), 0, 'given back');
  h.mock.setSendScript(null);
  h.store.delControl(paused);
  h.replyText = '好的。';
  await ask(h);
  assert.equal(contents(h).at(-1), `好的。\n${WARN}`);
  assert.equal(counter(h), 1);
  await h.close();
});

test('a URL refused on an earlier part: the carrier has an aborted row and a sent one, and the line stays spent', async () => {
  const h = await seamStack({ effective: eff80({ qq: { maxPartChars: 60 } }) });
  spend(h, 2400000);
  const first = '第一段的内容稍微长一些，网址在这里 https://a.example/x ，请看一下。';
  const second = '第二段没有任何链接，只是普通的话。';
  h.replyText = `${first}\n\n${second}`;
  let posts = 0;
  h.mock.setSendScript(() => {
    posts += 1;
    return posts === 1 ? refused(40054010) : {};
  });
  const e = await h.sendAndFlush(h.at({ text: 'https://a.example/x 呢' }));
  assert.equal(h.state(e), 'completed:sent');
  assert.deepEqual(contents(h), [first, removeUrls(first), `${second}\n${WARN}`]);
  assert.notEqual(removeUrls(first), first, 'positive control: the URL was removed for the resend');
  const carrier = sha(`${second}\n${WARN}`);
  assert.deepEqual(h.store.sendsForEvent(h.store.key(e.messageId)).map((r) => [r.kind, r.state, r.text_sha === carrier]), [
    ['reply', 'failed', false], ['reply', 'aborted', true], ['reply_url_stripped', 'sent', false], ['reply_url_stripped', 'sent', true],
  ]);
  assert.deepEqual(warnLogs(h), ['sent']);
  assert.equal(counter(h), 1, 'spent: one of its rows was sent');
  h.mock.setSendScript(null);
  h.replyText = '好的。';
  await ask(h);
  assert.equal(contents(h).at(-1), '好的。', 'no second warning');
  assert.equal(inRing(h, WARN), false);
  assert.equal(inRing(h, second), true, 'positive control: the carrier\'s own words are in her memory');
  await h.close();
});

test('a URL refused on the carrier itself: the URL-free resend carries the line, and it counts as sent', async () => {
  const h = await seamStack({ effective: eff80() });
  spend(h, 2400000);
  h.replyText = '看这里 https://a.example/x 就行。';
  let posts = 0;
  h.mock.setSendScript(() => {
    posts += 1;
    return posts === 1 ? refused(40054010) : {};
  });
  const e = await h.sendAndFlush(h.at({ text: 'https://a.example/x 呢' }));
  assert.equal(h.state(e), 'completed:sent');
  assert.deepEqual(contents(h), [`${h.replyText}\n${WARN}`, `${removeUrls(h.replyText)}\n${WARN}`]);
  assert.deepEqual(warnLogs(h), ['sent']);
  assert.equal(counter(h), 1);
  h.mock.setSendScript(null);
  await ask(h);
  assert.equal(inRing(h, WARN), false);
  assert.equal(inRing(h, removeUrls('看这里 https://a.example/x 就行。')), true);
  await h.close();
});

test('a reply that never reaches delivery claims nothing', async () => {
  const h = await seamStack({ effective: eff80() });
  spend(h, 2400000);
  // The model's call failed.
  h.script = async () => ({ started: true, hostError: true, aborted: false, usage: h.usage });
  await h.sendAndFlush(h.at());
  assert.deepEqual(contents(h), [LINES.modelFailed]);
  assert.equal(counter(h), 0);
  assert.deepEqual(warnLogs(h), []);
  await h.close();
});

// ---- no store error may cost the answer ----

test('the gate\'s read of the day throws: no line, nothing claimed, and the reply goes out as written', async () => {
  const h = await seamStack({ effective: eff80() });
  spend(h, 2400000);
  const read = h.ledger.usedBefore;
  let thrown = 0;
  h.ledger.usedBefore = () => {
    thrown += 1;
    throw new Error('disk');
  };
  const e = await h.sendAndFlush(h.at());
  h.ledger.usedBefore = read;
  assert.equal(thrown, 1, 'positive control: the gate did read it');
  assert.equal(h.state(e), 'completed:sent');
  assert.deepEqual(contents(h), [h.replyText]);
  assert.equal(counter(h), 0);
  await ask(h);
  assert.equal(contents(h).at(-1), `${h.replyText}\n${WARN}`, 'control: with the read working, the line');
  await h.close();
});

test('the store throws at the claim: no line, and the reply goes out as written', async () => {
  const h = await seamStack({ effective: eff80() });
  spend(h, 2400000);
  const bump = h.store.bumpCounter;
  h.store.bumpCounter = (key, ...rest) => {
    if (key.startsWith('usage_warn:')) throw new Error('disk');
    return bump(key, ...rest);
  };
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'completed:sent');
  assert.deepEqual(contents(h), [h.replyText]);
  assert.deepEqual(drops(h), ['usage_warn_error']);
  assertWarnLogShape(h);
  h.store.bumpCounter = bump;
  await ask(h);
  assert.equal(contents(h).at(-1), `${h.replyText}\n${WARN}`, 'control: with the store working, the line');
  assert.equal(inRing(h, h.replyText), true, 'the first reply is in her memory');
  await h.close();
});

test('the store throws at the read before the claim: no line, and the reply goes out as written', async () => {
  const h = await seamStack({ effective: eff80() });
  spend(h, 2400000);
  const peek = h.store.peekCounter;
  h.store.peekCounter = (key) => {
    if (key.startsWith('usage_warn')) throw new Error('disk');
    return peek(key);
  };
  const e = await h.sendAndFlush(h.at());
  assert.equal(h.state(e), 'completed:sent');
  assert.deepEqual(contents(h), [h.replyText]);
  assert.deepEqual(drops(h), ['usage_warn_error']);
  h.store.peekCounter = peek;
  await h.close();
});

test('the store throws at the lookup after delivery: the reply ends as it did, and the counter stays spent', async () => {
  const h = await seamStack({ effective: eff80() });
  spend(h, 2400000);
  const sends = h.store.sendsForEvent;
  h.store.sendsForEvent = () => { throw new Error('disk'); };
  const e = await h.sendAndFlush(h.at());
  h.store.sendsForEvent = sends;
  assert.equal(h.state(e), 'completed:sent');
  assert.deepEqual(contents(h), [`${h.replyText}\n${WARN}`]);
  assert.deepEqual(warnLogs(h), ['unknown']);
  assert.equal(counter(h), 1);
  await ask(h);
  assert.equal(contents(h).at(-1), h.replyText, 'no second warning');
  assert.equal(inRing(h, h.replyText), true, 'positive control: the first reply reached her memory');
  assert.equal(inRing(h, WARN), false);
  await h.close();
});

test('the store throws at the give-back: the reply ends as it did, and the counter stays spent', async () => {
  const h = await seamStack({ effective: eff80({ qq: { maxPartChars: 100 } }) });
  spend(h, 2400000);
  h.replyText = 'a'.repeat(150);
  const paused = `group_paused:${h.store.key(GROUP_A)}`;
  h.mock.setSendScript(() => {
    h.store.setControl(paused, 'test', 'test');
    return {};
  });
  const q = h.store.q;
  h.store.q = (sql) => {
    if (/^DELETE FROM counters/.test(sql)) throw new Error('disk');
    return q(sql);
  };
  const e = await h.sendAndFlush(h.at());
  h.store.q = q;
  assert.equal(h.state(e), 'paused:paused');
  assert.deepEqual(contents(h), ['a'.repeat(100)], 'positive control: the first part went out');
  assert.deepEqual(warnLogs(h), ['unknown']);
  assert.equal(counter(h), 1, 'spent, not given back');
  await h.close();
});

// ---- the exit alone ----

// Two turns of one group handed to the exit side by side, which the gate's per-group queue never does.
function exitAlone(effective = eff80()) {
  const posts = [];
  const bot = { appId: 'FAKE-APP', api: { post: async (path, body) => { posts.push(body); return { id: `S${posts.length}` }; } } };
  const h = makeHarness({ effective, attach: false });
  const exit = createExit({ bot, store: h.store, policy: h.policy, getEffective: () => h.eff.current, log: h.log, now: h.now });
  let i = 0;
  const turn = (over = {}) => {
    i += 1;
    const t = {
      turnId: `turn-${i}`, eventKey: `event-${i}`, groupKey: h.store.key(GROUP_A), groupId: GROUP_A, messageId: `DIRECTMSG${i}`, senderId: MEMBER,
      cls: 'at', tier: 'addressed', required: true, inboundUrls: [], receivedAt: h.now(), msgTs: h.now(), deadlineAt: h.now() + 285000, ...over,
    };
    h.store.claimEvent({ eventKey: t.eventKey, groupKey: t.groupKey, msgTs: t.msgTs, receivedAt: t.receivedAt });
    h.store.transition(t.eventKey, ['received'], 'dispatching');
    exit.beginTurn(t);
    exit.collect(t.turnId, { text: '好的。' }, { kind: 'final' });
    return t;
  };
  return { h, exit, posts, turn };
}

test('the exit: two answers of one group finishing together claim once', async () => {
  const { h, exit, posts, turn } = exitAlone();
  const [a, b] = [turn(), turn()];
  const out = await Promise.all([exit.finishTurn(a.turnId, { usageWarn: true }), exit.finishTurn(b.turnId, { usageWarn: true })]);
  assert.deepEqual(out.map((o) => o.state), ['completed', 'completed']);
  assert.deepEqual(posts.map((p) => p.content).sort(), ['好的。', `好的。\n${WARN}`]);
  assert.deepEqual(out.map((o) => o.usageWarn).filter(Boolean), ['sent'], 'one of them carried it');
  assert.deepEqual(out.map((o) => o.posted), [['好的。'], ['好的。']], 'what the gate keeps as her words has no line');
  assert.equal(h.store.peekCounter(usageWarnCounter(h.store.key(GROUP_A), h.now())), 1);
  await h.close();
});

test('the exit: only when the gate asked, only on an answer someone asked for', async () => {
  const { h, exit, posts, turn } = exitAlone();
  const quiet = turn();
  assert.equal(Object.hasOwn(await exit.finishTurn(quiet.turnId), 'usageWarn'), false);
  const interject = turn({ cls: 'interject', tier: 'interject', required: false });
  assert.equal(Object.hasOwn(await exit.finishTurn(interject.turnId, { usageWarn: true }), 'usageWarn'), false);
  assert.deepEqual(posts.map((p) => p.content), ['好的。', '好的。']);
  assert.equal(h.store.peekCounter(usageWarnCounter(h.store.key(GROUP_A), h.now())), 0);
  const asked = turn();
  assert.equal((await exit.finishTurn(asked.turnId, { usageWarn: true })).usageWarn, 'sent', 'control');
  assert.equal(posts.at(-1).content, `好的。\n${WARN}`);
  await h.close();
});

// ---- the setting ----

test('budget.warnAtPercent: an integer from 0 to 99; clo apply writes 80 when it is not written', () => {
  const sample = () => JSON.parse(readFileSync(join(ROOT, 'tests', 'fixtures', 'render', 'config.sample.json'), 'utf8'));
  const errorsOf = (value) => {
    const cfg = sample();
    cfg.budget.warnAtPercent = value;
    return validateBusinessConfig(cfg, { env: {} }).errors.filter((e) => e.path === 'budget.warnAtPercent');
  };
  for (const ok of [0, 1, 80, 99]) assert.deepEqual(errorsOf(ok), [], String(ok));
  for (const bad of [100, -1, 80.5, '80', null, true]) {
    assert.deepEqual(errorsOf(bad), [{ path: 'budget.warnAtPercent', message: 'must be an integer from 0 to 99 (0 turns the warning off)' }], String(bad));
  }
  assert.deepEqual(validateBusinessConfig(sample(), { env: {} }).errors, [], 'positive control: the sample is valid without the key');
  const lock = { primary: { id: 'anthropic/claude-opus-5.5', selector: 'opus-latest', price: { inputPerM: 5, outputPerM: 20, cacheReadPerM: 1, cacheWritePerM: 1 } }, decision: { id: 'anthropic/claude-haiku-5.5', price: { inputPerM: 1, outputPerM: 5, cacheReadPerM: 1, cacheWritePerM: 1 } } };
  const paths = { repoRoot: ROOT, db: 'db', eventLog: 'log', systemPromptFile: 'sp' };
  const built = (value) => {
    const cfg = sample();
    if (value !== undefined) cfg.budget.warnAtPercent = value;
    return buildEffective(cfg, { paths, modelsLock: lock, env: {}, now: () => 0 }).budget.warnAtPercent;
  };
  assert.equal(USAGE_WARN_PERCENT_DEFAULT, 80);
  assert.deepEqual([built(undefined), built(0), built(55)], [80, 0, 55]);
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(join(ROOT, 'config.example.json'), 'utf8')).budget, 'warnAtPercent'), false, 'the example leaves it out, so the default is not pinned');
});

test('clo config: show explains it, set and unset apply it, a value out of range changes nothing', async () => {
  const r = makeRoot('usage-warn-config', baseConfig());
  cleanups.push(r.cleanup);
  const shown = await clo(r.root, ['config', 'show', 'budget']);
  assert.equal(shown.code, 0, shown.err);
  assert.match(shown.out, /budget\.warnAtPercent = 未写，默认 80\n {6}用量提醒：[^\n]*0 关掉[^\n]*每群每个上海日一次[^\n]*不单独发消息/);
  const set = await clo(r.root, ['config', 'set', 'budget.warnAtPercent', '50']);
  assert.equal(set.code, 0, `${set.out}${set.err}`);
  assert.equal(configOf(r.root).budget.warnAtPercent, 50);
  assert.equal(effectiveOf(r.root).budget.warnAtPercent, 50, 'applied');
  for (const bad of ['100', '-1', '80.5']) {
    assert.equal((await clo(r.root, ['config', 'set', 'budget.warnAtPercent', bad])).code, 1, bad);
    assert.equal(configOf(r.root).budget.warnAtPercent, 50, bad);
  }
  assert.equal((await clo(r.root, ['config', 'set', 'budget.warnAtPercent', '0'])).code, 0);
  assert.equal(effectiveOf(r.root).budget.warnAtPercent, 0);
  assert.equal((await clo(r.root, ['config', 'unset', 'budget.warnAtPercent'])).code, 0);
  assert.equal(Object.hasOwn(configOf(r.root).budget, 'warnAtPercent'), false);
  assert.equal(effectiveOf(r.root).budget.warnAtPercent, 80, 'back to the default');
});

// ---- the console ----

test('clo status: one line with the threshold, today\'s used share and the groups warned; off says off', async () => {
  const NOW = Date.parse('2026-12-22T04:00:00Z');
  const r = makeRoot('usage-warn-status', enabledConfig());
  cleanups.push(r.cleanup);
  const status = async () => (await clo(r.root, ['status'], { now: () => NOW })).out;
  const lineOf = (out) => out.split('\n').filter((l) => l.startsWith('用量提醒：'));
  assert.equal((await clo(r.root, ['apply'], { now: () => NOW })).code, 0);
  assert.equal(effectiveOf(r.root).budget.warnAtPercent, 80);
  const day = shanghaiDay(NOW);
  withDb(r.root, (store) => {
    store.q(`INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, run_gen, created_at, settled_at)
      VALUES ('spent', ?, ?, 'addressed', 'reply', 800000, 800000, 'settled', 'g', ?, ?)`).run(day, day, NOW, NOW);
    store.bumpCounter(usageWarnCounter(store.key(GROUP_ID), NOW), usageWarnExpiry(NOW), 1);
    store.bumpCounter(usageWarnCounter(store.key('ANOTHERGROUP'), NOW), usageWarnExpiry(NOW), 1);
    // Yesterday's, and a counter of another kind: neither is a group warned today.
    store.bumpCounter(usageWarnCounter(store.key('OLDGROUP'), NOW - 24 * HOUR), usageWarnExpiry(NOW - 24 * HOUR), 1);
    store.bumpCounter(`failline:${store.key(GROUP_ID)}:1`, NOW + HOUR, 5);
  }, { now: () => NOW });
  // The example config: a day of $2.5 and a chat Key limit of $1.6, on OpenRouter.
  const cfg = configOf(r.root);
  assert.deepEqual([cfg.budget.addressedUsd, cfg.budget.keyDailyLimitUsd], [2.5, 1.6], 'positive control: the example\'s figures');
  assert.deepEqual(lineOf(await status()), ['用量提醒：今天的用量到对话 Key 的日限额（它比 @ 那条线低，按它算）的 80% 之后，每个群的下一次回答末尾加一句提示，每群每天一次；现在已用 50%（不算还在进行的回合的预留）；今天已提醒 2 个群']);
  withDb(r.root, (store) => store.bumpCounter(usageWarnHoldCounter(NOW), usageWarnExpiry(NOW)), { now: () => NOW });
  assert.match(lineOf(await status())[0], /今天已提醒 2 个群；今天有一段带提醒的回复被 QQ 判定内容违规，今天所有群都不再加$/);
  assert.equal((await clo(r.root, ['config', 'set', 'budget.keyDailyLimitUsd', '3'], { now: () => NOW })).code, 0);
  assert.match(lineOf(await status())[0], /^用量提醒：今天的用量到今日额度（@ 那条线）的 80% 之后，[^\n]*现在已用 32%/);
  const json = JSON.parse((await clo(r.root, ['status', '--json'], { now: () => NOW })).out);
  assert.deepEqual(json.usageWarn, { percent: 80, on: true, usedPercent: 32, byKeyLimit: false, groupsWarned: 2, held: true });
  assert.equal((await clo(r.root, ['config', 'set', 'budget.warnAtPercent', '0'], { now: () => NOW })).code, 0);
  assert.deepEqual(lineOf(await status()), ['用量提醒：关（budget.warnAtPercent 是 0）']);
  // The line holds no id of a group and no key of one.
  const out = await status();
  assert.equal(out.includes(GROUP_ID), false);
});

test('clo status on Anthropic: the printed line says the provider\'s cap is not seen; on OpenRouter it does not', async () => {
  const printed = async (label, active) => {
    const r = makeRoot(label, active === 'anthropic' ? withProviders(enabledConfig(), { active, anthropicBaseUrl: 'http://127.0.0.1:9' }) : enabledConfig());
    cleanups.push(r.cleanup);
    if (active === 'anthropic') {
      recordProvider(r.root);
      writePriceBook(r.root);
      const lock = await clo(r.root, ['model', 'lock', '--provider', 'anthropic', '--confirm-price']);
      assert.equal(lock.code, 0, `${lock.out}${lock.err}`);
    } else {
      withDb(r.root, () => {});
    }
    assert.equal((await clo(r.root, ['apply'])).code, 0);
    const lines = (await clo(r.root, ['status'])).out.split('\n').filter((l) => l.startsWith('用量提醒：'));
    assert.equal(lines.length, 1, label);
    return lines[0];
  };
  assert.match(await printed('usage-warn-anthropic', 'anthropic'), /的 80% 之后.*直连 Anthropic 时提醒看不到服务方的上限/);
  const or = await printed('usage-warn-openrouter', 'openrouter');
  assert.match(or, /的 80% 之后/, 'control: the line is there');
  assert.doesNotMatch(or, /Anthropic/);
});

test('clo status, the line itself: off in its three forms, and on Anthropic it says the provider\'s cap is not seen', () => {
  const on = { percent: 80, on: true, usedPercent: 12, byKeyLimit: false, groupsWarned: 0, held: false };
  assert.equal(usageWarnLine(null, 'openrouter'), null, 'no database yet: no line');
  assert.equal(usageWarnLine({ ...on, percent: null, on: false }, 'openrouter'), '用量提醒：关（effective.json 里没有 budget.warnAtPercent；运行 clo apply 之后默认 80）');
  assert.equal(usageWarnLine({ ...on, percent: 0, on: false }, 'openrouter'), '用量提醒：关（budget.warnAtPercent 是 0）');
  assert.equal(usageWarnLine({ ...on, percent: 100, on: false }, 'openrouter'), '用量提醒：关（effective.json 里的 budget.warnAtPercent 是 100，不在 1 到 99 之间）');
  assert.equal(usageWarnLine(on, 'openrouter'), '用量提醒：今天的用量到今日额度（@ 那条线）的 80% 之后，每个群的下一次回答末尾加一句提示，每群每天一次；现在已用 12%（不算还在进行的回合的预留）；今天已提醒 0 个群');
  assert.equal(usageWarnLine({ ...on, usedPercent: null }, 'openrouter'), '用量提醒：今天的用量到今日额度（@ 那条线）的 80% 之后，每个群的下一次回答末尾加一句提示，每群每天一次；今天已提醒 0 个群', 'a figure that could not be read is left out');
  assert.equal(usageWarnLine(on, 'anthropic'), `${usageWarnLine(on, 'openrouter')}。直连 Anthropic 时提醒看不到服务方的上限：工作区月度上限或预付额度先用完的话，她会没有提醒就停`);
});

test('clo why: a sentence for each state of the line, each reason it was not added, and the alert', () => {
  for (const state of ['sent', 'uncertain', 'failed', 'not_sent', 'unknown']) {
    const said = stepOf({ event: 'usage_warn', state });
    assert.match(said, /用量提醒/, state);
    assert.doesNotMatch(said, /代码|\?/, state);
  }
  assert.match(stepOf({ event: 'usage_warn', state: 'sent' }), /^回复末尾加了用量提醒/);
  assert.match(stepOf({ event: 'usage_warn', state: 'not_sent' }), /下一次回答再加$/);
  assert.match(stepOf({ event: 'usage_warn', state: 'brand_new' }), /代码 brand_new/, 'planted: a new state is shown as itself');
  for (const reason of ['usage_warn_no_room', 'usage_warn_policy', 'usage_warn_unreadable', 'usage_warn_hold', 'usage_warn_error']) {
    assert.match(SEND_REASONS[reason], /^用量提醒/, reason);
    // The reply itself went out: the step must not read as a reply that was not sent.
    assert.match(stepOf({ event: 'exit_drop', reason }), /^用量提醒.*；回复照常$/, reason);
    assert.doesNotMatch(stepOf({ event: 'exit_drop', reason }), /没有发出/, reason);
  }
  assert.match(stepOf({ event: 'exit_drop', reason: 'member_line_no_room' }), /^没有发出：/, 'control: every other reason reads as before');
  assert.match(ALERT_TEXT.usage_warn_violation, /用量提醒/);
});
