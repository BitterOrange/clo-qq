// connectAccount, the connection run the bot process starts (src/bot/main.mjs): how a run that ends on an error is
// recorded. The real SDK against mock-qq and a real store. The latch through runBot is in bot-main.test.mjs.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, afterEach, test } from 'node:test';
import { checkStartLatch, closeFilePath, connectAccount } from '../../src/clo-plugin/lib/channels/qq/startup.js';
import { openStore } from '../../src/clo-plugin/lib/core/store.js';
import { tempDir } from '../fixtures/inbound.mjs';
import { startMockQq } from '../harness/mock-qq.mjs';

const mocks = [];
after(async () => {
  for (const m of mocks) await m.stop();
});

// A failed assertion must not leave a connection or a store open, or the test process never exits.
const live = [];
const stores = [];
afterEach(() => {
  for (const c of live.splice(0)) c.abort();
  for (const s of stores.splice(0)) s.close();
});

const until = async (cond, what, ms = 15000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};

async function ends(run, what, ms = 15000) {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new assert.AssertionError({ message: `${what}: still running after ${ms} ms` })), ms);
  });
  try {
    return await Promise.race([run, late]);
  } finally {
    clearTimeout(timer);
  }
}

async function mockQq() {
  const m = await startMockQq();
  mocks.push(m);
  return m;
}

function site() {
  const dir = tempDir('clo-connect-');
  const dbPath = join(dir, 'clo.db');
  const store = openStore(dbPath);
  stores.push(store);
  return { dbPath, store };
}

// signal: the abort signal handed to the run. The default one is aborted after the test.
function connect(qq, { store, dbPath }, { signal } = {}) {
  const ctl = new AbortController();
  live.push(ctl);
  const logs = [];
  const statuses = [];
  const run = connectAccount({
    account: { appId: 'APP', clientSecret: 'SECRET-FAKE', accountId: 'default', apiBaseUrl: qq.base, tokenBaseUrl: qq.base },
    abortSignal: signal ?? ctl.signal,
    gate: { onInbound: async () => {}, attachExit: () => {} },
    exitDeps: { store, policy: {}, getEffective: () => null, log: () => {} },
    onExit: () => {},
    onStatus: (s) => statuses.push(s),
    store,
    log: (event, data) => logs.push({ event, ...data }),
    dbPath,
    userAgent: 'test',
  });
  return { ctl, run, logs, connected: () => statuses.at(-1)?.connected === true };
}

const alertKinds = (store) => store.q('SELECT kind FROM alerts').all().map((a) => a.kind);

test('a failure that is not a close: the connection_failed alert and outcome failed; an aborted run ends with neither (control)', async () => {
  const qq = await mockQq();
  // Control: the same site connects and an abort ends the run as ended, with no alert.
  const ok = site();
  const good = connect(qq, ok);
  await until(good.connected, 'connected');
  good.ctl.abort();
  assert.deepEqual(await ends(good.run, 'an aborted run'), { outcome: 'ended' });
  assert.deepEqual(alertKinds(ok.store), []);

  // The token request fails once, and a signal that cannot be listened to makes the wait before the retry throw: an
  // error with no close code.
  const s = site();
  const opened = qq.opened();
  qq.failToken(1);
  const bad = connect(qq, s, { signal: { aborted: false } });
  assert.deepEqual(await ends(bad.run, 'a non-close failure'), { outcome: 'failed' });
  assert.deepEqual(alertKinds(s.store), ['connection_failed']);
  assert.equal(qq.opened(), opened, 'the failed run opened no connection');
  const failed = bad.logs.find((l) => l.event === 'connection_error');
  assert.equal(failed?.kind, 'TypeError', 'the log names the class of the error and nothing from its message');
  assert.equal(s.store.getControl('terminal_close'), null, 'not a latch: the next start may connect');
  assert.equal(checkStartLatch({ store: s.store, dbPath: s.dbPath, log: () => {} }), null);
});

test('a non-close failure whose alert cannot be written still ends as failed', async () => {
  const qq = await mockQq();
  const s = site();
  qq.failToken(1);
  s.store.addAlert = () => { throw new Error('database is locked'); };
  const bad = connect(qq, s, { signal: { aborted: false } });
  assert.deepEqual(await ends(bad.run, 'a non-close failure with no alert'), { outcome: 'failed' });
  assert.ok(bad.logs.some((l) => l.event === 'connection_error'));
});

// What a restart depends on: with the store refusing the write, the code has to be on file when the run resolves.
test('4914 with the database not writable: the code stays in the latch file, and the next start moves it into the store', async () => {
  const qq = await mockQq();
  const log = () => {};
  // Control: with the store working, the same close leaves the code in the store and no file behind.
  const ok = site();
  const good = connect(qq, ok);
  await until(good.connected, 'connected');
  qq.closeAll(4914);
  assert.deepEqual(await ends(good.run, '4914 with the store working'), { outcome: 'fatal', closeCode: 4914 });
  assert.equal(String(ok.store.getControl('terminal_close')), '4914');
  assert.equal(existsSync(closeFilePath(ok.dbPath)), false, 'control: the file is dropped once the store holds the code');

  const s = site();
  const c = connect(qq, s);
  await until(c.connected, 'connected');
  const realSet = s.store.setControl;
  const realAlert = s.store.addAlert;
  s.store.setControl = (key, ...rest) => {
    if (key === 'terminal_close') throw new Error('database is locked');
    return realSet(key, ...rest);
  };
  s.store.addAlert = () => { throw new Error('database is locked'); };
  qq.closeAll(4914);
  assert.deepEqual(await ends(c.run, '4914 with the store locked'), { outcome: 'fatal', closeCode: 4914 });
  assert.equal(s.store.getControl('terminal_close'), null, 'the store holds no latch');
  assert.ok(existsSync(closeFilePath(s.dbPath)), 'the code survived outside the database');
  assert.equal(readFileSync(closeFilePath(s.dbPath), 'utf8').trim(), '4914');
  assert.ok(c.logs.some((l) => l.event === 'status_error' && l.reason === 'terminal_close'));

  // A new process: nothing in memory (another site is not refused), the store writable again. Only the file refuses.
  const other = site();
  assert.equal(checkStartLatch({ store: other.store, dbPath: other.dbPath, log }), null, 'the code is not kept in memory');
  s.store.setControl = realSet;
  s.store.addAlert = realAlert;
  assert.equal(String(checkStartLatch({ store: s.store, dbPath: s.dbPath, log })), '4914', 'the start is refused from the file');
  assert.equal(String(s.store.getControl('terminal_close')), '4914', 'the code moved into the store');
  assert.deepEqual(alertKinds(s.store), ['terminal_close']);
  assert.equal(existsSync(closeFilePath(s.dbPath)), false, 'and the file is gone');
  assert.equal(String(checkStartLatch({ store: s.store, dbPath: s.dbPath, log })), '4914', 'still latched, now by the store');
});

// Last in this file: the last-resort latch lasts as long as the module instance, which is the point.
test('4915 with neither the database nor the file writable: the outcome is fatal and this process refuses to start again', async () => {
  const qq = await mockQq();
  const s = site();
  const log = () => {};
  assert.equal(checkStartLatch({ store: s.store, dbPath: s.dbPath, log }), null, 'control: nothing latched before the close');
  // A directory where the latch file's temporary copy goes: the file cannot be written.
  mkdirSync(`${closeFilePath(s.dbPath)}.tmp`);
  const c = connect(qq, s);
  await until(c.connected, 'connected');
  const realSet = s.store.setControl;
  s.store.setControl = (key, ...rest) => {
    if (key === 'terminal_close') throw new Error('database is locked');
    return realSet(key, ...rest);
  };
  s.store.addAlert = () => { throw new Error('database is locked'); };
  qq.closeAll(4915);
  assert.deepEqual(await ends(c.run, '4915 with nowhere to save the code'), { outcome: 'fatal', closeCode: 4915 });
  assert.equal(s.store.getControl('terminal_close'), null, 'the store holds no latch');
  assert.equal(existsSync(closeFilePath(s.dbPath)), false, 'nor does the file');
  assert.ok(c.logs.some((l) => l.event === 'status_error' && l.reason === 'terminal_close'));
  // What the bot asks before it connects: the code kept in memory still refuses.
  assert.equal(checkStartLatch({ store: s.store, dbPath: s.dbPath, log }), 4915);
  // It is this process's memory, not the site: another site with nothing on record is refused as well.
  const other = site();
  assert.equal(checkStartLatch({ store: other.store, dbPath: other.dbPath, log }), 4915);
});
