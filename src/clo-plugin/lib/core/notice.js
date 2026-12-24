// The group notice that the owner asks for with /clo notice, and the one-line notice for a member's first @. Pure: which
// text applies to a group, and whether a recorded notice still covers the recipients in use now. The texts live in
// persona/group-notice-lines.zh.json and never enter the system prompt.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { groupImagesOn } from './images.js';
import { canonicalId, displayNameOf, modelRow } from './providers/modelLines.js';
import { providerOfEffective } from './providers/registry.js';
import { groupSearchOn, searchOfEffective } from './providers/searchRegistry.js';

export const NOTICE_CHATS = Object.freeze(['openrouter', 'anthropic']);
export const NOTICE_SEARCHES = Object.freeze(['none', 'openrouter-sonar', 'perplexity-search', 'anthropic-web-search']);
// The search providers each chat provider can have: the inline search exists only on the Anthropic chat provider.
const NOTICE_SEARCHES_OF = Object.freeze({
  openrouter: Object.freeze(['none', 'openrouter-sonar', 'perplexity-search']),
  anthropic: NOTICE_SEARCHES,
});
export const noticeSearchesOf = (chat) => NOTICE_SEARCHES_OF[chat] ?? [];
export const NOTICE_MAX_PARTS = 4;
// The one fixed ack when no part of the notice went out. Fixed text: no reason, code or figure reaches the group.
export const NOTICE_FAILED_ACK = '告知没有发出，原因见本机 clo status。';

// The placeholders every variant carries once each, filled in when the notice is sent: the models in use, and what
// happens to pictures (the file's media.off or media.on, by the group's switch).
export const NOTICE_SLOTS = Object.freeze(['{primary}', '{decision}', '{media}']);

// {chat, search, images, models: {primary, decision}} for the group now, or null when the effective file names no chat
// provider this build knows. models holds the table ids of the models in use (either id form maps to one), or null for
// an id the model table does not know: such a notice cannot be filled and is never sent.
export function noticeVariantOf(eff, groupId) {
  const chat = providerOfEffective(eff)?.kind ?? null;
  if (!NOTICE_CHATS.includes(chat)) return null;
  const search = groupSearchOn(eff, groupId) ? searchOfEffective(eff).provider : 'none';
  if (!noticeSearchesOf(chat).includes(search)) return null;
  return { chat, search, images: groupImagesOn(eff, groupId), models: { primary: canonicalId(eff?.models?.primary?.id), decision: canonicalId(eff?.models?.decision?.id) } };
}

// The parts with the model names ("Opus 5.5") and the media sentence in place, or null when either model is not in the
// table, there is no media sentence, or a part does not carry each placeholder exactly once.
// Nothing with a placeholder left in it is returned.
export function fillNotice(parts, models, media) {
  const primary = models?.primary ? displayNameOf(canonicalId(models.primary)) : null;
  const decision = models?.decision ? displayNameOf(canonicalId(models.decision)) : null;
  if (!primary || !decision || typeof media !== 'string' || !media || !Array.isArray(parts)) return null;
  const out = parts.map((p) => p.replace('{primary}', primary).replace('{decision}', decision).replace('{media}', () => media));
  return out.some((p) => /[{}]/.test(p)) ? null : out;
}

export const noticeKey = (variant) => `${variant.chat}.${variant.search}`;

// What /clo notice sends for a variant, from the file's lines: { parts } with the model names and the media sentence in
// place, or { parts: null, reason } with the exit's fixed reason (unknown_variant: the file has no text for this pair of
// providers; unknown_model: a model has no name to show). The exit sends exactly these parts and the console prints
// exactly these parts (clo group notice-show), so what is previewed is what goes out.
export function noticePartsOf(lines, variant) {
  const key = variant && typeof variant === 'object' ? noticeKey(variant) : '';
  const raw = lines?.variants && Object.hasOwn(lines.variants, key) ? lines.variants[key] : null;
  if (!Array.isArray(raw) || raw.length === 0) return { parts: null, reason: 'unknown_variant' };
  const parts = fillNotice(raw, variant.models, variant.images === true ? lines.media?.on : lines.media?.off);
  return parts ? { parts, reason: null } : { parts: null, reason: 'unknown_model' };
}

// Whether filled parts can go out as one notice: no more than maxParts of them, none longer than maxPartChars
// characters. The exit, which owns the send limits, gives the two figures and refuses a notice that does not fit; the
// console preview asks the same question with the same figures.
export function noticeFits(parts, { maxParts, maxPartChars }) {
  return parts.length <= maxParts && parts.every((p) => [...p].length <= maxPartChars);
}

// The stamp of a filled notice: the first 16 hex of the sha256 of its parts joined by a newline. It is a hash of the
// program's own fixed text (nothing a member said), kept in the group's notice record so the console can say whether
// the text has changed since. null for anything that is not a list of non-empty strings.
export const NOTICE_STAMP = /^[0-9a-f]{16}$/;
export function noticeStampOf(parts) {
  if (!Array.isArray(parts) || parts.length === 0 || parts.some((p) => typeof p !== 'string' || !p)) return null;
  return createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
}

// Whether the text a recorded /clo notice sent is the text the file gives today: 'same', 'changed' or 'unknown'.
// Like for like: the recorded variant (its chat and search providers, its pictures sentence, its models) is filled
// again from today's lines and that stamp is compared with the recorded one. So search or pictures turned off since,
// which change what a notice sent now would say but not what this group was told, never read as a changed text.
// 'unknown': the record has no stamp (written by a build before stamps, or the stamp was not usable when it was
// written), or its variant cannot be filled today. Only something to tell the owner: nothing clears "told" on it.
export function noticeTextState(record, lines) {
  if (!record || typeof record !== 'object' || typeof record.text !== 'string' || !NOTICE_STAMP.test(record.text)) return 'unknown';
  const { parts } = noticePartsOf(lines, { chat: record.chat, search: record.search, images: record.images === true, models: record.models });
  const stamp = noticeStampOf(parts);
  if (stamp === null) return 'unknown';
  return stamp === record.text ? 'same' : 'changed';
}

// Whether a recorded notice named the models in use now. A record from before the notice named its models (no models
// field) said "Opus" and "Haiku" with no version: it covers only while the primary is an Opus and the decision a Haiku.
function sameModels(recorded, current) {
  const now = current.models;
  if (!now?.primary || !now?.decision) return false;
  if (recorded.models === undefined || recorded.models === null) {
    return modelRow(now.primary)?.line === 'opus' && modelRow(now.decision)?.line === 'haiku';
  }
  return recorded.models.primary === now.primary && recorded.models.decision === now.decision;
}

// A recorded notice covers the group now when it named the same chat provider and the same models, either search is off
// here now or it named the same search provider, and either pictures are not read here now or it said that they are.
// A record left behind by a missed clear never covers new recipients or other models; search or pictures turned off do
// not ask for a new notice.
export function noticeCovers(recorded, current) {
  if (!recorded || !current || typeof recorded !== 'object') return false;
  if (recorded.chat !== current.chat || !NOTICE_CHATS.includes(current.chat)) return false;
  if (!sameModels(recorded, current)) return false;
  if (current.images === true && recorded.images !== true) return false;
  return current.search === 'none' || recorded.search === current.search;
}

// Whether the group counts as told: the owner's own mark in config.json, or a notice the bot sent that still covers it.
export function groupNoticed(group, recorded, current) {
  return group?.noticeGiven === true || noticeCovers(recorded, current);
}

// Reads and checks the file: every variant is 1 to NOTICE_MAX_PARTS non-empty strings that together carry {primary},
// {decision} and {media} exactly once each and no other {…}; media.off and media.on are one line each, and so is
// memberLine, all with no placeholder. The length of a filled part is the exit's to check against the part size in use.
export function loadNoticeLines(file) {
  const parsed = JSON.parse(readFileSync(file, 'utf8'));
  const variants = parsed?.variants;
  if (!variants || typeof variants !== 'object') throw new Error('notice lines: variants missing');
  const out = {};
  for (const chat of NOTICE_CHATS) {
    for (const search of noticeSearchesOf(chat)) {
      const key = `${chat}.${search}`;
      const parts = variants[key];
      if (!Array.isArray(parts) || parts.length < 1 || parts.length > NOTICE_MAX_PARTS) throw new Error(`notice lines: ${key} needs 1 to ${NOTICE_MAX_PARTS} parts`);
      for (const p of parts) {
        if (typeof p !== 'string' || !p.trim()) throw new Error(`notice lines: ${key} has a bad part`);
      }
      const all = parts.join('\n');
      const tokens = all.match(/\{[^{}]*\}/g) ?? [];
      if (/[{}]/.test(all.replace(/\{[^{}]*\}/g, '')) || tokens.length !== NOTICE_SLOTS.length || NOTICE_SLOTS.some((t) => !tokens.includes(t))) {
        throw new Error(`notice lines: ${key} needs ${NOTICE_SLOTS.join(', ')} once each`);
      }
      out[key] = [...parts];
    }
  }
  const line = parsed.memberLine;
  if (typeof line !== 'string' || !line.trim() || /[\r\n{}]/.test(line)) throw new Error('notice lines: memberLine missing');
  const media = {};
  for (const k of ['off', 'on']) {
    const text = parsed.media?.[k];
    if (typeof text !== 'string' || !text.trim() || /[\r\n{}]/.test(text)) throw new Error(`notice lines: media.${k} missing`);
    media[k] = text;
  }
  return { variants: out, media, memberLine: line };
}
