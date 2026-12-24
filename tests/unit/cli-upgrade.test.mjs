// clo upgrade in server layout 2, through the console, in-process: an xdg install under a temp HOME (a release under
// ~/.local/share/clo-qq/releases with `current` pointing to it, one configuration, one state with a ledger, the unit
// installed), a stand-in for the shipped installer that "unpacks" the next release under releases/, stub systemctl and
// loginctl on PATH, and the other release's bin/clo run in-process through the test hook (runPeer), with that
// release's directory as its program location. A fake bot marks READY when the wait sleeps. Every release here is
// built from the working tree, so two versions hold the same code: what differs is the directory, the marker and,
// where a test says so, the lock file it ships. Nothing reaches a network or the real systemd, and no real .env is
// read. Linux only.
// Not covered here: a real download, a real npm ci, a real systemd, a real bot, two releases whose code differs.
// tests/unit/upgrade-release-e2e.test.mjs runs two built releases with their own bin/clo and the real installer.
// None of this has met a real server.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { importConfig } from '../../src/cli/move.mjs';
import { unitRootOf } from '../../src/cli/service.mjs';
import {
  compareVersions, INSTALLER_REL, journalFile, lockBeforeFile, OPEN_PHASES, recipientsConfig, switchConfig, UPGRADE_CONTRACT, UPGRADE_EXIT, UPGRADE_FLAGS,
  upgradeLockFile, withheldConfig, workDirOf,
} from '../../src/cli/upgrade.mjs';
import { CONSUMER_LEASE_KEY } from '../../src/clo-plugin/lib/channels/qq/lease.js';
import { BASE_MARKER, BASE_MARKER_TEXT, resolvePaths, validateBusinessConfig } from '../../src/clo-plugin/lib/core/config.js';
import { MOVED_OUT_FILE, movedOutText } from '../../src/clo-plugin/lib/core/moved.js';
import { RECIPIENTS_V, recipientsOf } from '../../src/clo-plugin/lib/core/recipients.js';
import { d3SetOf } from '../../src/clo-plugin/lib/core/d3Records.js';
import { openStore, SCHEMA_VERSION } from '../../src/clo-plugin/lib/core/store.js';
import { APP_ID, clo, enabledConfig, fakeProvider, fakeTerminal, FAKE_KEY, FAKE_SECRET, GROUP_ID, OWNER_ID, pristineVersionsLock, readJson } from './_cli-helper.mjs';
import { writeRelease } from './_xdg-helper.mjs';

const LINUX_ONLY = process.platform === 'linux' ? false : 'Linux only: the xdg layout, systemd user units and bash';
const BASH = ['/bin/bash', '/usr/bin/bash'].find((p) => existsSync(p));
const SLUG = 'example-owner/clo-qq';
const USERNAME = 'clo-test-bot';
const V1 = 'v1.0.0';
const V2 = 'v1.1.0';
const tmps = [];
after(() => tmps.forEach((b) => rmSync(b, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })));

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const dirOf = (v) => `clo-server-${v}`;

// systemctl: logs to $HOME/systemctl.log, keeps the unit's state in $HOME/unit-state.txt (stop and start change it),
// and fails stop or start when $HOME/stop-fails or $HOME/start-fails exists.
const SYSTEMCTL = `#!${BASH}
printf '%s\\n' "$*" >> "$HOME/systemctl.log"
s=inactive
[ -f "$HOME/unit-state.txt" ] && read -r s < "$HOME/unit-state.txt"
case "$2" in
  is-active) echo "$s"; [ "$s" = active ] && exit 0; exit 3 ;;
  stop) [ -f "$HOME/stop-fails" ] && exit 1; echo inactive > "$HOME/unit-state.txt"; exit 0 ;;
  start) [ -f "$HOME/start-fails" ] && exit 1; echo active > "$HOME/unit-state.txt"; exit 0 ;;
esac
exit 0
`;
const LOGINCTL = `#!${BASH}
printf '%s\\n' "$*" >> "$HOME/loginctl.log"
echo yes
`;
// The shipped installer's stand-in, in the --unpack-only form clo upgrade calls. It logs its arguments and its
// environment, answers --print-top with STUB_LATEST (or STUB_FILE_VERSION for --file), exits with STUB_INSTALL_EXIT
// when that is set (5 leaves the directory, as the real one does), and otherwise copies the release the test built
// for that version from $STUB_SEED into --dir.
const INSTALLER = `#!${BASH}
printf '%s\\n' "$*" >> "$HOME/installer.log"
env >> "$HOME/installer-env.log"
version=''; dir=''; file=''; verify=0; top=0; latest=0
while [ $# -gt 0 ]; do
  case "$1" in
    --version) version="$2"; shift 2 ;;
    --dir) dir="$2"; shift 2 ;;
    --file) file="$2"; shift 2 ;;
    --repo|--sha256-file) shift 2 ;;
    --verify-only) verify=1; shift ;;
    --print-top) top=1; shift ;;
    --latest) latest=1; shift ;;
    *) shift ;;
  esac
done
[ -n "$file" ] && version="\${STUB_FILE_VERSION:-${V2}}"
[ "$latest" -eq 1 ] && version="\${STUB_LATEST:-${V2}}"
if [ "$verify" -eq 1 ]; then
  [ -n "\${STUB_VERIFY_EXIT:-}" ] && exit "$STUB_VERIFY_EXIT"
  echo 'sha256 OK (stub)'
  [ "$top" -eq 1 ] && echo "TOP=clo-server-$version"
  [ -n "\${STUB_VERIFY_LATE_EXIT:-}" ] && exit "$STUB_VERIFY_LATE_EXIT"
  exit 0
fi
case "\${STUB_INSTALL_EXIT:-0}" in 3|4|1) echo 'stub installer failed' >&2; exit "$STUB_INSTALL_EXIT" ;; esac
t="$dir/clo-server-$version"
[ -e "$t" ] && exit 1
cp -a "$STUB_SEED/clo-server-$version" "$t" || exit 4
[ "\${STUB_INSTALL_EXIT:-0}" = 5 ] && exit 5
echo "installed clo-server-$version"
exit 0
`;

function baseConfig() {
  const cfg = enabledConfig();
  cfg.runtime = 'own';
  cfg.qq.groups[GROUP_ID].noticeGiven = true;
  cfg.acks = { q0Recorded: true, d3: 'test-only decision', identityConfirmedAppId: APP_ID, identityConfirmedUsername: USERNAME };
  return cfg;
}

// What every release of these tests ships in place of the working tree's files: the stand-in installer, and a lock
// file without the project's own model locks (lock: more keys of its models section, for a release that ships another
// price book than the one before it).
const shipped = (lock = {}) => {
  const file = pristineVersionsLock();
  file.models = { ...file.models, ...lock };
  return { [INSTALLER_REL]: INSTALLER, 'versions.lock.json': `${JSON.stringify(file, null, 2)}\n` };
};

// One machine: a HOME with an xdg install of one release, a user manager socket, stub tools, and a seed folder the
// stand-in installer copies further releases from.
function machine(label, { version = V1 } = {}) {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), `clo-upg-${label}-`)));
  tmps.push(tmp);
  const home = join(tmp, 'home');
  const base = join(home, '.local', 'share', 'clo-qq');
  const m = {
    tmp, home, base, releases: join(base, 'releases'), configDir: join(home, '.config', 'clo-qq'), stateDir: join(home, '.local', 'state', 'clo-qq'),
    xdg: join(tmp, 'xdg'), stubs: join(tmp, 'stubs'), seed: join(tmp, 'seed'), testRoot: join(tmp, 'test-root'),
  };
  m.cloDir = join(m.stateDir, 'runtime', 'clo');
  m.dbFile = join(m.cloDir, 'clo.db');
  for (const d of [m.releases, m.xdg, m.stubs, m.seed, m.testRoot]) mkdirSync(d, { recursive: true });
  for (const d of [m.configDir, m.stateDir]) {
    mkdirSync(d, { recursive: true, mode: 0o700 });
    chmodSync(d, 0o700);
  }
  writeFileSync(join(m.xdg, 'bus'), '');
  for (const [name, text] of Object.entries({ systemctl: SYSTEMCTL, loginctl: LOGINCTL })) {
    writeFileSync(join(m.stubs, name), text);
    chmodSync(join(m.stubs, name), 0o755);
  }
  writeFileSync(join(base, BASE_MARKER), BASE_MARKER_TEXT);
  m.release = (v) => join(m.releases, dirOf(v));
  // A release under releases/ (as if installed before), or in the seed folder (what the installer would download).
  m.build = (v, { seed = false, lock } = {}) => writeRelease(join(seed ? m.seed : m.releases, dirOf(v)), v, { repo: SLUG, replace: shipped(lock) });
  m.link = (name) => {
    try {
      return basename(realpathSync(join(base, name)));
    } catch {
      return null;
    }
  };
  m.build(version);
  symlinkSync(join('releases', dirOf(version)), join(base, 'current'));
  // CLO_TEST_ROOT only switches test mode on here: the layout comes from the release directory the console is given.
  m.env = { CLO_TEST_UID: '1000', CLO_TEST_USER: 'clo-test', PATH: `${m.stubs}:/usr/bin:/bin`, HOME: home, XDG_RUNTIME_DIR: m.xdg, STUB_SEED: m.seed };
  m.bot = { ready: true, username: USERNAME };
  m.provider = fakeProvider();
  m.unitFile = join(home, '.config', 'systemd', 'user', 'clo-qq.service');
  m.unitState = (s) => (s === undefined ? (existsSync(join(home, 'unit-state.txt')) ? readFileSync(join(home, 'unit-state.txt'), 'utf8').trim() : 'inactive') : writeFileSync(join(home, 'unit-state.txt'), `${s}\n`));
  m.log = (name) => (existsSync(join(home, `${name}.log`)) ? readFileSync(join(home, `${name}.log`), 'utf8').trim().split('\n').filter(Boolean) : []);
  m.clearLogs = () => ['systemctl', 'installer', 'loginctl'].forEach((n) => rmSync(join(home, `${n}.log`), { force: true }));
  m.db = (fn) => {
    const store = openStore(m.dbFile);
    try {
      return fn(store);
    } finally {
      store.close();
    }
  };
  m.raw = (fn, opts = {}) => {
    const db = new DatabaseSync(m.dbFile, opts);
    try {
      return fn(db);
    } finally {
      db.close();
    }
  };
  m.userVersion = (file = m.dbFile) => {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      return db.prepare('PRAGMA user_version').get().user_version;
    } finally {
      db.close();
    }
  };
  m.markReady = (at = Date.now()) => m.db((store) => {
    store.setControl('connected', 'true', 'test');
    store.setControl('last_ready_at', at, 'test');
    store.setControl('heartbeat_at', at, 'test');
    store.setControl('ready_username', m.bot.username, 'test');
    store.setControl('gateway_key', store.key(FAKE_KEY), 'test');
  });
  // The bot's last heartbeat is old by the time the service has been stopped.
  m.ageHeartbeat = () => m.db((store) => store.setControl('heartbeat_at', Date.now() - 10 * 60000, 'test'));
  m.peerLog = [];
  m.steps = [];
  m.hooks = {
    isTTY: false,
    // Each step the run reaches; a test stops the run at one by naming it in m.crashAt.
    at: (name) => {
      m.steps.push(name);
      if (m.crashAt === name) throw new Error(`test: stopped at ${name}`);
    },
    // The fake bot: whenever the wait sleeps and the unit is active, the state gets a READY.
    sleep: async () => {
      if (m.bot.ready && m.unitState() === 'active') m.markReady();
      await new Promise((r) => { setImmediate(r); });
    },
    runPeer: async (dir, argv) => {
      m.peerLog.push({ dir: basename(dir), argv, systemctl: m.log('systemctl').length, current: m.link('current'), journal: m.journal()?.phase ?? null });
      return (m.peer ?? m.at)(dir, argv);
    },
  };
  // The console of one release directory, as its own bin/clo would run it.
  m.at = (dir, argv, { env = {}, now, envProxy } = {}) => clo(m.testRoot, argv, { env: { ...m.env, ...env }, fetch: m.provider.fetch, hooks: m.hooks, now, envProxy, repoRoot: dir });
  // The console the owner types: ~/.local/bin/clo, which is the release current points to.
  m.cli = (argv, opts) => m.at(realpathSync(join(base, 'current')), argv, opts);
  m.cfg = () => readJson(join(m.configDir, 'config.json'));
  m.writeCfg = (cfg) => writeFileSync(join(m.configDir, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 });
  m.eff = () => readJson(join(m.cloDir, 'effective.json'));
  m.lock = () => readJson(join(m.configDir, 'versions.lock.json'));
  m.journal = () => (existsSync(join(m.cloDir, 'upgrade.json')) ? readJson(join(m.cloDir, 'upgrade.json')) : null);
  m.paths = () => resolvePaths({ HOME: home }, { repoRoot: realpathSync(join(base, 'current')) });
  return m;
}

// An install that has run: config, .env, model locks, a D3 record, clo.db with a ledger row and a pause, an effective
// file, and the unit installed and active. The next release is in the seed folder for the installer to "download".
async function installed(m, { cfg = baseConfig(), live = false, install = true, active = true, next = V2 } = {}) {
  // A D3 is recorded only once the set is settled (d3Records.js): after the first lock, the way clo ack d3 files it.
  const d3 = cfg.acks?.d3;
  m.writeCfg(d3 ? { ...cfg, acks: { ...cfg.acks, d3: '' } } : cfg);
  writeFileSync(join(m.configDir, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nCLO_CHAT_API_KEY=${FAKE_KEY}\n`, { mode: 0o600 });
  const refresh = await m.cli(['model', 'refresh']);
  assert.equal(refresh.code, 0, `${refresh.out}\n${refresh.err}`);
  if (d3) assert.equal((await m.cli(['ack', 'd3', d3])).code, 0);
  m.db((store) => {
    store.q("INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, source, event_key, model, run_gen, created_at, settled_at, provider) VALUES ('r-settled', '2026-12-01', '2026-12-01', 'addressed', 'reply', 1000, 900, 'settled', NULL, 'e1', 'm', 'g', 1, 2, NULL)").run();
    store.setControl('interject_paused', 'console', 'test');
    store.setControl('ready_username', USERNAME, 'test');
    store.setControl('heartbeat_at', Date.now() - 10 * 60000, 'test');
  });
  if (install) {
    const inst = await m.cli(['install']);
    assert.equal(inst.code, 0, `${inst.out}\n${inst.err}`);
    if (active) m.unitState('active');
  }
  if (live) {
    m.markReady();
    const r = await m.cli(['mode', 'live']);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    m.ageHeartbeat();
  }
  if (next) m.build(next, { seed: true });
  m.clearLogs();
  return m;
}

const walk = (dir, at = dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name), at) : [relative(at, join(dir, e.name))])).sort() : []);
// A directory's content: every file's name and hash (a link's target), so anything written into it shows.
const treeHash = (dir) => sha(Buffer.from(walk(dir).map((f) => `${f}:${lstatSync(join(dir, f)).isSymbolicLink() ? readlinkSync(join(dir, f)) : sha(readFileSync(join(dir, f)))}`).join('\n')));
// The configuration and the state, without what any command touches (the event log, SQLite's side files).
const stateHash = (m) => sha(Buffer.from([treeHash(m.configDir), ...walk(m.stateDir).filter((f) => !/events\.jsonl$|-wal$|-shm$/.test(f)).map((f) => `${f}:${sha(readFileSync(join(m.stateDir, f)))}`)].join('\n')));
const stops = (m) => m.log('systemctl').filter((l) => / (stop|start|enable|disable|daemon-reload)( |$)/.test(l));
const workLeft = (m) => (existsSync(join(m.stateDir, 'upgrade')) ? readdirSync(join(m.stateDir, 'upgrade')) : []);
const out = (r) => `${r.out}\n${r.err}`;

test('versions compare as releases: a final release is newer than its release candidates', () => {
  assert.ok(compareVersions('v1.1.0', 'v1.0.9') > 0);
  assert.ok(compareVersions('v1.0.0', 'v1.0.0-rc2') > 0);
  assert.ok(compareVersions('v1.0.0-rc2', 'v1.0.0-rc10') < 0);
  assert.equal(compareVersions('v1.0.0', 'v1.0.0'), 0);
  assert.equal(compareVersions('v1.0', 'v1.0.0'), null);
});

test('upgrade, dry-run stays dry-run: the order of the steps, the links flipped, one state untouched in place, nothing written into a release, the unit untouched, acks kept', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('happy'));
  // The effective file as a release from before the usage warning wrote it: no such key, which means off.
  const older = m.eff();
  assert.equal(older.budget.warnAtPercent, 80, 'positive control: the key is there to take out');
  delete older.budget.warnAtPercent;
  writeFileSync(join(m.cloDir, 'effective.json'), `${JSON.stringify(older, null, 2)}\n`);
  assert.equal(Object.hasOwn(m.cfg().budget, 'warnAtPercent'), false, 'and config.json does not set it');
  m.db((store) => {
    // Rows of the state that must simply still be there: a reservation still held, a dedupe row, a send in flight, a counter.
    store.q("INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, source, event_key, model, run_gen, created_at, settled_at, provider) VALUES ('r-held', '2026-12-01', '2026-12-01', 'addressed', 'reply', 4000, NULL, 'held', NULL, 'e2', 'm', 'g', 5, NULL, NULL)").run();
    store.q("INSERT INTO events(event_key, group_key, cls, state, reason, merged_into, run_gen, msg_ts, received_at, updated_at) VALUES ('e2', 'gk', 'at', 'dispatched', NULL, NULL, 'g', 5, 5, 5)").run();
    store.q("INSERT INTO sends(send_id, event_key, group_key, kind, msg_seq, part, text_sha, state, qq_code, http_status, ref_key, run_gen, created_at, updated_at) VALUES ('s1', 'e2', 'gk', 'reply', 1, 0, 'abc', 'sending', NULL, NULL, NULL, 'g', 5, 5)").run();
    store.q("INSERT INTO counters(key, value, expires_at) VALUES ('c-test', 7, 99999999999999)").run();
  });
  // What an earlier run that was killed may have left: a work folder nothing names any more.
  const stale = workDirOf(m.paths(), 'de'.repeat(8));
  mkdirSync(stale, { recursive: true });
  writeFileSync(join(stale, 'preflight.result.json'), '{}');
  const unitBefore = readFileSync(m.unitFile, 'utf8');
  const oldTree = treeHash(m.release(V1));
  const seedTree = treeHash(join(m.seed, dirOf(V2)));
  const envBefore = readFileSync(join(m.configDir, '.env'));
  // The console's own environment holds things the installer must not get.
  const CANARY = 'CANARY-not-a-key-7f3a';
  const r = await m.cli(['upgrade'], { env: { CLO_CHAT_API_KEY: CANARY, CLO_QQ_APP_SECRET: CANARY, HTTPS_PROXY: `http://${CANARY}.invalid:1`, https_proxy: `http://${CANARY}.invalid:1`, ALL_PROXY: `http://${CANARY}.invalid:1` } });
  assert.equal(r.code, UPGRADE_EXIT.ok, out(r));
  assert.equal(existsSync(stale), false, 'the stale work folder was swept');
  assert.match(r.out, /清掉了以前中断的切换/);
  const instEnv = readFileSync(join(m.home, 'installer-env.log'), 'utf8');
  assert.match(instEnv, /^HOME=/m, 'positive control: the installer saw an environment');
  assert.match(instEnv, /^CLO_NODE=/m);
  assert.ok(!instEnv.includes(CANARY) && !/^(CLO_CHAT_API_KEY|CLO_QQ_APP_SECRET|HTTPS_PROXY|https_proxy|ALL_PROXY|CLO_TEST_ROOT)=/m.test(instEnv), 'no key, no proxy variable and no test switch reached the installer');

  // Order: the installer (latest, then the unpack under releases/), the target's preflight, the stop, the flip, the
  // target's finish, the start.
  assert.deepEqual(m.log('installer').map((l) => l.split(' ')[0]), ['--latest', '--version']);
  assert.equal(m.log('installer')[1], `--version ${V2} --repo ${SLUG} --unpack-only --dir ${m.releases} --no-next-steps`);
  assert.deepEqual(m.peerLog.map((p) => [p.dir, p.argv[1]]), [[dirOf(V2), 'preflight'], [dirOf(V2), 'finish']], 'both steps ran in the target release, with its own program location');
  const [pre, fin] = m.peerLog;
  assert.deepEqual([pre.current, pre.journal], [dirOf(V1), 'staged'], 'the preflight ran while the old release was current');
  assert.deepEqual([fin.current, fin.journal], [dirOf(V2), 'switched'], 'the finish ran once current pointed at the target');
  const sys = m.log('systemctl');
  const stopAt = sys.indexOf('--user stop clo-qq.service');
  assert.ok(stopAt >= 0, 'positive control: the service was stopped');
  assert.ok(sys.slice(0, pre.systemctl).every((l) => !/ (stop|start) /.test(l)), 'nothing was stopped before the preflight');
  assert.ok(fin.systemctl > stopAt, 'the finish ran after the stop');
  assert.ok(sys.indexOf('--user start clo-qq.service') > stopAt, 'and the start after the stop');
  assert.deepEqual(m.steps, ['staged', 'installed', 'preflighted', 'stopped', 'lock-rewritten', 'withheld', 'flip-half', 'switched', 'finish-settled', 'finish-started']);

  // The links: relative, as the installer writes them, and nothing temporary left beside them.
  assert.equal(readlinkSync(join(m.base, 'current')), join('releases', dirOf(V2)));
  assert.equal(readlinkSync(join(m.base, 'previous')), join('releases', dirOf(V1)));
  assert.deepEqual(readdirSync(m.base).sort(), ['clo-base.json', 'current', 'previous', 'releases']);
  // The unit: not rewritten, not re-enabled, no daemon-reload. It names current.
  assert.equal(readFileSync(m.unitFile, 'utf8'), unitBefore);
  assert.equal(unitRootOf(unitBefore), join(m.base, 'current'));
  assert.ok(!sys.some((l) => /daemon-reload|enable|disable/.test(l)), sys.join(' | '));
  assert.equal(m.unitState(), 'active');
  // Nothing was written into either release directory: the one left, and the one unpacked (still the installer's bytes).
  assert.equal(treeHash(m.release(V1)), oldTree);
  assert.equal(treeHash(m.release(V2)), seedTree);
  for (const v of [V1, V2]) assert.deepEqual(readdirSync(m.release(v)).filter((n) => /^\.|config\.json$|\.runtime/.test(n) && n !== '.env.example'), [], `no .env, config.json or state in ${v}`);

  // The one configuration and the one state: mode, acks, rows.
  const cfg = m.cfg();
  assert.equal(cfg.mode, 'dry-run');
  assert.equal(m.eff().mode, 'dry-run');
  assert.equal(cfg.acks.identityConfirmedAppId, APP_ID, 'the identity ack came back after READY showed the same pair');
  assert.equal(cfg.acks.identityConfirmedUsername, USERNAME);
  assert.equal(cfg.acks.d3, 'test-only decision');
  assert.equal(cfg.qq.groups[GROUP_ID].noticeGiven, true);
  assert.ok(JSON.stringify(m.eff()).includes(m.release(V2)) && !JSON.stringify(m.eff()).includes(m.release(V1)), 'effective.json was rendered again by the target: its paths point into that release');
  assert.equal(m.eff().budget.warnAtPercent, 80, 'the usage warning is on by default after the upgrade, with nothing written into config.json');
  assert.equal(Object.hasOwn(cfg.budget, 'warnAtPercent'), false);
  m.db((store) => {
    assert.equal(store.q("SELECT status FROM reservations WHERE id='r-settled'").get().status, 'settled');
    assert.equal(store.getControl('interject_paused'), 'console');
    assert.deepEqual({ ...store.q("SELECT status, held_micros FROM reservations WHERE id='r-held'").get() }, { status: 'held', held_micros: 4000 });
    assert.equal(store.q("SELECT state FROM events WHERE event_key='e2'").get().state, 'dispatched', 'the dedupe row');
    assert.equal(store.q("SELECT state FROM sends WHERE send_id='s1'").get().state, 'sending', 'never resent, never dropped');
    assert.equal(store.q("SELECT value FROM counters WHERE key='c-test'").get().value, 7);
    // What the removed mechanism kept in the database is not written any more.
    assert.equal(store.getControl('upgrade_pending'), null);
    assert.equal(store.getControl('upgrade_chain'), null);
    assert.equal(store.getControl('moved_out'), null);
  });
  assert.ok(readFileSync(join(m.configDir, '.env')).equals(envBefore), '.env is the same one file, never copied');
  assert.equal(existsSync(join(m.stateDir, MOVED_OUT_FILE)), false, 'no moved-out lock: nothing moved');
  // The journal is closed, the work folder, the saved lock file and the per-user lock are gone.
  const j = m.journal();
  assert.deepEqual([j.format, j.phase, j.direction, j.from, j.to, j.createdTo, j.wasActive, j.priorMode, j.schemaChange, j.backup], [UPGRADE_CONTRACT, 'done', 'upgrade', { dir: dirOf(V1), version: V1 }, { dir: dirOf(V2), version: V2 }, true, true, 'dry-run', false, null]);
  assert.deepEqual(workLeft(m), []);
  assert.equal(existsSync(lockBeforeFile(m.paths(), j.id)), false);
  assert.equal(existsSync(upgradeLockFile(m.paths())), false);
  assert.equal(statSync(journalFile(m.paths())).mode & 0o077, 0, 'the journal holds the acked AppID: owner only');
  // What it says, and what it never prints.
  assert.match(r.out, /只说明下载完整，不说明是谁构建的/);
  assert.match(r.out, new RegExp(`升级完成：现在运行的是 ${V2.replaceAll('.', '\\.')}`));
  assert.match(r.out, /服务单元没有改/);
  assert.match(r.out, /模式：dry-run（和之前一样）/);
  assert.match(r.out, /要换回去：clo upgrade --rollback/);
  assert.match(r.out, /clo upgrade --prune/);
  assert.match(r.out, /在真实服务器上有记录的只有两次升级（2026-12-17，各一次样本），--rollback、--prune、--continue、--abort 还没有在真实服务器上运行过，其余靠离线测试/);
  for (const bad of [FAKE_KEY, FAKE_SECRET, APP_ID, GROUP_ID, OWNER_ID, m.home]) assert.ok(!out(r).includes(bad), bad);
  // The old release is not current any more: it runs nothing. The new one passes its own doctor.
  const oldRun = await m.at(m.release(V1), ['status']);
  assert.equal(oldRun.code, 78);
  assert.match(oldRun.err, /不是在用的版本/);
  const doctor = await m.cli(['doctor']);
  assert.equal(doctor.code, 0, out(doctor));
  const st = await m.cli(['status']);
  assert.match(st.out, new RegExp(`上一个版本是 ${dirOf(V1).replaceAll('.', '\\.')}，可以用 clo upgrade --rollback`));
});

test('--check only reports: it asks the installer for the latest final release and changes nothing', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('check'));
  const before = [treeHash(m.base), stateHash(m)];
  const r = await m.cli(['upgrade', '--check']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /在用的版本：v1\.0\.0/);
  assert.match(r.out, /最新的正式发布：v1\.1\.0/);
  assert.match(r.out, /只是查看，什么都没有改/);
  assert.deepEqual(m.log('installer'), [`--latest --verify-only --print-top --repo ${SLUG}`]);
  assert.deepEqual(stops(m), [], 'the service was not touched');
  // Already the latest: said so, and a plain upgrade then does nothing either.
  const same = await m.cli(['upgrade', '--check'], { env: { STUB_LATEST: V1 } });
  assert.match(same.out, /已经是最新的正式发布/);
  const noop = await m.cli(['upgrade'], { env: { STUB_LATEST: V1 } });
  assert.equal(noop.code, 0);
  assert.match(noop.out, /什么都没有改/);
  assert.deepEqual(stops(m), []);
  assert.deepEqual([treeHash(m.base), stateHash(m)], before);
  assert.equal(m.journal(), null);
  assert.equal(existsSync(upgradeLockFile(m.paths())), false);
});

test('live stays live when every clo mode live check passes again with the target release', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('live'), { live: true });
  assert.equal(m.eff().mode, 'live', 'positive control: live before');
  // What the files say between the flip and the finish: dry-run, the identity ack withheld.
  let between = null;
  m.peer = (dir, argv) => {
    if (argv[1] === 'finish') between = { mode: m.cfg().mode, effective: m.eff().mode, identity: m.cfg().acks.identityConfirmedAppId, priorMode: m.journal().priorMode };
    return m.at(dir, argv);
  };
  const r = await m.cli(['upgrade', '--version', V2]);
  assert.equal(r.code, UPGRADE_EXIT.ok, out(r));
  assert.deepEqual(between, { mode: 'dry-run', effective: 'dry-run', identity: '', priorMode: 'live' });
  assert.equal(m.cfg().mode, 'live');
  assert.equal(m.eff().mode, 'live');
  assert.match(r.out, /模式：live（和之前一样/);
  assert.deepEqual(m.log('installer').map((l) => l.split(' ')[0]), ['--version'], '--version does not ask for the latest');
});

test('live is not kept when a live check fails with the target release: dry-run, the failing item named, exit 27', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('livefail'), { live: true });
  // Hand edit after going live: the Q0 record is gone, so clo mode live would refuse today.
  const cfg = m.cfg();
  cfg.acks.q0Recorded = false;
  m.writeCfg(cfg);
  const r = await m.cli(['upgrade']);
  assert.equal(r.code, UPGRADE_EXIT.dryRun, out(r));
  assert.equal(m.cfg().mode, 'dry-run');
  assert.equal(m.eff().mode, 'dry-run');
  assert.match(r.out, /切换前是 live，但现在 live 的前置条件有没满足的/);
  assert.match(r.out, /q0|Q0/);
  assert.equal(m.link('current'), dirOf(V2), 'the switch itself went through');
  assert.equal(m.journal().phase, 'done');
});

test('identity: a different READY username, or an ack made without a username, is not kept and live is not restored', { skip: LINUX_ONLY }, async () => {
  {
    const m = await installed(machine('idname'), { live: true });
    m.db((s) => s.markNotice(s.key(GROUP_ID), { chat: 'openrouter', search: 'none' }));
    m.bot.username = 'someone-else';
    const r = await m.cli(['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.dryRun, out(r));
    assert.equal(m.cfg().acks.identityConfirmedAppId, '');
    assert.equal(m.cfg().mode, 'dry-run');
    assert.match(r.out, /机器人身份确认没有保留：平台这次返回的 READY 用户名是 someone-else/);
    assert.equal(m.cfg().qq.groups[GROUP_ID].noticeGiven, true, 'the notices are a separate matter and stay');
    assert.notEqual(m.db((s) => s.noticeOf(s.key(GROUP_ID))), null, 'and so does the /clo notice record');
    // The owner looks, acknowledges, and goes live by hand.
    const ack = await m.cli(['ack', 'identity']);
    assert.equal(ack.code, 0, ack.err);
    assert.equal(m.cfg().acks.identityConfirmedUsername, 'someone-else');
    const live = await m.cli(['mode', 'live']);
    assert.equal(live.code, 0, out(live));
  }
  {
    const cfg = baseConfig();
    delete cfg.acks.identityConfirmedUsername;
    const m = await installed(machine('idold'), { cfg });
    const r = await m.cli(['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.dryRun, out(r));
    assert.equal(m.cfg().acks.identityConfirmedAppId, '');
    assert.match(r.out, /之前那次确认没有记下 READY 用户名/);
  }
});

// The release that ran rendered another primary model than the target renders from the same config and locks.
function otherRecipients(m) {
  const eff = m.eff();
  eff.models.primary.id = 'anthropic/claude-something-older';
  writeFileSync(join(m.cloDir, 'effective.json'), `${JSON.stringify(eff, null, 2)}\n`);
  return eff;
}
// config.json as a version from before D3 was kept per recipient set wrote it: acks.d3 alone.
function dropD3Records(m) {
  const c = m.cfg();
  delete c.acks.d3Records;
  delete c.acks.d3For;
  m.writeCfg(c);
}

test('a changed recipient is a model change: refused without the flags before anything is stopped, and with them notices are cleared, the new set has no D3 and the mode is dry-run', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('recip'), { live: true });
  m.db((s) => s.markNotice(s.key(GROUP_ID), { chat: 'openrouter', search: 'none' }));
  otherRecipients(m);
  dropD3Records(m);
  const refused = await m.cli(['upgrade']);
  assert.equal(refused.code, UPGRADE_EXIT.refused, refused.out);
  assert.match(refused.err, /这算一次模型变更/);
  assert.match(refused.err, /--confirm-model-change --qq-platform-notified/);
  assert.deepEqual(stops(m), [], 'refused before anything was stopped');
  assert.equal(existsSync(m.release(V2)), false, 'and the unpacked directory was removed');
  assert.equal(m.journal(), null);
  assert.equal(m.link('current'), dirOf(V1));
  const half = await m.cli(['upgrade', '--confirm-model-change']);
  assert.equal(half.code, UPGRADE_EXIT.refused);
  assert.match(half.err, /--qq-platform-notified/);
  assert.equal(m.cfg().qq.groups[GROUP_ID].noticeGiven, true, 'control: nothing was cleared by the refusals');

  const r = await m.cli(['upgrade', '--confirm-model-change', '--qq-platform-notified']);
  assert.equal(r.code, UPGRADE_EXIT.dryRun, out(r));
  const cfg = m.cfg();
  assert.equal(cfg.mode, 'dry-run');
  assert.equal(cfg.qq.groups[GROUP_ID].noticeGiven, false);
  assert.equal(m.db((s) => s.noticeOf(s.key(GROUP_ID))), null, 'the /clo notice record goes with the notices');
  assert.equal(cfg.acks.d3, '');
  // A D3 from before the records, with the recipients changed: nothing says the old set was settled, so it is dropped
  // and said so (control: with unchanged recipients it is filed and stays in use, the switchConfig test below).
  assert.deepEqual(cfg.acks.d3Records ?? [], []);
  assert.equal(cfg.acks.identityConfirmedAppId, APP_ID, 'identity is its own question and was kept');
  assert.match(r.out, /以前的版本记的那条 D3（只有 acks\.d3）定不下是给哪个接收方组合记的（接收方变了，或模型还没锁定），没有保留，已清除/);
  assert.doesNotMatch(r.out, /已记到切换前在用的那个接收方组合下/);
  assert.match(r.out, /已按模型变更清除每个群的“已告知”；新的接收方组合没有 D3 记录（原来那个组合也没有）/);
  assert.doesNotMatch(r.out, /不算数，已清除/, 'control for the next test: a text kept for a set is not called dropped');
  const changes = m.lock().models.changes;
  assert.equal(changes.at(-1).kind, 'upgrade');
  assert.equal(changes.at(-1).qqPlatformNotified, true);
  assert.equal(m.journal().recipientsChanged, true);
});

test('upgrade with changed recipients: a D3 a development version bound to model names is dropped and said so (control above: a legacy one is called legacy)', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('d3named'), { live: true });
  otherRecipients(m);
  const c = m.cfg();
  c.acks.d3 = 'typed for names';
  delete c.acks.d3Records;
  c.acks.d3For = { names: { chat: 'openrouter', primary: 'opus-latest', decision: 'anthropic/claude-haiku-5.5', search: 'none' } };
  m.writeCfg(c);
  const r = await m.cli(['upgrade', '--confirm-model-change', '--qq-platform-notified']);
  assert.equal(r.code, UPGRADE_EXIT.dryRun, out(r));
  assert.equal(m.cfg().acks.d3, '');
  assert.equal(m.cfg().acks.d3For, undefined);
  assert.match(r.out, /不是任何接收方组合的记录（手改过，或是开发中的版本留下的），不算数，已清除/);
  assert.doesNotMatch(r.out, /以前的版本记的那条 D3（只有 acks\.d3）/);
});

test('a failed download, verification or npm ci leaves the running release as it was and no new directory', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('inst'));
  const before = [treeHash(m.base), stateHash(m)];
  for (const [exit, code] of [['3', UPGRADE_EXIT.download], ['4', UPGRADE_EXIT.verify], ['5', UPGRADE_EXIT.npm]]) {
    const r = await m.cli(['upgrade', '--version', V2], { env: { STUB_INSTALL_EXIT: exit } });
    assert.equal(r.code, code, `${exit}: ${r.err}`);
    assert.match(r.err, /在用的版本照常运行，服务没有停/);
    assert.equal(existsSync(m.release(V2)), false, `${exit}: nothing is left under releases/`);
  }
  assert.ok(m.log('installer').length >= 3, 'positive control: the installer ran each time');
  assert.deepEqual(stops(m), []);
  assert.equal(m.unitState(), 'active');
  assert.deepEqual([treeHash(m.base), stateHash(m)], before, 'no journal, no work folder, no lock is left');
  // No final release yet: the latest lookup fails, and says a pre-release needs --version.
  const none = await m.cli(['upgrade'], { env: { STUB_VERIFY_EXIT: '3' } });
  assert.equal(none.code, UPGRADE_EXIT.download);
  assert.match(none.err, /预发布要用 --version/);
  // --check goes the same way: 20 when the latest cannot be fetched, 21 when it does not verify, and a refusal by the
  // installer is not called "no final release yet".
  const check3 = await m.cli(['upgrade', '--check'], { env: { STUB_VERIFY_EXIT: '3' } });
  assert.equal(check3.code, UPGRADE_EXIT.download);
  assert.match(check3.err, /还没有正式发布时就是这样/);
  const check4 = await m.cli(['upgrade', '--check'], { env: { STUB_VERIFY_EXIT: '4' } });
  assert.equal(check4.code, UPGRADE_EXIT.verify);
  // A name printed by an installer that then failed is not believed.
  const late = await m.cli(['upgrade', '--check'], { env: { STUB_VERIFY_LATE_EXIT: '4' } });
  assert.equal(late.code, UPGRADE_EXIT.verify, late.out);
  assert.doesNotMatch(late.out, /最新的正式发布：/);
  const check1 = await m.cli(['upgrade', '--check'], { env: { STUB_VERIFY_EXIT: '1' } });
  assert.equal(check1.code, UPGRADE_EXIT.refused);
  assert.match(check1.err, /安装脚本拒绝了/);
  assert.doesNotMatch(check1.err, /还没有正式发布时就是这样/);
  // --file: a tarball that does not verify is not unpacked anywhere.
  writeFileSync(join(m.tmp, 'bad.tar.gz'), 'stub');
  const badFile = await m.cli(['upgrade', '--file', join(m.tmp, 'bad.tar.gz')], { env: { STUB_VERIFY_EXIT: '4' } });
  assert.equal(badFile.code, UPGRADE_EXIT.verify, badFile.err);
  assert.match(badFile.err, /压缩包没有通过核对/);
  assert.deepEqual(readdirSync(m.releases), [dirOf(V1)], 'only the running release is there');
  // What was unpacked is not what was asked for, or does not match its own manifest: 21, removed.
  writeFileSync(join(m.seed, dirOf(V2), 'persona', 'SOUL.md'), 'edited after the manifest was written\n');
  const tampered = await m.cli(['upgrade', '--version', V2]);
  assert.equal(tampered.code, UPGRADE_EXIT.verify, out(tampered));
  assert.match(tampered.err, /不是完整的发布（与发布清单不符：persona\/SOUL\.md）/);
  assert.equal(existsSync(m.release(V2)), false);
  assert.deepEqual(stops(m), []);
  assert.deepEqual([treeHash(m.base), stateHash(m)], before);
});

test('the target release is asked first and its answer decides: a failed preflight, no answer, or another contract number is exit 23 with nothing stopped and the unpacked directory removed', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('pre'));
  // The install's record of its search provider and config.json disagree: a hand edit must not ride an upgrade.
  m.db((store) => store.setControl('search_enabled', 'openrouter-sonar', 'test'));
  const before = stateHash(m);
  // What exists while the target is being asked: a run killed here must be visible to --status and --abort, so the
  // journal is already written and names the directory this run made.
  let during = null;
  m.peer = (dir, argv) => {
    const j = m.journal();
    during = { phase: j.phase, createdTo: j.createdTo, to: j.to.dir, work: existsSync(join(m.stateDir, 'upgrade', argv[3])), current: m.link('current') };
    return m.at(dir, argv);
  };
  const r = await m.cli(['upgrade']);
  assert.deepEqual(during, { phase: 'staged', createdTo: true, to: dirOf(V2), work: true, current: dirOf(V1) });
  assert.equal(r.code, UPGRADE_EXIT.preflight, out(r));
  assert.match(r.err, /目标版本的预检没有通过，什么都没有改，服务没有停/);
  assert.match(r.err, /搜索接口和这套安装记录的不一样/);
  assert.deepEqual(m.peerLog.map((p) => p.argv[1]), ['preflight'], 'positive control: the target was asked, and nothing after it ran');
  assert.deepEqual(stops(m), []);
  assert.equal(existsSync(m.release(V2)), false);
  assert.equal(m.journal(), null, 'a run that fails by itself leaves no journal');
  assert.deepEqual(workLeft(m), []);
  assert.equal(stateHash(m), before, 'the target read the configuration and the state and wrote nothing into them');
  m.db((store) => store.delControl('search_enabled'));

  // A target that does not know the subcommand (an older mechanism): usage error, no answer.
  m.peer = async () => ({ code: 2, out: '', err: '用法：clo upgrade …\n' });
  const unknown = await m.cli(['upgrade']);
  assert.equal(unknown.code, UPGRADE_EXIT.preflight, out(unknown));
  assert.match(unknown.err, /没有按这一版的约定回答预检/);
  // A target that answers with another contract number, even saying ok.
  m.peer = async (dir, argv) => {
    const r2 = await m.at(dir, argv);
    const f = join(m.stateDir, 'upgrade', argv[3], 'preflight.result.json');
    writeFileSync(f, JSON.stringify({ ...readJson(f), contract: UPGRADE_CONTRACT + 1 }));
    return r2;
  };
  const other = await m.cli(['upgrade']);
  assert.equal(other.code, UPGRADE_EXIT.preflight, out(other));
  assert.match(other.err, /没有按这一版的约定回答预检/);
  // An answer for another run.
  m.peer = async (dir, argv) => {
    const r2 = await m.at(dir, argv);
    const f = join(m.stateDir, 'upgrade', argv[3], 'preflight.result.json');
    writeFileSync(f, JSON.stringify({ ...readJson(f), id: 'ab'.repeat(8) }));
    return r2;
  };
  assert.equal((await m.cli(['upgrade'])).code, UPGRADE_EXIT.preflight);
  // The target's own doctor fails on the staged render: named, 23.
  m.peer = null;
  chmodSync(join(m.configDir, '.env'), 0o644);
  const doc = await m.cli(['upgrade']);
  assert.equal(doc.code, UPGRADE_EXIT.preflight, out(doc));
  assert.match(doc.err, /doctor secret_modes/);
  chmodSync(join(m.configDir, '.env'), 0o600);
  assert.deepEqual(stops(m), []);
  assert.equal(existsSync(m.release(V2)), false);
  assert.equal(m.journal(), null);
  assert.equal(m.unitState(), 'active');
  // Positive control: with nothing in the way the same upgrade goes through.
  const ok = await m.cli(['upgrade']);
  assert.equal(ok.code, 0, out(ok));
});

test('upgrade preflight and upgrade finish are steps of a running clo upgrade: by hand they are refused, and only the preflight may run from a release that is not current', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('byhand'));
  m.build(V2);
  const before = stateHash(m);
  // By hand, from the release that is not current: past the "not current" guard, then refused for want of a run.
  const pre = await m.at(m.release(V2), ['upgrade', 'preflight', '--id', 'ab'.repeat(8)]);
  assert.equal(pre.code, UPGRADE_EXIT.preflight, out(pre));
  assert.match(pre.err, /不用手动运行/);
  assert.equal((await m.at(m.release(V2), ['upgrade', 'preflight'])).code, UPGRADE_EXIT.preflight);
  // Every other form from there is stopped by the guard (78), finish included.
  for (const argv of [['upgrade', 'finish', '--id', 'ab'.repeat(8), '--lock-token', 'x'], ['upgrade', '--status'], ['upgrade', '--rollback'], ['upgrade', '--prune']]) {
    const r = await m.at(m.release(V2), argv);
    assert.equal(r.code, 78, argv.join(' '));
    assert.match(r.err, /不是在用的版本/);
  }
  // finish from the current release, by hand: no lock, no journal.
  const fin = await m.cli(['upgrade', 'finish', '--id', 'ab'.repeat(8), '--lock-token', 'x']);
  assert.equal(fin.code, 1);
  assert.match(fin.err, /没有对得上的升级锁/);
  assert.equal((await m.cli(['upgrade', 'finish'])).code, 1);
  assert.equal(stateHash(m), before);
  assert.deepEqual(stops(m), []);
  // A preflight asked for properly (a work folder exists) answers with the contract number and writes only there.
  const id = 'cd'.repeat(8);
  mkdirSync(join(m.stateDir, 'upgrade', id), { recursive: true });
  const asked = await m.at(m.release(V2), ['upgrade', 'preflight', '--id', id]);
  assert.equal(asked.code, 0, out(asked));
  const answer = readJson(join(m.stateDir, 'upgrade', id, 'preflight.result.json'));
  assert.deepEqual([answer.contract, answer.id, answer.ok, answer.schemaChange, answer.schemaTo, answer.version, answer.doctorOk], [UPGRADE_CONTRACT, id, true, false, SCHEMA_VERSION, V2, true]);
  assert.deepEqual(answer.recipients, recipientsOf(m.eff()));
  assert.deepEqual(readdirSync(join(m.stateDir, 'upgrade', id)), ['preflight.result.json'], 'the staged render was removed again');
  rmSync(join(m.stateDir, 'upgrade'), { recursive: true });
  assert.equal(stateHash(m), before, 'nothing of the configuration or the state changed, the live effective.json included');
});

// A run stopped at a named step, as a killed process would leave it: the hook throws there and no handler of the
// upgrade cleans up after it. In-process the lock files' own finally still runs, so the per-user lock and the start
// lock are released; a killed process would leave them for the next run to prove stale.
async function crashAt(m, name, argv = ['upgrade']) {
  m.crashAt = name;
  const r = await m.cli(argv);
  m.crashAt = null;
  // 3: the console that was stopped. 26: the finish was stopped (the other release's process, in a real run), and the
  // run that started it says the switch is not finished.
  assert.equal(r.code, name.startsWith('finish-') ? UPGRADE_EXIT.pending : 3, out(r));
  assert.match(r.err, new RegExp(`test: stopped at ${name}`));
  return r;
}
// The bot never connects: the service fails instead of reaching READY. Returns the way to undo it.
function botFails(m) {
  const sleep = m.hooks.sleep;
  m.bot.ready = false;
  m.hooks.sleep = async () => {
    m.unitState('failed');
  };
  return () => {
    m.bot.ready = true;
    m.hooks.sleep = sleep;
  };
}
const esc = (s) => s.replaceAll('.', '\\.');

test('a release that is already under releases/ is checked against its manifest and reused: no download, no installer; one that does not match is refused with nothing stopped and is not deleted', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('reuse'), { next: null });
  m.build(V2);
  const tree = treeHash(m.release(V2));
  // Does not match its own manifest: 21, nothing stopped, and the directory (not made by this run) stays.
  const soul = join(m.release(V2), 'persona', 'SOUL.md');
  const real = readFileSync(soul);
  writeFileSync(soul, 'edited after the manifest was written\n');
  const bad = await m.cli(['upgrade', '--version', V2]);
  assert.equal(bad.code, UPGRADE_EXIT.verify, out(bad));
  assert.match(bad.err, /不是完整的发布（与发布清单不符：persona\/SOUL\.md）/);
  assert.match(bad.err, /服务没有停/);
  assert.equal(existsSync(m.release(V2)), true, 'a directory this run did not make is never removed by it');
  assert.equal(m.journal(), null);
  assert.deepEqual(stops(m), []);
  writeFileSync(soul, real);
  // npm ci never finished there.
  renameSync(join(m.release(V2), 'node_modules'), join(m.tmp, 'nm'));
  const noNpm = await m.cli(['upgrade', '--version', V2]);
  assert.equal(noNpm.code, UPGRADE_EXIT.verify, out(noNpm));
  assert.match(noNpm.err, /node_modules 不在/);
  renameSync(join(m.tmp, 'nm'), join(m.release(V2), 'node_modules'));
  assert.deepEqual(stops(m), []);
  // node_modules is not what the installer listed after npm ci; a file the manifest does not list; no list at all.
  const wsPkg = join(m.release(V2), 'node_modules', 'ws', 'package.json');
  const wsReal = readFileSync(wsPkg);
  writeFileSync(wsPkg, '{}\n');
  const badModule = await m.cli(['upgrade', '--version', V2]);
  assert.equal(badModule.code, UPGRADE_EXIT.verify, out(badModule));
  assert.match(badModule.err, /不是完整的发布（node_modules 与安装时的清单不符：node_modules\/ws\/package\.json）/);
  writeFileSync(wsPkg, wsReal);
  writeFileSync(join(m.release(V2), 'src', 'extra.mjs'), '// not in the manifest\n');
  const extraFile = await m.cli(['upgrade', '--version', V2]);
  assert.equal(extraFile.code, UPGRADE_EXIT.verify, out(extraFile));
  assert.match(extraFile.err, /发布目录里有清单没有列的文件：src\/extra\.mjs/);
  rmSync(join(m.release(V2), 'src', 'extra.mjs'));
  renameSync(join(m.release(V2), 'NODE_MODULES.sha256'), join(m.tmp, 'listing'));
  const noList = await m.cli(['upgrade', '--version', V2]);
  assert.equal(noList.code, UPGRADE_EXIT.verify, out(noList));
  assert.match(noList.err, /没有 NODE_MODULES\.sha256/);
  renameSync(join(m.tmp, 'listing'), join(m.release(V2), 'NODE_MODULES.sha256'));
  assert.deepEqual(stops(m), [], 'none of them stopped the service');
  assert.equal(m.journal(), null);
  assert.equal(m.link('current'), dirOf(V1));

  const r = await m.cli(['upgrade', '--version', V2]);
  assert.equal(r.code, UPGRADE_EXIT.ok, out(r));
  assert.deepEqual(m.log('installer'), [], 'the installer was not run at all: nothing was downloaded');
  assert.match(r.out, /已经装着，和它的发布清单一致：不用下载/);
  assert.equal(m.journal().createdTo, false);
  assert.equal(m.link('current'), dirOf(V2));
  assert.equal(treeHash(m.release(V2)), tree, 'and nothing was written into it');
  assert.ok(stops(m).includes('--user stop clo-qq.service'), 'positive control: this one did switch');
});

// The database as a release with the previous format left it (store.js, schema 1): no reservations.provider.
function olderDatabase(m) {
  assert.ok(SCHEMA_VERSION >= 2, 'positive control: there is an older format');
  m.raw((db) => {
    db.exec('ALTER TABLE reservations DROP COLUMN provider');
    db.prepare("UPDATE meta SET value='1' WHERE key='schema'").run();
    db.exec('PRAGMA user_version=1');
  });
  assert.equal(m.userVersion(), 1);
}

test('an upgrade that changes the database format: refused without --accept-no-rollback before anything is stopped; with it, a backup is taken after the stop and before the flip, and the release that ran never migrates', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('schema'));
  olderDatabase(m);
  const r = await m.cli(['upgrade']);
  assert.equal(r.code, UPGRADE_EXIT.refused, out(r));
  assert.match(r.err, /--accept-no-rollback/);
  assert.match(r.err, /换回现在这个版本会被拒绝/);
  assert.ok(m.peerLog.some((p) => p.argv[1] === 'preflight'), 'positive control: the target was asked');
  assert.deepEqual(stops(m), []);
  assert.equal(existsSync(m.release(V2)), false);
  assert.equal(m.journal(), null);
  assert.equal(existsSync(join(m.stateDir, 'backups')), false, 'no backup for a refusal');
  assert.equal(m.userVersion(), 1, 'asking did not migrate');

  // Stopped right after the flip: what the release that ran did on its own.
  await crashAt(m, 'switched', ['upgrade', '--accept-no-rollback']);
  const j = m.journal();
  assert.deepEqual([j.phase, j.schemaChange, j.schemaFrom], ['switched', true, 1]);
  assert.match(j.backup, new RegExp(`^clo\\.db\\.before-${esc(V2)}-${j.id}$`));
  const backup = join(m.stateDir, 'backups', j.backup);
  assert.equal(statSync(backup).mode & 0o777, 0o600);
  assert.equal(statSync(join(m.stateDir, 'backups')).mode & 0o777, 0o700);
  assert.equal(m.userVersion(backup), 1);
  assert.equal(m.userVersion(), 1, 'the release that ran did not migrate the database: the target does, when it runs');
  const b = new DatabaseSync(backup, { readOnly: true });
  assert.equal(b.prepare("SELECT status FROM reservations WHERE id='r-settled'").get().status, 'settled', 'the backup holds the ledger');
  b.close();
  assert.ok(m.steps.indexOf('backed-up') > m.steps.indexOf('stopped') && m.steps.indexOf('backed-up') < m.steps.indexOf('flip-half'), m.steps.join(','));
  // Not migrated yet: --abort is still possible (control for the refusal in the next test). The backup stays.
  const ab = await m.cli(['upgrade', '--abort']);
  assert.equal(ab.code, UPGRADE_EXIT.ok, out(ab));
  assert.equal(m.link('current'), dirOf(V1));
  assert.equal(existsSync(backup), true, 'no command deletes a backup');
});

test('once the target has migrated the database --abort is refused and only --continue is left; --status lists the backup; the older release then refuses the rollback in its own preflight', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('migrated'));
  olderDatabase(m);
  await crashAt(m, 'finish-started', ['upgrade', '--accept-no-rollback']);
  assert.equal(m.userVersion(), SCHEMA_VERSION, 'positive control: the target opened the state and migrated it');
  const j = m.journal();
  assert.equal(j.phase, 'switched');
  m.clearLogs();
  const ab = await m.cli(['upgrade', '--abort']);
  assert.equal(ab.code, UPGRADE_EXIT.refused, out(ab));
  assert.match(ab.err, new RegExp(`已经把数据库升到了版本 ${SCHEMA_VERSION}（切换前是 1）`));
  assert.match(ab.err, /只能接着做：clo upgrade --continue/);
  assert.match(ab.err, new RegExp(esc(j.backup)));
  assert.deepEqual(stops(m), [], 'the refused abort stopped nothing');
  assert.equal(m.link('current'), dirOf(V2));
  const c = await m.cli(['upgrade', '--continue']);
  assert.equal(c.code, UPGRADE_EXIT.ok, out(c));
  assert.match(c.out, /这次切换改了数据库格式。切换前的数据库备份在 ~\/\.local\/state\/clo-qq\/backups\//);
  assert.match(c.out, /没有命令会用它；手动换回它会丢掉之后写的账本、去重记录和计数/);
  const st = await m.cli(['upgrade', '--status']);
  assert.match(st.out, new RegExp(`数据库备份（.*只供手动救急.*）：${esc(j.backup)}`));
  // The way back: the older release answers for itself. Both releases hold the same code here, so the newer database
  // is stood in for by a format number above the one this code knows.
  m.raw((db) => db.exec(`PRAGMA user_version=${SCHEMA_VERSION + 1}`));
  m.clearLogs();
  m.peerLog.length = 0;
  const back = await m.cli(['upgrade', '--rollback']);
  assert.equal(back.code, UPGRADE_EXIT.preflight, out(back));
  assert.match(back.err, /上一个版本的预检没有通过，什么都没有改，服务没有停/);
  assert.match(back.err, new RegExp(`数据库版本 ${SCHEMA_VERSION + 1}，这一版只认到 ${SCHEMA_VERSION}`));
  assert.deepEqual(m.peerLog.map((p) => [p.dir, p.argv[1]]), [[dirOf(V1), 'preflight']], 'positive control: the previous release was asked');
  assert.deepEqual(stops(m), []);
  assert.equal(m.link('current'), dirOf(V2));
  assert.equal(existsSync(m.release(V1)), true, 'the previous release is not removed by a refused rollback');
  m.raw((db) => db.exec(`PRAGMA user_version=${SCHEMA_VERSION}`));
});

test('the flip is two renames, and a run that dies right after it leaves a service that can only answer nobody: dry-run, identity withheld; --continue finishes it and puts live back', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('flip'), { live: true });
  // The target ships another price book; the install has its own model locks.
  rmSync(join(m.seed, dirOf(V2)), { recursive: true });
  m.build(V2, { seed: true, lock: { shippedByTarget: { note: 'test-only key of the newer release' } } });
  const lockBefore = readFileSync(join(m.configDir, 'versions.lock.json'), 'utf8');
  assert.ok(m.lock().models.primaryResolved && m.lock().models.lock, 'positive control: the install has a model lock of its own');
  const inoOf = (name) => lstatSync(join(m.base, name)).ino;
  const currentBefore = inoOf('current');

  // Half way through the flip: previous is in place, current still points at the release that ran.
  await crashAt(m, 'flip-half');
  assert.deepEqual([m.link('previous'), m.link('current'), m.journal().phase], [dirOf(V1), dirOf(V1), 'stopping']);
  assert.equal(inoOf('current'), currentBefore, 'current was not touched yet');
  assert.deepEqual(readdirSync(m.base).sort(), ['clo-base.json', 'current', 'previous', 'releases'], 'no temporary link is left');
  assert.equal(m.cfg().mode, 'dry-run', 'the mode was written down before either link changed');
  assert.equal(m.cfg().acks.identityConfirmedAppId, '');
  const ab = await m.cli(['upgrade', '--abort']);
  assert.equal(ab.code, UPGRADE_EXIT.ok, out(ab));
  assert.equal(existsSync(join(m.base, 'previous')), false, 'previous is as it was: absent');
  assert.equal(readFileSync(join(m.configDir, 'versions.lock.json'), 'utf8'), lockBefore);
  assert.equal(m.eff().mode, 'live', 'the way back put live back, through the checks');
  m.ageHeartbeat();
  m.clearLogs();

  // Right after the flip.
  await crashAt(m, 'switched');
  const j = m.journal();
  assert.deepEqual([m.link('previous'), m.link('current'), j.phase, j.priorMode, j.withheld], [dirOf(V1), dirOf(V2), 'switched', 'live', true]);
  assert.notEqual(inoOf('current'), currentBefore, 'current is a new link renamed over the old one');
  assert.equal(lstatSync(join(m.base, 'current')).isSymbolicLink(), true);
  assert.deepEqual(readdirSync(m.base).sort(), ['clo-base.json', 'current', 'previous', 'releases']);
  assert.deepEqual([m.cfg().mode, m.eff().mode, m.cfg().acks.identityConfirmedAppId], ['dry-run', 'dry-run', '']);
  // versions.lock.json: the target's file with the install's own keys, the old content saved beside it.
  assert.equal(readFileSync(lockBeforeFile(m.paths(), j.id), 'utf8'), lockBefore);
  assert.deepEqual(m.lock().models.shippedByTarget, { note: 'test-only key of the newer release' });
  for (const k of ['primarySelector', 'primaryResolved', 'decision', 'lock', 'locks', 'changes']) assert.deepEqual(m.lock().models[k], JSON.parse(lockBefore).models[k], k);
  assert.ok(!stops(m).includes('--user start clo-qq.service'), 'nothing started it');
  // systemd restarts the unit on its own (Restart=on-failure, or a reboot): it runs the target, which applies first as
  // every start does. What it runs on is dry-run, and live by hand is refused until the switch is finished.
  m.unitState('active');
  const applied = await m.cli(['apply']);
  assert.equal(applied.code, 0, out(applied));
  assert.equal(m.eff().mode, 'dry-run');
  m.markReady();
  const live = await m.cli(['mode', 'live']);
  assert.equal(live.code, 1, out(live));
  assert.match(out(live), /identity/);
  assert.match(out(live), /切换版本后身份还没核对：clo upgrade --continue/);
  assert.equal(m.eff().mode, 'dry-run');
  // Nothing else switches or prunes meanwhile; the status says where it stands.
  for (const argv of [['upgrade', '--version', 'v1.2.0'], ['upgrade', '--rollback'], ['upgrade', '--prune'], ['upgrade', '--prune', '--confirm']]) {
    const r = await m.cli(argv);
    assert.equal(r.code, 1, argv.join(' '));
    assert.match(r.err, /停在“switched”这一步，没有做完/, argv.join(' '));
  }
  for (const argv of [['status'], ['upgrade', '--status']]) {
    const st = await m.cli(argv);
    assert.match(st.out, new RegExp(`升级（${j.id}，${esc(V1)} → ${esc(V2)}）已经切换过去，还没收尾。现在的模式是 dry-run，身份确认还没恢复`), argv.join(' '));
  }
  const c = await m.cli(['upgrade', '--continue']);
  assert.equal(c.code, UPGRADE_EXIT.ok, out(c));
  assert.deepEqual([m.cfg().mode, m.eff().mode, m.cfg().acks.identityConfirmedUsername], ['live', 'live', USERNAME]);
  assert.equal(m.journal().phase, 'done');
  assert.equal(existsSync(lockBeforeFile(m.paths(), j.id)), false, 'the saved lock file goes once the switch is done');
  assert.deepEqual(m.lock().models.shippedByTarget, { note: 'test-only key of the newer release' });
  const none = await m.cli(['upgrade', '--continue']);
  assert.equal(none.code, 1);
  assert.match(none.err, /没有等着收尾的切换/);
  const doctor = await m.cli(['doctor']);
  assert.equal(doctor.code, 0, out(doctor));
});

test('--abort in each phase: staged (service never touched), stopping (started again as it was), switched (links, lock file and mode back, the release left finishes the guarded way)', { skip: LINUX_ONLY }, async () => {
  // staged: killed during the download, the install or the preflight.
  {
    const m = await installed(machine('abstaged'), { live: true });
    const before = [treeHash(m.configDir), m.unitState()];
    await crashAt(m, 'installed');
    assert.deepEqual([m.journal().phase, m.journal().createdTo, existsSync(m.release(V2))], ['staged', true, true]);
    const st = await m.cli(['upgrade', '--status']);
    assert.match(st.out, /在停服务之前就中断了/);
    assert.match(st.out, new RegExp(`会删掉这次解开的 releases/${esc(dirOf(V2))}`));
    const again = await m.cli(['upgrade']);
    assert.equal(again.code, 1);
    assert.match(again.err, /停在“staged”这一步/);
    const cont = await m.cli(['upgrade', '--continue']);
    assert.equal(cont.code, 1);
    assert.match(cont.err, /还没有切换过去/);
    const ab = await m.cli(['upgrade', '--abort']);
    assert.equal(ab.code, UPGRADE_EXIT.ok, out(ab));
    assert.match(ab.out, /服务没有动/);
    assert.equal(existsSync(m.release(V2)), false);
    assert.equal(m.journal().phase, 'aborted');
    assert.deepEqual(stops(m), [], 'no stop and no start at any point');
    assert.deepEqual([treeHash(m.configDir), m.unitState()], before);
    assert.deepEqual(workLeft(m), []);
    const none = await m.cli(['upgrade', '--abort']);
    assert.equal(none.code, 1);
    assert.match(none.err, /没有停在半路/);
    const ok = await m.cli(['upgrade']);
    assert.equal(ok.code, UPGRADE_EXIT.ok, `positive control: the same upgrade goes through afterwards\n${out(ok)}`);
    assert.equal(m.eff().mode, 'live');
  }
  // stopping, the configuration not yet touched: started again as it was. With a service that was not running: not
  // started. With a start that fails: said so, exit 24.
  for (const [label, active, startFails] of [['abstop', true, false], ['abidle', false, false], ['abfail', true, true]]) {
    const m = await installed(machine(label), { live: true, active });
    const cfgBefore = treeHash(m.configDir);
    await crashAt(m, 'stopped');
    assert.deepEqual([m.journal().phase, m.journal().withheld, m.journal().wasActive, m.unitState()], ['stopping', false, active, 'inactive']);
    const st = await m.cli(['upgrade', '--status']);
    assert.match(st.out, /停在“服务已停、还没切换完”/);
    m.clearLogs();
    if (startFails) writeFileSync(join(m.home, 'start-fails'), '');
    const ab = await m.cli(['upgrade', '--abort']);
    assert.equal(m.journal().phase, 'aborted', label);
    assert.equal(existsSync(m.release(V2)), false, label);
    assert.equal(treeHash(m.configDir), cfgBefore, `${label}: config.json, .env and versions.lock.json are as they were`);
    assert.equal(m.eff().mode, 'live', `${label}: nothing was written down, so nothing needs the checks again`);
    assert.equal(m.link('current'), dirOf(V1));
    if (startFails) {
      assert.equal(ab.code, UPGRADE_EXIT.notRestarted, out(ab));
      assert.match(ab.err, /撤回做完了，但 clo-qq 没能启动，现在服务是停着的/);
      assert.ok(m.log('systemctl').includes('--user start clo-qq.service'), 'positive control: the start was asked for');
    } else if (active) {
      assert.equal(ab.code, UPGRADE_EXIT.ok, out(ab));
      assert.equal(m.unitState(), 'active');
    } else {
      assert.equal(ab.code, UPGRADE_EXIT.ok, out(ab));
      assert.match(ab.out, /切换前服务没有在运行，所以没有启动/);
      assert.ok(!m.log('systemctl').some((l) => / start /.test(l)), 'no start');
    }
  }
  // switched: the target is current and may have run. Killed once more in the middle of the abort, then again.
  {
    const m = await installed(machine('abswitched'), { live: true });
    const lockBefore = readFileSync(join(m.configDir, 'versions.lock.json'), 'utf8');
    await crashAt(m, 'switched');
    m.unitState('active');
    m.clearLogs();
    m.peerLog.length = 0;
    await crashAt(m, 'abort-restored', ['upgrade', '--abort']);
    assert.ok(m.log('systemctl').includes('--user stop clo-qq.service'), 'whatever ran on the target was stopped before the links changed');
    assert.deepEqual([m.link('current'), existsSync(join(m.base, 'previous')), m.journal().phase], [dirOf(V1), false, 'switched']);
    // The release that is current again takes the same command.
    const ab = await m.cli(['upgrade', '--abort']);
    assert.equal(ab.code, UPGRADE_EXIT.ok, out(ab));
    assert.deepEqual(m.peerLog.map((p) => [p.dir, p.argv[1]]), [[dirOf(V1), 'finish']], 'the release left finished, with its own code');
    assert.match(ab.out, new RegExp(`已撤回没做完的升级（.*）：现在运行的还是 ${esc(V1)}`));
    assert.equal(readFileSync(join(m.configDir, 'versions.lock.json'), 'utf8'), lockBefore);
    assert.deepEqual([m.cfg().mode, m.eff().mode, m.cfg().acks.identityConfirmedUsername], ['live', 'live', USERNAME], 'live came back through the check list, the identity through READY');
    assert.equal(m.journal().phase, 'aborted');
    assert.equal(m.unitState(), 'active');
    assert.equal(existsSync(m.release(V2)), true, 'a release that was switched to stays for --prune');
    assert.deepEqual(workLeft(m), []);
    // Going there again needs no download.
    m.ageHeartbeat();
    m.clearLogs();
    const ok = await m.cli(['upgrade', '--version', V2]);
    assert.equal(ok.code, UPGRADE_EXIT.ok, out(ok));
    assert.deepEqual(m.log('installer'), []);
  }
  // switched, and the way back does not reach READY: undone but not finished; --abort is over, --continue finishes.
  {
    const m = await installed(machine('abpend'), { live: true });
    await crashAt(m, 'switched');
    const undo = botFails(m);
    const ab = await m.cli(['upgrade', '--abort']);
    assert.equal(ab.code, UPGRADE_EXIT.pending, out(ab));
    assert.deepEqual([m.link('current'), m.journal().phase, m.journal().undo, m.eff().mode], [dirOf(V1), 'switched', true, 'dry-run']);
    const st = await m.cli(['upgrade', '--status']);
    assert.match(st.out, new RegExp(`已经撤回到 ${esc(V1)}，还没收尾`));
    const twice = await m.cli(['upgrade', '--abort']);
    assert.equal(twice.code, 1);
    assert.match(twice.err, /只差收尾：clo upgrade --continue/);
    undo();
    const c = await m.cli(['upgrade', '--continue']);
    assert.equal(c.code, UPGRADE_EXIT.ok, out(c));
    assert.deepEqual([m.eff().mode, m.journal().phase], ['live', 'aborted']);
  }
});

test('the service does not stop, something still runs after the stop, or the settings change meanwhile: put back as it was, restarted, and exit 24 only when the restart fails', { skip: LINUX_ONLY }, async () => {
  {
    const m = await installed(machine('nostop'), { live: true });
    const cfgBefore = treeHash(m.configDir);
    writeFileSync(join(m.home, 'stop-fails'), '');
    const r = await m.cli(['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.refused, out(r));
    assert.match(r.err, /clo-qq 服务没有停下来/);
    assert.match(r.err, /已重新启动 clo-qq/);
    assert.deepEqual([m.link('current'), existsSync(m.release(V2)), m.journal().phase, m.eff().mode], [dirOf(V1), false, 'aborted', 'live']);
    assert.equal(treeHash(m.configDir), cfgBefore);
    writeFileSync(join(m.home, 'start-fails'), '');
    const r2 = await m.cli(['upgrade']);
    assert.equal(r2.code, UPGRADE_EXIT.notRestarted, out(r2));
    assert.match(r2.err, /没能重新启动。现在服务是停着的/);
  }
  {
    // A recorded bot process that is still there after the stop.
    const m = await installed(machine('runs'));
    m.hooks.inspectGateway = () => ({ state: 'running', record: { pid: 4242 } });
    const r = await m.cli(['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.refused, out(r));
    assert.match(r.err, /可洛进程 4242 还在运行/);
    assert.ok(m.log('systemctl').includes('--user stop clo-qq.service'), 'positive control: it got as far as the stop');
    assert.deepEqual([m.link('current'), existsSync(join(m.base, 'previous')), existsSync(m.release(V2)), m.unitState()], [dirOf(V1), false, false, 'active']);
    delete m.hooks.inspectGateway;
    const ok = await m.cli(['upgrade']);
    assert.equal(ok.code, UPGRADE_EXIT.ok, `positive control: without it the same upgrade goes through\n${out(ok)}`);
  }
  {
    // A heartbeat that stays fresh (a bot nothing recorded): waited for, then refused. The clock is the test's.
    const m = await installed(machine('beat'));
    let t = Date.now();
    let waited = 0;
    const beat = () => m.raw((db) => db.prepare("UPDATE control SET value=?, updated_at=? WHERE key='heartbeat_at'").run(String(t), t));
    beat();
    m.hooks.sleep = async () => {
      waited += 1;
      t += 1000;
      beat();
    };
    const r = await m.cli(['upgrade'], { now: () => t });
    assert.equal(r.code, UPGRADE_EXIT.refused, out(r));
    assert.match(r.err, /活着的连接租约或新鲜的心跳/);
    assert.ok(waited >= 30, `it waited for the heartbeat to go stale (${waited} sleeps)`);
    assert.deepEqual([m.link('current'), existsSync(m.release(V2)), m.unitState(), m.journal().phase], [dirOf(V1), false, 'active', 'aborted']);
  }
  {
    // Changed during the preflight (another terminal): seen before the service is stopped.
    const m = await installed(machine('toctou'), { live: true });
    m.peer = async (dir, argv) => {
      const r = await m.at(dir, argv);
      if (argv[1] === 'preflight') assert.equal((await m.cli(['mode', 'dry-run'])).code, 0);
      return r;
    };
    const r = await m.cli(['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.refused, out(r));
    assert.match(r.err, /配置在这次切换的检查过程中被改过/);
    assert.match(r.err, /服务没有停/);
    assert.ok(m.peerLog.some((p) => p.argv[1] === 'preflight'), 'positive control: the preflight ran and passed');
    assert.deepEqual(stops(m), []);
    assert.deepEqual([existsSync(m.release(V2)), m.journal(), m.cfg().mode], [false, null, 'dry-run'], 'the owner\'s change stands');
    m.peer = null;
    const ok = await m.cli(['upgrade']);
    assert.equal(ok.code, UPGRADE_EXIT.ok, out(ok));
    assert.match(ok.out, /模式：dry-run（和之前一样）/);
    assert.equal(m.eff().mode, 'dry-run', 'live is not put back over a dry-run the owner chose meanwhile');
  }
  {
    // Changed after the stop, under the start lock: the second look.
    const m = await installed(machine('toctou2'));
    m.hooks.inspectGateway = () => {
      const cfg = m.cfg();
      cfg.qq.groups[GROUP_ID].noticeGiven = false;
      m.writeCfg(cfg);
      return { state: 'none', record: null };
    };
    const r = await m.cli(['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.refused, out(r));
    assert.match(r.err, /配置在这次切换的检查过程中被改过/);
    assert.ok(m.log('systemctl').includes('--user stop clo-qq.service'), 'positive control: this one was past the stop');
    assert.match(r.err, /已重新启动 clo-qq/);
    assert.deepEqual([m.link('current'), existsSync(m.release(V2)), m.unitState()], [dirOf(V1), false, 'active']);
  }
});

test('the bot does not connect after the switch: exit 26, dry-run, identity withheld; a service that was not running is not started; a latched close code is not started either; --continue finishes', { skip: LINUX_ONLY }, async () => {
  {
    const m = await installed(machine('pend'), { live: true });
    const undo = botFails(m);
    const r = await m.cli(['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.pending, out(r));
    assert.match(r.err, /还没有连上/);
    assert.deepEqual([m.link('current'), m.journal().phase, m.journal().priorMode, m.cfg().mode, m.cfg().acks.identityConfirmedAppId], [dirOf(V2), 'switched', 'live', 'dry-run', '']);
    const live = await m.cli(['mode', 'live']);
    assert.equal(live.code, 1, 'no live by hand while identity is unconfirmed');
    undo();
    const c = await m.cli(['upgrade', '--continue']);
    assert.equal(c.code, UPGRADE_EXIT.ok, out(c));
    assert.deepEqual([m.cfg().mode, m.eff().mode, m.cfg().acks.identityConfirmedUsername, m.journal().phase], ['live', 'live', USERNAME, 'done']);
  }
  {
    const m = await installed(machine('idle'), { active: false });
    const r = await m.cli(['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.pending, out(r));
    assert.match(r.out, /切换前服务没有在运行，所以没有启动/);
    assert.ok(!m.log('systemctl').includes('--user start clo-qq.service'));
    assert.equal(m.link('current'), dirOf(V2));
    const c = await m.cli(['upgrade', '--continue']);
    assert.equal(c.code, UPGRADE_EXIT.ok, out(c));
    assert.ok(m.log('systemctl').includes('--user start clo-qq.service'), 'positive control: --continue starts it');
  }
  {
    const m = await installed(machine('latch'));
    m.db((store) => store.setControl('terminal_close', '4914', 'test'));
    const r = await m.cli(['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.pending, out(r));
    assert.equal(m.db((s) => s.getControl('terminal_close')), '4914', 'the latch is in the one state, untouched');
    assert.match(r.out, /锁存着关闭码 4914/);
    assert.ok(!m.log('systemctl').includes('--user start clo-qq.service'));
  }
  {
    // The target's own doctor fails on the live files after the flip: not started, 26.
    const m = await installed(machine('doc'));
    m.peer = (dir, argv) => {
      if (argv[1] === 'finish') chmodSync(join(m.configDir, '.env'), 0o644);
      return m.at(dir, argv);
    };
    const r = await m.cli(['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.pending, out(r));
    assert.match(r.err, /doctor 没有通过，服务没有启动/);
    assert.ok(!m.log('systemctl').includes('--user start clo-qq.service'));
    chmodSync(join(m.configDir, '.env'), 0o600);
    m.peer = null;
    assert.equal((await m.cli(['upgrade', '--continue'])).code, UPGRADE_EXIT.ok);
  }
});

test('--rollback: the same switch to the release previous points to, no download, the one state as it is now, the mode kept; then forward again without deleting anything, and back once more', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('rollback'), { live: true });
  const none = await m.cli(['upgrade', '--rollback']);
  assert.equal(none.code, 1);
  assert.match(none.err, /没有上一个版本/);
  assert.deepEqual(stops(m), []);
  // The owner's rules, written while the first release ran: an upgrade and a rollback keep them as they are.
  const shippedId = JSON.parse(readFileSync(join(m.release(V1), 'policy', 'rules.json'), 'utf8')).rules[0].id;
  assert.equal((await m.cli(['policy', 'rule', 'disable', shippedId, '--reason', '误拦'])).code, 0);
  assert.equal((await m.cli(['policy', 'rule', 'add', 'auction', '星辰拍卖会', '--reason', '自己定的'])).code, 0);
  const localRules = join(m.configDir, 'rules.local.json');
  const localBytes = readFileSync(localRules, 'utf8');
  assert.equal((await m.cli(['upgrade'])).code, UPGRADE_EXIT.ok);
  assert.equal(m.link('current'), dirOf(V2), 'control: the switch happened');
  assert.equal(readFileSync(localRules, 'utf8'), localBytes, 'the owner\'s rules are as they were after the upgrade');
  const listed = await m.cli(['policy', 'rules']);
  assert.match(listed.out, new RegExp(`${esc(shippedId)}（[a-z]+）：停用（误拦`));
  assert.match(listed.out, /local\.auction：星辰拍卖会（自己定的）/);
  // Something the newer release wrote into the state after the upgrade: it must still be there after the way back.
  m.db((store) => store.setControl('interject_paused', 'budget', 'test'));
  m.ageHeartbeat();
  const unit = readFileSync(m.unitFile, 'utf8');
  const trees = [treeHash(m.release(V1)), treeHash(m.release(V2))];
  m.clearLogs();
  m.peerLog.length = 0;
  m.steps.length = 0;

  // The release to go back to no longer matches its lists: refused with 21 before anything is stopped. The same
  // command with the file put back is the positive control, below.
  const oldWs = join(m.release(V1), 'node_modules', 'ws', 'package.json');
  const oldWsReal = readFileSync(oldWs);
  writeFileSync(oldWs, '{}\n');
  const damaged = await m.cli(['upgrade', '--rollback']);
  assert.equal(damaged.code, UPGRADE_EXIT.verify, out(damaged));
  assert.match(damaged.err, /node_modules 与安装时的清单不符：node_modules\/ws\/package\.json/);
  assert.deepEqual(stops(m), []);
  assert.deepEqual([m.link('current'), m.link('previous')], [dirOf(V2), dirOf(V1)]);
  writeFileSync(oldWs, oldWsReal);
  m.clearLogs();
  m.peerLog.length = 0;
  m.steps.length = 0;

  const r = await m.cli(['upgrade', '--rollback']);
  assert.equal(r.code, UPGRADE_EXIT.ok, out(r));
  assert.deepEqual(m.log('installer'), [], 'nothing is downloaded or unpacked for a rollback');
  assert.deepEqual(m.peerLog.map((p) => [p.dir, p.argv[1]]), [[dirOf(V1), 'preflight'], [dirOf(V1), 'finish']], 'the previous release answered and finished with its own code');
  assert.deepEqual([m.link('current'), m.link('previous')], [dirOf(V1), dirOf(V2)], 'previous now points to the release that was left');
  assert.deepEqual(m.steps, ['staged', 'installed', 'preflighted', 'stopped', 'lock-rewritten', 'withheld', 'flip-half', 'switched', 'finish-settled', 'finish-started']);
  const j = m.journal();
  assert.deepEqual([j.direction, j.phase, j.createdTo, j.from.dir, j.to.dir], ['rollback', 'done', false, dirOf(V2), dirOf(V1)]);
  assert.deepEqual([m.cfg().mode, m.eff().mode, m.cfg().acks.identityConfirmedUsername, m.cfg().acks.d3], ['live', 'live', USERNAME, 'test-only decision']);
  assert.equal(m.db((s) => s.getControl('interject_paused')), 'budget', 'the state is the one state: nothing went back in time');
  assert.equal(m.db((s) => s.q("SELECT status FROM reservations WHERE id='r-settled'").get().status), 'settled');
  assert.equal(readFileSync(m.unitFile, 'utf8'), unit);
  assert.deepEqual([treeHash(m.release(V1)), treeHash(m.release(V2))], trees, 'neither release directory was written to');
  assert.equal(readFileSync(localRules, 'utf8'), localBytes, 'and the owner\'s rules after the rollback');
  assert.match(r.out, new RegExp(`回滚完成：现在运行的是 ${esc(V1)}`));
  assert.match(r.out, new RegExp(`要再用它：clo upgrade --version ${esc(V2)}（不用重新下载，也不用删任何东西），或者再 clo upgrade --rollback 一次`));
  assert.match(r.out, /模式：live（和之前一样/);
  for (const bad of [FAKE_KEY, FAKE_SECRET, APP_ID, GROUP_ID, OWNER_ID, m.home]) assert.ok(!out(r).includes(bad), bad);

  // Forward again to the release that is still there: no download, no rm.
  m.ageHeartbeat();
  const fwd = await m.cli(['upgrade', '--version', V2]);
  assert.equal(fwd.code, UPGRADE_EXIT.ok, out(fwd));
  assert.deepEqual(m.log('installer'), []);
  assert.deepEqual([m.link('current'), m.link('previous'), m.eff().mode], [dirOf(V2), dirOf(V1), 'live']);
  // And --rollback once more.
  m.ageHeartbeat();
  const again = await m.cli(['upgrade', '--rollback']);
  assert.equal(again.code, UPGRADE_EXIT.ok, out(again));
  assert.deepEqual([m.link('current'), m.link('previous')], [dirOf(V1), dirOf(V2)]);
  assert.deepEqual(readdirSync(m.releases).sort(), [dirOf(V1), dirOf(V2)]);

  // The previous release is gone (deleted by hand): refused, nothing stopped.
  m.clearLogs();
  renameSync(m.release(V2), join(m.tmp, 'gone'));
  const gone = await m.cli(['upgrade', '--rollback']);
  assert.equal(gone.code, 1);
  assert.match(gone.err, /previous 指向的目录不在了/);
  const st = await m.cli(['status']);
  assert.match(st.out, /previous 指向的目录不在了，换不回上一个版本/);
  renameSync(join(m.tmp, 'gone'), m.release(V2));
  // It no longer matches its manifest: refused with 21, nothing stopped, not deleted.
  writeFileSync(join(m.release(V2), 'persona', 'SOUL.md'), 'edited\n');
  const bad = await m.cli(['upgrade', '--rollback']);
  assert.equal(bad.code, UPGRADE_EXIT.verify, out(bad));
  assert.match(bad.err, /不是完整的发布/);
  assert.equal(existsSync(m.release(V2)), true);
  assert.deepEqual(stops(m), []);
  assert.equal(m.link('current'), dirOf(V1));
});

test('a clo mode the owner runs after the switch is the later word: --continue does not put live back', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('modeword'), { live: true });
  const undo = botFails(m);
  const r = await m.cli(['upgrade']);
  assert.equal(r.code, UPGRADE_EXIT.pending, out(r));
  assert.equal(m.journal().priorMode, 'live', 'positive control: --continue would restore live');
  // The owner sorts it out by hand: the bot connects, identity, live; later, dry-run.
  m.unitState('active');
  m.markReady();
  const ack = await m.cli(['ack', 'identity']);
  assert.equal(ack.code, 0, ack.err);
  const live = await m.cli(['mode', 'live']);
  assert.equal(live.code, 0, out(live));
  assert.match(live.out, /模式以你这次定的为准/);
  assert.equal(m.eff().mode, 'live');
  const stLive = await m.cli(['upgrade', '--status']);
  assert.match(stLive.out, /现在的模式是 live，机器人身份已确认（模式是你之后自己用 clo mode 定的，收尾时不会改）/);
  const dry = await m.cli(['mode', 'dry-run']);
  assert.equal(dry.code, 0, dry.err);
  assert.deepEqual([m.journal().priorMode, m.journal().modeDecided, m.journal().phase], ['dry-run', true, 'switched']);
  undo();
  const c = await m.cli(['upgrade', '--continue']);
  assert.equal(c.code, UPGRADE_EXIT.ok, out(c));
  assert.deepEqual([m.cfg().mode, m.eff().mode], ['dry-run', 'dry-run']);
  assert.match(c.out, /模式：dry-run（切换之后你自己用 clo mode 定过，这里没有改）/);
  assert.doesNotMatch(c.out, /模式：live/);
  assert.equal(m.journal().phase, 'done');
});

// Live before, D3 gone by a hand edit: what the target's live check would refuse on. The owner's terminal is the
// hooks' isTTY and readLine (the finish's own terminal in a real run).
async function liveWithoutD3(m) {
  await installed(m, { live: true });
  const cfg = m.cfg();
  cfg.acks.d3 = '';
  delete cfg.acks.d3Records;
  m.writeCfg(cfg);
  return m;
}

test('D3 missing at a terminal: the upgrade shows the §4.2 points, records the typed decision after a y, and live comes back; with no terminal nothing is asked and live is not restored (control)', { skip: LINUX_ONLY }, async () => {
  {
    const m = await liveWithoutD3(machine('d3tty'));
    const term = fakeTerminal(['升级后重新决定', 'y']);
    Object.assign(m.hooks, { isTTY: true, readLine: term.readLine });
    const r = await m.cli(['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.ok, out(r));
    assert.equal(term.asked, 2);
    assert.match(r.out, /§4\.2/);
    assert.deepEqual([m.cfg().acks.d3, m.cfg().mode, m.eff().mode], ['升级后重新决定', 'live', 'live']);
    assert.match(r.out, /模式：live（和之前一样/);
  }
  {
    const m = await liveWithoutD3(machine('d3notty'));
    const term = fakeTerminal(['should not be read', 'y']);
    Object.assign(m.hooks, { isTTY: false, readLine: term.readLine });
    const r = await m.cli(['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.dryRun, out(r));
    assert.equal(term.asked, 0);
    assert.doesNotMatch(r.out, /请输入你的决定/);
    assert.match(r.out, /d3：/);
    assert.deepEqual([m.cfg().acks.d3, m.cfg().mode], ['', 'dry-run']);
  }
});

test('D3 at a terminal after a change of recipients: recorded, but the mode stays dry-run and the notices stay cleared; a set with its own earlier record is not asked about', { skip: LINUX_ONLY }, async () => {
  {
    const m = await installed(machine('d3recip'), { live: true });
    otherRecipients(m);
    dropD3Records(m);
    const term = fakeTerminal(['换了模型，已报告平台', 'y']);
    Object.assign(m.hooks, { isTTY: true, readLine: term.readLine });
    const r = await m.cli(['upgrade', '--confirm-model-change', '--qq-platform-notified']);
    assert.equal(r.code, UPGRADE_EXIT.dryRun, out(r));
    assert.deepEqual([m.cfg().acks.d3, m.cfg().mode, m.cfg().qq.groups[GROUP_ID].noticeGiven], ['换了模型，已报告平台', 'dry-run', false]);
    assert.match(r.out, /D3 已按你刚才输入的重新记录/);
  }
  {
    const m = await installed(machine('d3back'), { live: true });
    const renderedNow = d3SetOf(recipientsOf(m.eff()));
    const eff = otherRecipients(m);
    // The D3 in use is the record of the older set, which ran; the set the target renders has its own record from before.
    const c = m.cfg();
    c.acks.d3 = 'for the older set';
    c.acks.d3Records = [
      { set: d3SetOf(recipientsOf(eff)), text: 'for the older set', at: '2026-12-01T00:00:00.000Z' },
      { set: renderedNow, text: 'for the set rendered now', at: '2026-12-01T00:00:00.000Z' },
    ];
    m.writeCfg(c);
    const term = fakeTerminal(['never read', 'y']);
    Object.assign(m.hooks, { isTTY: true, readLine: term.readLine });
    const r = await m.cli(['upgrade', '--confirm-model-change', '--qq-platform-notified']);
    assert.equal(r.code, UPGRADE_EXIT.dryRun, out(r));
    const next = m.cfg();
    assert.equal(next.acks.d3, 'for the set rendered now');
    assert.equal(term.asked, 0, 'no question');
    assert.match(r.out, /D3 用的是新组合以前的记录/);
    assert.deepEqual(next.acks.d3Records.map((x) => x.text).sort(), ['for the older set', 'for the set rendered now']);
    assert.deepEqual([next.qq.groups[GROUP_ID].noticeGiven, next.mode], [false, 'dry-run'], 'notices are cleared all the same');
  }
});

test('--continue at a terminal asks for a missing D3 too, and then restores live', { skip: LINUX_ONLY }, async () => {
  const m = await liveWithoutD3(machine('d3cont'));
  const undo = botFails(m);
  const first = fakeTerminal(['too early', 'y']);
  Object.assign(m.hooks, { isTTY: true, readLine: first.readLine });
  const r = await m.cli(['upgrade']);
  assert.equal(r.code, UPGRADE_EXIT.pending, out(r));
  assert.equal(first.asked, 0, 'not asked before the bot is back');
  undo();
  const term = fakeTerminal(['收尾时记录', 'y']);
  m.hooks.readLine = term.readLine;
  const c = await m.cli(['upgrade', '--continue']);
  assert.equal(c.code, UPGRADE_EXIT.ok, out(c));
  assert.equal(term.asked, 2);
  assert.deepEqual([m.cfg().acks.d3, m.eff().mode], ['收尾时记录', 'live']);
});

test('--prune lists the releases neither link points to and deletes nothing; with --confirm it deletes exactly those, sparing current, previous and everything that is not a release', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('prune'));
  assert.equal((await m.cli(['upgrade'])).code, UPGRADE_EXIT.ok);
  m.clearLogs();
  // Two more releases nothing points to, and things under releases/ that are not releases.
  m.build('v0.9.0');
  m.build('v1.2.0-rc1');
  mkdirSync(join(m.releases, 'notes'));
  writeFileSync(join(m.releases, 'notes', 'keep.txt'), 'the owner put this here\n');
  writeFileSync(join(m.releases, 'clo-server-v7.7.7'), 'a file with a release name\n');
  mkdirSync(join(m.releases, 'clo-server-v8.8.8'));
  writeFileSync(join(m.releases, 'clo-server-v8.8.8', 'half.txt'), 'no release marker: not a release\n');
  symlinkSync(dirOf('v0.9.0'), join(m.releases, 'clo-server-v6.6.6'));
  mkdirSync(join(m.stateDir, 'backups'), { recursive: true });
  writeFileSync(join(m.stateDir, 'backups', 'clo.db.before-v1.1.0-0123456789abcdef'), 'a backup\n');
  const all = () => readdirSync(m.releases).sort();
  const everything = all();
  const state = stateHash(m);

  const list = await m.cli(['upgrade', '--prune']);
  assert.equal(list.code, UPGRADE_EXIT.ok, out(list));
  assert.match(list.out, /可以删的旧版本：clo-server-v0\.9\.0、clo-server-v1\.2\.0-rc1。什么都没有删。要删：clo upgrade --prune --confirm/);
  assert.match(list.out, /在用的和上一个版本（不会删）：clo-server-v1\.0\.0、clo-server-v1\.1\.0/);
  assert.match(list.out, /不是版本目录的东西（没有动，也不会删）：clo-server-v6\.6\.6、clo-server-v7\.7\.7、clo-server-v8\.8\.8、notes/);
  assert.deepEqual(all(), everything, 'listing deleted nothing');
  const st = await m.cli(['upgrade', '--status']);
  assert.match(st.out, /其中不在用的 2 个可以用 clo upgrade --prune 清理/);

  const r = await m.cli(['upgrade', '--prune', '--confirm']);
  assert.equal(r.code, UPGRADE_EXIT.ok, out(r));
  assert.match(r.out, /已删掉：clo-server-v0\.9\.0、clo-server-v1\.2\.0-rc1/);
  assert.deepEqual(all(), [dirOf(V1), dirOf(V2), 'clo-server-v6.6.6', 'clo-server-v7.7.7', 'clo-server-v8.8.8', 'notes']);
  assert.equal(readFileSync(join(m.releases, 'notes', 'keep.txt'), 'utf8'), 'the owner put this here\n');
  assert.deepEqual([m.link('current'), m.link('previous')], [dirOf(V2), dirOf(V1)]);
  assert.equal(stateHash(m), state, 'the configuration, the state and the backups were not touched');
  assert.deepEqual(stops(m), [], 'pruning does not touch the service');
  assert.equal(existsSync(upgradeLockFile(m.paths())), false);
  const empty = await m.cli(['upgrade', '--prune', '--confirm']);
  assert.equal(empty.code, UPGRADE_EXIT.ok);
  assert.match(empty.out, /没有可以删的旧版本/);
  // The rollback still works: previous was spared.
  m.ageHeartbeat();
  assert.equal((await m.cli(['upgrade', '--rollback'])).code, UPGRADE_EXIT.ok);
});

test('--status is read-only: base, current, previous, installed releases, the unit, the journal, the backups; no ID, no Key, no home directory', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('status'));
  const before = [treeHash(m.base), stateHash(m)];
  const fresh = await m.cli(['upgrade', '--status']);
  assert.equal(fresh.code, 0, out(fresh));
  assert.match(fresh.out, /程序：~\/\.local\/share\/clo-qq（配置 ~\/\.config\/clo-qq，状态 ~\/\.local\/state\/clo-qq）/);
  assert.match(fresh.out, new RegExp(`在用的版本（current）：${esc(dirOf(V1))}，来自 ${SLUG}`));
  assert.match(fresh.out, /上一个版本（previous）：没有（还没有升级过）/);
  assert.match(fresh.out, new RegExp(`装着的版本：${esc(dirOf(V1))}。`));
  assert.match(fresh.out, /服务单元：指向 ~\/\.local\/share\/clo-qq\/current，状态 active/);
  assert.match(fresh.out, /升级记录：没有/);
  assert.match(fresh.out, /数据库备份：没有/);
  assert.deepEqual([treeHash(m.base), stateHash(m)], before, 'nothing was written');
  assert.deepEqual(stops(m), []);
  assert.equal((await m.cli(['upgrade'])).code, UPGRADE_EXIT.ok);
  const after = await m.cli(['upgrade', '--status']);
  assert.match(after.out, new RegExp(`上一个版本（previous）：${esc(dirOf(V1))}`));
  assert.match(after.out, new RegExp(`装着的版本：${esc(dirOf(V1))}、${esc(dirOf(V2))}。`));
  assert.match(after.out, new RegExp(`升级记录：最近一次是升级（[0-9a-f]{16}，${esc(V1)} → ${esc(V2)}），已做完`));
  assert.match(after.out, /可以用 clo upgrade --rollback 换回去/);
  for (const r of [fresh, after]) {
    for (const bad of [FAKE_KEY, FAKE_SECRET, APP_ID, GROUP_ID, OWNER_ID, m.home]) assert.ok(!out(r).includes(bad), bad);
  }
  // A journal that cannot be read: said so, and no switch starts on top of it.
  writeFileSync(join(m.cloDir, 'upgrade.json'), '{ not json');
  assert.match((await m.cli(['upgrade', '--status'])).out, /升级记录读不出来/);
  const blocked = await m.cli(['upgrade', '--rollback']);
  assert.equal(blocked.code, 1);
  assert.match(blocked.err, /升级记录读不出来/);
  // A journal of the earlier mechanism (another format number) is not this one's.
  writeFileSync(join(m.cloDir, 'upgrade.json'), JSON.stringify({ id: 'ab'.repeat(8), kind: 'upgrade', phase: 'exported' }));
  assert.equal((await m.cli(['upgrade', '--continue'])).code, 1);
});

test('refusals before anything is touched', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('refuse'));
  const before = [treeHash(m.base), stateHash(m)];
  const cases = [
    [['upgrade', '--version', '1.1.0'], {}, 2, /--version 要写成/],
    [['upgrade', '--version', V1], {}, 1, /不重装同一个版本/],
    [['upgrade', '--version', 'v0.9.0'], {}, 1, /clo upgrade 不往回装/],
    [['upgrade'], { STUB_LATEST: 'v0.9.0' }, 0, null],
    [['upgrade', '--check', '--rollback'], {}, 2, /不能一起用/],
    [['upgrade', '--rollback'], {}, 1, /没有可以回滚到的版本/],
    [['upgrade', '--continue'], {}, 1, /没有等着收尾的切换/],
    [['upgrade', '--abort'], {}, 1, /没有停在半路/],
    [['upgrade', '--file', join(m.tmp, 'x.tar.gz'), '--version', V2], {}, 2, /不能一起用/],
    [['upgrade', '--sha256-file', join(m.tmp, 'x.sha256')], {}, 2, /只和 --file 一起用/],
    [['upgrade', '--wait', '5'], {}, 2, /--wait 要写 30 到 900/],
    [['upgrade', 'adopt'], {}, 2, /用法/],
    [['upgrade', '--repo', 'not a repo'], {}, 2, /owner\/name/],
    // A flag the form does not take, a mistyped one above all: usage, never an upgrade.
    [['upgrade', '--chek'], {}, 2, /clo upgrade 不认识 --chek/],
    [['upgrade', '--dry-run'], {}, 2, /不认识 --dry-run/],
    [['upgrade', '--versoin', V2], {}, 2, /不认识 --versoin/],
    [['upgrade', '--rollback', '--version', V1], {}, 2, /clo upgrade --rollback 不认识 --version/],
    [['upgrade', '--rollback', '--file', join(m.tmp, 'x.tar.gz')], {}, 2, /不认识 --file/],
    [['upgrade', '--check', '--wait', '60'], {}, 2, /clo upgrade --check 不认识 --wait/],
    [['upgrade', '--status', '--repo', SLUG], {}, 2, /它不带别的参数/],
    [['upgrade', '--continue', '--version', V2], {}, 2, /不认识 --version/],
    [['upgrade', '--prune', '--version', V2], {}, 2, /clo upgrade --prune 不认识 --version/],
    [['upgrade', '--confirm'], {}, 2, /clo upgrade 不认识 --confirm/],
    [['upgrade', 'preflight', '--id', 'x', '--bogus'], {}, 2, /clo upgrade preflight 不认识 --bogus/],
    [['upgrade', 'finish', '--bundle', m.tmp], {}, 2, /clo upgrade finish 不认识 --bundle/],
    [['upgrade', 'preflight', 'extra'], {}, 2, /用法/],
    // root: systemctl --user would be root's own manager.
    [['upgrade'], { CLO_TEST_UID: '0' }, 1, /不要用 root 运行 clo upgrade/],
    [['upgrade', '--check'], { CLO_TEST_UID: '0' }, 1, /不要用 root 运行 clo upgrade --check/],
    [['upgrade', '--rollback'], { CLO_TEST_UID: '0' }, 1, /不要用 root/],
    [['upgrade', '--continue'], { CLO_TEST_UID: '0' }, 1, /不要用 root/],
    [['upgrade', '--abort'], { CLO_TEST_UID: '0' }, 1, /不要用 root/],
    [['upgrade', '--prune'], { CLO_TEST_UID: '0' }, 1, /不要用 root/],
    // No user manager to talk to.
    [['upgrade'], { XDG_RUNTIME_DIR: join(m.tmp, 'nowhere') }, 1, /XDG_RUNTIME_DIR|systemctl --user|用户/],
  ];
  assert.deepEqual(Object.keys(UPGRADE_FLAGS).sort(), ['--abort', '--check', '--continue', '--prune', '--rollback', '--status', 'finish', 'forward', 'preflight']);
  assert.deepEqual(UPGRADE_EXIT, { ok: 0, refused: 1, usage: 2, download: 20, verify: 21, npm: 22, preflight: 23, notRestarted: 24, pending: 26, dryRun: 27 });
  assert.deepEqual(OPEN_PHASES, ['staged', 'stopping', 'switched']);
  for (const [argv, env, code, re] of cases) {
    const r = await m.cli(argv, { env });
    assert.equal(r.code, code, `${argv.join(' ')}: ${out(r)}`);
    if (re) assert.match(r.err, re, argv.join(' '));
  }
  // Node's env proxy is on in this console: refused before the installer is asked anything.
  m.clearLogs();
  for (const argv of [['upgrade'], ['upgrade', '--check'], ['upgrade', '--version', V2]]) {
    const r = await m.cli(argv, { envProxy: 'NODE_USE_ENV_PROXY=1' });
    assert.equal(r.code, 1, argv.join(' '));
    assert.match(r.err, /NODE_USE_ENV_PROXY/, argv.join(' '));
  }
  // Another clo upgrade holds the per-user lock.
  const lockFile = upgradeLockFile(m.paths());
  assert.equal(lockFile, join(m.stateDir, 'upgrade.lock'));
  writeFileSync(lockFile, JSON.stringify({ pid: process.pid, token: 'x' }));
  const busy = await m.cli(['upgrade']);
  assert.equal(busy.code, 1);
  assert.match(busy.err, /另一个 clo upgrade 正在进行/);
  assert.ok(existsSync(lockFile), 'someone else\'s lock is not removed');
  rmSync(lockFile);
  // A lock whose holder is gone is reclaimed: the command gets as far as the next refusal (the edited installer).
  // The installer is edited in a copy of the release, never in the fixture the other checks hash.
  const installer = join(m.release(V1), ...INSTALLER_REL.split('/'));
  writeFileSync(lockFile, JSON.stringify({ pid: 2 ** 22 + 12345, startTime: 'never', token: 'x' }));
  writeFileSync(installer, `${INSTALLER}\n# edited\n`);
  const stale = await m.cli(['upgrade']);
  assert.equal(stale.code, 1);
  assert.match(stale.err, /校验值不一致（文件被改过），不用它下载和核对新版本/, 'past the stale lock, and the edited installer is not run');
  assert.equal(existsSync(lockFile), false, 'and the lock is released');
  const editedCheck = await m.cli(['upgrade', '--check']);
  assert.equal(editedCheck.code, 1);
  assert.match(editedCheck.err, /校验值不一致/);
  writeFileSync(installer, INSTALLER);
  // No repository in the marker: --repo or --file is needed.
  const marker = join(m.release(V1), 'clo-server.json');
  const markerText = readFileSync(marker, 'utf8');
  writeFileSync(marker, `{"layout":"server","version":"${V1}"}\n`);
  const norepo = await m.cli(['upgrade']);
  assert.equal(norepo.code, 1);
  assert.match(norepo.err, /--repo <owner\/name>/);
  writeFileSync(marker, markerText);
  // This install gave its state away (clo move export): it does not switch versions.
  writeFileSync(join(m.stateDir, MOVED_OUT_FILE), movedOutText({ bundleId: 'ab'.repeat(8), at: '2026-12-15T00:00:00.000Z' }));
  for (const argv of [['upgrade', '--version', V2], ['upgrade', '--rollback']]) {
    const r = await m.cli(argv);
    assert.equal(r.code, 1, argv.join(' '));
    assert.match(r.err, /这里不切换版本/, argv.join(' '));
  }
  rmSync(join(m.stateDir, MOVED_OUT_FILE));

  assert.deepEqual(m.log('installer'), [], 'the installer never ran');
  assert.deepEqual(stops(m), []);
  assert.deepEqual([treeHash(m.base), stateHash(m)], before);

  // Positive control: the same install upgrades once nothing is in the way; --file uses no repository.
  writeFileSync(join(m.tmp, 'clo-server-v1.1.0.tar.gz'), 'stub');
  writeFileSync(marker, `{"layout":"server","version":"${V1}"}\n`);
  const ok = await m.cli(['upgrade', '--file', join(m.tmp, 'clo-server-v1.1.0.tar.gz')]);
  assert.equal(ok.code, 0, out(ok));
  assert.deepEqual(m.log('installer'), [
    `--file ${join(m.tmp, 'clo-server-v1.1.0.tar.gz')} --verify-only --print-top`,
    `--file ${join(m.tmp, 'clo-server-v1.1.0.tar.gz')} --unpack-only --dir ${m.releases} --no-next-steps`,
  ]);
});

test('only in an installed xdg layout, with the service of this install and a state: a dev checkout, a release unpacked by hand, no unit, a foreign unit and no clo.db are refused', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('where'), { install: false });
  // A development checkout (the plain test root of every other test file).
  const dev = await clo(m.testRoot, ['upgrade'], { env: m.env });
  assert.equal(dev.code, 1);
  assert.match(dev.err, /clo upgrade 只在服务器版里用/);
  // A release directory unpacked by hand, outside a program base: the plain layout. Every form refuses, with the way.
  for (const argv of [['upgrade'], ['upgrade', '--check'], ['upgrade', '--status'], ['upgrade', '--rollback'], ['upgrade', '--continue'], ['upgrade', '--abort'], ['upgrade', '--prune'], ['upgrade', 'preflight', '--id', 'ab'.repeat(8)], ['upgrade', 'finish', '--id', 'ab'.repeat(8), '--lock-token', 'x']]) {
    const r = await clo(m.testRoot, argv, { env: { ...m.env, CLO_TEST_LAYOUT: 'server' } });
    assert.ok([1, UPGRADE_EXIT.preflight].includes(r.code), `${argv.join(' ')}: ${out(r)}`);
    assert.match(r.err, /不是用安装脚本装的/, argv.join(' '));
    assert.match(r.err, /clo move import/, argv.join(' '));
  }
  assert.deepEqual(m.log('installer'), []);
  // No unit.
  const none = await m.cli(['upgrade']);
  assert.equal(none.code, 1);
  assert.match(none.err, /还没有装 clo-qq 服务/);
  // A unit clo install did not write, and one that names another root.
  mkdirSync(join(m.home, '.config', 'systemd', 'user'), { recursive: true });
  writeFileSync(m.unitFile, '[Service]\nExecStart=/bin/true\n');
  const foreign = await m.cli(['upgrade']);
  assert.equal(foreign.code, 1);
  assert.match(foreign.err, /不是 clo install 写的/);
  rmSync(m.unitFile);
  assert.equal((await m.cli(['install'])).code, 0);
  const unit = readFileSync(m.unitFile, 'utf8');
  writeFileSync(m.unitFile, unit.replaceAll(join(m.base, 'current'), join(m.tmp, 'elsewhere', 'clo-server-v0.9.0')));
  const other = await m.cli(['upgrade']);
  assert.equal(other.code, 1, out(other));
  assert.match(other.err, /用的不是这一份安装/);
  writeFileSync(m.unitFile, unit);
  // No state yet.
  renameSync(m.dbFile, `${m.dbFile}.aside`);
  const nodb = await m.cli(['upgrade']);
  assert.equal(nodb.code, 1);
  assert.match(nodb.err, /还没有 clo\.db/);
  renameSync(`${m.dbFile}.aside`, m.dbFile);
  assert.deepEqual(m.log('installer'), []);
  assert.deepEqual(stops(m).filter((l) => / (stop|start) /.test(l)), []);
  m.unitState('active');
  const ok = await m.cli(['upgrade']);
  assert.equal(ok.code, UPGRADE_EXIT.ok, `positive control\n${out(ok)}`);
});

test('static: the upgrade code makes no request of its own, runs no shell string, never reads the keys, signals nothing, and has none of the removed hand-over', () => {
  const src = readFileSync(new URL('../../src/cli/upgrade.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('runInstaller'), 'positive control: the file read is the upgrade code');
  for (const [re, what] of [
    [/\bfetch\s*\(/, 'fetch'], [/https?:\/\//, 'a URL'], [/shell:\s*true/, 'a shell'], [/\bexecSync\b|\bexecFile|child_process'\)\.exec\b/, 'exec'],
    [/parseEnv|readEnv\w*\(|envFile/, 'reading .env'], [/linger/i, 'linger'], [/process\.kill|\.kill\(/, 'killing a process'],
    [/XDG_(DATA|CONFIG|STATE)_HOME/, 'an XDG location variable'],
    [/exportBundle|importBundle|liftMovedOutLock|installService|upgrade_chain|upgrade_pending|expectLockId|rollbackLockLeft|dropOwnLock|superseded|adopt/, 'the hand-over between two directories'],
    [/daemon-reload|'enable'|'disable'/, 'rewriting or re-enabling the unit'],
  ]) {
    assert.ok(!re.test(src), `upgrade.mjs must not contain ${what}`);
  }
  // The only things it starts: bash with the hash-checked installer or a release's bin/clo, and systemctl --user.
  assert.deepEqual(src.match(/spawnSync\)?\('([a-z]+)'/g).map((s) => s.replace(/^.*\('/, '').replace("'", '')).sort(), ['bash', 'bash']);
  // The removed controls are not written by any console code either.
  const cliDir = new URL('../../src/cli/', import.meta.url);
  for (const f of readdirSync(cliDir).filter((n) => n.endsWith('.mjs') && n !== 'move.mjs')) {
    assert.ok(!/upgrade_chain|upgrade_pending|upgradePendingOf|upgradeChainOf|movedByUpgrade/.test(readFileSync(new URL(f, cliDir), 'utf8')), f);
  }
});

test('switchConfig: D3 follows the set; a legacy text is filed only with unchanged, settled recipients, a development version\'s is dropped; the new set\'s record applies (controls)', () => {
  const rec = (primary, host = 'openrouter.ai') => ({ v: RECIPIENTS_V, chat: { kind: 'openrouter', host, primary, decision: 'anthropic/claude-haiku-5.5' }, search: null });
  const from = rec('anthropic/claude-opus-5.5');
  const to = rec('anthropic/claude-opus-5.5', 'other.example');
  const AT = '2026-12-15T00:00:00.000Z';
  const named = { mode: 'dry-run', qq: { groups: {} }, acks: { q0Recorded: true, d3: 'typed for names', d3For: { names: { chat: 'openrouter', primary: 'opus-latest', decision: 'anthropic/claude-haiku-5.5', search: 'none' } } } };
  const report = {};
  const o1 = switchConfig(named, { recipientsChanged: true, from, to, at: AT, report });
  assert.deepEqual([o1.acks.d3, o1.acks.d3Records ?? [], o1.acks.d3For], ['', [], undefined]);
  assert.deepEqual([report.d3.strayDropped, report.d3.migrated, report.d3.kept, report.d3.empty], [true, false, false, true]);
  const legacy = { ...named, acks: { q0Recorded: true, d3: 'from before' } };
  const report2 = {};
  // With the recipients changed nothing says the old set was settled: a legacy text is dropped, said so.
  const o2 = recipientsConfig(legacy, { recipientsChanged: true, from, to, at: AT, report: report2 });
  assert.deepEqual([o2.acks.d3, o2.acks.d3Records ?? []], ['', []]);
  assert.deepEqual([report2.d3.migrated, report2.d3.legacyDropped, report2.d3.strayDropped, report2.d3.fromHasRecord], [false, true, false, false]);
  // Unchanged recipients but the models are not settled: dropped too.
  const report2b = {};
  const o2b = recipientsConfig(legacy, { recipientsChanged: false, from, to: from, toSettled: false, at: AT, report: report2b });
  assert.deepEqual([o2b.acks.d3Records ?? [], report2b.d3.migrated, report2b.d3.legacyDropped], [[], false, true]);
  // A stray text dropped while `from` has its own record: that record stays, and the note says so.
  const strayWithRec = { ...named, acks: { q0Recorded: true, d3: 'typed by hand', d3Records: [{ set: d3SetOf(from), text: 'for from', at: AT }] } };
  const report3 = {};
  const o3 = recipientsConfig(strayWithRec, { recipientsChanged: true, from, to, at: AT, report: report3 });
  assert.deepEqual([o3.acks.d3, report3.d3.strayDropped, report3.d3.kept, report3.d3.fromHasRecord], ['', true, true, true]);
  // The new set's own record applies (restored); back to `from`, its record applies again.
  const withTo = recipientsConfig({ ...legacy, acks: { q0Recorded: true, d3: 'from before', d3Records: [{ set: d3SetOf(from), text: 'from before', at: AT }, { set: d3SetOf(to), text: 'for to', at: AT }] } }, { recipientsChanged: true, from, to, at: AT });
  assert.equal(withTo.acks.d3, 'for to');
  const back = recipientsConfig(withTo, { recipientsChanged: true, from: to, to: from, at: AT });
  assert.equal(back.acks.d3, 'from before');
  // Unchanged recipients and settled models (control for the two drops above): filed under the same set, still in use.
  const report4 = {};
  const same = recipientsConfig(legacy, { recipientsChanged: false, from, to: from, at: AT, report: report4 });
  assert.deepEqual([same.acks.d3, same.acks.d3Records.length, report4.d3.migrated], ['from before', 1, true]);
});

test('the READY username of an identity ack: a string or absent, and it is withheld by a move and by a switch alike', () => {
  const cfg = { ...baseConfig(), mode: 'live' };
  assert.equal(cfg.acks.identityConfirmedUsername, USERNAME, 'positive control: the fixture carries one');
  for (const next of [importConfig(cfg), withheldConfig(cfg), switchConfig(cfg, { recipientsChanged: false }), switchConfig(cfg, { recipientsChanged: true })]) {
    assert.equal(next.acks.identityConfirmedAppId, '');
    assert.equal(Object.hasOwn(next.acks, 'identityConfirmedUsername'), false);
  }
  // A switch also writes the mode down (a move's bundle is dry-run before importConfig sees it).
  for (const next of [withheldConfig(cfg), switchConfig(cfg, { recipientsChanged: false })]) assert.equal(next.mode, 'dry-run');
  assert.equal(switchConfig(cfg, { recipientsChanged: false }).acks.d3, 'test-only decision');
  assert.equal(switchConfig(cfg, { recipientsChanged: true }).acks.d3, '');
  assert.deepEqual([cfg.acks.identityConfirmedUsername, cfg.mode], [USERNAME, 'live'], 'the input is not changed');
  const paths = (c) => validateBusinessConfig(c, { env: {} }).errors.map((e) => e.path);
  assert.ok(!paths(cfg).includes('acks.identityConfirmedUsername'), 'control: a string is valid');
  const numbered = structuredClone(cfg);
  numbered.acks.identityConfirmedUsername = 5;
  assert.ok(paths(numbered).includes('acks.identityConfirmedUsername'));
  delete numbered.acks.identityConfirmedUsername;
  assert.ok(!paths(numbered).includes('acks.identityConfirmedUsername'), 'absent is valid');
});

test('the READY username of an identity ack in config.json of an installed release: a number is refused by apply, absent is valid', { skip: LINUX_ONLY }, async () => {
  const m = await installed(machine('cfg'), { install: false });
  const bad = m.cfg();
  bad.acks.identityConfirmedUsername = 5;
  m.writeCfg(bad);
  const r = await m.cli(['apply']);
  assert.equal(r.code, 1);
  assert.match(r.err, /identityConfirmedUsername/);
  delete bad.acks.identityConfirmedUsername;
  m.writeCfg(bad);
  assert.equal((await m.cli(['apply'])).code, 0, 'control: without the field the config is valid');
});
