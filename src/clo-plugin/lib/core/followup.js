// A follow-up without a second @ (owner's decision, 2026-12-24): after she has answered someone, that same person's
// next plain lines may be judged as going on with that answer. Pure, with no clock and no store: which group has it on,
// which lines can be one, who may still go on, and the piece of her answer the decision model is shown. gate.js does
// the rest.
import { isNoise } from './rules.js';

// How long after her answer a line may still be one, and how many she answers in a row before a fresh @ is needed.
// Constants, not settings (lead's decision for the first version).
export const FOLLOWUP_WINDOW_MS = 180000;
export const FOLLOWUP_MAX_IN_ROW = 3;
// The piece of her answer in the decision request: whole up to this many characters, else its two ends around one "…".
export const FOLLOWUP_ANSWER_CHARS = 240;
const ANSWER_HEAD = 100;

/** Whether a group's follow-up switch is on in the effective file. */
export function groupFollowUpOn(eff, groupId) {
  const groups = eff?.qq?.groups;
  return Boolean(groups && Object.hasOwn(groups, groupId)) && groups[groupId]?.followUp === true;
}

/** Her answer whole when it is short, else its first 100 characters, "…" and its last 139. Counted in code points. */
export function answerExcerpt(text) {
  const points = [...String(text ?? '')];
  if (points.length <= FOLLOWUP_ANSWER_CHARS) return points.join('');
  return `${points.slice(0, ANSWER_HEAD).join('')}…${points.slice(ANSWER_HEAD + 1 - FOLLOWUP_ANSWER_CHARS).join('')}`;
}

// Shorter names are left as they are: replacing one character everywhere would take the answer apart (search.js has the
// same floor for a search term).
const MIN_NAME_CHARS = 2;
const escaped = (text) => text.replace(/[\\^$.*+?()[\]{}|/-]/g, '\\$&');
const ALNUM = /[a-z0-9]/;

/**
 * Her answer with the display names she used put back to the speakers' codes, since a decision gets codes only. names:
 * Map name -> code. Whole names only, as the labels wrote them; a short form she made up herself stays.
 */
export function namesToCodes(text, names) {
  const byName = new Map([...names].filter(([n]) => [...n].length >= MIN_NAME_CHARS).map(([n, code]) => [n.toLowerCase(), code]));
  if (byName.size === 0) return text;
  // The longest first, so that a name holding another one is not cut. A Latin name is not looked for inside a word.
  const forms = [...byName.keys()].sort((a, b) => b.length - a.length)
    .map((n) => `${ALNUM.test(n[0]) ? '(?<![A-Za-z0-9])' : ''}${escaped(n)}${ALNUM.test(n.at(-1)) ? '(?![A-Za-z0-9])' : ''}`);
  return text.replace(new RegExp(forms.join('|'), 'giu'), (m) => byName.get(m.toLowerCase()) ?? m);
}

/**
 * Why a plain line is not for her on its face, or null: it quotes a message, it mentions someone else or everyone, or
 * it says nothing (no words, one character, faces and marks alone, as rules.js isNoise reads it for an interjection)
 * or hit a local rule. The last two share one reason, so it is no record of a rule hit. Such a line is not judged, so
 * a face or a "？" after her answer costs nothing and does not close the person's window.
 */
export function notFollowUp(evt, prerule, { minTextChars }) {
  if ((evt.refMsgIdx !== null && evt.refMsgIdx !== undefined && evt.refMsgIdx !== '') || evt.msgType === 103) return 'quote';
  if (evt.mentionsOther === true || evt.mentionsAll === true || evt.ambiguousMention === true) return 'mention';
  if (prerule === true || isNoise(evt, { minTextChars })) return 'rule';
  return null;
}

/**
 * Who may go on without an @: per group and person (both keyed hashes), when she last answered them, which message that
 * answered, how many follow-ups in a row it was, whether a line has since been judged not to be one, and upTo, the
 * arrival number of the last line she had before her when she answered: a line no later than that does not go on with
 * the answer. In memory only and never her words: a restart, /new, /reset and /stop leave nothing, and an anchor past
 * its window goes the next time one is opened in its group.
 */
export function createAnchors({ windowMs = FOLLOWUP_WINDOW_MS, maxInRow = FOLLOWUP_MAX_IN_ROW } = {}) {
  const groups = new Map();
  // Group -> arrival of its last /new, /reset or /stop.
  const cleared = new Map();
  return {
    // chain: 0 after an @, a reply to her, a name or danger; n after the n-th follow-up in a row. arrival: the answered
    // message's own; one that came before the group was cleared opens nothing, however late the answer is.
    open(groupKey, senderKey, { at, chain, answersEventKey, arrival, upTo = arrival }) {
      if (arrival < cleared.get(groupKey)) return;
      const people = groups.get(groupKey) ?? new Map();
      for (const [who, a] of people) if (at - a.at > windowMs) people.delete(who);
      people.set(senderKey, { at, chain, answersEventKey, closed: false, upTo });
      groups.set(groupKey, people);
    },
    // { anchor, why }: the person's anchor as of a line received at `at` with this arrival number, and why it cannot be
    // used, or null.
    read(groupKey, senderKey, at, arrival) {
      const anchor = groups.get(groupKey)?.get(senderKey) ?? null;
      if (!anchor) return { anchor, why: 'none' };
      if (at - anchor.at > windowMs) return { anchor, why: 'window' };
      if (arrival <= anchor.upTo) return { anchor, why: 'earlier' };
      if (anchor.closed) return { anchor, why: 'missed' };
      if (anchor.chain >= maxInRow) return { anchor, why: 'chain' };
      return { anchor, why: null };
    },
    close(groupKey, senderKey) {
      const anchor = groups.get(groupKey)?.get(senderKey);
      if (anchor) anchor.closed = true;
    },
    // arrival: of the owner's command that cleared it.
    clear(groupKey, arrival = null) {
      groups.delete(groupKey);
      if (arrival !== null) cleared.set(groupKey, arrival);
    },
  };
}
