#!/usr/bin/env bash
# Perplexity Search API probe: at most three fixed POST /search requests to api.perplexity.ai, with a Key of its own.
#   perplexity-probe.sh                                                shows the request bodies, the host and the bound. No request, .env not read.
#   perplexity-probe.sh --approve --max-usd 0.015 --balance-attested   spends money, after the user has agreed to that cap.
# Perplexity has no per-key or daily limit and no usage read, so there is no key-limit check. --balance-attested says
# that the project CLO_TEST_PERPLEXITY_API_KEY belongs to has a prepaid balance, auto-reload off, that the user
# accepts to lose. Results go to captures/perplexity-probe-results.jsonl as field names, counts and numbers only.
set -euo pipefail
case "${BASH_SOURCE[0]}" in */*) clo_here="${BASH_SOURCE[0]%/*}" ;; *) clo_here=. ;; esac
[ -f "$clo_here/_env.sh" ] || { echo "No _env.sh next to ${BASH_SOURCE[0]}. Link the project folder, not the script file." >&2; exit 2; }
. "$clo_here/_env.sh"
if [ ! -x "$CLO_NODE" ]; then
  echo 'Private Node is missing. Run scripts/setup.sh first.' >&2
  exit 1
fi
exec "$CLO_NODE" --disable-warning=ExperimentalWarning "$CLO_ROOT/src/tools/perplexity-probe.mjs" "$@"
