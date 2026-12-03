# Perplexity Search API probe: at most three fixed POST /search requests to api.perplexity.ai, with a Key of its own.
#   perplexity-probe.ps1                                             shows the request bodies, the host and the bound. No request, .env not read.
#   perplexity-probe.ps1 -Approve -MaxUsd 0.015 -BalanceAttested     spends money, after the user has agreed to that cap.
# Perplexity has no per-key or daily limit and no usage read, so there is no key-limit check. -BalanceAttested says
# that the project CLO_TEST_PERPLEXITY_API_KEY belongs to has a prepaid balance, auto-reload off, that the user
# accepts to lose. Results go to captures\perplexity-probe-results.jsonl as field names, counts and numbers only.
# It never changes config.json, versions.lock.json or .env, and starts neither the bot nor the Gateway.
param(
  [switch]$Approve,
  [string]$MaxUsd,
  [switch]$BalanceAttested
)
. (Join-Path $PSScriptRoot '_env.ps1')
if (-not (Test-Path -LiteralPath $NodeExe)) { throw 'Private Node is missing. Run scripts\setup.ps1 first.' }
$probeArgs = @('--disable-warning=ExperimentalWarning', (Join-Path $Root 'src\tools\perplexity-probe.mjs'))
if ($Approve) { $probeArgs += '--approve' }
if ($MaxUsd) { $probeArgs += @('--max-usd', $MaxUsd) }
if ($BalanceAttested) { $probeArgs += '--balance-attested' }
$oldEncoding = [Console]::OutputEncoding
try {
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
  & $NodeExe @probeArgs
  $code = $LASTEXITCODE
} finally {
  [Console]::OutputEncoding = $oldEncoding
}
exit $code
