// Whitelisted JSONL event log. It must never hold text, raw IDs, usernames or provider messages.
import { randomUUID } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { appendPrivate, mkdirPrivate, PRIVATE_MODES, tryNarrowMode } from './private-fs.js';

export const LOG_KEYS = new Set([
  'eventKey', 'groupKey', 'cls', 'state', 'reason', 'ruleId', 'path', 'count', 'closeCode', 'code', 'httpStatus',
  'qqCode', 'durationMs', 'model', 'tier', 'heldMicros', 'actualMicros', 'source', 'seq', 'part', 'attempt',
  'generation', 'kind',
  'status', 'error_type', 'provider_name', 'provider_code',
  'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens',
  'refState', 'refKey', 'refLen', 'refPrefix',
  // The quoted-line lookup (quote): which key found the line, the element index against the ext value and its shape,
  // counts of member lines held and of those with an index, whether the asking message has its own index, flags about
  // msg_elements, and the names in message_scene.ext. About the line that was found: whether it has an index of its
  // own, and that index's shape (found*). When none was found: the shape of the newest held index (newest*). What the
  // text comparison did (textCmp), with the count of equal lines on a hit (textEq) and of lines that begin alike on a
  // miss (textNear). via is also "attached" when no line was found and the text QQ attached was read in its place:
  // that fact alone. Never an index, any text or a length of text.
  'via', 'elem', 'elemLen', 'elemPrefix', 'held', 'keyed', 'ownIdx', 'foundIdx', 'foundLen', 'foundPrefix', 'newestLen', 'newestPrefix',
  'textCmp', 'textEq', 'textNear', 'quoteShape', 'extKeys',
  // The price fetcher's price_changed alert: which rate, and its old and new USD per million tokens.
  'field', 'oldRate', 'newRate',
  // The inline search's counts (search_inline) and the structure of its response: block types only, never text.
  'calls', 'requests', 'failed', 'errors', 'results', 'shape',
  // More counts on the same line, to tell why a searched reply named no source: searches called from a code run, code
  // runs and failed ones, distinct sites returned, reply text blocks, citations (web search ones, others), and the
  // reply's Markdown links (all, those to a returned site). Counts only: never a site, an address or a label.
  'nested', 'codeRuns', 'codeFailed', 'hosts', 'replyBlocks', 'cites', 'citesOther', 'links', 'linksHit',
  // Why the first failed code run failed, as one of the Anthropic adapter's own fixed codes (never a piece of its
  // stderr), and the searches made inside each code run, as digits and commas ("3,0").
  'codeErr', 'runs',
  // One picture read (image_read): its size and QQ's media host name, never an address or a file name.
  'host', 'bytes',
  // The shape of a primary request (turn_usage): the web_search tool's max_uses (0 without the tool) and whether a
  // note block followed the cached system block (1 or 0). Numbers about the request, never text or a length of text.
  'maxUses', 'notes',
]);

const MAX_VALUE_CHARS = 128;

const REF_MIN_REMAINDER = 8;

// What a line may say about a ref idx: enough to see a format mismatch, never the value. On a short value a prefix would be most of it.
export function refShape(idx) {
  const prefix = /^[A-Z]{2,12}_/.exec(idx)?.[0] ?? null;
  return { refLen: idx.length, refPrefix: prefix !== null && idx.length - prefix.length >= REF_MIN_REMAINDER ? prefix : null };
}

// Keeps whitelisted keys holding short scalars. Anything else counts as dropped.
export function sanitizeData(data) {
  const kept = {};
  let dropped = 0;
  if (data === null || typeof data !== 'object') return { kept, dropped };
  for (const [k, v] of Object.entries(data)) {
    const scalar = v === null || typeof v === 'number' || typeof v === 'boolean'
      || (typeof v === 'string' && v.length <= MAX_VALUE_CHARS);
    if (LOG_KEYS.has(k) && scalar) kept[k] = v;
    else dropped += 1;
  }
  return { kept, dropped };
}

export function createLog(path, { gen = randomUUID().slice(0, 8), now = Date.now } = {}) {
  let droppedKeys = 0;
  let dirReady = false;
  const log = (event, data) => {
    const { kept, dropped } = sanitizeData(data);
    droppedKeys += dropped;
    const name = typeof event === 'string' && /^[A-Za-z0-9_.:-]{1,64}$/.test(event) ? event : 'invalid_event';
    const line = JSON.stringify({ ...kept, event: name, pid: process.pid, t: now(), gen });
    try {
      if (!dirReady) {
        if (PRIVATE_MODES) {
          // 0700 for a new folder; a log an earlier build left wider is narrowed once, new ones are made 0600.
          mkdirPrivate(dirname(path));
          tryNarrowMode(path);
        } else {
          mkdirSync(dirname(path), { recursive: true });
        }
        dirReady = true;
      }
      if (PRIVATE_MODES) appendPrivate(path, `${line}\n`);
      else appendFileSync(path, `${line}\n`);
    } catch {
      // A full disk must not take the bot down or change what it does.
    }
  };
  log.droppedKeys = () => droppedKeys;
  return log;
}
