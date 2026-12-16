# Server layout 2: program, configuration and state apart (design)

Status: **partly implemented, offline-tested only; nothing of this layout has run on a real server.** Implemented so
far (2026-12-16): section 2 (the paths, layout detection, the "not current" refusal), section 6, section 7 (the unit
text and its comparisons), section 3 (the launcher, the installer's two forms and the smoke test of the release
workflow), `clo upgrade` as the switch of sections 4 and 5, with what section 9 lists removed, and `clo move` in
this layout (section 8). The other documents (`README.md`, `docs/server-layout.md`, `CLAUDE.md`, `DECISIONS.md`)
still describe layout 1.
Details `clo move` settled, none of them the owner's decisions: an import record (the registry and the bundle's own
mark) names the runtime folder `~/.local/state/clo-qq/runtime` as the place of an xdg import, and also the
`config.json` it wrote; that place counts as still there while either exists (an install left with a `config.json`
could start on an empty database), so `--again-from` takes the runtime folder and the old directory's
`clo move cancel` waits for both to be gone; the export refuses an `--out` inside the program base, the
configuration directory or the state directory; an import that did not finish says to delete the runtime folder and
`config.json`, not a release directory. One check was made by hand and is not a committed test: a bundle exported by
the real `v1.0.0-rc2` tarball's own `bin/clo move export` (offline, fake keys) was imported by this code into an
xdg install built by the test helper.
Details `clo upgrade` settled, none of them the owner's decisions: the journal also records what `previous` pointed
to, the database format before the switch and whether the mode was already written down, so that `--abort` can put
each back; an `--abort` after the mode was written down (a run stopped inside or after the flip) flips back and then
has the release that is current again finish the same guarded way as step 10 (the journal stays `switched` with an
`undo` mark until that finish ends it as `aborted`; if it does not reach READY, `--continue` finishes it); a failure
between the stop and the first write to the configuration puts everything back and restarts the service at once
(exit 1, or 24 when the restart fails); `config.json`, `effective.json` and `versions.lock.json` are compared with
what they were at the start, before the stop and again under the start lock, and a difference stops the run; the
installer's lines are shown with the home directory written as `~`; `upgrade finish` is accepted only with the
token of the per-user lock a running `clo upgrade` holds. Details the installer settled, not the owner's decisions: `--verify-only` works in either form
and applies none of an install's refusals (it creates nothing; `clo upgrade --check` runs it on an installed
system); the base and `releases/` are made before the download, because the work directory is inside `releases/`,
and are removed again (`rmdir`) when the run stops before a release is in place; a `clo-base.json` that is already
there with other content, or a file where one of the four directories goes, is refused before anything is unpacked.
Three details the implementation settled, none of them the owner's decisions: a `clo-base.json` that exists and does
not read as this layout's is refused, not treated as the plain layout; until the first `clo apply` has created
`~/.config/clo-qq/versions.lock.json`, a reader sees the release's file and a writer starts from it; `clo install`
refuses `XDG_DATA_HOME` and `XDG_STATE_HOME` set elsewhere only in the xdg layout (the plain layout keeps its one
`XDG_CONFIG_HOME` refusal). Written 2026-12-15 after the first real upgrade
round (`DECISIONS.md`, `clo upgrade` 第一次在真实服务器上运行). The owner's decisions are in `DECISIONS.md` under
用户定的（2026-12-15，服务器版的新布局）; every other choice below is a development choice and is listed there under
开发时定的，用户还没有确认（2026-12-15，服务器版的新布局）. When this is implemented, `docs/server-layout.md` is
rewritten to describe it and this file is removed or reduced to a pointer.

## 1. Why

Layout 1 unpacks each release into `clo-server-<version>/` and keeps `.env`, `config.json` and `.runtime/` inside it.
Every upgrade therefore has to export the state, have the new directory adopt it, lock the old directory in three
places, copy `.env`, and re-point the unit. On the real server this left version directories piling up in the home
directory, each with a usable copy of the Keys and a stale `clo.db`; going back to a version needed an `rm -rf` first;
and `--rollback` had to be typed in a particular directory.

Layout 2 keeps one copy of the configuration and one copy of the state, outside every release. A release directory
holds program files only. Switching versions is: stop, flip one symlink, start.

## 2. Where things are

Fixed locations under the home directory of the user the service runs as (the XDG default locations):

```text
~/.local/share/clo-qq/                 PROGRAM BASE
  clo-base.json                        marker: {"layout":"xdg","v":1}
  current  -> releases/clo-server-<v>  the release that runs; the unit and ~/.local/bin/clo go through it
  previous -> releases/clo-server-<w>  the release --rollback goes to; absent until the first upgrade
  releases/
    clo-server-<v>/                    exactly the tarball content plus node_modules/ from npm ci; never written to
    clo-server-<w>/
~/.config/clo-qq/                      CONFIGURATION (0700)
  .env                                 one copy, 0600, filled in by the owner, never parsed by upgrade or installer
  config.json
  versions.lock.json                   the release's file with this install's model and search locks merged in (§6)
~/.local/state/clo-qq/                 STATE (0700)
  runtime/                             what `.runtime/` is in a dev checkout: clo/ (clo.db, effective.json,
                                       system-prompt.md, upgrade.json), logs/, pids/, home/, gateway-cwd/, temp/
  backups/                             clo.db copies taken before an upgrade that changes the database format (§5)
  clo-moved-out.json                   the file copy of the moved-out lock (`clo move export` only)
  upgrade.lock, moves/                 as today (per-user lock; registry of imports)
~/.local/bin/clo -> ~/.local/share/clo-qq/current/bin/clo     convenience link, see §3
~/.config/systemd/user/clo-qq.service  as today, but it names .../current (§7)
```

- **`XDG_DATA_HOME`, `XDG_CONFIG_HOME` and `XDG_STATE_HOME` are not read.** The locations are the XDG defaults under
  `HOME`, always. This is the rule `service.mjs` and `move.mjs` already follow: a shell and the user manager can hold
  different values, and two values would mean two states for one AppID. The installer and `clo install` refuse when
  one of the three is set to another directory than the default, with the same wording style as the existing
  `XDG_CONFIG_HOME` refusal.
- One install per user. A second install is refused (the base already has `current`).
- The release directory keeps the name `clo-server-<version>`, the tarball's top-level directory, so the tarball
  format and its checks do not change.

### How the program finds them

- `bin/clo` resolves its own real location as today (`cd -P`), and additionally resolves a symlink to itself
  (`~/.local/bin/clo`), so `REPO_ROOT` is always `…/releases/clo-server-<v>`.
- `resolvePaths` (`src/clo-plugin/lib/core/config.js`) decides the layout from the program's own location, never from
  an environment variable:
  - **xdg**: `dirname(repoRoot)` is named `releases`, `<base>/clo-base.json` exists and says `layout: "xdg"`, and
    `base` equals `<HOME>/.local/share/clo-qq`. Then `configDir = <HOME>/.config/clo-qq`,
    `stateDir = <HOME>/.local/state/clo-qq`, `runtime = <stateDir>/runtime`. A base that has the marker but is not at
    that location is refused (a copied tree must not find another user's state).
  - **plain** (a dev checkout, a test root, or a release directory unpacked by hand outside a base): everything hangs
    off one root as today (`configDir = root`, `runtime = <root>/.runtime`).
- The path object gains `base`, `configDir`, `stateDir`, `unitRoot` (`<base>/current` in the xdg layout, the root
  otherwise) and `layoutKind` (`'xdg' | 'plain'`). `root` stays as the name of the plain layout's single root and is
  not used for xdg paths: every user of `paths.root` is re-pointed at `repoRoot` (program files: the marker
  `clo-server.json`, `MANIFEST.sha256`, `bin/`), at `configDir` (`.env`, `config.json`, `versions.lock.json`), at
  `stateDir`/`runtime`, or at `unitRoot` (unit text and unit comparisons).
- `effective.json` holds absolute paths into the release (`persona/`, `policy/`). It is regenerated by `clo apply`
  with the code of the release that is about to run: every start already applies first, and the switch (§4) applies
  before it starts the unit.
- `lib/core/moved.js` derives the config file and the lock file from the database path today. It takes explicit
  paths instead (the bot gets them through `effective.json`).

### The release that is not `current`

All releases see the same configuration and state. A console run from a release that `current` does not point to
(an old shell whose working directory is a previous release, or `releases/<old>/bin/clo` typed by hand) would run old
code on the live state. So in the xdg layout every command first compares `realpath(<base>/current)` with its own
`repoRoot` and refuses when they differ, naming `~/.local/bin/clo`. The only exception is `upgrade preflight`, which
exists to be run from the release that is about to become current. `clo run` under the unit goes through `current`,
so it is always the current release.

## 3. Installer (`server/install.sh`)

Two forms.

**First install** (the form in the README):

```text
bash clo-server-install.sh [--version vX.Y.Z[-rcN] | --latest] [--repo <owner/name>]
bash clo-server-install.sh --file <tarball> [--sha256-file <file>]
```

1. The refusals of today (root, Node and npm, tools, proxy variables removed), plus: no `HOME`; an `XDG_*_HOME` of §2
   set elsewhere; the base already has `current` ("already installed: upgrade with `clo upgrade`").
2. Download or take the file, verify the checksum, the listing and the manifest exactly as today.
3. Create, with `umask 077`, the base, `releases/`, the configuration directory and the state directory. Unpack into
   `releases/clo-server-<v>` (the work directory is inside `releases/`, so the final step is a rename on one file
   system). `npm ci --omit=dev --ignore-scripts` there.
4. Write `clo-base.json`, then `current` (created as a temporary link and renamed into place).
5. `~/.local/bin/clo`: created as a symlink to `<base>/current/bin/clo` when nothing is there; replaced when what is
   there is a symlink into this base; left alone, with a line saying so, when it is anything else. The installer does
   not edit any shell profile; the closing text says how to run `clo` when `~/.local/bin` is not on `PATH`
   (`~/.local/share/clo-qq/current/bin/clo`).
6. It still creates neither `.env` nor `config.json`. The closing text gives the two commands
   (`cp -n ~/.local/share/clo-qq/current/.env.example ~/.config/clo-qq/.env && chmod 600 …`, the same for
   `config.json`), then `clo apply`, `clo doctor`, `clo install`, linger, and `clo move import <bundle>` for someone
   coming from a dev checkout or from a layout 1 directory.

A failure after step 3 leaves the unpacked release and no `current`; running the installer again with the same
version reuses nothing: it removes only its own work directory, refuses an existing `releases/clo-server-<v>` and says
to delete that one directory. Exit codes stay 0–5 with the same meanings.

**Unpack only** (what `clo upgrade` calls; the old `--dir` behaviour under an explicit name):

```text
bash clo-server-install.sh --unpack-only --dir <base>/releases [--version … | --latest | --file …] [--print-top] [--no-next-steps] [--verify-only]
```

Verifies, unpacks `clo-server-<v>` into `--dir`, runs `npm ci`, touches nothing else: no marker, no links, no
configuration or state directory. `--verify-only` and `--print-top` keep their meaning. `--dir` without
`--unpack-only` is refused with the new usage (layout 1 installs are no longer produced).

## 4. `clo upgrade`

The forms and flags the owner decided stay (U1–U5): nothing happens in the background; the default target is the
latest final release and `--version` names one; `--check` only reports; the mode after equals the mode before, with
`live` put back only after every `clo mode live` check passes again; notices and D3 are kept when the recipients are
unchanged; the identity ack is kept when AppID and READY username equal the acked pair; `--rollback` is one command.
What changes is how the switch is made.

Refused outside the xdg layout (a dev checkout as today; a plain release directory with a pointer to `clo move`).

### Forward

Run by the current release (N), target T:

1. Refusals, nothing changed: not xdg; unit not installed, not ours, or naming another root; no `clo.db`; an
   unfinished switch (journal in an open phase); a proxy variable; T equal to N; T older than N (no downgrade:
   `--rollback` is the way back). The per-user lock `~/.local/state/clo-qq/upgrade.lock` as today.
2. Journal `staged` in `<runtime>/clo/upgrade.json`:
   `{format: 2, id, direction, from: {dir, version}, to: {dir, version}, createdTo, wasActive, priorMode, identity, recipients, schemaChange, backup, phase, at}`.
3. T's directory. If `releases/clo-server-<T>` does not exist: N's own `bin/clo-server-install.sh --unpack-only`
   (hash-checked against N's manifest first, as today), `createdTo: true`. If it exists: its `MANIFEST.sha256` is
   checked by N (every listed file present with that hash; `node_modules/` present) and it is reused,
   `createdTo: false`. So going to a version that was installed before needs no download and no `rm`.
4. **Preflight by T's own code**: `<T>/bin/clo upgrade preflight --id <id>`. T reads the shared configuration and
   state read-only and answers in `<stateDir>/upgrade/<id>/preflight.result.json`: its validator accepts
   `config.json`; a staged render (in its own temporary directory under the state directory, never the live
   `effective.json`) passes its doctor; `PRAGMA user_version` of `clo.db` is not above T's `SCHEMA_VERSION`
   (`schemaChange: true` when it is below); the recipients T would use, to compare with the recorded ones. A T that
   does not know the subcommand, or a contract number other than 2, is a failed preflight. Exit 23, nothing stopped;
   a directory this run created is removed.
5. `schemaChange` without `--accept-no-rollback`: refused here, nothing stopped. Recipients changed without
   `--confirm-model-change` (and `--qq-platform-notified` when QQ is enabled): refused here.
6. Journal `stopping`. `systemctl --user stop clo-qq`; `is-active` must answer `inactive` or `failed`. Under the
   start lock: nothing runs (PID record, lease, fresh heartbeat), as today.
7. With `schemaChange`: `VACUUM INTO <stateDir>/backups/clo.db.before-<T>-<id>`; the journal records the file.
8. `config.json`: `mode` is set to `dry-run` (the prior mode is in the journal); the identity ack is withheld as today.
   `versions.lock.json` is saved as `versions.lock.json.before-<id>` and rewritten from T's file with this install's
   keys merged in (§6).
9. **The flip**: `previous` is pointed at N and `current` at T, each by creating a temporary link and renaming it
   over the old one. Journal `switched`. From here the code that continues is T's.
10. N runs `<base>/current/bin/clo upgrade finish --id <id>` with its terminal attached. T: `apply`, full doctor,
    `systemctl --user start clo-qq` when `wasActive`, wait for READY, compare identity, the D3 question at a
    terminal, `tryEnterLive` when the prior mode was live and identity and recipients allow it. Journal `done`.
    Exit codes as today: 0; 26 when the bot did not connect in time (pending); 27 when it is up but stays in
    dry-run.

The unit file is not rewritten. No bundle, no adopt, no moved-out lock, no chain, no `.env` copy.

### `--rollback`

The same switch with T = the release `previous` points to. No download. T's own preflight decides whether it can
read the database: after an upgrade that changed the format it cannot, and the rollback is refused before anything is
stopped (exit 23), as today. After the flip `previous` points to the release that was left, so the owner can go
forward again with `clo upgrade --version <that>` (step 3 reuses the directory) or with `--rollback` once more.
`--rollback` is typed like every other command, through `clo`; there is no "which directory" any more.

### `--continue`, `--abort`, `--status`, `--check`

- `--continue`: journal `switched`, or `done` not reached because READY did not come: runs `upgrade finish` again.
- `--abort`: journal `staged` or `stopping`: removes the T directory when `createdTo`, starts the unit again when
  `wasActive`, journal `aborted`. Journal `switched`: flips `current` and `previous` back, restores
  `versions.lock.json.before-<id>` and the mode, starts N the same guarded way (dry-run first, then the live checks);
  refused when T has already migrated the database (`user_version` above N's), and says so: then only `--continue`.
- `--status`: read-only: base, current and previous release, installed releases, journal, backups.
- `--check`: as today (the installer with `--latest --verify-only --print-top`).

### `--prune`

`clo upgrade --prune` lists the directories under `<base>/releases` that are neither `current` nor `previous` and
deletes nothing; `--prune --confirm` deletes them. Only directories whose name matches `clo-server-<version>` and that
hold a `clo-server.json` are candidates; anything else under `releases/` is reported and left. Refused while a switch
is unfinished. It never touches the configuration, the state or the backups; `--status` lists the backups and the
documents say they can be deleted by hand.

## 5. Database format

One `clo.db` for all releases. The rule the owner chose is today's: an upgrade that would migrate the database needs
`--accept-no-rollback`, and afterwards `--rollback` is refused by the older release's own preflight. The backup of
step 7 is for the owner's manual recovery only; no command restores it, and the documents say that restoring it by
hand loses the ledger, the dedupe records and the counters written since.

## 6. `versions.lock.json`

It ships with every release (Node and SDK pins, price books) and is also where `clo model …`, `clo search …` and
`clo provider use` record this install's locks (`MODEL_LOCK_KEYS`). In the xdg layout the copy that is read and
written is `~/.config/clo-qq/versions.lock.json`:

- created by the first `clo apply` from the release's file when it is missing;
- at every switch, rewritten from the target release's file with the install's keys merged in (`mergeModels`, as the
  layout 1 upgrade did when it staged the new directory); the previous content is kept as
  `versions.lock.json.before-<id>` until the switch is `done`, then removed;
- doctor compares the release-owned part with the current release's file and reports a difference (a `current`
  changed by hand).

`policy/rules.json` is rewritten in the release directory by `clo policy rule disable` today, and that edit is not
carried to the next release in either layout. Not changed here; listed as a known limitation.

## 7. Unit, `clo install`, one consumer

- `ExecStart=<base>/current/bin/clo run --supervised-by clo-qq.service`, `WorkingDirectory=<base>`,
  `Environment=CLO_NODE=<real path of node>`. The alert units likewise. The unit never changes at an upgrade.
- "This install" is the base: unit comparisons use `paths.unitRoot`. `clo install --move` remains for the plain
  layout and for taking the unit over from a layout 1 directory (it checks the old root's PID record and start lock
  as today).
- PID record, start lock, lease and heartbeat are in the one state directory, so every release is held by the same
  guards; with the "not current" refusal of §2 there is no second directory that could start a consumer.
- systemd follows the symlink at each start. A crash between the flip and `finish` restarts the unit on T; the mode
  is already `dry-run` then (step 8), so nothing is answered until `finish` or `--continue` has passed the checks.

## 8. `clo move`

- Export from an xdg install reads the configuration and state directories; the file copy of the lock is
  `<stateDir>/clo-moved-out.json`. Export from a dev checkout or a layout 1 directory is unchanged.
- Import into an xdg install: "fresh" means no `clo.db`, no `config.json` and no lock in the configuration and state
  directories. The bundle format does not change, so a bundle exported by `v1.0.0-rc1` or `v1.0.0-rc2` is accepted.
- **Coming from layout 1** (the owner's server today) is a `clo move`, by the owner's decision: install the new
  release with the installer, `bin/clo move export` in the old directory (which stops and locks it), `clo move import`
  in the new install, copy `.env` by hand, `clo install --move`. As for every move, the notices, D3 and the identity
  ack are cleared and done again. `bin/clo upgrade` of `v1.0.0-rc1`/`-rc2` cannot reach a layout 2 release: their
  installer would unpack it as a sibling directory, the new release does not know `upgrade adopt`, their preflight
  step fails (exit 23) and nothing is stopped; the documents say to use the move.

## 9. What is removed

From `src/cli/upgrade.mjs` and its tests: the export bundle and `upgrade adopt`, the peer packet, the registry marks
of an upgrade, the moved-out lock as an upgrade step, `expectLockId`, `rollbackLockLeft`, `dropOwnLock`,
`upgrade_chain`, `upgrade_pending`, the `.env` copy, `installService --move` as an upgrade step, `clo.db.superseded`,
the fresh-root check, the "target exists" refusal, exits 24 (undone) and 25 (halfway) as states of a hand-over
between two directories (24 remains for an abort that could not restart the unit). `clo move` keeps its own
machinery.

## 10. Tests

- `config`/paths: layout detection (xdg, plain, a marked base at another location, a release under `releases/`
  without the marker); every path field in both layouts; the "not current" refusal and its one exception.
- Installer: first install creates exactly the tree of §2 with the modes; refusals; the `~/.local/bin/clo` cases;
  `--unpack-only`; the static checks of today (no `.env` handling, no `systemctl`, bounded `rm` and `chmod`).
- Launcher: reached through `current` and through `~/.local/bin/clo`.
- Unit: golden text with `current`; comparisons; `install --move` from a layout 1 root.
- Upgrade, with stub `systemctl` and a local release as today: forward (order of the steps, nothing written into a
  release directory, the unit untouched), reuse of an installed release, each refusal before the stop, `--accept-
  no-rollback` and the backup, the flip is two renames, crash after the flip then a restart lands in dry-run,
  `--continue`, `--abort` in each phase and its refusal after a migration, `--rollback` and going forward again,
  mode kept and not kept, identity, recipients, the D3 question, `--prune` (lists, deletes only with `--confirm`,
  spares current, previous and foreign entries), `--status`.
- Release e2e: two built releases, real installer, real `bin/clo`: install, upgrade `--file`, rollback, upgrade
  again without deleting anything, prune.
- Move: import of a layout 1 bundle into an xdg install; export from an xdg install.
- Smoke test in the Debian container: the first-install form, then `clo apply`, `doctor`, `status` through
  `~/.local/bin/clo`.

## 11. Not verified, and what a real run has to show

Nothing here has run anywhere. After implementation only offline tests will exist. A real run on the owner's server
(a release built from this, the move from the layout 1 directory, one upgrade and one rollback in the new layout)
is needed before any document says more; the layout 1 round of 2026-12-15 does not carry over.
