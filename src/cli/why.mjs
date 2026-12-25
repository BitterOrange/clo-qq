// clo why: the recent messages and how each one ended, and with a number or a key prefix the steps of one message, from
// clo.db and events.jsonl. Read-only (journal.mjs). Nothing raw is printed: no id, message, search word, name or path.
import { CliError, groupByLabel, usd } from './common.mjs';
import {
  clock, code, COST_SQL, groupName, groupNames, isNum, isOpen, isUnanswered, KIND_TEXT, kindOf, loadCosts, loadEvents, loadSends,
  readLog, seconds, settingsOf, shortKey, timeOf, wholeFlag, withJournal,
} from './journal.mjs';
import {
  ALERT_TEXT, CALL_REASONS, CODE_ERR_TEXT, DECISION_REASONS, EVENT_REASONS, FOLDED_ALERT, FOLLOWUP_CLOSED, FOLLOWUP_NOT, FOLLOWUP_REOPEN, IMAGE_REASONS, IMAGE_STATES, LINE_TEXT, outcomeText, say, SEARCH_REASONS,
  SEND_REASONS, SOURCE_BY_TEXT, STOP_TEXT,
} from './reasons.mjs';
import { HARD_CAP_PAUSE, hardCapPauseKey, OWNER_CLEARED_PROVIDER_PAUSES } from '../clo-plugin/lib/core/providers/registry.js';
import { TEXT_KEY_MIN_CHARS } from '../clo-plugin/lib/core/context.js';
import { hmacKey } from '../clo-plugin/lib/core/ids.js';
import { SEARCH_PAUSE_KEY } from '../clo-plugin/lib/core/providers/searchRegistry.js';

const SHOWN_DEFAULT = 20;
const SHOWN_MAX = 200;
const PREFIX_MIN = 4;
const USAGE = '用法：clo why [--n 20] [--unanswered] [--group <群>]，或 clo why <编号或标记开头几位>';

// Messages refused before a row is written, and rows already deleted, cannot be explained. Said wherever one is looked for.
const noRow = (days) => `没有记录就查不到原因：没通过准入检查的消息（群不在名单里、私聊、机器人发的、QQ 已关闭）不留记录，断线和停机期间的消息她收不到。记录默认保留 14 天，现在的设置是 ${days} 天，过期的已经删掉。`;

// Not a follow-up: no fixed line is sent for one, so a line beside it would say that it was taken as danger.
const ASKED = new Set(['at', 'reply_bot', 'name', 'name_addressed']);
function outcomeOf(ev, send) {
  if (isOpen(ev)) return '还在处理（排队、判定或回答中）';
  const text = outcomeText(ev.state, ev.reason);
  if (ev.state === 'completed') return text;
  if (send?.replied) return `只发出了一部分：${text}`;
  // Only for someone who asked: said of plain chat it would mark that message out in the list. The sends of the one
  // message show every line that went out.
  return send?.line && ASKED.has(ev.cls) ? `${text}；发了一句固定说明` : text;
}

const costText = (c) => (c ? `${usd(c.micros)}${c.open ? '（含预留）' : ''}` : usd(0));

// ---- the list ----

function list(ctx, db, set, { n, unanswered, groupKey }) {
  const names = groupNames(db, set.cfg);
  const sends = loadSends(db);
  const costs = loadCosts(db);
  const events = loadEvents(db);
  const picked = events
    .map((ev) => ({ ev, send: sends.get(ev.key), cost: costs.get(ev.key), kind: kindOf(ev, costs.get(ev.key)) }))
    .filter(({ ev, send, kind }) => (groupKey === null || ev.groupKey === groupKey) && (!unanswered || isUnanswered(ev, kind, send)))
    .slice(-n);
  if (picked.length === 0) {
    ctx.out(events.length === 0 ? '还没有消息记录。' : '没有符合条件的消息记录。');
  } else {
    ctx.out(`${unanswered ? '没有回答的' : '最近的'} ${picked.length} 条消息，新的在最下面。编号从最新的一条往回数，时间是上海时间。`);
    const wide = String(picked[0].ev.n).length;
    for (const { ev, send, cost, kind } of picked) {
      ctx.out(`${String(ev.n).padStart(wide)}  ${clock(ev.at).slice(5)}  ${groupName(names, ev.groupKey)}  ${KIND_TEXT[kind]}  ${outcomeOf(ev, send)}  ${costText(cost)}  [${shortKey(ev.key)}]`);
    }
    ctx.out('看一条的经过：clo why <编号>，或 clo why <方括号里的标记>（来了新消息，编号会变，标记不变）。');
  }
  if (unanswered) ctx.out('只列 @ 她、回复她、叫到名字，或还没分类就丢掉的；普通消息没接话、追问没回答不算，并到另一条一起处理的也不算。');
  ctx.out(noRow(set.eventDays));
  return 0;
}

// ---- one message ----

const num = (v) => (isNum(v) ? v : 0);
const took = (l) => (isNum(l.durationMs) ? `，${seconds(l.durationMs)}` : '');
const http = (l) => (isNum(l.httpStatus ?? l.status) ? `，HTTP ${l.httpStatus ?? l.status}` : '');
const many = (table, reason) => String(reason ?? '').split(' ').map((r) => say(table, r)).join('、');
// An uncertain send may have gone out: never called unsent.
const sentOrWhy = (l, sent) => {
  if (l.reason === null || l.reason === undefined) return sent;
  return `${l.reason === 'send_uncertain' ? '' : '没发：'}${say(SEND_REASONS, l.reason)}`;
};
const refusedWhy = (reason) => say(Object.hasOwn(EVENT_REASONS, reason ?? '') ? EVENT_REASONS : SEARCH_REASONS, reason);

// own, member: a line from memory. attached, attached_own: memory had none, and the text QQ attached to the message
// was read instead (gate.js attachedQuote); own, member and none mean what they did before those two existed.
const QUOTE_TEXT = {
  own: '引用的是她自己说过的话，还在内存里',
  member: '引用的是群友的话，还在内存里',
  none: '引用的那句不在内存里（重启过、太久，或当时就没留），她看不到',
  attached: '引用的那句不在内存里，读的是 QQ 附在消息里的那段文字（说话人不明，可能不完整）',
  attached_own: '引用的是她自己以前说的一条，已不在内存里，读的是 QQ 附带的文字',
};
// What the lookup saw (gate.js quoteFacts). "序号" is QQ's index of a message: msg_idx its own, ref_msg_idx the quoted one's.
// What a type-103 message carries in msg_elements is called "消息里附带的那一段": on a real quote it is taken to be the
// quoted message, and that has not been seen.
const QUOTE_VIA = {
  ext: '按引用序号（ref_msg_idx）找到',
  elem: '引用序号（ref_msg_idx）没对上，按消息里附带的那一段的序号找到',
  text: '按序号没找到，拿消息里附带的那一段文字和内存里群友的话整句比对找到；交给模型的是内存里的那一句，附带的文字只用来比对',
  attached: '内存里没有找到，读的是 QQ 附在消息里的那段文字',
};
// The usage warning (budget.warnAtPercent): one line at the end of an answer, once a group a Shanghai day.
const USAGE_WARN_TEXT = {
  sent: '回复末尾加了用量提醒（这个群今天的一次）',
  uncertain: '回复末尾加了用量提醒，带它的那一段发送结果不确定；今天这个群不再加',
  failed: '回复末尾加了用量提醒，带它的那一段没发出去；今天这个群不再加',
  not_sent: '回复末尾本来要加用量提醒，带它的那一段没有发，这个群下一次回答再加',
  unknown: '回复末尾加了用量提醒，带它的那一段发没发出去没查到；今天这个群不再加',
};
const QUOTE_KIND = { t103: '消息类型 103', t0: '消息类型 0', other: '消息类型不是 0 也不是 103' };
const QUOTE_ELEM = { absent: '消息里附带的内容没有带序号', same: '消息里附带的那一段的序号和引用序号相同', differs: '消息里附带的那一段的序号和引用序号不同' };
// "absent" is also what the gate writes when nothing was looked at: only type 103 with a list of elements is.
const QUOTE_ELEM_UNSEEN = '这条消息不是类型 103，程序没有看消息里附带的内容';
const QUOTE_ELEM_NONE = '消息里没有附带内容';
const QUOTE_OWN_IDX = { present: '这条消息自己带着序号（msg_idx）', absent: '这条消息自己没有带序号（msg_idx）' };
// About the line that was found, which is the quoted one as far as the lookup can tell.
const QUOTE_FOUND_IDX = { present: '找到的那一句自己带着序号（msg_idx）', absent: '找到的那一句自己没有带序号（msg_idx），按序号找不到它' };
const QUOTE_TEXT_CMP = {
  none: '没有拿消息里附带的文字去比对',
  hit: '拿消息里附带的那一段文字比对过',
  miss: '拿消息里附带的那一段文字比对过，内存里没有整句一样的群友的话',
  // Under the length a key needs (context.js): short lines repeat in a group, so the text was not used to find a line.
  short: `消息里附带的那一段文字不到 ${TEXT_KEY_MIN_CHARS} 个字，太短，容易和别人说的同样的话混淆，没有拿它来认`,
};
// With the newer line the lookup is known to have missed, which is not the same as the line being gone.
const QUOTE_MISSED = '引用的那句没有找到（可能不在内存里，也可能在内存里但没对上），她看不到';
// The same for a line whose attached text was read: memory missed, and the counts say what memory held.
const QUOTE_MISSED_ATTACHED = '引用的那句在内存里没有找到（可能不在内存里，也可能在内存里但没对上），读的是 QQ 附在消息里的那段文字（说话人不明，可能不完整）';
// A line that says none reads as it did before attached texts were read, whichever build wrote it: nothing here says
// why a text that was there was not read.
const idxShape = (lead, len, prefix) => (isNum(len) ? `${lead}长 ${len}${typeof prefix === 'string' ? `，开头 ${code(prefix)}` : ''}` : '');
const yesNo = (flag, yes, no) => (flag === '1' ? yes : no);
// "n2,i0,c1,a0,x0": the flags normalize.js writes about msg_elements. Anything else is not shown.
// read: the attached text went to the model as the quoted line (state attached or attached_own).
function elementsText(shape, read = false) {
  const m = /^n(\d),i([\d-]),c([01]),a([01]),x([01])$/.exec(typeof shape === 'string' ? shape : '');
  if (!m) return null;
  if (m[1] === '0') return '消息里附带的内容是空的';
  const count = m[1] === '9' ? '9 段或更多' : `${m[1]} 段`;
  const where = m[2] === '-' ? '都没有带序号' : m[2] === '9' ? '第 10 段或更后面的一段带序号' : `第 ${Number(m[2]) + 1} 段带序号`;
  const use = read ? '（内存里没找到那一句，这段文字交给了模型）' : '（只用来比对，不交给模型）';
  return `消息里附带了 ${count}内容，${where}；第 1 段${yesNo(m[3], '有', '没有')}文字${use}、${yesNo(m[4], '有', '没有')}附件、${yesNo(m[5], '里面还套着一层', '里面没有再套一层')}`;
}
function extText(names) {
  if (typeof names !== 'string') return null;
  if (names === '') return 'QQ 没有给附加字段（ext）';
  return `QQ 给的附加字段（ext）：${names.split(',').map((n) => (/^[a-z_]{1,24}$/.test(n) ? n : '?')).join('、')}`;
}
// The element index against the ext value. Only type 103 with a list of elements is looked at (quoteShape is written).
function elemText(l) {
  if (l.elem !== 'absent' || typeof l.quoteShape === 'string' || typeof l.kind !== 'string') return say(QUOTE_ELEM, l.elem);
  return l.kind === 't103' ? QUOTE_ELEM_NONE : QUOTE_ELEM_UNSEEN;
}
// What the comparison of the attached text did, with its count: equal lines on a hit, lines that begin alike on a miss,
// and equal lines again for a text too short to be used, none of which was taken.
function textCmpText(l) {
  const said = say(QUOTE_TEXT_CMP, l.textCmp);
  if (l.textCmp === 'hit' && isNum(l.textEq)) return `${said}，内存里整句一样的群友的话有 ${l.textEq} 句${l.textEq > 1 ? '，取的是最新的一句' : ''}`;
  if (l.textCmp === 'short' && isNum(l.textEq)) return `${said}；内存里整句一样的群友的话有 ${l.textEq} 句`;
  if (l.textCmp === 'miss' && isNum(l.textNear)) return `${said}；开头相同、只是长短不一样的有 ${l.textNear} 句${l.textNear > 0 ? '（QQ 附带的文字可能是截短过的）' : ''}`;
  if (l.textCmp === 'none' && l.state === 'none' && l.kind === 't103') return `${said}（附带的那一段没有可比对的文字，或文字太长）`;
  return said;
}
function quoteStep(l) {
  if (l.state === 'none' && l.reason === 'error') return '查引用的那一句时出错，按没有引用回答';
  if (l.state === 'none' && l.reason === 'own_gone') return '引用了她自己的一条，但那条不在内存里（太早了，或者是程序替她发的固定句、告知）';
  // Her own earlier message, read from QQ's attachment: the counts and index shapes below are about members' lines.
  if (l.state === 'attached_own') return QUOTE_TEXT.attached_own;
  const read = l.state === 'attached';
  const found = l.state === 'member' && typeof l.via === 'string' ? `（${say(QUOTE_VIA, l.via)}）` : '';
  const facts = [];
  // Memory gave no line: with nothing read, and with the attached text read in its place.
  const counted = (l.state === 'none' || read) && isNum(l.held) && isNum(l.keyed);
  // The two counts are about every other member line held, not about the quoted one: with some lines indexed and some
  // not, they cannot say which kind the quoted line was.
  if (counted) {
    if (l.held === 0) facts.push('除了这一条，当时内存里没有这个群群友的话');
    else if (l.keyed === 0) facts.push(`除了这一条，当时内存里有这个群 ${l.held} 句群友的话，都没有带序号，按序号找不到`);
    else if (l.keyed >= l.held) facts.push(`除了这一条，当时内存里有这个群 ${l.held} 句群友的话，都带序号，和引用的都对不上`);
    else facts.push(`除了这一条，当时内存里有这个群 ${l.held} 句群友的话，其中 ${l.keyed} 句带序号，带序号的和引用的都对不上；被引用的那一句带不带序号，从这两个数看不出来`);
  }
  if (typeof l.kind === 'string') facts.push(say(QUOTE_KIND, l.kind));
  if (typeof l.elem === 'string') facts.push(`${elemText(l)}${l.elem === 'differs' ? idxShape('，附带的序号', l.elemLen, l.elemPrefix) : ''}`);
  if (typeof l.ownIdx === 'string') facts.push(`${say(QUOTE_OWN_IDX, l.ownIdx)}${idxShape('，', l.refLen, l.refPrefix)}`);
  if (typeof l.foundIdx === 'string') facts.push(`${say(QUOTE_FOUND_IDX, l.foundIdx)}${l.foundIdx === 'present' ? idxShape('，', l.foundLen, l.foundPrefix) : ''}`);
  if (isNum(l.newestLen)) facts.push(`内存里最新一句带序号的群友的话（不一定是被引用的那一句）${idxShape('，序号', l.newestLen, l.newestPrefix)}`);
  if (typeof l.textCmp === 'string') facts.push(textCmpText(l));
  for (const text of [elementsText(l.quoteShape, read), extText(l.extKeys)]) if (text) facts.push(text);
  const head = counted ? (read ? QUOTE_MISSED_ATTACHED : QUOTE_MISSED) : Object.hasOwn(QUOTE_TEXT, l.state ?? '') ? QUOTE_TEXT[l.state] : `引用：${code(l.state)}`;
  return `${head}${found}${facts.length ? `。查找时看到的：${facts.join('；')}` : ''}`;
}
// A line without an @ after she answered this person (gate.js logFollowUp). durationMs: from her answer to this line.
function followUpStep(l) {
  if (l.state === 'judged') return `当成追问：她回答这个人${isNum(l.durationMs) ? ` ${seconds(l.durationMs)}` : ''}之后说的${isNum(l.count) ? `，连着的第 ${l.count} 次` : ''}，交给判定模型看是不是在接着问她`;
  if (l.state === 'closed') return `没当成追问，按普通消息处理：${say(FOLLOWUP_CLOSED, l.reason)}${FOLLOWUP_REOPEN.has(l.reason) ? '。要接着问，重新 @ 她或回复她（打开了点名的群也可以叫她名字）' : ''}`;
  if (l.state === 'not_candidate') return `没当成追问，按普通消息处理：${say(FOLLOWUP_NOT, l.reason)}`;
  return `追问：代码 ${code(l.state)}`;
}
const SEARCH_STATUS = { no_source: '没有可用的来源', failed: '没搜成', refused: '没搜', stopped: '停下了' };

// Lines that say nothing the result, the sends or another line does not.
const QUIET = new Set(['gate_end', 'reply_ref', 'exit_collect', 'exit_alert', 'display_name', 'history_hide_error', 'settle_missing', 'policy_sentinel', 'ambiguous_mention']);

const STEPS = {
  gate_dup: () => 'QQ 又送来一次，按重复丢掉',
  gate_error: () => '程序处理时出错',
  quote: quoteStep,
  followup: followUpStep,
  decision: (l) => `判定模型：${l.reason ? say(DECISION_REASONS, l.reason) : '答复正常'}${l.reason ? http(l) : ''}${took(l)}`,
  search_decision: (l) => {
    if (l.state === 'search') return '判定要不要搜：要搜';
    if (l.state === 'refused') return '判定要不要搜：这个话题不搜';
    if (l.state === 'none') return `判定要不要搜：${l.reason ? `没给出能用的答复（${say(DECISION_REASONS, l.reason)}），按不搜处理` : '不用搜'}`;
    return `没有判定要不要搜：${say(SEARCH_REASONS, l.reason)}`;
  },
  search_inline_claim: (l) => (num(l.count) > 0
    ? `这一轮她可以自己搜，最多 ${l.count} 次${l.reason ? `（没有给满：${say(SEARCH_REASONS, l.reason)}）` : ''}`
    : `这一轮不能搜：${say(SEARCH_REASONS, l.reason)}`),
  search_inline: (l) => {
    const made = l.requests ?? l.calls;
    // She searches from a script run on the provider's side, and a run can fail, before any search too. A newer line
    // also says what kind of failure the first one was (one of the bot's own fixed codes, never the script's output)
    // and how many searches each run made.
    const firstErr = typeof l.codeErr === 'string' ? `，第一次出错的原因：${say(CODE_ERR_TEXT, l.codeErr)}` : '';
    const perRun = typeof l.runs === 'string' && /^\d{1,2}(?:,\d{1,2})*$/.test(l.runs) ? `；每次运行里搜索的次数依次是 ${l.runs.split(',').join('、')}` : '';
    const runs = num(l.codeFailed) > 0 ? `；搜索用的脚本运行了 ${num(l.codeRuns)} 次，其中 ${l.codeFailed} 次出错${firstErr}${perRun}` : '';
    if (!(num(made) > 0)) return `她没有搜${runs}`;
    // What the cited count rests on, on a line that carries it: the provider's own citations, and the links she wrote
    // to sites the search returned. Older lines have neither figure.
    const links = num(l.links) > 0 ? `，其中 ${num(l.linksHit)} 个指向搜到的网站` : '';
    const other = num(l.citesOther) > 0 ? `，别的类型 ${l.citesOther} 处` : '';
    const how = isNum(l.cites) || isNum(l.links) ? `（接口标出的引用 ${num(l.cites)} 处${other}；她写的链接 ${num(l.links)} 个${links}）` : '';
    return `搜了 ${made} 次，失败 ${num(l.failed ?? l.errors)} 次，结果 ${num(l.results)} 条，回复引用了 ${num(l.count)} 个来源${how}${runs}`;
  },
  search_call: (l) => {
    if (l.status === 'ok') return `搜索：搜到了，${num(l.count)} 个来源${took(l)}`;
    // A call that went out has a duration, and its reason is how the call ended; any other is why none went.
    const ran = isNum(l.durationMs);
    const why = l.reason && l.reason !== l.status ? `（${say(ran ? CALL_REASONS : SEARCH_REASONS, l.reason)}${ran ? http({ httpStatus: l.httpStatus }) : ''}）` : '';
    return `搜索：${SEARCH_STATUS[l.status] ?? code(l.status)}${why}${took(l)}`;
  },
  search_retry_hold: (l) => (l.state === 'held' ? '搜索第一次没连上，再试一次' : `搜索第一次没连上，没有再试：${say(SEARCH_REASONS, l.reason)}`),
  // A line with no state is an older build's, which paused for every kind.
  search_query_flagged: (l) => (l.state === 'noted' ? `搜索词提醒：${many(SEARCH_REASONS, l.reason)}（只记一条，搜索照常）` : `搜索已暂停：${many(SEARCH_REASONS, l.reason)}`),
  search_error: () => '搜索这一步出错',
  search_note_missing: () => '搜索说明文件读不了，按没有搜索回答',
  image_read: (l) => {
    const which = l.kind === 'quoted' ? '引用的图' : l.kind === 'own' ? '自己带的图' : num(l.count) > 1 ? `${l.count} 张图` : '图片';
    const size = isNum(l.bytes) ? `，${Math.max(1, Math.round(l.bytes / 1024))} KB` : '';
    const host = l.reason === 'host' && l.host ? `：${code(l.host)}` : '';
    return `${which}：${say(IMAGE_STATES, l.state)}${l.reason ? `（${say(IMAGE_REASONS, l.reason)}${host}${isNum(l.httpStatus) ? `，HTTP ${l.httpStatus}` : ''}）` : ''}${size}`;
  },
  image_error: () => '读图这一步出错',
  image_left_out: () => '内容太长，去掉了一张图',
  image_note_missing: () => '看图说明文件读不了，没有带图',
  tone_note_missing: () => '风趣语气的文字读不了，这次按稳重回答',
  turn_start: (l) => `开始回答${l.kind === 'images' ? `，带 ${num(l.count)} 张图` : ''}`,
  paid_trial: (l) => {
    if (l.state === 'started') return '付费暂停中，放这一条过去试模型接口好了没有（不带搜索）';
    if (l.state === 'resumed') return '付费暂停已解除';
    // Another reason: the trial may well have been answered, and what it brought (no usage, a price nobody expected, a
    // limit) paused in its turn.
    if (l.reason && l.reason !== 'provider_fail') return `试过了，但付费现在因为别的原因暂停（${code(l.reason)}）`;
    return `没试成，付费还在暂停${l.reason ? `（${code(l.reason)}）` : ''}`;
  },
  settle_http_error: (l) => `模型接口返回错误${isNum(l.httpStatus) ? `（HTTP ${l.httpStatus}）` : ''}，没有用量，这次记 0`,
  turn_expired: () => '剩下的时间不够回答，没有发请求',
  turn_refused: (l) => (l.reason === 'request' ? '型号的设置不能用，没有发请求' : say(EVENT_REASONS, l.reason)),
  retry_hold: (l) => (l.state === 'held' ? '模型接口第一次没连上，再试一次' : `模型接口第一次没连上，没有再试：${refusedWhy(l.reason)}`),
  turn_model: (l) => {
    if (l.kind === 'ok') return `模型答完${l.model ? `：${code(l.model)}` : ''}${took(l)}${l.state ? `，${STOP_TEXT[l.state] ?? code(l.state)}` : ''}`;
    return `模型没有给出回复：${l.reason ? say(CALL_REASONS, l.reason) : code(l.kind)}${http(l)}${l.error_type ? `，${code(l.error_type)}` : ''}${took(l)}`;
  },
  turn_usage: (l) => {
    const input = num(l.inputTokens) + num(l.cacheReadTokens) + num(l.cacheWriteTokens);
    return `用量：输入 ${input} token${input > 0 ? `（${Math.round((num(l.cacheReadTokens) / input) * 100)}% 读自缓存）` : ''}，输出 ${num(l.outputTokens)} token`;
  },
  turn_length: () => '回复写到输出上限，后面被截断',
  turn_empty: () => '模型给了空的答复',
  turn_trimmed: () => '这一轮的输入太长，先试着缩短她上一条回答和引用的内容（有的话）',
  // On an inline search's turn the reason says which signal named the sources; older lines say citations for both. The
  // count is of addresses in her sentences that went out as the site's name.
  turn_source: (l) => `${l.state === 'used'
    ? `末尾加了来源${Object.hasOwn(SOURCE_BY_TEXT, l.reason ?? '') ? `（${SOURCE_BY_TEXT[l.reason]}）` : ''}`
    : '没有加来源（回复没有引用或没用到）'}${num(l.count) > 0 ? `；句子里有 ${l.count} 处网址换成了网站名称` : ''}`,
  turn_abandoned: () => '到期限还没答完，不再等',
  dispatch_error: () => '调用模型这一步出错',
  exit_policy_drop: (l) => `内容检查没通过（规则 ${code(l.ruleId)}）`,
  exit_wait: (l) => `等 QQ 的发送空位${took(l)}（${say(SEND_REASONS, l.reason)}）`,
  // A usage warning that was not added is not a reply that was not sent: the reply itself went on as usual.
  exit_drop: (l) => (String(l.reason ?? '').startsWith('usage_warn_') ? `${say(SEND_REASONS, l.reason)}；回复照常` : `没有发出：${say(SEND_REASONS, l.reason)}`),
  // The other states are in the sends below.
  exit_post: (l) => (l.state === 'not_connected' ? `第 ${num(l.attempt)} 次连 QQ 没连上` : null),
  fixed_line: (l) => `固定说明“${LINE_TEXT[l.kind] ?? code(l.kind)}”：${sentOrWhy(l, '已发出')}`,
  command_ack: (l) => `命令回执：${sentOrWhy(l, '已发出')}`,
  notice_send: (l) => `群告知：${l.state === 'sent' ? '已发完' : sentOrWhy(l, '没有发完')}`,
  notice_remind: (l) => `未告知的提醒：${sentOrWhy(l, '已发出')}`,
  // The once-a-day usage warning was on this answer (gate.js, exit.js settleUsageWarn): what became of its part.
  usage_warn: (l) => USAGE_WARN_TEXT[l.state] ?? `回复末尾加了用量提醒：代码 ${code(l.state)}`,
  turn_end: (l) => `这一轮结束${took(l) ? `，共 ${seconds(l.durationMs)}` : ''}`,
};

/** One log line as a step, or null for one that adds nothing. An event with no sentence shows its own codes. */
export function stepOf(l) {
  if (QUIET.has(l.event)) return null;
  if (Object.hasOwn(STEPS, l.event)) return STEPS[l.event](l);
  return ['event', 'state', 'reason'].filter((k) => typeof l[k] === 'string').map((k) => (k === 'event' ? code(l[k]) : `${k}=${code(l[k])}`)).join(' ');
}

const SEND_KIND = { reply: '回复', reply_url_stripped: '回复（去掉网址重发）', fixed_line: '固定说明', command_ack: '命令回执', notice: '群告知' };
const SEND_STATE = { pending: '还没发', sending: '正在发', sent: '已发出', failed: '没发出去', uncertain: '结果不确定', aborted: '没有发' };
const CATEGORY = { decision: '判定', reply: '回复', reply_retry: '回复（重试）', search: '搜索', search_retry: '搜索（重试）', adjustment: '迟到的用量' };

function moneyLine(r) {
  const what = `${CATEGORY[r.category] ?? code(r.category)}${r.model ? `（${code(r.model)}）` : ''}`;
  if (r.status === 'released') return `${what}：没有用，预留已退回`;
  if (r.status === 'settled') return `${what}：${usd(num(r.micros))}`;
  return `${what}：${usd(num(r.micros))}，${r.status === 'held' ? '还在预留' : '没收到用量，按预留计'}`;
}

// How to lift the paid pause in force now, as clo status explains it.
function paidNext(control, provider) {
  const reason = control.get('paid_paused');
  if (provider && control.has(hardCapPauseKey(provider))) return `现在还在暂停（${HARD_CAP_PAUSE}）：先 clo status 看原因，dry-run 且进程停止后重新 clo ack hard-cap`;
  if (!reason) return '现在已经不在暂停。';
  if (reason === 'usage_missing' || reason === 'crash_unsettled') return `现在还在暂停（${code(reason)}）：clo budget accept-unsettled`;
  if (reason === 'provider_fail' && provider === 'anthropic') return '现在还在暂停（provider_fail）：clo status 看她什么时候自己再试，答上来就恢复；不想等就 clo budget clear-pause（有没收到用量的记录时先 clo budget accept-unsettled）';
  if (['openrouter_credits', 'usage_unavailable', ...OWNER_CLEARED_PROVIDER_PAUSES].includes(reason)) {
    return `现在还在暂停（${code(reason)}）：先 clo status 看原因，处理完再 clo budget clear-pause`;
  }
  return `现在还在暂停（${code(reason)}）：clo status 看怎么解除`;
}

/** What to run next about this ending, or null. */
export function nextOf(ev, { control, label, provider = null }) {
  const group = label && /\s/.test(label) ? `"${label}"` : label ?? '<群>';
  const setGroup = (flag) => `clo group set ${group} ${flag} on`;
  if (isOpen(ev)) return null;
  if (ev.state === 'policy_dropped') return /^(?:leak\.|check_error$)/.test(ev.reason ?? '') ? null : 'clo policy rules（看这条规则）';
  if (ev.state === 'merged') return ev.mergedInto ? `clo why ${shortKey(ev.mergedInto)}（并到的那一条）` : null;
  if (ev.state === 'dry_run') return 'clo mode live（要真的回复时）';
  switch (ev.reason) {
    case 'paused':
      if (control.has('terminal_close')) return 'QQ 关闭了机器人的连接：先处理平台那边的事，再 clo ack terminal，然后启动';
      if (control.has('global_paused')) return 'clo resume --all';
      return control.has(`group_paused:${ev.groupKey}`) ? `clo resume --group ${group}` : '现在已经不在暂停。';
    case 'group_error': return control.has(`group_paused:${ev.groupKey}`) ? `先查清群里的原因，再 clo resume --group ${group}` : 'clo alerts list';
    case 'interject_latch': return control.has('interject_paused') ? 'clo resume --interject' : '现在已经不在暂停。';
    case 'paid_paused': return paidNext(control, provider);
    case 'budget': return 'clo budget show';
    case 'notice_pending': case 'notice_reminded': return '在这个群里 @ 她发 /clo notice，或你自己告知后 clo group notice-done';
    case 'sender_rate': return 'clo config set limits.repliesPerPersonPerHour <次数>（要放宽时）';
    case 'name_off': return `${setGroup('--name-mention')}（要打开时）`;
    case 'interject_off': return `${setGroup('--interject')}（要打开时）`;
    case 'quiet': return 'clo config show quietHours';
    case 'cooldown': case 'hour': case 'day': return 'clo config show interject';
    case 'admission': return 'clo group list';
    case 'decision_paused': return 'clo status';
    case 'input_bound': return 'clo config show claudeModel';
    case 'model': return 'clo model show';
    case 'policy_sentinel': case 'no_effective': case 'unavailable': return 'clo doctor';
    case 'host_error': case 'not_sent': case 'gate_error': case 'exit_refused': case 'platform_violation': case 'send_not_connected': return 'clo status';
    case 'cmd_non_owner': return `clo owner add ${group} --id <成员ID>（要让这个人能用命令时）`;
    default: return null;
  }
}

function findEvent(events, wanted, days) {
  // The printed mark has 8 characters and may be digits alone, so a longer number is one only where such a row exists.
  if (/^\d{1,7}$/.test(wanted) && (wanted.length <= 4 || Number(wanted) <= events.length)) {
    const ev = events.find((e) => e.n === Number(wanted));
    if (!ev) throw new CliError(`没有第 ${Number(wanted)} 条，现在一共有 ${events.length} 条记录。${noRow(days)}`);
    return ev;
  }
  if (!/^[0-9a-f]{4,64}$/.test(wanted)) throw new CliError(`编号要写数字，标记要写列表方括号里的至少 ${PREFIX_MIN} 位。${USAGE}`);
  const found = events.filter((e) => e.key.startsWith(wanted));
  if (found.length === 0) throw new CliError(`没有这个标记的记录。${noRow(days)}`);
  if (found.length > 1) throw new CliError(`有 ${found.length} 条记录以它开头，多写几位：${found.slice(-5).map((e) => code(e.key.slice(0, wanted.length + 4))).join('、')}`);
  return found[0];
}

function showOne(ctx, db, set, wanted) {
  const ev = findEvent(loadEvents(db), wanted, set.eventDays);
  const names = groupNames(db, set.cfg);
  const cost = loadCosts(db).get(ev.key);
  const send = loadSends(db).get(ev.key);
  const control = new Map(db.prepare('SELECT key, value FROM control').all().map((r) => [r.key, r.value]));
  const { lines, since } = readLog(ctx.paths, (row) => row.includes(ev.key));
  const mine = lines.filter((l) => l.eventKey === ev.key);
  // turn_model says it too once the line has a stop reason.
  const cutSaid = mine.some((l) => l.event === 'turn_model' && l.state === 'length');

  ctx.out(`第 ${ev.n} 条 [${shortKey(ev.key)}]  ${clock(ev.at)}（上海时间）  ${groupName(names, ev.groupKey)}  ${KIND_TEXT[kindOf(ev, cost)]}`);
  ctx.out(`结果：${outcomeOf(ev, send)}`);
  ctx.out(`花费：${costText(cost)}`);
  ctx.out('经过：');
  ctx.out(`  ${timeOf(ev.at)}  收到`);
  // A quoted picture is not kept as text, but she was shown it.
  const sawQuoted = mine.some((l) => l.event === 'image_read' && l.kind === 'quoted' && l.state === 'ok');
  for (const l of mine) {
    const said = (cutSaid && l.event === 'turn_length') || (sawQuoted && l.event === 'quote' && l.state === 'none');
    const text = said ? null : stepOf(l);
    if (text) ctx.out(`  ${timeOf(l.t)}  ${text}`);
  }
  if (mine.length === 0) ctx.out(since === null ? '  （没有日志文件，只能看到下面这些记录）' : '  （日志里没有这条消息的记录，可能已经轮转删掉）');

  const sends = db.prepare('SELECT kind, part, state, qq_code FROM sends WHERE event_key=? ORDER BY msg_seq').all(ev.key);
  if (sends.length) ctx.out('发送：');
  for (const s of sends) ctx.out(`  ${SEND_KIND[s.kind] ?? code(s.kind)}，第 ${s.part + 1} 段：${SEND_STATE[s.state] ?? code(s.state)}${isNum(s.qq_code) ? `（QQ 错误码 ${s.qq_code}）` : ''}`);

  const money = db.prepare(`SELECT category, status, model, ${COST_SQL} AS micros FROM reservations WHERE event_key=? ORDER BY created_at, rowid`).all(ev.key);
  if (money.length) ctx.out(set.provider === 'anthropic' ? '费用（本机估算）：' : '费用：');
  // A turn that may search holds one row per search it could make, and gives most of them back.
  const paid = new Map();
  for (const r of money) paid.set(moneyLine(r), (paid.get(moneyLine(r)) ?? 0) + 1);
  for (const [text, n] of paid) ctx.out(`  ${text}${n > 1 ? `（这样的 ${n} 笔）` : ''}`);

  const alerts = db.prepare('SELECT at, kind, detail FROM alerts WHERE instr(detail, ?) > 0 ORDER BY id').all(ev.key).filter((a) => !FOLDED_ALERT.test(a.kind));
  if (alerts.length) ctx.out('告警：');
  for (const a of alerts) ctx.out(`  ${timeOf(a.at)}  ${say(ALERT_TEXT, a.kind)}`);

  const next = [nextOf(ev, { control, label: names.get(ev.groupKey) ?? null, provider: set.provider })];
  if (mine.some((l) => l.event === 'image_read' && l.reason === 'host')) next.push("clo config set images.hosts '[\"<上面的图片域名>\"]'（要允许这个域名时，已有的也要一起写上）");
  if (mine.some((l) => l.event === 'image_read' && l.state === 'limited')) next.push('clo config set limits.picturesPerPersonPerHour <次数>（要放宽看图时）');
  if (mine.some((l) => l.event.startsWith('search_') && (l.reason === 'search_paused' || (l.event === 'search_query_flagged' && l.state !== 'noted'))) && control.has(SEARCH_PAUSE_KEY)) {
    next.push('先 clo search show 看原因，再 clo budget clear-search-pause');
  }
  for (const text of next) if (text) ctx.out(`下一步：${text}`);
  return 0;
}

export function cmdWhy(ctx, { positional, flags }) {
  if (positional.length > 1) throw new CliError(USAGE);
  const set = settingsOf(ctx);
  const n = wholeFlag(flags, '--n', { def: SHOWN_DEFAULT, min: 1, max: SHOWN_MAX });
  let groupId = null;
  if (flags['--group'] !== undefined) {
    if (typeof flags['--group'] !== 'string') throw new CliError(USAGE);
    if (!set.cfg) throw new CliError('config.json 读不了，不能按群名筛选。');
    groupId = groupByLabel(set.cfg, flags['--group']).id;
  }
  return withJournal(ctx, (db) => {
    if (db === null) {
      ctx.out('还没有数据库（可洛第一次启动时创建），没有消息记录可看。');
      return 0;
    }
    if (positional.length === 1) return showOne(ctx, db, set, positional[0].toLowerCase());
    const salt = db.prepare("SELECT value FROM meta WHERE key='hmac_salt'").get().value;
    return list(ctx, db, set, { n, unanswered: flags['--unanswered'] === true, groupKey: groupId === null ? null : hmacKey(salt, groupId) });
  });
}
