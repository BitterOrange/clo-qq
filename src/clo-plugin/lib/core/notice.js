// The group notice that the owner asks for with /clo notice, and the one-line notice for a member's first @. Pure: which
// text applies to a group, and whether a recorded notice still covers the recipients in use now. The texts live in
// persona/group-notice-lines.zh.json and never enter the system prompt.
import { readFileSync } from 'node:fs';
import { providerOfEffective } from './providers/registry.js';
import { groupSearchOn, searchOfEffective } from './providers/searchRegistry.js';

export const NOTICE_CHATS = Object.freeze(['openrouter', 'anthropic']);
export const NOTICE_SEARCHES = Object.freeze(['none', 'openrouter-sonar', 'perplexity-search']);
export const NOTICE_MAX_PARTS = 4;
// The one fixed ack when no part of the notice went out. Fixed text: no reason, code or figure reaches the group.
export const NOTICE_FAILED_ACK = '告知没有发出，原因见本机 clo status。';

// {chat, search} for the group now, or null when the effective file names no chat provider this build knows.
export function noticeVariantOf(eff, groupId) {
  const chat = providerOfEffective(eff)?.kind ?? null;
  if (!NOTICE_CHATS.includes(chat)) return null;
  const search = groupSearchOn(eff, groupId) ? searchOfEffective(eff).provider : 'none';
  if (!NOTICE_SEARCHES.includes(search)) return null;
  return { chat, search };
}

export const noticeKey = (variant) => `${variant.chat}.${variant.search}`;

// A recorded notice covers the group now when it named the same chat provider, and either search is off here now or it
// named the same search provider. A record left behind by a missed clear never covers new recipients; search turned off
// does not ask for a new notice.
export function noticeCovers(recorded, current) {
  if (!recorded || !current || typeof recorded !== 'object') return false;
  if (recorded.chat !== current.chat || !NOTICE_CHATS.includes(current.chat)) return false;
  return current.search === 'none' || recorded.search === current.search;
}

// Whether the group counts as told: the owner's own mark in config.json, or a notice the bot sent that still covers it.
export function groupNoticed(group, recorded, current) {
  return group?.noticeGiven === true || noticeCovers(recorded, current);
}

// Reads and checks the file: every variant is 1 to NOTICE_MAX_PARTS non-empty strings, and memberLine is one line. The
// length of a part is the exit's to check against the part size in use.
export function loadNoticeLines(file) {
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  const variants = parsed?.variants;
  if (!variants || typeof variants !== 'object') throw new Error('notice lines: variants missing');
  const out = {};
  for (const chat of NOTICE_CHATS) {
    for (const search of NOTICE_SEARCHES) {
      const key = `${chat}.${search}`;
      const parts = variants[key];
      if (!Array.isArray(parts) || parts.length < 1 || parts.length > NOTICE_MAX_PARTS) throw new Error(`notice lines: ${key} needs 1 to ${NOTICE_MAX_PARTS} parts`);
      for (const p of parts) {
        if (typeof p !== 'string' || !p.trim()) throw new Error(`notice lines: ${key} has a bad part`);
      }
      out[key] = [...parts];
    }
  }
  const line = parsed.memberLine;
  if (typeof line !== 'string' || !line.trim() || /[\r\n]/.test(line)) throw new Error('notice lines: memberLine missing');
  return { variants: out, memberLine: line };
}
