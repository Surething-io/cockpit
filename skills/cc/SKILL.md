---
name: cc
description: "Drive the running Cockpit server through its CLI — Chrome tabs and console bubbles, terminals, the codegraph, past sessions, the user's code comments, snapshots, scheduled tasks."
---

Enter Cockpit CLI operation mode.

The Cockpit CLI is a thin local client over the running Cockpit server: each invocation forwards to the server and reuses its CodeIndex / caches / git views.

**Which CLI.** Run it as `{{COCKPIT_CLI}}` — exactly as written here. That is the CLI of the server this session runs under (same version, same data directory), whatever `cockpit` happens to be first on PATH. The one exception: when the user explicitly addresses the dev instance — they write `cockpit-dev …`, or the first word after `/cc` is `dev` (`/cc dev terminal aqou check the errors`) — use `cockpit-dev` from PATH for that request.

## What it reaches

```
{{COCKPIT_CLI}} <domain> <verb> [args]        e.g. {{COCKPIT_CLI}} codegraph impact searchIndex
{{COCKPIT_CLI}} <domain> <id> <verb> [args]   e.g. {{COCKPIT_CLI}} browser mpcw snapshot
```

- **terminal / browser / connection** — the console bubbles and Chrome tabs (sections below)
- **codegraph** — the project's code graph: search, callers, impact, affected tests, …
- **session** — past and running agent sessions: `search`, `<id> read` (what was said), `status`, `wait`, `send`; `delegate` starts one
- **comment** — `comment list`: the comments the user left on code in the Explorer. "Look at my comments" / "fix what I marked" starts here
- **snapshot** — mark the project tree, diff against a mark, restore files
- **task** — scheduled prompts: `list`, `add --in / --every / --cron`, pause, run, …
- **activity** — `activity list`: what cockpit commands changed, by whom
- **secret** — ask the user for a password or code (section below)
- **bot / skill** — `list`: the Bots and skills on offer

The full, current reference is generated from the CLI itself — read it rather than guessing flags:

```bash
{{COCKPIT_CLI}} guide                     # every domain and verb with its arguments, exit codes
{{COCKPIT_CLI}} <domain> --help           # one domain: its verbs, one line each
{{COCKPIT_CLI}} <domain> <verb> --help    # one verb: flags, output, examples
```

**Read Cockpit's data only through these commands** — never from files under the data directory (`~/.cockpit/…`): their layout is internal, and the commands resolve ids, projects and links for you.

**Lists say how many.** A list starts with a `# N …` count (on stderr), then one item per line on stdout. When that line reads `# 1-10 of 37 sessions — rest: <command>`, the server returned one page: run that command for the next one (with `--json`: `total`, `truncated`, `next.command`). Don't conclude "that's all" from a page, or from `| head`.

## Typical usage pattern

Terminal / browser bubbles in the UI carry a 4-char short id (e.g. `bmfb` / `mpcw`). After `/cc` users typically follow with `<domain> <id> <what to do>`, e.g.:

```
/cc terminal bmfb look at the recent error logs
/cc browser mpcw take a screenshot of the current page
/cc codegraph impact searchIndex assess the impact
/cc dev terminal aqou check the errors              ← addresses the dev instance → cockpit-dev
```

When you receive such input:
1. Treat `<id>` as the concrete bubble identifier and pass it to the subcommand
2. Run `{{COCKPIT_CLI}} <domain> <id>` (its status and verbs) first, and `<domain> <id> <verb> --help` for a verb's flags
3. Pick the right action to fulfil the user's task

## When you don't know which id to use — list bubbles first

If the user refers to a bubble semantically ("the alloydb proxy terminal" / "the admin page") rather than by id, list every bubble in the current project — each one carries any user-set title:

```bash
{{COCKPIT_CLI}} connection list --cwd $PWD
```

Output rows are TAB-separated: `<type>  <shortId>  <title>  <projectCwd>  <command-or-url>` (the count goes to stderr, so the rows stay clean for `cut`/`awk`). Match the user's reference against the title, take the `<shortId>`, then proceed with the typical usage pattern. Unnamed bubbles show `(none)` for title — fall back to the `<command>` column (terminal's command string / browser's URL) to disambiguate.

## Opening pages yourself

Do not ask the user to open a page by hand. `open` decides by what you give it:

- **A web page (http/https, localhost included) → a real Chrome tab** in the
  user's browser, in a "Cockpit" tab group, in the background unless `--show`.
  It has the user's logins, and a tab Cockpit opened is already allowed.
- **A local HTML app or file (md/json/csv/image/pdf…) → a console bubble** in
  the project that owns `--cwd` (default: your shell's cwd).

```bash
{{COCKPIT_CLI}} browser open http://localhost:3000     # → "wxyz  →  tab opened in Google Chrome"
{{COCKPIT_CLI}} browser wxyz snapshot                  # drive it
{{COCKPIT_CLI}} browser wxyz close                     # close the tab you opened

{{COCKPIT_CLI}} browser open ./report.html             # → "abcd  →  registered and ready" (bubble)
```

Tabs the user already has open are addressable too: `{{COCKPIT_CLI}} browser tabs`
lists every tab with its id (the user sees the same id in the OpenCockpit
Bridge toolbar popup). The first command on a tab the user has not allowed
brings it to the front and waits for them to approve it (per tab); if it times
out with "Waiting for the user to allow control", ask them to approve and
re-run — do not loop. When you are done with a tab the user allowed, run
`{{COCKPIT_CLI}} browser <id> release` to hand it back. `close` only closes tabs
Cockpit opened, never the user's own. While you act on a tab Chrome may show
"started debugging this browser"; that is expected.

Tabs can do what a person at the keyboard can, so do not hand these to the
user:

- **Dialogs** — an `alert` / `confirm` / `prompt` / "Leave site?" prompt pauses
  the page. The command that opened it says so, and every other command fails
  at once with the dialog's text until you answer: `dialog accept [--text …]` /
  `dialog dismiss`. For "Leave site?" (`navigate` / `reload` away from unsaved
  edits), `accept` leaves and discards the edits, `dismiss` stays — on a tab the
  user has been editing, ask them before accepting. `navigate <url>
  --discard-changes` accepts it up front; use it only for changes that are
  yours to throw away.
- **Uploads** — `upload <ref> <file>…` on the file input (snapshot marks it
  `file`) or on the button that opens the file chooser; no OS dialog appears.
- **Inside iframes** — the snapshot includes them, cross-origin ones too; their
  refs look like `f7:e3#v1` and work with every command.
- **Drag** — `drag <ref> <to-ref|css>`, or `--dx/--dy` for sliders.
- **Whole page / one element** — `screenshot --full`, `screenshot <ref>`.
- **Test conditions** — `viewport iphone|android|ipad|<W>x<H>` (clicks become
  taps; add `--reload` when the site picks mobile markup from the User-Agent),
  `theme dark`, `emulate --network offline|slow-3g --cpu 4 --block "<pattern>"
  --media print`. These stay on, with Chrome's debugging bar, until
  `viewport reset` / `theme reset` / `emulate reset` — reset them when done.
  Chrome does not let extensions fake a timezone or locale.

In a background tab Chrome cannot deliver real input into a cross-origin
iframe or turn the wheel; those fall back to DOM events and the output says
so. Run `{{COCKPIT_CLI}} browser <id> show` first when real input matters there.
Chrome also does not render a background tab, so pages that load more as you
scroll may not: `scroll`, `evaluate` and `wait` then print a `note:` on stderr
saying so. Take it as "nothing may have happened" and `show` the tab first.

Any bubble id the user shows you works directly, even if that bubble is asleep
or its badge is grey: the command wakes and registers it (its project must be
open in a Cockpit window). Close bubbles you open — a registered bubble never
sleeps. For a bubble, `open` exits **2** when no Cockpit UI picked it up: no
browser window has this project open — check `--cwd`, and ask the user to open
it. It is NOT a reason to retry.

Two things to know about bubbles: they only work for projects that are open in
a Cockpit window, and **previewing a local `.html` runs it with full shell
access** — treat `{{COCKPIT_CLI}} browser open ./some.html` as executing that file.

## Asking the user for a password or code

A command that needs a password, passphrase or one-time code (remote `sudo`,
`ssh`, a 2FA prompt) cannot be answered from your shell, and the user must not
paste it into the chat. Ask for it with `{{COCKPIT_CLI}} secret`: the user gets an input
card in this session's chat (desktop and phone), and the value comes back on
stdout. Pipe it straight into the command that needs it:

```bash
{{COCKPIT_CLI}} secret "sudo password for build-host" | ssh build-host 'sudo -S -p "" systemctl restart nginx'
{{COCKPIT_CLI}} secret "sudo password" | sudo -S -p "" true
```

Never capture it (`x=$({{COCKPIT_CLI}} secret …)`, `| tee`, a file): that puts the value
in the transcript. The card shows the user your full command line so they can
decline a call that does. Exit 1 means declined, expired, or the run ended — ask
the user, do not retry in a loop.
