// Recent messages for one process, in memory only. Bounded by item count, age and an estimated token
// cap. A restart loses it. Senders leave this module as pseudonyms. A sanitized display name rests on the line it came
// with, so it expires and clears with that line, and leaves only through history() when the caller asks for names.
// With the own runtime her sent replies share the ring, as own lines under her name. They carry no member key or event
// key, never reach the decision lines, and leave after OWN_IDLE_MS with no turn in the group. The one other use of her
// words is ownAnswer, for the follow-up judgement.
import { speakerLabel } from './displayName.js';

export const OWN_LABEL = '可洛';
// Her own lines are dropped after this long without activity in the group (the idle reset the OpenClaw host used).
export const OWN_IDLE_MS = 120 * 60000;

// Not a tokenizer: a deliberately high guess of 2 tokens per non-ASCII character, 1 per 3 ASCII.
export function estimateTokens(text) {
  let ascii = 0;
  let other = 0;
  for (const ch of String(text)) {
    if (ch.codePointAt(0) < 128) ascii += 1;
    else other += 1;
  }
  return other * 2 + Math.ceil(ascii / 3);
}

const clamp = (text, chars) => [...String(text)].slice(0, chars).join('');

// The one normalization of the compare-only lookup (quotedByText), the same on both sides: every run of whitespace is
// one space, and the ends are trimmed. Nothing fuzzy. Exported for the gate, which tells by it whether the text QQ
// attaches to a message is that message's own words.
export const comparable = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
// The fewest characters (code points, after the normalization) a text needs to be used as a key. Short common lines
// repeat in a group, so equal words do not show which line was quoted: under this, quotedByText finds nothing. The same
// number is the floor of the log's count on a miss: one text begins with the other, and the shorter has this many.
export const TEXT_KEY_MIN_CHARS = 8;
const longEnough = (text) => [...text].length >= TEXT_KEY_MIN_CHARS;
const beginsWith = (a, b) => {
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  return longEnough(short) && long.startsWith(short);
};

// One line may take half the token cap, so a very long line leaves room for the lines around it. Under the floor a
// line is ordinary speech: it is read whole or not at all, which is what a very small cap still gets.
const LINE_FLOOR_TOKENS = 256;
const SHORTENED = '…（太长，后面省略）';
// Her newest answer has an allowance of its own beside the token cap, and keeps both its ends when it is longer: a
// member's "go on" is about where it stopped (user's decision, 2026-12-23). It is still one line of the ring, with the
// same count, age and idle limits.
const NEWEST_OWN_TOKENS = 2000;
const NEWEST_OWN_HEAD = 0.4;
const MIDDLE_LEFT_OUT = '…（中间省略）…';
// A quoted line, at most; and when it is her newest line, which the history has anyway.
export const QUOTED_TOKENS = 1600;
const QUOTED_NEWEST_TOKENS = 300;

function fitTokens(text, budget) {
  if (estimateTokens(text) <= budget) return text;
  const room = budget - estimateTokens(SHORTENED);
  let ascii = 0;
  let other = 0;
  let kept = '';
  for (const ch of String(text)) {
    if (ch.codePointAt(0) < 128) ascii += 1;
    else other += 1;
    if (other * 2 + Math.ceil(ascii / 3) > room) break;
    kept += ch;
  }
  return kept + SHORTENED;
}

function takeTokens(chars, room) {
  let ascii = 0;
  let other = 0;
  let n = 0;
  for (const ch of chars) {
    if (ch.codePointAt(0) < 128) ascii += 1;
    else other += 1;
    if (other * 2 + Math.ceil(ascii / 3) > room) break;
    n += 1;
  }
  return n;
}

/** The text whole, or its beginning and its end with the middle left out. */
export function fitBothEnds(text, budget) {
  if (estimateTokens(text) <= budget) return text;
  const chars = [...String(text)];
  const room = budget - estimateTokens(MIDDLE_LEFT_OUT);
  const head = takeTokens(chars, Math.floor(room * NEWEST_OWN_HEAD));
  const tail = takeTokens(chars.slice(head).reverse(), room - Math.floor(room * NEWEST_OWN_HEAD));
  return chars.slice(0, head).join('') + MIDDLE_LEFT_OUT + chars.slice(chars.length - tail).join('');
}

export function createContextBuffer({ maxItems, maxAgeMs, maxTokens }) {
  const groups = new Map();

  function groupOf(key) {
    let g = groups.get(key);
    if (!g) {
      g = { items: [], names: new Map(), activeAt: null };
      groups.set(key, g);
    }
    return g;
  }

  function pseudonym(groupKey, senderKey) {
    const { names } = groupOf(groupKey);
    let name = names.get(senderKey);
    if (!name) {
      name = `U${names.size + 1}`;
      names.set(senderKey, name);
    }
    return name;
  }

  const prune = (g, at) => {
    const idle = g.activeAt !== null && at - g.activeAt >= OWN_IDLE_MS;
    g.items = g.items.filter((i) => at - i.ts <= maxAgeMs && !(idle && i.own));
    if (idle) g.activeAt = null;
  };

  const live = (groupKey, excludeEventKey, at) => {
    const g = groups.get(groupKey);
    if (!g) return [];
    prune(g, at);
    return g.items.filter((i) => i.eventKey !== excludeEventKey);
  };

  // One member, one label: the newest line decides, and a newest line with no usable name means no name.
  function newestNames(groupKey, at, current) {
    const names = new Map();
    const g = groups.get(groupKey);
    if (g) {
      prune(g, at);
      for (const i of g.items) if (!i.own) names.set(i.sender, i.displayName ?? null);
    }
    if (current) names.set(current.sender, current.displayName ?? null);
    return names;
  }

  // A found line as quoted() and quotedByText() return it. indexed, idxShape: whether a member's line has an index of
  // its own, and that index's shape, for the quote log line; null for her lines, which are known by the event they
  // answered.
  function shown(groupKey, line, at, { showNames, current }) {
    const names = showNames && !line.own ? newestNames(groupKey, at, current) : null;
    const newest = line.own === true && live(groupKey, undefined, at).findLast((i) => i.own) === line;
    return {
      own: line.own === true,
      newest,
      sender: names ? speakerLabel(line.sender, names.get(line.sender)) : line.sender,
      body: fitBothEnds(line.text, newest ? QUOTED_NEWEST_TOKENS : QUOTED_TOKENS),
      indexed: line.own ? null : line.refKey !== null,
      idxShape: line.own ? null : line.refShape ?? null,
    };
  }

  return {
    pseudonym,

    // Caps for everything read from here on. A missing cap stays as it is. Lines over a lower item cap go now; lines
    // over a lower age cap go at the next read or sweep.
    configure(next = {}) {
      maxItems = next.maxItems ?? maxItems;
      maxAgeMs = next.maxAgeMs ?? maxAgeMs;
      maxTokens = next.maxTokens ?? maxTokens;
      for (const g of groups.values()) {
        if (g.items.length > maxItems) g.items.splice(0, g.items.length - maxItems);
      }
    },

    // refKey: the keyed hash of the message's own QQ index, so that a later quote of it can be told (quoted()).
    // refShape: that index's length and prefix (log.js refShape), for the quote log line alone. Never the index.
    // said: the person's own words without the placeholders of pictures and files, which is what quotedByText()
    // compares; the stored text when it is not given.
    push(groupKey, { senderKey, text, ts, eventKey, displayName = null, arrival, refKey = null, refShape = null, said = null }) {
      const sender = pseudonym(groupKey, senderKey);
      const g = groupOf(groupKey);
      const cmp = comparable(typeof said === 'string' && said ? said : text);
      g.items.push({ sender, text, ts, eventKey, displayName, arrival, refKey, refShape: refKey === null ? null : refShape, cmp });
      if (g.items.length > maxItems) g.items.splice(0, g.items.length - maxItems);
      return sender;
    },

    // Her own reply as it was posted. Only the gate calls this, and only for text the exit reports as out.
    // answers: the event it answered, which is what her quoted messages are known by.
    pushOwn(groupKey, { text, ts, answers = null }) {
      const g = groupOf(groupKey);
      g.items.push({ sender: OWN_LABEL, text, ts, eventKey: null, displayName: null, arrival: null, own: true, answers });
      g.activeAt = ts;
      if (g.items.length > maxItems) g.items.splice(0, g.items.length - maxItems);
    },

    // A turn ran in this group: the idle clock for her own lines starts again.
    touch(groupKey, at) {
      groupOf(groupKey).activeAt = at;
    },

    // Newest entries that fit the token cap, oldest first, in the HistoryEntry shape (named after the removed host's).
    // Labels count toward the cap only when they are sent, so without names this is what it always was.
    // A line over the per-line cap is shortened here and only here, so one long message cannot empty the history. The
    // cap is weighed against the words alone; a label still counts toward the total.
    // hide: event keys to leave out. They take no room under the cap. A hidden line still counts for newestNames: a label
    // belongs to the member, not to one line.
    history(groupKey, excludeEventKey, at, { showNames = false, current = null, hide = null } = {}) {
      const names = showNames ? newestNames(groupKey, at, current) : null;
      const lineCap = Math.max(Math.floor(maxTokens / 2), LINE_FLOOR_TOKENS);
      const out = [];
      let tokens = 0;
      let full = false;
      const shown = live(groupKey, excludeEventKey, at).filter((l) => !hide?.has(l.eventKey));
      const newestOwn = shown.findLast((l) => l.own);
      for (const i of shown.reverse()) {
        if (i === newestOwn) {
          out.push({ sender: i.sender, body: fitBothEnds(i.text, Math.min(NEWEST_OWN_TOKENS, lineCap * 2)), timestamp: i.ts, own: true });
          continue;
        }
        if (full) continue;
        const sender = names && !i.own ? speakerLabel(i.sender, names.get(i.sender)) : i.sender;
        const body = fitTokens(i.text, lineCap);
        tokens += estimateTokens(body) + (names ? estimateTokens(sender) : 0);
        if (tokens > maxTokens) {
          full = true;
          continue;
        }
        out.push(i.own ? { sender, body, timestamp: i.ts, own: true } : { sender, body, timestamp: i.ts });
      }
      return out.reverse();
    },

    // The line a message quotes, from this ring only: hers by the event it answered, a member's by the hash of its own
    // index. Null when it is not held (too old, never let in, or a kind of message that is not kept).
    // skipEventKey: the asking message, which is in the ring already and is never its own quote. It names a member line
    // only: her own lines have no event key.
    quoted(groupKey, { refKey = null, answers = null }, at, { showNames = false, current = null, skipEventKey = null } = {}) {
      // live() excludes no event: her own lines have none, so null would leave them all out.
      const line = live(groupKey, undefined, at).findLast((i) => (i.own
        ? answers !== null && i.answers === answers
        : refKey !== null && i.refKey === refKey && (skipEventKey === null || i.eventKey !== skipEventKey)));
      return line ? shown(groupKey, line, at, { showNames, current }) : null;
    },

    // Her answer to one event, whole, or null when the ring no longer holds it. For the follow-up judgement only, which
    // sends its two ends to the decision model (gate.js): the one place her own words go there.
    ownAnswer(groupKey, answers, at) {
      return live(groupKey, undefined, at).findLast((i) => i.own && i.answers === answers)?.text ?? null;
    },

    // Compare only (owner's decision, 2026-12-24): the newest member line of this ring whose own words equal the given
    // text, after the one normalization on both sides. Whole texts only, never a part of one. Never her own lines,
    // never the asking message. The given text is a key and nothing more: what is returned is the line as the ring
    // holds it, and the text is not kept. equal: how many held member lines were equal. near, on a miss, for the log:
    // how many held member lines begin with the text or are its beginning (TEXT_KEY_MIN_CHARS), which is what a
    // shortened text would look like. short: the text has fewer than TEXT_KEY_MIN_CHARS characters and is not used as
    // a key; no line is returned then, whatever is equal, and equal is still the count, for the log.
    // A limit that stays: a text of that length or more finds a held line of the same words whether or not that line
    // is the one that was quoted. When the quoted line is not held (kept out, or gone from the ring) and another
    // member's line with the same words is, that line is returned, and equal is 1.
    quotedByText(groupKey, text, at, { showNames = false, current = null, skipEventKey = null } = {}) {
      const want = comparable(text);
      if (want === '') return { line: null, equal: 0, near: 0, short: true };
      const lines = live(groupKey, undefined, at).filter((i) => !i.own && (skipEventKey === null || i.eventKey !== skipEventKey));
      const equal = lines.filter((i) => i.cmp === want);
      if (!longEnough(want)) return { line: null, equal: equal.length, near: 0, short: true };
      if (equal.length === 0) return { line: null, equal: 0, near: lines.filter((i) => beginsWith(i.cmp, want)).length, short: false };
      return { line: shown(groupKey, equal.at(-1), at, { showNames, current }), equal: equal.length, near: 0, short: false };
    },

    // For the quote log line when no line was found, counts and a shape only: the member lines held for the group apart
    // from the asking one, how many of them can be found by an index, and the index shape of the newest of those.
    memberIndexes(groupKey, at, { skipEventKey = null } = {}) {
      const lines = live(groupKey, undefined, at).filter((i) => !i.own && (skipEventKey === null || i.eventKey !== skipEventKey));
      const keyed = lines.filter((i) => i.refKey !== null);
      return { held: lines.length, keyed: keyed.length, newest: keyed.at(-1)?.refShape ?? null };
    },

    // Event keys of this member's lines that came before the given arrival, or all of them. QQ timestamps are whole seconds, so arrival decides.
    ownEarlier(groupKey, senderKey, arrival = Infinity) {
      const g = groups.get(groupKey);
      const sender = g?.names.get(senderKey);
      if (!sender) return [];
      return g.items.filter((i) => !i.own && i.sender === sender && i.arrival < arrival).map((i) => i.eventKey);
    },

    // The display names the group's lines carry now, each with its speaker's code (the newest line's), for taking them
    // out of the piece of her answer a follow-up decision gets.
    displayNameCodes(groupKey) {
      return new Map((groups.get(groupKey)?.items ?? []).filter((i) => typeof i.displayName === 'string' && i.displayName).map((i) => [i.displayName, i.sender]));
    },

    // The display names the group's lines carry now, for the search query check only. Never sent anywhere.
    displayNames(groupKey) {
      const g = groups.get(groupKey);
      if (!g) return [];
      return [...new Set(g.items.map((i) => i.displayName).filter((n) => typeof n === 'string' && n))];
    },

    forgetNames(groupKey) {
      const g = groups.get(groupKey);
      if (g) for (const i of g.items) i.displayName = null;
    },

    // For a switch turned off while a group has gone quiet.
    retainNames(groupKeys) {
      for (const [key, g] of groups) {
        if (groupKeys.has(key)) continue;
        for (const i of g.items) i.displayName = null;
      }
    },

    lines(groupKey, excludeEventKey, count, chars, at) {
      return live(groupKey, excludeEventKey, at).filter((i) => !i.own).slice(-count).map((i) => ({ sender: i.sender, text: clamp(i.text, chars) }));
    },

    // When her own lines are next due to leave: the earliest idle deadline of a group that holds any, or null.
    ownDeadline() {
      let due = null;
      for (const g of groups.values()) {
        if (g.activeAt === null || !g.items.some((i) => i.own)) continue;
        const at = g.activeAt + OWN_IDLE_MS;
        if (due === null || at < due) due = at;
      }
      return due;
    },

    // How many of her own lines are held, in all groups.
    ownHeld() {
      let n = 0;
      for (const g of groups.values()) n += g.items.filter((i) => i.own).length;
      return n;
    },

    // Drops expired text even when a group has gone quiet. Returns the count of items still held.
    sweep(at) {
      let held = 0;
      for (const g of groups.values()) {
        prune(g, at);
        held += g.items.length;
      }
      return held;
    },

    clear(groupKey) {
      const g = groups.get(groupKey);
      if (!g) return;
      g.items = [];
      g.activeAt = null;
    },
  };
}
