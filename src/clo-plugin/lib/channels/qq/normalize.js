// Turns a copied raw QQ gateway payload into an InboundEvent. It never sees the SDK object or the connection.
// <@...> tags, which hold IDs, never leave this file. Display names stop here too, with one exception: author.username of
// a group event whose group has the switch on, passed unchecked as displayNameRaw for the gate to sanitize or drop.
// mentions[].username never leaves. Picture addresses stop here as well, unless the group reads pictures (images).
// The text QQ attaches to a quote leaves as quoteElemText, for the gate's quoted-line lookup: a key for comparing
// against the group's memory, and, when the memory has no such line, the quoted line itself for the primary turn.
const TAG = /<@!?([^<>\s]*)>/g;
const ALL_WORD = '@所有人';
const OTHER_WORD = '@群友';
const GROUP_EVENTS = new Set(['GROUP_AT_MESSAGE_CREATE', 'GROUP_MESSAGE_CREATE']);

function placeholderFor(att) {
  const type = String(att?.content_type ?? '').toLowerCase();
  if (type.startsWith('image/') || type === 'image') return '[图片]';
  if (type.startsWith('audio/') || type === 'voice') return '[语音]';
  if (type.startsWith('video/') || type === 'video') return '[视频]';
  if (type || att?.filename) return '[文件]';
  return '[非文字消息]';
}

// Top-level attachments can be empty on type 103, with the real ones under msg_elements.
function placeholdersOf(raw) {
  const out = [];
  const add = (list) => {
    for (const att of Array.isArray(list) ? list : []) {
      const p = placeholderFor(att);
      if (!out.includes(p)) out.push(p);
    }
  };
  add(raw.attachments);
  for (const el of Array.isArray(raw.msg_elements) ? raw.msg_elements : []) add(el?.attachments);
  return out;
}

// The message's own pictures (the top-level attachments), then those of the message it quotes: type 103, whose first
// element is that message. QQ is reported to send a plain @ as 103 now and then with the message before it attached,
// and nothing here can tell the two apart, so the model hears "quoted, or the message before".
const MAX_IMAGES = 8;
function imagesOf(raw) {
  const out = [];
  const add = (list, from) => {
    for (const att of Array.isArray(list) ? list : []) {
      if (placeholderFor(att) !== '[图片]' || out.length >= MAX_IMAGES) continue;
      const url = typeof att.url === 'string' ? att.url : '';
      if (url && out.some((i) => i.url === url)) continue;
      out.push({ from, url });
    }
  };
  add(raw.attachments, 'own');
  if (raw.message_type === 103 && Array.isArray(raw.msg_elements)) add(raw.msg_elements[0]?.attachments, 'quoted');
  return out;
}

function sceneValue(raw, name) {
  const ext = raw.message_scene?.ext;
  if (!Array.isArray(ext)) return null;
  const prefix = `${name}=`;
  for (const entry of ext) {
    if (typeof entry === 'string' && entry.startsWith(prefix) && entry.length > prefix.length) return entry.slice(prefix.length);
  }
  return null;
}

// Type 103 with an element list only. quoteElemIdx: the index of the first element that carries one, which is what the
// official SDK takes for the quoted message; a second key for the quoted-line lookup, never for reply-to-bot.
// quoteShape: fixed flags for the log, as "n2,i0,c1,a0,x0": the count of elements (9 at most), the place of that first
// element or "-", and whether element 0 has content, attachments and a nested element list. Presence only.
// quoteElemText: the text of element 0, for the quoted-line lookup alone (gate.js quotedOf). First as a key to find a
// member's line in the group's memory when both indexes miss (owner's decision, 2026-12-24, compare only). Then, when
// the memory has no such line, as the quoted line itself (owner's decision, 2026-12-24: "允许读附带原文"): the gate
// checks it against the local rules and gives it to the primary turn, marked as QQ's attachment. It stays on the event
// in memory. It is never logged, stored or put in the group's memory, it is not measured for the log, and the decision
// model never gets it. The same tag stripping as the body, trimmed; null when empty or over QUOTE_TEXT_MAX characters.
// Nothing else of an element's text is used.
const QUOTE_TEXT_MAX = 4000;
function quoteElemTextOf(first, mentions, eventType) {
  if (typeof first?.content !== 'string') return null;
  const text = stripTags(first.content, mentions, eventType).trim();
  return text !== '' && text.length <= QUOTE_TEXT_MAX ? text : null;
}

function quoteElements(raw, mentions, eventType) {
  if (raw.message_type !== 103 || !Array.isArray(raw.msg_elements)) return { quoteElemIdx: null, quoteShape: null, quoteElemText: null };
  const els = raw.msg_elements;
  const at = els.findIndex((el) => typeof el?.msg_idx === 'string' && el.msg_idx !== '');
  const first = els[0];
  const flag = (yes) => (yes ? 1 : 0);
  const shape = [
    `n${Math.min(els.length, 9)}`,
    `i${at === -1 ? '-' : Math.min(at, 9)}`,
    `c${flag(typeof first?.content === 'string' && first.content !== '')}`,
    `a${flag(Array.isArray(first?.attachments) && first.attachments.length > 0)}`,
    `x${flag(Array.isArray(first?.msg_elements))}`,
  ];
  return { quoteElemIdx: at === -1 ? null : els[at].msg_idx, quoteShape: shape.join(','), quoteElemText: quoteElemTextOf(first, mentions, eventType) };
}

// The names in message_scene.ext, for the log: the text before "=", and only one that looks like a field name. Never a
// value. Kept short enough for one log value.
const EXT_NAME = /^[a-z_]{1,24}$/;
const EXT_NAMES_MAX = 6;
const EXT_NAMES_CHARS = 96;
function extNames(raw) {
  const ext = raw.message_scene?.ext;
  const names = [];
  let chars = 0;
  for (const entry of Array.isArray(ext) ? ext : []) {
    const eq = typeof entry === 'string' ? entry.indexOf('=') : -1;
    if (eq < 1 || !EXT_NAME.test(entry.slice(0, eq))) continue;
    if (names.length >= EXT_NAMES_MAX || chars + eq + 1 > EXT_NAMES_CHARS) break;
    names.push(entry.slice(0, eq));
    chars += eq + 1;
  }
  return names.join(',');
}

function stripTags(content, mentions, eventType) {
  const you = new Set();
  for (const m of mentions) {
    if (m?.scope === 'single' && m?.is_you === true) {
      for (const id of [m.id, m.member_openid, m.user_openid]) if (id) you.add(id);
    }
  }
  return content.replace(TAG, (_all, id) => {
    if (id.toLowerCase() === 'all') return ALL_WORD;
    if (you.has(id)) return '';
    // A full-message-off @ names only the bot. An ID we cannot place is never kept.
    return eventType === 'GROUP_AT_MESSAGE_CREATE' ? '' : OTHER_WORD;
  });
}

function parseTime(raw) {
  if (typeof raw.timestamp !== 'string') return null;
  const ms = Date.parse(raw.timestamp);
  return Number.isFinite(ms) ? ms : null;
}

function build(eventType, raw, { kind, conversationId, senderId, receivedAt, isRealAt, mentions }) {
  const content = typeof raw.content === 'string' ? raw.content : '';
  const body = stripTags(content, mentions, eventType).trim();
  const placeholders = placeholdersOf(raw);
  if (!body && placeholders.length === 0 && raw.message_type !== undefined && raw.message_type !== 0) placeholders.push('[非文字消息]');
  const said = body.split(OTHER_WORD).join('').split(ALL_WORD).join('').trim();
  return {
    kind,
    eventType,
    messageId: raw.id,
    conversationId: conversationId ?? null,
    senderId: senderId ?? null,
    senderIsBot: raw.author?.bot === true,
    text: [body, ...placeholders].filter(Boolean).join(' '),
    // The person's own words alone, for commands: a quoted picture must not turn /stop into other text.
    body,
    hasUserText: said.length > 0,
    placeholders,
    timestampMs: parseTime(raw),
    receivedAt,
    isRealAt,
    mentionsAll: mentions.some((m) => m?.scope === 'all') || /<@all>/i.test(content),
    mentionsOther: mentions.some((m) => m?.scope === 'single' && m?.is_you !== true),
    ambiguousMention: mentions.some((m) => m?.bot === true && m?.is_you !== true),
    refMsgIdx: sceneValue(raw, 'ref_msg_idx'),
    msgIdx: sceneValue(raw, 'msg_idx'),
    msgType: typeof raw.message_type === 'number' ? raw.message_type : null,
  };
}

export function normalize(eventType, raw, { receivedAt = Date.now(), keepDisplayName = () => false, keepImages = () => false } = {}) {
  if (raw === null || typeof raw !== 'object') return null;
  const mentions = Array.isArray(raw.mentions) ? raw.mentions : [];
  if (GROUP_EVENTS.has(eventType)) {
    const evt = build(eventType, raw, {
      kind: 'group',
      conversationId: raw.group_openid,
      senderId: raw.author?.member_openid,
      receivedAt,
      mentions,
      isRealAt: eventType === 'GROUP_AT_MESSAGE_CREATE' || mentions.some((m) => m?.scope === 'single' && m?.is_you === true),
    });
    Object.assign(evt, quoteElements(raw, mentions, eventType), { extKeys: extNames(raw) });
    if (typeof raw.author?.username === 'string' && keepDisplayName(raw.group_openid) === true) evt.displayNameRaw = raw.author.username;
    if (keepImages(raw.group_openid) === true) {
      const images = imagesOf(raw);
      if (images.length > 0) evt.images = images;
    }
    return evt;
  }
  if (eventType === 'C2C_MESSAGE_CREATE') {
    const senderId = raw.author?.user_openid;
    // A private message gets one fixed line and nothing else (gate.js directNotice), so its words, pictures, quote and
    // indexes are left behind here: only who sent it, which message it is and when.
    const bare = { id: raw.id, timestamp: raw.timestamp, author: raw.author };
    return build(eventType, bare, { kind: 'direct', conversationId: senderId, senderId, receivedAt, mentions: [], isRealAt: false });
  }
  return null;
}
