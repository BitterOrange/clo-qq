// clo upgrade through the console, in-process: an old release root with a ledger and an installed unit, a stub of the
// shipped installer that "unpacks" the next release beside it, stub systemctl and loginctl on PATH, and the other
// version's bin/clo run in-process through the test hook (runPeer). A fake bot marks READY when the wait sleeps.
// Nothing reaches a network or the real systemd, and no real .env is read. Linux only.
// Not covered here: a real download, a real systemd, a real bot. tests/unit/upgrade-release-e2e.test.mjs runs two built
// releases with their own bin/clo; neither has met a real server.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { after, test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { importConfig, TRANSIENT_CONTROL_KEYS } from '../../src/cli/move.mjs';
import { unitRootOf } from '../../src/cli/service.mjs';
import { adoptConfig, CHAIN_CONTROL, compareVersions, INSTALLER_REL, PENDING_CONTROL, UPGRADE_EXIT, UPGRADE_FLAGS, upgradeLockFile, workDirOf } from '../../src/cli/upgrade.mjs';
import { CONSUMER_LEASE_KEY } from '../../src/clo-plugin/lib/channels/qq/lease.js';
import { validateBusinessConfig } from '../../src/clo-plugin/lib/core/config.js';
import { MOVED_OUT_CONTROL, MOVED_OUT_FILE, movedOutAtRoot, movedOutText } from '../../src/clo-plugin/lib/core/moved.js';
import { ACTIVE_PROVIDER_CONTROL } from '../../src/clo-plugin/lib/core/providers/registry.js';
import { RECIPIENTS_V, recipientsOf, sameRecipients } from '../../src/clo-plugin/lib/core/recipients.js';
import { d3SetOf } from '../../src/clo-plugin/lib/core/d3Records.js';
import { openStore, SCHEMA_VERSION } from '../../src/clo-plugin/lib/core/store.js';
import { APP_ID, clo, enabledConfig, fakeProvider, fakeTerminal, FAKE_KEY, FAKE_SECRET, GROUP_ID, OWNER_ID, pristineVersionsLock, readJson } from './_cli-helper.mjs';

const LINUX_ONLY = process.platform === 'linux' ? false : 'Linux only: systemd user units and bash';
const BASH = ['/bin/bash', '/usr/bin/bash'].find((p) => existsSync(p));
const SLUG = 'example-owner/clo-qq';
const USERNAME = 'clo-test-bot';
const bases = [];
after(() => bases.forEach((b) => rmSync(b, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })));

const sha = (buf) => createHash('sha256').update(buf).digest('hex');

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
// The shipped installer's stand-in. It logs its arguments, answers --print-top with STUB_LATEST (or STUB_FILE_VERSION
// for --file), exits with STUB_INSTALL_EXIT when that is set (5 leaves the directory, as the real one does), and
// otherwise makes <dir>/clo-server-<version> with what a release root holds for these tests.
const INSTALLER = `#!${BASH}
printf '%s\\n' "$*" >> "$HOME/installer.log"
env >> "$HOME/installer-env.log"
version=''; dir='.'; file=''; verify=0; top=0; latest=0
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
[ -n "$file" ] && version="\${STUB_FILE_VERSION:-v1.1.0}"
[ "$latest" -eq 1 ] && version="\${STUB_LATEST:-v1.1.0}"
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
mkdir -p "$t/bin"
cp "$STUB_SEED/bin/clo" "$t/bin/clo"
cp "$STUB_SEED/versions.lock.json" "$t/versions.lock.json"
cp "$STUB_SEED/${INSTALLER_REL}" "$t/${INSTALLER_REL}"
cp "$STUB_SEED/MANIFEST.sha256" "$t/MANIFEST.sha256"
printf '{"layout":"server","version":"%s","repo":"${SLUG}","commit":"abcdef1234567"}\\n' "$version" > "$t/clo-server.json"
[ "\${STUB_INSTALL_EXIT:-0}" = 5 ] && exit 5
echo "installed $t"
exit 0
`;

function baseConfig({ live = false } = {}) {
  const cfg = enabledConfig();
  cfg.runtime = 'own';
  cfg.qq.groups[GROUP_ID].noticeGiven = true;
  cfg.acks = { q0Recorded: true, d3: 'test-only decision', identityConfirmedAppId: APP_ID, identityConfirmedUsername: USERNAME };
  if (live) cfg.mode = 'dry-run';
  return cfg;
}

// One machine: a HOME, a user manager socket, stub tools, and a parent folder that holds the release roots.
function machine(label) {
  const base = mkdtempSync(join(tmpdir(), `clo-upg-${label}-`));
  bases.push(base);
  const m = { base, home: join(base, 'home'), xdg: join(base, 'xdg'), stubs: join(base, 'stubs'), parent: join(base, 'srv'), seed: join(base, 'seed') };
  for (const d of [m.home, m.xdg, m.stubs, m.parent, join(m.seed, 'bin')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(m.xdg, 'bus'), '');
  for (const [name, text] of Object.entries({ systemctl: SYSTEMCTL, loginctl: LOGINCTL })) {
    writeFileSync(join(m.stubs, name), text);
    chmodSync(join(m.stubs, name), 0o755);
  }
  // What every release root of these tests holds beside its state.
  writeFileSync(join(m.seed, 'bin', 'clo'), '#!/bin/sh\n');
  writeFileSync(join(m.seed, 'versions.lock.json'), `${JSON.stringify(pristineVersionsLock(), null, 2)}\n`);
  writeFileSync(join(m.seed, INSTALLER_REL), INSTALLER);
  writeFileSync(join(m.seed, 'MANIFEST.sha256'), `${sha(Buffer.from(INSTALLER))}  ${INSTALLER_REL}\n`);
  m.env = { CLO_TEST_LAYOUT: 'server', CLO_TEST_UID: '1000', CLO_TEST_USER: 'clo-test', PATH: `${m.stubs}:/usr/bin:/bin`, HOME: m.home, XDG_RUNTIME_DIR: m.xdg, STUB_SEED: m.seed };
  m.bot = { ready: true, username: USERNAME };
  m.provider = fakeProvider();
  m.rootOf = (version) => join(m.parent, `clo-server-${version}`);
  m.unitFile = join(m.home, '.config', 'systemd', 'user', 'clo-qq.service');
  m.unitRoot = () => (existsSync(m.unitFile) ? unitRootOf(readFileSync(m.unitFile, 'utf8')) : null);
  m.unitState = (s) => (s === undefined ? (existsSync(join(m.home, 'unit-state.txt')) ? readFileSync(join(m.home, 'unit-state.txt'), 'utf8').trim() : 'inactive') : writeFileSync(join(m.home, 'unit-state.txt'), `${s}\n`));
  m.log = (name) => (existsSync(join(m.home, `${name}.log`)) ? readFileSync(join(m.home, `${name}.log`), 'utf8').trim().split('\n').filter(Boolean) : []);
  m.clearLogs = () => ['systemctl', 'installer', 'loginctl'].forEach((n) => rmSync(join(m.home, `${n}.log`), { force: true }));
  m.db = (root, fn) => {
    const store = openStore(join(root, '.runtime', 'clo', 'clo.db'));
    try {
      return fn(store);
    } finally {
      store.close();
    }
  };
  // The fake bot: whenever the wait sleeps, the directory the active unit names gets a READY.
  m.markReady = (root, at = Date.now()) => m.db(root, (store) => {
    store.setControl('connected', 'true', 'test');
    store.setControl('last_ready_at', at, 'test');
    store.setControl('heartbeat_at', at, 'test');
    store.setControl('ready_username', m.bot.username, 'test');
    store.setControl('gateway_key', store.key(FAKE_KEY), 'test');
  });
  m.peerLog = [];
  m.hooks = {
    isTTY: false,
    sleep: async () => {
      const root = m.unitRoot();
      if (m.bot.ready && root && m.unitState() === 'active' && existsSync(join(root, '.runtime', 'clo', 'clo.db'))) m.markReady(root);
      await new Promise((r) => { setImmediate(r); });
    },
    runPeer: async (peerRoot, argv) => {
      m.peerLog.push({ peerRoot, argv, systemctl: m.log('systemctl').length, oldLocked: null });
      return (m.peer ?? m.cli)(peerRoot, argv);
    },
  };
  m.cli = (root, argv, { env = {}, now, envProxy } = {}) => clo(root, argv, { env: { ...m.env, ...env }, fetch: m.provider.fetch, hooks: m.hooks, now, envProxy });
  m.regFile = (id) => join(m.home, '.local', 'state', 'clo-qq', 'moves', `${id}.json`);
  return m;
}

// A release root that has run: config, .env, clo.db with a ledger, dedupe, counters, an unsettled row, an uncertain
// send, a pause; an effective file; and the unit installed for it and active.
async function oldRoot(m, { version = 'v1.0.0', cfg = baseConfig(), live = false, install = true, active = true } = {}) {
  const root = m.rootOf(version);
  mkdirSync(join(root, 'bin'), { recursive: true });
  writeFileSync(join(root, 'bin', 'clo'), '#!/bin/sh\n');
  writeFileSync(join(root, 'versions.lock.json'), `${JSON.stringify(pristineVersionsLock(), null, 2)}\n`);
  writeFileSync(join(root, INSTALLER_REL), INSTALLER);
  writeFileSync(join(root, 'MANIFEST.sha256'), `${sha(Buffer.from(INSTALLER))}  ${INSTALLER_REL}\n`);
  writeFileSync(join(root, 'clo-server.json'), `${JSON.stringify({ layout: 'server', version, repo: SLUG, commit: '1234567abcdef' })}\n`);
  // A D3 is recorded only once the set is settled (d3Records.js): after the first lock, the way clo ack d3 files it.
  const d3 = cfg.acks?.d3;
  writeFileSync(join(root, 'config.json'), `${JSON.stringify(d3 ? { ...cfg, acks: { ...cfg.acks, d3: '' } } : cfg, null, 2)}\n`, { mode: 0o600 });
  writeFileSync(join(root, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nCLO_CHAT_API_KEY=${FAKE_KEY}\n`, { mode: 0o600 });
  const refresh = await m.cli(root, ['model', 'refresh']);
  assert.equal(refresh.code, 0, refresh.err);
  if (d3) assert.equal((await m.cli(root, ['ack', 'd3', d3])).code, 0);
  m.db(root, (store) => {
    store.q("INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, source, event_key, model, run_gen, created_at, settled_at, provider) VALUES ('r-settled', '2026-12-01', '2026-12-01', 'addressed', 'reply', 1000, 900, 'settled', NULL, 'e1', 'm', 'g', 1, 2, NULL)").run();
    store.setControl('interject_paused', 'console', 'test');
    store.setControl('ready_username', USERNAME, 'test');
    store.setControl('heartbeat_at', Date.now() - 10 * 60000, 'test');
  });
  if (install) {
    const inst = await m.cli(root, ['install']);
    assert.equal(inst.code, 0, inst.err);
    if (active) m.unitState('active');
  }
  if (live) {
    m.markReady(root);
    const r = await m.cli(root, ['mode', 'live']);
    assert.equal(r.code, 0, `${r.out}${r.err}`);
    // The bot's last heartbeat is old by the time the service has been stopped.
    m.db(root, (store) => store.setControl('heartbeat_at', Date.now() - 10 * 60000, 'test'));
  }
  m.clearLogs();
  return root;
}

const cfgOf = (root) => readJson(join(root, 'config.json'));
const effOf = (root) => readJson(join(root, '.runtime', 'clo', 'effective.json'));
// config.json as a version from before D3 was kept per recipient set wrote it: acks.d3 alone.
const dropD3Records = (root) => {
  const c = cfgOf(root);
  delete c.acks.d3Records;
  delete c.acks.d3For;
  writeFileSync(join(root, 'config.json'), `${JSON.stringify(c, null, 2)}\n`);
};
const journalOf = (root) => readJson(join(root, '.runtime', 'clo', 'upgrade.json'));
const walk = (dir, at = dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name), at) : [relative(at, join(dir, e.name))])).sort() : []);
// A directory's content, without the event log and the empty journal files that opening the database leaves.
const treeHash = (dir) => sha(Buffer.from(walk(dir).filter((f) => !/events\.jsonl$|-wal$|-shm$/.test(f)).map((f) => `${f}:${sha(readFileSync(join(dir, f)))}`).join('\n')));

test('versions compare as releases: a final release is newer than its release candidates', () => {
  assert.ok(compareVersions('v1.1.0', 'v1.0.9') > 0);
  assert.ok(compareVersions('v1.0.0', 'v1.0.0-rc2') > 0);
  assert.ok(compareVersions('v1.0.0-rc2', 'v1.0.0-rc10') < 0);
  assert.equal(compareVersions('v1.0.0', 'v1.0.0'), 0);
  assert.equal(compareVersions('v1.0', 'v1.0.0'), null);
});

test('upgrade, dry-run stays dry-run: order of the steps, state carried, the old directory locked, the unit re-pointed, acks kept', { skip: LINUX_ONLY }, async () => {
  const m = machine('happy');
  const old = await oldRoot(m);
  m.db(old, (store) => {
    // Rows of one process, which must not travel (controls for the rows that do).
    store.setControl(CONSUMER_LEASE_KEY, '999999:x:1', 'test');
    store.setControl('gateway_key', 'PLANTED', 'test');
    // Money and state that must: a reservation still held, a dedupe row, a send in flight, a counter, the latch-free
    // pause from the fixture.
    store.q("INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, source, event_key, model, run_gen, created_at, settled_at, provider) VALUES ('r-held', '2026-12-01', '2026-12-01', 'addressed', 'reply', 4000, NULL, 'held', NULL, 'e2', 'm', 'g', 5, NULL, NULL)").run();
    store.q("INSERT INTO events(event_key, group_key, cls, state, reason, merged_into, run_gen, msg_ts, received_at, updated_at) VALUES ('e2', 'gk', 'at', 'dispatched', NULL, NULL, 'g', 5, 5, 5)").run();
    store.q("INSERT INTO sends(send_id, event_key, group_key, kind, msg_seq, part, text_sha, state, qq_code, http_status, ref_key, run_gen, created_at, updated_at) VALUES ('s1', 'e2', 'gk', 'reply', 1, 0, 'abc', 'sending', NULL, NULL, NULL, 'g', 5, 5)").run();
    store.q("INSERT INTO counters(key, value, expires_at) VALUES ('c-test', 7, 99999999999999)").run();
  });
  // What an earlier run that was killed may have left: a packet folder nothing names any more.
  const stale = join(workDirOf(m.env, 'de'.repeat(8)), 'packet');
  mkdirSync(stale, { recursive: true });
  writeFileSync(join(stale, 'config.json'), '{}');
  // The console's own environment holds things the installer must not get.
  const CANARY = 'CANARY-not-a-key-7f3a';
  const r = await m.cli(old, ['upgrade'], { env: { CLO_CHAT_API_KEY: CANARY, CLO_QQ_APP_SECRET: CANARY, HTTPS_PROXY: `http://${CANARY}.invalid:1`, https_proxy: `http://${CANARY}.invalid:1`, ALL_PROXY: `http://${CANARY}.invalid:1` } });
  assert.equal(r.code, UPGRADE_EXIT.ok, `${r.out}\n${r.err}`);
  const next = m.rootOf('v1.1.0');
  assert.equal(existsSync(workDirOf(m.env, 'de'.repeat(8))), false, 'the stale work folder was swept');
  assert.match(r.out, /清掉了以前中断的升级/);
  const instEnv = readFileSync(join(m.home, 'installer-env.log'), 'utf8');
  assert.match(instEnv, /^HOME=/m, 'positive control: the installer saw an environment');
  assert.match(instEnv, /^CLO_NODE=/m);
  assert.ok(!instEnv.includes(CANARY) && !/^(CLO_CHAT_API_KEY|CLO_QQ_APP_SECRET|HTTPS_PROXY|https_proxy|ALL_PROXY)=/m.test(instEnv), 'no key and no proxy variable reached the installer');

  // Order: the installer (latest, then the install) and the preflight come before the first stop.
  assert.deepEqual(m.log('installer').map((l) => l.split(' ')[0]), ['--latest', '--version']);
  assert.match(m.log('installer')[1], new RegExp(`--version v1\\.1\\.0 --repo ${SLUG} --unpack-only --dir ${m.parent} --no-next-steps`));
  const pre = m.peerLog.find((p) => p.argv[1] === 'preflight');
  const adopt = m.peerLog.find((p) => p.argv[1] === 'adopt');
  assert.ok(pre && adopt, 'both peer commands ran in the new directory');
  assert.equal(pre.peerRoot, next);
  const sys = m.log('systemctl');
  const stopAt = sys.findIndex((l) => l === '--user stop clo-qq.service');
  assert.ok(stopAt >= 0, 'positive control: the service was stopped');
  assert.ok(sys.slice(0, pre.systemctl).every((l) => !/ (stop|start) /.test(l)), 'nothing was stopped before the preflight');
  assert.ok(adopt.systemctl > stopAt, 'adopt ran after the stop');
  assert.ok(sys.indexOf('--user start clo-qq.service') > stopAt, 'and the start after the stop');
  assert.ok(sys.includes('--user enable clo-qq.service'));

  // The old directory: locked with all three copies, config and database otherwise as they were.
  const lock = movedOutAtRoot(old);
  assert.deepEqual(lock.sources.sort(), ['config', 'db', 'file']);
  assert.equal(journalOf(old).phase, 'done');
  assert.equal(journalOf(old).id, lock.bundleId);
  const start = await m.cli(old, ['start']);
  assert.equal(start.code, 1, 'the old directory does not start');
  const goLive = await m.cli(old, ['mode', 'live']);
  assert.equal(goLive.code, 1);
  assert.match(goLive.err, /已经迁出/);
  const cancel = await m.cli(old, ['move', 'cancel', lock.bundleId, '--confirm', '--bundle-gone']);
  assert.equal(cancel.code, 1);
  assert.match(cancel.err, /clo upgrade 加的/);

  // The new directory: the unit, the mode, the acks, the state.
  assert.equal(m.unitRoot(), next);
  assert.equal(m.unitState(), 'active');
  const cfg = cfgOf(next);
  assert.equal(cfg.mode, 'dry-run');
  assert.equal(effOf(next).mode, 'dry-run');
  assert.equal(cfg.acks.identityConfirmedAppId, APP_ID, 'the identity ack came back after READY showed the same pair');
  assert.equal(cfg.acks.identityConfirmedUsername, USERNAME);
  assert.equal(cfg.acks.d3, 'test-only decision');
  assert.equal(cfg.qq.groups[GROUP_ID].noticeGiven, true);
  assert.equal(cfg.movedOut, undefined);
  assert.ok(sameRecipients(recipientsOf(effOf(old)), recipientsOf(effOf(next))), 'the same recipients on both sides');
  m.db(next, (store) => {
    assert.equal(store.q("SELECT status FROM reservations WHERE id='r-settled'").get().status, 'settled');
    assert.equal(store.getControl('interject_paused'), 'console');
    // The CLI recovers nothing: the rows are as they were, for the bot's own start to file (uncertain, unsettled).
    assert.deepEqual({ ...store.q("SELECT status, held_micros FROM reservations WHERE id='r-held'").get() }, { status: 'held', held_micros: 4000 });
    assert.equal(store.q("SELECT state FROM events WHERE event_key='e2'").get().state, 'dispatched', 'the dedupe row');
    assert.equal(store.q("SELECT state FROM sends WHERE send_id='s1'").get().state, 'sending', 'never resent, never dropped');
    assert.equal(store.q("SELECT value FROM counters WHERE key='c-test'").get().value, 7);
    assert.equal(store.getControl(PENDING_CONTROL), null, 'nothing left to finish');
    const chain = JSON.parse(store.getControl(CHAIN_CONTROL));
    assert.deepEqual(chain.map((e) => [e.root, e.version, e.id]), [[old, 'v1.0.0', lock.bundleId]]);
    assert.equal(store.getControl(CONSUMER_LEASE_KEY), null, 'the lease did not travel');
    assert.notEqual(store.getControl('gateway_key'), 'PLANTED', 'nor the old process\'s Key record');
    assert.equal(store.getControl(MOVED_OUT_CONTROL), null);
  });
  // .env: byte-equal, 0600.
  assert.ok(readFileSync(join(next, '.env')).equals(readFileSync(join(old, '.env'))));
  assert.equal(statSync(join(next, '.env')).mode & 0o777, 0o600);
  // The work folder and the lock are gone; the registry says the adopt finished.
  assert.equal(existsSync(workDirOf(m.env, lock.bundleId)), false);
  assert.equal(existsSync(upgradeLockFile(m.env)), false);
  assert.equal(readJson(join(m.home, '.local', 'state', 'clo-qq', 'moves', `${lock.bundleId}.json`)).done, true);
  // What it says, and what it never prints.
  assert.match(r.out, /只说明下载完整，不说明是谁构建的/);
  assert.match(r.out, /模式：dry-run（和之前一样）/);
  assert.match(r.out, /bin\/clo upgrade --rollback/);
  assert.match(r.out, /在真实服务器上只跑过很少几次/);
  for (const bad of [FAKE_KEY, FAKE_SECRET, APP_ID, GROUP_ID, OWNER_ID]) assert.ok(!`${r.out}${r.err}`.includes(bad), bad);
  assert.ok(TRANSIENT_CONTROL_KEYS.includes(PENDING_CONTROL) && TRANSIENT_CONTROL_KEYS.includes(CHAIN_CONTROL));
  // status in both directories names the upgrade.
  const stOld = await m.cli(old, ['status']);
  assert.match(stOld.out, /由 clo upgrade 交出状态/);
  assert.doesNotMatch(stOld.out, /clo move cancel [0-9a-f]{16}/);
  // The directory upgraded from names --rollback in the new one (the wording differs after a rollback, tested there).
  const stOldUp = await m.cli(old, ['upgrade', '--status']);
  assert.match(stOldUp.out, /要回到这里，到 .*clo-server-v1\.1\.0 运行 bin\/clo upgrade --rollback/);
  const stNew = await m.cli(next, ['upgrade', '--status']);
  assert.match(stNew.out, /bin\/clo upgrade --rollback/);
  assert.ok(new DatabaseSync(join(next, '.runtime', 'clo', 'clo.db'), { readOnly: true }).prepare('PRAGMA user_version').get().user_version === SCHEMA_VERSION);
});

const stops = (m) => m.log('systemctl').filter((l) => / (stop|start|enable|disable|daemon-reload)( |$)/.test(l));

test('--check only reports: it asks the installer for the latest final release and changes nothing', { skip: LINUX_ONLY }, async () => {
  const m = machine('check');
  const old = await oldRoot(m);
  const before = treeHash(old);
  const r = await m.cli(old, ['upgrade', '--check']);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /这里的版本：v1\.0\.0/);
  assert.match(r.out, /最新的正式发布：v1\.1\.0/);
  assert.match(r.out, /只是查看，什么都没有改/);
  assert.deepEqual(m.log('installer'), [`--latest --verify-only --print-top --repo ${SLUG}`]);
  assert.deepEqual(stops(m), [], 'the service was not touched');
  assert.equal(treeHash(old), before);
  assert.equal(existsSync(m.rootOf('v1.1.0')), false);
  assert.equal(existsSync(upgradeLockFile(m.env)), false);
  // Already the latest: said so, and a plain upgrade then does nothing either.
  const same = await m.cli(old, ['upgrade', '--check'], { env: { STUB_LATEST: 'v1.0.0' } });
  assert.match(same.out, /已经是最新的正式发布/);
  const noop = await m.cli(old, ['upgrade'], { env: { STUB_LATEST: 'v1.0.0' } });
  assert.equal(noop.code, 0);
  assert.match(noop.out, /什么都没有改/);
  assert.deepEqual(stops(m), []);
  assert.equal(treeHash(old), before);
});

test('live stays live when every clo mode live check passes in the new directory', { skip: LINUX_ONLY }, async () => {
  const m = machine('live');
  const old = await oldRoot(m, { live: true });
  assert.equal(effOf(old).mode, 'live', 'positive control: live before');
  const r = await m.cli(old, ['upgrade', '--version', 'v1.1.0']);
  assert.equal(r.code, UPGRADE_EXIT.ok, `${r.out}\n${r.err}`);
  const next = m.rootOf('v1.1.0');
  assert.equal(cfgOf(next).mode, 'live');
  assert.equal(effOf(next).mode, 'live');
  assert.match(r.out, /模式：live（和之前一样/);
  assert.deepEqual(m.log('installer').map((l) => l.split(' ')[0]), ['--version'], '--version does not ask for the latest');
  // The old directory can never be live again by itself.
  assert.equal(movedOutAtRoot(old).latched, true);
});

test('live is not kept when a live check fails in the new directory: dry-run, the failing item named, exit 27', { skip: LINUX_ONLY }, async () => {
  const m = machine('livefail');
  const old = await oldRoot(m, { live: true });
  // Hand edit after going live: the Q0 record is gone, so clo mode live would refuse today.
  const cfg = cfgOf(old);
  cfg.acks.q0Recorded = false;
  writeFileSync(join(old, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
  const r = await m.cli(old, ['upgrade']);
  assert.equal(r.code, UPGRADE_EXIT.dryRun, `${r.out}\n${r.err}`);
  const next = m.rootOf('v1.1.0');
  assert.equal(cfgOf(next).mode, 'dry-run');
  assert.equal(effOf(next).mode, 'dry-run');
  assert.match(r.out, /升级前是 live，但现在 live 的前置条件有没满足的/);
  assert.match(r.out, /q0|Q0/);
  assert.equal(m.unitRoot(), next, 'the upgrade itself went through');
  assert.equal(m.db(next, (s) => s.getControl(PENDING_CONTROL)), null);
});

test('identity: a different READY username, or an ack made without a username, is not kept and live is not restored', { skip: LINUX_ONLY }, async () => {
  {
    const m = machine('idname');
    const old = await oldRoot(m, { live: true });
    m.db(old, (s) => s.markNotice(s.key(GROUP_ID), { chat: 'openrouter', search: 'none' }));
    m.bot.username = 'someone-else';
    const r = await m.cli(old, ['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.dryRun, `${r.out}\n${r.err}`);
    const next = m.rootOf('v1.1.0');
    assert.equal(cfgOf(next).acks.identityConfirmedAppId, '');
    assert.equal(cfgOf(next).mode, 'dry-run');
    assert.match(r.out, /机器人身份确认没有保留：平台这次返回的 READY 用户名是 someone-else/);
    assert.equal(cfgOf(next).qq.groups[GROUP_ID].noticeGiven, true, 'the notices are a separate matter and stay');
    assert.notEqual(m.db(next, (s) => s.noticeOf(s.key(GROUP_ID))), null, 'and so does the /clo notice record');
    // The owner looks, acknowledges, and goes live by hand.
    const ack = await m.cli(next, ['ack', 'identity']);
    assert.equal(ack.code, 0, ack.err);
    assert.equal(cfgOf(next).acks.identityConfirmedUsername, 'someone-else');
    const live = await m.cli(next, ['mode', 'live']);
    assert.equal(live.code, 0, `${live.out}${live.err}`);
  }
  {
    const m = machine('idold');
    const cfg = baseConfig();
    delete cfg.acks.identityConfirmedUsername;
    const old = await oldRoot(m, { cfg });
    const r = await m.cli(old, ['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.dryRun, `${r.out}\n${r.err}`);
    assert.equal(cfgOf(m.rootOf('v1.1.0')).acks.identityConfirmedAppId, '');
    assert.match(r.out, /之前那次确认没有记下 READY 用户名/);
  }
});

test('a changed recipient is a model change: refused without the flags, and with them notices are cleared, the new set has no D3 and the mode is dry-run', { skip: LINUX_ONLY }, async () => {
  const m = machine('recip');
  const old = await oldRoot(m, { live: true });
  m.db(old, (s) => s.markNotice(s.key(GROUP_ID), { chat: 'openrouter', search: 'none' }));
  // The version that ran rendered another primary model than the new one renders from the same config and locks.
  const eff = effOf(old);
  eff.models.primary.id = 'anthropic/claude-something-older';
  writeFileSync(join(old, '.runtime', 'clo', 'effective.json'), `${JSON.stringify(eff, null, 2)}\n`);
  // As a version from before D3 was kept per recipient set left it: one D3, no records.
  dropD3Records(old);
  const refused = await m.cli(old, ['upgrade']);
  assert.equal(refused.code, UPGRADE_EXIT.refused, refused.out);
  assert.match(refused.err, /这算一次模型变更/);
  assert.match(refused.err, /--confirm-model-change --qq-platform-notified/);
  assert.deepEqual(stops(m), [], 'refused before anything was stopped');
  assert.equal(existsSync(m.rootOf('v1.1.0')), false, 'and the unpacked directory was removed');
  assert.equal(movedOutAtRoot(old).latched, false);
  const half = await m.cli(old, ['upgrade', '--confirm-model-change']);
  assert.equal(half.code, UPGRADE_EXIT.refused);
  assert.match(half.err, /--qq-platform-notified/);

  const r = await m.cli(old, ['upgrade', '--confirm-model-change', '--qq-platform-notified']);
  assert.equal(r.code, UPGRADE_EXIT.dryRun, `${r.out}\n${r.err}`);
  const next = m.rootOf('v1.1.0');
  const cfg = cfgOf(next);
  assert.equal(cfg.mode, 'dry-run');
  assert.equal(cfg.qq.groups[GROUP_ID].noticeGiven, false);
  assert.equal(m.db(next, (s) => s.noticeOf(s.key(GROUP_ID))), null, 'the /clo notice record goes with the notices');
  assert.equal(cfg.acks.d3, '');
  // A D3 from before the records, with the recipients changed: the handoff cannot say the old set was settled, so it is
  // dropped and said so (control: with unchanged recipients it is filed and stays in use, the adoptConfig test below).
  assert.deepEqual(cfg.acks.d3Records ?? [], []);
  assert.equal(cfg.acks.identityConfirmedAppId, APP_ID, 'identity is its own question and was kept');
  assert.match(r.out, /以前的版本记的那条 D3（只有 acks\.d3）定不下是给哪个接收方组合记的（接收方变了，或升级后的模型还没锁定），没有保留，已清除/);
  assert.doesNotMatch(r.out, /已记到升级前在用的那个接收方组合下/);
  assert.match(r.out, /已按模型变更清除每个群的“已告知”；新的接收方组合没有 D3 记录（原来那个组合也没有）/);
  assert.doesNotMatch(r.out, /不算数，已清除/, 'control for the next test: a text kept for a set is not called dropped');
  const changes = readJson(join(next, 'versions.lock.json')).models.changes;
  assert.equal(changes.at(-1).kind, 'upgrade');
  assert.equal(changes.at(-1).qqPlatformNotified, true);
});

test('a failed download, verification or npm ci leaves the old version running and no new directory', { skip: LINUX_ONLY }, async () => {
  const m = machine('inst');
  const old = await oldRoot(m);
  const before = treeHash(old);
  for (const [exit, code] of [['3', UPGRADE_EXIT.download], ['4', UPGRADE_EXIT.verify], ['5', UPGRADE_EXIT.npm]]) {
    const r = await m.cli(old, ['upgrade', '--version', 'v1.1.0'], { env: { STUB_INSTALL_EXIT: exit } });
    assert.equal(r.code, code, `${exit}: ${r.err}`);
    assert.match(r.err, /旧版本照常运行，服务没有停/);
    assert.equal(existsSync(m.rootOf('v1.1.0')), false, `${exit}: nothing is left beside the old directory`);
  }
  assert.ok(m.log('installer').length >= 3, 'positive control: the installer ran each time');
  assert.deepEqual(stops(m), []);
  assert.equal(m.unitState(), 'active');
  assert.equal(treeHash(old), before);
  assert.equal(existsSync(upgradeLockFile(m.env)), false);
  // No final release yet: the latest lookup fails, and says a pre-release needs --version.
  const none = await m.cli(old, ['upgrade'], { env: { STUB_VERIFY_EXIT: '3' } });
  assert.equal(none.code, UPGRADE_EXIT.download);
  assert.match(none.err, /预发布要用 --version/);
  // --check goes the same way: 20 when the latest cannot be fetched, 21 when it does not verify, and a refusal by the
  // installer is not called "no final release yet".
  const check3 = await m.cli(old, ['upgrade', '--check'], { env: { STUB_VERIFY_EXIT: '3' } });
  assert.equal(check3.code, UPGRADE_EXIT.download);
  assert.match(check3.err, /还没有正式发布时就是这样/);
  const check4 = await m.cli(old, ['upgrade', '--check'], { env: { STUB_VERIFY_EXIT: '4' } });
  assert.equal(check4.code, UPGRADE_EXIT.verify);
  // A name printed by an installer that then failed is not believed.
  const late = await m.cli(old, ['upgrade', '--check'], { env: { STUB_VERIFY_LATE_EXIT: '4' } });
  assert.equal(late.code, UPGRADE_EXIT.verify, late.out);
  assert.doesNotMatch(late.out, /最新的正式发布：/);
  const check1 = await m.cli(old, ['upgrade', '--check'], { env: { STUB_VERIFY_EXIT: '1' } });
  assert.equal(check1.code, UPGRADE_EXIT.refused);
  assert.match(check1.err, /安装脚本拒绝了/);
  assert.doesNotMatch(check1.err, /还没有正式发布时就是这样/);
  // --file: a tarball that does not verify is not unpacked anywhere.
  writeFileSync(join(m.base, 'bad.tar.gz'), 'stub');
  const badFile = await m.cli(old, ['upgrade', '--file', join(m.base, 'bad.tar.gz')], { env: { STUB_VERIFY_EXIT: '4' } });
  assert.equal(badFile.code, UPGRADE_EXIT.verify, badFile.err);
  assert.match(badFile.err, /压缩包没有通过核对/);
  assert.equal(readdirSync(m.parent).length, 1, 'only the old directory is there');
  assert.deepEqual(stops(m), []);
  assert.equal(treeHash(old), before, 'and no journal is left in it');
});

test('preflight in the new version fails: nothing is stopped, the new directory is removed, exit 23', { skip: LINUX_ONLY }, async () => {
  const m = machine('pre');
  const old = await oldRoot(m);
  // The install's record of its search provider and config.json disagree: a hand edit must not ride an upgrade.
  m.db(old, (store) => store.setControl('search_enabled', 'openrouter-sonar', 'test'));
  // What exists while the new version is being asked: a run killed here must be visible to --status and --abort, so
  // the journal is already written, and it names the directory that by now holds a copy of .env.
  let during = null;
  m.peer = (root, argv) => {
    during = { phase: journalOf(old).phase, createdPeer: journalOf(old).createdPeer, peerRoot: journalOf(old).peerRoot, envMode: statSync(join(root, '.env')).mode & 0o777, packet: existsSync(join(argv[3], 'config.json')) };
    return m.cli(root, argv);
  };
  const r = await m.cli(old, ['upgrade']);
  assert.deepEqual(during, { phase: 'staged', createdPeer: true, peerRoot: m.rootOf('v1.1.0'), envMode: 0o600, packet: true });
  assert.equal(existsSync(join(old, '.runtime', 'clo', 'upgrade.json')), false, 'a run that fails by itself leaves no journal');
  assert.equal(existsSync(join(m.home, '.local', 'state', 'clo-qq', 'upgrade')) && readdirSync(join(m.home, '.local', 'state', 'clo-qq', 'upgrade')).length > 0, false, 'nor a packet');
  assert.equal(r.code, UPGRADE_EXIT.preflight, `${r.out}\n${r.err}`);
  assert.match(r.err, /预检没有通过，什么都没有改，服务没有停/);
  assert.match(r.err, /搜索接口和这套安装记录的不一样/);
  assert.ok(m.peerLog.some((p) => p.argv[1] === 'preflight'), 'positive control: the new version was asked');
  assert.ok(!m.peerLog.some((p) => p.argv[1] === 'adopt'));
  assert.deepEqual(stops(m), []);
  assert.equal(existsSync(m.rootOf('v1.1.0')), false);
  assert.equal(movedOutAtRoot(old).latched, false);
  assert.equal(m.unitRoot(), old);
  assert.equal(readdirSync(join(m.home, '.local', 'state', 'clo-qq')).includes('upgrade.lock'), false);
});

test('the service does not stop, or the new version takes nothing: undone, the old directory unlocked and running again, exit 24', { skip: LINUX_ONLY }, async () => {
  const m = machine('undo');
  const old = await oldRoot(m);
  writeFileSync(join(m.home, 'stop-fails'), '');
  const a = await m.cli(old, ['upgrade']);
  assert.equal(a.code, UPGRADE_EXIT.undone, `${a.out}\n${a.err}`);
  assert.match(a.err, /服务没有停下来/);
  assert.equal(movedOutAtRoot(old).latched, false);
  assert.equal(journalOf(old).phase, 'aborted');
  assert.equal(existsSync(m.rootOf('v1.1.0')), false);
  rmSync(join(m.home, 'stop-fails'));

  // The new version's adopt exits without landing anything.
  m.clearLogs();
  m.peer = (root, argv) => (argv[1] === 'adopt' ? { code: 31, out: '', err: 'no\n' } : m.cli(root, argv));
  const b = await m.cli(old, ['upgrade']);
  assert.equal(b.code, UPGRADE_EXIT.undone, `${b.out}\n${b.err}`);
  assert.match(b.err, /已经撤回/);
  assert.match(b.err, /已重新启动 clo-qq/);
  const sys = m.log('systemctl');
  assert.ok(sys.indexOf('--user stop clo-qq.service') >= 0 && sys.lastIndexOf('--user start clo-qq.service') > sys.indexOf('--user stop clo-qq.service'), 'stopped, then started again');
  assert.equal(m.unitState(), 'active');
  assert.equal(m.unitRoot(), old);
  assert.deepEqual(movedOutAtRoot(old).sources, [], 'all three copies of the lock are gone');
  assert.equal(existsSync(m.rootOf('v1.1.0')), false);
  assert.equal(existsSync(join(m.home, '.local', 'state', 'clo-qq', 'upgrade')) && readdirSync(join(m.home, '.local', 'state', 'clo-qq', 'upgrade')).length > 0, false, 'no bundle is left');
  m.db(old, (store) => assert.equal(store.q("SELECT status FROM reservations WHERE id='r-settled'").get().status, 'settled'));
  // And it can be tried again, successfully.
  m.peer = null;
  const c = await m.cli(old, ['upgrade']);
  assert.equal(c.code, 0, `${c.out}\n${c.err}`);
});

test('the new version fails halfway through taking the state: exit 25, neither directory runs, --abort restores the old one', { skip: LINUX_ONLY }, async () => {
  const m = machine('half');
  const old = await oldRoot(m);
  const next = m.rootOf('v1.1.0');
  m.hooks.apply = (ctx) => {
    if (ctx.paths.root === next) throw Object.assign(new Error('disk'), { code: 'EIO' });
    throw new Error('apply was not expected in the old directory');
  };
  const r = await m.cli(old, ['upgrade']);
  delete m.hooks.apply;
  assert.equal(r.code, UPGRADE_EXIT.halfway, `${r.out}\n${r.err}`);
  assert.match(r.err, /停在半路/);
  assert.equal(movedOutAtRoot(old).latched, true, 'the old directory stays locked');
  assert.equal(m.unitState(), 'inactive');
  assert.equal(m.unitRoot(), old, 'the unit was not re-pointed');
  const id = journalOf(old).id;
  assert.equal(journalOf(old).phase, 'handed');
  const st = await m.cli(old, ['upgrade', '--status']);
  assert.match(st.out, /停在半路/);
  // --rollback here does not say the state is in the new directory (it is not: the adopt did not finish); it sends
  // the owner to --status, which names --abort.
  const rbHalf = await m.cli(old, ['upgrade', '--rollback']);
  assert.equal(rbHalf.code, 1);
  assert.doesNotMatch(rbHalf.err, /交给了/);
  assert.match(rbHalf.err, /没有可以回滚到的目录。这个目录有升级或迁出的记录：先看 bin\/clo upgrade --status/);
  assert.equal(journalOf(old).phase, 'handed', 'nothing changed');
  // Neither starts: the old one is locked, and a second upgrade is refused until this one is settled.
  const again = await m.cli(old, ['upgrade']);
  assert.equal(again.code, 1);
  // The bundle of an upgrade is not something clo move import takes.
  const bundle = join(workDirOf(m.env, id), 'bundle');
  assert.ok(existsSync(join(bundle, 'move.json')), 'positive control: the bundle is still there');
  const fresh = m.rootOf('v9.9.9');
  mkdirSync(fresh, { recursive: true });
  writeFileSync(join(fresh, 'clo-server.json'), '{"layout":"server","version":"v9.9.9"}\n');
  writeFileSync(join(fresh, 'versions.lock.json'), `${JSON.stringify(pristineVersionsLock())}\n`);
  writeFileSync(join(fresh, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\nCLO_CHAT_API_KEY=${FAKE_KEY}\n`, { mode: 0o600 });
  const imp = await m.cli(fresh, ['move', 'import', bundle]);
  assert.equal(imp.code, 1);
  assert.match(imp.err, /clo upgrade/);
  assert.equal(existsSync(join(fresh, 'config.json')), false);

  // One command for this state, from both directories. Even when the half-adopted directory has everything it needs
  // to run (here: the render the failed step did not write), it does not finish by itself and is no rollback source:
  // its --continue followed by this directory's --abort would delete the version that runs.
  const applied = await m.cli(next, ['apply']);
  assert.equal(applied.code, 0, applied.err);
  assert.ok(existsSync(join(next, '.runtime', 'clo', 'effective.json')), 'positive control: the new directory could start now');
  const stNext = await m.cli(next, ['upgrade', '--status']);
  assert.match(stNext.out, /接手 .*clo-server-v1\.0\.0 的状态没有做完/);
  assert.match(stNext.out, /到 .*clo-server-v1\.0\.0 运行 bin\/clo upgrade --abort/);
  assert.doesNotMatch(stNext.out, /接着做：bin\/clo upgrade --continue/);
  for (const flag of ['--continue', '--rollback']) {
    const r2 = await m.cli(next, ['upgrade', flag]);
    assert.equal(r2.code, 1, flag);
    assert.match(r2.err, /运行 bin\/clo upgrade --abort/, flag);
  }
  assert.equal(m.db(next, (s2) => JSON.parse(s2.getControl(PENDING_CONTROL)).step), 'adopted', 'the refused --continue changed nothing');
  // Not while the unit is active: the lock is written, so something may be running from one of the two.
  m.unitState('active');
  const busyAbort = await m.cli(old, ['upgrade', '--abort']);
  assert.equal(busyAbort.code, 1);
  assert.match(busyAbort.err, /服务现在是 active，不撤销/);
  assert.equal(movedOutAtRoot(old).latched, true);
  assert.equal(existsSync(join(next, '.runtime', 'clo', 'clo.db')), true);
  m.unitState('inactive');

  m.clearLogs();
  const ab = await m.cli(old, ['upgrade', '--abort']);
  assert.equal(ab.code, 0, `${ab.out}\n${ab.err}`);
  assert.equal(existsSync(next), false, 'the half-adopted directory is removed');
  assert.equal(movedOutAtRoot(old).latched, false);
  assert.equal(m.unitState(), 'active');
  assert.ok(m.log('systemctl').includes('--user start clo-qq.service'));
  assert.equal(journalOf(old).phase, 'aborted');
  assert.equal(existsSync(workDirOf(m.env, id)), false);
  const nothing = await m.cli(old, ['upgrade', '--abort']);
  assert.equal(nothing.code, 1);
  assert.match(nothing.err, /没有停在半路/);
  // A run that died before the stop (journal "staged", the service still running here, a directory it had unpacked):
  // --abort cleans up without touching the service.
  const jf = join(old, '.runtime', 'clo', 'upgrade.json');
  const deadId = 'ab'.repeat(8);
  mkdirSync(next);
  writeFileSync(join(next, 'clo-server.json'), '{"layout":"server","version":"v1.1.0"}\n');
  writeFileSync(join(next, '.env'), readFileSync(join(old, '.env')), { mode: 0o600 });
  mkdirSync(join(workDirOf(m.env, deadId), 'packet'), { recursive: true });
  writeFileSync(join(workDirOf(m.env, deadId), 'packet', 'config.json'), readFileSync(join(old, 'config.json')));
  writeFileSync(jf, `${JSON.stringify({ format: 1, id: deadId, direction: 'upgrade', peerRoot: next, peerVersion: 'v1.1.0', fromVersion: 'v1.0.0', wasActive: true, priorMode: 'dry-run', createdPeer: true, peerLock: null, phase: 'staged', at: new Date().toISOString() })}\n`);
  m.clearLogs();
  const blocked = await m.cli(old, ['upgrade']);
  assert.equal(blocked.code, 1);
  assert.match(blocked.err, /--status/);
  const st2 = await m.cli(old, ['upgrade', '--status']);
  assert.match(st2.out, /在停服务之前就中断了/);
  assert.match(st2.out, /可能有一份 \.env 的副本/);
  const early = await m.cli(old, ['upgrade', '--abort']);
  assert.equal(early.code, 0, `${early.out}\n${early.err}`);
  assert.match(early.out, /没有动它/);
  assert.deepEqual(stops(m), [], 'the running service was neither stopped nor started');
  assert.equal(m.unitState(), 'active');
  assert.equal(existsSync(next), false);
  assert.equal(existsSync(workDirOf(m.env, deadId)), false);
  assert.equal(journalOf(old).phase, 'aborted');
  // A run that died after the stop: before the lock was written, and during the export (the lock is written first, the
  // journal moves on only when the export returned). --status says which; --abort undoes both.
  for (const withLock of [false, true]) {
    m.unitState('inactive');
    writeFileSync(jf, `${JSON.stringify({ format: 1, id: deadId, direction: 'upgrade', peerRoot: next, peerVersion: 'v1.1.0', fromVersion: 'v1.0.0', wasActive: true, priorMode: 'dry-run', createdPeer: true, peerLock: null, phase: 'stopping', at: new Date().toISOString() })}\n`);
    if (withLock) {
      const text = movedOutText(deadId, new Date().toISOString());
      writeFileSync(join(old, MOVED_OUT_FILE), text);
      m.db(old, (store) => store.setControl(MOVED_OUT_CONTROL, text.trim(), 'test'));
    }
    const st3 = await m.cli(old, ['upgrade', '--status']);
    if (withLock) {
      assert.match(st3.out, /迁出锁：有/);
      assert.match(st3.out, /停在“已停服务，这里已锁住，导出没做完”/);
      assert.doesNotMatch(st3.out, /还没锁住/);
    } else {
      assert.match(st3.out, /迁出锁：无/);
      assert.match(st3.out, /停在“已停服务、还没锁住”/);
    }
    m.clearLogs();
    const ab3 = await m.cli(old, ['upgrade', '--abort']);
    assert.equal(ab3.code, 0, `${ab3.out}\n${ab3.err}`);
    assert.equal(movedOutAtRoot(old).latched, false);
    assert.ok(m.log('systemctl').includes('--user start clo-qq.service'), 'the service that ran before is started again');
    assert.equal(m.unitState(), 'active');
  }
  const ok = await m.cli(old, ['upgrade']);
  assert.equal(ok.code, 0, `${ok.out}\n${ok.err}`);
});

test('--abort does not start a service that was not running, and says so with exit 24 when the restart fails', { skip: LINUX_ONLY }, async () => {
  for (const [label, active] of [['abidle', false], ['abfail', true]]) {
    const m = machine(label);
    const old = await oldRoot(m, { active });
    const next = m.rootOf('v1.1.0');
    m.hooks.apply = (ctx) => {
      if (ctx.paths.root === next) throw Object.assign(new Error('disk'), { code: 'EIO' });
    };
    const r = await m.cli(old, ['upgrade']);
    delete m.hooks.apply;
    assert.equal(r.code, UPGRADE_EXIT.halfway, `${r.out}\n${r.err}`);
    assert.equal(journalOf(old).wasActive, active);
    m.clearLogs();
    if (active) writeFileSync(join(m.home, 'start-fails'), '');
    const ab = await m.cli(old, ['upgrade', '--abort']);
    assert.equal(movedOutAtRoot(old).latched, false, 'undone either way');
    assert.equal(existsSync(next), false);
    assert.equal(journalOf(old).phase, 'aborted');
    if (active) {
      assert.equal(ab.code, UPGRADE_EXIT.undone, `${ab.out}\n${ab.err}`);
      assert.match(ab.err, /撤销做完了，但 clo-qq 没能启动，现在服务是停着的/);
      assert.ok(m.log('systemctl').includes('--user start clo-qq.service'), 'positive control: the start was asked for');
    } else {
      assert.equal(ab.code, 0, `${ab.out}\n${ab.err}`);
      assert.match(ab.out, /升级前服务没有在运行，所以没有启动/);
      assert.ok(!m.log('systemctl').some((l) => / start /.test(l)), 'no start');
      assert.equal(m.unitState(), 'inactive');
    }
  }
});

test('the bot does not connect after the switch: exit 26, dry-run, identity withheld; --continue finishes it and restores live', { skip: LINUX_ONLY }, async () => {
  const m = machine('pend');
  const old = await oldRoot(m, { live: true });
  const next = m.rootOf('v1.1.0');
  // The service fails instead of reaching READY.
  m.bot.ready = false;
  const realSleep = m.hooks.sleep;
  m.hooks.sleep = async () => {
    m.unitState('failed');
  };
  const r = await m.cli(old, ['upgrade']);
  assert.equal(r.code, UPGRADE_EXIT.pending, `${r.out}\n${r.err}`);
  assert.match(r.err, /还没有连上/);
  assert.equal(m.unitRoot(), next);
  assert.equal(cfgOf(next).mode, 'dry-run');
  assert.equal(cfgOf(next).acks.identityConfirmedAppId, '', 'identity is withheld until READY shows the same pair');
  const pending = JSON.parse(m.db(next, (s) => s.getControl(PENDING_CONTROL)));
  assert.equal(pending.step, 'started');
  assert.equal(pending.priorMode, 'live');
  assert.equal(journalOf(old).phase, 'done', 'the old directory handed over for good');
  const live = await m.cli(next, ['mode', 'live']);
  assert.equal(live.code, 1, 'no live by hand while identity is unconfirmed');
  const st = await m.cli(next, ['status']);
  assert.match(st.out, /还没收尾/);
  const fwd = await m.cli(next, ['upgrade', '--version', 'v1.2.0']);
  assert.equal(fwd.code, 1);
  assert.match(fwd.err, /还没有收尾/);
  const abort = await m.cli(old, ['upgrade', '--abort']);
  assert.equal(abort.code, 1, 'the old directory cannot take it back once the new one adopted');

  m.bot.ready = true;
  m.hooks.sleep = realSleep;
  const c = await m.cli(next, ['upgrade', '--continue']);
  assert.equal(c.code, 0, `${c.out}\n${c.err}`);
  assert.equal(cfgOf(next).mode, 'live');
  assert.equal(effOf(next).mode, 'live');
  assert.equal(cfgOf(next).acks.identityConfirmedUsername, USERNAME);
  assert.equal(m.db(next, (s) => s.getControl(PENDING_CONTROL)), null);
  const none = await m.cli(next, ['upgrade', '--continue']);
  assert.equal(none.code, 1);
});

test('a service that was not running is not started by the upgrade; a latched close code travels and is not started either', { skip: LINUX_ONLY }, async () => {
  {
    const m = machine('idle');
    const old = await oldRoot(m, { active: false });
    const r = await m.cli(old, ['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.pending, `${r.out}\n${r.err}`);
    assert.match(r.out, /升级前服务没有在运行，所以没有启动/);
    assert.ok(!m.log('systemctl').includes('--user start clo-qq.service'));
    assert.equal(m.unitRoot(), m.rootOf('v1.1.0'));
    const c = await m.cli(m.rootOf('v1.1.0'), ['upgrade', '--continue']);
    assert.equal(c.code, 0, `${c.out}\n${c.err}`);
    assert.ok(m.log('systemctl').includes('--user start clo-qq.service'), 'positive control: --continue starts it');
  }
  {
    const m = machine('latch');
    const old = await oldRoot(m);
    m.db(old, (store) => store.setControl('terminal_close', '4914', 'test'));
    const r = await m.cli(old, ['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.pending, `${r.out}\n${r.err}`);
    const next = m.rootOf('v1.1.0');
    assert.equal(m.db(next, (s) => s.getControl('terminal_close')), '4914', 'the latch came along');
    assert.match(r.out, /锁存着关闭码 4914/);
    assert.ok(!m.log('systemctl').includes('--user start clo-qq.service'));
  }
});

test('--rollback: the state as it is now goes back, the previous directory unlocks, this one locks, the mode is kept', { skip: LINUX_ONLY }, async () => {
  const m = machine('back');
  const old = await oldRoot(m, { live: true });
  const up = await m.cli(old, ['upgrade']);
  assert.equal(up.code, 0, `${up.out}\n${up.err}`);
  const next = m.rootOf('v1.1.0');
  const upId = movedOutAtRoot(old).bundleId;
  // What happened after the upgrade, in the new directory.
  m.db(next, (store) => {
    store.q("INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, source, event_key, model, run_gen, created_at, settled_at, provider) VALUES ('r-after', '2026-12-02', '2026-12-02', 'addressed', 'reply', 2000, 1500, 'settled', NULL, 'e2', 'm', 'g', 3, 4, NULL)").run();
    store.setControl('heartbeat_at', Date.now() - 10 * 60000, 'test');
  });
  assert.equal(m.db(old, (s) => s.q("SELECT COUNT(*) AS n FROM reservations WHERE id='r-after'").get().n), 0, 'control: the old copy does not have it');
  // --rollback typed in the directory the upgrade left behind: it says where the state went and changes nothing.
  const oldBefore = treeHash(old);
  const wrongPlace = await m.cli(old, ['upgrade', '--rollback']);
  assert.equal(wrongPlace.code, 1);
  assert.ok(wrongPlace.err.includes(`这个目录当时由 clo upgrade 交给了 ${next}（${upId}），这里已经锁住。回滚要在现在运行的那个目录里运行`), wrongPlace.err);
  assert.doesNotMatch(wrongPlace.err, /没有可以回滚到的目录/);
  assert.equal(treeHash(old), oldBefore, 'nothing in the old directory changed');
  assert.equal(movedOutAtRoot(old).bundleId, upId, 'it stays locked');
  m.clearLogs();
  m.peerLog.length = 0;
  const r = await m.cli(next, ['upgrade', '--rollback']);
  assert.equal(r.code, 0, `${r.out}\n${r.err}`);
  assert.equal(m.unitRoot(), old);
  assert.equal(m.unitState(), 'active');
  assert.equal(movedOutAtRoot(old).latched, false, 'the previous directory runs again');
  assert.deepEqual(movedOutAtRoot(old).sources, []);
  const lock = movedOutAtRoot(next);
  assert.deepEqual(lock.sources.sort(), ['config', 'db', 'file'], 'and the newer one is locked');
  assert.notEqual(lock.bundleId, upId);
  m.db(old, (store) => {
    assert.equal(store.q("SELECT actual_micros FROM reservations WHERE id='r-after'").get().actual_micros, 1500, 'the newer ledger row came back');
    assert.equal(store.q("SELECT status FROM reservations WHERE id='r-settled'").get().status, 'settled');
    assert.deepEqual(JSON.parse(store.getControl(CHAIN_CONTROL)), []);
    assert.equal(store.getControl(PENDING_CONTROL), null);
    assert.equal(store.getControl(MOVED_OUT_CONTROL), null);
  });
  assert.equal(existsSync(join(old, '.runtime', 'clo', 'clo.db.superseded')), false);
  assert.equal(existsSync(join(old, '.runtime', 'clo', 'upgrade.json')), false);
  assert.equal(existsSync(join(old, MOVED_OUT_FILE)), false);
  assert.equal(cfgOf(old).mode, 'live');
  assert.equal(effOf(old).mode, 'live');
  assert.equal(cfgOf(old).acks.identityConfirmedUsername, USERNAME);
  assert.deepEqual(m.log('installer'), [], 'a rollback downloads nothing');
  assert.deepEqual(m.peerLog.map((p) => [p.peerRoot, p.argv[1]]), [[old, 'preflight'], [old, 'adopt']]);
  assert.match(r.out, /回滚完成：现在运行的是 v1\.0\.0/);
  // The way back up names the version: a bare clo upgrade only finds the latest final release.
  assert.match(r.out, /要再升到那个版本，先把它整个删掉（rm -rf），再在这里 bin\/clo upgrade --version v1\.1\.0。不带 --version 时升到的是最新的正式发布；预发布（-rcN）只能用 --version 指明。/);
  assert.doesNotMatch(r.out, /再 bin\/clo upgrade。/);
  // Nothing to roll back to from here; the newer directory stays refused; upgrading again needs it gone.
  const twice = await m.cli(old, ['upgrade', '--rollback']);
  assert.equal(twice.code, 1);
  assert.match(twice.err, /没有可以回滚到的目录/);
  const newer = await m.cli(next, ['upgrade', '--rollback']);
  assert.equal(newer.code, 1);
  // The directory rolled back from does not send the owner to a --rollback that would refuse.
  const stN = await m.cli(next, ['upgrade', '--status']);
  assert.match(stN.out, /这个目录是回滚前的那个版本，不会再运行/);
  assert.match(stN.out, /整个删掉（rm -rf），再到 .*clo-server-v1\.0\.0 运行 bin\/clo upgrade --version v1\.1\.0/);
  assert.doesNotMatch(stN.out, /bin\/clo upgrade --rollback/);
  const cancelN = await m.cli(next, ['move', 'cancel', lock.bundleId, '--confirm', '--bundle-gone']);
  assert.equal(cancelN.code, 1);
  assert.match(cancelN.err, /clo upgrade --rollback 加的/);
  assert.doesNotMatch(cancelN.err, /就在新目录 bin\/clo upgrade --rollback/);
  const abortN = await m.cli(next, ['upgrade', '--abort']);
  assert.equal(abortN.code, 1);
  const again = await m.cli(old, ['upgrade']);
  assert.equal(again.code, 1);
  assert.match(again.err, /已经存在，不覆盖/);
  rmSync(next, { recursive: true, force: true });
  // A bot that stops cleanly removes its heartbeat (startup.js); the fake one here does not, so the test does.
  m.db(old, (store) => store.delControl('heartbeat_at'));
  const ok = await m.cli(old, ['upgrade']);
  assert.equal(ok.code, 0, `${ok.out}\n${ok.err}`);
});

test('--rollback refuses when the previous directory is gone, was unlocked, or cannot read the newer database', { skip: LINUX_ONLY }, async () => {
  const upgraded = async (label) => {
    const m = machine(label);
    const old = await oldRoot(m);
    const up = await m.cli(old, ['upgrade']);
    assert.equal(up.code, 0, `${up.out}\n${up.err}`);
    m.clearLogs();
    return { m, old, next: m.rootOf('v1.1.0') };
  };
  {
    const { m, old, next } = await upgraded('rbgone');
    rmSync(old, { recursive: true, force: true });
    const r = await m.cli(next, ['upgrade', '--rollback']);
    assert.equal(r.code, 1);
    assert.match(r.err, /已经不在了/);
    assert.deepEqual(stops(m), []);
  }
  {
    const { m, old, next } = await upgraded('rbunlock');
    // Someone removed the lock file and the other copies by hand: what that directory did since is unknown.
    rmSync(join(old, MOVED_OUT_FILE));
    const cfg = cfgOf(old);
    delete cfg.movedOut;
    writeFileSync(join(old, 'config.json'), JSON.stringify(cfg));
    m.db(old, (store) => store.delControl(MOVED_OUT_CONTROL));
    const r = await m.cli(next, ['upgrade', '--rollback']);
    assert.equal(r.code, 1);
    assert.match(r.err, /不回滚到那里/);
    assert.deepEqual(stops(m), []);
    assert.equal(movedOutAtRoot(next).latched, false);
  }
  {
    const { m, old, next } = await upgraded('rbschema');
    // The newer version migrated the database past what the previous version knows. Both directories hold the same
    // code here, so the newer database is stood in for by the number the exporter reports: what is tested is the
    // previous version's own answer to it, not a real migration.
    m.peer = (root, argv) => {
      if (argv[1] === 'preflight') {
        const f = join(argv[3], 'preflight.json');
        const head = readJson(f);
        assert.equal(head.dbUserVersion, SCHEMA_VERSION, 'positive control: the exporter reported its real version');
        writeFileSync(f, JSON.stringify({ ...head, dbUserVersion: SCHEMA_VERSION + 1 }));
      }
      return m.cli(root, argv);
    };
    const r = await m.cli(next, ['upgrade', '--rollback']);
    assert.equal(r.code, UPGRADE_EXIT.preflight, `${r.out}\n${r.err}`);
    assert.match(r.err, /上一版的预检没有通过，什么都没有改，服务没有停/);
    assert.match(r.err, new RegExp(`数据库版本 ${SCHEMA_VERSION + 1}，这一版只认到 ${SCHEMA_VERSION}：回滚会丢数据，不做`));
    assert.deepEqual(stops(m), [], 'nothing was stopped');
    assert.equal(m.unitRoot(), next);
    assert.equal(movedOutAtRoot(old).latched, true);
    assert.equal(movedOutAtRoot(next).latched, false);
    assert.equal(existsSync(join(next, '.runtime', 'clo', 'upgrade.json')), false, 'no journal is left');
    assert.equal(existsSync(join(m.home, '.local', 'state', 'clo-qq', 'upgrade')) && readdirSync(join(m.home, '.local', 'state', 'clo-qq', 'upgrade')).length > 0, false, 'nor a packet');
    // Positive control: with the real number the same rollback goes through.
    m.peer = null;
    m.db(next, (store) => store.delControl('heartbeat_at'));
    const ok = await m.cli(next, ['upgrade', '--rollback']);
    assert.equal(ok.code, 0, `${ok.out}\n${ok.err}`);
  }
});

test('an upgrade that changes the database format asks for --accept-no-rollback before anything is stopped', { skip: LINUX_ONLY }, async () => {
  const m = machine('schema');
  const old = await oldRoot(m);
  assert.ok(SCHEMA_VERSION >= 2, 'positive control: there is an older format to report');
  // The running version's database is older than the new version's format. Stood in for by the number the exporter
  // reports (both directories hold the same code): what is tested is the new version's answer and the exporter's
  // refusal, not a real migration.
  m.peer = (root, argv) => {
    if (argv[1] === 'preflight') {
      const f = join(argv[3], 'preflight.json');
      writeFileSync(f, JSON.stringify({ ...readJson(f), dbUserVersion: SCHEMA_VERSION - 1 }));
    }
    return m.cli(root, argv);
  };
  const r = await m.cli(old, ['upgrade']);
  assert.equal(r.code, UPGRADE_EXIT.refused, `${r.out}\n${r.err}`);
  assert.match(r.err, /--accept-no-rollback/);
  assert.match(r.err, /bin\/clo upgrade --rollback 会被拒绝/);
  assert.ok(m.peerLog.some((p) => p.argv[1] === 'preflight'), 'positive control: the new version was asked');
  assert.deepEqual(stops(m), []);
  assert.equal(existsSync(m.rootOf('v1.1.0')), false);
  assert.equal(movedOutAtRoot(old).latched, false);
  assert.equal(existsSync(join(old, '.runtime', 'clo', 'upgrade.json')), false);
  const ok = await m.cli(old, ['upgrade', '--accept-no-rollback']);
  assert.equal(ok.code, 0, `${ok.out}\n${ok.err}`);
  assert.equal(m.unitRoot(), m.rootOf('v1.1.0'));
});

test('refusals before anything is touched', { skip: LINUX_ONLY }, async () => {
  const m = machine('refuse');
  const old = await oldRoot(m);
  const before = treeHash(old);
  const cases = [
    [['upgrade', '--version', '1.1.0'], {}, 2, /--version 要写成/],
    [['upgrade', '--version', 'v1.0.0'], {}, 1, /不重装同一个版本/],
    [['upgrade', '--version', 'v0.9.0'], {}, 1, /clo upgrade 不往回装/],
    [['upgrade', '--check', '--rollback'], {}, 2, /不能一起用/],
    [['upgrade', '--rollback'], {}, 1, /没有可以回滚到的目录/],
    [['upgrade', '--continue'], {}, 1, /没有等着收尾的升级/],
    [['upgrade', '--abort'], {}, 1, /没有停在半路/],
    [['upgrade', '--file', join(m.base, 'x.tar.gz'), '--version', 'v1.1.0'], {}, 2, /不能一起用/],
    [['upgrade', 'adopt'], {}, 31, /不用手动运行/],
    [['upgrade', '--repo', 'not a repo'], {}, 2, /owner\/name/],
    // A flag the form does not take, a mistyped one above all: usage, never an upgrade.
    [['upgrade', '--chek'], {}, 2, /clo upgrade 不认识 --chek/],
    [['upgrade', '--dry-run'], {}, 2, /不认识 --dry-run/],
    [['upgrade', '--versoin', 'v1.1.0'], {}, 2, /不认识 --versoin/],
    [['upgrade', '--rollback', '--version', 'v1.0.0'], {}, 2, /clo upgrade --rollback 不认识 --version/],
    [['upgrade', '--rollback', '--file', join(m.base, 'x.tar.gz')], {}, 2, /不认识 --file/],
    [['upgrade', '--check', '--wait', '60'], {}, 2, /clo upgrade --check 不认识 --wait/],
    [['upgrade', '--status', '--repo', SLUG], {}, 2, /它不带别的参数/],
    [['upgrade', '--abort', '--wait', '60'], {}, 2, /不认识 --wait/],
    [['upgrade', '--continue', '--version', 'v1.1.0'], {}, 2, /不认识 --version/],
    [['upgrade', 'preflight', '--packet', m.base, '--bogus'], {}, 2, /clo upgrade preflight 不认识 --bogus/],
    [['upgrade', 'adopt', '--bundle', m.base, '--lock-token', 'x', '--bogus'], {}, 31, /clo upgrade adopt 不认识 --bogus/],
    [['upgrade', 'preflight', 'extra'], {}, 2, /用法/],
    // root: systemctl --user would be root's own manager.
    [['upgrade'], { CLO_TEST_UID: '0' }, 1, /不要用 root 运行 clo upgrade/],
    [['upgrade', '--check'], { CLO_TEST_UID: '0' }, 1, /不要用 root 运行 clo upgrade --check/],
    [['upgrade', '--continue'], { CLO_TEST_UID: '0' }, 1, /不要用 root/],
    [['upgrade', '--abort'], { CLO_TEST_UID: '0' }, 1, /不要用 root/],
    // No user manager to talk to.
    [['upgrade'], { XDG_RUNTIME_DIR: join(m.base, 'nowhere') }, 1, /XDG_RUNTIME_DIR|systemctl --user|用户/],
  ];
  assert.deepEqual(Object.keys(UPGRADE_FLAGS).sort(), ['--abort', '--check', '--continue', '--rollback', '--status', 'adopt', 'forward', 'preflight']);
  for (const [argv, env, code, re] of cases) {
    const r = await m.cli(old, argv, { env });
    assert.equal(r.code, code, `${argv.join(' ')}: ${r.err}`);
    assert.match(r.err, re, argv.join(' '));
  }
  // Node's env proxy is on in this console: refused before the installer is asked anything.
  for (const argv of [['upgrade'], ['upgrade', '--check']]) {
    const r = await m.cli(old, argv, { envProxy: 'NODE_USE_ENV_PROXY=1' });
    assert.equal(r.code, 1, argv.join(' '));
    assert.match(r.err, /NODE_USE_ENV_PROXY/, argv.join(' '));
  }
  // The target directory already exists.
  mkdirSync(m.rootOf('v1.1.0'));
  const exists = await m.cli(old, ['upgrade', '--version', 'v1.1.0']);
  assert.equal(exists.code, 1);
  assert.match(exists.err, /已经存在，不覆盖/);
  rmSync(m.rootOf('v1.1.0'), { recursive: true });
  // Another clo upgrade holds the per-user lock.
  mkdirSync(join(m.home, '.local', 'state', 'clo-qq'), { recursive: true });
  writeFileSync(upgradeLockFile(m.env), JSON.stringify({ pid: process.pid, token: 'x', root: old }));
  const busy = await m.cli(old, ['upgrade']);
  assert.equal(busy.code, 1);
  assert.match(busy.err, /另一个 clo upgrade 正在进行/);
  assert.ok(existsSync(upgradeLockFile(m.env)), 'someone else\'s lock is not removed');
  rmSync(upgradeLockFile(m.env));
  // A lock whose holder is gone is reclaimed: the command gets as far as the next refusal (the edited installer).
  writeFileSync(upgradeLockFile(m.env), JSON.stringify({ pid: 2 ** 22 + 12345, startTime: 'never', token: 'x', root: old }));
  writeFileSync(join(old, INSTALLER_REL), `${INSTALLER}\n# edited\n`);
  const stale = await m.cli(old, ['upgrade']);
  assert.equal(stale.code, 1);
  assert.match(stale.err, /校验值不一致/, 'past the stale lock');
  assert.equal(existsSync(upgradeLockFile(m.env)), false, 'and the lock is released');
  writeFileSync(join(old, INSTALLER_REL), INSTALLER);
  // The shipped installer was edited: it is not run.
  writeFileSync(join(old, INSTALLER_REL), `${INSTALLER}\n# edited\n`);
  const edited = await m.cli(old, ['upgrade']);
  assert.equal(edited.code, 1);
  assert.match(edited.err, /校验值不一致/);
  writeFileSync(join(old, INSTALLER_REL), INSTALLER);
  // No repository in the marker: --repo or --file is needed.
  writeFileSync(join(old, 'clo-server.json'), '{"layout":"server","version":"v1.0.0"}\n');
  const norepo = await m.cli(old, ['upgrade']);
  assert.equal(norepo.code, 1);
  assert.match(norepo.err, /--repo <owner\/name>/);
  writeFileSync(join(old, 'clo-server.json'), `${JSON.stringify({ layout: 'server', version: 'v1.0.0', repo: SLUG, commit: '1234567abcdef' })}\n`);

  assert.deepEqual(m.log('installer'), [], 'the installer never ran');
  assert.deepEqual(stops(m), []);
  assert.equal(treeHash(old), before);

  // Positive control: the same root upgrades once nothing is in the way; --file uses no repository.
  writeFileSync(join(m.base, 'clo-server-v1.1.0.tar.gz'), 'stub');
  const ok = await m.cli(old, ['upgrade', '--file', join(m.base, 'clo-server-v1.1.0.tar.gz')]);
  assert.equal(ok.code, 0, `${ok.out}\n${ok.err}`);
  assert.ok(m.log('installer').every((l) => l.startsWith('--file ') && !l.includes('--repo')));
  // The locked old directory refuses all of it.
  for (const argv of [['upgrade'], ['upgrade', '--rollback'], ['upgrade', '--continue']]) {
    const r = await m.cli(old, argv);
    assert.equal(r.code, 1, argv.join(' '));
  }
});

test('not in a development layout, not without the service, not when the unit names another directory', { skip: LINUX_ONLY }, async () => {
  const m = machine('where');
  const old = await oldRoot(m, { install: false });
  const dev = await m.cli(old, ['upgrade'], { env: { CLO_TEST_LAYOUT: '' } });
  assert.equal(dev.code, 1);
  assert.match(dev.err, /只在服务器版的发布目录里用/);
  for (const flag of ['--check', '--status', '--rollback', '--continue', '--abort']) {
    const r = await m.cli(old, ['upgrade', flag], { env: { CLO_TEST_LAYOUT: '' } });
    assert.equal(r.code, 1, flag);
    assert.match(r.err, /只在服务器版|服务器版/, flag);
  }
  const none = await m.cli(old, ['upgrade']);
  assert.equal(none.code, 1);
  assert.match(none.err, /还没有装 clo-qq 服务/);
  // The unit belongs to another directory.
  const other = await oldRoot(m, { version: 'v0.9.0' });
  const r = await m.cli(old, ['upgrade']);
  assert.equal(r.code, 1);
  assert.match(r.err, /用的是另一个目录/);
  assert.deepEqual(m.log('installer'), []);
  assert.deepEqual(stops(m), []);
  assert.equal(m.unitRoot(), other);
});

test('static: the upgrade code makes no request of its own, runs no shell string and never reads the keys', () => {
  const src = readFileSync(new URL('../../src/cli/upgrade.mjs', import.meta.url), 'utf8');
  assert.ok(src.includes('runInstaller'), 'positive control: the file read is the upgrade code');
  for (const [re, what] of [[/\bfetch\s*\(/, 'fetch'], [/https?:\/\//, 'a URL'], [/shell:\s*true/, 'a shell'], [/\bexecSync\b|\bexecFile|child_process'\)\.exec\b/, 'exec'], [/parseEnv|readEnv\w*\(/, 'reading .env'], [/linger/i, 'linger'], [/process\.kill|\.kill\(/, 'killing a process']]) {
    assert.ok(!re.test(src), `upgrade.mjs must not contain ${what}`);
  }
});

test('a rollback that fails halfway: --abort puts the previous directory back as a locked snapshot and this one runs again', { skip: LINUX_ONLY }, async () => {
  const m = machine('rbhalf');
  const old = await oldRoot(m);
  const up = await m.cli(old, ['upgrade']);
  assert.equal(up.code, 0, `${up.out}\n${up.err}`);
  const next = m.rootOf('v1.1.0');
  const upId = movedOutAtRoot(old).bundleId;
  m.db(next, (store) => {
    store.delControl('heartbeat_at');
    store.setControl('interject_paused', 'newer', 'test');
  });
  m.hooks.apply = () => {
    throw Object.assign(new Error('disk'), { code: 'EIO' });
  };
  const r = await m.cli(next, ['upgrade', '--rollback']);
  delete m.hooks.apply;
  assert.equal(r.code, UPGRADE_EXIT.halfway, `${r.out}\n${r.err}`);
  assert.equal(movedOutAtRoot(next).latched, true);
  assert.equal(movedOutAtRoot(old).latched, true, 'the previous directory is still locked: its lock file goes last');
  assert.ok(existsSync(join(old, '.runtime', 'clo', 'clo.db.superseded')), 'positive control: its own database was set aside');
  assert.equal(m.unitState(), 'inactive');

  const ab = await m.cli(next, ['upgrade', '--abort']);
  assert.equal(ab.code, 0, `${ab.out}\n${ab.err}`);
  assert.equal(existsSync(old), true, 'a rollback target is never deleted');
  const lock = movedOutAtRoot(old);
  assert.equal(lock.latched, true);
  assert.equal(lock.bundleId, upId, 'locked by the upgrade that left it, as before');
  assert.deepEqual(lock.sources.sort(), ['config', 'db', 'file'], 'all three copies again');
  assert.equal(existsSync(join(old, '.runtime', 'clo', 'clo.db.superseded')), false);
  assert.equal(m.db(old, (s) => s.getControl('interject_paused')), 'console', 'its old snapshot is back, not the newer rows');
  assert.equal(movedOutAtRoot(next).latched, false);
  assert.equal(m.unitRoot(), next);
  assert.equal(m.unitState(), 'active');
  // And the rollback can be run again.
  m.db(next, (store) => store.delControl('heartbeat_at'));
  const again = await m.cli(next, ['upgrade', '--rollback']);
  assert.equal(again.code, 0, `${again.out}\n${again.err}`);
  assert.equal(m.unitRoot(), old);
  assert.equal(m.db(old, (s) => s.getControl('interject_paused')), 'newer');
});

// A text a development version left in acks.d3 (bound to model names by acks.d3For, or carried from another set) is no
// set's record: an upgrade files it nowhere, drops it and says so (control in the adoptConfig test below: a single acks.d3 from before the
// records is filed under the set that ran when the recipients are unchanged and settled).
test('upgrade with changed recipients: a D3 a development version bound to model names is dropped and said so (control below: a legacy one is filed with unchanged recipients)', { skip: LINUX_ONLY }, async () => {
  const m = machine('recip-names');
  const old = await oldRoot(m, { live: true });
  const eff = effOf(old);
  eff.models.primary.id = 'anthropic/claude-something-older';
  writeFileSync(join(old, '.runtime', 'clo', 'effective.json'), `${JSON.stringify(eff, null, 2)}\n`);
  const c = cfgOf(old);
  c.acks.d3For = { names: { chat: 'openrouter', primary: c.claudeModel.id, decision: c.decisionModel.id, search: 'none' } };
  delete c.acks.d3Records;
  writeFileSync(join(old, 'config.json'), `${JSON.stringify(c, null, 2)}\n`);
  const r = await m.cli(old, ['upgrade', '--confirm-model-change', '--qq-platform-notified']);
  assert.equal(r.code, UPGRADE_EXIT.dryRun, `${r.out}\n${r.err}`);
  const cfg = cfgOf(m.rootOf('v1.1.0'));
  assert.equal(cfg.acks.d3, '');
  assert.equal(cfg.acks.d3For, undefined, 'accepted and dropped');
  assert.deepEqual(cfg.acks.d3Records ?? [], []);
  assert.match(r.out, /config\.json 里的 acks\.d3 不是任何接收方组合的记录.*不算数，已清除/);
  assert.match(r.out, /新的接收方组合没有 D3 记录（原来那个组合也没有）/);
  assert.doesNotMatch(r.out, /原来那个组合的记录留在原来的组合下/);
});

test('adoptConfig: D3 follows the set; a legacy text is filed only with unchanged, settled recipients, a development version\'s is dropped; the new set\'s record applies (controls)', () => {
  const rec = (primary, host = 'openrouter.ai') => ({ v: RECIPIENTS_V, chat: { kind: 'openrouter', host, primary, decision: 'anthropic/claude-haiku-5.5' }, search: null });
  const from = rec('anthropic/claude-opus-5.5');
  const to = rec('anthropic/claude-opus-5.5', 'other.example');
  const AT = '2026-12-15T00:00:00.000Z';
  const named = { mode: 'dry-run', qq: { groups: {} }, acks: { q0Recorded: true, d3: 'typed for names', d3For: { names: { chat: 'openrouter', primary: 'opus-latest', decision: 'anthropic/claude-haiku-5.5', search: 'none' } } } };
  const report = {};
  const out = adoptConfig(named, { recipientsChanged: true, from, to, at: AT, report });
  assert.deepEqual([out.acks.d3, out.acks.d3Records ?? [], out.acks.d3For], ['', [], undefined]);
  assert.deepEqual([report.d3.strayDropped, report.d3.migrated, report.d3.kept, report.d3.empty], [true, false, false, true]);
  const legacy = { ...named, acks: { q0Recorded: true, d3: 'from before' } };
  const report2 = {};
  // With the recipients changed the handoff cannot say the old set was settled: a legacy text is dropped, said so.
  const out2 = adoptConfig(legacy, { recipientsChanged: true, from, to, at: AT, report: report2 });
  assert.deepEqual([out2.acks.d3, out2.acks.d3Records ?? []], ['', []]);
  assert.deepEqual([report2.d3.migrated, report2.d3.legacyDropped, report2.d3.strayDropped, report2.d3.fromHasRecord], [false, true, false, false]);
  // Unchanged recipients but the models that land are not settled: dropped too.
  const report2b = {};
  const out2b = adoptConfig(legacy, { recipientsChanged: false, from, to: from, toSettled: false, at: AT, report: report2b });
  assert.deepEqual([out2b.acks.d3Records ?? [], report2b.d3.migrated, report2b.d3.legacyDropped], [[], false, true]);
  assert.equal(report.d3.fromHasRecord, false);
  // A stray text dropped while `from` has its own record: that record stays, and the note says so.
  const strayWithRec = { ...named, acks: { q0Recorded: true, d3: 'typed by hand', d3Records: [{ set: d3SetOf(from), text: 'for from', at: AT }] } };
  const report3 = {};
  const out3 = adoptConfig(strayWithRec, { recipientsChanged: true, from, to, at: AT, report: report3 });
  assert.deepEqual([out3.acks.d3, report3.d3.strayDropped, report3.d3.kept, report3.d3.fromHasRecord], ['', true, true, true]);
  // The new set's own record applies (restored); back to `from`, its record applies again.
  const withTo = adoptConfig({ ...legacy, acks: { q0Recorded: true, d3: 'from before', d3Records: [{ set: d3SetOf(from), text: 'from before', at: AT }, { set: d3SetOf(to), text: 'for to', at: AT }] } }, { recipientsChanged: true, from, to, at: AT });
  assert.equal(withTo.acks.d3, 'for to');
  const back = adoptConfig(withTo, { recipientsChanged: true, from: to, to: from, at: AT });
  assert.equal(back.acks.d3, 'from before');
  // Unchanged recipients and settled models (control for the two drops above): a legacy text is filed under the same set
  // and stays in use.
  const report4 = {};
  const same = adoptConfig(legacy, { recipientsChanged: false, from, to: from, at: AT, report: report4 });
  assert.deepEqual([same.acks.d3, same.acks.d3Records.length, report4.d3.migrated], ['from before', 1, true]);
});

test('the READY username of an identity ack: a string or absent, and it never rides a move or an adopt', () => {
  const cfg = baseConfig();
  assert.equal(cfg.acks.identityConfirmedUsername, USERNAME, 'positive control: the fixture carries one');
  for (const next of [importConfig(cfg), adoptConfig(cfg, { recipientsChanged: false }), adoptConfig(cfg, { recipientsChanged: true })]) {
    assert.equal(next.acks.identityConfirmedAppId, '');
    assert.equal(Object.hasOwn(next.acks, 'identityConfirmedUsername'), false);
    assert.equal(next.mode, cfg.mode === 'live' ? 'dry-run' : next.mode);
  }
  assert.equal(adoptConfig(cfg, { recipientsChanged: false }).acks.d3, 'test-only decision');
  assert.equal(adoptConfig(cfg, { recipientsChanged: true }).acks.d3, '');
  assert.equal(cfg.acks.identityConfirmedUsername, USERNAME, 'the input is not changed');
  // The field is checked the same in either layout: a string or absent.
  const paths = (c) => validateBusinessConfig(c, { env: {} }).errors.map((e) => e.path);
  assert.ok(!paths(cfg).includes('acks.identityConfirmedUsername'), 'control: a string is valid');
  const numbered = structuredClone(cfg);
  numbered.acks.identityConfirmedUsername = 5;
  assert.ok(paths(numbered).includes('acks.identityConfirmedUsername'));
  delete numbered.acks.identityConfirmedUsername;
  assert.ok(!paths(numbered).includes('acks.identityConfirmedUsername'), 'absent is valid');
});

test('the READY username of an identity ack in config.json of a release: a number is refused by apply, absent is valid', { skip: LINUX_ONLY }, async () => {
  const m = machine('cfg');
  const root = await oldRoot(m, { install: false });
  const bad = cfgOf(root);
  bad.acks.identityConfirmedUsername = 5;
  writeFileSync(join(root, 'config.json'), JSON.stringify(bad));
  const r = await m.cli(root, ['apply']);
  assert.equal(r.code, 1);
  assert.match(r.err, /identityConfirmedUsername/);
  delete bad.acks.identityConfirmedUsername;
  writeFileSync(join(root, 'config.json'), JSON.stringify(bad));
  assert.equal((await m.cli(root, ['apply'])).code, 0, 'control: without the field the config is valid');
});

test('something still runs from the old directory after the stop: nothing is exported, undone, exit 24', { skip: LINUX_ONLY }, async () => {
  {
    // A recorded bot process that is still there.
    const m = machine('runs');
    const old = await oldRoot(m);
    m.hooks.inspectGateway = (paths) => (paths.root === old ? { state: 'running', record: { pid: 4242 } } : { state: 'none', record: null });
    const r = await m.cli(old, ['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.undone, `${r.out}\n${r.err}`);
    assert.match(r.err, /可洛进程 4242 还在运行/);
    assert.ok(m.log('systemctl').includes('--user stop clo-qq.service'), 'positive control: it got as far as the stop');
    assert.equal(movedOutAtRoot(old).latched, false, 'never locked');
    assert.ok(!m.peerLog.some((p) => p.argv[1] === 'adopt'));
    assert.equal(existsSync(m.rootOf('v1.1.0')), false);
    assert.equal(m.unitState(), 'active', 'started again');
    delete m.hooks.inspectGateway;
    const ok = await m.cli(old, ['upgrade']);
    assert.equal(ok.code, 0, `positive control: without it the same upgrade goes through\n${ok.out}\n${ok.err}`);
  }
  {
    // A heartbeat that stays fresh (a bot nothing recorded): waited for, then refused. The clock is the test's.
    const m = machine('beat');
    const old = await oldRoot(m);
    let t = Date.now();
    let waited = 0;
    m.db(old, (store) => store.setControl('heartbeat_at', t, 'test'));
    m.hooks.sleep = async () => {
      waited += 1;
      t += 1000;
      m.db(old, (store) => store.setControl('heartbeat_at', t, 'test'));
    };
    const r = await m.cli(old, ['upgrade'], { now: () => t });
    assert.equal(r.code, UPGRADE_EXIT.undone, `${r.out}\n${r.err}`);
    assert.match(r.err, /活着的连接租约或新鲜的心跳/);
    assert.ok(waited >= 30, `it waited for the heartbeat to go stale (${waited} sleeps)`);
    assert.equal(movedOutAtRoot(old).latched, false);
    assert.equal(existsSync(m.rootOf('v1.1.0')), false);
    assert.equal(m.unitState(), 'active');
    assert.equal(journalOf(old).phase, 'aborted');
  }
});

test('a config changed while the upgrade was downloading or checking is not carried over as it was: undone, exit 24', { skip: LINUX_ONLY }, async () => {
  {
    // Changed during the preflight (another terminal): seen before the service is stopped.
    const m = machine('toctou');
    const old = await oldRoot(m, { live: true });
    m.peer = async (root, argv) => {
      const r = await m.cli(root, argv);
      if (argv[1] === 'preflight') {
        const dry = await m.cli(old, ['mode', 'dry-run']);
        assert.equal(dry.code, 0, dry.err);
      }
      return r;
    };
    const r = await m.cli(old, ['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.undone, `${r.out}\n${r.err}`);
    assert.match(r.err, /配置在升级过程中被改过/);
    assert.match(r.err, /服务没有停过/);
    assert.ok(m.peerLog.some((p) => p.argv[1] === 'preflight'), 'positive control: the preflight ran and passed');
    assert.deepEqual(stops(m), [], 'the service was never stopped');
    assert.ok(!m.peerLog.some((p) => p.argv[1] === 'adopt'));
    assert.equal(existsSync(m.rootOf('v1.1.0')), false, 'no directory holds the stale config');
    assert.equal(movedOutAtRoot(old).latched, false);
    assert.equal(cfgOf(old).mode, 'dry-run', 'the owner\'s change stands');
    // Run again: it carries the config as it is now.
    m.peer = null;
    const ok = await m.cli(old, ['upgrade']);
    assert.equal(ok.code, 0, `${ok.out}\n${ok.err}`);
    assert.equal(cfgOf(m.rootOf('v1.1.0')).mode, 'dry-run');
    assert.match(ok.out, /模式：dry-run（和之前一样）/);
  }
  {
    // Changed after the stop, before the export (under the start lock): the second check.
    const m = machine('toctou2');
    const old = await oldRoot(m);
    m.hooks.inspectGateway = (paths) => {
      if (paths.root === old && m.log('systemctl').includes('--user stop clo-qq.service')) {
        const cfg = cfgOf(old);
        cfg.qq.groups[GROUP_ID].noticeGiven = false;
        writeFileSync(join(old, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
      }
      return { state: 'none', record: null };
    };
    const r = await m.cli(old, ['upgrade']);
    assert.equal(r.code, UPGRADE_EXIT.undone, `${r.out}\n${r.err}`);
    assert.match(r.err, /配置在升级过程中被改过/);
    assert.ok(m.log('systemctl').includes('--user stop clo-qq.service'), 'positive control: this one was past the stop');
    assert.match(r.err, /已重新启动 clo-qq/);
    assert.equal(movedOutAtRoot(old).latched, false, 'never locked');
    assert.equal(existsSync(m.rootOf('v1.1.0')), false);
    assert.equal(m.unitState(), 'active');
  }
});

test('upgrade adopt refuses, with nothing landed, anything but the bundle of the upgrade that is running', { skip: LINUX_ONLY }, async () => {
  const m = machine('adopt');
  const old = await oldRoot(m);
  const next = m.rootOf('v1.1.0');
  const tried = [];
  m.peer = async (root, argv) => {
    if (argv[1] !== 'adopt') return m.cli(root, argv);
    const bundle = argv[argv.indexOf('--bundle') + 1];
    const id = readJson(join(bundle, 'move.json')).bundleId;
    const attempt = async (label, re, { args = argv, before = () => {}, after = () => {} } = {}) => {
      before();
      const r = await m.cli(root, args);
      after();
      tried.push(label);
      assert.equal(r.code, 31, `${label}: ${r.out}${r.err}`);
      assert.match(r.err, re, label);
      for (const f of ['config.json', join('.runtime', 'clo', 'clo.db')]) assert.equal(existsSync(join(next, f)), false, `${label}: ${f} did not land`);
      assert.equal(existsSync(m.regFile(id)), false, `${label}: the bundle is not marked used`);
    };
    const wrong = [...argv];
    wrong[wrong.indexOf('--lock-token') + 1] = 'ab'.repeat(16);
    await attempt('token', /没有对得上的升级锁/, { args: wrong });
    await attempt('voided', /已经作废/, { before: () => writeFileSync(join(bundle, 'move.voided.json'), '{}'), after: () => rmSync(join(bundle, 'move.voided.json')) });
    mkdirSync(join(m.home, '.local', 'state', 'clo-qq', 'moves'), { recursive: true });
    await attempt('used', /已经被接手过一次/, { before: () => writeFileSync(m.regFile(id), JSON.stringify({ bundleId: id, root: '/elsewhere', at: 'x' })), after: () => rmSync(m.regFile(id)) });
    await attempt('not fresh', /只往刚解开的发布目录里放/, { before: () => writeFileSync(join(next, 'config.json'), '{}'), after: () => rmSync(join(next, 'config.json')) });
    await attempt('unit active', /服务没有停着（active）/, { before: () => m.unitState('active'), after: () => m.unitState('inactive') });
    // The exporter is not locked (all three copies taken away, then put back).
    const lockText = readFileSync(join(old, MOVED_OUT_FILE), 'utf8');
    const cfgText = readFileSync(join(old, 'config.json'), 'utf8');
    await attempt('exporter unlocked', /没有锁住/, {
      before: () => {
        rmSync(join(old, MOVED_OUT_FILE));
        m.db(old, (store) => store.delControl(MOVED_OUT_CONTROL));
        const c = JSON.parse(cfgText);
        delete c.movedOut;
        writeFileSync(join(old, 'config.json'), JSON.stringify(c));
      },
      after: () => {
        writeFileSync(join(old, MOVED_OUT_FILE), lockText);
        m.db(old, (store) => store.setControl(MOVED_OUT_CONTROL, lockText.trim(), 'test'));
        writeFileSync(join(old, 'config.json'), cfgText);
      },
    });
    return m.cli(root, argv);
  };
  const r = await m.cli(old, ['upgrade']);
  assert.deepEqual(tried, ['token', 'voided', 'used', 'not fresh', 'unit active', 'exporter unlocked']);
  assert.equal(r.code, 0, `positive control: the untouched bundle is adopted\n${r.out}\n${r.err}`);
  assert.equal(m.unitRoot(), next);

  // Recipients that differ without the exporter having carried the confirmations: the adopter's own comparison refuses
  // even when the preflight answer it gave earlier said otherwise (here: edited between the two steps).
  const m2 = machine('adoptrc');
  const old2 = await oldRoot(m2);
  const eff = effOf(old2);
  eff.models.primary.id = 'anthropic/claude-something-older';
  writeFileSync(join(old2, '.runtime', 'clo', 'effective.json'), `${JSON.stringify(eff, null, 2)}\n`);
  m2.peer = async (root, argv) => {
    const res = await m2.cli(root, argv);
    if (argv[1] === 'preflight') {
      const f = join(argv[3], 'preflight.result.json');
      const answer = readJson(f);
      assert.equal(answer.recipientsChanged, true, 'positive control: the new version saw the change');
      writeFileSync(f, JSON.stringify({ ...answer, recipientsChanged: false }));
    }
    return res;
  };
  const r2 = await m2.cli(old2, ['upgrade']);
  assert.equal(r2.code, UPGRADE_EXIT.undone, `${r2.out}\n${r2.err}`);
  assert.match(r2.err, /没有带模型变更的确认，没有接手/);
  assert.equal(movedOutAtRoot(old2).latched, false);
  assert.equal(existsSync(m2.rootOf('v1.1.0')), false);
  assert.equal(m2.unitState(), 'active');

  // The install's record of its chat provider and config.json disagree (the search provider is in another test).
  const m3 = machine('adoptpr');
  const old3 = await oldRoot(m3);
  m3.db(old3, (store) => store.setControl(ACTIVE_PROVIDER_CONTROL, 'anthropic|another', 'test'));
  const r3 = await m3.cli(old3, ['upgrade']);
  assert.equal(r3.code, UPGRADE_EXIT.preflight, `${r3.out}\n${r3.err}`);
  assert.match(r3.err, /在用的模型接口和这套安装记录的不一样/);
  assert.deepEqual(stops(m3), []);
});

test('doctor fails in the new directory after it adopted: exit 26, the service is not started, and the old directory cannot take the state back', { skip: LINUX_ONLY }, async () => {
  const m = machine('doc26');
  const old = await oldRoot(m, { live: true });
  const next = m.rootOf('v1.1.0');
  m.peer = (root, argv) => {
    // Between the preflight and the adopt: a .env others can read, which the real doctor refuses.
    if (argv[1] === 'adopt') chmodSync(join(next, '.env'), 0o644);
    return m.cli(root, argv);
  };
  const r = await m.cli(old, ['upgrade']);
  assert.equal(r.code, UPGRADE_EXIT.pending, `${r.out}\n${r.err}`);
  assert.match(r.err, /doctor 没有通过，服务没有启动/);
  const sys = m.log('systemctl');
  assert.ok(sys.includes('--user stop clo-qq.service'), 'positive control: the switch happened');
  assert.ok(!sys.some((l) => / (start|enable) /.test(l)), 'nothing was started or enabled');
  assert.equal(m.unitRoot(), old, 'the unit still names the old directory');
  assert.equal(JSON.parse(m.db(next, (s) => s.getControl(PENDING_CONTROL))).step, 'adopted');
  const id = journalOf(old).id;
  assert.equal(journalOf(old).phase, 'done');
  // The old directory's --abort: the registry says the adopt finished.
  const ab = await m.cli(old, ['upgrade', '--abort']);
  assert.equal(ab.code, 1);
  // With the journal still open (the exporter died before it wrote "done") the registry is what stops it.
  const jf = join(old, '.runtime', 'clo', 'upgrade.json');
  const done = readFileSync(jf, 'utf8');
  writeFileSync(jf, JSON.stringify({ ...JSON.parse(done), phase: 'handed' }));
  const ab2 = await m.cli(old, ['upgrade', '--abort']);
  assert.equal(ab2.code, 1);
  assert.match(ab2.err, /已经接手完了/);
  assert.match(ab2.err, /运行 bin\/clo upgrade --rollback/);
  assert.equal(existsSync(join(next, '.runtime', 'clo', 'clo.db')), true, 'the directory that holds the state is still there');
  assert.equal(movedOutAtRoot(old).latched, true);
  // The owner fixes the file and continues: the bot starts, and the registry being lost on the way changes nothing
  // (the adopter's own rows say it went on).
  chmodSync(join(next, '.env'), 0o600);
  m.bot.ready = false;
  const realSleep = m.hooks.sleep;
  m.hooks.sleep = async () => {
    m.unitState('failed');
  };
  const c1 = await m.cli(next, ['upgrade', '--continue']);
  assert.equal(c1.code, UPGRADE_EXIT.pending, `${c1.out}\n${c1.err}`);
  assert.equal(JSON.parse(m.db(next, (s) => s.getControl(PENDING_CONTROL))).step, 'started');
  rmSync(m.regFile(id));
  m.unitState('inactive');
  const ab3 = await m.cli(old, ['upgrade', '--abort']);
  assert.equal(ab3.code, 1);
  assert.match(ab3.err, /已经接手并且往下做了/);
  assert.equal(existsSync(join(next, '.runtime', 'clo', 'clo.db')), true);
  assert.equal(movedOutAtRoot(old).latched, true);
  // --continue still knows the adopt was committed: the exporter's journal says done.
  writeFileSync(jf, done);
  m.bot.ready = true;
  m.hooks.sleep = realSleep;
  const c2 = await m.cli(next, ['upgrade', '--continue']);
  assert.equal(c2.code, 0, `${c2.out}\n${c2.err}`);
  assert.equal(cfgOf(next).mode, 'live');
});

test('a rollback that stopped before its very last step (the lock file of the previous directory): --continue there finishes it', { skip: LINUX_ONLY }, async () => {
  const m = machine('rblock');
  const old = await oldRoot(m, { live: true });
  const up = await m.cli(old, ['upgrade']);
  assert.equal(up.code, 0, `${up.out}\n${up.err}`);
  const next = m.rootOf('v1.1.0');
  const upId = movedOutAtRoot(old).bundleId;
  const upJournal = readFileSync(join(old, '.runtime', 'clo', 'upgrade.json'), 'utf8');
  m.db(next, (store) => store.delControl('heartbeat_at'));
  // The rollback lands in the previous directory; the bot does not connect, so its adopt stays pending (exit 26).
  m.bot.ready = false;
  const realSleep = m.hooks.sleep;
  m.hooks.sleep = async () => {
    m.unitState('failed');
  };
  const rb = await m.cli(next, ['upgrade', '--rollback']);
  assert.equal(rb.code, UPGRADE_EXIT.pending, `${rb.out}\n${rb.err}`);
  const pending = JSON.parse(m.db(old, (s) => s.getControl(PENDING_CONTROL)));
  assert.equal(pending.direction, 'rollback');
  assert.equal(pending.expectLockId, upId, 'the row names the lock this directory held');
  assert.equal(movedOutAtRoot(old).latched, false, 'positive control: the complete rollback removed the lock file');
  // What a kill (or a failed unlink) between the "done" mark and that removal leaves: the lock file, and maybe the
  // record of the earlier upgrade. Constructed here; the registry and the rows are the real ones.
  const lockText = movedOutText(upId, new Date().toISOString());
  for (const withJournal of [true, false]) {
    m.unitState('inactive');
    writeFileSync(join(old, MOVED_OUT_FILE), lockText);
    if (withJournal) writeFileSync(join(old, '.runtime', 'clo', 'upgrade.json'), upJournal);
    assert.equal(movedOutAtRoot(old).latched, true);
    assert.equal(movedOutAtRoot(next).latched, true, 'both directories are locked: nothing can connect');
    const st = await m.cli(old, ['upgrade', '--status']);
    assert.match(st.out, /只差最后一步：它自己的迁出锁文件还没删/);
    assert.match(st.out, /在这里 bin\/clo upgrade --continue/);
    assert.doesNotMatch(st.out, /已经由 clo upgrade 交给/, 'not described as handed over');
    // Nor by --rollback typed here: the state is here, and the newer directory is not where to go.
    const rbHere = await m.cli(old, ['upgrade', '--rollback']);
    assert.equal(rbHere.code, 1);
    assert.doesNotMatch(rbHere.err, /交给了/, `withJournal=${withJournal}`);
    assert.match(rbHere.err, /先看 bin\/clo upgrade --status/);
    assert.equal(movedOutAtRoot(old).latched, true, 'nothing changed');
    const abN = await m.cli(next, ['upgrade', '--abort']);
    assert.equal(abN.code, 1, 'the newer directory cannot take it back');
    // Only that file with that id: another lock is not this command's to remove.
    writeFileSync(join(old, MOVED_OUT_FILE), movedOutText('cd'.repeat(8), new Date().toISOString()));
    const other = await m.cli(old, ['upgrade', '--continue']);
    assert.equal(other.code, 1);
    assert.equal(existsSync(join(old, MOVED_OUT_FILE)), true);
    writeFileSync(join(old, MOVED_OUT_FILE), lockText);
    m.db(old, (store) => store.setControl(MOVED_OUT_CONTROL, lockText.trim(), 'test'));
    const three = await m.cli(old, ['upgrade', '--continue']);
    assert.equal(three.code, 1, 'nor when the database copy of the lock is there too');
    m.db(old, (store) => store.delControl(MOVED_OUT_CONTROL));

    const c = await m.cli(old, ['upgrade', '--continue']);
    assert.equal(c.code, UPGRADE_EXIT.pending, `still no READY, but past the lock\n${c.out}\n${c.err}`);
    assert.match(c.out, /上次回滚在最后一步中断了/);
    assert.equal(movedOutAtRoot(old).latched, false);
    assert.equal(existsSync(join(old, '.runtime', 'clo', 'upgrade.json')), false);
  }
  m.bot.ready = true;
  m.hooks.sleep = realSleep;
  const fin = await m.cli(old, ['upgrade', '--continue']);
  assert.equal(fin.code, 0, `${fin.out}\n${fin.err}`);
  assert.equal(m.unitRoot(), old);
  assert.equal(cfgOf(old).mode, 'live');
  assert.equal(movedOutAtRoot(next).latched, true);
});

test('a clo mode the owner runs after the switch is the later word: --continue does not put live back', { skip: LINUX_ONLY }, async () => {
  const m = machine('modeword');
  const old = await oldRoot(m, { live: true });
  const next = m.rootOf('v1.1.0');
  m.bot.ready = false;
  const realSleep = m.hooks.sleep;
  m.hooks.sleep = async () => {
    m.unitState('failed');
  };
  const r = await m.cli(old, ['upgrade']);
  assert.equal(r.code, UPGRADE_EXIT.pending, `${r.out}\n${r.err}`);
  assert.equal(JSON.parse(m.db(next, (s) => s.getControl(PENDING_CONTROL))).priorMode, 'live', 'positive control: --continue would restore live');
  // The owner sorts it out by hand: the bot connects, identity, live; later, dry-run.
  m.unitState('active');
  m.markReady(next);
  const ack = await m.cli(next, ['ack', 'identity']);
  assert.equal(ack.code, 0, ack.err);
  const live = await m.cli(next, ['mode', 'live']);
  assert.equal(live.code, 0, `${live.out}${live.err}`);
  assert.match(live.out, /模式以你这次定的为准/);
  assert.equal(effOf(next).mode, 'live');
  const stLive = await m.cli(next, ['upgrade', '--status']);
  assert.match(stLive.out, /现在的模式是 live，机器人身份已确认/);
  assert.doesNotMatch(stLive.out, /模式是 dry-run，身份确认还没恢复/);
  const dry = await m.cli(next, ['mode', 'dry-run']);
  assert.equal(dry.code, 0, dry.err);
  assert.equal(effOf(next).mode, 'dry-run');
  const row = JSON.parse(m.db(next, (s) => s.getControl(PENDING_CONTROL)));
  assert.deepEqual([row.priorMode, row.modeDecided], ['dry-run', true]);
  // Another upgrade is refused until this one is finished; finishing it leaves the mode alone.
  const fwd = await m.cli(next, ['upgrade', '--version', 'v1.2.0']);
  assert.equal(fwd.code, 1);
  m.bot.ready = true;
  m.hooks.sleep = realSleep;
  const c = await m.cli(next, ['upgrade', '--continue']);
  assert.equal(c.code, 0, `${c.out}\n${c.err}`);
  assert.equal(cfgOf(next).mode, 'dry-run');
  assert.equal(effOf(next).mode, 'dry-run');
  assert.match(c.out, /模式：dry-run（切换之后你自己用 clo mode 定过，这里没有改）/);
  assert.doesNotMatch(c.out, /模式：live/);
  assert.equal(m.db(next, (s) => s.getControl(PENDING_CONTROL)), null);
});

// Live before, D3 gone by a hand edit: what the new directory's live check would refuse on. The owner's terminal is
// the hooks' isTTY and readLine (the peer's own terminal in a real run).
async function liveWithoutD3(m) {
  const old = await oldRoot(m, { live: true });
  const cfg = cfgOf(old);
  // No D3: no record for the set either (acks.d3 is that record).
  cfg.acks.d3 = '';
  delete cfg.acks.d3Records;
  writeFileSync(join(old, 'config.json'), `${JSON.stringify(cfg, null, 2)}\n`);
  return old;
}

test('D3 missing at a terminal: the upgrade shows the §4.2 points, records the typed decision after a y, and live comes back', { skip: LINUX_ONLY }, async () => {
  const m = machine('d3tty');
  const old = await liveWithoutD3(m);
  const term = fakeTerminal(['升级后重新决定', 'y']);
  Object.assign(m.hooks, { isTTY: true, readLine: term.readLine });
  const r = await m.cli(old, ['upgrade']);
  assert.equal(r.code, UPGRADE_EXIT.ok, `${r.out}\n${r.err}`);
  const next = m.rootOf('v1.1.0');
  assert.equal(term.asked, 2);
  assert.match(r.out, /§4\.2/);
  assert.equal(cfgOf(next).acks.d3, '升级后重新决定');
  assert.equal(cfgOf(next).mode, 'live');
  assert.equal(effOf(next).mode, 'live');
  assert.match(r.out, /模式：live（和之前一样/);
});

test('D3 missing with no terminal: nothing is asked and live is not restored, d3 named (the same case as above, control)', { skip: LINUX_ONLY }, async () => {
  const m = machine('d3notty');
  const old = await liveWithoutD3(m);
  const term = fakeTerminal(['should not be read', 'y']);
  Object.assign(m.hooks, { isTTY: false, readLine: term.readLine });
  const r = await m.cli(old, ['upgrade']);
  assert.equal(r.code, UPGRADE_EXIT.dryRun, `${r.out}\n${r.err}`);
  assert.equal(term.asked, 0);
  assert.doesNotMatch(r.out, /请输入你的决定/);
  assert.match(r.out, /d3：/);
  const next = m.rootOf('v1.1.0');
  assert.equal(cfgOf(next).acks.d3, '');
  assert.equal(cfgOf(next).mode, 'dry-run');
});

test('D3 at a terminal after a change of recipients: recorded, but the mode stays dry-run and the notices stay cleared', { skip: LINUX_ONLY }, async () => {
  const m = machine('d3recip');
  const old = await oldRoot(m, { live: true });
  const eff = effOf(old);
  eff.models.primary.id = 'anthropic/claude-something-older';
  writeFileSync(join(old, '.runtime', 'clo', 'effective.json'), `${JSON.stringify(eff, null, 2)}\n`);
  dropD3Records(old);
  const term = fakeTerminal(['换了模型，已报告平台', 'y']);
  Object.assign(m.hooks, { isTTY: true, readLine: term.readLine });
  const r = await m.cli(old, ['upgrade', '--confirm-model-change', '--qq-platform-notified']);
  assert.equal(r.code, UPGRADE_EXIT.dryRun, `${r.out}\n${r.err}`);
  const next = m.rootOf('v1.1.0');
  assert.equal(cfgOf(next).acks.d3, '换了模型，已报告平台');
  assert.equal(cfgOf(next).mode, 'dry-run');
  assert.equal(cfgOf(next).qq.groups[GROUP_ID].noticeGiven, false);
  assert.match(r.out, /D3 已按你刚才输入的重新记录/);
});

test('D3 per recipient set: after a change of recipients to a set with its own earlier record, that record applies and nothing is asked (control: the old set is saved)', { skip: LINUX_ONLY }, async () => {
  const m = machine('d3back');
  const old = await oldRoot(m, { live: true });
  const eff = effOf(old);
  const renderedNow = d3SetOf(recipientsOf(eff));
  eff.models.primary.id = 'anthropic/claude-something-older';
  writeFileSync(join(old, '.runtime', 'clo', 'effective.json'), `${JSON.stringify(eff, null, 2)}\n`);
  // The D3 in use is the record of the older set, which ran; the set this version renders has its own record from before.
  const c = cfgOf(old);
  c.acks.d3 = 'for the older set';
  c.acks.d3Records = [
    { set: d3SetOf(recipientsOf(eff)), text: 'for the older set', at: '2026-12-01T00:00:00.000Z' },
    { set: renderedNow, text: 'for the set rendered now', at: '2026-12-01T00:00:00.000Z' },
  ];
  writeFileSync(join(old, 'config.json'), `${JSON.stringify(c, null, 2)}\n`);
  const term = fakeTerminal(['never read', 'y']);
  Object.assign(m.hooks, { isTTY: true, readLine: term.readLine });
  const r = await m.cli(old, ['upgrade', '--confirm-model-change', '--qq-platform-notified']);
  assert.equal(r.code, UPGRADE_EXIT.dryRun, `${r.out}\n${r.err}`);
  const next = cfgOf(m.rootOf('v1.1.0'));
  assert.equal(next.acks.d3, 'for the set rendered now');
  assert.equal(term.asked, 0, 'no question');
  assert.doesNotMatch(r.out, /请输入你的决定/);
  assert.match(r.out, /D3 用的是新组合以前的记录/);
  assert.deepEqual(next.acks.d3Records.map((x) => x.text).sort(), ['for the older set', 'for the set rendered now']);
  assert.equal(next.qq.groups[GROUP_ID].noticeGiven, false, 'notices are cleared all the same');
  assert.equal(next.mode, 'dry-run');
});

test('--continue at a terminal asks for a missing D3 too, and then restores live', { skip: LINUX_ONLY }, async () => {
  const m = machine('d3cont');
  const old = await liveWithoutD3(m);
  const next = m.rootOf('v1.1.0');
  m.bot.ready = false;
  const realSleep = m.hooks.sleep;
  m.hooks.sleep = async () => {
    m.unitState('failed');
  };
  const first = fakeTerminal(['too early', 'y']);
  Object.assign(m.hooks, { isTTY: true, readLine: first.readLine });
  const r = await m.cli(old, ['upgrade']);
  assert.equal(r.code, UPGRADE_EXIT.pending, `${r.out}\n${r.err}`);
  assert.equal(first.asked, 0, 'not asked before the bot is back');
  m.bot.ready = true;
  m.hooks.sleep = realSleep;
  const term = fakeTerminal(['收尾时记录', 'y']);
  m.hooks.readLine = term.readLine;
  const c = await m.cli(next, ['upgrade', '--continue']);
  assert.equal(c.code, 0, `${c.out}\n${c.err}`);
  assert.equal(term.asked, 2);
  assert.equal(cfgOf(next).acks.d3, '收尾时记录');
  assert.equal(effOf(next).mode, 'live');
});
