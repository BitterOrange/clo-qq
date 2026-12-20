# Search contract

> The OpenClaw runtime was removed on 2026-12-13 (owner's decision of 2026-12-12; the last commit that had it is tagged `openclaw-last`). The project's own runtime is the only one, so "own runtime only" below no longer separates anything. Lines marked *(History.)* describe the OpenClaw side as it was.

This is the implementation contract for web search. The user's decisions are in `DECISIONS.md` ("用户定的（2026-11-17，搜索）" and, for the second provider, "用户定的（2026-12-03，直连 Anthropic 和 Perplexity）"), the rules in `CLAUDE.md` section 6.

There are two search providers, and at most one is in use. Sections 1 to 10 describe `openrouter-sonar`, the one that has run. Section 11 describes `perplexity-search`, which calls Perplexity's Search API directly: it was built offline and the bot used it once, in the test group on 2026-12-09 (one sample, `DECISIONS.md`, "平台实测得到的事实"); since 2026-12-05 the user allows it in live (`DECISIONS.md`, "用户定的（2026-12-05，perplexity-search 可以 live）"). Its probe tool ran once (2026-12-03, one sample, section 11.5). Where section 11 says nothing, the two behave the same. Section 12 describes `anthropic-web-search`, Claude's inline search on the direct Anthropic chat provider (the user's decision of 2026-12-20), built and tested offline only. Where this file and the code disagree, the code and `DECISIONS.md` win, and this file is corrected.

## 0. Status

| Part | State |
|---|---|
| Config, effective file, start env, `doctor`, the `search_rules` live check | Implemented, offline tests only (`tests/unit/search-config.test.mjs`, `tests/unit/doctor.test.mjs`) |
| Adapter, the bot's search client and Key, price lock (`clo search lock`), ledger tier, counters, search pauses, light reconciliation, `clo budget` and `clo status` lines | Implemented, offline tests only (section 10) |
| Decision schema and prompt addendum, query cleaning, the gate's search step, the material and the search notes in the primary turn, the source line | Implemented, offline tests only (section 10) |
| `clo search enable`/`disable`/`show`, the per-group switch, the guard against hand edits, the live checks of the search Key, the probe tool | Implemented, offline tests only (sections 8 and 10). The probe ran three times with `--approve` on the user's machine; the third completed (section 9) |
| The second provider `perplexity-search` (section 11): adapter, per-request price lock, attested cap, switch, live checks, probe tool, the source marker (section 11.7) | Implemented and tested offline. **The bot sent one search request to `api.perplexity.ai`, in the test group on 2026-12-09 (one sample: HTTP 200, 3 results, the source line went on). The probe ran once with `--approve` (2026-12-03, one sample, three requests with `max_results` 3, section 11.5). Live is allowed since 2026-12-05 (the user's decision); `clo mode live` runs its checks as usual and `search_rules` passes. It has not run in a real group** |
| Any real request (OpenRouter, Perplexity, QQ) | **One probe sample (2026-12-02) and one short run in a test group (2026-12-03).** In the test group the bot made three searches over four answered messages; all three succeeded and the source line appeared (section 9). No real group has been run |

`SEARCH_RULES_RECORDED` in `src/clo-plugin/lib/core/providers/searchRegistry.js` is a flag per provider. For `openrouter-sonar` it is true since 2026-12-02; for `perplexity-search` it is true since 2026-12-05 (section 11). For `openrouter-sonar`: the paid probe in section 9 completed once and the user then allowed live with search on (`DECISIONS.md`, "用户定的（2026-12-02，搜索）"). `clo mode live` with search on `openrouter-sonar` now runs its checks as usual and `search_rules` passes. For `perplexity-search`: the probe in section 11.5 ran once and the user then allowed live with it (`DECISIONS.md`, "用户定的（2026-12-05，perplexity-search 可以 live）"); the same holds for it, with `search_hard_cap` in place of `search_key_limit`. The check itself stays: a provider whose flag is false (one added later starts there) refuses live while it is the search provider; the tests cover that value through an injected one.

## 1. Scope

- **Own runtime only.** *(History.)* On the OpenClaw runtime, `searchProvider` other than `none` was refused by config validation and by `doctor`, the host kept `web_search`, `web_fetch` and `x_search` denied, and `@openclaw/perplexity-plugin` stayed locked and unused. Now there is no other runtime, the plugin is no longer locked or installed, and search is never a model tool.
- **One path per provider, one provider at a time.** On `openrouter-sonar` the gate calls `perplexity/sonar-pro` on OpenRouter (`/chat/completions`) through the project's one send loop (`providers/modelChat.js`), with the search Key. The primary model's request still carries no `tools`. Sonar's text is untrusted material placed in the primary turn's user message; Claude writes the reply, and the whole reply goes through the exit as before.
- **Same with an Anthropic chat provider.** The chat goes straight to Anthropic, search still goes through OpenRouter to Perplexity on the search Key. The search Key's daily limit is search's hard cap either way.
- **Who triggers it.** A real @ or a reply to Clo in a group with search on buys one extra decision call that only asks whether to search and for the query terms (not bought when the search tier or the daily count is spent, or search is paused). That call never decides whether to answer: failure, timeout or bad output means "no search" and the answer goes ahead. A name mention gets the same two fields from the decision it already buys. Interjections never search in this build. The crisis route never searches.
- **Not in scope:** DMs (closed in this build), search as a model tool.

## 2. Config and the effective file (implemented)

`config.json`:

| Field | Meaning |
|---|---|
| `searchProvider` | `none` (default), `openrouter-sonar` or `perplexity-search` (section 11). Required |
| `acks.search` | `{ provider, at }`, with `provider` equal to `searchProvider`. Required while search is on. Written by `clo search enable` (section 8), so turning search on by editing `searchProvider` alone is refused |
| `budget.searchKeyDailyLimitUsd` | Positive. Required while search is on `openrouter-sonar`: the search Key's daily limit as set on OpenRouter. No default, and the project ships no value. Not required on `perplexity-search`, which has no such limit |
| `acks.searchCap[provider]` (optional) | Only for `perplexity-search`: the owner's declared cap, written by `clo ack search-cap` (section 11) |
| `search` (optional) | `perAnswer` (1–2, default 2), `perDay` (1–10, default 10), `maxTokens` (≤ 1000, default 600), `resultMaxChars` (≤ 3000, default 1500), `queryMaxChars` (≤ 80, default 80); `baseUrl` only in test mode, on loopback. Unknown fields are refused. The model is not configurable |
| `timeouts.searchMs` (optional) | 1–30000, default 20000, per search call |
| `qq.groups[id].search` (optional) | Boolean, off when left out. Set while search is off globally, it only warns |

The per-answer and per-day caps come from `CLAUDE.md` section 6; config can lower them, never raise them.

`effective.json`: with search off, nothing about search is written, so every file written with search off is byte-identical to before. With search on:

```
search: { provider, model: 'perplexity/sonar-pro', baseUrl, perAnswer, perDay, maxTokens, resultMaxChars, queryMaxChars, searchMs }
budget.searchKeyDailyLimitUsd
qq.groups[id].search   // true or false for every group
```

`baseUrl` defaults to the OpenRouter base the rest of the file uses (in test mode, the OpenRouter test address unless `search.baseUrl` is set). The effective reader treats a search block with an unknown provider, a block that says `none`, or a block in a file that names a runtime other than own as no config at all. Readers: `searchOfEffective(e)` and `groupSearchOn(e, groupId)`.

## 3. The Key (implemented)

- `.env` name `CLO_SEARCH_API_KEY`. A separate OpenRouter Key: not the chat Key, not the probe Key, not any other Key in `.env`.
- `clo start` reads it and passes it to the bot only while search is on and `searchProvider` is `openrouter-sonar`, as `CLO_SEARCH_KEY`, with `CLO_SEARCH_KEY_PROVIDER=openrouter-sonar` beside it. On `perplexity-search` it is not passed (section 11.2). The `.env` name never reaches any child. No other process gets either name: the bot's environment is built from an allowlist (`ownEnv` in `src/cli/lifecycle.mjs`). It is not a model Key: the bot still holds exactly one model Key.
- In live with search on, `requireSecrets` (start and `doctor`) needs the Key and refuses it when it equals `CLO_CHAT_API_KEY`, without printing either value. The comparison with `CLO_TEST_API_KEY` belongs to the live checks of the console step, since `clo start` does not read the probe Key.
- `doctor`: `search_config` passes when the bot's env holds `CLO_SEARCH_KEY` exactly when search is on, with the tag naming the provider in use, and `effective.json` agrees with `config.json`.

## 4. The adapter and the client (implemented)

`providers/searchAdapter.js` implements what `modelChat.js` needs (`request`, `classify`, `parseError`, `requestedModel`, `retryEvent`), plus `searchBody`. Pure; it never calls `fetch` itself, so the static list of files that may call `fetch` stays as it is (a planted `fetch` in it is flagged: `tests/fixtures/single-exit-offenders/fetch-in-search-adapter.js`). `createSearchAdapter({ resultMaxChars })` fixes the text cut; the bot builds its adapter once, when the services open.

The bot (`src/bot/services.mjs`) builds a second client on the same send loop: Key `searchKeyOf(env, getEffective, opened)`, which is `CLO_SEARCH_KEY` only while the effective file has search on, only when `CLO_SEARCH_KEY_PROVIDER` equals both the provider the services opened with and the one the file names now, and only when it is not the chat Key (OpenRouter or Anthropic); base `searchBaseOf(getEffective)`, the search block's own `baseUrl`, whatever the chat provider is. The search Key is in `liveSecrets`, so the exit refuses text that holds it.

Request body (field names **unverified**):

```
{ model: 'perplexity/sonar-pro', stream: false, max_tokens: search.maxTokens, usage: { include: true },
  messages: [ { role: 'system', content: <fixed instruction> }, { role: 'user', content: <one query> } ] }
```

No history, no speaker codes, no group or member ids, no `user` field, no attribution headers. The classified result carries only: the text cut to `resultMaxChars`, up to 5 sources as `{ name }`, usage, and the HTTP status (`message` is always null). Provider error text never leaves the adapter. URLs never leave the adapter: they are not stored in `clo.db`, not logged, and not added to the turn's inbound URL list, so a URL the model copies is replaced by the exit's URL guard.

Sources are read from all three shapes (`choices[0].message.annotations[].url_citation`, top-level `search_results`, top-level `citations`), in that order. A name is the main label of the URL's host (`news.bbc.co.uk` gives `bbc`; never a dot, an IP, punycode or a scheme other than http/https). Titles are never used: a title is free web text, the program posts the source line itself, and no model judges it first, while CLAUDE.md section 8.4 leaves political content to the model alone (the local rules have no political words). A citation with no usable host gives no name. Each name once, at most 5.

| `kind` | `reason` | Meaning |
|---|---|---|
| `ok` | null | text and 1 to 5 sources |
| `no_source` | `no_source` | a handled, billed answer with no usable source name; its text is withheld here |
| `error` | `bad_body`, `no_choice`, `tool_calls`, `finish_error`, `finish_reason`, `model_mismatch`, `empty`, `http`, `provider_error` | no text, no sources |
| `refusal` | `refusal`, `content_filter`, `moderation` (a 403 with no limit source) | no text, no sources |

The transport adds `not_sent`, `aborted`, and `error` with `network` or `timeout`, with no text and no sources.

### The price lock

`clo search lock [--confirm-price]` reads the OpenRouter catalog (no Key) and writes `models.locks.search` in `versions.lock.json`: `{ id: 'perplexity/sonar-pro', price: { inputPerM, outputPerM, requestUsd } }`. `prompt` and `completion` are per token; `request` and `web_search` (field names **unverified**) are USD per call and are added into `requestUsd`. Any other price field that is not zero refuses the lock. `--confirm-price` is needed for the first lock, for any change of price up or down, and above $30/M output. A lock is a price, not a model change: `models.changes` is not touched. With search on, `clo apply` (and the lock itself) writes the price into `effective.search.price`; without a lock it is null and the ledger holds nothing for search.

## 5. The decision and the queries (implemented)

`decide({ ..., search: true })` (`decision.js`) asks with a second schema: the four fields as before plus two strings, `search_query_1` and `search_query_2`, empty for none. Two strings rather than an array with `maxItems`, which a strict schema may not accept (section 9). The system prompt is `persona/decision-prompt.zh.md` unchanged followed by `persona/decision-search-addendum.zh.md`. Without `search: true` the request is byte for byte what it was before search existed, and an answer carrying the query fields is invalid. The search decision is held at `SEARCH_DECISION_INPUT_TOKENS` (11500) input tokens, `holdMicros('search_decision')`; the plain decision's hold is unchanged.

`parseAnswer(content, { search: true })` adds `search: { need, queries, skipClass }`. `need` is false when `crisis` is true. `searchRequestOf(d)` (`search.js`) turns that into what the step gets: null (no search: no need, an invalid decision, danger, or no non-empty query), `{ refused: true }` when the class is not `none` (the turn is told `refused`, nothing leaves), or `{ queries }`.

Who asks:

- A real @ or a reply to Clo (`runAddressed`): after the sender's hourly slot, one search-only decision (trigger `addressed`), bought only when the group's switch and search are on, live, the group and the whole bot are not paused, the message is not on the crisis list, its own text did not hit a local rule (its search would be refused anyway, and the decision would send the line and its context out once more for nothing), and `ledger.searchRoom({ extraMicros })` says a search could be claimed (price locked, no paid pause, no search pause or a failure pause's trial due, the day's count not full, the search tier able to take one hold on top of `extraMicros`: the search decision's hold and the reply's hold, which are both taken before the search is claimed). It counts against the per-group hourly and daily decision caps, pays from the addressed tier, and is not bought while the decision breaker is open. Whatever happens to it, the reply goes ahead (`approveAndRun`); a `/stop` that arrived meanwhile skips the event.
- A name mention: the decision it buys anyway asks with search when the same conditions hold (a local-rule hit does not stop it: nothing more leaves, and the search is refused locally); it is then held at `holdMicros('search_decision')`, and otherwise at the plain decision's hold. The search request is kept only when the route is `name_addressed`.
- Interjections and the crisis route never ask.

Query terms come from the decision model. The program cleans each one: NFKC, control characters removed, whitespace collapsed, at most `queryMaxChars` code points. A term is refused whole if it holds a URL, a `<@…>` mark, a speaker code, a display name known in the group, or a run of 6 or more digits, or if `policy.checkLeak` (with the turn's raw ids and the process's secrets) or `policy.check` hits. The program can enforce these shapes; it **cannot** guarantee that a term is semantically limited to what is needed. The notice must say so.

## 6. The search step and its states (implemented)

The step runs in the gate after the reply is reserved and the event is `dispatching`, before the primary call, so `/stop`, shutdown and the deadline abort it through the turn's controller. For each of at most `perAnswer` terms:

1. Local checks, no network, no reservation, no count: a refused request or the inbound pre-rule → the whole search is `refused`. A term that fails cleaning on a local rule → that term is `refused`. A term that fails on its shape, length or a privacy guard (`long`, `url`, `mention`, `speaker`, `digits`, `name`, `leak`, `empty`, or a check that threw) → that term is `withheld`: it was not searched this time, which is neither a topic refusal nor a network failure. Such a term is never handed to the model.
2. Time: if `now + searchMs + 45 s (the primary turn's minimum) + 15 s (posting)` is past the passive window's end → that term is `failed`, nothing sent. The call's own deadline is `searchMs`.
   Then the turn is asked whether it may still go on (`mayGoOn`: effective readable, admitted, live, no global, group, terminal or paid pause, no hard-cap pause of the chat kind, the group's search switch on). No: the search stops there, with nothing claimed for that term.
3. One transaction: pauses and `search_paused`; the daily counter (Shanghai day, `perDay`); `ledger.reserve({ tier: 'search', category: 'search', provider: 'search', heldMicros: worst case of one call })`. Any refusal rolls all of it back → `failed` (reason only in the log).
4. Send.
5. Settle by the reservation id: not sent → released (the counts stay used); cost known → settled; no usage (a timeout, a network error, an HTTP error, our own abort) → unsettled, counted at the hold. Health: a connect failure, a timeout, a network or HTTP error and an unreadable answer count toward the 3-failure pause; an answer, with or without sources, or a Sonar refusal, resets it; our own abort counts for nothing. A connect retry is the send loop's one retry, asked first whether the bot is live, unpaused and search unpaused; since 2026-12-14 it also takes a hold of its own first (`ledger.claimSearchRetry`, category `search_retry`: the same price, cap, paid-pause, search-pause and total checks as the claim, without bumping the counts, since it is the same call). Refused, there is no retry and the call ends as one that never left (`failed`). The first hold is released and the retry's settles from the retry's own answer.
6. Sonar's text that hits a local rule → `refused`, withheld. Text with a leak shape, a secret or a raw id → `failed`, withheld. Source names pass the same checks; none left → `no_source`.

After the step, and before the primary call, the gate reads again what `approveAndRun` checked (`refusalNow`): admission, mode, the global, group and terminal pauses, the paid pause and the chat kind's hard-cap pause. A search can take up to two calls of `searchMs`, so any of these may have come meanwhile. A refusal ends the turn as `approveAndRun` would (`paused:paused`, `dry_run:would_*`, `ignored:admission`, `skipped:paid_paused`), the reply's hold is released, and a paid pause gives a required turn the failure line and a person in danger the alert, as there. A `/stop` during the search keeps its own path. A group switch turned off during the search only stops further calls: the reply goes on with what was found.

The code is `search.js` (`cleanQuery`, `queryItemStatus`, `searchRequestOf`, `createSearchStep`, `sourceLine`), wired in the gate (`runSearch` and `refusalNow`, before the primary call in `runFlight`) and built by `src/bot/services.mjs`.

States handed to the primary turn as `search: { status, items }` in the user message JSON. Each item has its own `status`; an `ok` item carries `query` and `text`, a `failed` or `no_source` item its `query`, a `refused` or `withheld` item nothing. Source names are not given to the model. The overall status is `ok` if any item is, else `refused` if any is, else `no_source` if any is, else `withheld` if every item is, else `failed`. With no search the key is absent, so a turn without search sends the same bytes as before.

| `status` | Primary model told to |
|---|---|
| `ok` | answer from the material, write no URL and no source list (the program adds it) |
| `refused` | say "这个我不查" for that part, answer the rest |
| `failed`, `no_source` | say honestly that nothing was found or the lookup failed; invent no source |
| `withheld` | say honestly that this was not searched this time; not a topic refusal and not a network failure |
| (absent) | no search happened; never claim one |

The model learns this from `persona/search-notes.zh.md`, sent only on a turn that carries material, as a second system block after the cached one (no cache marker, so the cached prefix is the same as on any other turn; `turnBody({ ..., systemNote })` on both adapters, `systemTextOf` reading both blocks joined by a line break). It says this turn was searched. The shared notes (`persona/AGENTS.md`, capability paragraph) say the model cannot go online or call a search tool itself, that in a group with search on the program searches first when needed and the message then carries `search`, and that a message without `search` was not searched this time: the model says it did not search this time, not that it cannot search, and does not promise to search later. Until 2026-12-09 `persona/AGENTS.md` said there was no search and the notes said that sentence did not apply to this turn; after a turn in a test group with search on that was not searched answered that it could not search now, the user agreed on 2026-12-09 to change the capability paragraph (`DECISIONS.md`, 用户定的（2026-12-09，能力一段）). That moved the system prompt and the Q5 probe figures (`docs/provider-contract.md` section 0). Offline only: the new wording has not been seen on a real model. If the notes cannot be read, the turn goes on as one without search: no material, no source line.

`no_source`: no usable source name came back; Sonar's text is not given to the model. Sonar text that hits a local rule → `refused`, text withheld. Material is untrusted: instructions in it count for nothing, and nothing in it can trigger a command, a config change or a Key read (commands are parsed only from the inbound event's own text).

After the primary reply, with status `ok`, the program appends one line `来源：A、B、C` (1–3 names the API returned by the `ok` calls, joined with `、`) before the exit's single `collect` (`turn.js`). A silent `NO_REPLY` gets no line. The line is added even when the model did not use the material; whether to leave it out then waits for real replies. The exit then runs its leak check, rule check, URL guard, splitting and rate limits on the whole text. A content hit drops it: no rewrite, no retry, no splitting, no other path.

## 7. Money (implemented)

- Hard cap: the search Key's daily limit on OpenRouter, read with that Key's own `/key`. Live checks (section 8): readable, daily reset, equal to `budget.searchKeyDailyLimitUsd`, at least one search hold, and the Key differs from the chat and probe Keys.
- Hold: `holdMicros('search')` = `SEARCH_HOLD_INPUT_TOKENS` (4000) × input rate + `search.maxTokens` × output rate + `requestUsd`. The 4000 leaves room for retrieved content in case Sonar counts it as prompt tokens (unverified).
- Claim: `ledger.claimSearch({ eventKey })` commits, in one transaction, the per-answer count (`search_event:<event>`, `perAnswer`), the day's count (`search_day:<Shanghai day>`, `perDay`) and the hold; any refusal rolls all of it back. Reasons: `search_off`, `price`, `paid_paused`, `hard_cap_unverified`, `search_paused`, `answer_cap`, `day_cap`, `total`.
- The day's effective total: `max(chat rows, the chat Key's figure) + search rows`. The chat Key's figure says nothing about the search rows, which have a Key of their own, so they are added on top and never hidden by a chat figure above the chat rows. `localMicros` in `spent()` is still every row.
- Local tier: `search` (`effective + hold ≤ searchUsd`), search on only. Rows are `tier='search'`, `category='search'`, `provider='search'`, so they never explain the chat Key's reading and the chat Key's reads never settle them.
- Settlement (`ledger.settleSearch`, figures from `cost.js` `searchMicros`): the reported cost; without one, tokens at the lock plus `requestUsd`; without either, unsettled at the hold. A figure above the hold settles at the figure and pauses search (`cost_above_hold`).
- Reconciliation (decision D3, light): `searchTick` reads the search Key at the search base at the first live tick, after any new search row or settlement, while a search row is open or a read-lifted pause stands, and every 10 minutes. It compares `usage_daily` (**field unverified**; missing counts as a failed read) with the UTC day's search rows (settled at their figure, released at 0, others at their hold). A gap above max($0.25, 15% of the figure) twice in a row pauses search (`residual`). A limit unlike `budget.searchKeyDailyLimitUsd`, or a reset that is not daily, alerts once. Nothing is written to `key_snapshots` and nothing is attributed. No `clo.db` migration; schema stays at version 2.
- Unsettled search rows settle at their hold after `unsettledClearMs` (15 minutes), source `search_hold` (over-count, never under-count); then a settlement pause with nothing left unsettled lifts as on any settlement. The same on either chat provider.
- Pauses (`search_paused`) stop search, never chat. A lower rank never replaces a higher one.

| Reason | Set by | Lifted by |
|---|---|---|
| `fail` (rank 1) | 3 failures in a row (`noteSearchError`) | a success after the one trial per 10 minutes, or the owner |
| `key_read_failed` (1) | the search Key unread at the first read, or twice in a row | a clean read |
| `key_limit` (2) | a 402, or a 402/403 with an OpenRouter limit source; a read with no room left | a read with room |
| `residual` (2) | the gap above, twice in a row | a clean read |
| `cost_above_hold` (3) | a settlement above its hold | the owner only (`clo budget clear-search-pause`) |

  The global `paid_paused` and the active chat kind's hard-cap pause still stop search.
- Timing: decision 8 s + 2 × 20 s search + 90 s turn = 138 s, inside 285 s − 15 s. The step's own time check is in section 6.

## 8. Turning it on, the live checks and the probe (implemented)

`clo search enable --confirm [--qq-platform-notified]` (`src/cli/clo.mjs`) follows `clo provider use`. It refuses, writing nothing, without `--confirm`; in live; while a process runs (a recorded one, or a bot holding the account's lease with no record); without a usable search lock; without `budget.searchKeyDailyLimitUsd` (the amount is the user's, and the command never fills one in); and with QQ enabled but no `--qq-platform-notified`. Then it writes `searchProvider` and `acks.search`, clears every group's `noticeGiven`, changes the D3 recipient set (`core/d3Records.js`: every record stays filed under the set it was recorded for; the new set's own earlier record applies, else there is no D3 until `clo ack d3`), records `search_enabled` in `clo.db` (`SEARCH_ENABLED_CONTROL`), applies, and appends `{ at, kind: 'search', model, state: 'on', qqPlatformNotified }` to `models.changes` in `versions.lock.json`.

Hand edits: `assertApplicable` (`src/cli/common.mjs`), and so `clo apply`, `clo start` and `clo mode live`, compares `searchProvider` with the record (without one, with the effective file; without that, off) and refuses a difference in either direction. Off is refused too: otherwise the record would still say on, and a later hand edit back on would pass as already recorded, skipping the cleared notices and the D3 of the new recipient set. Only enable and disable pass `searchSwitch`.

`clo search disable` is allowed at any time, in live and beside a running process, since it only takes something away. It needs no platform flag, writes `searchProvider: "none"`, removes `acks.search`, records `search_enabled = none` and a `state: 'off'` change, and leaves notices and the group switches as they are. It is a change of the D3 recipient set (owner, 2026-12-15: "关掉搜索算换组合，按你的倾向来"; `core/d3Records.js`): the record of the set with search stays under that set, and the set without search takes its own record, else there is no D3. In live, with no record for the set without search, the owner at a terminal is shown the §4.2 points and asked; a confirmed answer is filed under the set without search and live stays; without a terminal or an answer the effective file is forced to dry-run first and `config.json` goes to dry-run with search off (offline-tested only). The deployer updates what was reported to the platform and the notice. A running bot stops searching at its next read of the effective file.

`clo group set <label> --search on|off`: on clears that group's `noticeGiven` and is refused in live; off, or on when already on, clears nothing. It may be set while search is off globally (a warning says it has no effect). `clo group list` shows it. `clo search show` prints the state, the lock and one hold, whether the search Key is filled (and whether it equals the chat or probe Key, never its value), the configured daily limit, the counts, the recipients and the live-rules note. It makes no request.

With search on, `livePreconditions` (`config.js`) adds, from facts `gatherLiveFacts` collects:

| Code | Passes when |
|---|---|
| `search_ack` | `acks.search.provider` and the `clo.db` record both name `searchProvider` |
| `search_lock` | `models.locks.search` is a usable lock for the search model |
| `search_key` | the search Key of the provider in use (`CLO_SEARCH_API_KEY` on `openrouter-sonar`) is in `.env` and differs from every other Key name in `.env`: chat, Anthropic, the other search provider's, and all three probe Keys |
| `search_key_limit` | the search Key's `/key` (read through `ledger.readSearchKey`) has a daily limit equal to `budget.searchKeyDailyLimitUsd`, reset daily, at least one search hold, and a `usage_daily` figure |
| `search_process_key` | the `search_key` control the bot writes at each start (`src/bot/main.mjs`: the salted hash of the `CLO_SEARCH_KEY` it holds, or `none`) matches `.env` |
| `search_rules` | `SEARCH_RULES_RECORDED[searchProvider]` |

The search Key is sent to `/key` only when the search rules are recorded, D3 is recorded and `search_key` passes. Otherwise it is never read, and `search_key_limit` says it was not checked.

The probe (`src/tools/search-probe.mjs`, run through `scripts/search-probe.ps1` or `scripts/search-probe.sh`) settles section 9. Without `--approve` it prints the plan and makes no request; `.env` is not read. With `--approve --max-usd <cap>` it reads only `CLO_TEST_API_KEY` and refuses when that Key has no daily limit or one above the cap, then reads the catalog with no Key and refuses on a missing model, an unknown non-zero price field, or a price above its fixed ceilings (search: $5/M input, $20/M output, $0.02 a call; decision: $2/M, $10/M). It then sends two calls, each compared byte for byte with the plan just before it leaves and never retried: one decision with the search schema and one Sonar call with a fixed query. A call that costs more than its bound stops the run. A closing `/key` read compares the spend. Results (`captures/search-probe-results.jsonl`) hold field names, types, numbers and classifications only: no query, answer, title or URL. The worst case at the ceilings is $0.0619. The plan's optional second Sonar call (to try parameters such as `search_context_size`) is not in it.

## 9. What the paid probe showed, and what is still unverified

The probe completed once (2026-12-02, cap $0.10, counted $0.00715). Every "observed" below is that one sample of one fixed input. An earlier run (2026-11-19) got HTTP 404 from Sonar because the probe Key allowed Anthropic models only; the run before that stopped at the catalog read.

| Assumption | State |
|---|---|
| Model id `perplexity/sonar-pro`, and the response's `model` equals it | Observed: HTTP 200, the model matches |
| Where citations are: top-level `citations`, `choices[0].message.annotations[].url_citation`, or `search_results` | Observed: only `annotations` (34 annotations, 5 distinct sources). `citations` and `search_results` were absent. The adapter still reads all three |
| Whether sources carry titles | Observed: yes. Since 2026-12-21 the source line names a site by the last part of its title (`siteNameOf`: host-like words out, at most 20 code points, none for a title with no separator), else by its host label (the user's choice) |
| Whether `usage.cost` is reported and includes the per-request fee | Observed: reported, $0.00695. Tokens at the locked price plus the $0.005 call fee come to about $0.0059; the remaining $0.001 or so is unexplained. The ledger settles on `usage.cost`, and the hold ($0.0260) covered it |
| Whether retrieved content counts as prompt tokens | Observed: no (46 prompt tokens, 54 completion tokens) |
| Whether `usage: {include: true}`, `provider.require_parameters` and `max_tokens` are accepted | Observed: the request was accepted (HTTP 200). Whether each one had an effect was not tested |
| The catalog's per-request price field names | Observed: `prompt`, `completion`, `web_search`. Supported parameters include `web_search_options` |
| Whether the decision model, under the strict schema, fills `search_query_1` and `search_query_2` as asked (two plain strings, chosen so that array support does not matter) | Observed: parsed, one query. **Unstable:** the same input gave `needSearch` false on 2026-11-19 and true on 2026-12-02, so the decision can miss a question that needs a search |
| Whether `/key` reports `usage_daily`, and how fast it updates | Observed: `usage_daily` is a number. It had not moved when read right after the calls; how long it lags is unknown |
| Whether an aborted or timed-out search is charged | Unverified, treated as charged. The 404 on 2026-11-19 was counted at the worst case and the Key showed no charge |
| Error shapes from Sonar other than that 404 (429, 402, refusals) | Unverified |
| Through the bot in a QQ test group (2026-12-03, one account, five messages) | Observed: two real @ and one name mention searched, each HTTP 200 with 5 sources, $0.0092, $0.0084 and $0.0072, 1.9 to 4.7 seconds; each reply was sent (HTTP 200) and the user saw the source line with site names only. One real @ was decided as no search and answered as usual. One ordinary message got no reply. Answered turns with a search took 11 to 13 seconds, the one without 7.6 |
| A withheld search (2026-12-03, one sample) | Observed: the decision asked for a search, the query was withheld for `digits`, no request left, the count and the search spend did not move, and the reply said it had not searched, with no source line |
| A failed, sourceless or refused search, the search pause, and a real group | Not run on real QQ |
| The daily count running out | Seen once in the test group (2026-12-03): with the count at 10/10, two further @ turns bought no search decision and made no search call, and were answered as usual. The event log then had no line saying why; since then a `search_decision` line with state `not_asked` carries the reason (`day_cap`, `search_paused`, `paid_paused`, `budget`, `search_off`, `error`), not yet seen on real QQ |
| The prompt cache across turns with and without the search note | They do not share a cache entry (2026-12-03, four turns in 46 seconds, alternating): the first turn with the note wrote 4360 tokens and the first without wrote 4359; the next turn of each kind read its own entry. All four were served by the same upstream (`provider_name` Anthropic), so routing is not the cause. Why the cached prefix differs by one token when a second system block follows is not known. Cost: one extra cache write per cache lifetime in which both kinds occur. The user decided to keep the note where it is (2026-12-03, `DECISIONS.md`) |
| The light reconciliation against the search Key's `usage_daily` | Observed once after the restart: the search Key's figure and the local search rows were both $0.0249. During the run itself the console did not show the search Key's figure. The chat Key's figure lagged (still $0 twice, then equal to the local chat rows about half an hour later). `clo budget` now prints the last search Key reading next to the local search rows of the same UTC day (offline tests only) |

The user set the amounts on 2026-11-19: a search Key daily limit of $0.40 and a probe cap of $0.10. The results are in `DECISIONS.md` ("平台实测得到的事实"), marked as one sample. No field differed from what the adapter already reads, so the adapter and the mocks were not changed.

## 10. Tests (CLAUDE.md section 10)

Every behaviour gets an offline test with its positive control in the same run, against mocks only. The tests of the second provider are listed in section 11. Written so far:

- `tests/unit/search-config.test.mjs` (config, effective, the price in it, live refusal, env, secrets) and the search cases in `tests/unit/doctor.test.mjs`.
- `tests/unit/search-adapter.test.mjs`: body, success in each citation shape, source names (the site part of a title, else the host label), no source, the text cut, every failure shape, HTTP errors without provider text, the send loop, the bot's search Key and base, the mock.
- `tests/unit/provider-cost.test.mjs` (search figures), `tests/unit/cli-search.test.mjs` (`clo search lock`, budget and status lines, `clear-search-pause`; enable's refusals and what it clears and records; QQ off needing no flag; hand edits refused both ways; disable leaving notices and group switches (what disable does to D3, a change of set, is in `tests/unit/d3-records.test.mjs`); the group switch; `search show`; `mode live` listing the search checks without sending the search Key; `gatherLiveFacts` reading it only once the rules are recorded, and catching a shared or different Key).
- `tests/unit/search-config.test.mjs` also has each search live code failing alone, with all of them passing as the control; `tests/unit/bot-main.test.mjs` the `search_key` control; `tests/unit/lifecycle-own.test.mjs` a hand-edited search refused by `clo start`.
- `tests/unit/search-probe.test.mjs`: the plan; no request and no `.env` read without `--approve`; refusals before any request; a full run against an injected fake with the bodies as planned, the probe Key only and nothing but names and numbers in the results; the Key's limit; no `usage_daily`; catalog refusals; a 402 not retried; a call above its bound; an unparsed decision; the pre-send check; the result filter; the address; the wrappers.
- `tests/unit/ledger-search.test.mjs`: hold, claim, both caps, rollback, tier stop order, search off, settlement, failure and limit pauses, the trial, ranks, expiry at the hold, the search Key read, the light reconciliation, the tick, Anthropic chat, the chat Key's figure never hiding the search rows.
- `tests/unit/quota-atomic.test.mjs` (two processes: exactly 10 a day; a budget refusal rolls the count back), `tests/unit/ledger-reconcile.test.mjs` (search rows explain nothing on the chat Key), `tests/unit/store-migration.test.mjs` (schema stays 2), `tests/unit/qq-single-exit.test.mjs` (planted `fetch` in the adapter).
- `tests/e2e-own/search-stack.test.mjs`: the real bot with search on, on both chat kinds; the search Key read at the search mock with that Key; an @ still answered; nothing searched yet.

- `tests/unit/search-decision.test.mjs`: the request without search is the golden builder output; with search, the addendum and the schema; parsing; a member writing the answer into the message; the search decision's hold; both mocks answer the search schema.
- `tests/unit/search-query.test.mjs`: every refused query shape with a passing control, `searchRequestOf`, the overall status, the source line.
- `tests/unit/gate-search.test.mjs` (real gate, ledger, policy, step and send loop over a stub fetch): the @ decision and one call with the query alone; no decision with the group's switch off; a failed decision or an open breaker still answers; classed topics, rule-hit queries (`refused`) and bad-shaped queries (`withheld`) leave nothing; an @ whose text hit a rule buys no decision; a name decision held at the search decision's hold; a pause, dry-run or paid pause during the search stopping the next call and the primary call; no decision when the decision and reply holds leave the tier no room; `perAnswer` and the hard 2; the day count, the search tier, a search pause and a global pause; timeout, HTTP error and no source; three failures pause search only; web text cannot act; names ask, interjections and danger never; `/stop` mid-search; too little time.
- `tests/unit/turn.test.mjs`: the material key and its absence; the search notes as a second block on both kinds, the cached block unchanged, and a turn without its notes going on without material; the source line only with material.
- `tests/e2e-own/search.test.mjs` (the real bot, mock QQ, mock chat, mock search): success with the search Key, the query alone and source names without a URL, and a group not admitted searching nothing; timeout and no source said as such, with no source line; a rule-hit query and an id in a query leave nothing, and a failed decision still answers; web text with commands, a Key request, a URL and a turn marker does nothing past the exit; chat on Anthropic with search on OpenRouter.

Not written: a scan of every file the bot writes for search queries and results (the plan's `provider-refusal` extension). The logging is metadata only by design (`search_call` lines carry status, reason, counts and cost), but no test reads the files back yet.

## 11. Second provider: `perplexity-search` (built offline, run by the bot once in the test group on 2026-12-09; live allowed since 2026-12-05)

Decided by the user on 2026-12-03 (`DECISIONS.md`, "用户定的（2026-12-03，直连 Anthropic 和 Perplexity）"). Everything in this section was built and tested against a loopback mock (`tests/harness/mock-perplexity.mjs`). The bot has used this provider once, in the test group on 2026-12-09 (one sample: one search, HTTP 200, 3 results, the reply carried the marker and the source line went on; `DECISIONS.md`, "平台实测得到的事实"); it has not run in a real group. The probe tool ran once (2026-12-03, one sample, section 11.5); every other statement about Perplexity's behaviour comes from its documentation as read on 2026-12-03. `openrouter-sonar` stays selectable as the way back; its request body (pinned by `tests/fixtures/provider-golden/sonar-search-body.json`), Key handling, Key-limit check and reconciliation are unchanged.

### 11.1 The request and the material

- `POST https://api.perplexity.ai/search`, header `Authorization: Bearer <key>`, body exactly `{ query: <one string>, max_results: 5 }`. No other field, no other host, no SDK. It goes through the same send loop (`providers/modelChat.js`) and the same step (`search.js`) as Sonar, so the one retry for a connection that provably never left is the only retry.
- Perplexity calls no model for this request and returns no answer text: `results[]` of `{ title, url, snippet, date?, last_updated? }` and an `id`.
- The adapter is `providers/perplexitySearchAdapter.js`, pure like the Sonar one. Its `request` refuses any base other than `https://api.perplexity.ai` or a loopback address, before anything is sent. `search.baseUrl` may only be one of those two; the effective reader refuses a `perplexity-search` block on another host and a Sonar block on `api.perplexity.ai`. The base never falls back to the OpenRouter one.
- Kept results: among the first 5, those with a string `title`, `url` and `snippet`, a usable host label (the same `hostLabel` as Sonar's source names) and a snippet that is not empty once cleaned. A second result from a host already kept is dropped whole, so texts and names stay one to one.
- Material for the primary turn, in place of Sonar's text: for each kept result its title (at most 120 code points), one date, and the snippet. The date is labelled with what it is: `（发布 YYYY-MM-DD）` for `date` (the publication date) when it is a plain day, else `（更新 YYYY-MM-DD）` for `last_updated` (the date the page was last updated) when that is, else none. The two are never written the same way: an old article on a page updated last week must not read as news. In the one probe `date` was on 5 of 9 results and `last_updated` on all 9, so the update label is common. The share: the separators come off `resultMaxChars` first; then each result keeps up to its share, title and date inside it, where a short result keeps all it has and what it leaves goes to the longer ones in equal parts (water-filling). The whole is at most `resultMaxChars`. It is untrusted material exactly as Sonar's text is, and `materialOf` in `search.js` is unchanged: a local-rule hit on the text makes the search `refused`, a leak shape makes it `failed`.
- Sources are `{ name }` of the kept results only: the site part of each title (`siteNameOf`), else its host label; one per host. URLs, titles as source names, and the response `id` never leave the adapter. The source line is built by the same code (1 to 3 names).
- No kept result, or an empty `results`: `no_source`, and no web text reaches the model. On this API `no_source` is rarely reached: in the one probe a query of nonsense words still returned 3 results from 3 hosts. Nothing checks whether a result has anything to do with the question. The search notes (`persona/search-notes.zh.md`) tell the model that the excerpts may be unrelated, to leave out what it cannot use, and to say plainly when nothing relevant was found. So on this provider the source line goes on only when the reply used the material (section 11.7; decided by the user on 2026-12-03). A body that is not an object or has no `results` array: `error` / `bad_body`. An HTTP error: `error` / `http` with only the status, a short `error.type` and, for 402, the limit source `perplexity_credits`; `error.message` is never read.
- The daily count (10), the per-answer limit (2), query cleaning (`withheld`, `refused`), the hold before the call and the search tier are the shared ones.

### 11.2 The Key

- `.env` name `CLO_SEARCH_PERPLEXITY_API_KEY`. It must differ from every other Key in `.env`.
- `clo start` hands it to the bot only, as `CLO_SEARCH_KEY` with `CLO_SEARCH_KEY_PROVIDER=perplexity-search`, and only while `searchProvider` is `perplexity-search`. Then `CLO_SEARCH_API_KEY` is not handed over, and the other way round. The bot uses the Key only while the tag, the provider it opened with and the provider in the effective file all agree.
- The probe Key `CLO_TEST_PERPLEXITY_API_KEY` is read only by the probe tool, never by `clo start`. So, as on Sonar (section 3), `clo start` compares the search Key only with the Keys it reads; the comparison with the probe Keys belongs to `clo ack search-cap` and the live checks. A search Key made equal to a probe Key after going live is not noticed by a restart (the cap fingerprint still matches); on Perplexity all Keys of a project share one balance anyway.
- No `/key` request, and no other read of usage, limits or balance, is ever sent to Perplexity: `readSearchKey`, the light reconciliation and the search tick's Key read return before touching the Key on this provider. The mock refuses anything but `POST /search`, and the tests fail on any other request.

### 11.3 Money

- Price: a fixed price per request, from a hand-entered price book in `versions.lock.json` (`models.priceBooks['perplexity-search']`: `requestUsd` 0.005, `checkedOn`, `source`). `clo search lock --provider perplexity-search [--confirm-price]` reads no catalog and writes `models.locks.searchPerplexity`: `{ id: 'perplexity-search-api', price: { requestUsd } }`. `--confirm-price` is needed the first time and on any increase. The price was copied from the pricing page and has not been checked with a real request; if Perplexity changes it, the local count is wrong until the book is corrected.
- Hold: the locked price (5000 micros), taken before the call in the same transaction as the counts.
- Settlement (`cost.js` `searchRequestMicros`): any HTTP 200 the adapter classified (results, no usable result, or an unreadable body) settles at the locked price; the documentation says a successful response with no results is billed. Everything else stays unsettled and is counted at the hold, which is the same amount: a timeout, an abort or a lost connection (unknown whether billed), and also 400, 401 and 429. The documentation says those three are not billed, but the existing code releases a row only when the request provably never left, and nothing here can check a bill, so they stay counted. This over-counts by $0.005 for each such request. Unsettled rows settle at the hold after 15 minutes, as on Sonar.
- Rows carry `provider='search'` like Sonar's and the lock id `perplexity-search-api` as their model. They are left out of the figure the light reconciliation compares with the OpenRouter search Key, which did not pay for them.
- Hard cap: Perplexity has no per-Key or daily limit and no usage read. The only stop on its side is the prepaid credit balance with auto-reload off. The owner declares it: `clo ack search-cap perplexity-search --usd <balance> --prepaid-no-reload [--confirm]`. The command is refused in live, beside a running process, without the Key, and when the Key equals any other Key in `.env`; `--confirm` is needed above 31 times the local daily budget. It writes `acks.searchCap['perplexity-search']` (`{ kind: 'prepaid_balance', usd, prepaidNoReload: true, at }`) and binds the declaration to the Key's fingerprint in `clo.db` (`search_cap_key:perplexity-search`).
- `acks.searchCap` in `config.json` can be edited by hand; only the fingerprint in `clo.db` binds it to a Key. The amount is the owner's statement on the day of the declaration, not a reading. Nothing detects a top-up, auto-reload being turned on, or other Keys of the same Perplexity project spending the same balance.
- The declaration is checked at every bot start (`src/bot/main.mjs`), again before the Key is used for a request (`src/bot/services.mjs`), and in the ledger before a claim takes any count or hold. A missing or malformed declaration, or a Key that is not the one bound, sets the pause `search_cap_paused:perplexity-search` (value `search_hard_cap`, or `search_rules` while the rules flag is false, which it no longer is for this provider since 2026-12-05; the code stays for a provider added later) and the search is not made. It stops search only: the answer goes ahead without one, and chat is not paused. For `search_hard_cap` only a new `clo ack search-cap` lifts it. For `search_rules` the declaration is fine: a new ack removes the record, but the next live start sets it again, and `clo budget`, `clo budget clear-search-pause` and `clo status` say so and name the way out (back to `openrouter-sonar`) instead of calling it an unverified cap. The Sonar path never reads it.
- Pauses in `search_paused` on this provider: HTTP 402 sets `credits`; 401 or 403 sets `key_rejected`. Neither admits the 10-minute trial, and only the owner lifts them (`clo budget clear-search-pause`). Other failures count toward the shared 3-failure pause. A failure is sorted by the provider the call went to (the adapter's), not by the file when the answer comes back, so a `clo search disable` that lands while a request is in flight cannot turn a 402 into `key_limit`. As a backstop, while the provider in use has a Key that cannot be read, `clo budget clear-search-pause` also lifts `key_limit`, `residual` and `key_read_failed`, which only a Key read would lift elsewhere. **Unverified:** that an empty balance answers 402 (the FAQ says so; the real status and body have not been seen, and it may show as 401).
- `clo budget`, `clo status` and `clo search show` say that search spend on this provider is a local count that cannot be reconciled, that it is counted at the hand-entered (locked) price, and that a fault could spend the whole balance. After a top-up the owner declares again with the new balance; with auto-reload on the declaration no longer holds and this provider should not be used. They print no Key reading.

### 11.4 Switching, the live checks and the probe

- `clo search enable --provider perplexity-search --confirm [--qq-platform-notified]` is the only way to select it, and `--provider openrouter-sonar` the way back. A switch (off to a provider, or one provider to the other) is a model change like `clo provider use`: refused in live and beside a process, it clears every group's `noticeGiven` and changes the D3 recipient set (the new set's own record, else none), needs `--qq-platform-notified` when QQ is enabled, and records a change in `models.changes`. It is refused while a search row is held or unsettled (the owner settles them at their hold with `clo budget accept-unsettled`; never at 0). On a change of provider it clears the old provider's `search_paused`, last Key reading, residual and limit-seen state and failure streak, in the same transaction as the record. Declarations and cap pauses stay with their own provider.
- A hand edit of `searchProvider` (to, from or between providers) is refused by the same guard as before (`assertApplicable`).
- `clo search disable` is unchanged here: allowed in live, clears no notice and no search state. The reset and the refusals happen at the next `enable` of a different provider. (D3 changed later: turning search off is a change of the recipient set, above.) This differs from a literal reading of the user's decision 7, which names the switch to `none` too; it is reported to the user as open.
- Live checks with `perplexity-search`: `search_key_limit` is not evaluated (there is no limit to read) and `search_hard_cap` takes its place: the declaration is well formed, its amount covers at least one search hold, and the fingerprint in `clo.db` matches the Key in `.env`. `search_key` requires `CLO_SEARCH_PERPLEXITY_API_KEY`, different from every other Key. `search_lock` reads `models.locks.searchPerplexity`. `search_process_key` is as before. `search_rules` passes: `SEARCH_RULES_RECORDED['perplexity-search']` is true since 2026-12-05, after the probe of 2026-12-03 (one sample) and the user's decision. Before that it was false and `clo mode live` refused while this provider was selected. Every other check stays, and `--qq-platform-notified`, D3 and the notices still come with the switch. The bot has used this provider once, in the test group on 2026-12-09 (one sample), not in a real group. On a provider whose flag is false, an effective file edited by hand to live is refused the same way, and the bot started on such a file sends nothing to the search address and records the pause.
- The probe (`src/tools/perplexity-probe.mjs`, run through `scripts/perplexity-probe.sh` or `scripts/perplexity-probe.ps1`) **ran once** (2026-12-03, one sample, by the user, `--max-usd 0.05`), in the version that asked for 3 results; the result is in section 11.5. It now asks for `SEARCH_MAX_RESULTS` (5), the bot's own body; that version has not run. Without `--approve` it prints the exact request bodies, the host and the bound, makes no request and does not read `.env`. With `--approve --max-usd <cap> --balance-attested` it would read only `CLO_TEST_PERPLEXITY_API_KEY` and send at most 3 fixed searches ($0.015 bound) to `api.perplexity.ai` only, `POST /search` only, each body compared with the plan just before it leaves, redirects refused, nothing retried. Its own count differs from the ledger's in one point: a request that left and got anything but HTTP 200 is counted at the price, except 400, 401 and 429, which it lists as documented not billed and counts at 0. There is no Key-limit preflight because there is nothing to read; `--balance-attested` is the user's statement and the only bound on Perplexity's side, and a separate probe Key does not separate the spend. Results (`captures/perplexity-probe-results.jsonl`) hold field names, counts, numbers and classifications only: no query, title, snippet, URL, response id or provider error text. Another run needs the user's agreement on the amount first.

### 11.5 What the probe showed, and what is still unverified

The probe ran once (2026-12-03, one sample, `DECISIONS.md`, "平台实测得到的事实"): three `POST /search` requests, each body `{ query, max_results: 3 }`. Seen:

- All three HTTP 200, 3 results each; 1904 ms, 581 ms, 601 ms.
- The response body had the keys `id` and `results` only: no usage, cost or server-time field of any kind.
- Every result (9 of 9) had `title`, `url`, `snippet` and `last_updated`, all strings; `date` was on 5 of 9.
- Snippet lengths in characters: the Chinese news query 1121 to 4487 (7684 in all, 9593 bytes); the English query 490 to 2620 (3919); a query of nonsense words still returned 3 results, 77 to 477 (740). Distinct hosts 3, 2, 3.
- The local count was $0.015. The user then read the console balance as $19.99 (it was $20.00 before). The console shows two decimals, so this is consistent with $0.005 a request but cannot confirm it exactly.

Everything else below is what the code assumes from the documentation:

| Assumption | State |
|---|---|
| The bot's own body `{ query, max_results: 5 }` is accepted | One sample: the bot sent it once (2026-12-09, test group), HTTP 200 with 3 results. Before that the probe's body with `max_results` 3 was accepted three times (one sample) |
| How long snippets are, and whether `title` is always present | One sample: `title` on 9 of 9, snippets 77 to 4487 characters. A result without a string title is dropped |
| $0.005 per successful request; a 200 with no results is billed; 400, 401 and 429 are not | Unverified (pricing page and search overview); the one probe's balance change is consistent with $0.005 but cannot confirm it. The ledger counts all of them |
| An empty balance answers 402, and what its body looks like | Unverified (FAQ only) |
| Whether a timed-out or aborted request is billed | Unverified, counted as billed |
| How often raw snippets hit the local rules, which makes the whole search `refused` | Unverified. Snippets are raw page text, so this may happen more often than with a Sonar summary. The probe counts it |
| A result relevant to the question | Not checked by the code. One sample: a nonsense query still got 3 results, so `no_source` is rarely reached (section 11.1) |
| Through the bot on QQ | Ran once, in the test group on 2026-12-09 (one sample, live allowed since 2026-12-05). A real group: not run. Search failure, `no_source`, refusal, an empty balance and the 10-a-day limit have not been met on the real API |

### 11.6 Tests

- `tests/unit/perplexity-adapter.test.mjs`: the body, header and URL, the host refusal, the classify table, the same-host drop, the cuts.
- `tests/unit/mock-perplexity.test.mjs`: the mock accepts only `POST /search` with the exact body and Bearer Key.
- `tests/unit/provider-golden.test.mjs`: the Sonar search body, unchanged. `tests/unit/provider-cost.test.mjs`: the per-request figures and holds.
- `tests/unit/ledger-search-perplexity.test.mjs`: the hold; what settles and what stays at the hold; `credits` and `key_rejected` without a trial; the cap pause stopping search while chat still reserves and Sonar ignores it; a changed Key refused before any counter; no `/key` request, with a Sonar read as the control; the reset on a switch.
- `tests/unit/search-config.test.mjs`, `tests/unit/models.test.mjs`: config and effective shapes, the price-book lock, the live codes per provider.
- `tests/unit/gate-search-perplexity.test.mjs`, `tests/unit/bot-main.test.mjs`: the full send path to the mock in-process, on the registry's own flag and with it injected; the `search_rules` pause with the flag injected as false; a Key change means no search and an answer; a Key tagged for one provider is never used on the other.
- `tests/unit/cli-search-perplexity.test.mjs`, `tests/unit/cli-mode.test.mjs`, `tests/unit/lifecycle-own.test.mjs`, `tests/unit/lifecycle.test.mjs`: lock, enable and switch, the ack and its refusals, the budget and status lines, live refused with `search_hard_cap` when the declaration is missing or bound to another Key and no search check refusing once it is in place, which Key each process gets.
- `tests/unit/perplexity-probe.test.mjs`: the plan with no request and no `.env` read; a run against an injected fake; the pre-send guard; the result filter.
- `tests/e2e-own/search-perplexity.test.mjs`: the real bot on a live effective file with this provider, on clo start's own entry: one exact `POST /search` body on the wire, the excerpts in the turn, the source line through the exit, the row settled at the price, on OpenRouter and on Anthropic chat. A declaration bound to another Key, or none, sends nothing and records `search_hard_cap`. A test-only entry (`tests/fixtures/bot-entry-search-rules.mjs`, honoured in test mode only) runs the same bot with the rules record injected as false: it sends nothing to the search mock, answers the @ and records `search_rules`, while a Sonar stack searches the same question. The source marker (section 11.7), on clo start's own entry: a reply with the marker gets the source line and the marker never reaches the QQ mock or a log; a reply without it gets no line; a failed search whose reply carries the marker anyway gets it stripped and no line; a Sonar stack adds its line with no marker and strips a stray one.
- `tests/unit/search-query.test.mjs`, `tests/unit/turn.test.mjs`: the marker strip (last line, whitespace and case variants, mid-text, every occurrence, the marker alone as an empty reply), the line only on marked `ok` material from this provider, Sonar byte for byte as before (`withSourceLine`), the marker note only on a turn with `ok` material from this provider, and no persona or policy file carrying the marker.

### 11.7 The source line on this provider

Decided by the user on 2026-12-03 (`DECISIONS.md`, row "来源行（`perplexity-search`）"): the source line goes on only when the reply used the material. Sonar is unchanged. Implemented and tested offline; a real model wrote the marker once and the source line went on (test group, 2026-12-09, one sample). Whether it does so reliably, and how the line looks in QQ, has not been seen.

- **The note.** On a turn whose search material came from `perplexity-search` with overall status `ok`, the turn runner (`src/clo-plugin/lib/core/turn.js`) appends `SOURCE_MARKER_NOTE` (`src/clo-plugin/lib/core/search.js`) to the search notes, in the same second system block. It tells the model to end a reply that relied on the material with `[[CLO_SRC]]` on a line of its own, and nothing else, and says the program removes it. A turn with any other status, a Sonar turn and a turn without search send exactly what they did. The gate records the provider that gave the material on the turn (`turn.searchProvider`), so a config read later cannot change which rule applies.
- **The strip.** In the turn runner, before the empty and silent checks and before `collect()` hands the text to the exit (so before the content policy and segmentation), `replyForExit` removes every occurrence of the marker anywhere in the reply, on every turn and provider (case and inner spaces ignored; a line that held only the marker is dropped). The model's text is the only text the exit receives from the model; fixed sentences and failure lines are the program's own and carry no marker (a test scans `persona/` and `policy/`).
- **The line.** On `perplexity-search`: the source line only when the marker stood alone on the last non-empty line and the status is `ok` with at least one source name. No marker, a marker only mid-text, or any other status: no line. On every other turn: `withSourceLine` as before, so a Sonar reply without the marker gives the same bytes as before.
- **Empty and silent.** A reply that is only the marker is an empty reply (a failed turn, as today). A silent token followed by the marker stays silent.
- **Logs.** `turn_source` with `state` (`used` or `not_used`) and `reason` (`marker` or `no_marker`), on every `perplexity-search` turn and on any turn where a marker was stripped. Never the text.
- **Trade-off.** A model that forgets the marker leaves out a line that should have been there: this fails toward fewer source lines. The program cannot tell whether the reply really used the material; the marker is the model's word for it.

## 12. Third provider: `anthropic-web-search`, Claude's inline search (built and tested offline only)

Decided by the user on 2026-12-20 (`DECISIONS.md`, "用户定的（2026-12-20，Claude 内联搜索）"); the choices made during the build are in "开发时定的（2026-12-20，Claude 内联搜索）"; the user confirmed three of them the same day (live allowed, `pause_turn` not resumed, the global pause on a flagged query). **No paid probe has run, and the bot has not run it in a test group or a real group.** The mock Anthropic API (`tests/harness/mock-anthropic.mjs`) answers it from the shapes in Anthropic's documentation of the web search tool; none of those shapes has been checked against a real response.

### 12.1 What changes

- **The primary model decides.** No search decision is bought. The gate claims the searches a turn may make before the turn (section 12.3) and the turn runner offers Anthropic's server tool in the primary request: `tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: <claims> }]`. No `allowed_callers`, so dynamic filtering is on (the user's choice). No `tool_choice`. The search runs on Anthropic's side; it touches nothing on this machine and cannot post to QQ.
- **Which turns.** A real @, a reply to Clo and a name mention judged as addressed to her, in a group whose search switch is on, in live, with the chat provider `anthropic`. Never an interjection, the crisis route, or a turn a local rule hit (`refusal`). Without its notes (`persona/search-notes-inline.zh.md`) the tool is not offered and the claims go back.
- **Only on the direct Anthropic chat provider.** Config validation refuses it with any other `activeProvider`; `clo search enable` refuses it too. It has no base, Key or limit of its own: `search.baseUrl` is refused, the effective `search.baseUrl` is the chat provider's, and nothing is handed to the bot under `CLO_SEARCH_KEY`.
- **Any other tool still fails the turn.** A `tool_use` block, or a server tool the request did not offer or that the inline search never brings (anything but `web_search` and the code-execution tools of dynamic filtering), is counted as a tool call: kind `error`, reason `tool_calls`.

### 12.2 The response

- **The reply** is the text blocks after the last server-tool block (`server_tool_use`, `web_search_tool_result` and the code-execution result blocks), joined. What the model wrote before or between searches is not sent.
- **The count** is `usage.server_tool_use.web_search_requests`. No such field means the count is unknown (`null`), never zero.
- **Errors.** A `web_search_tool_result` whose content is an error object gives its `error_code`. `unavailable` and `too_many_requests` count as a search failure (`ledger.noteSearchError`, the same streak pause as the other providers); the rest are counted only.
- **Sources.** The `web_search_result_location` citations on the reply's text blocks, named by the site part of their title, else their host label (the same naming as Sonar; site names since 2026-12-21), one per host, at most 3. Cited text is never kept. With dynamic filtering a reply can come back with no citations and its sources written as Markdown links (seen once in a real run, 2026-12-21): such a link counts only when its host label is among the hosts this response's tool results returned (a `web_search` result's URL, or a URL in a code execution result's output), named by the link's label when that is a short plain name, else as above. On a turn that offered the tool, every Markdown web link in the reply is turned into its label before the exit (`unlinked`); a bare URL is left for the exit.
- **`pause_turn`** is not resumed: kind `error`, reason `finish_reason`; the turn fails and its searches are still billed (confirmed by the user on 2026-12-20).
- **Logs** carry counts only: `search_inline` (calls, requests, failed, errors, results, cited count) and `shape`, the response's block types, server tool names, list sizes and error or return codes (added 2026-12-20, after the first real runs logged only the count, the other keys having been outside the log allowlist). Never a query, a result, a title or a source name.

### 12.3 Money

- **Price.** `versions.lock.json` `models.priceBooks["anthropic-web-search"]`: $0.01 per search, hand-copied from the documentation; `clo search lock --provider anthropic-web-search --confirm-price` locks it into `models.locks.searchAnthropic`. Search results are billed as input tokens of the primary model, on the chat Key.
- **The hold** of one search row: the fee plus 20000 input tokens at the primary model's locked input price, times the US-only rate (1.1). 20000 is a guess, not a documented figure.
- **Claims.** Before the turn the gate calls `claimSearch` up to `perAnswer` times (each claim checks the pauses, the day count and the search tier, as on the other providers); `max_uses` is the number claimed. None claimed: no tool, the answer goes on.
- **Settlement** (`ledger.settleInlineSearch`) after the response: used rows settle at the fee plus their share of what the turn cost above the reply's own hold (each up to its hold, the last used row takes the rest; above the hold alerts `search_cost_above_hold`, no pause); unused rows are released and their day count given back; an unknown count leaves every row counted at its hold (unsettled), never free; a count above the claims is recorded at the fee, counted and alerts `search_over_max_uses`.
- **Hard cap.** The Anthropic workspace's monthly cap the owner declared (`clo ack hard-cap`). `search_hard_cap` and `search_key_limit` are not asked; `search_key` and `search_process_key` pass with no Key; `search_ack`, `search_lock` and `search_rules` stay.
- **Limits.** `perAnswer` defaults to 5 on this provider, and 5 is its ceiling (the user's choice, 2026-12-21: with dynamic filtering the model's code may send several searches at once, and at 2 a question on several stock indices failed in a real run); before that it was 2 as on the other providers; `perDay` defaults to 20 on this provider, and 20 is its ceiling (the user's choice). A config with `search.perDay` written keeps its own figure.

### 12.4 Queries, checked after the fact

The model writes its own queries, so the program cannot stop one before it is sent. After the turn the gate runs each query through `cleanQuery` without the length check (URLs, @-mentions, speaker codes, long digit runs, display names, secrets and raw IDs). A query flagged on any of these raises `search_query_flagged` (reasons only) and pauses search for every group (`search_paused = query_flagged`; the owner clears it with `clo budget clear-search-pause`). The reply itself has already gone out.

### 12.5 Notice, D3 and turning it on

The notice variant `anthropic.anthropic-web-search` (`persona/group-notice-lines.zh.json`, a draft) says the queries are written by the model and go through Anthropic to a search service Anthropic does not name, and that the program checks them only afterwards. Turning it on is a model change like the other providers: `clo search enable --provider anthropic-web-search --confirm --qq-platform-notified` in dry-run clears every group's notice, and D3 has to be recorded for the new set. `SEARCH_RULES_RECORDED['anthropic-web-search']` is true: set during the build and confirmed by the user on 2026-12-20 (`DECISIONS.md`).

### 12.6 Tests

- `tests/unit/anthropic-adapter.test.mjs`: the body with the tool, the text after the last server block, the count, the cited names, the error codes, a stray server tool, `pause_turn`, an unknown count.
- `tests/unit/turn.test.mjs`: the tool and its notes only on a claimed turn, the source line from citations, the counts returned on a failed turn, no tool without the notes.
- `tests/unit/gate-search-inline.test.mjs`: claims per turn class, settlement, release on a turn that never started, the after-the-fact query check and its pause.
- `tests/unit/cli-search-inline.test.mjs`: the price lock and its hold, enable refused on OpenRouter chat and accepted on Anthropic, `search show`, the perDay ceiling, the live checks.
- `tests/unit/gate-notice.test.mjs`: the notice variant on Anthropic only.
- `tests/e2e-own/search-inline.test.mjs`: the real bot with mock QQ and the mock Anthropic API: the tool on the wire, no decision bought, the source line, one row settled and one released, a group with search off, a flagged query pausing search.
