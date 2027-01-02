# ADR-0005 The CLI is one command registry and one HTTP client; dispatch, help and guide are derived from the registry

Status: proposed · 2026-12-20

## Context
PDR-0004 makes the CLI the only agent surface. Today `bin/cockpit.mjs` routes subcommands with
a chain of `process.argv[2] === '…'` checks and a hand-kept `knownCommands` set; each
`cock-*.mjs` builds its own base URL, its own fetch / `http.request`, its own error handling,
exit codes and help text. Adding a command costs a new ~200-line file, which is why agents were
taught curl instead. Bubble ids are 4 lowercase letters, so a bubble whose id happens to be
`open` or `tabs` cannot be addressed at all.

## Decision
- **`bin/cli/registry.mjs` is the one source** of what the CLI can do. It exports
  `OUTPUT_VERSION` and `DOMAINS`, each:

  ```
  { name, summary,
    idPattern: RegExp | null,          // shape of an object id; null = no instance verbs
    handler?: './cock-browser.mjs',    // existing domains keep their module, verbs listed for help
    collection: Verb[], instance: Verb[] }
  Verb = { verb, summary,
           endpoint?: { method, path },  // the route it calls; absent = local (guide, start …)
           writes: boolean,              // changes something → recorded on the board, prints a link
           forwards?: true,              // flags go to the endpoint as query params, as given
                                         // (codegraph's directory analyses: edges/maps/clones/crap)
           example: string[] }           // argv after the domain that runs against a stub server
  ```

  `cockpit.mjs` dispatches from it; `--help`, `--help --json` and `cockpit guide --full` render it.
  `cockpit guide` and the `/cc` skill are one text, `skills/cc/SKILL.md`, whose domain list and
  ask-first verbs `bin/cli/manual.mjs` fills in from it (PDR-0004).
- **Help is data, rendered once.** What a verb takes and prints lives in
  `bin/cli/help/<domain>.mjs` — `{ notes, exit, verbs: { <verb>: { args, about, flags, output,
  examples, exit } } }`, one entry per registry verb — and `bin/cli/help.mjs` renders it
  (`verbHelp`, `domainHelp`). The dispatcher answers `--help` (and a bare `cockpit <domain>`)
  itself, before any domain module loads; modules keep no help text, and where they still
  print help (a bubble's status page, an unknown action) they call the same renderer.
- **`bin/cli/client.mjs` is the one HTTP client.** Port from `serverPort()`, the
  `x-cockpit-caller` header (`--as` > `COCKPIT_CALLER` > `COCKPIT_RUN_ID` > parent process
  name), `x-cockpit-run-id` when present, `{error, tag}` → exit code, `--json` envelope with
  `OUTPUT_VERSION`, and starting the server in the background when none answers. Existing
  clients move their transport onto it; their command logic stays where it is.
- **`bin/cli/output.mjs` shapes every domain command's output**, from the dispatcher: with
  `--json`, one document carrying `version` (a module's own versioned document passes through;
  other JSON is wrapped; text goes under `text`); for a verb with `writes`, the board link the
  server answered with (`link` / `data.link`, noted by the client) is printed unless the
  module printed it. The terminal and browser routes attach that link at their one response
  writer (`withBoardLink` in `src/lib/httpApi.ts`): the project Console, revealing the bubble.
- **`bin/cli/list.mjs` prints every list.** A registry verb marked `list: { key, pages,
  document }` renders through `emitList`: one stdout line per item (newlines flattened), one
  `# ` count on stderr before them, and in `--json` `total` / `offset` / `truncated` / `next`. The next
  command is rebuilt from the run's own argv (the dispatcher hands over the domain word) with
  `--offset` replaced, named by `COCKPIT_CLI` when the server set it. Servers that page take
  `offset` and answer `total` (session search, activity, codegraph search / clones / crap);
  the codegraph lookups that return complete lists keep their row formats and gain the count.
- **Reserved short ids.** `packages/shared/utils/src/shortId.ts` exports
  `RESERVED_SHORT_IDS` (every 4-letter collection verb); `toShortId` re-hashes with a salt
  until the id is not reserved.
- **Server side:** the session status route resolves a session from its id alone; the terminal
  states are exported as a value (`SESSION_RUN_STATUSES`) so the CLI's wait cannot drift from
  them; write routes record `{ caller, cwd, command, target, link, at }` for the board.
- **Which `cockpit`.** At boot the server writes `<COCKPIT_HOME>/bin/cockpit` (`.cmd` beside it
  on Windows; `bin/cli/shim.mjs`): it runs the server's own package bin under the server's
  node, pinned to the server's data dir and port — also when called from a shell another
  instance set up (a dev server started from an agent of the installed one inherits that
  one's `COCKPIT_*`). The server exports its absolute path as `COCKPIT_CLI`
  (the console terminal's rebuilt environment carries it too) and `{{COCKPIT_CLI}}` in a
  skill expands to it, so an agent the server spawned runs that server's CLI — for a dev
  instance, the checkout. The shim's directory also goes first on PATH, as a convenience
  only: a login shell (`zsh -l`, `bash -l`) rebuilds PATH from the profile and puts the
  installed `cockpit` back in front (measured), while an environment variable survives.
  External callers use the installed `cockpit`.
- **Two failure modes of a version mismatch are made loud.** An unknown first word is an error
  (exit 2, nothing created): it opens a project only when it reads as a path (`/`, `\`, a
  leading `.` or `~`, a drive letter, an existing directory) — before, every typo and every
  command an older CLI did not know became a new directory and a started server. A 404 the
  application did not write (no JSON body: the framework's "no such route") makes the client
  read `/api/version` and report "server vX has no <endpoint>; this CLI is vY", exit 2.

- **One answer to "which project".** `projectDir(--cwd)` in `bin/cli/client.mjs` resolves a
  given `--cwd`, else `COCKPIT_CWD`, else the cwd — and the cwd is the shell's logical `$PWD`
  whenever it is the same directory as `process.cwd()`, which is the resolved path
  (`/private/tmp/x` for `/tmp/x` on macOS, the target of a symlinked checkout) while Cockpit
  keys projects by the path they were opened with. Commands never call `process.cwd()`.
- **The activity ledger is recorded at one entry.** The dispatcher names a registry verb marked
  `writes` to the client (`setWriteCommand`), which sends it as `x-cockpit-command` on every
  request of that run. `server.mjs` hands each `/api/` request to
  `packages/shared/utils/src/activityLedger.mjs` after the gzip wrapper (so it reads the body
  uncompressed); a named non-GET answered 2xx becomes one line with the caller, the command
  and the `link` the answer carried, and the board is nudged with `activity-appended`. No route
  records anything, so a route added later is covered without a change.

## Rejected
- ✗ A CLI framework dependency (commander, yargs): the grammar is two shapes and the registry is
  data; a dependency adds weight to every invocation and to the npm package.
- ✗ Generating the registry from route files: routes do not know argv, examples or which ones
  agents should see.
- ✗ Relying on PATH order alone for "which `cockpit`": login shells reorder it (see above).
- ✗ Rewriting `cock-browser.mjs` / `cock-terminal.mjs` into registry rows: their action sets
  are large and stable; they keep their module and only change transport.

## Consequences
- A new command is a registry row plus, at most, an output formatter.
- The constraint tests run every registry probe (`probe`: argv with stub ids, never shown as
  help) against a stub server, so a row without a runnable probe fails.
- `codegraph`'s own `SUBCMDS` / `HTTP_ONLY` lists go away; `contracts.test.ts` reads the
  registry instead.

## Verified by
- `constraints/cli-registry-single-source.test.ts`
- `constraints/cli-one-http-client.test.ts`
- `constraints/cli-works-from-any-caller.test.ts`
- `constraints/cli-verbs-never-collide-with-ids.test.ts`
- `constraints/session-wait-ends-on-server-states.test.ts`
- `constraints/cli-unknown-word-is-an-error.test.ts`
- `constraints/cli-names-the-version-skew.test.ts`
- `constraints/cli-shim-runs-the-server-cli.test.ts`
- `constraints/cli-writes-land-on-the-activity-ledger.test.ts`
- `constraints/cli-sends-the-logical-cwd.test.ts`
- `constraints/cli-lists-say-how-many.test.ts`
- `constraints/cli-help-never-acts.test.ts`
- `constraints/cli-help-is-per-verb.test.ts`

## Related
- [PDR-0004](../pdr/PDR-0004-cli-is-the-agent-surface.md)
- [bin/cockpitHome.mjs](../../../bin/cockpitHome.mjs) · [shortId.ts](../../../packages/shared/utils/src/shortId.ts)
