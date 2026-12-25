// Status report for the console. No cost or ID leaves this machine through it; IDs are masked here too.
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { LAYOUT_XDG, providerOfConfig, providerOfEffective, runtimeOf } from '../clo-plugin/lib/core/config.js';
import { hardCapPauseKey } from '../clo-plugin/lib/core/providers/registry.js';
import { SEARCH_CAP_PAUSE, searchCapAckProblems, searchCapsOf } from '../clo-plugin/lib/core/providers/searchRegistry.js';
import { isQuietHours, shanghaiDay, usageWarnCounter, usageWarnHoldCounter } from '../clo-plugin/lib/core/ids.js';
import { MOVED_IN_CONTROL, MOVED_OUT_FILE, movedOutAt } from '../clo-plugin/lib/core/moved.js';
import { openStore } from '../clo-plugin/lib/core/store.js';
import { createLedger, PROVIDER_RETRY_MS } from '../clo-plugin/lib/core/ledger.js';
import { budgetLinesOf } from '../clo-plugin/lib/core/budgetLines.js';
import { DIRECT_PER_HOUR } from '../clo-plugin/lib/core/contentPolicy.js';
import { botNoticeCovers, d3SetsOf, maskId, noticeToldOf, readConfig, readEffective, readNoticeLines, toldWords } from './common.mjs';
import { groupReach, withJournal } from './journal.mjs';
import { noticeVariantOf } from '../clo-plugin/lib/core/notice.js';
import { TONE_NAMES } from '../clo-plugin/lib/core/tone.js';
import { inspectGateway, recordRuntime, RUNTIME_LABEL, scopeWarningOf } from './lifecycle.mjs';
import { upgradeStatusLines } from './upgrade.mjs';
import { localRulesReport } from './policy-rules.mjs';
import { LOCAL_RULES_FILE } from '../clo-plugin/lib/core/localRules.js';
import { alertLine } from './alerts.mjs';
import { priceStatusLines, priceStatusOf } from './prices.mjs';
import { d3SetText, d3View, sameD3Set } from '../clo-plugin/lib/core/d3Records.js';

const HEARTBEAT_FRESH_MS = 90000;
// clo status lists the newest unread alerts only; --json and clo alerts list have all of them.
export const STATUS_ALERTS_SHOWN = 20;
// The alerts the text report lists, oldest first, as before: the newest STATUS_ALERTS_SHOWN.
export const shownAlerts = (alerts) => alerts.slice(-STATUS_ALERTS_SHOWN);

const clock = (ms) => (ms === null || ms === undefined ? '无' : new Date(ms + 8 * 3600000).toISOString().replace('T', ' ').slice(0, 19));

// D3 per recipient set (d3Records.js), read the way clo d3 list and the live checks read it: against the set config.json
// sends to with the locks on disk (null when not settled). recorded: d3InForce has a text (the set's own record, or a
// single acks.d3 from before the records until it is filed); stray: acks.d3 holds a text that is no record (never counts).
function d3StatusOf(ctx, cfg) {
  const { current: set, legacyHome } = cfg ? d3SetsOf(ctx, cfg) : { current: null, legacyHome: null };
  const records = Array.isArray(cfg?.acks?.d3Records) ? cfg.acks.d3Records : [];
  const view = d3View(cfg, set, legacyHome);
  return { set, setText: set ? d3SetText(set) : null, recordedAt: view.own && view.recorded ? String(view.own.at).slice(0, 10) : null, recorded: view.recorded, legacy: view.legacy, stray: view.stray, others: records.filter((r) => !sameD3Set(r?.set, set)).length };
}

function localRulesShown(ctx, effective) {
  if (!effective?.contentPolicy?.rulesFile) return null;
  const rep = localRulesReport(ctx, effective.contentPolicy);
  return !rep.ok || rep.exists ? rep : null;
}

// The once-a-day usage warning (budget.warnAtPercent, owner's decision of 2026-12-24), read-only: the threshold the
// running process reads from the effective file, today's used share by the figure the gate compares (ledger.usedBefore
// with no message of its own: holds of turns still running are left out), how many groups have had the line today, and
// whether the day-wide hold is set. byKeyLimit: the share is of the chat Key's daily limit, which is below the @ line.
function usageWarnStatus(store, effective, at) {
  const percent = effective?.budget?.warnAtPercent;
  const out = { percent: Number.isInteger(percent) ? percent : null, on: Number.isInteger(percent) && percent >= 1 && percent <= 99, usedPercent: null, byKeyLimit: false, groupsWarned: 0, held: false };
  try {
    const suffix = `:${shanghaiDay(at)}`;
    const prefix = usageWarnCounter('', at).slice(0, -suffix.length);
    out.groupsWarned = store.q('SELECT key FROM counters WHERE value>0 AND expires_at>?').all(at).filter((r) => r.key.startsWith(prefix) && r.key.endsWith(suffix)).length;
    out.held = store.peekCounter(usageWarnHoldCounter(at)) > 0;
    const used = createLedger({ store, getEffective: () => effective, fetch: null, getKey: () => null, now: () => at, setTimer: () => null, clearTimer: () => {} }).usedBefore();
    if (used) {
      out.usedPercent = Math.floor((used.usedMicros * 100) / used.warnLineMicros);
      out.byKeyLimit = used.warnLineMicros < used.lineMicros;
    }
  } catch {
    // What could not be read is left out of the line.
  }
  return out;
}

// The one line of clo status about it. Nothing of it is sent anywhere; the percent shown is for the console only.
export function usageWarnLine(w, providerKind) {
  if (!w) return null;
  if (w.percent === null) return '用量提醒：关（effective.json 里没有 budget.warnAtPercent；运行 clo apply 之后默认 80）';
  if (!w.on) return w.percent === 0 ? '用量提醒：关（budget.warnAtPercent 是 0）' : `用量提醒：关（effective.json 里的 budget.warnAtPercent 是 ${w.percent}，不在 1 到 99 之间）`;
  const base = w.byKeyLimit ? '对话 Key 的日限额（它比 @ 那条线低，按它算）' : '今日额度（@ 那条线）';
  const used = w.usedPercent === null ? '' : `；现在已用 ${w.usedPercent}%（不算还在进行的回合的预留）`;
  const held = w.held ? '；今天有一段带提醒的回复被 QQ 判定内容违规，今天所有群都不再加' : '';
  const unseen = providerKind === 'anthropic' ? '。直连 Anthropic 时提醒看不到服务方的上限：工作区月度上限或预付额度先用完的话，她会没有提醒就停' : '';
  return `用量提醒：今天的用量到${base}的 ${w.percent}% 之后，每个群的下一次回答末尾加一句提示，每群每天一次${used}；今天已提醒 ${w.groupsWarned} 个群${held}${unseen}`;
}

function paidTrialOf(store, effective, now) {
  if (!effective) return null;
  try {
    return createLedger({ store, getEffective: () => effective, fetch: null, getKey: () => null, now, setTimer: () => null, clearTimer: () => {} }).paidTrialState();
  } catch {
    return null;
  }
}

// What the owner reads while provider_fail stands and she tries by herself, for clo status and clo budget show.
export function paidTrialLine(trial, at) {
  if (!trial) return null;
  const when = trial.nextAt <= at ? '现在起' : `${clock(trial.nextAt)} 起`;
  const last = trial.lastTrialAt === null ? '' : `上一次试在 ${clock(trial.lastTrialAt)} 开始，到现在还没有恢复。`;
  // Cleared with unsettled rows about, this pause becomes usage_missing, which never ends by itself. So the rows first:
  // the owner who stops halfway still has a pause that does.
  const clear = trial.unsettled > 0 ? '先 clo budget accept-unsettled，再 clo budget clear-pause' : 'clo budget clear-pause';
  const why = trial.unsettled > 0 ? `（有 ${trial.unsettled} 笔没收到用量，不先结清的话解除了付费还是停着，而且她不会自己再试）` : '';
  const head = `付费暂停 provider_fail：主模型连续失败。${last}`;
  if (trial.blocked === 'mode') return `${head}现在是 dry-run，她不会自己再试。要回到 live，${trial.unsettled > 0 ? clear : `先 ${clear}`}，再 clo mode live${why}。`;
  if (trial.blocked === 'paused') return `${head}现在全局暂停着，她不会自己再试。clo resume 之后，真实 @ 或回复她的消息才会放过去试。`;
  if (trial.blocked === 'hard_cap') return `${head}硬上限也没有核实，她不会自己再试。先按“硬上限未核实”那一行处理。`;
  if (trial.blocked === 'budget') return `${head}今天的额度也用完了（没收到用量的按预留额计入），额度恢复之前她不会自己再试。`;
  return `${head}她会自己再试：${when}，下一条真实 @ 或回复她的消息会放过去试一次（不带搜索，每 ${PROVIDER_RETRY_MS / 60000} 分钟最多一次），答上来就自动恢复。不想等就${trial.unsettled > 0 ? '' : ' '}${clear}${why}。`;
}

// How a group was told (common.mjs noticeToldOf), read through the open store. A record that cannot be read is no record.
function toldIn(store, effective, lines, id, group) {
  let record = null;
  let variant = null;
  try {
    record = store.noticeOf(store.key(id));
    variant = effective ? noticeVariantOf(effective, id) : null;
  } catch {
    record = null;
  }
  return noticeToldOf(group, record, variant, lines);
}

export function collectStatus(ctx) {
  const { paths, env, now } = ctx;
  const at = now();
  // A broken config must not hide whether the process is up.
  let cfg = null;
  let configError = false;
  try {
    cfg = existsSync(paths.configJson) ? readConfig(ctx) : null;
  } catch {
    configError = true;
  }
  const effective = readEffective(ctx);
  const gateway = inspectGateway(paths, env);
  // The moved-out lock of clo move export, all three copies, read before the store is opened. Read the way every start
  // path reads it, so what this says is what start, run, install and mode live will do.
  const moved = movedOutAt(paths);
  const report = {
    at,
    configError,
    mode: cfg?.mode ?? null,
    effectiveMode: effective?.mode ?? null,
    // The owner's rules file, shown when there is one (or when it cannot be used: then the bot will not start).
    localRules: localRulesShown(ctx, effective),
    // What the next start runs, and what the PID record says is running. They differ until a stop and a start.
    runtime: cfg ? runtimeOf(cfg) : runtimeOf(effective),
    pidRuntime: gateway.record ? recordRuntime(gateway.record) : null,
    // 'systemd' or 'foreground' for a bot started by clo run, null for clo start.
    supervisor: gateway.record?.supervisor ?? null,
    qqEnabled: cfg?.qq?.enabled ?? false,
    appIdMasked: cfg?.qq?.appId ? maskId(cfg.qq.appId) : null,
    identityConfirmed: Boolean(cfg?.qq?.appId) && cfg?.acks?.identityConfirmedAppId === cfg?.qq?.appId,
    d3Recorded: d3StatusOf(ctx, cfg).recorded,
    // D3 per recipient set: the set the running file sends to, the date of its own record, and how many records are
    // kept for other sets (clo d3 list).
    d3: d3StatusOf(ctx, cfg),
    pid: gateway.record?.pid ?? null,
    pidState: gateway.state,
    // When the process the PID record names was started (milliseconds), only while that process is running: her group
    // memory lives in that process and starts there.
    processStartedAt: null,
    // Only for a process matched to its record: a PID that is gone or reused says nothing about the bot.
    scopeWarning: gateway.state === 'running' ? scopeWarningOf(ctx, gateway.record.pid, recordRuntime(gateway.record)) : null,
    quietHoursNow: cfg?.quietHours ? isQuietHours(at, cfg.quietHours) : null,
    groups: [],
    paidTrial: null,
    db: null,
    provider: null,
    // sources: which copies were seen ('file', 'db', 'config') or failed closed ('*_unreadable', 'path').
    movedOut: moved.latched ? { bundleId: moved.bundleId, at: moved.at, sources: moved.sources } : null,
    // { bundleId, at } once clo move import has put a bundle's state here.
    movedIn: null,
    // clo upgrade (xdg layout only): where a switch of the release stands, and the release --rollback goes to, as lines.
    upgrade: [],
    // xdg layout only: { layoutKind, release }.
    install: null,
  };
  // The xdg layout: where the three parts are, by their fixed names under ~ (no home directory, no user name), which
  // release runs, and where a switch of the release stands. The plain layout has no clo upgrade and no such line.
  if (paths.layoutKind === LAYOUT_XDG) {
    report.install = { layoutKind: LAYOUT_XDG, release: basename(paths.repoRoot) };
    try {
      report.upgrade = upgradeStatusLines(ctx);
    } catch {
      report.upgrade = ['升级：读不出升级记录。'];
    }
  }
  // The provider config.json names, or, with no readable config, the one the effective file runs on. Only the name, the
  // kind and whether its Key can be read leave here; capabilities come from code by kind.
  const p = cfg ? providerOfConfig(cfg) : (effective ? providerOfEffective(effective) : null);
  if (p) report.provider = { name: p.name, kind: p.kind, implicit: p.implicit, keyReadable: p.caps.keyReadable === true, hardCapPaused: null };
  else if (cfg) report.provider = { name: null, kind: null, implicit: false, keyReadable: false, hardCapPaused: null };
  const startedMs = gateway.state === 'running' ? Date.parse(gateway.record?.startedAt ?? '') : NaN;
  if (Number.isFinite(startedMs)) report.processStartedAt = startedMs;
  const groups = cfg?.qq?.groups ?? {};
  // The notice texts in force, to say whether a group told by /clo notice was told this text.
  const noticeLinesNow = readNoticeLines(effective);
  if (existsSync(paths.db)) {
    const store = openStore(paths.db, { now });
    try {
      const snap = store.statusSnapshot(at);
      report.db = { ...snap, readyUsername: store.getControl('ready_username'), discoveryUntil: store.getControl('discovery_until'), residualOver: store.getControl('residual_over') };
      report.movedIn = movedInOf(store.getControl(MOVED_IN_CONTROL));
      // The hard-cap pause of the active kind. It is not a paid_paused reason, so statusSnapshot does not show it.
      if (report.provider?.kind) report.provider.hardCapPaused = store.getControl(hardCapPauseKey(report.provider.kind));
      const owned = cfg?.qq?.owner?.groupMember ?? {};
      report.groups = Object.entries(groups).map(([id, g]) => {
        const told = toldIn(store, effective, noticeLinesNow, id, g);
        return {
          label: g.label, idMasked: maskId(id), paused: snap.paused.groups.includes(store.key(id)),
          interject: g.interject, nameMention: g.nameMention, displayNames: g.displayNames === true, images: g.images === true, followUp: g.followUp === true, tone: g.tone === 'playful' ? 'playful' : 'steady', noticeGiven: g.noticeGiven,
          noticeSent: botNoticeCovers(store, effective, id), owners: owned[id]?.length ?? 0,
          // own_words, same, changed or unknown (noticeToldOf), null when not told; noticeStamped: a /clo notice record
          // that holds a stamp of its text.
          noticeText: told.text, noticeStamped: told.stamped,
          lastOrdinaryAt: null, lastAnswerAt: null,
        };
      });
      report.day = shanghaiDay(at);
      // Today's lines as the ledger draws them (budgetLines.js): with a month's budget they follow what is left of it.
      if (effective?.budget) {
        try {
          report.lines = createLedger({ store, getEffective: () => effective, fetch: null, getKey: () => null, now, setTimer: () => null, clearTimer: () => {} }).lines(at);
        } catch {
          report.lines = null;
        }
      }
      // While provider_fail stands where the bot tries again by itself: when the next trial may run (ledger.js).
      report.paidTrial = paidTrialOf(store, effective, now);
      report.usageWarn = usageWarnStatus(store, effective, at);
      // On the Anthropic kind: which prices the bot counts with, and how the price fetcher last went.
      report.prices = priceStatusOf(store, effective, at);
    } finally {
      store.close();
    }
  } else {
    const owned = cfg?.qq?.owner?.groupMember ?? {};
    report.groups = Object.entries(groups).map(([id, g]) => ({
      label: g.label, idMasked: maskId(id), paused: false,
      interject: g.interject, nameMention: g.nameMention, displayNames: g.displayNames === true, images: g.images === true, followUp: g.followUp === true, tone: g.tone === 'playful' ? 'playful' : 'steady', noticeGiven: g.noticeGiven, noticeSent: false, owners: owned[id]?.length ?? 0,
      noticeText: g.noticeGiven === true ? 'own_words' : null, noticeStamped: false, lastOrdinaryAt: null, lastAnswerAt: null,
    }));
  }
  // Per group, from the rows still kept and read-only (journal.mjs groupReach, which doctor's group_reach reads too): the
  // newest plain message and the newest answer confirmed sent. groupRecordsRead: whether the rows could be read at all.
  report.groupRecordsRead = false;
  try {
    const eventDays = effective?.retention?.eventDays ?? cfg?.retention?.eventDays;
    const reach = withJournal(ctx, (db) => (db ? groupReach(db, cfg, { at, eventDays }) : null));
    if (reach) {
      Object.keys(groups).forEach((id, i) => {
        const r = reach.get(id);
        if (!r || !report.groups[i]) return;
        report.groups[i].lastOrdinaryAt = r.lastOrdinaryAt;
        report.groups[i].lastAnswerAt = r.lastAnswerAt;
      });
      report.groupRecordsRead = true;
    }
  } catch {
    report.groupRecordsRead = false;
  }
  // /readyz and the ready log line depend on channel state (observed), so neither is used.
  const heartbeatAt = report.db?.heartbeatAt ?? null;
  report.heartbeatFresh = heartbeatAt !== null && at - heartbeatAt <= HEARTBEAT_FRESH_MS;
  report.alive = report.pidState === 'running' && report.heartbeatFresh;
  report.budget = effective?.budget ?? null;
  // Search as the running process reads it: on only when the effective file carries the block.
  const search = effective?.search ?? null;
  // attested: the provider's Key cannot be read, so the cap is the owner's declared prepaid balance (capUsd, null while
  // undeclared) and the spend is a local count. capPaused: that provider's cap pause.
  const attested = searchCapsOf(search?.provider)?.hardCap === 'attested';
  report.search = search
    ? {
      on: true, provider: search.provider, perDay: search.perDay, priceLocked: Boolean(search.price), keyDailyLimitUsd: effective.budget?.searchKeyDailyLimitUsd ?? null,
      groupsOn: Object.values(effective.qq?.groups ?? {}).filter((g) => g.search === true).length,
      attested, inline: searchCapsOf(search.provider)?.inline === true, capUsd: attested && searchCapAckProblems(search.hardCap).length === 0 ? search.hardCap.usd : null, capPaused: null,
    }
    : { on: false };
  // From the snapshot, which reads it for the provider the console turned on (search_enabled).
  if (attested) report.search.capPaused = report.db?.searchCapPaused ?? null;
  return report;
}

// The moved_in row as import wrote it, or null for anything else.
function movedInOf(text) {
  if (!text) return null;
  try {
    const v = JSON.parse(text);
    return /^[0-9a-f]{16}$/.test(v?.bundleId ?? '') && typeof v.at === 'string' ? { bundleId: v.bundleId, at: v.at } : null;
  } catch {
    return null;
  }
}

const yn = (v) => (v ? '是' : '否');

const MOVED_COPY = { file: MOVED_OUT_FILE, db: 'clo.db', config: 'config.json' };
const MOVED_SOURCE = {
  ...MOVED_COPY,
  file_unreadable: `${MOVED_OUT_FILE}（读不出来）`, db_unreadable: 'clo.db（读不出来）', config_unreadable: 'config.json（读不出来）', path: '（找不到锁文件的位置）',
};

// The lines of the moved-out lock: whether it holds, what refuses, how to lift it, and whether the three copies agree.
export function movedOutLines(m) {
  if (!m) return [];
  const seen = m.sources.map((x) => MOVED_SOURCE[x] ?? x).join('、');
  if (!m.bundleId) {
    return [`迁出：有迁出锁，但锁的内容读不出来（${seen}）。照已锁住处理：clo start、clo run、clo install、clo mode live 都会拒绝。先查清这几个文件的权限和内容，再 clo move show。`];
  }
  const lines = [`迁出：这个目录已经迁出（迁移包 ${m.bundleId}，${m.at}）。同一个 AppID 只能有一个消费者，clo start、clo run、clo install、clo mode live 都会拒绝。迁移没成、要回到这里运行：先到服务器上确认那边没有导入这个包，再 clo move cancel ${m.bundleId} --confirm --bundle <包目录>。`];
  const copies = Object.keys(MOVED_COPY).filter((x) => m.sources.includes(x));
  if (copies.length < 3 || m.sources.some((x) => x.endsWith('_unreadable'))) {
    const lastCopy = copies.length === 1 && m.sources.length === 1 ? `只剩 ${MOVED_COPY[copies[0]]} 这一份：它也删了，这个目录就不再锁住。` : '';
    lines.push(`  三份锁不一致（看到的：${seen}）。任何一份都算锁住。${lastCopy}`);
  }
  return lines;
}

// A residual is today's sum of unattributed rows. Later reads do not remove them, and no command does.
export const RESIDUAL_EXIT = 'Key 上有本地记录解释不了的花费，先核对 OpenRouter 账单。这笔花费按上海日累计，之后的读数和充值都不会让它减少，通常要到上海时间零点后的第一次 Key 读取才解除，没有命令能提前解除。';
export const residualBehind = (reason, over) => (reason !== null && reason !== 'residual' && Number(over ?? 0) >= 2 ? `除了这个原因，还有 residual，解除这个原因也不会恢复付费工作。${RESIDUAL_EXIT}` : '');

// Her group memory lives in the bot process, so it starts when that process did. One sentence.
function memoryLine(s) {
  if (s.pidState === 'running') {
    return s.processStartedAt === null || s.processStartedAt === undefined
      ? '内存：可洛进程在运行，启动时间读不出来；她记得的群聊最早从启动时算起（重启就清空）。'
      : `内存：可洛进程 ${clock(s.processStartedAt)} 启动，她记得的群聊最早从那时算起（重启就清空）。`;
  }
  if (s.pidState === 'unknown') return '内存：查不到可洛进程在不在运行，她记得的群聊从什么时候算起不知道。';
  return '内存：可洛进程没有在运行，她的群聊记忆是空的。';
}

// The words after "已告知" for a group of the report. A report built before the text state existed has only the two flags.
function toldShown(g) {
  if (g.noticeGiven === true) return toldWords({ told: true, by: 'owner' }, g.label);
  if (g.noticeSent) return toldWords({ told: true, by: 'bot', text: g.noticeText ?? 'unknown', stamped: g.noticeStamped === true }, g.label);
  return '否（live 下只回 owner 命令和 /clo notice）';
}

// From the rows still kept: the newest plain message and the newest reply confirmed sent in this group.
function reachLine(g) {
  const plain = g.lastOrdinaryAt === null || g.lastOrdinaryAt === undefined
    ? '没有普通消息（没有 @ 她、也没有回复她的）'
    : `最近一条普通消息（没有 @ 她、也没有回复她的）在 ${clock(g.lastOrdinaryAt)}`;
  const answer = g.lastAnswerAt === null || g.lastAnswerAt === undefined ? '没有她发出的回复' : `她最近一次发出回复（回答或接话）在 ${clock(g.lastAnswerAt)}`;
  return `  近况（只看还留着的记录）：${plain}；${answer}。`;
}

export function formatStatus(s) {
  const lines = [];
  if (s.configError) lines.push('config.json 读不了，下面的配置项不可信。');
  lines.push(...movedOutLines(s.movedOut));
  if (s.install) lines.push(`安装：在用的版本 ${s.install.release}；程序在 ~/.local/share/clo-qq，配置（.env、config.json）在 ~/.config/clo-qq，状态在 ~/.local/state/clo-qq。`);
  lines.push(...(s.upgrade ?? []));
  if (s.movedIn) lines.push(`迁入：从迁移包 ${s.movedIn.bundleId} 导入（${s.movedIn.at}）。`);
  lines.push(`模式：${s.mode ?? '无配置'}${s.effectiveMode && s.effectiveMode !== s.mode ? `（生效中：${s.effectiveMode}，运行 clo apply）` : ''}`);
  if (s.localRules) lines.push(s.localRules.ok ? `本地规则：${s.localRules.detail}` : `本地规则：${LOCAL_RULES_FILE} 读不了或格式不对，可洛进程不会启动`);
  lines.push(`QQ：${s.qqEnabled ? '启用' : '关闭'}，AppID ${s.appIdMasked ?? '未填'}，身份已确认：${yn(s.identityConfirmed)}${s.db?.readyUsername ? `，READY 用户名：${s.db.readyUsername}` : ''}`);
  const d3 = s.d3 ?? {};
  const d3Set = d3.setText ? `；接收方组合：${d3.setText}${s.d3Recorded && d3.recordedAt ? `，这条记于 ${d3.recordedAt}` : ''}` : '';
  const d3Others = d3.others ? `；另有 ${d3.others} 条别的组合的记录，换回那个组合时照样适用（clo d3 list）` : '';
  const d3Legacy = !d3.legacy ? '' : s.d3Recorded
    ? '；是以前的版本记的（只有 acks.d3），下次 clo mode live 或换组合时记到它适用的组合下（定不下是哪个组合时清除）'
    : '；config.json 里有以前的版本记的一条（只有 acks.d3），它不是给现在的组合记的（或现在的组合还定不下来），不算数';
  const d3State = s.d3Recorded ? '已记录' : `未记录，live 会被拒绝${d3.setText ? '' : '（接收方组合还定不下来：模型没锁定，或 config.json 的模型和锁定的不一致；先锁定模型，再记录 D3）'}`;
  const d3Stray = d3.stray ? '；config.json 里的 acks.d3 不是任何接收方组合的记录（手改过，或是开发中的版本留下的），不算数' : '';
  lines.push(`D3：${d3State}${d3Set}${d3Legacy}${d3Stray}${d3Others}`);
  const pidText = { none: '没有 PID 文件', gone: '记录的进程已不在', mismatch: 'PID 已被其他进程占用', unknown: '查不到进程状态，可能还在运行', running: `进程 ${s.pid} 在运行` }[s.pidState];
  const label = RUNTIME_LABEL[s.pidRuntime ?? s.runtime] ?? 'Gateway';
  const supervised = { systemd: '（由 systemd 管理，用 systemctl --user stop clo-qq 停止）', foreground: '（clo run 在前台运行）' }[s.supervisor] ?? '';
  lines.push(`${label}：${pidText}${s.pidState === 'running' ? supervised : ''}；心跳新鲜：${yn(s.heartbeatFresh)}；判定存活：${yn(s.alive)}`);
  lines.push(memoryLine(s));
  if (s.scopeWarning) lines.push(s.scopeWarning);
  const p = s.provider;
  // Shown once a providers block exists, or whenever the provider is not the implicit OpenRouter one.
  if (p && !p.implicit) {
    lines.push(p.kind ? `模型接口：${p.name}（${p.kind}）` : '模型接口：config.json 没有指定能用的接口，不能调用模型');
    lines.push(...priceStatusLines(s.prices ?? null));
    if (p.kind && !p.keyReadable) lines.push('对账：不可用（本地估算）。这个接口读不到 Key 的花费和限额，花费只按本地估算；未结算记录要用 clo budget accept-unsettled 结清，付费暂停要用 clo budget clear-pause 解除（live 下遇到 provider_fail 她也会自己再试）。');
  }
  if (p?.hardCapPaused) {
    const why = p.hardCapPaused === 'provider_rules'
      ? '这个接口进入 live 的项目规则还没有记录（CLAUDE.md §8.2、DECISIONS.md），启动检查没有通过'
      : '启动时声明的硬上限和进程用的 Key 对不上，或声明不完整';
    lines.push(`硬上限未核实：${p.name ?? p.kind} 的付费工作已暂停（${p.hardCapPaused}）。${why}。只有在 dry-run、进程停止时重新 clo ack hard-cap ${p.name ?? p.kind} 才解除。`);
  }
  // Only for a record an older build left: its Gateway is not what this build starts.
  if (s.pidRuntime && s.pidRuntime !== 'own') lines.push(`运行时：配置为 ${s.runtime}，记录的进程是 ${s.pidRuntime}，clo stop 再 clo start 才会切换`);
  if (s.groups.length === 0) lines.push('群：无（空列表表示全部关闭）');
  for (const g of s.groups) {
    lines.push(`群 ${g.label}（${g.idMasked}）：暂停 ${yn(g.paused)}，插话 ${yn(g.interject)}，点名 ${yn(g.nameMention)}，显示名 ${yn(g.displayNames)}，看图 ${yn(g.images)}，追问 ${yn(g.followUp)}，语气 ${TONE_NAMES[g.tone]}，已告知 ${toldShown(g)}，owner ${g.owners} 人`);
    if (s.groupRecordsRead) lines.push(reachLine(g));
  }
  if (!s.db) {
    lines.push('数据库：还没创建（首次启动时创建）');
    return lines.join('\n');
  }
  const d = s.db;
  lines.push(`连接：${d.connected ? '已连接' : '未连接'}；最近 READY：${clock(d.lastReadyAt)}；最近事件：${clock(d.lastEventAt)}；最近心跳：${clock(d.heartbeatAt)}`);
  lines.push(`暂停：全局 ${yn(d.paused.global)}，插话 ${yn(d.paused.interject)}，付费 ${d.paidPaused ?? '否'}，判定 ${d.decisionPausedAt === null ? '否' : `熔断中（最近失败或试探：${clock(d.decisionPausedAt)}）`}`);
  if (d.paidPaused === 'openrouter_credits') lines.push('付费暂停 openrouter_credits：充值后可用 clo budget clear-pause 解除（还有未结算记录时转为 usage_missing），否则等待后自动重试。');
  if (d.paidPaused === 'usage_missing') lines.push('付费暂停 usage_missing：未结算记录结清后自动解除，也可以用 clo budget accept-unsettled 按预留额结清。');
  if (d.paidPaused === 'usage_unavailable') lines.push('付费暂停 usage_unavailable：不会自动解除。排查后用 clo budget clear-pause 解除并重启可洛进程。');
  const trialLine = d.paidPaused === 'provider_fail' ? paidTrialLine(s.paidTrial ?? null, s.at) : null;
  if (trialLine) lines.push(trialLine);
  if (d.paidPaused === 'residual') lines.push(`付费暂停 residual：${RESIDUAL_EXIT}`);
  const behind = residualBehind(d.paidPaused, d.residualOver);
  if (behind) lines.push(`付费暂停 ${d.paidPaused}：${behind}`);
  if (d.terminalClose) lines.push(`平台关闭连接：关闭码 ${d.terminalClose}。已停止，不重连。原因不做推断；处理后用 clo ack terminal 解除。`);
  if (d.discoveryUntil && Number(d.discoveryUntil) > s.at) lines.push(`ID 采集：开启中，到 ${clock(Number(d.discoveryUntil))}`);
  const us = (m) => `$${(m / 1e6).toFixed(4)}`;
  // Today's lines: the ledger's (s.lines), or the configured ones when it could not be read.
  const b = s.budget ? budgetLinesOf(s.budget) : null;
  const L = s.lines ?? b;
  const line = (k) => (L ? `$${(L[k] / 1e6).toFixed(2)}` : '');
  if (L?.monthly !== undefined) {
    lines.push(`月度预算：$${(L.monthly / 1e6).toFixed(2)}，本期 ${L.start} 起，${L.next} 重置；今天之前本期已花 ${us(L.monthSpentBefore)}，还剩 ${L.daysLeft} 天（含今天）；今日额度 ${line('daily')}（剩下的平均分到剩下的天，今天定了就不变）`);
  }
  lines.push(`今日花费（上海日）：插话 ${us(d.spendToday.interject)}${L ? `/${line('interject')}` : ''}，点名 ${us(d.spendToday.named)}${L ? `（全部到 ${line('named')} 停）` : ''}，@ ${us(d.spendToday.addressed)}${L ? `（全部到 ${line('addressed')} 停）` : ''}，未归属 ${us(d.spendToday.none)}。当天已花的没到线就放行，最后一个回合可能越线一点，月度预算下之后几天会扣回来`);
  const warnLine = usageWarnLine(s.usageWarn ?? null, s.provider?.kind ?? null);
  if (warnLine) lines.push(warnLine);
  // Search: shown while it is on, and while anything of it is left (a pause, today's spend).
  const sr = s.search ?? { on: false };
  if (sr.on || d.searchPaused || (d.spendToday.search ?? 0) > 0) {
    const count = sr.on ? `${d.searchCountToday ?? 0}/${sr.perDay} 次` : `${d.searchCountToday ?? 0} 次`;
    const price = sr.on && !sr.priceLocked ? '；价格还没锁定（clo search lock），不会搜索' : '';
    if (sr.on && sr.attested) {
      const cap = sr.capUsd === null ? '硬上限还没有声明（clo ack search-cap）' : `硬上限：你声明的预付余额 $${sr.capUsd}（声明时的数，不是现在的余额）`;
      lines.push(`搜索：打开（${sr.provider}，${sr.groupsOn} 个群）；今日 ${count}，搜索花费（本地计数） ${us(d.spendToday.search ?? 0)}${L ? `（当天总花费到 ${line('search')} 停）` : ''}；搜索暂停：${d.searchPaused ?? (sr.capPaused ? SEARCH_CAP_PAUSE : '否')}${price}；${cap}。这个接口没有按 Key 的限额，也读不到用量：搜索花费只是本地计数，按手抄的锁定价计，没法对账，出错时最多可能把余额花完`);
      if (sr.capPaused === 'search_rules') {
        lines.push(`搜索在 live 下暂停：${sr.provider} 的搜索已暂停（${sr.capPaused}），回答照常，只是不搜索。这个搜索接口进入 live 的项目规则在这个版本里没有记录；声明本身没有问题，重新声明也不会让它在 live 里搜索。要 live 里搜索，换回 openrouter-sonar。`);
      } else if (sr.capPaused) {
        lines.push(`搜索硬上限未核实：${sr.provider} 的搜索已暂停（${sr.capPaused}），回答照常，只是不搜索。声明的硬上限和进程用的搜索 Key 对不上，或声明不完整。只有在 dry-run、进程停止时重新 clo ack search-cap ${sr.provider} 才解除。`);
      }
    } else {
      const key = !sr.on ? '' : sr.inline
        ? '；Claude 内联搜索，没有单独的 Key，花费记在对话 Key 上，归 Anthropic 工作区月度上限管'
        : `；搜索 Key 日限额（配置）$${sr.keyDailyLimitUsd}，只有它能拒绝请求`;
      lines.push(`搜索：${sr.on ? `打开（${sr.inline ? `${sr.provider}，` : ''}${sr.groupsOn} 个群）` : '关闭'}；今日 ${count}，花费 ${us(d.spendToday.search ?? 0)}${L ? `（当天总花费到 ${line('search')} 停）` : ''}；搜索暂停：${d.searchPaused ?? '否'}${price}${key}`);
    }
  }
  // ref_key is null both when ref_idx is missing and when it is not a string. Only exit_post's refState tells them apart.
  lines.push(`未结算：${d.unsettled} 笔，${us(d.unsettledMicros)}；发送结果不确定：${d.sendsUncertain} 条；bot_refs：${d.botRefsSeen}（已发送但没有可用 ref_idx：${d.sendsNoRef} 条）；今日按内容类别跳过：${d.skipClassToday}`);
  const events = Object.entries(d.eventsToday).map(([k, v]) => `${k} ${v}`).join('，');
  lines.push(`今日事件：${events || '无'}`);
  // A private message leaves no event row, so it is in none of the figures above.
  lines.push(`私聊：只在 live 下回一句固定的“暂未支持私聊”，不调模型；最近一小时发出 ${d.directLinesLastHour ?? 0} 句（每人每小时最多 1 句，所有人合计每个钟点最多 ${DIRECT_PER_HOUR} 句）`);
  if (d.alerts.length === 0) lines.push('告警：无');
  const shown = shownAlerts(d.alerts);
  for (const a of shown) lines.push(alertLine(a));
  if (shown.length < d.alerts.length) lines.push(`另有 ${d.alerts.length - shown.length} 条更早的未读告警（clo alerts list 看全部，clo alerts ack 标记）`);
  return lines.join('\n');
}
