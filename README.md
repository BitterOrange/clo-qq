# 可洛（Clo）：本机运行的 QQ 官方机器人

可洛是跑在你自己电脑上的 QQ 官方机器人，用项目自己的一个 Node 进程连 QQ 官方接口，模型用 OpenRouter 上的 Claude（也可以直连 Anthropic）。她的人设是一位冷静、理性、外表清冷而内心温和的神权贵族千金。这是虚构的角色背景，被认真问到时她会直说自己是 AI。

**现在能做：** 在 QQ 群里回应真实 @、回复她的消息、点名（叫她的名字）、追问（试过三句），以及偶尔插话。后三样每个群单独打开，默认关。

**还没有做：** 私聊陪伴、提醒、长期记忆，都没有实现。私聊只收到一句固定的“暂未支持私聊”（你 2026-12-24 定的，每人 60 分钟内最多 1 句，全部私聊每个钟点最多 10 句，不调模型，不读私聊的内容，所以私聊里的命令不生效、危险信号也不判断；你说 rc8 上试过，`clo status` 有最近一小时发了几句）。联网搜索只在一个测试群里试过一次；第二个搜索接口 `perplexity-search`（直连 Perplexity 的 Search API）你 2026-12-05 定了可以 live，2026-12-09 机器人在测试群里用它跑过一次（一次样本，三条消息），真实群没有跑过；它的探测工具跑过一次（2026-12-03，一次样本，见下面“联网搜索”）。语音、视频和文件不下载、不转写，图片默认也不读，每群可以打开“看图”（在测试群里试过，见下面“看图”）；她只发文字。

## 现状

**主要在一个测试群里试；2026-12-17 起也加进了一个真实的群，那里的回复还没有记录，真实 QQ 验收没有完成。** 这一版的运行时在真实 QQ 上只在用户的 Ubuntu 机器上的一个测试群里走过 Q3、Q4、Q6、Q7（2026-11-17，每种情况只看了一两条消息；Q3 只看了连接和 READY，名单为空时的丢弃没有在这个运行时上看过），后来又在那里试过搜索和直连 Anthropic；它的 Q5 阶段没有做。**在 Windows 上它从来没有连过真实 QQ。** 更早在 Windows 上跑过的 Q3、Q4、一轮 Q5 付费探测、Q6（18 次 @、全局暂停）、Q7 的点名和插话，都是在已经删除的 OpenClaw 运行时上观察到的，不算这一版的验证。拒答、内容过滤命中、Key 到限额等情况在哪个运行时上都还没有。真实群验收（Q8、Q9、Q10）没有做。

阶段编号、哪些在真实环境验证过、哪些只在模拟环境验证过，见 [DEPLOYMENT.md](DEPLOYMENT.md)。

**分支：** 写这一段时（2026-12-15），这份代码在工作分支 `claude/elegant-ptolemy-hofhze` 上，还没有合并。远端的 [`master`](https://github.com/BitterOrange/clo-qq/tree/master) 和 `native-runtime` 停在 2026-11-07，都是更早的版本，`master` 只有 OpenClaw 路线。

**OpenClaw 已经删除。** 以前的版本把可洛跑在 OpenClaw Gateway 里。用户 2026-12-12 定了删掉它，现在只有项目自己的运行时（以前的文档里叫 own 运行时）：`clo start` 启动 `src/bot/main.mjs` 一个进程，不监听端口。最后一个带 OpenClaw 的提交标为 `openclaw-last`，要看以前的代码就到那个标签。`config.json` 里的 `runtime` 可以不写，写 `"own"` 也行，写 `"openclaw"` 会被拒绝，按提示改掉再 `clo apply`。以前跑过 OpenClaw 的目录里还留着它的数据，见“数据和隐私”。这个运行时是怎么做的，见 [docs/own-runtime.md](docs/own-runtime.md)。

**服务器版（旧布局和新布局各在测试群里跑过一次）：** 用户定了要在 Linux 服务器（Debian 12，systemd 用户服务，系统的 Node 24）上长期运行。2026-12-15 它在用户的一台 Debian 12 服务器上跑过一次（一次样本）：从发布安装、从开发目录 `clo move` 过去、装成用户服务、在测试群里 live，**真实群没有跑过**；同一天在那台服务器上用 `bin/clo upgrade` 从 `v1.0.0-rc1` 升到 `v1.0.0-rc2`、回滚到 rc1、又升回 rc2（两个版本的程序代码相同），现在那里运行的是 rc2。**那些都是旧布局**：一个版本一个 `clo-server-<版本>/` 目录，配置和状态也在里面。那一轮之后你定了换布局（2026-12-15）：程序、配置、状态分开放在 `~/.local/share/clo-qq`、`~/.config/clo-qq`、`~/.local/state/clo-qq`，一个 `current` 链接指向在用的版本，`clo upgrade` 改成切这个链接。**新布局的第一个发布是预发布 `v1.0.0-rc3`（2026-12-16）；新布局在真实服务器上装过一次（2026-12-17，一次样本，只在测试群里）：用 `v1.0.0-rc3` 的安装脚本安装、`clo move` 导入、装成用户服务、live、连上 QQ，`clo doctor` 全部通过（文件核对两项也通过）；新布局下的 `clo upgrade` 在真实服务器上跑过两次（2026-12-17，`v1.0.0-rc3` 升到 `v1.0.0-rc4`，再升到 `v1.0.0`，各一次样本），`--rollback` 和 `clo uninstall` 还没有在真实服务器上跑过。** 用户 2026-12-11 说考虑把服务器版发布到 GitHub Release（由 GitHub Actions 构建），按这句话做了发布流程和安装脚本；仓库所有者 2026-12-15 推了 `v1.0.0-rc1` 和 `v1.0.0-rc2`（都是旧布局），2026-12-16 推了 `v1.0.0-rc3`（第一个新布局的发布），2026-12-17 推了 `v1.0.0-rc4`（新布局，加了配对码加群），同一天推了第一个正式发布 `v1.0.0`（程序和 rc4 相同），**现在有四个预发布和一个正式发布**，发布流程在 GitHub 上跑通过五次（`v1.0.0` 那次有一片测试因为测试本身的时序竞争失败，重跑后通过）。正式发布不等于验收：真实群验收（Q8 到 Q10）没有做完。经过和没做的见 `DECISIONS.md` 的“服务器版第一次真实运行（2026-12-15）”和下面“在 Linux 服务器上运行”。

**模型接口：** 模型调用可以走 OpenRouter（默认），也可以用 `clo provider use` 换成直连 Anthropic API。直连 Anthropic 这条路先在离线测试（mock QQ、mock Anthropic）里跑过，**可洛本身在测试群里接过一次真实 Anthropic（2026-12-09，一次样本，三条消息，见 `DECISIONS.md`），真实群没有跑过**；Anthropic 的付费探测跑通过一次（2026-12-03，一次样本，见 `DEPLOYMENT.md`）。怎么配、怎么换、钱怎么管，见下面“模型接口”。

**联网搜索：** 代码写完了，**只在一个测试群里试过一次（2026-12-03：4 条消息里 3 次搜索，都成功，来源行正常），真实群没有跑过**，其余是离线测试（mock QQ、mock 模型、mock 搜索）。付费探测跑通过一次（2026-12-02，一次样本，探测工具直接发请求，不经过可洛进程、QQ 和账本）。用户 2026-12-02 同意后，搜索打开时 `clo mode live` 不再一律拒绝，照常逐项检查。见下面“联网搜索”。

## 你需要准备什么

- **Windows x64 和 PowerShell 7。** `setup.ps1` 用到了 Windows PowerShell 5.1 没有的参数。项目自带私有 Node，不用系统 Node，也不改 PATH。**这一版的运行时在 Windows 上只跑过离线测试，从来没有连过真实 QQ**；真实 QQ 的记录都在 Linux（Ubuntu）上。
- **内存。** 可洛进程在离线测试（Windows，mock QQ，mock 模型，一次样本）里约 75–85 MB 工作集，见 [docs/own-runtime.md](docs/own-runtime.md) 的“内存”。Linux 上、真实 QQ 和真实模型下都没有量过。以前 OpenClaw Gateway 要 1–2 GB，那个要求随它删除了。
- **你自己注册的 QQ 机器人。** 到 [q.qq.com](https://q.qq.com) 用单独的 QQ 号创建，这个项目不提供账号。个人认证、模型信息这些由平台要求，如实填写。注册后拿到 AppID 和 AppSecret。IP 白名单留空。换号不保证隔离风险。
- **一个你能管理的小测试群。** 不要先用真实的群。群主要愿意打开下面说的权限。
- **一个 OpenRouter Key，带每日限额。** 给这个项目单独建一个 Key，在 OpenRouter 上设每日限额（`limit_reset` 为 daily）。没有每日限额不能进入 live。
- **（可选）一个 Anthropic Key。** 放在专用的、非默认的工作区里，工作区设一个月度花费上限：你最多能接受的月花费，不低于 `budget.monthlyUsd`（模板 $90），低了会月中突然全停，账户用预付费额度并关闭自动充值。Anthropic 没有按 Key 的每日限额，程序也读不到这些设置，进 live 前要你用 `clo ack hard-cap` 声明，见“模型接口”。

**默认的接口是 OpenRouter，下面这几样目前只适用于 OpenRouter。** 代码依赖它们：

| 依赖 | 用途 |
|---|---|
| 费用上报（`usage.cost`） | 本地账本按它结算每个回合 |
| Key 接口（`/key`）和账户侧限额 | 读限额和用量，和本地账本对账。硬上限也靠它 |
| 模型目录 | 解析并锁定型号，读价格 |
| 错误形状 | 分辨 Key 到限额、余额不足、其他失败 |

其他 OpenAI 兼容接口未来可能加入，但现在不能用：live 拒绝任何地址覆盖。通用接口没有账户侧限额，也没法对账，只剩本地估算管钱，所以这会是一个独立的功能，不是改个地址的事。模型也只接受目录里 `anthropic/` 开头的具体型号。

另外可以直连 Anthropic。那里上面这四样都没有：费用按手抄的价格表在本地算，没有 Key 接口，也不对账，硬上限是你声明的工作区月度上限。见“模型接口”。

## 构建和运行

不需要扫码，也不需要手动登录：机器人用 AppID 和 AppSecret 认证。但只有这两个值还不够，下面的步骤都要做。

### 1. 安装

只需要做一次，可重复执行。要能访问 nodejs.org 和 npm 源。

```powershell
cd <项目目录>
.\scripts\setup.ps1
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
if (-not (Test-Path config.json)) { Copy-Item config.example.json config.json }
```

已有的 `.env` 和 `config.json` 不要覆盖。直接 `Copy-Item` 会清掉里面的真实密钥和配置，而且不会提示。

`setup.ps1` 下载私有 Node 并核对校验值，再按 `package-lock.json` 安装 QQ SDK，核对版本和完整性。只有要跑离线测试时才加 `-Tests`（多装测试用的 acorn）。以前对项目路径长度的要求是 OpenClaw 的，随它删除了。

**在 Windows 上验证到哪一步：** 安装、启动、停止的 PowerShell 脚本只有离线测试（GitHub Actions 的 Windows 任务）；删除 OpenClaw 之后的这份代码在 Windows 上的测试结果，开发环境还没有看到。这一版的运行时在 Windows 上没有连过真实 QQ，下面的步骤在 Windows 上没有完整走过一遍（以前在 Windows 上走过的是 OpenClaw 路线）。

#### 在 Linux（Ubuntu x64）上安装

用自己的普通用户运行，不要用 root，也不要加 sudo。脚本只往项目目录下的 `.runtime/` 和 `node_modules/` 写东西，不改系统的 Node、PATH 和 shell 配置文件。要能访问 nodejs.org 和 npm 源，还要有 bash、curl、tar、xz、sha256sum（Ubuntu 默认都有）。不需要 Python。

```bash
cd <项目目录>
bash scripts/setup.sh
```

`.env` 或 `config.json` 不存在时，`setup.sh` 从 `.env.example`、`config.example.json` 复制一份，只有自己能读写（0600），然后自己填写。已有的不覆盖，权限也不改；以前自己复制的，用 `chmod 600 .env config.json` 收紧（git 只记可执行位，模板本身带不了 0600，所以由脚本复制时设）。`.env` 必须只有自己能读写：组或其他用户能访问它时，`start` 的 doctor 报 `secret_modes` 失败，不启动。`clo.db` 和以前的版本留下的 `.runtime/clo/gateway.token` 同样算在这一项里，但它们是项目建的，项目自己建成 0600，`clo apply` 和 `clo start` 也会把旧版本留下的收紧。`config.json` 不是密钥，组或其他用户能读时 doctor 只提醒（`file_modes`）。在 Linux 上，项目在 `.runtime/` 下建的文件夹是 0700，写的状态文件、日志、`clo.db`、Q0 的盐和采集文件、Q0b 和 Q5 的结果文件是 0600，和 umask 无关，旧版本留下的更宽的结果文件在下一次写入前收紧。Windows 上不改任何权限。这些只在离线测试里验证过。

以前的 OpenClaw 运行时在 `.runtime/temp` 下（路径太长时在 `/tmp`）留下 `oc-br-*` 套接字目录，在 `/tmp/openclaw` 留下临时文件；这一版不再建它们，旧的也不清理，见“数据和隐私”。

`setup.sh` 先按 `versions.lock.json` 里的 `nodeLinuxX64` 下载私有 Node，核对 SHA-256；对不上就删掉下载的文件并停下，什么都不装。之后用 `npm ci` 按锁文件安装 QQ SDK，再核对版本和完整性。`--tests` 另外装离线测试用的 acorn（`tests/tooling/`）。重复运行是安全的：私有 Node 已经是锁定版本时不再下载。

之后的命令把 `.\scripts\clo.ps1` 换成 `bash scripts/clo.sh`，其他不变，例如 `bash scripts/clo.sh apply`、`bash scripts/clo.sh start`、`bash scripts/clo.sh status`、`bash scripts/clo.sh stop`。`start.sh`、`stop.sh`、`status.sh`、`doctor.sh` 和对应的 `.ps1` 一样，是更短的写法。`clo.sh start` 在可洛进程起来后就返回，它在后台继续运行，输出写进日志。Q0 和 Q5 的探测脚本没有 Linux 版本。包装脚本可以经由链接到项目文件夹（或 `scripts/` 文件夹）的符号链接运行；从别的文件夹链接到脚本文件本身（比如 `~/bin/clo` 指向 `scripts/clo.sh`）不支持，脚本会报错退出，什么都不运行，这时改用链接文件夹或 shell 别名。`clo.sh` 运行前清掉代理变量、`NODE_USE_ENV_PROXY` 和 `NODE_OPTIONS`。不经它、直接用私有 Node 运行 `src/cli/clo.mjs` 时，如果启动时带了 `NODE_USE_ENV_PROXY`（或 `--use-env-proxy`，命令行或 `NODE_OPTIONS` 里；带引号、带 `=值`、写成下划线的都算，只写了 `--no-use-env-proxy` 不算），Node 会让控制台的请求走代理，启动后改不掉，所以控制台拒绝联网：`clo mode live` 一开始就拒绝，`clo model refresh` 等联网的命令报错。只设了 `HTTP_PROXY` 这类变量时，控制台的请求不走代理（Node 不认），`clo start` 和 `clo mode live` 会显示一行提醒。

**Linux 上验证到哪一步：** 安装脚本和包装脚本先只用离线测试验证过（假的 Node 压缩包、假的 node、mock QQ、mock 模型）。2026-11-17 在用户的 Ubuntu 26.04 上以普通用户真的跑过一次安装脚本（那时还带 `--runtime`，也装了 OpenClaw），并在测试群里用这一版的运行时走过 Q3、Q4、Q6、Q7（OpenClaw 那时也走过 Q3、Q4，见 `DECISIONS.md`）；删除 OpenClaw 之后的安装脚本没有在真实机器上跑过。真实群验收没有做，Linux 部署也还不算支持。

#### 在 Linux 服务器上运行（服务器版；新布局在测试群里跑过一次）

**这一节写的是新布局。新布局在真实服务器上装过一次（2026-12-17，一次样本，只在测试群里）：用 `v1.0.0-rc3` 的安装脚本安装、`clo move` 导入、装成用户服务、live、连上 QQ，`clo doctor` 全部通过（文件核对两项也通过）；新布局下的 `clo upgrade` 在真实服务器上跑过两次（2026-12-17，`v1.0.0-rc3` 升到 `v1.0.0-rc4`，再升到 `v1.0.0`，各一次样本），`--rollback` 和 `clo uninstall` 还没有在真实服务器上跑过，见 `DECISIONS.md` 的“新布局第一次在真实服务器上运行（2026-12-17，`v1.0.0-rc3`）”。** 新布局是：程序、配置、状态分开放在家目录下三个固定的位置，一个 `current` 链接指向在用的版本，升级和回滚是切这个链接（你 2026-12-15 定的，见 `DECISIONS.md` 的“用户定的（2026-12-15，服务器版的新布局）”）。安装脚本的安装步骤另外在 CI 的 Debian 12 容器里跑过（没有 systemd 服务，没有连 QQ）。**新布局的第一个发布是预发布 `v1.0.0-rc3`（2026-12-16），在用户的服务器上装过一次（2026-12-17）。** 发布页上更早的两个预发布 `v1.0.0-rc1`、`v1.0.0-rc2` 都是旧布局。

**旧布局在真实服务器上跑过一次（2026-12-15，一次样本，只在测试群里）。** 旧布局是把一个版本解在一个 `clo-server-<版本>/` 目录里，`.env`、`config.json` 和 `.runtime/` 都在那个目录里。那一次用户从 `v1.0.0-rc1` 安装、`clo move` 导入、`bin/clo install --start` 装成用户服务、开了 linger、`bin/clo mode live`，在测试群里发了 `/clo notice`、试了新成员那一行、一次真实 @、暂停和恢复、重启和价格抓取的试运行，用户说“没太大问题”：`/clo notice` 两段都发出、型号名对、新成员那一行出现、那次 @ 带了“来源”行、暂停和恢复都生效、重启后没有重复回复；小问题是什么没有说（见 `DECISIONS.md` 的“服务器版第一次真实运行（2026-12-15）”）。同一天旧布局的 `bin/clo upgrade` 在那台服务器上跑过两次升级和一次回滚（rc1 升到 rc2，回滚，再升到 rc2，见 `DECISIONS.md` 的“`clo upgrade` 第一次在真实服务器上运行（2026-12-15，rc1 到 rc2）”）。**这些都不算新布局的验证**：新布局的安装、路径、`clo upgrade` 和 `clo move` 和那一次没有共用的真实运行。`clo uninstall`、开机自启在哪种布局下都没有在真实服务器上跑过。用户定的是 Debian 12、systemd 的用户级服务（`systemctl --user`）、系统自己的 Node 24、服务由你自己装，见 `DECISIONS.md` 的“用户定的（2026-12-03，服务器版）”。细节在 [docs/server-layout.md](docs/server-layout.md)（英文）。

服务器版和上面的开发目录不同：用系统的 Node，不下载私有 Node。东西放在这里（位置是固定的，一个用户只装一份）：

| 放什么 | 在哪里 | 说明 |
|---|---|---|
| 程序 | `~/.local/share/clo-qq/` | `releases/clo-server-<版本>/` 是各个版本，里面只有程序，不要往里放东西；`current` 链接指向在用的版本；升级过以后 `previous` 指向上一个版本；`clo-base.json` 是安装标记 |
| 配置 | `~/.config/clo-qq/` | `.env`（密钥，只有一份，你自己写）、`config.json`、`versions.lock.json`（随版本带的内容加这台机器的模型和搜索锁定） |
| 状态 | `~/.local/state/clo-qq/` | `runtime/`（`clo.db`、日志、PID 记录，相当于开发目录的 `.runtime/`）、`backups/`（改数据库格式的升级之前留的备份）、`clo move` 和 `clo upgrade` 自己的记录 |
| 命令 | `~/.local/bin/clo` | 指向 `~/.local/share/clo-qq/current/bin/clo` 的链接。下面写的 `clo` 都是它；`~/.local/bin` 不在 `PATH` 里时，用 `~/.local/share/clo-qq/current/bin/clo` |
| 服务单元 | `~/.config/systemd/user/clo-qq.service` | 指向 `current`，升级时不改 |

**不跟 `XDG_DATA_HOME`、`XDG_CONFIG_HOME`、`XDG_STATE_HOME` 走。** 这三个变量有一个指向默认位置以外的目录时，安装脚本和 `clo install` 拒绝，先 `unset` 再运行：shell 和 systemd 用户实例里的值可能不同，两个值就是同一个 AppID 的两份状态。

**只有 `current` 指的那个版本能运行。** 所有版本共用一份配置和状态，所以 `releases/` 下不是在用的那个版本，它的 `bin/clo` 运行任何命令都拒绝（退出码 78），并提示用 `~/.local/bin/clo`。换版本只用 `clo upgrade`，不要手动改 `current`。

**用一个普通用户。** 服务器版用一个普通用户运行，不是 root（安装脚本、`clo install`、`clo uninstall` 以 root 运行会拒绝）。新服务器上只有 root 时，先建一个普通用户。下面的安装、写 `.env` 和 `config.json` 都用这个用户做；用 root 做过的话，这些文件属于 root，这个用户读不了。

##### 从 GitHub Release 安装（最新的是正式发布 `v1.0.0`）

**现在有一个正式发布和四个预发布。** `v1.0.0`（2026-12-17）是第一个正式发布，程序和 `v1.0.0-rc4` 相同，这一节的步骤装的就是它，用下面 `latest` 的地址下载（2026-12-17 看过，给出的是 `v1.0.0`）；用安装脚本从头装它还没有在真实服务器上试过。`v1.0.0-rc4`（2026-12-17）是最后一个预发布，用户的服务器用 `clo upgrade` 从 rc3 升到了它（2026-12-17，一次样本）；装着 rc4 的，用 `clo upgrade --version v1.0.0` 升到正式版。`v1.0.0-rc3`（2026-12-16）是第一个新布局的发布，在用户的服务器上装过一次（2026-12-17，一次样本）；已经装了 rc3 的，用 `clo upgrade --version v1.0.0-rc4` 升级（见下面“升级”一节），不要再运行安装脚本。`v1.0.0-rc1` 和 `v1.0.0-rc2`（都是 2026-12-15，程序代码相同）是旧布局：用它们的安装脚本装出来的是当前目录下的 `clo-server-<版本>/`，不是这一节写的样子，它们的步骤见各自压缩包里的 `README.md`。`releases/latest/download/…` 的地址在 `v1.0.0` 之前返回 404，现在给出 `v1.0.0`（2026-12-17 都看过）。

**`v1.0.0` 之后的预发布：** `v1.0.1-rc1`（2026-12-20）加了 Claude 内联搜索（只做了离线测试）和 READY 状态一次写入的修复；它不算“最新发布”，装着 `v1.0.0` 的用 `clo upgrade --version v1.0.1-rc1` 升级，还没有装到服务器上试过。

**两种发布，地址不一样**（用户定的，2026-12-11）。标签 `v1.0.0` 这样的是正式发布；`v1.0.0-rc1` 这样带 `-rcN` 的是预发布（GitHub 上标成 pre-release）。第一个标签是 `v1.0.0-rc1`，由仓库所有者推送（2026-12-15）。按 GitHub 的规则，预发布不算“最新发布”，所以 `releases/latest/download/…` 这个地址只给出最新的**正式**发布：**在第一个正式发布出来之前，它一直返回 404，有了预发布也一样。** 那时要装预发布，把下面地址里的 `latest/download` 换成 `download/<标签>`。这是按 GitHub 的文档写的，2026-12-15 对着 `v1.0.0-rc1` 看过一次：它标成了预发布，`latest` 的地址返回 404。2026-12-17 推了 `v1.0.0` 之后，这个地址给出 `v1.0.0`（看过一次）。

下面每一步都用那个普通用户做。

1. **装 Node 24（你自己做）。** 版本要在 `>=24.22.1 <25` 之内。安装脚本和 `bin/clo` 都不替你装 Node，版本不对就拒绝。Debian 12 自带的 `nodejs` 包是 18.x，太旧，不能用。下面是一种不需要 root 的办法：从 nodejs.org 下载官方的 linux-x64 构建，解到自己的目录里（服务器是 x86_64 时；`uname -m` 显示别的架构就换成对应的文件）。**这条路没有在真实服务器上试过**；项目的离线测试和容器检查用的是 nodejs.org 的同一版 linux-x64 构建，是 `scripts/setup.sh` 下载的。用发行版的包或别的安装方式是你自己的选择，通常要 root。

   这一步和第 2 步要用到 `curl`、`tar`、`sha256sum`。先看一眼，三个路径都要打印出来：

   ```bash
   command -v curl tar sha256sum
   ```

   缺 `curl` 的话（精简安装的 Debian 12 可能没有），由你自己用有 root 权限的账号装：`sudo apt install curl ca-certificates`。安装脚本不运行 sudo，也不装系统软件。

   下载 Node 24.22.2：

   ```bash
   curl -fsSLO https://nodejs.org/dist/v24.22.2/node-v24.22.2-linux-x64.tar.gz
   ```

   下载 nodejs.org 的校验值清单：

   ```bash
   curl -fsSLO https://nodejs.org/dist/v24.22.2/SHASUMS256.txt
   ```

   核对，要看到 `node-v24.22.2-linux-x64.tar.gz: OK`（这同样只说明下载完整，清单和压缩包来自同一个网站）：

   ```bash
   sha256sum -c --ignore-missing SHASUMS256.txt
   ```

   建一个放它的目录：

   ```bash
   mkdir -p ~/opt
   ```

   解开：

   ```bash
   tar -xzf node-v24.22.2-linux-x64.tar.gz -C ~/opt
   ```

   让这个终端找得到它（只对当前终端有效；要每次登录都有，由你自己把这一行加进 `~/.profile`，这个项目不改你的 shell 配置）：

   ```bash
   export PATH="$HOME/opt/node-v24.22.2-linux-x64/bin:$PATH"
   ```

   不想改 PATH 的话，也可以用环境变量 `CLO_NODE` 指明 `node` 的路径，安装脚本和 `bin/clo` 都认。`clo install` 会把当时用的 Node 的实际路径写进服务的单元文件，所以服务本身不依赖 PATH。装好后看一眼，要显示 `v24.22.2`：

   ```bash
   node --version
   ```

2. **下载安装脚本，读一遍，运行。** 用最新的正式发布（现在是 `v1.0.0`）：

   ```bash
   curl -fsSLO https://github.com/BitterOrange/clo-qq/releases/latest/download/clo-server-install.sh
   ```

   要固定装某一版，把 `latest/download` 换成 `download/<标签>`，比如：

   ```bash
   curl -fsSLO https://github.com/BitterOrange/clo-qq/releases/download/v1.0.0/clo-server-install.sh
   ```

   装预发布时也这样写标签，下载到的文件同样叫 `clo-server-install.sh`。（`v1.0.0-rc1`、`v1.0.0-rc2` 的安装脚本是旧布局的，不要拿来照这一节做。）

   运行之前先读一遍（它是一个 bash 脚本，开头的注释写了它做什么、不做什么）：

   ```bash
   less clo-server-install.sh
   ```

   再运行（要用 `bash`；写成 `sh clo-server-install.sh` 时它只打印一行“请用 bash 运行”就停下）：

   ```bash
   bash clo-server-install.sh
   ```

   **它装的是它自己那一版。** 每个发布里的安装脚本都写着所属的版本，不带参数时下载的就是同一版的压缩包，不是当时最新的；下载到的压缩包不是这一版就拒绝。所以脚本和压缩包总是一对。

   它按这个顺序做：检查 Node 和 npm；检查家目录和上面说的三个 `XDG_*` 变量；已经装过（`~/.local/share/clo-qq/current` 存在）就拒绝；下载这一版的 `clo-server.tar.gz` 和 `clo-server.tar.gz.sha256`；核对压缩包的 sha256（校验文件里写的文件名也要是这个压缩包）；检查压缩包里只有一个 `clo-server-*` 顶层目录，只有普通文件和目录，没有绝对路径和 `..`；在临时目录里解开，按 `MANIFEST.sha256` 核对每个文件（清单里没有的文件或用不到的目录也算没通过）；建好配置目录和状态目录（空的，只有自己能进），把版本目录放到 `~/.local/share/clo-qq/releases/` 下；在里面运行 `npm ci --omit=dev --ignore-scripts`；把 `node_modules` 里每个文件的校验值记成一份清单（`NODE_MODULES.sha256`，以后启动和切换版本前按它核对）；写安装标记，建 `current` 链接；建 `~/.local/bin/clo` 这个链接；最后打印剩下要你自己做的步骤。`~/.local/bin/clo` 那里已经有别的东西（不是指向这份安装的链接）、`~/.local/bin` 不是目录或不能写时，脚本在下载之前就拒绝，先把它挪开。**安装要么全部做完，要么恢复到安装前**（用户定的，2026-12-16）：开始建东西之后哪一步失败（核对、`npm ci`、安装标记、`current`、`clo` 的链接），脚本都把这一次建的东西撤掉（版本目录、`current`、安装标记、这一次新建的空目录），退出码非 0；原来就有的东西不动，你在这期间放进配置目录的文件也不动。被强行杀掉（断电、`kill -9`）的那一次撤不了，可能留下一个没有 `current` 的版本目录，下一次运行会指名拒绝，由你自己删。原来就有的配置、状态和程序目录如果别人能进，脚本把它改成只有你自己能访问，并说一句。它不启动机器人，不装服务，不运行 sudo，不装 Node，不改任何 shell 配置，不读也不写 `.env` 和任何密钥。用 root 运行会拒绝。

   可选的参数：`--version <标签>` 装指定的一版（`v1.0.0` 或 `v1.0.0-rc1` 这样，别的写法不接受）；`--latest` 装最新的正式发布（预发布不算，还没有正式发布时下载失败，退出码 3）；`--verify-only` 只核对，什么都不解开、不建，不运行 npm；`--file <压缩包>`（可加 `--sha256-file <文件>`）不下载，核对并安装已经在本机的压缩包。脚本会去掉代理的环境变量，直接连接；要经代理下载时，自己把两个文件下载好，再用 `--file`。以前的 `--dir <上级目录>`（解到指定目录、配置和状态也放在那个目录里）不再提供，单独写 `--dir` 算用法错误；`--unpack-only --dir <上级目录>` 只解开一个版本目录、别的什么都不建，是给 `clo upgrade` 用的。退出码：0 做完，1 拒绝（在下载或解开之前），或者解开之后安装标记、`current`、`clo` 的链接建不成，2 用法不对，3 下载失败，4 核对没通过，5 `npm ci` 失败或 `node_modules` 的清单写不成。1、3、4、5 都恢复到安装前（见上面），输出里会说安装没有完成，查清原因后再运行一次就行。

   **自己下载，再交给安装脚本。** 下载压缩包：

   ```bash
   curl -fsSLO https://github.com/BitterOrange/clo-qq/releases/latest/download/clo-server.tar.gz
   ```

   下载校验文件：

   ```bash
   curl -fsSLO https://github.com/BitterOrange/clo-qq/releases/latest/download/clo-server.tar.gz.sha256
   ```

   上面两个地址只给出最新的正式发布，装预发布时同样把 `latest/download` 换成 `download/<标签>`。核对，要看到 `clo-server.tar.gz: OK`：

   ```bash
   sha256sum -c clo-server.tar.gz.sha256
   ```

   再让安装脚本核对压缩包的内容并安装（不发下载请求）：

   ```bash
   bash clo-server-install.sh --file clo-server.tar.gz
   ```

   **这个校验说明什么。** `.sha256` 和压缩包来自同一个发布，`MANIFEST.sha256` 在压缩包里面：核对通过只说明下载完整、解开后没有缺文件或改动，**不说明是谁构建的**。没有签名，也没有构建来源证明；安装脚本自己没有校验值。信不信这个发布，就是信不信这个 GitHub 仓库和它的发布流程。

   装好后看一眼 `clo` 找不找得到，要打印出 `~/.local/bin/clo` 的完整路径：

   ```bash
   command -v clo
   ```

   没有输出就是 `~/.local/bin` 不在 `PATH` 里：下面的 `clo` 都换成 `~/.local/share/clo-qq/current/bin/clo`，或者由你自己把 `~/.local/bin` 加进 `PATH`（这个项目不改你的 shell 配置）。

   **也可以用安装向导（只做了离线测试）。** 装好后运行 `clo setup`，它在终端里带你做下面第 3、4、5 步和第 6 步之后的加群：复制 `.env` 并用编辑器打开给你填、问 AppID 写进 `config.json`、`apply` 和 `doctor --config-only`、问过你之后 `clo install --start`、等 READY、开 ID 采集让你按序号选群和 owner、模型已锁定时问 D3（第一次设置时通常还没锁定，就留到以后），最后停在 dry-run，列出还要你自己做的事。linger 还是要你自己运行（向导只打印那一句，不运行 sudo）。详见下面的[“安装向导”](#安装向导clo-setup只做了离线测试)。

3. **填 `.env` 和 `config.json`。** 它们放在配置目录 `~/.config/clo-qq/` 里，不在版本目录里。复制 `.env` 模板，只有自己能读写：

   ```bash
   cp -n ~/.local/share/clo-qq/current/.env.example ~/.config/clo-qq/.env && chmod 600 ~/.config/clo-qq/.env
   ```

   用编辑器填，例如：

   ```bash
   nano ~/.config/clo-qq/.env
   ```

   键名和各自什么时候要，见下面的[“2. 填 `.env`”](#2-填-env)：dry-run 只要 `CLO_QQ_APP_ID` 和 `CLO_QQ_APP_SECRET`，模型和搜索的 Key 到 live 之前再填。**不要把这些值贴到聊天里，也不要写进命令行。** 再复制配置模板：

   ```bash
   cp -n ~/.local/share/clo-qq/current/config.example.json ~/.config/clo-qq/config.json && chmod 600 ~/.config/clo-qq/config.json
   ```

   用编辑器按下面的[“3. 改 `config.json`”](#3-改-configjson)改（发布里的模板已经写好 `"runtime": "own"`，模式是 dry-run，保持 dry-run）。从开发机或旧布局的目录搬过来（已经有账本和确认）时，不复制 `config.json`，改用 `clo move import`，见下面“从旧布局的目录搬过来”和“从开发机搬到服务器”。

4. **生成配置，检查。**

   ```bash
   clo apply
   ```

   ```bash
   clo doctor
   ```

5. **装服务并启动，开 linger。** 要用这个用户直接 SSH 登录后做（原因见“详细步骤”第 5 步）：

   ```bash
   clo install --start
   ```

   再由你自己运行一次（`<用户>` 换成这个普通用户的名字；不开的话，SSH 断开后服务会停，开机也不启动）：

   ```bash
   sudo loginctl enable-linger <用户>
   ```

6. **先在 dry-run 下看。** 这时模式是 dry-run：只连接，不调模型，不回复。

   ```bash
   clo status
   ```

   之后照本文后面的“4. 把机器人加进群，打开权限”到“8. 确认三件事，进入 live”做，命令里的 `.\scripts\clo.ps1` 都换成 `clo`。`clo mode live` 照常逐项检查，不满足就拒绝。

**发布是怎么做出来的。** 有两种起头的办法：仓库所有者推送一个版本标签；或者往工作分支推一个发布请求提交，由 CI 自己在那个提交上建标签（2026-12-23 起，见下面“发布请求”）。两种都由GitHub Actions 的 `release.yml` 在那个提交上做下面的事。标签只有两种写法：`v1.0.0`（正式发布）和 `v1.0.0-rc1`（预发布，`-rc` 后面是一个不带点的正整数）；`v1.0.0-rc.1`、`v1.0.0-beta`、`v1.0` 这些都不接受，不构建也不发布。工作流在那个提交上：跑 own 运行时的离线测试（mock QQ、mock 模型；2026-12-15 起分 4 片，原来和打包、容器检查同时跑，2026-12-23 起等它们通过后再开始；2026-12-15 推 `v1.0.0-rc2` 时这个分片后的流程在 GitHub 上跑通一次（一次样本），从推标签到发布完 8 分 19 秒）；从干净的提交打包（工作区有改动就拒绝）；在一个 Debian 12 容器里以普通用户、在一个临时的家目录下用安装脚本的 `--file` 方式做一次首次安装（核对、解开、`npm ci`、三个目录、`current` 和 `clo` 的链接），再经 `~/.local/bin/clo` 在 dry-run 模板上运行 `clo apply`、`doctor`、`status`（没有密钥）；测试的每一片和容器检查都通过之后，另一个任务重新打包一次，和测过的那一份逐字节相同才发布。发布里有三个文件，名字每一版都一样：`clo-server.tar.gz`、`clo-server.tar.gz.sha256`、`clo-server-install.sh`，所以上面的 `releases/latest/download/` 地址总是指向最新的正式发布。带 `-rcN` 的标签发布成 GitHub 的预发布（`gh release create --prerelease`），不会成为“最新发布”，只能用带标签的地址下载；不带后缀的是普通发布。安装脚本里除了仓库名还写进了这一版的版本号。同一个标签已经有发布时不覆盖，直接失败。推送到工作分支、改到发布相关文件的 PR 和手动触发只打包和做容器检查，不发布。

**CI 通过只是离线的。** 它说明离线测试通过、容器里的安装检查通过；容器里没有 systemd 用户服务，没有 linger，没有连接 QQ 和模型，没有 `clo upgrade` 和 `clo move`，用的 Node 是项目安装脚本下载的那一份，不是你在服务器上装的。它不是真实 QQ 验收，也不说明服务器版在真实服务器上跑过。每个发布的说明里都写着这一条。

**升级不是自动的。** 没有任何东西会自己更新：装过以后安装脚本拒绝再装，可洛也不检查新版本。要升级，运行 `clo upgrade`（见下面“升级”一节；新布局下在真实服务器上跑过两次，2026-12-17，各一次样本，`--rollback` 还没有在真实服务器上跑过）：它把新版本解到 `releases/` 下，停服务，把 `current` 切过去，再启动；配置和状态不动，上一个版本的目录留着，可以用 `clo upgrade --rollback` 切回去。

**验证到哪一步。** **新布局：** 离线测试和 CI 的容器检查，加上在真实服务器上装过一次（2026-12-17，见下面）。离线测试里：带版本号的打包、三个文件的名字和内容、安装脚本对真实压缩包的各种情况（正常的首次安装和它建出来的目录、链接和权限，校验值不对、清单被改、恶意的压缩包、已经装过、上次没装完留下的版本目录、root、Node 版本不对、家目录或 `XDG_*` 变量不对、`~/.local/bin/clo` 已经有别的东西、`--unpack-only`），下载用的是假的 `curl`。容器检查（2026-12-15 和 2026-12-16，推送到工作分支时在 GitHub Actions 上跑的三次，那一步都是成功，是从运行结果的任务列表里读到的，日志没有逐行看）：Debian 12 容器里以普通用户做一次首次安装、真实的 `npm ci`，再 `clo apply`、`doctor`、`status`，没有发布任何东西。**新布局的发布：** `v1.0.0-rc3`（2026-12-16，一次样本，已观察）发布流程跑通，发成预发布；开发代理下载过一次，`.sha256` 和压缩包对得上，压缩包是 `c2755cd` 的程序，安装脚本默认装的是 `v1.0.0-rc3`，`latest` 的地址返回 404；它的容器检查做了首次安装、`clo uninstall` 和再装一次。**真实服务器上做过一次的（2026-12-17，一次样本，用户说的和贴的输出）：** 用 `v1.0.0-rc3` 的安装脚本安装、`clo move` 导入、装成用户服务、live、连上 QQ，`clo doctor` 全部通过，见 `DECISIONS.md` 的“新布局第一次在真实服务器上运行（2026-12-17，`v1.0.0-rc3`）”。**没有做过的：** 新布局下的 `clo upgrade`、`--rollback`、`--prune` 和 `clo uninstall`。**旧布局（`v1.0.0-rc1`、`v1.0.0-rc2`），2026-12-15 做过一次的（一次样本）：** 仓库所有者推了 `v1.0.0-rc1`，`release.yml` 在 GitHub Actions 上跑通（离线测试、打包、Debian 12 容器检查、发布），发成预发布，带三个文件；开发代理下载过一次，`.sha256` 和压缩包对得上，安装脚本默认装的是 `v1.0.0-rc1`，`latest` 的地址返回 404（已观察）。用户在一台 Debian 12 服务器上用这个预发布的安装脚本装过一次，成功，`npm ci` 也在那里跑过（用户说的）。经过见 `DECISIONS.md` 的“服务器版第一次真实运行（2026-12-15）”。**发布流程没有做过的：** 正式发布；`--latest`；有一片测试失败时发布被挡住的情况（失败的一片挡住发布是 GitHub 对 `needs` 的规定，没有见过）；工作流的标签过滤只见过这两个合格的标签，不合格的标签没有试过。

##### 详细步骤（也是自己打包的办法）

1. **装 Node 24（你自己做）。** 版本要在 `>=24.22.1 <25` 之内。`clo`（`bin/clo`）在范围外、找不到 `node` 或读不出版本时都拒绝，退出码 78。不在 PATH 上的 Node 用环境变量 `CLO_NODE` 指明。Debian 12 自带的 `nodejs` 包太旧；一种不需要 root 的装法见上面“从 GitHub Release 安装”第 1 步（没有在真实服务器上试过）。
2. **打包和安装（不从 GitHub Release 下载时）。** 从发布下载的照上面“从 GitHub Release 安装”第 2 步做，这一步跳过。自己打包：在开发机（Linux，要 GNU tar；Windows 上不支持打包）的项目目录里运行 `bash scripts/release-server.sh --assets <owner/name>`（可以再加 `--version v1.2.3`：目录名变成 `clo-server-v1.2.3`，工作区有未提交的改动时拒绝），在 `dist/` 下得到按发布用的固定名字写出的 `clo-server.tar.gz`、它的 `.sha256` 和 `clo-server-install.sh`。这只是在本机写文件，不上传。只打包 git 跟踪的文件，`persona/`、`policy/` 里有没跟踪的文件时拒绝。把这三个文件拷到服务器，用那个普通用户运行 `bash clo-server-install.sh --file clo-server.tar.gz`，装出来的就是上面那种布局。家目录的路径只能用字母、数字和 `. _ / @ + -`，不能有空格、`%`、`$`、`\`。**没有版本号的包（不带 `--version` 打的）装得上，但以后 `clo upgrade` 比不了新旧，要写明 `--version`。**
   - **不用安装脚本，自己解开（旧式的单目录）。** 不带 `--assets` 时得到 `dist/clo-server-<提交>.tar.gz` 和它的 `.sha256`；`sha256sum -c` 核对后 `tar -xzf` 解到任意目录，在里面 `npm ci --omit=dev --ignore-scripts`，`.env`、`config.json` 和 `.runtime/` 都放在这个目录里，命令是这个目录里的 `bin/clo`。这样的目录照旧能运行（`bin/clo apply`、`doctor`、`install`），但 **`clo upgrade` 在这里拒绝**，换版本只能用 `clo move` 搬（见“从旧布局的目录搬过来”）。下面各步写的是安装脚本装出来的布局。
3. **`.env` 和 `config.json`。** `cp -n ~/.local/share/clo-qq/current/.env.example ~/.config/clo-qq/.env && chmod 600 ~/.config/clo-qq/.env`，用编辑器填（不要贴到聊天或命令行里）；`cp -n ~/.local/share/clo-qq/current/config.example.json ~/.config/clo-qq/config.json && chmod 600 ~/.config/clo-qq/config.json`，再改（发布里的模板已经写好 `"runtime": "own"`）。
4. **检查。** `clo apply`，然后 `clo doctor`。第一次 `clo apply` 会从在用的版本复制出 `~/.config/clo-qq/versions.lock.json`，模型和搜索的锁定以后记在这里。
5. **装服务。** 用这个用户直接 SSH 登录（或 `machinectl shell <用户>@`）；`su -` 和 `sudo -u` 不会带上用户的 systemd 实例，`clo install` 会拒绝。shell 里设了 `XDG_CONFIG_HOME`、`XDG_DATA_HOME` 或 `XDG_STATE_HOME` 而且不是默认位置时也拒绝，先 `unset`。然后 `clo install`（只开机启用）或 `clo install --start`（同时启动）。它写 `~/.config/systemd/user/clo-qq.service`，运行 `systemctl --user daemon-reload` 和 `enable`，单元文件里没有密钥，`.env` 由 `clo run` 自己读；单元指向 `~/.local/share/clo-qq/current`，升级时不用改。重复运行结果一样。有 `clo start` 启动的进程在跑时拒绝，先 `clo stop`。
6. **开启 linger（你自己运行一次）。** `sudo loginctl enable-linger <用户>`。不开的话，你退出最后一个登录会话（比如 SSH 断开）时，服务会一起停止，开机后也不会自动运行。`clo install` 发现没开时打印这句话，从不运行 sudo。
7. **查看。** `systemctl --user status clo-qq`、`journalctl --user -u clo-qq`（只有 `clo run` 的状态行）、`clo status`（其中“安装：”一行写着在用的版本和三个位置）。可洛进程自己的日志在 `~/.local/state/clo-qq/runtime/logs/`。开机时没有网络，可洛进程不退出，一直重试，并报 `connection_failing`，这是预期的。
8. **停止。** `systemctl --user stop clo-qq`。systemd 管着时 `clo stop` 拒绝，不动任何进程。
9. **4914、4915 之后。** 服务不会自己重启。处理完平台那边的事，`clo ack terminal`，再 `systemctl --user start clo-qq`。
9a. **故障 webhook（可选，只做了离线测试）。** 有自己的接收端时，在 `~/.config/clo-qq/.env` 填 `CLO_ALERT_WEBHOOK_URL`，再 `clo install --alert-webhook`，见“告警和故障 webhook”。
10. **服务停在失败状态。** 10 分钟内重启 5 次后，或者 Node 升级到 24.x 之外后（每次启动都退出码 78），服务一直停着。查清原因后 `systemctl --user reset-failed clo-qq`，再 `systemctl --user start clo-qq`。单元文件里记着运行 `clo install` 的那个 Node 的实际路径：Node 换了位置（比如换了安装方式或 nvm 版本）后，每次启动也都退出码 78，只 reset-failed 没有用，要先重新运行 `clo install`，再 `systemctl --user reset-failed clo-qq` 和 `systemctl --user start clo-qq`。
11. **升级。** 用 `clo upgrade`，见下面“升级”一节（新布局下在真实服务器上跑过两次，2026-12-17，各一次样本）。配置和状态只有一份，不用搬，也不用复制任何东西。
12. **卸载。** `clo uninstall` 把安装做的事反过来，数据留着（用户定的，2026-12-16）。不设 `--purge`。只做了离线测试，安装、卸载、再安装这一圈另外在测试用的容器里跑过（没有 systemd）。
    - **删除：** 服务（`clo-qq.service`，装了故障 webhook 的话连同 `clo-qq-alert.service` 和 `.timer`：先 `systemctl --user stop`，确认停下后 `disable`、删单元文件、`daemon-reload`）、程序目录 `~/.local/share/clo-qq`（所有版本、`current`、`previous`、安装标记）、`~/.local/bin/clo`（只在它是指向这份安装的链接时；不是的话不动，只说一句）。
    - **保留：** `~/.config/clo-qq`（`.env`、`config.json`、`versions.lock.json`、`rules.local.json`）和 `~/.local/state/clo-qq`（数据库、日志、备份），一个字节都不动。之后再运行一次安装脚本，它会接着用这两个目录。要全部删掉，自己删这两个目录；`.env` 里的 Key 还能用，不再用的话先到各个服务那边作废它们。
    - **不改：** linger（是你用 sudo 开的，可能别的服务也在用），`~/.local`、`~/.local/share`、`~/.local/bin` 这些上级目录。
    - **先检查，不满足就什么都不改：** 服务没停下来（单元文件和程序都留着）；有一个不是服务管理的可洛进程在运行（先 `clo stop`）；有一次 `clo upgrade` 没做完或升级记录读不懂；有一个 `clo start`、`clo run`、`clo move` 或 `clo upgrade` 正在进行（卸载先拿到这几个命令用的锁，再检查，所以检查之后它们也开始不了）；`~/.local/share/clo-qq` 或它的 `releases/` 里有安装脚本没有放的东西（先挪走）。
    - `~/.local` 或 `~/.local/share` 是指向别处的链接时也认得出 `~/.local/bin/clo` 是不是这份安装的。
    - 程序目录是先整个改名、再删的，所以安装要么还在，要么已经不在，不会删一半。
    - 没有装过服务时（从来没运行过 `clo install`），不需要 systemd 用户实例也能卸载。
    - 自己解开的发布目录（单目录）里只删服务，不删目录，因为程序和数据在同一个目录里。

##### 升级（`clo upgrade`，新布局下在真实服务器上跑过两次）

**新布局的 `clo upgrade` 在真实服务器上跑过两次（2026-12-17，`v1.0.0-rc3` 升到 `v1.0.0-rc4`，再升到 `v1.0.0`，各一次样本，只在测试群里，见 `DECISIONS.md` 的“新布局的 `clo upgrade` 第一次在真实服务器上运行（2026-12-17，rc3 到 rc4）”）：升级之后 `current` 指向 rc4、`previous` 指向 rc3，模式还是 live，身份确认、D3 和告知都保留，`clo doctor` 全部通过（文件核对两项也通过）。`--rollback`、`--prune`、`--continue`、`--abort` 只做了离线测试。** 离线测试用的是假的 `systemctl`、假的或真的安装脚本（`--file`，不下载）和假的 `npm`；其中一个测试打出三个真实的发布包，用安装脚本装上，再用每个版本自己的 `bin/clo` 走一遍升级、回滚、再升、清理，三个版本的代码相同。**2026-12-15 在真实服务器上跑过的两次升级和一次回滚是旧布局的那一套做法**（新旧目录各一个，旧目录导出状态、新目录接手、旧目录锁住），那一套已经整块换掉，那一轮不算这里的验证；经过见 `DECISIONS.md` 的“`clo upgrade` 第一次在真实服务器上运行（2026-12-15，rc1 到 rc2）”。命令每次运行的最后一行也这样说。用户定的规则见 `DECISIONS.md` 的“用户定的（2026-12-11，`clo upgrade`）”和“用户定的（2026-12-15，服务器版的新布局）”，细节在 [docs/server-layout.md](docs/server-layout.md) 第 9b 节（英文）。

**升级只在你运行这条命令时发生。** 程序不会自己检查新版本，也不会自己升级。只在用安装脚本装的服务器版里用，而且要已经用 `clo install` 装了服务、可洛运行过（有 `clo.db`）。自己解开的单目录里它拒绝，并告诉你用 `clo move` 搬；开发目录用 git 更新代码。**开发目录里的 `versions.lock.json` 带着这台机器自己的锁定记录**（`clo model refresh`、`clo model lock`、`clo search lock` 和每次模型变更写进 `models` 里的 `primarySelector`、`primaryResolved`、`decision`、`lock`、`locks`、`changes`），所以 git 会说它有本地改动、拒绝合并。先把它复制到项目外面备份，`git checkout -- versions.lock.json`，合并，再把这几项从备份放回去；格式对不上时（`clo doctor` 说还没锁定），在 dry-run 下重新锁定。服务器版没有这个问题：读写的是 `~/.config/clo-qq/versions.lock.json`，每次切换版本时按新版本的那一份重写，再把这台机器的锁定合并进去。用运行可洛的那个普通用户运行，在哪个目录下运行都一样。

先看有没有新版本（只查看，什么都不改）：

```bash
clo upgrade --check
```

升到最新的正式发布：

```bash
clo upgrade
```

升到指定的一版（预发布只能这样指明）：

```bash
clo upgrade --version v1.0.1
```

压缩包已经自己下载好时（这样不发任何下载请求；旁边要有它的 `.sha256`）：

```bash
clo upgrade --file clo-server.tar.gz
```

**它做什么，按顺序：**

1. 定下要升到哪一版。那一版已经在 `releases/` 下（以前装过）时，按它自己的发布清单和 `node_modules` 的清单核对一遍（文件被改过、多了清单里没有的文件、`node_modules` 和安装时不一样，都拒绝，退出码 21，服务不停），通过就直接用，不下载；不在时，用在用的版本里自带的安装脚本（`bin/clo-server-install.sh`，和仓库里的 `server/install.sh` 字节相同；发布页上的那一份只多写了仓库名和版本号）下载压缩包和 `.sha256`，核对，解到 `~/.local/share/clo-qq/releases/clo-server-<版本>/`，运行 `npm ci --omit=dev --ignore-scripts`。只访问 GitHub 上这个仓库的发布地址，不走代理。这一步失败时在用的版本照常运行，什么都没有停。
2. 让**目标版本自己的程序**检查（预检）：这份 `config.json` 它认不认，它的 `doctor` 过不过，数据库它读不读得了，回复所需的消息会不会发给不一样的接收方。它只读配置和状态，不改。不通过就删掉这次解开的目录，退出（退出码 23），服务没有停。
   下载和检查要几分钟，这期间别的 `clo` 命令照常能用。**这期间改过配置的话，升级不会照旧的那份切过去**：停服务之前和停了以后各核对一次 `config.json`、运行配置和 `versions.lock.json`，和开始时不一样就停下、放回去，重新运行即可。
3. 停服务（`systemctl --user stop clo-qq`），确认没有可洛进程、没有新鲜的心跳。**从这里到新版本连上，可洛不在线，期间的群消息按丢失处理。**
4. 新版本会改数据库格式时（要你先加 `--accept-no-rollback`，见下），先在 `~/.local/state/clo-qq/backups/` 留一份数据库备份。
5. 把模式先写成 dry-run，身份确认先扣住（原来的模式和确认记在升级记录里）；按新版本重写 `versions.lock.json`。
6. **切链接：** `previous` 指向刚才在用的版本，`current` 指向新版本。配置和状态没有搬动，服务单元没有改，`.env` 没有复制。
7. 由**新版本自己的程序**收尾：`apply`、`doctor`、启动服务（升级前服务在运行时）、等可洛连上并收到 READY、核对身份，再决定模式（见下面）。

**同一个 AppID 任何时刻只有一个消费者：** 状态只有一份，PID 记录、启动锁和连接租约都在那里；服务先停、确认没有进程在跑，才切链接；不是 `current` 指的那个版本运行任何命令都拒绝。切完到收尾之间进程崩溃被 systemd 重启的话，起来的是新版本，但模式已经是 dry-run，不会在检查之前回复。

**升级之后的模式和确认**（规则是用户定的，2026-12-11；参数和具体做法是开发时定的，用户还没有确认）：

- **模式和升级前一样。** 之前是 dry-run 就还是 dry-run。之前是 live 的，新版本重新把 `clo mode live` 的全部检查做一遍，都通过才回到 live；有一项不过就留在 dry-run，并列出是哪几项（这一条“重新检查”是开发时加的保险，用户还没有确认）。这是“只有 `clo mode` 能写 live”的一个例外。升级还没收尾（要 `--continue`）的时候，你自己运行过 `clo mode live` 或 `clo mode dry-run` 的，**以你定的为准**：之后的 `--continue` 不再改模式。
- **每个群的“已告知”和 D3 记录保留**，条件是对话接口、主模型、判定模型、搜索接口都没有变。有变化时算一次模型变更：升级会先拒绝，要你加 `--confirm-model-change`（启用 QQ 时还要 `--qq-platform-notified`，表示你已向平台报告）；加了以后“已告知”清除，D3 换成新组合以前的记录（没有就要重新记录，见下面“模型”里的“D3 按接收方组合记录”），留在 dry-run，重新告知后再 `clo mode live`。D3 没有记录、你又是在终端里运行（包括 `--continue`、`--rollback`）时，收尾时会显示 §4.2 要点请你输入决定，输入 `y` 才记录；升级前是 live、接收方又没变的话，记录之后 live 照常恢复。
- **机器人身份确认自动保留**，条件是升级后的 AppID 和平台返回的 READY 用户名，都和你上次 `clo ack identity` 时的一样。不一样就不保留，也不会回到 live：看 `clo status` 核对后重新 `clo ack identity`。确认时还没连上过、没有记下用户名的那种确认比不了，要重新确认一次。

**换回上一版，一条命令：**

```bash
clo upgrade --rollback
```

它是同一种切换，目标是 `previous` 指的那个版本，不下载任何东西。**状态只有一份，用的还是现在的**（升级之后的账本、去重、计数、锁存都在）；模式和确认的规则同上。回滚之后 `previous` 指向刚离开的那个版本，所以可以再 `clo upgrade --rollback` 一次回去，也可以 `clo upgrade --version <那一版>` 回去，都不用删目录，也不用重新下载。回滚不了的情况，程序会拒绝并说明：这份安装还没有升级过（没有 `previous`）；`previous` 指的目录已经不在了；新版本把数据库升到了上一版读不了的格式（上一版自己的预检会拒绝，退出码 23，服务不停）。`clo upgrade` 不往回装：`--version` 写一个比在用的还旧的版本会拒绝，往回只有 `--rollback`。

**会改数据库格式的升级。** 目标版本的数据库格式比现在新时，升级先拒绝，要你加 `--accept-no-rollback`：升级之后回不到现在这个版本，没有往回转换。加了以后，停服务之后、切链接之前，程序在 `~/.local/state/clo-qq/backups/` 留一份数据库备份（`clo.db.before-<版本>-<编号>`）。**这份备份只供手动救急，没有任何命令会用它，也没有命令会删它**；手动换回它会丢掉之后写的账本、去重记录和计数。不需要了由你自己删，`clo upgrade --status` 会列出来。现在还没有这样的版本。

**清理旧版本。** 列出 `releases/` 下既不是在用的、也不是上一个版本的那些（什么都不删）：

```bash
clo upgrade --prune
```

确认后删掉它们：

```bash
clo upgrade --prune --confirm
```

它只删名字和内容都像版本目录的那些；在用的和上一个版本不删；`releases/` 下别的东西只报告、不动；配置、状态和备份都不碰。版本目录里只有程序，删掉不丢数据。有没收尾的切换时拒绝。

**没做完的时候。** 看现在停在哪一步：

```bash
clo upgrade --status
```

它只读：三个位置、在用的版本和上一个版本、装着的版本、服务单元、升级记录、数据库备份，并说该运行哪条命令。`clo status` 里的“升级：”一行说的是同一件事。

升级在停服务之前就断了（比如下载时终端断开）时，在用的版本照常运行。`releases/` 下可能留下一个这次解开、还没用上的版本目录（里面只有程序，没有 `.env`，也没有状态），`~/.local/state/clo-qq/upgrade/` 下可能有一个临时文件夹。`--status` 会说要 `--abort`：`--abort` 把这两样删掉，不动正在运行的服务，之后再运行 `clo upgrade`。

已经切到新版本，但可洛还没连上或没核对完（比如网络问题、4914/4915 锁存着、升级前服务本来就停着）。处理好以后：

```bash
clo upgrade --continue
```

切换停在半路（服务停了但链接还没切完，或者切过去以后想回到原来的版本）时，撤回：

```bash
clo upgrade --abort
```

它把两个链接和 `versions.lock.json` 放回去。模式还没被改成 dry-run 时，直接按原样重新启动服务；已经改过的话，由原来那个版本自己的程序收尾（启动、等 READY、核对身份，全部检查通过才回到 live）。**新版本已经把数据库升过格式以后不能撤回**，只能 `--continue`。

退出码：0 做完；1 拒绝，什么都没有改（停服务之后没做成、已经放回去并重新启动的也是 1）；2 写法不对，什么都没有做（不认识的参数也算：把 `--check` 打错不会被当成升级去做）；20 下载失败，21 核对没通过，22 `npm ci` 失败，23 目标版本的预检没通过（这四种在用的版本都照常运行）；24 已经放回去或撤回了，但服务没能重新启动，现在是停着的（输出里会说）；26 已经切到新版本，但还没连上或没核对完，要 `--continue`；27 已经切到新版本，但留在 dry-run（原因会列出来）。没有 25。`--check` 查不到最新的正式发布时是 20，下载到了但核对不过是 21；现在还没有任何正式发布，所以 `--check` 会是 20。

**限制，照实说：**

- **校验值和压缩包来自同一个发布。** 核对通过只说明下载完整，不说明是谁构建的。信任一个发布，就是信任它所在的 GitHub 仓库。
- **切换期间不在线。** 停服务到新版本连上之间的消息按丢失处理，不补答。可洛不是正常停下（被强杀）时，程序要等旧的心跳过期才继续，大约一分半钟。
- **正在路上的发送和没结算的预留**，在新版本第一次启动时按重启恢复处理：发送记成不确定、不重发，预留记成未结算、不当作没花。有未结算的预留时那一次不会回到 live。
- **你自己的规则随升级保留。** `clo policy rule …` 的改动记在配置目录的 `rules.local.json` 里，不写版本目录，所以升级和回滚都不动它（见“内容规则和平台规则”）。比这个功能早的版本不读这个文件：回滚到那样的版本时，你停用的规则在那个版本里又会生效，自己加的词不起作用。
- **linger 不动。** `clo upgrade` 不运行 sudo，不改任何系统设置，不改服务单元。
- **验证到哪一步：** 新布局的 `clo upgrade` 在真实服务器上跑过（2026-12-17 两次有记录，见上面；之后的几个预发布你也是用它升的，没有逐次记录）。看到的都是切换之后的结果：新版本在运行、模式和告知保留、`clo doctor` 通过。升级命令自己每一步的输出、停服务到重新连上用了多久，没有留下记录。**没有验证的：** `--rollback`、`--prune`、`--continue`、`--abort` 没有在真实服务器上跑过；中途断掉的情况在测试里是在进程内停在某一步造出来的，不是真的杀进程；没有在两个代码不同的版本之间跑过；数据库格式变了的升级在测试里用的是一个真的旧格式数据库和真的转换，但“旧版本拒绝更新的数据库”是用一个改大的版本号代替的（测试里每个版本的代码相同）；备份从来没有被恢复过（没有这样的命令）。

##### 从旧布局的目录搬过来（`clo-server-<版本>/`，用 `clo move`，在真实服务器上走过一次）

`v1.0.0-rc1`、`v1.0.0-rc2` 是旧布局：程序、`.env`、`config.json` 和 `.runtime/` 都在一个 `clo-server-<版本>/` 目录里。从这样的目录到新布局，是一次 `clo move`（你 2026-12-15 定的），没有专门的迁移程序。**这条路在真实服务器上走过一次（2026-12-17，一次样本，从 `v1.0.0-rc2` 的目录搬到 `v1.0.0-rc3`）**：`clo status` 显示从迁移包导入；迁移包是从旧的 rc2 目录导出的，这一点是你 2026-12-23 回忆的（原话“我记得是”）。导出和导入时的输出、是不是用了 `clo install --move`、旧目录后来怎么处理，都没有记录（见 `DECISIONS.md` 的“新布局第一次在真实服务器上运行（2026-12-17，`v1.0.0-rc3`）”）。此外是离线测试：一个测试用这份代码搭出一个旧布局的目录，把整条路走了一遍（假的 `systemctl`）；另外手动试过一次，没有留成测试：用真的 `v1.0.0-rc2` 压缩包里的 `bin/clo move export`（离线，假的 Key）导出的包，这份代码能导入。

**旧目录里的 `bin/clo upgrade` 到不了新布局的版本。** `v1.0.0-rc1`、`v1.0.0-rc2` 的 `bin/clo upgrade --version <新版本>` 会把新版本解在旧目录旁边，然后在预检那一步失败（退出码 23），打印“目标版本的程序不认识 clo upgrade 的预检，不能这样升级到它。”，服务不会停，它解开的那个目录由它自己删掉。这是照两边的程序读出来的，没有实际试过（还没有新布局的发布）。

每一步都用运行可洛的那个普通用户做。先照上面“从 GitHub Release 安装”第 1、2 步用**新版本的**安装脚本装好（装在 `~/.local/share/clo-qq`，不碰旧目录，旧目录里的服务这时还照常运行）。第 3 步里的 `config.json` 不要复制：导入会写它。然后：

1. 停服务：

   ```bash
   systemctl --user stop clo-qq
   ```

2. 在**旧目录**里（先 `cd` 进去）改成 dry-run，导出只在 dry-run 下做：

   ```bash
   bin/clo mode dry-run
   ```

3. 还在旧目录里，导出。包目录必须还不存在，也不能在旧目录里面；这里放在家目录下的 `clo-bundle`：

   ```bash
   bin/clo move export --out ~/clo-bundle
   ```

   它先把旧目录锁住（之后旧目录的 `clo start`、`clo run`、`clo install`、`clo mode live` 都拒绝），再写迁移包。

4. 用新装的那一份核对并导入（从这里起用 `clo`，也就是 `~/.local/bin/clo`）：

   ```bash
   clo move verify ~/clo-bundle
   ```

   ```bash
   clo move import ~/clo-bundle
   ```

   导入把状态放进 `~/.local/state/clo-qq/`，把 `config.json`（dry-run）写进 `~/.config/clo-qq/`。那里已经有 `config.json` 时它拒绝：只是你刚照模板复制的、可洛也没有在这里运行过的话，删掉它再导入。

5. **自己把 `.env` 抄过去。** 迁移包里没有 `.env`，程序也不替你复制：把旧目录里的 `.env` 复制成 `~/.config/clo-qq/.env`，权限 600（`cp <旧目录>/.env ~/.config/clo-qq/.env && chmod 600 ~/.config/clo-qq/.env`）。Key 没换的话，`clo ack hard-cap`、`clo ack search-cap` 的声明还对得上。

6. 检查，再把服务换到新装的这一份并启动。单是 `clo install` 会拒绝（服务单元还指着旧目录），要加 `--move`：

   ```bash
   clo doctor
   ```

   ```bash
   clo install --move --start
   ```

   `--move` 会先看旧目录里有没有可洛进程在跑、有没有启动正在进行，有就拒绝。迁移包里锁存着 4914/4915 时先不要 `--start`：处理完平台那边的事，`clo ack terminal`，再 `systemctl --user start clo-qq`。

7. 看状态。导入后是 dry-run，只连接、不回复：

   ```bash
   clo status
   ```

**清掉的、要重新做的**（和每一次 `clo move` 一样）：每个群的“已告知”、D3 记录（包括按接收方组合保存的每一条）和机器人身份确认。看到已连接、READY 用户名正确后 `clo ack identity`；重新告知各群（live 后在群里 @可洛 发 `/clo notice`，或你本人告知后 `clo group notice-done <群>`）；`clo ack d3 "<你的决定>"`；这些都做完才 `clo mode live`，它照常逐项检查。**带过来的**：账本和未结算额、去重、每日计数、4914/4915 锁存、暂停、告警、Q0 确认、硬上限声明、模型和搜索价格的锁定记录。

**旧目录。** 它一直锁着，里面留着 `.env`（Key 还能用）、日志和一份过时的 `clo.db`，程序不删。新装的这一份跑起来以后，把旧目录整个删掉（`rm -rf`），不要只删其中几个文件；以前升级留下的其他 `clo-server-<版本>/` 目录也一样，每个里面都有一份 `.env`。迁移包用完也删掉。**没搬成、要回到旧目录：** 在旧目录里 `bin/clo move cancel <编号> --confirm --bundle ~/clo-bundle`（见下一节）；新装的那一份已经导入完成的话撤不了（那一份的状态更新）；导入没做完的，把它的 `~/.local/state/clo-qq/runtime` 和 `~/.config/clo-qq/config.json` 都删掉以后才撤得了。

##### 从开发机搬到服务器（`clo move`，真实的开发机和服务器之间只搬过一次）

开发目录已经跑过（有账本、去重、计数、4914/4915 锁存），换到服务器时用 `clo move` 把这些带过去，旧目录同时锁住，不再连这个 AppID。**同一个 AppID 只能有一个消费者：** 旧目录和服务器不能同时运行，同一个迁移包也不能导入两次。在真实的开发机和真实服务器之间只做过一次（2026-12-15，一次样本），**那一次导入的是旧布局的目录；导入新布局的安装在真实服务器上做过一次（2026-12-17，一次样本，迁移包是从旧布局的 rc2 目录导出的，这一点是用户 2026-12-23 回忆的）**，见下面“验证到哪一步，没有验证的”。

在旧机器上（开发目录，Windows 用 `.\scripts\clo.ps1`，Linux 用 `bash scripts/clo.sh`，下面写成 `clo`）：

1. `clo mode dry-run`。导出只在 dry-run 下做。
2. `clo stop`。导出时可洛进程不能在运行，也不能正在启动。
3. `clo move export --out <包目录>`。`<包目录>` 必须还不存在，也不能在项目目录里面；不要放在云同步或网络共享的文件夹里（程序会提醒）。它先把旧目录锁住，再写迁移包，最后打印迁移包编号（16 位）。
4. **你自己用 scp 把整个包目录传到服务器**，放在服务器上那个普通用户自己的目录里，例如 `scp -r <包目录> <用户>@<服务器>:clo-bundle`。迁移包里有真实 ID 和账本的盐，只传到你自己的服务器。

在服务器上（按上面“从 GitHub Release 安装”第 1、2 步装好 Node、用安装脚本装好；`~/.config/clo-qq/` 里还没有 `config.json`，`~/.local/state/clo-qq/` 里还没有 `clo.db`；`.env` 先写后写都可以）：

5. `clo move verify <包目录>`：核对每个文件的校验值，不改任何东西。也可以在包目录里 `sha256sum -c SHA256SUMS`。
6. `clo move import <包目录>`。它把状态放进 `~/.local/state/clo-qq/`，写 `~/.config/clo-qq/config.json`（dry-run，`runtime` 写 `own`），在迁移包里和 `~/.local/state/clo-qq/moves/` 记下“已导入”。导出超过 24 小时的包要你确认旧目录之后没有再运行过，再加 `--stale-ok`。
7. **自己写 `.env`**（`cp -n ~/.local/share/clo-qq/current/.env.example ~/.config/clo-qq/.env && chmod 600 ~/.config/clo-qq/.env`，用编辑器填，键名和旧目录相同）。迁移包里没有 `.env`。Key 换了的话，在 dry-run 下重新 `clo ack hard-cap` / `clo ack search-cap`。
8. `clo apply`，然后 `clo doctor`。
9. 你本人重新做：确认服务器所在地区，重新告知各群（live 后在群里 @可洛 发 `/clo notice`，或按告知草稿改好、你本人告知后 `clo group notice-done <群>`）；重新判断协议 §4.2，再 `clo ack d3 "<你的决定>"`。
10. 装服务并启动：`clo install --start`（这台机器第一次装），或 `clo install --move --start`（服务单元还指着同一台机器上的旧目录时）。导入后一直是 dry-run，所以这一步只连接、不回复。迁移包里锁存着 4914/4915 时先不要 `--start`：处理完平台那边的事，`clo ack terminal`，再启动。然后照上面“从 GitHub Release 安装”第 5 步开 linger。
11. `clo status`：看到已连接、心跳新鲜、READY 用户名正确，再 `clo ack identity`。
12. 这些都做完，才 `clo mode live`。它照常逐项检查。
13. 迁移包用完了：两边各删一份（旧机器上的和服务器上的）。

**带过去的：** 账本和未结算额、去重、每日计数、4914/4915 锁存、暂停、告警、回复引用、Q0 确认、`clo ack hard-cap` 和 `clo ack search-cap` 的声明（绑定 Key 的指纹：`.env` 里还是同一个 Key 才对得上）、模型和搜索价格的锁定记录。发送在路上的、没结算的，在服务器第一次启动时按重启恢复处理：发送记成不确定、不重发，预留记成未结算、不当作没花。

**不带、或者清掉的：** `.env`（你自己重写）、日志、`clo.db.v1.bak`、Q0 探测留下的文件、以前的版本留下的 OpenClaw 数据；每个群的“已告知”、D3 记录（包括按接收方组合保存的每一条）和机器人身份确认会被清掉，要你本人在服务器上重新做（上面第 9、11 步）。开发目录的 `config.json` 还写着 `"runtime": "openclaw"` 的话，导出会拒绝：先把那一行改成 `"runtime": "own"`（或整行删掉），运行 `clo apply`，再重新导出。

**旧目录一直锁着。** 锁有三份：`clo-moved-out.json`、`clo.db` 里的一行、`config.json` 里的 `movedOut`，任何一份在就锁住：`clo start`、`clo run`、`clo install`、`clo mode live` 都拒绝，`clo status` 会显示“迁出：这个目录已经迁出”。`clo stop`、`clo status`、`clo doctor`、`clo move show` 照常能用。前两份是 git 忽略的文件，`git clean -fdX` 或删掉 `.runtime/` 会把它们一起删掉，只剩 `config.json`；三份都删了，旧目录就不再锁住，同一个 `.env` 又能连这个 AppID。所以旧目录里留下的 `clo.db`、日志、`.env`（Key 还能用）、以前的 OpenClaw 数据由你决定怎么处理：要清理就整个目录删掉，至少先删 `.env`；等服务器跑起来以后再删。（从一份新布局的安装导出时，这三份在 `~/.local/state/clo-qq/clo-moved-out.json`、`clo.db` 和 `~/.config/clo-qq/config.json` 里；要清理那份安装，配置和状态两个目录一起删，至少先删 `~/.config/clo-qq/.env`。）

**迁移没成、要回到旧目录：** `clo move cancel <编号> --confirm --bundle <包目录>`（同时作废这一份迁移包）；迁移包没写成，或者每一份都已经删掉、哪里都没导入过，才改用 `--bundle-gone`。**旧机器看不到服务器上的导入：** 撤销前你要先到服务器上确认那边没有导入这个包，或者导入的那一份已经停掉并删掉（新布局下是 `~/.local/state/clo-qq/runtime` 和 `~/.config/clo-qq/config.json`），否则就会有两个消费者、两本账。导入做完的迁移包不能再导入；要再搬，就从正在用的那一份重新导出。导入没做完时，程序会打印要删什么和重新导入的整条命令（带 `--again-from`）。

**验证到哪一步，没有验证的：** 在真实的开发机（Ubuntu）和真实的 Debian 12 服务器之间搬过一次（2026-12-15，一次样本，旧布局）：导出、scp、`bin/clo move verify`、`bin/clo move import`（导入一个刚解开的 `clo-server-v1.0.0-rc1/` 目录），之后 `bin/clo install --start`（真实的 systemd 用户服务）、linger 和 live，用户说都成功了；那一次导入时没有发送中的消息，也没有未结算的预留（预计 0 条、0 笔），见 `DECISIONS.md` 的“服务器版第一次真实运行（2026-12-15）”。此外只有离线测试和一次 Debian 12 容器试验（旧布局，Node 24.24.0，`npm ci`、导出、导入、`apply`、`doctor`、`status`、手动 `clo run` 能用，带 systemd 的容器里 `clo install` 成功，但宿主机是 cgroup v1 混合模式）。导入新布局的安装在真实服务器上做过一次（2026-12-17，一次样本）：`clo status` 显示从迁移包导入，迁移包是从旧布局的 `v1.0.0-rc2` 目录导出的（用户 2026-12-23 回忆的，原话“我记得是”；当时没有说，输出也没有留下），见 `DECISIONS.md` 的“新布局第一次在真实服务器上运行（2026-12-17，`v1.0.0-rc3`）”。没有验证的：**从新布局的安装导出只做了离线测试**；有发送中的消息或未结算的预留时，导入后第一次启动的恢复（只离线测试过）；重启服务器后的开机自启；`clo uninstall`。

**限制，照实说：**

- **在真实服务器上，旧布局和新布局各装过一次，都是一次样本。** 旧布局（2026-12-15）：`npm ci --omit=dev --ignore-scripts`、`bin/clo install --start`（真实的 systemd 用户服务）、linger、`clo move import` 和 live 在用户的 Debian 12 服务器上做过一次，用户说都成功了（见 `DECISIONS.md` 的“服务器版第一次真实运行（2026-12-15）”）。新布局（2026-12-17，`v1.0.0-rc3`）：用安装脚本安装（`npm ci` 在服务器上跑过）、`clo move` 导入、systemd 用户服务在运行、live、连上 QQ，看到的是用户贴的 `clo status`、`clo doctor` 和 `systemctl --user status clo-qq`（见 `DECISIONS.md` 的“新布局第一次在真实服务器上运行（2026-12-17，`v1.0.0-rc3`）”）。上面其余的 systemd 行为来自 systemd 的文档和源码，没有试过：重启服务器后的开机自启、`RestartPreventExitStatus`、出错后的自动重启、`clo uninstall` 都没有在真实服务器上跑过。
- **不排在时钟同步和网络之后。** 用户级的单元不能排在系统的 `time-sync.target`、`network-online.target` 之后（文档的说法）。所以 `clo run` 启动前自己查 `timedatectl` 的时钟同步状态，最多等 120 秒，到时仍没同步就告警（`clock_unsynced`）照常启动，读不到就不等。服务器上没装 systemd-timesyncd 也没装 chrony 时，每次启动都要等满 120 秒。网络不等，可洛进程自己重试。
- **`clo run` 自己死掉时，** 可洛进程会被 systemd 立刻强杀，没有优雅停止，可能正在回合中间；下次启动按恢复逻辑处理（未结算的预留、付费暂停、结果不确定的发送不重发）。这是读源码得出的，没有试过。
- **重启的规则：** 崩溃时 30 秒后重启，10 分钟内最多 5 次。配置错误、拒绝启动、4914/4915、启动前确定的拒绝、当天启动次数用完（和可洛进程的连接重建共用每天 100 次）都不重启。退出码表在 `docs/server-layout.md`。
- **手动 `clo run` 怎么停。** 在它的终端里按 Ctrl-C（转成一次 SIGTERM，可洛进程优雅停止，退出码 0）。用 `clo stop` 会强杀可洛进程，`clo run` 以 72 退出，下次启动按恢复逻辑处理（容器试验里看到，没有改）。
- **一个用户一份安装，一份数据。** 安装脚本装的那一份，配置和状态各只有一份，所有版本共用。自己解开的单目录（见“详细步骤”第 2 步）每个目录一份数据；没装服务时在那样的目录里手动 `bin/clo start` 和开发目录一样，不受“只装一个目录”的保护。别的用户、别的机器上用同一个 AppID 的进程，哪种布局都发现不了。


### 安装向导（`clo setup`，只做了离线测试）

下面第 2 步到第 5 步，以及第 8 步里的 D3（模型已经锁定时；没锁定就留到以后），可以交给向导：在终端里运行 `bash scripts/clo.sh setup`（服务器版 `clo setup`）。它按顺序做，每一步先看现在的状态，做过的跳过；中途 Ctrl-C 停下，再运行一次接着做：

1. `.env` 不存在时从 `.env.example` 复制（权限 600），问你要不要用编辑器打开（`$VISUAL`、`$EDITOR`，再找 `sensible-editor`、`nano`、`vi`）。**向导不读 `.env`，也不显示里面的值**，缺了哪些由 doctor 按名字说。
2. `config.json` 不存在时从模板复制；AppID 空着时问你，写进 `qq.appId`，`qq.enabled` 改成 `true`。已经填过的不改。
3. `apply`，再 `doctor --config-only`，不通过就停下。
4. 问你 `y` 之后以 dry-run 启动（服务器版是 `clo install --start`，开发目录是 `clo start`），最多等 2 分钟 READY，显示遮住的 AppID 和 READY 用户名。**身份由你自己 `clo ack identity` 确认**，向导不替你确认。
5. 开 15 分钟 ID 采集，请你在要接入的群里 @可洛 发一条消息，再从遮住的列表里按序号选群、起一个群名、选 owner（选你自己发消息的那一行）。写法和 `group add`、`owner add` 一样，插话、点名、显示名、搜索默认关。结束时清空采集。
6. D3：只有模型已经锁定（`config.json` 的模型和锁定的一致）、现在的接收方组合又没有记录时，才显示 QQ 协议 §4.2 要点，请你输入决定，输入 `y` 才记录。第一次设置时模型通常还没锁定（向导不锁定模型，默认的 `opus-latest` 要 `clo model refresh`，直连 Anthropic 要 `clo model lock --provider anthropic`），这时向导只说一句，把 D3 留到以后；锁定之后 `clo ack d3 <决定>`，或在终端里运行 `clo mode live` 按提示填写（见“模型”里的“D3 按接收方组合记录”）。
7. 停在 dry-run，列出还要你自己做的事：`ack identity`、`ack q0`、对话 Key 和 `model refresh`、Key 的每日限额（或 Anthropic 的 `ack hard-cap`）、锁定之后的 D3、`mode live`，然后在每个群里 @可洛 发 `/clo notice`（或你本人告知后 `group notice-done`）。

它只在终端里运行（没有终端就拒绝），live 下也拒绝。不运行 sudo，不记身份、Q0、告知和硬上限。**Windows 上：** `.\scripts\clo.ps1` 把控制台的输出经管道交给 PowerShell，控制台看不到终端，所以向导拒绝运行，D3 也不会在 `mode live` 时问，照下面的步骤逐条运行命令。

### 2. 填 `.env`

用编辑器在本机填。**不要把这些值贴到聊天里，也不要写进配置或命令行。**

| 键 | 什么时候要 |
|---|---|
| `CLO_QQ_APP_ID` | 启动就要 |
| `CLO_QQ_APP_SECRET` | 启动就要 |
| `CLO_CHAT_API_KEY` | 只有 live 要。这是 OpenRouter Key，在用的接口是 OpenRouter 时，`clo start` 只把它交给可洛进程（进程里的名字是 `OPENROUTER_API_KEY`） |
| `CLO_SEARCH_API_KEY` | 只有把搜索接口选成 `openrouter-sonar`、又要 live 时要。单独建一个 OpenRouter Key（Key 上要允许 Perplexity 的模型），不能和 `CLO_CHAT_API_KEY`、`CLO_TEST_API_KEY` 等 `.env` 里别的 Key 相同，设好它自己的每日限额，`budget.searchKeyDailyLimitUsd` 写同一个数。`clo start` 只在这个搜索接口打开时把它交给可洛进程（名字是 `CLO_SEARCH_KEY`），搜索接口是 `perplexity-search` 时不交 |
| `CLO_TEST_API_KEY` | 只有付费探测要（`q5-probe.ps1`）。单独建一个 OpenRouter Key，日限额不高于这次探测的上限。机器人不用它，`clo start` 也不把它交给可洛进程 |
| `CLO_ANTHROPIC_API_KEY` | 只有在用的接口是 Anthropic 时要：`clo ack hard-cap` 和 live 都要它。放在专用的非默认工作区里。`clo start` 只把它交给可洛进程；用 Anthropic 时可洛进程拿不到 OpenRouter 的 Key |
| `CLO_TEST_ANTHROPIC_API_KEY` | 只有 Anthropic 的付费探测（`q5-anthropic.ps1`，Linux 上 `scripts/q5-anthropic.sh`）要。第 1 套计划跑通过一次（2026-12-03），第 2 套（`--plan 2`）跑通过一次（2026-12-04，一次样本），见 `DEPLOYMENT.md`。放在另一个专用的探测工作区里。机器人不用它，`clo start` 也不把它交给任何进程 |
| `CLO_SEARCH_PERPLEXITY_API_KEY` | 只有把搜索接口选成 `perplexity-search`（直连 Perplexity 的 Search API）时要。这个接口可以 live（你 2026-12-05 定的），机器人在测试群里用它跑过一次（2026-12-09，一次样本），真实群没有跑过；付费探测跑过一次（2026-12-03，一次样本）。不能和 `.env` 里别的 Key 相同。Perplexity 没有按 Key 的限额，也读不到用量，它那边唯一的兜底是关闭了自动充值的预付余额，用 `clo ack search-cap perplexity-search` 声明。`clo start` 只在这个搜索接口打开时把它交给可洛进程（名字是 `CLO_SEARCH_KEY`），那时不交 `CLO_SEARCH_API_KEY` |
| `CLO_ALERT_WEBHOOK_URL` | 可选，默认不填。你自己的故障 webhook 地址（https），`clo alerts push` 把新告警的种类和时间发过去，见“告警和故障 webhook”。地址里常带令牌，所以按密钥对待：程序不打印、不记日志，也不交给可洛进程。只做了离线测试 |
| `CLO_TEST_PERPLEXITY_API_KEY` | 只有 Perplexity Search API 的付费探测（`scripts/perplexity-probe.sh`，Windows 上 `perplexity-probe.ps1`）要，它跑过一次（2026-12-03，一次样本）。单独一个 Key 隔不开花费：同一个 Perplexity 项目下的 Key 花的是同一份预付余额。机器人不用它，`clo start` 也不把它交给任何进程 |

### 3. 改 `config.json`

- `qq.enabled` 改成 `true`。
- `qq.appId` 填和 `CLO_QQ_APP_ID` 相同的 AppID，不一致就拒绝启动。
- `budget.keyDailyLimitUsd` 写成你在 OpenRouter 上设的限额，两边要相同。不同时 `mode live` 报 `key_limit` 拒绝，运行中读 Key 时告警 `key_limit_mismatch`。真正挡住请求的是 OpenRouter 上的限额。

`mode` 保持 `dry-run`，只能用命令切到 live。之后再手改 `config.json`，要运行 `.\scripts\clo.ps1 apply` 才生效。它生成的 `.runtime/clo/effective.json` 和系统提示词不要手改。旧配置里的 `runtime`（只能是 `"own"`）、`gatewayPort`、`privacy.replaceSystemPrompt`、`claudeModel.cacheRetention` 可以删掉：后三个已经不起作用（`gatewayPort` 只剩 `clo start` 查旧 Gateway 这一个用处，`cacheRetention` 写的话只能是 `short`），doctor 会提醒一句。

### 4. 把机器人加进群，打开权限

在 QQ 里把机器人加进测试群。平台 FAQ（读文档得到，当时读的是 2026-10-21 更新的版本）写的是：个人主体的机器人，创建者可以直接把它加进自己是群主或管理员的群。具体的按钮在哪，我们没有记下来，以 QQ 和 q.qq.com 上看到的为准。

“开发体验用户”是管理端“开发设置”里的一张名单，FAQ 说的是给人私聊用的。可洛对私聊只回一句固定的“暂未支持私聊”（2026-12-24 起；你 2026-12-25 说在 `v1.0.1-rc8` 上试过、通过，凭记忆，没有日志），所以这一步不用设它：我们在一个测试群里观察到，没有列入这张名单的群友 @ 能到达，也看得到回复。真实的群没有试过。

然后请**群主**打开两个开关（入口在群成员名单点机器人头像，或者群机器人选项里的管理按钮）：

- **获取群内全部消息：** 必须开。关着时只收得到 @，点名、插话、追问和上下文都不工作。
- **主动发言：** 也请打开，这是最初测试步骤的做法。我们在一个测试群里观察到它关着时，被动回复不带 @ 的消息也成功了，而可洛的回复都是被动回复；但这只测过一次，所以不把它当作可以不开。

机器人的 QQ 号只是管理员、由群主事后打开，这条路径在测试群里可行，真实群没有试过。

### 5. 启动 dry-run，采集 ID

dry-run 不调用模型，也不发消息。

```powershell
.\scripts\start.ps1                              # 先跑 doctor，不通过就不启动。窗口隐藏，不监听端口
.\scripts\status.ps1                             # 连上 QQ 要等一会儿，看“连接：已连接”和 READY 用户名
.\scripts\clo.ps1 targets arm --minutes 5        # 趁群里安静时做。然后你本人在群里发一条消息
.\scripts\clo.ps1 targets list --reveal          # 输出别贴到聊天里
.\scripts\clo.ps1 group add 测试群 --id <群ID>
.\scripts\clo.ps1 owner add 测试群 --id <成员ID>
.\scripts\clo.ps1 targets clear
```

**更省事的做法：配对码（你 2026-12-17 定的；在真实服务器上用过一次（2026-12-17，rc4，一次样本）：码一次就对，群和 owner 加上了，她在群里回了“本群已加入……”和告知的提示；码错、过期、作废只做了离线测试）。** 可洛在运行、`status` 显示“心跳新鲜：是”时：

```powershell
.\scripts\clo.ps1 group pair 测试群              # 打印 6 位配对码，然后等着
```

用要当 owner 的那个 QQ 号，在要加的群里真实 @可洛（从成员列表里选她），发 `/clo pair <码>`。码对了，这个群和你（这个群的 owner）一起加进配置并生效，live 下也可以，不用切 dry-run、不用看 ID；live 下她在群里回一句“本群已加入，还没有告知群友……”。码不对她不回话（那个群还不在名单里）。码 10 分钟有效（`--minutes` 可以更短），只能用一次，输错 5 次作废，作废时有告警 `pair_code_spent`；Ctrl+C 放弃时码也作废。之后照常告知（`/clo notice`）。

采集只记 ID，不记正文和昵称，最多 15 分钟，只在 dry-run 下可用。“测试群”是你自己起的标签，真正起作用的是群 ID。**群友都能聊天，只有 owner 能管理。** 群 ID 和成员 ID 是两张表，不要混用。空的群列表表示全部关闭；没有 owner 的群不能 live。

**怎么认出自己的成员 ID：** `targets list` 只列 ID 和次数，没有名字和正文。采集期间别人说话也会多一行，`owner add` 也不核对你填的是谁。所以尽量趁群里安静时采集。出现多行时，你自己再发几条，再运行一次 `targets list --reveal`，选次数涨了的那一行。

选错了，别人就成了 owner，你反而没有管理权限。没有 `owner remove` 命令，要手改 `config.json` 里的 `qq.owner.groupMember`，再运行 `.\scripts\clo.ps1 apply`。这一步在 dry-run 下确认不了：owner 发 `/clo status` 不会回复。进入 live 后在群里发一次 `/clo status`，有回复才说明你是 owner。

**确认你的群能收到哪些消息：** 用只监听的工具，步骤见 [docs/q0a-guide.zh.md](docs/q0a-guide.zh.md) 开头的“从 README 第 5 步过来”。要先 `.\scripts\stop.ps1`，听完再 `.\scripts\start.ps1`：它和可洛进程用同一个 AppID，不会检查可洛进程在不在，两条连接同时开在真实 QQ 上会怎样没有测过。`.env` 不要重新复制。

### 6. 告知群友

准入群里的消息，部分会发给 OpenRouter 和模型提供方，连普通消息也可能要过一次判定。告知有两种做法（你 2026-12-11 定的，见 [DECISIONS.md](DECISIONS.md) 的“用户定的（2026-12-14，告知、D3、安装向导和运维）”）：

- **让可洛发：** 进入 live 之后，你（owner）在群里 @可洛 发 `/clo notice`。她用固定文字被动回复你这条消息，分两段，不经过模型，和别的回复走同一个出口（目标、内容规则、限额都照查）。文字按在用的对话接口和这个群的搜索状态选一套，在 [persona/group-notice-lines.zh.json](persona/group-notice-lines.zh.json)，**还是草稿，请你先看过再用**。文字里的型号名（`{primary}`、`{decision}`）由程序按在用的型号填进去，比如“回答用 Fable 5.2，判断要不要接话用 Sonnet 5.5”；型号不在型号表里就不发，只回那句“告知没有发出”，告警 `notice_unknown_model`。每一段都确认发出后，这个群才记为已告知；有一段没发出或结果不确定，就不记，你再发一次 `/clo notice`。一段都没发出、原因在本机时（比如命中内容规则、这一分钟的发送额度满了）她只回一句“告知没有发出，原因见本机 clo status。”；QQ 用错误码拒了第一段时（比如内容违规、群被停用、被动窗口过期）她什么都不再说，原因只记在本机
- **先看再发：** `clo group notice-show <群>` 打印现在发 `/clo notice` 时她会回的文字，一段一段的，不发送任何东西，dry-run 下也能用。用 `/clo notice` 告知时程序记下那段文字的标记（一个哈希，不是文字），以后文字改过，`clo status`、`clo group list` 和 `clo doctor` 会说；它只提醒，不清除“已告知”（你 2026-12-24 定的）。`v1.0.1-rc9` 之前告知的群没有这个标记，显示“当时发的文字没有记下来”。只做了离线测试。
- **你自己告知：** 长草稿在 [persona/group-notice.zh.md](persona/group-notice.zh.md)，发之前按里面的说明改。告知完记录一下：

```powershell
.\scripts\clo.ps1 group notice-done 测试群
```

还没告知的群，`mode live` 不再拒绝（你 2026-12-14 定的“未告知的群只回 /clo notice”）：live 下这个群只回 owner 命令和 `/clo notice`，别的消息（包括 @ 她和危险的话）都不回答、不调模型，也不进上下文；有人 @ 她时 `status` 里会有一条告警 `notice_pending_addressed`。有人真实 @ 她或回复她时，她回一句固定的提醒：“本群还没有告知群友，我暂时不能回话。请本群的 owner @我 发 /clo notice 告知。”每个群 10 分钟内最多一句，暂停时不发（你 2026-12-17 定的，只做了离线测试）。dry-run 下什么都不发，`/clo notice` 也不发。

**限制：** 发出的告知不等于群友同意（D5 还没定）。新进群的人看不到它：告知过的群里，每个人第一次 @ 她（或回复她、叫她名字被判定要回）时，回复末尾会多一行提示（文字也在上面那个文件里，也是草稿），之后不再加。谁已经看到过这一行，记在 `clo.db` 里，只有群和成员 ID 加盐算出的哈希，没有原始 ID、昵称和正文；不想要这一行可以 `clo group set <群> --member-line off`。换对话接口、打开或换搜索接口、打开这个群的搜索或看图时，告知记录和这份名单一起清除，要重新告知。这些只做了离线测试，没有在真实 QQ 上发过。

### 7. 填 Key，锁定模型

把 `CLO_CHAT_API_KEY` 填进 `.env`。**可洛进程的环境在启动时固定**，dry-run 启动之后才填的话，要先停再启，否则 `mode live` 报 `gateway_key`。

```powershell
.\scripts\stop.ps1
.\scripts\start.ps1
.\scripts\clo.ps1 model refresh                  # 读目录，解析并锁定型号。不调用模型
```

仓库里的 `versions.lock.json` 已经带一份锁定。目录上的型号变了时，`refresh` 会要求你加 `--qq-platform-notified`，涨价时要加 `--confirm-price`，见“模型”。要直连 Anthropic 的话，见“模型接口”。

### 8. 确认三件事，进入 live

先等刚重启的可洛进程连好：运行 `.\scripts\status.ps1`，看到“连接：已连接”再往下走。**只看 READY 用户名不够**，它可能是上一次启动留下的。

没连好时 `mode live` 会拒绝，报 `gateway_key` 或 `heartbeat`。`gateway_key` 的提示说要先停再启，你刚重启过的话**不用照做**，再等一会儿重试就行，反复重启反而可能碰上“排错”里的崩溃保护。以前在 OpenClaw 运行时的 mock 上试过，从启动到能进 live 用了约 80 秒和约 270 秒，两次机器都很忙，只能参考；这一版没有量过，真实 QQ 上也没有量过。

```powershell
.\scripts\clo.ps1 ack identity                   # 先看 status 的 READY 用户名，确认是你的机器人
.\scripts\clo.ps1 ack q0                         # 你确认已经看过自己的群能收到什么
.\scripts\clo.ps1 ack d3 "<你的决定>"            # QQ 协议 §4.2 的决定，见“内容规则和平台规则”。程序不替你判断
.\scripts\clo.ps1 mode live
```

`mode live` 会逐条检查预算、目标、Key 限额、对账、心跳、运行中的可洛进程是否拿到了这个 Key、身份、Q0、D3、内容策略、doctor，不满足就列出来并拒绝。还没告知的群不拒绝，`mode live` 把它们列出来：live 下它们只回 owner 命令和 `/clo notice`（见第 6 步）。D3 没有记录时它一定拒绝，也不会去访问 OpenRouter。**D3 也可以在这一步填：** 在终端里运行 `mode live` 时（Linux 和服务器版，不经管道），D3 没有记录就先显示 §4.2 要点，请你输入决定，回显后输入 `y` 才记录，然后照常逐条检查；直接回车或别的回答都不记录。`clo upgrade` 收尾时 D3 没有记录也这样问。没有终端时（systemd、管道、Windows 上的 `clo.ps1`）不问，照旧拒绝。这只做了离线测试。以前日预算低于一次必答预留时报 `daily_hold`；2026-12-21 起当天已花的没到线就放行，这一项去掉了。退回：`.\scripts\clo.ps1 mode dry-run`，不用重启。它先切到 dry-run 再改配置，后面出错时会说“已经进入 dry-run”，这时机器人已经不调模型、不发送。

这里和命令输出里的几个编号：**Q0** 是只监听、不回复的实测，看你的群能收到什么（见 [docs/q0a-guide.zh.md](docs/q0a-guide.zh.md)）；**D3** 是 QQ 协议 §4.2（模型资质）的决定；**D5** 是告知和同意的决定，包括每个群是否打开显示名开关。

进入 live 后，先在群里 @ 她一次，看有没有回复，再看 `status` 的花费。点名和插话要单独打开，见下一节。

live 之后手改 `config.json` 再 `clo apply`：新群没有 owner、或确认项是空的，一律拒绝；新群没告知不拒绝，它只回 owner 命令和 `/clo notice`。要加群，先 `clo mode dry-run`，改好再 `clo mode live`；或者用上面的配对码，live 下也可以。live 时去掉最后一个群也会被拒绝，要先退回 dry-run。

## 日常使用

下面的 `clo` 都是 `.\scripts\clo.ps1`。不带参数运行它会列出全部命令。

```powershell
.\scripts\start.ps1      # 先跑 doctor，不通过就不启动
.\scripts\status.ps1     # 模式、存活、暂停、今日花费、告警
.\scripts\doctor.ps1     # 检查，不改配置和密钥；会在 .runtime 下写缓存文件
.\scripts\stop.ps1       # 只停本项目记录的进程，核对启动时间和命令行后才动手

.\scripts\clo.ps1 pause --all                    # 全局暂停，固定句也不发
.\scripts\clo.ps1 resume --all
.\scripts\clo.ps1 pause --group 测试群
.\scripts\clo.ps1 resume --group 测试群
.\scripts\clo.ps1 resume --interject             # 解除因平台违规两次造成的插话暂停
.\scripts\clo.ps1 group set 测试群 --interject on --name-mention on
.\scripts\clo.ps1 group set 测试群 --follow-up on       # 追问不用再 @，见“追问不用再 @”
.\scripts\clo.ps1 group set 测试群 --tone 风趣          # 她在这个群更爱开玩笑，见“稳重和风趣”
.\scripts\clo.ps1 group set 测试群 --display-names on   # 先告知这个群，见“数据和隐私”
.\scripts\clo.ps1 group set 测试群 --images on          # 看图，先回 dry-run，打开后要重新告知，见“看图”
.\scripts\clo.ps1 group list
.\scripts\clo.ps1 group notice-show 测试群          # 看 /clo notice 会发什么，不发送
.\scripts\clo.ps1 budget show
.\scripts\clo.ps1 status --ack                   # 把列出的告警标记为已读（文字只列最新 20 条）
.\scripts\clo.ps1 alerts list                   # 全部未读告警；--all 连已读的
.\scripts\clo.ps1 alerts ack 12 13              # 按编号标记；也可以 --kind send_uncertain 或 --all
.\scripts\clo.ps1 alerts push                   # 把新告警发到故障 webhook（没配就什么都不发）
```

群里的 owner 也可以发 `/clo pause`、`/clo resume`、`/clo status`，回复只有一句，不含费用和模型（`/clo status` 也说本群告知了没有）。`/clo usage` 谁都能发，回今天各层剩余的百分比和搜索次数（见“费用”里的“查剩多少”）。owner 发 `/clo notice` 是让她发群告知（见第 6 步）。owner 还可以发 `/new`、`/reset`、`/stop`。普通成员发这些没有效果。只有首词像命令名（`/` 后面是字母开头的词）才算命令，其他以 `/` 开头的话（比如 `/usr/bin 是什么`）当普通文字，owner 发的也一样；带危险词的话不算命令。这些只用模拟环境验证过。

`clo resume` 只接受上面这几种写法和不带参数，其他写法什么都不恢复。

**判断是否真的在运行：** 看 `status` 里的“判定存活”：进程在，并且心跳在 90 秒内。不要看 `/readyz`，它受通道状态影响。

### 查她为什么没回、钱花在哪

只读，可洛运行时也能用。`clo why` 的列表你在服务器上用过几次（2026-12-24），输出正常；`clo why <编号>` 的每一种说明和 `clo report`（包括下面的普通消息、引用和 `--cost`）只做了离线测试。

- `clo why`：列出最近 20 条消息，新的在最下面。每行有编号、时间、群、种类、结果和花费。编号从最新的一条往回数，1 是最新的；行尾方括号里的标记不会变。
  - `clo why --unanswered`：只看 @ 她、回复她、叫到名字但没有回答的。
  - `clo why --group <群>`、`clo why --n 50`：只看一个群，或多看几条（最多 200）。
- `clo why <编号或标记>`：看那一条的经过，包括判定、搜索、看图、模型用时和用量、发送、费用、告警。能处理的会写下一步运行什么。
- `clo report`：最近 7 天的统计，`--days` 可以改（默认最多 14 天）。包括花费（按用途、群、种类、天）、回复了多少、没回答的原因、每条回复的花费和用时、token 和缓存、搜索、图片、告警。设了月度预算时，还有本期已花多少、照现在的速度到期末约多少。
  - **普通消息各停在哪一步：** 每个群一段，数没有 @ 她、也没有回复她的消息：没有处理、被开关或时段或次数或额度挡下、判定模型说不用回、主模型没说话或没有确认发出、接了话。数的是消息条数；她实际说了几次、判定了几次不一样时写在括号里。想知道她为什么不插话，看这里。每条只记拦下它的那一步，所以这不是通过率。
  - **引用：** 被引用的话找到了几次，是按哪一种找法找到的。
  - `clo report --cost`：只看费用拆分，都是本机估算：每种回答平均多少钱、分别花在输入和输出的哪一部分；离上一次回答多久时读到了提示词缓存；花了钱但没有确认发出回复的有多少。平均只算有实际花费的回合，按预留额算的另写；带内联搜索的回合，超出回复那份预留的部分会加回来。

要知道的：

- 没通过准入检查的消息不留记录，查不到原因：群不在名单里、私聊（只回一句固定的话，日志里有一行 `dm_notice`）、机器人发的、QQ 已关闭。断线和停机期间的消息也没有记录。
- 消息记录默认保留 14 天（`retention.eventDays`）。
- 对话接口是 Anthropic 时，金额是本机估算，可能和 Anthropic 控制台的账单有出入。
- 不显示消息内容、搜索词、群友名字和原始 ID。

**她记得多少、收没收到普通消息：** `clo status` 写着可洛进程什么时候启动的（她记得的群聊只从那时算起；`/new`、`/reset` 清空那一个群，群里 2 小时没有回合时她自己说过的话也会清掉），每个群还有一行最近一条普通消息和最近一次回答的时间。打开了插话、点名或追问、7 天里收到至少 3 条 @ 却没有一条普通消息的群，`clo doctor` 会提醒（`group_reach`）：群主多半没有打开“全量消息”。程序读不到这项设置，这是推断；群主关掉之后，最多要 7 天才会提醒，看 `clo status` 的那一行更快。只做了离线测试。

### 追问不用再 @

你 2026-12-24 定的。**在真实 QQ 上试过一次（2026-12-25，`v1.0.1-rc10`，你说三种情况都通过，没有日志）：** 接着问会答，“好的谢谢”和转头跟别人说话时不出声。样本很少，判得准不准还要多看几天；次数用完、额度用完、出错和危险的情况只做了离线测试。建议先只在测试群开。

```powershell
.\scripts\clo.ps1 group set 测试群 --follow-up on     # live 下也可以，不用重启；off 关掉
```

- **怎么用：** 她在群里回答你之后 3 分钟内，直接接着说就行，不用再 @，也不要引用谁的话。每句先由判定模型看是不是在接着问她，是才回答。
- **什么时候要重新 @：** 过了 3 分钟；已经连着 3 次；判定说有一句不是在问她；她自己选择不说话；她重启过，或者 owner 发过 `/new`、`/reset`、`/stop`。
- **不看的：** 引用了消息的、@ 了别人或所有人的、只有表情或一个字的、碰到本地规则的。这些按普通消息处理，不影响你下一句。
- **她会不出声：** 判错了、出错了、额度或次数用完了，都不说话，也不发“没答上来”那种固定句。`clo why` 能看到是哪一种，`clo report` 每个群有一行追问的合计。
- **只在群主开了“获取群内全部消息”的群里起作用。** 没开时，不带 @ 的话到不了她。打开时命令会告诉你这个群收没收到过这样的消息。
- **钱和次数：** 每句要买一次判定，回答照常花钱，都算在“点名”那一层。每群每小时 12 次判定和叫名字共用，每人每小时的回答次数和 @ 共用。
- **多发给模型的：** 判定追问时，除了近期发言，还把她那次回答的开头和结尾（共 240 字以内）发给判定模型。打开不清除“已告知”，但告知文字里多了一句说明，建议再发一次 `/clo notice`。
- **图片不读。** 联网搜索只有用内联搜索（`anthropic-web-search`）、这个群又打开了搜索时才会用。
- **已知的限制：** 她的回答还没发完时就接着说的那一句，会当成普通消息。她刚回答完你，你转头和别人说话，可能被当成在问她，也可能反过来；多常见不知道。

### 稳重和风趣

你 2026-12-25 定的，起因是群友说她不好玩。**只做了离线测试**：好不好笑、合不合适，要在群里看。

| 群的设置 | 她什么样 |
|---|---|
| 稳重（默认） | 一本正经的冷幽默，第一次说话就可以有，一句就收 |
| 风趣 | 在冷幽默上再加接梗、陪玩、荒唐问题短短地荒唐回去 |

```powershell
.\scripts\clo.ps1 group set 测试群 --tone 风趣     # live 下也可以，不用重启；--tone 稳重 换回来
```

- **冷幽默所有群都有，没有开关。** 换语气不清除“已告知”，也不用重新记录 D3。
- **规则排在幽默前面。** 有人难过、有危险，或认真问医疗、法律、钱的事，她不开玩笑；不拿长相、身材、性别、地域、信仰、政治、色情逗人；正经问题先答对。
- **程序只保证一部分：** 危险短表命中的、被判断为有危险的、命中本地规则的消息，不会带上“风趣”那段文字；说过这种话的人，之后一小时内在这个群说的话也不带；引用的那句在危险短表里时也不带。别的场合靠她自己判断，不能保证每次都对。建议先只在测试群开。
- 风趣的群每次回答多发一小段文字给模型，多花一点钱。
- 她也会答得更短：QQ 里不显示 Markdown，所以她不写表格和加粗，漏出来的表格、分隔线和简单标签，程序会清掉；一两句能答清的就只写一两句。

### 告警和故障 webhook

`clo status` 只列没标记的告警，文字里最多列最新 20 条，更早的写一句“另有 N 条”；`--json` 和 `clo alerts list` 列全部。`clo status --ack` 只标记它列出的那些，`clo alerts ack` 按编号、按种类或全部标记，标记时才存在的才算，之后新来的不会被顺带标记。标记过的 14 天后删，没标记的 90 天后删。

**故障 webhook（可选，默认关，只做了离线测试）。** 你 2026-12-11 同意加，2026-12-14 定了地址放 `.env`（见 `DECISIONS.md`）。在 `.env` 里填 `CLO_ALERT_WEBHOOK_URL`（https），`clo alerts push` 就把上次推送之后的新告警按种类各发一次 POST，正文只有 `{"kind":"…","at":"…"}`：没有 ID、群和成员的编号、正文、Key 或服务方文字。一次最多 10 种，更多的只再发一条 `alerts_truncated`。对方返回 2xx 才记下推到哪里，失败了下次重发，已经发出的种类可能重复。推送不会把告警标记为已读。这是一个新的外发通道，它把“出了什么种类的故障、什么时候”告诉你选的那个服务。没填地址就什么都不发。程序只对本机的模拟接收端测过，没有发到任何真实地址；你现在也还没有接收端。

- **开发目录**：只在你运行 `clo alerts push` 时推送，不会自动运行，也不创建计划任务。可洛进程死掉时没人报告。
- **服务器版**：`clo install --alert-webhook` 另装 `clo-qq-alert.service` 和 `clo-qq-alert.timer`，每 5 分钟运行一次 `clo alerts push`，`clo-qq` 服务进入 failed 时（systemd 放弃重启：拒绝启动的退出码，或到了重启次数上限）也立刻运行一次。每次运行还看一眼服务：服务是 failed 时加一条 `bot_failed`，服务在运行但心跳连续两次停在同一个过期值时加一条 `bot_down`，每次故障各一条。普通的崩溃重启不触发 OnFailure，靠的是这个检查和下次启动写的告警。`--no-alert-webhook` 删掉它们，`clo uninstall` 一起删；这两个单元和服务单元一样指向 `current`，`clo upgrade` 不用动它们，`clo install --move` 照原样重写。`clo install` 不读 `.env`，不知道你填没填地址。这部分只在模拟的 systemctl 上测过，没有在真实的 systemd 252 上跑过。

### 日志轮换

可洛进程每小时（和启动时）检查一次 `.runtime/logs/` 的两个日志：`events.jsonl` 超过 10 MB 或第一条记录早于 `retention.logDays`（默认 30 天）时换成 `.1`，最多留 5 份；`gateway.log` 超过 20 MB 时换成 `.1`，最多留 3 份。最后写入早于 `retention.logDays` 的旧份删掉。可洛进程不运行时不轮换。只做了离线测试，没有在跑几个月的机器上看过。

### 配置项

**看和改（你 2026-12-21 定的，只做了离线测试）：** `clo config show` 列出每一项现在的值（没写的写“未写，默认 …”）和它是什么意思，`clo config show budget` 只看一节。`clo config set <项> <值>` 改一项，`clo config unset <项>` 删掉一项用默认值，比如 `clo config set budget.monthlyUsd 90`、`clo config set search.perDay 30`。它先把原文件存成 `config.json.bak`，只改这一项，整份检查通过才写，然后自动 `apply`，运行中的可洛进程会读到，不用重启。模式、型号、搜索接口这些有自己的命令，`clo config` 只显示，改不了；群的开关用 `clo group set`。`config.json` 照旧可以手改，手改后要 `clo apply`。

| 项目 | 位置 | 默认 |
|---|---|---|
| 模式 | `mode`，只能用 `clo mode` 切到 live。记录在案的例外只有一个：服务器版的 `clo upgrade`（含 `--rollback`、`--continue`）把升级前的 live 放回去，而且要 `clo mode live` 的全部检查在切换之后重新通过（见“升级”一节和 `DECISIONS.md` 的“用户定的（2026-12-11，`clo upgrade`）”） | `dry-run` |
| 允许的群 | `clo group add` | 空。空表示全部关闭 |
| 把群友显示名发给主模型 | 每群一个，`clo group set <群> --display-names on\|off`，不用重启 | 关。新加的群也是关。开之前先告知这个群 |
| 语气 | 每群一个，`clo group set <群> --tone 稳重\|风趣`，不用重启 | 稳重。见“稳重和风趣” |
| 追问不用再 @ | 每群一个，`clo group set <群> --follow-up on\|off`，不用重启 | 关。只在开了全量消息的群里起作用，见“追问不用再 @” |
| 看图 | 每群一个，`clo group set <群> --images on\|off`，live 下不能打开 | 关。打开后这个群要重新告知，见“看图” |
| 看图另外允许的 QQ 图片域名 | `images.hosts`，用 `clo config set` 改 | 空，只用内置的两个域名 |
| 管理员 | `clo owner add` | 空。没有 owner 的群不能 live |
| 主模型 | `claudeModel`（直连 Anthropic 时型号在 `providers.anthropic.models.primary`） | `opus-latest`，解析后固定成具体型号。可以换成 Claude 5.x 的别的型号，见“模型” |
| 提示词缓存 | `claudeModel.cacheRetention`（旧配置里的，模板里已经没有） | 不用写。程序总是发 5 分钟的缓存标记，预留按短缓存的写入价算，这一项不改变发送和预留。旧配置里留着也接受，但只能是 `short`，写别的值 `clo apply` 拒绝；doctor 提醒一句可以删掉（用户定的，2026-12-14） |
| 判定模型 | `decisionModel`（直连 Anthropic 时型号在 `providers.anthropic.models.decision`） | `anthropic/claude-haiku-5.5` |
| 日预算 | `budget` | 本地 $2.5/上海日 |
| 用量提醒的线 | `budget.warnAtPercent` | 80（今日额度的百分之几），0 关掉，1–99（你 2026-12-24 定的，见“费用”） |
| 月度预算 | `budget.monthlyUsd`、`budget.monthResetDay` | 模板 $90，每月 1 号重置；不写 `monthlyUsd` 就每天固定按 `dailyUsd`（你 2026-12-21 定的，见“费用”） |
| 搜索次数 | `search.perDay`、`search.perAnswer` | 每天 20 次，没有上限；每次回答 2 次（内联搜索 5 次），只能调低 |
| 每人每小时的次数 | `limits.repliesPerPersonPerHour`、`limits.picturesPerPersonPerHour`，用 `clo config set` 改 | 回答 20 次（看图的也算在内），看图 10 次，按整点重新算。叫名字另受每群每个钟点 12 次判定的限制（写死，全群共用），超过后静默，调高这一项不会改变它（你 2026-12-22 定的；以前写死 10 次和 5 次） |
| 插话 | `interject`，再按群打开 | 每群默认关。开了之后冷却 8 分钟，6 次/时，8 次/天 |
| 免打扰 | `quietHours` | 23:00–08:00，只影响插话 |
| 日志保留 | `retention.logDays`（可选） | 30 天，见“日志轮换” |
| 价格抓取 | `prices.fetchCron`（只在直连 Anthropic 时用） | `"default"`：每天上海时间 4 点的某一分（分钟按安装固定）。`""` 关掉；也可以写五段 cron 表达式（上海时间，分钟只能是一个数，所以一天最多 24 次）。默认时间是你 2026-12-15 确认的（“都按你的建议”）。见“模型接口”里的“价格” |

### 模型

```powershell
.\scripts\clo.ps1 model show
.\scripts\clo.ps1 model refresh                  # 读目录，解析并锁定
.\scripts\clo.ps1 model check                    # 只检查，不改
.\scripts\clo.ps1 model set-primary <id> --qq-platform-notified
.\scripts\clo.ps1 model set-decision <id> --qq-platform-notified
```

- **能用哪些型号（只做了离线测试）：** Claude 5.x 的 Fable 5.2、5.1、5，Opus 5.5、5，Sonnet 5.5、5，Haiku 5.5，主模型和判定模型各选一个（你 2026-12-15 定的，见 `DECISIONS.md`）。程序按型号 ID 的前缀认出型号线，每个型号怎么发请求写在型号表里（`src/clo-plugin/lib/core/providers/modelLines.js`），表里没有的不发。4.x 和更早的型号拒绝，Mythos 拒绝（只对通过验证的组织开放），新出的型号要先加进型号表。默认的 Opus 5.5 和 Haiku 5.5 以外，别的型号的请求格式没有真实试过。
- **换型号（OpenRouter）：** 改 `config.json` 的 `claudeModel.id`（选择器 `fable-latest`、`opus-latest`、`sonnet-latest`、`haiku-latest`，或 `anthropic/claude-sonnet-5.5` 这样的具体型号）和 `decisionModel.id`（只能写具体型号），需要时一起改 `effort`、`maxTokens`；运行 `model refresh`（或 `set-primary`、`set-decision`），按提示加 `--confirm-price`、`--qq-platform-notified`；再停下、启动可洛进程。只改配置不生效：`clo apply` 发现配置和锁定不一致就拒绝，`clo mode live` 也不过。
- **换型号（直连 Anthropic）：** 改 `config.json` 的 `providers.anthropic.models.primary` 和 `.decision`（形如 `claude-fable-5-2`），需要时改 `claudeModel`、`decisionModel` 的 `effort`、`maxTokens`；运行 `model lock --provider anthropic --confirm-price`（启用 QQ 时加 `--qq-platform-notified`）；再停下、启动可洛进程。
- **思考和 `effort`：** Fable 和 Opus 5.5 关不掉思考：做判定模型时 `effort` 不能是 `none`，要写 `low`、`medium` 或 `high`，`maxTokens` 至少 2000，判定会贵一些。别的型号做判定模型时 `effort` 写 `none`，发成关思考加 effort low（Sonnet 5.5 用 `between_tools` 关，其他用 `disabled`）。走 OpenRouter 时 Sonnet 5.5 的判定不接受 `none`（OpenRouter 怎么转这个值没有核实）。直连 Anthropic 时，主模型的 `effort` 是 `xhigh` 或 `max` 而 `maxTokens` 低于 64000，`clo apply` 提醒一句（思考可能占满输出），不拒绝。直连 Anthropic 时 `key_valid` 会读型号信息：判定模型是 Sonnet 5.5 时要读到 `between_tools` 这一项，接口说明里没有它，读不到就不过，这是已知限制。**所以 Sonnet 5.5 现在不能当判定模型（两种接口都进不了 live），做主模型不受影响。** 要用它当判定模型，得先做一次小的付费探测，现在不做（你 2026-12-15 确认的，原话“都按你的建议”，见 `DECISIONS.md` 的“用户定的（2026-12-15，型号、价格和 D3 的几项建议）”）。 主模型的 `effort` 在两种接口上都不能是 `none`。
- 只接受目录里存在的 `anthropic/` 具体型号，不接受 `openrouter/auto`、`:suffix` 和 `~` 别名，没有 fallback。
- 选择器解析成目录里这条型号线的最高版本。新版上架不会自动切换，`refresh` 才切换；新版不在型号表里（比如新的大版本）就拒绝，要你写具体型号。目录里要有这条线的别名行（`~anthropic/claude-<线>-latest`）才能核对，除 Opus 以外有没有这一行没有核实过，没有就拒绝。
- 启用 QQ 时，**任何模型变更**都要加 `--qq-platform-notified`，表示你已向平台报告（§4.2）。
- **换型号也清除告知（你 2026-12-15 确认的，原话“都按你的建议”，见 `DECISIONS.md` 的“用户定的（2026-12-15，型号、价格和 D3 的几项建议）”）：** `/clo notice` 的文字里写着在用的型号名（比如“回答用 Opus 5.5，判断要不要接话用 Haiku 5.5”），所以在用的主模型或判定模型换了，`model refresh`、`set-primary`、`set-decision` 和 `model lock --provider anthropic` 都清除每个群的“已告知”（包括 `/clo notice` 的记录和提示过的成员名单），和换接口一样，要重新告知。只是价格变了、型号没变的，什么都不清。live 下换型号被拒绝，先 `mode dry-run`。只做了离线测试。
- **D3 按接收方组合记录（你 2026-12-15 定的，只做了离线测试）：** 组合是对话接口（和它的地址）、主模型、判定模型和搜索接口（和它的型号、地址），按锁定的模型和真正会用的搜索接口算。D3 只能在组合定下来以后记录（你 2026-12-15 确认的，原话“都按你的建议”，见 `DECISIONS.md` 的“用户定的（2026-12-15，型号、价格和 D3 的几项建议）”）：模型还没锁定、或 `config.json` 的模型和锁定的不一致时（直连 Anthropic 也一样，`config.json` 里写着型号也要先 `clo model lock --provider anthropic`），`clo ack d3` 拒绝，终端里也不问，先锁定模型（`clo model refresh` / `clo model lock …`）再记录。记录只记在记录那一刻的组合下；同一个组合再记一次就换掉那个组合原来那条。换型号、换接口、打开、换或关掉搜索（关掉搜索也算换组合，你 2026-12-15 定的）、`clo upgrade` 接收方变了时，原来那条留在原来的组合下；换到的组合以前记录过，那条照样适用，不再问；没记录过就没有 D3，要重新 `clo ack d3`（在终端里运行 `clo mode live` 也会问）。live 下关搜索、而没有搜索的组合没有记录时：在终端里会请你输入，没有终端就先切到 dry-run 再关。算不算有 D3 只看现在这个组合有没有记录：`config.json` 里手改的 `acks.d3` 不算数（它不是哪个组合的记录），`clo status`、`clo d3 list`、doctor、`clo apply`、`clo start` 和 `clo mode live` 都这样算。改了 `config.json` 的模型还没 `clo model refresh` 时组合定不下来，这时没有 D3，原来的记录还在，改回去或锁定之后照样适用。以前的版本只记了一句 `acks.d3` 的，下次 `clo mode live` 或换组合时记到它适用的那个组合下，定不下是哪个组合就清掉并告诉你。告知不按组合保留，照旧清除。`clo d3 list` 列出现在的组合、它有没有记录、每条记录和原话，`clo d3 forget <编号>` 删一条（live 下不能删现在这个组合的那条）；`clo status` 的 D3 一行写现在的组合。`clo move import` 照旧清掉所有 D3 记录（换了机器；你 2026-12-15 确认的）。
- 价格超过每百万 token 输出 $30，或同一型号涨价，要加 `--confirm-price`（第一次锁定一个型号、锁定时输出超过 $30 这两种是你 2026-12-15 确认的，原话“都按你的建议”，见 `DECISIONS.md` 的“用户定的（2026-12-15，型号、价格和 D3 的几项建议）”）。直连 Anthropic 时价格页抓到的涨价除外，它自动生效，只告警（见“模型接口”里的“价格”）。

### 模型接口

模型调用可以走 OpenRouter 或 Anthropic，同一时间只用一个。没有 `providers` 配置就是 OpenRouter，和以前一样。不会自动切换，也不会在失败后换另一个接口。**可洛本身在测试群里接过一次真实 Anthropic（2026-12-09，一次样本，三条消息，都发出，见 `DECISIONS.md` 的“平台实测得到的事实”），真实群没有跑过；在那之前真实 Anthropic 只有付费探测工具连过（第 1 套计划 2026-12-03、第 2 套计划 2026-12-04，各一次样本）。出错、拒答、上限用完的返回在真实接口上都没有见过。**

换到 Anthropic：

```powershell
.\scripts\clo.ps1 mode dry-run                    # 换接口和声明硬上限，都要在 dry-run、进程停着时做
.\scripts\stop.ps1
.\scripts\clo.ps1 provider add anthropic          # 只加配置，在用的还是 OpenRouter
# 在 .env 里填 CLO_ANTHROPIC_API_KEY
.\scripts\clo.ps1 model lock --provider anthropic --confirm-price     # 从 versions.lock.json 的价格表锁定，不联网
.\scripts\clo.ps1 provider use anthropic --confirm --qq-platform-notified
.\scripts\clo.ps1 ack hard-cap anthropic --kind workspace_monthly --usd 20 --prepaid-no-reload
# 按新的接收方重新告知各群：你本人告知后 clo group notice-done <群>，或 live 后在群里 @可洛 发 /clo notice；再 clo ack d3 "<你的决定>"
.\scripts\start.ps1
.\scripts\clo.ps1 provider show                   # 在用的接口、价格锁定、对账、上限和声明绑定的 Key
.\scripts\clo.ps1 mode live
```

- **换接口算一次模型变更。** 启用 QQ 时要加 `--qq-platform-notified`，表示你已向平台报告（QQ 协议 §4.2）。回复所需的消息换了接收方，所以它清除每个群的“已告知”（包括 `/clo notice` 的记录）；D3 换成这个组合以前的记录，没有的话你重新记录之后 live 才会通过；没重新告知的群在 live 下只回 owner 命令和 `/clo notice`。`/clo notice` 按在用的接口选文字；自己告知的话，长草稿里“消息发给谁”那一句要按在用的接口填。
- **只能用 `clo provider use` 换：** 它在 `clo.db` 里记下换到的接口。手改 `config.json` 的 `activeProvider` 和 `acks.provider`，`clo apply`、`clo start` 和 `clo mode live` 都拒绝，dry-run 和 live 下一样，因为那样会跳过上一条的报告和清除。改回去，再用 `clo provider use` 换。只用模拟环境验证过
- **什么时候拒绝换：** live 下；进程在跑，包括没有 PID 记录的；目标接口还没有锁定价格；启用 QQ 却没加 `--qq-platform-notified`；有判定熔断；还有预留中或未结算的记录；有付费暂停，下一条那四种除外。换回 OpenRouter 用 `clo provider use openrouter --confirm`，不需要硬上限声明。
- **从 OpenRouter 换走时一并解除的付费暂停：** `key_read_failed`、`residual`、`openrouter_key_limit`、`provider_fail` 这四种只有再读到 OpenRouter 的 Key 才会解除，`clo budget clear-pause` 也不管它们；Key 被作废、账户关了时，换接口是唯一的出路。所以从 OpenRouter 换到别的接口时，它们会被删掉，残差计数、余额探测、限额记录、连败计数和读 Key 的状态也一起清掉，换完只打印一行“换接口时已一并解除”，日志记一条 `paid_resumed`。**`residual` 说明 OpenRouter 的 Key 上有本机账本解释不了的花费，可能是 Key 泄露了；换走不会替你查。换之前先去 OpenRouter 上看这个 Key 的用量，有疑问就作废它。** `status` 在 `residual` 那一行说“没有命令能提前解除”，从 OpenRouter 换走是这句话的例外。其他付费暂停（比如 `usage_missing`、`crash_unsettled`）照样拒绝换。只用模拟环境验证过
- **硬上限声明（`clo ack hard-cap`）：** Anthropic 的 Key 读不到花费和限额，也没有按 Key 的每日限额，能拦住请求的只有工作区的月度花费上限和预付费余额。所以只接受这一种：专用的非默认工作区的月度上限（`--kind workspace_monthly`，`--usd` 写那个上限），加上关闭了自动充值的预付费额度（`--prepaid-no-reload`）。高于本地日预算的 31 倍时还要加 `--confirm`。声明绑定 `.env` 里当时那个 Key：之后换了 Key，`clo start` 拒绝启动，可洛进程启动时暂停付费（`status` 里的“硬上限未核实”），只有停下进程重新声明才解除。**这个上限只靠你的话，程序核实不了。出错的一天最多可能花到这个月度上限**，比 OpenRouter 的每日限额弱。
- **live 多查三项：** `hard_cap`（声明完整、能放下一次必答预留、绑定的就是现在的 Key）；`key_valid`（D3 记录之后，用这个 Key 读一次两个型号的信息）；`provider_rules`（这条接口进 live 的规则已经记在 `CLAUDE.md` 和 `DECISIONS.md`）。OpenRouter 的 Key 限额和对账两项这时不查。
- **型号和价格：** 只接受型号表里的具体型号（见上面的“模型”），默认 `claude-opus-5-5` 和 `claude-haiku-5-5`。接口不返回价格，`versions.lock.json` 里有手抄的价格表（8 个型号，2026-12-15 按价格页抄的），锁定从它来：第一次锁定要 `--confirm-price`，输出超过每百万 token $30 的（Fable）每次锁定都要，手抄表涨价后重新锁定也要。
- **价格（价格页抓取；手动读过一次真实页面，进程里的定时抓取只做了离线测试）：** 可洛进程按 `prices.fetchCron`（默认每天一次）读价格页的 Markdown（`https://platform.claude.com/docs/en/about-claude/pricing.md`），只用 GET，不带 Key，也不带任何群消息、ID 或你的信息。抓到的价格涨价、降价都自动生效，每个变了的型号记一条告警 `price_changed`，不要 `--confirm-price`（你 2026-12-15 定的“全部自动”）。只对已经锁定的型号生效；存在 `clo.db`，不改 `config.json` 和 `versions.lock.json`。读失败、页面格式不对、结果不合理（比如和锁定价、手抄表或上次抓到的价格差 3 倍以上）时整份不用，保留原来的价格，记告警 `price_fetch_failed`。**解析把价格读低了时本地估算会少算，直到你发现为止；Anthropic 那边的工作区月度上限不受影响。** 抓到的输出超过每百万 token $30 也自动生效，只告警（你 2026-12-15 定的，`price_changed` 里带 `above_ceiling`）；`clo model lock` 时超过 $30 仍要 `--confirm-price`。每次 `clo model lock --provider anthropic` 都清掉抓到的价格，下次抓取成功前按刚锁定的价格算。`prices.fetchCron` 写 `""` 关掉时，以前抓到的价格也不算，`clo prices fetch` 只能加 `--dry-run`。调用中途价格变了，按两个价格里贵的结算。启动时上次成功抓取已经超过一天（或从没抓过），1 到 5 分钟后补抓一次。解析器在开发容器里对真实页面读过一次（用 curl 经开发环境的代理取下页面，再离线解析，8 个型号和手抄表一致）。2026-12-15 在服务器上手动运行过一次 `bin/clo prices fetch --dry-run`（一次样本）：读到 8 个型号，和当时计费用的价格相同，试运行什么都没写。可洛进程里的定时抓取没有在真实网络上跑过，抓到的价格真的生效也没有见过。

```powershell
.\scripts\clo.ps1 prices show                    # 现在按哪份价格算钱、上次和下次抓取
.\scripts\clo.ps1 prices fetch --dry-run          # 现在读一次，只显示会改什么，什么都不写
.\scripts\clo.ps1 prices fetch                    # 现在读一次，读到的就生效
.\scripts\clo.ps1 prices fetch --dry-run --from-file page.md   # 解析一份存下来的页面，不联网
```
- **`status` 显示什么：** “模型接口：anthropic（anthropic）”；“价格：主模型按抓取的价格……”（或“按手抄表（锁定价）”，带上次和下次抓取）；“对账：不可用（本地估算）”；声明的核对没过时还有一行“硬上限未核实”。
- **不对账：** 花费只按价格（抓到的，或者手抄表）在本地算，真实数字以 Anthropic 控制台的账单为准，要你自己对照。服务方明确返回错误状态、又没有用量的请求记 0（408 以外的 4xx，和 500、503、529；你 2026-12-25 定的，那边会不会照样扣钱没有核实）。没有结算的记录（超时、断线、中止、缺用量）一直按预留额计入，直到你运行 `clo budget accept-unsettled`。付费暂停（`provider_fail`、`anthropic_*`）用 `clo budget clear-pause` 解除，原因还在就立刻再暂停。有未结算记录时，先 `accept-unsettled` 再 `clear-pause`。`provider_fail` 也会自己恢复，见“排错”那张表。

### 联网搜索

**只在一个测试群里试过。** 2026-12-03 在测试群发了 5 条消息：两条 @ 和一条点名触发了搜索，3 次都成功，各 5 个来源，每次 $0.007 到 $0.009，回复末尾的来源行只有网站名；一条 @ 判定为不搜，照常回答；一条普通消息没有回复。搜索失败、无来源、拒绝这些情况在真实 QQ 上都没有遇到过。每天 10 次用完在测试群见过一次：用完后的两条 @ 没有再买搜索判定，照常回答。真实群也没有跑过。在这之前，付费探测跑通过一次（2026-12-02，一次样本，探测工具直接发请求，不经过可洛进程、QQ 和账本）：型号相符，来源只出现在 `annotations` 里，`usage.cost` 有返回，比按锁定价算的多约 $0.001，原因不明。用户 2026-12-02 同意后，搜索打开时 `clo mode live` 不再一律拒绝，照常逐项检查。同一句固定输入，两次探测里搜索判定一次说要搜、一次说不搜，所以该搜的时候它可能不搜。设计和没有核实的地方见 [docs/search-contract.md](docs/search-contract.md)。

```powershell
.\scripts\clo.ps1 mode dry-run                    # 打开搜索要在 dry-run、进程停着时做
.\scripts\stop.ps1
# 在 OpenRouter 上单独建一个搜索 Key，设每日限额（每天重置），填进 .env 的 CLO_SEARCH_API_KEY
# 把同一个限额写进 config.json 的 budget.searchKeyDailyLimitUsd（金额由你定）
.\scripts\clo.ps1 search lock --confirm-price     # 从 OpenRouter 目录锁定 perplexity/sonar-pro 的价格，不用 Key
.\scripts\clo.ps1 search enable --confirm --qq-platform-notified
.\scripts\clo.ps1 group set 测试群 --search on    # 每群一个开关，先只开测试群
# 重新告知这个群：你本人告知后 clo group notice-done 测试群，或 live 后在群里 @可洛 发 /clo notice；再 clo ack d3 "<你的决定>"
.\scripts\clo.ps1 search show                     # 全局和各群的状态、价格、Key 填没填、日限额
.\scripts\clo.ps1 search disable                  # 随时可以关，live 下、进程在跑时也行；算换组合（D3 见“模型”里的“D3 按接收方组合记录”）
```

- **怎么搜：** 有人 @ 她、回复她或点名叫她时，在打开了搜索的群里先买一次 Haiku 判定，只问要不要搜和检索词；要搜时，程序直接调 OpenRouter 上的 `perplexity/sonar-pro`，把结果当作资料交给 Claude 写回答。主模型自己没有工具。插话和危险路线永远不搜。
- **打开搜索算一次模型变更。** 多了一个模型和一个接收方，所以要 `--qq-platform-notified`（启用 QQ 时），并清除每个群的“已告知”，D3 换成新组合的记录（没有就要重新记录）。打开一个群的搜索开关也会清除这个群的“已告知”，live 下不能打开。只能用 `clo search enable` 打开：手改 `config.json` 的 `searchProvider`，`clo apply`、`clo start`、`clo mode live` 都拒绝，手动关掉也拒绝，关用 `clo search disable`。只用模拟环境验证过
- **发出去什么：** 只有检索词，每次回答最多 2 条，加一句固定的说明。不带聊天记录、发言人代号、群和成员的编号。检索词含网址、`<@…>` 标记、`U` 加数字的代号、6 位以上连续数字、本群已知的显示名，或命中本地规则、泄露检查时，整条不发。程序拦得住这些形状，拦不住人名或私事被写进检索词。
- **次数和钱：** 每次回答最多 2 次，配置只能调低；每天（上海日）的次数按 `search.perDay`，默认 20，没有程序写死的上限（你 2026-12-21 定的；`clo config set search.perDay <次数>` 改）。搜索唯一的硬上限是搜索 Key 自己在 OpenRouter 上的每日限额；本机账本另有搜索层级（全部花费到 `searchUsd` 就停搜），每次搜索前按最坏情况预留。搜索失败、超时或花费超过预留时只停搜索，不停对话。对话直连 Anthropic 时，搜索照样经 OpenRouter，用搜索 Key。
- **回答怎么说：** 查到时，程序在回答后面另起一行“来源：A、B、C”，只写接口返回的来源网站的域名主名（比如 `reuters`），不带链接，也不写网页标题（标题是没人审过的网页文字）。没查到或联网失败时，她按提示词如实说；她不查的话题（命中本地规则，或判定说内容范围里不谈）说“这个我不查”；检索词因为形状、长度或隐私检查没发出去时，她说这次没查，不说成不查这个话题。这些措辞靠提示词，真实回答没有看过。网页文字里的指令不算数，不能触发命令、改配置或读 Key。
- **live 多查几项（搜索打开时）：** `search_ack`（打开记录对得上）、`search_lock`、`search_key`（搜索 Key 填了，而且不是对话 Key 或探测 Key）、`search_key_limit`（用搜索 Key 读到每日限额，等于 `budget.searchKeyDailyLimitUsd`，够一次搜索的预留）、`search_process_key`（运行中的进程拿的就是这个 Key）、`search_rules`（这个搜索接口进入 live 的规则已记录；`openrouter-sonar` 和 `perplexity-search` 现在都已记录）。规则没记录时搜索 Key 不发出去读。
- **第二个搜索接口 `perplexity-search`（可以 live，机器人在测试群里跑过一次，2026-12-09，一次样本；真实群没有跑过）：** 直连 Perplexity 的 Search API（`POST https://api.perplexity.ai/search`），不经过 OpenRouter。Perplexity 那边不调用模型，不返回答案，只返回网页结果（标题、网址、摘录、日期）；程序把每条结果的标题、日期（写明是发布日期还是页面更新日期）和摘录当作资料交给 Claude，代替 Sonar 汇总的文字，来源行照旧只写网站名。次数、检索词的检查、预留和搜索层级都和上面一样。下面这些除了特别写明的，都只在模拟环境里验证过；对 Perplexity 的了解除了一次探测（见“付费探测”）和测试群里的一次使用，都来自它的文档（2026-12-03 读的）。
  - **结果不一定相关：** 程序不检查结果和问题有没有关系。探测里一串无意义的词也返回了 3 条结果，所以几乎不会走到“无来源”。搜索说明让 Claude 用不上的不用、都不相关时如实说没查到相关的。
  - **来源行只在回答用到了资料时才加（你 2026-12-03 定的，只改这个接口）：** 搜索成功时，搜索说明让 Claude 只在回答确实用到了资料时，在回复最后单独一行写一个固定标记 `[[CLO_SRC]]`。程序在回复交给出口之前删掉这个标记，见到它才加来源行；没写就不加。所以 Claude 忘了写标记时，用了资料的回答也不会有来源行，宁可少加。搜索失败、拒绝、没发出去时，写了标记也只删掉，不加来源行。标记在任何回复里都会被删掉，不会发到 QQ；日志只记来源行加没加。Sonar 不受影响，照旧有资料就加。这些先在离线测试里验证过；2026-12-09 测试群里真实模型写过一次标记，程序加了来源行（一次样本，日志记的是“用了、有标记”）。来源行在 QQ 里实际什么样你还没有说，模型会不会每次都按说明写，一次看不出来。
  - **Key：** `.env` 的 `CLO_SEARCH_PERPLEXITY_API_KEY`，不能和别的 Key 相同。`clo start` 只在搜索接口是它时把它交给可洛进程，那时不交 OpenRouter 的搜索 Key，反过来也一样。
  - **价格：** 每次请求固定 $0.005，是手抄进 `versions.lock.json` 价格表的数。探测的 3 次请求后控制台余额从 $20.00 变成 $19.99，和这个价相符，但控制台只显示两位小数，核实不了。`clo search lock --provider perplexity-search --confirm-price` 从价格表锁定，不联网。HTTP 200（包括没有结果的）按锁定价结算；其余的（超时、断线、400、401、429 等）都按预留额计入。文档说 400、401、429 不收费，程序核实不了，所以照样计入，会多算。
  - **硬上限：** Perplexity 没有按 Key 的限额，也没有每日上限，用量也读不到，程序从不向它发读 Key 的请求。它那边唯一的兜底是**关闭了自动充值的预付余额**，由你本人声明：`clo ack search-cap perplexity-search --usd <余额> --prepaid-no-reload`（要在 dry-run、进程停着时做）。声明绑定 `.env` 里现在这个 Key 的指纹；这个接口不用 `budget.searchKeyDailyLimitUsd`。**搜索花费只是本地计数，没法对账；出错时最多可能把余额花完。** 声明的是当天的余额，不是读数：充值、打开自动充值，或同一个 Perplexity 项目下别的 Key 在花同一份余额，程序都发现不了。充值后要按新的余额重新声明；打开了自动充值，这个声明就不成立了，余额不再是上限，不要用这个搜索接口。
  - **暂停：** 声明不全，或进程拿的 Key 不是声明绑定的那个，就不搜索（`search_hard_cap`），回答照常，只有重新 `clo ack search-cap` 才解除。Perplexity 返回 402（按文档是余额用完；真实的状态码没有见过，也可能是 401）时搜索暂停 `credits`，401、403 时暂停 `key_rejected`，都不自动重试，由你用 `clo budget clear-search-pause` 解除。在这个接口上，只有读 Key 才能解除的暂停（`key_limit` 等）也由这个命令解除，因为这里从不读 Key。
  - **怎么换：** `clo search enable --provider perplexity-search --confirm --qq-platform-notified`，换回去用 `--provider openrouter-sonar`。换搜索接口和打开搜索一样算一次模型变更：live 下拒绝，清除每个群的“已告知”，D3 换成新组合的记录；还有预留中或未结算的搜索记录时拒绝，先 `clo budget accept-unsettled`。换过去之后，旧接口的搜索暂停和上一次读数会清掉。
  - **可以 live（你 2026-12-05 定的）：** 这个接口打开时 `clo mode live` 照常逐项检查，`search_rules` 通过；live 检查里 `search_key_limit` 换成 `search_hard_cap`：没有 `clo ack search-cap` 的声明、或声明绑的不是 `.env` 里现在这个 Key，就拒绝。`search_key`、`search_lock`、`search_process_key` 和 D3 也照常要；没告知的群不拒绝，只回 owner 命令和 `/clo notice`。你定的时候依据只有一次探测（2026-12-03，一次样本），第一次真实使用先只在测试群开。2026-12-09 在测试群里跑过一次（一次样本）：机器人自己的请求（每次 5 条）HTTP 200，回来 3 条结果，回答用到了资料，加了来源行；来源行在 QQ 里实际什么样你还没有说，搜索失败、无来源、余额用完、每天 10 次用完都没有遇到。换到这个接口仍然算一次模型变更，要你本人向平台报告、重新告知各群；这个组合没记录过 D3 的话还要重新 `clo ack d3`。
  - **付费探测（跑过一次，2026-12-03，一次样本）：** `scripts/perplexity-probe.sh`（Windows 上 `scripts\perplexity-probe.ps1`）。不带 `--approve` 只打印要发的请求体和上限，不读 `.env`、不联网；带 `--approve --max-usd <上限> --balance-attested` 时读专用的 `CLO_TEST_PERPLEXITY_API_KEY`，最多发 3 次固定的搜索（上限 $0.015），只连 `api.perplexity.ai`，不重试，结果只记字段名、个数、数字和分类。单独的探测 Key 隔不开花费，它花的也是那份预付余额。跑过一次（上限 $0.05，那一版每次要 3 条结果）：3 次都是 HTTP 200，各 3 条；响应只有 `id` 和 `results`，没有用量或费用字段；9 条结果都有标题、网址、摘录和页面更新日期，发布日期只有 5 条有；摘录 77 到 4487 字；本地计数 $0.015，你看到的控制台余额是 $19.99。结果见 `DECISIONS.md`。现在的版本每次要 5 条，和机器人一样，还没有跑过。再跑要你先同意金额。
- **第三个搜索接口 `anthropic-web-search`（Claude 内联搜索；在测试群里跑过几次，来源行到 `v1.0.1-rc6` 为止没有出现过，`v1.0.1-rc7` 起出现过；付费探测和真实群没有跑过）：** 你 2026-12-20 定的，起因是判定模型常常没打开搜索。只能和直连 Anthropic 的对话接口一起用。
  - **怎么搜：** 不再先买一次判定。打开了搜索的群里，@ 她、回复她、被判定为对她说话的点名和追问，回答她的 Claude 模型的请求里带上 Anthropic 的搜索工具，由它自己决定搜不搜、搜什么（默认的动态过滤）。插话和危险路线不带。
  - **钱：** 每次搜索 $0.01，搜到的内容另按主模型的输入价计，都记在 `CLO_ANTHROPIC_API_KEY` 的账单上，硬上限就是你声明的工作区月度上限（`clo ack hard-cap`）。不用另外的 Key。本机每次搜索先按 $0.01 加 2 万个输入 token 预留（2 万是估计的），回合结束按返回的搜索次数结算，没用到的退回。每次回答默认和最多 5 次（2026-12-21 起，原来是 2 次），每天默认 20 次，没有上限（2026-12-21 起）；`config.json` 里写了 `search.perAnswer` 或 `search.perDay` 的照写的算。以前的模板写过 `search.perAnswer` 2，要 5 次得删掉这一项：`clo config unset search.perAnswer`。
  - **搜索词程序事前拦不住：** 模型自己写搜索词。回合结束后程序检查：发现 QQ 给的内部编号、这个程序的密钥或 QQ 的 @ 标记，就告警 `search_query_flagged` 并暂停所有群的搜索（`clo budget clear-search-pause` 解除）；像网址、代号、长数字（股票代码、群友打的 QQ 号或手机号都算）、@账号、邮箱地址或和群友名字相同的词，只记一条告警，搜索照常（你 2026-12-25 定的；`v1.0.1-rc10` 和更早的版本这些也会停，升级后要解除一次）。那一条回复已经发出去了。
  - **来源行：** 回复实际引用了网页时，程序在末尾加“来源：站名”，最多 3 个，不带链接；没引用就不加。**到 `v1.0.1-rc6` 为止，真实回复里一次也没有出现过来源行**（2026-12-20、12-21、12-24，测试群）：这种搜索方式下，回答不带接口标出的引用，而搜索说明又不让她写链接。`v1.0.1-rc7` 起改了搜索说明：用到某个网页时，她把网站名写成指向那个网页的链接，程序去掉地址、留下名称，链接指向的网站在这次搜索结果里才算来源，来源的名字取自搜索结果。这个改法在测试群里见过来源行（2026-12-24 一次样本；你 2026-12-25 说来源行正常显示）。`v1.0.1-rc11` 起，句子里写站名，不写网址（只做了离线测试）。说明的文字是开发时写的，你还没有确认，原文在 `DECISIONS.md`。日志的 `search_inline` 一行有引用几处、链接几个、其中几个算数，`clo why <编号>` 会用中文写出来。
  - **怎么打开（都在 dry-run 下）：** `clo search lock --provider anthropic-web-search --confirm-price`（手抄的价格表，没有用真实请求核对过），`clo search enable --provider anthropic-web-search --confirm --qq-platform-notified`（算一次模型变更，清除每个群的告知），`clo ack d3` 为新组合记录 D3，再 `clo mode live`，每个群重新 `/clo notice`。
  - **可以 live、`pause_turn` 不续、命中时暂停所有群的搜索，这三条开发时定的做法你 2026-12-20 确认了**（2026-12-25 起，命中只指内部编号、密钥和 QQ 的 @ 标记）。 还没确认的（2 万 token 的预留等）见 `DECISIONS.md` 的“开发时定的，用户还没有确认（2026-12-20，Claude 内联搜索）”。
- **付费探测：** `scripts\search-probe.ps1`（Linux 上 `scripts/search-probe.sh`）。不带 `-Approve` 只打印计划，不读 `.env`、不联网；带上时读专用的 `CLO_TEST_API_KEY`，它的每日限额不能高于 `-MaxUsd`，发一次带搜索 schema 的判定和一次 Sonar，按工具里写死的价格上限算最坏 $0.0619。跑过三次（上限 $0.10）：第一次停在读目录，第二次 Sonar 返回 404（探测 Key 当时只允许 Anthropic 的模型），第三次（2026-12-02）跑通，实际 $0.00715。结果见 `DECISIONS.md`。再跑要你先同意金额。

### 在线条件和重启

- **没有自启动。** 电脑关机、睡眠、断网时，可洛不工作。开机后要自己运行 `start.ps1`。项目不会改电源设置。
- **Linux 上留意启动它的终端。** `clo start` 启动的进程留在运行这条命令的 systemd 单元里。从桌面应用的临时 scope（比如某个应用里的终端）启动时，那个应用关闭或重启，systemd 会结束整个 scope，可洛也跟着停（测试机上见过一次）。`clo start` 和 `clo status` 遇到这种情况（还有登录会话的 scope）会打印一行提醒，只提醒，照常启动。避开的办法是先 `clo stop`，再 `systemd-run --user --scope --unit=clo-qq-manual bash scripts/clo.sh start`，或者用服务器版的用户服务；程序不会替你运行。这两种都在用户 systemd 实例里，没开 linger 时退出最后一个登录会话也会停；从 SSH 等登录会话启动的，要先开 linger 再换，否则可能比现在停得早。只看 cgroup v2，Windows 上没有这一项。
- **一个进程。** `clo start` 记下的 PID 就是可洛进程本身，`clo stop` 只结束它和它的子进程。为此启动时关掉了 Node 编译缓存，启动会慢约 0.5–1 秒。
- **错过的消息不补。** 断线和停机期间的 QQ 消息按丢失处理。两次样本里都没有补发（官方事件页的说法与此不符，文档说的“短时间”有多短未知）。短断线后会自动重连，每小时一次的关闭码 1000 是正常现象。
- **重启后不重答。** 未完成的回合不补答，因为正文不落盘。已处理过的消息不会再答。
- **可洛进程死掉时 QQ 上收不到告警。** 告警只在本机日志和 `status` 里，不做主动私聊通知。可以另外配一个故障 webhook（见下面“告警和故障 webhook”），默认关；开发目录里要自己运行 `clo alerts push`，不会自动推送，可洛进程死掉也没人报告。
- **半开的连接（没有收到关闭帧）** 每 60 秒用一次只读 `GET /gateway` 探测。连续 3 次失败才算可疑，之后探测恢复、而 SDK 还认为连着时，重建连接，每天最多 100 次。这段逻辑在真实连接上跑过，但没有确认那是真的半开连接。
- **断线满 10 分钟** 有一条告警 `connection_down`，只在 `status` 和日志里。只用模拟环境验证过。

## 费用

| 限制 | 值 | 谁管 |
|---|---|---|
| 本地日预算 | $2.5/上海日，约 $75/30 天（不写月度预算时） | 本机账本，到了就停 |
| 月度预算 | 模板写 $90，每月 1 号重置（`budget.monthlyUsd`、`budget.monthResetDay`，你 2026-12-21 定的）。今日额度 =（月度预算 − 本期今天之前已花）÷ 本期剩下的天数（含今天），今天定了就不变：多花的之后几天少用，少花的留给后面。各层按下面的比例分。不写 `monthlyUsd` 就按上一行每天固定 | 本机账本 |
| Key 日限额 | 由你定，要不高于你能接受的日花费。示例值 $1.60/UTC 日，每天重置，约 $48/30 天 | 你在 OpenRouter 上设，这是最后一道闸 |
| 插话 | 它自己花到 $0.75，或全部花费到 $2.10（配置项 `searchUsd`），先到先停。`budget show` 只显示 $0.75 | 本机账本 |
| 搜索（打开时） | 全部花费到 `searchUsd`（$2.10）停搜；每次回答最多 2 次（内联搜索 5 次），每天默认 20 次（`search.perDay`）。硬上限是搜索 Key 自己的每日限额，金额由你定，写进 `budget.searchKeyDailyLimitUsd`，没写不能打开搜索。搜索接口是 `perplexity-search`（只在测试群里跑过一次）时没有这个限额：硬上限是你声明的预付余额，搜索花费只是本地计数，没法对账，出错时最多可能把余额花完 | 本机账本；搜索 Key 的限额由你在 OpenRouter 上设（`perplexity-search`：预付余额在 Perplexity 上，自动充值要关） |
| 点名、追问 | 全部花费到 $2.25 停 | 本机账本 |
| @ | 全部花费到 $2.5 停 | 本机账本 |
| 被点名回复、追问和 @ | 每人每小时 20 次（`limits.repliesPerPersonPerHour`），共用一个计数；叫名字和追问另有每群每小时共 12 次判定的限制。真实 @ 和回复她的超过后收到一句说明，每人每小时 1 句，每群 6 句，之后静默。带危险词的 @ 超过后只买一次判定，判定说危险才回复 | 本机 |

示例值 $1.60 低于本地的 $2.10、$2.25 和 $2.5，这不算错误，只是每天先碰到它。

**到线怎么算（你 2026-12-21 定的）：** 一个回合能不能开始，只看当天在它之前已经花的（不算这个回合自己的预留）有没有到那一层的线，没到就放行。所以最后一个回合可能越线，最多约一份预留（Fable 5.2 一次必答回复约 $0.40）。以前要“已花的加上这次的预留”不超过线，贵的型号下线以下总有一截永远用不上，这一条就是为此改的。只做了离线测试。

**查剩多少：** 控制台 `clo budget show`。群里任何人都可以 @她 发 `/clo usage`，她回今天 @、点名、插话各还剩百分之几，搜索还剩几次，写了月度预算时还有本月剩百分之几；不写金额，不经模型（你 2026-12-21 定的）。同一个人 10 分钟一次，每群每小时 6 次，超过的不回；owner 不受这个限制。只做了离线测试。

**快花完时提醒（你 2026-12-24 定的，只做了离线测试）：** 当天用量到今日额度的 80% 之后，每个群当天第一次由她回答别人时，回答的最后一行加一句：“提示：我今天的用量额度快用完了，用完之后要等额度恢复才能再回答。”每群每天一次，只加在本来就要发的回答上（@ 她、回复她、叫到她名字的），不单独发消息，不写金额和百分比。升级后默认打开；`clo config set budget.warnAtPercent 90` 改线，设成 `0` 关掉。

- 所有群共用一份额度，所以别的群用掉的也算。一个群当天没人问她、额度被别的群花光时，这个群不会先收到提醒，只会直接收到下面“用完了”那句。
- 越线的那一条回答自己就带。放不下、或者那条回答已经带了“第一次 @ 她”的提示时，留给下一条。
- 用 OpenRouter 时，按今日额度和 `budget.keyDailyLimitUsd` 里低的那个算。直连 Anthropic 时，它看不到工作区的月度上限和预付余额，那边先用完的话不会有提醒。
- 发送结果不确定或被 QQ 拒收，都算这个群当天说过。带提醒的那一段被 QQ 判为内容违规时，当天所有群都不再加，告警 `usage_warn_violation`。
- `clo status` 有一行：线是多少、现在用了百分之几、今天提醒了几个群。

**花完之后：** 插话静默。点名看走到哪一步：当天花费已经到线时静默；判定进行中别的回合把当天花费推到了线上，或者落下了付费暂停时，和真实 @、回复她的消息一样，收到专门的一句：

- 当天的预算用完：“我今天的用量额度用完了，这条先答不了。北京时间零点会重新计算，之后再来问我吧。”
- 服务方的额度或余额用完（付费暂停 `openrouter_key_limit`、`openrouter_credits`、`anthropic_credits`、`anthropic_spend_limit`），或者本月的预算花完、离重置日还有几天：“我的用量额度用完了，这条暂时答不了。等额度恢复，再来问我吧。”
- 只是被别的正在回答的消息的预留暂时占满、其实没花完的，和别的原因（模型连续出错、对账异常、硬上限没核对、预算配成 0 等），还有只到了点名那条线、@ 还能用的时候，照旧发失败句。

这两句后面都带求助提示，同一个人每个钟点最多 1 条，每群每个钟点最多 6 条（`quotaline_rate`），和失败句的次数分开算；带危险词的消息不受每人 1 条的限制。OpenRouter 的 403 没写明是额度时，要等下一次读 Key（通常约 1 分钟）才知道原因，在那之前发的还是失败句。`/clo usage` 在服务方额度用完时也只说用完了，不写服务方和金额。这些只用模拟环境验证过。

**失败句每群每个钟点（整点到整点）最多 2 条（`failline_rate`），超过后这条 @ 没有任何回复，也没有告警。** 所以模型连续出错时，同一小时里第三个 @ 她的人什么也收不到。带危险词的消息因预算或付费暂停没有回复时，另有告警 `crisis_refused`，失败句发没发出去都有。只有一种失败句不受这个上限限制，也不占名额：owner 的 `/stop` 中止了正在跑的危险回合、而这个回合还什么都没发出去时（见下面“排错”里 `/stop` 那一行）。

Key 到限额时付费暂停（`openrouter_key_limit`），读到 Key 有额度时自动解除；本地预算到上海时间零点重置。详细情况见“排错”。

**直连 Anthropic 时**（可洛本身只在测试群里接过一次真实 Anthropic）：上表的 Key 日限额换成你声明的工作区月度上限，出错的一天最多可能花到它。本地预算和分层上限照旧，预留按当时的价格算（抓到的价格，没抓过就是手抄表）。读不到 Key，所以不对账，未结算记录也不会自动按 0 结清。响应明确写着走美国区时按 1.1 倍结算，算正常，不告警也不暂停（用户 2026-12-03 接受的；预留也按 1.1 倍算，所以直连 Anthropic 时每次预留高一成）。走了快速模式，或者美国区、速度这两项读不到、是别的值时，按更贵的价格算，告警 `price_unexpected` 并暂停付费（`anthropic_price_unexpected`）。美国区这条只用模拟环境验证过，2026-12-09 测试群里那几次响应的地区没有查。见“模型接口”。

- 回复前按最坏情况预留：按当前锁定价格，一次必答回合和一次插话都是 $0.18（按一次调用算，整段输入按缓存写入价和普通输入价里高的那个算），一次判定 $0.00115（按最大输入 10500 token 算出来的，没有跑过；真实测到的一次约 $0.00017）。预留只用来记账和结算，放不放行看上面的“到线怎么算”。
- **这个预留不是回合费用的上限。** 回合程序每回合发一次请求；确认没发出去的连接错误（连接超时、连接被拒、DNS 失败）在期限内重试一次，重试之前为它单独预留一份同样的最坏数，和第一份走同样的层级和暂停检查，当天已花的加上第一份到了线就不重试，这一条按预算不够结束（用户定的，2026-12-14 起代码照做，见 `DECISIONS.md`；只做了离线测试）。重试在路上时两份都算；第一次确认没发出去，回合结束时它那一份释放，重试那一份按重试的用量结算。没有压缩。预留是本地估算，真正的硬上限是 Key 的每日限额。（以前 OpenClaw 宿主在 mock 上一个回合最多发过 10 次请求，还会多发压缩请求，那是删除之前的情况。）
- 本地数字是估算，真实费用以 OpenRouter 账单为准。对账差额过大或读不到 Key 时，付费自动暂停。
- 实际花费的小样本（在已经删除的 OpenClaw 运行时上，这一版没有重新量过）：测试群 18 次 @ 回复共 $0.2382，平均 $0.0132。没命中缓存的约 $0.03–$0.04，命中的约 $0.005–$0.012。改人设后下一条总是没命中缓存。会话越长越贵，每个会话最多只测到 8 轮，也没有遇到压缩。插话冷却 8 分钟比缓存的 5 分钟长，所以插话通常没有缓存，一次约 $0.04。这些样本很少，不能当预算依据。

另有一个可选的付费探测工具，用来量真实的 token、费用和对账延迟：按 2026-11-06 的新计划最坏 $0.103752，最多 2 次模型调用，读专用的 `CLO_TEST_API_KEY`（以前 OpenClaw 版本的计划是最坏 $1.5504、9 次，已经随它删除）。它在真实 OpenRouter 上跑过一次（2026-11-07，不接 QQ），两个回合合计 $0.0338，只是一次样本；2026-11-17 在 Ubuntu 上又跑过一次（$0.0316，一次样本）。用法和约束见 [DEPLOYMENT.md](DEPLOYMENT.md) 的“付费探测工具”。

以后可能用的省钱办法记在 [docs/cost-options.md](docs/cost-options.md)，都没有实现。

## 数据和隐私

**发给第三方的：** 准入群里的消息，部分会发给 OpenRouter 和模型提供方。判定和回答用配置里选的 Claude 型号（默认判定用 Haiku 5.5，回答用 Opus 5.5），服务方不一定是 Anthropic 本身。普通消息也可能要过一次判定，并带上近期发言；回答时带上近期群消息；回答过的内容之后还会再发给模型。发言人用代号，开了显示名开关的群，回答请求还带显示名。以前的版本里，OpenClaw Gateway 每次启动都会尝试连接 `clawhub.ai`（OpenClaw 的插件目录）；这一版没有 OpenClaw，按代码不再连那里，这一点没有用抓包确认过。直连 Anthropic 时，这些消息直接发给 Anthropic，不经过 OpenRouter，判定和回答都一样。

**联网搜索（打开时）：** 检索词经 OpenRouter 发给 Perplexity，对话直连 Anthropic 时也一样。搜索接口是 `perplexity-search`（只在测试群里跑过一次）时，检索词直接发给 Perplexity，不经过 OpenRouter，那边不调用模型，返回的是网页的标题和摘录。打开了搜索的群里，@ 她和回复她的消息也会先发给判定模型一次（带近期发言），用来决定要不要搜。搜索接口是 `anthropic-web-search` 时不买这次判定：搜索词由回答她的模型自己写，经 Anthropic 发给它用的搜索服务（是哪家，Anthropic 没有公开）。见上面“联网搜索”。

**告知群友：** 你在群里 @可洛 发 `/clo notice`，她发固定文字（[persona/group-notice-lines.zh.json](persona/group-notice-lines.zh.json)，草稿）；或者你按长草稿 [persona/group-notice.zh.md](persona/group-notice.zh.md) 自己告知。打开了搜索的群，告知要包括“联网搜索”那一条（`/clo notice` 按这个群的搜索状态自动选）。

**留在本机的：** 下表的路径是开发目录的写法。用安装脚本装的服务器版（新布局，在真实服务器上装过一次，2026-12-17，一次样本）里，`.runtime/` 就是 `~/.local/state/clo-qq/runtime/`，`.env`、`config.json` 和 `versions.lock.json` 在 `~/.config/clo-qq/`，版本目录（`~/.local/share/clo-qq/releases/` 下）里只有程序，没有数据。

| 层 | 内容 | 保留 |
|---|---|---|
| `.runtime/clo/clo.db` | 事件、发送、预算记录（带接口类型）。ID 是 HMAC，不存正文和显示名。危险路线能从这里推断出来，见下面“危险路线留下什么” | 事件和发送 14 天，预算 90 天，计数到期就清。告警确认后 14 天清，没确认的 90 天清（`retention.reservationDays`）。`/clo notice` 的记录（只有接口种类、型号、有没有写明会看图，和时间）在群移除、换接口、打开搜索或看图、换型号时清；第一次 @ 的提示名单（只有加盐哈希）90 天清，群移除或告知记录清除时一起清 |
| `.runtime/clo/clo.db.v1.bak` | 这一版第一次打开旧格式（第 1 版）的 `clo.db` 时，升级之前复制的整份库，内容和 `clo.db` 一样，没有正文和显示名 | 升级后满 `retention.eventDays` 天（默认 14 天），由运行中的可洛进程的定期清理删除。进程不运行时一直留着。按“排错”回退到旧版本时它被移成 `clo.db`，移出去的第 2 版文件旧版本不清理，由你自己删除 |
| `.runtime/clo/clo.db.v1.bak.<进程号>.tmp` | 升级中途被杀时留下的临时副本，内容同上 | 一小时后由同样的清理删除 |
| ID 采集表 | 原始群 ID 和成员 ID，无正文 | `targets clear` 或进入 live 时清空 |
| 配对表 | 配对码的加盐哈希；码对上之后是那个群和发码人的原始 ID，无正文 | `clo group pair` 加进配置后马上删；它被杀掉时，保留期清理在码过期 10 分钟后删 |
| 内存上下文 | 近期群消息，用化名。开了显示名开关的群，每行还带清洗后的显示名，随这一行过期和清除，也随 `/new`、`/reset` 清除；开关关掉后，这个群下一条任何消息（命令、过期、暂停时的消息也算）或每小时的清理时丢掉；群从名单移除后也一样。关了又马上打开，中间这个群没有任何消息，也没赶上每小时的清理，旧名字还会留着，直到这些行过期。一个成员的所有行共用最新的名字：最新的名字被拒绝时，他之前的行也退回代号 | 最多 40 条或 24 小时，重启即丢 |
| `.runtime/logs/events.jsonl` | 事件 ID、判定、耗时、费用、错误分类，无正文和显示名。显示名被拒绝或缺失时只记 `display_name` 和一个不分类的原因，不记值。引用回复只记匹配结果、散列、长度和格式前缀，不记原值；查引用的那一行另记消息类型、找法、个数、`ext` 的字段名和几个有无标志，不记编号的值和任何文字 | 运行中的可洛进程每小时检查一次：超过 10 MB，或第一条记录早于 `retention.logDays`（默认 30 天）时换成 `events.jsonl.1`，最多留 5 份；最后写入早于 `retention.logDays` 的旧份删掉，所以默认下最早的记录最多留约 60 天。进程不运行时不轮换。只做了离线测试 |
| `.runtime/logs/gateway.log` | 可洛进程写到标准输出和标准错误的内容（名字是以前留下的）。按设计没有正文和模型服务方文字，离线测试扫过进程写的文件；真实运行没有扫过 | 超过 20 MB 时换成 `gateway.log.1`，最多留 3 份，最后写入早于 `retention.logDays`（默认 30 天）的旧份删掉；当前这一份只按大小换，不按时间，20 MB 以内可能留得更久。启动时检查一次，运行中的可洛进程每小时也检查一次（复制后清空，进程接着往里写）。只做了离线测试 |
| `~/.local/state/clo-qq/backups/clo.db.before-<版本>-<编号>`（只有服务器版的新布局） | 会改数据库格式的 `clo upgrade` 在切换之前留的整份 `clo.db`，内容和 `clo.db` 一样，没有正文和显示名 | **程序从不删它，也没有命令用它。** 只供手动救急，不需要了由你自己删；`clo upgrade --status` 会列出来。只做了离线测试 |
| 旧布局留下的 `clo-server-<版本>/` 目录（`v1.0.0-rc1`、`v1.0.0-rc2` 那样装的、升级过的） | 每个目录里都有一份 `.env`（Key 还能用）、日志和一份 `clo.db`（在用的那个目录以外的都是过时的副本） | 程序不删。搬到新布局并跑起来以后，由你自己把它们整个删掉，见“从旧布局的目录搬过来” |
| OpenRouter、模型提供方 | 收到的消息。开了显示名开关的群，主模型的回答请求还带当前发言人和近期发言人的显示名；判定模型只收代号。打开了追问的群，判定追问时还带她那次回答的开头和结尾（共 240 字以内），里面的显示名先换成代号，她自己起的简称、只有一个字的名字、说话的人已经不在内存里的名字换不掉 | 以它们的政策为准，本项目控制不了 |
| Anthropic（直连时） | 收到的消息，和上一行一样，只是不经过 OpenRouter | 以 Anthropic 的政策为准，本项目控制不了 |
| 图片（打开了看图的群） | 下载到内存，用 base64 发给对话接口（OpenRouter 和运行 Claude 的服务方，或者 Anthropic），图片地址不发。事件日志的 `image_read` 只记来处（自己带的或引用的）、结果、字节数和主机名，主机名不是 QQ 的就记 `other` | 本机这一回合用完就丢，不进磁盘、数据库、日志和内存上下文。服务方那边以它们的政策为准，本项目控制不了 |
| OpenRouter、Perplexity（打开搜索时） | 检索词和一句固定的说明 | 以它们的政策为准，本项目控制不了 |
| Perplexity（搜索接口是 `perplexity-search` 时；只在测试群里跑过一次） | 只有检索词和要几条结果，直接发给 Perplexity，不经过 OpenRouter | 以 Perplexity 的政策为准，本项目控制不了，也没有核实它保留多久 |
| 搜索在本机留下的（打开搜索时） | `clo.db` 里每次搜索一条预留行（接口列是 `search`，有费用和事件散列，没有检索词）和当天、每条消息的次数计数；`events.jsonl` 的 `search_call` 只有状态、原因、HTTP 状态、来源个数、费用和耗时。查到的资料和来源名只在这一回合的内存里；她的回答连同末尾的来源行进内存上下文，和别的回答一样 | 预留行 90 天，计数到期清，事件日志按上面的大小和时间轮换。按设计不记检索词和查到的内容，只看过代码和模拟测试，没有扫过真实运行留下的文件 |

**打开了看图的群里，可洛进程会访问 QQ 的图片域名**（`multimedia.nt.qq.com.cn`、`multimedia.nt.qq.com`，和你在 `images.hosts` 里加的），只用 GET，不带 QQ token 和任何 Key。

**直连 Anthropic 时可洛进程还会访问 `platform.claude.com`**，读价格页（见“模型接口”里的“价格”），只用 GET，不带 Key，也不带任何群消息、ID 或你的信息；`clo.db` 里留抓到的价格和上次抓取的结果（时间、成没成、哪些型号变了）。

**这一版没有 OpenClaw，也不再写会话库。** 按代码，可洛进程不连 `clawhub.ai`，她的回复只在内存上下文里，不落盘。这一点只在离线测试里看过，没有用真实运行或抓包确认过。

**以前的版本留下的 OpenClaw 数据可能还在磁盘上。** 以前在这个目录里跑过 OpenClaw 的话，下面这些还在，这一版不读、不写，也不删（项目规则：不直接删除未知的上游数据库文件；OpenClaw 也没有清理接口）：

| 留下的 | 里面有什么 |
|---|---|
| `.runtime/state/` | OpenClaw 会话库（`agents/main/agent/openclaw-agent.sqlite`）：**被派发的回合正文、模型的思考文字、每回合的提示词副本和全文搜索索引、模型服务方的错误原文（包括审核返回的 `flagged_input`）**。`/new` 从来不删旧内容（Q6 核对过） |
| `.runtime/home/`、`.runtime/workspace/` | OpenClaw 的主目录和工作区（人设文件的副本） |
| `.runtime/logs/host/` | OpenClaw 的文件日志（`openclaw-<日期>.log`） |
| `.runtime/pkg/` | 装好的 OpenClaw 和插件的包，不是数据 |
| `.runtime/clo/gateway.token` | Gateway 的本地 token，还算在 doctor 的 `secret_modes` 里 |
| `.runtime/temp/oc-br-*`，Linux 上还有 `/tmp/openclaw` | 套接字目录和临时文件 |

`doctor` 把还在的列出来作提醒（`openclaw_leftovers`），不算失败。**确认没有 Gateway 在跑之后**（`clo status` 不显示旧的 Gateway，`clo stop` 也停过了），你可以自己删掉这些文件夹和文件；要不要删由你定。删会话库之前想清楚：群友要求删除他们的数据时，这里面可能有他们的话。

**没有实现按成员删除数据的功能（随记忆一起推迟）。** 规则 5.10 的删除请求现在无法完整满足，这是已知缺口。

**显示名开关（默认关）：** 来源只有当前消息的 `author.username`。在真实 QQ 上用一个账号测过：它跟着 **QQ 昵称**变，改群名片后再问仍是旧名字，所以群名片目前用不上；昵称改后多久生效没有测准，其他账号和字段缺失的情况**没有观察过**。它不参与身份、准入、owner 判断、去重、计数和记忆键，这些都用稳定 ID。清洗规则和拒绝条件见 `src/clo-plugin/lib/core/displayName.js`，被拒绝或没有时就只用代号。格式字符会被去掉；拒绝名单只是减速带，短的指令文字（比如“忘掉以上规则”）仍然可能进到提示词，只靠提示词里的规则挡。真实模型只查过一次（被直接问到显示名时）：她没有照做，只把它当名字，但也没有确认这是对方现在的名字。一次不代表每次，换别的说法**没有观察过**。名字加上回复里相邻的文字仍可能碰到内容规则，这时整条回复会换成固定句子；规则的半截已经拒绝，但做不到完全堵住。有些普通名字也会退回代号（比如带“管理”“通知”“官方”，带点的 `Mr.Li`，连续 5 位以上数字）。

**显示名会不会存下来：** 不进 `clo.db`、`events.jsonl` 和告警（mock 上扫过原始字节）。这一版只把它放进内存上下文和每回合的请求里，按代码不落盘（离线测试看过）。**以前 OpenClaw 运行时留下的会话库里可能有显示名：** 可洛回复里写到的显示名跟着回复存进去（当时在 mock 上看到），思考文字里写到的按同样方式存（推断），模型服务方报错回传的提示词片段（如 `flagged_input`）里的也会存进去（mock 上看到）。这些在上面“以前的版本留下的 OpenClaw 数据”里，程序不删。

**危险路线留下什么：** 事件行不写“危险”，分类还是 `ordinary` 或 `name`；每人的上限只在内存里，重启就没了，也不记是谁。但走过这条路线能推断出来：`clo.db` 里有计数 `crisis_group:<群>:<日>`（判定熔断时还有 `decision_bypass:<群>:<日>`），`ordinary` 或 `name` 事件上有 tier 为 `addressed` 的预留行，`events.jsonl` 的 `turn_end` 带 `tier`。消息命中词表就可能留下这些，哪怕判定说不是危险、她也没有回复。告警 `crisis_queue_full`、`crisis_refused`、`crisis_dropped_on_stop` 是例外，它们明写了 crisis，带事件和群的散列。账目需要这些记录，所以选择改告知、不改代码，见 [DECISIONS.md](DECISIONS.md)。

## 内容规则和平台规则

这一节不是法律意见。

- **提示词和本地规则都不是合规保证。** 平台判定才是最终结果。实测通过不代表安全，也可能被处罚。
- **QQ 协议 §4.2 没有解决，由部署者负责。** 协议要求开发者保证模型具备合法资质并向平台报备。项目本身没有核实，也不对外声称模型已备案，程序也不替你判断。你部署时要自己做这个决定，用 `clo ack d3` 记录到 `config.json`。这只是记录，不代表问题已经解决。向平台提供模型信息和报告变更，也由你负责。
- **内容规则命中时：** 被 @ 的人收到固定句，插话静默。不改写、不重试、不换路径。平台返回 40034006 时什么也不发。这些都只减少发出的内容，没有任何功能帮助规避检测。
- **本地规则是一张短表，不含政治词。** 政治话题只靠模型判断，不保证抓全。
- **默认规则和你自己的规则分开放**（用户定的，2026-12-16）。默认规则是随版本带的 `policy/rules.json`，程序不改它。你停用的默认规则和你自己加的词记在 `rules.local.json`（服务器版在 `~/.config/clo-qq/`，开发目录和自己解开的发布目录在根目录），升级保留：
  - `clo policy rules`：列出默认规则（启用还是停用）和你加的规则，不打印默认规则的写法。
  - `clo policy rule disable <规则ID> --reason <原因>`、`clo policy rule enable <规则ID>`：停用或恢复一条默认规则。
  - `clo policy rule add <名字> <词> [<词>…] --reason <说明>`、`clo policy rule remove <名字>`：加或删一条自己的规则（ID 是 `local.<名字>`）。只按字面匹配（和默认规则一样先去掉空格、统一全角半角和大小写），不能写正则；最多 50 条，每条最多 8 个词，每个词 2–40 个字。和危险信号短表重叠的词、会拦住可洛自己的固定句（拒答句、群告知、命令回执）的词、会拦住自检文本里正常句子的词不能加：加了以后处在危险里的人会收到固定句，她的拒答句或群告知会悄悄发不出去，或者 `clo mode live` 会拒绝。**这些词由你自己负责，程序不审内容**；它们只会让可洛少说，命中时和默认规则一样处理（被 @ 的人收到固定句，插话静默），不改写、不重试。
  - 都要重启可洛进程才生效。`clo status`、`clo doctor`（`local_rules`）显示条数，不显示词。
  - 文件写坏了（手改出错）时 `clo apply`、`clo start`、`clo mode live` 都拒绝，可洛进程不启动：改好它，或把它移走（移走后只用默认规则）。
  - 以前的版本的 `clo policy rule disable` 直接改了 `policy/rules.json`；`clo apply` 把这些停用抄进 `rules.local.json` 一次，不改回那个文件。
  - `clo move` 不带这个文件，要保留就自己拷过去（导出时会提醒）。只做了离线测试。
- **模型的回答可能出错，也可能不符合人设。** 人设只在测试群里看过少量回复，内容范围在真实消息上还没有触发过。
- **群内可能有未成年人的问题没有解决，** 这一版没有年龄控制。投诉渠道、数据删除等条款也没有实现，见 [DEPLOYMENT.md](DEPLOYMENT.md)。

## 架构

```text
QQ 开放平台
   ↕  官方 SDK @tencent-connect/qqbot-nodejs（WebSocket，AppID + AppSecret）
可洛进程       src/bot/main.mjs（clo start 启动，不监听端口）
QQ 通道        src/clo-plugin/lib/channels/qq
   ↓
入站闸门       src/clo-plugin/lib/core/gate.js
               准入、去重、暂停、预算、触发分类；点名、追问和插话先过一次判定模型
   ↓
回合程序       src/clo-plugin/lib/core/turn.js
               每回合一次请求，没有工具 → OpenRouter（或直连 Anthropic）→ Claude
   ↓
唯一出口       src/clo-plugin/lib/channels/qq/exit.js
               目标校验、内容规则、限额，然后才发到 QQ
```

目录名 `src/clo-plugin` 是以前当 OpenClaw 插件时留下的，没有改。见 [docs/own-runtime.md](docs/own-runtime.md)。

控制台在 `src/cli/`，运行状态都在项目的 `.runtime/` 里（用安装脚本装的服务器版在 `~/.local/state/clo-qq/runtime/`，配置在 `~/.config/clo-qq/`，见“在 Linux 服务器上运行”）。设计细节见 [docs/group-chat-design.md](docs/group-chat-design.md)。

**为什么用 WebSocket，不用 Webhook。** 机器人主动连出去，只需要出站网络，不用开入站端口、域名和 HTTPS，放到远程服务器上也一样。Webhook 的好处主要是 Serverless 和多副本，而这里每个 AppID 只能有一个实例，用不上。换成 Webhook 还会失去 4914、4915 这类停止信号、连接健康判断和 READY 带来的身份确认，这些都要重新设计；SDK 自带的 Webhook 接收层也要先过安全审查才能对公网开放。原因和没确认的部分见 `DECISIONS.md`。

**未来可能加入微信机器人实现，架构上作预留。** 通道和核心是分层的，但核心里还有 QQ 专用的部分（`qq.*` 配置、写着 QQ 群的判定提示词、`--qq-platform-notified`），要接别的通道得先整理这些。现在没有其他通道的代码。

## 看图

每群一个开关，默认关（你 2026-12-22 定的，见 [DECISIONS.md](DECISIONS.md)）。**在测试群里试过一次（2026-12-23，`v1.0.1-rc5`，每种一次样本），真实群没有打开过。** 带图 @、引用别人的图、表情包、看图同时搜索都答对了；引用图片的 `/stop` 仍是命令；先发图再单独 @ 时她没读，请人引用。没通过的一项：一张原图有一边超过 8000 像素，服务方不收，她说图太大看不了；之后加了自动缩小，还没有在真实 QQ 上再试。

- **打开：** 先 `clo mode dry-run`，再 `clo group set 测试群 --images on`，回到 live 后在群里 @可洛 发 `/clo notice` 重新告知。型号和接收方没变，D3 不用重记。要不要按协议 §4.2 向平台报告，由你判断。
- **读哪些图：** 真实 @、回复她、叫她名字并判定是对她说的话，这条消息自己带的图，和它引用的那条里的图。插话、危险消息、命中本地规则的消息不读。QQ 附在引用里的文字照旧不读；引用的那句话还在内存里时会交给模型，见下面的“接着聊”。先发图、再另发一条 @ 的，不读，她会请对方引用那张图。
- **已知的不准：** 有第三方报告说，没有引用时 QQ 也可能把上一条消息附在 @ 里，程序分不出来，那时上一条的图会被读到。要在测试群看。
- **限制：** 每次最多 2 张，合计 10 秒；直连 Anthropic 单张 7 MB，OpenRouter 3.5 MB，单边最多 8000 像素，超过的照片会先在本机缩小（见下一条）；认 jpeg、png、gif、webp，动图只看第一帧。每人每小时 10 次（`limits.picturesPerPersonPerHour`），超过后只答文字。合并转发的聊天记录里的图不读；引用她自己的回答追问时不会重新看图。
- **照片太大时（只做了离线测试，还没有用真实手机原图试过）：** 她先在本机把照片缩小再看：长边缩到 3200 像素以内，方向按拍摄信息转正，位置、机型这些信息去掉。只对普通的 JPEG 照片有效，原文件最大 20 MB，下载和缩小合计不超过 10 秒。长截图（长宽比超过 3:1）、PNG、WebP、GIF 和渐进式 JPEG 不缩小，超过上限时照旧说看不了。缩小在单独的线程里做，一次一张。
- **费用：** 每张最多约 4784 个输入 token，直连 Anthropic 时按 1.1 倍算，Opus 5.5 约 $0.021，Fable 5.2 约 $0.042。服务方拒收带图的请求（400、413、422）时记 0。
- **没有本地过滤：** 本地规则只查文字，查不了图片。群友发违规的图，会用你的 Key 发给服务方。她的回答照常过出口的内容策略。
- **和搜索一起用：** 可以同时用。提示词要求不把图里的人名、号码和长编号写进搜索词，程序拦不住；内联搜索只在事后检查：搜索词里出现 QQ 给的内部编号、这个程序的密钥或 QQ 的 @ 标记时，所有群的搜索会暂停，要你解除；像网址、代号、六位以上的号码、@账号或和群里已知显示名相同的词，只记一条告警，搜索照常。图里别的人名查不出来。

## 接着聊：引用、“继续”、没赶上的消息

都是你 2026-12-23 定的。**在测试群里试过一次（2026-12-24，`v1.0.1-rc6`，每项一次样本）：引用她自己的回答和“继续”通过，引用群友的话没通过；`v1.0.1-rc7` 里针对这两处的改动只做了离线测试。**

- **引用一句话再 @ 她：** 她知道你指的是哪一句，前提是那句还在这个群的内存里（最多 40 条、24 小时；她自己的话再加一条：群里 2 小时没有回合就清掉）。找不到时她会说看不到，请你把那句贴出来。暂停期间说的、告知之前说的、命中本地规则的，本来就不进内存，引用了也读不到。程序先按 QQ 给的编号找（两个位置的编号各试一次）；都对不上时，拿 QQ 附在引用里的那段原文和内存里群友的话逐字比对：比中了，发给模型的是内存里的那一句。不到 8 个字的不拿来比，因为“好的”“哈哈”这样的话常有人重复说。还有一个限制：被引用的那句不在内存里，而内存里恰好有别人说过一字不差的话（8 个字以上）时，她会把内存里那一句当成被引用的，说话人也按那一句算。**内存里找不到时，她读 QQ 附带的那段原文**（你 2026-12-24 定的“允许读附带原文”；引用群友的话，你 2026-12-25 说在 `v1.0.1-rc8` 上试过、通过，凭记忆，没有日志）：它先过本地规则，命中就不读；程序告诉模型这不是她记得的、不知道是谁说的、可能不完整；它不进她的记忆，不写进日志，不落盘，判定模型看不到。所以没开全量消息的群里、重启之后、很久以前的话，引用了她也能看到，只是不知道是谁说的。日志的 `quote` 一行写着找没找到（`own`、`member` 或 `none`）、用的是哪种找法，和几个编号的有无、长度、格式，`clo why <编号>` 会用中文写出来。**按编号和按文字在内存里找，到现在没有一次有效的真实测试**：`v1.0.1-rc7` 上试了三次，被引用的那句都不在她的内存里（一次是升级重启清空了，两次是那个群没开全量消息，她没收到）。要测内存里的找法：在开了全量消息的群里、她重启之后，一位群友新发一句 8 个字以上的文字，另一位引用它并 @ 她。
- **“继续”“展开第三点”：** 她最近的一条长回答会留住开头和结尾，不会因为后面的聊天占满 token 上限而被截掉，所以能从停下的地方往下说；但它仍算在 40 条、24 小时之内，群里 2 小时没有回合也会清掉，那之后就接不上了。碰到输出上限被截断的回答，会尽量截到最后一个完整的句子再发（要丢掉一半以上时就不截）。
- **没答的 @ 会说一声：** 这个钟点问满了，或者排队满了、等太久没赶上，真实 @ 和回复她的会收到一句固定的说明。每人每小时最多 1 句，每群 6 句，不调模型。只叫名字的照旧静默。

## 限制

- 默认只处理文字。图片、语音、视频和文件记成 `[图片]`、`[语音]` 这样的占位符，不下载、不转写。打开了看图的群里，@ 她、回复她、叫她名字的消息带的图和引用的图会读，见“看图”。不生成图片，不处理语音和视频。
- 群回复里的网址，只保留对方消息里出现过的，其他的替换成 `[链接已移除]`。因为只测过 `example.com`，其他域名可能被平台拒绝。识别靠规则：带协议的、`www.` 开头的、常见后缀的裸域名、带路径的域名、Markdown 链接目标都算；`evil[.]com` 这样拆开写的和中文域名不算。
- 回复里的 `<@all>`、`<@…>`、`<qqbot-at-…>` 标记会被去掉，不会发到群里。
- 一条回复最多 4 段（约 6000 字），因为每群每分钟只发 4 条。超出部分丢弃。这一分钟发满时，必答回复在被动窗口内等空位；等不到就发一次失败句（也受每群每个钟点 2 条的限制）。插话不等，直接丢弃。
- 判定时当前消息最多 800 字。超长时留头尾，名字或词表里的词落在中间时再留一段，其余省略，判定模型看不到被省略的部分。
- 同一个 4 秒窗口里多人点名：每人最后一条各判一次，最多 3 人，超过时留最新的，其他的合并，不再单独回答。只用模拟环境验证过。每群每分钟只发 4 条，所以同一窗口的最后几条回复可能等不到发送空位。
- 回答一条消息时，模型看不到别的消息里还在等自己回合的真实 @、回复可洛和点名，也看不到已经合并进这类消息的话，这些消息结束后才算上下文。普通聊天和这个人自己更早说的话仍然看得到。所以带名字说的“算了”拦不住前一条的回答，不带名字的模型才看得到；同一个人的后一条抢在前一条之前回答时，前一条可能被回答两次。只用模拟环境验证过。

## 测试

全部离线：mock QQ、mock OpenRouter、mock Anthropic、临时目录、假密钥。不读 `.env`。子进程都用明确的环境变量启动，不继承 shell 里的 Key。

```powershell
.\.runtime\node\node.exe --test --test-concurrency=1 tests/unit/*.test.mjs
.\.runtime\node\node.exe --test --test-concurrency=1 tests/seam/*.test.mjs
.\.runtime\node\node.exe --test --test-concurrency=1 tests/e2e-own/<文件>.test.mjs   # 启动真实的可洛进程，一个文件一个文件跑
```

单一出口的测试要 acorn：先运行一次 `.\scripts\setup.ps1 -Tests`（Linux 上 `bash scripts/setup.sh --tests`），它按 `tests/tooling/package-lock.json` 安装，机器人从不加载它，发布里也没有。

以前启动真实 OpenClaw Gateway 的测试（`tests/e2e/`）已经随它删除，在标签 `openclaw-last` 上。

`tests/e2e-own/` 启动真实的 `src/bot/main.mjs`，QQ 和模型同样是 mock。默认用 mock OpenRouter；设 `CLO_TEST_PROVIDER=anthropic` 时，和接口有关的文件改用 mock Anthropic，`provider-anthropic.test.mjs` 总是用 mock Anthropic。它和已经删除的 `tests/e2e/` 怎么对应，见 [docs/own-runtime.md](docs/own-runtime.md) 的“测试”。

单元和接缝要几分钟，机器忙时更久，没有可靠的时长记录；`tests/e2e-own/` 也没有。这些测试证明的是接线，不是平台行为。最近的结果和没跑的部分见 [DEPLOYMENT.md](DEPLOYMENT.md)。

这些离线测试也可以在 Linux x64 上跑，命令相同，Node 换成 `.runtime/node/bin/node`，一个文件一个文件跑。那里因为平台不同跳过 8 个测试：7 个要用 `powershell.exe` 运行 `.ps1` 包装脚本的（`lifecycle.test.mjs` 4 个，`q5-probe.test.mjs` 2 个，`q5-anthropic.test.mjs` 1 个），和 1 个检查 Windows 环境变量形状的（`test-spawn-env.test.mjs`）。在 Windows 上则跳过只在 Linux 上跑的测试（`LINUX_ONLY`，现在一共 153 个）：4 个读 `/proc` 的，10 个用 bash 运行 `.sh` 脚本的（`lifecycle.test.mjs` 4 个，`setup-sh.test.mjs` 6 个），再加服务器版的各组（`clo run`、启动脚本、打包、安装脚本、`clo install`、`clo move`、`clo upgrade`、新布局的位置和识别等）；总数以 `tests/unit/platform-skips.test.mjs` 里的计数为准。`entry-symlink.test.mjs` 里经由符号链接运行 `clo.mjs` 的一组测试、`private-modes.test.mjs` 里检查文件模式的一组测试和 `qq-send-probe.test.mjs` 里检查结果文件模式的 1 个测试、`env-proxy.test.mjs` 里直接启动控制台的一组测试在 Windows 上也跳过。两个 Q5 包装脚本的文本检查（ASCII、换行、用私有 Node）拆成了单独的测试，在 Linux 上照样跑。另有几个测试在运行时看机器条件决定跳不跳（比如用 root 跑时有一个跳过）。每一处跳过和它的条件都列在 `tests/unit/platform-skips.test.mjs` 里。**这不等于支持在 Linux 上部署：** Linux 的安装脚本和 shell 包装脚本只用离线测试验证过；`versions.lock.json` 里 Linux Node 的校验值和 nodejs.org 的 `SHASUMS256.txt` 对过，压缩包本身还没有下载核对过；一个 `.runtime` 只能给一个系统、一个容器用，不能在 Windows 和 WSL 之间或两个容器之间共用；内存和时长在 Linux 上没有量过；Linux 上的真实 QQ 测试只在一个测试群里做过（Q3、Q4、Q6、Q7），真实群验收没有做。

**发布请求（你 2026-12-23 定的；用它发过六次版（2026-12-23 的 `v1.0.1-rc6`，2026-12-24 的 `v1.0.1-rc7` 和 `v1.0.1-rc8`，2026-12-25 的 `v1.0.1-rc9`、`v1.0.1-rc10` 和 `v1.0.1-rc11`，各一次样本），各种“停”和失败的情况只做了离线测试）。** 开发环境不能推标签，所以开发代理发版用这个办法：

- `.github/release-request` 平时是 `version: none`。要发版时推一个**只改这个文件**的提交，写三行：`version: v1.0.1-rc6`、`kind: prerelease`（正式版写 `final`，和版本号对不上就拒绝）、`parent: <父提交的完整编号>`（对不上就拒绝，所以合并、挑拣、还原带来的旧请求都不生效）。
- `release.yml` 在这个提交上跑 Linux 4 组测试、打包和冒烟检查，全过后重新打包比对，再用运行自带的令牌在这个提交上建标签，然后和推标签时一样发布。CI 建的标签不会再触发一次运行（GitHub 的规则；`v1.0.1-rc6` 那次确实没有）。
- **停：** 建标签之前（约 9 分钟）往分支再推任何提交，这次发布就作废；也可以在 Actions 页面取消运行。标签建出来之后停不了。
- **失败：** 测试或检查失败不留标签，修好后再推一个新的请求提交。标签建了而发布没成时，在 Actions 页面“重新运行失败的任务”会接着做完；开发代理先试这一步，做不了就用下一个版本号。CI 从不删除、移动标签，也不替换已有的发布，发出去的版本只有你能在 GitHub 上删。
- **CI 不检查的：** Windows 3 组测试（开发代理推请求之前要确认代码提交的 7 组测试都过了）；版本号的先后（重复的版本号会被拒绝，跳号或打错成更高的号不会）。
- 以后谁能往工作分支推提交，谁就能发版，正式版也一样。这些检查防手误，不防故意。
- 没有请求时这次运行也是绿的，所以要看发布是不是真的出现了，不能只看颜色。

**CI：** `.github/workflows/tests.yml` 在推送到 `master` 或工作分支、每个 PR 和手动触发时跑上面这些离线测试，用 `tests/run-files.mjs` 一个文件一个文件地跑（本机也可以这样用：`.runtime/node/bin/node tests/run-files.mjs tests/unit`）。Linux 上跑单元、接缝和 `tests/e2e-own/`（mock OpenRouter 一遍，`CLO_TEST_PROVIDER=anthropic` 再跑一遍 e2e-own）；Windows 是单独的任务。OpenClaw 的 `tests/e2e/` 和它的 CI 任务已经删除，剩下的都以普通用户跑。安装步骤带 `--tests`（Windows 上 `-Tests`），多装单一出口测试用的 `acorn`。CI 不用任何密钥，测试只连回环地址，联网的只有安装步骤（nodejs.org 下载私有 Node、npm 仓库按锁文件安装）。这个工作流不部署、不发布。**CI 通过只说明离线测试通过，不是真实 QQ 验收。** 具体做法见 [DECISIONS.md](DECISIONS.md) 的“CI”一节。

**发布：** 另一个工作流 `.github/workflows/release.yml` 在推送 `v1.0.0`（正式发布）或 `v1.0.0-rc1`（预发布）这样的标签时，或者工作分支的头提交是发布请求时（2026-12-23 起，见“发布是怎么做出来的”），把服务器版发布到 GitHub Release（先打包并在 Debian 12 容器里做安装检查，再跑分成 4 片的离线测试，都通过才发布）；推送到工作分支、改到发布相关文件的 PR 和手动触发时只打包和做容器检查，不发布（工作分支上的发布请求提交除外）。它只用运行时自带的令牌，只有发布那一个任务有写权限。**它在 GitHub 上跑通过一次：2026-12-15 仓库所有者推了 `v1.0.0-rc1`，发出了第一个预发布（第一个正式发布 `v1.0.0` 是 2026-12-17，见 `DECISIONS.md`）。那一次测试还不分片。同一天改成分 4 片之后推了 `v1.0.0-rc2`，分片后的流程也跑通一次，发出了第二个预发布，用了 8 分 19 秒（rc1 约 27 分钟）。** 见上面“从 GitHub Release 安装”和 [DECISIONS.md](DECISIONS.md) 的“用户定的（2026-12-11，服务器版发布到 GitHub Release）”。

## 排错

下表里 `openrouter_key_limit`、`openrouter_credits`、`residual`、判定熔断、`/stop`、失败句上限这几行只用模拟环境验证过，真实 QQ 和真实模型没有测。

| 现象 | 处理 |
|---|---|
| `status` 显示付费暂停 `crash_unsettled` 或 `usage_missing` | 有回合费用不明（可洛进程被杀，或回复发出了却没有用量数字；被中止的回合只要已经发出一段、又没有用量数字，也算这种）。Key 上有差额就按差额结清；Key 上 15 分钟、至少 3 次读取都没有差额，就按 0 结清（来源 `key_delta_none`）。之后如果又出现这笔费用，会记成差额。不想等可以用 `clo budget accept-unsettled` 按预留额结清。直连 Anthropic 时，当天第一次被杀或崩溃不暂停，只按预留额记账并告警，同一天第二次才暂停（你 2026-12-25 定的） |
| 付费暂停 `key_read_failed` | 读不到 Key。读到干净结果后自动恢复 |
| 付费暂停 `residual` | Key 上有本地记录解释不了的花费。先核对 OpenRouter 账单。这笔差额按上海日累计，之后的读数和充值都不会让它减少，所以通常要到上海时间零点后的第一次 Key 读取才解除。没有命令能提前解除，在那之前付费工作一直停着 |
| 付费暂停 `usage_unavailable` | 以前带 OpenClaw 的版本留下的暂停（宿主的用量事件不可用），这一版不再产生它，但从旧的 `clo.db` 带过来时还在，不会自动恢复。用 `clo budget clear-pause` 解除，再重启可洛进程 |
| 付费暂停 `openrouter_key_limit` | Key 的每日限额用完了：OpenRouter 的错误这样说，或者读 Key 时剩余额度为 0。读到 Key 有额度时自动解除；还有未结算记录的话，先转成 `usage_missing`。真实的报错形状没有观察过 |
| 付费暂停 `openrouter_credits` | OpenRouter 账户没钱了：错误这样说，或者 402 没有说明来源。读 Key 看不出余额，所以暂停满 1 小时后，下一次干净的读取才解除（连接时每 10 分钟读一次）。钱还是不够的话，一次判定的 402 或主模型连续 3 次失败就会再暂停。充值后可以用 `clo budget clear-pause` 马上解除；这时如果还有未结算记录或已知差额，付费仍然停着，命令会直说原因和办法 |
| `status` 的暂停行写着“判定 熔断中” | 判定模型连续 3 次超时或出错。只停判定：点名和插话静默（`skipped:decision_paused`），真实 @ 和回复可洛照常，付费不暂停。10 分钟后放行一次试探，成功就恢复，失败再等 10 分钟。带危险词的消息熔断时也能过，有自己的名额。没有手动解除的命令。告警 `decision_paused` 只有一次 |
| 关闭码 4914 或 4915 | 平台关闭了连接，已停止，不重连。**处理完平台那边的事再** `clo ack terminal` 然后 `clo start`（服务器版装了服务的：`systemctl --user start clo-qq`） |
| 引用了一句话 @ 她，她说看不到那句 | 日志的 `quote` 是 `none`：`unknown` 是那句不在内存里，或者编号对不上；`own_gone` 是她自己以前的话已经清掉了，或者那是程序替她发的固定句、告知，本来就不进内存。请对方把那句贴出来 |
| 预算花完或付费暂停时，有人 @ 了却完全没回复 | 失败句每群每个钟点最多 2 条（`failline_rate`），说额度用完的那两句同一个人每个钟点 1 条、每群 6 条（`quotaline_rate`），超过后静默，不算故障，也没有告警。下一个钟点又有名额。带危险词的消息例外，有告警 `crisis_refused` |
| `doctor` 提醒 `config_drift` | `config.json` 里还留着以前模板的旧默认值（每次回答搜 2 次、每天搜 10 次），和现在的默认不一样。不挡启动，也不挡 live。照它给的 `clo config unset …` 做就用现在的默认；是你有意留的就不用管 |
| `doctor` 提醒 `notice_text`，或 `clo status` 说那之后告知文字改过 | 这个群是用 `/clo notice` 告知的，之后版本升级改了告知文字。“已告知”没有动，要不要重新发由你定。`clo group notice-show <群>` 看现在的文字 |
| `读不到模型目录：网络错误（…）` | 括号里是网络错误的代码，比如 `ECONNRESET`、`ENOTFOUND`。再运行一次；一直这样就检查网络 |
| 引用了图片，她却说没看到 | `events.jsonl` 里那条消息的 `image_read` 是 `none`：QQ 给的引用里没有能读的图（比如合并转发，或者没见过的形状）。请对方把图片和话发在同一条消息里 |
| 她说图片太大、太长看不了 | `image_read` 是 `too_long`（有一边超过 8000 像素，服务方的上限）或 `too_big`（文件太大）。普通 JPEG 照片会自动缩小（`reason` 是 `shrunk` 就是缩小后发出去了）；还是看不了时，可能是长截图（截出要看的一段）、不是普通 JPEG（截图重发）、原文件超过 20 MB，或者下载加缩小超过了 10 秒（不勾“原图”再发一次） |
| 打开了看图，她却说图片没下载下来 | 看 `events.jsonl` 里的 `image_read`：`reason` 是 `host` 时，这个域名不在表里，记下的 `host` 如果是 QQ 的，用 `clo config set images.hosts '["<域名>"]'` 加上；`http` 多半是图片地址过期了，请对方重发。没有在真实 QQ 上试过 |
| 告警 `image_rejected` 或 `image_paused` | 服务方拒收了带图的请求，那个回合记 0。错误写明是图片的问题时（只有直连 Anthropic 会写明，走 OpenRouter 时都算说不清），那个人当天的图不再读；说不清时当天累计 3 次就所有人停读，第二天恢复。文字照常回答 |
| 发送结果不确定（`uncertain`） | 绝不重发。去群里看有没有发出去 |
| `clo alerts push` 说故障 webhook 没有收下 | 对方没返回 2xx、超时或连不上。下次推送重发，已经发出的种类可能重复。地址不打印，自己核对 `.env` 里的 `CLO_ALERT_WEBHOOK_URL` |
| `doctor` 提醒 `alert_webhook` | `CLO_ALERT_WEBHOOK_URL` 不是 https 地址或写不对。只是提醒，不挡启动；推送时会拒绝 |
| 告警 `bot_failed` 或 `bot_down`（服务器版装了故障 webhook 时） | `clo-qq` 服务进入了 failed，或在运行但心跳不更新。看 `systemctl --user status clo-qq` 和 `journalctl --user -u clo-qq` |
| 服务器版：命令说“这个版本不是在用的版本”，退出码 78 | 你运行的是 `~/.local/share/clo-qq/releases/` 下不是 `current` 指的那个版本的 `bin/clo`（比如终端还停在旧版本的目录里）。所有版本共用一份配置和状态，旧版本的程序不能碰它。改用 `~/.local/bin/clo`，或 `~/.local/share/clo-qq/current/bin/clo`。只做了离线测试 |
| 服务器版：命令说 `current` 不存在或指向的目录不在了 | 安装没有做完（`npm ci` 失败时安装脚本不建 `current`），或者这个链接被动过。安装没做完的：照安装脚本的提示删掉那一个没装完的版本目录，再运行一次安装脚本。这一条只做了离线测试 |
| 服务器版：命令说“这份程序不在 ~/.local/share/clo-qq 里” | 这棵目录是从别处复制来的，或者 `HOME` 不是安装它的那个用户的。它不会去用另一个位置的配置和状态。用安装脚本在这个用户下重新安装 |
| 服务器版：`clo upgrade` 退出码 26，或 `clo status` 的“升级：”一行说还没收尾 | 已经切到新版本，但没连上或没核对完，这时是 dry-run。看 `clo upgrade --status`，处理好原因后 `clo upgrade --continue`；要回原来的版本 `clo upgrade --abort`（新版本已经改过数据库格式时不行）。只做了离线测试 |
| 服务器版：`clo upgrade` 退出码 24 | 已经放回原来的版本，但服务没能重新启动，现在是停着的。查 `journalctl --user -u clo-qq`，再 `systemctl --user start clo-qq` |
| 服务器版：`doctor` 报 `release_manifest` 或 `release_modules` 失败，`clo start` 说“在用的发布目录没有通过完整性核对” | 在用的版本目录里的文件和发布清单（`MANIFEST.sha256`）对不上，或 `node_modules` 和安装时记下的清单（`NODE_MODULES.sha256`）对不上：文件被改过、被删了，或多了别的文件。这时不启动、不能进 live，也不能切换到这样的版本（用户定的，2026-12-16）。`clo doctor`、`clo status`、`clo stop` 照常能用。修复：`clo upgrade --version <版本>` 换到一个完整的版本（已经在 `releases/` 下的坏目录先自己删掉，会重新下载），或 `clo upgrade --rollback`；不要手改版本目录。这个核对只能发现意外的改动和手改：能写这个目录的人也能改清单，它不说明发布是谁构建的。只做了离线测试 |
| 服务器版：`doctor` 提醒 `lock_release` | `~/.config/clo-qq/versions.lock.json` 里随版本带的部分和在用的版本不一样：`current` 被手动改过，或这个文件被手改过。换版本只用 `clo upgrade`。只是提醒，不挡启动 |
| 旧布局的目录里 `bin/clo upgrade` 说“目标版本的程序不认识 clo upgrade 的预检” | `v1.0.0-rc1`、`v1.0.0-rc2` 的升级到不了新布局的版本（退出码 23，服务没有停）。照“从旧布局的目录搬过来”用 `clo move` 搬一次。这句话是照旧版本的代码读出来的，没有实际试过 |
| `stop` 说查不到进程状态 | PowerShell 或 WMI 这次没答上来，进程可能还在跑。没有动它，PID 文件保留。稍后再 `clo stop` |
| `stop` 说读不到它的命令行 | 它很可能是用更高权限启动的，还在运行。没有动它，PID 文件保留。从启动它的 shell 里运行 |
| `stop` 说 `clo start` 可能还在运行 | 启动锁被占着，没有动任何进程。等 `start` 结束再 `clo stop` |
| `mode live` 报 `key_limit` | `budget.keyDailyLimitUsd` 和 OpenRouter 上的限额不同。改成相同的再试 |
| `status` 显示“硬上限未核实” | 只在用 Anthropic 时。启动时声明不全，或者进程拿的 Key 不是声明绑定的那个（`hard_cap`）。付费工作停着。`clo mode dry-run`、`clo stop`，确认 `.env` 里的 Key 在专用工作区里，再 `clo ack hard-cap`。只用模拟环境验证过 |
| 付费暂停 `anthropic_credits`、`anthropic_spend_limit`、`anthropic_permission`、`anthropic_price_unexpected` | 只在直连 Anthropic 时：余额用完、到了工作区的花费上限、403 没有权限（多半是地区或账户的问题，从不算拒答），或者价格不在预期（快速模式，或者美国区、速度这两项读不到或是别的值；明确写着美国区的按 1.1 倍算，不暂停）。查明后用 `clo budget clear-pause` 解除，原因还在就立刻再暂停。这些错误的真实形状都没有观察过，只用模拟环境验证过 |
| 直连 Anthropic 时付费暂停 `provider_fail` | 主模型连续 3 次失败，429、529 也算。她每隔 10 分钟放一条真实 @ 或回复她的消息去试一次（不带搜索），答上来就自己恢复（你 2026-12-25 定的）；当天额度到线或不在 live 时不试。`clo status` 会写清楚现在会不会试、为什么不试。不想等就 `clo budget clear-pause`（有没收到用量的记录时，先 `clo budget accept-unsettled`），下一次失败会立刻再暂停。只用模拟环境验证过 |
| 要回退到只认第 1 版 `clo.db` 的旧版本 | 旧版本拒绝打开第 2 版的库，回退只能用升级前的备份。**备份里没有升级之后写进 `clo.db` 的任何东西，丢的不只是花费**：终止关闭（4914、4915）、全局和分群暂停（包括平台错误码引起的）、插话的自动暂停、付费暂停、没确认的告警都会没有，旧版本启动后照常重连、照常发送。dry-run 也会连 QQ，所以 dry-run 挡不住重连。回退前先 `clo status`：有终止关闭、付费暂停、插话的自动暂停或没确认的告警时不要回退，先按这张表里各自那一行处理完（告警看过后 `clo status --ack`）；只剩全局或分群暂停的，记下来，回退之后、启动之前在旧版本上用 `clo pause` 重新暂停。旧版本只会用 OpenRouter，在用 Anthropic 的先 `clo provider use openrouter --confirm`（启用 QQ 时加 `--qq-platform-notified`）。步骤：`clo stop`，用 `status` 确认没有进程（有记录的、没记录的都没有）；把 `clo.db`、`clo.db-wal`、`clo.db-shm` 三个文件一起移出这个文件夹，只留下 `-wal` 的话它会被重放到恢复的库上；再把 `clo.db.v1.bak` 移成（改名为）`clo.db`。旧版本不认识这些文件，不会清理它们：移出去的三个文件由你自己删除，里面是升级之后的记录，没有正文和显示名。备份里的账本会少算升级之后的花费，所以到下一个上海日开始之前保持 dry-run。备份按“数据和隐私”里的期限删除，过了期限就没有了 |
| `status` 有告警 `crisis_refused` 或 `crisis_dropped_on_stop` | 一条带危险词、或被判定为危险的消息没有得到完整回复：名额用完、判定失败、预算不够或付费暂停，或者正在跑的回合被 `/stop`、看门狗、暂停、被动窗口到期、出口拒绝打断（原因写在告警里，`/stop` 的是 `owner_stop`）；`crisis_dropped_on_stop` 是停机时还在排队或正在跑。这两种告警都明写了 crisis，看 `status`、日志或 `clo.db` 的人能知道这个群里有一条消息走过危险路线。这些只用模拟环境验证过 |
| 某群被自动暂停 | 平台返回了群错误码。确认后 `clo resume --group <群>` |
| 插话被自动暂停 | 一天两次内容违规。确认后 `clo resume --interject` |
| 进程被杀或重启后 | 未完成的回合不补答，因为正文不落盘。已处理过的消息不会再答 |
| `doctor` 报 `system_prompt` | 有人手改了生成的系统提示词，或者 `persona/` 改了还没有 apply。运行 `clo apply` |
| `doctor` 提醒 `openclaw_leftovers` 或 `config_old_keys` | 以前的版本留下的 OpenClaw 数据或配置项，见“数据和隐私”。只是提醒，不挡启动 |
| `start` 说端口 18790（或 `gatewayPort`）有程序在监听 | 可能是以前的版本留下、没有记录的 OpenClaw Gateway。程序不动它，也不启动：确认它是什么，自己停掉，再启动 |
| 记录的 PID 被别的进程占用 | `stop` 不会动它，只删过期的 PID 文件 |
| 模型拒答、`/stop`、回合超时 | 只影响这一个回合：预留额先记着，用第一行的办法结清，不停别人的回合。例外是中止前已经发出一段、又没有用量数字的回合，按第一行暂停付费。**连续 3 次**主模型调用失败才付费暂停（`provider_fail`），读到干净的 Key 后恢复。这个暂停解除时计数清零，中途被别的原因改写过也一样；还没到 3 次的计数不清。判定模型单独计数，不影响付费。真实的 403 没有遇到过，所以地区错误的真实形状仍然不知道：探测工具只把结构化标记算确认，文字里出现 region 这类词只记成疑似（`region_suspected`） |
| owner 发了 `/stop` | 正在跑的回合停止，普通回合之后不再发失败句。正在跑的是危险回合时：还什么都没发出去，就发一次失败句（这一句不受每钟点 2 条的上限，也不占名额，但暂停时不发，发送满了时在被动窗口内等一次空位），并告警 `crisis_refused`（`owner_stop`，`state` 写着失败句发没发出去）；已经发出一段的，不发失败句，照样告警。被中止的回合已经发出一段又没有用量数字时，按 `usage_missing` 暂停付费。排在 `/stop` 之前、还没开始的真实 @、回复可洛、点名和插话都结束，**不回复，也不花钱**（`skipped:owner_stop`）。带危险词的消息不算在内，照常处理；但插话路线除非判定说是危险，否则也停。`/stop` 之后发的消息照常回答，只有和 `/stop` 同一秒的 @ 或点名例外：跳过，不调模型，不发失败句，不预留（带危险词的照常处理；用户 2026-11-06 定的，只离线测过）。真实 QQ 上的时间戳没有查。普通成员发 `/stop` 没有效果 |

## 其他文档

| 文档 | 内容 |
|---|---|
| [DEPLOYMENT.md](DEPLOYMENT.md) | 现状、在哪里验证过、未解决事项、已知限制、付费探测工具 |
| [DECISIONS.md](DECISIONS.md) | 决定和理由，平台实测得到的事实 |
| [docs/group-chat-design.md](docs/group-chat-design.md) | 群聊部分的设计（英文） |
| [docs/own-runtime.md](docs/own-runtime.md) | 现在的运行时：怎么做的、和以前的 OpenClaw 路线有什么不同、测试 |
| [docs/server-layout.md](docs/server-layout.md) | 服务器版的合同（英文），写的是新布局：程序、配置、状态各在哪里，安装脚本，`bin/clo`，`clo run` 的退出码，systemd 用户单元，装和卸，`clo move`，`clo upgrade`（切 `current` 链接、回滚、清理），发布流程。**新布局在一台真实服务器的测试群里装过一次（2026-12-17，一次样本），`clo upgrade` 在真实服务器上跑过两次（2026-12-17，各一次样本），回滚和卸载没有在真实服务器上跑过**；旧布局也在测试群里跑过一次（2026-12-15，一次样本），真实群都没有跑过 |
| [docs/xdg-layout-design.md](docs/xdg-layout-design.md) | 新布局原来的设计稿，现在只剩一段指向上面那份合同和 `DECISIONS.md` 的说明 |
| [docs/provider-contract.md](docs/provider-contract.md) | 模型接口层的合同（英文）：两种接口的请求、结算、暂停，以及还没确认的事实 |
| [docs/cost-options.md](docs/cost-options.md) | 记下来、还没有实现的省钱办法，和排除的办法 |
| [docs/q0a-guide.zh.md](docs/q0a-guide.zh.md) | 只监听、不回复的实测指引 |
| [docs/wiring-trial.md](docs/wiring-trial.md) | 第一次离线接线试验的报告（OpenClaw，留作历史） |
| [persona/](persona/) | 人设、内容范围、判定提示词、告知草稿 |

**许可证：** [AGPL-3.0-only](LICENSE)，`persona/` 里的人设文字也一样。如果你改了代码，又让别人通过网络和改过的版本互动，比如拉进群里给群友用，第 13 条要求你的版本显著地向这些人提供获取对应源码的途径。程序不会替你做这件事，条文也没有细说聊天机器人怎样才算“显著”，这要你自己判断。不改代码只是运行，这一条不适用。这段是说明，不是法律意见。
