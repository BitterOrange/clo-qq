// The Anthropic prices the bot counts with: the locked price, or, once the price fetcher has read the pricing page,
// the fetched card for the same model (decision of 2026-12-15: rises and falls alike take effect, with an alert).
// Pure: no I/O apart from reading one control row through the store handed in. The fetcher is priceFetch.js.
import { DECISION_INPUT_TOKENS } from './ledger.js';
import { priceBookProblems } from './models.js';
import { providerOfEffective } from './providers/registry.js';

/** clo.db control rows. The fetched cards, and how the last fetch went. Both travel with clo.db. */
export const PRICE_FETCHED_KEY = 'price_book_fetched:anthropic';
export const PRICE_LAST_KEY = 'price_fetch_last';
/**
 * Bumped by every `clo model lock --provider anthropic`, in the same transaction that drops the fetched cards. A fetch
 * reads it before it reads the page and keeps its cards only if it is unchanged then, so a page read before a lock
 * never stands in for the price the owner confirmed with that lock (priceFetch.js runPriceFetch).
 */
export const PRICE_LOCK_EPOCH_KEY = 'price_lock_epoch:anthropic';

/** In a store transaction: drop the fetched cards and bump the lock epoch. Returns whether cards were dropped. */
export function dropFetchedForLock(store) {
  return store.tx(() => {
    const had = store.getControl(PRICE_FETCHED_KEY) !== null;
    if (had) store.delControl(PRICE_FETCHED_KEY);
    const n = Number.parseInt(store.getControl(PRICE_LOCK_EPOCH_KEY) ?? '0', 10);
    store.setControl(PRICE_LOCK_EPOCH_KEY, String((Number.isSafeInteger(n) ? n : 0) + 1), 'cli');
    return had;
  });
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * The output price above which a model needs --confirm-price when it is locked (lockFromPriceBook's default; per
 * million tokens). A fetched card above it is applied like any other (owner, 2026-12-15: "超过 $30 也自动生效，只告警");
 * its price_changed alert carries code 'above_ceiling'.
 */
export const FETCH_OUTPUT_CEILING_PER_M = 30;
/** Whether a card's output rate (short or long) is above the ceiling. */
export const aboveCeiling = (card) => isObj(card) && (card.outputPerM > FETCH_OUTPUT_CEILING_PER_M || (isObj(card.long) && card.long.outputPerM > FETCH_OUTPUT_CEILING_PER_M));
/** Whether the effective file turns the fetcher off (prices.fetchCron ""): then fetched prices are not counted either. */
export const fetchOff = (eff) => eff?.prices?.fetchCron === '';

/** Whether cards ({ <id>: card }) are well formed, by the rules of the hand-entered book. */
export function cardsProblems(cards) {
  return priceBookProblems({ checkedOn: '2000-01-01', source: 'fetched', unverified: [], models: cards });
}

/** The fetched row ({ fetchedAt, url, cards }) from its control text, or null when absent or not well formed. */
export function readFetchedRow(text) {
  if (typeof text !== 'string' || text === '') return null;
  try {
    const row = JSON.parse(text);
    if (!isObj(row) || !Number.isInteger(row.fetchedAt) || typeof row.url !== 'string' || !isObj(row.cards)) return null;
    return cardsProblems(row.cards).length === 0 ? row : null;
  } catch {
    return null;
  }
}

/** The last-run row ({ at, ok, code, changed }) or null. */
export function readLastRun(text) {
  if (typeof text !== 'string' || text === '') return null;
  try {
    const row = JSON.parse(text);
    return isObj(row) && Number.isInteger(row.at) && typeof row.ok === 'boolean' ? row : null;
  } catch {
    return null;
  }
}

// A card whose long-prompt rates begin below what one call of that role may send would hold on the wrong card.
const fits = (card, tokens) => {
  const above = card?.long?.aboveTokens;
  return !Number.isInteger(above) || (Number.isInteger(tokens) && tokens <= above);
};

/**
 * The effective file with the fetched prices laid over it: only on the Anthropic kind, only for a role whose price is
 * locked (the lock is the owner's choice of model; a fetch never prices a model nobody locked), only while fetching is
 * on (prices.fetchCron not ""), and only where the row has a card for that very id that fits the role's input bound
 * (above the $30/M output ceiling or not). Such a role gains priceSource 'fetched' and
 * priceFetchedAt. Anything else gives the file back as it was. Never mutates its input. The row is always newer than
 * the lock: `clo model lock` deletes it.
 */
export function effectivePrices(eff, row) {
  if (!eff || !row || providerOfEffective(eff)?.kind !== 'anthropic' || !isObj(eff.models) || fetchOff(eff)) return eff;
  const bound = { primary: eff.models.primary?.contextTokens, decision: DECISION_INPUT_TOKENS };
  let models = null;
  for (const role of ['primary', 'decision']) {
    const m = eff.models[role];
    const card = m?.price && typeof m.id === 'string' && Object.hasOwn(row.cards, m.id) ? row.cards[m.id] : null;
    if (!card || !fits(card, bound[role])) continue;
    models ??= { ...eff.models };
    models[role] = { ...m, price: structuredClone(card), priceSource: 'fetched', priceFetchedAt: row.fetchedAt };
  }
  return models ? { ...eff, models } : eff;
}

/**
 * A reader that gives getEffective()'s file with the fetched prices laid over it. The overlay is computed again only
 * when the file or the fetched row changes. A store that cannot be read gives the locked prices.
 */
export function createPricedReader(getEffective, store, log = () => {}) {
  let lastEff;
  let lastText;
  let lastOut;
  return () => {
    const eff = getEffective();
    if (!eff || providerOfEffective(eff)?.kind !== 'anthropic') return eff;
    let text = null;
    try {
      text = store.getControl(PRICE_FETCHED_KEY);
    } catch {
      // Counted at the locked prices until the store reads again; say so once per failure, not silently.
      if (lastText !== null) log('price_overlay', { code: 'store_read_error' });
      text = null;
    }
    if (eff === lastEff && text === lastText) return lastOut;
    lastEff = eff;
    lastText = text;
    lastOut = effectivePrices(eff, readFetchedRow(text));
    return lastOut;
  };
}
