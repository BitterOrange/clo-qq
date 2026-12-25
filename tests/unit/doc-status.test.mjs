// README and DEPLOYMENT are what the user reads before agreeing to anything, so their claims about status and spend
// are checked here. These pin wording that was found false, and figures that come from the code.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { DOWN_ALERT_AFTER_MS, PROBE_FAILS_TO_SUSPECT } from '../../src/clo-plugin/lib/channels/qq/connection.js';
import { buildPlan } from '../../src/tools/q5-probe.mjs';
import { buildPlan as buildAnthropicPlan, buildPlan2 as buildAnthropicPlan2, PLAN2_CAP_MICROS } from '../../src/tools/q5-anthropic.mjs';
import { NO_RESTART_EXITS } from '../../src/cli/run.mjs';
import { UNIT_NAME } from '../../src/cli/service.mjs';
import { BASE_MARKER, BASE_MARKER_TEXT, xdgDirsOf } from '../../src/clo-plugin/lib/core/config.js';
import { ASSET_INSTALLER, ASSET_TARBALL, isPrerelease, VERSION_RE } from '../../src/tools/release-server.mjs';
import { KEY_ENV, PROBE_KEY_ENV, providerRulesRecorded } from '../../src/clo-plugin/lib/core/providers/registry.js';
import { makeRoot, ROOT } from './_cli-helper.mjs';

// The docs are checked by what they say, not by their line ends: a Windows clone with core.autocrlf (the default
// there) has CRLF in every file .gitattributes does not pin, and these patterns are written with \n.
const read = (name) => readFileSync(join(ROOT, name), 'utf8').replace(/\r\n/g, '\n');
const README = read('README.md');
const DEPLOYMENT = read('DEPLOYMENT.md');
const plan = buildPlan(ROOT);

const assertGone = (text, phrases, where) => {
  for (const phrase of phrases) assert.ok(!text.includes(phrase), `${where} still says: ${phrase}`);
};

test('the status text matches the recorded runs up to Q6, and still says what has not happened', () => {
  assertGone(DEPLOYMENT, ['可洛没有在真实 QQ 或真实 OpenRouter 上跑过一次', '等写入 `config.json`', '通道已写入，只在 mock 上看过', '**没有运行，本阶段禁止**', '真实目录没读过', '`versions.lock.json` 里还没有 `models.lock`'], 'DEPLOYMENT');
  assertGone(README, ['没有在真实 QQ 或真实 OpenRouter 上跑过', '第一次读真实目录，尚未实测'], 'README');
  for (const text of [README, DEPLOYMENT]) {
    assert.match(text, /Q3、Q4/);
    assert.match(text, /dry-run/);
    assert.match(text.slice(0, 800), /主要在一个测试群里试；2026-12-17 起也加进了一个真实的群，那里的回复还没有记录，真实 QQ 验收没有完成/, 'the top of the file says how far it has gone, and no further');
    assert.match(text.slice(0, 800), /Q3、Q4、Q6、Q7/, 'the top says which stages ran on the runtime this version has');
  }
  assert.match(DEPLOYMENT, /真实 QQ 上的 `start` \| OpenClaw 上：dry-run（Q3、Q4）和 live（Q6，只有测试群），Windows。现在的运行时：dry-run 和 live，只在 Ubuntu 的测试群；\*\*Windows 上没有\*\* \|/);
  assert.match(DEPLOYMENT, /Q6 测试群 @ \| 退出标准达到/);
  assert.match(DEPLOYMENT, /分群暂停、拒答、内容过滤命中、有回合在跑时重启都没有验证/, 'what Q6 did not show stays stated until it is shown');
  // The session store went with OpenClaw; what is left of it is listed, not called deleted.
  assert.match(README, /\*\*这一版没有 OpenClaw，也不再写会话库。\*\*/);
  assert.match(DEPLOYMENT, /\| Q5 付费探测（真实模型加 mock QQ） \| 已运行一次，实际 \$0\.0559 \| \*\*未做\*\*/, 'Q5 ran on OpenClaw only');
  assert.match(DEPLOYMENT, /人设效果\*\*仍未观察\*\*/, 'one probe says nothing about reply quality');
});

test('neither file claims the model is filed or qualified', () => {
  for (const [name, text] of [['README', README], ['DEPLOYMENT', DEPLOYMENT]]) {
    for (const line of text.split('\n')) {
      if (/已备案|已具备资质|具备合法资质/.test(line)) assert.match(line, /不|没有|未/, `${name}: ${line}`);
    }
  }
  assert.match(README, /不对外声称模型已备案/);
});

test('every probe example in DEPLOYMENT names an amount its plan would accept', () => {
  // The probe has one plan, the bot's own. Its figures in the docs are checked in the own probe test below.
  const ownPlan = plan;
  const anthropicPlan = buildAnthropicPlan(ROOT);
  const anthropicPlan2 = buildAnthropicPlan2(ROOT);
  let examples = 0;
  let plan2Examples = 0;
  for (const line of DEPLOYMENT.split('\n')) {
    // The record of a run keeps the amount it was run with; it is no example to copy.
    if (line.startsWith('**真实运行过一次的结果')) continue;
    // --max-usd is checked on the Anthropic probe's lines only: the other tools that take it have bounds of their own.
    for (const m of line.matchAll(/(?:-MaxUsd|--max-usd) (\d+\.\d+)/g)) {
      if (m[0].startsWith('--') && !/q5-anthropic/.test(line)) continue;
      const isPlan2 = /(?:--plan|-Plan) 2\b/.test(line);
      const bound = /q5-anthropic/.test(line) ? (isPlan2 ? anthropicPlan2 : anthropicPlan).totalWorstMicros : ownPlan.totalWorstMicros;
      assert.ok(Number(m[1]) * 1e6 >= bound, `the example ${m[0]} would be refused: ${line.slice(0, 80)}`);
      if (isPlan2) {
        assert.ok(Number(m[1]) * 1e6 <= PLAN2_CAP_MICROS, `a plan 2 example above its cap: ${line.slice(0, 80)}`);
        plan2Examples += 1;
      }
      examples += 1;
    }
  }
  assert.ok(examples >= 4, 'positive control: the examples of the probe and of the Anthropic probe were found');
  assert.ok(plan2Examples >= 2, 'positive control: the plan 2 examples (sh and ps1) were found and held to plan 2');
  assert.ok(anthropicPlan2.totalWorstMicros > anthropicPlan.totalWorstMicros, 'positive control: plan 2 is the larger bound, so a plan 1 check would not do');
  assert.ok(DEPLOYMENT.includes('q5-probe.ps1 -Approve -MaxUsd 0.12') && 0.12 * 1e6 >= ownPlan.totalWorstMicros && 0.10 * 1e6 < ownPlan.totalWorstMicros, 'positive control: the own example is there, and the cap before 2026-12-25 would be refused');
});

test('the spend text says what bounds it, and does not lean on the old assumption', () => {
  assertGone(README, ['每回合宿主可能调用两次模型', '所以按两次计入上限', '可能重试一次'], 'README');
  assertGone(DEPLOYMENT, ['所以每回合按两次计入上限'], 'DEPLOYMENT');
  assert.match(README, /真正的硬上限是 Key 的每日限额/);
  assert.match(DEPLOYMENT, /高于 `-MaxUsd` 时工具拒绝启动/);
  assert.match(README, /这个预留不是回合费用的上限/, 'the production hold rests on the same two calls');
  // The host's retries are gone: one request a turn, one retry only for a connect error that surely did not go out.
  assert.match(DEPLOYMENT, /现在的运行时每回合一次请求，确认没发出去的连接错误在期限内重试一次/);
  assert.match(DEPLOYMENT, /一个回合里的第二次请求在发出前就被拒绝/);
  assert.match(DEPLOYMENT, /那套计划、守卫和它们的测试都随 OpenClaw 删除了，在标签 `openclaw-last` 上/);
});

test('the region text does not call a guess confirmed', () => {
  assert.match(README, /region_suspected/);
  assert.match(DEPLOYMENT, /region_suspected/);
});

test('the liveness text describes the logic that is in the code', () => {
  assert.equal(PROBE_FAILS_TO_SUSPECT, 3);
  assertGone(README, ['探测失败又恢复、而 SDK 还认为连着时'], 'README');
  assertGone(DEPLOYMENT, ['失败又恢复且 SDK 仍认为连着时', '只在 mock 上驱动过判断逻辑'], 'DEPLOYMENT');
  assert.match(README, /连续 3 次失败才算可疑/);
  assert.match(DEPLOYMENT, /连续 3 次失败才算可疑/);
});

test('it does not claim a complete list of production changes, which nothing here can prove', () => {
  assertGone(DEPLOYMENT, ['这一轮对正式运行代码唯一的改动'], 'DEPLOYMENT');
  assert.match(DEPLOYMENT, /这里不声称有完整清单/);
});

test('the probe text separates the state it isolates from the programs it runs', () => {
  assertGone(DEPLOYMENT, ['不读真实的 `.runtime` 和 `config.json`'], 'DEPLOYMENT');
  assert.match(DEPLOYMENT, /\*\*接触不到 QQ：\*\* 不启动可洛进程，也没有 mock QQ/);
  assert.match(read('src/tools/q5-probe.mjs'), /config\.json is neither read nor changed/, 'positive control: the probe says so itself');
});

test('the display name text states what real QQ showed, and only for the one account tested', () => {
  const DECISIONS = read('DECISIONS.md');
  const row = DECISIONS.split('\n').find((l) => l.startsWith('| 显示名开关'));
  assert.ok(row, 'an evidence row exists');
  assert.match(row, /用一个账号测过/);
  assert.match(row, /跟着 QQ 昵称变.*其他账号和字段缺失的情况都没有观察过/);
  assert.match(README, /用一个账号测过：它跟着 \*\*QQ 昵称\*\*变.*\*\*没有观察过\*\*/);
  assert.match(DEPLOYMENT, /跟着 QQ 昵称变.*延迟没有测准/);
  assert.match(DEPLOYMENT, /\*\*没有验证：\*\* 其他账号上是否一样、字段会不会缺失/);
  assert.match(README, /可洛回复里写到的显示名跟着回复存进去（当时在 mock 上看到）/, 'the old session store is not called clean');
  assert.match(DEPLOYMENT, /改了代码都要重启一次可洛进程才生效/);
});

test('the display name text says what the filter does not do, and how a name still gets stored', () => {
  const row = read('DECISIONS.md').split('\n').find((l) => l.startsWith('| 显示名开关'));
  assertGone(row, ['恶意名字不会原样进提示词'], 'DECISIONS');
  assert.match(row, /短指令文字.*仍会原样作为名字进提示词/);
  assert.match(README, /短的指令文字.*仍然可能进到提示词/);
  assert.match(DEPLOYMENT, /短指令文字能进提示词/);
  assert.match(DEPLOYMENT, /在真实的群打开之前，要先用真实模型查一次/);
  assert.match(README, /相邻的文字仍可能碰到内容规则/);
  assert.match(DEPLOYMENT, /相邻的文字仍可能碰到内容规则/);
  assert.match(README, /`flagged_input`）里的也会存进去/);
  assert.match(DEPLOYMENT, /`flagged_input`）里的名字都存了进去/);
  assertGone(README, ['思考文字里写到的也会'], 'README');
  assertGone(DEPLOYMENT, ['关掉后立刻停'], 'DEPLOYMENT');
  assert.match(DEPLOYMENT, /进行中的回合和它的重试不受影响/);
  assert.match(README, /下一条任何消息（命令、过期、暂停时的消息也算）/);
  assert.match(DEPLOYMENT, /只有单元测试，不含 e2e/);
});

test('the group notice does not claim what has not been observed, and is honest about the IDs', () => {
  const notice = read('persona/group-notice.zh.md');
  assertGone(notice, ['QQ 号和账号 ID 不会发出去', '昵称是你自己起的', '当时的昵称', '昵称或群名片，这样'], 'the notice');
  assert.match(notice, /原始 QQ 号和账号 ID 不发，但每个人和这个群各会带一个由 ID 算出的固定编号/);
  assert.match(notice, /如果有人把 QQ 号写进显示名，程序会尽量拦下，但不保证都拦得住/);
  assert.match(notice, /目前测到的是 QQ 昵称，不是群名片（只用一个账号测过）/);
  assert.match(notice, /不一定是本人起的/);
  assert.match(notice, /显示名（这个群现在：<开\/关>）/, 'names are per group, so the notice says which state this group is in');
  // R5: the session-store line follows the code and says it was not confirmed; the old store is the deployer's.
  assert.match(notice, /按程序代码，这个版本不再把它回答过的消息、它的回答和模型的思考过程写进本机的会话记录；这一点没有用抓包或真实运行确认过/);
  assert.match(notice, /以前的版本留下的会话记录可能还在运行它的电脑上[^\n]*程序不会删它，由部署者决定/);
});

test('the temp-root text of the deleted host probe is not presented as the current probe', () => {
  // The temp root held the host's session store; the current probe starts no host and keeps no text on disk.
  const current = DEPLOYMENT.slice(DEPLOYMENT.indexOf('**现在的计划：'), DEPLOYMENT.indexOf('**Anthropic 版本'));
  assert.ok(current.length > 500, 'positive control: the current plan was found');
  const hostOnly = ['临时目录里有文字', '下次运行这个工具（包括只看计划）时清理'];
  assert.throws(() => assertGone(`${current}\n- **临时目录里有文字。**`, hostOnly, 'planted'), /still says/);
  assertGone(current, hostOnly, 'DEPLOYMENT current probe');
  assert.match(DEPLOYMENT, /\*\*以前的 OpenClaw 版本（已删除）。\*\*/);
});

// The repo is public. These hold what was decided for the public text.
const PUBLIC_DOCS = ['README.md', 'DEPLOYMENT.md', 'DECISIONS.md', 'docs/group-chat-design.md', 'docs/q0a-guide.zh.md', 'docs/wiring-trial.md', 'docs/own-runtime.md', 'docs/cost-options.md', 'docs/provider-contract.md', 'docs/search-contract.md', 'docs/server-layout.md'];

test('public docs do not send a reader to files that are not in the repo, or name private things', () => {
  const documentation = /^(?:127\.0\.0\.1|0\.0\.0\.0|192\.0\.2\.\d+|198\.51\.100\.\d+|203\.0\.113\.\d+)$/;
  for (const name of PUBLIC_DOCS) {
    const text = read(name);
    assertGone(text, ['.private', 'C:\\Users\\'], name);
    assert.doesNotMatch(text, /\bhost=[^<\s`]/, `${name} has a host= value`);
    for (const [ip] of text.matchAll(/(?<![\d.])\d{1,3}(?:\.\d{1,3}){3}(?![\d.])/g)) assert.match(ip, documentation, `${name} has a network address`);
    for (const [, target] of text.matchAll(/\]\(([^)#\s]+)(?:#[^)]*)?\)/g)) {
      if (/^[a-z]+:/i.test(target) || !/[./]/.test(target)) continue; // a URL, or code such as f(b)
      assert.ok(existsSync(join(ROOT, dirname(name), target)), `${name} links to a file that is not in the repo: ${target}`);
    }
  }
});

// Terms specific to one deployment stay out of the repo, so their list does too. It lives in the ignored .private folder,
// and this check runs only where that file exists.
const PRIVATE_TERMS = join(ROOT, '.private', 'public-denylist.json');

test('public docs hold none of the local private terms', { skip: !existsSync(PRIVATE_TERMS) && 'no local list' }, () => {
  const terms = JSON.parse(readFileSync(PRIVATE_TERMS, 'utf8'));
  assert.ok(terms.length > 0);
  for (const name of PUBLIC_DOCS) {
    const text = read(name);
    terms.forEach((term, i) => assert.ok(!text.includes(term), `${name} has private term number ${i}`));
  }
});

test('the project is a QQ bot, and WeChat appears only as the future note and the doctor rule', () => {
  for (const name of PUBLIC_DOCS) {
    if (name === 'DECISIONS.md') continue; // its 用户定的 section records this very decision
    for (const line of read(name).split('\n')) {
      if (!/微信|wechat|weixin/i.test(line)) continue;
      const isNote = name === 'README.md' && line.includes('未来可能加入微信机器人实现，架构上作预留');
      const isDoctorRule = /doctor/i.test(line) && line.includes('@agent-wechat/agent-wechat');
      assert.ok(isNote || isDoctorRule, `${name}: ${line.slice(0, 80)}`);
    }
  }
  assert.match(README, /QQ 官方机器人/);
  assert.match(README, /核心里还有 QQ 专用的部分/, 'room for other channels is stated honestly');
  assert.equal(JSON.parse(read('versions.lock.json')).parked, undefined);
});

test('the docs use the new key names and do not claim other endpoints work', () => {
  for (const name of PUBLIC_DOCS) {
    const text = read(name);
    assertGone(text, ['CLO_SEARCH_OPENROUTER_KEY'], name);
    for (const line of text.split('\n')) {
      if (line.includes('OPENROUTER_API_KEY')) assert.match(line, /CLO_CHAT_API_KEY/, `${name}: the old name only beside the new one, as what the host reads`);
    }
  }
  for (const key of ['CLO_QQ_APP_ID', 'CLO_QQ_APP_SECRET', 'CLO_CHAT_API_KEY', 'CLO_SEARCH_API_KEY']) assert.ok(README.includes(key), key);
  assert.match(README, /目前只适用于 OpenRouter/);
  assert.match(README, /其他 OpenAI 兼容接口未来可能加入，但现在不能用/);
  assert.match(README, /账户侧限额/);
});

test('the money section has the example Key limit and the local budget', () => {
  assert.match(README, /\$1\.60\/UTC 日，每天重置/);
  assert.match(README, /本地日预算 \| \$2\.5\/上海日/);
  assertGone(README, ['$3.25', '已完成部署'], 'README');
  assertGone(DEPLOYMENT, ['$3.25', '已完成部署'], 'DEPLOYMENT');
});

test('the first-run steps name what AppID and AppSecret alone do not cover', () => {
  assert.match(README, /不需要扫码，也不需要手动登录/);
  for (const step of ['qq.enabled', 'targets arm', 'group add', 'owner add', 'group notice-done', 'model refresh', 'ack identity', 'ack q0', 'ack d3', 'mode live', '获取群内全部消息', '主动发言', 'group-notice.zh.md']) {
    assert.ok(README.includes(step), step);
  }
  assert.match(README, /没有自启动/);
  assert.match(README, /错过的消息不补/);
  if (!existsSync(join(ROOT, 'LICENSE'))) assert.match(README, /许可证：\*\* 还没有决定/);
});

test('every console command the README shows is in the console usage', () => {
  const usage = read('src/cli/clo.mjs').split('const USAGE = ')[1].split('`;')[0];
  const seen = new Set();
  for (const m of README.matchAll(/scripts.clo\.ps1 ([a-z-]+)(?: ([a-z-]+))?/g)) {
    seen.add(m[1]);
    assert.match(usage, new RegExp(`^\\s*(?:用法：clo <命令>\\s*)?${m[1]}\\b`, 'm'), m[0]);
    if (m[2]) assert.ok(usage.includes(m[2]), m[0]);
  }
  assert.ok(seen.has('group') && seen.has('mode') && seen.has('targets'), 'positive control: the commands were found');
});

test('every relative link in the README resolves to a file in the repo', () => {
  const links = [...README.matchAll(/\]\((?!https?:)([^)#]+)\)/g)].map((m) => m[1]);
  assert.ok(links.length >= 5, 'positive control');
  for (const link of links) assert.ok(existsSync(join(ROOT, link)), link);
});

test('the steps say to wait for the connection, and that the READY name alone does not show it', () => {
  const step8 = README.slice(README.indexOf('### 8. 确认三件事'), README.indexOf('## 日常使用'));
  assert.ok(step8.indexOf('连接：已连接') !== -1 && step8.indexOf('连接：已连接') < step8.indexOf('mode live'), 'the wait comes before the command');
  assert.match(step8, /只看 READY 用户名不够/);
  assert.match(step8, /`gateway_key`.*不用照做/s, 'a reader who has just restarted is not sent round again');
  assertGone(README, ['通常要 30–45 秒', '按之前的记录，单元和接缝'], 'README');
});

test('a command the README gives can be run as written', () => {
  // The host CLI is not on PATH and needs the project state and the Gateway token. Nothing wraps channels.start.
  assertGone(README, ['openclaw gateway call'], 'README');
});

test('the Q0 guide tells a reader from step 5 what differs, before anything that conflicts', () => {
  const guide = read('docs/q0a-guide.zh.md');
  const section = guide.slice(guide.indexOf('## 从 README 第 5 步过来'), guide.indexOf('## 一、准备'));
  assert.ok(section.length > 0 && guide.indexOf('复制 `.env.example` 为') > guide.indexOf('## 一、准备'), 'the note comes first');
  assert.match(section, /先停可洛进程.*stop\.ps1/);
  assert.doesNotMatch(section, /先停 Gateway/, "the running process is the bot now, not a Gateway");
  assert.match(section, /不要再复制 `\.env\.example`/);
  assert.match(section, /没有测过/, 'what two connections do on real QQ is not claimed');
  assert.match(section, /start\.ps1/);
  assert.match(README, /q0a-guide\.zh\.md.*从 README 第 5 步过来/);
});

test('picking the owner ID says how to tell rows apart, how to undo it, and when it can be confirmed', () => {
  assert.match(README, /趁群里安静时/);
  assert.match(README, /选次数涨了的那一行/);
  assert.match(README, /没有 `owner remove` 命令.*qq\.owner\.groupMember/);
  assert.match(README, /dry-run 下确认不了.*进入 live 后/);
  assert.doesNotMatch(read('src/cli/clo.mjs').split('const USAGE = ')[1].split('`;')[0], /owner remove/, 'if a remove command is added, this text is out of date');
});

test('step 4 says what is known about adding the bot and the 体验用户 list, and how sure it is', () => {
  const step4 = README.slice(README.indexOf('### 4. 把机器人加进群'), README.indexOf('### 5. 启动 dry-run'));
  assert.match(step4, /读文档得到/);
  assert.match(step4, /开发体验用户/);
  assert.match(step4, /一个测试群里观察到/);
  assert.match(step4, /我们没有记下来/);
});

test('what happens when the money runs out matches the exit', () => {
  const cap = Number(read('src/clo-plugin/lib/core/config.js').match(/failureLinePerGroupPerHour: (\d+)/)[1]);
  assert.ok(README.includes(`每个钟点（整点到整点）最多 ${cap} 条（\`failline_rate\`）`), 'the cap on failure lines');
  assert.ok(DEPLOYMENT.includes(`每个钟点最多 ${cap} 条（\`failline_rate\`）`));
  assertGone(README, ['插话和点名静默。'], 'README');
  // Since 2026-12-21 a turn goes ahead while the day is below the line, so the line goes out only when other spend
  // reached it while the decision ran.
  assert.match(README, /点名看走到哪一步.*别的回合把当天花费推到了线上，或者落下了付费暂停时，和真实 @、回复她的消息一样，收到专门的一句/);
  assertGone(README, ['回复的预留不够时，发一句固定的失败句'], 'README');
});

test('the interjection row has both lines the ledger applies', () => {
  const { budget } = JSON.parse(read('config.example.json'));
  const row = README.split('\n').find((l) => l.startsWith('| 插话 |') && l.includes('本机账本'));
  assert.ok(row, 'the row exists');
  assert.ok(row.includes(`$${budget.interjectUsd.toFixed(2)}`), 'its own line');
  assert.ok(row.includes(`$${budget.searchUsd.toFixed(2)}`), 'the total line, which the ledger applies under the name searchUsd');
  assert.ok(row.includes('`searchUsd`'));
});

test('what the notice draft says is described as it now reads', () => {
  assert.match(read('persona/group-notice.zh.md'), /这个版本还不能删除已经留在本机的记录/);
  assertGone(DEPLOYMENT, ['草稿说可以申请删除'], 'DEPLOYMENT');
  assert.match(DEPLOYMENT, /草稿已写明这一版不能删除本机记录/);
});

test('what was not checked in Q7 and after is still stated', () => {
  const rows = DEPLOYMENT.split('\n');
  const named = rows.find((l) => l.startsWith('| 点名 |'));
  const interject = rows.find((l) => l.startsWith('| 插话 |'));
  assert.match(named, /转发、夜间点名没有验证/);
  assert.match(interject, /都是同一个账号发的/);
  assert.match(interject, /其他成员的消息、真实群聊里判定准不准没有验证/);
  assert.match(DEPLOYMENT, /预留和预算还没有按真实数字调整/);
  assert.match(DEPLOYMENT, /确认没发出去的连接错误在期限内重试一次（重试前单独预留/);
  assertGone(DEPLOYMENT, ['不另外预留，见下面', '这次重试不另外预留'], 'DEPLOYMENT');
  assert.match(DEPLOYMENT, /一个成员的所有行共用最新的标签/);
  assert.match(README, /一个成员的所有行共用最新的名字/);
});

test('the /stop same-second case says what the current runtime does and how far it was checked', () => {
  for (const text of [README, DEPLOYMENT]) {
    assert.match(text, /跳过[：，]不调模型，不发失败句，不预留/);
    assert.match(text, /只离线测过/);
  }
  assert.match(DEPLOYMENT, /OpenClaw 上同一秒的消息到宿主、结束为失败句，那是删除之前的情况/);
  assert.match(DEPLOYMENT, /等待发送空位的部分只有单元测试/);
});

test('the path limit is stated as the deleted host\'s, and no longer as a requirement', () => {
  assert.match(README, /以前对项目路径长度的要求是 OpenClaw/);
  const gone = ['**项目路径要短。**', '`hook_registered：插件 clo 没有加载`', '**Linux 上项目路径也要短'];
  assert.throws(() => assertGone(`${README}\n**项目路径要短。**`, gone, 'planted'), /still says/);
  assertGone(README, gone, 'README');
});

test('DECISIONS says what CLAUDE.md is', () => {
  assert.match(read('DECISIONS.md'), /`CLAUDE\.md` 是当前的任务书，已从最初的微信任务书改写为 QQ 版/);
});

test('the decisions made on 2026-11-05 are described as built, in simulation only, and the design says the same', () => {
  const DECISIONS = read('DECISIONS.md');
  const DESIGN = read('docs/group-chat-design.md');
  const section = DECISIONS.slice(DECISIONS.indexOf('## 用户定的'), DECISIONS.indexOf('第一次提交之前要做的'));
  assert.match(section, /第一批修复实现了这四条/);
  assert.match(section, /都只在模拟环境验证过/);
  assert.match(section, /真实 QQ 和真实模型没有测/);
  assert.match(DEPLOYMENT, /## 第一批修复[^\n]*\n\n[^\n]*\*\*都只在模拟环境验证过\*\*/);
  assertGone(DEPLOYMENT, ['里有几条决定还没有实现'], 'DEPLOYMENT');
  assertGone(README, ['这个字段现在只用来显示'], 'README');
  assertGone(DESIGN, ['undecided in `DECISIONS.md`', 'D3 is pending', '`localNumbers` empty, or `numbersVerifiedOn` set', '`crisis.localNumbers` without `numbersVerifiedOn`', 'counted per group, not per sender'], 'design');
  const g11 = DESIGN.split('\n').find((l) => l.startsWith('| `at`, `reply_bot` |'));
  assert.match(g11, /`crisis_route`.*`crisis:true`.*`crisis_refused`/);
  const g4 = DESIGN.split('\n').find((l) => l.startsWith('| 4 | G4 command'));
  assert.match(g4, /Other slash text is plain text.*for the owner too/);
  assert.match(DESIGN, /`no_reply`\)/);
  assert.match(DESIGN, /exit stopped, deadline, owner `\/stop`/);
});

test('the decisions made on 2026-11-06 are recorded as built in simulation only, and their open items are gone', () => {
  const DECISIONS = read('DECISIONS.md');
  const DESIGN = read('docs/group-chat-design.md');
  const CLAUDE = read('CLAUDE.md');
  const section = DECISIONS.slice(DECISIONS.indexOf('## 用户定的（2026-11-06）'), DECISIONS.indexOf('## 第一批修复时选的数值和行为'));
  assert.ok(section.length > 0, 'positive control: the section was found');
  assert.match(section, /只在模拟环境验证过/);
  assert.match(section, /`owner_stop`/);
  assert.match(section, /`usage_missing`/);
  assertGone(DEPLOYMENT, ['正在跑的危险回合被 `/stop` 中止，** 结束为 `failed:aborted`，没有求助句', '`failed:aborted` 可能跟在已发出的段落后面'], 'DEPLOYMENT');
  assertGone(CLAUDE, ['决定了但还没有实现', '这条还没有实现'], 'CLAUDE.md');
  assertGone(DESIGN, ['If that decision says no crisis, the name line gets no reply'], 'design');
  assert.match(DESIGN, /ends `merged` if that turn said something; a turn that said nothing does not absorb it/);
  assert.match(DESIGN, /{ exemptFromCap: true }/);
  const open = DEPLOYMENT.slice(DEPLOYMENT.indexOf('## 进真实群前要修'), DEPLOYMENT.indexOf('## 第一批修复'));
  assert.match(open, /`crisis_refused` 和 `crisis_dropped_on_stop`.*草稿没有改/, 'the notice wording stays open for the user');
  assert.match(README, /这两种告警都明写了 crisis/);
});

test('the political-topic row records all three narrowings the task book names', () => {
  const row = read('DECISIONS.md').split('\n').find((l) => l.startsWith('| 政治话题'));
  for (const section of ['§7.2', '§7.3', '§7.4']) assert.ok(row.includes(section), section);
});

test('the numbers chosen during the fix are recorded as they are in the code, and as unconfirmed', () => {
  const DECISIONS = read('DECISIONS.md');
  const section = DECISIONS.slice(DECISIONS.indexOf('## 第一批修复时选的数值和行为'), DECISIONS.indexOf('## 待定'));
  assert.match(section, /用户还没有确认/);
  const queues = read('src/clo-plugin/lib/core/window.js');
  const extra = Number(queues.match(/urgentExtra = (\d+)/)[1]);
  const perSender = Number(queues.match(/urgentPerSender = (\d+)/)[1]);
  assert.ok(section.split('\n').find((l) => l.includes('`urgentExtra`')).includes(`每群 ${extra} 个`));
  assert.ok(section.split('\n').find((l) => l.includes('`urgentPerSender`')).includes(`每人 ${perSender} 个`));
  assert.equal(DOWN_ALERT_AFTER_MS, 10 * 60000);
  assert.match(section, /`DOWN_ALERT_AFTER_MS`.*10 分钟/);
});

test('fixed gaps have left the open lists, and what still awaits a decision stays there', () => {
  assertGone(DEPLOYMENT, ['危险窗口的名额按群算', '`/stop` 的记录只在内存里', '解除一次暂停，余额探测的 24 小时就重新算', '假的 `crisis_queue_full`。读代码得出'], 'DEPLOYMENT');
  const open = DEPLOYMENT.slice(DEPLOYMENT.indexOf('## 还没解决，要部署者决定'), DEPLOYMENT.indexOf('## 已知的小缺口'));
  for (const item of ['判定失败', '`crisis_route` 不管熔断', '`residual` 没有 owner 放行办法', '余额探测的 24 小时', '要不要插队', '预留和预算还没有按']) assert.ok(open.includes(item), item);
  // Fixed (2026-12-14): the logs rotate now, and the old gap line is gone.
  assert.match(DEPLOYMENT, /\*\*日志轮换：\*\*/);
  assertGone(DEPLOYMENT, ['**事件日志不轮转：**'], 'DEPLOYMENT');
  assert.match(DEPLOYMENT, /\*\*优雅停机：\*\* 没有/);
});

// The own runtime is the default since 2026-12-13 (the template names no runtime) and has no real-group acceptance. The
// docs must say so, and must not close the privacy gaps that only a real run on it could close.
const OWN_DOC = read('docs/own-runtime.md');
const DESIGN_DOC = read('docs/group-chat-design.md');

test('the project\'s own runtime is the only one, tried in one test group only, never on Windows, and without its Q5 stage', () => {
  const template = JSON.parse(read('config.example.json'));
  assert.equal(typeof template.mode, 'string', 'positive control: the template was read');
  assert.equal('runtime' in template, false, 'the template names no runtime, which means own');
  for (const [name, text] of [['README', README], ['DEPLOYMENT', DEPLOYMENT], ['own-runtime', OWN_DOC]]) {
    assert.match(text, /OpenClaw 已经删除/, `${name} says OpenClaw is gone`);
    assert.match(text, /`openclaw-last`/, `${name} names the tag that keeps it`);
    assertGone(text, ['。默认仍是 `openclaw`', '| 默认 | 仍是 `openclaw`', '配置的默认值仍是', '还不是默认', '**切到 own：**', '**回退到 openclaw：**'], name);
  }
  // R8: the runtime this version has never connected to real QQ on Windows, and every doc says so.
  assert.match(README, /\*\*在 Windows 上它从来没有连过真实 QQ/);
  assert.match(OWN_DOC, /\*\*在 Windows 上它从来没有连过真实 QQ。\*\*/);
  assert.match(DEPLOYMENT, /\| 在 Windows 上连真实 QQ \| 做过（上面各行） \| \*\*从来没有做过\*\*/);
  assert.match(DESIGN_DOC, /it has never connected to real QQ on Windows/);
  // What OpenClaw showed is labelled as OpenClaw's.
  assert.match(DEPLOYMENT, /\*\*不是现在这个运行时的验证\*\*/);
  assert.match(OWN_DOC, /都是在 OpenClaw Gateway 上得到的，对这个运行时不算数/);
  // 2026-11-17: Q3, Q4, Q6 and Q7 ran on own in one test group; its Q5 stage and the real-group stages did not.
  assert.match(README, /只在用户的 Ubuntu 机器上的一个测试群里走过 Q3、Q4、Q6、Q7（2026-11-17[^）]*）[^\n]*它的 Q5 阶段没有做/);
  assert.match(DEPLOYMENT, /\| Q5 付费探测（真实模型加 mock QQ） \| [^|]* \| \*\*未做\*\*。只有两次不接 QQ、没有 gate、出口和账本的探测/);
  assert.match(OWN_DOC, /它的 Q5 阶段没有做，真实群验收（Q8 到 Q10）没有做/);
  // The probe has no QQ, gate, exit or ledger, so it is not stage Q5 on own: no doc may carve Q5 out of the undone
  // Q3 to Q7 or list own Q5 as a finished stage. Positive control: the scan catches the carve-out when planted.
  const ownQ5Done = ['Q3 到 Q7（Q5 除外）', '（own）上的 Q5 | 已运行', 'own 的 Q5 已做', 'own 上的 Q5 已'];
  assert.throws(() => assertGone(`${DEPLOYMENT}\n| 自己的运行时（own）上的 Q3 到 Q7（Q5 除外） | **未做** |`, ownQ5Done, 'DEPLOYMENT with a planted carve-out'), /still says/);
  for (const [name, text] of [['DEPLOYMENT', DEPLOYMENT], ['own-runtime', OWN_DOC], ['README', README], ['DECISIONS', DECISIONS_TEXT()], ['design', DESIGN_DOC]]) assertGone(text, ownQ5Done, name);
  assert.match(OWN_DOC, /这次探测也不算其中的 Q5：Q5 要真实模型加 mock QQ/);
  assert.match(DECISIONS_TEXT(), /这次探测不算 own 的 Q5 阶段（Q5 要真实模型加 mock QQ），Q3 到 Q7 在 own 上都没有做/);
  assert.match(DESIGN_DOC, /which was the default \(`runtime: 'openclaw'`\) until 2026-12-13/);
  assert.match(DESIGN_DOC, /The default is now the second runtime, `runtime: 'own'`/);
  assert.match(DESIGN_DOC, /on real QQ in one test group only \(Q3, Q4, Q6 and Q7 on 2026-11-17[^)]*\); no real-group acceptance has been done on it/);
  // No doc may count own's Q5 stage as done, or say Q3 to Q7 all ran on own. Positive control: a planted claim is caught.
  const ownAllDone = ['own 运行时在测试群里走过了 Q3 到 Q7', '在测试群里走过 Q3 到 Q7', 'own 的 Q5 阶段已'];
  assert.throws(() => assertGone(`${README}\nown 运行时在测试群里走过了 Q3 到 Q7`, ownAllDone, 'README with a planted claim'), /still says/);
  for (const [name, text] of [['DEPLOYMENT', DEPLOYMENT], ['own-runtime', OWN_DOC], ['README', README], ['DECISIONS', DECISIONS_TEXT()]]) assertGone(text, ownAllDone, name);
  for (const [name, text] of [['README', README], ['DEPLOYMENT', DEPLOYMENT], ['own-runtime', OWN_DOC], ['design', DESIGN_DOC]]) {
    assertGone(text, ['已切换到 own', 'own 运行时已上线', 'own 已验收', '在 Windows 上连过真实 QQ（现在的运行时）'], name);
  }
});

test('there is no runtime switch any more: a config naming openclaw is refused, and an old Gateway is still caught', async () => {
  const { RUNTIME_REMOVED_MESSAGE } = await import('../../src/clo-plugin/lib/core/config.js');
  // The console's refusal tells the user what to change, and the docs say the same.
  assert.match(RUNTIME_REMOVED_MESSAGE, /改成 "own"（或者删掉这一行），再运行 clo apply/);
  assert.match(OWN_DOC, /写 `"openclaw"` 被拒绝，按中文提示改掉再 `clo apply`/);
  assert.match(DEPLOYMENT, /写 `"own"` 照旧接受，写 `"openclaw"`/);
  // An old Gateway from before the removal still blocks a start, and clo stop can stop it.
  assert.match(OWN_DOC, /没有 `runtime` 字段的 PID 记录是带 OpenClaw 的版本写的，按 Gateway 处理：它还在跑时 `clo start` 和 `clo apply` 拒绝，`clo stop` 能停它/);
  assert.match(read('src/cli/lifecycle.mjs'), /不能在它运行时把运行时换成/, 'positive control: the console still has the refusal the text promises');
  // The old switch and rollback blocks are gone; a planted copy would be caught.
  const oldBlocks = ['**切到 own：**', '**回退到 openclaw：**', '切到 own 不会删掉任何旧数据'];
  assert.throws(() => assertGone(`${OWN_DOC}\n**回退到 openclaw：**`, oldBlocks, 'planted'), /still says/);
  assertGone(OWN_DOC, oldBlocks, 'own-runtime');
});

test('what the own runtime changes is stated with how far it was checked', () => {
  assert.match(OWN_DOC, /请求里没有 `tools` 字段/);
  assert.match(OWN_DOC, /只在内存上下文里，和群消息同一个有界环（40 条、24 小时、token 上限）/);
  assert.match(OWN_DOC, /重启后丢失，`\/new`、`\/reset` 清空，这个群 120 分钟没有回合也清空/);
  assert.equal(read('src/clo-plugin/lib/core/context.js').match(/OWN_IDLE_MS = (\d+) \* 60000/)[1], '120', 'the idle figure is the code\'s');
  assert.match(OWN_DOC, /\*\*只在离线测试里量过\*\*：Windows，私有 Node，mock QQ，mock 模型/);
  assert.match(DEPLOYMENT, /\*\*只在离线测试里量过\*\*：Windows，私有 Node，mock QQ，mock 模型，一次样本/);
  assert.match(OWN_DOC, /\*\*这些都只是离线结果，没有用真实运行或抓包确认过。\*\*/);
  assert.match(OWN_DOC, /没有一项在真实 QQ 或真实模型上看过/);
  // The weaker spot the removal left is stated where the change is listed.
  assert.match(OWN_DOC, /\| 第二层工具禁用 \| [^|]* \| 没有这一层，只剩请求里不带工具。这是删除后变弱的地方 \|/);
});

test('the clawhub.ai, session-store and deletion lines follow the code (R5) and say they were not confirmed', () => {
  const notice = read('persona/group-notice.zh.md');
  assert.match(README, /按代码，可洛进程不连 `clawhub\.ai`，她的回复只在内存上下文里，不落盘。这一点只在离线测试里看过，没有用真实运行或抓包确认过/);
  assert.match(README, /\*\*没有实现按成员删除数据的功能/);
  assert.match(OWN_DOC, /`clawhub\.ai`：这一版没有 OpenClaw，按代码不再连那里，没有用抓包确认过/);
  assert.match(DEPLOYMENT, /按代码不写会话库，也不访问 `clawhub\.ai`，离线测试里也没看到；\*\*没有用真实运行或抓包确认过\*\*/);
  assert.match(notice, /按程序代码，它不再连接 clawhub\.ai（OpenClaw 的插件目录）；这一点没有用抓包确认过/);
  // R4: the old store may still be on disk, and the program does not delete it.
  assert.match(README, /`openclaw_leftovers`/);
  assert.match(OWN_DOC, /程序不删（规则“不直接删除未知上游数据库文件”），doctor 列出来（`openclaw_leftovers`）/);
  // No doc calls this confirmed, or still says the current version connects at each start. Positive control: planted.
  const claims = ['不再访问 `clawhub.ai`（已确认）', '已确认不再连', '会话库的缺口已关闭', '已经可以按成员删除', '缺口已关闭', '`clawhub.ai`（OpenClaw 的插件目录），没有找到开关', '每次启动时会尝试连接 clawhub.ai'];
  assert.throws(() => assertGone(`${notice}\n运行它的程序每次启动时会尝试连接 clawhub.ai`, claims, 'planted'), /still says/);
  for (const [name, text] of [['README', README], ['DEPLOYMENT', DEPLOYMENT], ['own-runtime', OWN_DOC], ['notice', notice]]) assertGone(text, claims, name);
});

test('the host e2e suite is gone and said to be, and every own e2e file is in the mapping and exists', () => {
  assert.equal(existsSync(join(ROOT, 'tests', 'e2e')), false, 'the host suite was deleted');
  assert.equal(existsSync(join(ROOT, 'tests', 'harness', 'gateway.mjs')), false);
  assert.match(OWN_DOC, /以前启动真实 OpenClaw Gateway 的 `tests\/e2e\/` 和 `tests\/harness\/gateway\.mjs` 已经删除（2026-12-13），删除前的代码在标签 `openclaw-last` 上/);
  assert.match(OWN_DOC, /下表右列只留作对照/);
  const own = readdirSync(join(ROOT, 'tests', 'e2e-own')).filter((f) => f.endsWith('.test.mjs'));
  assert.ok(own.length >= 20, 'positive control: the own suite was found');
  const table = OWN_DOC.slice(OWN_DOC.indexOf('| `tests/e2e-own/` | 查什么 | 删除前 `tests/e2e/` 里对应的文件 |'), OWN_DOC.indexOf('只在宿主上有意义'));
  assert.ok(table.length > 1000, 'positive control: the table was found');
  const rows = table.split('\n').filter((l) => /^\| `[^`]+` \| .* \| (`[^`]+`|没有) \|$/.test(l) && !l.startsWith('| `tests/')).map((l) => l.split('|').map((c) => c.trim().replace(/`/g, '')));
  const mine = rows.map((r) => r[1]);
  const deleted = rows.map((r) => r[r.length - 2]).filter((c) => c !== '没有');
  for (const f of mine) assert.ok(own.includes(f), `the mapping names tests/e2e-own/${f}, which does not exist`);
  assert.deepEqual([...mine].sort(), [...own].sort(), 'every own file is in the mapping, once');
  // 29 deleted host files: 27 have a counterpart in the table, 2 are named below it with the reason.
  const without = OWN_DOC.slice(OWN_DOC.indexOf('删除前的 `tests/e2e/` 里有、这里没有对应文件的两个：'));
  const named = ['host-log-dir.test.mjs', 'q5-probe.test.mjs'];
  for (const f of named) assert.match(without, new RegExp(`\`${f.replace(/\./g, '\\.')}\`（[^）]+）`), `${f} is named with why it has no counterpart`);
  assert.equal(new Set(deleted).size, deleted.length, 'each deleted file once');
  assert.equal(deleted.length + named.length, 29, 'the 29 deleted host files are all accounted for');
  for (const f of named) assert.ok(!deleted.includes(f), `${f} is not also in the table`);
});

test('the own probe figures are the ones its plan prints, and its one real run is recorded as one run, not as QQ acceptance', () => {
  const ownPlan = buildPlan(ROOT);
  // The exact bound: the 4-place figure would round it down, below what the CLI accepts.
  const ownWorst = `$${(ownPlan.totalWorstMicros / 1e6).toFixed(6)}`;
  const ownPrinted = `$${(Math.ceil(ownPlan.totalWorstMicros / 100) / 1e4).toFixed(4)}`;
  const ownRoundedDown = `$${(Math.floor(ownPlan.totalWorstMicros / 100) / 1e4).toFixed(4)}`;
  assert.ok(Number(ownPrinted.slice(1)) * 1e6 >= ownPlan.totalWorstMicros && Number(ownRoundedDown.slice(1)) * 1e6 < ownPlan.totalWorstMicros, 'positive control: the 4-place figure is below the bound and the printed one is not');
  const [t1, t2] = ownPlan.turns;
  // The shape the user agreed to on 2026-11-06.
  assert.equal(ownPlan.calls.length, 0);
  assert.equal(ownPlan.turns.length, 2);
  assert.equal(ownPlan.maxModelCalls, 2);
  assert.ok(ownPlan.totalWorstMicros <= 120000, 'within the agreed Q5 cap of $0.12');
  assert.equal(ownPlan.totalWorstMicros, t1.boundMicros, 'the static worst case is turn 1');
  assert.ok(t2.gated && t2.boundMicros === null, 'turn 2 is bounded at run time');
  const counted = `最坏 ${ownWorst}，最多 ${ownPlan.maxModelCalls} 次模型调用`;
  for (const [name, text] of [['own-runtime', OWN_DOC], ['DEPLOYMENT', DEPLOYMENT], ['README', README]]) {
    assert.ok(text.includes(counted), `${name} has the own worst case and call count`);
  }
  const t1Formula = `(${t1.messageBytes} 字节的消息 + 500) × $${ownPlan.priceCeiling.inputPerM}/M + ${ownPlan.probeMaxTokens} × $${ownPlan.priceCeiling.outputPerM}/M`;
  assert.ok(OWN_DOC.includes(t1Formula), 'own-runtime.md has the turn-1 arithmetic');
  assert.ok(DEPLOYMENT.includes(t1Formula), 'DEPLOYMENT has the turn-1 arithmetic');
  assert.ok(DECISIONS_TEXT().includes(t1Formula), 'DECISIONS has the turn-1 arithmetic');
  assert.ok(DEPLOYMENT.includes(`${ownPlan.turn2BaseUserBytes} 字节加上第 1 回合的回答`), 'the turn-2 message size is the plan\'s');
  assert.ok(DEPLOYMENT.includes('skipped_cap') && OWN_DOC.includes('skipped_cap'));
  // The Key the own probe reads, and the script switch that selects it.
  const ps1 = read('scripts/q5-probe.ps1');
  // The -Runtime switch is gone (owner, 2026-12-14): the ps1 neither declares nor passes it.
  assert.match(ps1, /\[string\]\$LagMinutes/, 'positive control: the ps1 params were found');
  assert.doesNotMatch(ps1, /\$Runtime|--runtime/i);
  for (const [name, text] of [['own-runtime', OWN_DOC], ['DEPLOYMENT', DEPLOYMENT], ['README', README]]) {
    assert.ok(text.includes('CLO_TEST_API_KEY'), `${name} names the probe Key`);
  }
  // The docs that named -Runtime own say it is gone, and none shows it as a command to run.
  assert.ok(OWN_DOC.includes('以前的 `-Runtime`（`--runtime`）参数已经去掉'), 'own-runtime says -Runtime is gone');
  assert.ok(DEPLOYMENT.includes('以前的 `-Runtime` 参数已经去掉'), 'DEPLOYMENT says -Runtime is gone');
  for (const [name, text] of [['own-runtime', OWN_DOC], ['DEPLOYMENT', DEPLOYMENT], ['README', README]]) {
    assertGone(text, ['`-Runtime own` 还接受', '还接受，和不写一样', 'q5-probe.ps1 -Runtime', '运行 `-Runtime own -Approve'], name);
  }
  // The gaps that A closed are gone, and the old plan is not presented as the current one.
  for (const [name, text] of [['own-runtime', OWN_DOC], ['DEPLOYMENT', DEPLOYMENT]]) {
    assertGone(text, ['还没有传 `--runtime` 的参数', '还不能选运行时', '不能选运行时', '照这个计划跑不了', '照现在的计划跑不了', '最多 7 次模型调用'], name);
  }
  // The printed figure is rounded up and, for this plan, enough; the rounded-down one is refused, and no doc offers it as the threshold.
  for (const [name, text] of [['own-runtime', OWN_DOC], ['DEPLOYMENT', DEPLOYMENT], ['DECISIONS', DECISIONS_TEXT()]]) {
    assert.ok(text.includes(ownPrinted), `${name} names the printed, rounded-up figure`);
    assert.ok(text.includes(`低于 ${ownWorst} 就拒绝`) || text.includes(`低于 ${ownPlan.totalWorstMicros} 微美元就拒绝`), `${name} states the exact threshold`);
    assertGone(text, [`低于 ${ownRoundedDown} 就拒绝`, `= ${ownRoundedDown}，`, `= ${ownRoundedDown}。`], name);
  }
  // As a whole figure only: the exact one starts with the same digits.
  const roundedDownWorst = new RegExp(`最坏 \\${ownRoundedDown.replace('.', '\\.')}(?!\\d)`);
  assert.match(`最坏 ${ownRoundedDown}，`, roundedDownWorst, 'positive control: the pattern sees the rounded-down figure');
  for (const [name, text] of [['own-runtime', OWN_DOC], ['DEPLOYMENT', DEPLOYMENT], ['DECISIONS', DECISIONS_TEXT()], ['README', README]]) {
    assert.doesNotMatch(text, roundedDownWorst, `${name} gives the rounded-down worst case`);
  }
  // The one paid run on real OpenRouter: recorded once, as one sample, with no QQ, and the same figures everywhere.
  assert.match(OWN_DOC, /\*\*在真实 OpenRouter 上跑过一次（2026-11-07），一次样本，不接 QQ。\*\*/);
  assert.match(DEPLOYMENT, /\*\*现在的计划：在真实 OpenRouter 上跑过两次（2026-11-07；2026-11-17，Ubuntu），各一次样本，不接 QQ。\*\*/);
  assert.match(README, /它在真实 OpenRouter 上跑过一次（2026-11-07，不接 QQ），两个回合合计 \$0\.0338，只是一次样本/);
  assert.match(DECISIONS_TEXT(), /\| own 的 Q5 真实探测（2026-11-07，上海时间；一次样本） \|/);
  for (const [name, text] of [['own-runtime', OWN_DOC], ['DEPLOYMENT', DEPLOYMENT], ['DECISIONS', DECISIONS_TEXT()]]) {
    for (const figure of ['4359', '$0.024867', '$0.00898', '$0.055044', '$0.033847', '61 秒']) assert.ok(text.includes(figure), `${name} has the recorded ${figure}`);
    assert.match(text, /不算 own 在 QQ 上的验收|这不是 own 在 QQ 上的验收/, `${name} says the run is not QQ acceptance`);
    for (const gap of ['拒答', '1 小时缓存', '中止的请求怎么计费', '判定']) assert.ok(text.includes(gap), `${name} says ${gap} was not observed`);
  }
  assert.match(OWN_DOC, /当时 Q3 到 Q7 在 own 上都还没有做（2026-11-17 做了 Q3、Q4、Q6、Q7），这次探测也不算其中的 Q5/);
  assert.match(read('docs/cost-options.md'), /own 的系统块在 own 的 Q5 里实测 4359 token（一次样本/);
  // Nothing says the own runtime was accepted or deployed on QQ. Positive control: the scan catches such a claim.
  const accepted = ['own 已在真实 QQ', '新运行时已验收', 'own 已验收', 'own 在 QQ 上已验收', '新运行时在真实 QQ 上跑过', 'own 的 Q6 已', '已完成部署'];
  assert.throws(() => assertGone(`${OWN_DOC}\nown 在 QQ 上已验收。`, accepted, 'own-runtime with a planted claim'), /still says/);
  for (const [name, text] of [['own-runtime', OWN_DOC], ['DEPLOYMENT', DEPLOYMENT], ['README', README], ['DECISIONS', DECISIONS_TEXT()], ['cost-options', read('docs/cost-options.md')], ['design', DESIGN_DOC]]) {
    assertGone(text, accepted, name);
    assertGone(text, ['own 的 Q5 没有在真实 OpenRouter 上跑过', '还没有在真实 OpenRouter 上跑过', '在真实 OpenRouter 上一次都没有跑过'], name);
  }
  // The guarantee is stated with what it rests on, not as unconditional.
  for (const [name, text] of [['own-runtime', OWN_DOC], ['DEPLOYMENT', DEPLOYMENT]]) {
    assert.match(text, new RegExp(`第 1 回合的 \\${ownWorst} 有前提|第 1 回合不超过 \\${ownWorst}，前提是`), `${name} states the turn-1 premise`);
    assert.match(text, /无条件的兜底只有 Key 的日限额/, name);
    // The total rests on turn 2's price and prompt as well as on accurate usage.
    assert.match(text, /用量准确，并且第 2 回合的(?:花费不超过 B2，即)?实际单价不高于上限、输出不超过 1200(?: token)?、输入不超过 B2 估的数/, `${name} states the turn-2 premise`);
    assertGone(text, ['合计不超过 `-MaxUsd`，前提是 OpenRouter 报告的用量准确。', '合计不超过 `-MaxUsd` 的前提是 OpenRouter 报告的用量准确。'], name);
    assertGone(text, ['严格不超过'], name);
  }
  assert.match(DECISIONS_TEXT(), /用量准确，并且第 2 回合的实际单价不高于上限、输出不超过 1200、输入不超过 B2 估的数/, 'DECISIONS states the turn-2 premise');
  // The plan the 2026-11-07 run used is history: its literal figures stay, marked as from before the 2026-12-09 AGENTS.md change.
  const OLD_T1 = '(11817 字节的消息 + 500)';
  assert.notEqual(t1Formula.slice(0, OLD_T1.length), OLD_T1, 'positive control: the current plan is not the historical one');
  const MOVED = '2026-12-09 改 `persona/AGENTS.md` 的能力一段之前';
  for (const [name, text] of [['own-runtime', OWN_DOC], ['DEPLOYMENT', DEPLOYMENT], ['DECISIONS', DECISIONS_TEXT()]]) {
    assert.ok(text.includes('$0.094144'), `${name} keeps the historical worst case`);
    assert.ok(text.includes(MOVED), `${name} says the old figures are from before the change`);
  }
  assert.ok(DEPLOYMENT.includes(OLD_T1) && DECISIONS_TEXT().includes(`${OLD_T1} × $5.5/M + 1200 × $22/M = $0.094144`), 'the historical turn-1 arithmetic stays');
  assert.ok(DECISIONS_TEXT().includes('工具把它打印成向上取整的 $0.0942，并写出 94144 微美元'), 'the 2026-11-06 record keeps what the tool printed then');
  assertGone(DECISIONS_TEXT(), ['两回合合计不超过 `--max-usd` 的前提是 OpenRouter 报告的用量准确；'], 'DECISIONS');
});

const DECISIONS_TEXT = () => read('DECISIONS.md');

test('the user decisions of 2026-11-06 on Q5 and cost are recorded, and the unconfirmed probe values apart from them', () => {
  const DECISIONS = DECISIONS_TEXT();
  const user = DECISIONS.slice(DECISIONS.indexOf('## 用户定的（2026-11-06，Q5 和费用）'), DECISIONS.indexOf('## 开发时定的，用户还没有确认（2026-11-06，Q5 探测）'));
  const dev = DECISIONS.slice(DECISIONS.indexOf('## 开发时定的，用户还没有确认（2026-11-06，Q5 探测）'), DECISIONS.indexOf('## 用户定的（2026-11-07，Provider）'));
  assert.ok(user.length > 200 && dev.length > 200, 'positive control: both sections were found, in order');
  assert.ok(!dev.includes('## 用户定的（2026-11-07') && !dev.includes('## 待定'), 'the Q5 developer section holds only its own rows');
  const ownPlan = buildPlan(ROOT);
  for (const item of ['第 2 回合按条件发', `\`max_tokens\` | ${ownPlan.probeMaxTokens}`, `$${ownPlan.priceCeiling.inputPerM}`, `$${ownPlan.priceCeiling.outputPerM}`, '`provider.max_price`', '**不加**', 'Fast Mode', 'CLO_TEST_API_KEY', 'docs/cost-options.md']) {
    assert.ok(user.includes(item), `the user section has ${item}`);
  }
  for (const item of ['1.05', '+ 64', '`input_cache_write_1h`', '`completion_above_bound`', '`prompt_above_bound`', '`price_above_bound`', '`usage_tokens_missing`', '`bound_above_plan`', '1024', '用户还没有确认']) {
    assert.ok(dev.includes(item), `the developer section has ${item}`);
  }
  // The probe max_tokens has one owner: the user. The developer section may give the
  // floor reasoning, but must not list the value itself as an open developer choice.
  const maxTokens = ownPlan.probeMaxTokens;
  const userRow = user.split('\n').find((l) => l.startsWith('| 探测的 `max_tokens`'));
  assert.ok(userRow && userRow.includes(`| ${maxTokens}`), 'positive control: the user section owns the probe max_tokens value');
  const devRows = dev.split('\n').filter((l) => l.startsWith('| ') && !l.startsWith('| 项目'));
  assert.ok(devRows.length >= 4, 'positive control: the developer rows were found');
  for (const row of devRows) {
    const [label, value] = row.split('|').slice(1, 3).map((c) => c.trim());
    assert.ok(!label.includes(String(maxTokens)), `developer row label does not claim ${maxTokens}: ${label}`);
    assert.ok(!/`max_tokens` 取/.test(value), `developer row does not set max_tokens as its own value: ${label}`);
  }
  const floorRow = devRows.find((l) => l.includes('1024'));
  assert.ok(floorRow, 'the floor reasoning stays in the developer section');
  assert.match(floorRow, new RegExp(`${maxTokens} 这个值是用户定的`), 'the floor row says the value is the user\'s');
  assert.match(floorRow, /`models\.js`/, 'the unreconciled models.js floor stays noted');
  // Every stop the probe can make on a bound, after turn 1 or before it, is in the docs the user reads.
  const probeSrc = read('src/tools/q5-probe.mjs');
  for (const stop of ['usage_tokens_missing', 'bound_above_plan', 'completion_above_bound', 'prompt_above_bound', 'price_above_bound']) {
    assert.ok(probeSrc.includes(`'${stop}'`), `positive control: the code has ${stop}`);
    assert.ok(DEPLOYMENT.includes(`\`${stop}\``), `DEPLOYMENT names ${stop}`);
  }
  // The 1h cache write is left out of the own ceiling only, and still checked against the general one, as in the code.
  const ttlRow = dev.split('\n').find((l) => l.includes('`input_cache_write_1h`'));
  assert.match(ttlRow, /仍按一般的主模型上限 \$8 查，高于 \$8 就拒绝/);
  assert.match(read('docs/cost-options.md'), /仍按一般的主模型上限 \$8 检查，高于 \$8 就拒绝/);
  assert.match(probeSrc, /priceAboveCeiling\(row, PRICE_CEILING\.primary, \[\.\.\.TTL_ONLY_FIELDS\]\)/, 'positive control: the code checks it against the general ceiling');
  assertGone(DECISIONS, ['1 小时缓存写入不按上限查 |'], 'DECISIONS');
  assertGone(read('docs/cost-options.md'), ['不按上限检查 1 小时缓存写入价，理由'], 'cost-options');
  // The max_tokens limit is the code's arithmetic, not the earlier rough figure.
  const t1 = ownPlan.turns[0];
  const limit = Math.floor((120000 - (t1.messageBytes + 500) * ownPlan.priceCeiling.inputPerM) / ownPlan.priceCeiling.outputPerM);
  assert.ok(floorRow.includes(`≈ ${limit}`), `the floor row has the limit ${limit}`);
  assert.notEqual(limit, 1466, 'positive control: the limit moved since the plan of 2026-11-06');
  assert.ok(floorRow.includes('2026-12-09 改 `persona/AGENTS.md` 的能力一段之前是 12317 和约 1466'), 'the floor row keeps the earlier figure as history');
  assertGone(DECISIONS, ['高于约 1300 就放不进'], 'DECISIONS');
  assert.ok(probeSrc.includes(`about ${limit} with the current persona`), 'the code comment carries the same figure');
  // The rejected static plan is priced at the adopted max_tokens, and the unreproducible figures are gone.
  assert.match(user, /两个静态界限的回合（`max_tokens` 1200）/);
  assertGone(DECISIONS, ['$0.1426', '$0.0964'], 'DECISIONS');
  // The connect retry: the user decided on a separate hold (2026-11-06); the code used the turn's one hold until the
  // user's decision of 2026-12-14 to follow the original one. The user's row keeps the user's words, and the developer
  // row says the code follows it now, keeping its old words as history.
  const checkRetryRecord = (text) => {
    const userStart = text.indexOf('## 去掉 OpenClaw，改用自己的运行时（2026-11-06，用户定的）');
    const devStart = text.indexOf('## 自己的运行时里和上一节不一致的地方（开发时定的，用户还没有确认）');
    const devEnd = text.indexOf('## 用户定的（2026-11-06，Q5 和费用）');
    assert.ok(userStart >= 0 && devStart > userStart && devEnd > devStart, 'the user section, then the developer section');
    const userRow = text.slice(userStart, devStart).split('\n').find((l) => l.startsWith('| 付费调用的重试'));
    assert.ok(userRow, 'the user row is in the user section');
    assert.ok(userRow.includes('在期限内重试一次，并单独预留 |'), 'the user row keeps the user\'s decision');
    assert.ok(!userRow.includes('不另外预留'), 'the user row does not carry the code\'s behaviour');
    const devRow = text.slice(devStart, devEnd).split('\n').find((l) => l.startsWith('| 连接重试的预留'));
    assert.ok(devRow, 'the departure has a developer row');
    assert.match(devRow, /\*\*2026-12-14 起照上一节用户定的“并单独预留”做\*\*/);
    assert.match(devRow, /`reserveRetryHold`/);
    assert.match(devRow, /`retryAllowed`/);
    assert.match(devRow, /原来这一行是开发时的选择：“重试不另外预留，用的是这个回合原来的那一份预留”/, 'the old choice is kept as history');
    assert.match(devRow, /回合结束时第一份释放，重试那一份按重试自己的用量结算/);
  };
  checkRetryRecord(DECISIONS);
  // Positive control: the user's row rewritten to match the code is caught.
  const rewritten = DECISIONS.replace('在期限内重试一次，并单独预留 |', '在期限内重试一次。重试不另外预留，用的是这个回合原来的那一份预留 |');
  assert.notEqual(rewritten, DECISIONS, 'positive control: the planted rewrite applied');
  assert.throws(() => checkRetryRecord(rewritten), /keeps the user's decision/);
  assert.match(OWN_DOC, /回合程序的一次连接重试单独预留（2026-12-14 起照用户原来的决定做）/);
  assert.match(DESIGN_DOC, /The user decided on a separate hold for the retry \(2026-11-06\); the code follows that since 2026-12-14/);
  for (const [name, text] of [['own-runtime', OWN_DOC], ['design', DESIGN_DOC], ['README', README], ['DEPLOYMENT', DEPLOYMENT], ['CLAUDE.md', read('CLAUDE.md')], ['search contract', read('docs/search-contract.md')], ['provider contract', read('docs/provider-contract.md')]]) {
    assertGone(text, ['这次重试不另外预留', '一次连接重试不另外预留', 'The retry takes no hold of its own', 'it takes no hold of its own', "runs under the turn's one hold"], name);
  }
  // Positive control: the scan catches the old sentence when planted.
  assert.throws(() => assertGone(`${OWN_DOC}\n回合程序的一次连接重试不另外预留。`, ['一次连接重试不另外预留'], 'planted'), /still says/);
  const gate = read('src/clo-plugin/lib/core/gate.js');
  assert.match(gate, /category: 'reply_retry'/, 'the code takes the retry\'s own hold');
  assert.match(read('src/clo-plugin/lib/core/ledger.js'), /category: 'search_retry'/);
  const services = read('src/bot/services.mjs');
  assert.match(services, /eff\.mode !== 'live' \|\| eff\.qq\?\.enabled !== true/, 'positive control: the retry check reads mode and qq.enabled');
  assert.match(services, /p\.global \|\| p\.group \|\| p\.terminal\)/, 'and the pauses');
  assert.match(services, /p\.paid && ledger\?\.paidTrial\?\.\(turn\?\.eventKey\) !== true/, 'the paid one but for the turn that is its trial (2026-12-25)');
  const capRow = DECISIONS.split('\n').find((l) => l.startsWith('| 真实验收的花费'));
  assert.match(capRow, /Q5 付费探测上限约 \$0\.10/);
  assert.match(capRow, /用户定的（2026-11-06，Q5 和费用）/, 'the cap row points at the new plan');
});

test('cost-options says plainly that nothing in it is implemented, and keeps Fast Mode and the rejected compression', () => {
  const doc = read('docs/cost-options.md');
  const head = doc.slice(0, 400);
  assert.match(head, /\*\*这里列的办法都没有实现。\*\*/);
  assert.match(head, /这一轮正式运行不做省钱改动/);
  for (const line of doc.split('\n')) {
    if (/已实现|已经实现|已完成|已上线/.test(line)) assert.match(line, /没有|未|不/, `cost-options: ${line.slice(0, 80)}`);
  }
  // Every listed lever carries the fields the plan asked for.
  const levers = doc.slice(doc.indexOf('## 列入的办法'), doc.indexOf('## 排除的办法')).split(/\n### /).slice(1);
  assert.equal(levers.length, 10, 'the ten listed levers');
  for (const lever of levers) {
    for (const field of ['**做法：**', '**要不要你同意：**', '**风险：**', '**文件和测试：**', '**什么时候再决定：**']) assert.ok(lever.includes(field), `${lever.split('\n')[0]}: ${field}`);
    assert.match(lever, /\*\*估计(省|多花)多少：\*\*/, lever.split('\n')[0]);
  }
  const fast = levers.find((l) => l.startsWith('9. Fast Mode'));
  assert.ok(fast, 'Fast Mode is listed');
  for (const item of ['你提的', '$8/$40', '2 倍', '新的价格锁', '预留跟着翻倍', 'Q5 的价格界限要重写', '基础型号不会被路由到 fast 端点']) assert.ok(fast.includes(item), `Fast Mode: ${item}`);
  const rejected = doc.slice(doc.indexOf('## 排除的办法'));
  const compression = rejected.split('\n').find((l) => l.startsWith('| 落盘或跨重启的摘要'));
  assert.ok(compression, 'the rejected compression idea is listed');
  assert.match(compression, /正文不落盘/, 'with its reason');
  assert.match(compression, /没有长期记忆/);
  const rolling = rejected.split('\n').find((l) => l.startsWith('| 只放内存的滚动摘要'));
  assert.match(rolling, /和第 4 项缩小窗口一样多/);
  assert.match(doc, /估计/);
  assert.match(OWN_DOC, /\[cost-options\.md\]\(cost-options\.md\)/, 'own-runtime.md links it');
  assert.match(README, /\| \[docs\/cost-options\.md\]\(docs\/cost-options\.md\) \|/, 'the README docs table lists it');
});

test('the design contract marks its host sections as openclaw only, and records the own deltas as offline', () => {
  // The host chapters are cut to a paragraph that points at the tag.
  assert.match(DESIGN_DOC, /## 8\. Host wiring \(deleted\) and the files both runtimes used\n\nSections 8\.1 to 8\.4 described how the OpenClaw host saw a turn[^\n]*at tag `openclaw-last`/);
  assert.match(DESIGN_DOC, /### 7\.4 Rendered `openclaw\.json` \(deleted\)\n\n[^\n]*The host's second layer of tool denial is gone/);
  assertGone(DESIGN_DOC, ['### 8.4 Hooks', 'tools: { allow:[\'clo_feature_status\']', '### 8.3 System prompt privacy'], 'design');
  const own = DESIGN_DOC.slice(DESIGN_DOC.indexOf('### From the own runtime'));
  assert.ok(own.length > 100, 'positive control: the section exists');
  assert.match(own, /^Offline, with one exception/m);
  assert.match(own, /When this list was started nothing here had run on real QQ\./);
  assert.match(own, /never on Windows, never in a real group/);
  assert.match(own, /ran once against real OpenRouter in the paid probe \(Q5, two turns, one sample\)/);
  assert.match(own, /the probe has no gate, exit or ledger/);
  assert.match(own, /Since then the bot has also run on real QQ in one test group \(Q3, Q4, Q6 and Q7 on 2026-11-17/);
  // The connect retry takes a hold of its own, as in the code since 2026-12-14.
  assert.match(own, /The retry takes a hold of its own/);
  assert.match(own, /no `tools` field/);
  assert.match(own, /same second as `\/stop` is skipped/);
});

// The provider layer (user decisions of 2026-11-07). Nothing has run on real Anthropic, so every doc says so, and the
// rule text, the notice and the retention table describe both providers as the code has them.
const PROVIDER_USER = '## 用户定的（2026-11-07，Provider）';
const PROVIDER_DEV = '## 开发时定的，用户还没有确认（2026-11-07，Provider）';
const OPEN = '## 待定（决策点 D）';
const CONTRACT_DOC = read('docs/provider-contract.md');
const sectionOf = (text, start, end) => {
  const a = text.indexOf(start);
  const b = text.indexOf(end, a + 1);
  assert.ok(a >= 0 && b > a, `positive control: found ${start} before ${end}`);
  return text.slice(a, b);
};

test('DECISIONS records the provider decisions: the user section, the unconfirmed developer section, the superseded row, the open retry item', () => {
  const DECISIONS = DECISIONS_TEXT();
  const user = sectionOf(DECISIONS, PROVIDER_USER, PROVIDER_DEV);
  const dev = sectionOf(DECISIONS, PROVIDER_DEV, OPEN);
  for (const item of ['按你来', '规划 D2', '规划 D3', '规划 D4', '规划 D5', '规划 D7', '规划 D8', '约 $20', '自动充值', '`clo ack hard-cap`', '指纹', '`hard_cap_unverified`',
    '对账：不可用（本地估算）', 'Admin Key', '`clo budget accept-unsettled`', '`clo budget clear-pause`', '不用 Anthropic SDK', '不加新依赖', '`--qq-platform-notified`',
    '“已告知”', '其他 OpenAI 兼容接口仍然不能用', '`LIVE_RULES_RECORDED`', '可洛本身接过一次真实 Anthropic：** 2026-12-09 在测试群里，一次样本', '要用户本人看过']) {
    assert.ok(user.includes(item), `the user section has ${item}`);
  }
  for (const item of ['规划 D6', '1.10 倍', '规划 D9', '`thinking: disabled`', '规划 D10', '`anthropic_permission`', '规划 D11', '`enforced_spend_limit_reached`', '规划 D12',
    '`clo.db.v1.bak`', '`retention.eventDays`', '类型', '用户不同意的话', '`provider_rules`', '401 和 404']) {
    assert.ok(dev.includes(item), `the developer section has ${item}`);
  }
  assert.ok(!user.includes('开发时定的'), 'no developer choice sits in the user section');
  // The row that said no abstraction stays as history, with a pointer to what replaced it.
  const old = DECISIONS.split('\n').find((l) => l.startsWith('| 换 Claude API'));
  assert.ok(old, 'positive control: the old row is still there');
  assert.match(old, /现在不做接口抽象/, 'its words are kept');
  assert.match(old, /已被下面“用户定的（2026-11-07，Provider）”的共用接口层取代/, 'and it points at the new decision');
  // The retry departure was settled on 2026-12-14 by following the user's original decision: the open items say so,
  // keep the user's words, and no line says the user accepted the old behaviour.
  const open = DECISIONS.slice(DECISIONS.indexOf(OPEN), DECISIONS.indexOf('## 已废弃的结论'));
  assert.ok(open.length > 0, 'positive control: the open section was found');
  assert.match(open, /连接重试的预留已定（2026-12-14）.*“在期限内重试一次，并单独预留”.*照原来的决定改，代码已经照做/);
  assert.match(open, /自己的运行时里和上一节不一致的地方/);
  assert.doesNotMatch(open, /还没有定。$/m);
  // Positive control: a planted line that reports the old behaviour as accepted is caught.
  const accepted = ['连接重试的预留已经确认', '用户已同意不另外预留'];
  assert.throws(() => assertGone(`${open}\n用户已同意不另外预留。`, accepted, 'planted'), /still says/);
  assertGone(DECISIONS, accepted, 'DECISIONS');
});

test('CLAUDE.md describes both providers in sections 4, 6 and 8.2, and still excludes other OpenAI-compatible endpoints', () => {
  const CLAUDE = read('CLAUDE.md');
  const s4 = sectionOf(CLAUDE, '## 4. 配置与接入体验', '## 5. ');
  const s6 = sectionOf(CLAUDE, '## 6. 模型接口与联网搜索', '### 默认搜索方案');
  const s82 = sectionOf(CLAUDE, '### 8.2 预算', '### 8.3 ');
  for (const key of [KEY_ENV.openrouter, KEY_ENV.anthropic, PROBE_KEY_ENV.anthropic]) assert.ok(s4.includes(`\`${key}\``), `section 4 lists ${key}`);
  assert.match(s4, /\*\*模型接口只有两种：OpenRouter 和 Anthropic。\*\*/);
  assert.match(s4, /其他 OpenAI 兼容接口未来可能加，现在不能用，文档也不要写成能用/);
  assert.match(s4, /可洛本身在测试群里接过一次真实 Anthropic（2026-12-09，一次样本，三条消息[^\n]*真实群没有跑过/);
  assert.doesNotMatch(s4, /可洛本身还没有接过真实 Anthropic/, 'the old status is gone');
  assert.match('可洛本身还没有接过真实 Anthropic', /可洛本身还没有接过真实 Anthropic/, 'positive control');
  assert.match(s4, /`hard_cap`.*`key_valid`.*`provider_rules`/);
  for (const item of ['**OpenRouter**', '**Anthropic**', '`claude-opus-5-5`', '`claude-haiku-5-5`', '不用 SDK', '`clo model lock --provider anthropic`', '`clo provider use`', '`--qq-platform-notified`', '不流式']) {
    assert.ok(s6.includes(item), `section 6 has ${item}`);
  }
  for (const item of ['工作区月度上限（Anthropic）', '`clo ack hard-cap`', '`hard_cap_unverified`', '对账：不可用（本地估算）', 'Admin Key', '`clo budget accept-unsettled`', '`clo budget clear-pause`', '出错的一天最多可能花到它']) {
    assert.ok(s82.includes(item), `section 8.2 has ${item}`);
  }
  assertGone(CLAUDE, ['- 目前只走 OpenRouter。', '**目前只适用于 OpenRouter。**'], 'CLAUDE.md');
  // The status text the rule quotes is the console's.
  assert.match(read('src/cli/status.mjs'), /对账：不可用（本地估算）/, 'positive control: status prints it');
});

test('no doc says the Anthropic path ran for real, and each says how to configure, switch, attest and read it', () => {
  const ran = ['在真实 Anthropic 上跑过', '真实 Anthropic 上跑通', 'Anthropic 已验收', 'Anthropic 探测已运行', 'ran against real Anthropic', 'ran on real Anthropic'];
  assert.throws(() => assertGone(`${README}\n直连 Anthropic 在真实 Anthropic 上跑过一次。`, ran, 'README with a planted claim'), /still says/);
  const docs = [['README', README], ['DEPLOYMENT', DEPLOYMENT], ['DECISIONS', DECISIONS_TEXT()], ['own-runtime', OWN_DOC], ['design', DESIGN_DOC], ['contract', CONTRACT_DOC], ['cost-options', read('docs/cost-options.md')]];
  for (const [name, text] of docs) assertGone(text, ran, name);
  // Since 2026-12-09 the bot has run on real Anthropic once, in the test group; every status line says so, one sample, no real group.
  for (const [name, text] of [['README', README], ['own-runtime', OWN_DOC], ['DECISIONS', DECISIONS_TEXT()], ['DEPLOYMENT', DEPLOYMENT], ['CLAUDE', read('CLAUDE.md')]]) {
    assert.match(text, /可洛本身[^\n]*测试群里接过一次真实 Anthropic|可洛本身接过一次真实 Anthropic：\*\* 2026-12-09 在测试群里/, name);
    assert.match(text, /2026-12-09/, name);
    assert.doesNotMatch(text, /可洛本身还没有接过真实 Anthropic/, `${name} still says the bot never talked to Anthropic`);
  }
  assert.match('**可洛本身还没有接过真实 Anthropic**', /可洛本身还没有接过真实 Anthropic/, 'positive control: the old phrase would be caught');
  assert.match(DEPLOYMENT, /\| 直连 Anthropic \| 没有 \| \*\*只在测试群里跑过一次（2026-12-09，一次样本，三条消息[^\n]*\*\*，真实群未做/);
  assert.match(DEPLOYMENT, /\*\*Anthropic 版本（`scripts\\q5-anthropic\.ps1`）：跑通过一次（2026-12-03，Linux，一次样本）。\*\*/);
  assert.match(DESIGN_DOC, /12\. \*\*Model providers\*\*.*the bot itself used real Anthropic once, in the test group on 2026-12-09 \(one sample/);
  assert.match(CONTRACT_DOC, /the bot itself ran on the real Anthropic API once, in the test group on 2026-12-09 \(one sample/);
  for (const [name, text] of [['design', DESIGN_DOC], ['contract', CONTRACT_DOC]]) assert.doesNotMatch(text, /has not been connected to (the )?real Anthropic/, name);
  // README: the steps, in order, with the commands the console has.
  const block = README.slice(README.indexOf('### 模型接口'), README.indexOf('### 在线条件和重启'));
  const steps = ['mode dry-run', 'stop.ps1', 'provider add anthropic', 'CLO_ANTHROPIC_API_KEY', 'model lock --provider anthropic', 'provider use anthropic --confirm', 'ack hard-cap anthropic --kind workspace_monthly', 'notice-done', 'ack d3', 'start.ps1', 'mode live'].map((x) => block.indexOf(x));
  assert.ok(steps.every((i) => i >= 0), 'every step is there');
  assert.deepEqual([...steps].sort((a, b) => a - b), steps, 'in the order the console needs');
  for (const item of ['对账：不可用（本地估算）', '硬上限未核实', '出错的一天最多可能花到这个月度上限', '`clo budget accept-unsettled`', '`clo budget clear-pause`', '`hard_cap`', '`key_valid`', '`provider_rules`']) {
    assert.ok(block.includes(item), `README provider section has ${item}`);
  }
  const status = read('src/cli/status.mjs');
  for (const line of ['对账：不可用（本地估算）', '硬上限未核实', '模型接口：']) assert.ok(status.includes(line), `positive control: status prints ${line}`);
  assert.match(OWN_DOC, /## 模型接口[\s\S]*clo provider use anthropic --confirm[\s\S]*对账：不可用（本地估算）/);
  assert.match(OWN_DOC, /\[provider-contract\.md\]\(provider-contract\.md\)/);
  assert.match(README, /\| \[docs\/provider-contract\.md\]\(docs\/provider-contract\.md\) \|/, 'the README docs table lists the contract');
  // The data path per provider.
  assert.match(README, /直连 Anthropic 时，这些消息直接发给 Anthropic，不经过 OpenRouter/);
  assert.ok(README.split('\n').some((l) => l.startsWith('| Anthropic（直连时） |')), 'the retention table has the Anthropic row');
});

test('the Anthropic probe figures in DEPLOYMENT are the ones its plan prints, with the US-only factor in the bound', () => {
  const p = buildAnthropicPlan(ROOT);
  assert.equal(p.calls.length, 3);
  assert.ok(p.totalWorstMicros <= 100000 && p.totalWorstMicros > p.totalPreGeoMicros, 'positive control: the bound is under the agreed cap and includes the 1.1 factor');
  assert.ok(DEPLOYMENT.includes(`$${(p.totalWorstMicros / 1e6).toFixed(6)}（${p.totalWorstMicros} 微美元）`), 'DEPLOYMENT has the printed bound');
  assert.ok(DEPLOYMENT.includes('三次模型调用') && DEPLOYMENT.includes('1.1 倍'));
  assert.ok(DEPLOYMENT.includes(PROBE_KEY_ENV.anthropic) && DEPLOYMENT.includes('-HardCapAttested'));
});

test('the retention table lists the clo.db backup and its temp copy with the janitor rule the store applies', () => {
  const rows = README.split('\n');
  const bak = rows.find((l) => l.startsWith('| `.runtime/clo/clo.db.v1.bak` |'));
  const tmp = rows.find((l) => l.startsWith('| `.runtime/clo/clo.db.v1.bak.<进程号>.tmp` |'));
  assert.ok(bak && tmp, 'both rows exist');
  assert.match(bak, /`retention\.eventDays` 天（默认 14 天）/);
  assert.match(bak, /进程不运行时一直留着/);
  assert.match(tmp, /一小时后/);
  // Positive control: the rule is the store's.
  const store = read('src/clo-plugin/lib/core/store.js');
  assert.match(store, /\$\{dbFile\}\.v1\.bak/);
  assert.match(store, /at - migratedAt > retention\.eventDays \* DAY/);
  assert.equal(JSON.parse(read('config.example.json')).retention.eventDays, 14);
  // The way back to a v1 build is written out, with all three files moved together.
  const restore = rows.find((l) => l.startsWith('| 要回退到只认第 1 版'));
  assert.ok(restore, 'the restore row exists');
  for (const step of ['clo stop', '`clo.db`、`clo.db-wal`、`clo.db-shm`', '`clo.db.v1.bak` 移成（改名为）`clo.db`', '保持 dry-run']) assert.ok(restore.includes(step), step);
});

test('the way back to a v1 build says it loses every latch written after the migration, not only spend, and who deletes the leftovers', () => {
  const rows = README.split('\n');
  const restore = rows.find((l) => l.startsWith('| 要回退到只认第 1 版'));
  assert.ok(restore, 'positive control: the restore row exists');
  // The latches it names are clo.db controls the code reads, so a snapshot taken before them holds none of them.
  const code = ['src/clo-plugin/lib/channels/qq/exit.js', 'src/clo-plugin/lib/core/gate.js', 'src/clo-plugin/lib/core/ledger.js', 'src/clo-plugin/lib/core/store.js', 'src/clo-plugin/lib/core/commands.js', 'src/cli/clo.mjs'].map(read).join('\n');
  for (const control of ["getControl('terminal_close')", "getControl('global_paused')", "getControl('interject_paused')", "getControl('paid_paused')", 'group_paused:']) {
    assert.ok(code.includes(control), `positive control: ${control} is a clo.db control`);
  }
  for (const item of ['丢的不只是花费', '终止关闭（4914、4915）', '全局和分群暂停（包括平台错误码引起的）', '插话的自动暂停', '付费暂停', '没确认的告警', '照常重连、照常发送', 'dry-run 也会连 QQ',
    '有终止关闭、付费暂停、插话的自动暂停或没确认的告警时不要回退', '用 `clo pause` 重新暂停', '`clo provider use openrouter --confirm`', '移出去的三个文件由你自己删除']) {
    assert.ok(restore.includes(item), `the restore row has ${item}`);
  }
  // The losses come before the steps, so a reader who follows the steps has read them.
  assert.ok(restore.indexOf('终止关闭（4914、4915）') < restore.indexOf('步骤：'), 'the losses are named before the steps');
  const lossOnly = ['备份里没有升级之后写的记录，本地账本会少算这段时间的花费', '`clo.db.v1.bak` 复制成 `clo.db`'];
  assert.throws(() => assertGone(`${restore} 再把 \`clo.db.v1.bak\` 复制成 \`clo.db\`。`, lossOnly, 'planted'), /still says/, 'positive control: the old wording is caught');
  assertGone(README, lossOnly, 'README');
  const bak = rows.find((l) => l.startsWith('| `.runtime/clo/clo.db.v1.bak` |'));
  assert.match(bak, /回退到旧版本时它被移成 `clo\.db`，移出去的第 2 版文件旧版本不清理，由你自己删除/);
  // The contract says the same.
  const contract = CONTRACT_DOC.slice(CONTRACT_DOC.indexOf('**Restore**'), CONTRACT_DOC.indexOf('Tests (K3)'));
  assert.ok(contract.length > 0, 'positive control: the contract restore section was found');
  for (const item of ['`terminal_close`', '`global_paused`', '`group_paused:<g>`', '`interject_paused`', '`paid_paused`', 'unacknowledged alerts', 'Dry-run still connects to QQ', 'do not restore', 'Move (rename) `clo.db.v1.bak` to `clo.db`', 'the deployer deletes them']) {
    assert.ok(contract.includes(item), `the contract restore has ${item}`);
  }
  assertGone(contract, ['Copy `clo.db.v1.bak` to `clo.db`'], 'the contract restore');
});

// The paid pauses a switch away from OpenRouter lifts, read from the console itself.
const switchLifts = () => {
  const m = read('src/cli/clo.mjs').match(/const SWITCH_LIFTS = new Set\(\[([^\]]+)\]\)/);
  assert.ok(m, 'positive control: the console has SWITCH_LIFTS');
  return [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
};

test('provider switch: the docs say which paid pauses a switch away from OpenRouter lifts, as the console does, and that every other one refuses', () => {
  const lifts = switchLifts();
  assert.deepEqual(lifts, ['key_read_failed', 'residual', 'openrouter_key_limit', 'provider_fail'], 'positive control: the four reasons');
  const clo = read('src/cli/clo.mjs');
  assert.match(clo, /换接口时已一并解除/, 'positive control: the console prints the lift');
  assert.match(clo, /ctx\.log\('paid_resumed', \{ reason: reset\.lifted, source: 'provider_switch' \}\)/, 'positive control: and logs it');
  const lines = README.split('\n');
  const refuse = lines.find((l) => l.startsWith('- **什么时候拒绝换：**'));
  const lifted = lines.find((l) => l.startsWith('- **从 OpenRouter 换走时一并解除的付费暂停：**'));
  assert.ok(refuse && lifted, 'both README bullets exist');
  assert.match(refuse, /有付费暂停，下一条那四种除外/);
  const blanket = ['有付费暂停或判定熔断；'];
  assert.throws(() => assertGone(`${refuse}有付费暂停或判定熔断；`, blanket, 'planted'), /still says/, 'positive control: the blanket wording is caught');
  assertGone(README, blanket, 'README');
  for (const reason of lifts) assert.ok(lifted.includes(`\`${reason}\``), `README names ${reason}`);
  for (const item of ['`clo budget clear-pause` 也不管它们', '换接口时已一并解除', '`paid_resumed`', '可能是 Key 泄露了', '换之前先去 OpenRouter 上看这个 Key 的用量', '照样拒绝换', '只用模拟环境验证过']) {
    assert.ok(lifted.includes(item), `the README bullet has ${item}`);
  }
  // status says no command lifts residual early; while it says so, README names the switch as the exception.
  const statusSays = read('src/cli/status.mjs').includes('没有命令能提前解除');
  assert.equal(lifted.includes('“没有命令能提前解除”，从 OpenRouter 换走是这句话的例外'), statusSays, 'README and status agree on residual');
  // DECISIONS: the review row points at the exception, and the exception is its own unconfirmed developer row.
  const dev = sectionOf(DECISIONS_TEXT(), PROVIDER_DEV, OPEN);
  const review = dev.split('\n').find((l) => l.startsWith('| 规划之后审查加的几条 |'));
  assert.ok(review, 'positive control: the review row');
  assert.match(review, /有付费暂停时也拒绝（从 OpenRouter 换走时有四种例外，见下一行）/);
  assertGone(review, ['`clo provider use` 在付费暂停、判定熔断、有预留或未结算的行时拒绝'], 'the review row');
  const row = dev.split('\n').find((l) => l.startsWith('| 从 OpenRouter 换走时解除的付费暂停 |'));
  assert.ok(row, 'the exception has its own row');
  for (const reason of lifts) assert.ok(row.includes(`\`${reason}\``), `DECISIONS names ${reason}`);
  for (const item of ['“有付费暂停就拒绝换”', '可能是 Key 泄露了', '没有提这个例外', '恢复原样']) assert.ok(row.includes(item), `the DECISIONS row has ${item}`);
  // The contract lists the same reasons, under the command.
  const commands = CONTRACT_DOC.slice(CONTRACT_DOC.indexOf('**Commands**'), CONTRACT_DOC.indexOf('- `clo ack hard-cap <name>'));
  assert.ok(commands.includes('`SWITCH_LIFTS`') && commands.includes('Any other `paid_paused` still refuses the switch'), 'the contract states the exception');
  for (const reason of lifts) assert.ok(commands.includes(`\`${reason}\``), `the contract names ${reason}`);
});

test('D6 is recorded as built: own on OpenRouter settles at the reported cost, the 1.10x alert is an alert row that never pauses, and the planned max is history', () => {
  const dev = sectionOf(DECISIONS_TEXT(), PROVIDER_DEV, OPEN);
  const row = dev.split('\n').find((l) => l.startsWith('| OpenRouter 在 own 上怎么结算（规划 D6） |'));
  assert.ok(row, 'positive control: the D6 row');
  for (const item of ['有上报的费用（`usage.cost`）就按上报的结算', '没有上报时才按 token 乘锁定价', '1.10 倍', '`cost_above_computed`', '它不暂停付费', '规划写的是取两者中较大的', '由 Key 的每日限额兜住', 'openclaw 路线不变']) {
    assert.ok(row.includes(item), `the D6 row has ${item}`);
  }
  const stale = ['取算出来的和上报的较大者', '那项改动还没有并进来', '两种运行时都先用上报的', 'settles at max(computed, reported) and raises'];
  assert.throws(() => assertGone(`${row}取算出来的和上报的较大者`, stale, 'planted'), /still says/, 'positive control: the planned wording is caught');
  assertGone(DECISIONS_TEXT(), stale, 'DECISIONS');
  assertGone(CONTRACT_DOC, stale, 'the contract');
  assert.match(CONTRACT_DOC, /the reported cost settles whenever there is one, above or below the tokens at the locked price/);
  assert.match(CONTRACT_DOC, /The plan said max\(computed, reported\)/);
});

test('the notice names the recipient by a placeholder the deployer fills, and DECISIONS says the user must review it', () => {
  const notice = read('persona/group-notice.zh.md');
  const [head, body] = notice.split('\n---\n');
  assert.ok(body, 'positive control: the draft has its preamble and its text');
  assert.match(head, /把 <OpenRouter 和模型服务方 \/ Anthropic> 换成其中一个/);
  const line = body.split('\n').find((l) => l.startsWith('- **消息发给谁'));
  assert.ok(line, 'the recipient line exists');
  assert.match(line, /<OpenRouter 和模型服务方 \/ Anthropic>/);
  assert.match(line, /用 OpenRouter 时，文字由 OpenRouter 转给运行 Claude 模型的服务方，这个服务方不一定是 Anthropic 本身/);
  assert.match(line, /直连 Anthropic 时，文字直接发给 Anthropic/);
  assertGone(notice, ['- **消息发给谁：** 文字由 OpenRouter 转给'], 'the notice');
  // The two recipients are the ones the console names on a switch.
  assert.match(read('src/cli/clo.mjs'), /openrouter: 'OpenRouter 及实际模型提供方', anthropic: 'Anthropic'/, 'positive control: the console names both');
  assert.match(sectionOf(DECISIONS_TEXT(), PROVIDER_USER, PROVIDER_DEV), /\| 告知草稿 \|.*\*\*改过的草稿要用户本人看过\*\*/);
});

test('.env.example has the Anthropic keys as empty placeholders under the registry names', () => {
  const template = read('.env.example');
  for (const key of [KEY_ENV.anthropic, PROBE_KEY_ENV.anthropic]) assert.match(template, new RegExp(`^${key}=$`, 'm'), key);
  assert.equal(KEY_ENV.anthropic, 'CLO_ANTHROPIC_API_KEY', 'positive control: the name the docs use is the code\'s');
  assert.equal(PROBE_KEY_ENV.anthropic, 'CLO_TEST_ANTHROPIC_API_KEY');
  assert.doesNotMatch(template, /^[A-Z_]+=.+$/m, 'no value in the template');
  assert.match(template, /other OpenAI-compatible endpoints are not\s+(# )?supported yet/);
});

test('the low findings stay fixed: the probe bound wording, the reload timing, M4 in the design, one prior estimate', () => {
  // The printed bound is not always enough, and no text says it is. Positive control: a bound where it falls short exists.
  const printed = (m) => (Math.ceil(m / 100) / 1e4).toFixed(4);
  const readBack = (t) => Math.floor(Number(t) * 1e6);
  assert.ok([15700, 31400, 62800].some((m) => readBack(printed(m)) < m), 'positive control: some bounds read back one micro short');
  const ownBound = buildPlan(ROOT).totalWorstMicros;
  assert.ok(readBack(printed(ownBound)) >= ownBound, 'for the current own plan the printed figure is enough');
  assertGone(DEPLOYMENT, ['照打印的数填就够'], 'DEPLOYMENT');
  assert.match(DEPLOYMENT, /但不是每个数都够/);
  const probe = read('src/tools/q5-probe.mjs');
  assert.ok(!probe.includes('always enough for the run to start'), 'the q5-probe comment');
  assert.match(probe, /Not always enough/);
  // The plugin reload figure was the host's (tests/e2e, deleted with it); README no longer gives it as current.
  assert.throws(() => assertGone(`${README}\n插件换代从单独跑的约 11 秒变成约 87 秒`, ['插件换代'], 'planted'), /still says/);
  assertGone(README, ['插件换代'], 'README');
  // M4: the own runtime's shutdown alert for a danger turn, as the gate has it.
  const m4 = DESIGN_DOC.split('\n').find((l) => l.startsWith('11. **A danger turn cut off at shutdown.**'));
  assert.ok(m4, 'the design has the item');
  assert.match(m4, /`crisis_dropped_on_stop` if it is stopped, and `crisis_refused` with reason `aborted` otherwise/);
  assert.match(read('src/clo-plugin/lib/core/gate.js'), /if \(!ownerAborted\) \{\s*alertMissed\(rec, why\);/, 'positive control: the gate does this');
  // One prior estimate of the system block, wherever it is quoted.
  const ranges = [];
  for (const name of ['DECISIONS.md', 'DEPLOYMENT.md', 'docs/cost-options.md', 'docs/own-runtime.md', 'README.md']) {
    for (const m of read(name).matchAll(/之前估 (4350–\d+)/g)) ranges.push(m[1]);
  }
  assert.ok(ranges.length >= 3, 'positive control: the estimate was found in several docs');
  assert.deepEqual([...new Set(ranges)], ['4350–4400']);
});

// These cross into files other copies own. They fail until the docs are merged with the code and templates they
// describe, on purpose: the docs must not ship without them.
test('merged tree: every key the README tells you to fill in is in the template and is read', async () => {
  const { parseEnvFile } = await import('../../src/cli/lifecycle.mjs');
  const section = README.slice(README.indexOf('### 2. 填 `.env`'), README.indexOf('### 3. 改 `config.json`'));
  const keys = [...section.matchAll(/^\| `([A-Z0-9_]+)` \|/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 4, 'positive control: the table was found');
  const template = read('.env.example');
  for (const key of keys) assert.match(template, new RegExp(`^${key}=`, 'm'), `.env.example has no ${key}`);
  const r = makeRoot('doc-env');
  try {
    const file = join(r.root, 'docs.env');
    writeFileSync(file, 'CLO_QQ_APP_ID=FAKE\nCLO_QQ_APP_SECRET=FAKE\nCLO_CHAT_API_KEY=FAKE-KEY\n');
    assert.equal(parseEnvFile(file).CLO_CHAT_API_KEY, 'FAKE-KEY', 'the key the README names reaches the parser');
  } finally {
    r.cleanup();
  }
});

test('merged tree: the template has the example Key limit and .private is ignored', () => {
  assert.equal(JSON.parse(read('config.example.json')).budget.keyDailyLimitUsd, 1.6);
  assert.match(read('.gitignore'), /^\.private\/?$/m);
});

// The rule rows that record the user's consent and the registry flag that opens live on Anthropic land in one commit.
// This fails while they disagree: the rows are in DECISIONS.md and CLAUDE.md, the flag is in providers/registry.js.
test('merged tree: the provider rule rows and the provider_rules flag agree', () => {
  assert.equal(providerRulesRecorded('openrouter'), true, 'positive control: the reader works');
  const row = DECISIONS_TEXT().split('\n').find((l) => l.startsWith('| 改写的规则 |'));
  assert.ok(row && row.includes('LIVE_RULES_RECORDED'), 'the consent rows are recorded');
  assert.match(read('CLAUDE.md'), /\| 工作区月度上限（Anthropic） \|/, 'and the rule text');
  assert.equal(providerRulesRecorded('anthropic'), true, 'the consent rows are recorded, so LIVE_RULES_RECORDED.anthropic must be true in the same commit');
});

// D6 is built in another copy (providers/cost.js and gate.js). Once merged, the D6 row must describe that code: on own,
// the reported cost settles above or below the computed one, and the alert shows only once gate.js records it.
test('merged tree: the D6 row matches the own-runtime OpenRouter settlement and whether its alert is recorded', async () => {
  const { settleMicros } = await import('../../src/clo-plugin/lib/core/providers/cost.js');
  const price = { inputPerM: 1, outputPerM: 1 };
  const usage = (costUsd) => ({ input: 1000, output: 1000, cacheRead: 0, cacheWrite: 0, costUsd });
  const own = (u) => settleMicros(u, price, { kind: 'openrouter', runtime: 'own' });
  // Tokens at the lock: 2000 micros. Without a reported cost they settle.
  assert.equal(own(usage(0))?.micros, 2000, 'positive control: the computed figure');
  assert.equal(own(usage(0.001))?.micros, 1000, 'a reported cost below the computed one settles, not the max');
  assert.equal(own(usage(0.0021))?.alerts, undefined, 'no alert at or under 1.10x');
  const above = own(usage(0.003));
  assert.equal(above?.micros, 3000, 'a reported cost above it settles');
  assert.deepEqual(above?.alerts, ['cost_above_computed'], 'and raises the alert the row names');
  const recorded = /COST_ABOVE_COMPUTED_ALERT|cost_above_computed/.test(read('src/clo-plugin/lib/core/gate.js'));
  const row = DECISIONS_TEXT().split('\n').find((l) => l.startsWith('| OpenRouter 在 own 上怎么结算（规划 D6） |'));
  assert.equal(row.includes('结算的地方还没有把它记下来'), !recorded, 'the row says the alert is unrecorded exactly while gate.js does not record it');
});

// Search (2026-11-17): the decided path is written where the rules are, nothing claims it ran, and the live refusal the
// docs describe is the one the code has.
test('CLAUDE.md section 6 and DECISIONS.md record the decided search path, own runtime only, and no doc claims search ran', async () => {
  const { SEARCH_RULES_RECORDED, SEARCH_MODEL, SEARCH_KEY_ENV, SEARCH_CHILD_KEY } = await import('../../src/clo-plugin/lib/core/providers/searchRegistry.js');
  const CLAUDE = read('CLAUDE.md');
  const plan = sectionOf(CLAUDE, '### 默认搜索方案', '### 搜索行为');
  const behaviour = sectionOf(CLAUDE, '### 搜索行为', '## 7. ');
  assert.ok(plan.length > 0 && behaviour.length > 0, 'positive control: both sections were found');
  for (const item of ['用户定的（2026-11-17）', '`docs/search-contract.md`', '以前的 OpenClaw 运行时没有搜索', `\`${SEARCH_MODEL['openrouter-sonar']}\``, `\`${SEARCH_KEY_ENV}\``, '搜索不是模型工具', '主模型的请求里仍然没有工具', '对话直连 Anthropic', '`--qq-platform-notified`', '`qq.groups[id].search`', '插话这一版不搜', '“来源：…”', '核实到哪一步', '用户定的（2026-12-02，搜索）', '2026-12-03 在一个测试群里试过一次', '真实群没有跑过']) {
    assert.ok(plan.includes(item), `the search plan has ${item}`);
  }
  for (const item of ['每次回答最多 2 次搜索调用', '每天的次数按 `search.perDay`，默认 20，没有程序写死的上限', '“这个我不查”', '由主模型说', '过出口内容策略', '挡不住语义上不必要的词']) assert.ok(behaviour.includes(item), `search behaviour has ${item}`);
  // The old path is gone from the rules; a planted copy would be caught.
  const oldPath = ['`web_search` → `@openclaw/perplexity-plugin`', '这一版必须是 `none`', 'web_search（之后才启用）', '之后只加所需的搜索'];
  assert.throws(() => assertGone(`${CLAUDE}\n启用时只走一种路径：\`web_search\` → \`@openclaw/perplexity-plugin\`。`, oldPath, 'planted'), /still says/);
  assertGone(CLAUDE, oldPath, 'CLAUDE.md');
  const keyRow = CLAUDE.split('\n').find((l) => l.startsWith(`| \`${SEARCH_KEY_ENV}\` |`));
  assert.ok(keyRow.includes(`\`${SEARCH_CHILD_KEY}\``) && keyRow.includes('别的进程拿不到它') && keyRow.includes('不能和对话 Key、探测 Key 等别的 Key 相同') && keyRow.includes('搜索接口是 `perplexity-search` 时不交'), 'the key table row');
  assert.match(sectionOf(CLAUDE, '### 8.2 预算', '### 8.3 '), /\| 搜索 Key 日限额（OpenRouter，搜索打开时） \| 由用户定。示例值 \$0\.40\/UTC 日.*`budget\.searchKeyDailyLimitUsd`/);

  const DECISIONS = DECISIONS_TEXT();
  const decided = sectionOf(DECISIONS, '## 用户定的（2026-11-17，搜索）', '## 开发时定的，用户还没有确认（2026-11-17，搜索）');
  assert.ok(decided.length > 0, 'the section exists');
  for (const d of ['| D0 搜索的路径 |', '| 先做哪个运行时 |', '| D1 ', '| D2 ', '| D3 ', '| D4 ', '| D5 ', '| D6 ', '| D7 ', '| 金额 |']) assert.ok(decided.includes(d), d);
  const row = DECISIONS.split('\n').find((l) => l.startsWith('| 搜索 |'));
  assert.match(row, /^\| 搜索 \| 已定（2026-11-17）/);
  assert.doesNotMatch(row, /^\| 搜索 \| 启用搜索时再定。倾向/);
  assert.match(sectionOf(DECISIONS, '## 开发时定的，用户还没有确认（2026-11-17，搜索）', '## 待定（决策点 D）'), /`SEARCH_RULES_RECORDED` 当时是 false；2026-12-02 探测跑通、用户同意后改成 true/);
  const lifted = sectionOf(DECISIONS, '## 用户定的（2026-12-02，搜索）', '## 待定（决策点 D）');
  for (const item of ['“解除吧，按你的建议做”', '`SEARCH_RULES_RECORDED` 改成 true', '一次跑通的探测', '搜索还没有在真实 QQ 上跑过', '仍然只能由用户本人做']) assert.ok(lifted.includes(item), `the 2026-12-02 decision has ${item}`);

  // The gate the docs describe is the code's: recorded since the user's decision, and nothing says search ran through the bot.
  assert.equal(SEARCH_RULES_RECORDED['openrouter-sonar'], true, 'the docs say the user lifted the refusal on 2026-12-02');
  assert.equal(SEARCH_RULES_RECORDED['perplexity-search'], true, 'the docs say the user allowed live with the second provider on 2026-12-05');
  assert.match(read('src/cli/clo.mjs'), /search_rules: '这个版本没有记录搜索进入 live 的项目规则/, 'positive control: the console still explains the refusal a build without the rules gives');
  const CONTRACT = read('docs/search-contract.md');
  assert.match(CONTRACT, /`SEARCH_RULES_RECORDED`[^\n]*is true since 2026-12-02/);
  assert.match(CONTRACT, /\*\*One probe sample \(2026-12-02\) and one short run in a test group \(2026-12-03\)\.\*\*[^\n]*No real group has been run/);
  // Stale claims from before the probe are gone, and a planted one would be caught.
  const stale = ['真实 Sonar 上一次都没有跑过', '搜索打开时 `clo mode live` 一律拒绝', '搜索打开时还不能 live', 'The probe has never run'];
  assert.throws(() => assertGone(`${CONTRACT}\nThe probe has never run with --approve.`, stale, 'planted'), /still says/);
  for (const name of [...PUBLIC_DOCS, 'CLAUDE.md']) assertGone(read(name), stale, name);
  const ran = ['搜索已启用', '搜索已上线', '在真实 Sonar 上跑过', 'search is live', 'ran against real Sonar', 'search ran for real'];
  assert.throws(() => assertGone(`${CONTRACT}\nsearch is live.`, ran, 'planted'), /still says/);
  for (const name of PUBLIC_DOCS) assertGone(read(name), ran, name);
  assertGone(CLAUDE, ran, 'CLAUDE.md');
});

test('the console and the notice draft are described as not run on real QQ, the probe as one sample, and the stale "not written" text is gone', () => {
  const DECISIONS = DECISIONS_TEXT();
  const CONTRACT = read('docs/search-contract.md');
  const notice = read('persona/group-notice.zh.md');
  // What the console and the probe are now.
  const searchSection = sectionOf(README, '### 联网搜索', '### 在线条件和重启');
  assert.ok(searchSection.length > 0, 'positive control: README has the search section');
  for (const item of ['**只在一个测试群里试过。**', '真实群也没有跑过', '一次样本', 'clo.ps1 search enable --confirm --qq-platform-notified', 'group set 测试群 --search on', 'search disable', '`search_key_limit`', '拦不住人名或私事', '第三次（2026-12-02）跑通，实际 $0.00715', '再跑要你先同意金额。']) {
    assert.ok(searchSection.includes(item), `README search section has ${item}`);
  }
  assert.match(README, /\| OpenRouter、Perplexity（打开搜索时） \| 检索词和一句固定的说明 \|/, 'a data-retention row for the new recipients');
  assert.match(README, /\| 搜索在本机留下的（打开搜索时） \|[^\n]*没有扫过真实运行留下的文件 \|/, 'and for what stays on this machine');
  assert.match(DEPLOYMENT, /\| 联网搜索 \| OpenClaw 上没有搜索 \| \*\*只在一个测试群里试过一次[^\n]*真实群未做[^\n]*一次样本/);
  // The notice: the search item per group, who receives the terms, and what the program cannot hold back.
  assert.match(notice, /- \*\*联网搜索（这个群现在：<开\/关>）：\*\*/);
  assert.match(notice, /经 OpenRouter 发给 Perplexity/);
  assert.match(notice, /拦不住人名或私事被写进检索词/);
  assert.match(notice, /@ 它和回复它的消息也会先这样发给判定模型一次/);
  assert.match(notice, /只在一个测试群里试过几条消息，出错的情况还没有遇到过/);
  assert.match(sectionOf(DECISIONS, '## 用户定的（2026-11-17，搜索）', '## 开发时定的，用户还没有确认（2026-11-17，搜索）'), /告知草稿改过了，按 D5 要你本人看过再用/);
  const devRows = sectionOf(DECISIONS, '## 开发时定的，用户还没有确认（2026-11-17，搜索）', '## 待定（决策点 D）');
  for (const row of ['| 打开搜索（`clo search enable', '| 手改 `searchProvider` |', '| 关搜索（`clo search disable`） |', '| 每群开关（', '| `clo mode live` 的搜索检查 |', '| 付费探测工具 |']) assert.ok(devRows.includes(row), row);
  assert.match(CONTRACT, /## 8\. Turning it on, the live checks and the probe \(implemented\)/);
  assert.match(CONTRACT, /The probe ran three times with `--approve` on the user's machine; the third completed/);
  assert.match(DECISIONS, /\| 搜索在测试群（2026-12-03，own 运行时，一个测试群，一个账号，5 条消息） \|[^\n]*3 次都是 HTTP 200[^\n]*\*\*没有观察到的：\*\*[^\n]*真实群没有跑过/);
  assert.match(DECISIONS, /\| 搜索的付费探测，第三次（2026-12-02，一次样本） \|[^\n]*合计 \$0\.00715[^\n]*搜索判定不稳定[^\n]*探测不经过可洛进程和 QQ \|/);
  // The probe's worst case in the docs is the tool's own figure.
  assert.match(read('src/tools/search-probe.mjs'), /search: Object\.freeze\(\{ inputPerM: 5, outputPerM: 20, requestUsd: 0\.02 \}\)/);
  for (const [name, text] of [['README', README], ['DEPLOYMENT', DEPLOYMENT], ['contract', CONTRACT], ['DECISIONS', DECISIONS]]) {
    if (name !== 'DECISIONS') assert.ok(text.includes('$0.0619'), `${name} names the probe's worst case`);
  }
  const stale = ['搜索还没做完', '名字沿用了还没做的搜索额度', '以后由 `clo search enable` 写', '**Not written yet**', 'Live checks (console step, not written)', '还没有写，现在只能手改配置打开', 'Still to write with their steps', '**Must be `none` in this build**'];
  assert.throws(() => assertGone(`${README}\n搜索还没做完`, stale, 'planted'), /still says/);
  for (const name of PUBLIC_DOCS) assertGone(read(name), stale, name);
});

// The second search provider (2026-12-03): decided, built offline only, never sent a request; live allowed since
// 2026-12-05. The docs say so in every place that names it, and the figures in them are the code's.
test('perplexity-search is described as offline only, live allowed since 2026-12-05, never run by the bot and its probe run once; the cap decision, the probe result and the keys are recorded', async () => {
  const { SEARCH_RULES_RECORDED, SEARCH_KEY_ENVS, SEARCH_PROBE_KEY_ENV, SEARCH_CAPS, SEARCH_LOCK_KEYS, SEARCH_MAX_RESULTS } = await import('../../src/clo-plugin/lib/core/providers/searchRegistry.js');
  const probe = await import('../../src/tools/perplexity-probe.mjs');
  const PX = 'perplexity-search';
  const keyName = SEARCH_KEY_ENVS[PX];
  const probeKey = SEARCH_PROBE_KEY_ENV[PX];
  assert.deepEqual([keyName, probeKey], ['CLO_SEARCH_PERPLEXITY_API_KEY', 'CLO_TEST_PERPLEXITY_API_KEY'], 'the names the user chose');
  // What the docs say is what the code has.
  assert.equal(SEARCH_RULES_RECORDED[PX], true, 'the docs say live is allowed since 2026-12-05');
  assert.deepEqual(SEARCH_CAPS[PX], { keyReadable: false, hardCap: 'attested', billing: 'per_request', inline: false, chatKind: null }, 'the docs say no Key read and an attested cap');
  const book = JSON.parse(read('versions.lock.json')).models.priceBooks[PX];
  assert.deepEqual({ usd: book.requestUsd, unverified: book.unverified, on: book.checkedOn }, { usd: 0.005, unverified: [], on: '2026-12-03' });
  assert.equal(probe.PRICE_MICROS, 5000);
  assert.equal(probe.MAX_CALLS * probe.PRICE_MICROS, 15000, 'the $0.015 bound in the docs');
  assert.equal(SEARCH_MAX_RESULTS, 5);

  const CLAUDE = read('CLAUDE.md');
  const s4 = sectionOf(CLAUDE, '## 4. 配置与接入体验', '## 5. ');
  const s6 = sectionOf(CLAUDE, '### 默认搜索方案', '### 搜索行为');
  const s76 = sectionOf(CLAUDE, '### 7.6 记忆要求', '### 7.7 ');
  const s82 = sectionOf(CLAUDE, '### 8.2 预算', '### 8.3 ');
  for (const key of [keyName, probeKey]) assert.ok(CLAUDE.split('\n').some((l) => l.startsWith(`| \`${key}\` |`)), `section 4 lists ${key}`);
  const keyRow = CLAUDE.split('\n').find((l) => l.startsWith(`| \`${keyName}\` |`));
  for (const item of ['可以 live（用户定的，2026-12-05）', '机器人在测试群里用它跑过一次（2026-12-09，一次样本），真实群没有跑过', '探测工具跑过一次（2026-12-03，一次样本）', '`clo ack search-cap`', '别的进程拿不到它', '`CLO_SEARCH_API_KEY` 不给']) assert.ok(keyRow.includes(item), `the key row has ${item}`);
  const probeRow = CLAUDE.split('\n').find((l) => l.startsWith(`| \`${probeKey}\` |`));
  assert.ok(probeRow.includes('探测跑过一次（2026-12-03，一次样本'), 'the probe Key row says the probe ran once');
  assert.match(s4, /`openrouter-sonar` 和 `perplexity-search` 同一时间只用一个；后者可以 live（用户定的，2026-12-05），机器人在测试群里用它跑过一次（2026-12-09，一次样本，三条消息），真实群没有跑过/);
  for (const item of ['**第二个搜索接口 `perplexity-search`（可以 live，机器人在测试群里跑过一次，2026-12-09，一次样本；真实群没有跑过）：**', '“规则已记录”标记原来是 false', '用户 2026-12-05 定了可以 live', '`search_rules` 现在通过', '其他 live 检查都不变：`search_hard_cap`', '`clo search lock --provider perplexity-search --confirm-price`', '`POST https://api.perplexity.ai/search`', '只有 `query` 和 `max_results`', `\`${keyName}\``, '不经过 OpenRouter', '不调用模型', '$0.005', '从不向它发 `/key` 请求', '`search_rules`', '`clo search enable --provider <接口> --confirm`', '跑过一次（2026-12-03，一次样本，每次 `max_results` 3）', '机器人自己的请求（`max_results` 5）在测试群里发过一次（2026-12-09，一次样本）：HTTP 200，3 条结果', '核实不了', '来源行只在回答用到了资料时才加（用户定的，2026-12-03，只改 `perplexity-search`）', '`[[CLO_SRC]]`', '没写标记就不加，模型忘了写时宁可少一行来源', '标记在任何回复里都会删掉，不会发到 QQ。Sonar 不变。这一条只离线验证过，另外在测试群里见过一次真实模型写标记']) {
    assert.ok(s6.includes(item), `section 6 has ${item}`);
  }
  assert.match(s76, /搜索接口是 `perplexity-search` 时，搜索词直接发给 Perplexity，不经过 OpenRouter/);
  assert.match(s82, /\| 预付余额（Perplexity，搜索接口是 `perplexity-search` 时） \|[^\n]*余额 \$20、自动充值关闭、最低充值 \$10[^\n]*`clo ack search-cap perplexity-search`[^\n]*程序读不到余额/);
  for (const item of ['搜索花费只是本地计数，没法对账', '出错时最多可能把声明的余额花完', '只有重新 `clo ack search-cap` 才解除', '这些只离线验证过']) assert.ok(s82.includes(item), `section 8.2 has ${item}`);

  // The contract: its own section, the status row, and what binds the declaration.
  const CONTRACT = read('docs/search-contract.md');
  const s11 = CONTRACT.slice(CONTRACT.indexOf('## 11. Second provider: `perplexity-search` (built offline, run by the bot once in the test group on 2026-12-09; live allowed since 2026-12-05)'));
  assert.ok(s11.length > 2000, 'positive control: the section was found');
  assert.match(CONTRACT, /`SEARCH_RULES_RECORDED`[^\n]*for `perplexity-search` it is true since 2026-12-05/);
  assert.match(CONTRACT, /\*\*The bot sent one search request to `api\.perplexity\.ai`, in the test group on 2026-12-09 \(one sample: HTTP 200, 3 results, the source line went on\)\. The probe ran once with `--approve` \(2026-12-03, one sample, three requests with `max_results` 3, section 11\.5\)\. Live is allowed since 2026-12-05 \(the user's decision\); `clo mode live` runs its checks as usual and `search_rules` passes\. It has not run in a real group\*\*/);
  assert.doesNotMatch(CONTRACT, /has never sent a real request|has sent no request to|has still sent no real request|It has not run on QQ/, 'the old status is gone from the contract');
  assert.match('The bot has still sent no real request with this provider', /has still sent no real request/, 'positive control');
  for (const item of ['body exactly `{ query: <one string>, max_results: 5 }`', `\`${keyName}\``, `\`${probeKey}\``, `\`models.locks.${SEARCH_LOCK_KEYS[PX]}\``, 'No `/key` request', '`clo ack search-cap perplexity-search --usd <balance> --prepaid-no-reload [--confirm]`', 'can be edited by hand; only the fingerprint in `clo.db` binds it', '`search_hard_cap` takes its place', "`search_rules` passes: `SEARCH_RULES_RECORDED['perplexity-search']` is true since 2026-12-05", 'Every other check stays', 'The bot has used this provider once, in the test group on 2026-12-09 (one sample), not in a real group', '| Through the bot on QQ | Ran once, in the test group on 2026-12-09 (one sample, live allowed since 2026-12-05). A real group: not run', '**ran once** (2026-12-03, one sample', 'that version has not run', 'The bot has used this provider once, in the test group on 2026-12-09', 'it has not run in a real group', 'the keys `id` and `results` only: no usage, cost or server-time field', '`date` was on 5 of 9', 'cannot confirm it exactly', 'The bot\'s own body `{ query, max_results: 5 }` is accepted | One sample: the bot sent it once (2026-12-09, test group), HTTP 200 with 3 results', '`no_source` is rarely reached', 'So on this provider the source line goes on only when the reply used the material (section 11.7; decided by the user on 2026-12-03)', '### 11.7 The source line on this provider', 'Implemented and tested offline; a real model wrote the marker once and the source line went on (test group, 2026-12-09, one sample). Whether it does so reliably', 'this fails toward fewer source lines', '`（更新 YYYY-MM-DD）`', 'that an empty balance answers 402', 'This over-counts by $0.005', 'a fault could spend the whole balance', 'it is reported to the user as open']) {
    assert.ok(s11.includes(item), `contract section 11 has ${item}`);
  }
  // The golden the contract names exists, so "unchanged" has something behind it.
  assert.ok(existsSync(join(ROOT, 'tests/fixtures/provider-golden/sonar-search-body.json')), 'the Sonar body golden');

  // README, DEPLOYMENT, own-runtime.
  const searchSection = sectionOf(README, '### 联网搜索', '### 在线条件和重启');
  for (const item of ['**第二个搜索接口 `perplexity-search`（可以 live，机器人在测试群里跑过一次，2026-12-09，一次样本；真实群没有跑过）：**', '**可以 live（你 2026-12-05 定的）：**', '机器人自己的请求（每次 5 条）HTTP 200，回来 3 条结果', '没有 `clo ack search-cap` 的声明、或声明绑的不是 `.env` 里现在这个 Key，就拒绝', '换到这个接口仍然算一次模型变更', `\`${keyName}\``, 'clo search lock --provider perplexity-search --confirm-price', 'clo ack search-cap perplexity-search --usd <余额> --prepaid-no-reload', '**搜索花费只是本地计数，没法对账；出错时最多可能把余额花完。**', '`search_key_limit` 换成 `search_hard_cap`', '**付费探测（跑过一次，2026-12-03，一次样本）：**', '你看到的控制台余额是 $19.99', '现在的版本每次要 5 条，和机器人一样，还没有跑过', '**结果不一定相关：**', '**来源行只在回答用到了资料时才加（你 2026-12-03 定的，只改这个接口）：**', '宁可少加', `\`${probeKey}\``, '上限 $0.015', '会多算']) {
    assert.ok(searchSection.includes(item), `README search section has ${item}`);
  }
  for (const key of [keyName, probeKey]) assert.ok(README.split('\n').some((l) => l.startsWith(`| \`${key}\` |`)), `README .env table lists ${key}`);
  assert.match(README, /\| Perplexity（搜索接口是 `perplexity-search` 时；只在测试群里跑过一次） \| 只有检索词和要几条结果，直接发给 Perplexity，不经过 OpenRouter \|[^\n]*没有核实它保留多久 \|/, 'a data-retention row of its own');
  assert.match(README, /\| OpenRouter、Perplexity（打开搜索时） \| 检索词和一句固定的说明 \|/, 'positive control: the Sonar row stays');
  assert.match(DEPLOYMENT, /\| 第二个搜索接口 `perplexity-search` \| 没有 \| \*\*只在测试群里跑过一次（2026-12-09，一次样本[^\n]*\*\*，真实群未做[^\n]*付费探测[^\n]*跑过一次（2026-12-03，一次样本[^\n]*用户 2026-12-05 定了可以 live[^\n]*`search_rules` 通过，`search_hard_cap` 等检查不变/);
  assert.match(DEPLOYMENT, /\*\*Perplexity Search API 版本（`scripts\/perplexity-probe\.sh`，Windows 上 `scripts\\perplexity-probe\.ps1`）：跑过一次（2026-12-03，一次样本）。\*\*[^\n]*控制台余额显示 \$19\.99[^\n]*核实不了确切数[^\n]*现在的版本每次要 5 条，和机器人一样，还没有跑过/);
  assert.match(OWN_DOC, /- \*\*第二个搜索接口 `perplexity-search`（可以 live，可洛进程在测试群里用它跑过一次，2026-12-09，一次样本；真实群没有跑过）：\*\*/);
  // No current status line still says the bot never used it. DECISIONS keeps dated history, so it is checked by its rows below.
  const neverUsed = ['机器人没有用它发过真实请求', '机器人还没有用它发过真实请求', '可洛进程没有用它发过真实请求', '机器人还没有真实用过', '可洛进程没有向 `api.perplexity.ai` 发过请求', 'the bot has not yet sent', 'has never sent a real request'];
  assert.throws(() => assertGone(`${README}\n但机器人没有用它发过真实请求。`, neverUsed, 'planted'), /still says/, 'positive control: the old status is caught');
  for (const name of ['CLAUDE.md', 'README.md', 'DEPLOYMENT.md', 'docs/own-runtime.md', 'docs/search-contract.md', '.env.example']) assertGone(read(name), neverUsed, name);
  assert.match(OWN_DOC, /- \*\*可以 live（2026-12-05）：\*\* 这个接口打开时 `clo mode live` 照常逐项检查，`search_rules` 通过/);
  assert.match(OWN_DOC, /\| `search-perplexity\.test\.mjs` \| 新增：[^\n]*只有 mock，这个测试里可洛进程不连真实接口[^\n]*只在测试模式生效的入口把“规则已记录”注入成 false[^\n]*\| 没有 \|$/m);
  for (const f of ['scripts/perplexity-probe.sh', 'scripts/perplexity-probe.ps1', 'src/tools/perplexity-probe.mjs', 'tests/e2e-own/search-perplexity.test.mjs']) assert.ok(existsSync(join(ROOT, f)), `${f} exists, as the docs say`);

  // The notice: one paragraph per search provider, and the Sonar wording stays.
  const notice = read('persona/group-notice.zh.md');
  assert.match(notice, /- \*\*检索词发给谁（搜索接口是 `openrouter-sonar` 时）：\*\* 检索词经 OpenRouter 发给 Perplexity（模型 `perplexity\/sonar-pro`）/);
  assert.match(notice, /- \*\*检索词发给谁（搜索接口是 `perplexity-search` 时）：\*\* 检索词直接发给 Perplexity 的搜索接口，不经过 OpenRouter，Perplexity 那边不调用模型[^\n]*这个接口也只在一个测试群里试过一次（2026-12-09）/);
  assert.doesNotMatch(notice, /还没有用(这个接口|它)发过真实请求/, 'the old never-used wording is gone from the notice');
  assert.match('可洛还没有用这个接口发过真实请求', /还没有用(这个接口|它)发过真实请求/, 'positive control: the pattern catches the old wording');
  assert.match(notice, /按在用的搜索接口留一段/);
  assert.match(notice, /`perplexity-search` 这个接口 2026-12-05 起可以 live，可洛在一个测试群里用它试过一次（2026-12-09，一次样本，三条消息），真实群没有跑过/);

  // DECISIONS: the cap row is decided in the user's own words, and the status line is there.
  const section = sectionOf(DECISIONS_TEXT(), '## 用户定的（2026-12-03，直连 Anthropic 和 Perplexity）', '## 待定（决策点 D）');
  const capRow = section.split('\n').find((l) => l.startsWith('| Search API 的硬上限 |'));
  for (const item of ['**定了：关闭了自动充值的预付余额', '“预付余额现在是20，自动充值关了，最低充值金是$10。”', '余额 $20，自动充值关闭，最低充值 $10', '这是用户的陈述，程序读不到余额', '`clo ack search-cap perplexity-search --usd <余额> --prepaid-no-reload`', '打开了自动充值，这个声明就不成立了', '付费探测由用户以上限 $0.05 跑过一次（2026-12-03），之后控制台余额是 $19.99']) {
    assert.ok(capRow.includes(item), `the cap row has ${item}`);
  }
  assert.equal(capRow.includes('充值或打开自动充值之后要重新声明'), false, 'auto-reload is not a state a declaration can cover');
  assert.match(section, /\| 实现状态（2026-12-03，搜索直连） \| \*\*只离线实现，探测跑过一次；2026-12-05 起可以 live。\*\*[^\n]*机器人没有用它向 `api\.perplexity\.ai` 发过请求，也没有在 QQ 上跑过；2026-12-09 在测试群里跑过一次（一次样本/);
  // The decision of 2026-12-05, in the user's words, with the evidence the user saw and what is still missing.
  const allowed = sectionOf(DECISIONS_TEXT(), '## 用户定的（2026-12-05，perplexity-search 可以 live）', '## 待定（决策点 D）');
  assert.ok(allowed.length > 0, 'positive control: the 2026-12-05 section exists');
  for (const item of ['“perplexity-search 可以 live”', "`SEARCH_RULES_RECORDED['perplexity-search']` 改成 true", 'Search API 的付费探测跑过一次（2026-12-03，一次样本', '来源行的规则', '**没有的（2026-12-05 当时）：** 机器人自己的请求（每次要 5 条）一次也没有发过', '没有在 QQ 上跑过', '之后机器人在测试群里跑过一次（2026-12-09，一次样本', '**都不变。** `search_hard_cap`', '仍然算一次模型变更', '`--qq-platform-notified`', '都只能由用户本人做', '| `search_rules` 本身 | 留着。']) {
    assert.ok(allowed.includes(item), `the 2026-12-05 decision has ${item}`);
  }
  // The old "live refused" wording for this provider is gone everywhere; a planted copy is caught.
  const refused = ['只离线实现，机器人没有用它发过真实请求，不能 live', '这一版也不能 live，那一段是为之后准备的', '现在不能 live', '- **不能 live：**', '  - **不能 live：**', '打开时不能 live', '只离线实现，不能 live', '等用户决定之后再改', '`clo mode live` refuses while it is the search provider', 'cannot go live in this build', "`SEARCH_RULES_RECORDED['perplexity-search']` is false", 'cannot be in this build: live is refused'];
  assert.throws(() => assertGone(`${README}\n  - **不能 live：** 这个接口打开时拒绝。`, refused, 'planted'), /still says/, 'positive control: the old wording is caught');
  // DECISIONS.md keeps its history (the 2026-12-05 row quotes the old rule); its status row is pinned above.
  for (const name of [...PUBLIC_DOCS.filter((n) => n !== 'DECISIONS.md'), 'persona/group-notice.zh.md', '.env.example']) assertGone(read(name), refused, name);
  assertGone(CLAUDE.replace('这个接口的“规则已记录”标记原来是 false，它打开时 `clo mode live` 拒绝（`search_rules`）；', ''), refused, 'CLAUDE.md');
  // The source-line question is decided (2026-12-03): its own row, in the user's words; the open item points to it.
  const srcRow = section.split('\n').find((l) => l.startsWith('| 来源行（`perplexity-search`） |'));
  assert.ok(srcRow, 'positive control: the decided row is there');
  for (const item of ['**定了（2026-12-03）。**', '用户的话：改成“回答用到了资料才加来源行”，只改 perplexity-search', '`[[CLO_SRC]]`', '没有标记就不加', '模型忘了写标记时就没有来源行，宁可少加', '`openrouter-sonar` 不变', '**只离线验证过**', '真实模型会不会按说明写标记没有看过']) {
    assert.ok(srcRow.includes(item), `the source-line row has ${item}`);
  }
  assert.match(section, /\| 开发时定的，用户还没有确认（搜索直连） \|[^\n]*⑥[^\n]*这一点用户已经定了，见本节“来源行（`perplexity-search`）”一行/);
  const openSrc = ['**这一点待用户决定**', '来源行照样会加，这一点还没定', 'so it is recorded as open in `DECISIONS.md`', '这一点还没定（`DECISIONS.md`）'];
  assert.throws(() => assertGone(`${section}\n改成“回复用了资料才加来源行”要改行为，**这一点待用户决定**`, openSrc, 'planted'), /still says/, 'positive control: the open wording is caught');
  for (const [name, text] of [['DECISIONS', section], ['CLAUDE.md', CLAUDE], ['README', README], ['contract', CONTRACT]]) assertGone(text, openSrc, name);
  // The probe result: one sample, in the platform facts, with the balance the user read and what it cannot confirm.
  const facts = sectionOf(DECISIONS_TEXT(), '## 平台实测得到的事实', '## 根据实测对计划的修正');
  assert.match(facts, /\| Perplexity Search API 付费探测（2026-12-03，用户的测试机，一次样本） \|[^\n]*3 次都是 HTTP 200，各 3 条结果[^\n]*只有 `id` 和 `results` 两个键[^\n]*\$19\.99[^\n]*不能确认就是这个数[^\n]*\*\*没有观察到的：\*\*[^\n]*当时没有经过可洛进程，也没有在 QQ 上跑过/);
  assert.match(section, /\| 开发时定的，用户还没有确认（搜索直连） \|[^\n]*`clo search disable` 没有改/);
  const undecided = ['| Search API 的硬上限 | **没有定。**', '现在还没有代码读它', '这要改代码，还没有改', '下面是用户的决定，都还没有实现或实测'];
  assert.throws(() => assertGone(`${section}\n| Search API 的硬上限 | **没有定。** |`, undecided, 'planted'), /still says/, 'positive control: the old row is caught');
  assertGone(section, undecided, 'DECISIONS');

  // Nothing says it ran, went live or was verified. Positive control: a planted claim is caught.
  // The probe ran once; the bot's provider did not. Claims about the bot's provider stay forbidden, and so does a probe
  // "not run" now that it has.
  const ran = ['在真实 Perplexity 上跑过', '`perplexity-search` 已上线', '`perplexity-search` 在 QQ 上跑过', 'ran against real Perplexity', '`perplexity-search` is live', '**built and not run**', '付费探测（写好了，没有跑过）', '探测还没有跑过', '没有向 `api.perplexity.ai` 发过任何请求'];
  assert.throws(() => assertGone(`${README}\n\`perplexity-search\` 已上线。`, ran, 'README with a planted claim'), /still says/);
  for (const name of [...PUBLIC_DOCS, 'CLAUDE.md', 'persona/group-notice.zh.md', '.env.example']) assertGone(read(name), ran, name);
});

// US-region pricing on Anthropic (the user's decision of 2026-12-03): priced at x1.1 and otherwise normal. The docs say
// what the code does, and the old "pauses on US" wording is gone.
test('the docs say US-only inference is priced at 1.1x without a pause, as cost.js does, and an unknown geo or fast mode still pauses', async () => {
  const { computeMicros } = await import('../../src/clo-plugin/lib/core/providers/cost.js');
  const price = { inputPerM: 4, outputPerM: 20 };
  const usage = (over) => ({ input: 1000, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0, geo: 'global', speed: 'standard', ...over });
  assert.deepEqual(computeMicros(usage({ geo: 'us' }), price), { micros: 4400, source: 'computed', flags: [], notes: ['geo_us'] }, 'accepted: no flag, so nothing pauses');
  assert.deepEqual(computeMicros(usage({ geo: null }), price).flags, ['geo_unknown'], 'positive control: an unreadable geo is still flagged');
  assert.deepEqual(computeMicros(usage({ speed: 'fast' }), price).flags, ['speed_fast'], 'positive control: fast mode is still flagged');

  const CLAUDE = read('CLAUDE.md');
  const s6 = sectionOf(CLAUDE, '## 6. 模型接口与联网搜索', '### 默认搜索方案');
  assert.match(s6, /响应明确写着走美国区（`usage\.inference_geo` 正好是 `us`）时按 1\.1 倍结算，算正常，不告警也不暂停/);
  assert.match(s6, /Anthropic 上的预留也按 1\.1 倍算/);
  assert.match(s6, /这一项读不到或是别的值，或者不是标准速度（快速模式、读不到）时，按更贵的价格结算，告警并暂停付费（`anthropic_price_unexpected`）/);
  assert.match(s6, /美国区这条只在离线测试里验证过，真实响应里没有见过 `us`/);
  assert.match(CONTRACT_DOC, /\| \| exactly `'us'` \| ×1\.1, note `geo_us`, no flag: accepted \(the user's decision of 2026-12-03\) \|/);
  assert.match(CONTRACT_DOC, /`us` with fast mode pauses on `speed_fast` alone/);
  assert.match(CONTRACT_DOC, /multiplies the reply, decision and search-decision holds by `GEO_US_MULTIPLIER`/);
  assert.match(README, /响应明确写着走美国区时按 1\.1 倍结算，算正常，不告警也不暂停/);
  const row = sectionOf(DECISIONS_TEXT(), '## 用户定的（2026-12-03，直连 Anthropic 和 Perplexity）', '## 待定（决策点 D）').split('\n').find((l) => l.startsWith('| 美国区价格 |'));
  assert.match(row, /\*\*可以接受。\*\*.*代码已改（2026-12-03），只有离线测试.*预留也乘 1\.1.*这一点要用户确认/);
  const stale = ["| | `'us'` | ×1.1, flag `geo_us` |", '响应显示走了美国区或快速模式，或者这两项读不到时', '响应显示走了美国区（价格 1.1 倍）或快速模式', '价格不在预期（美国区、快速模式，或者这两项读不到）'];
  assert.throws(() => assertGone(`${CLAUDE}\n响应显示走了美国区或快速模式，或者这两项读不到时，按更贵的价格结算，告警并暂停付费。`, stale, 'planted'), /still says/, 'positive control: the old wording is caught');
  for (const name of [...PUBLIC_DOCS, 'CLAUDE.md']) assertGone(read(name), stale, name);
});

// The server version (the user's decisions of 2026-12-03 and, for the layout, of 2026-12-15). What ran on a real
// server once was layout 1 (one directory per version); the code now is layout 2 (program, configuration and state
// apart), which was installed on a real server once and upgraded there twice (2026-12-17). The docs say both, name the steps the user runs, and carry the unit's figures
// from the code.
test('the server version: layout 1 and layout 2 each ran once in the test group, with the user steps and the exit codes the unit holds', () => {
  const DECISIONS = DECISIONS_TEXT();
  const LAYOUT = read('docs/server-layout.md');
  assert.equal(UNIT_NAME, 'clo-qq.service');
  const short = UNIT_NAME.replace(/\.service$/, '');
  const section = sectionOf(README, '#### 在 Linux 服务器上运行（服务器版；新布局在测试群里跑过一次）', '### 2. 填 `.env`');
  assert.ok(section.length > 0, 'positive control: README has the server section');
  for (const item of ['**这一节写的是新布局。新布局在真实服务器上装过一次（2026-12-17，一次样本，只在测试群里）：用 `v1.0.0-rc3` 的安装脚本安装、`clo move` 导入、装成用户服务、live、连上 QQ，`clo doctor` 全部通过（文件核对两项也通过）；新布局下的 `clo upgrade` 在真实服务器上跑过两次（2026-12-17，`v1.0.0-rc3` 升到 `v1.0.0-rc4`，再升到 `v1.0.0`，各一次样本），`--rollback` 和 `clo uninstall` 还没有在真实服务器上跑过，见 `DECISIONS.md` 的“新布局第一次在真实服务器上运行（2026-12-17，`v1.0.0-rc3`）”。**', '**旧布局在真实服务器上跑过一次（2026-12-15，一次样本，只在测试群里）。**', '**这些都不算新布局的验证**',
    '`~/.local/share/clo-qq/`', '`~/.config/clo-qq/`', '`~/.local/state/clo-qq/`', '`~/.local/bin/clo`', '**不跟 `XDG_DATA_HOME`、`XDG_CONFIG_HOME`、`XDG_STATE_HOME` 走。**', '**只有 `current` 指的那个版本能运行。**',
    'npm ci --omit=dev --ignore-scripts', 'sudo loginctl enable-linger', `journalctl --user -u ${short}`, `systemctl --user stop ${short}`, `systemctl --user reset-failed ${short}`, 'clo install --move', 'clo ack terminal', 'clo uninstall']) {
    assert.ok(section.includes(item), `README server section has ${item}`);
  }
  assert.match(README.slice(0, 4000), /\*\*服务器版（旧布局和新布局各在测试群里跑过一次）：\*\*[^\n]*\*\*真实群没有跑过\*\*[^\n]*\*\*新布局的第一个发布是预发布 `v1\.0\.0-rc3`（2026-12-16）；新布局在真实服务器上装过一次（2026-12-17，一次样本，只在测试群里）：[^\n]*新布局下的 `clo upgrade` 在真实服务器上跑过两次（2026-12-17，`v1.0.0-rc3` 升到 `v1.0.0-rc4`，再升到 `v1.0.0`，各一次样本），`--rollback` 和 `clo uninstall` 还没有在真实服务器上跑过。\*\*/, 'the status part says it too');
  const server = sectionOf(DEPLOYMENT, '## 服务器版（旧布局和新布局各在测试群里跑过一次）', '## 测试结果');
  assert.ok(server.includes('npm ci --omit=dev --ignore-scripts') && server.includes('sudo loginctl enable-linger'));
  assert.ok(server.includes('**现在的代码是新布局。第一个用它的发布是预发布 `v1.0.0-rc3`（2026-12-16）；新布局在真实服务器上装过一次（2026-12-17，一次样本，只在测试群里）：用 `v1.0.0-rc3` 的安装脚本安装、`clo move` 导入、装成用户服务、live、连上 QQ，`clo doctor` 全部通过（文件核对两项也通过）；新布局下的 `clo upgrade` 在真实服务器上跑过两次（2026-12-17，`v1.0.0-rc3` 升到 `v1.0.0-rc4`，再升到 `v1.0.0`，各一次样本），`--rollback` 和 `clo uninstall` 还没有在真实服务器上跑过。**') && server.includes('**这些都不算新布局的验证。**'));
  // clo install refuses root, and the unit pins the Node path it ran under: both are in the user steps.
  for (const [name, text] of [['README', section], ['DEPLOYMENT', server]]) {
    assert.ok(text.includes('普通用户') && text.includes('不是 root'), `${name}: the steps say to use a non-root user`);
    assert.match(text, /Node 换了位置[^\n]*重新运行 `clo install`/, `${name}: a moved Node needs clo install again`);
  }
  assert.match(DEPLOYMENT, /\| 服务器版（[^|]*） \| 不适用 \| \*\*旧布局在测试群里跑过一次\*\*（2026-12-15，一次样本[^\n]*\*\*现在的代码是新布局（[^\n]*新布局在真实服务器上装过一次（2026-12-17，一次样本，只在测试群里）：[^\n]*新布局下的 `clo upgrade` 在真实服务器上跑过两次（2026-12-17，`v1.0.0-rc3` 升到 `v1.0.0-rc4`，再升到 `v1.0.0`，各一次样本），`--rollback` 和 `clo uninstall` 还没有在真实服务器上跑过，见 `DECISIONS\.md` 的“新布局第一次在真实服务器上运行（2026-12-17，`v1\.0\.0-rc3`）”。\*\*/);
  // The roadmap: a release built from this, the move on the owner's server, then one upgrade and one rollback.
  const road = sectionOf(DEPLOYMENT, '## 接下来（路线）', '## 还没解决，要部署者决定');
  const steps = ['1. **从这份代码出一个发布。**', '2. **在你的服务器上从旧布局搬过来。**', '3. **在新布局里做一次升级和一次回滚。**'];
  for (const s of steps) assert.ok(road.includes(s), `the roadmap has ${s}`);
  assert.deepEqual(steps.map((s) => road.indexOf(s)).toSorted((x, y) => x - y), steps.map((s) => road.indexOf(s)), 'in that order');
  assert.ok(road.includes('**接下来的真实步骤（新布局，按顺序）：**') && road.includes('开发代理不推标签'));
  // The first real run is written down once, with who saw what, and it is not called acceptance.
  const firstRun = sectionOf(DECISIONS, '## 服务器版第一次真实运行（2026-12-15）', '## 已废弃的结论');
  for (const item of ['一次样本，只在测试群里', '**这不是真实 QQ 验收，也不算部署完成**', '已观察', '用户说的', '`v1.0.0-rc1`', '12.15', '“没太大问题”里的小问题是什么，用户没有说', '“应该是没有”', '**没有做的：**', '`clo upgrade` 和 `--rollback`']) assert.ok(firstRun.includes(item), `the first real run has ${item}`);
  // DECISIONS: the user's section, and the developer's choices apart from it.
  const decided = sectionOf(DECISIONS, '## 用户定的（2026-12-03，服务器版）', '## 开发时定的，用户还没有确认（2026-12-03，服务器版）');
  for (const item of ['Debian 12', '`systemctl --user`', 'enable-linger', '`>=24.22.1 <25`', '只支持 own 运行时', '用户自己装', '先把要删的清单给用户看', '先给当前版本打标签']) assert.ok(decided.includes(item), `the decision has ${item}`);
  const chosen = sectionOf(DECISIONS, '## 开发时定的，用户还没有确认（2026-12-03，服务器版）', '## 待定（决策点 D）');
  assert.ok(chosen.includes('没有在真实服务器上跑过') && chosen.includes('**跑过一次（2026-12-04，一次样本）**'), 'status of the server version and of probe plan 2');
  assert.ok(!chosen.includes('**只离线做好，没有运行。**'), 'probe plan 2 is no longer described as not run');
  // The layout decision of 2026-12-15: the owner's rows are as recorded, and the development section says what was
  // built, that it is offline only, and where the code settled something the design did not have.
  const owner = sectionOf(DECISIONS, '## 用户定的（2026-12-15，服务器版的新布局）', '## 开发时定的，用户还没有确认（2026-12-15，服务器版的新布局）');
  for (const item of ['按第一个方案做，先写详细设计', '`~/.local/share/clo-qq`', '`~/.config/clo-qq`', '`~/.local/state/clo-qq`', '用现有的 `clo move`', '整块删掉', '**写这一节时只有设计，没有实现，也没有测试。**',
    '**2026-12-16 补记：**', '**只做了离线测试，安装步骤另外在 CI 的容器里跑过；没有在任何真实服务器上跑过，也还没有用新布局的发布。**']) assert.ok(owner.includes(item), `the owner's layout section has ${item}`);
  const built = sectionOf(DECISIONS, '## 开发时定的，用户还没有确认（2026-12-15，服务器版的新布局）', '## 待定（决策点 D）');
  for (const item of ['**用户还没有逐条确认**', '| **实现时定下来的（2026-12-16）** |', '| 安装标记坏了 |', '| 第一次 `clo apply` 之前的 `versions.lock.json` |', '| 安装脚本：程序目录先建 |', '| 升级：检查期间配置被改就停 |', '| 升级：模式写下之后的撤回 |',
    '| 升级：已经在的版本目录对不上清单 |', '| 升级：`upgrade finish` 要锁的口令 |', '| 搬迁：新布局里的导入记录 |', '| 已知的小缺口 |',
    '| 状态 | **2026-12-16：上面各行都已经实现，只做了离线测试；', '没有在任何真实服务器上跑过，没有用新布局的发布。**', '不算新布局的验证', '**没有验证的：**']) assert.ok(built.includes(item), `the development layout section has ${item}`);
  assertGone(built, ['都还没有实现。\n'], 'the development layout section');
  // The layout 1 sections are marked where they are, and keep their history.
  for (const head of ['## 开发时定的，用户还没有确认（2026-12-03，服务器版）', '## 开发时定的，用户还没有确认（2026-12-09，`clo move`）', '## 开发时定的，用户还没有确认（2026-12-11，发布流程和安装脚本）', '## 用户定的（2026-12-11，`clo upgrade`）', '## 开发时定的，用户还没有确认（2026-12-11，`clo upgrade`）']) {
    const at = DECISIONS.indexOf(head);
    assert.ok(at > 0, head);
    assert.match(DECISIONS.slice(at, at + 1600), /\*\*2026-12-16 补记[：（]/, `${head} carries the 2026-12-16 note`);
  }
  assert.ok(DECISIONS.includes('**2026-12-16 补记：这一节大部分已经被新布局取代，留作记录，没有删。**') && DECISIONS.includes('| 新旧目录并排 | 新版本解到旧目录旁边的新目录'), 'the layout 1 upgrade rows are kept as history');
  // The no-restart codes in the contract are the unit's, in both golden units.
  assert.deepEqual([...NO_RESTART_EXITS], [2, 3, 4, 78, 79]);
  for (const golden of ['tests/fixtures/server/clo-qq.service', 'tests/fixtures/server/clo-qq.xdg.service']) {
    assert.ok(read(golden).includes(`RestartPreventExitStatus=${NO_RESTART_EXITS.join(' ')}\n`), `positive control: ${golden} holds them`);
    assert.ok(LAYOUT.includes(`\`${golden}\``), `the contract names ${golden}`);
  }
  assert.ok(LAYOUT.includes(`RestartPreventExitStatus=${NO_RESTART_EXITS.join(' ')}`) && LAYOUT.includes(`No-restart codes: \`${NO_RESTART_EXITS.join(' ')}\``));
  const noRows = LAYOUT.split('\n').filter((l) => /^\| \d+ \|.*\| \*\*no\*\* \|$/.test(l)).map((l) => Number(l.split('|')[1]));
  assert.deepEqual(noRows, [...NO_RESTART_EXITS], 'the exit-code table marks exactly those codes as not restarted');
  assert.ok(chosen.includes(`2（配置）、3（拒绝启动，包括 \`lease_lost\`）、4（QQ 关闭码 4914、4915）、78（启动前确定的拒绝）、79`));
  // The contract: where things are is the code's, and the status of layout 2 is stated at the top and at the end.
  const dirs = xdgDirsOf('~');
  for (const d of [dirs.base, dirs.configDir, dirs.stateDir]) assert.ok(LAYOUT.includes(`${d.replaceAll('\\', '/')}/`), `the contract's tree has ${d}`);
  assert.ok(LAYOUT.includes(`marker, exactly ${BASE_MARKER_TEXT.trimEnd()} and a newline`) && LAYOUT.includes(`  ${BASE_MARKER}  `), 'the marker is the code\'s');
  for (const item of ['Status: **this document describes server layout 2 (program, configuration and state apart, a `current` link), which was installed on a real server once and went live there (2026-12-17, one sample, test group only)', '`clo upgrade` of layout 2 was run twice on a real server (2026-12-17, `v1.0.0-rc3` to `v1.0.0-rc4`, then to `v1.0.0`, one sample each, test group only;', 'its `--rollback` and `clo uninstall` have run on no real server.**',
    '**That round does not count as verification of layout 2**', '**`XDG_DATA_HOME`, `XDG_CONFIG_HOME` and `XDG_STATE_HOME` are never read to locate anything.**', '**A release that `current` does not point to refuses every command**', '`mayRunWhenNotCurrent`',
    '**null in the xdg layout**', '- **Layout 2 was installed on a real server once and went live there** (2026-12-17, `v1.0.0-rc3`, test group only)', '**The layout 1 round of 2026-12-15 does not carry over.**', '**Coming from a layout 1 directory**']) assert.ok(LAYOUT.includes(item), `the contract has ${item}`);
  // The design file is only a pointer now, and nothing names it as the contract.
  const pointer = read('docs/xdg-layout-design.md');
  assert.ok(pointer.split('\n').length < 20 && pointer.includes('**The contract is [server-layout.md](server-layout.md)**') && pointer.includes('offline-tested only') && pointer.includes('layout 2 was installed on a real server once and went live there (2026-12-17'), 'the design file is a short pointer');
  for (const f of ['server/install.sh', 'src/cli/upgrade.mjs', 'src/cli/move.mjs', 'src/clo-plugin/lib/core/config.js', 'tests/smoke/server-release-smoke.sh']) assertGone(read(f), ['xdg-layout-design'], f);
  // Nothing claims it ran on a server. Positive control: a planted claim is caught.
  const ran = ['已完成部署', '已在服务器上运行', '在真实服务器上跑通', '服务器版已上线', 'ran on a real server', 'tested on Debian'];
  assert.throws(() => assertGone(`${LAYOUT}\nIt ran on a real server.`, ran, 'planted'), /still says/);
  for (const name of [...PUBLIC_DOCS, 'docs/xdg-layout-design.md']) assertGone(read(name), ran, name);
  // CLAUDE.md names the phrase only to forbid it.
  assertGone(read('CLAUDE.md'), ran.slice(1), 'CLAUDE.md');
});

// Publishing the server version to GitHub Releases (the user's decision of 2026-12-11). The docs give the install flow
// of layout 2 with the asset names the tool writes, say what the checksum does not show, and say that the two
// published pre-releases hold layout 1 and that no release of layout 2 exists.
test('the release pipeline ran twice for layout 1 pre-releases and once for layout 2 (v1.0.0-rc3); the install flow in the README is layout 2\'s', () => {
  const DECISIONS = DECISIONS_TEXT();
  const LAYOUT = read('docs/server-layout.md');
  const section = sectionOf(README, '#### 在 Linux 服务器上运行（服务器版；新布局在测试群里跑过一次）', '### 2. 填 `.env`');
  const flow = sectionOf(README, '##### 从 GitHub Release 安装（最新的是正式发布 `v1.0.0`）', '##### 详细步骤（也是自己打包的办法）');
  assert.ok(flow.length > 0 && section.includes(flow), 'positive control: the install flow is inside the server section');
  // The asset names are the tool's, under the latest-download address of this repository.
  assert.equal(ASSET_TARBALL, 'clo-server.tar.gz');
  assert.equal(ASSET_INSTALLER, 'clo-server-install.sh');
  const base = 'https://github.com/BitterOrange/clo-qq/releases/latest/download/';
  assert.ok(VERSION_RE.test('v1.0.0-rc1') && isPrerelease('v1.0.0-rc1') && !isPrerelease('v1.0.0'), 'the tag the flow names is a pre-release by the tool');
  for (const asset of [ASSET_INSTALLER, ASSET_TARBALL, `${ASSET_TARBALL}.sha256`]) {
    assert.ok(flow.includes(`curl -fsSLO ${base}${asset}\n`), `README downloads ${asset} by its fixed name`);
    assert.ok(LAYOUT.includes(`| \`${asset}\` |`), `the contract lists ${asset}`);
  }
  // Every command of the flow stands alone in a bash block; none pipes a download into a shell.
  const blocks = [...flow.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1].trim());
  assert.ok(blocks.length >= 22, 'positive control: the flow has its commands in bash blocks');
  // The two published pre-releases hold layout 1: no block of this flow downloads one of them, since their installer
  // builds another layout than the steps describe. Positive control: the old block is recognised.
  const oldBlock = (b) => /releases\/download\/v1\.0\.0-rc[12]\//.test(b);
  assert.ok(oldBlock('curl -fsSLO https://github.com/BitterOrange/clo-qq/releases/download/v1.0.0-rc1/clo-server-install.sh'), 'positive control');
  assert.deepEqual(blocks.filter(oldBlock), [], 'no block installs a layout 1 pre-release');
  // No block needs editing before it runs: a <placeholder> would be read by bash as a redirection. The linger line is
  // the one exception, and the text next to it says to replace the name.
  assert.deepEqual(blocks.filter((b) => /<[^>]*>/.test(b)), ['sudo loginctl enable-linger <用户>']);
  // The Node the flow installs is the locked Linux version, and the flow says this route was not tried on a server.
  assert.equal(JSON.parse(read('versions.lock.json')).nodeLinuxX64.version, '24.22.2');
  assert.ok(flow.includes('**这条路没有在真实服务器上试过**') && flow.includes('Debian 12 自带的 `nodejs` 包是 18.x'));
  for (const b of blocks) assert.ok(!b.includes('\n'), `one command per block: ${b}`);
  for (const cmd of ['command -v curl tar sha256sum', 'curl -fsSLO https://nodejs.org/dist/v24.22.2/node-v24.22.2-linux-x64.tar.gz', 'curl -fsSLO https://nodejs.org/dist/v24.22.2/SHASUMS256.txt', 'sha256sum -c --ignore-missing SHASUMS256.txt', 'tar -xzf node-v24.22.2-linux-x64.tar.gz -C ~/opt',
    'export PATH="$HOME/opt/node-v24.22.2-linux-x64/bin:$PATH"', 'node --version', 'less clo-server-install.sh', 'bash clo-server-install.sh', `sha256sum -c ${ASSET_TARBALL}.sha256`, `bash clo-server-install.sh --file ${ASSET_TARBALL}`, 'command -v clo',
    'cp -n ~/.local/share/clo-qq/current/.env.example ~/.config/clo-qq/.env && chmod 600 ~/.config/clo-qq/.env', 'cp -n ~/.local/share/clo-qq/current/config.example.json ~/.config/clo-qq/config.json && chmod 600 ~/.config/clo-qq/config.json',
    'clo apply', 'clo doctor', 'clo install --start', 'sudo loginctl enable-linger <用户>', 'clo status']) {
    assert.ok(blocks.includes(cmd), `the flow has ${cmd}`);
  }
  // The two copy commands are the installer's own closing lines.
  const installer = read('server/install.sh');
  for (const cmd of blocks.filter((b) => b.startsWith('cp -n '))) assert.ok(installer.includes(cmd), `the installer prints the same command: ${cmd}`);
  // The layout 1 commands are gone from the flow: nothing is unpacked into the current directory any more.
  const layout1 = ['cd clo-server-v*/', 'cp -n .env.example .env && chmod 600 .env', 'bin/clo apply', 'bin/clo install --start', `tar -xzf ${ASSET_TARBALL}`];
  assert.throws(() => assertGone(`${flow}\n\`\`\`bash\ncd clo-server-v*/\n\`\`\``, layout1, 'planted'), /still says/, 'positive control');
  assertGone(flow, layout1, 'the README install flow');
  const piped = /(curl|wget)[^\n]*\|\s*(sudo\s+)?(ba)?sh\b/;
  assert.match('curl -fsSL https://example.com/x.sh | bash', piped, 'positive control: the pattern sees a piped install');
  for (const [name, text] of [['README', README], ['DEPLOYMENT', DEPLOYMENT], ['DECISIONS', DECISIONS], ['server-layout', LAYOUT]]) assert.doesNotMatch(text, piped, `${name} never pipes a download into a shell`);
  // What is and is not claimed.
  for (const item of ['**现在有一个正式发布和四个预发布。** `v1.0.0`（2026-12-17）是第一个正式发布，程序和 `v1.0.0-rc4` 相同', '`v1.0.0-rc3`（2026-12-16）是第一个新布局的发布，在用户的服务器上装过一次（2026-12-17，一次样本）', '`v1.0.0-rc1` 和 `v1.0.0-rc2`（都是 2026-12-15，程序代码相同）是旧布局', '返回 404', '**两种发布，地址不一样**（用户定的，2026-12-11）', '第一个标签是 `v1.0.0-rc1`，由仓库所有者推送', '**在第一个正式发布出来之前，它一直返回 404，有了预发布也一样。**', '2026-12-15 对着 `v1.0.0-rc1` 看过一次',
    '把下面地址里的 `latest/download` 换成 `download/<标签>`', 'curl -fsSLO https://github.com/BitterOrange/clo-qq/releases/download/v1.0.0/clo-server-install.sh', '**它装的是它自己那一版。**', '`--latest` 装最新的正式发布', '`v1.0.0-rc.1`、`v1.0.0-beta`、`v1.0` 这些都不接受', '`gh release create --prerelease`', '`>=24.22.1 <25`', '**不说明是谁构建的**', '没有签名', '**CI 通过只是离线的。**', '不是真实 QQ 验收', '**升级不是自动的。**', '不要把这些值贴到聊天里，也不要写进命令行',
    '已经装过（`~/.local/share/clo-qq/current` 存在）就拒绝', '`--unpack-only --dir <上级目录>` 只解开一个版本目录', '**新布局：** 离线测试和 CI 的容器检查，加上在真实服务器上装过一次（2026-12-17，见下面）。', '**没有做过的：** 新布局下的 `clo upgrade`、`--rollback`、`--prune` 和 `clo uninstall`。']) {
    assert.ok(flow.includes(item), `the flow says ${item}`);
  }
  assert.match(README.slice(0, 4000), /\*\*服务器版（旧布局和新布局各在测试群里跑过一次）：\*\*[^\n]*`v1\.0\.0-rc3`（第一个新布局的发布），[^\n]*`v1\.0\.0-rc4`[^\n]*\*\*现在有四个预发布和一个正式发布\*\*/, 'the status part says which pre-releases exist, and which layout they hold');
  const published = ['已经发布', '已发布到', '第一个发布已经', 'the first release was', 'releases so far'];
  assert.throws(() => assertGone(`${flow}\n第一个发布已经可以下载。`, published, 'planted'), /still says/, 'positive control');
  for (const [name, text] of [['README', section], ['server-layout', LAYOUT]]) assertGone(text, published, name);
  // The installer's exit codes are the same in its header, the contract and the README.
  const codes = [...installer.matchAll(/^#   (\d)  /gm)].map((m) => Number(m[1]));
  assert.deepEqual(codes, [0, 1, 2, 3, 4, 5], 'positive control: the header lists the exit codes');
  for (const c of codes) assert.ok(LAYOUT.includes(`\`${c}\` `), `the contract names exit ${c}`);
  assert.ok(flow.includes('退出码：0 做完，1 拒绝（在下载或解开之前），或者解开之后安装标记、`current`、`clo` 的链接建不成，2 用法不对，3 下载失败，4 核对没通过，5 `npm ci` 失败或 `node_modules` 的清单写不成。1、3、4、5 都恢复到安装前'));
  // The installer's two forms in the contract are the script's own usage lines, and both are said to be offline only.
  for (const usage of ['bash clo-server-install.sh [--version vX.Y.Z[-rcN] | --latest] [--repo <owner/name>]', 'bash clo-server-install.sh --file <tarball> [--sha256-file <file>]']) {
    assert.ok(installer.includes(`#   ${usage}\n`), `positive control: the installer's header has ${usage}`);
    assert.ok(LAYOUT.includes(`${usage}\n`), `the contract has ${usage}`);
  }
  for (const item of ['**Both are layout 2\'s. The installer was used on a real server once (2026-12-17, `v1.0.0-rc3`, one sample; which form, and the script\'s own output, are not recorded); beyond that both forms are offline-tested only**', '`--dir` without `--unpack-only` is wrong usage (exit 2)', '**already installed: upgrading is `clo upgrade`**', '**Unpack only ends here**', 'A container is not a server']) assert.ok(LAYOUT.includes(item), `the contract has ${item}`);
  assert.ok(installer.includes('# Layout 2 was installed on a real server once (2026-12-17, v1.0.0-rc3, one sample, test group only); beyond that\n# this script has offline tests and a container check of the install.'), 'the installer\'s header says the same');
  // The version pattern in the docs is the tool's.
  const pattern = VERSION_RE.source;
  assert.ok(installer.includes(`VERSION_RE='${pattern}'`), 'positive control: the installer holds the same pattern');
  assert.ok(LAYOUT.includes(`\`${pattern}\``) && DECISIONS.includes(`\`${pattern}\``), 'the contract and DECISIONS give the pattern');
  // DECISIONS: the user's decision apart from the developer's choices, and the status of the pipeline.
  const decided = sectionOf(DECISIONS, '## 用户定的（2026-12-11，服务器版发布到 GitHub Release）', '## 用户定的（2026-12-11，版本标签和预发布）');
  for (const item of ['GitHub Release', 'GitHub Actions', 'README', '自动校验']) assert.ok(decided.includes(item), `the decision has ${item}`);
  // The tag format and the pre-release rule are the user's (2026-12-11), apart from the developer's choices that follow.
  const tags = sectionOf(DECISIONS, '## 用户定的（2026-12-11，版本标签和预发布）', '## 开发时定的，用户还没有确认（2026-12-11，发布流程和安装脚本）');
  for (const item of ['`vMAJOR.MINOR.PATCH`，比如 `v1.0.0`', '比如 `v1.0.0-rc1`', '`v1.0.0-rc.1`、`v1.0.0-beta`、`v1.0` 都拒绝', '`gh release create --prerelease`', '`v1.0.0-rc1`，由仓库所有者推送', `\`${pattern}\``, '一直返回 404', '**没有在 GitHub 上看过**', '不是用户的原话']) {
    assert.ok(tags.includes(item), `the tag decision has ${item}`);
  }
  // The old format and the old "never a prerelease" choice are gone from every doc. Positive control: a planted one is caught.
  const oldTags = ['[0-9A-Za-z.]+)?$', 'v*.*.*', '不标成预发布 |', 'never marked as a prerelease', '可以带 `-后缀`，比如', 'v1.2.3-rc.1'];
  assert.throws(() => assertGone(`${LAYOUT}\nThe release is never marked as a prerelease.`, oldTags, 'planted'), /still says/, 'positive control');
  for (const [name, text] of [['README', README], ['DEPLOYMENT', DEPLOYMENT], ['DECISIONS', DECISIONS], ['server-layout', LAYOUT], ['CLAUDE.md', read('CLAUDE.md')], ['release.yml', read('.github/workflows/release.yml')], ['install.sh', installer]]) assertGone(text, oldTags, name);
  for (const [name, text] of [['server-layout', LAYOUT], ['DEPLOYMENT', DEPLOYMENT], ['CLAUDE.md', read('CLAUDE.md')]]) assert.ok(text.includes('v1.0.0-rc1') && /pre-release|预发布/.test(text), `${name} names the pre-release tag`);
  assert.ok(LAYOUT.includes('is published with `--prerelease`') && LAYOUT.includes('`CLO_VERSION_DEFAULT`') && LAYOUT.includes('observed on 2026-12-15, once with only `v1.0.0-rc1` published and once with `v1.0.0-rc1` and `v1.0.0-rc2`'));
  const chosen = sectionOf(DECISIONS, '## 开发时定的，用户还没有确认（2026-12-11，发布流程和安装脚本）', '## 待定（决策点 D）');
  for (const item of ['**用户还没有逐条确认**', '安装脚本装自己那一版', '`CLO_VERSION_DEFAULT`', '**这两条过滤模式没有在 GitHub 上试过**', '`--prerelease` 发布出来的是不是不算“最新发布”', '拒绝 root', '没有签名', '`contents: write`', '发布流程从来没有产生过一个真实的发布', '没有推送过标签', '**服务器版仍然没有在真实服务器上跑过**',
    '**2026-12-16 补记（被新布局取代的部分）：**', '单独的 `--dir` 不再接受']) {
    assert.ok(chosen.includes(item), `the choices have ${item}`);
  }
  // The contract and DEPLOYMENT say the same about the pipeline, and CLAUDE.md lists the new files.
  assert.ok(LAYOUT.includes('**Two pre-releases have been published, both on 2026-12-15: `v1.0.0-rc1` (tests unsharded) and `v1.0.0-rc2` (tests sharded); the workflow ran once in each layout on GitHub Actions; no final release exists**'));
  assert.ok(LAYOUT.includes('Both hold the layout 1 program and its installer.') && LAYOUT.includes('The two pre-releases of that day hold the layout 1 program and installer.'), 'the contract says which layout was published');
  assert.ok(LAYOUT.includes('It is not real QQ acceptance.') && LAYOUT.includes('it does not show who built it'));
  assert.match(DEPLOYMENT, /\| 发布流程（`\.github\/workflows\/release\.yml`） \| \*\*在 GitHub Actions 上跑通过一次（2026-12-15，一次样本，已观察）：\*\*[^\n]*这两个发布都是旧布局。\*\*第三次（2026-12-16，`v1\.0\.0-rc3` 推在 `c2755cd` 上，一次样本，已观察）是第一个新布局的发布：\*\*[^\n]*\*\*它在用户的服务器上装过一次（2026-12-17）。\*\*/);
  const taskBook = read('CLAUDE.md');
  for (const item of ['server/install.sh', 'release.yml', 'tests/smoke/', 'docs/xdg-layout-design.md']) assert.ok(taskBook.includes(item), `CLAUDE.md lists ${item}`);
  for (const f of ['server/install.sh', '.github/workflows/release.yml', 'tests/smoke/server-release-smoke.sh', 'docs/xdg-layout-design.md']) assert.ok(existsSync(join(ROOT, f)), `${f} exists`);
  // The workflow header and the smoke script say what the container check covers now, and that it is not a server.
  const releaseYml = read('.github/workflows/release.yml');
  assert.ok(releaseYml.includes('made a first install (program, configuration and state apart, under a temporary home') && releaseYml.includes('It is not real QQ'), 'the workflow header describes the layout 2 smoke test');
  const smoke = read('tests/smoke/server-release-smoke.sh');
  assert.ok(smoke.includes('builds server layout 2 under the home') && smoke.includes('nothing of this layout has run on a real server'), 'the smoke script says what it covers');
  // tests.yml still says what it does not do, now about itself only.
  const testsYml = read('.github/workflows/tests.yml');
  assert.ok(testsYml.includes('This workflow\n# deploys, releases and publishes nothing') && testsYml.includes('release.yml'));
  assert.doesNotMatch(testsYml, /Nothing is\n# deployed, released or published/);
});

test('probe plan 2 is described as run once, one sample, with the bound its plan prints and what it did not measure', () => {
  const DECISIONS = DECISIONS_TEXT();
  const p2 = buildAnthropicPlan2(ROOT);
  assert.deepEqual(p2.calls.map((c) => c.id), ['search_decision', 'turn_cold', 'turn_warm']);
  assert.ok(p2.totalWorstMicros <= PLAN2_CAP_MICROS && p2.totalWorstMicros > 100000, 'positive control: above plan 1 cap, under its own');
  const bound = `$${(p2.totalWorstMicros / 1e6).toFixed(4)}`;
  const part = sectionOf(DEPLOYMENT, '**Anthropic 版本的第 2 套计划（`--plan 2`）：跑通过一次（2026-12-04，用户的测试机，一次样本）。**', '**Perplexity Search API 版本');
  assert.ok(part.length > 0, 'positive control: DEPLOYMENT has the plan 2 part');
  // The run of 2026-12-04 printed $0.269517 (history, pinned below); the plan now prints another figure, said next to it.
  assert.notEqual(p2.totalWorstMicros, 269517, 'positive control: the plan 2 bound moved on 2026-12-09');
  assert.ok(part.includes(`打印的界限 $0.269517（这是2026-12-09 改 \`persona/AGENTS.md\` 的能力一段之前的计划；改后打印 $${(p2.totalWorstMicros / 1e6).toFixed(6)}）`), 'the run keeps its bound, with the current one beside it');
  for (const item of [bound, '$0.30', '`search_decision`', '`turn_cold`', '`turn_warm`', '带搜索说明或搜索资料的回合', '近期消息是空的', '约 $0.40', '一次 OpenRouter 样本', 'captures/q5-anthropic-plan2.jsonl', '$0.269517', '$0.031379', '没有和控制台对照过', '缓存写入 4359', '缓存读 4359', '没有到 `max_tokens` 3000', '当时可洛本身没有接过真实 Anthropic', '2026-12-09 换成了 Anthropic']) {
    assert.ok(part.includes(item), `the plan 2 part has ${item}`);
  }
  // The measured facts row in DECISIONS, marked one sample.
  const row = DECISIONS.split('\n').find((l) => l.startsWith('| Anthropic 付费探测第 2 套计划（2026-12-04，用户的测试机，一次样本） |')) ?? '';
  assert.ok(row.length > 0, 'positive control: DECISIONS has the plan 2 row');
  for (const item of ['$0.269517', '$0.031379', '$0.000196', '$0.024447', '$0.006736', '控制台，显示约 $0.02，比本地少约 $0.01，原因没查清', '带搜索说明或搜索资料的回合', '没有见过 `us` 地区', '当时可洛本身仍然没有接过真实 Anthropic', '2026-12-09 换成了 Anthropic']) assert.ok(row.includes(item), `the plan 2 row has ${item}`);
  const facts = sectionOf(DECISIONS, '## 平台实测得到的事实', '\n## ');
  assert.ok(facts.includes(row), 'the plan 2 row sits in the measured facts');
  // Every status line says it ran once; none still says not run. Positive control: the old phrase would be caught.
  for (const [name, text] of [['README', README], ['own-runtime', read('docs/own-runtime.md')], ['CLAUDE', read('CLAUDE.md')]]) {
    assert.match(text, /第 2 套[^\n]*跑通过一次（2026-12-04，一次样本/, name);
    assert.doesNotMatch(text, /第 2 套[^\n]*只离线做好，没有运行/, name);
  }
  assert.match('第 2 套计划只离线做好，没有运行。', /第 2 套[^\n]*只离线做好，没有运行/, 'positive control: the old phrase would be caught');
  assert.match(read('CLAUDE.md'), /可洛本身在测试群里接过一次真实 Anthropic（2026-12-09，一次样本/, 'the bot itself has talked to Anthropic once, in the test group');
  const contract = read('docs/provider-contract.md');
  assert.match(contract, /Probe plan 2 \(`--plan 2`, cap \$0\.30\) ran once on 2026-12-04 \(one sample/);
  assert.ok(!contract.includes('built and tested offline, not run; cap $0.30'), 'the contract no longer says plan 2 has not run');
  assert.ok(contract.includes('says nothing about those'), 'positive control: the unmeasured part stays');
  assert.ok(!DEPLOYMENT.includes('# 没有运行。金额要你另外确认'), 'the plan 2 command comment no longer says not run');
});

test('own-runtime.md lists as unconfirmed only what probe plan 1 did not see', () => {
  const line = read('docs/own-runtime.md').split('\n').find((l) => l.startsWith('- **没有确认的：**')) ?? '';
  assert.ok(line.length > 0, 'positive control: the line is there');
  const pending = line.split('付费探测的第 1 套计划')[0];
  assert.ok(pending.includes('错误的真实形状') && pending.includes('收不收费'), 'positive control: the open items stay listed');
  assert.ok(pending.includes('`us`'), 'a US-region answer was never seen');
  for (const seen of ['Haiku 关闭思考', '地区和速度字段']) assert.ok(!pending.includes(seen), `plan 1 saw it, so it is not pending: ${seen}`);
  assert.match(line, /第 1 套计划跑通过一次（2026-12-03，一次样本）：Haiku 关闭思考加 effort low 被接受，地区和速度字段有返回/);
});

// The first real run of the bot on Anthropic and perplexity-search (2026-12-09, test group, one sample): one row in the
// measured facts, with what was seen and what was not, and the Q7 row of CLAUDE.md says it ran once, not that it is done.
test('the 2026-12-09 test-group run on Anthropic and perplexity-search is recorded as one sample, with what it did not show', () => {
  const DECISIONS = DECISIONS_TEXT();
  const facts = sectionOf(DECISIONS, '## 平台实测得到的事实', '## 根据实测对计划的修正');
  const row = facts.split('\n').find((l) => l.startsWith('| own 运行时直连 Anthropic 加 `perplexity-search`，测试群（2026-12-09')) ?? '';
  assert.ok(row.length > 0, 'positive control: the row is in the measured facts');
  for (const item of ['各一次样本', '`claude-opus-5-5`', '`claude-haiku-5-5`', '`--qq-platform-notified`', '工作区月度上限 $90', '预付余额 $19.99', '`clo mode live` 全部检查通过',
    '**3 条消息都完成并发出**', '没有 `uncertain` 的发送，没有未结算行，没有新告警', '输入 86、输出 227、缓存写入 4359', '3 条结果，本地计 $0.005', '输入 2445、输出 437、缓存写入 4360',
    '`turn_source` 状态 `used`', '输入 701、输出 265、缓存读 4359', '“用户定的（2026-12-09，能力一段）”', '点名层 $0.0092，@ 层 $0.0674，搜索 $0.0050', '还没有和 Anthropic 控制台、Perplexity 余额对照过',
    '两种回合不共用缓存', '约 $0.022', '**没有观察到的：**', '`inference_geo` 是不是 `us`（没有查）', '来源行在 QQ 里实际什么样（用户没有描述）', '每天 10 次用完', '只离线验证过', '真实群', 'Q8 到 Q10 都没有做']) {
    assert.ok(row.includes(item), `the 2026-12-09 row has ${item}`);
  }
  const ops = facts.split('\n').find((l) => l.startsWith('| 可洛进程被停（测试机')) ?? '';
  for (const item of ['临时 systemd scope', '重启过两次', '`systemd-run --user --scope --unit=clo-qq-manual bash scripts/clo.sh start`', '经用户同意', '这里没有改代码']) assert.ok(ops.includes(item), `the stop row has ${item}`);
  // The cache item is open for the user, not silently settled.
  const OPEN_CACHE = /另外待定，要用户决定：直连 Anthropic 时搜索回合和不搜的回合不共用缓存/;
  assert.doesNotMatch(DECISIONS, OPEN_CACHE, 'the cache item is no longer open');
  assert.match('另外待定，要用户决定：直连 Anthropic 时搜索回合和不搜的回合不共用缓存', OPEN_CACHE, 'positive control: the pattern catches the open item');
  const cacheRow = DECISIONS.split('\n').find((l) => l.startsWith('| 直连 Anthropic 上搜索回合和不搜的回合不共用缓存 |')) ?? '';
  for (const item of ['**照旧接受，不改**', '“缓存差别照旧接受”', '4360，不搜的 4359', '4447 对 4446', '约 $0.022']) assert.ok(cacheRow.includes(item), `the cache row has ${item}`);
  const capRow = DECISIONS.split('\n').find((l) => l.startsWith('| 核实到哪一步 | 先离线验证：单元测试核对新写法')) ?? '';
  for (const item of ['2026-12-10 在测试群里看过一次（一次样本', '没有再说“查不了”', '没有明说“这次没查”', '用户看了认为合理', '日志里没有']) assert.ok(capRow.includes(item), `the capability row has ${item}`);
  // CLAUDE.md section 9: Q7 says it ran once in the test group; Q8 started (2026-12-17) but is not done, Q9 and Q10 not
  // done; nothing says deployed.
  const CLAUDE = read('CLAUDE.md');
  const q7 = CLAUDE.split('\n').find((l) => l.startsWith('| Q7 |')) ?? '';
  assert.match(q7, /2026-12-09 对话直连 Anthropic 加 `perplexity-search` 在测试群里跑过一次（一次样本，三条消息，都发出）；真实群没有跑过/);
  for (const q of ['| Q8 |', '| Q9 |', '| Q10 |']) assert.match(CLAUDE.split('\n').find((l) => l.startsWith(q)) ?? '', /\*\*未做\*\*/, q);
  assert.match(CLAUDE.split('\n').find((l) => l.startsWith('| Q8 |')) ?? '', /\*\*开始了，没做完\*\*[^|]*插话没开，真实群里的回复还没有记录/, 'Q8 says how far it got and no further');
  const deployed = ['已完成部署'];
  assert.throws(() => assertGone(`${row}已完成部署`, deployed, 'planted'), /still says/, 'positive control');
  assertGone(row + q7, deployed, 'the run row and Q7');
});

test('clo upgrade is documented as a switch of the current link that ran twice on a real server and is otherwise offline-tested, with the user\'s five decisions, the live exception and the exit codes and flags of the code; the real round of 2026-12-15 is called layout 1\'s', async () => {
  const { UPGRADE_EXIT, UPGRADE_FLAGS, UPGRADE_CONTRACT, OPEN_PHASES, INTEGRITY_NOTE, WAIT_DEFAULT_S, WAIT_RANGE_S, ...upgradeExports } = await import('../../src/cli/upgrade.mjs');
  const DECISIONS = DECISIONS_TEXT();
  const CLAUDE = read('CLAUDE.md');
  const LAYOUT = read('docs/server-layout.md');
  const usage = read('src/cli/clo.mjs').split('const USAGE = ')[1].split('`;')[0];
  assert.match(usage, /upgrade \[--version <标签>\]/, 'positive control: the command exists in the console');

  // DECISIONS: the user's section holds U1 to U5 and nothing claims the wording is the user's; the development
  // choices of layout 1 stay as history under a note that says so.
  const user = sectionOf(DECISIONS, '## 用户定的（2026-12-11，`clo upgrade`）', '## 开发时定的，用户还没有确认（2026-12-11，`clo upgrade`）');
  const dev = sectionOf(DECISIONS, '## 开发时定的，用户还没有确认（2026-12-11，`clo upgrade`）', '## 用户定的（2026-12-12，现在删除 OpenClaw）');
  assert.ok(user.length > 200 && dev.length > 2000, 'positive control: both sections exist');
  for (const item of ['| U1 |', '| U2 |', '| U3 |', '| U4 |', '| U5 |', '不是用户的原话', '后台不检查、不更新', '`--check` 只报告', '**这是“只有 `clo mode` 能写 `live`”的一个例外**', '`bin/clo upgrade --rollback`', '在真实服务器上只跑过两次升级和一次回滚',
    '**2026-12-16 补记：** 上面那一轮跑的是旧布局的做法', '**现在的 `clo upgrade` 只做了离线测试，没有在任何真实服务器上跑过，那一轮不算它的验证。**']) {
    assert.ok(user.includes(item), `the user's section has ${item}`);
  }
  for (const item of ['**用户还没有逐条确认**', '**2026-12-16 补记：这一节大部分已经被新布局取代，留作记录，没有删。**', '**已经不是现在的做法的行：**', '**新做法里照旧的行：**', 'live 只在全部检查通过后才放回去', '新旧目录并排', '`bin/clo-server-install.sh`', '只说明下载完整，不说明是谁构建的', '旧版本导出，新版本接手', '**不拿现在的用户名补上**', '`--confirm-model-change`', '`--accept-no-rollback`',
    '把 `clo mode live` 的整份前置检查重新做一遍']) {
    assert.ok(dev.includes(item), `the layout 1 development section has ${item}`);
  }
  // The full re-check before live is a development choice: it must not be filed as the user's.
  assert.ok(!user.includes('重新做一遍'));
  // What the switch does now is in the development section of the layout, with what the code settled.
  const built = sectionOf(DECISIONS, '## 开发时定的，用户还没有确认（2026-12-15，服务器版的新布局）', '## 待定（决策点 D）');
  for (const item of ['| 上一个版本记在哪 |', '| 切换由谁做 |', '| 切之前先把模式写成 dry-run |', '| `--prune` |', '| 升级：停服务之后、改配置之前出错 |', '| 升级：`--continue` 会启动服务 |', '| 升级记录里多出来的项 |', '退出码 1；服务没能重新启动时是 24']) assert.ok(built.includes(item), `the layout development section has ${item}`);

  // CLAUDE.md: the mode row names the one exception and who decided what.
  const modeRow = CLAUDE.split('\n').find((l) => l.startsWith('| 模式 | `mode` |')) ?? '';
  for (const item of ['只有 `clo mode` 能写 `live`', '记录在案的例外只有一个', '`clo upgrade`', '用户定的，2026-12-11', '全部检查重新通过之后', '开发时加的，用户还没有确认', '留在 dry-run', '切换途中模式先写成 dry-run']) assert.ok(modeRow.includes(item), `the mode row has ${item}`);
  assert.match(CLAUDE, /服务器版的升级用 `clo upgrade`[^\n]*切 `current` 链接[^\n]*\*\*现在的 `clo upgrade` 在真实服务器上跑过两次（2026-12-17，`v1\.0\.0-rc3` 升到 `v1\.0\.0-rc4`，再升到 `v1\.0\.0`，各一次样本，只在测试群里，[^\n]*`--rollback`、`--prune`、`--continue`、`--abort` 还没有在真实服务器上跑过。2026-12-15 在真实服务器上跑过的两次升级和一次回滚（同一台服务器：`v1.0.0-rc1` 升到 `v1.0.0-rc2`，回滚，删掉 rc2 的目录后再升一次；两个版本的程序代码相同）是旧布局的那一套做法，已经整块换掉，不算它的验证，见 [^\n]*\*\*/);
  assert.match(CLAUDE, /服务器版在磁盘上怎么放（新布局，用户定的，2026-12-15[^\n]*`~\/\.local\/share\/clo-qq`[^\n]*`~\/\.config\/clo-qq`[^\n]*`~\/\.local\/state\/clo-qq`[^\n]*\*\*新布局的第一个发布是预发布 `v1\.0\.0-rc3`（2026-12-16）；新布局在真实服务器上装过一次（2026-12-17，一次样本，只在测试群里）：[^\n]*新布局下的 `clo upgrade` 在真实服务器上跑过两次（2026-12-17，`v1.0.0-rc3` 升到 `v1.0.0-rc4`，再升到 `v1.0.0`，各一次样本），`--rollback` 和 `clo uninstall` 还没有在真实服务器上跑过；/);
  assert.match(read('src/cli/common.mjs'), /The one recorded\n\/\/ exception is clo upgrade/);

  // README: the section, one command per block, the limits.
  const section = sectionOf(README, '##### 升级（`clo upgrade`，新布局下在真实服务器上跑过两次）', '##### 从旧布局的目录搬过来');
  const blocks = [...section.matchAll(/```bash\n([\s\S]*?)\n```/g)].map((m) => m[1]);
  assert.deepEqual(blocks, ['clo upgrade --check', 'clo upgrade', 'clo upgrade --version v1.0.1', 'clo upgrade --file clo-server.tar.gz', 'clo upgrade --rollback', 'clo upgrade --prune', 'clo upgrade --prune --confirm', 'clo upgrade --status', 'clo upgrade --continue', 'clo upgrade --abort']);
  for (const item of ['**新布局的 `clo upgrade` 在真实服务器上跑过两次（2026-12-17，`v1.0.0-rc3` 升到 `v1.0.0-rc4`，再升到 `v1.0.0`，各一次样本，只在测试群里', '`--rollback`、`--prune`、`--continue`、`--abort` 只做了离线测试。**', '**2026-12-15 在真实服务器上跑过的两次升级和一次回滚是旧布局的那一套做法**', '那一轮不算这里的验证', '**升级只在你运行这条命令时发生。**', '**切链接：**', '配置和状态没有搬动，服务单元没有改，`.env` 没有复制', '**同一个 AppID 任何时刻只有一个消费者：**', '**模式和升级前一样。**', '用户还没有确认', '**每个群的“已告知”和 D3 记录保留**', '**机器人身份确认自动保留**',
    '**状态只有一份，用的还是现在的**', '都不用删目录，也不用重新下载', '**这份备份只供手动救急，没有任何命令会用它，也没有命令会删它**', '核对通过只说明下载完整，不说明是谁构建的', '**没有验证的：**', '**新版本已经把数据库升过格式以后不能撤回**', '里面只有程序，没有 `.env`，也没有状态']) {
    assert.ok(section.includes(item), `the README section has ${item}`);
  }
  assert.ok(INTEGRITY_NOTE.includes('核对通过只说明下载完整，不说明是谁构建的'), 'the command prints the same sentence');
  assert.ok(README.includes('**升级不是自动的。**') && /\*\*升级不是自动的。\*\*[^\n]*`clo upgrade`[^\n]*新布局下在真实服务器上跑过两次，2026-12-17，各一次样本，`--rollback` 还没有在真实服务器上跑过/.test(README));
  // The command's own closing sentence says the same as the documents.
  assert.match(read('src/cli/upgrade.mjs'), /const FEW_REAL_RUNS = '这个布局下的 clo upgrade 在真实服务器上有记录的只有两次升级（2026-12-17，各一次样本），--rollback、--prune、--continue、--abort 还没有在真实服务器上运行过，其余靠离线测试/);
  // The exit codes are the code's, in the README, the contract and DECISIONS. There is no 25 and no peer code any more.
  assert.deepEqual(UPGRADE_EXIT, { ok: 0, refused: 1, usage: 2, download: 20, verify: 21, npm: 22, preflight: 23, notRestarted: 24, pending: 26, dryRun: 27 });
  assert.equal(upgradeExports.PEER_EXIT, undefined, 'the layout 1 hand-over codes are gone from the code');
  assert.equal(UPGRADE_CONTRACT, 2);
  assert.deepEqual([...OPEN_PHASES], ['staged', 'stopping', 'switched']);
  for (const item of ['退出码：0 做完；1 拒绝，什么都没有改（停服务之后没做成、已经放回去并重新启动的也是 1）；2 写法不对，什么都没有做（不认识的参数也算', '20 下载失败，21 核对没通过，22 `npm ci` 失败，23 目标版本的预检没通过（这四种在用的版本都照常运行）；24 已经放回去或撤回了，但服务没能重新启动，现在是停着的',
    '26 已经切到新版本，但还没连上或没核对完，要 `--continue`；27 已经切到新版本，但留在 dry-run', '没有 25。', '`--check` 查不到最新的正式发布时是 20，下载到了但核对不过是 21']) {
    assert.ok(section.includes(item), `the README exit codes have ${item}`);
  }
  const contract = sectionOf(LAYOUT, '## 9b. Switching the release of an install', '## 10. Not verified');
  assert.ok(contract.length > 5000, 'positive control: the contract has the section');
  for (const code of Object.values(UPGRADE_EXIT)) assert.match(contract, new RegExp(`^\\| (\\d+, )*${code}(, \\d+)* \\|`, 'm'), `the contract table has exit ${code}`);
  assert.doesNotMatch(contract, /^\| (\d+, )*25(, \d+)* \|/m, 'no row for a code the program cannot return');
  assert.ok(contract.includes('There is no 25') && contract.includes('`upgrade preflight` exits 0 or 23; `upgrade finish` exits 0, 26 or 27, and 1 when it is refused'));
  for (const flag of new Set(Object.values(UPGRADE_FLAGS).flat())) assert.ok(contract.includes(flag), `the contract's synopsis has ${flag}`);
  assert.deepEqual(Object.keys(UPGRADE_FLAGS), ['forward', '--check', '--rollback', '--continue', '--abort', '--status', '--prune', 'preflight', 'finish']);
  for (const form of ['clo upgrade --check', 'clo upgrade --rollback', 'clo upgrade --continue', 'clo upgrade --abort', 'clo upgrade --status', 'clo upgrade --prune [--confirm]', 'upgrade preflight --id <id>', 'upgrade finish --id <id> --lock-token <hex>']) assert.ok(contract.includes(form), `the contract's synopsis has ${form}`);
  for (const phase of [...OPEN_PHASES, 'done', 'aborted']) assert.ok(contract.includes(`\`${phase}\``), `the contract names the phase ${phase}`);
  for (const item of ['**This `clo upgrade` was run twice on a real server** (2026-12-17, `v1.0.0-rc3` to `v1.0.0-rc4`, then to `v1.0.0`, one sample each, test group only', '**`--rollback`, `--prune`, `--continue` and `--abort` are offline-tested only**', 'so that round shows nothing about the code described here', 'Any other flag, a mistyped one included, is a usage error', '**A switch is: stop, flip `current`, start.**', '**the unit file is not rewritten**', '**Each release answers for itself.**', '**before the first file of this run exists**', '**Preflight by T\'s own code**',
    'a copy of `config.json` with raw group and owner IDs', '**The flip**', '**A crash between the flip and `finish`.**', '**The state is the one state as it is now**', 'There is no down-migration', '**once T has migrated the database, N cannot read it, and only `--continue` is left**', 'stores `modeDecided` in the journal', '**no command restores it or deletes it**',
    '`versions.lock.json.before-<id>`', '`MODEL_LOCK_KEYS`', '`lock_release`', '**A passing checksum shows the download is intact, not who built it**', 'Linger is read, never changed', '**Recovery.**', '| Flipped, finish not done |', '| Abort not finished |', '| Stale upgrade lock |', 'is **not** backfilled', 'a development safeguard the user has not confirmed', '`--check`.** The installer\'s `--latest --verify-only --print-top`',
    'no test kills a process', 'No test has two releases whose code differs']) {
    assert.ok(contract.includes(item), `the contract has ${item}`);
  }
  assert.ok(contract.includes(`(default ${WAIT_DEFAULT_S}, ${WAIT_RANGE_S[0]}–${WAIT_RANGE_S[1]})`), 'the wait default and range are the code\'s');
  // The journal fields the contract lists are the ones the code writes when a run starts.
  const journalAt = read('src/cli/upgrade.mjs');
  for (const field of ['createdTo', 'wasActive', 'priorMode', 'identity', 'recipients', 'schemaChange', 'schemaFrom', 'backup', 'previousWas', 'confirmed', 'withheld', 'settledFor', 'noticesCleared', 'modeDecided', 'undo']) {
    assert.match(journalAt, new RegExp(`\\b${field}\\b`), `positive control: the code has ${field}`);
    assert.ok(contract.includes(field), `the contract's journal has ${field}`);
  }
  // "Only clo mode writes live" carries its one exception wherever it is stated.
  const readmeMode = README.split('\n').find((l) => l.startsWith('| 模式 | `mode`，只能用 `clo mode` 切到 live')) ?? '';
  for (const item of ['记录在案的例外只有一个', '`clo upgrade`', '全部检查在切换之后重新通过']) assert.ok(readmeMode.includes(item), `the README mode row has ${item}`);
  const designMode = read('docs/group-chat-design.md').split('\n').find((l) => l.startsWith('| `mode` | `mode` |')) ?? '';
  for (const item of ['Only `clo mode` writes `live`', 'The one recorded exception', '`clo upgrade`', 'only through the same check list']) assert.ok(designMode.includes(item), `the design doc's mode row has ${item}`);
  for (const [name, text] of [['README', README], ['design doc', read('docs/group-chat-design.md')]]) {
    for (const line of text.split('\n').filter((l) => /只能用 `clo mode` 切到 live|Only `clo mode` writes `live`/.test(l))) assert.match(line, /clo upgrade/, `${name}: the rule is stated with its exception`);
  }
  // The move from a layout 1 directory: its section in the README, one command per block, and what is cleared.
  const from1 = sectionOf(README, '##### 从旧布局的目录搬过来（`clo-server-<版本>/`，用 `clo move`，在真实服务器上走过一次）', '##### 从开发机搬到服务器');
  // The blocks are inside a numbered list, so they are indented.
  assert.deepEqual([...from1.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1].trim()), ['systemctl --user stop clo-qq', 'bin/clo mode dry-run', 'bin/clo move export --out ~/clo-bundle', 'clo move verify ~/clo-bundle', 'clo move import ~/clo-bundle', 'clo doctor', 'clo install --move --start', 'clo status']);
  for (const item of ['**这条路在真实服务器上走过一次（2026-12-17，一次样本，从 `v1.0.0-rc2` 的目录搬到 `v1.0.0-rc3`）**', '这一点是你 2026-12-23 回忆的（原话“我记得是”）', '都没有记录', '**旧目录里的 `bin/clo upgrade` 到不了新布局的版本。**', '退出码 23', '这是照两边的程序读出来的，没有实际试过', '**自己把 `.env` 抄过去。**', '**清掉的、要重新做的**', '每个群的“已告知”、D3 记录（包括按接收方组合保存的每一条）和机器人身份确认', '把旧目录整个删掉（`rm -rf`）', '每个里面都有一份 `.env`']) assert.ok(from1.includes(item), `the layout 1 move section has ${item}`);
  // What v1.0.0-rc2 prints there is that release's own sentence.
  assert.ok(from1.includes('目标版本的程序不认识 clo upgrade 的预检，不能这样升级到它。') && LAYOUT.includes('their preflight step fails (their exit 23) with nothing stopped'));
  // DEPLOYMENT: the step and the status row.
  const dep = sectionOf(DEPLOYMENT, '## 服务器版（旧布局和新布局各在测试群里跑过一次）', '## 测试结果');
  assert.match(dep, /^9\. 升级：`clo upgrade`（\*\*新布局的 `clo upgrade` 在真实服务器上跑过两次（2026-12-17，`v1\.0\.0-rc3` 升到 `v1\.0\.0-rc4`，再升到 `v1\.0\.0`，各一次样本），`--rollback` 等只做了离线测试；2026-12-15 在真实服务器上跑过的两次升级和一次回滚是旧布局的做法，不算它的验证\*\*/m);
  assert.match(dep, /^10\. 从旧布局的目录搬到新布局（`clo move`，在真实服务器上走过一次，2026-12-17，一次样本，迁移包从旧目录导出这一点是用户 2026-12-23 回忆的，输出没有留下/m);
  const depRow = dep.split('\n').find((l) => l.startsWith('| `clo upgrade`（')) ?? '';
  for (const item of ['**新布局的 `clo upgrade`（切 `current` 链接）在真实服务器上跑过两次（2026-12-17，`v1.0.0-rc3` 升到 `v1.0.0-rc4`，再升到 `v1.0.0`，各一次样本，只在测试群里', '`--rollback`、`--prune`、`--continue`、`--abort`、`--check`、`--status` 只做了离线测试。**', '不算这里的验证', '**没有验证的：**', '三个版本的代码相同', '用户还没有确认', '不是真的杀进程', '`--prune`']) assert.ok(depRow.includes(item), `the DEPLOYMENT row has ${item}`);
  // The layout 1 sentences describe nothing that exists now. They may stay in DECISIONS.md, which keeps the layout 1
  // sections as dated history, and nowhere else. Positive control: a planted one is caught.
  const layout1 = ['新旧目录并排', 'cd clo-server-v*/', '旧版本导出，新版本接手', '要再升到那个版本，先把它整个删掉', '先把它整个删掉（rm -rf），再 bin/clo upgrade', '**旧目录旁边**', '**确定不再回去之前，不要删旧目录**', '把服务单元指向新目录并启动', '在正在用的发布目录里 `bin/clo upgrade`', '`.runtime/` 一定要复制', '（在升级后的新目录里运行）',
    '25 停在半路，要 `--abort`', 'upgrade adopt', 'upgrade preflight --packet <dir>', 'The version that runs exports; the version that takes over adopts', '| Adopt half-done |', '`clo.db.superseded`', 'in the directory that adopted', 'Run once on a real server, otherwise offline-tested only', 'bin/clo upgrade --rollback` in the current root'];
  assert.throws(() => assertGone('新版本解到**旧目录旁边**的新目录', layout1, 'planted'), /still says/, 'positive control');
  for (const item of ['新旧目录并排', '旧版本导出，新版本接手']) assert.ok(DECISIONS.includes(item), `DECISIONS keeps the history: ${item}`);
  for (const [name, text] of [['README', README], ['DEPLOYMENT', DEPLOYMENT], ['server-layout', LAYOUT], ['CLAUDE.md', CLAUDE], ['xdg-layout-design', read('docs/xdg-layout-design.md')], ['install.sh', read('server/install.sh')], ['upgrade.mjs', read('src/cli/upgrade.mjs')], ['console usage', usage]]) assertGone(text, layout1, name);
  assertGone(read('src/tools/release-server.mjs'), layout1, 'release-server.mjs');
  // The upgrade texts claim no real run of this mechanism: no deployment, nothing "verified".
  const ran = ['已完成部署', 'verified on a server', '已在服务器上验证', '多次在真实服务器'];
  assert.throws(() => assertGone(`${section}已在服务器上验证过`, ran, 'planted'), /still says/, 'positive control');
  for (const [name, text] of [['README', section + from1], ['contract', contract], ['DECISIONS', user + dev + built], ['DEPLOYMENT', depRow]]) assertGone(text, ran, name);
  const before = ['`clo upgrade` 也没有在真实服务器上跑过', '`clo upgrade`、`clo uninstall` 都没有在真实服务器上跑过', '`clo upgrade` 没有做。', '`clo upgrade` 都没有在真实服务器上跑过', '（§9b; offline-tested only）', '(§9b; offline-tested only)',
    'have never run on a server', '没有可以升到的版本，所以', '可以试，还没有试过'];
  assert.throws(() => assertGone('真实群、开机自启、`clo upgrade` 没有做。', before, 'planted'), /still says/, 'positive control');
  for (const [name, text] of [['README', README], ['DEPLOYMENT', DEPLOYMENT], ['server-layout', LAYOUT], ['CLAUDE.md', read('CLAUDE.md')]]) assertGone(text, before, name);
});

// R9 done (owner's decision of 2026-12-14, item B): the design contract's host-only parts are short paragraphs marked
// Host (deleted) that point at the tag, and every file it names outside them exists now.
const designPathMissing = (text) => {
  const tracked = new Set();
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      // Only the project's own files: no packages, and no hidden folder (a local worktree or runtime state) but CI's.
      if (e.name === 'node_modules' || (e.name.startsWith('.') && e.name !== '.github')) continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else tracked.add(e.name);
    }
  };
  walk(ROOT);
  const resolves = (tok) => {
    const t = tok.replace(/[.,;:)]+$/, '');
    const tries = [t, join('docs', t)];
    if (t.startsWith('lib/')) tries.push(join('src/clo-plugin', t));
    if (t.startsWith('tests/')) tries.push(`${t}.test.mjs`);
    if (/^(core|channels)\//.test(t)) tries.push(join('src/clo-plugin/lib', t));
    if (t.startsWith('providers/')) tries.push(join('src/clo-plugin/lib/core', t));
    for (const d of ['unit/', 'e2e-own/', 'seam/', 'harness/', 'fixtures/', 'tooling/', 'smoke/']) {
      if (t.startsWith(d)) tries.push(join('tests', t), join('tests', `${t}.test.mjs`), join('tests', `${t}.mjs`));
    }
    if (t.startsWith('e2e/')) return false;
    return tries.some((x) => existsSync(join(ROOT, x)));
  };
  const missing = [];
  // Paragraphs and headings marked as deleted host parts name what is at the tag; everything else must exist.
  const live = text.split('\n').filter((l) => !/Host \(deleted\)|\(deleted\)$/.test(l));
  let inBlock = false;
  for (const line of live) {
    if (line.startsWith('```')) {
      inBlock = !inBlock;
      continue;
    }
    const tokens = [...line.matchAll(/`([^`\s]+)`/g)].map((m) => m[1]);
    // The file lists of section 1 are code blocks: every path-like word there counts.
    if (inBlock) tokens.push(...line.split(/\s+/).filter((w) => /\.(m?js|json|md|txt|ps1|sha256)$/.test(w) || /^(tests|lib|persona|policy|scripts|src)\//.test(w)));
    for (const tok of tokens) {
      if (/[*<{$\\]/.test(tok) || tok.startsWith('.') || tok.startsWith('http')) continue;
      const pathLike = /^(lib|src|tests|unit|e2e|e2e-own|seam|harness|fixtures|scripts|persona|policy|docs|core|channels|providers)\//.test(tok);
      const named = /\.(m?js|json|md|txt|ps1|sh|sha256)$/.test(tok);
      if (!pathLike && !named) continue;
      if (!pathLike && ['effective.json', 'config.json', 'system-prompt.md', 'events.jsonl', 'rules.local.json'].includes(tok)) continue;
      if (!pathLike ? tracked.has(tok) : resolves(tok)) continue;
      missing.push(tok);
    }
  }
  return missing;
};

test('the design contract names only files that exist outside its Host (deleted) paragraphs, each of which points at the tag', () => {
  assert.deepEqual(designPathMissing(DESIGN_DOC), []);
  // Positive controls: a deleted host test in the test map, a deleted channel file in a section 1 list.
  assert.deepEqual(designPathMissing(`${DESIGN_DOC}\n| TQ12 | \`e2e/qq-group-reply\` | In scope |`), ['e2e/qq-group-reply']);
  assert.deepEqual(designPathMissing(`${DESIGN_DOC}\n\`\`\`text\nlib/channels/qq/hooks.js  hostNotices.js\n\`\`\``), ['lib/channels/qq/hooks.js', 'hostNotices.js']);
  const host = DESIGN_DOC.split('\n').filter((l) => /Host \(deleted\)/.test(l));
  assert.ok(host.length >= 8, `the host parts are labelled (${host.length})`);
  for (const line of host) {
    if (line.startsWith('**One runtime now.**')) continue;
    assert.match(line, /`openclaw-last`/, `points at the tag: ${line.slice(0, 80)}`);
  }
  for (const gone of ['| Reaches host |', 'CLO_TEST_GATEWAY_ENTRY', '`renderOpenclaw`', 'hostNotices.js', '(deleted with the host, tag', '`tool_round` | `1 × callWorst`', '`2 × callWorst`']) {
    assert.ok(!DESIGN_DOC.includes(gone), `the design contract still says: ${gone}`);
  }
  // The hold table says what the code holds now.
  assert.match(DESIGN_DOC, /\| `reply_required` \| `1 × callWorst`/);
  assert.match(DESIGN_DOC, /category `reply_retry`; a search call's is `search_retry`/);
  // The wiring trial stays history, under its header line.
  const trial = read('docs/wiring-trial.md');
  assert.match(trial.split('\n').slice(0, 4).join('\n'), /> \*\*历史记录。\*\* OpenClaw 已经在 2026-12-13 从项目里删除，这里说的代码在标签 `openclaw-last` 上，下文不描述现在的代码。/);
});

test('DECISIONS records the owner\'s 2026-12-14 words on the rest, A to C as applied, and nothing left "仍没有定"', () => {
  const D = DECISIONS_TEXT();
  const head = '## 用户定的（2026-12-14，剩下的待定事项）';
  const start = D.indexOf(head);
  assert.ok(start > D.indexOf('## 用户定的（2026-12-14，删除 OpenClaw 之后的 8 项）') && start < D.indexOf('## 待定（决策点 D）'), 'after the 8 items, before the open items');
  const sec = D.slice(start, D.indexOf('## 待定（决策点 D）'));
  assert.match(sec, /用户原话：“剩下的都按你的建议来。”/);
  for (const id of ['A', 'B', 'C']) assert.ok(sec.split('\n').some((l) => l.startsWith(`| ${id} |`)), `row ${id}`);
  assert.match(sec, /全部只做了离线测试/);
  assert.match(sec, /`EFFECTIVE_RUNTIME_STALE_MESSAGE`/);
  assert.match(sec, /`reserveRetryHold`/);
  assert.match(sec, /`claimSearchRetry`/);
  assert.ok(!D.includes('（仍没有定）'), 'no item is still marked 仍没有定');
  assert.throws(() => assertGone(`${D}\n- **x**（仍没有定）`, ['（仍没有定）'], 'planted'), /still says/);
  assert.match(D, /写着 `runtime: "openclaw"` 的旧 `effective\.json`（已定，2026-12-14/);
  assert.match(D, /里保留的旧内容（已定，2026-12-14/);
  // The bot's words are the ones the code writes.
  assert.match(read('src/clo-plugin/lib/core/config.js'), /export const EFFECTIVE_RUNTIME_STALE_MESSAGE = 'effective\.json 不是这一版的 clo apply 写的/);
  // CLAUDE.md section 8.2 says the code follows the decision.
  const claude = read('CLAUDE.md');
  assert.ok(!claude.includes('这次重试不另外预留（开发时的选择，待定'), 'CLAUDE.md 8.2 no longer calls it a pending developer choice');
  assert.match(claude, /重试之前为这次调用单独预留一份最坏数，和第一份走同样的检查，预留不下就不重试（用户定的；2026-12-14 起代码照做/);
});

// The first real server run and the first real upgrade round (2026-12-15) are recorded in DECISIONS.md; both were
// layout 1. What the user reads (README, the contracts, the installer's closing text, the release notes, the upgrade
// output) says that much and no more: none of the sentences from before those runs is left, none claims more than one
// sample in the test group, and each says what layout 2 has behind it: one install on a real server and two upgrades
// there (2026-12-17, one sample each), no real run of --rollback, --prune, --continue, --abort or clo uninstall.
// DECISIONS.md is not checked here: its dated sections quote the old sentences as history.
test('nothing still says the server version never ran on a real server or that layout 2 never did, and nothing claims more than the recorded runs: one layout 1 run, one layout 2 install and two layout 2 upgrades', () => {
  const texts = [['README', README], ['DEPLOYMENT', DEPLOYMENT], ['server-layout', read('docs/server-layout.md')], ['xdg-layout-design', read('docs/xdg-layout-design.md')], ['own-runtime', OWN_DOC], ['provider-contract', CONTRACT_DOC],
    ['install.sh', read('server/install.sh')], ['release-server.mjs', read('src/tools/release-server.mjs')], ['upgrade.mjs', read('src/cli/upgrade.mjs')], ['release.yml', read('.github/workflows/release.yml')]];
  const stale = ['服务器版没有在真实服务器上跑过', '这只是离线打包，没有在真实服务器上跑过', 'not run on a real server, CI is offline', 'never ran on a real server', '只做了离线测试和一次容器试验', '没有在真实的开发机和真实服务器之间',
    '没有在真实 Debian 12（cgroup v2）上跑过用户服务和 linger', '安装脚本。只做了离线测试 |', '机器人自己的请求没有在真实网络上跑过', "the bot's own request has never run on a real network", '这条命令只做过离线测试，没有在真实服务器上跑过',
    '先把它整个删掉（rm -rf），再 bin/clo upgrade。'];
  assert.throws(() => assertGone('**状态：服务器版没有在真实服务器上跑过。**', stale, 'planted'), /still says/, 'positive control');
  const more = ['已完成部署', '已在服务器上验证', '真实群里跑过', '多次在真实服务器'];
  assert.throws(() => assertGone('服务器版已完成部署', more, 'planted'), /still says/, 'positive control');
  // Sentences that were true of layout 1 and would now read as claims about the layout the code has.
  const asIfLayout2 = ['主要靠离线测试，在真实服务器上只跑过很少几次', '在真实服务器上只跑过两次升级和一次回滚），其余只做了离线测试', '真实服务器上只跑过一轮）'];
  assert.throws(() => assertGone('##### 升级（`clo upgrade`，真实服务器上只跑过一轮）', asIfLayout2, 'planted'), /still says/, 'positive control');
  // Sentences from before layout 2 ran on a real server (2026-12-17): its install, one import and two upgrades did run.
  const beforeLayout2Ran = ['只做过离线测试，没有在任何真实服务器上跑过', '现在这种布局只做过离线测试和容器里的安装检查', '只有离线测试，还没有在任何真实服务器上运行过', 'Layout 2 is offline-tested only', "Both are layout 2's and are offline-tested only",
    '新布局没有在真实服务器上跑过', '新布局下只做了离线测试', '新布局，只做了离线测试', '导入新布局的安装只做了离线测试', '导入新布局的安装、从新布局的安装导出', '新布局的两种用法只做了离线测试，加', '升级、回滚和卸载没有在真实服务器上跑过', '在真实服务器上跑过的是旧布局，只有一次',
    "has offline tests only", 'beyond "never on a real server"', 'all of it on layout 1', '这条路只做过离线测试', '这条路只做了离线测试', '迁移包是从哪里导出的没有记录', 'no record says that the move from a layout 1 directory'];
  assert.throws(() => assertGone('这一版用新布局（见下），新布局的安装、`clo upgrade` 和 `clo move` 只做过离线测试，没有在任何真实服务器上跑过。', beforeLayout2Ran, 'planted'), /still says/, 'positive control');
  for (const [name, text] of texts) {
    assertGone(text, stale, name);
    assertGone(text, asIfLayout2, name);
    assertGone(text, beforeLayout2Ran, name);
    if (name !== 'README' && name !== 'DEPLOYMENT') assertGone(text, more, name);
  }
  // The release notes and the installer say what ran, with the date, the sample size and the layout, and what did not.
  const notes = read('src/tools/release-server.mjs');
  for (const item of ['真实群的验收没有做完', '旧布局（程序、配置和状态在同一个 `clo-server-<版本>/` 目录里）在一台真实服务器上跑过一次，只在测试群里（2026-12-15，一次样本）', '旧布局的 `clo upgrade` 在那台服务器上跑过两次升级和一次回滚（`v1.0.0-rc1` 和 `v1.0.0-rc2` 之间，两个版本的程序代码相同）', '那一套做法已经整块换掉，不算新布局的验证',
    '新布局在真实服务器上装过一次（2026-12-17，`v1.0.0-rc3`，一次样本，只在测试群里）：用安装脚本安装、`clo move` 导入、装成用户服务、live、连上 QQ，`clo doctor` 全部通过', '新布局的 `clo upgrade` 在真实服务器上跑过两次（2026-12-17，`v1.0.0-rc3` 升到 `v1.0.0-rc4`，再升到 `v1.0.0`，各一次样本；`v1.0.0` 的程序和 `v1.0.0-rc4` 相同）', '升级后模式、身份确认、D3 和告知都保留，`clo doctor` 全部通过，升级命令本身的输出没有留下',
    '`clo upgrade` 的 `--rollback`、`--prune`、`--continue`、`--abort` 和 `clo uninstall` 在新布局下还没有在真实服务器上跑过', '这一版本身在发布前没有在任何真实服务器上跑过', '这不是真实 QQ 验收', '这次发布前 CI 通过的只有离线测试', 'CI 通过不是真实 QQ 验收', '这条路在真实服务器上走过一次（2026-12-17，一次样本，从 `v1.0.0-rc2` 的目录搬到 `v1.0.0-rc3`）', '这一点是部署者事后回忆的，导出和导入时的输出没有留下；此外是离线测试']) assert.ok(notes.includes(item), `the release notes have ${item}`);
  const installer = read('server/install.sh');
  for (const item of ['现在这种布局在真实服务器上装过一次（2026-12-17，v1.0.0-rc3，一次样本，只在测试群里），', 'clo upgrade 在真实服务器上跑过两次（2026-12-17，各一次样本）；--rollback 和 clo uninstall 还没有在真实服务器上跑过。', '更早的一次真实运行（2026-12-15，一次样本，只在测试群里）用的是旧布局（程序、配置和状态在同一个目录里），不算这种布局的验证。', '真实群的验收没有做完。这不是真实 QQ 验收。']) assert.ok(installer.includes(item), `the installer has ${item}`);
  // The sections the installer's closing text sends the owner to exist under those names.
  for (const name of ['从 GitHub Release 安装', '从开发机搬到服务器']) {
    assert.ok(installer.includes(`“${name}”`), `positive control: the installer names ${name}`);
    assert.ok(README.split('\n').some((l) => l.startsWith(`##### ${name}`)), `README has a section ${name}`);
  }
  // README: the index row and the clo move section agree with the run, and keep what is still unverified.
  const indexRow = README.split('\n').find((l) => l.startsWith('| [docs/server-layout.md](docs/server-layout.md) |')) ?? '';
  assert.ok(indexRow.includes('**新布局在一台真实服务器的测试群里装过一次（2026-12-17，一次样本），`clo upgrade` 在真实服务器上跑过两次（2026-12-17，各一次样本），回滚和卸载没有在真实服务器上跑过**') && indexRow.includes('旧布局也在测试群里跑过一次（2026-12-15，一次样本），真实群都没有跑过'), 'the index row');
  const move = sectionOf(README, '##### 从开发机搬到服务器（`clo move`，真实的开发机和服务器之间只搬过一次）', '\n### 安装向导');
  for (const item of ['只做过一次（2026-12-15，一次样本）', '**那一次导入的是旧布局的目录；导入新布局的安装在真实服务器上做过一次（2026-12-17，一次样本，迁移包是从旧布局的 rc2 目录导出的，这一点是用户 2026-12-23 回忆的）**', '没有验证的：**从新布局的安装导出只做了离线测试**', '预计 0 条、0 笔', '导入后第一次启动的恢复（只离线测试过）', '重启服务器后的开机自启', '`clo uninstall`', '`~/.config/clo-qq/config.json`', '`~/.local/state/clo-qq/moves/`']) assert.ok(move.includes(item), `the clo move section has ${item}`);
  // The retention table and the troubleshooting table name the new places.
  for (const item of ['| `~/.local/state/clo-qq/backups/clo.db.before-<版本>-<编号>`（只有服务器版的新布局） |', '**程序从不删它，也没有命令用它。**', '| 旧布局留下的 `clo-server-<版本>/` 目录', '| 服务器版：命令说“这个版本不是在用的版本”，退出码 78 |', '| 服务器版：`doctor` 提醒 `lock_release` |', '| 旧布局的目录里 `bin/clo upgrade` 说“目标版本的程序不认识 clo upgrade 的预检” |']) assert.ok(README.includes(item), `README has ${item}`);
  // The refusal the troubleshooting row quotes is the program's.
  assert.ok(read('src/clo-plugin/lib/core/config.js').includes("'这个版本不是在用的版本（~/.local/share/clo-qq/current 指的是另一个版本）。"), 'positive control: the refusal text');
  // The price fetch: one manual dry-run on a real network, the scheduled fetch in the bot process not seen.
  for (const [name, text] of [['README', README], ['DEPLOYMENT', DEPLOYMENT], ['own-runtime', OWN_DOC]]) assert.ok(text.includes('手动运行过一次 `bin/clo prices fetch --dry-run`（一次样本') && text.includes('可洛进程里的定时抓取没有在真实网络上跑过'), name);
  assert.ok(CONTRACT_DOC.includes('the scheduled fetch inside the bot process has never run on a real network') && CONTRACT_DOC.includes('ran once on the owner\'s server (2026-12-15, one sample'));
});
