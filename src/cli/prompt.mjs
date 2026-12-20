// Questions the console asks the owner in a terminal: the D3 decision (clo mode live, clo upgrade, clo setup) and the
// steps of clo setup. Nothing here runs without a terminal on both standard input and output: systemd, clo run, a pipe
// or start.ps1's output file never get a question, and piped input is never read as an answer.
// How a line is read from the terminal: terminal.mjs.
import { activeKindOf } from '../clo-plugin/lib/core/config.js';
import { displayNameOf, isSelector, SELECTORS } from '../clo-plugin/lib/core/providers/modelLines.js';
import { SEARCH_INLINE, SEARCH_PERPLEXITY, SEARCH_SONAR, searchOnInConfig, searchProviderOf } from '../clo-plugin/lib/core/providers/searchRegistry.js';
import { D3_NEEDS_LOCK, d3InForce, d3RecordFor, d3SetText, recordD3In } from '../clo-plugin/lib/core/d3Records.js';
import { readConfig, readModelsLock, settleD3Config, writeConfig } from './common.mjs';

// io: { interactive, readLine } (a context, or a test's stand-in). Returns the answer trimmed, or null: no terminal,
// end of input, or an empty line.
export function askLine(ctx, question, io = ctx) {
  if (!io.interactive) return null;
  ctx.out(question);
  const line = io.readLine();
  if (typeof line !== 'string') return null;
  const t = line.trim();
  return t || null;
}

// Only an exact y counts. No default, no other spelling.
export function confirm(ctx, question, io = ctx) {
  return askLine(ctx, question, io) === 'y';
}

const CHAT_ROUTE = {
  openrouter: '经 OpenRouter 转给运行 Claude 的服务方',
  anthropic: '直连 Anthropic',
};
const SEARCH_ROUTE = {
  [SEARCH_SONAR]: '；联网搜索用 Perplexity 的 Sonar 模型，经 OpenRouter',
  [SEARCH_PERPLEXITY]: '；联网搜索直连 Perplexity 的搜索接口，那边不调用模型',
  [SEARCH_INLINE]: '；联网搜索是主模型请求里 Anthropic 的搜索工具，检索词经 Anthropic 发给它用的搜索服务（是哪家没有公开）',
};

// The id a role runs on: on Anthropic the entry's id; on OpenRouter the locked id when the lock is for what the config
// names (the selector it resolved, or the same id), else the configured id.
function modelIdOf(cfg, lock, role) {
  if (activeKindOf(cfg) === 'anthropic') return cfg.providers?.[cfg.activeProvider]?.models?.[role] ?? null;
  const configured = (role === 'primary' ? cfg.claudeModel : cfg.decisionModel)?.id ?? null;
  const locked = lock?.[role];
  if (locked?.id && (locked.id === configured || (role === 'primary' && isSelector(configured) && locked.selector === configured))) return locked.id;
  return configured;
}

// "Opus 5.5"; for a selector not yet locked, its line and that it is fixed at clo model refresh; else the id as written.
function modelLabel(id) {
  const name = displayNameOf(id);
  if (name) return name;
  if (isSelector(id)) {
    const line = SELECTORS[id];
    return `${line[0].toUpperCase()}${line.slice(1)}（${id}，clo model refresh 后固定）`;
  }
  return typeof id === 'string' && id ? id : '（未配置）';
}

// The §4.2 points as the owner sees them before typing the D3 decision. The routes and the model names follow the config
// in use; lock is the models lock of the active kind (readModelsLock), or null.
export function d3Points(cfg, lock = null) {
  const chat = CHAT_ROUTE[activeKindOf(cfg)] ?? CHAT_ROUTE.openrouter;
  const search = searchOnInConfig(cfg) ? (SEARCH_ROUTE[searchProviderOf(cfg)] ?? '') : '';
  const primary = modelLabel(modelIdOf(cfg, lock, 'primary'));
  const decision = modelLabel(modelIdOf(cfg, lock, 'decision'));
  return [
    'D3 还没有记录。QQ 开放平台协议 §4.2：开发者要保证所用模型具备合法资质（含备案），如实向用户说明，并向平台提供模型信息，模型变更时也要报告。',
    `这里用的是 Anthropic 的 Claude（回答用 ${primary}，判定用 ${decision}），${chat}${search}。`,
    '这些模型的备案情况项目没有核实，程序也不替你判断。D3 记录的是你本人对这件事的决定。记录下来不代表问题已经解决，这也不是法律意见。',
  ].join('\n');
}

// Shows the points, asks for the decision and a y. Returns the decision, or null when nothing is to be recorded.
export function askD3(ctx, cfg, io = ctx) {
  if (!io.interactive) return null;
  let lock = null;
  try {
    lock = readModelsLock(ctx.paths, activeKindOf(cfg));
  } catch {
    lock = null;
  }
  ctx.out(d3Points(cfg, lock));
  const text = askLine(ctx, '请输入你的决定（原样记在现在的接收方组合下，写进 config.json；直接回车不记录）：', io);
  if (!text) {
    ctx.out('没有记录 D3。');
    return null;
  }
  ctx.out(`你输入的是：${text}`);
  if (!confirm(ctx, '确认记录这句话？输入 y 确认：', io)) {
    ctx.out('没有记录 D3。');
    return null;
  }
  return text;
}

// Why no D3 can be recorded while the recipient set is not settled (d3Records.js).
export const D3_UNSETTLED = `接收方组合还定不下来（模型没锁定，或 config.json 的模型和锁定的不一致），D3 没有可以记在下面的组合。${D3_NEEDS_LOCK}。`;

// The one writer of a D3 decision, for clo ack d3 and the prompt alike. The config is read again, so a question that
// waited does not write back what it read before. The decision is filed under the recipient set in use and nowhere
// else (d3Records.js), so a later switch back to this set needs no new one. Nothing is written when the set is not
// settled. Returns whether it was recorded.
export function recordD3(ctx, text, source) {
  const decision = String(text ?? '').trim();
  if (!decision) return false;
  const settled = settleD3Config(ctx, readConfig(ctx));
  for (const line of settled.lines) ctx.out(line);
  const { cfg, set } = settled;
  if (!set) {
    // Said once: a settle line above may already say the set is not settled.
    ctx.out(settled.lines.length ? '没有记录 D3：接收方组合还定不下来（见上一行）。' : `没有记录 D3：${D3_UNSETTLED}`);
    return false;
  }
  const older = d3RecordFor(cfg.acks, set);
  cfg.acks = recordD3In(cfg.acks ?? { q0Recorded: false, identityConfirmedAppId: '' }, set, decision, new Date(ctx.now()).toISOString());
  writeConfig(ctx, cfg);
  ctx.log('cli_ack_d3', { source });
  ctx.out('已记录 D3。这只是记录你的决定，不代表 QQ 协议 §4.2 的问题已经解决。');
  ctx.out(`这条 D3 记在现在的接收方组合下（${d3SetText(set)}）${older && older.text !== decision ? '，替换了这个组合以前的那条' : ''}。换到别的组合时它不适用；换回这个组合时它照样适用，不用重新记录。`);
  return true;
}

// Asked when the set in use has no D3 and a terminal is there; recorded on a confirmed answer. Nothing is asked while
// the set is not settled. Returns whether D3 is recorded now.
export function promptD3IfMissing(ctx, io = ctx) {
  const settled = settleD3Config(ctx, readConfig(ctx));
  for (const line of settled.lines) ctx.out(line);
  if (d3InForce(settled.cfg, settled.set)) return true;
  if (!io.interactive) return false;
  if (!settled.set) {
    ctx.out(settled.lines.length ? '没有问 D3：接收方组合还定不下来（见上一行）。' : `没有问 D3：${D3_UNSETTLED}`);
    return false;
  }
  const text = askD3(ctx, settled.cfg, io);
  return text ? recordD3(ctx, text, 'prompt') : false;
}
