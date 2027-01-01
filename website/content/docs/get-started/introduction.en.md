OpenCockpit is an open-source, self-hosted AI coding Cockpit — Claude, Codex, DeepSeek, GLM, Kimi, Ark, Bailian or local Ollama, one engine per tab. Everything runs on your machine.

## What you get

- **Any model, natively.** Claude works out of the box. Codex, DeepSeek, GLM (Zhipu), Kimi (Moonshot), Ark (Volcengine), Bailian (Alibaba Cloud), and local Ollama models are one tab away — paste an API key or coding-plan key (or none for Ollama). No CLI to install per vendor.
- **An agent that drives your environment.** A real terminal, your logged-in Chrome, and bubbles for PostgreSQL / MySQL / Redis / Neo4j — all inside one window your agent can drive.
- **Every change reviewable.** Each tool call is snapshotted, Bash included, and opens as a diff; line comments go back to the AI as context.
- **Code-aware navigation.** LSP go-to-definition, a Code Map of function calls, and a `/cg` slash command that lets the AI explore the project graph via HTTP.
- **Multi-project parallel sessions.** Run 5+ agent sessions across separate projects at once. Each one lives in its own tab; you get a desktop toast when any finishes.
- **Browser or desktop app.** Use it in any browser, or in the [desktop app](/en/docs/get-started/desktop-app/) for macOS and Windows. Either way the work runs on your machine, and closing the window leaves it running.
- **On your phone too.** Check progress, reply and start sessions from the phone's browser or the Android [phone app](/en/docs/get-started/phone-app/).

## The three panels

Cockpit's whole UI is three panels rendered in parallel. None of them ever unmount — switching is just a CSS translate. `Cmd+1 / 2 / 3` flips between them; on touch devices you can swipe.

| Panel | Cmd | What it does |
|---|---|---|
| **Agent** | `Cmd+1` | Multi-tab chat with Claude / Codex / DeepSeek / GLM / Kimi / Ark / Bailian / Ollama |
| **Explorer** | `Cmd+2` | File browser, code viewer, Git, LSP, code graph |
| **Console** | `Cmd+3` | Terminal + Browser + DB bubbles, all command-driven |

### Panel 1 — Agent (`Cmd+1`)

The chat surface. Each tab is an independent conversation with whatever engine you picked.

- **Engines.** Claude / Codex / DeepSeek / GLM (Zhipu) / Kimi (Moonshot) / Ark (Volcengine) / Bailian (Alibaba Cloud) / Ollama — switch per tab. Claude works out of the box; the rest need a one-time key (or none for Ollama).
- **Sessions.** Favourite a session to the sidebar, fork it to branch the conversation, search across projects via the Session Browser (sidebar icon), or ask the agent with `/ss` to find a past session by what it was about.
- **AI mode slash commands.** Type `/` to choose how the AI approaches this reply. Feature work can use `/qa` (clarify requirements) → `/spec` (behavior and acceptance criteria) → `/design` (technical design and implementation plan) → `/go` (implement and verify in slices) → `/cr` (code review). Other modes include `/fx` (root-cause analysis), `/ex` (deep analysis), `/cg` (CodeGraph exploration), and `/cc` (Cockpit CLI operation and verification). Simple changes can skip stages; installed `SKILL.md` files appear in the same menu. See [Skills](/en/docs/agent/skills/).
- **Scheduled tasks.** A sidebar panel for one-shot, interval, and cron schedules — run a prompt every morning to summarise yesterday's PRs, every hour to scan release notes, every 5 minutes to babysit a long-running task.
- **Skills.** `SKILL.md` files become callable `/skill-name` commands across all tabs.

[Read more about chat →](/en/docs/agent/sessions/)

### Panel 2 — Explorer (`Cmd+2`)

The code surface. **Five tabs** across the top:

| Tab | Purpose |
|---|---|
| **Tree** | Virtualised file tree with right-click menus (new / copy / delete / copy path). |
| **Search** | Project-wide full-text search + entry point for CodeGraph. |
| **Recent** | Files ordered by access time — your "what was I just looking at?" view. |
| **Status** | Git working tree: staged / unstaged / untracked, with one-click stage / discard. |
| **History** | Git commit log; click any commit for its file list and diff. |

Inside any file:

- **Syntax highlighting** for every common language.
- **Vi mode** in the code editor — `i`, `Esc`, `h/j/k/l`, etc.
- **Cmd+F** to find within the file (regex, case-sensitive, whole word).
- **Cmd+P** for fuzzy file open across the whole project.
- **Right-click on a line** → Blame view with author / commit / time per line.
- **Cmd+click** a symbol → jump to its definition (TypeScript / JavaScript / Python).
- **Code Map** — visualise function callers and callees as a graph.

Whatever Explorer shows you, the AI can query the same graph via `/cg` from the Agent panel — see [CodeGraph](/en/docs/explorer/search/#codegraph).

[Read more about Explorer →](/en/docs/explorer/file-tree/#file-tree)

### Panel 3 — Console (`Cmd+3`)

The "everything else" surface. Type into the input bar at the bottom and Cockpit picks the right bubble type for you:

| Type this | Get this bubble |
|---|---|
| `ls`, `make build`, `pytest`… | One-shot command bubble |
| `zsh`, `bash` | Full interactive terminal — `vim`, `top`, anything you'd run in iTerm |
| `https://example.com` | Opens in a Chrome tab (in the **Cockpit** tab group) the AI can drive |
| `postgresql://...` / `postgres://...` | PostgreSQL bubble |
| `mysql://...` | MySQL bubble |
| `redis://...` | Redis bubble |

Each bubble is draggable; `Cmd+M` maximises the focused one. Bubbles persist across sessions until you close them, and the **CLI** lets external scripts drive them (see [CLI Reference](/en/docs/reference/cli/)).

[Read more about Console →](/en/docs/console/input-bar/)

## Cross-panel features

- **Code references via comments.** In Explorer, select a range of code and add a comment (`Cmd+/` or the floating toolbar). Add as many as you need across files; when you're ready to ask the AI, the **Comments** modal in Agent renders every pinned comment as a formatted block (file path + line range + code + your note) that you can copy straight into chat. This is the supported path for "tell the AI about this specific code" — there is no drag-and-drop.
- **Jump to file from search.** `Cmd+P` opens fuzzy file search and lands you in the Explorer tree at the matched file, ready to comment / preview / blame.
- **Bubbles & tabs ↔ Agent.** Every terminal bubble (one-shot or interactive) carries a **short-ID badge** in its title bar — click it to copy `cockpit terminal <id>`. Every Chrome tab has an id too, shown in the toast when Cockpit opens it and in the extension's popup (`cockpit browser <id>`). Paste either into chat and the AI can drive that exact terminal or tab through Cockpit's CLI.

## Who this is for

If you spend your day driving Claude Code through a terminal and wish you could:

- watch five concurrent agent sessions without `tmux` gymnastics
- swap to Codex or DeepSeek for one task without rebooting your shell
- click a row in the file tree and immediately see Git blame for that line
- have the AI query Postgres and visualise the result without leaving the chat

…then Cockpit is the surface you've been hand-rolling in scripts.

## What this is *not*

- **Not a hosted product.** Everything runs locally; you bring your own keys. There is no SaaS plan.
- **Not a code editor.** Cockpit views and reviews code, but a deep editing experience belongs in VS Code / Cursor / nvim. We integrate cleanly with whatever editor you already use.
- **Not a Claude wrapper.** Claude is the default, but every panel is engine-agnostic. The codebase already ships six model adapters.

## Next steps

- [Quickstart](/en/docs/get-started/quickstart/) — install, run, and a realistic end-to-end task using all three panels
- [Skills](/en/docs/agent/skills/) — the single page most users wish they'd read first
- [Engines Overview](/en/docs/agent/engines/) — add Codex / DeepSeek / GLM / Kimi / Ark / Bailian / Ollama as alternative tabs
