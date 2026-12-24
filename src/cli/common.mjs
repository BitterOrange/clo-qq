// Shared console helpers: context, config and lock files, and `apply`.
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { activeKindOf, buildEffective, ConfigError, createEffectiveReader, LAYOUT_XDG, liveConfigProblems, localRulesFileOf, loadBusinessConfig, lockFitProblems, providerOfConfig, providerOfEffective, resolvePaths, runtimeOf, shownPath, validateBusinessConfig } from '../clo-plugin/lib/core/config.js';
import { ACTIVE_PROVIDER_CONTROL, providerRecord } from '../clo-plugin/lib/core/providers/registry.js';
import { SEARCH_CAPS, SEARCH_ENABLED_CONTROL, SEARCH_LOCK_ID, SEARCH_LOCK_KEYS, SEARCH_MODEL, SEARCH_INLINE, SEARCH_OFF, SEARCH_PERPLEXITY, SEARCH_SONAR, searchOfEffective, searchOnInConfig, searchProviderOf } from '../clo-plugin/lib/core/providers/searchRegistry.js';
import { createLedger } from '../clo-plugin/lib/core/ledger.js';
import { createLog } from '../clo-plugin/lib/core/log.js';
import { ensurePrivateDirs, tryNarrowMode } from '../clo-plugin/lib/core/private-fs.js';
import { renderWorkspace, writeAtomic } from '../clo-plugin/lib/core/render.js';
import { backupFileOf, openStore } from '../clo-plugin/lib/core/store.js';
import { loadNoticeLines, noticeCovers, noticeTextState, noticeVariantOf } from '../clo-plugin/lib/core/notice.js';
import { effectivePrices, PRICE_FETCHED_KEY, readFetchedRow } from '../clo-plugin/lib/core/prices.js';
import { recipientsOf } from '../clo-plugin/lib/core/recipients.js';
import { d3SetOf, d3Settle, d3SettleLines, sameD3Set } from '../clo-plugin/lib/core/d3Records.js';
import { adoptLegacyDisables, readLocalRules } from './policy-rules.mjs';
import { layoutOf } from './layout.mjs';
import { IS_WINDOWS } from './platform.mjs';
import { terminalOf } from './terminal.mjs';

export class CliError extends Error {
  constructor(message, { code = 1 } = {}) {
    super(message);
    this.exitCode = code;
  }
}

export const isTestMode = (env) => Boolean(env.CLO_TEST_ROOT);

const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);
export function isLoopback(url) {
  try {
    return LOOPBACK.has(new URL(url).hostname);
  } catch {
    return false;
  }
}

// Test mode can never reach a real endpoint, whatever a config says.
export function guardedFetch(env, realFetch) {
  if (!isTestMode(env)) return realFetch;
  return (url, init) => {
    if (!isLoopback(String(url))) throw new CliError('test mode refuses a non-loopback request');
    return realFetch(url, init);
  };
}

// Node turns its env proxy on at startup, from NODE_USE_ENV_PROXY or --use-env-proxy, and keeps the proxy URL it read
// then: deleting either variable from process.env later does not undo it (checked on the private Node 24.22.2 with a
// loopback listener). So a console started that way cannot be cleaned up from inside and refuses to make requests.
// Node 24.22.2 acts only on the value '1'; any other non-empty value except '0' counts too, in case a later Node widens it.
// The flag is matched loosely, because Node 24.22.2 turns the proxy on for '"--use-env-proxy"' (quoted in NODE_OPTIONS),
// '--use-env-proxy=true', '--use-env-proxy=false' and '--use_env_proxy' alike (checked with a loopback fake proxy).
// Any entry that mentions use-env-proxy counts, except a lone '--no-use-env-proxy'; that refuses a few spellings Node
// would leave off (a later '--no-use-env-proxy' that cancels an earlier one), which is the safe side.
const ENV_PROXY_FLAG = /use[-_]env[-_]proxy/i;
const ENV_PROXY_OFF = /^--no[-_]use[-_]env[-_]proxy$/i;
const mentionsEnvProxy = (tokens) => tokens.map((t) => t.replace(/^["']+|["']+$/g, '')).some((t) => ENV_PROXY_FLAG.test(t) && !ENV_PROXY_OFF.test(t));
export function envProxyAtLaunch(env, execArgv = []) {
  const flag = env.NODE_USE_ENV_PROXY;
  if (typeof flag === 'string' && flag !== '' && flag !== '0') return 'NODE_USE_ENV_PROXY';
  if (mentionsEnvProxy(execArgv.map(String))) return '--use-env-proxy';
  if (mentionsEnvProxy(String(env.NODE_OPTIONS ?? '').split(/\s+/))) return 'NODE_OPTIONS 里的 --use-env-proxy';
  return null;
}

// Read once, when the console loads: what Node saw at startup, not what the environment says later.
const LAUNCH_ENV_PROXY = envProxyAtLaunch(process.env, process.execArgv);

// The launcher that clears the env proxy: scripts/clo.sh in the repository, bin/clo in a release (which has no scripts/).
export const launcherOf = (server) => (server ? 'bin/clo' : 'scripts/clo.sh');

export function envProxyMessage(reason, server = false) {
  return `这个控制台进程启动时带了 ${reason}，Node 会让它的网络请求走代理，启动后改不掉。拒绝联网。用 ${launcherOf(server)} 运行，或者先去掉 NODE_USE_ENV_PROXY 和 NODE_OPTIONS 里的 --use-env-proxy 再运行。`;
}

export function assertNoEnvProxy(ctx) {
  if (ctx.envProxy) throw new CliError(envProxyMessage(ctx.envProxy, layoutOf(ctx.paths.repoRoot, ctx.env) === 'server'));
}

// envProxy: off Windows, why Node's env proxy is on in this process, or null. Windows keeps its earlier behaviour.
// The launch state only applies to a context that reads this process's own environment, as the real console does: a
// caller that injects env (the tests) is not this process's launch, and gets null unless it passes envProxy itself.
// terminal: { interactive, readLine } for the owner's questions (prompt.mjs). By default a real terminal on fd 0 and 1
// while the console writes to the process's own stdout; a test passes a stand-in, and only in test mode.
// repoRoot: test mode only, the release directory of a tree a test built, so that clo upgrade (xdg layout only) can be
// run in-process with the test hooks. It is an argument, never an environment variable, and is ignored outside test
// mode: nothing a real console is given can say where the program or the data is.
export function makeContext({ env = process.env, fetch = globalThis.fetch, stdout = process.stdout, stderr = process.stderr, now = Date.now, envProxy = IS_WINDOWS || env !== process.env ? null : LAUNCH_ENV_PROXY, terminal = null, repoRoot = null } = {}) {
  const paths = resolvePaths(env, repoRoot && isTestMode(env) ? { repoRoot, xdgInTestMode: true } : undefined);
  const out = (line = '') => stdout.write(`${line}\n`);
  const err = (line = '') => stderr.write(`${line}\n`);
  const guarded = guardedFetch(env, fetch);
  const send = envProxy ? () => Promise.reject(new CliError(envProxyMessage(envProxy, layoutOf(paths.repoRoot, env) === 'server'))) : guarded;
  const term = terminal && isTestMode(env) ? terminal : terminalOf(stdout);
  return { env, paths, out, err, now, envProxy, fetch: send, log: createLog(paths.eventLog), interactive: Boolean(term.interactive), readLine: term.readLine };
}

export function readConfig(ctx) {
  if (!existsSync(ctx.paths.configJson)) {
    // The xdg layout keeps config.json in the configuration directory and the template in the release that runs.
    const copy = ctx.paths.layoutKind === LAYOUT_XDG
      ? 'cp -n ~/.local/share/clo-qq/current/config.example.json ~/.config/clo-qq/config.json'
      : IS_WINDOWS ? 'Copy-Item config.example.json config.json' : 'cp -n config.example.json config.json';
    throw new CliError(`没有 config.json。先复制模板：${copy}，再填写 qq.appId。`);
  }
  return loadBusinessConfig(ctx.paths.configJson);
}

export function assertValid(ctx, cfg, env = ctx.env) {
  // Every path that writes or uses config.json comes through here: apply, mode, start, writeConfig.
  const v = validateBusinessConfig(cfg, { env });
  if (!v.ok) {
    throw new CliError(`配置无效：\n${v.errors.map((e) => `  ${e.path}: ${e.message}`).join('\n')}`);
  }
  return v;
}

export function writeConfig(ctx, cfg) {
  assertValid(ctx, cfg);
  writeAtomic(ctx.paths.configJson, `${JSON.stringify(cfg, null, 2)}\n`);
}

// The parts of versions.lock.json's models section that belong to an install: what clo model lock / refresh, clo search
// lock and every model change wrote. The rest (the hand-entered price books, the comment, the Node and SDK pins) comes
// with the release.
export const MODEL_LOCK_KEYS = Object.freeze(['primarySelector', 'primaryResolved', 'decision', 'lock', 'locks', 'changes']);

// A versions.lock.json without the install's keys: what a release ships. doctor compares two of these.
export function releaseOwnedLock(lockJson) {
  const out = structuredClone(lockJson ?? {});
  if (out.models && typeof out.models === 'object') {
    for (const k of MODEL_LOCK_KEYS) delete out.models[k];
  }
  return out;
}

const releaseLockFile = (paths) => join(paths.repoRoot, 'versions.lock.json');

// The xdg layout reads and writes the copy in the configuration directory; the release's own file is never written.
// Until clo apply has created that copy (ensureInstallLock), a reader sees the release's file, so a command run before
// the first apply (clo model lock) finds the price books, and a writer starts from the release's content, never from
// an empty file. The plain layout has one file, as before.
export function readVersionsLock(paths) {
  const file = existsSync(paths.versionsLock) ? paths.versionsLock : (paths.layoutKind === LAYOUT_XDG ? releaseLockFile(paths) : null);
  if (file === null || !existsSync(file)) return null;
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

// xdg layout only: versions.lock.json in the configuration directory, created from the current release's file when it
// is missing, byte for byte. An existing file is never touched here: rewriting it at a version switch is clo upgrade's
// step. Returns whether it wrote. A release without the file changes nothing (doctor's lock_versions says so).
export function ensureInstallLock(ctx) {
  const { paths } = ctx;
  if (paths.layoutKind !== LAYOUT_XDG || existsSync(paths.versionsLock)) return false;
  let text;
  try {
    text = readFileSync(releaseLockFile(paths), 'utf8');
  } catch {
    return false;
  }
  writeAtomic(paths.versionsLock, text);
  return true;
}

// OpenRouter's lock is models.lock, as before. Every other kind has its own under models.locks, so a lock of one kind
// never stands for another.
export function readModelsLock(paths, kind = 'openrouter') {
  const models = readVersionsLock(paths)?.models;
  if (kind === 'openrouter') return models?.lock ?? null;
  if (kind !== 'anthropic') return null;
  return models?.locks?.[kind] ?? null;
}

// The hand-entered price book of a kind whose API returns no price: models.priceBooks.<kind>, or null. The Search API's
// book sits beside the chat kinds', under its search provider's name.
export function readPriceBook(paths, kind) {
  if (kind !== 'anthropic' && kind !== SEARCH_PERPLEXITY && kind !== SEARCH_INLINE) return null;
  return readVersionsLock(paths)?.models?.priceBooks?.[kind] ?? null;
}

// A search provider's lock: { id, price }, or null. Each provider has its own (models.locks.search for Sonar,
// models.locks.searchPerplexity for the Search API), so one never stands for the other. It is not a chat kind's lock
// either; readModelsLock never returns it. A name that is no search provider has none.
export function readSearchLock(paths, provider = SEARCH_SONAR) {
  if (!Object.hasOwn(SEARCH_LOCK_KEYS, provider)) return null;
  return readVersionsLock(paths)?.models?.locks?.[SEARCH_LOCK_KEYS[provider]] ?? null;
}

// What a search provider is called in the lock and in the model-change history: its model, or with no model its lock id.
export const searchModelName = (provider) => SEARCH_MODEL[provider] ?? SEARCH_LOCK_ID[provider] ?? null;

// Records `clo search lock`. Only that provider's lock changes: the lock is a price, not a model change. Turning
// search on is the model change, and its command records that in the history.
export function writeSearchLock(ctx, lock, provider = SEARCH_SONAR) {
  if (!Object.hasOwn(SEARCH_LOCK_KEYS, provider)) throw new CliError(`没有这种搜索接口：${provider}`);
  const file = readVersionsLock(ctx.paths) ?? {};
  file.models = { ...file.models, locks: { ...file.models?.locks, [SEARCH_LOCK_KEYS[provider]]: lock } };
  writeAtomic(ctx.paths.versionsLock, `${JSON.stringify(file, null, 2)}\n`);
}

// Records `clo search enable` and `clo search disable` in the model-change history: turning search on adds a model and a
// recipient (protocol section 4.2), so it is a model change; turning it off is recorded too, so the history says when
// search was on. state: on, off, or switch when one provider replaces another without a disable in between. The chat
// locks are left as they are.
export function recordSearchChange(ctx, { state, model, qqPlatformNotified = false }) {
  const file = readVersionsLock(ctx.paths) ?? {};
  const history = file.models?.changes ?? [];
  history.push({ at: new Date(ctx.now()).toISOString(), kind: 'search', model, state, qqPlatformNotified });
  file.models = { ...file.models, changes: history };
  writeAtomic(ctx.paths.versionsLock, `${JSON.stringify(file, null, 2)}\n`);
}

// Records what `clo model` resolved. Other fields of the file stay as they are. An OpenRouter write leaves
// models.locks and models.priceBooks alone; an Anthropic write touches only models.locks.anthropic and the history.
export function writeModelsLock(ctx, lock, { qqPlatformNotified = false, changed = false, kind = 'openrouter' } = {}) {
  const file = readVersionsLock(ctx.paths) ?? {};
  const history = file.models?.changes ?? [];
  if (kind !== 'openrouter') {
    if (kind !== 'anthropic') throw new CliError(`没有这种接口：${kind}`);
    if (changed) history.push({ at: new Date(ctx.now()).toISOString(), kind, primary: lock.primary.id, decision: lock.decision.id, qqPlatformNotified });
    file.models = { ...file.models, locks: { ...file.models?.locks, [kind]: lock }, changes: history };
    writeAtomic(ctx.paths.versionsLock, `${JSON.stringify(file, null, 2)}
`);
    return;
  }
  if (changed) history.push({ at: new Date(ctx.now()).toISOString(), primary: lock.primary.id, decision: lock.decision.id, qqPlatformNotified });
  file.models = {
    ...file.models,
    primarySelector: lock.primary.selector,
    primaryResolved: lock.primary.id,
    decision: lock.decision.id,
    lock,
    changes: history,
  };
  writeAtomic(ctx.paths.versionsLock, `${JSON.stringify(file, null, 2)}\n`);
}

// The providers entry of a kind, active or not: validation allows at most one per kind. entryName picks one by name.
function entryOf(cfg, kind, entryName) {
  const providers = cfg?.providers;
  if (providers === null || typeof providers !== 'object') return null;
  if (entryName !== undefined) return Object.hasOwn(providers, entryName) && providers[entryName]?.kind === kind ? providers[entryName] : null;
  return Object.values(providers).find((e) => e?.kind === kind) ?? null;
}

// A lock only counts for the models the config names now. OpenRouter's names come from claudeModel and decisionModel;
// Anthropic's from the models of the Anthropic entry, with the id as the selector, whether or not that entry is the
// active one: a lock is made before `clo provider use` switches to it. kind is the kind the lock was read for.
export function lockMatches(cfg, lock, kind = 'openrouter', { entryName } = {}) {
  if (!(lock?.primary?.id && lock?.decision?.id)) return false;
  if (kind === 'openrouter') return lock.primary.selector === cfg.claudeModel.id && lock.decision.id === cfg.decisionModel.id;
  if (kind !== 'anthropic') return false;
  const entry = entryOf(cfg, kind, entryName);
  if (!entry) return false;
  return lock.primary.id === entry.models?.primary && lock.primary.selector === lock.primary.id && lock.decision.id === entry.models?.decision;
}

export function usableLock(cfg, lock, kind = 'openrouter', opts) {
  return lockMatches(cfg, lock, kind, opts) ? lock : null;
}

// A lock whose long-prompt rates begin below what one call may send cannot be held right (lockFitProblems).
function assertLockFits(cfg, lock) {
  const fit = lockFitProblems(cfg, lock);
  if (fit.length) {
    throw new CliError(`锁定的价格在提示超过 ${fit.map((p) => p.aboveTokens).join('、')} token 时按长提示价计费，预留算不准。把 claudeModel 的 contextTokens 调到不超过这个值，或换一个模型。`);
  }
}

// Of the rendered persona files only the system prompt is used.
function renderWith(ctx, cfg, lock, env) {
  const searchLock = searchOnInConfig(cfg) ? readSearchLock(ctx.paths, searchProviderOf(cfg)) : null;
  const effective = buildEffective(cfg, { paths: ctx.paths, modelsLock: lock, searchLock, env, now: ctx.now });
  const workspace = renderWorkspace(ctx.paths.repoRoot, effective);
  return { effective, workspace };
}

// The D3 set (d3Records.js) cfg sends to: the recipients of what it would render. lock is a models lock of lockKind
// about to be written; for another kind, or when absent, the active kind's lock on disk is used. Null when the models
// are not settled: no lock of the active kind, or one that does not match the models config.json names (on Anthropic
// too, where the ids are in config.json and render without a lock), or the config does not render.
export function d3SetOfConfig(ctx, cfg, { lock, lockKind = 'openrouter' } = {}) {
  try {
    const kind = activeKindOf(cfg);
    const active = lock !== undefined && lockKind === kind ? lock : readModelsLock(ctx.paths, kind);
    const usable = usableLock(cfg, active, kind);
    if (!usable) return null;
    const searchLock = searchOnInConfig(cfg) ? readSearchLock(ctx.paths, searchProviderOf(cfg)) : null;
    const effective = buildEffective(cfg, { paths: ctx.paths, modelsLock: usable, searchLock, env: ctx.env, now: ctx.now });
    return d3SetOfEffective(effective);
  } catch {
    return null;
  }
}

// The D3 set of a rendered effective config, or null when its models are not settled: both models are priced only from
// a lock that matches them (config.js modelsOf), so an unpriced model was rendered without one.
export function d3SetOfEffective(effective) {
  const m = effective?.models;
  if (!(m?.primary?.price && m?.decision?.price)) return null;
  return d3SetOf(recipientsOf(effective));
}

// The hold of one required reply, in micros, exactly as the ledger computes
// it. Null when it cannot be priced yet. holdMicros reads only the effective config, so no database is opened for it.
export function requiredHoldMicros(effective) {
  try {
    const ledger = createLedger({ store: { q: null }, getEffective: () => effective, fetch: null, getKey: () => null, setTimer: () => null, clearTimer: () => {} });
    return ledger.holdMicros('reply_required');
  } catch {
    return null;
  }
}

// The sets D3 is read against (d3Records.js): applied, the set of the file last applied (null when none or not
// settled); current, what cfg renders with the locks on disk; legacyHome, the set a single acks.d3 from before the
// records applied to: the one of those two that is settled, and only when they do not disagree.
export function d3SetsOf(ctx, cfg) {
  const applied = d3SetOfEffective(readEffective(ctx));
  const current = d3SetOfConfig(ctx, cfg);
  const legacyHome = applied && current ? (sameD3Set(applied, current) ? current : null) : (applied ?? current);
  return { applied, current, legacyHome };
}

// cfg with acks.d3 made the record of the set in use (d3Records.js d3Settle, with no change of the set): a single
// acks.d3 from before the records is filed (or dropped), a stray text is dropped. Written back when acks changed; the
// lines say what happened. Returns { cfg, set, lines }.
export function settleD3Config(ctx, cfg, { write = true } = {}) {
  const { current, legacyHome } = d3SetsOf(ctx, cfg);
  const r = d3Settle(cfg.acks ?? {}, { from: current, to: current, legacyHome, at: new Date(ctx.now()).toISOString() });
  const touched = Boolean(cfg.acks) && JSON.stringify(r.acks) !== JSON.stringify(cfg.acks);
  const next = touched ? { ...cfg, acks: r.acks } : cfg;
  if (touched && write) writeConfig(ctx, next);
  return { cfg: next, set: current, lines: touched ? d3SettleLines(r, { to: current }) : [] };
}

// The whole output of a render, with nothing written.
// The model lock the config runs on is the active kind's.
export function renderAll(ctx, cfg, env = ctx.env) {
  const kind = activeKindOf(cfg);
  return renderWith(ctx, cfg, usableLock(cfg, readModelsLock(ctx.paths, kind), kind), env);
}

function writeIfChanged(path, text) {
  try {
    if (readFileSync(path, 'utf8') === text) return false;
  } catch {
    // Missing: write it.
  }
  writeAtomic(path, text);
  return true;
}

export function readEffective(ctx) {
  return createEffectiveReader(ctx.paths.effectiveJson)();
}

// The effective file with the Anthropic prices the price fetcher kept in clo.db laid over the locked ones, as the bot
// counts with them (prices.js). Reading never creates clo.db; without it, or on another kind, the file as written.
export function readPricedEffective(ctx) {
  const eff = readEffective(ctx);
  if (!eff || providerOfEffective(eff)?.kind !== 'anthropic' || !existsSync(ctx.paths.db)) return eff;
  try {
    return withStore(ctx, (store) => effectivePrices(eff, readFetchedRow(store.getControl(PRICE_FETCHED_KEY))));
  } catch {
    return eff;
  }
}

// The provider the install runs on, as providerRecord gives it: the control `clo provider use` writes; without one (no
// switch was ever made through it) the provider the effective file names; without that file, the implicit OpenRouter.
// Reading never creates clo.db.
export function runningProviderRecord(ctx) {
  if (existsSync(ctx.paths.db)) {
    const recorded = withStore(ctx, (store) => store.getControl(ACTIVE_PROVIDER_CONTROL));
    if (recorded !== null) return recorded;
  }
  const eff = readEffective(ctx);
  return providerRecord((eff && providerOfEffective(eff)) || providerOfConfig({}));
}

// Decision D8: a change of provider is a model change under protocol §4.2 and a change of who receives the text, so it
// goes through `clo provider use` alone, which asks for the attestation, clears each group's noticeGiven and moves D3 to the new set's record,
// and resets what the old kind left. activeProvider and acks.provider both sit in config.json, so a hand edit of the
// two would otherwise pass validation, in dry-run and in live alike. providerSwitch is set only by that command, before
// it records the new provider.
function assertProviderUnchanged(ctx, cfg) {
  const next = providerRecord(providerOfConfig(cfg));
  const running = runningProviderRecord(ctx);
  if (next === running) return;
  const [kind, name] = running.split(':');
  throw new CliError(`config.json 里在用的模型接口（${next}）不是现在运行的这个（${running}）。换接口只能用 clo provider use：它会要求 --qq-platform-notified（启用 QQ 时），清除每个群的“已告知”，D3 换成新的接收方组合的记录（没有就要重新记录）。先把 config.json 的 activeProvider 和 acks.provider 改回 ${name}（${kind}），再 clo provider use <名称> --confirm。`);
}

// The search provider the install runs with: the control `clo search enable` and `clo search disable` write; without
// one, what the effective file names; without that file, off. Reading never creates clo.db.
export function runningSearchRecord(ctx) {
  if (existsSync(ctx.paths.db)) {
    const recorded = withStore(ctx, (store) => store.getControl(SEARCH_ENABLED_CONTROL));
    if (recorded !== null) return recorded;
  }
  return searchOfEffective(readEffective(ctx))?.provider ?? SEARCH_OFF;
}

// Decision D7: turning search on is a model change, and so is moving it to another search provider, so both go through
// `clo search enable` alone, which asks for the attestation and clears each group's noticeGiven and moves D3 to the new set's record.
// searchProvider and acks.search both sit in config.json, so a hand edit of the two would otherwise pass validation. Turning it off goes through `clo search disable`, which
// keeps the record right, so a later hand edit back on cannot pass as the state already recorded. searchSwitch is set
// only by those two commands, before they record the new state.
function assertSearchUnchanged(ctx, cfg) {
  const next = searchProviderOf(cfg);
  const running = runningSearchRecord(ctx);
  if (next === running) return;
  const turnOn = next !== SEARCH_OFF;
  if (turnOn && Object.hasOwn(SEARCH_CAPS, running)) {
    throw new CliError(`config.json 的搜索接口（${next}）不是这套安装记录的这个（${running}）。换搜索接口算一次模型变更，只能用 clo search enable --provider <接口> --confirm。先把 searchProvider 改回 ${running}。`);
  }
  throw new CliError(turnOn
    ? `config.json 打开了搜索（${next}），但这套安装没有用 clo search enable 打开过。打开搜索算一次模型变更，只能用 clo search enable --confirm：它会要求 --qq-platform-notified（启用 QQ 时），清除每个群的“已告知”，D3 换成新的接收方组合的记录（没有就要重新记录）。先把 config.json 的 searchProvider 改回 ${running}。`
    : `config.json 关掉了搜索，但这套安装记录的是打开（${running}）。关搜索直接运行 clo search disable，它会同时更新记录。`);
}

// Everything that can refuse this config, with nothing written and the render as the result. A command runs it before
// it writes config.json, so a refusal cannot leave a config that the running effective file does not match.
// Only `clo mode live` may turn a dry-run install live. Hand-editing config.json cannot do it. The one recorded
// exception is clo upgrade, which puts back the live mode the install had before the upgrade, and only through the same
// check list (tryEnterLive in clo.mjs; DECISIONS.md, 用户定的（2026-12-11，clo upgrade）).
// lock is a model lock a change is about to record, of kind lockKind; the active kind's lock is what the config runs
// on. A lock passed for a kind that is not active must still match its own models, and the render uses the active one.
export function assertApplicable(ctx, cfg, { allowLive = false, lock, lockKind = 'openrouter', providerSwitch = false, searchSwitch = false } = {}) {
  assertValid(ctx, cfg);
  if (!providerSwitch) assertProviderUnchanged(ctx, cfg);
  if (!searchSwitch) assertSearchUnchanged(ctx, cfg);
  const kind = activeKindOf(cfg);
  if (lock !== undefined && lockKind !== kind && lock && !lockMatches(cfg, lock, lockKind)) {
    throw new CliError('config.json 里的模型与要锁定的模型不一致。');
  }
  if (lock) assertLockFits(cfg, lock);
  const active = lock !== undefined && lockKind === kind ? lock : readModelsLock(ctx.paths, kind);
  if (cfg.mode === 'live' && !allowLive && readEffective(ctx)?.mode !== 'live') {
    throw new CliError('config.json 写着 live，但当前不是 live。live 只能由 clo mode live 开启，它会先检查所有前置条件。');
  }
  if (cfg.mode === 'live' && !active) {
    throw new CliError(kind === 'openrouter'
      ? 'live 下没有锁定的模型，不能生成运行配置。先 clo mode dry-run，再 clo model refresh。'
      : 'live 下没有锁定当前接口的模型价格，不能生成运行配置。先 clo mode dry-run，再锁定这个接口的模型价格。');
  }
  if (active && !lockMatches(cfg, active, kind)) {
    throw new CliError(kind === 'openrouter'
      ? 'config.json 里的模型与锁定的模型不一致。先运行 clo model refresh（启用 QQ 时要加 --qq-platform-notified），不会悄悄换模型。'
      : 'config.json 里当前接口的模型与锁定的不一致。先重新锁定这个接口的模型价格（启用 QQ 时要加 --qq-platform-notified），不会悄悄换模型。');
  }
  if (active) assertLockFits(cfg, active);
  if (cfg.mode === 'live' && !allowLive) {
    // A group added by hand while live would be read before anyone there has been told. After the lock checks, so a
    // missing or mismatched lock is named as such; D3 then counts only as the record of the set this render sends to.
    const d3Set = d3SetOfConfig(ctx, cfg, { lock, lockKind });
    // A single acks.d3 from before the records counts by the same rule status, doctor and d3 list use (d3SetsOf).
    const applied = d3SetOfEffective(readEffective(ctx));
    const legacyHome = applied && d3Set ? (sameD3Set(applied, d3Set) ? d3Set : null) : (applied ?? d3Set);
    const problems = liveConfigProblems(cfg, { d3Set, legacyHome });
    if (problems.length) {
      throw new CliError(`live 下这份 config.json 不满足前置条件（${problems.join('、')}）。先 clo mode dry-run，改好后再 clo mode live，它会重新检查。`);
    }
  }
  return renderWith(ctx, cfg, usableLock(cfg, active, kind), ctx.env);
}

// Stops replies and spending on its own, before config.json is even read: the bot reads this file for each event.
// Returns true when it changed the mode. A file that is missing or unreadable is not live to any reader, so it stays.
export function forceEffectiveDryRun(ctx) {
  let effective;
  try {
    effective = JSON.parse(readFileSync(ctx.paths.effectiveJson, 'utf8'));
  } catch {
    return false;
  }
  if (effective?.mode !== 'live') return false;
  try {
    writeAtomic(ctx.paths.effectiveJson, `${JSON.stringify({ ...effective, mode: 'dry-run' }, null, 2)}\n`);
  } catch (e) {
    throw new CliError(`没能切到 dry-run，生效配置还是 live，可洛还会回复：写不了 effective.json（${e.code ?? '未知错误'}）。可以用 clo pause --all 先暂停，或 clo stop 停止。`);
  }
  return true;
}

// What a build that still ran the OpenClaw Gateway left under .runtime, named only where it exists (DECISIONS.md,
// 用户定的（2026-12-12，现在删除 OpenClaw）, R4). Nothing in this build deletes any of it: the host had no cleanup
// interface, and its session store is an upstream database. .runtime/home/ is also the bot's HOME, which the bot
// leaves empty, so it is named only when something is in it. gateway.token stays in secretFiles for its mode.
export function openclawLeftovers(paths) {
  const items = [];
  const has = (...p) => existsSync(join(paths.runtime, ...p));
  // '.runtime' in the plain layout, as before; the runtime folder's place under ~ in the xdg layout.
  const rt = paths.layoutKind === LAYOUT_XDG ? shownPath(paths, paths.runtime) : '.runtime';
  if (has('state')) items.push(`${rt}/state/`);
  try {
    if (readdirSync(paths.home).length) items.push(`${rt}/home/`);
  } catch {
    // No folder, nothing left in it.
  }
  for (const d of ['workspace', 'pkg']) if (has(d)) items.push(`${rt}/${d}/`);
  if (has('logs', 'host')) items.push(`${rt}/logs/host/`);
  if (existsSync(join(paths.cloDir, 'gateway.token'))) items.push(`${rt}/clo/gateway.token`);
  try {
    if (readdirSync(join(paths.runtime, 'temp')).some((n) => n.startsWith('oc-br-'))) items.push(`${rt}/temp/oc-br-*`);
  } catch {
    // No temp folder.
  }
  return items;
}

// The words doctor and clo move export use for those items.
export const OPENCLAW_LEFTOVER_NOTE = '以前的 OpenClaw 运行时留下的，.runtime/state/ 里的会话库可能有被派发回合的正文和思考文字；程序不会删，确认没有 Gateway 在跑之后可以自己删';

// Off Windows only. Files that hold a secret or the ledger's raw IDs: doctor fails while group or others can reach
// them. .env is the user's; the rest are the project's, and apply narrows them.
export function secretFiles(paths) {
  return [paths.envFile, join(paths.cloDir, 'gateway.token'), paths.db, `${paths.db}-wal`, `${paths.db}-shm`, `${paths.db}-journal`, backupFileOf(paths.db)];
}

// Off Windows only. Files and folders that may hold an ID, a hash salt or log lines: doctor warns. config.json is
// the user's; everything under the runtime folder is the project's, and apply narrows it.
export function privateFiles(paths) {
  return [paths.configJson, localRulesFileOf(paths), paths.runtime, paths.cloDir, paths.logsDir, paths.legacyStateDir, paths.effectiveJson, paths.eventLog, paths.gatewayLog, `${paths.gatewayLog}.1`, join(paths.runtime, 'q0-salt'), join(paths.runtime, 'q0b-dm-target')];
}

export function apply(ctx, cfg, { allowLive = false } = {}) {
  const { paths } = ctx;
  // Before anything reads a lock: in the xdg layout the install's own versions.lock.json starts as the release's.
  if (ensureInstallLock(ctx)) ctx.out(`已从在用的版本复制出 ${shownPath(paths, paths.versionsLock)}（模型和搜索的锁定以后记在这里）。`);
  const { effective, workspace } = assertApplicable(ctx, cfg, { allowLive });
  // The owner's rules file: disables an earlier build wrote into the shipped file are copied into it once, and a file
  // that cannot be used stops here, before a start, with the same sentence the bot would fail on.
  adoptLegacyDisables(ctx, effective.contentPolicy);
  readLocalRules(ctx, effective.contentPolicy);
  const dirs = [paths.home, paths.cloDir, paths.logsDir, paths.gatewayCwd, dirname(paths.pidFile), join(paths.runtime, 'temp')];
  if (IS_WINDOWS) {
    for (const d of dirs) {
      mkdirSync(d, { recursive: true });
    }
  } else {
    ensurePrivateDirs(paths.runtime, dirs);
    // What an earlier build left 0644 under the runtime folder. .env and config.json are the user's and left alone.
    for (const f of [...secretFiles(paths), ...privateFiles(paths)]) {
      if (f !== paths.envFile && f !== paths.configJson) tryNarrowMode(f);
    }
  }
  // The bot reads only the system prompt and effective.json. Whatever an older build left in .runtime (state,
  // workspace, openclaw.json) is never written or removed here.
  writeIfChanged(paths.systemPromptFile, workspace.systemPrompt);
  writeAtomic(paths.effectiveJson, `${JSON.stringify(effective, null, 2)}\n`);
  ctx.log('cli_apply', { state: effective.mode, count: 0, kind: runtimeOf(effective) });
  return { effective, workspace };
}

export function withStore(ctx, fn) {
  const store = openStore(ctx.paths.db, { now: ctx.now });
  try {
    return fn(store);
  } finally {
    store.close();
  }
}

export async function withStoreAsync(ctx, fn) {
  const store = openStore(ctx.paths.db, { now: ctx.now });
  try {
    return await fn(store);
  } finally {
    store.close();
  }
}

// Whether a /clo notice the bot sent still covers this group under the effective file given. A failed read is false.
export function botNoticeCovers(store, effective, groupId) {
  if (!effective) return false;
  try {
    return noticeCovers(store.noticeOf(store.key(groupId)), noticeVariantOf(effective, groupId));
  } catch {
    return false;
  }
}

// The notice texts the effective file names, as the exit reads them, or null when there is no file or it fails its checks.
export function readNoticeLines(effective) {
  try {
    const file = effective?.contentPolicy?.noticeFile;
    return typeof file === 'string' && file ? loadNoticeLines(file) : null;
  } catch {
    return null;
  }
}

// How a group counts as told now, and how the text it was told compares with the text in force. Pure.
// group: its entry in config.json; record: its /clo notice record (store.noticeOf) or null; variant: noticeVariantOf for
// the effective file; lines: readNoticeLines, or null.
// -> { told, by, text, stamped, stamp, at }
//    by: 'owner' (the owner's own mark, clo group notice-done), 'bot' (a /clo notice that still covers the group), null.
//    text: 'own_words' (told by the owner: the program never saw the words), or for a /clo notice 'same', 'changed' or
//          'unknown' (notice.js noticeTextState); null when not told.
//          'same' and 'changed' are about the text of the variant the group was told (its providers, its pictures
//          sentence, its models), which is not always the variant a notice sent now would have: search or pictures
//          turned off since leave the group told, and its text 'same' while the lines have not changed.
//    stamped: the record holds a stamp of what was sent (so 'unknown' then means it cannot be compared now, not that
//             nothing was recorded); stamp: that stamp, or null. at: when the /clo notice was recorded, or null.
// The owner's mark comes first, as in the gate. Nothing here changes whether a group is told: the text state is only
// something to show (decision of 2026-12-24: a changed text reminds, it never clears "told").
export function noticeToldOf(group, record, variant, lines) {
  if (group?.noticeGiven === true) return { told: true, by: 'owner', text: 'own_words', stamped: false, stamp: null, at: null };
  let covers = false;
  try {
    covers = noticeCovers(record, variant);
  } catch {
    covers = false;
  }
  if (!covers) return { told: false, by: null, text: null, stamped: false, stamp: null, at: null };
  let text = 'unknown';
  try {
    if (lines) text = noticeTextState(record, lines);
  } catch {
    text = 'unknown';
  }
  const stamp = typeof record.text === 'string' ? record.text : null;
  return { told: true, by: 'bot', text, stamped: stamp !== null, stamp, at: Number.isFinite(record.at) ? record.at : null };
}

// The words after "已告知" for a told group (clo status, clo group list, clo group notice-show); null when not told.
export function toldWords(told, label) {
  if (!told?.told) return null;
  if (told.by === 'owner') return '是（你本人告知的，用的是你自己的话，程序不知道内容）';
  if (told.text === 'same') return '是（/clo notice，告知文字那之后没有改过）';
  if (told.text === 'changed') return `是（/clo notice；那之后告知文字改过，重不重发由你定。看现在的文字：clo group notice-show ${label}）`;
  if (told.stamped) return '是（/clo notice；现在的告知文字读不出来，那之后改没改过比不了）';
  return '是（/clo notice；当时发的文字没有记下来，记下来是这个版本才有的，那之后改没改过不知道）';
}

// Labels of the groups not yet told: no owner mark in config.json and no covering /clo notice.
export function untoldGroups(ctx, cfg) {
  const groups = Object.entries(cfg?.qq?.groups ?? {}).filter(([, g]) => g?.noticeGiven !== true);
  if (groups.length === 0) return [];
  const effective = readEffective(ctx);
  if (!existsSync(ctx.paths.db)) return groups.map(([, g]) => g.label);
  return withStore(ctx, (store) => groups.filter(([id]) => !botNoticeCovers(store, effective, id)).map(([, g]) => g.label));
}

// Clears what /clo notice recorded: one group (by raw id), or with null every group and the member list's salt. Nothing
// to do while clo.db does not exist yet.
export function clearBotNotices(ctx, groupId = null) {
  if (!existsSync(ctx.paths.db)) return { notices: 0, members: 0 };
  return withStore(ctx, (store) => store.clearNotices(groupId === null ? null : store.key(groupId)));
}

// Enough to recognise an ID, not enough to use it.
export function maskId(id) {
  if (typeof id !== 'string' || !id) return '(空)';
  if (id.length < 10) return '***';
  return `${id.slice(0, 4)}…${id.slice(-2)}`;
}

export function groupByLabel(cfg, label) {
  const groups = cfg.qq?.groups ?? {};
  for (const [id, g] of Object.entries(groups)) {
    if (g?.label === label) return { id, group: g };
  }
  throw new CliError(`没有叫“${label}”的群。用 clo group list 查看。`);
}

// clo group add and clo setup: a new group, closed by default. The caller writes and applies.
export function addGroupTo(cfg, label, id) {
  const qq = cfg.qq;
  if (Object.hasOwn(qq.groups, id)) throw new CliError('这个群 ID 已经加过了。');
  qq.groups[id] = { label, interject: false, nameMention: false, noticeGiven: false, displayNames: false };
  qq.allowedGroupIds.push(id);
}

// clo owner add and clo setup: one more owner of a group. Returns the group's owner list.
export function addOwnerTo(cfg, groupId, memberId) {
  cfg.qq.owner ??= { dm: [], groupMember: {} };
  cfg.qq.owner.groupMember ??= {};
  const list = cfg.qq.owner.groupMember[groupId] ?? [];
  if (!list.includes(memberId)) list.push(memberId);
  cfg.qq.owner.groupMember[groupId] = list;
  return list;
}

export function usd(micros) {
  return `$${(micros / 1e6).toFixed(4)}`;
}

export { ConfigError };
