// A group's tone (owner's decision, 2026-12-25): steady, which is the persona as it is and adds nothing, or playful, one
// text of the deployer's added to the turn's own notes (turn.js). It is no persona of its own: the cached system prompt
// is the same bytes for both, so switching never rewrites the cache. Pure, but for the text file.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const TONES = Object.freeze(['steady', 'playful']);
export const TONE_NAMES = Object.freeze({ steady: '稳重', playful: '风趣' });

/** The tone a word on the command line means, in Chinese or as config.json writes it; null for anything else. */
export const toneOfWord = (word) => TONES.find((t) => t === word || TONE_NAMES[t] === word) ?? null;

/** A group's tone in the effective file. Left out, or anything this build does not know: steady. */
export function groupTone(eff, groupId) {
  const groups = eff?.qq?.groups;
  return Boolean(groups && Object.hasOwn(groups, groupId)) && groups[groupId]?.tone === 'playful' ? 'playful' : 'steady';
}

// Beside the decision prompt in the persona folder. Not one of the shared persona files (render.js), so a steady group's
// request never holds a word of it.
export const TONE_NOTE_FILE = 'tone-playful.zh.md';
export function readToneNote(eff) {
  const text = readFileSync(join(dirname(eff.paths.decisionPromptFile), TONE_NOTE_FILE), 'utf8').trim();
  if (!text) throw new Error('tone note is empty');
  return text;
}
