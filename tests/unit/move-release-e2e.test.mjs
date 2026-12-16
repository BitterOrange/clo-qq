// A dev checkout moved into a real server release: the release is built from a temp git copy of this working tree
// (as release-server.test does), a dev root with a ledger and a hard-cap binding exports through the console, and the
// built release's own bin/clo imports the bundle, applies, runs doctor and status. The SDK comes from the repository's
// node_modules through a link, as npm ci --omit=dev would put it there; npm itself is never run, so nothing is fetched.
// Linux only (the release needs GNU tar and bash).
// The second test is the move from server layout 1 to layout 2 (docs/server-layout.md section 9a), end to end on
// one machine under a temp HOME: a layout 1 directory (one directory with .env, config.json, versions.lock.json and
// .runtime/) that runs under the unit, the first install of a second built release by the real installer, clo move
// export in the old directory, clo move import in the new install, .env copied by hand, clo install --move --start,
// and the old directory refusing every start. systemctl and loginctl are stubs, npm is a stand-in that links the
// repository's node_modules, and nothing is downloaded. Both sides run the working tree's code: the old directory is
// laid out as layout 1 was, but what v1.0.0-rc2's own code exports is not exercised here. No bot runs, and none of
// this has met a real server.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { NO_RESTART_EXITS } from '../../src/cli/run.mjs';
import { unitRootOf, unitText } from '../../src/cli/service.mjs';
import { MOVED_OUT_FILE } from '../../src/clo-plugin/lib/core/moved.js';
import { hardCapControlKey } from '../../src/clo-plugin/lib/core/providers/registry.js';
import { openStore } from '../../src/clo-plugin/lib/core/store.js';
import { buildRelease } from '../../src/tools/release-server.mjs';
import { APP_ID, clo, configOf, dbOf, enabledConfig, fakeProvider, FAKE_KEY, FAKE_SECRET, GROUP_ID, makeRoot, NODE, OWNER_ID, readJson, ROOT, withDb, withProviders, writePriceBook } from './_cli-helper.mjs';

const LINUX_ONLY = process.platform === 'linux' ? false : 'Linux only: the release needs GNU tar and bash';
const SYS_PATH = '/usr/local/bin:/usr/bin:/bin';
const ANTHROPIC_KEY = 'sk-ant-FAKE-MOVE-E2E-KEY-NEVER-REAL';

// The installer and clo install refuse root. Where the tests run as root, the server side runs as nobody.
const AS = typeof process.getuid === 'function' && process.getuid() === 0 ? { uid: 65534, gid: 65534 } : {};
const BASH = ['/bin/bash', '/usr/bin/bash'].find((p) => existsSync(p));
const SLUG = 'example-owner/clo-qq';
const NEW_VERSION = 'v1.1.0';

let base;
let built;
let builtNew;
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
  // What the release workflow builds for a tag: the tarball the installer takes with --file.
  builtNew = buildRelease({ repo, out: join(base, 'out-new'), version: NEW_VERSION, assets: SLUG, env: { PATH: SYS_PATH, HOME: home } });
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
  cpSync(join(ROOT, 'node_modules'), join(rel, 'node_modules'), { recursive: true });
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
  // A release unpacked by hand has no list of node_modules (no installer ran): a reminder in this layout, not a failure.
  const modules = report.checks.find((x) => x.id === 'release_modules');
  assert.deepEqual([modules.ok, modules.severity], [false, 'warn']);
  assert.match(modules.detail, /没有 NODE_MODULES\.sha256，node_modules 没有核对过/);
  assert.equal(report.ok, true, JSON.stringify(report.failed));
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

test('layout 1 directory running under the unit -> first install of a new release -> move export there -> move import here -> .env by hand -> clo install --move --start -> the old directory refuses to start', { timeout: 600000, skip: LINUX_ONLY }, async () => {
  const m = realpathSync(mkdtempSync(join(tmpdir(), 'clo-migrate-e2e-')));
  roots.push({ cleanup: () => rmSync(m, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }) });
  chmodSync(m, 0o755);
  const home = join(m, 'home');
  const xdg = join(m, 'xdg');
  const stubs = join(m, 'stubs');
  const nodeDir = join(m, 'node-bin');
  const prog = join(home, '.local', 'share', 'clo-qq');
  const configDir = join(home, '.config', 'clo-qq');
  const stateDir = join(home, '.local', 'state', 'clo-qq');
  const newDb = join(stateDir, 'runtime', 'clo', 'clo.db');
  const rel = join(prog, 'releases', `clo-server-${NEW_VERSION}`);
  // The layout 1 directory, where rc1 and rc2 were unpacked: in the home directory, everything inside it.
  const old = join(home, 'clo-server-v1.0.0-rc2');
  const oldDb = join(old, '.runtime', 'clo', 'clo.db');
  const unitFile = join(home, '.config', 'systemd', 'user', 'clo-qq.service');
  const put = (file, text, mode = 0o755) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    chmodSync(file, mode);
  };
  for (const d of [home, xdg, stubs, nodeDir, join(m, 'tmp')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(xdg, 'bus'), '');
  symlinkSync(NODE, join(nodeDir, 'node'));
  put(join(nodeDir, 'npm'), `#!${BASH}\nprintf '%s\\n' "$*" >> '${m}/npm.log'\ncp -R '${join(ROOT, 'node_modules')}' node_modules\n`);
  // The unit is a state file: start and stop change it, and each call is logged with the directory the unit names.
  put(join(stubs, 'systemctl'), `#!${BASH}
printf '%s\\n' "$*" >> '${m}/systemctl.log'
state='${m}/unit-state.txt'
s=inactive
[ -f "$state" ] && read -r s < "$state"
case "$2" in
  is-active) echo "$s"; [ "$s" = active ] && exit 0; exit 3 ;;
  stop) echo inactive > "$state"; exit 0 ;;
  start) grep '^ExecStart=' '${unitFile}' >> '${m}/unit-starts.log'; echo active > "$state"; exit 0 ;;
esac
exit 0
`);
  put(join(stubs, 'loginctl'), `#!${BASH}\necho yes\n`);
  cpSync(built.dir, old, { recursive: true });
  cpSync(join(ROOT, 'node_modules'), join(old, 'node_modules'), { recursive: true });
  chmodSync(join(old, 'bin', 'clo'), 0o755);
  // The tarball and its checksum file where the installing user can read them, as after an scp.
  const tarball = join(m, 'download', 'clo-server.tar.gz');
  mkdirSync(dirname(tarball));
  for (const suffix of ['', '.sha256']) cpSync(`${builtNew.tarball}${suffix}`, `${tarball}${suffix}`);
  if (AS.uid) spawnSync('chown', ['-R', '-h', `${AS.uid}:${AS.gid}`, m], { env: { PATH: SYS_PATH } });

  const env = { PATH: `${stubs}:${SYS_PATH}`, HOME: home, XDG_RUNTIME_DIR: xdg, CLO_NODE: join(nodeDir, 'node'), LANG: 'C.UTF-8', TMPDIR: join(m, 'tmp'), USER: 'nobody', LOGNAME: 'nobody' };
  const run = (cmd, args, cwd = home) => {
    const r = spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 300000, ...AS });
    return { code: r.status, out: r.stdout ?? '', err: r.stderr ?? '', text: `${r.stdout ?? ''}\n${r.stderr ?? ''}` };
  };
  // Each console in its real mode (bin/clo drops every CLO_TEST_* name): the old directory's own launcher, typed in
  // that directory, and the link the installer made.
  const oldClo = (...argv) => run(BASH, [join(old, 'bin', 'clo'), ...argv], old);
  const newClo = (...argv) => run(BASH, [join(home, '.local', 'bin', 'clo'), ...argv]);
  const asUser = (file, bytes) => {
    const r = spawnSync(BASH, ['-c', 'umask 077; mkdir -p "$(dirname "$1")"; cat > "$1"', 'x', file], { input: bytes, env, ...AS });
    assert.equal(r.status, 0);
  };
  const db = (file, fn, arg = null) => {
    const task = join(m, 'tmp', 'db-task.mjs');
    writeFileSync(task, `import { openStore } from ${JSON.stringify(join(ROOT, 'src', 'clo-plugin', 'lib', 'core', 'store.js'))};\nconst store = openStore(process.argv[2]);\ntry { const r = (${fn.toString()})(store, JSON.parse(process.argv[3])); process.stdout.write(JSON.stringify(r ?? null)); } finally { store.close(); }\n`);
    const r = run(NODE, ['--disable-warning=ExperimentalWarning', task, file, JSON.stringify(arg)]);
    assert.equal(r.code, 0, r.err);
    return JSON.parse(r.out);
  };
  const log = (name) => (existsSync(join(m, `${name}.log`)) ? readFileSync(join(m, `${name}.log`), 'utf8').trim().split('\n').filter(Boolean) : []);
  const unitState = () => (existsSync(join(m, 'unit-state.txt')) ? readFileSync(join(m, 'unit-state.txt'), 'utf8').trim() : 'inactive');
  const treeOf = (dir, at = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) return [`${p.slice(at.length)}->${readlinkSync(p)}`];
    return e.isDirectory() ? treeOf(p, at) : [`${p.slice(at.length)}:${statSync(p).size}:${readFileSync(p).toString('base64').length}`];
  }).sort().join('\n');
  const SECRETS = [FAKE_KEY, FAKE_SECRET, APP_ID, GROUP_ID, OWNER_ID];
  const noSecrets = (r) => SECRETS.forEach((bad) => assert.ok(!r.text.includes(bad), bad));

  // 1. The layout 1 directory as the owner's server has it: configured, with model locks, every confirmation given,
  // a ledger, and its unit installed and running.
  const cfg = enabledConfig();
  cfg.runtime = 'own';
  cfg.qq.apiBaseUrl = '';
  cfg.qq.tokenBaseUrl = '';
  delete cfg.openrouter;
  cfg.qq.groups[GROUP_ID].noticeGiven = true;
  cfg.acks = { q0Recorded: true, d3: 'test-only decision', identityConfirmedAppId: APP_ID, identityConfirmedUsername: 'clo-e2e-bot' };
  // The model locks come from a scratch root in test mode: a refresh needs the provider, which the real mode cannot
  // reach offline.
  const scratch = makeRoot('migrate-scratch', enabledConfig());
  roots.push(scratch);
  const refresh = await clo(scratch.root, ['model', 'refresh'], { fetch: fakeProvider().fetch });
  assert.equal(refresh.code, 0, refresh.err);
  const locks = readJson(join(old, 'versions.lock.json'));
  locks.models = readJson(join(scratch.root, 'versions.lock.json')).models;
  cfg.claudeModel = configOf(scratch.root).claudeModel;
  cfg.decisionModel = configOf(scratch.root).decisionModel;
  const envText = `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nCLO_CHAT_API_KEY=${FAKE_KEY}\n`;
  asUser(join(old, 'versions.lock.json'), `${JSON.stringify(locks, null, 2)}\n`);
  asUser(join(old, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
  asUser(join(old, '.env'), envText);
  const oldApply = oldClo('apply');
  assert.equal(oldApply.code, 0, oldApply.text);
  db(oldDb, (store, a) => {
    store.q("INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, source, event_key, model, run_gen, created_at, settled_at, provider) VALUES ('r-old', '2026-12-01', '2026-12-01', 'addressed', 'reply', 1000, 900, 'settled', NULL, 'e1', 'm', 'g', 1, 2, NULL)").run();
    store.setControl('interject_paused', 'console', 'test');
    store.markNotice(store.key(a.group), { chat: 'openrouter', search: 'none' });
  }, { group: GROUP_ID });
  const oldInstall = oldClo('install', '--start');
  assert.equal(oldInstall.code, 0, oldInstall.text);
  assert.equal(unitRootOf(readFileSync(unitFile, 'utf8')), old, 'the unit names the layout 1 directory');
  assert.equal(unitState(), 'active');
  const oldUnit = readFileSync(unitFile, 'utf8');

  // 2. The first install of the new release, by the installer, beside the running layout 1 directory.
  const first = run(BASH, [join(ROOT, 'server', 'install.sh'), '--file', tarball]);
  assert.equal(first.code, 0, first.text);
  assert.equal(readlinkSync(join(prog, 'current')), join('releases', `clo-server-${NEW_VERSION}`));
  assert.deepEqual([existsSync(join(configDir, 'config.json')), existsSync(join(configDir, '.env')), existsSync(newDb)], [false, false, false], 'the installer wrote no configuration and no state');
  const tree = treeOf(rel);
  assert.equal(readFileSync(unitFile, 'utf8'), oldUnit, 'installing touched no unit');
  assert.equal(unitState(), 'active', 'and the old directory still runs');
  // While the old unit runs, the new install is "another directory" and starts nothing.
  const early = newClo('start');
  assert.equal(early.code, 1, early.text);
  assert.match(early.err, /它用的是另一个目录/);

  // 3. clo move export in the old directory: refused while its service runs, then it locks the directory.
  const bundle = join(home, 'bundle');
  const tooEarly = oldClo('move', 'export', '--out', bundle);
  assert.equal(tooEarly.code, 1, tooEarly.text);
  assert.match(tooEarly.err, /由 systemd 用户服务管理/);
  assert.equal(existsSync(join(old, MOVED_OUT_FILE)), false, 'nothing was locked by the refusal');
  assert.equal(run('systemctl', ['--user', 'stop', 'clo-qq']).code, 0);
  const ex = oldClo('move', 'export', '--out', bundle);
  assert.equal(ex.code, 0, ex.text);
  const id = /已导出迁移包 ([0-9a-f]{16})/.exec(ex.out)[1];
  noSecrets(ex);
  assert.match(ex.out, /在新目录 clo install --move/, 'the unit still names this directory, and the export says what to do');
  // The lock where layout 1 keeps it: the root file, the row, config.json.
  assert.equal(readJson(join(old, MOVED_OUT_FILE)).bundleId, id);
  assert.equal(readJson(join(old, 'config.json')).movedOut.bundleId, id);
  assert.equal(JSON.parse(db(oldDb, (store) => store.getControl('moved_out'))).bundleId, id);

  // 4. clo move import in the new install: into the configuration and state directories, nowhere else.
  const imp = newClo('move', 'import', bundle);
  assert.equal(imp.code, 0, imp.text);
  assert.match(imp.out, new RegExp(`已导入迁移包 ${id}`));
  noSecrets(imp);
  const landed = readJson(join(configDir, 'config.json'));
  assert.deepEqual([landed.mode, landed.runtime, landed.movedOut], ['dry-run', 'own', undefined]);
  // As for every move: the notices, D3 and the identity ack are cleared, to be done again on this install.
  assert.equal(landed.qq.groups[GROUP_ID].noticeGiven, false);
  assert.deepEqual([landed.acks.d3, landed.acks.d3Records, landed.acks.identityConfirmedAppId, landed.acks.identityConfirmedUsername, landed.acks.q0Recorded], ['', [], '', undefined, true]);
  const carried = db(newDb, (store, a) => ({
    row: store.q("SELECT status, actual_micros FROM reservations WHERE id='r-old'").get(),
    pause: store.getControl('interject_paused'),
    notice: store.noticeOf(store.key(a.group)),
    movedIn: JSON.parse(store.getControl('moved_in')).bundleId,
    movedOut: store.getControl('moved_out'),
  }), { group: GROUP_ID });
  assert.deepEqual(carried, { row: { status: 'settled', actual_micros: 900 }, pause: 'console', notice: null, movedIn: id, movedOut: null });
  assert.notEqual(db(oldDb, (store, a) => store.noticeOf(store.key(a.group)), { group: GROUP_ID }), null, 'positive control: the old database still has the notice record');
  assert.deepEqual(readJson(join(configDir, 'versions.lock.json')).models.lock, locks.models.lock, 'the model lock came along, into the configuration directory');
  assert.equal(treeOf(rel), tree, 'nothing was written into the release directory');
  assert.equal(existsSync(join(stateDir, MOVED_OUT_FILE)), false);
  assert.equal(readJson(join(stateDir, 'moves', `${id}.json`)).done, true);

  // 5. .env by hand, as the texts say: the import carried none.
  assert.equal(existsSync(join(configDir, '.env')), false, 'no .env travelled');
  asUser(join(configDir, '.env'), readFileSync(join(old, '.env')));
  assert.equal(statSync(join(configDir, '.env')).mode & 0o777, 0o600);
  const doctor = newClo('doctor');
  assert.equal(doctor.code, 0, doctor.text);

  // 6. The unit: a plain install is refused while the unit names the old directory; --move takes it over and starts it.
  const plain = newClo('install');
  assert.equal(plain.code, 1, plain.text);
  assert.match(plain.err, /clo install --move/);
  assert.equal(readFileSync(unitFile, 'utf8'), oldUnit);
  const startsBefore = log('unit-starts').length;
  const move = newClo('install', '--move', '--start');
  assert.equal(move.code, 0, move.text);
  assert.doesNotMatch(move.out, /没有迁出锁/, 'the old directory is locked by its export');
  assert.equal(readFileSync(unitFile, 'utf8'), unitText({ root: join(prog, 'current'), workDir: prog, node: realpathSync(NODE), noRestart: NO_RESTART_EXITS }));
  assert.deepEqual(log('unit-starts').slice(startsBefore), [`ExecStart=${join(prog, 'current', 'bin', 'clo')} run --supervised-by clo-qq.service`], 'the one start after the move ran the new install');
  assert.equal(unitState(), 'active');
  const status = newClo('status');
  assert.equal(status.code, 0, status.text);
  assert.match(status.out, new RegExp(`迁入：从迁移包 ${id} 导入（`));
  assert.match(status.out, /身份已确认：否/);
  assert.match(status.out, /D3：未记录/);
  assert.doesNotMatch(status.out, /迁出：/);
  noSecrets(status);

  // 7. The old directory never starts again. With the service of the new install running it is "another directory";
  // with that service stopped, its own lock refuses every start path. Its console still answers (the control).
  const whileRunning = oldClo('start');
  assert.equal(whileRunning.code, 1, whileRunning.text);
  assert.match(whileRunning.err, /它用的是另一个目录/);
  assert.equal(run('systemctl', ['--user', 'stop', 'clo-qq']).code, 0);
  assert.deepEqual([existsSync(join(old, MOVED_OUT_FILE)), readJson(join(old, 'config.json')).movedOut.bundleId], [true, id], 'the lock is in place before a start is tried');
  for (const argv of [['start'], ['install'], ['install', '--move'], ['mode', 'live']]) {
    const refused = oldClo(...argv);
    assert.equal(refused.code, 1, `${argv.join(' ')}: ${refused.text}`);
    assert.match(refused.err, /已经迁出/, argv.join(' '));
  }
  const oldRun = oldClo('run');
  assert.equal(oldRun.code, 78, oldRun.text);
  assert.match(oldRun.text, /已经迁出/);
  const oldStatus = oldClo('status');
  assert.equal(oldStatus.code, 0, oldStatus.text);
  assert.match(oldStatus.out, new RegExp(`迁出：这个目录已经迁出（迁移包 ${id}`));
  assert.equal(readFileSync(unitFile, 'utf8'), unitText({ root: join(prog, 'current'), workDir: prog, node: realpathSync(NODE), noRestart: NO_RESTART_EXITS }), 'no refusal rewrote the unit');
  assert.equal(log('unit-starts').length, startsBefore + 1, 'and nothing else was started');
  // The old directory's own files are as the export left them, .env included: deleting them is the owner's step.
  assert.ok(existsSync(join(old, '.env')) && existsSync(oldDb));
  assert.equal(treeOf(rel), tree, 'the release directory was never written to');
  assert.deepEqual(readdirSync(configDir).sort(), ['.env', 'config.json', 'versions.lock.json']);
  assert.ok(lstatSync(join(prog, 'current')).isSymbolicLink());
  assert.equal(existsSync(join(prog, 'previous')), false, 'a move is not an upgrade: there is nothing to roll back to');
});
