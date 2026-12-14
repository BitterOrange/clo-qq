// Operations for a long run: log rotation by size and age, the janitor's bound on unread alerts, clo alerts list and
// ack, the text cap of clo status, and clo alerts push to a failure webhook. The webhook is a local mock receiver on
// 127.0.0.1 only: nothing is sent anywhere real (the owner has no webhook server yet). No .env value is printed.
import assert from 'node:assert/strict';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { foldAlerts, PUSH_MARK, PUSH_MAX_POSTS, webhookUrlProblem } from '../../src/cli/alerts.mjs';
import { ensureOwnEnvClean, ownEnv, ownEnvForCheck } from '../../src/cli/lifecycle.mjs';
import { rotateLog, rotateRuntimeLogs } from '../../src/clo-plugin/lib/core/logRotate.js';
import { rotateLogs } from '../../src/clo-plugin/lib/channels/qq/startup.js';
import { openStore } from '../../src/clo-plugin/lib/core/store.js';
import { clo, makeRoot, withDb } from './_cli-helper.mjs';

const DAY = 86400000;
const temps = [];
const cleanups = [];
after(() => {
  temps.forEach((d) => rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  cleanups.forEach((c) => c());
});
const tempDir = () => {
  const d = mkdtempSync(join(tmpdir(), 'clo-ops-'));
  temps.push(d);
  return d;
};
const root = (label) => {
  const r = makeRoot(label);
  cleanups.push(r.cleanup);
  return r.root;
};
const RETENTION = { eventDays: 14, sendDays: 14, reservationDays: 90 };

// ---- log rotation ----

test('rotation by size shifts the generations and keeps at most keep of them', () => {
  const dir = tempDir();
  const file = join(dir, 'events.jsonl');
  for (let i = 1; i <= 4; i += 1) {
    writeFileSync(file, `${'x'.repeat(200)}${i}\n`);
    const r = rotateLog(file, { maxBytes: 100, keep: 3 });
    assert.equal(r.rotated, true, `round ${i}`);
    assert.equal(r.error, null);
    assert.equal(existsSync(file), false, 'renamed away');
  }
  assert.match(readFileSync(`${file}.1`, 'utf8'), /4\n$/, 'newest in .1');
  assert.match(readFileSync(`${file}.3`, 'utf8'), /2\n$/);
  assert.equal(existsSync(`${file}.4`), false, 'the oldest went past keep');
  writeFileSync(file, 'small\n');
  assert.equal(rotateLog(file, { maxBytes: 100, keep: 3 }).rotated, false, 'control: a small file stays');
  assert.equal(readFileSync(file, 'utf8'), 'small\n');
});

test('copy mode truncates in place, and an open O_APPEND writer goes on at the new end', () => {
  const dir = tempDir();
  const file = join(dir, 'gateway.log');
  const fd = openSync(file, 'a');
  try {
    writeSync(fd, `${'y'.repeat(300)}\n`);
    const r = rotateLog(file, { maxBytes: 100, keep: 2, mode: 'copy' });
    assert.equal(r.rotated, true);
    assert.equal(statSync(file).size, 0, 'truncated');
    assert.equal(statSync(`${file}.1`).size, 301, 'copied whole');
    writeSync(fd, 'after\n');
    assert.equal(readFileSync(file, 'utf8'), 'after\n', 'no hole of zeros before the new line');
  } finally {
    closeSync(fd);
  }
});

test('rotation by age of the first line, and generations last written before logDays go', () => {
  const dir = tempDir();
  const file = join(dir, 'events.jsonl');
  const at = Date.now();
  writeFileSync(file, `${JSON.stringify({ event: 'x', t: at - 40 * DAY })}\n`);
  const r = rotateRuntimeLogs({ eventLog: file, logDays: 30, now: () => at });
  assert.equal(r.events.rotated, true, 'first entry older than 30 days');
  assert.equal(r.output, null);
  writeFileSync(file, `${JSON.stringify({ event: 'x', t: at - 5 * DAY })}\n`);
  assert.equal(rotateRuntimeLogs({ eventLog: file, logDays: 30, now: () => at }).events.rotated, false, 'control: a young file stays');
  assert.ok(existsSync(`${file}.1`), 'positive control: the generation is there');
  const old = (at - 31 * DAY) / 1000;
  utimesSync(`${file}.1`, old, old);
  const pruned = rotateRuntimeLogs({ eventLog: file, logDays: 30, now: () => at });
  assert.equal(pruned.events.removed, 1);
  assert.equal(existsSync(`${file}.1`), false);
  assert.ok(existsSync(file), 'the current file is never removed for its age');
});

test('a rotation that fails does not throw, and the bot janitor logs it by kind only', () => {
  const dir = tempDir();
  const file = join(dir, 'events.jsonl');
  writeFileSync(file, 'z'.repeat(500));
  // file.1 is a folder with something in it: neither the shift nor the rename can get past it.
  mkdirSync(join(`${file}.1`, 'busy'), { recursive: true });
  const r = rotateLog(file, { maxBytes: 100, keep: 1 });
  assert.equal(r.rotated, false);
  assert.equal(r.error, 'rotate');
  assert.equal(statSync(file).size, 500, 'left as it was');
  // The bot's own call (keep 5): the first entry is 40 days old, and .4 and .5 are folders in the way of the shift.
  writeFileSync(file, `${JSON.stringify({ event: 'x', t: Date.now() - 40 * DAY })}\n`);
  rmSync(`${file}.1`, { recursive: true });
  for (const n of [4, 5]) mkdirSync(join(`${file}.${n}`, 'busy'), { recursive: true });
  const lines = [];
  const out = rotateLogs({ paths: { eventLog: file }, retention: { logDays: 30 } }, (event, data) => lines.push({ event, ...data }));
  assert.equal(out.events.error, 'rotate');
  assert.deepEqual(lines, [{ event: 'log_rotate_error', reason: 'rotate' }]);
  for (const n of [4, 5]) rmSync(`${file}.${n}`, { recursive: true });
  const lines2 = [];
  rotateLogs({ paths: { eventLog: file }, retention: { logDays: 30 } }, (event, data) => lines2.push({ event, ...data }));
  assert.deepEqual(lines2, [{ event: 'log_rotated', count: 1 }], 'control: it rotates once the way is clear');
});

test('the janitor drops unread alerts after reservationDays and keeps newer ones', () => {
  const dir = tempDir();
  let at = Date.now() - 100 * DAY;
  const store = openStore(join(dir, 'clo.db'), { now: () => at });
  try {
    const old = store.addAlert('send_uncertain', {});
    at = Date.now();
    const fresh = store.addAlert('send_uncertain', {});
    store.janitor(at, RETENTION);
    const ids = store.listAlerts().map((a) => a.id);
    assert.ok(ids.includes(fresh), 'positive control: the new one stays');
    assert.equal(ids.includes(old), false, 'the 100-day-old unread one went');
  } finally {
    store.close();
  }
});

test('retention.logDays is optional, defaults to 30 and must be in range', async () => {
  const r = root('logdays');
  assert.equal((await clo(r, ['apply'])).code, 0);
  const eff = JSON.parse(readFileSync(join(r, '.runtime', 'clo', 'effective.json'), 'utf8'));
  assert.equal(eff.retention.logDays, 30);
  const cfg = JSON.parse(readFileSync(join(r, 'config.json'), 'utf8'));
  cfg.retention.logDays = 0;
  writeFileSync(join(r, 'config.json'), JSON.stringify(cfg));
  const bad = await clo(r, ['apply']);
  assert.notEqual(bad.code, 0);
  assert.match(bad.err + bad.out, /retention\.logDays/);
  cfg.retention.logDays = 60;
  writeFileSync(join(r, 'config.json'), JSON.stringify(cfg));
  assert.equal((await clo(r, ['apply'])).code, 0, 'control: a value in range');
  assert.equal(JSON.parse(readFileSync(join(r, '.runtime', 'clo', 'effective.json'), 'utf8')).retention.logDays, 60);
});

// ---- alerts list, ack, status ----

test('clo alerts ack: one id leaves the others; --kind takes only that kind; unknown ids are named', async () => {
  const r = root('ack');
  const ids = withDb(r, (s) => [s.addAlert('send_uncertain', {}), s.addAlert('paid_paused', {}), s.addAlert('paid_paused', {})]);
  const one = await clo(r, ['alerts', 'ack', String(ids[0])]);
  assert.equal(one.code, 0, one.err);
  let unread = withDb(r, (s) => s.listAlerts({ unackedOnly: true }).map((a) => a.id));
  assert.deepEqual(unread, [ids[1], ids[2]], 'positive control: the others are still unread');
  const listed = await clo(r, ['alerts', 'list']);
  assert.match(listed.out, new RegExp(`#${ids[1]} `));
  assert.doesNotMatch(listed.out, new RegExp(`#${ids[0]} `), 'list shows unread only');
  assert.match((await clo(r, ['alerts', 'list', '--all'])).out, /（已读）/);
  const missing = await clo(r, ['alerts', 'ack', '999']);
  assert.match(missing.out, /999/);
  assert.equal((await clo(r, ['alerts', 'ack', 'x1'])).code, 1, 'an id is a positive integer');
  const kind = await clo(r, ['alerts', 'ack', '--kind', 'paid_paused']);
  assert.match(kind.out, /2 条/);
  unread = withDb(r, (s) => s.listAlerts({ unackedOnly: true }));
  assert.deepEqual(unread, []);
  const later = withDb(r, (s) => s.addAlert('notice_rate', {}));
  assert.match((await clo(r, ['alerts', 'ack', '--all'])).out, /1 条/);
  assert.deepEqual(withDb(r, (s) => s.listAlerts({ unackedOnly: true })), []);
  assert.ok(withDb(r, (s) => s.listAlerts()).some((a) => a.id === later && a.ackedAt), 'acked, not deleted');
});

test('clo status lists the newest 20 unread alerts as text and --ack takes exactly those; --json has all', async () => {
  const r = root('status-cap');
  // Distinct kinds, so the hourly cap of one kind does not fold them.
  const ids = withDb(r, (s) => Array.from({ length: 25 }, (_, i) => s.addAlert(`kind_${i}`, {})));
  const json = JSON.parse((await clo(r, ['status', '--json'])).out);
  assert.equal(json.db.alerts.length, 25, '--json keeps the whole list');
  const text = await clo(r, ['status', '--ack']);
  assert.match(text.out, /另有 5 条更早的未读告警/);
  assert.match(text.out, new RegExp(`#${ids[24]} `));
  assert.doesNotMatch(text.out, new RegExp(`#${ids[0]} `), 'the oldest are not listed');
  assert.match(text.out, /已把 20 条告警/);
  const unread = withDb(r, (s) => s.listAlerts({ unackedOnly: true }).map((a) => a.id));
  assert.deepEqual(unread, ids.slice(0, 5), 'the five not shown stay unread');
});

// ---- the failure webhook ----

function receiver(status = 200) {
  const got = [];
  const srv = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      got.push({ url: req.url, headers: req.headers, body });
      res.statusCode = srv.status;
      res.end('receiver text that must never be shown');
    });
  });
  srv.status = status;
  srv.got = got;
  return new Promise((res) => srv.listen(0, '127.0.0.1', () => {
    cleanups.push(() => srv.close());
    res(srv);
  }));
}
const TOKEN = 'SECRET-HOOK-TOKEN-0123456789';
const hookUrl = (srv) => `http://127.0.0.1:${srv.address().port}/hook/${TOKEN}`;
const setHook = (r, url) => writeFileSync(join(r, '.env'), `${readFileSync(join(r, '.env'), 'utf8')}CLO_ALERT_WEBHOOK_URL=${url}\n`, { mode: 0o600 });
const push = (r) => clo(r, ['alerts', 'push'], { fetch: globalThis.fetch });

test('no CLO_ALERT_WEBHOOK_URL: push sends nothing; with it: one request per kind with only kind and time', async () => {
  const srv = await receiver();
  const r = root('push');
  withDb(r, (s) => {
    s.addAlert('send_uncertain', { eventKey: 'ek-1234567890', groupKey: 'gk-0987654321' });
    s.addAlert('send_uncertain', { eventKey: 'ek-2' });
    s.addAlert('paid_paused', { reason: 'crash_unsettled' });
  });
  const none = await push(r);
  assert.equal(none.code, 0, none.err);
  assert.match(none.out, /没有配置故障 webhook/);
  assert.equal(srv.got.length, 0, 'no address: no request');

  setHook(r, hookUrl(srv));
  const sent = await push(r);
  assert.equal(sent.code, 0, sent.err);
  assert.equal(srv.got.length, 2, 'positive control: with the address, one request per kind');
  for (const g of srv.got) {
    const body = JSON.parse(g.body);
    assert.deepEqual(Object.keys(body).sort(), ['at', 'kind']);
    assert.match(body.at, /^\d{4}-\d\d-\d\dT/);
    assert.doesNotMatch(g.body, /ek-|gk-|crash_unsettled|eventKey|groupKey/);
    assert.equal(g.headers['user-agent'], 'clo-qq/1');
  }
  assert.deepEqual(srv.got.map((g) => JSON.parse(g.body).kind), ['send_uncertain', 'paid_paused']);
  // The detail is in clo.db, so the body leaving it out is a choice, not an empty alert.
  assert.ok(withDb(r, (s) => s.listAlerts()).some((a) => a.detail.eventKey === 'ek-1234567890'), 'positive control: the detail exists');
  assert.equal(withDb(r, (s) => s.listAlerts({ unackedOnly: true })).length, 3, 'a push does not acknowledge');
  const again = await push(r);
  assert.match(again.out, /没有新的告警/);
  assert.equal(srv.got.length, 2, 'the mark moved: nothing twice');

  const log = readFileSync(join(r, '.runtime', 'logs', 'events.jsonl'), 'utf8');
  assert.match(log, /"event":"alert_push"/, 'positive control: the push was logged');
  for (const text of [none.out, none.err, sent.out, sent.err, again.out, log]) {
    assert.ok(!text.includes(TOKEN) && !text.includes('127.0.0.1:'), 'the address is never shown or logged');
    assert.ok(!text.includes('receiver text'), 'the receiver body is never shown');
  }
});

test('a receiver that answers 500 leaves the mark, so the next run sends again; too many kinds are capped', async () => {
  const srv = await receiver(500);
  const r = root('push-500');
  setHook(r, hookUrl(srv));
  withDb(r, (s) => s.addAlert('send_uncertain', {}));
  const fail = await push(r);
  assert.equal(fail.code, 1);
  assert.match(fail.err, /HTTP 500/);
  assert.ok(!fail.err.includes(TOKEN));
  assert.equal(withDb(r, (s) => s.getControl(PUSH_MARK)), null, 'not advanced');
  srv.status = 204;
  assert.equal((await push(r)).code, 0);
  assert.equal(srv.got.length, 2, 'sent again');
  assert.notEqual(withDb(r, (s) => s.getControl(PUSH_MARK)), null, 'advanced after a 2xx');

  srv.got.length = 0;
  withDb(r, (s) => { for (let i = 0; i < PUSH_MAX_POSTS + 3; i += 1) s.addAlert(`many_${i}`, {}); });
  assert.equal((await push(r)).code, 0);
  assert.equal(srv.got.length, PUSH_MAX_POSTS + 1);
  assert.equal(JSON.parse(srv.got.at(-1).body).kind, 'alerts_truncated');
});

test('the address must be https (test mode also takes plain http on loopback); a bad one is named, never shown', async () => {
  assert.equal(webhookUrlProblem('https://hooks.example/abc', {}), null);
  assert.match(webhookUrlProblem('http://hooks.example/abc', {}), /https/);
  assert.match(webhookUrlProblem('http://127.0.0.1:1/x', {}), /https/, 'outside test mode loopback http is refused too');
  assert.equal(webhookUrlProblem('http://127.0.0.1:1/x', { CLO_TEST_ROOT: '/t' }), null);
  assert.match(webhookUrlProblem('https://u:p@hooks.example/', {}), /用户名或密码/);
  assert.match(webhookUrlProblem('not a url', {}), /不是一个网址/);

  const r = root('push-bad');
  setHook(r, `http://hooks.example/${TOKEN}`);
  const res = await push(r);
  assert.equal(res.code, 1);
  assert.match(res.err, /CLO_ALERT_WEBHOOK_URL 必须是 https/);
  assert.ok(!res.err.includes(TOKEN) && !res.out.includes(TOKEN));
  const doc = await clo(r, ['doctor', '--json']);
  const check = JSON.parse(doc.out).checks.find((c) => c.id === 'alert_webhook');
  assert.equal(check.ok, false);
  assert.equal(check.severity, 'warn', 'an optional channel never blocks a start');
  assert.ok(!doc.out.includes(TOKEN));
});

test('folding: one entry per kind with its newest time, above the mark only', () => {
  const alerts = [{ id: 1, at: 10, kind: 'a' }, { id: 2, at: 20, kind: 'b' }, { id: 3, at: 30, kind: 'a' }, { id: 4, at: 40, kind: 'BAD kind' }];
  assert.deepEqual(foldAlerts(alerts, 0), { kinds: [{ kind: 'a', at: 30 }, { kind: 'b', at: 20 }, { kind: 'alert', at: 40 }], top: 4 });
  assert.deepEqual(foldAlerts(alerts, 2), { kinds: [{ kind: 'a', at: 30 }, { kind: 'alert', at: 40 }], top: 4 });
});

test('the webhook address never reaches the bot process', () => {
  const paths = { repoRoot: '/r', runtime: '/r/.runtime', home: '/r/.runtime/home', effectiveJson: '/r/.runtime/clo/effective.json' };
  const parent = { PATH: '/bin', CLO_ALERT_WEBHOOK_URL: 'https://hooks.example/x' };
  const child = ownEnv(paths, parent, { secrets: { CLO_ALERT_WEBHOOK_URL: 'https://hooks.example/x' } });
  assert.equal('CLO_ALERT_WEBHOOK_URL' in child, false);
  assert.ok(!Object.values(child).includes('https://hooks.example/x'));
  assert.equal('CLO_ALERT_WEBHOOK_URL' in ownEnvForCheck(paths, parent), false);
  assert.deepEqual(ensureOwnEnvClean({ CLO_ALERT_WEBHOOK_URL: 'x', PATH: '/bin' }), ['CLO_ALERT_WEBHOOK_URL'], 'and a check would flag it');
});
