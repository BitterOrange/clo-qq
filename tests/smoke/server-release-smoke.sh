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
# What a pass shows: on Debian 12 userland the installer in --file mode verifies and unpacks the tarball, refuses a
# wrong checksum and an existing directory, creates no .env, npm ci --omit=dev --ignore-scripts installs the SDK and ws
# from the registry, and bin/clo apply, doctor and status work on the dry-run template with no key.
# What it does not show: the download mode against a real GitHub release, a systemd user service (clo install, clo run
# under systemd, linger), any connection to QQ or to a model, live mode, or a real server. Nothing here is real QQ
# acceptance.
#
# --no-container runs the same steps on this machine instead (as the current user, who must not be root, with node on
# PATH or --node-dir). It needs the npm registry.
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

inside() {
  local assets="$1" installer tarball rel code out
  installer="$assets/clo-server-install.sh"
  tarball="$assets/clo-server.tar.gz"
  for f in "$installer" "$tarball" "$tarball.sha256"; do [ -f "$f" ] || fail "missing $f"; done
  [ "$(id -u)" -ne 0 ] || fail 'the smoke runs as a normal user, as the server version does'
  work="$(mktemp -d)"

  echo '== the checksum file names the asset, so sha256sum -c works next to it'
  (cd "$assets" && sha256sum -c clo-server.tar.gz.sha256)

  echo '== installer --verify-only leaves nothing behind'
  bash "$installer" --file "$tarball" --verify-only --dir "$work"
  [ -z "$(ls -A "$work")" ] || fail '--verify-only left something in the target folder'

  echo '== a wrong checksum is refused with 4 and nothing is unpacked'
  printf '%064d  clo-server.tar.gz\n' 0 > "$work/zero.sha256"
  code=0
  bash "$installer" --file "$tarball" --sha256-file "$work/zero.sha256" --dir "$work" || code=$?
  [ "$code" -eq 4 ] || fail "a wrong checksum gave exit $code, not 4"
  rm -f "$work/zero.sha256"
  [ -z "$(ls -A "$work")" ] || fail 'a refused install left something behind'

  echo '== installer --file: verify, unpack, npm ci'
  bash "$installer" --file "$tarball" --dir "$work"
  set -- "$work"/clo-server-*
  [ $# -eq 1 ] && [ -d "$1" ] || fail 'expected exactly one clo-server-* directory'
  rel="$1"
  [ -d "$rel/node_modules/@tencent-connect/qqbot-nodejs" ] && [ -d "$rel/node_modules/ws" ] || fail 'npm ci did not install the SDK and ws'
  [ ! -e "$rel/.env" ] || fail 'the installer created a .env'
  [ ! -e "$rel/config.json" ] || fail 'the installer created a config.json'
  (cd "$rel" && sha256sum -c --quiet MANIFEST.sha256) || fail 'MANIFEST.sha256 does not match after npm ci'

  echo '== a second install into the same folder is refused with 1'
  code=0
  bash "$installer" --file "$tarball" --dir "$work" || code=$?
  [ "$code" -eq 1 ] || fail "an existing directory gave exit $code, not 1"

  echo '== bin/clo on the dry-run template: apply, doctor, status (no key, no .env, no request to QQ)'
  cd "$rel"
  cp config.example.json config.json
  chmod 600 config.json
  bin/clo apply
  # doctor exits 0 with failed checks too, so the report is read.
  out="$(bin/clo doctor --json)"
  printf '%s' "$out" | "${CLO_NODE:-node}" -e '
    let text = "";
    process.stdin.on("data", (d) => { text += d; }).on("end", () => {
      const r = JSON.parse(text);
      const failed = r.checks.filter((c) => !c.ok && c.severity === "error").map((c) => c.id);
      const need = ["config_valid", "effective_runtime", "node_engines", "lock_versions", "release_manifest"];
      const missing = need.filter((id) => !r.checks.some((c) => c.id === id && c.ok));
      if (r.ok !== true || r.layout !== "server" || r.runtime !== "own" || failed.length || missing.length) {
        console.error(`doctor: ok=${r.ok} layout=${r.layout} runtime=${r.runtime} failed=${failed.join(",")} missing=${missing.join(",")}`);
        process.exit(1);
      }
      console.log(`doctor: ok, layout server, runtime own, ${r.checks.length} checks`);
    });
  ' || fail 'doctor did not pass'
  bin/clo status

  echo
  echo 'SMOKE PASSED: verify, unpack, npm ci, apply, doctor and status, in dry-run with no key.'
  echo 'Not covered: the download from a real release, systemd (clo install, linger), QQ, any model, a real server.'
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
