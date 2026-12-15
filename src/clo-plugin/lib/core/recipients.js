// Who receives the text a reply needs, as one comparable record: the chat interface, its host and two models, and the
// search provider with its model and host. clo upgrade compares the record of the version that ran with the one the
// new version renders from the same config and locks. Equal: nothing a group was told has changed, so each group's
// notice and D3 stay. Different: it is a model change, with the usual rule (notices cleared, D3 moved to the new set's
// record, d3Records.js).
// Read from an effective config only, so each version answers for what it would really send to.
export const RECIPIENTS_V = 1;

const hostOf = (url) => {
  try {
    return new URL(String(url)).host;
  } catch {
    return null;
  }
};

export function recipientsOf(effective) {
  if (!effective || typeof effective !== 'object') return null;
  const search = effective.search ?? null;
  return {
    v: RECIPIENTS_V,
    chat: {
      kind: effective.apiProvider?.kind ?? 'openrouter',
      host: hostOf(effective.apiProvider?.baseUrl ?? effective.openrouter?.baseUrl),
      primary: effective.models?.primary?.id ?? null,
      decision: effective.models?.decision?.id ?? null,
    },
    search: search ? { provider: search.provider ?? null, model: search.model ?? null, host: hostOf(search.baseUrl) } : null,
  };
}

// Key order does not matter; a record without this version on either side never equals anything.
const canonical = (v) => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
};

export function sameRecipients(a, b) {
  if (a?.v !== RECIPIENTS_V || b?.v !== RECIPIENTS_V) return false;
  return canonical(a) === canonical(b);
}

// One line for a person: no ID and no secret is in the record.
export function recipientsText(r) {
  if (r?.v !== RECIPIENTS_V) return '（读不出来）';
  const search = r.search ? `；搜索 ${r.search.provider}${r.search.model ? `（${r.search.model}）` : ''}，发往 ${r.search.host ?? '?'}` : '；搜索关闭';
  return `对话 ${r.chat.kind}，发往 ${r.chat.host ?? '?'}，主模型 ${r.chat.primary ?? '未锁定'}，判定模型 ${r.chat.decision ?? '未锁定'}${search}`;
}
