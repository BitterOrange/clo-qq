// The owner's own rules, apart from the rules a release ships (policy/rules.json, which the program never writes).
// One file in the configuration directory: which shipped rules are switched off, and terms the owner added. An added
// rule is a list of literal terms, matched on the same normalized copy as the shipped patterns; there is no owner
// regular expression, so nothing here can stall the bot. A hit is handled exactly like a shipped rule's: the text is
// not sent. Nothing here can make the bot send more than the shipped rules allow, except by switching one of them off,
// which is the owner's recorded decision. The owner's decision of 2026-12-16; DECISIONS.md.
import { readFileSync } from 'node:fs';

export const LOCAL_RULES_FILE = 'rules.local.json';
export const LOCAL_RULES_VERSION = 1;
export const LOCAL_CATEGORY = 'local';
export const LOCAL_LIMITS = Object.freeze({ rules: 50, terms: 8, termMin: 2, termMax: 40, reasonMax: 200, overrides: 200, bytes: 256 * 1024 });
export const LOCAL_ID_RE = /^local\.[a-z0-9][a-z0-9_-]{0,31}$/;

export class LocalRulesError extends Error {
  constructor(code, detail = '') {
    super(`local rules: ${code}${detail ? ` (${detail})` : ''}`);
    this.code = code;
    this.detail = detail;
  }
}

export const emptyLocalRules = () => ({ version: LOCAL_RULES_VERSION, overrides: [], added: [] });

const isLine = (v, max) => typeof v === 'string' && v.length >= 1 && v.length <= max && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v);

// null, or why a term cannot be a rule: 'short', 'long', 'control', 'crisis'. normalize is contentPolicy's
// normalizeCopy; crisisTerms are already normalized. A term that contains a crisis term, or is contained in one, would
// put the fixed refusal in front of someone in danger, so it is never accepted.
export function termProblem(term, { normalize, crisisTerms = [] }) {
  if (typeof term !== 'string' || /\p{C}/u.test(term)) return 'control';
  const copy = normalize(term);
  const size = [...copy].length;
  if (size < LOCAL_LIMITS.termMin) return 'short';
  if (size > LOCAL_LIMITS.termMax) return 'long';
  if (crisisTerms.some((c) => c && (copy.includes(c) || c.includes(copy)))) return 'crisis';
  return null;
}

// The parsed file, checked: shape, limits, ids, and every term. Throws LocalRulesError; never returns a partly
// usable object, because dropping an owner's rule silently would send what the owner meant to stop.
export function validateLocalRules(parsed, { normalize, crisisTerms = [] }) {
  const bad = (code, detail) => { throw new LocalRulesError(code, detail); };
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) bad('shape');
  for (const k of Object.keys(parsed)) if (!['version', 'overrides', 'added'].includes(k)) bad('unknown_key', k);
  if (parsed.version !== LOCAL_RULES_VERSION) bad('version');
  const overrides = parsed.overrides ?? [];
  const added = parsed.added ?? [];
  if (!Array.isArray(overrides) || !Array.isArray(added)) bad('shape');
  if (overrides.length > LOCAL_LIMITS.overrides) bad('too_many_overrides');
  if (added.length > LOCAL_LIMITS.rules) bad('too_many_rules');
  const seen = new Set();
  for (const o of overrides) {
    if (o === null || typeof o !== 'object' || typeof o.id !== 'string' || !o.id || o.id.length > 100) bad('override_shape');
    if (o.action !== 'disable') bad('override_action', o.id);
    if (!isLine(o.reason, LOCAL_LIMITS.reasonMax)) bad('reason', o.id);
    if (seen.has(o.id)) bad('duplicate', o.id);
    seen.add(o.id);
  }
  for (const r of added) {
    if (r === null || typeof r !== 'object' || typeof r.id !== 'string' || !LOCAL_ID_RE.test(r.id)) bad('rule_id');
    if (seen.has(r.id)) bad('duplicate', r.id);
    seen.add(r.id);
    if (!isLine(r.reason, LOCAL_LIMITS.reasonMax)) bad('reason', r.id);
    if (!Array.isArray(r.terms) || r.terms.length < 1 || r.terms.length > LOCAL_LIMITS.terms) bad('terms', r.id);
    for (const t of r.terms) {
      const why = termProblem(t, { normalize, crisisTerms });
      if (why) bad(`term_${why}`, r.id);
    }
  }
  return { version: LOCAL_RULES_VERSION, overrides, added };
}

// The file as text. A missing file is the empty set; anything else that cannot be read or parsed throws.
export function readLocalRulesRaw(file) {
  if (!file) return emptyLocalRules();
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return emptyLocalRules();
    throw new LocalRulesError('unreadable', e.code ?? '');
  }
  if (Buffer.byteLength(text) > LOCAL_LIMITS.bytes) throw new LocalRulesError('too_large');
  try {
    return JSON.parse(text);
  } catch {
    throw new LocalRulesError('json');
  }
}
