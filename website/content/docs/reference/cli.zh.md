`cockpit` 命令由 `npm install -g @surething/cockpit` 安装，用来启动 Cockpit 服务，也让你和你的 agent 能在 shell 里使用 Cockpit 的各项功能。

**服务**

| 命令 | 作用 |
|---|---|
| [`cockpit`](#cockpit) | 在前台启动服务并打开浏览器 |
| [`cockpit start`、`stop`、`restart`、`status`](#后台运行) | 在后台运行 |
| [`cockpit doctor`](#检查环境) | 检查缺少什么，以及怎么修 |
| [`cockpit guide`](#在-cockpit-之外的-agent-里使用) | 让 Cockpit 之外的 agent 学会使用这个 CLI |
| [`cockpit app`](#cockpit-app) | 安装或更新桌面 App |
| [`cockpit update`](#cockpit-update) | 升级到最新版本 |

**域**（共同的用法见[通用约定](#通用约定)）

| 命令 | 作用 |
|---|---|
| [`cockpit overview`](#cockpit-overview) | 所有项目里正在运行和需要你处理的事项 |
| [`cockpit focus`](#cockpit-focus) | 你当前所在的项目、会话和面板 |
| [`cockpit project`](#cockpit-project) | 侧边栏里的项目 |
| [`cockpit session`](#cockpit-session) | 启动、跟踪、继续和搜索 agent 会话 |
| [`cockpit machine`](#cockpit-machine) | 你的其他电脑，配合 `--on` 使用 |
| [`cockpit task`](#cockpit-task) | 定时任务 |
| [`cockpit snapshot`](#cockpit-snapshot) | 给项目做标记、对比、恢复 |
| [`cockpit comment`](#cockpit-comment) | 代码行上的评论 |
| [`cockpit activity`](#cockpit-activity) | CLI 命令做过的改动 |
| [`cockpit bot`](#cockpit-bot) | 已注册的 Bot |
| [`cockpit skill`](#cockpit-skill) | 内置和已注册的 Skills |
| [`cockpit html`](#cockpit-html) | 应用面板里的 HTML 应用 |
| [`cockpit model`](#cockpit-model) | 各引擎可用的模型 |
| [`cockpit usage`](#cockpit-usage) | 本机 Claude 的 token 用量 |
| [`cockpit ask`](#cockpit-ask) | 向用户提问 |
| [`cockpit secret`](#cockpit-secret) | 向用户索取密码或验证码 |
| [`cockpit browser`](#cockpit-browser) | 操作 Chrome 标签页和浏览器气泡 |
| [`cockpit alias`](#cockpit-alias) | 全局 Console 命令别名 |
| [`cockpit terminal`](#cockpit-terminal) | 启动、读取和回应长时间运行的命令 |
| [`cockpit connection`](#cockpit-connection) | 列出所有气泡及标题 |
| [`cockpit codegraph`](#cockpit-codegraph) | 查询代码索引 |

## cockpit

`cockpit` 是主命令，由 `npm install -g @surething/cockpit` 安装。

### 用法

```text
cockpit [path] [options]
```

### 常见形式

在当前目录启动：

```bash
cockpit
```

在指定项目启动：

```bash
cockpit ~/code/my-project
```

启动但不自动开浏览器：

```bash
cockpit . --no-open
```

用别的端口启动：

```bash
cockpit . --port 4000
```

显示版本：

```bash
cockpit -v
```

### 选项

| 标志 | 说明 |
|---|---|
| `-v`、`--version` | 打印版本并退出。 |
| `-h`、`--help` | 显示帮助。 |
| `--port <n>` | 用非默认端口监听。默认 `3457`。 |
| `--no-open` | 启动后不自动开浏览器。 |
| `--token <value>` | 要求**远程**访问携带共享令牌(本机 loopback 仍豁免)。会设置 `COCKPIT_TOKEN`;不传则完全关闭。见[共享令牌访问网关](#共享令牌访问网关)。 |
| `[path]` | 打开的工作目录。默认 `process.cwd()`。 |

### 默认端口

Cockpit 监听 **3457**(dev 模式 **3456**)。可单次用 `--port` 覆盖,或用 `COCKPIT_PORT` 环境变量永久设置:

```bash
COCKPIT_PORT=4000 cockpit
```

两者都设时 `--port` 优先。(`<数据目录>/server.json` 由运行中的服务写入,记录活实例的 pid/端口,供 `cockpit` 子命令和单实例保护使用;服务**不会**回读它来决定端口,手动改无效。)

### 后台运行

```bash
cockpit start          # 关掉终端后继续运行
cockpit status         # 版本、端口、数据目录、日志文件
cockpit restart
cockpit stop           # 会同时结束正在运行的终端和 agent
```

后台服务不绑定项目，请在界面里打开项目。如果运行中的服务启用了令牌，而 `restart` 会丢掉它，确认要继续时加 `--force`。

### 检查环境

```bash
cockpit doctor         # 程序读取用 --json
```

它会检查 Node.js、数据目录、服务、引擎程序、已保存的 API key 和浏览器桥接，并说明缺少的部分怎么修。不需要服务在运行。

### 退出码

在前台运行服务时（其他命令见[通用约定](#通用约定)）：

| 码 | 含义 |
|---|---|
| `0` | 正常退出（服务干净停了） |
| `1` | 服务启动失败（端口被占、权限拒绝、缺 Node 等） |
| `130` | 被 `Ctrl+C` 杀掉（`SIGINT`） |

### 环境变量

| 变量 | 效果 |
|---|---|
| `COCKPIT_HOME` | 数据目录,默认 `~/.cockpit`。指向别处可隔离某个实例的数据 —— 会话、定时任务、终端历史、设置、Skills —— 例如让 dev 实例与 prod 并存而不共享数据。支持 `~`、相对、绝对路径。 |
| `COCKPIT_PORT` | 启动服务的端口，也是其他 `cockpit` 命令连接的端口。未设置时，这些命令使用运行中的服务记录在数据目录里的端口。 |
| `PORT` | 启动服务的端口，优先于 `COCKPIT_PORT`；`--port` 优先于两者。 |
| `COCKPIT_CALLER` | 调用者的名字，同 `--as`。 |
| `COCKPIT_HOST` | 绑定 host。默认 `127.0.0.1`(仅本机);设 `0.0.0.0` 可在局域网 / 云沙盒暴露。 |
| `COCKPIT_TOKEN` | 共享访问令牌（同 `--token`），优先于设置里保存的令牌。两处均未设置时不启用令牌验证。本机直接通过回环地址访问时免验证。详见[下文](#共享令牌访问网关)。 |
| `COCKPIT_TRUSTED_PROXIES` | 可信反向代理的 IPv4、IPv6 地址或 CIDR 网段，用逗号分隔，例如 `10.0.0.5,2001:db8:100::/48`。直接通过回环地址连接的代理会自动识别。 |
| `COCKPIT_NO_OPEN` | 启动后不自动开浏览器(同 `--no-open`)。 |
| `COCKPIT_LOG_LEVEL` | 服务日志级别。 |
| `COCKPIT_FORCE` | 跳过单实例保护(见下)。 |
| `COCKPIT_SNAPSHOT_KEEP_DAYS` | [工具快照](/zh/docs/agent/snapshots/)保留天数。默认 `7`。 |
| `COCKPIT_SNAPSHOT_REPO_TTL_DAYS` | 项目多少天不活跃后整个快照仓库被移除。默认 `30`。 |
| `COCKPIT_SNAPSHOT_MAX_FILE_KB` | 快照跟踪的单文件大小上限(KB)。默认 `2048`(2 MB)。 |
| `COCKPIT_ALLOWED_HOSTS` | 逗号分隔的额外主机名，不带协议或端口。经回环到达的请求可在 `Host` 头中使用这些名称。见下文「Host 与 Origin 校验」。 |
| `COCKPIT_DELEGATE_MAX` | 同时运行的委派会话([`/dl`](/zh/docs/agent/skills/))上限。默认 `10`,必须 ≥ 1。超出的请求直接拒绝。 |

#### 数据目录与起第二个实例

Cockpit 持久化的一切都在数据目录下 —— 默认 `~/.cockpit`,或 `COCKPIT_HOME` 指向的位置。**一份数据目录同时只允许一个实例**:启动时 Cockpit 探测 `/api/health`,若同一数据目录已有活实例,则拒绝启动并提示用 `COCKPIT_HOME`。

要起第二个实例(如 dev 与 prod 并存),给它独立的数据目录:

```bash
COCKPIT_HOME=~/.cockpit-dev cockpit
```

设 `COCKPIT_FORCE=1` 跳过该保护(若是崩溃残留的过期锁,删 `<数据目录>/server.json` 也可)。

#### 共享令牌访问网关

在本机通过 `127.0.0.1` 或 `localhost` 打开 Cockpit，可以在 **设置 → 远程访问** 里生成、复制或更换令牌，然后重启 Cockpit 使新令牌生效。以后启动时会自动读取已保存的令牌。

默认 Cockpit **完全开放** —— 任何能连到端口的人都能用。纯本机安装没问题,但当你把 Cockpit 暴露到局域网或云沙盒(`COCKPIT_HOST=0.0.0.0`)时,打开共享令牌网关:

```bash
cockpit --token 你的密钥        # 或:COCKPIT_TOKEN=你的密钥 cockpit
```

设置令牌后:

- **本机(loopback)请求仍然豁免** —— CLI、`/cg` 片段、自探测,以及跑在本机上的浏览器都无需令牌照常工作。只信任没有转发头的真正 loopback。
- **远程请求必须携带令牌**,可用以下任一方式:
  - `cockpit_token` **cookie**;
  - `Authorization: Bearer <值>` **请求头**(方便 API / WebSocket 客户端);或
  - `?token=<值>` **查询参数** —— 首次访问时服务会写入 cookie 并重定向到干净 URL,让密钥不残留在地址栏 / 历史里。
- 令牌用常数时间比较;错误或缺失一律拒绝。
- 同一客户端 IP 连续验证失败 5 次会被封禁 10 分钟。HTTP 和 WebSocket 共用计数。请求反复只携带同一个无效 Cookie 时，凭据变化前只计一次失败。
- 设置和启动参数都未配置令牌时，Cockpit 不启用令牌验证。

直连时，Cockpit 使用 TCP 对端地址。经回环地址或 `COCKPIT_TRUSTED_PROXIES` 中的代理接入时，Cockpit 从右向左读取 `X-Forwarded-For`，取第一个不在可信列表中的地址。列表只填写你管理或信任的代理。每层可信代理都必须用已验证的客户端地址覆盖该请求头，或在末尾追加它看到的连接来源。代理链无法提供有效的客户端地址时，Cockpit 仍验证令牌，此次失败不计入 IP 封禁。

开启令牌认证后，`~/.cockpit/logs/auth-audit.log`（或 `COCKPIT_HOME` 下的对应路径）
会记录 UTC 时间、已验证的来源 IP（无法确定时为 `null`）和结果。
签发 Cookie 记为 `login_succeeded`，其他请求验证成功记为 `authenticated`
（同一 IP 每 15 分钟最多一次），凭据无效记为 `credential_rejected`，
触发封禁记为 `ip_blocked`。日志达到 10 MiB 时轮转，保留一份归档。

通过 Tailscale 访问的步骤见[本机远程访问](/zh/docs/get-started/remote-access/)。如需在 Linux 上用 systemd 常驻运行，见[服务端部署](/zh/docs/get-started/server-deployment/)。

#### Host 与 Origin 校验

与令牌无关,所有 HTTP 请求和 WebSocket 升级都先经过一道 Host / Origin 校验,挡住浏览器里的网页够到本机 Cockpit 的两条路 —— DNS 重绑定和跨站请求伪造。被拒的请求返回 `403 Forbidden`。

- **经 loopback 到达的请求,必须用允许的 host 名访问 Cockpit:** `localhost`(或 `*.localhost`)、`127.x.x.x` / `::1` 地址、本机主机名(及 `<主机名>.local`)、`COCKPIT_HOST` 设为具体地址时的该值,或 `COCKPIT_ALLOWED_HOSTS` 里列出的名字。来自其他机器的请求(局域网,`COCKPIT_HOST=0.0.0.0`)不做 host 校验。
- **写操作请求(`GET` / `HEAD` / `OPTIONS` 以外)和 WebSocket 升级,若带 `Origin` 头,必须与 `Host` 同源。** 浏览器发这类请求总会带 `Origin`;`curl`、CLI、skill 不带,不受影响。

开启令牌时，经回环代理收到的请求如果带有 `X-Forwarded-For` 等转发头，会交给令牌网关处理。POST 和 WebSocket 升级请求仍要求浏览器的 `Origin` 与原始 `Host` 同源。

## 通用约定

除了管理服务的命令，其余命令都遵循同一套语法：

```text
cockpit <域> <动词> [参数]          操作一个域       cockpit codegraph search getUser
cockpit <域> <id> <动词> [参数]     操作一个对象     cockpit browser qmmm snapshot
```

本页只说明每个域是做什么的。动词的参数、输出和退出码写在它自己的帮助里，始终与你安装的版本一致：

```bash
cockpit --help                      # 所有域和动词（程序读取用 --json）
cockpit session --help              # 一个域的动词
cockpit session delegate --help     # 一个动词
```

- **需要时自动启动服务。** 命令发现服务没在运行，会在后台启动它，然后继续执行。
- **`--json`**：所有命令都支持，输出一个带 `version` 字段的 JSON 文档。
- **列表**在 stdout 上每行一项。总数会先写到 stderr；还有下一页时，会附上取下一页的命令。
- **`--as <名字>`**（或 `COCKPIT_CALLER`）标明调用者，改动会记在这个名字下，见 [`cockpit activity`](#cockpit-activity)。
- **`--on <电脑>`** 在你的另一台电脑上执行 `overview` 或 `session` 命令，见 [`cockpit machine`](#cockpit-machine)。
- **`--confirm`** 会在 Cockpit 里把这条命令原样展示给你，你同意后才执行。

| 退出码 | 含义 |
|---|---|
| `0` | 成功 |
| `1` | 结果为空，或你拒绝了 |
| `2` | 用法错误，或服务拒绝了请求 |
| `3` | 服务连不上、启动失败，或服务出错 |

### 在 Cockpit 之外的 agent 里使用

在 Cockpit 里运行的 agent 已经会用这个 CLI。如果是普通终端里的 Claude Code 或 Codex，可以给它装一个小 skill，指向这个 CLI：

```bash
cockpit guide --install                 # 装给所有找到的 agent；只装一个用 --for claude 或 --for codex
cockpit guide --uninstall
```

`cockpit guide` 输出的就是 agent 读到的说明书，和 Cockpit 里的 [`/cc`](/zh/docs/agent/skills/) 是同一份：Cockpit 由哪些部分组成、常见的事怎么做，以及哪些操作要先问你。`cockpit guide --full` 列出全部命令和参数。哪些操作要先问你，只是对 agent 的提示，不是强制限制；必须等你同意的命令，请加 `--confirm`。

## cockpit overview

汇总所有项目里正在运行、已经失败和等你处理的事项。

```bash
cockpit overview                                  # 等同于 cockpit overview list
cockpit overview wait --kind waiting,failed       # 一直等到有新的事项需要你处理
```

## cockpit focus

你最近使用的项目、会话和面板。`cockpit focus` 等同于 `cockpit focus get`。

## cockpit project

侧边栏里的项目，用目录来指定：`list`、`open`、`close`、`star`、`unstar`，以及在你的 Cockpit 窗口里切到该项目的 `show`。关闭项目不会删除文件和会话。

```bash
cockpit project open ~/code/my-project
```

## cockpit session

在任意引擎上启动 agent 会话、跟踪进度，以及搜索历史会话。

| 动词 | 作用 |
|---|---|
| `delegate` | 在某个项目里用指定引擎启动新会话 |
| `list`、`search` | 最近的会话；全文搜索所有历史提问和回复 |
| `read`、`status`、`wait` | 读对话；看状态和最后一条回复；等到它停止运行 |
| `tools` | 在一个会话里查找工具调用，按引用读取输入或结果 |
| `send`、`stop` | 追加一条消息（加 `--queue` 留到下一轮）；停止当前这一轮 |
| `fork`、`rename`、`star`、`unstar`、`show` | 分叉、改标题、收藏、取消收藏、在你的窗口里打开 |
| `context`、`prs` | 上下文窗口用了多少；它创建过的 PR |

```bash
cockpit session delegate --engine codex --title "Fix the flaky test" --brief brief.md
cockpit session <session-id> wait
cockpit session <session-id> read --message <message-ref>
cockpit session <session-id> tools --name Bash --query "pnpm dev"
cockpit session <session-id> tools --ref <toolRef> --json
cockpit session search "rate limit" --since 2026-12-01
cockpit session search --changed-file src/a.ts --changed-file src/b.ts --long
```

`tools` 按时间从新到旧列出调用。`--query` 在输入值中搜索字面文本，忽略大小写。用 `--before 12` 限定到第 12 轮及之前。复制列表中的 `toolRef`，用 `--ref` 读取完整的已记录输入，或加 `--result` 读取当时保存的结果。检索不会执行历史命令。

用 `--changed-file` 追溯当前项目的文件修改。每个路径传一次，可用 `--cwd` 指定项目根目录。结果按匹配的文件数排序。`edit` 表示工具报告写入成功，`inferred` 表示从脚本推断，`[snapshot]` 表示对应工具的快照也记录了该路径的变化。并发会话可能同时修改文件，判断未提交改动归属时还要核对差异。

点击已保存的提问或回复下方的终端图标，即可复制只输出这条消息正文的命令。也可以从 `read --json` 的结果中获取 `messageRef`。

`wait` 默认最多等 540 秒，到时间即使会话还在运行也会返回。可以再执行一次，或调大 `--budget`。

## cockpit machine

你的其他电脑，在[桌面 App](/zh/docs/get-started/desktop-app/#多台电脑)里添加。`list` 列出 `--on` 使用的名字、地址，以及当前会话是否已获允许。

```bash
cockpit machine list
cockpit --on studio overview
cockpit --on studio session delegate --engine codex --cwd /srv/app --prompt "跑一遍测试"
```

`--on` 要在 Cockpit 的聊天会话里使用，支持 `overview` 和 `session` 命令。会话第一次操作某台电脑时，会请你允许。路径是那台电脑上的路径，所以 `--cwd` 要写完整。见[让会话操作其他电脑](/zh/docs/get-started/desktop-app/#让会话操作其他电脑)。

## cockpit task

[定时任务](/zh/docs/agent/scheduled-tasks/)：延迟、重复或按 cron 执行一段提示词。`list` 和 `add` 不需要 id；`show`、`pause`、`resume`、`run`、`edit`、`read`（清除未读标记）和 `rm` 需要任务 id。

```bash
cockpit task add --in 30m --engine claude --prompt "Check whether the deploy finished"
cockpit task add --cron "0 9 * * 1-5" --engine codex --file ./daily-review.md
```

## cockpit snapshot

给项目目录做标记，包括未提交和未跟踪的文件，之后可以对比或恢复。

```bash
base=$(cockpit snapshot mark "before refactor")
cockpit snapshot diff --base "$base"
cockpit snapshot restore --base "$base" --file src/app.ts
```

`restore --all` 会把标记之后其他人或 agent 的改动也一起还原。标记保留 7 天。见[快照](/zh/docs/agent/snapshots/)。

## cockpit comment

你在 Explorer 里给代码行写的评论：`list`、`add`、`edit`、`rm`，以及把评论发给会话的 `send`。agent 添加的评论会标上它的名字。

```bash
cockpit comment list --long
cockpit comment add src/cart.ts:40-52 "This retries forever when the API answers 500"
```

## cockpit activity

`cockpit activity list` 按时间倒序列出 CLI 命令做过的改动：时间、调用者、内容和位置。点击等网页操作不会记录。

## cockpit bot

已注册的 [Bot](/zh/docs/agent/bots/)：`list`、`add <目录>`、`rm`。移除时保留文件。

## cockpit skill

可用的 [Skills](/zh/docs/agent/skills/)，包括内置的和已注册的：`list`、`add <目录或 SKILL.md>`、`rm`。移除时保留文件。

## cockpit html

应用面板里的 [HTML 应用](/zh/docs/agent/html-apps/)：`list`、`add <file.html>`、`rm`。添加时不会运行，运行用 `cockpit browser open <file>`。

## cockpit model

`cockpit model list` 列出各引擎在本机可用的模型，加 `--engine` 只看一个引擎。

## cockpit usage

本机 Claude 会话的 token 用量，按模型和日期统计。`cockpit usage` 等同于 `cockpit usage get`。不统计其他引擎。

## cockpit ask

向用户提问，最多等 10 分钟。问题显示在聊天里；调用者在 Cockpit 之外时，显示在看板上。

```bash
cockpit ask "Deploy to staging now?" --option "Deploy" --option "Wait until tonight"
```

这是 `cockpit ask question` 的简写。退出码 `1` 表示没有回答，或被拒绝。

## cockpit secret

向用户索取密码或一次性验证码，内容不会出现在聊天里。结果写到 stdout，请直接用管道传给需要它的命令：

```bash
cockpit secret "sudo password for build-host" | ssh build-host 'sudo -S -p "" systemctl restart nginx'
```

这是 `cockpit secret ask` 的简写。

## cockpit browser

`cockpit browser` 用来操作**你的 Chrome** 里的网页，以及 Cockpit Console 里的**浏览器气泡**。需要先安装 [OpenCockpit Bridge 扩展](/zh/docs/console/chrome-extension/#安装)。

- **网页是 Chrome 标签页。** `cockpit browser open <url>` 会在 **Cockpit** 标签页分组里打开它，带着你的登录状态；默认在后台，加 `--show` 切到前台。你自己的标签页也能操作，第一次对未授权的标签页发命令时，会在扩展小面板里询问你。
- **气泡用于本地内容。** `cockpit browser open <file>` 会在文件所属项目的 Console 里打开本地 HTML 应用或文件预览。

每个目标都有一个四字母 id，例如 `qmmm`。标签页的 id 用 `cockpit browser tabs` 或在扩展小面板里查看；气泡的 id 是标题栏上的徽标。

### 速查示例

```bash
# 打开页面并查看
cockpit browser open http://localhost:3000        # 输出 id，例如 qmmm
cockpit browser qmmm snapshot --filter button

# 操作、等待、断言
cockpit browser qmmm fill --selector 'input[name="email"]' --value "user@example.com"
cockpit browser qmmm click --text "Save"
cockpit browser qmmm wait --network-idle
cockpit browser qmmm assert --selector '[role="status"]' --text "Saved"

# 用页面的登录状态请求后端
cockpit browser qmmm fetch /api/users/me

# 模拟慢网络下的手机，然后恢复
cockpit browser qmmm viewport iphone --reload
cockpit browser qmmm emulate --network slow-3g
cockpit browser qmmm viewport reset && cockpit browser qmmm emulate reset
```

### 动词

| 用途 | 动词 |
|---|---|
| 查找和管理目标 | `open`、`tabs`、`list`、`show`、`close`、`release`（收回对标签页的授权） |
| 导航 | `navigate`、`reload`、`back`、`forward` |
| 查看页面 | `snapshot`、`screenshot`、`status`、`url`、`title`、`bounds`、`attrs`、`computed`、`events` |
| 交互 | `click`、`fill`、`type`、`key`、`submit`、`hover`、`focus`、`scroll`、`drag`、`upload`、`dialog` |
| 等待和检查 | `wait`、`assert` |
| 执行代码和请求 | `evaluate`、`fetch` |
| 网络、控制台、性能 | `network`、`network_record`、`network_detail`、`console`、`perf`、`coverage` |
| 页面数据 | `cookies`、`storage`、`set`、`reset` |
| 测试环境 | `viewport`、`emulate`、`theme` |
| 连接状态 | `health` |

### 使用须知

- **优先用 `--text` 和 `--selector`，少用 ref。** `snapshot` 会给每个元素一个 ref，例如 `e5#v3`，页面重新渲染后就会失效。
- **iframe。** 在标签页上，`snapshot` 会包含 iframe，跨域的也包括在内。里面的 ref 形如 `f7:e3#v1`，可以直接使用。要让 `--selector`、`--text` 或 `evaluate` 作用在这个框架里，加 `--frame 7`。
- **真实输入。** 在标签页上，点击、按键和滚动走 Chrome 自己的输入通道；加 `--dom` 改用模拟事件。标签页在后台时，部分输入会改用 DOM 事件，并在输出里注明；需要真实输入就先执行 `show`。
- **无效操作会告警。** `click`、`key`、`submit` 之后页面没有可见变化时，会向 stderr 写警告。本来就不会有变化的，加 `--skip-verify`。
- **弹窗会挡住页面。** 执行 `dialog accept` 或 `dialog dismiss` 之前，其他命令都会失败，并给出弹窗内容。
- **首次使用时才开始抓取。** 在标签页上，`network` 和 `console` 只能看到第一次调用之后的活动；要抓页面加载过程，请重新加载。
- **测试环境会一直生效**，直到重置或执行 `release`。Chrome 不允许扩展模拟时区和语言。
- **不适合的场景：** 持续流式输出或重新渲染超过 10 秒的页面，以及对 LLM 驱动的流程做断言。这类测试请直接针对服务来做。

## cockpit alias

管理全局 Console 命令别名，与 UI 别名管理器共用所选 `COCKPIT_HOME` 的配置：

```bash
cockpit alias list --json
cockpit alias add gclone 'bash ~/scripts/gclone.sh'
cockpit alias set gclone 'bash ~/scripts/gclone.sh --shallow'
cockpit alias rm gclone
```

`add` 拒绝重名；`set` 和 `rm` 要求名称已存在。名称必须是无空白的非空单词。完整命令须作为一个参数传入；shell 单引号可保护 `$1`、双引号和空格。别名管理只原样存储命令，不执行内容。

如果脚本通过 `$1` 读取 URL，保存 `bash ~/scripts/gclone.sh`，然后在 Console 输入 `gclone https://github.com/owner/repo`。现有展开规则把 URL 追加在保存的命令之后，不会替换别名文本中的 `$1`。

写操作保留其他条目，并使用标准活动记录、`--as`、`--json` 和可选的 `--confirm`。JSON 列表包含 `aliases: [{name, command}]` 及标准列表元数据；`set`、`rm` 结果含 `previous`。退出码：0 成功，1 空列表或确认被拒绝，2 参数错误、重名或名称不存在，3 服务或存储失败。

沿用现有先读后整体保存的接口，请避免 CLI 与 UI 同时编辑。已打开的 Console 需要刷新页面，或打开别名管理器再保存，才能使用变更。文件不存在时使用 UI 默认值；文件无法读取或损坏时报告失败，不覆盖原文件。

**交互终端**。使用 New PTY 打开 zsh 或 bash、在 Console 输入单独的 `zsh` 或 `bash`，或者运行 `cockpit terminal open "bash" --pty`，都会在 Shell 启动后加载别名。修改后新开一个 PTY 即可。重新连接已有会话会保留原来的别名。当前会话中 Cockpit 的同名别名优先，个人 Shell 配置文件保持不变。

PTY 使用 Shell 自身的别名展开规则。名称可以包含英文字母、数字、下划线、点、加号和非首位的连字符。空命令和不支持的名称会跳过。脚本、`-c` 命令及其他程序按原方式启动。请求 Bash 登录会话时，Cockpit 通过交互启动文件读取 `/etc/profile` 和首个可读的个人登录配置，此时 Bash 的 `login_shell` 标志关闭。

## cockpit terminal

在 Console 气泡里启动、读取、等待和回应长时间运行的命令，例如开发服务器和构建。

| 动词 | 作用 |
|---|---|
| `list` | 可以操作的终端 |
| `open` | 把命令作为气泡启动，输出它的 id |
| `output` | 读取缓冲的输出，可以全部读取或过滤（`--tail`、`--grep`、`--since`） |
| `wait` | 等到出现匹配内容、输出静默或命令退出 |
| `send` | 输入一行文字，或发送 `--ctrl-c` / `--ctrl-d` |
| `close` | 结束命令并移除气泡 |

```bash
cockpit terminal open "npm run dev"                               # 输出 id，例如 xkcd
cockpit terminal xkcd wait --pattern 'Ready in' --timeout 90
cockpit terminal xkcd output --grep error -i --tail 200
cockpit terminal xkcd send --ctrl-c
```

- **`wait` 必须带条件**：`--pattern`、`--idle` 或 `--exit`。默认 30 秒后放弃，可以用 `--timeout` 调整。
- **你自己启动的终端默认不能操作**，点一下标题栏上的 id 徽标才会接通，绿点表示已接通。用 `open` 启动的终端一开始就是接通的。
- 不支持 `vim`、`top` 这类全屏程序。

## cockpit connection

`cockpit connection list` 列出所有终端气泡和浏览器气泡，以及你给它们起的标题（id 旁边的 ✎ 按钮），方便把 id 和用途对应起来。

```bash
cockpit connection list --cwd "$PWD"        # 只看当前项目；--all 包括已退出的
```

## cockpit codegraph

查询 [CodeGraph](/zh/docs/explorer/search/#codegraph) 和 `/cg` 使用的代码索引。返回的是坐标，也就是文件路径和行号，不是源码。

| 问题 | 动词 |
|---|---|
| 它定义在哪里？ | `search`、`symbols`、`file` |
| 谁调用它、它调用谁、改动会影响哪里？ | `callers`、`callees`、`impact`、`related` |
| 哪些文件经常一起改？ | `coedit` |
| 哪些测试覆盖这些文件？ | `affected` |
| 一个目录的结构是怎样的？ | `edges`、`maps` |
| 哪里有重复代码或风险？ | `clones`、`crap`（复杂度 × 测试覆盖率） |

```bash
cockpit codegraph search getCodeIndex
cockpit codegraph impact searchIndex --depth 2
cockpit codegraph maps src --format markdown
git diff --name-only | cockpit codegraph affected --stdin --as-cmd "vitest run"
```

- **默认不包含测试文件。** 需要时加 `--include-tests`。
- **注意 stderr。** 以 `#` 开头的行会说明索引不完整、排除了测试文件，或只显示了一页。索引不完整时，查不到不代表不存在。
- **名字不存在或有歧义时退出码是 `2`**，不是 `1`。有歧义时用 `--file` 指定文件。
- 超过 512 KiB 的文件不会进入索引。

## cockpit app

`cockpit app` 负责安装和维护 macOS、Windows 上的[桌面 App](/zh/docs/get-started/desktop-app/)，它是本机 Cockpit 的一个窗口。这条命令不需要服务在运行。

```bash
cockpit app install              # 安装与当前 cockpit 版本对应的 App
cockpit app update               # 用当前版本的构建替换已安装的 App
cockpit app uninstall            # 删除 App，~/.cockpit 不受影响
cockpit app status --json        # 当前 cockpit 的版本和桌面壳指纹
```

| 选项 | 适用于 | 含义 |
|---|---|---|
| `--target <路径>` | install / update / uninstall | App 的位置。默认 macOS 是 `~/Applications/OpenCockpit.app`，Windows 是 `%LOCALAPPDATA%\Programs\OpenCockpit`（另建开始菜单快捷方式）。 |
| `--from <zip\|目录\|app>` | install / update | 安装本地构建（比如 `npm run desktop:build` 之后的 `desktop/dist`），不下载。 |
| `--json` | status | 输出机器可读的 JSON。 |

`install` 和 `update` 会从 GitHub Release 下载与当前 cockpit 版本完全对应的 App 包，并用 npm 包里附带的 SHA-256 校验，对不上就什么都不装。App 没有代码签名，但用这种方式写下的文件不带"来自网络"的标记，所以打开时不会弹 Gatekeeper / SmartScreen 提示。源码目录里没有校验和，`install` 会拒绝；请用 `--from` 安装自己的构建。

App 只是一个很少变动的壳，大多数 cockpit 版本都不需要更新 App。`status` 输出这个版本构建时用的壳指纹，运行中的 App 拿它和自己的比较，决定要不要提示更新。`--stage`、`--apply`、`--wait-pid`、`--relaunch` 是给 App 后台更新用的，平时不需要手动使用。

Linux 没有桌面 App，可以把网页装成 [PWA](/zh/docs/get-started/quickstart/#或者装成网页应用pwa)。

## cockpit update

`cockpit update` 把 Cockpit 升级到最新发布版。

```bash
cockpit update
```

服务正在运行时，会原地更新并重启到新版本，正在运行的终端和 agent 会中断。服务没有运行时，只更新已安装的包。以 dev 模式运行的源码目录会拒绝更新。

### 升级时保留什么

你的 Cockpit 数据目录（`~/.cockpit/`）里的一切升级时都不动：

- API key 和引擎设置
- 会话和收藏会话
- 定时任务
- Skills 注册表
- 笔记
- 评审
- Chrome 扩展缓存

只是全局 npm 包被替换。

### 升级后

服务恢复后页面会重新连接。桌面 App 会自己重连，只有新版本改动了 App 本身时才会提示更新 App。

确认：

```bash
cockpit -v
```

### `cockpit update` 失败时

如果运行中的服务拒绝更新或没有响应，先执行 `cockpit stop`，再执行一次 `cockpit update`。

另一个常见原因：安装全局 npm 包需要 root 权限（某些环境下全局 npm 包属 root）。看到 `EACCES` 错误时用 `sudo`：

```bash
sudo npm install -g @surething/cockpit@latest
```

或者更好的方式：一次性修好 npm 权限以后不用 sudo。npm 文档有指南 —— 搜 "resolving EACCES permissions errors npm"。

### 锁定到某个版本

先停止服务（`cockpit stop`），再安装想要的版本：

```bash
npm install -g @surething/cockpit@1.0.42
```

版本列表在 [npmjs.com/package/@surething/cockpit](https://www.npmjs.com/package/@surething/cockpit)。

### 降级

同样的命令 —— 给它你想要的旧版本：

```bash
npm install -g @surething/cockpit@1.0.41
```

你的数据目录在 minor 版本之间向前向后兼容；降级安全。
