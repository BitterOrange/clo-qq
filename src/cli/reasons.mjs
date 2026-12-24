// The codes the bot writes to clo.db and events.jsonl, in plain Chinese, for clo why and clo report. A code with no
// sentence here is shown as itself; tests/unit/cli-why.test.mjs reads the source and fails when one has none.
// Every code reads the same whoever the message was from and whatever it said: nothing here says more than the row does.
import { code } from './journal.mjs';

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
  search_query_flagged: '搜索词里有不该外发的内容',
  send_not_connected: '连不上 QQ',
  send_rate: '到了发送上限',
  send_uncertain: '发送结果不确定',
  terminal_close: 'QQ 关闭了机器人的连接',
});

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
