// The silent tokens: a reply that is one of them is the model saying nothing. This is the one place that reads a reply
// for them. The turn runner (turn.js) and the exit (channels/qq/exit.js) both ask here, so they cannot disagree.
const TOKENS = 'NO_REPLY|HEARTBEAT_OK|ANNOUNCE_SKIP|REPLY_SKIP';
// The token alone, whatever whitespace, punctuation or symbols wrap it. Shaping can reveal one from inside backticks,
// tildes or a code block, so the exit asks again about the text it would post.
const BARE = new RegExp(`^[\\s\\p{P}\\p{S}]*(?:${TOKENS})[\\s\\p{P}\\p{S}]*$`, 'iu');
// The token as a whole word anywhere: no ASCII letter, digit or underscore on either side. Chinese text runs straight
// into it with no blank, so only those characters make it part of a longer word (NO_REPLYING, NO_REPLY_YET).
// Up to two underscores may wrap it, which is the token in underscore emphasis (_NO_REPLY_, __NO_REPLY__): the bare
// reading takes them as punctuation, and with a reason beside the token this one has to as well. A letter, digit or
// third underscore past them still makes a longer word (X_NO_REPLY, NO_REPLY_2).
const WORD = new RegExp(`(?<![A-Za-z0-9_])_{0,2}(?:${TOKENS})_{0,2}(?![A-Za-z0-9_])`, 'iu');

/**
 * Whether a reply is silence. On any turn: the bare token. On an optional turn (required === false: an
 * interjection or a follow-up without an @) also a reply that holds a token as a whole word anywhere (a development-time choice of 2026-12-24):
 * the model declines and gives its reason beside the token, and until then that text was posted as her interjection.
 * A required turn is read as before, so a sentence about a token is still an answer there.
 */
export function isSilentReply(text, turn) {
  const s = typeof text === 'string' ? text : '';
  if (BARE.test(s)) return true;
  return turn?.required === false && WORD.test(s);
}
