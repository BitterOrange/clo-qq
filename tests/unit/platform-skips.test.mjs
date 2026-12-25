// The skip inventory. A test that does not run somewhere is skipped in the open: every skip in tests/ is listed here
// with its condition, and one that is not listed fails this file until it is. Nothing here runs a skipped test.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { IS_WINDOWS, LINUX_ONLY, WINDOWS_ONLY } from '../harness/platform.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SELF = 'tests/unit/platform-skips.test.mjs';

function files(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) files(p, out);
    else if (e.name.endsWith('.mjs')) out.push(p);
  }
  return out;
}

const TITLE = /^\s*(?:test|describe|it)(?:\.skip)?\((['"`])((?:\\.|(?!\1).)*)\1/;
const OPTION = /\bskip: (.+?) \}, (?:async )?\(/;
const CALL = /\bt\.skip\((.*)\);/;

// Every skip in a text, as { title, when }: the test or describe it belongs to, and the condition or reason as written.
function skipsIn(text) {
  const lines = text.split(/\r?\n/);
  const found = [];
  lines.forEach((line, i) => {
    if (/^\s*\/\//.test(line) || !/\bskip\s*:|\.skip\(|\{\s*skip\s*[,}]/.test(line)) return;
    let at = i;
    while (at >= 0 && !TITLE.test(lines[at])) at -= 1;
    const title = at >= 0 ? TITLE.exec(lines[at])[2] : null;
    const when = (OPTION.exec(line) ?? CALL.exec(line))?.[1] ?? null;
    found.push({ title, when, line: i + 1 });
  });
  return found;
}

// Where each one is skipped:
// - WINDOWS_ONLY: everywhere but Windows. The test runs a .ps1 through powershell.exe.
// - WINDOWS_ENV_SHAPE: everywhere but Windows. It asserts the Windows shape of the clean environment; NOT_WINDOWS marks
//   its twins, which are skipped on Windows.
// - NOT_WINDOWS in entry-symlink.test.mjs: skipped on Windows, where a folder symlink needs admin rights and the
//   console keeps its own entry check.
// - NOT_WINDOWS in private-modes.test.mjs and qq-send-probe.test.mjs: skipped on Windows, which has no mode bits; its
//   writes are unchanged.
// - NOT_WINDOWS in env-proxy.test.mjs: skipped on Windows, where the console keeps its earlier behaviour and never
//   refuses for Node's env proxy.
// - LINUX_ONLY: everywhere but Linux. The test reads /proc, or runs a .sh through bash (the Linux install and the
//   console wrappers, whose start and stop look processes up in /proc), or is the server layout's clo run and launcher,
//   which are Linux only, or the server release, its installer (server/install.sh), clo install and clo move into a
//   built release, Linux only too, or runs another command in the server layout, which the console refuses off Linux.
// - t.skip(...): at run time, only when the machine cannot show the case (the reason is the text).
// - OPENROUTER_ONLY, ANTHROPIC_ONLY, PROVIDER: by the provider the run was started for, on every platform.
// - existsSync(...), seam: only while a file the test needs is not on disk.
const INVENTORY = [
  ['tests/e2e-own/provider-refusal.test.mjs', 'one refusal does not stop the next member; three in a row pause paid work', "PROVIDER === 'anthropic' && 'an Anthropic refusal carries usage: see the next test'"],
  ['tests/e2e-own/provider-refusal.test.mjs', 'stop_reason refusal on Anthropic: settled from tokens, and refusals in a row do not pause; errors in a row do', "PROVIDER !== 'anthropic' && 'runs with CLO_TEST_PROVIDER=anthropic'"],
  ['tests/e2e-own/qq-model-live.test.mjs', 'refresh refuses clearly when the alias row is missing, and locks nothing', 'OPENROUTER_ONLY'],
  ['tests/e2e-own/qq-model-live.test.mjs', 'refresh refuses clearly when the alias row differs in price', 'OPENROUTER_ONLY'],
  ['tests/e2e-own/qq-model-live.test.mjs', 'refresh refuses clearly when the alias row differs in reasoning', 'OPENROUTER_ONLY'],
  ['tests/e2e-own/qq-model-live.test.mjs', 'with no lock, mode live is refused and names the models', 'OPENROUTER_ONLY'],
  ['tests/e2e-own/qq-model-live.test.mjs', 'dry-run start with no lock runs the own bot, then refresh on the default catalog locks the concrete model', 'OPENROUTER_ONLY'],
  ['tests/e2e-own/qq-model-live.test.mjs', 'live preconditions, in README order, then a real @ gets a reply from the locked model', 'OPENROUTER_ONLY'],
  ['tests/e2e-own/qq-model-live.test.mjs', 'a later catalog with no alias refuses a refresh, keeps the lock and stays live', 'OPENROUTER_ONLY'],
  ['tests/e2e-own/qq-model-live.test.mjs', 'anthropic: with no lock and no hard-cap ack, mode live is refused and names both', 'ANTHROPIC_ONLY'],
  ['tests/e2e-own/qq-model-live.test.mjs', 'anthropic: the lock comes from the price book with no network, and the hard cap is attested while stopped', 'ANTHROPIC_ONLY'],
  ['tests/e2e-own/qq-model-live.test.mjs', 'anthropic: dry-run start runs the own bot, then live is refused by provider_rules, the Key unchecked, until the rule rows land', 'ANTHROPIC_ONLY'],
  ['tests/e2e-own/qq-unsettled-clear.test.mjs', 'usage missing pauses paid work, then the next clean Key read settles at zero and resumes it', 'OPENROUTER_ONLY'],
  ['tests/e2e-own/qq-unsettled-clear.test.mjs', 'anthropic: usage missing pauses paid work and stays counted at its hold past a tick, until accept-unsettled', 'ANTHROPIC_ONLY'],
  ['tests/unit/cli-mode.test.mjs', 'mode dry-run does not claim to have stopped when the effective file cannot be written', "t.skip('this user can write into a read-only folder, so the write cannot be made to fail')"],
  ['tests/unit/cli-mode.test.mjs', 'a Gateway whose command line the OS withholds: stop and start say to use the shell that started it', "t.skip('no process here withholds what it is from this user')"],
  ['tests/unit/doc-status.test.mjs', 'public docs hold none of the local private terms', "!existsSync(PRIVATE_TERMS) && 'no local list'"],
  ['tests/unit/entry-symlink.test.mjs', 'called through a symlink', 'NOT_WINDOWS'],
  ['tests/unit/env-proxy.test.mjs', 'the console run directly with NODE_USE_ENV_PROXY=1', 'NOT_WINDOWS'],
  ['tests/unit/lease-alive.test.mjs', 'an exited process nobody collected is not alive, though signal 0 still reaches it', 'LINUX_ONLY'],
  ['tests/unit/lease-alive.test.mjs', 'a PID with no process is not alive, and a running one that is not ours is', 'LINUX_ONLY'],
  ['tests/unit/lifecycle.test.mjs', 'the PowerShell wrappers carry output and exit codes, with a temp root that has spaces', 'WINDOWS_ONLY'],
  ['tests/unit/lifecycle.test.mjs', 'start.ps1 returns promptly and leaves the bot up after PowerShell exits; stop.ps1 ends it', 'WINDOWS_ONLY'],
  ['tests/unit/lifecycle.test.mjs', '_env.ps1 clears proxy variables and moves only project state in test mode', 'WINDOWS_ONLY'],
  ['tests/unit/lifecycle.test.mjs', 'the scripts work from a folder whose path has spaces', 'WINDOWS_ONLY'],
  ['tests/unit/lifecycle.test.mjs', 'the bash wrappers carry output and exit codes, with a temp root that has spaces', 'LINUX_ONLY'],
  ['tests/unit/lifecycle.test.mjs', 'clo.sh start returns promptly and leaves the bot up after bash exits; stop.sh ends it', 'LINUX_ONLY'],
  ['tests/unit/lifecycle.test.mjs', '_env.sh clears proxy variables and moves only project state in test mode', 'LINUX_ONLY'],
  ['tests/unit/lifecycle.test.mjs', 'the bash scripts work from a folder whose path has spaces, called by any path', 'LINUX_ONLY'],
  ['tests/unit/lifecycle.test.mjs', 'a process whose command line the OS withholds is unknown: the record stays and nothing is signalled', "t.skip('no process here withholds what it is from this user')"],
  ['tests/unit/lifecycle-own.test.mjs', 'scope warning: start and status print it in a desktop app scope, not in our own scope, and status only for a matched PID', 'LINUX_ONLY'],
  ['tests/unit/platform-linux.test.mjs', 'lookup against a /proc built for the test', 'LINUX_ONLY'],
  ['tests/unit/platform-linux.test.mjs', 'live processes: identity, and ending only what was started', 'LINUX_ONLY'],
  ['tests/unit/cli-run.test.mjs', 'the bot\'s codes pass through; the PID record goes and the connection reads down afterwards', 'LINUX_ONLY'],
  ['tests/unit/cli-run.test.mjs', 'refusals before the spawn: 78 for definitive ones, with no spawn', 'LINUX_ONLY'],
  ['tests/unit/cli-run.test.mjs', 'a second clo run of the same directory is refused while the first runs; a kill from outside gives 72', 'LINUX_ONLY'],
  ['tests/unit/cli-run.test.mjs', 'a stale effective.json: clo run applies before the spawn; a file changed to openclaw under the bot gets the same words as the bot (control: a plain 3 does not)', 'LINUX_ONLY'],
  ['tests/unit/cli-run.test.mjs', 'transient refusals give 75 with no spawn: lookup failed, start lock held, lease unreadable, live untracked lease', 'LINUX_ONLY'],
  ['tests/unit/cli-run.test.mjs', 'the daily start cap: at 100 the run is refused with 79 and an alert; at 99 it starts and takes the last slot', 'LINUX_ONLY'],
  ['tests/unit/cli-run.test.mjs', 'refusals that waiting cannot change come before the clock wait: a manual run beside the service, a moved-out directory', 'LINUX_ONLY'],
  ['tests/unit/cli-run.test.mjs', 'the clock wait: synced goes on; unsynced waits until synced; unreadable and a timeout go on with a note', 'LINUX_ONLY'],
  ['tests/unit/cli-run.test.mjs', 'supervisor: systemd with the flag inside the unit cgroup; refused with the flag elsewhere; foreground without it', 'LINUX_ONLY'],
  ['tests/unit/cli-run.test.mjs', 'another directory\'s service: clo run and clo start refuse while it runs or cannot be asked; the same directory passes', 'LINUX_ONLY'],
  ['tests/unit/cli-run.test.mjs', 'clo stop under systemd: refuses for a live systemd record or this directory\'s running unit; a plain record stops', 'LINUX_ONLY'],
  ['tests/unit/cli-run.test.mjs', 'nothing secret or identifying reaches clo run\'s output, on success and on every refusal', 'LINUX_ONLY'],
  ['tests/unit/cli-run.test.mjs', 'a real prepareStart error passes through the class mapping: ConfigError is definitive', 'LINUX_ONLY'],
  ['tests/unit/cli-run.test.mjs', 'SIGTERM while running: exactly one SIGTERM reaches the bot, a second is not forwarded, exit 0 after the bot', 'LINUX_ONLY'],
  ['tests/unit/cli-report.test.mjs', 'both commands run from an installed release', 'XDG_LINUX_ONLY'],
  ['tests/unit/cli-run.test.mjs', 'SIGTERM during the clock wait: exit 0 with no spawn', 'LINUX_ONLY'],
  ['tests/unit/server-launcher.test.mjs', 'in range: execs the node it found with the console entry and the arguments, unchanged', 'LINUX_ONLY'],
  ['tests/unit/server-launcher.test.mjs', 'out of range: 78 with the Chinese message, and the console never runs', 'LINUX_ONLY'],
  ['tests/unit/server-launcher.test.mjs', 'CLO_NODE wins over PATH', 'LINUX_ONLY'],
  ['tests/unit/server-launcher.test.mjs', 'every failure is 78, never 127 or 1: no marker, no node, a node whose -e fails, a CLO_NODE that is not there', 'LINUX_ONLY'],
  ['tests/unit/server-launcher.test.mjs', 'the console gets no test hook, proxy or Node option from the caller; PATH and HOME pass', 'LINUX_ONLY'],
  ['tests/unit/server-launcher.test.mjs', 'both ways in reach the release itself: through the current directory link, and through a symlink to the launcher (relative, absolute, chained)', 'LINUX_ONLY'],
  ['tests/unit/server-launcher.test.mjs', 'a link that leads nowhere near a release is 78 and the console never runs', 'LINUX_ONLY'],
  ['tests/unit/release-integrity.test.mjs', 'verifyRelease: an untouched tree passes; each kind of damage is named by its path, alone', 'LINUX_ONLY'],
  ['tests/unit/release-integrity.test.mjs', 'an installed release that differs from its lists: doctor fails, start and run are refused, live is refused; status, stop and upgrade --status still work', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'layout detection: a release under the marked base at HOME/.local/share/clo-qq is xdg; the working tree is plain', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'clo uninstall in the xdg layout without a unit; what it refuses before changing anything; a foreign ~/.local/bin/clo is left', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'clo uninstall with ~/.local a link to another disk: the absolute ~/.local/bin/clo the installer writes is recognised and removed', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'layout detection: a release under releases/ without the marker is plain, rooted at itself', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'layout detection: a marked base at another location is refused, and so is one with no HOME or a marker that does not read', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'layout detection: HOME reached through a symlink is the same base', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'nothing in the environment says where the data is: XDG_*_HOME are not read, and CLO_TEST_ROOT only ever selects the plain layout', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'every path field in the xdg layout: program in the release, configuration and state in their own directories, nothing under one root', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'shownPath: relative to the root in the plain layout, under ~ in the xdg layout, never the home directory', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'notCurrentRefusal: only the release current points to passes; a missing or dangling link refuses; the plain layout is never asked', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'the console: a release current does not point to refuses every command with 78 and names ~/.local/bin/clo; the current one runs, by either way in', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'the console: a base this HOME does not own is refused before any command, with 78 and no stack', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'apply, doctor and status: files land in the configuration and state directories, the release is never written to, and nothing secret or machine-specific is printed', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'doctor in the xdg layout: a lock file whose release-owned part differs from the current release is reported; the keys of the install are not', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'versions.lock.json before the first apply: a reader sees the file of the release, a writer starts from it, and that file is never written', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'the bot finds the hand-entered price book through effective.json, not through its own HOME', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'the moved-out lock in the xdg layout: the file copy is in the state directory and config.json in the configuration directory, for the console and for the bot', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'clo install in the xdg layout: the unit names current and the base, survives a version switch unchanged, and the comparisons know it as this install', 'LINUX_ONLY'],
  ['tests/unit/xdg-layout.test.mjs', 'clo install --move in the xdg layout takes the unit over from a layout 1 directory, and only with the data here', 'LINUX_ONLY'],
  ['tests/unit/release-server.test.mjs', 'the release holds the own runtime, persona, policy and the templates, and not tests, tools or local files', 'LINUX_ONLY'],
  ['tests/unit/release-server.test.mjs', 'the manifest names every file but itself, with the right sha256, in sha256sum -c format', 'LINUX_ONLY'],
  ['tests/unit/release-server.test.mjs', 'config.example.json ships byte for byte, names no runtime, and a template naming another runtime stops the build', 'LINUX_ONLY'],
  ['tests/unit/release-server.test.mjs', 'modes: files 0644, bin/clo 0755, directories 0755; the tarball lists exactly the directory', 'LINUX_ONLY'],
  ['tests/unit/release-server.test.mjs', 'two builds of one commit give the same tarball; an existing target is refused', 'LINUX_ONLY'],
  ['tests/unit/release-server.test.mjs', 'an untracked or ignored file in persona/ or policy/ stops the build; a clean tree builds', 'LINUX_ONLY'],
  ['tests/unit/release-server.test.mjs', 'a dirty tree is marked; a file outside git is refused', 'LINUX_ONLY'],
  ['tests/unit/release-server.test.mjs', '--version names the directory and the marker, and refuses a dirty tree or a malformed version', 'LINUX_ONLY'],
  ['tests/unit/release-server.test.mjs', '--assets writes the tarball, its .sha256, the installer and the notes under fixed names', 'LINUX_ONLY'],
  ['tests/unit/release-server.test.mjs', 'a symlink never ships: a committed link, a tracked file turned into a link, and a linked module are refused', 'LINUX_ONLY'],
  ['tests/unit/release-server.test.mjs', 'no shipped file reads a file the release lacks, outside the paths the server layout skips', 'LINUX_ONLY'],
  ['tests/unit/release-server.test.mjs', 'the built console runs in the server layout and refuses a config that names openclaw, with and without the marker', 'LINUX_ONLY'],
  ['tests/unit/release-request.test.mjs', 'on a repository: an ordinary commit is quiet, a request prints its version, a defect fails', 'LINUX_ONLY'],
  ['tests/unit/release-request.test.mjs', 'on a repository: a request bundled with code, a merge, a removed or renamed file, CRLF in the commit', 'LINUX_ONLY'],
  ['tests/unit/release-request.test.mjs', 'a checkout too shallow to hold the parent fails; with depth 2 it reads the request', 'LINUX_ONLY'],
  ['tests/unit/release-request.test.mjs', 'run as a program: only the version on stdout with the same line in the summary, and exit 1 for a refused request', 'LINUX_ONLY'],
  ['tests/unit/release-workflow.test.mjs', 'run through bash: only vX.Y.Z and vX.Y.Z-rcN pass the tag and version checks, and only -rcN is created with --prerelease', 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', 'first install from --file: the tree of the layout with its modes, npm ci in the release, the clo link, the steps; no .env, no start', 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', 'a wrong, missing or malformed checksum file stops with 4 before anything is unpacked', 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', 'a changed file, an extra file or a bad manifest inside the tarball stops with 4, and nothing is installed', 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', 'a hostile tarball is refused from its listing: absolute path, .., two top-level names, a link, a wrong name, an odd character', 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', 'a tarball with a directory its owner cannot write is still refused with 4 and removed; a release with such a directory installs writable', 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', 'run by sh instead of bash it says so in one line and stops with 2', 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', 'run by sh instead of bash it says so in one line and stops with 2', "t.skip('no dash on this machine')"],
  ['tests/unit/server-install.test.mjs', 'one install per user: a second install is refused with 1 and names clo upgrade; root, no HOME and an odd home path are refused, and nothing is created', 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', 'an XDG_DATA_HOME, XDG_CONFIG_HOME or XDG_STATE_HOME set elsewhere is refused with 1 and never followed; set to the default it installs', 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', 'a first install that fails after unpacking undoes everything this run created, and nothing that was there before', 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', "a directory of the layout that was there before is made owner only; a link or another user\\'s directory in its place is refused", 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', '~/.local/bin/clo: made when the name is free, replaced when it is a link into this base, otherwise refused before anything is downloaded or created', 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', '--unpack-only --dir: one verified release directory with npm ci in it and nothing else; --dir without it is wrong usage', 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', 'the steps of the release smoke test pass on a real first install: the installer, then clo apply, doctor and status through ~/.local/bin/clo', 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', 'Node outside >=24.22.1 <25, no Node, no npm or a missing tool: 1 before any download; CLO_NODE wins over PATH', 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', 'wrong usage is 2: a malformed --version or --repo, --file with --version or --latest, --latest with --version, an unknown argument, no repository to download from', 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', 'download mode asks GitHub for the two assets of its own release, of a tag or of the latest release, https only, and verifies them the same way', 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', '--verify-only needs no Node and no HOME, creates nothing and cleans its work folder, in either form', 'LINUX_ONLY'],
  ['tests/unit/service-install.test.mjs', 'install writes the unit, reloads and enables it, prints the linger step and never runs sudo', 'LINUX_ONLY'],
  ['tests/unit/service-install.test.mjs', 'a re-run changes nothing; --start adds a start; a changed unit while active gets the restart hint and no restart', 'LINUX_ONLY'],
  ['tests/unit/service-install.test.mjs', 'another unit file is never touched; a clo-qq.service clo install did not write is refused and left as it is', 'LINUX_ONLY'],
  ['tests/unit/service-install.test.mjs', 'install refuses while a bot runs outside systemd, a lease is live or unreadable, or a start is under way', 'LINUX_ONLY'],
  ['tests/unit/service-install.test.mjs', 'one installed root: another directory cannot take over while it runs, and needs --move with the data copied when it is stopped', 'LINUX_ONLY'],
  ['tests/unit/service-install.test.mjs', 'uninstall stops through systemd, then disables, resets and removes the unit; it keeps the unit when the stop fails', 'LINUX_ONLY'],
  ['tests/unit/service-install.test.mjs', 'refused: root, no user bus, the dev layout, a missing launcher, and paths systemd would mangle', 'LINUX_ONLY'],
  ['tests/unit/move-release-e2e.test.mjs', 'dev checkout -> bundle -> built release: import, apply, doctor and status in the release, the hard-cap binding still matches the same Key', 'LINUX_ONLY'],
  ['tests/unit/move-release-e2e.test.mjs', 'layout 1 directory running under the unit -> first install of a new release -> move export there -> move import here -> .env by hand -> clo install --move --start -> the old directory refuses to start', 'LINUX_ONLY'],
  ['tests/unit/move-bundle.test.mjs', 'the place an import record names: the root in the plain layout; the runtime folder and config.json in the xdg layout; a layout 1 record reads as before', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'upgrade, dry-run stays dry-run: the order of the steps, the links flipped, one state untouched in place, nothing written into a release, the unit untouched, acks kept', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', '--check only reports: it asks the installer for the latest final release and changes nothing', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'live stays live when every clo mode live check passes again with the target release', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'live is not kept when a live check fails with the target release: dry-run, the failing item named, exit 27', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'identity: a different READY username, or an ack made without a username, is not kept and live is not restored', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'a changed recipient is a model change: refused without the flags before anything is stopped, and with them notices are cleared, the new set has no D3 and the mode is dry-run', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'upgrade with changed recipients: a D3 a development version bound to model names is dropped and said so (control above: a legacy one is called legacy)', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'a failed download, verification or npm ci leaves the running release as it was and no new directory', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'the target release is asked first and its answer decides: a failed preflight, no answer, or another contract number is exit 23 with nothing stopped and the unpacked directory removed', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'upgrade preflight and upgrade finish are steps of a running clo upgrade: by hand they are refused, and only the preflight may run from a release that is not current', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'a release that is already under releases/ is checked against its manifest and reused: no download, no installer; one that does not match is refused with nothing stopped and is not deleted', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'an upgrade that changes the database format: refused without --accept-no-rollback before anything is stopped; with it, a backup is taken after the stop and before the flip, and the release that ran never migrates', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'once the target has migrated the database --abort is refused and only --continue is left; --status lists the backup; the older release then refuses the rollback in its own preflight', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'the flip is two renames, and a run that dies right after it leaves a service that can only answer nobody: dry-run, identity withheld; --continue finishes it and puts live back', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', '--abort in each phase: staged (service never touched), stopping (started again as it was), switched (links, lock file and mode back, the release left finishes the guarded way)', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'the service does not stop, something still runs after the stop, or the settings change meanwhile: put back as it was, restarted, and exit 24 only when the restart fails', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'the bot does not connect after the switch: exit 26, dry-run, identity withheld; a service that was not running is not started; a latched close code is not started either; --continue finishes', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', '--rollback: the same switch to the release previous points to, no download, the one state as it is now, the mode kept; then forward again without deleting anything, and back once more', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'a clo mode the owner runs after the switch is the later word: --continue does not put live back', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'D3 missing at a terminal: the upgrade shows the §4.2 points, records the typed decision after a y, and live comes back; with no terminal nothing is asked and live is not restored (control)', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'D3 at a terminal after a change of recipients: recorded, but the mode stays dry-run and the notices stay cleared; a set with its own earlier record is not asked about', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', '--continue at a terminal asks for a missing D3 too, and then restores live', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', '--prune lists the releases neither link points to and deletes nothing; with --confirm it deletes exactly those, sparing current, previous and everything that is not a release', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', '--status is read-only: base, current, previous, installed releases, the unit, the journal, the backups; no ID, no Key, no home directory', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'refusals before anything is touched', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'only in an installed xdg layout, with the service of this install and a state: a dev checkout, a release unpacked by hand, no unit, a foreign unit and no clo.db are refused', 'LINUX_ONLY'],
  ['tests/unit/cli-upgrade.test.mjs', 'the READY username of an identity ack in config.json of an installed release: a number is refused by apply, absent is valid', 'LINUX_ONLY'],
  ['tests/unit/upgrade-release-e2e.test.mjs', 'v1.0.0 installed by the installer -> clo upgrade --file v1.0.1 -> --rollback -> forward again with nothing deleted -> a third release -> --prune, each release running its own code', 'LINUX_ONLY'],
  ['tests/unit/cli-setup.test.mjs', 'server layout: setup installs and starts the service, prints the linger hint, and never runs sudo or enable-linger', 'LINUX_ONLY'],
  ['tests/unit/server-install.test.mjs', 'for bin/clo upgrade: --print-top names the verified top-level directory, --no-next-steps leaves the first-install steps out', 'LINUX_ONLY'],
  ['tests/unit/cli-mode.test.mjs', 'the heartbeat hint in the server layout names the start command by whether the unit of this directory is installed', 'LINUX_ONLY'],
  ['tests/unit/cli-mode.test.mjs', 'ack terminal in the server layout names bin/clo install, --move or systemctl by the unit installed', 'LINUX_ONLY'],
  ['tests/unit/cli-move.test.mjs', 'a reply cut off in the old directory: the import says what the first start will do with paid work, by the provider in use', 'LINUX_ONLY'],
  ['tests/unit/cli-move.test.mjs', 'a voided bundle never imports', 'LINUX_ONLY'],
  ['tests/unit/cli-move.test.mjs', 'import: only into a fresh server release; a tampered, newer or dirty bundle is refused; a good one lands in dry-run', 'LINUX_ONLY'],
  ['tests/unit/cli-move.test.mjs', 'an import that did not finish can be redone with --again-from once its root is gone; a finished one cannot', 'LINUX_ONLY'],
  ['tests/unit/cli-move.test.mjs', 'import checks the db: a newer schema, leftover lease rows, and a stale bundle without --stale-ok', 'LINUX_ONLY'],
  ['tests/unit/cli-move.test.mjs', "the one-consumer refusals of import: another root's unit, an unknown or running bot, no HOME; the control passes", 'LINUX_ONLY'],
  ['tests/unit/cli-move.test.mjs', 'xdg: export reads the configuration and state directories, puts the file copy of the lock in the state directory and writes nothing into the release; each copy alone locks; cancel lifts all three', 'LINUX_ONLY'],
  ['tests/unit/cli-move.test.mjs', 'xdg: a bundle from a layout 1 server directory imports into a fresh install, into the configuration and state directories only; notices, D3 and identity are cleared; the one-time rule holds across layouts', 'LINUX_ONLY'],
  ['tests/unit/cli-move.test.mjs', 'xdg: an import that did not finish is redone with --again-from once what landed is deleted; the old directory may cancel only when both the runtime folder and config.json are gone', 'LINUX_ONLY'],
  ['tests/unit/cli-move.test.mjs', 'xdg: clo install --move checks the layout 1 directory the unit names where layout 1 keeps its PID record and start lock, then writes the unit of this install', 'LINUX_ONLY'],
  ['tests/unit/cli-move.test.mjs', 'a latched close is imported, and the import says so and drops --start', 'LINUX_ONLY'],
  ['tests/unit/cli-move.test.mjs', 'no Key and no raw ID in the import output; the import names what stays behind', 'LINUX_ONLY'],
  ['tests/unit/server-layout.test.mjs', 'server layout: a config that names another runtime is refused; own, named or not, applies and doctor passes', 'LINUX_ONLY'],
  ['tests/unit/server-layout.test.mjs', 'doctor in the server layout: node_engines instead of private_node; CLAUDE.md and .gitignore are not checked', 'LINUX_ONLY'],
  ['tests/unit/server-layout.test.mjs', 'the release smoke test only requires doctor checks that the server layout runs', 'LINUX_ONLY'],
  ['tests/unit/server-layout.test.mjs', 'the env-proxy refusal names bin/clo in the server layout (a release has no scripts/) and scripts/clo.sh in dev', 'LINUX_ONLY'],
  ['tests/unit/service-install.test.mjs', 'the unit path is under HOME/.config/systemd/user', 'LINUX_ONLY'],
  ['tests/unit/service-install.test.mjs', 'install --alert-webhook adds the push service, its timer and OnFailure; a plain re-run keeps them; --no-alert-webhook removes them', 'LINUX_ONLY'],
  ['tests/unit/service-install.test.mjs', 'uninstall removes the failure webhook units with the service', 'LINUX_ONLY'],
  ['tests/unit/service-install.test.mjs', 'a push in the server layout adds bot_failed once per failed spell, and bot_down after two runs on the same stale heartbeat', 'LINUX_ONLY'],
  ['tests/unit/setup-sh.test.mjs', 'setup.sh removes a tarball whose checksum differs and installs nothing; one that matches is installed', 'LINUX_ONLY'],
  ['tests/unit/setup-sh.test.mjs', 'setup.sh is repeatable, and --tests installs the test tooling from its lockfile', 'LINUX_ONLY'],
  ['tests/unit/setup-sh.test.mjs', 'setup.sh stops when an installed lockfile entry differs from versions.lock.json', 'LINUX_ONLY'],
  ['tests/unit/setup-sh.test.mjs', 'setup.sh refuses a malformed or inconsistent Node entry before any download', 'LINUX_ONLY'],
  ['tests/unit/setup-sh.test.mjs', 'setup.sh verifies the Node it extracted against what the JSON entry says', 'LINUX_ONLY'],
  ['tests/unit/setup-sh.test.mjs', 'setup.sh creates a missing .env and config.json owner-only, narrows .runtime, and never touches existing files', 'LINUX_ONLY'],
  ['tests/unit/private-modes.test.mjs', 'owner-only modes off Windows', 'NOT_WINDOWS'],
  ['tests/unit/qq-send-probe.test.mjs', 'an existing wider result file is narrowed to 0600 off Windows, and keeps its earlier lines', 'NOT_WINDOWS'],
  ['tests/unit/provider-golden.test.mjs', 'the OpenRouter adapter turnBody is byte-identical to the goldens', "!existsSync(ADAPTER) && 'openrouterAdapter.js is not there yet'"],
  ['tests/unit/q5-anthropic.test.mjs', 'the wrapper is ASCII with LF, uses the private Node, and carries output and exit codes', 'WINDOWS_ONLY'],
  ['tests/unit/q5-probe.test.mjs', 'the wrapper is ASCII, uses the private Node, and carries output and exit codes', 'WINDOWS_ONLY'],
  ['tests/unit/q5-probe.test.mjs', 'the wrapper takes no -Runtime any more: without it the plan prints, with it PowerShell refuses', 'WINDOWS_ONLY'],
  ['tests/unit/qq-redaction.test.mjs', 'seam run: real gate, store, ledger, policy and exit leave no canary at rest', "seam ? false : 'lib/core/gate.js or the contract exit.js is not on disk yet'"],
  ['tests/unit/test-spawn-env.test.mjs', 'the clean environment drops provider keys, QQ secrets and proxies from a hostile parent, and keeps the OS parts', 'WINDOWS_ENV_SHAPE'],
  ['tests/unit/test-spawn-env.test.mjs', 'off Windows the OS-tool environment takes no key, proxy or loader setting from a hostile parent', 'NOT_WINDOWS'],
  ['tests/unit/test-spawn-env.test.mjs', 'off Windows the clean environment drops keys, proxies and loader settings, and its PATH is the private Node folder only', 'NOT_WINDOWS'],
];
const row = ([file, title, when]) => `${file} | ${title} | ${when}`;

function scan() {
  const out = [];
  for (const f of files(join(ROOT, 'tests')).sort()) {
    const rel = relative(ROOT, f).replace(/\\/g, '/');
    if (rel === SELF) continue;
    for (const s of skipsIn(readFileSync(f, 'utf8'))) out.push({ file: rel, ...s });
  }
  return out;
}

test('the scanner sees each way a skip can be written, and nothing in a plain test', () => {
  const sample = [
    "test('one', { timeout: 5, skip: WINDOWS_ONLY }, async () => {",
    '});',
    "describe('two', { skip: LINUX_ONLY }, () => {",
    "  test('three', async (t) => {",
    "    if (x === null) return t.skip('nothing to look at');",
    '  });',
    '});',
    "test.skip('four', () => {});",
    "test('five', { skip }, () => {});",
    "// a comment about `{ skip }` and skip: is not a skip",
    "test('six: a skip decision', { timeout: 5 }, () => { decisionOf({ action: 'skip', skipClass: 'none' }); });",
  ].join('\n');
  assert.deepEqual(skipsIn(sample).map((s) => [s.title, s.when]), [
    ['one', 'WINDOWS_ONLY'],
    ['two', 'LINUX_ONLY'],
    ['three', "'nothing to look at'"],
    ['four', null],
    ['five', null],
  ]);
});

test('every skip in tests/ is in the inventory, with its test and its condition', () => {
  const found = scan();
  assert.ok(found.length > 0, 'positive control: the scan found skips');
  for (const s of found) assert.ok(s.title && s.when, `${s.file}:${s.line} has a skip this scan cannot read: write it on the test's own line, or as t.skip('reason')`);
  const seen = found.map((s) => row([s.file, s.title, /^'/.test(s.when) ? `t.skip(${s.when})` : s.when])).sort();
  assert.deepEqual(seen, INVENTORY.map(row).sort());
});

test('the platform skips are the ones counted: seven PowerShell wrapper tests, the /proc tests, nine bash script tests and the server layout tests', () => {
  const count = (when) => INVENTORY.filter((r) => r[2] === when).length;
  assert.equal(count('WINDOWS_ONLY'), 7);
  // 14 earlier, plus 15 for clo run (cli-run), 5 for the server launcher (server-launcher), 12 for the release
  // (release-server: GNU tar, file modes and symlinks), 11 for its installer (server-install: bash and GNU tar), 7 for
  // clo install (service-install: systemd user units) and 1 for the unit lifetime warning (lifecycle-own: the cgroup
  // reader is Linux only), 1 for clo move into a built release (move-release-e2e), and 1 for the release workflow's
  // scripts run through bash (release-workflow), and 24 for clo upgrade: 22 in cli-upgrade (stub systemctl and a stub
  // installer run through bash), 1 between three built releases (upgrade-release-e2e) and 1 for the installer's two
  // flags (server-install). And 14 for commands run in the server layout, which the console refuses anywhere but Linux
  // (exit 78): 2 in cli-mode (the heartbeat hint and ack terminal there), 7 in cli-move (clo move import), 4 in
  // server-layout and 1 in cli-upgrade (apply in an installed release); the dev-layout half of each of those still runs on
  // Windows as a test of its own. And 1 in service-install for the systemd unit path, which is built with the
  // platform's path separators and compared with a POSIX path (the server version is Linux only). And 5 for the D3
  // question and the setup wizard: 4 in cli-upgrade (the question during an upgrade, and D3 kept per recipient set
  // through one, a set-bound text and a names-bound one) and 1 in cli-setup (clo install --start through stub systemctl); the dev-layout setup tests run on Windows too. And 3 in service-install for the
  // failure webhook units (clo install --alert-webhook, clo uninstall, and the watch of clo alerts push there); the
  // push itself and the alert commands run on Windows too (ops-alerts). And 19 for server layout 2 (the xdg layout):
  // 2 in server-launcher (the launcher reached through the current link and through a symlink to it) and 17 in
  // xdg-layout (trees with symlinks and mode bits under a temp HOME, and the release's own bin/clo run through bash).
  // And 5 more in server-install for the installer's two forms (the XDG refusals, the failure after the unpack, the
  // ~/.local/bin/clo cases, --unpack-only, and the steps of the release smoke test run on this machine).
  // And 6 for clo move in server layout 2: 4 in cli-move (export from and import into an xdg install, the import that
  // did not finish, clo install --move from a layout 1 unit), 1 in move-bundle (the place an import record names) and
  // 1 in move-release-e2e (the whole move from a layout 1 directory to a new install).
  // And 1 in cli-move for what an import says of a reply cut off in the old directory.
  assert.equal(count('LINUX_ONLY'), 154);
  assert.equal(count('WINDOWS_ENV_SHAPE'), 1);
  // Two in test-spawn-env, the symlink group in entry-symlink, the owner-only modes group in private-modes, the
  // direct-launch group in env-proxy, the result-file mode test in qq-send-probe.
  assert.equal(count('NOT_WINDOWS'), 6);
});

test('on its own platform a platform skip is off, and elsewhere it gives a reason', () => {
  if (IS_WINDOWS) {
    assert.equal(WINDOWS_ONLY, false);
    assert.equal(LINUX_ONLY, 'Linux only: reads /proc');
    return;
  }
  assert.equal(WINDOWS_ONLY, 'Windows only: runs a .ps1 through powershell.exe');
  assert.equal(LINUX_ONLY, process.platform === 'linux' ? false : 'Linux only: reads /proc');
});
