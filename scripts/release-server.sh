#!/usr/bin/env bash
# Builds the server release (own runtime only, system Node) from the tracked files: dist/clo-server-<commit>/ and its
# .tar.gz with a .sha256. Offline: git and GNU tar only, no request. Linux only; Windows is not supported for building.
#   release-server.sh [--out <dir>] [--version <vX.Y.Z[-rcN]>] [--assets <owner/name>]
# --version names a release and refuses a dirty tree; --assets writes the GitHub release assets under their fixed names
# (clo-server.tar.gz, its .sha256, clo-server-install.sh, and the notes with --version). Nothing is uploaded.
set -euo pipefail
case "${BASH_SOURCE[0]}" in */*) clo_here="${BASH_SOURCE[0]%/*}" ;; *) clo_here=. ;; esac
[ -f "$clo_here/_env.sh" ] || { echo "No _env.sh next to ${BASH_SOURCE[0]}. Link the project folder, not the script file." >&2; exit 2; }
. "$clo_here/_env.sh"
if [ ! -x "$CLO_NODE" ]; then
  echo 'Private Node is missing. Run scripts/setup.sh first.' >&2
  exit 1
fi
exec "$CLO_NODE" --disable-warning=ExperimentalWarning "$CLO_ROOT/src/tools/release-server.mjs" "$@"
