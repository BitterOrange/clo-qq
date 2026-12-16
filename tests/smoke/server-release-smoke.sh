#!/usr/bin/env bash
# Smoke test of the server release assets, as a user would install them: in a fresh debian:12 container, as a normal
# user, with nothing of the repository but the three assets.
#   server-release-smoke.sh <assets dir> [--node-dir <dir>] [--no-container]
# <assets dir> holds clo-server.tar.gz, clo-server.tar.gz.sha256 and clo-server-install.sh, as
# scripts/release-server.sh --assets writes them. .github/workflows/release.yml calls this before publishing; it can
# be run by hand the same way.
#
# Node: the private Node of scripts/setup.sh (the nodejs.org build named in versions.lock.json, inside >=24.22.1 <25)
# is mounted read-only into the container and put first on PATH. It is not Debian's node package and not a Node
# installed the way a user would install it; --node-dir names another one. The image is the tag debian:12, not a
# digest.
#
# What a pass shows: on Debian 12 userland the installer's first-install form (--file) verifies the tarball, refuses a
# wrong checksum, the old --dir form and an XDG_*_HOME set elsewhere, and builds server layout 2 under the home
# directory (docs/server-layout.md section 2): the program under ~/.local/share/clo-qq with the marker and the
# current link, the empty configuration and state directories (owner only), ~/.local/bin/clo; it creates no .env and
# no config.json; npm ci --omit=dev --ignore-scripts installs the SDK and ws from the registry; a second install is
# refused; clo apply, doctor and status through ~/.local/bin/clo work on the dry-run template with no key and write
# nothing into the release directory; and --unpack-only unpacks one release directory and nothing else.
# What it does not show: the download mode against a real GitHub release, a systemd user service (clo install, clo run
# under systemd, linger), clo upgrade or clo move, any connection to QQ or to a model, live mode, or a real server.
# Nothing here is real QQ acceptance, and nothing of this layout has run on a real server.
#
# --no-container runs the same steps on this machine instead (as the current user, who must not be root, with node on
# PATH or --node-dir). It needs the npm registry. The steps run with HOME set to a fresh temporary directory, so
# nothing is installed under the real home directory of that user.
set -euo pipefail

fail() {
  printf 'SMOKE FAILED: %s\n' "$*" >&2
  exit 1
}

work=''
cleanup() {
  if [ -n "$work" ] && [ -d "$work" ]; then cd / && rm -rf -- "$work"; fi
}
trap cleanup EXIT

# The release directory as it is: every entry but node_modules with its type, mode and size, and the sha256 of every
# file. Two of these are compared to show that a command wrote nothing into the release.
listing() {
  (
    cd "$1"
    find . -path ./node_modules -prune -o -printf '%y %m %s %p\n' | LC_ALL=C sort
    find . -path ./node_modules -prune -o -type f -exec sha256sum {} + | LC_ALL=C sort
  )
}

mode_of() { stat -c '%a' "$1"; }

inside() {
  local assets="$1" installer tarball rel code out base config state clo before after side
  installer="$assets/clo-server-install.sh"
  tarball="$assets/clo-server.tar.gz"
  for f in "$installer" "$tarball" "$tarball.sha256"; do [ -f "$f" ] || fail "missing $f"; done
  [ "$(id -u)" -ne 0 ] || fail 'the smoke runs as a normal user, as the server version does'
  work="$(mktemp -d)"
  work="$(CDPATH='' cd -P -- "$work" && pwd -P)"
  # A home of its own: the first-install form installs under HOME, always.
  export HOME="$work/home"
  mkdir "$HOME"
  unset XDG_DATA_HOME XDG_CONFIG_HOME XDG_STATE_HOME
  base="$HOME/.local/share/clo-qq"
  config="$HOME/.config/clo-qq"
  state="$HOME/.local/state/clo-qq"
  clo="$HOME/.local/bin/clo"

  echo '== the checksum file names the asset, so sha256sum -c works next to it'
  (cd "$assets" && sha256sum -c clo-server.tar.gz.sha256)

  echo '== installer --verify-only leaves nothing behind'
  bash "$installer" --file "$tarball" --verify-only
  [ -z "$(ls -A "$HOME")" ] || fail '--verify-only left something under the home directory'

  echo '== a wrong checksum is refused with 4 and nothing is installed'
  printf '%064d  clo-server.tar.gz\n' 0 > "$work/zero.sha256"
  code=0
  bash "$installer" --file "$tarball" --sha256-file "$work/zero.sha256" || code=$?
  [ "$code" -eq 4 ] || fail "a wrong checksum gave exit $code, not 4"
  rm -f "$work/zero.sha256"
  [ -z "$(ls -A "$HOME")" ] || fail 'a refused install left something behind under the home directory'

  echo '== the old form (--dir without --unpack-only) is wrong usage, 2; an XDG_STATE_HOME set elsewhere is refused, 1'
  mkdir "$work/old" "$work/elsewhere"
  code=0
  bash "$installer" --file "$tarball" --dir "$work/old" 2>/dev/null || code=$?
  [ "$code" -eq 2 ] || fail "--dir without --unpack-only gave exit $code, not 2"
  code=0
  XDG_STATE_HOME="$work/elsewhere" bash "$installer" --file "$tarball" || code=$?
  [ "$code" -eq 1 ] || fail "XDG_STATE_HOME set elsewhere gave exit $code, not 1"
  [ -z "$(ls -A "$work/old")" ] && [ -z "$(ls -A "$work/elsewhere")" ] && [ ! -e "$base" ] || fail 'a refused install left something behind'

  echo '== installer --file: verify, unpack, npm ci, the directories and the links of the layout'
  bash "$installer" --file "$tarball"
  set -- "$base"/releases/*
  [ $# -eq 1 ] && [ -d "$1" ] && [ ! -L "$1" ] || fail 'expected exactly one directory under releases/'
  rel="$1"
  case "${rel##*/}" in clo-server-*) ;; *) fail 'the release directory is not named clo-server-*' ;; esac
  [ "$(ls -A "$base" | LC_ALL=C sort | tr '\n' ' ')" = 'clo-base.json current releases ' ] || fail 'the base holds something other than the marker, current and releases (previous comes with the first upgrade)'
  [ "$(cat "$base/clo-base.json")" = '{"layout":"xdg","v":1}' ] || fail 'the marker is not the one the program reads'
  [ -L "$base/current" ] && [ "$(readlink "$base/current")" = "releases/${rel##*/}" ] || fail 'current does not point at the release'
  [ -L "$clo" ] && [ "$(readlink "$clo")" = "$base/current/bin/clo" ] || fail '~/.local/bin/clo does not point at current/bin/clo'
  for d in "$base" "$base/releases" "$rel" "$config" "$state"; do
    [ -d "$d" ] && [ ! -L "$d" ] && [ "$(mode_of "$d")" = 700 ] || fail "$d is not a directory with mode 700"
  done
  [ "$(mode_of "$base/clo-base.json")" = 600 ] || fail 'the marker is not mode 600'
  [ -z "$(ls -A "$config")" ] || fail 'the installer put something into the configuration directory (.env and config.json are the user'"'"'s to create)'
  [ -z "$(ls -A "$state")" ] || fail 'the installer put something into the state directory'
  [ -d "$rel/node_modules/@tencent-connect/qqbot-nodejs" ] && [ -d "$rel/node_modules/ws" ] || fail 'npm ci did not install the SDK and ws'
  [ ! -e "$rel/.env" ] && [ ! -e "$rel/config.json" ] || fail 'the installer created a .env or a config.json in the release'
  (cd "$rel" && sha256sum -c --quiet MANIFEST.sha256) || fail 'MANIFEST.sha256 does not match after npm ci'
  [ -s "$rel/NODE_MODULES.sha256" ] || fail 'the installer wrote no NODE_MODULES.sha256 after npm ci'
  (cd "$rel" && grep -v '^link:' NODE_MODULES.sha256 | sha256sum -c --quiet) || fail 'NODE_MODULES.sha256 does not match node_modules'
  [ "$(wc -l < "$rel/NODE_MODULES.sha256")" -eq "$(cd "$rel" && find node_modules -type f -o -type l | wc -l)" ] || fail 'NODE_MODULES.sha256 does not list every file of node_modules'

  echo '== a second install is refused with 1 and changes nothing'
  before="$(listing "$rel")"
  code=0
  bash "$installer" --file "$tarball" || code=$?
  [ "$code" -eq 1 ] || fail "a second install gave exit $code, not 1"
  [ "$(ls -A "$base/releases")" = "${rel##*/}" ] || fail 'a refused second install left something under releases/'

  echo '== clo through ~/.local/bin/clo on the dry-run template: apply, doctor, status (no key, no .env, no request to QQ)'
  cd "$HOME"
  cp "$base/current/config.example.json" "$config/config.json"
  chmod 600 "$config/config.json"
  "$clo" apply
  # doctor exits 0 with failed checks too, so the report is read.
  out="$("$clo" doctor --json)"
  printf '%s' "$out" | "${CLO_NODE:-node}" -e '
    let text = "";
    process.stdin.on("data", (d) => { text += d; }).on("end", () => {
      const r = JSON.parse(text);
      const failed = r.checks.filter((c) => !c.ok && c.severity === "error").map((c) => c.id);
      const need = ["config_valid", "effective_runtime", "node_engines", "lock_versions", "release_manifest", "release_modules"];
      const missing = need.filter((id) => !r.checks.some((c) => c.id === id && c.ok));
      if (r.ok !== true || r.layout !== "server" || r.runtime !== "own" || failed.length || missing.length) {
        console.error(`doctor: ok=${r.ok} layout=${r.layout} runtime=${r.runtime} failed=${failed.join(",")} missing=${missing.join(",")}`);
        process.exit(1);
      }
      console.log(`doctor: ok, layout server, runtime own, ${r.checks.length} checks`);
    });
  ' || fail 'doctor did not pass'
  "$clo" status

  echo '== apply, doctor and status wrote into the configuration and state directories, and nothing into the release'
  after="$(listing "$rel")"
  [ -n "$before" ] && [ "$before" = "$after" ] || fail 'the release directory changed (node_modules aside)'
  [ -f "$state/runtime/clo/effective.json" ] || fail 'apply did not write effective.json under the state directory'
  [ -f "$config/versions.lock.json" ] || fail 'apply did not put versions.lock.json into the configuration directory'
  [ ! -e "$rel/.runtime" ] && [ ! -e "$base/.runtime" ] || fail 'a .runtime appeared in the program base'
  [ "$(mode_of "$config")" = 700 ] && [ "$(mode_of "$state")" = 700 ] || fail 'the configuration or state directory is no longer mode 700'
  [ "$(ls -A "$base" | LC_ALL=C sort | tr '\n' ' ')" = 'clo-base.json current releases ' ] || fail 'something appeared in the program base'

  echo '== installer --unpack-only: one release directory in --dir, and nothing else anywhere'
  side="$work/side"
  mkdir "$side"
  before="$(cd "$HOME" && find . -path ./.npm -prune -o -print | LC_ALL=C sort)"
  bash "$installer" --file "$tarball" --unpack-only --dir "$side" --no-next-steps
  [ "$(ls -A "$side")" = "${rel##*/}" ] || fail '--unpack-only left something other than the one release directory'
  [ -d "$side/${rel##*/}/node_modules/ws" ] || fail '--unpack-only did not run npm ci'
  after="$(cd "$HOME" && find . -path ./.npm -prune -o -print | LC_ALL=C sort)"
  [ "$before" = "$after" ] || fail '--unpack-only changed something under the home directory'

  echo '== clo uninstall removes the program and ~/.local/bin/clo and keeps the configuration and the state; the installer then picks them up'
  keep() { (cd "$1" && find . -type f ! -name 'events.jsonl' ! -name '*.lock' -exec sha256sum -- {} + | LC_ALL=C sort); }
  config_before="$(keep "$config")"
  state_before="$(keep "$state")"
  "$clo" uninstall || fail 'clo uninstall failed'
  [ ! -e "$base" ] && [ ! -e "$HOME/.local/bin/clo" ] && [ ! -L "$HOME/.local/bin/clo" ] || fail 'clo uninstall left the program or the clo link'
  [ "$(keep "$config")" = "$config_before" ] || fail 'clo uninstall changed the configuration directory'
  [ "$(keep "$state")" = "$state_before" ] || fail 'clo uninstall changed the state directory'
  bash "$installer" --file "$tarball" || fail 'the installer did not install again after clo uninstall'
  [ -L "$base/current" ] && [ -L "$HOME/.local/bin/clo" ] || fail 'the second install did not build the program base and the link'
  [ "$(keep "$config")" = "$config_before" ] || fail 'the second install changed the configuration directory'
  "$clo" status > "$work/status.txt" || fail 'clo status failed after the second install'
  grep -q 'dry-run' "$work/status.txt" || fail 'clo status after the second install does not read the kept configuration'
  rm -f "$work/status.txt"

  echo
  echo 'SMOKE PASSED: verify, the first install of layout 2, npm ci, apply, doctor and status through ~/.local/bin/clo'
  echo '(dry-run, no key, nothing written into the release), a second install refused, --unpack-only, and clo uninstall'
  echo 'followed by a second install that keeps the configuration and the state.'
  echo 'Not covered: the download from a real release, systemd (clo install, linger), clo upgrade, clo move, QQ, any'
  echo 'model, a real server. Nothing of this layout has run on a real server.'
}

assets=''
node_dir=''
container=1
mode=host
while [ $# -gt 0 ]; do
  case "$1" in
    --inside) mode=inside; shift ;;
    --no-container) container=0; shift ;;
    --node-dir)
      [ $# -ge 2 ] || fail '--node-dir needs a value'
      node_dir="$2"
      shift 2
      ;;
    -*) fail "unknown option $1" ;;
    *)
      [ -z "$assets" ] || fail 'one assets folder only'
      assets="$1"
      shift
      ;;
  esac
done
[ -n "$assets" ] && [ -d "$assets" ] || fail 'usage: server-release-smoke.sh <assets dir> [--node-dir <dir>] [--no-container]'
assets="$(CDPATH='' cd -P -- "$assets" && pwd -P)"

if [ "$mode" = inside ]; then
  inside "$assets"
  exit 0
fi

case "${BASH_SOURCE[0]}" in */*) here="${BASH_SOURCE[0]%/*}" ;; *) here=. ;; esac
here="$(CDPATH='' cd -P -- "$here" && pwd -P)"
if [ -z "$node_dir" ]; then node_dir="$here/../../.runtime/node"; fi
[ -x "$node_dir/bin/node" ] && [ -x "$node_dir/bin/npm" ] || fail "no node and npm under $node_dir/bin (run scripts/setup.sh, or pass --node-dir)"
node_dir="$(CDPATH='' cd -P -- "$node_dir" && pwd -P)"

if [ "$container" -eq 0 ]; then
  PATH="$node_dir/bin:$PATH" inside "$assets"
  exit 0
fi

command -v docker >/dev/null 2>&1 || fail 'docker is not available (use --no-container to run the steps here)'
# A normal user inside the container: this user when it is not root, otherwise uid 1000.
uid="$(id -u)"
gid="$(id -g)"
if [ "$uid" -eq 0 ]; then uid=1000; gid=1000; fi
docker run --rm \
  --user "$uid:$gid" \
  --env HOME=/tmp/home \
  --env PATH=/opt/node/bin:/usr/bin:/bin \
  --env LANG=C.UTF-8 \
  --workdir /tmp \
  --volume "$assets:/assets:ro" \
  --volume "$node_dir:/opt/node:ro" \
  --volume "$here/server-release-smoke.sh:/smoke.sh:ro" \
  debian:12 bash /smoke.sh --inside /assets
