OpenCockpit 支持 10 个 AI 引擎，包括 Claude、Codex、Antigravity（Gemini）、Grok Build、DeepSeek、GLM、Kimi、Ark(火山方舟)、Bailian(阿里云百炼)和本地 Ollama。每个 Agent tab 选一个,不同 tab 可以随意混用。本页讲每个引擎怎么登录、有哪些模型、有哪些限制。

之前靠覆盖 `ANTHROPIC_BASE_URL` 或在 Claude Code 前面架网关来换模型?[Claude Code 接 GLM、Kimi、DeepSeek,不用改环境变量](/zh/blog/claude-code-with-glm-kimi-deepseek/) 对比了那种做法和按 tab 选引擎。

## Overview

| 引擎 | 登录 | 模型 | 图片 | 计费 |
|---|---|---|---|---|
| [Claude](#claude) | `claude` CLI 登录 | 每个会话自选 | ✅ | Anthropic;每个会话显示 USD |
| [Codex](#codex) | `codex` CLI 登录 | 每个会话自选 | ✅ | OpenAI 订阅 |
| [Antigravity](#antigravity) | 运行 `agy` 用 Google 账号登录 | `agy models` 列出的 Gemini 模型 | 视模型而定 | Google 账号套餐 |
| [Grok Build](#grok-build) | `grok login` | Grok 4.7 / 4.6 / 4.5 | ✅ | xAI 订阅 |
| [DeepSeek](#deepseek) | API key | 实时列表 | 看模型 | 预充值余额 |
| [GLM](#glm) | API key | 实时列表 | 看模型 | Coding Plan 额度或按量 |
| [Kimi](#kimi) | API key | 实时列表,按会员等级 | ✅ | Kimi Code 订阅额度 |
| [Ark](#ark) | API key | 套餐的模型表 | 看模型 | 火山方舟 Coding Plan |
| [Bailian](#bailian) | API key | 套餐的模型表 | 看模型 | 阿里云百炼 Token Plan |
| [Ollama](#ollama) | 不需要 | 你拉过的模型 | 看模型 | 免费,可离线 |

新建 tab 默认是 **Claude**。给已有 tab 换引擎会开新会话 —— 每个引擎的对话格式不同。会话浏览器(侧栏顶部网格图标)能看到所有引擎的会话。

## Claude · Codex · Grok Build

这三个由各自厂商的工具驱动,Cockpit 直接复用那边已有的登录态,不用往 Cockpit 里粘任何东西。

### Claude

Cockpit 的默认引擎,通过 Claude Agent SDK 运行。你给 `claude` CLI 配过的东西 —— 订阅、项目设置、MCP 服务器 —— 在 Cockpit 里同样生效。

```bash
npm install -g @anthropic-ai/claude-code
claude   # 按提示在浏览器里登录一次
```

- **模型:** 新会话默认用你上次在这个浏览器或 App 里选的 Claude 模型。没选过的话,Cockpit 读 `~/.claude/settings.json`(或 `$CLAUDE_CONFIG_DIR/settings.json`)里的 `model`,也没有就用内置默认模型。已有会话保持自己的模型不变。
- **图片:** PNG / JPEG / WEBP / GIF,每张最大 5 MB,一条消息可以带多张。
- **成本:** 每条消息都显示 token 和会话的 USD 累计。
- **第一条消息就报 "Not logged in"** —— 在终端跑 `claude` 把登录走完;Cockpit 只能用那边已经能用的登录态。

### Codex

Cockpit 在底层跑 OpenAI 的 `codex` CLI,用你的 Codex / ChatGPT 登录。装好 CLI(见 OpenAI 文档),跑一次 `codex` 登录,然后在引擎菜单选 **Codex**。

- **模型:** 新会话默认用你上次在这个浏览器或 App 里选的 Codex 模型。没选过的话,Cockpit 读 `~/.codex/config.toml`(或 `$CODEX_HOME/config.toml`)顶层的 `model`,也没有就用内置默认模型。已有会话保持自己的模型不变。
- **图片:** 以文件形式传给 CLI。
- **成本:** 不显示 —— 去 OpenAI 控制台看。
- **"`codex` not found" 或发了没反应** —— CLI 不在 PATH 上(用 `codex --version` 确认)。登录过期就再跑一次 `codex`。

### Grok Build

Cockpit 自带一份固定版本的 xAI [Grok Build CLI](https://x.ai/cli),通过 ACP 驱动它。跑一次 `grok login`(`grok` 不在 PATH 上就用 `~/.grok/bin/grok login`),然后在引擎菜单选 **Grok**。即使设置了 `XAI_API_KEY`,也用订阅登录态。

- **模型:** 固定菜单 —— Grok 4.7(默认)、4.6、4.5 —— 外加**推理档位**(Low / Medium / High(默认) / Extra High),都按会话保存。
- **会话:** 续聊、fork、删除某一轮都跟 CLI 自己的上下文保持同步。展示用的历史在 `~/.cockpit/grok/sessions`。
- **成本:** 不显示 —— 去 xAI 账户看。
- **"Grok subscription authentication failed"** —— 没登录或登录过期,再跑一次 `grok login`。

## Antigravity

在运行 OpenCockpit 的电脑上安装 Google 的 Antigravity CLI。在终端运行 `agy`，用 Google 账号登录。新建 Agent 标签页，选择 **Antigravity**，再选择 Gemini 模型。OpenCockpit 会复用终端的登录状态，无需填写 API Key。

运行 `agy models` 可以查看当前账号可用的模型。如果列表为空，请重新运行 `agy` 确认登录状态。

**请仅在可信项目中使用。** 对话期间，OpenCockpit 会自动批准 Antigravity 的工具调用，包括修改文件和运行终端命令。

## 纯 Key 引擎

DeepSeek、GLM、Kimi、Ark、Bailian 的用法完全一样,Ollama 也跑在同一个运行时上。这一节讲它们的共性,下面各引擎只写不一样的地方。

### 配 key

新 tab 的引擎菜单里选好引擎,**点 tab 头部的模型选择器**,把 key 粘进 **API Key** 并保存。选择器里有直达供应商 key 页面的链接。key 只存在本机的 `~/.cockpit/<引擎>/credentials.json` —— 不在 `settings.json`,也不在全局 Settings 弹窗里。然后在同一个选择器里选模型。

### 由什么驱动

它们跑的都是嵌在 Cockpit 里的开源 **[Pi](https://github.com/earendil-works/pi) 编程 agent**,打的是供应商的 OpenAI 兼容端点。你能用到:

- 流式回复、内联工具调用、[快照](/zh/docs/agent/snapshots/)、fork、删除某一轮,上下文快满时自动压缩。
- 工具 `read`、`write`、`edit`、`bash`、`grep`、`find`、`ls`,外加 `subagent`:把子任务交给子 agent,子 agent 的对话记录在父会话的工具卡片里能打开看。
- 会话存在 `~/.cockpit/pi/sessions/`。

没有:MCP 服务器,联网抓取和搜索。

### 模型与思考档位

Cockpit 只跑它知道**契约**的模型:上下文窗口、输出上限、能不能看图、接受哪些思考档位。它按供应商维护一张核对过的表;Ollama 由它自己上报。

- **思考档位跟着模型走。** tab 头部只显示所选模型接受的档位 —— Off / Low / High / Max、High / Max,或者没有。模型支持的话,新会话默认 High。
- **能不能看图也跟着模型走。** 把图片发给只吃文本的模型,这一轮会报错 *"Model … does not support images"*。
- **未知模型会明确报错**,不会拿猜的上限去跑。供应商实时列表里新出现、Cockpit 还不认识的模型,要等 Cockpit 更新后才能用。

### 成本

token 数总会显示。只有 Pi 的模型目录里带价格时才会出现 USD 数字,而且只是估算;订阅制套餐没有按 token 的账可算。用引擎自己的余额 / 额度按钮,或者去供应商控制台看。

### 常见问题

- **选择器显示 "Set API key"** —— 还没存 key。key 粘在 tab 头部的选择器里,不是全局 Settings 弹窗。
- **"Failed to load models" / 401** —— key 错了、过期了,或者拿错了产品的 key。重新粘一次,留心别夹空格。
- **"Model … does not support images"** —— 换一个能看图的模型,或者换个引擎。

### DeepSeek

到 [platform.deepseek.com](https://platform.deepseek.com/) 拿 key(`sk-…`)。端点:`https://api.deepseek.com/v1`。

- **模型:** 从 DeepSeek 的 `/v1/models` 实时拉取。默认 **`deepseek-v4-pro`** —— 慢一些但更聪明;`flash` 系又快又便宜,也只有它们能看图。
- **余额:** DeepSeek 是预充值的,tab 上有**余额**按钮,只在点击时查询。

### GLM

智谱的模型,通过 BigModel 售卖。到 [BigModel 控制台](https://bigmodel.cn/apikey/platform) 拿 key;它是用点号分开的两段 `<id>.<secret>`,两段都要。

- **模型:** 从 GLM 的 `/models` 实时拉取,接口只返回裸 id(没有展示名和上下文大小)。Cockpit 能跑这 11 个:`glm-4.5`、`glm-4.5-air`、`glm-4.6`、`glm-4.7`、`glm-5`、`glm-5-turbo`、`glm-5.1`、`glm-5.2`、`glm-5.3`、`glm-5.3-flash`、`glm-5.3-flashx`。默认 **`glm-5.3`**。只有 `glm-5.3-flash` 系能看图。`glm-5.3` 及其 Flash 系始终开着思考(Low / High / Max),`glm-5.2` 是 Off / High / Max,更老的模型是 Off / On。
- **额度:** 有 Coding Plan 时,**查询额度**显示滚动 5 小时窗口和按周窗口,比如 `lite · 5h 1990/2000 · 1w 4980/5000`;哪个窗口用完就变红。按量付费的 key 没有套餐可查,会显示查不到,聊天照常。旁边的链接直达 [BigModel 用量页](https://bigmodel.cn/coding-plan/personal/usage)。
- **HTTP 400 "模型不存在"** —— 这个模型没对你的账号开放,从选择器列出的里面挑。

#### 选择区域

GLM 有两套接入点,同一个 key 两边都能用:

| 区域 | 端点 |
|---|---|
| **中国大陆** | `https://open.bigmodel.cn/api/coding/paas/v4` |
| **International**(国际站) | `https://api.z.ai/api/coding/paas/v4` |

GLM 选择器里的 **Region** 默认按界面语言定(English → 国际站,其它 → 中国大陆)。你选过一次就记住,之后改界面语言也不会改路由。会话不绑定区域,随时可以切 —— 连接慢就换另一边试试。

### Kimi

月之暗面的编程模型,走 **Kimi Code**。到 [Kimi Code 控制台](https://www.kimi.com/code/console) 拿 key(`sk-kimi-…`)。Kimi 开放平台(`platform.moonshot.cn`)的 key 是另一个产品,在这里用不了。

- **模型:** 从 `/coding/v1/models` 实时拉取,按会员等级过滤。Cockpit 能跑 `k3`、`k3-256k`、`k3.1-pro`、`k3.1-pro-highspeed`、`kimi-for-coding`、`kimi-for-coding-highspeed`。默认 **`k3`**。都能看图、始终开着思考 —— Low / High / Max,只有老的 `kimi-for-coding-highspeed` 固定为 On。选择器显示 Kimi 为你的账号报的上下文窗口。
- **额度:** **查询额度**显示 7 天的套餐周期和滚动 5 小时窗口,比如 `plan 100/100 · 5h 40/50`。用到一半没响应、按钮又是红的,就等悬停提示里的重置时间。

### Ark

火山方舟的 **Coding Plan**:一个订阅用 DeepSeek、GLM、Kimi 和豆包。在[套餐页](https://ark.volcengine.com/region:cn-beijing/subscription/coding-plan)开通,再到 [API Key 页](https://ark.volcengine.com/region:cn-beijing/apikey) 建一个普通的方舟 key —— 套餐没有单独的 key。

- **计费由端点决定。** 同一个 key 在方舟的按量端点上也能用,但 Cockpit 只调套餐的端点(`https://ark.cn-beijing.volces.com/api/coding/v3`)。没有有效套餐时,这个端点返回 **400 `InvalidSubscription`**,不会按量扣费。
- **用量:** 没有额度接口。模型选择器旁边的链接直达套餐页,那是唯一能看余量的地方。
- **模型:** 套餐没有列模型的接口,选择器显示的是下面这张套餐模型表。默认 **`deepseek-v4-pro`**。每个模型都有 Low / High / Max 思考档位,除 `glm-5.3` 和 `glm-5.3-flash` 外都能关掉(Off)。

| 系列 | 模型 | 能否看图 |
|---|---|---|
| DeepSeek | `deepseek-v4-pro`、`deepseek-v4-flash`、`deepseek-v4.1-flash`、`deepseek-v4.1-flash-economy` | 只有 `v4.1` 系 |
| GLM | `glm-5.4`、`glm-5.3`、`glm-5.3-flash` | 除 `glm-5.3` 外 |
| Kimi | `kimi-k3.1-pro`、`kimi-k2.8-preview` | ✅ |
| 豆包 | `doubao-seed-evolving`、`doubao-seed-2.1-pro`、`doubao-seed-2.1-lite`、`doubao-seed-2.0-mini` | ✅ |

### Bailian

阿里云百炼的 **Token Plan** 个人版:一个订阅用通义千问、DeepSeek、GLM,只在北京提供服务。在 [Token Plan 页](https://bailian.console.aliyun.com/cn-beijing/subscription/token-plan/personal) 开通,并在同一页建 key —— 以 `sk-sp-` 开头。百炼的普通 key 在这里用不了,套餐 key 也用不了按量端点。

- **计费:** 调用走套餐自己的端点(`https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`),永远不会回落到按量。套餐用完时返回 **429 `insufficient_quota`**。
- **用量:** 额度只在套餐页上显示,模型选择器旁边有链接。
- **模型:** 跟 Ark 一样是下面这张套餐模型表。默认 **`qwen4-max`**。思考档位按模型不同,除 `glm-5.3` 和 `glm-5.4` 外都能关掉。

| 系列 | 模型 | 能否看图 |
|---|---|---|
| 通义千问 | `qwen4-max`、`qwen3.8-max`、`qwen3.8-flash`、`qwen3.7-max`、`qwen3.7-plus`、`qwen3.6-flash` | 除 `qwen3.7-max` 外 |
| DeepSeek | `deepseek-v4.1-flash`、`deepseek-v4.1-flash-1017`、`deepseek-v4-pro`、`deepseek-v4-pro-0813`、`deepseek-v4-flash-0731` | 只有 `v4.1` 系 |
| GLM | `glm-5.4`、`glm-5.3`、`glm-5.2` | 只有 `glm-5.4` |

## Ollama

唯一全程跑在你自己机器上的引擎:不要 key,不上云,不按 token 计费。适合离线、不能离开本机的代码,或者自定义模型。

1. 装 [Ollama](https://ollama.com/) 并保持运行(桌面 App,或 `ollama serve`)。Cockpit 不会替你启动它。
2. 拉一个模型。写代码我们推荐 **`qwen4:35b-a3b-q4_K_M`**(下载约 37 GB,需要 Ollama 0.40.21 或更高版本):

```bash
ollama pull qwen4:35b-a3b-q4_K_M
```

内存较小的机器可以改用 `qwen3.8:27b`(下载约 18 GB)。

3. 给它开长上下文(见下)。我们自己在 32 GB 显存的显卡上跑 `qwen4:35b-a3b-q4_K_M`,用 **192K**。
4. 新 tab 的引擎菜单选 **Ollama**。选择器列出你拉过的模型,带每个模型的上下文窗口和思考档位。新 tab 默认用你上次用的模型,没有的话用列表第一个。

Ollama 和[纯 Key 引擎](#由什么驱动)跑在同一个运行时上,工具、快照、fork 都一样,能不能看图和思考档位按每个模型上报的来。Ollama 没报工具能力的模型会被拒绝,提示 *"this model does not report tool support"* —— agent 离不开工具。

### 设置上下文窗口

不专门设置的话,Ollama 提供的上下文远小于模型本身支持的,agent 几次工具调用就能塞满。Cockpit 用 Ollama 实际提供的窗口 —— 先看已加载的 runner,再看模型的 `num_ctx` —— 并在快溢出前压缩。

要让 `qwen4:35b-a3b-q4_K_M` 跑在 192K(196,608 token),可以给整个服务设:

```bash
OLLAMA_CONTEXT_LENGTH=196608 ollama serve
```

或者做一个单独的模型固化进去,然后在 Cockpit 里选 `qwen4:35b-192k`:

```bash
cat > Modelfile <<'MF'
FROM qwen4:35b-a3b-q4_K_M
PARAMETER num_ctx 196608
MF
ollama create qwen4:35b-192k -f Modelfile
```

长窗口在模型权重之外还要额外占内存。模型加载失败或慢得动不了,就把数字调小。
