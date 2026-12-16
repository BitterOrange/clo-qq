// The owner's rules file (src/clo-plugin/lib/core/localRules.js) from the console: clo policy rules, clo policy rule
// disable | enable | add | remove, the one-time adoption of disables an earlier build wrote into the shipped file, and
// the lines doctor and status show. policy/rules.json, the rules a release ships, is never written here or anywhere.
// Terms come only from the command line and are never logged; a log line carries the rule id.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { localRulesFileOf, shownPath } from '../clo-plugin/lib/core/config.js';
import { normalizeCopy } from '../clo-plugin/lib/core/contentPolicy.js';
import { emptyLocalRules, LOCAL_ID_RE, LOCAL_LIMITS, LOCAL_RULES_FILE, LocalRulesError, readLocalRulesRaw, termProblem, validateLocalRules } from '../clo-plugin/lib/core/localRules.js';
import { writeAtomic } from '../clo-plugin/lib/core/render.js';
import { allCommandAcks } from '../clo-plugin/lib/core/commands.js';
import { CliError } from './common.mjs';

export const LOCAL_RULES_BROKEN = (code) => `${LOCAL_RULES_FILE} 读不出来或格式不对（${code}），不启动。改好它，或把它移走（移走后只用默认规则）。`;

const TERM_REFUSALS = {
  short: `词太短（规范化后要 ${LOCAL_LIMITS.termMin}–${LOCAL_LIMITS.termMax} 个字）`,
  long: `词太长（规范化后要 ${LOCAL_LIMITS.termMin}–${LOCAL_LIMITS.termMax} 个字）`,
  control: '词里有控制字符或看不见的字符',
  crisis: '这个词和危险信号短表重叠，不能加：加了以后她对处在危险里的人的回应会被拦掉',
};

const crisisTermsOf = (cp) => JSON.parse(readFileSync(cp.crisisFile, 'utf8')).terms.map(normalizeCopy);
const shippedOf = (cp) => JSON.parse(readFileSync(cp.rulesFile, 'utf8')).rules;
const fileOf = (ctx) => localRulesFileOf(ctx.paths);

// Every string in the fixed-line files (the refusal lines and the group notice), and the command acknowledgements.
function fixedTextsOf(cp) {
  const out = [];
  const walk = (v) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === 'object') Object.values(v).forEach(walk);
  };
  for (const f of [cp.linesFile, cp.noticeFile]) if (f) walk(JSON.parse(readFileSync(f, 'utf8')));
  return [...out, ...allCommandAcks()];
}

// The owner's file, validated. Throws CliError with the one sentence apply, start and the commands all show.
export function readLocalRules(ctx, cp) {
  try {
    return validateLocalRules(readLocalRulesRaw(fileOf(ctx)), { normalize: normalizeCopy, crisisTerms: crisisTermsOf(cp) });
  } catch (e) {
    if (e instanceof LocalRulesError) throw new CliError(LOCAL_RULES_BROKEN(e.code));
    throw e;
  }
}

function writeLocalRules(ctx, local) {
  writeAtomic(fileOf(ctx), `${JSON.stringify({ version: local.version, overrides: local.overrides, added: local.added }, null, 2)}\n`);
}

const shown = (ctx) => shownPath(ctx.paths, fileOf(ctx));
const stamp = (ctx) => new Date(ctx.now()).toISOString();
const reasonOf = (flags) => {
  const r = flags['--reason'];
  if (typeof r !== 'string' || !r.trim()) throw new CliError('缺少 --reason。');
  if (r.length > LOCAL_LIMITS.reasonMax || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(r)) throw new CliError(`--reason 要是一行，最多 ${LOCAL_LIMITS.reasonMax} 个字。`);
  return r;
};

// Disables an earlier build's "clo policy rule disable" wrote into the shipped file (status disabled, disabledBy cli),
// copied into the owner's file once so that they outlive that copy of the shipped file. The shipped file is not
// restored and not written. Returns how many were copied.
export function adoptLegacyDisables(ctx, cp) {
  let shipped;
  try {
    shipped = shippedOf(cp);
  } catch {
    return 0;
  }
  const legacy = shipped.filter((r) => r?.status === 'disabled' && r.disabledBy === 'cli');
  if (legacy.length === 0) return 0;
  const local = readLocalRules(ctx, cp);
  const have = new Set(local.overrides.map((o) => o.id));
  const fresh = legacy.filter((r) => !have.has(r.id));
  if (fresh.length === 0) return 0;
  for (const r of fresh) {
    const reason = typeof r.disabledReason === 'string' && r.disabledReason && r.disabledReason.length <= LOCAL_LIMITS.reasonMax && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(r.disabledReason) ? r.disabledReason : '以前的命令停用的';
    local.overrides.push({ id: r.id, action: 'disable', reason, at: typeof r.disabledAt === 'string' ? r.disabledAt : stamp(ctx), by: 'cli' });
  }
  writeLocalRules(ctx, local);
  ctx.out(`以前停用的 ${fresh.length} 条已记进 ${shown(ctx)}，以后升级会保留。`);
  return fresh.length;
}

// What doctor and status show. { ok, detail, warn } without throwing.
export function localRulesReport(ctx, cp) {
  let local;
  let shipped;
  try {
    local = readLocalRules(ctx, cp);
    shipped = shippedOf(cp);
  } catch (e) {
    return { ok: false, detail: e instanceof CliError ? e.message : `${LOCAL_RULES_FILE} 或默认规则读不了` };
  }
  const ids = new Set(shipped.map((r) => r.id));
  const active = shipped.filter((r) => r.status === 'active');
  const off = new Set(local.overrides.map((o) => o.id));
  const disabled = active.filter((r) => off.has(r.id)).length;
  const stale = local.overrides.filter((o) => !ids.has(o.id)).map((o) => o.id);
  const legacy = shipped.filter((r) => r.status === 'disabled' && r.disabledBy === 'cli').map((r) => r.id);
  const notes = [];
  if (stale.length) notes.push(`停用记录里有默认规则已经没有的：${stale.join('、')}`);
  if (legacy.length) notes.push(`policy/rules.json 被以前的命令改过（${legacy.length} 条），和发布时不一样`);
  return { ok: true, exists: existsSync(fileOf(ctx)), counts: { shipped: shipped.length, disabled, added: local.added.length }, warn: notes.join('；'), detail: `默认 ${shipped.length} 条（停用 ${disabled}），自加 ${local.added.length} 条` };
}

export function cmdPolicyRules(ctx, cp) {
  const local = readLocalRules(ctx, cp);
  const shipped = shippedOf(cp);
  const off = new Map(local.overrides.map((o) => [o.id, o]));
  const ids = new Set(shipped.map((r) => r.id));
  ctx.out('默认规则（随版本，程序不改它）：');
  for (const r of shipped) {
    const o = off.get(r.id);
    const state = r.status !== 'active' ? '停用（在 policy/rules.json 里）' : (o ? `停用（${o.reason}，${o.at ?? '时间未记'}）` : '启用');
    ctx.out(`  ${r.id}（${r.category}）：${state}`);
  }
  for (const o of local.overrides.filter((x) => !ids.has(x.id))) ctx.out(`  ${o.id}：默认规则里已经没有这条（停用记录留着，不起作用）`);
  ctx.out(`自己加的规则（${shown(ctx)}，只按字面匹配）：${local.added.length ? '' : '没有'}`);
  for (const r of local.added) ctx.out(`  ${r.id}：${r.terms.join('、')}（${r.reason}）`);
  const rep = localRulesReport(ctx, cp);
  ctx.out(rep.detail);
  return 0;
}

export function cmdPolicyRule(ctx, cp, { positional, flags }, usage) {
  const verb = positional[1];
  if (!['disable', 'enable', 'add', 'remove'].includes(verb)) throw new CliError(usage);
  const raw = positional[2];
  if (typeof raw !== 'string' || !raw) throw new CliError(`缺少${verb === 'add' || verb === 'remove' ? '名字' : '规则 ID'}。`);
  const local = readLocalRules(ctx, cp);
  const shipped = shippedOf(cp);
  const restart = '运行中的可洛进程重启后才读到。';

  if (verb === 'disable') {
    if (raw.startsWith('local.')) throw new CliError('自己加的规则用 clo policy rule remove。');
    const reason = reasonOf(flags);
    const rule = shipped.find((r) => r.id === raw);
    if (!rule) throw new CliError(`没有规则 ${raw}。`);
    if (rule.status !== 'active' || local.overrides.some((o) => o.id === raw)) throw new CliError(`规则 ${raw} 当前不是 active。`);
    if (local.overrides.length >= LOCAL_LIMITS.overrides) throw new CliError('停用记录太多了。');
    local.overrides.push({ id: raw, action: 'disable', reason, at: stamp(ctx), by: 'cli' });
    writeLocalRules(ctx, local);
    ctx.log('cli_policy_rule_disabled', { ruleId: raw });
    ctx.out(`已停用 ${raw}，记在 ${shown(ctx)}。升级后保留。${restart}`);
    return 0;
  }
  if (verb === 'enable') {
    // A rule the shipped file itself has off (an earlier build's edit) stays off whatever the owner's file says, and
    // apply would copy that edit back in: only restoring the shipped file undoes it.
    const rule = shipped.find((r) => r.id === raw);
    if (rule && rule.status !== 'active') throw new CliError('这条是以前的命令直接改在 policy/rules.json 里停用的；把那个文件恢复成发布时的样子才会启用。');
    const at = local.overrides.findIndex((o) => o.id === raw);
    if (at < 0) throw new CliError(`规则 ${raw} 没有被停用。`);
    local.overrides.splice(at, 1);
    writeLocalRules(ctx, local);
    ctx.log('cli_policy_rule_enabled', { ruleId: raw });
    ctx.out(`已恢复 ${raw}。${restart}`);
    return 0;
  }
  const id = raw.startsWith('local.') ? raw : `local.${raw}`;
  if (!LOCAL_ID_RE.test(id)) throw new CliError('名字只能是小写字母、数字、-、_，最多 32 个。');
  if (verb === 'remove') {
    const at = local.added.findIndex((r) => r.id === id);
    if (at < 0) throw new CliError(`没有自己加的规则 ${id}。`);
    local.added.splice(at, 1);
    writeLocalRules(ctx, local);
    ctx.log('cli_policy_rule_removed', { ruleId: id });
    ctx.out(`已删除 ${id}。${restart}`);
    return 0;
  }
  // add
  const reason = reasonOf(flags);
  const terms = positional.slice(3);
  if (terms.length < 1) throw new CliError('缺少词：clo policy rule add <名字> <词> [<词>…] --reason <说明>。');
  if (terms.length > LOCAL_LIMITS.terms) throw new CliError(`每条最多 ${LOCAL_LIMITS.terms} 个词。`);
  if (local.added.length >= LOCAL_LIMITS.rules) throw new CliError(`最多 ${LOCAL_LIMITS.rules} 条自己加的规则。`);
  if (local.added.some((r) => r.id === id) || shipped.some((r) => r.id === id)) throw new CliError(`已有规则 ${id}。`);
  const crisisTerms = crisisTermsOf(cp);
  // A term that would stop an ordinary sentence of the self-test text would also make clo mode live refuse.
  const okLines = readFileSync(join(ctx.paths.repoRoot, 'policy', 'self-test-ok.zh.txt'), 'utf8').split(/\r?\n/).filter(Boolean).map(normalizeCopy);
  // The bot's own fixed texts pass the same check at the exit: a term in one of them would silently stop the refusal
  // sentence, the group notice (so a group could never be told) or a command's acknowledgement.
  const fixed = fixedTextsOf(cp).map(normalizeCopy);
  for (const t of terms) {
    const why = termProblem(t, { normalize: normalizeCopy, crisisTerms });
    if (why) throw new CliError(`${TERM_REFUSALS[why]}。什么都没有改。`);
    if (fixed.some((l) => l.includes(normalizeCopy(t)))) throw new CliError('这个词会拦住可洛自己的固定句（拒答句、群告知或命令回执），不能加。什么都没有改。');
    if (okLines.some((l) => l.includes(normalizeCopy(t)))) throw new CliError('这个词会拦住自检文本里的正常句子，不能加。什么都没有改。');
  }
  local.added.push({ id, terms, reason, addedAt: stamp(ctx), addedBy: 'cli' });
  writeLocalRules(ctx, local);
  ctx.log('cli_policy_rule_added', { ruleId: id });
  ctx.out(`已加 ${id}（${terms.length} 个词）。这些词由你自己负责，程序不审内容。记在 ${shown(ctx)}，升级后保留。${restart}`);
  return 0;
}

export { emptyLocalRules };
