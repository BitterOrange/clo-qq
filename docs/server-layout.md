# Server layout (own runtime, system Node, systemd user unit)

Status: **built and tested offline only, plus one container trial (2026-12-09, below in §10). It has not run on a real server.** The release pipeline and the installer (§3a) are offline-tested too; no release has been published. No unit was installed on a real Debian 12 host, `npm ci --omit=dev --ignore-scripts` ran only in a Debian 12 container, and every systemd behaviour below that is marked *from docs* was read in systemd's documentation or source and not tried. The offline tests use a temp HOME and stub `systemctl`, `loginctl`, `timedatectl` and `node`.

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
- `--version <tag>` (pattern `^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc[1-9][0-9]*)?$`, exported as `VERSION_RE`: `vMAJOR.MINOR.PATCH` for a final release, the same with `-rcN`, N a positive integer without a dot, for a pre-release, no leading zeros, and nothing else — `v1.0.0-rc.1`, `v1.0.0-beta` and `v1.0` are refused; `isPrerelease` tells the two apart): the directory is `clo-server-<tag>`, `clo-server.json` gains `"version"` (before `commit`), and a tree with uncommitted changes to tracked files is refused, so a named release is always a commit. Without it nothing changes. Nothing reads `version` at run time: `layoutOf` only tests that the marker exists, and `clo move` reads `commit`.
- `--assets <owner/name>` writes the GitHub release assets (§3a) instead of `<name>.tar.gz`. The tarball bytes are the same with and without it. Neither option makes a request or uploads anything.
- `package-lock.json` holds only the SDK and `ws`. The user runs `npm ci --omit=dev --ignore-scripts`; neither package needs install scripts. npm only warns on an engines mismatch; the launcher and the JS gate are the real check.

## 3a. Release pipeline and installer (`.github/workflows/release.yml`, `server/install.sh`)

The user's decisions are in `DECISIONS.md` under 用户定的（2026-12-11，服务器版发布到 GitHub Release） and 用户定的（2026-12-11，版本标签和预发布）; the choices below are under 开发时定的，用户还没有确认（2026-12-11，发布流程和安装脚本）. **No release has been published, the workflow has not run on GitHub Actions, and no tag has been pushed** (§10).

### Assets

`release-server --assets <owner/name>` writes, into `--out`, files whose names do not change between releases, so `https://github.com/<owner>/<name>/releases/latest/download/<asset>` gives the latest final release. A pre-release (`-rcN`) is never GitHub's latest: its assets are only under `.../releases/download/<tag>/<asset>`, and while no final release exists the latest URL returns 404 (GitHub's documented behaviour; not observed on a real release):

| File | What it is |
|---|---|
| `clo-server.tar.gz` | The tarball of §3. Its one top-level directory is still `clo-server-<tag>` (or `clo-server-<commit7>[-dirty]` without `--version`) |
| `clo-server.tar.gz.sha256` | One line, `<sha256>  clo-server.tar.gz`, so `sha256sum -c` works next to the tarball |
| `clo-server-install.sh` | `server/install.sh` with its one `CLO_REPO_DEFAULT=''` line replaced by `CLO_REPO_DEFAULT='<owner/name>'` and, with `--version`, its one `CLO_VERSION_DEFAULT=''` line replaced by `CLO_VERSION_DEFAULT='<tag>'` (left empty without `--version`). Each line must occur exactly once, and `<owner/name>` must match `^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9._-]+$`. The installer is tracked, is not inside the tarball (`server/` is never shipped), and has no checksum of its own |
| `release-notes.md` | Only with `--version`. Chinese: version, commit, the tarball's sha256, the status paragraph, the install commands (one per block) and which version the installer installs. For a final release the download command uses `releases/latest/download`; for a pre-release it uses `releases/download/<tag>` and the notes say that the release is a pre-release and that the latest URL does not serve it. It is the release body, not an uploaded asset |

### Workflow

- Triggers: a push of a tag matching one of the filter patterns `v[0-9]+.[0-9]+.[0-9]+` and `v[0-9]+.[0-9]+.[0-9]+-rc[0-9]+` (GitHub's filter syntax, not regular expressions); a push to the working branch `claude/elegant-ptolemy-hofhze`; a pull request touching the release inputs (the `paths` list in the file); `workflow_dispatch`. Only a tag push publishes.
- Shell: `defaults.run.shell: bash`, so GitHub runs each script with `bash --noprofile --norc -eo pipefail`; every multi-line script starts with `set -u`. The `.sh` files they call set `-euo pipefail` themselves.
- Job `build` (`contents: read`): reads `github.ref` through `env`, and for a tag ref checks it against the version pattern (the filter is looser: it lets `v01.2.3` or `v1.2.3-rc0` through; they stop here); `scripts/setup.sh --runtime`; **for a tag only**, the offline tests of the own runtime (`tests/e2e-own tests/seam tests/unit`, then `tests/e2e-own` again with `--provider anthropic`, unsharded); `scripts/release-server.sh --assets <repository> [--version <tag>]`; `sha256sum -c`; the smoke test. Its outputs are the version and the sha256 of the tarball and of the installer.
- Job `publish` (`needs: build`, the only job with `contents: write`, runs only when `github.event_name == 'push'` and the ref starts with `refs/tags/v`): checks the version again and that the two sha256 values it was handed are 64 hex digits, builds the assets again from the same commit, and stops unless the tarball and the installer have the sha256 the build job reported. No artifact passes between the jobs; this relies on the build being deterministic. Then `gh release view` — an existing release for the tag fails the run, and assets are never replaced — and `gh release create <tag> --verify-tag [--prerelease] --title "clo-server <tag>" --notes-file release-notes.md` with the three assets.
- No secret but the run's own token (`GH_TOKEN: github.token`, in the last step only). The only action is `actions/checkout` at the same full commit SHA as `tests.yml`, with `persist-credentials: false`. No event text is written into a `run:` script; it arrives through `env:`.
- A tag with the `-rcN` suffix is published with `--prerelease`, so it is a GitHub pre-release and not what the latest URL serves; a tag without the suffix is a normal release. The script decides on the suffix of the version it has already checked against the full pattern. The notes carry the status (not run on a real server, CI is offline) for both kinds. The first tag is to be `v1.0.0-rc1`, pushed by the repository owner; until a final release exists, `releases/latest/download` returns 404. The command for a final release passes no `--latest` flag: which final release is the latest one when several exist (a `v1.0.1` published after `v2.0.0`) is left to GitHub's default and has not been tried.
- The publish job does not check which branch the tag's commit is on.

### Installer (`server/install.sh`, asset `clo-server-install.sh`)

```text
bash clo-server-install.sh [--version vX.Y.Z[-rcN] | --latest] [--dir <parent>] [--repo <owner/name>]
bash clo-server-install.sh --file <tarball> [--sha256-file <file>] [--dir <parent>]
... --verify-only
```

- Bash, `set -euo pipefail`, `umask 077`. Run by `sh` instead (dash on Debian) it prints one line, `请用 bash 运行：bash clo-server-install.sh`, and exits 2 before anything else. Needs `tar`, `sha256sum`, `find`, `sed`, `mktemp`, `chmod`, and `curl` for a download. No `wget` fallback. Messages are Chinese (UTF-8).
- Without `--file` it downloads `clo-server.tar.gz` and `clo-server.tar.gz.sha256` with `curl -q`, https only (redirects included). Which release: with `--version <tag>`, `https://github.com/<repo>/releases/download/<tag>/`; with `--latest`, `.../releases/latest/download/` (the latest final release); with neither, the version written into the script (`CLO_VERSION_DEFAULT`), through the same `.../releases/download/<tag>/` address, so the installer of a release installs that release and a tarball of another version is refused from its listing; a script with no version written in (the tracked file, or assets built without `--version`) takes the latest URL. A written-in version that does not match the pattern is exit 2. It prints which of these it took. `<repo>` is `--repo`, else the stamped `CLO_REPO_DEFAULT`; the tracked file has none, so a download from it needs `--repo`. The two downloads are separate requests: a release published between them gives a checksum mismatch (exit 4; run it again).
- With `--file` no request is made before npm. The checksum file is `<tarball>.sha256` unless `--sha256-file` names another; without one nothing is installed.
- It drops the proxy variables and `NODE_OPTIONS` that `bin/clo` drops, so curl and npm connect directly. The list does not include the lowercase `npm_config_proxy` / `npm_config_https_proxy`.
- Order of work, and of the checks:
  1. Arguments (exit 2). `--version` must match the version pattern; `--file` excludes `--version` and `--latest`; `--latest` excludes `--version`; `--sha256-file` needs `--file`.
  2. Not root (`id -u`), exit 1.
  3. The tools above, exit 1.
  4. Unless `--verify-only`: Node (`CLO_NODE`, else `node` on PATH) reports a version within `>=24.22.1 <25`, and npm exists (next to that Node first, else on PATH). A relative `CLO_NODE` is made absolute here, because npm runs after a `cd` into the release directory. Exit 1. This is before any download.
  5. Unless `--verify-only`: `--dir` (default `.`) exists, is writable, and its resolved path holds only `[A-Za-z0-9._@+/-]`; when the version is known (`--version` or the written-in one), `<dir>/clo-server-<tag>` does not exist. Exit 1.
  6. Download (exit 3), or the files exist.
  7. The checksum file is one line `<64 hex>  <name>`; `<name>` is `clo-server.tar.gz` for a download and the tarball's own file name with `--file` (not compared when `--sha256-file` names the checksum file, for a tarball renamed after the download); and the tarball's sha256 equals it. Exit 4.
  8. The listing, before anything is unpacked: only plain files and directories (a symlink or other member type is refused); every member name within `[A-Za-z0-9._@+/-]`; no absolute path, `..`, `.` or doubled slash; exactly one top-level name, matching `clo-server-*`, and equal to `clo-server-<tag>` when `--version` was given. Exit 4.
  9. Unless `--verify-only`: `<dir>/<top>` does not exist. Exit 1.
  10. Unpacked in a work folder (inside `--dir`, or under the temp directory with `--verify-only`; removed on exit): `MANIFEST.sha256`, `clo-server.json` and `bin/clo` exist; the manifest lists exactly the files present (plus itself); the only directories are the ones those files sit in (an empty or extra directory is refused); `sha256sum -c` passes. Exit 4. `--verify-only` stops here with 0. After unpacking, and again before the work folder is removed, the owner is given read, write and search rights on everything in it (`chmod -R u+rwX`), so a tarball that stores a directory without owner write can still be removed, and a refusal still exits 4 with nothing left.
  11. `mv` into `<dir>/<top>`.
  12. `npm ci --omit=dev --ignore-scripts` in it. Exit 5 on failure; the directory stays, verified, and npm can be run again.
  13. It prints the remaining steps (`.env`, `config.json`, `bin/clo apply`, `doctor`, `install`, linger, or `bin/clo move import`).
- Exit codes: `0` done, or every check passed with `--verify-only`; `1` refused before anything was unpacked into `--dir`; `2` usage; `3` a download failed; `4` a check failed, nothing left in `--dir`; `5` `npm ci` failed, directory in place.
- It never runs as root, never runs sudo, changes no system setting, does not install Node, does not create `.env` or `config.json`, does not read, print or write a key, does not start the bot and does not install the unit. It never touches an existing release directory: an upgrade is a new directory plus `clo move` (§9, §9a). Nothing updates by itself.
- **What the checks show.** The `.sha256` file is in the same release as the tarball and the manifest is inside the tarball. A pass shows the download is intact and complete; it does not show who built it. A tarball forged together with its own checksum file passes (a test shows this). There is no signature and no build attestation; trust in a release is trust in the GitHub repository and its workflow.

### Smoke test (`tests/smoke/server-release-smoke.sh <assets dir>`)

Run by the `build` job on every trigger. It starts `debian:12` (by tag, not by digest) with `docker run`, as the runner's uid (uid 1000 when the host user is root), with the assets and the private Node of `scripts/setup.sh` mounted read-only and that Node first on PATH. `--no-container` runs the same steps on the host; `--node-dir` names another Node.

- A pass shows, on Debian 12 userland as a normal user with only the three assets: `sha256sum -c` works next to the assets; `--verify-only` leaves nothing behind; a wrong checksum exits 4 and leaves nothing; `--file` verifies, unpacks and runs `npm ci` from the npm registry (the SDK and `ws` are there); no `.env` or `config.json` was created; `MANIFEST.sha256` still passes after `npm ci`; a second install into the same folder exits 1; on a copy of the dry-run template, with no `.env` and no key, `bin/clo apply`, `bin/clo doctor --json` (ok, layout `server`, runtime `own`, no failed error check, and `config_valid`, `server_runtime`, `node_engines`, `lock_versions`, `release_manifest` passing) and `bin/clo status` work. `doctor` exits 0 with failed checks too, so the JSON report is read.
- It does not show: the installer's download mode against a real release; Debian's own Node package or a Node the user installed; a systemd user service (`clo install`, `clo run` under systemd, linger, start at boot); any connection to QQ or to a model; live mode; a real server. It is not real QQ acceptance.

## 4. Launcher (`bin/clo`)

ASCII bash, `set -uo pipefail`, no `set -e`. Without `clo-server.json` next to it, with no `node` (or `CLO_NODE`) found, with a `node -e` that fails, or with a version outside the range it prints a Chinese message and exits **78**, never 127 or 1 (systemd would restart those). It unsets the proxy variables and `NODE_OPTIONS` as `scripts/_env.sh` does, and every `CLO_TEST_*`, `CLO_Q5_*` and `CLO_NET_GUARD_LOG` (a user manager can inherit variables from `environment.d` or `set-environment`). Then it `exec`s `src/cli/clo.mjs` on that Node. It installs nothing.

## 5. Foreground entry `clo run` (`src/cli/run.mjs`)

1. Refuses (78) outside Linux and the server layout. `--supervised-by clo-qq.service` means systemd: it is accepted only when the last component of this process's cgroup v2 path is exactly `clo-qq.service`; otherwise 78. Without the flag the record says `foreground`. `INVOCATION_ID` is not used.
2. Stop signals (SIGTERM, SIGINT, SIGHUP) are handled from the start. One before the spawn ends the run with 0 and no spawn.
2a. Before the clock wait, the refusals that waiting cannot change: the moved-out lock (78) and the service guard of §8 (78, or 75 when the unit state cannot be read). Both are checked again under the start lock. Without this a manual `clo run` beside the running service, or in a moved-out directory, waited up to 120 s for the clock before refusing (seen in the container trial).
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

- `clo stop` in the server layout, when the record says `systemd` and the process runs, or the unit is installed and not `inactive`/`failed`: prints `由 systemd 用户服务管理，用 systemctl --user stop clo-qq 停止。没有动任何进程。` and returns 1, with no signal and no stop request. A hard kill would look like a crash to systemd and be restarted; a stop request makes the bot exit 0, which systemd treats as success, so the unit would come back at the next boot. Messages that say "先 clo stop" name `systemctl --user stop clo-qq` instead when systemd owns the bot. `clo status` shows `由 systemd 管理`. The other way round, messages that name the start command (`clo ack terminal`, the `heartbeat` item of `clo mode live` under own) use `startHint` in `service.mjs`: `clo start` in the dev layout; in the server layout `systemctl --user start clo-qq` when this directory's unit file is installed, `bin/clo install --move --start 或手动 bin/clo run` when the installed unit names another directory (plain `install` is refused there), else `bin/clo install --start 或手动 bin/clo run`. It reads the unit file only, never systemctl.
- The PID file, start lock and consumer lease live under each directory's `.runtime/`, so they see only bots of that directory. Therefore `clo start`, `clo run` and `clo install` refuse while the installed unit names another root and is active, activating, reloading, deactivating or unknown. `clo start`, and a manual `clo run` (without the unit's flag), also refuse while the unit of this same root is active, activating, reloading, deactivating or unknown (the service owns the bot; during its clock wait or restart delay no bot is recorded yet, and a manual bot then would make the service's own `clo run` fail for good with 78).

- Unit lifetime warning (`classifyCgroup` in `src/cli/platform.mjs`, `scopeWarning` in `src/cli/lifecycle.mjs`): after `clo start` the child's own `/proc/<pid>/cgroup` is read, and `clo status` reads it for a running recorded PID. Only pure cgroup v2 (one `0::/` line) is read; v1, hybrid, an unreadable file and other platforms print nothing. Flagged: `app-*.scope` or `app-*.service` below `app.slice` of `user@<uid>.service` (a desktop app or launcher; systemd ends the whole unit when that app quits or restarts, seen once on a test machine), and `session-*.scope` directly below `user-<uid>.slice` (ended at logout only with logind's `KillUserProcesses=yes`, which is not read, so the text is conditional). Not flagged: `clo-qq*` scopes and services, any other service, scopes such as `run-*.scope` or a terminal's `vte-spawn-*.scope`, and the root of a cgroup namespace. The message names the kind and a literal prefix and suffix (`app-….scope`) only: the path holds the uid and the app's ID. The remedy is printed, never run: `clo stop`, then `systemd-run --user --scope --unit=clo-qq-manual bin/clo start` (dev: `bash scripts/clo.sh start`) or the user service. Both put the bot in the user manager, which without linger stops at the last logout: for an app unit that is no worse than now, but with logind's default `KillUserProcesses=no` a process left in a login session survives logout, so the session text makes linger (`loginctl enable-linger <用户>` with root rights, run by the user) a precondition of the remedy. Test mode reads a test `/proc` or `CLO_TEST_CGROUP_FILE`, never the real cgroup. Never a refusal.

## 9. One installed root, and upgrades

The ledger, dedupe, budget counters, consumer lease and the 4914/4915 latch are **per directory** (`.runtime/`). A new release in a new directory with a fresh `.runtime/` would reset the daily budget and dedupe and lose the latch, so systemd would reconnect after a terminal close. The unit guard is what keeps a fresh directory from connecting while the installed one is the service; carrying the state over is mandatory on upgrade, with `clo move` (§9a) or, still accepted, by copying `.runtime/`.

- `clo install` from another root refuses while the unit runs; when it is inactive or failed it refuses unless `--move` is given, and `--move` refuses unless this root has `.runtime/clo/clo.db`, `.env` and `config.json`. `--move` also reads the old root's PID file and start lock (the old directory may run a bot started by `clo start` while the unit was stopped) and refuses while that bot runs, its state is unknown or a start is under way there, naming `cd <old root> && bin/clo stop`.
- Upgrade order (§9a): `systemctl --user stop clo-qq`; in the old root `bin/clo mode dry-run` (export refuses otherwise), then `bin/clo move export --out <bundle>`; unpack the new release; in the new root `bin/clo move import <bundle>`; fill `.env` (the user, by hand); `bin/clo doctor`; `bin/clo install --move --start`; `bin/clo status`; give the group notices again, `clo ack d3`, `clo ack identity` once READY is seen; `clo mode live`. The bot starts in dry-run, so `--start` here connects without replying.
- Still accepted: `cp -a` of `.runtime/`, `.env` and `config.json` from the old root, then `bin/clo apply`, `bin/clo doctor`, `bin/clo install --move [--start]`. It does not lock the old root, so that root can still `clo start` while the unit is stopped; `install --move` prints a hint saying so when the old root has no moved-out lock.
- `clo uninstall` from another root refuses.
- A release directory started by hand with `clo start` while no unit is installed is not guarded, the same as the dev layout.

## 9a. Moving from a dev checkout or an older root (`clo move`, `src/cli/move.mjs`)

Built and tested offline only (`tests/unit/cli-move.test.mjs`, `move-bundle.test.mjs`, `move-release-e2e.test.mjs`), plus one container trial (§10); not run on a real server. The choices below were made during development and are not confirmed by the user: `DECISIONS.md`, 开发时定的，用户还没有确认（2026-12-09，`clo move`）. The user's steps are in `README.md` (从开发机搬到服务器).

**What a bundle carries.** A directory with `clo.db`, `config.json`, `models.json` (the model-lock keys of `versions.lock.json`), `move.json` (format, kind `clo-move`, bundle id, time, source layout and runtime, file hashes, `carried.terminalClose`) and `SHA256SUMS`. Never `.env`, logs, `clo.db.v1.bak`, the Q0 salt and DM target, OpenClaw state or any other file under `.runtime/`. Export prints those leftovers by name, and both sides print that each copy is deleted by the user, by hand, once the move has worked (there is no `purge-source`).

- `clo.db` is taken whole with `VACUUM INTO`, because every state row is keyed by HMAC with `meta.hmac_salt`; a new salt would orphan dedupe, quotas and the ledger. The copy is then sanitized: `journal_mode=DELETE`, `secure_delete=ON`, the transient control rows removed (`bot_consumer`, `heartbeat_at`, `bot_stop_request`, `connected`, `last_ready_at`, `ready_username`, `last_event_at`, `conn_down_since`, `conn_down_alerted`, `gateway_key`, `search_key`, `discovery_until`, `moved_out`, `moved_in`), discovery rows removed, `VACUUM` and `integrity_check`. A 4914/4915 latch held only in the root file is folded into the db row, so it survives. Sends in flight, unsettled rows and pauses are kept: they are money and state, and the target's first start recovers them as a crash would (`uncertain`, never resent).
- `config.json` is rewritten to `mode: dry-run` and `runtime: own`. On import every group's `noticeGiven`, `acks.d3` and `acks.identityConfirmedAppId` are cleared: the server is a new machine sending the messages, and a dev checkout may have used the openclaw runtime, whose recipients differ. Hard-cap declarations stay bound to the Key fingerprint, so the same Key in the new `.env` still matches and another Key does not.
- Bundle files are 0600 in a 0700 directory (on Windows no mode is claimed). Export warns when `--out` is under a cloud-synced folder or a UNC path, and prints how to check the copy with `clo move verify`.

**The moved-out lock.** Export writes it in three copies before writing anything else: the db row `control.moved_out`, the root file `clo-moved-out.json` (git-ignored, never shipped in a release), then a `movedOut` field in `config.json` (stripped from the bundle's config and again on import). Any one copy locks; a copy that cannot be read, or a `movedOut` field of the wrong shape, locks too. A `config.json` that is not JSON is not read as a lock (no start runs with one). The first two copies are git-ignored, disposable state: one cleanup such as `git clean -fdX`, or deleting `.runtime/` together with the root file, removes both (seen in the container trial, where doctor then reported no lock). The `config.json` copy was added for that case; it is git-ignored too, so the lock lasts only while at least one of the three files survives. Removing all three (for example `git clean -fdX` without keeping `config.json`) unlocks the directory, and a new `config.json` with the same `.env` would connect the same AppID. The safe cleanup of an old checkout is to delete it whole, or at least its `.env` first; export's output says so, and that deleting `clo.db` alone weakens the lock. It is checked by `clo start`, `clo run` (exit 78, definitive, before the clock wait), `clo install` (its own wording: no unit is installed), `clo mode live` (its own wording), `clo doctor` (`moved_out`), the bot itself before account and lease (exit 3, `moved_out`), the openclaw plugin before connecting, and the Q0 tools before reading `.env`. `clo stop`, `status`, `uninstall`, dry-run commands and `move show|cancel` still work. `clo status` shows the lock (`迁出：…`, with the cancel command), says when the three copies disagree or one cannot be read, and names the last copy when only one is left; in an imported root it shows `迁入：从迁移包 <id> 导入（<time>）` (the cleared acks already show in the identity, D3 and notice lines). If the snapshot fails after the lock is written, the output directory is removed and the lock stays; the message names `clo move cancel <id> --confirm --bundle-gone`.

**Export refuses** without `--out`, when `--out` exists, when `--out` is inside this root, its repository root or `.runtime/`, when the mode is not dry-run (in `config.json` or in the effective config: `先 clo mode dry-run`), when there is no `clo.db`, when the directory is already locked, while a bot of this directory runs, its state is unknown, a start is under way, a fresh lease or heartbeat is seen (`LEASE_STALE_MS`), or (server layout) systemd owns the bot. It runs in both layouts.

**Import** runs only in a fresh server release (no `clo.db` or its `-wal`/`-shm`/`-journal` files, `config.json` or `clo-moved-out.json` there; `.env` is not checked, since import never reads it and the user may write it before or after) and refuses while the unit names another root and is active, while a bot of this root runs or its state is unknown, and when `HOME` is not set (the registry below needs it). It checks every hash against `move.json` and `SHA256SUMS`, refuses a voided bundle, a bundle older than 24 hours or dated in the future without `--stale-ok`, a db that fails `integrity_check`, lacks the salt, has a newer schema than this release, or still holds transient rows. It then stages the files under `.runtime/clo/import-<id>.tmp/`, re-hashes them, validates the rewritten config, and only then places them.

**A bundle is consumed once.** Before any state lands, import writes a mark in the bundle (`move.imported.json`) and an entry in the per-user registry `$HOME/.local/state/clo-qq/moves/<id>.json` (HOME is required). Once the import has placed everything (config written, `apply` done), both records are rewritten with `done: true`. A second import of the same bundle into another root is refused. `--again-from <root>` lets an import that did not finish be redone, only when neither record says done, and only when it names the first root and that root is gone or is this one. A finished import is never redone, even with its root deleted: that root may have run, so its ledger, dedupe and latch are newer than the bundle; the way on is a fresh export from the root in use. If the done records cannot be written, import says so and asks for every copy of the bundle to be deleted. A copy of the bundle on another host cannot be tracked: that is on the user.

**Recovery preview.** Import runs `recoverOnStart()` inside a transaction it rolls back, and prints the counts (sends that will become `uncertain`, unsettled rows, `crash_unsettled`, a terminal close). The real recovery happens at the bot's first start. A carried terminal close means `clo ack terminal` before the service can start, and the import output does not suggest `--start` then.

**Cancel** (`clo move cancel <id> --confirm (--bundle <dir> | --bundle-gone) [--stale-ok]`) removes the lock (row, file, then the `config.json` field) and lets this root connect again. `--bundle` names a copy of the bundle and writes `move.voided.json` into it so that copy cannot be imported later; `--bundle-gone` is for a bundle that was never written (a failed export) or whose every copy is deleted and was imported nowhere. One of the two is required. Cancel refuses without a lock, when a copy cannot be read, on a wrong id, without `--confirm`, when the lock is older than 24 hours (or its time cannot be read) without `--stale-ok`, when an import recorded on this machine (same `HOME`) or in the bundle copy named by `--bundle` is done (whether or not its root still exists: its state is newer), and when such a recorded import did not finish but its root still exists. **It cannot see an import made on another host**: in the normal dev-to-server move the import's records are on the server, so cancel on the dev host finds nothing and succeeds (seen in the container trial). Before cancelling, the user must check on the server that the bundle was not imported there, or that the imported root has been stopped and deleted; the confirm and success texts say this. `clo move show` prints the locks of this directory (and says when the three copies disagree); `clo move verify <dir>` checks a bundle's hashes, says whether it was imported and whether that import finished, and touches nothing.

## 10. Not verified

- The release pipeline (§3a): the workflow has never run on GitHub Actions, no tag has been pushed and no release exists. Unverified there: `gh release create --verify-tag` with the run token, the rebuild in `publish` matching the `build` job's sha256 on a second runner, the pull of `debian:12` on the runner, that a tag push is not held back by the `pull_request` paths filter, that the two tag filter patterns match `v1.0.0` and `v1.0.0-rc1` as GitHub reads them, that `--prerelease` keeps an `-rcN` release out of `releases/latest`, and that the latest URL returns 404 while only pre-releases exist. The installer's download mode has only met a stub `curl` in the offline tests, never a real release.
- What did run for §3a, in the development container only (2026-12-11, once each): a versioned build with assets in a scratch clone; the installer in `--file` mode as an unprivileged user with the private Node 24.22.2 and a real `npm ci`; the smoke steps with `--no-container`; the smoke steps inside a Debian 12 container started by a hand-written `docker run` (image from a registry mirror, host network, that environment's npm proxy and CA added). The smoke script's own `docker run` stopped at `npm ci` there, on that environment's TLS interception, so the exact command the workflow uses has not passed end to end.
- From docs or source, not tried on Debian 12 (systemd 252): user units cannot order on `time-sync.target` or `network-online.target`; `RestartPreventExitStatus`, `StartLimit*` in `[Unit]`, `KillMode=mixed`, `NoNewPrivileges` and `UMask` in a user manager; `timedatectl` with chrony; `loginctl show-user` without sudo.
- `npm ci --omit=dev --ignore-scripts` on the server. The `node:sqlite` ExperimentalWarning the bot child may print to `gateway.log`. The bot child's PATH becomes the Node's directory (for example `/usr/bin`).
- The residual lease race above, and the stop budget.
- `clo move` on a real server and a real dev checkout: export, carrying the bundle between machines, import, then the first start's recovery. The offline tests (one builds a release and imports a dev bundle into it) and one container trial have run.
- Container trial (2026-12-09, once): a Debian 12 container with Node 24.24.0; in a release, `npm ci --omit=dev --ignore-scripts` succeeded, and `clo move export`, `move import`, `apply`, `doctor`, `status` and a manual `clo run` worked; `clo install` succeeded in a Debian container running systemd, on a host with cgroup v1 in hybrid mode. So a real Debian 12 host with the unified cgroup v2 hierarchy, a user manager kept by linger, and start at boot are still unverified.
- `bin/clo stop` against a manual `clo run` (record `supervisor: 'foreground'`), seen in the container trial: `clo stop` ends the recorded bot the way it ends a `clo start` bot, by SIGKILL to its process group after matching PID and start time. `clo run` sees a signal it did not send and exits 72 (no systemd is involved, so nothing restarts it); the bot gets no graceful stop, and the next start's recovery handles the rows as after any hard kill. Not changed: a graceful path would have to signal `clo run` (the record keeps only its PID, not a start time, so it cannot be verified as `clo stop` requires) or ask the bot through the stop request and wait, which changes `clo stop`'s timing and is untested with `clo run`. Stop a manual `clo run` with Ctrl-C in its terminal (the bot is in its own process group, so only `clo run` gets SIGINT and forwards one SIGTERM; exit 0) or SIGTERM to `clo run`.
- A copy of a bundle kept on another host, or a registry under another user's HOME, is not seen; the one-consumer rule then rests on the user. In particular `clo move cancel` on the dev host cannot tell that the bundle was imported on the server, and succeeds (seen in the container trial); only the user's check of the server prevents a second consumer.
- The moved-out lock lives only in git-ignored files (`clo-moved-out.json`, `.runtime/clo/clo.db`, `config.json`). A cleanup that removes all three (for example `git clean -fdX` without keeping `config.json`) unlocks the old directory, and nothing checks for that. Removing the first two with `git clean -fdX` was seen in the container trial; the `config.json` copy that survives it was added afterwards and is tested offline only.
