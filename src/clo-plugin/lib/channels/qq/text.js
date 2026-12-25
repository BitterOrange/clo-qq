// Pure outbound text shaping. The exit checks the policy on the model's text and again on the result of
// shapeForQq, because removing markup can join what the markup split. Code keeps its characters, so the
// result can still hold markup that splits a match; checkFormForQq is the form with none left.
import { findUrls, foldedRemove, isWholeUrl, replaceUrls, urlKey } from '../../core/urls.js';

// The dot of a list number at the start of a line ends nothing.
const SENTENCE_END = /[。！？!?…]+["'”’）)】》]*|(?<!^[ \t]*\d{1,9})\.(?=\s|$)/gm;
const MD_LINK = /!?\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"\n]*")?\)/g;
// <@all>, <@ID>, spaced forms and the official plugin's tags. Whether QQ renders them from msg_type 0 is
// not known, so none of them leaves.
const MENTION_TAGS = [/<\s*@[^<>]*>/gu, /<\s*\/?\s*qqbot-at-[^<>]*>/giu];
export const URL_REMOVED = '[链接已移除]';
const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;
const ONE_LINE_FENCE = /^\s*(`{3,}|~{3,})\s*(.*?\S)\s*(`{3,}|~{3,})\s*$/;
const FENCE_INFO = /^[A-Za-z0-9_+.#-]*$/;
const INLINE_CODE = /`([^`\n]+)`/g;
const HELD = /\0(\d+)\0/g;
// TLD words that are not also ordinary method names, as net in self.net(x) or info in df.info() are. They
// also count before another label, as in evil.com.hk.
const HOST_ONLY = /\.(?:com|org|edu|gov|cn)(?:\.|$)/;
const BARE_HOST = /^(?:[a-z0-9-]+\.)+[a-z0-9-]+$/;
const CIDR = /^(?:\d{1,3}\.){3}\d{1,3}\/(?:[12]?\d|3[0-2])$/;
const PATH_START = /[/?#]/;

// An ASCII argument list closed on the same line. "evil.xyz(官网)" is a note beside a link, and the path in
// "evil.xyz()/pay" continues an address; neither is a call. Other text may follow, as in df.info().head().
function callFollows(source, at) {
  if (source[at] !== '(') return false;
  let depth = 0;
  for (let i = at; i < source.length; i += 1) {
    const code = source.charCodeAt(i);
    if (code < 0x20 || code > 0x7e) return false;
    if (code === 0x28) depth += 1;
    if (code === 0x29) depth -= 1;
    if (depth === 0) return !PATH_START.test(source[i + 1] ?? '');
  }
  return false;
}

function stripMentionTags(text) {
  let out = text;
  for (let previous = null; previous !== out;) {
    previous = out;
    for (const tag of MENTION_TAGS) out = foldedRemove(out, tag);
  }
  return out;
}

const sameFence = (marker, line) => {
  const closing = /^\s*(`{3,}|~{3,})\s*$/.exec(line)?.[1];
  return Boolean(closing) && closing[0] === marker[0] && closing.length >= marker.length;
};

// Drops fence lines and passes each code line through keep. A fence that also carries text keeps the text:
// a whole block written on one line, or a command after an unclosed fence. A single word after a fence is
// the language name.
function unfence(text, keep) {
  const lines = text.split(/\r?\n/);
  const out = [];
  let open = null;
  lines.forEach((line, at) => {
    if (open) {
      const closes = sameFence(open, line);
      out.push(closes ? '' : keep(line));
      if (closes) open = null;
      return;
    }
    const one = ONE_LINE_FENCE.exec(line);
    if (one && one[1][0] === one[3][0]) {
      out.push(keep(one[2]));
      return;
    }
    const fence = FENCE.exec(line);
    if (!fence) {
      out.push(line);
      return;
    }
    const carried = fence[2].trim();
    if (FENCE_INFO.test(carried)) {
      out.push('');
      open = fence[1];
      return;
    }
    out.push(keep(carried));
    if (lines.slice(at + 1).some((later) => sameFence(fence[1], later))) open = fence[1];
  });
  return out.join('\n');
}

// A backslash before a Markdown mark is there for a renderer, and QQ has none: the mark alone goes out, and as a mark
// that is meant literally it takes no part in the steps after this one. Only where a command, a path or a regular
// expression would not use the same two characters: a backslash too many is ugly, one too few deletes other files
// ("del temp\*.tmp"). So: "\*" only as a pair around words that are not all ASCII, or between two numbers; "\#" and "\>"
// not where they could be a word of a command line; a bar only in a table (tableRow); brackets, "-", "+" and "!" never,
// which also leaves a text face its arm. A run of printable ASCII that has a drive letter or a backslash before a letter
// or digit stays as it is.
const ASCII_WORD = /[\x21-\x7e]+/g;
const BACKSLASH_TEXT = /[A-Za-z]:\\|\\[A-Za-z0-9]/;
const ESCAPED_MARK = /\\([_#~`>])/g;
const ESCAPED_LIST_DOT = /^(\s*\d{1,3})\\([.)])(?=\s)/gm;
const ESCAPED_TIMES = /(?<=(?<![A-Za-z0-9.\\/:_-])\d{1,9}(?:\.\d{1,9})? ?)\\\*(?= ?\d{1,9}(?:\.\d{1,9})?(?!\.?[A-Za-z0-9/_-]))/g;
const ESCAPED_STARS = /(?<![A-Za-z0-9./\\])((?:\\\*){1,3})([^\s*\\./](?:[^*\\\n./]*[^\s*\\./])?)((?:\\\*){1,3})(?![A-Za-z0-9./\\])/g;
const AFTER_ASCII = /[\x21-\x7e][ \t]$/;
function dropEscapes(text, hold) {
  const stars = (run) => hold(run.replaceAll('\\', ''));
  return text
    .replace(ESCAPED_LIST_DOT, '$1$2')
    .replace(ESCAPED_TIMES, stars)
    .replace(ESCAPED_STARS, (whole, open, words, close) => (/[^\0-\x7f]/.test(words) ? `${stars(open)}${words}${stars(close)}` : whole))
    .replace(ASCII_WORD, (word, at, all) => {
      if (!word.includes('\\') || BACKSLASH_TEXT.test(word)) return word;
      const inCommand = AFTER_ASCII.test(all.slice(Math.max(0, at - 2), at));
      return word.replace(ESCAPED_MARK, (whole, mark, i) => ((mark === '#' && i === 0 && inCommand) || (mark === '>' && (i > 0 || inCommand)) ? whole : hold(mark)));
    })
    // One that stays is no emphasis either: "-name \*log\*" goes out whole.
    .replace(/\\\*(?!\*)/g, (kept) => hold(kept));
}

// The row of dashes under a table's head. Only lines around one are a table: "a|b" in a sentence is not.
const TABLE_RULE = /^(?:\|\s*)?(?::?-{2,}:?|:-:?|-:)(?:\s*\|\s*(?::?-{2,}:?|:-:?|-:))*\s*\|?$/;
const isTableRule = (line) => line.includes('|') && TABLE_RULE.test(line.trim());
const LINE_BREAK_TAG = /<\s*br\s*\/?\s*>/gi;
const CELL_GAP = '\u3000';
// An empty cell keeps its place, so the ones after it still stand under their own heading.
const EMPTY_CELL = '—';
function tableRow(line) {
  const inner = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  return inner.split(/(?<!\\)\|/).map((cell) => cell.replaceAll('\\|', '|').replace(LINE_BREAK_TAG, ' ').trim() || EMPTY_CELL).join(CELL_GAP);
}

function plainTables(text) {
  if (!text.includes('|')) return text;
  const lines = text.split('\n');
  const out = [];
  let inTable = false;
  lines.forEach((line, at) => {
    if (isTableRule(line)) {
      inTable = true;
      return;
    }
    const head = !inTable && line.includes('|') && at + 1 < lines.length && isTableRule(lines[at + 1]);
    if (!line.includes('|')) inTable = false;
    out.push(head || inTable ? tableRow(line) : line);
  });
  return out.join('\n');
}

// A line of nothing but dashes, stars or equals signs: a rule, or the underline of a heading. Not underscores, which
// people also write as a blank to fill in. It stays under the last figure of a sum written out ("+ 34") and beside a line
// of dots and dashes, where it is Morse code.
const RULE_LINE = /^[ \t]*(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|={3,}[ \t]*)$/;
const SUM_LINE = /^[ \t]*[+−×÷x-][ \t]*\d[\d.,]*[ \t]*$/;
const MORSE_LINE = /^(?=.*\.)[.\- \t]+$/;
const dropRuleLines = (text) => text.split('\n').filter((line, at, all) => !RULE_LINE.test(line)
  || SUM_LINE.test(all[at - 1] ?? '') || MORSE_LINE.test(all[at - 1] ?? '') || MORSE_LINE.test(all[at + 1] ?? '')).join('\n');

// Simple tags, in pairs only: "a<b>c" and a sentence about the <b> tag keep theirs, and so does one about the pair ("放在
// <b> 和 </b> 之间", "<b>和</b>是一对"): what a pair is put around has no blank at its ends and is more than an "and". A
// line break tag with a blank on both sides is being talked about too. The innermost pair first, a few layers deep.
const TAG_PAIR = /<(b|i|u|strong|em)>((?:(?!<\/?\1>)[^]){0,2000}?)<\/\1>/gi;
const TALKED_ABOUT = /^[ \t]|[ \t]$|^(?:[和与跟及或、，,/]|以及|还有|and|or)$/;
const BREAK_IN_WORDS = /(?<=[^\n][ \t])(<\s*br\s*\/?\s*>)(?=[ \t]+\S)|<\s*br\s*\/?\s*>/gi;
const TAG_LAYERS = 4;
function dropTags(text) {
  let out = text.replace(BREAK_IN_WORDS, (_m, kept) => kept ?? '\n');
  for (let layer = 0; layer < TAG_LAYERS; layer += 1) {
    const next = out.replace(TAG_PAIR, (whole, _tag, inner) => (TALKED_ABOUT.test(inner) ? whole : inner));
    if (next === out) break;
    out = next;
  }
  return out;
}

// hold(text) -> a mark that stands for the text until the end of tidy.
function removeMarkup(text, hold) {
  const unlinked = text.replace(MD_LINK, (_m, label, href) => `${label} ${href}`.trim());
  return dropTags(dropRuleLines(plainTables(dropEscapes(unlinked, hold))))
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    // A heading written as a list item keeps its bullet.
    .replace(/^(\s*(?:[-*+]|\d{1,3}[.)])[ \t]+)#{1,6}[ \t]+/gm, '$1')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/(?<![\w*])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?![\w*])/g, '$1')
    .replace(/(?<![A-Za-z0-9_])__([^_\n]+?)__(?![A-Za-z0-9_])/g, '$1')
    .replace(/(?<![A-Za-z0-9_])_([^_\s](?:[^_\n]*[^_\s])?)_(?![A-Za-z0-9_])/g, '$1')
    .replace(/~~([^~\n]+?)~~/g, '$1')
    .replace(INLINE_CODE, '$1');
}

// inboundUrls null leaves Markdown link targets unchecked. With keepCode, code is held out of the markup
// and link steps; NUL is taken out of the text first, so the marks cannot be forged.
function tidy(text, { keepCode, inboundUrls = null }) {
  const held = [];
  const hold = (code) => {
    held.push(code);
    return `\0${held.length - 1}\0`;
  };
  const source = String(text ?? '').replaceAll('\0', '');
  let body = unfence(source, keepCode ? hold : (line) => line);
  if (keepCode) body = body.replace(INLINE_CODE, (_m, code) => hold(code));
  if (inboundUrls) body = guardLinkTargets(body, inboundUrls);
  const plain = removeMarkup(body, hold).replace(HELD, (_m, at) => held[Number(at)]);
  // Last, so markup inside a tag cannot hide it. Tags leave code as well.
  return stripMentionTags(plain).replace(/\n{3,}/g, '\n\n').trim();
}

export function stripForQq(text) {
  return tidy(text, { keepCode: true });
}

// Exceptions for what is plainly not a link: a method call and a CIDR block. Only the guard has them. The
// matcher stays strict for display names, and the resend after QQ refuses a URL removes these too. Known
// limit: evil.xyz(official) and evil.net(official) have the shape of self.net(x), so they pass here and only
// that resend removes them.
function readsAsCode(source, { end, key }) {
  if (CIDR.test(key)) return true;
  if (!BARE_HOST.test(key) || key.startsWith('www.') || key.includes('xn--') || HOST_ONLY.test(key)) return false;
  return callFollows(source, end);
}

function unlistedSpans(source, allowed) {
  return findUrls(source).filter((span) => !allowed.has(span.key) && !readsAsCode(source, span));
}

export function guardUrls(text, inboundUrls = []) {
  const allowed = new Set(inboundUrls.map(urlKey));
  const source = String(text ?? '');
  return replaceUrls(source, (span) => (allowed.has(span.key) || readsAsCode(source, span) ? null : URL_REMOVED));
}

export function removeUrls(text) {
  return replaceUrls(text, () => URL_REMOVED);
}

// A Markdown link target is a URL whatever it looks like, even one the matcher would read as plain text.
function guardLinkTargets(text, inboundUrls) {
  const allowed = new Set(inboundUrls.map(urlKey));
  return String(text ?? '').replace(MD_LINK, (whole, label, href) => {
    if (allowed.has(urlKey(href)) || isWholeUrl(href)) return whole;
    return `[${label}](${URL_REMOVED})`;
  });
}

function countKeys(spans) {
  const counts = new Map();
  for (const { key } of spans) counts.set(key, (counts.get(key) ?? 0) + 1);
  return counts;
}

// Everything that changes the text on its way out, leaving code as written. The result is what the second
// policy check reads. A URL that only markup inside code was hiding must not leave either: if the check
// form shows a URL more times than this form does, the check form is what goes out. Counting matters
// because a visible copy of the same address must not excuse a hidden one.
export function shapeForQq(text, inboundUrls = []) {
  const allowed = new Set(inboundUrls.map(urlKey));
  const shaped = tidy(text, { keepCode: true, inboundUrls });
  const checked = tidy(text, { keepCode: false, inboundUrls });
  const inShaped = countKeys(unlistedSpans(shaped, allowed));
  const inChecked = countKeys(unlistedSpans(checked, allowed));
  const revealed = [...inChecked].some(([key, count]) => count > (inShaped.get(key) ?? 0));
  return guardUrls(revealed ? checked : shaped, inboundUrls);
}

// For checking only, never for posting: the same text with every layer of markup removed, code included,
// mention tags removed and URLs guarded. Run the policy on this as well as on shapeForQq's result.
export function checkFormForQq(text, inboundUrls = []) {
  return guardUrls(tidy(text, { keepCode: false, inboundUrls }), inboundUrls);
}

const insideUrl = (at, spans) => spans.find((span) => span.start < at && at < span.end);

function lastSentenceEnd(text, spans) {
  let cut = -1;
  for (const m of text.matchAll(SENTENCE_END)) {
    const end = m.index + m[0].length;
    if (!insideUrl(end, spans)) cut = end;
  }
  return cut;
}

// The limit itself, unless that is inside a URL. A URL that starts the text and alone exceeds the limit
// has to be cut.
function hardCut(at, spans) {
  return insideUrl(at, spans)?.start || at;
}

// Where to cut a head that is already within the limit. A very short head would waste a part. Spans come
// from the whole text, because a URL the head cuts short looks complete from inside the head.
function cutPoint(head, spans) {
  const minimum = Math.floor(head.length / 4);
  const paragraph = head.lastIndexOf('\n\n');
  if (paragraph >= minimum && paragraph > 0) return paragraph;
  const sentence = lastSentenceEnd(head, spans);
  if (sentence >= minimum && sentence > 0) return sentence;
  const line = head.lastIndexOf('\n');
  if (line >= minimum && line > 0) return line;
  return hardCut(head.length, spans);
}

// One part for an interjection: up to the last sentence end within the limit.
export function clipToSentence(text, maxChars) {
  const whole = String(text ?? '').trim();
  if (!whole) return [];
  const chars = [...whole];
  if (chars.length <= maxChars) return [whole];
  const head = chars.slice(0, maxChars).join('');
  const spans = findUrls(whole);
  const end = lastSentenceEnd(head, spans);
  return [head.slice(0, end > 0 ? end : hardCut(head.length, spans)).trim()];
}

// Parts of at most maxChars characters, on paragraph and then sentence boundaries. Whatever does not
// fit in maxParts is dropped. Characters are code points, so a surrogate pair is never split.
export function splitParts(text, maxChars, maxParts) {
  const parts = [];
  let rest = String(text ?? '').trim();
  while (rest && parts.length < maxParts) {
    const chars = [...rest];
    if (chars.length <= maxChars) {
      parts.push(rest);
      rest = '';
      break;
    }
    const head = chars.slice(0, maxChars).join('');
    const cut = cutPoint(head, findUrls(rest));
    const piece = head.slice(0, cut).trim();
    if (piece) parts.push(piece);
    rest = rest.slice(cut).trim();
  }
  return parts;
}
