// D3 per recipient set (owner, 2026-12-15: "那可以分模型记录D3，如果换回旧的模型就不用再询问了"; "关掉搜索算换组合，按你的倾向
// 来"). A D3 decision belongs to the set of recipients it was made for: the chat kind and host, the primary and decision
// model ids, and the search provider with its model and host. That is everything recipients.js compares, so a change
// clo upgrade counts as a change of recipients is always a change of the set too.
//
// The rules (DECISIONS.md, 用户定的（2026-12-15，D3 按接收方组合记录）):
//   - A D3 is recorded only for a settled set (the models locked, the config matching the locks): before that there is
//     nothing to file it under, and the console refuses with D3_NEEDS_LOCK.
//   - It is filed under exactly that set (acks.d3Records: { set, text, at }); a fresh decision for a set replaces that
//     set's older record.
//   - What counts is the record of the set in use (d3InForce), in every live check and every report alike; acks.d3 is
//     only a copy of it that the writers here keep, and a text there that is no record never counts. Any change of the
//     set leaves every record where it is; the new set's record applies, else acks.d3 is empty.
//   - No path files a text under a set other than the one it was recorded for.
//   - A single acks.d3 from before the records (no acks.d3Records at all) is filed under the set it applied to when
//     that set is settled and unambiguous, else dropped. acks.d3For, written by a development version of this range,
//     is accepted and dropped.
// Group notices are not kept per set (owner, 2026-12-15: "告知不用按组合保留，照旧清除"): the callers clear them as before.
import { displayNameOf } from './providers/modelLines.js';
import { SEARCH_OFF } from './providers/searchRegistry.js';
import { RECIPIENTS_V } from './recipients.js';

export const D3_RECORDS_MAX = 32;
/** What the console says when a D3 cannot be recorded yet. */
export const D3_NEEDS_LOCK = '先锁定模型（clo model refresh / clo model lock …），再记录 D3';
const SET_FIELDS = ['chat', 'chatHost', 'primary', 'decision', 'search', 'searchModel', 'searchHost'];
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

/**
 * The D3 text that counts now for the set in use ('' when none). The writers here keep acks.d3 equal to that set's
 * record, but what counts is the record itself: a single acks.d3 from before the records (d3Legacy) counts as before
 * until it is filed, and only when `set` is settled and is the set it applied to (legacyHome, by default `set`);
 * otherwise only the record filed under `set` counts, whatever acks.d3 holds (a hand edit there never counts; every
 * config made from config.example.json, by clo move import or by the console has acks.d3Records, so a text there is
 * never legacy). set: the settled set in use, or null when it is not settled (nothing counts). A caller that has no set
 * to pass (undefined) gets acks.d3 only when it is the text of a record kept here: the writers keep it so.
 */
export function d3InForce(cfg, set, legacyHome = set) {
  const acks = cfg?.acks;
  if (d3Legacy(acks)) {
    // A legacy text counts only for the settled set it applied to (legacyHome; the set in use when the caller has no
    // other to say): with the set not settled, or another set than its own, nothing counts.
    if (set === undefined) return acks.d3.trim();
    return isSet(set) && sameD3Set(legacyHome, set) ? acks.d3.trim() : '';
  }
  if (set === undefined) {
    const t = hasText(acks?.d3) ? acks.d3.trim() : '';
    return t && recordsOf(acks).some((r) => r.text === t) ? t : '';
  }
  return d3RecordFor(acks, set)?.text ?? '';
}

/** acks.d3 holds a text that is no record kept here and is not a single text from before the records: it never counts. */
export const d3Stray = (acks) => hasText(acks?.d3) && !d3Legacy(acks) && !recordsOf(acks).some((r) => r.text === acks.d3.trim());

/**
 * A single acks.d3 from before the records: a text with no acks.d3Records at all and no acks.d3For (a text with acks.d3For
 * is a development version's, carried or bound to names: it is not filed anywhere).
 */
export const d3Legacy = (acks) => hasText(acks?.d3) && !Array.isArray(acks?.d3Records) && acks?.d3For === undefined;

/** One line for a person, no ID or secret in it. */
export function d3SetText(s) {
  if (!isSet(s)) return '（读不出来）';
  const name = (id) => (displayNameOf(id) ? `${displayNameOf(id)}（${id}）` : id);
  const chat = { openrouter: 'OpenRouter', anthropic: '直连 Anthropic' }[s.chat] ?? s.chat;
  const search = s.search === SEARCH_OFF ? '关' : `${s.search}${s.searchModel !== NONE ? `（${s.searchModel}）` : ''}，发往 ${s.searchHost}`;
  return `对话 ${chat}，主模型 ${name(s.primary)}，判定模型 ${name(s.decision)}，搜索 ${search}；对话发往 ${s.chatHost}`;
}

/** Problems of acks.d3Records as [{ path, message }]; absent is fine. */
export function d3RecordsProblems(records) {
  if (records === undefined) return [];
  if (!Array.isArray(records)) return [{ path: 'acks.d3Records', message: 'must be a list; it is written by clo ack d3' }];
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

// The records with { set, text } put in, replacing the one for the same set. The oldest go past the cap; the new one stays.
function upsert(records, set, text, at) {
  const kept = records.filter((r) => !sameD3Set(r.set, set));
  const same = records.find((r) => sameD3Set(r.set, set) && r.text === text);
  const next = [...kept, { set: { ...set }, text, at: same?.at ?? at }];
  return next.slice(Math.max(0, next.length - D3_RECORDS_MAX));
}

// acks with d3 and the records written; acks.d3For (a development version's) goes.
function withD3(acks, d3, records, writeRecords) {
  const next = { ...acks, d3 };
  delete next.d3For;
  if (writeRecords || records.length || Array.isArray(acks?.d3Records)) next.d3Records = records;
  return next;
}

/** acks after D3 is recorded for set, which must be settled: acks.d3 is the text and set's record holds it. */
export function recordD3In(acks, set, text, at) {
  if (!isSet(set)) throw new Error('a D3 is recorded only for a settled set');
  const t = String(text).trim();
  return withD3(acks, t, upsert(recordsOf(acks), set, t, at), true);
}

/**
 * acks for the set `to` (null when not settled), with what happened for the owner to read.
 *
 * from: the set acks.d3 has been the record of (what ran before the change; the same as `to` when nothing changes).
 * legacyHome: the set a single acks.d3 from before the records applied to, when settled and unambiguous; null drops it.
 *
 * Returns { acks, changed, restored, kept, migrated, legacyDropped, strayDropped, empty }:
 *   changed: `to` is not `from`; restored: `to`'s earlier record applies after a change; kept: `from` has its own
 *   record, which stays filed there after a change; migrated: a legacy text was filed under legacyHome; legacyDropped: a legacy text
 *   had no settled, unambiguous set and is gone; strayDropped: acks.d3 held a text that was not `from`'s record (a hand
 *   edit, or a development version's carried or name-bound text): it never counted for any set here and is gone;
 *   empty: `to` has no record (or is not settled), so there is no D3 now.
 */
export function d3Settle(acks, { from = null, to = null, legacyHome = from, at }) {
  let records = recordsOf(acks);
  const inUse = hasText(acks?.d3) ? acks.d3.trim() : '';
  const legacy = d3Legacy(acks);
  let migrated = false;
  let legacyDropped = false;
  let strayDropped = false;
  if (legacy) {
    if (isSet(legacyHome)) {
      records = upsert(records, legacyHome, inUse, at);
      migrated = true;
    } else legacyDropped = true;
  } else if (inUse) {
    // Only a text that is no record at all is stray: one that is some set's record is that set's, and stays filed there.
    strayDropped = !records.some((r) => r.text === inUse);
  }
  const changed = !(sameD3Set(from, to) || (!from && !to));
  const own = d3RecordFor({ d3Records: records }, to);
  const home = migrated ? legacyHome : from;
  // The set left behind keeps its own record, whatever acks.d3 held (an earlier settle on an unsettled set empties it).
  const kept = changed && isSet(home) && Boolean(d3RecordFor({ d3Records: records }, home)) && !sameD3Set(home, to);
  // With no change of the set: acks.d3 held another set's record (it stays filed there), or the set is not settled.
  const moved = !changed && Boolean(inUse) && !legacy && !strayDropped && (own?.text ?? '') !== inUse;
  return {
    acks: withD3(acks, own?.text ?? '', records, migrated),
    changed, restored: changed && Boolean(own), kept, migrated, legacyDropped, strayDropped, moved, empty: !own,
  };
}

/** acks without set's record; acks.d3 is emptied too when set is current (the set in use), or acks.d3 is the forgotten
 * text and not the current set's own. */
export function forgetD3In(acks, set, current) {
  const gone = d3RecordFor(acks, set);
  const records = recordsOf(acks).filter((r) => !sameD3Set(r.set, set));
  const inUse = hasText(acks?.d3) ? acks.d3.trim() : '';
  const stillOwn = d3RecordFor({ d3Records: records }, current)?.text === inUse;
  return withD3(acks, sameD3Set(set, current) || (gone?.text === inUse && !stillOwn) ? '' : (acks?.d3 ?? ''), records, true);
}

/**
 * What the owner reads about D3 now (clo status, clo d3 list), from the one rule the live checks use (d3InForce):
 * { inForce, recorded, own, legacy, legacyHomed, stray }. current: the settled set in use, or null; legacyHome: the set
 * a single acks.d3 from before the records would be filed under (null: it would be dropped).
 */
export function d3View(cfg, current, legacyHome = current) {
  const acks = cfg?.acks;
  const inForce = d3InForce(cfg, current ?? null, legacyHome);
  const legacy = d3Legacy(acks);
  const own = legacy ? null : d3RecordFor(acks, current);
  return { inForce, recorded: Boolean(inForce), own, legacy, legacyHomed: legacy && isSet(legacyHome), stray: d3Stray(acks) };
}

/**
 * The lines the owner reads about D3 after d3Settle (r), with the date of the record that applies. Every line is about
 * what d3Settle did; nothing is printed when nothing changed.
 */
export function d3SettleLines(r, { to = null } = {}) {
  const lines = [];
  if (r.migrated) lines.push('以前的版本记的那条 D3（只有 acks.d3，没有按组合记）已记到它适用的那个接收方组合下。');
  if (r.legacyDropped) lines.push('以前的版本记的那条 D3（只有 acks.d3）定不下是给哪个接收方组合记的（当时模型没锁定，或配置和生效的不一致），没有保留，已清除。');
  if (r.strayDropped) lines.push('config.json 里的 acks.d3 不是任何接收方组合的记录（手改过，或是开发中的版本留下的），不算数，已清除；按组合记下的记录没有动（clo d3 list 查看）。');
  if (r.kept) lines.push('原来那条 D3 留在原来的接收方组合下，换回那个组合时照样适用，不用重新记录。');
  if (r.moved) {
    if (!to) lines.push(`D3：现在的接收方组合还定不下来（模型没锁定，或 config.json 的模型和锁定的不一致），现在没有 D3；按组合记下的记录都还在（clo d3 list 查看），组合定下来后它自己的那条照样适用。${D3_NEEDS_LOCK}。`);
    else if (!r.empty) lines.push('D3：config.json 里的 acks.d3 原来是别的接收方组合的记录（那条还在它自己的组合下），现在换成这个组合自己的记录（clo d3 list 查看）。');
    else lines.push('D3：config.json 里的 acks.d3 原来是别的接收方组合的记录（那条还在它自己的组合下），不适用于现在的组合，已拿掉；现在的组合还没有记录，要 clo ack d3 <决定>（或在终端里运行 clo mode live，按提示填写）。');
    return lines;
  }
  if (!r.changed && !r.migrated && !r.legacyDropped && !r.strayDropped) return lines;
  if (r.restored) {
    const at = String(d3RecordFor(r.acks, to)?.at ?? '').slice(0, 10);
    lines.push(`D3：现在的接收方组合以前记录过${at ? `（${at}）` : ''}，那条记录现在适用，不用重新记录（clo d3 list 查看）。`);
  } else if (!r.empty) {
    if (!r.migrated) lines.push('D3：现在适用的是这个接收方组合自己的记录（clo d3 list 查看）。');
  } else if (!to) lines.push(`D3：现在的接收方组合还定不下来（模型没锁定，或 config.json 的模型和锁定的不一致），没有 D3。${D3_NEEDS_LOCK}。`);
  else if (r.empty) lines.push('D3：现在的接收方组合还没有记录，要 clo ack d3 <决定>（或在终端里运行 clo mode live，按提示填写）。');
  return lines;
}
