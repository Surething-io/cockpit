<p align="center">
  <a href="https://opencockpit.dev">
    <img src="public/icons/icon-128x128.png" width="80" alt="OpenCockpit logo" />
  </a>
</p>

<h1 align="center">OpenCockpit — the open-source AI coding Cockpit for any model</h1>

<p align="center">
  <strong>One seat. One AI. Everything under control.</strong><br/>
  <sub><code>/ˈkɒkpɪt/</code> — like an aircraft cockpit</sub>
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
  <a href="README.md">English</a> · <a href="README.zh.md">中文</a> · <a href="https://opencockpit.dev">Website</a> · <a href="https://opencockpit.dev/en/blog/">Blog</a>
</p>

---

> **OpenCockpit is an open-source, self-hosted AI coding Cockpit.** Run any model — Claude, Codex, Grok Build, Gemini (Antigravity), DeepSeek, GLM, Kimi, Ark, Bailian or local Ollama — one per tab, side by side. Let the agent drive your browser, databases and code graph, review every change it makes, and open it all from your desktop or your phone.

https://github.com/user-attachments/assets/18f1a5dc-64f3-4ff6-b9fc-9cd08181fbb8

```bash
npm i -g @surething/cockpit && cockpit
```

## Why Cockpit?

Claude Code and Codex now ship desktop apps with parallel sessions, terminals and diffs — built around one vendor's agent and one vendor's models. Most open-source GUIs wrap those CLIs in a window. Cockpit is a different kind of tool: an open-source Cockpit you host yourself, where

- **any model runs natively** — paste an API key or a coding-plan key; no vendor CLI to install per model;
- **the agent works your whole environment** — your logged-in Chrome, your databases and the code graph, not just files and a terminal;
- **every change is reviewable** — a snapshot per tool call, Bash included, and review commands that check the work;
- **it goes where you are** — the desktop app, your phone, or any browser. Fully local: no telemetry, keys stay on your machine.

## Features

### 1. Any model, natively

**Claude** (default, official Agent SDK), **Codex**, **Grok Build**, **Antigravity** (Gemini, via Google's `agy` CLI), **DeepSeek**, **GLM**, **Kimi**, **Ark** (Volcengine Coding Plan), **Bailian** (Alibaba Cloud Token Plan) and local **Ollama**. Claude, Codex, Grok and Antigravity reuse their CLI's login. The rest need no CLI at all: paste an API key or a coding-plan key into the tab's model picker (nothing for Ollama), and the embedded [Pi](https://github.com/earendil-works/pi) coding agent runs them with tools, subagents, compaction, and image support and thinking levels per model.

Open two chats side by side and send a message to the other pane to compare answers. → [Engines](https://opencockpit.dev/en/docs/agent/engines/)

### 2. An agent that works your whole environment

- **Read code** — file browser with Git changes and history, blame, branches and worktrees, LSP, Vi editing. **Code Map** draws every function as a chip with caller / callee pins (TS/JS, Python, Go, Rust); **CodeGraph** answers who-calls-what, change impact and co-edit history for both you and the agent (`/cg`).
- **Drive the browser and databases** — Console bubbles for your logged-in Chrome tabs (via the [OpenCockpit Bridge](https://opencockpit.dev/en/docs/console/chrome-extension/) extension), PostgreSQL, MySQL, Redis and Neo4j, next to a full terminal.
- **Build small tools** — `/html` generates a local app whose page can run shell commands through `window.cockpit.bash`. → [HTML apps](https://opencockpit.dev/en/docs/agent/html-apps/)
- Also: `!command` to run shell from chat, image attachments, quick instructions, a context inspector, and notes.

### 3. Every change reviewable, from requirements to review

- **Snapshots** — every tool call (Bash included) is snapshotted, with 7 days of local history, and opens as a per-call or per-turn diff; line comments on any file go back to the AI as context.
- **Built-in commands** for each stage of the work → [Skills](https://opencockpit.dev/en/docs/agent/skills/)
  - Plan: `/qa` clarify · `/spec` specify · `/design` technical design
  - Build: `/go` implement · `/pair` work it through together
  - Understand: `/ex` deep analysis · `/fx` root cause · `/learn` a new field fast · `/cg` code graph
  - Review: `/cr` code · `/ar` architecture · `/rf` what makes it hard to change · `/tr` tests
  - Tools: `/html` · `/skillify` · `/new-branch` · `/cc` drive Cockpit from the CLI
- **Custom Skills** — any `SKILL.md`, added from the Skills sidebar, shows up in the `/` menu.
- **Bots** — persistent, file-native subagents: create one with `/bot`, tag it with `@name`; each turn runs in its own inspectable session. Any existing session can be tagged the same way. → [Bots](https://opencockpit.dev/en/docs/agent/bots/)
- **Delegate and find** — `/dl` hands a sub-task to a new session in any project on any engine; `/ss` finds a past session from one sentence.
- **Workflows** — Run several `/` or `@` lines in one message as a [workflow](https://opencockpit.dev/en/docs/agent/workflows/).
- **Scheduled tasks** — One-time, interval or cron (with a time zone) [scheduled tasks](https://opencockpit.dev/en/docs/agent/scheduled-tasks/) that continue the current chat or run in a session of their own; with No history context on, each run starts clean. `/task` turns what the chat just did into a reusable `TASK.md` folder.

### 4. Anywhere

- **Desktop app** for macOS and Windows — a dedicated window onto your local server. → [Desktop app](https://opencockpit.dev/en/docs/get-started/desktop-app/)
- **Android app** — scan a QR code to connect; one app holds several computers. → [Phone app](https://opencockpit.dev/en/docs/get-started/phone-app/)
- **Phone UI** at `/m` — new chats, model pickers, dictation and history; scan the QR code in the top bar to open it.
- **Remote access** over Tailscale or your LAN, with token authentication. → [Remote access](https://opencockpit.dev/en/docs/get-started/remote-access/)

## How it compares

An honest snapshot as of December 2026 — each tool wins somewhere. "—" means we didn't find it in their docs. Spotted an error? PRs welcome.

|  | **OpenCockpit** | Claude Code Desktop | Codex app | OpenCode |
|---|---|---|---|---|
| Open source | ✅ MIT | ❌ | CLI and app server (Apache-2.0); app not listed | ✅ MIT |
| Models | ✅ **9 engines**, incl. coding plans (GLM, Kimi, Ark, Bailian) natively | Claude (others via env-var overrides) | OpenAI | ✅ any provider key |
| Agent drives your logged-in browser | ✅ Chrome bubbles | ✅ Claude in Chrome | — | — |
| Agent drives your databases | ✅ Postgres / MySQL / Redis / Neo4j | — | — | — |
| Change snapshot per tool call, incl. Bash | ✅ | checkpoints | — | — |
| Phone | ✅ phone UI to your own machine | ✅ remote control | ✅ ChatGPT app (preview) | web UI over a private network |
| Newest vendor features on day one | ⏳ tracks the Agent SDK with a lag | ✅ first party | ✅ first party | n/a |
| Cost | free; pay the engine you bring, $0 with Ollama | paid Claude plan | ChatGPT plan | free; pay your provider |

**Pick Claude Code Desktop or the Codex app** for first-party polish with one vendor. **Pick OpenCode** for an open, provider-agnostic agent in your terminal. **Pick OpenCockpit** for an open Cockpit around any model — one that drives your browser and databases, keeps every change reviewable, and runs on a machine you control.

## Get started

No install? [Try it online](https://opencockpit.dev/try) — read-only sandbox, no AI chat.

**Requirements:** macOS, Linux or Windows ([experimental](#windows)) · Node.js ≥ 22.19 · Git · [Claude Code](https://docs.anthropic.com/en/docs/claude-code) for the default engine · optionally Chrome / Edge / another Chromium for browser bubbles.

```bash
npm install -g @surething/cockpit
cockpit                # start → http://localhost:3457
cockpit ~/my-project   # open a directory as a project
cockpit start          # run in the background (also: status / restart / stop)
cockpit update         # update in place, or click the version pill in the sidebar
cockpit app install    # install the desktop app (macOS / Windows)
```

Other engines are set up per tab — see [Engines](https://opencockpit.dev/en/docs/agent/engines/). Token auth, reverse proxies and every command are in the [CLI reference](https://opencockpit.dev/en/docs/reference/cli/).

### Windows

Experimental: tested in CI, with far less real-world use than macOS and Linux. The Console runs commands in PowerShell. Skills and HTML apps use bash, so install [Git for Windows](https://git-scm.com/download/win) for those. Or run everything inside WSL2 as an ordinary Linux install — but keep Cockpit and your code on the same side, since Windows and WSL paths don't resolve across.

### From source

```bash
git clone https://github.com/Surething-io/cockpit.git
cd cockpit
npm install
npm run setup       # build + npm link (registers `cockpit`)
npm run dev         # dev server → http://localhost:3456
```

## Read more

- 📖 [Documentation](https://opencockpit.dev/en/docs/)
- 📖 [What is a Code Graph (and why your AI needs one)](https://opencockpit.dev/en/blog/code-graph-for-ai-agents/)
- 📖 [How to run 5 Claude Code sessions in parallel](https://opencockpit.dev/en/blog/parallel-claude-code-sessions/)
- 📖 [Full blog](https://opencockpit.dev/en/blog/) · 📋 [Changelog](https://opencockpit.dev/en/changelog/)

## Tech stack

Next.js 16 · React 19 · TypeScript · TailwindCSS · xterm.js · node-pty · Shiki · tree-sitter (WASM) · i18next · Claude Agent SDK · Pi coding agent

## Contributing

Issues and PRs welcome. See [CONTRIBUTING.md](CONTRIBUTING.md) and the [OpenCockpit docs](https://opencockpit.dev/en/docs/). Questions, ideas, or show-and-tell: [r/opencockpit](https://www.reddit.com/r/opencockpit/).

## License

[MIT](LICENSE) © Surething
