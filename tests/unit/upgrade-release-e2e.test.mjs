// clo upgrade between real server releases in layout 2 (docs/server-layout.md section 9b). Three releases are built by
// buildRelease from one temp git copy of this working tree, as v1.0.0, v1.0.1 and v1.0.2 (the same code under three
// versions: what differs is the directory and the marker). The first is installed by the real installer in its
// first-install form under a temp HOME, given a config, a .env of fake keys and a ledger in the configuration and state
// directories, and `clo install` writes the unit. Then the installed console (~/.local/bin/clo) runs
// `upgrade --file <the second tarball>`: the shipped installer verifies and unpacks it under releases/, the second
// release's own bin/clo answers the preflight, the links flip and the second release's own bin/clo finishes;
// `upgrade --rollback` goes back; `upgrade --version` goes forward again to the directory that is still there;
// a third release and `upgrade --prune --confirm` remove the one neither link points to. Each bin/clo runs in its
// real mode (it drops every CLO_TEST_* name).
// Stubs: systemctl and loginctl on PATH (systemctl start plays the bot: it writes a READY into the one database; stop
// removes the heartbeat as a clean stop does), and an npm beside the Node that links the repository's node_modules
// instead of installing. Nothing is downloaded: --file makes no request.
// Not covered: a download from GitHub, a real npm ci, a real systemd, a real bot, live mode (the real mode cannot
// reach a provider offline, so this stays dry-run), and releases whose code differs. Linux only. None of this has met
// a real server.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { unitRootOf } from '../../src/cli/service.mjs';
import { INSTALLER_REL } from '../../src/cli/upgrade.mjs';
import { MOVED_OUT_FILE } from '../../src/clo-plugin/lib/core/moved.js';
import { buildRelease } from '../../src/tools/release-server.mjs';
import { APP_ID, clo, configOf, enabledConfig, fakeProvider, FAKE_KEY, FAKE_SECRET, GROUP_ID, makeRoot, NODE, OWNER_ID, readJson, ROOT } from './_cli-helper.mjs';

const LINUX_ONLY = process.platform === 'linux' ? false : 'Linux only: the release needs GNU tar, bash and systemd user units';
const BASH = ['/bin/bash', '/usr/bin/bash'].find((p) => existsSync(p));
const SYS_PATH = '/usr/local/bin:/usr/bin:/bin';
const SLUG = 'example-owner/clo-qq';
const USERNAME = 'clo-e2e-bot';
// The installer and clo install refuse root. Where the tests run as root, the release side runs as nobody.
const AS = typeof process.getuid === 'function' && process.getuid() === 0 ? { uid: 65534, gid: 65534 } : {};

let base;
let builtA;
let builtB;
let builtC;
let scratch;
after(() => {
  scratch?.cleanup();
  if (base) rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const put = (file, text, mode = 0o755) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  chmodSync(file, mode);
};

before(() => {
  if (LINUX_ONLY) return;
  base = mkdtempSync(join(tmpdir(), 'clo-upg-e2e-'));
  chmodSync(base, 0o755);
  const gitHome = join(base, 'git-home');
  const repo = join(base, 'repo');
  mkdirSync(gitHome);
  const env = { PATH: SYS_PATH, HOME: gitHome };
  const git = (...args) => {
    const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { env, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  };
  const ls = spawnSync('git', ['-C', ROOT, 'ls-files', '-z', '-co', '--exclude-standard'], { env, encoding: 'utf8' });
  assert.equal(ls.status, 0, ls.stderr);
  for (const f of ls.stdout.split('\0').filter(Boolean)) {
    if (!existsSync(join(ROOT, f))) continue;
    mkdirSync(dirname(join(repo, f)), { recursive: true });
    cpSync(join(ROOT, f), join(repo, f));
  }
  git('init', '-q');
  git('add', '-A');
  git('commit', '-q', '-m', 'test');
  builtA = buildRelease({ repo, out: join(base, 'out-a'), version: 'v1.0.0', assets: SLUG, env });
  builtB = buildRelease({ repo, out: join(base, 'out-b'), version: 'v1.0.1', assets: SLUG, env });
  builtC = buildRelease({ repo, out: join(base, 'out-c'), version: 'v1.0.2', assets: SLUG, env });
});

test('v1.0.0 installed by the installer -> clo upgrade --file v1.0.1 -> --rollback -> forward again with nothing deleted -> a third release -> --prune, each release running its own code', { timeout: 900000, skip: LINUX_ONLY }, async () => {
  base = realpathSync(base);
  const home = join(base, 'home');
  const xdg = join(base, 'xdg');
  const stubs = join(base, 'stubs');
  const nodeDir = join(base, 'node-bin');
  const prog = join(home, '.local', 'share', 'clo-qq');
  const configDir = join(home, '.config', 'clo-qq');
  const stateDir = join(home, '.local', 'state', 'clo-qq');
  const dbFile = join(stateDir, 'runtime', 'clo', 'clo.db');
  const rel = (v) => join(prog, 'releases', `clo-server-${v}`);
  for (const d of [home, xdg, stubs, nodeDir, join(base, 'tmp')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(xdg, 'bus'), '');
  // The Node of this run under a folder that has an npm beside it which installs nothing.
  symlinkSync(NODE, join(nodeDir, 'node'));
  put(join(nodeDir, 'npm'), `#!${BASH}\nprintf '%s\\n' "$*" >> '${base}/npm.log'\nln -s '${join(ROOT, 'node_modules')}' node_modules\n`);
  // The fake bot behind systemctl start and stop: it works on the one state, whatever release current points to.
  put(join(base, 'fake-bot.mjs'), `
import { openStore } from ${JSON.stringify(join(ROOT, 'src', 'clo-plugin', 'lib', 'core', 'store.js'))};
const [, , what] = process.argv;
const store = openStore(${JSON.stringify(dbFile)});
try {
  if (what === 'start') {
    const at = Date.now();
    store.setControl('connected', 'true', 'bot');
    store.setControl('last_ready_at', at, 'bot');
    store.setControl('heartbeat_at', at, 'bot');
    store.setControl('ready_username', ${JSON.stringify(USERNAME)}, 'bot');
    store.setControl('gateway_key', store.key(${JSON.stringify(FAKE_KEY)}), 'bot');
  } else {
    store.delControl('heartbeat_at');
    store.setControl('connected', 'false', 'bot');
  }
} finally {
  store.close();
}
`, 0o644);
  // systemctl also records which release current pointed to at each stop and start.
  put(join(stubs, 'systemctl'), `#!${BASH}
printf '%s\\n' "$*" >> '${base}/systemctl.log'
state='${base}/unit-state.txt'
s=inactive
[ -f "$state" ] && read -r s < "$state"
case "$2" in
  is-active) echo "$s"; [ "$s" = active ] && exit 0; exit 3 ;;
  stop) printf 'stop %s\\n' "$(readlink '${prog}/current')" >> '${base}/unit-runs.log'; [ "$s" = active ] && '${NODE}' --disable-warning=ExperimentalWarning '${base}/fake-bot.mjs' stop; echo inactive > "$state"; exit 0 ;;
  start) printf 'start %s\\n' "$(readlink '${prog}/current')" >> '${base}/unit-runs.log'; '${NODE}' --disable-warning=ExperimentalWarning '${base}/fake-bot.mjs' start || exit 1; echo active > "$state"; exit 0 ;;
esac
exit 0
`);
  put(join(stubs, 'loginctl'), `#!${BASH}\necho yes\n`);
  if (AS.uid) spawnSync('chown', ['-R', `${AS.uid}:${AS.gid}`, home, xdg, stubs, nodeDir, join(base, 'tmp')], { env: { PATH: SYS_PATH } });
  if (AS.uid) spawnSync('chown', [`${AS.uid}:${AS.gid}`, base], { env: { PATH: SYS_PATH } });

  const env = { PATH: `${stubs}:${SYS_PATH}`, HOME: home, XDG_RUNTIME_DIR: xdg, CLO_NODE: join(nodeDir, 'node'), LANG: 'C.UTF-8', TMPDIR: join(base, 'tmp'), USER: 'nobody', LOGNAME: 'nobody' };
  const run = (cmd, args, cwd = base) => spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 300000, ...AS });
  // The console the owner types: the link the installer made, which goes through current.
  const cloBin = (...argv) => run(BASH, [join(home, '.local', 'bin', 'clo'), ...argv]);
  const log = (name) => (existsSync(join(base, `${name}.log`)) ? readFileSync(join(base, `${name}.log`), 'utf8').trim().split('\n').filter(Boolean) : []);
  const link = (name) => (lstatSync(join(prog, name), { throwIfNoEntry: false }) ? readlinkSync(join(prog, name)) : null);
  const unitText = () => readFileSync(join(home, '.config', 'systemd', 'user', 'clo-qq.service'), 'utf8');
  // The test reads and writes the database as the user that owns it.
  const db = (fn) => {
    const file = join(base, 'tmp', 'db-task.mjs');
    writeFileSync(file, `import { openStore } from ${JSON.stringify(join(ROOT, 'src', 'clo-plugin', 'lib', 'core', 'store.js'))};\nconst store = openStore(process.argv[2]);\ntry { const r = (${fn.toString()})(store); process.stdout.write(JSON.stringify(r ?? null)); } finally { store.close(); }\n`);
    const r = run(NODE, ['--disable-warning=ExperimentalWarning', file, dbFile]);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  // Every file of a release directory with its hash (node_modules is one link): anything written into it shows.
  const treeOf = (dir, at = dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) return [`${p.slice(at.length)}->${readlinkSync(p)}`];
    return e.isDirectory() ? treeOf(p, at) : [`${p.slice(at.length)}:${statSync(p).size}:${readFileSync(p).toString('base64').length}`];
  }).sort().join('\n');

  // 1. The first install, by the installer's first-install form.
  const first = run(BASH, [join(ROOT, 'server', 'install.sh'), '--file', builtA.tarball]);
  assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
  assert.equal(link('current'), join('releases', 'clo-server-v1.0.0'));
  assert.equal(link('previous'), null);
  assert.ok(readFileSync(join(rel('v1.0.0'), INSTALLER_REL)).equals(readFileSync(join(ROOT, 'server', 'install.sh'))), 'the release ships the installer as tracked');
  assert.equal(readJson(join(rel('v1.0.0'), 'clo-server.json')).repo, SLUG);
  const treeA = treeOf(rel('v1.0.0'));

  // 2. Its configuration, in the configuration directory: the model locks come from a scratch root in test mode (a
  // refresh needs the provider, which the real mode cannot reach offline), the config has no loopback overrides, and
  // .env holds fake keys.
  const cfg = enabledConfig();
  cfg.runtime = 'own';
  cfg.qq.apiBaseUrl = '';
  cfg.qq.tokenBaseUrl = '';
  delete cfg.openrouter;
  cfg.qq.groups[GROUP_ID].noticeGiven = true;
  cfg.acks = { q0Recorded: true, d3: 'test-only decision', identityConfirmedAppId: APP_ID, identityConfirmedUsername: USERNAME };
  scratch = makeRoot('upg-e2e-scratch', enabledConfig());
  const refresh = await clo(scratch.root, ['model', 'refresh'], { fetch: fakeProvider().fetch });
  assert.equal(refresh.code, 0, refresh.err);
  const locks = readJson(join(rel('v1.0.0'), 'versions.lock.json'));
  locks.models = readJson(join(scratch.root, 'versions.lock.json')).models;
  cfg.claudeModel = configOf(scratch.root).claudeModel;
  cfg.decisionModel = configOf(scratch.root).decisionModel;
  const asUser = (file, text) => {
    const r = spawnSync(BASH, ['-c', 'umask 077; cat > "$1"', 'x', file], { input: text, env, ...AS });
    assert.equal(r.status, 0);
  };
  asUser(join(configDir, 'versions.lock.json'), `${JSON.stringify(locks, null, 2)}\n`);
  asUser(join(configDir, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
  asUser(join(configDir, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nCLO_CHAT_API_KEY=${FAKE_KEY}\n`);
  const envBytes = readFileSync(join(configDir, '.env'));
  const apply = cloBin('apply');
  assert.equal(apply.status, 0, `${apply.stdout}\n${apply.stderr}`);
  const doctor = cloBin('doctor');
  assert.equal(doctor.status, 0, `${doctor.stdout}\n${doctor.stderr}`);
  const status0 = cloBin('status');
  assert.equal(status0.status, 0, `${status0.stdout}\n${status0.stderr}`);
  db((store) => {
    store.q("INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, source, event_key, model, run_gen, created_at, settled_at, provider) VALUES ('r-before', '2026-12-01', '2026-12-01', 'addressed', 'reply', 1000, 900, 'settled', NULL, 'e1', 'm', 'g', 1, 2, NULL)").run();
    store.setControl('interject_paused', 'console', 'test');
  });
  const inst = cloBin('install', '--start');
  assert.equal(inst.status, 0, `${inst.stdout}\n${inst.stderr}`);
  assert.equal(unitRootOf(unitText()), join(prog, 'current'));
  assert.equal(readFileSync(join(base, 'unit-state.txt'), 'utf8').trim(), 'active');
  const unit = unitText();
  // A fresh install has nothing to go back to.
  const noBack = cloBin('upgrade', '--rollback');
  assert.equal(noBack.status, 1);
  assert.match(noBack.stderr, /没有上一个版本/);

  // 3. --check and a download both need the network; --file needs none. The upgrade.
  const upgradeTo = (source, version, from) => {
    const before = log('unit-runs').length;
    const up = cloBin('upgrade', ...source, '--wait', '30');
    assert.equal(up.status, 0, `${up.stdout}\n${up.stderr}`);
    assert.match(up.stdout, new RegExp(`升级完成：现在运行的是 ${version.replaceAll('.', '\\.')}`));
    assert.match(up.stdout, /模式：dry-run（和之前一样）/);
    assert.match(up.stdout, /机器人身份确认已保留/);
    for (const bad of [FAKE_KEY, FAKE_SECRET, APP_ID, GROUP_ID, OWNER_ID, home]) assert.ok(!`${up.stdout}${up.stderr}`.includes(bad), `${bad}\n${up.stdout}${up.stderr}`);
    assert.deepEqual([link('current'), link('previous')], [join('releases', `clo-server-${version}`), join('releases', `clo-server-${from}`)]);
    // The service was stopped while the release left was current and started once the target was.
    assert.deepEqual(log('unit-runs').slice(before), [`stop releases/clo-server-${from}`, `start releases/clo-server-${version}`]);
    assert.equal(readFileSync(join(base, 'unit-state.txt'), 'utf8').trim(), 'active');
    assert.equal(unitText(), unit, 'the unit file is never rewritten');
    return up;
  };
  upgradeTo(['--file', builtB.tarball], 'v1.0.1', 'v1.0.0');
  assert.equal(readJson(join(rel('v1.0.1'), 'clo-server.json')).version, 'v1.0.1');
  assert.ok(existsSync(join(rel('v1.0.1'), 'node_modules')), 'the installer ran npm in the new release');
  assert.equal(log('npm').length, 2, 'npm ran once per release');
  const treeB = treeOf(rel('v1.0.1'));
  assert.equal(treeOf(rel('v1.0.0')), treeA, 'nothing was written into the release that was left');
  const sameState = () => {
    const c = readJson(join(configDir, 'config.json'));
    assert.deepEqual([c.mode, c.acks.identityConfirmedAppId, c.acks.identityConfirmedUsername, c.acks.d3, c.qq.groups[GROUP_ID].noticeGiven, c.movedOut], ['dry-run', APP_ID, USERNAME, 'test-only decision', true, undefined]);
    assert.ok(readFileSync(join(configDir, '.env')).equals(envBytes), '.env is the one file, untouched');
    assert.equal(statSync(join(configDir, '.env')).mode & 0o777, 0o600);
    assert.equal(existsSync(join(stateDir, MOVED_OUT_FILE)), false);
    for (const v of ['v1.0.0', 'v1.0.1']) assert.deepEqual(['.env', 'config.json', '.runtime'].filter((n) => existsSync(join(rel(v), n))), [], `no configuration or state in ${v}`);
    assert.deepEqual(readdirSync(configDir).sort(), ['.env', 'config.json', 'versions.lock.json'], 'the saved lock file of the switch is gone');
    assert.deepEqual(readJson(join(configDir, 'versions.lock.json')).models.lock, locks.models.lock, 'the install\'s model lock went through the rewrite');
  };
  sameState();
  const kept = db((store) => ({
    row: store.q("SELECT status, actual_micros FROM reservations WHERE id='r-before'").get(),
    pause: store.getControl('interject_paused'),
    pending: store.getControl('upgrade_pending'),
    chain: store.getControl('upgrade_chain'),
    movedOut: store.getControl('moved_out'),
  }));
  assert.deepEqual(kept, { row: { status: 'settled', actual_micros: 900 }, pause: 'console', pending: null, chain: null, movedOut: null });
  // The release that was left refuses to run anything; the new one passes its own doctor and reports the way back.
  const oldRun = run(BASH, [join(rel('v1.0.0'), 'bin', 'clo'), 'status']);
  assert.equal(oldRun.status, 78, `${oldRun.stdout}\n${oldRun.stderr}`);
  assert.match(oldRun.stderr, /不是在用的版本/);
  const doctor2 = cloBin('doctor');
  assert.equal(doctor2.status, 0, `${doctor2.stdout}\n${doctor2.stderr}`);
  const st = cloBin('upgrade', '--status');
  assert.equal(st.status, 0, st.stderr);
  assert.match(st.stdout, /在用的版本（current）：clo-server-v1\.0\.1/);
  assert.match(st.stdout, /clo upgrade --rollback/);
  for (const bad of [FAKE_KEY, FAKE_SECRET, APP_ID, GROUP_ID, OWNER_ID, home]) assert.ok(!st.stdout.includes(bad), bad);

  // 4. Something happens while the new release runs, then the rollback: the state stays as it is now.
  db((store) => {
    store.q("INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, source, event_key, model, run_gen, created_at, settled_at, provider) VALUES ('r-after', '2026-12-02', '2026-12-02', 'addressed', 'reply', 2000, 1500, 'settled', NULL, 'e2', 'm', 'g', 3, 4, NULL)").run();
  });
  const runsBefore = log('unit-runs').length;
  const back = cloBin('upgrade', '--rollback', '--wait', '30');
  assert.equal(back.status, 0, `${back.stdout}\n${back.stderr}`);
  assert.match(back.stdout, /回滚完成：现在运行的是 v1\.0\.0/);
  assert.deepEqual([link('current'), link('previous')], [join('releases', 'clo-server-v1.0.0'), join('releases', 'clo-server-v1.0.1')]);
  assert.deepEqual(log('unit-runs').slice(runsBefore), ['stop releases/clo-server-v1.0.1', 'start releases/clo-server-v1.0.0']);
  assert.equal(unitText(), unit);
  sameState();
  const after = db((store) => ({
    after: store.q("SELECT actual_micros FROM reservations WHERE id='r-after'").get(),
    before: store.q("SELECT status FROM reservations WHERE id='r-before'").get(),
  }));
  assert.deepEqual(after, { after: { actual_micros: 1500 }, before: { status: 'settled' } }, 'one state: what was written after the upgrade is still there');
  const doctor3 = cloBin('doctor');
  assert.equal(doctor3.status, 0, `${doctor3.stdout}\n${doctor3.stderr}`);
  assert.equal(log('npm').length, 2, 'a rollback installs nothing');

  // 5. Forward again to the release that is still there: nothing is deleted first, nothing is unpacked or installed.
  const again = upgradeTo(['--version', 'v1.0.1'], 'v1.0.1', 'v1.0.0');
  assert.match(again.stdout, /已经装着，和它的发布清单一致：不用下载/);
  assert.equal(log('npm').length, 2);
  assert.deepEqual([treeOf(rel('v1.0.0')), treeOf(rel('v1.0.1'))], [treeA, treeB], 'neither release directory was written to by any of this');
  sameState();

  // 6. A third release, then prune: the one neither link points to goes, and only with --confirm.
  upgradeTo(['--file', builtC.tarball], 'v1.0.2', 'v1.0.1');
  assert.equal(log('npm').length, 3);
  const names = () => readdirSync(join(prog, 'releases')).sort();
  assert.deepEqual(names(), ['clo-server-v1.0.0', 'clo-server-v1.0.1', 'clo-server-v1.0.2']);
  const list = cloBin('upgrade', '--prune');
  assert.equal(list.status, 0, `${list.stdout}\n${list.stderr}`);
  assert.match(list.stdout, /可以删的旧版本：clo-server-v1\.0\.0。什么都没有删/);
  assert.deepEqual(names(), ['clo-server-v1.0.0', 'clo-server-v1.0.1', 'clo-server-v1.0.2'], 'listing deleted nothing');
  const pruned = cloBin('upgrade', '--prune', '--confirm');
  assert.equal(pruned.status, 0, `${pruned.stdout}\n${pruned.stderr}`);
  assert.deepEqual(names(), ['clo-server-v1.0.1', 'clo-server-v1.0.2']);
  assert.deepEqual([link('current'), link('previous')], [join('releases', 'clo-server-v1.0.2'), join('releases', 'clo-server-v1.0.1')]);
  assert.ok(readFileSync(join(configDir, '.env')).equals(envBytes));
  assert.equal(db((store) => store.q("SELECT actual_micros FROM reservations WHERE id='r-after'").get().actual_micros), 1500);
  const doctor4 = cloBin('doctor');
  assert.equal(doctor4.status, 0, `${doctor4.stdout}\n${doctor4.stderr}`);
  assert.equal(readFileSync(join(base, 'unit-state.txt'), 'utf8').trim(), 'active');
});
