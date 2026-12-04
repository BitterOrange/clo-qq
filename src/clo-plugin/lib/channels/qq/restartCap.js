// The one daily counter of connection rebuilds (CLAUDE.md 8.3: at most 100 a day). Liveness restarts inside the bot
// and process starts by `clo run` both take a slot from it. Kept apart from startup.js so the console can use it
// without loading the QQ SDK.
import { utcDay } from '../../core/ids.js';

export const LIVENESS_RESTARTS_PER_DAY = 100;

export const restartCounterKey = (at) => `conn_restart:${utcDay(at)}`;

export function takeRestartSlot(store, now = Date.now) {
  const at = now();
  return store.bumpCounter(restartCounterKey(at), at + 2 * 86400000, LIVENESS_RESTARTS_PER_DAY).ok;
}
