// A dev checkout moved into a real server release: the release is built from a temp git copy of this working tree
// (as release-server.test does), a dev root with a ledger and a hard-cap binding exports through the console, and the
// built release's own bin/clo imports the bundle, applies, runs doctor and status. The SDK comes from the repository's
// node_modules through a link, as npm ci --omit=dev would put it there; npm itself is never run, so nothing is fetched.
// Linux only (the release needs GNU tar and bash).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { MOVED_OUT_FILE } from '../../src/clo-plugin/lib/core/moved.js';
import { hardCapControlKey } from '../../src/clo-plugin/lib/core/providers/registry.js';
import { openStore } from '../../src/clo-plugin/lib/core/store.js';
import { buildRelease } from '../../src/tools/release-server.mjs';
import { APP_ID, clo, configOf, dbOf, enabledConfig, FAKE_KEY, FAKE_SECRET, GROUP_ID, makeRoot, NODE, ROOT, withDb, withProviders, writePriceBook } from './_cli-helper.mjs';

const LINUX_ONLY = process.platform === 'linux' ? false : 'Linux only: the release needs GNU tar and bash';
const SYS_PATH = '/usr/local/bin:/usr/bin:/bin';
const ANTHROPIC_KEY = 'sk-ant-FAKE-MOVE-E2E-KEY-NEVER-REAL';

let base;
let built;
const roots = [];
after(() => {
  roots.forEach((r) => r.cleanup());
  if (base) rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const gitIn = (dir, home, ...args) => {
  const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { env: { PATH: SYS_PATH, HOME: home }, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};

before(() => {
  if (LINUX_ONLY) return;
  base = mkdtempSync(join(tmpdir(), 'clo-move-e2e-'));
  const home = join(base, 'git-home');
  const repo = join(base, 'repo');
  mkdirSync(home);
  const r = spawnSync('git', ['-C', ROOT, 'ls-files', '-z', '-co', '--exclude-standard'], { env: { PATH: SYS_PATH, HOME: home }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  for (const f of r.stdout.split('\0').filter(Boolean)) {
    if (!existsSync(join(ROOT, f))) continue;
    mkdirSync(dirname(join(repo, f)), { recursive: true });
    cpSync(join(ROOT, f), join(repo, f));
  }
  gitIn(repo, home, 'init', '-q');
  gitIn(repo, home, 'add', '-A');
  gitIn(repo, home, 'commit', '-q', '-m', 'test');
  built = buildRelease({ repo, out: join(base, 'out'), env: { PATH: SYS_PATH, HOME: home } });
});

// A dev checkout that has run: a config that names no runtime, on OpenRouter, an Anthropic entry with its hard cap declared and
// bound to its Key, and a ledger row.
async function devFixture(label) {
  const cfg = withProviders(enabledConfig(), { active: 'openrouter' });
  delete cfg.runtime;
  // No loopback overrides: the release below runs in its real mode, which refuses them.
  cfg.qq.apiBaseUrl = '';
  cfg.qq.tokenBaseUrl = '';
  delete cfg.openrouter;
  const r = makeRoot(label, cfg);
  roots.push(r);
  writeFileSync(join(r.root, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nCLO_CHAT_API_KEY=${FAKE_KEY}\nCLO_ANTHROPIC_API_KEY=${ANTHROPIC_KEY}\n`, { mode: 0o600 });
  writePriceBook(r.root);
  mkdirSync(join(r.root, '.runtime', 'clo'), { recursive: true });
  withDb(r.root, (store) => store.setControl('active_provider', 'openrouter:openrouter', 'test'));
  const ack = await clo(r.root, ['ack', 'hard-cap', 'anthropic', '--kind', 'workspace_monthly', '--usd', '20', '--prepaid-no-reload']);
  assert.equal(ack.code, 0, ack.err);
  withDb(r.root, (store) => store.q("INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, source, event_key, model, run_gen, created_at, settled_at, provider) VALUES ('r1', '2026-12-01', '2026-12-01', 'addressed', 'reply', 1000, 900, 'settled', NULL, 'e1', 'm', 'g', 1, 2, NULL)").run());
  return r;
}

test('dev checkout -> bundle -> built release: import, apply, doctor and status in the release, the hard-cap binding still matches the same Key', { timeout: 300000, skip: LINUX_ONLY }, async () => {
  const dev = await devFixture('e2e-dev');
  const bundle = join(dev.base, 'bundle');
  const ex = await clo(dev.root, ['move', 'export', '--out', bundle]);
  assert.equal(ex.code, 0, ex.err);
  assert.equal(configOf(dev.root).runtime, undefined, 'control: the dev config names no runtime');

  // The unpacked release, with the SDK where npm ci would put it.
  const rel = join(base, 'release');
  cpSync(built.dir, rel, { recursive: true });
  symlinkSync(join(ROOT, 'node_modules'), join(rel, 'node_modules'), 'dir');
  chmodSync(join(rel, 'bin', 'clo'), 0o755);
  const home = join(base, 'user-home');
  mkdirSync(home);
  // bin/clo drops every CLO_TEST_* name, so this is the release's real mode, rooted at its own directory.
  const bin = (...argv) => spawnSync('/bin/bash', [join(rel, 'bin', 'clo'), ...argv], { cwd: rel, env: { PATH: SYS_PATH, HOME: home, CLO_NODE: NODE, LANG: 'C.UTF-8' }, encoding: 'utf8', timeout: 120000 });

  const imp = bin('move', 'import', bundle);
  assert.equal(imp.status, 0, `${imp.stdout}\n${imp.stderr}`);
  assert.match(imp.stdout, /已导入迁移包/);
  for (const text of [imp.stdout, imp.stderr]) {
    for (const bad of [ANTHROPIC_KEY, FAKE_KEY, FAKE_SECRET, APP_ID, GROUP_ID]) assert.ok(!text.includes(bad), bad);
  }
  const cfg = JSON.parse(readFileSync(join(rel, 'config.json'), 'utf8'));
  assert.equal(cfg.runtime, 'own');
  assert.equal(cfg.mode, 'dry-run');
  assert.ok(cfg.acks.hardCap.anthropic, 'the hard-cap ack came along');
  // The user writes .env by hand, with the same Keys.
  writeFileSync(join(rel, '.env'), readFileSync(join(dev.root, '.env')), { mode: 0o600 });

  const apply = bin('apply');
  assert.equal(apply.status, 0, `${apply.stdout}\n${apply.stderr}`);
  const doctor = bin('doctor', '--json');
  const report = JSON.parse(doctor.stdout);
  assert.equal(report.layout, 'server');
  for (const id of ['release_manifest', 'moved_out', 'config_valid']) {
    const c = report.checks.find((x) => x.id === id);
    assert.ok(c?.ok, `${id}: ${c?.detail}`);
  }
  const status = bin('status');
  assert.equal(status.status, 0, `${status.stdout}\n${status.stderr}`);

  // The binding: the same Key matches under the carried salt; another does not (control).
  const store = openStore(join(rel, '.runtime', 'clo', 'clo.db'));
  try {
    const bound = store.getControl(hardCapControlKey('anthropic'));
    assert.ok(bound);
    assert.equal(bound, store.key(ANTHROPIC_KEY));
    assert.notEqual(bound, store.key(`${ANTHROPIC_KEY}-OTHER`));
    assert.equal(store.q("SELECT status FROM reservations WHERE id='r1'").get().status, 'settled', 'the ledger came along');
  } finally {
    store.close();
  }

  // The release refuses a second import; the dev root refuses to start; another dev root that never exported does not
  // stop at the lock (control).
  const again = bin('move', 'import', bundle);
  assert.notEqual(again.status, 0);
  assert.match(again.stderr, /这里已经有/);
  const devStart = await clo(dev.root, ['start']);
  assert.equal(devStart.code, 1);
  assert.match(devStart.err, /已经迁出/);
  assert.ok(existsSync(join(dev.root, MOVED_OUT_FILE)));
  const other = await devFixture('e2e-other');
  const otherStart = await clo(other.root, ['start']);
  assert.doesNotMatch(otherStart.err, /迁出/);
  assert.match(otherStart.err, /CLO_TEST_NODE_IMPORT/, 'it stopped at the next check instead');
  assert.equal(configOf(dev.root).runtime, undefined, 'the old config is left as it was');
  assert.equal(configOf(dev.root).mode, 'dry-run');
  assert.ok(existsSync(dbOf(dev.root)), 'and so is its database');
});
