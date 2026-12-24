// Read-only checks. A detail may name a key or a size; it never holds a secret or an ID.
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ignoredKeysIn, LAYOUT_XDG, providerOfConfig, runtimeOf, shownPath } from '../clo-plugin/lib/core/config.js';
import { checkSentinels, sha256Hex } from '../clo-plugin/lib/core/contentPolicy.js';
import { movedOutAt, movedOutMessage } from '../clo-plugin/lib/core/moved.js';
import { extractPolicySection } from '../clo-plugin/lib/core/render.js';
import { CHILD_KEY, MODEL_ID_RULES } from '../clo-plugin/lib/core/providers/registry.js';
import { modelRow } from '../clo-plugin/lib/core/providers/modelLines.js';
import { SEARCH_CHILD_KEY, SEARCH_KEY_TAG, SEARCH_SONAR, searchInline, searchOfEffective, searchOnInConfig, searchProviderOf } from '../clo-plugin/lib/core/providers/searchRegistry.js';
import { SCHEMA_VERSION } from '../clo-plugin/lib/core/store.js';
import { effectivePrices, PRICE_FETCHED_KEY, PRICE_LAST_KEY, readFetchedRow, readLastRun } from '../clo-plugin/lib/core/prices.js';
import { d3InForce } from '../clo-plugin/lib/core/d3Records.js';
import { d3SetsOf, isTestMode, launcherOf, lockMatches, releaseOwnedLock, OPENCLAW_LEFTOVER_NOTE, openclawLeftovers, privateFiles, readConfig, readModelsLock, readVersionsLock, renderAll, secretFiles } from './common.mjs';
import { duplicateLinesHint, ensureOwnEnvClean, forbiddenOwnArgs, modelKeyNames, oldLinesHint, ownArgs, ownEntry, ownEnvForCheck, parseEnvFile, privateNode, renamedEnvNames, requireSecrets } from './lifecycle.mjs';
import { localRulesReport } from './policy-rules.mjs';
import { configDriftCheck } from './config.mjs';
import { groupReachCheck, noticeTextCheck } from './journal.mjs';
import { layoutOf, NODE_ENGINES, nodeInEngines, SERVER_MARKER } from './layout.mjs';
import { IS_WINDOWS, sameBinary } from './platform.mjs';
import { ALERT_WEBHOOK_ENV, alertWebhookUrl, webhookUrlProblem } from './alerts.mjs';

const FORBIDDEN = ['@tencent-connect/openclaw-qqbot', '@openclaw/qqbot', '@agent-wechat/agent-wechat', '@tencent-weixin/openclaw-weixin'];
const FORBIDDEN_DIR = /qqbot|agent-wechat|openclaw-weixin/i;
export const CLOUD_DIR = /(^|[\\/])(OneDrive[^\\/]*|Dropbox|Google Drive|GoogleDrive|iCloud ?Drive|iCloudDrive|Box Sync|坚果云|Nutstore|百度网盘同步盘|BaiduSyncdisk|腾讯微云|WeDrive)([\\/]|$)/i;
const GITIGNORED = ['.env', 'config.json', '.runtime/'];
const PROXY_KEY = /proxy/i;
// A server or a listening socket in the bot's own files. The bot only connects out.
const LISTEN_CALL = /\bcreateServer\s*\(|\.listen\s*\(/;

export const CONFIG_LEVEL = 'config';
export const FULL_LEVEL = 'full';

// True when file resolves to a path strictly inside dir. Windows paths compare without case, like the other checks.
export function insideDir(dir, file, { caseless = IS_WINDOWS } = {}) {
  if (typeof file !== 'string' || !isAbsolute(file)) return false;
  const fold = (p) => (caseless ? resolve(p).toLowerCase() : resolve(p));
  const rel = relative(fold(dir), fold(file));
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

function installedVersion(root, name) {
  return readJson(join(root, 'node_modules', ...name.split('/'), 'package.json')).version;
}

function lockedIntegrity(lockFile, name) {
  return readJson(lockFile).packages?.[`node_modules/${name}`]?.integrity ?? null;
}

export function runDoctor(ctx, { level = FULL_LEVEL, packageRoots = null } = {}) {
  const { paths, env } = ctx;
  const checks = [];
  const add = (id, ok, detail = '', severity = 'error') => checks.push({ id, ok: Boolean(ok), severity, detail });
  const attempt = (id, fn, severity = 'error') => {
    try {
      const r = fn();
      if (typeof r === 'string') add(id, false, r, severity);
      else add(id, r === true || r?.ok === true, r?.detail ?? '', severity);
    } catch (e) {
      add(id, false, `检查出错：${e.exitCode ? e.message : (e.code ?? e.constructor.name)}`, severity);
    }
  };

  let cfg = null;
  let fresh = null;
  attempt('config_valid', () => {
    cfg = readConfig(ctx);
    fresh = renderAll(ctx, cfg);
    return true;
  });
  // What the next start runs: the own runtime, the only one. An unreadable config already fails config_valid.
  const runtime = runtimeOf(cfg);
  // The server layout runs on the system Node and ships no CLAUDE.md, tests or .gitignore.
  const server = layoutOf(paths.repoRoot, env) === 'server';
  const xdg = paths.layoutKind === LAYOUT_XDG;
  // The model API provider config.json runs on. Without a readable config it is the implicit OpenRouter entry.
  const provider = cfg ? providerOfConfig(cfg) : providerOfConfig({});
  const kind = provider?.kind ?? null;

  // A second consumer of the AppID: Tencent's and the WeChat plugins, in the project's packages and in what an older
  // build's OpenClaw host (removed) may have left under .runtime (its package folder and its extension folders).
  attempt('forbidden_plugins', () => {
    const roots = packageRoots ?? (server ? [paths.repoRoot] : [paths.repoRoot, join(paths.repoRoot, '.runtime', 'pkg')]);
    const found = FORBIDDEN.filter((n) => roots.some((r) => existsSync(join(r, 'node_modules', ...n.split('/')))));
    for (const dir of [join(paths.legacyStateDir, 'extensions'), join(paths.home, '.openclaw', 'extensions')]) {
      if (existsSync(dir)) found.push(...readdirSync(dir).filter((n) => FORBIDDEN_DIR.test(n)));
    }
    return found.length ? `发现第二个消费者：${found.join('、')}` : true;
  });

  attempt('lock_versions', () => {
    const lock = readVersionsLock(paths);
    if (!lock) return '没有 versions.lock.json';
    const repoLock = join(paths.repoRoot, 'package-lock.json');
    const sdkRoot = packageRoots?.[0] ?? paths.repoRoot;
    const bad = [];
    // The server runs on the system Node within the engines range, not on the locked private one.
    if (server ? !nodeInEngines(process.versions.node) : process.versions.node !== lock.node?.version) bad.push('node');
    // The bot runs on the locked Node and the SDK only.
    const packages = [['@tencent-connect/qqbot-nodejs', sdkRoot, repoLock]];
    for (const [name, root, file] of packages) {
      const want = lock.npm?.[name];
      if (!want || installedVersion(root, name) !== want.version || lockedIntegrity(file, name) !== want.integrity) bad.push(name);
    }
    return bad.length ? `与锁定版本不符：${bad.join('、')}` : true;
  });

  if (server) attempt('node_engines', () => nodeInEngines(process.versions.node) || `Node ${process.versions.node} 不在 ${NODE_ENGINES} 之内`);
  else attempt('private_node', () => {
    // Off Windows paths are case-sensitive and the running binary's path is already resolved, so real paths are compared.
    if (!IS_WINDOWS) return sameBinary(privateNode(paths), process.execPath) || '没有用项目私有 Node 运行';
    const want = resolve(privateNode(paths)).toLowerCase();
    return resolve(process.execPath).toLowerCase() === want || '没有用项目私有 Node 运行';
  });

  // The bot sends this file as the system block, so it is checked whole and by its markers.
  attempt('system_prompt', () => {
    if (!fresh) return '没有配置';
    const prompt = readFileSync(paths.systemPromptFile, 'utf8');
    if (prompt !== fresh.workspace.systemPrompt) return 'system-prompt.md 与渲染结果不一致，运行 clo apply';
    const section = extractPolicySection(prompt, fresh.effective.contentPolicy.version);
    if (section === null || sha256Hex(section) !== sha256Hex(readFileSync(fresh.effective.contentPolicy.policyFile))) return 'system-prompt.md 的策略段与 CONTENT-POLICY.md 不一致';
    const s = checkSentinels(prompt, fresh.effective.contentPolicy.version);
    return s.ok || `system-prompt.md 的策略标记：${s.reason}`;
  });
  // The owner's rules file: one that cannot be used fails (the bot would not start); leftovers are a reminder.
  if (fresh) {
    const rep = localRulesReport(ctx, fresh.effective.contentPolicy);
    if (!rep.ok) add('local_rules', false, rep.detail);
    else add('local_rules', !rep.warn, rep.warn ? `${rep.detail}；${rep.warn}` : rep.detail, 'warn');
  }
  // Not shipped in a release; the repository checks it.
  if (!server) attempt('claude_md_baseline', () => {
    const bytes = readFileSync(join(paths.repoRoot, 'CLAUDE.md'));
    const start = bytes.indexOf(Buffer.from('### 7.1 '));
    const end = bytes.indexOf(Buffer.from('### 7.6 '));
    if (start < 0 || end < start) return 'CLAUDE.md 没有 §7.1 到 §7.6 的标题';
    const want = readFileSync(join(paths.repoRoot, 'tests', 'fixtures', 'claude-md-7x.sha256'), 'utf8').trim();
    return createHash('sha256').update(bytes.subarray(start, end)).digest('hex') === want || 'CLAUDE.md §7.1–7.5 与基线不一致';
  });
  attempt('effective_mode', () => {
    if (!cfg) return '没有配置';
    const e = readJson(paths.effectiveJson);
    return e.mode === cfg.mode || 'effective.json 的 mode 与 config.json 不一致，运行 clo apply';
  });
  attempt('effective_runtime', () => {
    if (!cfg) return '没有配置';
    return runtimeOf(readJson(paths.effectiveJson)) === runtime || 'effective.json 的 runtime 与 config.json 不一致，运行 clo apply';
  });
  attempt('db_version', () => {
    if (!existsSync(paths.db)) return { ok: true, detail: '数据库还没创建，首次启动时创建' };
    const db = new DatabaseSync(paths.db, { readOnly: true });
    try {
      return db.prepare('PRAGMA user_version').get().user_version === SCHEMA_VERSION || 'clo.db 的 schema 版本不符';
    } finally {
      db.close();
    }
  });
  attempt('dm_closed', () => {
    if (!cfg) return '没有配置';
    return (Array.isArray(cfg.qq?.allowedDmUserIds) && cfg.qq.allowedDmUserIds.length === 0) || 'allowedDmUserIds 必须为空';
  });
  // On or off, the bot's env and effective.json agree with config.json: the search Key's name is there exactly when
  // search is on, with the name of the search provider it belongs to beside it, and the effective file names that
  // same provider.
  attempt('search_config', () => {
    if (!cfg) return '没有配置';
    const on = searchOnInConfig(cfg);
    const provider = searchProviderOf(cfg);
    const child = ownEnvForCheck(paths, env, { kind: kind ?? 'openrouter', search: provider });
    const has = Object.hasOwn(child, SEARCH_CHILD_KEY);
    // The inline search has no Key of its own: the bot's environment carries none for it.
    const keyed = on && !searchInline(provider);
    if (keyed && !has) return `搜索打开了，可洛进程的环境里却没有 ${SEARCH_CHILD_KEY} 这个名字，搜索 Key 传不过去`;
    if (!keyed && (has || Object.hasOwn(child, SEARCH_KEY_TAG))) return `${on ? `搜索接口 ${provider} 不用单独的 Key` : '搜索没有打开'}，可洛进程的环境里却有 ${SEARCH_CHILD_KEY} 或 ${SEARCH_KEY_TAG}`;
    if (keyed && child[SEARCH_KEY_TAG] !== provider) return `可洛进程环境里的 ${SEARCH_KEY_TAG} 不是 config.json 的搜索接口（${provider}），搜索 Key 不会被使用`;
    const search = searchOfEffective(readJson(paths.effectiveJson));
    if ((search !== null) !== on) return 'effective.json 的搜索设置与 config.json 不一致，运行 clo apply';
    if (on && search.provider !== provider) return 'effective.json 的搜索接口与 config.json 不一致，运行 clo apply';
    // Not a failure: with no locked price the ledger holds nothing for search, so nothing is searched.
    const unpriced = on && !search.price ? `，价格还没锁定，不会搜索（clo search lock${provider === SEARCH_SONAR ? '' : ` --provider ${provider}`}）` : '';
    return { ok: true, detail: on ? `搜索打开（${searchProviderOf(cfg)}）${unpriced}` : '搜索关闭' };
  });
  // A reminder at both levels, never a failure: values config.json still has from an older template where the
  // default is now another one (config.mjs CONFIG_DRIFT). Nothing is rewritten.
  attempt('config_drift', () => configDriftCheck(cfg), 'warn');
  attempt('bot_env', () => {
    if (!kind) return '没有能用的模型接口，不知道该给可洛进程哪个 Key';
    const child = ownEnvForCheck(paths, env, { kind, search: cfg ? searchProviderOf(cfg) : false });
    const bad = [...ensureOwnEnvClean(child), ...Object.keys(child).filter((k) => k.startsWith('OPENCLAW_'))];
    if (bad.length) return `可洛进程的环境含有不该有的变量：${bad.join('、')}`;
    // Exactly one model Key, the one of the kind it runs on.
    const names = modelKeyNames(child);
    if (!names.includes(CHILD_KEY[kind])) return `可洛进程的环境里没有 ${CHILD_KEY[kind]} 这个名字，Key 传不过去`;
    if (names.length !== 1) return `可洛进程的环境里有不止一个模型 Key 的名字：${names.join('、')}`;
    return child.CLO_EFFECTIVE_PATH === paths.effectiveJson || '可洛进程的环境里 CLO_EFFECTIVE_PATH 不是这份 effective.json';
  });
  attempt('bot_entry', () => existsSync(ownEntry(paths, env)) || '没有 src/bot/main.mjs，可洛进程没有入口');
  // Static, so it can run before start: no listening flag on the command line, no server call in the bot's files.
  attempt('bot_no_listen', () => {
    const bad = forbiddenOwnArgs(ownArgs(paths, env));
    if (bad.length) return `启动参数含有会监听或走代理的选项：${bad.join('、')}`;
    const dir = dirname(ownEntry(paths, env));
    if (!existsSync(dir)) return '没有 src/bot/main.mjs，可洛进程没有入口';
    const listening = readdirSync(dir).filter((n) => /\.(mjs|js)$/.test(n) && LISTEN_CALL.test(readFileSync(join(dir, n), 'utf8')));
    return listening.length ? `这些文件会开监听端口：${listening.join('、')}` : true;
  });
  // Static, with no network: the provider resolves and has what this build needs of its kind.
  attempt('provider', () => {
    if (!cfg) return '没有配置';
    if (!provider) return 'config.json 没有指定能用的模型接口（providers、activeProvider）';
    if (kind === 'openrouter') return { ok: true, detail: provider.implicit ? 'OpenRouter（默认）' : `${provider.name}（OpenRouter）` };
    const models = cfg.providers?.[provider.name]?.models ?? {};
    const badIds = ['primary', 'decision'].filter((r) => !MODEL_ID_RULES[kind].test(models[r] ?? '') || modelRow(models[r])?.id !== models[r]);
    if (badIds.length) return `${provider.name} 的模型 ID 不符合要求：${badIds.join('、')}`;
    const lock = readModelsLock(paths, kind);
    if (lock && !lockMatches(cfg, lock, kind)) return `${provider.name} 锁定的模型和配置不一致，重新锁定（clo model lock --provider ${provider.name}）`;
    const notes = [lock ? '已锁定价格' : '还没锁定价格'];
    if (provider.caps.keyReadable !== true) notes.push('读不到 Key，对账不可用，只有本地估算');
    if (provider.caps.hardCap === 'attested') notes.push('硬上限靠 clo ack hard-cap 声明');
    return { ok: true, detail: `${provider.name}（${kind}）：${notes.join('；')}` };
  });

  // The Anthropic price fetcher (clo prices): only on that kind. A warning, never a failure; a bad prices block already
  // fails config_valid.
  if (kind === 'anthropic') {
    attempt('prices', () => {
      if (!existsSync(paths.db)) return { ok: true, detail: '还没有抓过价格页面，按手抄表（锁定价）算钱' };
      const db = new DatabaseSync(paths.db, { readOnly: true });
      let row;
      let last;
      try {
        const get = (k) => db.prepare('SELECT value FROM control WHERE key=?').get(k)?.value ?? null;
        row = readFetchedRow(get(PRICE_FETCHED_KEY));
        last = readLastRun(get(PRICE_LAST_KEY));
      } finally {
        db.close();
      }
      if (last && !last.ok) return `上次抓取价格页面失败（${last.code}），仍按原来的价格算钱。clo prices fetch --dry-run 看看原因`;
      if (!row) return { ok: true, detail: '还没有抓过价格页面（或锁定后还没抓），按手抄表（锁定价）算钱' };
      // Which roles the bot counts at a fetched card: the same overlay it uses (prices.js), on the effective file.
      let eff = null;
      try {
        eff = readJson(paths.effectiveJson);
      } catch {
        eff = null;
      }
      const priced = eff ? effectivePrices(eff, row) : null;
      const locked = ['primary', 'decision'].filter((r) => priced?.models?.[r]?.price && priced.models[r].priceSource !== 'fetched').map((r) => priced.models[r].id);
      if (eff?.prices?.fetchCron === '') return { ok: true, detail: '价格抓取关着，按手抄表（锁定价）算钱' };
      if (locked.length) return `${locked.join('、')} 按手抄表（锁定价）算钱：抓到的价格里没有它，或抓到的长提示价格从低于输入上限的地方开始。clo prices show 看详情`;
      return { ok: true, detail: '按抓取的价格算钱' };
    }, 'warn');
  }

  attempt('live_gate', () => {
    if (!cfg) return '没有配置';
    if (cfg.mode !== 'live') return { ok: true, detail: '当前是 dry-run' };
    // The rule the live checks use: only the record of the set config.json sends to counts (d3Records.js).
    const { current, legacyHome } = d3SetsOf(ctx, cfg);
    if (!current) return 'config.json 是 live，但现在的接收方组合还定不下来（模型没锁定，或 config.json 的模型和锁定的不一致，或配置生成不了），没有 D3';
    return Boolean(d3InForce(cfg, current, legacyHome)) || 'config.json 是 live，但现在的接收方组合没有 D3 记录（clo d3 list 查看）';
  });

  // clo move export locked this directory: nothing here may connect. Both copies are read, without creating clo.db.
  attempt('moved_out', () => {
    const moved = movedOutAt(paths);
    return moved.latched ? movedOutMessage(moved) : { ok: true, detail: '没有迁出锁' };
  });

  // Warnings: they do not stop a start.
  // ctx.envProxy is set off Windows only (common.mjs): Node's env proxy is on in this console, so it refuses requests.
  const inParent = Object.keys(env).filter((k) => PROXY_KEY.test(k));
  const proxyNotes = [];
  if (inParent.length) proxyNotes.push(`当前 shell 设了代理变量（${inParent.join('、')}），可洛进程的环境不会继承，但本机其他工具可能走代理`);
  if (ctx.envProxy) proxyNotes.push(`这个控制台进程启动时带了 ${ctx.envProxy}，它的联网请求会被拒绝，用 ${launcherOf(server)} 运行`);
  // Keys an older config.json may still carry: accepted, and they do nothing here (DECISIONS.md R3). One line for all.
  attempt('config_old_keys', () => {
    const keys = cfg ? ignoredKeysIn(cfg) : [];
    if (!keys.length) return true;
    const port = keys.includes('gatewayPort') ? '；gatewayPort 只剩一个用处：clo start 看这个端口上有没有旧的 Gateway 在听，确认没有旧的 Gateway 在跑之后再删' : '';
    const cache = keys.includes('claudeModel.cacheRetention') ? '；claudeModel.cacheRetention 留着的话只能是 short，程序总是发 5 分钟的缓存标记' : '';
    return `config.json 里的 ${keys.join('、')} 已经不配置可洛的任何行为，可以删掉${port}${cache}`;
  }, 'warn');
  // What the OpenClaw runtime of an older build left under .runtime (R4). A reminder, never a failure; nothing deletes it.
  attempt('openclaw_leftovers', () => {
    const items = openclawLeftovers(paths);
    return items.length ? `${items.join('、')}：${OPENCLAW_LEFTOVER_NOTE}` : true;
  }, 'warn');
  const proxyOk = proxyNotes.length === 0;
  // The program, and in the xdg layout the configuration and the state, which are elsewhere.
  const inCloud = [paths.repoRoot, paths.configDir, paths.stateDir].some((d) => typeof d === 'string' && CLOUD_DIR.test(d));
  add('parent_proxy', proxyOk, proxyNotes.join('；'), 'warn');
  add('cloud_folder', !inCloud, inCloud ? '项目在云同步目录里，SQLite 和 .env 可能被同步或损坏，建议移走' : '', 'warn');
  if (!server) {
    attempt('gitignore', () => {
      const text = readFileSync(join(paths.repoRoot, '.gitignore'), 'utf8').split(/\r?\n/);
      const missing = GITIGNORED.filter((g) => !text.includes(g));
      return missing.length ? `.gitignore 缺少：${missing.join('、')}` : true;
    }, 'warn');
  } else {
    // The release's own files as the release tool listed them. In the plain layout versions.lock.json is left out:
    // clo model lock writes it there. In the xdg layout nothing writes into a release, so it is checked like the rest.
    // A release an installer put in place (the marker file is there) must match: a difference fails, and start, live
    // and a switch to it are refused (assertReleaseIntact, clo upgrade). The repository forced into the server layout
    // by a test has no manifest and keeps the reminder. In the xdg layout a file the manifest does not list is a
    // difference too; a plain release directory also holds the owner's .env, config.json and .runtime.
    const real = isRealRelease(paths);
    const found = verifyRelease(paths.repoRoot, { skip: xdg ? NO_SKIP : MANIFEST_SKIP, exact: xdg });
    const fix = xdg ? '。修复：clo upgrade --version <版本> 换到一个完整的版本，或 clo upgrade --rollback；不要手改这个目录' : '。修复：重新解开这个发布';
    const programBad = [found.manifest, found.extra].filter((x) => x !== true).join('；');
    add('release_manifest', programBad === '', programBad === '' ? '' : `${programBad}${real ? fix : ''}`, real ? 'error' : 'warn');
    if (found.modules === 'absent') add('release_modules', false, `没有 ${MODULES_LISTING}，node_modules 没有核对过（装它的安装脚本不写这份清单）${xdg ? fix : ''}`, xdg ? 'error' : 'warn');
    else add('release_modules', found.modules === true, found.modules === true ? '' : `${found.modules}${real ? fix : ''}`, real ? 'error' : 'warn');
  }
  if (xdg) {
    // Where the three parts are, by their fixed names under ~: no home directory and no user name is printed.
    add('install_layout', true, `在用的版本 ${basename(paths.repoRoot)}；程序 ~/.local/share/clo-qq，配置 ~/.config/clo-qq，状态 ~/.local/state/clo-qq`);
    // versions.lock.json in the configuration directory is the release's file plus this install's locks. The part
    // that comes with the release (Node and SDK pins, price books) must be the current release's: a difference means
    // current was changed by hand, or the file was edited. clo apply creates the file only when it is missing.
    attempt('lock_release', () => {
      const mine = existsSync(paths.versionsLock) ? readVersionsLock(paths) : null;
      if (!mine) return '配置目录里没有 versions.lock.json，运行 clo apply 会从在用的版本复制一份';
      let shipped;
      try {
        shipped = readJson(join(paths.repoRoot, 'versions.lock.json'));
      } catch {
        return '在用的版本里读不到 versions.lock.json，不是完整的发布目录';
      }
      return JSON.stringify(releaseOwnedLock(mine)) === JSON.stringify(releaseOwnedLock(shipped))
        || '~/.config/clo-qq/versions.lock.json 里随版本带的部分（Node 和 SDK 的版本、手抄价格表）和在用的版本不一样：current 链接被手动改过，或者这个文件被手改过。换版本用 clo upgrade，它会按新版本重写这个文件并保留这台机器的模型和搜索锁定';
    }, 'warn');
  }

  // Off Windows only: Windows has no mode bits, the folder's ACL decides there. Names are relative to the project in
  // the plain layout and under ~ in the xdg layout (shownPath).
  if (!IS_WINDOWS && level === FULL_LEVEL) {
    const reachable = (files) => files.filter((f) => {
      const st = statSync(f, { throwIfNoEntry: false });
      return st && (st.mode & 0o077) !== 0;
    }).map((f) => shownPath(paths, f));
    attempt('secret_modes', () => {
      const bad = reachable(secretFiles(paths));
      return bad.length ? `同组或其他用户能访问：${bad.join('、')}。运行 chmod 600 改成只有自己可读写` : true;
    });
    attempt('file_modes', () => {
      const bad = reachable(privateFiles(paths));
      return bad.length ? `同组或其他用户能访问：${bad.join('、')}。文件用 chmod 600、文件夹用 chmod 700；运行时文件夹里的，clo apply 会自动收紧` : true;
    }, 'warn');
  }

  if (level === FULL_LEVEL) {
    attempt('env_file', () => {
      if (!cfg) return '没有配置';
      requireSecrets(cfg, parseEnvFile(paths.envFile), { renamed: renamedEnvNames(paths.envFile) });
      return true;
    });
    // A leftover old line is ignored, whatever the mode. Say so, because it looks like it still does something.
    // The active kind's Key by name. live needs it (env_file); dry-run calls no model, so it only reminds.
    attempt('provider_key', () => {
      if (!cfg || !provider) return '没有配置';
      if (parseEnvFile(paths.envFile, [provider.keyEnv])[provider.keyEnv]) return { ok: true, detail: provider.keyEnv };
      return `.env 里没有 ${provider.keyEnv}，${provider.name} 接口进入 live 前要填`;
    }, cfg?.mode === 'live' ? 'error' : 'warn');
    // The optional failure webhook: by name only, the address is never shown.
    attempt('alert_webhook', () => {
      const url = alertWebhookUrl(paths);
      if (!url) return { ok: true, detail: `没有 ${ALERT_WEBHOOK_ENV}，故障 webhook 关闭` };
      return webhookUrlProblem(url, env) ?? { ok: true, detail: `${ALERT_WEBHOOK_ENV} 已填` };
    }, 'warn');
    attempt('env_old_names', () => oldLinesHint(paths.envFile) || true, 'warn');
    attempt('env_duplicates', () => duplicateLinesHint(paths.envFile) || true, 'warn');
    // Two reminders read from clo.db, read-only (journal.mjs). Neither can fail doctor, and clo mode live reads neither.
    // group_reach: a group with interjection or name call on whose kept rows hold only real @ (an inference that the
    // group's owner has not turned on reading all messages). notice_text: a group told by /clo notice whose text has
    // changed since; "told" is never cleared for it (decision of 2026-12-24).
    attempt('group_reach', () => groupReachCheck(ctx, cfg), 'warn');
    attempt('notice_text', () => noticeTextCheck(ctx, cfg), 'warn');
  }

  const failed = checks.filter((c) => !c.ok && c.severity === 'error');
  return { ok: failed.length === 0, level, runtime, layout: server ? 'server' : 'dev', layoutKind: paths.layoutKind ?? 'plain', testMode: isTestMode(env), checks, failed: failed.map((c) => c.id) };
}

export const MANIFEST_FILE = 'MANIFEST.sha256';
const MANIFEST_SKIP = new Set(['versions.lock.json']);
const NO_SKIP = new Set();

// true, or what differs: files the manifest names that are missing or changed. Names are release-relative paths.
export function releaseManifestProblems(root, { skip = MANIFEST_SKIP } = {}) {
  let text;
  try {
    text = readFileSync(join(root, MANIFEST_FILE), 'utf8');
  } catch {
    return `没有 ${MANIFEST_FILE}，不是完整的发布目录`;
  }
  const bad = [];
  for (const line of text.split('\n')) {
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
    if (!m || skip.has(m[2])) continue;
    const file = resolve(root, m[2]);
    if (!insideDir(root, file, { caseless: false })) {
      bad.push(m[2]);
      continue;
    }
    try {
      if (createHash('sha256').update(readFileSync(file)).digest('hex') !== m[1]) bad.push(m[2]);
    } catch {
      bad.push(m[2]);
    }
  }
  return bad.length ? `与发布清单不符：${bad.slice(0, 10).join('、')}${bad.length > 10 ? ` 等 ${bad.length} 个` : ''}` : true;
}

// node_modules as the installer left it after npm ci: one line per regular file, "<sha256>  <path>", and one per
// symlink, "link:<target>  <path>", written by server/install.sh. It shows that node_modules is what npm ci left at
// install time, not who built it: whoever can write the directory can rewrite both lists.
export const MODULES_LISTING = 'NODE_MODULES.sha256';
const MODULES_LINE = /^([0-9a-f]{64}|link:[A-Za-z0-9._@+/-]+)  (node_modules\/[A-Za-z0-9._@+/-]+)$/;
const MODULES_MAX_BYTES = 2 * 1024 * 1024;
const MODULES_MAX_ENTRIES = 20000;
const few = (names) => `${names.slice(0, 10).join('、')}${names.length > 10 ? ` 等 ${names.length} 个` : ''}`;

// Every entry under dir that is not a directory, as [release-relative path, 'file' | 'link' | 'other'], never
// following a link. Throws past the limit.
function walkEntries(root, rel, out, limit) {
  for (const e of readdirSync(join(root, ...rel.split('/')), { withFileTypes: true })) {
    const p = `${rel}/${e.name}`;
    if (e.isDirectory()) walkEntries(root, p, out, limit);
    else out.push([p, e.isFile() ? 'file' : (e.isSymbolicLink() ? 'link' : 'other')]);
    if (out.length > limit) throw new Error('too many');
  }
  return out;
}

// What the listing of root/node_modules would be now. Throws on an entry that is neither file, directory nor link.
export function nodeModulesListing(root) {
  const lines = [];
  for (const [p, kind] of walkEntries(root, 'node_modules', [], MODULES_MAX_ENTRIES)) {
    if (kind === 'other') throw new Error(`odd entry ${p}`);
    const abs = join(root, ...p.split('/'));
    lines.push(kind === 'link' ? `link:${readlinkSync(abs)}  ${p}` : `${createHash('sha256').update(readFileSync(abs)).digest('hex')}  ${p}`);
  }
  // Whole lines in byte order, as LC_ALL=C sort does.
  return `${lines.map((l) => Buffer.from(l)).sort(Buffer.compare).join('\n')}\n`;
}

function modulesProblems(root) {
  let top;
  try {
    top = lstatSync(join(root, 'node_modules'));
  } catch {
    return 'node_modules 不在（npm ci 没有做完）';
  }
  if (!top.isDirectory()) return 'node_modules 不是目录';
  let text;
  try {
    if (lstatSync(join(root, MODULES_LISTING)).size > MODULES_MAX_BYTES) return `${MODULES_LISTING} 读不懂`;
    text = readFileSync(join(root, MODULES_LISTING), 'utf8');
  } catch (e) {
    return e.code === 'ENOENT' ? 'absent' : `${MODULES_LISTING} 读不了`;
  }
  const listed = new Map();
  const lines = text.split('\n');
  if (lines.pop() !== '' || lines.length === 0) return `${MODULES_LISTING} 读不懂`;
  for (const line of lines) {
    const m = MODULES_LINE.exec(line);
    if (!m || listed.has(m[2])) return `${MODULES_LISTING} 读不懂`;
    listed.set(m[2], m[1]);
  }
  let entries;
  try {
    entries = walkEntries(root, 'node_modules', [], MODULES_MAX_ENTRIES);
  } catch (e) {
    return e.message === 'too many' ? 'node_modules 里文件太多' : 'node_modules 读不了';
  }
  const bad = [];
  for (const [p, kind] of entries) {
    const want = listed.get(p);
    listed.delete(p);
    let have = null;
    try {
      const abs = join(root, ...p.split('/'));
      if (kind === 'link') have = `link:${readlinkSync(abs)}`;
      else if (kind === 'file') have = createHash('sha256').update(readFileSync(abs)).digest('hex');
    } catch { /* unreadable: counts as different */ }
    if (want === undefined || have !== want) bad.push(p);
  }
  bad.push(...listed.keys());
  return bad.length ? `node_modules 与安装时的清单不符：${few(bad.sort())}` : true;
}

// Files in a release directory that its manifest does not list (node_modules and the two lists aside), and any
// symlink. Empty directories are ignored. Only meaningful where nothing but the installer writes into the release.
function extraProblems(root) {
  let text;
  try {
    text = readFileSync(join(root, MANIFEST_FILE), 'utf8');
  } catch {
    return true; // the manifest check already says it is missing
  }
  const listed = new Set(text.split('\n').map((l) => /^[0-9a-f]{64} [ *](.+)$/.exec(l)?.[1]).filter(Boolean));
  const extra = [];
  try {
    for (const e of readdirSync(root, { withFileTypes: true })) {
      if (e.name === 'node_modules' || e.name === MANIFEST_FILE || e.name === MODULES_LISTING) continue;
      if (!e.isDirectory()) {
        if (!e.isFile() || !listed.has(e.name)) extra.push(e.name);
        continue;
      }
      for (const [p, kind] of walkEntries(root, e.name, [], MODULES_MAX_ENTRIES)) if (kind !== 'file' || !listed.has(p)) extra.push(p);
    }
  } catch {
    return '发布目录读不了';
  }
  return extra.length ? `发布目录里有清单没有列的文件：${few(extra.sort())}` : true;
}

// { manifest, extra, modules }: each true or what is wrong; modules may be 'absent' (no listing: a release whose
// installer wrote none).
export function verifyRelease(root, { skip = NO_SKIP, exact = false } = {}) {
  return { manifest: releaseManifestProblems(root, { skip }), extra: exact ? extraProblems(root) : true, modules: modulesProblems(root) };
}

// A release an installer or a hand unpack put in place: the marker the release tool writes is there. The repository
// in the server layout a test asked for is not one.
export const isRealRelease = (paths) => existsSync(join(paths.repoRoot, SERVER_MARKER));

// true, or one sentence saying why the release at paths.repoRoot is not intact. A missing listing counts only in
// the xdg layout: every installer that builds that layout writes one.
export function releaseIntact(paths) {
  if (!isRealRelease(paths)) return true;
  const xdg = paths.layoutKind === LAYOUT_XDG;
  const found = verifyRelease(paths.repoRoot, { skip: xdg ? NO_SKIP : MANIFEST_SKIP, exact: xdg });
  const bad = [found.manifest, found.extra, found.modules === 'absent' ? (xdg ? `没有 ${MODULES_LISTING}` : true) : found.modules].filter((x) => x !== true);
  return bad.length ? bad.join('；') : true;
}

export function formatDoctor(report) {
  const lines = [];
  for (const c of report.checks) {
    const mark = c.ok ? '通过' : (c.severity === 'warn' ? '提醒' : '失败');
    lines.push(`[${mark}] ${c.id}${c.detail ? `：${c.detail}` : ''}`);
  }
  lines.push(report.ok ? 'doctor：没有发现阻止启动的问题。' : `doctor：${report.failed.length} 项失败（${report.failed.join('、')}）。`);
  return lines.join('\n');
}
