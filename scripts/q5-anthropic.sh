#!/usr/bin/env bash
# Q5 for the Anthropic API: paid probe, apart from the OpenRouter probe. No bot process and no QQ: two Opus turns (cold,
# then warm) and one Haiku decision, in this process, against api.anthropic.com only.
#   q5-anthropic.sh                                               shows the texts, the requests and the static bound. No request, .env not read.
#   q5-anthropic.sh --approve --max-usd 0.10 --hard-cap-attested  spends money, after the user has agreed to that cap.
#   q5-anthropic.sh --plan 2                                      plan 2: the production system prompt and a search decision. No request.
#   q5-anthropic.sh --plan 2 --approve --max-usd 0.30 --hard-cap-attested  plan 2, capped at $0.30. Ran once (2026-12-04, one sample); another run needs the user's agreement on the amount.
# Anthropic enforces no per-key daily limit. --hard-cap-attested says that CLO_TEST_ANTHROPIC_API_KEY belongs to a
# dedicated probe workspace whose spend limit or prepaid balance (auto-reload off) is the stop on the provider side.
# Results go to captures/q5-anthropic.jsonl (plan 2: captures/q5-anthropic-plan2.jsonl) as numbers and classifications only. It never changes config.json.
set -euo pipefail
case "${BASH_SOURCE[0]}" in */*) clo_here="${BASH_SOURCE[0]%/*}" ;; *) clo_here=. ;; esac
[ -f "$clo_here/_env.sh" ] || { echo "No _env.sh next to ${BASH_SOURCE[0]}. Link the project folder, not the script file." >&2; exit 2; }
. "$clo_here/_env.sh"
if [ ! -x "$CLO_NODE" ]; then
  echo 'Private Node is missing. Run scripts/setup.sh first.' >&2
  exit 1
fi
exec "$CLO_NODE" --disable-warning=ExperimentalWarning "$CLO_ROOT/src/tools/q5-anthropic.mjs" "$@"
