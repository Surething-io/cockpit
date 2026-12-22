---
name: cg
description: "Trace code and assess change impact via the pre-built symbol, call-graph and co-edit index."
---

Enter project graph exploration mode (CodeGraph).

CodeGraph is a pre-built index of the project: symbols, imports, calls, and a git co-edit view.
Every answer is a coordinate — a file path and a line range — never source text, so it is more
precise than grep and cheaper than reading whole files. Use it to decide **what to read**; then
read it.

```bash
G() { {{COCKPIT_CLI}} codegraph "$@"; }   # run from inside the project (cd there first)
```

## Which question, which command

| Question | Command |
|---|---|
| Where is X defined / which files share the name? | `G search X` |
| Every function/method, optionally within a directory? | `G symbols --path D` |
| Who calls X? | `G callers X` |
| What does X call? | `G callees X` |
| Changing X affects which symbols? | `G impact X --depth 2` |
| What symbols does file F contain? | `G file F` |
| Which files are commonly edited alongside F? (conventional coupling, parallel registries) | `G coedit F` |
| What is near X — callers, callees and frequent co-edits, ranked? | `G related X` |
| Which tests reach these files through imports? | `G affected a b` |
| Imports, cross-file calls and per-function complexity under a directory? | `G edges D` |
| A directory's architecture, outside in — modules, entries, dependencies, public API, hotspots? | `G maps D` |
| Functions under a directory with nearly the same syntax shape? | `G clones D` |
| Complex and untested functions (complexity × coverage from an existing report)? | `G crap D` |

`G <verb> --help` gives that verb's flags, output and exit codes. Start from `search` when you
only know a name: names are matched across naming styles (`user_profile` finds `userProfile`),
and `--include-literals` also finds names that only exist as strings (event names, tool names,
route paths).

## Reading the output

- **Read stderr before trusting stdout.** A `# …` line there changes what the rows mean — one
  page of many, a cut list, files left out, a partial index — and `G <verb> --help` says what
  each one means for that verb. Never conclude "that's all" from a page, or from `| head`.
- **Cite coordinates, then read them.** `startLine..endLine` spans the whole symbol (doc comment
  and decorators included) — read that range; cite `filePath:declLine`, and pass
  `qualifiedName` (`Parent>Child`) back verbatim.

## Before trusting an empty or short answer

- **Unknown is not empty, ambiguous is not empty.** A name the index cannot place stops with
  exit 2 and a line saying what to do next — do that; never read it as "no callers".
- **A partial index cannot prove absence.** When stderr says the index is degraded or
  incomplete, "not found" and "none" mean "not seen" — confirm with a text search.
- **No callers is not "safe to change".** Static resolution misses exported singletons' methods,
  aliases (`export const alias = original`) and dynamic dispatch. Cross-check with a text search;
  `affected` gives the broader file-import view.
- **Some TS/JS edges are guesses.** A call is exact only when the source proves it (a plain or
  imported call nothing shadows, `this.m()` on a class with its own `m`, `imp.m()` on an
  import). Anything else — `this.x.m()`, `make().m()`, `super.m()`, an inherited `this.m()` — is
  matched to same-named methods by name. `edges` marks these `byName`, `maps` marks such hops `~>`;
  `callers` / `callees` / `impact` / `related` do not mark them yet. Read a guessed hop before
  relying on it.
- **Cut means partial.** When `impact` says it stopped early, lower `--depth` or narrow the
  target before drawing conclusions.
- **Co-edits are evidence about files.** `coedit` history can name pre-rename or non-code paths.
  Compare the ratio against thresholds, never the raw count. In `related`, a co-edit partner is
  anchored on its first symbol for navigation only; its score ranks, it does not estimate risk.
- **`affected` is recall-first.** It follows imports and finds tests by naming convention; a
  listed test is not proof of behavioural coverage.

## Test files

Test files are left out by default, and a left-out file is listed nowhere — not as a result, not
as the other end of an import or call. `G search --help` gives the convention.

- Looking for a test, or reasoning from an absence → `--include-tests`, or `--explain-tests` to
  see each left-out file and the rule that matched.
- The convention is wrong for this repo → `--test <glob>` / `--not-test <glob>`.

## Exploring a large area

Overview first, then narrow: `G symbols --path D --kind all --summary` (counts by kind and
directory), then a narrower `--path` / `--kind`. Keep full exports on disk
(`G symbols --path D --json > <scratch>/symbols.json`) rather than printing every symbol, and
read at most ~30 selected coordinates per batch. Who owns a module is a question for its docs and
source, not the graph.

## When the index says no

- Only git working trees (linked worktrees too) are indexed. A rebase / merge / cherry-pick in
  progress makes queries fail until it is finished.
- Very large and minified files are not indexed (`G symbols --help` gives the limit); a name that
  lives only there is not in the graph.
- The index refreshes from git and file hashes on every query — there is nothing to warm up or
  rebuild by hand.
