// clo upgrade between two real server releases. Both are built by buildRelease from one temp git copy of this working
// tree, as v1.0.0 and v1.0.1 (the same code under two versions: what differs is the directory and the marker). The
// first is installed by the real installer from its tarball, given a config, a .env of fake keys and a ledger, and
// `bin/clo install` writes the unit. Then the release's own bin/clo runs `upgrade --file <the second tarball>`: the
// shipped installer verifies and unpacks it, the second release's own bin/clo answers the preflight and adopts, and
// `upgrade --rollback` goes back. Each bin/clo runs in its real mode (it drops every CLO_TEST_* name).
// Stubs: systemctl and loginctl on PATH (systemctl start plays the bot: it writes a READY into the database of the
// directory the unit names; stop removes the heartbeat as a clean stop does), and an npm beside the Node that links
// the repository's node_modules instead of installing. Nothing is downloaded: --file makes no request.
// Not covered: a download from GitHub, a real npm ci, a real systemd, a real bot, live mode (the real mode cannot
// reach a provider offline, so this stays dry-run), and two releases whose code differs. Linux only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { unitRootOf } from '../../src/cli/service.mjs';
import { CHAIN_CONTROL, INSTALLER_REL, PENDING_CONTROL } from '../../src/cli/upgrade.mjs';
import { MOVED_OUT_FILE, movedOutAtRoot } from '../../src/clo-plugin/lib/core/moved.js';
import { openStore } from '../../src/clo-plugin/lib/core/store.js';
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
});

test('v1.0.0 installed from its tarball -> bin/clo upgrade --file v1.0.1 -> bin/clo upgrade --rollback, each release running its own code', { timeout: 600000, skip: LINUX_ONLY }, async () => {
  const home = join(base, 'home');
  const xdg = join(base, 'xdg');
  const srv = join(base, 'srv');
  const stubs = join(base, 'stubs');
  const nodeDir = join(base, 'node-bin');
  for (const d of [home, xdg, srv, stubs, nodeDir, join(base, 'tmp')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(xdg, 'bus'), '');
  // The Node of this run under a folder that has an npm beside it which installs nothing.
  symlinkSync(NODE, join(nodeDir, 'node'));
  put(join(nodeDir, 'npm'), `#!${BASH}\nprintf '%s\\n' "$*" >> '${base}/npm.log'\nln -s '${join(ROOT, 'node_modules')}' node_modules\n`);
  // The fake bot behind systemctl start and stop.
  put(join(base, 'fake-bot.mjs'), `
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openStore } from ${JSON.stringify(join(ROOT, 'src', 'clo-plugin', 'lib', 'core', 'store.js'))};
const [, , what, unit] = process.argv;
const root = /^ExecStart=(\\S+)\\/bin\\/clo run\\b/m.exec(readFileSync(unit, 'utf8'))[1];
const store = openStore(join(root, '.runtime', 'clo', 'clo.db'));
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
  put(join(stubs, 'systemctl'), `#!${BASH}
printf '%s\\n' "$*" >> '${base}/systemctl.log'
state='${base}/unit-state.txt'
unit="$HOME/.config/systemd/user/clo-qq.service"
s=inactive
[ -f "$state" ] && read -r s < "$state"
case "$2" in
  is-active) echo "$s"; [ "$s" = active ] && exit 0; exit 3 ;;
  stop) [ "$s" = active ] && '${NODE}' --disable-warning=ExperimentalWarning '${base}/fake-bot.mjs' stop "$unit"; echo inactive > "$state"; exit 0 ;;
  start) '${NODE}' --disable-warning=ExperimentalWarning '${base}/fake-bot.mjs' start "$unit" || exit 1; echo active > "$state"; exit 0 ;;
esac
exit 0
`);
  put(join(stubs, 'loginctl'), `#!${BASH}\necho yes\n`);
  if (AS.uid) spawnSync('chown', ['-R', `${AS.uid}:${AS.gid}`, home, xdg, srv, stubs, nodeDir, join(base, 'tmp')], { env: { PATH: SYS_PATH } });
  if (AS.uid) spawnSync('chown', [`${AS.uid}:${AS.gid}`, base], { env: { PATH: SYS_PATH } });

  const env = { PATH: `${stubs}:${SYS_PATH}`, HOME: home, XDG_RUNTIME_DIR: xdg, CLO_NODE: join(nodeDir, 'node'), LANG: 'C.UTF-8', TMPDIR: join(base, 'tmp'), USER: 'nobody', LOGNAME: 'nobody' };
  const run = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, env, encoding: 'utf8', timeout: 300000, ...AS });
  const bin = (root, ...argv) => run(BASH, [join(root, 'bin', 'clo'), ...argv], root);
  const log = (name) => (existsSync(join(base, `${name}.log`)) ? readFileSync(join(base, `${name}.log`), 'utf8').trim().split('\n').filter(Boolean) : []);
  const unitRoot = () => unitRootOf(readFileSync(join(home, '.config', 'systemd', 'user', 'clo-qq.service'), 'utf8'));
  // The test reads and writes the databases as the user that owns them.
  const db = (root, fn) => {
    const file = join(base, 'tmp', 'db-task.mjs');
    writeFileSync(file, `import { openStore } from ${JSON.stringify(join(ROOT, 'src', 'clo-plugin', 'lib', 'core', 'store.js'))};\nconst store = openStore(process.argv[2]);\ntry { const r = (${fn.toString()})(store); process.stdout.write(JSON.stringify(r ?? null)); } finally { store.close(); }\n`);
    const r = run(NODE, ['--disable-warning=ExperimentalWarning', file, join(root, '.runtime', 'clo', 'clo.db')], base);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };

  // 1. The first release directory, unpacked by the installer (--unpack-only: a plain release directory beside which
  // this upgrade, still the one of the old layout, puts the next; the installer's first-install form makes layout 2).
  const first = run(BASH, [join(ROOT, 'server', 'install.sh'), '--file', builtA.tarball, '--unpack-only', '--dir', srv], base);
  assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
  const old = join(srv, 'clo-server-v1.0.0');
  const next = join(srv, 'clo-server-v1.0.1');
  assert.ok(readFileSync(join(old, INSTALLER_REL)).equals(readFileSync(join(ROOT, 'server', 'install.sh'))), 'the release ships the installer as tracked');
  assert.equal(readJson(join(old, 'clo-server.json')).repo, SLUG);

  // 2. Its configuration: the model locks come from a scratch root in test mode (a refresh needs the provider, which
  // the real mode cannot reach offline), the config has no loopback overrides, and .env holds fake keys.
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
  const locks = readJson(join(old, 'versions.lock.json'));
  locks.models = readJson(join(scratch.root, 'versions.lock.json')).models;
  cfg.claudeModel = configOf(scratch.root).claudeModel;
  cfg.decisionModel = configOf(scratch.root).decisionModel;
  const asUser = (file, text) => {
    const r = spawnSync(BASH, ['-c', 'umask 077; cat > "$1"', 'x', file], { input: text, env, ...AS });
    assert.equal(r.status, 0);
  };
  asUser(join(old, 'versions.lock.json'), `${JSON.stringify(locks, null, 2)}\n`);
  asUser(join(old, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
  asUser(join(old, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nCLO_CHAT_API_KEY=${FAKE_KEY}\n`);
  const apply = bin(old, 'apply');
  assert.equal(apply.status, 0, `${apply.stdout}\n${apply.stderr}`);
  const doctor = bin(old, 'doctor');
  assert.equal(doctor.status, 0, `${doctor.stdout}\n${doctor.stderr}`);
  const status0 = bin(old, 'status');
  assert.equal(status0.status, 0, `${status0.stdout}\n${status0.stderr}`);
  db(old, (store) => {
    store.q("INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, source, event_key, model, run_gen, created_at, settled_at, provider) VALUES ('r-before', '2026-12-01', '2026-12-01', 'addressed', 'reply', 1000, 900, 'settled', NULL, 'e1', 'm', 'g', 1, 2, NULL)").run();
    store.setControl('interject_paused', 'console', 'test');
  });
  const inst = bin(old, 'install', '--start');
  assert.equal(inst.status, 0, `${inst.stdout}\n${inst.stderr}`);
  assert.equal(unitRoot(), old);
  assert.equal(readFileSync(join(base, 'unit-state.txt'), 'utf8').trim(), 'active');

  // 3. --check and a download both need the network; --file needs none. The upgrade.
  const before = log('systemctl').length;
  const up = bin(old, 'upgrade', '--file', builtB.tarball, '--wait', '30');
  assert.equal(up.status, 0, `${up.stdout}\n${up.stderr}`);
  assert.match(up.stdout, /升级完成：现在运行的是 v1\.0\.1/);
  assert.match(up.stdout, /模式：dry-run（和之前一样）/);
  assert.match(up.stdout, /机器人身份确认已保留/);
  for (const bad of [FAKE_KEY, FAKE_SECRET, APP_ID, GROUP_ID, OWNER_ID]) assert.ok(!`${up.stdout}${up.stderr}`.includes(bad), bad);
  assert.equal(readJson(join(next, 'clo-server.json')).version, 'v1.0.1');
  assert.ok(existsSync(join(next, 'node_modules')), 'the installer ran npm in the new directory');
  assert.equal(log('npm').length, 2, 'npm ran once per install');
  assert.equal(unitRoot(), next);
  assert.equal(readFileSync(join(base, 'unit-state.txt'), 'utf8').trim(), 'active');
  const sys = log('systemctl').slice(before);
  assert.ok(sys.indexOf('--user stop clo-qq.service') >= 0 && sys.indexOf('--user start clo-qq.service') > sys.indexOf('--user stop clo-qq.service'), sys.join(' | '));
  const lock = movedOutAtRoot(old);
  assert.deepEqual(lock.sources.sort(), ['config', 'db', 'file']);
  const nextCfg = readJson(join(next, 'config.json'));
  assert.equal(nextCfg.mode, 'dry-run');
  assert.equal(nextCfg.acks.identityConfirmedAppId, APP_ID);
  assert.equal(nextCfg.acks.d3, 'test-only decision');
  assert.equal(nextCfg.qq.groups[GROUP_ID].noticeGiven, true);
  assert.ok(readFileSync(join(next, '.env')).equals(readFileSync(join(old, '.env'))));
  assert.equal(statSync(join(next, '.env')).mode & 0o777, 0o600);
  const carried = db(next, (store) => ({
    row: store.q("SELECT status, actual_micros FROM reservations WHERE id='r-before'").get(),
    pause: store.getControl('interject_paused'),
    pending: store.getControl('upgrade_pending'),
    chain: JSON.parse(store.getControl('upgrade_chain')),
  }));
  assert.deepEqual({ ...carried.row }, { status: 'settled', actual_micros: 900 });
  assert.equal(carried.pause, 'console');
  assert.equal(carried.pending, null);
  assert.deepEqual(carried.chain.map((e) => [e.root, e.version]), [[old, 'v1.0.0']]);
  assert.equal(PENDING_CONTROL, 'upgrade_pending');
  assert.equal(CHAIN_CONTROL, 'upgrade_chain');
  // The old release refuses to run; the new one passes its own doctor and reports the way back.
  const oldRun = bin(old, 'mode', 'live');
  assert.notEqual(oldRun.status, 0);
  assert.match(oldRun.stderr, /已经迁出/);
  const doctor2 = bin(next, 'doctor');
  assert.equal(doctor2.status, 0, `${doctor2.stdout}\n${doctor2.stderr}`);
  const st = bin(next, 'upgrade', '--status');
  assert.match(st.stdout, /bin\/clo upgrade --rollback/);

  // 4. Something happens in the new release, then the rollback takes it back.
  db(next, (store) => {
    store.q("INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, source, event_key, model, run_gen, created_at, settled_at, provider) VALUES ('r-after', '2026-12-02', '2026-12-02', 'addressed', 'reply', 2000, 1500, 'settled', NULL, 'e2', 'm', 'g', 3, 4, NULL)").run();
  });
  const back = bin(next, 'upgrade', '--rollback', '--wait', '30');
  assert.equal(back.status, 0, `${back.stdout}\n${back.stderr}`);
  assert.match(back.stdout, /回滚完成：现在运行的是 v1\.0\.0/);
  assert.equal(unitRoot(), old);
  assert.equal(readFileSync(join(base, 'unit-state.txt'), 'utf8').trim(), 'active');
  assert.equal(movedOutAtRoot(old).latched, false);
  assert.equal(existsSync(join(old, MOVED_OUT_FILE)), false);
  assert.deepEqual(movedOutAtRoot(next).sources.sort(), ['config', 'db', 'file']);
  const returned = db(old, (store) => ({
    after: store.q("SELECT actual_micros FROM reservations WHERE id='r-after'").get(),
    before: store.q("SELECT status FROM reservations WHERE id='r-before'").get(),
    chain: JSON.parse(store.getControl('upgrade_chain')),
    pending: store.getControl('upgrade_pending'),
  }));
  assert.equal(returned.after.actual_micros, 1500, 'the state came back as it was at the rollback');
  assert.equal(returned.before.status, 'settled');
  assert.deepEqual(returned.chain, []);
  assert.equal(returned.pending, null);
  const oldCfg = readJson(join(old, 'config.json'));
  assert.equal(oldCfg.mode, 'dry-run');
  assert.equal(oldCfg.acks.identityConfirmedAppId, APP_ID);
  assert.equal(oldCfg.movedOut, undefined);
  const doctor3 = bin(old, 'doctor');
  assert.equal(doctor3.status, 0, `${doctor3.stdout}\n${doctor3.stderr}`);
  assert.equal(log('npm').length, 2, 'a rollback installs nothing');
});
