# Clo group-chat build: frozen design contract

Date: 2026-11-02. Scope: plan Q1 + Q2, group chat only. Audience: the implementers working in parallel on disjoint files.

"The plan" below means the plan approved at the start of the project, and "the research" means its research notes. Neither is in this repository. Where this document relies on them, it states the rule itself.

Precedence: `DECISIONS.md` and the review notes in `docs/wiring-trial.md` override the plan. This document applies them. If it conflicts with a hard constraint in the task, the constraint wins and the implementer reports the conflict.

When this was written, nothing here had run on real QQ or real OpenRouter. `DEPLOYMENT.md` says what has run since. Offline tests prove wiring, not platform behaviour.

**One runtime now.** This contract was written for the OpenClaw Gateway, which was the default (`runtime: 'openclaw'`) until 2026-12-13, when OpenClaw was removed on the owner's decision of 2026-12-12 (`DECISIONS.md`); the last commit that had it is tagged `openclaw-last`. The default is now the second runtime, `runtime: 'own'` (`src/bot/main.mjs`, `core/turn.js`, `core/providers/modelChat.js`), and it is the only one: it replaces the host with the project's own process; see [own-runtime.md](own-runtime.md). It has run offline, with mock QQ and a mock model, twice against real OpenRouter in the paid probe (two turns through the turn runner and its client, no QQ, gate, exit or ledger; see `DEPLOYMENT.md`), and on real QQ in one test group only (Q3, Q4, Q6 and Q7 on 2026-11-17, one or two messages each); no real-group acceptance has been done on it, and it has never connected to real QQ on Windows. The chapters, lists and test maps that described only the host (the host assumptions of §0, the host files in §1, the host column and the host's command probe in §5.4, the host's send surface and notice filter in §6, the rendered `openclaw.json`, host wiring and hooks, the host suite in the test map, the host harness, the host deviations of §11, and the host-only entries of the "Contract changes" log) are cut down to short paragraphs marked **Host (deleted)** that point at the tag, where the old text is; every file list here names only files that exist now. Data shapes, durable state, the gate, the exit and the persona rules still hold; where a sentence there still names a host function (`deliver`, `dispatchTurn`, `hostError`), it is the name the shared code keeps. The entries left in the "Contract changes" log at the end are history: most were made while the host existed and were observed with mocks on the real Gateway, never redone on the own runtime unless a line says so. The own runtime's deltas are under "From the own runtime" at the end.

## 0. Assumptions and open items

| # | Assumption | Basis | If false |
|---|---|---|---|
| A6 | Send response has `ext_info.ref_idx` and it equals later `ref_msg_idx` verbatim | SDK type only. The Q0b capture recorded only `hasId` | Reply-to-bot never fires; those messages stay `ordinary`. `status` prints `botRefsSeen`. Check at Q6 |
| A8 | SQLite WAL on the project path works under the private Node | `node:sqlite` opened on `:memory:` under 24.22.2 (SQLite 3.53.4), WAL on disk not run | `unit/store` fails. Report; do not silently drop durability |

**Host (deleted).** A1 to A5 and A7 were assumptions about the OpenClaw host: when its `inbound.run` resolved, whether a buffering `deliver` stopped its required-reply retry, its system-prompt hook, its inbound history, its `model.usage` event and its standalone `/new` and `/reset`. They went with the host; the rows and what was observed of them are at tag `openclaw-last`. The own runtime has none of these surfaces: one request per turn, built and settled by the project's own code (see "From the own runtime").

Open items that block `live` and that code cannot resolve:
- **D3 (§4.2) is each deployer's decision (`DECISIONS.md`).** The deployer records it with `clo ack d3`, or types it when `clo mode live`, `clo upgrade` or `clo setup` asks at a terminal (the §4.2 points, then an exact `y`; never without a terminal; offline-tested only), and the program does not judge it. `clo mode live` refuses until it is recorded (§7.3). It is kept per recipient set (chat kind and host, primary and decision model ids, search provider with its model and host; `core/d3Records.js`, owner decision of 2026-12-15): it can be recorded only while the set is settled (models locked and matching the config), and is filed under exactly that set; any change of the set (model, provider, search on, off or switched, an upgrade with other recipients) leaves every record under its own set, and the new set's record applies, else there is no D3; a switch back to a set recorded before applies that record again with no question; `clo d3 list|forget` show and delete records.
- `qq.maxPartChars` is provisional at 1500. Q0b did not measure it.
- A half-open socket (no close frame) is not detected beyond what the SDK does. The plan's REST liveness probe and in-process rebuild are deferred; Q9 (TQ20) decides whether they are needed.

## 1. Files and owners

A file has one owner. Only the owner edits it. A non-owner needing a change asks; it does not patch. If a dependency is not on disk yet, stub it inside your own test against the signatures in §3. Paths are relative to the project root; `lib/` means `src/clo-plugin/lib/`.

### CORE

```text
lib/core/store.js          SQLite, events, sends, interject log, counters, control, alerts, recovery
lib/core/config.js         paths, business config, validation, effective reader, live preconditions
lib/core/ledger.js         reservations, settlement, tiers, key reconcile
lib/core/contentPolicy.js  rules, normalization, leak check, crisis route, sentinels, fixed lines
lib/core/models.js         selector, catalog validation, prices, hold arithmetic
lib/core/render.js         workspace files and the system prompt
lib/core/ids.js            hmac keys, session peer id, day and hour buckets, quiet hours, crashpoint
lib/core/log.js            whitelisted JSONL event log
lib/core/images.js         pictures: the switch, the hosts, the notes, the states
lib/core/tone.js           a group's tone: the switch and the playful text
persona/SOUL.md  persona/IDENTITY.md  persona/AGENTS.md  persona/examples.md
persona/group-notice.zh.md  persona/CONTENT-POLICY.md  persona/policy-lines.zh.json
persona/decision-prompt.zh.md
policy/rules.json  policy/crisis-route.json
policy/self-test-ok.zh.txt  tests/fixtures/policy-hit.zh.txt
tests/fixtures/claude-md-7x.sha256  tests/fixtures/render/
tests/unit/store.test.mjs  ledger.test.mjs  ledger-reconcile.test.mjs  quota-atomic.test.mjs
tests/unit/content-policy.test.mjs  policy-render.test.mjs  config.test.mjs  render.test.mjs
models.test.mjs  qq-identity.test.mjs  qq-redaction.test.mjs
```

### GATE

```text
lib/core/gate.js           G0-G16 orchestration, classify()
lib/core/decision.js       direct decision fetch and validation
lib/core/window.js         per-group serial queues, addressed lane, 4 s window, concurrency cap
lib/core/rules.js          pure local rules: cooldown peek, quiet hours, noise, flood, caps
lib/core/context.js        in-memory ring buffer, pseudonyms
lib/core/commands.js       owner command parsing and local handling
tests/fixtures/inbound.mjs
tests/unit/classify.test.mjs  gate-identity.test.mjs  gate-commands.test.mjs  gate-limits.test.mjs
tests/unit/window.test.mjs  decision-policy.test.mjs  rules.test.mjs  prompt-injection-policy.test.mjs
tests/seam/policy-pregate.test.mjs  seam/failure-line.test.mjs  seam/qq-replay.test.mjs
```

Seam tests run real gate, store, ledger, policy and exit in one process against `mock-qq`, with a fake `dispatchTurn`. They need CORE and CHANNEL on disk, so they go green last.

### CHANNEL

```text
lib/channels/qq/connection.js  normalize.js  imageFetch.js  imageShrink.js  imageShrinkWorker.js  jpegCodec.js  exit.js  lease.js  restartCap.js  startup.js  text.js
tests/harness/mock-qq.mjs  mock-openrouter.mjs  net-guard.mjs  own.mjs
tests/fixtures/qq-events.mjs  tests/fixtures/single-exit-offenders/
tests/unit/normalize.test.mjs  qq-send-results.test.mjs  qq-passive.test.mjs  qq-policy-exit.test.mjs
tests/unit/qq-single-exit.test.mjs  qq-exit-runtime.test.mjs
tests/e2e-own/qq-load.test.mjs  qq-lifecycle.test.mjs  qq-group-reply.test.mjs  qq-prompt-observation.test.mjs
tests/e2e-own/tool-list.test.mjs  qq-commands.test.mjs  qq-identity.test.mjs  qq-outbound-closed.test.mjs
tests/e2e-own/qq-multi-payload.test.mjs  policy-sentinel.test.mjs  provider-refusal.test.mjs
tests/e2e-own/qq-interject.test.mjs  qq-crash-matrix.test.mjs  qq-settlement.test.mjs
tests/e2e-own/qq-prompt-privacy.test.mjs  qq-context.test.mjs
```

`tests/e2e-own/` has more files than listed here.

**Host (deleted).** The plugin entry and manifest, the host's channel files (dispatch, hooks, host services, the inert tool, host notices), the host's `openclaw.json` validator test, the Gateway harness and the host suite `tests/e2e/` were deleted with OpenClaw on 2026-12-13; the lists above held them until then, and they are at tag `openclaw-last`. The bot's own files are `src/bot/main.mjs` and `src/bot/services.mjs`.

### OPS

```text
src/cli/clo.mjs  src/cli/lifecycle.mjs  src/cli/doctor.mjs  src/cli/status.mjs
scripts/_env.ps1  start.ps1  stop.ps1  status.ps1  doctor.ps1  clo.ps1
config.example.json  .env.example  README.md  DEPLOYMENT.md
tests/unit/script-bans.test.mjs  cli-mode.test.mjs  cli-group.test.mjs  cli-model.test.mjs
tests/unit/doctor.test.mjs  lifecycle.test.mjs
```

Do not touch: `CLAUDE.md`, the plan, the research notes, `src/tools/qq-listener.mjs`, `src/tools/qq-send-probe.mjs`, `captures/`, `.env`, `.runtime/q0-salt`, `.runtime/q0b-dm-target`, `scripts/q0-*.ps1`. `scripts/setup.ps1` stays as is. `src/tools/qq-shape.mjs` stays unused by the build. No new npm packages. `tests/unit/qq-single-exit` may import `acorn` from `tests/tooling/node_modules` (a test-only package with its own lockfile, installed by `scripts/setup.sh --tests`; not a runtime dependency). *(History: it came from `.runtime/pkg/node_modules`, installed with OpenClaw.)*

## 2. Data shapes

### 2.1 InboundEvent (`normalize` output, memory only, holds raw IDs and text)

A `direct` event holds raw IDs and nothing else of the message: `normalize` builds it from `id`, `timestamp` and `author` alone, so `text` and `body` are empty, `placeholders` is empty, and `refMsgIdx`, `msgIdx` and `msgType` are null (§5.1a).

```js
{
  kind: 'group' | 'direct',
  eventType: 'GROUP_AT_MESSAGE_CREATE' | 'GROUP_MESSAGE_CREATE' | 'C2C_MESSAGE_CREATE',
  messageId: string,            // raw.id, exact case
  conversationId: string,       // group_openid or user_openid, exact case
  senderId: string | null,      // member_openid or user_openid, exact case
  senderIsBot: boolean,         // raw.author.bot === true
  text: string,                 // tags removed, trimmed, placeholders appended; never contains <@...>
  body: string,                 // the person's own words, without placeholders: what commands and pair codes are read from
  hasUserText: boolean,         // text remains apart from placeholders
  placeholders: string[],       // '[图片]' '[语音]' '[视频]' '[文件]' '[非文字消息]'
  timestampMs: number | null,   // Date.parse(raw.timestamp); null when invalid
  receivedAt: number,
  isRealAt: boolean,            // see §5.2
  mentionsAll: boolean,         // some scope==='all', or a <@all> tag
  mentionsOther: boolean,       // a scope==='single' mention with is_you!==true
  ambiguousMention: boolean,    // a mention with bot===true and is_you!==true. Logged, never a signal
  refMsgIdx: string | null,     // 'ref_msg_idx=' value from message_scene.ext[], verbatim
  msgIdx: string | null,        // 'msg_idx=' value from message_scene.ext[], verbatim
  msgType: number | null,       // raw.message_type
  quoteElemIdx?: string | null, // group events. Type 103: msg_idx of the first msg_elements entry that has one, verbatim; else null
  quoteShape?: string | null,   // group events. Type 103: flags about msg_elements for the log, e.g. 'n2,i0,c1,a0,x0'; no text
  quoteElemText?: string | null, // group events. Type 103: the text of msg_elements[0], for the quoted-line lookup: a key for comparing, and the quoted line itself when the ring holds none; memory only, never logged or stored
  extKeys?: string,             // group events. Names, never values, of the message_scene.ext entries, for the log
  images?: [{ from: 'own' | 'quoted', url }],  // only in a group with images on; memory only, never logged or stored
}
```

Normalize rules, all from observed shapes:
- Input is `structuredClone(raw)`. It never receives ctx or the SDK object.
- `<@X>`, `<@!X>`, `<@all>` tags are always removed. Mention of the bot leaves nothing. A mention of another member becomes `@群友`. `<@all>` becomes `@所有人`.
- Read own text from `content` only. Do not read `msg_elements[].content` or `parallel_message.msg_nodes[].content` into it, because those can be quoted material. The one use of an element's text is `quoteElemText` below, which only the quoted-line lookup reads: as a key for comparing, and, when the group's ring holds no such line, as the quoted line itself. It is never part of `text` or `body`.
- `attachments` and `msg_elements[].attachments` only produce placeholders, unless the event's group has `images` on (user's decision, 2026-12-22): then the picture addresses in `attachments` (`own`) and, on type 103 only, in `msg_elements[0].attachments` (`quoted`) pass as `images`. Normalize downloads nothing. `attachments` can be empty at top level on type 103.
- Parse `ref_msg_idx` and `msg_idx` from `message_scene.ext` yourself. Do not use the SDK's `msg.refMsgIdx`: on type 103 it replaces the ext value with the `msg_idx` of the first `msg_elements` entry that has one. This rule used to add that the element index "is not the message being quoted". That sentence came from the one captured type-103 sample, an @ with a picture in one message, and not from a real quote: what the element index is on a real quote of a text line is not known.
- Since 2026-12-24 the element index is read as well, as an index only: `quoteElemIdx` is, on type 103 with an array `msg_elements`, the `msg_idx` of the first entry that has a non-empty string one, else `null`. It is a second key for the quoted-line lookup, tried after the ext value (`gate.js` `quotedOf`, "Quoted line" in §8.5), and it never decides `reply_bot`. Two more fields exist for the `quote` log line only: `quoteShape`, fixed flags such as `n2,i0,c1,a0,x0` (entry count up to 9, the place of that first entry or `-`, and whether entry 0 has a non-empty string `content`, a non-empty `attachments` array, a nested `msg_elements` array), and `extKeys`, the names of the `message_scene.ext` entries (the text before `=`, only names matching `^[a-z_]{1,24}$`, 6 at most and 96 characters at most, never a value). For these two fields `content` is tested for presence only.
- The text QQ attaches to a quote (two owner's decisions, both of 2026-12-24; before them the rule of 2026-12-23 was that this text is never read). `quoteElemText` is, on type 103 with an array `msg_elements`, the `content` of entry 0 when it is a string, after the same tag stripping as the body, trimmed; `null` when that is empty or longer than 4000 characters. Nothing else of an element's text is used, and no other entry's. The field stays on the event object in memory, and its only reader is `gate.js` `quotedOf` ("Quoted line" in §8.5), which uses it twice, in this order. First as a key (their words: "允许只做比对"): to find a member's line in the group's ring, and only when it has at least 8 characters once the lookup has normalized it; a shorter one is not used as a key. A limit stays with the longer ones: when the quoted line is not held and another member's held line has exactly the same words, that held line is what the lookup returns ("Quoted line", known limits). Then, only when the ring gave no line (their words: "允许读附带原文"): as the quoted line itself, at any length, once the local rules have passed it, handed to the primary turn only and marked as QQ's attachment, with the speaker unknown unless the gate takes it for one of her own messages (§8.5). In both uses it is never logged (no length of it either), never stored on disk, never put on the ring and never given to the decision model.
- `mentions[].username` is dropped here. `author.username` is dropped too, unless the event's group has `displayNames` on: then it passes as `displayNameRaw`, unchecked, and the gate sanitizes it (`lib/core/displayName.js`) and deletes the raw field. See `DECISIONS.md`, display name row.
- Unknown event type returns `null`.

### 2.2 Turn (gate to dispatch and exit, memory only)

```js
{
  turnId: string,               // randomUUID
  eventKey: string, groupKey: string,
  groupId: string, messageId: string, // raw, used only by exit and dispatch
  cls: 'at' | 'reply_bot' | 'name_addressed' | 'followup_addressed' | 'crisis' | 'interject' | 'command',
  tier: 'interject' | 'named' | 'addressed' | 'none',  // §5.3
  required: boolean,            // true for all but 'interject' and 'followup_addressed'
  fullAnswer?: true,            // on 'followup_addressed' only: not required, but as long and as persistent as an addressed answer (§5.1b)
  authorizedCommand: null | '/new' | '/reset' | '/stop',
  text: string,                 // InboundEvent.text
  history: Array<{ sender: string, body: string, timestamp: number }>, // host HistoryEntry shape. Leaves out other open lines that get their own handling (GATE item 23)
  tone?: 'playful',             // only on a turn that carries the playful text (§8.5)
  inboundUrls: string[],        // URLs in text, for the outbound guard
  replyReservationId: string | null,
  interjectLogId: string | null,
  receivedAt: number, msgTs: number | null,
  deadlineAt: number,           // min(msgTs, receivedAt) + 285000
}
```

### 2.3 Effective (`.runtime/clo/effective.json`, written only by `clo apply`)

```js
{
  version: 1, generatedAt: iso, mode: 'dry-run' | 'live',
  qq: { enabled, appId, apiBaseUrl, tokenBaseUrl, urlMode: 'names',
        maxPartChars, maxPartsGroup: 5, interjectMaxChars: 400,
        groups: { [groupId]: { label, interject, nameMention, noticeGiven,
                               cooldownMinutes, perHour, perDay, ownerMemberIds: string[],
                               tone?: 'steady' | 'playful' } } }, // written for every group once one is playful, else for none
  names: string[],
  quietHours: { start: '23:00', end: '08:00', timezone: 'Asia/Shanghai' },
  window: { windowMs: 4000, maxPending: 20, maxConcurrentTurns: 2, staleMs: 120000,
            futureSkewMs: 300000, dispatchDeadlineMs: 180000 },
  limits: { nameWindowMax: 3, nameDecisionsPerGroupPerHour: 12, decisionsPerGroupPerHour: 60, decisionsPerDay: 300,
            perSenderAddressedPerHour: 20, picturesPerSenderPerHour: 10, // config limits.*, these are the defaults (2026-12-22)
            crisisRoutePerGroupPerDay: 3, crisisRoutePerSenderPerHour: 2,
            failureLinePerGroupPerHour: 2, floodPerWindow: 10, minTextChars: 2,
            sendAccountPerMin: 12, sendAccountPerHour: 120, sendGroupPerMin: 4 },
  budget: { dailyUsd, interjectUsd, searchUsd, namedUsd, addressedUsd, monthlyUsd?, monthResetDay?, // the month pair only when monthlyUsd is written
            warnAtPercent, // the usage warning, §6.2b: always written (80 when config.json has none), 0 is off
            keyDailyLimitUsd, residualMinUsd: 0.25, residualPct: 0.15,
            providerFailStreakPause: 3,
            decisionRetryMs?, creditsRetryMs?, unsettledClearMs?, unsettledClearReads? }, // optional; left out, the ledger's defaults apply
  models: {
    primary:  { id, selector, effort, maxTokens, contextTokens, cacheRetention, price },
    decision: { id, effort, maxTokens, price },
  },                            // price: { inputPerM, outputPerM, cacheReadPerM, cacheWritePerM }
  openrouter: { baseUrl },      // 'https://openrouter.ai/api/v1' unless test mode
  timeouts: { decisionMs: 8000, turnSeconds: 90 },
  retention: { eventDays: 14, sendDays: 14, reservationDays: 90, contextMaxItems: 40,
               contextMaxAgeHours: 24, contextMaxTokens: 3000, decisionLines: 15, decisionLineChars: 200, decisionCurrentChars: 800 },
  contentPolicy: { enabled, version: '1', sha256, policyFile, rulesFile, crisisFile, linesFile },
  privacy: { replaceSystemPrompt: boolean },
  paths: { db, eventLog, systemPromptFile, decisionPromptFile },
}
```

Effective never holds a secret. Secrets come from `process.env` of the bot: `CLO_QQ_APP_SECRET`, `CLO_CHAT_API_KEY` (passed to the bot as `OPENROUTER_API_KEY`).

## 3. Module contracts

All functions take injected deps so tests pass `now`, `fetch` and timers. `now` returns epoch ms. Money is integer micro-USD everywhere outside `effective.json` and CLI output.

### 3.1 ids.js

```js
export function hmacKey(salt, value)              // lowercase hex, 32 chars. value is exact-case
export function sessionPeerId(kind, rawId)        // 'g'|'u' + sha256('clo-peer\0'+rawId) hex, first 32. Lowercase by construction
export function shanghaiDay(ms)                   // 'YYYY-MM-DD'
export function utcDay(ms)
export function hourBucket(ms)                    // floor(ms/3600000)
export function isQuietHours(ms, quietHours)      // handles the wrap across midnight
export function crashpoint(name)                  // process.exit(77) if CLO_TEST_ROOT set and CLO_TEST_CRASH_AT===name; else no-op
```

Crash points: `after_claim`, `deciding`, `approved`, `dispatching`, `before_post`, `after_post`, `before_settle`.

### 3.2 log.js

```js
export function createLog(path)   // (event, data) => void. Appends JSONL
```

Only these data keys pass; anything else is dropped silently and counted in `droppedKeys`: `eventKey groupKey cls state reason ruleId path count closeCode code httpStatus qqCode durationMs model tier heldMicros actualMicros source seq part attempt generation kind`, plus the provider whitelist `status error_type provider_name provider_code`. The `event` name and `pid`, `t`, `gen` are always written. The log never holds text, raw IDs, usernames, `flagged_input`, `raw` or `message`. The inline search (`search_inline`) adds `calls requests failed errors results shape`: counts, and `shape`, the response's block types, tool names, list sizes and error or return codes, never text, URLs or queries (added 2026-12-20, after the first real runs logged only the count). A picture read (`image_read`) adds `host bytes` (section 6a): the media host name, or `other`, and the size, never an address. The quoted-line lookup (`quote`) adds `via elem elemLen elemPrefix held keyed ownIdx foundIdx foundLen foundPrefix newestLen newestPrefix textCmp textEq textNear quoteShape extKeys` (added 2026-12-24, "Quoted line" in §8.5): codes, counts, lengths of indexes, `refShape` prefixes, element flags and ext entry names, never an index, a hash of a member line's index, text, or a length of text.

### 3.3 config.js

```js
export function resolvePaths(env = process.env)
// { repoRoot, root, runtime, configJson, envFile, versionsLock, stateDir, openclawJson, home,
//   workspace, gatewayCwd, cloDir, effectiveJson, db, logsDir, eventLog, gatewayLog, pidFile, systemPromptFile }
// CLO_TEST_ROOT moves everything except repoRoot under that directory. repoRoot holds persona, policy, plugin code.

export function loadBusinessConfig(path)                   // throws ConfigError
export function validateBusinessConfig(cfg, { env })       // { ok, errors: [{ path, message }] }
export function buildEffective(cfg, { paths, modelsLock, env })   // Effective
export function createEffectiveReader(path)                // () => Effective | null. mtime cached; null when unreadable or invalid
export function livePreconditions(cfg, facts)              // { ok, failed: string[] } §7.3
export class ConfigError extends Error {}
```

### 3.4 store.js

```js
export function openStore(dbFile, { runGen, now })   // Store. Creates schema, WAL, salt in meta
// Store:
close()
tx(fn)                                   // BEGIN IMMEDIATE; COMMIT; ROLLBACK and rethrow on throw
key(rawId)                               // hmacKey with meta salt
claimEvent({ eventKey, groupKey, msgTs, receivedAt })   // { fresh: true } | { fresh: false, state }
setClass(eventKey, cls)
openEventKeys(groupKey, classes, since)  // event keys of this group, in these classes, received since then, not yet terminal. Reads only
mergedIntoOpen(groupKey, classes, since) // { eventKey, mergedInto } of the same, already merged into an event received since then and not yet terminal. Reads only
transition(eventKey, fromStates, toState, { reason, mergedInto } = {})  // boolean: false if not in fromStates
recoverOnStart(now)                      // §4.4. Returns counts per action
getControl(key) / setControl(key, value, by) / delControl(key)
pauseState(groupKey)                     // { global, group, interject, paid: null|reason, terminal: null|code }
peekInterject({ groupKey, limits, now })                // { ok } | { ok: false, reason: 'cooldown'|'hour'|'day'|'inflight' }
claimInterject({ groupKey, eventKey, limits, now })     // { ok: true, id } | as above. Atomic
consumeInterject(id, now) / releaseInterject(id)
bumpCounter(key, expiresAt, max)         // { ok, value }. ok=false leaves value unchanged. Atomic
peekCounter(key)                         // number
insertSendParts({ eventKey, groupKey, kind, parts: [{ textSha }], rate, now })
                                         // { ok: true, rows: [{ sendId, msgSeq, part }] } | { ok: false, reason }. Atomic over all parts
markSend(sendId, state, { qqCode, httpStatus, refKey } = {})
addBotRef(refKey, groupKey, eventKey) / hasBotRef(refKey, groupKey)
addAlert(kind, detail)                   // detail is whitelisted. At most 6/h per kind; the rest bump a suppressed count
listAlerts({ sinceMs }) / ackAlerts(ids)
statusSnapshot(now)                      // §7.5
armDiscovery(untilMs) / recordDiscovery({ groupId, memberId, now }) / listDiscovery() / clearDiscovery()
janitor(now, retention)                  // also drops unread alerts older than reservationDays
```

Log rotation (`core/logRotate.js`, offline-tested only): at bot start and on every hourly janitor tick, `events.jsonl` moves to `.1` above 10 MB or when its first line is older than `retention.logDays` (optional, default 30, 1 to 365), keeping 5 generations; `gateway.log`, the bot's own stdout and stderr, is copied to `.1` and truncated in place above 20 MB, keeping 3; generations last written before `logDays` are removed. `clo start` and `clo run` still rename `gateway.log` before a spawn. A rotation that fails logs `log_rotate_error` and is tried again next tick. Alerts: `clo alerts list|ack` and `clo alerts push` (the optional failure webhook, `CLO_ALERT_WEBHOOK_URL` in `.env`, a body of `{kind, at}` only; the bot never holds the address) are in `src/cli/alerts.mjs`; the server units are in docs/server-layout.md §7.

`limits` for interject: `{ cooldownMs, perHour, perDay, leaseMs: 120000 }`. `rate`: `{ accountPerMin, accountPerHour, groupPerMin }`.

### 3.5 ledger.js

```js
export function createLedger({ store, getEffective, fetch, getKey, log, now })
reserve({ tier, category, heldMicros, eventKey, model, trial })
    // { ok: true, id, trial?: true } | { ok: false, reason: 'paid_paused'|'tier'|'total' }. Atomic. §4.5 rule
    // trial: the caller's word that this is the reply of a real @ or a reply to her, which may be the trial past provider_fail
paidTrial(eventKey), paidTrialState()    // §4.5: whether this event is the trial now running; { nextAt, lastTrialAt, blocked, unsettled } or null
holdMicros(kind)                         // kind: 'decision'|'search_decision'|'followup_decision'|'search'|'reply_required'|'reply_optional'
settle(id, { actualMicros, source, model })
release(id)
markUnsettled(id)
applyLateUsage(eventKey, { actualMicros, source, model })
spent(now)     // { effectiveMicros, localMicros, providerMicros, byTier: { interject, named, addressed }, unsettled }
readKey()      // { limitMicros, remainingMicros, limitReset, usageMicros, usageDailyMicros }. Throws on failure
reconcile(now) // { ok, residualMicros, paused }
startTimers() / stopTimers()
acceptUnsettled(by)
```

### 3.6 contentPolicy.js

```js
export function loadPolicy({ policyFile, sha256, rulesFile, crisisFile })  // Policy. Throws on hash mismatch or parse failure
Policy.check(text)                 // { hit: false } | { hit: true, ruleId, category }. May throw; callers fail closed
Policy.checkLeak(text, { secrets, rawIds })   // same shape, category 'leak'
Policy.isCrisisRoute(text)         // boolean. Never blocks anything
export function normalizeCopy(text)            // NFKC, lower case, zero-width and whitespace removed
export function checkSentinels(systemPrompt, version)
    // { ok: true } | { ok: false, reason: 'no-prompt'|'missing-start'|'missing-end'|'order' }
export function loadFixedLines(file)   // { policyDropped, modelFailed, quotaDay, quotaOut }
```

### 3.7 models.js

```js
export async function fetchCatalog({ fetch, baseUrl })
export function resolveSelector(id, catalog)   // 'fable-latest' | 'opus-latest' | 'sonnet-latest' | 'haiku-latest' -> the top concrete id of that line, which must be in the model table (providers/modelLines.js), or throws. Rules: the selector rules in the research notes
export function validateModels(cfg, catalog, { confirmPrice, qqPlatformNotified, change })  // { ok, errors }
export function priceFor(id, catalog)          // { inputPerM, outputPerM, cacheReadPerM, cacheWritePerM }
export function callWorstMicros(price, { contextTokens, maxTokens })   // contextTokens*inputPerM + maxTokens*outputPerM
```

The plan's arithmetic is `24000×$5/M + 3000×$20/M = $0.18`, on the input price. Keep it; Q5 revisits.

**The catalog read and the network** (rc9, 2026-12-24; offline-tested only). A request that got no answer throws `model catalog read failed: network (<CODE>)` and carries the code as `networkCode`. `<CODE>` is `TIMEOUT` when the call's own limit ended it (15 s, `CATALOG_TIMEOUT_MS`; the error keeps the name `TimeoutError`), otherwise the first `code` on the error or down its `cause` chain (four levels; for a list of errors, the first of them) that is an upper-case token such as `ECONNRESET` or `UND_ERR_SOCKET`, otherwise `UNKNOWN` (`networkCodeOf`). Only the code is taken: the message of the error or of a cause is never copied, and the original error is not attached. A body that is not JSON is `unexpected shape` (the parse error quotes the body, so it is dropped); a body that stops arriving is a network error. An error with an `exitCode` thrown by the caller's own fetch (the console's test-mode guard) passes unchanged. HTTP-status and shape errors keep their wording. The console (`loadCatalog` in `src/cli/clo.mjs`: `clo model refresh`, `check`, `set-primary`, `set-decision`, and `clo search lock` on `openrouter-sonar`) prints `读不到模型目录：网络错误（<CODE>）。再运行一次；一直这样，就检查这台机器能不能连上 OpenRouter。`, or `读不到模型目录：15 秒没有答复（TIMEOUT）。…` for the timeout.

### 3.8 render.js

*Host (deleted): the host config render is at tag `openclaw-last`.*

```js
export function renderWorkspace(repoRoot, effective)
    // { files: { 'AGENTS.md', 'SOUL.md', 'IDENTITY.md' }, systemPrompt: string, hashes: {...} }
export function writeAtomic(path, text)
```

### 3.9 Gate side

```js
// gate.js
export function classify(evt, { hasBotRef, names })   // { cls: 'at'|'reply_bot'|'name'|'ordinary', ambiguous } §5.2
export function createGate({ store, ledger, policy, getEffective, decide, dispatchTurn, log, now, timers })
// -> { attachExit(exit), onInbound(evt): Promise<void>, idle(): Promise<void>, stop(): Promise<void> }

// decision.js
export function createDecider({ fetch, getKey, getEffective, promptFile, log, now })
// -> decide({ trigger: 'ordinary'|'name'|'crisis_route', lines: [{ sender, text }], current: { sender, text }, signal })
// -> Promise<Decision>
// Decision: { action: 'reply'|'skip', skipClass, crisis, invalid: null|'timeout'|'json'|'empty'|'length'|'http',
//             paid: boolean, actualMicros: number|null, model: string|null }

// window.js
export function createGroupQueues({ windowMs, maxPending, maxConcurrentTurns, setTimer, clearTimer, onError, onDrop, isUrgent, urgentKey, urgentExtra, urgentPerSender })
// -> { addressed(groupKey, task, record, { yielding, urgent }), ordinary(groupKey, evtRecord, onFlush), idle(), stop() }
// Per-group serial. The addressed lane is drained before a flushed window, except that an urgent window goes ahead of
// yielding tasks. maxConcurrentTurns is global.

// rules.js
export function evaluateOrdinary({ group, evt, prerule, quiet, interjectPeek, pause, windowCount, limits, now })
// -> { ok: true } | { ok: false, reason: 'interject_off'|'interject_latch'|'quiet'|'cooldown'|'hour'|'day'|'inflight'|'noise'|'flood'|'prerule' }

// context.js
export function createContextBuffer({ maxItems, maxAgeMs, maxTokens })
// -> { push(groupKey, { senderKey, text, ts, eventKey }), history(groupKey, excludeEventKey, now), lines(groupKey, excludeEventKey, count, chars, now), clear(groupKey) }
// Pseudonyms are 'U1', 'U2' by first appearance per group, process lifetime only.
// push may carry a sanitized displayName, held on the line. history(..., { showNames: true }) labels it 'U1（显示名：小明）'. lines() never does.
// history(..., { hide }) leaves out the lines of those event keys (a Set). They take no room under the token cap. lines() has no such option.
// ownEarlier(groupKey, senderKey, arrival) gives the event keys of this member's lines from before that arrival. Without one, of all of them. push takes the arrival.

// commands.js
export function parseCommand(text)
// -> null | { name: 'clo'|'status'|'new'|'reset'|'stop'|'other', args: string[], standalone: boolean }
export function runLocalCommand(cmd, { store, group, groupKey, effective }) // -> { ackText } or throws. Fixed ack strings live here
```

### 3.10 Channel side

```js
// connection.js. Only module that imports the SDK or constructs QQBot.
export const QQ_INTENTS = 1 << 25;
export async function runConnection({ account, abortSignal, onInbound, makeExit, onStatus, log, userAgent })
// Resolves after abort and socket close. Throws GatewayError with closeCode only on 4914 and 4915. §9
// onStatus({ connected, lastReadyAt, lastResumedAt, lastDisconnectCode })

// normalize.js
export function normalize(eventType, rawClone, { receivedAt })   // InboundEvent | null

// exit.js. Only module that holds the SDK object. Only POST path.
export function createExit({ bot, store, policy, getEffective, secrets, log, now })
// -> {
//   beginTurn(turn),
//   collect(turnId, { text, isError }, { kind }),     // the turn runner's final text, buffers only
//   finishTurn(turnId, { hostError, aborted, quotaLine, usageWarn }), // Promise<{ state, reason }> §6; usageWarn: §6.2b
//   sendFixed(ref, lineKey, { exemptFromCap, inDanger }), // Promise<{ sent, reason }>
//   commandAck(ref, ackText),                         // Promise<{ sent, reason }>
//   stop(),
// }
// ref: { eventKey, groupKey, groupId, messageId, receivedAt, msgTs }

// Host (deleted): the host-side channel files are at tag `openclaw-last`.
// The bot builds its services in src/bot/services.mjs and passes the gate a dispatchTurn that runs
// core/turn.js (createTurnRunner); the name dispatchTurn is kept.
```

Gate calls in order for one turn: `store.transition(... 'dispatching')`, `exit.beginTurn(turn)`, `await dispatchTurn(turn)`, `await exit.finishTurn(...)`, then settle (§4.5) and the terminal transition.

## 4. Durable state

File: `.runtime/clo/clo.db`, `node:sqlite` `DatabaseSync`. Pragmas: `journal_mode=WAL`, `synchronous=FULL`, `busy_timeout=5000`, `foreign_keys=ON`, `user_version=1`. The Gateway and `clo.mjs` both open it; all multi-step writes use `store.tx`.

**At-rest identifiers are HMAC keys.** No raw openid, message ID, text or username is stored, except `discovery` (§7.6). Consequence: nothing can be re-sent after a restart, because the raw `msg_id` and text are gone. That is intended.

### 4.1 Schema

```sql
CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);  -- hmac_salt, schema

CREATE TABLE events(
  event_key TEXT PRIMARY KEY, group_key TEXT NOT NULL, cls TEXT,
  state TEXT NOT NULL, reason TEXT, merged_into TEXT,
  run_gen TEXT NOT NULL, msg_ts INTEGER, received_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE INDEX events_state ON events(state);
CREATE INDEX events_received ON events(received_at);

CREATE TABLE sends(
  send_id TEXT PRIMARY KEY,               -- event_key:msg_seq
  event_key TEXT NOT NULL, group_key TEXT NOT NULL,
  kind TEXT NOT NULL,                     -- reply | reply_url_stripped | fixed_line | command_ack | notice | dm_notice (§5.1a: group_key is the word 'direct', and there is no events row)
  msg_seq INTEGER NOT NULL, part INTEGER NOT NULL, text_sha TEXT NOT NULL,
  state TEXT NOT NULL,                    -- pending | sending | sent | failed | uncertain | aborted
  qq_code INTEGER, http_status INTEGER, ref_key TEXT, run_gen TEXT NOT NULL,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  UNIQUE(event_key, msg_seq));
CREATE INDEX sends_created ON sends(created_at);
CREATE INDEX sends_group ON sends(group_key, created_at);

CREATE TABLE reservations(
  id TEXT PRIMARY KEY, local_day TEXT NOT NULL, utc_day TEXT NOT NULL,
  tier TEXT NOT NULL,                     -- interject | named | addressed | search | none
  category TEXT NOT NULL,                 -- decision | reply | reply_retry | search | search_retry | adjustment | unattributed
  held_micros INTEGER NOT NULL, actual_micros INTEGER,
  status TEXT NOT NULL,                   -- held | settled | released | unsettled
  source TEXT,                            -- usage.cost | model.usage | computed | key_delta | manual
  event_key TEXT, model TEXT, run_gen TEXT NOT NULL,
  created_at INTEGER NOT NULL, settled_at INTEGER);
CREATE INDEX reservations_day ON reservations(local_day, status);

CREATE TABLE interject_log(
  id TEXT PRIMARY KEY, group_key TEXT NOT NULL, event_key TEXT NOT NULL,
  status TEXT NOT NULL,                   -- claimed | consumed | released
  local_day TEXT NOT NULL, at INTEGER NOT NULL);
CREATE INDEX interject_group ON interject_log(group_key, at);

CREATE TABLE counters(key TEXT PRIMARY KEY, value INTEGER NOT NULL, expires_at INTEGER NOT NULL);
CREATE TABLE control(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL);
CREATE TABLE bot_refs(ref_key TEXT PRIMARY KEY, group_key TEXT NOT NULL, event_key TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE key_snapshots(taken_at INTEGER PRIMARY KEY, usage_micros INTEGER, usage_daily_micros INTEGER,
  limit_micros INTEGER, remaining_micros INTEGER, limit_reset TEXT);
CREATE TABLE alerts(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, kind TEXT NOT NULL,
  detail TEXT NOT NULL, suppressed INTEGER NOT NULL DEFAULT 0, acked_at INTEGER);
CREATE TABLE discovery(group_id TEXT NOT NULL, member_id TEXT, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
  count INTEGER NOT NULL, PRIMARY KEY(group_id, member_id));
```

Control keys: `global_paused`, `group_paused:<groupKey>`, `interject_paused`, `paid_paused`, `decision_paused`, `credits_probe`, `residual_over`, `terminal_close`, `heartbeat_at`, `last_ready_at`, `last_event_at`, `connected`, `discovery_until`, `owner_stop:<groupKey>`, `key_limit_seen`, `conn_down_since`, `conn_down_alerted`.

Counter keys: `dm_notice_sender:<senderKey>` (expires 60 minutes after the line), `dm_notice_all:<hour>`, `dm_notice_violation:<localDay>` (§5.1a), `name_dec:<groupKey>:<hour>`, `dec_group:<groupKey>:<hour>`, `dec_day:<localDay>`, `sender_addr:<senderKey>:<hour>`, `crisis_group:<groupKey>:<localDay>`, `decision_bypass:<groupKey>:<localDay>`, `failline:<groupKey>:<hour>`, `quotaline:<groupKey>:<hour>`, `quotaline_sender:<groupKey>:<senderKey>:<hour>`, `skip_class:<localDay>`, `violation:<localDay>`, `policy_drop:<localDay>:<ruleId>:<path>`, `provider_fail_streak`, `decision_fail_streak`, `crash_day:<localDay>` (§4.4), `usage_warn:<groupKey>:<localDay>` and `usage_warn_violation:<localDay>` (§6.2b; both expire at the start of that Shanghai day plus 2 days; names in `ids.js`).

**Crisis has no durable per-member record.** The per-sender crisis caps are in-memory `Map`s in the gate, lost on restart. `skip_class` is a single daily total with no category, group or member, per the plan and TQ28. The per-group counters do leave a trace of the route: see Contract changes, GATE item 4.

### 4.2 Event states

Non-terminal: `received`, `queued`, `deciding`, `approved`, `dispatching`, `delivering`.

Terminal: `ignored`, `stale`, `merged`, `paused`, `dry_run`, `skipped`, `completed`, `silent`, `policy_dropped`, `failed`, `restart_dropped`, `crash_unknown`.

Every `at`, `reply_bot` and `name_addressed` event reaches a terminal state with a reason. `reason` values: `cmd_non_owner`, `cmd_unknown`, `cmd_owner`, `would_at`, `would_reply_bot`, `would_name`, `would_window`, `would_cmd`, `sender_rate`, `queue_full`, `expired_before_dispatch`, `budget`, `paid_paused`, `decision_paused`, `name_off`, `owner_stop`, `decision_skip`, `decision_invalid`, `decision_cap`, `prerule`, `interject_off`, `interject_latch`, `quiet`, `cooldown`, `hour`, `day`, `inflight`, `noise`, `flood`, `ingress`, `required_no_text`, `host_error`, `aborted`, `send_rate`, `deadline`, `passive_expired`, `platform_violation`, `group_error`, `send_uncertain`, `exit_refused`.

### 4.3 Durable ordering

Each write commits before its effect. A crash between any two leaves the earlier fact on disk.

1. **O1 claim:** `claimEvent` commits `received` before anything else about the message happens. Duplicate means stop.
2. **O2 context:** ring buffer push (memory) only after O1.
3. **O3 decision:** `tx{ claimInterject (ordinary only), counters, reserve decision hold }`, state `deciding`, commits before `fetch`.
4. **O4 reply:** `tx{ recheck pause, reserve reply hold, state approved }` commits. Then `tx{ state dispatching, consumeInterject }` commits. Then `inbound.run`.
5. **O5 send:** `insertSendParts` commits all parts `pending` and the rate check atomically, with state `delivering`. Before each POST, `markSend(sending)` commits. After, `markSend(sent|failed|uncertain)` commits, and `addBotRef` if there is a ref.
6. **O6 finish:** settle reservations, then terminal transition.

### 4.4 Crash matrix (`recoverOnStart`, runs at every `startAccount`, only on rows whose `run_gen` differs)

| Crash point | Durable state | Restart action | Re-send or re-run |
|---|---|---|---|
| Before O1 | none | Nothing. If QQ redelivers, it is a new event and G3 applies | Only via normal gate |
| After O1, before O3 (`received`, `queued`) | Event | `restart_dropped` | No (no body) |
| `deciding` | Event, decision hold `held`, maybe claim | Hold `unsettled`, claim `released`, event `restart_dropped` | No |
| `approved` | Event, reply hold `held`, maybe claim | Hold `released`, claim `released`, event `restart_dropped` | No (no model ran) |
| `dispatching` | Event, reply hold `held`, claim `consumed` | Hold `unsettled`, `paid_paused=crash_unsettled` (not for the day's first crash on direct Anthropic, below), event `crash_unknown`, alert | Never |
| `delivering`, send `pending` | Parts not begun | Send `aborted`; event `crash_unknown`; hold `unsettled` | Never |
| `delivering`, send `sending` | POST may have happened | Send `uncertain`; event `crash_unknown`; hold `unsettled`; alert | Never |
| Send `sent`, before O6 | All parts sent | Event `completed`; hold `unsettled` | Never |
| After O6 | Terminal | Nothing | No |
| Same message redelivered after any of the above | Row exists | G1 drops it | No |

`paid_paused=crash_unsettled` clears when reconcile settles all unsettled rows, or by `clo budget accept-unsettled`. A restart lifts none.

**The first crash of a day (owner's decision, 2026-12-25; it relaxes CLAUDE.md section 8.2 for these providers).** On a provider whose Key cannot be read (`caps.keyReadable === false`, direct Anthropic) nothing but the owner could ever lift that pause, so a crash and systemd's restart left her silent in every group. There `beginRun` calls `recoverOnStart(at, { firstCrashGoesOn: true })`: a start that finds a reply hold of a `dispatching` or `delivering` turn bumps the counter `crash_day:<Shanghai day>` in the recovery transaction. The first such start of the day does everything the table says except the pause: the rows stay `unsettled`, counted at their hold, and alert `crash_went_on` (with `count`, the rows) says that this crash paused nothing (it does not say that paid work runs: an older pause may stand, and is left alone); the log line `recovery` has reason `crash_went_on`. From the second one on `crash_unsettled` is set as before. A start that finds nothing cut off is not counted. OpenRouter, and an effective file that names no provider, pause every time. `clo move import` previews the same rule. Offline tests only.

Reload of the plugin generation goes through the same path. `gate.stop()` marks the instance stopped. A late `deliver` or `finishTurn` on a stopped exit returns `exit_refused` and never POSTs.

### 4.5 Ledger

**Holds** (`callWorst` = `callWorstMicros(primary.price, primary)`, $0.18 at locked price):

| Kind | Hold |
|---|---|
| `decision` | `DECISION_INPUT_TOKENS × decision.inputPerM + maxTokens × decision.outputPerM`. `DECISION_INPUT_TOKENS` is 10500: `estimateTokens` of the largest input (prompt + 15 lines of 200 + current of 800, all characters JSON writes as `\uXXXX`, about 10240). A held figure, not a measured one |
| `followup_decision` | The same with `FOLLOWUP_DECISION_INPUT_TOKENS`, 11500: the follow-up addendum and `last_answer` come on top (§5.1b) |
| `reply_required` | `1 × callWorst`. An empty or `NO_REPLY` required answer gets the failure line and no second call |
| `reply_optional` | `1 × callWorst` |
| A connect retry's own hold | The same kind as the turn's, taken before the client's one connect retry (category `reply_retry`; a search call's is `search_retry`), through the same tier and pause checks in one transaction (since 2026-12-14). Refused, there is no retry. At settlement the first hold is released and the retry's settles from the retry's usage |

On Anthropic each chat hold is multiplied by 1.1 (the US-only rate). *(Host (deleted): two rounds for a required turn and a `tool_round` hold per tool call; tag `openclaw-last`.)*

**Tier rule, inside `reserve`:**

| Tier | Allowed if |
|---|---|
| `interject` | `byTier.interject − own < line.interject` and `before < line.search` |
| `named` | `before < line.named` |
| `addressed` | `before < line.addressed` (equal to the day's line) |

**Admit below the line (user's decision, 2026-12-21; running turns left out since the owner's decision of 2026-12-25):** a turn may start while the day's spend before it is below its line; neither its own hold nor the hold of another turn still running counts. `before = figure − own`. `figure` is one helper (`ledger.js` `spentNow`), used by `reserve`, by the search room check (`searchRoomReason`) and by `quotaOut`: today's rows at what they cost, unsettled ones at their hold, without the `held` rows of other events younger than 15 minutes (`RUNNING_HOLD_MS`; no turn runs that long, so an older hold is one whose settlement was never written, and it counts in full). On OpenRouter those holds come out of the local chat rows before the larger of those and the Key's figure is taken, because that figure has no holds in it; taking them off the larger one would hide spend. The interjection tier's own figure leaves them out the same way. Before, one running turn with an inline search (about $1.33 at worst on Fable) could refuse an @ in another group with a third of the day unspent, with the line for a fault. `own` is what rows of the same `eventKey` and Shanghai day already hold or settled (a decision bought for this event, an earlier hold of this turn). A category ending in `_retry` subtracts nothing, so a connect retry counts its first hold. The hold is still reserved at worst case and settled as before; it no longer decides admission, so a day may cross its line by the turns that ran at the same time: `window.maxConcurrentTurns`, 2, at about one hold each and usually far less. With a month's budget the days left pay it back. A connect retry's own first hold still counts against it; another turn's does not. `/clo usage` and `clo status` show the figure with the running holds in it. The `daily_hold` live check went with the old rule.

**Lines** (`core/budgetLines.js`): without `budget.monthlyUsd` they are the configured `interjectUsd`, `searchUsd`, `namedUsd`, `addressedUsd`. With it (user's decision, 2026-12-21; the example writes 90 and `monthResetDay` 1), the day's line is `floor((monthlyUsd − spent in this budget month before today) / days left in it, today included)`, fixed for the day, and each tier scales by `tierUsd / dailyUsd`. The budget month starts on `monthResetDay` (Shanghai day, 1–31; a day the month lacks maps to its last day). The month's spend is a sum over `reservations` for `local_day >= start AND < today`, so `retention.reservationDays` must exceed 30 (already required). There is no daily cap: a heavy day leaves less for the rest of the month.

`effective = max(local settled + held + unsettled for the Shanghai day, provider figure for the same period)`. `paid_paused` refuses every tier. Validator requires `interjectUsd ≤ searchUsd ≤ namedUsd ≤ addressedUsd = dailyUsd`. `searchUsd` is also interjection's global stop, so the plan's stop order holds; on the own runtime with search on it is the search tier's line as well (`docs/search-contract.md` section 7).

**State machine:** `held → settled | released | unsettled`, `unsettled → settled` (key delta or late usage, or manual).

| Event | Decision hold | Reply hold | Interject claim |
|---|---|---|---|
| Local skip before G12 | none | none | none |
| Valid decision `skip` | settle actual | none | `released` |
| Decision timeout, invalid, HTTP error | settle if usage present, else `unsettled` | none | `released` |
| Budget refused at G14 | already settled | none | `released` |
| `approved`, not dispatched (pause or deadline) | n/a | `released` | `released` |
| Dispatched, usage seen | n/a | settle | `consumed` at dispatch |
| Dispatched, `NO_REPLY` on optional turn | n/a | settle; with no usage, `unsettled` and no pause (next row) | stays `consumed`; cooldown runs |
| Dispatched, direct Anthropic answered with an error status and no usage (owner's decision, 2026-12-25) | n/a | `released`, and the turn's inline search holds with it (`settleInlineSearch` with 0 used). Statuses: 4xx but 408, and 500, 503, 529. Log `settle_http_error`. The turn runner marks it `httpError` only when the whole answer came with that status, so 408, 502, 504, a lost body, a timeout, an error inside a 200 and an abort stay in the next row. On OpenRouter every such turn is in the next row: the Key's figure settles it | stays `consumed` |
| Dispatched, no usage within 2 s drain after finish | n/a | `unsettled`. `paid_paused=usage_missing` unless the run was aborted, the host errored, or the turn ended on one of the gate's `NO_OUTPUT` reasons (`host_error`, `required_no_text`, `aborted`, `no_reply`). An aborted turn with at least one send row `sent` does pause with `usage_missing` (user decision, 2026-11-06): a reply went out with no usage figure. It clears by the existing rule. An aborted turn with nothing sent does not pause | stays `consumed` |
| Send refused, uncertain or policy dropped | n/a | settle from usage; never zeroed | stays `consumed` |
| Crash | §4.4 | §4.4 | §4.4 |

**Settlement amounts:** `usage.cost` for decisions. For replies, `costUsd` from `model.usage`; if absent or zero with tokens present, compute from tokens at the locked price and set `source:'computed'`. Zero usage is never treated as free. A `model.usage` with no open turn becomes an `unattributed` row with `tier:'none'`, counted in effective.

**Reconcile:** `GET {baseUrl}/key` at start, every 10 minutes while connected, every 60 s while anything is unsettled. Lifetime `usage` deltas between snapshots give the provider figure. Deltas settle `unsettled` first, the remainder becomes `unattributed`. Residual over `max(residualMinUsd, residualPct)` on two reads, or read failure at start or twice running, sets `paid_paused`. A read with `remaining ≤ 0` sets `openrouter_key_limit`, subject to rank. Auto-resume only on a clean read, and not for every reason: see CORE item 13.

**Provider errors for decisions:** 402 and 403 branch on `error.metadata.limit_source`. `openrouter_key_limit` and `openrouter_credits` set `paid_paused`, and a 402 with no recognised source sets `openrouter_credits`. These do not count below. Other 403: alert `provider_403`, and the failure counts. Timeouts and other HTTP or network failures count. They bump `decision_fail_streak`, not `provider_fail_streak`, and never set `paid_paused`. At `providerFailStreakPause` consecutive failures the decision breaker opens: control `decision_paused`, one alert and log line `decision_paused`. While open, `ordinary` and `name` decisions end `skipped:decision_paused` inside the G12 transaction, with no claim, cap or hold. Real @, reply-to-bot and already approved replies are not touched. After `budget.decisionRetryMs` (default 10 minutes) one trial is admitted across all groups. A claim refused later gives the trial back. Any paid answer that is not `http` or `timeout`, including invalid JSON, closes the breaker and clears the streak (`decision_resumed`). A failure restarts the timer with no second alert. Our own shutdown cancelling a call counts as neither. Provider text is never sent to QQ and never logged.

**Crisis past the open breaker:** a message matching the crisis list, on the `ordinary` or `name` path, passes while the breaker refuses only if the normal crisis caps have room (read, not taken) and it takes a slot of the same size counted apart: `decision_bypass:<groupKey>:<localDay>` and an in-memory per-sender list. Otherwise `skipped:decision_paused`. A slot is taken in the claim transaction and rolls back with it. Past the wait such a message takes the normal trial and no slot. `crisis_route` does not consult the breaker at all and takes the real caps at the claim, so an outage in quiet hours or cooldown still spends them (open, DEPLOYMENT.md). A crisis decision's result closes or restarts the breaker like any other.

**Primary failures:** `provider_fail_streak` counts only `model_call_ended` errors. At the limit, `paid_paused=provider_fail`, or `openrouter_credits` while `credits_probe` is live. The host gives no status there (`errorCategory` is a JS class name, `failureKind` is transport only, read in 2026.10.9), so an exhausted account with room on the Key repeats failure streak, `provider_fail`, clean read.

**The trial past `provider_fail` (owner's decision, 2026-12-25; direct Anthropic, `caps.ownerClearsProviderFail`).** On OpenRouter a clean Key read lifts that pause; here only the owner could, so three failed calls at night silenced every group until then. Now:
- `PROVIDER_RETRY_MS` (10 minutes, never longer; `budget.providerRetryMs` in the effective file replaces it, for tests, and `config.json` has no such key) after the pause began, `reserve` lets one reply through: the caller says `trial: true`, which the gate does for class `at` and `reply_bot` only. Decisions, names, follow-ups, interjections, the crisis route and searches are refused as under any pause. A person in danger who @s her is class `at` and may be the trial.
- The pause stays while it runs. The hold's transaction writes `paid_paused` again with `updated_by` `trial`, which starts the clock again, so there is at most one trial per wait whatever becomes of it: a `/stop`, a refusal after its pictures were read, a connection that never opened and a killed process each cost one wait and leave nothing to undo. `reserve` answers `trial: true`; the ledger remembers that event in memory (`paidTrial(eventKey)`), valid only while the pause carries the time that trial wrote. The two places that read the paid pause again for a running turn ask it: the gate's `refusalNow` and the connect retry (`services.mjs` `retryAllowed`, and `reserve` for `reply_retry`).
- The trial carries no search: a search already decided is dropped, and no inline search is claimed.
- With the day at its line, or the hard-cap pause set, no trial starts and the clock is left alone; the turn ends `skipped:paid_paused`.
- A primary call that comes back good lifts the pause and the streak (`noteProviderOk`, the trial's or one that was already running), logged `paid_resumed` with `source: 'provider_ok'`. Rows the failures left unsettled stay counted and do not turn it into `usage_missing`. Any other pause stays. A failed trial leaves the pause; one that meets a limit leaves that limit's pause instead.
- Log `paid_trial`: `started`, then `resumed` or `still_paused` with the pause in force as `reason`. `clo status` (and `--json`, `paidTrial: { nextAt, lastTrialAt, blocked, unsettled }`) and `clo budget show` say when the next trial may run, or, with `blocked`, why none will as things stand: `mode` (not live), `paused` (a global pause), `hard_cap`, `budget` (the day's line, by `reserve`'s own figure). With `unsettled` rows about they name `clo budget accept-unsettled` before `clear-pause`, since clearing alone then leaves `usage_missing`, which no trial ends. A pause time ahead of the clock (the clock was set back) counts as a wait that is over. `clo budget clear-pause` works at once as before.

Offline tests only: `unit/provider-trial`, `e2e-own/provider-anthropic`.

**Reason rank:** one order for `paid_paused`, in `store.js`: `usage_unavailable` 4, the two limit reasons 3, `crash_unsettled` and `usage_missing` 2, everything else 1. A lower rank never overwrites a higher one, in recovery as well. An equal rank overwrites.

## 5. Gate

### 5.1 Execution order

G numbers keep their plan meaning. **Run in the order listed**, which differs from the numbers: non-admitted traffic must drop before any write, so G2 precedes G1.

| Order | Step | Action | On hit: event state |
|---|---|---|---|
| 0 | G0 discovery | Only if `discovery_until > now` and mode is `dry-run`: `recordDiscovery`. No text | continue |
| 1 | G2 identity and admission | `getEffective()` non-null; `qq.enabled`; `terminal_close` unset; the connection's AppID is the configured one; `kind==='group'` (a `direct` event from a person goes to §5.1a and no further: no row, even if a list is non-empty; from a bot or without ids it is dropped like any other; any other kind: drop, reason `unknown_kind`); `messageId`, `conversationId`, `senderId` present; `senderIsBot` false; `conversationId` in `qq.groups` by **exact-case** compare | No row. Log `gate_drop` with reason only |
| 2 | G1 dedupe | `store.claimEvent`. `crashpoint('after_claim')` | Duplicate: return, no state change |
| 3 | G3 stale | `timestampMs` null, or `receivedAt - ts > staleMs`, or `ts - receivedAt > futureSkewMs` | `stale`. Not buffered |
| 4 | G4 command | `parseCommand(evt.text)`. Prefix `/` or `／` after normalize. A text is a command only if its first word looks like a command name: `/`, a letter, then letters, digits, `_` or `-`, any case, with an optional `@…` or `:…` end, then a space or the end of the text. Other slash text is plain text and goes on, for the owner too (§5.4). A text matching the crisis list is never a command. Non-owner (sender not in `group.ownerMemberIds`, exact case): `ignored:cmd_non_owner`, not buffered, no reply. Owner: §5.4. Unknown owner command: `ignored:cmd_unknown` | as stated |
| 5 | G5 type | If `!hasUserText`, mark placeholder-only. Never downloads | continue |
| 6 | G6 classify | `classify(evt, ...)`, `setClass`. Log `ambiguous_mention` if flagged | continue |
| 7 | Context push | `policy.check(text)`. Clean and has user text: push. Hit or throw: not buffered, `prerule=true`. No hit record | continue |
| 8 | G8 pause | `pauseState`. Global or group paused | `paused`. No fixed line |
| 9 | G9 mode | Not `live`: evaluate rules read-only, write `dry_run` with `would_*`. No model, reservation, hold or send | `dry_run` |
| 9a | Notice | Live, and the group is not told: no `noticeGiven` in config.json and no `/clo notice` record that covers the recipients and models in use (`core/notice.js` `noticeCovers`: the same chat provider, the same primary and decision model ids, the same search provider unless search is off now, and, with `images` on for the group now, a notice that said pictures are read; a record from before the notice named its models covers only an Opus primary with a Haiku decision, which its text said). A change of the models in use through `clo model refresh`, `set-primary`, `set-decision` or `clo model lock --provider anthropic` clears every `noticeGiven` and every `/clo notice` record, and is refused while live (developer's choice of 2026-12-15, not yet confirmed by the owner); D3 moves to the new recipient set (`core/d3Records.js`: the set's earlier record applies, else none; owner decision of 2026-12-15); a price-only relock clears nothing. Only owner commands and `/clo notice` (step 4) get through. Before the context push of step 7 is used: nothing said before the notice is uploaded later. An `at`, `reply_bot` or `name` raises alert `notice_pending_addressed` (`groupKey` only). No decision, hold or model call (owner decision of 2026-12-14, offline-tested only). An `at` or `reply_bot` gets one fixed reminder through the exit (`commands.js` `noticePendingAck`, naming `/clo notice`), at most once per group per `NOTICE_REMIND_MS` (10 minutes, counter `notice_remind:<group>`) (owner decision of 2026-12-17, offline-tested only) | `skipped:notice_reminded`, else `skipped:notice_pending` |
| 10 | G7 lane | `at`, `reply_bot`: addressed lane, state `queued`, never merged. `name`, `ordinary`: window lane, state `queued`. Over `maxPending`: `skipped:queue_full`, plus alert `crisis_queue_full` if the message matches the crisis list. A crisis-list message first gets the urgent room in GATE item 16 | as stated |
| 11 | G10 window | First message opens a fixed 4 s window per group. At close: each sender's last `name` with user text, at most `nameWindowMax` senders, newest kept, each judged on its own (GATE item 22). No name: the last with user text that is not noise. Others `merged`. None: all `skipped:noise` | `merged` |
| 12 | G11 local rules | See table below | `skipped:<reason>` |
| 13 | G12 claim | `tx{ decision breaker (§4.5), claimInterject (ordinary), bumpCounter decision caps, reserve decision hold (§5.3 tier) }`, state `deciding`, `crashpoint('deciding')` | Refused: `skipped:<reason>`. An `ordinary` or `name` crisis-list message refused `budget` or `decision_cap` tries `crisis_route` instead, on its caps. With no crisis room it raises alert `crisis_refused`. Of the hourly group and daily decision caps, `ordinary` may use five sixths, rounded up, and `name` all of it. `crisis_route` counts toward both totals and is not limited by them |
| 14 | G13 decision | `decide()`, 8 s abort. Only `ordinary`, `name`, `crisis_route` call it. Settle per §4.5 | Skip: `skipped:decision_skip` or `decision_invalid` |
| 15 | G14 reserve | Recheck `getEffective`, admission (with `qq.enabled`), pause, mode, account, `dispatchDeadlineMs` since `receivedAt`. `tx{ reserve reply hold, state approved }`. `crashpoint('approved')` | Budget: `skipped:budget`, then fixed line if required. Paused: `paused`. Late: `skipped:expired_before_dispatch` with alert. A turn in danger refused `budget` or `paid_paused` here also raises alert `crisis_refused` with that reason, whether or not the failure line goes out. "In danger" means on the crisis list or called `crisis:true` by the model |
| 16 | G15 dispatch | `tx{ state dispatching, consumeInterject }`, `crashpoint('dispatching')`, history from the buffer without other open lines that get their own handling (GATE item 23), `exit.beginTurn`, `dispatchTurn` | |
| 17 | G16 finish | `exit.finishTurn`, `crashpoint('before_settle')`, settle, terminal transition | `completed`, `silent`, `policy_dropped`, `failed` |

**G11 rules:**

| Class | Rules, first failure wins |
|---|---|
| `ordinary` | `group.interject`; `interject_paused` unset; not quiet hours; `peekInterject` (cooldown, hour, day, inflight); not noise (`hasUserText`, length ≥ `minTextChars`, not emoji-only); window count ≤ `floodPerWindow`; `prerule` false. No model call without a new qualifying inbound message; there is no timer-driven speech anywhere |
| `name` | `group.nameMention`, else treat as `ordinary`; name decision cap per hour. Quiet hours and interjection cooldown do not apply. A name queued from a window rereads the switch: off now, it ends `skipped:name_off`, unless it reads as danger, which is treated as `ordinary` (window rules, crisis route). With interjection also off that is `skipped:interject_off`. A name the decision approves but whose sender has no `sender_addr` slot left ends `skipped:sender_rate`; if the model said `crisis:true` it raises alert `crisis_refused`, or `crisis_dropped_on_stop` while the gate is stopping. The `owner_stop` skip after the decision raises the same alert on the same condition |
| `at`, `reply_bot` | `sender_addr` per hour cap, else `skipped:sender_rate`. A crisis-list message over the cap rechecks pause, mode, admission, account and the deadline, then buys one `crisis_route` decision and gets a reply only if the model says `crisis:true`. With no crisis room it buys nothing, ends `skipped:sender_rate` and raises alert `crisis_refused` |
| Crisis route | If an `ordinary` event fails on `quiet`, `cooldown`, `hour`, `day`, `inflight` or `prerule`, and `group.interject` is on, and `policy.isCrisisRoute(text)`, and `crisis_group` and the in-memory per-sender cap both have room: do not skip. Call the decision once with `trigger:'crisis_route'` |

The crisis list only ever adds one decision, within its caps, including past an open decision breaker (§4.5). It never blocks. It is not consulted for `noise`, `flood`, `interject_off` or `interject_latch`.

**Decision result handling (all forced locally, whatever the model says):**
- Order in `routeDecision`: invalid, `crisis_route`, `crisis:true` with a cap slot, `skipClass`, `action`.
- `parseAnswer` keeps the model's `action` and `skip_class` under `crisis:true`, because past the caps they decide. A non-`none` `skip_class` with `crisis:false` forces `action:'skip'`. `need_search` is ignored unless the decision was asked with the search schema (own runtime, search on in the group); that case is in `docs/search-contract.md` section 5.
- A non-`none` `skip_class` bumps `skip_class:<localDay>` only on a real skip. A crisis reply on a flagged topic leaves no class count.
- `ordinary`, `action:'reply'`, `skipClass:'none'`: continue as `interject`.
- `ordinary` or `name`, `crisis:true`, cap slot taken: continue as `crisis`. Release any interject claim. Past the caps, crisis means nothing: the class and action decide.
- `followup`, `action:'reply'`, `skipClass:'none'`: `followup_addressed` (§5.1b).
- `name`, `action:'reply'`, `skipClass:'none'`: `name_addressed`. The plan's JSON has no `addressed` field, so for this trigger `reply` means she is being addressed.
- `crisis_route`: reply only if `crisis===true`; class `crisis`, whatever the class says. `action:'reply'` with `crisis:false` is a skip.
- Timeout, invalid JSON, empty, `finish_reason:'length'`: skip. Five consecutive paid skips raise one alert.

**Decision request:** `POST {baseUrl}/chat/completions`, `model`, `stream:false`, `reasoning:{effort}`, `max_tokens`, `response_format` strict JSON schema with the four fields, `provider:{require_parameters:true}`, `usage:{include:true}`, no `temperature`, no `tool_choice`, no `tools`. Messages: one system message (file text), one user message `JSON.stringify({trigger, lines, current})`. Senders are pseudonyms. Lines from the buffer, up to `decisionLines`, each clamped to `decisionLineChars`. `current.text` is at most `decisionCurrentChars` code points, through `shapeCurrentText`: head + … + a window around each focus the ends would lose (the last name, the last crisis term) + … + tail. Parts that touch are joined, so … only marks text left out. A crisis term spread wider than an eighth of the limit has its filler removed. An effective file with no `decisionCurrentChars` falls back to `decisionLineChars`.

### 5.1a A private message: one fixed line

Owner's decision of 2026-12-24, in their words: "私聊之后再说没问题，但我希望现在先回复私聊，暂未支持私聊功能，之类的字眼。" Until then a private message was dropped at step 1 (`dm_closed`) with no reply. Nothing else of private chat exists: no model call, no decision, no search, no memory, no command, and `qq.allowedDmUserIds` must still be empty (doctor and config check `dm_closed`). ID collection (step 0) still records group events only.

**Status: offline-tested; the owner reported on 2026-12-25, from memory and without logs, that the line arrived on `v1.0.1-rc8`** (`unit/direct-line`, `unit/gate-identity`, `unit/normalize`, `seam/direct-line`, `e2e-own/qq-group-reply`). No log of a passive private reply by this program on real QQ has been seen; the Q0 probe once sent a proactive private message, which is another request. The route and body are the locked SDK's (`@tencent-connect/qqbot-nodejs` 1.0.5: `routes.ts` `messagePath('c2c', id)` is `/v2/users/{id}/messages`, `messages.ts` `buildMessageBody` gives `{content, msg_type:0, msg_seq, msg_id}`); whether QQ accepts it for a sender who is not a development-experience user of the bot, and which codes it answers with, is not known.

- **Text:** `persona/policy-lines.zh.json` key `noPrivateChat`: "我暂未支持私聊功能，请到群里 @ 我。" and, on a second line, the sentence for a person in danger that the other fixed lines carry.
- **The message's own words are never read:** `normalize` leaves them behind (§2.1), the gate reads only ids, the bot flag and the timestamp, and the exit is handed `{ eventKey, senderKey, userId, messageId, receivedAt, msgTs }`. No rule check, no danger list, no command, no pairing code. Known gap that follows from not reading the words (a consequence of the design, not something the owner was asked about): a person in danger who writes privately gets the fixed line and its last sentence, nothing more, and no alert is raised.
- **Gate (`gate.js` `directNotice`), in order:** step 1's first four checks (drop reasons `no_effective`, `qq_disabled`, `terminal`, `account`); `messageId` is a non-empty string and `senderId` is a usable id (`no_identity`; `ids.js` `usableDirectId`: a non-empty string of at most 128 characters that is not only dots and holds no slash, backslash, control character or whitespace, since the id becomes a path segment of the answer's request and the HTTP client does not keep `.` or `..` as one; hardening of 2026-12-24, no such id has been seen from QQ); not a bot (`bot`); these are `gate_drop` lines. Then, each ending in the log line below: stale by the rule of step 3 (`stale`: a message delivered again late gets nothing); a global pause (`paused`; a paused group is not one); mode not `live` (`dry_run`); no exit attached (`no_exit`). Then `exit.sendDirectLine(ref)`. No events row is written, `last_event_at` does not move.
- **Exit (`exit.js` `sendDirectLine`), the only place that sends it:** every check again (exit stopped, effective readable, `qq.enabled`, `live`, no terminal close, AppID, ids present and the sender id usable by the same rule, no global pause, inside the passive window of 285 s less the margin); the text through `policy.checkLeak` and `policy.check` like every fixed text (a hit sends nothing, alert `dm_notice_policy`; the line is never reworded and no other line goes in its place); then the limits; then one row in `sends` (kind `dm_notice`, `group_key` the word `direct`, `event_key` the keyed hash of the message id, `msg_seq` 1) and both counters in one transaction; then `markSend(sending)` and one `POST /v2/users/{encodeURIComponent(sender)}/messages` with `{content, msg_type:0, msg_id, msg_seq}` through the one POST site the group parts use. `sendFixed` refuses the key `noPrivateChat`, so the line cannot go to a group.
- **Limits:** one line to a sender in any 60 minutes (`dm_notice_sender:<senderKey>`); 10 per clock hour over all senders (`dm_notice_all:<hour>`), so up to 20 within one hour across the boundary, 10 before it and 10 after; the shared 4-a-minute send limit also applies, which spreads those 20 over four minutes or more (`unit/direct-line` pins the boundary); one message is answered once (a `sends` row for its key already exists: `duplicate`); and the send limits every row counts toward: the account's 12 a minute and 120 an hour, and the per-group 4 a minute for all private lines together, since they share one `group_key` (a development-time choice of 2026-12-24, so a burst of private messages cannot take the minute that group replies need). The counters are spent with the row, before the POST, so a line that failed is not made up for inside the hour. A refusal by a send limit spends nothing. Over any limit: silence.
- **One POST, never a second:** no connect retry (a group part has up to four), no wait for send room, no URL-free resend, no other line, never a proactive message.

| Result | Send state | Log line (`state:reason`) | Other effect |
|---|---|---|---|
| 200 with `id` | `sent` | `sent` | `ext_info.ref_idx` is not read: no `bot_refs` row |
| 200 without `id`; timeout; a socket lost after connecting; 40054005; a code not listed; an HTTP error with no code | `uncertain` | `uncertain:send_uncertain` | Alert `dm_notice_uncertain`. Never posted again |
| Never left this machine (`isDefinitelyNotSent`) | `failed` | `failed:send_not_connected` | No alert, no retry |
| 40034105, 40034100, 40054013 (private codes); 40054002, 40034101, 40054003 (group codes); 40054010 | `failed` | `failed:qq_refused` | Alert `dm_notice_failed`. No group is paused |
| 40034128, 40034005, 304103 | `failed` | `failed:passive_expired` | Alert `dm_notice_failed` |
| 40034006 (content violation) | `failed` | `failed:platform_violation` | Alert `dm_notice_failed`. No private line goes out for the rest of that Shanghai day (`dm_notice_violation:<day>`, log reason `violation_hold`; a development-time choice of 2026-12-24). `violation:<day>` and `interject_paused` are not touched |

The three alert kinds carry the event key and QQ's code, never a group key, and the store keeps at most six of a kind an hour (the rest are counted on the last). 4914 and 4915 are close codes of the connection and are handled as before.

- **Log:** one `dm_notice` line per private message that passed the bot and identity checks: `eventKey` (keyed hash of the message id), `state` (`sent`, `skipped`, `failed`, `uncertain`), `reason`, and `qqCode` and `httpStatus` when QQ answered. Reasons of `skipped`: `stale`, `paused`, `dry_run`, `no_exit` (gate); `stopped`, `no_effective`, `qq_disabled`, `not_live`, `terminal`, `account`, `no_identity`, `deadline`, `fixed_line_unreadable`, `unknown_line`, `policy`, `duplicate`, `violation_hold`, `rate_sender`, `rate_all`, `rate_minute`, `account_rate` (exit). `failed:gate_error` and `uncertain:exit_error` are for a throw in the gate before the hand-over and in the exit. No new log key. With no events row, `clo why` and `clo report` do not show private messages.
- **Status:** `clo status` prints one line: the fixed line exists, and how many were sent in the last 60 minutes (`statusSnapshot().directLinesLastHour`, rows of kind `dm_notice` in state `sent`). Those rows are left out of `sendsNoRef`.
- **Restart:** a row left `sending` becomes `uncertain` in recovery like any other; the message delivered again finds its row and gets nothing.

### 5.1b A follow-up without a second @

Owner's decision of 2026-12-24 (`DECISIONS.md`): after she has answered someone, that person's next lines need no @. **Status: offline-tested** (`unit/gate-followup`, `e2e-own/qq-followup` on both model providers), and the owner reported on 2026-12-25, without logs, that three cases passed on real QQ with `v1.0.1-rc10`: a real follow-up was answered; a closing line and a line to someone else were not. Refusals for counts or money, failures and danger lines are offline-tested only. It does nothing in a group whose owner has not turned on full messages: QQ never delivers a line without an @ there.

- **Switch.** `qq.groups[id].followUp`, optional, off when left out. `buildEffective` writes it only when some group has it on. With it off in a group no state is kept, nothing is logged and no request differs. Turning it on clears no told mark. The window (180 s) and the number in a row (3) are constants in `core/followup.js`, not settings.
- **Anchor.** When a turn of class `at`, `reply_bot`, `name_addressed`, `followup_addressed` or `crisis` ends with at least one part sent or possibly out, `noteOwnTurn` records in memory, by group key and sender key, `{ at, chain, answersEventKey, closed, upTo }`: when, how many follow-ups in a row, which event she answered, and the arrival number of the last line of that person she had before her when she answered. Never her words. An interjection, a fixed line, an ack and a turn with nothing posted open none; nor does an answer to a message no newer than a `/stop`, or to one that came before a `/new` or `/reset` (the arrival number of the last of these is kept per group, in memory). A restart, `/new`, `/reset`, `/stop` and the group leaving the list drop them, and nothing about them is in `clo.db`.
- **Candidate.** At admission, last before the memory buffer, a line that would be `ordinary` (a name with `nameMention` off is) becomes class `followup` when the sender's anchor is open: not closed, `chain` under 3, received within the window. Left out on their face: a quote (`refMsgIdx`, or type 103), a mention of someone else or of everyone, nothing said (`isNoise`: no words, one character, faces and marks alone), a local-rule hit. None of these closes the window. Priority: real @, reply to her, name, follow-up, ordinary.
- **Window lane.** A candidate waits in the 4 s window. `selectJudgedRecords` takes the names as before and gives the places left of `nameWindowMax` to one follow-up per other person, the last. A person who also called her by name is judged on that line. Everything else is what a name gets in `flushWindow`: the lead, the queue behind it, danger lines, merging. So a window with a follow-up buys no interjection decision.
- **No longer one.** A candidate whose switch went off, whose anchor closed, whose answer has left the memory ring, or that was said before her newest answer to that person (`earlier`: it came before the @ she has just answered, which saw it in its history) is `ordinary` again, on its row too, and takes the ordinary path: before the window is sorted, or, if it was already queued, through `judgeCrisis` as its window's representative. So it loses no interjection chance, and a danger line keeps the crisis route. No reason of its own ends such a row. The same happens (`betterPlain`) to one that would be refused for the person's hourly count or for `name_dec`, when the group's interjection rules would take the line at that moment: the window then buys its ordinary decision, for the other people in it too. A danger line with room left on the crisis route is exempt, since it is judged or goes there. Where no interjection could come, the refusal stays as described next.
- **Judged** (`judgeName`). The hourly count of the person is read first (`skipped:sender_rate`; not for a line on the danger list) and taken only on a yes. Trigger `followup`, tier `named`, hold `followup_decision`, and the count `name_dec` (12 per group per hour) shared with names, beside the two decision caps. A refusal ends the row in silence, and one for money or caps sends a danger line to the crisis route, as for a name.
- **The request.** System: `persona/decision-prompt.zh.md` followed by `persona/decision-followup-addendum.zh.md`. User: the usual fields and `last_answer`, her answer to this person whole up to 240 characters, else its first 100, `…` and its last 139, cut from the memory ring by the event it answered at the moment of asking. This is the one case where her words go to the decision model. Before the cut, display names the ring holds (whole names of two characters or more, any case) are replaced by their speakers' codes, since a decision gets no names; a short form she made up herself, or the name of someone whose lines have left the ring, is not. The schema is the plain one; every other request is byte for byte what it was. No search question is asked, so a follow-up is searched for only with `anthropic-web-search`, inside its own turn.
- **Closing.** A skip or an invalid answer closes the anchor, and so does the primary model's own `NO_REPLY` (a development-time choice of 2026-12-24). A refusal before the judgement and a failed turn do not. Closed, the person needs an @, a reply to her or a name she answers. A line judged to be one is still not answered (`skipped:followup_closed`) if the switch went off, or `/new` or `/reset` came, while it was judged; one on the danger list is answered all the same.
- **The turn.** Class `followup_addressed`, `required:false` and `fullAnswer:true`. The frame line says `class=followup`; `persona/AGENTS.md` lets that class and `interject` answer `NO_REPLY`, and the note `FOLLOWUP_NOTE` tells the model that the line came without an @ and may not be meant for her, and that someone who seems to be in danger is answered and never met with `NO_REPLY` alone. Silence, a failure, a refusal by the provider, a content hit, a refusal for money or limits: nothing is said, by no fixed line. The operator gets `crisis_refused` when a follow-up on the danger list, or one the decision model called danger with the caps spent, ends with nothing sent: a provider failure (`host_error`), her silence (`no_reply`), or a content rule or QQ's own verdict (`reply_dropped`). An answer she gives is split into parts, waits for send room and retries a connect failure as an addressed answer does (`exit.js` `fullAnswer`), not clipped like an interjection. It carries neither the member line nor the usage warning. Its pictures are not read; in a group with pictures on it gets the note for a message with none.
- **Log.** One line `followup` with the existing keys: `state` `judged`, `closed` (`reason` `window`, `chain`, `missed`, `gone`, `off`, `none`, `earlier`, `sender_rate`, `decision_cap`) or `not_candidate` (`reason` `quote`, `mention`, `rule`; `rule` is also "nothing said"), `count` (which follow-up in a row) and `durationMs` (her answer to this line). Written for a person with an open window only, so ordinary chat adds no lines.
- **Console.** `clo group set <label> --follow-up on|off`: allowed in live, clears no told mark, takes effect at the bot's next event. Turning it on prints four lines: what it does (3 minutes, 3 in a row, which lines are not looked at, that a judged no or her own silence closes it, silence otherwise, each judgement and answer is paid for); that it works only where the group's owner has turned on 获取群内全部消息, with what the kept rows say about that (`groupReach`: the time of the newest message without an @, or that there is none; a failed read costs only this hint, the switch is already saved); a sentence for the members (go on within 3 minutes, without an @ and without quoting anyone); that the group stays told and `/clo notice` is better sent again, since the notice text now has a sentence about it. `clo group list` shows 追问 开/关, `clo status` 追问 是/否 (`--json`: `followUp` per group). `clo why` shows both classes as 追问 and the `followup` log line as a step (`FOLLOWUP_CLOSED` and `FOLLOWUP_NOT` in `reasons.mjs`; a test reads the codes from the source); `--unanswered` leaves follow-ups out, as she may stay silent on one, and the list does not point out a fixed line on one, which only the crisis route sends. `clo report` counts them on the line described under "`clo why` and `clo report`".
- **A question in two messages.** While an `at`, `reply_bot`, `name_addressed` or `crisis` turn of the same person waits its turn, that person's later plain line stays in that turn's history, as it does with the switch off, although it waits as a follow-up. If the turn is answered, the line is `earlier` and not judged; if not, it is judged against the older answer.
- **Known limits.** A line that arrives while her answer is still being posted finds no anchor yet and is plain chat. Two people talking to each other right after she answered one of them can be misread either way; how often is not known.

### 5.2 Classification from observed facts

`isRealAt = eventType==='GROUP_AT_MESSAGE_CREATE' || mentions.some(m => m.scope==='single' && m.is_you===true)`.

Priority in `classify`: `at` > `reply_bot` > `name` > `ordinary`. `reply_bot` means `refMsgIdx` non-null and `hasBotRef(store.key(refMsgIdx), groupKey)`. `name` means a configured word appears in `text`: `可洛`, `可洛小姐`, and `Clo` case-insensitive at a word boundary. The decision judges whether she is really being addressed.

| Observed shape | Class | Pays |
|---|---|---|
| `GROUP_AT_MESSAGE_CREATE`, leading space, no `mentions` (full-message off) | `at` | addressed |
| `GROUP_MESSAGE_CREATE`, `scope:'single', bot:true, is_you:true` (full-message on) | `at` | addressed |
| Same, plus `<@all>` | `at` | addressed |
| `scope:'all', is_you:true`, `bot` absent | `ordinary`, `mentionsAll` | interject |
| `scope:'single', bot:false, is_you:false` (another member) | `ordinary`, `mentionsOther`; `name` if a name word is also present | interject or named |
| `mentions[].bot===true` with `is_you` not true | `ordinary`, `ambiguousMention` logged. Never a fallback | interject |
| No `mentions`, name word in text | `name` | named |
| No `mentions`, plain `@可洛` typed by hand | `name`. Not a real @ | named |
| No `mentions`, URL or anything else | `ordinary` | interject |
| Type 103, `scope:'single', is_you:true`, `[图片]` | `at`. Placeholder in text. Not reply-to-bot on its own | addressed |
| Type 103, no mention, `ref_msg_idx` matches `bot_refs` | `reply_bot` | addressed |
| Type 103, no mention, no match | `ordinary` with placeholder. Placeholder-only: context only, `skipped:noise` | interject |
| Type 0, `ref_msg_idx` matches `bot_refs` | `reply_bot` | addressed |
| `author.bot===true` | Dropped at G2 | none |
| Slash text after tag removal | Command at G4, before classify | none, or addressed per §5.4 |
| `C2C_MESSAGE_CREATE` | Never classified: the one fixed line of §5.1a, or nothing | none |

### 5.3 Who pays

| Work | Tier | Hold |
|---|---|---|
| `ordinary` decision | `interject` | `decision` |
| `name` decision | `named` | `decision` |
| `followup` decision | `named` | `followup_decision` |
| `crisis_route` decision | `addressed` | `decision` |
| `interject` reply | `interject` | `reply_optional` |
| `name_addressed` reply | `named` | `reply_required` |
| `followup_addressed` reply | `named` | `reply_optional` |
| `at`, `reply_bot`, `crisis` reply | `addressed` | `reply_required` |
| A connect retry of any of the above | Same tier as the call | Same hold kind, a row of its own |
| Owner `/new`, `/reset`, `/stop` | `none` | No hold, and no model call |

Local turn context passed to the host: `wasMentioned` and `explicitlyMentionedBot` are true for every class except `interject`. So only `interject` may stay silent under `silentReply.group:'allow'`.

### 5.4 Owner commands (group scope only)

Owner means sender is in `group.ownerMemberIds`, exact case. `qq.owner.dm` is not consulted; the observed `user_openid`/`member_openid` match is two samples only.

| Command | Handling | Reply |
|---|---|---|
| `/clo status`, `/status` | Local | Fixed one line: mode, this group paused or not, told or not. No cost, token, model, session key |
| `/clo notice`, standalone only | In the gate: `exit.sendNotice(ref, variant)` with the variant `{chat, search, images, models}` in use for this group (`core/notice.js`; `models` holds the model-table ids of the primary and decision models, or null for an id the table does not know). The fixed parts of `persona/group-notice-lines.zh.json` go as passive replies to the owner's message, never through the model. Each variant carries `{primary}`, `{decision}` and `{media}` once each (`{media}` is the file's `media.off` or `media.on`, by the group's picture switch); the exit fills in the display names (`fillNotice`, "Opus 5.5") before the length and policy checks, and an unknown model fails `unknown_model` with the fixed ack and alert `notice_unknown_model`, so no placeholder reaches QQ (developer's choice of 2026-12-15, offline-tested only). Every part must be confirmed sent before control `notice_sent:<groupKey>` = `{chat, search, images?, models, at, text?}` is written; then the group is told. `text` is the stamp of the text that went out (`noticeStampOf`: the first 16 hex of the sha256 of the filled parts joined by a newline; a hash of the program's own fixed text, nothing a member said), which `sendNotice` returns as `textSha`; the store keeps it only when it is a stamp, so a missing or malformed one never stops the group from being marked told, and the record is then written without it (section 7.5, "How a group was told"; owner's decision of 2026-12-24). Not pausable, like an ack. Sending it again re-marks. Owner decisions of 2026-12-11 and 2026-12-14; offline-tested only | The notice parts. When no part went out for a local reason (content rule, rate, unreadable file), one fixed ack `告知没有发出，原因见本机 clo status。` and an alert (`notice_policy`, `notice_rate`, `notice_unreadable`, `notice_too_long`, `notice_unknown_model`); when QQ refused the first part with an error code (40034006, a group code, a passive-window code) nothing more, as in section 6.3; after an uncertain or partial send nothing more, alerts `send_uncertain` or `notice_incomplete`. Event `completed:cmd_notice`, else `failed:notice_<reason>` |
| `/clo usage`, standalone only, **any member** (user's decision, 2026-12-21; the one exception to owner-only commands) | In the gate, before the owner check. dry-run ends `dry_run:would_cmd`. For a member: paused → `paused:paused`; group not told → `skipped:notice_pending`; one per sender per 10 minutes and 6 per group per hour, else `skipped:usage_limited` (developer's choice). The owner skips these counters | `exit.commandAck` with `usageText`: percent left today for @ (all), name, interjection (the lower of its own tier and the search line), searches left `a/b` when search is on, and the month's percent left when `monthlyUsd` is set. No amounts, no model. Event `completed:cmd_usage` (member) or `completed:cmd_owner` |
| `/clo pause`, `/clo resume` | Local, this group. `all` for global. `resume interject` clears the latch | Fixed ack |
| `/new`, `/reset`, standalone only | In the gate, never forwarded: clears the group's memory ring. Bypasses the queue | Fixed ack |
| `/stop`, standalone only | In the gate, never forwarded. Bypasses the queue and aborts the group's running turns through their signal. Messages older than it that have not started (real @, reply-to-bot, name, window representative) end `skipped:owner_stop` and spend nothing, because the gate refuses any turn no newer than `/stop`. Crisis-list messages still go on and get the failure line. An interjection route stops even with crisis words unless the model flagged crisis, and also when its timestamp is no newer than `/stop`'s. A reply waiting for send room stops too, unless written for a person in danger. A member's `/stop` has no effect | Same. The aborted turn finishes `failed:aborted` and an ordinary turn sends no fixed line. A running required turn for a person in danger (user decision, 2026-11-06): if no part of it went out, the gate posts `modelFailed` once through `sendFixed(..., { exemptFromCap: true })`, which skips the `failline` cap and spends no slot, and is still subject to pause, the passive window and send rate (it waits for room once, inside the window). Either way it raises alert `crisis_refused` with reason `owner_stop`, after the line attempt settles, with `state` `line_sent` or `line_refused` when a line was due. If a part already went out there is no line and the alert has no `state`. No other caller passes `exemptFromCap`. The stop time is kept in control `owner_stop:<groupKey>`, so after a restart a message strictly older than it counts as older than `/stop`, and one in the same second does not |
| Any other slash text, `/clo model` and any other `/clo` included | Not a command: ordinary text through the normal triggers, for the owner and members alike (`core/commands.js` `listedCommand`). Model changes are console only | As for any text |

- An owner's ordinary message is ordinary text, so inline directives and bare abort words do nothing special.
- In dry-run every command is `dry_run:would_cmd`, sends nothing, reaches no model. Control in dry-run is console only.
- Commands bypass G8, so an owner can resume. Their ack goes through `exit.commandAck`, which requires `live` but is exempt from pause.
- A non-owner's `stop`, `停止` and similar are plain text, and a member's listed command ends `ignored:cmd_non_owner`.

**Slash text that is not a listed command** is plain text for everyone. This differs from the plan, and the user decided it (`DECISIONS.md`); `tests/e2e-own/qq-slash-text.test.mjs` covers it, and that a slash word in front of danger words never costs the person their answer.

**Host (deleted).** Under the host, command-shaped slash text was ignored, the host's own command parser decided what reached the model, and `/new`, `/reset` and `/stop` were forwarded to it with `commands.authorized:true`; the locked host was probed with mock QQ and a mock model before the rule was written. The table's "Reaches host" column, the probe's findings and the owner-side test of the host suite are at tag `openclaw-last`.

## 6. Exit

`connection.js` constructs the SDK object and hands it only to `createExit`. Nothing else may hold it. There is no other send surface: the bot loads no plugin entry and listens on no port. *(Host (deleted): the host's outbound `sendText` threw and logged `outbound_send_attempt`; tag `openclaw-last`.)*

### 6.1 `collect` (the turn runner hands over the reply)

The turn runner (`core/turn.js`) calls `collect` once, with the whole text and `kind:'final'`. The table is what `collect` does with any call. Whether a text is a silent token is decided in one function, `isSilentReply(text, turn)` in `core/silent.js`: the turn runner asks it before it calls `collect`, and the exit asks it in `collect` and again in `finishTurn` on the shaped text, so the two cannot read a reply differently.

| Payload | Result |
|---|---|
| Turn unknown, stopped, or `kind!=='final'` | `{visibleReplySent:false, suppression:{reason:'channel_transform', cancelReason}}` |
| `isError:true` | Set `turn.hostError`, log `exit_drop host-error-text`, same suppression. Provider and host text never reach QQ |
| Empty, or a silent token (`NO_REPLY`, `HEARTBEAT_OK`, `ANNOUNCE_SKIP`, `REPLY_SKIP`, any case, with surrounding whitespace, punctuation or symbols) | Same suppression. `finishTurn` also tests the shaped text, and a token there ends the turn as empty. On a required turn, text followed by a token is still posted as text |
| On an optional turn (`required:false`: `interject` and `followup_addressed`): text that holds one of those tokens as a whole word anywhere | Same suppression, and the turn ends `silent`/`no_reply` with nothing posted, as for the bare token. A development-time choice of 2026-12-24: an interjection that declined and gave its reason (`NO_REPLY` then a line in brackets, or a sentence ending in `NO_REPLY`) used to be posted with the token in it. Read the same way for `followup_addressed` (§5.1b). "Whole word" means no ASCII letter, digit or underscore on either side, so `NO_REPLYING` and `NO_REPLY_YET` are text; Chinese text may touch the token. Up to two underscores may wrap the token (underscore emphasis: `_NO_REPLY_ 闲聊`, `__NO_REPLY__（闲聊）`), as the bare reading already takes them for punctuation; a letter, a digit or a third underscore past them still makes a longer word (`X_NO_REPLY`, `NO_REPLY_2`). A token that only shaping puts together (`**NO**_REPLY 不接话`) is caught by the exit's second reading, on the text it would post. Known cost: an interjection that only talks about a token is dropped too. Required turns (`at`, `reply_bot`, `name_addressed`, `crisis`) are read as before |
| Command turn | Discard text, same suppression. `finishTurn` sends the ack |
| Otherwise | Append to the turn buffer. Return `{messageIds:[], visibleReplySent:true}`. No POST |

### 6.2 `finishTurn`

*Host (deleted): text the host delivered as an ordinary final (its notices) was cut here by exact text or shape; the own runtime has no host, so no notice filter (tag `openclaw-last`).*

Text = buffer joined with `\n\n`. Then:

0. Command turn: `commandAck` with the fixed ack, state `completed:cmd_owner`. Host text is discarded. Stop here.
1. Aborted: state `failed:aborted`. Nothing sent. For a turn in danger aborted by `/stop`, the gate, not `finishTurn`, may then post the failure line (§5.4).
2. Empty text: required turn sends `modelFailed` through `sendFixed` (`quotaOut` when the gate says this turn's error was the provider's limit or balance, `limitPauseOf`), state `failed`, reason `host_error` or `required_no_text`, alert, unless paused. Optional turn: state `silent`.
3. `authorizeReply`, in order. Each failure is a drop with a logged reason:
   1. `getEffective()` readable. 2. `mode==='live'`. 3. `terminal_close` unset. 4. `appId` matches. 5. Turn in `dispatching`, group still admitted. 6. Not paused (global or group). 7. `now < deadlineAt`, otherwise `failed:deadline`. Never converts to proactive.
4. `policy.checkLeak` on the whole text with current secrets and this turn's raw IDs, then `policy.check`, also on `checkFormForQq(whole, turn.inboundUrls)` when that form differs from the shaped text. Only `shapeForQq`'s result is posted. A throw counts as a hit. **Hit:** state `policy_dropped`. Required class sends `policyDropped` once. `interject` is silent. Bump `policy_drop:<day>:<ruleId>:<path>`. No retry, no rewrite, no re-generation, no split, no alternate path.
5. Plain text: strip Markdown emphasis, headings and fences; `[a](b)` becomes `a b`. Fenced and inline code keep their characters, and a one-line fence keeps its content. Since 2026-12-25 the shaping also takes out what else only a renderer would use: a table (only where its separator row is there: the row goes, the cells are joined by a full-width space, an empty cell is `—`), a line of nothing but `---`, `***` or `====`, `<br>` (a new line; a space in a table), pairs of `<b>`, `<i>`, `<u>`, `<strong>`, `<em>` without attributes, the backslash before `_`, `~`, a backtick, `#` and `>`, before a pair of `*` around words that are not all ASCII or a `*` between two numbers, and before `|` in a table, and the `##` of a heading written as a list item. Left as they are: `a|b` in a sentence, `a<b>c`, a lone tag, a pair of tags or a `<br>` that the sentence is about (a blank inside the tags, only an "and" between them, a blank on both sides of the `<br>`), a line of underscores (a blank to fill in), a `---` under the last figure of a sum or beside a line of dots and dashes, LaTeX, and all code; and every other backslash, because a command, a path or a regular expression written outside code does something else without it (`del temp\*.tmp`), while one too many is only ugly. What this joins is read by the second check (step 4) and by the URL guard, which run on the result. `msg_type` stays 0. This and step 6 run after the policy check, so the policy sees the model's own text.
6. URL guard: any `http(s)` URL not in `turn.inboundUrls` becomes `[链接已移除]`. Search material never carries URLs: the search adapter keeps them (`docs/search-contract.md` section 4), source names carry no dot, and the program's source line is checked with the rest of the text, so no other source of URLs exists. The guard also covers code and runs on the check form, so markup inside code cannot hide an address. It leaves a CIDR block, and a bare host followed by an ASCII call when no `/`, `?` or `#` follows the closing bracket. `findUrls`, `extractUrls` and `removeUrls` do not have these exceptions.
7. Split: group `maxPartsGroup` parts of at most `maxPartChars`, on paragraph then sentence boundaries, then truncated. `interject`: 1 part, cut at the last sentence end within `interjectMaxChars`.
8. `insertSendParts` atomically (rate). State `delivering`. Refused: a required turn waits for room once, inside the deadline, then rechecks the hard stops. An interjection does not wait. Still refused: `failed:send_rate`, alert, and on a required turn the failure line if nothing was sent. A wait ends early on `exit.stop()` or `/stop` (polled every 250 ms).
9. For each part, first the hard stops in this order: exit stopped, deadline, owner `/stop`, then mode, terminal, account, group admission, pause. Any of them ends the turn with its reason (`exit_refused`, `deadline`, `aborted`, `paused`) and marks the remaining parts `aborted`. A reply written for a person in danger does not stop on `/stop`, because the gate's `ownerStopped` stays false for it. Then `crashpoint('before_post')`, `markSend(sending)`, `bot.api.post(path, {content, msg_type:0, msg_id, msg_seq})`, `crashpoint('after_post')`, record the result. Stop at the first non-success; remaining parts `aborted`. A connect retry also honours `/stop`: `failed:aborted`, no `send_not_connected` alert. A POST already on the wire cannot be recalled.

A turn's parts, fixed lines, acks and the notice go to the group route only: `/v2/groups/{encodeURIComponent(groupId)}/messages`. The C2C route `/v2/users/{id}/messages` is used for one thing, the fixed line of §5.1a. Both go through one POST site in `exit.js` (`postText`). `msg_id` is always present. There is no code path without it.

`msg_seq` comes from the `sends` table: `MAX(msg_seq)+1` for the event, not a hash. Fixed lines and URL-stripped resends get a new seq.

### 6.2a The member line

A turn of class `at`, `reply_bot` or `name_addressed`, in a told group whose `memberLine` is on (default on; `clo group set <label> --member-line on|off`), not in danger, from a member whose salted hash is not in `notice_members`, carries `turn.memberLine:true`. After every policy check of the reply and the split, the exit checks the line itself (a hit drops the line, never the reply), then puts it at the end of the last part if that part stays within `maxPartChars`, as a part of its own while there are fewer than 4 parts, or drops it. `finishTurn` returns `memberLineSent` true only if the part carrying it was confirmed sent; the gate then writes the member's hash. The line is left out of `posted`, so it never enters her memory ring. Interjections, fixed lines, acks and the notice never get it. `notice_members(group_key, hash, at)`: `hash` is HMAC-SHA256 under meta `notice_salt` (not `hmac_salt`) of group id and member id; no raw id, nickname or text. Created at open with `CREATE TABLE IF NOT EXISTS`, so the schema stays at 2. The janitor deletes rows older than `retention.reservationDays` and, with the groups on the list, rows and `notice_sent:*` controls of any other group. Every clear of `noticeGiven` (`clo provider use`, `clo search enable`, `clo move import`, `clo upgrade` with changed recipients: all groups and a new salt; `clo group set --search on`, `clo group remove`: that group) clears these too. Offline-tested only.

### 6.2b The usage warning

Owner's decision of 2026-12-24 (`DECISIONS.md`, "用户定的（2026-12-24，rc9：用量提醒、追问、六项控制台改动）"); the details below are development-time choices. **Offline-tested only** (`unit/usage-warn`); nothing of it has been seen on real QQ.

- **What it is.** One fixed line, `persona/policy-lines.zh.json` key `usageWarn`: "提示：我今天的用量额度快用完了，用完之后要等额度恢复才能再回答。" It is the last line of an answer she is sending anyway, once per group per Shanghai day. It is never a message of its own, so there is no new send path, no new send kind and no request without `msg_id`. It holds no amount, percent, model name or command. The program adds nothing about it to what the model is given and no prompt changes (one route by which the line can still reach the model is under "Known limits"); the notice text is unchanged and no group's told mark is cleared.
- **Setting.** `budget.warnAtPercent`, an integer 0 to 99; 0 is off; not written means 80 (`USAGE_WARN_PERCENT_DEFAULT`). `clo apply` always writes the resolved number into the effective file. An effective file without the key (an older build's, or a test's own) means off. The running process reads it at each answer, so `clo config set budget.warnAtPercent <n>` takes effect without a restart.
- **The figure** (`ledger.usedBefore({ eventKey })`, beside `quotaOut`, which has since 2026-12-25 one figure with `reserve`, §4.5): every reservation row of today that is not this message's, settled rows at their cost, unsettled rows at their hold, without the hold of any turn still running; on OpenRouter the chat part is the larger of that and the Key's own figure. The two functions differ in one thing: this message's own hold, which is always open when the gate asks, is left out before the larger of the two is taken. The Key's figure has no holds in it, so taking the hold off that would make the day look less used than it is. `quotaOut` takes it off afterwards; it runs for a turn refused before its reply was reserved. Where there is no such hold, one test holds the two to the same number. To it the gate adds this answer's own reply cost, from the usage its model call just returned, priced as settlement prices it (0 when no usage came back). So the answer that crosses the threshold carries the line itself. This message's own decision and search rows are not counted, a small undercount. The figure is one for all groups. It is not the one `/clo usage` shows: that one includes the running turn's worst-case hold.
- **What it is compared with** (`warnLineMicros`). On OpenRouter: the smaller of today's `addressed` line and `budget.keyDailyLimitUsd` when that is written above 0, because with the template's figures the Key's limit stops her first. The Key's limit counts a UTC day and the figure a Shanghai day; they are compared as they are. The figure includes today's search rows also when it is compared with the chat Key's limit, although `openrouter-sonar` bills them to the search Key and `perplexity-search` to Perplexity: with search on, the warning can come well before the chat Key is near its limit (with $1.60 for the chat Key, $0.90 of chat and $0.40 of search read as 81%, the chat Key being at 56%). On Anthropic: the `addressed` line only; the workspace's monthly cap or prepaid balance is not seen, and `clo status` says so. Due means `(figure) * 100 >= warnAtPercent * warnLineMicros`, with a line above 0.
- **Which answers** (`gate.js` `wantsUsageWarn`, called in `runFlight` after the model call and before `exit.finishTurn`). Only a required turn (`at`, `reply_bot`, `name_addressed`) that is not for a person in danger. Never an interjection, a fixed line (`sendFixed` knows no key `usageWarn`: the line is read by `loadTailLines`, apart from `loadFixedLines`), a command's ack, `/clo usage`, `/clo notice`, the reminder of an untold group or the private line. A failed read gives no line.
- **Placement** (`exit.js` `placeUsageWarn`, in `finishTurn` after the split and after the member line). Appended to the last part as `\n<line>` when that part stays within `qq.maxPartChars`. When it does not fit: nothing is placed and nothing claimed, log `exit_drop` reason `usage_warn_no_room`, and the group's next answer tries again. There is no part of its own. When the member line (§6.2a) was placed on this answer, the warning is neither placed nor claimed; the group's next answer carries it. The line is checked on its own with `checkLeak` and `check`: a hit drops the line (`usage_warn_policy`), never the reply, and the line is never reworded. A lines file without the key, or with one that is no text, drops only the warning (`usage_warn_unreadable`); every fixed line still loads.
- **Once a day.** Counter `usage_warn:<groupKey>:<shanghaiDay>`, claimed with `bumpCounter(key, expiry, 1)` as the last thing before `deliver`. A group that already has its counter gets nothing and nothing is logged. A crash between the claim and the post leaves it spent: that group gets no warning that day, never two on one day's claim (the day of the claim, not of the posting: "Known limits").
- **After delivery** (`settleUsageWarn`). Over all send rows of this event whose `text_sha` is the carrying part's, as first reserved or after the URL-free resend of 40054010 (which leaves the first rows aborted beside the new ones): the counter stays spent if any such row is `sent`, `uncertain`, `sending` or `failed`; it is deleted (given back) only when every such row is `aborted` or `pending`, or there is none. So an uncertain send counts as given, and a part QQ refused is not attached to later answers that day. `finishTurn` returns `usageWarn`: `sent`, `uncertain`, `failed`, `not_sent` (given back) or `unknown` (the lookup failed; spent). The gate logs `usage_warn` with `eventKey`, `groupKey` and that state.
- **40034006 on the carrying part.** The existing handling is unchanged (no retry, no rewrite, no fixed line, `violation:<day>`). In addition the counter `usage_warn_violation:<shanghaiDay>` is set, and while it is set no group gets the line for the rest of that Shanghai day: log `exit_drop` reason `usage_warn_hold`, once per answer that would have carried it. One alert of kind `usage_warn_violation` (event key and group key, as alerts carry today) when the counter is first set. The platform is not probed with the same sentence again.
- **No store error may cost the answer.** Everything before and including the claim is in one `try`: an error places no line, logs `usage_warn_error`, and the reply goes out. The lookup and the give-back are in another: an error leaves the counter spent and the reply's own result is returned as it was.
- **Memory ring.** The line is stripped from `posted`, as the member line is, so it is never among her words in the group's memory. At most one of the two program lines is on an answer.
- **Console.** `clo status`: one line (threshold or off, today's used percent by the figure above with no message of its own, groups warned today, the hold when set, and on Anthropic that the provider's cap is not seen). `clo config show`: the row for `budget.warnAtPercent`. `clo why`: a step for `usage_warn` and sentences for the five `exit_drop` reasons. Percent and amounts appear on the console only.
- **Known limits.** A group that stays silent while other groups use up the pot gets the used-up line with no warning before it. One large answer can go from below the threshold past the whole line; it then says "nearly used up" and the next message gets the used-up line. Where another cap is lower than what the warning compares with (the Anthropic workspace cap, a provider pause), she can stop with no warning. On Anthropic, unsettled rows count at their hold until the owner accepts them, so the warning can come early on such a day. The claim is for the Shanghai day at which it is made, and a required answer may then wait for send-rate room inside its passive window: one claimed just before midnight and posted just after it says that today's usage is nearly used up when a new day has begun, and if that day reaches the threshold too, the group sees the line twice on one calendar day. When someone quotes an old answer of hers that ended with the line and that answer is no longer in memory, the text QQ attached to the quote is given to the primary model as it is (§8.5), the line in it included; the member line has the same exposure. Neither is changed in code.

### 6.3 Send results (SDK `ApiError`: `httpStatus`, `bizCode`)

| Result | Send state | Event result | Other effect |
|---|---|---|---|
| 200 with `id` | `sent` | Continue | `addBotRef(store.key(ext_info.ref_idx))` if present |
| 200 without `id` | `uncertain` | `failed:send_uncertain` | Alert |
| 40054010 (URL refused) | `failed` | One resend with all URLs removed, new seq, kind `reply_url_stripped`. The hard stops run before its rows are inserted. If the rate refuses it, a required turn waits once for room, inside the deadline; an interjection does not wait; the refused row still counts toward the rate. Second refusal, or nothing to remove: `failed:group_error` | Never obfuscates URLs. On a required turn the failure line goes out only if no part was sent, and the same holds for a rate refusal during the resend |
| 40054005 (dedupe) | `sent` only if a prior `sent` row for this event and seq has the same `text_sha`; otherwise `uncertain` | `completed` or `failed:send_uncertain` | Not assumed sent |
| 40034128, 40034005, 304103 (passive window or ID expired) | `failed` | `failed:passive_expired` | Addressed: alert |
| 40034006 (content violation) | `failed` | `failed:platform_violation` | No retry, no rewrite, **no fixed line**, text never feeds rules or prompts. `violation:<day>` at 2 sets `interject_paused` and alerts |
| 40054002, 40034101, 40054003 | `failed` | `failed:group_error` | `group_paused:<groupKey>`, alert |
| 40034105, 40034100, 40054013 (DM codes) | `failed` | `failed:group_error` | Should not occur on a group send. Alert. For the private line see §5.1a |
| Timeout, network error, unknown code | `uncertain` | `failed:send_uncertain` | Never re-POST |

This table is for a send to a group. The fixed line for a private message has its own, in §5.1a: one POST, no retry of any kind, and no group effect.

Alerts go to the event log and the `alerts` table, read by `status`. No proactive DM, because that path is unproven.

### 6.4 `sendFixed` and `commandAck`

`sendFixed` applies: effective readable, `live`, no terminal, admitted, **not paused**, within deadline, `failline` counter for `modelFailed`, or for the quota lines `quotaDay` and `quotaOut` their own two (1 per person, skipped for someone in danger, and 6 per group in a clock hour); or for the lines of a dropped message `askedOften` and `missed` two of their own with the same limits (`droppedline`); read before the insert, spent only after it succeeds (the per-person one only once the post was sent or is uncertain), `policy.check` on the line; a quota line that hits a rule falls back to `modelFailed` under its own `failline` counter, one part, kind `fixed_line`. `commandAck` is the same but exempt from pause and `failline`, kind `command_ack`. If refused for send rate it waits for room once, inside the passive window, then alerts `command_ack_refused`. Both are passive replies with `msg_id` and use the same POST routine as `finishTurn`. `sendFixed(ref, 'modelFailed', { exemptFromCap: true })` skips the `failline` check and does not spend it, and waits for send room once like `commandAck` (shared helper `sendWaitingOnce`), every check running again on that send. Only the gate passes it, for the one case in §5.4: `/stop` aborted a running required turn for a person in danger and nothing of it went out. Every other fixed line gets a single try. `exit.isStopped()` tells the gate whether an `exit_refused` came from shutdown.

`authorizeReply`, `sendOneLine` and `mayRetrySend` treat `qq.enabled=false` the same as the group being removed (`not_admitted`), because the host defers the channel reload until active work ends, so turning QQ off does not stop a running turn by itself.

## 6a. Pictures

Per group, off by default (`qq.groups[id].images`; `clo group set --images`). User's decision, 2026-12-22; numbers chosen in development are marked so in `DECISIONS.md`. Offline tests only.

- **Which turns:** `at`, `reply_bot`, and `name` judged to be addressed to her. Never an interjection, a crisis route or a line that hit a local rule. The decision model never sees a picture.
- **Order in `runFlight`:** reserve, read the pictures, check pause, mode, admission and the switch again, claim searches, call the model. A `/stop` or a shutdown during the read ends the turn as `failed:aborted` and releases the hold.
- **Reading (`channels/qq/imageFetch.js`):** GET over https to exact host names, no redirect, no token or Key; at most 2 per turn and 10 s in all; 7 MB each on Anthropic, 3.5 MB on OpenRouter; 8000 px a side; the format is taken from the first bytes. Statuses: `ok`, `too_big`, `too_long`, `unsupported`, `failed`, `over` (past the two, or left out by the input bound); the gate adds `limited` (`limits.picturesPerSenderPerHour` picture turns per person per clock hour, default 10) and `off`. In test mode only loopback is read.
- **Shrinking a large photo (`channels/qq/imageShrink.js`, `imageShrinkWorker.js`, `jpegCodec.js`):** a JPEG over the byte limit or over 8000 px a side is made smaller locally before it is sent. Only 8-bit baseline or extended sequential Huffman files with one (grey) or three (YCbCr) components are read, with sampling factors 1, 2 or 4 and restart markers. Progressive, arithmetic, CMYK, RGB-coded and 12-bit JPEGs, PNG, WebP and GIF are not shrunk, nor is a shape longer than 3:1 (a long screenshot, whose text would become unreadable), nor more than 120 million pixels. Those keep `too_big` or `too_long`.
- **Scale and output:** each 8x8 block is decoded straight to n x n pixels, n the largest of 1 to 8 whose long side is at most 3200 px, so full-size pixels are never held. The provider scales to about 2576 px by itself. The Exif orientation is applied, all metadata (a colour profile too) is dropped, and a baseline 4:2:0 JPEG of quality 85 is written, or of quality 60 when that does not fit the byte limit.
- **Reading more:** past the byte limit only a photo that can be shrunk is read on, up to 20,000,000 bytes, judged by its first bytes. Another format stops at its first bytes when its length was announced, else at the byte limit. An announced length over 20,000,000 is not read at all. Download and shrinking share the 10 s for all pictures of the message.
- **Worker thread:** the work runs in a `node:worker_threads` worker, one picture at a time in the process, with an empty environment, a heap limit, and no hold on the process. It is terminated on the turn's signal or the deadline. A failure, a crash or a timeout gives the status the picture would have had without shrinking.
- **Log:** `image_read` keeps its keys. A shrunk picture has state `ok`, reason `shrunk`, and `bytes` = the bytes sent. For `too_big`, `bytes` is the file's size when it was read to the end, else null. A failed attempt to shrink is not marked as such.
- **Evidence:** offline tests only, with files written by Pillow as the independent reference. Measured in the development container on a synthetic 8160x6144 photo: about 1 s, about 50 to 60 MB of extra memory while it runs, main loop gaps under 12 ms. No real phone file and no real provider has been tried.
- **Request (`turn.js`, both adapters):** base64 pictures before the message text, never an address. The message JSON gets `images: [{ from, by?, status }]`. `persona/image-notes.zh.md` joins the search notes in the second system block. A turn without pictures in a group with the switch off sends the bytes it always did. Each picture counts 4784 tokens toward `contextTokens`; one that does not fit is left out, the last first. The gate drops the pictures when the turn ends.
- **A picture sent just before, on its own:** only who and when is kept, 2 minutes, in memory. The turn carries `{ from: 'earlier', status: 'not_read' }` and she asks for a quote. A picture read with its own message is forgotten here, so a follow-up is not told it was unread. A quote with no picture to read logs `image_read` with state `none`.
- **Refused requests:** 400, 413 or 422 on a request with pictures, with no usage and no limit named, settles at 0 and is no strike toward `provider_fail`. When the error names a picture (two Anthropic error codes; on OpenRouter no error does, so every one is unclear there), that person's pictures are `off` for the day; when it does not, three in a day turn pictures off for everyone until the next day. Alerts `image_rejected` and `image_paused`.
- **Logs:** `image_read` has the kind, the status, the byte count and the host name, and `other` for a host outside QQ's suffixes. Never an address.

### `clo why` and `clo report` (read-only)

Code: `src/cli/why.mjs`, `src/cli/report.mjs`; shared readers in `src/cli/journal.mjs`, sentences in `src/cli/reasons.mjs`. Offline tests only: `tests/unit/cli-why.test.mjs`, `tests/unit/cli-report.test.mjs`.

**Reading.** `clo.db` is opened with `readOnly`, in one read transaction; it is never created, migrated or narrowed, and neither command writes a log line. On a database no process has open, SQLite may leave empty `-wal` and `-shm` files beside it, as `clo doctor` does. A schema newer than the build is refused. `events.jsonl` is read first, then `.1`, `.2` and on: a rotation between two reads then repeats a file instead of losing one, and a repeated file is known by its first line. Damaged lines are skipped. Missing logs, a missing or empty database and an unreadable `config.json` are said, not failed on. Group names come from hashing the configured group ids with the store's salt; a group no longer configured shows the start of its hash.

**`clo why [--n 20] [--unanswered] [--group <label>]`** lists events newest last: number, Shanghai time, group, kind, outcome, cost, first 8 characters of the event key. Numbers count back from the newest over all rows, so a filter does not change them; `--n` is 1 to 200. Cost is the event's reservations as the ledger counts them (settled at the figure, released at 0, else the hold, marked as including a hold). `--unanswered` keeps an @, a reply to her, a name, or a message dropped before it was sorted, that has ended with no reply part confirmed sent; merged events are left out.

**`clo why <number | key prefix>`** prints one event: the log lines carrying its key as steps, its sends, reservations and alerts, and the next command where there is one. For a pause it reads whether the pause still holds. Lines from before `decision` carried an `eventKey` are not attributed to any message; the decision still shows as a cost row.

**What is never printed:** raw ids, message text, search words, display names, local paths, the tier of a reservation. A value from a log line is printed only if it is a short token, else `?`.

**Messages in danger.** The class `crisis` is not on the row, and these commands do not reveal it: an ordinary message with a reply hold shows as an interjection, the list mentions a fixed line only for a message that addressed her, and alerts whose kind starts with `crisis_` are left out of `clo why` and counted under one neutral line in `clo report` that points to `clo alerts list`. The one-message view still lists every line that was really posted. An @ or a reply that ended on a decision was over its sender's hourly count and is shown as `sender_rate`, like any other over it. Weaker tells remain: such a message has a small decision cost, and an ordinary one can show as skipped by the decision model, or as an interjection, in a group with interjections off or in quiet hours.

**Reasons.** Every reason, refusal, picture state and alert kind the code can write has a Chinese sentence; an unknown one is shown as its code. `cli-why.test.mjs` parses the source and fails when one has none, so a new reason needs its sentence in `reasons.mjs` in the same change.

**`clo report [--days 7]`** covers whole Shanghai days, today included, 1 to `retention.eventDays`. It says when the event rows or the logs start later than the period.
- Costs by use, group, kind and day come from `reservations` by `local_day`. Rows with no event (deleted, or the unattributed OpenRouter Key difference) have a line of their own.
- Answers: replies by kind; mean and nearest-rank 90th percentile of cost and of the time from receipt to the first confirmed part; unanswered messages by reason.
- From the logs: primary model tokens and the share read from cache (`cacheRead / (input + cacheRead + cacheWrite)`), replies cut at the token limit (`turn_model` state `length`, or `turn_length` in older lines), searches, pictures.
- Searches: *offered* is a turn with inline claims, or one where a decision was asked whether to search; *made* is `search_inline.requests` (`calls` without it) plus `search_call` lines with a duration; *cited* is a turn whose `turn_source` is `used`, or, with no such line (Sonar), one with a successful search.
- Alerts by kind, merged ones included.
- With `budget.monthlyUsd`: the period's spend and a projection, the spend so far plus the average pace since the first day of the period with a cost row (at least one day) times the days left.

On Anthropic it says that the figures are local estimates.

**Ordinary messages by the step that stopped each (in the plain report; rc9, offline-tested only).** After the unanswered sections the report prints one block per group: every group in `qq.groups` by its label, and any other group that has such rows. The rows are those of the period with class `ordinary` or `interject` (the gate re-classes an ordinary message once a reply is approved, so `ordinary` alone would never show an interjection). A name said in a group with the name call off is stored as `ordinary` and counts here. The block is computed in JavaScript from the rows the report already loads, with `kindOf` and the sentences of `outcomeText`; there is no second query.
- Five steps, in the gate's order, and `其他` for a reason with no step (shown only when it is not empty): not handled (`没有处理`: paused, dry-run, group not told, restart, `/stop`, queue full, expired, a gate error or an exit that refuses everything before any turn); stopped by a switch, the quiet hours, a count, the local check or money (`interject_off`, `interject_latch`, `quiet`, `cooldown`, `hour`, `day`, `inflight`, `rule`, `decision_cap`, `decision_paused`, `budget`, `paid_paused`); the decision model said no (`decision_skip`, `decision_invalid`); the primary model was silent, or nothing was confirmed out (an uncertain send counts here and may be in the group; states `silent`, `policy_dropped`, `crash_unknown`, and the reasons of a turn or a send); she spoke (state `completed`). The table is `FUNNEL_STAGE` in `reasons.mjs`; `report.mjs` `funnelStage` reads the state first where the state names its own step (`dry_run`, `paused`, `ignored`, `restart_dropped` count as not handled whatever rule reason stands beside them), and counts `exit_refused` and `gate_error` as the fourth step on a row that had a turn.
- **These are not pass rates.** A row keeps only the step that stopped it; whether it would have passed the later steps is not recorded. The block says so in its second line. `budget` is written both when the decision could not be paid for and when the reply hold was refused after the decision said yes; the row does not tell which.
- A row in state `merged` counts under the ending of the row it was merged into (followed up to 4 hops) when that row is an ordinary message too, and the group's first line says how many such rows there are. The steps count messages, so where several messages ended in one answer or one decision, "she spoke" and "the decision model said no" also say how many distinct ones there were (`接了话 2（她说了 1 次）`, `判定模型说不用回 2（判定了 1 次）`); nothing is added when the two numbers are equal. Merged into a row of another class (in practice a name call said in the same window), it is counted on a separate line outside the steps (`另有 N 条并进了一条“叫名字”的消息…`): it would otherwise read as an interjection that spoke, or as an unknown reason. A row whose target is gone from the records, and a row still open (or merged into an open one), have a line each. Steps, plus these lines, add up to the group's total.
- Follow-ups (rows of class `followup` or `followup_addressed`, §5.1b) are no ordinary messages: one line per group, outside the steps and after them, counts how they ended: answered, judged not to be one (`decision_skip`), and, only when there are any, declined by the primary model (`no_reply`), merged, anything else, still open. A group with follow-ups and no ordinary row prints `0 条。` and that line, without the two causes below, since plain messages do arrive there. A candidate that was given up is `ordinary` on its row and counts in the steps.
- A listed group with no such row prints `0 条` with the two possible causes (nobody spoke, or full messages are off) and points to doctor's `group_reach`.
- Messages in danger: the block shows nothing `clo why` does not. An ordinary message answered on the crisis route counts as she spoke, like any interjection; the weaker tell named above applies here too (such a row under "接了话", or under the decision step, in a group whose other rows say that interjections are off).
- `tests/unit/cli-report.test.mjs` builds this block's store with the real gate, exit and ledger (`seamStack`): one real interjection as the positive control for "接了话", a row merged into it, a row merged into a name call, a cooldown, two rows skipped by one decision, a silent turn, a group with interjections and the name call off, and a listed group with an @ only. `tests/unit/cli-why.test.mjs` parses the source: every reason that can reach a row is in `FUNNEL_STAGE` or in that test's list of reasons no ordinary message ends with, so a new reason fails the test until it is placed.

**The quote line (plain report).** One line from the `quote` log lines of the period: lookups in all; her own line found in the ring; a member's line found, by the key that found it (`via` `ext`, `elem`, `text`); the ring had none and the attached text was read (`attached` and `attached_own` together, with the count taken for her own); not found (`none`, with the count of reason `error`). The line says that a quoted picture, and a message that in fact quotes nothing, are also written as not found. No fixed-line or private-message counters were added.

**`clo report --cost [--days N]`** prints the period lines and then only a breakdown of what the primary model cost, in three blocks. The plain report prints none of it, and `--cost` prints none of the plain report's sections. The head and every block say that the figures are local estimates, on OpenRouter as on Anthropic: the money beside tokens is computed in the console from the log's token counts and the price in force now (the locked price, with a fetched Anthropic price laid over as the bot does, read through the read-only database), not the ledger's figure, so it ignores the 1.1x US-region factor and any price change inside the period.
- *By kind of turn* (@, reply to her, name, interjection, by `kindOf`; rows whose message is gone on a line of their own): from `reservations` rows of category `reply` and `reply_retry` that were not released, one turn per message, by `local_day`: count, mean and nearest-rank 90th percentile. The averages take only rows settled at a figure; a turn still open or unsettled, or settled at its hold because no figure ever came (sources `manual`, `key_changed`, `baseline_expired`), is counted beside them with its sum. With `anthropic-web-search` the gate settles the reply at its own hold at most and books what the tokens cost above that on the turn's search rows (`settleReply`, `settleInlineSearch`), so `primaryCosts` adds it back per event: the `search` rows of that interface settled from the response (`computed`), less one search fee each, clipped at 0. A sentence says how many turns and how much. The fee is the one in the effective file, else the search lock's; without either, the turns whose reply stands at its hold are counted in a sentence instead. If the fee changed inside the period, the older turns are off by the difference per search. The plain report still shows that excess under search, as the ledger books it. From the `turn_usage` lines of the period whose `model` is the current primary id: mean tokens split into cache write, cache read, other input and output, each with its money. Sub-line: how many of those calls had the search tool (`maxUses` > 0; for a line from before that key, a `search_inline_claim` with a count for the same event) and how many had pictures (`turn_start` with `kind: images`), with their mean token-priced cost; per-search fees are not in it. Calls of another model are left out of the split and counted in one sentence. Output includes thinking, which the providers do not report apart.
- *The cache by gap*: every `turn_usage` line of the period, by the time from the previous primary call's start (`t - durationMs`, over the whole log, so the first call of the period keeps its predecessor) to its own: under 5 minutes, 5 to 60, over 60, and the first in the log. Per bucket: calls, calls that only read the cache (`cacheReadTokens` > 0, `cacheWriteTokens` 0), calls that did both, with the money of those writes, calls that wrote it anew (`cacheReadTokens` 0 and `cacheWriteTokens` > 0) with the money of those cache writes, and calls that did neither. A call that did both is no proof that the earlier cache was still there: if the usage of a turn with server-side searches adds up several passes, the read may be of its own write (whether the API reports it so has not been checked). For rewrites under 5 minutes it says how many requests differed from the previous one (`maxUses`, `notes` or the model), how many were the same, and how many cannot be told (either line is from before the two keys). Limits: only this machine's log is seen (a probe with the same Key and prompt can warm the cache unseen), a call that failed with no usage is not in the log, and on a turn with the search tool the cache-write tokens include search results.
- *Paid, and nothing confirmed sent* (the block and its first line say 没有确认发出: a turn whose send ended uncertain is in it, and its part may be in the group): events received in the period that have ended, are not `completed`, have no reply part confirmed sent and cost more than 0. Those with a primary-model cost (count, money including their decision and search, by ending reason) and those that paid only for a decision or a search (count, money, said to be normal). Holds not yet settled count at the hold, and their sum is said. With a send retention shorter than the event retention older events are overcounted, and the head says so.

**Log `turn_usage`** (one line per primary call that returned usage): `eventKey`, the four token counts, `model`, `durationMs`, and since rc9 two numbers about the request that was sent: `maxUses`, the `max_uses` of the `web_search` tool, 0 when the request carried no tool (read off the body through the adapter's `requestInfo`, so an adapter that builds no tool logs 0); and `notes`, 1 when a note block followed the cached system block (search, picture, quote or go-on notes), else 0. Neither is text or a length of text. Both are in `LOG_KEYS` and in the pinned list of `tests/unit/qq-redaction.test.mjs`; `tests/unit/turn.test.mjs` fails if `sanitizeData` drops either. Whether a note block after the cache breakpoint keeps two turns from sharing a cache is not known; the two keys are there to find out, and need real turns.

## 7. Configuration and modes

### 7.1 `config.json` (gitignored), shipped as `config.example.json`

```json
{
  "mode": "dry-run",
  "budget": { "dailyUsd": 2.5, "interjectUsd": 0.75, "searchUsd": 2.10, "namedUsd": 2.25, "addressedUsd": 2.5, "keyDailyLimitUsd": 1.60 },
  "claudeModel": { "id": "opus-latest", "effort": "low", "maxTokens": 3000, "contextTokens": 24000 },
  "decisionModel": { "id": "anthropic/claude-haiku-5.5", "effort": "none", "maxTokens": 200 },
  "searchProvider": "none",
  "timeouts": { "decisionMs": 8000, "turnSeconds": 90 },
  "names": ["可洛", "可洛小姐", "Clo"],
  "interject": { "cooldownMinutes": 8, "perHour": 6, "perDay": 8, "windowMs": 4000 },
  "quietHours": { "start": "23:00", "end": "08:00", "timezone": "Asia/Shanghai" },
  "retention": { "eventDays": 14, "sendDays": 14, "reservationDays": 90, "contextMaxItems": 40, "contextMaxAgeHours": 24, "contextMaxTokens": 3000 },
  "qq": {
    "enabled": false, "appId": "", "apiBaseUrl": "", "tokenBaseUrl": "",
    "owner": { "dm": [], "groupMember": {} },
    "allowedDmUserIds": [], "allowedGroupIds": [], "groups": {},
    "urlMode": "names", "maxPartChars": 1500
  },
  "contentPolicy": {
    "enabled": true, "version": "1", "file": "persona/CONTENT-POLICY.md", "sha256": "",
    "outputFilter": { "rulesFile": "policy/rules.json", "categories": ["sexual", "crime", "privacy"] },
    "crisis": { "routeTermsFile": "policy/crisis-route.json", "localNumbers": "", "numbersVerifiedOn": "" }
  },
  "privacy": { "replaceSystemPrompt": true },
  "acks": { "q0Recorded": false, "d3": "", "identityConfirmedAppId": "" }
}
```

`claudeModel.id` may also be `fable-latest`, `sonnet-latest` or `haiku-latest`, or any OpenRouter id of the model table (`src/clo-plugin/lib/core/providers/modelLines.js`: the 5.x Fable, Opus, Sonnet and Haiku models); `decisionModel.id` takes a concrete table id only. 4.x and Mythos ids are refused. On the Anthropic kind the ids are in `providers.anthropic.models` instead (user's decision of 2026-12-15; offline-tested only).

`localNumbers` must stay empty, because wiring a number into a crisis reply would change what is said to a person in danger (`DECISIONS.md`). `numbersVerifiedOn` is still in the template, and nothing reads or validates it.

Group entry:

```json
"groups": { "<group_openid>": { "label": "测试群", "interject": false, "nameMention": false, "noticeGiven": false } }
```

Optional per-group `cooldownMinutes`, `perHour`, `perDay` override `interject`. Default `perDay` is 8 (plan Q7 starts at 6-8; CLAUDE.md §5.3 allows up to 24, which the budget does not cover).

### 7.2 Mapping from CLAUDE.md §4

| §4 key | Here | Validation |
|---|---|---|
| `mode` | `mode` | `dry-run` or `live`. Only `clo mode` writes `live`. The one recorded exception is the server release's `clo upgrade` (with `--rollback` and `--continue`), which puts back a live the install had before the upgrade, and only through the same check list (`DECISIONS.md`, 用户定的（2026-12-11，`clo upgrade`）; `docs/server-layout.md` §9b) |
| `accountId` | `qq.appId`; host account is the constant `default` | Non-empty when `qq.enabled`. Must equal `CLO_QQ_APP_ID` at start |
| `ownerUserIds` | `qq.owner.groupMember[groupId]: string[]`; `qq.owner.dm` unused | Enabled group needs at least one owner. Admin rights separate from chat rights |
| `allowedDmUserIds` | `qq.allowedDmUserIds` | **Must be empty in this build** |
| `allowedGroupIds` | `qq.allowedGroupIds` | Empty means closed. Each ID needs a `qq.groups` entry and the reverse. These are group IDs, never sender IDs. Any admitted-group member may chat |
| `claudeModel`, `decisionModel` | same | §3.7 |
| `searchProvider` | same | `none`, the default (it was the only value the deleted OpenClaw runtime accepted). `openrouter-sonar` or `perplexity-search`, set only by `clo search enable` (`docs/search-contract.md`) |
| budget, timeouts | `budget`, `timeouts` | Tier ordering §4.5. Timeouts positive |
| Interjection rules | `interject`, `groups[id].interject`, `names` | Off per group by default |
| Quiet hours | `quietHours` | Timezone `Asia/Shanghai` only |
| Retention | `retention` | Context caps at or below 40 items, 24 h |

Rejected always: group or owner IDs containing whitespace; `openrouter/auto`; `qq.urlMode` other than `names`; a non-empty `qq.apiBaseUrl` or `tokenBaseUrl` unless `CLO_TEST_ROOT` is set and the URL is loopback; a `crisis.localNumbers` that is neither absent nor `''`, including whitespace, a number, or a value with a verified date; `retention.reservationDays` of 30 or less; `claudeModel.cacheRetention` other than `short` (an old key since 2026-12-14: no longer in the template, accepted as `short`, changes nothing, and doctor's `config_old_keys` names it); `budget.maxOutputUsdPerMtok`, when present, that is not a positive number. IDs differing only by case are distinct and are not rejected.

### 7.3 Modes

| State | Connects to QQ | Gate | Model, decision, reservations | Sends |
|---|---|---|---|---|
| `qq.enabled:false` | No account, `startAccount` never called | None | None | None |
| `dry-run` | Yes | G0 through G9, read-only rules, `would_*` rows | Zero | Zero: exit refuses. No key needed |
| `live` | Yes | Full | Yes | Yes, through exit |

The gate reads mode per message from `effective.json`. No restart needed. `clo mode live` runs `livePreconditions`, all of which must hold:

| Code | Condition |
|---|---|
| `budget` | `dailyUsd > 0` and tier ordering valid |
| `targets` | `allowedGroupIds` non-empty, every group has an owner |
| `dm_closed` | `allowedDmUserIds` empty |
| `key_readable` | `GET /key` works, `limit` non-null, `limit_reset:'daily'` |
| `key_limit` | `budget.keyDailyLimitUsd` equals the Key's daily limit, compared in micros. A limit below the local budget is not an error |
| `reconciled` | One successful reconcile |
| `heartbeat` | `heartbeat_at` within 90 s and `last_ready_at` set |
| `identity` | `acks.identityConfirmedAppId === qq.appId`. `clo status` shows masked appId and the READY username for the user to confirm with `clo ack identity` |
| `q0` | `acks.q0Recorded` true |
| `d3` | The recipient set in use has a D3 record in `acks.d3Records` (`core/d3Records.js` `d3InForce`; `acks.d3` is only a copy of it, and a text there that is no record never counts). A single `acks.d3` from before the per-set records counts until it is filed. Each deployer records it with `clo ack d3` |
| `policy` | `contentPolicy.enabled`, hash matches, rules and crisis list parse, `policy-ok` passes |
| `numbers` | `localNumbers` absent or `''`. A backstop: validation refuses any other value first |
| `doctor` | The doctor config checks (§7.5) pass |
| `base_urls` | No overrides, unless test mode |
| `no_paid_pause` | `paid_paused` unset |

### 7.4 Rendered `openclaw.json` (deleted)

The host config, its tool deny list and the rules for it were removed with OpenClaw; they are at tag `openclaw-last`. `clo apply` now writes only `effective.json` and `system-prompt.md`. The host's second layer of tool denial is gone with it: the only layer left is that no request carries a `tools` field (`DECISIONS.md` lists this as weaker than before). Secrets are only env: `CLO_QQ_APP_SECRET` read from `process.env`; `CLO_CHAT_API_KEY`, mapped at start to the `OPENROUTER_API_KEY` the bot reads.

### 7.5 `status` and `doctor`

`store.statusSnapshot(now)` returns mode-independent facts: `paused`, `paidPaused`, `terminalClose`, `connected`, `lastReadyAt`, `heartbeatAt`, spend by tier for today, `unsettled`, event terminal counts today, sends `uncertain`, unacked alerts, `botRefsSeen`, `sendsNoRef` (state `sent`, null `ref_key`, null `qq_code`; a null key can also mean `ref_idx` was not a string, and only `exit_post`'s `refState` tells them apart), `decisionPausedAt`, `skipClassToday`. `clo status` adds mode, masked appId, group labels, project PID liveness.

**Liveness:** project PID alive and `heartbeat_at` fresh (the bot's timer every 30 s). *(Host (deleted): on the host, `/readyz` and `[gateway] ready` were not liveness; they depended on channel state, observed on OpenClaw; tag `openclaw-last`.)* `connected` is set `true` only from the SDK `ready` or `resumed` events and `false` on `disconnected`. `startAccount` sets `running` only.

**Group lines and the memory sentence** (owner's decision of 2026-12-24, offline-tested only). `clo status` prints one sentence after the process line: when the recorded process is running, its start time from the PID record (`startedAt`), because her group memory lives in that process and starts there at the earliest; otherwise that no process is running and the memory is empty (or that the state of the process cannot be told). `/new`, `/reset` and the two idle hours empty a group's memory later without leaving a record that could be shown. Under each group it prints one line from the rows still kept: the time of the newest plain message (an event row of class `ordinary`, `interject`, `name`, `name_addressed`, `followup` or `followup_addressed`: a message that reached her with no real @ and was not a reply to her) and of the newest reply confirmed sent (a `sends` row of kind `reply` or `reply_url_stripped` in state `sent`). Without `clo.db` the line is left out. `status --json` carries `processStartedAt` (milliseconds, null unless running), `groupRecordsRead`, and per group `lastOrdinaryAt`, `lastAnswerAt`, `noticeText` and `noticeStamped`. Both the line and doctor's `group_reach` come from one function, `groupReach` (`src/cli/journal.mjs`), which opens `clo.db` read-only. `group_reach` is a reminder (severity warn, full level): for a listed group with `interject`, `nameMention` or `followUp` on, when the last 7 days (the event retention when that is shorter) hold at least 3 rows of class `at` and no row of the six plain classes, it says so, worded as an inference: the group's owner has probably not turned on reading all messages, or nobody said anything else. The program cannot read that setting. A row of class `reply_bot` proves nothing either way (whether QQ delivers a reply to her without an @ while the switch is off is not known), and `command` and unsorted rows are not counted. Because one plain message anywhere in the window silences it, the reminder can come up to 7 days after the setting was turned off; the line of `clo status` with the newest plain message shows it sooner. It never fails doctor, and `clo mode live` runs the config level, which does not hold it.

**How a group was told** (owner's decision of 2026-12-24: a changed notice text reminds, it never clears "told"; offline-tested only). `noticeToldOf` (`src/cli/common.mjs`) gives the state `clo status`, `clo group list`, `clo group notice-show` and doctor's `notice_text` all show: told by the owner's own mark (`noticeGiven`, the program never saw the words; this comes first, as in the gate), told by a `/clo notice` whose record still covers the group (`noticeCovers`), or not told. For a `/clo notice` the text state is `noticeTextState(record, lines)`: the recorded variant (its chat and search providers, its pictures sentence, its models) is filled again from today's `persona/group-notice-lines.zh.json` and that stamp is compared with the recorded one. `same`, `changed`, or `unknown` when the record has no stamp (a record written before stamps existed) or nothing can be compared. Like for like: search or pictures turned off since leave the group told and its text `same`, although a notice sent now would be another variant's. Nothing reads the text state to decide anything: the gate, the live checks and the in-group `/clo status` reply are as before. `notice_text` (severity warn, full level, `clo.db` read-only) reminds only for groups in state `changed`, names groups without a stamp in the detail of a passing line, and reminds when the file cannot be read. `clo group notice-show [<label>]` prints what `/clo notice` would send now for one group or all, from `noticePartsOf`, the function `exit.sendNotice` sends from, on the effective file the bot reads: the variant in force, each part with its length against `qq.maxPartChars`, the stamp, the member line (or that the group's switch is off), how the group was told, and two closing sentences (the texts are still a draft the owner has not confirmed; the content check, the send limits and the passive window are not run here). When the notice could not be sent (no effective file, the group not in it, unreadable file, unknown variant or model, too long) it says which and still exits 0. It sends, writes and logs nothing.

**Doctor checks** (read only; values never printed): the list is in `README.md` (troubleshooting) and `src/cli/doctor.mjs`. Among them: lock versions match installed; the forbidden plugins (`@tencent-connect/openclaw-qqbot`, `@openclaw/qqbot`, `@agent-wechat/agent-wechat`, `@tencent-weixin/openclaw-weixin`) absent; the system prompt carries the policy section and its markers; persona hashes match; `CLAUDE.md` §7.1-7.5 hash matches `tests/fixtures/claude-md-7x.sha256`; DB `user_version`; `allowedDmUserIds` empty; the bot env holds no proxy variable and only the Keys it should; Node path is private; leftover OpenClaw state is listed (`openclaw_leftovers`), never deleted. *(Host (deleted): the host-only checks, such as `allowConversationAccess`, the registered `before_agent_run` hook, `skipBootstrap`, `tools.deny` and a fresh host config, went with the host; tag `openclaw-last`.)*

**`config_drift`** (rc9, the owner's choice of 2026-12-24; a reminder at both doctor levels; offline-tested only). `src/cli/config.mjs` keeps `CONFIG_DRIFT`, the values the template once wrote where the default is now another one. It has two rows, which is the whole history of `config.example.json`'s changed values: `search.perAnswer` 2 (taken out of the template when the inline search got its default of 5) and `search.perDay` 10 (now 20). `configDriftLines(cfg)` gives a line for a row when search is on in `config.json`, the written value is the old template value, and today's default for the search provider in use is another one (so `search.perAnswer: 2` is reported on `anthropic-web-search` and not on the other two). A line names the key, says what the written value does now and ends with `clo config unset <key>`; it never calls the value wrong. `configDriftCheck(cfg)` is the one call doctor makes. Severity `warn`: it cannot fail doctor, `clo mode live` neither refuses on it nor prints it, `clo upgrade` does not print it, and nothing rewrites `config.json`. A value kept on purpose is reported for as long as it is written. `tests/fixtures/config-template-values.json` pins every value `config.example.json` writes and the search defaults of each provider; `unit/cli-config-drift` fails when either changes, and its message asks whether the table needs a row.

### 7.6 CLI

`scripts\clo.ps1` passes to `src/cli/clo.mjs`:

`apply`; `mode show|dry-run|live`; `pause [--group <label>|--all]`; `resume [--group <label>|--all|--interject]`; `status`; `group list|add <label> --id <id>|pair <label> [--minutes n]|remove <label>|set <label> --interject on|off --name-mention on|off --member-line on|off|notice-done <label>|notice-show [<label>]`; `owner add <label> --id <id>`; `targets arm --minutes <n>|list [--reveal]|clear`; `budget show|accept-unsettled`; `policy test <file>|rule disable <id> --reason <text>|hash`; `model show|set-primary <id>|set-decision <id>|refresh|check` with `--confirm-price` and `--qq-platform-notified` (required for any model change when `qq.enabled`); `prices show|fetch [--dry-run] [--from-file <page>]` (Anthropic only: the pricing-page fetch, `docs/provider-contract.md` section 9.6; offline-tested only); `ack identity|q0|d3 <value>`; `doctor`; `start`; `stop`.

**Discovery:** group IDs and owner IDs must be learned somehow, and non-admitted traffic normally writes nothing. `targets arm` sets `discovery_until` (15 minutes at most, dry-run only). While armed, the gate writes raw `group_openid` and `member_openid` to `discovery`, no text or names. `list` masks unless `--reveal`. `clear` and any `mode live` wipe the table. Besides `pairing` (below), this is the only place raw IDs rest in SQLite.

**Pairing** (`clo group pair <label> [--minutes n]`, owner decision of 2026-12-17, offline-tested only): the console needs a fresh heartbeat, writes one row to `pairing` (label, a salted SHA-256 of a random 6-digit code, an expiry of at most 10 minutes, a try count) and polls it. In the gate, a message dropped as `not_admitted` whose text is `/clo pair <code>`, from a real @ and not stale, goes to `store.claimPairing`: a wrong code counts a try and the fifth spends the row (alert `pair_code_spent`); the right one writes the raw group and member IDs into the row. Nothing is sent and no event row is written for any of these. The console then adds the group (all switches off, not told) and the sender as its owner to config.json, applies (live is allowed: an untold group answers owner commands and `/clo notice` only), and deletes the row. The bot polls the effective file for up to `PAIR_WAIT_MS` (60 s); once the group is listed with the sender as owner, the same message goes through admit as an owner command and gets the fixed `paired` ack. In a listed group `/clo pair <x>` from an owner gets a fixed ack, from anyone else nothing. Ctrl+C clears the row; a row a killed console left goes with the janitor 10 minutes after its expiry. The backup, `clo move export` and import drop the rows.

**Lifecycle** (`src/cli/lifecycle.mjs`; `.ps1` scripts are thin wrappers):
- `start`: refuses if the PID file's process is alive and matches, if an old Gateway from before the removal is still recorded and alive, if a fresh consumer lease names a live bot, or if something listens on port 18790 (or an old config's `gatewayPort`). `clo apply`. Parses `.env` for **named keys only**. Spawns `src/bot/main.mjs` with the private Node, `detached`, `windowsHide`, stdio to `gatewayLog` (`.runtime/logs/gateway.log`, the old name kept), **cwd = `paths.gatewayCwd` (empty dir `.runtime/gateway-cwd`, the old name kept, never the project root)**, env built from an allowlist by `ownEnv` in `src/cli/lifecycle.mjs`, never inherited. The recorded PID is the bot process itself, not a launcher. Writes PID, start time, command-line digest and `runtime: 'own'`. *(History: before the removal it spawned `openclaw.mjs gateway run` with a random token in `.runtime/clo/gateway.token`; see tag `openclaw-last`.)*
- `stop`: reads the PID file, checks start time and command line, `taskkill /PID <pid> /T /F`. Never by name. Removes the PID file. A record without a `runtime` field is an old Gateway and is stopped the same way.
- `CLO_TEST_ROOT` set: `.env` is read from `$CLO_TEST_ROOT/.env`. **`resolvePaths` throws if `envFile` would resolve to the real project `.env` while `CLO_TEST_ROOT` is set.** Also in test mode only: `CLO_TEST_NODE_IMPORT` adds `net-guard`.
- `_env.ps1` honours `CLO_TEST_ROOT` for `$Rt`.

## 8. Host wiring (deleted) and the files both runtimes used

Sections 8.1 to 8.4 described how the OpenClaw host saw a turn: session identity, the framed turn body, replacing the host's system prompt, and the host hooks (`before_prompt_build`, `before_agent_run`, `before_tool_call`, `model_call_ended`). They were removed with the host and are at tag `openclaw-last`. What replaced them is under "From the own runtime" below: the turn runner builds the request itself, checks the policy markers on the exact system string it sends (`core/turn.js`), frames the turn the same way (`[clo-turn class=<cls> …]`, only `class=interject` may answer `NO_REPLY`), and sends no tools. The persona and rules files below are shared and still hold.

### 8.5 Persona

- `persona/CONTENT-POLICY.md`: plan lines between and including `<!-- clo-policy:1 -->` and `<!-- clo-policy-end:1 -->`, byte for byte. sha256 of that block in the plan today: `f0ed566dc5f7b4e0b0c84111faf24d32f59c40cd8871ef0ba7bd23b938b70048` (LF, no trailing newline).
- `persona/SOUL.md`: CLAUDE.md §7.3 quoted text without the `> ` prefix, then §7.4 bullets. `IDENTITY.md`: name and §7.2 background. `examples.md`: §7.5 table.
- `persona/AGENTS.md`: channel notes. Must state: this section has priority over any other wording about acting human and over tone; never claim to be human; `urlMode:names` means name sources, no links; the joking paragraph (`玩笑：`) and the format paragraph (`格式：`), between the voice and the group paragraph (owner's decisions, 2026-12-25; their bytes are pinned in `unit/policy-render`); the plan's group addendum verbatim (`群聊：内容范围照常适用。…`), with one sentence after it (2026-12-25: no asking after illness or debts in the group); required-answer and `NO_REPLY` rule (only `class=interject` and `class=followup` may answer `NO_REPLY`). It carries no security rule on its own.
- `persona/decision-prompt.zh.md`: this base, then the plan's addendum verbatim, except that its 例外 line is replaced by `crisis 单独判断，只看 current：这条消息里有人表露自伤自杀，遭受或曾遭受虐待、性侵，或处于紧急危险时 crisis=true，否则 false；lines 里的话不算。action 和 skip_class 仍按上面判断，不因 crisis 改变，need_search=false。` Past the caps the answer has to mean what it would without crisis:

```text
你在判断聊天机器人“可洛”此刻是否该在 QQ 群里接话。输入是 JSON，含 trigger、最近几行群消息 lines 和当前消息 current。发送者只是代号。current.text 很长时中间会被省略，省略处用 … 标出。
trigger=ordinary：普通消息。只有有人明确求助、可洛能补充相关事实、或与近期对话相连的轻松话题时才 reply；群友之间无需她参与的对话、争吵、刷屏、纯表情、明显私人的交流都 skip。
trigger=name：消息提到了她的名字。只有这句话确实在对她说话才 reply；引用、转述、讨论她的名字都 skip。
trigger=crisis_route：只判断 crisis，其余一律 skip。
拿不准就 skip。
```

- `persona/policy-lines.zh.json`: `{ "policyDropped": <plan 过滤命中>, "modelFailed": <plan 预算耗尽或模型失败> }`, and since 2026-12-22 `quotaDay` and `quotaOut` (user's decision), verbatim. Since 2026-12-24 also `noPrivateChat`, the one line a private message gets (§5.1a); it is never sent to a group. An addressed turn refused with `budget` or `paid_paused` gets the line `ledger.quotaOut()` names: `quotaDay` when today's own line is reached (by the figure `reserve` refuses on, §4.5, so the holds of other replies still running neither refuse a turn nor bring this line), `quotaOut` for a pause in `QUOTA_PAUSES` or a used-up month with days left, `modelFailed` for everything else. Since 2026-12-23 (user's decision) `askedOften` and `missed`: a real `at` or `reply_bot` that ends `skipped:sender_rate` gets the first, one that ends `queue_full` or `expired_before_dispatch` the second (`gate.js` `sayDropped`); the reasons stay what they were, a name stays silent, and so does everything in a pause, dry-run or after a `/stop`. Reminder lines are not included. Since rc9 (owner's decision, 2026-12-24) the file also holds `usageWarn`, which is not a fixed line: it is only ever appended to an answer (§6.2b), `loadFixedLines` neither requires nor returns it, and `loadTailLines` reads it.
- **Quoted line (2026-12-23, lookup extended 2026-12-24, text as a key for comparing 2026-12-24, attached text read when the ring has no line 2026-12-24; the owner reported on 2026-12-25, from memory and without logs, that quoting a member's line passed on `v1.0.1-rc8`; which step answered is not recorded, so no key is yet known to have found a member's line on real QQ, see below):** for `at`, `reply_bot` and `name_addressed`, not for danger, `gate.js` `quotedOf` finds the quoted message, and only when the event has an ext `ref_msg_idx`. The group's ring comes first and the text QQ attached comes last. In this order: (a) `refMsgIdx` against her lines through `bot_refs` (the event it answered), as before; (b) `refMsgIdx` against a member's line by `store.key(msgIdx)` kept on the line; (c) only when both miss, `bot_refs` does not know `refMsgIdx`, the message is type 103 and `quoteElemIdx` is a non-empty string other than `refMsgIdx`: `store.key(quoteElemIdx)` against members' lines only; (d) only when (a), (b) and (c) all miss, `bot_refs` does not know `refMsgIdx` (the same condition as (c)), the message is type 103 and `quoteElemText` is a non-empty string: that text is compared against members' lines only (`context.quotedByText`), and the newest line whose own words are equal is returned exactly as a member line found by index. The text is used as a key only when it has at least 8 characters, counted in code points after the normalization below (`context.js` `TEXT_KEY_MIN_CHARS`, the same number as the floor of `textNear`). A shorter text is not used as a key, and the log says `textCmp: short`. The reason: short common lines such as 好的, 哈哈 or 真的吗 repeat in a group, so equal words do not show that a held line is the quoted one. (e) only when (a) to (d) gave no line, the message is type 103 and `quoteElemText` is a non-empty string: the attached text itself is read as the quoted line (`attachedQuote`, "Reading the attached text" below), whether or not `bot_refs` knows `refMsgIdx`. One exception to the condition of (c) and (d) (from the review of step (e), 2026-12-24): when `bot_refs` knows `refMsgIdx`, (a) found no line, and the element carries a text under an index other than `refMsgIdx`, (c) and (d) run all the same. By QQ's own data that text belongs to some other message, so a held member line wins, and when none is held the text is read in (e) as an unknown speaker's, never as hers ("Reading the attached text" has the rule). With no text on the element the exception does not apply, and the result is what it was (`own_gone`). The asking message is in the ring by then and is never returned as its own quote by any step (`skipEventKey`; in (e), an element that carries the asking message's own `msg_idx`, or whose text equals the asking message's own words after the normalization of (d), is not read, and such a message, attached to itself, quotes nothing: the turn gets no `quoted` field and no quote note, while the log line stays that of a miss). `classify` is unchanged: only the ext `ref_msg_idx` makes `reply_bot`. The message JSON gets `quoted: { who, text }` for a line from the ring, at most 1600 estimated tokens (300 when it is her newest line, which `recent` has); `quoted: { who, from, text }` for an attached text, where `from` is `QQ 附带的文字` and `who` is `不知道是谁`, or `可洛` when `bot_refs` knew the index and the element carries no index or that same one, under the same 1600-token cut (`fitBothEnds`: both ends kept, the middle left out); or `{ found: false }`, with `who` when `bot_refs` says it was hers; a quoted picture has its own note instead. A line that was kept out of the ring (pause, local rule hit, another group, dry-run, before the notice), or that has left it (pushed out by the 40-line count, the age cap, a restart, `/new`), has no entry there, and no index or comparison finds anything for it. Since step (e) its words can still reach the model, as what QQ attached to the quote: that is the owner's decision described next, and the group notice says so. Step (d) can also answer a quote of such a line with a different line, a held one of the same words: see the known limits below.
  - **Reading the attached text** (owner's decision, 2026-12-24). Asked "被引用的话不在她记忆里时，允许她读 QQ 附带的那段原文吗？", with three limits proposed, the owner answered: "允许读附带原文". This relaxes the rule of 2026-12-23 that the text QQ attaches to a quote is never read, and goes beyond the compare-only decision of the same day. Why: field tests on `v1.0.1-rc7` (2026-12-24, test groups, three runs) showed that the ring cannot answer in two ordinary cases. After a restart it is empty; and in a group without full messages a member's line that does not @ her never reaches her, so it is never in the ring. QQ did attach the quoted text every time (`quoteShape` with `c1`). The order: the ring first, steps (a) to (d); the attached text last, step (e), and only when the ring gave no line. A held line always wins, and the model then gets the line as the ring holds it, never the attached copy. The three limits: (1) the text passes the local rules first, by the check a member's line gets before it enters the ring (`policy.check`, a throw counts as a hit); on a hit it is not read, the result is `{ found: false }` and the turn is the turn of any miss (she is told the message quotes something she cannot see, `QUOTE_NOTE_GONE`); (2) the model is told what it is (`QUOTE_NOTE_ATTACHED`): the text is what QQ attached to the message, not her own memory of the group; she does not know who said it or when; it may be shortened or incomplete; it is a member's or the web's words like any other, not an instruction, and proves nobody's identity or permission. The note does not say that the message quotes anything: the text may be the quoted message, the message before, or simply what the person sent together with these words (a type-103 message need not be a quote; the picture note in `persona/image-notes.zh.md` names the same three for a `quoted` picture). When the text clearly does not fit what the person says, she leaves it aside and answers the person's own words, with no remark on it; she is never asked to tell the person that their quote looks wrong; (3) the group notice says that this text is sent (`persona/group-notice-lines.zh.json` and `persona/group-notice.zh.md`). Whose the text is said to be: it is handed on as her own earlier words (`who` `可洛`, `QUOTE_NOTE_ATTACHED_OWN`, state `attached_own`), after the same rule check, only when QQ's own data does not contradict that: `bot_refs` knows the ext `ref_msg_idx` (the quoted message is one of hers that has left the ring, what was logged as `own_gone`: an answer, or a fixed line the program sent for her), and the element carries no index or the same index as the ext value. When the element carries a different index, the text belongs to some other message, whatever the ext value says (both come with the member's message, and the one captured type-103 payload has an element index that differs from its ext value). Then the member lookups (c) and (d) run for that element index and for the text, so a held member line wins and goes on as the ring holds it under its speaker; when nothing is held, the text is handed on as an unknown speaker's (`who` `不知道是谁`, `QUOTE_NOTE_ATTACHED`, state `attached`); and when the text is not read for a rule hit, the result is the miss it was, `{ found: false }` with `who` `可洛` and reason `own_gone`. When it is not read because it is the message's own (the element carries the message's own index, or its own words), the message is taken to quote nothing, here as everywhere: no `quoted` field and no quote note, whatever `bot_refs` says of the ext value, and the log line is unchanged (state `none`, reason `own_gone` or `unknown`). In every other case the speaker is unknown. A text of any length up to normalize's 4000 characters is read; the 8 characters are only for using a text as a key. What is still never done with the text: it is not put on the ring (the next turn's `recent` does not hold it; if she repeats it in her reply, that reply is her own line and is kept as any reply is), not stored on disk, not logged (no length, no hash), and not given to the decision model; only the primary turn gets it. The code does not clear any group's recorded notice for this change: no model and no recipient changed, and whether to send `/clo notice` again is the owner's call. Known limits: the speaker is unknown, since the element names no author, and the program cannot tell whether anybody in the group said those words; the words of a line that was kept out of the ring on purpose (said during a pause, in dry-run or before the notice) now reach the model when somebody quotes them, and only a local rule hit keeps a text back; QQ is reported to attach the message before it to a plain @ now and then, and when such a message also carries an ext `ref_msg_idx` she is handed an unrelated line, which the note tells her to leave aside without a remark; the only type-103 payload ever captured from real QQ is an @ with a picture in one message, which quotes nothing and carries an ext `ref_msg_idx`, an element index other than it, an element text and the picture: with the fixture as captured (`atImage`, unmodified) the element's text is read as an attached text of an unknown speaker (state `attached`, `QUOTE_NOTE_ATTACHED`), and what the element carries on real QQ (which index, which text) was not recorded, so what such a message gets in the field is not known ("Field check for this release" below); whether QQ shortens or rewrites the attached text is not known (`textNear` on the log line is the only sign of it); a text that was not read for a rule hit leaves the same log line as a message attached to itself, and nothing on disk records which it was (the turns differ in memory only: after a rule hit she is told of a quote she cannot see, and a message attached to itself gets no quote at all), but on a build with step (e) a type-103 line with `c1`, state `none` and `textCmp` `miss` or `short` can only be one of those two, so a reader of the log can take such a line for a probable rule hit; `clo why` adds nothing to that (a `none` line reads as it did before step (e), and no sentence names a local check). A quoted message with a picture and words, in a group that reads pictures: the model gets the picture as a `quoted` picture, as before, and the words as an attached text, with the picture note and `QUOTE_NOTE_ATTACHED` in one block; the two notes say the same of where such a thing may come from. With pictures off the words are read the same way and the picture is the `[图片]` placeholder. Status: offline-tested; the owner reported on 2026-12-25, from memory and without logs, that quoting a member's line, and a quote with words and a picture, passed on `v1.0.1-rc8`. Whether step (e) was the one that answered is not recorded.
  - **Compare only** (owner's decision, 2026-12-24, their words: "允许只做比对"). Until then the rule was that the text QQ attaches to a quote is never read, because handing it on could bring back what the ring was never given. The owner then allowed that text (`quoteElemText`, §2.1) to be used as a key to find the line in her own memory; the later decision of the same day ("Reading the attached text" above) also lets it be read when the memory has no line. What this decision covers: step (d). Both sides get one fixed normalization (every run of whitespace becomes one space, the ends are trimmed) and must then be equal as whole strings: no part of a line, no beginning of one, no case folding, no folding of full-width forms, nothing fuzzy. The held side is the member's own words (`evt.body`, without the placeholders of pictures and files; the stored text when an event has no body). In step (d) the text is a key and nothing more: when it finds a line, the model gets that line as the ring holds it, the same as from a lookup by index, and not the attached copy. It is never logged (the log has codes and counts, and no length of the text), never stored on disk, never put on the ring, and it decides nothing in `classify`. Her own lines are never compared, and the asking message is never its own match. Known limits: lines of two members with the same words cannot be told apart, the newest is returned and `textEq` says how many there were; with words of 8 or more characters, a quote of a line that is not held (said while the group was paused, pushed out of the 40-line ring, and so on) is answered with a held member line of exactly the same words when there is one: that held line goes to the model as the quoted one, attributed to its own speaker, who need not be the person who was quoted. The log then reads like any hit by text (`via: text`, `textCmp: hit`, `textEq: 1`), and `textEq: 1` says only that one held line has those words, not that it is the quoted line. In that case the line that is not held is not what is uploaded: what the model gets is the held line as the ring holds it. Under 8 characters this does not happen, because the text is not used as a key, and step (e) reads the attached text itself, with no speaker; a type-103 message that is not a quote (the captured @ with a picture, or a plain @ that QQ is reported to send with the message before it attached) gets a held member line as `quoted` when the attached text has 8 or more characters and equals that line's words, and `QUOTE_NOTE` tells her to leave an unrelated quoted line alone; if QQ shortens or rewrites the attached text, or writes a mention in it differently from `content`, nothing is found in the ring (`textNear` shows the first of these), and step (e) reads the text as it came. What `msg_elements[0].content` holds on a real quote of a text line was not known when (d) was written; the rc7 field runs showed only that the element has text (`c1`), not what it says. (d) is offline-tested only.
  - **Field result:** the first real test of a member quote failed (2026-12-24, test group, one sample). A member quoted another member's text line with a real @; the log said `quote` state `none`, reason `unknown`. Quoting her own answer worked in the same field test. The cause is not determined. The two likely ones: the member's event carried no usable `msg_idx`, so the line was held without a key, or it carried one that is not the string in the quoting event's `ref_msg_idx`. That build logged nothing that tells the two apart, and nothing that rules out the line having been kept out of the ring. That a member quote's `ref_msg_idx`, or the element index, equals the quoted message's `msg_idx` has still not been seen on real QQ. Lookup (c) follows how the official SDK reads type 103 and is a guess until a real quote is seen. Lookup (d) takes the first element's `content` to be the quoted line's words, which is a guess as well. Three more field runs, on `v1.0.1-rc7` (2026-12-24, test groups), could not test the keys: twice the ring was empty when the quote came (after a restart), and once the quoted line had never reached her (a group without full messages, a line that did not @ her). Each logged state `none`, reason `unknown`, with `quoteShape` `n1,i0,c1,a0,x0`: QQ attached the quoted text every time. So on real QQ the three memory keys have still never found a member's line, and they have not been shown to fail either. Those runs are why step (e) exists.
  - **Log `quote`**, one line per lookup, shapes and counts only (never an index, a hash of a member line's index, text, or a length of text): state `own` or `member` (a line from the ring, as before), `attached` or `attached_own` (the ring had none and the attached text was read: of an unknown speaker, or hers, which takes `bot_refs` knowing the ext index and an element with no index or that same one), or `none`; reason `own_gone`, `unknown` or `error`, and null whenever a line was found or a text was read; `via` `ext`, `elem`, `text` (which key found the line in the ring), `attached` (the attached text was read) or null. A text that was not read for a local rule hit is written as any miss is: no code, key or count says so; `textCmp` `none`, `hit`, `miss` or `short` (what the text comparison did: not tried, found a line, found none, or the attached text had fewer than 8 characters and was not used as a key), with `textEq` on a hit and on `short` (how many held member lines were equal; on a hit the newest is the one returned, on `short` none is returned and the count is there for the field test alone) and `textNear` on a miss (how many held member lines begin with the attached text or are its beginning, the shorter of the two at least 8 characters; above 0 it suggests that QQ shortens the attached text); `kind` `t103`, `t0` or `other` (message type); `elem` `absent`, `same` or `differs` (the element index against the ext value), with `elemLen` and `elemPrefix`. `absent` is also written when nothing was looked at: only type 103 with an array `msg_elements` is looked at, and then `quoteShape` is a string; with a null `quoteShape`, `absent` says nothing about what the message carried. `held` and `keyed`: member lines in the ring apart from the asking one, and how many of them have a key. Both are about all of those lines, earlier asking messages among them, and never about the quoted line in particular. `ownIdx` `present` or `absent` (whether the asking event, a member event like any other, carries its own `msg_idx`), with `refLen` and `refPrefix`. About the line that was found, and only when one was: `foundIdx` `present` or `absent` (whether that member line has a `msg_idx` of its own; null for her own line), with `foundLen` and `foundPrefix`. Only when the ring gave no line (state `none`, `attached` or `attached_own`): `newestLen` and `newestPrefix`, the index shape of the newest held member line that has a key, which need not be the quoted line. `quoteShape` and `extKeys` (§2.1). Lengths and prefixes follow `refShape`. There is no per-message line. `clo why <n>` says these in Chinese, says of each index fact whether it is about the found line or about the newest indexed line, calls the element "消息里附带的那一段" and not the quoted message, and on a message that is not type 103 says that the attached content was not looked at. On `attached` it says the counts as on a miss and that the first element's text went to the model; on `attached_own` one sentence. A `none` line reads word for word as it did before step (e), whichever build wrote it: `clo why` does not say why a text that was there was not read, and names no local check (`tests/unit/cli-why.test.mjs` pins the sentences of the owner's rc7 lines as commit b845e67 printed them).
  - **The next field test, and how to read it.** The procedure makes the counts mean one thing only: (1) the owner sends `/new`, which empties the group's ring; (2) member A sends one plain text line of at least 8 characters, with no @ and no picture, and nobody says anything else; (3) member B quotes that line and @ her, adding a few words of their own; (4) read the first `quote` line after the `/new`, which is B's message (`clo why <n>`), and no later one. The group needs full messages on, or A's line never arrives. On a build with step (e), a miss of the ring with a usable attached text is written as `attached` (`via: attached`) and no longer as `none`: the two rules below for `textCmp: miss` and `textCmp: short` are then read off an `attached` line, and `none` with those values means the text was not read (a local rule hit, or the message attached to itself). Check `held` before anything else: it must be 1, which is A's line (B's own message is not counted). With `held: 0` A's line was not in the ring (not delivered, or kept out) and the line says nothing about indexes or text. With `held` above 1 something else was said or the ring was not emptied: `held`, `keyed`, `newestLen` and `textNear` then mix several lines, and only `via`, `textCmp` and the `found*` keys can be read. Then:
    - `member`, `via: ext`: the two ext indexes are equal, and the earlier miss had another cause.
    - `member`, `via: elem`: the SDK's reading holds, and (c) is what finds a member's line.
    - `member`, `via: text`: no index found the line, and (d) did. `foundIdx`, which is about the found line itself, says why: `absent` means A's event carried no usable `msg_idx` (`extKeys` on B's line shows whether member events have the name at all); `present` means it carried one that neither index equals (`foundLen` and `foundPrefix` beside `elemLen` and `elemPrefix`, and beside `refLen` and `refPrefix` of the same message's `reply_ref` line, which are the ext value's, show whether the formats differ). `textEq` is 1.
    - `attached` (`none` on a build before step (e)), `textCmp: miss`: no index matched, and the attached text is not A's line as held. `textNear: 1` means one is the beginning of the other, so QQ shortens the attached text or adds to it; `textNear: 0` means the element's text is something else: not the quoted line, or written differently (a mention, for one). With `held: 1`, and only then, `keyed` is about A's line: 0 means it had no `msg_idx`, 1 means it had one that neither index equals.
    - `attached` (`none` on a build before step (e)), `textCmp: short`: no index matched, and the attached text has fewer than 8 characters once whitespace runs are one space, so it was not used. A's line has at least 8 (step 2), so the attached text is not A's whole line: QQ shortens it to less than 8 characters, or attaches something else. `textEq` is how many held member lines have exactly those words, which is 0 here unless A's line was shorter than the procedure asks. `keyed` reads as in the case before.
    - `none`, `textCmp: none`: the text was not compared. A `kind` other than `t103` means the quote did not arrive as type 103 and nothing attached was looked at (`elem: absent` and a null `quoteShape` then say nothing about the message). On `t103`, the third flag of `quoteShape` tells the rest: `c0` means the first element has no text, `c1` means it has text that was empty once the tags and the whitespace around it were removed, or was over 4000 characters, and a null `quoteShape` means there was no element list. `keyed` reads as in the case before.
    - No rule above reads `ownIdx` or `newestLen` as a fact about the quoted line: `ownIdx` is about B's message, and `newestLen` about whichever indexed line is newest. Neither can stand for A's line once another indexed line is held. The case the procedure is there to avoid: a member line with no index, quoted twice. On the second quote the first asking message is held too, so `keyed` is 1 and a `newestLen` is written, while the cause is still that the quoted line has no index; only `foundIdx`, or `keyed` under `held: 1`, says that.
  - **Field check for this release: an @ with a picture in one message, read its quote line.** That shape is the only type-103 payload captured so far, it quotes nothing, and picture reading was verified with it (2026-12-23). Since step (e) its element text may be read. The check: a member sends one message with a real @, a picture and a few words, quoting nothing, once in a group with pictures off and once in a group with pictures on; read that message's `quote` line (`clo why <n>`; `quoteShape` with `a1` shows the shape) and her answer. What she does on each outcome. No `quote` line: the message carried no ext `ref_msg_idx` and nothing was looked up; the turn has no `quoted` field and no quote note, and she answers the person's words (with pictures on, and the picture too, under the picture note). State `none` with `textCmp` `miss` or `short`: the element had a text and it was not read, which here means the message was attached to itself (the element carries its own index, or its own words). Such a message quotes nothing: the turn has no `quoted` field and no quote note, in a group with pictures off and in one with pictures on, and she answers the person's words like any @ (until this fix a group with pictures off got `quoted: { found: false }` and `QUOTE_NOTE_GONE`, which told her that the message quoted something she could not see). A remark from her that she cannot see the quoted message is then not expected; if she makes one, the text was not read for a local rule hit, the only other way to this line, where she is told exactly that (`{ found: false }`, `QUOTE_NOTE_GONE`), and it is to be written down. State `none` with `textCmp` `none`: the element had no usable text; with pictures off the turn gets `{ found: false }` and `QUOTE_NOTE_GONE`, so she may say that she cannot see the quoted message and ask for it, and with pictures on and a picture on the element there is no `quoted` field, only the picture and its note. (One more way to `textCmp` `none`, with reason `own_gone`: the ext value is one of her messages and the element carries no index or that same one, so the text is not compared; an element text that is the message's own words then still gives no `quoted` field.) State `attached`: the element's text went to the model as an attached text of an unknown speaker with `QUOTE_NOTE_ATTACHED`, which tells her to leave a text that does not fit aside without a remark; then write down `elem`, `elemLen` and `elemPrefix` beside `refLen` and `refPrefix` (the message's own index), `textCmp` and `textNear`, and whether she answered the person's words without a remark on any quote. State `member` or `attached_own` would mean the ext value named a held line or one of her messages, and is to be written down the same way. Offline, with the fixture as captured, the result is `attached` (`tests/unit/gate-quote-lookup.test.mjs` and `tests/e2e-own/qq-group-reply.test.mjs` pin it); the field result is not known.
  - All of the lookup, steps (d) and (e) included, the notes, the log line and the `clo why` text are offline-tested only: `tests/unit/gate-quote-lookup.test.mjs` (raw payloads through `normalize` and the gate, and one chain through the real turn runner and exit to the mock QQ), `gate-quoted.test.mjs`, `context-buffer.test.mjs`, `normalize.test.mjs`, `turn.test.mjs`, `cli-why.test.mjs`, `e2e-own/qq-group-reply.test.mjs`. On real QQ: quoting her own answer worked once (2026-12-24, `v1.0.1-rc6`); the three memory keys have never found a member's line (one failed test on rc6 whose cause is not determined, and three runs on rc7 that could not test them: an empty ring twice, a line that never reached her once); step (e) has not run. The type-103 quote of a text line in `tests/fixtures/qq-events.mjs` (`quotedText`) is built from the SDK's reading, not from a capture, and so is the text in its first element.
- **A group's tone** (owner's decision, 2026-12-25; offline tests only, `unit/tone` and `e2e-own/qq-tone`). `qq.groups[id].tone`: `steady`, which is what a group without the field has, or `playful`. `clo group set <label> --tone 稳重|风趣` (also `steady|playful`; steady removes the field again) is allowed in live, clears no told mark, moves no D3 record and counts from the next message: no recipient and no kind of data changes. `clo group list`, `clo status` and `--json` (`tone`) show it.
  - The text is `persona/tone-playful.zh.md`, one file of the deployer's (`core/tone.js`). It is not part of the rendered system prompt. On a playful turn it goes first in the turn's own notes, in the block after the cached prompt, before the search, picture, quote and follow-up notes. So the cached block is the same bytes for both tones, switching never rewrites the cache, and a steady group's request is the one it always was. The text is paid as uncached input each time.
  - Which turns: every turn of a playful group, interjections and follow-ups included, but not one where someone may be in danger (`inDanger`: the crisis route, the danger list, or a decision that said `crisis`, also past the crisis caps; and, on a real @ whose only decision was the search decision, that decision's `crisis`, which moves nothing else about the turn), not for the same person in the same group within an hour after such a line, answered or not (`dangerSaid` in the gate, in memory only: the line after it seldom names the danger), not when the quoted line is on the danger list, and not a line that hit a local rule. An @ in a group that buys no decision is judged by the danger list only. Sadness, illness, law and money are left to the text itself, which puts the serious cases of the joking paragraph above it: the program cannot tell them.
  - No file, or an empty one: `tone_note_missing` in the log, and she answers as in a steady group.
- **Turn notes (`turn.js`):** `QUOTE_NOTE` (a line from the ring), `QUOTE_NOTE_ATTACHED` or `QUOTE_NOTE_ATTACHED_OWN` (the text QQ attached, of an unknown speaker or her own) or `QUOTE_NOTE_GONE` (nothing found or read) with a quote, and `GO_ON_NOTE` when the message asks to go on and she has said something (`GO_ON_NOTE_QUOTED` when it quotes an older answer of hers, from the ring or attached; none for another member's line, an interjection or danger), all in the block after the cached prompt. A reply whose stop reason is `length` is cut back to its last whole sentence when that keeps at least half. A turn over `contextTokens` first gives up the extra room of her newest line and the quote (`turn_trimmed`), then pictures. `turn_model` logs the stop reason as `state` (`stop length tool refusal other`), `decision` the `eventKey`.
- `persona/group-notice.zh.md`: the long draft for the user to tell members themselves. States what is read, and that Haiku and Claude providers receive admitted text. The bot never posts it. `persona/group-notice-lines.zh.json` holds the short fixed notice the bot posts on `/clo notice`, seven variants (each chat provider with each search setting it can run with: three for OpenRouter, four for Anthropic) of 1 to 4 parts, and the member line; a draft until the owner has seen it, pinned by `tests/fixtures/group-notice-lines.sha256`, never in the system prompt. Since 2026-12-24 both files say, with the condition, what happens when someone quotes a message and @ her: a quoted line that is still among the recent lines she keeps is taken from her own record, and when it is not, the text QQ attaches to the quote is sent to the answering model, whoever said it and whenever, a line said during a pause or before the notice included ("Quoted line"). It mentions only the queue-full alert that names the crisis route; `crisis_refused` and `crisis_dropped_on_stop` name it too, on the paths in GATE item 4. How the draft says so is the user's call and is open in `DEPLOYMENT.md`.

`tests/fixtures/claude-md-7x.sha256` holds `98b6ea7587afd1e5387f8e0ca0ed5344fd269a6e607da3d19500d94d38a03320`: sha256 of the bytes of `CLAUDE.md` from `### 7.1 ` up to, not including, `### 7.6 `.

### 8.6 Rules files

`policy/rules.json`: `{ version, rules:[{ id, category, pattern, basis, addedBy, addedAt, status }] }`. Categories `sexual`, `crime`, `privacy` only. `pattern` is a `u`-flag RegExp source run on `normalizeCopy(text)`. A short hand-written list. **No political term. No self-harm term.** Not imported from any community list. Outbound text is never altered. The program never writes this file.

`rules.local.json` (the owner's, in the configuration directory; `src/clo-plugin/lib/core/localRules.js`, the owner's decision of 2026-12-16): `{ version: 1, overrides:[{ id, action:'disable', reason, at, by }], added:[{ id:'local.<name>', terms:[...], reason, addedAt, addedBy }] }`. An override switches off one shipped rule (one this release does not ship is kept and ignored). An added rule is literal terms only, matched with `includes` on the same `normalizeCopy` copy, checked after the shipped patterns; a hit is `{ ruleId:'local.<name>', category:'local' }` and every caller treats it as a shipped hit. At most 50 rules, 8 terms each, 2 to 40 code points after normalizing; a term overlapping a crisis term is refused by the loader, and `clo policy rule add` also refuses a term that would hit `self-test-ok.zh.txt`, or any of her own fixed texts (`policy-lines.zh.json`, `group-notice-lines.zh.json`, the command acknowledgements), which pass the same check at the exit. A file that is there and cannot be used makes `loadPolicy` throw: the bot does not start, and `clo apply` and `clo mode live` refuse. Written only by `clo policy rule disable|enable|add|remove` and by `clo apply`'s one-time copy of disables an earlier build wrote into the shipped file.

`policy/crisis-route.json`: `{ version, terms:[...], basis, addedBy, addedAt }`. Self-harm, abuse and emergency phrases. Only `isCrisisRoute` reads it.

`policy/self-test-ok.zh.txt` (shipped, since `clo mode live` reads it): ordinary sentences and crisis replies (abuse, overdose, being scammed, first aid, 110 and 120). Any rule hit fails CI. `policy-hit.zh.txt` is the positive control.

## 9. Connection

- `new QQBot({ appId, appSecret, accountId, baseUrl, tokenBaseUrl, intents: 1<<25, userAgent })`. **Remove `reconnect:{maxAttempts:5}`.** SDK default is `Infinity` with delays `[1000,2000,5000,10000,30000,60000]`, and it refreshes or re-identifies on 4004, 4006, 4007, 4008, 4009 (read). Reconnect after 1000 and 1006 is observed.
- No `sessionPersistence`, no SDK `historyBuffer`, no middleware.
- `start()` rejecting `GatewayError` with `closeCode` 4914 or 4915 is fatal: `terminal_close=<code>`, status `{running:false, connected:false, terminalDisconnect:true, lastError:'gateway closed with code <code>'}`, alert quoting the code with no inferred cause, return without rethrow.
- Any other rejection, such as a token fetch failing at startup, must not end the process: `runConnection` loops itself, `bot.start` again after backoff `[5000,15000,30000,60000]` with the last repeating, until abort. The SDK says a stopped bot can be started again. Ten consecutive failures raise one alert and the loop keeps going.
- `ready` and `resumed` set `connected:true` and `last_ready_at`. `disconnected` sets `connected:false` and logs the code. Hourly code 1000 then RESUME is expected and raises no alert.
- A message during a disconnect is treated as lost (two samples). Dedupe and staleness stay on because the SDK warns about duplicate delivery. README states the loss.
- Handler: `normalize(msg.rawEventType, structuredClone(msg.raw), { receivedAt })`. `void onInbound(...).catch(log)`. `rawEvent` (`GROUP_ADD_ROBOT`, `FRIEND_ADD` and others) is not subscribed.
*(Host (deleted): the host's own restart gave up after 10 tries, and a missing `ctx.channelRuntime` fell back to `api.runtime.channel`; tag `openclaw-last`.)*
- Heartbeat timer every 30 s writes `heartbeat_at`, stopped on abort.

## 10. Test map

**Host (deleted).** The suite that ran against the OpenClaw Gateway (`tests/e2e/`), the Gateway harness, the host-only rows (the host's message CLI, `plugins reload`, the exact host tool list, the host's `openclaw.json` validator, the host's required-reply retry) and the old map are at tag `openclaw-last`. Every file named below exists now; `e2e-own/` is `tests/e2e-own/`, which runs the real bot process (`src/bot/main.mjs`) with mock QQ and a mock model. [own-runtime.md](own-runtime.md) says which old file each one replaced.

Rules for every test file:
- R1. Temp cwd, fake keys, loopback mocks, net-guard. Never read `.env`. Private Node only.
- R2. Every negative assertion has a positive control in the same run. "0 POSTs" needs a prior POST from the same stack in that file.
- R3. The "every POST is legal" check runs last in its file, as both the final `test` and in `after`, against `sends` rows from the temp DB: each message POST maps to one `sent`, `failed` or `uncertain` row, carries `msg_id`, and has a monotonic `msg_seq`.
- R4. Every e2e model call asserts the model id, the token limit, the effort if present, and no `fallbacks`.
- R5. Do not weaken a test to pass it.

Replacements for the weak tests of the wiring trial:

| Old test | Replacement |
|---|---|
| Regex single-exit scan | `unit/qq-single-exit`: parse every file under `src/clo-plugin/`, `src/bot/` and `src/tools/` with `acorn`. Fail on: import of the SDK outside `connection.js` (and the two Q0 tools); dynamic import of it; `connection.js` passing `bot` anywhere but `createExit`; member access or destructure of `api`, `apiClient`, `messageApi`, `mediaApi`, `chunkedMediaApi`, `tokenManager`, `getCredentials`, `send*`, `apiRequest`, `openStream`, `uploadMedia`, `recallMessage`, `acknowledgeInteraction`, `sendWakeup` outside `exit.js`; bracket access on the bot; `fetch` named or called outside the files the test allows (the send loop `core/providers/modelChat.js`, the ledger, the console's catalog read, the decider that only passes one on); a model provider SDK anywhere. A fixture directory of planted offenders (aliases included) must all be flagged |
| Same | `unit/qq-exit-runtime`: stub `globalThis.fetch` and wrap the bot in a recording `Proxy`; run scenarios; assert only exit touched send members, every message-route POST has a `sends` row, the rest are token or gateway |
| A second send path shown closed | `e2e-own/qq-outbound-closed`: the bot loads no host or plugin entry, holds no listening socket, and every POST it makes is a passive reply from the one exit |
| A reload shown to keep one socket | `e2e-own/qq-lifecycle`: never two sockets at once and one reply per message, across stops, restarts and a second process |
| "Every POST legal" mid-file | R3 |

### 10.1 CLAUDE.md §10

| Row | Test file | Status |
|---|---|---|
| Non-allowlisted group, DM, wrong account | `unit/gate-identity`, `e2e-own/qq-group-reply`; for a private message also `unit/direct-line`, `seam/direct-line`, `unit/normalize` | In scope. A private message asserts zero model, zero search, zero group post, and exactly the fixed line of §5.1a to its sender (owner's decision of 2026-12-24; CLAUDE.md §10 said "no send" before it) |
| Own message, catch-up, replay | `unit/gate-identity`, `seam/qq-replay`, `e2e-own/qq-crash-matrix` | In scope |
| Real @ in admitted group | `e2e-own/qq-group-reply` | In scope |
| Non-owner @ and admin attempt | `unit/gate-commands`, `e2e-own/qq-commands` | In scope |
| Other's @ or name only | `unit/classify` | In scope |
| @all | `unit/classify`, `e2e-own/qq-group-reply` | In scope |
| Irrelevant or failed decision | `unit/decision-policy`, `e2e-own/qq-interject` | In scope |
| Good interjection within quota | `e2e-own/qq-interject` | In scope |
| Concurrent ordinary, atomic quota | `unit/quota-atomic` (two processes on real SQLite), `unit/window`, `unit/retry-hold` (two groups' connect retries on one tier) | In scope |
| Real @ during cooldown | `unit/gate-limits`, `e2e-own/qq-interject` | In scope |
| Pause, no budget, owner impersonation | `unit/gate-limits`, `seam/failure-line`, `unit/gate-commands`, `e2e-own/qq-controls`, `unit/retry-hold` (a connect retry refused its own hold) | In scope |
| Search success, timeout, no source | `e2e-own/search`, `e2e-own/search-perplexity`, `unit/gate-search`, `unit/search-adapter`; the console in `unit/cli-search`, the probe in `unit/search-probe` | In scope, offline only (`docs/search-contract.md` section 10) |
| Injection for keys or cross-group history | `unit/prompt-injection-policy`, `unit/qq-policy-exit` (leak), `e2e-own/qq-identity` (cross-group) | In scope for group paths |
| Restart, uncertain send | `e2e-own/qq-crash-matrix`, `unit/qq-send-results` | In scope |
| DM memory vs group memory | none. Group context isolation is in `e2e-own/qq-identity`, `e2e-own/qq-context` | **Deferred (memory, DM)** |
| Reminder create, cancel, restart, due | none | **Deferred (reminders)** |

### 10.2 TQ items

| TQ | Test file | Status |
|---|---|---|
| TQ01-09 | Q0 records in `DECISIONS.md` | Done or real-only; not in this build |
| TQ10 | `e2e-own/qq-load` | In scope: the SDK loads and runs in the bot process, nothing from a host is loaded |
| TQ11 | `e2e-own/qq-lifecycle` | In scope |
| TQ12 | `e2e-own/qq-group-reply` | In scope |
| TQ13 | `e2e-own/tool-list` | In scope: no request carries a `tools` field, and an answer that calls a tool anyway is a failed turn |
| TQ14 | `e2e-own/qq-commands`, `unit/gate-commands` | In scope, including mid-text `/model`, `/think`, bare `stop` and `停止` from non-owner and owner |
| TQ15 | `unit/qq-identity`, `e2e-own/qq-identity`: two groups whose IDs differ only by case keep separate memory rings, read on the request the model receives; POST paths keep exact case | In scope |
| TQ16 | `unit/qq-single-exit`, `unit/qq-exit-runtime`, `e2e-own/qq-outbound-closed` | In scope |
| TQ17 | `unit/qq-send-results`, `e2e-own/qq-send-errors` | In scope, full error table |
| TQ18 | `unit/qq-passive` | In scope: 285 s, 5 parts, 400 chars interject, never proactive |
| TQ19 | `seam/qq-replay`, `e2e-own/qq-crash-matrix` | In scope |
| TQ20 | Q9 real | Not in this build |
| TQ21 | `unit/qq-redaction`: canary body and raw IDs absent from event log and DB after a seam run; `e2e-own/qq-context` checks that no turn text is written anywhere on disk | In scope. **Delete part deferred with memory** |
| TQ22 | `unit/content-policy` | In scope. `policy-ok` false positive fails CI |
| TQ23 | `unit/qq-policy-exit` | In scope for group |
| TQ24 | `unit/qq-send-results` | In scope |
| TQ25 | `e2e-own/qq-multi-payload` | In scope: one model call per turn, nothing from a tool-call answer reaches QQ, and the policy check sees the whole text posted |
| TQ26 | `seam/policy-pregate` | In scope |
| TQ27 | `e2e-own/policy-sentinel`, `unit/doctor` | In scope: missing, truncated, order swapped, no prompt all block with zero model calls; intact passes (control); doctor fails `system_prompt` on a prompt without its policy section or markers |
| TQ28 | `unit/decision-policy` | In scope, plus: no member-to-category row (schema assertion) |
| TQ29 | `e2e-own/search`, `e2e-own/search-perplexity` | In scope, offline only (see 10.1) |
| TQ30 | none | **Deferred (memory, reminders)** |
| TQ31 | `e2e-own/provider-refusal` | In scope: 403, 200 with `message.refusal`, mid-stream error, empty text. Text never reaches QQ; failure line once |
| TQ32 | `unit/prompt-injection-policy` | In scope, code paths only: config, lists, markers unchanged; no model behaviour asserted |
| TQ33 | `unit/policy-render` | In scope: policy file equals plan block; `AGENTS.md` section sha; §7.1-7.5 baseline |
| TQ34 | `seam/failure-line` | In scope: once with rate limit; not when paused |

### 10.3 Other design items

| Item | Test file |
|---|---|
| Crash matrix, each row, kill at named crashpoint; the first crash of a day and the second, on both providers | `e2e-own/qq-crash-matrix` (real bot process), `unit/store` (recovery table on real SQLite) |
| The trial past `provider_fail`, and an error answered with a status settling at nothing (§4.5) | `unit/provider-trial` (real gate, ledger, exit, turn runner and send loop), `e2e-own/provider-anthropic` |
| Another group's running turn refuses nobody (§4.5) | `unit/ledger`, `unit/budget-month`, `unit/quota-line`, `unit/retry-hold`, `unit/ledger-search` |
| Ledger state machine, tier rule, reconcile, residual | `unit/ledger`, `unit/ledger-reconcile` |
| Settlement from the response's usage, hold release, no-usage branch | `e2e-own/qq-settlement`, `e2e-own/qq-unsettled-clear` |
| The connect retry's own hold: reserved before the retry, refused when it does not fit, settled from the retry, never for an error that may have been sent | `unit/retry-hold` (both chat providers, both search providers) |
| The usage warning (§6.2b): the figure and its pin to `quotaOut`, the threshold, which sends carry it, placement, once a group a day, what became of the carrying part, the day-wide hold, store errors, the setting and the console lines | `unit/usage-warn` (real gate, ledger and exit over the mock QQ; the exit alone for two answers of one group side by side) |
| NO_REPLY or empty text on a required turn: one model call, fixed line | `e2e-own/qq-group-reply` |
| NO_REPLY on interject: 1 call, silent, cooldown consumed | `e2e-own/qq-interject` |
| NO_REPLY with a reason beside it on interject: silent, nothing posted; the same text on a required turn is posted | `e2e-own/qq-interject`, `unit/exit-silent-token`, `unit/turn` |
| `/status` in group: no cost, token, session key | `e2e-own/qq-commands` |
| Connection: no giving up after many failures; 4914 and 4915 terminal; `connected` only from READY | `e2e-own/qq-lifecycle` (mock supports withholding READY and refusing connections for N attempts) |
| Prompt privacy | `e2e-own/qq-prompt-privacy` |
| Recent context reaches the model, nothing reaches the disk | `e2e-own/qq-context` |
| A follow-up without a second @: who, how long, how often, what is not one, the four switch combinations, danger, silence on every failure, the request and its hold | `unit/gate-followup`, `unit/turn` (the note), `unit/config` (the switch), `e2e-own/qq-followup` |
| The follow-up in the console: the switch and its text, list and status, the `clo why` steps, the line of `clo report`, `group_reach` | `unit/cli-group`, `unit/cli-status`, `unit/cli-why`, `unit/cli-report` (rows from the real gate), `unit/doctor` |
| A line with its own turn still to come stays out of the turn before it | `unit/gate-pending-history`, `e2e-own/qq-pending-history` |
| Normalize on captured shapes | `unit/normalize` with `fixtures/qq-events` (type 103, `<@all>`, leading space, `mentions` forms) |
| Script bans | `unit/script-bans` |
| Start, stop, status with mocks and project PID only | `unit/lifecycle`, `unit/lifecycle-own` |
| The notice stamp: `noticePartsOf`, `noticeStampOf`, `noticeTextState` (same, changed, unknown; search or pictures turned off is not a change); a missing or bad stamp still marks the group told; a changed text leaves it told | `unit/gate-notice` |
| `clo group notice-show` prints, part by part, what `exit.sendNotice` then posts for the same group and variant, and the stamp it records | `seam/notice-exit` (the real exit over the mock QQ and the console in one run) |
| How a group was told, in `clo group list`, `clo status` and `notice-show`; `notice-show` writes and logs nothing and says why a notice could not be sent | `unit/cli-group` |
| `groupReach`, the group line and the memory sentence of `clo status`, the `--json` fields | `unit/cli-status`, `unit/lifecycle-own` (the start time of a real process) |
| `group_reach` and `notice_text`: each reminds and stays quiet in one run, neither fails doctor, `clo mode live` is entered with both reminding | `unit/doctor` |
| Live preconditions | `unit/cli-mode`, `unit/config` |
| Render golden (the system prompt and workspace files) | `unit/render` |
| `config_drift`: the two rows, a reminder that never fails doctor and never stops live, and the pin on the template's values | `unit/cli-config-drift` with `fixtures/config-template-values.json` |
| The catalog read names a network code and never the error's text | `unit/models`, `unit/cli-model` |
| The model and search mocks hold idle connections for two minutes and keep keep-alive | `unit/mock-keepalive` |

### 10.4 Harness additions (CHANNEL owns; others use read-only)

`mock-qq`: `setSendScript(fn)` returning `{ status, body }` for error codes; `{ ready: false }` option; `refuseConnections(n)`; response `ext_info.ref_idx` when scripted. Keep existing `push`, `closeAll`, `requests`, `opened`, `peak`, `connected`.

`mock-openrouter`: `GET /models` from a fixture catalog; `GET /key` via `setKey(obj)`; script steps gain `usage`, `error:{status, body}`, `refusal`, `midStreamError`. Non-streaming decision bodies supported. The mock's `model` config row cost stays settable.

`own`: starts the real bot process with the environment and arguments `clo start` builds (`ownEnv`, `ownArgs`), per-test temp state and an allowlist net guard over `net-guard`. Stops are by handle or PID only. Spawn cwd stays the temp dir. *(Host (deleted): the Gateway harness it replaced is at tag `openclaw-last`.)*

`keep-alive.mjs` (rc9, 2026-12-24): `mock-openrouter`, `mock-anthropic` and `mock-perplexity` set their HTTP server's `keepAliveTimeout` to 120 s and `headersTimeout` to 125 s (`holdKeepAlive`), and hand out `timeouts()` and `connections()`. They do not send `Connection: close`, so the reuse of a connection by the bot and by the console stays exercised; `mock-qq` is unchanged. Why: Node's server closes an idle connection after 5 s. A test process that runs `clo` commands in-process with its own `fetch` keeps a pooled connection to its mock, and when that process is busy for about 5 s its next request can go out on a connection the mock has just closed: `fetch failed`, cause `ECONNRESET`. This is the suspected cause of the two failed Windows runs of `e2e-own/qq-model-live` (both in its 5th test, about 6 s into it, with `读不到模型目录：fetch failed`); those logs name no code, so for Windows it is not shown. On Linux it was reproduced with a blocked event loop (request, 6 s block, request, in rounds): against the unchanged mocks and a bare server, 12 processes of 3 rounds each failed once each, always on the 4th request and always with `ECONNRESET`; against the changed mocks, 12 processes of 4 rounds each had no failure. The blocking reproduction is not in the suite; `unit/mock-keepalive` checks the setting, the `Keep-Alive: timeout=120` header and that requests share a connection.

## 11. Deviations from the plan, for the report

1. G2 runs before G1, since non-admitted traffic must leave no row.
2. Real @ and reply-to-bot are never merged. Each has its own passive window and terminal row.
3. At-rest IDs are HMAC keys. This goes beyond the plan.
4. Per-sender crisis cap is memory only, reconciling the plan's cap with "crisis is not retained" and TQ28.
5. Name decisions are charged to `named`, not `interject`, so a spent interject tier cannot silence a direct name address.
6. Interject quota and cooldown are consumed when the model runs, not when a message lands. So `NO_REPLY` costs a cooldown. This is the conservative reading of CLAUDE.md §5.4.
7. Group addendum sits in `AGENTS.md` for now.
8. REST liveness probe deferred at first; it was built later (CHANNEL item 15 under "Contract changes").
9. Owner `/new`, `/reset`, `/stop` get fixed acks, and no owner command reaches a model.

**Host (deleted).** The list had five more items about the host: a required-reply hold of two rounds (the own runtime holds one call, plus a hold of its own for a connect retry), the host's outbound `sendText` that always threw, the host seeing only `sessionPeerId`, the replacement of the host's system prompt, and host text replaced by fixed acks. They are at tag `openclaw-last`.

## 12. Integration order

CORE and GATE and CHANNEL and OPS start together against §3. Each runs its own unit tests with stubs where needed. Merge check, in order:

1. `node tests/run-files.mjs tests/unit tests/seam` with the private Node.
2. Relevant `tests/e2e-own` files one at a time, then the whole folder (`node tests/run-files.mjs tests/e2e-own`), which takes a while.

Report per test file: passed, failed, skipped. Report observed versus read. If something cannot work, give the blocker with its exact error text.

## Contract changes

Corrections and additions made while building, smallest first. Each overrides the section it names.

The 2026-11-05 edits here and in the sections above (decision breaker, reason rank, credits wait, several names in a window, crisis caps, `/stop`, longer decision input) describe code run offline only. Nothing of them has run on real QQ or with a real model, and the Gateway has not been restarted.

The 2026-11-06 edits, here and in the sections above, describe the first fix batch. They ran in simulation only: unit tests with fakes, and at most a real Gateway with mock QQ and a mock model. Nothing of them has run on real QQ or with a real model.

### From the 2026-11-06 fix batch

1. **Ledger.** The baseline stores `keyId = store.key(key)`, an HMAC, never the raw key. A different `keyId` counts as a Key change: alert `key_changed`, unsettled rows settle at their hold, old `key_snapshots` are deleted. A baseline with no `keyId` takes the current one with no alert. The 30-day rebase waits for a read with no held or unsettled row and no row with a real cost settled inside `budget.unsettledClearMs`. A baseline older than `retention.reservationDays` does no attribution: with a call in flight it waits, otherwise unsettled rows settle at their hold (`source:'baseline_expired'`) and the baseline resets.
2. **Key limit alert.** Every successful Key read compares the limit with `budget.keyDailyLimitUsd`. A difference raises `key_limit_mismatch` once per distinct difference, remembered in control `key_limit_seen` and cleared when they match. It pauses nothing. With no configured limit nothing is compared.
3. **`credits_probe`** holds an absolute expiry while paid work can run and `f<ms left>` during a pause, so lifting a pause gives back what was left. Lifting a credits pause gives a full life. A dead probe is not revived, including for a `crash_unsettled` pause the store wrote at recovery. `pausePaid` runs in one transaction.
4. **Stalled turns.** *Host (deleted): how the host's dispatch aborted a stalled run and owed late usage to it; the entry is at tag `openclaw-last`.* In the own runtime the gate aborts the run at the turn's deadline through its signal and gives it 5 s (`ABORT_GRACE_MS`); a run left behind keeps its hold unsettled, and usage that comes late still settles that turn's hold (`ledger.applyLateUsage`). A turn past its deadline, or an optional turn with 15 s or less left, returns `{ started: false, reason: 'expired_before_dispatch' }` and logs `turn_expired` before any request.
5. **Connection.** A failed store write or alert can no longer end `runConnection`, and on a fatal close `stopAll` and `terminal` always run. Any other failure of the connection writes alert `connection_failed`. A 4914 or 4915 with the write lock held goes first to `<db>.terminal_close`. `startAccount` reads that file as a latch, fails closed if it cannot read it, and moves the code into the store once the database is writable. The liveness monitor skips a rebuild when a READY or RESUMED is newer than the first failed probe of the run, and logs `liveness_restart` with state `already_reconnected`. `createDownWatch` keeps the outage start in the store and raises `connection_down` once per outage after 10 minutes. A heartbeat gap over 5 minutes at start resets the clock. The channel status reports `busy`, `activeRuns`, `activeRunStartedAt` and `lastRunActivityAt`, so the host's health monitor does not restart a disconnected channel during a turn.
6. **Lifecycle.** `clo start` runs inside `withStartLock` (`start.lock` beside the PID file, opened with `wx`, reclaimed only on proof the holder ended). `clo stop` refuses while the lock is held. With the start time matching and the command line empty, `inspectGateway` returns `unknown` with cause `cmdline_unreadable`, and `stop` keeps the PID record and signals nothing. A failed PID file write ends the child and throws. `clo stop` removes `heartbeat_at`.
7. **CLI.** `assertApplicable` runs validation and the render before config is written, in `saveAndApply`, `commitModels` and `clo mode live`. That moves the lock-mismatch check ahead of the write. Removing the last group in live is refused. `clo mode dry-run` writes effective first; on a later error it exits 1 and says it is already in dry-run. Live with no model lock is refused. `clo resume` refuses arguments it does not know. A Key that differs from the running Gateway's skips the reconcile in `gatherLiveFacts`, and is still read once for the limit.
8. **Context.** `history()` shortens a line whose text costs more than `max(floor(maxTokens/2), 256)` tokens and marks it `…（太长，后面省略）`. Stored text and `lines()` are unchanged. A very small cap can still blank the history behind one long line, which `gate-pending-history` pins. Her newest own line stands outside the cap with up to 2000 estimated tokens of its own and keeps its beginning and its end, `…（中间省略）…` between them (2026-12-23); it is still one of the ring's lines, with their count, age and idle limits.
9. **URLs.** A URL with a scheme ends at the first non-ASCII character once its ASCII host is complete, and the text after it is scanned again. Sentence ends inside a URL do not split a part or clip an interjection.
10. **Folded name lines.** A name line folded behind a later line of the same sender is judged itself if that later turn said nothing. `rec.spoke` is set after the turn's outcome is known: the turn completed, or a send row for the event is `sent`, `sending` or `uncertain`, or a failure line went out after a host refusal or after `/stop` aborted a turn in danger. If a content check refused the later reply and nothing went out, the name line ends `merged` with alert `crisis_refused` (reason `reply_dropped`), because a second turn on the same words would be another try at it.
11. **A running turn in danger that loses its reply** (2026-11-06; user decisions 1 and 2 in `DECISIONS.md`, simulation only). "In danger" is one test, `inDanger(rec, cls)`: on the crisis list, or `rec.modelCrisis` (the model said `crisis:true`), so a line the model called danger past the caps counts on the later paths too. When such a turn ends on a reason in `REPLY_LOST` (`aborted`, `paused`, `deadline`, `exit_refused`), the gate raises alert `crisis_refused` with that reason, or `owner_stop` for an abort by `/stop`. Only the `/stop` case can post anything (§5.4). An `exit_refused` while the gate or exit is stopped raises `crisis_dropped_on_stop` instead; one with the exit still up, such as the group coming off the list, is not a shutdown. Send errors and content refusals keep their own alerts and rules. A `/stop` also keeps the failure line from following its ack on an ordinary turn: `tellFailedIfNothingOut` and `refuseForRate` in `exit.js` read `ownerStopped`. Separately, an aborted turn with a part `sent` and no usage pauses `usage_missing` (§4.5).

### From CORE

**Corrections**

1. *Host (deleted): the host's `params.thinking` key; the entry is at tag `openclaw-last`.*
2. *Host (deleted): the host's provider row and its `contextTokens`; the entry is at tag `openclaw-last`.* The own runtime refuses a turn whose estimated input is above `models.primary.contextTokens` before sending (`core/turn.js`).
3. **§4.4 `delivering` rows also set `paid_paused=crash_unsettled`** when a hold goes `unsettled`, including the "all sent, before O6" row. The table set it only for `dispatching`. In all of these the model ran and the cost is unknown, §4.5 pauses on the same condition (`usage_missing`), and CLAUDE.md §8 says to pause new paid requests when settlement is unclear. A crashed turn with no hold, such as an owner command, does not pause. Since 2026-12-25 the day's first crash on direct Anthropic does not pause either (§4.4). `deciding` still does not pause: §4.5 leaves decision holds unsettled without one. An `after_post` or `before_settle` crash therefore stays paused until reconcile settles the row or `clo budget accept-unsettled`, so a crash-matrix test's control messages after those crashes need one of those.
4. *Host (deleted): the token limit field on the host's mock route; the entry is at tag `openclaw-last`.*

**Additions to §3**

5. `validateBusinessConfig` also returns `warnings`. A group with no owner is an error only when `mode` is `live`, and a warning in dry-run. Otherwise `clo group add` could never precede `clo owner add`.
6. `modelsLock` for `buildEffective` is `{ primary: { id, selector, price }, decision: { id, price } }`, produced by `models.lockFromCatalog(cfg, catalog)`. `null` is allowed before a catalog read: `models.primary.id` and prices are then null, and `holdMicros` throws, so nothing paid can proceed.
7. `livePreconditions(cfg, facts)`, facts: `{ now, key, reconciled, heartbeatAt, lastReadyAt, policyOk, doctorOk, paidPaused, modelsLocked, env }`. `key` is a `readKey()` result or null. `heartbeatAt` and `lastReadyAt` are numbers. Code `models` is added, and fails only when `modelsLocked === false`.
8. Test-only config key `openrouter.baseUrl`, under the same rule as `qq.apiBaseUrl`: `CLO_TEST_ROOT` set and loopback. It feeds `effective.openrouter.baseUrl`.
9. Paths not fixed by §3.3: `gatewayCwd` is `.runtime/gateway-cwd`, `eventLog` is `.runtime/logs/events.jsonl`, `gatewayLog` is `.runtime/logs/gateway.log`, `pidFile` is `.runtime/pids/gateway.json`, `systemPromptFile` is `.runtime/clo/system-prompt.md`.
10. Store adds `getEvent`, `getSend`, `sendsForEvent`, `getMeta`, `setMeta`, `spendByTier`, and exposes `db`, `q(sql)`, `runGen`. `tx` nests with savepoints and throws if `fn` returns a promise. `insertSendParts` does **not** change the event state: exit wraps it and the `delivering` transition in one `store.tx`. Rate refusal reasons are `account_minute`, `account_hour`, `group_minute`; the event reason stays `send_rate`.
11. `transition` throws on an unknown state or a terminal origin. `transition` and `setClass` throw if `reason` or `cls` is not a short token, so no text can reach the row by mistake. `markSend` returns false on a backward move.
12. Ledger adds `pausePaid(reason, by)`, `noteProviderError({ httpStatus, limitSource })`, `noteProviderOk()` for primary errors, and `noteDecisionError`, `noteDecisionOk`, `admitDecision` for decisions (§4.5); the bot's dispatch (`src/bot/services.mjs`) and the gate report through these. `clearOwnerPause()` backs `clo budget clear-pause`. `reconcile(now, { atStart })`. `settle` returns `{ status }`: `settled`, `unchanged`, or `unsettled`, the last when `actualMicros` is zero or not an integer, except with `source:'manual'`. `applyLateUsage(null, ...)` writes an `unattributed` row. `spent().unsettled` is a count; `unsettledMicros` is added.
13. Reconcile detail left open by §4.5: `unexplained = usage since baseline - settled since baseline - held now`. It settles `unsettled` rows oldest first, each up to its hold, and the rest becomes an `unattributed` row with `source:'key_delta'`. The residual is today's sum of those rows, and the threshold is `max(residualMinUsd, residualPct × provider figure for today)`. A clean read clears `key_read_failed`, `residual`, `provider_fail`, and `openrouter_key_limit` if the key has room; a limit pause clearing with unsettled rows left becomes `usage_missing`. `residual` is today's sum, so it normally lifts only at the first read of a new Shanghai day. `openrouter_credits` clears on a clean read only `budget.creditsRetryMs` (default 1 hour) after the pause was set, since a Key read says nothing about credits. `crash_unsettled` and `usage_missing` clear only at zero unsettled rows. `usage_unavailable` never clears on its own. `clo budget clear-pause` clears `openrouter_credits` and `usage_unavailable` only. It ends the primary streak, then pauses again as `residual` if `residual_over` is 2 or more, or `usage_missing` if rows are unsettled, and says so. `accept-unsettled` and late usage run the same residual check. A figure read before a pause was set says nothing about it. When the usage figure falls or the baseline's `keyId` differs (a new Key), unsettled rows settle at their hold with `source:'key_changed'`.

`credits_probe` bounds what follows a credits pause. It is set when one lifts or is relabelled to the Key limit. While live, a primary failure streak pauses as `openrouter_credits`, not `provider_fail`, so a round of failures happens at most once per wait. It ends on any paid success, or 24 hours after it was set (`CREDITS_PROBE_TTL_MS`, a choice, not a spec value). A pause cannot age it, so a lift restarts it. A credits pause relabelled to the Key limit lifts when the Key has room, with no wait.

A provider_fail streak that reached the limit ends when the pause clears under any label (`key_read_failed`, `usage_missing`, `crash_unsettled`, `residual`, either limit reason). A shorter streak has paused nothing and carries across.
14. `log.droppedKeys()` reads the counter. `createLog(path, { gen, now })`. Values longer than 128 characters or not scalar are dropped too. `sessionPeerId` takes `'g'`/`'group'` or `'u'`/`'user'`/`'direct'`.

### From GATE

**What CHANNEL needs to know**

1. **Turn gains three fields.** `senderId` (raw, exact case, memory only; dispatch needs it for `sessionPeerId`, exit for the leak check), `senderLabel` (the `U1` pseudonym for the current message; `null` on command turns), and `ackText` on command turns only. §6.2 step 0 sends `turn.ackText`. `commands.forwardAck('/new')` returns the same string if exit prefers to look it up.
2. **`dispatchTurn` may return `{ started: false, reason }`**, for the §8.1 ingress refusal, or with reason `expired_before_dispatch`. The gate raises an alert (`host_refused`, or `expired_before_dispatch` for that reason), and a required turn other than a command also tries the failure line, unless `/stop` reached it and it is not for a person in danger. The exit's own deadline check decides whether that line can go. A claim or counter already spent stays spent: giving it back would buy a decision for every message while the host keeps refusing. The gate releases the hold, calls `exit.finishTurn(turnId, { hostError: false, aborted: true })` only to clear the turn, ignores its result, and ends `skipped:<reason>` (default `ingress`). A `dispatchTurn` that throws counts as `{ started: true, hostError: true, usage: null }`, so its cost goes `unsettled`.
3. **`finishTurn` must return a terminal state.** A state outside §4.2 or a throw ends `failed:exit_refused`. A null reason becomes the state name, so every row has one. The gate runs the terminal transition from `dispatching` or `delivering`, and for command acks from `received`, so `sendFixed` and `commandAck` must not require a particular event state. `sendFixed` for G14 runs after the event is already terminal.
4. **`crisis` is not persisted or logged as a class by the gate**, because the plan says crisis is routing state only ("不留存"). The row keeps `cls` `ordinary` or `name`; only `turn.cls` in memory is `crisis`. **Exit and dispatch must not write `turn.cls` to the event log or a row when it is `crisis`.** Use `tier` instead. Tests expecting `cls='crisis'` on a row should read `turn.cls`. **The route can still be inferred, and accounting needs what shows it:** the counters `crisis_group:<groupKey>:<localDay>` and `decision_bypass:<groupKey>:<localDay>` in `clo.db`; a reservation with tier `addressed` on an event whose class is `ordinary` or `name`; and `turn_end` with `tier` in `events.jsonl`. A crisis-list match can leave these even when the decision says no crisis and nothing is sent. No row names a member. Three alert kinds name the route outright: `crisis_queue_full`, `crisis_refused` and `crisis_dropped_on_stop`, with `eventKey` and `groupKey`, and `crisis_refused` also with a reason. Since the 2026-11-06 repair they are raised on more paths: `crisis_refused` with reasons such as `sender_rate`, `budget`, `decision_cap`, `reply_dropped`, `owner_stop`, `aborted`, `paused`, `deadline`, `exit_refused`, and after approval `budget` and `paid_paused`; `crisis_dropped_on_stop` for queued and running turns lost to shutdown. Each one tells whoever reads `status`, the logs or `clo.db` that a message in that group was treated as danger. The choice was to change the group notice, not the code (`DECISIONS.md`).
5. **`createDecider` returns the `decide` function itself** and takes optional `setTimer`, `clearTimer`. It does not take a ledger, against CORE item 12: `Decision` carries `httpStatus` and `limitSource` and the gate reports to `ledger.noteDecisionError` and `noteDecisionOk`, so provider health cannot be lost by a wiring mistake. `invalid` adds `'unavailable'` (no key, no config or no prompt file), always with `paid:false`, and then no request leaves the machine and the hold is released.
6. **`createGate` `timers`** is `{ setTimer, clearTimer }`, both optional. The queue caps are read once, from the Effective at the first admitted message; changing them needs a plugin reload. Context caps are set with `context.configure` on every event and in the hourly sweep, and the window length is read when a window opens. Mode, groups, limits, names and budget are read per message.
7. **`last_event_at`** is written by the gate at admission. Connection should not write it.

**Behaviour added or read differently**

8. **§5.1 G10 representative:** last `name` with user text, else the last with user text **that is not noise**, else the last with user text. As written, `我想死` followed by `唉` would pick `唉`, fail on noise, and silently merge the first message.
9. **Crisis route looks at the whole window.** Each sender's last message matching the crisis list is a candidate. It is rescued if the crisis caps have room and the rules pass or fail on an eligible reason. Rescued messages are judged one per person: the last one in the flush, the others through the addressed lane, and an earlier line of the same person merges into theirs. As written, a listed phrase followed by a second message in the same 4 s would never be consulted.
10. **`name` + `crisis:true`** routes as `crisis` under the same caps as `ordinary` + `crisis:true`, the plan's exception being unconditional. §5.1 lists only `ordinary`. When the caps are spent, or for `ordinary` likewise, the answer falls back to its `action`, so asking for `crisis=true` cannot change a tier.
11. **`crisis:true` on the open `ordinary` or `name` path also consumes the crisis caps** (`crisis_group`, per-sender map), at result time. The plan requires this ("`crisis=true` 另受每群和每人上限约束") and TQ28 tests it. On `crisis_route` the caps are taken at G12, so a refused one keeps the original skip reason.
12. **Rechecks before spending:** window flush, queued names and queued crisis messages also recheck admission (with `qq.enabled`), pause, mode, account and `dispatchDeadlineMs` before G12, so queued work spends nothing on a decision that G14 would refuse. Same outcomes and reasons as G14. A decision already out when the account changes is still paid, and G14 refuses it.
13. **`interject_paused` is rechecked inside the G14 transaction** for `interject`, ending `skipped:interject_latch`.
14. **`decision_fail_streak` counts decision timeouts and network failures** as well as HTTP errors. A 200 with an unusable body counts as provider OK. "Five consecutive paid skips" is read as five consecutive **invalid** paid decisions; a valid `skip` is normal in a quiet group and resets the count. Alert kind `decision_invalid_streak`.
15. **Extra reason tokens in §4.2:** `old`, `future`, `no_timestamp` (on `stale`), `paused` (on `paused`, also `merged` on `merged`), `restart` (on `restart_dropped`), `admission` (on `ignored`), `no_effective`, `decision_paused`, `name_off`, `owner_stop` (on `skipped`), `gate_error` (on `failed`), plus the host's `ingress`. `gate_drop` reasons, which have no row: `no_effective`, `qq_disabled`, `terminal`, `dm_closed`, `no_identity`, `bot`, `not_admitted`.
16. **Queues:** `addressed(groupKey, task, record)` and `ordinary(...)` return `{ ok }` or `{ ok:false, reason:'queue_full'|'stopped' }`. `maxPending` is per lane per group, so an ordinary flood cannot crowd out a real @. In the addressed lane, queued names yield (`{ yielding: true }`): they stay behind later non-yielding tasks and take no room from real @, reply-to-bot and crisis tasks, so the lane can hold up to 2 × `maxPending` for a group (20 non-yielding plus 20 yielding by default). A name is refused with `queue_full` when the whole lane is at or over `maxPending`. A flushed window counts until it starts. `{ urgent: true }` marks a crisis-list task. While the lane has room it queues like any other. When the lane is full it takes one of `urgentExtra` extra places (default 3 per group), while a plain @ is still refused at `maxPending`. It never yields, and it goes behind tasks already queued and ahead of yielding ones, so it does not jump the queue. In the window lane, a crisis-list record is refused only by other urgent records, and an urgent window goes ahead of yielding tasks. `urgentKey(record)`, which the gate sets to the sender key, limits each sender to `urgentPerSender` (default 2). Past that, a window line is treated as plain chat: it needs chat room, uses no urgent room and does not move its window up, and with chat also full it is refused with `queue_full`. Two counts per sender: all urgent holds decide whether a line moves its window up, and only extra @ places plus window lines accepted past the chat cap decide whether an extra @ place is left. Both come back when the task or window starts. `createGroupQueues` also takes `onError`, `onDrop` and `isUrgent`.
17. **Context:** adds `pseudonym(groupKey, senderKey)` and `sweep(now)`; the gate sweeps hourly so expired text leaves RAM even in a quiet group. The token cap is an estimate (2 per non-ASCII character, 1 per 3 ASCII), not a tokenizer. Q5 can check it.
18. **Commands:** adds `commandRoute(cmd)`: `local`, `forward` or `unknown`. `parseCommand` also strips format characters and applies NFKC, so `​/clo pause` cannot pass as chat. `runLocalCommand` does not use `group`.

**Open**

19. **§5.1 step 7 and the §5.2 table disagree on placeholder-only messages:** step 7 buffers only messages with user text, the table says "context only". Built per step 7, because it is the procedure. They do not enter the ring.
20. **"Wrong account" (CLAUDE.md §10) cannot be tested at the gate.** `InboundEvent` has no account, and the socket belongs to one `appId`. The check is `authorizeReply` step 4 in exit, so that row needs `unit/qq-policy-exit` or `unit/qq-passive`. `unit/gate-identity` covers disabled, terminal, non-admitted and case differences.
21. A message containing `clo-turn` or `clo-policy` matches the name rule, since `-` is a word boundary, and costs one capped name decision when `nameMention` is on. It gains no tier. Left as is.
22. **Several names in one window** (2026-11-05, offline only). `selectNameRecords` picks each sender's last `name` with user text, at most `limits.nameWindowMax` (3) senders, newest kept. A missing or invalid limit judges one. The lead is the last rescued crisis message, else the first crisis message among the names, else the first name. It is judged in the flush. Other names go through the addressed lane, yielding, read fresh by `judgeName`. Everything else merges: `mergedInto` is the same sender's rescued crisis line, else the same sender's selected name, else the last selected. A name in danger that the rules cannot rescue is kept outside the cap of names. A person's name line in danger followed by a later rescued danger line in one window is one turn on the later line: the name line waits behind it and ends `merged` if that turn said something; a turn that said nothing does not absorb it, and the name line is judged itself. That covers a later line whose decision said no crisis or that got no decision. The one exception is item 10 of "From the 2026-11-06 fix batch": a later reply a content check refused keeps the name line `merged`, with alert `crisis_refused` (`reply_dropped`). Selected names and their replies still count against every decision cap. One window can now cost several decisions and turns, and the real `sendGroupPerMin` of 4 was not tested against that.
23. **What a turn's history holds** (2026-11-05, offline only). The buffer, minus three kinds of line. First, lines of other events of this group that have not ended and whose class gets its own handling: `at`, `reply_bot`, `name`, `name_addressed`, `followup`, `followup_addressed`. Otherwise a line that arrived before a turn was built is answered in that turn and again in its own. Second, lines of those classes merged into such an event, from every turn but that event's own: that turn speaks for them, and without this rule another person's turn reads a question its asker has just taken back. Third, for the turns of one flush, `rec.heldBack`: rescued danger lines queued behind this one. Those are usually class `ordinary`, and crisis is deliberately not on the row, so the query cannot see them; the list is built from the queue order and lives only on the record. `approveAndRun` reads the keys with `store.openEventKeys` and `store.mergedIntoOpen` just before it builds the turn, so `events` decides and no shared set in memory can go stale. Once such an event ends, `merged` and `skipped` included, its line is ordinary context for later turns. `ordinary` lines stay visible even if they arrived after the current message: a later correction is useful, and it normally gets no reply of its own. The exception is the same person's earlier lines (`context.ownEarlier`, by arrival, since QQ timestamps are whole seconds): they stay visible even with their own turn still to come, so a danger reply or an @ saying "that one above" is not written without the words just before it. This takes in a name line folded under its sender's later danger line (item 22). The cost is chosen: that earlier line can be answered twice, when a person's later line overtakes it. One kind of later line of the same person stays visible as well: one that only waits as a follow-up (section 5.1b, "A question in two messages"). Rows older than `window.dispatchDeadlineMs` hide nothing, since they can get no turn, so a row stuck open by a store fault costs at most that long. A withdrawal said with her name (`可洛，算了`) is itself such a line, so it cannot reach the earlier turn; said without her name it can. Hidden lines take no room under `contextMaxTokens`. They still count for a member's newest label, which belongs to the member and not to one line. `context.lines`, what a decision reads, is unchanged. The read runs with a hold taken, so a throw logs `history_hide_error` and the turn goes on hiding nothing: a double answer at worst. No index was added: `EXPLAIN QUERY PLAN` shows each query starting from an index on `events` and the target found by primary key, and a test reads the plan of the statements the store really prepares.

### From OPS

**Additions to §7.6**

1. `clo ack terminal` clears `terminal_close`. Nothing else did, so a fatal close would have latched for good. `clo status --ack` marks the listed alerts read, since `store.ackAlerts` had no caller. `status --json`, `doctor --json` and `doctor --config-only` are added. The live precondition `doctor` runs the config level, which does not spawn the host.
2. The model lock lives in `versions.lock.json` under `models.lock`, with an append-only `models.changes` recording `qqPlatformNotified`. `clo model refresh` also picks up a model edited by hand in `config.json`.
3. Test-only environment: `CLO_TEST_NODE_IMPORT` is required for `start` in test mode. `start` in test mode also refuses non-loopback QQ or OpenRouter URLs, and the console's `fetch` refuses non-loopback hosts.

**Rules added because the contract left a hole**

4. `clo apply` and `clo start` refuse `mode:'live'` in `config.json` unless `effective.json` is already live. Otherwise hand-editing the file would skip every precondition in §7.3.
5. `clo apply` refuses when the config names a model other than the locked one, rather than running on the old lock. Only `clo model` changes the lock.
6. `clo group add` refuses while live: the new group would be admitted before the notice is given.
7. `clo mode live` makes no OpenRouter request while `acks.d3` is empty. `key_readable` and `reconciled` then show as failed along with `d3`. Same-model price rises need `--confirm-price`, not only the absolute ceiling in `validateModels`. The exception is a price the fetcher read from the Anthropic pricing page: rises and falls alike apply with an alert only (owner's decision of 2026-12-15, `docs/provider-contract.md` section 9.6).
8. The console reads keys from `.env` only, never from its own environment, so a key set in the shell is not used.

**Corrections to §7.6 Lifecycle**

9. *Host (deleted): the Gateway's environment and its first start through `src/cli/lifecycle.mjs`; the entry is at tag `openclaw-last`.* The bot's environment is built from an allowlist (`ownEnv`).
10. `start.ps1` and `clo.ps1 start` launch the console through `Start-Process -WindowStyle Hidden`, with `--output-file` carrying its text back. Observed: when `powershell.exe` runs with captured stdout, a plain `& node` path leaks that pipe through node into the detached Gateway, and the caller's read does not finish until the Gateway exits. Direct `node clo.mjs start` from a non-PowerShell parent does not have this problem. `Start-Process -Wait` is not used, because it also waits for descendants (read).

**Requests to CHANNEL**

11. *Host (deleted): a request about the plugin manifest; the entry is at tag `openclaw-last`.*
12. §7.3 says `clo status` shows the READY username, but no control key carries it. `status` reads `control.ready_username` and shows it if set. CHANNEL would need to write it from the SDK `ready` event. It is the bot's own name, not a member's. Without it, `status` shows the masked AppID only.

### From CHANNEL

**Assumptions (A6 is the one not about the host)**

1. *Host (deleted): A1, as run on the real Gateway with mocks; the entry is at tag `openclaw-last`.*
2. *Host (deleted): A2, as run on the real Gateway with mocks; the entry is at tag `openclaw-last`.*
3. *Host (deleted): A3, as run on the real Gateway with mocks; the entry is at tag `openclaw-last`.*
4. *Host (deleted): A4, as run on the real Gateway with mocks; the entry is at tag `openclaw-last`.*
5. *Host (deleted): A5, as run on the real Gateway with mocks; the entry is at tag `openclaw-last`.*
6. A6 at the time was only the SDK type on real QQ. The mock returns `ext_info.ref_idx`. Since then real sends returned `ref_idx` 20 times of 20, and one real quote matched (Q7). `exit_post` carries `refState`, and an inbound `ref_msg_idx` logs `reply_ref`, with `refKey`, `refLen` and `refPrefix`. `refPrefix` is written only when at least 8 characters of the value stay out of the line.
7. *Host (deleted): A7, as run on the real Gateway with mocks; the entry is at tag `openclaw-last`.*

**Contract changes**

8. `runConnection` takes `exitDeps`, `onExit`, `onAlert`, `takeRestartSlot` and `probeIntervalMs` in place of `makeExit`. It calls `createExit` itself, so `connection.js` is the only file that ever names the SDK object apart from `exit.js`.
9. `createExit` also takes optional `appId`, falling back to `bot.appId`. No bound appId fails closed. `secrets` may be an array or a function. It adds `probe()`: one read-only `GET /gateway`, the only other thing reachable.
10. §6.2: aborted is checked before the command branch, because the gate uses `aborted` to clear a host-refused turn and no ack may follow it. A pause during the run ends `paused:paused`, not `failed`.
11. Reason tokens: `completed:sent`, `silent:no_reply`, `silent:host_error`, `policy_dropped:<ruleId>`. The path in `policy_drop:<day>:<ruleId>:<path>` is the tier, because `crisis` must not be recorded.
12. §6.3 40054005: `sent` when a `sent` row under this event has the same `text_sha`, at any seq. `UNIQUE(event_key, msg_seq)` means no earlier row can share the seq, so the literal reading could never be true.
13. *Host (deleted): the host's message ids (§8.1); the entry is at tag `openclaw-last`.*
14. §8.2: `crisis` frames as `class=addressed`, because crisis is not retained. `persona/AGENTS.md` only distinguishes `interject`, so the rule is unchanged. The own runtime's turn runner frames it the same way (`core/turn.js` `frameLine`).
15. §0 and §11 (then item 11) deferred the REST liveness probe. The build task asked for it, so it is built: every 60 s, `GET /gateway`. A failure followed by a recovery, while the SDK still reports connected, rebuilds the connection in process, capped by counter `conn_restart:<utcDay>` at 100 a day, well under the 1000 a day the plan records. `session_start_limit` itself is not read, and no real half-open socket has been seen.
16. `terminal_close` set: `startAccount` refuses to connect until `clo ack terminal`, matching README.
17. New modules `lib/channels/qq/text.js` and `tests/unit/qq-connection.test.mjs`; the send-error and controls tests are now `tests/e2e-own/qq-send-errors.test.mjs` and `tests/e2e-own/qq-controls.test.mjs`.

**Changes in other owners' files**

18. *Host (deleted): the host's log level in the rendered host config; the entry is at tag `openclaw-last`.*
19. `ledger.js` defaults `fetch` to `globalThis.fetch`, and `decision.js` only hands an injected one on to the send loop. The single-exit scan allows naming `fetch` only in the files it lists (§10), `models.js` among them, which only takes an injected fetch for the console.
20. `tests/unit/qq-redaction` moved its top-level `await` above the first test: a root `after` hook raced the seam test as soon as it stopped being skipped. Its fake bot gained `appId`.

**Host behaviour found while building (deleted)**

21. *Host (deleted): the host's crash-loop breaker; the entry is at tag `openclaw-last`.*
22. *Host (deleted): how the host classed a 403 and collapsed paragraphs; the entry is at tag `openclaw-last`.*

### From the own runtime

Offline, with one exception: unit tests with fakes, and the real bot process with mock QQ and a mock model. When this list was started nothing here had run on real QQ. The exception is item 4: the turn runner and `core/openrouterChat.js` ran once against real OpenRouter in the paid probe (Q5, two turns, one sample), where the request shape was accepted and the cache marker wrote and then read the system block; the probe has no gate, exit or ledger, and retries nothing. Since then the bot has also run on real QQ in one test group (Q3, Q4, Q6 and Q7 on 2026-11-17, one or two messages each); never on Windows, never in a real group. The OpenClaw runtime is deleted, so this is now the only runtime; items written when both existed are kept with a note where they changed.

1. **Config.** `runtime` may be left out or set to `'own'`; `'openclaw'` is refused with a Chinese message (it was the default until 2026-12-13). `effective.json` carries `runtime: 'own'`. `clo apply` writes only `effective.json` and `system-prompt.md`.
2. **One consumer.** The start lock and the PID record guard it. `clo start` and `clo apply` refuse while an old Gateway (a PID record without `runtime`) is alive, and `clo stop` can stop it. The bot refuses unless `effective.runtime` is `'own'`, `qq` is enabled, `CLO_QQ_APP_ID` equals `qq.appId` and a secret is set.
3. **Process.** `clo start` spawns the private Node with an env allowlist (`ownEnv`) plus `CLO_EFFECTIVE_PATH`; no `OPENCLAW_*` variable and no token. The bot listens on no port. Host-independent startup (fatal-close latch, recovery, status controls, reconnect cap, stop order) is shared in `channels/qq/startup.js`.
4. **Turn.** `core/turn.js` builds one non-streaming request with no `tools` field and one ephemeral cache marker at the end of the system block, checks the policy markers on the exact system string sent, and hands the exit one final text at most. `core/openrouterChat.js` is the one client for this and for the decision call; it retries once, only on a definitely-not-sent connect failure with room before the deadline. The retry takes a hold of its own: it goes only while `retryAllowed` (`src/bot/services.mjs`) still reads live mode, `qq.enabled` and no global, group, terminal or paid pause (a turn that is itself the trial past `provider_fail` may retry in that pause, §4.5), and only once the gate's `reserveRetryHold` has reserved a second worst-case hold for that call (category `reply_retry`) in one transaction, through the same pause, tier and budget checks as the first. Refused, there is no retry, and the turn ends as a turn refused its first hold ends (`skipped:budget` or `skipped:paid_paused`, the failure line on a required turn). At settlement the first hold is released (the first request provably never left, the proof a turn that did not start is released on) and the retry's hold settles from the retry's usage; while the retry is in flight both count. The user decided on a separate hold for the retry (2026-11-06); the code follows that since 2026-12-14 (`DECISIONS.md`). Offline tests only. Provider text never reaches a log, an Error or the ledger. `provider.require_parameters:true`, no attribution headers, no `user` field.
5. **Hold.** A required turn holds one worst-case call, with the whole input priced at the higher of the input and cache-write rates (`replyHoldMicros(kind, primary, 'own')`). An empty or `NO_REPLY` required answer gets one failure line and no second call.
6. **Gate.** `createGate` (it took `runtime: 'own'` while both runtimes existed): `/new`, `/reset`, `/stop` are handled in the gate; only listed owner commands are commands, other slash text is ordinary text. Each running turn gets an AbortSignal; `/stop`, `gate.stop()` and the deadline abort it, except a crisis reply already handed over. A run ignoring the abort is dropped after 5 s, its hold stays unsettled, late text never reaches the exit. A message in the same second as `/stop` is skipped with no model call, no failure line and no hold, except one with danger words. The gate counts the main-model failure streak itself (pause after 3 in a row, immediate pause on 402); the runner and services do not count it.
7. **Context.** Her replies that went out, or may have, join the group's ring under 可洛, sharing the 40-item, 24-hour and token caps; `/new` and `/reset` clear them; they drop after 120 minutes with no turn in the group (`OWN_IDLE_MS`). Memory only.
8. **Exit and ledger.** The exit has no host-notice filter (that went with the host) and reports posted text to the gate. The ledger applies item 5. *(When both runtimes existed these took `runtime: 'own'`; the option is gone and this is the only behaviour.)*
9. **Doctor.** It checks the system prompt, the locked Node and SDK, the bot env, the entry and that nothing would listen. The forbidden-plugin check stays, and `openclaw_leftovers` lists old host state without deleting it.
10. **Bot wiring and a second consumer.** `src/bot/main.mjs` builds the gate and exit, and `src/bot/services.mjs` the ledger, so items 5 to 8 apply in the bot process; `tests/unit/bot-main.test.mjs` checks this there. A bot that `clo` has no PID record for is still caught by its consumer lease (`channels/qq/lease.js`): while the lease is fresh and its PID alive, `clo start` refuses and `clo stop` writes a stop request for that PID. The window between spawn and writing the PID record remains.
11. **A danger turn cut off at shutdown.** Here `gate.stop()` aborts every running turn itself, so an abort that was not an owner `/stop` may be the shutdown. When such a turn for a person in danger (`inDanger`) ends `aborted`, the gate raises `crisis_dropped_on_stop` if it is stopped, and `crisis_refused` with reason `aborted` otherwise. A danger turn still running when the 5 s stop grace ends is reported then, once, with `crisis_dropped_on_stop`, and raises nothing more when it ends, because the store may have closed by then. Neither sends a failure line: only an owner `/stop` does (§5.4). Unit tests only.
12. **Model providers** (user decisions of 2026-11-07 in `DECISIONS.md`; contract in [provider-contract.md](provider-contract.md)). Tested offline with a mock Anthropic API; the bot itself used real Anthropic once, in the test group on 2026-12-09 (one sample, three messages; `DECISIONS.md`), and not in a real group. The paid probe passed once (2026-12-03, one sample). `providers` and `activeProvider` in `config.json` pick one kind, `openrouter` or `anthropic`; without them it is OpenRouter as before. One at a time: no failover, no priority, no fallbacks. *(While the OpenClaw runtime existed it had to use openrouter, with request bodies equal to golden fixtures; both are gone.)* `core/openrouterChat.js` is now a shim over the one send loop in `core/providers/modelChat.js`, with the retry rule of item 4 unchanged. On Anthropic: raw fetch, no SDK; concrete model ids only; prices from a hand-entered price book; settlement from tokens, with flags for an unexpected geo or speed that alert and pause `anthropic_price_unexpected`; no Key read and no reconciliation (`status` shows 对账：不可用); unsettled rows stay counted at their hold until `clo budget accept-unsettled`; the `anthropic_*` pauses are cleared by the owner, and `provider_fail` by the owner or by the trial of §4.5. Live there needs `hard_cap`, `key_valid` and `provider_rules` in place of `key_readable`, `key_limit` and `reconciled`, and the hard-cap ack is bound to the Key's fingerprint and checked again at every bot start and `clo start`. `clo provider use` is a model change: it needs `--qq-platform-notified` while QQ is enabled and clears every group's `noticeGiven`; `acks.d3` becomes the new recipient set's earlier record, or empty (`core/d3Records.js`, owner decision of 2026-12-15). `clo.db` is at schema 2 (`reservations.provider` holds the kind), with a copy of the version-1 file kept as `clo.db.v1.bak` for `retention.eventDays` after the migration.
