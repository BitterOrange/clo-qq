// Budget ledger. Money is integer micro-USD. Every reservation commits before the money is spent.
import { randomUUID } from 'node:crypto';
import { shanghaiDay, shanghaiDayStart, utcDay } from './ids.js';
import {
  HARD_CAP_PAUSE, LIVE_CODES, limitPauseOf, OPENROUTER_LIMIT_SOURCES, OWNER_CLEARED_PROVIDER_PAUSES,
  PROVIDER_KINDS, QUOTA_PAUSES, hardCapControlKey, hardCapPauseKey, providerOfEffective,
} from './providers/registry.js';
import { pauseRank } from './store.js';
import { budgetLinesOf, budgetMonthOf, monthlyOn, resetDayOf } from './budgetLines.js';
import { GEO_US_MULTIPLIER, inlineFeeMicros, searchHoldMicros } from './providers/cost.js';
import {
  SEARCH_CAP_CODES, SEARCH_CAP_PAUSE, SEARCH_CAPS, SEARCH_HOLD_INPUT_TOKENS, SEARCH_LAST_PROVIDER, SEARCH_LOCK_ID, SEARCH_OWNER_CLEARS,
  SEARCH_PAUSE_KEY, SEARCH_PAUSE_REASONS, SEARCH_ROW_PROVIDER, SEARCH_TIER, searchCapControlKey, searchCapPauseKey,
  searchCapsOf, searchDayCounter, searchEventCounter, searchInline, searchOfEffective, searchPauseRank, searchRulesRecorded, searchStartCheck,
} from './providers/searchRegistry.js';

const KEY_TIMEOUT_MS = 8000;
const TICK_MS = 60000;
const CONNECTED_READ_MS = 10 * 60000;
const REBASE_AFTER_MS = 30 * 24 * 3600000;
const DAY_MS = 24 * 3600000;
const BASELINE_META = 'key_baseline';
const KEY_LIMIT_SEEN = 'key_limit_seen';
const RESIDUAL_COUNT = 'residual_over';
const STREAK_KEY = 'provider_fail_streak';
const STREAK_TTL_MS = 7 * 24 * 3600000;
const DECISION_STREAK_KEY = 'decision_fail_streak';
const DECISION_BREAKER = 'decision_paused';
const DECISION_RETRY_MS = 10 * 60000;
const LIMIT_SOURCES = new Set(OPENROUTER_LIMIT_SOURCES);
// provider_fail where no Key read can lift it (caps.ownerClearsProviderFail): this long after the pause began, or after
// the last trial began, one addressed turn is let through as a trial (owner's decision, 2026-12-25). Always the same
// wait. budget.providerRetryMs replaces it, for tests.
export const PROVIDER_RETRY_MS = 10 * 60000;
// How long a hold can belong to a turn still running: a turn ends by the passive window's 285 s and a short grace after
// it, so an older hold is one whose settlement was never written, and it counts in full.
const RUNNING_HOLD_MS = 15 * 60000;
// Who wrote the pause's row last: this name means a trial has run since the pause began, for clo status.
const TRIAL_BY = 'trial';
// No Key read can lift these: usage_unavailable waits for a person to look, and credits for a person to top up.
const OWNER_CLEARS = new Set(['usage_unavailable', 'openrouter_credits']);
// A provider whose Key cannot be read has nothing that could lift its pauses but the owner (decisions D3 to D5).
const OWNER_CLEARS_PROVIDER = new Set(OWNER_CLEARED_PROVIDER_PAUSES);
const HARD_CAP_CODES = new Set([LIVE_CODES.hardCap, LIVE_CODES.providerRules]);
const CREDITS_PROBE = 'credits_probe';
const CLEAR_ON_CLEAN_READ = new Set(['key_read_failed', 'residual', 'provider_fail', 'openrouter_key_limit']);
const CLEAR_WHEN_SETTLED = new Set(['crash_unsettled', 'usage_missing']);
// A Key read says nothing about credits, so this pause clears only after a wait. If credits are still out, a
// decision's 402 pauses again at once, and primary calls, whose failures carry no status, after one failure streak
// with no paid success since. Either way with a fresh time: bounded to one round per wait. Whether a failed call
// costs money has not been observed, so its hold stays counted until something settles it.
const CREDITS_RETRY_MS = 3600000;
// After this long with paid work able to run and no paid success, a failure streak says nothing about those credits:
// it is provider_fail again. A pause cannot age the probe. Its control value is the absolute expiry while paid work can
// run, and f<ms left> during a pause, so a lift gives back exactly what was left. Lifting a credits pause gives a full life.
const CREDITS_PROBE_TTL_MS = 24 * 3600000;
// A row with no usage is cleared after this long with this many clean Key reads. The delay is provisional:
// the real reporting lag has not been measured (Q5). Budget fields can override both.
const UNSETTLED_CLEAR_MS = 15 * 60000;
const UNSETTLED_CLEAR_READS = 3;
// estimateTokens of the largest decision input: prompt + 15 lines of 200 + current of 800, all characters JSON writes
// as \uXXXX, which the body escapes twice: about 10240. Nothing strips them on the way in. fix2-decision.test.mjs holds this
// to it. What a model really spends on them has not been measured; settling counts the real cost.
export const DECISION_INPUT_TOKENS = 10500;
// The same measure for the search request (search on in the group): the base prompt with the search
// addendum, and the larger schema. search-decision.test.mjs holds this to it.
export const SEARCH_DECISION_INPUT_TOKENS = 11500;
// The same measure for a follow-up decision: the base prompt with the follow-up addendum, and last_answer (240
// characters). gate-followup.test.mjs holds this to it.
export const FOLLOWUP_DECISION_INPUT_TOKENS = 11500;
const DECISION_HOLDS = Object.freeze({ decision: DECISION_INPUT_TOKENS, search_decision: SEARCH_DECISION_INPUT_TOKENS, followup_decision: FOLLOWUP_DECISION_INPUT_TOKENS });

export const usdToMicros = (usd) => Math.round(usd * 1e6);

// Search (docs/search-contract.md section 7). On OpenRouter the search Key's daily limit is search's only hard cap; on
// a provider whose Key cannot be read it is the owner's attested prepaid balance. These are local.
const SEARCH_STREAK_KEY = 'search_fail_streak';
const SEARCH_RETRY_MS = 10 * 60000;
const SEARCH_RESIDUAL_COUNT = 'search_residual_over';
const SEARCH_KEY_LIMIT_SEEN = 'search_key_limit_seen';
// The last light reconciliation, for `clo budget` to show: the UTC day, the search Key's figure and the local rows' total.
export const SEARCH_LAST_READ = 'search_key_last_read';
const SEARCH_LIFTED_BY_READ = new Set(['key_limit', 'residual', 'key_read_failed']);
const SEARCH_CAP_CODE_SET = new Set(Object.values(SEARCH_CAP_CODES));
// Rows of a provider whose Key cannot be read carry that provider's lock id as their model. They never explain the
// OpenRouter search Key's day figure: that Key did not pay for them.
const UNREAD_SEARCH_MODELS = Object.keys(SEARCH_CAPS).filter((p) => SEARCH_CAPS[p].keyReadable !== true).map((p) => SEARCH_LOCK_ID[p]);
// What a search row settles at when no figure came for it: its hold, never less (decision D3).
const SEARCH_HOLD_SOURCE = 'search_hold';
const searchDayExpiry = (at) => shanghaiDayStart(at) + 2 * DAY_MS;

class SearchRefused extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

// One primary call at its worst. The system block is marked for caching, and which part of the input that is goes
// unmeasured here, so all of it is priced at the dearer of the input and cache-write rates. There is no hidden second
// call, so a required turn holds one call.
export function replyHoldMicros(kind, primary) {
  if (kind !== 'reply_required' && kind !== 'reply_optional') throw new TypeError(`ledger.holdMicros: unknown kind ${kind}`);
  const { price } = primary;
  if (!price) throw new Error('callWorstMicros: price is not locked');
  const inputPerM = Math.max(price.inputPerM, price.cacheWritePerM ?? price.inputPerM);
  return Math.ceil(primary.contextTokens * inputPerM + primary.maxTokens * price.outputPerM);
}

function microsOf(v) {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? usdToMicros(n) : null;
}

// getProvider(eff) gives the provider entry that spends under that effective file (registry shape), or null when none
// can be named. Its caps decide whether the Key can be read at all: an Anthropic Key is never sent to OpenRouter's /key.
// Each call resolves the provider once, from the very eff it uses, so one call never mixes two reads of the file. An
// unreadable file names no provider: the implicit OpenRouter entry would read and pause on the wrong Key.
// getSearchKey: the search Key, with search on only. It is never the chat Key, and it is read only
// against the search block's own base, and only on a search provider whose Key can be read: no /key request ever goes
// to another one.
// searchRules: whether live with search is recorded as allowed for a provider. Only a test passes another.
export function createLedger({ store, getEffective, fetch = globalThis.fetch, getKey, getSearchKey = () => null, log = () => {}, now = Date.now, setTimer = setInterval, clearTimer = clearInterval, getProvider = (eff) => (eff == null ? null : providerOfEffective(eff)), searchRules = searchRulesRecorded }) {
  const { q } = store;
  const provider = (eff) => {
    try {
      return getProvider(eff) ?? null;
    } catch {
      return null;
    }
  };
  // No provider means nothing can be sent, and nothing is read either.
  const keyReadable = (p) => p?.caps?.keyReadable === true;
  // What reservations.provider holds: the kind, or NULL for the implicit OpenRouter entry.
  const providerColumn = (p) => (p.implicit ? null : p.kind);
  // The rows the OpenRouter Key figure can speak for.
  const OPENROUTER_ROWS = "(provider IS NULL OR provider='openrouter')";
  let keyFailures = 0;
  let searchKeyFailures = 0;
  let searchStarted = false;
  let lastSearchReadAt = 0;
  let timer = null;
  let liveStarted = false;
  let lastReadAt = 0;
  // The turn let through provider_fail as its trial: { eventKey, at }, at being the pause's own time as the trial wrote
  // it. In memory only: a restart ends it with the turn, and the pause and its clock are in the store. It holds only
  // while the pause still carries that time, so a pause lifted and taken again, or a trial whose transaction was
  // rolled back, is nobody's trial.
  let trial = null;

  // where: an extra condition on the rows, fixed text from this file only.
  function localMicros(day, where = '1=1') {
    return q(`SELECT COALESCE(SUM(CASE status WHEN 'settled' THEN actual_micros WHEN 'released' THEN 0 ELSE held_micros END), 0) AS m
              FROM reservations WHERE local_day=? AND ${where}`).get(day).m;
  }

  // Lifetime usage now, minus lifetime usage at the start of the Shanghai day.
  function providerMicros(at) {
    const latest = q('SELECT usage_micros AS u FROM key_snapshots ORDER BY taken_at DESC LIMIT 1').get();
    if (!latest) return 0;
    const dayStart = shanghaiDayStart(at);
    const base = q('SELECT usage_micros AS u FROM key_snapshots WHERE taken_at<=? ORDER BY taken_at DESC LIMIT 1').get(dayStart)
      ?? q('SELECT usage_micros AS u FROM key_snapshots WHERE taken_at>? ORDER BY taken_at ASC LIMIT 1').get(dayStart);
    return Math.max(0, latest.u - base.u);
  }

  function spent(at = now()) {
    const day = shanghaiDay(at);
    const local = localMicros(day);
    // Search rows have a Key of their own, and the chat Key's figure says nothing about them: the larger of the chat
    // rows and the chat Key's figure, plus the search rows. Before search every row was the chat Key's.
    const searchLocal = localMicros(day, `provider='${SEARCH_ROW_PROVIDER}'`);
    const provider = providerMicros(at);
    const tiers = store.spendByTier(day);
    const unsettled = q("SELECT COUNT(*) AS n, COALESCE(SUM(held_micros), 0) AS m FROM reservations WHERE status='unsettled'").get();
    return {
      effectiveMicros: Math.max(local - searchLocal, provider) + searchLocal,
      localMicros: local,
      providerMicros: provider,
      byTier: { interject: tiers.interject, named: tiers.named, addressed: tiers.addressed, search: tiers.search ?? 0 },
      unsettled: unsettled.n,
      unsettledMicros: unsettled.m,
    };
  }

  // The month's local spend on the days before today (budgetLines.js), only with budget.monthlyUsd. Local rows only: a
  // day's Key figure is read for that day alone, and a month of them is not kept.
  function monthSpentBefore(budget, at) {
    const day = shanghaiDay(at);
    const { start } = budgetMonthOf(day, resetDayOf(budget));
    return q(`SELECT COALESCE(SUM(CASE status WHEN 'settled' THEN actual_micros WHEN 'released' THEN 0 ELSE held_micros END), 0) AS m
              FROM reservations WHERE local_day>=? AND local_day<?`).get(start, day).m;
  }

  // Today's lines in micro-USD (budgetLines.js). eff: the effective file already read by the caller.
  function linesOf(eff, at = now()) {
    const budget = eff?.budget;
    const day = shanghaiDay(at);
    return budgetLinesOf(budget, { day, monthSpentBeforeMicros: monthlyOn(budget) ? monthSpentBefore(budget, at) : 0 });
  }

  // What this event's own rows of today hold: a turn is let through on what was spent before it (user's decision,
  // 2026-12-21), so its own decision, reply and search holds do not stop it. tier: only rows of that tier.
  function ownMicros(eventKey, day, tier = null) {
    if (typeof eventKey !== 'string' || !eventKey) return 0;
    const where = tier === null ? '' : ' AND tier=?';
    const args = tier === null ? [day, eventKey] : [day, eventKey, tier];
    return q(`SELECT COALESCE(SUM(CASE status WHEN 'settled' THEN actual_micros WHEN 'released' THEN 0 ELSE held_micros END), 0) AS m
              FROM reservations WHERE local_day=? AND event_key=?${where}`).get(...args).m;
  }

  // What the probe has left at a moment. Not a positive number means there is no live probe.
  function probeLeftAt(at) {
    const raw = store.getControl(CREDITS_PROBE);
    if (raw === null) return 0;
    if (raw.startsWith('f')) return Number(raw.slice(1));
    // '1' is a value written before the expiry was stored: it lives from when it was written.
    const expiresAt = raw === '1' ? store.controlUpdatedAt(CREDITS_PROBE) + CREDITS_PROBE_TTL_MS : Number(raw);
    return expiresAt - at;
  }

  const probeLive = () => probeLeftAt(now()) > 0;

  function pausePaid(reason, by = 'ledger') {
    store.tx(() => {
      const old = store.getControl('paid_paused');
      if (old !== null && pauseRank(old) > pauseRank(reason)) return;
      if (old === reason) return;
      // What replaces it says nothing about credits, and lifts with no wait, so the probe bounds what follows.
      if (old === 'openrouter_credits') {
        store.setControl(CREDITS_PROBE, `f${CREDITS_PROBE_TTL_MS}`, 'ledger');
      } else {
        // A pause the store wrote at recovery froze nothing, so its own start is what counts.
        const left = probeLeftAt(old === null ? now() : store.controlUpdatedAt('paid_paused'));
        if (left > 0) store.setControl(CREDITS_PROBE, `f${left}`, 'ledger');
        // Died with paid work open, so the next lift must not bring it back.
        else store.delControl(CREDITS_PROBE);
      }
      store.setControl('paid_paused', reason, by);
      store.addAlert('paid_paused', { reason });
      log('paid_paused', { reason });
    });
  }

  // Holds of other events' turns still running: worst cases that mostly come back, so nothing is decided on them (owner's
  // decision, 2026-12-25). An unsettled row is not running and counts in full, and so does a hold too old to be running
  // (RUNNING_HOLD_MS). A row with no event is another's.
  function othersHeld(eventKey, day, at) {
    return q(`SELECT COALESCE(SUM(held_micros), 0) AS total, COALESCE(SUM(CASE WHEN provider='${SEARCH_ROW_PROVIDER}' THEN held_micros END), 0) AS search,
                     COALESCE(SUM(CASE WHEN tier='interject' THEN held_micros END), 0) AS interject
              FROM reservations WHERE local_day=? AND status='held' AND created_at>? AND (event_key IS NULL OR event_key<>?)`).get(day, at - RUNNING_HOLD_MS, eventKey ?? '');
  }

  // The one figure a turn is let through on, or refused on (reserveRow, searchRoomReason, quotaOut): what today has
  // spent, this event's own rows included, without the holds of other turns still running. They come out of the local
  // rows before the larger of those and the chat Key's figure is taken: that figure has no holds in it. The day can so
  // end above its line by the turns that ran at the same time (window.maxConcurrentTurns), not by one.
  function spentNow(eventKey, at, s) {
    const day = shanghaiDay(at);
    const running = othersHeld(eventKey, day, at);
    const search = localMicros(day, `provider='${SEARCH_ROW_PROVIDER}'`);
    const chat = Math.max(s.localMicros - search - (running.total - running.search), s.providerMicros);
    return { micros: chat + search - running.search, interjectMicros: s.byTier.interject - running.interject };
  }

  const unsettledRows = () => q("SELECT COUNT(*) AS n FROM reservations WHERE status='unsettled'").get().n;

  const providerRetryMs = (eff) => eff?.budget?.providerRetryMs ?? PROVIDER_RETRY_MS;
  // Whether the pause in force is one a trial can end.
  const trialPause = (eff) => store.getControl('paid_paused') === 'provider_fail' && provider(eff)?.caps?.ownerClearsProviderFail === true;
  // From when a trial may run. A pause time ahead of the clock was written before the clock was set back: it says nothing
  // about the wait, so a trial may run now, and writes the time again.
  const trialFrom = (eff, at) => {
    const since = store.controlUpdatedAt('paid_paused');
    return since > at ? at : since + providerRetryMs(eff);
  };
  const trialDue = (eff, at) => trialPause(eff) && at >= trialFrom(eff, at);

  // Whether this event is the trial now running past the pause in force. Everything else that reads the paid pause for a
  // turn (the gate before its primary call, a connect retry) asks this for that turn's own event.
  function paidTrial(eventKey, eff = getEffective()) {
    if (trial === null || typeof eventKey !== 'string' || trial.eventKey !== eventKey) return false;
    return trialPause(eff) && store.controlUpdatedAt('paid_paused') === trial.at;
  }

  // For clo status: null unless provider_fail is in force on a provider where a trial can end it. nextAt: from when an @
  // or a reply to her may be the next trial. lastTrialAt: when the last one began, or null; the pause is still there, so
  // it has not brought her back. blocked: what would keep that @ from being a trial as things stand, or null: 'mode'
  // (not live), 'paused' (everything is paused), 'hard_cap', or 'budget' (the day's line is reached, by reserve's figure).
  // unsettled: how many rows would turn a cleared pause into usage_missing (clearOwnerPause).
  function paidTrialState() {
    const eff = getEffective();
    if (!trialPause(eff)) return null;
    const at = now();
    const since = store.controlUpdatedAt('paid_paused');
    const by = q("SELECT updated_by AS by FROM control WHERE key='paid_paused'").get()?.by;
    const blocked = eff.mode !== 'live' ? 'mode'
      : store.pauseState(null).global ? 'paused'
        : store.getControl(hardCapPauseKey(provider(eff).kind)) !== null ? 'hard_cap'
          : spentNow(null, at, spent(at)).micros >= linesOf(eff, at).addressed ? 'budget' : null;
    return { nextAt: trialFrom(eff, at), lastTrialAt: by === TRIAL_BY ? since : null, blocked, unsettled: unsettledRows() };
  }

  // provider: only 'search', and only with the search tier, which always takes it. Every other row carries the kind
  // spending now. A search row needs search on, no search pause, and the whole day's spend within searchUsd.
  // trial: the caller's word that this is the reply of a real @ or a reply to her, the only turns that may be the trial
  // past provider_fail. -> { ok: true, id }, with trial: true when this turn has just become it.
  function reserve(args) {
    return reserveRow(args, { searchAdmitted: false });
  }

  // searchAdmitted: the caller has already let this search row past the search pause (claimSearch, in its transaction).
  function reserveRow({ tier, category, heldMicros, eventKey = null, model = null, provider: providerOverride, trial: mayTry = false }, { searchAdmitted }) {
    if (!Number.isInteger(heldMicros) || heldMicros <= 0) throw new TypeError('ledger.reserve: heldMicros must be a positive integer');
    if (providerOverride !== undefined && providerOverride !== SEARCH_ROW_PROVIDER) throw new TypeError('ledger.reserve: provider can only be search');
    if (providerOverride === SEARCH_ROW_PROVIDER && tier !== SEARCH_TIER) throw new TypeError('ledger.reserve: the search provider goes with the search tier');
    return store.tx(() => {
      const eff = getEffective();
      if (!eff) return { ok: false, reason: 'total' };
      const p = provider(eff);
      if (!p) return { ok: false, reason: 'provider' };
      // Its own control, so it neither hides nor replaces what paid_paused holds, and it binds only its own kind.
      if (store.getControl(hardCapPauseKey(p.kind)) !== null) return { ok: false, reason: HARD_CAP_PAUSE };
      const at = now();
      const retry = typeof category === 'string' && category.endsWith('_retry');
      // provider_fail lets one addressed reply through per wait, and that reply's own connect retry. Its decisions,
      // its searches, and every other turn, are refused as under any pause.
      const startsTrial = mayTry === true && tier === 'addressed' && category === 'reply' && typeof eventKey === 'string' && eventKey !== '' && trialDue(eff, at);
      const itsRetry = category === 'reply_retry' && paidTrial(eventKey, eff);
      if (store.getControl('paid_paused') !== null && !startsTrial && !itsRetry) return { ok: false, reason: 'paid_paused' };
      const s = spent(at);
      const lines = linesOf(eff, at);
      // Let through while what was spent before this turn is below the line (user's decision, 2026-12-21), the holds of
      // other turns still running left out (spentNow; owner's decision, 2026-12-25). The hold is still taken, and what
      // the turn cost, or its hold when that stays unknown, counts for the next one. Before, a hold had to fit under
      // the line, and the last hold's worth of every day could never be used.
      // A connect retry (category *_retry) is a second call of the same turn: its first hold counts against it, so a
      // retry goes only while the day with that hold is still below the line.
      const day = shanghaiDay(at);
      const figure = spentNow(eventKey, at, s);
      const before = figure.micros - (retry ? 0 : ownMicros(eventKey, day));
      if (tier === 'interject') {
        if (figure.interjectMicros - (retry ? 0 : ownMicros(eventKey, day, 'interject')) >= lines.interject) return { ok: false, reason: 'tier' };
        if (before >= lines.search) return { ok: false, reason: 'total' };
      } else if (tier === 'named') {
        if (before >= lines.named) return { ok: false, reason: 'total' };
      } else if (tier === 'addressed') {
        // With the day used up no trial begins, and the turn ends as any other under the pause does.
        if (before >= lines.addressed) return { ok: false, reason: startsTrial ? 'paid_paused' : 'total' };
      } else if (tier === SEARCH_TIER) {
        if (!searchOfEffective(eff)) return { ok: false, reason: 'search_off' };
        if (!searchAdmitted) {
          const blocked = searchBlockReason(eff);
          if (blocked !== null) return { ok: false, reason: blocked === SEARCH_CAP_PAUSE ? SEARCH_CAP_PAUSE : 'search_paused' };
        }
        if (before >= lines.search) return { ok: false, reason: 'total' };
      } else {
        return { ok: false, reason: 'tier' };
      }
      const id = randomUUID();
      const column = tier === SEARCH_TIER ? SEARCH_ROW_PROVIDER : providerColumn(p);
      q(`INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, status, event_key, model, run_gen, created_at, provider)
         VALUES (?, ?, ?, ?, ?, ?, 'held', ?, ?, ?, ?, ?)`)
        .run(id, shanghaiDay(at), utcDay(at), tier, category, heldMicros, eventKey, model, store.runGen, at, column);
      if (!startsTrial) return { ok: true, id };
      // The pause stays and its clock starts again, in the hold's own transaction: a trial that ends with no answer from
      // the provider, or with the process, costs one wait and leaves nothing to undo.
      store.setControl('paid_paused', 'provider_fail', TRIAL_BY);
      trial = { eventKey, at: store.controlUpdatedAt('paid_paused') };
      return { ok: true, id, trial: true };
    });
  }

  function holdMicros(kind) {
    const eff = getEffective();
    if (!eff) throw new Error('ledger: no effective config');
    // One search call at its worst: held prompt, the output cap and the per-call fee (docs/search-contract.md 7). On a
    // provider billed per request, the locked price of one request.
    // Anthropic may serve a call from the US only, which settles at x1.1 and is accepted. The hold carries the
    // multiplier, so a settlement at that rate never exceeds what was reserved.
    const geo = (micros) => (provider(eff)?.kind === 'anthropic' ? Math.ceil(micros * GEO_US_MULTIPLIER) : micros);
    if (kind === 'search') {
      const search = searchOfEffective(eff);
      if (!search) throw new Error('ledger: search is off');
      // anthropic-web-search: the fee and the result tokens at the primary's input price, which the US rate can raise.
      if (searchInline(search.provider)) return geo(searchHoldMicros(search, { primaryPrice: eff.models?.primary?.price }));
      return searchHoldMicros(search, { inputTokens: SEARCH_HOLD_INPUT_TOKENS });
    }
    const { primary, decision } = eff.models;
    if (Object.hasOwn(DECISION_HOLDS, kind)) {
      if (!decision.price) throw new Error('ledger: decision price is not locked');
      const input = DECISION_HOLDS[kind];
      return geo(Math.ceil(input * decision.price.inputPerM + decision.maxTokens * decision.price.outputPerM));
    }
    return geo(replyHoldMicros(kind, primary));
  }

  const setSettled = (id, actualMicros, source, model) => q(`UPDATE reservations SET status='settled', actual_micros=?, source=?, model=COALESCE(?, model), settled_at=?
     WHERE id=? AND status IN ('held','unsettled')`).run(actualMicros, source ?? null, model ?? null, now(), id);

  function markUnsettled(id) {
    return Number(q("UPDATE reservations SET status='unsettled' WHERE id=? AND status='held'").run(id).changes) === 1;
  }

  // Zero or missing usage is never treated as free: the hold stays counted until something settles it.
  function settle(id, { actualMicros, source, model } = {}) {
    const usable = Number.isInteger(actualMicros) && (actualMicros > 0 || source === 'manual');
    if (!usable) {
      markUnsettled(id);
      log('settle_unknown', { source: source ?? null });
      return { status: 'unsettled' };
    }
    const changed = Number(setSettled(id, actualMicros, source, model).changes) === 1;
    return { status: changed ? 'settled' : 'unchanged' };
  }

  function release(id) {
    return Number(q("UPDATE reservations SET status='released', settled_at=? WHERE id=? AND status='held'").run(now(), id).changes) === 1;
  }

  // providerValue: the reservations.provider of the row; by default the provider spending now.
  function insertSettledRow({ tier, category, actualMicros, source, model, eventKey, providerValue }) {
    const at = now();
    const id = randomUUID();
    let value = providerValue;
    if (value === undefined) {
      const p = provider(getEffective());
      value = p ? providerColumn(p) : null;
    }
    q(`INSERT INTO reservations(id, local_day, utc_day, tier, category, held_micros, actual_micros, status, source, event_key, model, run_gen, created_at, settled_at, provider)
       VALUES (?, ?, ?, ?, ?, 0, ?, 'settled', ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, shanghaiDay(at), utcDay(at), tier, category, actualMicros, source ?? null, eventKey ?? null, model ?? null, store.runGen, at, at, value ?? null);
    return id;
  }

  const streakLimit = (eff = getEffective()) => eff?.budget.providerFailStreakPause ?? 3;

  // Other reasons can relabel provider_fail. A streak that reached the limit ends with the pause under any label;
  // a shorter one has paused nothing, so it keeps counting.
  function endSpentStreak() {
    if (store.peekCounter(STREAK_KEY) >= streakLimit()) q('DELETE FROM counters WHERE key=?').run(STREAK_KEY);
  }

  function liftPause(reason) {
    const pausedAt = store.controlUpdatedAt('paid_paused');
    store.delControl('paid_paused');
    const left = reason === 'openrouter_credits' ? CREDITS_PROBE_TTL_MS : probeLeftAt(pausedAt);
    if (left > 0) store.setControl(CREDITS_PROBE, now() + left, 'ledger');
    else store.delControl(CREDITS_PROBE);
  }

  // Only a read can end a residual, so a pause lifted without one does not run past it.
  function holdForResidual() {
    if (Number(store.getControl(RESIDUAL_COUNT) ?? 0) >= 2) pausePaid('residual');
  }

  function resumeIfSettled() {
    const reason = store.getControl('paid_paused');
    if (!CLEAR_WHEN_SETTLED.has(reason)) return;
    if (q("SELECT COUNT(*) AS n FROM reservations WHERE status='unsettled'").get().n > 0) return;
    liftPause(reason);
    endSpentStreak();
    log('paid_resumed', { reason });
    holdForResidual();
  }

  // eventKey null, or an event with no row, means usage nobody was waiting for: it still counts.
  function applyLateUsage(eventKey, { actualMicros, source, model } = {}) {
    if (!Number.isInteger(actualMicros) || actualMicros <= 0) return { status: 'ignored' };
    return store.tx(() => {
      if (eventKey) {
        // 'held' too: the turn has closed, and the gate may not have reached its settlement yet.
        const row = q(`SELECT id FROM reservations WHERE event_key=? AND status IN ('unsettled','held')
                       ORDER BY CASE category WHEN 'reply_retry' THEN 0 WHEN 'reply' THEN 1 ELSE 2 END, created_at LIMIT 1`).get(eventKey);
        if (row) {
          setSettled(row.id, actualMicros, source, model);
          resumeIfSettled();
          return { status: 'settled', id: row.id };
        }
        const prior = q('SELECT tier, provider FROM reservations WHERE event_key=? ORDER BY created_at DESC LIMIT 1').get(eventKey);
        if (prior) {
          // It belongs to the provider that ran the event.
          return { status: 'adjusted', id: insertSettledRow({ tier: prior.tier, category: 'adjustment', actualMicros, source, model, eventKey, providerValue: prior.provider }) };
        }
      }
      return { status: 'unattributed', id: insertSettledRow({ tier: 'none', category: 'unattributed', actualMicros, source, model, eventKey }) };
    });
  }

  async function readKey(eff = getEffective()) {
    if (!eff) throw new Error('key read failed: no effective config');
    // Before the Key is even fetched: a Key this provider cannot read with must never reach the /key endpoint.
    if (!keyReadable(provider(eff))) throw new Error('key read unsupported');
    const key = getKey();
    if (!key) throw new Error('key read failed: no key');
    const res = await fetch(`${eff.openrouter.baseUrl}/key`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(KEY_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`key read failed: HTTP ${res.status}`);
    const data = (await res.json())?.data;
    const usageMicros = microsOf(data?.usage);
    if (usageMicros === null) throw new Error('key read failed: no usage figure');
    return {
      limitMicros: microsOf(data.limit),
      remainingMicros: microsOf(data.limit_remaining),
      limitReset: data.limit_reset ?? null,
      usageMicros,
      usageDailyMicros: microsOf(data.usage_daily),
    };
  }

  function loadBaseline() {
    const raw = store.getMeta(BASELINE_META);
    return raw ? JSON.parse(raw) : null;
  }

  // The Key says nothing was charged. After the delay the row settles at zero, under a source of its own.
  // If the charge shows up later it becomes an unattributed residual, so it still counts.
  function clearUnbilled(base, at) {
    const b = getEffective()?.budget;
    const delay = b?.unsettledClearMs ?? UNSETTLED_CLEAR_MS;
    const reads = b?.unsettledClearReads ?? UNSETTLED_CLEAR_READS;
    for (const row of q(`SELECT id, created_at FROM reservations WHERE status='unsettled' AND ${OPENROUTER_ROWS} AND created_at>=? AND created_at<=? ORDER BY created_at`).all(base.at, at - delay)) {
      const seen = q('SELECT COUNT(*) AS n FROM key_snapshots WHERE taken_at>?').get(row.created_at).n;
      if (seen < reads) continue;
      q("UPDATE reservations SET status='settled', actual_micros=0, source='key_delta_none', settled_at=? WHERE id=? AND status='unsettled'").run(at, row.id);
      log('settle_unbilled', { source: 'key_delta_none' });
    }
  }

  const saveBaseline = (usage, at, keyId) => store.setMeta(BASELINE_META, JSON.stringify({ usage, at, keyId }));

  // For rows the Key figure can no longer speak for. They stay counted at their hold, and are dated before the new
  // baseline so they explain nothing charged after it. A charge that does land later is a residual: counted twice, not lost.
  function settleAtHold(source, at) {
    return Number(q("UPDATE reservations SET status='settled', actual_micros=held_micros, source=?, settled_at=? WHERE status='unsettled'").run(source, at - 1).changes);
  }

  // Moving the baseline past a row absorbs its charge. A row settling later would then explain money it did not cause,
  // and one that never settles would wait on a figure that already holds it. A charge lags the local settlement too, so
  // a row settled just now counts as well: its charge would arrive after the new baseline as a false residual.
  function quietToRebase(at) {
    const lag = getEffective()?.budget?.unsettledClearMs ?? UNSETTLED_CLEAR_MS;
    return q("SELECT COUNT(*) AS n FROM reservations WHERE status IN ('held','unsettled') OR (status='settled' AND actual_micros>0 AND settled_at>?)").get(at - lag).n === 0;
  }

  // The sweep drops rows by this age, so past it the sum of what is explained would read swept spend as new charges.
  function baselineOutlivesRows(base, at) {
    const days = getEffective()?.retention?.reservationDays;
    return days > 0 && at - base.at > days * DAY_MS;
  }

  // What the key has charged since the baseline, beyond what local rows already explain. p: the provider of the read.
  function attribute(k, keyId, at, p) {
    let base = loadBaseline();
    // A baseline from before it carried an id takes the current one: a rotation in that one gap shows only if the figure falls.
    if (base && ((base.keyId && base.keyId !== keyId) || k.usageMicros < base.usage)) {
      store.addAlert('key_changed', {});
      // What the old Key charged can never show on this one, so waiting cannot settle these.
      settleAtHold('key_changed', at);
      // Lifetime figures of two Keys cannot be subtracted, so the provider's day starts again at this read.
      // Local rows still hold what the old Key was seen to charge today.
      q('DELETE FROM key_snapshots WHERE taken_at<>?').run(at);
      base = null;
    }
    if (!base) {
      saveBaseline(k.usageMicros, at, keyId);
      return;
    }
    if (!base.keyId) saveBaseline(base.usage, base.at, keyId);
    if (baselineOutlivesRows(base, at)) {
      // Only a call in flight can delay this, and a restart turns those into unsettled rows. Until then nothing is
      // attributed. The provider figure for the day does not use the baseline, so the budget still sees the charges.
      if (q("SELECT COUNT(*) AS n FROM reservations WHERE status='held'").get().n > 0) return;
      log('key_baseline_reset', { count: settleAtHold('baseline_expired', at) });
      saveBaseline(k.usageMicros, at, keyId);
      return;
    }
    // Only rows the OpenRouter Key could have charged explain its figure: another provider's spend never shows there.
    const explained = q(`SELECT COALESCE(SUM(actual_micros), 0) AS m FROM reservations WHERE status='settled' AND ${OPENROUTER_ROWS} AND settled_at>=?`).get(base.at).m;
    // Calls in flight may already be in the provider figure, so they are not unexplained yet.
    const inFlight = q(`SELECT COALESCE(SUM(held_micros), 0) AS m FROM reservations WHERE status='held' AND ${OPENROUTER_ROWS}`).get().m;
    let unexplained = k.usageMicros - base.usage - explained - inFlight;
    const clean = unexplained <= 0 && inFlight === 0;
    if (unexplained > 0) {
      for (const row of q(`SELECT id, held_micros FROM reservations WHERE status='unsettled' AND ${OPENROUTER_ROWS} ORDER BY created_at`).all()) {
        if (unexplained <= 0) break;
        const amount = Math.min(unexplained, row.held_micros);
        setSettled(row.id, amount, 'key_delta', null);
        unexplained -= amount;
      }
      if (unexplained > 0) insertSettledRow({ tier: 'none', category: 'unattributed', actualMicros: unexplained, source: 'key_delta', providerValue: providerColumnOfKey(p) });
    }
    if (clean) clearUnbilled(base, at);
    if (at - base.at > REBASE_AFTER_MS && quietToRebase(at)) saveBaseline(k.usageMicros, at, keyId);
  }

  // Only says so: the local budget and the Key's own room are what stop spending, and a limit below the budget is fine.
  // Alerts once for each difference, so a read every few minutes does not repeat it, across restarts too.
  function noteKeyLimit(k, eff) {
    const configured = eff.budget?.keyDailyLimitUsd;
    const wanted = configured === null || configured === undefined ? null : usdToMicros(configured);
    const reason = wanted === null ? null : k.limitMicros !== wanted ? 'amount' : k.limitReset !== 'daily' ? 'reset' : null;
    if (reason === null) {
      store.delControl(KEY_LIMIT_SEEN);
      return;
    }
    const seen = `${reason}:${wanted}:${k.limitMicros}`;
    if (store.getControl(KEY_LIMIT_SEEN) === seen) return;
    store.setControl(KEY_LIMIT_SEEN, seen, 'ledger');
    store.addAlert('key_limit_mismatch', { reason, actualMicros: k.limitMicros });
    log('key_limit_mismatch', { reason });
  }

  function residualFor(day) {
    return q("SELECT COALESCE(SUM(actual_micros), 0) AS m FROM reservations WHERE local_day=? AND category='unattributed' AND source='key_delta'").get(day).m;
  }

  function clearsOnRead(reason, unsettled, at) {
    if (CLEAR_ON_CLEAN_READ.has(reason)) return true;
    if (CLEAR_WHEN_SETTLED.has(reason)) return unsettled === 0;
    if (reason !== 'openrouter_credits') return false;
    return at - store.controlUpdatedAt('paid_paused') >= (getEffective()?.budget?.creditsRetryMs ?? CREDITS_RETRY_MS);
  }

  // What the OpenRouter Key's own rows carry: the implicit entry stays NULL, an explicit one 'openrouter'.
  function providerColumnOfKey(p) {
    return p && p.kind === 'openrouter' ? providerColumn(p) : 'openrouter';
  }

  async function reconcile(at = now(), { atStart = false } = {}) {
    const startEff = getEffective();
    const startP = provider(startEff);
    // Nothing to read, so nothing to pause on: the local estimate is all there is (decision D3).
    if (!keyReadable(startP)) return { ok: false, unsupported: true };
    const readStartedAt = now();
    let k;
    let keyId;
    try {
      k = await readKey(startEff);
      keyId = store.key(getKey());
    } catch {
      keyFailures += 1;
      log('key_read_failed', { count: keyFailures });
      if (atStart || keyFailures >= 2) pausePaid('key_read_failed');
      return { ok: false, residualMicros: null, paused: store.getControl('paid_paused') !== null };
    }
    keyFailures = 0;
    lastReadAt = at;
    const eff = getEffective();
    if (!eff) return { ok: false, residualMicros: null, paused: store.getControl('paid_paused') !== null };
    // The file may have changed during the read. A figure read for another kind, or under a provider whose Key can no
    // longer be read, explains nothing here.
    const p = provider(eff);
    if (!keyReadable(p) || p.kind !== startP.kind) return { ok: false, residualMicros: null, paused: store.getControl('paid_paused') !== null };
    return store.tx(() => {
      q(`INSERT OR REPLACE INTO key_snapshots(taken_at, usage_micros, usage_daily_micros, limit_micros, remaining_micros, limit_reset)
         VALUES (?, ?, ?, ?, ?, ?)`).run(at, k.usageMicros, k.usageDailyMicros, k.limitMicros, k.remainingMicros, k.limitReset);
      noteKeyLimit(k, eff);
      attribute(k, keyId, at, p);

      const day = shanghaiDay(at);
      const residualMicros = residualFor(day);
      const threshold = Math.max(usdToMicros(eff.budget.residualMinUsd), Math.ceil(eff.budget.residualPct * providerMicros(at)));
      const over = residualMicros > threshold;
      const overCount = over ? Number(store.getControl(RESIDUAL_COUNT) ?? 0) + 1 : 0;
      store.setControl(RESIDUAL_COUNT, overCount, 'ledger');
      if (overCount >= 2) pausePaid('residual');

      // A failed primary call does not always say why, so this read is what names an exhausted Key.
      const exhausted = k.remainingMicros !== null && k.remainingMicros <= 0;
      if (exhausted) pausePaid('openrouter_key_limit');

      const reason = store.getControl('paid_paused');
      const unsettled = q("SELECT COUNT(*) AS n FROM reservations WHERE status='unsettled'").get().n;
      // A figure older than the pause says nothing about it.
      const pausedDuringRead = store.controlUpdatedAt('paid_paused') > readStartedAt;
      if (reason !== null && !over && !exhausted && !pausedDuringRead && clearsOnRead(reason, unsettled, at)) {
        liftPause(reason);
        // A limit pause can relabel provider_fail, so the streak behind it ends here too.
        if (reason === 'provider_fail' || LIMIT_SOURCES.has(reason)) q('DELETE FROM counters WHERE key=?').run(STREAK_KEY);
        else endSpentStreak();
        log('paid_resumed', { reason });
        // It can also have replaced a settlement pause. Paid work does not run on past rows still unknown.
        if (LIMIT_SOURCES.has(reason) && unsettled > 0) pausePaid('usage_missing');
      }
      return { ok: true, residualMicros, paused: store.getControl('paid_paused') !== null };
    });
  }

  async function tick() {
    const eff = getEffective();
    if (!eff || eff.mode !== 'live' || !keyReadable(provider(eff)) || !getKey()) return;
    const at = now();
    const unsettled = q("SELECT COUNT(*) AS n FROM reservations WHERE status='unsettled'").get().n;
    if (!liveStarted) {
      liveStarted = true;
      await reconcile(at, { atStart: true });
    } else if (unsettled > 0 || (store.getControl('connected') === 'true' && at - lastReadAt >= CONNECTED_READ_MS)) {
      await reconcile(at);
    }
  }

  // The baseline and the snapshots belong to one Key, and the baseline is the only record of which Key that was.
  // Dropping both makes the next read start a new baseline and a new day figure, so a switch back to OpenRouter, with
  // this Key or another, never reads another Key's figure, or the time away, as charges. Local rows still hold what was
  // spent today. Safe only with no row held or unsettled.
  function rebaseKey() {
    q('DELETE FROM meta WHERE key=?').run(BASELINE_META);
    q('DELETE FROM key_snapshots').run();
  }

  // Before `clo provider use` writes the config. It refuses while a pause, the decision breaker or any open row would
  // carry over to the other provider; otherwise it clears what only the old provider's Key reads or calls could end.
  // Hard-cap pauses and attestations stay: they belong to their kind, and switching away needs no attestation.
  function resetForProviderSwitch() {
    const out = store.tx(() => {
      if (store.getControl('paid_paused') !== null) return { ok: false, reason: 'paid_paused' };
      if (store.getControl(DECISION_BREAKER) !== null) return { ok: false, reason: 'decision_breaker' };
      if (q("SELECT COUNT(*) AS n FROM reservations WHERE status IN ('held','unsettled')").get().n > 0) return { ok: false, reason: 'reservations' };
      store.delControl(RESIDUAL_COUNT);
      store.delControl(CREDITS_PROBE);
      store.delControl(KEY_LIMIT_SEEN);
      q('DELETE FROM counters WHERE key=?').run(STREAK_KEY);
      rebaseKey();
      return { ok: true };
    });
    if (out.ok) {
      keyFailures = 0;
      lastReadAt = 0;
    }
    return out;
  }

  // ---- Search ----

  const searchKeyReadable = (search) => searchCapsOf(search?.provider)?.keyReadable === true;
  const searchCapAttested = (search) => searchCapsOf(search?.provider)?.hardCap === 'attested';
  // The cap pause of the provider in use, or null. A provider whose cap is its Key's own limit never reads the control.
  const searchCapPauseOf = (search) => (searchCapAttested(search) ? store.getControl(searchCapPauseKey(search.provider)) : null);

  // What stops search now, trials aside: the search_paused value, else SEARCH_CAP_PAUSE while the cap pause of the
  // provider in use is set, else null. Chat never reads either.
  function searchBlockReason(eff = getEffective()) {
    const paused = store.getControl(SEARCH_PAUSE_KEY);
    if (paused !== null) return paused;
    const search = searchOfEffective(eff);
    return searchCapPauseOf(search) !== null ? SEARCH_CAP_PAUSE : null;
  }

  // The start check again, on the Key this process holds: null, or the code it fails with. Only in live and only on a
  // provider whose cap is attested: the ack must still be a prepaid balance with auto-reload off, bound to this very
  // Key, and the rules must allow live on that provider.
  function searchCapProblem(eff, search) {
    if (!searchCapAttested(search)) return null;
    let keyFp = null;
    try {
      const key = getSearchKey();
      keyFp = typeof key === 'string' && key !== '' ? store.key(key) : null;
    } catch {
      keyFp = null;
    }
    const check = searchStartCheck({
      search, mode: eff?.mode === 'dry-run' ? 'dry-run' : 'live', ack: search.hardCap ?? null,
      control: store.getControl(searchCapControlKey(search.provider)), keyFp, rulesRecorded: searchRules,
    });
    return check.ok ? null : check.code;
  }

  function checkSearchProvider(provider) {
    if (!searchCapAttested({ provider })) throw new TypeError('ledger: not a search provider with an attested cap');
  }

  // Not a search_paused reason: a control of its own per provider, so it never replaces another pause, lifting it never
  // clears one, and it binds only while its provider is the one in use. Only a new `clo ack search-cap` lifts it.
  function pauseSearchCap(provider, code = SEARCH_CAP_CODES.hardCap, by = 'ledger') {
    checkSearchProvider(provider);
    if (!SEARCH_CAP_CODE_SET.has(code)) throw new TypeError('ledger.pauseSearchCap: unknown code');
    store.tx(() => {
      const key = searchCapPauseKey(provider);
      if (store.getControl(key) === code) return;
      store.setControl(key, code, String(by).slice(0, 32));
      store.addAlert('search_paused', { reason: SEARCH_CAP_PAUSE, code });
      log('search_paused', { reason: SEARCH_CAP_PAUSE, code });
    });
  }

  // A lower rank never replaces a higher one; an equal rank replaces. Search only: paid_paused is not touched.
  function pauseSearch(reason, by = 'ledger') {
    if (!SEARCH_PAUSE_REASONS.includes(reason)) throw new TypeError('ledger.pauseSearch: unknown reason');
    return store.tx(() => {
      const old = store.getControl(SEARCH_PAUSE_KEY);
      if (old !== null && searchPauseRank(old) > searchPauseRank(reason)) return false;
      if (old === reason) return false;
      store.setControl(SEARCH_PAUSE_KEY, reason, String(by).slice(0, 32));
      store.addAlert('search_paused', { reason });
      log('search_paused', { reason });
      return true;
    });
  }

  function liftSearch(reason) {
    store.delControl(SEARCH_PAUSE_KEY);
    log('search_resumed', { reason });
  }

  // Inside a claim's transaction, so a claim refused later gives the trial back. After a failure pause, one trial per
  // wait; it restarts the timer, so a crash during it still waits. No other search pause admits anything.
  function admitSearch() {
    const reason = store.getControl(SEARCH_PAUSE_KEY);
    if (reason === null) return true;
    if (reason !== 'fail') return false;
    const wait = getEffective()?.budget?.searchRetryMs ?? SEARCH_RETRY_MS;
    if (now() - store.controlUpdatedAt(SEARCH_PAUSE_KEY) < wait) return false;
    store.setControl(SEARCH_PAUSE_KEY, 'fail', 'ledger');
    return true;
  }

  // One search call: the per-answer count, the day's count and the hold commit together, or none of them do.
  // -> { ok: true, id, heldMicros } | { ok: false, reason } with reason one of search_off, search_paused,
  //    search_cap_paused (the attested cap of the provider in use; never hard_cap_unverified, which is the chat cap and
  //    comes from the row's own reservation), paid_paused, hard_cap_unverified, price, answer_cap, day_cap, total, provider.
  function claimSearch({ eventKey, model = null } = {}) {
    if (typeof eventKey !== 'string' || !eventKey) throw new TypeError('ledger.claimSearch: eventKey');
    const eff = getEffective();
    const search = searchOfEffective(eff);
    if (!search) return { ok: false, reason: 'search_off' };
    let heldMicros;
    try {
      heldMicros = holdMicros('search');
    } catch {
      return { ok: false, reason: 'price' };
    }
    // Before the transaction and before any counter or hold: a Key that is not the attested one searches nothing. The
    // pause is written outside the transaction, so nothing that refuses the claim later can roll it back.
    const capCode = searchCapProblem(eff, search);
    if (capCode !== null) {
      pauseSearchCap(search.provider, capCode, 'request');
      return { ok: false, reason: SEARCH_CAP_PAUSE };
    }
    // A provider with no model has rows named by its lock id, whatever the caller passed.
    const rowModel = search.model ? model ?? search.model : SEARCH_LOCK_ID[search.provider] ?? null;
    const at = now();
    try {
      return store.tx(() => {
        if (store.getControl('paid_paused') !== null) throw new SearchRefused('paid_paused');
        if (searchCapPauseOf(search) !== null) throw new SearchRefused(SEARCH_CAP_PAUSE);
        if (!admitSearch()) throw new SearchRefused('search_paused');
        if (!store.bumpCounter(searchEventCounter(eventKey), at + DAY_MS, search.perAnswer).ok) throw new SearchRefused('answer_cap');
        if (!store.bumpCounter(searchDayCounter(shanghaiDay(at)), searchDayExpiry(at), search.perDay).ok) throw new SearchRefused('day_cap');
        // admitSearch has decided about the search pause, a failure pause's trial included.
        const r = reserveRow({ tier: SEARCH_TIER, category: 'search', heldMicros, eventKey, model: rowModel, provider: SEARCH_ROW_PROVIDER }, { searchAdmitted: true });
        if (!r.ok) throw new SearchRefused(r.reason);
        return { ok: true, id: r.id, heldMicros };
      });
    } catch (err) {
      if (err instanceof SearchRefused) return { ok: false, reason: err.reason };
      throw err;
    }
  }

  // The hold of one search call's connect retry: the same price, cap and budget checks as claimSearch, in one
  // transaction, so the call never runs on a hold it did not take. The retry is the same call again, after the first
  // request provably never left: the per-answer and daily counts already took that call, and are not bumped again.
  // Any search pause refuses it, a failure pause's trial included. The first claim's hold stays as it is; the caller
  // settles both (search.js).
  // -> { ok: true, id, heldMicros } | { ok: false, reason } with the reasons claimSearch gives, counts aside.
  function claimSearchRetry({ eventKey, model = null } = {}) {
    if (typeof eventKey !== 'string' || !eventKey) throw new TypeError('ledger.claimSearchRetry: eventKey');
    const eff = getEffective();
    const search = searchOfEffective(eff);
    if (!search) return { ok: false, reason: 'search_off' };
    let heldMicros;
    try {
      heldMicros = holdMicros('search');
    } catch {
      return { ok: false, reason: 'price' };
    }
    const capCode = searchCapProblem(eff, search);
    if (capCode !== null) {
      pauseSearchCap(search.provider, capCode, 'request');
      return { ok: false, reason: SEARCH_CAP_PAUSE };
    }
    const rowModel = search.model ? model ?? search.model : SEARCH_LOCK_ID[search.provider] ?? null;
    try {
      return store.tx(() => {
        if (store.getControl('paid_paused') !== null) throw new SearchRefused('paid_paused');
        if (searchCapPauseOf(search) !== null) throw new SearchRefused(SEARCH_CAP_PAUSE);
        if (store.getControl(SEARCH_PAUSE_KEY) !== null) throw new SearchRefused('search_paused');
        const r = reserveRow({ tier: SEARCH_TIER, category: 'search_retry', heldMicros, eventKey, model: rowModel, provider: SEARCH_ROW_PROVIDER }, { searchAdmitted: true });
        if (!r.ok) throw new SearchRefused(r.reason);
        return { ok: true, id: r.id, heldMicros };
      });
    } catch (err) {
      if (err instanceof SearchRefused) return { ok: false, reason: err.reason };
      throw err;
    }
  }

  // Whether a search could be claimed now, read without writing: what buys the decision for a real @ (decision D1)
  // asks this first, so no decision is bought for a search that would be refused. The claim itself decides.
  // extraMicros: holds the caller will take before the search is claimed (the decision and the reply), so the total is
  // read as the claim will find it.
  // Why a search could not be claimed now, or null when it could: search_off, paid_paused, search_paused,
  // search_cap_paused, day_cap, budget, error. Read-only (a failing cap check is reported, not recorded); the claim
  // itself checks again.
  function searchRoomReason({ extraMicros = 0, at = now() } = {}) {
    if (!Number.isInteger(extraMicros) || extraMicros < 0) return 'error';
    try {
      const eff = getEffective();
      const search = searchOfEffective(eff);
      if (!search || !search.price) return 'search_off';
      if (store.getControl('paid_paused') !== null) return 'paid_paused';
      const reason = store.getControl(SEARCH_PAUSE_KEY);
      if (reason !== null) {
        if (reason !== 'fail') return 'search_paused';
        const wait = eff?.budget?.searchRetryMs ?? SEARCH_RETRY_MS;
        if (at - store.controlUpdatedAt(SEARCH_PAUSE_KEY) < wait) return 'search_paused';
      }
      if (searchCapPauseOf(search) !== null || searchCapProblem(eff, search) !== null) return SEARCH_CAP_PAUSE;
      if (store.peekCounter(searchDayCounter(shanghaiDay(at))) >= search.perDay) return 'day_cap';
      // What the claim will find: the day's spend before this turn below the search line, by the claim's own figure
      // (spentNow). extraMicros, this turn's own holds to come, no longer count (user's decision, 2026-12-21); the claim
      // checks again.
      holdMicros('search');
      return spentNow(null, at, spent(at)).micros < linesOf(eff, at).search ? null : 'budget';
    } catch {
      return 'error';
    }
  }

  const searchRoom = (opts) => searchRoomReason(opts) === null;

  // Settles one search row. Usage unknown leaves it unsettled, counted at its hold. A figure above the hold settles at
  // the figure and pauses search: the hold was wrong, and only the owner lifts that.
  function settleSearch(id, { actualMicros, source, model } = {}) {
    const row = q("SELECT held_micros AS held, provider FROM reservations WHERE id=? AND status IN ('held','unsettled')").get(id);
    if (!row || row.provider !== SEARCH_ROW_PROVIDER) return { status: 'unchanged' };
    const out = settle(id, { actualMicros, source, model });
    if (out.status === 'settled' && actualMicros > row.held) {
      store.addAlert('search_cost_above_hold', { actualMicros, heldMicros: row.held });
      pauseSearch('cost_above_hold');
    }
    return out;
  }

  // Search failures stop search only: chat goes on. A 402, or one of OpenRouter's limit sources, is the search Key's
  // limit or the account's credits: search pauses until a read of its Key shows room. On a provider whose Key cannot be
  // read no read could lift that, so a 402 pauses as credits and a 401 or 403 as key_rejected, both until the owner
  // clears them, with no trial: every try is counted as billed.
  // provider: the search provider the call went to (the adapter's). The error is sorted by it, not by the file as it is
  // when the answer comes back: `clo search disable` may land while a request is in flight, and a Perplexity 402 must
  // still pause as credits, which the owner can clear. Without it, the provider the file names now.
  function noteSearchError({ httpStatus = null, limitSource = null, provider = null } = {}) {
    const search = typeof provider === 'string' && searchCapsOf(provider) ? { provider } : searchOfEffective(getEffective());
    if (search && !searchKeyReadable(search)) {
      if (httpStatus === 402) {
        pauseSearch('credits');
        return;
      }
      if (httpStatus === 401 || httpStatus === 403) {
        pauseSearch('key_rejected');
        return;
      }
    } else if (httpStatus === 402 || (httpStatus === 403 && LIMIT_SOURCES.has(limitSource))) {
      pauseSearch('key_limit');
      return;
    }
    store.tx(() => {
      const { value } = store.bumpCounter(SEARCH_STREAK_KEY, now() + STREAK_TTL_MS);
      if (store.getControl(SEARCH_PAUSE_KEY) === 'fail') {
        // A failed trial: the wait starts again.
        store.setControl(SEARCH_PAUSE_KEY, 'fail', 'ledger');
      } else if (value >= streakLimit()) {
        pauseSearch('fail');
      }
    });
  }

  // anthropic-web-search: the search rows of one turn, once its response is in (docs/search-contract.md, "Inline
  // search"). ids: the claims made for the turn (claimSearch), in order. used: the searches the response reports, or
  // null when it reported none that can be read: then every row stays counted at its hold until something settles it.
  // overflowMicros: what the turn's tokens cost above the reply's own hold (the result tokens), put on the used rows
  // above their fee, each up to its hold, and the rest on the last used row. With no used row it is returned, for the
  // reply's row. A row settled above its hold is an alert (search_cost_above_hold), not a pause. Unused claims are released and give their day count back. A
  // count above the claims (a search the tool's max_uses did not stop) is recorded at the fee and counted, and alerts.
  // -> { leftoverMicros, extra }
  function settleInlineSearch({ ids = [], used = null, overflowMicros = 0, eventKey = null } = {}) {
    const rows = ids.filter((id) => typeof id === 'string' && id);
    if (used === null || !Number.isInteger(used) || used < 0) {
      for (const id of rows) markUnsettled(id);
      return { leftoverMicros: Math.max(0, overflowMicros), extra: 0 };
    }
    const at = now();
    const eff = getEffective();
    const fee = inlineFeeMicros(searchOfEffective(eff)?.price);
    let left = Math.max(0, Number.isInteger(overflowMicros) ? overflowMicros : 0);
    return store.tx(() => {
      const usedRows = rows.slice(0, used);
      for (const [i, id] of usedRows.entries()) {
        const row = q("SELECT held_micros AS held FROM reservations WHERE id=? AND status IN ('held','unsettled')").get(id);
        if (!row) continue;
        const base = fee ?? row.held;
        // The last used row takes all that is left: the day total stays exact, and a guess that was too low shows.
        const room = i === usedRows.length - 1 ? left : Math.min(left, Math.max(0, row.held - base));
        left -= room;
        // Above the hold: recorded as it cost and alerted, never paused for. The result tokens are a guess here
        // (SEARCH_INLINE_RESULT_TOKENS), and the turn has already run.
        settle(id, { actualMicros: base + room, source: 'computed', model: SEARCH_LOCK_ID[searchOfEffective(eff)?.provider] ?? null });
        if (base + room > row.held) store.addAlert('search_cost_above_hold', { actualMicros: base + room, heldMicros: row.held });
      }
      const unused = rows.slice(used);
      let given = 0;
      for (const id of unused) if (release(id)) given += 1;
      if (given > 0) {
        q('UPDATE counters SET value=MAX(value-?, 0) WHERE key=?').run(given, searchDayCounter(shanghaiDay(at)));
        if (eventKey) q('UPDATE counters SET value=MAX(value-?, 0) WHERE key=?').run(given, searchEventCounter(eventKey));
      }
      const extra = Math.max(0, used - rows.length);
      for (let i = 0; i < extra; i += 1) {
        insertSettledRow({ tier: SEARCH_TIER, category: 'search', actualMicros: fee ?? 0, source: 'computed', model: SEARCH_LOCK_ID[searchOfEffective(eff)?.provider] ?? null, eventKey, providerValue: SEARCH_ROW_PROVIDER });
        store.bumpCounter(searchDayCounter(shanghaiDay(at)), searchDayExpiry(at));
      }
      if (extra > 0) store.addAlert('search_over_max_uses', { count: extra });
      return { leftoverMicros: usedRows.length > 0 ? 0 : left, extra };
    });
  }

  function noteSearchOk() {
    store.tx(() => {
      q('DELETE FROM counters WHERE key=?').run(SEARCH_STREAK_KEY);
      if (store.getControl(SEARCH_PAUSE_KEY) === 'fail') liftSearch('fail');
    });
  }

  // The owner says the cause is dealt with: cost_above_hold (after a look at the price lock), fail, and the two a
  // provider whose Key cannot be read pauses under (credits, key_rejected). The others end with a read of the search
  // Key. The cap pause is not here: only a new `clo ack search-cap` lifts it. While the provider in use has a Key that
  // cannot be read, no read can ever lift the pauses a read ends (key_limit, residual, key_read_failed), so the owner
  // may clear those there too.
  function clearSearchPause(by = 'cli') {
    return store.tx(() => {
      const reason = store.getControl(SEARCH_PAUSE_KEY);
      const inUse = searchOfEffective(getEffective());
      const noRead = inUse !== null && !searchKeyReadable(inUse) && SEARCH_LIFTED_BY_READ.has(reason);
      if (!SEARCH_OWNER_CLEARS.includes(reason) && !noRead) return { cleared: false, reason };
      liftSearch(reason);
      q('DELETE FROM counters WHERE key=?').run(SEARCH_STREAK_KEY);
      log('search_pause_cleared', { reason, by: String(by).slice(0, 32) });
      return { cleared: true, reason };
    });
  }

  // Unsettled search rows that no figure has settled after the wait settle at their hold (decision D3): the light
  // reconciliation never attributes the search Key's figure to rows, so waiting longer cannot settle them. Over-counts,
  // never under-counts. Then a settlement pause with nothing left unsettled lifts as it would on any settlement.
  function settleExpiredSearch(at = now()) {
    const delay = getEffective()?.budget?.unsettledClearMs ?? UNSETTLED_CLEAR_MS;
    return store.tx(() => {
      const n = Number(q(`UPDATE reservations SET status='settled', actual_micros=held_micros, source=?, settled_at=?
                          WHERE status='unsettled' AND provider=? AND created_at<=?`).run(SEARCH_HOLD_SOURCE, at, SEARCH_ROW_PROVIDER, at - delay).changes);
      if (n > 0) {
        log('settle_search_hold', { count: n });
        resumeIfSettled();
      }
      return n;
    });
  }

  async function readSearchKey(eff) {
    const search = searchOfEffective(eff);
    // Before the Key is even fetched: a Key this provider cannot read with must never reach a /key endpoint.
    if (!search || !searchKeyReadable(search)) throw new Error('search key read unsupported');
    const key = getSearchKey();
    if (!key) throw new Error('search key read failed: no key');
    const res = await fetch(`${search.baseUrl}/key`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}` },
      redirect: 'error',
      signal: AbortSignal.timeout(KEY_TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`search key read failed: HTTP ${res.status}`);
    const data = (await res.json())?.data;
    const usageDailyMicros = microsOf(data?.usage_daily);
    // The light reconciliation stands on this figure. Without it nothing can be compared, which is a failed read.
    if (usageDailyMicros === null) throw new Error('search key read failed: no daily usage figure');
    return {
      limitMicros: microsOf(data.limit),
      remainingMicros: microsOf(data.limit_remaining),
      limitReset: data.limit_reset ?? null,
      usageDailyMicros,
    };
  }

  // What the local search rows of a UTC day come to: settled at their figure, released at 0, the rest at their hold.
  // Only the rows the OpenRouter search Key could have paid for: a row of a provider whose Key cannot be read is told
  // by its model and left out, so it never explains that Key's figure.
  function searchLocalUtc(day) {
    const others = UNREAD_SEARCH_MODELS.map(() => '?').join(', ');
    return q(`SELECT COALESCE(SUM(CASE status WHEN 'settled' THEN actual_micros WHEN 'released' THEN 0 ELSE held_micros END), 0) AS m
              FROM reservations WHERE utc_day=? AND provider=? AND (model IS NULL OR model NOT IN (${others}))`).get(day, SEARCH_ROW_PROVIDER, ...UNREAD_SEARCH_MODELS).m;
  }

  // Says so once per difference: the search Key's limit should be budget.searchKeyDailyLimitUsd, reset daily.
  function noteSearchKeyLimit(k, eff) {
    const configured = eff.budget?.searchKeyDailyLimitUsd;
    const wanted = configured === null || configured === undefined ? null : usdToMicros(configured);
    const reason = wanted === null ? null : k.limitMicros !== wanted ? 'amount' : k.limitReset !== 'daily' ? 'reset' : null;
    if (reason === null) {
      store.delControl(SEARCH_KEY_LIMIT_SEEN);
      return;
    }
    const seen = `${reason}:${wanted}:${k.limitMicros}`;
    if (store.getControl(SEARCH_KEY_LIMIT_SEEN) === seen) return;
    store.setControl(SEARCH_KEY_LIMIT_SEEN, seen, 'ledger');
    store.addAlert('search_key_limit_mismatch', { reason, actualMicros: k.limitMicros });
    log('search_key_limit_mismatch', { reason });
  }

  // The light reconciliation (decision D3): the search Key's figure for the UTC day against what the local search rows
  // of that day come to. Nothing is attributed and nothing is written to key_snapshots. A gap above the threshold twice
  // in a row pauses search; a Key with no room left pauses search; a clean read lifts what a read can lift.
  async function reconcileSearch(at = now(), { atStart = false } = {}) {
    const startEff = getEffective();
    // Nothing to read on a provider whose Key cannot be read: the local count is all there is. The Key is not fetched.
    if (!searchKeyReadable(searchOfEffective(startEff))) return { ok: false, unsupported: true };
    if (!getSearchKey()) return { ok: false, unsupported: true };
    const readStartedAt = now();
    let k;
    try {
      k = await readSearchKey(startEff);
    } catch {
      searchKeyFailures += 1;
      log('search_key_read_failed', { count: searchKeyFailures });
      if (atStart || searchKeyFailures >= 2) pauseSearch('key_read_failed');
      return { ok: false, gapMicros: null, paused: store.getControl(SEARCH_PAUSE_KEY) };
    }
    searchKeyFailures = 0;
    lastSearchReadAt = at;
    const eff = getEffective();
    // The file may have changed during the read: a figure read for another search provider explains nothing here.
    if (!searchKeyReadable(searchOfEffective(eff)) || searchOfEffective(eff).provider !== searchOfEffective(startEff).provider) return { ok: false, gapMicros: null, paused: store.getControl(SEARCH_PAUSE_KEY) };
    return store.tx(() => {
      noteSearchKeyLimit(k, eff);
      const local = searchLocalUtc(utcDay(at));
      const gapMicros = k.usageDailyMicros - local;
      store.setControl(SEARCH_LAST_READ, JSON.stringify({ day: utcDay(at), providerMicros: k.usageDailyMicros, localMicros: local }), 'ledger');
      const threshold = Math.max(usdToMicros(eff.budget.residualMinUsd), Math.ceil(eff.budget.residualPct * k.usageDailyMicros));
      const over = gapMicros > threshold;
      const overCount = over ? Number(store.getControl(SEARCH_RESIDUAL_COUNT) ?? 0) + 1 : 0;
      store.setControl(SEARCH_RESIDUAL_COUNT, overCount, 'ledger');
      if (overCount >= 2) pauseSearch('residual');
      const exhausted = k.remainingMicros !== null && k.remainingMicros <= 0;
      if (exhausted) pauseSearch('key_limit');
      const reason = store.getControl(SEARCH_PAUSE_KEY);
      const pausedDuringRead = store.controlUpdatedAt(SEARCH_PAUSE_KEY) > readStartedAt;
      if (SEARCH_LIFTED_BY_READ.has(reason) && !over && !exhausted && !pausedDuringRead) liftSearch(reason);
      return { ok: true, gapMicros, localMicros: local, providerMicros: k.usageDailyMicros, paused: store.getControl(SEARCH_PAUSE_KEY) };
    });
  }

  // Each tick: expired search rows settle at their hold, then the search Key is read at the first live tick, after any
  // search row since the last read, and every ten minutes. Off, with no search Key, or on a provider whose Key cannot
  // be read, nothing is read.
  async function searchTick() {
    const at = now();
    settleExpiredSearch(at);
    const eff = getEffective();
    if (!eff || eff.mode !== 'live' || !searchKeyReadable(searchOfEffective(eff))) return;
    if (!getSearchKey()) return;
    if (!searchStarted) {
      searchStarted = true;
      await reconcileSearch(at, { atStart: true });
      return;
    }
    const fresh = q('SELECT COUNT(*) AS n FROM reservations WHERE provider=? AND (created_at>=? OR settled_at>=?)').get(SEARCH_ROW_PROVIDER, lastSearchReadAt, lastSearchReadAt).n;
    const due = at - lastSearchReadAt >= CONNECTED_READ_MS;
    const open = q("SELECT COUNT(*) AS n FROM reservations WHERE provider=? AND status IN ('held','unsettled')").get(SEARCH_ROW_PROVIDER).n;
    if (fresh > 0 || due || open > 0 || SEARCH_LIFTED_BY_READ.has(store.getControl(SEARCH_PAUSE_KEY))) await reconcileSearch(at);
  }

  // `clo ack search-cap`: binds the attestation to this Key's fingerprint and lifts that provider's cap pause, together.
  // Whatever search_paused holds stays as it is.
  function attestSearchCap(provider, key, by = 'cli') {
    checkSearchProvider(provider);
    if (typeof key !== 'string' || key === '') throw new TypeError('ledger.attestSearchCap: no key');
    store.tx(() => {
      store.setControl(searchCapControlKey(provider), store.key(key), String(by).slice(0, 32));
      store.delControl(searchCapPauseKey(provider));
    });
  }

  // Whether the attested fingerprint is this Key's. No Key, or no attestation, is not a match.
  function searchCapKeyMatches(provider, key) {
    checkSearchProvider(provider);
    const control = store.getControl(searchCapControlKey(provider));
    return typeof key === 'string' && key !== '' && control !== null && control === store.key(key);
  }

  // Before `clo search enable` moves the install to another search provider (next). The console calls it with no
  // process running, so a search row still held belongs to a run that is gone: it becomes unsettled, and what has
  // waited long enough settles at its hold, never at 0. It refuses while a search row is still open: that money belongs
  // to the old provider, and the owner settles it first. Otherwise it clears what only the old provider's Key reads or
  // calls could end: the search pause, the last read, the residual and limit records and the failure streak.
  // Attestations and cap pauses stay with their provider.
  function resetSearchForSwitch(next, by = 'cli') {
    if (!Object.hasOwn(SEARCH_CAPS, next)) throw new TypeError('ledger.resetSearchForSwitch: unknown search provider');
    const out = store.tx(() => {
      q("UPDATE reservations SET status='unsettled' WHERE status='held' AND provider=?").run(SEARCH_ROW_PROVIDER);
      settleExpiredSearch();
      if (q("SELECT COUNT(*) AS n FROM reservations WHERE provider=? AND status IN ('held','unsettled')").get(SEARCH_ROW_PROVIDER).n > 0) return { ok: false, reason: 'reservations' };
      store.delControl(SEARCH_PAUSE_KEY);
      store.delControl(SEARCH_LAST_READ);
      store.delControl(SEARCH_RESIDUAL_COUNT);
      store.delControl(SEARCH_KEY_LIMIT_SEEN);
      q('DELETE FROM counters WHERE key=?').run(SEARCH_STREAK_KEY);
      store.setControl(SEARCH_LAST_PROVIDER, next, String(by).slice(0, 32));
      return { ok: true };
    });
    if (out.ok) {
      searchKeyFailures = 0;
      searchStarted = false;
      lastSearchReadAt = 0;
    }
    return out;
  }

  // What status shows for search: the provider, the pause, today's count and spend, and the limits it runs under.
  // keyReadable false means the spend is a local count nothing reconciles; capUsd is then the balance the owner
  // declared (a statement, not a reading) and capPaused that provider's cap pause.
  function searchSnapshot(at = now()) {
    const eff = getEffective();
    const search = searchOfEffective(eff);
    const attested = searchCapAttested(search);
    return {
      on: search !== null,
      provider: search?.provider ?? null,
      keyReadable: search ? searchKeyReadable(search) : null,
      capUsd: attested && typeof search.hardCap?.usd === 'number' ? search.hardCap.usd : null,
      capPaused: attested ? store.getControl(searchCapPauseKey(search.provider)) : null,
      paused: store.getControl(SEARCH_PAUSE_KEY),
      countToday: store.peekCounter(searchDayCounter(shanghaiDay(at))),
      perDay: search?.perDay ?? null,
      spentMicros: store.spendByTier(shanghaiDay(at)).search ?? 0,
      searchUsd: eff?.budget ? linesOf(eff, at).search / 1e6 : null,
      keyDailyLimitUsd: eff?.budget?.searchKeyDailyLimitUsd ?? null,
      priceLocked: Boolean(search?.price),
    };
  }

  function checkKind(kind) {
    if (!PROVIDER_KINDS.includes(kind)) throw new TypeError('ledger: unknown provider kind');
  }

  function runTick() {
    tick().catch(() => log('reconcile_error', {})).then(() => searchTick()).catch(() => log('search_reconcile_error', {}));
  }

  // The Key is shared, so a limit error from either path stops all paid work. A bare 402 still means no money.
  // Each kind's limit names count only while that kind spends: a stray one from the other kind pauses nothing under
  // its name, so no pause can appear that only the other kind's Key read could lift.
  // p: the provider spending now, resolved once by the caller. With none named (an unreadable file)
  // no limit pause is taken under either kind's names: the error still counts in the streak.
  function pauseOnLimit(httpStatus, limitSource, p) {
    const pause = p ? limitPauseOf(p.kind, httpStatus, limitSource) : null;
    if (pause === null) return false;
    pausePaid(pause);
    return true;
  }

  // Whether an addressed turn just refused was refused because the usage is used up, for the fixed line it gets
  // (user's decision, 2026-12-22): 'day' when today's own budget is spent and midnight in Shanghai gives a new one,
  // 'out' when the provider's limit or balance is, or the month's budget with days of it left; null for everything
  // else (a fault, a line configured to 0, only the named line reached). Read-only, in reserve's own order and by its
  // own figure (spentNow).
  function quotaOut({ eventKey = null } = {}) {
    const eff = getEffective();
    const p = eff ? provider(eff) : null;
    if (!p || store.getControl(hardCapPauseKey(p.kind)) !== null) return null;
    const paused = store.getControl('paid_paused');
    if (paused !== null) return QUOTA_PAUSES.includes(paused) ? 'out' : null;
    const at = now();
    const lines = linesOf(eff, at);
    const s = spent(at);
    const monthly = lines.monthly !== undefined && lines.monthly > 0;
    // A line of 0 is a budget set to 0, unless the month ran out before today.
    if (lines.addressed <= 0 && !(monthly && eff.budget.dailyUsd > 0)) return null;
    const day = shanghaiDay(at);
    const before = spentNow(eventKey, at, s).micros - ownMicros(eventKey, day);
    if (lines.addressed > 0 && before < lines.addressed) return null;
    return monthly && lines.daysLeft > 1 && lines.monthSpentBefore + before >= lines.monthly ? 'out' : 'day';
  }

  // For the usage warning (owner's decision, 2026-12-24): what today has used before this event, and what it is
  // compared with. usedMicros: every row of today that is not this event's, settled rows at what they cost, unsettled ones
  // at their hold, without the hold of any turn still running; on OpenRouter the chat part is the larger of that and the
  // Key's own figure. It is quotaOut's figure except for this event's own hold, which is always open when the gate asks:
  // it is left out before the larger of the two is taken, because the Key's figure has no holds in it, and taking the
  // hold off that would make the day look less used than it is. quotaOut runs for a turn refused before its reply was
  // reserved and is left as it is; tests/unit/usage-warn.test.mjs holds the two to the same number where they agree.
  // lineMicros is today's @ line. warnLineMicros is what the warning's percent is taken of: on OpenRouter the smaller
  // of that line and budget.keyDailyLimitUsd when one is written above 0, since the Key's limit is then what stops her
  // first (it counts a UTC day, the figure a Shanghai day: the two are compared as they are); on Anthropic the @ line,
  // and a cap on the provider's side is not seen.
  // Read-only. Null when nothing can be said: no effective file, no provider, or an @ line of 0.
  function usedBefore({ eventKey = null } = {}) {
    const eff = getEffective();
    const p = eff ? provider(eff) : null;
    if (!p || !eff.budget) return null;
    const at = now();
    const lines = linesOf(eff, at);
    if (!(lines.addressed > 0)) return null;
    const day = shanghaiDay(at);
    const search = localMicros(day, `status<>'held' AND provider='${SEARCH_ROW_PROVIDER}'`);
    const chat = Math.max(localMicros(day, "status<>'held'") - search, providerMicros(at));
    const own = q(`SELECT COALESCE(SUM(CASE status WHEN 'settled' THEN actual_micros WHEN 'unsettled' THEN held_micros ELSE 0 END), 0) AS m
                   FROM reservations WHERE local_day=? AND event_key=?`).get(day, eventKey ?? '').m;
    const usedMicros = chat + search - own;
    const keyLimit = p.kind === 'openrouter' && Number.isFinite(eff.budget.keyDailyLimitUsd) && eff.budget.keyDailyLimitUsd > 0 ? usdToMicros(eff.budget.keyDailyLimitUsd) : null;
    return { usedMicros, lineMicros: lines.addressed, warnLineMicros: keyLimit === null ? lines.addressed : Math.min(lines.addressed, keyLimit) };
  }

  return {
    reserve,
    quotaOut,
    usedBefore,
    // Whether paid work is paused because the provider's limit or balance is used up, for /clo usage.
    quotaPaused: () => QUOTA_PAUSES.includes(store.getControl('paid_paused')),
    holdMicros,
    settle,
    release,
    markUnsettled,
    applyLateUsage,
    spent,
    // Today's lines (budgetLines.js), in micro-USD, from the effective file now.
    lines: (at = now()) => linesOf(getEffective(), at),
    readKey: () => readKey(),
    // The search Key's /key figures, for `clo mode live`. Throws when it cannot be read or has no usage_daily.
    readSearchKey: () => readSearchKey(getEffective()),
    settleInlineSearch,
    paidTrial: (eventKey) => paidTrial(eventKey),
    paidTrialState,
    // A row's hold, or null.
    heldMicrosOf: (id) => q('SELECT held_micros AS held FROM reservations WHERE id=?').get(id)?.held ?? null,
    reconcile,
    pausePaid,

    // Primary model errors. Provider text never reaches this function.
    noteProviderError({ httpStatus = null, limitSource = null } = {}) {
      const eff = getEffective();
      const p = provider(eff);
      if (pauseOnLimit(httpStatus, limitSource, p)) return;
      if (httpStatus === 403) store.addAlert('provider_403', { httpStatus });
      const { value } = store.bumpCounter(STREAK_KEY, now() + STREAK_TTL_MS);
      if (value < streakLimit(eff)) return;
      // The credits probe speaks of OpenRouter credits only.
      pausePaid(p?.kind === 'openrouter' && probeLive() ? 'openrouter_credits' : 'provider_fail');
    },
    // A good primary call, the trial's or one that was already running: the provider answers again, so provider_fail ends
    // where only the owner could lift it before (owner's decision, 2026-12-25). On OpenRouter the next clean Key read
    // still does. Rows left unsettled by the failures stay counted at their hold and do not pause again here, unlike
    // after clear-pause: this is evidence, not a wish. No other pause is lifted by it.
    noteProviderOk() {
      store.tx(() => {
        q('DELETE FROM counters WHERE key=?').run(STREAK_KEY);
        store.delControl(CREDITS_PROBE);
        if (!trialPause(getEffective())) return;
        liftPause('provider_fail');
        log('paid_resumed', { reason: 'provider_fail', source: 'provider_ok' });
      });
    },

    // Decision errors stop decisions only: a failing cheap model must not silence real @ replies.
    noteDecisionError({ httpStatus = null, limitSource = null } = {}) {
      const eff = getEffective();
      if (pauseOnLimit(httpStatus, limitSource, provider(eff))) return;
      if (httpStatus === 403) store.addAlert('provider_403', { httpStatus });
      store.tx(() => {
        const { value } = store.bumpCounter(DECISION_STREAK_KEY, now() + STREAK_TTL_MS);
        if (store.getControl(DECISION_BREAKER) !== null) {
          store.setControl(DECISION_BREAKER, 'open', 'ledger');
        } else if (value >= streakLimit(eff)) {
          store.setControl(DECISION_BREAKER, 'open', 'ledger');
          store.addAlert('decision_paused', { count: value });
          log('decision_paused', { count: value });
        }
      });
    },
    noteDecisionOk() {
      store.tx(() => {
        q('DELETE FROM counters WHERE key=?').run(DECISION_STREAK_KEY);
        store.delControl(CREDITS_PROBE);
        if (store.getControl(DECISION_BREAKER) === null) return;
        store.delControl(DECISION_BREAKER);
        log('decision_resumed', {});
      });
    },
    // Called inside the claim's transaction, so a claim refused later gives the trial back.
    // A trial restarts the timer: one per wait, and a crash during it still waits.
    admitDecision() {
      if (store.getControl(DECISION_BREAKER) === null) return true;
      const wait = getEffective()?.budget?.decisionRetryMs ?? DECISION_RETRY_MS;
      if (now() - store.controlUpdatedAt(DECISION_BREAKER) < wait) return false;
      store.setControl(DECISION_BREAKER, 'open', 'ledger');
      return true;
    },

    startTimers() {
      if (timer) return;
      runTick();
      timer = setTimer(runTick, TICK_MS);
      timer?.unref?.();
    },
    stopTimers() {
      if (timer) clearTimer(timer);
      timer = null;
    },

    // The owner says the cause is dealt with. Only for pauses nothing else can lift early; a wrong call pauses again.
    // provider_fail too where no Key read can lift it. Then the streak is left one short of the limit, so one more
    // failure pauses again at once; an anthropic_* limit pauses again at its next occurrence.
    clearOwnerPause() {
      return store.tx(() => {
        const reason = store.getControl('paid_paused');
        const eff = getEffective();
        const providerFail = reason === 'provider_fail' && provider(eff)?.caps?.ownerClearsProviderFail === true;
        if (!OWNER_CLEARS.has(reason) && !OWNER_CLEARS_PROVIDER.has(reason) && !providerFail) return { cleared: false, reason };
        liftPause(reason);
        const limit = streakLimit(eff);
        if (providerFail && limit > 1) {
          q(`INSERT INTO counters(key, value, expires_at) VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value=excluded.value, expires_at=excluded.expires_at`).run(STREAK_KEY, limit - 1, now() + STREAK_TTL_MS);
        } else {
          // The failures behind the pause end with it. New ones still need a full streak to pause again.
          q('DELETE FROM counters WHERE key=?').run(STREAK_KEY);
        }
        log('paid_resumed', { reason });
        // Not past what is already known: a residual this pause was masking, or rows still unknown.
        holdForResidual();
        if (unsettledRows() > 0) pausePaid('usage_missing');
        return { cleared: true, reason };
      });
    },

    acceptUnsettled(by = 'cli') {
      return store.tx(() => {
        const rows = q("SELECT id, held_micros FROM reservations WHERE status='unsettled'").all();
        for (const r of rows) setSettled(r.id, r.held_micros, 'manual', null);
        const reason = store.getControl('paid_paused');
        if (CLEAR_WHEN_SETTLED.has(reason)) {
          liftPause(reason);
          endSpentStreak();
          holdForResidual();
        }
        log('accept_unsettled', { count: rows.length, source: 'manual', reason: String(by).slice(0, 32) });
        return rows.length;
      });
    },

    rebaseKey,
    resetForProviderSwitch,

    // Search.
    claimSearch,
    claimSearchRetry,
    searchRoom,
    searchRoomReason,
    settleSearch,
    releaseSearch: release,
    noteSearchError,
    noteSearchOk,
    pauseSearch,
    // What stops search now: the search_paused value, or search_cap_paused for the cap pause of the provider in use.
    searchPaused: () => searchBlockReason(),
    pauseSearchCap,
    searchCapPaused(provider) {
      checkSearchProvider(provider);
      return store.getControl(searchCapPauseKey(provider));
    },
    attestSearchCap,
    searchCapKeyMatches,
    resetSearchForSwitch,
    clearSearchPause,
    settleExpiredSearch,
    reconcileSearch,
    searchTick,
    searchSnapshot,

    // The hard-cap pause (contract 8.1). Not a paid_paused reason: it lives in a control per kind, so it never
    // replaces a lower pause, lifting it never clears one, and it binds only while its kind spends.
    pauseHardCap(kind, by = 'ledger', code = LIVE_CODES.hardCap) {
      checkKind(kind);
      if (!HARD_CAP_CODES.has(code)) throw new TypeError('ledger.pauseHardCap: unknown code');
      store.tx(() => {
        const key = hardCapPauseKey(kind);
        if (store.getControl(key) === code) return;
        store.setControl(key, code, String(by).slice(0, 32));
        store.addAlert('paid_paused', { reason: HARD_CAP_PAUSE, code });
        log('paid_paused', { reason: HARD_CAP_PAUSE });
      });
    },
    // Only an ack calls this. Whatever paid_paused holds stays as it is.
    liftHardCapPause(kind) {
      checkKind(kind);
      store.delControl(hardCapPauseKey(kind));
    },
    hardCapPaused(kind) {
      checkKind(kind);
      return store.getControl(hardCapPauseKey(kind));
    },
    // `clo ack hard-cap`: binds the attestation to this Key's fingerprint and lifts that kind's hard-cap pause, together.
    attestHardCap(kind, key, by = 'cli') {
      checkKind(kind);
      if (typeof key !== 'string' || key === '') throw new TypeError('ledger.attestHardCap: no key');
      store.tx(() => {
        store.setControl(hardCapControlKey(kind), store.key(key), String(by).slice(0, 32));
        store.delControl(hardCapPauseKey(kind));
      });
    },
    // Whether the attested fingerprint is this Key's. No Key, or no attestation, is not a match.
    hardCapKeyMatches(kind, key) {
      checkKind(kind);
      const control = store.getControl(hardCapControlKey(kind));
      return typeof key === 'string' && key !== '' && control !== null && control === store.key(key);
    },

    // What status shows beside paid_paused: the kind spending now, whether its Key can be read (reconciliation is
    // unavailable where it cannot), and that kind's hard-cap pause.
    snapshot() {
      const p = provider(getEffective());
      return {
        provider: p ? p.kind : null,
        keyReadable: keyReadable(p),
        paidPaused: store.getControl('paid_paused'),
        hardCapPaused: p ? store.getControl(hardCapPauseKey(p.kind)) : null,
      };
    },
  };
}
