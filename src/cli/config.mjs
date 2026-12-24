// clo config show | set | unset (user's decision, 2026-12-21): read config.json with every setting explained, and
// change one setting at a time. config.json stays plain JSON and is never reformatted or filled in by apply: a value
// written once would pin today's default, as search.perAnswer 2 from the example once pinned the inline search's 5.
// set and unset write a backup first (config.json.bak), change only that one key, check the whole file and apply it.
import { chmodSync, copyFileSync, existsSync } from 'node:fs';
import { MONTH_RESET_DAY_DEFAULT } from '../clo-plugin/lib/core/budgetLines.js';
import { searchDefaultOf, searchOnInConfig, searchProviderOf } from '../clo-plugin/lib/core/providers/searchRegistry.js';
import { REPLIES_PER_PERSON_DEFAULT, USAGE_WARN_PERCENT_DEFAULT } from '../clo-plugin/lib/core/config.js';
import { PICTURES_PER_PERSON_DEFAULT } from '../clo-plugin/lib/core/images.js';
import { DEFAULT_LOG_DAYS } from '../clo-plugin/lib/core/logRotate.js';
import { CliError, readConfig } from './common.mjs';

// type: how a value typed on the command line is read. set false: shown only, with the command that changes it.
// def: what applies when the key is not written (text), or null when it is required.
const searchDef = (f) => (cfg) => `${searchDefaultOf(searchProviderOf(cfg), f)}（按在用的搜索接口）`;
const FIELDS = [
  { path: 'mode', set: 'clo mode live | clo mode dry-run', desc: '模式：dry-run 只记录不发送，live 正常回复' },
  { path: 'budget.monthlyUsd', type: 'number', def: '不写：不按月，每天固定按 dailyUsd', desc: '月度预算（美元）。写了就按月算：今日额度 =（月度预算 − 本期今天之前已花）÷ 剩下的天数（含今天），今天定了就不变；多花的之后几天少用，少花的留给后面。不能高于 Anthropic 工作区的月度上限或 OpenRouter 上的限额' },
  { path: 'budget.monthResetDay', type: 'int', def: `${MONTH_RESET_DAY_DEFAULT}`, desc: '每月几号开始新的一期（上海日），1–31；当月没有这一天时按当月最后一天。要和服务方控制台的月度上限重置日一致' },
  { path: 'budget.dailyUsd', type: 'number', def: null, desc: '每日预算（美元），等于 addressedUsd。写了月度预算时，它和下面四层只表示一天怎么分（按比例），金额由月度预算算出' },
  { path: 'budget.interjectUsd', type: 'number', def: null, desc: '插话自己的花费到这条线就停；当天总花费到 searchUsd 也停' },
  { path: 'budget.searchUsd', type: 'number', def: null, desc: '当天总花费到这条线就停止搜索（回答照常）' },
  { path: 'budget.namedUsd', type: 'number', def: null, desc: '当天总花费到这条线就不再回点名' },
  { path: 'budget.addressedUsd', type: 'number', def: null, desc: '当天总花费到这条线就不再回 @ 和回复她的消息，等于 dailyUsd。要求：插话 ≤ 搜索 ≤ 点名 ≤ @ = 每日。当天已花的没到线就放行，最后一个回合可能越线一点' },
  { path: 'budget.keyDailyLimitUsd', type: 'number', def: '不写', desc: '只在对话接口是 OpenRouter 时用：你在 OpenRouter 上给对话 Key 设的每日限额，照实写，程序会核对' },
  { path: 'budget.warnAtPercent', type: 'int', def: `${USAGE_WARN_PERCENT_DEFAULT}`, desc: '用量提醒：今天的用量到今日额度的百分之几时开始提醒，1–99 的整数，0 关掉。到了之后，每个群的下一次回答末尾加一句“我今天的用量额度快用完了”，每群每个上海日一次；只加在本来就要发的回答上（@ 她、回复她、叫到她名字的回答），不单独发消息，不写金额和百分比。各群共用一份额度，别的群用掉的也算。按 @ 那条线算；对话接口是 OpenRouter 且写了 keyDailyLimitUsd 时，按这条线和 Key 日限额里小的那个算。直连 Anthropic 时，服务方那边的上限它看不到' },
  { path: 'budget.searchKeyDailyLimitUsd', type: 'number', def: '不写', desc: '只在搜索接口是 openrouter-sonar 时用：搜索 Key 在 OpenRouter 上的每日限额，照实写' },
  { path: 'budget.maxOutputUsdPerMtok', type: 'number', def: '30', desc: '锁定型号时，输出价高于这个数（每百万 token，美元）要加 --confirm-price' },
  { path: 'claudeModel.id', set: 'clo model set-primary <id> 或 clo model lock --provider anthropic', desc: '主模型（OpenRouter 上用；直连 Anthropic 时型号在 providers.anthropic.models.primary）' },
  { path: 'claudeModel.effort', set: '改 config.json 后 clo model refresh，或直连 Anthropic 时 clo model lock --provider anthropic', desc: '主模型的思考强度：low、medium、high（Fable、Opus 5.5 不能是 none）。越高思考越多，输出花费越高' },
  { path: 'claudeModel.maxTokens', set: '改 config.json 后 clo model refresh，或直连 Anthropic 时 clo model lock --provider anthropic', desc: '主模型每次最多输出多少 token（含思考）。太小回复会被截断；它决定一次回复的预留' },
  { path: 'claudeModel.contextTokens', set: '改 config.json 后 clo model refresh，或直连 Anthropic 时 clo model lock --provider anthropic', desc: '一次回复按多少输入 token 预留（只用来算预留，不截短发出去的内容）' },
  { path: 'decisionModel.id', set: 'clo model set-decision <id> 或 clo model lock --provider anthropic', desc: '判定模型（点名、插话要不要回、要不要搜）' },
  { path: 'decisionModel.effort', set: '改 config.json 后 clo model refresh 或 clo model lock', desc: '判定模型的思考强度' },
  { path: 'decisionModel.maxTokens', set: '改 config.json 后 clo model refresh 或 clo model lock', desc: '判定模型每次最多输出多少 token' },
  { path: 'searchProvider', set: 'clo search enable --provider <接口> --confirm | clo search disable', desc: '搜索接口：none、openrouter-sonar、perplexity-search、anthropic-web-search' },
  { path: 'search.perAnswer', type: 'int', def: searchDef('perAnswer'), desc: '每次回答最多搜几次。只能往低调：anthropic-web-search 最多 5，其他最多 2' },
  { path: 'search.perDay', type: 'int', def: searchDef('perDay'), desc: '每天（上海日）最多搜几次。没有程序写死的上限，以这里为准；花费另由 searchUsd 和服务方的硬上限管' },
  { path: 'search.maxTokens', type: 'int', def: searchDef('maxTokens'), desc: 'Sonar 每次搜索最多输出多少 token（最多 1000）' },
  { path: 'search.resultMaxChars', type: 'int', def: searchDef('resultMaxChars'), desc: '交给主模型的搜索资料最多多少字（最多 3000）' },
  { path: 'search.queryMaxChars', type: 'int', def: searchDef('queryMaxChars'), desc: '搜索词最多多少字（最多 80）' },
  { path: 'timeouts.decisionMs', type: 'int', def: null, desc: '判定模型的超时（毫秒），超时就当作跳过' },
  { path: 'timeouts.turnSeconds', type: 'int', def: null, desc: '一次回复的超时（秒）' },
  { path: 'timeouts.searchMs', type: 'int', def: '20000', desc: '一次搜索的超时（毫秒，最多 30000）' },
  { path: 'prices.fetchCron', type: 'string', def: 'default（每天上海时间 4 点的某一分）', desc: '直连 Anthropic 时多久读一次价格页：default、""（关掉）或五段 cron（上海时间）' },
  { path: 'limits.repliesPerPersonPerHour', type: 'int', def: `${REPLIES_PER_PERSON_DEFAULT}`, desc: '每人每个钟点最多回答几次：真实 @、回复她、叫她名字合起来算，看图的回答也算在内。按整点重新算；超过后 @ 和回复她的收到一句说明，之后静默。叫名字另有每群每小时 12 次判定的限制' },
  { path: 'limits.picturesPerPersonPerHour', type: 'int', def: `${PICTURES_PER_PERSON_DEFAULT}`, desc: '每人每个钟点最多几次回答会看图（每次最多 2 张）。按整点重新算，超过后只答文字。高于 repliesPerPersonPerHour 的部分用不到' },
  { path: 'images.hosts', type: 'json', def: '[]', desc: '看图时另外允许下载图片的 QQ 域名，JSON 数组，只能是 .qq.com、.qq.com.cn、.qpic.cn 结尾的完整域名。日志里 image_read 的 host 不在内置表里时才要加；每群的开关是 clo group set --images' },
  { path: 'names', type: 'json', def: null, desc: '点名词，JSON 数组，比如 ["可洛","可洛小姐","Clo"]；每群另有开关（clo group set --name-mention）' },
  { path: 'interject.cooldownMinutes', type: 'int', def: null, desc: '每群插话之后冷却几分钟' },
  { path: 'interject.perHour', type: 'int', def: null, desc: '每群每小时最多插话几次' },
  { path: 'interject.perDay', type: 'int', def: null, desc: '每群每天最多插话几次' },
  { path: 'interject.windowMs', type: 'int', def: null, desc: '连续消息合并成一次判断的窗口（毫秒）' },
  { path: 'quietHours.start', type: 'string', def: null, desc: '插话免打扰开始（HH:MM，上海时间）；只影响插话' },
  { path: 'quietHours.end', type: 'string', def: null, desc: '插话免打扰结束（HH:MM）' },
  { path: 'retention.eventDays', type: 'int', def: null, desc: '事件记录保留几天' },
  { path: 'retention.sendDays', type: 'int', def: null, desc: '发送记录保留几天' },
  { path: 'retention.reservationDays', type: 'int', def: null, desc: '花费记录保留几天，要大于 30（月度预算从这里读本期的花费）' },
  { path: 'retention.contextMaxItems', type: 'int', def: null, desc: '每群内存上下文最多几条（最多 40）' },
  { path: 'retention.contextMaxAgeHours', type: 'int', def: null, desc: '内存上下文最多保留几小时（最多 24）' },
  { path: 'retention.contextMaxTokens', type: 'int', def: null, desc: '发给模型的群聊上下文最多多少 token；她自己最近一条回答另算，最多约 2000' },
  { path: 'retention.logDays', type: 'number', def: `${DEFAULT_LOG_DAYS}`, desc: '轮转出去的日志保留几天' },
  { path: 'qq.maxPartChars', type: 'int', def: '1500', desc: 'QQ 一段消息最多多少字' },
];

const fieldOf = (path) => FIELDS.find((f) => f.path === path) ?? null;

function getAt(obj, path) {
  let v = obj;
  for (const k of path.split('.')) {
    if (v === null || typeof v !== 'object' || !Object.hasOwn(v, k)) return undefined;
    v = v[k];
  }
  return v;
}

function setAt(obj, path, value) {
  const keys = path.split('.');
  let v = obj;
  for (const k of keys.slice(0, -1)) {
    if (v[k] === undefined) v[k] = {};
    if (v[k] === null || typeof v[k] !== 'object' || Array.isArray(v[k])) throw new CliError(`config.json 的 ${path} 上一层不是对象，改不了。`);
    v = v[k];
  }
  const last = keys.at(-1);
  if (value === undefined) delete v[last];
  else v[last] = value;
}

const shown = (v) => (typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v));

// What a value typed on the command line means for the field's type. The whole file is checked after.
function parseValue(field, raw) {
  if (raw === undefined) throw new CliError(`要写新的值：clo config set ${field.path} <值>`);
  if (field.type === 'number' || field.type === 'int') {
    const n = Number(raw);
    if (raw.trim() === '' || !Number.isFinite(n)) throw new CliError(`${field.path} 要写一个数，不是 ${raw}。`);
    if (field.type === 'int' && !Number.isInteger(n)) throw new CliError(`${field.path} 要写整数。`);
    return n;
  }
  if (field.type === 'json') {
    try {
      return JSON.parse(raw);
    } catch {
      throw new CliError(`${field.path} 要写 JSON，比如 '["可洛","Clo"]'（整个值用单引号包起来）。`);
    }
  }
  return raw;
}

function showFields(ctx, cfg, prefix) {
  const list = prefix ? FIELDS.filter((f) => f.path === prefix || f.path.startsWith(`${prefix}.`)) : FIELDS;
  if (list.length === 0) throw new CliError(`没有这一项：${prefix}。不写参数运行 clo config show 看全部。`);
  let section = null;
  for (const f of list) {
    const top = f.path.split('.')[0];
    if (top !== section) {
      section = top;
      ctx.out(`[${top}]`);
    }
    const v = getAt(cfg, f.path);
    const def = typeof f.def === 'function' ? f.def(cfg) : f.def;
    const value = v !== undefined ? `${shown(v)}（配置）` : def === null ? '未写（必填）' : `未写，默认 ${def}`;
    ctx.out(`  ${f.path} = ${value}`);
    ctx.out(`      ${f.desc}${f.set ? `。改：${f.set}` : ''}`);
  }
  if (!prefix) ctx.out('群的开关（插话、点名、显示名、搜索、看图）用 clo group set <群> 改；clo group list 列出。改一项：clo config set <项> <值>；删掉一项用默认值：clo config unset <项>。');
}

// set and unset: one key, a backup first, the whole file checked and applied (saveAndApply).
function change(ctx, path, value, { saveAndApply }) {
  const field = fieldOf(path);
  if (!field) throw new CliError(`clo config 不改这一项：${path}。能改的见 clo config show。`);
  if (field.set) throw new CliError(`${path} 不用 clo config 改，用：${field.set}`);
  const cfg = readConfig(ctx);
  const before = getAt(cfg, path);
  if (value === undefined && field.def === null) throw new CliError(`${path} 是必填项，不能删掉，只能改：clo config set ${path} <值>`);
  const next = structuredClone(cfg);
  setAt(next, path, value);
  const backup = `${ctx.paths.configJson}.bak`;
  if (existsSync(ctx.paths.configJson)) {
    copyFileSync(ctx.paths.configJson, backup);
    try {
      chmodSync(backup, 0o600);
    } catch {
      // Windows: no modes.
    }
  }
  saveAndApply(ctx, next);
  ctx.log('cli_config', { count: 1 });
  ctx.out(`已改：${path} ${before === undefined ? '（未写）' : shown(before)} → ${value === undefined ? '（未写，用默认值）' : shown(value)}。原来的配置留在 config.json.bak。已重新生成运行配置，运行中的可洛进程会读到新的值。`);
  return 0;
}

export function cmdConfig(ctx, { positional }, deps) {
  const sub = positional[0] ?? 'show';
  if (sub === 'show') {
    showFields(ctx, readConfig(ctx), positional[1]);
    return 0;
  }
  if (sub === 'set') {
    const path = positional[1];
    if (!path) throw new CliError('用法：clo config set <项> <值>');
    const field = fieldOf(path);
    return change(ctx, path, field && !field.set ? parseValue(field, positional[2]) : undefined, deps);
  }
  if (sub === 'unset') {
    const path = positional[1];
    if (!path) throw new CliError('用法：clo config unset <项>');
    return change(ctx, path, undefined, deps);
  }
  throw new CliError('用法：clo config show [<项>] | set <项> <值> | unset <项>');
}

export const CONFIG_FIELDS = FIELDS;

// Values the template (config.example.json) once wrote and no longer does, where the default is now another one. A
// config.json copied from the old template still has the old value written, and a written value wins over the
// default, so the owner keeps it without having chosen it. This is the whole history of the template's changed
// values (git log -p config.example.json, read 2026-12-24): search.perAnswer 2 was taken out when the inline search
// got a default of 5, and search.perDay went from 10 to 20 (both 2026-12-21). Only reported, by clo doctor
// (config_drift, a reminder): nothing rewrites config.json, and a value kept on purpose is reported for as long as
// it is written. tests/unit/cli-config-drift.test.mjs fails when the template changes a value, to ask for a row here.
//   old: the template's former values. on: whether the key is in use at all. now: today's default for this config.
const searchNow = (field) => (cfg) => searchDefaultOf(searchProviderOf(cfg), field);
export const CONFIG_DRIFT = Object.freeze([
  {
    path: 'search.perAnswer', old: Object.freeze([2]), on: searchOnInConfig, now: searchNow('perAnswer'), fix: 'clo config unset search.perAnswer',
    say: (v, now, cfg) => `现在的搜索接口（${searchProviderOf(cfg)}）默认 ${now}；写着 ${v}，每次回答就最多搜 ${v} 次`,
  },
  {
    path: 'search.perDay', old: Object.freeze([10]), on: searchOnInConfig, now: searchNow('perDay'), fix: 'clo config unset search.perDay',
    say: (v, now) => `现在默认 ${now}；写着 ${v}，每天就最多搜 ${v} 次`,
  },
].map(Object.freeze));

/**
 * One line per CONFIG_DRIFT row that holds for this config.json (as written, not the rendered one): the key is in
 * use, its written value is one the old template had, and today's default is another. Each line names the key, says
 * what the written value does now, and ends with the command that goes back to the default. [] when none.
 */
export function configDriftLines(cfg) {
  const lines = [];
  for (const row of CONFIG_DRIFT) {
    if (!row.on(cfg)) continue;
    const v = getAt(cfg, row.path);
    if (!row.old.includes(v)) continue;
    const now = row.now(cfg);
    if (v === now) continue;
    lines.push(`${row.path} = ${shown(v)}：${row.say(v, now, cfg)}。要用默认值：${row.fix}`);
  }
  return lines;
}

/** doctor's config_drift, a reminder only: true, or the sentence with the lines above. Nothing to say without a config. */
export function configDriftCheck(cfg) {
  if (cfg === null || typeof cfg !== 'object') return true;
  const lines = configDriftLines(cfg);
  if (lines.length === 0) return true;
  return `config.json 有 ${lines.length} 项的值和以前的模板（config.example.json）一样、和现在的默认值不一样。这不算错，是你有意这样写的就不用管：\n${lines.map((l) => `  ${l}`).join('\n')}`;
}
