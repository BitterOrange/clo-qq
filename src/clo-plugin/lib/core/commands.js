// Owner commands, group scope only. Parsing is pure. Ack strings are fixed text and carry no state
// beyond mode and pause: no cost, token, model or session key ever reaches a group from here. The one exception is
// /clo usage (user's decision, 2026-12-21): anyone in a listed group may ask it, and it shows what is left of today's
// budget as percentages and the searches left as a count, never an amount of money.
const KNOWN = new Set(['clo', 'status', 'new', 'reset', 'stop']);

const ACKS = {
  pauseGroup: '本群已暂停。',
  pauseAll: '已全部暂停。',
  resumeGroup: '本群已恢复。',
  resumeAll: '已全部恢复。',
  resumeInterject: '已恢复插话。',
  '/new': '已开始新的对话。',
  '/reset': '已重置本群对话。',
  '/stop': '已停止当前回复。',
  paired: '本群已加入，还没有告知群友。请 owner @我 发 /clo notice 告知；告知之前，我在这里只回 owner 的命令和 /clo notice。',
  pairListed: '本群已经在名单里。',
  pairListedUntold: '本群已经在名单里，还没有告知群友。请 owner @我 发 /clo notice 告知。',
  usageOut: '我的用量额度用完了，暂时不能回答。等额度恢复，再来问我吧。',
  noticePending: '本群还没有告知群友，我暂时不能回话。请本群的 owner @我 发 /clo notice 告知。',
};

const MODE_LABEL = { live: '正常运行', 'dry-run': '试运行' };

// The fixed ack of /new, /reset or /stop.
export const commandAck = (command) => ACKS[command];
// Every acknowledgement text, for the check that an owner's rule cannot stop one (src/cli/policy-rules.mjs). The usage
// line is built from numbers, so a sample of each of its shapes stands for it.
export const allCommandAcks = () => [
  ...Object.values(ACKS),
  usageText({ addressed: 62, named: 50, interject: 0, month: 70, search: { left: 8, perDay: 20, spent: false } }),
  usageText({ addressed: 0, named: 0, interject: 0, month: null, search: { left: 0, perDay: 20, spent: true } }),
];

// The /clo usage line: what is left of today's lines, in whole percent, and of today's searches. month: what is left of
// the month's budget in percent, or null without one. search: null with search off for the group.
export function usageText({ addressed, named, interject, month = null, search = null }) {
  const parts = [`今日额度剩余：@（全部）${addressed}%，点名 ${named}%，插话 ${interject}%`];
  if (search) parts.push(search.spent ? `搜索今天的额度已用完（次数还剩 ${search.left}/${search.perDay}）` : `搜索还剩 ${search.left}/${search.perDay} 次`);
  if (month !== null) parts.push(`本月预算剩余 ${month}%`);
  return `${parts.join('；')}。`;
}

// /clo usage while the provider's limit or balance is used up: today's own lines would say there is room.
export const usageOutText = () => ACKS.usageOut;

// Whole percent of a line still unspent, 0 to 100. A line of 0 has nothing left.
export const leftPct = (line, used) => (line > 0 ? Math.max(0, Math.min(100, Math.floor(((line - used) * 100) / line))) : 0);

// Invisible characters and full-width forms cannot hide a command from the owner check.
export function parseCommand(text) {
  const clean = String(text ?? '').normalize('NFKC').replace(/\p{Cf}/gu, '').trim();
  const m = /^\/(\S*)\s*([\s\S]*)$/u.exec(clean);
  if (!m) return null;
  const first = m[1].toLowerCase();
  const name = KNOWN.has(first) ? first : 'other';
  const args = m[2].split(/\s+/u).filter(Boolean);
  return { name, args, standalone: args.length === 0 };
}

// 'local' changes or reads pause state here. 'gate' is /new, /reset and /stop, which the gate carries out itself.
// 'notice' is /clo notice: the gate sends the fixed group notice through the exit.
// 'usage' is /clo usage: anyone in a listed group may ask it (gate.js runUsage).
// 'pair' is /clo pair <code> (clo group pair): from a group not on the list the gate hands the code to the store; in a
// listed group an owner's gets a fixed ack only.
export function commandRoute(cmd) {
  if (cmd.name === 'new' || cmd.name === 'reset' || cmd.name === 'stop') return cmd.standalone ? 'gate' : 'unknown';
  if (cmd.name === 'status') return cmd.standalone ? 'local' : 'unknown';
  if (cmd.name !== 'clo') return 'unknown';
  const [verb, arg, extra] = cmd.args.map((a) => a.toLowerCase());
  if (extra !== undefined) return 'unknown';
  if (verb === 'status') return arg === undefined ? 'local' : 'unknown';
  if (verb === 'notice') return arg === undefined ? 'notice' : 'unknown';
  if (verb === 'usage') return arg === undefined ? 'usage' : 'unknown';
  if (verb === 'pair') return arg === undefined ? 'unknown' : 'pair';
  if (verb === 'pause') return arg === undefined || arg === 'all' ? 'local' : 'unknown';
  if (verb === 'resume') return arg === undefined || arg === 'all' || arg === 'interject' ? 'local' : 'unknown';
  return 'unknown';
}

// Only a listed owner command is a command. Any other slash text is ordinary text, so a
// member's words that happen to start with a slash go through the normal triggers.
export function listedCommand(text) {
  const cmd = parseCommand(text);
  return cmd && commandRoute(cmd) !== 'unknown' ? cmd : null;
}

// The code of a /clo pair message, or null. Lower case is fine: commandRoute lowers its own copy only.
export function pairCodeIn(text) {
  const cmd = parseCommand(text);
  if (!cmd || cmd.name !== 'clo' || commandRoute(cmd) !== 'pair') return null;
  return cmd.args[1];
}

// The ack of an owner's /clo pair in a listed group: paired when it is the message that just added the group.
export const pairAck = (paired, noticed) => (paired ? ACKS.paired : noticed ? ACKS.pairListed : ACKS.pairListedUntold);
// What a real @ or a reply to her gets in a group not yet told (decision of 2026-12-17), at most once per group per
// NOTICE_REMIND_MS (gate.js).
export const noticePendingAck = () => ACKS.noticePending;

// noticed: whether this group counts as told (notice.js groupNoticed).
export function runLocalCommand(cmd, { store, groupKey, effective, noticed = false }) {
  const [verb, arg] = cmd.name === 'status' ? ['status'] : cmd.args.map((a) => a.toLowerCase());
  if (verb === 'status') {
    const p = store.pauseState(groupKey);
    return { ackText: `模式：${MODE_LABEL[effective.mode] ?? effective.mode}。本群：${p.global || p.group ? '已暂停' : '未暂停'}，${noticed ? '已告知' : '未告知'}。` };
  }
  if (verb === 'pause') {
    if (arg === 'all') {
      store.setControl('global_paused', '1', 'owner');
      return { ackText: ACKS.pauseAll };
    }
    store.setControl(`group_paused:${groupKey}`, '1', 'owner');
    return { ackText: ACKS.pauseGroup };
  }
  if (verb === 'resume') {
    if (arg === 'all') {
      store.delControl('global_paused');
      return { ackText: ACKS.resumeAll };
    }
    if (arg === 'interject') {
      store.delControl('interject_paused');
      return { ackText: ACKS.resumeInterject };
    }
    store.delControl(`group_paused:${groupKey}`);
    return { ackText: ACKS.resumeGroup };
  }
  throw new Error('runLocalCommand: not a local command');
}
