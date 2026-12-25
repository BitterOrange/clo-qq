# 项目自己的运行时

OpenClaw 已经删除（用户 2026-12-12 定的，见 [DECISIONS.md](../DECISIONS.md) 的“用户定的（2026-12-12，现在删除 OpenClaw）”），最后一个带它的提交标为 `openclaw-last`。现在只有项目自己的这个小运行时，以前的文档里叫 own 运行时（配置项 `runtime: "own"`）。这份文档写它现在是什么样、和以前的 OpenClaw 路线有什么不同、验证到哪一步。

## 现状

- **配置：** `config.example.json` 不写 `runtime`，没写就是这个运行时；写 `"runtime": "own"` 照旧接受（服务器配置和 `clo move` 的包里写着它）；写 `"openclaw"` 被拒绝，按中文提示改掉再 `clo apply`。旧配置里的 `gatewayPort`、`privacy.replaceSystemPrompt`、`claudeModel.cacheRetention` 接受但不起作用，doctor 提醒一句；`gatewayPort` 只剩 `clo start` 端口检查这一个用处，`cacheRetention` 写的话只能是 `short`。生成的 `effective.json` 没有 `runtime` 字段或写着 `"openclaw"`（以前带 Gateway 的版本写的）时，文件照样读得出来，可洛进程拒绝在它上面连接（原因 `runtime`，退出码 3），并在 stderr 里说明：运行 `clo apply`，按 `config.json` 重新生成它（`clo apply` 总会写这个字段）。`clo start` 和 `clo run` 启动前自己先 `clo apply`，所以只有直接启动的可洛进程或运行中被改掉的文件会碰到；`clo run` 和 `clo start` 看到这样退出的可洛进程时也说同一句话。这几条和端口检查都是用户 2026-12-14 定的，见 `DECISIONS.md` 的“用户定的（2026-12-14，删除 OpenClaw 之后的 8 项）”和“用户定的（2026-12-14，剩下的待定事项）”A。
- **真实 QQ 上只在一个测试群里做过 Q3、Q4、Q6、Q7**（2026-11-17，用户的 Ubuntu 机器，每种情况只看了一两条消息，见 `DECISIONS.md`；Q3 只看了连接和 READY，名单为空时的丢弃没有在这个运行时上看过，只在 OpenClaw 上看过），后来又在那里试过搜索（2026-12-03）和直连 Anthropic 加 `perplexity-search`（2026-12-09）。它的 Q5 阶段没有做，真实群验收（Q8 到 Q10）没有做。**在 Windows 上它从来没有连过真实 QQ。** 真实模型和真实 OpenRouter 另有两次付费探测（2026-11-07、2026-11-17，两个回合，不接 QQ，见下面“付费探测”）。除了这些，下面所有的“已观察”都是离线的：mock QQ、mock OpenRouter、临时目录、假密钥。
- **以前的真实记录不算这里的验证。** DEPLOYMENT 阶段表里 Windows 上的 Q3 到 Q7、Q5 的第一次付费探测、显示名开关、内存数字，都是在 OpenClaw Gateway 上得到的，对这个运行时不算数。
- **模型接口：** 可以走 OpenRouter（默认），也可以换成直连 Anthropic，见下面“模型接口”。直连 Anthropic 先在离线测试（mock Anthropic）里跑过，**可洛本身在测试群里接过一次真实 Anthropic（2026-12-09，一次样本，三条消息，见 `DECISIONS.md`），真实群没有跑过**；付费探测跑通过一次（2026-12-03，一次样本）。

## 单一消费者

同一个 AppID 只能有一个消费者。启动锁、PID 记录、`clo.db` 里的连接租约和心跳、`clo start` 的端口检查一起守这一条：

- 可洛进程不监听端口，所以它在 `clo.db` 里写一条连接租约，每次心跳续期。如果 `clo start` 在写下 PID 记录之前被中断，可能留下一个 PID 文件里没有的可洛进程。这时 `clo start` 看到新鲜的租约就拒绝启动；`clo stop` 通过 `clo.db` 请它自己停下，不结束任何进程。`effective.json` 写的不是这个运行时，可洛进程也会自己停下。这些只在离线测试里验证过。
- `clo stop` 结束记录的可洛进程、确认它已退出后，也删掉 `clo.db` 里写着这个进程号的连接租约；写着别的进程号的租约不动。这样进程号被别的程序复用时，下次启动不会被误拒。只在离线测试里验证过。
- **以前的版本留下的 Gateway：** 没有 `runtime` 字段的 PID 记录是带 OpenClaw 的版本写的，按 Gateway 处理：它还在跑时 `clo start` 和 `clo apply` 拒绝，`clo stop` 能停它，`clo status` 把它显示成 Gateway。没有记录的旧 Gateway 只能靠端口检查发现：18790（或旧配置的 `gatewayPort`）上有程序在听，`clo start` 就不启动，也不动那个程序。
- 另一个检出目录里用同一个 AppID 跑的进程，这些都发现不了。

## 和以前的 OpenClaw 路线有什么不同

QQ 连接、gate、唯一出口、账本、内容策略、去重和崩溃恢复是删除前就共用的同一份代码。不同的是中间那一段：没有 OpenClaw Gateway，主回复由 gate 直接交给项目自己的回合程序（`src/clo-plugin/lib/core/turn.js`），它通过共用的发送循环（`src/clo-plugin/lib/core/providers/modelChat.js`）调在用的接口：OpenRouter（`openrouterChat.js` 只是这个循环加上 OpenRouter 的适配），或者直连 Anthropic。判定模型也用这个客户端。进程入口是 `src/bot/main.mjs`。

| 项目 | 以前的 OpenClaw 路线（已删除） | 现在 |
|---|---|---|
| 进程 | Gateway，只绑 loopback，有本地 token | 一个 Node 进程，不监听任何端口，没有 token |
| 主回复的请求 | 宿主构造，回合内可能重试多次，还可能压缩 | 项目自己构造，每回合一次请求，不流式。只有确认没发出去的连接错误（连接超时、连接被拒、DNS 失败）在期限内重试一次 |
| 工具 | 只有惰性的 `clo_feature_status` | 请求里没有 `tools` 字段。模型硬要调工具时，这个回合按失败算，工具里的东西不会发到 QQ |
| 她自己说过的话 | 在宿主会话库里，落盘 | 只在内存上下文里，和群消息同一个有界环（40 条、24 小时、token 上限），标为“可洛”。重启后丢失，`/new`、`/reset` 清空，这个群 120 分钟没有回合也清空 |
| 必答回合返回空或 `NO_REPLY` | 宿主会再调一次 | 发一次失败句，不再调 |
| 必答回合的预留 | 按两次调用算 | 按一次调用算，整段输入按缓存写入价和普通输入价里高的那个算 |
| `/new`、`/reset`、`/stop` | 交给宿主 | 在 gate 里处理，不调模型。`/stop` 直接中止正在进行的请求；危险回合已经交出去的回复不中止，照常发出。不理会中止的回合 5 秒后放弃，预留留作未结算，迟到的文字不会到出口 |
| 和 `/stop` 同一秒的消息 | 宿主按时间戳拒绝，收到失败句（只在假宿主上跑过） | 跳过：不调模型，不发失败句，不预留。带危险词的照常处理 |
| 斜杠文本 | 首词像命令名的才算命令 | 只有列出的 owner 命令算命令，其他斜杠文本（比如 `/think …`）按普通文字走 |
| 主模型连续失败 | 宿主的 `model_call_ended` 计数 | gate 自己计数：连续 3 次暂停付费，402 立即暂停 |
| 宿主提示文字过滤 | 有 | 没有宿主，不需要 |
| 提示缓存 | 宿主决定 | 只在系统提示末尾放一个 ephemeral 标记 |
| OpenRouter 路由 | 宿主发归属请求头 | 加 `provider.require_parameters:true`，不发归属请求头，不发 `user` 字段，上游不锁定 |
| 进程输出 | `.runtime/logs/gateway.log` | 同一个文件（名字是以前留下的） |

| 第二层工具禁用 | 宿主的 `tools.deny`、`toolSearch:false`、`before_tool_call` | 没有这一层，只剩请求里不带工具。这是删除后变弱的地方 |

这些行为都有离线测试（下面“测试”）。真实 QQ 上只在一个测试群里碰到过其中几样（她的回复、owner 暂停和恢复、重启不重复，2026-11-17，每样一两条消息），没有逐项核对；其余没有一项在真实 QQ 或真实模型上看过。请求本身在 Q5 付费探测里被真实 OpenRouter 接受过两次（见下面“付费探测”），那两次没有 gate、出口和账本。新的请求布局也会影响人设和回答质量，Q5 没有记录回答内容，所以这一点还不知道。

## 模型接口

用户 2026-11-07 同意了共用接口层（见 [DECISIONS.md](../DECISIONS.md) 的“用户定的（2026-11-07，Provider）”）。合同在 [provider-contract.md](provider-contract.md)（英文）。

- 没有 `providers` 配置就是 OpenRouter。
- **同一时间只用一个接口。** 不自动切换，没有优先级，也不在失败后换另一个接口。
- **配置和切换：** `clo provider add anthropic` 加配置，`.env` 里填 `CLO_ANTHROPIC_API_KEY`，`clo model lock --provider anthropic --confirm-price` 从价格表锁定，`clo provider use anthropic --confirm` 切换（启用 QQ 时加 `--qq-platform-notified`），`clo ack hard-cap anthropic …` 声明工作区上限。换接口要在 dry-run、进程停着时做，它算一次模型变更，会清除每个群的“已告知”，D3 换成新的接收方组合的记录（以前给这个组合记录过才有，没有就要重新 `clo ack d3`）。完整步骤见 README 的“模型接口”。
- **钱：** Anthropic 读不到 Key 的花费和限额，所以不对账，`status` 显示“对账：不可用（本地估算）”。硬上限是部署者声明的专用工作区月度上限加关闭自动充值的预付费额度，程序核实不了，出错的一天最多可能花到它。声明绑定 Key 的指纹，可洛进程和 `clo start` 每次启动都核对。未结算记录按预留额计入，直到 `clo budget accept-unsettled`；服务方明确回了错误状态（408、502、504 除外）又没有用量的，记 0。付费暂停由 owner 用 `clo budget clear-pause` 解除；其中主模型连续失败的那一种（`provider_fail`）她也会自己再试：每 10 分钟放一条真实 @ 或回复她的消息过去，答上来就恢复。同一天第一次中途崩溃只按预留额记账、不停，第二次才停。这三条是用户 2026-12-25 定的，只做了离线测试。
- **价格（手动读过一次真实页面，进程里的定时抓取只做了离线测试）：** 手抄进 `versions.lock.json` 的价格表是底子，锁定从它来。可洛进程按 `prices.fetchCron`（默认每天一次）读价格页的 Markdown（`platform.claude.com`，只用 GET，不带 Key 和用户数据），抓到的价格涨价、降价都自动生效，只告警（用户定的，2026-12-15）；读失败或结果不合理时保留原来的价格并告警。存在 `clo.db`，`clo prices show|fetch [--dry-run]` 查看和手动读。合同在 [provider-contract.md](provider-contract.md) 第 9.6 节。解析器在开发容器里对真实页面读过一次（用 curl 经开发环境的代理取下页面，再离线解析）。2026-12-15 在服务器上手动运行过一次 `bin/clo prices fetch --dry-run`（一次样本，读到 8 个型号，和当时计费用的价格相同，什么都没写）；可洛进程里的定时抓取没有在真实网络上跑过。
- **请求：** 用项目自己的 `fetch` 直连 Messages API，不用 SDK，不流式，不发 fallback、beta 请求头和工具。只有确认没发出去的连接错误在期限内重试一次，和 OpenRouter 一样。服务方的错误文字、请求编号和停止细节不出适配层，不进日志和 QQ。
- **进程拿到哪个 Key：** 用 Anthropic 时，可洛进程只拿到 `CLO_ANTHROPIC_API_KEY`（进程里的名字是 `CLO_PROVIDER_API_KEY`），拿不到 OpenRouter 的 Key；别的进程拿不到它。
- **数据去哪里：** 用 OpenRouter 时，消息经 OpenRouter 到实际的模型服务方；直连 Anthropic 时，消息直接发给 Anthropic。告知草稿“消息发给谁”那一句按在用的接口填。本机这边，`clo.db` 升到第 2 版（预算记录多一列接口类型），升级前的整份旧库留成 `clo.db.v1.bak`，保留多久见 README 的“数据和隐私”。
- **没有确认的：** 错误的真实形状（余额用完、花费上限、403）、出错或中止的请求收不收费，都等付费探测（`scripts\q5-anthropic.ps1`）；真实响应里也没有见过 `inference_geo` 是 `us`。付费探测的第 1 套计划跑通过一次（2026-12-03，一次样本）：Haiku 关闭思考加 effort low 被接受，地区和速度字段有返回（`global`、`standard`）。第 2 套计划（`--plan 2`，正式大小的系统提示词和一次搜索判定）跑通过一次（2026-12-04，一次样本）：Haiku 接受了搜索判定的格式，回答能解析；Opus 在正式提示词、`max_tokens` 3000 下冷热两个回合都没有到上限（输出 119 和 279，含思考），缓存写入和读取都是 4359。带搜索资料的回合没有量过。

## 联网搜索

以前的 OpenClaw 运行时没有搜索。用户 2026-11-17 的决定见 [DECISIONS.md](../DECISIONS.md) 的“用户定的（2026-11-17，搜索）”，合同在 [search-contract.md](search-contract.md)（英文），命令和说明见 README 的“联网搜索”。

- **只在一个测试群里试过。** 2026-12-03 测试群里 3 次搜索都成功，来源行正常（见 `DECISIONS.md`）；失败、无来源、拒绝这些情况和真实群都没有跑过。付费探测跑通过一次（2026-12-02，一次样本，探测工具直接发请求，不经过可洛进程、QQ 和账本），工具是 `scripts\search-probe.ps1`、`scripts/search-probe.sh`。用户 2026-12-02 同意后，搜索打开时 `clo mode live` 不再一律拒绝，照常逐项检查（`search_rules` 现在通过）。
- **打开和关闭：** `clo search lock --confirm-price`，`clo search enable --confirm`（启用 QQ 时加 `--qq-platform-notified`），每群 `clo group set <群> --search on`；关用 `clo search disable`（关掉也算换组合：没有搜索的组合有 D3 记录就用它，没有就没有 D3）。打开算一次模型变更，清除每个群的“已告知”，D3 换成新的接收方组合的记录（没有就要重新 `clo ack d3`）；打开一个群的开关清除这个群的“已告知”。手改 `searchProvider` 被 `clo apply`、`clo start` 和 `clo mode live` 拒绝。
- **进程拿到哪个 Key：** 搜索打开时，可洛进程多拿一个搜索 Key（`.env` 里是 `CLO_SEARCH_API_KEY`，进程里叫 `CLO_SEARCH_KEY`），不算模型 Key；别的进程拿不到。进程每次启动在 `clo.db` 记下它的加盐散列，`clo mode live` 拿来和 `.env` 比。
- **钱：** 硬上限是搜索 Key 自己的每日限额，金额由部署者定，写进 `budget.searchKeyDailyLimitUsd`；本机账本另有搜索层级和次数。对话直连 Anthropic 时搜索照样经 OpenRouter。
- **第二个搜索接口 `perplexity-search`（可以 live，可洛进程在测试群里用它跑过一次，2026-12-09，一次样本；真实群没有跑过）：** 用户 2026-12-03 定的（`DECISIONS.md` 的“用户定的（2026-12-03，直连 Anthropic 和 Perplexity）”），2026-12-05 定了可以 live（“用户定的（2026-12-05，perplexity-search 可以 live）”），合同在 search-contract.md 第 11 节。
  - **请求：** 用项目自己的发送循环直接 `POST https://api.perplexity.ai/search`，请求体只有 `query` 和 `max_results`，不经过 OpenRouter，不用 SDK。Perplexity 那边不调用模型，只返回网页结果；每条结果的标题和摘录作为不可信资料交给 Claude，来源行照旧只写网站名，但只在回答用到了资料时才加：模型在回复最后单独一行写固定标记 `[[CLO_SRC]]`，程序删掉标记后才加（用户定的，2026-12-03，只离线验证过）。
  - **进程拿到哪个 Key：** 搜索接口是它时，可洛进程拿到的搜索 Key 是 `.env` 里的 `CLO_SEARCH_PERPLEXITY_API_KEY`（进程里仍叫 `CLO_SEARCH_KEY`，另带一个写明接口的标记），拿不到 OpenRouter 的搜索 Key；反过来也一样。
  - **钱：** 每次请求按手抄的固定价 $0.005 在本地计数（`clo search lock --provider perplexity-search`，从价格表锁定）。Perplexity 没有按 Key 的限额，也读不到用量，程序从不向它发读 Key 的请求，所以不对账。硬上限是部署者声明的、关闭了自动充值的预付余额（`clo ack search-cap perplexity-search --usd <余额> --prepaid-no-reload`），绑定 Key 的指纹，可洛进程每次启动和用 Key 之前都核对；对不上就不搜索，回答照常，只有重新声明才解除。出错时最多可能把余额花完。
  - **换接口：** `clo search enable --provider <接口> --confirm`（启用 QQ 时加 `--qq-platform-notified`），算一次模型变更；还有没结清的搜索记录时拒绝。`openrouter-sonar` 留着作回退，行为不变。
  - **可以 live（2026-12-05）：** 这个接口打开时 `clo mode live` 照常逐项检查，`search_rules` 通过；`search_hard_cap`（声明绑定在用 Key）、`search_key`、`search_lock`、`search_process_key`、D3 和每个群的告知都不变。依据只有探测：付费探测 `scripts/perplexity-probe.sh` 跑过一次（2026-12-03，一次样本，每次要 3 条结果）：响应只有 `id` 和 `results`，没有用量或费用字段，摘录 77 到 4487 字，无意义的词也返回了 3 条（见 `DECISIONS.md`）。2026-12-09 机器人自己的请求（每次 5 条）在测试群里发过一次：HTTP 200，3 条结果，回答用到了资料，加了来源行（一次样本）。余额用完、搜索失败、无来源时返回什么，都没有见过。

## 内存

**只在离线测试里量过**：Windows，私有 Node，mock QQ，mock 模型，用这份代码的 `src/bot/main.mjs`，一次样本。

| 情况 | 私有内存 | 工作集 |
|---|---|---|
| 连上 mock QQ 后空闲 3 秒 | 约 43 MB | 约 78 MB |
| 连着跑完 20 个 @ 回合 | 约 51 MB | 约 83 MB |
| 再过 30 秒 | 约 34 MB | 约 75 MB |

启动时的峰值工作集约 99 MB。以前的 OpenClaw Gateway 在同样条件下空闲约 750–850 MB、一个回合后约 1.2–1.4 GB，那是删除之前的数字。

限制：量的时候闸门、出口和账本还是按 OpenClaw 时的默认方式构造的（后来改了，见下面“已知问题”），走的是 @ 回复这一条路；真实 TLS、真实回复长度、长时间运行、Linux 都没有量过。

## 隐私和数据

按代码，这个运行时没有这几样：OpenClaw 会话库（回合正文、思考文字、模型服务方错误原文都存在那里）、每次启动访问 `clawhub.ai`、宿主提示词里的主机名和路径。离线时看到的：

- smoke 和 qq-load 两个测试里，进程没有监听端口；qq-load 里进程加载的模块没有一个来自 OpenClaw。
- provider-refusal 和 qq-context 测试扫了进程写的文件，没有回合正文和模型服务方文字。

**这些都只是离线结果，没有用真实运行或抓包确认过。** 用户 2026-12-12 定了（R5）：README 和告知草稿照代码改写，写明没有确认：

- `clawhub.ai`：这一版没有 OpenClaw，按代码不再连那里，没有用抓包确认过。
- 会话库：这一版按代码不再写；以前的版本留下的会话库可能还在 `.runtime/state/`，程序不删（规则“不直接删除未知上游数据库文件”），doctor 列出来（`openclaw_leftovers`），确认没有 Gateway 在跑之后由用户自己删。一起留下的还有 `.runtime/home/`、`workspace/`、`pkg/`、`logs/host/`、`clo/gateway.token`、`temp/oc-br-*`，Linux 上还有 `/tmp/openclaw`。
- 按成员删除数据：还是做不到。她的回复只在内存里，但 `clo.db` 的记录、OpenRouter 和模型提供方那边，规则 5.10 的删除请求仍然满足不了。

告知怎么改由用户本人决定（D5）。

## 付费探测（Q5）

`src/tools/q5-probe.mjs`，`scripts\q5-probe.ps1`。现在只有这一套计划；以前的 `-Runtime`（`--runtime`）参数已经去掉（用户定的，2026-12-14），传了按未知参数拒绝（`q5-probe.mjs` 退出码 2）。回合走项目自己的回合程序和 OpenRouter 客户端，不启动可洛进程，也不碰 QQ。每回合最多一次请求，不重试。

原来的计划最坏 $0.9844，比决定里约 $0.10 的上限大，跑不了。用户 2026-11-06 定了新计划（见 [DECISIONS.md](../DECISIONS.md) 的“用户定的（2026-11-06，Q5 和费用）”）：0 次直连调用，两个回合，第 2 回合放得下才发。按新计划，运行前最坏 $0.103752，最多 2 次模型调用（删除之前的 OpenClaw 版本是 $1.5504、9 次）。工具把它打印成向上取整的 $0.1038，`-MaxUsd` 低于 $0.103752 就拒绝，所以 $0.1037 也不行。2026-12-25 `persona/AGENTS.md` 加了“玩笑”和“格式”两段，在那之前是 $0.095486（打印 $0.0955）；用户同意把这个探测的上限从 $0.10 改成 $0.12。2026-12-09 改 `persona/AGENTS.md` 的能力一段之前是 $0.094144（打印 $0.0942），下面 2026-11-07 那次运行是按那时的计划跑的。

- 第 1 回合：(13564 字节的消息 + 500) × $5.5/M + 1200 × $22/M = $0.103752。价格上限是锁定价加 10%，`max_tokens` 1200 只在探测里用。
- 第 2 回合：发之前用它准确的请求体算界限，已经计入的花费加上它超过 `-MaxUsd` 就记 `skipped_cap`，不发。第 1 回合的回答越长，越可能被跳过。
- 第 1 回合的 $0.103752 有前提：输出不超过 1200、输入不超过消息字节数加 500、实际单价不高于上限。这些在第 1 回合之后才查，超了就停；报告了费用却缺 token 数时查不了，也停（`usage_tokens_missing`）。合计不超过 `-MaxUsd` 的前提是 OpenRouter 报告的用量准确，并且第 2 回合的实际单价不高于上限、输出不超过 1200、输入不超过 B2 估的数。第 2 回合是最后一回合，它之后的检查拦不住什么。无条件的兜底只有 Key 的日限额，它只能拒绝还没开始的请求，限额到了时正在跑的那一个可能越过一点。
- 读 `.env` 里专用的 `CLO_TEST_API_KEY`，不是 `CLO_CHAT_API_KEY`，没有就拒绝运行。不加 `provider.max_price`。

细节见 [DEPLOYMENT.md](../DEPLOYMENT.md) 的“付费探测工具”。

**在真实 OpenRouter 上跑过一次（2026-11-07），一次样本，不接 QQ。** 用户同意后按 `-MaxUsd 0.10` 运行，用专用的 `CLO_TEST_API_KEY`。两个回合都完成，合计 $0.033847，Key 增量一致，61 秒后对上，没有报警。

- 第 1 回合（冷）：prompt 4427 token，其中缓存写入 4359、未缓存输入 68；输出 140，其中思考 51；$0.024867；4.05 秒。
- 第 2 回合（热）：B2 = $0.055044，放得下，发了；prompt 4556，其中缓存读 4359、输入 197；输出 366，其中思考 155；$0.00898；5.65 秒。
- 这一次看到的：系统块是 4359 个真实 token；请求形状（系统块上带 `cache_control` 的 content part、effort low、`max_tokens` 1200、`require_parameters`、没有工具）被接受；缓存先写后读；报告的费用等于 token 乘目录价；服务方是 anthropic，`finish_reason` 是 stop。
- 没有看到的：own 下的判定调用、真实 QQ、拒答、1 小时缓存、中止的请求怎么计费。探测进程里没有 gate、出口和账本，回答内容也没有记录。

2026-11-17 在用户的 Ubuntu 机器上又跑过一次（$0.0316，一次样本，见 `DECISIONS.md`）。所以这只说明回合程序和 OpenRouter 客户端能在真实 OpenRouter 上跑通，不算 own 在 QQ 上的验收。当时 Q3 到 Q7 在 own 上都还没有做（2026-11-17 做了 Q3、Q4、Q6、Q7），这次探测也不算其中的 Q5：Q5 要真实模型加 mock QQ，探测里没有 QQ，也没有 gate、出口和账本。

正式运行的省钱办法这一轮没有做，记在 [cost-options.md](cost-options.md)。

## 测试

`tests/e2e-own/` 启动真实的 `src/bot/main.mjs`，用 `tests/harness/own.mjs`，只用 mock QQ 和 mock 模型接口（默认 mock OpenRouter，设 `CLO_TEST_PROVIDER=anthropic` 时和接口有关的文件改用 mock Anthropic）。以前启动真实 OpenClaw Gateway 的 `tests/e2e/` 和 `tests/harness/gateway.mjs` 已经删除（2026-12-13），删除前的代码在标签 `openclaw-last` 上；下表右列只留作对照。

```powershell
.\.runtime\node\node.exe --test --test-concurrency=1 tests/e2e-own/<文件>.test.mjs   # 一个文件一个文件跑
```

| `tests/e2e-own/` | 查什么 | 删除前 `tests/e2e/` 里对应的文件 |
|---|---|---|
| `dispatch-stalled.test.mjs` | 改写：回合程序自己提前截断，gate 在被动窗口结束时中止 | `dispatch-stalled.test.mjs` |
| `fix2-stop-host.test.mjs` | 改写：`/stop` 不出 gate，同一秒的消息跳过 | `fix2-stop-host.test.mjs` |
| `policy-sentinel.test.mjs` | 移植；宿主的后备提示词那几行没有对应 | `policy-sentinel.test.mjs` |
| `provider-refusal.test.mjs` | 改写：不流式的响应形状，加上对进程写的所有文件的扫描；宿主日志那部分不再有 | `provider-refusal.test.mjs` |
| `qq-commands.test.mjs` | 移植：命令在 gate 里处理，只有列出的 owner 命令算命令 | `qq-commands.test.mjs` |
| `qq-context.test.mjs` | 移植，加上她自己的回复进上下文、不落盘 | `qq-context.test.mjs` |
| `qq-controls.test.mjs` | 移植 | `qq-controls.test.mjs` |
| `qq-crash-matrix.test.mjs` | 直接移植，真杀进程 | `qq-crash-matrix.test.mjs` |
| `qq-display-names.test.mjs` | 移植 | `qq-display-names.test.mjs` |
| `qq-first-run.test.mjs` | 移植：真实控制台，`runtime` 为 own | `qq-first-run.test.mjs` |
| `qq-followup.test.mjs` | 新：追问不用再 @，判定请求带她那次回答的两端、被动回复、她不接话或接口失败时什么都不发、磁盘上没有正文（两种接口） | 没有 |
| `qq-group-reply.test.mjs` | 移植：每回合一次直接请求 | `qq-group-reply.test.mjs` |
| `qq-identity.test.mjs` | 移植：每群一个内存环，代替宿主的每群会话 | `qq-identity.test.mjs` |
| `qq-images.test.mjs` | 新：看图，自己带的和引用的图片、过期的图片、开关关着的群、下载途中 `/stop`（两种接口） | 没有 |
| `qq-interject.test.mjs` | 移植 | `qq-interject.test.mjs` |
| `qq-lifecycle.test.mjs` | 移植；通道启停、配置重载、插件重载这些宿主行没有对应 | `qq-lifecycle.test.mjs` |
| `qq-load.test.mjs` | 宿主加载插件的部分没有对应；改为证明 SDK 能载入、进程里没有宿主模块 | `qq-load.test.mjs` |
| `qq-model-live.test.mjs` | 移植：`clo model refresh` 再 `clo mode live`，不生成宿主配置 | `qq-model-live.test.mjs` |
| `qq-multi-payload.test.mjs` | 改写：一次请求、没有工具，出口最多收到一段完整文字 | `qq-multi-payload.test.mjs` |
| `qq-notice.test.mjs` | 新加（2026-12-14）：没告知的群只回 owner 命令和 `/clo notice`；`/clo notice` 分段被动回复，不经模型；第一次 @ 的回复末尾加一行提示，重启后不重复；告知记录清除后又是没告知 | 没有 |
| `qq-outbound-closed.test.mjs` | 证明这个面不存在：没有宿主和插件入口，没有监听，所有 POST 都是出口的被动回复 | `qq-outbound-closed.test.mjs` |
| `qq-pending-history.test.mjs` | 移植 | `qq-pending-history.test.mjs` |
| `qq-prompt-observation.test.mjs` | 观察，不是闸门：写出模型看到的请求 | `qq-prompt-observation.test.mjs` |
| `qq-prompt-privacy.test.mjs` | 移植；关掉替换提示词的那一组没有对应 | `qq-prompt-privacy.test.mjs` |
| `qq-send-errors.test.mjs` | 直接移植 | `qq-send-errors.test.mjs` |
| `qq-send-rate.test.mjs` | 直接移植，等真实时钟约一分钟 | `qq-send-rate.test.mjs` |
| `qq-settlement.test.mjs` | 移植，加上必答回合按一次调用预留 | `qq-settlement.test.mjs` |
| `qq-slash-text.test.mjs` | 规则变了：只有列出的 owner 命令算命令 | `qq-slash-text.test.mjs` |
| `qq-unsettled-clear.test.mjs` | 直接移植 | `qq-unsettled-clear.test.mjs` |
| `tool-list.test.mjs` | 证明请求里没有 `tools` 字段，调工具的回答按失败算 | `tool-list.test.mjs` |
| `provider-anthropic.test.mjs` | 新增：直连 Anthropic，旁边一套 OpenRouter 作对照。按 token 结算、价格标记、拒答、403、429 和 529 的连败、花费上限和余额的形状（没确认）、启动时的硬上限检查、不对账 | 没有 |
| `provider-anthropic-models.test.mjs` | 新增（2026-12-15）：直连 Anthropic 用 Opus 5.5、Haiku 5.5 以外的型号（Fable 5.2 加 Sonnet 5.5，Sonnet 5 加 Fable 5.1）。判定关思考的方式（`between_tools`，或不带 `thinking`、effort low、`max_tokens` 2000）、回合不带 `thinking`；模拟接口对不合规的思考类型回 400 | 没有 |
| `smoke.test.mjs` | 新增：一次 @、一次请求、结算、停机、不监听 | 没有 |
| `search-stack.test.mjs` | 新增：搜索打开时（两种对话接口）可洛进程照常启动和回复，用搜索 Key 在搜索地址读 Key；判定说不搜时不搜 | 没有 |
| `search.test.mjs` | 新增：真实 @ 的搜索（成功带来源名、没有网址；未准入的群不搜；超时和没有来源如实说；本地拒绝什么都不发；判定失败照常回答；网页文字不能触发任何动作；对话在 Anthropic、搜索在 OpenRouter）。都是 mock，不说明真实 Sonar 的行为 | 没有 |
| `search-perplexity.test.mjs` | 新增：第二个搜索接口 `perplexity-search`（只有 mock，这个测试里可洛进程不连真实接口）。2026-12-05 起它在 live 里搜索：用 `clo start` 自己的入口，mock 收到一次请求体逐字节正确的 `POST /search`，摘录进了主回合，来源行经出口发出，记录按 $0.005 结算；对话接口是 Anthropic 时也一样。Key 和声明对不上、或没有声明时不搜索：mock 收不到任何请求，@ 照常回答，暂停记在这个接口的硬上限下面。另有一个只在测试模式生效的入口把“规则已记录”注入成 false，在真实进程里演示 `search_rules` 的拒绝（mock 收不到请求，@ 照常回答，暂停记成 `search_rules`），同一个问题在 Sonar 上会搜索，作对照。来源标记：回复带标记时发出来源行、标记不到 QQ；不带标记时没有来源行；搜索失败时模型写了标记也只删掉，不加来源行；Sonar 对照照旧加来源行 | 没有 |
| `qq-tone.test.mjs` | 新增（2026-12-25）：风趣的群在缓存的系统块之后多一段语气文字，稳重的群没有，两个群的缓存块逐字节相同；危险消息（短表命中，或判定模型说危险）不带；她写的表格、标签、分隔线到 QQ 是纯文字，代码不变 | 没有 |
| `search-site-names.test.mjs` | 新增（2026-12-25）：搜索回答里用网址称呼某个网站时，内联搜索换成网站名称，Sonar 照旧由出口去掉 | 没有 |
| `search-inline.test.mjs` | 新增：第三个搜索接口 `anthropic-web-search`（Claude 内联搜索，只有 mock Anthropic，这个测试里可洛进程不连真实接口）。live 下真实 @ 的主回合带 `web_search`（`max_uses` 2），不买搜索判定，不交搜索 Key；回复按引用到的站名加来源行；用到的一次结算，没用到的预留退回；关了搜索的群不带工具。模型用的搜索词像网址时：回复照常发出，事后告警并暂停搜索，下一个 @ 不带工具 | 没有 |

删除前的 `tests/e2e/` 里有、这里没有对应文件的两个：`host-log-dir.test.mjs`（只检查 OpenClaw 宿主的文件日志放在 `.runtime/logs/host`、不写 `/tmp/openclaw`；own 运行时不启动宿主，没有这个日志）；`q5-probe.test.mjs`（own 模式在 `tests/unit/q5-probe.test.mjs` 里，不启动进程）。

只在宿主上有意义、移植时去掉的检查：宿主提示文字、宿主文件日志、宿主看门狗、`openclaw.json`、通道和插件重载、插件加载。只测宿主的单元测试（`host-notices`、`host-output-filter`、`render-validate`、`qq-hooks`、`index-start-account`、`dispatch-turn`、`gate-openclaw-provider`）、`render` 的 `openclaw.json` 部分、`doctor` 的宿主检查和探测的 Gateway 阶段，都随宿主删除了。

## 已知问题

- 整合时发现 `src/bot/main.mjs` 构造闸门和出口、`src/bot/services.mjs` 构造账本时没有传 `runtime: 'own'`，进程里这三样按当时默认的 OpenClaw 规则跑。已经改了（现在那几个构造函数只剩这一种规则），`tests/unit/bot-main.test.mjs` 在 bot 进程里检查 Key 限额暂停、预留大小、`/stop` 中止回合、她的回复进下一轮上下文。只离线测过。
- e2e-own 全量只以并发 4 跑过，没有串行跑过。
- Q5 只有一次样本，一次冷回合、一次热回合。思考 token（51、155）、回答长度、缓存命中和对账延迟都只有这一个点；判定调用、拒答、429、1 小时缓存和中止请求的计费都没有真实数据。
- 回合程序的一次连接重试单独预留（2026-12-14 起照用户原来的决定做）：重试前先查模式、`qq.enabled` 和暂停（`src/bot/services.mjs` 的 `retryAllowed`），再由 gate 在同一个事务里为这次调用再预留一份最坏数（`reserveRetryHold`，行的 `category` 是 `reply_retry`），和第一份走同样的层级、预算和暂停检查；预留不下就不重试，回合按第一份预留不下时那样结束。回合结束时第一份（确认没发出去）释放，重试那一份按重试的用量结算。搜索的重试一样（`ledger.claimSearchRetry`，`search_retry`，次数不再加）。两种接口、两种搜索接口上都一样，只做了离线测试，见 [DECISIONS.md](../DECISIONS.md) 的“用户定的（2026-12-14，剩下的待定事项）”。探测里不重试。
