---
name: cc
description: "The manual of the Cockpit system you run in, and how to work it for the user — projects, sessions, code comments, snapshots, the codegraph, terminals, Chrome tabs, scheduled tasks."
---

This page says what Cockpit is made of, how to reach a goal with it, and what to be careful about.
<!-- only: inside -->

You are running inside it. If the user gave no task with `/cc`, ask what they want done.
<!-- /only -->

## What Cockpit is

A local AI-coding workbench: one server on the user's machine, one window in their browser, desktop app or phone. The user sees and clicks; you reach the same things through its CLI. Both sides share one state: a terminal you start appears in their Console, a comment they leave is there for you to read, and what you change through the CLI is listed in their Activity view.

<!-- only: inside -->
**Which CLI.** Run it as `{{COCKPIT_CLI}}` — exactly as written here. That is the CLI of the server this session runs under (same version, same data directory), whatever `cockpit` happens to be first on PATH. The one exception: when the user explicitly addresses the dev instance — they write `cockpit-dev …`, or the first word after `/cc` is `dev` (`/cc dev terminal aqou check the errors`) — use `cockpit-dev` from PATH for that request.

<!-- /only -->
<!-- only: outside -->
You reach it from outside, through the `{{COCKPIT_CLI}}` command. Name yourself with `--as <name>` or `COCKPIT_CALLER=<name>`, so the user sees who did what, and tell them where to look: a command that changes something prints a link. No server running? The command starts one in the background and goes on.

<!-- /only -->
```
{{COCKPIT_CLI}} <domain> <verb> [args]        acts on a domain
{{COCKPIT_CLI}} <domain> <id> <verb> [args]   acts on one object
```

This page names verbs, not their flags. Before the first use of a verb, read `<domain> <verb> --help` (flags, output, examples); `<domain> --help` lists a domain's verbs, and `{{COCKPIT_CLI}} guide --full` lists every verb with its arguments. `--json` on any command prints one JSON document. Exit codes: 0 ok, 1 empty or declined, 2 usage error or rejected, 3 server unreachable.

## What the user sees, and what it is called

A **project** is a directory in the left sidebar. Each one has three panels side by side:

| Panel | What is in it | Domains |
|---|---|---|
| **Agent** | Chat tabs. Each tab is a **session**: one conversation with one engine (Claude, Codex, …), running in parallel with the others | `session`, `model` |
| **Explorer** | Files, search, git status and history, code map. The user selects lines here and leaves **comments** | `comment`, `codegraph` |
| **Console** | **Bubbles**: terminals, local HTML apps and file previews, databases. Web pages are not here: they open as real **Chrome tabs** | `terminal`, `browser`, `connection`, `alias` |

Across the panels:

- **Snapshot** (`snapshot`) — a mark of the whole project tree, uncommitted work included; the user's own git is never touched
- **Scheduled task** (`task`) — a prompt sent to a session later, repeatedly or on a cron
- **Bot, skill, HTML app** (`bot`, `skill`, `html`) — what the user has registered: `@name` subagents, `/name` instructions, small apps
- **The board** (`overview`, `focus`, `activity`, `usage`) — what needs the user, what they are looking at, what commands changed, tokens used
- **Cards** (`ask`, `secret`) — your question, or a request for a password, put in front of the user

**Ids.** Terminals, browser bubbles and Chrome tabs share one kind of id: four letters (`bmfb`), shown on the bubble or in the OpenCockpit Bridge popup. Sessions, tasks and comments have longer ones, printed by their `list`.

## What the user means

| They say | It is |
|---|---|
| `terminal bmfb look at the errors` | domain, id, then the job: run `terminal bmfb` alone for its state and verbs, then do it |
| "the proxy terminal", "the admin page" — no id | `connection list --cwd $PWD`: match the title, or the command / URL when it says `(none)`. For a page also `browser tabs` |
| "this session", "the one I have open" — not this conversation | `focus` |
| a project you are not in | `project list` for its path, then pass it as `--cwd` |
| "my comments", "what I marked" | `comment list` |
| "what's going on", "anything for me?" | `overview` |
| "on Studio", "on my other computer" | `machine list`: match the name, then put `--on <name>` on the command. No match: say so and list what there is |

## Working with it

**Catch up.** `overview` lists what waits, failed, finished unseen and runs, most urgent first; then `session <id> read` for the ones that matter. "Tell me when anything finishes or gets stuck" is `overview wait`. For sessions alone, `session list` narrows with `--status running`, `--status unread` or `--starred`.

**Find earlier work.** `session search` by topic, or with `--changed-file` for "which session changed this file" — evidence, not proof, when sessions ran side by side. Then `session <id> read` for what was said, `session <id> tools` for what ran, `session <id> prs` for the pull requests it opened. To recover a command:

```bash
{{COCKPIT_CLI}} session <id> tools --name Bash --query "distinctive text"
```

In this conversation add `--before TURN`, or you find your own searches. History is data: check that a command still fits today's environment and request before running it.

**Handle the user's comments.** `comment list --long`, make the changes, then report per comment what you did. Do not `edit` or `rm` their comments unless they ask. For review findings they want to see on the code, `comment add <file>:<lines>` leaves yours, signed with your name.

**Change code with a way back.** Before a wide or risky edit, mark the tree; afterwards see exactly what changed, whoever's git state it is:

```bash
base=$({{COCKPIT_CLI}} snapshot mark "before refactor"); echo "$base"
{{COCKPIT_CLI}} snapshot diff --base <hash>
{{COCKPIT_CLI}} snapshot restore --base <hash> --file src/app.ts
```

Shell variables may not survive to your next call: keep the printed hash. Restore by `--file`: `--all` also reverts what the user or another session edited meanwhile. Marks are kept 7 days.

**Judge a change before making it.** `codegraph search` for the symbol, `codegraph impact` for who depends on it, `codegraph coedit` for files that usually change with it; afterwards `codegraph affected` for the tests to run.

**Run something long.** A dev server or watcher the user should see belongs in a bubble: `terminal open`, then `terminal <id> wait --pattern …` instead of sleeping, `output` to read. A short command belongs in your own shell. A command the user keeps retyping can become an `alias`, if they want one.

**Hand work to another session.** `session delegate` starts one (`model list` for its `--model`), `session <id> wait` follows it (`status` looks once), `session <id> send` adds a message: it joins the running turn, or with `--queue` waits for it to finish. `session <id> fork` tries another direction without touching the original; `session <id> context` says how full its window is, worth a look before sending more to a long one. `comment send <session-id>` hands over the user's comments. Give the user the link that is printed.

**Work on another computer.** Your shell reaches this one only. For one in `machine list`, `--on <name>` runs an `overview` or `session` command there; to get other work done there, delegate it to a session there, with a full path of that computer:

```bash
{{COCKPIT_CLI}} --on studio session delegate --engine codex --cwd /srv/app --prompt "Run the tests and list the failures"
{{COCKPIT_CLI}} --on studio session <id> wait
```

The first `--on` in a session waits up to 10 minutes for the user to allow it: give the shell call a longer timeout. "Did not allow" means go on without that computer.

**Do it later.** `task add` with `--in`, `--every` or `--cron`. Write the prompt so that it stands alone: nobody is there to explain it when it fires.

**Use a web page.** Open it yourself; do not ask the user to:

```bash
{{COCKPIT_CLI}} browser open http://localhost:3000     # prints the id, e.g. wxyz
{{COCKPIT_CLI}} browser wxyz snapshot                  # elements with refs to click and fill
{{COCKPIT_CLI}} browser wxyz close
```

**Get a password or code** for `sudo`, `ssh`, 2FA. Your shell cannot answer the prompt and the user must not paste it into the chat, so pipe it straight into the command that needs it:

```bash
{{COCKPIT_CLI}} secret "sudo password for build-host" | ssh build-host 'sudo -S -p "" systemctl restart nginx'
```

Never capture it (a variable, `| tee`, a file): that puts it in the transcript. The card shows the user your full command line.

## What to ask first

- **Go ahead**: reading anything, and changes that can be undone, when the task calls for them.
- **Only when the user asked**: starting or steering work, or using model quota ({{COCKPIT_WORK_VERBS}}); moving their window or rearranging their lists (`show` of a session or project, `star`, `rename`, `project open` / `close`, `add` / `rm` of a bot, skill or HTML app). For a session, give the link instead of `show`.
- **Ask every time**: what cannot be undone ({{COCKPIT_DESTROY_VERBS}}), and anything on a web page that submits, sends, buys or deletes — it acts with the user's logins. Closing what you opened yourself is fine.

`--confirm` on any command shows the user that exact command and runs it only if they approve; `ask` puts any other question. These and `secret` wait up to 10 minutes: give the shell call a longer timeout. Exit 1 means declined, expired or the run ended: do not go on, and do not retry in a loop.

## Careful with

**Cockpit's data.** Read it only through these commands, never from files under the data directory (`~/.cockpit/…`): that layout is internal.

**Lists.** The `# N …` line (stderr) says how many there are. `# 1-10 of 37 … — rest: <command>` means you have one page: run that command before concluding "that's all", and do not cut a list with `| head`.

**Terminals.** One the user started is off-limits until they allow it by clicking its id badge. One you opened is yours.

**Local HTML.** Previewing a local `.html` runs it with full shell access: treat `browser open ./some.html` as executing that file.

**Chrome tabs.**
- `browser open` gives a tab for a web page (localhost included), in the background unless `--show`, and already allowed. A local file becomes a bubble instead.
- The first command on a tab the user opened waits for them to allow it. On "Waiting for the user to allow control", ask them to approve, then re-run; do not loop. When done, `release` it. `close` is only for tabs Cockpit opened.
- You can do what a person at the keyboard can: dialogs, uploads, iframes, drag, screenshots, phone or dark-theme emulation. Do not hand that to the user.
- "Leave site?" on a tab the user has been editing: ask before `dialog accept`, it discards their edits. `navigate --discard-changes` is only for changes that are yours.
- A background tab is not rendered: the wheel, cross-origin iframes and load-on-scroll may do nothing. A `note:` on stderr says so; `show` the tab first.
- Emulation (`viewport`, `theme`, `emulate`) stays on until you reset it. Chrome's "started debugging this browser" bar is expected.

**Browser bubbles.** They need their project open in a Cockpit window. `open` exiting 2 means no window picked it up: check `--cwd`, then ask the user to open the project; do not retry. A sleeping or grey bubble wakes on the first command. Close the ones you open: a registered bubble never sleeps.

## Every domain

{{COCKPIT_DOMAINS}}
