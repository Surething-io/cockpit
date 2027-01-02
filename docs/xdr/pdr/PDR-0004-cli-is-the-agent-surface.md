# PDR-0004 Every agent, Cockpit's own or any other, uses Cockpit through the `cockpit` CLI

Status: proposed · 2026-12-20

## Problem
Builtin skills reach Cockpit by `curl`-ing `{{BASE_URL}}/api/…`: about 13 endpoints across 11
skills (sessions, snapshots, project graph, bots, skills). That works only for an agent Cockpit
started itself, because only there is `{{BASE_URL}}` filled in and `COCKPIT_RUN_ID` set.
Protocol detail lives in skill prose: three copies of a ~70-line bash poll loop (`dl`,
`session-run`, `bot-run` `wait.md`), a header every delegate call must remember, two different
ways to follow up a session (`/api/sessions/delegate` vs `/api/chat/<engine>`).

The CLI that exists does not fill the gap. It covers browser / terminal / connection /
codegraph / secret, but each client was written on its own, `codegraph` refuses four of its
own endpoints as "HTTP only", `secret` exits unless `COCKPIT_RUN_ID` is set, and a scheduled
task can only be created against a chat tab the UI already has open.

What we want instead: Cockpit's capabilities can be embedded in **any** agent loop — Claude
Code or Codex in a plain terminal, an editor agent, a script — through the CLI. Cockpit is the
resource hub (code graph, session history, snapshots, browser with the user's logins,
terminals, engines, scheduled tasks) and the board the user comes back to when they want to
look. This is the CLI's vision only; it does not change how the Cockpit UI is positioned.

## Decision
- **The CLI is the only agent surface.** Builtin skills call `cockpit …`, never `curl` an
  `/api/` path; no curl fallback is kept. `/html-lib/*` stays a plain static URL.
- **One grammar, domain first.**
  `cockpit <domain> <collection-verb> [args]` acts on the domain;
  `cockpit <domain> <id> <instance-verb> [args]` acts on one object. The existing
  `browser <id> <action>` / `terminal <id> <action>` already have this shape and do not change.
  Collection verbs are reserved words: an object id can never equal one (4-letter bubble ids
  re-hash away from them).
- **One handle per object.** A session is addressed by its id alone; `--cwd` is only needed to
  disambiguate.
- **The first command set** (more are added on demand, one registry row each):

  ```
  session   delegate · list · search             <sid> read · tools · status · wait · stop · send · star · unstar · show
                                                       rename · fork · context · prs
  task      add · list                           <id>  pause · resume · run · edit · rm · read
  snapshot  mark                                 <hash> diff · restore
  codegraph search … affected · edges · maps · clones · crap
  browser · terminal · connection · secret       (unchanged)
  comment   list · add · send                    <id>  edit · rm
  activity  list
  overview  list · wait                          what needs the user, what runs, what is next
  ask                                            a question to the user, answered on a card
  focus                                          the project, session and panel the user is on
  project   list · open · close · star · unstar · show  (by directory; the user's sidebar list)
  bot · skill · html  list · add · rm            what the user registers; rm never deletes files
  model list · usage
  guide [--full] [--install|--uninstall] [--for claude|codex]
  ```

  Following up a session is `session <sid> send`, which goes through the delegate endpoint —
  the one way in, keeping the session's own engine. It does what typing into that session does
  (PDR-0002): it joins a running turn, or with `--queue` waits in the session's queue for the next.
  `session <sid> wait` owns the poll loop, budget and terminal states the skills used to copy.
- **Works from any caller.** No command may require `COCKPIT_RUN_ID` or `COCKPIT_PORT`. Where a
  run id used to be the only context:
  - `secret` without a run id puts the request on the board as a global card (desktop and
    `/m`) and still prints the value to stdout;
  - `session delegate` without a run id requires `--engine`, and the child's parent is recorded
    as the external caller rather than a session;
  - `task add` without a tab creates its own session in `--cwd`, as a delegation does.
- **Asking comes before acting.** Every verb has a tier in the registry: `look` and `change` (can
  be undone, on the ledger) are the agent's to run; `page` acts with the user's logins, so ask
  before it submits or buys; `work` (starts or steers work, uses quota) needs the user to have
  asked for it; `destroy` is asked every time. `cockpit guide`, the verb's help and
  `--help --json` state it. `--confirm` on any command shows the user that exact command and runs it
  only on approval; `cockpit ask` puts any other question. Both wait as `secret` does — a card in the
  run's chat, or on the board — but the answer is ordinary text. No answer is never a yes.
  Confirming is opt-in: enforcing it would stop the skills the user started on purpose at every
  delegation, and an agent with a shell can go around the CLI anyway — tiers prevent mistakes,
  not malice.
- **News is a difference, not a log.** `overview wait` blocks until something needs the user that
  the caller was not told about, and prints the cursor to go on from. The server compares what
  stands now with what that cursor was told, so nothing between two calls is lost and what the
  user already opened is not reported. A restart forgets cursors: the caller then hears what
  stands now again, never misses it. (Rejected: an event log to replay — most of it would be
  settled by the time an assistant reads it.)
- **An agent's comment is signed.** `comment add` stores the caller's name with the comment and the
  Explorer's list shows it: the user must be able to tell their own review from an agent's before
  sending all of it to a model. What `edit` and `rm` replace is printed, so it can be put back.
- **Not offered, on purpose**: reading credentials, answering a secret or ask card for the user,
  remote-access switches, deleting turns of a conversation, clearing all comments at once.
- **Callers are named.** Every request carries the caller: `--as <name>` > `COCKPIT_CALLER` >
  the run id > a guess from the parent process (`claude`, `codex`, …).
- **The user can come back to it.** Every command that changes something is recorded on the
  board (caller, project, what, where) and prints a link to it. The record is the activity
  ledger, `<COCKPIT_HOME>/activity.jsonl`, written at the server's request entry from the
  command name the CLI sends; the Activity view (top bar, next to token stats) reads it and
  opens where a change landed. Only changes to what Cockpit keeps are recorded: a page action (`browser click`,
  `fill`, `evaluate`, `navigate`, …; registry `page`) changes the page, not the board, and one
  web test once put 400 `browser evaluate` rows over the 24 changes that mattered. An entry's
  project comes from the link the answer carried, else from the agent run that made the call
  (its `COCKPIT_RUN_ID`, resolved while the run is live).
- **Help is per verb.** `cockpit <domain> [<id>] <verb> --help` explains that one verb —
  usage, flags, output, examples where one helps, exit codes, at most 30 lines; `cockpit <domain> --help` is an
  index of its verbs (about one line each); `cockpit --help` names the domains and their verbs.
  An agent pays for every line it reads and trusts every flag it is shown, so each documented
  flag is one the code reads, and each flag the code reads is documented. (Before: every
  browser verb printed the same 290-line manual, codegraph's analyses a 75-line overview, and
  bot / skill one line with no output or exit codes.)
- **Skills say when and why; the CLI says how.** A builtin skill names the verbs it uses and the
  few flags that carry its own judgement (`session search --long` because the reply needs the
  link); how a verb behaves — its output, limits, paging, waiting — lives once, in `<verb> --help`.
  Every copy of that in a skill drifted: `/ss` kept promising a link the default output had
  stopped printing, and two skills listed eight of the ten engines.
- **Recover tool inputs within a session.** `session <id> tools` filters the same parsed history
  as `read`. A bounded page contains previews and references. Only an explicit lookup returns
  the complete stored input or result. The CLI never executes a retrieved command.
- **File attribution uses operation evidence.** `session search --changed-file` matches project
  paths independently of conversation text. Count a path once per session and label inferred
  script writes. Concurrent sessions share the tree, so a snapshot can corroborate a matching
  tool call but cannot establish authorship on its own.
- **One manual, two readers** (2026-12-31). `/cc` inside Cockpit and `cockpit guide` outside it have one
  job, so they are one text, `skills/cc/SKILL.md`: what Cockpit is made of, what the user's words
  mean, how to reach a goal, what to ask first. The domain list and the verbs to ask about are
  filled in from the registry; the few lines only one reader needs are marked in the file. Before,
  the skill's hand-kept domain list missed `alias`, and an outside agent got a list of
  commands with no advice on when to use them.
- **Self-describing.** `cockpit guide --full` (every verb with its arguments) and `--help --json` are
  generated from the command registry; `guide --install` adds a `cockpit` skill to each installed outside agent
  (`~/.claude/skills/`, `~/.codex/skills/`) whose body points at `cockpit guide` — a pointer,
  not a copy, so it never goes stale across versions. Its description carries the triggers
  (a secret, cross-project code search, past sessions, a logged-in browser, …), since that is
  all the agent keeps in context.
- **Output is a public API.** `--json` output carries a version; exit codes are fixed —
  0 ok · 1 empty result / declined · 2 usage or 4xx · 3 server unreachable. Breaking either is a
  semver-major change. `--json` changes what is printed, never the exit code: the same answer
  exits the same way in both formats (until 2026-12 codegraph exited 0 for an empty `--json`
  answer and 1 for the same answer in plain text). Every link printed, in either format, opens
  as printed — the server answers root-relative links and the CLI makes them absolute where
  responses enter it (a receipt and every search hit once printed `/project?cwd=…`). A lookup that cannot name the one object it was asked about — a
  codegraph symbol the index does not know, or knows in several files — is a usage error (2),
  never an empty result: until 2026-12 an unknown name exited 1 exactly like "no callers", the
  absence an agent must never trust. That was exit 1 misapplied, not a new meaning, so it was
  fixed without a major bump; on an index that misses files the line says the name may still
  exist.
- **Lists say how many, and page.** A list prints one item per line on stdout and one `# `
  count line on stderr, printed before the items: pipes never see it, and output cut at its
  tail (`2>&1 | head`, a tool keeping the head of long output) still has it. A list the server
  returns one page of says `1-N of TOTAL` and names the command for the rest (`--offset N`);
  `--json` carries `total`, `truncated` and `next.command`. A cap paging cannot pass (impact's
  traversal bound) says so with a hint. An agent once read 10 tasks out of `task list | head -50`
  because each task took five lines, and session search kept 10 hits of 30 without a word.
- **The server is started on demand.** A command that finds no server starts one in the
  background (as `cockpit start`) instead of exiting 3; exit 3 remains for a start that fails.

## Rejected
- ✗ Verb-first flat commands (`cockpit wait`, `cockpit delegate`): `stop` / `status` already
  mean the server, and `list` / `open` / `stop` recur across domains.
- ✗ Commands named after skills (`cockpit dl …`): ties the CLI to skills an external agent does
  not have, and skills stay independent of each other.
- ✗ Keeping curl in skills as a fallback: two ways to do one thing drift, and the curl form
  never worked outside a Cockpit-spawned agent anyway.
- ✗ Wrapping every one of the ~60 route groups now: the registry makes each new command one
  row; commands are added when an agent needs them.
- ✗ MCP as the primary surface: a shell command reaches every agent loop. An MCP adapter can
  be generated from the same registry later.
- ✗ `guide --install` writing a marked block into `CLAUDE.md` / `AGENTS.md` (built, then
  replaced): those files are the user's, so install meant splicing their text, and the block
  sat in every session's context whether or not Cockpit was relevant. A skill is a directory of
  our own and costs one description line until it is needed. Trade-off accepted: the agent
  decides when to read it, so the "never ask for a secret in chat" rule holds only when the
  description triggers it.

## Cost
- `--json` shapes and exit codes become a contract; changing one needs a major version.
- Each CLI call pays a node start (~50–100 ms) where curl did not; irrelevant at agent pace.
- The CLI an agent runs must match its server: a dev instance's agent must call that
  instance's `bin/`, not the global `cockpit` (see ADR-0005).
- The ledger is one more file in the data dir; it is cut back to its newest half once it
  passes 2 MB.

## Verified by
- `constraints/cli-guide-is-the-cc-manual.test.ts`: the skill and `cockpit guide` are one text but for the
  marked parts, with every domain and every verb to ask about.
- `constraints/skills-reach-cockpit-through-cli.test.ts`: no shipped skill names a Cockpit API URL
  or curls a URL held in a shell variable.
- `constraints/skills-call-the-cli-as-it-is.test.ts`: every CLI command a skill writes — directly
  or through a shell alias it defines — names a real verb and only flags that verb's help
  documents in its args line or flag rows.
- `constraints/website-docs-match-the-cli.test.ts`: the same for every command on the website's docs
  pages; the CLI reference has a section per domain naming all its verbs, in both languages.
- `constraints/cli-starts-the-server-on-the-port-it-names.test.ts`: the server listens on the port
  the launcher resolved (`--port` / `PORT` > `COCKPIT_PORT` > 3457).
- `constraints/cli-exit-code-ignores-format.test.ts`: every command exits the same with and
  without `--json`.
- `constraints/cli-links-open-as-printed.test.ts`: no command prints a root-relative link.
- `constraints/cli-help-is-per-verb.test.ts`: per-verb help matches the flags the code reads, and
  the engine list it states is the server's.
- `packages/feature/explorer/src/server/api/projectGraph/codegraph-cli.test.ts`: an unknown symbol
  exits 2 and is never shown as an empty answer; on an incomplete index it is "may still exist".
- `packages/feature/explorer/src/server/api/projectGraph/contracts.test.ts` (T1): the /cg skill
  and the CLI help name every agent-facing endpoint and every test-file convention.
- `constraints/cli-registry-single-source.test.ts`: dispatch, help and guide come from the
  registry; every registry endpoint is a real route.
- `constraints/cli-one-http-client.test.ts`: every request a command makes leaves through one
  client.
- `constraints/cli-works-from-any-caller.test.ts`: every command works with no `COCKPIT_*`
  in the environment, names its caller, and prints a link when it changes something.
- `constraints/cli-verbs-never-collide-with-ids.test.ts`: no object id can equal a collection verb.
- `constraints/session-wait-ends-on-server-states.test.ts`: `session wait` stops on exactly the
  server's terminal states.
- `constraints/cli-writes-land-on-the-activity-ledger.test.ts`: every write names itself on
  the wire, and the server entry records exactly the named, answered changes.
- `constraints/cli-sends-the-logical-cwd.test.ts`: from a symlinked directory, no command sends
  the resolved path — Cockpit keys projects by the path they were opened with.
- `constraints/cli-lists-say-how-many.test.ts`: every list verb prints one line per item and a
  stderr count ahead of them, carries `total` / `truncated` / `next` in `--json`, and the command a page names
  fetches the rest.
- `constraints/cli-help-never-acts.test.ts`: `--help` on any command sends no request that acts.
- `constraints/cli-flags-are-never-ignored.test.ts`: an unknown flag, or one without its value,
  exits 2 before anything runs — never a command wider than the one written
- `constraints/cli-help-is-per-verb.test.ts`: every verb has its own short help, the domain help
  is an index, and the documented flags and the flags the code reads are the same set.
- `constraints/cli-guide-install-is-a-pointer.test.ts`: the installed skill is a pointer,
  idempotent, never overwrites or removes a same-name skill it did not write, and uninstalls
  without a trace.

## Revisit when
- A second agent surface (MCP, HTTP for remote agents) is wanted for real.
- Remote agents need the CLI over a non-loopback link (today: loopback only, no auth).

## Related
- [ADR-0005](../adr/ADR-0005-cli-registry-and-one-client.md)
- [skills/](../../../skills/) · [bin/cockpit.mjs](../../../bin/cockpit.mjs)
