// clo upgrade: replaces the server release this directory holds with another one, side by side. Server layout only.
//   upgrade [--version vX.Y.Z[-rcN]] [--file <tarball> [--sha256-file <f>]] [--repo <owner/name>] [--wait <s>]
//           [--confirm-model-change] [--qq-platform-notified] [--accept-no-rollback]
//   upgrade --check [--repo] | --rollback [--wait] [--confirm-model-change] [--qq-platform-notified]
//   upgrade --continue [--wait] | --abort | --status
// A flag that does not belong to the chosen form is a usage error (exit 2) before anything runs.
//   between versions only:  upgrade preflight --packet <dir>
//                           upgrade adopt --bundle <dir> --lock-token <hex> [--wait <s>]
// The version that runs exports and the version that takes over adopts: this code downloads and verifies the new
// release (through the installer shipped in this release), asks the new release's own bin/clo whether it can take this
// state (preflight), stops the service, locks this directory and writes a bundle (the machinery of clo move), and then
// the new release's bin/clo adopts the bundle, re-points the systemd unit and starts it. A rollback is the same in
// reverse: the newer code exports, the older directory's own bin/clo adopts, so only the older code decides whether it
// can read the newer database. One consumer per AppID holds throughout: the exporter is locked (all three copies)
// before anything lands in the other directory.
// Nothing here checks for updates on its own, reads a value from .env (the file is copied whole, never parsed) or
// prints a raw ID. The checksum the installer compares shows a download is intact, not who built it.
// On a real server this has run two upgrades and one rollback, uninterrupted, between two releases with the same
// program code (2026-12-15, DECISIONS.md). Everything else is tested offline only, against stub systemctl and a local
// release.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LEASE_STALE_MS } from '../clo-plugin/lib/channels/qq/lease.js';
import { providerOfConfig } from '../clo-plugin/lib/core/config.js';
import { MOVED_IN_CONTROL, MOVED_OUT_FILE, movedOutAtRoot, movedOutRecord, movedOutText } from '../clo-plugin/lib/core/moved.js';
import { ensurePrivateDirs, mkdirPrivate, writeFilePrivate } from '../clo-plugin/lib/core/private-fs.js';
import { providerRecord } from '../clo-plugin/lib/core/providers/registry.js';
import { searchProviderOf } from '../clo-plugin/lib/core/providers/searchRegistry.js';
import { recipientsOf, recipientsText, sameRecipients } from '../clo-plugin/lib/core/recipients.js';
import { D3_NEEDS_LOCK, d3InForce, d3RecordFor, d3SetOf, d3Settle } from '../clo-plugin/lib/core/d3Records.js';
import { writeAtomic } from '../clo-plugin/lib/core/render.js';
import { SCHEMA_VERSION } from '../clo-plugin/lib/core/store.js';
import { assertApplicable, assertNoEnvProxy, assertValid, CliError, d3SetOfConfig, d3SetsOf, d3SetOfEffective, forceEffectiveDryRun, isTestMode, readConfig, readEffective, readVersionsLock, runningProviderRecord, runningSearchRecord, withStore, writeConfig } from './common.mjs';
import { formatDoctor, FULL_LEVEL, MANIFEST_FILE, runDoctor } from './doctor.mjs';
import { isServerLayout, SERVER_MARKER } from './layout.mjs';
import { withLockFile, withStartLock } from './lifecycle.mjs';
import { promptD3IfMissing } from './prompt.mjs';
import {
  ExportFailed, exportBundle, ImportFailed, importBundle, liftMovedOutLock, mergeModels, movedOutOf, priorImport, registryFile,
  rewriteBundleConfig, setConfigLock, verifyBundle, VOIDED_MARK,
} from './move.mjs';
import { assertNotRoot, assertServiceHost, installService, serviceToolEnv, systemctlUser, UNIT_NAME, UNIT_SHORT, unitNamesRoot, unitState } from './service.mjs';

// Every state clo upgrade can end in has its own code (docs/server-layout.md section 9b).
export const UPGRADE_EXIT = Object.freeze({
  ok: 0, refused: 1, usage: 2, download: 20, verify: 21, npm: 22, preflight: 23, undone: 24, halfway: 25, pending: 26, dryRun: 27,
});
// What the two internal subcommands answer with.
export const PEER_EXIT = Object.freeze({ ok: 0, pending: 26, dryRun: 27, preflightFailed: 30, nothingLanded: 31, afterConsumed: 32 });
export const UPGRADE_CONTRACT = 1;
export const PENDING_CONTROL = 'upgrade_pending';
export const CHAIN_CONTROL = 'upgrade_chain';
export const INSTALLER_REL = 'bin/clo-server-install.sh';
export const WAIT_DEFAULT_S = 300;
export const WAIT_RANGE_S = Object.freeze([30, 900]);
const POLL_MS = 2000;
const HEARTBEAT_FRESH_MS = 90000;
const INSTALL_TIMEOUT_MS = 20 * 60000;
const PEER_TIMEOUT_MS = 30 * 60000;
// The release tool's and the installer's pattern.
export const VERSION_RE = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc[1-9][0-9]*)?$/;
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/;
const ID_RE = /^[0-9a-f]{16}$/;
const OPEN_PHASES = ['staged', 'stopping', 'exported', 'handed'];
// The flags each form takes. Anything else is refused before anything runs: a mistyped --check must not upgrade.
export const UPGRADE_FLAGS = Object.freeze({
  forward: ['--version', '--file', '--sha256-file', '--repo', '--wait', '--confirm-model-change', '--qq-platform-notified', '--accept-no-rollback'],
  '--check': ['--check', '--repo'],
  '--rollback': ['--rollback', '--wait', '--confirm-model-change', '--qq-platform-notified'],
  '--continue': ['--continue', '--wait'],
  '--abort': ['--abort'],
  '--status': ['--status'],
  preflight: ['--packet'],
  adopt: ['--bundle', '--lock-token', '--wait'],
});
const MODE_FLAGS = ['--check', '--rollback', '--continue', '--abort', '--status'];
const CONFIG_CHANGED = '配置在升级过程中被改过（config.json、运行配置或模型锁和开始时不一样）。没有带着旧的那份过去：重新运行这条命令';
export const INTEGRITY_NOTE = '校验值和压缩包来自同一个发布：核对通过只说明下载完整，不说明是谁构建的。信任这个发布，就是信任它所在的 GitHub 仓库。';

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');
const usage = (message) => new CliError(message, { code: UPGRADE_EXIT.usage });
const realSleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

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

// clo-server.json of a release root: { version, commit, repo }, each null when absent or malformed.
export function markerOf(root) {
  let m = null;
  try {
    m = JSON.parse(readFileSync(join(root, SERVER_MARKER), 'utf8'));
  } catch {
    // No marker: nothing is known about this root.
  }
  return {
    version: VERSION_RE.test(m?.version ?? '') ? m.version : null,
    commit: typeof m?.commit === 'string' && /^[0-9a-f]{7,64}$/.test(m.commit) ? m.commit.slice(0, 7) : null,
    repo: REPO_RE.test(m?.repo ?? '') ? m.repo : null,
  };
}

// ---- where the records live ----

const stateDir = (env) => (env.HOME ? join(env.HOME, '.local', 'state', 'clo-qq') : null);
export const upgradeLockFile = (env) => join(stateDir(env), 'upgrade.lock');
export const workDirOf = (env, id) => join(stateDir(env), 'upgrade', id);
export const journalFile = (paths) => join(paths.cloDir, 'upgrade.json');

// The paths of another release root, as resolvePaths lays them out. Only what the checks here read.
function pathsAt(root) {
  const runtime = join(root, '.runtime');
  const cloDir = join(runtime, 'clo');
  return { root, repoRoot: root, runtime, cloDir, db: join(cloDir, 'clo.db'), pidFile: join(runtime, 'pids', 'gateway.json'), configJson: join(root, 'config.json'), envFile: join(root, '.env') };
}
const ctxAt = (ctx, root) => ({ ...ctx, paths: { ...ctx.paths, ...pathsAt(root) } });

export function readJournal(ctx) {
  try {
    const j = JSON.parse(readFileSync(journalFile(ctx.paths), 'utf8'));
    return j && j.format === 1 && ID_RE.test(j.id ?? '') && typeof j.phase === 'string' ? j : { unreadable: true };
  } catch (e) {
    return e.code === 'ENOENT' ? null : { unreadable: true };
  }
}

function writeJournal(ctx, journal, phase) {
  const next = { ...journal, phase, at: new Date(ctx.now()).toISOString() };
  writeAtomic(journalFile(ctx.paths), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

// What the preflight answered for and what the export carries must be the same files: config.json, the effective
// config and the model locks, hashed when they are first read and again under the start lock, after the stop.
function inputsHash(ctx) {
  const h = createHash('sha256');
  for (const f of [ctx.paths.configJson, ctx.paths.effectiveJson, ctx.paths.versionsLock]) {
    try {
      h.update(readFileSync(f));
    } catch {
      h.update('\u0000missing');
    }
    h.update('\u0000');
  }
  return h.digest('hex');
}

// Work folders of runs that are over (a kill before the journal existed, a removal that failed). Called under the
// upgrade lock by a root that the unit names, is not locked and has no open journal or pending adopt: every bundle
// still needed belongs to a root that is locked with an open journal, and such a root is refused before this.
function sweepWork(ctx, keepId) {
  const dir = join(stateDir(ctx.env), 'upgrade');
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

// One control row of a clo.db that may not exist, read without creating or migrating it. Unreadable reads as null
// here; every caller that must fail closed checks the database itself first.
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

function jsonOr(text, fallback) {
  try {
    return text === null ? fallback : JSON.parse(text);
  } catch {
    return fallback;
  }
}

// The adopt this directory has not finished, or null.
export function upgradePendingOf(ctx) {
  const v = jsonOr(controlRaw(ctx.paths.db, PENDING_CONTROL), null);
  return v && ID_RE.test(v.id ?? '') ? v : null;
}

// The directories this state came from by upgrade, newest last: [{ root, version, commit, id, at }].
export function upgradeChainOf(ctx) {
  const v = jsonOr(controlRaw(ctx.paths.db, CHAIN_CONTROL), []);
  return Array.isArray(v) ? v.filter((e) => e && typeof e.root === 'string' && ID_RE.test(e.id ?? '')) : [];
}

// Whether the adopt recorded in this root's pending row reached its commit point: the registry (or the bundle's own
// mark) says done, for this root. Before that mark the exporter's --abort is the one way on; after it, --continue here.
function adoptCommitted(ctx, pending) {
  const bundle = join(workDirOf(ctx.env, pending.id), 'bundle');
  const prior = priorImport(ctx.env, existsSync(bundle) ? bundle : null, pending.id);
  if (prior.seen && prior.done && (prior.root === null || resolve(prior.root) === resolve(ctx.paths.root))) return true;
  // A registry that was lost: the exporter writes "done" in its journal only after it read that mark.
  if (prior.seen || typeof pending.fromRoot !== 'string') return false;
  const theirs = readJournal(ctxAt(ctx, pending.fromRoot));
  return Boolean(theirs) && !theirs.unreadable && theirs.id === pending.id && theirs.phase === 'done';
}

const NOT_COMMITTED = (pending) => `这个目录接手 ${pending.fromRoot} 的状态没有做完（${pending.direction === 'rollback' ? '回滚' : '升级'} ${pending.id}，没有“接手已完成”的记录），这里不接着做，也不从这里回滚。到 ${pending.fromRoot} 运行 bin/clo upgrade --abort（撤掉这里没做完的部分，那边解锁），然后可以再试。`;

// A rollback whose very last step did not happen: the state landed here and is recorded as done, but this root's own
// lock file (the lock the earlier upgrade left) is still there. Only the file, and only with that id.
function rollbackLockLeft(ctx, pending) {
  if (pending?.direction !== 'rollback' || !ID_RE.test(pending.expectLockId ?? '') || !adoptCommitted(ctx, pending)) return false;
  const lock = movedOutOf(ctx);
  return lock.latched && lock.sources.length === 1 && lock.sources[0] === 'file' && lock.bundleId === pending.expectLockId;
}

// An explicit clo mode after an upgrade settles the mode question: a later --continue does not put live back. Called by
// clo mode dry-run and by a clo mode live that went through.
export function settleUpgradeMode(ctx) {
  const pending = upgradePendingOf(ctx);
  if (!pending || pending.modeDecided === true) return false;
  withStore(ctx, (store) => store.setControl(PENDING_CONTROL, JSON.stringify({ ...pending, priorMode: 'dry-run', modeDecided: true }), 'cli'));
  return true;
}

function userVersionOf(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    return db.prepare('PRAGMA user_version').get().user_version;
  } finally {
    db.close();
  }
}

// ---- the other programs: the shipped installer, the other version's bin/clo, systemctl ----

// The installer of this release, only when it is the file the release manifest lists.
function installerOf(ctx) {
  const file = join(ctx.paths.root, ...INSTALLER_REL.split('/'));
  let want = null;
  try {
    for (const line of readFileSync(join(ctx.paths.root, MANIFEST_FILE), 'utf8').split('\n')) {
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
  if (!want || !got) throw new CliError(`这个发布目录里没有 ${INSTALLER_REL}，或 ${MANIFEST_FILE} 里没有列它。clo upgrade 用它下载和核对新版本，没有它不升级。手动的办法见 README 的“升级”：用发布页的安装脚本解到新目录，再 clo move export / import。`);
  if (want !== got) throw new CliError(`${INSTALLER_REL} 和 ${MANIFEST_FILE} 记的校验值不一致（文件被改过），不用它下载和核对新版本。`);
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
    env.CLO_TEST_ROOT = ctx.env.CLO_TEST_ROOT;
    for (const [k, v] of Object.entries(ctx.env)) {
      if (k.startsWith('STUB_')) env[k] = v;
    }
  }
  const r = (deps.spawn ?? spawnSync)('bash', [installerOf(ctx), ...args], { env, encoding: 'utf8', timeout: INSTALL_TIMEOUT_MS, maxBuffer: 1 << 26, windowsHide: true });
  return { status: r.error ? null : r.status, stdout: String(r.stdout ?? ''), stderr: String(r.stderr ?? '') };
}

const INSTALLER_EXITS = { 3: UPGRADE_EXIT.download, 4: UPGRADE_EXIT.verify, 5: UPGRADE_EXIT.npm };
const INSTALLER_WHY = { [UPGRADE_EXIT.download]: '下载失败', [UPGRADE_EXIT.verify]: '核对没有通过', [UPGRADE_EXIT.npm]: 'npm ci 失败', [UPGRADE_EXIT.refused]: '安装脚本拒绝了' };

function printLines(write, text) {
  for (const line of text.split('\n')) {
    if (line.trim()) write(`  ${line}`);
  }
}

// The other version's console: its own bin/clo, by argv. inherit: its output goes straight to the terminal (adopt can
// wait minutes for READY). deps.runPeer: a test runs the peer in-process.
async function runPeer(ctx, deps, peerRoot, argv, { inherit = false } = {}) {
  if (deps.runPeer) {
    const r = await deps.runPeer(peerRoot, ['upgrade', ...argv]);
    if (r.out) ctx.out(r.out.replace(/\n$/, ''));
    if (r.err) ctx.err(r.err.replace(/\n$/, ''));
    return { status: r.code };
  }
  const env = { ...serviceToolEnv(ctx.env), CLO_NODE: ctx.env.CLO_NODE || process.execPath };
  if (ctx.env.TMPDIR) env.TMPDIR = ctx.env.TMPDIR;
  const r = spawnSync('bash', [join(peerRoot, 'bin', 'clo'), 'upgrade', ...argv], { cwd: peerRoot, env, encoding: 'utf8', timeout: PEER_TIMEOUT_MS, stdio: inherit ? 'inherit' : 'pipe', maxBuffer: 1 << 26, windowsHide: true });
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

// ---- shared checks ----

function parseWait(flags) {
  if (flags['--wait'] === undefined) return WAIT_DEFAULT_S;
  const n = Number(flags['--wait']);
  if (typeof flags['--wait'] !== 'string' || !Number.isInteger(n) || n < WAIT_RANGE_S[0] || n > WAIT_RANGE_S[1]) throw usage(`--wait 要写 ${WAIT_RANGE_S[0]} 到 ${WAIT_RANGE_S[1]} 之间的整秒数（等可洛连上并收到 READY 的时间，默认 ${WAIT_DEFAULT_S}）。`);
  return n;
}

function assertServer(ctx) {
  if (!isServerLayout(ctx)) throw new CliError(`clo upgrade 只在服务器版的发布目录里用（有 ${SERVER_MARKER} 的目录）。开发目录用 git 更新代码。`);
}

// What upgrade and rollback both need before anything else. unitRoots: the directories the installed unit may name.
function assertUpgradeHost(ctx, what, { unitRoots = [ctx.paths.root] } = {}) {
  assertServer(ctx);
  assertServiceHost(ctx, what);
  const state = unitState(ctx);
  if (!state.installed) throw new CliError(`这台机器还没有装 clo-qq 服务。clo ${what} 换的是服务单元指向的目录：先 bin/clo install，或者没有服务时按 README 手动安装新版本。`);
  if (!state.marked) throw new CliError('~/.config/systemd/user/clo-qq.service 不是 clo install 写的，没有动它，也不升级。');
  if (!unitRoots.some((r) => unitNamesRoot(state, r))) throw new CliError(`装着的 clo-qq 服务用的是另一个目录（${state.root ?? '读不出来'}），不在这里做。到那个目录运行 bin/clo ${what}。`);
  if (!existsSync(ctx.paths.db)) throw new CliError('这里还没有 clo.db（可洛没有运行过），没有要带走的状态。');
  return state;
}

function assertNotLocked(ctx, deps) {
  const moved = movedOutOf(ctx);
  if (!moved.latched) return;
  const journal = readJournal(ctx);
  if (journal && !journal.unreadable && journal.id === moved.bundleId) {
    throw new CliError(`这个目录已经由 clo upgrade 交给 ${journal.peerRoot}（${journal.id}），这里不再运行。看现在在哪一步：bin/clo upgrade --status。`);
  }
  throw new CliError(deps.movedMessage(moved, { refused: '这里不升级' }));
}

function assertNoUnfinished(ctx) {
  const journal = readJournal(ctx);
  if (journal?.unreadable) throw new CliError(`${journalFile(ctx.paths)} 读不出来。它是上次升级的记录：先看 bin/clo upgrade --status，查清后再试。`);
  if (journal && OPEN_PHASES.includes(journal.phase)) throw new CliError(`上次的${journal.direction === 'rollback' ? '回滚' : '升级'}（${journal.id}）停在“${journal.phase}”这一步，没有做完。先 bin/clo upgrade --status 看该怎么办（通常是 bin/clo upgrade --abort）。`);
}

// Nothing may run from this directory when it is exported: no recorded process, no live lease, no fresh heartbeat. A
// heartbeat left by a bot systemd had to kill goes stale on its own; it is waited for, never deleted.
async function assertNothingRuns(ctx, deps) {
  const seen = deps.inspectGateway(ctx.paths, ctx.env);
  if (seen.state === 'running' || seen.state === 'unknown') throw new CliError(`可洛进程 ${seen.record.pid} ${seen.state === 'running' ? '还在运行' : '查不到状态，可能还在运行'}。`);
  const sleep = deps.sleep ?? realSleep;
  const end = ctx.now() + LEASE_STALE_MS + 5000;
  for (;;) {
    const beat = withStore(ctx, (store) => Number(store.getControl('heartbeat_at')));
    const fresh = Number.isFinite(beat) && beat > 0 && ctx.now() - beat < LEASE_STALE_MS;
    if (!deps.untrackedBot(ctx) && !fresh) return;
    if (ctx.now() >= end) throw new CliError('clo.db 里还有活着的连接租约或新鲜的心跳，可能有进程连着这个 AppID。');
    await sleep(1000);
  }
}

// The .env of one directory into another of the same user on the same machine: copied whole to a 0600 temp file and
// renamed. Never parsed, never printed. Returns false when the source has none.
function copyEnvFile(from, to) {
  if (!existsSync(from)) return false;
  const tmp = `${to}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    writeFilePrivate(tmp, '');
    copyFileSync(from, tmp);
    chmodSync(tmp, 0o600);
    renameSync(tmp, to);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return true;
}

const sameBytes = (a, b) => {
  try {
    return readFileSync(a).equals(readFileSync(b));
  } catch {
    return false;
  }
};

function removeRoot(root) {
  try {
    // config.json first: without it the directory cannot start, whatever else is left.
    rmSync(join(root, 'config.json'), { force: true });
    rmSync(root, { recursive: true, force: true });
  } catch {
    // Reported by the caller.
  }
  return !existsSync(root);
}

const removeWork = (ctx, id) => rmSync(workDirOf(ctx.env, id), { recursive: true, force: true });

const withUpgradeLock = (ctx, id, fn) => withLockFile(upgradeLockFile(ctx.env), ctx, fn, {
  what: '升级锁',
  extra: { id, root: ctx.paths.root },
  busy: (file, seen) => new CliError(seen.cause === 'unreadable'
    ? `升级锁读不出内容，可能有另一个 clo upgrade 正在运行。如果确认没有，删除 ${file} 后再试。`
    : `另一个 clo upgrade 正在进行（进程 ${seen.record.pid}${seen.record.root ? `，目录 ${seen.record.root}` : ''}），等它结束再试。`),
});

// ---- preflight (run by the version that will adopt) ----

// The render this version would run on from a carried config and model locks, written into a folder under .runtime/
// and checked there by the full doctor. The root itself gets no config.json, so it cannot start from this.
function stagedRender(ctx, cfg, models, { doctor = true, label }) {
  const dir = join(ctx.paths.cloDir, `preflight-${label}.tmp`);
  ensurePrivateDirs(ctx.paths.runtime, [ctx.paths.cloDir]);
  rmSync(dir, { recursive: true, force: true });
  ensurePrivateDirs(ctx.paths.runtime, [dir]);
  try {
    const paths = { ...ctx.paths, configJson: join(dir, 'config.json'), versionsLock: join(dir, 'versions.lock.json'), effectiveJson: join(dir, 'effective.json'), systemPromptFile: join(dir, 'system-prompt.md'), db: join(dir, 'clo.db') };
    const sctx = { ...ctx, paths };
    writeFilePrivate(paths.versionsLock, `${JSON.stringify(mergeModels(readVersionsLock(ctx.paths), models), null, 2)}\n`);
    writeFilePrivate(paths.configJson, `${JSON.stringify(cfg, null, 2)}\n`);
    // The two switches are checked by the caller against the exporter's records: there is no database here to ask.
    const rendered = assertApplicable(sctx, cfg, { providerSwitch: true, searchSwitch: true });
    writeFilePrivate(paths.systemPromptFile, rendered.workspace.systemPrompt);
    writeFilePrivate(paths.effectiveJson, `${JSON.stringify(rendered.effective, null, 2)}\n`);
    const report = doctor ? runDoctor(sctx, { level: FULL_LEVEL }) : null;
    return { effective: rendered.effective, report };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const FRESH_BLOCKERS = (paths) => [
  ['.runtime/clo/clo.db', paths.db], ['clo.db-wal', `${paths.db}-wal`], ['clo.db-shm', `${paths.db}-shm`], ['clo.db-journal', `${paths.db}-journal`],
  ['config.json', paths.configJson], [MOVED_OUT_FILE, join(paths.root, MOVED_OUT_FILE)],
];
const notFresh = (ctx) => FRESH_BLOCKERS(ctx.paths).filter(([, p]) => existsSync(p)).map(([n]) => n);

// What the config written here will be: the carried one, dry-run, with the identity ack withheld until READY shows the
// same pair again. With changed recipients it is a model change: every notice is cleared as any other. D3 follows the
// recipient set (d3Records.js d3Settle): acks.d3 was the record of the set of `from`, which ran; the set of `to` takes
// its own record if the owner made one before, else none; every record stays filed under its own set and travels with
// config.json. A single acks.d3 from before the records is filed under the set of `from` only when the recipients are
// unchanged and the models that land are settled (then `from` is that same settled set); else it is dropped: the packet
// does not say whether the old version's set was settled, and a D3 is filed only under a settled set. Without from and to (a staged render) D3 is left as it is. report, when given, gets what
// became of D3: { d3: { changed, restored, kept, migrated, legacyDropped, strayDropped, empty, fromHasRecord } }
// (fromHasRecord: the set of `from` has its own record, which stays filed there). toSettled false: the models that land
// are not settled (no matching lock), so `to` has no set and no D3 counts there until they are.
export function adoptConfig(cfg, { recipientsChanged, from = null, to = null, toSettled = true, at = new Date().toISOString(), report = null }) {
  let next = structuredClone(cfg);
  delete next.movedOut;
  next.mode = 'dry-run';
  next.acks = { ...next.acks, identityConfirmedAppId: '' };
  delete next.acks.identityConfirmedUsername;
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

function readPacket(dir) {
  const read = (name) => JSON.parse(readFileSync(join(dir, name), 'utf8'));
  const head = read('preflight.json');
  if (head?.format !== 1 || !ID_RE.test(head.id ?? '') || !['upgrade', 'rollback'].includes(head.direction)) throw new Error('packet');
  return { head, cfg: read('config.json'), models: read('models.json').models ?? {} };
}

// Answers the exporter: can this version take that state? Writes preflight.result.json into the packet and returns 0
// or 30. Nothing in this root changes but a folder under .runtime/ that is removed again.
function cmdPreflight(ctx, flags) {
  assertServer(ctx);
  const dir = typeof flags['--packet'] === 'string' ? resolve(flags['--packet']) : null;
  if (!dir) throw new CliError('upgrade preflight 是 clo upgrade 在两个版本之间用的，不用手动运行。', { code: PEER_EXIT.preflightFailed });
  const problems = [];
  let result = { ok: false, problems, recipients: null, recipientsChanged: true, schemaTo: SCHEMA_VERSION, schemaChange: false, doctorOk: false, version: markerOf(ctx.paths.root).version };
  let packet = null;
  try {
    packet = readPacket(dir);
  } catch {
    problems.push('升级包里的预检材料读不出来');
  }
  if (packet) {
    const { head } = packet;
    if (head.direction === 'upgrade') {
      const present = notFresh(ctx);
      if (present.length) problems.push(`这个目录不是刚解开的发布目录（已经有 ${present.join('、')}）`);
    } else {
      const lock = movedOutOf(ctx);
      if (!lock.latched || lock.bundleId !== head.expectLockId) problems.push('这个目录不是那次升级交出状态的目录（迁出锁的编号对不上），不能回滚到这里');
    }
    if (!Number.isInteger(head.dbUserVersion) || head.dbUserVersion < 1) problems.push('读不出数据库版本');
    else if (head.dbUserVersion > SCHEMA_VERSION) problems.push(`数据库版本 ${head.dbUserVersion}，这一版只认到 ${SCHEMA_VERSION}：${head.direction === 'rollback' ? '回滚会丢数据，不做' : '这一版比正在用的旧，不能接手'}`);
    result.schemaChange = head.direction === 'upgrade' && Number.isInteger(head.dbUserVersion) && head.dbUserVersion < SCHEMA_VERSION;
    const cfg = adoptConfig(packet.cfg, { recipientsChanged: false });
    let valid = false;
    try {
      assertValid(ctx, cfg);
      valid = true;
    } catch (e) {
      problems.push(e instanceof CliError ? `这一版不接受这份 config.json：${e.message.split('\n').slice(0, 6).join(' ')}` : '这一版读不了这份 config.json');
    }
    if (valid) {
      // The provider and the search provider must be the ones the install recorded: a hand edit of config.json does
      // not become a switch by travelling through an upgrade.
      if (providerRecord(providerOfConfig(cfg)) !== head.controls?.provider) problems.push('config.json 里在用的模型接口和这套安装记录的不一样。先在正在用的目录里改回去，或用 clo provider use 换好再升级');
      if (searchProviderOf(cfg) !== head.controls?.search) problems.push('config.json 的搜索接口和这套安装记录的不一样。先在正在用的目录里改回去，或用 clo search enable / disable 换好再升级');
      try {
        const staged = stagedRender(ctx, cfg, packet.models, { label: head.id });
        result.recipients = recipientsOf(staged.effective);
        result.recipientsChanged = !sameRecipients(head.recipients, result.recipients);
        // A rollback target is locked until it adopts: that one check is expected to fail here.
        const failed = staged.report.checks.filter((c) => !c.ok && c.severity === 'error' && !(head.direction === 'rollback' && c.id === 'moved_out'));
        result.doctorOk = failed.length === 0;
        for (const c of failed) problems.push(`doctor ${c.id}：${c.detail}`);
      } catch (e) {
        problems.push(e instanceof CliError ? e.message.split('\n')[0] : `生成运行配置失败（${e?.code ?? e?.constructor?.name ?? '未知错误'}）`);
      }
    }
  }
  result = { ...result, ok: problems.length === 0 };
  try {
    writeFilePrivate(join(dir, 'preflight.result.json'), `${JSON.stringify(result, null, 2)}\n`);
  } catch {
    ctx.err('写不进预检结果。');
    return PEER_EXIT.preflightFailed;
  }
  return result.ok ? PEER_EXIT.ok : PEER_EXIT.preflightFailed;
}

// ---- the exporter: upgrade and rollback ----

function identityPairOf(cfg) {
  const acked = Boolean(cfg.qq?.appId) && cfg.acks?.identityConfirmedAppId === cfg.qq.appId;
  return { appId: acked ? cfg.qq.appId : '', username: acked && typeof cfg.acks.identityConfirmedUsername === 'string' && cfg.acks.identityConfirmedUsername ? cfg.acks.identityConfirmedUsername : null };
}

// Packet, preflight in the peer, and the flags its answer asks for. Returns the peer's result.
async function preflightPeer(ctx, deps, flags, { id, direction, peerRoot, cfg, expectLockId, recipients }) {
  const work = workDirOf(ctx.env, id);
  const packet = join(work, 'packet');
  mkdirPrivate(packet);
  writeFilePrivate(join(packet, 'config.json'), `${JSON.stringify(rewriteBundleConfig(cfg), null, 2)}\n`);
  writeFilePrivate(join(packet, 'models.json'), `${JSON.stringify({ models: readVersionsLock(ctx.paths)?.models ?? {} }, null, 2)}\n`);
  writeFilePrivate(join(packet, 'preflight.json'), `${JSON.stringify({
    format: 1, id, direction, fromRoot: ctx.paths.root, fromVersion: markerOf(ctx.paths.root).version, dbUserVersion: userVersionOf(ctx.paths.db), recipients,
    controls: { provider: runningProviderRecord(ctx), search: runningSearchRecord(ctx) }, expectLockId,
  }, null, 2)}\n`);
  const r = await runPeer(ctx, deps, peerRoot, ['preflight', '--packet', packet]);
  let result = null;
  try {
    result = JSON.parse(readFileSync(join(packet, 'preflight.result.json'), 'utf8'));
  } catch {
    // No answer: handled below.
  }
  if (r.status === UPGRADE_EXIT.usage && !result) {
    throw new CliError(direction === 'rollback'
      ? '上一版的程序不认识 clo upgrade（它比这个功能早），不支持用 --rollback 回去。要回去只能手动：在这里 clo move export，再在那个版本的新解包目录 clo move import。'
      : '目标版本的程序不认识 clo upgrade 的预检，不能这样升级到它。', { code: UPGRADE_EXIT.preflight });
  }
  if (r.status !== PEER_EXIT.ok || !result?.ok) {
    const lines = [`${direction === 'rollback' ? '上一版' : '新版本'}的预检没有通过，什么都没有改，服务没有停：`];
    for (const p of result?.problems ?? [`预检没有给出结果（退出码 ${r.status ?? '没有运行'}）`]) lines.push(`  ${p}`);
    throw new CliError(lines.join('\n'), { code: UPGRADE_EXIT.preflight });
  }
  if (result.recipientsChanged) {
    const need = ['--confirm-model-change', ...(cfg.qq?.enabled ? ['--qq-platform-notified'] : [])].filter((f) => !flags[f]);
    if (need.length) {
      throw new CliError([
        `${direction === 'rollback' ? '回到上一版' : '升到这一版'}会改变回复所需消息的接收方或模型，这算一次模型变更：`,
        `  现在：${recipientsText(recipients)}`,
        `  之后：${recipientsText(result.recipients)}`,
        '每个群的“已告知”都会清除；D3 换成新的接收方组合的记录（以前给这个组合记录过才有，没有就要重新记录）。之后是 dry-run，要重新告知（需要时重新记录 D3）后再 bin/clo mode live。',
        cfg.qq?.enabled ? '启用 QQ 时还要先由你本人向平台报告模型信息的变更（QQ 协议 §4.2）。' : '',
        `确认后加 ${need.join(' ')} 再运行。什么都没有改，服务没有停。`,
      ].filter(Boolean).join('\n'));
    }
  }
  if (result.schemaChange && !flags['--accept-no-rollback']) {
    throw new CliError(`新版本会把数据库从版本 ${userVersionOf(ctx.paths.db)} 升到 ${result.schemaTo}，旧版本读不了升级后的数据库：这次升级之后 bin/clo upgrade --rollback 会被拒绝，没有往回转换。接受这一点，加 --accept-no-rollback 再运行。什么都没有改，服务没有停。`);
  }
  return result;
}

// What the switch carries about the install as it is now: whether the unit ran, the mode, the acked identity. A root
// whose own adopt is not finished (a rollback from exit 26) passes on what it was given.
function carriedOf(ctx, cfg, unit) {
  const pending = upgradePendingOf(ctx);
  const unitHere = unitNamesRoot(unit, ctx.paths.root);
  return {
    wasActive: pending?.wasActive ?? (unitHere && ['active', 'activating', 'reloading'].includes(unit.active)),
    // A mode the owner set by hand after the last switch is the mode now, not what that switch was given.
    priorMode: (pending && pending.modeDecided !== true ? pending.priorMode : null) ?? (cfg.mode === 'live' && readEffective(ctx)?.mode === 'live' ? 'live' : 'dry-run'),
    identity: pending?.identity ?? identityPairOf(cfg),
  };
}

// The journal exists from before the first file is made for this run (the unpacked directory, the packet), so a run
// that dies anywhere shows in --status and is cleaned by --abort.
function openJournal(ctx, { id, direction, peerRoot, peerVersion, carried, createdPeer, peerLock = null }) {
  return writeJournal(ctx, {
    format: 1, id, direction, peerRoot, peerVersion, fromVersion: markerOf(ctx.paths.root).version, wasActive: carried.wasActive, priorMode: carried.priorMode, createdPeer, peerLock,
  }, 'staged');
}

// Stop, lock, export, hand over, and read the outcome from the records rather than from the exit code alone.
async function switchOver(ctx, deps, flags, plan) {
  const { id, direction, peerRoot, cfg, unit, wait, manifestUpgrade, createdPeer } = plan;
  const label = direction === 'rollback' ? '回滚' : '升级';
  const unitHere = unitNamesRoot(unit, ctx.paths.root);
  const { wasActive, priorMode, identity } = plan.carried;
  let journal = plan.journal;
  const bundle = join(workDirOf(ctx.env, id), 'bundle');

  // Back to how it was: the lock lifted under the start lock, the service started only after that lock is released
  // (a start that finds it held would exit as busy).
  const undo = async (why, { locked, stopped = true }) => {
    const notes = [];
    if (locked) {
      try {
        await withStartLock(ctx, async () => liftMovedOutLock(ctx));
      } catch {
        notes.push('这个目录的迁出锁没能解除');
      }
    }
    removeWork(ctx, id);
    if (createdPeer && !removeRoot(peerRoot)) notes.push(`没能删掉 ${peerRoot}，请你本人 rm -rf 它`);
    let restarted = null;
    if (stopped && wasActive && unitHere && !notes.includes('这个目录的迁出锁没能解除')) restarted = startUnit(ctx);
    journal = writeJournal(ctx, journal, 'aborted');
    ctx.log('cli_upgrade_undone', { kind: direction });
    const lines = [`${label}没有做成（${why}），已经撤回：这个目录还是原来的样子${locked ? '，迁出锁已解除' : ''}。`];
    if (!stopped) lines.push('服务没有停过。');
    else if (restarted === true) lines.push(`已重新启动 ${UNIT_SHORT}（systemctl --user status ${UNIT_SHORT} 和 bin/clo status 确认）。`);
    else if (restarted === false) lines.push(`注意：${UNIT_SHORT} 没能重新启动。现在服务是停着的：查 journalctl --user -u ${UNIT_SHORT}，再 systemctl --user start ${UNIT_SHORT}。`);
    else if (wasActive) lines.push(`注意：服务没有重新启动。查清上面的问题后 systemctl --user start ${UNIT_SHORT}。`);
    for (const n of notes) lines.push(`注意：${n}。`);
    return new CliError(lines.join('\n'), { code: UPGRADE_EXIT.undone });
  };

  // Minutes may have passed since the config was read (download, npm ci, preflight), with every other clo command
  // allowed. A change made meanwhile must not be reverted in the other directory: checked here, before the stop, and
  // again under the start lock, right before the export.
  if (inputsHash(ctx) !== plan.inputs) throw await undo(CONFIG_CHANGED, { locked: false, stopped: false });
  // The switch. From here the service is touched.
  journal = writeJournal(ctx, journal, 'stopping');
  if (unitHere && !stopUnit(ctx)) throw await undo(`${UNIT_SHORT} 服务没有停下来`, { locked: false });
  let locked = false;
  try {
    await withStartLock(ctx, async () => {
      await assertNothingRuns(ctx, deps);
      if (inputsHash(ctx) !== plan.inputs) throw new CliError(CONFIG_CHANGED);
      locked = true;
      exportBundle(ctx, {
        out: bundle, cfg: rewriteBundleConfig(cfg), bundleId: id, sourceRuntime: 'own',
        extraManifest: { upgrade: { ...manifestUpgrade, priorMode, wasActive, identity } },
      });
    });
  } catch (e) {
    const moved = movedOutOf(ctx);
    throw await undo(e instanceof ExportFailed ? `导出没做完：${e.kind}` : (e instanceof CliError ? e.message : `内部错误 ${e?.code ?? e?.constructor?.name}`), { locked: locked && moved.latched && moved.bundleId === id });
  }
  journal = writeJournal(ctx, journal, 'exported');
  ctx.out(`已停止 ${UNIT_SHORT}，这个目录已锁住，状态已导出（${id}）。交给 ${peerRoot} 接手。`);

  journal = writeJournal(ctx, journal, 'handed');
  const lockToken = plan.lockToken;
  const r = await runPeer(ctx, deps, peerRoot, ['adopt', '--bundle', bundle, '--lock-token', lockToken, '--wait', String(wait)], { inherit: true });
  const prior = priorImport(ctx.env, bundle, id);
  if (!prior.seen) {
    // Nothing landed over there: the bundle is unused, so this directory may run again.
    try {
      writeFilePrivate(join(bundle, VOIDED_MARK), `${JSON.stringify({ bundleId: id, at: new Date(ctx.now()).toISOString() })}\n`);
    } catch {
      // The bundle is deleted next anyway.
    }
    throw await undo(`${peerRoot} 没有接手（退出码 ${r.status ?? '没有运行'}）`, { locked: true });
  }
  if (!prior.done) {
    ctx.log('cli_upgrade_halfway', { kind: direction });
    throw new CliError([
      `${label}停在半路：${peerRoot} 开始接手状态但没有做完（退出码 ${r.status ?? '没有运行'}）。现在两个目录都不运行。`,
      `在这里 bin/clo upgrade --abort：撤掉那边没做完的部分，解除这里的锁${wasActive ? '并重新启动服务' : ''}。之后可以再试。`,
      '现在在哪一步：bin/clo upgrade --status。',
    ].join('\n'), { code: UPGRADE_EXIT.halfway });
  }
  journal = writeJournal(ctx, journal, 'done');
  ctx.log('cli_upgrade_handed', { kind: direction });
  if (r.status === PEER_EXIT.ok || r.status === PEER_EXIT.pending || r.status === PEER_EXIT.dryRun) return r.status;
  ctx.err(`${peerRoot} 已经接手，但它的收尾没有正常结束（退出码 ${r.status ?? '没有运行'}）。到那个目录运行 bin/clo upgrade --status，再 bin/clo upgrade --continue。`);
  return UPGRADE_EXIT.pending;
}

function repoOf(ctx, flags) {
  if (flags['--repo'] !== undefined) {
    if (typeof flags['--repo'] !== 'string' || !REPO_RE.test(flags['--repo'])) throw usage('--repo 要写成 owner/name。');
    return flags['--repo'];
  }
  return markerOf(ctx.paths.root).repo;
}

const NO_REPO = `这个发布目录的 ${SERVER_MARKER} 里没有写仓库（它不是从发布页的压缩包装的）。用 --repo <owner/name> 指明从哪个 GitHub 仓库下载，或者用 --file <压缩包> 升级已经下载好的压缩包。`;

// The latest final release's version, learned by the installer itself: it downloads the latest release's tarball into a
// temporary folder, runs every check and prints the top-level name. No other request is made.
function latestVersion(ctx, deps, repo) {
  const r = runInstaller(ctx, deps, ['--latest', '--verify-only', '--print-top', '--repo', repo]);
  const top = /^TOP=clo-server-(\S+)$/m.exec(r.stdout)?.[1] ?? null;
  if (r.status !== 0 || !VERSION_RE.test(top ?? '')) {
    const code = INSTALLER_EXITS[r.status] ?? UPGRADE_EXIT.refused;
    printLines(ctx.err, r.stderr);
    const why = r.status === 0 ? '发布的目录名不是版本号' : INSTALLER_WHY[code];
    // A download that fails is what "no final release yet" looks like; a refusal by the installer is something else.
    throw new CliError(code === UPGRADE_EXIT.download
      ? `查不到最新的正式发布（${why}）。还没有正式发布时就是这样：预发布要用 --version <标签> 指明。什么都没有改。`
      : `查不到最新的正式发布（${why}，见上面安装脚本的输出）。什么都没有改。`, { code });
  }
  return top;
}

async function cmdCheck(ctx, deps, flags) {
  assertServer(ctx);
  // The installer refuses root too; said here, in this command's words.
  assertNotRoot(ctx, 'upgrade --check');
  assertNoEnvProxy(ctx);
  const repo = repoOf(ctx, flags);
  if (!repo) throw new CliError(NO_REPO);
  const current = markerOf(ctx.paths.root).version;
  const latest = latestVersion(ctx, deps, repo);
  ctx.out(`这里的版本：${current ?? '（这个发布没有版本号）'}`);
  ctx.out(`最新的正式发布：${latest}`);
  const cmp = current ? compareVersions(latest, current) : null;
  if (cmp === null) ctx.out('这里的发布没有版本号，比不了新旧。要升级，写明版本：bin/clo upgrade --version <标签>。');
  else if (cmp > 0) ctx.out(`有更新的正式发布。要升级：bin/clo upgrade（或 bin/clo upgrade --version ${latest}）。`);
  else ctx.out('已经是最新的正式发布（预发布不算“最新”）。');
  ctx.out('只是查看，什么都没有改。程序不会自己检查或升级，只在你运行这条命令时才做。');
  ctx.out(INTEGRITY_NOTE);
  return UPGRADE_EXIT.ok;
}

async function cmdForward(ctx, deps, flags) {
  const wait = parseWait(flags);
  const unit = assertUpgradeHost(ctx, 'upgrade');
  assertNotLocked(ctx, deps);
  assertNoUnfinished(ctx);
  if (upgradePendingOf(ctx)) throw new CliError('上一次升级在这个目录还没有收尾（身份和模式还没核对）。先 bin/clo upgrade --continue，或 bin/clo upgrade --status 查看。');
  assertNoEnvProxy(ctx);
  // Hashed before they are read: a change at any later moment is then seen at the switch.
  const inputs = inputsHash(ctx);
  const cfg = readConfig(ctx);
  assertValid(ctx, cfg);
  const effective = readEffective(ctx);
  if (!effective) throw new CliError('这里还没有生成运行配置。先 bin/clo apply。');
  const here = markerOf(ctx.paths.root);
  const file = typeof flags['--file'] === 'string' ? resolve(flags['--file']) : null;
  if (flags['--file'] !== undefined && !file) throw usage('--file 后面要写压缩包的路径。');
  if (file && flags['--version'] !== undefined) throw usage('--file 和 --version 不能一起用：--file 不下载，版本就是压缩包里的那个。');
  if (flags['--sha256-file'] !== undefined && (!file || typeof flags['--sha256-file'] !== 'string')) throw usage('--sha256-file 只和 --file 一起用，后面写校验文件的路径。');
  if (flags['--version'] !== undefined && (typeof flags['--version'] !== 'string' || !VERSION_RE.test(flags['--version']))) throw usage('--version 要写成 v1.0.0（正式发布）或 v1.0.0-rc1（预发布）这样。');
  const repo = file ? null : repoOf(ctx, flags);
  if (!file && !repo) throw new CliError(NO_REPO);
  const source = file ? ['--file', file, ...(flags['--sha256-file'] ? ['--sha256-file', resolve(flags['--sha256-file'])] : [])] : null;
  const parent = dirname(ctx.paths.root);
  const id = randomBytes(8).toString('hex');

  return withUpgradeLock(ctx, id, async (lock) => {
    if (sweepWork(ctx, id)) ctx.out('清掉了以前中断的升级留在 ~/.local/state/clo-qq/upgrade/ 下的临时文件夹。');
    // 1. Which version.
    let version = flags['--version'] ?? null;
    if (file) {
      const r = runInstaller(ctx, deps, [...source, '--verify-only', '--print-top']);
      const top = /^TOP=clo-server-(\S+)$/m.exec(r.stdout)?.[1] ?? null;
      if (r.status !== 0) {
        printLines(ctx.err, r.stderr);
        const code = INSTALLER_EXITS[r.status] ?? UPGRADE_EXIT.refused;
        throw new CliError(`压缩包没有通过核对（${INSTALLER_WHY[code]}）。什么都没有改，服务没有停。`, { code });
      }
      if (!VERSION_RE.test(top ?? '')) throw new CliError('这个压缩包不是带版本号的发布（顶层目录不是 clo-server-v…）。clo upgrade 只升到带版本号的发布。什么都没有改。');
      version = top;
    } else if (!version) {
      if (!here.version) throw new CliError('这里的发布没有版本号，比不了新旧。写明要升到哪一版：bin/clo upgrade --version <标签>。');
      version = latestVersion(ctx, deps, repo);
      const cmp = compareVersions(version, here.version);
      if (cmp === 0) {
        ctx.out(`已经是最新的正式发布（${here.version}），什么都没有改。`);
        return UPGRADE_EXIT.ok;
      }
      if (cmp < 0) {
        ctx.out(`这里的版本（${here.version}）比最新的正式发布（${version}）还新，什么都没有改。`);
        return UPGRADE_EXIT.ok;
      }
    }
    if (here.version) {
      const cmp = compareVersions(version, here.version);
      if (cmp === 0) throw new CliError(`这里已经是 ${version}，不重装同一个版本。`);
      if (cmp < 0) throw new CliError(`${version} 比这里的 ${here.version} 旧。clo upgrade 不往回装：要回到升级前的那个目录，用 bin/clo upgrade --rollback；那个目录已经删掉的话，只能手动 clo move export，再在旧版本的新解包目录 clo move import（旧版本读不了更新的数据库时会拒绝）。`);
    }
    const target = join(parent, `clo-server-${version}`);
    if (existsSync(target)) throw new CliError(`${target} 已经存在，不覆盖。它要是上次升级或回滚留下的、已经不用的目录，先确认里面没有要留的东西，再 rm -rf 它，然后重新运行。`);

    // 2. Download, verify, unpack beside this directory, npm ci (the installer's --unpack-only form: one release
    // directory and nothing else; without the flag the installer of this build would make a first install). The service is untouched. The journal first: from
    // here this run makes files (the directory, a copy of .env in it, the packet), and a run that dies must show.
    ctx.out(`升级：${here.version ?? '（没有版本号）'} → ${version}。新版本解到 ${target}，这个目录不动。`);
    const carried = carriedOf(ctx, cfg, unit);
    const journal = openJournal(ctx, { id, direction: 'upgrade', peerRoot: target, peerVersion: version, carried, createdPeer: true });
    let pre;
    try {
      const inst = runInstaller(ctx, deps, [...(source ?? ['--version', version, '--repo', repo]), '--unpack-only', '--dir', parent, '--no-next-steps']);
      printLines(ctx.out, inst.stdout);
      printLines(ctx.err, inst.stderr);
      if (inst.status !== 0) {
        const code = INSTALLER_EXITS[inst.status] ?? UPGRADE_EXIT.refused;
        throw new CliError(`新版本没有装成（${INSTALLER_WHY[code]}）。`, { code });
      }
      ctx.out(INTEGRITY_NOTE);
      const there = markerOf(target);
      if (there.version !== version || !existsSync(join(target, 'bin', 'clo'))) throw new CliError(`解开的目录不是 ${version} 的发布（${SERVER_MARKER} 或 bin/clo 不对）。`, { code: UPGRADE_EXIT.verify });
      // 3. .env, so the new version's doctor reads the same names. Same user, same machine, 0600.
      if (!copyEnvFile(ctx.paths.envFile, join(target, '.env'))) throw new CliError('这里没有 .env，新版本的检查过不了。');
      // 4, 5. The new version's own answer, before anything is stopped.
      pre = await preflightPeer(ctx, deps, flags, { id, direction: 'upgrade', peerRoot: target, cfg, expectLockId: null, recipients: recipientsOf(effective) });
    } catch (e) {
      // Nothing was switched: the directory this run made, the packet and the journal go. A directory that cannot be
      // removed keeps the journal, so --status names it and --abort tries again.
      removeWork(ctx, id);
      const gone = existsSync(target) ? removeRoot(target) : true;
      if (gone) rmSync(journalFile(ctx.paths), { force: true });
      if (e instanceof CliError) throw new CliError(`${e.message}\n旧版本照常运行，服务没有停。${gone ? '' : `没能删掉 ${target}（里面有一份 .env 的副本）：处理后在这里 bin/clo upgrade --abort，或者你本人 rm -rf 它。`}`, { code: e.exitCode ?? UPGRADE_EXIT.refused });
      throw e;
    }
    ctx.out(`新版本的预检通过（配置有效，doctor 通过${pre.recipientsChanged ? '；接收方或模型有变化，按模型变更处理' : '；接收方和模型没有变化'}）。现在停服务并切换。`);

    // 6-8. The switch.
    const chain = [...upgradeChainOf(ctx), { root: ctx.paths.root, version: here.version, commit: here.commit, id, at: new Date(ctx.now()).toISOString() }];
    return switchOver(ctx, deps, flags, {
      id, direction: 'upgrade', peerRoot: target, peerVersion: version, cfg, unit, wait, createdPeer: true, lockToken: lock.token, inputs, carried, journal,
      manifestUpgrade: {
        v: UPGRADE_CONTRACT, id, direction: 'upgrade', fromRoot: ctx.paths.root, fromVersion: here.version, fromCommit: here.commit, toVersion: version,
        recipients: recipientsOf(effective), chain, expectLockId: null,
        confirmedModelChange: Boolean(flags['--confirm-model-change']), qqPlatformNotified: Boolean(flags['--qq-platform-notified']),
      },
    });
  });
}

async function cmdRollback(ctx, deps, flags) {
  const wait = parseWait(flags);
  assertServer(ctx);
  const chain = upgradeChainOf(ctx);
  if (!chain.length) {
    // The directory an upgrade left behind has no chain of its own: the chain went with the state. Run there, the
    // owner is told which directory took over (seen on a real server, 2026-12-15: the bare refusal read as a
    // failure). Only for a finished upgrade whose lock is still this one's: a run that stopped halfway, or a rollback
    // that landed here and left its last step, needs --abort or --continue here, and --status says which. The journal
    // knows the directory this one handed to, not where the state went after that, so the text says no more.
    const moved = movedOutOf(ctx);
    const journal = readJournal(ctx);
    if (journal && !journal.unreadable && journal.direction === 'upgrade' && journal.phase === 'done' && journal.peerRoot
      && moved.latched && journal.id === moved.bundleId && !rollbackLockLeft(ctx, upgradePendingOf(ctx))) {
      throw new CliError(`这个目录当时由 clo upgrade 交给了 ${journal.peerRoot}（${journal.id}），这里已经锁住。回滚要在现在运行的那个目录里运行（没有再升级过的话就是上面那个）：先 cd 到那里，再 bin/clo upgrade --rollback。这里什么都没有改。`);
    }
    if (journal || moved.latched) throw new CliError('这个目录的状态不是 clo upgrade 带过来的（没有上一个版本的记录），没有可以回滚到的目录。这个目录有升级或迁出的记录：先看 bin/clo upgrade --status，它会说现在该在哪里运行什么。这里什么都没有改。');
    throw new CliError('这个目录的状态不是 clo upgrade 带过来的（没有上一个版本的记录），没有可以回滚到的目录。');
  }
  const entry = chain.at(-1);
  const unit = assertUpgradeHost(ctx, 'upgrade --rollback', { unitRoots: [ctx.paths.root, entry.root] });
  assertNotLocked(ctx, deps);
  assertNoUnfinished(ctx);
  const unfinished = upgradePendingOf(ctx);
  if (unfinished && !adoptCommitted(ctx, unfinished)) throw new CliError(NOT_COMMITTED(unfinished));
  if (!existsSync(join(entry.root, 'bin', 'clo'))) throw new CliError(`上一个版本的目录 ${entry.root} 已经不在了（或不完整），回滚不了。要回到那个版本只能手动：在这里 clo move export，再在那个版本的新解包目录 clo move import。`);
  const peerLock = movedOutAtRoot(entry.root);
  if (!peerLock.latched || peerLock.bundleId !== entry.id) throw new CliError(`上一个版本的目录 ${entry.root} 现在的迁出锁不是那次升级留下的（${entry.id}）：它被解过锁或者又迁出过，里面的状态说不清了。不回滚到那里。`);
  const inputs = inputsHash(ctx);
  const cfg = readConfig(ctx);
  assertValid(ctx, cfg);
  const effective = readEffective(ctx);
  if (!effective) throw new CliError('这里还没有生成运行配置。先 bin/clo apply。');
  const here = markerOf(ctx.paths.root);
  const id = randomBytes(8).toString('hex');

  return withUpgradeLock(ctx, id, async (lock) => {
    if (sweepWork(ctx, id)) ctx.out('清掉了以前中断的升级留在 ~/.local/state/clo-qq/upgrade/ 下的临时文件夹。');
    ctx.out(`回滚：${here.version ?? '（没有版本号）'} → ${entry.version ?? '（没有版本号）'}，回到 ${entry.root}。带回去的是这里现在的状态（账本、去重、计数、未结算、锁存），不是那个目录里升级前的旧副本。`);
    const carried = carriedOf(ctx, cfg, unit);
    const journal = openJournal(ctx, { id, direction: 'rollback', peerRoot: entry.root, peerVersion: entry.version, carried, createdPeer: false, peerLock: { bundleId: peerLock.bundleId, at: peerLock.at } });
    try {
      await preflightPeer(ctx, deps, flags, { id, direction: 'rollback', peerRoot: entry.root, cfg, expectLockId: entry.id, recipients: recipientsOf(effective) });
    } catch (e) {
      // Nothing was switched and nothing was made but the packet: it and the journal go.
      removeWork(ctx, id);
      rmSync(journalFile(ctx.paths), { force: true });
      throw e;
    }
    ctx.out('上一版的预检通过。现在停服务并切换。');
    return switchOver(ctx, deps, flags, {
      id, direction: 'rollback', peerRoot: entry.root, peerVersion: entry.version, cfg, unit, wait, createdPeer: false, lockToken: lock.token, inputs, carried, journal,
      manifestUpgrade: {
        v: UPGRADE_CONTRACT, id, direction: 'rollback', fromRoot: ctx.paths.root, fromVersion: here.version, fromCommit: here.commit, toVersion: entry.version,
        recipients: recipientsOf(effective), chain: chain.slice(0, -1), expectLockId: entry.id,
        confirmedModelChange: Boolean(flags['--confirm-model-change']), qqPlatformNotified: Boolean(flags['--qq-platform-notified']),
      },
    });
  });
}

// ---- the adopter ----

const adoptRefusal = (message) => new CliError(message, { code: PEER_EXIT.nothingLanded });

function recordModelChange(ctx, { from, to, qqPlatformNotified }) {
  const file = readVersionsLock(ctx.paths) ?? {};
  const history = file.models?.changes ?? [];
  history.push({ at: new Date(ctx.now()).toISOString(), kind: 'upgrade', from, to, qqPlatformNotified });
  file.models = { ...file.models, changes: history };
  writeAtomic(ctx.paths.versionsLock, `${JSON.stringify(file, null, 2)}\n`);
}

// The last step of adopting a rollback: this root's record of the upgrade that left it, then its lock file.
function dropOwnLock(ctx, lockId) {
  const journal = readJournal(ctx);
  if (journal && (journal.unreadable || journal.id === lockId)) rmSync(journalFile(ctx.paths), { force: true });
  rmSync(join(ctx.paths.root, MOVED_OUT_FILE), { force: true });
}

// Takes the exporter's bundle into this root. 31: nothing landed and the bundle is unused. 32: it failed after the
// bundle was marked used. Otherwise what finishAdopt returns (0, 26, 27).
async function cmdAdopt(ctx, deps, flags) {
  let landed = false;
  try {
    assertServer(ctx);
    assertServiceHost(ctx, 'upgrade');
    const wait = parseWait(flags);
    const dir = typeof flags['--bundle'] === 'string' ? resolve(flags['--bundle']) : null;
    const token = typeof flags['--lock-token'] === 'string' ? flags['--lock-token'] : null;
    if (!dir || !token) throw adoptRefusal('upgrade adopt 是 clo upgrade 在两个版本之间用的，不用手动运行。升级停在半路时用 bin/clo upgrade --status。');
    // Only as a step of a running clo upgrade, which holds the per-user lock.
    const held = jsonOr((() => {
      try {
        return readFileSync(upgradeLockFile(ctx.env), 'utf8');
      } catch {
        return null;
      }
    })(), null);
    if (!held || held.token !== token) throw adoptRefusal('没有对得上的升级锁：upgrade adopt 只能由正在运行的 clo upgrade 调用。');
    const v = verifyBundle(dir);
    if (!v.ok) throw adoptRefusal(v.message);
    const { manifest } = v;
    const u = manifest.upgrade;
    if (!u || u.v !== UPGRADE_CONTRACT || u.id !== manifest.bundleId || !['upgrade', 'rollback'].includes(u.direction)) throw adoptRefusal('这个包不是这一版认识的 clo upgrade 内部包（格式版本对不上），没有接手。');
    if (existsSync(join(dir, VOIDED_MARK))) throw adoptRefusal('这个包已经作废，没有接手。');
    const id = manifest.bundleId;
    if (priorImport(ctx.env, dir, id).seen) throw adoptRefusal(`这个包（${id}）已经被接手过一次，不能再用。`);
    const replace = u.direction === 'rollback';
    if (replace) {
      const lock = movedOutOf(ctx);
      if (!lock.latched || lock.bundleId !== u.expectLockId) throw adoptRefusal('这个目录不是那次升级交出状态的目录（迁出锁的编号对不上），没有接手。');
    } else {
      const present = notFresh(ctx);
      if (present.length) throw adoptRefusal(`这里已经有 ${present.join('、')}。只往刚解开的发布目录里放，没有接手。`);
    }
    // The exporter is locked before anything lands here: two directories can never both be startable.
    const from = movedOutAtRoot(u.fromRoot);
    if (!from.latched || from.bundleId !== id) throw adoptRefusal(`交出状态的目录 ${u.fromRoot} 没有锁住（或锁的编号不是 ${id}），没有接手。`);
    const unit = unitState(ctx);
    if (unit.installed && !['inactive', 'failed'].includes(unit.active)) throw adoptRefusal(`${UNIT_SHORT} 服务没有停着（${unit.active}），没有接手。`);
    if (!registryFile(ctx.env, id)) throw adoptRefusal('没有 HOME，记不下这台机器的接手记录，没有接手。');

    let models;
    let carried;
    try {
      carried = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
      models = JSON.parse(readFileSync(join(dir, 'models.json'), 'utf8')).models ?? {};
    } catch {
      throw adoptRefusal('包里的 config.json 或 models.json 读不出来，没有接手。');
    }
    // This version's own answer on who receives the text, now, from the files that will land.
    const mineEffective = stagedRender(ctx, adoptConfig(carried, { recipientsChanged: false }), models, { doctor: false, label: id }).effective;
    const mine = recipientsOf(mineEffective);
    // The set D3 is read for here: null when the models that land are not settled (d3SetOfEffective), on Anthropic too.
    const mineSettled = Boolean(d3SetOfEffective(mineEffective));
    const recipientsChanged = !sameRecipients(u.recipients, mine);
    if (recipientsChanged && (u.confirmedModelChange !== true || (carried.qq?.enabled && u.qqPlatformNotified !== true))) {
      throw adoptRefusal('接收方或模型和交出状态的版本不一样，而这次升级没有带模型变更的确认，没有接手。');
    }
    const since = ctx.now();
    const pending = {
      id, direction: u.direction, fromRoot: u.fromRoot, fromVersion: u.fromVersion ?? null, priorMode: u.priorMode === 'live' ? 'live' : 'dry-run', wasActive: u.wasActive === true,
      identity: { appId: typeof u.identity?.appId === 'string' ? u.identity.appId : '', username: typeof u.identity?.username === 'string' && u.identity.username ? u.identity.username : null },
      recipientsChanged, step: 'adopted', since, expectLockId: replace ? u.expectLockId : null,
    };
    const chain = Array.isArray(u.chain) ? u.chain : [];

    const adoptReport = {};
    let result;
    await withStartLock(ctx, async () => {
      const seen = deps.inspectGateway(ctx.paths, ctx.env);
      if (seen.state === 'running' || seen.state === 'unknown') throw adoptRefusal(`这个目录里可洛进程 ${seen.record.pid} ${seen.state === 'running' ? '正在运行' : '查不到状态'}，没有接手。`);
      // A rollback target may still hold a live effective file from before it handed over: dry-run before anything.
      if (replace) forceEffectiveDryRun(ctx);
      result = importBundle(ctx, dir, manifest, {
        apply: deps.apply,
        replace,
        transformConfig: (cfg) => adoptConfig(cfg, { recipientsChanged, from: u.recipients ?? null, to: mine, toSettled: mineSettled, at: new Date(since).toISOString(), report: adoptReport }),
        // With the recipients the same, the notices stay, as config.json's do.
        clearNotices: recipientsChanged,
        afterLand: (store) => {
          landed = true;
          // What became of the D3 text in use, for the notes after READY.
          if (adoptReport.d3) pending.d3 = adoptReport.d3;
          store.setControl(CHAIN_CONTROL, JSON.stringify(chain), 'cli');
          store.setControl(PENDING_CONTROL, JSON.stringify(pending), 'cli');
        },
      });
      // The "done" mark is the commit point: the exporter's --abort stops there and --continue takes over here. An
      // adopt that could write it nowhere has not finished, whatever else landed.
      if (!priorImport(ctx.env, dir, id).done) throw new ImportFailed('记不下“接手已完成”');
      landed = true;
      try {
        if (recipientsChanged) recordModelChange(ctx, { from: u.recipients ?? null, to: mine, qqPlatformNotified: u.qqPlatformNotified === true });
      } finally {
        // This root is the consumer again: its own record of handing over, and last of all its lock file, go. (The
        // database and config.json copies of the lock went with the files the bundle replaced.) Whatever fails above
        // or here, --continue finishes this step (rollbackLockLeft).
        if (replace) dropOwnLock(ctx, u.expectLockId);
      }
    });
    ctx.log('cli_upgrade_adopt', { kind: u.direction });
    // The keys the state was running with, when they are not here yet or differ. Never parsed.
    const fromEnv = join(u.fromRoot, '.env');
    if (existsSync(fromEnv) && !sameBytes(fromEnv, ctx.paths.envFile)) copyEnvFile(fromEnv, ctx.paths.envFile);
    // The bundle is consumed (the registry says so): its copy of the database is not kept.
    removeWork(ctx, id);
    ctx.out(`${ctx.paths.root} 已接手状态（${id}）：账本和未结算额、去重、每日计数、4914/4915 锁存、暂停、告警、回复引用都带过来了。模式先是 dry-run。`);
    if (result.unmarked.length) ctx.out(`注意：没能在 ${result.unmarked.join('、')} 记下“接手已完成”。`);
    if (result.counts) {
      ctx.out(`重启恢复（可洛启动时做，这里只是预计）：${result.counts.sends_uncertain} 条发送会记成不确定，${result.counts.holds_unsettled} 笔预留会记成未结算（不重发，不当作没花）。`);
      if (result.counts.paid_paused) ctx.out('有未结算的付费，启动时会暂停付费（crash_unsettled）；付费暂停期间不会恢复 live，见 bin/clo status 和 bin/clo budget。');
    }
    return await finishAdopt(ctx, deps, { wait, first: true });
  } catch (e) {
    if (e instanceof ImportFailed) {
      ctx.err(`接手没做完（${e.detail}）。两个目录现在都不运行。到交出状态的那个目录运行 bin/clo upgrade --abort。`);
      return PEER_EXIT.afterConsumed;
    }
    if (landed) {
      ctx.err(`状态已经接手，但收尾出错（${e instanceof CliError ? e.message : (e?.code ?? e?.constructor?.name ?? '未知错误')}）。在这个目录运行 bin/clo upgrade --continue。`);
      return PEER_EXIT.pending;
    }
    ctx.err(e instanceof CliError ? e.message : `内部错误：${e?.message ?? e}`);
    return PEER_EXIT.nothingLanded;
  }
}

// Writes the row, keeping a mode decision another command stored meanwhile (settleUpgradeMode).
function setPending(ctx, pending) {
  return withStore(ctx, (store) => {
    const stored = jsonOr(store.getControl(PENDING_CONTROL), null);
    const next = stored?.id === pending.id && stored.modeDecided === true ? { ...pending, priorMode: 'dry-run', modeDecided: true } : pending;
    store.setControl(PENDING_CONTROL, JSON.stringify(next), 'cli');
    return next;
  });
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

// Steps 11 to 14 of an adopt, each safe to run again: doctor, the unit, the wait for READY, identity, the mode.
// Returns 0, 26 (not connected yet; the record stays and bin/clo upgrade --continue comes back here) or 27.
async function finishAdopt(ctx, deps, { wait, first = false }) {
  let pending = upgradePendingOf(ctx);
  if (!pending) throw new CliError('这个目录没有等着收尾的升级。');
  const sleep = deps.sleep ?? realSleep;
  const again = `处理好以后，在 ${ctx.paths.root} 运行 bin/clo upgrade --continue；现在在哪一步：bin/clo upgrade --status。`;

  const report = runDoctor(ctx, { level: FULL_LEVEL });
  if (!report.ok) {
    ctx.out(formatDoctor(report));
    ctx.err(`doctor 没有通过，服务没有启动。${again}`);
    return PEER_EXIT.pending;
  }

  const latch = readyState(ctx, pending.since).latch;
  if (latch !== null) ctx.out(`clo.db 里锁存着关闭码 ${latch}，它跟着状态过来了：可洛在这里也不会连接。`);
  const state = unitState(ctx);
  const running = state.installed && unitNamesRoot(state, ctx.paths.root) && ['active', 'activating', 'reloading'].includes(state.active);
  const start = latch === null && (first ? pending.wasActive : true);
  if (!running) {
    // The mark for "READY after this": set before the start is asked for.
    pending = setPending(ctx, { ...pending, since: ctx.now() });
    let code;
    try {
      code = installService(ctx, { flags: { '--move': true, ...(start ? { '--start': true } : {}) } }, { inspectGateway: deps.inspectGateway, inspectStartLock: deps.inspectStartLock, untrackedBot: deps.untrackedBot, noRestart: deps.noRestart });
    } catch (e) {
      if (!(e instanceof CliError)) throw e;
      ctx.err(e.message);
      code = 1;
    }
    if (code !== 0) {
      ctx.err(`服务单元没有换好或没有启动。${again}`);
      return PEER_EXIT.pending;
    }
    pending = setPending(ctx, { ...pending, step: start ? 'started' : 'unit' });
    if (!start) {
      ctx.out(latch !== null
        ? `服务单元已经指向这里，没有启动。先处理完平台那边的事，bin/clo ack terminal，再 systemctl --user start ${UNIT_SHORT}，然后 bin/clo upgrade --continue。`
        : `服务单元已经指向这里。升级前服务没有在运行，所以没有启动。要核对身份和模式：bin/clo upgrade --continue（它会启动服务）。`);
      return PEER_EXIT.pending;
    }
  } else if (pending.step !== 'started') {
    pending = setPending(ctx, { ...pending, step: 'started' });
  }

  // 13. READY: connected, a READY after the start, a fresh heartbeat, the username and the Key record.
  ctx.out(`等可洛连上并收到 READY（最多 ${wait} 秒）。`);
  const end = ctx.now() + wait * 1000;
  let seen = readyState(ctx, pending.since);
  while (!seen.ready && ctx.now() < end) {
    if (seen.latch !== null || unitActiveWord(ctx) === 'failed') break;
    await sleep(POLL_MS);
    seen = readyState(ctx, pending.since);
  }
  if (!seen.ready) {
    ctx.err(seen.latch !== null
      ? `平台关闭了连接（关闭码 ${seen.latch}），可洛不会重连。处理完平台那边的事，bin/clo ack terminal，systemctl --user start ${UNIT_SHORT}。${again}`
      : `还没有连上（或服务启动失败）。看 journalctl --user -u ${UNIT_SHORT} 和 bin/clo status。${whereNow(ctx)}。${again}`);
    return PEER_EXIT.pending;
  }

  // 14. Identity, then the mode.
  const notes = [];
  let cfg = readConfig(ctx);
  const appId = cfg.qq?.appId ?? '';
  const wasAcked = Boolean(pending.identity?.appId);
  let identityOk = Boolean(appId) && cfg.acks?.identityConfirmedAppId === appId;
  if (!identityOk && wasAcked && pending.identity.appId === appId && pending.identity.username && pending.identity.username === seen.username) {
    cfg.acks = { ...cfg.acks, identityConfirmedAppId: appId, identityConfirmedUsername: seen.username };
    writeConfig(ctx, cfg);
    deps.apply(ctx, cfg);
    identityOk = true;
    ctx.out(`机器人身份确认已保留：AppID 和平台返回的 READY 用户名（${seen.username}）都和你确认过的一样。`);
  } else if (!identityOk && wasAcked) {
    notes.push(pending.identity.username
      ? `机器人身份确认没有保留：平台这次返回的 READY 用户名是 ${seen.username}，和你确认过的不一样（或 AppID 变了）。看 bin/clo status 核对后 bin/clo ack identity。`
      : `机器人身份确认没有保留：之前那次确认没有记下 READY 用户名（它是在有这个功能之前做的，或确认时还没连上过），比不了。看 bin/clo status 核对用户名（现在是 ${seen.username}）后 bin/clo ack identity。`);
  }
  // Whether the models that landed are settled (a lock that matches config.json): if not, no D3 can count or be
  // recorded until they are, whatever records are kept.
  const settledNow = Boolean(d3SetOfConfig(ctx, readConfig(ctx)));
  if (!pending.recipientsChanged) {
    const kept = !pending.d3 || (!pending.d3.legacyDropped && !pending.d3.strayDropped);
    ctx.out(kept ? '每个群的“已告知”和 D3 记录保留：对话接口、模型和搜索接口都没有变。' : '每个群的“已告知”保留：对话接口、模型和搜索接口都没有变。');
    if (!settledNow) ctx.out(`D3：但接收方组合还定不下来（模型没锁定，或 config.json 的模型和锁定的不一致），现在没有 D3；按组合记下的记录都还在，组合定下来后它自己的那条照样适用。${D3_NEEDS_LOCK}。`);
  }
  if (pending.d3?.migrated) ctx.out('以前的版本记的那条 D3（只有 acks.d3，没有按组合记）已记到升级前在用的那个接收方组合下。');
  if (pending.d3?.legacyDropped) ctx.out('以前的版本记的那条 D3（只有 acks.d3）定不下是给哪个接收方组合记的（接收方变了，或升级后的模型还没锁定），没有保留，已清除；live 之前要重新 clo ack d3 <决定>。');
  if (pending.d3?.strayDropped) ctx.out('config.json 里的 acks.d3 不是任何接收方组合的记录（手改过，或是开发中的版本留下的），不算数，已清除；按组合记下的记录没有动。');
  // D3 missing and the owner at a terminal: the §4.2 points, and the decision typed in (DECISIONS.md, 用户定的
  // （2026-12-14，告知、D3、安装向导和运维）). Before the live check, so a recorded D3 lets live come back; after a change
  // of recipients the mode stays dry-run anyway. Without a terminal nothing is asked, as before.
  const term = { interactive: deps.isTTY ?? ctx.interactive, readLine: deps.readLine ?? ctx.readLine };
  const d3Counts = () => {
    const c = readConfig(ctx);
    const { current, legacyHome } = d3SetsOf(ctx, c);
    return Boolean(d3InForce(c, current, legacyHome));
  };
  const d3Asked = !d3Counts() && term.interactive;
  const d3Now = d3Asked ? promptD3IfMissing(ctx, term) : d3Counts();
  if (d3Now && d3Asked) deps.apply(ctx, readConfig(ctx));
  if (pending.recipientsChanged) {
    // D3 is kept per recipient set (DECISIONS.md, 用户定的（2026-12-15，D3 按接收方组合记录）): present without a
    // question means the new set's own earlier record applies.
    const d3Text = d3Now
      ? (d3Asked ? 'D3 已按你刚才输入的重新记录' : 'D3 用的是新组合以前的记录，不用重新记录，bin/clo d3 list 可以查看')
      : null;
    notes.push(d3Text
      ? `接收方或模型变了，已按模型变更清除每个群的“已告知”（${d3Text}）：按新的接收方重新告知各群（live 后在群里 @可洛 发 /clo notice，或你本人告知后 bin/clo group notice-done <群>）。`
      : `接收方或模型变了，已按模型变更清除每个群的“已告知”；新的接收方组合没有 D3 记录（${(pending.d3?.fromHasRecord ?? pending.d3?.kept) ? '原来那个组合的记录留在原来的组合下，换回那个组合时照样适用' : '原来那个组合也没有'}）：按新的接收方重新告知各群（live 后在群里 @可洛 发 /clo notice，或你本人告知后 bin/clo group notice-done <群>），${settledNow ? '再 bin/clo ack d3 <决定>' : '新的组合还定不下来（模型没锁定，或 config.json 的模型和锁定的不一致）：先锁定模型（bin/clo model refresh / bin/clo model lock …），再 bin/clo ack d3 <决定>'}。`);
  }
  let live = false;
  // The row as it is now: a clo mode run in another terminal during the wait settles the question (settleUpgradeMode).
  const stored = upgradePendingOf(ctx);
  if (stored?.id === pending.id && stored.modeDecided === true) pending = { ...pending, priorMode: 'dry-run', modeDecided: true };
  const decided = pending.modeDecided === true;
  if (pending.priorMode === 'live' && !decided) {
    if (identityOk && !pending.recipientsChanged) {
      const r = await deps.tryEnterLive(ctx, { source: 'upgrade' });
      live = r.ok;
      if (!r.ok) notes.push(['升级前是 live，但现在 live 的前置条件有没满足的，所以留在 dry-run：', ...r.lines, '处理好以后 bin/clo mode live。'].join('\n'));
    } else {
      notes.push('升级前是 live。上面的事做完之前留在 dry-run；做完后 bin/clo mode live。');
    }
  }
  cfg = readConfig(ctx);
  withStore(ctx, (store) => store.delControl(PENDING_CONTROL));
  removeWork(ctx, pending.id);
  ctx.log('cli_upgrade_done', { kind: pending.direction, state: live ? 'live' : 'dry-run' });

  const here = markerOf(ctx.paths.root).version;
  ctx.out(`${pending.direction === 'rollback' ? '回滚' : '升级'}完成：现在运行的是 ${here ?? ctx.paths.root}，服务单元指向 ${ctx.paths.root}。`);
  if (decided) ctx.out(`模式：${cfg.mode === 'live' && readEffective(ctx)?.mode === 'live' ? 'live' : 'dry-run'}（切换之后你自己用 clo mode 定过，这里没有改）。`);
  else {
    ctx.out(pending.priorMode === 'live'
      ? (live ? '模式：live（和之前一样；重新检查了 clo mode live 的全部前置条件，都通过）。可洛会回复准入群里的 @，这会产生费用。' : '模式：dry-run（之前是 live，见下面）。')
      : '模式：dry-run（和之前一样）。');
  }
  for (const n of notes) ctx.out(n);
  ctx.out(`${pending.fromRoot} 已经锁住，不会再连接。那里还留着 .env（里面的 Key 还能用）、日志和一份过时的 clo.db，程序没有删。`);
  if (pending.direction === 'upgrade') {
    ctx.out(`要换回去：在这里 bin/clo upgrade --rollback（带回去的是这里之后的状态）。确定不再回去以后，把 ${pending.fromRoot} 整个删掉（rm -rf），不要只删其中几个文件。`);
  } else {
    // A bare `clo upgrade` only finds the latest final release (seen on a real server, 2026-12-15: with pre-releases
    // only it downloads nothing), so the way back up names the version.
    ctx.out(`${pending.fromRoot} 是回滚前的那个版本，留着也不会运行。要再升到那个版本，先把它整个删掉（rm -rf），再在这里 bin/clo upgrade --version ${pending.fromVersion ?? '<那个版本的标签>'}。不带 --version 时升到的是最新的正式发布；预发布（-rcN）只能用 --version 指明。`);
  }
  ctx.out(INTEGRITY_NOTE);
  if (!d3Counts() && !pending.recipientsChanged && d3Asked && settledNow) ctx.out('D3 还没有记录（QQ 协议 §4.2 的决定要由你本人做出）：bin/clo ack d3 <决定>。');
  ctx.out('这条命令主要靠离线测试，在真实服务器上只跑过很少几次：请用 bin/clo status 和 systemctl --user status clo-qq 自己再核对一遍。');
  return notes.length ? PEER_EXIT.dryRun : PEER_EXIT.ok;
}

async function cmdContinue(ctx, deps, flags) {
  const wait = parseWait(flags);
  assertServer(ctx);
  assertServiceHost(ctx, 'upgrade');
  const pending = upgradePendingOf(ctx);
  // Before the lock check: the one locked state this command resolves.
  const lockLeft = rollbackLockLeft(ctx, pending);
  if (!lockLeft) assertNotLocked(ctx, deps);
  if (!pending) throw new CliError('这个目录没有等着收尾的升级。升级要是停在更早的一步，在交出状态的那个目录看 bin/clo upgrade --status。');
  // Before the "done" mark the exporter's --abort is the one way on: two commands for one state would let the owner
  // run both, and the abort would then delete the directory that runs.
  if (!adoptCommitted(ctx, pending)) throw new CliError(NOT_COMMITTED(pending));
  return withUpgradeLock(ctx, pending.id, async () => {
    if (lockLeft) {
      await withStartLock(ctx, async () => {
        if (rollbackLockLeft(ctx, pending)) dropOwnLock(ctx, pending.expectLockId);
      });
      assertNotLocked(ctx, deps);
      ctx.out(`上次回滚在最后一步中断了：状态已经在这里，这个目录自己的迁出锁文件（${pending.expectLockId}）还没删。现在删掉了，接着收尾。`);
    }
    return finishAdopt(ctx, deps, { wait });
  });
}

// ---- abort, status ----

// Undoes a switch that did not complete, from the directory that exported. Only while the other directory has not
// finished adopting: after that its state is the newer one, and the way back is --rollback from there.
async function cmdAbort(ctx, deps) {
  assertServer(ctx);
  assertServiceHost(ctx, 'upgrade');
  const journal = readJournal(ctx);
  if (!journal || journal.unreadable || !OPEN_PHASES.includes(journal.phase)) throw new CliError('这个目录没有停在半路的升级或回滚，没有要撤销的。');
  const { id, direction, peerRoot } = journal;
  const bundle = join(workDirOf(ctx.env, id), 'bundle');
  const prior = priorImport(ctx.env, existsSync(bundle) ? bundle : null, id);
  if (prior.seen && prior.done) throw new CliError(`${peerRoot} 已经接手完了，之后的账本、去重和锁存都在那边，这里的是旧的，不撤销。${backHere(journal)}`);
  // The same answer from the other directory's own rows, for a registry that was lost: an adopt that went past its
  // first step, or finished, has run or may run there.
  if (existsSync(peerRoot)) {
    const peer = pathsAt(peerRoot);
    const peerPending = jsonOr(controlRaw(peer.db, PENDING_CONTROL), null);
    const peerIn = jsonOr(controlRaw(peer.db, MOVED_IN_CONTROL), null);
    const past = peerPending?.id === id && peerPending.step !== 'adopted';
    const finished = !peerPending && peerIn?.bundleId === id && existsSync(peer.configJson) && !existsSync(`${peer.db}.superseded`);
    if (past || finished) throw new CliError(`${peerRoot} 已经接手并且往下做了（它自己的记录是这么写的），之后的状态在那边，这里不撤销。到那个目录运行 bin/clo upgrade --status。`);
  }
  const unit = unitState(ctx);
  if (unit.installed && !unitNamesRoot(unit, ctx.paths.root)) throw new CliError(`服务单元已经指向 ${unit.root ?? '另一个目录'}，不在这里撤销。到那个目录运行 bin/clo upgrade --status。`);
  // A run that died before this directory was locked never handed anything over: the service may still be running
  // here, and it is left as it is. Once the lock is written the unit must be stopped before anything is undone.
  const lockedHere = (() => {
    const m = movedOutOf(ctx);
    return m.latched && m.bundleId === id;
  })();
  const unitBusy = unit.installed && ['active', 'activating', 'reloading', 'deactivating', 'unknown'].includes(unit.active);
  if (unitBusy && (lockedHere || prior.seen)) throw new CliError(`${UNIT_SHORT} 服务现在是 ${unit.active}，不撤销。先 systemctl --user stop ${UNIT_SHORT}。`);

  return withUpgradeLock(ctx, id, async () => {
    const notes = [];
    // The other side first: whatever of this state landed there must be gone before this directory unlocks.
    if (existsSync(peerRoot)) {
      const pctx = ctxAt(ctx, peerRoot);
      await withStartLock(pctx, async () => {
        const seen = deps.inspectGateway(pctx.paths, ctx.env);
        if (seen.state === 'running' || seen.state === 'unknown') throw new CliError(`${peerRoot} 里有可洛进程 ${seen.record.pid}${seen.state === 'running' ? '在运行' : '查不到状态'}，不撤销。`);
        if (direction === 'upgrade') {
          if (journal.createdPeer && !removeRoot(peerRoot)) notes.push(`没能删掉 ${peerRoot}，请你本人 rm -rf 它（先删里面的 config.json）`);
        } else {
          // A rollback target: back to what it was, a locked directory holding its old snapshot.
          const old = `${pctx.paths.db}.superseded`;
          if (existsSync(old)) {
            for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(`${pctx.paths.db}${suffix}`, { force: true });
            renameSync(old, pctx.paths.db);
          }
          if (journal.peerLock?.bundleId) {
            const at = journal.peerLock.at ?? new Date(ctx.now()).toISOString();
            writeAtomic(join(peerRoot, MOVED_OUT_FILE), movedOutText(journal.peerLock.bundleId, at));
            // The config.json copy of its lock too: the config written there by the half-done adopt carries none.
            try {
              setConfigLock(pctx, movedOutRecord(journal.peerLock.bundleId, at));
            } catch {
              // A config.json that cannot be read or written: the file and the database row still lock it.
            }
          }
          rmSync(join(pctx.paths.cloDir, `import-${id}.tmp`), { recursive: true, force: true });
          if (!movedOutAtRoot(peerRoot).latched) throw new CliError(`没能把 ${peerRoot} 重新锁住，不撤销。`);
        }
      });
    }
    if (notes.length) throw new CliError(`${notes.join('；')}。这里的锁没有解除，处理后再运行 bin/clo upgrade --abort。`);
    const moved = movedOutOf(ctx);
    await withStartLock(ctx, async () => {
      if (moved.latched && moved.bundleId === id) liftMovedOutLock(ctx);
    });
    const reg = registryFile(ctx.env, id);
    if (reg) rmSync(reg, { force: true });
    removeWork(ctx, id);
    writeJournal(ctx, journal, 'aborted');
    ctx.log('cli_upgrade_abort', { kind: direction });
    ctx.out(`已撤销没做完的${direction === 'rollback' ? '回滚' : '升级'}（${id}）：${lockedHere ? '这个目录的锁已解除，' : '这个目录'}还是原来的版本和状态。`);
    const stillLocked = movedOutOf(ctx);
    if (stillLocked.latched) {
      ctx.out(`这个目录还有另一把迁出锁（${stillLocked.bundleId ?? '读不出编号'}），不是这次留下的，没有动。服务没有启动。`);
      return UPGRADE_EXIT.ok;
    }
    if (unitBusy) {
      ctx.out(`${UNIT_SHORT} 服务一直在这个目录运行（那次${direction === 'rollback' ? '回滚' : '升级'}在停服务之前就中断了），没有动它。`);
    } else if (journal.wasActive) {
      if (startUnit(ctx)) ctx.out(`已重新启动 ${UNIT_SHORT}。用 bin/clo status 确认。`);
      else {
        // Undone, but the service is down: the code of an undo, not of a refusal that changed nothing.
        ctx.err(`撤销做完了，但 ${UNIT_SHORT} 没能启动，现在服务是停着的：查 journalctl --user -u ${UNIT_SHORT}，再 systemctl --user start ${UNIT_SHORT}。`);
        return UPGRADE_EXIT.undone;
      }
    } else {
      ctx.out(`升级前服务没有在运行，所以没有启动。要启动：systemctl --user start ${UNIT_SHORT}。`);
    }
    return UPGRADE_EXIT.ok;
  });
}

// How to use the version of a directory that handed its state over, by the direction of that hand-over.
function backHere(journal) {
  return journal.direction === 'rollback'
    ? `这个目录是回滚前的那个版本，不会再运行，也不能从 ${journal.peerRoot} 再“回滚”到这里。要再用这个版本：把这个目录整个删掉（rm -rf），再到 ${journal.peerRoot} 运行 bin/clo upgrade${journal.fromVersion ? ` --version ${journal.fromVersion}` : ''}。`
    : `要回到这里，到 ${journal.peerRoot} 运行 bin/clo upgrade --rollback。`;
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

const STEP_TEXT = { adopted: '状态已接手，服务单元还没换', unit: '服务单元已指向这里，还没启动', started: '已启动，还没等到 READY 或还没核对身份和模式' };

// Where an upgrade stands in this directory, for clo upgrade --status and clo status. Reads only.
export function upgradeStatusLines(ctx) {
  const lines = [];
  if (!isServerLayout(ctx)) return lines;
  const journal = readJournal(ctx);
  const pending = upgradePendingOf(ctx);
  const chain = upgradeChainOf(ctx);
  const moved = movedOutOf(ctx);
  if (journal?.unreadable) lines.push(`升级：${journalFile(ctx.paths)} 读不出来。`);
  else if (journal) {
    const what = journal.direction === 'rollback' ? '回滚' : '升级';
    const reg = priorImport(ctx.env, null, journal.id);
    // A root that took the state back and has only its own lock file left is described by the pending line below.
    if (rollbackLockLeft(ctx, pending)) lines.length = 0;
    else if (journal.phase === 'done' && moved.latched && moved.bundleId === journal.id) {
      lines.push(`升级：这个目录已经由 clo upgrade 交给 ${journal.peerRoot}（${what} ${journal.id}，${journal.at}），这里锁住不再运行。${backHere(journal)}不要用 clo move cancel。${journal.direction === 'rollback' ? '' : '确定不再回来以后，整个删掉这个目录。'}`);
    } else if (journal.phase === 'staged') {
      lines.push(`升级：上次的${what}（${journal.id}）在停服务之前就中断了（下载、安装或预检的时候），这里的版本没有受影响。在这里 bin/clo upgrade --abort 清理（${journal.createdPeer ? `会删掉 ${journal.peerRoot}，里面可能有一份 .env 的副本` : '不删任何目录'}；临时文件夹也会删），再重新运行。`);
    } else if (journal.phase === 'stopping') {
      // The journal moves on only after the export returned: the lock may already be written.
      const lockedHere = moved.latched && moved.bundleId === journal.id;
      lines.push(`升级：上次的${what}（${journal.id}）停在“${lockedHere ? '已停服务，这里已锁住，导出没做完' : '已停服务、还没锁住'}”。在这里 bin/clo upgrade --abort（${lockedHere ? '解除锁，' : ''}${journal.wasActive ? '会重新启动服务' : '服务原来就停着'}）。`);
    } else if (['exported', 'handed'].includes(journal.phase)) {
      if (reg.seen && reg.done) lines.push(`升级：${journal.peerRoot} 已经接手完了（${what} ${journal.id}），这里锁住不再运行。到那个目录运行 bin/clo upgrade --status / --continue。`);
      else if (reg.seen) lines.push(`升级：${what}（${journal.id}）停在半路，${journal.peerRoot} 接手到一半，现在两个目录都不运行。在这里 bin/clo upgrade --abort，然后可以再试。`);
      else lines.push(`升级：${what}（${journal.id}）停在“这里已锁住、${journal.peerRoot} 还没接手”。在这里 bin/clo upgrade --abort（解除锁${journal.wasActive ? '并重新启动服务' : ''}）。`);
    }
  }
  if (pending && !adoptCommitted(ctx, pending)) {
    lines.push(`升级：${NOT_COMMITTED(pending)}`);
  } else if (pending && rollbackLockLeft(ctx, pending)) {
    lines.push(`升级：这个目录接回了 ${pending.fromRoot} 的状态（回滚 ${pending.id}），只差最后一步：它自己的迁出锁文件还没删，所以现在还锁着。在这里 bin/clo upgrade --continue（删掉那个文件并接着收尾）；不要用 clo move cancel。`);
  } else if (pending) {
    lines.push(`升级：这个目录接手了 ${pending.fromRoot} 的状态（${pending.direction === 'rollback' ? '回滚' : '升级'} ${pending.id}），还没收尾：${STEP_TEXT[pending.step] ?? pending.step}。${whereNow(ctx)}${pending.modeDecided === true ? '（模式是你之后自己用 clo mode 定的，收尾时不会改）' : ''}。接着做：bin/clo upgrade --continue；要换回去：bin/clo upgrade --rollback。`);
  }
  if (chain.length && !moved.latched && !(pending && !adoptCommitted(ctx, pending))) {
    const top = chain.at(-1);
    lines.push(`升级：上一个版本的目录是 ${top.root}（${top.version ?? '没有版本号'}），可以用 bin/clo upgrade --rollback 换回去；它不在了就换不回去。`);
  }
  return lines;
}

function cmdStatus(ctx) {
  assertServer(ctx);
  const here = markerOf(ctx.paths.root);
  ctx.out(`这里：${ctx.paths.root}，版本 ${here.version ?? '（没有版本号）'}${here.repo ? `，来自 ${here.repo}` : ''}。`);
  const unit = unitState(ctx);
  ctx.out(unit.installed ? `服务单元：指向 ${unit.root ?? '（读不出来）'}，状态 ${unit.active}。` : '服务单元：没有安装。');
  const moved = movedOutOf(ctx);
  ctx.out(moved.latched ? `迁出锁：有（${moved.bundleId ?? '读不出编号'}）。` : '迁出锁：无。');
  const lines = upgradeStatusLines(ctx);
  if (lines.length) lines.forEach((l) => ctx.out(l));
  else ctx.out('升级：没有进行中或没收尾的升级。');
  return UPGRADE_EXIT.ok;
}

// deps (from clo.mjs): untrackedBot, apply, tryEnterLive, inspectGateway, inspectStartLock, noRestart, movedMessage;
// tests add runPeer, sleep, spawn, isTTY and readLine (the owner's terminal, for the D3 question).
export async function cmdUpgrade(ctx, { positional, flags }, deps) {
  const sub = positional[0];
  const SYNOPSIS = '用法：clo upgrade [--version <标签>] [--file <压缩包>] | --check | --rollback | --continue | --abort | --status';
  if (sub !== undefined && (!['preflight', 'adopt'].includes(sub) || positional.length > 1)) throw usage(SYNOPSIS);
  const modes = MODE_FLAGS.filter((f) => flags[f]);
  if (modes.length > 1) throw usage(`${modes.join(' 和 ')} 不能一起用。`);
  // Before anything runs: a flag this form does not take. A mistyped --check must not become an upgrade.
  const form = sub ?? modes[0] ?? 'forward';
  const unknown = Object.keys(flags).filter((f) => !UPGRADE_FLAGS[form].includes(f));
  if (unknown.length) {
    const what = sub ? `clo upgrade ${sub}` : (modes[0] ? `clo upgrade ${modes[0]}` : 'clo upgrade');
    const takes = UPGRADE_FLAGS[form].filter((f) => f !== modes[0]);
    throw new CliError(`${what} 不认识 ${unknown.join(' ')}（${takes.length ? `它只带 ${takes.join(' ')}` : '它不带别的参数'}）。什么都没有做。\n${SYNOPSIS}`, { code: sub === 'adopt' ? PEER_EXIT.nothingLanded : UPGRADE_EXIT.usage });
  }
  if (sub === 'preflight') return cmdPreflight(ctx, flags);
  if (sub === 'adopt') return cmdAdopt(ctx, deps, flags);
  if (modes[0] === '--status') return cmdStatus(ctx);
  if (modes[0] === '--check') return cmdCheck(ctx, deps, flags);
  if (modes[0] === '--abort') return cmdAbort(ctx, deps);
  if (modes[0] === '--continue') return cmdContinue(ctx, deps, flags);
  if (modes[0] === '--rollback') return cmdRollback(ctx, deps, flags);
  return cmdForward(ctx, deps, flags);
}
