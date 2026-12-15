// D3 per recipient set (owner, 2026-12-15: "那可以分模型记录D3，如果换回旧的模型就不用再询问了"). A D3 decision belongs
// to the set of recipients it was made for: the chat kind, the primary and decision model ids, and the search provider
// (whose model and host are fixed by the provider: SEARCH_MODEL, searchOwnBase). Hosts are left out: outside test mode
// they are fixed per kind.
//
// config.json keeps acks.d3, the decision that applies to the set in use now (every live check reads it, as before),
// and acks.d3Records, one record per set the owner decided for: { set, text, at }. A change of the set saves the text
// in use under the old set and takes the new set's record, if there is one. Group notices are not kept per set (owner,
// 2026-12-15: "告知不用按组合保留，照旧清除"): the callers clear them as before.
import { displayNameOf } from './providers/modelLines.js';
import { SEARCH_OFF } from './providers/searchRegistry.js';
import { RECIPIENTS_V } from './recipients.js';

export const D3_RECORDS_MAX = 32;
const SET_FIELDS = ['chat', 'primary', 'decision', 'search'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.length > 0;
const hasText = (v) => typeof v === 'string' && v.trim().length > 0;

/** The D3 set of a recipients record (recipients.js recipientsOf), or null when a model is not settled yet. */
export function d3SetOf(recipients) {
  if (recipients?.v !== RECIPIENTS_V || !isObj(recipients.chat)) return null;
  const { kind, primary, decision } = recipients.chat;
  if (!isStr(kind) || !isStr(primary) || !isStr(decision)) return null;
  return { chat: kind, primary, decision, search: recipients.search?.provider ?? SEARCH_OFF };
}

const isSet = (s) => isObj(s) && SET_FIELDS.every((f) => isStr(s[f]));
export const sameD3Set = (a, b) => isSet(a) && isSet(b) && SET_FIELDS.every((f) => a[f] === b[f]);

/** One line for a person, no ID or secret in it. */
export function d3SetText(s) {
  if (!isSet(s)) return '（读不出来）';
  const name = (id) => (displayNameOf(id) ? `${displayNameOf(id)}（${id}）` : id);
  const chat = { openrouter: 'OpenRouter', anthropic: '直连 Anthropic' }[s.chat] ?? s.chat;
  return `对话 ${chat}，主模型 ${name(s.primary)}，判定模型 ${name(s.decision)}，搜索 ${s.search === SEARCH_OFF ? '关' : s.search}`;
}

/** Problems of acks.d3Records as [{ path, message }]; absent is fine. */
export function d3RecordsProblems(records) {
  if (records === undefined) return [];
  if (!Array.isArray(records)) return [{ path: 'acks.d3Records', message: 'must be a list; it is written by clo ack d3 and the model changes' }];
  const out = [];
  if (records.length > D3_RECORDS_MAX) out.push({ path: 'acks.d3Records', message: `at most ${D3_RECORDS_MAX} records` });
  records.forEach((r, i) => {
    if (!(isObj(r) && isSet(r.set) && hasText(r.text) && isStr(r.at))) out.push({ path: `acks.d3Records.${i}`, message: 'must be { set: { chat, primary, decision, search }, text, at }' });
    else if (records.findIndex((o) => sameD3Set(o?.set, r.set)) !== i) out.push({ path: `acks.d3Records.${i}`, message: 'a second record for the same set' });
  });
  return out;
}

const recordsOf = (acks) => (Array.isArray(acks?.d3Records) ? acks.d3Records.filter((r) => isObj(r) && isSet(r.set)) : []);

/** The record kept for set, or null. */
export const d3RecordFor = (acks, set) => (set ? recordsOf(acks).find((r) => sameD3Set(r.set, set)) ?? null : null);

// The records with { set, text } put in (replacing one for the same set). The oldest go past the cap; the new one stays.
function upsert(records, set, text, at) {
  const kept = records.filter((r) => !sameD3Set(r.set, set));
  const same = records.find((r) => sameD3Set(r.set, set) && r.text === text.trim());
  const next = [...kept, { set: { ...set }, text: text.trim(), at: same?.at ?? at }];
  return next.slice(Math.max(0, next.length - D3_RECORDS_MAX));
}

/**
 * acks after D3 is recorded for set: acks.d3 is the text, and set's record holds it. A set that is not settled yet
 * (an OpenRouter selector before the first lock) gets no record; the next change of the set saves it.
 */
export function recordD3In(acks, set, text, at) {
  const next = { ...acks, d3: text.trim() };
  if (set) next.d3Records = upsert(recordsOf(acks), set, text, at);
  return next;
}

/**
 * acks after the set in use moves from `from` to `to`. The text in use is saved under `from` (when there is one and
 * `from` is settled). Then `to`'s record applies; without one, a model change (keep: false) leaves no D3, as before,
 * and a change that never cleared D3 (keep: true: a first lock, turning search off) keeps the text and records it for
 * `to`. Returns { acks, restored, saved, dropped }: restored when `to`'s own record applies; dropped when a text in
 * use could not be saved because `from` was not settled.
 */
export function moveD3(acks, from, to, at, { keep = false } = {}) {
  let records = recordsOf(acks);
  const inUse = hasText(acks?.d3) ? acks.d3.trim() : '';
  let saved = false;
  let dropped = false;
  if (inUse && from) {
    records = upsert(records, from, inUse, at);
    saved = true;
  } else if (inUse && !keep) dropped = true;
  const own = to ? records.find((r) => sameD3Set(r.set, to)) : null;
  let d3 = '';
  if (own) d3 = own.text;
  else if (keep && inUse) {
    d3 = inUse;
    if (to) records = upsert(records, to, inUse, at);
  }
  const next = { ...acks, d3 };
  if (records.length || Array.isArray(acks?.d3Records)) next.d3Records = records;
  return { acks: next, restored: Boolean(own), saved, dropped };
}

/** acks without set's record; acks.d3 is emptied too when set is the one in use. */
export function forgetD3In(acks, set, current) {
  const next = { ...acks, d3Records: recordsOf(acks).filter((r) => !sameD3Set(r.set, set)) };
  if (sameD3Set(set, current)) next.d3 = '';
  return next;
}
