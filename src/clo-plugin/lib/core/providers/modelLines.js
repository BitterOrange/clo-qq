// The Claude models this build can run, on either provider, and what each request looks like for them. Pure, frozen
// data plus helpers: no I/O. The only source of which models exist; a model not in MODEL_TABLE is never sent.
// Facts from Anthropic's model reference and migration guide (read 2026-12-15); each model's thinking rule is what
// that reference documents, except where a row says "unverified".

const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
const NONE_ONLY = Object.freeze(['none']);
// A decision on a model whose thinking cannot be turned off runs with thinking on, at one of these efforts.
const THINKING_DECISION_EFFORTS = Object.freeze(['low', 'medium', 'high']);
// Effort 'none' on a decision is sent as thinking off at this effort (registry.js and models.js name it too).
export const DECISION_OFF_EFFORT = 'low';

// thinkingOff: how a decision turns thinking off, and at which sent efforts the model accepts that; null when the
// model cannot turn thinking off (mandatoryThinking). The decision's 'none' is sent at DECISION_OFF_EFFORT.
function row(id, line, version, openrouterId, thinkingOff) {
  return Object.freeze({
    id,
    line,
    version,
    name: `${line[0].toUpperCase()}${line.slice(1)} ${version}`,
    openrouterId,
    thinkingOff: thinkingOff ? Object.freeze({ type: thinkingOff.type, efforts: Object.freeze([...thinkingOff.efforts]) }) : null,
    mandatoryThinking: !thinkingOff,
    primaryEfforts: EFFORTS,
    decisionEfforts: thinkingOff ? NONE_ONLY : THINKING_DECISION_EFFORTS,
  });
}

const UP_TO_HIGH = ['low', 'medium', 'high'];
export const MODEL_TABLE = Object.freeze({
  // Fable: thinking is always on; 'disabled' returns a 400. No thinking field is sent.
  'claude-fable-5-2': row('claude-fable-5-2', 'fable', '5.2', 'anthropic/claude-fable-5.2', null),
  'claude-fable-5-1': row('claude-fable-5-1', 'fable', '5.1', 'anthropic/claude-fable-5.1', null),
  'claude-fable-5': row('claude-fable-5', 'fable', '5', 'anthropic/claude-fable-5', null),
  // Opus 5.5: thinking cannot be disabled at any effort.
  'claude-opus-5-5': row('claude-opus-5-5', 'opus', '5.5', 'anthropic/claude-opus-5.5', null),
  // Opus 5: disabled only at effort high or below.
  'claude-opus-5': row('claude-opus-5', 'opus', '5', 'anthropic/claude-opus-5', { type: 'disabled', efforts: UP_TO_HIGH }),
  // Sonnet 5.5: 'disabled' returns a 400; between_tools (this model only) turns thinking off at effort high or below.
  'claude-sonnet-5-5': row('claude-sonnet-5-5', 'sonnet', '5.5', 'anthropic/claude-sonnet-5.5', { type: 'between_tools', efforts: UP_TO_HIGH }),
  // Sonnet 5: the migration guide says disabled turns thinking off. The effort limit is not documented, so only low
  // is allowed (dev choice, unverified).
  'claude-sonnet-5': row('claude-sonnet-5', 'sonnet', '5', 'anthropic/claude-sonnet-5', { type: 'disabled', efforts: ['low'] }),
  // Haiku 5.5: disabled is accepted at effort high or below.
  'claude-haiku-5-5': row('claude-haiku-5-5', 'haiku', '5.5', 'anthropic/claude-haiku-5.5', { type: 'disabled', efforts: UP_TO_HIGH }),
});
export const MODEL_IDS = Object.freeze(Object.keys(MODEL_TABLE));
export const MODEL_LINES = Object.freeze(['fable', 'opus', 'sonnet', 'haiku']);

const BY_OPENROUTER = new Map(Object.values(MODEL_TABLE).map((r) => [r.openrouterId, r.id]));

// The table key for an id in either form (claude-opus-5-5 or anthropic/claude-opus-5.5), or null.
export function canonicalId(id) {
  if (typeof id !== 'string') return null;
  if (Object.hasOwn(MODEL_TABLE, id)) return id;
  return BY_OPENROUTER.get(id) ?? null;
}
export const modelRow = (id) => {
  const c = canonicalId(id);
  return c ? MODEL_TABLE[c] : null;
};

// Why an id cannot be used, in Chinese, or null when it is in the table. Never echoes the id beyond its shape.
export const REFUSALS = Object.freeze({
  mythos: 'Mythos 只对通过验证的组织开放，这里不支持',
  old: '4.x 和更早的型号不支持（请求格式和价格表只覆盖 5.x）',
  alias: '只接受具体型号：不接受带日期的快照、-latest、~ 别名和 :后缀',
  unknown: '这个型号还没有加进型号表（请求格式和价格）',
  other: '不是 Claude 5.x 的 Fable、Opus、Sonnet 或 Haiku 型号',
});

export function refusalOf(id) {
  if (canonicalId(id)) return null;
  if (typeof id !== 'string' || id === '') return REFUSALS.other;
  const bare = id.startsWith('anthropic/') ? id.slice('anthropic/'.length) : id;
  if (/^claude-mythos(?:-|$)/.test(bare)) return REFUSALS.mythos;
  if (/^claude-\d/.test(bare) || /^claude-(?:opus|sonnet|haiku|instant)-[1-4](?:[-.]\d+)*(?:-latest)?$/.test(bare)) return REFUSALS.old;
  if (/[~:]/.test(id) || /-latest$/.test(bare) || /-\d{8}$/.test(bare)) return REFUSALS.alias;
  if (/^claude-(?:fable|opus|sonnet|haiku)-\d{1,2}(?:[-.]\d{1,2})?$/.test(bare)) return REFUSALS.unknown;
  return REFUSALS.other;
}

// "Opus 5.5" for an id of any Claude line and version, in either form, by its prefix; null for anything else,
// Mythos and 4.x included. Used where the notice and the D3 text name the model in use.
export function displayNameOf(id) {
  if (typeof id !== 'string') return null;
  const bare = id.startsWith('anthropic/') ? id.slice('anthropic/'.length) : id;
  const m = /^claude-(fable|opus|sonnet|haiku)-(\d+)(?:[-.](\d+))?$/.exec(bare);
  if (!m || Number(m[2]) < 5) return null;
  return `${m[1][0].toUpperCase()}${m[1].slice(1)} ${m[2]}${m[3] !== undefined ? `.${m[3]}` : ''}`;
}

// The OpenRouter selectors: the primary only, resolved by `clo model refresh` against the catalog.
export const SELECTORS = Object.freeze({ 'fable-latest': 'fable', 'opus-latest': 'opus', 'sonnet-latest': 'sonnet', 'haiku-latest': 'haiku' });
export const isSelector = (id) => typeof id === 'string' && Object.hasOwn(SELECTORS, id);

// Efforts the config may name for a role on a model: [] for an id not in the table.
export function effortsFor(role, id) {
  const r = modelRow(id);
  if (!r) return [];
  return role === 'decision' ? r.decisionEfforts : r.primaryEfforts;
}
