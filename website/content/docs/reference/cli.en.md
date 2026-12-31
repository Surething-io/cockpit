The `cockpit` command, installed by `npm install -g @surething/cockpit`, starts the Cockpit server and gives you and your agents a way to use everything in it from a shell.

**Server**

| Command | Purpose |
|---|---|
| [`cockpit`](#cockpit) | Start the server in the foreground and open the browser |
| [`cockpit start`, `stop`, `restart`, `status`](#run-in-the-background) | Run it in the background |
| [`cockpit doctor`](#check-your-setup) | Check what is missing and how to fix it |
| [`cockpit guide`](#use-it-from-an-agent-outside-cockpit) | Tell an agent outside Cockpit how to use this CLI |
| [`cockpit app`](#cockpit-app) | Install or update the desktop app |
| [`cockpit update`](#cockpit-update) | Upgrade to the latest version |

**Domains** — see [Conventions](#conventions) for what they share

| Command | Purpose |
|---|---|
| [`cockpit overview`](#cockpit-overview) | What is running and what needs you, across projects |
| [`cockpit focus`](#cockpit-focus) | The project, session and panel you are on |
| [`cockpit project`](#cockpit-project) | The projects in the sidebar |
| [`cockpit session`](#cockpit-session) | Start, follow, continue and search agent sessions |
| [`cockpit machine`](#cockpit-machine) | Your other computers, for `--on` |
| [`cockpit task`](#cockpit-task) | Scheduled tasks |
| [`cockpit snapshot`](#cockpit-snapshot) | Mark a project, compare, restore |
| [`cockpit comment`](#cockpit-comment) | Comments on lines of code |
| [`cockpit activity`](#cockpit-activity) | What CLI commands changed |
| [`cockpit bot`](#cockpit-bot) | Registered Bots |
| [`cockpit skill`](#cockpit-skill) | Built-in and registered Skills |
| [`cockpit html`](#cockpit-html) | HTML apps in the apps panel |
| [`cockpit model`](#cockpit-model) | Models each engine offers |
| [`cockpit usage`](#cockpit-usage) | Claude token usage on this machine |
| [`cockpit ask`](#cockpit-ask) | Ask the user a question |
| [`cockpit secret`](#cockpit-secret) | Ask the user for a password or code |
| [`cockpit browser`](#cockpit-browser) | Drive Chrome tabs and browser bubbles |
| [`cockpit alias`](#cockpit-alias) | Global Console command aliases |
| [`cockpit terminal`](#cockpit-terminal) | Start, read and answer long-running commands |
| [`cockpit connection`](#cockpit-connection) | List all bubbles with their titles |
| [`cockpit codegraph`](#cockpit-codegraph) | Query the code index |

## cockpit

The `cockpit` binary is the main entry point, installed by `npm install -g @surething/cockpit`.

### Usage

```text
cockpit [path] [options]
```

### Common forms

Start in the current directory:

```bash
cockpit
```

Start in a specific project:

```bash
cockpit ~/code/my-project
```

Start without auto-opening the browser:

```bash
cockpit . --no-open
```

Start on a different port:

```bash
cockpit . --port 4000
```

Show the version:

```bash
cockpit -v
```

### Options

| Flag | Description |
|---|---|
| `-v`, `--version` | Print the version and exit. |
| `-h`, `--help` | Show inline help. |
| `--port <n>` | Listen on a non-default port. Default `3457`. |
| `--no-open` | Don't auto-open the browser after the server starts. |
| `--token <value>` | Require a shared token for **remote** access (loopback stays exempt). Sets `COCKPIT_TOKEN`; off entirely when omitted. See [Shared-token access gate](#shared-token-access-gate). |
| `[path]` | Working directory to open. Defaults to `process.cwd()`. |

### Default port

Cockpit listens on port **3457** (dev mode: **3456**). Override per-run with `--port`, or set it permanently with the `COCKPIT_PORT` environment variable:

```bash
COCKPIT_PORT=4000 cockpit
```

The `--port` flag wins when both are set. (`<data-dir>/server.json` is written by the running server to record the live pid/port for the `cockpit` sub-commands and the single-instance guard — it is **not** read back to choose the port, so editing it by hand has no effect.)

### Run in the background

```bash
cockpit start          # keeps running after you close the terminal
cockpit status         # version, port, data directory, log file
cockpit restart
cockpit stop           # also ends running terminals and agents
```

The background server is not tied to a project; open projects from the UI. If the running server was started with a token and `restart` would drop it, add `--force` to go ahead.

### Check your setup

```bash
cockpit doctor         # --json for programs
```

It checks Node.js, the data directory, the server, the engine binaries, saved API keys and the browser bridge, and says how to fix what is missing. It needs no running server.

### Exit codes

When running the server in the foreground (other commands: see [Conventions](#conventions)):

| Code | Meaning |
|---|---|
| `0` | Normal exit (server stopped cleanly) |
| `1` | Server failed to start (port in use, permission denied, missing Node, …) |
| `130` | Killed by `Ctrl+C` (`SIGINT`) |

### Environment variables

| Variable | Effect |
|---|---|
| `COCKPIT_HOME` | Data directory. Defaults to `~/.cockpit`. Point it elsewhere to isolate an instance's data — sessions, scheduled tasks, terminal history, settings, skills — e.g. run a dev instance beside prod without sharing data. Accepts `~`, relative, or absolute paths. |
| `COCKPIT_PORT` | Port to start the server on, and the port other `cockpit` commands connect to. When unset, those commands use the port the running server recorded in its data directory. |
| `PORT` | Port to start the server on. Takes precedence over `COCKPIT_PORT`; `--port` overrides both. |
| `COCKPIT_CALLER` | Name of the caller, same as `--as`. |
| `COCKPIT_HOST` | Bind host. Default `127.0.0.1` (local only); set `0.0.0.0` to expose on the LAN / in a cloud sandbox. |
| `COCKPIT_TOKEN` | Shared access token (same as `--token`). Takes precedence over the token saved in Settings. Direct loopback requests stay exempt. See [below](#shared-token-access-gate). |
| `COCKPIT_TRUSTED_PROXIES` | Comma-separated IPv4 or IPv6 addresses or CIDR ranges of trusted reverse proxies, for example `10.0.0.5,2001:db8:100::/48`. A proxy connected over loopback is recognized automatically. |
| `COCKPIT_NO_OPEN` | Don't auto-open the browser on start (same as `--no-open`). |
| `COCKPIT_LOG_LEVEL` | Server log level. |
| `COCKPIT_FORCE` | Bypass the single-instance guard (see below). |
| `COCKPIT_SNAPSHOT_KEEP_DAYS` | How many days of [tool-call snapshots](/en/docs/agent/snapshots/) to keep. Default `7`. |
| `COCKPIT_SNAPSHOT_REPO_TTL_DAYS` | Days of inactivity before a project's whole snapshot repo is removed. Default `30`. |
| `COCKPIT_SNAPSHOT_MAX_FILE_KB` | Per-file size cap for snapshot tracking, in KB. Default `2048` (2 MB). |
| `COCKPIT_ALLOWED_HOSTS` | Comma-separated extra host names (no scheme, no port) that requests arriving over loopback may use in their `Host` header. See *Host and Origin check* below. |
| `COCKPIT_DELEGATE_MAX` | Max delegated sessions ([`/dl`](/en/docs/agent/skills/)) running at once. Default `10`; must be ≥ 1. Requests past the cap are rejected. |

#### Data directory & running a second instance

Everything Cockpit persists lives under the data directory — `~/.cockpit` by default, or wherever `COCKPIT_HOME` points. Only **one instance per data directory** may run at a time: on startup Cockpit probes `/api/health`, and if another live instance already owns the same data dir it refuses to start and points you at `COCKPIT_HOME`.

To run a second instance (e.g. dev alongside prod), give it its own data dir:

```bash
COCKPIT_HOME=~/.cockpit-dev cockpit
```

Set `COCKPIT_FORCE=1` to skip the guard (or delete `<data-dir>/server.json` if it's a stale lock left by a crash).

#### Shared-token access gate

Open Cockpit on `127.0.0.1` or `localhost` and go to **Settings → Remote access** to generate, copy, or replace a token. Restart Cockpit to apply it. Later starts reuse the saved token. A token supplied through `--token` or `COCKPIT_TOKEN` takes precedence.

By default Cockpit is **fully open** — anyone who can reach the port can use it. That's fine for a purely local install, but when you expose Cockpit on a LAN or in a cloud sandbox (`COCKPIT_HOST=0.0.0.0`), turn on the shared-token gate:

```bash
cockpit --token my-secret-value        # or: COCKPIT_TOKEN=my-secret-value cockpit
```

With a token set:

- **Local (loopback) requests stay exempt** — the CLI, `/cg` snippets, self-probes, and a browser running on the host itself keep working with no token. Only genuine loopback with no forwarding header is trusted.
- **Remote requests must present the token**, via any of:
  - a `cockpit_token` **cookie**;
  - an `Authorization: Bearer <value>` **header** (handy for API / WebSocket clients); or
  - a `?token=<value>` **query param** — on first visit the server sets the cookie and redirects to a clean URL, so the secret doesn't linger in the address bar or history.
- Tokens are compared in constant time; a wrong or missing token is denied.
- Five consecutive credential failures from the same client IP block it for ten minutes. HTTP and WebSocket share the counter. Repeated requests carrying only the same invalid cookie count as one failure until the credential changes.
- Without a token from Settings or the launch configuration, Cockpit does not require a token.

Cockpit uses the TCP peer's address for direct connections. For a proxy on loopback or in `COCKPIT_TRUSTED_PROXIES`, it reads `X-Forwarded-For` from right to left until it reaches the first address outside the configured list. Limit the list to proxies you control or trust. Each trusted proxy must overwrite the header with a verified client address or append the address of the peer that connected to it. If the chain yields no usable client address, token authentication still applies and Cockpit records no IP failure.

With token authentication enabled, `~/.cockpit/logs/auth-audit.log` (or the
equivalent under `COCKPIT_HOME`) records a UTC timestamp, the verified client
IP (or `null`), and the result. Cookie issuance is `login_succeeded`, a valid
credential on another request is `authenticated` (at most once per IP every
15 minutes), a rejected credential is `credential_rejected`, and the start
of a block is `ip_blocked`. The file rotates at 10 MiB with one archive.

For access over Tailscale, see [Remote Access from Your Computer](/en/docs/get-started/remote-access/) or [Server Deployment](/en/docs/get-started/server-deployment/) for a systemd service.

#### Host and Origin check

Independent of the token, every HTTP request and WebSocket upgrade first passes a Host / Origin check. It blocks two ways a web page open in your browser could reach a local Cockpit — DNS rebinding and cross-site request forgery. A rejected request gets `403 Forbidden`.

- **Requests arriving over loopback must address Cockpit by an allowed host name:** `localhost` (or `*.localhost`), a `127.x.x.x` / `::1` address, this machine's hostname (and `<hostname>.local`), the `COCKPIT_HOST` value when it is a specific address, or a name in `COCKPIT_ALLOWED_HOSTS`. Requests from other machines (LAN, with `COCKPIT_HOST=0.0.0.0`) are not host-checked.
- **State-changing requests (anything but `GET` / `HEAD` / `OPTIONS`) and WebSocket upgrades that carry an `Origin` header must be same-origin with `Host`.** Browsers always send `Origin` on these; `curl`, the CLI and skills don't, so they're unaffected.

For requests received through a loopback proxy, token mode sends requests with forwarding headers such as `X-Forwarded-For` to the token gate. The browser's `Origin` must still match the original `Host` for POSTs and WebSocket upgrades.

## Conventions

Everything below the server commands follows one grammar:

```text
cockpit <domain> <verb> [args]         act on a domain     cockpit codegraph search getUser
cockpit <domain> <id> <verb> [args]    act on one object   cockpit browser qmmm snapshot
```

This page says what each domain is for. The flags, output and exit codes of a verb are in its own help, which always matches the version you have installed:

```bash
cockpit --help                      # every domain and its verbs (--json for programs)
cockpit session --help              # the verbs of one domain
cockpit session delegate --help     # one verb
```

- **The server is started when needed.** A command that finds no server starts one in the background and carries on.
- **`--json`** prints one JSON document with a `version` field, on every command.
- **Lists** print one item per line on stdout. Their count goes to stderr first, with the command for the next page when there is one.
- **`--as <name>`** (or `COCKPIT_CALLER`) names the caller. Changes are recorded under that name; see [`cockpit activity`](#cockpit-activity).
- **`--on <computer>`** runs an `overview` or `session` command on another of your computers; see [`cockpit machine`](#cockpit-machine).
- **`--confirm`** shows you the exact command in Cockpit and runs it only if you approve.

| Exit code | Meaning |
|---|---|
| `0` | OK |
| `1` | Empty result, or you declined |
| `2` | Usage error, or the server rejected the request |
| `3` | The server could not be reached or started, or it failed |

### Use it from an agent outside Cockpit

Agents running inside Cockpit already know the CLI. For Claude Code or Codex in a plain terminal, install a small skill that points at it:

```bash
cockpit guide --install                 # every agent found; --for claude or --for codex for one
cockpit guide --uninstall
```

`cockpit guide` prints what that agent reads, the same manual as [`/cc`](/en/docs/agent/skills/) inside Cockpit: what Cockpit is made of, how to get common jobs done with it, and which commands to ask you about first. `cockpit guide --full` lists every command with its arguments. What to ask first is guidance for the agent, not a lock: use `--confirm` when a command must wait for you.

## cockpit overview

What is running, what failed and what is waiting for you, across every project.

```bash
cockpit overview                                  # the same as `cockpit overview list`
cockpit overview wait --kind waiting,failed       # block until something new needs you
```

## cockpit focus

The project, session and panel you used last. `cockpit focus` is the same as `cockpit focus get`.

## cockpit project

The projects in the sidebar, addressed by directory: `list`, `open`, `close`, `star`, `unstar`, and `show` to bring one up in your Cockpit window. Closing a project keeps its files and sessions.

```bash
cockpit project open ~/code/my-project
```

## cockpit session

Start agent sessions on any engine, follow them, and search past ones.

| Verb | What it does |
|---|---|
| `delegate` | Start a new session on an engine, in a project |
| `list`, `search` | Recent sessions; full-text search over every past prompt and reply |
| `read`, `status`, `wait` | The conversation; its state and last reply; block until it stops running |
| `tools` | Find tool calls in one session and retrieve an input or result by reference |
| `send`, `stop` | Add a message (`--queue` leaves it for the next turn); stop the running turn |
| `fork`, `rename`, `star`, `unstar`, `show` | Branch it, retitle it, mark it, bring it up in your window |
| `context`, `prs` | How full its context window is; the pull requests it opened |

```bash
cockpit session delegate --engine codex --title "Fix the flaky test" --brief brief.md
cockpit session <session-id> wait
cockpit session <session-id> read --message <message-ref>
cockpit session <session-id> tools --name Bash --query "pnpm dev"
cockpit session <session-id> tools --ref <toolRef> --json
cockpit session search "rate limit" --since 2026-12-01
cockpit session search --changed-file src/a.ts --changed-file src/b.ts --long
```

`tools` lists recent calls first. `--query` matches a literal substring in input values, ignoring case. Use `--before 12` to search through turn 12. Copy a `toolRef` into `--ref` to retrieve the complete recorded input, or add `--result` for its stored output. Retrieval never executes the command.

Use `--changed-file` once per path, relative to the current project or the root given by `--cwd`. Results rank by file coverage. `edit` indicates a successful tool operation, `inferred` a possible script write, and `[snapshot]` a change observed in that tool’s snapshot. Check the diff before attributing pending work when sessions overlap.

Click the terminal icon below a saved prompt or reply to copy the command that prints just its text. You can also get the `messageRef` from `read --json`.

`wait` returns after 540 seconds by default even if the session is still running; run it again, or raise `--budget`.

## cockpit machine

Your other computers, as added in the [desktop app](/en/docs/get-started/desktop-app/#several-computers). `list` prints the name `--on` takes, the address, and whether this session may use it.

```bash
cockpit machine list
cockpit --on studio overview
cockpit --on studio session delegate --engine codex --cwd /srv/app --prompt "Run the tests"
```

`--on` works from a chat session in Cockpit, with the `overview` and `session` commands. The first time a session uses a computer, you are asked to allow it. Paths are paths on that computer, so give `--cwd` in full. See [Let a session use another computer](/en/docs/get-started/desktop-app/#let-a-session-use-another-computer).

## cockpit task

[Scheduled tasks](/en/docs/agent/scheduled-tasks/): run a prompt later, repeatedly, or on a cron. `list` and `add` work on all of them; `show`, `pause`, `resume`, `run`, `edit`, `read` (clear the unread mark) and `rm` take a task id.

```bash
cockpit task add --in 30m --engine claude --prompt "Check whether the deploy finished"
cockpit task add --cron "0 9 * * 1-5" --engine codex --file ./daily-review.md
```

## cockpit snapshot

Mark the project tree, including uncommitted and untracked files, then compare or go back.

```bash
base=$(cockpit snapshot mark "before refactor")
cockpit snapshot diff --base "$base"
cockpit snapshot restore --base "$base" --file src/app.ts
```

`restore --all` also reverts edits other people or agents made since the mark. Marks are kept for 7 days. See [Snapshots](/en/docs/agent/snapshots/).

## cockpit comment

The comments you leave on lines of code in the Explorer: `list`, `add`, `edit`, `rm`, and `send` to pass them to a session. A comment an agent adds carries that agent's name.

```bash
cockpit comment list --long
cockpit comment add src/cart.ts:40-52 "This retries forever when the API answers 500"
```

## cockpit activity

`cockpit activity list` shows what CLI commands changed, newest first: when, who, what and where. Actions on a web page, such as clicks, are not recorded.

## cockpit bot

The registered [Bots](/en/docs/agent/bots/): `list`, `add <dir>` and `rm`. Removing one keeps its files.

## cockpit skill

The [Skills](/en/docs/agent/skills/) on offer, built-in and registered: `list`, `add <dir or SKILL.md>` and `rm`. Removing one keeps its files.

## cockpit html

The [HTML apps](/en/docs/agent/html-apps/) in the apps panel: `list`, `add <file.html>` and `rm`. Adding an app does not run it; `cockpit browser open <file>` does.

## cockpit model

`cockpit model list` prints the models each engine offers here; `--engine` limits it to one.

## cockpit usage

Tokens used by the Claude sessions on this machine, per model and per day. `cockpit usage` is the same as `cockpit usage get`. Other engines are not counted.

## cockpit ask

Put a question to the user and wait up to 10 minutes for the answer. It appears in the chat, or on the board when the caller runs outside Cockpit.

```bash
cockpit ask "Deploy to staging now?" --option "Deploy" --option "Wait until tonight"
```

This is short for `cockpit ask question`. Exit code `1` means there was no answer, or it was declined.

## cockpit secret

Ask the user for a password or a one-time code without it appearing in the chat. The value goes to stdout, so pipe it straight to the command that needs it:

```bash
cockpit secret "sudo password for build-host" | ssh build-host 'sudo -S -p "" systemctl restart nginx'
```

This is short for `cockpit secret ask`.

## cockpit browser

`cockpit browser` drives web pages in **your Chrome** and the **browser bubbles** in Cockpit's Console. It needs the [OpenCockpit Bridge extension](/en/docs/console/chrome-extension/#install).

- **Web pages are Chrome tabs.** `cockpit browser open <url>` opens one in the **Cockpit** tab group, in the background unless `--show`, with your logins. Your own tabs can be driven too; the first command on one you haven't allowed asks you in the extension's popup.
- **Bubbles are for local content.** `cockpit browser open <file>` opens a local HTML app or file preview in the Console of the project that owns it.

Every target has a four-letter id like `qmmm`. Find a tab's id with `cockpit browser tabs` or in the extension's popup; a bubble's id is the badge in its title bar.

### Quick examples

```bash
# Open a page and look at it
cockpit browser open http://localhost:3000        # prints the id, e.g. qmmm
cockpit browser qmmm snapshot --filter button

# Act, wait, assert
cockpit browser qmmm fill --selector 'input[name="email"]' --value "user@example.com"
cockpit browser qmmm click --text "Save"
cockpit browser qmmm wait --network-idle
cockpit browser qmmm assert --selector '[role="status"]' --text "Saved"

# Call the backend with the page's login
cockpit browser qmmm fetch /api/users/me

# Emulate a phone on a slow network, then undo it
cockpit browser qmmm viewport iphone --reload
cockpit browser qmmm emulate --network slow-3g
cockpit browser qmmm viewport reset && cockpit browser qmmm emulate reset
```

### Verbs

| Purpose | Verbs |
|---|---|
| Find and manage targets | `open`, `tabs`, `list`, `show`, `close`, `release` (take back your permission for a tab) |
| Navigate | `navigate`, `reload`, `back`, `forward` |
| Look at the page | `snapshot`, `screenshot`, `status`, `url`, `title`, `bounds`, `attrs`, `computed`, `events` |
| Interact | `click`, `fill`, `type`, `key`, `submit`, `hover`, `focus`, `scroll`, `drag`, `upload`, `dialog` |
| Synchronise and check | `wait`, `assert` |
| Run code and requests | `evaluate`, `fetch` |
| Network, console, performance | `network`, `network_record`, `network_detail`, `console`, `perf`, `coverage` |
| Page data | `cookies`, `storage`, `set`, `reset` |
| Test conditions | `viewport`, `emulate`, `theme` |
| Connection | `health` |

### Worth knowing

- **Prefer `--text` and `--selector` over refs.** `snapshot` gives each element a ref like `e5#v3`, which stops working when the page re-renders.
- **iframes.** On tabs, `snapshot` includes them, cross-origin ones too. A ref inside one looks like `f7:e3#v1` and works as it is. To use `--selector`, `--text` or `evaluate` inside that frame, add `--frame 7`.
- **Real input.** On tabs, clicks, keys and scrolling go through Chrome's own input pipeline; `--dom` uses synthetic events instead. In a background tab some input falls back to DOM events, and the output says so; run `show` first if it matters.
- **Silent failures are reported.** When nothing visible changes after `click`, `key` or `submit`, a warning goes to stderr. Use `--skip-verify` when that is expected.
- **Dialogs block the page.** Until `dialog accept` or `dialog dismiss`, every other command fails with the dialog's text.
- **Capture starts on first use.** On tabs, `network` and `console` only see activity after the first call; reload to catch the page load.
- **Test conditions stay on** until reset or `release`. Chrome does not let extensions emulate a time zone or locale.
- **Not a good fit:** pages that stream or re-render for more than 10 seconds, and assertions on LLM-driven flows. Test the service directly instead.

## cockpit alias

Manage the global Console command aliases, shared with the UI alias manager in the selected `COCKPIT_HOME`:

```bash
cockpit alias list --json
cockpit alias add gclone 'bash ~/scripts/gclone.sh'
cockpit alias set gclone 'bash ~/scripts/gclone.sh --shallow'
cockpit alias rm gclone
```

`add` rejects an existing name; `set` and `rm` require an existing name. Names must be one nonempty word without whitespace. Pass the complete command as one quoted argument; shell single quotes preserve `$1`, double quotes and spaces. Commands are stored verbatim and never executed by alias management.

For a script that reads its URL from `$1`, save `bash ~/scripts/gclone.sh`, then enter `gclone https://github.com/owner/repo` in Console. Existing Console expansion appends the URL to the saved command; it does not substitute `$1` inside the alias text.

Writes preserve other entries and use the standard activity ledger, `--as`, `--json` and optional `--confirm`. JSON lists contain `aliases: [{name, command}]` and the standard list metadata; `set` and `rm` results include `previous`. Exit codes: 0 success, 1 empty list or declined, 2 invalid arguments / duplicate / missing name, 3 server or storage failure.

Writes use the existing read-then-replace API, so avoid concurrent CLI/UI edits. Reload an open Console, or open its alias manager and save, to apply changes. A missing file uses the UI defaults; an unreadable or corrupt file reports failure without replacing it.

**Interactive terminals.** Open a new zsh or bash PTY to pick up changes. New PTY, a plain `zsh` or `bash` in Console, and `cockpit terminal open "bash" --pty` load aliases after shell startup. Reconnecting to an existing session keeps its current aliases. Cockpit aliases take precedence over same-name shell aliases inside that session. Your shell configuration files stay untouched.

PTY aliases use shell expansion. Names can contain ASCII letters, digits, underscores, dots, plus signs and non-leading hyphens. Empty commands and unsupported names are skipped. Scripts, `-c` commands and other programs keep their normal startup behavior. For a Bash login request, Cockpit reads `/etc/profile` and the first readable user login profile through an interactive startup file. Bash's `login_shell` flag is off in that case.

## cockpit terminal

Start, read, wait on and answer long-running commands in Console bubbles, such as dev servers and builds.

| Verb | What it does |
|---|---|
| `list` | The terminals you may operate |
| `open` | Start a command as a bubble; prints its id |
| `output` | Read the buffered output, whole or filtered (`--tail`, `--grep`, `--since`) |
| `wait` | Block until a pattern appears, output goes quiet, or the command exits |
| `send` | Type a line, or send `--ctrl-c` / `--ctrl-d` |
| `close` | Kill the command and remove its bubble |

```bash
cockpit terminal open "npm run dev"                               # prints the id, e.g. xkcd
cockpit terminal xkcd wait --pattern 'Ready in' --timeout 90
cockpit terminal xkcd output --grep error -i --tail 200
cockpit terminal xkcd send --ctrl-c
```

- **`wait` needs a condition**: `--pattern`, `--idle` or `--exit`. It gives up after 30 seconds unless you set `--timeout`.
- **A terminal you started yourself is off-limits** until you click the id badge in its title bar; a green dot means it is connected. Terminals started with `open` are connected from the start.
- Full-screen programs such as `vim` or `top` are not supported.

## cockpit connection

`cockpit connection list` prints every bubble, terminal and browser, with the title you gave it (the ✎ button next to its id), so an id can be matched to what it is for.

```bash
cockpit connection list --cwd "$PWD"        # this project only; --all includes dead ones
```

## cockpit codegraph

Queries the code index behind [CodeGraph](/en/docs/explorer/search/#codegraph) and `/cg`. Answers are coordinates, meaning file paths and line numbers, not source code.

| Question | Verb |
|---|---|
| Where is it defined? | `search`, `symbols`, `file` |
| Who calls it, what does it call, what would a change reach? | `callers`, `callees`, `impact`, `related` |
| Which files change together? | `coedit` |
| Which tests cover these files? | `affected` |
| How is a directory structured? | `edges`, `maps` |
| Where is the duplication or the risk? | `clones`, `crap` (complexity × test coverage) |

```bash
cockpit codegraph search getCodeIndex
cockpit codegraph impact searchIndex --depth 2
cockpit codegraph maps src --format markdown
git diff --name-only | cockpit codegraph affected --stdin --as-cmd "vitest run"
```

- **Test files are left out by default.** Add `--include-tests` to keep them.
- **Read stderr.** Lines starting with `#` say when the index is incomplete, tests were left out, or a page is cut short. An incomplete index cannot prove that something does not exist.
- **An unknown or ambiguous name exits `2`**, not `1`. For an ambiguous one, choose the file with `--file`.
- Files over 512 KiB are not indexed.

## cockpit app

`cockpit app` installs and maintains the [desktop app](/en/docs/get-started/desktop-app/) for macOS and Windows — a window onto the Cockpit on this machine. It needs no running server.

```bash
cockpit app install              # install the app matching this cockpit version
cockpit app update               # replace an installed app with this version's build
cockpit app uninstall            # remove the app; ~/.cockpit is untouched
cockpit app status --json        # this cockpit's version and desktop-shell fingerprint
```

| Option | Applies to | Meaning |
|---|---|---|
| `--target <path>` | install / update / uninstall | Where the app lives. Default `~/Applications/OpenCockpit.app` on macOS, `%LOCALAPPDATA%\Programs\OpenCockpit` on Windows (plus a Start-menu shortcut). |
| `--from <zip\|dir\|app>` | install / update | Install a local build (for example `desktop/dist` after `npm run desktop:build`) instead of downloading. |
| `--json` | status | Machine-readable output. |

`install` and `update` download the app archive for this exact cockpit version from the GitHub Release and verify it against the SHA-256 shipped inside the npm package; a mismatch installs nothing. The builds are not code-signed, but files written this way carry no "downloaded from the internet" mark, so the app opens without the Gatekeeper or SmartScreen prompt. A source checkout carries no checksums, so `install` refuses there; use `--from` with your own build.

The app is a thin shell and rarely changes, so most cockpit releases need no app update. `status` reports the fingerprint of the shell this release was built with, and the running app compares it with its own to decide whether to offer one. `--stage`, `--apply`, `--wait-pid` and `--relaunch` exist for the app's own background updates; you don't need them by hand.

Linux has no desktop app; install the page as a [PWA](/en/docs/get-started/quickstart/#or-install-it-as-a-web-app-pwa) instead.

## cockpit update

`cockpit update` upgrades Cockpit to the latest published version.

```bash
cockpit update
```

If the server is running, it is updated in place and restarted on the new version, which interrupts running terminals and agents. Otherwise only the installed package is updated. A source checkout running in dev mode refuses to update.

### What gets preserved

Everything in your Cockpit data folder (`~/.cockpit/`) is untouched by an upgrade:

- API keys and engine settings
- Sessions and favourited sessions
- Scheduled tasks
- Skills registry
- Notes
- Reviews
- The Chrome extension cache

Just the global npm package gets replaced.

### After upgrading

The page reconnects once the server is back. The desktop app reconnects by itself, and only offers an app update when the new release changes the app.

To verify:

```bash
cockpit -v
```

### If `cockpit update` fails

If the running server refuses or does not answer, run `cockpit stop` and then `cockpit update` again.

Another common cause is that installing global npm packages needs elevated permissions on your system (a globally-installed npm package is owned by root on some setups). If you see an `EACCES` error, run with `sudo`:

```bash
sudo npm install -g @surething/cockpit@latest
```

Or, better, fix your npm permissions once so you don't need sudo. The npm docs have a guide for this — search "resolving EACCES permissions errors npm".

### Pinning to a version

Stop the server first (`cockpit stop`), then install the version you want:

```bash
npm install -g @surething/cockpit@1.0.42
```

The version list is at [npmjs.com/package/@surething/cockpit](https://www.npmjs.com/package/@surething/cockpit).

### Downgrade

The same command — just give it the older version you want:

```bash
npm install -g @surething/cockpit@1.0.41
```

Your data folder is forward and backward compatible across minor versions; downgrading is safe.
