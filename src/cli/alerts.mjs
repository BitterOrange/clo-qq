// clo alerts: list and acknowledge the alerts clo status shows, and push them to the owner's optional failure webhook.
// The webhook address is CLO_ALERT_WEBHOOK_URL in .env, read only here and by doctor (form only, never shown), and treated
// as a secret (such an address often carries a token): it is never printed, logged, put on a command line or handed to the bot. A push sends one small
// JSON body per alert kind, {"kind","at"}: no ID, no key, no message text and no provider text.
import { isServerLayout } from './layout.mjs';
import { assertNoEnvProxy, CliError, isLoopback, isTestMode, withStore, withStoreAsync } from './common.mjs';
import { parseEnvFile } from './lifecycle.mjs';
import { unitNamesRoot, unitState } from './service.mjs';
import { movedOutAtRoot } from '../clo-plugin/lib/core/moved.js';

export const ALERT_WEBHOOK_ENV = 'CLO_ALERT_WEBHOOK_URL';
// The highest alert id a push has delivered. Kept in clo.db, so a failed push is tried again next time.
export const PUSH_MARK = 'alert_push_mark';
export const PUSH_MAX_POSTS = 10;
export const PUSH_TIMEOUT_MS = 10000;
const USER_AGENT = 'clo-qq/1';
// The same freshness rule as clo status.
const HEARTBEAT_FRESH_MS = 90000;
// The watch of the server layout's timer runs: one alert per episode, cleared when it ends.
const FAILED_SEEN = 'alert_failed_seen';
const STALE_BEAT = 'alert_stale_beat';
const DOWN_SINCE = 'alert_down_since';
const KIND_RE = /^[a-z][a-z0-9_]{0,63}$/;

const clock = (ms) => new Date(ms + 8 * 3600000).toISOString().replace('T', ' ').slice(0, 19);

// One alert as clo status prints it.
export function alertLine(a) {
  const detail = Object.entries(a.detail ?? {}).map(([k, v]) => `${k}=${v}`).join(' ');
  return `告警 #${a.id} ${clock(a.at)} ${a.kind}${detail ? ` ${detail}` : ''}${a.suppressed ? `（另有 ${a.suppressed} 条被合并）` : ''}${a.ackedAt ? '（已读）' : ''}`;
}

// The address, or null when the line is absent or empty. Never shown to anyone.
export function alertWebhookUrl(paths) {
  return parseEnvFile(paths.envFile, [ALERT_WEBHOOK_ENV])[ALERT_WEBHOOK_ENV] ?? null;
}

// null when the address can be used, else what is wrong with it, without the address. https only; test mode also takes
// a plain http loopback address, for the local mock receiver.
export function webhookUrlProblem(url, env) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return `${ALERT_WEBHOOK_ENV} 不是一个网址`;
  }
  if (u.username || u.password) return `${ALERT_WEBHOOK_ENV} 里不能带用户名或密码`;
  if (u.protocol === 'https:') return null;
  if (u.protocol === 'http:' && isTestMode(env) && isLoopback(url)) return null;
  return `${ALERT_WEBHOOK_ENV} 必须是 https 地址`;
}

// The kinds to send since the mark, newest time of each, in the order they first appeared, and the highest id.
export function foldAlerts(alerts, mark) {
  const kinds = new Map();
  let top = mark;
  for (const a of alerts) {
    if (a.id <= mark) continue;
    top = Math.max(top, a.id);
    const kind = KIND_RE.test(a.kind) ? a.kind : 'alert';
    kinds.set(kind, Math.max(kinds.get(kind) ?? 0, a.at));
  }
  return { kinds: [...kinds].map(([kind, at]) => ({ kind, at })), top };
}

// The server layout's watch, run by every push there while this directory's unit is installed. The bot cannot report
// its own death, so this adds bot_failed when systemd gave up on the unit, and bot_down when the unit is active but the
// heartbeat has been stale on two runs in a row with the same value (a bot that just started has not beaten yet).
export function watchService(ctx, store, { run } = {}) {
  if (process.platform !== 'linux' || !isServerLayout(ctx)) return null;
  const state = unitState(ctx, { run });
  if (!state.installed || !unitNamesRoot(state, ctx.paths.root)) return null;
  const at = ctx.now();
  let added = null;
  if (state.active === 'failed') {
    if (store.getControl(FAILED_SEEN) === null) {
      store.addAlert('bot_failed', {});
      store.setControl(FAILED_SEEN, at, 'alerts');
      added = 'bot_failed';
    }
  } else {
    store.delControl(FAILED_SEEN);
  }
  if (state.active === 'active') {
    const beat = store.getControl('heartbeat_at');
    const stale = beat === null || at - Number(beat) > HEARTBEAT_FRESH_MS;
    if (!stale) {
      store.delControl(STALE_BEAT);
      store.delControl(DOWN_SINCE);
    } else {
      const seen = String(beat ?? 'none');
      if (store.getControl(STALE_BEAT) === seen) {
        if (store.getControl(DOWN_SINCE) === null) {
          store.addAlert('bot_down', {});
          store.setControl(DOWN_SINCE, at, 'alerts');
          added = 'bot_down';
        }
      } else {
        store.setControl(STALE_BEAT, seen, 'alerts');
      }
    }
  } else {
    store.delControl(STALE_BEAT);
    if (state.active !== 'failed') store.delControl(DOWN_SINCE);
  }
  return added;
}

async function post(ctx, url, body) {
  try {
    const res = await ctx.fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'user-agent': USER_AGENT },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
    // The body is never read: whatever the receiver says stays out of the logs.
    try {
      await res.body?.cancel();
    } catch {
      // Nothing to read.
    }
    return { ok: res.status >= 200 && res.status < 300, httpStatus: res.status };
  } catch (e) {
    // The error can quote the address, so only its kind is kept.
    return { ok: false, httpStatus: null, error: e?.name === 'TimeoutError' ? 'timeout' : 'network' };
  }
}

// clo alerts push. Exit 0 when there was nothing to do or everything went, 1 when the receiver did not take it.
async function push(ctx, flags, deps) {
  // A directory that moved out (clo move export, clo upgrade) keeps its clo.db as it was; the new one pushes.
  if (movedOutAtRoot(ctx.paths.root, ctx.paths.db).latched) {
    if (flags['--by'] !== 'systemd') ctx.out('这个目录已经迁出，不推送。');
    return 0;
  }
  const url = alertWebhookUrl(ctx.paths);
  // The watch runs with or without an address: its alerts are for clo status too.
  withStore(ctx, (store) => watchService(ctx, store, { run: deps.run }));
  if (!url) {
    if (flags['--by'] !== 'systemd') ctx.out(`没有配置故障 webhook（.env 里没有 ${ALERT_WEBHOOK_ENV}），什么都没发。`);
    return 0;
  }
  const problem = webhookUrlProblem(url, ctx.env);
  if (problem) throw new CliError(`${problem}。什么都没发。`);
  assertNoEnvProxy(ctx);
  return withStoreAsync(ctx, async (store) => {
    const mark = Number(store.getControl(PUSH_MARK) ?? 0);
    const { kinds, top } = foldAlerts(store.listAlerts({ unackedOnly: true }), mark);
    if (!kinds.length) {
      if (top !== mark) store.setControl(PUSH_MARK, top, 'alerts');
      ctx.log('alert_push', { count: 0, state: 'none' });
      if (flags['--by'] !== 'systemd') ctx.out('没有新的告警，什么都没发。');
      return 0;
    }
    const bodies = kinds.slice(0, PUSH_MAX_POSTS).map((k) => ({ kind: k.kind, at: new Date(k.at).toISOString() }));
    if (kinds.length > PUSH_MAX_POSTS) bodies.push({ kind: 'alerts_truncated', at: new Date(Math.max(...kinds.map((k) => k.at))).toISOString() });
    let sent = 0;
    for (const body of bodies) {
      const r = await post(ctx, url, body);
      if (!r.ok) {
        ctx.log('alert_push', { count: sent, httpStatus: r.httpStatus, state: 'failed', reason: r.error ?? null });
        ctx.err(`故障 webhook 没有收下（${r.httpStatus ? `HTTP ${r.httpStatus}` : r.error === 'timeout' ? '超时' : '网络错误'}），已发 ${sent} 条。下次再发，已发的那几种可能会重复。`);
        return 1;
      }
      sent += 1;
    }
    store.setControl(PUSH_MARK, top, 'alerts');
    ctx.log('alert_push', { count: sent, httpStatus: 200, state: 'sent' });
    if (flags['--by'] !== 'systemd') ctx.out(`已把 ${sent} 种告警发到故障 webhook（只有种类和时间）。告警没有标记为已读。`);
    return 0;
  });
}

const parseIds = (list) => list.map((s) => {
  if (!/^[1-9]\d{0,15}$/.test(s)) throw new CliError(`告警编号只能是正整数：${s.slice(0, 20)}`);
  return Number(s);
});

function list(ctx, flags) {
  const alerts = withStore(ctx, (store) => store.listAlerts({ unackedOnly: !flags['--all'] }));
  if (flags['--json']) {
    ctx.out(JSON.stringify(alerts, null, 2));
    return 0;
  }
  if (!alerts.length) ctx.out(flags['--all'] ? '没有告警。' : '没有未读的告警。');
  for (const a of alerts) ctx.out(alertLine(a));
  return 0;
}

// Acknowledges what the owner named, and only alerts that exist and are unread now: one added after the owner looked
// is never acknowledged by --kind or --all with it.
function ack(ctx, positional, flags) {
  return withStore(ctx, (store) => {
    const unread = store.listAlerts({ unackedOnly: true });
    let ids;
    if (flags['--all']) {
      if (positional.length || flags['--kind']) throw new CliError('--all 不和编号或 --kind 一起用。');
      ids = unread.map((a) => a.id);
    } else if (flags['--kind'] !== undefined) {
      if (typeof flags['--kind'] !== 'string' || !KIND_RE.test(flags['--kind'])) throw new CliError('--kind 后面写告警的种类，比如 send_uncertain。');
      if (positional.length) throw new CliError('--kind 不和编号一起用。');
      ids = unread.filter((a) => a.kind === flags['--kind']).map((a) => a.id);
    } else {
      if (!positional.length) throw new CliError('写要标记的告警编号，或 --kind <种类>、--all。');
      const wanted = new Set(parseIds(positional));
      ids = unread.filter((a) => wanted.has(a.id)).map((a) => a.id);
      const missing = [...wanted].filter((id) => !ids.includes(id));
      if (missing.length) ctx.out(`这些编号没有未读的告警：${missing.join('、')}`);
    }
    store.ackAlerts(ids);
    ctx.log('cli_alerts_ack', { count: ids.length });
    ctx.out(`已把 ${ids.length} 条告警标记为已读。`);
    return 0;
  });
}

// deps.run: spawnSync for systemctl, for a test.
export async function cmdAlerts(ctx, { positional, flags }, deps = {}) {
  const sub = positional[0];
  if (sub === 'list') return list(ctx, flags);
  if (sub === 'ack') return ack(ctx, positional.slice(1), flags);
  if (sub === 'push') return push(ctx, flags, deps);
  throw new CliError('用法：clo alerts list [--all] [--json] | ack <编号>... | ack --kind <种类> | ack --all | push');
}
