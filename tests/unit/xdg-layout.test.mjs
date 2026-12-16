// Server layout 2 (docs/server-layout.md sections 2, 6, 7, 9 and 9b): how the layout is detected, every path field in both
// layouts, the "not current" refusal and its one exception, versions.lock.json in the configuration directory, the unit
// text and its comparisons, and what status and doctor show. The commands run through the real launcher of a release
// copied from the working tree under a temp HOME (_xdg-helper.mjs), in the console's real mode, with a stub systemctl.
// Offline only: no installer, no npm, no systemd, no bot, no request; nothing of layout 2 has run on a real server.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, renameSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { digestOf, inspectGateway, processInfo } from '../../src/cli/lifecycle.mjs';
import { after, test } from 'node:test';
import { ensureInstallLock, MODEL_LOCK_KEYS, readSearchLock, readVersionsLock, releaseOwnedLock, writeSearchLock } from '../../src/cli/common.mjs';
import { isXdgLayout, mayRunWhenNotCurrent } from '../../src/cli/layout.mjs';
import { NO_RESTART_EXITS, RUN_EXIT } from '../../src/cli/run.mjs';
import { alertServiceText, UNIT_MARKER, unitRootOf, unitText } from '../../src/cli/service.mjs';
import { handBookOf } from '../../src/bot/services.mjs';
import { checkMovedOut } from '../../src/clo-plugin/lib/channels/qq/startup.js';
import { BASE_MARKER, BASE_MARKER_TEXT, ConfigError, notCurrentRefusal, resolvePaths, shownPath, shownRuntime, xdgDirsOf, xdgHomesElsewhere } from '../../src/clo-plugin/lib/core/config.js';
import { MOVED_OUT_FILE, movedOutAt, movedOutText } from '../../src/clo-plugin/lib/core/moved.js';
import { openStore } from '../../src/clo-plugin/lib/core/store.js';
import { APP_ID, FAKE_KEY, FAKE_SECRET, NODE, ROOT } from './_cli-helper.mjs';
import { AS as XDG_AS, bareTree, makeXdgInstall, sha256Of, XDG_LINUX_ONLY } from './_xdg-helper.mjs';
import { spawn, spawnSync } from 'node:child_process';

// Everywhere but Linux: the xdg layout is the server layout, and these run bash, symlinks and mode bits.
const LINUX_ONLY = XDG_LINUX_ONLY;
const cleanups = [];
after(() => cleanups.forEach((fn) => fn()));
const bare = (label, opts) => {
  const t = bareTree(label, opts);
  cleanups.push(t.cleanup);
  return t;
};
const install = (label, opts) => {
  const x = makeXdgInstall(label, opts);
  cleanups.push(x.cleanup);
  return x;
};
const BUNDLE = '0123456789abcdef';
const NODE_REAL = realpathSync(process.execPath);

// ---- detection (design section 10: xdg, plain, a marked base at another location, releases/ without the marker) ----

test('layout detection: a release under the marked base at HOME/.local/share/clo-qq is xdg; the working tree is plain', { skip: LINUX_ONLY }, () => {
  const t = bare('xdg');
  const p = resolvePaths({ HOME: t.home }, { repoRoot: t.repoRoot });
  assert.equal(p.layoutKind, 'xdg');
  assert.equal(isXdgLayout({ paths: p }), true);
  // The working tree itself, with the same HOME: plain, everything at its own root.
  const plain = resolvePaths({ HOME: t.home });
  assert.equal(plain.layoutKind, 'plain');
  assert.equal(plain.root, ROOT);
  assert.equal(isXdgLayout({ paths: plain }), false);
});

test('layout detection: a release under releases/ without the marker is plain, rooted at itself', { skip: LINUX_ONLY }, () => {
  const t = bare('nomarker', { marker: null });
  const p = resolvePaths({ HOME: t.home }, { repoRoot: t.repoRoot });
  assert.equal(p.layoutKind, 'plain');
  assert.equal(p.root, t.repoRoot);
  assert.equal(p.configJson, join(t.repoRoot, 'config.json'));
  assert.equal(p.db, join(t.repoRoot, '.runtime', 'clo', 'clo.db'));
  // Control: the same tree with the marker is xdg.
  writeFileSync(join(t.base, BASE_MARKER), BASE_MARKER_TEXT);
  assert.equal(resolvePaths({ HOME: t.home }, { repoRoot: t.repoRoot }).layoutKind, 'xdg');
  // The parent directory must be called releases: a marked base with the release elsewhere under it is plain.
  const other = bare('othername', { releasesName: 'versions' });
  assert.equal(resolvePaths({ HOME: other.home }, { repoRoot: other.repoRoot }).layoutKind, 'plain');
});

test('layout detection: a marked base at another location is refused, and so is one with no HOME or a marker that does not read', { skip: LINUX_ONLY }, () => {
  // A copied tree: the marker is there, the base is not this HOME's.
  const copied = bare('copied', { parent: ['srv', 'clo-qq'] });
  assert.throws(() => resolvePaths({ HOME: copied.home }, { repoRoot: copied.repoRoot }), (e) => e instanceof ConfigError && /不在 ~\/\.local\/share\/clo-qq 里/.test(e.message));
  // The right tree under another user's HOME.
  const t = bare('otherhome');
  assert.throws(() => resolvePaths({ HOME: join(t.tmp, 'someone-else') }, { repoRoot: t.repoRoot }), ConfigError);
  assert.throws(() => resolvePaths({}, { repoRoot: t.repoRoot }), (e) => e instanceof ConfigError && /没有 HOME/.test(e.message));
  // Control: the same tree with its own HOME resolves.
  assert.equal(resolvePaths({ HOME: t.home }, { repoRoot: t.repoRoot }).layoutKind, 'xdg');
  // No message carries the home directory.
  for (const env of [{ HOME: join(t.tmp, 'someone-else') }, {}]) {
    try {
      resolvePaths(env, { repoRoot: t.repoRoot });
      assert.fail('refused');
    } catch (e) {
      assert.ok(!e.message.includes(t.tmp), e.message);
    }
  }
  // A marker that exists and is not this layout's is refused, never read as "plain".
  for (const marker of ['not json', '{"layout":"other","v":1}\n', '{"layout":"xdg","v":2}\n', '']) {
    const bad = bare('badmarker', { marker });
    assert.throws(() => resolvePaths({ HOME: bad.home }, { repoRoot: bad.repoRoot }), (e) => e instanceof ConfigError && /clo-base\.json/.test(e.message), JSON.stringify(marker));
  }
});

test('layout detection: HOME reached through a symlink is the same base', { skip: LINUX_ONLY }, () => {
  const t = bare('linkhome');
  const alias = join(t.tmp, 'home-alias');
  symlinkSync(t.home, alias);
  const p = resolvePaths({ HOME: alias }, { repoRoot: t.repoRoot });
  assert.equal(p.layoutKind, 'xdg');
  assert.equal(p.base, t.base, 'the base is the program\'s own real location');
  assert.equal(p.configDir, join(alias, '.config', 'clo-qq'));
});

test('nothing in the environment says where the data is: XDG_*_HOME are not read, and CLO_TEST_ROOT only ever selects the plain layout', { skip: LINUX_ONLY }, () => {
  const t = bare('env');
  const elsewhere = join(t.tmp, 'elsewhere');
  const plainEnv = { HOME: t.home };
  const loud = { HOME: t.home, XDG_DATA_HOME: join(elsewhere, 'data'), XDG_CONFIG_HOME: join(elsewhere, 'config'), XDG_STATE_HOME: join(elsewhere, 'state') };
  assert.deepEqual(resolvePaths(loud, { repoRoot: t.repoRoot }), resolvePaths(plainEnv, { repoRoot: t.repoRoot }));
  for (const v of Object.values(resolvePaths(loud, { repoRoot: t.repoRoot }))) assert.ok(typeof v !== 'string' || !v.startsWith(elsewhere), String(v));
  // The same in the plain layout.
  assert.deepEqual(resolvePaths(loud), resolvePaths(plainEnv));
  // CLO_TEST_ROOT: plain at that root, even for a release in a marked base (the launcher drops the variable anyway).
  const testRoot = join(t.tmp, 'test root');
  const p = resolvePaths({ HOME: t.home, CLO_TEST_ROOT: testRoot }, { repoRoot: t.repoRoot });
  assert.equal(p.layoutKind, 'plain');
  assert.equal(p.root, testRoot);
  assert.equal(p.envFile, join(testRoot, '.env'));
  assert.equal(p.base, null);

  assert.deepEqual(xdgHomesElsewhere(loud), ['XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_STATE_HOME']);
  assert.deepEqual(xdgHomesElsewhere({ HOME: t.home, XDG_STATE_HOME: join(elsewhere, 'state') }), ['XDG_STATE_HOME']);
  // The default values, spelled out, are not "elsewhere".
  assert.deepEqual(xdgHomesElsewhere({ HOME: t.home, XDG_DATA_HOME: join(t.home, '.local', 'share'), XDG_CONFIG_HOME: join(t.home, '.config'), XDG_STATE_HOME: `${join(t.home, '.local', 'state')}/` }), []);
  assert.deepEqual(xdgHomesElsewhere(plainEnv), []);
});

// ---- every path field ----

test('every path field in the xdg layout: program in the release, configuration and state in their own directories, nothing under one root', { skip: LINUX_ONLY }, () => {
  const t = bare('fields');
  const p = resolvePaths({ HOME: t.home }, { repoRoot: t.repoRoot });
  const config = join(t.home, '.config', 'clo-qq');
  const state = join(t.home, '.local', 'state', 'clo-qq');
  const runtime = join(state, 'runtime');
  assert.deepEqual(p, {
    layoutKind: 'xdg',
    repoRoot: t.repoRoot,
    root: null,
    base: t.base,
    configDir: config,
    stateDir: state,
    unitRoot: join(t.base, 'current'),
    runtime,
    configJson: join(config, 'config.json'),
    envFile: join(config, '.env'),
    versionsLock: join(config, 'versions.lock.json'),
    localRulesFile: join(config, 'rules.local.json'),
    movedOutFile: join(state, MOVED_OUT_FILE),
    legacyStateDir: join(runtime, 'state'),
    home: join(runtime, 'home'),
    gatewayCwd: join(runtime, 'gateway-cwd'),
    cloDir: join(runtime, 'clo'),
    effectiveJson: join(runtime, 'clo', 'effective.json'),
    db: join(runtime, 'clo', 'clo.db'),
    logsDir: join(runtime, 'logs'),
    eventLog: join(runtime, 'logs', 'events.jsonl'),
    gatewayLog: join(runtime, 'logs', 'gateway.log'),
    pidFile: join(runtime, 'pids', 'gateway.json'),
    systemPromptFile: join(runtime, 'clo', 'system-prompt.md'),
  });
  assert.deepEqual(xdgDirsOf(t.home), { base: t.base, configDir: config, stateDir: state });
  // Nothing but the program's own location and the unit root is inside the program base.
  for (const [k, v] of Object.entries(p)) {
    if (typeof v !== 'string' || ['repoRoot', 'base', 'unitRoot', 'layoutKind'].includes(k)) continue;
    assert.ok(!v.startsWith(`${t.base}/`), `${k} is inside the program base`);
  }
});

test('every path field in the plain layout: one root, as before, with the new fields naming that root', () => {
  const root = join(tmpdir(), 'clo-plain-fields', 'a b');
  const p = resolvePaths({ CLO_TEST_ROOT: root });
  const runtime = join(root, '.runtime');
  assert.deepEqual(p, {
    layoutKind: 'plain',
    repoRoot: ROOT,
    root,
    base: null,
    configDir: root,
    stateDir: root,
    unitRoot: root,
    runtime,
    configJson: join(root, 'config.json'),
    envFile: join(root, '.env'),
    versionsLock: join(root, 'versions.lock.json'),
    localRulesFile: join(root, 'rules.local.json'),
    movedOutFile: join(root, MOVED_OUT_FILE),
    legacyStateDir: join(runtime, 'state'),
    home: join(runtime, 'home'),
    gatewayCwd: join(runtime, 'gateway-cwd'),
    cloDir: join(runtime, 'clo'),
    effectiveJson: join(runtime, 'clo', 'effective.json'),
    db: join(runtime, 'clo', 'clo.db'),
    logsDir: join(runtime, 'logs'),
    eventLog: join(runtime, 'logs', 'events.jsonl'),
    gatewayLog: join(runtime, 'logs', 'gateway.log'),
    pidFile: join(runtime, 'pids', 'gateway.json'),
    systemPromptFile: join(runtime, 'clo', 'system-prompt.md'),
  });
});

test('shownPath: relative to the root in the plain layout, under ~ in the xdg layout, never the home directory', { skip: LINUX_ONLY }, () => {
  const t = bare('shown');
  const x = resolvePaths({ HOME: t.home }, { repoRoot: t.repoRoot });
  assert.equal(shownPath(x, x.envFile), '~/.config/clo-qq/.env');
  assert.equal(shownPath(x, x.db), '~/.local/state/clo-qq/runtime/clo/clo.db');
  assert.equal(shownPath(x, x.runtime), '~/.local/state/clo-qq/runtime');
  assert.equal(shownRuntime(x), '~/.local/state/clo-qq/runtime');
  assert.equal(shownPath(x, x.configDir), '~/.config/clo-qq');
  assert.equal(shownPath(x, join(x.repoRoot, 'bin', 'clo')), '~/.local/share/clo-qq/releases/clo-server-v9.9.1/bin/clo');
  assert.equal(shownPath(x, join(t.tmp, 'outside', 'secret-name.txt')), 'secret-name.txt', 'a file outside the three locations is named by its last part only');
  for (const f of Object.values(x)) {
    if (typeof f === 'string' && f.startsWith('/')) assert.ok(!shownPath(x, f).includes(t.tmp), f);
  }
  const plain = resolvePaths({ CLO_TEST_ROOT: join(t.tmp, 'root') });
  assert.equal(shownPath(plain, plain.envFile), '.env');
  assert.equal(shownPath(plain, plain.db), join('.runtime', 'clo', 'clo.db'));
  assert.equal(shownPath(plain, plain.root), '.');
  assert.equal(shownRuntime(plain), '.runtime');
});

// ---- the release that is not current ----

test('notCurrentRefusal: only the release current points to passes; a missing or dangling link refuses; the plain layout is never asked', { skip: LINUX_ONLY }, () => {
  const t = bare('guard');
  const other = join(t.base, 'releases', 'clo-server-v9.9.2');
  mkdirSync(other);
  const here = resolvePaths({ HOME: t.home }, { repoRoot: t.repoRoot });
  const there = resolvePaths({ HOME: t.home }, { repoRoot: other });
  // No current at all (an install that did not finish).
  assert.match(notCurrentRefusal(here), /current 不存在或指向的目录不在了/);
  symlinkSync(join('releases', 'clo-server-v9.9.1'), join(t.base, 'current'));
  assert.equal(notCurrentRefusal(here), null, 'positive control: the current release runs');
  const refusal = notCurrentRefusal(there);
  assert.match(refusal, /不是在用的版本/);
  assert.match(refusal, /~\/\.local\/bin\/clo/, 'it names the command to use');
  assert.ok(!refusal.includes(t.tmp), 'no machine path');
  // Flipped: the roles swap.
  rmSync(join(t.base, 'current'));
  symlinkSync(join('releases', 'clo-server-v9.9.2'), join(t.base, 'current'));
  assert.equal(notCurrentRefusal(there), null);
  assert.match(notCurrentRefusal(here), /不是在用的版本/);
  // Dangling.
  rmSync(join(t.base, 'current'));
  symlinkSync(join('releases', 'gone'), join(t.base, 'current'));
  assert.match(notCurrentRefusal(there), /current 不存在或指向的目录不在了/);
  // The plain layout has no current.
  assert.equal(notCurrentRefusal(resolvePaths({ CLO_TEST_ROOT: join(t.tmp, 'plain') })), null);
});

test('the one exception: only `upgrade preflight` may run from a release that is not current', () => {
  assert.equal(mayRunWhenNotCurrent(['upgrade', 'preflight', '--id', 'x']), true);
  for (const argv of [['upgrade'], ['upgrade', '--rollback'], ['upgrade', 'finish'], ['upgrade', '--status'], ['preflight'], ['status'], ['run'], ['start'], ['move', 'preflight'], ['upgrade', '--x', 'preflight'], []]) {
    assert.equal(mayRunWhenNotCurrent(argv), false, argv.join(' '));
  }
});

test('the console: a release current does not point to refuses every command with 78 and names ~/.local/bin/clo; the current one runs, by either way in', { timeout: 300000, skip: LINUX_ONLY }, () => {
  const x = install('console');
  x.writeConfig(x.templateConfig());
  x.writeEnv();
  x.addRelease('v9.9.2');

  // Positive controls: the current release, through ~/.local/bin/clo, through current, and by its own path.
  for (const via of ['link', 'current', 'release']) {
    const ok = x.clo(['status'], { via });
    assert.equal(ok.code, 0, `${via}: ${ok.text}`);
    assert.match(ok.out, /在用的版本 clo-server-v9\.9\.1/, via);
  }
  const before = readdirSync(x.stateDir).sort();
  for (const argv of [['status'], ['apply'], ['doctor'], ['start'], ['stop'], ['run'], ['install'], ['uninstall'], ['mode', 'dry-run'], ['setup'], ['move', 'show'], ['upgrade'], ['upgrade', '--rollback'], ['upgrade', 'finish']]) {
    const r = x.clo(argv, { via: 'release', version: 'v9.9.2' });
    assert.equal(r.code, RUN_EXIT.refusedStart, `${argv.join(' ')}: ${r.text}`);
    assert.match(r.err, /不是在用的版本/, argv.join(' '));
    assert.match(r.err, /~\/\.local\/bin\/clo/, argv.join(' '));
    assert.equal(r.out, '', `${argv.join(' ')} printed nothing else`);
    assert.ok(!r.text.includes(x.tmp), 'no machine path in the refusal');
  }
  assert.deepEqual(readdirSync(x.stateDir).sort(), before, 'a refused command wrote nothing into the state directory');
  assert.equal(existsSync(x.unitFile), false, 'and no unit');
  assert.equal(NO_RESTART_EXITS.includes(RUN_EXIT.refusedStart), true, 'systemd never restarts on this code');

  // The exception hook: `upgrade preflight` gets past the guard (and is then refused for want of a running upgrade).
  const pre = x.clo(['upgrade', 'preflight', '--id', 'abc'], { via: 'release', version: 'v9.9.2' });
  assert.notEqual(pre.code, RUN_EXIT.refusedStart, pre.text);
  assert.doesNotMatch(pre.err, /不是在用的版本/);
  assert.match(pre.err, /upgrade preflight 是 clo upgrade 在两个版本之间用的，不用手动运行/);

  // After the flip the roles swap: the old release refuses, the new one runs, and ~/.local/bin/clo follows current.
  x.point('v9.9.2');
  assert.equal(readlinkSync(join(x.base, 'previous')), join('releases', 'clo-server-v9.9.1'));
  const old = x.clo(['status'], { via: 'release', version: 'v9.9.1' });
  assert.equal(old.code, RUN_EXIT.refusedStart, old.text);
  const now = x.clo(['status']);
  assert.equal(now.code, 0, now.text);
  assert.match(now.out, /在用的版本 clo-server-v9\.9\.2/);

  // No current at all: refused too.
  rmSync(join(x.base, 'current'));
  const none = x.clo(['status'], { via: 'release', version: 'v9.9.2' });
  assert.equal(none.code, RUN_EXIT.refusedStart, none.text);
  assert.match(none.err, /current 不存在/);
});

test('the console: a base this HOME does not own is refused before any command, with 78 and no stack', { timeout: 120000, skip: LINUX_ONLY }, () => {
  const x = install('foreign');
  x.writeConfig(x.templateConfig());
  const otherHome = join(x.tmp, 'other-home');
  mkdirSync(otherHome);
  x.own();
  for (const argv of [['status'], ['run'], ['apply']]) {
    const r = x.clo(argv, { via: 'release', env: { HOME: otherHome } });
    assert.equal(r.code, RUN_EXIT.refusedStart, `${argv.join(' ')}: ${r.text}`);
    assert.match(r.err, /不在 ~\/\.local\/share\/clo-qq 里/);
    assert.doesNotMatch(r.text, /at .*\.m?js:\d+/, 'no stack trace');
  }
  assert.equal(existsSync(join(otherHome, '.config')), false, 'nothing was created under the other HOME');
  assert.equal(x.clo(['status'], { via: 'release' }).code, 0, 'control: its own HOME runs');
  // The marker damaged: refused, not run as a plain directory that would look for .env inside the release.
  writeFileSync(join(x.base, BASE_MARKER), '{}\n');
  const damaged = x.clo(['status'], { via: 'release' });
  assert.equal(damaged.code, RUN_EXIT.refusedStart, damaged.text);
  assert.match(damaged.err, /clo-base\.json/);
});

// ---- apply, doctor, status in the xdg layout ----

test('apply, doctor and status: files land in the configuration and state directories, the release is never written to, and nothing secret or machine-specific is printed', { timeout: 300000, skip: LINUX_ONLY }, () => {
  const x = install('apply');
  const listing = () => readdirSync(x.release(), { recursive: true }).sort();
  const releaseBefore = listing();
  const lockSha = sha256Of(join(x.release(), 'versions.lock.json'));

  // Before the owner has copied the template: the hint names the two xdg locations.
  const none = x.clo(['apply']);
  assert.equal(none.code, 1, none.text);
  assert.match(none.err, /cp -n ~\/\.local\/share\/clo-qq\/current\/config\.example\.json ~\/\.config\/clo-qq\/config\.json/);

  const cfg = x.templateConfig();
  cfg.qq.enabled = true;
  cfg.qq.appId = APP_ID;
  x.writeConfig(cfg);
  x.writeEnv();
  assert.equal(existsSync(join(x.configDir, 'versions.lock.json')), false, 'control: no lock file yet');
  const apply = x.clo(['apply']);
  assert.equal(apply.code, 0, apply.text);

  // versions.lock.json: created from the release's file, byte for byte; the release's own is untouched.
  assert.match(apply.out, /~\/\.config\/clo-qq\/versions\.lock\.json/);
  assert.equal(readFileSync(join(x.configDir, 'versions.lock.json'), 'utf8'), readFileSync(join(x.release(), 'versions.lock.json'), 'utf8'));
  assert.equal(statSync(join(x.configDir, 'versions.lock.json')).mode & 0o777, 0o600);
  // The generated files and the runtime folders are in the state directory, private.
  const runtime = join(x.stateDir, 'runtime');
  for (const f of [join(runtime, 'clo', 'effective.json'), join(runtime, 'clo', 'system-prompt.md')]) assert.ok(existsSync(f), f);
  for (const d of [runtime, join(runtime, 'clo'), join(runtime, 'logs'), join(runtime, 'home'), join(runtime, 'gateway-cwd'), join(runtime, 'pids'), join(runtime, 'temp')]) {
    assert.equal(statSync(d).mode & 0o777, 0o700, d);
  }
  // effective.json: program files in the release, and the three paths the bot cannot work out itself.
  const eff = JSON.parse(readFileSync(join(runtime, 'clo', 'effective.json'), 'utf8'));
  assert.equal(eff.paths.db, join(runtime, 'clo', 'clo.db'));
  assert.equal(eff.paths.configJson, join(x.configDir, 'config.json'));
  assert.equal(eff.paths.versionsLock, join(x.configDir, 'versions.lock.json'));
  assert.equal(eff.paths.movedOutFile, join(x.stateDir, MOVED_OUT_FILE));
  for (const f of [eff.contentPolicy.policyFile, eff.contentPolicy.rulesFile, eff.contentPolicy.crisisFile, eff.contentPolicy.linesFile, eff.contentPolicy.noticeFile, eff.paths.decisionPromptFile]) {
    assert.ok(f.startsWith(`${x.release()}/`), f);
    assert.ok(existsSync(f), f);
  }

  // A second apply leaves an existing lock file alone, the install's own keys included.
  const mine = JSON.parse(readFileSync(join(x.configDir, 'versions.lock.json'), 'utf8'));
  mine.models = { ...mine.models, changes: [{ at: '2000-01-01T00:00:00.000Z', kind: 'search', model: 'm', state: 'off', qqPlatformNotified: false }] };
  writeFileSync(join(x.configDir, 'versions.lock.json'), `${JSON.stringify(mine, null, 2)}\n`);
  x.own();
  const again = x.clo(['apply']);
  assert.equal(again.code, 0, again.text);
  assert.doesNotMatch(again.out, /versions\.lock\.json/, 'nothing copied the second time');
  assert.equal(JSON.parse(readFileSync(join(x.configDir, 'versions.lock.json'), 'utf8')).models.changes.length, 1);

  // doctor: passes, names the locations by their fixed names, checks the manifest with versions.lock.json included.
  const doctor = x.clo(['doctor', '--json']);
  const report = JSON.parse(doctor.out);
  assert.equal(report.ok, true, JSON.stringify(report.failed));
  assert.equal(report.layout, 'server');
  assert.equal(report.layoutKind, 'xdg');
  assert.equal(report.testMode, false, 'the real mode');
  const check = (id) => report.checks.find((c) => c.id === id);
  for (const id of ['release_manifest', 'release_modules', 'lock_release', 'install_layout', 'moved_out', 'secret_modes', 'file_modes', 'lock_versions', 'env_file', 'system_prompt']) {
    assert.equal(check(id)?.ok, true, `${id}: ${check(id)?.detail}`);
  }
  assert.match(check('install_layout').detail, /clo-server-v9\.9\.1.*~\/\.local\/share\/clo-qq.*~\/\.config\/clo-qq.*~\/\.local\/state\/clo-qq/);

  const status = x.clo(['status']);
  assert.equal(status.code, 0, status.text);
  assert.match(status.out, /^安装：在用的版本 clo-server-v9\.9\.1；程序在 ~\/\.local\/share\/clo-qq，配置（\.env、config\.json）在 ~\/\.config\/clo-qq，状态在 ~\/\.local\/state\/clo-qq。$/m);
  assert.match(status.out, /模式：dry-run/);

  // Nothing secret, no raw ID and no machine path in any of it.
  const human = x.clo(['doctor']);
  for (const r of [apply, again, doctor, human, status]) {
    for (const bad of [FAKE_KEY, FAKE_SECRET, APP_ID, x.tmp, x.home]) assert.ok(!r.text.includes(bad), bad);
  }
  assert.ok(readFileSync(join(x.configDir, '.env'), 'utf8').includes(FAKE_SECRET), 'control: the secret is in .env');

  // The release directory: the same files as before, and its lock file byte for byte.
  assert.deepEqual(listing(), releaseBefore);
  assert.equal(sha256Of(join(x.release(), 'versions.lock.json')), lockSha);
  for (const name of ['.env', 'config.json', '.runtime', MOVED_OUT_FILE]) assert.equal(existsSync(join(x.release(), name)), false, name);
  for (const name of ['.env', 'config.json', '.runtime']) assert.equal(existsSync(join(x.base, name)), false, `${name} in the base`);

  // Modes that are too wide are named under ~, not relative to a root that does not exist here.
  writeFileSync(join(x.configDir, '.env'), readFileSync(join(x.configDir, '.env')), { mode: 0o644 });
  rmSync(join(x.configDir, '.env'));
  writeFileSync(join(x.configDir, '.env'), `CLO_QQ_APP_ID=${APP_ID}\nCLO_QQ_APP_SECRET=${FAKE_SECRET}\n`, { mode: 0o644 });
  x.own();
  const wide = JSON.parse(x.clo(['doctor', '--json']).out);
  const modes = wide.checks.find((c) => c.id === 'secret_modes');
  assert.equal(modes.ok, false);
  assert.match(modes.detail, /~\/\.config\/clo-qq\/\.env/);
});

test('doctor in the xdg layout: a lock file whose release-owned part differs from the current release is reported; the keys of the install are not', { timeout: 300000, skip: LINUX_ONLY }, () => {
  const x = install('lockdiff');
  x.writeConfig(x.templateConfig());
  x.writeEnv();
  assert.equal(x.clo(['apply']).code, 0);
  const file = join(x.configDir, 'versions.lock.json');
  const lockCheck = () => JSON.parse(x.clo(['doctor', '--json']).out).checks.find((c) => c.id === 'lock_release');
  assert.equal(lockCheck().ok, true, 'control: a fresh copy agrees');

  // The install's own keys differ from the release's by design.
  const lock = JSON.parse(readFileSync(file, 'utf8'));
  lock.models = { ...lock.models, changes: [{ at: '2000-01-01T00:00:00.000Z', kind: 'search', model: 'm', state: 'off', qqPlatformNotified: false }], locks: { search: { id: 'x', price: {} } } };
  writeFileSync(file, `${JSON.stringify(lock, null, 2)}\n`);
  x.own();
  assert.equal(lockCheck().ok, true, 'install keys are not compared');

  // A release-owned part (the Node pin) that is not the current release's.
  lock.node = { ...lock.node, version: '0.0.0-other' };
  writeFileSync(file, `${JSON.stringify(lock, null, 2)}\n`);
  x.own();
  const diff = lockCheck();
  assert.equal(diff.ok, false);
  assert.equal(diff.severity, 'warn');
  assert.match(diff.detail, /随版本带的部分/);

  // Missing: said so, and the next apply creates it.
  rmSync(file);
  assert.match(lockCheck().detail, /clo apply/);
  // What is compared: everything but the install's own keys of the models section.
  assert.deepEqual(Object.keys(releaseOwnedLock({ a: 1, models: Object.fromEntries([...MODEL_LOCK_KEYS, 'priceBooks'].map((k) => [k, 1])) }).models), ['priceBooks']);
});

test('versions.lock.json before the first apply: a reader sees the file of the release, a writer starts from it, and that file is never written', { skip: LINUX_ONLY }, () => {
  const t = bare('lockwrite');
  const shipped = { node: { version: '24.22.2' }, models: { priceBooks: { anthropic: { models: { m: { inputPerM: 1 } } } } } };
  writeFileSync(join(t.repoRoot, 'versions.lock.json'), `${JSON.stringify(shipped, null, 2)}\n`);
  const sha = sha256Of(join(t.repoRoot, 'versions.lock.json'));
  const paths = resolvePaths({ HOME: t.home }, { repoRoot: t.repoRoot });
  const ctx = { paths, now: () => 0, out: () => {} };
  assert.equal(existsSync(paths.versionsLock), false, 'control: nothing in the configuration directory yet');
  assert.deepEqual(readVersionsLock(paths), shipped);

  const lock = { id: 'perplexity/sonar-pro', price: { inputPerM: 3 } };
  writeSearchLock(ctx, lock);
  const written = JSON.parse(readFileSync(paths.versionsLock, 'utf8'));
  assert.deepEqual(written.models.priceBooks, shipped.models.priceBooks, 'the release-owned part came along');
  assert.deepEqual(written.node, shipped.node);
  assert.deepEqual(readSearchLock(paths), lock);
  assert.equal(sha256Of(join(t.repoRoot, 'versions.lock.json')), sha, 'the release\'s file is untouched');
  assert.equal(ensureInstallLock(ctx), false, 'an existing file is never replaced');
  assert.deepEqual(readSearchLock(paths), lock);

  // ensureInstallLock: creates the copy when missing, byte for byte; does nothing in the plain layout.
  rmSync(paths.versionsLock);
  assert.equal(ensureInstallLock(ctx), true);
  assert.equal(readFileSync(paths.versionsLock, 'utf8'), readFileSync(join(t.repoRoot, 'versions.lock.json'), 'utf8'));
  const plainRoot = join(t.tmp, 'plain');
  mkdirSync(plainRoot);
  const plain = { paths: resolvePaths({ CLO_TEST_ROOT: plainRoot }), now: () => 0, out: () => {} };
  assert.equal(ensureInstallLock(plain), false);
  assert.equal(existsSync(plain.paths.versionsLock), false);
  assert.equal(readVersionsLock(plain.paths), null, 'the plain layout has one file and no fallback');
});

test('the bot finds the hand-entered price book through effective.json, not through its own HOME', { skip: LINUX_ONLY }, () => {
  const t = bare('handbook');
  const book = { 'claude-opus-5-5': { inputPerM: 4, outputPerM: 20 } };
  const configDir = join(t.home, '.config', 'clo-qq');
  mkdirSync(configDir, { recursive: true });
  writeFileSync(join(configDir, 'versions.lock.json'), JSON.stringify({ models: { priceBooks: { anthropic: { models: book } } } }));
  // The bot's HOME is a folder under the runtime directory: nothing under it leads to the configuration directory.
  const botEnv = { HOME: join(t.home, '.local', 'state', 'clo-qq', 'runtime', 'home') };
  assert.deepEqual(handBookOf(botEnv, { paths: { versionsLock: join(configDir, 'versions.lock.json') } }), book);
  // An effective.json that names a file which is not there: null, never another file.
  assert.equal(handBookOf(botEnv, { paths: { versionsLock: join(configDir, 'missing.json') } }), null);
  // Without the field (an older effective.json of the plain layout): the file at the root, as before.
  const root = join(t.tmp, 'plain root');
  mkdirSync(root);
  assert.equal(handBookOf({ CLO_TEST_ROOT: root }, { paths: {} }), null, 'control: no file at that root yet');
  writeFileSync(join(root, 'versions.lock.json'), JSON.stringify({ models: { priceBooks: { anthropic: { models: book } } } }));
  assert.deepEqual(handBookOf({ CLO_TEST_ROOT: root }, { paths: {} }), book);
  assert.deepEqual(handBookOf({ CLO_TEST_ROOT: root }, null), book);
});

// ---- the moved-out lock with explicit paths ----

test('the moved-out lock in the xdg layout: the file copy is in the state directory and config.json in the configuration directory, for the console and for the bot', { timeout: 300000, skip: LINUX_ONLY }, () => {
  const x = install('moved');
  x.writeConfig(x.templateConfig());
  x.writeEnv();
  assert.equal(x.clo(['apply']).code, 0);
  const paths = resolvePaths({ HOME: x.home }, { repoRoot: x.release() });
  assert.equal(movedOutAt(paths).latched, false, 'control: no lock');
  const doctorMoved = () => JSON.parse(x.clo(['doctor', '--json']).out).checks.find((c) => c.id === 'moved_out');
  assert.equal(doctorMoved().ok, true);

  // The file copy.
  writeFileSync(join(x.stateDir, MOVED_OUT_FILE), movedOutText(BUNDLE, '2026-12-15T00:00:00.000Z'));
  x.own();
  assert.deepEqual(movedOutAt(paths).sources, ['file']);
  assert.equal(doctorMoved().ok, false);
  const refused = x.clo(['install']);
  assert.equal(refused.code, 1, refused.text);
  assert.match(refused.err, /已经迁出/);
  assert.equal(existsSync(x.unitFile), false);
  assert.match(x.clo(['status']).out, /^迁出：/m);
  // A lock file in the release directory or in the base is not the lock: nothing reads there.
  rmSync(join(x.stateDir, MOVED_OUT_FILE));
  writeFileSync(join(x.base, MOVED_OUT_FILE), movedOutText(BUNDLE, '2026-12-15T00:00:00.000Z'));
  assert.equal(movedOutAt(paths).latched, false);
  rmSync(join(x.base, MOVED_OUT_FILE));

  // The config.json copy, read from the configuration directory.
  const cfg = JSON.parse(readFileSync(join(x.configDir, 'config.json'), 'utf8'));
  writeFileSync(join(x.configDir, 'config.json'), JSON.stringify({ ...cfg, movedOut: JSON.parse(movedOutText(BUNDLE, '2026-12-15T00:00:00.000Z')) }));
  x.own();
  assert.deepEqual(movedOutAt(paths).sources, ['config']);
  assert.equal(doctorMoved().ok, false);

  // The bot's check, from effective.json's paths block: the same two files, though neither is beside the database.
  const eff = JSON.parse(readFileSync(join(x.stateDir, 'runtime', 'clo', 'effective.json'), 'utf8'));
  const store = { getControl: () => null };
  assert.deepEqual(checkMovedOut({ store, paths: eff.paths }).sources, ['config']);
  writeFileSync(join(x.stateDir, MOVED_OUT_FILE), movedOutText(BUNDLE, '2026-12-15T00:00:00.000Z'));
  assert.deepEqual(checkMovedOut({ store, paths: eff.paths }).sources, ['file', 'config']);
  // An effective.json without the two fields (an older one): the database path still finds the file copy, and a
  // missing path of any kind counts as the lock.
  assert.deepEqual(checkMovedOut({ store, paths: { db: eff.paths.db } }).sources, ['file']);
  assert.deepEqual(checkMovedOut({ store, dbPath: eff.paths.db }).sources, ['file']);
  assert.deepEqual(checkMovedOut({ store, paths: {} }).sources, ['path']);
  // Control: with both copies gone the same calls read as free.
  rmSync(join(x.stateDir, MOVED_OUT_FILE));
  writeFileSync(join(x.configDir, 'config.json'), JSON.stringify(cfg));
  assert.equal(checkMovedOut({ store, paths: eff.paths }).latched, false);
  assert.equal(movedOutAt(paths).latched, false);
});

// ---- the unit ----

test('the xdg golden unit: ExecStart goes through current, the working directory is the base, nothing else differs from the plain one', () => {
  const golden = readFileSync(join(ROOT, 'tests', 'fixtures', 'server', 'clo-qq.xdg.service'), 'utf8');
  const base = '/home/clo/.local/share/clo-qq';
  assert.equal(unitText({ root: `${base}/current`, workDir: base, node: '/usr/bin/node', noRestart: NO_RESTART_EXITS }), golden);
  assert.ok(golden.startsWith(UNIT_MARKER));
  assert.match(golden, /^ExecStart=\/home\/clo\/\.local\/share\/clo-qq\/current\/bin\/clo run --supervised-by clo-qq\.service$/m);
  assert.match(golden, /^WorkingDirectory=\/home\/clo\/\.local\/share\/clo-qq$/m);
  assert.equal(unitRootOf(golden), `${base}/current`);
  assert.doesNotMatch(golden, /releases|clo-server-/, 'no version in the unit: it never changes at an upgrade');
  // Line for line the plain golden, but for the two path lines.
  const plain = readFileSync(join(ROOT, 'tests', 'fixtures', 'server', 'clo-qq.service'), 'utf8').split('\n');
  const differing = golden.split('\n').map((l, i) => [l, plain[i]]).filter(([a, b]) => a !== b).map(([a]) => a.split('=')[0]);
  assert.deepEqual(differing, ['WorkingDirectory', 'ExecStart']);
  // The alert service likewise; and the plain default is unchanged (workDir = root).
  const alert = alertServiceText({ root: `${base}/current`, workDir: base, node: '/usr/bin/node' });
  assert.match(alert, /^ExecStart=\/home\/clo\/\.local\/share\/clo-qq\/current\/bin\/clo alerts push --by systemd$/m);
  assert.match(alert, /^WorkingDirectory=\/home\/clo\/\.local\/share\/clo-qq$/m);
  assert.match(alertServiceText({ root: '/srv/x', node: '/usr/bin/node' }), /^WorkingDirectory=\/srv\/x$/m);
  assert.throws(() => unitText({ root: `${base}/current`, workDir: '/home/a b', node: '/usr/bin/node', noRestart: NO_RESTART_EXITS }), 'the working directory goes through the same character check');
});

test('clo install in the xdg layout: the unit names current and the base, survives a version switch unchanged, and the comparisons know it as this install', { timeout: 600000, skip: LINUX_ONLY }, () => {
  const x = install('unit');
  x.writeConfig(x.templateConfig());
  x.writeEnv();
  assert.equal(x.clo(['apply']).code, 0);

  // XDG_*_HOME set elsewhere: refused before anything is written. The default value, spelled out, is accepted below.
  for (const name of ['XDG_DATA_HOME', 'XDG_STATE_HOME', 'XDG_CONFIG_HOME']) {
    const r = x.clo(['install'], { env: { [name]: join(x.tmp, 'elsewhere') } });
    assert.equal(r.code, 1, `${name}: ${r.text}`);
    assert.match(r.err, new RegExp(`${name}`));
    assert.match(r.err, /unset/);
    assert.equal(existsSync(x.unitFile), false, `${name}: no unit written`);
  }
  assert.deepEqual(x.log('systemctl'), [], 'and systemctl was never asked to change anything');

  const first = x.clo(['install', '--alert-webhook'], { env: { XDG_STATE_HOME: join(x.home, '.local', 'state'), XDG_DATA_HOME: join(x.home, '.local', 'share') } });
  assert.equal(first.code, 0, first.text);
  const want = unitText({ root: join(x.base, 'current'), workDir: x.base, node: NODE_REAL, noRestart: NO_RESTART_EXITS, alert: true });
  assert.equal(readFileSync(x.unitFile, 'utf8'), want);
  assert.equal(unitRootOf(readFileSync(x.unitFile, 'utf8')), join(x.base, 'current'));
  assert.doesNotMatch(readFileSync(x.unitFile, 'utf8'), /clo-server-v/);
  assert.equal(readFileSync(join(x.home, '.config', 'systemd', 'user', 'clo-qq-alert.service'), 'utf8'), alertServiceText({ root: join(x.base, 'current'), workDir: x.base, node: NODE_REAL }));
  assert.ok(x.log('systemctl').includes('--user daemon-reload'));
  assert.ok(x.log('systemctl').includes('--user enable clo-qq.service'));
  assert.equal(realpathSync(NODE), NODE_REAL, 'control: the launcher ran the Node of this test run');

  // This install is "the same directory" for every comparison: a re-run changes nothing, the start hint is systemctl,
  // and while the unit runs a manual start is refused as this install's own, not as another directory's.
  const rerun = x.clo(['install']);
  assert.equal(rerun.code, 0, rerun.text);
  assert.match(rerun.out, /没有变化/);
  x.unitState('active');
  const start = x.clo(['start']);
  assert.equal(start.code, 1, start.text);
  assert.match(start.err, /由 systemd 用户服务 clo-qq 管理/);
  assert.doesNotMatch(start.err, /另一个目录/);
  const stop = x.clo(['stop']);
  assert.equal(stop.code, 1, stop.text);
  assert.match(stop.out, /systemctl --user stop clo-qq/);
  const run = x.clo(['run']);
  assert.equal(run.code, RUN_EXIT.refusedStart, run.text);
  assert.doesNotMatch(run.text, /另一个目录/);
  x.unitState('inactive');

  // A version switch: the unit file is byte for byte the same, and clo install from the new release has nothing to write.
  const unitBefore = readFileSync(x.unitFile, 'utf8');
  x.addRelease('v9.9.2');
  x.point('v9.9.2');
  const after = x.clo(['install']);
  assert.equal(after.code, 0, after.text);
  assert.match(after.out, /没有变化/);
  assert.equal(readFileSync(x.unitFile, 'utf8'), unitBefore);
  assert.equal(realpathSync(join(unitRootOf(unitBefore), 'bin', 'clo')), join(x.release('v9.9.2'), 'bin', 'clo'), 'the same ExecStart now reaches the new release');

  // Uninstall recognises the unit as this install's, and undoes the install: units, program, ~/.local/bin/clo. The
  // configuration and the state stay byte for byte (the owner's decision of 2026-12-16).
  const kept = (dir) => readdirSync(dir, { recursive: true }).sort().map((p) => {
    const f = join(dir, p);
    return lstatSync(f).isFile() ? `${p}:${readFileSync(f, 'base64')}` : p;
  });
  writeFileSync(join(x.configDir, 'rules.local.json'), '{"version":1,"added":[{"id":"local.a","terms":["星辰拍卖会"],"reason":"x"}]}\n');
  x.own();
  const configBefore = kept(x.configDir);
  const stateBefore = kept(x.stateDir).filter((p) => !/events\.jsonl|\.lock/.test(p));
  const un = x.clo(['uninstall']);
  assert.equal(un.code, 0, un.text);
  assert.equal(existsSync(x.unitFile), false);
  assert.equal(existsSync(join(x.home, '.config', 'systemd', 'user', 'clo-qq-alert.service')), false);
  assert.equal(existsSync(x.base), false, 'the program base is gone');
  assert.deepEqual(readdirSync(join(x.home, '.local', 'share')), [], 'nothing left beside it, no aside copy');
  assert.equal(existsSync(join(x.home, '.local', 'bin', 'clo')), false);
  assert.deepEqual(kept(x.configDir), configBefore, '.env, config.json, versions.lock.json and rules.local.json are as they were');
  assert.deepEqual(kept(x.stateDir).filter((p) => !/events\.jsonl|\.lock/.test(p)), stateBefore, 'the state is left alone');
  assert.ok(existsSync(join(x.stateDir, 'runtime', 'clo', 'effective.json')), 'control: the state is really there');
  assert.match(un.out, /已删除程序/);
  assert.match(un.out, /配置和数据都留着/);
  assert.match(un.out, /linger 没有改/);
  for (const r of [first, rerun, start, stop, run, after, un]) {
    for (const bad of [FAKE_KEY, FAKE_SECRET, APP_ID]) assert.ok(!r.text.includes(bad), bad);
  }
});

test('clo install --move in the xdg layout takes the unit over from a layout 1 directory, and only with the data here', { timeout: 600000, skip: LINUX_ONLY }, () => {
  const x = install('takeover');
  x.writeConfig(x.templateConfig());
  x.writeEnv();
  assert.equal(x.clo(['apply']).code, 0);
  // A layout 1 release directory that owns the unit, stopped.
  const old = join(x.tmp, 'clo-server-v1.0.0-rc2');
  mkdirSync(join(old, 'bin'), { recursive: true });
  writeFileSync(join(old, 'bin', 'clo'), '#!/bin/sh\n');
  mkdirSync(join(x.home, '.config', 'systemd', 'user'), { recursive: true });
  const oldUnit = unitText({ root: old, node: NODE_REAL, noRestart: NO_RESTART_EXITS });
  writeFileSync(x.unitFile, oldUnit);
  x.own();

  // While that unit runs, this install is "another directory": start and install refuse.
  x.unitState('active');
  const start = x.clo(['start']);
  assert.equal(start.code, 1, start.text);
  assert.match(start.err, /它用的是另一个目录/);
  const busy = x.clo(['install', '--move']);
  assert.equal(busy.code, 1, busy.text);
  x.unitState('inactive');

  const plain = x.clo(['install']);
  assert.equal(plain.code, 1, plain.text);
  assert.match(plain.err, /--move/);
  // --move without the database here: refused, naming the file by its place under ~.
  const noData = x.clo(['install', '--move']);
  assert.equal(noData.code, 1, noData.text);
  assert.match(noData.err, /~\/\.local\/state\/clo-qq\/runtime\/clo\/clo\.db/);
  assert.doesNotMatch(noData.err, /clo-qq\/\.env|clo-qq\/config\.json/, 'the two files that are here are not listed');
  assert.equal(readFileSync(x.unitFile, 'utf8'), oldUnit, 'the unit is untouched by every refusal');

  // With the data (as clo move import would leave it): the unit is rewritten for this install.
  const store = openStore(join(x.stateDir, 'runtime', 'clo', 'clo.db'));
  store.close();
  x.own();
  const moved = x.clo(['install', '--move']);
  assert.equal(moved.code, 0, moved.text);
  assert.equal(readFileSync(x.unitFile, 'utf8'), unitText({ root: join(x.base, 'current'), workDir: x.base, node: NODE_REAL, noRestart: NO_RESTART_EXITS }));
  assert.match(moved.out, /没有迁出锁/, 'the old directory was not locked by an export, and that is said');
});

test('clo uninstall in the xdg layout without a unit; what it refuses before changing anything; a foreign ~/.local/bin/clo is left', { timeout: 600000, skip: LINUX_ONLY }, () => {
  // No unit was ever installed: the program and the link still go, the data stays.
  const x = install('uninstall-nounit');
  x.writeConfig(x.templateConfig());
  x.writeEnv();
  assert.equal(x.clo(['apply']).code, 0);
  const plain = x.clo(['uninstall']);
  assert.equal(plain.code, 0, plain.text);
  assert.equal(existsSync(x.base), false);
  assert.equal(existsSync(join(x.home, '.local', 'bin', 'clo')), false);
  assert.ok(existsSync(join(x.configDir, '.env')) && existsSync(join(x.configDir, 'config.json')));
  assert.equal(x.log('systemctl').some((l) => /stop|disable/.test(l)), false, 'no unit, so no systemctl stop or disable');

  // Refusals: a file the installer did not put in the base; a running bot not under the unit; an unfinished upgrade.
  // Each leaves everything as it was, and the same install then uninstalls once the cause is gone (the control).
  const y = install('uninstall-refused');
  y.writeConfig(y.templateConfig());
  assert.equal(y.clo(['apply']).code, 0);
  writeFileSync(join(y.base, 'mine.txt'), 'keep\n');
  y.own();
  const odd = y.clo(['uninstall']);
  assert.equal(odd.code, 1, odd.text);
  assert.match(odd.err, /安装脚本没有放的东西：mine\.txt/);
  assert.ok(existsSync(join(y.base, 'current')) && existsSync(join(y.home, '.local', 'bin', 'clo')), 'nothing changed');
  rmSync(join(y.base, 'mine.txt'));
  const pidFile = join(y.runtime, 'pids', 'gateway.json');
  mkdirSync(dirname(pidFile), { recursive: true });
  // A process of the same user stands in for a bot started by hand (clo start, no supervisor), recorded the way the
  // start records it: pid, start time and the digest of its command line.
  const standIn = spawn('/bin/sleep', ['300'], { stdio: 'ignore', env: { PATH: '/usr/bin:/bin' }, ...XDG_AS });
  try {
    let info = null;
    for (let i = 0; i < 50 && !info?.commandLine; i += 1) {
      info = processInfo(standIn.pid);
      if (!info?.commandLine) spawnSync('/bin/sleep', ['0.1'], { env: { PATH: '/usr/bin:/bin' } });
    }
    assert.ok(info?.commandLine, 'control: the lookup sees the stand-in');
    writeFileSync(pidFile, JSON.stringify({ pid: standIn.pid, startTime: info.startTime, commandDigest: digestOf(info.commandLine), runtime: 'own' }));
    y.own();
    assert.equal(inspectGateway({ pidFile }, {}).state, 'running', 'control: it reads as running');
    const running = y.clo(['uninstall']);
    assert.equal(running.code, 1, running.text);
    assert.match(running.err, /可洛进程 \d+ 正在运行，不是由服务管理的/);
    assert.ok(existsSync(join(y.base, 'current')), 'nothing changed');
  } finally {
    standIn.kill('SIGKILL');
  }
  rmSync(pidFile);
  const journal = join(y.stateDir, 'runtime', 'clo', 'upgrade.json');
  for (const phase of ['staged', 'stopping', 'switched']) {
    writeFileSync(journal, JSON.stringify({ format: 2, phase, direction: 'upgrade', id: '0123456789abcdef', from: { dir: 'clo-server-v9.9.1' }, to: { dir: 'clo-server-v9.9.2' } }));
    y.own();
    const mid = y.clo(['uninstall']);
    assert.equal(mid.code, 1, `${phase}: ${mid.text}`);
    assert.match(mid.err, /clo upgrade 没有做完/, phase);
  }
  writeFileSync(journal, '{ not json');
  y.own();
  const garbled = y.clo(['uninstall']);
  assert.equal(garbled.code, 1, garbled.text);
  assert.match(garbled.err, /升级记录.*读不懂/);
  assert.ok(existsSync(join(y.base, 'current')), 'nothing changed');
  // A finished upgrade's journal does not stand in the way (the control for the cases above comes at the end).
  writeFileSync(journal, JSON.stringify({ format: 2, phase: 'done', direction: 'upgrade', id: '0123456789abcdef', from: { dir: 'clo-server-v9.9.1' }, to: { dir: 'clo-server-v9.9.2' } }));
  y.own();
  // Inside releases/: only release directories. A killed installer's work folder or a file the owner put there is
  // named, and nothing is deleted.
  for (const name of ['.clo-install.Ab12Cd', 'notes.txt']) {
    writeFileSync(join(y.base, 'releases', name), 'x\n');
    y.own();
    const inside = y.clo(['uninstall']);
    assert.equal(inside.code, 1, inside.text);
    assert.match(inside.err, new RegExp(`安装脚本没有放的东西：releases/${name.replace('.', '\\.')}`));
    assert.ok(existsSync(join(y.base, 'current')), 'nothing changed');
    rmSync(join(y.base, 'releases', name));
  }
  // A start lock held by a live process (a clo start in progress): refused, nothing changed.
  const lock = join(y.runtime, 'pids', 'start.lock');
  const holder = spawn('/bin/sleep', ['300'], { stdio: 'ignore', env: { PATH: '/usr/bin:/bin' } });
  try {
    let info = null;
    for (let i = 0; i < 50 && !info?.startTime; i += 1) {
      info = processInfo(holder.pid);
      if (!info?.startTime) spawnSync('/bin/sleep', ['0.1'], { env: { PATH: '/usr/bin:/bin' } });
    }
    writeFileSync(lock, JSON.stringify({ pid: holder.pid, startTime: info.startTime, at: new Date().toISOString() }));
    y.own();
    const locked = y.clo(['uninstall']);
    assert.equal(locked.code, 1, locked.text);
    assert.match(locked.err, /正在进行，等它结束再卸载/);
    assert.ok(existsSync(join(y.base, 'current')), 'nothing changed');
  } finally {
    holder.kill('SIGKILL');
    rmSync(lock, { force: true });
  }
  // ~/.local/bin/clo that is not this install's link stays.
  rmSync(join(y.home, '.local', 'bin', 'clo'));
  writeFileSync(join(y.home, '.local', 'bin', 'clo'), '#!/bin/sh\n# mine\n');
  y.own();
  const ok = y.clo(['uninstall'], { via: 'current' });
  assert.equal(ok.code, 0, ok.text);
  assert.match(ok.out, /~\/\.local\/bin\/clo 不是指向这份安装的链接，没有动它/);
  assert.equal(readFileSync(join(y.home, '.local', 'bin', 'clo'), 'utf8'), '#!/bin/sh\n# mine\n');
  assert.equal(existsSync(y.base), false);
});

test('clo uninstall with ~/.local a link to another disk: the absolute ~/.local/bin/clo the installer writes is recognised and removed', { timeout: 600000, skip: LINUX_ONLY }, () => {
  const x = install('uninstall-linked-local');
  x.writeConfig(x.templateConfig());
  assert.equal(x.clo(['apply']).code, 0);
  // ~/.local moved to another place and linked back; the clo link as the installer writes it: absolute, through HOME.
  const real = join(x.tmp, 'data', 'local');
  mkdirSync(dirname(real), { recursive: true });
  renameSync(join(x.home, '.local'), real);
  symlinkSync(real, join(x.home, '.local'));
  rmSync(join(x.home, '.local', 'bin', 'clo'));
  symlinkSync(join(x.home, '.local', 'share', 'clo-qq', 'current', 'bin', 'clo'), join(x.home, '.local', 'bin', 'clo'));
  x.own();
  assert.equal(x.clo(['status']).code, 0, 'control: the install runs through that link');
  const un = x.clo(['uninstall']);
  assert.equal(un.code, 0, un.text);
  assert.match(un.out, /已删除 ~\/\.local\/bin\/clo/);
  assert.equal(existsSync(join(real, 'share', 'clo-qq')), false, 'the program is gone from the real place');
  assert.deepEqual(readdirSync(join(real, 'bin')), [], 'no dangling link left');
  assert.ok(existsSync(join(x.configDir, 'config.json')), 'the configuration stays');
});
