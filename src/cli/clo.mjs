// Console for the project. scripts\clo.ps1 passes its arguments here.
import { cmdConfig } from './config.mjs';
import { randomBytes, randomInt } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { activeKindOf, ConfigError, livePreconditions, notCurrentRefusal, OPENROUTER_BASE_URL, providerOfConfig, providerOfEffective } from '../clo-plugin/lib/core/config.js';
import { checkSentinels, loadPolicy, sha256Hex } from '../clo-plugin/lib/core/contentPolicy.js';
import { shanghaiDay } from '../clo-plugin/lib/core/ids.js';
import { createLedger, SEARCH_LAST_READ } from '../clo-plugin/lib/core/ledger.js';
import { anthropicModelChecks, callWorstMicros, CATALOG_TIMEOUT_MS, checkAnthropicModels, fetchCatalog, lockFromCatalog, lockFromPriceBook, lockSearchFromCatalog, lockSearchFromPriceBook, NETWORK_TIMEOUT, resolveSelector, searchLockUsable, validateModels } from '../clo-plugin/lib/core/models.js';
import { GEO_US_MULTIPLIER, searchHoldMicros } from '../clo-plugin/lib/core/providers/cost.js';
import {
  SEARCH_CAP_CODES, SEARCH_CAP_PAUSE, SEARCH_CAPS, SEARCH_CHILD_KEY, SEARCH_DEFAULTS, SEARCH_ENABLED_CONTROL, SEARCH_HOLD_INPUT_TOKENS, SEARCH_KEY_CONTROL, SEARCH_KEY_ENVS,
  SEARCH_INLINE, SEARCH_LAST_PROVIDER, SEARCH_LOCK_ID, SEARCH_OFF, SEARCH_PAUSE_KEY, SEARCH_PERPLEXITY, SEARCH_PROBE_KEY_ENV, SEARCH_SONAR,
  searchCapAckProblems, searchCapAckRefusal, searchCapControlKey, searchCapPauseKey, searchCapsOf, searchDayCounter, searchDefaultOf, searchFeeBilled, searchInline, searchLastProviderOf, SEARCH_INLINE_RESULT_TOKENS,
  searchOnInConfig, searchProviderOf, searchRulesRecorded,
} from '../clo-plugin/lib/core/providers/searchRegistry.js';
import { ACTIVE_PROVIDER_CONTROL, hardCapAckProblems, hardCapAckRefusal, hardCapControlKey, KEY_ENV, liveStartCheck, providerRecord, providerRulesRecorded } from '../clo-plugin/lib/core/providers/registry.js';
import { extractPolicySection, writeAtomic } from '../clo-plugin/lib/core/render.js';
import { addGroupTo, addOwnerTo, apply as applyRender, clearBotNotices, untoldGroups, assertApplicable as checkApplicable, assertNoEnvProxy, assertValid, CliError, d3SetOfConfig, d3SetsOf, forceEffectiveDryRun, groupByLabel, isTestMode, lockMatches, makeContext, maskId, readConfig, readEffective, readModelsLock, readPricedEffective, readPriceBook, readSearchLock, recordSearchChange, renderAll, requiredHoldMicros, settleD3Config, runningSearchRecord, searchModelName, toldWords, usableLock, usd, withStore, withStoreAsync, writeConfig, writeModelsLock, writeSearchLock } from './common.mjs';
import { CONFIG_LEVEL, formatDoctor, FULL_LEVEL, releaseIntact, runDoctor } from './doctor.mjs';
import { assertNoRecordedGateway, assertTestModeWired, inspectGateway, inspectStartLock, noteBotDown, parseEnvFile, readPidRecord, recordRuntime, renamedEnvNames, renamedKeyHint, requireSecrets, RUNTIME_LABEL, scopeWarningOf, sharedSecretNames, startLockFile, startOwn, stopGateway, transientError, withLockFile, withStartLock } from './lifecycle.mjs';
import { isServerLayout, mayRunWhenNotCurrent, nodeGateMessage, nodeInEngines } from './layout.mjs';
import { NO_RESTART_EXITS, RUN_EXIT, runForeground } from './run.mjs';
import { foreignUnitRefusal, installService, ownUnitRefusal, startHint, stopHint, SYSTEMCTL_STOP, uninstallService, unitNamesRoot, unitState } from './service.mjs';
import { collectStatus, formatStatus, paidTrialLine, RESIDUAL_EXIT, residualBehind, shownAlerts } from './status.mjs';
import { cmdAlerts } from './alerts.mjs';
import { cmdWhy } from './why.mjs';
import { cmdReport } from './report.mjs';
import { clock as journalClock, groupReach, noticeTold, settingsOf, withJournal } from './journal.mjs';
import { SEND_REASONS } from './reasons.mjs';
import { FOLLOWUP_MAX_IN_ROW, FOLLOWUP_WINDOW_MS } from '../clo-plugin/lib/core/followup.js';
import { noticeFits, noticePartsOf, noticeStampOf, noticeVariantOf } from '../clo-plugin/lib/core/notice.js';
import { TONE_NAMES, toneOfWord } from '../clo-plugin/lib/core/tone.js';
import { IS_WINDOWS, isEntryPath } from './platform.mjs';
import { liveBotLease, STOP_REQUEST_KEY } from '../clo-plugin/lib/channels/qq/lease.js';
import { INSTALL_REFUSED, LIVE_REFUSED, movedOutMessage } from '../clo-plugin/lib/core/moved.js';
import { assertNotMovedOut, cmdMove } from './move.mjs';
import { cmdUpgrade, settleUpgradeMode, upgradeLockFile, upgradeOpenOrUnreadable, upgradeUnfinished } from './upgrade.mjs';
import { askD3, D3_UNSETTLED, promptD3IfMissing, recordD3 } from './prompt.mjs';
import { displayNameOf } from '../clo-plugin/lib/core/providers/modelLines.js';
import { PAIRING_MAX_MS, PAIRING_MAX_TRIES, pairingCodeHash } from '../clo-plugin/lib/core/store.js';
import { cmdSetup } from './setup.mjs';
import { cmdPolicyRule, cmdPolicyRules, localRulesReport } from './policy-rules.mjs';
import { LOCAL_RULES_FILE } from '../clo-plugin/lib/core/localRules.js';
import { cmdPrices, priceStatusLines, priceStatusOf } from './prices.mjs';
import { dropFetchedForLock } from '../clo-plugin/lib/core/prices.js';
import { D3_NEEDS_LOCK, d3InForce, d3SetText, d3Settle, d3SettleLines, d3View, forgetD3In, recordD3In, sameD3Set } from '../clo-plugin/lib/core/d3Records.js';

const USAGE = `用法：clo <命令>
  setup                              安装向导：在终端里一步步做第一次设置，停在 dry-run
  apply                              按 config.json 重新生成运行配置
  config show [<项>]                 列出每一项设置：现在的值、是配置写的还是默认值、说明
         set <项> <值> | unset <项>   改一项（或删掉它用默认值），先留 config.json.bak，检查整份配置后自动 apply
  mode show|dry-run|live             查看或切换模式；live 会先检查全部前置条件
  pause [--group <群>|--all]         暂停（不写参数等于 --all）
  resume [--group <群>|--all|--interject]
  status [--json] [--ack]            --ack 把列出的告警标记为已读（文字只列最新 20 条）
  alerts list [--all] [--json] | ack <编号>... | ack --kind <种类> | ack --all
         push                        把新告警的种类和时间发到故障 webhook（.env 里的 CLO_ALERT_WEBHOOK_URL，没有就不发）
  why [--n 20] [--unanswered] [--group <群>] | <编号或标记>
                                     最近的消息各是怎么结束的、花了多少；写编号看那一条的经过。只读
  report [--days 7]                  最近几天的花费、回答、普通消息各停在哪一步、搜索、看图、引用和告警的统计。只读
  report --cost [--days 7]           只看主模型的费用拆分：按种类、缓存、花了钱但没有确认发出回复的。都是本机估算。只读
  group list | add <群> --id <群ID> | remove <群>
        pair <群> [--minutes <n>]            打印配对码并等着：在新群里 @可洛 发 /clo pair <码>，群和你（owner）一起加上
        set <群> [--interject on|off] [--name-mention on|off] [--display-names on|off] [--search on|off] [--images on|off] [--member-line on|off]
                 [--follow-up on|off]    她回答某人之后，那个人接着说的话不用再 @（只在群主开了全量消息的群里起作用）
                 [--tone 稳重|风趣]      她在这个群说话的语气，默认稳重；也可以写 steady|playful
        notice-done <群>                    你本人告知后记为已告知（也可以在群里 @可洛 发 /clo notice）
        notice-show [<群>]                  只看不发：现在发 /clo notice 她会回的文字，和这个群是怎么告知的
  owner add <群> --id <成员ID>
  targets arm --minutes <n> | list [--reveal] | clear
  budget show | accept-unsettled | clear-pause | clear-search-pause
  policy test <文件> | rules | rule disable <规则ID> --reason <原因> | rule enable <规则ID>
         | rule add <名字> <词> [<词>…] --reason <说明> | rule remove <名字> | hash
  model show | set-primary <id> | set-decision <id> | refresh | check
        lock --provider <接口>               按价格表锁定这个接口的模型价格
        [--confirm-price] [--qq-platform-notified]
  prices show [--json]               Anthropic 接口：现在按哪份价格算钱、上次和下次抓取价格页面
         fetch [--dry-run] [--from-file <页面文件>] [--json]
                                     现在读一次价格页面；--dry-run 只显示会改什么，什么都不写
  provider list | show | add anthropic
           use <接口> --confirm [--qq-platform-notified]   换模型接口，算一次模型变更
  search show [--provider <搜索接口>] | lock [--provider <搜索接口>] [--confirm-price]
              查看搜索状态；锁定搜索的价格（只在 own 运行时用）。搜索接口：openrouter-sonar（默认）、perplexity-search、
              anthropic-web-search（Claude 内联搜索，只配直连 Anthropic）
         enable [--provider <搜索接口>] --confirm [--qq-platform-notified]   打开搜索或换搜索接口，算一次模型变更
         disable   关掉搜索
  ack identity | q0 | d3 <决定> | terminal
  d3 list [--json] | forget <编号>    按接收方组合保存的 D3 记录；forget 删掉一条
      hard-cap <接口> --kind workspace_monthly --usd <金额> --prepaid-no-reload [--confirm]
      search-cap perplexity-search --usd <余额> --prepaid-no-reload [--confirm]
  doctor [--config-only] [--json]
  start
  stop
  run [--supervised-by clo-qq.service]   服务器版：在前台运行可洛进程（systemd 用户服务用它）
  install [--start] [--move] [--alert-webhook|--no-alert-webhook]
                                     服务器版：安装 systemd 用户服务 clo-qq（不读 .env）；--alert-webhook 另装每 5 分钟一次的告警推送
  uninstall                          服务器版：用 systemctl --user 停止并删除 clo-qq 服务
  move export --out <目录>            把这里的状态导出成迁移包，并锁住这个目录（不带 .env）
       import <包目录> [--again-from <目录>] [--stale-ok]   服务器版：把迁移包导入刚解包的发布目录
       cancel <包编号> --confirm (--bundle <包目录> | --bundle-gone) [--stale-ok] | show | verify <包目录>
  upgrade [--version <标签>] [--file <压缩包> [--sha256-file <文件>]] [--repo <owner/name>] [--wait <秒>]
          [--confirm-model-change] [--qq-platform-notified] [--accept-no-rollback]
                                     服务器版（装在 ~/.local/share/clo-qq 的）：下载并核对新版本，解到 releases/ 下，
                                     停服务、把 current 链接切过去、再启动；配置和状态只有一份，不搬动。
                                     只在你运行这条命令时升级，默认升到最新的正式发布
          --check                    只看有没有更新的正式发布，什么都不改
          --rollback                 切回上一个版本（previous 链接指的那个），不下载
          --continue | --abort | --status   切换停在半路时：接着做、撤回、看现在在哪一步
          --prune [--confirm]        列出不在用的旧版本；加 --confirm 才删（在用的和上一个版本不删）`;

const BOOLEAN_FLAGS = new Set(['--all', '--unanswered', '--reveal', '--confirm-price', '--qq-platform-notified', '--json', '--ack', '--config-only', '--confirm', '--prepaid-no-reload', '--start', '--move', '--stale-ok', '--bundle-gone', '--check', '--rollback', '--continue', '--abort', '--status', '--confirm-model-change', '--accept-no-rollback', '--prune', '--alert-webhook', '--no-alert-webhook', '--dry-run', '--cost']);

export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      positional.push(a);
    } else if (BOOLEAN_FLAGS.has(a) || i + 1 >= argv.length || argv[i + 1].startsWith('--')) {
      flags[a] = true;
    } else {
      flags[a] = argv[i + 1];
      i += 1;
    }
  }
  return { positional, flags };
}

function need(value, what) {
  if (typeof value !== 'string' || !value) throw new CliError(`缺少${what}。\n\n${USAGE}`);
  return value;
}

function onOff(value, name) {
  if (value === 'on') return true;
  if (value === 'off') return false;
  throw new CliError(`${name} 只能是 on 或 off。`);
}

// Every check before a config write, and every apply, in this console go through these two: nothing is written under
// a Gateway an older build recorded and that may still run, and a refused write leaves config.json as it was.
function assertApplicable(ctx, cfg, opts) {
  assertNoRecordedGateway(ctx);
  return checkApplicable(ctx, cfg, opts);
}

function apply(ctx, cfg, opts) {
  assertNoRecordedGateway(ctx);
  return applyRender(ctx, cfg, opts);
}

function printWarnings(ctx, cfg) {
  for (const w of assertValid(ctx, cfg).warnings) ctx.out(`提醒：${w.path} ${w.message}`);
}

function saveAndApply(ctx, cfg) {
  assertApplicable(ctx, cfg);
  writeConfig(ctx, cfg);
  printWarnings(ctx, cfg);
  return apply(ctx, cfg);
}

// --- apply, mode ---

function cmdApply(ctx) {
  const cfg = readConfig(ctx);
  printWarnings(ctx, cfg);
  const r = apply(ctx, cfg);
  ctx.out(`已生成运行配置。模式：${r.effective.mode}。`);
  return 0;
}

const LIVE_HINTS = {
  budget: '预算必须大于 0，且层级顺序正确',
  targets: '至少一个群，且每个群都有 owner（clo group add、clo owner add）',
  dm_closed: 'allowedDmUserIds 必须为空',
  key_readable: '读取这个 Key 的信息失败（D3 没有记录时不会去读），或这个 Key 没有每日限额（limit 不能为空，limit_reset 必须是 daily）',
  key_limit: 'config.json 的 budget.keyDailyLimitUsd 和 OpenRouter 上这个 Key 的每日限额不一样。限额低于本地预算没有问题，但两边要写同一个数：改 OpenRouter 上的限额，或改配置后 clo apply',
  reconciled: '对账没有成功',
  heartbeat: '可洛进程没有在运行，或还没收到过 READY（先在 dry-run 下 clo start）',
  gateway_key: '运行中的可洛进程还没有记录 .env 里这个 CLO_CHAT_API_KEY。刚启动的进程要先连接完成，等 clo status 显示已连接再试。如果已经连上，它用的就不是这个 Key：进程的环境在启动时固定，改过 .env 要先 clo stop 再 clo start',
  provider: 'config.json 没有指定能用的模型接口（providers、activeProvider）',
  hard_cap: '这个接口读不到 Key 的花费和限额，要有你本人对硬上限的声明（clo ack hard-cap）：专用、非默认工作区的月度花费上限，加上关闭自动充值的预付费额度，金额至少够一次必答回复的预留，而且声明绑定的就是 .env 里现在这个 Key，也是运行中进程用的 Key。换过 Key 要先停进程，再重新声明',
  key_valid: '用这个 Key 读不到锁定的两个模型，或模型不支持这里要用的设置（D3 没有记录时不会去读）',
  provider_rules: '这个接口进入 live 的项目规则还没有记录：CLAUDE.md §8.2 和 DECISIONS.md 要先写进你同意的规则。在那之前只能 dry-run',
  search_rules: '这个版本没有记录搜索进入 live 的项目规则（真实探测和用户的决定，见 DECISIONS.md），搜索打开时不能 live。要 live，先 clo search disable，或者换成记录了规则的版本',
  search_ack: 'config.json 的搜索记录和 clo.db 里 clo search enable 留下的记录对不上。搜索只能用 clo search enable 打开，不能手改',
  search_lock: '搜索模型的价格没有锁定（clo search lock）',
  search_key: '.env 里没有 CLO_SEARCH_API_KEY，或它和 CLO_CHAT_API_KEY、CLO_TEST_API_KEY 是同一个 Key。搜索要单独一个 Key，费用才能分开核算',
  search_key_limit: '读不到搜索 Key 的信息，或它没有每日限额（limit_reset 必须是 daily），或限额和 config.json 的 budget.searchKeyDailyLimitUsd 不一样，或不够一次搜索的预留。这个限额是搜索唯一的硬上限（D3 没有记录、或搜索规则还没记录时不会去读）',
  search_process_key: '运行中的可洛进程拿的不是 .env 里这个 CLO_SEARCH_API_KEY，或没有拿到搜索 Key。改过 .env 要先 clo stop 再 clo start',
  identity: '机器人身份没有确认（看 clo status，再 clo ack identity）',
  q0: 'Q0 没有确认：你还没有确认看过自己的群能收到什么（clo ack q0）',
  d3: 'D3 没有记录。QQ 协议 §4.2（模型资质）的决定要由你本人做出（clo ack d3 <决定>，或在终端里运行 clo mode live，按提示填写）',
  policy: '内容策略未启用、哈希不符，或 policy-ok 有误拦',
  numbers: 'contentPolicy.crisis.localNumbers 必须留空：回复里不写未经核实的求助号码',
  doctor: 'doctor 配置检查没有通过（clo doctor）',
  base_urls: '配置里有地址覆盖，只有测试模式允许',
  no_paid_pause: '付费已暂停（看 clo status）',
  models: '模型没有锁定（clo model refresh）',
};

// What the search codes say on a provider whose cap is the owner's attestation. The openrouter-sonar strings stay in
// LIVE_HINTS as they were.
const searchLiveHints = (provider) => {
  const name = SEARCH_KEY_ENVS[provider];
  return {
    search_rules: `搜索接口 ${provider} 进入 live 的项目规则在这个版本里没有记录（真实探测和用户的决定，见 DECISIONS.md），它打开时不能 live。要 live，先 clo search disable，或换回 ${SEARCH_SONAR}（clo search enable --provider ${SEARCH_SONAR} --confirm）`,
    search_hard_cap: `这个搜索接口没有按 Key 的限额，也读不到用量，要有你本人对硬上限的声明（clo ack search-cap ${provider} --usd <余额> --prepaid-no-reload）：关闭了自动充值的预付余额，金额至少够一次搜索的预留，而且声明绑定的就是 .env 里现在这个 ${name}。换过 Key 要先停进程，再重新声明`,
    search_lock: `搜索的单次价格没有锁定（clo search lock --provider ${provider} --confirm-price）`,
    search_key: `.env 里没有 ${name}，或它和 .env 里别的 Key（对话的、另一个搜索接口的、探测用的）是同一个。搜索要单独一个 Key`,
    search_process_key: `运行中的可洛进程拿的不是 .env 里这个 ${name}，或没有拿到搜索 Key。改过 .env 要先 clo stop 再 clo start`,
  };
};

// keyName: the .env name of the active kind's Key. facts: what gatherLiveFacts found, for short codes only.
// searchProvider: config.json's; a provider on an attested cap has its own wording for the search codes.
// start: the command that starts the bot here (startHint), for the heartbeat code.
function liveHint(code, failed, hasKey, keyName = KEY_ENV.openrouter, facts = {}, searchProvider = SEARCH_OFF, start = 'clo start') {
  if (searchAttested(searchProvider)) {
    const hint = searchLiveHints(searchProvider)[code];
    if (hint) return hint;
  }
  if ((code === 'key_readable' || code === 'key_valid') && !hasKey) return `.env 里没有 ${keyName}`;
  // Only live lets her try again by herself, so here waiting ends nothing (ledger.js paidTrialState).
  if (code === 'no_paid_pause' && facts.paidPaused === 'provider_fail' && keyName === KEY_ENV.anthropic) return '付费已暂停（provider_fail，主模型连续失败）。在 dry-run 下她不会自己再试：先 clo budget clear-pause（有没收到用量的记录时，在它之前先 clo budget accept-unsettled），再重新 clo mode live';
  if (code === 'reconciled' && failed.includes('gateway_key')) {
    return '这次没有对账：可洛进程用的 Key 和 .env 对不上时不对账，先解决 gateway_key';
  }
  if (code === 'gateway_key') return `运行中的可洛进程还没有记录 .env 里这个 ${keyName}。刚启动的进程要先连接完成，等 clo status 显示已连接再试。如果已经连上，它用的就不是这个 Key：进程的环境在启动时固定，改过 .env 要先 clo stop 再 clo start`;
  if (code === 'heartbeat') return `可洛进程没有在运行，或还没收到过 READY（先在 dry-run 下 ${start}）`;
  // The checker's problems are short codes it made itself, never provider text.
  if (code === 'key_valid' && facts.providerRulesRecorded === false) return '没有检查：这个接口进入 live 的项目规则还没有记录，记录之前不把 Key 发给接口';
  if (code === 'key_valid' && facts.keyProblems?.length) return `${LIVE_HINTS.key_valid}（${facts.keyProblems.join('、')}）`;
  if (code === 'search_key_limit' && facts.searchKeyRead === 'skipped') return '没有检查：搜索进入 live 的项目规则还没有记录、D3 没有记录，或搜索 Key 本身不合格。这些解决之前不把搜索 Key 发给 OpenRouter';
  if (code === 'search_key_limit') return facts.searchKeyLimitHint ?? LIVE_HINTS[code];
  if (code === 'd3' && facts.d3Unsettled) return `${LIVE_HINTS.d3}。${D3_UNSETTLED}`;
  return LIVE_HINTS[code] ?? '';
}

export function policyPasses(ctx, cfg) {
  try {
    const { effective } = renderAll(ctx, cfg);
    const policy = loadPolicy(effective.contentPolicy);
    const text = readFileSync(join(ctx.paths.repoRoot, 'policy', 'self-test-ok.zh.txt'), 'utf8');
    const prompt = readFileSync(effective.contentPolicy.policyFile, 'utf8');
    if (!checkSentinels(prompt, effective.contentPolicy.version).ok) return false;
    return text.split(/\r?\n/).filter(Boolean).every((line) => !policy.check(line).hit);
  } catch {
    return false;
  }
}

// D3 comes first: until it is recorded, this does not contact the provider at all. The provider is config.json's, and
// each check runs by its kind's capabilities: OpenRouter reads its Key; a kind whose Key cannot be read checks the
// attested hard cap's Key binding and that the Key can read both locked models, the last only once the kind's
// project rules are recorded. rulesRecorded: the registry's record; a test passes its own to reach the recorded branch.
// Warnings a passing doctor report would not print, shown by start and mode live.
const SHOWN_WARNINGS = ['env_old_names', 'env_duplicates', 'parent_proxy'];
export function shownNotes(report) {
  return report.checks.filter((c) => !c.ok && SHOWN_WARNINGS.includes(c.id)).map((c) => `提醒：${c.detail}`);
}

const searchAttested = (provider) => searchCapsOf(provider)?.hardCap === 'attested';

// Every Key name .env may hold: the chat kinds', the search providers' and the probes'. A search Key has to differ from
// all the others. Names only; the probes' Keys are read here to compare, never handed to anything.
const ALL_KEY_ENVS = Object.freeze([...new Set([...Object.values(KEY_ENV), ...Object.values(SEARCH_KEY_ENVS), 'CLO_TEST_API_KEY', 'CLO_TEST_ANTHROPIC_API_KEY', ...Object.values(SEARCH_PROBE_KEY_ENV)])]);

// What one search is held at on this provider and lock, as the ledger computes it; null when it cannot be priced.
// primaryPrice: the locked primary model's price, which an inline search's hold needs (its result tokens are input).
// The inline search is billed on the Anthropic chat request, so its hold carries the US-only rate as the ledger's does.
function searchHoldOf(provider, lock, maxTokens, primaryPrice = null) {
  try {
    const micros = searchHoldMicros({ provider, price: lock?.price, maxTokens: maxTokens ?? SEARCH_DEFAULTS.maxTokens }, { inputTokens: SEARCH_HOLD_INPUT_TOKENS, primaryPrice });
    return searchInline(provider) ? Math.ceil(micros * GEO_US_MULTIPLIER) : micros;
  } catch {
    return null;
  }
}

// Search's facts, while it is on. On OpenRouter its Key goes to /key only once nothing else refuses search live: its
// project rules recorded (searchRules), D3 recorded and the Key itself fit. On a provider whose Key cannot be read
// nothing is sent at all, whatever searchRules says: the fact is whether the attested Key is the one in .env. Values
// are compared, never printed.
async function gatherSearchFacts(ctx, cfg, store, facts, secrets, searchRules) {
  const provider = searchProviderOf(cfg);
  const lock = readSearchLock(ctx.paths, provider);
  const eff = readEffective(ctx);
  facts.searchAckMatches = cfg.acks?.search?.provider === provider && store.getControl(SEARCH_ENABLED_CONTROL) === provider;
  facts.searchLocked = searchLockUsable(lock, SEARCH_LOCK_ID[provider], provider);
  facts.searchHoldMicros = facts.searchLocked ? searchHoldOf(provider, lock, eff?.search?.maxTokens, eff?.models?.primary?.price) : null;
  if (searchInline(provider)) {
    // No Key of its own and nothing to read: it is billed on the chat Key, under the chat provider's hard cap.
    facts.searchKeyOk = true;
    facts.searchProcessKeyMatches = true;
    facts.searchKey = null;
    facts.searchKeyRead = 'unsupported';
    return;
  }
  const keyName = SEARCH_KEY_ENVS[provider];
  const key = (keyName && secrets[keyName]) || null;
  facts.searchKeyOk = Boolean(key) && sharedSecretNames(secrets, keyName).length === 0;
  facts.searchProcessKeyMatches = Boolean(key) && store.getControl(SEARCH_KEY_CONTROL) === store.key(key);
  facts.searchKey = null;
  if (searchCapsOf(provider)?.keyReadable !== true) {
    // No ledger is built: there is no read to make, and no /key request ever goes to this provider.
    facts.searchKeyRead = 'unsupported';
    const control = store.getControl(searchCapControlKey(provider));
    facts.searchCapKeyMatches = Boolean(key) && control !== null && control === store.key(key);
    return;
  }
  facts.searchKeyRead = 'skipped';
  if (searchRules(provider) !== true || !d3InForce(cfg, facts.d3Set) || !facts.searchKeyOk) return;
  const ledger = createLedger({ store, getEffective: () => eff, fetch: ctx.fetch, getKey: () => null, getSearchKey: () => key, log: ctx.log, now: ctx.now });
  try {
    facts.searchKey = await ledger.readSearchKey();
    facts.searchKeyRead = 'ok';
  } catch (err) {
    facts.searchKeyRead = 'failed';
    // The ledger's own short text, never the provider's: an HTTP status, a missing usage figure, or anything else.
    const m = /^search key read failed: (HTTP \d{3}|no daily usage figure)$/.exec(String(err?.message ?? ''));
    facts.searchKeyReadProblem = m ? m[1] : 'network';
  }
  facts.searchKeyLimitHint = searchKeyLimitHint(cfg, facts);
}

// The last light reconciliation the bot stored, or null when there is none or it does not read as one.
function searchLastRead(store) {
  try {
    const v = JSON.parse(store.getControl(SEARCH_LAST_READ) ?? 'null');
    const ok = v && /^\d{4}-\d{2}-\d{2}$/.test(v.day) && Number.isSafeInteger(v.providerMicros) && Number.isSafeInteger(v.localMicros);
    return ok ? v : null;
  } catch {
    return null;
  }
}

// Which part of search_key_limit failed, in the order the check reads them. The amounts are the Key's limit and the
// config's; neither is a secret. Null when nothing specific can be said.
function searchKeyLimitHint(cfg, facts) {
  if (facts.searchKeyRead === 'failed') {
    const why = facts.searchKeyReadProblem;
    if (why === 'no daily usage figure') return '读到了搜索 Key 的信息，但里面没有当日用量（usage_daily），没法对账';
    if (/^HTTP \d{3}$/.test(why ?? '')) return `读搜索 Key 的信息失败：${why}。401 多半是 Key 填错或已删除`;
    return '读搜索 Key 的信息失败：没连上 OpenRouter 或超时。过一会儿再试';
  }
  const sk = facts.searchKey;
  if (facts.searchKeyRead !== 'ok' || !sk) return null;
  const usd = (micros) => `$${(micros / 1e6).toFixed(2)}`;
  const want = cfg.budget?.searchKeyDailyLimitUsd;
  if (typeof sk.limitMicros !== 'number') return '搜索 Key 在 OpenRouter 上没有设限额。给它设每日限额，和 config.json 的 budget.searchKeyDailyLimitUsd 一样';
  if (sk.limitReset !== 'daily') {
    const reset = typeof sk.limitReset === 'string' && /^[a-z]{1,12}$/.test(sk.limitReset) ? sk.limitReset : '没有';
    return `搜索 Key 的限额（${usd(sk.limitMicros)}）不是每天重置的（读到的重置方式：${reset}）。在 OpenRouter 上把它改成每天重置`;
  }
  if (typeof want === 'number' && Math.round(want * 1e6) !== sk.limitMicros) return `搜索 Key 在 OpenRouter 上的每日限额是 ${usd(sk.limitMicros)}，config.json 的 budget.searchKeyDailyLimitUsd 是 $${want}。两边要一样，改其中一边`;
  if (typeof facts.searchHoldMicros === 'number' && sk.limitMicros < facts.searchHoldMicros) return `搜索 Key 的每日限额（${usd(sk.limitMicros)}）不够一次搜索的预留`;
  return null;
}

export async function gatherLiveFacts(ctx, cfg, { rulesRecorded = providerRulesRecorded, searchRules = searchRulesRecorded } = {}) {
  const facts = { now: ctx.now(), env: ctx.env };
  const provider = providerOfConfig(cfg);
  const kind = provider?.kind ?? null;
  const report = runDoctor(ctx, { level: CONFIG_LEVEL });
  facts.doctorOk = report.ok;
  facts.doctorNotes = shownNotes(report);
  // No settled set: no D3 can be recorded yet (d3Records.js).
  facts.d3Set = d3SetOfConfig(ctx, cfg);
  facts.d3Unsettled = !facts.d3Set;
  facts.policyOk = policyPasses(ctx, cfg);
  facts.modelsLocked = Boolean(kind && usableLock(cfg, readModelsLock(ctx.paths, kind), kind));
  // From the registry by kind, never from a file.
  facts.providerRulesRecorded = Boolean(kind) && rulesRecorded(kind) === true;
  // ledger.holdMicros('reply_required') itself, on the effective file just rendered, so the ledger's own hold rule
  // applies. Without a price it is null, and 'models' or the ledger refuses anyway.
  facts.requiredHoldMicros = requiredHoldMicros(readPricedEffective(ctx));
  const secrets = parseEnvFile(ctx.paths.envFile, ALL_KEY_ENVS);
  const envKey = kind ? (secrets[KEY_ENV[kind]] ?? null) : null;
  return withStoreAsync(ctx, async (store) => {
    const number = (k) => {
      const v = store.getControl(k);
      return v === null ? null : Number(v);
    };
    facts.heartbeatAt = number('heartbeat_at');
    const running = store.getControl('gateway_key');
    facts.gatewayKeyMatches = Boolean(envKey) && running === store.key(envKey);
    facts.lastReadyAt = number('last_ready_at');
    facts.key = null;
    facts.reconciled = false;
    facts.hardCapKeyMatches = false;
    facts.keyValid = false;
    if (provider?.caps.keyReadable === true) {
      if (d3InForce(cfg, facts.d3Set) && envKey) {
        const ledger = createLedger({ store, getEffective: () => readEffective(ctx), fetch: ctx.fetch, getKey: () => envKey, log: ctx.log, now: ctx.now });
        try {
          facts.key = await ledger.readKey();
          // The baseline belongs to the Key that spends. Reconciling with another one would read as a Key change.
          if (facts.gatewayKeyMatches) facts.reconciled = (await ledger.reconcile(ctx.now())).ok;
        } catch {
          facts.key = null;
        }
      }
    } else if (provider) {
      // The attestation is bound to one Key: the one in .env and, while a process is recorded, the one it holds. Mode
      // can turn live under a running process without a new start.
      const control = store.getControl(hardCapControlKey(kind));
      const recorded = readPidRecord(ctx.paths) !== null;
      facts.hardCapKeyMatches = Boolean(envKey) && control !== null && control === store.key(envKey) && (!recorded || running === control);
      // A real check of the Key only once its kind may go live: with no project rules recorded, live is refused
      // anyway, so the Key does not reach the provider for nothing.
      if (facts.providerRulesRecorded && d3InForce(cfg, facts.d3Set) && envKey && kind === 'anthropic') {
        const checked = await checkAnthropicModels({ fetch: ctx.fetch, baseUrl: provider.baseUrl, key: envKey, models: anthropicModelChecks(cfg) });
        facts.keyValid = checked.ok === true;
        facts.keyProblems = checked.problems;
      }
    }
    facts.paidPaused = store.getControl('paid_paused');
    if (searchOnInConfig(cfg)) await gatherSearchFacts(ctx, cfg, store, facts, secrets, searchRules);
    return facts;
  });
}

// The one way into live: every precondition of the list, then the write. Returns { ok, already, failed, lines }:
// lines is the refusal as clo mode live prints it. source: who asked ('upgrade' when clo upgrade restores the mode the
// install had before; DECISIONS.md, 用户定的（2026-12-11，clo upgrade）); it goes into the log and nowhere else.
export async function tryEnterLive(ctx, { source = null, notes = (line) => ctx.out(line) } = {}) {
  // A directory that moved out never goes live again: its state is somewhere else now.
  assertNotMovedOut(ctx, (state) => movedOutMessage(state, { refused: LIVE_REFUSED }));
  let cfg = readConfig(ctx);
  if (cfg.mode === 'live' && readEffective(ctx)?.mode === 'live') return { ok: true, already: true, failed: [], lines: [] };
  // Before anything is written: the checks below read the Key over the network.
  assertNoEnvProxy(ctx);
  const dry = { ...cfg, mode: 'dry-run' };
  assertValid(ctx, dry);
  assertNoRecordedGateway(ctx);
  // A hand-edited 'live' goes first, or a refusal below would leave a config that apply and start both refuse.
  if (cfg.mode !== 'dry-run') writeConfig(ctx, dry);
  // acks.d3 made the record of the set in use (d3Records.js): a single one from before the records is filed under the
  // set it applied to, or dropped; a text that is no set's record does not count.
  const settled = settleD3Config(ctx, dry);
  for (const line of settled.lines) notes(line);
  cfg = { ...cfg, acks: settled.cfg.acks };
  // Fresh render first, so doctor and the ledger read this config and not a stale one.
  apply(ctx, settled.cfg);
  const facts = await gatherLiveFacts(ctx, cfg);
  for (const line of facts.doctorNotes) notes(line);
  facts.d3Set = settled.set;
  const result = livePreconditions(cfg, facts);
  if (!result.ok) {
    const lines = [];
    const keyName = KEY_ENV[activeKindOf(cfg)] ?? KEY_ENV.openrouter;
    const hasKey = Boolean(parseEnvFile(ctx.paths.envFile)[keyName]);
    const pending = upgradeUnfinished(ctx);
    for (const code of result.failed) {
      let hint = liveHint(code, result.failed, hasKey, keyName, facts, searchProviderOf(cfg), startHint(ctx));
      if (code === 'identity' && pending) hint = `${hint}。切换版本后身份还没核对：clo upgrade --continue`;
      lines.push(`  ${code}：${hint}`);
    }
    const hint = hasKey ? '' : renamedKeyHint(renamedEnvNames(ctx.paths.envFile), [keyName]);
    if (hint) lines.push(hint);
    ctx.log('cli_mode_refused', { count: result.failed.length, ...(source ? { source } : {}) });
    return { ok: false, already: false, failed: result.failed, lines };
  }
  const next = { ...cfg, mode: 'live' };
  assertApplicable(ctx, next, { allowLive: true });
  writeConfig(ctx, next);
  withStore(ctx, (store) => store.clearDiscovery());
  apply(ctx, next, { allowLive: true });
  ctx.log('cli_mode', { state: 'live', ...(source ? { source } : {}) });
  // A group not yet told is no refusal (decision of 2026-12-14): it answers only owner commands and /clo notice.
  const untold = untoldGroups(ctx, next);
  if (untold.length) notes(`这些群还没告知：${untold.join('、')}。live 下它们只回 owner 命令和 /clo notice，别的消息都不回。在群里 @可洛 发 /clo notice，或你本人告知后 clo group notice-done <群>。`);
  return { ok: true, already: false, failed: [], lines: [] };
}

// An upgrade that is not finished here (clo upgrade --continue pending) would put back the mode the install had before
// it. A clo mode the owner runs after the switch is the later word: --continue then leaves the mode alone.
function noteModeSettled(ctx) {
  try {
    if (settleUpgradeMode(ctx)) ctx.out('还有没收尾的版本切换（clo upgrade --continue）：模式以你这次定的为准，收尾时不会再改。');
  } catch {
    ctx.err('注意：没能记下“模式已由你定过”。还有没收尾的版本切换，之后的 clo upgrade --continue 可能把模式改回切换前的样子：运行完它以后用 clo mode show 核对。');
  }
}

// D3 missing and a terminal there: the §4.2 points, and the owner types the decision. Not inside tryEnterLive, which
// clo upgrade also runs; clo run and systemd never get here. Without a terminal the refusal below names d3 as before.
function askD3BeforeLive(ctx) {
  if (!ctx.interactive) return;
  assertNotMovedOut(ctx, (state) => movedOutMessage(state, { refused: LIVE_REFUSED }));
  const cfg = readConfig(ctx);
  if (cfg.mode === 'live' && readEffective(ctx)?.mode === 'live') return;
  promptD3IfMissing(ctx);
}

async function cmdModeLive(ctx) {
  askD3BeforeLive(ctx);
  const r = await tryEnterLive(ctx);
  if (r.already) {
    ctx.out('已经是 live。');
    noteModeSettled(ctx);
    return 0;
  }
  if (!r.ok) {
    ctx.out('拒绝进入 live，以下条件未满足：');
    for (const line of r.lines) ctx.out(line);
    return 1;
  }
  ctx.out('已进入 live。可洛会回复准入群里的 @，这会产生费用。暂停：clo pause --all');
  noteModeSettled(ctx);
  return 0;
}

function cmdModeDryRun(ctx) {
  // First, and on its own: nothing that can go wrong below may keep the bot replying.
  forceEffectiveDryRun(ctx);
  try {
    const cfg = { ...readConfig(ctx), mode: 'dry-run' };
    writeConfig(ctx, cfg);
    printWarnings(ctx, cfg);
    apply(ctx, cfg);
  } catch (e) {
    if (!readEffective(ctx)) throw e;
    throw new CliError(`已经进入 dry-run：不调用模型，不发送。但配置没有更新完：\n${e.message}`);
  }
  ctx.log('cli_mode', { state: 'dry-run' });
  ctx.out('已切到 dry-run：不调用模型，不发送。');
  noteModeSettled(ctx);
  return 0;
}

async function cmdMode(ctx, { positional }) {
  const sub = positional[0] ?? 'show';
  if (sub === 'show') {
    const cfg = readConfig(ctx);
    ctx.out(`config.json：${cfg.mode}；生效中：${readEffective(ctx)?.mode ?? '未生成'}`);
    return 0;
  }
  if (sub === 'live') return cmdModeLive(ctx);
  if (sub === 'dry-run') return cmdModeDryRun(ctx);
  throw new CliError(`不认识的模式：${sub}`);
}

// --- pause, resume ---

function pauseTarget(ctx, flags) {
  if (flags['--group'] && flags['--all']) throw new CliError('--group 和 --all 只能选一个。');
  if (typeof flags['--group'] === 'string') return { group: groupByLabel(readConfig(ctx), flags['--group']) };
  return { all: true };
}

function cmdPause(ctx, { flags }) {
  const target = pauseTarget(ctx, flags);
  withStore(ctx, (store) => {
    if (target.group) {
      const groupKey = store.key(target.group.id);
      store.setControl(`group_paused:${groupKey}`, 'console', 'cli');
      ctx.log('cli_pause', { groupKey });
      ctx.out(`已暂停群 ${target.group.group.label}。`);
    } else {
      store.setControl('global_paused', 'console', 'cli');
      ctx.log('cli_pause', { kind: 'global' });
      ctx.out('已全局暂停。暂停期间固定句也不发。');
    }
  });
  return 0;
}

// A resume reaches further than it looks: whatever pauseTarget cannot read would mean every group.
function assertResumeArgs(positional, flags) {
  const names = Object.keys(flags);
  const known = names.every((n) => ['--group', '--all', '--interject'].includes(n));
  const groupNamed = flags['--group'] === undefined || typeof flags['--group'] === 'string';
  const interjectAlone = flags['--interject'] === undefined || (flags['--interject'] === true && names.length === 1);
  if (positional.length > 0 || !known || !groupNamed || !interjectAlone) {
    throw new CliError('resume 的写法：clo resume、clo resume --all、clo resume --group <群> 或 clo resume --interject。这次什么都没有恢复。');
  }
}

function cmdResume(ctx, { positional, flags }) {
  assertResumeArgs(positional, flags);
  if (flags['--interject']) {
    withStore(ctx, (store) => store.delControl('interject_paused'));
    ctx.log('cli_resume', { kind: 'interject' });
    ctx.out('已解除插话暂停。');
    return 0;
  }
  const target = pauseTarget(ctx, flags);
  withStore(ctx, (store) => {
    if (target.group) {
      const groupKey = store.key(target.group.id);
      store.delControl(`group_paused:${groupKey}`);
      ctx.log('cli_resume', { groupKey });
      ctx.out(`已恢复群 ${target.group.group.label}。`);
    } else {
      store.delControl('global_paused');
      ctx.log('cli_resume', { kind: 'global' });
      ctx.out('已解除全局暂停。分群暂停和付费暂停不受影响。');
    }
  });
  return 0;
}

// --- status ---

function cmdStatus(ctx, { flags }) {
  const report = collectStatus(ctx);
  if (flags['--json']) ctx.out(JSON.stringify(report, null, 2));
  else ctx.out(formatStatus(report));
  // Exactly what was shown: all of them under --json, the newest STATUS_ALERTS_SHOWN as text.
  const shown = flags['--json'] ? (report.db?.alerts ?? []) : shownAlerts(report.db?.alerts ?? []);
  if (flags['--ack'] && shown.length) {
    withStore(ctx, (store) => store.ackAlerts(shown.map((a) => a.id)));
    // Standard output stays one JSON document under --json.
    (flags['--json'] ? ctx.err : ctx.out)(`已把 ${shown.length} 条告警标记为已读。`);
  }
  return 0;
}

// --- group, owner ---

// How the group was told, as the last line of clo group notice-show. shownStamp: the stamp of the parts printed above
// it, or null when none were. A /clo notice record whose stamp is that one sent exactly those parts. "same" with another
// stamp can only be a group told while its search or pictures were on and since turned off (noticeCovers allows no
// other difference): it was sent that variant's text, which has not changed.
function noticeToldSentence(t, shownStamp) {
  if (!t?.told) return '这个群：还没有告知（live 下只回 owner 命令和 /clo notice）。';
  if (t.by === 'owner') return '这个群：已告知（你本人告知的，用的是你自己的话，程序不知道内容）。';
  const how = `这个群：已告知（/clo notice${t.at === null ? '' : `，${journalClock(t.at)}`}）。`;
  if (shownStamp && t.stamp === shownStamp) return `${how}当时发的就是上面这几段。`;
  if (t.text === 'same') return shownStamp
    ? `${how}当时这个群的搜索或看图开着，发的是那种设置下的文字，和上面的不同；那一版文字之后没有改过。`
    : `${how}告知文字那之后没有改过。`;
  if (t.text === 'changed') return `${how}那之后告知文字改过，当时发的和现在的不一样。已告知的记录没有动，重不重发由你定。`;
  if (t.stamped) return `${how}现在的告知文字读不出来，那之后改没改过比不了。`;
  return `${how}当时发的文字没有记下来（记下来是这个版本才有的），那之后改没改过不知道。`;
}

// clo group notice-show [<群>]: what /clo notice would send in a group now, part by part, and how the group was told.
// The parts come from noticePartsOf, the function the exit sends from, on the effective file the bot reads, so what is
// printed is what would go out. Read-only: nothing is sent, written or logged, and clo.db is opened read-only. The
// exit's content check, its send limits and the passive window are not run here; the last line says so.
function cmdGroupNoticeShow(ctx, cfg, positional) {
  const entries = positional[1] === undefined
    ? Object.entries(cfg.qq.groups ?? {})
    : [groupByLabel(cfg, positional[1])].map(({ id, group }) => [id, group]);
  if (entries.length === 0) {
    ctx.out('没有群。空列表表示全部关闭。');
    return 0;
  }
  const { effective: eff, lines, groups: toldOf } = noticeTold(ctx, cfg);
  for (const [id, g] of entries) {
    let shownStamp = null;
    const cannot = (why) => ctx.out(`群 ${g.label}：现在发不出告知：${why}。`);
    const inEffective = Boolean(eff?.qq?.enabled && eff.qq.groups && Object.hasOwn(eff.qq.groups, id));
    const variant = inEffective ? noticeVariantOf(eff, id) : null;
    const filled = !lines ? { parts: null, reason: 'notice_unreadable' } : !variant ? { parts: null, reason: 'unknown_variant' } : noticePartsOf(lines, variant);
    // The most parts one notice may have, as the exit counts it (sendNotice): a reply's parts, and what a group and
    // the account may be sent in a minute.
    const maxParts = inEffective ? Math.min(eff.qq.maxPartsGroup, eff.limits.sendGroupPerMin, eff.limits.sendAccountPerMin) : 0;
    if (!eff) cannot('读不到运行配置（还没有生成，或这个版本读不了），先 clo apply');
    else if (!inEffective) cannot('运行配置里没有这个群（QQ 没有启用，或改了 config.json 之后还没有 clo apply）');
    else if (!filled.parts) cannot(SEND_REASONS[filled.reason] ?? filled.reason);
    else if (!noticeFits(filled.parts, { maxParts, maxPartChars: eff.qq.maxPartChars })) {
      cannot(`${SEND_REASONS.notice_too_long}（现在是 ${filled.parts.length} 段，最长的一段 ${Math.max(...filled.parts.map((p) => [...p].length))} 字；最多 ${maxParts} 段，每段最多 ${eff.qq.maxPartChars} 字）`);
    } else {
      const { parts } = filled;
      shownStamp = noticeStampOf(parts);
      const setting = `对话接口 ${variant.chat}，这个群的搜索 ${variant.search === 'none' ? '关' : variant.search}，看图 ${variant.images ? '开' : '关'}；主模型 ${displayNameOf(variant.models.primary)}，判定模型 ${displayNameOf(variant.models.decision)}`;
      ctx.out(eff.mode === 'live'
        ? `群 ${g.label}：现在 owner 在群里 @可洛 发 /clo notice，她会回下面 ${parts.length} 段（${setting}）。文字标记 ${shownStamp}。`
        : `群 ${g.label}：现在是 dry-run，/clo notice 不会发出。到了 live，按现在的设置她会回下面 ${parts.length} 段（${setting}）。文字标记 ${shownStamp}。`);
      parts.forEach((p, i) => {
        ctx.out(`—— 第 ${i + 1} 段（${[...p].length} 字，上限 ${eff.qq.maxPartChars}）——`);
        ctx.out(p);
      });
      ctx.out(`—— 以上 ${parts.length} 段 ——`);
      ctx.out(eff.qq.groups[id].memberLine === true
        ? `每个成员第一次得到她的回答时，那条回复末尾另加一行：${lines.memberLine}`
        : `这个群的提示行关着：成员第一次得到她的回答时，回复末尾不加那一行（clo group set ${g.label} --member-line on 打开）。`);
    }
    ctx.out(noticeToldSentence(toldOf.get(id), shownStamp));
  }
  ctx.out('这些告知文字还是草稿，你还没有确认过。真发的时候还要过内容检查、发送限额和 QQ 的回复期限，这里都没有查；这条命令什么都不发，什么都不改。');
  return 0;
}

// What the group's kept rows say about plain messages reaching her, for the text below. It never fails the command: the
// switch is already saved.
function plainSeenText(ctx, cfg, groupId) {
  let reach = null;
  try {
    reach = withJournal(ctx, (db) => (db ? groupReach(db, cfg, { at: ctx.now(), eventDays: settingsOf(ctx).eventDays }) : null));
  } catch {
    return '这个群的消息记录现在读不了，看不出有没有收到过不带 @ 的消息。';
  }
  const last = reach?.get(groupId)?.lastOrdinaryAt ?? null;
  if (last === null) return '还留着的记录里，这个群没有一条不带 @ 的消息：群主可能没有开，也可能只是没人说话。没开的话，请群主先开。';
  return `还留着的记录里，这个群最近一条不带 @ 的消息在 ${journalClock(last)}，那时是开着的。`;
}

// Printed when a group's follow-up switch is turned on: what it does, what it needs, what to tell the members, and that
// the group stays told.
function followUpText(ctx, cfg, groupId) {
  const minutes = FOLLOWUP_WINDOW_MS / 60000;
  return [
    `追问已打开：她在这个群回答某人之后 ${minutes} 分钟内，那个人接着说的话不用再 @。像是接着说的话先交给判定模型看是不是在接着问她，是才回答，照常花钱（引用别人、@ 别人、只有表情的不看）。最多连着 ${FOLLOWUP_MAX_IN_ROW} 次；判定说不是，或她自己选择不说话，就要重新 @ 她。不回答、出错或额度不够时都不出声。`,
    `只在群主开了“获取群内全部消息”（全量消息）的群里起作用：没开时，不带 @ 的话到不了她。${plainSeenText(ctx, cfg, groupId)}`,
    `可以这样告诉群友：她回答你之后，${minutes} 分钟内直接接着说就行，不用再 @，也不要引用谁的话。`,
    '打开追问不清除这个群的“已告知”。告知文字里现在多了一句追问的说明，建议在群里 @可洛 再发一次 /clo notice；是你本人告知的，请自己补上这一点。',
  ];
}

const toneName = (g) => TONE_NAMES[g.tone ?? 'steady'];

// Printed when a group's tone is set: what changes, and what never does whichever tone it has. No length is given in
// tokens or money: nobody has measured it.
function toneText(group) {
  if (group.tone !== 'playful') return [`群 ${group.label} 现在是稳重：和没有设过语气一样，从下一条消息起。`];
  return [
    `群 ${group.label} 现在是风趣，从下一条消息起，不用重启：闲聊以好玩为主，不等人先逗她；会接群里的梗，陪大家玩离谱的设定，被调侃了会还嘴。`,
    '不变的：内容范围，她坦诚自己是 AI，该不该接话，搜索、额度和权限；有人难过、有危险，或认真问医疗、法律、钱的事，她照旧认真说。',
    '危险消息（包括同一个人之后一小时内说的，和引用了这种话的）和命中本地规则的消息，程序不给她这段语气。别的认真场合靠她自己判断，不能保证每次都对。',
    `每次回答会多发一小段文字给模型，多花一点钱。不清除这个群的“已告知”，也不用重新记录 D3。不合适就 clo group set ${group.label} --tone 稳重 换回来。`,
  ];
}

function cmdGroup(ctx, { positional, flags }) {
  const sub = positional[0];
  const cfg = readConfig(ctx);
  assertValid(ctx, cfg);
  const qq = cfg.qq;
  if (sub === 'list') {
    const entries = Object.entries(qq.groups ?? {});
    if (entries.length === 0) ctx.out('没有群。空列表表示全部关闭。');
    // How each group was told, and whether the text /clo notice sent has changed since (journal.mjs noticeTold, read-only).
    const toldOf = entries.length ? noticeTold(ctx, cfg).groups : new Map();
    for (const [id, g] of entries) {
      const told = toldWords(toldOf.get(id), g.label) ?? '否';
      ctx.out(`${g.label}\t${maskId(id)}\t插话 ${g.interject ? '开' : '关'}\t点名 ${g.nameMention ? '开' : '关'}\t显示名 ${g.displayNames === true ? '开' : '关'}\t搜索 ${g.search === true ? '开' : '关'}\t看图 ${g.images === true ? '开' : '关'}\t追问 ${g.followUp === true ? '开' : '关'}\t语气 ${toneName(g)}\t已告知 ${told}\t提示行 ${g.memberLine === false ? '关' : '开'}\towner ${(qq.owner?.groupMember?.[id] ?? []).length}`);
    }
    return 0;
  }
  if (sub === 'notice-show') return cmdGroupNoticeShow(ctx, cfg, positional);
  if (sub === 'pair') return cmdGroupPair(ctx, cfg, positional, flags);
  if (sub === 'add') {
    if (cfg.mode === 'live') throw new CliError('live 下不能加群：新群会立刻被准入，而告知还没做。先 clo mode dry-run。');
    const label = need(positional[1], '群的名称');
    const id = need(flags['--id'], ' --id');
    addGroupTo(cfg, label, id);
    saveAndApply(ctx, cfg);
    ctx.out(`已加入群 ${label}（${maskId(id)}）。插话、点名和显示名默认关闭。还需要 clo owner add ${label} --id <成员ID>。`);
    return 0;
  }
  if (sub === 'remove') {
    const { id, group } = groupByLabel(cfg, need(positional[1], '群的名称'));
    if (cfg.mode === 'live' && qq.allowedGroupIds.every((g) => g === id)) throw new CliError('live 下不能移除最后一个群：live 至少要有一个群。先 clo mode dry-run，再移除。');
    delete qq.groups[id];
    qq.allowedGroupIds = qq.allowedGroupIds.filter((g) => g !== id);
    if (qq.owner?.groupMember) delete qq.owner.groupMember[id];
    saveAndApply(ctx, cfg);
    clearBotNotices(ctx, id);
    ctx.out(`已移除群 ${group.label}。之后这个群的消息在 gate 第一步就丢弃。它的告知记录和提示过的成员名单（只有加盐哈希）也已删除。`);
    return 0;
  }
  if (sub === 'set') {
    const { id: groupId, group } = groupByLabel(cfg, need(positional[1], '群的名称'));
    if (flags['--interject'] === undefined && flags['--name-mention'] === undefined && flags['--display-names'] === undefined && flags['--search'] === undefined && flags['--images'] === undefined && flags['--member-line'] === undefined && flags['--follow-up'] === undefined && flags['--tone'] === undefined) throw new CliError('要指定 --interject、--name-mention、--display-names、--search、--images、--member-line、--follow-up 或 --tone。');
    if (flags['--member-line'] !== undefined) group.memberLine = onOff(flags['--member-line'], '--member-line');
    if (flags['--interject'] !== undefined) group.interject = onOff(flags['--interject'], '--interject');
    if (flags['--name-mention'] !== undefined) group.nameMention = onOff(flags['--name-mention'], '--name-mention');
    // Owner's decision, 2026-12-24: allowed in live, and the group stays told (its notice already says that plain messages
    // may go to the decision model).
    if (flags['--follow-up'] !== undefined) group.followUp = onOff(flags['--follow-up'], '--follow-up');
    // Owner's decision, 2026-12-25: allowed in live, and nothing is cleared: no new recipient and no new kind of data,
    // only the deployer's own text beside the prompt.
    if (flags['--tone'] !== undefined) {
      const tone = toneOfWord(flags['--tone']);
      if (!tone) throw new CliError('--tone 只能是 稳重 或 风趣（也可以写 steady 或 playful）。');
      // Steady is what a group without the field has, so the config goes back to what it was.
      if (tone === 'playful') group.tone = tone;
      else delete group.tone;
    }
    if (flags['--display-names'] !== undefined) group.displayNames = onOff(flags['--display-names'], '--display-names');
    // Decision D7: a group's search switch, on top of the global one. Turning it on sends this group's keywords to a new
    // recipient, so the group's notice is cleared and has to be given again; that cannot happen while live.
    let searchTurnedOn = false;
    if (flags['--search'] !== undefined) {
      const want = onOff(flags['--search'], '--search');
      searchTurnedOn = want && group.search !== true;
      if (searchTurnedOn && (cfg.mode === 'live' || readEffective(ctx)?.mode === 'live')) throw new CliError('live 下不能打开群的搜索：这个群的“已告知”会被清除，要重新告知。先 clo mode dry-run。');
      group.search = want;
      if (searchTurnedOn) group.noticeGiven = false;
    }
    // User's decision, 2026-12-22: reading pictures sends a new kind of data to the model provider, the same recipient
    // as before, so D3 stays and the group's notice is cleared, as turning search on does.
    let imagesTurnedOn = false;
    if (flags['--images'] !== undefined) {
      const want = onOff(flags['--images'], '--images');
      imagesTurnedOn = want && group.images !== true;
      if (imagesTurnedOn && (cfg.mode === 'live' || readEffective(ctx)?.mode === 'live')) throw new CliError('live 下不能打开群的看图：这个群的“已告知”会被清除，要重新告知。先 clo mode dry-run。');
      group.images = want;
      if (imagesTurnedOn) group.noticeGiven = false;
    }
    saveAndApply(ctx, cfg);
    if (searchTurnedOn || imagesTurnedOn) clearBotNotices(ctx, groupId);
    ctx.out(`群 ${group.label}：插话 ${group.interject ? '开' : '关'}，点名 ${group.nameMention ? '开' : '关'}，显示名 ${group.displayNames === true ? '开' : '关'}，搜索 ${group.search === true ? '开' : '关'}，看图 ${group.images === true ? '开' : '关'}，追问 ${group.followUp === true ? '开' : '关'}，语气 ${toneName(group)}。`);
    if (flags['--tone'] !== undefined) for (const line of toneText(group)) ctx.out(line);
    if (flags['--follow-up'] === 'on') for (const line of followUpText(ctx, cfg, groupId)) ctx.out(line);
    if (flags['--display-names'] === 'on') ctx.out('这个开关属于决策点 D5（告知和同意）：群友的显示名会发给主模型。开启前请先告知这个群。');
    if (imagesTurnedOn) ctx.out(`已清除这个群的“已告知”：@ 她、回复她或叫她名字的消息里带的图片和引用的图片，会下载到本机内存，再发给模型服务方。图片内容没有本地过滤：群友发了违规的图片，也会用你的 Key 发出去。每张图片最多约 4800 个输入 token。要不要按协议 §4.2 向平台报告，由你判断。要重新告知这个群：在群里 @可洛 发 /clo notice，或你本人按告知草稿告知后 clo group notice-done ${group.label}。`);
    if (searchTurnedOn) ctx.out(`已清除这个群的“已告知”：@ 和点名的消息会先发给判定模型决定要不要搜，检索词发给 ${SEARCH_RECIPIENTS[searchOnInConfig(cfg) ? searchProviderOf(cfg) : SEARCH_SONAR] ?? SEARCH_RECIPIENTS[SEARCH_SONAR]}。要重新告知这个群：在群里 @可洛 发 /clo notice，或你本人按告知草稿告知后 clo group notice-done ${group.label}。${searchOnInConfig(cfg) ? '' : '搜索全局还关着，这个开关现在不起作用（clo search enable）。'}`);
    return 0;
  }
  if (sub === 'notice-done') {
    const { group } = groupByLabel(cfg, need(positional[1], '群的名称'));
    group.noticeGiven = true;
    saveAndApply(ctx, cfg);
    ctx.out(`已记录：群 ${group.label} 已由你本人告知。告知有两种做法：你本人告知后这样记录，或在群里 @可洛 发 /clo notice，让可洛用固定文字被动回复，确认发出后自动记为已告知。`);
    return 0;
  }
  throw new CliError(USAGE);
}

// clo group pair (decision of 2026-12-17): a one-use code for the group and its owner, instead of arm, list, add and owner
// add. Live is allowed: a group not yet told answers owner commands and /clo notice only. The bot writes the group and
// member of a real @ with the right code (store.claimPairing); this command adds both, applies, and deletes the row.
const GROUP_LABEL = /^[^\s/\\]{1,32}$/;
const PAIR_POLL_MS = 1000;
const realSleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

async function cmdGroupPair(ctx, cfg, positional, flags) {
  const label = need(positional[1], '群的名称');
  if (!GROUP_LABEL.test(label)) throw new CliError('群的名称要 1 到 32 个字符，不能有空格和斜杠。');
  if (Object.values(cfg.qq.groups ?? {}).some((g) => g.label === label)) throw new CliError(`已经有叫 ${label} 的群了，换个名称。`);
  const maxMinutes = PAIRING_MAX_MS / 60000;
  const minutes = flags['--minutes'] === undefined ? maxMinutes : Number(flags['--minutes']);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > maxMinutes) throw new CliError(`--minutes 必须是 1 到 ${maxMinutes} 的整数。`);
  if (!cfg.qq.enabled) throw new CliError('QQ 没有启用（config.json 的 qq.enabled），可洛收不到配对码。');
  // The bot's heartbeat, not the PID record: a bot run by systemd or clo run counts the same.
  if (!collectStatus(ctx).heartbeatFresh) throw new CliError('可洛进程的心跳不新鲜（没在运行，或者还没连上），配对码没人收。先启动她，等 clo status 显示“心跳新鲜：是”再配对。');
  const code = String(randomInt(0, 1000000)).padStart(6, '0');
  const salt = randomBytes(16).toString('hex');
  const until = ctx.now() + minutes * 60000;
  withStore(ctx, (store) => store.armPairing({ label, salt, codeHash: pairingCodeHash(salt, code), untilMs: until }));
  ctx.log('cli_group_pair', { count: minutes });
  ctx.out(`配对码：${code}（${minutes} 分钟内有效，只能用一次，输错 ${PAIRING_MAX_TRIES} 次作废）。`);
  ctx.out(`用要当 owner 的那个 QQ 号，在要加的群里真实 @可洛（从成员列表里选她），发：/clo pair ${code}`);
  ctx.out('码不对时她不回话（这个群还不在名单里）。等着……（Ctrl+C 放弃，配对码随之作废）');
  // Ctrl+C takes the code back with it. A test runs without it.
  const onInt = () => {
    try {
      withStore(ctx, (store) => store.clearPairing());
    } finally {
      process.exit(130);
    }
  };
  if (!isTestMode(ctx.env)) process.once('SIGINT', onInt);
  try {
    const sleep = ctx.hooks?.sleep ?? realSleep;
    for (;;) {
      const row = withStore(ctx, (store) => store.readPairing());
      if (!row || row.label !== label) {
        ctx.out(ctx.now() >= until ? `${minutes} 分钟内没有收到正确的配对码，配对码已作废。` : `配对码作废了：输错了 ${PAIRING_MAX_TRIES} 次，或者被另一个 clo group pair 换掉了。`);
        return 1;
      }
      if (row.claimedAt !== null) return finishPairing(ctx, label, row);
      if (ctx.now() >= until) {
        withStore(ctx, (store) => store.clearPairing());
        ctx.out(`${minutes} 分钟内没有收到正确的配对码，配对码已作废。`);
        return 1;
      }
      await sleep(PAIR_POLL_MS);
    }
  } finally {
    process.removeListener('SIGINT', onInt);
  }
}

function finishPairing(ctx, label, row) {
  try {
    const cfg = readConfig(ctx);
    assertValid(ctx, cfg);
    const listed = cfg.qq.groups?.[row.groupId];
    if (listed) throw new CliError(`这个群已经在名单里了（名称 ${listed.label}），没有改配置。要加 owner 用 clo owner add ${listed.label} --id <成员ID>。`);
    if (Object.values(cfg.qq.groups ?? {}).some((g) => g.label === label)) throw new CliError(`等待期间已经有别的群叫 ${label} 了，没有改配置。换个名称再配对一次。`);
    addGroupTo(cfg, label, row.groupId);
    addOwnerTo(cfg, row.groupId, row.memberId);
    saveAndApply(ctx, cfg);
    ctx.out(`已加入群 ${label}（${maskId(row.groupId)}），owner 是发配对码的人（${maskId(row.memberId)}）。插话、点名、显示名和搜索默认关闭。`);
    ctx.out(cfg.mode === 'live'
      ? '她会在群里回一句“本群已加入”。告知之前她在这个群只回 owner 命令和 /clo notice：在群里 @可洛 发 /clo notice（告知文字还是草稿，先过目），或你本人告知后 clo group notice-done ' + label + '。'
      : '现在是 dry-run，她不在群里回话。进 live 之前先告知这个群：live 下 @可洛 发 /clo notice，或你本人告知后 clo group notice-done ' + label + '。');
    return 0;
  } finally {
    withStore(ctx, (store) => store.clearPairing());
  }
}

function cmdOwner(ctx, { positional, flags }) {
  if (positional[0] !== 'add') throw new CliError(USAGE);
  const cfg = readConfig(ctx);
  assertValid(ctx, cfg);
  const { id: groupId, group } = groupByLabel(cfg, need(positional[1], '群的名称'));
  const memberId = need(flags['--id'], ' --id');
  const list = addOwnerTo(cfg, groupId, memberId);
  saveAndApply(ctx, cfg);
  ctx.out(`群 ${group.label} 的 owner 现在有 ${list.length} 人。`);
  return 0;
}

// --- targets ---

function cmdTargets(ctx, { positional, flags }) {
  const sub = positional[0];
  if (sub === 'arm') {
    const cfg = readConfig(ctx);
    if (cfg.mode !== 'dry-run') throw new CliError('ID 采集只能在 dry-run 下开启。');
    const minutes = Number(flags['--minutes']);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 15) throw new CliError('--minutes 必须是 1 到 15 的整数。');
    withStore(ctx, (store) => store.armDiscovery(ctx.now() + minutes * 60000));
    ctx.log('cli_targets_arm', { count: minutes });
    ctx.out(`ID 采集开启 ${minutes} 分钟：只记录群 ID 和成员 ID，不记录正文和昵称。请在群里发一条消息。`);
    return 0;
  }
  if (sub === 'list') {
    const rows = withStore(ctx, (store) => store.listDiscovery());
    if (rows.length === 0) ctx.out('还没有采集到 ID。');
    const show = (id) => (flags['--reveal'] ? (id ?? '(无)') : maskId(id));
    for (const r of rows) ctx.out(`群 ${show(r.groupId)}\t成员 ${show(r.memberId)}\t${r.count} 次`);
    if (rows.length && !flags['--reveal']) ctx.out('要看完整 ID 才能填配置时，加 --reveal。输出别贴到聊天里。');
    return 0;
  }
  if (sub === 'clear') {
    withStore(ctx, (store) => store.clearDiscovery());
    ctx.out('已清空采集到的 ID，并关闭采集。');
    return 0;
  }
  throw new CliError(USAGE);
}

// --- budget ---

const ACCEPT_HINT = '想按预留额结清，用 clo budget accept-unsettled。';

// The hard-cap pause sits beside paid_paused, and neither budget command lifts it.
// The per-provider cap pause, said by its value. search_hard_cap: the declaration does not match the Key or is incomplete,
// and only a new `clo ack search-cap` lifts it. search_rules: the declaration is fine, but this build has not recorded
// the rules for this provider in live (no provider is in that state now; the code stays for one added later); a new declaration removes the record, and the next live start sets it again.
function searchCapPauseText(provider, code) {
  if (code === SEARCH_CAP_CODES.rules) {
    return `${provider} 的搜索在 live 下暂停（${code}），回答照常。这个搜索接口进入 live 的项目规则在这个版本里没有记录，live 下不搜索；声明本身没有问题，重新声明也不会让它在 live 里搜索。要 live 里搜索，换回 openrouter-sonar。`;
  }
  return `搜索的硬上限声明没有通过核对（${code}），搜索已暂停，回答照常。只有在 dry-run、进程停止时重新 clo ack search-cap ${provider} 才解除。`;
}

function hardCapNote(snap) {
  return snap.hardCapPaused ? `另外，${snap.provider} 接口的硬上限未核实（${snap.hardCapPaused}），付费工作仍暂停；只有重新 clo ack hard-cap 才解除。` : '';
}

function cmdBudget(ctx, { positional }) {
  const sub = positional[0] ?? 'show';
  const effective = readPricedEffective(ctx);
  return withStore(ctx, (store) => {
    const ledger = createLedger({ store, getEffective: () => effective, fetch: ctx.fetch, getKey: () => null, log: ctx.log, now: ctx.now });
    // The kind spending under the effective file. Without a Key read the provider column is always 0 and nothing
    // reconciles: the local estimate is all there is.
    const snap = ledger.snapshot();
    const readable = snap.keyReadable;
    if (sub === 'show') {
      const s = ledger.spent(ctx.now());
      const b = effective?.budget;
      const L = b ? ledger.lines(ctx.now()) : null;
      const line = (k) => `$${(L[k] / 1e6).toFixed(2)}`;
      // The provider figure is the chat Key's. Search rows on a provider with a Key of its own are charged to that Key,
      // so they are named apart; the inline search has none and is charged to the chat Key.
      const inlineSearch = searchInline(effective?.search?.provider);
      const searchPart = (s.byTier.search ?? 0) > 0 ? `，其中搜索 ${usd(s.byTier.search)}${inlineSearch ? '（内联搜索，记在对话 Key 上）' : ' 记在搜索 Key 上'}` : '';
      ctx.out(`今日（上海日）有效花费：${usd(s.effectiveMicros)}（本地 ${usd(s.localMicros)}${searchPart}，供应商${searchPart && !inlineSearch ? '（对话 Key）' : ''} ${readable ? usd(s.providerMicros) : '读不到'}）`);
      if (L?.monthly !== undefined) {
        ctx.out(`月度预算：${line('monthly')}，本期 ${L.start} 起，${L.next} 重置；今天之前本期已花 ${usd(L.monthSpentBefore)}，还剩 ${L.daysLeft} 天（含今天）；今日额度 ${line('daily')}`);
      }
      ctx.out(`分层：插话 ${usd(s.byTier.interject)}${L ? ` / ${line('interject')}` : ''}，点名 ${usd(s.byTier.named)}${L ? ` / 全部到 ${line('named')} 停` : ''}，@ ${usd(s.byTier.addressed)}${L ? ` / 全部到 ${line('addressed')} 停` : ''}。当天已花的没到线就放行`);
      ctx.out(`未结算：${s.unsettled} 笔，${usd(s.unsettledMicros)}。付费暂停：${store.getControl('paid_paused') ?? '否'}`);
      const trialLine = paidTrialLine(ledger.paidTrialState(), ctx.now());
      if (trialLine) ctx.out(trialLine);
      if (readable) {
        if (b?.keyDailyLimitUsd !== null && b?.keyDailyLimitUsd !== undefined) ctx.out(`配置写的 Key 日限额：$${b.keyDailyLimitUsd}。要和 OpenRouter 上的限额一样，不一样时 clo mode live 拒绝。`);
        ctx.out('本地花费是保守估算：未结算的按预留额计。真实数字以 OpenRouter 账单为准。');
      } else {
        ctx.out(`对账：不可用（本地估算）。${snap.provider} 接口读不到 Key 的花费和限额，未结算记录不会自动结清，按预留额一直计入，直到 clo budget accept-unsettled。`);
        ctx.out('本地花费是保守估算，按锁定的价格表计算。真实数字以服务方控制台的账单为准。');
      }
      const note = hardCapNote(snap);
      if (note) ctx.out(note);
      // Search: while it is on, and while anything of it is left. On OpenRouter its only hard cap is the search Key's
      // daily limit; on a provider whose Key cannot be read it is the prepaid balance the owner declared.
      const sr = effective?.search ?? null;
      const attested = searchAttested(sr?.provider);
      const capPaused = attested ? store.getControl(searchCapPauseKey(sr.provider)) : null;
      const searchPaused = store.getControl(SEARCH_PAUSE_KEY);
      const searchSpent = s.byTier.search ?? 0;
      if (sr || searchPaused !== null || searchSpent > 0) {
        const count = store.peekCounter(searchDayCounter(shanghaiDay(ctx.now())));
        if (searchInline(sr?.provider)) {
          ctx.out(`搜索（${sr.provider}，内联）：今日 ${count}/${sr.perDay} 次，搜索花费（本地估算，含搜到的内容的 token） ${usd(searchSpent)}${L ? ` / 全部到 ${line('search')} 停` : ''}。搜索暂停：${searchPaused ?? '否'}`);
          ctx.out('硬上限：和对话一样，是你声明的 Anthropic 工作区月度上限。搜索没有单独的 Key 和限额，读不到用量，花费只是本地估算。');
        } else if (attested) {
          const price = sr.price?.requestUsd;
          ctx.out(`搜索（${sr.provider}）：今日 ${count}/${sr.perDay} 次，搜索花费（本地计数） ${usd(searchSpent)}${L ? ` / 全部到 ${line('search')} 停` : ''}。搜索暂停：${searchPaused ?? (capPaused ? `${SEARCH_CAP_PAUSE}（${capPaused}）` : '否')}`);
          const cap = searchCapAckProblems(sr.hardCap).length === 0 ? `你声明的预付余额 $${sr.hardCap.usd}（声明时的数，不是现在的余额）` : '还没有声明（clo ack search-cap）';
          const counted = typeof price === 'number' ? `每次按手抄的锁定价 $${price} 计，Perplexity 改价的话会少算，直到重新核对价格表` : '价格还没锁定，不会搜索';
          ctx.out(`硬上限：${cap}。Perplexity 没有按 Key 的限额，也读不到用量：搜索花费只是本地计数，没法对账；${counted}；出错时最多可能把余额花完。`);
          if (capPaused) ctx.out(searchCapPauseText(sr.provider, capPaused));
        } else {
          ctx.out(`搜索：今日 ${count}${sr ? `/${sr.perDay}` : ''} 次，花费 ${usd(searchSpent)}${L ? ` / 全部到 ${line('search')} 停` : ''}。搜索暂停：${searchPaused ?? '否'}`);
          const lastRead = searchLastRead(store);
          if (lastRead) ctx.out(`搜索 Key 最近一次读到的当日用量（UTC 日 ${lastRead.day}）：${usd(lastRead.providerMicros)}，本地同一天的搜索记录 ${usd(lastRead.localMicros)}。OpenRouter 的用量会滞后。`);
          if (sr) ctx.out(`配置写的搜索 Key 日限额：$${b?.searchKeyDailyLimitUsd}。这是搜索唯一的硬上限，由 OpenRouter 执行；本地只按 UTC 日粗略对照这个 Key 的当日用量，不逐笔对账。`);
        }
        // Set only once the install has moved between search providers: today's rows may belong to both.
        if (store.getControl(SEARCH_LAST_PROVIDER) !== null) ctx.out(`现在用的搜索接口：${sr?.provider ?? '无（搜索关着）'}。今天换过搜索接口的话，上面的搜索花费包含两个接口的记录。`);
      }
      return 0;
    }
    if (sub === 'clear-search-pause') {
      const sr = effective?.search ?? null;
      const attested = searchAttested(sr?.provider);
      const capPaused = attested ? store.getControl(searchCapPauseKey(sr.provider)) : null;
      // Not a search_paused reason, and nothing here lifts it.
      const capNote = capPaused ? searchCapPauseText(sr.provider, capPaused) : '';
      const { cleared, reason } = ledger.clearSearchPause('cli');
      if (reason === null) {
        ctx.out(capNote || '现在没有搜索暂停。');
        return capNote ? 1 : 0;
      }
      if (!cleared) {
        ctx.out(attested
          ? `搜索暂停 ${reason} 是另一个搜索接口留下的，这个命令不动它。${capNote}`
          : `搜索暂停 ${reason} 由读取搜索 Key 解除（读到有余额、读数和本地记录对得上），这个命令不动它。`);
        return 1;
      }
      const why = {
        cost_above_hold: '先核对搜索模型的锁定价格（clo search lock），预留比实际少的话还会再暂停。',
        credits: '充值之后解除才有用：余额还是空的话，下一次搜索会再暂停，而且那次请求按已收费计。充值后要按新的余额重新 clo ack search-cap。打开了自动充值，这个声明就不成立了，余额不再是上限：关掉自动充值再声明，否则不要用这个搜索接口。',
        query_flagged: '内联搜索的检索词里出现过 QQ 的内部编号、可洛自己的密钥或 QQ 的 @ 标记（clo status 的告警只记种类，不记检索词；v1.0.1-rc10 和更早的版本为像网址、代号、长数字或群友名字的词也会暂停）。解除之前先想清楚要不要继续让主模型自己写检索词；不放心就 clo search disable。',
        key_rejected: '先确认 .env 里的搜索 Key 没有被删除或停用；余额用完也可能表现为 401（没有核实过）。换了 Key 要先停进程，再重新 clo ack search-cap。',
      }[reason] ?? '下一次搜索失败会重新计数。';
      ctx.out(`已解除搜索暂停 ${reason}。${why}${capNote}`);
      return 0;
    }
    if (sub === 'accept-unsettled') {
      const before = store.getControl('paid_paused');
      const n = ledger.acceptUnsettled('cli');
      const after = store.getControl('paid_paused');
      let note = '现在没有付费暂停。';
      if (after === 'residual') note = `但付费工作还没有恢复：现在的暂停原因是 residual。${RESIDUAL_EXIT}`;
      else if (after !== null) note = `但付费工作还没有恢复：现在的暂停原因是 ${after}，这个命令不动它（看 clo status）。`;
      else if (before !== null) note = '崩溃或缺 usage 造成的付费暂停随之解除。';
      ctx.out(`已按预留额结清 ${n} 笔未结算记录。${note}${hardCapNote(snap)}`);
      return 0;
    }
    if (sub === 'clear-pause') {
      const { cleared, reason } = ledger.clearOwnerPause();
      if (reason === null) {
        ctx.out(`现在没有付费暂停。${hardCapNote(snap)}`);
        return 0;
      }
      if (!cleared) {
        const way = { usage_missing: ACCEPT_HINT, crash_unsettled: ACCEPT_HINT, residual: RESIDUAL_EXIT }[reason] ?? '';
        ctx.out(`付费暂停 ${reason} 会由${readable ? ' Key 读取或' : ''}结算解除，这个命令不动它。${way}${residualBehind(reason, store.getControl('residual_over'))}`);
        return 1;
      }
      const restart = reason === 'usage_unavailable' ? '需要重启可洛进程重新加载。' : '';
      const still = store.getControl('paid_paused');
      if (still !== null) {
        const next = still === 'residual'
          ? RESIDUAL_EXIT
          : `下一步：clo budget accept-unsettled（把没收到用量的记录按预留额结清，付费就恢复）${readable ? '，或者等读取 Key 结清后自动解除' : ''}。${residualBehind(still, store.getControl('residual_over'))}`;
        ctx.out(`已解除 ${reason}，但付费工作还没有恢复：现在的暂停原因是 ${still}。${next}${restart}`);
        return 0;
      }
      // Without a Key read nothing else lifts it, so the next failure pauses again at once.
      const again = reason === 'provider_fail' ? '下一次主模型调用失败会立刻再暂停。' : '原因没有消除的话，它会再次暂停。';
      ctx.out(`已解除付费暂停 ${reason}。${again}${restart}${hardCapNote(snap)}`);
      return 0;
    }
    throw new CliError(USAGE);
  });
}

// --- policy ---

function policyFiles(ctx) {
  const cfg = readConfig(ctx);
  return { cfg, cp: renderAll(ctx, cfg).effective.contentPolicy };
}

function cmdPolicy(ctx, { positional, flags }) {
  const sub = positional[0];
  if (sub === 'test') {
    const file = need(positional[1], '文件路径');
    const { cp } = policyFiles(ctx);
    const policy = loadPolicy(cp);
    const lines = readFileSync(resolve(file), 'utf8').split(/\r?\n/);
    let hits = 0;
    let crisis = 0;
    lines.forEach((line, i) => {
      if (!line) return;
      const r = policy.check(line);
      if (r.hit) {
        hits += 1;
        ctx.out(`第 ${i + 1} 行：命中 ${r.ruleId}（${r.category}）`);
      }
      if (policy.isCrisisRoute(line)) crisis += 1;
    });
    ctx.out(`共 ${hits} 行命中规则；${crisis} 行在危险信号短表里（只触发判定，从不拦截）。`);
    return hits ? 1 : 0;
  }
  // The rules a release ships are never written: disables and the owner's own terms go into the owner's file in the
  // configuration directory (policy-rules.mjs), which an upgrade keeps.
  if (sub === 'rules') return cmdPolicyRules(ctx, policyFiles(ctx).cp);
  if (sub === 'rule') return cmdPolicyRule(ctx, policyFiles(ctx).cp, { positional, flags }, USAGE);
  if (sub === 'hash') {
    const { cp } = policyFiles(ctx);
    const actual = sha256Hex(readFileSync(cp.policyFile));
    ctx.out(`CONTENT-POLICY.md：${actual}`);
    ctx.out(`配置要求：${cp.sha256}${actual === cp.sha256 ? '（一致）' : '（不一致）'}`);
    const promptFile = ctx.paths.systemPromptFile;
    if (existsSync(promptFile)) {
      const section = extractPolicySection(readFileSync(promptFile, 'utf8'), cp.version);
      ctx.out(`system-prompt.md 策略段：${section === null ? '缺失' : sha256Hex(section)}`);
    } else {
      ctx.out('system-prompt.md：还没生成（clo apply）');
    }
    // The owner's file enters no hash: the shipped hashes stay comparable between installs.
    const rep = localRulesReport(ctx, cp);
    ctx.out(`${LOCAL_RULES_FILE}：${!rep.ok ? '读不了' : (rep.exists ? `有（停用 ${rep.counts.disabled}，自加 ${rep.counts.added}）` : '没有')}`);
    return actual === cp.sha256 ? 0 : 1;
  }
  throw new CliError(USAGE);
}

// --- model ---

function printModelErrors(v) {
  return `模型检查没有通过：\n${v.errors.map((e) => `  ${e.path}: ${e.message}`).join('\n')}`;
}

async function loadCatalog(ctx, cfg) {
  try {
    return await fetchCatalog({ fetch: ctx.fetch, baseUrl: cfg.openrouter?.baseUrl ?? OPENROUTER_BASE_URL });
  } catch (e) {
    if (e.exitCode) throw new CliError(e.message);
    // No answer at all: only the fixed code is shown (models.js networkCodeOf), never the error's own text.
    if (e.networkCode) {
      const what = e.networkCode === NETWORK_TIMEOUT ? `${CATALOG_TIMEOUT_MS / 1000} 秒没有答复（${NETWORK_TIMEOUT}）` : `网络错误（${e.networkCode}）`;
      throw new CliError(`读不到模型目录：${what}。再运行一次；一直这样，就检查这台机器能不能连上 OpenRouter。`);
    }
    throw new CliError(`读不到模型目录：${e.message}`);
  }
}

// Same model, higher price. A different model is judged by its own ceiling in validateModels.
const PRICE_KEYS = ['inputPerM', 'outputPerM', 'cacheReadPerM', 'cacheWritePerM'];

function raisedPrice(oldLock, lock) {
  if (!oldLock) return false;
  const dearer = (a, b) => a.id === b.id && PRICE_KEYS.some((k) => b.price[k] > a.price[k]);
  return dearer(oldLock.primary, lock.primary) || dearer(oldLock.decision, lock.decision);
}

const samePrice = (a, b) => PRICE_KEYS.every((k) => a.price[k] === b.price[k]);

// The model names the group notice and the D3 text show for a lock ("Opus 5.5|Haiku 5.5"); an id the names do not
// cover stands for itself.
const shownPair = (lock) => ['primary', 'decision'].map((r) => displayNameOf(lock?.[r]?.id) ?? String(lock?.[r]?.id ?? '')).join('|');

// Whether a new lock changes the models the notice and D3 named. A first lock changes nothing that was told; a price
// relock of the same ids changes nothing either.
const shownModelsChanged = (oldLock, lock) => Boolean(oldLock) && shownPair(oldLock) !== shownPair(lock);

const MODEL_CHANGE_LIVE = 'live 下不能换在用的模型：换型号会清除每个群的“已告知”，D3 换成新的接收方组合的记录（告知和 D3 里写着模型名）。先 clo mode dry-run，换好后重新告知（新组合没有 D3 记录时也要 clo ack d3），再 clo mode live。';
const MODEL_CHANGE_CLEARED = '在用的模型换了：已清除每个群的“已告知”（包括 /clo notice 的记录和提示过的成员名单），因为告知里写着模型名。要重新告知各群：在群里 @可洛 发 /clo notice，或你本人告知后 clo group notice-done <群>。';

// The config after a change of the models in use: no group marked told. D3 moves to the new set with d3AfterChange.
// The caller also clears the bot's notices once the config is written.
function clearedForModelChange(cfg) {
  const next = structuredClone(cfg);
  for (const g of Object.values(next.qq?.groups ?? {})) g.noticeGiven = false;
  return next;
}

// D3 per recipient set (DECISIONS.md, 用户定的（2026-12-15，D3 按接收方组合记录）): after's acks once the set in use
// moves from what ran before (the file last applied, else what before renders with the locks on disk) to what after
// sends to (lock: a lock of lockKind about to be written). Every record stays filed under its own set; the new set's
// record applies, else there is no D3 (d3Records.js d3Settle).
function d3AfterChange(ctx, before, after, { lock, lockKind } = {}) {
  const { applied, legacyHome } = d3SetsOf(ctx, before);
  const from = applied ?? d3SetOfConfig(ctx, before);
  const to = d3SetOfConfig(ctx, after, { lock, lockKind });
  const r = d3Settle(after.acks ?? {}, { from, to, legacyHome, at: new Date(ctx.now()).toISOString() });
  return { ...r, cfg: after.acks ? { ...after, acks: r.acks } : after, from, to };
}

// What the owner reads about D3 after a change of the set.
const d3ChangeLines = (r) => d3SettleLines(r, { to: r.to });

// A change that leaves live without a D3 for the new set is refused before anything is written: live needs D3.
function assertD3KeepsLive(ctx, cfg, d3) {
  if (!d3.changed || !d3.empty || !(cfg.mode === 'live' || readEffective(ctx)?.mode === 'live')) return;
  throw new CliError('live 下不能换到没有 D3 记录的接收方组合：live 要有现在这个组合的 D3。先 clo mode dry-run，换好后 clo ack d3 <决定>（或在终端里运行 clo mode live，按提示填写），再 clo mode live。');
}

// slot names the one model a set command is about: the other must still resolve to what is locked, and this one counts
// as changed when it resolves differently, even under the same selector. Without a slot the caller has decided both.
function commitModels(ctx, nextIn, catalog, flags, { changed: named, slot = null }) {
  let next = nextIn;
  const oldLock = readModelsLock(ctx.paths);
  let changed = named;
  const resolved = slot && oldLock ? tryResolve(next, catalog) : null;
  if (resolved) {
    const other = slot === 'primary' ? 'decision' : 'primary';
    if (oldLock[other]?.id !== resolved[other]) {
      throw new CliError(`${other === 'primary' ? '主模型' : '判定模型'}现在解析到 ${resolved[other]}，和锁定的 ${oldLock[other]?.id} 不同。这个命令只改一个模型，要一起换就运行 clo model refresh（启用 QQ 时要加 --qq-platform-notified）。`);
    }
    if (oldLock[slot]?.id !== resolved[slot]) changed = true;
  }
  const confirmPrice = Boolean(flags['--confirm-price']);
  const qqPlatformNotified = Boolean(flags['--qq-platform-notified']);
  const v = validateModels(next, catalog, { confirmPrice, qqPlatformNotified, change: changed });
  if (!v.ok) throw new CliError(printModelErrors(v));
  for (const w of v.warnings) ctx.out(`提醒：${w.path} ${w.message}`);
  const lock = lockFromCatalog(next, catalog);
  if (raisedPrice(oldLock, lock) && !confirmPrice) throw new CliError('目录价格比锁定时高，加 --confirm-price 才接受。');
  const shownChanged = shownModelsChanged(oldLock, lock);
  if (shownChanged && (next.mode === 'live' || readEffective(ctx)?.mode === 'live')) throw new CliError(MODEL_CHANGE_LIVE);
  if (shownChanged) next = clearedForModelChange(next);
  // D3 settled first: the checks below read the D3 of the set next sends to (d3Records.js d3InForce).
  const d3 = d3AfterChange(ctx, readConfig(ctx), next, { lock, lockKind: 'openrouter' });
  assertD3KeepsLive(ctx, next, d3);
  next = d3.cfg;
  assertApplicable(ctx, next, { lock });
  writeConfig(ctx, next);
  writeModelsLock(ctx, lock, { qqPlatformNotified, changed });
  if (shownChanged) clearBotNotices(ctx);
  apply(ctx, next);
  ctx.log('cli_model', { model: lock.primary.id, count: changed ? 1 : 0 });
  ctx.out(`已锁定：主模型 ${lock.primary.id}，判定模型 ${lock.decision.id}。`);
  if (changed && next.qq?.enabled) ctx.out('已记录：你确认向平台报告了这次模型变更（QQ 协议 §4.2）。');
  if (shownChanged) ctx.out(MODEL_CHANGE_CLEARED);
  for (const line of d3ChangeLines(d3)) ctx.out(line);
  return 0;
}

function resolvedPair(cfg, catalog) {
  try {
    return { primary: resolveSelector(cfg.claudeModel.id, catalog), decision: resolveSelector(cfg.decisionModel.id, catalog) };
  } catch (e) {
    throw new CliError(e.message);
  }
}

// Null when a selector does not resolve. validateModels then reports that in its usual form.
function tryResolve(cfg, catalog) {
  try {
    return resolvedPair(cfg, catalog);
  } catch {
    return null;
  }
}

// The entries of config.json whose prices come from a hand-entered book, not a catalog: [[name, entry]].
const bookEntries = (cfg) => Object.entries(cfg.providers ?? {}).filter(([, e]) => e?.kind && e.kind !== 'openrouter');

function showBookLocks(ctx, cfg) {
  for (const [name, entry] of bookEntries(cfg)) {
    const lock = readModelsLock(ctx.paths, entry.kind);
    const active = cfg.activeProvider === name ? '（在用）' : '';
    if (!lock) {
      ctx.out(`接口 ${name}（${entry.kind}）${active}：配置 主模型 ${entry.models?.primary}，判定模型 ${entry.models?.decision}；还没锁定价格（clo model lock --provider ${name}）。`);
      continue;
    }
    const fits = lockMatches(cfg, lock, entry.kind, { entryName: name }) ? '' : '（与配置不一致）';
    ctx.out(`接口 ${name}（${entry.kind}）${active}：锁定 主模型 ${lock.primary.id}，判定模型 ${lock.decision.id}${fits}；价格表价格（每百万 token）：主模型 输入 $${lock.primary.price.inputPerM}，输出 $${lock.primary.price.outputPerM}；判定模型 输入 $${lock.decision.price.inputPerM}，输出 $${lock.decision.price.outputPerM}`);
  }
}

// `clo model lock --provider <name>`: the lock of a kind whose API returns no price, from the book in
// versions.lock.json for exactly the entry's ids. No network. A change of the models in use while QQ is enabled is a
// model change under protocol §4.2.
function lockFromBook(ctx, cfg, flags) {
  const name = need(flags['--provider'], ' --provider <接口>');
  const entry = cfg.providers && Object.hasOwn(cfg.providers, name) ? cfg.providers[name] : null;
  if (!entry) throw new CliError(`没有叫 ${name} 的接口。先 clo provider add anthropic，或用 clo provider list 查看。`);
  if (entry.kind === 'openrouter') throw new CliError('OpenRouter 的模型和价格从目录锁定：clo model refresh。');
  const kind = entry.kind;
  const previous = readModelsLock(ctx.paths, kind);
  const book = readPriceBook(ctx.paths, kind);
  const confirmPrice = Boolean(flags['--confirm-price']);
  const qqPlatformNotified = Boolean(flags['--qq-platform-notified']);
  const r = lockFromPriceBook(entry.models, book, { previous, confirmPrice });
  if (!r.ok) throw new CliError(`锁定没有通过：\n${r.errors.map((e) => `  ${e.path}: ${e.message}`).join('\n')}`);
  const { lock } = r;
  const active = cfg.activeProvider === name;
  const changed = Boolean(previous) && (previous.primary?.id !== lock.primary.id || previous.decision?.id !== lock.decision.id);
  if (changed && active && cfg.qq?.enabled && !qqPlatformNotified) {
    throw new CliError('启用 QQ 时更换在用的模型，要先由你本人向平台报告模型变更（QQ 协议 §4.2），再加 --qq-platform-notified。');
  }
  const shownChanged = active && shownModelsChanged(previous, lock);
  if (shownChanged && (cfg.mode === 'live' || readEffective(ctx)?.mode === 'live')) throw new CliError(MODEL_CHANGE_LIVE);
  let next = shownChanged ? clearedForModelChange(cfg) : cfg;
  const d3 = active ? d3AfterChange(ctx, cfg, next, { lock, lockKind: kind }) : null;
  if (d3) assertD3KeepsLive(ctx, cfg, d3);
  if (d3) next = d3.cfg;
  assertApplicable(ctx, next, { lock, lockKind: kind });
  // The fetched Anthropic prices are dropped with every lock, so a fetched card never stands in for a price the owner
  // confirmed after it was read: the bot counts this lock until the next good fetch (prices.js). Dropped before the
  // lock is written, so a failure here leaves the old lock with nothing fetched rather than the new lock beside old
  // cards; the lock epoch bumped with it makes a fetch already reading the page keep nothing.
  const droppedFetched = kind === 'anthropic' && existsSync(ctx.paths.db) && withStore(ctx, (store) => dropFetchedForLock(store));
  if (shownChanged || (d3 && JSON.stringify(d3.acks) !== JSON.stringify(cfg.acks ?? {}))) writeConfig(ctx, next);
  writeModelsLock(ctx, lock, { kind, qqPlatformNotified, changed });
  if (shownChanged) clearBotNotices(ctx);
  apply(ctx, next);
  ctx.log('cli_model', { model: lock.primary.id, count: changed ? 1 : 0, kind });
  ctx.out(`已锁定接口 ${name}：主模型 ${lock.primary.id}，判定模型 ${lock.decision.id}。价格取自 versions.lock.json 的价格表（核对日期 ${book.checkedOn}），接口本身不返回价格，费用按这份价格在本地计算。`);
  if (droppedFetched) ctx.out('之前从价格页抓到的价格已清掉：下一次抓取成功之前，按这次锁定的价格算钱。');
  if (changed && active && cfg.qq?.enabled) ctx.out('已记录：你确认向平台报告了这次模型变更（QQ 协议 §4.2）。');
  if (shownChanged) ctx.out(MODEL_CHANGE_CLEARED);
  if (d3) for (const line of d3ChangeLines(d3)) ctx.out(line);
  if (!active) ctx.out(`这个接口现在没在用。切换用 clo provider use ${name} --confirm，那也算一次模型变更。`);
  return 0;
}

// --- search ---

// The search provider a command names with --provider, or null when it names none. 'none' is not one: turning search
// off is `clo search disable`.
function searchProviderArg(flags) {
  const v = flags['--provider'];
  if (v === undefined) return null;
  if (typeof v !== 'string' || !Object.hasOwn(SEARCH_CAPS, v)) throw new CliError(`--provider 只能是 ${Object.keys(SEARCH_CAPS).join(' 或 ')}。`);
  return v;
}

// `clo search lock [--provider <p>] [--confirm-price]`: a search provider's price into its own lock. For Sonar, from the
// OpenRouter catalog, a read with no Key. For the Search API, from the hand-entered book in versions.lock.json, with
// no network at all. A price, not a model change: turning search on is the model change. While that provider is on, the
// effective file is rendered again, so the running process's holds use the new price at its next read.
async function lockSearch(ctx, cfg, flags) {
  const provider = searchProviderArg(flags) ?? (searchOnInConfig(cfg) && Object.hasOwn(SEARCH_CAPS, cfg.searchProvider) ? cfg.searchProvider : SEARCH_SONAR);
  const previous = readSearchLock(ctx.paths, provider);
  const confirmPrice = Boolean(flags['--confirm-price']);
  const on = searchProviderOf(cfg) === provider;
  if (searchFeeBilled(provider)) {
    const book = readPriceBook(ctx.paths, provider);
    const r = lockSearchFromPriceBook(book, { previous, confirmPrice, provider });
    if (!r.ok) {
      const seen = r.price ? `\n价格表里的价格（${provider}）：每次请求 $${r.price.requestUsd}，核对日期 ${book.checkedOn}。对照服务方的价格页核对过再加 --confirm-price。` : '';
      throw new CliError(`锁定没有通过：\n${r.errors.map((e) => `  ${e.path}: ${e.message}`).join('\n')}${seen}`);
    }
    if (on) assertApplicable(ctx, cfg);
    writeSearchLock(ctx, r.lock, provider);
    if (on) apply(ctx, cfg);
    ctx.log('cli_search_lock', { model: r.lock.id });
    if (searchInline(provider)) {
      ctx.out(`已锁定搜索接口 ${provider} 的价格：每次搜索 $${r.lock.price.requestUsd}，另加搜到的内容按主模型的输入价计的 token。价格取自 versions.lock.json 里手抄的价格表（核对日期 ${book.checkedOn}），接口本身不返回价格，也没有用真实请求核对过。`);
      const hold = searchHoldOf(provider, r.lock, null, readEffective(ctx)?.models?.primary?.price);
      ctx.out(`单次搜索预留：${hold === null ? '主模型的价格还没锁定，算不出来' : usd(hold)}（每次搜索的价格，加 ${SEARCH_INLINE_RESULT_TOKENS} 个输入 token 的结果，这个数是估计的）。花费记在对话 Key 的账单上，归 Anthropic 工作区的月度上限管。`);
    } else {
      ctx.out(`已锁定搜索接口 ${provider} 的价格：每次请求 $${r.lock.price.requestUsd}。价格取自 versions.lock.json 里手抄的价格表（核对日期 ${book.checkedOn}），接口本身不返回价格，也没有用真实请求核对过。`);
      ctx.out(`单次搜索预留：${usd(searchHoldOf(provider, r.lock))}。每次请求都按这个价格在本地计数，没有读数可以对账。`);
    }
    if (!on) ctx.out(searchOnInConfig(cfg) ? `现在打开的是另一个搜索接口（${searchProviderOf(cfg)}），这只记下了价格。` : '搜索现在没有打开，这只记下了价格。');
    return 0;
  }
  const model = searchModelName(provider);
  const catalog = await loadCatalog(ctx, cfg);
  const r = lockSearchFromCatalog(model, catalog, { previous, confirmPrice, maxOutputPerM: cfg.budget?.maxOutputUsdPerMtok ?? undefined });
  if (!r.ok) {
    const seen = r.price
      ? `\n目录里的价格（${model}）：输入 $${r.price.inputPerM}/百万 token，输出 $${r.price.outputPerM}/百万 token，每次调用另加 $${r.price.requestUsd}。核对过再加 --confirm-price。`
      : '';
    throw new CliError(`锁定没有通过：\n${r.errors.map((e) => `  ${e.path}: ${e.message}`).join('\n')}${seen}`);
  }
  const { lock } = r;
  if (on) assertApplicable(ctx, cfg);
  writeSearchLock(ctx, lock, provider);
  if (on) apply(ctx, cfg);
  ctx.log('cli_search_lock', { model: lock.id });
  ctx.out(`已锁定搜索模型 ${lock.id}：输入 $${lock.price.inputPerM}/百万 token，输出 $${lock.price.outputPerM}/百万 token，每次调用另加 $${lock.price.requestUsd}。目录里按次收费的字段名还没有用真实请求核实。`);
  ctx.out(`单次搜索最坏预留：${usd(searchHoldOf(provider, lock, cfg.search?.maxTokens))}。`);
  if (!on) ctx.out(searchOnInConfig(cfg) ? `现在打开的是另一个搜索接口（${searchProviderOf(cfg)}），这只记下了价格。` : '搜索现在没有打开，这只记下了价格。');
  return 0;
}

// Who receives the search queries: what the group notice has to name (decision D5: whatever the chat provider is).
const SEARCH_RECIPIENTS = {
  [SEARCH_SONAR]: 'OpenRouter 和 Perplexity', [SEARCH_PERPLEXITY]: 'Perplexity（直连，不经过 OpenRouter）',
  [SEARCH_INLINE]: 'Anthropic 和它用的搜索服务（是哪家，Anthropic 没有公开）',
};
// What a search provider is, in a line of output.
const searchLabel = (provider) => {
  if (searchInline(provider)) return `${provider}，Claude 内联搜索（主模型自己决定搜不搜，由 Anthropic 执行）`;
  return searchCapsOf(provider)?.billing === 'per_request' ? `${provider}，Perplexity Search API，对方不调用模型` : `${provider}，模型 ${searchModelName(provider)}`;
};
// Said only for a provider whose rules this build has not recorded. Both providers are recorded now.
const searchRulesNote = (provider) => `搜索接口 ${provider} 进入 live 的项目规则在这个版本里没有记录，它打开时 clo mode live 会拒绝（search_rules）。`;
// What is and is not known of a provider that may go live: said beside its other lines, so nobody reads "may go live" as "has run".
const SEARCH_STATUS_NOTE = {
  [SEARCH_INLINE]: '这个搜索接口可以进入 live（用户确认了，2026-12-20），clo mode live 照常逐项检查。它在测试群里跑过几次（2026-12-20 到 12-25），付费探测和真实群没有跑过。',
  [SEARCH_PERPLEXITY]: '这个搜索接口可以进入 live（用户定的，2026-12-05），clo mode live 照常逐项检查。可洛进程只在测试群里用它跑过一次（2026-12-09，一次样本），真实群没有跑过；付费探测只跑过一次（2026-12-03，一次样本）。',
};

// The cap lines of a provider on an attested cap: the declaration, and which Key it is bound to.
function searchCapShow(ctx, cfg, provider, key) {
  const ack = cfg.acks?.searchCap?.[provider];
  const declared = searchCapAckProblems(ack).length === 0;
  ctx.out(`硬上限：${declared ? `你声明的预付余额 $${ack.usd}，自动充值关闭（声明时的数，不是现在的余额）` : `还没有声明（clo ack search-cap ${provider} --usd <余额> --prepaid-no-reload）`}。这个接口没有按 Key 的限额，也读不到用量：搜索花费只是本地计数，没法对账，出错时最多可能把余额花完。`);
  if (declared && existsSync(ctx.paths.db)) {
    const bound = withStore(ctx, (store) => {
      const control = store.getControl(searchCapControlKey(provider));
      return control === null ? '没有' : (Boolean(key) && control === store.key(key) ? '就是 .env 里现在这个' : '不是 .env 里现在这个，要重新声明');
    });
    ctx.out(`硬上限声明绑定的 Key：${bound}`);
  }
}

function searchShow(ctx, cfg, flags) {
  const configured = searchProviderOf(cfg);
  const on = searchOnInConfig(cfg);
  // What the lines below describe: the provider named, else the one that is on, else the default one.
  const provider = searchProviderArg(flags) ?? (on && Object.hasOwn(SEARCH_CAPS, configured) ? configured : SEARCH_SONAR);
  const model = searchModelName(provider);
  const recorded = runningSearchRecord(ctx);
  ctx.out(`搜索：${on ? `开（${searchLabel(configured)}）` : '关'}${recorded === configured ? '' : `。注意：这套安装记录的是 ${recorded}，和 config.json 不一致，apply 和 start 会拒绝`}`);
  if (provider !== configured && on) ctx.out(`下面是 ${provider} 的情况，它现在没在用。`);
  const perRequest = searchCapsOf(provider).billing === 'per_request';
  const inline = searchInline(provider);
  const lock = readSearchLock(ctx.paths, provider);
  if (!searchLockUsable(lock, SEARCH_LOCK_ID[provider], provider)) {
    ctx.out(`价格：还没锁定（clo search lock${provider === SEARCH_SONAR ? '' : ` --provider ${provider}`}）。没有锁定价格时不会搜索。`);
  } else if (inline) {
    const hold = searchHoldOf(provider, lock, null, readEffective(ctx)?.models?.primary?.price);
    ctx.out(`价格：已锁定，每次搜索 $${lock.price.requestUsd}（手抄的价格表，没有用真实请求核对过），搜到的内容另按主模型的输入价计。单次预留 ${hold === null ? '算不出来（主模型价格没锁定）' : usd(hold)}。`);
  } else if (perRequest) {
    ctx.out(`价格：已锁定，每次请求 $${lock.price.requestUsd}（手抄的价格表，没有用真实请求核对过）。单次预留 ${usd(searchHoldOf(provider, lock))}。`);
  } else {
    ctx.out(`价格：已锁定，输入 $${lock.price.inputPerM}/百万 token，输出 $${lock.price.outputPerM}/百万 token，每次另加 $${lock.price.requestUsd}。单次最坏预留 ${usd(searchHoldOf(provider, lock, cfg.search?.maxTokens))}。`);
  }
  const keyName = SEARCH_KEY_ENVS[provider];
  const secrets = parseEnvFile(ctx.paths.envFile, ALL_KEY_ENVS);
  const key = secrets[keyName];
  const shared = sharedSecretNames(secrets, keyName);
  if (inline) {
    ctx.out('搜索 Key：不用。搜索在对话请求里，由 Anthropic 执行，花费记在对话 Key（CLO_ANTHROPIC_API_KEY）的账单上，硬上限就是你声明的 Anthropic 工作区月度上限（clo ack hard-cap）。');
    ctx.out('搜不搜、搜什么由主模型自己决定。搜索词程序事前拦不住，只在事后检查：发现 QQ 的内部编号、可洛自己的密钥或 QQ 的 @ 标记就告警并暂停搜索（clo budget clear-search-pause 解除）；像代号、网址、长数字、@账号或和群友名字相同的词只告警，搜索照常。');
  } else if (provider === SEARCH_SONAR) {
    ctx.out(`搜索 Key：.env 的 ${keyName}，${key ? (shared.length ? `已填，但和 ${shared.join('、')} 是同一个，不能用` : '已填') : '未填'}。可洛进程里它叫 ${SEARCH_CHILD_KEY}。`);
    const limit = cfg.budget?.searchKeyDailyLimitUsd;
    ctx.out(`搜索 Key 日限额：${limit === undefined ? '还没写（budget.searchKeyDailyLimitUsd）。金额由你定：先在 OpenRouter 上给这个 Key 设每日限额，再把同一个数写进 config.json' : `$${limit}，要和 OpenRouter 上的一样。这是搜索唯一的硬上限`}。`);
  } else {
    ctx.out(`搜索 Key：.env 的 ${keyName}，${key ? (shared.length ? `已填，但和 ${shared.join('、')} 是同一个，不能用` : '已填') : '未填'}。可洛进程里它叫 ${SEARCH_CHILD_KEY}，只在这个搜索接口打开时交给它。`);
    searchCapShow(ctx, cfg, provider, key);
  }
  ctx.out(`次数：每次回答最多 ${cfg.search?.perAnswer ?? searchDefaultOf(provider, 'perAnswer')} 次，每天（上海日）最多 ${cfg.search?.perDay ?? searchDefaultOf(provider, 'perDay')} 次。插话不搜索。`);
  const groups = Object.values(cfg.qq?.groups ?? {});
  if (groups.length) ctx.out(`各群开关：${groups.map((g) => `${g.label} ${g.search === true ? '开' : '关'}`).join('，')}${on ? '' : '（全局关着，都不起作用）'}`);
  ctx.out(inline
    ? `检索词发给 ${SEARCH_RECIPIENTS[provider]}。只能和直连 Anthropic 的对话接口一起用。`
    : `检索词发给 ${SEARCH_RECIPIENTS[provider]}，对话接口是哪一种都一样。${perRequest ? '对方不调用模型，返回的是网页的标题和摘录；它们作为不可信资料交给主模型。' : ''}`);
  if (!searchRulesRecorded(provider)) ctx.out(searchRulesNote(provider));
  else if (SEARCH_STATUS_NOTE[provider]) ctx.out(SEARCH_STATUS_NOTE[provider]);
  return 0;
}

// `clo search enable [--provider <p>] --confirm`: decision D7. Turning search on, and moving it from one search
// provider to another, is a model change under protocol section 4.2 and a new recipient of text, so it has what
// `clo provider use` has: dry-run, no process, the platform attestation while QQ is enabled, and every group's notice
// and D3 cleared. The record in clo.db is what apply then accepts, so a hand edit cannot do the same.
// Whenever the provider is not the one clo.db last held search state for (also after a disable in between), that
// state goes first: the old provider's pause, last read and streak mean nothing to the new one, and its open rows are
// its own money, so the move is refused while any is open. They are never settled at 0 here.
function enableSearch(ctx, cfg, flags) {
  const provider = searchProviderArg(flags) ?? SEARCH_SONAR;
  const model = searchModelName(provider);
  const current = searchProviderOf(cfg);
  const switching = searchOnInConfig(cfg) && current !== provider;
  if (current === provider && runningSearchRecord(ctx) === provider) {
    ctx.out(`搜索已经打开（${current}）。`);
    return 0;
  }
  const perRequest = searchCapsOf(provider).billing === 'per_request';
  const inline = searchInline(provider);
  const chatKind = searchCapsOf(provider).chatKind;
  if (chatKind && providerOfConfig(cfg)?.kind !== chatKind) {
    throw new CliError(`搜索接口 ${provider} 只能和直连 Anthropic 的对话接口一起用（它是对话请求里的工具）。先 clo provider use 换到 Anthropic，再打开它。`);
  }
  if (!flags['--confirm']) {
    if (inline && !switching) throw new CliError(`打开搜索算一次模型变更：主模型的请求里多了 Anthropic 的联网搜索工具，搜不搜由主模型自己决定，检索词会发给 ${SEARCH_RECIPIENTS[provider]}，程序事前拦不住检索词（事后检查，发现 QQ 的内部编号、可洛自己的密钥或 QQ 的 @ 标记就暂停搜索）。每个群的“已告知”会清除，要重新告知；D3 换成新的接收方组合以前的记录，没有就要重新记录，之后才能 live。确认后加 --confirm。`);
    if (switching) throw new CliError(`换搜索接口算一次模型变更：搜索从 ${current} 换到 ${provider}，检索词改发给 ${SEARCH_RECIPIENTS[provider]}。每个群的“已告知”会清除，要重新告知；D3 换成新的接收方组合以前的记录，没有就要重新记录，之后才能 live。确认后加 --confirm。`);
    throw new CliError(perRequest
      ? `打开搜索算一次模型变更：多了一个接收方，检索词会发给 ${SEARCH_RECIPIENTS[provider]}，对方不调用模型。每个群的“已告知”会清除，要重新告知；D3 换成新的接收方组合以前的记录，没有就要重新记录，之后才能 live。确认后加 --confirm。`
      : `打开搜索算一次模型变更：多了搜索模型 ${model}，检索词会发给 ${SEARCH_RECIPIENTS[provider]}。每个群的“已告知”会清除，要重新告知；D3 换成新的接收方组合以前的记录，没有就要重新记录，之后才能 live。确认后加 --confirm。`);
  }
  const what = switching ? '换搜索接口' : '打开搜索';
  if (cfg.mode === 'live' || readEffective(ctx)?.mode === 'live') throw new CliError(`live 下不能${what}。先 clo mode dry-run，再 ${stopHint(ctx, readPidRecord(ctx.paths))}。`);
  const proc = processState(ctx);
  if (proc.running) throw new CliError(`${proc.why}。进程运行时不能${what}：搜索 Key 只在启动时交给进程。先 ${stopHint(ctx, readPidRecord(ctx.paths))}。`);
  if (!searchLockUsable(readSearchLock(ctx.paths, provider), SEARCH_LOCK_ID[provider], provider)) {
    throw new CliError(provider !== SEARCH_SONAR ? `搜索接口 ${provider} 的价格还没锁定。先 clo search lock --provider ${provider} --confirm-price。` : '搜索模型的价格还没锁定。先 clo search lock --confirm-price。');
  }
  if (searchCapsOf(provider).hardCap === 'key_daily_limit' && cfg.budget?.searchKeyDailyLimitUsd === undefined) {
    throw new CliError('config.json 还没写 budget.searchKeyDailyLimitUsd。金额由你定：先在 OpenRouter 上给搜索 Key 设每日限额（每天重置），再把同一个数写进 budget.searchKeyDailyLimitUsd。这个限额是搜索唯一的硬上限。');
  }
  const qqPlatformNotified = Boolean(flags['--qq-platform-notified']);
  if (cfg.qq?.enabled && !qqPlatformNotified) {
    throw new CliError(switching || perRequest || inline
      ? `启用 QQ 时${what}算一次模型变更：先由你本人向平台报告模型信息的变更（QQ 协议 §4.2，搜索接口和接收方变了），再加 --qq-platform-notified。`
      : '启用 QQ 时打开搜索算一次模型变更：先由你本人向平台报告模型信息的变更（QQ 协议 §4.2，多了搜索模型），再加 --qq-platform-notified。');
  }
  const next = structuredClone(cfg);
  next.searchProvider = provider;
  next.acks = { ...next.acks, search: { provider, at: new Date(ctx.now()).toISOString() } };
  for (const g of Object.values(next.qq?.groups ?? {})) g.noticeGiven = false;
  // Everything that could refuse comes before the store and the files change.
  const d3 = d3AfterChange(ctx, cfg, next);
  Object.assign(next, d3.cfg);
  assertApplicable(ctx, next, { searchSwitch: true });
  // One transaction: the old provider's state goes and the new record lands together. A refusal is returned, not
  // thrown, so what the reset did on the way (rows of a run that is gone made unsettled, expired ones settled at their
  // hold) stays, and `clo budget accept-unsettled` can then settle the rest.
  const reset = withStore(ctx, (store) => store.tx(() => {
    const moved = searchLastProviderOf(store.getControl(SEARCH_LAST_PROVIDER)) !== provider;
    if (moved) {
      const ledger = createLedger({ store, getEffective: () => readEffective(ctx), fetch: ctx.fetch, getKey: () => null, log: ctx.log, now: ctx.now });
      const out = ledger.resetSearchForSwitch(provider, 'cli');
      if (!out.ok) return { ok: false, moved };
    }
    store.setControl(SEARCH_ENABLED_CONTROL, provider, 'cli');
    return { ok: true, moved };
  }));
  if (!reset.ok) throw new CliError('还有预留中或未结算的搜索记录，它们属于旧的搜索接口。先 clo budget accept-unsettled（按预留额结清），再换。');
  const { moved } = reset;
  writeConfig(ctx, next);
  clearBotNotices(ctx);
  printWarnings(ctx, next);
  apply(ctx, next);
  recordSearchChange(ctx, { state: switching ? 'switch' : 'on', model, qqPlatformNotified });
  ctx.log('cli_search', { state: switching ? 'switch' : 'on' });
  const on = Object.values(next.qq?.groups ?? {}).filter((g) => g.search === true).map((g) => g.label);
  ctx.out(`已打开搜索（${searchLabel(provider)}）。检索词发给 ${SEARCH_RECIPIENTS[provider]}。`);
  if (switching) ctx.out(`搜索接口从 ${current} 换成了 ${provider}。`);
  if (moved) ctx.out('旧搜索接口留下的搜索暂停、读数记录和失败计数已清除；它的硬上限声明和声明暂停留着，不动。');
  ctx.out(on.length ? `打开了搜索开关的群：${on.join('、')}。` : '还没有群打开搜索开关：clo group set <群> --search on，先只开测试群。');
  ctx.out(`已清除每个群的“已告知”（包括 /clo notice 的记录和提示过的成员名单）：要重新告知各群（告知要写上搜索${perRequest ? '和它的接收方' : ''}）：在群里 @可洛 发 /clo notice，或你本人告知后 clo group notice-done <群>。`);
  for (const line of d3ChangeLines(d3)) ctx.out(line);
  if (next.qq?.enabled) ctx.out('已记录：你确认向平台报告了这次模型变更（QQ 协议 §4.2）。');
  if (searchAttested(provider)) ctx.out(`这个搜索接口读不到 Key 的用量：进入 live 之前要 clo ack search-cap ${provider} --usd <余额> --prepaid-no-reload。`);
  if (!searchRulesRecorded(provider)) ctx.out(searchRulesNote(provider));
  else if (SEARCH_STATUS_NOTE[provider]) ctx.out(SEARCH_STATUS_NOTE[provider]);
  return 0;
}

// `clo search disable`: always allowed, in live too and beside a running process, since it only takes something away.
// The running process stops searching at its next read of the effective file; the Key it holds stays unused. Nothing
// in clo.db is cleared here: the next `clo search enable` of another provider does that.
function disableSearch(ctx, cfg) {
  const was = runningSearchRecord(ctx);
  // The provider being turned off: the file's, else the record's. What the owner tells the platform depends on it.
  const off = searchOnInConfig(cfg) ? searchProviderOf(cfg) : was;
  if (!searchOnInConfig(cfg) && was === SEARCH_OFF) {
    ctx.out('搜索已经关着。');
    return 0;
  }
  let next = structuredClone(cfg);
  next.searchProvider = SEARCH_OFF;
  if (next.acks) delete next.acks.search;
  // Turning search off is a change of the set (owner, 2026-12-15: "关掉搜索算换组合，按你的倾向来"): the set without
  // search takes its own record, else there is no D3. It is still always allowed: in live without that record, the
  // owner at a terminal is asked for it; without an answer the bot goes to dry-run, since live needs D3.
  const d3 = d3AfterChange(ctx, cfg, next);
  next = d3.cfg;
  const d3Lines = d3ChangeLines(d3);
  let toDryRun = false;
  let askedNow = false;
  const needsD3 = d3.changed && d3.empty && (cfg.mode === 'live' || readEffective(ctx)?.mode === 'live');
  // Checked before anything is asked or written; without the record yet, as the dry-run it becomes if none is given (a
  // decision typed below makes it the set's record, and the apply at the end checks live again).
  assertApplicable(ctx, needsD3 ? { ...next, mode: 'dry-run' } : next, { searchSwitch: true });
  if (needsD3) {
    const text = ctx.interactive && d3.to && next.acks ? askD3(ctx, next) : null;
    if (text) {
      next = { ...next, acks: recordD3In(next.acks, d3.to, text, new Date(ctx.now()).toISOString()) };
      askedNow = true;
      ctx.log('cli_ack_d3', { source: 'prompt' });
    } else {
      toDryRun = true;
      // First, and on its own, as clo mode dry-run does: the bot stops replying before anything else changes.
      forceEffectiveDryRun(ctx);
      next = { ...next, mode: 'dry-run' };
    }
  }
  withStore(ctx, (store) => store.setControl(SEARCH_ENABLED_CONTROL, SEARCH_OFF, 'cli'));
  writeConfig(ctx, next);
  printWarnings(ctx, next);
  apply(ctx, next);
  recordSearchChange(ctx, { state: 'off', model: searchModelName(Object.hasOwn(SEARCH_CAPS, was) ? was : SEARCH_SONAR) });
  ctx.log('cli_search', { state: 'off' });
  ctx.out('已关掉搜索。运行中的进程下一条消息起不再搜索；各群的搜索开关保留，不起作用。');
  ctx.out(searchCapsOf(off)?.billing === 'per_request'
    ? '报给平台的模型信息和群里的告知，按需要由你本人更新（少了一个接收方：Perplexity 的搜索接口，对方不调用模型）。'
    : '报给平台的模型信息和群里的告知，按需要由你本人更新（少了搜索模型和一个接收方）。');
  if (askedNow) {
    ctx.out(`已记录 D3（记在没有搜索的这个接收方组合下：${d3SetText(d3.to)}）。这只是记录你的决定，不代表 QQ 协议 §4.2 的问题已经解决。仍是 live。`);
  } else {
    for (const line of d3Lines) ctx.out(line);
  }
  if (toDryRun) ctx.out('原来是 live，而没有搜索的这个接收方组合没有 D3 记录，live 要有 D3：已切到 dry-run（不调用模型，不发送）。clo ack d3 <决定> 之后再 clo mode live（或在终端里运行 clo mode live，按提示填写）。');
  return 0;
}

async function cmdSearch(ctx, { positional, flags }) {
  const sub = positional[0] ?? 'show';
  const cfg = readConfig(ctx);
  if (sub === 'lock') return lockSearch(ctx, cfg, flags);
  assertValid(ctx, cfg);
  if (sub === 'show') return searchShow(ctx, cfg, flags);
  if (sub === 'enable') return enableSearch(ctx, cfg, flags);
  if (sub === 'disable') return disableSearch(ctx, cfg);
  throw new CliError(USAGE);
}

async function cmdModel(ctx, { positional, flags }) {
  const sub = positional[0] ?? 'show';
  const cfg = readConfig(ctx);
  const lock = readModelsLock(ctx.paths);
  if (sub === 'lock') return lockFromBook(ctx, cfg, flags);
  if (sub === 'show') {
    ctx.out(`配置：主模型 ${cfg.claudeModel.id}（effort ${cfg.claudeModel.effort}，maxTokens ${cfg.claudeModel.maxTokens}），判定模型 ${cfg.decisionModel.id}（effort ${cfg.decisionModel.effort}，maxTokens ${cfg.decisionModel.maxTokens}）`);
    showBookLocks(ctx, cfg);
    {
      const eff = readEffective(ctx);
      if (eff && providerOfEffective(eff)?.kind === 'anthropic') {
        const p = existsSync(ctx.paths.db) ? withStore(ctx, (store) => priceStatusOf(store, eff, ctx.now())) : priceStatusOf(null, eff, ctx.now());
        for (const line of priceStatusLines(p)) ctx.out(line);
      }
    }
    if (!lock) {
      ctx.out('锁定：还没有。运行 clo model refresh。没有锁定时不能进入 live。');
      return 0;
    }
    ctx.out(`锁定：主模型 ${lock.primary.id}，判定模型 ${lock.decision.id}${lockMatches(cfg, lock) ? '' : '（与配置不一致）'}`);
    ctx.out(`价格（每百万 token）：主模型 输入 $${lock.primary.price.inputPerM}，输出 $${lock.primary.price.outputPerM}；判定模型 输入 $${lock.decision.price.inputPerM}，输出 $${lock.decision.price.outputPerM}`);
    ctx.out(`单次调用最坏预留：${usd(callWorstMicros(lock.primary.price, cfg.claudeModel))}`);
    return 0;
  }
  if (sub === 'set-primary' || sub === 'set-decision') {
    const id = need(positional[1], '模型 ID');
    const block = sub === 'set-primary' ? 'claudeModel' : 'decisionModel';
    const changed = cfg[block].id !== id;
    const next = { ...cfg, [block]: { ...cfg[block], id } };
    const catalog = await loadCatalog(ctx, next);
    return commitModels(ctx, next, catalog, flags, { changed, slot: sub === 'set-primary' ? 'primary' : 'decision' });
  }
  if (sub === 'refresh') {
    const catalog = await loadCatalog(ctx, cfg);
    const pair = resolvedPair(cfg, catalog);
    const changed = Boolean(lock) && (lock.primary.id !== pair.primary || lock.decision.id !== pair.decision);
    return commitModels(ctx, cfg, catalog, flags, { changed });
  }
  if (sub === 'check') {
    const catalog = await loadCatalog(ctx, cfg);
    const v = validateModels(cfg, catalog, { confirmPrice: Boolean(flags['--confirm-price']) });
    for (const w of v.warnings) ctx.out(`提醒：${w.path} ${w.message}`);
    if (!v.ok) {
      ctx.out(printModelErrors(v));
      return 1;
    }
    const pair = resolvedPair(cfg, catalog);
    ctx.out(`目录里可用：主模型 ${pair.primary}，判定模型 ${pair.decision}。`);
    if (!lock) ctx.out('还没有锁定。运行 clo model refresh。');
    else if (lock.primary.id !== pair.primary || lock.decision.id !== pair.decision) ctx.out(`与锁定不同（锁定 ${lock.primary.id}、${lock.decision.id}）。refresh 才会切换，不会自动换。`);
    else {
      const fresh = lockFromCatalog(cfg, catalog);
      if (samePrice(lock.primary, fresh.primary) && samePrice(lock.decision, fresh.decision)) ctx.out('与锁定一致。');
      else ctx.out('模型没变，但目录价格和锁定时不同。现在仍按锁定的价格计算；refresh 才会更新，涨价时要加 --confirm-price。');
    }
    return 0;
  }
  throw new CliError(USAGE);
}

// --- ack ---

const closeFile = (ctx) => `${ctx.paths.db}.terminal_close`;

function filedCloseCode(ctx) {
  try {
    return readFileSync(closeFile(ctx), 'utf8').trim() || 'unknown';
  } catch (e) {
    return e.code === 'ENOENT' ? null : 'unknown';
  }
}

function cmdAck(ctx, { positional, flags }) {
  const sub = positional[0];
  if (sub === 'terminal') {
    const code = withStore(ctx, (store) => {
      const c = store.getControl('terminal_close');
      store.delControl('terminal_close');
      return c;
    }) ?? filedCloseCode(ctx);
    // A close the store could not take waits in this file, and the next start would read it as a latch.
    rmSync(closeFile(ctx), { force: true });
    if (code) ctx.log('cli_ack_terminal', { closeCode: code });
    ctx.out(code ? `已解除关闭码 ${code} 的锁存。下次 ${startHint(ctx)} 会再连接；如果平台仍拒绝，还会锁存。` : '没有锁存的关闭码。');
    return 0;
  }
  const cfg = readConfig(ctx);
  cfg.acks ??= { q0Recorded: false, d3: '', d3Records: [], identityConfirmedAppId: '' };
  if (sub === 'identity') {
    if (!cfg.qq?.appId) throw new CliError('config.json 的 qq.appId 还没填。');
    cfg.acks.identityConfirmedAppId = cfg.qq.appId;
    // The READY username this ack was given for, as the platform last returned it. clo upgrade keeps the ack only
    // when the same pair comes back after the upgrade (DECISIONS.md, 用户定的（2026-12-11，clo upgrade）).
    const username = existsSync(ctx.paths.db) ? withStore(ctx, (store) => store.getControl('ready_username')) : null;
    if (typeof username === 'string' && username) cfg.acks.identityConfirmedUsername = username;
    else delete cfg.acks.identityConfirmedUsername;
    writeConfig(ctx, cfg);
    ctx.out(`已确认机器人身份：AppID ${maskId(cfg.qq.appId)}${username ? `，READY 用户名 ${username}` : ''}。`);
    if (!username) ctx.out('这次确认时还没有读到 READY 用户名（可洛还没连上过）。之后用 clo upgrade 升级时，这样的确认不能自动保留，要在升级后重新 clo ack identity。连上以后再确认一次就会记下用户名。');
    return 0;
  }
  if (sub === 'q0') {
    cfg.acks.q0Recorded = true;
    writeConfig(ctx, cfg);
    ctx.out('已记录 Q0：你确认看过自己的群能收到什么。');
    return 0;
  }
  if (sub === 'd3') {
    if (!need(positional[1], 'D3 的决定').trim()) throw new CliError('D3 的决定不能为空。');
    if (!d3SetOfConfig(ctx, cfg)) throw new CliError(`没有记录 D3：${D3_UNSETTLED}`);
    return recordD3(ctx, positional[1], 'ack') ? 0 : 1;
  }
  if (sub === 'hard-cap') return ackHardCap(ctx, cfg, positional, flags);
  if (sub === 'search-cap') return ackSearchCap(ctx, cfg, positional, flags);
  throw new CliError(USAGE);
}

// `clo d3 list | forget <n>`: the D3 records kept per recipient set (d3Records.js; DECISIONS.md, 用户定的（2026-12-15，
// D3 按接收方组合记录）). The record of the set in use cannot be forgotten while live: live needs D3.
function cmdD3(ctx, { positional, flags }) {
  const sub = positional[0] ?? 'list';
  const cfg = readConfig(ctx);
  assertValid(ctx, cfg);
  // current: what config.json renders now with the locks on disk. What counts is the rule the live checks use
  // (d3Records.js d3InForce): the record of the current set, or a single acks.d3 from before the records until it is
  // filed. A text in acks.d3 that is no record (stray) never counts.
  const { current, legacyHome } = d3SetsOf(ctx, cfg);
  const view = d3View(cfg, current, legacyHome);
  const { own, legacy, stray, recorded } = view;
  const records = Array.isArray(cfg.acks?.d3Records) ? cfg.acks.d3Records : [];
  if (sub === 'list') {
    if (flags['--json']) {
      ctx.out(JSON.stringify({ current, d3Recorded: recorded, legacy, stray, records: records.map((r, i) => ({ n: i + 1, current: sameD3Set(r.set, current), set: r.set, at: r.at, text: r.text })) }, null, 2));
      return 0;
    }
    ctx.out(current ? `现在的接收方组合：${d3SetText(current)}。` : `现在的接收方组合还定不下来（模型没锁定，或 config.json 的模型和锁定的不一致），记录不了 D3。${D3_NEEDS_LOCK}。`);
    if (legacy && recorded) ctx.out('D3：已记录，是以前的版本记的（只有 acks.d3，还没有按组合记）。下次 clo mode live 或换组合时，它记到它适用的那个组合下。');
    else if (legacy && view.legacyHomed) ctx.out('D3：config.json 里有以前的版本记的一条（只有 acks.d3），它适用的接收方组合不是现在的组合（或现在的组合还定不下来），现在不算数，live 会被拒绝；下次 clo mode live 或换组合时，它记到它适用的那个组合下。');
    else if (legacy) ctx.out('D3：config.json 里有以前的版本记的一条（只有 acks.d3），定不下它是给哪个接收方组合记的，现在不算数，live 会被拒绝；下次 clo mode live 或换组合时清除，要重新记录。');
    else if (recorded) ctx.out(`D3：现在的组合已记录（${String(own.at).slice(0, 10)}）。`);
    else ctx.out(current ? 'D3：现在的组合没有记录，live 会被拒绝（clo ack d3 <决定>）。' : 'D3：现在没有，live 会被拒绝。');
    if (stray) ctx.out('config.json 里的 acks.d3 不是任何接收方组合的记录（手改过，或是开发中的版本留下的），不算数；下次 clo mode live 或换组合时清除。');
    if (!records.length) ctx.out('还没有按组合保存的 D3 记录。');
    records.forEach((r, i) => ctx.out(`  ${i + 1}. ${sameD3Set(r.set, current) ? '［现在的组合］' : ''}${d3SetText(r.set)}；记于 ${String(r.at).slice(0, 10)}；原话：${r.text}`));
    return 0;
  }
  if (sub === 'forget') {
    const n = Number(positional[1]);
    if (!Number.isInteger(n) || n < 1 || n > records.length) throw new CliError('clo d3 forget 后面写 clo d3 list 列出的编号。');
    const rec = records[n - 1];
    const inUse = sameD3Set(rec.set, current);
    // While live, neither the set config.json renders now nor the set the running effective.json sends to may lose its
    // record: an unsaved edit to config.json must not let the running set's D3 go.
    const { applied } = d3SetsOf(ctx, cfg);
    const running = sameD3Set(rec.set, applied);
    if ((inUse || running) && (cfg.mode === 'live' || readEffective(ctx)?.mode === 'live')) throw new CliError('live 下不能删正在用或现在适用的这条 D3：live 要有 D3。先 clo mode dry-run。');
    cfg.acks = forgetD3In(cfg.acks, rec.set, current);
    writeConfig(ctx, cfg);
    ctx.log('cli_d3_forget', { count: 1 });
    ctx.out(`已删掉第 ${n} 条 D3 记录（${d3SetText(rec.set)}）。${inUse ? '它是现在这个组合的记录，现在也就没有 D3 了，live 之前要重新 clo ack d3 <决定>。' : '以后换到这个组合时要重新记录。'}`);
    return 0;
  }
  throw new CliError(USAGE);
}

// The registry entry of providers[name], active or not: what that entry would be if it were the one in use.
function entryProvider(cfg, name) {
  if (!cfg.providers || !Object.hasOwn(cfg.providers, name)) return null;
  return providerOfConfig({ ...cfg, activeProvider: name });
}

const HARD_CAP_REFUSALS = {
  not_attested: (name) => `${name} 接口的花费上限是 Key 自己的每日限额，由 clo mode live 读取核对，不用声明。`,
  live: () => 'live 下不能声明硬上限：之后的 clo mode live 要重新检查整套声明。先 clo mode dry-run。',
  ack: () => '硬上限声明只接受这一种：专用、非默认工作区的月度花费上限（--kind workspace_monthly），并且是关闭了自动充值的预付费额度（--prepaid-no-reload），--usd 写那个月度上限，必须是正数。',
};

// `clo ack hard-cap <name>`: the owner's word for the provider's own stop on a kind whose Key cannot be read (decision
// D2), bound to the fingerprint of the Key in .env now. Only in dry-run with no process: a running process holds the Key
// it started with, which may not be this one. The Key itself is never printed.
function ackHardCap(ctx, cfg, positional, flags) {
  const name = need(positional[1], '接口名称');
  const provider = entryProvider(cfg, name);
  if (!provider) throw new CliError(`没有叫 ${name} 的接口。用 clo provider list 查看。`);
  const usdText = typeof flags['--usd'] === 'string' ? flags['--usd'].trim() : '';
  const ack = {
    kind: typeof flags['--kind'] === 'string' ? flags['--kind'] : null,
    usd: usdText === '' ? Number.NaN : Number(usdText),
    prepaidNoReload: flags['--prepaid-no-reload'] === true,
  };
  const mode = cfg.mode === 'live' || readEffective(ctx)?.mode === 'live' ? 'live' : cfg.mode;
  const proc = processState(ctx);
  const refusal = hardCapAckRefusal({ provider, ack, mode, processRunning: proc.running });
  if (refusal === 'process') throw new CliError(`${proc.why}。运行中的进程用的是它启动时的 Key，不一定是 .env 里现在这个，所以这时不能声明。先 ${stopHint(ctx, readPidRecord(ctx.paths))}。`);
  if (refusal) throw new CliError(`${HARD_CAP_REFUSALS[refusal](name)}${refusal === 'ack' ? `（${hardCapAckProblems(ack).join('、')}）` : ''}`);
  const key = parseEnvFile(ctx.paths.envFile, [provider.keyEnv])[provider.keyEnv];
  if (!key) throw new CliError(`.env 里没有 ${provider.keyEnv}。声明要绑定到这个 Key，先由你本人填好。`);
  if (ack.usd > 31 * cfg.budget.dailyUsd && !flags['--confirm']) {
    throw new CliError(`$${ack.usd} 超过本地日预算的 31 倍（$${31 * cfg.budget.dailyUsd}）。上限越高，出错的一天可能花得越多。确实要这么高，加 --confirm。`);
  }
  const next = structuredClone(cfg);
  next.acks.hardCap = { ...next.acks.hardCap, [name]: { kind: ack.kind, usd: ack.usd, prepaidNoReload: true, at: new Date(ctx.now()).toISOString() } };
  saveAndApply(ctx, next);
  // After the config: a binding with no ack, or an ack with no binding, both still refuse live.
  withStore(ctx, (store) => createLedger({ store, getEffective: () => readEffective(ctx), fetch: ctx.fetch, getKey: () => null, log: ctx.log, now: ctx.now }).attestHardCap(provider.kind, key, 'cli'));
  ctx.log('cli_ack_hard_cap', { kind: provider.kind });
  ctx.out(`已记录 ${name} 的硬上限声明：专用工作区每月花费上限 $${ack.usd}，预付费额度，自动充值已关闭。声明绑定 .env 里现在这个 ${provider.keyEnv}；换了 Key，clo start 和 clo mode live 都会拒绝，要停下进程重新声明。`);
  ctx.out(`这个上限只靠你本人的声明，程序读不到，也核实不了。出错的一天里，最多可能花到 $${ack.usd}。`);
  return 0;
}

const SEARCH_CAP_REFUSALS = {
  not_attested: (name) => `${name} 的搜索花费上限是搜索 Key 自己的每日限额，由 clo mode live 读取核对，不用声明。`,
  live: () => 'live 下不能声明搜索的硬上限：之后的 clo mode live 要重新检查整套声明。先 clo mode dry-run。',
  ack: () => '搜索的硬上限声明只接受这一种：关闭了自动充值的预付余额（--prepaid-no-reload），--usd 写你现在在服务方控制台看到的余额，必须是正数。',
};

// `clo ack search-cap <search provider>`: the owner's word for the provider's own stop on a search provider whose Key
// cannot be read: a prepaid balance with auto-reload off, bound to the fingerprint of the search Key in .env now. Only
// in dry-run with no process, as with the chat cap. The Key must differ from every other Key in .env, the probes'
// included: names are compared and printed, values never.
function ackSearchCap(ctx, cfg, positional, flags) {
  const provider = need(positional[1], '搜索接口名称');
  if (!Object.hasOwn(SEARCH_CAPS, provider)) throw new CliError(`没有叫 ${provider} 的搜索接口。搜索接口：${Object.keys(SEARCH_CAPS).join('、')}。`);
  const usdText = typeof flags['--usd'] === 'string' ? flags['--usd'].trim() : '';
  const ack = { kind: 'prepaid_balance', usd: usdText === '' ? Number.NaN : Number(usdText), prepaidNoReload: flags['--prepaid-no-reload'] === true };
  const mode = cfg.mode === 'live' || readEffective(ctx)?.mode === 'live' ? 'live' : cfg.mode;
  const proc = processState(ctx);
  const refusal = searchCapAckRefusal({ provider, ack, mode, processRunning: proc.running });
  if (refusal === 'process') throw new CliError(`${proc.why}。运行中的进程用的是它启动时的 Key，不一定是 .env 里现在这个，所以这时不能声明。先 ${stopHint(ctx, readPidRecord(ctx.paths))}。`);
  if (refusal) throw new CliError(`${SEARCH_CAP_REFUSALS[refusal](provider)}${refusal === 'ack' ? `（${searchCapAckProblems(ack).join('、')}）` : ''}`);
  const keyName = SEARCH_KEY_ENVS[provider];
  const secrets = parseEnvFile(ctx.paths.envFile, ALL_KEY_ENVS);
  const key = secrets[keyName];
  if (!key) throw new CliError(`.env 里没有 ${keyName}。声明要绑定到这个 Key，先由你本人填好。`);
  const shared = sharedSecretNames(secrets, keyName);
  if (shared.length) throw new CliError(`.env 的 ${keyName} 和 ${shared.join('、')} 是同一个 Key。搜索要单独一个 Key，不能和别的 Key 相同。没有记录声明。`);
  if (ack.usd > 31 * cfg.budget.dailyUsd && !flags['--confirm']) {
    throw new CliError(`$${ack.usd} 超过本地日预算的 31 倍（$${31 * cfg.budget.dailyUsd}）。余额越高，出错时可能花掉的越多。确实要这么高，加 --confirm。`);
  }
  const next = structuredClone(cfg);
  next.acks.searchCap = { ...next.acks.searchCap, [provider]: { kind: ack.kind, usd: ack.usd, prepaidNoReload: true, at: new Date(ctx.now()).toISOString() } };
  saveAndApply(ctx, next);
  // After the config: a binding with no ack, or an ack with no binding, both still refuse live.
  withStore(ctx, (store) => createLedger({ store, getEffective: () => readEffective(ctx), fetch: ctx.fetch, getKey: () => null, log: ctx.log, now: ctx.now }).attestSearchCap(provider, key, 'cli'));
  ctx.log('cli_ack_search_cap', { kind: provider });
  ctx.out(`已记录 ${provider} 的搜索硬上限声明：预付余额 $${ack.usd}，自动充值已关闭。声明绑定 .env 里现在这个 ${keyName}；换了 Key 就不再搜索（回答照常），要停下进程重新声明。`);
  ctx.out('这只是你本人的声明（声明当天的余额，不是读数），程序读不到余额也核实不了。余额是整个 Perplexity 项目共用的，同一项目下的其他 Key（包括探测 Key）也会花它。出错时最多可能把余额花完。充值后要按新的余额重新声明。打开了自动充值，这个声明就不成立了，余额不再是上限：关掉自动充值再声明，否则不要用这个搜索接口。');
  return 0;
}

// --- provider ---

// Who receives the text a reply needs, by kind: what the group notice has to name.
const RECIPIENTS = { openrouter: 'OpenRouter 及实际模型提供方', anthropic: 'Anthropic' };

// A process recorded and not proved gone, or a bot holding the account with no record: { running, why }.
function processState(ctx) {
  const record = readPidRecord(ctx.paths);
  if (record) {
    const { state } = inspectGateway(ctx.paths, ctx.env);
    if (!['gone', 'mismatch', 'none'].includes(state)) {
      return { running: true, why: `${RUNTIME_LABEL[recordRuntime(record)]}（进程 ${record.pid}）${state === 'running' ? '还在运行' : '可能还在运行'}` };
    }
  }
  const untracked = untrackedBot(ctx);
  if (untracked) {
    return { running: true, why: untracked.pid === null ? 'clo.db 里的连接租约读不出来，可能有可洛进程还连着这个 AppID' : `可洛进程（进程 ${untracked.pid}）还连着这个 AppID，PID 文件里没有它` };
  }
  return { running: false, why: '' };
}

function lockState(ctx, cfg, name, kind) {
  const lock = readModelsLock(ctx.paths, kind);
  return usableLock(cfg, lock, kind, kind === 'openrouter' ? undefined : { entryName: name });
}

function hardCapState(ctx, cfg, name, provider) {
  if (provider.caps.hardCap !== 'attested') return 'Key 日限额（clo mode live 读取核对）';
  const ack = cfg.acks?.hardCap?.[name];
  if (hardCapAckProblems(ack).length) return '硬上限未声明（clo ack hard-cap）';
  return `硬上限已声明：每月 $${ack.usd}`;
}

const SWITCH_REFUSALS = {
  paid_paused: '付费暂停还在。暂停是旧接口留下的，换接口不会让它消失；先按 clo status 的提示解除。',
  decision_breaker: '判定熔断还在。先等它恢复，或排查旧接口的问题。',
  reservations: '还有预留中或未结算的记录。它们属于旧接口，先结清（clo budget accept-unsettled），或等它们结算。',
};

// Pauses that only a clean read of the old kind's Key lifts, and that clo budget clear-pause leaves alone. When that
// Key can no longer be read (revoked, account closed), nothing else lifts them: switching to another kind is then the
// way out, so the switch lifts them along with the old Key's read state. Every other pause still refuses the switch.
const SWITCH_LIFTS = new Set(['key_read_failed', 'residual', 'openrouter_key_limit', 'provider_fail']);

class SwitchRefused extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

// One transaction: a lifted pause comes back if the reset then refuses. The new provider is recorded in the same one,
// so apply accepts the config that names it, and only this command can make that record.
function resetForSwitch(ctx, cfg, kind, record) {
  const old = providerOfConfig(cfg);
  const leavesReadableKey = old?.caps?.keyReadable === true && old.kind !== kind;
  try {
    return withStore(ctx, (store) => store.tx(() => {
      const paused = store.getControl('paid_paused');
      const lifted = leavesReadableKey && SWITCH_LIFTS.has(paused) ? paused : null;
      if (lifted) store.delControl('paid_paused');
      const ledger = createLedger({ store, getEffective: () => readEffective(ctx), fetch: ctx.fetch, getKey: () => null, log: ctx.log, now: ctx.now });
      const out = ledger.resetForProviderSwitch();
      if (!out.ok) throw new SwitchRefused(out.reason);
      store.setControl(ACTIVE_PROVIDER_CONTROL, record, 'cli');
      return { ok: true, lifted };
    }));
  } catch (e) {
    if (e instanceof SwitchRefused) return { ok: false, reason: e.reason };
    throw e;
  }
}

function cmdProvider(ctx, { positional, flags }) {
  const sub = positional[0] ?? 'show';
  const cfg = readConfig(ctx);
  assertValid(ctx, cfg);
  const active = providerOfConfig(cfg);
  if (sub === 'list') {
    if (!cfg.providers) {
      ctx.out('openrouter\topenrouter\t在用（默认，没有 providers 配置）');
      return 0;
    }
    for (const [name, e] of Object.entries(cfg.providers)) {
      const p = entryProvider(cfg, name);
      ctx.out(`${name}\t${e.kind}\t${cfg.activeProvider === name ? '在用' : '未用'}\t价格${lockState(ctx, cfg, name, e.kind) ? '已锁定' : '未锁定'}\t${p.caps.keyReadable ? 'Key 可读' : 'Key 读不到（对账不可用）'}\t${hardCapState(ctx, cfg, name, p)}`);
    }
    return 0;
  }
  if (sub === 'show') {
    if (!active) throw new CliError('config.json 没有指定能用的模型接口。');
    const filled = Boolean(parseEnvFile(ctx.paths.envFile, [active.keyEnv])[active.keyEnv]);
    ctx.out(`在用的模型接口：${active.name}（${active.kind}）${active.implicit ? '，默认' : ''}`);
    ctx.out(`Key：.env 的 ${active.keyEnv}，${filled ? '已填' : '未填'}。回复所需的消息发给 ${RECIPIENTS[active.kind]}。`);
    ctx.out(`价格：${lockState(ctx, cfg, active.name, active.kind) ? '已锁定' : '未锁定'}。对账：${active.caps.keyReadable ? '读 Key 核对' : '不可用（本地估算）'}。上限：${hardCapState(ctx, cfg, active.name, active)}`);
    if (active.caps.hardCap === 'attested' && existsSync(ctx.paths.db)) {
      const bound = withStore(ctx, (store) => store.getControl(hardCapControlKey(active.kind)));
      const key = parseEnvFile(ctx.paths.envFile, [active.keyEnv])[active.keyEnv];
      const same = Boolean(key) && withStore(ctx, (store) => bound !== null && bound === store.key(key));
      ctx.out(`硬上限声明绑定的 Key：${bound === null ? '没有' : (same ? '就是 .env 里现在这个' : '不是 .env 里现在这个，要重新声明')}`);
    }
    if (!providerRulesRecorded(active.kind)) ctx.out('这个接口进入 live 的项目规则还没有记录（CLAUDE.md §8.2、DECISIONS.md），现在只能 dry-run。');
    return 0;
  }
  if (sub === 'add') {
    const name = need(positional[1], '接口名称');
    if (name !== 'anthropic') throw new CliError('这一版只能加 anthropic。OpenRouter 不用加，没有 providers 配置时就是它。');
    if (cfg.providers && Object.hasOwn(cfg.providers, name)) throw new CliError(`接口 ${name} 已经加过了。`);
    const next = structuredClone(cfg);
    if (!next.providers) {
      // The implicit OpenRouter entry becomes explicit and stays the one in use.
      next.providers = { openrouter: { kind: 'openrouter', keyEnv: KEY_ENV.openrouter } };
      next.activeProvider = 'openrouter';
      next.acks = { ...next.acks, provider: { name: 'openrouter', at: new Date(ctx.now()).toISOString() } };
    }
    next.providers[name] = { kind: 'anthropic', keyEnv: KEY_ENV.anthropic, models: { primary: 'claude-opus-5-5', decision: 'claude-haiku-5-5' } };
    saveAndApply(ctx, next);
    ctx.out(`已加入接口 ${name}（主模型 claude-opus-5-5，判定模型 claude-haiku-5-5），现在没在用，在用的还是 ${next.activeProvider}。`);
    ctx.out(`要用它：.env 里填 ${KEY_ENV.anthropic}，clo model lock --provider ${name}，再 clo provider use ${name} --confirm。`);
    return 0;
  }
  if (sub === 'use') return useProvider(ctx, cfg, need(positional[1], '接口名称'), flags);
  throw new CliError(USAGE);
}

// `clo provider use <name> --confirm`: a model change under protocol §4.2 and a change of who receives the text
// (decision D8). Only with nothing running and nothing carried over: the old kind's pauses, breaker and open rows stay
// with it, so the switch is refused while any is there.
function useProvider(ctx, cfg, name, flags) {
  if (!cfg.providers || !Object.hasOwn(cfg.providers, name)) throw new CliError(`没有叫 ${name} 的接口。先 clo provider add anthropic，或用 clo provider list 查看。`);
  const kind = cfg.providers[name].kind;
  if (cfg.activeProvider === name) {
    ctx.out(`已经在用 ${name}。`);
    return 0;
  }
  if (!flags['--confirm']) {
    throw new CliError(`换接口算一次模型变更：回复所需的消息改发给 ${RECIPIENTS[kind] ?? kind}。每个群的“已告知”会清除，要重新告知；D3 换成新的接收方组合以前的记录，没有就要重新记录，之后才能 live。确认后加 --confirm。`);
  }
  if (cfg.mode === 'live' || readEffective(ctx)?.mode === 'live') throw new CliError(`live 下不能换接口。先 clo mode dry-run，再 ${stopHint(ctx, readPidRecord(ctx.paths))}。`);
  const proc = processState(ctx);
  if (proc.running) throw new CliError(`${proc.why}。进程运行时不能换接口，先 ${stopHint(ctx, readPidRecord(ctx.paths))}。`);
  if (!lockState(ctx, cfg, name, kind)) {
    throw new CliError(kind === 'openrouter' ? '没有和配置一致的 OpenRouter 模型锁定。先 clo model refresh。' : `${name} 还没有和配置一致的价格锁定。先 clo model lock --provider ${name}。`);
  }
  const qqPlatformNotified = Boolean(flags['--qq-platform-notified']);
  if (cfg.qq?.enabled && !qqPlatformNotified) {
    throw new CliError('启用 QQ 时换接口算一次模型变更：先由你本人向平台报告模型信息的变更（QQ 协议 §4.2），再加 --qq-platform-notified。');
  }
  const next = structuredClone(cfg);
  next.activeProvider = name;
  next.acks = { ...next.acks, provider: { name, at: new Date(ctx.now()).toISOString() } };
  for (const g of Object.values(next.qq?.groups ?? {})) g.noticeGiven = false;
  // Everything that could refuse comes before the store and the files change.
  const d3 = d3AfterChange(ctx, cfg, next);
  Object.assign(next, d3.cfg);
  assertApplicable(ctx, next, { providerSwitch: true });
  const reset = resetForSwitch(ctx, cfg, kind, providerRecord(providerOfConfig(next)));
  if (!reset.ok) throw new CliError(`没有换接口：${SWITCH_REFUSALS[reset.reason] ?? reset.reason}`);
  if (reset.lifted) ctx.log('paid_resumed', { reason: reset.lifted, source: 'provider_switch' });
  writeConfig(ctx, next);
  clearBotNotices(ctx);
  printWarnings(ctx, next);
  apply(ctx, next);
  // The models now in use changed: the lock history records it like any other model change.
  writeModelsLock(ctx, readModelsLock(ctx.paths, kind), { kind, qqPlatformNotified, changed: true });
  ctx.log('cli_provider_use', { kind });
  ctx.out(`已换到接口 ${name}（${kind}）。`);
  if (reset.lifted) ctx.out(`旧接口的付费暂停 ${reset.lifted} 只有读到旧 Key 才能解除，换接口时已一并解除。`);
  ctx.out(`回复所需的消息现在发给 ${RECIPIENTS[kind] ?? kind}。已清除每个群的“已告知”（包括 /clo notice 的记录和提示过的成员名单）：要按新的接收方重新告知各群：在群里 @可洛 发 /clo notice，或你本人告知后 clo group notice-done <群>。`);
  for (const line of d3ChangeLines(d3)) ctx.out(line);
  if (cfg.qq?.enabled) ctx.out('已记录：你确认向平台报告了这次模型变更（QQ 协议 §4.2）。');
  const p = entryProvider(next, name);
  if (p.caps.keyReadable !== true) ctx.out(`这个接口读不到 Key：对账不可用，只有本地估算。进入 live 前要 clo ack hard-cap ${name}。`);
  if (!providerRulesRecorded(kind)) ctx.out('这个接口进入 live 的项目规则还没有记录（CLAUDE.md §8.2、DECISIONS.md），记录之前 clo mode live 会拒绝。');
  return 0;
}

// --- doctor, start, stop ---

function cmdDoctor(ctx, { flags }) {
  const report = runDoctor(ctx, { level: flags['--config-only'] ? CONFIG_LEVEL : FULL_LEVEL });
  ctx.out(flags['--json'] ? JSON.stringify(report, null, 2) : formatDoctor(report));
  return report.ok ? 0 : 1;
}

const CMDLINE_HINT = '读不到它的命令行，它很可能是用更高权限启动的，还在运行。从启动它的 shell 里运行这个命令。';

// A bot with no PID record that still holds the account: its lease in clo.db is fresh and its process alive. A start
// that clo was stopped in the middle of can leave one. It listens on no port, so nothing else shows it.
function untrackedBot(ctx) {
  if (!existsSync(ctx.paths.db)) return null;
  return withStore(ctx, (store) => liveBotLease({ store, now: ctx.now }));
}

// The start check the bot also runs (contract section 10): in live mode, on a kind whose spend rests on an attested
// cap, the ack must meet decision D2 and be bound to the Key the child will get, which is the one in .env; and on every
// kind the project's rules must allow live. Outside live it passes, and no database is opened for it.
function assertStartAllowed(ctx, cfg, secrets) {
  const provider = providerOfConfig(cfg);
  const live = cfg.mode === 'live';
  const kind = provider?.kind;
  const envKey = kind ? secrets[KEY_ENV[kind]] : undefined;
  const bound = live && kind ? withStore(ctx, (store) => ({ control: store.getControl(hardCapControlKey(kind)), keyFp: envKey ? store.key(envKey) : null })) : { control: null, keyFp: null };
  const check = liveStartCheck({ provider, mode: cfg.mode, ack: provider ? (cfg.acks?.hardCap?.[provider.name] ?? null) : null, ...bound });
  if (check.ok) return;
  if (check.code === 'provider') throw new CliError('config.json 没有指定能用的模型接口，不启动。');
  if (check.code === 'hard_cap') {
    throw new CliError(`live 下 ${provider.name} 接口的硬上限声明不完整，或绑定的不是 .env 里现在这个 ${provider.keyEnv}。不启动。换过 Key 的话，先 clo mode dry-run，再 clo ack hard-cap ${provider.name} 重新声明。`);
  }
  throw new CliError(`${provider.name}（${provider.kind}）接口进入 live 的项目规则还没有记录（CLAUDE.md §8.2、DECISIONS.md），live 下不启动。先 clo mode dry-run。`);
}

// What clo start and clo run both check before a spawn, with the start lock held. Returns { cfg, secrets }.
// A refusal that may clear on its own (a lookup that failed, a lease that cannot be read or is still fresh) is a
// transientError; every other refusal is definitive. clo run turns the two into different exit codes.
export function prepareStart(ctx) {
  // First: a directory that moved out (clo move export) must not connect, whatever else holds. Definitive, so clo run
  // exits 78 and systemd does not restart it.
  assertNotMovedOut(ctx, movedOutMessage);
  // A release whose files differ from its lists does not run (the owner's decision of 2026-12-16). Definitive: clo run
  // exits 78. Nothing else is gated here: doctor, status, stop and clo upgrade away from this release still work.
  const intact = releaseIntact(ctx.paths);
  if (intact !== true) throw new CliError(`在用的发布目录没有通过完整性核对（${intact}），不启动。详情：clo doctor。`);
  const cfg = readConfig(ctx);
  assertTestModeWired(cfg, ctx.env);
  const current = inspectGateway(ctx.paths, ctx.env);
  // One PID record, whoever wrote it: a Gateway an older build recorded and that is still alive blocks the bot, as a
  // running bot does. One consumer per AppID.
  if (current.state === 'running') {
    const was = recordRuntime(current.record);
    if (was !== 'own') {
      throw new CliError(`${RUNTIME_LABEL[was]}（${was} 运行时，进程 ${current.record.pid}）还在运行。同一个 AppID 只能有一个消费者，不启动 own 运行时。先 ${stopHint(ctx, current.record)}，再 clo start。`);
    }
    throw new CliError(`${RUNTIME_LABEL[was]} 已在运行（进程 ${current.record.pid}）。`);
  }
  if (current.state === 'unknown') {
    throw transientError(current.cause === 'cmdline_unreadable'
      ? `进程 ${current.record.pid} 可能还在运行。PID 文件保留。${CMDLINE_HINT}`
      : `查不到进程 ${current.record.pid} 的状态，可能还在运行。PID 文件保留，请稍后再试。`);
  }
  if (current.state !== 'none') rmSync(ctx.paths.pidFile, { force: true });
  // Before apply: a file written now would not stop it, and a second process would connect beside it.
  // Transient for clo run: a hard-killed bot's lease stays fresh for a while, and its PID may since have been reused.
  const untracked = untrackedBot(ctx);
  if (untracked) {
    throw transientError(untracked.pid === null
      ? 'clo.db 里的连接租约读不出来，可能有可洛进程还连着这个 AppID。不启动，请稍后再试。'
      : `有一个可洛进程（进程 ${untracked.pid}）还连着这个 AppID，PID 文件里没有它。同一个 AppID 只能有一个消费者，不启动。先运行 ${stopHint(ctx, null)} 请它停下，再 clo start。`);
  }

  const secrets = parseEnvFile(ctx.paths.envFile);
  requireSecrets(cfg, secrets, { renamed: renamedEnvNames(ctx.paths.envFile) });
  assertStartAllowed(ctx, cfg, secrets);
  printWarnings(ctx, cfg);
  apply(ctx, cfg);
  const report = runDoctor(ctx, { level: FULL_LEVEL });
  if (!report.ok) {
    ctx.out(formatDoctor(report));
    throw new CliError('doctor 没有通过，不启动。');
  }
  // A passing report is not printed, and these would otherwise go unseen until mode live or a separate doctor.
  for (const line of shownNotes(report)) ctx.out(line);
  return { cfg, secrets };
}

// Server layout only: the installed unit of another directory, or this directory's own unit while it runs, keeps a
// manual start out. Nothing is asked of systemctl in the dev layout, which has no service.
export function serviceRefusal(ctx, { own = true } = {}) {
  if (!isServerLayout(ctx)) return null;
  const state = unitState(ctx);
  return foreignUnitRefusal(state, ctx.paths.unitRoot) ?? (own ? ownUnitRefusal(state, ctx.paths.unitRoot) : null);
}

async function startLocked(ctx) {
  const blocked = serviceRefusal(ctx);
  if (blocked) throw new CliError(blocked.message);
  const { cfg, secrets } = prepareStart(ctx);
  const { pid } = await startOwn(ctx, cfg, { secrets });
  ctx.out(`可洛进程已启动（own 运行时）：进程 ${pid}，不监听端口，模式 ${cfg.mode}。`);
  ctx.out('连上 QQ 要等一会儿，用 clo status 确认“心跳新鲜”和“已连接”。');
  // The child's own cgroup, read after the spawn: the unit it will live and die with. A warning only.
  const scope = scopeWarningOf(ctx, pid, 'own');
  if (scope) ctx.out(scope);
  return 0;
}

// The check for a running process is inside the lock: two starts must not both find none.
const cmdStart = (ctx) => withStartLock(ctx, () => startLocked(ctx));

// Server layout: a bot the service runs is stopped by systemd, never here. A signal from here would read to clo run as
// a foreign kill (exit 72) and systemd would restart it; a stop request through clo.db would end the bot with 0, which
// systemd counts as success, so the unit would show stopped and come back at the next boot.
function systemdOwnsBot(ctx) {
  if (!isServerLayout(ctx)) return false;
  const seen = inspectGateway(ctx.paths, ctx.env);
  if (seen.record?.supervisor === 'systemd' && (seen.state === 'running' || seen.state === 'unknown')) return true;
  const state = unitState(ctx);
  return state.installed && unitNamesRoot(state, ctx.paths.unitRoot) && !['inactive', 'failed'].includes(state.active);
}

function cmdStop(ctx) {
  if (systemdOwnsBot(ctx)) {
    ctx.out(`由 systemd 用户服务管理，用 ${SYSTEMCTL_STOP} 停止。没有动任何进程。`);
    return 1;
  }
  // A start that is under way has a process the PID file may not show yet, and a stop now would miss it.
  const lock = inspectStartLock(ctx);
  if (lock.state === 'held') {
    ctx.out(lock.cause === 'unreadable'
      ? `启动锁读不出内容，可能有 clo start 正在运行。没有动任何进程。如果确认没有，删除 ${startLockFile(ctx.paths)} 后再试。`
      : `clo start 可能还在运行（进程 ${lock.record.pid}）。没有动任何进程，等它结束再 clo stop。`);
    return 1;
  }
  const r = stopGateway(ctx);
  // No record, but a bot still holds the account: it is asked to stop through clo.db, the way it polls for, and no
  // process is signalled. Its own stop drops the lease and the heartbeat.
  const untracked = !r.stopped && r.reason === 'no_pid_file' ? untrackedBot(ctx) : null;
  if (untracked?.pid) {
    withStore(ctx, (store) => store.setControl(STOP_REQUEST_KEY, String(untracked.pid), 'cli'));
    ctx.log('bot_stop_requested', { count: untracked.pid, kind: 'own' });
    ctx.out(`没有 PID 文件，但可洛进程（进程 ${untracked.pid}）还连着这个 AppID。已请它自己停下，没有结束任何进程。几秒后用 clo status 确认连接已断开。`);
    return 0;
  }
  if (untracked) {
    ctx.out('没有 PID 文件，但 clo.db 里的连接租约读不出来，可能有可洛进程还连着这个 AppID。没有动任何进程，请稍后再试 clo stop。');
    return 1;
  }
  // stoppedPid: a process this stop has just seen gone. A bot killed hard leaves its consumer lease behind, and a lease
  // naming that PID goes with it. A lease naming any other process is left alone.
  if (r.stopped) {
    noteBotDown(ctx, r.pid);
    ctx.out(`已停止 ${RUNTIME_LABEL[r.runtime]}（进程 ${r.pid}）。`);
    return 0;
  }
  if (r.reason === 'lookup_failed') {
    ctx.out(r.cause === 'cmdline_unreadable'
      ? `记录的进程可能还在运行。没有动它，PID 文件保留。${CMDLINE_HINT}`
      : '查不到记录的进程状态，它可能还在运行。没有动它，PID 文件保留，请稍后再试 clo stop。');
    return 1;
  }
  if (r.reason === 'pid_mismatch') {
    ctx.out('记录的 PID 现在属于别的进程，没有动它，已删除过期的 PID 文件。');
    return 1;
  }
  noteBotDown(ctx);
  ctx.out(r.reason === 'not_running' ? '记录的进程已不在，已删除 PID 文件。' : '没有 PID 文件，没有东西要停。');
  return 0;
}

// clo run: the foreground entry the systemd unit runs. It catches everything itself and returns only RUN_EXIT codes.
const cmdRun = (ctx, args) => runForeground(ctx, args, { prepareStart, serviceRefusal, startOwn });

// clo install / uninstall: the same checks against a running bot as clo start, then systemctl --user only.
const cmdInstall = (ctx, args) => {
  // A unit for a directory that moved out would only fail at every boot.
  assertNotMovedOut(ctx, (state) => movedOutMessage(state, { refused: INSTALL_REFUSED }));
  return installService(ctx, args, { inspectGateway, inspectStartLock, untrackedBot, noRestart: NO_RESTART_EXITS });
};
// In the xdg layout it also removes the program, under the upgrade lock and the start lock, after the same checks
// against a running bot as clo start; the configuration and the state stay (service.mjs).
const cmdUninstall = (ctx, args) => uninstallService(ctx, args, {
  inspectGateway, untrackedBot, upgradeUnfinished: upgradeOpenOrUnreadable,
  withLocks: (fn) => withLockFile(upgradeLockFile(ctx.paths), ctx, () => withLockFile(startLockFile(ctx.paths), ctx, fn, {
    busy: () => new CliError('有一个 clo start、clo run、clo move 或 clo upgrade 正在进行，等它结束再卸载。什么都没有改。'),
  }), {
    what: '升级锁',
    busy: () => new CliError('有一个 clo upgrade 正在进行，等它结束再卸载。什么都没有改。'),
  }),
});

// clo move: export works in every layout, import only in a fresh server release (a directory unpacked by hand, or an
// xdg install that has no configuration and no state yet). The checks against a running bot are the ones clo start runs.
const cmdMoveWith = (ctx, args) => cmdMove(ctx, args, { untrackedBot, systemdOwnsBot, serviceRefusal, apply, movedMessage: movedOutMessage });

// clo upgrade: the xdg layout only (it refuses elsewhere itself). The checks against a running bot, apply and the live
// check list are the ones the other commands run; test hooks (another release run in-process, a sleep, a step to stop
// at) come only through a test-mode context.
const cmdUpgradeWith = (ctx, args) => cmdUpgrade(ctx, args, {
  apply, tryEnterLive, inspectGateway, movedMessage: movedOutMessage, ...(ctx.hooks ?? {}),
});

// clo setup: the single commands' own code, in order (setup.mjs). Test hooks (a sleep) only through a test-mode context.
const cmdSetupWith = (ctx, args) => cmdSetup(ctx, args, {
  apply, saveAndApply, shownNotes, install: cmdInstall, start: cmdStart, inspectGateway, ...(ctx.hooks ?? {}),
});

const COMMANDS = {
  setup: cmdSetupWith,
  apply: cmdApply,
  config: (ctx, args) => cmdConfig(ctx, args, { saveAndApply }),
  mode: cmdMode,
  pause: cmdPause,
  resume: cmdResume,
  status: cmdStatus,
  alerts: (ctx, args) => cmdAlerts(ctx, args, ctx.hooks ?? {}),
  why: cmdWhy,
  report: cmdReport,
  group: cmdGroup,
  owner: cmdOwner,
  targets: cmdTargets,
  budget: cmdBudget,
  policy: cmdPolicy,
  model: cmdModel,
  prices: cmdPrices,
  ack: cmdAck,
  d3: cmdD3,
  provider: cmdProvider,
  search: cmdSearch,
  doctor: cmdDoctor,
  start: cmdStart,
  stop: cmdStop,
  run: cmdRun,
  install: cmdInstall,
  uninstall: cmdUninstall,
  move: cmdMoveWith,
  upgrade: cmdUpgradeWith,
};

// start.ps1 runs this with no console, so the text goes to a file it prints afterwards.
function outputToFile(argv, io) {
  if (argv[0] !== '--output-file') return { argv, io };
  const write = (s) => appendFileSync(argv[1], s);
  return { argv: argv.slice(2), io: { ...io, stdout: { write }, stderr: { write } } };
}

export async function main(rawArgv, rawIo = {}) {
  const { argv, io } = outputToFile(rawArgv, rawIo);
  // The paths are resolved here. A program base this release must not use (a marked base that is not under this
  // user's HOME, an unreadable marker) is refused before any command, with 78 so that systemd never restarts on it.
  let ctx;
  try {
    ctx = makeContext(io);
  } catch (e) {
    if (!(e instanceof ConfigError)) throw e;
    (io.stderr ?? process.stderr).write(`${e.message}\n`);
    return RUN_EXIT.refusedStart;
  }
  // Test mode only: stand-ins for what a test cannot run (the other version's bin/clo, a real wait).
  if (isTestMode(ctx.env) && io.hooks) ctx.hooks = io.hooks;
  const [command, ...rest] = argv;
  const handler = Object.hasOwn(COMMANDS, command ?? '') ? COMMANDS[command] : null;
  if (!handler) {
    ctx.out(USAGE);
    return command ? 2 : 0;
  }
  // The server layout runs on the system Node and on Linux only. The launcher checks the version too; this holds for
  // src/cli/clo.mjs run directly. 78 is a refusal systemd never restarts.
  if (isServerLayout(ctx)) {
    if (!nodeInEngines(process.versions.node)) {
      ctx.err(nodeGateMessage(process.versions.node));
      return RUN_EXIT.refusedStart;
    }
    if (process.platform !== 'linux') {
      ctx.err('服务器版只支持 Linux。');
      return RUN_EXIT.refusedStart;
    }
  }
  // xdg layout: every release sees the one configuration and state, so only the release current points to may run a
  // command. This is the single place every command passes, clo run included; 78 again.
  const notCurrent = notCurrentRefusal(ctx.paths);
  if (notCurrent && !mayRunWhenNotCurrent(argv)) {
    ctx.err(notCurrent);
    return RUN_EXIT.refusedStart;
  }
  // clo run maps every outcome to its own exit codes; the generic mapping below must never see it.
  if (handler === cmdRun) return cmdRun(ctx, parseArgs(rest));
  try {
    return await handler(ctx, parseArgs(rest));
  } catch (e) {
    if (e instanceof CliError || e instanceof ConfigError) {
      ctx.err(e.message);
      return e.exitCode ?? 1;
    }
    ctx.err(`内部错误：${e.message}`);
    return 3;
  }
}

const invoked = process.argv[1] ? resolve(process.argv[1]).toLowerCase() : '';
// Windows keeps its case-insensitive comparison; elsewhere both paths go through realpath, so a symlink still runs.
const isMain = IS_WINDOWS ? invoked === fileURLToPath(import.meta.url).toLowerCase() : isEntryPath(process.argv[1], import.meta.url);
if (isMain) {
  process.exitCode = await main(process.argv.slice(2));
}
