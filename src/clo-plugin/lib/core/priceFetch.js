// The Anthropic price fetcher (decision of 2026-12-15). Reads the Markdown copy of the pricing page, parses the model
// table, checks the result, and keeps it in clo.db (prices.js lays it over the locked prices). A read or a parse that
// fails, or a result that does not pass the checks, keeps the old prices and raises an alert. It never writes
// config.json or versions.lock.json. GET only, no Key, no user data: the request carries a generic User-Agent.
// OpenRouter prices keep coming from the OpenRouter catalog (clo model refresh); this runs only on the Anthropic kind.
import { canonicalId } from './providers/modelLines.js';
import { providerOfEffective } from './providers/registry.js';
import { ANTHROPIC_PRICE_FIELDS } from './models.js';
import { cronMatches, parseCron, resolveFetchCron } from './cron.js';
import { lockFitProblems } from './config.js';
import { aboveCeiling, cardsProblems, PRICE_FETCHED_KEY, PRICE_LAST_KEY, PRICE_LOCK_EPOCH_KEY, readFetchedRow } from './prices.js';

export const PRICING_URL = 'https://platform.claude.com/docs/en/about-claude/pricing.md';
export const PRICE_FETCH_USER_AGENT = 'clo-price-fetch';
export const PRICE_FETCH_TIMEOUT_MS = 15000;
export const PRICE_FETCH_MAX_BYTES = 512 * 1024;
export const PRICE_CHANGED_ALERT = 'price_changed';
export const PRICE_FETCH_FAILED_ALERT = 'price_fetch_failed';
// At least this many supported models must be in a parsed table, or the page is taken as not the one expected.
export const MIN_MODELS = 4;
// Each fetched rate must lie within this factor of the reference rates (the previous fetch, the lock, the hand book).
// A bigger move needs a new hand-entered book in a release.
export const MAX_FACTOR = 3;
const DAY = 86400000;
const MINUTE = 60000;
const CATCH_UP_MS = DAY;
// The catch-up fetch at start waits one to five minutes, so a start that fails and repeats does not fetch each time.
const CATCH_UP_MIN_DELAY_MS = MINUTE;
const CATCH_UP_MAX_DELAY_MS = 5 * MINUTE;

const HEADER = ['model', 'base input tokens', '5m cache writes', '1h cache writes', 'cache hits and refreshes', 'output tokens'];
const COLUMN_FIELDS = [null, 'inputPerM', 'cacheWritePerM', 'cacheWrite1hPerM', 'cacheReadPerM', 'outputPerM'];
const RATE_CELL = /^\$(\d{1,4}(?:\.\d{1,4})?) \/ MTok$/;
const MODEL_CELL = /^Claude ([A-Za-z]+) (\d+(?:\.\d+)?)(?: \((.+)\))?$/;
const SPLIT = /^for prompts (up to|over) (\d{1,3}(?:,\d{3})*) tokens$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// A table row's cells, or null for a line that is not a table row.
function rowCells(line) {
  const t = line.trim();
  if (!t.startsWith('|') || !t.endsWith('|') || t.length < 2) return null;
  return t.slice(1, -1).split('|').map((c) => c.trim());
}

// Footnote markers and links go; the text stays.
const cleanCell = (c) => c.replace(/<sup>.*?<\/sup>/gi, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();

// "Claude Opus 5.5" -> claude-opus-5-5 when that model is in the model table, else null.
function idOf(line, version) {
  const id = `claude-${line.toLowerCase()}-${version.replace('.', '-')}`;
  return canonicalId(id) === id ? id : null;
}

const fail = (code, detail = null) => ({ ok: false, code, detail, cards: null });

/**
 * The model table of the pricing page's Markdown: { ok, cards: { <id>: card }, code, detail }. All or nothing: one row of
 * a supported model that cannot be read fails the whole parse. Rows of models this build does not support (4.x, Mythos,
 * a newer model not in the model table) are skipped. Haiku 5.5's two rows ("for prompts up to N tokens" and "over N
 * tokens") make its short card and its long card.
 */
export function parsePricingMarkdown(text) {
  if (typeof text !== 'string') return fail('no_text');
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex((l) => /^##\s+Model pricing\s*$/i.test(l.trim()));
  if (at < 0) return fail('no_section');
  let i = at + 1;
  while (i < lines.length && !lines[i].trim().startsWith('|')) {
    if (/^#{1,2}\s/.test(lines[i].trim())) return fail('no_table');
    i += 1;
  }
  if (i >= lines.length) return fail('no_table');
  const header = rowCells(lines[i]);
  if (!header || header.length !== HEADER.length || header.some((h, k) => cleanCell(h).toLowerCase() !== HEADER[k])) return fail('bad_header');
  const sep = rowCells(lines[i + 1] ?? '');
  if (!sep || sep.length !== HEADER.length || !sep.every((c) => /^:?-{3,}:?$/.test(c))) return fail('bad_header');
  const short = {};
  const long = {};
  const splitShort = {};
  for (i += 2; i < lines.length; i += 1) {
    const cells = rowCells(lines[i]);
    if (!cells) break;
    if (cells.length !== HEADER.length) return fail('bad_row', i + 1);
    const name = MODEL_CELL.exec(cleanCell(cells[0]));
    if (!name) return fail('bad_row', i + 1);
    const id = idOf(name[1], name[2]);
    if (!id) continue;
    const card = {};
    for (let k = 1; k < HEADER.length; k += 1) {
      const m = RATE_CELL.exec(cleanCell(cells[k]));
      if (!m) return fail('bad_cell', i + 1);
      card[COLUMN_FIELDS[k]] = Number(m[1]);
    }
    let target = short;
    if (name[3] !== undefined) {
      const split = SPLIT.exec(name[3]);
      if (!split) return fail('bad_row', i + 1);
      const tokens = Number(split[2].replace(/,/g, ''));
      if (split[1] === 'up to') splitShort[id] = tokens;
      else {
        card.aboveTokens = tokens;
        target = long;
      }
    }
    if (Object.hasOwn(target, id)) return fail('duplicate', i + 1);
    target[id] = card;
  }
  const cards = {};
  for (const [id, card] of Object.entries(short)) {
    const ordered = Object.fromEntries(ANTHROPIC_PRICE_FIELDS.map((f) => [f, card[f]]));
    if (Object.hasOwn(splitShort, id) !== Object.hasOwn(long, id)) return fail('bad_split');
    if (Object.hasOwn(long, id)) {
      if (long[id].aboveTokens !== splitShort[id]) return fail('bad_split');
      ordered.long = { aboveTokens: long[id].aboveTokens, ...Object.fromEntries(ANTHROPIC_PRICE_FIELDS.map((f) => [f, long[id][f]])) };
    }
    cards[id] = ordered;
  }
  if (Object.keys(long).some((id) => !Object.hasOwn(short, id))) return fail('bad_split');
  if (Object.keys(cards).length === 0) return fail('no_models');
  return { ok: true, cards, code: null, detail: null };
}

const within = (v, ref) => !(typeof ref === 'number' && ref > 0) || (v <= ref * MAX_FACTOR && v * MAX_FACTOR >= ref);
const flat = (card) => {
  const out = Object.fromEntries(ANTHROPIC_PRICE_FIELDS.map((f) => [f, card?.[f]]));
  if (isObj(card?.long)) for (const f of ANTHROPIC_PRICE_FIELDS) out[`long.${f}`] = card.long[f];
  return out;
};

/**
 * Whether fetched cards may be used: { ok: true } or { ok: false, code, model }.
 *   inUse: { primary, decision } ids the lock prices now (Anthropic only); each must be in the cards.
 *   refs: lists of { <id>: card } to compare with (the previous fetch, the lock, the hand book); every rate of every card
 *     must lie within MAX_FACTOR of the same rate in each reference that has it.
 *   contextTokens: claudeModel.contextTokens; a long-prompt card that begins below what one call may send is refused.
 * A card without the long-prompt card a reference has for the same model is refused (long_dropped): a dropped row is a
 * change of the page's shape, not of a price, and without it every prompt would be billed at the short rates.
 * A card above the $30/M output ceiling is not refused here (owner, 2026-12-15): runPriceFetch flags its alert.
 */
export function checkFetched(cards, { inUse = {}, refs = [], contextTokens = null } = {}) {
  if (!isObj(cards)) return { ok: false, code: 'no_cards' };
  if (cardsProblems(cards).length) return { ok: false, code: 'bad_card' };
  for (const [id, c] of Object.entries(cards)) {
    // The cache writes are fixed multiples of input on every model so far: 1.25x for five minutes, 2x for an hour.
    const cardsToCheck = [c, ...(isObj(c.long) ? [c.long] : [])];
    for (const k of cardsToCheck) {
      if (!(k.cacheReadPerM < k.inputPerM && k.inputPerM < k.outputPerM)) return { ok: false, code: 'rate_order', model: id };
      const w5 = k.cacheWritePerM / k.inputPerM;
      const w1 = k.cacheWrite1hPerM / k.inputPerM;
      if (!(w5 >= 1.2 && w5 <= 1.3 && w1 >= 1.9 && w1 <= 2.1)) return { ok: false, code: 'rate_order', model: id };
    }
  }
  if (Object.keys(cards).length < MIN_MODELS) return { ok: false, code: 'too_few' };
  for (const role of ['primary', 'decision']) {
    const id = inUse[role];
    if (typeof id === 'string' && !Object.hasOwn(cards, id)) return { ok: false, code: 'missing_in_use', model: id };
  }
  for (const ref of refs) {
    if (!isObj(ref)) continue;
    for (const [id, c] of Object.entries(cards)) {
      if (!isObj(ref[id])) continue;
      if (isObj(ref[id].long) && !isObj(c.long)) return { ok: false, code: 'long_dropped', model: id };
      const a = flat(c);
      const b = flat(ref[id]);
      for (const k of Object.keys(a)) {
        if (a[k] !== undefined && !within(a[k], b[k])) return { ok: false, code: 'out_of_bounds', model: id };
      }
    }
  }
  const fit = lockFitProblems({ claudeModel: { contextTokens } }, {
    primary: { price: typeof inUse.primary === 'string' ? cards[inUse.primary] : null },
    decision: { price: typeof inUse.decision === 'string' ? cards[inUse.decision] : null },
  });
  if (fit.length) return { ok: false, code: 'long_below_bound' };
  return { ok: true };
}

const isLoopbackHost = (h) => h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
/** Whether url is a loopback http(s) address (tests only). */
export function isLoopbackUrl(url) {
  try {
    const u = new URL(url);
    return (u.protocol === 'http:' || u.protocol === 'https:') && isLoopbackHost(u.hostname);
  } catch {
    return false;
  }
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

async function readCapped(res, maxBytes) {
  const reader = res.body?.getReader?.();
  if (!reader) {
    const buf = Buffer.from(await res.arrayBuffer());
    return buf.length > maxBytes ? null : buf;
  }
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

/**
 * GET the pricing page's Markdown: { ok: true, text } or { ok: false, code }. Codes: network, timeout, redirect,
 * http_<status>, not_markdown, too_large. One redirect is followed, only to the same scheme and host. An HTML body is
 * never parsed.
 */
export async function fetchPricing({ fetch, url = PRICING_URL, timeoutMs = PRICE_FETCH_TIMEOUT_MS, maxBytes = PRICE_FETCH_MAX_BYTES, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const ctl = new AbortController();
  const timer = setTimer(() => ctl.abort(), timeoutMs);
  timer?.unref?.();
  const init = { method: 'GET', headers: { accept: 'text/markdown', 'user-agent': PRICE_FETCH_USER_AGENT }, redirect: 'manual', signal: ctl.signal };
  try {
    const first = new URL(url);
    let res = await fetch(first.href, init);
    if (REDIRECTS.has(res.status)) {
      let next;
      try {
        next = new URL(res.headers.get('location') ?? '', first);
      } catch {
        return { ok: false, code: 'redirect' };
      }
      await res.body?.cancel?.().catch(() => {});
      if (next.protocol !== first.protocol || next.host !== first.host) return { ok: false, code: 'redirect' };
      res = await fetch(next.href, init);
      if (REDIRECTS.has(res.status)) return { ok: false, code: 'redirect' };
    }
    if (res.status !== 200) {
      await res.body?.cancel?.().catch(() => {});
      return { ok: false, code: `http_${Number.isInteger(res.status) ? res.status : 0}` };
    }
    const type = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'text/markdown' && type !== 'text/plain') {
      await res.body?.cancel?.().catch(() => {});
      return { ok: false, code: 'not_markdown' };
    }
    const buf = await readCapped(res, maxBytes);
    if (!buf) return { ok: false, code: 'too_large' };
    const text = buf.toString('utf8');
    if (/^\s*<(!doctype|html)/i.test(text)) return { ok: false, code: 'not_markdown' };
    return { ok: true, text };
  } catch {
    return { ok: false, code: ctl.signal.aborted ? 'timeout' : 'network' };
  } finally {
    clearTimer(timer);
  }
}

// The changes from before to after, per model: [{ id, fields: [{ field, old, new }] }]. A model new in after, with no
// earlier price to compare, is not a change.
export function diffCards(before, after) {
  const out = [];
  for (const [id, card] of Object.entries(after ?? {})) {
    if (!isObj(before?.[id])) continue;
    const a = flat(before[id]);
    const b = flat(card);
    const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])]
      .filter((k) => a[k] !== b[k])
      .map((k) => ({ field: k, old: a[k] ?? null, new: b[k] ?? null }));
    if (fields.length) out.push({ id, fields });
  }
  return out;
}

const isAnthropic = (eff) => providerOfEffective(eff)?.kind === 'anthropic';

/**
 * One fetch: read, parse, check, and (unless dryRun) keep the result and raise the alerts.
 *   getEffective: the effective file as written (not the priced one), for the lock and the kind.
 *   handBook: { <id>: card } of versions.lock.json, or null.
 *   text: a page already read (clo prices fetch --from-file, dry run only); with it nothing is fetched.
 * Returns { ok, code, model?, cards?, changed, applied, baseline }.
 *   baseline: { <id>: card } the counted prices before this run (previous fetch, else the lock, else the hand book).
 * Nothing is written on a dry run, not even an alert. Off the Anthropic kind nothing is written either.
 */
export async function runPriceFetch({ store, fetch, getEffective, handBook = null, url = PRICING_URL, now = Date.now, log = () => {}, dryRun = false, text = null }) {
  const eff = getEffective();
  const anthropic = isAnthropic(eff);
  const write = !dryRun && anthropic;
  // Read before the page: a lock that lands while the page is read changes it, and then nothing read here is kept.
  const epoch = store.getControl(PRICE_LOCK_EPOCH_KEY);
  const previous = readFetchedRow(store.getControl(PRICE_FETCHED_KEY));
  const locked = {};
  const inUse = {};
  if (anthropic) {
    for (const role of ['primary', 'decision']) {
      const m = eff.models?.[role];
      if (m?.price && typeof m.id === 'string') {
        locked[m.id] = m.price;
        inUse[role] = m.id;
      }
    }
  }
  const baseline = { ...(handBook ?? {}), ...locked, ...(previous?.cards ?? {}) };
  const finish = (r) => {
    if (write) {
      store.setControl(PRICE_LAST_KEY, JSON.stringify({ at: now(), ok: r.ok, code: r.code ?? null, changed: (r.changed ?? []).map((c) => c.id) }), 'price-fetch');
      // superseded: a lock came while the page was read. Not a failure of the page: no alert.
      if (!r.ok && r.code !== 'superseded') store.addAlert(PRICE_FETCH_FAILED_ALERT, { code: r.code });
    }
    log('price_fetch', { code: r.code ?? 'ok', count: r.changed?.length ?? 0, ...(r.model ? { model: r.model } : {}) });
    return { ...r, applied: write && r.ok, baseline };
  };
  let page = text;
  if (page === null) {
    const got = await fetchPricing({ fetch, url });
    if (!got.ok) return finish({ ok: false, code: got.code, changed: [] });
    page = got.text;
  }
  const parsed = parsePricingMarkdown(page);
  if (!parsed.ok) return finish({ ok: false, code: `parse_${parsed.code}`, changed: [] });
  const check = checkFetched(parsed.cards, {
    inUse,
    refs: [previous?.cards ?? null, locked, handBook],
    contextTokens: anthropic ? eff.models?.primary?.contextTokens ?? null : null,
  });
  if (!check.ok) return finish({ ok: false, code: `check_${check.code}`, model: check.model, changed: [], cards: parsed.cards });
  const changed = diffCards(baseline, parsed.cards);
  if (write) {
    // The check against a lock that came during the read and the write are one transaction.
    const kept = store.tx(() => {
      if (store.getControl(PRICE_LOCK_EPOCH_KEY) !== epoch) return false;
      store.setControl(PRICE_FETCHED_KEY, JSON.stringify({ fetchedAt: now(), url, cards: parsed.cards }), 'price-fetch');
      for (const c of changed) {
        const first = c.fields[0];
        // Above the $30/M output ceiling the change applies all the same (owner, 2026-12-15); the alert says so.
        const ceiling = aboveCeiling(parsed.cards[c.id]) ? { code: 'above_ceiling' } : {};
        store.addAlert(PRICE_CHANGED_ALERT, { model: c.id, count: c.fields.length, field: first.field, oldRate: first.old, newRate: first.new, ...ceiling });
      }
      return true;
    });
    if (!kept) return finish({ ok: false, code: 'superseded', changed: [], cards: parsed.cards });
  }
  return finish({ ok: true, code: null, changed, cards: parsed.cards });
}

/** The per-install seed of the default schedule: a hash of the store's own salt, so it is stable for an install. */
export const cronSeedOf = (store) => store.key('price_fetch_cron');

/**
 * The bot's schedule. It wakes at each minute boundary (timers unref'd), and fetches when prices.fetchCron matches,
 * only while the effective file names the Anthropic kind, in dry-run and live alike (nothing is paid). One fetch at a
 * time. At start, when the last good fetch is older than a day or missing, it fetches once after a random delay of one
 * to five minutes. In test mode it fetches only from a loopback prices.url, else never.
 */
export function createPriceScheduler({ store, fetch, getEffective, handBook = () => null, now = Date.now, log = () => {}, setTimer = setTimeout, clearTimer = clearTimeout, random = Math.random, testMode = false }) {
  let timer = null;
  let catchUp = null;
  let running = null;
  let stopped = false;
  let lastMinute = null;
  const urlOf = (eff) => eff?.prices?.url ?? PRICING_URL;
  const allowed = (eff) => {
    if (!isAnthropic(eff)) return false;
    const url = urlOf(eff);
    if (testMode && !isLoopbackUrl(url)) return false;
    return !(eff?.prices?.url !== undefined && !testMode);
  };
  const cronOf = (eff) => {
    const expr = resolveFetchCron(eff?.prices?.fetchCron, cronSeedOf(store));
    if (expr === null) return null;
    const p = parseCron(expr);
    return p.ok ? p.cron : null;
  };
  function fire() {
    if (running || stopped) return running;
    const eff = getEffective();
    if (!allowed(eff)) return null;
    running = runPriceFetch({ store, fetch, getEffective, handBook: handBook(), url: urlOf(eff), now, log })
      .catch(() => {
        log('price_fetch', { code: 'error' });
        return null;
      })
      .finally(() => {
        running = null;
      });
    return running;
  }
  function tick() {
    timer = null;
    if (stopped) return;
    try {
      const at = now();
      const minute = Math.floor(at / MINUTE);
      const eff = getEffective();
      const cron = allowed(eff) ? cronOf(eff) : null;
      if (cron && minute !== lastMinute && cronMatches(cron, at)) {
        lastMinute = minute;
        fire();
      }
    } catch {
      log('price_fetch', { code: 'tick_error' });
    }
    arm();
  }
  function arm() {
    if (stopped) return;
    const at = now();
    timer = setTimer(tick, MINUTE - (at % MINUTE) + 50);
    timer?.unref?.();
  }
  return {
    start() {
      if (timer || stopped) return;
      try {
        const eff = getEffective();
        if (allowed(eff) && cronOf(eff)) {
          const last = readFetchedRow(store.getControl(PRICE_FETCHED_KEY));
          if (!last || now() - last.fetchedAt > CATCH_UP_MS) {
            catchUp = setTimer(() => {
              catchUp = null;
              fire();
            }, CATCH_UP_MIN_DELAY_MS + Math.floor(random() * (CATCH_UP_MAX_DELAY_MS - CATCH_UP_MIN_DELAY_MS)));
            catchUp?.unref?.();
          }
        }
      } catch {
        log('price_fetch', { code: 'start_error' });
      }
      arm();
    },
    /** The fetch running now, for a test to wait on; null when none. */
    running: () => running,
    stop() {
      stopped = true;
      if (timer) clearTimer(timer);
      if (catchUp) clearTimer(catchUp);
      timer = null;
      catchUp = null;
    },
  };
}
