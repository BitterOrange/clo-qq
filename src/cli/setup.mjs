// clo setup: a terminal wizard that walks the owner through the first steps (DECISIONS.md, 用户定的（2026-12-14，
// 告知、D3、安装向导和运维）). Each step shows where it stands and skips what is done, so it can be run again after a
// stop. Every write goes through the same code as the single commands (writeConfig, saveAndApply, clo install,
// clo start, the ID capture). It stops in dry-run: identity, Q0, notice and hard caps stay the owner's own commands.
//
// It never reads .env: the owner fills it in an editor, and doctor reports missing names later. It never asks for root rights or runs
// loginctl enable-linger (clo install prints the hint). Raw IDs are only in the capture table, which it clears.
import { spawnSync } from 'node:child_process';
import { chmodSync, constants, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { movedOutMessage } from '../clo-plugin/lib/core/moved.js';
import { writeAtomic } from '../clo-plugin/lib/core/render.js';
import { addGroupTo, addOwnerTo, CliError, isTestMode, maskId, readConfig, readEffective, settleD3Config, withStore, writeConfig } from './common.mjs';
import { CONFIG_LEVEL, formatDoctor, runDoctor } from './doctor.mjs';
import { isServerLayout } from './layout.mjs';
import { assertNotMovedOut } from './move.mjs';
import { IS_WINDOWS } from './platform.mjs';
import { askLine, confirm, D3_UNSETTLED, promptD3IfMissing } from './prompt.mjs';
import { d3InForce } from '../clo-plugin/lib/core/d3Records.js';
import { BUSY_STATES, unitNamesRoot, unitState } from './service.mjs';

const CAPTURE_MINUTES = 15;
const READY_POLLS = 60;
const READY_POLL_MS = 2000;
const APP_ID = /^[0-9A-Za-z_-]{1,64}$/;
const LABEL = /^[^\s/\\]{1,32}$/;
const realSleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

const onPath = (name, env) => String(env.PATH ?? '').split(delimiter).filter(Boolean).some((dir) => existsSync(join(dir, name)));

// The editor, as argv without the file. $VISUAL, $EDITOR (split on spaces, so "code -w" works), then the first of
// sensible-editor, nano, vi on PATH; notepad on Windows. Test mode uses CLO_TEST_EDITOR (a script run by this Node)
// and nothing else, so a test can never open a real editor.
export function editorOf(env) {
  if (isTestMode(env)) return env.CLO_TEST_EDITOR ? [process.execPath, env.CLO_TEST_EDITOR] : null;
  if (IS_WINDOWS) return ['notepad.exe'];
  for (const v of [env.VISUAL, env.EDITOR]) {
    if (typeof v === 'string' && v.trim()) return v.trim().split(/\s+/);
  }
  const found = ['sensible-editor', 'nano', 'vi'].find((n) => onPath(n, env));
  return found ? [found] : null;
}

function openEditor(ctx, file) {
  const argv = editorOf(ctx.env);
  if (!argv) {
    askLine(ctx, `没找到编辑器。请你自己用编辑器打开 ${file} 填写，保存后回到这里按回车。`);
    return;
  }
  ctx.out(`用 ${argv[0] === process.execPath ? '测试编辑器' : argv[0]} 打开 ${file}。填好、保存、关掉编辑器后，向导接着往下走。`);
  const r = spawnSync(argv[0], [...argv.slice(1), file], { stdio: 'inherit', env: ctx.env });
  if (r.error || r.status !== 0) ctx.out(`编辑器没有正常结束（${r.error ? r.error.code ?? '没有运行' : `退出码 ${r.status}`}）。.env 是你自己的文件，向导没有检查它；之后 doctor 会按名字列出缺的项。`);
}

function stepEnv(ctx) {
  ctx.out('');
  ctx.out('第 1 步：.env（QQ 凭据和 Key，只由你本人填写。向导不读取、也不显示里面的值）');
  const file = ctx.paths.envFile;
  let fresh = false;
  if (!existsSync(file)) {
    // The xdg layout's configuration directory is the installer's to create; made here too (0700) if it is missing.
    if (!IS_WINDOWS) mkdirSync(ctx.paths.configDir, { recursive: true, mode: 0o700 });
    copyFileSync(join(ctx.paths.repoRoot, '.env.example'), file, constants.COPYFILE_EXCL);
    if (!IS_WINDOWS) chmodSync(file, 0o600);
    fresh = true;
    ctx.out(`已从 .env.example 复制出 ${file}${IS_WINDOWS ? '' : '（权限 600）'}。dry-run 只要 CLO_QQ_APP_ID 和 CLO_QQ_APP_SECRET；Key 可以以后再填。`);
  }
  const q = fresh ? '现在用编辑器打开 .env 填写？输入 y 打开（直接回车跳过）：' : '.env 已经有了。要用编辑器打开它修改吗？输入 y 打开（直接回车跳过）：';
  if (confirm(ctx, q)) openEditor(ctx, file);
}

// Returns the config, or null when the wizard has to stop here.
function stepConfig(ctx) {
  ctx.out('');
  ctx.out('第 2 步：config.json');
  if (!existsSync(ctx.paths.configJson)) {
    writeAtomic(ctx.paths.configJson, readFileSync(join(ctx.paths.repoRoot, 'config.example.json'), 'utf8'));
    ctx.out('已从 config.example.json 复制出 config.json（dry-run，名单为空）。');
  }
  const cfg = readConfig(ctx);
  if (cfg.qq?.appId) {
    if (!cfg.qq.enabled) {
      cfg.qq.enabled = true;
      writeConfig(ctx, cfg);
    }
    ctx.out(`AppID 已填：${maskId(cfg.qq.appId)}。要改的话手改 config.json 的 qq.appId，再运行 clo setup。`);
    return cfg;
  }
  for (let i = 0; i < 3; i += 1) {
    const id = askLine(ctx, '输入机器人的 AppID（q.qq.com 上看到的，和 .env 里的 CLO_QQ_APP_ID 一样；直接回车停下）：');
    if (!id) break;
    if (!APP_ID.test(id)) {
      ctx.out('AppID 只能是字母、数字、_ 和 -，最长 64 个字符。');
      continue;
    }
    cfg.qq.appId = id;
    cfg.qq.enabled = true;
    writeConfig(ctx, cfg);
    ctx.out(`已写入 qq.appId（${maskId(id)}），qq.enabled 改成 true。它要和 .env 里的 CLO_QQ_APP_ID 一样，doctor 会核对。`);
    return cfg;
  }
  ctx.out('没有填 AppID，向导停在这里。填好后再运行 clo setup，做过的步骤会跳过。');
  return null;
}

function stepCheck(ctx, cfg, deps) {
  ctx.out('');
  ctx.out('第 3 步：生成运行配置，检查配置');
  deps.apply(ctx, cfg);
  const report = runDoctor(ctx, { level: CONFIG_LEVEL });
  if (!report.ok) {
    ctx.out(formatDoctor(report));
    ctx.out('doctor 没有通过，向导停在这里。按上面改好后再运行 clo setup。');
    return false;
  }
  for (const line of deps.shownNotes(report)) ctx.out(line);
  ctx.out('配置检查通过。');
  return true;
}

function botRunning(ctx, deps) {
  if (isServerLayout(ctx)) {
    const state = unitState(ctx);
    return state.installed && unitNamesRoot(state, ctx.paths.unitRoot) && BUSY_STATES.has(state.active);
  }
  return deps.inspectGateway(ctx.paths, ctx.env).state === 'running';
}

const controls = (ctx) => (existsSync(ctx.paths.db) ? withStore(ctx, (store) => ({ readyAt: Number(store.getControl('last_ready_at') ?? NaN), username: store.getControl('ready_username') })) : {});

// Returns whether the bot is up and has had a READY since `since` (or at all, for one that was already running).
async function stepStart(ctx, cfg, deps) {
  ctx.out('');
  ctx.out('第 4 步：以 dry-run 启动可洛');
  const sleep = deps.sleep ?? realSleep;
  let since = 0;
  if (botRunning(ctx, deps)) {
    ctx.out('可洛已经在运行。');
  } else {
    if (!confirm(ctx, '现在以 dry-run 启动？会连接 QQ，不调模型，不发送。输入 y 启动：')) {
      ctx.out(`没有启动。以后用 ${isServerLayout(ctx) ? 'clo install --start' : 'clo start'} 启动，再运行 clo setup 接着加群。`);
      return false;
    }
    since = ctx.now();
    const code = isServerLayout(ctx) ? await deps.install(ctx, { positional: [], flags: { '--start': true } }) : await deps.start(ctx, { positional: [], flags: {} });
    if (code !== 0) {
      ctx.out('启动没有成功，向导停在这里。看上面的提示和 clo status，处理好再运行 clo setup。');
      return false;
    }
  }
  ctx.out('等它连上 QQ（最多 2 分钟）……');
  for (let i = 0; i < READY_POLLS; i += 1) {
    const c = controls(ctx);
    if (Number.isFinite(c.readyAt) && c.readyAt >= since) {
      ctx.out(`已连上。机器人：AppID ${maskId(cfg.qq.appId)}${c.username ? `，READY 用户名 ${c.username}` : ''}。`);
      ctx.out('核对这是你的机器人之后，你本人运行 clo ack identity（向导不替你确认）。');
      return true;
    }
    await sleep(READY_POLL_MS);
  }
  ctx.out(`2 分钟内没有等到 READY。看 clo status${isServerLayout(ctx) ? ' 和 journalctl --user -u clo-qq' : ''}。连上以后再运行 clo setup 接着加群。`);
  return false;
}

function pick(ctx, question, count) {
  for (let i = 0; i < 3; i += 1) {
    const a = askLine(ctx, question);
    if (a === null) return null;
    const n = Number(a);
    if (Number.isInteger(n) && n >= 1 && n <= count) return n - 1;
    ctx.out(`输入 1 到 ${count} 之间的序号。`);
  }
  return null;
}

// One group and its owner from the capture. Returns true when a group was added.
function addOneGroup(ctx, deps) {
  withStore(ctx, (store) => store.armDiscovery(ctx.now() + CAPTURE_MINUTES * 60000));
  ctx.log('cli_targets_arm', { count: CAPTURE_MINUTES, source: 'setup' });
  ctx.out(`ID 采集已开启 ${CAPTURE_MINUTES} 分钟：只记群 ID 和成员 ID，不记正文和昵称。`);
  ctx.out('请你用要当 owner 的那个 QQ 号，在要接入的群里 @可洛 发一条消息（文字随意）。尽量趁群里安静时做：别人说话也会多一行。');
  for (;;) {
    if (askLine(ctx, '发完后输入 y 继续（直接回车放弃这个群）：') !== 'y') return false;
    const cfg = readConfig(ctx);
    const rows = withStore(ctx, (store) => store.listDiscovery());
    const groups = [...new Set(rows.map((r) => r.groupId))].filter((g) => !Object.hasOwn(cfg.qq.groups ?? {}, g));
    if (groups.length === 0) {
      ctx.out(rows.length ? '采集到的群都已经加过了。' : '还没有采集到。消息要 @ 到可洛，并且可洛要连着。');
      continue;
    }
    ctx.out('采集到的群（只显示 ID 的头尾）：');
    groups.forEach((g, i) => ctx.out(`  ${i + 1}. 群 ${maskId(g)}（${rows.filter((r) => r.groupId === g).reduce((n, r) => n + r.count, 0)} 条）`));
    const gi = pick(ctx, '输入群的序号：', groups.length);
    if (gi === null) return false;
    const groupId = groups[gi];
    let label = null;
    for (let i = 0; i < 3 && label === null; i += 1) {
      const a = askLine(ctx, '给这个群起个名字（只在本机用，clo 命令里用它指这个群，不能有空格）：');
      if (a === null) return false;
      if (!LABEL.test(a)) ctx.out('名字要 1 到 32 个字符，不能有空格和斜杠。');
      else if (Object.values(cfg.qq.groups ?? {}).some((g) => g?.label === a)) ctx.out('已经有叫这个名字的群了。');
      else label = a;
    }
    if (label === null) return false;
    const members = rows.filter((r) => r.groupId === groupId && r.memberId);
    if (members.length === 0) {
      ctx.out('这个群没有采集到成员 ID。');
      return false;
    }
    ctx.out('这个群里采集到的成员（只显示 ID 的头尾；选你自己发消息的那一行，次数对得上）：');
    members.forEach((m, i) => ctx.out(`  ${i + 1}. 成员 ${maskId(m.memberId)}（${m.count} 条）`));
    const mi = pick(ctx, '输入 owner 的序号：', members.length);
    if (mi === null) return false;
    addGroupTo(cfg, label, groupId);
    addOwnerTo(cfg, groupId, members[mi].memberId);
    deps.saveAndApply(ctx, cfg);
    ctx.out(`已加入群 ${label}（${maskId(groupId)}），owner 1 人。插话、点名、显示名和搜索默认关闭。`);
    ctx.out('选错了 owner 时没有 owner remove：手改 config.json 的 qq.owner.groupMember，再 clo apply。');
    return true;
  }
}

function stepGroups(ctx, deps) {
  ctx.out('');
  ctx.out('第 5 步：接入的群和 owner');
  try {
    for (;;) {
      const n = Object.keys(readConfig(ctx).qq.groups ?? {}).length;
      if (!confirm(ctx, n ? `已经有 ${n} 个群。再加一个群？输入 y 开始（直接回车跳过）：` : '现在加一个群？输入 y 开始采集 ID：')) break;
      addOneGroup(ctx, deps);
    }
  } finally {
    withStore(ctx, (store) => store.clearDiscovery());
  }
  ctx.out('已清空采集到的 ID，并关闭采集。');
}

function stepD3(ctx) {
  ctx.out('');
  ctx.out('第 6 步：D3（QQ 协议 §4.2 的决定）');
  // A D3 is filed under a settled recipient set only (d3Records.js): before the first lock there is none to file it under.
  const settled = settleD3Config(ctx, readConfig(ctx));
  for (const line of settled.lines) ctx.out(line);
  if (!settled.set) ctx.out(`D3 留到以后：${settled.lines.length ? '接收方组合还定不下来（见上一行）。' : D3_UNSETTLED}锁定之后 clo ack d3 <决定>，或在终端里运行 clo mode live 按提示填写（下面清单的第 5 项）。`);
  else if (d3InForce(settled.cfg, settled.set)) ctx.out('现在的接收方组合已经记录过 D3。');
  else if (!promptD3IfMissing(ctx)) {
    ctx.out('D3 还没有记录。之后 clo ack d3 <决定>，或在终端里运行 clo mode live 按提示填写。');
  }
}

function checklist(ctx) {
  ctx.out('');
  ctx.out('向导到这里结束，可洛停在 dry-run（不调模型，不发送）。进入 live 之前还要你本人做（详见 README）：');
  const lines = [
    'clo status 核对机器人身份（AppID 和 READY 用户名），无误后 clo ack identity',
    '看过自己的群能收到什么之后 clo ack q0（docs/q0a-guide.zh.md）',
    '在 .env 填好对话 Key，重启可洛；clo model refresh 锁定型号（直连 Anthropic 见 README 的“模型接口”）',
    'OpenRouter：给 Key 设每日限额，写进 config.json 的 budget.keyDailyLimitUsd；直连 Anthropic：clo ack hard-cap',
    '型号锁定之后，现在的接收方组合没有 D3 时：clo ack d3 <决定>（或在终端里运行 clo mode live，按提示填写）；clo d3 list 查看',
    'live 之后在每个群里 @可洛 发 /clo notice（没告知的群只回 owner 命令和 /clo notice）；或你本人按告知草稿（persona/group-notice.zh.md）告知后 clo group notice-done <群>',
    'clo mode live（会逐条检查，没满足的会列出来）',
  ];
  lines.forEach((l, i) => ctx.out(`  ${i + 1}. ${l}`));
  ctx.out('向导只做了离线测试，没有在真实 QQ 和真实服务器上跑过。');
}

// deps (from clo.mjs): apply, saveAndApply, shownNotes, install, start, inspectGateway; a test adds sleep.
export async function cmdSetup(ctx, { positional, flags }, deps) {
  if (positional.length || Object.keys(flags).length) throw new CliError('clo setup 不带参数。');
  if (!ctx.interactive) throw new CliError('clo setup 要在终端里运行：它会一步步问你。没有终端时按 README 的步骤逐条运行命令。');
  assertNotMovedOut(ctx, (state) => movedOutMessage(state, { refused: '这里不做设置' }));
  if (existsSync(ctx.paths.configJson)) {
    const cfg = readConfig(ctx);
    if (cfg.mode === 'live' || readEffective(ctx)?.mode === 'live') throw new CliError('现在是 live，向导不运行：它只用在 dry-run 下的第一次设置。先 clo mode dry-run。');
  }
  ctx.out('clo setup：按顺序做第一次设置。每一步都先看现在的状态，做过的跳过；中途按 Ctrl-C 停下，再运行一次接着做。');
  ctx.log('cli_setup', { state: 'start' });
  stepEnv(ctx);
  const cfg = stepConfig(ctx);
  if (!cfg) return 1;
  if (!stepCheck(ctx, cfg, deps)) return 1;
  if (await stepStart(ctx, cfg, deps)) stepGroups(ctx, deps);
  stepD3(ctx);
  checklist(ctx);
  ctx.log('cli_setup', { state: 'done' });
  return 0;
}
