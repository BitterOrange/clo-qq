// The codes the bot writes to clo.db and events.jsonl, in plain Chinese, for clo why and clo report. A code with no
// sentence here is shown as itself; tests/unit/cli-why.test.mjs reads the source and fails when one has none.
// Every code reads the same whoever the message was from and whatever it said: nothing here says more than the row does.
import { code } from './journal.mjs';
import { FOLLOWUP_MAX_IN_ROW, FOLLOWUP_WINDOW_MS } from '../clo-plugin/lib/core/followup.js';

const own = (table, key) => (typeof key === 'string' && Object.hasOwn(table, key) ? table[key] : null);

// events.reason, once a message has ended.
export const EVENT_REASONS = Object.freeze({
  sent: '已回复',
  // Before anything is looked at.
  no_timestamp: '消息没带时间，按过期消息丢掉',
  old: '送到时已经太旧，按过期消息丢掉',
  future: '消息时间比本机时间超前太多，丢掉（先核对本机时间）',
  paused: '当时在暂停，没有处理',
  notice_pending: '这个群还没告知，只回 owner 命令和 /clo notice',
  notice_reminded: '这个群还没告知，不回答，只发告知的提醒',
  // Commands.
  cmd_owner: '命令，已执行',
  cmd_usage: '/clo usage，不经模型',
  cmd_notice: '群告知，已发完',
  cmd_non_owner: '不是 owner 发的命令，不生效',
  cmd_unknown: '没有这个命令',
  usage_limited: '/clo usage 问得太频繁，没有再回',
  usage_unreadable: '/clo usage 读不出用量，没有回',
  // Dry-run.
  would_at: '模式是 dry-run，没有回；live 下会处理这条 @',
  would_reply_bot: '模式是 dry-run，没有回；live 下会处理这条回复',
  would_name: '模式是 dry-run，没有回；live 下会判定是不是在叫她',
  would_window: '模式是 dry-run，没有回；live 下会考虑要不要接话',
  would_cmd: '模式是 dry-run，命令没有执行',
  dry_run: '模式是 dry-run，没有回',
  // Waiting, limits and switches.
  admission: '轮到它时，这个群已经不在名单里，或 QQ 已关闭',
  no_effective: '读不到运行配置，没有处理',
  restart: '可洛停止或重启时它还没处理完，丢掉了，重启后不补答',
  owner_stop: 'owner 发了 /stop，在那之前的消息不再回',
  followup_closed: '判定成追问之后、回答之前，这个群关掉了追问，或 owner 发了 /new 或 /reset',
  sender_rate: '这个人这个钟点的回答次数用完了',
  queue_full: '这个群排队的消息太多，放不下了',
  expired_before_dispatch: '排队太久，轮到时已经太晚',
  gate_error: '程序处理这条消息时出错',
  merged: '和另一条消息并在一起处理了',
  name_off: '这个群没有打开点名',
  interject_off: '这个群没有打开插话',
  interject_latch: '插话已暂停',
  quiet: '在插话免打扰时段',
  cooldown: '刚插过话，还在冷却',
  hour: '这个群这一小时的插话次数用完了',
  day: '这个群今天的插话次数用完了',
  inflight: '这个群正有一次插话在进行',
  rule: '没通过插话前的本地检查（太短、刷屏或本地规则，程序不区分是哪一种）',
  decision_skip: '判定模型认为不用回',
  decision_invalid: '判定模型没给出能用的答复，按不回处理',
  decision_paused: '判定模型连续失败，暂停判定中，会自己再试',
  decision_cap: '判定次数到了这一小时或今天的上限',
  budget: '今天的花费到线了，或这次的费用算不出来',
  paid_paused: '付费暂停中，不调用模型',
  // The model turn.
  model: '型号或它的设置不能用，没有发请求',
  policy_sentinel: '系统提示词缺内容范围标记，没有发请求',
  input_bound: '要发给模型的内容太长，没有发请求',
  unavailable: '没有能用的 Key 或接口地址，没有发请求',
  not_sent: '连不上模型接口，请求没发出去',
  ingress: '这一轮没有开始',
  aborted: '回答途中被中止（/stop、超时或可洛停止）',
  host_error: '模型接口出错、没有正常答完，或给了空的答复',
  required_no_text: '模型没有给出能发的文字',
  no_reply: '模型选择不说话',
  // Sending.
  deadline: '快到 5 分钟的回复期限，来不及发',
  exit_refused: '发送前的检查没通过（模式、账号或名单变了，或可洛正在停止）',
  send_rate: '发得太密，到了发送上限，等不到空位',
  send_not_connected: '连不上 QQ，没有发出去',
  send_uncertain: '发送结果不确定，可能已经发出，没有重发',
  passive_expired: 'QQ 说回复期限已过，没有发出去',
  platform_violation: 'QQ 判定内容违规，没有发出去，也没有重试',
  group_error: 'QQ 拒绝在这个群里发送',
  // A turn that ended with no reason of its own keeps its state's name.
  completed: '已处理',
  silent: '没有说话',
  failed: '没有回成',
  skipped: '跳过了',
});

// Where the same reason means something else in another state.
const STATE_REASONS = Object.freeze({
  'completed:restart': '已回复（发完之后可洛重启过）',
  'crash_unknown:restart': '回复途中可洛中断，发没发出去不确定，不补发',
});

// The exit's own reasons for a line, a notice, an ack or a part that did not go.
export const SEND_REASONS = Object.freeze({
  stopped: '可洛正在停止',
  no_effective: '读不到运行配置',
  not_live: '模式不是 live',
  terminal: 'QQ 关闭过这个机器人的连接，还没确认',
  account: '连接用的 AppID 和配置的不一致',
  not_admitted: '群不在名单里',
  event_state: '这条消息已经结束',
  paused: '在暂停',
  deadline: '来不及了，回复期限快到',
  policy: '没通过内容检查',
  failline_rate: '这个群这一小时的“答不了”说明发够了',
  quotaline_rate: '额度用完的说明这一小时发够了',
  droppedline_rate: '漏答说明这一小时发够了',
  send_rate: '到了发送上限',
  account_minute: '账号这一分钟发满了',
  account_hour: '账号这一小时发满了',
  group_minute: '这个群这一分钟发满了',
  no_parts: '没有内容可发',
  fixed_line_unreadable: '固定句文件读不了',
  unknown_line: '没有这一句',
  error: '程序出错',
  exit_refused: '发送前的检查没通过',
  aborted: '已被中止',
  send_not_connected: '连不上 QQ',
  send_uncertain: '发送结果不确定',
  passive_expired: 'QQ 说回复期限已过',
  platform_violation: 'QQ 判定内容违规',
  group_error: 'QQ 拒绝在这个群里发送',
  send_failed: '没有发出去',
  failed: '没有发出去',
  'host-error-text': '那是出错信息，不是回复',
  member_line_unreadable: '末尾的提示行读不了，没有加',
  member_line_policy: '末尾的提示行没通过内容检查，没有加',
  member_line_no_room: '末尾的提示行放不下，没有加',
  usage_warn_no_room: '用量提醒放不下，没有加（这个群下一次回答再加）',
  usage_warn_policy: '用量提醒没通过内容检查，没有加',
  usage_warn_unreadable: '用量提醒的文字读不了，没有加',
  usage_warn_hold: '用量提醒今天不再加：今天有一段带它的回复被 QQ 判定内容违规，所有群都等到上海时间的第二天',
  usage_warn_error: '用量提醒没有加：加的时候程序出错',
  notice_unreadable: '告知文字读不了',
  unknown_variant: '没有对应现在接口的告知文字',
  unknown_model: '告知文字里填不出现在的型号名',
  notice_too_long: '告知文字太长',
  notice: '发告知要等空位',
  fixed_line: '发固定句要等空位',
  command_ack: '发回执要等空位',
});

export const DECISION_REASONS = Object.freeze({
  unavailable: '没有能用的 Key 或提示词，没有问',
  http: '接口出错或没连上',
  timeout: '超时',
  json: '答复格式不对',
  length: '答复到了输出上限',
  empty: '答复是空的，或拒绝回答',
});

// How a model or search call ended (providers/registry.js RESULT_REASONS), and the turn's own.
export const CALL_REASONS = Object.freeze({
  http: '接口返回错误',
  provider_error: '接口返回错误',
  bad_body: '返回的内容读不懂',
  no_choice: '返回里没有回答',
  network: '网络中断',
  timeout: '超时',
  connect: '没连上，请求没发出去',
  unavailable: '没有能用的 Key 或接口地址',
  aborted: '被中止',
  tool_calls: '模型要调工具，这一轮按失败算',
  finish_error: '回答途中出错',
  finish_reason: '没有正常结束',
  model_mismatch: '返回的型号不是锁定的型号，没有用',
  moderation: '服务方的内容审核拒绝了',
  refusal: '模型拒绝回答',
  content_filter: '服务方的内容过滤拦下了',
  client_error: '程序出错',
  no_source: '没有可用的来源',
  empty: '返回是空的',
});

// Why a search was not offered, not asked about, or did not run.
export const SEARCH_REASONS = Object.freeze({
  search_off: '搜索没打开',
  search_paused: '搜索在暂停',
  search_cap_paused: '搜索的余额声明没有核实',
  hard_cap_unverified: '硬上限没有核实',
  paid_paused: '付费暂停中',
  price: '搜索价格没有锁定',
  answer_cap: '这一次回答的搜索次数用完了',
  day_cap: '今天的搜索次数用完了',
  total: '今天的花费到了搜索这条线',
  tier: '今天的花费到了搜索这条线',
  budget: '今天的花费到线了，或费用算不出来',
  provider: '没有能用的模型接口',
  error: '程序出错',
  decision_paused: '判定模型在暂停',
  decision_cap: '判定次数到了上限',
  class: '这个话题不搜',
  rule: '碰到本地规则',
  empty: '没有搜索词',
  long: '搜索词太长',
  url: '搜索词里有网址',
  mention: '搜索词里有 @ 标记',
  speaker: '搜索词里有群友的代号',
  digits: '搜索词里有长串数字',
  name: '搜索词里有群友的名字',
  leak: '搜索词里有不能外发的内容',
  check_failed: '搜索词没法检查',
  time: '剩下的时间不够搜',
  turn_refused: '这时已经暂停，或搜索已关掉',
});

// The `followup` log line (gate.js): why a line was not judged as a follow-up. closed: she had answered this person, and
// that no longer opens the way. not_candidate: it did, and this line was not for her on its face.
export const FOLLOWUP_CLOSED = Object.freeze({
  window: `离她上次回答这个人已经超过 ${FOLLOWUP_WINDOW_MS / 1000} 秒`,
  chain: `一次最多连着 ${FOLLOWUP_MAX_IN_ROW} 次，已经用完`,
  earlier: '它在她最近那次回答之前就说了，她回答时已经看得到',
  missed: '这个人之前有一句没被当成追问，或她没有接',
  gone: '她那次回答已经不在内存里',
  off: '它等着的时候，这个群的追问关掉了',
  none: '她那次回答的记录已经不在了（有过 /new、/reset 或 /stop，或已经过时）',
  sender_rate: '这个人这一小时的回复次数用完了',
  decision_cap: '这个群这一小时的点名和追问判定次数用完了',
});
// Where a fresh @ is what opens the way again. After the others it is still open, or an @ is held to the same count.
export const FOLLOWUP_REOPEN = Object.freeze(new Set(['window', 'chain', 'missed', 'gone', 'off', 'none']));
export const FOLLOWUP_NOT = Object.freeze({
  quote: '它引用了另一条消息',
  mention: '它 @ 了别人或所有人',
  rule: '它没有说出什么（没有文字、只有一个字或表情），或碰到本地规则，程序不区分是哪一种',
});

export const IMAGE_STATES = Object.freeze({
  ok: '看到了',
  too_big: '文件太大，没看',
  too_long: '尺寸太大，没看',
  unsupported: '格式不支持',
  failed: '没下载成功',
  over: '超过一次看的张数，没看',
  limited: '这个人这个钟点的看图次数用完了',
  off: '今天不再读图（之前有图被服务方拒收）',
  none: '没有能读的图（引用的是文字时也会记这一条）',
});
export const IMAGE_REASONS = Object.freeze({
  host: '图片域名不在允许的列表里',
  redirect: '地址被转到别处',
  http: '服务器返回错误',
  timeout: '超时',
  network: '网络中断',
  bytes: '文件太大',
  format: '不是能认的图片',
  side: '边长太大',
  shrunk: '照片太大，先缩小了',
});

export const STOP_TEXT = Object.freeze({ stop: '正常说完', length: '到输出上限，被截断', tool: '要调工具', refusal: '拒绝回答', other: '其他' });

// Why a run of the inline search's script failed (search_inline.codeErr): the Anthropic adapter's own fixed codes. The
// Python ones are the class of the exception the script ended with.
export const CODE_ERR_TEXT = Object.freeze({
  timeout: '运行超时',
  max_uses: '搜索次数超过了这一轮给的上限',
  tool: '运行环境出错，没有给出运行结果',
  empty: '没有留下出错信息',
  other: '认不出是哪一类错误',
  KeyError: '取了字典里没有的键（KeyError）',
  TypeError: '数据的类型不对（TypeError）',
  AttributeError: '用了对象没有的属性（AttributeError）',
  IndexError: '下标超出范围（IndexError）',
  ValueError: '值不合适（ValueError）',
  JSONDecodeError: '内容不是合法的 JSON（JSONDecodeError）',
  NameError: '用了没有定义的名字（NameError）',
  SyntaxError: '脚本有语法错误（SyntaxError）',
  ImportError: '导入模块失败（ImportError）',
  ModuleNotFoundError: '没有要用的模块（ModuleNotFoundError）',
  RuntimeError: '运行时出错（RuntimeError）',
  ConnectionError: '连接失败（ConnectionError）',
  URLError: '网址打不开（URLError）',
  OSError: '系统调用出错（OSError）',
  AssertionError: '脚本自己的检查没通过（AssertionError）',
  UnicodeDecodeError: '文字的编码读不了（UnicodeDecodeError）',
});

// Which signal named the sources of an inline search's reply (turn_source.reason).
export const SOURCE_BY_TEXT = Object.freeze({
  citations: '按接口标出的引用',
  links: '按她写的指向搜到的网站的链接',
  both: '按接口标出的引用和她写的链接',
});

export const LINE_TEXT = Object.freeze({
  modelFailed: '答不了', policyDropped: '回复被内容规则拦下', quotaDay: '今天额度用完', quotaOut: '额度用完', askedOften: '这个钟点次数用完', missed: '没赶上',
  noPrivateChat: '暂未支持私聊',
});

// Alert kinds. The ones about a message nobody answered are left out here on purpose and folded together: clo why must
// not mark such a message, and clo alerts list has them.
export const FOLDED_ALERT = /^crisis_/;
export const FOLDED_ALERT_TEXT = '有消息没能照顾到（详情看 clo alerts list）';
export const ALERT_TEXT = Object.freeze({
  account_mismatch: 'AppID 对不上',
  bot_down: '服务在跑但心跳停了',
  bot_failed: '服务启动失败',
  command_ack_refused: '命令回执没发出去',
  connection_down: '和 QQ 断线',
  connection_failed: '连不上 QQ',
  cost_above_computed: '服务方报的费用比按价格算的高',
  crash_send_uncertain: '中断时发送结果不确定',
  crash_unknown: '回复途中中断',
  crash_went_on: '回复途中中断，用量不明的按预留额记账，没有因此暂停付费（同一天再有一次就暂停）',
  decision_invalid_streak: '判定答复连续不能用',
  decision_paused: '判定已暂停',
  dm_notice_failed: '私聊的固定说明被 QQ 拒绝',
  dm_notice_policy: '私聊的固定说明没通过内容检查',
  dm_notice_uncertain: '私聊的固定说明发送结果不确定',
  expired_before_dispatch: '有消息排队太久',
  gate_error: '处理消息时出错',
  group_error: 'QQ 拒绝在群里发送',
  host_refused: '有一轮没能开始',
  image_paused: '今天不再读图',
  image_rejected: '带图的请求被服务方拒收',
  interject_latched: '插话已自动暂停',
  key_changed: '对话 Key 换过',
  key_limit_mismatch: '对话 Key 的限额和配置不一致',
  model_failed: '模型没有给出回复',
  model_mismatch: '返回的型号不是锁定的型号',
  notice_incomplete: '群告知只发了一部分',
  notice_pending_addressed: '有人找她，但群还没告知',
  notice_policy: '群告知没通过内容检查',
  notice_rate: '群告知到了发送上限',
  notice_too_long: '群告知太长',
  notice_unknown_model: '群告知填不出型号名',
  notice_unreadable: '群告知文字读不了',
  paid_paused: '付费已暂停',
  pair_code_spent: '配对码输错太多次，已作废',
  passive_expired: '回复期限已过',
  policy_sentinel: '系统提示词缺内容范围标记',
  process_start_cap: '今天重启次数到了上限',
  price_changed: '价格变了',
  price_fetch_failed: '读价格页失败',
  price_unexpected: '计费方式和预期不同',
  provider_403: '模型接口返回 403',
  search_cost_above_hold: '搜索花费比预留的多',
  search_key_limit_mismatch: '搜索 Key 的限额和配置不一致',
  search_over_max_uses: '搜索次数超过给的上限',
  search_paused: '搜索已暂停',
  search_query_flagged: '搜索词里有要留意的内容',
  send_not_connected: '连不上 QQ',
  send_rate: '到了发送上限',
  send_uncertain: '发送结果不确定',
  terminal_close: 'QQ 关闭了机器人的连接',
  usage_warn_violation: '带用量提醒的一段回复被 QQ 判定内容违规，今天所有群都不再加用量提醒',
});

// ---- clo report: the block on ordinary messages ----
// Five steps an ordinary message can end at, in the order the gate takes them, and "其他" for a reason with no step.
// A row keeps only the step that stopped it, so these are counts of endings and never pass rates.
export const FUNNEL_STAGES = Object.freeze(['unhandled', 'blocked', 'declined', 'quiet', 'spoke', 'other']);
export const FUNNEL_STAGE_TEXT = Object.freeze({
  unhandled: '没有处理', blocked: '被开关、时段、次数、本地检查或额度挡下', declined: '判定模型说不用回', quiet: '主模型没说话，或没有确认发出', spoke: '接了话', other: '其他',
});
// events.reason -> step. Every reason the source can put on a row is here or is listed in tests/unit/cli-why.test.mjs
// as one an ordinary message never ends with; that test parses the source and fails on a reason that is in neither.
// exit_refused and gate_error are written before a turn and after one: report.mjs counts them as 'quiet' on a row that
// had a turn. A state that names its own step (completed, silent, dry_run, paused ...) is read before this table.
export const FUNNEL_STAGE = Object.freeze({
  // Never looked at for an interjection.
  paused: 'unhandled', notice_pending: 'unhandled', would_window: 'unhandled', dry_run: 'unhandled', admission: 'unhandled', no_effective: 'unhandled',
  restart: 'unhandled', owner_stop: 'unhandled', queue_full: 'unhandled', expired_before_dispatch: 'unhandled', exit_refused: 'unhandled', gate_error: 'unhandled',
  // Looked at, and stopped before any model was asked, or by money.
  interject_off: 'blocked', interject_latch: 'blocked', quiet: 'blocked', cooldown: 'blocked', hour: 'blocked', day: 'blocked', inflight: 'blocked', rule: 'blocked',
  decision_cap: 'blocked', decision_paused: 'blocked', budget: 'blocked', paid_paused: 'blocked',
  // The decision model was asked.
  decision_skip: 'declined', decision_invalid: 'declined',
  // The decision said yes; the primary model's turn or the sending gave nothing.
  model: 'quiet', policy_sentinel: 'quiet', input_bound: 'quiet', unavailable: 'quiet', not_sent: 'quiet', ingress: 'quiet', aborted: 'quiet', host_error: 'quiet',
  required_no_text: 'quiet', no_reply: 'quiet', deadline: 'quiet', send_rate: 'quiet', send_not_connected: 'quiet', send_uncertain: 'quiet', passive_expired: 'quiet',
  platform_violation: 'quiet', group_error: 'quiet', silent: 'quiet', failed: 'quiet',
  sent: 'spoke', completed: 'spoke',
});
/** The step a reason belongs to, or null. */
export const funnelStageOf = (reason) => own(FUNNEL_STAGE, reason);

// ---- clo report: the quote line (the `quote` log line's state and via) ----
export const QUOTE_REPORT_STATE = Object.freeze({
  own: '在内存里找到她自己的话', member: '在内存里找到群友的话', attached: '内存里没有、读了 QQ 附带的文字', attached_own: '内存里没有、读了 QQ 附带的文字，当作她自己以前发的', none: '没找到',
});
export const QUOTE_REPORT_VIA = Object.freeze({ ext: '按引用序号', elem: '按消息里附带的那一段的序号', text: '按文字比对' });

// ---- clo report --cost ----
// How long after the previous primary call a call began. The prompt cache is kept for 5 minutes (cacheRetention short).
export const CACHE_GAP_MS = Object.freeze({ short: 5 * 60000, long: 60 * 60000 });
export const CACHE_GAPS = Object.freeze(['short', 'middle', 'long', 'first']);
export const CACHE_GAP_TEXT = Object.freeze({ short: '不到 5 分钟', middle: '5 到 60 分钟', long: '超过 60 分钟', first: '日志里的第一次（前面没有可比的调用）' });

/** A code's sentence, or the code itself. */
export const say = (table, value) => own(table, value) ?? `代码 ${code(value)}`;

const NOTICE = 'notice_';
/** How a message ended, from its row: state and reason. */
export function outcomeText(state, reason) {
  // The reason of a dropped reply is the id of the rule it hit.
  if (state === 'policy_dropped') return `回复没通过内容检查，没有发出（规则 ${code(reason)}）`;
  const known = own(STATE_REASONS, `${state}:${reason}`) ?? own(EVENT_REASONS, reason);
  if (known !== null) return state === 'dry_run' && !/^(?:would_|dry_run$)/.test(reason) ? `模式是 dry-run，没有回；live 下也不会回：${known}` : known;
  // What /clo notice could not do is stored as notice_<the exit's reason>.
  const why = typeof reason === 'string' && reason.startsWith(NOTICE) ? own(SEND_REASONS, reason.slice(NOTICE.length)) : null;
  if (why !== null) return `群告知没有发完：${why}`;
  return reason === null || reason === undefined ? own(EVENT_REASONS, state) ?? `状态 ${code(state)}` : `原因代码 ${code(reason)}`;
}
