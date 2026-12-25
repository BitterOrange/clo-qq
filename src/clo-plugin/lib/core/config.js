// Paths, business config validation, the effective reader and live preconditions.
import { MONTH_RESET_DAY_DEFAULT } from './budgetLines.js';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { POLICY_CATEGORIES, POLICY_V1_SHA256 } from './contentPolicy.js';
import { DECISION_INPUT_TOKENS, usdToMicros } from './ledger.js';
import { searchLockUsable } from './models.js';
import { DEFAULT_LOG_DAYS } from './logRotate.js';
import { parseCron } from './cron.js';
import { IMAGE_HOST_SUFFIXES, isQqMediaHost, PICTURES_PER_PERSON_DEFAULT } from './images.js';
import { MOVED_OUT_FILE } from './moved.js';
import { LOCAL_RULES_FILE } from './localRules.js';
import { d3InForce, d3RecordsProblems } from './d3Records.js';
import { TONES } from './tone.js';
import { isSelector, MODEL_IDS, MODEL_TABLE, modelRow, refusalOf, SELECTORS } from './providers/modelLines.js';
import {
  hardCapAckProblems, KEY_ENV, MODEL_ID_RULES, PROVIDER_ENTRY_FIELDS, PROVIDER_KINDS, PROVIDER_NAME_RE,
  providerOfConfig, providerOfEffective, providerRulesRecorded,
} from './providers/registry.js';
import {
  SEARCH_BLOCK_FIELDS, SEARCH_BLOCK_LIMITS, SEARCH_CEILINGS, SEARCH_DEFAULT_BASE, SEARCH_DEFAULTS, SEARCH_LOCK_ID, SEARCH_MODEL, SEARCH_OFF,
  SEARCH_PROVIDERS, searchCapAckProblems, searchCapsOf, searchCeilingOf, searchDefaultOf, searchInline, searchOnInConfig, searchProviderOf,
  searchRulesRecorded,
} from './providers/searchRegistry.js';

export { providerOfConfig, providerOfEffective };

export class ConfigError extends Error {}

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..', '..');
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
const HEARTBEAT_FRESH_MS = 90000;
const SECRET_KEY = /^(client_?secret|app_?secret|api_?key|secret|token|password)$/i;
const DEFAULT_MAX_PART_CHARS = 1500;
// Optional. Left out, the ledger's own defaults apply.
const BUDGET_WAITS = ['decisionRetryMs', 'creditsRetryMs', 'unsettledClearMs', 'unsettledClearReads'];
// A decision on a model that always thinks needs room for the thinking (as models.js on OpenRouter).
const MANDATORY_THINKING_MIN_TOKENS = 2000;
// The migration guide's advice for max_tokens at effort xhigh or max. A warning only.
const XHIGH_MIN_TOKENS = 64000;

// The process that answers QQ is the project's own runtime (src/bot/main.mjs), the only one this build has. The field
// stays optional in config.json: written, it must be 'own'; left out, it is 'own' (DECISIONS.md, 用户定的（2026-12-12，
// 现在删除 OpenClaw）, R3).
export const RUNTIMES = Object.freeze(['own']);
export const DEFAULT_RUNTIME = 'own';
// What an effective file written by a build that still ran the OpenClaw Gateway may name. Such a file keeps its shape
// for a reader, and nothing in this build runs on it: the bot refuses to start on it and stops if it appears.
const LEGACY_EFFECTIVE_RUNTIME = 'openclaw';
// What validation says to a config.json that still names it (R3). Not a reason to fall back to dry-run: the recipients
// of the messages are the same, so the notices and D3 still hold.
export const RUNTIME_REMOVED_MESSAGE = '这一版已经没有 OpenClaw 运行时。把 config.json 里的 "runtime": "openclaw" 改成 "own"（或者删掉这一行），再运行 clo apply';
// What the owner is told when the bot refuses an effective.json that names another runtime, or none (an older build
// that ran the OpenClaw Gateway wrote it): the file stays readable, the bot does not connect on it, and clo apply is
// the fix (owner's decision, 2026-12-14, item A). clo start and clo run apply before they start, so only a bot started
// some other way, or a file changed under a running bot, gets here.
export const EFFECTIVE_RUNTIME_STALE_MESSAGE = 'effective.json 不是这一版的 clo apply 写的（里面的 "runtime" 是 "openclaw"，或者没有写），可洛进程不在它上面连接。运行 clo apply，按 config.json 重新生成 effective.json；config.json 里还写着 "runtime": "openclaw" 的话，clo apply 会拒绝，并说明怎么改。clo start 和 clo run 启动前会自己先 clo apply';
/** True for an effective file this build's bot refuses for its runtime: one that names another runtime, or none. */
export const effectiveRuntimeStale = (eff) => eff !== null && typeof eff === 'object' && eff.runtime !== 'own';
// Keys an older config.json may still carry that no longer do anything here. doctor names the ones present.
// claudeModel.cacheRetention is still validated (only 'short'); the bot always sends the 5-minute cache mark, so the key
// changes nothing it sends or holds (owner's decision, 2026-12-14, item 4).
export const IGNORED_CONFIG_KEYS = Object.freeze(['gatewayPort', 'privacy.replaceSystemPrompt', 'claudeModel.cacheRetention']);
export const ignoredKeysIn = (cfg) => IGNORED_CONFIG_KEYS.filter((k) => k.split('.').reduce((o, part) => (o !== null && typeof o === 'object' ? o[part] : undefined), cfg) !== undefined);
// The decision input limits buildEffective sets. Exported so the Anthropic probe uses the bot's numbers.
export const DECISION_RETENTION_DEFAULTS = Object.freeze({ decisionLines: 15, decisionLineChars: 200, decisionCurrentChars: 800 });

export const runtimeOf = (cfgOrEffective) => cfgOrEffective?.runtime ?? DEFAULT_RUNTIME;

const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;

function realOrSelf(p) {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

// ---- Layouts (docs/server-layout.md section 2) ----
// 'plain': everything hangs off one root (a dev checkout, a test root, a release directory unpacked by hand).
// 'xdg': the program is a release under <HOME>/.local/share/clo-qq/releases/, the configuration is in
// <HOME>/.config/clo-qq and the state in <HOME>/.local/state/clo-qq. Offline-tested only; no xdg install has run on a
// real server.
export const LAYOUT_PLAIN = 'plain';
export const LAYOUT_XDG = 'xdg';
// The marker the installer writes in the program base. Its presence, not an environment variable, selects the layout.
export const BASE_MARKER = 'clo-base.json';
export const BASE_MARKER_VERSION = 1;
export const BASE_MARKER_TEXT = `${JSON.stringify({ layout: LAYOUT_XDG, v: BASE_MARKER_VERSION })}\n`;
export const RELEASES_DIR = 'releases';
export const CURRENT_LINK = 'current';
export const PREVIOUS_LINK = 'previous';

// The three fixed locations under a home directory. XDG_DATA_HOME, XDG_CONFIG_HOME and XDG_STATE_HOME are never read:
// a shell and the user manager can hold different values, and two values would be two states for one AppID.
export const xdgDirsOf = (home) => ({
  base: join(home, '.local', 'share', 'clo-qq'),
  configDir: join(home, '.config', 'clo-qq'),
  stateDir: join(home, '.local', 'state', 'clo-qq'),
});

// The names of the XDG_*_HOME variables that point somewhere other than the default under HOME. The installer and
// clo install refuse on any: nothing here would follow them, and the owner should know that before files are written.
export function xdgHomesElsewhere(env = process.env) {
  if (!env.HOME) return [];
  const defaults = { XDG_DATA_HOME: ['.local', 'share'], XDG_CONFIG_HOME: ['.config'], XDG_STATE_HOME: ['.local', 'state'] };
  return Object.entries(defaults).filter(([name, parts]) => env[name] && resolve(env[name]) !== resolve(env.HOME, ...parts)).map(([name]) => name);
}

// The program base of a release at <base>/releases/<name>, when the base carries the marker; null for every other
// location (the plain layout). A marker that exists and does not read as this layout's is refused, not ignored: read as
// "plain", the release would look for .env and clo.db inside itself.
function markedBaseOf(repoRoot) {
  const releases = dirname(repoRoot);
  if (basename(releases) !== RELEASES_DIR) return null;
  const base = dirname(releases);
  let text;
  try {
    text = readFileSync(join(base, BASE_MARKER), 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw new ConfigError(`读不了安装标记 ${BASE_MARKER}（${err?.code ?? '未知错误'}），不知道配置和状态在哪里，不运行。`);
  }
  let marker = null;
  try {
    marker = JSON.parse(text);
  } catch {
    // Falls through to the refusal below.
  }
  if (marker?.layout !== LAYOUT_XDG || marker.v !== BASE_MARKER_VERSION) {
    throw new ConfigError(`安装标记 ${BASE_MARKER} 的内容这个版本不认识，不知道配置和状态在哪里，不运行。`);
  }
  return base;
}

// Where the owner's rules file is, for a paths object that may have been built by hand (tests) without the field.
export const localRulesFileOf = (paths) => paths.localRulesFile ?? (paths.configJson ? join(dirname(paths.configJson), LOCAL_RULES_FILE) : undefined);

/**
 * Every path the console and the bot's launcher use. The layout comes from the program's own location and HOME only:
 * - CLO_TEST_ROOT (test mode) selects the plain layout at that root, as before (the one exception is xdgInTestMode,
 *   below);
 * - a release under a marked base at <HOME>/.local/share/clo-qq is the xdg layout;
 * - a marked base anywhere else is refused: a copied tree must not find another user's configuration and state;
 * - everything else is the plain layout at the program's own root.
 * root is the plain layout's single root and null in the xdg layout, where nothing may hang off one directory:
 * program files are at repoRoot, .env / config.json / versions.lock.json in configDir, state in stateDir, and the
 * unit names unitRoot.
 * repoRoot: where the program is. Production never passes it (it is this module's own location); a test passes the
 * release directory of a tree it built. It is an argument and not an environment variable on purpose: nothing in the
 * environment can say where the data is.
 * xdgInTestMode: only with a repoRoot a test passes (makeContext gives it in test mode alone). The layout then comes
 * from that tree as in production, and CLO_TEST_ROOT only switches test mode on (the loopback guard, the test hooks);
 * a tree without a marked base is still the plain layout at CLO_TEST_ROOT.
 */
export function resolvePaths(env = process.env, { repoRoot = REPO_ROOT, xdgInTestMode = false } = {}) {
  const testRoot = env.CLO_TEST_ROOT ? resolve(env.CLO_TEST_ROOT) : null;
  const markedBase = testRoot && !xdgInTestMode ? null : markedBaseOf(repoRoot);
  let layoutKind = LAYOUT_PLAIN;
  let root = testRoot ?? repoRoot;
  let base = null;
  let configDir = root;
  let stateDir = root;
  let runtime = join(root, '.runtime');
  let unitRoot = root;
  if (markedBase) {
    if (!env.HOME) throw new ConfigError('没有 HOME，找不到配置和状态的位置（~/.config/clo-qq、~/.local/state/clo-qq），不运行。');
    const dirs = xdgDirsOf(resolve(env.HOME));
    if (!samePath(realOrSelf(dirs.base), realOrSelf(markedBase))) {
      throw new ConfigError('这份程序不在 ~/.local/share/clo-qq 里（可能是从别处复制来的，或者 HOME 不是安装它的那个用户的），不运行：它不能去用另一个位置的配置和状态。用安装脚本在这个用户下重新安装。');
    }
    layoutKind = LAYOUT_XDG;
    root = null;
    base = markedBase;
    configDir = dirs.configDir;
    stateDir = dirs.stateDir;
    runtime = join(stateDir, 'runtime');
    unitRoot = join(base, CURRENT_LINK);
  }
  const envFile = join(configDir, '.env');
  if (testRoot) {
    const real = join(repoRoot, '.env');
    if (samePath(envFile, real) || samePath(realOrSelf(envFile), realOrSelf(real))) {
      throw new ConfigError('CLO_TEST_ROOT resolves envFile to the real project .env');
    }
  }
  const cloDir = join(runtime, 'clo');
  const logsDir = join(runtime, 'logs');
  return {
    layoutKind,
    repoRoot,
    root,
    base,
    configDir,
    stateDir,
    // What the unit's ExecStart is built from and compared with: <base>/current in the xdg layout, so the unit never
    // changes at an upgrade; the root otherwise.
    unitRoot,
    runtime,
    configJson: join(configDir, 'config.json'),
    envFile,
    versionsLock: join(configDir, 'versions.lock.json'),
    localRulesFile: join(configDir, LOCAL_RULES_FILE),
    // The file copy of the moved-out lock (clo move export).
    movedOutFile: join(stateDir, MOVED_OUT_FILE),
    // Only what an older build left there: nothing is created in it or read from it. Kept so its mode is narrowed.
    legacyStateDir: join(runtime, 'state'),
    // The bot process's HOME, so it never reads the user's own.
    home: join(runtime, 'home'),
    gatewayCwd: join(runtime, 'gateway-cwd'),
    cloDir,
    effectiveJson: join(cloDir, 'effective.json'),
    db: join(cloDir, 'clo.db'),
    logsDir,
    eventLog: join(logsDir, 'events.jsonl'),
    gatewayLog: join(logsDir, 'gateway.log'),
    pidFile: join(runtime, 'pids', 'gateway.json'),
    systemPromptFile: join(cloDir, 'system-prompt.md'),
  };
}

const under = (dir, file) => {
  const rel = relative(dir, file);
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)) ? rel : null;
};

/**
 * How a file of this install is named in a message. Plain layout: relative to the root, as before ('.env',
 * '.runtime/clo/clo.db', '.' for the root). xdg layout: under '~', by which of the three locations holds it, so no
 * home directory or user name is printed.
 */
export function shownPath(paths, file) {
  if (paths.layoutKind !== LAYOUT_XDG) return relative(paths.root, file) || '.';
  for (const [dir, shown] of [[paths.configDir, '~/.config/clo-qq'], [paths.stateDir, '~/.local/state/clo-qq'], [paths.base, '~/.local/share/clo-qq']]) {
    const rel = under(dir, file);
    if (rel !== null) return rel ? `${shown}/${rel.split(sep).join('/')}` : shown;
  }
  return basename(file);
}

/** The runtime folder's name in a message: '.runtime' or '~/.local/state/clo-qq/runtime'. */
export const shownRuntime = (paths) => shownPath(paths, paths.runtime);

/**
 * xdg layout only: why this release must not run a command, or null. All releases see one configuration and one
 * state, so only the release <base>/current points to may touch them; an old shell inside a previous release, or
 * releases/<old>/bin/clo typed by hand, would run old code on the live state. A current link that is missing or
 * cannot be resolved refuses too.
 */
export function notCurrentRefusal(paths) {
  if (paths.layoutKind !== LAYOUT_XDG) return null;
  let current = null;
  try {
    current = realpathSync(paths.unitRoot);
  } catch {
    // No current link, or one that points nowhere.
  }
  if (current !== null && samePath(current, realOrSelf(paths.repoRoot))) return null;
  return current === null
    ? '~/.local/share/clo-qq/current 不存在或指向的目录不在了，这个版本不是在用的版本，不运行任何命令。安装没有做完的话，重新运行安装脚本；否则先查清这个链接。'
    : '这个版本不是在用的版本（~/.local/share/clo-qq/current 指的是另一个版本）。所有版本共用一份配置和状态，旧版本的程序不能再碰它。用 ~/.local/bin/clo（或 ~/.local/share/clo-qq/current/bin/clo）运行。';
}

export function loadBusinessConfig(path) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    throw new ConfigError(`cannot read config: ${err.code ?? 'read error'}`);
  }
  try {
    return JSON.parse(text.replace(/^﻿/, ''));
  } catch {
    throw new ConfigError('config is not valid JSON');
  }
}

function isLoopbackUrl(url) {
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && ['127.0.0.1', '[::1]', 'localhost'].includes(u.hostname);
  } catch {
    return false;
  }
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isPos = (v) => isNum(v) && v > 0;
const isNonNeg = (v) => isNum(v) && v >= 0;
const isPosInt = (v) => Number.isInteger(v) && v > 0;
const isStr = (v) => typeof v === 'string' && v.length > 0;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const hasSpace = (v) => /\s/u.test(v);
// Nothing reads a local number: wiring one in would change what someone in danger is told.
const noLocalNumbers = (v) => v === undefined || v === '';

function findSecretKeys(node, path, out) {
  if (!isObj(node)) return;
  for (const [k, v] of Object.entries(node)) {
    const here = path ? `${path}.${k}` : k;
    if (SECRET_KEY.test(k)) out.push(here);
    findSecretKeys(v, here, out);
  }
}

// Checks the budget tier order on its own, since live preconditions reuse it.
export function tiersValid(budget) {
  if (!isObj(budget)) return false;
  const { interjectUsd, searchUsd, namedUsd, addressedUsd, dailyUsd } = budget;
  if (![interjectUsd, searchUsd, namedUsd, addressedUsd, dailyUsd].every(isNonNeg)) return false;
  return interjectUsd <= searchUsd && searchUsd <= namedUsd && namedUsd <= addressedUsd && addressedUsd === dailyUsd;
}

function validateModelBlock(block, path, err) {
  if (!isObj(block)) return err(path, 'required');
  if (!isStr(block.id)) return err(`${path}.id`, 'required');
  if (block.id === 'openrouter/auto') err(`${path}.id`, 'openrouter/auto is not allowed');
  else if (isSelector(block.id)) {
    if (path === 'decisionModel') err(`${path}.id`, 'the selector is for the primary model only');
  } else if (!/^anthropic\/[^:\s]+$/.test(block.id)) err(`${path}.id`, `must be one of ${Object.keys(SELECTORS).join(', ')} or an anthropic/ model id with no :suffix`);
  else if (refusalOf(block.id)) err(`${path}.id`, `${refusalOf(block.id)}; supported: ${MODEL_IDS.map((id) => MODEL_TABLE[id].openrouterId).join(', ')}`);
  if (!isStr(block.effort)) err(`${path}.effort`, 'required');
  if (!isPosInt(block.maxTokens)) err(`${path}.maxTokens`, 'must be a positive integer');
  return undefined;
}

export function validateBusinessConfig(cfg, { env = process.env } = {}) {
  const errors = [];
  const warnings = [];
  const err = (path, message) => { errors.push({ path, message }); };
  if (!isObj(cfg)) return { ok: false, errors: [{ path: '', message: 'config must be an object' }], warnings };
  const testMode = Boolean(env.CLO_TEST_ROOT);

  const secretKeys = [];
  findSecretKeys(cfg, '', secretKeys);
  for (const p of secretKeys) err(p, 'secrets belong in .env, not in config');

  if (cfg.mode !== 'dry-run' && cfg.mode !== 'live') err('mode', 'must be dry-run or live');
  if (cfg.runtime === LEGACY_EFFECTIVE_RUNTIME) err('runtime', RUNTIME_REMOVED_MESSAGE);
  else if (cfg.runtime !== undefined && !RUNTIMES.includes(cfg.runtime)) err('runtime', '只能写 "own"，或者不写这一行');
  // Configures nothing the bot does (it listens on no port). Only clo start reads it, to look for a Gateway an older
  // build may have left listening there. Still a port number when written, so that check looks at a real port.
  if (cfg.gatewayPort !== undefined && !(Number.isInteger(cfg.gatewayPort) && cfg.gatewayPort > 0 && cfg.gatewayPort < 65536)) err('gatewayPort', 'must be a port number');

  if (!tiersValid(cfg.budget)) err('budget', 'needs interjectUsd <= searchUsd <= namedUsd <= addressedUsd = dailyUsd, all non-negative');
  if (cfg.budget?.keyDailyLimitUsd !== undefined && !isNonNeg(cfg.budget.keyDailyLimitUsd)) err('budget.keyDailyLimitUsd', 'must be non-negative');
  // A month's budget (budgetLines.js, user's decision, 2026-12-21): today's line from what is left of it. The month's
  // spend is read from the reservations, which retention.reservationDays (above 30) keeps for longer than a month.
  if (cfg.budget?.monthlyUsd !== undefined && !isPos(cfg.budget.monthlyUsd)) err('budget.monthlyUsd', 'must be a positive number');
  if (cfg.budget?.monthResetDay !== undefined && !(Number.isInteger(cfg.budget.monthResetDay) && cfg.budget.monthResetDay >= 1 && cfg.budget.monthResetDay <= 31)) {
    err('budget.monthResetDay', 'must be an integer from 1 to 31');
  }
  // The usage warning (owner's decision, 2026-12-24): at this percent of today's allowance each group's next answer
  // ends with one fixed line, once a day. 0 turns it off. 100 would be the used-up line's own moment.
  if (cfg.budget?.warnAtPercent !== undefined && !(Number.isInteger(cfg.budget.warnAtPercent) && cfg.budget.warnAtPercent >= 0 && cfg.budget.warnAtPercent <= 99)) {
    err('budget.warnAtPercent', 'must be an integer from 0 to 99 (0 turns the warning off)');
  }
  // Left out, models.js uses its own default ceiling.
  if (cfg.budget?.maxOutputUsdPerMtok !== undefined && !isPos(cfg.budget.maxOutputUsdPerMtok)) err('budget.maxOutputUsdPerMtok', 'must be a positive number');
  for (const f of BUDGET_WAITS) {
    if (cfg.budget?.[f] !== undefined && !(Number.isInteger(cfg.budget[f]) && cfg.budget[f] > 0)) err(`budget.${f}`, 'must be a positive integer');
  }

  validateModelBlock(cfg.claudeModel, 'claudeModel', err);
  if (isObj(cfg.claudeModel) && !isPosInt(cfg.claudeModel.contextTokens)) err('claudeModel.contextTokens', 'must be a positive integer');
  // Holds are priced from the locked cache-write rate, which is the short one. Both adapters always send the short
  // (5-minute, no ttl) cache marker; nothing reads this key to choose it, so 'short' only states what is sent.
  if (cfg.claudeModel?.cacheRetention !== undefined && cfg.claudeModel.cacheRetention !== 'short') err('claudeModel.cacheRetention', 'must be short');
  validateModelBlock(cfg.decisionModel, 'decisionModel', err);

  validateSearch(cfg, err, testMode);
  if (!isObj(cfg.timeouts) || !isPos(cfg.timeouts.decisionMs) || !isPos(cfg.timeouts.turnSeconds)) err('timeouts', 'decisionMs and turnSeconds must be positive');

  if (!Array.isArray(cfg.names) || cfg.names.length === 0 || !cfg.names.every(isStr)) err('names', 'must be a non-empty list of strings');

  const ij = cfg.interject;
  if (!isObj(ij) || !isNonNeg(ij.cooldownMinutes) || !isPosInt(ij.perHour) || !isPosInt(ij.perDay) || !isPos(ij.windowMs)) {
    err('interject', 'needs cooldownMinutes, perHour, perDay, windowMs');
  }

  const qh = cfg.quietHours;
  const hhmm = /^([01]\d|2[0-3]):[0-5]\d$/;
  if (!isObj(qh) || !hhmm.test(qh.start ?? '') || !hhmm.test(qh.end ?? '')) err('quietHours', 'start and end must be HH:MM');
  if (qh?.timezone !== 'Asia/Shanghai') err('quietHours.timezone', 'only Asia/Shanghai is supported');

  const rt = cfg.retention;
  if (!isObj(rt) || !isPos(rt.eventDays) || !isPos(rt.sendDays) || !isPos(rt.reservationDays)) err('retention', 'eventDays, sendDays and reservationDays must be positive');
  // The ledger's Key baseline can be 30 days old, and attribution needs every reservation made since it.
  if (isPos(rt?.reservationDays) && rt.reservationDays <= 30) err('retention.reservationDays', 'must be above 30');
  if (!isPosInt(rt?.contextMaxItems) || rt.contextMaxItems > 40) err('retention.contextMaxItems', 'must be 1 to 40');
  if (!isPos(rt?.contextMaxAgeHours) || rt.contextMaxAgeHours > 24) err('retention.contextMaxAgeHours', 'must be above 0 and at most 24');
  if (!isPosInt(rt?.contextMaxTokens)) err('retention.contextMaxTokens', 'must be a positive integer');
  // Optional: how long rotated log generations are kept (logRotate.js). Absent means DEFAULT_LOG_DAYS.
  if (rt?.logDays !== undefined && (!isPos(rt.logDays) || rt.logDays > 365)) err('retention.logDays', 'must be above 0 and at most 365');

  const qq = cfg.qq;
  if (!isObj(qq)) {
    err('qq', 'required');
  } else {
    if (typeof qq.enabled !== 'boolean') err('qq.enabled', 'must be a boolean');
    if (qq.enabled && !isStr(qq.appId)) err('qq.appId', 'required when qq.enabled');
    if (qq.enabled && isStr(env.CLO_QQ_APP_ID) && qq.appId !== env.CLO_QQ_APP_ID) err('qq.appId', 'does not match CLO_QQ_APP_ID');
    if (qq.urlMode !== 'names') err('qq.urlMode', 'must be names');
    if (qq.maxPartChars !== undefined && !isPosInt(qq.maxPartChars)) err('qq.maxPartChars', 'must be a positive integer');
    if (!Array.isArray(qq.allowedDmUserIds) || qq.allowedDmUserIds.length > 0) err('qq.allowedDmUserIds', 'must be empty in this build');

    for (const k of ['apiBaseUrl', 'tokenBaseUrl']) {
      const url = qq[k];
      if (url !== undefined && url !== '' && !(testMode && isLoopbackUrl(url))) err(`qq.${k}`, 'allowed only in test mode, on loopback');
    }

    const allowed = Array.isArray(qq.allowedGroupIds) ? qq.allowedGroupIds : null;
    const groups = isObj(qq.groups) ? qq.groups : null;
    if (!allowed) err('qq.allowedGroupIds', 'must be a list');
    if (!groups) err('qq.groups', 'must be an object');
    if (allowed && groups) {
      for (const id of allowed) {
        if (!isStr(id) || hasSpace(id)) err('qq.allowedGroupIds', 'ids must be non-empty with no whitespace');
        else if (!Object.hasOwn(groups, id)) err(`qq.allowedGroupIds`, 'each id needs a qq.groups entry');
      }
      const labels = new Set();
      for (const [id, g] of Object.entries(groups)) {
        if (hasSpace(id)) err('qq.groups', 'ids must have no whitespace');
        if (!allowed.includes(id)) err('qq.groups', 'each entry needs an id in qq.allowedGroupIds');
        if (!isObj(g) || !isStr(g.label)) {
          err('qq.groups', 'each entry needs a label');
          continue;
        }
        if (labels.has(g.label)) err('qq.groups', 'labels must be unique');
        labels.add(g.label);
        for (const f of ['interject', 'nameMention', 'noticeGiven']) {
          if (typeof g[f] !== 'boolean') err(`qq.groups.${g.label}.${f}`, 'must be a boolean');
        }
        // Optional: a config written before this switch means off.
        if (g.displayNames !== undefined && typeof g.displayNames !== 'boolean') err(`qq.groups.${g.label}.displayNames`, 'must be a boolean');
        // Optional, on when left out: the one-line notice at the end of a member's first reply.
        if (g.memberLine !== undefined && typeof g.memberLine !== 'boolean') err(`qq.groups.${g.label}.memberLine`, 'must be a boolean');
        // Optional, off when left out. It counts only while search is on globally.
        if (g.search !== undefined && typeof g.search !== 'boolean') err(`qq.groups.${g.label}.search`, 'must be a boolean');
        else if (g.search === true && !searchOnInConfig(cfg)) warnings.push({ path: `qq.groups.${g.label}.search`, message: '搜索没有全局打开，这个群的搜索开关现在不起作用' });
        // Optional, off when left out: whether she reads pictures in this group (clo group set --images).
        if (g.images !== undefined && typeof g.images !== 'boolean') err(`qq.groups.${g.label}.images`, 'must be a boolean');
        // Optional, off when left out: whether the person she has just answered may go on without an @ (followup.js).
        if (g.followUp !== undefined && typeof g.followUp !== 'boolean') err(`qq.groups.${g.label}.followUp`, 'must be a boolean');
        // Optional, steady when left out: how she talks in this group (tone.js, clo group set --tone).
        if (g.tone !== undefined && !TONES.includes(g.tone)) err(`qq.groups.${g.label}.tone`, `must be one of ${TONES.join(', ')}`);
        if (g.cooldownMinutes !== undefined && !isNonNeg(g.cooldownMinutes)) err(`qq.groups.${g.label}.cooldownMinutes`, 'must be non-negative');
        for (const f of ['perHour', 'perDay']) {
          if (g[f] !== undefined && !isPosInt(g[f])) err(`qq.groups.${g.label}.${f}`, 'must be a positive integer');
        }
        if (qq.enabled && !ownersOf(qq, id).length) {
          // A group is added before its owner is known, so this only stops live.
          if (cfg.mode === 'live') err(`qq.groups.${g.label}`, 'needs at least one owner');
          else warnings.push({ path: `qq.groups.${g.label}`, message: `还没有 owner，live 会拒绝；下一步 clo owner add ${g.label} --id <成员ID>` });
        }
      }
    }
    const members = qq.owner?.groupMember;
    if (members !== undefined && !isObj(members)) err('qq.owner.groupMember', 'must be an object');
    if (isObj(members)) {
      for (const list of Object.values(members)) {
        if (!Array.isArray(list) || !list.every((m) => isStr(m) && !hasSpace(m))) err('qq.owner.groupMember', 'owner ids must be non-empty with no whitespace');
      }
    }
  }

  const cp = cfg.contentPolicy;
  if (!isObj(cp)) {
    err('contentPolicy', 'required');
  } else {
    if (typeof cp.enabled !== 'boolean') err('contentPolicy.enabled', 'must be a boolean');
    if (cp.version !== '1') err('contentPolicy.version', 'must be 1');
    if (!isStr(cp.file)) err('contentPolicy.file', 'required');
    if (cp.sha256 !== undefined && cp.sha256 !== '' && !/^[0-9a-f]{64}$/.test(cp.sha256)) err('contentPolicy.sha256', 'must be empty or a sha256 hex digest');
    if (!isStr(cp.outputFilter?.rulesFile)) err('contentPolicy.outputFilter.rulesFile', 'required');
    const cats = cp.outputFilter?.categories;
    if (!Array.isArray(cats) || !cats.every((c) => POLICY_CATEGORIES.includes(c))) err('contentPolicy.outputFilter.categories', 'allowed: sexual, crime, privacy');
    if (!isStr(cp.crisis?.routeTermsFile)) err('contentPolicy.crisis.routeTermsFile', 'required');
    if (!noLocalNumbers(cp.crisis?.localNumbers)) err('contentPolicy.crisis.localNumbers', 'must be empty');
  }

  // privacy.replaceSystemPrompt chose whether the OpenClaw host's prompt was replaced. The bot sends only its own prompt,
  // so the key is accepted, whatever it holds, and does nothing; doctor says so (R3).
  if (cfg.openrouter?.baseUrl !== undefined && !(testMode && isLoopbackUrl(cfg.openrouter.baseUrl))) err('openrouter.baseUrl', 'allowed only in test mode, on loopback');

  validateProviders(cfg, err, testMode, (path, message) => { warnings.push({ path, message }); });
  validatePrices(cfg, err, testMode);
  validateImages(cfg, err);
  validateLimits(cfg, err);
  // The READY username clo ack identity saw, kept so clo upgrade can compare it with the one after the upgrade.
  if (cfg.acks?.identityConfirmedUsername !== undefined && typeof cfg.acks.identityConfirmedUsername !== 'string') err('acks.identityConfirmedUsername', 'must be a string; set it with clo ack identity');
  // The D3 decisions kept per recipient set (d3Records.js).
  for (const p of d3RecordsProblems(cfg.acks?.d3Records)) err(p.path, p.message);
  // acks.d3For, written by a development version of this range, is accepted and dropped at the next D3 write.

  return { ok: errors.length === 0, errors, warnings };
}

// limits: what one person gets in a clock hour, both optional (user's decision, 2026-12-22). A block of its own, not under
// images: a version from before it ignores the block, so clo upgrade --rollback still reads the file.
export const REPLIES_PER_PERSON_DEFAULT = 20;
// budget.warnAtPercent when config.json has none: on, at 80 (owner's decision, 2026-12-24).
export const USAGE_WARN_PERCENT_DEFAULT = 80;
const LIMITS_FIELDS = ['repliesPerPersonPerHour', 'picturesPerPersonPerHour'];
function validateLimits(cfg, err) {
  const l = cfg.limits;
  if (l === undefined) return;
  if (!isObj(l)) {
    err('limits', 'must be an object');
    return;
  }
  for (const [k, v] of Object.entries(l)) {
    if (!LIMITS_FIELDS.includes(k)) err(`limits.${k}`, `unknown field; allowed: ${LIMITS_FIELDS.join(', ')}`);
    else if (!isPosInt(v)) err(`limits.${k}`, 'must be a positive integer');
  }
}

// images.hosts: more QQ media hosts to read pictures from, exact names under QQ's own suffixes only (imageFetch.js).
const MAX_IMAGE_HOSTS = 8;
function validateImages(cfg, err) {
  const i = cfg.images;
  if (i === undefined) return;
  if (!isObj(i)) {
    err('images', 'must be an object');
    return;
  }
  for (const k of Object.keys(i)) if (k !== 'hosts') err(`images.${k}`, 'unknown field');
  if (i.hosts === undefined) return;
  if (!Array.isArray(i.hosts) || i.hosts.length > MAX_IMAGE_HOSTS || !i.hosts.every(isQqMediaHost)) {
    err('images.hosts', `a list of at most ${MAX_IMAGE_HOSTS} lower-case host names ending in ${IMAGE_HOST_SUFFIXES.join(', ')}`);
  }
}

// prices: the Anthropic price fetcher (priceFetch.js). fetchCron: absent or "default" (daily at 04:MM Shanghai time, MM
// fixed per install), "" (off), or a five-field expression whose minute is one number. url: test mode only, on loopback.
const PRICES_FIELDS = ['fetchCron', 'url'];
function validatePrices(cfg, err, testMode) {
  const p = cfg.prices;
  if (p === undefined) return;
  if (!isObj(p)) {
    err('prices', 'must be an object');
    return;
  }
  for (const f of Object.keys(p)) if (!PRICES_FIELDS.includes(f)) err(`prices.${f}`, 'unknown field');
  const c = p.fetchCron;
  if (c !== undefined && c !== 'default' && c !== '') {
    const parsed = parseCron(c);
    if (!parsed.ok) err('prices.fetchCron', `"default", "" (off) or a five-field cron expression in Asia/Shanghai time: ${parsed.error}`);
  }
  if (p.url !== undefined && !(testMode && isLoopbackUrl(p.url))) err('prices.url', 'allowed only in test mode, on loopback');
}

// A provider with a fixed host of its own: a search base is that host, or loopback in test mode. Others (Sonar) go to
// the OpenRouter base and take a base of their own in test mode only.
const searchOwnBase = (provider) => SEARCH_DEFAULT_BASE[provider] ?? null;
const attestedSearch = (provider) => searchCapsOf(provider)?.hardCap === 'attested';

// Search (docs/search-contract.md). Off by default. On, it needs the console's
// record of turning it on (acks.search, written by the same command that clears D3 and every group's notice) and, on a
// provider whose hard cap is its Key's daily limit, that limit. A provider whose cap is the owner's attestation
// (acks.searchCap, written by `clo ack search-cap`) needs no limit here; the live checks ask for the attestation. The
// optional limits can only be lowered.
function validateSearch(cfg, err, testMode) {
  const provider = searchProviderOf(cfg);
  const ownBase = searchOwnBase(provider);
  if (cfg.searchProvider === undefined || !SEARCH_PROVIDERS.includes(cfg.searchProvider)) err('searchProvider', `must be one of ${SEARCH_PROVIDERS.join(', ')}`);
  const block = cfg.search;
  if (block !== undefined) {
    if (!isObj(block)) {
      err('search', 'must be an object');
    } else {
      for (const f of Object.keys(block)) {
        if (!SEARCH_BLOCK_FIELDS.includes(f)) err(`search.${f}`, `unknown field; allowed: ${SEARCH_BLOCK_FIELDS.join(', ')}`);
      }
      for (const f of SEARCH_BLOCK_LIMITS) {
        const ceiling = searchCeilingOf(provider, f);
        if (block[f] !== undefined && !(isPosInt(block[f]) && block[f] <= ceiling)) err(`search.${f}`, Number.isFinite(ceiling) ? `must be an integer from 1 to ${ceiling}` : 'must be a positive integer');
      }
      // The inline search goes where the chat request goes: it has no base of its own.
      if (searchInline(provider) && block.baseUrl !== undefined) err('search.baseUrl', `not used by ${provider}: it searches inside the chat request`);
      else if (block.baseUrl !== undefined && block.baseUrl !== ownBase && !(testMode && isLoopbackUrl(block.baseUrl))) {
        err('search.baseUrl', ownBase ? `must be ${ownBase}; a loopback address only in test mode` : 'allowed only in test mode, on loopback');
      }
    }
  }
  const caps = cfg.acks?.searchCap;
  if (caps !== undefined) {
    if (!isObj(caps)) err('acks.searchCap', 'must be an object');
    else for (const [name, ack] of Object.entries(caps)) {
      if (!attestedSearch(name)) err(`acks.searchCap.${name}`, 'not a search provider with an attested cap');
      else if (!isObj(ack)) err(`acks.searchCap.${name}`, 'must be an object; declare it with clo ack search-cap');
    }
  }
  const ms = cfg.timeouts?.searchMs;
  if (ms !== undefined && !(isPosInt(ms) && ms <= SEARCH_CEILINGS.searchMs)) err('timeouts.searchMs', `must be an integer from 1 to ${SEARCH_CEILINGS.searchMs}`);
  const limit = cfg.budget?.searchKeyDailyLimitUsd;
  if (limit !== undefined && !isPos(limit)) err('budget.searchKeyDailyLimitUsd', 'must be a positive number');
  if (!searchOnInConfig(cfg) || !SEARCH_PROVIDERS.includes(provider)) return;
  // Only `clo search enable` writes both, so search turned on by editing searchProvider is refused here.
  const ack = cfg.acks?.search;
  if (!(isObj(ack) && ack.provider === provider && isStr(ack.at))) err('acks.search', 'must name searchProvider; turn search on with clo search enable');
  // The inline search is a tool of the chat request: only the chat kind that has it, and no Key or limit of its own.
  const chatKind = searchCapsOf(provider)?.chatKind;
  if (chatKind) {
    if (activeKindOf(cfg) !== chatKind) err('searchProvider', `${provider} needs the ${chatKind} chat provider (activeProvider)`);
    return;
  }
  if (attestedSearch(provider)) {
    // A test must never reach the real host: in test mode the mock's address has to be named.
    if (testMode && !isLoopbackUrl(isObj(block) ? block.baseUrl : undefined)) err('search.baseUrl', 'required in test mode, on loopback');
    return;
  }
  if (limit === undefined) err('budget.searchKeyDailyLimitUsd', "required while search is on: the search Key's daily limit on OpenRouter, as set there");
}

// Fields that would make one provider stand in for another. Nothing here fails over, so they are refused by name.
const FAILOVER_FIELDS = ['fallbacks', 'priority', 'failover', 'order', 'backup'];

// The optional providers block. Without it nothing new is checked and every generated file is as before. The provider
// is never guessed: activeProvider names the entry, and acks.provider records that the console made that choice.
function validateProviders(cfg, err, testMode, warn) {
  // The effective file's field. In config.json it would let the live checks look at one kind while the bot runs another.
  if (cfg.apiProvider !== undefined) err('apiProvider', 'belongs to the generated effective file only; use providers and activeProvider');
  for (const f of FAILOVER_FIELDS) {
    if (cfg[f] !== undefined) err(f, 'there is no failover between providers or models');
  }
  if (cfg.providers === undefined) {
    if (cfg.activeProvider !== undefined) err('activeProvider', 'needs a providers block');
    return;
  }
  const providers = cfg.providers;
  if (!isObj(providers) || Object.keys(providers).length === 0) {
    err('providers', 'must be a non-empty object');
    return;
  }
  const kinds = new Set();
  for (const [name, e] of Object.entries(providers)) {
    const at = `providers.${name}`;
    if (!PROVIDER_NAME_RE.test(name)) err(at, 'names are lower case letters, digits and -, starting with a letter, at most 32');
    if (!isObj(e)) {
      err(at, 'must be an object');
      continue;
    }
    for (const f of Object.keys(e)) {
      if (FAILOVER_FIELDS.includes(f)) err(`${at}.${f}`, 'there is no failover between providers or models');
      else if (!PROVIDER_ENTRY_FIELDS.includes(f)) err(`${at}.${f}`, `unknown field; allowed: ${PROVIDER_ENTRY_FIELDS.join(', ')}`);
    }
    if (!PROVIDER_KINDS.includes(e.kind)) {
      err(`${at}.kind`, `must be one of ${PROVIDER_KINDS.join(', ')}`);
      continue;
    }
    // One fixed Key name per kind in this build, so at most one entry of each kind. The field holds a name only.
    if (kinds.has(e.kind)) err(at, `only one entry of kind ${e.kind}`);
    kinds.add(e.kind);
    if (e.keyEnv !== KEY_ENV[e.kind]) err(`${at}.keyEnv`, `must be ${KEY_ENV[e.kind]} for kind ${e.kind}`);
    if (e.baseUrl !== undefined) {
      if (!(testMode && isLoopbackUrl(e.baseUrl))) err(`${at}.baseUrl`, 'allowed only in test mode, on loopback');
      if (e.kind === 'openrouter' && cfg.openrouter?.baseUrl !== undefined) err(`${at}.baseUrl`, 'set either this or openrouter.baseUrl, not both');
    }
    if (e.kind === 'openrouter') {
      // Its ids stay in claudeModel.id and decisionModel.id, checked as before.
      if (e.models !== undefined) err(`${at}.models`, 'an OpenRouter entry takes its models from claudeModel and decisionModel');
    } else if (e.kind === 'anthropic') {
      const m = e.models;
      if (!isObj(m)) {
        err(`${at}.models`, 'needs primary and decision');
      } else {
        for (const f of Object.keys(m)) {
          if (f !== 'primary' && f !== 'decision') err(`${at}.models.${f}`, 'allowed: primary, decision');
        }
        for (const role of ['primary', 'decision']) {
          const id = m[role];
          if (!(typeof id === 'string' && MODEL_ID_RULES.anthropic.test(id) && modelRow(id)?.id === id)) {
            const why = typeof id === 'string' && !id.startsWith('anthropic/') ? refusalOf(id) : null;
            err(`${at}.models.${role}`, `${why ? `${why}. ` : ''}must be one of ${MODEL_IDS.join(', ')}: no -latest, no date, no anthropic/ prefix`);
          }
        }
      }
    }
  }
  const active = cfg.activeProvider;
  if (!(typeof active === 'string' && Object.hasOwn(providers, active))) {
    err('activeProvider', 'must name an entry in providers');
    return;
  }
  // Only `clo provider use` writes both, so a switch made by editing one of them is refused here.
  if (cfg.acks?.provider?.name !== active) err('acks.provider', 'must name activeProvider; switch with clo provider use');
  const kind = providers[active]?.kind;
  if (!PROVIDER_KINDS.includes(kind)) return;
  if (kind === 'anthropic') {
    // Efforts per model (modelLines.js). A decision on a model that can turn thinking off runs with it off ('none'), so
    // its small max_tokens holds the JSON; on one that cannot (Fable, Opus 5.5) it thinks, and needs room for that.
    const ids = providers[active].models;
    const primary = modelRow(ids?.primary);
    const decision = modelRow(ids?.decision);
    if (primary && !primary.primaryEfforts.includes(cfg.claudeModel?.effort)) err('claudeModel.effort', `on Anthropic with ${primary.id}: one of ${primary.primaryEfforts.join(', ')}`);
    if (decision) {
      if (!decision.decisionEfforts.includes(cfg.decisionModel?.effort)) err('decisionModel.effort', `on Anthropic with ${decision.id}: one of ${decision.decisionEfforts.join(', ')}`);
      else if (decision.mandatoryThinking && !(isPosInt(cfg.decisionModel?.maxTokens) && cfg.decisionModel.maxTokens >= MANDATORY_THINKING_MIN_TOKENS)) {
        err('decisionModel.maxTokens', `must be at least ${MANDATORY_THINKING_MIN_TOKENS}: ${decision.id} always thinks`);
      }
    }
    if (primary && ['xhigh', 'max'].includes(cfg.claudeModel?.effort) && isPosInt(cfg.claudeModel?.maxTokens) && cfg.claudeModel.maxTokens < XHIGH_MIN_TOKENS) {
      warn('claudeModel.maxTokens', `effort ${cfg.claudeModel.effort} 时低于 ${XHIGH_MIN_TOKENS}，思考可能占满输出、回复被截断`);
    }
  }
}

// The kind config.json runs on, or null when it names none this build can use.
export const activeKindOf = (cfg) => providerOfConfig(cfg)?.kind ?? null;

function ownersOf(qq, groupId) {
  const list = qq.owner?.groupMember?.[groupId];
  return Array.isArray(list) ? list : [];
}

const atRepo = (repoRoot, p) => (isAbsolute(p) ? p : join(repoRoot, p));

// modelsLock: { primary: { id, selector, price }, decision: { id, price } }. Absent or null until resolved.
// searchLock: models.locks.search, { id, price }. Read only while search is on; a lock for another model is no lock.
export function buildEffective(cfg, { paths, modelsLock = null, searchLock = null, env = process.env, now = Date.now } = {}) {
  const v = validateBusinessConfig(cfg, { env });
  if (!v.ok) throw new ConfigError(`invalid config: ${v.errors.map((e) => e.path).join(', ')}`);
  const groups = {};
  for (const [id, g] of Object.entries(cfg.qq.groups)) {
    groups[id] = {
      label: g.label,
      interject: g.interject,
      nameMention: g.nameMention,
      noticeGiven: g.noticeGiven,
      displayNames: g.displayNames === true,
      memberLine: g.memberLine !== false,
      cooldownMinutes: g.cooldownMinutes ?? cfg.interject.cooldownMinutes,
      perHour: g.perHour ?? cfg.interject.perHour,
      perDay: g.perDay ?? cfg.interject.perDay,
      ownerMemberIds: [...ownersOf(cfg.qq, id)],
    };
  }
  const b = cfg.budget;
  const cp = cfg.contentPolicy;
  const rt = cfg.retention;
  const models = modelsOf(cfg, modelsLock);
  const fit = lockFitProblems(cfg, models);
  if (fit.length) throw new ConfigError(`invalid config: ${fit.map((p) => p.path).join(', ')}`);
  const effective = {
    version: 1,
    generatedAt: new Date(now()).toISOString(),
    mode: cfg.mode,
    runtime: runtimeOf(cfg),
    qq: {
      enabled: cfg.qq.enabled,
      appId: cfg.qq.appId ?? '',
      apiBaseUrl: cfg.qq.apiBaseUrl ?? '',
      tokenBaseUrl: cfg.qq.tokenBaseUrl ?? '',
      urlMode: 'names',
      maxPartChars: cfg.qq.maxPartChars ?? DEFAULT_MAX_PART_CHARS,
      maxPartsGroup: 5,
      interjectMaxChars: 400,
      groups,
    },
    names: [...cfg.names],
    quietHours: { start: cfg.quietHours.start, end: cfg.quietHours.end, timezone: cfg.quietHours.timezone },
    window: {
      windowMs: cfg.interject.windowMs,
      maxPending: 20,
      maxConcurrentTurns: 2,
      staleMs: 120000,
      futureSkewMs: 300000,
      dispatchDeadlineMs: 180000,
    },
    limits: {
      nameWindowMax: 3,
      nameDecisionsPerGroupPerHour: 12,
      decisionsPerGroupPerHour: 60,
      decisionsPerDay: 300,
      perSenderAddressedPerHour: cfg.limits?.repliesPerPersonPerHour ?? REPLIES_PER_PERSON_DEFAULT,
      picturesPerSenderPerHour: cfg.limits?.picturesPerPersonPerHour ?? PICTURES_PER_PERSON_DEFAULT,
      crisisRoutePerGroupPerDay: 3,
      crisisRoutePerSenderPerHour: 2,
      failureLinePerGroupPerHour: 2,
      floodPerWindow: 10,
      minTextChars: 2,
      sendAccountPerMin: 12,
      sendAccountPerHour: 120,
      sendGroupPerMin: 4,
    },
    budget: {
      dailyUsd: b.dailyUsd,
      interjectUsd: b.interjectUsd,
      searchUsd: b.searchUsd,
      namedUsd: b.namedUsd,
      addressedUsd: b.addressedUsd,
      keyDailyLimitUsd: b.keyDailyLimitUsd ?? null,
      // Always written: an effective file without it (an older build's, or a test's own) means the warning is off.
      warnAtPercent: b.warnAtPercent ?? USAGE_WARN_PERCENT_DEFAULT,
      // Only when written, so every effective file without a month's budget stays as it was.
      ...(b.monthlyUsd !== undefined ? { monthlyUsd: b.monthlyUsd, monthResetDay: b.monthResetDay ?? MONTH_RESET_DAY_DEFAULT } : {}),
      residualMinUsd: 0.25,
      residualPct: 0.15,
      providerFailStreakPause: 3,
      ...Object.fromEntries(BUDGET_WAITS.filter((f) => b[f] !== undefined).map((f) => [f, b[f]])),
    },
    models,
    openrouter: { baseUrl: openrouterBaseOf(cfg) },
    timeouts: { decisionMs: cfg.timeouts.decisionMs, turnSeconds: cfg.timeouts.turnSeconds },
    retention: {
      eventDays: rt.eventDays,
      sendDays: rt.sendDays,
      reservationDays: rt.reservationDays,
      contextMaxItems: rt.contextMaxItems,
      contextMaxAgeHours: rt.contextMaxAgeHours,
      contextMaxTokens: rt.contextMaxTokens,
      logDays: rt.logDays ?? DEFAULT_LOG_DAYS,
      ...DECISION_RETENTION_DEFAULTS,
    },
    contentPolicy: {
      enabled: cp.enabled,
      version: cp.version,
      sha256: cp.sha256 || POLICY_V1_SHA256,
      policyFile: atRepo(paths.repoRoot, cp.file),
      rulesFile: atRepo(paths.repoRoot, cp.outputFilter.rulesFile),
      crisisFile: atRepo(paths.repoRoot, cp.crisis.routeTermsFile),
      // The owner's rules, outside every release (localRules.js): the configuration directory, or the root.
      localRulesFile: localRulesFileOf(paths),
      linesFile: join(paths.repoRoot, 'persona', 'policy-lines.zh.json'),
      noticeFile: join(paths.repoRoot, 'persona', 'group-notice-lines.zh.json'),
    },
    paths: {
      db: paths.db,
      eventLog: paths.eventLog,
      systemPromptFile: paths.systemPromptFile,
      decisionPromptFile: join(paths.repoRoot, 'persona', 'decision-prompt.zh.md'),
      // What the bot cannot work out itself: its HOME is a folder of its own, and in the xdg layout these are not
      // beside the database. A path object without them (a caller's own) leaves the fields out.
      configJson: paths.configJson,
      versionsLock: paths.versionsLock,
      movedOutFile: paths.movedOutFile,
    },
  };
  // Only a config with a providers block gets the field, so every other effective file stays as it was.
  const apiProvider = apiProviderOf(cfg);
  if (apiProvider) effective.apiProvider = apiProvider;
  // Only on the Anthropic kind, where the price fetcher runs, so every other effective file stays as it was.
  if (activeKindOf(cfg) === 'anthropic') {
    effective.prices = { fetchCron: cfg.prices?.fetchCron ?? 'default' };
    if (cfg.prices?.url !== undefined) effective.prices.url = cfg.prices.url;
  }
  // Only with a group that reads pictures, so every other effective file stays as it was.
  if (Object.values(cfg.qq.groups).some((g) => g.images === true)) {
    effective.images = { hosts: [...(cfg.images?.hosts ?? [])] };
    for (const [id, g] of Object.entries(cfg.qq.groups)) groups[id].images = g.images === true;
  }
  // Only with a group that has follow-up on, so every other effective file stays as it was.
  if (Object.values(cfg.qq.groups).some((g) => g.followUp === true)) {
    for (const [id, g] of Object.entries(cfg.qq.groups)) groups[id].followUp = g.followUp === true;
  }
  // Only with a playful group, so every other effective file stays as it was.
  if (Object.values(cfg.qq.groups).some((g) => g.tone === 'playful')) {
    for (const [id, g] of Object.entries(cfg.qq.groups)) groups[id].tone = g.tone ?? 'steady';
  }
  // Only with search on, so every effective file written with it off stays as it was.
  if (searchOnInConfig(cfg)) {
    effective.search = searchOf(cfg, searchLock);
    // Only where the search Key has a limit to compare with. A provider on an attested cap has none.
    if (searchCapsOf(searchProviderOf(cfg))?.hardCap === 'key_daily_limit') effective.budget.searchKeyDailyLimitUsd = b.searchKeyDailyLimitUsd;
    for (const [id, g] of Object.entries(cfg.qq.groups)) groups[id].search = g.search === true;
  }
  return effective;
}

// The effective search block: the provider, its one model, where it is sent, the limits with their defaults, and the
// locked price (null until `clo search lock`; with no price the ledger holds nothing for search, so nothing is sent).
// A provider with no model (the Search API) has model null, its own host and never the OpenRouter base, no maxTokens,
// a price of one figure per request, and the owner's cap attestation for the bot to re-check at start.
function searchOf(cfg, searchLock) {
  const block = isObj(cfg.search) ? cfg.search : {};
  const provider = searchProviderOf(cfg);
  if (searchInline(provider)) {
    // The base is the chat provider's: the only place an inline search can go, recorded so the recipients record and
    // the D3 set name the host the search terms reach.
    const baseUrl = providerOfConfig(cfg)?.baseUrl;
    if (!isStr(baseUrl)) throw new ConfigError('invalid config: the chat provider has no base for the inline search');
    const out = { provider, model: null, baseUrl, perAnswer: block.perAnswer ?? searchDefaultOf(provider, 'perAnswer'), perDay: block.perDay ?? searchDefaultOf(provider, 'perDay') };
    out.price = searchLockUsable(searchLock, SEARCH_LOCK_ID[provider], provider) ? { requestUsd: searchLock.price.requestUsd } : null;
    return out;
  }
  if (SEARCH_MODEL[provider] === undefined) {
    const baseUrl = block.baseUrl ?? searchOwnBase(provider);
    if (!isStr(baseUrl)) throw new ConfigError('invalid config: search.baseUrl');
    const out = { provider, model: null, baseUrl };
    for (const f of SEARCH_BLOCK_LIMITS) if (f !== 'maxTokens') out[f] = block[f] ?? SEARCH_DEFAULTS[f];
    out.searchMs = cfg.timeouts.searchMs ?? SEARCH_DEFAULTS.searchMs;
    out.price = searchLockUsable(searchLock, SEARCH_LOCK_ID[provider], provider) ? { requestUsd: searchLock.price.requestUsd } : null;
    const ack = cfg.acks?.searchCap?.[provider];
    out.hardCap = isObj(ack) ? structuredClone(ack) : null;
    return out;
  }
  const model = SEARCH_MODEL[provider];
  const out = { provider, model, baseUrl: block.baseUrl ?? openrouterBaseOf(cfg) };
  for (const f of SEARCH_BLOCK_LIMITS) out[f] = block[f] ?? SEARCH_DEFAULTS[f];
  out.searchMs = cfg.timeouts.searchMs ?? SEARCH_DEFAULTS.searchMs;
  out.price = searchLockUsable(searchLock, model) ? { ...searchLock.price } : null;
  return out;
}

const ownWithProviders = (cfg) => cfg.providers !== undefined;

// The base the OpenRouter Key reads and catalog use. Validation refuses an OpenRouter entry's own base together with
// openrouter.baseUrl.
function openrouterBaseOf(cfg) {
  if (cfg.openrouter?.baseUrl !== undefined) return cfg.openrouter.baseUrl;
  if (ownWithProviders(cfg)) {
    const entry = Object.values(cfg.providers).find((e) => e?.kind === 'openrouter' && typeof e.baseUrl === 'string');
    if (entry) return entry.baseUrl;
  }
  return OPENROUTER_BASE_URL;
}

// {name, kind, baseUrl, hardCap}: what the bot runs on and the attested cap it re-checks at start. Capabilities are
// never written: code looks them up by kind.
function apiProviderOf(cfg) {
  if (!ownWithProviders(cfg)) return null;
  const p = providerOfConfig(cfg);
  if (!p) throw new ConfigError('invalid config: activeProvider');
  const ack = cfg.acks?.hardCap?.[p.name];
  return { name: p.name, kind: p.kind, baseUrl: p.baseUrl, hardCap: isObj(ack) ? structuredClone(ack) : null };
}

// modelsLock is the lock of the active kind. On Anthropic the ids come from the entry, with selector = id, and a price
// only from a lock for exactly those ids: a lock for other ids prices nothing, and holds then refuse.
function modelsOf(cfg, modelsLock) {
  const primary = {
    id: modelsLock?.primary?.id ?? null,
    selector: cfg.claudeModel.id,
    effort: cfg.claudeModel.effort,
    maxTokens: cfg.claudeModel.maxTokens,
    contextTokens: cfg.claudeModel.contextTokens,
    cacheRetention: cfg.claudeModel.cacheRetention ?? 'short',
    price: modelsLock?.primary?.price ?? null,
  };
  const decision = {
    id: modelsLock?.decision?.id ?? (cfg.decisionModel.id),
    effort: cfg.decisionModel.effort,
    maxTokens: cfg.decisionModel.maxTokens,
    price: modelsLock?.decision?.price ?? null,
  };
  if (activeKindOf(cfg) === 'anthropic') {
    const ids = cfg.providers[cfg.activeProvider].models;
    const matches = modelsLock?.primary?.id === ids.primary && modelsLock?.decision?.id === ids.decision;
    Object.assign(primary, { id: ids.primary, selector: ids.primary, price: matches ? modelsLock.primary.price ?? null : null });
    Object.assign(decision, { id: ids.decision, price: matches ? modelsLock.decision.price ?? null : null });
  }
  return { primary, decision };
}

// Holds price a whole prompt on a card's short-prompt rates. A price with a long-prompt card that begins below what one
// call may send would hold less than that call can settle, so such a lock is refused rather than held on the wrong
// card. lock: { primary: { price }, decision: { price } }, as locked or as modelsOf priced them. A price without a long
// card, as every OpenRouter price is, always fits.
export function lockFitProblems(cfg, lock) {
  const out = [];
  const check = (price, tokens, path, what) => {
    const above = price?.long?.aboveTokens;
    if (Number.isInteger(above) && !(Number.isInteger(tokens) && tokens <= above)) {
      out.push({ path, aboveTokens: above, message: `${what} (${tokens}) is above ${above} tokens, where the model's long-prompt rates begin` });
    }
  };
  check(lock?.primary?.price, cfg?.claudeModel?.contextTokens, 'claudeModel.contextTokens', 'the primary input bound');
  check(lock?.decision?.price, DECISION_INPUT_TOKENS, 'decisionModel', 'the decision input bound');
  return out;
}

const hostOf = (url) => {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
};

// A search block this build knows, in a file written for the own runtime, whose provider, base and price belong together: a block
// that would send one provider's request or Key to the other's host reads as no config at all.
function searchShapeOk(e) {
  const s = e.search;
  if (s === undefined) return true;
  if (!isObj(s) || !SEARCH_PROVIDERS.includes(s.provider) || s.provider === SEARCH_OFF || runtimeOf(e) !== 'own') return false;
  // The inline search goes nowhere of its own: only on the chat kind it belongs to, at that provider's base.
  const chatKind = searchCapsOf(s.provider)?.chatKind;
  if (chatKind) {
    const id = SEARCH_LOCK_ID[s.provider];
    return isObj(e.apiProvider) && e.apiProvider.kind === chatKind && s.model === null && s.baseUrl === e.apiProvider.baseUrl
      && (s.price === undefined || s.price === null || searchLockUsable({ id, price: s.price }, id, s.provider));
  }
  const ownBase = searchOwnBase(s.provider);
  if (ownBase) {
    const id = SEARCH_LOCK_ID[s.provider];
    return s.model === null && (s.baseUrl === ownBase || isLoopbackUrl(s.baseUrl))
      && (s.price === undefined || s.price === null || searchLockUsable({ id, price: s.price }, id, s.provider));
  }
  if (Object.values(SEARCH_DEFAULT_BASE).some((b) => hostOf(b) === hostOf(s.baseUrl))) return false;
  return s.price === undefined || s.price === null || searchLockUsable({ id: s.model, price: s.price }, s.model);
}

function isEffectiveShape(e) {
  // A runtime or a provider kind this build does not know reads as no config at all, so nothing runs on a guess.
  return isObj(e) && e.version === 1 && (e.mode === 'dry-run' || e.mode === 'live') && (e.runtime === undefined || RUNTIMES.includes(e.runtime) || e.runtime === LEGACY_EFFECTIVE_RUNTIME)
    && (e.apiProvider === undefined || (isObj(e.apiProvider) && PROVIDER_KINDS.includes(e.apiProvider.kind)))
    // A search block this build does not know, or one in a file of the older runtime, reads the same way.
    && searchShapeOk(e)
    && isObj(e.qq) && isObj(e.qq.groups) && isObj(e.budget) && isObj(e.limits) && isObj(e.window) && isObj(e.paths);
}

export function createEffectiveReader(path) {
  let cachedSig = null;
  let cached = null;
  return () => {
    try {
      const st = statSync(path);
      const sig = `${st.mtimeMs}:${st.size}`;
      if (sig === cachedSig) return cached;
      const parsed = JSON.parse(readFileSync(path, 'utf8'));
      cachedSig = sig;
      cached = isEffectiveShape(parsed) ? parsed : null;
      return cached;
    } catch {
      cachedSig = null;
      cached = null;
      return null;
    }
  };
}

const hasText = (v) => typeof v === 'string' && v.trim().length > 0;

// The part of the live preconditions that lives in config.json, so a hand edit can break it while live.
// d3Set: the settled D3 set the config sends to (d3Records.js), null when not settled; a caller without one leaves it out.
// legacyHome: the set a single acks.d3 from before the records applied to (common.mjs d3SetsOf); defaults to d3Set.
export function liveConfigProblems(cfg, { d3Set, legacyHome = d3Set } = {}) {
  const failed = [];
  const qq = cfg?.qq ?? {};
  const allowed = Array.isArray(qq.allowedGroupIds) ? qq.allowedGroupIds : [];
  // A group not yet told is no refusal (decision of 2026-12-14): in live it answers only owner commands and /clo notice.
  if (!(isPos(cfg?.budget?.dailyUsd) && tiersValid(cfg.budget))) failed.push('budget');
  if (cfg?.contentPolicy?.enabled !== true) failed.push('policy');
  if (!(allowed.length > 0 && allowed.every((id) => ownersOf(qq, id).length > 0))) failed.push('targets');
  if (!(hasText(qq.appId) && cfg?.acks?.identityConfirmedAppId === qq.appId)) failed.push('identity');
  if (cfg?.acks?.q0Recorded !== true) failed.push('q0');
  // Only the record of the set in use counts (d3Records.js d3InForce); a hand-written acks.d3 never does.
  if (!d3InForce(cfg, d3Set, legacyHome)) failed.push('d3');
  // Search turned on by hand while live, or moved by hand to a provider whose rules are not recorded, would spend
  // before they are.
  if (searchOnInConfig(cfg) && !searchRulesRecorded(searchProviderOf(cfg))) failed.push('search_rules');
  return failed;
}

// facts: { now, key: readKey() result | null, reconciled, heartbeatAt, lastReadyAt, gatewayKeyMatches, policyOk, doctorOk, paidPaused, modelsLocked, requiredHoldMicros, env, d3Set }
// d3Set: the settled D3 set in use (null when not settled); left out, acks.d3 counts only as a kept record's text.
// requiredHoldMicros: the hold of one required reply, in micro-USD. Absent or null when it cannot be priced yet.
// On a kind whose Key cannot be read, key_readable, key_limit and reconciled are not checked. These take their place:
//   hard_cap: the attested cap meets decision D2, covers one required hold, and facts.hardCapKeyMatches is true (the
//     attested Key is the one in .env and, while a process is recorded, the one that process holds);
//   key_valid: facts.keyValid is true (checkAnthropicModels passed for both locked ids);
//   provider_rules: facts.providerRulesRecorded is true and the registry says the rules are recorded for the kind.
// The provider comes from config.json itself, never from a fact. A config that names no usable one fails 'provider'.
// With search on these are checked too, from facts gatherLiveFacts collects:
//   search_ack: config.json's acks.search and the record `clo search enable` keeps in
//   clo.db (facts.searchAckMatches); search_lock: the search model's price is locked (facts.searchLocked);
//   search_key: the search Key is in .env and is neither the chat Key nor the probe Key (facts.searchKeyOk);
//   search_key_limit: facts.searchKey, its /key read, has a daily limit equal to budget.searchKeyDailyLimitUsd and at
//   least one search hold (facts.searchHoldMicros); search_process_key: the running process holds this Key.
// On a search provider whose Key cannot be read, search_key_limit is not checked and no /key read is made. In its place:
//   search_hard_cap: acks.searchCap[provider] is a prepaid balance with auto-reload off that covers one search hold, and
//   facts.searchCapKeyMatches is true (the attested Key is the one in .env).
// rulesRecorded is the registry's, and only a test passes another. With search on, search_rules needs the search
// registry's record for the provider in use (searchRules, which only a test replaces), so live is refused on a provider
// until its probe's rules have landed. It is checked whatever search_hard_cap says, so both show.
export function livePreconditions(cfg, facts = {}, { rulesRecorded = providerRulesRecorded, searchRules = searchRulesRecorded } = {}) {
  const provider = providerOfConfig(cfg);
  const failed = [];
  const check = (code, ok) => { if (!ok) failed.push(code); };
  check('provider', Boolean(provider));
  const qq = cfg?.qq ?? {};
  const allowed = Array.isArray(qq.allowedGroupIds) ? qq.allowedGroupIds : [];
  const inConfig = liveConfigProblems(cfg, { d3Set: facts.d3Set });
  const now = facts.now ?? Date.now();
  const testMode = Boolean(facts.env?.CLO_TEST_ROOT);
  const key = facts.key;
  const budget = cfg?.budget;
  const hold = facts.requiredHoldMicros;
  const keyDaily = isObj(key) && isNum(key.limitMicros) && key.limitReset === 'daily';

  check('budget', !inConfig.includes('budget'));
  // No daily_hold check any more: a turn is let through while the day's spend is below its line, whatever its hold
  // (user's decision, 2026-12-21), so a hold above the daily budget no longer refuses every reply.
  check('targets', !inConfig.includes('targets'));
  check('dm_closed', Array.isArray(qq.allowedDmUserIds) && qq.allowedDmUserIds.length === 0);
  if (provider?.caps.keyReadable === true) {
    check('key_readable', keyDaily);
    // Only a readable daily limit can be compared. A limit below the local budget is fine, as long as it is the one declared.
    check('key_limit', !keyDaily || budget?.keyDailyLimitUsd === undefined || usdToMicros(budget.keyDailyLimitUsd) === key.limitMicros);
    check('reconciled', facts.reconciled === true);
  } else if (provider) {
    // The provider's own stop rests on the owner's word, bound to one Key. One day can spend up to it.
    const ack = cfg.acks?.hardCap?.[provider.name];
    const covers = hold === undefined || hold === null || (isNum(hold) && isPos(ack?.usd) && usdToMicros(ack.usd) >= hold);
    check('hard_cap', hardCapAckProblems(ack).length === 0 && covers && facts.hardCapKeyMatches === true);
    check('key_valid', facts.keyValid === true);
    check('provider_rules', facts.providerRulesRecorded === true && rulesRecorded(provider.kind) === true);
  }
  check('heartbeat', isNum(facts.heartbeatAt) && now - facts.heartbeatAt <= HEARTBEAT_FRESH_MS && isNum(facts.lastReadyAt));
  check('gateway_key', facts.gatewayKeyMatches === true);
  check('identity', !inConfig.includes('identity'));
  check('q0', !inConfig.includes('q0'));
  check('d3', !inConfig.includes('d3'));
  check('policy', !inConfig.includes('policy') && facts.policyOk === true);
  check('numbers', noLocalNumbers(cfg?.contentPolicy?.crisis?.localNumbers));
  check('doctor', facts.doctorOk === true);
  const entryUrls = isObj(cfg?.providers) ? Object.values(cfg.providers).map((e) => (isObj(e) ? e.baseUrl : undefined)) : [];
  if (searchOnInConfig(cfg)) {
    // Search (docs/search-contract.md section 8). The search Key's own daily limit is its only hard cap, so it has to be
    // read, reset daily, the one config.json declares, and above one search hold.
    const sk = facts.searchKey;
    const skDaily = isObj(sk) && isNum(sk.limitMicros) && sk.limitReset === 'daily';
    const searchHold = facts.searchHoldMicros;
    check('search_ack', facts.searchAckMatches === true);
    check('search_lock', facts.searchLocked === true);
    check('search_key', facts.searchKeyOk === true);
    const searchProvider = searchProviderOf(cfg);
    if (searchCapsOf(searchProvider)?.hardCap === 'chat') {
      // Billed on the chat Key: the chat provider's own hard cap (hard_cap above) is search's cap too, and there is no
      // search Key to check.
    } else if (attestedSearch(searchProvider)) {
      // The provider's own stop rests on the owner's word, bound to one Key: a prepaid balance that cannot refill.
      const ack = cfg.acks?.searchCap?.[searchProvider];
      const covers = isNum(searchHold) && isPos(ack?.usd) && usdToMicros(ack.usd) >= searchHold;
      check('search_hard_cap', searchCapAckProblems(ack).length === 0 && covers && facts.searchCapKeyMatches === true);
    } else {
      check('search_key_limit', skDaily && isNum(budget?.searchKeyDailyLimitUsd) && usdToMicros(budget.searchKeyDailyLimitUsd) === sk.limitMicros
        && isNum(searchHold) && sk.limitMicros >= searchHold);
    }
    check('search_process_key', facts.searchProcessKeyMatches === true);
    check('search_rules', searchRules(searchProvider) === true);
  }
  // A search base that is the provider's own real host is not an override.
  const searchBase = cfg?.search?.baseUrl === searchOwnBase(searchProviderOf(cfg)) ? undefined : cfg?.search?.baseUrl;
  const urls = [qq.apiBaseUrl, qq.tokenBaseUrl, cfg?.openrouter?.baseUrl, searchBase, ...entryUrls].filter((u) => u !== undefined && u !== '');
  check('base_urls', urls.length === 0 || testMode);
  check('no_paid_pause', !facts.paidPaused);
  // Holds refuse an unlocked price anyway, so this only gives a clearer refusal at the console.
  check('models', facts.modelsLocked !== false);
  return { ok: failed.length === 0, failed };
}
