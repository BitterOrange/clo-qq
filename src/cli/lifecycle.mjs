// Starts and stops the project's one Gateway. It only ever signals a PID it recorded itself.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { activeKindOf } from '../clo-plugin/lib/core/config.js';
import { CHILD_KEY, DEFAULT_BASE, KEY_ENV } from '../clo-plugin/lib/core/providers/registry.js';
import { SEARCH_CHILD_KEY, SEARCH_KEY_ENVS, SEARCH_KEY_TAG, SEARCH_SONAR, searchOnInConfig, searchProviderOf } from '../clo-plugin/lib/core/providers/searchRegistry.js';
import { ensurePrivateDirs, openAppendPrivate, tryNarrowMode } from '../clo-plugin/lib/core/private-fs.js';
import { writeAtomic } from '../clo-plugin/lib/core/render.js';
import { releaseLeaseOfPid } from '../clo-plugin/lib/channels/qq/lease.js';
import { CliError, isLoopback, isTestMode, SERVER_OWN_ONLY, withStore } from './common.mjs';
import { isServerLayout, layoutOf } from './layout.mjs';
import { stopHint } from './service.mjs';
import { cgroupRiskOf, endRecordedTree, endSpawnedChild, IS_WINDOWS, linuxChildEnv, lookupProcessLinux, privateNodePath, snapshotLeft } from './platform.mjs';

// .env name -> the name the Gateway child gets. The host's openrouter provider and the plugin read OPENROUTER_API_KEY,
// so that is the child's name for the key. CLO_CHAT_API_KEY itself never reaches the child.
const CHILD_ENV_NAMES = { CLO_QQ_APP_ID: 'CLO_QQ_APP_ID', CLO_QQ_APP_SECRET: 'CLO_QQ_APP_SECRET', CLO_CHAT_API_KEY: 'OPENROUTER_API_KEY' };
export const ENV_FILE_KEYS = Object.keys(CHILD_ENV_NAMES);
// The model Keys of the other provider kinds. Read from .env, but never mapped by CHILD_ENV_NAMES: only the own
// runtime's env builder passes one, the active kind's, under its child name. The Gateway never gets any of them.
export const PROVIDER_ENV_FILE_KEYS = Object.freeze(Object.values(KEY_ENV).filter((k) => !ENV_FILE_KEYS.includes(k)));
// The search Keys, one per search provider. Read from .env, never mapped by CHILD_ENV_NAMES.
export const SEARCH_ENV_FILE_KEYS = Object.freeze(Object.values(SEARCH_KEY_ENVS));
// Everything start reads from .env. The search Keys too, though only the own runtime's env builder passes one, the
// Key of the search provider in use, and only while search is on. The probes' Keys are not here: start never reads them.
const READ_ENV_KEYS = [...ENV_FILE_KEYS, ...PROVIDER_ENV_FILE_KEYS, ...SEARCH_ENV_FILE_KEYS];
// Old .env names. Never read as a key: finding one only changes what the refusal says.
export const RENAMED_ENV_KEYS = { OPENROUTER_API_KEY: 'CLO_CHAT_API_KEY', CLO_SEARCH_OPENROUTER_KEY: 'CLO_SEARCH_API_KEY' };
const OS_ENV_KEYS = ['SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'ComSpec', 'COMSPEC', 'PATHEXT', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS'];
// Exact names, never a prefix: CLO_TEST_API_KEY, the paid probe's key, shares the prefix and must never reach a child.
const TEST_ENV_KEYS = ['CLO_TEST_ROOT', 'CLO_TEST_CRASH_AT', 'CLO_NET_GUARD_LOG'];
const HOST_LOG_LEVELS = new Set(['fatal', 'error', 'warn', 'info', 'debug', 'trace']);
const DEFAULT_PORT = 18790;
const LOG_ROTATE_BYTES = 20 * 1024 * 1024;
const EARLY_EXIT_WATCH_MS = 1500;
const STOP_WAIT_MS = 15000;

const OUTPUT_FILTER = fileURLToPath(new URL('./host-output-filter.mjs', import.meta.url));
const START_LOOKUP_TRIES = 3;
const START_LOCK_TRIES = 5;
const START_LOCK_RETRY_MS = 100;

// A refusal that can clear on its own (a busy lock, a port, a lookup). clo run exits 75 for it, which systemd may
// restart; every other refusal is definitive.
export function transientError(message) {
  const e = new CliError(message);
  e.transient = true;
  return e;
}

export const privateNode = (paths) => privateNodePath(paths.repoRoot);
// The Node every child runs on: the private one in the dev layout, and in the server layout the system Node this
// console runs on, which the launcher and main() have already held to the engines range.
export const runtimeNode = (paths, env = process.env) => (layoutOf(paths.repoRoot, env) === 'server' ? process.execPath : privateNode(paths));
export const openclawEntry = (paths) => join(paths.repoRoot, '.runtime', 'pkg', 'node_modules', 'openclaw', 'openclaw.mjs');
const systemExe = (env, ...rest) => join(env.SystemRoot ?? process.env.SystemRoot ?? 'C:\\Windows', 'System32', ...rest);

// For the OS tools (powershell, taskkill): enough to run, and no key or secret the parent may hold.
export function osToolEnv(parentEnv) {
  const out = {};
  for (const k of [...OS_ENV_KEYS, 'PSModulePath', 'TEMP', 'TMP', 'USERPROFILE']) {
    if (parentEnv[k]) out[k] = parentEnv[k];
  }
  return out;
}

// [name, value] for each line that assigns a value, in file order. A missing file has none.
function filledEnvLines(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const lines = [];
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(raw);
    if (!m) continue;
    const value = m[2].replace(/^(["'])(.*)\1$/, '$2');
    if (value) lines.push([m[1], value]);
  }
  return lines;
}

// Reads the named keys and nothing else, so no other line of .env can reach a child by accident.
// A name on several lines takes its last value. duplicateEnvNames lets doctor say so.
export function parseEnvFile(file, names = READ_ENV_KEYS) {
  const out = {};
  for (const [name, value] of filledEnvLines(file)) {
    if (names.includes(name)) out[name] = value;
  }
  return out;
}

// Names only. The names this project knows that hold a value on more than one line.
export function duplicateEnvNames(file) {
  const known = [...READ_ENV_KEYS, ...Object.keys(RENAMED_ENV_KEYS), ...Object.values(RENAMED_ENV_KEYS)];
  const seen = filledEnvLines(file).map(([name]) => name).filter((name) => known.includes(name));
  return [...new Set(seen.filter((name, i) => seen.indexOf(name) !== i))];
}

// Names only, so the caller never holds an old value. An empty line does not count.
export function renamedEnvNames(file) {
  return Object.keys(parseEnvFile(file, Object.keys(RENAMED_ENV_KEYS)));
}

export function ensureGatewayToken(paths) {
  const file = join(paths.cloDir, 'gateway.token');
  if (!existsSync(file)) {
    if (IS_WINDOWS) mkdirSync(paths.cloDir, { recursive: true });
    else ensurePrivateDirs(paths.runtime, [paths.cloDir]);
    writeAtomic(file, randomBytes(32).toString('hex'));
  }
  // A token written before modes were set off Windows may still be readable by others.
  if (!IS_WINDOWS) tryNarrowMode(file);
  return readFileSync(file, 'utf8').trim();
}

// Built from an allowlist. A proxy variable or a key in the parent's environment cannot reach the child.
export function gatewayEnv(paths, parentEnv, { secrets = {}, token = null } = {}) {
  const keep = {};
  for (const k of OS_ENV_KEYS) {
    if (parentEnv[k]) keep[k] = parentEnv[k];
  }
  const system32 = systemExe(parentEnv);
  const base = {
    ...keep,
    PATH: `${dirname(runtimeNode(paths, parentEnv))};${system32}`,
    HOME: paths.home,
    USERPROFILE: paths.home,
    APPDATA: join(paths.runtime, 'appdata', 'Roaming'),
    LOCALAPPDATA: join(paths.runtime, 'appdata', 'Local'),
    TEMP: join(paths.runtime, 'temp'),
    TMP: join(paths.runtime, 'temp'),
    OPENCLAW_HOME: paths.home,
    OPENCLAW_STATE_DIR: paths.stateDir,
    OPENCLAW_CONFIG_PATH: paths.openclawJson,
    OPENCLAW_WORKSPACE_DIR: paths.workspace,
    OPENCLAW_NO_AUTO_UPDATE: '1',
    OPENCLAW_DISABLE_BONJOUR: '1',
    // Keeps the host's own restarts in this process, and its stack-size relaunch off (docs/gateway/embedding.md).
    OPENCLAW_NO_RESPAWN: '1',
    OPENCLAW_EXEC_SHELL_SNAPSHOT: '0',
    // With a compile cache that is not its own folder, openclaw.mjs relaunches itself and the PID we record becomes
    // a launcher whose child is the real Gateway. With the cache off it stays one process, so the recorded PID is
    // the Gateway itself. The cache also cost memory: about 185 MB idle in offline runs, for about 0.5-1 s of start.
    NODE_DISABLE_COMPILE_CACHE: '1',
    NODE_NO_WARNINGS: '1',
  };
  // Off Windows the Windows-named keys above mean nothing to the child. PATH and the temp folder are set the way
  // that platform reads them.
  if (!IS_WINDOWS) Object.assign(base, linuxChildEnv(paths, runtimeNode(paths, parentEnv)));
  if (token) base.OPENCLAW_GATEWAY_TOKEN = token;
  for (const [fileName, childName] of Object.entries(CHILD_ENV_NAMES)) {
    if (secrets[fileName]) base[childName] = secrets[fileName];
  }
  if (isTestMode(parentEnv)) {
    base.OPENCLAW_OFFLINE = '1';
    for (const k of TEST_ENV_KEYS) {
      if (parentEnv[k]) base[k] = parentEnv[k];
    }
    // Test mode only: raises the host's log level, which outranks logging.level in openclaw.json. Used by the
    // offline test that checks where the host log lands. A real start never passes OPENCLAW_LOG_LEVEL.
    if (HOST_LOG_LEVELS.has(parentEnv.CLO_TEST_HOST_LOG_LEVEL)) base.OPENCLAW_LOG_LEVEL = parentEnv.CLO_TEST_HOST_LOG_LEVEL;
  }
  return base;
}

// Node args that come before the entry script. Only test mode adds anything.
export function nodeImports(env) {
  return isTestMode(env) && env.CLO_TEST_NODE_IMPORT ? [`--import=${pathToFileURL(resolve(env.CLO_TEST_NODE_IMPORT)).href}`] : [];
}

function gatewayEntry(paths, env) {
  return isTestMode(env) && env.CLO_TEST_GATEWAY_ENTRY ? resolve(env.CLO_TEST_GATEWAY_ENTRY) : openclawEntry(paths);
}

// A smaller young generation: less memory after a turn and a lower peak, in offline runs. It has to be an argument,
// since NODE_OPTIONS never reaches the child.
export const GATEWAY_NODE_FLAGS = Object.freeze(['--max-semi-space-size=8']);

export function gatewayArgs(paths, env, port) {
  return [...GATEWAY_NODE_FLAGS, `--import=${pathToFileURL(OUTPUT_FILTER).href}`, ...nodeImports(env), gatewayEntry(paths, env), 'gateway', 'run', '--port', String(port), '--bind', 'loopback'];
}

// --- The own runtime: src/bot/main.mjs on the private Node, with no host and no port. ---

export const botEntry = (paths) => join(paths.repoRoot, 'src', 'bot', 'main.mjs');

// The entry start runs. Only test mode can point it elsewhere, as it can for the Gateway.
export function ownEntry(paths, env) {
  return isTestMode(env) && env.CLO_TEST_BOT_ENTRY ? resolve(env.CLO_TEST_BOT_ENTRY) : botEntry(paths);
}

// The Gateway's env, minus what only the host reads: its OPENCLAW_* settings and the control-port token. On OpenRouter
// the key keeps the name the Gateway gets. kind is the provider kind config.json runs on: exactly one model Key
// reaches the bot, that kind's, under CHILD_KEY[kind]. An unknown or missing kind gets none.
// search: the search provider config.json names, or anything else for off (a bare true hands over nothing: the Key has
// to be some provider's). Only that provider's Key reaches the bot, as SEARCH_CHILD_KEY with the provider's name beside
// it, and in every mode only when it differs from every other value read from .env: a search Key that is also the
// chat Key or the other provider's would be spent or sent where it does not belong. It is never a model Key.
// CLO_EFFECTIVE_PATH tells the bot which effective.json to read.
export function ownEnv(paths, parentEnv, { secrets = {}, kind = 'openrouter', search = false } = {}) {
  const env = gatewayEnv(paths, parentEnv, { secrets });
  for (const k of Object.keys(env)) {
    if (k.startsWith('OPENCLAW_')) delete env[k];
  }
  if (kind !== 'openrouter') {
    for (const child of Object.values(CHILD_KEY)) delete env[child];
    const fileName = Object.hasOwn(KEY_ENV, kind) ? KEY_ENV[kind] : null;
    if (fileName && secrets[fileName]) env[CHILD_KEY[kind]] = secrets[fileName];
  }
  const searchName = typeof search === 'string' && Object.hasOwn(SEARCH_KEY_ENVS, search) ? SEARCH_KEY_ENVS[search] : null;
  if (searchName && secrets[searchName] && !sharedSecretNames(secrets, searchName).length) {
    env[SEARCH_CHILD_KEY] = secrets[searchName];
    // The provider this Key belongs to: the bot gives the Key to no other (src/bot/services.mjs searchKeyOf).
    env[SEARCH_KEY_TAG] = search;
  }
  env.CLO_EFFECTIVE_PATH = paths.effectiveJson;
  return env;
}

// Names only: the other names in secrets that hold the same value as name. Empty when name is unset.
export function sharedSecretNames(secrets, name) {
  const value = secrets[name];
  if (!value) return [];
  return Object.keys(secrets).filter((k) => k !== name && secrets[k] === value);
}

// Same as gatewayEnvForCheck, for the own runtime and the kind it would run on. The search placeholders are told apart
// by name, as real search Keys have to be by value; the others keep the one placeholder.
export function ownEnvForCheck(paths, parentEnv, { kind = 'openrouter', search = false } = {}) {
  const secrets = Object.fromEntries(READ_ENV_KEYS.map((k) => [k, SEARCH_ENV_FILE_KEYS.includes(k) ? `check-only:${k}` : 'check-only']));
  return ownEnv(paths, parentEnv, { secrets, kind, search });
}

// Node flags the bot must never get: a listening debugger, or a proxy taken from the environment.
const OWN_FORBIDDEN_ARG = /^--(inspect|debug|use-env-proxy|port|bind)\b/;

export function ownArgs(paths, env) {
  return [...GATEWAY_NODE_FLAGS, ...nodeImports(env), ownEntry(paths, env)];
}

// Names only. The flags in ownArgs that would open a port or a proxy path. Empty is the only good answer.
export function forbiddenOwnArgs(args) {
  return args.filter((a) => OWN_FORBIDDEN_ARG.test(a));
}

// For commands that only read, such as plugins inspect: same isolation, no secrets.
export function hostCliEnv(paths, parentEnv) {
  return gatewayEnv(paths, parentEnv);
}

export function inspectArgs(paths, env) {
  return [...nodeImports(env), gatewayEntry(paths, env), 'plugins', 'inspect', 'clo', '--runtime', '--json'];
}

// For every child. ANTHROPIC_API_KEY is the name SDKs read on their own, so it is never set for anyone; the bot gets its
// Anthropic Key as CLO_PROVIDER_API_KEY.
const FORBIDDEN_CHILD_ENV = /proxy|^OPENCLAW_LOG_LEVEL$|^PERPLEXITY_API_KEY$|^CLO_CHAT_API_KEY$|^CLO_SEARCH_API_KEY$|^CLO_SEARCH_PERPLEXITY_API_KEY$|^CLO_SEARCH_OPENROUTER_KEY$|^CLO_TEST_API_KEY$|^CLO_TEST_PERPLEXITY_API_KEY$|^CLO_ANTHROPIC_API_KEY$|^CLO_TEST_ANTHROPIC_API_KEY$|^ANTHROPIC_API_KEY$|^NODE_OPTIONS$|^NODE_EXTRA_CA_CERTS$/i;
// The Gateway runs on OpenRouter only, so the other kinds' child names never belong in its env. It has no search either.
const FORBIDDEN_GATEWAY_ENV = new Set([...Object.values(CHILD_KEY).filter((k) => k !== CHILD_KEY.openrouter), SEARCH_CHILD_KEY, SEARCH_KEY_TAG]);

// Names only. Used by doctor against gatewayEnvForCheck.
export function ensureGatewayEnvClean(childEnv) {
  return Object.keys(childEnv).filter((k) => FORBIDDEN_CHILD_ENV.test(k) || FORBIDDEN_GATEWAY_ENV.has(k));
}

// Names only. The same list for the bot, which may hold one model Key under its kind's child name.
export function ensureOwnEnvClean(childEnv) {
  return Object.keys(childEnv).filter((k) => FORBIDDEN_CHILD_ENV.test(k));
}

// Names only: the model-Key child names in an env. The bot must hold exactly CHILD_KEY[its kind].
export const modelKeyNames = (childEnv) => Object.values(CHILD_KEY).filter((k) => Object.hasOwn(childEnv, k));

// The environment start would build, with placeholders for the secrets, so the check sees the real child names.
export function gatewayEnvForCheck(paths, parentEnv) {
  const secrets = Object.fromEntries(ENV_FILE_KEYS.map((k) => [k, 'check-only']));
  return gatewayEnv(paths, parentEnv, { secrets, token: 'check-only' });
}

export const digestOf = (text) => createHash('sha256').update(String(text), 'utf8').digest('hex');

// Start time and command line, from the OS. They are what ties a PID to a process we started.
// 'gone' only when the lookup itself worked and found nothing. A lookup that failed says nothing.
export function lookupProcess(pid, env = process.env) {
  if (!Number.isInteger(pid) || pid <= 0) return { outcome: 'gone' };
  if (!IS_WINDOWS) return lookupProcessLinux(pid, env);
  const script = `$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.Encoding]::UTF8;$p=Get-CimInstance Win32_Process -Filter "ProcessId=${pid}";`
    + 'if($p){@{commandLine=$p.CommandLine;startTime=$p.CreationDate.ToUniversalTime().ToString("o")}|ConvertTo-Json -Compress}';
  const r = spawnSync(systemExe(env, 'WindowsPowerShell', 'v1.0', 'powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', script], {
    env: osToolEnv(env), encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  if (r.error || r.status !== 0) return { outcome: 'unknown' };
  if (!r.stdout?.trim()) return { outcome: 'gone' };
  try {
    return { outcome: 'found', info: JSON.parse(r.stdout) };
  } catch {
    return { outcome: 'unknown' };
  }
}

export function processInfo(pid, env = process.env) {
  return lookupProcess(pid, env).info ?? null;
}

export function readPidRecord(paths) {
  try {
    const rec = JSON.parse(readFileSync(paths.pidFile, 'utf8'));
    return Number.isInteger(rec?.pid) ? rec : null;
  } catch {
    return null;
  }
}

// 'none' | 'gone' | 'mismatch' (the PID now belongs to something else) | 'running' | 'unknown' (could not tell).
// An 'unknown' result also has cause: 'lookup_failed', or 'cmdline_unreadable' when the start time matches but the OS
// withholds the command line, as it does for a more privileged process. That is no evidence the PID changed hands.
export function inspectGateway(paths, env = process.env) {
  const record = readPidRecord(paths);
  if (!record) return { state: 'none', record: null };
  const { outcome, info } = lookupProcess(record.pid, env);
  if (outcome === 'unknown') return { state: 'unknown', cause: 'lookup_failed', record };
  if (outcome === 'gone') return { state: 'gone', record };
  if (info.startTime !== record.startTime) return { state: 'mismatch', record };
  if (!info.commandLine) return { state: 'unknown', cause: 'cmdline_unreadable', record };
  return { state: digestOf(info.commandLine) === record.commandDigest ? 'running' : 'mismatch', record };
}

function portFree(port) {
  return new Promise((res) => {
    const s = createServer();
    s.once('error', () => res(false));
    s.listen(port, '127.0.0.1', () => s.close(() => res(true)));
  });
}

function rotateLog(file) {
  try {
    if (statSync(file).size > LOG_ROTATE_BYTES) renameSync(file, `${file}.1`);
  } catch {
    // No log yet, or a reader holds it.
  }
}

// Test mode must be wired to mocks, or the SDK and provider would default to the real services.
export function assertTestModeWired(cfg, env) {
  if (!isTestMode(env)) return;
  if (!env.CLO_TEST_NODE_IMPORT) throw new CliError('测试模式必须设置 CLO_TEST_NODE_IMPORT（net-guard）。');
  if (cfg.qq?.enabled && !(isLoopback(cfg.qq.apiBaseUrl) && isLoopback(cfg.qq.tokenBaseUrl))) throw new CliError('测试模式下 QQ 地址必须是 loopback。');
  if (!isLoopback(cfg.openrouter?.baseUrl)) throw new CliError('测试模式下 openrouter.baseUrl 必须是 loopback。');
  // Any other kind would default to its real endpoint.
  for (const e of Object.values(cfg.providers ?? {})) {
    if (e?.kind && e.kind !== 'openrouter' && !isLoopback(e.baseUrl ?? DEFAULT_BASE[e.kind])) throw new CliError(`测试模式下 ${e.kind} 接口的 baseUrl 必须是 loopback。`);
  }
}

const renameOldLine = (old) => `.env 里的 ${old} 已不再读取，请把这一行改名为 ${RENAMED_ENV_KEYS[old]}。`;

export function renamedKeyHint(renamed, missing) {
  return renamed.filter((old) => missing.includes(RENAMED_ENV_KEYS[old])).map(renameOldLine).join('');
}

// Every old line, whether or not the new name is needed now. If the new name already has a value, renaming would
// leave two lines of that name and the last one would win, so the advice is to delete.
export function oldLinesHint(file) {
  const filled = parseEnvFile(file, Object.values(RENAMED_ENV_KEYS));
  return renamedEnvNames(file).map((old) => {
    const name = RENAMED_ENV_KEYS[old];
    return filled[name] ? `.env 里的 ${old} 已不再读取，可以删掉这一行。${name} 已经有值，不要改名，否则旧值可能顶替它。` : renameOldLine(old);
  }).join('');
}

export function duplicateLinesHint(file) {
  return duplicateEnvNames(file).map((name) => `.env 里的 ${name} 写了不止一行，生效的是最后一行，请只留一行。`).join('');
}

export function requireSecrets(cfg, secrets, { renamed = [] } = {}) {
  const missing = [];
  if (cfg.qq?.enabled) {
    if (!secrets.CLO_QQ_APP_ID) missing.push('CLO_QQ_APP_ID');
    if (!secrets.CLO_QQ_APP_SECRET) missing.push('CLO_QQ_APP_SECRET');
    if (secrets.CLO_QQ_APP_ID && secrets.CLO_QQ_APP_ID !== cfg.qq.appId) throw new CliError('.env 的 CLO_QQ_APP_ID 与 config.json 的 qq.appId 不一致。');
  }
  if (cfg.mode === 'live') {
    // The Key of the kind config.json runs on. A config that names none is refused by validation first.
    const kind = activeKindOf(cfg);
    if (!kind) throw new CliError('config.json 没有指定能用的模型接口（providers、activeProvider）。');
    if (!secrets[KEY_ENV[kind]]) missing.push(KEY_ENV[kind]);
    // Search spends on its own Key, whose daily limit is its hard cap. The same Key as the chat would mix the two.
    // Only the Key of the search provider in use is asked for; the other provider's may be absent.
    if (searchOnInConfig(cfg)) {
      const provider = searchProviderOf(cfg);
      const name = SEARCH_KEY_ENVS[provider];
      if (!name) throw new CliError('config.json 的 searchProvider 不是这个版本认识的搜索接口。');
      const shared = sharedSecretNames(secrets, name);
      if (!secrets[name]) missing.push(name);
      else if (provider === SEARCH_SONAR && secrets[name] === secrets[KEY_ENV.openrouter]) throw new CliError(`.env 的 ${name} 和 ${KEY_ENV.openrouter} 是同一个 Key。搜索要单独建一个 Key，设好它自己的每日限额。`);
      else if (shared.length) throw new CliError(`.env 的 ${name} 和 ${shared.join('、')} 是同一个 Key。搜索要单独建一个 Key，不能和别的 Key 相同。`);
    }
  }
  if (missing.length) throw new CliError(`.env 缺少：${missing.join('、')}。${renamedKeyHint(renamed, missing)}`);
}

export const RUNTIME_LABEL = Object.freeze({ openclaw: 'Gateway', own: '可洛进程' });
// A record written before the runtime switch was always the Gateway.
export const recordRuntime = (record) => record?.runtime ?? 'openclaw';

// What the user reads about a unit classifyCgroup flags: its kind and a literal prefix and suffix, which is enough to find
// it in systemctl --user status. The middle of the name (the app's ID) and the uid in the path above it are not shown.
const SCOPE_WHAT = Object.freeze({
  'app-scope': '桌面应用的临时 scope（app-….scope）',
  'app-service': '桌面应用的服务（app-….service）',
  session: '登录会话的 scope（session-….scope）',
});

// A warning for a process in such a unit, or null. kind: classifyCgroup's answer. Never a refusal: the process runs.
// The remedy is printed for the user to run; nothing here runs systemd-run, loginctl or changes a setting.
// Both remedies put the bot in the user manager, which without linger stops at the last logout. For an app unit that is
// no worse than now (it lives in the same manager). For a login session it can be worse: with logind's default
// KillUserProcesses=no a process left in the session survives logout, so for a session linger comes first.
export function scopeWarning(ctx, kind, runtime) {
  const what = SCOPE_WHAT[kind];
  if (!what) return null;
  const label = RUNTIME_LABEL[runtime] ?? RUNTIME_LABEL.own;
  const server = isServerLayout(ctx);
  const stop = server ? 'bin/clo stop' : 'clo stop';
  const ways = server
    ? '用 systemd 用户服务（bin/clo install --start，见 README 的“服务器版”），或者用 systemd-run --user --scope --unit=clo-qq-manual bin/clo start 启动'
    : '在项目文件夹里用 systemd-run --user --scope --unit=clo-qq-manual bash scripts/clo.sh start 启动；也可以用服务器版的 systemd 用户服务';
  if (kind === 'session') {
    return `注意：${label}在${what}里。如果 systemd-logind 设成退出登录时结束会话里的进程（KillUserProcesses=yes），退出这次登录（比如断开 SSH）时${label}会被停掉；这台机器怎么设的，程序没有检查。下面两种办法都把${label}放进你的用户 systemd 实例，它们都要先开 linger（以 root 权限运行 loginctl enable-linger <用户>，要你自己运行，见 README 的“在 Linux 服务器上运行”）：没开 linger 时，退出最后一个登录会话，用户实例连同${label}一起停，在没打开 KillUserProcesses 的机器上反而比留在现在的会话里停得早。开了 linger 之后，先 ${stop}，再${ways}。程序不会替你运行这些命令。`;
  }
  return `注意：${label}在${what}里。这个单元归那个应用管，不归可洛：那个应用（或者在它里面打开的终端）关闭或重启时，systemd 会结束整个单元，${label}也会被停掉。要避开，先 ${stop}，再${ways}。这两种办法和现在一样都在你的用户 systemd 实例里，没开 linger 时，退出最后一个登录会话后也会停。程序不会替你运行这些命令。`;
}

// scopeWarning for a running PID: its own /proc/<pid>/cgroup. null off Linux, and when it cannot be read.
export const scopeWarningOf = (ctx, pid, runtime) => scopeWarning(ctx, cgroupRiskOf(pid, ctx.env), runtime);

// A running process reads effective.json for each event, so a runtime switch written under it would run one runtime's
// rules inside the other (the own reply hold is smaller than what a host turn can cost). Only a record that is proved
// gone or reused lets the switch through. Nothing is looked up when there is no record or no switch.
export function assertRuntimeSwitchAllowed(ctx, runtime) {
  const record = readPidRecord(ctx.paths);
  if (!record || recordRuntime(record) === runtime) return;
  const { state } = inspectGateway(ctx.paths, ctx.env);
  if (state === 'gone' || state === 'mismatch' || state === 'none') return;
  const was = recordRuntime(record);
  throw new CliError(`${RUNTIME_LABEL[was]}（${was} 运行时，进程 ${record.pid}）${state === 'running' ? '还在运行' : '可能还在运行'}，不能在它运行时把运行时换成 ${runtime}。先 ${stopHint(ctx, record)}，再 clo apply 或 clo start。`);
}

export async function startGateway(ctx, cfg, { secrets, lookup = processInfo }) {
  const { paths, env } = ctx;
  const port = cfg.gatewayPort ?? DEFAULT_PORT;
  if (!(await portFree(port))) throw new CliError(`端口 ${port} 已被占用。没有动占用它的进程；请改 gatewayPort 或先结束它。`);
  const token = ensureGatewayToken(paths);
  return spawnRecorded(ctx, { runtime: 'openclaw', args: gatewayArgs(paths, env, port), childEnv: gatewayEnv(paths, env, { secrets, token }), port, lookup });
}

// The own runtime listens on no port. The Gateway's port is still checked: something on it is most likely a Gateway
// this project did not record, which would be a second consumer of the same AppID.
export async function startOwn(ctx, cfg, { secrets, lookup = processInfo, foreground = false, supervisor = null }) {
  const { paths, env } = ctx;
  const port = cfg.gatewayPort ?? DEFAULT_PORT;
  if (!(await portFree(port))) {
    // Transient for clo run: the port may come free, and nothing has connected yet.
    throw transientError(`端口 ${port} 有程序在监听，可能是没有记录的 OpenClaw Gateway。同一个 AppID 只能有一个消费者，没有启动。没有动占用它的进程；确认它不是 Gateway 后，改 gatewayPort 或先结束它。`);
  }
  const args = ownArgs(paths, env);
  const bad = forbiddenOwnArgs(args);
  if (bad.length) throw new CliError(`可洛进程的启动参数含有不允许的选项：${bad.join('、')}。没有启动。`);
  if (!existsSync(ownEntry(paths, env))) throw new CliError('没有 src/bot/main.mjs，不能用 own 运行时启动。');
  const kind = activeKindOf(cfg);
  if (!kind) throw new CliError('config.json 没有指定能用的模型接口，没有启动。');
  return spawnRecorded(ctx, { runtime: 'own', args, childEnv: ownEnv(paths, env, { secrets, kind, search: searchProviderOf(cfg) }), port: null, lookup, foreground, supervisor });
}

export function startRuntime(ctx, cfg, opts) {
  if ((cfg.runtime ?? 'openclaw') === 'own') return startOwn(ctx, cfg, opts);
  // Config validation refuses it first; this is the second guard, at the spawn.
  if (isServerLayout(ctx)) throw new CliError(SERVER_OWN_ONLY);
  return startGateway(ctx, cfg, opts);
}

// Spawns the runtime with its log as stdout and stderr. Its own process group (detached), so a terminal's Ctrl-C reaches
// only the console, which forwards one stop. exited settles with { code, signal } when the child is gone.
function spawnChild(ctx, { args, childEnv }) {
  const { paths, env } = ctx;
  const dirs = [paths.logsDir, dirname(paths.pidFile), paths.gatewayCwd, join(paths.runtime, 'temp'), join(paths.runtime, 'appdata', 'Roaming'), join(paths.runtime, 'appdata', 'Local')];
  if (IS_WINDOWS) {
    for (const d of dirs) {
      mkdirSync(d, { recursive: true });
    }
  } else {
    // 0700, and narrowed if an earlier run left them wider. The Gateway's own files land inside them.
    ensurePrivateDirs(paths.runtime, [...dirs, paths.cloDir, paths.stateDir, paths.home, paths.workspace]);
  }
  rotateLog(paths.gatewayLog);
  const logFd = IS_WINDOWS ? openSync(paths.gatewayLog, 'a') : openAppendPrivate(paths.gatewayLog);
  let child;
  try {
    child = spawn(runtimeNode(paths, env), args, {
      cwd: paths.gatewayCwd,
      env: childEnv,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', logFd, logFd],
    });
  } finally {
    closeSync(logFd);
  }
  const state = { exit: null, spawnError: null };
  const exited = new Promise((res) => {
    child.on('exit', (code, signal) => {
      state.exit = { code, signal };
      res(state.exit);
    });
    // A spawn that failed emits no exit.
    child.on('error', (e) => {
      state.spawnError = e;
      if (child.pid === undefined) res({ code: null, signal: null, error: e.code ?? 'UNKNOWN' });
    });
  });
  return { child, state, exited };
}

// The PID record ties the PID to this process by start time and command line. supervisor says who started it:
// 'systemd' (clo run under the unit), 'foreground' (clo run by hand) or absent (clo start).
function recordChild(ctx, { child, runtime, port, lookup, supervisor = null }) {
  const { paths, env } = ctx;
  const label = RUNTIME_LABEL[runtime];
  // The child we spawned is the process itself: for the Gateway, the env above keeps the host from relaunching.
  // With no PID record, nothing could stop it later. This is the child we just spawned, by its handle.
  // Unref too, or a child that survived the kill would hold this command open until it exits.
  const endChild = () => {
    // Off Windows child.kill() sends a signal the bot traps, and it would leave behind whatever the child started.
    if (!IS_WINDOWS) {
      const sent = endSpawnedChild(child, env);
      if (!supervisor) child.unref();
      return sent ? '已结束刚启动的进程。' : `进程 ${child.pid} 可能还在运行，请手动结束。`;
    }
    const ended = child.kill();
    child.unref();
    return ended ? '已结束刚启动的进程。' : `进程 ${child.pid} 可能还在运行，请手动结束。`;
  };
  // A record with no command line could never be matched again, so it counts as no information.
  const readable = (i) => Boolean(i?.startTime && i?.commandLine);
  let info = null;
  for (let i = 0; i < START_LOOKUP_TRIES && !readable(info); i += 1) info = lookup(child.pid, env);
  if (!readable(info)) throw transientError(`读不到 ${label} 进程信息，无法记录 PID，${endChild()}`);
  const record = {
    pid: child.pid, startTime: info.startTime, commandDigest: digestOf(info.commandLine), port, runtime, startedAt: new Date(ctx.now()).toISOString(),
    ...(supervisor ? { supervisor, runner: process.pid } : {}),
  };
  try {
    writeAtomic(paths.pidFile, `${JSON.stringify(record, null, 2)}\n`);
  } catch (e) {
    throw transientError(`写不进 PID 文件（${e.code ?? '未知错误'}），${endChild()}`);
  }
  ctx.log('gateway_started', { count: child.pid, kind: runtime });
  return record;
}

// clo start: the child is left running on its own. foreground (clo run): the caller waits for it, so it is not unref'd;
// an exit inside the watch comes back as earlyExit with no record written, and the caller passes its code on.
async function spawnRecorded(ctx, { runtime, args, childEnv, port, lookup, foreground = false, supervisor = null }) {
  const { paths } = ctx;
  const label = RUNTIME_LABEL[runtime];
  const { child, state, exited } = spawnChild(ctx, { args, childEnv });
  await Promise.race([exited, new Promise((r) => { setTimeout(r, EARLY_EXIT_WATCH_MS); })]);
  if (state.spawnError && child.pid === undefined) throw new CliError(`${label} 启动失败：${state.spawnError.code ?? '未知错误'}`);
  if (state.exit && foreground) return { child, pid: child.pid, earlyExit: state.exit, exited };
  if (state.spawnError) throw new CliError(`${label} 启动失败：${state.spawnError.code ?? '未知错误'}`);
  if (state.exit) throw new CliError(`${label} 启动后立刻退出，退出码 ${state.exit.code}。详情见日志：${paths.gatewayLog}`);
  let record;
  try {
    record = recordChild(ctx, { child, runtime, port, lookup, supervisor: foreground ? (supervisor ?? 'foreground') : null });
  } catch (e) {
    // The child was ended above; a foreground caller still waits for it to be reaped.
    if (foreground) await exited;
    throw e;
  }
  if (foreground) return { child, pid: child.pid, record, exited };
  child.unref();
  return { pid: child.pid, port, runtime };
}

// A process that is gone no longer holds the account: connected goes false, the heartbeat goes, and a consumer lease
// naming that PID (a bot killed hard leaves it) is released. A lease naming any other process is left alone.
export function noteBotDown(ctx, stoppedPid = null) {
  if (!existsSync(ctx.paths.db)) return;
  withStore(ctx, (store) => {
    store.setControl('connected', 'false', 'cli');
    // A heartbeat only says something while the Gateway runs. A leftover one would read as fresh for a while.
    store.delControl('heartbeat_at');
    if (stoppedPid !== null) releaseLeaseOfPid({ store, pid: stoppedPid });
  });
}

const sleepSync = (ms) => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); };

export const startLockFile = (paths) => join(dirname(paths.pidFile), 'start.lock');

// null when there is no file. A file that cannot be read yet reads as empty, which counts as held.
function readLockText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (e) {
    return e.code === 'ENOENT' ? null : '';
  }
}

// { state: 'free' } | { state: 'stale', text, record } | { state: 'held', cause, text, record }.
// Stale only on proof the holder ended: the OS says the PID is gone, or the PID now has another start time.
// Anything less counts as held. cause is 'running', 'lookup_failed' or 'unreadable' (record is null for that one).
export function inspectLockFile(file, env, { lookup = lookupProcess } = {}) {
  const text = readLockText(file);
  if (text === null) return { state: 'free' };
  let record = null;
  try {
    const parsed = JSON.parse(text);
    if (Number.isInteger(parsed?.pid)) record = parsed;
  } catch {
    // Same as a lock with no PID in it: a holder may be between creating the file and writing it.
  }
  if (!record) return { state: 'held', cause: 'unreadable', text, record };
  const { outcome, info } = lookup(record.pid, env);
  if (outcome === 'gone') return { state: 'stale', text, record };
  if (outcome !== 'found') return { state: 'held', cause: 'lookup_failed', text, record };
  const reused = Boolean(record.startTime && info?.startTime) && record.startTime !== info.startTime;
  return { state: reused ? 'stale' : 'held', cause: reused ? undefined : 'running', text, record };
}

export const inspectStartLock = (ctx, opts) => inspectLockFile(startLockFile(ctx.paths), ctx.env, opts);

function startLockBusyError(file, seen) {
  if (seen.cause === 'running') return transientError(`另一个 clo start 正在运行（进程 ${seen.record.pid}），等它结束再试。`);
  if (seen.cause === 'lookup_failed') return transientError(`查不到持有启动锁的进程 ${seen.record.pid} 的状态，它可能还在运行。启动锁保留，请稍后再试。`);
  return transientError(`启动锁读不出内容，可能有另一个 clo start 正在运行。如果确认没有，删除 ${file} 后再试。`);
}

// Two starts can both judge one lock stale. Removal happens under a guard and only if the file still holds the text
// that was judged, so the slower one cannot delete the lock the faster one has just created.
function removeStaleLock(file, text) {
  const guard = `${file}.reclaim`;
  try {
    closeSync(openSync(guard, 'wx'));
  } catch {
    return;
  }
  try {
    if (readLockText(file) === text) rmSync(file, { force: true });
  } catch {
    // A reader holds it. The caller tries again.
  } finally {
    rmSync(guard, { force: true });
  }
}

// what: the lock's name in a message; busy(file, seen): the error for a lock another process holds; extra: fields
// the record carries besides pid, startTime, token and startedAt.
function acquireLockFile(file, ctx, lookup, { what = '启动锁', busy = startLockBusyError, extra = {} } = {}) {
  mkdirSync(dirname(file), { recursive: true });
  // Looked up before the file exists, so the file stays empty for as short a time as possible.
  const self = lookup(process.pid, ctx.env).info;
  const record = { pid: process.pid, startTime: self?.startTime ?? null, token: randomBytes(8).toString('hex'), ...extra, startedAt: new Date(ctx.now()).toISOString() };
  const text = JSON.stringify(record);
  for (let attempt = 0; attempt < START_LOCK_TRIES; attempt += 1) {
    if (attempt > 0) sleepSync(START_LOCK_RETRY_MS);
    let fd;
    try {
      fd = openSync(file, 'wx');
    } catch (e) {
      if (e.code === 'EEXIST') {
        const seen = inspectLockFile(file, ctx.env, { lookup });
        if (seen.state === 'held') throw busy(file, seen);
        if (seen.state === 'stale') removeStaleLock(file, seen.text);
        continue;
      }
      // On Windows a file being deleted refuses new opens until its last reader closes it.
      if (['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) continue;
      throw new CliError(`建不了${what}（${e.code ?? '未知错误'}）。`);
    }
    try {
      writeSync(fd, text);
    } catch (e) {
      closeSync(fd);
      rmSync(file, { force: true });
      throw new CliError(`写不进${what}（${e.code ?? '未知错误'}）。`);
    }
    closeSync(fd);
    return { text, record };
  }
  throw transientError(`拿不到${what}。如果确认没有别的 clo 命令在运行，删除 ${file} 和 ${file}.reclaim 后再试。`);
}

// Runs fn(record) while this process alone holds the lock file, and returns what fn returns. A second caller gets the
// busy error and its fn does not run. The lock is released when fn settles. A process that dies holding it leaves a
// lock the next caller can reclaim, on proof that the holder ended.
export async function withLockFile(file, ctx, fn, { lookup = lookupProcess, ...opts } = {}) {
  const { text, record } = acquireLockFile(file, ctx, lookup, opts);
  try {
    return await fn(record);
  } finally {
    // Never someone else's lock. A release that fails leaves a lock the next caller can prove stale.
    try {
      if (readLockText(file) === text) rmSync(file, { force: true });
    } catch {
      // See above.
    }
  }
}

// The project's start lock: one start, export or import at a time in this directory.
export const withStartLock = (ctx, fn, { lookup = lookupProcess } = {}) => withLockFile(startLockFile(ctx.paths), ctx, fn, { lookup });

function waitForGone(pid, env, end = Date.now() + STOP_WAIT_MS) {
  while (Date.now() < end) {
    if (lookupProcess(pid, env).outcome === 'gone') return true;
    sleepSync(250);
  }
  return false;
}

// Linux: the descendants stop signalled, until each has exited or the same deadline passes. Returns how many are left.
function waitForDescendants(snapshot, env, end) {
  let left = snapshotLeft(snapshot, env);
  while (left.length && Date.now() < end) {
    sleepSync(50);
    left = snapshotLeft(left, env);
  }
  return left.length;
}

export function stopGateway(ctx) {
  const { paths, env } = ctx;
  const { state, cause, record } = inspectGateway(paths, env);
  if (state === 'none') return { stopped: false, reason: 'no_pid_file' };
  // Nothing is known about the process, so the record stays and nothing is signalled.
  if (state === 'unknown') return { stopped: false, reason: 'lookup_failed', cause };
  if (state === 'gone') {
    rmSync(paths.pidFile, { force: true });
    return { stopped: false, reason: 'not_running' };
  }
  if (state === 'mismatch') {
    // The PID was reused by another process. It is not ours, so it is left alone.
    rmSync(paths.pidFile, { force: true });
    return { stopped: false, reason: 'pid_mismatch' };
  }
  const end = Date.now() + STOP_WAIT_MS;
  let snapshot = [];
  if (IS_WINDOWS) spawnSync(systemExe(env, 'taskkill.exe'), ['/PID', String(record.pid), '/T', '/F'], { env: osToolEnv(env), windowsHide: true });
  // Matches the record against the process once more, then signals that PID's own group and what it started.
  else snapshot = endRecordedTree(record, env, { log: ctx.log });
  if (!waitForGone(record.pid, env, end)) throw new CliError(`进程 ${record.pid} 没有退出。PID 文件保留，可以再试一次。`);
  rmSync(paths.pidFile, { force: true });
  const left = IS_WINDOWS ? 0 : waitForDescendants(snapshot, env, end);
  if (left) {
    ctx.log('stop_descendants_left', { count: left });
    throw new CliError(`主进程已经退出，但它启动的 ${left} 个子进程还没有退出。等一会儿再运行 clo status 核对，确认之前不要再 start。`);
  }
  ctx.log('gateway_stopped', { count: record.pid, kind: recordRuntime(record) });
  return { stopped: true, pid: record.pid, runtime: recordRuntime(record) };
}
