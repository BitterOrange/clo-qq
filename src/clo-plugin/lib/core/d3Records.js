// D3 per recipient set (owner, 2026-12-15: "那可以分模型记录D3，如果换回旧的模型就不用再询问了"). A D3 decision belongs
// to the set of recipients it was made for: the chat kind and host, the primary and decision model ids, and the search
// provider with its model and host. That is everything recipients.js compares, so a change clo upgrade counts as a
// change of recipients (a new search model or host between versions included) is always a change of the set too.
//
// config.json keeps acks.d3, the decision that applies to the set in use now (every live check reads it, as before),
// acks.d3For, what acks.d3 was decided for ({ set } when the set was settled, { names } with the model names config.json
// gave when it was not, e.g. an OpenRouter selector before the first lock), and acks.d3Records, one record per set the
// owner decided for: { set, text, at }. A change of the set never files the text in use under a set it was not decided
// for, and never replaces a text kept for another set (a fresh text for a set replaces that set's older one). Group notices are not kept per set (owner, 2026-12-15: "告知不用
// 按组合保留，照旧清除"): the callers clear them as before.
import { displayNameOf } from './providers/modelLines.js';
import { providerOfConfig } from './providers/registry.js';
import { SEARCH_OFF, searchOnInConfig, searchProviderOf } from './providers/searchRegistry.js';
import { RECIPIENTS_V } from './recipients.js';

export const D3_RECORDS_MAX = 32;
const SET_FIELDS = ['chat', 'chatHost', 'primary', 'decision', 'search', 'searchModel', 'searchHost'];
const NAME_FIELDS = ['chat', 'primary', 'decision', 'search'];
const NONE = 'none';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string' && v.length > 0;
const hasText = (v) => typeof v === 'string' && v.trim().length > 0;

/** The D3 set of a recipients record (recipients.js recipientsOf), or null when a model is not settled yet. */
export function d3SetOf(recipients) {
  if (recipients?.v !== RECIPIENTS_V || !isObj(recipients.chat)) return null;
  const { kind, host, primary, decision } = recipients.chat;
  if (!isStr(kind) || !isStr(primary) || !isStr(decision)) return null;
  const search = recipients.search;
  const or = (v) => (isStr(v) ? v : NONE);
  return {
    chat: kind, chatHost: or(host), primary, decision,
    search: search?.provider ?? SEARCH_OFF, searchModel: or(search?.model), searchHost: or(search?.host),
  };
}

const isSet = (s) => isObj(s) && SET_FIELDS.every((f) => isStr(s[f]));
export const sameD3Set = (a, b) => isSet(a) && isSet(b) && SET_FIELDS.every((f) => a[f] === b[f]);
const isNames = (n) => isObj(n) && NAME_FIELDS.every((f) => isStr(n[f]));
const sameNames = (a, b) => isNames(a) && isNames(b) && NAME_FIELDS.every((f) => a[f] === b[f]);

/**
 * What acks.d3 was decided for: { set } or { names } (the config's model names when no set was settled), or null when
 * there is no D3 or it is unknown (written before acks.d3For).
 */
export function d3ForOf(acks) {
  if (!hasText(acks?.d3)) return null;
  const f = acks.d3For;
  if (isObj(f) && isSet(f.set)) return { set: f.set };
  if (isObj(f) && isNames(f.names)) return { names: f.names };
  return null;
}

/** The set acks.d3 was decided for, or null. */
export const d3BoundSet = (acks) => d3ForOf(acks)?.set ?? null;

/**
 * Whether acks.d3 is bound to model names that are not the ones cfg gives now: typed while no set was settled, and the
 * models changed by hand since. Such a text was decided for other models; it does not count (no live, no record) until
 * cfg gives those names again, and the next model change drops it.
 */
export function d3Stale(cfg) {
  const names = d3ForOf(cfg?.acks)?.names;
  return Boolean(names) && !sameNames(names, d3NamesOfConfig(cfg));
}

/** The D3 text that applies to what cfg gives now ('' when none): acks.d3, unless it is stale (d3Stale). */
export const d3InForce = (cfg) => (hasText(cfg?.acks?.d3) && !d3Stale(cfg) ? cfg.acks.d3.trim() : '');

/** One line for a person, no ID or secret in it. */
export function d3SetText(s) {
  if (!isSet(s)) return '（读不出来）';
  const name = (id) => (displayNameOf(id) ? `${displayNameOf(id)}（${id}）` : id);
  const chat = { openrouter: 'OpenRouter', anthropic: '直连 Anthropic' }[s.chat] ?? s.chat;
  const search = s.search === SEARCH_OFF ? '关' : `${s.search}${s.searchModel !== NONE ? `（${s.searchModel}）` : ''}，发往 ${s.searchHost}`;
  return `对话 ${chat}，主模型 ${name(s.primary)}，判定模型 ${name(s.decision)}，搜索 ${search}；对话发往 ${s.chatHost}`;
}

/** Problems of acks.d3For as [{ path, message }]; absent is fine. */
export function d3ForProblems(f) {
  if (f === undefined) return [];
  if (isObj(f) && ((isSet(f.set) && f.names === undefined) || (isNames(f.names) && f.set === undefined))) return [];
  return [{ path: 'acks.d3For', message: 'must be { set } or { names }; it is written by clo ack d3 and the model changes' }];
}

/** Problems of acks.d3Records as [{ path, message }]; absent is fine. */
export function d3RecordsProblems(records) {
  if (records === undefined) return [];
  if (!Array.isArray(records)) return [{ path: 'acks.d3Records', message: 'must be a list; it is written by clo ack d3 and the model changes' }];
  const out = [];
  if (records.length > D3_RECORDS_MAX) out.push({ path: 'acks.d3Records', message: `at most ${D3_RECORDS_MAX} records` });
  records.forEach((r, i) => {
    if (!(isObj(r) && isSet(r.set) && hasText(r.text) && isStr(r.at))) out.push({ path: `acks.d3Records.${i}`, message: 'must be { set: { chat, chatHost, primary, decision, search, searchModel, searchHost }, text, at }' });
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

// The records with { set, text } added only when set has no record yet: a text kept for a set is never replaced here.
const addIfNone = (records, set, text, at) => (records.some((r) => sameD3Set(r.set, set)) ? records : upsert(records, set, text, at));

const withD3 = (acks, d3, d3For, records) => {
  const next = { ...acks, d3 };
  if (d3 && d3For) next.d3For = d3For;
  else delete next.d3For;
  if (records.length || Array.isArray(acks?.d3Records)) next.d3Records = records;
  return next;
};

/**
 * acks after D3 is recorded for set: acks.d3 is the text, bound to set, and set's record holds it. A set that is not
 * settled yet (an OpenRouter selector before the first lock) gets no record: the text is bound to names, the model
 * names config.json gave, and goes to the first settled set whose config gives the same names.
 */
export function recordD3In(acks, set, text, at, names = null) {
  const t = text.trim();
  if (set) return withD3(acks, t, { set: { ...set } }, upsert(recordsOf(acks), set, t, at));
  return withD3(acks, t, isNames(names) ? { names: { ...names } } : null, recordsOf(acks));
}

/**
 * acks after the set in use moves from `from` to `to` (toNames, fromNames: the model names of the configs that render
 * `to` and `from`).
 *
 * The text in use goes only where it was decided: bound to a set, it is kept for that set (added only when that set
 * has no record); bound to names, it is a fresh decision for `to` when the names are `to`'s and replaces `to`'s older
 * record, and likewise for `from` when they are `from`'s; it is dropped when they are neither (keep or not: it was
 * decided for other models); written before acks.d3For (unbound), it is kept for `from`, the set it applied to, when
 * that set has no record yet. Then `to`'s
 * record applies; without one, a model change (keep: false) leaves no D3, and a change that never cleared D3 (keep:
 * true: a first lock, turning search off) keeps the text in use, still bound to the set it was decided for and never
 * filed under `to` (carried). Only a text written before acks.d3For, on a first lock (no `from`), is filed under `to`.
 * Returns { acks, restored, replaced, saved, dropped, carried }: restored when an older record of `to` applies;
 * replaced when the fresh text replaced an older, different record of the set it was decided for; saved when the text
 * in use is kept for a set other than `to`; dropped when a text in use could not be kept for any set and is gone (also when `to`'s own
 * record took its place); carried when the text in use stays in use for `to` without being filed under it.
 */
export function moveD3(acks, from, to, at, { keep = false, toNames = null, fromNames = null } = {}) {
  let records = recordsOf(acks);
  const inUse = hasText(acks?.d3) ? acks.d3.trim() : '';
  const bound = d3ForOf(acks);
  let home = null;
  let fresh = false;
  // Bound to the names of the config that rendered `from` (settled since, e.g. a config fixed by hand): a fresh decision
  // for `from`, as it would be for `to` below.
  const forFrom = Boolean(inUse && bound?.names && from) && sameNames(bound.names, fromNames) && !sameNames(bound.names, toNames);
  const otherNames = Boolean(inUse && bound?.names) && !forFrom && !sameNames(bound.names, toNames);
  if (inUse) {
    if (bound?.set) home = bound.set;
    else if (forFrom) { home = from; fresh = true; }
    else if (bound?.names) {
      if (!otherNames && to) { home = to; fresh = true; }
    } else home = from;
  }
  const older = fresh ? d3RecordFor({ d3Records: records }, home) : null;
  const replaced = Boolean(older) && older.text !== inUse;
  if (home) records = fresh ? upsert(records, home, inUse, at) : addIfNone(records, home, inUse, at);
  const saved = Boolean(home) && !sameD3Set(home, to);
  const dropped = Boolean(inUse) && !home;
  const own = to ? records.find((r) => sameD3Set(r.set, to)) : null;
  const base = { restored: false, replaced: false, saved, dropped: false, carried: false };
  if (own) return { ...base, acks: withD3(acks, own.text, { set: { ...to } }, records), restored: !(fresh && sameD3Set(home, to)), replaced, dropped };
  if (keep && inUse && !otherNames) {
    if (to && home) return { ...base, acks: withD3(acks, inUse, { set: { ...home } }, records), carried: true };
    // A text written before acks.d3For on the first lock (nothing settled before): filed under `to` as before.
    if (to) return { ...base, acks: withD3(acks, inUse, { set: { ...to } }, upsert(records, to, inUse, at)) };
    return { ...base, acks: withD3(acks, inUse, acks.d3For ?? null, records) };
  }
  return { ...base, acks: withD3(acks, '', null, records), dropped };
}

/** acks without set's record; acks.d3 is emptied too when set is the one acks.d3 was decided for (else current). */
export function forgetD3In(acks, set, current) {
  const records = recordsOf(acks).filter((r) => !sameD3Set(r.set, set));
  const bound = d3ForOf(acks);
  const inUse = bound?.set ? sameD3Set(set, bound.set) : !bound?.names && sameD3Set(set, current);
  return inUse ? withD3({ ...acks, d3Records: records }, '', null, records) : { ...acks, d3Records: records };
}

/** The model names config.json gives (a selector or an id each), the chat kind and the search provider. */
export function d3NamesOf({ chat, primary, decision, search }) {
  const n = { chat, primary, decision, search: search ?? SEARCH_OFF };
  return isNames(n) ? n : null;
}

/**
 * The model names cfg gives (selectors or ids, as written), the chat kind and the search provider: what a D3 typed
 * while no set is settled was decided for (acks.d3For). Null when the active provider is not readable.
 */
export function d3NamesOfConfig(cfg) {
  const p = providerOfConfig(cfg);
  if (!p) return null;
  const models = p.kind === 'openrouter' ? { primary: cfg?.claudeModel?.id, decision: cfg?.decisionModel?.id } : cfg?.providers?.[p.name]?.models ?? {};
  return d3NamesOf({ chat: p.kind, primary: models.primary, decision: models.decision, search: searchOnInConfig(cfg) ? searchProviderOf(cfg) : SEARCH_OFF });
}
