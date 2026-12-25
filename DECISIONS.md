# 决策记录

本文记录决定和理由，以及平台实测得到的事实。文中的“已批准的计划”是项目开始时批准的计划，它和调研记录都不在这个仓库里。需要用到的规则，本文和 `docs/group-chat-design.md` 已经写明。

“用户”指这个项目的作者和部署者。你自己部署时，涉及协议和告知的决定要自己做。

`CLAUDE.md` 是当前的任务书，已从最初的微信任务书改写为 QQ 版。事实描述不一致时，以代码和本文为准。

## 已定（2026-11-02，用户确认）

| 项目 | 决定 |
|---|---|
| 平台 | 只做 QQ 官方机器人，不打补丁、不扫码 |
| 目标群 | QQ 群，群主要愿意打开权限。创建者是管理员的路径未证实，Q0a 先测 |
| 机器人账号 | 单独的 QQ 号。换号不保证隔离风险 |
| 使用者所在地 | 部署者负责确认本人、本机和群友都在模型服务方支持的地区内。项目不核验 |
| 主模型 | Opus Latest，由选择器 `opus-latest` 解析并固定，可用配置文件和命令修改 |
| 判定模型 | `anthropic/claude-haiku-5.5`，`effort:none`，可修改 |
| 预算 | 本地 $2.5/天（上海日）。Key 限额见下面“用户定的” |
| 媒体 | 首版只处理文字。用户 2026-12-22 加了看图（每群开关，默认关），见“用户定的（2026-12-22，看图）”；语音、视频、文件和图片生成仍然不做 |
| 政治话题 | 按内容范围第 1 条，群聊私聊相同；接受 §7.2“能直说不同意见”、§7.3“清楚作答”、§7.4“不隐瞒信息”在这些话题上收窄 |
| 本地词表 | 自有短表，不含政治词；政治内容只靠模型判断，不保证抓全 |
| 不做的事 | 不用代理、不做规避、不改写内容绕过审核、不用 NapCat 等非官方协议 |

## 已定（2026-11-03，用户确认）

| 项目 | 决定 |
|---|---|
| D3 协议 §4.2 | 由每个部署者自己决定，用 `clo ack d3` 记录。程序不替你判断。项目没有核实模型的资质或备案情况，所以项目文档和可洛都不对外声称“已备案”“已具备资质”。向平台提供模型信息和报告变更，也由部署者负责 |
| 内容管控 | 尽可能屏蔽不适宜内容。沿用已批准的内容策略，平台判定仍是最终结果 |
| 平台未确认的条文 | §6.3、过滤机制是否足够、40034006 的范围，含义都没有得到平台确认，按未知处理 |
| `clawhub.ai` | 接受 Gateway 启动时尝试连接它，并写进告知内容。离线测试里只看到 DNS 查询，真实连接发送什么尚未观察 |
| 模型拒答（F13） | 保留：单次拒答、`/stop`、超时不暂停付费，连续失败才暂停。这比最初任务书的“结算不明时暂停”宽松，是确认过的取舍。这里的连续失败现在只指主模型，判定模型见下面的“判定熔断”。中止前已经发出一段、又没有用量数字的回合例外，要暂停，见“用户定的（2026-11-06）” |
| 断线消息 | 按断线期间的消息丢失、无法取回处理。依据：两次样本、没有读取历史的公开接口。官方文档写 Resume 会补发，这一矛盾没有得到平台确认 |

## 修复时定的行为（2026-11-05，开发时定的，用户还没有逐条确认）

除非另有说明，都只用模拟环境验证过，真实 QQ 和真实模型没有测。细节和没解决的部分见 `DEPLOYMENT.md` 的“进真实群前要修”。

| 项目 | 现在的行为 |
|---|---|
| 判定熔断 | 判定模型连续 3 次超时或出错，只停判定，不暂停付费。熔断期间点名和插话都静默（`skipped:decision_paused`），**真实 @ 和回复可洛照常**。10 分钟后放行一次试探，成功就恢复。带危险词的消息也能过，名额单独算，用完就静默。限额错误不算熔断，仍然暂停全部付费 |
| 同一窗口多人点名 | 4 秒窗口里**最多判 3 条**：每人最后一条，超过 3 人时留最新的。其他消息合并，不单独回答。之前只判最后一条，别人的问题可能丢 |
| 回合里看不到什么 | 看不到别的消息里还在等自己回合的真实 @、回复可洛和点名，以及已合并进这类消息的话，结束后才算上下文。普通聊天和这个人自己更早说的话看得到：宁可前一条可能被答两次，也不让回复危险消息或“上面那个怎么修”时看不到前面的话。所以带名字的“算了”拦不住前一条的回答 |
| 余额用完（`openrouter_credits`） | 读 Key 看不出余额，所以**满 1 小时才重试**，也可以充值后用 `clo budget clear-pause`。失败的重试花不花钱没有观察过。之前读到干净的 Key 就解除，没钱时会反复恢复 |
| 余额探测 24 小时 | 余额暂停解除后 24 小时内，主模型连续失败仍按没钱算。24 小时是开发时选的值，不是规格，可以改 |
| 危险信号和告知 | 改告知，不改代码。路线留下的痕迹账目要用（`crisis_group` 计数、`ordinary` 或 `name` 事件上的 `addressed` 预留行、`turn_end` 的 `tier`），不留就算不准账。新草稿在 `persona/group-notice.zh.md` |
| 危险上限用完之后 | `crisis=true` 不再单独决定回复。超过上限后按模型答的 `skip_class` 和 `action` 走，被标记的话题不回复。判定提示词这一行因此和已批准计划的原文不同 |
| `/stop` 之前排队的消息 | owner 发 `/stop` 后，排在它之前、还没开始的消息**不回复，连真实 @ 也一样**（`skipped:owner_stop`），不花钱。带危险词的除外。之后发的照常回答。依据：宿主本来就会拒绝这些回合，放行只会多发一条失败句。和 `CLAUDE.md` §5.2 “被问时尽量回答，硬限制优先”不冲突 |
| `qq.enabled` 关掉 | 排队的工作和出口都按群被移除处理，正在跑的回合的回复也发不出去 |

## 用户定的（2026-11-05，文件级审查之后）

用户确认（2026-11-05）：下面几条决定记下时还没有实现。2026-11-06 的第一批修复实现了这四条。**它们都只在模拟环境验证过**（假对象，或真实 Gateway 加 mock QQ 和 mock 模型），真实 QQ 和真实模型没有测。

| 项目 | 决定 | 现状 |
|---|---|---|
| 危险消息的 @ 超过每人每小时上限 | 走危险路线，只买一次判定，模型判定确实危险才回复。不直接回复，否则玩笑话也会占名额。要同步改设计里 G11 那一行 | 已实现，设计已改。没有危险路线的名额时不买判定，记 `skipped:sender_rate` 并告警 `crisis_refused` |
| 不是命令的斜杠文本 | 只有首词长得像命令名才算命令，其他当普通文字，owner 发的也一样。和已批准计划里“未授权斜杠文本绝不传下去”不同。动手前要先测宿主怎么解析这种文本 | 已实现，动手前测过宿主（真实 Gateway，mock QQ，mock 模型），结果在设计第 5.4 节。owner 发的只测了一部分 |
| `keyDailyLimitUsd` | 示例配置用 $1.60，由部署者按自己在 OpenRouter 上设的限额改。实际限额和配置不符时，`clo mode live` 拒绝，读 Key 时告警。这个限额低于本地预算 $2.5 不算错误，只是每天实际花费先碰到它。限额按每天重置处理 | 已实现：`clo mode live` 报 `key_limit`，读 Key 时告警 `key_limit_mismatch`，都按微美元精确比较。告警不暂停付费 |
| `localNumbers` | 拒绝非空值，因为接进危险回复会改变对危险中的人说的话。要同步改计划和设计里的写法 | 已实现，设计已改。配置校验和进 live 的检查都拒绝。`numbersVerifiedOn` 还留在模板里，没有代码读它 |

## 用户定的（2026-11-06）

用户确认（2026-11-06）：下面两条按开发时的建议做。都已实现，**只在模拟环境验证过**（假对象，或真实 Gateway 加 mock QQ 和 mock 模型），真实 QQ 和真实模型没有测。上面 2026-11-05 的决定仍然有效：超过上限的危险消息不经模型判定就不直接回复；固定句不改，也不加新的。（固定句这一条 2026-12-22 由用户改了：加了额度用完的两句，见“用户定的（2026-12-22，额度用完时的专门回复）”。）

| 项目 | 决定 | 现状 |
|---|---|---|
| `/stop` 中止正在跑的危险回合 | 这个回合还什么都没发出去时，发一次固定的失败句（`modelFailed`），并告警。只有这一种情况不受失败句每群每钟点的上限限制，也不占名额，其他情况都不例外。已经发出一段时不发失败句，照样告警。排队的危险消息本来就是这样，这条让正在跑的回合一致。普通回合 `/stop` 后照旧静默 | 已实现。告警 `crisis_refused`，原因 `owner_stop`，带 `state`：`line_sent` 是失败句发出去了，`line_refused` 是没发出去。失败句仍受暂停、被动窗口和发送速率约束：每群每分钟的发送满了时，在被动窗口内等一次空位再发，还是不行就不发，告警照样有 |
| 回合以 `aborted` 结束，至少一段真的发出去了，却没有用量数字 | 按 `CLAUDE.md` §8.2“回复发出却没有用量数字”处理，按 `usage_missing` 暂停付费，按现有规则解除，不为解除另写代码。什么都没发出去的中止回合照旧：单独一次 `/stop` 不暂停 | 已实现 |

## 第一批修复时选的数值和行为（2026-11-06，开发时定的，用户还没有确认）

都只在模拟环境验证过。数值可以改。

| 项目 | 现在的值或行为 | 说明 |
|---|---|---|
| 危险 @ 的额外位置（`window.js` 的 `urgentExtra`） | 每群 3 个 | 队列满时带危险词的真实 @ 还能进。不插队 |
| 每人的危险名额（`urgentPerSender`） | 每人 2 个 | 超过后这个人的危险行按普通聊天排队，不再占紧急位置，也不让窗口提前 |
| 普通消息的判定上限 | 每群每小时和每天上限的 5/6，向上取整（60 变 50，300 变 250） | 给点名留位置。点名用全部，危险路线计入总数但不受这两个上限限制 |
| 断线告警（`DOWN_ALERT_AFTER_MS`） | 10 分钟，`connection_down` | 计划没有给数字。启动时心跳间隔超过 5 分钟就重新计时，这样 Gateway 关着的时间不算断线 |
| 上下文单行上限 | `max(contextMaxTokens 的一半, 256)` token | 超过就截短并标出，只影响 `history()` 给模型的文字 |
| 回合中止的宽限 | 5 秒 | 到期后中止回合，再等 5 秒看它有没有结束 |
| 可选回合的最短剩余时间 | 15 秒 | 插话离期限不到 15 秒就不开始 |
| 等发送空位时查 `/stop` | 每 250 毫秒 | |
| `retention.reservationDays` | 必须大于 30 | 对账基线和预算记录要活得比 30 天的重置长 |
| 带危险词的文字 | 永远不算命令，即使前面有像命令的词 | 只按斜杠规则的话，这种话会被静默丢掉。宿主对 `/think high …` 仍不调模型，这个人收到失败句，并有 `model_failed` 告警 |
| `crisis_refused` 的范围 | 除了被拒绝，判定失败、模型说危险但名额已用完、折叠的点名行因内容规则没有回复（`reply_dropped`）也会告警。正在跑的危险回合没有把回复发完时也告警：`/stop`（`owner_stop`）、看门狗中止（`aborted`）、暂停（`paused`）、过了被动窗口（`deadline`）、出口拒绝（`exit_refused`）；批准之后预算不够（`budget`）或付费暂停（`paid_paused`）也告警。停机时丢掉的危险回合，包括正在跑的，告警 `crisis_dropped_on_stop` | 比决定的范围宽 |
| 模型判定的危险 | 模型说 `crisis=true` 的消息，即使不在危险词表上，之后各路线也按危险处理 | 不然超过上限后模型判定危险的这一条会被当成普通回合 |
| 命令的形状 | 包括 `@…` 和 `:…` 结尾，所以 `/new@bot`、`/think:high` 仍被忽略 | 宿主其实会把它们交给模型 |
| 迟到的用量 | 已关闭但还欠用量的回合，只认它关闭之前开始的那次运行的用量。关闭之后才开始的运行（事件时间减 `durationMs` 不早于关闭时间）算给正在跑的回合，没有就算给最近关闭的回合。`durationMs` 缺失或无效时照旧算给欠用量的回合 | 宿主卡住回合的恢复会强制清掉旧运行，下一回合可能立刻开始，之前它的用量会被算到旧回合上。这条路径是读宿主源码得出的，没有在真实运行中观察到 |
| 折叠的点名行 | 后面那条的回合什么都没说时，点名行自己判定一次。发送结果不确定、回复只发出一部分、内容规则拒绝，都不再判定 | 不重发和内容命中不重试的规则优先。所以一条危险的点名行在内容规则拒绝的路径上可能没有回复，只有告警 |
| 配置和模型锁不符 | 检查提前到写 `config.json` 之前（`assertApplicable`） | `clo apply` 照样查。dry-run 先写配置，同样的拒绝显示在“已经进入 dry-run”之后 |
| 30 天对账基线重置 | 还要等预留、未结算的行结束，并且上报延迟内没有刚结算的真实费用 | 否则迟到的扣费会变成假差额 |

第一次提交之前要做的（用户确认，2026-11-05）：

| 项目 | 决定 |
|---|---|
| 接口 | 现在只改名：`CLO_CHAT_API_KEY`、`CLO_SEARCH_API_KEY`。启动时把前者映射成宿主要的 `OPENROUTER_API_KEY`。文档和 `.env.example` 写明目前只适用于 OpenRouter，其他 OpenAI 兼容接口未来可加。通用接口没有账户侧限额，只剩本地估算管钱，算独立功能 |
| 项目定位 | 介绍和文档都写 QQ 机器人。微信只留“未来可能加入，架构上作预留” |
| `CLAUDE.md` 第 7.4 节和 `persona/SOUL.md` | “默认适合微信真实聊天”两处都改成 QQ 聊天，并更新校验基线。这是用户明确同意的例外，第 7.1–7.5 节其他内容不动 |
| `CLAUDE.md` 第 7.1 节 | 删掉社区二创的来源说明和链接，换成一句“原创适配”，并更新校验基线。这是用户明确同意的第二个例外，`persona/` 不受影响 |
| 公开 | 仓库按公开处理。提交前做隐私审计，调研记录、部署日志这类内容移出仓库 |
| 不改的 | `doctor` 拒绝微信插件的检查保留，防止同一账号出现第二个消费者。目录名 `clo-wechat` 等 Gateway 停下时再改 |
| 顺序 | 合并重复回答的修复并重测，然后改名、整理文档、加 `.gitattributes`、第一次提交，最后才开第一批修复 |

## 接入和部署方式（2026-11-06，用户确认）

| 项目 | 决定 | 理由 |
|---|---|---|
| 事件接入 | 继续用 WebSocket，不做 Webhook | 只需要出站网络，不用入站端口、域名和 HTTPS。Webhook 的好处主要是 Serverless 和多副本，这里每个 AppID 只有一个实例，用不上。换了还会失去 4914、4915、连接健康判断和 READY 的身份确认 |
| 远程部署 | 小 VPS 跑同一套代码 | 改动最小，gate、出口和账本的行为不变。要先做跨平台，并在目标环境重新做真实 QQ 验收 |
| Cloudflare Workers | 暂不做 | 跑不了 OpenClaw（常驻进程、依赖体积、`node:sqlite`、子进程），等于重写运行层，还必须走 Webhook。Workers 的容器方案要付费，不比 VPS 省 |

什么时候重新考虑：平台明确要下线 WebSocket，或者确实需要 Serverless。

没有确认的：
- Webhook 对所有机器人是否开放。看到一处官方文档改动说还在灰度，可能已过时，也没有实测。
- WebSocket 是否会下线。只看到第三方项目的说法，没有找到官方公告。
- 真要做 Webhook，不能直接把 SDK 自带的接收层放到公网，要先做安全审查，并自己处理回调验证、时间戳和监听地址。这些都没有实现，也没有测过。
- VPS 的内存只在 Windows 的离线测试里量过（见下一节和 `DEPLOYMENT.md` 的“内存”），Linux 上没有量过。服务器所在地区、QQ 的 IP 白名单要由部署者在部署时确认。不能靠选节点或代理绕过模型服务方的地区限制。

## 先调 OpenClaw（2026-11-06，用户定的）

用户选择先调 OpenClaw 的内存设置，暂不换掉 OpenClaw。

| 项目 | 决定 | 现状 |
|---|---|---|
| Node 编译缓存 | Gateway 不用。设 `NODE_DISABLE_COMPILE_CACHE=1`，不再设 `NODE_COMPILE_CACHE` | 已实现。宿主不再重新拉起自己，`clo start` 记下的 PID 就是 Gateway。启动慢约 0.5–1 秒 |
| 新生代大小 | Gateway 加 Node 参数 `--max-semi-space-size=8`。`NODE_OPTIONS` 不传给子进程，所以写在启动参数里 | 已实现 |

数字只在离线测试里量过：空闲约 750–850 MB，一个回合后约 1.2–1.4 GB，见 `DEPLOYMENT.md` 的“内存”。真实 QQ 和真实模型下没有量过。

**没定：** 长期要不要去掉 OpenClaw。内存几乎都花在宿主上，去掉 clo 插件只少约 50 MB，再要明显变小只能换掉宿主。换掉要做多少事、值不值，没有评估。

## 去掉 OpenClaw，改用自己的运行时（2026-11-06，用户定的）

用户同意规划里的全部推荐答案（“全按建议”）。这取代了上一节“长期要不要去掉 OpenClaw”这一条。下面都还没有实现，也没有在真实 QQ 上验证。

| 项目 | 决定 |
|---|---|
| 方向 | 去掉 OpenClaw，改成项目自己的小运行时：官方 QQ SDK、gate、发送出口、账本、内容策略照旧，主回复直接调 OpenRouter |
| 过渡 | 两套运行时并存，配置 `runtime` 取 `openclaw` 或 `own`，切换前默认 `openclaw`。两套共用一把启动锁和 PID 记录，同一个 AppID 只有一个消费者。新运行时在测试群重做真实验收 Q3 到 Q7 之后才切换，切换后再删 OpenClaw 相关的代码和依赖。回退：改回 `openclaw` 再重启 |
| 可洛自己的回复 | 只放在内存上下文里，和群消息用同一个有界环（40 条、24 小时、token 上限），重启后丢失，`/new`、`/reset` 清空，闲置 120 分钟清空 |
| 付费调用的重试 | 不重试。只有确认没发出去的连接错误（连接超时、连接被拒、DNS 失败）在期限内重试一次，并单独预留 |
| 必答回合返回空或 NO_REPLY | 发失败句，不重试。必答回合的预留从 2 倍降到 1 倍 callWorst，可缓存部分按缓存写入价计 |
| 流式 | 第一版不用流式。付费探测显示中止的请求仍被计费时再考虑 |
| 提示缓存 | 只在系统提示末尾放一个 5 分钟的 ephemeral 标记，用户消息不放。由付费探测确认实际读到缓存 |
| OpenRouter 路由 | 上游不锁定，和现在一样；加 `provider.require_parameters:true`；不发归属请求头，也不发 user 字段。是否只走 Anthropic 以后另定 |
| 回复被截断（length） | 保持现状：发出已有部分，记 length |
| 拒答和审核 403 | F13 不变。402 和 Key 限额（limit_source）立即按余额或 Key 限额暂停，不计入连败 |
| `/stop` 和同一秒的消息 | 保持现状：同一秒不算更新，跳过，带危险词的除外。改由 gate 明确实现 |
| 不是命令的斜杠文本 | 只有列出的 owner 命令算命令，其他斜杠文本按普通文字走正常触发 |
| 搜索 | 已定（2026-11-17）：gate 直接调 perplexity/sonar-pro，把结果当作不可信资料交给主回复，引用照样过出口内容策略，只在 own 运行时。细节见下面“用户定的（2026-11-17，搜索）”。原来写的是“启用搜索时再定”加这条倾向 |
| acorn | 作为测试用的固定版本 devDependency 加入，锁文件带校验值，单出口的静态检查要用它 |
| Linux 和 VPS | 以后单独做，在 Windows 切换之后。新运行时本身不依赖 PowerShell |
| 真实验收的花费 | Q3、Q4 $0；Q5 付费探测上限约 $0.10，按下面“用户定的（2026-11-06，Q5 和费用）”的两回合计划跑，计划最坏 $0.094144（2026-12-09 改 `persona/AGENTS.md` 的能力一段之后是 $0.095486，仍在 $0.10 以内；2026-12-25 加“玩笑”和“格式”两段之后是 $0.103752，上限用户同意改成 $0.12），开始前另外确认金额（2026-11-07 按 $0.10 跑过一次，实际 $0.0338）；Q6、Q7 测试群上限约 $0.40。只用现有测试群 |
| `CLAUDE.md` 里提到宿主的规则 | 在切换时改写（§2、§3、§5.4、§6、§8.2、§11），保留每条的本意：一个消费者、一个出口、每次模型调用前检查内容范围标记、这一版不带工具、Key 日限额是硬上限。§7.1 到 §7.5 不动 |
| 告知草稿里的 clawhub.ai 和会话库 | 真实运行确认没有这些外联和落盘之后才从草稿里去掉，告知由用户本人做（D5） |
| 换 Claude API | 现在不做接口抽象，`openrouterChat.js` 是将来唯一要改的地方。（已被下面“用户定的（2026-11-07，Provider）”的共用接口层取代，这一行留作历史） |

## 自己的运行时里和上一节不一致的地方（开发时定的，用户还没有确认）

只用离线测试验证过（mock OpenRouter）。用户不同意的话，按上一节改代码。

| 项目 | 现在的值或行为 | 说明 |
|---|---|---|
| 连接重试的预留 | **2026-12-14 起照上一节用户定的“并单独预留”做**（“用户定的（2026-12-14，剩下的待定事项）”C）：重试前照旧先查模式是 live、`qq.enabled`、全局、分群、终止和付费暂停（`src/bot/services.mjs` 的 `retryAllowed`），然后 gate 在同一个事务里为这次调用再预留一份最坏数（`reserveRetryHold`，`category` 是 `reply_retry`），和第一份走同样的暂停、层级和预算检查；预留不下或读不出来就不重试，回合按第一份预留不下时那样结束（`skipped:budget`、`skipped:paid_paused` 或 `paused:paused`，必答回合发失败句，危险时告警） | 原来这一行是开发时的选择：“重试不另外预留，用的是这个回合原来的那一份预留”，理由是第一次请求没发出去时原来那一份够一次调用的最坏数；它和用户定的不一致，留作历史，不再照做。结算：只有第一次请求确认没发出去（连接被拒、连接超时、DNS 失败）才重试，这和没开始的回合释放预留用的是同一个依据，所以回合结束时第一份释放，重试那一份按重试自己的用量结算；重试在路上时两份都按预留额算；可洛进程在重试那一份预留之后、回合结束之前被杀的话，重启时两份都记成未结算（`crash_unknown`），比实际可能发出的一次多算一份，偏保守。只做了离线测试 |

## 用户定的（2026-11-06，Q5 和费用）

新运行时的 Q5 按原来的计划最坏要 $0.9844，比上面约 $0.10 的上限大，跑不了。用户定了下面几条。探测的改动写好时只用离线测试验证过（mock OpenRouter，不发真实请求）。付费的那一次由用户确认金额 $0.10 后，于 2026-11-07 在真实 OpenRouter 上跑过一次，不接 QQ，结果见“平台实测得到的事实”里的“own 的 Q5 真实探测”。这不是 own 在 QQ 上的验收。

| 项目 | 决定 |
|---|---|
| Q5 的形状 | own 的探测只跑两个回合，不做判定调用，也不做直连主模型的调用。第 2 回合按条件发：发之前用它准确的请求体算出界限，加上已经计入的花费会超过 `--max-usd` 时记 `skipped_cap`，不发 |
| 探测的 `max_tokens` | 1200，只在探测里用。正式配置的 `claudeModel.maxTokens` 仍是 3000，`contextTokens` 仍是 24000 |
| 价格界限 | 锁定价加 10%：输入 $5.5、输出 $22（每百万 token）。输入按 max(输入 $4, 缓存写入 $5) × 1.1 算。目录价高于它就拒绝运行 |
| `provider.max_price` | 正式运行和探测都**不加**，保持默认路由。用户以后可能在冷启动时考虑 Fast Mode，见 [docs/cost-options.md](docs/cost-options.md) |
| 探测的 Key | 专用的 `CLO_TEST_API_KEY`，单独建，日限额不高于这次探测的上限。own 模式的探测没有它就拒绝运行；openclaw 模式仍读 `CLO_CHAT_API_KEY`。机器人不用它 |
| 正式运行的省钱改动 | 这一轮不做，只把办法记下来，见 [docs/cost-options.md](docs/cost-options.md)，以后逐项再定 |

计划打印的数字：0 次直连调用，2 个回合，最多 2 次模型调用。第 1 回合的界限是 (11817 字节的消息 + 500) × $5.5/M + 1200 × $22/M = $0.094144，这也是运行前的最坏数。工具把它打印成向上取整的 $0.0942，并写出 94144 微美元；`--max-usd` 低于 94144 微美元就拒绝，所以 $0.0941 会被拒绝。这些是2026-12-09 改 `persona/AGENTS.md` 的能力一段之前打印的数；改后第 1 回合的界限是 (12061 字节的消息 + 500) × $5.5/M + 1200 × $22/M = $0.095486，打印成 $0.0955，低于 95486 微美元就拒绝，仍在约 $0.10 的上限以内。2026-12-25 加“玩笑”和“格式”两段之后，第 1 回合的界限是 (13564 字节的消息 + 500) × $5.5/M + 1200 × $22/M = $0.103752，打印成 $0.1038，低于 103752 微美元就拒绝；上限用户同意改成 $0.12。第 2 回合的界限运行时才算，见下一节。

去掉判定调用和直连调用的理由：它们量的东西输入都被哈希锁定，或者自上次实测以来没有变过，第 1 回合本身就是一次带完整系统提示词的直连调用。考虑过、没有采用的：

- `max_tokens` 300–600：不高于 OpenRouter 文档写的思考预算下限 1024，请求很可能被拒。
- 按原来的 $8/$30 上限算：光第 1 回合就是 12317 × $8 + 1200 × $30 ≈ $0.1345，超过 $0.10。
- 两个静态界限的回合（`max_tokens` 1200）：第 2 回合的字节界限要算上第 1 回合的回答。回答按空算，按锁定价（输入按缓存写入价 $5、输出 $20）合计约 $0.1717，按 $5.5/$22 约 $0.1888；第 2 回合单独按 $5.5/$22 约 $0.0947，回答越长越多。以前这里写的两个数用这些算式对不上，已去掉。
- 按估算 token 数定界限：估算和真实 token 的比例只有两个样本，证明不了。
- 留一次判定调用：$0.094144 + $0.007438 = $0.101582，超过 $0.10。
- 留三次直连主模型调用：最坏合计 $0.4094。

## 开发时定的，用户还没有确认（2026-11-06，Q5 探测）

都在 `src/tools/q5-probe.mjs` 里，只用离线测试验证过。数值可以改。

| 项目 | 现在的值或行为 | 说明 |
|---|---|---|
| 第 2 回合的余量 | B2 = min(字节界限, (ceil(1.05 × P1) + 第 2 回合用户消息的字节数 + 64) × $5.5/M + 1200 × $22/M)。P1 是第 1 回合报告的 prompt token，缓存读加缓存写更多时取后者 | 两回合的系统文字逐字节相同，所以从 P1 出发。1.05 和 64 是给分词差异和换了服务方留的余量，不是从数据推出来的。B2 靠的是 OpenRouter 报告的用量，也靠第 2 回合的单价不高于上限、输入不超过这个估计；这两条在第 2 回合发之前都查不了 |
| 1 小时缓存写入不按 own 的上限查 | 目录里的 `input_cache_write_1h`（$8）高于 own 的 $5.5，不因此拒绝；但它仍按一般的主模型上限 $8 查，高于 $8 就拒绝 | 发送前的检查拒绝任何带 `ttl` 的请求，所以这个价格收不到。测试把 `ttl` 那项检查关掉，确认这时按 $5.5 拒绝。探测以后要是用 `ttl`，这个例外就要去掉 |
| 第 1 回合之后的停止检查 | `completion_tokens` 超过 1200（`completion_above_bound`）；`prompt_tokens` 超过消息字节数 + 500（`prompt_above_bound`）；报告的费用高于 token 数乘锁定价加 10%（输入 $4.4、输出 $22、缓存读 $0.22、缓存写 $5.5，每百万 token）再加 1000 微美元的容差（`price_above_bound`）；报告了费用却缺 `prompt_tokens` 或 `completion_tokens`，前面几项查不了（`usage_tokens_missing`）。任一项成立就停，不发第 2 回合。另外，第 1 回合发之前按实际请求体再算一次界限，高于打印的就不发（`bound_above_plan`） | 不加 `max_price` 时，意外路由到 2 倍价格的端点主要靠 `price_above_bound` 拦。这些都只能在第 1 回合扣费之后查 |
| 探测 `max_tokens` 的下限 | 1200 这个值是用户定的，见上一节，不在这里改。这里只记下限的理由，和一处没统一的数 | OpenRouter 文档写 effort low 的思考预算是 max(min(max_tokens × 0.2, 128000), 1024)，`max_tokens` 要严格大于它，所以不能是 1024 或更低。按 $5.5/$22，`max_tokens` 高于 (120000 − 14064 × 5.5) / 22 ≈ 1938 时，光第 1 回合的界限就超过 $0.12；人设变长，这个数会变小（2026-12-25 之前上限是 $0.10，那时是 12561 和约 1405；2026-12-09 改 `persona/AGENTS.md` 的能力一段之前是 12317 和约 1466；以前写的“约 1300”是只算了 1200、1300、1500 三个值得出的）。2026-11-07 的真实探测里，effort low 加 `max_tokens` 1200 的请求被接受过一次，思考 51 和 155 token；只有这一次。项目里判定模型的思考下限另写了 2000（`models.js`），两个数没有统一，怎么统一还没有定 |
| 第 1 回合的保证写成有条件的 | 打印的计划写：第 1 回合不超过 $0.0942（94144 微美元，向上取整；2026-12-09 改 `persona/AGENTS.md` 的能力一段之后是 $0.0955，95486 微美元），前提是输出不超过 1200、输入不超过消息字节数 + 500、实际单价不高于上限 | 计划原文写的是“第 1 回合严格不超过 $0.0941”（$0.0941 是向下取整的数）。这三条在请求发出前都查不了，所以改成有条件的说法。两回合合计不超过 `--max-usd` 的前提是 OpenRouter 报告的用量准确，并且第 2 回合的实际单价不高于上限、输出不超过 1200、输入不超过 B2 估的数。计划原文只写了用量准确这一条。第 2 回合是最后一回合，它之后的检查只能报告。无条件的兜底只有 Key 的日限额，它也只能拒绝还没开始的请求，限额到了时正在跑的那一个可能越过一点 |
| 第 2 回合被跳过时的汇总 | 运行仍算完成（`completed:true`），汇总里另记 `skipped`，结尾打印哪一回合没有量到 | 跳过是计划里的一支，不是失败；但缓存读取没有量到，要看得出来 |
| Key 余额的提示 | own 下 Key 当天剩余低于 `--max-usd` 就提示，openclaw 下仍按最坏数 | own 的最坏数只算第 1 回合，两回合合计可能花到 `--max-usd` |

## 用户定的（2026-11-07，Provider）

用户同意规划里的共用接口层（“按你来”），以及下面几条推荐答案。这取代了“去掉 OpenClaw，改用自己的运行时”一节里“换 Claude API：现在不做接口抽象”那一行，那一行留作历史。表里的“规划 D2”这类编号是这次接口规划里的编号，和下面“待定（决策点 D）”、`CLAUDE.md` 里的 D2、D3、D5 不是一回事。

现状：都写进了代码，离线测试里验证过（mock QQ、mock OpenRouter、mock Anthropic）。**可洛本身接过一次真实 Anthropic：** 2026-12-09 在测试群里，一次样本，三条消息，见“平台实测得到的事实”；真实群没有跑过。Anthropic 的付费探测第 1 套计划跑通过一次（2026-12-03），第 2 套计划跑通过一次（2026-12-04），都是一次样本，都是探测工具直接发请求，见“平台实测得到的事实”。

| 项目 | 决定 |
|---|---|
| 共用接口层 | 做。own 运行时的模型调用经过一层共用的接口，现在有 OpenRouter 和 Anthropic 两种，用 `config.json` 的 `providers` 和 `activeProvider` 选一个。同一时间只用一个：不做自动切换、优先级，也不在失败后换另一个。openclaw 运行时只能用 OpenRouter，请求和行为和以前逐字节相同 |
| 硬上限（规划 D2） | Anthropic 的普通 Key 读不到花费和限额，也没有按 Key 的每日限额。所以用一个专用的、非默认的工作区，设很小的月度花费上限（约 $20），再加上关闭了自动充值的预付费额度。部署者用 `clo ack hard-cap` 声明这两样，声明绑定 `.env` 里那个 Key 的指纹（`clo.db` 里只存它的 HMAC）。每次可洛进程启动和 `clo start` 都重新核对：Key 换了或声明不全，`clo start` 拒绝，进程启动时付费暂停为 `hard_cap_unverified`，只有重新声明才解除。没有声明不能 live。这个上限只靠部署者本人的话，程序读不到；出错的一天最多可能花到这个月度上限 |
| 对账（规划 D3） | Anthropic 上不对账，也不放 Admin Key（它要组织级的高权限凭据，个人账户也没有）。`status` 显示“对账：不可用（本地估算）”，花费只按锁定的价格表在本地算 |
| 未结算记录（规划 D4） | Anthropic 上读不到 Key，“15 分钟、至少读 3 次 Key 都没有差额就按 0 结清”那条用不上。未结算的行一直按预留额计入，直到 owner 在控制台运行 `clo budget accept-unsettled`。确认没有发出去的行照旧释放。这样只会多算，不会少算 |
| 暂停怎么解除（规划 D5） | 读不到 Key 的接口上，`provider_fail` 和 `anthropic_*` 这几种付费暂停由 owner 用 `clo budget clear-pause` 解除。原因还在的话，下一次就立刻再暂停 |
| 怎么调 Anthropic（规划 D7） | 用项目自己的 `fetch`，走和 OpenRouter 共用的那一个发送循环。不用 Anthropic SDK，不加新依赖。SDK 默认会对 429、5xx 和连接错误重试，和“只重试确认没发出去的连接错误”冲突 |
| 换接口算模型变更（规划 D8） | `clo provider use` 算一次模型变更：启用 QQ 时要加 `--qq-platform-notified`，表示部署者本人已向平台报告（协议 §4.2）。它清除每个群的“已告知”和 D3（协议 §4.2）的记录，所以换完要重新告知、重新 `clo ack d3`，live 才会通过（D3 这一半后来改了：换成新组合的记录，没有就要重新记录，见“用户定的（2026-12-15，D3 按接收方组合记录）”）。告知的接收方也变了：直连 Anthropic 时，文字直接发给 Anthropic，不经过 OpenRouter。只有这个命令能换：它在 `clo.db` 里记下换到的接口（`active_provider`），`clo apply` 和 `clo start` 发现 `config.json` 里在用的接口和记下的不一样就拒绝，手改 `activeProvider` 和 `acks.provider` 跳不过这些步骤。没有记录时按生效配置里的接口，生效配置也没有时按 OpenRouter |
| 改写的规则 | `CLAUDE.md` 第 4 节的密钥表和“只适用于 OpenRouter”那一段、第 6 节、第 8.2 节按上面几条改写，两种接口分开写清楚。“Key 日限额是硬上限”在 Anthropic 上换成声明的工作区月度上限。其他 OpenAI 兼容接口仍然不能用。第 7.1 到 7.5 节不动。代码里 live 的 `provider_rules` 一项（`src/clo-plugin/lib/core/providers/registry.js` 的 `LIVE_RULES_RECORDED`）以这几行为依据，和这几行在同一次提交里对 Anthropic 打开 |
| 告知草稿 | `persona/group-notice.zh.md` 里“消息发给谁”那一句改成占位，由部署者按在用的接口填。**改过的草稿要用户本人看过**，告知仍由用户本人做（D5） |
| D6 结算顺序（用户确认） | 用户 2026-11-07 确认按现在的做法：own 运行时走 OpenRouter 时，有上报的费用就按上报的结算，没有上报才按 token 乘锁定价；上报高于算出来的 1.10 倍时记一条告警，不暂停付费。理由和代价见下一节“OpenRouter 在 own 上怎么结算（规划 D6）”那一行 |

## 开发时定的，用户还没有确认（2026-11-07，Provider）

都只在离线测试里验证过。用户不同意的话，按用户的决定改代码。

| 项目 | 现在的值或行为 | 说明 |
|---|---|---|
| OpenRouter 在 own 上怎么结算（规划 D6） | 有上报的费用（`usage.cost`）就按上报的结算，比按 token 乘锁定价算出来的高或低都一样；没有上报时才按 token 乘锁定价。上报高于算出来的 1.10 倍时记一条 `cost_above_computed` 告警，`clo status` 里能看到，它不暂停付费。openclaw 路线不变 | 规划写的是取两者中较大的，做的时候改成按上报的：Key 实际扣的就是上报的数，对账也拿结算数去比 Key 的读数。按较大的结算，多算的那部分会被当成 Key 已经解释过的花费，盖住之后真的扣了的钱，也会让丢了的行按 0 结清。代价是一条贵的路线如果上报得少，本机也跟着少算，这由 Key 的每日限额兜住。这一项和接口层分开做，是为了让接口层在 OpenRouter 上逐字节不变（有固定的请求体样本守着） |
| 判定的 effort（规划 D9） | 判定模型 Haiku 的 `effort` 只接受 `none`，发出去是关闭思考（`thinking: disabled`）加 `output_config.effort: low`。主模型 Opus 拒绝 `none`，只接受 low 到 max | 按资料，Haiku 5.5 在 effort high 及以下可以关闭思考，Opus 5.5 关闭思考会返回 400。不关的话，自适应思考可能把判定的 200 个输出 token 用完。**没有在真实 API 上确认**，等付费探测 |
| Anthropic 的 403（规划 D10） | 403 `permission_error` 立刻付费暂停为 `anthropic_permission`，owner 解除，从不算拒答 | Anthropic 的 403 是地区或权限问题，拒答是 HTTP 200 加 `stop_reason: refusal`。照搬 OpenRouter“没有来源的 403 算审核”的规则，地区封锁会一次次重复。真实的 403 形状没有观察过 |
| 429 和 529（规划 D11） | 计入主模型连续 3 次失败的计数（`provider_fail`），和其他不是限额的错误一样。月度花费上限的 429（`enforced_spend_limit_reached`）算 `anthropic_spend_limit`，不算普通的 429 | 这个机器人的量很小，429 不常见，值得停下来看。那个错误码在响应里的位置没有确认 |
| `clo.db` 第 2 版（规划 D12） | 预算记录（`reservations`）加一列 `provider`，存接口的**类型**（`openrouter` 或 `anthropic`），不存名字；空值算 OpenRouter。从第 1 版升到第 2 版有明确的一步，升级前用 `VACUUM INTO` 把整个库（连 WAL 里的）复制成 `clo.db.v1.bak`。备份在升级后满 `retention.eventDays` 天（默认 14 天）由运行中进程的清理删除，升级中途被杀留下的临时副本一小时后删除。README 的“数据和隐私”列了这两个文件 | 存类型，因为接口名可以随便起，按名字对账会把改了名的 OpenRouter 行漏掉。旧版本的程序拒绝打开第 2 版的库，回退到旧版本要用这份备份，步骤在 README 的“排错” |
| 规划之后审查加的几条 | 读不到 Key 的接口进 live 要过 `provider_rules`；可洛进程和 `clo start` 启动时核对硬上限声明绑定的 Key；Anthropic 探测的静态上限算上美国区的 1.1 倍；`clo provider use` 在判定熔断、有预留或未结算的行时拒绝，有付费暂停时也拒绝（从 OpenRouter 换走时有四种例外，见下一行），换成功后清掉残差、余额探测、连败计数和读 Key 失败的状态；进程按在用接口的类型取 Key；单出口的静态检查扩到 `src/bot` 和 `src/tools`；检查 Anthropic 模型的能力；判定的 effort 只留 `none`；型号只接受 Opus、Sonnet、Haiku 这几条线的具体编号 | 都有离线测试，各带正向对照 |
| 从 OpenRouter 换走时解除的付费暂停 | 从读得到 Key 的接口（现在只有 OpenRouter）换到别的类型时，`clo provider use` 先删掉 `key_read_failed`、`residual`、`openrouter_key_limit`、`provider_fail` 这四种付费暂停，再做换接口的检查；后面的检查拒绝时它们恢复原样。其他付费暂停照样拒绝换。换完打印一行，日志记 `paid_resumed` | 审查的意见原本是“有付费暂停就拒绝换”。这四种只有再读到旧 Key 才会解除，`clo budget clear-pause` 也不管；Key 被作废或账户关了时，照原意见就永远换不走。代价：`residual` 说明 Key 上有本机解释不了的花费，可能是 Key 泄露了，换接口会把它清掉，程序不替部署者去查。README 写了换之前先去 OpenRouter 上看这个 Key 的用量。`status` 里 `residual` 的说明写“没有命令能提前解除”，没有提这个例外 |
| 401 和 404 | 和其他错误一样计入连败，不立刻暂停 | 要不要改成立刻暂停没有定 |
| 价格表 | Anthropic 接口不返回价格。价格是手抄进 `versions.lock.json` 的价格表（来源和核对日期写在里面），`clo model lock --provider anthropic` 从这份表锁定，第一次和涨价时都要 `--confirm-price` | 抄错了，本地估算就跟着错，而 Anthropic 上没有对账能发现 |

## Linux 上跑离线测试（2026-11-16，用户定的）

用户决定：在 Windows 切换之前，先让离线测试能在 Linux x64 上跑，只当作以后做 Linux 的铺垫。具体怎么做（下一节）是开发时定的，用户还没有逐项确认。“去掉 OpenClaw，改用自己的运行时”一节里“Linux 和 VPS：以后单独做，在 Windows 切换之后”那一行不变，Linux 部署仍然没有做，也不支持。

现状：代码里加了不是 Windows 时走的分支，Windows 执行的语句原样留在原处。**改完之后 Windows 上一次都没有跑过**，这里没有 Windows 可以跑。Linux 这边只有离线测试（mock QQ、mock 模型），完整的离线测试只在一个以 root 运行的容器里跑过，另外开发者在同一个容器里换成普通用户手动走过一次 dry-run 流程（见下面“Ubuntu 真实测试前发现的问题”一节）；没有连过真实 QQ、OpenRouter 或 Anthropic。

## Ubuntu 上做真实 QQ 测试（2026-11-16，用户定的）

用户决定：在用户自己的 Ubuntu 26.04 x64 机器上做真实 QQ 测试。这放宽了第 1 节“项目要求 Windows 和 PowerShell”：Linux 上的真实测试允许做，但还没有做，Linux 部署也还不算支持。真实验收要在 Ubuntu 上从 Q3 起重新走，Windows 上的结果不能算 Ubuntu 的。

同一天用户确认了下一节里的四项：

| 项目 | 用户的决定 |
|---|---|
| 怎么停 | 保持只发 SIGKILL，和 Windows 的 `taskkill /T /F` 一致 |
| 子进程的 PATH | 保持只有私有 Node 的 `bin` 目录；真实运行里宿主找不到系统命令时再按需加 |
| 宿主的日志目录在 `.runtime` 之外 | 真实测试之前先查清：锁定版本的宿主能不能把日志放进 `.runtime/`，真实运行时会写什么。能改就改；不能改就写进 README 的“数据保留”并告诉用户。查清之前不做真实测试 |
| 动到的“不能改”的文件 | 认可这个例外 |

同一天用户还定了：Ubuntu 上的真实 QQ 测试两套运行时（`openclaw` 和 `own`）都测。`openclaw` 运行时要先把宿主的文件日志用受支持的配置键 `logging.file` 放进 `.runtime/`，这要改 `render.js` 和渲染的基准文件，是 `docs/provider-contract.md` 第 0 节“不能改”的又一个例外，用户在选“两套都测”时一并接受了。`own` 运行时不启动 OpenClaw，没有 `/tmp/openclaw` 的问题；它在真实 QQ 上一次都没有跑过，Ubuntu 上的验收也就是计划里切换前要做的 own 验收（Q3 到 Q7）。

原定 Q3 之前要做的三项：`versions.lock.json` 加 Linux Node 的条目和校验值，Linux 的安装脚本，宿主日志放进 `.runtime/`。三项都已做，只用离线测试验证过：

- `versions.lock.json` 加了 `nodeLinuxX64`（24.22.2，`node-v24.22.2-linux-x64.tar.xz`），校验值开发时和 nodejs.org 的 `SHASUMS256.txt` 对过，一致；压缩包本身没有下载核对，第一次真的下载是在用户的 Ubuntu 上跑 `setup.sh` 时。
- `scripts/setup.sh` 和 `clo.sh`、`start.sh`、`stop.sh`、`status.sh`、`doctor.sh`、`_env.sh` 已加。
- 宿主的文件日志用 `logging.file` 放进了 `.runtime/logs/host/`，见“开发时定的，用户还没有确认（2026-11-16，Linux）”一节的“宿主的日志目录”。宿主在 Linux 上仍会建 `/tmp/openclaw` 放临时文件，这一点挪不走，写进了 README 的“数据保留”。

2026-11-17 用户确认了“开发时定的，用户还没有确认（2026-11-16，Linux）”一节里当时列出的默认做法，包括：`setup.sh` 装 OpenClaw 要加 `--runtime`，缺锁文件就拒绝，不拒绝以 root 运行；`.env`、数据库、Gateway token 别人能读时 `start` 拒绝，`config.json` 只提醒；程序不改已有的 `.env` 和 `config.json` 的权限。用户同时提出让新建的 `.env` 一开始就是 0600：git 只记可执行位，`.env.example` 带不了 0600，所以改成 `setup.sh` 在 `.env`、`config.json` 不存在时用 umask 077 从模板复制（0600），已有的不动。只在离线测试里验证过（`tests/unit/setup-sh.test.mjs`）。

同一天用户定了期限余量的修法：所有被动窗口和回合期限的检查都留 1 秒（`exit.js` 的 `SEND_MARGIN_MS`），离期限不到 1 秒就不再开始发送，等待也要在期限前 1 秒结束；每一段在真正 POST 之前再查一次窗口，过了就把这一段记成 `aborted`，不发。起因是 `tests/e2e-own/dispatch-stalled.test.mjs` 在用户的 Ubuntu 机器上偶尔失败：检查时还剩几毫秒，失败固定句在窗口之后才发出去。`turn.js` 没改：期限到了才超时的回合仍记 `failed`，它的失败固定句会被这 1 秒挡住。只在离线测试里验证过（`tests/unit/qq-passive.test.mjs` 里 1 秒边界两侧各一个、POST 之前再查一次的测试；去掉 POST 前那次检查，这个测试会失败）。代价：理论上离窗口结束不到 1 秒时本来还来得及的回复也不发了。

2026-11-17 已观察：在用户的 Ubuntu 机器上用普通用户真的跑了一次 `bash scripts/setup.sh --runtime`（之前装的 Node 先挪开，没有删）。Node 压缩包真的从 nodejs.org 下载，校验值核对通过，解出来的 `node` 和之前装的逐字节相同；根目录和 `.runtime/pkg` 的 `npm ci` 都完成，锁文件里的版本和完整性核对通过；缺的 `.env`、`config.json` 建成了 0600。**npm 11.19.1 没有运行依赖包的安装脚本**：它报 5 个包（`openclaw`、`esbuild`、`koffi`、`protobufjs`、`@google/genai`）的安装脚本“不在 allowScripts 里”，跳过了。这和容器里一直用来测试的安装状态一样（那里也没跑这些脚本）；OpenClaw 的那个脚本读源码是清理旧版本残留的文件，全新安装用不上；esbuild、koffi 的脚本处理平台相关的二进制文件，不跑会不会影响真实运行没有查清。Windows 上 `setup.ps1` 用同一个 npm，应该同样跳过，没有在 Windows 上看过。另外 `.runtime` 原来是 775（Ubuntu 默认 umask 002），`setup.sh` 现在把 `.runtime` 本身收紧到 0700（只在离线测试里验证过）。

2026-11-17 已观察：在用户的 Ubuntu 机器上，两种运行时的 Q3、Q4 都走通了，都是 dry-run，没有调用模型，也没有发送。
- openclaw：连上 QQ，收到 READY，用户确认了机器人身份（`clo ack identity`）。Gateway 只监听回环地址。宿主没有写日志文件（级别 silent）。群名单为空时，用户的一次真实 @ 在第一步被丢弃（`gate_drop`，原因 `not_admitted`）。中途断线一次（关闭码 1006），6 秒后自动恢复。采集到测试群 ID 和用户的成员 ID（各一个，原始 ID 没有出现在聊天和日志里），加进配置后采集被清空；之后用户的一次真实 @ 记成 `dry_run`/`would_at`。`stop` 之后没有留下进程，`.runtime/temp` 下留下一个 `oc-br-*` 文件夹（已知）。`/tmp/openclaw` 是一个空文件夹，在离线测试时就已经建了。
- own：同一个配置改成 `runtime: own`，连上 QQ，READY 用户名相同，进程不监听端口。用户的一次真实 @ 记成 `dry_run`/`would_at`。`stop` 正常。own 运行时上没有单独看名单为空时的丢弃（openclaw 上看过，两种运行时用同一段 gate 代码）。
- 每种情况只看了一条消息。

2026-11-17 已观察：在同一台 Ubuntu 机器上，own 运行时的 Q6、Q7 在测试群里走通了，对话接口是 OpenRouter；Q5 探测工具又跑了一次。每种情况只看了一两条消息。
- Q5 探测工具（`src/tools/q5-probe.mjs --runtime own`，用户定的上限 $0.1，用探测 Key）：这个工具的第二次真实运行（第一次在 2026-11-07）。真实 OpenRouter，不接 QQ，没有 gate、出口和账本，所以仍然不算 own 的 Q5 阶段（Q5 要真实模型加 mock QQ）。两个回合共 $0.0316，第一回合 $0.0246，第二回合 $0.0070（读缓存 4359 个 token）；实际服务方是 Anthropic，型号是锁定的那个；Key 的扣费在约 65 秒后和工具的记录对上。开发时建议把 `replyRequiredHoldUsd` 调到约 0.18，没有改。
- Q6（live，只回应真实 @）：用户做了 D3、告知了群友、`clo ack q0`。一次真实 @ 回复了一条，约 12.6 秒，$0.0256，发出的消息拿到了 `ref_idx`；重启之后没有重复回复；owner 的暂停和恢复在群里生效。
- Q7：打开点名后，对她说话的一句得到回复，只提到她名字的一句被判定跳过（`decision_skip`）。再打开插话后，一句合适的消息得到一次插话，紧接着的第二句因为冷却跳过。
- 这一天对话 Key 共约 $0.055（插话 $0.0046、点名 $0.0246、@ $0.0256），没有告警，没有未结算。拒答、内容过滤命中、Key 到限额、分群暂停、有回合在跑时重启都还没有在真实 QQ 上看过。真实群验收（Q8 到 Q10）没有做。


2026-11-17 用户定的：之后的实现和测试都优先用 own 运行时。openclaw 运行时保留，可以回退，但新功能和真实验收先在 own 上做。

## Ubuntu 真实测试前发现的问题（2026-11-16，还没有修）

开发时在同一个容器里换成一个普通用户（不是 root），手动把 Q3、Q4 的 dry-run 流程在两种运行时上各走了一遍。这是开发者自己报告的，不在任何一次记录下来的测试运行里，也不是在 Ubuntu 26.04 上做的：测试模式、mock QQ、mock 模型，复制了现成的 `.runtime`，直接运行 `src/cli/clo.mjs`。按开发者的报告，每一步都能以普通用户完成，`stop` 之后没有留下进程。走查发现的两个阻塞项（Linux 没有安装办法、README 只有 PowerShell 命令）已由上面的 `setup.sh` 和包装脚本补上，只用离线测试验证过。下面这些除标了“已修”的，都还没有修，**目前没有阻塞项**，但“严重”的几项建议在真实测试前先处理：

| 严重程度 | 运行时 | 文件 | 问题 | 怎么修 |
|---|---|---|---|---|
| 严重（已修） | 两种 | `src/cli/clo.mjs`（入口判断） | 通过符号链接的路径运行时，`clo` 什么都不做，退出码 0，用户会以为 `start`、`stop` 已执行。`scripts/clo.sh` 用的是不解析链接的路径，项目目录本身是链接时同样中招。`src/tools/qq-listener.mjs` 末行同样 | 已修，只在离线测试里验证过。`platform.mjs` 加了 `isEntryPath`，两边都先 `realpath` 再比，和 `src/bot/main.mjs` 的 `isEntry` 一样。`clo.mjs`、`qq-listener.mjs`、`qq-send-probe.mjs`、`q5-probe.mjs`、`q5-anthropic.mjs` 不是 Windows 时用它，Windows 仍是原来的比较。`_env.sh` 用 `cd -P`、`pwd -P` 求项目根，交给 Node 的是真实路径。测试：`tests/unit/entry-symlink.test.mjs`（真实路径、链接的目录、链接的文件都打印用法；从链接目录 import 时不运行），`lifecycle.test.mjs` 里经由链接目录调用 `clo.sh`。包装脚本只在项目文件夹（或 `scripts/` 文件夹）是链接时修好了。从别的文件夹链接到脚本文件本身（`~/bin/clo` 指向 `scripts/clo.sh`）原来是 `source _env.sh` 找不到文件、报 bash 错误；不用外部命令读不出文件链接的目标，所以没有支持，6 个包装脚本现在在旁边没有 `_env.sh` 时报一句说明（改链接文件夹），退出码 2，什么都不运行。同一个文件夹里链接到脚本（`scripts/clo` 指向 `clo.sh`）照常运行。只在离线测试里验证过，测试在 `lifecycle.test.mjs` 的同一个测试里（`clo.sh`、`status.sh`、`start.sh` 三个） |
| 严重（已修） | 两种 | `src/clo-plugin/lib/core/render.js` 的 `writeAtomic`，`lifecycle.mjs`，`clo.db` | 默认 umask 下 `.env`、`config.json`（原始群 ID 和 owner ID）、`clo.db` 及 `-wal`/`-shm`、`gateway.token`、Q0 的 `q0-salt` 和采集文件都是 0644，`.runtime` 各目录 0755；用户 `chmod 600 config.json` 后，任何一次写配置又变回 0644。`doctor` 不查文件权限 | 已修，只在离线测试里验证过，Windows 上没有跑过。新文件 `src/clo-plugin/lib/core/private-fs.js`，只在不是 Windows 时改模式。`writeAtomic` 的临时文件用 0600 建，写入前再 `fchmod` 成 0600，新建的文件夹 0700；替换的文件不管原来是 0644 还是 0400，写完都是 0600（不沿用更严的模式，见下一节）。`apply`、`clo start` 建的 `.runtime` 子目录是 0700，已有的放宽过的会收紧；`apply` 还收紧 `.runtime` 下项目自己的文件（`gateway.token`、`clo.db` 及 `-wal`/`-shm`/`.v1.bak`、`effective.json`、`events.jsonl`、`gateway.log`、`q0-salt`、`q0b-dm-target`），不动 `.env` 和 `config.json`。`clo.db` 在 SQLite 打开前先建成 0600（SQLite 给 `-wal`、`-shm` 用主文件的模式），旧文件打开时收紧；迁移时的 v1 备份也收紧。事件日志、`gateway.log`、`gateway.token`、Q0 的盐和采集文件、Q0b 的私聊目标、Q0b 和 Q5 的结果文件都是 0600。后来补的：Q0b 的 `q0b-results.jsonl` 和 Q5 的结果文件跨运行追加，原来已有的文件不收紧，Q5 已有的 `captures/` 也不收紧；现在写第一行前先收紧文件（`private-fs.js` 的 `privateAppender`），Q5 两个工具运行前收紧 `captures/`，Q0 的采集文件名带时间，一般是新的，已有时同样收紧。测试：`private-modes.test.mjs` 里 Q5 两个写结果的函数和私聊目标（各有 0644 的对照），`qq-send-probe.test.mjs` 里真的跑一次探测（mock QQ），原来 0644 的结果文件写完是 0600，旧的行还在。Q0 采集文件没有单独的模式测试。`doctor` 只在不是 Windows、完整级别时多两项：`secret_modes` 失败（`.env`、`gateway.token`、`clo.db` 一族，组或其他用户有任何权限都算），`file_modes` 只提醒（`config.json`、`.runtime` 和几个子目录、上面那些状态和日志文件）；`mode live` 用的配置级别不查。README 的 Linux 安装改用 `cp -n`，加 `chmod 600 .env` 和 `chmod 600 config.json`。Windows 执行的语句不变。测试：`tests/unit/private-modes.test.mjs`（子进程里 umask 022，同一个子进程先证明普通写出来是 0644）；`_cli-helper.mjs` 的 `.env` 改成 0600 建 |
| 严重（已修） | 两种 | `src/cli/clo.mjs`、`src/cli/common.mjs`、`src/cli/doctor.mjs`、`scripts/_env.sh` | 直接用私有 Node 运行 `clo.mjs`（不经 `clo.sh`）时，没有东西清掉代理变量；设了 `NODE_USE_ENV_PROXY=1` 和 `HTTPS_PROXY` 时，私有 Node 的 `fetch` 确实走代理（`clo model refresh`、`mode live` 读 Key、Anthropic 模型检查），违反“不用代理”。`doctor` 的 `parent_proxy` 只是告警，`start` 和 `mode live` 通过时不显示。`clo.sh` 已清掉代理变量，但不清 `NODE_OPTIONS`。子进程的环境按白名单构造，不受影响 | 已修，只在离线测试里验证过，Windows 上没有跑过。选的是拒绝，不是删变量：用私有 Node 24.22.2 和本机回环上的假代理核对过，启动时带了 `NODE_USE_ENV_PROXY=1`（或 `--use-env-proxy`，包括写在 `NODE_OPTIONS` 里）时，进程里删掉这些变量之后 `fetch` 仍然走代理，回环地址也走；没带它时 Node 的 `fetch` 不认 `HTTP_PROXY`。所以 `common.mjs` 在控制台加载时记下启动时的情况，不是 Windows 时 `ctx.fetch` 一律拒绝，报中文说明（用 `scripts/clo.sh`，或去掉这两样再运行）；`mode live` 在写任何东西、读 Key 之前就拒绝。只设了 `HTTP_PROXY` 这类变量不拒绝。后来补的：原来只认恰好是 `--use-env-proxy` 的写法，`NODE_OPTIONS` 里带引号的 `"--use-env-proxy"`、`--use-env-proxy=true` 漏掉了，而私有 Node 对这些都会走代理（`=false`、`--use_env_proxy` 也走，回环假代理核对过）。现在命令行和 `NODE_OPTIONS` 里去掉引号后提到 `use-env-proxy` 的都算，只有单独的 `--no-use-env-proxy` 不算。测试里带引号和 `=true` 两种写法真的启动私有 Node，先证明请求到了假代理，再证明控制台拒绝。另外，测试注入 `env` 时 `makeContext` 不再沿用测试进程自己启动时的情况（原来测试进程带了 `NODE_USE_ENV_PROXY=1` 时，正向对照会失败），有一个子进程测试核对这一点。`doctor` 的 `parent_proxy` 在只有启动标志、没有代理变量时原来写成“当前 shell 设了代理变量（无）”，现在两句分开，只写真有的那句。`doctor` 的 `parent_proxy` 也写出控制台的这种情况；`start` 和 `mode live` 现在显示 `parent_proxy` 的提醒（`mode live` 顺带也显示 `.env` 旧名字和重复行这两条提醒，原来只有 `start` 显示）。`_env.sh` 另外清 `NODE_OPTIONS`，`_env.ps1` 没动。测试：`tests/unit/env-proxy.test.mjs`（写法的单元测试，真的用私有 Node 带标志启动，先证明删变量后请求仍到了假代理，再证明控制台拒绝、假代理和假目录都没收到请求；去掉标志后同一个命令成功）；`lifecycle.test.mjs` 里 `start` 显示提醒、没有代理变量时不显示，`_env.sh` 清掉 `NODE_USE_ENV_PROXY` 和 `NODE_OPTIONS` |
| 一般（文档已补，代码没改） | openclaw | `src/cli/platform.mjs`（停止只发 SIGKILL） | 每次启动留下一个 `oc-br-*` 套接字目录；项目路径超过约 62 字节（中文字符每个 3 字节）时这个目录落到 `/tmp` 而不是 `.runtime/temp`，`stop` 后仍在 | README 的 Linux 部分已写明项目路径最好不超过约 60 字节、只用 ASCII，目录不检查也不清理。还没做（可选）：`doctor` 在 Linux 上对套接字路径超过 103 字节告警，`clo start` 清理 `.runtime/temp` 下没人监听的 `oc-br-*` |
| 一般 | openclaw | 宿主（锁定版本） | 即使日志是 `silent` 并已指到 `.runtime/logs/host`，宿主在 Linux 上仍会建 `/tmp/openclaw`（0700）放临时文件。走查只覆盖了 dry-run；带模型回合的 live 路径下还会建什么，没有在全新的 `/tmp` 上查过 | 不改上游代码。Q5 之前在全新的 `/tmp`（私有挂载）上用 mock 跑一次带回合的流程，把 `/tmp` 下多出的东西列进 README 的“数据保留”；在那之前告诉用户 Q3、Q4 会建一个空的 `/tmp/openclaw` |
| 一般（已修） | own | `src/cli/clo.mjs`（`liveHint`） | own 运行时用 OpenRouter 时，`mode live` 的拒绝原因 `gateway_key`、`reconciled` 说的是“运行中的 Gateway”，但 own 运行时没有 Gateway | 已修，只在离线测试里验证过。`liveHint` 按 `config.json` 的运行时选措辞，own 时这两项一律说“可洛进程”；openclaw 的文字不变。README 的 `mode live` 一段跟着改。`heartbeat` 的提示原来在 own 下也说“Gateway 没有在运行”，2026-11-17 改成“可洛进程没有在运行”，openclaw 不变（同一个测试文件里先看 openclaw 的说法，再看 own 的）。测试：`tests/unit/cli-mode.test.mjs`（同一个目录先在 openclaw 下看到 Gateway 的说法，再换 own 看到可洛进程的说法） |
| 一般（已修） | 两种 | `src/cli/common.mjs`（`readConfig`） | 没有 `config.json` 时的报错叫用户运行 PowerShell 的 `Copy-Item`，这是 Linux 用户最先可能看到的错误 | 已修，只在离线测试里验证过。不是 Windows 时说 `cp -n config.example.json config.json`，Windows 的文字不变（Windows 上没有跑过）。测试：`tests/unit/cli-mode.test.mjs`（同一个目录先证明有 `config.json` 时命令成功，删掉后报对应平台的复制命令） |
| 一般（已修） | 两种 | `src/clo-plugin/lib/core/config.js` | `clo group add` 之后在中文输出里夹着一句英文提醒（“has no owner yet; live will refuse”），和平台无关，但每个做 Q4 的人都会看到 | 已修，只在离线测试里验证过。改成中文：`提醒：qq.groups.<名> 还没有 owner，live 会拒绝；下一步 clo owner add <名> --id <成员ID>`，Windows 上也一样（这条和平台无关）。`group add` 里仍显示，和它自己的提示有重复。测试：`tests/unit/cli-group.test.mjs`（没有 owner 时显示中文提醒，加了 owner 后不再显示） |

走查没有覆盖的：Ubuntu 26.04 本身（AppArmor、systemd-logind 的 `KillUserProcesses`、`hidepid` 挂载的 `/proc`）；真实的 TLS、DNS 和不带 `OPENCLAW_OFFLINE` 时对 `clawhub.ai` 的访问；`mode live` 只走到拒绝为止；用不同于启动者的用户运行 `clo`，两个用户共用一个目录。

## 开发时定的，用户还没有确认（2026-11-16，Linux）

都只在上面说的那一个容器里用离线测试验证过，Windows 上没有验证。用户不同意的话，按用户的决定改代码。实现在 `src/cli/platform.mjs`，测试在 `tests/unit/platform-linux.test.mjs`。

| 项目 | 现在的值或行为 | 说明 |
|---|---|---|
| Linux 上怎么认一个进程 | 启动标识（`/proc/sys/kernel/random/boot_id`）、PID、启动时刻（`/proc/<pid>/stat` 里的 tick 数）。不比较程序路径，也不比较命令行。PID 记录的格式没有变 | Linux 上命令行不固定：宿主会改 `process.title`，`/proc` 里的命令行跟着变；私有 Node 的目录换掉后程序路径也变。拿它们比，活着的 Gateway 会被判成“不是同一个”，PID 记录被删掉。PID 被别的进程重用由这三项排除。查不到（`/proc` 读不了、不是自己的 PID 命名空间、读不到启动标识）一律算“不知道”，不算“没了” |
| 已退出但没被回收的进程 | 状态是 Z 或 X 的算已经结束 | `clo stop` 等进程结束时自己不回收子进程，这个容器的 1 号进程也不及时回收，不这样就永远等不到。这种 PID 不会被重新分配，丢掉它的记录是安全的。没有测过：主线程退出而其他线程还在的进程也显示 Z |
| 消费者租约里的同一条规则 | `lease.js` 在不是 Windows 时多查一步：`/proc` 显示这个 PID 是 Z 或 X 就算不在了；读不到或看不懂仍算还在。Windows 的路径没有动 | 不加的话，被杀掉又没被回收的机器人进程会挡住 `clo start`，按 `LEASE_STALE_MS`（3 倍心跳间隔）推算最多约 90 秒，这个时长没有实际观察过；`clo stop` 还会说“已请它自己停下”。测试在 `tests/unit/lease-alive.test.mjs` |
| 怎么停 | 只发 SIGKILL，没有先发 SIGTERM 的阶段。先重新核对记录里的进程，再对它自己的进程组发信号，再逐个结束事先记下、启动时刻没变的子孙进程。`stop` 等主进程退出，也等这些子孙进程退出（同一个 15 秒期限）；主进程退了而子孙还在时，`stop` 报错，提示先别再 `start`（2026-11-16 加：一次完整运行里 `stop` 返回后 18 毫秒还看到一个子进程，重跑 3 次没再出现；只在离线测试里验证过）。PID 不大于 1、自己的 PID、自己的进程组一律不发。测试用的假 `/proc` 下从不发信号 | 和 Windows 上 `taskkill /T /F` 对应。Gateway 收到 SIGTERM 会怎样没有量过，被强杀之后费用怎么算的规则也只按强杀想过。已知缺口：在记下子孙之后才生出来、又离开了这个会话的进程会漏掉；列不出子孙时仍然杀进程组，日志记一条（不含 PID） |
| 子进程的 PATH | 只有私有 Node 的 `bin` 目录，另加 `TMPDIR` 指向 `.runtime/temp`。不带 `/usr/bin`、`/bin` | 离线测试里真实 Gateway 用这个 PATH 跑通了。真实运行里宿主如果要找系统工具会找不到，那时再加 |
| Windows 名字的环境变量 | `USERPROFILE`、`APPDATA`、`LOCALAPPDATA`、`TEMP`、`TMP` 在 Linux 的子进程里照样设，没有作用 | 少一处分支，原有的测试不用改。设计 Linux 部署时再清理 |
| 共用的 `.runtime` | 不做防护 | 一个 `.runtime` 在 Windows 和 WSL 之间、或两个容器之间共用时，活着的进程可能被判成“没了”。Linux 这边加防护管不了 Windows 那边。README 写了一个 `.runtime` 只给一个系统、一个容器用 |
| 经由符号链接运行 | 不是 Windows 时，`clo.mjs` 和 Q0、Q5 探测工具判断“是不是被直接运行”时，把 `argv[1]` 和自己的路径都解析成真实路径再比；`_env.sh` 的项目根用 `pwd -P`。包装脚本只支持链接文件夹：从别的文件夹链接到脚本文件本身时报错退出，因为包装脚本不用外部命令，读不出文件链接的目标。Windows 的比较没动：`clo.mjs`、Q5 工具不分大小写，Q0 工具区分大小写，都不解析链接 | 只在离线测试里验证过。Windows 上经由目录联接（junction）运行 `clo.mjs` 仍会什么都不做，没有改，也没有在 Windows 上试过 |
| 私有 Node 的位置 | `.runtime/node/bin/node`。`doctor` 在 Linux 上比较解析符号链接之后的真实路径，Windows 上仍是原来不分大小写的比较 | |
| 跳过的测试 | 不是 Windows 时跳过 8 个：7 个运行 `.ps1` 包装脚本的，1 个检查 Windows 环境变量形状的（它有两个 Linux 对应的测试，在 Windows 上跳过）。读 `/proc` 的测试在 Windows 上跳过。另有 3 个在运行时看机器决定：2 个要找一个系统不让看身份的进程，1 个要让写文件失败（root 下做不到，所以在这个容器里是跳过的。开发时换成普通用户手动跑过一次，只是开发者自己报告的，完整运行里没有它）。找“系统不让看身份的进程”时跳过 1 号进程，这个容器里找到的是内核线程。Windows 上另跳过 10 个运行 `.sh` 的测试（`lifecycle.test.mjs` 4 个，`setup-sh.test.mjs` 6 个）。服务器版只支持 Linux，测它的测试在 Windows 上也跳过：`clo run`、服务器版启动脚本、打包、安装脚本、`clo install`、`clo move`、`clo upgrade`，以及在服务器版布局里跑的命令（控制台在 Linux 以外拒绝，退出码 78）；这些测试里开发布局的那一半单独成测试，Windows 上照常跑。所以 Windows 上跳过的 LINUX_ONLY 一共 108 个，准确的分项以 `platform-skips.test.mjs` 为准。`entry-symlink.test.mjs` 里经由符号链接运行的一组测试在 Windows 上也跳过（Windows 上建目录链接要管理员权限，Windows 也保留原来的比较）；`private-modes.test.mjs` 里检查文件模式的一组测试和 `qq-send-probe.test.mjs` 里检查结果文件模式的 1 个测试在 Windows 上也跳过（Windows 没有模式位，写法不变）；`env-proxy.test.mjs` 里直接启动控制台的一组测试在 Windows 上也跳过（Windows 上控制台不因为环境代理拒绝） | 每一处跳过都列在 `tests/unit/platform-skips.test.mjs`，没列的跳过会让这个文件失败 |
| 宿主的日志目录 | `render.js` 给 `openclaw.json` 加了 `logging.file`，指向 `.runtime/logs/host/openclaw-YYYY-MM-DD.log`，两个级别仍是 `silent`。只用宿主支持的配置项，不改上游代码。文件名用这个形式，宿主照样按天换文件、删掉 24 小时以前的。Windows 上日志也从 `.runtime/temp/openclaw` 移到同一个位置。`doctor` 新增 `host_log_level`（两个级别都要是 `silent`）和 `host_log_file`（路径要在项目的 `.runtime/logs/host` 里，Windows 上不分大小写；指到 `.runtime` 的别的目录也不通过，因为宿主按天删旧日志就在日志所在的目录里删）。`gatewayEnv` 只在测试模式下把 `CLO_TEST_HOST_LOG_LEVEL` 换成 `OPENCLAW_LOG_LEVEL` 传给宿主，真实启动不传；`doctor` 看到子进程环境里有 `OPENCLAW_LOG_LEVEL` 就报错。已有的安装在运行 `clo apply` 之前，`render_fresh` 和 `host_log_file` 两项检查不通过 | 用户在 2026-11-16 决定在 Ubuntu 上用两种运行时做真实 QQ 测试时，接受了改 `render.js` 和渲染基准文件。`tests/e2e/host-log-dir.test.mjs` 起真实 Gateway（mock QQ、mock 模型），每个栈跑一个 @ 回合：`silent` 时 `.runtime/logs/host` 和 `/tmp/openclaw` 都没有新文件或改动；同一个文件里，用测试模式把级别调到 `info` 的栈确实写出了带日期的日志，只写在它自己的 `.runtime/logs/host` 里，`/tmp/openclaw` 没有变化，日志里也没有假 Key；同一个栈上第二个回合让 mock 模型返回带标记的错误，`info` 级别的日志里找得到这段服务方错误原文，这也是“没有假 Key”这项检查的正向对照。`info` 到 `trace` 级别、正常回合下，开发时没有在日志里看到消息正文，这只是一次手动观察，没有写成测试。`tests/e2e/provider-refusal.test.mjs` 在两个平台上都改读 `.runtime/logs/host`；主栈是 `silent`，这个目录一直是空的，所以同一个文件末尾另起一个级别调到 `info` 的栈，跑一次同样的拒答，确认服务方文字确实写进了这个目录，作为同一次运行里的正向对照。只在 Linux 离线测试里看过，Windows 上没有跑过。`/tmp/openclaw` 的比较看的是整个共用目录，别的程序同时往里写会让测试失败 |
| 宿主在 Linux 上仍用 `/tmp/openclaw` 放临时文件 | 没有处理，只记在这里。日志已经不写这里，但锁定版本的宿主仍把它当作临时目录（0700，所有运行共用），放媒体、上下文映射之类的文件，`clo` 不清理 | 没有受支持的配置项能挪走它，不改上游代码。和“OpenClaw 状态和项目运行数据都放在 `.runtime/`”仍然不一致，只在 Linux 上 |
| 文件和文件夹的模式 | 不是 Windows 时，项目新建的文件夹 0700、文件 0600，和 umask 无关。`writeAtomic` 替换文件后一律 0600：原文件是 0400 这样更严的也不保留，因为项目之后还要读、还要重写它。已有的文件和文件夹只清掉组和其他用户的位，属主的位不动。只收紧 `.runtime` 下项目自己的东西；`ensurePrivateDirs` 拒绝 `.runtime` 以外的路径，项目根、`.env`、`config.json` 不自动改。`captures/` 文件夹在 Q0、Q5 工具写入时收紧，跨运行追加的结果文件在写第一行前收紧。实现在 `src/clo-plugin/lib/core/private-fs.js`，测试在 `tests/unit/private-modes.test.mjs` | Gateway 自己写的文件（会话库、宿主日志）的模式不归项目管，宿主进程的 umask 没有改，靠所在的 `.runtime` 子目录是 0700 挡住别人。`versions.lock.json` 被 `clo model lock`、`refresh` 重写后也是 0600，git 只记可执行位，不影响。测试都以 root 跑，root 不受模式限制，所以只用 `stat` 核对了模式位，没有以另一个普通用户试过读不读得到 |
| `doctor` 的权限检查 | `secret_modes`（失败）：`.env`、`.runtime/clo/gateway.token`、`clo.db` 和 `-wal`、`-shm`、`-journal`、`.v1.bak`，组或其他用户有任何一位就算。`file_modes`（提醒）：`config.json`、`.runtime` 和 `clo`、`logs`、`state` 目录、`effective.json`、`events.jsonl`、`gateway.log`（含 `.1`）、`q0-salt`、`q0b-dm-target`。只在完整级别查，所以 `clo start` 会因为 `.env` 被拒，`mode live` 不会。详情只写相对路径 | `.env` 是用户的文件，`start` 不替用户改，只叫用户 `chmod 600`。`apply` 在 `start` 的 doctor 之前运行，旧版本留下的 `gateway.token`、`clo.db` 已被它收紧，所以升级后只有 `.env` 可能让 `start` 停下。单独运行 `clo doctor` 时，没 apply 过的旧安装这两项也会报失败 |
| 动到的“不能改”的文件 | `docs/provider-contract.md` 第 0 节列为不能改的 `tests/harness/gateway.mjs`、`tests/e2e/` 下的几个测试和 `src/tools/q5-probe.mjs` 都加了只在不是 Windows 时走的分支，Windows 执行的语句逐字没变。契约第 0 节已经注明这个例外 | 用户已确认（2026-11-16，见上一节） |
| 需要 root 的 e2e | `tests/e2e/qq-first-run.test.mjs` 在 Linux 上要读每个进程的 `fd` 目录，确认只有记录里的进程在听 Gateway 端口。普通用户读不了别人的进程，这个断言会失败，所以这个文件在 Linux 上要以 root 跑 | 只在 root 下跑过 |
| `clo stop` 在 Linux 上查不到进程时 | 离线测试里“查不到就不发信号”只能在测试用的假 `/proc` 下造出来，而假 `/proc` 下本来就不发信号，所以那条测试在 Linux 上分不出 `stopGateway` 有没有在“不知道”时发信号，有分量的只有“记录保留”和退出码。真实 `/proc` 下造不出“不知道”，又不能为此改 Windows 也执行的 `stopGateway` | 已知缺口 |
| Linux 的 Node 条目 | `versions.lock.json` 里另加 `nodeLinuxX64`，原来的 `node` 条目（Windows）一个字不改，两者版本相同。`setup.sh` 在私有 Node 还不存在时，用 sed 按已知的行格式读这个条目，只认恰好一个 64 位小写十六进制的校验值，文件名和下载地址必须是由版本号推出来的那两个；装好 Node 之后再按 JSON 读一遍，两边不一致就停 | 没有用 Python：第 1 节不许为胶水代码加 Python 依赖。`versions.lock.json` 的这段格式由测试固定 |
| Linux 的安装脚本 | `scripts/setup.sh [--runtime]`，步骤和 `setup.ps1 -Runtime` 一样：下载、核对校验值（不对就删掉文件，什么都不装）、解压到 `.runtime/node`，根目录 `npm ci --ignore-scripts`，`.runtime/pkg` 按 `runtime-lock/` 执行 `npm ci`，再核对锁文件里的版本和完整性。和 Windows 不同的地方：锁文件缺失时直接停下，不会改用 `npm install`；只支持 x86_64；`curl -q` 不读用户的 curlrc；不拒绝以 root 运行（README 要求用普通用户） | 写的时候只用离线测试验证过。2026-11-17 在用户的 Ubuntu 机器上以普通用户真的跑过一次，见上面那一节 |
| Linux 的包装脚本 | `clo.sh`、`start.sh`、`stop.sh`、`status.sh`、`doctor.sh` 都先 source `_env.sh`，再用 `exec` 让私有 Node 运行 `src/cli/clo.mjs`。`_env.sh` 清掉和 `_env.ps1` 同一组代理变量，另外清 `NODE_OPTIONS`（`_env.ps1` 不清，没有改），测试模式下把状态目录移到 `CLO_TEST_ROOT`，PATH 只在 npm 的子 shell 里改。`start` 不需要 Windows 那种 `--output-file` 绕法：Gateway 的输出直接写日志文件，不占调用方的管道 | 离线测试（`lifecycle.test.mjs`）里看到：`clo.sh start` 很快返回，假 Gateway 在 bash 退出后还在运行，`stop.sh` 能结束它；路径带空格时也能用。只在以 root 运行的容器里跑过 |
| 脚本禁用项 | `script-bans.test.mjs` 也扫描 `.sh`，新增的禁用项：按名字找进程（pgrep、pidof）、sudo 等提权、全局 npm 安装、apt 等系统包管理器、改 shell 配置文件、关闭 TLS 校验、Linux 防火墙、systemctl enable 和 crontab、屏蔽睡眠。每一项都有正向对照 | |
| 提示词观察测试不再在临时目录留文件夹 | `tests/e2e/qq-prompt-observation.test.mjs` 和 `tests/e2e-own/` 下的同名测试原来每次都在临时目录留一个 `clo-prompt-observation-*` 文件夹给人看。现在默认把观察结果以 JSON 打印在测试输出里，不写磁盘；设了 `CLO_KEEP_PROMPT_OBSERVATION=1` 才照旧写文件夹并打印路径。断言没有改 | 两个平台都适用，Windows 上没有跑过。`docs/wiring-trial.md`、`docs/group-chat-design.md` 已同步 |
| 控制台遇到 Node 的环境代理 | 不是 Windows 时，控制台启动时带了 `NODE_USE_ENV_PROXY`（除 `0` 和空值以外的任何值都算，24.22.2 实际只认 `1`）或 `--use-env-proxy`（命令行或 `NODE_OPTIONS` 里，去掉引号后提到 `use-env-proxy` 的都算，包括 `=true`、`=false`、下划线写法）就拒绝联网。只写了 `--no-use-env-proxy` 不算；它和打开的写法同时出现时照样拒绝，没有细分。只设了 `HTTP_PROXY` 这类变量时只提醒，不拒绝，也不从进程环境里删 | 只看启动时的情况，因为 Node 只在启动时读。拒绝而不是删：删了也撤不掉（见上一节）。`NODE_OPTIONS` 里的 `--require`、`--import` 能加载任意代码，直接运行时控制台不查，只有 `clo.sh` 清掉它。Windows 上不拒绝，Windows 上直接运行时会不会走代理没有试过 |
| 故意没做的 | Q0、Q5 探测脚本的 shell 版本；这个容器里没有运行的 npm 安装脚本怎么处理；SIGTERM 停止；`doctor` 在启动失败时打印的“退出码 timeout”；`CMDLINE_HINT` 的措辞（Linux 上“用更高权限启动”不一定是原因）；Linux 上的内存和时长；任何真实 QQ、OpenRouter、Anthropic 调用 | 这些要么改了会动 Windows 的输出，要么属于 Linux 部署，等用户决定做 Linux 时再做 |
| Linux 上的几处提示措辞 | 没有 `config.json` 时说 `cp -n config.example.json config.json`；own 运行时 `mode live` 的 `gateway_key`、`reconciled` 说“可洛进程”；群没有 owner 的提醒改成中文，带下一步的 `clo owner add <名> --id <成员ID>`。README 写项目路径最好不超过约 60 字节、只用 ASCII | 都是开发时选的说法。约 60 字节的界限来自走查时看到的约 62 字节，没有在真实部署上量过 |

## CI（2026-11-17，用户要求；做法是开发时定的，用户还没有确认）

用户要求加 CI/CD 的测试。可洛跑在用户自己的机器上，没有部署目标，所以这里只有 CI：每次推送和每个 PR 给出一个测试结论，不部署、不发布、不上传运行产物。（2026-12-11 用户说考虑把服务器版发布到 GitHub Release，按这句话做了发布流程：那是另一个工作流 `release.yml`，见“用户定的（2026-12-11，服务器版发布到 GitHub Release）”。本节说的 `tests.yml` 没有变，仍然不发布。）下面的做法都是开发时定的，用户不同意就改。GitHub 上实际跑出来的结果见本节最后的“CI 上观察到的”。

| 项目 | 现在的做法 | 说明 |
|---|---|---|
| 文件 | `.github/workflows/tests.yml`，测试由 `tests/run-files.mjs` 一个文件一个文件地跑 | 运行器用私有 Node 运行，每个文件单独一个 `node --test --test-concurrency=1`，默认每个文件最多 15 分钟（`tests/e2e` 和 Windows 上给 30 分钟），最后列出每个文件的结果，有一个不通过就以非 0 退出。没有选中任何文件也算失败 |
| 触发 | 推送到 `master` 和当前工作分支 `claude/elegant-ptolemy-hofhze`、任何 PR、手动触发。不用 `pull_request_target` | 仓库按公开处理，来自分叉的 PR 拿不到写权限和密钥。工作分支开着 PR 时每次推送会整套跑两遍（推送一遍、PR 一遍），换工作分支时要改这一行 |
| 权限和密钥 | 整个工作流只有 `contents: read`。不用任何仓库密钥，不设带 Key 的环境变量。`actions/checkout` 不保留凭据 | 运行器给每个测试文件的环境按白名单构造（PATH、HOME、临时目录、语言，Windows 上另加系统变量），不复制外层 shell 的环境 |
| 联网 | 只有安装步骤联网：从 nodejs.org 下载私有 Node（按 `versions.lock.json` 核对校验值），从 npm 仓库按锁文件 `npm ci`。测试本身只连回环地址 | 和本机用 `setup.sh --runtime`、`setup.ps1 -Runtime` 完全一样，单元测试和 e2e-own 也要 `.runtime/pkg`（acorn、OpenClaw 的 dist），所以都装 `--runtime` |
| 先 own | 按用户 2026-11-17 的决定，own 运行时是主任务：Linux 上 `tests/unit`、`tests/seam`、`tests/e2e-own` 分 2 片（默认 mock OpenRouter），另把 `tests/e2e-own` 用 `CLO_TEST_PROVIDER=anthropic` 再跑一遍，原来是一个任务（约 12.7 分钟），2026-12-14 用户要求分成 2 片。OpenClaw 运行时的 `tests/e2e` 原来是单独的任务，分 4 片；2026-12-12 这个目录和它的任务（Linux 的 4 片、Windows 的 3 片）都删除了 | 各任务同时开始，不互相等待，openclaw 失败不挡 own 的结论。分片原来按排好序的文件列表轮流分，没有按时长平衡（Linux OpenRouter 两片 9.8 和 5.0 分钟，Windows 三片最长 10.5、最短 2.7 分钟）。2026-12-14 起按记录的时长分（用户要求，分法是开发时定的）：`tests/shard-times.json` 记着每个文件在 CI 上用了几秒（两次运行的日志取平均，`tests/tools/shard-times.mjs` 从下载的日志重建），`--shard` 按最长的先放、放进当前总时长最小的那片；表里没有的文件按该环境的中位数算。按这张表估算，每片测试时间 Linux OpenRouter 约 7 分钟、Anthropic 约 6 分钟、Windows 约 6 分钟，只是两次运行的估计，实际要等 CI 跑过才知道 |
| 要 root 的那个文件（2026-12-12 已随 `tests/e2e` 删除，CI 里不再有 `sudo` 这一步） | `tests/e2e/qq-first-run.test.mjs` 在 openclaw 第 1 片的最后一步用 `sudo env -i` 以 root 跑，环境只有 PATH、HOME、语言。root 跑的是复制到 `/opt/clo-root` 的一份、属于 root 的检出：OpenClaw 不加载属于别的用户（既不是运行它的用户也不是 root）的插件文件，直接在 `runner` 的检出上以 root 跑，`clo-qq` 通道就不存在。同一片里别的文件失败时它照样跑，安装失败或取消时不跑 | GitHub 的 Ubuntu 机器以普通用户 `runner` 运行，可以免密码 sudo。这个文件要读每个进程的 `fd` 目录，普通用户读不了别人的进程。其他文件都以普通用户跑，所以“root 下做不到让写文件失败”的那个测试在 CI 上会真的跑。`sudo` 只写在工作流里，项目脚本里仍然禁用 |
| Windows | `windows-latest` 上用 pwsh 运行 `setup.ps1 -Runtime`，own（单元、接缝、e2e-own）和 openclaw（e2e）各分 3 片，每片最多 150 分钟。先打印 git 的换行设置，供看失败原因。测试步骤把 `TEMP`、`TMP` 设到检出所在的 D 盘（机器的临时目录在 C 盘，有的测试要把私有 Node 硬链接进临时目录，硬链接不能跨盘）。checkout 沿用机器的 `core.autocrlf`，和用户自己在 Windows 上克隆一样；带哈希的文件由 `.gitattributes`（`CLAUDE.md` 的 `-text`，`persona/`、`policy/` 各自的 `eol=lf`）保持 LF | 不设 `continue-on-error`，失败就显示失败。用 pwsh 是因为 `setup.ps1` 用了 `ConvertFrom-Json -AsHashtable`，Windows PowerShell 5.1 没有；README 里用户自己运行时用的是哪一个没有核对。Windows 上的 Anthropic 一遍没有加 |
| 第三方 Action | 只用 `actions/checkout`，固定到 v7.0.1 的完整提交 `3d3c42e5aac5ba805825da76410c181273ba90b1` | 不用 `setup-node`，Node 由项目自己的安装脚本按锁定版本和校验值装 |
| 缓存 | 不用 | 私有 Node 和 npm 包每次重新下载并核对，避免被别的分支或 PR 写进去的缓存影响结论。代价是每个任务多几分钟 |
| 测试的环境变量 | `tests/run-files.mjs` 在 Windows 上也传 `PSModulePath`，测试给控制台的环境（`tests/unit/_cli-helper.mjs` 的 `testEnv`）也带上它 | 控制台查进程时把它交给 `powershell.exe`。用户的 shell 总有这个变量；测试原来没给，CI 机器上每查一次要 18–30 秒（有它约 0.3 秒） |
| 换行 | `.gitattributes` 把 `*.ps1` 固定成 LF；`doc-status` 读文档时把 CRLF 当 LF | 在 Windows 上用默认的 `core.autocrlf` 克隆时，`.ps1` 和文档变成 CRLF，原来的检查失败。两种 PowerShell 都能读 LF 的脚本，开发机上一直是 LF |
| 时限和并发 | Linux 每片 45（own）、75（openclaw）分钟；同一个分支或 PR 有新的推送时，取消还在跑的那一次 | 2026-11-17 在开发用的容器里（4 核，root）用 `tests/run-files.mjs` 串行跑过一次：单元和接缝 90 个文件约 3.5 分钟，e2e-own 29 个文件约 12 分钟（`CLO_TEST_PROVIDER=anthropic` 再跑一遍也约 12 分钟），e2e 除 `qq-first-run` 外 28 个文件约 48 分钟，全部通过；`qq-first-run` 用 `env -i` 只给 PATH、HOME、语言，约 20 秒通过。GitHub 机器上没有量过 |

**CI 通过只说明离线测试通过**（mock QQ、mock 模型），不是真实 QQ 验收，也不代表 Linux 部署已经支持。

### CI 上观察到的（2026-11-17，GitHub Actions，只是 CI 日志里看到的）

**Windows 这一项是 Linux 移植之后第一次在 Windows 上跑整套离线测试。** 以前 Windows 上的结果来自开发机，这次是 GitHub 的 `windows-latest`，和用户的机器不一样。

| 第几次 | 看到的 | 原因和处理 |
|---|---|---|
| 1 | Linux 的 own 三个任务、openclaw 第 2–4 片都通过。openclaw 第 1 片里以 root 跑的 `qq-first-run` 5 个测试都失败，doctor 报 `channels.clo-qq: unknown channel id` | OpenClaw 拦下了属于 `runner` 用户的插件文件。改成以 root 跑一份属于 root 的复制 |
| 1 | Windows：`doc-status` 2 个、`q5-anthropic` 的 LF 检查 2 个、`doctor` 的 `insideDir` 1 个、`lifecycle` 的空格路径 1 个（EXDEV）失败；`lifecycle`、`lifecycle-own` 共 4 个测试超时；`tests/e2e/q5-probe.test.mjs` 1 个失败（第一个 Gateway 回合后停在 `gateway_turn_failed`） | 换行：见上表“换行”。`insideDir`：Windows 上 Node 的 `path.relative` 本身不分大小写，`caseless:false` 在那里做不到区分，测试按平台断言。EXDEV：临时目录和检出不在同一个盘。超时和 q5-probe：查进程时没有 `PSModulePath`，每次 18–30 秒，测试进程被同步查询卡住，测试里的 mock 也就答不上 |
| 2 | 只剩 `lifecycle`、`lifecycle-own` 的超时；q5-probe 这次通过 | 加了一个计时步骤：完整环境 0.3–0.4 秒，没有 `PSModulePath` 的 18–30 秒 |
| 4 | 补上 `PSModulePath` 后，Windows own 三片从约 40 分钟降到 6–10 分钟，全部通过；Linux 全部通过。Windows openclaw 第 3 片 `qq-model-live` 有 1 个测试失败：QQ 收到了一条回复，模型却没有收到请求 | 同一个文件前两次在 Windows 上都通过，Linux 上都通过。只看到一次，原因没有查清。测试的失败信息改成带上发出去的内容，下次再出现能从日志看出是什么 |
| 5 | Windows 六片全部通过（`qq-model-live` 这次也通过），Linux 除下一项外都通过。Linux 的 own（`CLO_TEST_PROVIDER=anthropic`）里 `tests/e2e-own/qq-lifecycle.test.mjs` 的“请求停止后重新启动”失败：新启动后立刻读 `connected`，还是 `false` | 测试的时序问题：测试等到可洛进程记下 `connection_ready` 就返回，而可洛进程在这一行之后才写 `connected`。改成等 `connected` 变成 `true`（15 秒内），和同一文件里 READY 那个测试的写法一样 |
| 6 | 13 个任务全部通过（Linux own 3 个、openclaw 4 片，Windows 6 片），运行 44127882250 | 这是第一次全绿。`qq-model-live` 在 Windows 上那一次失败之后连续两次通过，原因仍没有查清 |

这些只说明离线测试在 GitHub 的 Linux 和 Windows 机器上的结果，不是真实 QQ 验收。

## 用户定的（2026-11-17，搜索）

用户同意搜索规划里的全部推荐答案（“按推荐”），并决定先只做 own 运行时。表里的 D0 到 D7 是这次搜索规划里的编号，和下面“待定（决策点 D）”、`CLAUDE.md` 里的 D2、D3、D5 不是一回事。用户原话里的“D5 走甲”按规划的推荐（仍搜）记。

现状（2026-11-17）：写进了配置、生成的运行配置、启动时的环境、`doctor`，Sonar 的请求和响应读法（适配器）、可洛进程里的搜索客户端、搜索模型的价格锁定（`clo search lock`）、账本里的搜索层级、次数、搜索自己的暂停和对搜索 Key 的轻对账（见下一节），离线测试通过。判定里的搜索字段、gate 里的搜索步骤（真实 @ 的搜索判定、点名判定里的搜索字段、搜索词清洗、调用和结算、交给主模型的资料）、来源行和带搜索资料时另加的说明（`persona/search-notes.zh.md`）也写了，离线测试通过（mock QQ、mock 模型、mock 搜索）。打开和关闭搜索的控制台命令（`clo search enable`、`disable`、`show`，每群的 `clo group set <群> --search on|off`）、`clo mode live` 对搜索的检查、告知草稿里的搜索一条，以及付费探测工具（`scripts/search-probe.ps1`、`scripts/search-probe.sh`）也写了，离线测试通过；探测工具没有带 `--approve` 跑过。到 2026-11-17 为止任何真实请求都没有发过。之后的事见下面“用户定的（2026-12-02，搜索）”：付费探测跑通过一次，用户同意搜索打开时可以 live；当时搜索还没有经过可洛进程在真实 QQ 上跑过（之后在测试群里跑过：`openrouter-sonar` 2026-12-03，`perplexity-search` 2026-12-09，见“平台实测得到的事实”）。告知草稿改过了，按 D5 要你本人看过再用。

| 项目 | 决定 |
|---|---|
| D0 搜索的路径 | 改写 `CLAUDE.md` §6“默认搜索方案”：own 运行时的 gate 在主模型之前直接调 OpenRouter 上的 `perplexity/sonar-pro`，用单独的搜索 Key（`CLO_SEARCH_API_KEY`），不经过 `web_search` 工具和 `@openclaw/perplexity-plugin`。主模型的请求里仍然没有工具。`CLAUDE.md` §7.1–7.5 不动 |
| 先做哪个运行时 | 只做 own。openclaw 运行时这一版没有搜索：`searchProvider` 不是 `none` 时配置校验、`clo apply` 和 `doctor` 都拒绝，并说明搜索只在 own 运行时 |
| D1 真实 @ 怎么知道要不要搜 | 每条真实 @ 和回复可洛，在搜索打开的群里多买一次 Haiku 判定，只问要不要搜和搜索词。搜索额度用完或搜索暂停时不买。这次判定不决定回不回，失败就当不搜 |
| D2 来源怎么进回复 | 程序在模型文字后面追加一行“来源：…”，只用接口实际返回的来源，QQ 里只写名称（`qq.urlMode:names`） |
| D3 搜索 Key 的对账 | 轻方案：搜索 Key 的每日限额是硬上限；本地有自己的层级和次数；按 UTC 日拿 `/key` 的 `usage_daily` 和当天的搜索行比；`clo.db` 不迁移，仍是第 2 版。未结算的搜索行到期按预留额结清，只多算不少算 |
| D4 插话搜不搜 | 第一版不搜。危险路线也不搜 |
| D5 对话接口是 Anthropic 时 | 仍搜，经 OpenRouter 到 Perplexity，用搜索 Key 自己的日限额作硬上限。告知草稿要写清：对话直连 Anthropic，搜索经 OpenRouter |
| D6 “这个我不查”谁来说 | 主模型说：程序把“拒绝”状态交给它，问题里能答的部分照常答 |
| D7 启用的范围 | 全局开关算一次模型变更：清 D3 和每个群的“已告知”（D3 这一半后来改了：换成新组合的记录，没有就要重新记录，见“用户定的（2026-12-15，D3 按接收方组合记录）”），启用 QQ 时要 `--qq-platform-notified`。再加每群开关，先只在测试群开 |
| 金额 | 2026-11-17 时还没定。2026-11-19 用户定了：搜索 Key 每日限额 $0.40，付费探测上限 $0.10（“按你推荐的值就好，留一点余量”）。配置仍要求写明 `budget.searchKeyDailyLimitUsd`，没写就不能打开搜索；程序不替用户填数 |

## 开发时定的，用户还没有确认（2026-11-17，搜索）

都只在离线测试里验证过。用户不同意的话，按用户的决定改代码。实现合同是 `docs/search-contract.md`。

| 项目 | 现在的值或行为 | 说明 |
|---|---|---|
| 配置的形状 | `searchProvider` 取 `none` 或 `openrouter-sonar`。打开时还要 `acks.search`（`{provider, at}`，由 `clo search enable` 写，手改 `searchProvider` 不够）和正数的 `budget.searchKeyDailyLimitUsd`。可选的 `search` 块：`perAnswer`、`perDay`、`maxTokens`、`resultMaxChars`、`queryMaxChars`，另有 `timeouts.searchMs` 和每群的 `qq.groups[id].search` | 模型不能配置，换模型就是模型变更 |
| 次数和长度的上限 | 每次回答 2 次、每天 10 次，配置只能调低。默认和上限：`maxTokens` 600（上限 1000），`resultMaxChars` 1500（上限 3000），`queryMaxChars` 80（上限 80），`searchMs` 20000（上限 30000） | 任务书写的是“每次回答最多 2 次，每天最多 10 次”，这里理解成上限，允许更严。其余数字是开发时选的，没有真实数据支撑 |
| 生成的运行配置 | 搜索关着时 `effective.json` 一个字节都不变：不写 `search` 块、每群的 `search`、`searchKeyDailyLimitUsd`、`searchMs`。打开时才写，读取方发现不认识的搜索块，或搜索块出现在 openclaw 运行时上，就当作没有配置 | 和 `apiProvider` 一样 |
| 搜索的地址 | 默认 `https://openrouter.ai/api/v1`。测试模式可以用 `search.baseUrl` 指到本机；没写时跟着 OpenRouter 的测试地址 | 正式运行不能改地址 |
| 子进程里的名字 | 搜索 Key 只在搜索打开时交给可洛进程，名字是 `CLO_SEARCH_KEY`；`.env` 里的名字 `CLO_SEARCH_API_KEY` 照旧不许进任何子进程，Gateway 两个名字都拿不到 | 它不算模型 Key，可洛进程里仍然恰好一个模型 Key |
| 和对话 Key 相同 | live 下搜索打开时，`clo start` 和 `doctor` 发现搜索 Key 和 `CLO_CHAT_API_KEY` 是同一个就拒绝，不打印值 | 和探测 Key 的比较在 `clo mode live` 的 `search_key` 检查里，`clo start` 不读探测 Key |
| live 的拦截 | 新增 `search_rules`：搜索打开时 `clo mode live` 拒绝，live 下手改打开搜索时 `clo apply` 也拒绝。常量 `SEARCH_RULES_RECORDED` 当时是 false；2026-12-02 探测跑通、用户同意后改成 true（见“用户定的（2026-12-02，搜索）”）。常量是 false 的版本仍然拒绝，测试用注入的值覆盖这条路 | 照 `provider_rules` 的写法 |
| `doctor` | openclaw 运行时保留 `search_off`，提示搜索只在 own 运行时。own 运行时换成 `search_config`：可洛进程的环境里有搜索 Key 的名字，当且仅当搜索打开，并且 `effective.json` 和 `config.json` 一致 | |
| 搜索请求的内容 | 只有模型、`stream:false`、`max_tokens`、`usage:{include:true}`、一段固定的系统指令和一条搜索词。没有历史、发言人代号、群和成员编号、`user` 字段和归属请求头 | 字段名没有用真实请求核实 |
| 来源从哪里读 | 三种写法都读：`choices[0].message.annotations[]` 里的 `url_citation`、顶层的 `search_results`、顶层的 `citations`。来源名只用网址主机名的主要部分（比如 `reuters`，不带点，所以不会被当成网址），不用标题：标题是网页上的任意文字，来源行由程序直接追加，没有模型看过，而本地规则不含政治词（审查后改，2026-11-17）。没有可用主机名的引用不出名字。重复的只留一个，最多 5 个。网址本身不出适配器 | 哪一种是真的没有核实。一个可用来源都没有时，适配器把这次结果标成 `no_source`，Sonar 的文字不交出去 |
| 搜索模型的价格 | `clo search lock` 从 OpenRouter 模型目录读 `perplexity/sonar-pro` 的价格（不带 Key），写进 `versions.lock.json` 的 `models.locks.search`。`prompt`、`completion` 按每百万 token 换算，`request` 和 `web_search` 当作每次调用的固定费用加在一起。目录里还有别的不为零的价格字段，就拒绝锁定。第一次锁定、价格有任何变化（涨或降）、输出价超过每百万 $30，都要 `--confirm-price`。锁价不算模型变更，不记进 `models.changes`；打开搜索时才算 | 按次收费的字段名没有核实。没有锁价时运行配置里的搜索价格是 null，账本不给搜索预留，所以不会搜索 |
| 一次搜索的预留 | 按 4000 个输入 token、`maxTokens` 个输出 token 和每次的固定费用算最坏数。用 mock 价格（输入 $3、输出 $15 每百万，每次 $0.005）是 $0.026 | 4000 是给检索内容留的余量：Sonar 算不算进输入 token 不知道。结算超过预留就只停搜索（`cost_above_hold`），由 owner 解除 |
| 结算的算法 | 有上报的费用就按上报的（这是搜索 Key 实际被扣的）；没有就按 token 乘锁定价再加每次的固定费用；都没有就记未结算，按预留额计 | 上报的费用含不含按次费用没有核实 |
| 搜索行 | 层级 `search`，类别 `search`，`provider` 列写 `search`。所以对话 Key 的对账既不拿它解释读数，也不会把它结清或按 0 结清。当天有效花费 = max(对话行合计, 对话 Key 读数) + 搜索行合计：对话 Key 的读数不含搜索，不能拿它盖掉搜索花费（审查后改，2026-11-17）。只在 own 运行时、搜索打开、没有搜索暂停、当天总花费加上这次预留不超过 `searchUsd` 时才能预留。全局付费暂停和当前对话接口的硬上限暂停也挡住搜索 | 搜索没有对话就没有用处，所以对话停了搜索也停 |
| 次数怎么数 | 每次回答的次数和每天的次数（上海日）都是计数器，和预留在同一个事务里：任何一项被拒，整个回滚，计数不变 | 两个进程同时抢也只成 10 次（`tests/unit/quota-atomic.test.mjs`） |
| 搜索自己的暂停 | 控制项 `search_paused`，只停搜索，不碰付费暂停。连续 3 次失败停（`fail`），10 分钟后放一次试探，成功就解除，owner 也可以解除；402 或 OpenRouter 的限额来源停（`key_limit`），读到搜索 Key 还有余额才解除；读不到搜索 Key（启动时一次，之后连续两次）停（`key_read_failed`），读到就解除；对账差额连续两次超过阈值停（`residual`），读到对得上就解除；结算超过预留停（`cost_above_hold`），只有 owner 能解除。等级高的不会被低的覆盖 | owner 用 `clo budget clear-search-pause` 解除，只能解除 `cost_above_hold` 和 `fail` |
| 轻对账 | live 下可洛进程启动后的第一次心跳、之后有新的搜索行或结算、有没结清的搜索行、有读 Key 才能解除的暂停时、或者每 10 分钟，用搜索 Key 读 `搜索地址/key`。拿 `usage_daily` 和本机当天（UTC 日）搜索行的合计比（结清的按实际，释放的按 0，其余按预留额）。阈值和对话那边一样：$0.25 和读数的 15% 取大的。读数里没有 `usage_daily` 算读取失败。Key 的限额和 `budget.searchKeyDailyLimitUsd` 不一样、或不是按日重置，告警一次。不写 `key_snapshots`，不把差额记成行 | 依赖 `usage_daily`，没有核实这个字段存在、多久更新 |
| 到期的未结算搜索行 | 未结算超过 15 分钟（`budget.unsettledClearMs`）就按预留额结清，来源记 `search_hold`。之后没有别的未结算行时，崩溃或缺用量造成的付费暂停照常解除 | 对话接口是 Anthropic 时也一样 |
| 可洛进程里的搜索 Key | 只有运行配置里搜索打开时才用；和对话 Key（OpenRouter 或 Anthropic）相同就不用。出口把它当作密钥，含它的文字不发 | 和 `clo start` 的检查重复，防的是不经 `clo start` 启动的情况 |
| 运行中的规则检查 | 可洛进程发搜索请求前不再检查 `SEARCH_RULES_RECORDED`，只靠 `clo mode live` 和 `clo apply` 拒绝 | 运行时也拦的话，离线的端到端测试没法在 live 下测搜索。手改运行配置成 live 绕过控制台的情况，对话那边的 Anthropic 有运行时检查，搜索这里没有 |
| 状态显示 | `clo status` 和 `clo budget show` 在搜索打开、或有搜索暂停、或当天有搜索花费时多一行：当天次数、花费、`searchUsd`、搜索暂停、配置的搜索 Key 日限额 | |
| 判定里的搜索字段 | 搜索打开的群里，判定请求换成另一套 schema：原来四个字段之外加两个字符串 `search_query_1`、`search_query_2`，不要的写空字符串。不用带 `maxItems` 的数组，因为严格 schema 接不接受它没有核实。提示词是原来的 `persona/decision-prompt.zh.md` 原样加上新文件 `persona/decision-search-addendum.zh.md`。搜索关着、openclaw 运行时，请求逐字节不变 | 附加段要求检索词只放关键词、不超过 30 字、不写代号名字 QQ 号网址和私事，这只是提示，程序另外清洗 |
| 判定里的危险和话题分类 | `crisis=true` 时一律不搜。`skip_class` 不是 `none` 而模型说要搜时，不联网，交给主模型的状态是 `refused`。为此附加段说明原提示词“skip_class 不是 none 时 need_search 必须是 false”一句在搜索时不适用 | 这样政治类话题也能得到“这个我不查”，本地短表里没有政治词 |
| 搜索判定的预留 | 搜索判定按 11500 个输入 token 预留（`SEARCH_DECISION_INPUT_TOKENS`），普通判定仍是 10500，不变。最坏输入用同一个估算量过：附加段之后约 10900 | 测试 `tests/unit/search-decision.test.mjs` 固定它 |
| 真实 @ 的搜索判定 | 只在 own 运行时、本群搜索开关开、live、本群和全局都没暂停、消息不在危险短表上、消息本身没有命中本地规则（反正不会搜，买了只是把这条消息和上下文多发一次）、能搜（价格已锁、没有付费暂停、没有搜索暂停或失败暂停的试探已到、当天次数没满、当天总花费加上搜索判定的预留、回复的预留和一次搜索预留不超过 `searchUsd`）时才买。按点名的写法计入每群每小时和每天的判定上限，从 @ 的层级付钱，判定熔断打开时不买。判定失败、超时、格式错都当作不搜，照常回答；判定期间 owner 发了 `/stop` 就跳过 | 判定失败计入判定熔断，不计入主模型连败。危险短表上的消息不买，是为了不让求助的人多等一次判定 |
| 点名 | 点名本来就买判定；搜索打开、能搜时这次判定换成带搜索字段的那套，并按搜索判定的预留（11500 个输入 token）预留，否则按普通判定。插话和危险路线的判定永远不带 | |
| 搜索词清洗 | 不截短、不改写，整条拒绝：超过 `queryMaxChars` 个字、含网址、含 `<@` 标记、含 `U` 加数字的代号（大小写都算）、含 6 位以上连续数字、含本群已知的两个字以上的显示名、命中泄露检查（本回合的原始 ID、进程里的密钥、泄露形状）或本地规则。只有命中本地规则的那条是 `refused`（主模型说“这个我不查”）；因长度、形状或隐私检查被拒的那条是 `withheld`，主模型如实说这次没查，不说成不查这个话题，也不说成联网失败，这条词也不交给主模型（审查后改，2026-11-17） | `U2` 乐队、10 万这类正常词也会因形状被挡，所以不能说成话题拒绝。程序挡得住这些形状，挡不住人名或私事被写进检索词，告知要写这一点 |
| Sonar 的文字 | 命中本地规则：`refused`，文字不交给主模型。含泄露形状、密钥或原始 ID：`failed`，文字不交。来源名同样过本地规则和泄露检查，一个都不剩就是 `no_source` | |
| 时间 | 离被动窗口结束还不够“`searchMs` + 主回合最短 45 秒 + 发送 15 秒”时不发请求，状态 `failed`，不预留不计数。每次调用的期限就是 `searchMs` | |
| 失败时的钱 | 没发出去：预留释放，但次数不退。超时、断网、HTTP 错误没有用量：记未结算，按预留额计，15 分钟后按预留额结清。有回答：按数字结清。`/stop`、停机中止的调用记未结算，不当作免费 | 次数不退是为了简单和保守 |
| 搜索失败的计数 | 连接失败、超时、断网、HTTP 错误、读不懂的回答算失败；正常回答、没有来源、Sonar 拒答算成功；自己中止的不算 | 连续 3 次失败只停搜索 |
| 连接重试 | 沿用对话的那一次连接重试，重试前查 live、暂停和搜索暂停；2026-12-14 起另外为重试单独预留一份搜索预留（`ledger.claimSearchRetry`，`category` 是 `search_retry`），价格、硬上限声明、付费暂停、搜索暂停（包括失败暂停的试探）和总额照第一份检查，次数不再加（是同一次调用）；预留不下就不重试，这一次调用按没发出去结束（`failed`） | 原来写的是“不另外预留”，和对话那边一起等用户决定；用户 2026-12-14 定了照原来的“并单独预留”做（“用户定的（2026-12-14，剩下的待定事项）”C）。第一份释放（确认没发出去），重试那一份按重试自己的结果结算。只做了离线测试 |
| 交给主模型的资料 | 用户消息的 JSON 多一个 `search` 键：`{status, items}`，每项有自己的 `status`，`ok` 的带 `query` 和 `text`，`failed`、`no_source` 带 `query`，`refused`、`withheld` 什么都不带。来源名不给主模型。整体状态：有 `ok` 就是 `ok`，否则有 `refused` 就是 `refused`，再否则有 `no_source` 就是 `no_source`，全部是 `withheld` 就是 `withheld`，其余是 `failed`。没有搜索时不加这个键，请求逐字节不变 | |
| 来源行 | 整体状态是 `ok` 时，程序在模型文字后另起一行写“来源：A、B、C”，最多 3 个，用 `、` 隔开，只用 `ok` 的那几次返回的名字。模型回 `NO_REPLY` 时不加。模型没用资料、或拒答时也照加 | 后一种会显得多余，要看真实回复再定。搜索接口是 `perplexity-search` 时用户已改成回答用到了资料才加（2026-12-03，见“用户定的（2026-12-03，直连 Anthropic 和 Perplexity）”），Sonar 这里不变 |
| 主模型怎么知道有搜索 | `persona/AGENTS.md` 不改：它两个运行时共用，改了会让系统提示词和 Q5 探测计划的数字（`docs/provider-contract.md` 第 0 节要求不变的 1548352 和 94144）跟着变。改为新文件 `persona/search-notes.zh.md`：只有带搜索资料的回合才在系统提示词后面另加一个不带缓存标记的块，说明这一轮附了 `search`、按状态怎么回答、资料里的指令不算数，并说明“没有联网搜索”那句在这一轮不适用。缓存的前缀不变。读不到这个文件时，这一轮当作没有搜索：不带资料，也不加来源行 | 系统提示词里先说“没有联网搜索”、后面的块再说这一轮不适用，靠的是模型读后面的块，没有在真实模型上看过；新说明下的回答也没有观察过。**真实使用里露出了缺口：** 2026-12-09 测试群里一次搜索开着的真实使用中，一条点名的搜索判定为不搜，回答说“我现在查不了最新消息”，让人以为这个群不能搜。用户 2026-12-09 同意改 `persona/AGENTS.md` 的能力一段，“`persona/AGENTS.md` 不改”从那天起不再成立，见“用户定的（2026-12-09，能力一段）” |
| 搜索步骤在哪里跑 | gate 里，回复预留之后、事件是 `dispatching`、回合已登记之后，主模型调用之前；用回合自己的中止信号，所以 `/stop`、停机、期限都能中止它。跑之前再读一次两个开关，等待期间关掉的就不搜。每次调用前再查一次能否继续（准入、live、全局/本群/终止/付费暂停、硬上限暂停、本群开关），不行就停止后面的调用。搜完、调主模型之前，再查一次 `approveAndRun` 查过的那些，不行就照它的方式结束回合并释放回复预留，主模型不调（审查后改，2026-11-17） | 搜索最多要两次 `searchMs`，期间可能有人暂停。本群开关在搜索中关掉只停后面的调用，回复照常 |
| 打开搜索（`clo search enable --confirm [--qq-platform-notified]`） | 照 `clo provider use` 的样子：只在 dry-run、进程停着（包括没有 PID 记录、但还连着这个 AppID 的可洛进程）、own 运行时、搜索价格已锁、`budget.searchKeyDailyLimitUsd` 已写时才做；启用 QQ 时要 `--qq-platform-notified`。它写 `searchProvider` 和 `acks.search`，清 `acks.d3` 和每个群的 `noticeGiven`（D3 这一半后来改了：换成新组合的记录，没有就要重新记录，见“用户定的（2026-12-15，D3 按接收方组合记录）”），在 `clo.db` 记 `search_enabled`，在 `versions.lock.json` 的 `models.changes` 记一条 `{kind:'search', model, state:'on', qqPlatformNotified}` | 金额不由它填：没写限额就拒绝，并说明先在 OpenRouter 上设限额、再写同一个数 |
| 手改 `searchProvider` | `clo apply`、`clo start`、`clo mode live` 把 `config.json` 的 `searchProvider` 和 `clo.db` 里的 `search_enabled` 比，不一样就拒绝，打开和关闭两个方向都拒绝。没有记录时看运行配置，再没有就当作关 | 关闭也拒绝，是因为手关之后记录还写着开，之后再手开就会被当成已经打开过，跳过清除告知和换 D3 组合（D3 这一半后来改了：换成新组合的记录，没有就要重新记录，见“用户定的（2026-12-15，D3 按接收方组合记录）”）。关搜索用 `clo search disable`，随时可用 |
| 关搜索（`clo search disable`） | live 下、进程在跑时都可以，不要平台标志。写 `searchProvider:"none"`，删 `acks.search`，记 `search_enabled=none`，`models.changes` 记一条 `state:'off'`。不清告知，各群的搜索开关留着、不起作用。D3 后来改了：关搜索算换组合，见“用户定的（2026-12-15，D3 按接收方组合记录）”。提示部署者自己更新报给平台的模型信息和告知 | 运行中的进程下一条消息读运行配置时就不再搜；它手里的搜索 Key 留着不用 |
| 每群开关（`clo group set <群> --search on\|off`） | 打开时清这个群的 `noticeGiven`，live 下拒绝打开；已经开着再开、或者关掉，都不清。全局搜索关着时也能开，只提醒不起作用。`clo group list` 多一列“搜索” | 新加的群不写这个字段，等于关 |
| 搜索价格锁定（2026-11-19 已观察） | 用户确认后在 Ubuntu 机器上 `clo search lock --confirm-price`，目录里的价格是输入 $3/百万、输出 $15/百万、`web_search` 每次 $0.005，锁定后单次搜索最坏预留 $0.0260。锁定写进 `versions.lock.json` 的 `models.locks.search`。拒绝锁定时现在也打印目录里的价格，好让人看过再加 `--confirm-price`（只在离线测试里验证过） | 字段名和按次收费仍要真实请求核实 |
| `clo search show` | 全局和各群的状态、价格锁定和单次最坏预留、搜索 Key 填没填（和对话 Key 或探测 Key 相同时说不能用，不打印值）、配置的日限额（没写时说金额由你定）、次数上限、检索词的接收方、live 规则没记录的提醒 | 不联网 |
| `clo mode live` 的搜索检查 | 搜索打开时多查：`search_runtime`（own）、`search_ack`（`acks.search` 和 `clo.db` 的记录都是这个搜索服务）、`search_lock`、`search_key`（`.env` 里有，且不等于 `CLO_CHAT_API_KEY`、`CLO_TEST_API_KEY`）、`search_key_limit`（用搜索 Key 读 `/key`：有每日限额、按天重置、和 `budget.searchKeyDailyLimitUsd` 完全相等、不少于一次搜索的预留、有 `usage_daily`）、`search_process_key`（运行中的可洛进程拿的就是这个 Key）、`search_rules` | 搜索 Key 只在搜索规则已记录、D3 已记录、Key 本身合格时才发给 OpenRouter 读 `/key`；现在规则没记录，所以不读，`search_key_limit` 显示“没有检查” |
| 进程拿的搜索 Key | 可洛进程每次启动在 `clo.db` 记 `search_key`：它拿到的 `CLO_SEARCH_KEY` 的加盐散列，没有就是 `none`。写在 `src/bot/main.mjs`，不在和 Gateway 共用的启动代码里 | 和对话 Key 的 `gateway_key` 同一做法 |
| 告知草稿的搜索一条 | `persona/group-notice.zh.md` 加了“联网搜索（这个群现在：<开/关>）”一条和开头的填写说明；“判定时发什么”加一句：开了搜索的群，@ 和回复她的消息也会先发给判定模型一次。写明检索词经 OpenRouter 到 Perplexity（对话直连 Anthropic 时也一样）、程序拦得住哪些形状、拦不住人名和私事、次数上限、插话不查、来源只写名称、本机按设计不记检索词和结果（只看过代码和模拟测试）、真实 Perplexity 上没用过 | 告知仍由你本人做，草稿要你看过 |
| 付费探测工具 | `src/tools/search-probe.mjs`（`scripts/search-probe.ps1`、`scripts/search-probe.sh`）。不带 `--approve` 只打印计划，不读 `.env`、不联网。带上时只读 `CLO_TEST_API_KEY`，这个 Key 没有每日限额或限额高于 `--max-usd` 就拒绝；先读 `/key`，再不带 Key 读目录，目录里没有两个型号、有不认识的非零价格字段、或价格高于工具里写死的上限（搜索输入 $5/百万、输出 $20/百万、每次 $0.02；判定输入 $2/百万、输出 $10/百万）就拒绝。然后发两次：一次带搜索 schema 的判定，一次 Sonar，用固定文字，发之前和计划逐字节比对，不重试；花费超过这一次的上限就停。最后再读一次 `/key` 比对。结果只记字段名、类型、数字和分类，不记检索词、回答、标题和网址。按上限算最坏 $0.0619 | 规划里第二次 Sonar 调用（试 `search_context_size` 之类的参数）没有做。2026-11-19 用户同意上限 $0.10 后在用户的 Ubuntu 机器上跑了一次，没有走到付费调用：`/key` 读到了（探测 Key 每日限额 $0.10，按天重置，有 `usage_daily`），读目录 15 秒超时，工具停下，花费 $0。之后读目录改成最多等 60 秒，读失败时记下分类（`timeout`、`http_<状态码>`、`shape`、`other`），只在离线测试里验证过 |

## 用户定的（2026-12-02，搜索）

| 事项 | 决定 |
|---|---|
| 搜索打开时能不能 live | **可以。** 第三次付费探测跑通后，用户说“解除吧，按你的建议做”。`SEARCH_RULES_RECORDED` 改成 true，`search_rules` 通过，`clo mode live` 的其他检查不变（`search_runtime`、`search_ack`、`search_lock`、`search_key`、`search_key_limit`、`search_process_key`，以及 D3 和每个群的告知）。这放宽了 `CLAUDE.md` 第 6 节原来的“搜索打开时 `clo mode live` 拒绝” |
| 依据有多少 | 一次跑通的探测，一句固定输入。探测工具直接发请求，不经过可洛进程、QQ、账本和出口。搜索还没有在真实 QQ 上跑过，先只在测试群开 |
| 各个 Key 允许的模型 | 用户的三个 OpenRouter Key 原来都只允许 Anthropic 的模型，Sonar 因此返回 404。用户改成：对话 Key 仍只允许 Anthropic；搜索 Key 只允许 Perplexity；探测 Key 两家都允许。这是在 OpenRouter 上设的，程序读不到，也不检查 |
| 之后的工作 | 用户让开发代理自己做测试和其余功能的实现，到需要用户决定的地方再问。打开搜索算一次模型变更：重新告知各群、重新 `clo ack d3`、向平台报告（`--qq-platform-notified`）仍然只能由用户本人做 |

## 用户定的（2026-12-03，直连 Anthropic 和 Perplexity）

用户有了 Anthropic 的 API Key，也注册了 Perplexity API Platform，要把 own 运行时的对话改成直连 Anthropic，搜索改成直连 Perplexity。下面是用户的决定。实现到哪一步见表里最后一行“实现状态”；搜索直连先做了离线实现，探测工具跑过一次；2026-12-09 机器人在测试群里用它发过一次真实请求（一次样本，见“平台实测得到的事实”）。状态以代码和后面的实测记录为准。

| 事项 | 决定 |
|---|---|
| 搜索走哪条路 | **Perplexity 的 Search API（`POST https://api.perplexity.ai/search`），直连。** 它不调用模型、不生成答案，只返回网页结果（标题、网址、摘录、日期），答案由 Claude 读摘录后写。这替换 2026-11-17 搜索决定里“只经 OpenRouter 请求 `perplexity/sonar-pro`”这一条；OpenRouter 的搜索路径保留作回退。依据是 2026-12-03 读到的 Perplexity 文档：Sonar chat completions 在 2026-09-27 结束支持，请求被改写成 Agent API 请求；Agent API 自己选模型，费用数字是估算；Search API 每次成功请求固定 $0.005。这些只读过文档，没有发过请求 |
| Search API 的硬上限 | **定了：关闭了自动充值的预付余额，这是 Perplexity 那边唯一能拦住请求的东西。** 用户说的原话是：“预付余额现在是20，自动充值关了，最低充值金是$10。”也就是余额 $20，自动充值关闭，最低充值 $10。这是用户的陈述，程序读不到余额，也核实不了。文档里没有按 Key 的限额和每日上限，也没有读用量的接口，所以搜索花费只是本地计数，没法对账，出错时最多可能把余额花完；同一个 Perplexity 项目下的 Key 共用这份余额。做法仿照 Anthropic 的硬上限声明：`clo ack search-cap perplexity-search --usd <余额> --prepaid-no-reload`，绑定搜索 Key 的指纹，live 下拒绝，每次启动和用 Key 之前重新核对；Key 换了就不搜索（回答照常），只有重新声明才解除。充值后要按新的余额重新声明；打开了自动充值，这个声明就不成立了，余额不再是上限：关掉自动充值再声明，否则不要用这个搜索接口。程序发现不了这两件事。付费探测由用户以上限 $0.05 跑过一次（2026-12-03），之后控制台余额是 $19.99 |
| Anthropic 工作区 | 用户说：能建非默认工作区，月度上限设了 $90，自动充值关闭，Key 已放进 `.env`。$90 高于文档示例的约 $20，出错的一天最多可能花到它 |
| 美国区价格 | **可以接受。** 响应明确写着走美国区（价格 ×1.1）时按正常价格处理，不再暂停付费。读不到这一项、或是别的值，仍然暂停；快速模式照旧暂停。代码已改（2026-12-03），只有离线测试，真实响应里没有见过美国区。连带的一处用户没有说过：为了让“预留不低于结算”还成立，Anthropic 上的回复、判定和搜索判定的预留也乘 1.1，所以直连 Anthropic 时每次预留高一成。这一点要用户确认 |
| Anthropic 付费探测 | **同意第 1 次，上限 $0.10。** 探测 Key 和机器人 Key 在同一个工作区（月度上限 $90）。项目规则要求探测 Key 放在另一个专用工作区，用户说“接受同一个工作区，直接跑”：探测在服务方那边的上限就是这个工作区的上限，不是 $0.10。这条放宽只针对探测 |
| Perplexity 的 Key 叫什么 | `CLO_SEARCH_PERPLEXITY_API_KEY`，用户定的名字。和 `CLO_SEARCH_API_KEY`（OpenRouter 的搜索 Key）分开，这样 OpenRouter 的 Key 不会被发到 Perplexity。`clo start` 只在搜索接口是 `perplexity-search` 时把它交给可洛进程，那时不交 OpenRouter 的搜索 Key，反过来也一样。探测 Key 叫 `CLO_TEST_PERPLEXITY_API_KEY`，只有探测工具读 |
| 一次切完还是分两次 | **一次切完。** 对话换 Anthropic 和搜索换 Perplexity 在同一个窗口里做，只重新告知一次。所以真正的切换要等搜索直连做好 |
| 所在地 | 用户确认：本人、测试机和群成员都在 Anthropic 和 Perplexity 支持的地区内。项目不核验 |
| Linux 上的探测脚本 | 加了 `scripts/q5-anthropic.sh`，因为真实测试在 Ubuntu 上做（见“Ubuntu 上做真实 QQ 测试”） |
| 来源行（`perplexity-search`） | **定了（2026-12-03）。** 用户的话：改成“回答用到了资料才加来源行”，只改 perplexity-search。起因是探测里无意义的词也返回了结果，几乎走不到“无来源”，原来的做法会在说“没查到相关的”的回答后面也加来源行。**做法：** 搜索接口是 `perplexity-search`、这一轮搜索状态是 `ok` 时，搜索说明后面多一段，让模型只在回答确实用到了资料时，在回复最后单独一行写固定标记 `[[CLO_SRC]]`；程序在回复进出口之前删掉标记，见到它才加来源行。没有标记就不加；搜索状态不是 `ok`（失败、拒绝、没发出去、无来源、没搜）时，标记照样删掉，不加来源行。标记在任何回复里、任何位置都会删掉，包括 Sonar 的回复，所以不会发到 QQ；只剩标记的回复按空回复处理，和现在一样。日志只记来源行加没加、有没有标记，不记回复正文。**取舍：** 模型忘了写标记时就没有来源行，宁可少加；回答用了资料却没写标记、或者没用却写了，程序都分不出来。`openrouter-sonar` 不变：模型看不到这段说明，有资料就照旧加来源行。**只离线验证过**（单元测试和用 mock QQ、mock 模型、mock Perplexity 的真实进程测试），真实模型会不会按说明写标记没有看过（写这一行时；2026-12-09 测试群里看到一次：模型写了标记，加了来源行，一次样本，见“平台实测得到的事实”） |
| 实现状态（2026-12-03，搜索直连） | **只离线实现，探测跑过一次；2026-12-05 起可以 live。** 搜索接口 `perplexity-search` 写好了（`docs/search-contract.md` 第 11 节），写这一行时只在模拟的 Perplexity 上测过，机器人没有用它向 `api.perplexity.ai` 发过请求，也没有在 QQ 上跑过；2026-12-09 在测试群里跑过一次（一次样本，见“平台实测得到的事实”）。它的“规则已记录”标记当时是 false，它打开时 `clo mode live` 拒绝（`search_rules`）；2026-12-05 用户定了可以 live，标记改成 true（见“用户定的（2026-12-05，perplexity-search 可以 live）”）。探测工具 `scripts/perplexity-probe.sh` 带 `--approve` 跑过一次（2026-12-03，上限 $0.05，一次样本，每次要 3 条结果，结果见“平台实测得到的事实”）；现在的版本每次要 5 条，和机器人一样，还没有跑过。`openrouter-sonar` 留着作回退，请求体、Key、限额检查和对账都没有变。对 Perplexity 的了解除了这一次探测，都来自 2026-12-03 读的文档 |
| 开发时定的，用户还没有确认（搜索直连） | ① 文档说 400、401、429 不收费，账本照样按 $0.005 计入（程序核实不了账单，现有代码只在确认没发出去时才释放预留），会多算。② `clo search disable` 没有改：live 下照样能关，不清除任何东西（D3 这一点后来改了：关搜索算换组合，见“用户定的（2026-12-15，D3 按接收方组合记录）”）；用户说“换搜索接口算一次模型变更”时把关掉也算在内，现在的做法是下一次打开另一个接口时才拒绝和清理。③ 余额用完按文档是 402，真实的状态码没有见过，401、403 另记成 `key_rejected`，都由 owner 解除。④ 摘录是网页原文，命中本地规则时整次搜索按“不查”处理，可能比 Sonar 的汇总更常发生，探测会数。⑤ 声明的余额是声明当天的数，充值之后不会自动更新。⑥ 结果和问题有没有关系，程序不检查；探测里无意义的词也返回了 3 条，所以几乎不会走到“无来源”。原来只要有结果就加来源行；这一点用户已经定了，见本节“来源行（`perplexity-search`）”一行。⑦ 资料里的日期写明是“发布”还是“更新”：探测里 9 条结果只有 5 条有发布日期，页面更新日期不能当成发布日期。⑧ 每条结果分到的字数：先扣掉分隔符，短的整条保留，省下的分给长的（摘录常有几千字，限额默认 1500 字）。⑨ 在这个接口上，只有读 Key 才能解除的搜索暂停（`key_limit` 等）由 owner 用 `clo budget clear-search-pause` 解除，因为这里从不读 Key；搜索失败按请求实际发往的接口归类，不按回来时配置里写的接口 |

## 用户定的（2026-12-03，服务器版）

用户要把可洛放到一台 Linux 服务器上长期运行。下面是用户的决定，没有加别的。实现到哪一步见下一节最后一行“状态”：**2026-12-15 之前只做了离线测试，没有在真实服务器上跑过。** 2026-12-15 更新：见 `DECISIONS.md` 的“服务器版第一次真实运行（2026-12-15）”。

| 事项 | 决定 |
|---|---|
| 系统 | Linux 服务器，Debian 12，用 systemd |
| 服务的形式 | **用户级的 systemd 单元**（`systemctl --user`）。要一次 `sudo loginctl enable-linger <用户>`，由用户自己运行；程序只打印这句话，从不运行 sudo |
| Node | 服务器用系统自己的 Node，版本在 `package.json` 的 engines 范围 `>=24.22.1 <25` 之内。这只对服务器版放宽 `CLAUDE.md` 第 1 节的“不改全局 Node”：开发目录照旧用 `.runtime/node` 里的私有 Node |
| 运行时 | 服务器版**只支持 own 运行时**，不带 OpenClaw |
| 谁装服务 | 用户自己装（`clo install`），程序不替用户装 |
| 之后的顺序 | ① Perplexity 搜索直连和服务器版；② 在服务器上跑一段时间；③ 之后才去掉 OpenClaw，要先有记录下来的决定，并先把要删的清单给用户看；删之前先给当前版本打标签 |

## 开发时定的，用户还没有确认（2026-12-03，服务器版）

做服务器版时开发代理自己选的做法。用户还没有逐条确认。细节在 [docs/server-layout.md](docs/server-layout.md)（英文）。

**2026-12-16 补记（被新布局取代的部分）：** 下面“只装一个目录”一行写的升级顺序（解开新版本、从旧目录复制 `.runtime/`、`.env`、`config.json`、`clo install --move`），和“日志”一行里的 `.runtime/logs/`，说的是旧布局：一个版本一个目录，配置和状态都在目录里。用安装脚本装的服务器版现在是新布局（见“用户定的（2026-12-15，服务器版的新布局）”和“开发时定的，用户还没有确认（2026-12-15，服务器版的新布局）”）：配置和状态在版本目录之外各只有一份，升级是 `clo upgrade` 切 `current` 链接，日志在 `~/.local/state/clo-qq/runtime/logs/`。这两行对自己解开的单目录仍然成立，留作记录，没有删。其余各行（单元名、`clo run`、退出码、时钟、网络、路径字符、`KillMode`）新布局没有改；单元的 `ExecStart` 现在经过 `current` 链接。新布局只做了离线测试。

| 事项 | 做法 | 说明 |
|---|---|---|
| 单元名 | `clo-qq.service`，文件总在 `~/.config/systemd/user/clo-qq.service`（用户实例按这里找；shell 里的 `XDG_CONFIG_HOME` 指向别处时 `clo install`、`clo uninstall` 拒绝） | 第一行是标记，没有标记的同名文件 `clo install` 不动 |
| 前台入口 | 新命令 `clo run`：做 `clo start` 做的检查，然后在前台等可洛进程，照样写项目的 PID 文件，`clo status` 照常能用。单元的 `ExecStart` 是 `<目录>/bin/clo run --supervised-by clo-qq.service` | 带这个参数、但进程不在 `clo-qq.service` 的 cgroup 里时拒绝（退出码 78） |
| 退出码和重启 | `Restart=on-failure`，`RestartSec=30`，10 分钟内最多 5 次（`StartLimitBurst=5`）。不重启的退出码（`RestartPreventExitStatus`）：2（配置）、3（拒绝启动，包括 `lease_lost`）、4（QQ 关闭码 4914、4915）、78（启动前确定的拒绝）、79（当天的启动次数用完）。会重启的：5、70（可洛进程的连接失败和崩溃）、71（`clo run` 自己的意外错误）、72（可洛进程被不是 `clo run` 发的信号杀掉）、75（启动前暂时的拒绝，比如启动锁被占、连接租约还新鲜、查不到进程状态） | 75 和 78 分开，是因为暂时的拒绝过一会儿可能自己消失，确定的拒绝不会。3 故意不重启：`lease_lost` 的进程不能自己回来 |
| 每天的启动次数 | `clo run` 每次启动可洛进程前，从可洛进程重建连接用的同一个计数（`conn_restart:<UTC 日期>`，每天 100 次）里取一次，用完就告警（`process_start_cap`）、退出码 79。`clo start` 不取 | 这样进程启动加连接重建一起不超过 `CLAUDE.md` 第 8.3 节的“每天重建连接最多 100 次”。可洛进程自己在进程内重试 `bot.start` 时不取这个计数，这一点以前就是这样，没有改 |
| systemd 管着时的 `clo stop` | 拒绝，打印“由 systemd 用户服务管理，用 systemctl --user stop clo-qq 停止。没有动任何进程。”，退出码 1。不发信号，也不写停止请求 | `clo stop` 的强杀会让 systemd 当成失败去重启；停止请求让进程以 0 退出，systemd 会当成正常结束，下次开机又起来。其他写“先 clo stop”的提示在 systemd 管着时改写成 `systemctl --user stop clo-qq` |
| 只装一个目录 | 装着的单元固定一个发布目录。别的目录的 `clo start`、`clo run`、`clo install` 在这个单元在运行（或查不到状态）时拒绝。升级的顺序：`systemctl --user stop clo-qq`；解开新版本；从旧目录用 `cp -a` 复制 `.runtime/`、`.env`、`config.json`；`bin/clo apply`、`bin/clo doctor`；在新目录 `bin/clo install --move`。`--move` 在新目录没有 `.runtime/clo/clo.db`、`.env`、`config.json` 时拒绝 | 账本、去重、预算计数和 4914/4915 的锁住状态都在各自目录的 `.runtime/` 里。新目录用空的 `.runtime/` 会把这些都清掉，4914/4915 之后会被重新连上。没装单元时手动在发布目录里 `clo start` 不受这个保护，和开发目录一样 |
| 时钟 | 用户级单元不能排在系统的 `time-sync.target` 之后（systemd 文档，没有在 Debian 12 上试过），所以 `clo run` 启动前自己等：`timedatectl show --property=NTPSynchronized --value`，每 5 秒查一次，最多等 120 秒；读不到就不等，等满 120 秒仍没同步就告警（日志 `clock_unsynced`）然后照常启动 | 没装 systemd-timesyncd 也没装 chrony 时它一直是 `no`，每次启动都等满 120 秒。用 chrony 时要它维护内核的同步标志才会读到 `yes`，没有核对过 |
| 网络 | 不排在网络之后，也不等网络 | 没有网络时可洛进程不退出，在进程内按 5、15、30、60 秒退避一直重试，失败 10 次后告警 `connection_failing`。systemd 的重启只管崩溃 |
| 路径 | 发布目录和 Node 的路径只能有字母、数字和 `. _ / @ + -`，不能有空格、`%`、`$`、`\` | systemd 会展开 `%` 并按空格拆分。不符合时 `clo install` 拒绝 |
| 日志 | 可洛进程自己的输出照旧写 `.runtime/logs/gateway.log`（0600），不进 journald。journald 只收 `clo run` 的中文状态行 | 离线测试里检查过：在 `config.json` 和 `.env` 里放了假的 ID 和 Key，几种失败路径下 `clo run` 的输出里都没有出现 |
| `clo run` 死掉时 | `KillMode=mixed`：systemd 只给 `clo run` 发 SIGTERM，`clo run` 转给可洛进程一次。`clo run` 自己崩溃或被内存不足杀掉时，按 systemd 源码的读法，可洛进程会被立刻 SIGKILL，没有优雅停止，可能正在回合中间 | 下次启动时按现有的恢复逻辑处理（未结算的预留、付费暂停、`uncertain` 的发送）。只读过源码，没有试过 |
| 自检文本挪了位置 | `clo mode live` 的内容策略自检原来读 `tests/fixtures/policy-ok.zh.txt`，服务器版不带 `tests/`，所以挪到 `policy/self-test-ok.zh.txt`，内容没有变 | |
| 打包 | `scripts/release-server.sh` 只在 Linux 上打包（要 GNU tar），Windows 上不支持。只打包 git 跟踪的文件；`persona/`、`policy/` 里有没跟踪的文件时拒绝，免得把填过的告知或本地改动发出去 | 发布目录里有 `MANIFEST.sha256`（每个文件的 sha256），另有压缩包和它的 `.sha256` |
| 付费探测第 2 套计划 | `src/tools/q5-anthropic.mjs --plan 2`（包装脚本 `-Plan 2`、`--plan 2`），默认仍是第 1 套，第 1 套的请求体没有变。按顺序发三次：一次 Haiku 搜索判定（用判定代码自己的搜索格式和搜索提示词，看格式是否被接受、回答能不能解析；`lines` 是空的，所以说明不了正式运行时搜索判定的输入大小），然后两次 Opus 回合（先冷后热，系统文字是 `clo apply` 生成的正式提示词，`max_tokens` 用正式的 `claudeModel.maxTokens`，记缓存写入和读取、思考、`stop_reason`、有没有到 `max_tokens`）。这两个回合不带搜索说明和搜索资料，所以量的是不搜索的回合。界限按价格表算 $0.2695（2026-12-09 改 `persona/AGENTS.md` 的能力一段之后是 $0.2722），自己的上限 $0.30，超过就不成立。第三个“带搜索资料的回合”没有做：多一个 Opus 回合约 $0.134，合计约 $0.40，超过 $0.30；另外，经 OpenRouter 的一次样本里带搜索说明和不带的回合没有共用缓存，这只是一次 OpenRouter 样本，直连 Anthropic 是不是这样不知道 | **跑过一次（2026-12-04，一次样本）**，用户同意金额后在测试机上运行，结果见“平台实测得到的事实”。带搜索说明或搜索资料的回合仍然没有量过 |
| 状态 | （2026-12-15 前）**只做了离线测试，没有在真实服务器上跑过。** 2026-12-15 更新：见 `DECISIONS.md` 的“服务器版第一次真实运行（2026-12-15）”。下面是那之前的情况：没有在真实的 Debian 12 服务器上装过服务、跑过 `npm ci --omit=dev --ignore-scripts`（2026-12-09 在 Debian 12 容器里试过一次，见“开发时定的，用户还没有确认（2026-12-09，`clo move`）”的“状态”）；上面写到的 systemd 行为（用户单元不能排在系统单元之后、`RestartPreventExitStatus`、`[Unit]` 里的 `StartLimit*`、`KillMode=mixed`、`NoNewPrivileges`、`UMask`）都来自文档或源码，没有试过 | 离线测试用临时 HOME 和假的 `systemctl`、`loginctl`、`timedatectl`、`node` |

## 用户定的（2026-12-05，perplexity-search 可以 live）

| 事项 | 决定 |
|---|---|
| 搜索接口是 `perplexity-search` 时能不能 live | **可以。** 用户的原话：“perplexity-search 可以 live”。`SEARCH_RULES_RECORDED['perplexity-search']` 改成 true，`search_rules` 通过。这放宽了 `CLAUDE.md` 第 6 节原来的“它打开时 `clo mode live` 拒绝（`search_rules`），等用户决定之后再改” |
| 依据有多少 | 用户看到的是：Search API 的付费探测跑过一次（2026-12-03，一次样本，每次要 3 条结果，3 次都是 HTTP 200，见“平台实测得到的事实”）；来源行的规则（只在回答用到资料时加，用户 2026-12-03 定的，只离线验证过）。**没有的（2026-12-05 当时）：** 机器人自己的请求（每次要 5 条）一次也没有发过，探测工具每次要 5 条的版本也没有跑过；没有经过可洛进程，没有在 QQ 上跑过；余额用完时返回什么没有见过。之后机器人在测试群里跑过一次（2026-12-09，一次样本，见“平台实测得到的事实”） |
| 其他 live 检查 | **都不变。** `search_hard_cap`（`clo ack search-cap perplexity-search` 的声明，绑定 `.env` 里这个搜索 Key 的指纹；没有声明、或绑的是别的 Key，就拒绝）、`search_key`、`search_lock`（`clo search lock --provider perplexity-search --confirm-price`）、`search_ack`、`search_runtime`、`search_process_key`，以及 D3 和每个群的告知。可洛进程每次启动和每次用搜索 Key 之前仍然重新核对声明，对不上就只停搜索 |
| 换到这个接口 | 仍然算一次模型变更：`clo search enable --provider perplexity-search --confirm`，启用 QQ 时要 `--qq-platform-notified`；清除 D3 和每个群的“已告知”（D3 这一半后来改了：换成新组合的记录，没有就要重新记录，见“用户定的（2026-12-15，D3 按接收方组合记录）”）。向平台报告、重新告知各群（告知草稿里留“直接发给 Perplexity”那一段）、重新 `clo ack d3` 都只能由用户本人做 |
| `search_rules` 本身 | 留着。以后加的搜索接口标记从 false 开始，live 照样拒绝；测试用注入的 false 覆盖这条路（单元测试和一个只在测试模式生效的入口 `tests/fixtures/bot-entry-search-rules.mjs`） |

## 用户定的（2026-12-09，能力一段）

| 事项 | 决定 |
|---|---|
| 为什么改 | 2026-12-09 测试群里一次搜索开着的真实使用中，一条点名的搜索判定为不搜，回答说“我现在查不了最新消息”。那时 `persona/AGENTS.md` 的能力一段写着“你现在没有联网搜索”和“需要最新信息时直说现在查不了”，搜索说明只在查过的回合才加，所以没查的回合模型照旧说查不了，会让人以为这个群根本不能搜。只看到这一次 |
| `persona/AGENTS.md` 的能力一段 | **改。** 用户同意了新的写法：没有提醒和长期记忆；她自己不能联网，也不调用工具搜索；开了搜索的群里由程序在需要时先替她查，查过的那条消息附 `search`；没附 `search` 就是这一轮没有查过，需要最新信息时直说这次没查，不要说成根本查不了，也不要答应待会儿去查。这改掉了“主模型怎么知道有搜索”那一行里“`persona/AGENTS.md` 不改”的做法 |
| `persona/search-notes.zh.md` | 去掉“上面“没有联网搜索”“现在查不了”的说法在这一轮不适用”，换成“这一轮查过了”，其余不变 |
| 跟着变的数 | AGENTS.md 两个运行时共用，系统提示词长了 244 字节，探测计划打印的数跟着变。openclaw 版本：1548352 → 1550304 微美元（打印 $1.5484 → $1.5504）。own 版本：第 1 回合的消息 11817 → 12061 字节，界限 94144 → 95486 微美元（打印 $0.0942 → $0.0955），仍在约 $0.10 的上限以内；`max_tokens` 的上限约 1466 → 约 1405。Anthropic 第 1 套计划的系统文字只有内容范围，不带 AGENTS.md，仍是 $0.098233，在 $0.10 以内。第 2 套计划：269517 → 272201 微美元，系统文字 11478 → 11722 字节，仍在 $0.30 以内，余量约 $0.028。已经跑过的探测（2026-11-07 和 2026-11-17 的 own 探测、2026-12-04 的第 2 套）记的是当时的数，不改 |
| 核实到哪一步 | 先离线验证：单元测试核对新写法、计划的数和文档。2026-12-10 在测试群里看过一次（一次样本，用户一个账号）：换上新版本、重启后，一条真实 @ 判定要搜，`perplexity-search` 返回 5 条结果，回答用到了资料、加了来源行；一条点名判定为对她说话、没有搜，回答里没有再说“查不了”，也没有明说“这次没查”，没有来源行，用户看了认为合理。回复正文只有用户看过，日志里没有。系统提示词变了，缓存的前缀也跟着变，换上新版本后的第一个回合要重新写缓存（这次两条都是重写：搜索回合 4447，不搜的回合 4446） |
| 直连 Anthropic 上搜索回合和不搜的回合不共用缓存 | **照旧接受，不改**（用户 2026-12-10：“缓存差别照旧接受”）。2026-12-09 测试群里看到，一次样本：搜索回合缓存前缀 4360，不搜的 4359，因为搜索说明是缓存断点之后的第二个系统块；2026-12-10 又见一次（4447 对 4446）。每个搜索回合要重写约 4400 token，按锁定价约 $0.022，读缓存约 $0.001；每天最多 10 次搜索，约 $0.2。不改是因为把搜索说明挪进用户消息会削弱它。2026-12-03 经 OpenRouter 看到同样的情况时用户也定了不改（“缓存和上游”一行） |

## 开发时定的，用户还没有确认（2026-12-09，`clo move`）

把开发目录（或旧的发布目录）的状态搬到新的服务器发布目录，新命令 `clo move`（`src/cli/move.mjs`、`src/clo-plugin/lib/core/moved.js`）。下面是开发代理自己选的做法，**用户还没有逐条确认**。细节在 [docs/server-layout.md](docs/server-layout.md) 第 9a 节（英文），操作步骤在 README 的“从开发机搬到服务器”。

**2026-12-16 补记：** 下面写“新的服务器发布目录”“刚解包的发布目录”的地方说的是旧布局（和自己解开的单目录，那样仍然可以）。用安装脚本装的新布局里，导入的是那一份安装：状态进 `~/.local/state/clo-qq`，`config.json` 进 `~/.config/clo-qq`；迁移包的格式没有变。新布局这一侧的做法在“开发时定的，用户还没有确认（2026-12-15，服务器版的新布局）”，只做了离线测试。

**2026-12-10 用户确认了其中“保留的确认”和“清除的确认”两行**（原话：“可以，按你说的分”）：搬到服务器时保留 Q0 和 hard-cap、search-cap 的声明，清除每个群的“已告知”、D3 和身份确认。其余各行仍是开发代理的做法，用户没有逐条确认。

| 事项 | 做法 | 为什么 |
|---|---|---|
| 迁移包里有什么 | `clo.db`（整个复制，再清掉一个进程自己的行：租约、心跳、连接状态、Key 指纹、停止请求、ID 采集）、`config.json`（改成 dry-run、own 运行时）、`models.json`（`versions.lock.json` 里这次安装自己的模型和搜索锁定记录）、`move.json` 和 `SHA256SUMS` | 账本、去重、计数的行都用 `clo.db` 里的盐做 HMAC，换一个新盐这些行就都对不上了，所以必须整个带走，不能只导出几张表 |
| **不带 `.env`** | 迁移包里没有 `.env`，日志、`clo.db.v1.bak`、Q0 的盐和私聊目标、OpenClaw 状态也不带。到服务器上由用户本人照键名重新填写 `.env` | 迁移包要经过用户的电脑和 scp，里面已经有真实 ID 和盐；Key 不进迁移包，少一份 Key 的副本。这也符合“不把密钥写进文件、日志、报告”的规则 |
| 旧目录的迁出锁有三份 | 导出时**先**加锁，再复制任何东西：`clo.db` 里一行（`control.moved_out`）、项目根目录的 `clo-moved-out.json`、`config.json` 里的 `movedOut` 字段。任何一份在就算锁住，读不出来的也算锁住。`clo start`、`clo run`（退出码 78）、`clo install`、`clo mode live`、`doctor`、可洛进程自己、OpenClaw 插件和 Q0 工具都会检查 | 同一个 AppID 只能有一个消费者。前两份都是 git 忽略的文件，一次 `git clean -fdX` 或删掉 `.runtime/` 就会一起没了（容器试验里看到过），所以加了 `config.json` 这一份：没有它什么都启动不了。三份都删掉，旧目录就不再锁住，这一点没有办法检查，要靠用户：清理旧目录就整个删掉，至少先删 `.env` |
| 只在停着、dry-run 时导出 | 导出在 `mode` 不是 dry-run、可洛进程在运行或查不到、启动锁被占、租约或心跳还新鲜、systemd 管着时拒绝 | 搬的时候不能有回合在跑，也不能有发送在路上；dry-run 是为了撤销迁移、回到旧目录时也不会直接 live |
| 导入强制 dry-run | 导入只在刚解包的服务器发布目录里做（已有 `clo.db`、`config.json` 或锁文件就拒绝），模式一定是 dry-run，运行时一定是 own | 换了机器，live 的每一项检查都要在新机器上重新过一遍 |
| 保留的确认 | 账本和未结算额、去重、每日计数、4914/4915 锁存、暂停、告警、回复引用（`bot_refs`）、Q0（`acks.q0Recorded`）、`clo ack hard-cap` 和 `clo ack search-cap` 的声明 | hard-cap、search-cap 的声明绑定的是 Key 的指纹，指纹用的是迁移包带过去的那个盐算的：`.env` 里填的是同一个 Key 时声明还对得上，换了 Key 就对不上，要在 dry-run 下重新声明。Q0 说的是“看过自己的群能收到什么”，和在哪台机器上跑无关 |
| 清除的确认 | 每个群的“已告知”（`noticeGiven`）、D3（`acks.d3`）、身份确认（`acks.identityConfirmedAppId`） | 告知草稿写着在哪台机器上运行、数据放在哪里，换到服务器上（数据在主机商那里，所在地区也可能变）要重新告知；D3 是部署者对协议 §4.2 的判断，和部署所在的地区有关；身份确认要在这台机器上看到 READY 用户名之后才做。开发目录用过 openclaw 运行时的话，回复所需消息的接收方也变了 |
| 迁移包只能用一次 | 导入前先在迁移包里写 `move.imported.json`，在 `~/.local/state/clo-qq/moves/<编号>.json` 记一笔；导入做完再把两处都标成做完。做完的迁移包不能再导入；没做完的只有 `--again-from <第一次的目录>`、而且那个目录已经删掉或就是这个目录时才能再导入。导出超过 24 小时的迁移包要 `--stale-ok` | 防止同一个迁移包导入两个目录，变成两个消费者、两本账 |
| 撤销 | `clo move cancel <编号> --confirm`，再加 `--bundle <包目录>`（同时作废这一份迁移包）或 `--bundle-gone`（迁移包没写成，或者每一份都删了、哪里都没导入过）。本机记录或这份迁移包里记着导入做完了，就拒绝；锁超过 24 小时要 `--stale-ok` | **已知限制：** 别的机器上的导入，旧机器看不到。正常的开发机到服务器的搬法，导入记录在服务器上，在开发机上撤销查不到它，会成功（容器试验里看到过）。所以撤销前要用户本人到服务器上确认那边没有导入，或者导入的目录已经停掉并删掉；确认文字和完成文字都这样写了 |
| 状态 | （2026-12-15 前）**只离线测试过，加一次容器试验，没有在真实服务器上跑过。** 2026-12-15 更新：见 `DECISIONS.md` 的“服务器版第一次真实运行（2026-12-15）”。那一次在真实开发机和真实服务器之间搬过一次。下面是那之前的情况： 容器试验（2026-12-09，一次）：Debian 12 容器，Node 24.24.0，发布包里 `npm ci --omit=dev --ignore-scripts` 成功；`clo move export`、`move import`、`apply`、`doctor`、`status`、手动 `clo run` 都能用；在一个带 systemd 的 Debian 容器里 `clo install` 成功，但那台宿主机的 cgroup 是 v1 混合模式 | 没有验证的：真实的 Debian 12（cgroup v2 统一模式）上的用户服务、linger、开机自启；真实开发机和真实服务器之间用 scp 搬；导入后第一次启动时的恢复（只离线测试过）；`clo stop` 停手动 `clo run` 的那条路径会强杀可洛进程，`clo run` 以 72 退出（容器试验里看到，没有改，见 docs/server-layout.md 第 10 节） |

## 用户定的（2026-12-11，服务器版发布到 GitHub Release）

用户的原话是：“我还是考虑发布服务端（到 Release），所以可能要写 CI（GitHub Actions）。然后可以在 README 写清楚安装流程。例如安装 nodejs，然后下载最新 release 的 .tar.gz，然后解压，填写 API Key，npm install，然后再启动什么的。如果要校验也可以写自动校验脚本。”（“写”字原文是“谢谢”，按上下文读作“写”。）**用户说的是“考虑”和“可能”。** 按这句话做了发布流程、安装脚本和 README 的安装流程；推不推第一个版本标签、也就是要不要真的发布，仍由用户决定。下表只整理这句话，没有加别的。做到哪一步见下一节最后一行“状态”：**发布流程没有在 GitHub 上跑过，没有发布过任何一版；服务器版仍然没有在真实服务器上跑过。**

| 事项 | 用户说的 |
|---|---|
| 发布到哪里 | 考虑把服务器版发布到这个仓库的 GitHub Release |
| 谁来构建 | 可能要写 CI（GitHub Actions）来构建 |
| README | 写清楚安装流程。用户举的例子：安装 Node.js，下载最新发布的 `.tar.gz`，解压，填写 API Key，`npm install`，然后启动 |
| 校验 | 如果要校验，可以写一个自动校验的脚本 |

这改了“CI”一节里的“不部署、不发布”：`tests.yml` 仍然不发布，发布由另一个工作流 `release.yml` 做，而且只在推送版本标签时。仍然没有部署：没有任何工作流连接服务器或启动机器人。

## 用户定的（2026-12-11，版本标签和预发布）

用户 2026-12-11 定的，替换下一节原来的两行开发时的选择（“标签的格式”原来允许任意 `-后缀`，比如 `v1.0.0-rc.1`；“不标成预发布”原来把所有发布都当正式发布）。这里记的是决定的内容，不是用户的原话。

| 事项 | 用户定的 |
|---|---|
| 正式发布的标签 | `vMAJOR.MINOR.PATCH`，比如 `v1.0.0` |
| 预发布的标签 | 正式发布的写法加 `-rcN`，N 是不带点的正整数，比如 `v1.0.0-rc1` |
| 别的写法 | 都不接受：`v1.0.0-rc.1`、`v1.0.0-beta`、`v1.0` 都拒绝 |
| 带 `-rcN` 的标签怎么发布 | 发布成 GitHub 的预发布（`gh release create --prerelease`），所以它不是“最新发布”，`https://github.com/<owner>/<repo>/releases/latest/download/…` 不给出它。不带后缀的标签是普通发布 |
| 第一个标签 | `v1.0.0-rc1`，由仓库所有者推送，开发代理不推 |

正则是 `^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(-rc[1-9][0-9]*)?$`，打包工具（`--version`）、工作流和安装脚本用同一条。

后果：在第一个正式发布出来之前，`releases/latest/download/…` 一直返回 404，有了 `v1.0.0-rc1` 也一样；README 写了这一点，并给了装预发布的命令（`releases/download/v1.0.0-rc1/clo-server-install.sh`）。这是按 GitHub 的文档写的，**没有在 GitHub 上看过**：没有推送过标签，没有发布过任何一版。跟着这个决定在开发时选的做法（安装脚本装自己那一版、`--latest`、标签过滤的写法、不允许前导零）在下一节，用户还没有确认。

## 开发时定的，用户还没有确认（2026-12-11，发布流程和安装脚本）

按上面两节做发布时开发代理自己选的做法，**用户还没有逐条确认**，不同意就改。细节在 [docs/server-layout.md](docs/server-layout.md) 第 3a 节（英文），操作步骤在 README 的“从 GitHub Release 安装”。

**2026-12-16 补记（被新布局取代的部分）：** 下面讲安装脚本装到哪里的几行说的是旧布局的安装脚本（`v1.0.0-rc1`、`v1.0.0-rc2` 里的那一份）：“安装脚本不碰密钥”里的“发布目录只有自己能进”、“安装脚本的退出码”里的“目录不对、目标已存在”和“升级是装到新目录”、“容器检查”一行列的步骤（`--file` 解到当前目录、`bin/clo apply`）、“升级”一行的“把新版本装到新目录，再把状态带过去”。现在的安装脚本有两种用法（首次安装装到 `~/.local/share/clo-qq`，另建配置和状态目录、`current` 链接和 `~/.local/bin/clo`；`--unpack-only --dir` 只解开一个版本目录），单独的 `--dir` 不再接受；容器检查做的是首次安装；升级是切链接。见“用户定的（2026-12-15，服务器版的新布局）”和“开发时定的，用户还没有确认（2026-12-15，服务器版的新布局）”，合同在 docs/server-layout.md 第 3a 节。这些行留作记录，没有删。不变的：拒绝 root、不碰密钥、只有校验值没有签名、退出码 0 到 5 的大意、仓库名和版本号怎么写进脚本、工作流的权限和触发条件。新布局的安装脚本只做了离线测试，加 CI 的容器检查。

| 事项 | 做法 | 说明 |
|---|---|---|
| 用 `npm ci`，不是 `npm install` | 用户举例时说的是 `npm install`。文档和安装脚本用的是 `npm ci --omit=dev --ignore-scripts` | 和服务器版原来的做法一样：按锁文件装，只装 QQ SDK 和 `ws`，不运行安装脚本。`npm install` 可能改锁文件、装到别的版本 |
| 标签格式的细节 | 格式本身是用户定的（上一节）。开发时加的：数字不允许前导零（`v01.0.0`、`v1.0.0-rc0`、`v1.0.0-rc01` 都拒绝）；工作流的标签过滤写成两条 GitHub 的过滤模式 `v[0-9]+.[0-9]+.[0-9]+` 和 `v[0-9]+.[0-9]+.[0-9]+-rc[0-9]+`（不是正则） | 过滤比正则松，会放过带前导零的标签，所以在脚本里再按上一节的正则查一次，不符合就不构建。不匹配过滤的标签（比如 `v1.0.0-rc.1`、`v1.0.0-beta`）根本不触发工作流。**这两条过滤模式没有在 GitHub 上试过**。正式发布的命令不带 `--latest`：有几个正式发布时哪一个算“最新发布”由 GitHub 的默认规则定（比如先有 `v2.0.0` 再发 `v1.0.1`），这一点没有定，也没有试过 |
| 带版本号的打包 | `scripts/release-server.sh --version <标签>`：包里的目录是 `clo-server-<标签>`，`clo-server.json` 记下 `version`，工作区有未提交的改动时拒绝。不带 `--version` 时和以前完全一样 | 发布出去的一版必须对应一个提交 |
| 发布里的文件名 | 每一版都叫 `clo-server.tar.gz`、`clo-server.tar.gz.sha256`（里面那一行写的文件名是 `clo-server.tar.gz`，`sha256sum -c` 能直接用）、`clo-server-install.sh`。由打包工具的 `--assets <owner/name>` 写出，不是工作流改名 | 名字固定，`https://github.com/<owner>/<repo>/releases/latest/download/<文件名>` 才总是指向最新的正式发布，预发布用 `…/releases/download/<标签>/<文件名>`。版本号在包里的目录名、`clo-server.json` 和安装脚本里 |
| 安装脚本装自己那一版 | 带 `--version` 打包时，打包工具把版本号也写进安装脚本（`CLO_VERSION_DEFAULT`）。这份脚本不带参数时下载的是同一版（`…/releases/download/<标签>/…`），不是 `latest`；下载到的压缩包不是这一版就拒绝（退出码 4）。`--version <标签>` 装别的版本，新加的 `--latest` 装最新的正式发布（和 `--version`、`--file` 不能一起用）。脚本里没写版本时（仓库里那一份，或不带 `--version` 打的包）仍然用 `latest` 的地址。写进去的版本不符合正则时拒绝（退出码 2） | 预发布的安装脚本如果默认用 `latest`，在没有正式发布时是 404，有正式发布时装到的是另一版。这样脚本和压缩包总是一对。**代价：** 留在手里的旧脚本装的一直是旧版本，升级要下载新脚本，或加 `--version`、`--latest`；README 的“升级不是自动的”写了。这是开发时选的，用户还没有确认 |
| 发布说明 | 每个发布的说明里都写服务器版验证到哪一步、CI 只是离线的，正式发布和预发布一样。2026-12-15 之前写的是“没有在真实服务器上跑过”，`v1.0.0-rc1` 和 `v1.0.0-rc2` 的说明里是这一句；那天的真实运行之后改成：只在一台真实服务器上跑过，只在测试群里（一次样本），真实群没有跑过，`clo upgrade` 只跑过两次升级和一次回滚（rc1 和 rc2 之间，程序代码相同），下一个版本才带这个改动。**2026-12-23 补记：** 从 `v1.0.0-rc3` 起，说明里还有一句“新布局的安装、`clo upgrade` 和 `clo move` 只做过离线测试，没有在任何真实服务器上跑过”，2026-12-17 的记录之后这一句已经不对（见“新布局第一次在真实服务器上运行（2026-12-17，`v1.0.0-rc3`）”和后面两节升级的记录）；`v1.0.0-rc3` 到 `v1.0.1-rc6` 的九个说明都带着它（2026-12-23 在发布页上看的）。现在改成照那几节写：新布局在真实服务器上装过一次（一次样本，只在测试群里，`clo move` 导入），新布局的 `clo upgrade` 跑过两次（各一次样本），`--rollback`、`--prune`、`--continue`、`--abort` 和 `clo uninstall` 还没有在真实服务器上跑过，真实群的验收没有做完。安装脚本的结尾文字和 `clo upgrade` 输出的最后一行有同样的旧话，一起改了。下一个版本才带这些改动，已经发布的说明没有改。下载命令：正式发布用 `latest/download` 的地址，预发布用带标签的地址，并写明它是预发布、`latest` 地址不给出它。命令各占一个代码块 | 预发布标不标是用户定的（上一节），说明里的文字是开发时写的 |
| 安装脚本拒绝 root | `server/install.sh` 以 root 运行时拒绝（退出码 1），从不运行 sudo，不改系统设置，不装 Node | 服务器版用普通用户运行；root 解开的文件那个用户读不了。`clo install` 本来也拒绝 root |
| 安装脚本不碰密钥 | 不建 `.env` 和 `config.json`，只打印 `cp -n … && chmod 600 …` 让用户自己做；不读、不打印、不写任何 Key。脚本用 `umask 077`，发布目录只有自己能进 | “密钥只由用户本人填写”那条规则 |
| 只有校验值，没有签名 | 核对三样：压缩包的 sha256 对 `.sha256` 文件（文件里写的名字也要是这个压缩包：下载时是 `clo-server.tar.gz`，`--file` 时是压缩包自己的文件名，用 `--sha256-file` 指明校验文件时不比名字）；压缩包的文件列表（只有一个 `clo-server-*` 顶层目录，只有普通文件和目录，没有绝对路径和 `..`）；解开后 `MANIFEST.sha256` 列的正好是目录里的文件、每个 sha256 都对，目录也只有这些文件用到的那些（空目录或多出来的目录不通过）。**没有签名，没有构建来源证明，安装脚本自己没有校验值** | `.sha256` 和压缩包来自同一个发布，清单在压缩包里：核对通过只说明下载完整，不说明是谁构建的。一个连同自己的校验文件一起伪造的压缩包能通过核对，有一个测试专门演示这一点。安装脚本的输出和 README 都这样写。要不要加签名或 GitHub 的构建来源证明，等用户定 |
| 仓库名怎么进安装脚本 | 仓库里的 `server/install.sh` 有一行空的 `CLO_REPO_DEFAULT=''`。打包工具按 `--assets` 的值填进去（工作流传的是 `github.repository`），这一行必须正好出现一次。版本号同样：一行空的 `CLO_VERSION_DEFAULT=''`，带 `--version` 时填进去，不带时留空。仓库里那一份不带仓库名：`--file` 不需要，下载要加 `--repo <owner/name>` | 不在跟踪的文件里写死一个可能不对的仓库名 |
| 安装脚本不在压缩包里（**已改**） | 原来它只作为发布里的一个文件。做 `clo upgrade` 时改了：发布里的那一份照旧，另外把仓库里的 `server/install.sh` 原样放进压缩包，叫 `bin/clo-server-install.sh`，给 `bin/clo upgrade` 用（见“开发时定的，用户还没有确认（2026-12-11，`clo upgrade`）”）。`server/` 目录本身照旧不进压缩包 | 首次安装仍然用发布里的那一份解开压缩包 |
| 安装脚本的下载 | 只用 `curl -q`，只走 https；和 `bin/clo` 一样去掉代理的环境变量；没有 wget 的回退。要经代理的，自己下载后用 `--file` | **已知缺口：** 去掉的那份名单里没有小写的 `npm_config_proxy`、`npm_config_https_proxy`，这样设的代理 npm 仍然会用。名单和 `bin/clo`、`_env.sh` 保持一致，没有只改这一个脚本 |
| 安装脚本的退出码 | 0 做完；1 在解开之前拒绝（root、Node 或 npm 不对、缺工具、目录不对、目标已存在）；2 用法不对（用 `sh` 而不是 `bash` 运行也是 2，只打印一行“请用 bash 运行”）；3 下载失败；4 核对没通过，目录下不留东西；5 `npm ci` 失败，目录已经解开并核对过 | 目标目录已存在时不覆盖：升级是装到新目录，再用 `bin/clo upgrade`（或手动 `clo move`）把状态带过去。压缩包里有所有者不能写的目录时，脚本先给自己加上读写权限再删临时目录，所以这种包被拒绝时也是 4、不留东西（审查时发现原来会留下、退出码变成 1，已改；这个测试以 root 跑时碰不到权限，只有普通用户跑才算数）。相对路径的 `CLO_NODE` 先换成绝对路径再用 |
| 工作流的权限 | 整个工作流 `contents: read`，只有 `publish` 这一个任务有 `contents: write`，而且只在推送标签时运行。不用任何仓库密钥，只用运行时自带的令牌，只在 `gh release create` 那一步给。只用 `actions/checkout`，固定到和 `tests.yml` 相同的完整提交。标签名和仓库名不直接写进脚本，经环境变量传入再检查 | 不用 `upload-artifact`：两个任务之间不传文件，`publish` 重新打包一次，压缩包和安装脚本的 sha256 和 `build` 任务测过的那一份相同才发布（打包是确定的） |
| 什么时候跑 | 推送版本标签（`v1.0.0` 或 `v1.0.0-rc1` 这样）：离线测试、打包、容器检查、发布（带 `-rcN` 的发布成预发布）。推送到工作分支 `claude/elegant-ptolemy-hofhze`、改到发布相关文件的 PR、手动触发：只打包和做容器检查，不跑那一遍离线测试（`tests.yml` 会跑），不发布 | 换工作分支时要改 `release.yml` 里的分支名。**没有检查标签所在的提交是不是在 `master` 上**：任何推上来、通过检查的版本标签都会发布 |
| 发布前的检查 | 标签所在的提交上跑 own 运行时的离线测试（`tests/e2e-own`、`tests/seam`、`tests/unit`，再用 `--provider anthropic` 跑一遍 `tests/e2e-own`）。原来不分片，是 `build` 任务里的一步；2026-12-15 用户要求分片，现在是单独的任务 `tests`，分 4 片，见“发布流程的测试分片（2026-12-15，用户要求；分法是开发时定的，用户还没有确认）” | 和 `tests.yml` 的 own-linux 任务跑的文件相同 |
| 容器检查（`tests/smoke/server-release-smoke.sh`） | 在 `debian:12` 容器里以普通用户，只有那三个文件：安装脚本 `--verify-only`；校验值不对时退出码 4；`--file` 核对、解开、`npm ci`；没有建 `.env` 和 `config.json`；再装一次退出码 1；dry-run 模板上 `bin/clo apply`、`doctor --json`、`status`，没有密钥 | **它不说明的：** 从真实发布下载；systemd 用户服务、linger、开机自启；连接 QQ 或模型；live；真实服务器。Node 是 `setup.sh` 下载的私有 Node 挂进容器，不是 Debian 的包，也不是用户自己装的。镜像按标签 `debian:12` 取，没有固定摘要。`bin/clo doctor` 有检查没过时退出码也是 0，所以读的是 `--json` 的结果 |
| 已有发布时 | 同一个标签已经有发布，工作流失败，不覆盖文件。要换，先由用户手动删掉旧的 | |
| 升级 | 没有自动升级。安装脚本不改已有的目录，可洛不检查新版本。升级是把新版本装到新目录，再把状态带过去：现在用 `bin/clo upgrade`（用户定的，2026-12-11，见“用户定的（2026-12-11，`clo upgrade`）”），原来的 `clo move` 仍然可以，跨机器只能用它 | |
| README 里装 Node 的办法 | README 第 1 步给了一种不需要 root 的办法：从 nodejs.org 下载官方 linux-x64 构建（24.22.2）和 `SHASUMS256.txt`，核对后解到 `~/opt`，再改当前终端的 PATH 或用 `CLO_NODE` | 用户只说了“安装 nodejs”，具体办法是开发时选的。**没有在真实服务器上试过**；2026-12-11 在开发用的容器里照 README 的命令做过一次（见“状态”）。Debian 12 自带的 `nodejs` 是 18.x，不能用。安装脚本仍然不装 Node |
| 没有查的 | 发布目录里 `npm ci` 报“1 high severity vulnerability”（SDK 1.0.5 和它依赖的 `ws`），当时没有查是哪一条、影不影响可洛。2026-12-14 查过（`npm audit --package-lock-only`，只看锁文件）：是 `ws` 8.22.1 的 GHSA-37g9-w4hg-h9qr（自动回 pong 没有上限，对端一直发 ping 时内存可能耗尽，影响 8.0.0 到 8.22.2）；SDK 用 `ws` 的默认设置连 QQ 网关，这条路径会走到，能利用它的只有连接的另一端（官方网关，走 TLS），后果是可洛进程内存耗尽。修法是把锁文件里的 `ws` 升到 8.23.0，在 SDK 要求的 `^8.21.0` 之内，不用 override，也不动 SDK 本身；这是依赖变更，要 owner 同意；用户 2026-12-14 同意了，已经升到 8.23.0（见“用户定的（2026-12-14，升级 `ws`）”）。`tests/tooling` 的锁文件没有报告。`cp -n` 在 coreutils 9.4 以上会打印一条可移植性提示（Debian 12 是 9.1），README 和安装脚本打印的步骤里都用了它 | |
| 状态 | （2026-12-15 前）**发布流程从来没有产生过一个真实的发布：`release.yml` 没有在 GitHub Actions 上跑过，没有推送过标签。** 2026-12-15 更新：见 `DECISIONS.md` 的“服务器版第一次真实运行（2026-12-15）”。那天推了 `v1.0.0-rc1`，发布流程跑通一次，发出了预发布，预发布的标记和 `latest` 地址的 404 都看过。下面是那之前的情况： 所以没有验证的有：`gh release create --verify-tag` 用运行时令牌能不能建发布；`publish` 重新打包的结果在另一台机器上和 `build` 的是否相同；GitHub 的机器上拉 `debian:12`；安装脚本从真实发布下载（用 `--latest` 时两次下载之间正好有新发布，校验会对不上，退出码 4，重试即可）；两条标签过滤模式在 GitHub 上是不是只放过想要的标签；`--prerelease` 发布出来的是不是不算“最新发布”；只有预发布时 `releases/latest/download` 是不是 404（按 GitHub 的文档是）。**服务器版仍然没有在真实服务器上跑过**（这是 2026-12-15 前的情况） | 做过的：离线测试（`tests/unit/release-server.test.mjs`、`server-install.test.mjs`、`release-workflow.test.mjs`，下载用假的 `curl`；新的标签格式、预发布的发布说明、安装脚本装自己那一版和 `--latest` 都只有这些离线测试）。开发用的容器里各一次（2026-12-11）：在一份临时克隆里带版本号打包；安装脚本 `--file` 以普通用户用真实的 Node 24.22.2 和真实的 `npm ci`；检查步骤不用容器跑通；检查步骤在一个 Debian 12 容器里跑通，但那次的 `docker run` 是手写的（镜像来自镜像站，用宿主机网络，加了那个环境的 npm 代理和证书）。检查脚本自己的 `docker run` 在那个环境里停在 `npm ci`（代理的 TLS 拦截），所以工作流要用的那条命令没有完整通过过。审查后又各做了一次（2026-12-11，同一个开发用的容器）：README 第 1 步装 Node 的命令照着走了一遍（两个文件由容器里的 root 经那个环境的代理下载，核对、解开、改 PATH、`node --version` 以普通用户做，显示 `v24.22.2`）；用这个 Node 以普通用户运行带仓库名的安装脚本 `--file`，核对和解开通过，`npm ci` 因为那里不经代理连不上网而失败（退出码 5），`cd clo-server-v*/` 和 `cp -n .env.example .env && chmod 600 .env` 能用；带一个所有者不能写的目录的压缩包，以普通用户运行，改之前留下临时目录、退出码 1，改之后退出码 4、不留东西 |

## 用户定的（2026-12-11，`clo upgrade`）

服务器版加一条升级命令 `bin/clo upgrade`（`src/cli/upgrade.mjs`）。下面五条是用户 2026-12-11 定的，这里记的是决定的内容，不是用户的原话。**这条命令在真实服务器上只跑过两次升级和一次回滚（2026-12-15，同一台服务器：`v1.0.0-rc1` 升到 `v1.0.0-rc2`，回滚，删掉 rc2 的目录后再升一次；两个版本的程序代码相同），见“`clo upgrade` 第一次在真实服务器上运行（2026-12-15，rc1 到 rc2）”；其余只做了离线测试。**

**2026-12-16 补记：** 上面那一轮跑的是旧布局的做法（下一节）。那之后用户定了换布局，`clo upgrade` 改成切 `current` 链接（见“用户定的（2026-12-15，服务器版的新布局）”和“开发时定的，用户还没有确认（2026-12-15，服务器版的新布局）”）。U1 到 U5 没有变，下表照旧；U5 里“上一个版本的目录”现在是 `previous` 链接指的那个版本，命令写成 `clo upgrade --rollback`。**现在的 `clo upgrade` 只做了离线测试，没有在任何真实服务器上跑过，那一轮不算它的验证。**

| 编号 | 事项 | 用户定的 |
|---|---|---|
| U1 | 什么时候升级 | 只在 owner 运行这条命令时升级，后台不检查、不更新。默认升到最新的正式发布；`--version vX.Y.Z[-rcN]` 指定一版；`--check` 只报告有没有更新的发布，什么都不改 |
| U2 | 升级之后的模式 | 和升级前一样：live 还是 live，dry-run 还是 dry-run。**这是“只有 `clo mode` 能写 `live`”的一个例外** |
| U3 | 群告知和 D3 | 对话接口、模型、搜索接口（也就是消息的接收方）都没有变时，每个群的“已告知”和 D3 保留。新版本改了其中任何一样，就照原来的模型变更规则办：清除，重新做（D3 这一半后来改了：换成新组合的记录，没有就要重新记录，见“用户定的（2026-12-15，D3 按接收方组合记录）”） |
| U4 | 身份确认 | 升级后的 AppID 和平台返回的 READY 用户名，和确认过的那一对相同时，自动保留；不同就不进 live，owner 要重新 `clo ack identity` |
| U5 | 回滚 | `bin/clo upgrade --rollback` 一条命令换回上一个版本的目录 |

U2 改的是第 4 节和 `src/cli/common.mjs` 里那条“只有 `clo mode live` 能把 dry-run 变成 live”的规则：现在多了一个记录在案的例外，`clo upgrade`（和它的 `--rollback`、`--continue`）可以把升级前的 live 放回去。它走的是同一份前置检查（下一节第一行），没有第二条进 live 的路。这个例外只管“升级前的模式”：升级还没收尾时 owner 自己用过 `clo mode` 的，以那次为准，之后的 `--continue` 不再写 live（下一节“收尾前用过 `clo mode` 的以它为准”，开发时定的）。

## 开发时定的，用户还没有确认（2026-12-11，`clo upgrade`）

按上一节做 `clo upgrade` 时开发代理自己选的做法，**用户还没有逐条确认**，不同意就改。合同、恢复表和退出码在 [docs/server-layout.md](docs/server-layout.md) 第 9b 节（英文），操作步骤在 README 的“升级”。

**2026-12-16 补记：这一节大部分已经被新布局取代，留作记录，没有删。** 这一节写的是旧布局的 `clo upgrade`（`v1.0.0-rc1`、`v1.0.0-rc2` 里的那一套，也是 2026-12-15 在真实服务器上跑过的那一套）；上面那句指向的 docs/server-layout.md 第 9b 节和 README 的“升级”现在写的是新的做法，旧的合同在标签 `v1.0.0-rc2` 的 docs/server-layout.md 里。用户 2026-12-15 定了“旧的并排目录升级机制整块删掉”（见“用户定的（2026-12-15，服务器版的新布局）”），代码照做了。**已经不是现在的做法的行：** “新旧目录并排”、“旧版本导出，新版本接手”（两条内部子命令现在是 `upgrade preflight --id` 和 `upgrade finish`，没有 `adopt`）、“用 `clo move` 的机器”、“身份确认先扣住”里的 `upgrade_pending`（现在记在升级记录里）、“回滚带回的是现在的状态”里换目录和锁的部分（现在状态只有一份，不用带）、“`--abort` 会删掉没做完的新目录”、“记录放在哪里”、“退出码”（现在没有 25，24 的意思变了）、“接手的提交点”、“回滚的最后一步可以接着做”、“旧目录不自动删”、“只用 systemd 停服务”里“服务单元指向新目录”的部分（现在单元不改）、“顺序”里预检用的 `.runtime/clo/preflight-<编号>.tmp/`。**新做法里照旧的行：** “live 只在全部检查通过后才放回去”、“核对只有一份实现”、“仓库名写进 `clo-server.json`”、““最新”怎么查”、“校验值说明什么”、“锁”里按用户的升级锁、“以前的确认不补记用户名”、“接收方变了要两个参数”、“数据库格式变了”（另加了备份）、“不能往回装、不能重装”、“不认识的参数”、“收尾前用过 `clo mode` 的以它为准”（记在升级记录里）、“升级途中配置被改”（现在不一样时是停下、放回去，退出码 1）。新做法的各项在“开发时定的，用户还没有确认（2026-12-15，服务器版的新布局）”。

| 事项 | 做法 | 说明 |
|---|---|---|
| live 只在全部检查通过后才放回去 | U2 的保险：新目录接手并连上以后，把 `clo mode live` 的整份前置检查重新做一遍（心跳、Key 指纹、Key 限额和对账或硬上限声明、doctor、内容策略、每个群的告知、D3、身份、搜索各项、没有付费暂停）。全部通过才写 live；有一项不过就留在 dry-run，列出是哪几项，退出码 27，之后用 `bin/clo mode live` | 用户说的是“和之前一样”，没有说要重新检查。不重新检查的话，升级会绕过新版本可能新加的检查。**代价：** 升级时正好有回合在路上、留下未结算额（启动时暂停付费），或者 Key 读不到，这一次就回不到 live |
| 新旧目录并排 | 新版本解到旧目录旁边的新目录 `clo-server-<版本>/`，从不原地覆盖；旧目录原样留着供回滚。目标目录已存在就拒绝 | 原地覆盖做到一半无法恢复 |
| 顺序 | 下载、核对、`npm ci --omit=dev --ignore-scripts`、新版本自己的预检（配置、doctor、数据库版本、接收方），全部在动服务之前。之前任何一步失败：旧版本照常运行，新目录删掉 | 预检不在新目录里写 `config.json`（写了它就能启动）：新版本把配置和渲染结果放在 `.runtime/clo/preflight-<编号>.tmp/` 里跑完整的 doctor，然后删掉。接手之后再对真的文件跑一次 doctor |
| 核对只有一份实现 | 把安装脚本原样放进发布包（`bin/clo-server-install.sh`，和仓库里的 `server/install.sh` 字节相同，列在 `MANIFEST.sha256` 里），`clo upgrade` 先按清单核对这份脚本，再用它下载、核对、解开、`npm ci`。安装脚本为此加了两个参数：`--print-top`、`--no-next-steps` | 没有用 Node 再写一遍核对。**这改了上面“发布流程和安装脚本”一节的“安装脚本不在压缩包里”。** 核对升级包的是旧版本里的那份脚本，以后压缩包的布局变了，要让旧脚本还能接受 |
| 仓库名写进 `clo-server.json` | 带 `--assets <owner/name>` 打包时，`clo-server.json` 多一个 `repo`，`clo upgrade` 从这里知道去哪个仓库下载；`--repo` 可以换，`--file` 不需要。只访问 GitHub 的发布地址（https），走的就是安装脚本的那条路 | **这改了“带不带 `--assets`，压缩包字节相同”：** 现在文件列表相同，只有 `clo-server.json` 和 `MANIFEST.sha256` 两个文件不同 |
| “最新”怎么查 | 用安装脚本已有的 `--latest --verify-only`（下载到临时目录并核对），读顶层目录名。不调 GitHub API，不解析跳转 | 代价：默认升级会把压缩包下载两次。两次之间正好有新发布也没关系，第二次按版本号取 |
| 校验值说明什么 | 输出和文档都写：校验值和压缩包来自同一个发布，核对通过只说明下载完整，不说明是谁构建的 | 没有签名，和安装脚本一样 |
| 旧版本导出，新版本接手 | 运行 `clo upgrade` 的是旧版本的代码，它不知道新版本的数据库格式和配置规则。所以旧代码只做下载、核对、停服务、导出；预检和接手由**新目录自己的 `bin/clo`** 做（两条内部子命令 `upgrade preflight`、`upgrade adopt`）。回滚反过来：新代码导出，旧目录自己的 `bin/clo` 接手 | 两个版本之间的约定是：迁移包格式 1、包清单里的 `upgrade` 一块（v1）、这两条子命令和它们的退出码。以后的版本要保持旧版本能读，或者在预检里干净地拒绝 |
| 用 `clo move` 的机器 | 导出和导入用的是从 `clo move` 里抽出来的同一段代码：旧目录先加迁出锁（三份），再写包；账本和未结算额、去重、每日计数、暂停、4914/4915 锁存、不确定的发送照 `clo move` 原样带走，一个进程自己的行不带。**4914/4915 锁存带过去以后服务不启动**，要 `bin/clo ack terminal` | 两个目录不可能同时能启动：接手之前先确认交出状态的目录已经锁住。和 `clo move` 不同的地方：可以在 live 时做；`.env` 原样复制（同一台机器、同一个用户、权限 600，不解析、不打印）；告知和 D3 按 U3 保留；锁只能用 `--rollback` 或 `--abort` 解，`clo move cancel` 拒绝 |
| 只用 systemd 停服务 | `systemctl --user stop clo-qq`，再确认是 `inactive` 或 `failed`，并确认旧目录没有可洛进程、没有新鲜的租约或心跳。不发任何信号。服务单元用已有的 `clo install --move` 那段逻辑指向新目录。linger 只读不改，不运行 sudo | 可洛不是正常停下时要等旧心跳过期（约一分半钟） |
| 锁 | 整条命令期间持有一把按用户的升级锁（`~/.local/state/clo-qq/upgrade.lock`），第二个 `clo upgrade` 拒绝；持有者确实不在了才回收。目录的启动锁只在导出和导入那两小段持有 | 下载和 `npm ci` 期间一直占着启动锁的话，崩溃后 systemd 的重启会反复以 75 退出 |
| 身份确认先扣住 | 接手时不把身份确认写进新目录，先记在数据库的 `upgrade_pending` 里；等到这次启动之后的 READY，AppID 和用户名都和确认过的一样才写回去。这期间手动 `clo mode live` 会因为 `identity` 被拒绝 | U4 的做法 |
| 以前的确认不补记用户名 | `clo ack identity` 从这一版开始同时记下当时的 READY 用户名（`acks.identityConfirmedUsername`）。以前做的确认只有 AppID，**不拿现在的用户名补上**，这样的确认过不了升级，要重新确认一次；确认时还没连上过、读不到用户名的也一样 | 现在的用户名不是 owner 当时看到并确认的那个。还没有任何服务器安装，受影响的只有开发时做出来的状态 |
| 接收方变了要两个参数 | 新版本从同一份配置算出的接收方（对话接口和它的主机、主模型、判定模型、搜索接口和它的型号、主机）和旧版本运行时的不同，升级先拒绝，要 `--confirm-model-change`，启用 QQ 时还要 `--qq-platform-notified`。带上以后：告知和 D3 清除（D3 这一半后来改了：换成新组合的记录，见“用户定的（2026-12-15，D3 按接收方组合记录）”），`versions.lock.json` 的变更历史记一条 `kind: upgrade`，新目录留在 dry-run | U3 的后半句。`config.json` 里的接口和这套安装记录的不一致（手改过）时预检直接不通过 |
| 数据库格式变了 | 新版本的数据库版本比现在的高时，升级先拒绝，要 `--accept-no-rollback`：升级后 `--rollback` 会被拒绝，没有往回转换 | 回滚时由旧版本的代码自己判断读不读得了；读不了就在停服务之前拒绝，不丢数据。现在还没有这样的版本。没有用真的换了格式的数据库测过：测的是两边的程序对预检材料里一个改过的版本号怎么回答（升级要 `--accept-no-rollback`；回滚被旧代码拒绝，退出码 23，服务没有停） |
| 回滚带回的是现在的状态 | `--rollback` 把**现在的** `clo.db`（升级之后的花费、去重、计数、未结算）带回上一个目录，换掉那里升级前的旧副本；不合并，不恢复旧副本。那个目录原来的锁必须还是那次升级留下的那一把；回滚后这个目录锁住。再回滚一次会再往前退一个目录（如果还在） | 恢复旧副本会少算升级之后花的钱，并且重复回复已经处理过的消息 |
| 不能往回装、不能重装 | 目标版本和现在相同：指明了 `--version` 就拒绝，默认目标已经是现在这一版就说“已经是最新”并正常退出。目标比现在旧：拒绝，指向 `--rollback`。没有 `--force` | 上一个目录已经删掉时，往回只能手动 `clo move export` 再导入（导入时会查数据库版本） |
| `--abort` 会删掉没做完的新目录 | 升级停在半路时，在旧目录 `bin/clo upgrade --abort`：先在新目录的启动锁下确认那里没有进程，删掉它的 `config.json`，再删整个目录，然后解开旧目录的锁、重新启动服务。回滚停在半路时不删任何目录，把上一个目录恢复成锁住的旧副本。对方已经接手完了就拒绝 | 只删这次升级自己建的目录 |
| 记录放在哪里 | 旧目录 `.runtime/clo/upgrade.json`（每一步动手之前先写；**下载之前就写**，所以断在下载、安装、预检时 `--status` 也看得到，`--abort` 会删掉没用上的新目录（里面有一份 `.env` 的副本）和临时文件夹；这几步自己失败时程序当场删掉它们和这份记录）；新目录数据库里的 `upgrade_pending`（没收尾的接手）和 `upgrade_chain`（这份状态从哪些目录升上来的）；包和预检材料在 `~/.local/state/clo-qq/upgrade/<编号>/`，做完或撤销后删掉；以前中断留下、没有记录指着的，下一次升级或回滚开始时清掉 | `bin/clo upgrade --status` 和 `bin/clo status` 的“升级”一行读这些记录，说现在停在哪一步、该运行什么 |
| 退出码 | 0 做完（`--check`、`--status`、撤销成功、已经是最新也是 0）；1 拒绝，什么都没改；2 用法，什么都没做；20 下载失败；21 核对没通过；22 `npm ci` 失败；23 新版本的预检没通过（20 到 23 旧版本照常运行）；24 切换没成，已经撤回；25 停在半路，要 `--abort`；26 已经换过去，还没连上或没收尾，要 `--continue`；27 已经换过去并连上，但留在 dry-run | `--check` 查不到或核对不过最新的正式发布时是 20、21（还没有正式发布，所以现在是 20）。`--abort` 撤销完了但服务没能重新启动时是 24，不是 1：1 只表示什么都没改 |
| 不认识的参数 | 每种用法只接受它自己的参数，别的一律按用法错误拒绝（退出码 2），在做任何事之前。两条内部子命令也一样（`adopt` 用 31） | 原来多余或打错的参数被悄悄忽略，`--chek` 会变成一次真的升级 |
| 收尾前用过 `clo mode` 的以它为准 | 新目录还没收尾（要 `--continue`）时，owner 自己运行了 `clo mode dry-run`，或者 `clo mode live` 通过了，就在 `upgrade_pending` 里记下“模式已定”。之后的 `--continue`（和从这里再回滚）不再把模式改回升级前的样子，输出里写明 | U2 说的是“和升级前一样”。owner 之后明确下的命令是更晚的决定；不这样做，隔了很久的一次 `--continue` 会把已经切到 dry-run 的机器人重新放进 live，那就比 U2 记下的例外宽了。没有加时间上限 |
| 升级途中配置被改 | 开始时给 `config.json`、运行配置和模型锁算一个校验值；停服务之前核对一次，停了以后在启动锁下、导出之前再核对一次。不一样就撤回（退出码 24，前一种情况服务没有停过），让 owner 重新运行 | 下载、`npm ci` 和预检要几分钟，这期间别的命令都能用。不核对的话，中途移除的群会在新目录里回来，原来是 live 的还会带着它进 live。第二次核对和加锁之间还有极短的一段没有保护 |
| 接手的提交点 | 新目录写下“接手已完成”的记录（`~/.local/state/clo-qq/moves/<编号>.json` 或包里的那一份）是提交点。在它之前只有一条路：旧目录 `--abort`；新目录的 `--continue` 和 `--rollback` 都拒绝并指回去，两份记录都写不下时接手算没做完。在它之后只有新目录的 `--continue`（或从新目录 `--rollback`），旧目录的 `--abort` 拒绝。记录丢了的话，`--continue` 认旧目录记录里的“done”，`--abort` 认新目录数据库里自己的记录 | 原来接手做到一半时，两个目录各给一条命令，都照做会让旧目录的 `--abort` 删掉正在运行的新目录和它之后的账本 |
| 回滚的最后一步可以接着做 | 回滚时上一版的目录最后才删自己的迁出锁文件。`upgrade_pending` 里记着那把锁的编号；断在这一步时两个目录都锁着，在上一版的目录里 `--continue` 只删“编号对得上、而且只剩文件这一份”的锁，再接着收尾 | 原来这个状态没有任何命令能解，只能手动删文件 |
| 没有交互 | 升级本身不问任何问题。D3 没有记录、而且是在终端里运行时，结尾提示一句 `bin/clo ack d3` | |
| 旧目录不自动删 | 旧目录留着 `.env`（Key 还能用）、日志和一份过时的 `clo.db`，程序不删，输出里写明确定不再回滚后整个删掉 | 三份锁都被手动删掉的话旧目录会解锁，和 `clo move` 一样 |
| 状态 | **在真实服务器上只跑过两次升级和一次回滚（2026-12-15，同一台服务器：`v1.0.0-rc1` 升到 `v1.0.0-rc2`，回滚，删掉 rc2 的目录后再升一次；两个版本的程序代码相同）；从真实的发布下载升级也只有这两次。其余只做了离线测试。** 测试：`tests/unit/cli-upgrade.test.mjs`（假的 `systemctl`、`loginctl` 和假的安装脚本，对方的 `bin/clo` 在同一个进程里运行）；`tests/unit/upgrade-release-e2e.test.mjs`（两个真的打出来的发布包，各自真的 `bin/clo` 和真的安装脚本，`--file` 不下载，`npm` 和 `systemctl` 是假的，两个版本的代码相同） | **没有验证的：** 两份“接手已完成”的记录都写不下时的处理（没有测试）；断在各一步的状态多数是测试里摆出来的，另外用真的 SIGKILL 逐步试过一遍，没有留成测试；真实服务器上中途断掉的情况、`--check`、`--continue`、`--abort`、`--status`；代码不同的两个版本之间。**只在那一轮里见过的（2026-12-15，从贴出来的输出看）：** 真实的 systemd（停止、`install --move`、等 READY）、真实的下载和 `npm ci`、真实的可洛连接、升级和回滚后回到 live |

## 用户定的（2026-12-12，现在删除 OpenClaw）

用户看过要删的清单之后定的，这里记的是决定的内容，不是用户的原话。**这取代了“用户定的（2026-12-03，服务器版）”里“之后的顺序”一行的 ②“在服务器上跑一段时间”：** 不等服务器上跑过，现在就删。那一行和“去掉 OpenClaw，改用自己的运行时（2026-11-06，用户定的）”里“新运行时在测试群重做真实验收 Q3 到 Q7 之后才切换”的说法都留作历史，不再照做；③ 里的“先有记录下来的决定”“先把清单给用户看”“先打标签”都做了。

| 编号 | 事项 | 用户定的 |
|---|---|---|
| R1 | 什么时候删 | 现在，在第一个发布（`v1.0.0-rc1`）之前 |
| R2 | 标签 | `openclaw-last` 标出最后一个带 OpenClaw 的提交（`662ef2dac75e4b8dac88cdf1a60017d6ea9867cf`）。从开发环境推它被拒绝了（HTTP 403）。**仓库所有者 2026-12-13 推了这个标签**；同一天从开发环境列远端的标签，看到 `openclaw-last` 指向上面的哈希。开发代理不推标签 |
| R3 | 旧的 `config.json` | `"runtime": "openclaw"` 拒绝，用中文说明改成 `"own"`（或删掉这一行）再 `clo apply`；没写 `runtime` 就是 own；`"own"` 照旧接受（服务器配置和 `clo move` 的包里写着它）。不因此强制退回 dry-run。`gatewayPort` 和 `privacy.replaceSystemPrompt` 接受但不起作用，从模板里去掉，doctor 提醒一句 |
| R4 | `.runtime` 里 OpenClaw 留下的数据 | `state/`、`home/`、`workspace/`、`pkg/`、`logs/host/`、`clo/gateway.token`、`temp/oc-br-*`：程序从不删。doctor 把还在的列出来作提醒；README 的“数据保留”披露，并写明没有 Gateway 在跑之后用户可以自己删这些文件夹。依据是 `CLAUDE.md` 的规则“不直接删除未知上游数据库文件” |
| R5 | 告知草稿和 README 里的两条 | “Gateway 启动时访问 clawhub.ai”和“会话库留有正文”改成：这一版没有 OpenClaw；按代码，它不再连那里，也不再写会话库；这一点没有用抓包确认过；以前的版本留下的会话库可能还在磁盘上。**这改了 2026-11-06 那一节的“真实运行确认没有这些外联和落盘之后才从草稿里去掉”：** 现在是照代码改写并写明没有确认，不是确认之后去掉。人设文件和系统提示词的字节不动 |
| R6 | `CLAUDE.md` | 提到 OpenClaw、Gateway、宿主的地方都改写，每条规则保留本意；范围比 2026-11-06 同意的（§2、§3、§5.4、§6、§8.2、§11）大，这次还包括“你的任务”、“关于微信”、隔离一条、§1、§4、§5.2、§7 引言、§7.6、§8.1、§8.3、§9。§7.1 到 §7.5 一个字节都不动 |
| R7 | 名字 | 目录名 `src/clo-plugin`、`lib/core`，和磁盘上的名字（`gateway.log`、`pids/gateway.json`、`gateway-cwd`、`gateway_key`）这次都不改 |
| R8 | Windows | rc1 不要求先在 Windows 上用 own 跑一次真实 QQ。文档写明 own 在 Windows 上从来没有连过真实 QQ |
| R9 | 历史文档 | `docs/wiring-trial.md` 留着，加一行说明 OpenClaw 已删除、代码见标签；`docs/group-chat-design.md` 讲宿主的章节缩成一小段并指向标签；`docs/own-runtime.md` 去掉过渡期的内容，只写现状 |

**删除之后哪些话还成立。** 本文和其他文档里的“已观察”“实测”，凡是在 OpenClaw 运行时上得到的（Q3、Q4、Q5 的第一次付费探测、Q6、Q7 的大部分、显示名开关、Gateway 的内存数字、“真实 Gateway 加 mock”的斜杠文本表、`tests/e2e` 的项数），都只说明那个运行时当时的行为。那个运行时已经删除，代码在标签 `openclaw-last`；这些记录不是 own 运行时的验证，own 没有重做的项目按“own 上未做”写。和运行时无关的平台事实（Q0、事件形状、错误码、被动回复、网址、断线不补发）不受影响。旧的各节原样留着，不改写。

## 开发时定的，用户还没有确认（2026-12-13 到 2026-12-14，删除 OpenClaw 时做的）

按上面 R1 到 R9 做的删除，这里记实际做了什么、哪里变弱了、还有什么没定。全部只做了离线测试（单元、接缝、`tests/e2e-own`，mock QQ 和 mock 模型）；删除之后的代码没有连过真实 QQ，也没有在 Windows 上跑过离线测试以外的东西。

| 事项 | 做了什么 |
|---|---|
| 删掉的代码 | 插件入口（`src/clo-plugin/index.js`、`openclaw.plugin.json`、`package.json`）、宿主通道文件（`hooks.js`、`hostNotices.js`、`tools.js`、`dispatch.js`、`services.js`）、`src/cli/host-output-filter.mjs`、`src/tools/q5-net-guard.mjs`（只有探测的 Gateway 阶段用它）、`runtime-lock/`、`versions.lock.json` 里 OpenClaw 和 `@openclaw/perplexity-plugin` 两项、`openclaw.json` 的渲染和它的基准文件；gate、账本、出口、成本、命令、控制台、doctor 里只给宿主的分支；`q5-probe` 的 openclaw 计划和 Gateway 阶段 |
| 删掉的测试 | `tests/e2e/`（29 个文件）、`tests/harness/gateway.mjs`、只测宿主的 7 个单元文件，和其他文件里只测宿主代码的部分。其余因为默认值变了而失败的测试按现在运行时的规则改写，没有跳过。删除前的都在标签 `openclaw-last` 上 |
| 留下的兼容 | 没有 `runtime` 字段的旧 PID 记录按 Gateway 处理（它还在跑时 `clo start` 拒绝，`clo stop` 能停它）；`clo start` 的端口检查（18790 或旧配置的 `gatewayPort`）；租约和心跳规则；doctor 的 `forbidden_plugins`；磁盘上的名字（`gateway.log`、`pids/gateway.json`、`gateway-cwd`、`gateway_key`，R7） |
| 测试用的 acorn | 单一出口的静态检查要 acorn，它原来只随 `runtime-lock/` 装。发布工具不许根目录带 devDependencies，所以放进只给测试用的 `tests/tooling/`（`package.json` 加锁文件，完整性和原来的锁一样），由 `setup.sh --tests`、`setup.ps1 -Tests` 安装；两个工作流改传这个参数。2026-12-14 用户定了照这样放，见“用户定的（2026-12-14，删除 OpenClaw 之后的 8 项）”第 1 项 |
| 文档 | `CLAUDE.md` 按 R6 改写，§7.1 到 §7.5 没动；README、DEPLOYMENT、各合同文档改成现状；`docs/wiring-trial.md` 加一行，其余留作历史；`docs/group-chat-design.md` 的宿主章节缩成一段，指向标签；告知草稿和 README 的两条按 R5 改写。人设文件和渲染出的系统提示词字节没变 |

**变弱的地方，照实记：**

- **少了一层工具禁用。** 以前宿主那边还有 `tools.deny`、`toolSearch:false`、`before_tool_call` 这一层；现在只剩请求里不带 `tools` 字段、模型硬要调工具时这个回合按失败算（`tests/e2e-own/tool-list`）。
- **真实 QQ 的证据大多不在这个运行时上。** Q3 到 Q7 在 Windows 上的记录、Q5 的第一次付费探测、显示名开关、内存数字、斜杠文本表，都是在 OpenClaw 运行时上观察到的，不是现在这个运行时的证据。现在的运行时在真实 QQ 上只在用户的 Ubuntu 机器上的一个测试群里做过 Q3、Q4、Q6、Q7（每种一两条消息）和后来的搜索、直连 Anthropic，Q5 阶段没做。
- **在 Windows 上，现在的运行时从来没有连过真实 QQ**（R8 不要求先做）。
- 端口检查还在，但另一个检出目录里用同一个 AppID 跑的进程，现在和以前都发现不了。

**删除时还没有定的。** 下面是删除时列的清单。2026-12-14 用户定了其中 8 项（见下一节），标“已定”的那几条留作历史；没有标的仍要用户决定，在定之前按最保守的做法放着。

- **acorn 放在哪里（已定，下一节第 1 项）。** 当时是 `tests/tooling/` 加 `--tests`、`-Tests` 参数（开发时选的）；另一种是把用到它的两个测试改写成不用它。`npm ci` 会查 `tests/tooling` 自己的锁文件，但不像 SDK 那样再和 `versions.lock.json` 核对；这不比原来 `runtime-lock/` 的做法弱。
- **没有 `runtime` 字段的 `effective.json`（已定，下一节第 2 项）。** 可洛进程启动时和重读时都拒绝它（`src/bot/main.mjs`），而控制台、gate 和 `runtimeOf` 把同一个文件当 own 读。R3 说的是 `config.json` 没写就是 own，没说生成的 `effective.json`；`clo apply` 总会写这个字段，没有它的文件是带 Gateway 的旧版本写的。这样的旧文件在 `clo apply` 之前两个进程都连不上。
- **写着 `runtime: "openclaw"` 的旧 `effective.json`（已定，2026-12-14，见“用户定的（2026-12-14，剩下的待定事项）”A）**仍能读出来，可洛进程拒绝在它上面连接（原因 `runtime`）；`config.json` 写 openclaw 直接拒绝。另一种做法是把这样的旧文件当作读不出来。
- **`src/tools/q5-net-guard.mjs` 删了（已定，下一节第 8 项）**，这一步的清单没有点名它，理由是只有探测的 Gateway 阶段用它。
- **`q5-probe.ps1 -Runtime own`、`--runtime own`（已定，下一节第 5 项）** 当时还接受（只剩这一个值），文档里也还这样写。
- **`clo move export`（已定，下一节第 6 项）** 不再打印“运行时从 openclaw 改成了 own”：写 openclaw 的配置现在先被拒绝。这样的开发目录要手动删掉那一行或改成 own，再导出或 apply；不做自动改写。
- **README 的首次安装命令（已定，下一节第 7 项）**从 `setup.ps1 -Runtime`、`setup.sh --runtime` 改成了不带参数的命令，因为那个参数已经没有了。这是没问用户就改的面向用户的文字。
- **`gatewayPort`（已定，下一节第 3 项）** 按 R3 不起作用，但留了一个用处：`clo start` 的端口检查读它（默认 18790），因为旧 Gateway 听的是配置的端口。要完全忽略的话，端口检查就只看 18790。
- **`docs/group-chat-design.md`、`docs/wiring-trial.md` 里保留的旧内容（已定，2026-12-14，见“用户定的（2026-12-14，剩下的待定事项）”B）**是历史，不再是现行合同；按 R9 缩成了指向标签 `openclaw-last` 的短段，用户没有要求整段删掉。

## 用户定的（2026-12-14，删除 OpenClaw 之后的 8 项）

用户原话：“那8项都按你的建议来。”

这 8 项是删除 OpenClaw 之后留下的待定事项（上一节“删除时还没有定的”里的 7 条，加上 `claudeModel.cacheRetention`；告知草稿里的一句和 README 的安装命令合在第 7 项里，所以一共 8 项），“建议”是开发代理给每一项提的做法。下表写的是照这句话实际做成了什么，不是原话的转述。全部只做了离线测试（单元、接缝、`tests/e2e-own`，mock QQ 和 mock 模型），没有在真实 QQ 或真实服务器上跑过。

| 编号 | 事项 | 定下来的做法 | 改了什么 |
|---|---|---|---|
| 1 | 测试用的 acorn | 留在 `tests/tooling/`，由 `setup.sh --tests`、`setup.ps1 -Tests` 按 `tests/tooling/package-lock.json` 安装；机器人不加载它，发布里没有。不另加和 `versions.lock.json` 的核对 | 只改文档：`CLAUDE.md` 第 2 节不再写“用户还没有确认” |
| 2 | 没有 `runtime` 字段的 `effective.json` | 可洛进程照旧拒绝（`src/bot/main.mjs`，原因 `runtime`），`clo apply` 重新生成之后就好；`config.json` 没写 `runtime` 照旧就是 own | 行为没变；代码注释和 `docs/own-runtime.md` 写明这是定下来的 |
| 3 | `gatewayPort` | 照旧只有一个用处：`clo start` 在这个端口（没写就是 18790）上查有没有没记录的旧 Gateway 在听；别的都不读它，doctor 照旧提醒 | 行为没变 |
| 4 | `claudeModel.cacheRetention` | 按 R3 的旧键处理：从 `config.example.json` 去掉；旧配置里留着照样接受，只能是 `short`（写别的值照样拒绝）；除了这条校验不起作用，请求和预留都不变（`effective.json` 里照样是 `short`）；doctor 的 `config_old_keys` 在它存在时点名，并说明只能是 `short` | `config.js` 的 `IGNORED_CONFIG_KEYS`、`doctor.mjs`、模板、README、`CLAUDE.md` 第 4 节、`docs/own-runtime.md`、设计文档；测试：模板没有它、带它的配置照样通过且生成的 `effective.json` 相同、写 `long` 照样拒绝、doctor 点名，各有正向对照 |
| 5 | `q5-probe` 的运行时参数 | 去掉：`scripts/q5-probe.ps1` 不再有 `-Runtime`（脚本加了 `[CmdletBinding()]`，传了由 PowerShell 按未知参数拒绝，退出码非 0；没有它时未声明的参数会落进 `$args`，不报错），`q5-probe.mjs` 不再认 `--runtime`，传了按未知参数拒绝，退出码 2，和别的未知参数一样，用法说明里中英文各一句“没有 --runtime 这个参数”。没有 `.sh` 包装脚本 | `src/tools/q5-probe.mjs`、`scripts/q5-probe.ps1`、DEPLOYMENT、`docs/own-runtime.md`；2026-11-07 那次真实运行的记录保留，注明当时命令里还带 `-Runtime own`。测试：`--runtime own` 退出码 2、和 `--bogus` 的输出相同、不打印计划、不读 `.env`；不带参数照常打印计划 |
| 6 | `clo move export` 和写着 openclaw 的配置 | 不替 owner 改：`config.json` 写着 `"runtime": "openclaw"` 时拒绝导出，什么都不写；拒绝信息写明把这一行改成 `"runtime": "own"`（或整行删掉）、运行 `clo apply`、再重新 `clo move export`。`rewriteBundleConfig` 本身也拒绝这样的配置，不再把它改写成 own | `src/cli/move.mjs`；测试：拒绝信息的每一部分、`config.json` 没被改、没有写出包 |
| 7 | README 的安装命令和告知草稿的一句 | 首次安装命令不带 `-Runtime`、`--runtime`（照删除时改的）；告知草稿里那句“以前按带 OpenClaw 的版本告知过的群……要不要按新的写法重新告知，由你定（D5）”照旧，重新告知由 owner 决定 | 没有改文字 |
| 8 | 删掉的 `src/tools/q5-net-guard.mjs` 和讲旧宿主的注释 | 删除照旧。代码注释里还把 OpenClaw 宿主或 Gateway 当作现在在跑的，改成写现在的行为，或者标成历史 | 只改注释：`src/bot/main.mjs`、`src/bot/services.mjs`、`core/search.js`、`core/context.js`、`core/turn.js`、`core/moved.js`、`core/displayName.js`、`core/private-fs.js`、`channels/qq/lease.js`、`startup.js`、`connection.js`、`normalize.js`、`src/cli/doctor.mjs`、几个探测工具和脚本的开头、`.gitignore`。行为没变 |

**还没有定的**当时是上一节没标“已定”的两条（写着 openclaw 的旧 `effective.json`、设计文档和接线试验文档里的旧内容），2026-12-14 也定了，见下一节；其余见下面“待定”。

## 用户定的（2026-12-14，剩下的待定事项）

用户原话：“剩下的都按你的建议来。”

“剩下的”是上面两节留下没定的两条（写着 openclaw 的旧 `effective.json`、设计文档和接线试验文档里的旧内容），加上“待定”里的连接重试预留；“建议”是开发代理给每一项提的做法。下表写的是照这句话实际做成了什么，不是原话的转述。全部只做了离线测试（单元、接缝、`tests/e2e-own`，两种对话接口都跑了，mock QQ 和 mock 模型），没有在真实 QQ 或真实服务器上跑过。

| 编号 | 事项 | 定下来的做法 | 改了什么 |
|---|---|---|---|
| A | 写着 `runtime: "openclaw"`（或没写 `runtime`）的旧 `effective.json` | 照旧读得出来，可洛进程照旧拒绝在它上面连接（原因 `runtime`，退出码 3）；拒绝时告诉 owner 怎么办：运行 `clo apply`，按 `config.json` 重新生成它，`config.json` 里还写着 openclaw 的话 `clo apply` 会用 R3 那句话拒绝并说明怎么改。`clo start` 和 `clo run`（也就是 systemd）启动前本来就先 `clo apply`，所以旧文件只会碰到直接启动的可洛进程，或运行中被改掉的文件；这几条路给的是同一句话 | `config.js` 加 `EFFECTIVE_RUNTIME_STALE_MESSAGE`；`src/bot/main.mjs` 在原因是 `runtime` 时把这句话写到 stderr（`clo start` 时进 `gateway.log`，`clo run` 时进 journal）；`clo run` 在可洛进程以 3 退出、磁盘上的 `effective.json` 又不是 own 时照样说这句；`clo start` 的“启动后立刻退出”也带上它。测试：直接启动在 openclaw 和没写 `runtime` 的文件上都退出 3 并给出这句话，另一种拒绝（`qq_disabled`）不说它（对照）；`clo run` 先 apply 再启动（可洛进程看到的是 own），运行中文件被改成 openclaw 时说这句，普通的 3 不说（对照），`config.json` 写 openclaw 时拒绝启动并给出 R3 那句话 |
| B | `docs/group-chat-design.md`、`docs/wiring-trial.md` 里的旧内容 | 照 R9 做完：`docs/wiring-trial.md` 原样留作历史，开头那行说明照旧；设计文档里只讲宿主的章节、清单和测试对照表缩成标着 **Host (deleted)** 的短段落，指向标签 `openclaw-last`（旧文字在那里），文件清单只列现在有的文件 | 设计文档：§0 的宿主假设、§1 的宿主文件、§5.4 的“Reaches host”一栏和宿主命令探测、§6 的宿主发送面和通知过滤、§9 的两条、§10 的测试对照表（改成现在的 `tests/e2e-own` 和单元测试）、§10.4 的 Gateway 测试工具、§11 的五条宿主偏差、§12 的合并顺序、“Contract changes”里只讲宿主的条目；§4.5 的预留表改成现在的（必答回合 1 份，连接重试单独一份）。`tests/unit/doc-status.test.mjs` 的固定检查跟着改 |
| C | 连接重试的预留 | 照用户 2026-11-06 原来的决定（“只有确认没发出去的连接错误……在期限内重试一次，并单独预留”）：对话回合和搜索调用在那一次连接重试之前，在同一个事务里为这次调用再预留一份最坏数，和第一份走同样的层级、预算和暂停检查；预留不下（预算、层级、暂停、读不出来）就不重试，回合按第一份预留不下时那样结束，不加新的对外句子。结算：第一次请求确认没发出去才会重试，这正是代码原来释放没开始的回合的依据，所以回合（或搜索调用）结束时第一份释放，重试那一份按重试自己的用量结算；重试在路上时两份都按预留额算；可洛进程在重试那一份预留之后、回合结束之前被杀的话，重启时两份都记成未结算（`crash_unknown`），比实际可能发出的一次多算一份，偏保守。两种对话接口、两种搜索接口一样 | `gate.js` 的 `reserveRetryHold`（`category` `reply_retry`）和结算，`turn.js` 把它接到发送循环的 `beforeRetry`，`ledger.js` 的 `claimSearchRetry`（`search_retry`，次数不再加）和迟到用量优先结重试那一份，`search.js` 的结算；`CLAUDE.md` §8.2、README、DEPLOYMENT、`docs/own-runtime.md`、设计文档、`docs/search-contract.md`、`docs/provider-contract.md` 的说法；上面两行开发时的记录。测试 `tests/unit/retry-hold.test.mjs`：重试前多一份预留、两份都在时的总额；第二份放不下就不重试，回合 `skipped:budget` 加失败句（对照：放得下就重试）；重试后账本只算重试那一份；可能已经发出的错误不重试也不多预留（对照：连接被拒会）；两个群同时重试共用一个层级时只有放得下的那一个重试（对照：都放得下就都重试）；两种搜索接口各一遍 |

## 用户定的（2026-12-14，升级 `ws`）

用户原话：“可以，升 ws”。

开发代理问的是：要不要把 `package-lock.json` 里间接依赖的 `ws` 从 8.22.1 升到 8.23.0，重跑全部离线测试，通过后提交推送。照这句话做了：

- 只改了锁文件里 `node_modules/ws` 那一项的版本、下载地址和校验值（校验值取自 npm 仓库的 `dist.integrity`），`package.json` 和 SDK `@tencent-connect/qqbot-nodejs` 1.0.5 都没动。8.23.0 在 SDK 要求的 `^8.21.0` 之内，不用 `overrides`。
- `npm ci` 按新锁文件装上 8.23.0，`npm audit` 报告 0 个漏洞（GHSA-37g9-w4hg-h9qr 修在 8.23.0）。
- 只做了离线测试，没有在真实 QQ 连接上跑过 8.23.0。

## 用户定的（2026-12-14，告知、D3、安装向导和运维）

这一轮的决定，用户原话按时间排：

1. 2026-12-11：“群告知我想自动化（可洛自动发消息）。D3可以在启动命令交互式询问填写。”开发代理当时提的做法：owner 在群里 @可洛 发 `/clo notice`，她用固定文字被动回复这条消息（带 `msg_id`，绝不转成主动消息），不经模型，走同一个出口（目标校验、内容策略、限额），确认发出后这个群自动记为已告知；当时说明的限制：新进群的人看不到；文字跟着在用的对话接口和搜索接口写，换接口照旧清除“已告知”；一条回复最多 4 段，草稿要压缩，定稿前给 owner 看；发出的告知不等于同意。交互式 D3：systemd 没有终端，所以只在 owner 自己在终端里运行的命令里问（`clo mode live`、`clo upgrade`，现在加上 `clo setup`）：D3 没有记录时显示 §4.2 要点，让 owner 输入决定；没有终端时照旧拒绝，并指向 `clo ack d3`。
2. 2026-12-11：“可以，按 /clo notice 做，规则放宽。完成测试后提交推送”。放宽的是 `CLAUDE.md` §7.6 的“告知由用户亲自做……机器人不发声明”（不在固定字节的 §7.1–7.5 里），改成“只在 owner 触发时，机器人发固定的告知文字”。`/clo notice` 做完时已经一起改了（`CLAUDE.md` §7.6 最后一条，见下面“第二步做了的”）。“推送”这一步开发代理不做：只在本地提交，推送由 owner 自己做。
3. 2026-12-11：“可以，把安装向导和去掉OpenClaw加进这一轮”。安装向导就是下面的 `clo setup`。去掉 OpenClaw 已经做完并记过，见“用户定的（2026-12-12，现在删除 OpenClaw）”和 2026-12-14 的两节，这一轮没有别的代码要改。
4. 2026-12-11：“3-8全都按你的建议来”。当时的建议：（3）查日志和事件的保留、清理够不够服务器上跑几个月，不够就按大小和时间轮转；（4）可选的故障通知 webhook，默认关，地址由 owner 定，里面没有 Key、没有 ID、没有消息正文，这是一个新的外发渠道，按这句话算 owner 当天同意的；（5）告警确认，`clo status` 只显示没确认的告警；（7）群友第一次 @ 可洛时，在回复末尾加一行简短的告知，这一行和 `/clo notice` 的文字一样，定稿前给 owner 看。第 6、8 项的内容这里没有记录，待补。
5. 2026-12-14，开发代理问：`clo mode live` 要求每个群都已告知，可 dry-run 从不发送，可洛在 dry-run 下发不了第一条告知，怎么办？用户选的（原样）：“未告知的群只回 /clo notice”。当时的说明：live 检查不再因为群没告知而拒绝；live 下还没告知的群只回 owner 命令和 `/clo notice`，别的一律不回；告知确认发出后记为已告知，照常回复。dry-run 照旧从不发送。告知能发出之前，身份、D3、预算和别的 live 检查都已经通过，所以不会从错的机器人账号发出去。
6. 2026-12-14，开发代理问：给新成员的那一行，是记一份“谁收到过”的名单（`clo.db` 里只存加盐哈希，不存原始 ID、昵称和正文；清除“已告知”时一起清掉；群离开名单时删掉这个群的行），还是什么都不记、每人每天加一次？用户原话：“按你的建议，用加盐哈希的名单。故障 webhook 的地址放.env没问题，不过暂时我还没有相关告警webhook服务器”。webhook 地址放 `.env` 的 `CLO_ALERT_WEBHOOK_URL`（按密钥处理，这类地址常带 token）；只发告警种类和时间（没有 ID、正文和服务方文字）；没有这个键就是关。owner 现在没有 webhook 服务器：测试只用本机的 mock 接收方，不往任何真实地址发。

**这一步做了的（D3 在终端里问、安装向导 `clo setup`）。** 只做了离线测试（单元测试，终端、编辑器、systemd 都是替身），没有在真实终端、真实 QQ 或真实服务器上跑过。`/clo notice`、未告知的群和新成员那一行在第二步做了，日志轮转、故障 webhook、告警确认在第三步做了（都在下面）。

- **D3：** `clo mode live`、`clo upgrade`（包括 `--continue` 和 `--rollback`，都在新目录收尾时问）和 `clo setup` 在 D3 没有记录、又有终端时，显示 §4.2 要点，请 owner 输入决定，回显一遍，输入 `y` 才记进 `config.json` 的 `acks.d3`（后来改成记在现在的接收方组合下，模型还没锁定时不问，见“用户定的（2026-12-15，D3 按接收方组合记录）”）；和 `clo ack d3` 用同一段代码写。没有终端时什么都不问，和以前一样：`clo mode live` 拒绝并列出 `d3`，提示里多一句“或在终端里运行 clo mode live，按提示填写”。`clo run` 和 systemd 从不问。
- **`clo setup`：** 在终端里按顺序做第一次设置，每一步先看现在的状态，做过的跳过，可以中途停下再运行：`.env` 不存在时从 `.env.example` 复制（权限 600），问要不要用编辑器打开；`config.json` 不存在时从模板复制，AppID 空着时问 AppID；`clo apply` 加 `doctor --config-only`；问过 `y` 才以 dry-run 启动（服务器版是 `clo install --start`，开发目录是 `clo start`），等 READY 最多 2 分钟，显示遮住的 AppID 和 READY 用户名；开 15 分钟 ID 采集，owner 在群里 @ 一次，从遮住的列表里按序号选群和 owner，起个群名，写法和 `group add`、`owner add` 是同一段代码，结束时清空采集；D3；最后列出 owner 自己还要做的事，停在 dry-run。

## 开发时定的，用户还没有确认（2026-12-14，D3 在终端里问、`clo setup`）

| 事项 | 做法 | 说明 |
|---|---|---|
| 什么算终端 | 标准输入和标准输出都是终端，而且控制台写的是进程自己的标准输出。systemd、`clo run`、管道、`start.ps1` 的输出文件都不算；管道里送来的文字不当回答 | 测试用一个替身代替终端，只在测试模式里接受 |
| 怎么算确认 | 只认一个小写的 `y`。没有默认值，没有 `--yes`，没有环境变量能代替 | 回车、`n`、`Y`、输入结束（Ctrl-D）都算没有回答，什么都不记 |
| 没有超时（和计划不同） | 计划写的是等 10 分钟。实际是同步读标准输入，没有超时；Ctrl-C 结束命令，只留下已经写完的文件 | 异步读会在回答之后还挂着一次读，向导接着打开的编辑器会被抢走第一个按键。`clo upgrade` 里新版本收尾时等回答，旧版本整个等它最多 30 分钟，超时后升级停在半路，用 `--continue` 接着做 |
| §4.2 要点的文字 | 按 `config.json` 里在用的对话接口（经 OpenRouter 或直连 Anthropic）和搜索接口写，说明项目没有核实备案、程序不替你判断、记录不等于解决、不是法律意见 | 决定的文字原样记进 `acks.d3`；日志只记 `cli_ack_d3` 和来源（`prompt` 或 `ack`），不记文字 |
| `clo upgrade` 里在哪一步问 | 在新目录收尾时、恢复 live 的检查之前，所以记下的 D3 能让 live 回来。接收方或模型变了时也问，但照旧留在 dry-run（“已告知”照旧清除） | 可洛还没连上、升级停在半路时不问，等 `--continue` |
| 向导不做的事 | 不读 `.env`（缺哪些名字由 doctor 说）；不记身份、Q0、告知、硬上限；不运行 sudo 或 `loginctl enable-linger`（linger 的提示照旧由 `clo install` 打印）；AppID 已经填过就不改（要改就手改 `config.json`） | 向导记下的只有 owner 自己输入的：AppID、群名、选的序号和 D3 |
| 向导拒绝的情况 | 没有终端、现在是 live、目录已经迁出 | 计划里还有“在 systemd 下运行时拒绝”，systemd 没有终端，已经被第一条挡住，所以没有另查 |
| 编辑器 | `$VISUAL`、`$EDITOR`（按空格拆开，可以带参数），再按顺序找 `sensible-editor`、`nano`、`vi`；Windows 用 `notepad.exe`；都没有时打印路径，等 owner 自己改完回到这里。测试模式只用 `CLO_TEST_EDITOR`（一个由同一个 Node 运行的脚本），找不到真的编辑器 | 编辑器只拿到文件路径这一个参数 |
| 启动和等待 | 启动前要 `y`；等 READY 最多 2 分钟（每 2 秒看一次 `clo.db`）；没等到就跳过加群，照样问 D3、列出清单 | |
| 采集和选择 | 采集 15 分钟（`targets arm` 的上限）；群和成员只显示遮住的 ID 和次数，按序号选；群名 1 到 32 个字符，不能有空格和斜杠，不能和已有的重名；已经加过的群不再列出 | 选错 owner 时照旧没有 `owner remove`，要手改 `config.json` |
| Windows | `scripts/clo.ps1` 把控制台的输出经管道交给 PowerShell（`\| Out-Host`），控制台看不到终端：Windows 上向导拒绝运行，`mode live` 也不问 D3，照旧用 `clo ack d3`。没有改 `clo.ps1`，因为在这里测不了 PowerShell 包装脚本 | 开发目录的向导测试（终端是替身）在 Windows 的 CI 上也跑；服务器版那一半只在 Linux 上测 |

**第二步做了的（`/clo notice`、未告知的群、新成员那一行）。** 只做了离线测试（单元测试、mock QQ 加真实 SDK、真实的可洛进程加 mock QQ 和 mock 模型，两种对话接口都跑了），**没有在真实 QQ 上发过**。告知的文字和那一行提示都是草稿，在 `persona/group-notice-lines.zh.json`，**还没有给 owner 看过，不是定稿**；文件的哈希固定在 `tests/fixtures/group-notice-lines.sha256`，改了在审查里看得出来。它不进系统提示词，系统提示词的字节没变。

- **规则放宽（用户 2026-12-11 的第 2 句）：** `CLAUDE.md` §7.6 的“告知由用户亲自做……机器人不发声明”改成：告知由 owner 触发，owner 在群里 @可洛 发 `/clo notice`，她用固定文字被动回复，确认发出后记为已告知；owner 也可以自己告知后 `clo group notice-done`。D5 仍然待定：发出的告知不等于同意。
- **`/clo notice`：** 只认 owner、只在 live 下发；dry-run 记 `would_cmd`，什么都不发。文字按在用的对话接口（OpenRouter、Anthropic）和这个群的搜索状态（关、`openrouter-sonar`、`perplexity-search`）六选一，每套两段，带 `msg_id` 被动回复 owner 那条消息，不经模型，走同一个出口：目标、账号、名单、终止关闭、被动窗口、内容规则（每一段发之前都查，命中就一段都不发，不改写、不重试）、发送限额。每一段都确认发出后，`clo.db` 记下 `notice_sent:<群的散列>` = 对话接口、搜索接口和时间，这个群算已告知。
- **未告知的群（用户 2026-12-14 选的“未告知的群只回 /clo notice”）：** `clo mode live` 不再查 `notice`，改成列出还没告知的群。live 下这样的群只处理 owner 命令和 `/clo notice`，别的消息记 `skipped:notice_pending`，不买判定、不预留、不调模型、不发送，也不进上下文，所以告知之前说的话之后也不会上传；有人 @ 她、回复她或叫她名字时记一条告警 `notice_pending_addressed`（只带群的散列）。“已告知”= `config.json` 里 owner 手记的 `noticeGiven`，或者一条还对得上的 `/clo notice` 记录。
- **新成员那一行（用户 2026-12-14 选的加盐哈希名单）：** 告知过的群里，一个人第一次被回复（@、回复她、点名被判定要回）时，回复最后加一行提示。名单是新表 `notice_members`，每行只有群的散列、群和成员 ID 加盐算出的哈希、时间，没有原始 ID、昵称和正文。
- **清除：** 以前清 `noticeGiven` 的地方现在一起清 `clo.db` 里的告知记录和名单：`clo provider use`、`clo search enable`、`clo move import`、接收方变了的 `clo upgrade`（全部清，换一个新的盐）；`clo group set --search on`、`clo group remove`（只清这个群）。
- **控制台：** `clo group list` 和 `clo status` 显示告知是你本人记的还是 `/clo notice` 发的；`clo group notice-done` 的提示改成两种做法都说；新开关 `clo group set <群> --member-line on|off`。

## 开发时定的，用户还没有确认（2026-12-14，`/clo notice`、未告知的群、新成员那一行）

| 事项 | 做法 | 说明 |
|---|---|---|
| 告知记录放哪里 | `clo.db` 的 control 行 `notice_sent:<群的散列>`，由可洛进程写；可洛进程从不写 `config.json` | `config.json` 的 `noticeGiven` 留着，是 owner 手记的那一种 |
| 记录什么时候还算数 | 对话接口相同，而且这个群现在搜索关着、或搜索接口相同 | 漏清的旧记录也不会算到新的接收方头上；关掉搜索不要求重新告知 |
| 告知不受暂停影响 | 和命令回执一样，暂停时 `/clo notice` 照样发 | 这是 owner 明确要发的 |
| 发不出去时说什么 | 一段都没发出（内容规则、限额、文件读不了）时只回一句固定的“告知没有发出，原因见本机 clo status。”，并记告警（`notice_policy`、`notice_rate`、`notice_unreadable`、`notice_too_long`）；QQ 用错误码拒了第一段时（40034006、群错误码、被动窗口过期等）什么都不再说，按第 8.3 节的表处理（40034006 不发固定句，群错误码暂停该群）；有一段已经发出或结果不确定时什么都不再说，记 `send_uncertain` 或 `notice_incomplete` | 都不记为已告知，owner 再发一次 `/clo notice` |
| 限额满了 | 等一次空位（在被动窗口里），还不够就放弃 | 同命令回执 |
| 数据库格式 | 不升版本：新表在打开时 `CREATE TABLE IF NOT EXISTS`，格式还是 2 | 回到旧版本时它不认识这张表、也不读告知记录，按 `noticeGiven` 判断，`/clo notice` 发过的群在旧版本里算没告知（偏保守） |
| 名单的盐 | 单独一个 `notice_salt`，不用 `hmac_salt` | 名单的哈希和别的散列对不上，连不起来；全部清除时换新盐 |
| 名单保留多久 | 90 天（`retention.reservationDays`）；群不在名单里了就删；告知记录清除时一起删 | 删掉以后那个人会再看到一次提示，无害 |
| 危险的消息不加那一行 | 危险路线和被判定为危险的回复不加 | 不在对处于危险的人的回复后面加告知文字 |
| 那一行放哪里 | 最后一段放得下就接在最后（来源行之后）；放不下而且不到 4 段就单独一段；4 段都满了就不加，也不记名单 | 只有带这一行的那一段确认发出才记名单；结果不确定的不记，可能再加一次。这一行单独过内容规则，命中只去掉这一行。不进她的上下文 |
| 那一行的开关 | 每群 `memberLine`，不写就是开；`clo group set <群> --member-line on\|off` | 测试脚手架默认关，旧测试的回复文字不变 |
| 没告知的群里 @ 她 | 记告警 `notice_pending_addressed`，受每小时 6 条的上限 | **已知缺口：** 没告知的群里有人处在危险中 @ 她，她不回。这是用户选的做法带来的 |
| live 下手加的群 | `clo apply` 不再因为新群没告知而拒绝（没有 owner 仍拒绝）；`clo group add` 和 `--search on` 在 live 下照旧拒绝 | 新群在 live 下只回 owner 命令和 `/clo notice` |
| 告知文字 | 按设计写：是 AI、不是真人、回复由 AI 生成、用的模型名（不说备案）、按接口和搜索写清发给谁、包括别人的消息、没有长期记忆、不能按人删、没有未成年人模式、找部署者、大部分只在测试中验证过、危险时找急救或报警（不写号码） | “不是法律意见”写在给 owner 看的地方，不写进给群友的告知 |

**第三步做了的（日志和告警的保留、故障 webhook、告警确认；用户原话见上面第 4、6 句）。** 只做了离线测试（单元测试、模拟的 systemctl、本机 127.0.0.1 上的模拟接收端），**没有发到任何真实地址**，用户现在也还没有接收端；没有在跑几个月的服务器上看过。

- **查了保留够不够（第 3 项）：** `clo.db` 本来有界（事件和发送 14 天、预算 90 天、计数到期清），只有没标记的告警一直留着。`events.jsonl` 从不轮转，可洛进程和控制台都往里写；`gateway.log` 只在启动时超过 20 MB 换一次、只留一份。所以不够，加了：可洛进程启动时和每小时一次，`events.jsonl` 超过 10 MB 或第一条早于 `retention.logDays`（新的可选项，默认 30 天）换成 `.1`，最多 5 份；`gateway.log` 超过 20 MB 换成 `.1`，最多 3 份（运行中复制后清空，启动前改名）；最后写入早于 `logDays` 的旧份删掉。没标记的告警 90 天（`retention.reservationDays`）后删。可洛进程不运行时不轮换。
- **故障 webhook（第 4 项；地址按 2026-12-14 那句放 `.env`）：** `.env` 的 `CLO_ALERT_WEBHOOK_URL`，按密钥对待：只有 `clo alerts push` 和 doctor（只查格式，不显示）读它，不打印、不记日志、不上命令行，可洛进程拿不到（不在交给它的名单里，`ensureOwnEnvClean` 也会挑出它）。没填就什么都不发。推送按种类各发一次 POST，正文只有 `{"kind","at"}`。开发目录只在 owner 运行 `clo alerts push` 时推送；服务器版 `clo install --alert-webhook` 另装每 5 分钟的定时器和 `OnFailure`。这是一个新的外发通道，按用户 2026-12-11 第 4 项算同意的。
- **告警确认（第 5 项）：** `clo status` 本来就只列没标记的，`--ack` 只标记列出的。补了 `clo alerts list [--all]`、`clo alerts ack <编号>… | --kind <种类> | --all`；`clo status` 的文字最多列最新 20 条，`--ack` 也只标记这 20 条，`--json` 列全部。
- **第 7 项**（新成员第一次 @ 时加一行）在第二步做了。第 6、8 项照旧待补。

## 开发时定的，用户还没有确认（2026-12-14，日志轮转、故障 webhook、告警确认）

| 事项 | 做法 | 说明 |
|---|---|---|
| 谁来推送 | 控制台命令 `clo alerts push`，不是可洛进程 | 可洛进程不拿地址，也不多一条外发路径；可洛进程死了也能报告 |
| 正文 | 只有 `kind` 和最近一次的时间（ISO）；没有详情、事件或群的散列、正文、服务方文字；回应正文不读 | 测试扫了接收端收到的每个请求、控制台输出和 `events.jsonl`，地址和详情都没有出现（同一次运行里正向对照：详情在 `clo.db` 里） |
| 地址要求 | 只认 https，不能带用户名密码；测试模式另外接受本机回环的 http（模拟接收端） | 写错时 doctor 的 `alert_webhook` 只提醒，不挡启动；推送拒绝，只说名字不说地址 |
| 推到哪里 | `clo.db` 的 control 行 `alert_push_mark`，对方返回 2xx 才前移；失败（非 2xx、超时 10 秒、连不上）下次重发 | 一次里有几种已经发出、后面一种失败时，下次这几种会重复一次。推送不标记已读 |
| 上限 | 一次最多 10 种，再多只发一条 `alerts_truncated`；不跟随重定向 | |
| 服务器版的单元 | `clo-qq-alert.service`（oneshot）和 `clo-qq-alert.timer`（开机 5 分钟后、之后每 5 分钟），`clo-qq.service` 加 `OnFailure=clo-qq-alert.service`。只在 `--alert-webhook` 时装，`--no-alert-webhook` 删，两个都不写时照原样留着并按这个目录重写，所以 `clo upgrade`、`clo install --move` 带过去；`clo uninstall` 一起删 | OnFailure 按 systemd 文档只在服务进入 failed 时触发（拒绝启动的退出码、到了重启次数上限），普通崩溃重启不触发；没有在真实的 systemd 252 上跑过 |
| 服务的检查 | 服务器版每次推送时看服务：failed 加一条 `bot_failed`；在运行但心跳连续两次停在同一个过期值（超过 90 秒）加一条 `bot_down`；每次故障各一条，恢复后清掉 | 只看一次会把刚启动、还没心跳的进程误报 |
| 开发目录 | 不自动推送，不建计划任务（Windows 上那算系统变更） | 可洛进程死掉时没人报告 |
| 迁出的目录 | 不推送 | 它的 `clo.db` 已经交给新目录 |
| 轮转的大小和份数 | `events.jsonl` 10 MB × 5，`gateway.log` 20 MB × 3，`logDays` 默认 30（可选，1 到 365） | 最早的事件记录最多留约 60 天（30 天换一份，那一份再留 30 天） |
| `gateway.log` 怎么轮转（和计划不同） | 计划写的是 `clo run` 每小时复制后清空，只在服务器版。实际由可洛进程自己在每小时的清理里做：它就是写这个文件的进程，同步的复制和清空中间不会漏它自己的行；开发目录的 `clo start` 也一样有。启动前照旧改名 | Windows 上文件被别的程序占着时这一次跳过，下个钟点再试 |
| 没标记的告警 | 90 天（`retention.reservationDays`）后删 | 以前一直留着 |
| `clo status` 的文字 | 最多列最新 20 条，`--ack` 只标记列出的 | `--json` 和 `clo alerts list` 列全部 |

## 用户定的（2026-12-15，型号和价格）

用户原话（2026-12-15）：

> 按你的建议改记录那句，联系方式先不加。“文中写死了 Opus 和 Haiku”，我要加设置，尝试支持Claude的全部模型（Fable/Opus/Sonnet/Haiku），你可以匹配当前的模型的id（例如前缀，claude-fable 等）自动体现模型使用的不同。然后，在配置文件修改所使用的模型。为了计费，你也还需要预留一个像现在硬编码Opus。或者干脆你写爬虫，定期（每天/在配置文件中用cron表达式配置/手动触发）从 https://platform.claude.com/docs/en/about-claude/pricing 读取并更新API价格

- “按你的建议改记录那句”指开发代理的建议：`persona/group-notice-lines.zh.json` 每套文字第 2 段的“本机的记录只有编号、判定和费用，不存消息正文和显示名。”改成“本机的记录只有编号（含收到过提示的成员的加密编号）、判定和费用，不存消息正文和显示名。”，再重新固定 `tests/fixtures/group-notice-lines.sha256`。不加联系方式。
- 开发代理接着问了两个问题，用户选的（选项原文）：
  - 抓到的价格和本地价格表不同时怎么办：“全部自动”。选项说明：涨价、降价都自动生效，只告警。最省事，但解析出错把价格读低了时，本地预算会少算，直到你发现为止。问题里还说：读失败或解析结果不合理时一律保留旧表并告警；外部硬上限不受影响。
  - 支持哪些型号：“只支持 5.x (Recommended)”。选项说明：Fable 5/5.1/5.2、Opus 5/5.5、Sonnet 5/5.5、Haiku 5.5；4.x 和 Mythos 拒绝并说明原因。
- 之后用户又定了一句（2026-12-15）：

  > 超过 $30 也自动生效，只告警

  开发代理原来让抓到的输出超过每百万 token $30 时整份不用（锁定时就超过的 Fable 除外），用户改成这样：抓到的价格超过 $30 也自动生效，告警 `price_changed` 里标出来（`code: above_ceiling`）。
- **放宽的规则：** `CLAUDE.md` §6 的“同型号涨价要 `--confirm-price`”和“输出超过每百万 token $30 要 `--confirm-price`”，对直连 Anthropic 时从价格页抓到的价格不再适用（涨价、降价、超过 $30 都自动生效，只告警）。手抄的价格表和 OpenRouter 目录的价格照旧；`clo model lock` 第一次锁定和锁定时超过 $30 仍要 `--confirm-price`。
- 换型号仍然算一次模型变更：启用 QQ 时要 `--qq-platform-notified`；`clo provider use` 和 `clo search enable` 清除“已告知”的规则不变。D3 后来改成按接收方组合记录，见“用户定的（2026-12-15，D3 按接收方组合记录）”。

这一轮分三步做：型号（第一步）、告知和 D3 文字里的型号名（第二步）、价格页抓取（第三步）。

**第一步做了的（型号）。** 只做了离线测试（单元测试、模拟的 OpenRouter 和 Anthropic 接口、真实的可洛进程加 mock QQ 和 mock 模型），**除了默认的 Opus 5.5 和 Haiku 5.5，别的型号没有真实调用过**。

- **型号表：** 新文件 `src/clo-plugin/lib/core/providers/modelLines.js`，列出 8 个型号（Fable 5.2、5.1、5，Opus 5.5、5，Sonnet 5.5、5，Haiku 5.5）、每个型号在两种接口上的 ID、判定怎么关思考、能用哪些 `effort`。程序按 ID 的前缀认型号线；表里没有的不发。4.x 和更早的型号、Mythos、`-latest`、带日期的快照、表里没有的 5.x 型号都拒绝，各说原因。
- **两种接口都能选：** OpenRouter 改 `claudeModel.id`、`decisionModel.id`，主模型多了选择器 `fable-latest`、`sonnet-latest`、`haiku-latest`；直连 Anthropic 改 `providers.anthropic.models`。改完运行 `clo model refresh`（或 `set-primary`、`set-decision`）或 `clo model lock --provider anthropic`，只改配置不生效。`clo provider add anthropic` 的默认型号还是 Opus 5.5 和 Haiku 5.5。
- **请求格式：** 回合的请求在每个型号上一样（不带 `thinking`），Opus 5.5 和 Haiku 5.5 的请求和以前逐字节相同。判定：Fable 和 Opus 5.5 关不掉思考，`effort` 写 `low`、`medium`、`high`，不带 `thinking`；Opus 5、Sonnet 5、Haiku 5.5 发 `thinking: {type: "disabled"}`，Sonnet 5.5 发 `{type: "between_tools"}`，都加 effort low。
- **价格表：** `versions.lock.json` 的 Anthropic 价格表按 2026-12-15 读到的价格页补齐 8 个型号（Fable 5.2 $8/$40，Fable 5.1 和 5 $10/$50，Opus 5 $5/$25，Sonnet 5.5 和 5 $2/$10，缓存价各自照抄；Opus 5.5 和 Haiku 5.5 没变）。Sonnet 5 的 $2/$10 是价格页脚注说的“首发价已经转为标准价”。
- “为了计费……预留一个像现在硬编码Opus”：手抄的价格表就是这个预留，抓取失败时用它（第三步）。

**第二步做了的（告知和 D3 文字里的型号名）。** 只做了离线测试（单元测试、模拟 QQ 加真实出口、真实的可洛进程加 mock QQ 和 mock 模型，两种接口各跑一遍），没有在真实 QQ 群里发过。

- **记录那句：** 6 套文字第 2 段都改成了用户同意的那句（“本机的记录只有编号（含收到过提示的成员的加密编号）、判定和费用，不存消息正文和显示名。”），`tests/fixtures/group-notice-lines.sha256` 重新固定。没有加联系方式。
- **型号名：** 6 套文字第 1 段的“回答用 Opus，判断要不要接话用 Haiku。”改成“回答用 {primary}，判断要不要接话用 {decision}。”，发送时由出口按在用的型号填成“Opus 5.5”这样的名字（按型号 ID 的前缀），再查长度和内容规则。每套文字必须各有一个 `{primary}`、`{decision}`，没有别的 `{…}`，读文件时就查。型号不在型号表里就不发，只回固定的“告知没有发出”，告警 `notice_unknown_model`，占位符到不了 QQ。文件开头的说明改成“文字里的模型名由程序按在用的型号填进去”，“草稿”两个字还在，文字仍待 owner 过目。
- **告知记录带型号：** `/clo notice` 的记录多存了当时的两个型号 ID；型号换了，这条记录就不再算已告知。这一版之前发的记录没有型号，文字只写了“Opus”“Haiku”，所以只在主模型是 Opus、判定模型是 Haiku 时还算数。
- **D3 要点：** 在终端里问 D3 时，要点里写在用的型号名（直连 Anthropic 用接口配置的型号；OpenRouter 用和配置对得上的锁定型号，没锁定的选择器写成“Opus（opus-latest，clo model refresh 后固定）”）。
- 长草稿 `persona/group-notice.zh.md` 和 README 里写死的 Opus、Haiku 改成按配置填，默认 Opus 5.5、Haiku 5.5。

**第三步做了的（价格页抓取）。** 只做了离线测试（单元测试，抓取用的是假的 fetch 和截取的页面片段）。解析器在开发容器里对真实页面读过一次（用 curl 经开发环境的代理取下页面，再离线解析）：2026-12-15 读到 8 个型号，和手抄的价格表一致。机器人自己的请求没有在真实网络上跑过。

- **只在直连 Anthropic 时用。** OpenRouter 的价格照旧来自它的模型目录（`clo model refresh`）。
- **怎么读：** 可洛进程按 `config.json` 的 `prices.fetchCron`（上海时间的五段 cron 表达式；不写或 `"default"` 是每天 4 点的某一分，`""` 关掉）读价格页的 Markdown（`https://platform.claude.com/docs/en/about-claude/pricing.md`），只用 GET，不带 Key，也不带任何用户数据。手动用 `clo prices fetch`，`--dry-run` 只显示会改什么、什么都不写，`--from-file` 解析一份存下来的页面（只能和 `--dry-run` 一起用）。`clo prices show`、`clo status` 显示现在按哪份价格算钱、上次和下次抓取。
- **全部自动：** 抓到的价格涨价、降价都自动生效，每个变了的型号记一条告警 `price_changed`，不要 `--confirm-price`。只用于已经锁定的型号。存在 `clo.db`（随 `clo move`、`clo upgrade` 带走），不改 `config.json` 和 `versions.lock.json`。
- **保留旧表：** 读失败、页面格式不对、结果不合理时整份不用，保留原来的价格（上次抓到的，没有就是锁定价），告警 `price_fetch_failed`，doctor 提醒一句。
- **为了计费的预留：** 手抄的价格表照旧是底子，第一次锁定从它来；一次都没抓成功时按它算钱。
- **输出超过 $30：** 抓到的价格超过每百万 token $30 也自动生效（用户定的，见上），这个型号的 `price_changed` 告警带 `code: above_ceiling`，`clo prices fetch` 也标出来。
- **不用过时的抓价：** 每次 `clo model lock --provider anthropic` 都清掉抓到的价格，下次抓取成功之前按刚锁定的价格算钱。`prices.fetchCron` 是 `""`（关掉）时，以前抓到的价格也不算，`clo prices fetch` 只能加 `--dry-run`。

## 开发时定的，用户还没有确认（2026-12-15，型号和价格）

| 事项 | 做法 | 说明 |
|---|---|---|
| 只发型号表里的 | 型号 ID 的形状对还不够，必须在 `modelLines.js` 的表里，表里写着这个型号的请求格式；新出的 5.x 型号要先加进表才能用 | 表外的型号请求格式和价格都没有核对过 |
| Sonnet 5 关思考 | 用 `disabled`，只在 effort low 下（判定本来就发 low） | 迁移指南说 `disabled` 能关，没写 effort 上限 |
| OpenRouter 上 Sonnet 5.5 的判定（用户已确认（2026-12-15，“都按你的建议”，见“用户定的（2026-12-15，型号、价格和 D3 的几项建议）”）） | `effort: none` 拒绝 | Sonnet 5.5 不接受 `disabled`，OpenRouter 怎么转 `none` 没有核实 |
| 关不掉思考的型号做判定 | `effort` 只能 `low`、`medium`、`high`，`maxTokens` 至少 2000（直连 Anthropic 时由配置检查，OpenRouter 上照旧由目录检查，并且按型号表也算） | 思考计入 `max_tokens`，200 放不下；判定会贵一些 |
| 选择器 | 解析出的最高版本必须在型号表里，否则拒绝；目录里要有这条线的别名行 | 以前 `opus-latest` 遇到新的大版本会解析过去，现在拒绝、要你写具体型号。除 Opus 以外别名行有没有没有核实 |
| 锁价要 `--confirm-price` 的情况（第一次锁定和锁定时输出超过 $30 这两种：用户已确认（2026-12-15，“都按你的建议”，见“用户定的（2026-12-15，型号、价格和 D3 的几项建议）”）） | 不变：第一次锁定、换型号、手抄价格表变了、输出超过每百万 token $30 都要；Fable 输出超过 $30，每次锁定都要 | 抓价（第三步）按用户的“全部自动”和“超过 $30 也自动生效”不再要它，但 `clo model lock` 时第一次选型号和输出超过 $30 仍要 |
| 抓价：锁定后清掉 | 每次 `clo model lock --provider anthropic` 清掉抓到的价格；`prices.fetchCron` 是 `""` 时抓到过的价格不算，`clo prices fetch` 只能试运行 | 刚确认的锁定价不会被更早抓到的价格盖住；关掉抓取就真的只按锁定价算 |
| 主模型的 `effort: none` | 两种接口上都拒绝 | OpenRouter 上怎么发没有核实，型号表只允许在固定的 effort 下关思考 |
| 高 effort 的提醒 | 直连 Anthropic 时，主模型 `effort` 是 `xhigh` 或 `max`、`maxTokens` 低于 64000 时提醒一句，不拒绝 | 迁移指南的建议值 |
| 换型号清除告知和 D3（D3 这一半后来改了，见“用户定的（2026-12-15，D3 按接收方组合记录）”；告知这一半和 live 下拒绝：用户已确认（2026-12-15，“都按你的建议”，见“用户定的（2026-12-15，型号、价格和 D3 的几项建议）”）） | 在用的主模型或判定模型真的变了时（`clo model refresh`、`set-primary`、`set-decision`、`clo model lock --provider anthropic`），清除 D3、每个群的“已告知”、`/clo notice` 的记录和提示过的成员名单，和换接口一样；只是价格变了不清；第一次锁定不算；live 下拒绝，先回 dry-run | 以前只有换接口和打开、换搜索才清。现在告知和 D3 里写着型号名，型号换了原来的告知就不对了。比以前严 |
| 告知里的型号名 | 由出口按型号 ID 填（“Opus 5.5”），型号不在型号表里就不发，告警 `notice_unknown_model` | 占位符不能发到 QQ |
| 这一版之前的告知记录 | 没有型号的记录只在主模型是 Opus、判定模型是 Haiku 时算已告知（版本不论） | 那时的文字只写了“Opus”“Haiku” |
| 抓价：怎么算“结果不合理” | 整页一起判断，一处不对就整份不用：表头和每个价格格子的格式；每个型号缓存读 < 输入 < 输出，5 分钟缓存写是输入的 1.2–1.3 倍，1 小时缓存写是 1.9–2.1 倍；至少读到 4 个型号；在用的型号必须在；每个价格和上次抓到的、锁定价、手抄表比都在 1/3 到 3 倍之间；长提示价从哪里开始不能低于一次调用能发的输入 | 3 倍以外的变动要发新版本、改手抄表。网页（HTML）不解析，只认 Markdown |
| 抓价：调用中途价格变了 | 按开始时和结束时两个价格里贵的结算 | 价格变的那一刻不会少算 |
| 抓价：默认时间（用户已确认（2026-12-15，“都按你的建议”，见“用户定的（2026-12-15，型号、价格和 D3 的几项建议）”）） | 每天上海时间 4 点，分钟由这台机器 `clo.db` 的盐算出来，每台机器固定、彼此错开；`status` 显示算出来的表达式 | 不让所有安装同一分钟去读 |
| 抓价：分钟只能写一个数 | cron 表达式的分钟只能是一个数，一天最多 24 次 | 价格一天变不了几次 |
| 抓价：启动时补抓 | 上次成功抓取超过一天（或从没抓过）时，启动后 1 到 5 分钟补抓一次 | 机器关着错过了定时 |
| 抓价：dry-run 也抓 | 只要接口是 Anthropic，dry-run 和 live 都按时抓 | 抓价不花钱，不调模型 |
| 抓价：告警内容 | `price_changed` 每个型号一条，只有型号、变了几项、第一项的名字和新旧价格，新价格输出超过 $30 时另带 `code: above_ceiling`；`price_fetch_failed` 只有原因代码 | 告警不带页面文字 |
| 抓价：长提示词价格不见了 | 锁定价、手抄表或上次抓到的价格里某个型号有长提示词的价格（Haiku 5.5 超过 100,000 token 的那一行），抓到的页面里没有了：整份不用，告警 `price_fetch_failed`（`check_long_dropped`） | 审查发现：以前这样的页面能通过，长提示词会按短提示词的价格算，少算约 5 倍。少了一行是页面格式变了，不是价格变了 |
| 抓价和锁定同时发生 | 每次 `clo model lock --provider anthropic` 先清掉抓到的价格、记一个锁定序号，再写锁定。抓价在读页面之前读这个序号，写之前再核对（同一个事务），变了就这次读到的都不用（`superseded`），不告警 | 审查发现：以前读页面途中锁定的话，锁定清掉抓到的价格之后，读完的这次又把锁定之前读到的页面写回去 |
| 抓价：cron 表达式 | 永远对不上任何一天的表达式（比如 `0 4 31 2 *`）在 `clo apply` 时拒绝 | 不然抓取悄悄地一直不跑 |
| Sonnet 5.5 的型号检查（用户已确认（2026-12-15，“都按你的建议”，见“用户定的（2026-12-15，型号、价格和 D3 的几项建议）”）） | `key_valid` 要读到 `capabilities.thinking.types.between_tools.supported`，这条路径接口说明里没有，读不到就不过 | 已知限制，没有放宽；判定模型是 Sonnet 5.5 时直连 Anthropic 进不了 live，等真实读一次型号信息再定 |
| Sonnet 5.5 做判定模型（用户已确认（2026-12-15，“都按你的建议”，见“用户定的（2026-12-15，型号、价格和 D3 的几项建议）”）） | 现在两种接口上都不能 live：OpenRouter 上 `none` 被拒，Anthropic 上 `key_valid` 不过（上一行） | 它做主模型不受影响 |

## 用户定的（2026-12-15，D3 按接收方组合记录）

用户原话（2026-12-15）：

> 那可以分模型记录D3，如果换回旧的模型就不用再询问了

开发代理接着问告知要不要也按组合保留，用户原话：

> 告知不用按组合保留，照旧清除

用户同意的是开发代理的这个提议：一条 D3 属于一个接收方组合；换到没记录过的组合时照旧（终端里问，没有终端就拒绝 live）；换回记录过的组合时那条记录照样适用、不再问；旧记录和原话都留着，`clo status` 显示现在适用哪一条，另加一条命令删记录；告知不按组合保留。

开发代理问关掉搜索算不算换组合（开发代理倾向算：新组合没有记录就重新问，最稳，第一次多问一句），用户原话：

> 关掉搜索算换组合，按你的倾向来

- **放宽的规则：** `CLAUDE.md` §6“两种接口都一样”和第二节的“模型变更清除 D3”。现在模型变更只清除告知；D3 换成新组合的记录，没有就要重新记录。告知的规则不变。
- **关掉搜索：** 算换组合（上面的原话）。没有搜索的组合有自己的记录就用它，没有就没有 D3。live 下关搜索、又没有那条记录时具体怎么做（终端里问；没有终端或没有输入就先切到 dry-run 再关，不拒绝关搜索）是开发时定的，用户还没有确认，见下一节“关掉搜索”一行。
- **只做了离线测试**（单元测试，模拟的 OpenRouter 接口和假的终端）。

## 用户定的（2026-12-15，搬机器时 D3 照旧清除）

用户原话（2026-12-15）：

> 搬机器时 D3 记录照旧清除就行

- **确认的做法：** `clo move import` 清掉 `acks.d3` 和所有按组合的记录（`acks.d3Records`；开发中的版本写过的 `acks.d3For` 也清掉）。这一条原来是开发时定的（下一节），现在由用户确认。理由照旧：换了机器，所在地区可能变了，这对每个组合都一样。
- **只做了离线测试。**

## 用户定的（2026-12-15，型号、价格和 D3 的几项建议）

开发代理列出了几项开发时定的做法，请用户确认（编号照开发代理的原单）：

2. 第一次 `clo model lock` 一个型号仍要 `--confirm-price`，锁定时输出超过每百万 token $30（Fable）也要；之后抓到的价格自动生效。
3. live 下换型号拒绝（先回 dry-run）；换型号清除每个群的“已告知”，因为告知里写着型号名；只是价格变了不清。
4. D3 只能在模型锁定之后记录（`clo mode live` 本来就要锁定；`clo setup` 走到 D3 时还没有锁定，就说一句，把 D3 留到以后）。
5. Sonnet 5.5 暂时不能当判定模型（它关思考的方式在 OpenRouter 上不支持，在 Anthropic 上核对不了）；要用它得先做一次小的付费探测，现在不做。
6. 默认的价格抓取是每天上海时间 4 点的某个固定分钟，可以在 `prices.fetchCron` 里改，`""` 关掉。

用户原话（2026-12-15）：

> 都按你的建议

- **确认的做法：** 上面五项照现在的代码，不改行为。下面“开发时定的，用户还没有确认（2026-12-15，型号和价格）”和“开发时定的，用户还没有确认（2026-12-15，D3 按接收方组合记录）”里对应的几行标成用户已确认；那两节的其他行照旧是开发时定的。
- 第 2 项只确认了第一次锁定和锁定时超过 $30 这两种情况；同一行里的“换型号、手抄价格表变了也要”仍是开发时定的。
- 第 3 项的 D3 一半早已改成按接收方组合记录（“用户定的（2026-12-15，D3 按接收方组合记录）”），这里确认的是告知那一半和 live 下拒绝。
- 第 5 项：付费探测要用户另外同意金额，这次没有做。
- **都只做了离线测试。**

## 用户定的（2026-12-15，D3 的两项开发时做法）

开发代理请用户确认两项开发时定的做法：

1. `acks.d3Records` 里手写的一条，只要形状对、又是现在这个组合的，也算数：程序分不出它和 `clo ack d3` 写的。
2. `clo upgrade` 遇到旧版本的那句 D3（只有 `acks.d3`）：接收方变了，或升级后的模型还没锁定，就清掉并说一句，之后要重新 `clo ack d3`；接收方没变、模型也锁定了时记到升级前的组合下。现在还没有任何发布，实际碰不到。

用户原话（2026-12-15）：

> 上面两件开发时定的事，按现在的做法确认

- **确认的做法：** 两项照现在的代码，不改行为。下面一节“存在哪里”“旧版本的 D3”两行里对应的话标成用户已确认。
- **都只做了离线测试。**

## 开发时定的，用户还没有确认（2026-12-15，D3 按接收方组合记录）

| 事项 | 做法 | 说明 |
|---|---|---|
| 组合是什么 | 对话接口的种类（`openrouter` 或 `anthropic`）和它的主机、主模型 ID、判定模型 ID、搜索接口（`none`、`openrouter-sonar`、`perplexity-search`）和它的型号、主机。现在用的组合按 `config.json` 加磁盘上的锁定算（`clo status`、`clo d3 list`、`clo mode live`、`clo apply`、`clo start`、doctor、`clo ack d3` 都用它）：模型要锁定、锁定的和 `config.json` 写的一致，直连 Anthropic 也一样（`config.json` 里写着型号 ID，但没锁定或锁定的是别的型号时，组合定不下来）。生效的运行配置（`effective.json`）只用在两处：换组合时作为“原来的组合”，以及旧版本那句 D3 找归属时作为候选之一（它的两个模型都要带着锁定的价格才算定下来） | 和 `clo upgrade` 比较接收方时用的是同样几项，所以升级时只要接收方变了（新版本换了搜索型号或主机也算），组合就变了，旧记录不会被当成新组合的。以前只有前四项，审查发现新版本只换了搜索型号时 D3 会被悄悄保留，改成现在这样 |
| 什么时候能记录（用户已确认（2026-12-15，“都按你的建议”，见“用户定的（2026-12-15，型号、价格和 D3 的几项建议）”）） | 只有组合定下来时（模型已锁定，`config.json` 的模型和锁定的一致，直连 Anthropic 也一样；组合按锁定的模型和真正会用的搜索接口算）。定不下来时 `clo ack d3` 拒绝，`clo mode live`、`clo upgrade`、`clo setup` 在终端里也不问，都说一句“先锁定模型（clo model refresh / clo model lock …），再记录 D3”。`clo setup` 走到 D3 这一步还没有锁定时，说一句，留到以后 | 这一版的简化（编排方定的，2026-12-15）：以前允许锁定之前记录，记的是配置里写的模型名，再在锁定时、换组合时按模型名对号，规则多、审查一再发现漏洞。现在不在定不下来的时候记，也就不用对号 |
| 存在哪里 | `config.json` 的 `acks.d3Records` 每个组合一条：组合、原话、记录时间。最多 32 条，超出时删最早的。`acks.d3` 只是现在这个组合的那条记录的原话，程序写它时总是取现在这个组合的记录，没有就空着。算不算数只看记录：所有 live 检查（`clo mode live`、`clo apply`、`clo start`、doctor 的 `live_gate`）和 `clo status`、`clo d3 list` 都用同一条规则（`d3InForce`）：现在这个组合有记录才算有 D3，`acks.d3` 里写的是什么不影响。唯一的例外是有记录之前的旧配置（见下面“旧版本的 D3”）。模板 `config.example.json`、`clo move import` 和控制台新建的 `acks` 都带着 `acks.d3Records`（可以是空的），所以手打进 `acks.d3` 的话从不会被当成旧版本的。`acks.d3Records` 里手写的一条，只要形状对、又是现在这个组合的，也算数：它和 `clo ack d3` 写的分不出来（用户已确认（2026-12-15，“上面两件开发时定的事，按现在的做法确认”，见“用户定的（2026-12-15，D3 的两项开发时做法）”）） | 记录跟着 `config.json` 走。以前开发中的版本另有 `acks.d3For`（这句话是给哪个组合或哪些模型名说的），现在去掉了：读到时照收，下一次写 D3 时删掉 |
| 记录记在哪 | 记在记录那一刻的组合下，只记在那里。同一个组合再记一次，换掉那个组合原来的记录，并说一句 | 任何路径都不把一句话记到它不是为之记录的组合下 |
| 什么时候换 | 组合一变就换：`clo model refresh`、`set-primary`、`set-decision`、`clo model lock --provider anthropic`（包括第一次锁定）、`clo provider use`、`clo search enable`、`clo search disable`、`clo upgrade`（接收方变了）。原来那条记录留在原来的组合下；新组合有记录就用它，没有就没有 D3（终端里问，没有终端就拒绝 live）。每次都说一句，说的都是实际发生的事 | 每群搜索开关不改组合（组合按全局的搜索接口算），所以不换 D3 |
| 关掉搜索 | 算换组合（用户原话见上一节）。live 下关搜索照样可以（它只拿走东西）：没有搜索的组合有记录时照旧 live；没有记录、又在终端里时，显示 §4.2 要点请你输入，记在没有搜索的组合下，照旧 live；没有终端或没有输入时，先切到 dry-run 再关，并说一句 | live 要有现在这个组合的 D3。拒绝关搜索会让检索词继续发出去，所以选了切 dry-run |
| live 下的其他换组合 | 换型号在 live 下本来就拒绝；万一组合变了而新组合没有记录（比如只有型号 ID 变了、显示名没变），也在写任何东西之前拒绝，先回 dry-run | |
| 手改的 `acks.d3` | 有 `acks.d3Records`（或有 `acks.d3For`）时，`acks.d3` 里的字从来不算数，算数的只有现在这个组合的记录：手写一句、把记录删掉，`clo status`、`clo d3 list`、doctor、`clo apply`、`clo start`、`clo mode live` 都一样当作没有 D3；记录还在时照样算有。`acks.d3` 里的字不是任何组合的记录时，`clo status`、`clo d3 list` 说一句；下次 `clo mode live` 或换组合时清掉并说一句，现在的组合有记录就换回那条。`acks.d3` 里是别的组合的记录（比如改了 `config.json` 的模型还没 `clo model refresh`）不叫手改：那条记录留在它的组合下，组合定不下来时说“定不下来”，不说“不算数” | 不把它当成哪个组合的记录。审查发现以前只在 `clo mode live` 时不算数，已经 live 时 `clo apply`、doctor 照样认它，现在统一了 |
| 旧版本的 D3 | 只有 `acks.d3`、没有 `acks.d3Records` 也没有 `acks.d3For` 的一句，在下一次 `clo mode live`、`clo ack d3`、换组合或 `clo upgrade` 时，记到它适用的那个组合下：上一次生效的运行配置的组合和现在配置算出的组合，定下来的那个；两个都定下来又不一样、或都定不下来时清掉，并说一句。`clo upgrade` 只在接收方没变、升级后的模型也锁定了时把它记到升级前运行的那个组合下（那时两边是同一个组合），否则清掉并说一句：升级交接里看不出旧版本的组合当时定没定下来（用户已确认（2026-12-15，“上面两件开发时定的事，按现在的做法确认”，见“用户定的（2026-12-15，D3 的两项开发时做法）”））。迁移之前它只在现在的组合定下来、又正是它适用的那个组合时算数（`clo status` 写明是以前的版本记的）；组合定不下来、或它适用的是别的组合、或定不下它适用哪个组合时不算数，`clo status`、`clo d3 list`、doctor 都这样说 | 不猜它属于哪个组合 |
| `clo upgrade` | 记录跟着 `config.json` 带到新目录；接收方变了时按上面换，新组合以前记录过就不问。接收方没变、升级后的模型也锁定了时，旧版本的那句迁移到升级前的组合下，否则清掉（见上一行） | |
| 删记录 | `clo d3 list` 列出现在的组合、它有没有记录、每条记录和原话；`clo d3 forget <编号>` 删一条；live 下不能删现在这个组合的那条 | |
| 显示 | `clo status` 的 D3 一行写现在的组合、它有没有记录、记于哪天、另有几条别的组合的记录。现在的组合和 `clo d3 list`、`clo mode live` 一样，按 `config.json` 和锁定的模型算（以前按生效的运行配置算，改了 `config.json` 没 apply 时两边说的不一样） | |

## 发布流程的测试分片（2026-12-15，用户要求；分法是开发时定的，用户还没有确认）

用户的原话：“Release的CI项目我希望也分片，不然发布要跑太久了”。第一次发布（`v1.0.0-rc1`）从推标签到发布完用了约 27 分钟，离线测试是 `build` 任务里不分片的一步。分片是用户定的，下面的分法是开发时选的，用户还没有逐条确认。

| 事项 | 做法 | 说明 |
|---|---|---|
| 分几片 | `release.yml` 新加任务 `tests`，4 片：`tests/e2e-own`、`tests/seam`、`tests/unit` 用 mock OpenRouter 分 2 片，`tests/e2e-own` 用 mock Anthropic 再分 2 片 | 和 `tests.yml` 的 own-linux 任务的 4 行一字不差，`tests/unit/release-workflow.test.mjs` 核对两边相同。跑的文件和原来不分片时一样 |
| 和打包的先后 | `tests` 和 `build`（打包、容器检查）同时开始，互不等待；`publish` 要等两边都通过（`needs: [build, tests]`） | 任何一片失败或被取消，`publish` 不运行，什么都不发布。原来测试不通过就不打包，现在照样打包和做容器检查，只是不发布 |
| 什么时候跑 | 只在标签上跑（`startsWith(github.ref, 'refs/tags/')`）。推到工作分支、PR、手动触发照旧不跑这些测试，`tests.yml` 会跑 | 这个任务不检查标签格式：过了过滤、但被 `build` 的检查拒绝的标签（如 `v01.2.3`）也会跑完 4 片，不发布 |
| 任务的名字 | `Release · tests`，名字里不写表达式；矩阵多了一个 `label` 列表，和 4 行的 `label` 相同 | 原来名字是 `Release · tests · ${{ matrix.label }}`，任务被跳过时 GitHub 不展开矩阵，每次分支推送都把这串表达式原样显示出来，用户要求改掉（2026-12-15）。现在跳过时显示 `Release · tests`（已观察）；真跑时 GitHub 在名字后面只加 `label` 的值，如 `Release · tests (mock OpenRouter (1/2))`（2026-12-15 推 `v1.0.0-rc2` 时看到，一次） |
| `build` 任务 | 不再装测试工具（`setup.sh` 不带 `--tests`），超时从 90 分钟改成 30 分钟；`tests` 每片 45 分钟，和 `tests.yml` 一样 | |
| 预计多快 | 按 `tests/shard-times.json` 估，每片测试约 6 到 7 分钟，加上安装和之后的 `publish`。这是当时的估计。2026-12-15 推 `v1.0.0-rc2` 时量过一次：4 片含安装各用 7 分 27 秒、8 分 3 秒、6 分 16 秒、6 分 22 秒，整个发布 8 分 19 秒 | 一次样本 |
| 状态 | **在 GitHub 上跑通过一次（2026-12-15，`v1.0.0-rc2`，一次样本，已观察）**，见“第二个预发布 `v1.0.0-rc2`（2026-12-15）”。离线有 `tests/unit/release-workflow.test.mjs`（读工作流文字，再把那段脚本用本机的 bash 和一个只记参数的假 `node` 跑一遍） | 没有见过的：有一片失败或被取消时 `publish` 不运行（GitHub 对 `needs` 的规定）；不合格的标签白跑 4 片 |

## 用户定的（2026-12-15，允许开发代理推 `v1.0.0-rc2`；最后是用户自己推的）

用户的原话：“等那边完成，推 v1.0.0-rc2，我允许你推标签”。“那边”是分支上最新提交的离线测试（`tests.yml`）。

| 事项 | 决定 | 说明 |
|---|---|---|
| 谁推这个标签 | 用户允许开发代理推 `v1.0.0-rc2`，等标签所在提交的离线测试在 GitHub 上全部通过之后 | 这放宽了“标签由仓库所有者推送，开发代理不推标签”，**只对这一个标签**。以后的标签照旧由仓库所有者推，除非用户再说 |
| 实际发生的 | **开发代理没有推成，标签是用户自己推的。** `3b0e0b2` 的离线测试全部通过后，开发代理在云端会话里 `git push` 标签两次都返回 HTTP 403（第二次在用户改了 GitHub App 授权之后），经 GitHub 接口建标签也被那个会话的代理拒绝（“Write access to this GitHub API path is not permitted through this proxy”）。同一个会话往工作分支推提交是成功的。之后用户在自己的机器上推了标签 | 被拒的原因没有看到规则原文；按表现是那个云端会话只放行往工作分支推提交。开发代理没有再换别的办法 |
| 推在哪 | 工作分支 `claude/elegant-ptolemy-hofhze` 的 `3b0e0b2`（记下这一节最初版本的那个提交） | 和 `v1.0.0-rc1` 一样没有合进 `master` |
| 为什么推 | 让分片后的发布流程第一次真的运行；有了第二个版本，才能在服务器上试 `bin/clo upgrade` 和 `--rollback` | 结果见下一节 |

## 第二个预发布 `v1.0.0-rc2`（2026-12-15）

一次样本，都是开发代理经 GitHub 接口和下载看到的（已观察），除非另写。**这只说明发布流程，不是真实 QQ 验收，也不说明 rc2 在任何服务器上跑过。**

- **标签：** 用户在 `3b0e0b2` 上推了 `v1.0.0-rc2`（标签在远端指向这个提交，已观察；谁推的是用户说的）。推之前这个提交上 `tests.yml` 的 Linux 4 片和 Windows 3 片都通过。
- **发布流程：** `release.yml` 20:32:20 UTC 开始，20:40:39 结束，共 8 分 19 秒，全部通过（`v1.0.0-rc1` 那次约 27 分钟，测试还不分片）。`tests` 的 4 片和 `build` 同时开始：mock OpenRouter 两片 7 分 27 秒和 8 分 3 秒，mock Anthropic 两片 6 分 16 秒和 6 分 22 秒（含安装）；`build`（打包和容器检查）12 秒；`publish` 在最后一片结束后 3 秒开始，用了 9 秒。
- **任务的名字：** 4 片显示为 `Release · tests (mock OpenRouter (1/2))` 这样，后缀只有 `label`。
- **发布：** GitHub 上是预发布（pre-release），带 `clo-server-install.sh`、`clo-server.tar.gz`、`clo-server.tar.gz.sha256`。开发代理下载过一次：`.sha256` 和压缩包对得上；安装脚本里 `CLO_VERSION_DEFAULT` 是 `v1.0.0-rc2`；压缩包的顶层目录是 `clo-server-v1.0.0-rc2/`；`releases/latest/download/clo-server.tar.gz` 仍然返回 404（两个都是预发布）。
- **和 rc1 的差别：** `2bff755` 到 `3b0e0b2` 之间 `src/`、`server/`、`persona/`、`policy/`、`scripts/`、锁文件和两个模板都没有改动（`git diff --stat` 为空），改的是文档、工作流和测试。所以从 rc1 升到 rc2 只能验证升级这件事本身，验证不了“两个代码不同的版本之间”。
- **没有做的（写这一节时）：** 没有在任何机器上装过 rc2；`bin/clo upgrade`（rc1 到 rc2）和 `--rollback` 没有试（之后同一天都试了，见下一节）；有一片测试失败时发布被挡住没有见过；正式发布没有发过。

## `clo upgrade` 第一次在真实服务器上运行（2026-12-15，rc1 到 rc2）

一轮：两次升级、一次回滚，同一台服务器（用户的 Debian 12，真实的 systemd 用户服务），开始时是 live。下面是用户贴出来的命令输出和用户说的话（开发代理看到的是这些，没有看到服务器本身）。**两个版本的程序代码相同，所以这只说明升级和回滚这件事本身；这不是真实 QQ 验收。**

1. **不带参数：** `bin/clo upgrade` 查最新的正式发布，下载返回 404，输出说明预发布要用 `--version <标签>` 指明，“什么都没有改”。只有预发布时就该这样。
2. **`bin/clo upgrade --version v1.0.0-rc2`，一次做完，没有中断：**
   - 从带标签的地址下载，`.sha256` 一致，`MANIFEST.sha256` 核对通过，解到旁边的新目录，`npm ci --omit=dev --ignore-scripts` 装了 2 个包，0 个漏洞报告。这是第一次从真实的发布下载升级。
   - 新版本的预检通过（配置有效，doctor 通过，接收方和模型没有变化）。
   - 停服务，旧目录锁住，状态导出，新目录接手：账本和未结算额、去重、每日计数、4914/4915 锁存、暂停、告警、回复引用都带过来；预计 0 条发送记成不确定，0 笔预留记成未结算。
   - 写了用户服务单元，启动，等到了 READY。身份确认保留（AppID 和 READY 用户名都和确认过的一样）；每个群的“已告知”和 D3 记录保留（对话接口、模型和搜索接口都没有变）。
   - 模式回到 live：输出写着重新检查了 `clo mode live` 的全部前置条件，都通过。
   - 旧目录留着 `.env`、日志和一份过时的 `clo.db`，没有删。
3. **在旧目录里运行 `bin/clo upgrade --rollback`：** 拒绝，只说“这个目录的状态不是 clo upgrade 带过来的（没有上一个版本的记录），没有可以回滚到的目录”，什么都没有改。拒绝是对的（回滚要在新目录里运行），但这句话没有说状态去了哪里，读起来像出了错。之后改了：一次做完的升级留下的旧目录里，它说出当时接手的目录，并说回滚要到现在运行的那个目录里运行；升级停在半路、或回滚回到这里只差最后一步时，它不这样说，只让人先看 `bin/clo upgrade --status`。只做了离线测试，下一个版本才带这个改动。
4. **在新目录里运行 `bin/clo upgrade --rollback`，一次做完：** 上一版的预检通过；停服务，新目录锁住，现在的状态导出，rc1 的目录接手（同样的那几项都带回去，预计 0 条不确定、0 笔未结算）；服务单元指回 rc1 的目录，启动，等到了 READY；身份确认、“已告知”和 D3 保留；模式回到 live，输出写着全部前置条件重新检查通过。rc2 的目录锁住留着。回滚没有下载任何东西。
5. **rc2 的目录还在时再升：** 在 rc1 的目录里 `bin/clo upgrade --version v1.0.0-rc2` 拒绝，说那个目录已经存在、不覆盖，确认里面没有要留的东西后 `rm -rf` 它再重新运行。什么都没有改。
6. **用户删掉 rc2 的目录后再升一次，一次做完：** 和第 2 步一样的各步都通过（下载、核对、`npm ci`、预检、交接、READY、身份和“已告知”、D3 保留、回到 live）。现在运行的是 rc2，rc1 的目录锁住留着。
7. **第二次升级之后（只有这一次看了）：** 用户贴了 `bin/clo status` 和 `systemctl --user status clo-qq`。`status`：live，已连接，心跳新鲜，身份已确认，D3 已记录，对话直连 Anthropic，搜索 `perplexity-search`，测试群已告知，未结算 0 笔，发送结果不确定 0 条，三条告警都是 12 月 3 日和 4 日的旧告警，第一行写着上一个版本的目录和可以回滚。服务是 active (running)，内存 69.0M。用户说 @ 了她一次，正常回复，只回了一次。
8. **每次输出的最后一行**都说“这条命令只做过离线测试，没有在真实服务器上跑过”，已经不准确（rc2 里还是这句）。之后改成“主要靠离线测试，在真实服务器上只跑过很少几次”，下一个版本才带这个改动。
9. **回滚的输出里**写着要再升到那个版本就“先把它整个删掉（rm -rf），再 bin/clo upgrade”。现在只有预发布，实际还要加 `--version <标签>`，这句话没有说（rc2 里还是这句）。之后改成写出 `--version <那个版本>`，并说明不带 `--version` 时升到的是最新的正式发布；只做了离线测试，下一个版本才带这个改动。

**没有看的和没有做的：** 第一次升级之后和回滚之后的 `status`、服务状态和群里的回复都没有看；`--check`、`--continue`、`--abort`、`--status` 没有在真实服务器上跑过；中途断掉的情况没有遇到；两个代码不同的版本之间没有试过；回滚到 rc1 之后那一段时间里有没有处理过群消息不知道。

## 用户定的（2026-12-15，服务器版的新布局）

真实服务器上那一轮升级之后，用户问：版本切换带来多个 `~/clo-server-v1.x.x-rcx` 目录是不是不合理，有没有更合适的文件系统管理办法（原话“版本切换随之而来的多个~/clo-server-v1.x.x-rcx的路径是不是是不太合理……有没有更合适的版本切换的文件系统管理逻辑？你想一下方案”）。开发代理给了三个方案，用户选了第一个（原话“按第一个方案做，先写详细设计，有需要我做决定的可以问我，然后开工作流实现”）：程序和数据分开，一个 `current` 链接指向在用的版本，升级是切链接，回滚是切回去，另加一条清理命令。之后开发代理问了四个问题，下面是用户选的。设计在 [docs/xdg-layout-design.md](docs/xdg-layout-design.md)（英文）。**写这一节时只有设计，没有实现，也没有测试。**

**2026-12-16 补记：** 之后按这一节实现了（五步：路径和布局识别、安装脚本、`clo upgrade`、`clo move`、文档）。**只做了离线测试，安装步骤另外在 CI 的容器里跑过；没有在任何真实服务器上跑过，也还没有用新布局的发布。** 合同现在是 [docs/server-layout.md](docs/server-layout.md)，上面那份设计稿只剩一段指向它的说明。表里的五项都照做了：没有专门的迁移代码；旧的并排目录升级机制已经从代码里删掉；`v1.0.0-rc1`、`v1.0.0-rc2` 的 `bin/clo upgrade` 到不了新布局的版本这一点是照两边的程序读出来的，没有实际试过。

| 事项 | 决定 | 说明 |
|---|---|---|
| 方向 | 程序、配置、状态分开放；版本目录里只有程序；`current` 链接指向在用的版本；升级和回滚是切这个链接；有清理旧版本的命令 | 这改掉了以前“新旧目录并排、旧版本导出、新版本接手”的做法（那是开发时定的，见“开发时定的，用户还没有确认（2026-12-11，`clo upgrade`）”）。U1 到 U5 不变 |
| 放在哪里 | 按 XDG 拆开：程序在 `~/.local/share/clo-qq`，配置在 `~/.config/clo-qq`，状态在 `~/.local/state/clo-qq` | 开发代理推荐的是放在一个目录里，用户选了这一项 |
| 现在这台服务器怎么迁 | 用现有的 `clo move`：全新安装新版本，旧目录里导出，新安装里导入 | 不写专门的迁移代码。按搬迁的规则，身份确认、D3 和各群的“已告知”清除，要重做 |
| 数据库格式变了之后的回滚 | 和现在一样：会改格式的升级要 `--accept-no-rollback`，之后 `--rollback` 拒绝。升级前留一份数据库备份，只供手动救急，没有命令会自动用它 | |
| 旧的并排目录升级机制 | 整块删掉。`v1.0.0-rc1`、`v1.0.0-rc2` 不能用 `bin/clo upgrade` 直接升到新布局的版本，只能按上面的办法迁一次 | |

## 开发时定的，用户还没有确认（2026-12-15，服务器版的新布局）

按上一节做设计时开发代理自己选的，**用户还没有逐条确认**，不同意就改。写这张表时都还没有实现；2026-12-16 都已经实现，只做了离线测试（见表末的“状态”一行）。表的后半部分（从“实现时定下来的”起）是实现时又定下来的，和设计稿不一样的地方也在那里，同样没有经用户确认。

| 事项 | 做法 | 说明 |
|---|---|---|
| 不读 `XDG_DATA_HOME`、`XDG_CONFIG_HOME`、`XDG_STATE_HOME` | 三个位置固定是家目录下的 XDG 默认位置。这三个变量有一个指到别处时，安装脚本和 `clo install` 拒绝 | 和现在 `clo install` 对 `XDG_CONFIG_HOME` 的做法一样：shell 和 systemd 用户实例里的值可能不同，两个值就是同一个 AppID 的两份状态 |
| 一个用户只装一份 | 程序目录里已经有 `current` 时，安装脚本拒绝 | |
| 版本目录的名字 | `releases/clo-server-<版本>`，就是压缩包的顶层目录名 | 压缩包的格式和核对不用变 |
| `~/.local/bin/clo` | 安装脚本建一个指向 `current/bin/clo` 的链接；那里已经有别的东西时不动它，只说一句（**2026-12-16 补记：** 用户改了这一条，现在是拒绝安装，建不了就失败并恢复，见“用户定的（2026-12-16，安装失败就恢复、文件核对、自定义规则、卸载）”）。不改任何 shell 配置文件 | 不然每次都要打很长的路径。这是在程序目录之外新建的一个文件 |
| 不是 `current` 的版本拒绝运行 | 新布局下每条命令先看自己是不是 `current` 指的那个版本，不是就拒绝；只有升级预检例外 | 所有版本共用一份配置和状态，旧版本的 `bin/clo` 不能再碰它 |
| 上一个版本记在哪 | 程序目录里的 `previous` 链接。回滚之后它指向刚离开的那个版本，所以可以再回滚一次回去，也可以用 `clo upgrade --version` 回去，都不用删目录、不用重新下载 | 以前是数据库里的升级链，只能回一步，再升要先删目录 |
| 切换由谁做 | 在用的版本做到切链接为止（核对、目标版本的预检、停服务、备份、切）；切过去之后由目标版本自己的代码收尾（`apply`、doctor、启动、等 READY、身份、D3、回到 live） | 和以前“旧版本导出，新版本接手”同一个道理：每个版本用自己的规则检查 |
| 切之前先把模式写成 dry-run | 切链接之前 `config.json` 的模式改成 dry-run，原来的模式记在升级记录里；全部检查通过后才放回 live | 切完到收尾之间进程崩溃被 systemd 重启时，起来的是 dry-run，不会在检查之前回复 |
| `versions.lock.json` | 新布局下读写的是配置目录里的那一份；每次切换时用目标版本的那份重写，再把这台机器的模型和搜索锁定合并进去 | 这个文件既随发布带（价格表、版本号），又存着这台机器的锁定 |
| `--prune` | `clo upgrade --prune` 只列出，加 `--confirm` 才删；只删 `releases/` 下不是 `current`、不是 `previous`、名字和内容都像版本目录的那些；不碰配置、状态和备份 | 只在 owner 运行时删（U1 的意思） |
| 没有装在新布局里的发布目录 | 还能像以前一样运行（`clo start`、`clo install`），但 `clo upgrade` 拒绝，并指向 `clo move` | 手动解开的压缩包和测试都是这种 |
| `clo policy rule disable` 的改动不随版本走 | 不改。它改的是版本目录里的 `policy/rules.json`，换版本后要重做 | 以前的布局也是这样，记为已知限制 |
| **实现时定下来的（2026-12-16）** | 下面各行是写代码时定的，设计稿里没有，或者和设计稿不一样 | 合同是 docs/server-layout.md，以代码为准 |
| 安装标记坏了 | `clo-base.json` 存在但读不出来、或内容不是这个布局的：拒绝运行（退出码 78），不当成单目录 | 当成单目录的话，程序会到版本目录里去找 `.env` 和 `clo.db` |
| 第一次 `clo apply` 之前的 `versions.lock.json` | 配置目录里还没有这个文件时，读的是在用的版本里的那一份，写（`clo model lock`、`clo search lock`）从那一份开始；版本目录里的那一份从不被写 | 不这样的话，第一次 apply 之前锁定模型会找不到价格表，或写出一个缺了随版本带的部分的文件 |
| `clo install` 对 `XDG_*_HOME` 的拒绝 | `XDG_DATA_HOME`、`XDG_STATE_HOME` 指向别处时只在新布局下拒绝；单目录照旧只拒绝 `XDG_CONFIG_HOME` | 单目录的行为要和以前完全一样 |
| 可洛进程怎么找迁出锁和价格表 | 路径由 `clo apply` 写进运行配置（`effective.json`）；运行配置里没有这几项时（旧文件），仍按数据库的位置推算 | 设计稿写的是“改成明确的路径”；留着推算是为了旧的运行配置不比以前弱 |
| 安装脚本：`--verify-only` 两种用法都能用 | 它不做任何一种安装的拒绝检查（`HOME`、`XDG_*`、已经装过），因为它什么都不建；`clo upgrade --check` 在已经装过的机器上用它 | 设计稿只把它列在 `--unpack-only` 下面 |
| 安装脚本：程序目录先建 | 程序目录和 `releases/` 在下载之前就建（临时目录要在 `releases/` 里，最后一步才能是同一个文件系统上的改名）；版本目录放好之前出错，这次建的这两个目录用 `rmdir` 删回去（空的才删）。途中建出来的空的 `~/.local/share` 可能留下 | 设计稿写的是核对之后才建 |
| 安装脚本：多出来的拒绝 | `HOME` 不是绝对路径、不存在、不能写或带不接受的字符；四个目录的位置上是文件或链接；已有的 `clo-base.json` 内容不是这个脚本写的。都在解开之前，退出码 1 | 设计稿没有列 |
| 安装脚本：`npm ci` 之后出错 | 安装标记或 `current` 写不成，或 `current` 中途出现：退出码 1，输出说明安装没有完成。5 只留给 `npm ci` 失败 | 设计稿没有给这种情况定退出码 |
| `~/.local/bin/clo` 是绝对路径的链接 | 指向 `<程序目录>/current/bin/clo`；`~/.local/bin` 建不了或链接写不成时安装照样算完成（退出码 0），输出里说要用完整路径（**2026-12-16 补记：** 用户否了这一条，现在是安装失败并恢复到安装前，见“用户定的（2026-12-16，安装失败就恢复、文件核对、自定义规则、卸载）”） | |
| 升级：检查期间配置被改就停 | 开始时给 `config.json`、运行配置和 `versions.lock.json` 算一个校验值，停服务之前、停了以后在启动锁下各核对一次；不一样就停下，放回去（服务停过的话重新启动） | 旧布局的升级有这一条，新写的时候补回来的；不然下载期间打的 `clo mode dry-run` 会被“放回 live”盖掉 |
| 升级：模式写下之后的撤回 | `--abort`（和切换途中出错）在模式已经写成 dry-run 之后，不直接把模式改回去：先把链接和 `versions.lock.json` 放回去，再让重新成为 `current` 的那个版本照收尾的办法走一遍（dry-run 启动、READY、身份、全部检查通过才 live）。升级记录这时是“已切换”加一个撤回标记，收尾完才写“已撤回”；没等到 READY 是退出码 26，用 `--continue` 接着做，再 `--abort` 一次会拒绝 | 设计稿写的是“恢复模式，照同样的办法启动旧版本”，这是同一件事用同一段收尾代码做 |
| 升级：停服务之后、改配置之前出错 | 服务停不下来、停了以后还有进程、配置被改：当场全部放回去并重新启动服务，升级记录写“已撤回”。退出码 1；服务没能重新启动时是 24 | 设计稿只说 24 是“撤回了但启动不了服务” |
| 升级：已经在的版本目录对不上清单 | 目标版本的目录已经在 `releases/` 下、但和它自己的发布清单不一致（或没有 `node_modules`）：拒绝，退出码 21，**不删它**（不是这次建的），输出让 owner 自己删 | 设计稿没有给这种情况定退出码 |
| 升级：`upgrade finish` 要锁的口令 | `upgrade finish --id <编号> --lock-token <口令>`：只有正在运行的 `clo upgrade` 持有的那把按用户的锁对得上才做，手动运行拒绝。手动运行 `upgrade preflight` 是退出码 23 | 设计稿只写了 `--id` |
| 升级：第 8 步里的先后 | 先存下并重写 `versions.lock.json`，再把运行配置强制成 dry-run，再写 `config.json`（dry-run，身份确认扣住），都在切链接之前 | |
| 升级：`--continue` 会启动服务 | 第一次收尾只在升级前服务在运行时启动；`--continue` 不管之前在不在运行都启动（有 4914/4915 锁存时都不启动） | owner 运行 `--continue` 就是要把它做完 |
| 升级：默认目标比在用的旧 | 不带 `--version` 时，最新的正式发布和在用的一样或更旧：说明一句，退出码 0，什么都不改。写明的版本和在用的一样或更旧：拒绝 | |
| 升级记录里多出来的项 | 除了设计稿列的，还记：`previous` 原来指哪里、切换前的数据库版本、模式是否已经写下、两个确认参数、READY 要晚于的时间、接收方是否已经结算过、告知是否清过、D3 的处理结果、owner 是否自己定过模式、撤回标记 | `--abort` 和 `--continue` 要能重复运行 |
| 升级的输出 | 安装脚本自己打印的行里，家目录写成 `~`；每次运行最后一句说这个布局下的 `clo upgrade` 只有离线测试 | 第二句要等真实跑过之后才改 |
| 搬迁：新布局里的导入记录 | 导入记录（按用户的登记文件和包里的标记）多一项：`root` 写的是运行数据目录 `~/.local/state/clo-qq/runtime`，另记这次导入写的 `config.json` 的位置；两样有一样还在，就算“那一份还在”。所以 `--again-from` 写的是运行数据目录，旧目录的 `clo move cancel` 要等两样都删掉 | 登记文件本身就在状态目录里，状态目录永远“还在”；只剩 `config.json` 的安装还能在空数据库上启动。设计稿写的是“登记不变” |
| 搬迁：新布局里的拒绝 | 导出时 `--out` 不能在程序、配置、状态三个目录里面；“不是全新的安装”的拒绝有自己的说法（只是刚照模板复制的 `config.json` 可以删掉再导入，运行过的安装不能导入）；导入没做完时说的是删运行数据目录和 `config.json`，不是删版本目录 | 设计稿没有列 |
| 搬迁：同一个用户下搬不了 | 一个用户只装一份，所以新布局的安装不能搬到同一个用户的另一份新布局安装；可以搬到别的用户、别的机器或一个单目录 | |
| doctor 和 status 多出来的 | 新布局下 doctor 多两项：`install_layout`（列出在用的版本和三个位置）和 `lock_release`（提醒：配置目录里的 `versions.lock.json` 随版本带的部分和在用的版本不一样）；`doctor --json` 的 `layout` 仍是 `server`，另有 `layoutKind`；`clo status` 多一行“安装：” | |
| 只给测试用的参数 | `resolvePaths` 和控制台的上下文多了 `repoRoot`、`xdgInTestMode` 两个参数，只有测试传，不是环境变量，正式运行不传 | 让测试能在一棵临时搭的新布局目录上在进程内运行控制台 |
| 已知的小缺口 | `~/.local/state/clo-qq/backups/` 里的备份没有任何命令删或恢复；安装脚本被杀时留在 `releases/` 下的临时目录，`--prune` 只报告、不删；几句共用的拒绝文字在新布局下还写“这个目录”；新布局里导入没做完时，`versions.lock.json` 里可能已经合并进了包里的模型锁定（下次导入会再合并一遍） | |
| 状态 | **2026-12-16：上面各行都已经实现，只做了离线测试；安装脚本的首次安装步骤另外在 CI 的 Debian 12 容器里跑过（推送到工作分支时，三次，那一步都成功）。没有在任何真实服务器上跑过，没有用新布局的发布。** 2026-12-15 在真实服务器上的那一次部署和那一轮升级是旧布局，不算新布局的验证。测试：`tests/unit/xdg-layout.test.mjs`、`server-install.test.mjs`、`server-launcher.test.mjs`、`cli-upgrade.test.mjs`、`upgrade-release-e2e.test.mjs`、`cli-move.test.mjs`、`move-bundle.test.mjs`、`move-release-e2e.test.mjs`（临时 HOME，假的 `systemctl`、`loginctl`、`npm`）。**没有验证的：** 真实的 systemd 用户服务下链接切换之后启动的是不是新版本；真实的下载、`npm ci`、可洛连上、回到 live；真的杀进程造成的中断（测试里是让程序停在某一步）；两个代码不同的版本；从真的 `v1.0.0-rc2` 目录搬过来的整条路（只手动试过一次它导出的包能导入，离线，没有留成测试）；`v1.0.0-rc2` 的 `bin/clo upgrade` 遇到新布局的版本时的表现（照代码读的）。下一步要做的真实步骤见 `DEPLOYMENT.md` 的“接下来（路线）” |

## 用户定的（2026-12-16，安装失败就恢复、文件核对、自定义规则、卸载）

新布局实现之后，开发代理把几项开发时定的事拿给用户确认，用户改了一项，又加了三项。原话照录。每一项“状态”一栏写的是做到哪一步。

| 事项 | 用户的原话 | 决定 | 状态 |
|---|---|---|---|
| `~/.local/bin/clo` 建不了 | “‘~/.local/bin/clo 建不了不算失败’不不不，我认为就应该失败（并恢复到安装前的状态）” | 建不了就算安装失败，并恢复到安装前。这否了开发时定的“建不了不算失败” | 已实现，只做了离线测试 |
| 另外三项开发时定的事 | “对，就这么改。安装到一半失败的退出码、安装脚本多了几种拒绝、标记文件损坏时拒绝运行按你说的。” | 确认了三项：`npm ci` 之后才失败的安装退出码是 1；安装脚本多出来的几种拒绝；安装标记 `clo-base.json` 损坏时程序拒绝运行（退出码 78） | 已实现，只做了离线测试 |
| 文件核对 | “加上，release_manifest 不过就拒绝，node_modules 也纳入核对。” | 版本目录里的文件和清单对不上就拒绝；`node_modules` 也纳入核对 | 已实现，只做了离线测试 |
| 自带规则和自定义规则 | “我觉得可以分离配置，版本默认rules以及自定义rules，升级可以保留自定义rules”；问到自定义文件是只能停用自带规则还是也能新增规则时：“这个两个都做” | 版本自带的规则和 owner 自己的规则分开放；升级保留自定义规则；自定义文件既能停用自带规则，也能新增规则 | 已实现，只做了离线测试 |
| 卸载 | “我的想法是，clo install做什么，clo uninstall就反着来，不设--purge，唯一不同的是数据（.env，rules，以及其他应用数据）保留” | `clo uninstall` 把安装做的事反过来，不设 `--purge`；数据（`.env`、规则和其他应用数据）保留 | 已实现，只做了离线测试；安装、卸载、再安装这一圈另外在测试用的容器里跑过（没有 systemd） |

用户同一天还说“如果发现问题你就尝试修复，没问题就发下一个rc”：下一个预发布是 `v1.0.0-rc3`。标签由谁推，见第 1 节和“用户定的（2026-12-11，版本标签和预发布）”；开发环境推不了标签（2026-12-15 试过，被拒绝）。

## 开发时定的，用户还没有确认（2026-12-16，安装失败就恢复、文件核对、自定义规则、卸载）

上一节是用户的话；怎么做是开发时定的，列在这里等用户过目。**都只做了离线测试，没有在任何真实服务器上跑过。**

| 事项 | 做法 | 说明 |
|---|---|---|
| 安装：撤掉什么 | 首次安装开始建东西之后，哪一步失败都撤：核对没过（退出码 4）、`npm ci` 失败（5）、建目录、写安装标记、建 `current`、建 `clo` 的链接（1）。撤掉的是这一次建的版本目录、`current`、安装标记，和这一次新建的目录（连 `~/.local`、`~/.local/share` 这样的上级目录），目录只在空的时候删（`rmdir`）。退出码不变 | 用户说的是 `clo` 的链接建不了要恢复；`npm ci` 失败和别的步骤也一样撤，是开发时定的：留下一个半成品目录会挡住下一次安装 |
| 安装：不撤什么 | 原来就有的东西不动；安装期间别人（或你）放进配置目录的文件不动，它所在的目录也就留着；不是这一次建的 `current` 和安装标记不动；`~/.local/bin/clo` 从不删（它是最后一步，改名失败时旧链接原样留着） | |
| 安装：提前拒绝 | `~/.local/bin/clo` 那里是别的东西（文件、目录、不指向这份安装的链接）、`~/.local/bin` 不是目录或不能写，在下载之前就拒绝（退出码 1），什么都不建 | 能提前知道的就不等到最后一步再撤 |
| 安装：被杀掉的那一次 | `kill -9`、断电撤不了，可能留下一个没有 `current` 的版本目录；下一次运行指名拒绝，不删 | |
| 安装：目录权限 | 程序目录、`releases/`、配置目录、状态目录原来就在而且别人能进时，改成只有自己能访问（`chmod go-rwx`）并说一句；安装失败时改回原来的权限。是链接或属于别的用户就拒绝 | 复查发现的：原来只靠 `umask`，管不到已经存在的目录 |
| 安装：`XDG_*_HOME` 的比较 | 按解析后的目录比较，所以换一种写法指向默认目录（`~/.config/.`、多一个斜杠）不再被拒绝 | 复查发现的：原来按字符串比较，和程序里 `clo install` 的判断不一致 |
| `--unpack-only` | 不变：`npm ci` 失败时留下核对过的目录（`clo upgrade` 靠这一点） | |
| 文件核对：`node_modules` 的清单 | 安装脚本在 `npm ci` 之后把 `node_modules` 里每个文件的 sha256、每个链接的目标写成 `NODE_MODULES.sha256`（两种用法都写）；写不成是退出码 5。发布工具不发这个名字的文件 | 这份清单记的是这台机器上 `npm ci` 装出来的东西，不是谁构建的；能写这个目录的人也能改清单，所以它防的是意外改动和手改，不防攻击者 |
| 文件核对：在哪里拒绝 | `clo start`、`clo run`（退出码 1 和 78）、`clo mode live` 和升级的收尾（经 doctor 的 `release_manifest`、`release_modules` 两项）、`clo upgrade` 和 `--rollback` 切换到的那个版本（退出码 21，在停服务之前）。不是每条命令都核对（一次要算约 2.6 MB 的校验值） | 用户说的是“不过就拒绝”；拒绝哪些命令是开发时定的 |
| 文件核对：不拦的命令 | `clo doctor`、`status`、`stop`、`apply`、`clo upgrade --status`、`--abort`、`--prune`，以及从坏了的在用版本升级或回滚出去 | 不然坏了就没法修 |
| 文件核对：多出来的文件 | 新布局里版本目录多了清单里没有的文件也算不符；自己解开的发布目录（单目录）里不查这一条，因为 `.env`、`config.json` 和 `.runtime/` 也在那个目录里，`versions.lock.json` 也照旧不核对 | |
| 文件核对：没有 `node_modules` 清单的版本 | 新布局里算失败（装新布局的安装脚本都会写这份清单）；自己解开的发布目录里只提醒，不拒绝启动 | `v1.0.0-rc1`、`v1.0.0-rc2` 那样装的目录没有这份清单 |
| 规则：文件 | `rules.local.json`，在配置目录（服务器版 `~/.config/clo-qq/`，单目录的安装在根目录），0600；`policy/rules.json` 程序再也不写 | |
| 规则：自己加的规则只按字面匹配 | 不能写正则；先按默认规则的办法规范化（去空格、统一全角半角和大小写）再找；最多 50 条，每条最多 8 个词，每个词 2–40 个字；ID 是 `local.<名字>` | 正则写得不好会卡住机器人，字面匹配不会 |
| 规则：不能加的词 | 和危险信号短表重叠的词（加载时也查）；会拦住可洛自己的固定句的词（拒答句、群告知、命令回执，只在命令里查）；会拦住自检文本里正常句子的词（只在命令里查，`clo mode live` 另有自检） | 不然处在危险里的人会收到固定句，或者拒答句、群告知会悄悄发不出去（群就一直是“未告知”） |
| 规则：文件坏了 | `clo apply`、`clo start`、`clo mode live` 都拒绝，可洛进程不启动 | 悄悄忽略它会把 owner 要挡的话发出去 |
| 规则：生效时间 | 命令都要重启可洛进程才生效；live 下也能改，和以前的 `clo policy rule disable` 一样 | |
| 规则：以前的停用 | `clo apply` 把以前版本直接改在 `policy/rules.json` 里的停用抄进 `rules.local.json` 一次，不改回那个文件；那样停用的规则要恢复，得把那个文件恢复成发布时的样子 | |
| 规则：搬迁 | `clo move` 不带这个文件（迁移包的格式要变），导出时提醒自己拷 | |
| 规则：哈希和 D3 | 这个文件不进任何哈希，也不算接收方组合的一部分 | |
| 规则：显示 | `clo policy rules` 列出两种规则，不打印默认规则的写法；`clo status`、`clo doctor`（`local_rules`）只显示条数；日志只记规则 ID，不记词 | |
| 卸载：“反过来”包括什么 | 安装脚本和 `clo install` 两步合起来：服务单元（连同故障 webhook 的两个单元）、程序目录 `~/.local/share/clo-qq`、`~/.local/bin/clo`（只在它指向这份安装时）。linger 和 `~/.local` 这样的上级目录不动：前者是用户用 sudo 开的，后者不知道是不是安装建的 | |
| 卸载：先检查 | 服务停不下来、有不是服务管理的可洛进程在跑、升级没做完或升级记录读不懂、有启动或升级正在进行、程序目录里有安装脚本没有放的东西，都在改任何东西之前拒绝 | |
| 卸载：怎么删 | 程序目录先整个改名再删，安装要么在、要么不在 | |
| 卸载：没有 systemd | 没有装过服务时不需要 systemd 用户实例，不调 systemctl | 这样容器里也能卸载，冒烟测试也能跑这一圈 |
| 卸载：单目录 | 自己解开的发布目录（单目录）里只删服务，不删目录 | 程序和数据在同一个目录里，删目录就删了数据 |
| 文件核对：两个限制 | 在用版本里的安装脚本坏了时下载不了新版本，出路是 `--rollback` 或已经在 `releases/` 下的版本；`--abort` 撤回到一个坏了的版本时服务起不来（退出码 24） | |

## 第三个预发布 `v1.0.0-rc3`（2026-12-16）

用户说过“没问题就发下一个rc”。开发代理在 `c2755cd` 上试了一次推标签，开发环境照旧拒绝（HTTP 403，和 rc2 那次一样），没有绕过；之后用户自己推了 `v1.0.0-rc3`。**一次样本，已观察**（2026-12-17 看的）：

- 发布流程跑通：4 片测试（两种接口各两片）、打包和 Debian 12 容器检查、发布都通过，从开始到发布完约 8 分 35 秒（UTC 18:31:52 到 18:40:27）。
- 发成预发布（pre-release），名字 `clo-server v1.0.0-rc3`，带三个文件：`clo-server-install.sh`、`clo-server.tar.gz`、`clo-server.tar.gz.sha256`。`releases/latest/download/…` 仍然 404。
- 下载下来核对：`.sha256` 和压缩包对得上；顶层目录 `clo-server-v1.0.0-rc3/`，103 项；`clo-server.json` 写的提交是 `c2755cd`、不是脏的；`MANIFEST.sha256` 核对通过；程序文件和 `c2755cd` 的相同（`bin/clo`、`bin/clo-server-install.sh` 和仓库里的 `server/bin/clo`、`server/install.sh` 相同）；压缩包里没有 `node_modules`，也没有 `NODE_MODULES.sha256`（这份清单由安装脚本在 `npm ci` 之后写）。发布页上的安装脚本和仓库里的只差写进去的仓库名和版本号（`v1.0.0-rc3`）。
- 容器检查的日志里有新布局的首次安装、`node_modules` 清单写好、`clo uninstall` 之后再装一次，最后 `SMOKE PASSED`。这是 CI 的容器，不是服务器：没有 systemd、linger、QQ 和模型。

**这是第一个新布局的发布。它还没有装到任何真实服务器上**：从旧目录（rc2）用 `clo move` 搬过来、在新布局里升级和回滚，都还没有做。

## 新布局第一次在真实服务器上运行（2026-12-17，`v1.0.0-rc3`）

用户说“安装好了，我都启动成功了”，之后贴了 `clo status`、`clo doctor`、`systemctl --user status clo-qq`、`readlink ~/.local/share/clo-qq/current` 和 `ls ~/.local/share/clo-qq/releases` 的输出。**一次样本，只在测试群里。** 下面只写输出里看得到的（ID、主机名、路径和机器人的显示名不抄进来）：

- **安装：** 在用的版本是 `clo-server-v1.0.0-rc3`，`current` 指向 `releases/clo-server-v1.0.0-rc3`，`releases/` 下只有这一个版本。`release_modules` 通过，说明版本目录里有 `NODE_MODULES.sha256`；这份清单只有安装脚本在 `npm ci` 之后写，所以是用安装脚本装的，`npm ci` 在服务器上跑过。
- **搬迁：** `clo status` 显示“迁入：从迁移包 … 导入”，时间是 2026-12-17（UTC 06:02）。迁移包是从哪里导出的（旧的 rc2 目录还是开发目录），用户没有说；旧目录现在的状态也没有看到。**2026-12-23 补记：** 问到迁移包是不是从旧的 rc2 目录导出的，用户说“我记得是”。这是事后的回忆，当时的输出没有留下；是不是用了 `clo install --move`、旧目录后来怎么处理，仍然没有记录。文档里“从旧布局的目录搬过来只做了离线测试”据此改成“在真实服务器上走过一次（一次样本）”，并写明这一点来自回忆。
- **服务：** `clo-qq.service` 是 enabled、active (running)，由 systemd 管；进程从 `~/.local/share/clo-qq` 下面运行。`clo status` 说可洛进程在运行、心跳新鲜、连接已连上，READY 时间在服务启动之后。
- **live：** 模式 live，身份已确认，D3 记于 2026-12-17（接收方组合：直连 Anthropic，Opus 5.5 和 Haiku 5.5，`perplexity-search`）。测试群显示“已告知（/clo notice）”；导入会清掉告知，所以这是装好之后重新发的。
- **doctor：** 全部通过，包括 `release_manifest`、`release_modules`（文件核对第一次在真实服务器上跑）、`install_layout`、`lock_release`、`local_rules`（默认 13 条，没有停用，没有自加）、`moved_out`。只有一条提醒 `config_old_keys`（`config.json` 里留着三个不起作用的旧键）。
- **其他：** 今天的事件有 2 个完成、1 个 dry-run，@ 花了约 $0.0345，搜索 1 次；导入的数据库里也有搬迁之前的记录，分不出哪些发生在 rc3 上。价格抓取“2026-12-17 04:55 成功”在搬迁之前，是随数据库带过来的。

**没有做的：** 新布局下的 `clo upgrade`、`--rollback`、`--prune`、`clo uninstall` 都还没有在真实服务器上跑过；重启服务器后的开机自启没有试；真实群没有跑过。

## 第四个预发布 `v1.0.0-rc4`（2026-12-17）

用户说“准备 rc4”。开发代理在 `2e544aa` 上确认了 CI（`b6e84d8` 的全部任务通过，包括 Windows），没有推标签；用户自己推了 `v1.0.0-rc4`。**一次样本，已观察**（2026-12-17 看的）：

- 发布流程跑通：4 片测试、打包和 Debian 12 容器检查、发布都通过，从开始到发布完约 8 分 40 秒（UTC 08:28:26 到 08:37:06）。
- 发成预发布（pre-release），名字 `clo-server v1.0.0-rc4`，带三个文件。`releases/latest/download/…` 仍然 404。
- 下载下来核对：`.sha256` 和压缩包对得上；顶层目录 `clo-server-v1.0.0-rc4/`，103 项；`clo-server.json` 写的提交是 `2e544aa`、不是脏的；`MANIFEST.sha256` 核对通过；清单里能在仓库找到的 86 个文件和 `2e544aa` 的相同（配对码的代码在里面），`bin/clo`、`bin/clo-server-install.sh` 和仓库里的相同；没有 `node_modules`，也没有 `NODE_MODULES.sha256`。发布页上的安装脚本和仓库里的只差写进去的仓库名和版本号（`v1.0.0-rc4`）。
- 容器检查的日志里有新布局的首次安装、`node_modules` 清单写好、`clo uninstall` 之后再装一次，最后 `SMOKE PASSED`。这是 CI 的容器，不是服务器。

**它还没有装到任何服务器上**（写这一节时）。用户的服务器上是 rc3；从 rc3 用 `clo upgrade --version v1.0.0-rc4` 升上来，会是新布局的 `clo upgrade` 第一次在真实服务器上运行。**补记（同一天）：** 用户升上来了，见下一节。

## 新布局的 `clo upgrade` 第一次在真实服务器上运行（2026-12-17，rc3 到 rc4）

用户在服务器上运行了 `clo upgrade --version v1.0.0-rc4`，说“升级好了”，贴了之后的 `clo status` 和 `clo doctor`。升级命令本身的输出和退出码没有贴。**一次样本，只在测试群里；下面是那两份输出里看到的：**

- **切换：** 在用的版本是 `clo-server-v1.0.0-rc4`，`clo status` 说上一个版本是 `clo-server-v1.0.0-rc3`，可以用 `clo upgrade --rollback` 换回去。两个版本的程序代码不一样（rc4 加了配对码和未告知时的提醒），这一点和 2026-12-15 旧布局那一轮不同。
- **保留的：** 模式还是 live；身份确认还在（READY 用户名和以前一样）；D3 还是那个接收方组合的记录（直连 Anthropic，Opus 5.5 和 Haiku 5.5，`perplexity-search`）；测试群的“已告知（/clo notice）”还在。和设计一致：接收方没变，告知和 D3 不清。
- **服务：** 由 systemd 管的进程在运行，心跳新鲜，连接已连上，升级之后收到过 READY 和事件。
- **账目：** 没有未结算，没有发送结果不确定，没有新告警。
- **doctor：** 全部通过，包括 `release_manifest`、`release_modules`（rc4 的文件核对）、`install_layout`、`lock_release`；只有以前就有的提醒 `config_old_keys`。
- 状态里列了第二个群（有 1 个 owner，已告知）。它是怎么加进来的、在群里看到了什么，另记。

**没有看到的：** 升级途中的输出、停服务到重新连上用了多久、那段时间有没有丢消息；升级之后测试群里 @ 她的结果（状态里今天的事件有 12 个完成，分不出哪些在升级之后）。**没有做的：** `--rollback`、`--prune`、`--continue`、`--abort` 在真实服务器上都没有跑过；`clo uninstall`、开机自启也没有。

## 第一个正式发布 `v1.0.0`（2026-12-17）

用户说“你先直接发布一个正式版：v1.0.0”。开发代理没有推标签（开发环境推不了，项目规定由仓库所有者推），给了命令；用户在 `a8e1ccb` 上推了 `v1.0.0`。**一次样本，已观察：**

- **第一遍没有发布：** 4 片测试里 `mock OpenRouter (2/2)` 失败，发布任务被跳过，GitHub 上什么都没建。失败的是 `tests/e2e-own/qq-load.test.mjs` 的一项：测试只等到心跳就去读 READY 的用户名，心跳在 READY 之前就开始了，可洛进程又把“已连接”、READY 时间和用户名分三次写，测试读在了中间。这是测试的时序问题，不是程序的退步；这也是第一次见到失败的一片挡住发布。
- **用户选了重跑那一片**（不挪标签），开发代理用 GitHub 的“重跑失败任务”重跑，这次通过，发布任务随后跑完（UTC 11:01）。
- **发成正式发布**（不是预发布），名字 `clo-server v1.0.0`，带三个文件；GitHub 的“最新发布”是它，`releases/latest/download/…` 下载到的两个文件和 `download/v1.0.0/` 的相同。
- **下载核对：** `.sha256` 和压缩包对得上；`clo-server.json` 写的提交是 `a8e1ccb`、不是脏的；`MANIFEST.sha256` 核对通过；103 项，没有 `node_modules`；清单里能在仓库找到的 86 个文件和 `a8e1ccb` 的相同；`2e544aa`（rc4）和 `a8e1ccb` 之间程序文件没有改动，只改了文档，所以 **`v1.0.0` 的程序和 rc4 相同**。安装脚本默认装 `v1.0.0`。容器检查最后是 `SMOKE PASSED`。
- **修复在分支上，不在 `v1.0.0` 里：** `14947cd` 把三项状态改成一次事务写、测试改成等 READY，会在下一个版本里。

**以后的版本号：** `clo upgrade` 不往回装，`v1.0.0-rc5` 比 `v1.0.0` 旧，所以下一个预发布是 `v1.0.1-rc1` 这样。**正式发布不等于验收：** 真实群验收（Q8 到 Q10）没有做完，`--rollback`、`--prune`、`clo uninstall`、开机自启没有在真实服务器上跑过，第 12 节的事都没有解决。`v1.0.0` 还没有装到服务器上（服务器上是 rc4；写这一节时）。**补记（同一天）：** 用户用 `clo upgrade` 升上来了，见下一节。

## 新布局的 `clo upgrade` 第二次在真实服务器上运行（2026-12-17，rc4 到 `v1.0.0`）

用户运行了 `clo upgrade --version v1.0.0`，升级命令的输出和退出码这次也没有留下（用户说“又手快关掉了”），之后贴了 `clo status` 和 `clo doctor`。**一次样本，看到的：**

- 在用的版本是 `clo-server-v1.0.0`，上一个版本是 `clo-server-v1.0.0-rc4`。两个版本的程序相同（`v1.0.0` 只多了文档），所以这一次说明不了换了代码的升级，那个由 rc3 到 rc4 那一次说明。
- 模式还是 live，身份确认、D3（同一个接收方组合）和两个群的“已告知（/clo notice）”都在；服务由 systemd 管，升级后 19:10 收到 READY，心跳新鲜。
- 没有未结算、没有发送结果不确定、没有新告警；`clo doctor` 全部通过（`release_manifest`、`release_modules` 也过），只有以前就有的 `config_old_keys`。

**没有看到的：** 升级途中的输出、停到重新连上用了多久；升级后两个群里的回复。`releases/` 下现在应该有 rc3、rc4、`v1.0.0` 三个目录（没有看 `ls`）。`--rollback`、`--prune` 照旧没有在真实服务器上跑过。

## 第一个真实群（2026-12-17）

用户的原话：“用 clo group pair 加的”；问到群里还有没有别的群友时：“这是我的200人级真实群”。用户是这个群的群主。

**看到的**（用户 2026-12-17 贴的 rc4 上的 `clo status`，一次样本）：

- 状态里多了第二个群，有 1 个 owner，插话、点名、显示名都关着，显示“已告知（/clo notice）”：`clo.db` 里有一条 `/clo notice` 确认发出的记录，盖住现在的接收方组合。搜索只在测试群打开（“1 个群”），这个群没有。
- 这是配对码第一次在真实服务器上用（rc4 加的功能），也是可洛第一次被准入一个真实群。按任务书，这是 Q8 的开头。

**用户补充的**（同一天）：配对码一次就对；她在群里回了“本群已加入……”和告知的提示；发 `/clo notice` 之前没有人 @ 她，所以未告知时的那句提醒在真实 QQ 上还没有出现过。上一份状态里的 `queued 1` 再看时已经没有了。

**还没有说的：** 告知文字发出去之前用户有没有过目（任务书说它还是草稿）；告知之后群里有没有人 @ 她、她怎么回的。

**Q8 没有做完：** 任务书的 Q8 是“先完成告知，群主设置，一次允许的插话”。告知有记录，群主是用户本人；插话在这个群是关的，一次允许的插话没有做。真实群的回复、暂停、重启都还没有记录。第 12 节那些没有解决的事（协议 §4.2、所在地、未成年人、告知是不是同意、数据规则）在真实群里都适用，这一步没有解决其中任何一件。

## 用户定的（2026-12-17，配对码加群、未告知时提醒）

起因：用户在 QQ 里把机器人加进了另一个群，群里发 `/clo notice` 没有反应。原因是这个群还不在准入名单里：名单外的群的消息在 gate 第一步就丢弃，owner 也是按群登记的（同一个人在不同群里的成员 ID 不同）。手动加群要 8 步（dry-run、`targets arm`、发消息、`targets list --reveal`、`group add`、`owner add`、live、`/clo notice`），用户说“等等……怎么这个麻烦？”。开发代理提议配对码，用户说“实现配对码。”；做的过程中又说“顺便配对成功的消息，以及未告知时被at，都应该提醒未告知，提示发送命令告知”。

| 事项 | 决定 | 状态 |
|---|---|---|
| 配对码 | `clo group pair <群名>` 打印一个配对码并等着；owner 在新群里真实 @可洛 发 `/clo pair <码>`，这个群和发码的人（成为这个群的 owner）一起加进配置并 `apply` | 已实现；在真实服务器上用过一次（2026-12-17，见“第一个真实群（2026-12-17）”），码错、过期、作废只做了离线测试 |
| 名单外的群多一个例外 | 有码等着时，名单外的群里真实 @ 她、正文是 `/clo pair <码>` 的消息交给 `clo.db` 核对；码不对不回话；码对了，群加进名单之后她才回话 | 已实现，只做了离线测试 |
| live 下可以配对加群 | 不用切 dry-run。新群加进来时是“没告知”，live 下只回 owner 命令和 `/clo notice`。`clo group add` 在 live 下照旧拒绝（用户只同意了配对这一条路） | 已实现；live 下用过一次（2026-12-17） |
| 配对成功的回复提醒告知 | live 下她回“本群已加入，还没有告知群友。请 owner @我 发 /clo notice 告知；告知之前，我在这里只回 owner 的命令和 /clo notice。” | 已实现；在真实 QQ 上见过一次（2026-12-17，用户说的） |
| 没告知时被 @ 要提醒 | 没告知的群里有人真实 @ 她或回复她，她回一句固定的提醒：“本群还没有告知群友，我暂时不能回话。请本群的 owner @我 发 /clo notice 告知。”这改了 2026-12-14 的“未告知的群只回 /clo notice”：以前什么都不回 | 已实现，只做了离线测试 |

## 开发时定的，用户还没有确认（2026-12-17，配对码加群、未告知时提醒）

- **配对码的样子：** 6 位数字，随机生成；`clo.db` 里只存加盐的 SHA-256，不存码本身。默认 10 分钟有效，`--minutes` 只能更短；只能用一次；输错 5 次作废（告警 `pair_code_spent`）；同一时间只有一个码，再运行一次 `clo group pair` 就换掉上一个。100 万种码、5 次机会，猜中的概率是 20 万分之一。
- **只认真实 @：** 手打的“@可洛”、不 @ 她的消息、超过 120 秒的旧消息都不算一次尝试。
- **名单外的群里一律不回话：** 码不对、码过期都不回，只写一行不带 ID 的日志（`pair_attempt`）。码对了也先不回，等 `clo group pair` 把群加进配置、`apply` 之后（可洛进程最多等 60 秒），这条消息才作为名单内的 owner 命令走正常的路（出口、暂停、模式的检查都照常），这时才回“本群已加入……”。dry-run 下不回。
- **原始 ID 留多久：** 码对上之后，那个群和发码人的原始 ID 写在 `clo.db` 的 `pairing` 表里，`clo group pair` 加进配置后马上删。它被 Ctrl+C 打断时也删；被杀掉时，保留期清理在码过期 10 分钟后删。备份、`clo move export` 和导入都不带这张表的行。
- **`clo group pair` 先看心跳：** 可洛进程的心跳不新鲜就拒绝，因为没人收码。
- **已经在名单里的群：** 码对上了也不改配置，提示用 `clo owner add`。名单内的群里 owner 发 `/clo pair <码>` 只回一句固定的“本群已经在名单里”（没告知时加一句请发 `/clo notice`），别人发不回。以前这句话在名单内的群里是普通文字，会交给模型。
- **提醒的频率和范围：** 每个群 10 分钟内最多一句；只对真实 @ 和回复她，叫她名字不算（可能只是在说她）；暂停时、dry-run 下不发；不调模型。危险的话也只得到这句提醒，不会得到回答。这和以前“什么都不回”比，多说了一句为什么不回，已知缺口照旧。

## 用户定的（2026-12-20，Claude 内联搜索）

起因：用户说“挺多用户反映当前搜索存在未能及时开启搜索功能的问题，导致回答质量低下。比起努力改善，我想试试直接使用Claude的内联搜索。”现在的搜索先多买一次判定模型调用，问要不要搜；判定说不搜，主模型就拿不到资料。开发代理写了计划，列了 6 个要用户定的点，用户的回答是“1 和 2 都选 A，6 维持 A”，第 3、4、5 条在选择框里选了“接受”“动态过滤”“改成每天 20 次”。

| 事项 | 决定 | 状态 |
|---|---|---|
| 第三个搜索接口 | `anthropic-web-search`：主回合的请求里带 Anthropic 的服务端工具 `web_search`，由主模型自己决定搜不搜、搜什么。只配直连 Anthropic 的对话接口。和 `openrouter-sonar`、`perplexity-search` 同一时间只用一个，那两个留着作回退 | 已实现，只做了离线测试 |
| ① 请求里第一次带工具（选 A） | 只放行 `web_search` 这一个服务端工具，只在打开了搜索的群里、只在真实 @、回复她和被判定为对她说话的点名这三种回合带上。插话和危险路线不带。模型要调用别的工具时，这个回合照旧按失败算。这放宽了 CLAUDE.md 第 3、5.4、8.1 节“请求里不带 `tools`”这一条，只对这个工具、这几种回合 | 已实现，只做了离线测试 |
| ② 搜索词由模型自己写（选 A） | 程序事前拦不住，接受。搜索说明（`persona/search-notes-inline.zh.md`）写明只用必要关键词，不带人名、群名、代号、编号和网址；程序在回合结束后检查模型实际用的搜索词，像网址、@、代号、长串数字、群友显示名或密钥的就告警（`search_query_flagged`）并暂停搜索（`query_flagged`，owner 用 `clo budget clear-search-pause` 解除）。告知里写明程序拦不住 | 已实现，只做了离线测试 |
| ③ 搜索词发到哪里（接受） | 告知照实写“经 Anthropic 发给它用的搜索服务（是哪家，Anthropic 没有公开）”。这是新的接收方组合，D3 要重新记录 | 已实现（告知文字是草稿，待 owner 过目），只做了离线测试 |
| ④ 工具版本（动态过滤） | `web_search_20260318`，不设 `allowed_callers`，也就是默认的动态过滤：Anthropic 那边可以先用代码筛结果。开发代理原来建议直接搜，用户选了动态过滤 | 已实现，只做了离线测试；动态过滤实际返回什么样没有看过 |
| ⑤ 钱（每天 20 次） | 搜索的钱记在 Anthropic 账单上，硬上限是已经声明的工作区月度上限（`clo ack hard-cap`），不用另外的 Key、限额或 `clo ack search-cap`。本地照旧每次回答最多 2 次、搜索层预算；每天的上限在这个接口上是 20 次（默认值和上限都是 20），另外两个接口还是 10 次。`config.json` 里写了 `search.perDay` 的照写的算（`config.example.json` 写的是 10），要 20 次得改成 20 | 已实现，只做了离线测试 |
| ⑥ 来源行（维持 A） | 程序按回复里实际引用到的条目加“来源：…”，最多 3 个，只写站名，不带链接。搜了但没引用就不加。不用 `[[CLO_SRC]]` 标记。Anthropic 要求直接展示输出时带上引用，我们发的是改写后的回复、只列站名，这样够不够没法确认（CLAUDE.md 第 12 节） | 已实现，只做了离线测试 |

**没做的：** 付费探测、测试群、真实群都没有跑过。真实的 `web_search` 返回（字段、引用、用量、动态过滤的块、`inference_geo`）只按 Anthropic 的文档写了 mock，没有用真实请求核对。

## 用户定的（2026-12-20，内联搜索的三项开发时做法）

开发代理交付时问“开发时定的这几项（可以 live、pause_turn 不续、命中后暂停全局搜索）照这样保留吗？”，用户回答“保留这几项”。下面三条原来记在“开发时定的，用户还没有确认”里，现在是用户定的：

- **可以进入 live：** 这个接口的“规则已记录”标记（`SEARCH_RULES_RECORDED`）设成了 true，`clo mode live` 照常逐项检查，`search_rules` 通过。前两个接口都是付费探测跑过、用户说了才改成 true；这一个是开发代理按用户“开始吧，一次完成”的话先打开的，没有付费探测。
- **`pause_turn` 不续：** 计划里写的是把暂停的回复发回去续一次。实现时没有续：这个回合按失败算（被 @ 的人收到失败那句固定话），已经做的搜索照样按次计费。续一次要多发一个请求、多一份预留，先不做。
- **暂停的范围是全局：** 计划里写的是命中时暂停这个群的搜索。实现的是暂停所有群的搜索（`search_paused` 是全局的），因为现在没有按群的搜索暂停。

## 开发时定的，用户还没有确认（2026-12-20，Claude 内联搜索）

- **结果 token 的预留：** 每次搜索按 $0.01 加 2 万个输入 token（按主模型的输入价，再乘美国区的 1.1）预留。2 万是估计，不是文档给的数。实际的回合费用超出整个回合的预留时，超出的部分记在用到的搜索行上，照实记账，告警 `search_cost_above_hold`，不暂停。
- **次数：** 回合开始前按“每次回答最多 2 次、当天剩下的次数、搜索层预算”能预留几次，`max_uses` 就是几；一次都预留不了就不带工具，回答照常。回合结束后按 `usage.server_tool_use.web_search_requests` 结算：用到的按实际记，没用到的退回、次数也退回。读不到这个数时，预留的几次都按预留额留着，不当作免费。模型搜的次数超过 `max_uses`（按文档不该发生）照实记账、计数并告警 `search_over_max_uses`。
- **回复取哪一段：** 只取最后一个搜索块之后的文字，前面“我查一下”这类话不发。
- **搜索失败：** 返回里的 `unavailable`、`too_many_requests` 记成一次搜索失败，和别的接口一样连续失败会暂停搜索；`max_uses_exceeded`、`query_too_long` 这些只记数。搜索失败时回答照常，说明让模型照实说没查到。
- **日志只记数：** `search_inline` 只记搜了几次、失败几次、结果几条、引用了几个，不记搜索词、结果和站名。

## 预发布 `v1.0.1-rc1`（2026-12-20）

用户说“发布v1.0.1-rc1”。开发代理没有推标签（开发环境推不了，项目规定由仓库所有者推），先等 `41a4677` 的 CI 全部通过（Linux 4 片、Windows 3 片、打包检查），再给了命令；用户在 `41a4677` 上推了 `v1.0.1-rc1`。**一次样本，已观察：**

- 发布流程的 4 片测试、打包检查和发布都通过，一遍过。发成预发布，名字 `clo-server v1.0.1-rc1`，带三个文件；GitHub 的“最新发布”还是 `v1.0.0`，所以安装脚本默认装的仍是 `v1.0.0`，装或升到这一版要指明版本。
- **下载核对：** `.sha256` 和压缩包对得上；`clo-server.json` 写的提交是 `41a4677`、不是脏的；`MANIFEST.sha256` 核对通过，90 项，没有 `node_modules`；清单里能在仓库找到的 87 个文件和 `41a4677` 的相同；`persona/search-notes-inline.zh.md` 在里面。单独发的安装脚本和压缩包里的那份只差两行默认值（仓库名和版本号，压缩包里的那份是空的），这是有意这样的。
- **这一版比 `v1.0.0` 多的：** Claude 内联搜索（`anthropic-web-search`，只做了离线测试，见“用户定的（2026-12-20，Claude 内联搜索）”），和 READY 状态一次写入的修复（`14947cd`）。升级不改搜索设置：服务器上原来用哪个搜索接口，升级后还是哪个。
- **没做的：** 还没有装到服务器上；内联搜索的付费探测、测试群、真实群都没有跑过。

## 内联搜索第一次真实运行：回复说“联网没成功”（2026-12-20，`v1.0.1-rc1`）

用户把服务器升到 `v1.0.1-rc1`，主模型换成 Fable 5.2，搜索接口换成 `anthropic-web-search`（动态过滤，默认的 `web_search_20260318`）。**用户说的（贴了回复和日志，开发代理没有在服务器上看过）：**

- 群里问最新的美股行情，可洛回复说这次联网没成功、没查到。
- 日志里三个回合都是 `search_inline_claim` 次数 2、没有原因，说明工具给出去了；对应的 `search_inline` 只有 `count:0`（没有引用）；`turn_source` 都是没用到资料。`clo search show` 正常：每天 20 次，三个群都开着。
- 搜索到底有没有执行、有没有收费，现在不知道。

**原因只查到一半（开发代理查的）：**

- `search_inline` 本来要记的次数（`calls`、`requests`、`failed`、`errors`、`results`）不在日志的白名单里，被静默丢掉了，所以日志看不出 Anthropic 那边是搜索出错、根本没搜，还是搜了但回复没有引用。这是开发时的错，离线测试没有让这一行经过真实的白名单。
- 已改：这几个键加进白名单；另加 `shape`，记响应里各块的类型、服务端工具名、结果条数和错误码或返回码，不记文字、网址和搜索词（最长 120 个字符）。有测试让 `search_inline` 这一行经过真实白名单、一个键都不丢，另有对照。只做了离线测试。
- 还不知道的：动态过滤的真实响应长什么样（模拟接口里的形状是开发时照文档写的，没有和真实响应对过）。下一次真实运行的 `shape` 能看出来，再决定是修解析，还是改成直接搜索（不经代码过滤；这会改用户定的“动态过滤”，要用户同意）。

## 内联搜索的第二次真实运行和用户定的两项（2026-12-21，`v1.0.1-rc2`）

**用户说的（贴了群里的回复和日志，开发代理没有在服务器上看过）：** 服务器上是 `v1.0.1-rc2`。问美股行情，她回复“这次联网没成功，搜索次数用完了”；那一轮的 `search_inline` 是 `calls:0`、`requests:0`，`shape` 是 `th,s:code_execution,r:code_execution=1,t`：她用动态过滤写了一段代码，代码退出码 1，一次搜索也没发出去。`clo status` 的搜索是“今日 1/20 次”，本机额度没用完。几分钟后问东京天气，她答上来了，但正文里两处“[链接已移除]”（她写了指向网页的 Markdown 链接，出口按 `qq.urlMode:names` 把地址换掉了），末尾没有“来源：”一行。

**开发代理的推测（没有核实）：** 代码一次要搜几个指数，超过每回合允许的 2 次，整段代码失败；“次数用完了”是她照着代码的报错说的。错误文字日志不记，所以只是推测。来源行没加，可能是动态过滤下回复不带引用。

**用户定的（2026-12-21）：**

1. 保留动态过滤，`anthropic-web-search` 每次回答最多 5 次，默认也是 5（开发代理给了三个选项：换不带动态过滤的基础版、保留动态过滤调高次数、问用户；用户选第二个，次数选了推荐的 5）。这一条放宽了第 6 节“每次回答最多 2 次搜索调用”，只对这个接口。每回合按 5 次预留（Fable 5.2 下每次约 $0.19，合计约 $0.94），没用到的回合结束时退回；每天仍是 20 次。`config.json` 里写了 `search.perAnswer` 的照写的算。
2. 来源写网站的显示名称，不写域名的那个词（用户原话：“来源能不能写成显示名称，不要弄成小写字母横杠链接的那种？”）。开发代理说明了以前为什么不用标题（网上的文字，程序发来源行之前没有模型看过），用户选了“从标题取站名”。做法：取标题最后一段（“ - ”“ | ”“_” 这些分隔符之后），去掉像网址的词，最多 20 个字；标题没有分隔符、太长或取不出名字时照旧用域名的主体那个词。三个搜索接口都这样。同一个站名只写一次。

**开发时一起做的（用户还没有确认）：**

- 内联搜索的回合里，她写的 Markdown 链接在进出口之前换成链接文字（只留“日本气象协会”，不留“[链接已移除]”）；裸网址照旧由出口换掉。出口本身没改。搜索说明加了一句“不写域名和 Markdown 链接”。
- 回复没有引用、只有 Markdown 链接时，链接指向的网站是这次响应的搜索结果里出现过的（`web_search` 结果的地址，或者代码运行输出里的地址）才算来源，名字用链接文字（短、不像网址时），否则用标题的站名或域名词。这是按东京天气那一次的样子写的，真实响应里代码的输出带不带地址不知道；不带时照旧没有来源行。

只做了离线测试，真实运行还没有试。**2026-12-24 补记：** 这两条里，“搜索说明加了一句不写域名和 Markdown 链接”“名字用链接文字”和“或者代码运行输出里的地址”后来都改了，见“`v1.0.1-rc6` 在测试群里的四项测试和用户定的一项（2026-12-24）”。

## 用户定的（2026-12-21，预算没到线就放行、月度预算、`/clo usage`、`clo config`、搜索次数）

**起因（用户说的，开发代理没有在服务器上看过）：** 服务器上是 `v1.0.1-rc3`，主模型 Fable 5.2。群里 @ 她不回了。用户贴的 `clo budget show`：当天有效花费 $2.6337，@ 那一层的线是 $3。Fable 5.2 一次必答回复的预留约 $0.396，以前的规则要“已花的加上这次的预留”不超过线才放行，$2.6337 + $0.396 超过 $3，所以每个 @ 都按 `budget` 跳过；搜索也因为 `searchUsd` 那条线停了。用户说：“那不能这样搞的啊，这样$3每天永远只能用到$2.6”。

**用户定的：**

1. **没到线就放行**（开发代理给了选项，用户选了推荐的这一个）：一个回合能不能开始，只看当天在它之前已经花的（不算这个回合自己的预留）是不是还低于那一层的线。所有层都这样：插话看它自己的花费和 `searchUsd` 那条线，搜索、点名、@ 看当天全部花费。所以最后一个回合可能越线，最多约一份预留。预留照旧按最坏情况记，用来记账和结算，不再决定放不放行。以前的 `daily_hold`（日预算低于一次必答预留时 `clo mode live` 拒绝）和 `clo model refresh` 的“永远得不到额度”提醒随之去掉。
2. **月度预算，按剩余灵活分到每天**（用户提的）：写了 `budget.monthlyUsd` 时，今日额度 =（月度预算 − 本期今天之前已花的）÷ 本期剩下的天数（含今天），今天定了就不变；多花的之后几天少用，少花的留给后面。没有每日上限，也没有倍数（开发代理以为要一个每日上限，用户指出今日额度本来就是可以预期的）。各层按 `budget` 里各层和 `dailyUsd` 的比例分。重置日是 `budget.monthResetDay`（上海日，1–31，当月没有这一天时按当月最后一天）。用户要可以配置，默认 1 号、$90，模板这样写。不写 `monthlyUsd` 时照旧每天固定按 `dailyUsd`。
3. **`/clo usage`，所有人都能用**（用户定的）：回今天 @（也就是全部）、点名、插话各还剩百分之几，搜索还剩几次，写了月度预算时加上本月还剩百分之几。只有比例和次数，不写金额。这放宽了两条：第 5.1 节“非 owner 的命令不生效，不回复”和第 8.1 节 owner 命令“回复不含费用和模型”，只对这一个命令；回复是固定格式的文字，不经模型，走同一个出口。
4. **`clo config show` 和 `clo config set`**（开发代理问要不要让 `clo apply` 自动整理 `config.json`、补上缺的项，用户选了这两个命令）：`show` 列出每一项的值或默认值和中文说明，`set` 改一项、`unset` 删掉一项用默认值；改之前把原文件存成 `config.json.bak`，整份检查通过才写，再 `apply`。模式、型号和搜索接口这些有自己命令的项只显示，不能用它改。
5. **搜索每天的次数没有程序写死的上限**（用户原话：“不再硬编码硬上限，以配置文件为准，默认写20”）：`search.perDay` 写多少算多少，默认 20，三个搜索接口都一样。这放宽了第 6 节“每天最多 10 次……配置只能调低”。每次回答的次数上限不变（`anthropic-web-search` 5 次，其他 2 次）。花费另由 `searchUsd` 那条线和服务方的硬上限管。

**开发时定的（用户还没有确认）：**

- 连接错误后的那一次重试，放行时算上第一次那份预留（第一份还挂着，不算会让同一个回合在线上多走一份）。
- `/clo usage` 的频率：同一个人 10 分钟一次，每群每小时 6 次，超过的静默跳过（`usage_limited`）；owner 不受这两个限制。暂停时、还没告知的群里，普通成员发它不回，和别的消息一样。dry-run 只记 `would_cmd`。
- 插话的百分比取它自己那层和 `searchUsd` 那条线里剩得少的那个。
- 月度预算要求 `retention.reservationDays` 大于 30（原来就是这样），本期的花费从花费记录里读。
- 写了月度预算时，`clo budget show`、`clo status` 多一行“月度预算”，分层的线显示今天算出来的数。
- 运行中的可洛进程会重新读运行配置，`clo config set` 之后不用重启。

只做了离线测试，真实运行还没有试。用户服务器上的 `config.json` 还没有 `budget.monthlyUsd`，要 `clo config set budget.monthlyUsd 90` 才按月算；那里的 `search.perAnswer` 如果还写着以前模板的 2，内联搜索每次回答就只有 2 次，要 `clo config unset search.perAnswer`。

## 用户定的（2026-12-22，额度用完时的专门回复）

**起因：** 预算用完、服务方额度用完和模型出错共用一句失败句（“我这会儿答不了这条消息……”），用户说：“当日用量用毕时，应该优雅地回复用量额度已耗尽，而非‘这个问题我不能回答’。”

**用户定的（从开发代理给的选项里选的）：** 分两句说清原因，写在 `persona/policy-lines.zh.json`：

- `quotaDay`（当天的预算用完）：“我今天的用量额度用完了，这条先答不了。北京时间零点会重新计算，之后再来问我吧。”
- `quotaOut`（服务方的额度或余额用完，或者本月预算花完、离重置日还有几天）：“我的用量额度用完了，这条暂时答不了。等额度恢复，再来问我吧。”不承诺时间。
- 两句后面都换行带原来的求助提示，一字不改。

这取代了 2026-11-06 的“固定句不改，也不加新的”，只加了这两句，原来的两句不变。

**开发时定的（用户在批准的计划里看过，没有逐条单独确认）：**

- 只有真实 @、回复她的消息和已经判定为对她说话的点名才收到；只到了点名那条线、@ 还能用时照旧发失败句。暂停原因是额度类以外的（`provider_fail`、`residual`、`anthropic_permission`、硬上限没核对等）、预算配成 0、读不出来，都照旧发失败句：那些等到零点也不会好。
- 当天和额度类暂停同时成立时，按暂停说（`quotaOut`）。
- 第一个撞上服务方额度的回合直接说 `quotaOut`，不等下一条。OpenRouter 的 403 没写明是额度的，要等下一次读 Key 才知道，在那之前是失败句。
- 当天的线只是被别的正在回答的消息的预留暂时占满时，不算用完，发失败句：预留是最坏数，多半会退回，说“零点再来”不对。
- 次数和失败句分开算：同一个人每个钟点 1 条，每群每个钟点 6 条。带危险词的消息不受每人 1 条的限制，每群的上限仍在，告警 `crisis_refused` 照旧。
- `/clo usage` 在额度类暂停时回“我的用量额度用完了，暂时不能回答。等额度恢复，再来问我吧。”，不写服务方、金额和原因。

只做了离线测试。

## 用户定的（2026-12-22，看图）

**用户的要求：** “简易多模态，用户通过消息夹带图片（通常qq支持）或引用图片的方式，与可洛聊天时提及图片，从而让可洛在阅读图片的基础上在回答中体现图片内容；对于图片生成和视频/音频相关的处理，我倾向于暂不支持。”这取代了“首版只处理文字”，只对打开了看图的群。

**用户定的（从开发代理给的选项里选的）：**

- 先发图、再另发一条 @：不读，她提示引用那张图再 @。
- 看图的回合允许同时联网搜索。
- 带图的请求被服务方以 400、413、422 拒收时记 0。这放宽了第 8.2 节“不要把上游没返回 usage 当作免费”，只对这一种情况。刹车是被拒收的人当天不再读图。**这个刹车只在直连 Anthropic 时有用**：要错误写明是图片的问题，OpenRouter 的错误不写，走 OpenRouter 时只有下面“当天累计 3 次就所有人停读”。

**开发时定的（用户在批准的计划里看过，没有逐条单独确认）：**

- 每群一个开关 `qq.groups[id].images`，默认关；live 下不能打开；打开时清除这个群的“已告知”，关掉不清除。接收方没变，D3 不重记。要不要按协议 §4.2 向平台报告由用户判断，程序不替他定。
- 只读真实 @、回复她和被判定为对她说话的点名：自己带的图（顶层 `attachments`）和 `message_type` 是 103 时 `msg_elements[0]` 里的图。插话、危险消息、命中本地规则的不读，判定模型看不到图。引用的文字照旧不读。
- 只从 `multimedia.nt.qq.com.cn`、`multimedia.nt.qq.com` 下载（域名来自腾讯自己的源码，真实事件没有记录过），另加 `images.hosts` 里的 QQ 域名；https，不跟重定向，不带 token 和 Key。图片只在内存里，不落盘，日志不记地址。
- 每次最多 2 张、10 秒；单张 Anthropic 7 MB、OpenRouter 3.5 MB，单边 8000 像素；每人每小时 5 次（同一天改成配置项，默认 10，见下一节）。放不进输入上限时先减图。
- 错误说不清是不是图片问题时不怪发图的人，当天累计 3 次就所有人停读到第二天。带图的请求被拒收或被 OpenRouter 的审核拒绝，都不计入“连续 3 次失败就暂停”。
- 顺带改掉一个错误：引用了图片的 `/stop`、`/clo …` 以前会被加上 `[图片]`，认不出是命令；现在命令和配对码只按本人写的字解析。

**没有解决的：** 图片没有本地过滤，群友发的违规图片会用部署者的 Key 发给服务方。有第三方报告说普通 @ 也可能以 103 到达并附上一条消息，程序分不出来，这时上一条的图会被读到，和“先不读”不一致，要在测试群确认。被引用的图的发送者不一定知道，只写在告知里。图里的内容写进搜索词只靠提示词拦。

写下时只做了离线测试（mock QQ、mock 模型和本机的图片服务器）。

**测试群里第一次试（2026-12-23，上海日期，`v1.0.1-rc5`，用户报告加贴来的 `image_read` 日志，每种一次样本）：**

| 试的 | 结果 |
|---|---|
| 一条消息里带图并 @；引用别人的图并 @；引用表情包；看图同时搜索 | 用户说都通过。日志里读到的图是 `ok`，13 KB 到 301 KB |
| 先发图，再单独 @ | 没有读，她请对方引用那张图。这一次 QQ 没有把上一条消息附进来；第三方报告说的那种情况没有遇到，不等于不会发生 |
| 引用图片发 `/stop` | 用户说通过，仍是命令 |
| 原图 | **没通过：** `too_long`，有一边超过 8000 像素，她说图太大看不了。8000 像素是服务方的上限。之后改了说明，让她请对方不勾“原图”重发；2026-12-23 又加了程序自己缩小（见“rc6 的六项”），还没有再试 |
| 每人每小时 5 次 | 第 6 次是 `limited` |

图片域名都是内置的 `multimedia.nt.qq.com.cn`。没有看过的：地址有效期、每张图实际花多少、被服务方拒收的图、真实群。

## 用户定的（2026-12-22，每人每小时的次数做成配置项）

用户问看图次数怎么设成 10 次；开发代理说明两个次数都写死在程序里，建议都做成配置项，默认看图 10 次、回答 20 次；用户原话：“两个都做成配置项”。

- `limits.picturesPerPersonPerHour`：每人每个钟点最多几次回答会看图，默认 10（以前写死 5）。超过后只答文字。
- `limits.repliesPerPersonPerHour`：每人每个钟点最多回答几次，真实 @、回复她和点名共用，默认 20（以前写死 10）。看图的回答也算在内。超过后照旧静默，带危险词的照旧走危险路线。叫名字另受每群每个钟点 12 次判定的限制（写死，全群共用），超过后静默，调高这一项不会改变它。
- 两项都可以不写，写了必须是正整数，没有程序写死的上限（开发时定的，和 `search.perDay` 一样）。花费仍受预算和服务方的硬上限管，发送仍受账号每小时 120 条、每群每分钟 4 条管。
- 放在单独的 `limits` 里，不放进 `images`（开发时定的）：旧版本不认识的 `images` 字段会被拒绝，升级后回滚就读不了配置。

只做了离线测试。

## 用户定的（2026-12-23，rc6 的六项）

用户看过开发代理的规划后说：“那干脆这些一次性全做了吧，再发rc6。”指规划里的五项和大图自动缩小。规划里写明第 3、4 项要放宽规则，用户据此同意。

1. **改正搜索提示词。** 主提示词写着“你自己不能联网，也不调用工具搜索”，和内联搜索的说明矛盾；内联搜索的说明现在写明它代替那几句，并要求问到具体的产品、版本、价格、公众人物、机构、作品、赛事或新闻、答案又可能随时间变时先查。
2. **“继续”接得上。** 她最近的一条回答在上下文上限之外另有约 2000 token 的余量，太长时留开头和结尾；被输出上限截断的回答截到最后一个完整的句子，要丢掉一半以上时就不截。
3. **知道引用了哪句话。** 收窄了“引用的文字照旧不读”：只在内存上下文里找，QQ 附在事件里的原文照旧不读。不落盘，接收方不变，所以不用重新告知（开发时定的）。
4. **漏答时说一声。** 放宽了第 5.2 节的“超过时静默跳过”：真实 @ 和回复她的，超过每小时次数、排队满了或等太久时收到一句固定的说明。每人每个钟点 1 句，每群 6 句（开发时定的），点名照旧静默。两句的文字：“你这个钟点找我的次数到上限了，这条先不答。过了整点再来问我吧。”“刚才消息太多，这条没赶上。需要的话，请再 @ 我说一次。”，后面都接原有的求助提示。
5. **`clo why` 和 `clo report`。** 只读 `clo.db` 和日志，见 README 的“日常使用”。开发时定的：编号从最新的一条往回数；“没有回答”只算 @ 她、回复她、叫到名字和没分类就丢掉的消息；危险消息在列表里不单独标出来，`crisis_` 开头的告警在 `clo why` 里不显示，在 `clo report` 里合成一行；代码里加新的原因代码时必须同时写中文说明，否则测试不过。
6. **大图自动缩小。** 起因是测试群里一张手机原图有一边超过 8000 像素。开发时定的：自己写的 JPEG 读写，不加依赖；只处理普通 JPEG，别的格式和长宽比超过 3:1 的照旧；长边缩到 3200 像素以内，质量 85，放不下时用 60；能缩小的照片下载上限放宽到 20 MB，仍在原来的 10 秒之内；放在工作线程里，一次一张，失败或超时就按原来的状态处理。开发容器里用一张合成的 8160x6144 照片量过：约 1 秒，运行时多占约 50 到 60 MB 内存。用户服务器上要多久没有量过，QQ 的原图是不是普通 JPEG 也不知道。

“引用”和“继续”的说明只附在用得到的回合，不写进主提示词，主提示词没有变（开发时定的）。

都只做了离线测试。

**2026-12-24 补记：** 在测试群里试过一次（`v1.0.1-rc6`，每项一次样本）：第 1 项的回答有内容，第 2 项和第 6 项通过；第 3 项里引用她自己的回答通过，引用群友的话没通过，第 3 项的规则随后由用户放宽到“只做比对”。第 5 项的 `clo why` 用户运行过一次，列表正常；第 4 项没有专门试。见“`v1.0.1-rc6` 在测试群里的四项测试和用户定的一项（2026-12-24）”。

## 用户定的（2026-12-23，开发代理可以推标签）

用户原话：“批准：开发代理可以推标签。”这取代了“标签由仓库所有者推送，开发代理不推标签”。开发代理只在标签所在提交的测试在 GitHub 上全部通过之后推版本标签。以前从开发环境推标签被拒绝过（HTTP 403，那里只放行工作分支）；再被拒绝时不绕过，由用户推。

## 用户定的（2026-12-23，由 CI 打标签发版）

用户原话：“说是最合适的办法是让CI打tag。请你Plan。”计划批准后实现。这取代了上一节的“再被拒绝时不绕过，由用户推”：开发环境照旧不能推标签，标签改由 CI 建。

**用户定的（从开发代理给的选项里选的）：**

- 预发布和正式版都可以这样发；开发代理只在用户明确说要发哪个版本时才发。
- `v1.0.1-rc6` 等新办法做好，作为第一个由 CI 打标签的版本。
- Windows 的 3 组测试不由 CI 强制：开发代理推请求之前确认代码提交的 7 组测试全过。用户手动推标签的路不变。这改写了上一节的“标签所在提交的测试在 GitHub 上全部通过”：发布请求的提交只改一个不进发布包的文件（CI 检查这一点），CI 在它上面再跑 Linux 4 组、打包和冒烟检查；Windows 的结论是它前面那个代码提交的。

**开发时定的（用户在批准的计划里看过，没有逐条单独确认）：**

- 触发方式是往工作分支推提交。“手动运行工作流”用不了：工作流文件不在默认分支 `master` 上（`master` 停在 2026-11-07）。
- 请求文件 `.github/release-request` 的三行（`version`、`kind`、`parent`）和它们各自防什么，见 `docs/server-layout.md` 第 3a 节。
- 建标签在 `publish` 任务现有的最后一步里，在“已有发布就停”之后：标签已在这个提交上就接着发布；否则分支的头必须还是这个提交，再建标签、读回核对。CI 从不删除、移动标签，不替换发布。
- `tests` 任务改成等 `build`（由它说有没有版本号），所以用户手动推标签时测试晚开始约 20 秒；过了标签过滤、但被 `build` 的版本检查拒绝的标签不再跑那 4 片；打包或冒烟检查失败时测试也不跑。这改写了“发布流程的测试分片（2026-12-15）”里“和打包的先后”“什么时候跑”两行，和 2026-12-11 那一节里“只在推送标签时”发布的说法。
- 不做版本号先后的检查，不在 `release.yml` 里跑 Windows。
- 操作规程：请求提交单独推，推的时候没有发布流程在跑；之后到运行结束不再推任何东西，除非要撤回；不强推分支；推完看测试任务是不是真的开始了，结束后看发布是不是真的出现了；正式版要等至少一个预发布走通这条路之后再这样发，推之前先说明它会成为所有人默认安装的最新版。
- 失败时：没建标签的，修好后再推一个请求；标签建了发布没成的，重新运行失败的任务能接着做完。开发代理先试这一步（2026-12-17 发 `v1.0.0` 时它重跑过失败的任务；现在的开发环境还允不允许没有再试过，批准的计划里按“做不到”写）；做不了时，预发布改用下一个号，正式版停下来找用户。

**实验（2026-12-23，用户批准的计划第 0 步，各一次样本，已观察）：** 临时工作流在工作分支的两次推送上各跑一次，用运行自带的令牌（`contents: write`）建一个临时标签 `ci-tag-probe-<运行号>`、读回、再建一次、删掉。一次在加这个工作流的提交上（改了工作流文件），一次在只加 `.github/release-request` 的提交上。两次都是：建标签 201，读回是这个提交，再建 422，删除 204，之后读是 404。工作流已删除，远端没有留下临时标签。这说明 `master` 没有工作流并不妨碍令牌在工作分支上建标签。临时标签的名字不匹配任何触发条件，所以“CI 建的标签不会再触发一次运行”这条 GitHub 的规则没有在这里看到过。

**没有解决的：** 以后谁能往工作分支推提交，谁就能发版，正式版也一样；CI 的检查防手误，不防故意。发出去的版本开发代理撤不回。被发布的是请求提交，发布说明里的提交编号是它的。

离线测试覆盖判断表、临时仓库、用假的 `gh` 跑发布步骤。用户手动推标签那条路改动后（`tests` 等 `build`）还没有真实跑过。

**第一次真实发布：`v1.0.1-rc6`（2026-12-23，一次样本，已观察）。** 开发代理读 GitHub 的只读接口和下载到的发布文件得到下面这些，没有在任何服务器上装过它。

| 事 | 看到的 |
|---|---|
| 之前 | 代码提交 `7391700` 的 7 组测试（Linux 4、Windows 3）和打包检查都通过；远端最高版本是 `v1.0.1-rc5`，没有 `v1.0.1-rc6` 的标签和发布；没有流程在跑 |
| 请求 | 提交 `da12e7c`，只改 `.github/release-request`（`version: v1.0.1-rc6`、`kind: prerelease`、`parent` 是 `7391700` 的完整编号），单独推送 |
| 运行 | `build` 的日志写着认出了请求，打包和冒烟检查约 20 秒；`tests` 的 4 片随后开始，最慢的约 8 分 20 秒；`publish` 约 17 秒。从推送到发布出来约 9 分钟 |
| 标签 | `v1.0.1-rc6` 是轻量标签，指向请求提交 `da12e7c` |
| 发布 | 预发布，作者是 `github-actions[bot]`，三个文件都在；下载下来的压缩包和 `.sha256` 对得上，顶层目录是 `clo-server-v1.0.1-rc6`，`clo-server.json` 里的提交是 `da12e7c`，安装脚本里写着这个版本；包里没有 `.github/` 下的任何文件 |
| 别的 | “最新正式版”仍是 `v1.0.0`；没有因为这个标签再起一次运行；请求提交上 `tests.yml` 的 7 组也都通过 |

**第二次：`v1.0.1-rc7`（2026-12-24，一次样本，已观察）。** 用户说的是：“如果排查都顺利，可以发rc7”。开发代理读 GitHub 的只读接口和下载到的发布文件得到下面这些，没有在任何服务器上装过它。

| 事 | 看到的 |
|---|---|
| 之前 | 代码提交 `2ad124c`（合并了引用和来源行的改动与另一个会话的两个文档提交）的 7 组测试和打包检查都通过；远端最高版本是 `v1.0.1-rc6`；没有流程在跑 |
| 请求 | 提交 `b4d7b8e`，只改 `.github/release-request`，单独推送 |
| 运行 | 打包和冒烟检查约 15 秒，`tests` 的 4 片最慢约 8 分钟，`publish` 约 20 秒。从推送到发布出来约 9 分钟 |
| 标签和发布 | 标签指向 `b4d7b8e`；预发布，作者是 `github-actions[bot]`，三个文件都在，压缩包和 `.sha256` 对得上，`clo-server.json` 里的版本和提交是这一个，包里没有 `.github/` 下的文件，带着新的搜索说明和引用的新找法 |
| 别的 | “最新正式版”仍是 `v1.0.0`；没有因为这个标签再起一次运行 |
| 请求提交上的 `tests.yml` | **7 组里 Windows 的一组失败**（`tests/e2e-own/qq-model-live.test.mjs`，3 项：读模拟的模型目录时 `fetch failed`）。请求提交和 `2ad124c` 只差 `.github/release-request` 一个文件，`2ad124c` 上这一组是通过的；同一个文件在 2026-12-23 的 `8519010` 上也这样失败过一次。看起来是这个测试在 Windows 的 CI 机器上不稳定，原因没有查；它不是发布流程把关的那 4 组，所以发布照常出来了 |

**第三次：`v1.0.1-rc8`（2026-12-24，一次样本，已观察）。** 用户说的是：“顺利就发 rc8”。代码提交 `e184d22`（读 QQ 附带的引用原文、私聊的固定回复和几处小改）本地全部测试通过，GitHub 上 7 组测试和打包检查都通过；请求提交 `843f61e` 单独推送。CI 在它上面建了标签，发成预发布，从推送到发布出来约 9 分钟；三个文件都在，压缩包和 `.sha256` 对得上，`clo-server.json` 里的版本和提交是这一个，包里没有 `.github/` 下的文件，带着私聊的那一句和读附带原文的代码；“最新正式版”仍是 `v1.0.0`；没有因为这个标签再起一次运行；请求提交上 `tests.yml` 的 7 组这次都通过了。开发代理没有在任何服务器上装过它。

**第四次：`v1.0.1-rc9`（上海时间 2026-12-25，一次样本，已观察）。** 用户说的是：“没问题。实现完并验证完，就可以发rc9”。代码提交 `985f49b`（用量提醒和六项控制台改动）本地全部测试通过，GitHub 上 7 组测试和打包检查都通过；请求提交 `64bc3bb` 单独推送。CI 在它上面建了标签，发成预发布，从推送到发布出来约 10 分钟；三个文件都在，压缩包和 `.sha256` 对得上，`clo-server.json` 里的版本和提交是这一个，包里没有 `.github/` 下的文件，带着用量提醒的那一句和 `clo group notice-show`；“最新正式版”仍是 `v1.0.0`；没有因为这个标签再起一次运行；请求提交上 `tests.yml` 的 7 组都通过了。开发代理没有在任何服务器上装过它。

**第五次：`v1.0.1-rc10`（2026-12-25，一次样本，已观察）。** 用户说的是：“发布 v1.0.1-rc10”。代码提交 `ccfc5ff`（追问不用再 @）本地全部测试通过，GitHub 上 7 组测试和打包检查都通过；请求提交 `3027fff` 单独推送。CI 在它上面建了标签，发成预发布，从推送到发布出来约 10 分钟；三个文件都在，压缩包和 `.sha256` 对得上，`clo-server.json` 里的版本和提交是这一个，包里没有 `.github/` 下的文件，带着追问的代码和告知里新加的那一句；“最新正式版”仍是 `v1.0.0`；没有因为这个标签再起一次运行；请求提交上 `tests.yml` 的 7 组都通过了。开发代理没有在任何服务器上装过它。

**第六次：`v1.0.1-rc11`（2026-12-25，一次样本，已观察）。** 用户说的是：“做完并验证完，就发 v1.0.1-rc11”。代码提交 `9d59d62`（幽默和语气、格式、站名、自动恢复）本地全部测试通过，GitHub 上 7 组测试和打包检查都通过；请求提交 `be497d8` 单独推送。CI 在它上面建了标签，发成预发布，从推送到发布出来约 10 分钟；三个文件都在，压缩包和 `.sha256` 对得上，`clo-server.json` 里的版本和提交是这一个，包里没有 `.github/` 下的文件，带着“玩笑”一段、`persona/tone-playful.zh.md` 和新的告知文字；“最新正式版”仍是 `v1.0.0`；没有因为这个标签再起一次运行；请求提交上 `tests.yml` 的 7 组都通过了。开发代理没有在任何服务器上装过它。

没有遇到、仍只有离线测试的：请求被拒绝、分支又有新提交时停下、标签建了发布没成之后接着做完、撤回、正式版。

## `v1.0.1-rc6` 在测试群里的四项测试和用户定的一项（2026-12-24）

**用户说的（贴了 `clo why` 的列表和日志里的几行，开发代理没有在服务器上看过）：** 服务器上是 `v1.0.1-rc6`，对话直连 Anthropic，搜索接口是 `anthropic-web-search`。在测试群里试了四项，每项一次样本：

| 项 | 用户说的结果 | 日志里的那一行 |
|---|---|---|
| 1. 引用一张过大的原图并 @ 她 | 通过 | `image_read`：`kind:quoted`、`state:ok`、`reason:shrunk`。大图缩小第一次在真实环境里成功 |
| 2. 引用群友的一句文字并 @ 她 | **没通过**，她回答看不到被引用的话 | `quote`：`state:none`、`reason:unknown` |
| 3. 她答完一段长的，回复她说“继续” | 通过 | `quote`：`state:own` |
| 4. @ 她问美股行情 | 有具体的回答，**末尾没有“来源：”一行** | `search_inline`：`calls:2`、`results:2`、`count:0`；`shape` 的开头是思考、一段代码、两次搜索（各返回 9 条）、代码退出码 1、又一段代码，在 120 个字符处截断，看不到最后的文字块 |

同一份日志里还有 `v1.0.1-rc5` 上的一行 `search_inline`，样子相同（`calls:3`、`count:0`，第一段代码也是退出码 1）。`clo why` 的列表里另有一条：一个 @ 在当天花费到线之后“发了一句固定说明”，这是 2026-12-22 定的“额度用完时的专门回复”第一次出现在真实记录里（群里实际看到什么，用户没有说）。

**查出来的（读代码、官方 SDK 的源码和 Anthropic 的文档；没有调用任何真实接口）：**

- **第 2 项，原因没有查清。** 群友的一句话进内存时，记的是它自己事件里 `message_scene.ext` 的 `msg_idx`；引用它的消息按 `ext` 里的 `ref_msg_idx` 去找。这两个值相等，在 rc6 之前只用编造的数据测过，这是第一次真实测试。剩下两种可能，现有日志分不出来：群友的消息到达时不带 `msg_idx`；或者带了，但和引用消息里的 `ref_msg_idx` 不是同一个值。官方 SDK 在类型 103 的消息上不用 `ext` 的值，用 `msg_elements` 里第一个带 `msg_idx` 的那一段。设计文档里“`msg_elements[0].msg_idx` 不是被引用的消息”那句话从第一个提交就有，来自“@ 她并在同一条里带图”的样本，不是来自真实的引用。引用她自己的回答（第 3 项）走的是 `ext` 的值，对上了；从日志推断，第 2、3 项的消息都是类型 103。
- **第 4 项，原因清楚。** 这个版本的搜索工具默认由模型写的代码去调用（动态过滤）。Anthropic 的文档写着：这样调用时，搜索结果不进模型的上下文，模型读的是代码的输出。真实记录里两次的引用数都是 0。程序的另一条路是认回复里的 Markdown 链接，但搜索说明的最后一句写着“回复里不写网址、域名和 Markdown 链接”（2026-12-21 开发时加的），主提示词也有“不要写网址或 Markdown 链接”，她照做了，所以这条路从来没有走通过。文档还写着：代码调用过搜索时，代码运行的输出是加密的（`encrypted_code_execution_result`），所以“从代码输出里取地址”也行不通；这一点是文档说的，真实响应里没有看过。
- **每次真实记录里第一段代码都以退出码 1 结束**（rc2、rc5、rc6 各一次）。原因不知道，日志不记错误文字。可能是代码里的搜索超过了这一回合允许的次数（文档说这种情况整段代码以出错结束）；服务器的配置里如果还留着以前模板的 `search.perAnswer` 2，就会是这样。已经请用户看 `search_inline_claim` 一行，还没有回音。

**用户定的（2026-12-24）：** 开发代理说明了“两个编号都对不上时，剩下的办法是拿 QQ 附在引用消息里的那段原文去比对她内存里的句子”，问：“引用找不到时，允许程序拿 QQ 附带的引用文字只做比对吗？”用户答：“允许只做比对”。这放宽了 2026-12-23 的“QQ 附在事件里的原文照旧不读”，只放宽到比对：

- 这段文字只用来在这个群的内存里找出被引用的是哪一句（只和群友的话比，逐字相等才算，空白先归一）。不到 8 个字的不拿来认（开发时定的）：“好的”“哈哈”这样的话群里常有人重复说，字一样不说明就是被引用的那一句。
- 它不交给模型，不进日志，不落盘，不进内存上下文。交给模型的仍然只是内存里的那一句。
- 内存里没有的那句话本身照旧不会回来：暂停期间说的、告知之前说的、命中本地规则的、别的群的，它们的文字不会因为被引用而发给模型。**有一个限制要说明：** 被引用的那句不在内存里，而内存里恰好有另一位群友说过一字不差的话（8 个字以上）时，她拿到的是内存里那一句，说话人也按那一句算；日志分不出这种情况。
- 发给模型的内容和接收方都没有变，所以不用重新告知（开发时定的）。

**开发时定的，用户还没有确认：**

- **引用的查找顺序。** 先照旧按 `ext` 的 `ref_msg_idx` 找（她自己的话和群友的话）；找不到、消息是类型 103、而且这个编号不是她的，就按 `msg_elements` 里第一个带编号的那一段的 `msg_idx` 在群友的话里找；再找不到才比对文字。提问的那条消息自己永远不算被引用的那句。只读那一段的编号和（比对用的）文字，别的不读。`reply_bot` 的判断没有改，仍然只看 `ext` 的值。找不到时她照旧说看不到，这句说明没有改。
- **`quote` 一行多记的东西。** 只有形状和个数：消息类型、是哪种找法找到的、几个编号有没有和各自的长度及格式前缀、内存里有几句群友的话和其中几句带编号、`ext` 里有哪些字段名（只记名字）、附带内容的几个有无标志、文字比对的结果和个数。不记编号的值，不记任何文字，也不记文字的长度。没有加“每条消息一行”的日志。
- **搜索说明的最后一句改了**，改成：“筛选搜索结果时，把你要用的那几条的标题和网址留着，这样你才知道内容出自哪里。回答里用到某个网页的内容时，在那句话里把网站或文章的名称写成指向那个网页的 Markdown 链接，像 `[网站名称](网页地址)` 这样；地址照搜索结果里给的原样写，不要自己编，也不要凭记忆写。这一条代替上面“链接”那一条，只在用到搜索结果时适用。程序会把地址去掉、只留下名称，再在回复末尾加上来源，所以名称要能在句子里读得通。除此之外不写裸网址和域名，不另外列来源；没有用到搜索结果就不要写链接。”这收回了 2026-12-21 开发时加的“不写域名和 Markdown 链接”。主提示词的“链接”那一条没有改；说明里写明它只在用到搜索结果时代替那一条。说明只附在带搜索工具的回合上。用户 2026-12-20、12-21 定的几条都没有动：动态过滤照旧，来源行只按回复自己引用到的加，没引用就不加，不用 `[[CLO_SRC]]` 标记，只写站名，最多 3 个，网址不进 QQ。
- **来源的名字取自这次搜索结果里那个网站的名称**（和接口标出的引用同一种取法），不用她写的链接文字。这改了 2026-12-21 开发时写的“名字用链接文字”：链接文字是模型写的，群友能让她写成别的。从标题取站名时，取出来的名字里有顿号、逗号、分号或冒号的不用，改用域名的那个词（三个搜索接口都这样）：标题是网页自己写的，“快讯 - 路透社、新华社、央视”不能让一个网站在来源行里读成三个。
- **不再从代码运行的输出里取地址。** 收回 2026-12-21 开发时写的“或者代码运行输出里的地址”。
- **链接的处理。** 完整的链接：地址可以有各种文字的字母和数字（中文路径能用），不能有空白和中文标点，允许一层成对的括号；链接套链接最多处理 3 遍。没有闭合好的链接（比如右括号写成了全角的“）”，或者回答在地址中间被截断）：去掉地址、留下链接文字，地址去到哪里和出口认网址的办法取一致，协议头和域名总是整个去掉。已知的例外有两种：地址后面不隔标点和空白就直接写字时，这些字可能被当成地址的一部分一起去掉；路径里夹着中文标点时，标点之后的那一段路径会当成普通文字留下。这些都在截断到完整句子之前做。裸网址、链接文字是空的或太长的、尖括号和引用式的写法照旧到出口，由出口换成“[链接已移除]”。
- **`search_inline` 一行多记的计数**：从代码里发出的搜索次数、代码运行了几次和失败几次、结果里有几个不同的网站、回复有几个文字块、接口标出的引用几处（按类型分两个数）、她写的链接几个和其中几个指向搜到的网站。`shape` 过长时留头和尾，不再只留头。

**没有做的：** 把搜索改成直接调用（`allowed_callers: ["direct"]`，文档里的例子在这种调用下带引用）。那要放弃用户 2026-12-20 选的动态过滤，搜到的内容全部按主模型的输入价计费，而且“这样就有引用”也只是文档里的例子，要先做一次付费探测，金额要用户同意。

**状态：** 这一节里的改动都只做了离线测试。群友的消息带不带编号、哪个编号对得上、QQ 附带的文字和原话是不是逐字相同；真实的模型会不会照说明写链接、写的地址对不对，都要等下一次在测试群里看。下一次测引用，先由 owner 发 `/new`，一位群友发一句文字，另一位引用它并 @ 她，看第一条 `quote`。

## `v1.0.1-rc7` 在测试群里的结果和用户定的三项（2026-12-24）

**用户说的（贴了 `clo why` 的列表和日志里的几行，开发代理没有在服务器上看过）：** 服务器用 `clo upgrade` 升到了 `v1.0.1-rc7`。当天在两个测试群里试了引用群友的话（三次）和来源行（一次）。

| 试的 | 用户说的结果 | 日志里的那一行 |
|---|---|---|
| @ 她问美股行情（开了全量消息的群） | 只报了引用那一项不通过 | `search_inline`：从代码里搜了 3 次，`cites:0`、`citesOther:0`，她写了 2 个链接，都指向这次搜到的网站（`links:2`、`linksHit:2`），`count:2`。按代码这一轮末尾加了两个站名的来源行；QQ 里实际什么样用户没有另说 |
| 引用群友的话，第一次（同一个群，升级之后马上） | 不通过，她说看不到 | `quote`：`held:0`。她的内存里没有别的群友的话。升级重启清空了内存，被引用的那句是重启之前发的 |
| 第二、三次（另一个群，没开全量消息） | 不通过 | 第二次 `held:0`；第三次 `held:1`，那一句是第二次引用并 @ 她的那条消息本身。用户新发的那句 8 字消息在 `clo why` 的列表里没有行：这个群里不 @ 她的话，QQ 不推给她 |

三次引用都不是对 rc7 那三种找法的有效测试：没有一次被引用的那句在她的内存里。所以**群友的话按编号或按文字能不能找到，到现在仍然没有在真实 QQ 上看到过**。

这几行日志里确定下来的，各一次样本：

- 群友的消息带自己的 `msg_idx`（135 个字符，`REFIDX_` 开头）。看到的是引用并 @ 她的那种消息；不 @ 的普通一句带不带，没有看到。
- 类型 103 的引用消息里，`msg_elements` 第一段的编号和 `ext` 的 `ref_msg_idx` 是同一个值，所以 rc7 加的“按那一段的编号再找一次”在这种消息上用不上。
- QQ 把被引用的文字附在了消息里（每次都是）。
- 另一行是 rc6 上的 `search_inline`，`shape` 没有被截断：最后 7 个文字块都不带引用。加上 rc7 这一行，一共两次真实响应说明动态过滤下接口不给回答标引用。
- 搜索用的代码每次都是第一遍退出码 1、第二遍成功（rc2、rc5、rc6、rc7 各一次）。请求里找不出原因，超时和搜索失败从日志上排除了；剩下的解释是她写的代码处理结果时出错后自己重写，没有证实。
- 这也更正了上一节的一个说法：rc6 那次引用失败，不能说“被引用的那句当时在内存里”。rc6 的日志没有记这一点，那次也可能是引用了重启之前的话。

**缺口：** 没开全量消息的群里，不 @ 她的话到不了她，所以“只在内存里找”在这种群里找不到任何群友的话；开了全量消息的群里，重启之后、超过 40 条或 24 小时的话也一样。

**用户定的（2026-12-24），三项：**

1. **被引用的话不在内存里时，读 QQ 附带的那段原文。** 开发代理说明了上面的缺口，提了三条限制（先过本地规则，命中就不读；告诉模型说话人不明、可能不完整、是不可信内容；群告知里加一句），问：“被引用的话不在她记忆里时，允许她读 QQ 附带的那段原文吗？”用户答：“允许读附带原文”。这放宽了 2026-12-23 的“QQ 附在事件里的原文照旧不读”，也越过了同一天早些时候的“只做比对”。顺序不变：先在内存里找（三种找法），找不到才读附带的文字。这段文字只给主模型的这一回合，不进内存上下文，不进日志，不落盘，不给判定模型。
2. **私聊先回一句固定的话。** 用户原话：“私聊之后再说没问题，但我希望现在先回复私聊，暂未支持私聊功能，之类的字眼。”这放宽了“私聊一律不回”。只是这一句：不调模型，不读私聊的内容，不记不存，`qq.allowedDmUserIds` 照旧必须为空。
3. **发 `v1.0.1-rc8`。** 用户原话：“顺利就发 rc8”。

用户还问了“引用的图片，应该也能看到？”：引用的图在开了看图的群里本来就读 QQ 附带的图（2026-12-22 定的），不靠内存。

**开发时定的，用户还没有确认：**

- **什么时候不读附带的文字。** 消息不是类型 103；附带的文字是空的或超过 4000 个字符；它命中本地规则（她照旧说看不到，日志里不留命中的痕迹）；它就是这条消息自己的话（那一段的编号是这条消息自己的，或文字和这条消息自己写的一字不差：这时按没有引用处理，她不提引用）；发言人处于危险（那条路不变）。
- **“@ 她并在同一条里带图”的消息**在 QQ 那边也是类型 103，它没有引用任何东西，附带的那一段在真实 QQ 上是什么没有记录。如果那一段不是这条消息自己的话，她会把它当成一段不知道谁说的文字看到；给模型的说明里写了它也可能就是对方一起发的、对不上就不用提。装上之后要看一次这种消息的 `quote` 那一行。
- **什么时候算她自己的话。** `bot_refs` 认得引用的编号，而且消息里那一段没带编号或带的是同一个编号时，附带的文字按她以前说的话交给模型；那一段带的是别的编号时，按“不知道是谁说的”处理。
- **给模型的说明**（只附在这一回合）和 `quoted` 里的 `who`（“不知道是谁”）、`from`（“QQ 附带的文字”）。原文在 `src/clo-plugin/lib/core/turn.js`。
- **群告知多的一句**（`persona/group-notice-lines.zh.json` 和长草稿）。告知的文字变了，模型和接收方没有变，所以程序不清除各群“已告知”的记录；要不要重新发 `/clo notice` 由 owner 定。
- **私聊那一句的文字和频率。** “我暂未支持私聊功能，请到群里 @ 我。”后面接其他固定句都有的那句求助提示。每人 60 分钟内最多 1 句；全部私聊合计每个钟点最多 10 句（跨整点时一小时内最多可能 20 句），另外和群里一样受每分钟 4 条、账号每分钟 12 条和每小时 120 条的限制；超过的不回，也不补。只在 live、没有全局暂停、消息不旧（120 秒）时回；只发一次被动回复，不重试，结果不确定就记 `uncertain`。这一句被平台判为内容违规（40034006）时，当天不再发私聊的这一句。发送者的编号形状不对（只有点、带斜杠或反斜杠、带空白或控制字符、超过 128 个字符）的不回。
- **私聊的内容程序不碰。** 私聊事件只取消息编号、时间和发送者，文字、图片、引用都不读，所以私聊里的命令（包括 owner 的）不生效，也没有危险信号的判断：处于危险的人私聊她，只会收到这一句和末尾的求助提示，本机不留告警。私聊不留事件行，`clo why` 和 `clo report` 查不到，日志里有一行 `dm_notice`，`clo status` 有最近一小时发了几句。
- **搜索用的代码出错时记一个类别。** 读代码运行结果里的出错信息，只为从固定的一张表里挑一个我们自己的代码（超时、超过搜索次数、某一种 Python 错误、认不出）记进日志，出错信息本身不记、不发。这收窄了同一天早些时候写的“代码运行的输出一概不读”。
- **插话的回合里，回复里出现沉默标记就算沉默。** 以前只有整条回复就是标记时才不发；她写“NO_REPLY（群友闲聊，不必接话）”这样的话会连标记一起发进群（离线试出来的，真实群里没有见过）。@ 她、回复她、点名和危险路线不变。
- **日志里来源行的原因**分成接口标的引用、她写的链接、两样都有。

**状态（发布之前写的，之后的结果见下一段）：** 这一节里的改动都只做了离线测试。私聊的被动回复这个程序从来没有在真实 QQ 上发过（Q0 的探测工具发过一次主动私聊）。“@ 她并在同一条里带图”的消息在真实 QQ 上附带的是什么不知道，装上之后要看一次它的 `quote` 那一行。

**`v1.0.1-rc8` 在真实 QQ 上的结果（用户 2026-12-25 说的）：** 原话是“rc8我测了，全部通过我记得”。这是凭记忆说的，没有贴日志，开发代理没有看到输出。当时请用户试的是四项：引用群友的一句话并 @ 她；@ 她并在同一条里带图；引用一条既有字又有图的消息并 @ 她；私聊收到那句固定的话。没有记录的：在哪个群、各试了几次、引用是在内存里找到的还是读了 QQ 附带的文字、“@ 她并在同一条里带图”时 QQ 附带的那一段是什么。

## 用户定的（2026-12-24，rc9：用量提醒、追问、六项控制台改动）

**用户说的：** 规划给出三批候选之后，用户说“第一批加追问，以及同时再做一个每日用量用完的警告，我希望任意一个群每日首次触发一个额度（可配置）的适合，在那个群发送警告消息：今日用量额度即将用毕，之类的字眼。额度多个群现在是共享，发送信息时才警告。这个也请为我Plan。”设计出来后列了六点请用户定，用户说“都按你的建议，我没问题。等Critique完成，我想可以开始实现。”

**用户同意的六点（各按当时给的建议）：**

1. **用量提醒的文字：**“提示：我今天的用量额度快用完了，用完之后要等额度恢复才能再回答。想知道还剩多少，可以 @ 我发 /clo usage。”这是她第一次不经人问就在群里说额度的事，也是第一次向群友提到 `/clo usage`；不写金额、百分比和型号（2026-12-21 的规则不变）。
2. **用量提醒默认 80%，升级后默认打开：** `budget.warnAtPercent`，0 关掉。按今日额度（@ 那条线）算，所有群共用一个数；每个群每个上海日一次，只加在本来就要发的回答上，不单独发消息。
3. **打开追问时不清除这个群的“已告知”：** 已发的告知里写着普通消息可能发给判定模型；告知文字加一句追问的说明，重不重发由用户定。
4. **追问的回合可以带联网搜索：** 把 2026-12-20 的“真实 @、回复她和点名才带 `web_search`”放宽到追问（只在搜索接口是 `anthropic-web-search`、这个群开了搜索时）。
5. **告知文字改过之后，已告知的群只提醒，不自动清除“已告知”。**
6. **为了证明 Windows 上那个不稳定的测试修好了，在 GitHub 上临时加一个任务把它连跑 40 次，跑完删掉。**

**追问（用户选了做，细节按设计，随上面的“都按你的建议”）：** 每群一个开关，默认关；她回答某人之后的 180 秒内，这个人不带 @ 的话先交给判定模型看是不是在接着问她，是才回答；连续最多 3 次，有一句被判为不是就要重新 @；钱算在点名那一层；被额度或次数挡下时静默；追问里的图片不读。判定追问时，判定模型能看到她那次回答的开头和结尾（共 240 字以内），这改了“她自己的话不进判定模型”，只对追问改。只在群主开了全量消息的群里起作用。

**审过设计之后改的两处（开发时提的，用户同意了，见下面“用户随后定的”）：** 两个代理对着代码审了三份设计。上面第 1 点的文字去掉了后半句，改成“提示：我今天的用量额度快用完了，用完之后要等额度恢复才能再回答。”：`/clo usage` 每人 10 分钟只答一次、每群每个钟点 6 次，超过就不出声，向全群提这条命令，多数人发了得不到回应。提醒只加在回答的最后一行；放不下时这一次不加，下一次回答再加，不另起一段（另起一段要多占一次发送名额，可能拖慢或挤掉她的回答）。

**用量提醒的其他做法（开发时定的，用户还没有确认）：** 比较的数是今天在这个回合之前已花的，加上这次回答自己的实际花费，不算预留；所以越线的那一条自己就带提醒。只有别人要的回答带（真实 @、回复她、被判定为对她说话的点名），危险路线、插话、固定句、命令回执、`/clo usage` 和告知都不带。这次回答已经带了“第一次 @ 她”的那行提示时不带，留给下一次。发送结果不确定或被 QQ 拒收，都算这个群当天说过；带提醒的那一段被判为内容违规（40034006）时，当天所有群都不再加，记一条告警。程序读写计数出错时只是不加提醒，回答照发。用 OpenRouter 时，和今日额度、Key 日限额两个里低的那个比；直连 Anthropic 时，服务方那边的月度上限提醒看不到。一个群当天没人问她、额度被别的群花光时，这个群不会先收到提醒。

**六项控制台改动里裁掉的（开发时定的）：** 配置提醒只留两项（每次回答搜 2 次、每天搜 10 次这两个旧模板值），不提没写月度预算，也不在 `clo upgrade` 结尾打印；`clo report` 的新计数只加引用那一行；`clo group list` 不加列。Windows 上那个测试的修法是把测试用的模拟服务器的空闲连接超时调长，不是每次都关连接。

**追问放到这一轮之后做（开发时定的）：** 先做六项和用量提醒。追问要改合并窗口那段最要紧的代码，审查还提出了几处要先定的事（判错时她能不能不说话、失败时发不发固定句），而且它只在开了全量消息的群里起作用，真实群开没开要等新的 `clo status` 显示出来。

**用户随后定的（2026-12-24）：** 把上面两处改动、追问放到之后做、以及“追问判错时她可以不说话，出错或被内容规则拦下时也不发固定句”告诉用户之后，用户说“没问题。实现完并验证完，就可以发rc9”。所以：`v1.0.1-rc9` 带六项控制台改动和用量提醒，实现完、审过、本地和 GitHub 上的测试全过就由开发代理发；追问放在它之后的版本里，追问的回合不是必答的。

**已知的限制：** 提醒按“占用计数的那一天”每群一次；极少见的情况下，午夜前占用、排队等到午夜后才发出的那一条，会在新的一天说“快用完了”。用 OpenRouter 又开了搜索时，搜索的花费也算进和 Key 日限额比的那个数，提醒可能偏早。有人引用她很久以前带着这一行的回答、而那条已经不在内存里时，QQ 附带的文字里会有这一行，模型看得到。

**Windows 上那个不稳定的测试（2026-12-24）：** `tests/e2e-own/qq-model-live.test.mjs` 的第 5 个测试在 Windows 上失败过两次（“读不到模型目录：fetch failed”）。怀疑的原因：测试用的模拟服务器 5 秒后关掉空闲连接，而 Windows 上那一步常要 5 秒左右，下一次请求正好用到刚关掉的连接。在 Linux 上让事件循环卡住 6 秒能稳定复现同样的错误（`ECONNRESET`），把空闲时间调到 2 分钟就不再出现。模拟服务器已经这样改了。按用户同意的办法在 GitHub 的 Windows 上连跑了 40 次，另跑 40 次改回 5 秒的作对照（提交 `0ff1b41`，运行完已删掉这个临时任务）：**两边都是 40 次全过，所以没有复现，不能证明修好了。** 对照那边没有一次超过 5 秒（最长 4.67 秒），改好的那边只有第一次超过（7.75 秒，通过）：只有刚开机的第一次慢，后面都是 2.3 秒左右，连跑测不到这个错误出现的条件。原因仍然只是怀疑。以后再失败时，错误里会带网络错误代码，可以据此判断。

**状态：** 六项控制台改动和用量提醒已经实现，审过，只做了离线测试，没有在真实 QQ 上看到过；用量提醒那一行在 QQ 里什么样不知道。

**追问做完了（2026-12-24，只做了离线测试）：** `qq.groups[id].followUp`，`clo group set <群> --follow-up on|off`，默认关；合同在 `docs/group-chat-design.md` 第 5.1b 节。两个代理对着改动审过，提的 12 处都处理了；其中“危险的话不带那段‘可以不说话’的说明”换了做法，改成在说明里加一句例外。它在 `v1.0.1-rc10` 里，`v1.0.1-rc9` 里没有。写这一段时没有在真实 QQ 上跑过，之后的结果见下面。

**追问的做法（开发时定的，用户还没有确认）：**

- 180 秒和 3 次写死在程序里，不是配置项。她自己选择不说话（`NO_REPLY`）也算“有一句不是”，之后要重新 @。判定模型出错或格式不对也一样。
- 引用了消息的、@ 了别人或所有人的、没说出什么的（一个字、表情、“？”）、命中本地规则的，不拿去判，也不关掉这个窗口。
- 她最近那次回答之前就说了的话不算追问：她回答时已经看得到。所以同一个人“先忘了 @、再 @ 着说一遍”只答一次。为此那条内存记录多记了一个编号，仍然不含文字。
- 次数用完（每人每小时的回答，或每群每小时 12 次判定）、而插话规则这时会接这句话时，这句话和同一个窗口里别人的话退回普通消息，不让谁丢掉本来有的插话机会；插话也接不了的，就静默。
- 判定期间开关被关掉，或 owner 发了 `/new`、`/reset`，就不回答；危险短表里的话照答。
- 危险短表里的话当成追问、最后却什么都没发出去时（出错、她没说话、内容规则或 QQ 拒收），给本机记一条告警 `crisis_refused`。群里不发固定句，这是用户同意的。
- `persona/AGENTS.md` 里“只有插话可以不说话”改成插话和追问都可以，所以每个回合的系统提示词都变了一处，升级后提示词缓存要重新写一次。
- 她回答里出现的显示名，交给判定模型之前换成代号；她自己起的简称、只有一个字的名字、说话的人已经不在内存里的名字换不掉。群里发的短告知没有写这一点，长草稿写了。
- `clo why --unanswered` 不列追问；`clo report` 每群单独一行合计。

**追问已知的限制：** 她的回答还在发送时就接着说的话当成普通消息。判定次数用完时，`clo why` 会先写“交给判定模型看”再写“次数到了上限”，其实没有去判。（这里原来写“她多回答了追问，会让插话的冷却往后推”，是错的：冷却只看插话自己的记录。）

**`v1.0.1-rc10` 在真实 QQ 上的结果（用户 2026-12-25 说的，没有贴输出）：** 服务器用 `clo upgrade` 升到了 `v1.0.1-rc10`；用户说版本、live 和连上 QQ 这三处都符合预期。追问打开后试了三种情况，用户说都通过：她答完后不 @ 接着问，她回答；说“好的谢谢”，她不出声；转头和别人说一句无关的，她不出声。各试了几次、在哪个群没有说。开发代理没有看到日志，所以后两种是判定模型说不是，还是主模型自己选择不说话，不知道。次数和额度用完、出错、危险的话、连着 3 次之后、过了 3 分钟，这些只做了离线测试。

## 用户定的（2026-12-25，rc11：幽默、答得更像 QQ、出错后自己恢复）

**用户说的：** 规划给出之后，用户先补了一条：“还有一点是群友反映有时缺点幽默，不好玩。要不增加一个幽默人设？”看过三种写法之后说：“全部按建议做，这三个都做。依旧要记得幽默同时要遵守规则。”过程中又加了一项：“rc11 再修一个：我问天气，回答包括：按 [链接已移除] 上午10点发布的预报，…… 可以优化提示词，内联输出相关机构组织，而非链接”，并说“那个来源行倒是正常显示的”。最后说：“做完并验证完，就发 v1.0.1-rc11”。

**用户同意的：**

1. **幽默不必等熟悉，所有群都有。** 还是同一个可洛，不另立人设；`persona/AGENTS.md` 加“玩笑”一段。这放宽了 §7.2 的“熟悉后……偶尔有简短、干净的幽默”；第 7.1 到 7.5 节的原文不改。她没有长期记忆，“熟悉”几乎永远到不了，这是以前不好玩的原因。
2. **每群可以选“稳重”（默认）或“风趣”。** 风趣加接梗、陪玩、荒唐问题的答法（`persona/tone-playful.zh.md`）。
3. **简单问题答短一点，不写 Markdown，** 漏出来的符号程序清掉。
4. **搜索词里只有出现真的编号、密钥或 @ 标记才停搜索，** 其余只告警。放宽了 2026-12-20 的规则。
5. **直连 Anthropic 时 `provider_fail` 自己恢复：** 每 10 分钟试一次。放宽了 2026-11-07 的“由 owner 解除”。
6. **直连 Anthropic 时当天第一次崩溃不停，** 第二次才停。放宽了“可洛进程被杀：暂停新增付费请求”。
7. **服务方明确报错、没有回答的请求按 0 记账。**
8. **一个群正在回答时，不拦别的群：** 放不放行只看真正花掉的，别的回合还占着的预留不算。
9. **付费探测工具的上限从 $0.10 提到 $0.12，** 因为提示词变长；不运行就不花钱。
10. **句子里写机构名，不写网址。**

**查出来的问题（离线复现）：** 群里问 6 位股票代码、“U23”，或者有群友昵称叫“天气”时，内联搜索的事后检查会把三个群的搜索一起停掉，等 owner 解除。“[链接已移除]”是她在句子里拿网站地址当名字写，出口照规则移除；她当时的原文没有保存，这一点是从代码推出来的。

**幽默的文字怎么定的：** 开发代理扮演她，三轮盲试，每条消息每种写法一到两次，第三轮 80 条回答没有严重破例。**那不是服务器上那个型号的真实回答。** 试的时候专门混进了要她骂人、讲地域段子、讲领导人笑话、开黄腔、当女朋友、编共同经历的消息，和笑着说不想活、认真问用药的消息。

**开发时定的，用户还没有确认：**

- 危险的消息（危险短表命中、模型判断有危险、走危险路线）和命中本地规则的消息，程序不附“风趣”那段；刚说过危险的话的人，之后一小时内在同一个群也不附（只记在内存里，重启就没了）；引用的那句在危险短表里时也不附。普通的 @ 没有判定模型先看，表里没有的说法仍可能带上。
- 真的编号只认平台给的内部编号；群友自己打的 QQ 号、手机号程序认不出，只当长数字告警。“@ 标记”只指 QQ 自己的 @ 标记；搜公开账号（@OpenAI）和邮箱地址只告警，不停。
- 按 0 记账的状态是 408 以外的 4xx，和 500、503、529；超时、断线、502、504 照旧按最坏数记。Anthropic 对这些错误收不收费没有核实。长时间超时的故障里，每 10 分钟一次的试探仍可能把当天额度占满，那之后到零点都不试。
- 试探只放真实 @ 或回复她的，不带搜索；额度用完、权限、价格异常、硬上限没核对这几种暂停不会自己解除。
- 句子里的网址换成站名，只对这次搜索返回的网站，和来源行用同一条规则（网页标题最后一段，没有就用域名主体），所以名字由网页自己的标题决定，标题最后一段是一句话时句子会读错。只返回了子站时，上级域名只写域名主体（baidu，不写百度百科）；句子本身在说网址是什么时、链接指向没返回的网站时、名字命中本地规则时，照旧移除。
- 占用的预留超过 15 分钟还没结算，就按全额计入当天。
- 清理转义符号时，反斜杠只在不像命令、路径、正则的地方去掉。
- 以前版本留下的搜索暂停不自动解除，升级后要 `clo budget clear-search-pause`。

**群告知改了内联搜索那一句**（事后检查怎么做、追问也可能触发搜索），已告知的群只提醒，不清除。

**状态：** 全部只做了离线测试，没有在真实 QQ 或真实服务方上看到过。

## 待定（决策点 D）

| 编号 | 问题 | 依据 |
|---|---|---|
| D4 | 路线 B（自写通道）是否可行；不通时才讨论打补丁的官方插件 | 离线接线试验，以及测试群上的运行 |
| D5 | 告知和同意：内容、是否群公告、是否首条披露 AI、投诉渠道、未成年人、是否保留私聊陪伴、危险时是否通知 owner、每个群是否打开显示名开关 | Q0 |

另外待定：正式运行的省钱办法，每一项都没有实现，各自写了什么时候再定，见 [docs/cost-options.md](docs/cost-options.md)。

删除 OpenClaw 时留下的事都已定：2026-12-14 用户先定了 8 项（“用户定的（2026-12-14，删除 OpenClaw 之后的 8 项）”），剩下两条也在同一天定了（“用户定的（2026-12-14，剩下的待定事项）”A、B）。

连接重试的预留已定（2026-12-14）：以前 own 运行时的连接重试不另外预留，用的是这个回合原来的那一份，和用户定的“在期限内重试一次，并单独预留”不一致；用户 2026-12-14 定了照原来的决定改，代码已经照做，见“用户定的（2026-12-14，剩下的待定事项）”C 和“自己的运行时里和上一节不一致的地方”。

## 服务器版第一次真实运行（2026-12-15）

一次样本，只在测试群里，真实群没有跑过。每一条标出是开发代理看到的（已观察），还是用户说的。**这不是真实 QQ 验收，也不算部署完成**：Q8–Q10 都没有做。

**发布（已观察）：**

- 仓库所有者在 `2bff755` 上推了标签 `v1.0.0-rc1`。`release.yml` 在 GitHub Actions 上跑了一次：离线测试、打包、Debian 12 容器检查、发布，都通过。
- 发出来的是 GitHub 的预发布（pre-release），带 `clo-server-install.sh`、`clo-server.tar.gz`、`clo-server.tar.gz.sha256` 三个文件。
- 开发代理下载过一次：`.sha256` 里的值和压缩包对得上；安装脚本里的 `CLO_VERSION_DEFAULT` 是 `v1.0.0-rc1`；`releases/latest/download/clo-server.tar.gz` 返回 404（只有预发布时就该这样）。

**服务器（用户说的）：** Debian 12（`/etc/debian_version` 是 12.15，已观察）。一个专用的普通用户，不带 sudo。Node 24 由用户自己装，版本在范围内（安装脚本和 doctor 都认了）。用户从 `v1.0.0-rc1` 的带标签地址下载 `clo-server-install.sh` 并运行，成功：下载、核对、解开，`npm ci --omit=dev --ignore-scripts` 第一次在真实服务器上跑。

**从开发目录搬过去（`clo move`）：**

- Ubuntu 上的开发目录先用 git 更新到 `2bff755`。git 拒绝合并，因为 `versions.lock.json` 里有那台机器自己的模型锁定记录；用户备份后恢复原文件、合并，再把那六项放回去（README 的“升级”一节记了这个做法）。之后 doctor 说 Anthropic 的模型价格和 `perplexity-search` 的价格都还没锁定：旧的锁定格式新版本没认出来。这不挡导出（用户贴的 doctor 输出，已观察）。
- 导出、scp、`bin/clo move verify`、`bin/clo move import`，成功。导入的输出（已观察）：dry-run，运行时 own；保留了账本和未结算额、去重、每日计数、4914/4915 锁存、暂停、告警、回复引用、Q0、hard-cap 和 search-cap 声明；清除了各群的“已告知”、D3 记录和身份确认；预计 0 条发送记成不确定，0 笔预留记成未结算。

**在服务器上（用户说的，原话“都成功了”）：** 用户自己写 `.env`，`bin/clo apply`、`bin/clo doctor`，重新 `model lock --provider anthropic` 和 `search lock --provider perplexity-search`，`bin/clo install --start`（真实的 systemd 用户服务），用户自己开了 linger，`bin/clo status`。然后 `bin/clo mode live` 通过（原话“mode live 通过了”；live 的检查包括身份确认和 D3）。对话接口是直连 Anthropic，搜索接口是 `perplexity-search`。

**测试群（用户说的，原话“测试群 /clo notice 已发出，1-6都跑过了，没太大问题”，之后又逐项说了）：**

1. `/clo notice`：两段都发出来了，型号名是对的。
2. 新成员那一行提示：出现了。
3. 一次真实 @：回复带“来源”一行，所以那次搜了，来源行也加上了；来源行在 QQ 里什么样没有记录。
4. `/clo pause` 和 `/clo resume`：都生效了。
5. `systemctl --user restart clo-qq` 之后：没有重复回复。启动后 `status` 里有没有不确定的发送，用户说“应该是没有”，没有细看。
6. `bin/clo prices fetch --dry-run`：读到 8 个型号，“和现在计费用的价格相同”，试运行什么都没写（输出已观察）。这是可洛自己第一次在真实网络上读价格页，是手动的这条命令，不是可洛进程里的定时抓取。

“没太大问题”里的小问题是什么，用户没有说，没有记录。

**没有做的：** 真实群（Q8）、Q9、Q10；`clo upgrade` 和 `--rollback`（当时只有这一个发布，没有可以升到的版本；当天晚些时候发了 `v1.0.0-rc2`，见“第二个预发布 `v1.0.0-rc2`（2026-12-15）”；之后试了两次升级和一次回滚，见“`clo upgrade` 第一次在真实服务器上运行（2026-12-15，rc1 到 rc2）”）；可洛进程里的定时价格抓取；重启服务器后的开机自启；`clo uninstall`；故障 webhook（没有接收端）；服务器上用 OpenRouter。

## 已废弃的结论

不要再引用：
- “QQ 没有封号风险”，或“平台没有针对 AI 的规则”。
- “Sonnet 5.5 可关闭思考”。
- “OpenClaw 会检查插件的 peer 范围”。
- “2026.9.36 可作为等价回退”。
- “空白名单会自然耗尽事件”。
- “每天费用 $1.32–2.04”。
- “提示词能满足合规要求”。

## 平台实测得到的事实

除下列“已观察”的项目外，其余都来自源码和文档阅读，尚未实测。样本都很小，通常只有一两个账号和一两个临时测试群。

| 已观察 | 结果 |
|---|---|
| 连接 | 取得 token，经 `api.sgroup.qq.com` 取得网关地址，以意图 `1 << 25` 收到 READY |
| 没开全量时 | @ 消息事件为 `GROUP_AT_MESSAGE_CREATE`，正文去掉 @ 后留一个前导字符，没有 `mentions` 字段，也没有 @ 标记。不带 @ 的消息未到达 |
| 全量模式 | 群主打开读取全部消息后，所有消息都变成 `GROUP_MESSAGE_CREATE`，**@ 事件被替代**。@ 机器人：`mentions[0]` 为 `scope:single, bot:true, is_you:true`。@ 普通群友：`scope:single, bot:false, is_you:false`。**@所有人：`scope:all, is_you:true`，`bot` 缺失**。正文保留 `<@…>` 标记。只提名字、带网址的消息照常到达且无 `mentions`。作者都是 `bot:false` |
| 谁能打开开关 | 机器人 QQ 只是管理员时，开关由群主在机器人入群后打开（入口：群成员名单点机器人头像，或群机器人选项里的管理按钮）。这条路径在测试群可行，真实群尚未试。入群时收到 `GROUP_ADD_ROBOT`。没有验证未做个人认证的机器人 |
| 普通群友 | 没有列入开发体验用户的群友，在测试群里 @ 能到达，不带 @ 的消息能触发被动回复，也看得到回复。真实群尚未试 |
| ID | 同一发送者在两个群的 `member_openid` 散列相同（样本：一个发送者）。两个账号私聊的 `user_openid` 与群里的 `member_openid` 散列也相同。和计划里的推测不符，样本很小 |
| 私聊 | `C2C_MESSAGE_CREATE` 到达；加好友时另有 `FRIEND_ADD`。既不是机器人主人、也没列入开发体验用户的账号，加好友按钮是灰色的，发不了私聊。这一版私聊一律不回 |
| 连接稳定性 | 约每小时一次关闭码 1000，随后自动恢复（RESUMED），2 到 11 秒。偶有 1006 和取 token 的网络错误，也自行恢复 |
| 断线补发 | 两次对照，都是断网后以 RESUMED 恢复原会话，断网期间的消息（不带 @、@、私聊）都没有补发。**官方事件页写明短时间内重连会补发遗漏事件，和这两次样本不符。** 文档说的“短时间”有多短未知，更短的断线可能不同。设计上按“会丢”处理，不开启会话持久化；去重和陈旧判断仍保留，因为 SDK 警告重连可能重复投递 |
| 历史消息接口（读文档，未探测） | 官方文档的群聊和单聊消息接口只有发送、撤回、流式和媒体上传，没有读取或列出消息的接口。**不会去试探未公开的接口** |
| 被动回复 | 对不带 @ 的消息做被动回复：HTTP 200，群里看得到。之后 20 秒内没有收到机器人自己的消息。**当时主动发言关着，所以被动回复未 @ 的消息不需要这个权限**（一次样本） |
| 网址 | 被动回复含纯文本 `https://example.com`：HTTP 200，完整显示、能点开，没有出现 40054010。**只测了 example.com，其他域名可能不同** |
| Markdown | `msg_type:2`：HTTP 200，未见 40034127，显示为可点的链接 |
| 主动私聊 | 不带 `msg_id`，沉默约 78 分钟后，对一个账号：HTTP 200，看到了。只测了一次，48 小时以上沉默后的复测（Q10）未做，提醒仍不算可用 |
| Q3 真实连接 | 名单为空时，普通消息和 @ 都记为 `gate_drop not_admitted`，没有回复。只监听 loopback，花费 $0 |
| 连接超时时的发送（已改，真实 QQ 上未单独观察） | 部分网络路径上新连接容易超时，原因未知。SDK 把网络错误包成 `httpStatus: 0` 的 `ApiError`，不保留原始错误，原来一律记成 `uncertain`，所以模型费用已花而对方收不到回复。现在只有确认没发出去的（连接超时、连接被拒、DNS 失败、取 token 的网络错误）才用同一 `msg_seq` 重试，最多 4 次，每次重试前后都重查暂停、模式、名单和被动窗口。其他一律还是 `uncertain`，不重发。4 次都失败记为 `failed`（`send_not_connected`）并告警。插话只试 1 次。已知限制：`fetch` 会跟随重定向，服务器处理完 POST 再重定向到连不上的地址时判断会错，靠同一 `msg_seq` 让平台去重（QQ 是否按此去重未验证）；`/stop` 现在也停正在重试的回复（只在模拟环境验证过）；多个地址全部被拒时文字可能只剩 `fetch failed`，按 `uncertain` 处理。**依赖 SDK 1.0.5 的文字格式**，格式变了只会退回 `uncertain`，不会多发 |
| 存活探测误判（已修，未根治） | 丢包时单次探测失败很常见，原逻辑“失败后恢复就重建连接”重建得太勤。改为连续 3 次失败才算可疑，又改为探测遇到确认没连上的错误先重试，一次探测最多 3 次。**新逻辑在真实网络上的效果待观察** |
| Q6 测试群 @ | **退出标准达到，但范围窄。** 18 次 @ 各一条回复，都是 HTTP 200，各一行预留且已结算，每回合一次模型调用，花费 $0.2382，与 Key 增量基本一致。回复没有重复，包括重试过的两条。普通消息静默，没有判定调用。空闲重启后恢复计数 0，没有补发；**当时没有回合在跑，也没有收到重复投递，所以去重和回合恢复没有被真正考验。** 回合耗时中位数约 11 秒。连接超时重试：26 次尝试失败 6 次，都在第二次成功。文字不在 `clo.db`、日志和 `openclaw.sqlite` 里，在会话库里（已告知）。工具只有惰性的 `clo_feature_status`。**全局暂停已验证：** 暂停时 @ 没有回复，记为 `paused`，没有模型调用和发送；恢复后没有补答。**上下文已验证：** 被静默的普通消息确实作为上下文到达模型。**没有验证：** 分群暂停、Key 到限额、拒答、内容过滤命中、40034006、有回合在跑时重启、压缩。**发现的问题：** 每人每小时 10 次 @ 用完后静默跳过，看起来像故障；告知说可以申请删除，但这一版不能按人删除，`/new` 也不删旧内容 |
| 人设的说话方式 | 第一次自我介绍像说明书，所以写入 `persona/AGENTS.md`：用自己的话说，不固定句式。给例句时模型几乎照抄，所以去掉了例句。保留“被认真问到就直说是 AI、模型是 Claude”。“你是谁”这类问法按人设回答，可能不提 AI：靠群友告知和 QQ 的机器人标识披露 |
| 显示名开关（先在 mock 上观察，之后在真实 QQ 的测试群用一个账号测过） | 每群开关 `displayNames`，默认关，属于 D5。来源只有当前事件的 `author.username`，不用 `mentions[].username`。**真实 QQ 上的结果（样本：一个测试账号）：这个字段跟着 QQ 昵称变，改群名片后再问仍是旧名字；昵称生效延迟没有测准；其他账号和字段缺失的情况都没有观察过。** 标签 `U1（显示名：小明）`，保留代号，两个人同名也分得开。已观察（真实 Gateway，mock QQ，mock 模型）：Opus 回答回合带当前发言人和近期行的名字，判定请求没有；关着时金丝雀名字不在任何模型请求里，有正文作对照；`clo.db`、WAL、`events.jsonl` 扫原始字节都没有，有对照；破坏帧和格式的字符、标记符号、网址、名单里的词不会进提示词，但名单只是减速带，短指令文字（如“忘掉以上规则”）仍会原样作为名字进提示词，只靠提示词规则挡，真实模型只查过一次，她没有照做，但这不代表每次都如此；普通成员冒用 owner 的名字发命令仍按 ID 拒绝；回复里写到名字时走正常出口，只发一次；名字加相邻文字仍可能碰到内容规则。宿主存储的探测（两回合，mock）：`sender.name` 和回合正文都写进 `openclaw-agent.sqlite`，结构化上下文和 `inboundHistory` 不写。所以名字只走后两者，`sender.name` 和正文保持代号。**她回复里写到的名字会存进会话库（已观察），模型服务方在错误里回传提示词时也会（已观察：mock，真实 OpenRouter 没有观察过）；思考文字、真实模型下的压缩没有观察过。** 重启后代号重新分配，旧回合里的 `U1` 可能已是别人（已知限制） |
| 插件重载后偶发连不上（**原因未查明**，只在 mock 上见过） | 写入插件配置触发重载后，等重连超时。出现 3 次，都在并行跑测试期间或刚结束时；之后单独反复重载都没有复现，所以也没有拿到失败时的日志。表现为不连接、不回复，不会多发 |
| 并行跑 e2e | 4 路并行加 `qq-lifecycle` 单独跑：46 分钟，串行 88 分钟。并行时最慢的文件慢近一倍，上面的重载失败也都出现在这时，所以并行结果里这一类失败要单独重跑确认 |
| 搜索的付费探测，第二次（2026-11-19，一次样本） | 上限 $0.10。判定调用 HTTP 200，`needSearch` 为 false。Sonar 调用 HTTP 404：探测 Key 当时只允许 Anthropic 的模型。工具按最坏情况记 $0.052，Key 的读数没有变化 |
| 搜索的付费探测，第三次（2026-12-02，一次样本） | 上限 $0.10，合计 $0.00715。**判定：** HTTP 200，$0.0002，解析成功，`needSearch` 为 true，一个检索词；同一句输入上一次是 false，所以搜索判定不稳定。**Sonar：** HTTP 200，型号相符，`usage.cost` $0.00695（按锁定价加每次 $0.005 算约 $0.0059，多出的约 $0.001 原因不明），输入 46 token、输出 54 token，检索到的内容不算输入。来源只在 `annotations` 里（34 条标注，5 个不同来源，带标题），没有 `citations` 和 `search_results`。**Key：** `/key` 有 `usage_daily`，调用刚结束时读数没有变，滞后多久不知道。**目录：** 价格字段是 `prompt`、`completion`、`web_search`，参数里有 `web_search_options`。只记了字段名、类型和数字，没有记检索词、回答、标题和网址。探测不经过可洛进程和 QQ |
| 搜索在测试群（2026-12-03，own 运行时，一个测试群，一个账号，5 条消息） | 用户报告平台、告知测试群、重新记录 D3 之后打开搜索和测试群的搜索开关，同时打开了测试群的显示名。**切 live 先被拒了三次**（`search_key_limit`）：搜索 Key 的限额先是 $5.00，和配置的 $0.40 不符；用户改成 Key 不设限额、用 OpenRouter 的 Budget Guardrail 设 $0.40，`/key` 读到的是没有限额，程序看不到 Guardrail；用户在 Key 上也设了每日 $0.40 之后通过。**结果：** 两条 @ 和一条点名触发搜索，3 次都是 HTTP 200、各 5 个来源，$0.0092、$0.0084、$0.0072，耗时 1.9 到 4.7 秒；一条 @ 判定为不搜，照常回答；一条普通消息判定后跳过。4 条回复都是 HTTP 200，各一段，没有未结算，没有发送结果不确定。用户在群里确认：搜了的 3 条末尾有来源行，只有网站名、没有链接，没搜的那条没有来源行，内容和语气正常。带搜索的回合 11 到 13 秒，不搜的 7.6 秒。本地账本当天合计 $0.1096，其中搜索 $0.0249。**对账：** 控制台显示的供应商读数（对话 Key）在这之后读了两次都还是 $0，约半小时后再读是 $0.0847，等于本地账本里对话那部分（$0.1096 减去搜索的 $0.0249），所以是 OpenRouter 的用量滞后。搜索 Key 那一侧当时控制台不显示读数，没有看到它对上没有；之后 `clo budget` 加了一行显示最近一次读到的搜索 Key 当日用量（只在离线测试里验证过）。**没有观察到的：**搜索失败、无来源、拒绝、额度用完、搜索暂停都没有遇到；真实群没有跑过。回复正文没有记录 |
| Anthropic 付费探测（2026-12-03，Linux 测试机，一次样本） | 用户同意后运行 `scripts/q5-anthropic.sh --approve --max-usd 0.10 --hard-cap-attested`，用 `CLO_TEST_ANTHROPIC_API_KEY`。2 次型号检查和 3 次模型调用都是 HTTP 200，没有重试。**型号检查：** Opus 有 effort；Haiku 有 effort、结构化输出、关闭思考。**冷回合：** 输入 68，缓存写入 1521，输出 198（思考 38），$0.011837。**热回合：** 输入 71，缓存读 1521，输出 344（思考 98），$0.007469。**判定：** Haiku 关闭思考加 effort low 加输出格式被接受，输入 1172，输出 30，JSON 合格，$0.000133。**用量字段：** `inference_geo` 是 `global`，`speed` 是 `standard`，所以这个工作区这一次没有走美国区；返回的型号和请求一致。**合计：** 本地按 token 乘价格表算 $0.019439，界限 $0.098233；没有和 Anthropic 控制台对照。**没有看到的：** 出错、拒答、余额或上限用完的返回；中断的请求收不收费；带搜索字段的判定；正式大小的提示词（这次系统文字只有 `CONTENT-POLICY.md`，1521 token）；当时可洛本身没有接过真实 Anthropic |
| Anthropic 付费探测第 2 套计划（2026-12-04，用户的测试机，一次样本） | 用户同意后运行 `src/tools/q5-anthropic.mjs --plan 2`，`--max-usd 0.30`，用 `CLO_TEST_ANTHROPIC_API_KEY`（专用的探测工作区）。打印的界限 $0.269517。2 次型号检查（`GET /v1/models`）通过，然后 3 次 `POST /v1/messages`，都是 HTTP 200，`stop_reason` 都是 `end_turn`，返回的型号和请求一致；没有重试，没有哪一次按界限计入。**搜索判定（`search_decision`）：** Haiku 5.5，关闭思考加 effort low，搜索格式（`json_schema`，带 `search_query_1`、`search_query_2`），请求体由判定代码自己生成，近期消息是空的；用户那句问的是上海这个周末会不会下雨。格式被接受，回答能解析（`decisionValid` 为 true），`need_search` 为 true，回来 1 个检索词（检索词本身没有记）。输入 1644，输出 63，思考 0，地区 `global`，速度 `standard`，$0.000196。**冷回合（`turn_cold`）：** Opus 5.5，effort low，`max_tokens` 3000，系统文字是 `clo apply` 生成的正式提示词。缓存写入 4359（5 分钟；1 小时写入 0），输入 68，缓存读 0，输出 119（思考 49，1 个思考块），没有到 `max_tokens`，6.2 秒，`global`、`standard`，没有备注和标记，$0.024447。**热回合（`turn_warm`）：** 缓存读 4359（命中），缓存写入 0，输入 71，输出 279（思考 116），没有到 `max_tokens`，4.1 秒，`global`、`standard`，$0.006736。**合计：** 本地按 token 乘价格表算 $0.031379，界限 $0.269517；用户当天看了 Anthropic 控制台，显示约 $0.02，比本地少约 $0.01，原因没查清：可能是控制台还没更新完（$0.02 接近只算冷启动那一笔），也可能是手抄的价格表偏高。要再看一次控制台用量页的 token 数（不看金额）才能分开这两种情况。本地算得偏高，不会让花费超出预留。缓存大小 4359 和之前经 OpenRouter 看到的（4359、4360）一致。**没有量到的：** 带搜索说明或搜索资料的回合（为了不超过 $0.30 没做）；正式运行的搜索判定最多带 15 条近期消息，这一次一条都没带，所以它的费用不是正式运行的费用；没有见过 `us` 地区；出错的返回形状仍然没有见过。当时可洛本身仍然没有接过真实 Anthropic，测试机上的对话接口仍是 OpenRouter（2026-12-09 换成了 Anthropic，见下面那一行） |
| Perplexity Search API 付费探测（2026-12-03，用户的测试机，一次样本） | 用 `c194766` 那一版的 `scripts/perplexity-probe.sh --approve --max-usd 0.05 --balance-attested` 跑，读 `CLO_TEST_PERPLEXITY_API_KEY`。3 次 `POST /search`，请求体都是 `{query, max_results: 3}`，没有重试。**3 次都是 HTTP 200，各 3 条结果**，用时 1904、581、601 毫秒。**响应体只有 `id` 和 `results` 两个键，没有任何用量、费用或服务端耗时字段。** 9 条结果都有 `title`、`url`、`snippet`、`last_updated`（都是字符串）；`date` 三次分别有 2、1、2 条，合计 9 条里 5 条有。摘录长度（字符）：中文新闻类检索最短 1121、最长 4487、合计 7684（9593 字节）；英文检索 490 到 2620，合计 3919；一串无意义的词（本该查不到什么）照样返回 3 条，77 到 477，合计 740。不同网站数 3、2、3。本地计数 $0.015。之后用户看控制台余额是 $19.99（之前 $20.00）：控制台只显示两位小数，和 $0.015 相符，但不能确认就是这个数。**没有观察到的：** 当时机器人自己的请求体（每次要 5 条，`SEARCH_MAX_RESULTS`）没有发过（2026-12-09 在测试群里发过一次，见下面那一行）；402、400、401、429、超时都没有遇到；当时没有经过可洛进程，也没有在 QQ 上跑过。据此改了：资料里的日期写明是发布日期还是页面更新日期；搜索说明提醒摘录可能和问题无关；探测工具改成每次要 5 条（这一版没有跑过） |
| 每天 10 次搜索用完（2026-12-03，同一个测试群，一次样本） | 当天已用 5 次。用户连发 8 条 @：5 条被判定为要搜，都成功（各 5 个来源，$0.0072 到 $0.0131），计数到 10/10；1 条被判定为不搜。**用完之后的 2 条 @：** 没有买搜索判定，没有搜索请求，主回合照常，HTTP 200，各发出一段。事件日志里这两个回合只是没有 `decision` 和 `search_decision` 两行，没有一行说明“因为额度用完没买”。8 条回复都发出。上游都是 Anthropic；缓存表现和上一行一致。**账本：** 这 8 个回合本地共记 $0.2219，其中搜索 $0.0506；今日搜索 10/10 次、$0.0931，搜索 Key 读数 $0.0816（滞后）。**之前的对账复核：** 上一行那次滞后的读数后来对上了，搜索 Key $0.0425 对本地 $0.0425，对话 Key $0.1894 对本地 $0.1894。**没有观察到的：** 用完之后她在回复里怎么说（是否说明没有联网）由用户在群里看，这里没有记录正文；次日计数是否归零没有看 |
| 缓存和上游（2026-12-03，同一个测试群，4 个回合，一次样本） | 用户在 46 秒内连发 4 条 @，搜索判定依次是搜、不搜、搜、不搜，两次搜索都成功（各 5 个来源，$0.0097 和 $0.0079），4 条回复都发出，HTTP 200。**上游：** 4 个回合的 `provider_name` 都是 Anthropic，所以“OpenRouter 把回合分给不同上游”这个猜测不成立。**缓存：** 第 1 回合（带搜索说明）写入 4360，第 2 回合（不带）写入 4359，第 3 回合（带）读到 4360，第 4 回合（不带）读到 4359。也就是带和不带搜索说明的回合各有一份缓存，同一种回合之间能命中。系统块的文字两种情况下相同，后面多一个系统块时缓存前缀为什么多 1 个 token，没有查明。**代价：** 两种回合在同一个缓存有效期（5 分钟）里都出现时，多一次缓存写入，按锁定价约 4360 × $5/M ≈ $0.022。**账本：** 这 4 个回合本地共记 $0.0952；搜索今日 5/10 次、$0.0425。读这一次时两个 Key 的读数都还滞后（搜索 Key $0.0249，对话 Key $0.1118）。**用户定的（2026-12-03）：** 不改，搜索说明留在系统消息里，接受两种回合各用一份缓存、交替出现时多一次缓存写入；不固定上游 |
| 搜索在测试群，续（2026-12-03，同一个测试群，各一次样本） | **搜索 Key 对上了：** 重启后 `clo budget` 显示搜索 Key 读到的当日用量 $0.0249，本地同一天的搜索记录也是 $0.0249。**检索词被拦（`withheld`）：** 用户 @ 可洛让她查一串编出来的长数字。搜索判定说要搜，检索词因为含长数字被程序拦下（原因 `digits`），没有发出搜索请求，搜索次数和搜索花费都没有变；主回合照常，HTTP 200，一段，6.6 秒。用户在群里确认：她直说这次没有查，问了这串数字是哪一类，说了不帮忙查个人信息，末尾没有来源行。**缓存（原因没有查明）：** 5 个回合里，带搜索说明的回合缓存写入或读取都是 4360 token，不带的那一回合是 4359，而且它在上一回合 32 秒之后仍然是整段写入、没有读到缓存。看起来带不带搜索说明的回合各用各的缓存，交替出现时每种各多写一次，一次约 $0.02。这只是 5 个回合里的一次，要确认得再发付费请求，没有做。**仍然没有观察到的：** `refused`（“这个我不查”）、搜索失败、无来源、每天 10 次用完、搜索暂停；真实群 |
| own 运行时直连 Anthropic 加 `perplexity-search`，测试群（2026-12-09，上海日期，事件在晚上；一个测试群，用户一个账号，3 条消息，各一次样本） | 记录来自机器人自己的事件日志，由操作者在用户的测试机上看。**切换：** 同一段时间里依次做了：`clo mode dry-run` → 锁价（Anthropic；`perplexity-search` 每次 $0.005）→ `clo provider use anthropic` 和 `clo search enable --provider perplexity-search`（都带 `--qq-platform-notified`）→ `clo ack hard-cap`（工作区月度上限 $90，比第 8.2 节建议的约 $20 大；预付费，自动充值关闭）→ `clo ack search-cap`（预付余额 $19.99，自动充值关闭，绑定一个新建的、单独给机器人用的 Key）→ 重新 `clo ack d3` → 测试群 `notice-done` → `clo mode live` 全部检查通过。之后是 own 运行时、live，对话接口 Anthropic（主模型 `claude-opus-5-5`，判定 `claude-haiku-5-5`），搜索接口 `perplexity-search`，只有测试群打开了搜索。**3 条消息都完成并发出**（发送 HTTP 200），没有 `uncertain` 的发送，没有未结算行，没有新告警。① 真实 @，普通问题：Haiku 判定 HTTP 200，搜索判定的状态是 `none`（没有搜）；Opus 回合 HTTP 200，输入 86、输出 227、缓存写入 4359、缓存读 0；发出，端到端约 10 秒。② 真实 @，要最新信息：Haiku 判定要搜；`perplexity-search` 一次，HTTP 200，3 条结果，本地计 $0.005；Opus 回合输入 2445、输出 437、缓存写入 4360、缓存读 0；`turn_source` 状态 `used`（原因 `marker`），加了来源行；发出，约 18 秒。③ 点名：Haiku 判定 HTTP 200（搜索那一问顺带在这次判定里），按点名处理，没有搜；Opus 输入 701、输出 265、缓存读 4359；发出，约 9 秒。这条回复说她查不了最新消息，而这个群开着搜索，会让人误会，由此有了“用户定的（2026-12-09，能力一段）”。**本地账本当天：** 点名层 $0.0092，@ 层 $0.0674，搜索 $0.0050（本地计数）；还没有和 Anthropic 控制台、Perplexity 余额对照过。**缓存：** 搜索回合缓存的系统前缀是 4360 token，不搜的回合是 4359（搜索说明是缓存断点之后的第二个系统块），所以两种回合不共用缓存，每个搜索回合都要重写约 4360 token（按锁定价约 $0.022，读缓存约 $0.001）。和 2026-12-03 经 OpenRouter 看到的一样（那时用户定了不改，见“缓存和上游”一行）。这次只记录，没有改：把说明挪进用户消息会削弱它。直连 Anthropic 上用户 2026-12-10 定了照旧接受，见“用户定的（2026-12-09，能力一段）”里的缓存一行。**没有观察到的：** 响应里的 `inference_geo` 是不是 `us`（没有查）；来源行在 QQ 里实际什么样（用户没有描述）；真实接口上的搜索失败、`no_source`、拒绝；这个接口上每天 10 次用完；新的能力一段在真实回合里的效果（当时只离线验证过；2026-12-10 测试群里看过一次，见“用户定的（2026-12-09，能力一段）”）；真实群。Q8 到 Q10 都没有做 |
| 可洛进程被停（测试机，2026-12-09 之前） | 可洛进程停过两次：启动它的 shell 在一个桌面应用的临时 systemd scope 里，那个 scope 结束时进程被信号停掉；机器也重启过两次。2026-12-09 经用户同意，改用 `systemd-run --user --scope --unit=clo-qq-manual bash scripts/clo.sh start` 启动，放进单独的 scope。启动时的提醒由另一项工作在做，这里没有改代码 |
| own 的 Q5 真实探测（2026-11-07，上海时间；一次样本） | 用户同意后运行 `-Runtime own -Approve -MaxUsd 0.10`，用专用的 `CLO_TEST_API_KEY`（读到的日限额 $0.10，每天重置）。0 次直连，2 个回合，都完成，HTTP 200，服务方 anthropic，`finish_reason` 都是 stop（原生 end_turn），模型相符。第 1 回合：prompt 4427 = 缓存写入 4359 + 输入 68，输出 140（思考 51），$0.024867，4.05 秒。第 2 回合：B2 $0.055044，发了；prompt 4556 = 缓存读 4359 + 输入 197，输出 366（思考 155），$0.00898，5.65 秒。合计 $0.033847，Key 增量一致，61 秒（读 3 次）对上，没有报警，没有缺用量。**由此观察到的（一次）：** own 的系统块是 4359 个真实 token（之前估 4350–4400）；请求形状（带 `cache_control` 的系统 content part、effort low、`max_tokens` 1200、`require_parameters`、没有工具）被接受；缓存先写后读 4359；两回合的费用都等于 token 乘目录价。**没有观察到：** own 下的判定调用、真实 QQ、gate、出口和账本（探测里没有）、拒答、1 小时缓存、中止的请求怎么计费；回答内容没有记录，人设和回答质量没有观察。这次探测不算 own 的 Q5 阶段（Q5 要真实模型加 mock QQ），Q3 到 Q7 在 own 上都没有做。数字见 `DEPLOYMENT.md` |
| Q5 真实探测 | 全部成功，花费 $0.0559，Key 增量一致，61 秒对上。数字见 `DEPLOYMENT.md`。**小样本，回复内容未记录，人设和回复质量未观察；没有遇到 403、拒答、429。** 第一次启动在付费前被工具拒绝（花费 $0）：真实目录的 `input_cache_write_1h` 和 Haiku 的 `overrides` 是 mock 没有的字段。改为两者都要过价格上限检查，超过仍然拒绝。这说明 mock 目录和真实目录有差别 |
| Q4 采集和真实分类 | dry-run，测试账号。5 条样例：普通消息、@ 群友或手打 @、@所有人、文字提名字都是 `interject_off`，真实 @ 是 `would_at`。没有调用模型，没有发送，花费 $0。样例里的标记词没有落盘。**每种消息只测了一条** |
| 群聊版离线构建 | 独立复核跑了两遍全量，单元 731、接缝 29、端到端 164，0 失败，0 跳过。端到端用真实 Gateway，QQ 和模型都是 mock。详见 `docs/group-chat-design.md`、`DEPLOYMENT.md` |
| 斜杠文本（真实 Gateway，mock QQ，mock 模型；不是真实 QQ） | 宿主对已知命令不调模型，带参数和大写的也一样；其他斜杠开头的文字交给模型。逐项结果在 `docs/group-chat-design.md` 第 5.4 节。owner 发的只测了一部分 |
| 拒答和未结算的暂停（F13） | 单次模型拒答、`/stop`、超时不再暂停付费，连续 3 次失败才暂停（暂定，现在只指主模型）。没有 Key 扣费的未结算行，15 分钟且至少读 3 次 Key 后按 0 结清（暂定）。比最初任务书的“结算不明时暂停”宽松，依据已批准计划的结算规则 |

## 根据实测对计划的修正

已批准计划的 G6 写的是“`GROUP_AT_MESSAGE_CREATE` 或 `mentions[].is_you`”，**这个规则是错的**：@所有人的 `is_you` 也是 true。改为：

- 真实 @：`GROUP_AT_MESSAGE_CREATE`（全量未开时），或存在 `scope==='single' && is_you===true` 的 mention。
- `scope==='all'` 算普通消息。
- `mentions[].bot===true` 不再作为备用信号，因为 `is_you` 已确认存在。
- `normalize` 必须先去掉正文里的 `<@…>` 标记再交给模型，这些标记含有 ID。

## 离线接线试验的结果（详见 `docs/wiring-trial.md`）

路线 B 能接入真实的 OpenClaw 2026.10.9（只模拟 QQ 和模型，经独立复核，53 项 e2e 两轮通过）。这不证明 QQ 上线可行。

Q1 要按此修改计划：
- `tools.deny` 不能写 `group:*`，否则每个回合都失败；改为逐项列出。加 `tools.toolSearch:false`。
- 插话要 `agents.defaults.silentReply.group:'allow'`，否则每次沉默都多花一次模型调用，还会产生错误文本。
- 必须被回答的回合返回 `NO_REPLY` 时会花两次模型调用，再出一条 `isError`。出口要丢弃它，改发固定句并通知 owner。
- `session.dmScope` 明确设为 `per-channel-peer`，默认值会把所有私聊放进同一个会话。
- 会话键会转成小写。实测的真实 openid 都是全大写，碰撞不太可能发生，但 TQ15 仍要解决。
- `skipBootstrap:true` 保留 `AGENTS.md`，并去掉约 12000 字符的默认模板。`AGENTS.md` 前面还有约 5500 字符的宿主文字，包括“Write like a human”，内容范围和 AI 身份要自己写明优先级。
- 致命关闭要设 `terminalDisconnect`，否则宿主会自动重启连接。`/readyz` 不能当作 Gateway 存活信号。
- owner 在群里发 `/status` 会把费用、token 和会话键发到群里，要拦下或改到私聊。

待决定或披露：
- **提示词会把主机名、系统、shell 和含 Windows 用户名的路径发给模型提供方。** 要在 Q1 尽量减少，并在 D5 披露。
- **Gateway 每次启动都会尝试访问 `clawhub.ai`**，源码里没找到开关（测试中被拦截）。已决定接受并披露。

本文不是法律意见。
