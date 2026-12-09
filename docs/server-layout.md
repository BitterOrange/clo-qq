# Server layout (own runtime, system Node, systemd user unit)

Status: **built and tested offline only. It has not run on a real server.** No unit was installed on Debian 12, `npm ci --omit=dev --ignore-scripts` was not run there, and every systemd behaviour below that is marked *from docs* was read in systemd's documentation or source and not tried. The offline tests use a temp HOME and stub `systemctl`, `loginctl`, `timedatectl` and `node`.

The user's decisions are in `DECISIONS.md` under 用户定的（2026-12-03，服务器版）; the choices made while building it are under 开发时定的，用户还没有确认（2026-12-03，服务器版）. The Chinese steps for the user are in `README.md` and `DEPLOYMENT.md`.

## 1. What the server version is

- Linux only (the user's target is Debian 12 with systemd). Own runtime only: no OpenClaw, no `runtime-lock/`.
- It runs on the system's own Node within `package.json` engines `>=24.22.1 <25`. This relaxes "no global Node" for the server version only; the repository (dev layout) keeps the private Node in `.runtime/node`.
- The service is a user-level unit (`systemctl --user`). Linger is needed once, `sudo loginctl enable-linger <user>`, which the user runs; the program only prints it.

## 2. Layout detection (`src/cli/layout.mjs`)

- `layoutOf(root)` is `server` if `clo-server.json` exists (only the release tool writes it; `.gitignore` keeps a stray one out of the repo), **or if `runtime-lock/` is absent**. `runtime-lock/` is tracked and never shipped, so deleting the marker or running `node src/cli/clo.mjs` directly cannot put a release into the dev layout. In test mode only, `CLO_TEST_LAYOUT=server` gives the server layout.
- In the server layout: config validation refuses any runtime but `own` (`apply`, `mode`, `start`, config writes); `startRuntime` refuses openclaw again; `clo` refuses a Node outside the range or a platform other than Linux (exit 78); the bot is spawned with `process.execPath`, never the private Node; nothing installs OpenClaw or the private Node.
- `doctor` in the server layout: `node_engines` replaces `private_node`; `lock_versions` checks Node against the range and the SDK against `versions.lock.json`, not the host packages; `forbidden_plugins` looks at the release root only; `server_runtime` fails for a runtime other than own; `release_manifest` warns on a file that differs from `MANIFEST.sha256` (except `versions.lock.json`); `claude_md_baseline` and `gitignore` are skipped (those files are not shipped).

## 3. Release (`scripts/release-server.sh`, `src/tools/release-server.mjs`)

- Linux only, GNU tar required; Windows is not supported for building. Offline: git and tar, no request.
- Only tracked files are shipped. The build refuses when `persona/` or `policy/` holds an untracked or ignored file, so a filled-in notice or a local override never leaves.
- Contents: the import closure of `src/cli/clo.mjs` and `src/bot/main.mjs` (computed at build time; the only external package is `@tencent-connect/qqbot-nodejs`, and no shipped file may import `openclaw`), `persona/`, `policy/`, `config.example.json` (its one `"runtime": "openclaw"` rewritten to `"own"`), `.env.example`, `package.json`, `package-lock.json`, `versions.lock.json`, `LICENSE`, `README.md`, `bin/clo` (from `server/bin/clo`), the generated `clo-server.json` and `MANIFEST.sha256` (`sha256sum -c` format, every file but itself).
- Never shipped: `tests/`, `docs/`, `scripts/`, `runtime-lock/`, `src/tools/`, the OpenClaw plugin entry and the OpenClaw-only channel files, `CLAUDE.md`, `DECISIONS.md`, `DEPLOYMENT.md`, `.env`, `config.json`, `.runtime/`, `captures/`, the ignored private notes folder, `node_modules/`, `dist/`.
- Output: `dist/clo-server-<commit7>[-dirty]/`, `<name>.tar.gz` (deterministic: sorted, root owner, the commit's time) and `<name>.tar.gz.sha256`. An existing target is refused.
- `package-lock.json` holds only the SDK and `ws`. The user runs `npm ci --omit=dev --ignore-scripts`; neither package needs install scripts. npm only warns on an engines mismatch; the launcher and the JS gate are the real check.

## 4. Launcher (`bin/clo`)

ASCII bash, `set -uo pipefail`, no `set -e`. Without `clo-server.json` next to it, with no `node` (or `CLO_NODE`) found, with a `node -e` that fails, or with a version outside the range it prints a Chinese message and exits **78**, never 127 or 1 (systemd would restart those). It unsets the proxy variables and `NODE_OPTIONS` as `scripts/_env.sh` does, and every `CLO_TEST_*`, `CLO_Q5_*` and `CLO_NET_GUARD_LOG` (a user manager can inherit variables from `environment.d` or `set-environment`). Then it `exec`s `src/cli/clo.mjs` on that Node. It installs nothing.

## 5. Foreground entry `clo run` (`src/cli/run.mjs`)

1. Refuses (78) outside Linux and the server layout. `--supervised-by clo-qq.service` means systemd: it is accepted only when the last component of this process's cgroup v2 path is exactly `clo-qq.service`; otherwise 78. Without the flag the record says `foreground`. `INVOCATION_ID` is not used.
2. Stop signals (SIGTERM, SIGINT, SIGHUP) are handled from the start. One before the spawn ends the run with 0 and no spawn.
3. Clock wait. A user manager cannot order on system units such as `time-sync.target` or `network-online.target` (*from docs*: systemd.special(7), systemd.unit(5)), so `clo run` asks `timedatectl show --property=NTPSynchronized --value`: `yes` goes on; `no` polls every 5 s for up to 120 s, then logs `clock_unsynced` and goes on; unreadable goes on at once. With neither systemd-timesyncd nor chrony installed it stays `no`, and every start waits the full 120 s. With chrony it reads `yes` only if chrony keeps the kernel sync flag (not checked).
4. No network wait. With no network the bot does not exit: it retries `bot.start` in-process with 5/15/30/60 s backoff and alerts `connection_failing` after 10 failures. systemd restarts are for crashes only.
5. Daily start cap: each process start takes a slot of the bot's `conn_restart:<UTC day>` counter (100 a day, shared with liveness restarts). Used up: alert `process_start_cap`, exit 79. `clo start` takes no slot. The in-process `bot.start` retry loop does not take a slot either (unchanged).
6. Under the start lock, the same preparation as `clo start`, then the bot is spawned in the foreground with the PID file written (`supervisor: 'systemd' | 'foreground'`, `runner`). The bot's env is the Gateway allowlist, so `INVOCATION_ID` and `JOURNAL_STREAM` never reach it, and its output stays in `.runtime/logs/gateway.log` (0600).
7. The first stop signal is forwarded once as SIGTERM through the child handle, never by name; later ones are ignored. `clo run` never exits before its child is reaped. Afterwards it removes the PID file if it still names that child and marks the connection down.
8. journald gets only `clo run`'s Chinese status lines and refusal messages. On an internal error only the error's class is printed, not its message. An offline test plants raw IDs in `config.json` and Key canaries in `.env` and finds none of them in `clo run`'s output on success and on each refusal path.

### Exit codes

Nothing else comes out of `clo run` (`RUN_EXIT`).

| code | meaning | restart |
|---|---|---|
| 0 | bot stopped, or a stop was asked before or during the run | no |
| 2 | bot: config | **no** |
| 3 | bot: refused (runtime, `qq_disabled`, account, lease held at start, `lease_lost`) | **no** |
| 4 | bot: terminal close (4914, 4915, or the latch) | **no** |
| 5 | bot: connection failed | yes |
| 70 | bot: fatal | yes |
| 71 | `clo run`'s own unexpected error | yes |
| 72 | child ended by a signal `clo run` did not send | yes |
| 75 | transient refusal before the spawn (process state unknown, start lock held, lease unreadable, a live untracked lease, port in use, PID record not writable, the unit state unknown) | yes |
| 78 | definitive refusal before the spawn (layout, Node, platform, config, openclaw, missing secrets, hard-cap mismatch, doctor failure, this directory's bot already running, another directory's unit running) | **no** |
| 79 | the daily process-start cap is used up | **no** |

No-restart codes: `2 3 4 78 79`. This is the unit's `RestartPreventExitStatus` (a test holds the two equal). 3 stays in on purpose: a `lease_lost` bot must never come back by itself. An explicit `systemctl --user stop` never restarts, whatever the code.

The live-untracked-lease case is transient on purpose: after a hard kill the lease stays fresh for 90 s, and with `RestartSec=30` a stale lease clears within the start limit, while a real second consumer keeps it fresh and the unit ends `failed`. Residual race: a lease that turns fresh between `clo run`'s check and the bot's own claim makes the bot exit 3, which is not restarted, so the service stays stopped.

## 6. Unit file (`clo install`)

Golden: `tests/fixtures/server/clo-qq.service`.

```
# clo-qq: generated by clo install. Run clo install again to change it; clo uninstall removes it.
[Unit]
Description=Clo QQ bot (own runtime, server layout)
StartLimitIntervalSec=600
StartLimitBurst=5

[Service]
Type=simple
WorkingDirectory=<root>
Environment=CLO_NODE=<node>
ExecStart=<root>/bin/clo run --supervised-by clo-qq.service
Restart=on-failure
RestartSec=30
RestartPreventExitStatus=2 3 4 78 79
KillMode=mixed
TimeoutStopSec=45
UMask=0077
NoNewPrivileges=yes

[Install]
WantedBy=default.target
```

- No `EnvironmentFile` and no secret: `clo run` reads `.env` itself. `<node>` is the real path of the Node that ran `clo install`; after a Node move, run `clo install` again.
- Not used: `RestartSteps`, `RestartMaxDelaySec` (systemd 254; Debian 12 has 252), and `ProtectSystem`, `PrivateTmp` and similar sandboxing (they need user namespaces in a user manager). `NoNewPrivileges`, `UMask`, `StartLimit*` in `[Unit]` and `RestartPreventExitStatus` behave as assumed in a user manager *from docs*.
- Once the start limit is hit, or after a Node upgrade outside 24.x (every start exits 78), the unit stays `failed` until `systemctl --user reset-failed clo-qq` and a start.
- `KillMode=mixed`: systemd sends SIGTERM to `clo run` only, which forwards one to the bot. Reading systemd's source (not tried on 252), once the main PID is gone the rest of the cgroup gets SIGKILL at once. So if `clo run` itself crashes or is OOM-killed, the bot is SIGKILLed with no graceful stop, possibly mid-turn; the next start's recovery handles the rows (unsettled hold, paid pause, `uncertain` sends).
- Stop budget: `TimeoutStopSec=45` exceeds the gate's `STOP_GRACE_MS` plus `ABORT_GRACE_MS` (5 s + 5 s) with a margin. This is assumed from the code, not measured.

## 7. `clo install` and `clo uninstall` (`src/cli/service.mjs`)

Both: Linux and server layout only (the dev layout points to `clo start`); refused as uid 0; refused when the shell's `XDG_CONFIG_HOME` names a directory other than `~/.config` (the user manager reads units from `~/.config/systemd/user`, which is the only place these commands and the unit guard use); refused when `XDG_RUNTIME_DIR` is unset or holds neither the manager's private socket `systemd/private` nor the session bus `bus` (`systemctl --user` tries the private socket first, so `dbus-user-session` is not needed; from systemd's source, not tried on Debian 12) (the hint says to log in as that user over SSH or with `machinectl shell <user>@`, since `su -` and `sudo -u` do not bring the user manager); neither reads `.env`; systemctl and loginctl are spawned by argv with an env allowlist; every systemctl call starts with `--user`; no `import-environment` or `set-environment`; nothing is killed by name.

Install:
- Refuses when a bot of this directory runs without `supervisor: 'systemd'` (including a manual `clo run`), when its state is unknown, when a live untracked lease or an unreadable lease is seen, when the start lock is held, when `bin/clo` is missing, when the root or Node path has a character outside `[A-Za-z0-9._/@+-]`, and when an existing `clo-qq.service` lacks the marker line (that file is left alone).
- Writes the unit only if it changed (0644, atomic), then `daemon-reload` and `enable`. `--start` adds `start`. A changed unit while the service runs prints the restart hint and restarts nothing.
- Asks `loginctl show-user <user> --property=Linger --value`; anything but `yes` (a failure included) prints the linger text: without linger the user manager and the service stop when the last login session ends and do not start at boot; enable it once with `sudo loginctl enable-linger <user>`. sudo is never run.
- Running it twice gives the same state.

Uninstall:
- No unit file: prints that nothing is installed, no systemctl call. A file without the marker, or one naming another root: refused.
- `stop`, then `is-active`; if the stop failed or the unit is still active, refuse and **keep the unit file** (removing it while the process runs would leave an orphaned unit). Then `disable`, `reset-failed`, remove the file, `daemon-reload`. It touches no other unit, sends no signal, and leaves the PID file and `.runtime/` alone.

## 8. Supervisor, `clo stop` and the cross-directory guard

- `clo stop` in the server layout, when the record says `systemd` and the process runs, or the unit is installed and not `inactive`/`failed`: prints `由 systemd 用户服务管理，用 systemctl --user stop clo-qq 停止。没有动任何进程。` and returns 1, with no signal and no stop request. A hard kill would look like a crash to systemd and be restarted; a stop request makes the bot exit 0, which systemd treats as success, so the unit would come back at the next boot. Messages that say "先 clo stop" name `systemctl --user stop clo-qq` instead when systemd owns the bot. `clo status` shows `由 systemd 管理`.
- The PID file, start lock and consumer lease live under each directory's `.runtime/`, so they see only bots of that directory. Therefore `clo start`, `clo run` and `clo install` refuse while the installed unit names another root and is active, activating, reloading, deactivating or unknown. `clo start`, and a manual `clo run` (without the unit's flag), also refuse while the unit of this same root is active, activating, reloading, deactivating or unknown (the service owns the bot; during its clock wait or restart delay no bot is recorded yet, and a manual bot then would make the service's own `clo run` fail for good with 78).

- Unit lifetime warning (`classifyCgroup` in `src/cli/platform.mjs`, `scopeWarning` in `src/cli/lifecycle.mjs`): after `clo start` the child's own `/proc/<pid>/cgroup` is read, and `clo status` reads it for a running recorded PID. Only pure cgroup v2 (one `0::/` line) is read; v1, hybrid, an unreadable file and other platforms print nothing. Flagged: `app-*.scope` or `app-*.service` below `app.slice` of `user@<uid>.service` (a desktop app or launcher; systemd ends the whole unit when that app quits or restarts, seen once on a test machine), and `session-*.scope` directly below `user-<uid>.slice` (ended at logout only with logind's `KillUserProcesses=yes`, which is not read, so the text is conditional). Not flagged: `clo-qq*` scopes and services, any other service, scopes such as `run-*.scope` or a terminal's `vte-spawn-*.scope`, and the root of a cgroup namespace. The message names the kind and a literal prefix and suffix (`app-….scope`) only: the path holds the uid and the app's ID. The remedy is printed, never run: `clo stop`, then `systemd-run --user --scope --unit=clo-qq-manual bin/clo start` (dev: `bash scripts/clo.sh start`) or the user service. Both put the bot in the user manager, which without linger stops at the last logout: for an app unit that is no worse than now, but with logind's default `KillUserProcesses=no` a process left in a login session survives logout, so the session text makes linger (`loginctl enable-linger <用户>` with root rights, run by the user) a precondition of the remedy. Test mode reads a test `/proc` or `CLO_TEST_CGROUP_FILE`, never the real cgroup. Never a refusal.

## 9. One installed root, and upgrades

The ledger, dedupe, budget counters, consumer lease and the 4914/4915 latch are **per directory** (`.runtime/`). A new release in a new directory with a fresh `.runtime/` would reset the daily budget and dedupe and lose the latch, so systemd would reconnect after a terminal close. The unit guard is what keeps a fresh directory from connecting while the installed one is the service; copying `.runtime/` is mandatory on upgrade.

- `clo install` from another root refuses while the unit runs; when it is inactive or failed it refuses unless `--move` is given, and `--move` refuses unless this root has `.runtime/clo/clo.db`, `.env` and `config.json`. `--move` also reads the old root's PID file and start lock (the old directory may run a bot started by `clo start` while the unit was stopped) and refuses while that bot runs, its state is unknown or a start is under way there, naming `cd <old root> && bin/clo stop`.
- Upgrade order: `systemctl --user stop clo-qq`; unpack the new release; `cp -a` `.runtime/`, `.env` and `config.json` from the old root; `bin/clo apply`; `bin/clo doctor`; `bin/clo install --move [--start]` from the new root.
- `clo uninstall` from another root refuses.
- A release directory started by hand with `clo start` while no unit is installed is not guarded, the same as the dev layout.

## 10. Not verified

- From docs or source, not tried on Debian 12 (systemd 252): user units cannot order on `time-sync.target` or `network-online.target`; `RestartPreventExitStatus`, `StartLimit*` in `[Unit]`, `KillMode=mixed`, `NoNewPrivileges` and `UMask` in a user manager; `timedatectl` with chrony; `loginctl show-user` without sudo.
- `npm ci --omit=dev --ignore-scripts` on the server. The `node:sqlite` ExperimentalWarning the bot child may print to `gateway.log`. The bot child's PATH becomes the Node's directory (for example `/usr/bin`).
- The residual lease race above, and the stop budget.
