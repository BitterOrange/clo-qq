// clo upgrade: switches the release an install of server layout 2 runs (docs/server-layout.md, section 9b).
//   upgrade [--version vX.Y.Z[-rcN]] [--file <tarball> [--sha256-file <f>]] [--repo <owner/name>] [--wait <s>]
//           [--confirm-model-change] [--qq-platform-notified] [--accept-no-rollback]
//   upgrade --check [--repo] | --rollback [--wait] [--confirm-model-change] [--qq-platform-notified] [--accept-no-rollback]
//   upgrade --continue [--wait] | --abort [--wait] | --status | --prune [--confirm]
// A flag that does not belong to the chosen form is a usage error (exit 2) before anything runs.
//   between releases only:  upgrade preflight --id <id>                       (run by the target release's bin/clo)
//                           upgrade finish --id <id> --lock-token <hex> [--wait <s>]   (run by the release that is
//                                                                              current after the flip)
// The configuration and the state are outside every release, one copy each, so a switch is: stop, flip the `current`
// link, start. The release that runs (N) checks, has the target (T) answer for itself with its own code (preflight),
// stops the service, sets the mode to dry-run and withholds the identity ack, rewrites versions.lock.json, and flips
// `previous` and `current`. From there T's own code finishes: apply, doctor, start, the wait for READY, the identity,
// D3 and, only after every clo mode live check passed again, live. A rollback is the same switch to the release
// `previous` points to. Nothing here writes into a release directory, rewrites the unit, checks for updates on its
// own, reads a value from .env or prints a raw ID. The checksum the installer compares shows a download is intact,
// not who built it.
// One consumer per AppID holds throughout: there is one state directory with one PID record, start lock and lease,
// the service is stopped and "nothing runs" is checked under the start lock before the links change, and a release
// that `current` does not point to refuses every command but the preflight (clo.mjs main).
// Tested offline only, against stub systemctl and local releases. Nothing of this layout has run on a real server;
// the upgrade round of 2026-12-15 (DECISIONS.md) was the earlier mechanism of layout 1, which this file replaced.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LEASE_STALE_MS, liveBotLease } from '../clo-plugin/lib/channels/qq/lease.js';
import { CURRENT_LINK, PREVIOUS_LINK, providerOfConfig, providerOfEffective, RELEASES_DIR } from '../clo-plugin/lib/core/config.js';
import { mkdirPrivate, tryNarrowMode, writeFilePrivate } from '../clo-plugin/lib/core/private-fs.js';
import { ACTIVE_PROVIDER_CONTROL, providerRecord } from '../clo-plugin/lib/core/providers/registry.js';
import { SEARCH_ENABLED_CONTROL, SEARCH_OFF, searchOfEffective, searchProviderOf } from '../clo-plugin/lib/core/providers/searchRegistry.js';
import { recipientsOf, recipientsText, sameRecipients } from '../clo-plugin/lib/core/recipients.js';
import { D3_NEEDS_LOCK, d3InForce, d3RecordFor, d3SetOf, d3Settle } from '../clo-plugin/lib/core/d3Records.js';
import { writeAtomic } from '../clo-plugin/lib/core/render.js';
import { SCHEMA_VERSION } from '../clo-plugin/lib/core/store.js';
import { assertApplicable, assertNoEnvProxy, assertValid, CliError, d3SetOfConfig, d3SetOfEffective, d3SetsOf, ensureInstallLock, forceEffectiveDryRun, isTestMode, readConfig, readEffective, readVersionsLock, withStore, writeConfig } from './common.mjs';
import { formatDoctor, FULL_LEVEL, MANIFEST_FILE, MODULES_LISTING, runDoctor, verifyRelease } from './doctor.mjs';
import { isServerLayout, isXdgLayout, SERVER_MARKER } from './layout.mjs';
import { withLockFile, withStartLock } from './lifecycle.mjs';
import { promptD3IfMissing } from './prompt.mjs';
import { assertNotMovedOut, mergeModels } from './move.mjs';
import { assertNotRoot, assertServiceHost, serviceToolEnv, systemctlUser, UNIT_NAME, UNIT_SHORT, unitNamesRoot, unitState } from './service.mjs';

// Every state clo upgrade can end in has its own code (docs/server-layout.md section 9b). 24: the run was put
// back, or an --abort went through, but the service could not be started again.
export const UPGRADE_EXIT = Object.freeze({
  ok: 0, refused: 1, usage: 2, download: 20, verify: 21, npm: 22, preflight: 23, notRestarted: 24, pending: 26, dryRun: 27,
});
// The number both sides of a switch must share: in the journal and in the preflight's answer.
export const UPGRADE_CONTRACT = 2;
export const INSTALLER_REL = 'bin/clo-server-install.sh';
export const WAIT_DEFAULT_S = 300;
export const WAIT_RANGE_S = Object.freeze([30, 900]);
const POLL_MS = 2000;
const HEARTBEAT_FRESH_MS = 90000;
const INSTALL_TIMEOUT_MS = 20 * 60000;
const PEER_TIMEOUT_MS = 30 * 60000;
// The release tool's and the installer's pattern.
export const VERSION_RE = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc[1-9][0-9]*)?$/;
// A release directory's name under releases/: the tarball's top-level directory. No separator can be in it.
const DIR_RE = /^clo-server-[A-Za-z0-9][A-Za-z0-9._-]*$/;
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/;
const ID_RE = /^[0-9a-f]{16}$/;
// staged: nothing stopped yet. stopping: the service was asked to stop, the links are not both flipped yet.
// switched: the links point at the target (or, with undo, back at the release left) and its finish is not done.
export const OPEN_PHASES = Object.freeze(['staged', 'stopping', 'switched']);
// The flags each form takes. Anything else is refused before anything runs: a mistyped --check must not upgrade.
export const UPGRADE_FLAGS = Object.freeze({
  forward: ['--version', '--file', '--sha256-file', '--repo', '--wait', '--confirm-model-change', '--qq-platform-notified', '--accept-no-rollback'],
  '--check': ['--check', '--repo'],
  '--rollback': ['--rollback', '--wait', '--confirm-model-change', '--qq-platform-notified', '--accept-no-rollback'],
  '--continue': ['--continue', '--wait'],
  '--abort': ['--abort', '--wait'],
  '--status': ['--status'],
  '--prune': ['--prune', '--confirm'],
  preflight: ['--id'],
  finish: ['--id', '--lock-token', '--wait'],
});
const MODE_FLAGS = ['--check', '--rollback', '--continue', '--abort', '--status', '--prune'];
export const INTEGRITY_NOTE = '校验值和压缩包来自同一个发布：核对通过只说明下载完整，不说明是谁构建的。信任这个发布，就是信任它所在的 GitHub 仓库。';
const FEW_REAL_RUNS = '这个布局下的 clo upgrade 在真实服务器上有记录的只有两次升级（2026-12-17，各一次样本），--rollback、--prune、--continue、--abort 还没有在真实服务器上运行过，其余靠离线测试：请用 clo status 和 systemctl --user status clo-qq 自己再核对一遍。';
const CONFIG_CHANGED = '配置在这次切换的检查过程中被改过（config.json、运行配置或 versions.lock.json 和开始时不一样）。没有按旧的那份切换：重新运行这条命令';
const SHOWN_BASE = '~/.local/share/clo-qq';
const SHOWN_STATE = '~/.local/state/clo-qq';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const usage = (message) => new CliError(message, { code: UPGRADE_EXIT.usage });
const realSleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const directionWord = (j) => (j.direction === 'rollback' ? '回滚' : '升级');

// A test stops a run at a named step with a hook that throws. Such a stop is a crash: no handler here cleans up
// after it, so what is left on disk is what a killed process would leave. The hook exists only in test mode.
function step(deps, name) {
  try {
    deps.at?.(name);
  } catch (e) {
    e.cloCrash = true;
    throw e;
  }
}

// ---- versions ----

// [major, minor, patch, rc] with rc Infinity for a final release, so vX.Y.Z-rcN sorts below vX.Y.Z.
function versionParts(v) {
  const m = VERSION_RE.exec(String(v ?? ''));
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? Number(m[4].slice(3)) : Infinity];
}

// Negative, zero or positive, as a sort comparator; null when either is not a release version.
export function compareVersions(a, b) {
  const x = versionParts(a);
  const y = versionParts(b);
  if (!x || !y) return null;
  for (let i = 0; i < 4; i += 1) {
    if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  return 0;
}

// clo-server.json of a release directory: { version, commit, repo }, each null when absent or malformed.
export function markerOf(root) {
  let m = null;
  try {
    m = JSON.parse(readFileSync(join(root, SERVER_MARKER), 'utf8'));
  } catch {
    // No marker: nothing is known about this directory.
  }
  return {
    version: VERSION_RE.test(m?.version ?? '') ? m.version : null,
    commit: typeof m?.commit === 'string' && /^[0-9a-f]{7,64}$/.test(m.commit) ? m.commit.slice(0, 7) : null,
    repo: REPO_RE.test(m?.repo ?? '') ? m.repo : null,
  };
}

// ---- where the records and the releases are (xdg layout only) ----

const releasesDir = (paths) => join(paths.base, RELEASES_DIR);
const releaseDir = (paths, name) => join(releasesDir(paths), name);
export const upgradeLockFile = (paths) => join(paths.stateDir, 'upgrade.lock');
export const workDirOf = (paths, id) => join(paths.stateDir, 'upgrade', id);
export const backupsDirOf = (paths) => join(paths.stateDir, 'backups');
export const journalFile = (paths) => join(paths.cloDir, 'upgrade.json');
export const lockBeforeFile = (paths, id) => `${paths.versionsLock}.before-${id}`;
const shownRelease = (name) => `${SHOWN_BASE}/${RELEASES_DIR}/${name}`;
const versionWord = (side) => side.version ?? side.dir;

// What a link in the base points to: { present, dir }. dir is the release directory's name when the link resolves to
// a directory directly under releases/, else null (a link that points nowhere, or somewhere else).
function linkOf(paths, name) {
  const file = join(paths.base, name);
  try {
    lstatSync(file);
  } catch {
    return { present: false, dir: null };
  }
  try {
    const real = realpathSync(file);
    const dir = basename(real);
    return { present: true, dir: dirname(real) === realpathSync(releasesDir(paths)) && DIR_RE.test(dir) ? dir : null };
  } catch {
    return { present: true, dir: null };
  }
}

// A link is replaced by one rename: a temporary link is made beside it and renamed over it, so there is no moment
// without the link. The target is relative to the base, as the installer writes it.
function setLink(paths, name, dir) {
  const tmp = join(paths.base, `.${name}.${process.pid}.tmp`);
  rmSync(tmp, { force: true });
  symlinkSync(join(RELEASES_DIR, dir), tmp);
  try {
    renameSync(tmp, join(paths.base, name));
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

export function readJournal(ctx) {
  try {
    const j = JSON.parse(readFileSync(journalFile(ctx.paths), 'utf8'));
    const ok = j && j.format === UPGRADE_CONTRACT && ID_RE.test(j.id ?? '') && typeof j.phase === 'string' && ['upgrade', 'rollback'].includes(j.direction)
      && DIR_RE.test(j.from?.dir ?? '') && DIR_RE.test(j.to?.dir ?? '');
    return ok ? j : { unreadable: true };
  } catch (e) {
    return e.code === 'ENOENT' ? null : { unreadable: true };
  }
}

function writeJournal(ctx, journal) {
  const next = { ...journal, at: new Date(ctx.now()).toISOString() };
  writeAtomic(journalFile(ctx.paths), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

// The journal with a patch, read again first: a clo mode run in another terminal may have stored its decision
// meanwhile (settleUpgradeMode), and that decision is never written over.
function updateJournal(ctx, journal, patch) {
  const stored = readJournal(ctx);
  const base = stored && !stored.unreadable && stored.id === journal.id ? stored : journal;
  const next = { ...base, ...patch };
  if (base.modeDecided === true) Object.assign(next, { modeDecided: true, priorMode: 'dry-run' });
  return writeJournal(ctx, next);
}

// A switch whose finish has not completed in this install, or null. For the hint clo mode live gives.
// For clo uninstall: an upgrade journal that is open in any phase, or that cannot be read. Either way a switch may be
// half done, and removing the program under it would leave nothing to finish or undo it with.
export function upgradeOpenOrUnreadable(ctx) {
  if (!isXdgLayout(ctx)) return null;
  const j = readJournal(ctx);
  return j && (j.unreadable || OPEN_PHASES.includes(j.phase)) ? j : null;
}

export function upgradeUnfinished(ctx) {
  if (!isXdgLayout(ctx)) return null;
  const j = readJournal(ctx);
  return j && !j.unreadable && j.phase === 'switched' ? j : null;
}

// An explicit clo mode after a switch settles the mode question: a later --continue does not put live back. Called
// by clo mode dry-run and by a clo mode live that went through.
export function settleUpgradeMode(ctx) {
  const j = upgradeUnfinished(ctx);
  if (!j || j.modeDecided === true) return false;
  writeJournal(ctx, { ...j, priorMode: 'dry-run', modeDecided: true });
  return true;
}

// Work folders of runs that are over. Called under the upgrade lock with no switch open, so nothing needs them.
function sweepWork(ctx, keepId) {
  const dir = join(ctx.paths.stateDir, 'upgrade');
  let names = [];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  let n = 0;
  for (const name of names) {
    if (name === keepId) continue;
    try {
      rmSync(join(dir, name), { recursive: true, force: true });
      n += 1;
    } catch {
      // Left; the next run tries again.
    }
  }
  return n;
}

const removeWork = (ctx, id) => rmSync(workDirOf(ctx.paths, id), { recursive: true, force: true });

// One control row of clo.db, read without creating, opening for writing or migrating it. Unreadable reads as null.
function controlRaw(dbPath, key) {
  if (!existsSync(dbPath)) return null;
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='control'").get()) return null;
    return db.prepare('SELECT value FROM control WHERE key=?').get(key)?.value ?? null;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

// PRAGMA user_version, read-only: the database is never migrated by asking.
function userVersionOf(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare('PRAGMA user_version').get().user_version;
  } finally {
    db.close();
  }
}

// ---- the other programs: the shipped installer, another release's bin/clo, systemctl ----

// The installer of this release, only when it is the file the release manifest lists.
function installerOf(ctx) {
  const root = ctx.paths.repoRoot;
  const file = join(root, ...INSTALLER_REL.split('/'));
  let want = null;
  try {
    for (const line of readFileSync(join(root, MANIFEST_FILE), 'utf8').split('\n')) {
      const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
      if (m && m[2] === INSTALLER_REL) want = m[1];
    }
  } catch {
    // Reported below.
  }
  let got = null;
  try {
    got = sha256(readFileSync(file));
  } catch {
    // Reported below.
  }
  if (!want || !got) throw new CliError(`在用的版本里没有 ${INSTALLER_REL}，或 ${MANIFEST_FILE} 里没有列它。clo upgrade 用它下载和核对新版本，没有它不升级。什么都没有改。`);
  if (want !== got) throw new CliError(`${INSTALLER_REL} 和 ${MANIFEST_FILE} 记的校验值不一致（文件被改过），不用它下载和核对新版本。什么都没有改。`);
  return file;
}

// By argv, with an allowlisted environment: no key and no proxy variable reaches it. The Node it checks and runs npm
// with is the one this console was started with.
function runInstaller(ctx, deps, args) {
  const env = {};
  for (const k of ['PATH', 'HOME', 'LANG', 'TMPDIR']) {
    if (ctx.env[k]) env[k] = ctx.env[k];
  }
  env.CLO_NODE = ctx.env.CLO_NODE || process.execPath;
  if (isTestMode(ctx.env)) {
    for (const [k, v] of Object.entries(ctx.env)) {
      if (k.startsWith('STUB_')) env[k] = v;
    }
  }
  const r = (deps.spawn ?? spawnSync)('bash', [installerOf(ctx), ...args], { env, encoding: 'utf8', timeout: INSTALL_TIMEOUT_MS, maxBuffer: 1 << 26, windowsHide: true });
  return { status: r.error ? null : r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') };
}

const INSTALLER_EXITS = { 3: UPGRADE_EXIT.download, 4: UPGRADE_EXIT.verify, 5: UPGRADE_EXIT.npm };
const INSTALLER_WHY = { [UPGRADE_EXIT.download]: '下载失败', [UPGRADE_EXIT.verify]: '核对没有通过', [UPGRADE_EXIT.npm]: 'npm ci 或 node_modules 的清单没有做完', [UPGRADE_EXIT.refused]: '安装脚本拒绝了' };

// The installer's own lines, indented. It names the directory it unpacked into in full; the home directory in front of
// it is shown as ~, as everywhere else in this command's output.
function printLines(ctx, write, text) {
  const home = ctx.env.HOME && ctx.env.HOME !== '/' ? ctx.env.HOME.replace(/\/+$/, '') : null;
  for (const line of text.split('\n')) {
    if (line.trim()) write(`  ${home ? line.replaceAll(home, '~') : line}`);
  }
}

// A release's own console: its bin/clo, by argv, with the environment systemctl gets. inherit: its output goes
// straight to the terminal (finish can wait minutes for READY, and asks the D3 question there). deps.runPeer: a test
// runs the other release in-process.
async function runRelease(ctx, deps, dir, argv, { inherit = false } = {}) {
  if (deps.runPeer) {
    const r = await deps.runPeer(dir, ['upgrade', ...argv]);
    if (r.out) ctx.out(r.out.replace(/\n$/, ''));
    if (r.err) ctx.err(r.err.replace(/\n$/, ''));
    return { status: r.code };
  }
  const env = { ...serviceToolEnv(ctx.env), CLO_NODE: ctx.env.CLO_NODE || process.execPath };
  if (ctx.env.TMPDIR) env.TMPDIR = ctx.env.TMPDIR;
  const r = spawnSync('bash', [join(dir, 'bin', 'clo'), 'upgrade', ...argv], { cwd: ctx.paths.base, env, encoding: 'utf8', timeout: PEER_TIMEOUT_MS, stdio: inherit ? 'inherit' : 'pipe', maxBuffer: 1 << 26, windowsHide: true });
  if (!inherit) {
    if (r.stdout) ctx.out(String(r.stdout).replace(/\n$/, ''));
    if (r.stderr) ctx.err(String(r.stderr).replace(/\n$/, ''));
  }
  return { status: r.error ? null : r.status };
}

const unitActiveWord = (ctx) => systemctlUser(ctx.env, ['is-active', UNIT_NAME]).stdout.trim();

// systemd stops its own service; nothing here sends a signal. True only when systemd then reports it stopped.
function stopUnit(ctx) {
  const r = systemctlUser(ctx.env, ['stop', UNIT_NAME]);
  return r.status === 0 && ['inactive', 'failed'].includes(unitActiveWord(ctx));
}

const startUnit = (ctx) => systemctlUser(ctx.env, ['start', UNIT_NAME]).status === 0;
const RUNNING_STATES = ['active', 'activating', 'reloading'];

// ---- shared checks ----

function parseWait(flags) {
  if (flags['--wait'] === undefined) return WAIT_DEFAULT_S;
  const n = Number(flags['--wait']);
  if (typeof flags['--wait'] !== 'string' || !Number.isInteger(n) || n < WAIT_RANGE_S[0] || n > WAIT_RANGE_S[1]) throw usage(`--wait 要写 ${WAIT_RANGE_S[0]} 到 ${WAIT_RANGE_S[1]} 之间的整秒数（等可洛连上并收到 READY 的时间，默认 ${WAIT_DEFAULT_S}）。`);
  return n;
}

// clo upgrade works on the one layout where a release holds program files only.
function assertXdg(ctx) {
  if (!isServerLayout(ctx)) throw new CliError('clo upgrade 只在服务器版里用（用安装脚本装在 ~/.local/share/clo-qq 的那种）。开发目录用 git 更新代码。');
  if (!isXdgLayout(ctx)) {
    throw new CliError('这个发布目录不是用安装脚本装的：程序不在 ~/.local/share/clo-qq 里，配置和状态都在这个目录里。clo upgrade 不在这里用，什么都没有做。要换版本：用新版本的安装脚本装一份，再把状态搬过去（这里 bin/clo move export --out <目录>，新装的那一份里 clo move import <包目录>，自己把 .env 抄过去，最后 clo install --move）。');
  }
}

// What a switch needs before anything else: this layout, a reachable user manager, the unit of this install, a state.
function assertUpgradeHost(ctx, what) {
  assertXdg(ctx);
  assertServiceHost(ctx, what);
  const state = unitState(ctx);
  if (!state.installed) throw new CliError(`这台机器还没有装 clo-qq 服务。clo ${what} 切换的是服务运行的版本：先 clo install。`);
  if (!state.marked) throw new CliError('~/.config/systemd/user/clo-qq.service 不是 clo install 写的，没有动它，也不切换版本。');
  if (!unitNamesRoot(state, ctx.paths.unitRoot)) throw new CliError(`装着的 clo-qq 服务用的不是这一份安装（它应该指向 ${SHOWN_BASE}/${CURRENT_LINK}），不在这里做。要让服务用这一份：clo install --move。`);
  if (!existsSync(ctx.paths.db)) throw new CliError('这里还没有 clo.db（可洛没有运行过）。先 clo apply、clo install，让它运行过一次再升级。');
  return state;
}

function assertNoUnfinished(ctx) {
  const journal = readJournal(ctx);
  if (journal?.unreadable) throw new CliError(`升级记录读不出来（${SHOWN_STATE}/runtime/clo/upgrade.json）。它是上次切换版本的记录：先看 clo upgrade --status，查清后再试。`);
  if (journal && OPEN_PHASES.includes(journal.phase)) {
    throw new CliError(`上次的${directionWord(journal)}（${journal.id}）停在“${journal.phase}”这一步，没有做完。先 clo upgrade --status 看该怎么办（${journal.phase === 'switched' ? 'clo upgrade --continue 接着做，或 clo upgrade --abort 撤回' : 'clo upgrade --abort'}）。什么都没有改。`);
  }
}

// The lease and the heartbeat as clo start reads them (liveBotLease), on a read-only handle. openStore would migrate
// the database, and neither the release that runs before the flip nor a target that runs --abort may do that: the
// release that is to run next must find the format it knows. Anything that cannot be read counts as a sign of life.
function liveSigns(ctx) {
  if (!existsSync(ctx.paths.db)) return { lease: null, fresh: false };
  let db;
  try {
    db = new DatabaseSync(ctx.paths.db, { readOnly: true });
    const row = (k) => db.prepare('SELECT value, updated_at FROM control WHERE key=?').get(k);
    const lease = liveBotLease({ store: { getControl: (k) => row(k)?.value ?? null, controlUpdatedAt: (k) => row(k)?.updated_at ?? null }, now: ctx.now });
    const beat = Number(row('heartbeat_at')?.value ?? 0);
    return { lease, fresh: Number.isFinite(beat) && beat > 0 && ctx.now() - beat < LEASE_STALE_MS };
  } catch {
    return { lease: { pid: null }, fresh: true };
  } finally {
    db?.close();
  }
}

// Nothing may run on this state when the links change: no recorded process, no live lease, no fresh heartbeat. A
// heartbeat left by a bot systemd had to kill goes stale on its own; it is waited for, never deleted.
async function assertNothingRuns(ctx, deps) {
  const seen = deps.inspectGateway(ctx.paths, ctx.env);
  if (seen.state === 'running' || seen.state === 'unknown') throw new CliError(`可洛进程 ${seen.record.pid} ${seen.state === 'running' ? '还在运行' : '查不到状态，可能还在运行'}。`);
  const sleep = deps.sleep ?? realSleep;
  const end = ctx.now() + LEASE_STALE_MS + 5000;
  for (;;) {
    const signs = liveSigns(ctx);
    if (!signs.lease && !signs.fresh) return;
    if (ctx.now() >= end) throw new CliError('clo.db 里还有活着的连接租约或新鲜的心跳，可能有进程连着这个 AppID。');
    await sleep(1000);
  }
}

// A release directory under releases/ that this run made, removed again. Never the one current points to.
function removeRelease(paths, name) {
  const dir = releaseDir(paths, name);
  if (!DIR_RE.test(name) || linkOf(paths, CURRENT_LINK).dir === name) return false;
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // Reported by the caller.
  }
  return !existsSync(dir);
}

// true, or why a directory under releases/ is not a complete release: every file its manifest lists is there with
// that hash (versions.lock.json too: nothing writes into a release in this layout), nothing else is in it, and
// node_modules is what the installer listed after npm ci.
function releaseProblem(paths, name) {
  const dir = releaseDir(paths, name);
  let st;
  try {
    st = lstatSync(dir);
  } catch {
    return '目录不在了';
  }
  if (!st.isDirectory()) return '不是一个目录';
  const found = verifyRelease(dir, { exact: true });
  if (found.manifest !== true) return found.manifest;
  if (!existsSync(join(dir, 'bin', 'clo'))) return '没有 bin/clo';
  if (found.extra !== true) return found.extra;
  if (found.modules === 'absent') return `没有 ${MODULES_LISTING}（npm ci 没有做完，或者装它的安装脚本不写这份清单）`;
  return found.modules;
}

const withUpgradeLock = (ctx, id, fn) => withLockFile(upgradeLockFile(ctx.paths), ctx, fn, {
  what: '升级锁',
  extra: { id },
  busy: (file, seen) => new CliError(seen.cause === 'unreadable'
    ? `升级锁读不出内容，可能有另一个 clo upgrade 正在运行。如果确认没有，删除 ${SHOWN_STATE}/upgrade.lock 后再试。`
    : `另一个 clo upgrade 正在进行（进程 ${seen.record.pid}），等它结束再试。`),
});

// ---- the configuration at a switch ----

// What the switch writes before the links change: dry-run, and the identity ack withheld until READY shows the same
// pair again. The mode it had is in the journal.
export function withheldConfig(cfg) {
  const next = structuredClone(cfg);
  next.mode = 'dry-run';
  next.acks = { ...next.acks, identityConfirmedAppId: '' };
  delete next.acks.identityConfirmedUsername;
  return next;
}

// What the release that takes over writes once it knows its own recipients. With changed recipients it is a model
// change: every notice is cleared as for any other. D3 follows the recipient set (d3Records.js d3Settle): acks.d3 was
// the record of the set of `from`, which ran; the set of `to` takes its own record if the owner made one before, else
// none; every record stays filed under its own set. A single acks.d3 from before the records is filed under the set of
// `from` only when the recipients are unchanged and the models are settled; else it is dropped. Without from and to D3
// is left as it is. report, when given, gets what became of D3:
// { d3: { changed, restored, kept, migrated, legacyDropped, strayDropped, empty, fromHasRecord } }. toSettled false:
// the models are not settled (no matching lock), so `to` has no set and no D3 counts there until they are.
export function recipientsConfig(cfg, { recipientsChanged, from = null, to = null, toSettled = true, at = new Date().toISOString(), report = null }) {
  let next = structuredClone(cfg);
  if (recipientsChanged) {
    for (const g of Object.values(next.qq?.groups ?? {})) {
      if (g && typeof g === 'object') g.noticeGiven = false;
    }
  }
  if (from || to) {
    const fromSet = d3SetOf(from);
    const r = d3Settle(next.acks, { from: fromSet, to: toSettled ? d3SetOf(to) : null, legacyHome: toSettled && !recipientsChanged ? fromSet : null, at });
    next = { ...next, acks: r.acks };
    if (report) report.d3 = { changed: r.changed, restored: r.restored, kept: r.kept, migrated: r.migrated, legacyDropped: r.legacyDropped, strayDropped: r.strayDropped, empty: r.empty, fromHasRecord: Boolean(d3RecordFor(r.acks, fromSet)) };
  } else if (recipientsChanged) {
    // No sets to read: nothing can be said to apply to the new recipients.
    next.acks = { ...next.acks, d3: '' };
    delete next.acks.d3For;
  }
  return next;
}

// Both steps at once: the configuration a switch ends with before READY.
export const switchConfig = (cfg, opts) => recipientsConfig(withheldConfig(cfg), opts);

function identityPairOf(cfg) {
  const acked = Boolean(cfg.qq?.appId) && cfg.acks?.identityConfirmedAppId === cfg.qq.appId;
  return { appId: acked ? cfg.qq.appId : '', username: acked && typeof cfg.acks.identityConfirmedUsername === 'string' && cfg.acks.identityConfirmedUsername ? cfg.acks.identityConfirmedUsername : null };
}

const readJsonFile = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));

// versions.lock.json as a release ships it, with this install's own lock keys merged in (docs/server-layout.md section 9b).
function lockTextFor(releaseRoot, installLock) {
  return `${JSON.stringify(mergeModels(readJsonFile(join(releaseRoot, 'versions.lock.json')), installLock?.models ?? {}), null, 2)}\n`;
}

// ---- preflight (run by the target release, which is not current) ----

// The render the target would run on, written into a folder of the run's work directory and checked there by the
// target's full doctor. The live effective.json, system prompt and clo.db are not touched.
function stagedRender(ctx, cfg, dir) {
  rmSync(dir, { recursive: true, force: true });
  mkdirPrivate(dir);
  try {
    const paths = { ...ctx.paths, configJson: join(dir, 'config.json'), versionsLock: join(dir, 'versions.lock.json'), effectiveJson: join(dir, 'effective.json'), systemPromptFile: join(dir, 'system-prompt.md'), db: join(dir, 'clo.db') };
    const sctx = { ...ctx, paths };
    writeFilePrivate(paths.versionsLock, lockTextFor(ctx.paths.repoRoot, existsSync(ctx.paths.versionsLock) ? readVersionsLock(ctx.paths) : null));
    writeFilePrivate(paths.configJson, `${JSON.stringify(cfg, null, 2)}\n`);
    // The two switches are checked by the caller against the install's records: the staged folder has no database.
    const rendered = assertApplicable(sctx, cfg, { providerSwitch: true, searchSwitch: true });
    writeFilePrivate(paths.systemPromptFile, rendered.workspace.systemPrompt);
    writeFilePrivate(paths.effectiveJson, `${JSON.stringify(rendered.effective, null, 2)}\n`);
    return { effective: rendered.effective, report: runDoctor(sctx, { level: FULL_LEVEL }) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// The provider and the search provider the install recorded, read without opening the database for writing.
function recordedSwitches(ctx) {
  const eff = readEffective(ctx);
  return {
    provider: controlRaw(ctx.paths.db, ACTIVE_PROVIDER_CONTROL) ?? providerRecord((eff && providerOfEffective(eff)) || providerOfConfig({})),
    search: controlRaw(ctx.paths.db, SEARCH_ENABLED_CONTROL) ?? (searchOfEffective(eff)?.provider ?? SEARCH_OFF),
  };
}

// Answers the release that runs: can this release take the configuration and the state as they are? Reads them
// read-only and writes preflight.result.json into the run's work directory, which the caller made. Returns 0 or 23.
function cmdPreflight(ctx, flags) {
  assertXdg(ctx);
  const id = typeof flags['--id'] === 'string' && ID_RE.test(flags['--id']) ? flags['--id'] : null;
  const work = id ? workDirOf(ctx.paths, id) : null;
  if (!work || !existsSync(work)) throw new CliError('upgrade preflight 是 clo upgrade 在两个版本之间用的，不用手动运行。', { code: UPGRADE_EXIT.preflight });
  // Nothing of the shared state is written from here, the event log included.
  const quiet = { ...ctx, log: () => {} };
  const problems = [];
  let result = { contract: UPGRADE_CONTRACT, id, ok: false, problems, recipients: null, schemaFrom: null, schemaTo: SCHEMA_VERSION, schemaChange: false, doctorOk: false, version: markerOf(ctx.paths.repoRoot).version };
  try {
    result.schemaFrom = userVersionOf(ctx.paths.db);
  } catch {
    // Reported below.
  }
  if (!Number.isInteger(result.schemaFrom) || result.schemaFrom < 1) problems.push('读不出数据库版本');
  else if (result.schemaFrom > SCHEMA_VERSION) problems.push(`数据库版本 ${result.schemaFrom}，这一版只认到 ${SCHEMA_VERSION}：这一版比写这个数据库的版本旧，读不了它，没有往回转换`);
  else result.schemaChange = result.schemaFrom < SCHEMA_VERSION;
  let cfg = null;
  try {
    cfg = withheldConfig(readConfig(quiet));
    assertValid(quiet, cfg);
  } catch (e) {
    cfg = null;
    problems.push(e instanceof CliError ? `这一版不接受这份 config.json：${e.message.split('\n').slice(0, 6).join(' ')}` : '这一版读不了这份 config.json');
  }
  if (cfg) {
    // The provider and the search provider must be the ones the install recorded: a hand edit of config.json does
    // not become a switch by going through an upgrade.
    const recorded = recordedSwitches(quiet);
    if (providerRecord(providerOfConfig(cfg)) !== recorded.provider) problems.push('config.json 里在用的模型接口和这套安装记录的不一样。先改回去，或用 clo provider use 换好再升级');
    if (searchProviderOf(cfg) !== recorded.search) problems.push('config.json 的搜索接口和这套安装记录的不一样。先改回去，或用 clo search enable / disable 换好再升级');
    try {
      const staged = stagedRender(quiet, cfg, join(work, 'render'));
      result.recipients = recipientsOf(staged.effective);
      const failed = staged.report.checks.filter((c) => !c.ok && c.severity === 'error');
      result.doctorOk = failed.length === 0;
      for (const c of failed) problems.push(`doctor ${c.id}：${c.detail}`);
    } catch (e) {
      problems.push(e instanceof CliError ? e.message.split('\n')[0] : `生成运行配置失败（${e?.code ?? e?.constructor?.name ?? '未知错误'}）`);
    }
  }
  result = { ...result, ok: problems.length === 0 };
  try {
    writeFilePrivate(join(work, 'preflight.result.json'), `${JSON.stringify(result, null, 2)}\n`);
  } catch {
    ctx.err('写不进预检结果。');
    return UPGRADE_EXIT.preflight;
  }
  return result.ok ? UPGRADE_EXIT.ok : UPGRADE_EXIT.preflight;
}

// ---- the release that runs: upgrade and rollback up to the flip ----

// The target's own answer, and the flags its answer asks for. Returns { result, recipientsChanged }.
async function preflightTarget(ctx, deps, flags, { id, direction, dir, cfg, recipients }) {
  const work = workDirOf(ctx.paths, id);
  mkdirPrivate(work);
  rmSync(join(work, 'preflight.result.json'), { force: true });
  const r = await runRelease(ctx, deps, releaseDir(ctx.paths, dir), ['preflight', '--id', id]);
  let result = null;
  try {
    result = JSON.parse(readFileSync(join(work, 'preflight.result.json'), 'utf8'));
  } catch {
    // No answer: handled below.
  }
  const who = direction === 'rollback' ? '上一个版本' : '目标版本';
  // A release that does not know this preflight (an older mechanism, another contract) cannot be switched to.
  if (!result || result.contract !== UPGRADE_CONTRACT || result.id !== id) {
    throw new CliError(`${who}的程序没有按这一版的约定回答预检（它不认识这种切换，或者没有运行起来；退出码 ${r.status ?? '没有运行'}），不能这样切换到它。什么都没有改，服务没有停。`, { code: UPGRADE_EXIT.preflight });
  }
  if (r.status !== UPGRADE_EXIT.ok || result.ok !== true) {
    const lines = [`${who}的预检没有通过，什么都没有改，服务没有停：`];
    for (const p of Array.isArray(result.problems) && result.problems.length ? result.problems : [`预检没有给出原因（退出码 ${r.status ?? '没有运行'}）`]) lines.push(`  ${p}`);
    throw new CliError(lines.join('\n'), { code: UPGRADE_EXIT.preflight });
  }
  const recipientsChanged = !sameRecipients(recipients, result.recipients);
  if (recipientsChanged) {
    const need = ['--confirm-model-change', ...(cfg.qq?.enabled ? ['--qq-platform-notified'] : [])].filter((f) => !flags[f]);
    if (need.length) {
      throw new CliError([
        `${direction === 'rollback' ? '回到上一个版本' : '升到这一版'}会改变回复所需消息的接收方或模型，这算一次模型变更：`,
        `  现在：${recipientsText(recipients)}`,
        `  之后：${recipientsText(result.recipients)}`,
        '每个群的“已告知”都会清除；D3 换成新的接收方组合的记录（以前给这个组合记录过才有，没有就要重新记录）。之后是 dry-run，要重新告知（需要时重新记录 D3）后再 clo mode live。',
        cfg.qq?.enabled ? '启用 QQ 时还要先由你本人向平台报告模型信息的变更（QQ 协议 §4.2）。' : '',
        `确认后加 ${need.join(' ')} 再运行。什么都没有改，服务没有停。`,
      ].filter(Boolean).join('\n'));
    }
  }
  if (result.schemaChange && !flags['--accept-no-rollback']) {
    throw new CliError(`${who}会把数据库从版本 ${result.schemaFrom} 升到 ${result.schemaTo}，更旧的版本读不了升级后的数据库：这次切换之后换回现在这个版本会被拒绝，没有往回转换。切换前会在 ${SHOWN_STATE}/backups/ 留一份数据库备份，只供手动救急。接受这一点，加 --accept-no-rollback 再运行。什么都没有改，服务没有停。`);
  }
  return { result, recipientsChanged };
}

// previous and current as they were before this run, and versions.lock.json as it was. Safe to run again.
function restoreLinksAndLock(ctx, journal) {
  const { paths } = ctx;
  if (linkOf(paths, CURRENT_LINK).dir !== journal.from.dir) setLink(paths, CURRENT_LINK, journal.from.dir);
  const prev = linkOf(paths, PREVIOUS_LINK);
  if (journal.previousWas === null) {
    if (prev.present) rmSync(join(paths.base, PREVIOUS_LINK), { force: true });
  } else if (prev.dir !== journal.previousWas) setLink(paths, PREVIOUS_LINK, journal.previousWas);
  const saved = lockBeforeFile(paths, journal.id);
  if (existsSync(saved)) renameSync(saved, paths.versionsLock);
}

// The finish of the release current points to, with this run's lock token: only a running clo upgrade can ask.
async function runCurrentFinish(ctx, deps, { id, token, wait }) {
  const current = linkOf(ctx.paths, CURRENT_LINK).dir;
  const r = await runRelease(ctx, deps, releaseDir(ctx.paths, current ?? ''), ['finish', '--id', id, '--lock-token', token, '--wait', String(wait)], { inherit: true });
  if ([UPGRADE_EXIT.ok, UPGRADE_EXIT.pending, UPGRADE_EXIT.dryRun].includes(r.status)) return r.status;
  ctx.err(`已经切换，但收尾没有正常结束（退出码 ${r.status ?? '没有运行'}）。模式是 dry-run。看 clo upgrade --status，再 clo upgrade --continue。`);
  return UPGRADE_EXIT.pending;
}

// Steps 2 to 10 of docs/server-layout.md section 9b, for an upgrade (install: the installer's source arguments, or null when the target is
// already under releases/) and for a rollback. Called under the upgrade lock, after the refusals.
async function switchTo(ctx, deps, flags, { id, direction, dir, version, install, unit, wait, lock }) {
  const { paths } = ctx;
  const label = direction === 'rollback' ? '回滚' : '升级';
  const cfg = readConfig(ctx);
  assertValid(ctx, cfg);
  const effective = readEffective(ctx);
  if (!effective) throw new CliError('这里还没有生成运行配置。先 clo apply。');
  const here = { dir: basename(paths.repoRoot), version: markerOf(paths.repoRoot).version };
  const recipients = recipientsOf(effective);
  const wasActive = RUNNING_STATES.includes(unit.active);
  // What the checks below are made on. Another terminal can change it while a download or the preflight runs (a
  // clo mode, a clo model …): the switch then stops instead of acting on what it read at the start. Looked at again
  // before the stop, and once more under the start lock.
  const settings = () => sha256(Buffer.concat([paths.configJson, paths.effectiveJson, paths.versionsLock].map((file) => {
    try {
      return Buffer.concat([readFileSync(file), Buffer.from([0])]);
    } catch {
      return Buffer.from([1]);
    }
  })));
  const settingsAtStart = settings();
  // 2. The journal, before the first file of this run exists: a run that dies anywhere shows in --status.
  let journal = writeJournal(ctx, {
    format: UPGRADE_CONTRACT, id, direction, from: here, to: { dir, version }, createdTo: false, wasActive,
    priorMode: cfg.mode === 'live' && effective.mode === 'live' ? 'live' : 'dry-run', identity: identityPairOf(cfg), recipients,
    schemaChange: false, schemaFrom: userVersionOf(paths.db), backup: null, previousWas: linkOf(paths, PREVIOUS_LINK).dir,
    confirmed: { modelChange: Boolean(flags['--confirm-model-change']), qqPlatformNotified: Boolean(flags['--qq-platform-notified']) },
    withheld: false, phase: 'staged',
  });
  step(deps, 'staged');
  let pre;
  try {
    // 3. The target's directory: unpacked now, or one that is already there and still matches its manifest.
    if (install) {
      journal = updateJournal(ctx, journal, { createdTo: true });
      const inst = runInstaller(ctx, deps, [...install, '--unpack-only', '--dir', releasesDir(paths), '--no-next-steps']);
      printLines(ctx, ctx.out, inst.stdout);
      printLines(ctx, ctx.err, inst.stderr);
      if (inst.status !== 0) {
        const code = INSTALLER_EXITS[inst.status] ?? UPGRADE_EXIT.refused;
        throw new CliError(`新版本没有装成（${INSTALLER_WHY[code]}）。`, { code });
      }
      ctx.out(INTEGRITY_NOTE);
      if (markerOf(releaseDir(paths, dir)).version !== version) throw new CliError(`解开的目录不是 ${version} 的发布（${SERVER_MARKER} 不对）。`, { code: UPGRADE_EXIT.verify });
    }
    const problem = releaseProblem(paths, dir);
    if (problem !== true) {
      throw new CliError(install
        ? `解开的 ${shownRelease(dir)} 不是完整的发布（${problem}）。`
        : `${shownRelease(dir)} 不是完整的发布（${problem}），不切换到它。它要是坏了：${direction === 'rollback' ? '换不回去，只能升级到一个完整的版本' : `你本人删掉这个目录，再运行一次，会重新下载`}。`, { code: UPGRADE_EXIT.verify });
    }
    if (!install) ctx.out(`${shownRelease(dir)} 已经装着，和它的发布清单一致：不用下载，直接用它。`);
    step(deps, 'installed');
    // 4, 5. The target's own answer, before anything is stopped.
    pre = await preflightTarget(ctx, deps, flags, { id, direction, dir, cfg, recipients });
    if (settings() !== settingsAtStart) throw new CliError(`${CONFIG_CHANGED}。`);
  } catch (e) {
    if (e?.cloCrash) throw e;
    // Nothing was stopped: the directory this run made, the work folder and the journal go. A directory that cannot
    // be removed keeps the journal, so --status names it and --abort tries again.
    removeWork(ctx, id);
    const gone = journal.createdTo && existsSync(releaseDir(paths, dir)) ? removeRelease(paths, dir) : true;
    if (gone) rmSync(journalFile(paths), { force: true });
    if (e instanceof CliError) throw new CliError(`${e.message}\n在用的版本照常运行，服务没有停。${gone ? '' : `没能删掉 ${shownRelease(dir)}：处理后 clo upgrade --abort，或者你本人删掉它。`}`, { code: e.exitCode ?? UPGRADE_EXIT.refused });
    throw e;
  }
  const { result, recipientsChanged } = pre;
  journal = updateJournal(ctx, journal, { schemaChange: result.schemaChange === true });
  ctx.out(`${direction === 'rollback' ? '上一个版本' : '目标版本'}的预检通过（配置有效，doctor 通过${recipientsChanged ? '；接收方或模型有变化，按模型变更处理' : '；接收方和模型没有变化'}）。现在停服务并切换。`);
  step(deps, 'preflighted');

  // Back to how it was, for a failure between the stop and the flip. The configuration is not yet touched when this
  // runs, so the service is started as it was; once it is touched the way back is the guarded one (abortSwitch).
  const putBack = (why) => {
    const notes = [];
    try {
      restoreLinksAndLock(ctx, journal);
    } catch {
      notes.push(`没能把 ${SHOWN_BASE} 里的链接或 versions.lock.json 放回去`);
    }
    if (journal.createdTo && !removeRelease(paths, dir)) notes.push(`没能删掉 ${shownRelease(dir)}，可以用 clo upgrade --prune --confirm 清掉`);
    removeWork(ctx, id);
    const restarted = wasActive && !notes.length ? startUnit(ctx) : null;
    journal = updateJournal(ctx, journal, { phase: 'aborted' });
    ctx.log('cli_upgrade_undone', { kind: direction });
    const lines = [`${label}没有做成（${why}），已经放回去：在用的还是 ${versionWord(here)}，配置和状态没有改。`];
    if (restarted === true) lines.push(`已重新启动 ${UNIT_SHORT}（systemctl --user status ${UNIT_SHORT} 和 clo status 确认）。`);
    else if (restarted === false) lines.push(`注意：${UNIT_SHORT} 没能重新启动。现在服务是停着的：查 journalctl --user -u ${UNIT_SHORT}，再 systemctl --user start ${UNIT_SHORT}。`);
    else if (wasActive) lines.push(`注意：服务没有重新启动。查清下面的问题后 systemctl --user start ${UNIT_SHORT}。`);
    else lines.push('切换前服务没有在运行，所以没有启动。');
    for (const n of notes) lines.push(`注意：${n}。`);
    return new CliError(lines.join('\n'), { code: wasActive && restarted !== true ? UPGRADE_EXIT.notRestarted : UPGRADE_EXIT.refused });
  };

  // 6. The switch. From here the service is touched.
  journal = updateJournal(ctx, journal, { phase: 'stopping' });
  if (!stopUnit(ctx)) throw putBack(`${UNIT_SHORT} 服务没有停下来`);
  step(deps, 'stopped');
  let touched = false;
  try {
    await withStartLock(ctx, async () => {
      await assertNothingRuns(ctx, deps);
      if (settings() !== settingsAtStart) throw new CliError(CONFIG_CHANGED);
      // 7. A copy of the database before a release that will migrate it starts. For the owner's manual recovery only.
      if (journal.schemaChange) {
        mkdirPrivate(backupsDirOf(paths));
        const name = `clo.db.before-${version ?? dir}-${id}`;
        const file = join(backupsDirOf(paths), name);
        const db = new DatabaseSync(paths.db);
        try {
          db.exec('PRAGMA busy_timeout=5000');
          db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
        } finally {
          db.close();
        }
        chmodSync(file, 0o600);
        journal = updateJournal(ctx, journal, { backup: name });
        step(deps, 'backed-up');
      }
      // 8. versions.lock.json: the target's file with this install's locks, the old content kept until the switch is
      // done. Then dry-run and the identity ack withheld, in the file the bot reads first and then in config.json:
      // a service that systemd restarts between the flip and the finish answers nobody.
      ensureInstallLock(ctx);
      const next = lockTextFor(releaseDir(paths, dir), readVersionsLock(paths));
      copyFileSync(paths.versionsLock, lockBeforeFile(paths, id));
      tryNarrowMode(lockBeforeFile(paths, id));
      writeAtomic(paths.versionsLock, next);
      step(deps, 'lock-rewritten');
      const now = readConfig(ctx);
      touched = true;
      journal = updateJournal(ctx, journal, { withheld: true });
      forceEffectiveDryRun(ctx);
      writeConfig(ctx, withheldConfig(now));
      step(deps, 'withheld');
      // 9. The flip: two renames. A READY counts for the finish only when it comes after this moment.
      setLink(paths, PREVIOUS_LINK, here.dir);
      step(deps, 'flip-half');
      setLink(paths, CURRENT_LINK, dir);
      journal = updateJournal(ctx, journal, { phase: 'switched', since: ctx.now() });
    });
  } catch (e) {
    if (e?.cloCrash) throw e;
    const why = e instanceof CliError ? e.message : `内部错误 ${e?.code ?? e?.constructor?.name}`;
    if (!touched) throw putBack(why);
    // The mode and the identity ack were already written down: the way back starts the old release dry-run and
    // puts live back only through the checks, as --abort does.
    ctx.err(`${label}没有做成（${why}）。配置已经改成 dry-run，现在按 clo upgrade --abort 的办法撤回。`);
    return abortSwitch(ctx, deps, journal, { wait, token: lock.token });
  }
  ctx.log('cli_upgrade_switched', { kind: direction });
  ctx.out(`已停止 ${UNIT_SHORT}，${SHOWN_BASE}/${CURRENT_LINK} 现在指向 ${dir}（${PREVIOUS_LINK} 指向 ${here.dir}）。模式先是 dry-run，由 ${versionWord({ dir, version })} 自己的程序收尾。`);
  step(deps, 'switched');
  // 10. The target's own code takes over, with the terminal.
  return runCurrentFinish(ctx, deps, { id, token: lock.token, wait });
}

function repoOf(ctx, flags) {
  if (flags['--repo'] !== undefined) {
    if (typeof flags['--repo'] !== 'string' || !REPO_RE.test(flags['--repo'])) throw usage('--repo 要写成 owner/name。');
    return flags['--repo'];
  }
  return markerOf(ctx.paths.repoRoot).repo;
}

const NO_REPO = `在用的版本的 ${SERVER_MARKER} 里没有写仓库（它不是从发布页的压缩包装的）。用 --repo <owner/name> 指明从哪个 GitHub 仓库下载，或者用 --file <压缩包> 升级已经下载好的压缩包。`;

// The latest final release's version, learned by the installer itself: it downloads the latest release's tarball into a
// temporary folder, runs every check and prints the top-level name. No other request is made.
function latestVersion(ctx, deps, repo) {
  const r = runInstaller(ctx, deps, ['--latest', '--verify-only', '--print-top', '--repo', repo]);
  const top = /^TOP=clo-server-(\S+)$/m.exec(r.stdout)?.[1] ?? null;
  if (r.status !== 0 || !VERSION_RE.test(top ?? '')) {
    const code = INSTALLER_EXITS[r.status] ?? UPGRADE_EXIT.refused;
    printLines(ctx, ctx.err, r.stderr);
    const why = r.status === 0 ? '发布的目录名不是版本号' : INSTALLER_WHY[code];
    // A download that fails is what "no final release yet" looks like; a refusal by the installer is something else.
    throw new CliError(code === UPGRADE_EXIT.download
      ? `查不到最新的正式发布（${why}）。还没有正式发布时就是这样：预发布要用 --version <标签> 指明。什么都没有改。`
      : `查不到最新的正式发布（${why}，见上面安装脚本的输出）。什么都没有改。`, { code });
  }
  return top;
}

async function cmdCheck(ctx, deps, flags) {
  assertXdg(ctx);
  // The installer refuses root too; said here, in this command's words.
  assertNotRoot(ctx, 'upgrade --check');
  assertNoEnvProxy(ctx);
  const repo = repoOf(ctx, flags);
  if (!repo) throw new CliError(NO_REPO);
  const current = markerOf(ctx.paths.repoRoot).version;
  const latest = latestVersion(ctx, deps, repo);
  ctx.out(`在用的版本：${current ?? '（这个发布没有版本号）'}`);
  ctx.out(`最新的正式发布：${latest}`);
  const cmp = current ? compareVersions(latest, current) : null;
  if (cmp === null) ctx.out('在用的发布没有版本号，比不了新旧。要升级，写明版本：clo upgrade --version <标签>。');
  else if (cmp > 0) ctx.out(`有更新的正式发布。要升级：clo upgrade（或 clo upgrade --version ${latest}）。`);
  else ctx.out('已经是最新的正式发布（预发布不算“最新”）。');
  ctx.out('只是查看，什么都没有改。程序不会自己检查或升级，只在你运行这条命令时才做。');
  ctx.out(INTEGRITY_NOTE);
  return UPGRADE_EXIT.ok;
}

// What upgrade and rollback refuse on before the lock is taken. Nothing is changed by any of them.
function assertMaySwitch(ctx, deps, what) {
  const unit = assertUpgradeHost(ctx, what);
  // An install that clo move export locked has given its state away: it does not switch versions either.
  assertNotMovedOut(ctx, (state) => deps.movedMessage(state, { refused: '这里不切换版本' }));
  assertNoUnfinished(ctx);
  assertNoEnvProxy(ctx);
  return unit;
}

async function cmdForward(ctx, deps, flags) {
  const wait = parseWait(flags);
  const unit = assertMaySwitch(ctx, deps, 'upgrade');
  const here = markerOf(ctx.paths.repoRoot);
  const file = typeof flags['--file'] === 'string' ? resolve(flags['--file']) : null;
  if (flags['--file'] !== undefined && !file) throw usage('--file 后面要写压缩包的路径。');
  if (file && flags['--version'] !== undefined) throw usage('--file 和 --version 不能一起用：--file 不下载，版本就是压缩包里的那个。');
  if (flags['--sha256-file'] !== undefined && (!file || typeof flags['--sha256-file'] !== 'string')) throw usage('--sha256-file 只和 --file 一起用，后面写校验文件的路径。');
  if (flags['--version'] !== undefined && (typeof flags['--version'] !== 'string' || !VERSION_RE.test(flags['--version']))) throw usage('--version 要写成 v1.0.0（正式发布）或 v1.0.0-rc1（预发布）这样。');
  const source = file ? ['--file', file, ...(flags['--sha256-file'] ? ['--sha256-file', resolve(flags['--sha256-file'])] : [])] : null;
  const id = randomBytes(8).toString('hex');

  return withUpgradeLock(ctx, id, async (lock) => {
    if (sweepWork(ctx, id)) ctx.out(`清掉了以前中断的切换留在 ${SHOWN_STATE}/upgrade/ 下的临时文件夹。`);
    // 1. Which version. A version that is already under releases/ needs no repository and no download.
    let version = flags['--version'] ?? null;
    let repo = null;
    const needRepo = () => {
      repo = repoOf(ctx, flags);
      if (!repo) throw new CliError(NO_REPO);
    };
    if (file) {
      const r = runInstaller(ctx, deps, [...source, '--verify-only', '--print-top']);
      const top = /^TOP=clo-server-(\S+)$/m.exec(r.stdout)?.[1] ?? null;
      if (r.status !== 0) {
        printLines(ctx, ctx.err, r.stderr);
        const code = INSTALLER_EXITS[r.status] ?? UPGRADE_EXIT.refused;
        throw new CliError(`压缩包没有通过核对（${INSTALLER_WHY[code]}）。什么都没有改，服务没有停。`, { code });
      }
      if (!VERSION_RE.test(top ?? '')) throw new CliError('这个压缩包不是带版本号的发布（顶层目录不是 clo-server-v…）。clo upgrade 只升到带版本号的发布。什么都没有改。');
      version = top;
    } else if (!version) {
      if (!here.version) throw new CliError('在用的发布没有版本号，比不了新旧。写明要升到哪一版：clo upgrade --version <标签>。');
      needRepo();
      version = latestVersion(ctx, deps, repo);
      const cmp = compareVersions(version, here.version);
      if (cmp === 0) {
        ctx.out(`已经是最新的正式发布（${here.version}），什么都没有改。`);
        return UPGRADE_EXIT.ok;
      }
      if (cmp < 0) {
        ctx.out(`在用的版本（${here.version}）比最新的正式发布（${version}）还新，什么都没有改。`);
        return UPGRADE_EXIT.ok;
      }
    }
    if (here.version) {
      const cmp = compareVersions(version, here.version);
      if (cmp === 0) throw new CliError(`在用的已经是 ${version}，不重装同一个版本。什么都没有改。`);
      if (cmp < 0) throw new CliError(`${version} 比在用的 ${here.version} 旧。clo upgrade 不往回装：要回到上一个版本，用 clo upgrade --rollback（旧版本读不了更新的数据库时会拒绝）。什么都没有改。`);
    }
    const dir = `clo-server-${version}`;
    const installed = existsSync(releaseDir(ctx.paths, dir));
    if (!installed && !file) needRepo();
    ctx.out(`升级：${here.version ?? basename(ctx.paths.repoRoot)} → ${version}。${installed ? `${shownRelease(dir)} 已经在了，不重新下载。` : `新版本解到 ${shownRelease(dir)}。`}配置和状态不动，在用的版本目录也不动。`);
    return switchTo(ctx, deps, flags, { id, direction: 'upgrade', dir, version, install: installed ? null : (source ?? ['--version', version, '--repo', repo]), unit, wait, lock });
  });
}

async function cmdRollback(ctx, deps, flags) {
  const wait = parseWait(flags);
  const unit = assertMaySwitch(ctx, deps, 'upgrade --rollback');
  const prev = linkOf(ctx.paths, PREVIOUS_LINK);
  if (!prev.present) throw new CliError(`没有上一个版本（${SHOWN_BASE}/${PREVIOUS_LINK} 不存在：这份安装还没有升级过），没有可以回滚到的版本。什么都没有改。`);
  if (!prev.dir) throw new CliError(`${SHOWN_BASE}/${PREVIOUS_LINK} 指向的目录不在了（或者不在 ${RELEASES_DIR}/ 下），回滚不了。要用那个版本：clo upgrade --version <那个版本>（旧于在用的版本时不行）。什么都没有改。`);
  if (prev.dir === basename(ctx.paths.repoRoot)) throw new CliError(`${PREVIOUS_LINK} 和 ${CURRENT_LINK} 指的是同一个版本，没有可以回滚到的版本。什么都没有改。`);
  const here = markerOf(ctx.paths.repoRoot);
  const there = markerOf(releaseDir(ctx.paths, prev.dir));
  const id = randomBytes(8).toString('hex');
  return withUpgradeLock(ctx, id, async (lock) => {
    if (sweepWork(ctx, id)) ctx.out(`清掉了以前中断的切换留在 ${SHOWN_STATE}/upgrade/ 下的临时文件夹。`);
    ctx.out(`回滚：${here.version ?? basename(ctx.paths.repoRoot)} → ${there.version ?? prev.dir}（${SHOWN_BASE}/${PREVIOUS_LINK} 指的那个版本）。配置和状态只有一份，用的还是现在的（账本、去重、计数、未结算、锁存都不动）；不下载任何东西。`);
    return switchTo(ctx, deps, flags, { id, direction: 'rollback', dir: prev.dir, version: there.version, install: null, unit, wait, lock });
  });
}

// ---- the release that is current after the flip ----

function recordModelChange(ctx, { from, to, qqPlatformNotified }) {
  const file = readVersionsLock(ctx.paths) ?? {};
  const history = file.models?.changes ?? [];
  history.push({ at: new Date(ctx.now()).toISOString(), kind: 'upgrade', from, to, qqPlatformNotified });
  file.models = { ...file.models, changes: history };
  writeAtomic(ctx.paths.versionsLock, `${JSON.stringify(file, null, 2)}\n`);
}

function readyState(ctx, since) {
  return withStore(ctx, (store) => {
    const num = (k) => {
      const v = store.getControl(k);
      return v === null ? null : Number(v);
    };
    const beat = num('heartbeat_at');
    const readyAt = num('last_ready_at');
    return {
      ready: store.getControl('connected') === 'true' && readyAt !== null && readyAt >= since && beat !== null && ctx.now() - beat <= HEARTBEAT_FRESH_MS
        && Boolean(store.getControl('ready_username')) && store.getControl('gateway_key') !== null,
      username: store.getControl('ready_username'),
      latch: store.getControl('terminal_close'),
    };
  });
}

// The mode and the identity ack as they are now, in words. Reads only; a config that cannot be read says so.
function whereNow(ctx) {
  try {
    const cfg = readConfig(ctx);
    const live = cfg.mode === 'live' && readEffective(ctx)?.mode === 'live';
    const acked = Boolean(cfg.qq?.appId) && cfg.acks?.identityConfirmedAppId === cfg.qq.appId;
    return `现在的模式是 ${live ? 'live' : 'dry-run'}，${acked ? '机器人身份已确认' : '身份确认还没恢复'}`;
  } catch {
    return '现在的模式读不出来（config.json 读不了）';
  }
}

// Step 10 of a switch, each part safe to run again: the recipients this release sends to and what they mean for the
// notices and D3, apply, doctor, the service, the wait for READY, the identity, the D3 question, the mode. The journal
// ends 'done', or 'aborted' when this is the way back of an --abort (undo). Returns 0, 26 (not finished; clo upgrade
// --continue comes back here) or 27 (finished, but the mode stays dry-run for a reason the output names).
async function finishSwitch(ctx, deps, { wait, first = false }) {
  let journal = readJournal(ctx);
  if (!journal || journal.unreadable || journal.phase !== 'switched') throw new CliError('没有等着收尾的切换。');
  const undo = journal.undo === true;
  const side = undo ? journal.from : journal.to;
  const left = undo ? journal.to : journal.from;
  if (basename(ctx.paths.repoRoot) !== side.dir) throw new CliError(`升级记录说现在该由 ${side.dir} 收尾，但 ${SHOWN_BASE}/${CURRENT_LINK} 指的不是它（链接被手动改过）。没有接着做：先 clo upgrade --status。`);
  const sleep = deps.sleep ?? realSleep;
  const again = '处理好以后运行 clo upgrade --continue；现在在哪一步：clo upgrade --status。';

  // a. Who receives the text with this release's own render, against what the journal says the configuration was
  // last settled for. A change is a model change: notices cleared, D3 moved to the new set's record.
  try {
    const cfg = readConfig(ctx);
    const mineEffective = assertApplicable(ctx, cfg).effective;
    const mine = recipientsOf(mineEffective);
    const settledFor = journal.settledFor ?? journal.recipients;
    const changedNow = !sameRecipients(settledFor, mine);
    if (journal.settled !== true || changedNow) {
      const report = {};
      const next = recipientsConfig(cfg, { recipientsChanged: changedNow, from: settledFor, to: mine, toSettled: Boolean(d3SetOfEffective(mineEffective)), at: new Date(ctx.now()).toISOString(), report });
      if (JSON.stringify(next) !== JSON.stringify(cfg)) writeConfig(ctx, next);
      if (changedNow) {
        withStore(ctx, (store) => store.clearNotices(null));
        recordModelChange(ctx, { from: settledFor, to: mine, qqPlatformNotified: journal.confirmed?.qqPlatformNotified === true });
      }
      journal = updateJournal(ctx, journal, { settled: true, settledFor: mine, noticesCleared: journal.noticesCleared === true || changedNow, d3: report.d3 ?? journal.d3 ?? null });
    }
    journal = updateJournal(ctx, journal, { recipientsChanged: !sameRecipients(journal.recipients, mine) });
    step(deps, 'finish-settled');
    // b. The render this release runs on. Every start applies too; this one is for the doctor below.
    deps.apply(ctx, readConfig(ctx));
  } catch (e) {
    if (e?.cloCrash || !(e instanceof CliError)) throw e;
    ctx.err(`${e.message}\n这一版生成不了运行配置，服务没有启动。${again}`);
    return UPGRADE_EXIT.pending;
  }
  const recipientsChanged = journal.recipientsChanged === true;

  // c. This release's own doctor on the live files.
  const report = runDoctor(ctx, { level: FULL_LEVEL });
  if (!report.ok) {
    ctx.out(formatDoctor(report));
    ctx.err(`doctor 没有通过，服务没有启动。${again}`);
    return UPGRADE_EXIT.pending;
  }

  // d. The service. The unit file is not touched: it names current, which now is this release.
  const latch = readyState(ctx, journal.since ?? 0).latch;
  if (latch !== null) ctx.out(`clo.db 里锁存着关闭码 ${latch}：可洛不会连接。`);
  const running = RUNNING_STATES.includes(unitState(ctx).active);
  const start = latch === null && (first ? journal.wasActive === true : true);
  if (!running) {
    if (!start) {
      ctx.out(latch !== null
        ? `服务没有启动。先处理完平台那边的事，clo ack terminal，再 systemctl --user start ${UNIT_SHORT}，然后 clo upgrade --continue。`
        : '切换前服务没有在运行，所以没有启动。要核对身份和模式：clo upgrade --continue（它会启动服务）。');
      return UPGRADE_EXIT.pending;
    }
    // The mark for "READY after this": set before the start is asked for.
    journal = updateJournal(ctx, journal, { since: ctx.now() });
    if (!startUnit(ctx)) {
      ctx.err(`${UNIT_SHORT} 服务没有启动起来。查 journalctl --user -u ${UNIT_SHORT}。${again}`);
      return UPGRADE_EXIT.pending;
    }
  }
  step(deps, 'finish-started');

  // e. READY: connected, a READY after the switch, a fresh heartbeat, the username and the Key record.
  ctx.out(`等可洛连上并收到 READY（最多 ${wait} 秒）。`);
  const since = journal.since ?? 0;
  const end = ctx.now() + wait * 1000;
  let seen = readyState(ctx, since);
  while (!seen.ready && ctx.now() < end) {
    if (seen.latch !== null || unitActiveWord(ctx) === 'failed') break;
    await sleep(POLL_MS);
    seen = readyState(ctx, since);
  }
  if (!seen.ready) {
    ctx.err(seen.latch !== null
      ? `平台关闭了连接（关闭码 ${seen.latch}），可洛不会重连。处理完平台那边的事，clo ack terminal，systemctl --user start ${UNIT_SHORT}。${again}`
      : `还没有连上（或服务启动失败）。看 journalctl --user -u ${UNIT_SHORT} 和 clo status。${whereNow(ctx)}。${again}`);
    return UPGRADE_EXIT.pending;
  }

  // f. Identity, then D3, then the mode.
  const notes = [];
  let cfg = readConfig(ctx);
  const appId = cfg.qq?.appId ?? '';
  const wasAcked = Boolean(journal.identity?.appId);
  let identityOk = Boolean(appId) && cfg.acks?.identityConfirmedAppId === appId;
  if (!identityOk && wasAcked && journal.identity.appId === appId && journal.identity.username && journal.identity.username === seen.username) {
    cfg.acks = { ...cfg.acks, identityConfirmedAppId: appId, identityConfirmedUsername: seen.username };
    writeConfig(ctx, cfg);
    deps.apply(ctx, cfg);
    identityOk = true;
    ctx.out(`机器人身份确认已保留：AppID 和平台返回的 READY 用户名（${seen.username}）都和你确认过的一样。`);
  } else if (!identityOk && wasAcked) {
    notes.push(journal.identity.username
      ? `机器人身份确认没有保留：平台这次返回的 READY 用户名是 ${seen.username}，和你确认过的不一样（或 AppID 变了）。看 clo status 核对后 clo ack identity。`
      : `机器人身份确认没有保留：之前那次确认没有记下 READY 用户名（确认时还没连上过），比不了。看 clo status 核对用户名（现在是 ${seen.username}）后 clo ack identity。`);
  }
  // Whether the models are settled (a lock that matches config.json): if not, no D3 can count or be recorded until
  // they are, whatever records are kept.
  const settledNow = Boolean(d3SetOfConfig(ctx, readConfig(ctx)));
  const d3 = journal.d3 ?? null;
  if (!recipientsChanged) {
    const kept = !d3 || (!d3.legacyDropped && !d3.strayDropped);
    if (journal.noticesCleared === true) ctx.out('接收方和模型现在和切换前一样，但中途变过一次，每个群的“已告知”已经清除，要重新告知。');
    else ctx.out(kept ? '每个群的“已告知”和 D3 记录保留：对话接口、模型和搜索接口都没有变。' : '每个群的“已告知”保留：对话接口、模型和搜索接口都没有变。');
    if (!settledNow) ctx.out(`D3：但接收方组合还定不下来（模型没锁定，或 config.json 的模型和锁定的不一致），现在没有 D3；按组合记下的记录都还在，组合定下来后它自己的那条照样适用。${D3_NEEDS_LOCK}。`);
  }
  if (d3?.migrated) ctx.out('以前的版本记的那条 D3（只有 acks.d3，没有按组合记）已记到切换前在用的那个接收方组合下。');
  if (d3?.legacyDropped) ctx.out('以前的版本记的那条 D3（只有 acks.d3）定不下是给哪个接收方组合记的（接收方变了，或模型还没锁定），没有保留，已清除；live 之前要重新 clo ack d3 <决定>。');
  if (d3?.strayDropped) ctx.out('config.json 里的 acks.d3 不是任何接收方组合的记录（手改过，或是开发中的版本留下的），不算数，已清除；按组合记下的记录没有动。');
  // D3 missing and the owner at a terminal: the §4.2 points, and the decision typed in (DECISIONS.md, 用户定的
  // （2026-12-14，告知、D3、安装向导和运维）). Before the live check, so a recorded D3 lets live come back; after a change
  // of recipients the mode stays dry-run anyway. Without a terminal nothing is asked.
  const term = { interactive: deps.isTTY ?? ctx.interactive, readLine: deps.readLine ?? ctx.readLine };
  const d3Counts = () => {
    const c = readConfig(ctx);
    const { current, legacyHome } = d3SetsOf(ctx, c);
    return Boolean(d3InForce(c, current, legacyHome));
  };
  const d3Asked = !d3Counts() && term.interactive;
  const d3Now = d3Asked ? promptD3IfMissing(ctx, term) : d3Counts();
  if (d3Now && d3Asked) deps.apply(ctx, readConfig(ctx));
  if (recipientsChanged) {
    // D3 is kept per recipient set (DECISIONS.md, 用户定的（2026-12-15，D3 按接收方组合记录）): present without a
    // question means the new set's own earlier record applies.
    const d3Text = d3Now
      ? (d3Asked ? 'D3 已按你刚才输入的重新记录' : 'D3 用的是新组合以前的记录，不用重新记录，clo d3 list 可以查看')
      : null;
    notes.push(d3Text
      ? `接收方或模型变了，已按模型变更清除每个群的“已告知”（${d3Text}）：按新的接收方重新告知各群（live 后在群里 @可洛 发 /clo notice，或你本人告知后 clo group notice-done <群>）。`
      : `接收方或模型变了，已按模型变更清除每个群的“已告知”；新的接收方组合没有 D3 记录（${(d3?.fromHasRecord ?? d3?.kept) ? '原来那个组合的记录留在原来的组合下，换回那个组合时照样适用' : '原来那个组合也没有'}）：按新的接收方重新告知各群（live 后在群里 @可洛 发 /clo notice，或你本人告知后 clo group notice-done <群>），${settledNow ? '再 clo ack d3 <决定>' : '新的组合还定不下来（模型没锁定，或 config.json 的模型和锁定的不一致）：先锁定模型（clo model refresh / clo model lock …），再 clo ack d3 <决定>'}。`);
  }
  let live = false;
  // The journal as it is now: a clo mode run in another terminal during the wait settles the question.
  const stored = readJournal(ctx);
  const decided = stored?.id === journal.id && stored.modeDecided === true;
  const priorMode = decided ? 'dry-run' : journal.priorMode;
  if (priorMode === 'live') {
    if (identityOk && !recipientsChanged) {
      const r = await deps.tryEnterLive(ctx, { source: 'upgrade' });
      live = r.ok;
      if (!r.ok) notes.push(['切换前是 live，但现在 live 的前置条件有没满足的，所以留在 dry-run：', ...r.lines, '处理好以后 clo mode live。'].join('\n'));
    } else {
      notes.push('切换前是 live。上面的事做完之前留在 dry-run；做完后 clo mode live。');
    }
  }
  cfg = readConfig(ctx);
  // g. Done: the saved versions.lock.json and the work folder go, the journal closes.
  rmSync(lockBeforeFile(ctx.paths, journal.id), { force: true });
  removeWork(ctx, journal.id);
  journal = updateJournal(ctx, journal, { phase: undo ? 'aborted' : 'done' });
  ctx.log('cli_upgrade_done', { kind: undo ? 'abort' : journal.direction, state: live ? 'live' : 'dry-run' });

  const word = directionWord(journal);
  ctx.out(undo
    ? `已撤回没做完的${word}（${journal.id}）：现在运行的还是 ${versionWord(side)}。服务单元没有改过。`
    : `${word}完成：现在运行的是 ${versionWord(side)}（${SHOWN_BASE}/${CURRENT_LINK} 指向 ${RELEASES_DIR}/${side.dir}）。服务单元没有改，配置和状态还是原来那一份。`);
  if (decided) ctx.out(`模式：${cfg.mode === 'live' && readEffective(ctx)?.mode === 'live' ? 'live' : 'dry-run'}（切换之后你自己用 clo mode 定过，这里没有改）。`);
  else {
    ctx.out(journal.priorMode === 'live'
      ? (live ? '模式：live（和之前一样；重新检查了 clo mode live 的全部前置条件，都通过）。可洛会回复准入群里的 @，这会产生费用。' : '模式：dry-run（之前是 live，见下面）。')
      : '模式：dry-run（和之前一样）。');
  }
  for (const n of notes) ctx.out(n);
  if (undo) {
    ctx.out(`${versionWord(left)} 的目录${journal.createdTo && !existsSync(releaseDir(ctx.paths, left.dir)) ? '已经删掉' : `还在 ${RELEASES_DIR}/ 下，不会运行；可以再 clo upgrade --version ${left.version ?? '<那个版本>'} 试一次（不用重新下载），不要了就 clo upgrade --prune`}。`);
  } else {
    if (journal.backup) ctx.out(`这次切换改了数据库格式。切换前的数据库备份在 ${SHOWN_STATE}/backups/${journal.backup}，只供手动救急：没有命令会用它；手动换回它会丢掉之后写的账本、去重记录和计数。回到 ${versionWord(left)} 会被它自己的预检拒绝。不需要以后可以手动删掉这个备份。`);
    ctx.out(journal.direction === 'rollback'
      ? `刚离开的 ${versionWord(left)} 还在 ${RELEASES_DIR}/ 下，不会运行。要再用它：clo upgrade --version ${left.version ?? '<那个版本>'}（不用重新下载，也不用删任何东西），或者再 clo upgrade --rollback 一次。不带 --version 时升到的是最新的正式发布；预发布（-rcN）只能用 --version 指明。`
      : `上一个版本 ${versionWord(left)} 还在 ${RELEASES_DIR}/ 下，不会运行。要换回去：clo upgrade --rollback。`);
    ctx.out('不再需要的旧版本：clo upgrade --prune 列出，clo upgrade --prune --confirm 删除（在用的和上一个版本不会删）。');
  }
  if (!d3Counts() && !recipientsChanged && d3Asked && settledNow) ctx.out('D3 还没有记录（QQ 协议 §4.2 的决定要由你本人做出）：clo ack d3 <决定>。');
  ctx.out(FEW_REAL_RUNS);
  return notes.length ? UPGRADE_EXIT.dryRun : UPGRADE_EXIT.ok;
}

// upgrade finish: run by the release that ran the switch, through <base>/current/bin/clo, so that the code that
// finishes is the code that now runs. Only as a step of a running clo upgrade, which holds the per-user lock.
async function cmdFinish(ctx, deps, flags) {
  assertXdg(ctx);
  assertServiceHost(ctx, 'upgrade');
  const wait = parseWait(flags);
  const id = typeof flags['--id'] === 'string' && ID_RE.test(flags['--id']) ? flags['--id'] : null;
  const token = typeof flags['--lock-token'] === 'string' ? flags['--lock-token'] : null;
  const BY_HAND = 'upgrade finish 是 clo upgrade 在两个版本之间用的，不用手动运行。切换没收尾时用 clo upgrade --continue。';
  if (!id || !token) throw new CliError(BY_HAND);
  let held = null;
  try {
    held = JSON.parse(readFileSync(upgradeLockFile(ctx.paths), 'utf8'));
  } catch {
    // No lock, or one that cannot be read: refused below.
  }
  if (!held || held.token !== token || held.id !== id) throw new CliError(`没有对得上的升级锁：${BY_HAND}`);
  const journal = readJournal(ctx);
  if (!journal || journal.unreadable || journal.id !== id || journal.phase !== 'switched') throw new CliError(`升级记录里没有等着收尾的这次切换（${id}）。${BY_HAND}`);
  return finishSwitch(ctx, deps, { wait, first: true });
}

async function cmdContinue(ctx, deps, flags) {
  const wait = parseWait(flags);
  assertXdg(ctx);
  assertServiceHost(ctx, 'upgrade --continue');
  const journal = readJournal(ctx);
  if (journal?.unreadable) throw new CliError(`升级记录读不出来（${SHOWN_STATE}/runtime/clo/upgrade.json），不接着做。先 clo upgrade --status。`);
  if (!journal || journal.phase !== 'switched') {
    throw new CliError(journal && OPEN_PHASES.includes(journal.phase)
      ? `上次的${directionWord(journal)}（${journal.id}）还没有切换过去（停在“${journal.phase}”），没有可以接着做的：用 clo upgrade --abort 撤回，再重新运行。`
      : '没有等着收尾的切换。');
  }
  return withUpgradeLock(ctx, journal.id, () => finishSwitch(ctx, deps, { wait }));
}

// ---- abort, prune, status ----

// The way back of a switch that did not complete. Called under the upgrade lock (token: this run's). The links and
// versions.lock.json go back first. When the mode and the identity ack were not yet written down, the service is
// started as it was. When they were, the release that is current again finishes the guarded way: dry-run, READY, the
// identity, and live only through the check list.
async function abortSwitch(ctx, deps, journal, { wait, token }) {
  const { paths } = ctx;
  const word = directionWord(journal);
  const wasSwitched = journal.phase === 'switched';
  await withStartLock(ctx, async () => {
    await assertNothingRuns(ctx, deps);
    restoreLinksAndLock(ctx, journal);
  });
  step(deps, 'abort-restored');
  const notes = [];
  // A directory this run unpacked and never ran goes; one that was switched to stays for --prune (it may have run).
  if (journal.createdTo && !wasSwitched && existsSync(releaseDir(paths, journal.to.dir)) && !removeRelease(paths, journal.to.dir)) {
    notes.push(`没能删掉 ${shownRelease(journal.to.dir)}，可以用 clo upgrade --prune --confirm 清掉`);
  }
  if (journal.withheld !== true) {
    removeWork(ctx, journal.id);
    updateJournal(ctx, journal, { phase: 'aborted' });
    ctx.log('cli_upgrade_abort', { kind: journal.direction });
    ctx.out(`已撤回没做完的${word}（${journal.id}）：在用的还是 ${versionWord(journal.from)}，配置和状态没有改。`);
    for (const n of notes) ctx.out(`注意：${n}。`);
    if (!journal.wasActive) {
      ctx.out(`切换前服务没有在运行，所以没有启动。要启动：systemctl --user start ${UNIT_SHORT}。`);
      return UPGRADE_EXIT.ok;
    }
    if (RUNNING_STATES.includes(unitState(ctx).active) || startUnit(ctx)) {
      ctx.out(`${UNIT_SHORT} 在运行。用 clo status 确认。`);
      return UPGRADE_EXIT.ok;
    }
    ctx.err(`撤回做完了，但 ${UNIT_SHORT} 没能启动，现在服务是停着的：查 journalctl --user -u ${UNIT_SHORT}，再 systemctl --user start ${UNIT_SHORT}。`);
    return UPGRADE_EXIT.notRestarted;
  }
  for (const n of notes) ctx.out(`注意：${n}。`);
  updateJournal(ctx, journal, { phase: 'switched', undo: true, since: ctx.now() });
  ctx.log('cli_upgrade_abort', { kind: journal.direction });
  ctx.out(`${SHOWN_BASE}/${CURRENT_LINK} 已经指回 ${journal.from.dir}，versions.lock.json 已经放回去。模式是 dry-run；由 ${versionWord(journal.from)} 自己的程序收尾（启动、等 READY、核对身份，全部检查通过才回到 live）。`);
  return runCurrentFinish(ctx, deps, { id: journal.id, token, wait });
}

async function cmdAbort(ctx, deps, flags) {
  const wait = parseWait(flags);
  assertXdg(ctx);
  assertServiceHost(ctx, 'upgrade --abort');
  const journal = readJournal(ctx);
  if (!journal || journal.unreadable || !OPEN_PHASES.includes(journal.phase)) throw new CliError('没有停在半路的升级或回滚，没有要撤回的。');
  const { id } = journal;
  const word = directionWord(journal);
  if (journal.phase === 'switched' && journal.undo === true) throw new CliError(`这次${word}（${id}）已经撤回到 ${versionWord(journal.from)}，只差收尾：clo upgrade --continue。`);
  if (journal.phase === 'staged') {
    // The service was never touched and nothing but a directory and a work folder was made.
    return withUpgradeLock(ctx, id, async () => {
      if (journal.createdTo && existsSync(releaseDir(ctx.paths, journal.to.dir)) && !removeRelease(ctx.paths, journal.to.dir)) {
        throw new CliError(`没能删掉 ${shownRelease(journal.to.dir)}。处理后再运行 clo upgrade --abort。`);
      }
      removeWork(ctx, id);
      updateJournal(ctx, journal, { phase: 'aborted' });
      ctx.log('cli_upgrade_abort', { kind: journal.direction });
      ctx.out(`已撤回没做完的${word}（${id}）：它在停服务之前就中断了，在用的版本、配置和状态都没有受影响，服务没有动。${journal.createdTo ? `这次解开的 ${shownRelease(journal.to.dir)} 已删掉。` : ''}`);
      return UPGRADE_EXIT.ok;
    });
  }
  // Once the target has migrated the database the release left cannot read it: there is no way back but forward.
  let dbVersion = null;
  try {
    dbVersion = userVersionOf(ctx.paths.db);
  } catch {
    // Refused below: a database that cannot be read is not handed to an older release.
  }
  if (!Number.isInteger(dbVersion) || !Number.isInteger(journal.schemaFrom) || dbVersion > journal.schemaFrom) {
    throw new CliError(Number.isInteger(dbVersion)
      ? `${versionWord(journal.to)} 已经把数据库升到了版本 ${dbVersion}（切换前是 ${journal.schemaFrom ?? '读不出来'}），${versionWord(journal.from)} 读不了它：不撤回。只能接着做：clo upgrade --continue。${journal.backup ? `切换前的备份在 ${SHOWN_STATE}/backups/${journal.backup}，只供手动救急。` : ''}`
      : '读不出数据库版本，不撤回。先 clo upgrade --status。');
  }
  return withUpgradeLock(ctx, id, async (lock) => {
    // Whatever runs now runs on the state the links are about to be changed under: it stops first.
    const unit = unitState(ctx);
    if (!['inactive', 'failed'].includes(unit.active) && !stopUnit(ctx)) throw new CliError(`${UNIT_SHORT} 服务没有停下来（${unit.active}），不撤回。先 systemctl --user stop ${UNIT_SHORT}，再运行 clo upgrade --abort。`);
    return abortSwitch(ctx, deps, journal, { wait, token: lock.token });
  });
}

// What is under releases/: { candidates, kept, foreign }. candidates: release directories neither link points to.
// Only a real directory whose name is a release's and that holds the release marker counts; anything else is foreign
// and is never touched.
function releasesOf(paths) {
  const keep = [linkOf(paths, CURRENT_LINK).dir, linkOf(paths, PREVIOUS_LINK).dir].filter(Boolean);
  const out = { candidates: [], kept: [], foreign: [] };
  let entries = [];
  try {
    entries = readdirSync(releasesDir(paths), { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const isRelease = e.isDirectory() && DIR_RE.test(e.name) && lstatSync(join(releasesDir(paths), e.name, SERVER_MARKER), { throwIfNoEntry: false })?.isFile() === true;
    if (keep.includes(e.name)) out.kept.push(e.name);
    else if (isRelease) out.candidates.push(e.name);
    else out.foreign.push(e.name);
  }
  return out;
}

// Lists the releases that are neither current nor previous; deletes them only with --confirm. Never the
// configuration, the state or the backups.
async function cmdPrune(ctx, flags) {
  assertXdg(ctx);
  assertNotRoot(ctx, 'upgrade --prune');
  assertNoUnfinished(ctx);
  const list = () => {
    const found = releasesOf(ctx.paths);
    ctx.out(`在用的和上一个版本（不会删）：${found.kept.join('、') || '（读不出来）'}。`);
    if (found.foreign.length) ctx.out(`${RELEASES_DIR}/ 下不是版本目录的东西（没有动，也不会删）：${found.foreign.join('、')}。`);
    return found;
  };
  if (flags['--confirm'] !== true) {
    const found = list();
    ctx.out(found.candidates.length
      ? `可以删的旧版本：${found.candidates.join('、')}。什么都没有删。要删：clo upgrade --prune --confirm。`
      : '没有可以删的旧版本。什么都没有删。');
    return UPGRADE_EXIT.ok;
  }
  return withUpgradeLock(ctx, randomBytes(8).toString('hex'), async () => {
    assertNoUnfinished(ctx);
    const found = list();
    if (!found.candidates.length) {
      ctx.out('没有可以删的旧版本。');
      return UPGRADE_EXIT.ok;
    }
    const failed = found.candidates.filter((name) => !removeRelease(ctx.paths, name));
    const gone = found.candidates.filter((name) => !failed.includes(name));
    ctx.log('cli_upgrade_prune', { count: gone.length });
    if (gone.length) ctx.out(`已删掉：${gone.join('、')}。配置、状态和 ${SHOWN_STATE}/backups/ 里的备份都没有动。`);
    if (failed.length) throw new CliError(`没能删掉：${failed.join('、')}。`);
    return UPGRADE_EXIT.ok;
  });
}

function backupsOf(paths) {
  try {
    return readdirSync(backupsDirOf(paths)).filter((n) => n.startsWith('clo.db.before-')).sort();
  } catch {
    return [];
  }
}

// Where a switch stands in this install, for clo status and clo upgrade --status. Reads only; no ID of the bot, a
// group or a person and no path under the home directory is in any line.
export function upgradeStatusLines(ctx) {
  const lines = [];
  if (!isXdgLayout(ctx)) return lines;
  const journal = readJournal(ctx);
  if (journal?.unreadable) return [`升级：升级记录读不出来（${SHOWN_STATE}/runtime/clo/upgrade.json）。`];
  if (journal && OPEN_PHASES.includes(journal.phase)) {
    const what = `${directionWord(journal)}（${journal.id}，${versionWord(journal.from)} → ${versionWord(journal.to)}）`;
    if (journal.phase === 'staged') {
      lines.push(`升级：上次的${what}在停服务之前就中断了（下载、安装或预检的时候），在用的版本没有受影响。clo upgrade --abort 清理（${journal.createdTo ? `会删掉这次解开的 ${RELEASES_DIR}/${journal.to.dir}` : '不删任何目录'}），再重新运行。`);
    } else if (journal.phase === 'stopping') {
      lines.push(`升级：上次的${what}停在“服务已停、还没切换完”。clo upgrade --abort 撤回到 ${versionWord(journal.from)}${journal.wasActive ? '并重新启动服务' : '（服务原来就停着）'}${journal.withheld ? '；模式已经先改成了 dry-run，撤回时全部检查通过才回到 live' : ''}。`);
    } else if (journal.undo === true) {
      lines.push(`升级：上次的${what}已经撤回到 ${versionWord(journal.from)}，还没收尾。${whereNow(ctx)}。接着做：clo upgrade --continue。`);
    } else {
      lines.push(`升级：${what}已经切换过去，还没收尾。${whereNow(ctx)}${journal.modeDecided === true ? '（模式是你之后自己用 clo mode 定的，收尾时不会改）' : ''}。接着做：clo upgrade --continue；要撤回到 ${versionWord(journal.from)}：clo upgrade --abort。`);
    }
    return lines;
  }
  const prev = linkOf(ctx.paths, PREVIOUS_LINK);
  if (prev.dir) lines.push(`升级：上一个版本是 ${prev.dir}，可以用 clo upgrade --rollback 换回去（它读不了现在的数据库时会拒绝）。`);
  else if (prev.present) lines.push(`升级：${SHOWN_BASE}/${PREVIOUS_LINK} 指向的目录不在了，换不回上一个版本。`);
  return lines;
}

function cmdStatus(ctx) {
  assertXdg(ctx);
  const { paths } = ctx;
  const here = markerOf(paths.repoRoot);
  ctx.out(`程序：${SHOWN_BASE}（配置 ~/.config/clo-qq，状态 ${SHOWN_STATE}）。`);
  ctx.out(`在用的版本（${CURRENT_LINK}）：${basename(paths.repoRoot)}${here.repo ? `，来自 ${here.repo}` : ''}。`);
  const prev = linkOf(paths, PREVIOUS_LINK);
  ctx.out(`上一个版本（${PREVIOUS_LINK}）：${prev.dir ?? (prev.present ? '指向的目录不在了' : '没有（还没有升级过）')}。`);
  const found = releasesOf(paths);
  ctx.out(`装着的版本：${[...found.kept, ...found.candidates].sort().join('、') || '（读不出来）'}${found.candidates.length ? `；其中不在用的 ${found.candidates.length} 个可以用 clo upgrade --prune 清理` : ''}${found.foreign.length ? `；${RELEASES_DIR}/ 下还有不是版本目录的东西（没有动）：${found.foreign.join('、')}` : ''}。`);
  const unit = unitState(ctx);
  ctx.out(unit.installed
    ? `服务单元：${unitNamesRoot(unit, paths.unitRoot) ? `指向 ${SHOWN_BASE}/${CURRENT_LINK}` : '指向的不是这一份安装'}，状态 ${unit.active}。`
    : '服务单元：没有安装。');
  const lines = upgradeStatusLines(ctx);
  const journal = readJournal(ctx);
  if (lines.length) lines.forEach((l) => ctx.out(l));
  if (!journal) ctx.out('升级记录：没有（这份安装还没有切换过版本）。');
  else if (!journal.unreadable && !OPEN_PHASES.includes(journal.phase)) {
    ctx.out(`升级记录：最近一次是${directionWord(journal)}（${journal.id}，${versionWord(journal.from)} → ${versionWord(journal.to)}），${journal.phase === 'done' ? '已做完' : '已撤回'}，${journal.at}。没有进行中或没收尾的切换。`);
  }
  const backups = backupsOf(paths);
  ctx.out(backups.length
    ? `数据库备份（${SHOWN_STATE}/backups/，改数据库格式的升级之前留的，只供手动救急，没有命令会用或删它们，不需要了可以手动删）：${backups.join('、')}。`
    : '数据库备份：没有。');
  return UPGRADE_EXIT.ok;
}

// deps (from clo.mjs): apply, tryEnterLive, inspectGateway, movedMessage; tests add runPeer, sleep,
// spawn, at (a step at which the run is stopped), isTTY and readLine (the owner's terminal, for the D3 question).
export async function cmdUpgrade(ctx, { positional, flags }, deps) {
  const sub = positional[0];
  const SYNOPSIS = '用法：clo upgrade [--version <标签>] [--file <压缩包>] | --check | --rollback | --continue | --abort | --status | --prune [--confirm]';
  if (sub !== undefined && (!['preflight', 'finish'].includes(sub) || positional.length > 1)) throw usage(SYNOPSIS);
  const modes = MODE_FLAGS.filter((f) => flags[f]);
  if (modes.length > 1) throw usage(`${modes.join(' 和 ')} 不能一起用。`);
  // Before anything runs: a flag this form does not take. A mistyped --check must not become an upgrade.
  const form = sub ?? modes[0] ?? 'forward';
  const unknown = Object.keys(flags).filter((f) => !UPGRADE_FLAGS[form].includes(f));
  if (unknown.length) {
    const what = sub ? `clo upgrade ${sub}` : (modes[0] ? `clo upgrade ${modes[0]}` : 'clo upgrade');
    const takes = UPGRADE_FLAGS[form].filter((f) => f !== modes[0]);
    throw new CliError(`${what} 不认识 ${unknown.join(' ')}（${takes.length ? `它只带 ${takes.join(' ')}` : '它不带别的参数'}）。什么都没有做。\n${SYNOPSIS}`, { code: UPGRADE_EXIT.usage });
  }
  if (sub === 'preflight') return cmdPreflight(ctx, flags);
  if (sub === 'finish') return cmdFinish(ctx, deps, flags);
  if (modes[0] === '--status') return cmdStatus(ctx);
  if (modes[0] === '--check') return cmdCheck(ctx, deps, flags);
  if (modes[0] === '--prune') return cmdPrune(ctx, flags);
  if (modes[0] === '--abort') return cmdAbort(ctx, deps, flags);
  if (modes[0] === '--continue') return cmdContinue(ctx, deps, flags);
  if (modes[0] === '--rollback') return cmdRollback(ctx, deps, flags);
  return cmdForward(ctx, deps, flags);
}
