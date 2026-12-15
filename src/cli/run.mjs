// clo run: the foreground entry of the server layout, which the systemd user unit runs. It does what clo start does,
// then stays and waits for the bot, so systemd sees one main process and its exit code. It still writes the project's
// PID file, so clo status keeps working. Every outcome is one of RUN_EXIT; nothing else comes out of it.
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { ConfigError, runtimeOf, shownPath } from '../clo-plugin/lib/core/config.js';
import { takeRestartSlot } from '../clo-plugin/lib/channels/qq/restartCap.js';
import { movedOutAt, movedOutMessage } from '../clo-plugin/lib/core/moved.js';
import { CliError, isTestMode, withStore } from './common.mjs';
import { isServerLayout } from './layout.mjs';
import { noteBotDown, readPidRecord, staleRuntimeNote, withStartLock } from './lifecycle.mjs';
import { SUPERVISED_FLAG, supervisorOf, UNIT_NAME } from './service.mjs';

export const RUN_EXIT = Object.freeze({
  ok: 0,
  // The bot's own codes (src/bot/main.mjs EXIT), passed through.
  config: 2,
  refused: 3,
  terminal: 4,
  failed: 5,
  fatal: 70,
  // clo run's own.
  internal: 71,
  foreignSignal: 72,
  transient: 75,
  refusedStart: 78,
  startCap: 79,
});
// The codes systemd must not restart: the unit's RestartPreventExitStatus. 3 stays in on purpose: a lease_lost bot
// must never come back on its own. 4 is a 4914/4915 close.
export const NO_RESTART_EXITS = Object.freeze([RUN_EXIT.config, RUN_EXIT.refused, RUN_EXIT.terminal, RUN_EXIT.refusedStart, RUN_EXIT.startCap]);
const BOT_CODES = new Set([RUN_EXIT.ok, RUN_EXIT.config, RUN_EXIT.refused, RUN_EXIT.terminal, RUN_EXIT.failed, RUN_EXIT.fatal]);

export const CLOCK_POLL_MS = 5000;
export const CLOCK_WAIT_MS = 120000;
const CLOCK_QUERY_TIMEOUT_MS = 5000;
const STOP_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'];

// Test mode may shorten the clock wait; nothing else can.
function testMs(env, name, fallback) {
  if (!isTestMode(env)) return fallback;
  const n = Number(env[name]);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

// 'yes', 'no', or null when it cannot be read. timedatectl asks systemd-timedated over the system bus, which an
// unprivileged user may read; the value is the kernel's sync flag. Found through the caller's PATH only.
export function clockSynchronized(env) {
  if (!env.PATH) return null;
  const r = spawnSync('timedatectl', ['show', '--property=NTPSynchronized', '--value'], {
    env: { PATH: env.PATH, ...(env.LANG ? { LANG: env.LANG } : {}), ...(isTestMode(env) ? { CLO_TEST_ROOT: env.CLO_TEST_ROOT } : {}) },
    encoding: 'utf8', timeout: CLOCK_QUERY_TIMEOUT_MS, windowsHide: true,
  });
  if (r.error || r.status !== 0) return null;
  const word = String(r.stdout ?? '').trim();
  return word === 'yes' || word === 'no' ? word : null;
}

// A user unit cannot order itself after the system's time-sync.target, so the wait is here. It never refuses: a clock
// that stays unsynced (no sync daemon installed) costs one full wait per start, then the start goes on.
async function waitForClock(ctx, run) {
  const poll = testMs(ctx.env, 'CLO_TEST_CLOCK_POLL_MS', CLOCK_POLL_MS);
  const end = Date.now() + testMs(ctx.env, 'CLO_TEST_CLOCK_WAIT_MS', CLOCK_WAIT_MS);
  let told = false;
  for (;;) {
    const seen = clockSynchronized(ctx.env);
    if (seen === 'yes') return 'synced';
    if (seen === null) {
      ctx.out('读不到时钟同步状态，不等待。');
      return 'unreadable';
    }
    if (Date.now() >= end) {
      ctx.out('等了 120 秒，时钟还没有同步。照常启动；签名和时间判断可能出错。');
      ctx.log('clock_unsynced', {});
      return 'timeout';
    }
    if (!told) ctx.out('时钟还没有同步，最多等 120 秒。');
    told = true;
    await run.sleep(Math.min(poll, Math.max(0, end - Date.now())));
    if (run.stopping) return 'stopped';
  }
}

// What a refusal before the spawn means for systemd: 75 may clear on its own, 78 will not.
function refusalCode(e) {
  if (e instanceof CliError && e.transient) return RUN_EXIT.transient;
  if (e instanceof CliError || e instanceof ConfigError) return RUN_EXIT.refusedStart;
  return null;
}

function exitCodeOf(exit, run) {
  if (exit.signal) return run.forwarded || run.stopping ? RUN_EXIT.ok : RUN_EXIT.foreignSignal;
  if (exit.code === null || exit.code === undefined) return RUN_EXIT.internal;
  // A code the bot never gives is a crash of the process itself: restartable, like the bot's fatal.
  return BOT_CODES.has(exit.code) ? exit.code : RUN_EXIT.fatal;
}

// deps: prepareStart, serviceRefusal and startOwn, from clo.mjs and lifecycle.mjs (passed in so the checks are the same
// ones clo start runs, and so a test can stand in for one).
export async function runForeground(ctx, { flags = {} } = {}, deps) {
  const run = {
    stopping: false,
    forwarded: false,
    child: null,
    wake: null,
    sleep(ms) {
      return new Promise((res) => {
        const t = setTimeout(done, ms);
        function done() {
          clearTimeout(t);
          run.wake = null;
          res();
        }
        run.wake = done;
      });
    },
    // One SIGTERM to the child, by its handle, never by name. The bot exits 5 on a second signal.
    forward() {
      if (run.forwarded || !run.child) return;
      run.forwarded = true;
      try {
        run.child.kill('SIGTERM');
      } catch {
        // Already gone.
      }
    },
  };
  const onSignal = () => {
    if (run.stopping) return;
    run.stopping = true;
    run.wake?.();
    run.forward();
  };
  for (const name of STOP_SIGNALS) process.on(name, onSignal);
  try {
    return await runInner(ctx, flags, deps, run);
  } catch (e) {
    // The class only: a message may hold anything, and this output goes to the journal.
    ctx.err(`clo run 内部错误（${e?.constructor?.name ?? typeof e}）。`);
    try {
      ctx.log('run_error', { kind: e?.constructor?.name ?? typeof e });
    } catch {
      // Nothing else can be done here.
    }
    // A child that was started is waited for: clo run never ends before its bot.
    if (run.child && run.exited) {
      run.forward();
      await run.exited;
    }
    return RUN_EXIT.internal;
  } finally {
    for (const name of STOP_SIGNALS) process.off(name, onSignal);
  }
}

// { message, transient } or null: the moved-out lock (definitive) and the service guard, as prepareStart and the start
// lock's own check read them.
function earlyRefusal(ctx, deps, supervisor) {
  const moved = movedOutAt(ctx.paths);
  if (moved.latched) return { message: movedOutMessage(moved), transient: false };
  return deps.serviceRefusal(ctx, { own: supervisor !== 'systemd' }) ?? null;
}

async function runInner(ctx, flags, deps, run) {
  if (process.platform !== 'linux' || !isServerLayout(ctx)) {
    ctx.err('clo run 只在 Linux 上的服务器版里用。开发目录用 clo start。');
    return RUN_EXIT.refusedStart;
  }
  const supervisor = supervisorOf(flags[SUPERVISED_FLAG], ctx.env);
  if (!supervisor) {
    ctx.err(`${SUPERVISED_FLAG} 只给 systemd 用户服务 ${UNIT_NAME} 用，这个进程不在它里面。手动运行请去掉这个参数。`);
    return RUN_EXIT.refusedStart;
  }
  // The refusals that waiting cannot change come before the clock wait, so a manual run beside the service, or in a
  // directory that moved out, says so at once instead of after up to 120 s. Both are checked again under the start lock.
  const early = earlyRefusal(ctx, deps, supervisor);
  if (early) {
    ctx.err(early.message);
    return early.transient ? RUN_EXIT.transient : RUN_EXIT.refusedStart;
  }
  await waitForClock(ctx, run);
  if (run.stopping) {
    ctx.out('启动前收到停止信号，没有启动。');
    return RUN_EXIT.ok;
  }

  let started;
  try {
    started = await withStartLock(ctx, async () => {
      // A manual clo run beside this directory's running unit is refused like clo start: during the unit's clock wait
      // or restart delay no bot is recorded yet, and the service's own run would then fail for good.
      const blocked = deps.serviceRefusal(ctx, { own: supervisor !== 'systemd' });
      if (blocked) {
        ctx.err(blocked.message);
        return { code: blocked.transient ? RUN_EXIT.transient : RUN_EXIT.refusedStart };
      }
      const { cfg, secrets } = deps.prepareStart(ctx);
      if (runtimeOf(cfg) !== 'own') {
        ctx.err('clo run 只运行 own 运行时。');
        return { code: RUN_EXIT.refusedStart };
      }
      if (run.stopping) return { code: RUN_EXIT.ok };
      // Process starts share the daily cap of connection rebuilds with the bot's liveness restarts: a bot that crashed
      // every few minutes would otherwise be restarted hundreds of times a day. clo start takes no slot.
      const slot = withStore(ctx, (store) => {
        if (takeRestartSlot(store, ctx.now)) return true;
        store.addAlert('process_start_cap', {});
        return false;
      });
      if (!slot) {
        ctx.log('run_refused', { reason: 'process_start_cap' });
        ctx.err('今天重建连接的次数已经用完（每天 100 次），不启动。明天（UTC）再启动，或先查清为什么反复退出。');
        return { code: RUN_EXIT.startCap };
      }
      const s = await deps.startOwn(ctx, cfg, { secrets, foreground: true, supervisor });
      run.child = s.child;
      run.exited = s.exited;
      // A stop that came while the child was being spawned reaches it now.
      if (run.stopping) run.forward();
      return { started: s, mode: cfg.mode };
    });
  } catch (e) {
    const code = refusalCode(e);
    if (code === null) throw e;
    ctx.err(e.message);
    return code;
  }
  if (!started.started) return started.code;
  const s = started.started;
  let exit;
  if (s.earlyExit) {
    exit = s.earlyExit;
  } else {
    ctx.out(`可洛进程已在前台启动（own 运行时，${supervisor === 'systemd' ? '由 systemd 管理' : '手动运行'}）：进程 ${s.pid}，模式 ${started.mode}。日志在 ${shownPath(ctx.paths, ctx.paths.gatewayLog)}。`);
    exit = await s.exited;
  }
  // The record names this child only while it is this child's; anything else is left alone.
  const rec = readPidRecord(ctx.paths);
  if (rec && rec.pid === s.pid && (!s.record || rec.startTime === s.record.startTime)) rmSync(ctx.paths.pidFile, { force: true });
  noteBotDown(ctx, s.pid);
  const code = exitCodeOf(exit, run);
  ctx.log('run_ended', { code, kind: exit.signal ?? 'exit' });
  ctx.out(`可洛进程已退出（${exit.signal ? `信号 ${exit.signal}` : `退出码 ${exit.code}`}），clo run 退出码 ${code}。`);
  // The bot refused the file for its runtime (it was changed after clo run applied it): the same words the bot wrote.
  const note = code === RUN_EXIT.refused ? staleRuntimeNote(ctx.paths) : null;
  if (note) ctx.err(note);
  return code;
}
