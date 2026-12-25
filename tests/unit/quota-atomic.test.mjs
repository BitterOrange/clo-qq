// Two real processes race on one real SQLite file. Nothing here is simulated.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { openStore } from '../../src/clo-plugin/lib/core/store.js';
import { NODE } from '../harness/platform.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const core = (f) => pathToFileURL(join(ROOT, 'src', 'clo-plugin', 'lib', 'core', f)).href;
const dir = mkdtempSync(join(tmpdir(), 'clo-quota-'));
after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
const LIMITS = { cooldownMs: 0, perHour: 1000, perDay: 1000, leaseMs: 120000 };

const WORKER = `
import { openStore } from ${JSON.stringify(core('store.js'))};
import { createLedger } from ${JSON.stringify(core('ledger.js'))};
const job = JSON.parse(process.argv[2]);
if (job.kind === 'open') while (Date.now() < job.startAt) { /* barrier before the first touch of the file */ }
const store = openStore(job.db, { runGen: job.name });
const eff = { budget: { dailyUsd: 2.5, interjectUsd: 0.75, searchUsd: 2.1, namedUsd: 2.25, addressedUsd: 2.5 } };
const ledger = createLedger({ store, getEffective: () => eff, fetch: async () => { throw new Error('no network'); }, getKey: () => null });
// Search: the own runtime, search on, a locked price (one hold is 26000 micros), at most 10 a day.
const searchEff = {
  runtime: 'own', mode: 'live', openrouter: { baseUrl: 'http://127.0.0.1:9/api/v1' },
  budget: { ...eff.budget, searchUsd: job.searchUsd ?? 2.1 },
  search: { provider: 'openrouter-sonar', model: 'perplexity/sonar-pro', baseUrl: 'http://127.0.0.1:9/api/v1', perAnswer: 2, perDay: 10, maxTokens: 600, resultMaxChars: 1500, queryMaxChars: 80, searchMs: 20000, price: { inputPerM: 3, outputPerM: 15, requestUsd: 0.005 } },
};
const searchLedger = createLedger({ store, getEffective: () => searchEff, fetch: async () => { throw new Error('no network'); }, getKey: () => null, runtime: 'own' });
while (Date.now() < job.startAt) { /* barrier: both processes start together */ }
const out = { attempts: 0, won: 0, ids: [], refused: {} };
// The hold of a turn still running stops no other one (2026-12-25), so each hold here ends with its cost unknown, in the
// transaction that took it: counted in full from the moment the other process can see it.
const ended = (take) => store.tx(() => {
  const r = take();
  if (r.ok) ledger.markUnsettled(r.id);
  return r;
});
for (let i = 0; i < job.iterations; i += 1) {
  let r;
  out.attempts += 1;
  if (job.kind === 'claim') {
    r = store.claimInterject({ groupKey: 'G', eventKey: job.name + i, limits: ${JSON.stringify(LIMITS)} });
    if (r.ok) out.ids.push(r.id);
  } else if (job.kind === 'reserve') {
    r = ended(() => ledger.reserve({ tier: 'interject', category: 'decision', heldMicros: 10000, eventKey: job.name + i }));
  } else if (job.kind === 'search') {
    r = ended(() => searchLedger.claimSearch({ eventKey: job.name + i }));
  } else if (job.kind === 'counter') {
    r = store.bumpCounter('name_dec:G:1', Date.now() + 3600000, 25);
  } else if (job.kind === 'open') {
    r = store.claimEvent({ eventKey: 'same', groupKey: 'G', receivedAt: Date.now() });
    r = { ok: r.fresh, reason: 'dup' };
  } else if (job.kind === 'parts') {
    r = store.insertSendParts({ eventKey: job.name + i, groupKey: 'G', kind: 'reply', parts: [{ textSha: 'a' }, { textSha: 'b' }], rate: { accountPerMin: 1000, accountPerHour: 1000, groupPerMin: 40 } });
  }
  if (r.ok) out.won += 1;
  else out.refused[r.reason ?? 'max'] = (out.refused[r.reason ?? 'max'] ?? 0) + 1;
}
store.close();
process.stdout.write(JSON.stringify(out));
`;
const workerFile = join(dir, 'worker.mjs');
writeFileSync(workerFile, WORKER);

function race(kind, iterations, db = join(dir, `${kind}.db`), extra = {}) {
  if (kind !== 'open') openStore(db, { runGen: 'prep' }).close();
  const startAt = Date.now() + 1500;
  const run = (name) => new Promise((res, rej) => {
    const child = spawn(NODE, [workerFile, JSON.stringify({ db, name, kind, iterations, startAt, ...extra })], {
      cwd: dir,
      env: { SystemRoot: process.env.SystemRoot, NODE_NO_WARNINGS: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('exit', (code) => (code === 0 ? res(JSON.parse(out)) : rej(new Error(`worker ${name} exit ${code}: ${err}`))));
  });
  return Promise.all([run('a'), run('b')]).then((results) => ({ results, db }));
}

test('private Node is what runs these', () => {
  assert.equal(resolve(process.execPath).toLowerCase(), NODE.toLowerCase());
});

test('two processes creating the same new database both succeed and share one salt', { timeout: 60000 }, async () => {
  const { results, db } = await race('open', 1);
  const [a, b] = results;
  assert.equal(a.attempts + b.attempts, 2);
  assert.equal(a.won + b.won, 1, 'one event row, one winner');
  const store = openStore(db, { runGen: 'check' });
  assert.equal(store.q("SELECT COUNT(*) AS n FROM meta WHERE key='hmac_salt'").get().n, 1);
  store.close();
});

test('interject claim: exactly one process wins a group while the lease lives', { timeout: 60000 }, async () => {
  const { results, db } = await race('claim', 50);
  const [a, b] = results;
  assert.equal(a.attempts + b.attempts, 100, 'both processes really ran');
  assert.equal(a.won + b.won, 1);
  assert.equal((a.refused.inflight ?? 0) + (b.refused.inflight ?? 0), 99);
  const store = openStore(db, { runGen: 'check' });
  assert.equal(store.q("SELECT COUNT(*) AS n FROM interject_log WHERE status='claimed'").get().n, 1);
  store.close();
});

test('tier reservation: the cap holds across processes, and both had to be refused', { timeout: 60000 }, async () => {
  const { results, db } = await race('reserve', 60);
  const [a, b] = results;
  assert.equal(a.won + b.won, 75, '$0.75 at $0.01 each');
  assert.equal((a.refused.tier ?? 0) + (b.refused.tier ?? 0), 45);
  const store = openStore(db, { runGen: 'check' });
  assert.equal(store.q('SELECT SUM(held_micros) AS m FROM reservations').get().m, 750000);
  store.close();
});

test('search: two processes making 12 claims get exactly the 10 a day, one row and one count each', { timeout: 60000 }, async () => {
  const { results, db } = await race('search', 6);
  const [a, b] = results;
  assert.equal(a.attempts + b.attempts, 12);
  assert.equal(a.won + b.won, 10);
  assert.equal((a.refused.day_cap ?? 0) + (b.refused.day_cap ?? 0), 2);
  const store = openStore(db, { runGen: 'check' });
  const rows = store.q("SELECT COUNT(*) AS n, SUM(held_micros) AS m FROM reservations WHERE tier='search' AND provider='search'").get();
  assert.equal(rows.n, 10);
  assert.equal(rows.m, 10 * 26000);
  const counter = store.q("SELECT value FROM counters WHERE key LIKE 'search_day:%'").all();
  assert.deepEqual(counter.map((c) => c.value), [10], 'the day count is the number of rows');
  store.close();
});

test('search: a hold the budget refuses rolls its count back in each process, so the count matches the rows', { timeout: 60000 }, async () => {
  // Room for 7 holds of $0.026 (a hold goes while the spend before it, 6 x 0.026 = 0.156, is below the line; the 8th
  // would start at 0.182), fewer than the 10 a day the count would allow.
  const { results, db } = await race('search', 6, join(dir, 'search-budget.db'), { searchUsd: 0.17 });
  const [a, b] = results;
  assert.equal(a.won + b.won, 7);
  assert.equal((a.refused.total ?? 0) + (b.refused.total ?? 0), 5, 'refused by the budget, not by the count');
  const store = openStore(db, { runGen: 'check' });
  assert.equal(store.q("SELECT COUNT(*) AS n FROM reservations WHERE tier='search'").get().n, 7);
  assert.deepEqual(store.q("SELECT value FROM counters WHERE key LIKE 'search_day:%'").all().map((c) => c.value), [7], 'the refused five took no count');
  assert.equal(store.q("SELECT COUNT(*) AS n FROM counters WHERE key LIKE 'search_event:%'").get().n, 7, 'nor a per-answer count');
  store.close();
});

test('counter cap holds across processes', { timeout: 60000 }, async () => {
  const { results, db } = await race('counter', 20);
  const [a, b] = results;
  assert.equal(a.won + b.won, 25);
  const store = openStore(db, { runGen: 'check' });
  assert.equal(store.peekCounter('name_dec:G:1'), 25);
  store.close();
});

test('send rate holds across processes and never splits a reply', { timeout: 60000 }, async () => {
  const { results, db } = await race('parts', 30);
  const [a, b] = results;
  assert.equal(a.won + b.won, 20, 'forty parts a minute at two parts a reply');
  const store = openStore(db, { runGen: 'check' });
  assert.equal(store.q('SELECT COUNT(*) AS n FROM sends').get().n, 40);
  const uneven = store.q('SELECT event_key FROM sends GROUP BY event_key HAVING COUNT(*)<>2').all();
  assert.deepEqual(uneven, []);
  store.close();
});
