<p align="center">
  <a href="https://opencockpit.dev">
    <img src="public/icons/icon-128x128.png" width="80" alt="OpenCockpit logo" />
  </a>
</p>

<h1 align="center">OpenCockpit —— 开源、自托管的 AI 编程驾驶舱</h1>

<p align="center">
  <strong>One seat. One AI. Everything under control.</strong><br/>
  <sub><code>/ˈkɒkpɪt/</code> —— 像飞机驾驶舱</sub>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@surething/cockpit"><img src="https://img.shields.io/npm/v/@surething/cockpit?color=12a594&label=npm&style=flat-square" alt="npm version"/></a>
  <a href="https://www.npmjs.com/package/@surething/cockpit"><img src="https://img.shields.io/npm/dm/@surething/cockpit?color=12a594&label=downloads&style=flat-square" alt="npm downloads"/></a>
  <a href="https://github.com/Surething-io/cockpit/stargazers"><img src="https://img.shields.io/github/stars/Surething-io/cockpit?color=12a594&style=flat-square" alt="GitHub stars"/></a>
  <a href="https://github.com/Surething-io/cockpit/blob/main/LICENSE"><img src="https://img.shields.io/badge/license-MIT-12a594?style=flat-square" alt="MIT license"/></a>
  <a href="https://opencockpit.dev"><img src="https://img.shields.io/badge/website-opencockpit.dev-12a594?style=flat-square" alt="website"/></a>
  <a href="https://github.com/anthropics/anthropic-sdk-typescript"><img src="https://img.shields.io/badge/built_on-Claude%20Agent%20SDK-12a594?style=flat-square" alt="Built on Claude Agent SDK"/></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh.md">中文</a> · <a href="https://opencockpit.dev">官网</a> · <a href="https://opencockpit.dev/zh/blog/">博客</a>
</p>

---

> **OpenCockpit 是开源、自托管的 AI 编程驾驶舱。** GLM、Kimi、火山方舟、阿里云百炼、DeepSeek 的 Coding Plan 粘一个 Key 就能用，不用为每家装 CLI；Claude、Codex、Grok Build、Gemini（Antigravity）和本地 Ollama 也都支持，每个 tab 一个，并排跑。agent 能操作你的浏览器、数据库和代码调用图，每一处改动都能审；桌面和手机上都能打开。

https://github.com/user-attachments/assets/18f1a5dc-64f3-4ff6-b9fc-9cd08181fbb8

```bash
npm i -g @surething/cockpit && cockpit
```

## 为什么用 Cockpit？

Claude Code 和 Codex 都已经有了自己的桌面 App，多会话、终端、diff 一应俱全 —— 但都围绕一家的 agent、一家的模型。想用国内的 Coding Plan（智谱、Kimi、火山方舟、百炼），只能改环境变量把 Claude Code 指过去，一次一家；开源的图形界面又大多只是给这些 CLI 套一层窗口。Cockpit 是另一类工具：一个你自己部署的开源驾驶舱。

- **国内 Coding Plan 原生接入** —— 粘一个 Key 就能用，不用为每家装 CLI，也不用改环境变量；
- **agent 能操作整个开发环境** —— 你已登录的 Chrome、数据库和代码调用图，而不只是文件和终端；
- **每一处改动可审** —— 每次工具调用都有快照（包括 Bash），再加上一套审查命令；
- **随处可用** —— 桌面 App、手机，或者任意浏览器。完全本地：无遥测，Key 只存在你自己的机器上。

## 功能

### 1. 国内 Coding Plan 原生接入，任意模型

**GLM**（智谱 Coding Plan）、**Kimi**（Kimi Code）、**Ark**（火山方舟 Coding Plan）、**Bailian**（阿里云百炼 Token Plan）、**DeepSeek**：粘一个 Key 到 tab 的模型选择器就能用，不用装任何 CLI。由内嵌的 [Pi](https://github.com/earendil-works/pi) 编程 agent 运行：工具、子 agent、上下文压缩，能否看图和思考档位按模型而定；套餐只走专用端点，不会产生按量费用。

另外支持 **Claude**（默认，官方 Agent SDK）、**Codex**、**Grok Build**、**Antigravity**（Gemini，走 Google 的 `agy` CLI；复用各自 CLI 的登录态）和本地 **Ollama**（不要 Key）。

两个对话可以左右分栏，一键把消息发到另一栏对比答案。→ [引擎](https://opencockpit.dev/zh/docs/agent/engines/)

### 2. agent 能操作整个开发环境

- **读代码** —— 文件浏览器（Git 改动与历史）、blame、分支与 worktree、LSP、Vi 编辑。**Code Map** 把每个函数画成带调用方 / 被调用方引脚的卡片（TS/JS、Python、Go、Rust）；**CodeGraph** 回答谁调用谁、改动影响面和共同修改历史，你和 agent 都能用（`/cg`）。
- **驱动浏览器和数据库** —— Console 里的气泡：已登录的 Chrome 标签页（通过 [OpenCockpit Bridge](https://opencockpit.dev/zh/docs/console/chrome-extension/) 插件）、PostgreSQL、MySQL、Redis、Neo4j，旁边就是完整的终端。
- **做小工具** —— `/html` 生成一个本地应用，页面能通过 `window.cockpit.bash` 执行 shell 命令。→ [HTML 应用](https://opencockpit.dev/zh/docs/agent/html-apps/)
- 另外还有：聊天里用 `!命令` 跑 shell、图片附件、快捷指令、上下文检查器、笔记。

### 3. 每一处改动可审，从需求到审查

- **快照** —— 每次工具调用（包括 Bash）都有快照，本地保留 7 天，按单次调用或整轮看 diff；任意文件上的行级评论可以发回给 AI 当上下文。
- **内置命令**，覆盖工作的每个阶段 → [Skills](https://opencockpit.dev/zh/docs/agent/skills/)
  - 规划：`/qa` 澄清需求 · `/spec` 写规格 · `/design` 技术设计
  - 实现：`/go` 落地 · `/pair` 一起推进
  - 理解：`/ex` 深度分析 · `/fx` 查根因 · `/learn` 快速学一个领域 · `/cg` 代码图
  - 审查：`/cr` 代码 · `/ar` 架构 · `/rf` 哪里难改 · `/tr` 测试
  - 工具：`/html` · `/skillify` · `/new-branch` · `/cc` 用 CLI 操作 Cockpit
- **自定义 Skill** —— 任意 `SKILL.md`，在 Skills 侧栏添加后出现在 `/` 菜单里。
- **Bots** —— 常驻、以文件为本的子 agent：用 `/bot` 创建，`@名字` 召唤；每一轮都在独立、可查看的会话里跑。已有的会话也能这样 `@`。→ [Bots](https://opencockpit.dev/zh/docs/agent/bots/)
- **委派与查找** —— `/dl` 把子任务交给任意项目、任意引擎上的新会话；`/ss` 用一句话找回过去的会话。
- **工作流** —— 一条消息里写多行 `/` 或 `@`，按[工作流](https://opencockpit.dev/zh/docs/agent/workflows/)依次执行。
- **定时任务** —— 一次性、按间隔或 cron（可设时区）的[定时任务](https://opencockpit.dev/zh/docs/agent/scheduled-tasks/)：接着当前会话发，或在自己的会话里跑；打开「不带历史上下文」后每次运行互不影响。`/task` 能把当前对话做过的事整理成可复用的 `TASK.md` 任务目录。

### 4. 随处可用

- **桌面 App**（macOS / Windows）—— 连本机服务的独立窗口。→ [桌面 App](https://opencockpit.dev/zh/docs/get-started/desktop-app/)
- **Android App** —— 扫码连接，一个 App 放多台电脑。→ [手机 App](https://opencockpit.dev/zh/docs/get-started/phone-app/)
- **手机界面** `/m` —— 新建对话、选模型、语音输入、看历史；扫顶栏的二维码直接打开。
- **远程访问**：Tailscale 或局域网，带 token 鉴权。→ [远程访问](https://opencockpit.dev/zh/docs/get-started/remote-access/)

## 横向对比

截至 2026 年 12 月的诚实快照 —— 各有所长。"—" 表示在对方文档里没找到。发现有误？欢迎 PR。

|  | **OpenCockpit** | Claude Code Desktop | Codex app | OpenCode |
|---|---|---|---|---|
| 开源 | ✅ MIT | ❌ | CLI 和 app server 开源（Apache-2.0），App 本身未列入 | ✅ MIT |
| 模型 | ✅ **9 个引擎**，原生接入 GLM、Kimi、火山方舟、百炼等 Coding Plan | Claude（改环境变量可接兼容端点） | OpenAI | ✅ 任意服务商 Key |
| agent 操作已登录的浏览器 | ✅ Chrome 气泡 | ✅ Claude in Chrome | — | — |
| agent 操作数据库 | ✅ Postgres / MySQL / Redis / Neo4j | — | — | — |
| 逐工具调用的改动快照（含 Bash） | ✅ | 检查点 | — | — |
| 手机 | ✅ 手机界面，连你自己的机器 | ✅ 远程操控 | ✅ ChatGPT App（预览） | 内网访问 Web 界面 |
| 厂商新功能首日可用 | ⏳ 跟随 Agent SDK，有延迟 | ✅ 官方 | ✅ 官方 | 不适用 |
| 费用 | 免费；按所带引擎付费，本地 Ollama 可 ¥0 | 付费 Claude 订阅 | ChatGPT 订阅 | 免费；按服务商付费 |

**选 Claude Code Desktop 或 Codex app**：想要单一厂商的官方体验。**选 OpenCode**：想在终端里用一个开源、不绑定服务商的 agent。**选 OpenCockpit**：想要一个围着任意模型的开源驾驶舱 —— 能操作你的浏览器和数据库、每一处改动可审、跑在你自己的机器上，国内 Coding Plan 直接可用。

## 开始使用

不想装？[在线试用](https://opencockpit.dev/try) —— 只读沙箱，不含 AI 对话。

**环境要求：** macOS、Linux 或 Windows（[实验性](#windows)）· Node.js ≥ 22.19 · Git · 默认引擎需要 [Claude Code](https://docs.anthropic.com/en/docs/claude-code) · 浏览器气泡可选 Chrome / Edge 等 Chromium 浏览器。

```bash
npm install -g @surething/cockpit
cockpit                # 启动 → http://localhost:3457
cockpit ~/my-project   # 把某个目录作为项目打开
cockpit start          # 后台运行（还有 status / restart / stop）
cockpit update         # 就地升级，也可以点侧栏的版本号
cockpit app install    # 安装桌面 App（macOS / Windows）
```

其它引擎在 tab 里配置，见[引擎](https://opencockpit.dev/zh/docs/agent/engines/)。token 鉴权、反向代理和全部命令见 [CLI 参考](https://opencockpit.dev/zh/docs/reference/cli/)。

### Windows

实验性支持：CI 有覆盖，但实际使用远少于 macOS 和 Linux。Console 用 PowerShell 执行命令；Skills 和 HTML 应用用 bash，需要装 [Git for Windows](https://git-scm.com/download/win)。也可以把整个 Cockpit 跑在 WSL2 里，当普通 Linux 用 —— 但 Cockpit 和代码要放在同一边，Windows 和 WSL 的路径互相解析不了。

### 从源码安装

```bash
git clone https://github.com/Surething-io/cockpit.git
cd cockpit
npm install
npm run setup       # 构建 + npm link（注册 `cockpit` 命令）
npm run dev         # 开发服务 → http://localhost:3456
```

## 延伸阅读

- 📖 [文档](https://opencockpit.dev/zh/docs/)
- 📖 [Code Graph：给 AI 一张项目图谱](https://opencockpit.dev/zh/blog/code-graph-for-ai-agents/)
- 📖 [如何同时跑 5 个 Claude Code 会话不疯掉](https://opencockpit.dev/zh/blog/parallel-claude-code-sessions/)
- 📖 [全部博客](https://opencockpit.dev/zh/blog/) · 📋 [更新日志](https://opencockpit.dev/zh/changelog/)

## 技术栈

Next.js 16 · React 19 · TypeScript · TailwindCSS · xterm.js · node-pty · Shiki · tree-sitter (WASM) · i18next · Claude Agent SDK · Pi coding agent

## 参与贡献

欢迎 Issue 和 PR。见 [CONTRIBUTING.md](CONTRIBUTING.md) 和 [OpenCockpit 文档](https://opencockpit.dev/zh/docs/)。问题、想法或作品展示：[r/opencockpit](https://www.reddit.com/r/opencockpit/)。

## 许可证

[MIT](LICENSE) © Surething
