# xdr formats

Section numbers are referenced from `SKILL.md`. The examples are real decisions from Cockpit,
the project this skill ships in — dates, commits and paths come from its history. They are not
decoration: the test suite assembles them into a repo and runs the check, so an example here
always passes. They are deliberately few: your records come from your own sources, not from
these subjects — never copy them, and don't let them decide what you look for.

## 0. Which one, if any

```text
 the thing that happened                                          goes to
 ─────────────────────────────────────────────────────────────────────────────────────────
 a word two people (or an agent) read differently                 docs/xdr/GLOSSARY.md
 a choice about what the product does, for whom, its limits,      PDR
   its risk budget — and it passes the PDR threshold
 a choice about how it is built — and it passes the ADR threshold ADR
 a feature that crosses modules, devices, processes or people,    acceptance spec
   or touches money — where the main path works and the variants break
 anything else                                                    the commit message
```

**PDR threshold** — at least two of:
- **P1 scope**: it limits or expands what a user can do, or what the system may do on their behalf.
- **P2 surprise**: reversing it would surprise a user or cost money, data or trust.
- **P3 "why can't it…"**: someone will later ask "why can't it just …?" and the answer is this decision.

**ADR threshold** — all three (after Matt Pocock's `domain-modeling` skill):
- **A1 hard to reverse**: undoing it means a migration, a rewrite, or breaking someone.
- **A2 surprising without context**: a newcomer would "fix" it.
- **A3 real trade-off**: there was a credible alternative, and we know why it lost.

A procedure (how to restore a backup, how to rotate a key) is not a decision: it belongs in a README or a
runbook, even when it was hard-won. The proposal table (SKILL.md §1.0) shows each criterion as
✓ / ✗ per row; only rows that pass are pre-selected.

## 1. GLOSSARY.md — the ubiquitous language

`docs/xdr/GLOSSARY.md`. Created when the first term is resolved.
Opinionated, one or two sentences per term, project words only, no implementation detail. Bold
other glossary terms inside a definition; group under `###` headings when clusters appear.

```markdown
# Cockpit

A local web app for driving AI coding agents: chat, files and a terminal side by side.

## Language

**Panel**:
One of the three side-by-side views: Agent (chat), Explorer (files), Console (terminal and
browser bubbles). All three stay mounted; switching panels only slides them sideways.
_Avoid_: tab (a tab is one open chat inside the Agent panel), page, screen

**Builtin command**:
A slash command shipped inside the package as `skills/<cmd>/SKILL.md`. The set of directories
is the registry; there is no list to keep in sync.
_Avoid_: plugin, preset

**User skill**:
A skill the user registers themselves. One with the same name as a **Builtin command**
shadows it.
_Avoid_: custom command
```

The strongest signal for a new term is a misreading that already happened — a popover
positioned against the window instead of its **Panel**, two people who meant different things. Tooling that answers
questions about the repo (agent instructions, query guides) points at the glossary instead of
restating terms.

## 2. PDR — Product Decision Record

`docs/xdr/pdr/PDR-NNNN-slug.md`, next free number, lowercase slug.

```markdown
# PDR-0001 Server-side command resolution keeps user skills ahead of same-named builtins

Status: accepted · 2026-06-18 · 714ef3e8

## Problem
Slash commands moved from client-side expansion to server-side resolution. The client already let
a user's skill win over a builtin with the same name (since when is not recorded); the server had to
pick an order, and kept that one. This record dates the server's choice, not the policy's origin.

## Decision
- When a **User skill** and a **Builtin command** share a name, the user skill is the one that runs.

## Rejected
- not recorded at the time

## Cost
- A user who overrides a builtin stops receiving the package's updates to that command.

## Verified by
- No automated test covers the precedence; checked by hand: register a user skill named like a
  builtin, dispatch it, confirm the agent reads the user's file.

## Related
- [ADR-0001](../adr/ADR-0001-skills-directory-is-the-registry.md) · [builtin commands spec](../acceptance/builtin-commands.feature)

## Amendments
- 2026-08-30 — builtins became `SKILL.md` files in the user-skill format, so overriding one is
  "copy it and edit it" (57c45617); the precedence itself is unchanged
```

Template (what setup writes to `docs/xdr/pdr/_template.md`):

```markdown
# PDR-NNNN <the decision in one sentence>

Status: proposed · YYYY-MM-DD

## Problem
## Decision
## Rejected
## Cost
## Verified by
## Revisit when
## Related
```

Every section may be one line, and "not recorded" is an honest answer. A missing date is not:
find it, or keep the record proposed until someone can say when it was decided.

## 3. ADR — Architecture Decision Record

`docs/xdr/adr/ADR-NNNN-slug.md`. Can be one paragraph; sections only when they add
something. Two things are never optional: a reason someone could disagree with, and how we
would know it broke.

```markdown
# ADR-0001 The skills/ directory is the builtin command registry

Status: accepted · 2026-08-30 · 57c45617

## Context
Builtin prompts lived as template literals in 11 `<cmd>Prompt.ts` files, wired into one registry
for dispatch and mirrored by a second one for the autocomplete dropdown — two lists that nothing
linked.

## Decision
- Each builtin is `skills/<cmd>/SKILL.md`. The loader (`slashCommands.ts`) reads the directory set
  for both dispatch and the dropdown: adding a command is one directory and one file.
- The frontmatter `name` must equal the directory name.

## Rejected
- ✗ Prompts as TypeScript constants (the previous design) — hard to edit (backticks, `${…}`) and
  two registries kept in sync by hand.

## Consequences
- \+ no registry to forget; the README documents a folder, not a list.
- − a user who wants a different prompt must override the whole command (PDR-0001); there is no
  partial override.

## Verified by
- `packages/feature/agent/src/server/lib/builtinSkills.test.ts`: every directory has a `SKILL.md`
  whose name matches it, and a description for the dropdown.

## Related
- [PDR-0001](../pdr/PDR-0001-user-skill-overrides-builtin.md)

## Amendments
- 2026-09-18 — any other `*.md` in `skills/<cmd>/` is copied next to `SKILL.md`, so a builtin can
  keep rarely needed parts in a separate file (67ac52a4)
```

**Verified by** names tests as backticked repo paths — `` `tests/x.test.ts` `` for a whole file,
`` `tests/test_x.py::test_name` `` for one test. The check keeps those names alive (R-VERIFIED),
and `affected` reports when a change edits one of them — the check proves the name still exists,
not that the test still asserts the rule; read it when it changes. A file at the repo root is cited with its test name (`` `a.test.ts::adds a row` ``); a bare
`` `SKILL.md` `` reads as prose. Test names may contain spaces
(`` `tests/a.test.ts::adds a row` ``). Commands and machine paths
(`` `npm test` ``, `` `~/data/x` ``) are fine as prose; they are not checked.

Template (`docs/xdr/adr/_template.md`):

```markdown
# ADR-NNNN <how it is built, in one sentence>

Status: proposed · YYYY-MM-DD

## Context
## Decision
## Rejected
## Consequences
## Verified by
## Related
```

## 4. Status, amend, supersede

The first non-empty line after the `# ` title is the status, in one of these forms (the label
may be bold; English or Chinese tokens):

```text
Status: proposed · 2026-05-04
Status: accepted · 2026-05-04 · a1b2c3d            (commit optional)
Status: deprecated · 2026-05-04 — no longer applies; nothing replaced it
Status: superseded by ADR-0009 · 2026-06-01
状态：提议中 / 已采纳 / 已废弃 · 2026-05-04        状态：已替代（ADR-0009）· 2026-06-01
```

**Dates** are calendar dates (`YYYY-MM-DD`, never just a month) in **UTC**, whoever writes them
and wherever: a commit made at 22:20 in Los Angeles is dated the next day. One rule for every
repo, nothing to configure, and two writers never date the same moment differently. The status
date is when the decision was made — the UTC date of its evidence (a commit, a message), not today.

- **Amend** — same decision, a detail changed (a limit, a number, a scope): edit the body so it
  reads as currently true, and append to the end:
  ```markdown
  ## Amendments
  - 2026-09-18 — any other `*.md` in `skills/<cmd>/` is copied next to `SKILL.md`, so a builtin can
    keep rarely needed parts in a separate file (67ac52a4)
  ```
  The body is always the current truth; Amendments is the history.
- **Supersede** — the decision was reversed: write a new record whose Rejected section names
  the old approach and why it lost. In the old record set the status to `superseded by <new id>`
  and add under the title: `> Superseded by [ADR-0009](ADR-0009-slug.md) — <one line why>.`
  Never delete a superseded record: a reader who finds the old rule in code needs to learn why it
  changed without reading git history.
- **One live record per subject.** Look for an existing record first; amend or supersede it.
- **An incident gets a regression test.** A record or amendment written because something broke
  names, under Verified by, a test that reproduces it. Once the row is approved and before the
  record is written, that test is run on the parent commit (it must fail) and on the fix (it must
  pass); the result goes into the record. Could not run it → the record says so and why. A test
  that passes either way proves nothing about the incident.

## 5. Acceptance spec — `docs/xdr/acceptance/<feature>.feature`

**A document, not a test.** Gherkin is borrowed because `Scenario Outline` + `Examples` is a
matrix and Given/When/Then keeps assertions from being skipped. Nothing binds the steps; a person
or an agent runs it against the real environment. Keep it out of any directory a Gherkin test
runner scans (e.g. `bdd/`), or the runner fails on missing step definitions.

```gherkin
# Design: docs/xdr/adr/ADR-0001-skills-directory-is-the-registry.md
# Code: skills/**, packages/feature/agent/src/server/lib/slashCommands.ts
# Side effects: none — run a dev server with COCKPIT_HOME pointed at a scratch directory, never the real one
# Observe:
#   "it is listed" = /<cmd> appears in the `/` autocomplete with its frontmatter description
#   "dispatch resolves it" = a copy exists under $COCKPIT_HOME/skills/<cmd>/ with placeholders substituted

@builtin-commands
Feature: A directory under skills/ is a command everywhere, with nothing else to register

  Background:
    Given a dev server running with COCKPIT_HOME set to a scratch directory

  @p0 @covered-by:packages/feature/agent/src/server/lib/builtinSkills.test.ts
  Scenario Outline: Adding a directory is enough
    Given skills/demo/SKILL.md with the name demo
    When <where> is checked
    Then <result>

    Examples:
      | where                    | result                                          |
      | the `/` autocomplete     | /demo is listed with its description            |
      | dispatching /demo        | dispatch resolves it                            |

  @p0 @covered-by:packages/feature/agent/src/server/lib/slashCommands.test.ts
  Scenario: Reference files travel with the command
    Given skills/demo/ also holds notes.md and run.sh
    When /demo is dispatched
    Then notes.md is copied next to the resolved SKILL.md, placeholders substituted
    And run.sh is copied byte for byte, nothing substituted

  @p1
  Scenario: A user skill with the same name shadows the builtin
    Given a user skill named demo
    When /demo is dispatched
    Then the user skill is what the agent reads
```

| Part | Rule |
|---|---|
| `# Design:` | required; the PDR / ADR / design doc this spec verifies — that doc links back |
| `# Code:` | required; comma-separated globs (`**`, `*`, `?`, `{a,b}`, trailing `/` = everything below). Each must match at least one file. A diff touching them makes this spec *affected* |
| `# Side effects:` | required; `none`, or what running it does to the real world (orders, payments, messages, production writes). A scratch data directory rarely isolates everything — global registrations, shared accounts, outbound calls — so name what it does not isolate |
| `# Observe:` | optional; what each "Then" phrase means as evidence |
| level | exactly one of `@p0` `@p1` `@p2` — on the scenario, or on every `Examples:` block of an outline. `@p0` = breaking it loses money, data or trust |
| `@side-effect` | on every scenario (or Examples block) whose run acts on the real world; never run without asking (SKILL.md §1.0) |
| `@covered-by:<path>` | optional, repeatable; a test that guards part of the scenario between runs. `<file>::<test_name>` names one test (the name must still be in the file). Gherkin tags cannot hold spaces: for a test named with spaces, cite the file |
| precondition tags | optional; why only a person / agent can run it: `@multi-account`, `@real-device` |

Scenario keywords: `Scenario`, `Scenario Outline`, `Scenario Template`, `Example`. Results,
dates and evidence never go in the spec — they belong to one run (§6). A combination found
missing during a run or in production is added to the spec before it is fixed.

## 6. Acceptance report — `docs/xdr/acceptance/reports/YYYY-MM-DD-<feature>.md`

**Append-only.** The original verdicts are never edited; a re-check after fixes is a new
section appended below. A second run on the same day is a new file with `-2`. The example
below shows the format only — its verdicts are an illustration, not a real run.

```markdown
# Acceptance: builtin-commands — <run date>

Code: main @ <commit> (clean) · Environment: local dev server, scratch COCKPIT_HOME ·
Side effects approved: none needed · Spec: [builtin-commands](../builtin-commands.feature)

| Scenario | Verdict | Evidence |
|---|---|---|
| Adding a directory is enough / the `/` autocomplete | ✅ direct | dropdown screenshot |
| Adding a directory is enough / dispatching /demo | ✅ direct | the resolved file, placeholders gone |
| Reference files travel with the command | ⚠️ indirect | server log line; the copied file was not opened |
| A user skill with the same name shadows the builtin | ❌ not verified | no user skill registered in the scratch home |

## Findings (recorded, not fixed here)
- none

## Coverage gaps
- no scenario for a builtin marked hidden
```

Verdicts: **✅ direct** — the real state was observed (the row, the screen, the external system);
**⚠️ indirect** — only a proxy (a 200, a log line); **❌ not verified** + why. Never write
credentials or personal data; name roles, not accounts. Raw evidence stays outside the repo.

## 7. Layout and index

Everything lives in one visible directory, `docs/xdr/`, next to the rest of the docs. The paths
are fixed, so there is nothing to configure; the repo root is the directory that has
`docs/xdr/check.mjs`.

```text
docs/xdr/
  README.md        the index (below) — the first thing a newcomer opens
  GLOSSARY.md      §1
  pdr/             PDR-NNNN-slug.md + _template.md          §2
  adr/             ADR-NNNN-slug.md + _template.md          §3
  acceptance/      <feature>.feature + reports/             §5, §6
  check.mjs        the check (§8), a plain copy of the skill's xdr-check.mjs
```

Not hidden on purpose: a dot-directory is skipped by ripgrep and most editors' search, and these
files are meant to be found. A repo that already keeps records elsewhere (`docs/adr/` …) moves
them here once, with `git mv`, in a commit of its own.

`docs/xdr/README.md` is the index: the rules in a few lines, then a table per kind with the
id (linked), title, status and date. The date shown must match the record's status date.

```markdown
# Decisions

Product decisions are PDRs, architecture decisions ADRs; see each file for its status.

| PDR | Title | Status |
|---|---|---|
| [PDR-0001](pdr/PDR-0001-user-skill-overrides-builtin.md) | Server resolution keeps user skills ahead of builtins | accepted 2026-06-18 |

| ADR | Title | Status |
|---|---|---|
| [ADR-0001](adr/ADR-0001-skills-directory-is-the-registry.md) | skills/ is the builtin registry | accepted 2026-08-30 |
```

## 8. What the check enforces

Each rule has a passing and a failing fixture in the skill's test suite; the suite fails if a
rule is added here or in the script without the other. **"ok" means the structure and the links
hold** — ids, index, dates, paths, test names. Every path is canonicalised once, the same way wherever it
is written (configured, linked, indexed, cited, or reported by git): %-decoded, `\` read as `/`, `./` and a
trailing `/` dropped, symlinks resolved; relative to the file for Markdown links, to the repo for test
references, `/x` from the repo root. Paths with control characters (tab, newline) are rejected. Only
inline Markdown links `[text](target)` are checked — angle-bracket and reference-style links are not. It does not mean a test still asserts what a record
says, that two records don't overlap, or that a "Revisit when" has passed: `affected` points at
changed guard tests, and the rest is read (SKILL.md §1.3).

| Rule | Fails when |
|---|---|
| `R-CONFIG` | no `docs/xdr/check.mjs` in this directory or a parent (or the working directory is gone); a path of the layout (§7) is the wrong kind — `docs/xdr/pdr` a file, `docs/xdr/GLOSSARY.md` a directory or a FIFO; a `.xdr.json` is left over from an older version (no longer read; remove it) |
| `R-NAME` | a record is not named `PDR-NNNN-slug.md` / `ADR-NNNN-slug.md` (lowercase slug) |
| `R-ID` | two records of one kind share a number |
| `R-STATUS` | the line after the title is not a status, the state is unknown, or the date is missing or not a real calendar date |
| `R-SUPERSEDED` | "superseded by X" names a record that does not exist |
| `R-INDEX` | the index is missing or does not link a record |
| `R-INDEX-DATE` | the index row shows no date, or a date different from the record's status date |
| `R-LINK` | a relative link in the glossary, index, records, specs, or acceptance docs and reports does not resolve, or is malformed (a link written inside a code span or a fenced block is an example and skipped; a code span inside a link target is part of the target; `%`-encoding, anchors and repo-root `/` links are understood) |
| `R-VERIFIED` | a test named under a record's Verified by (`path` or `path::name`) is missing, a directory, not a regular file, unreadable, has an empty name after `::`, or the name is no longer in the file |
| `R-SPEC-HEAD` | a spec lacks `# Design:` (or it does not exist) or `# Code:` |
| `R-SPEC-EFFECTS` | a spec lacks `# Side effects:` |
| `R-SPEC-GLOB` | a `# Code:` glob is malformed (unclosed or nested braces) or matches no file |
| `R-SPEC-LEVEL` | a scenario has no level, or more than one (tags on an `Examples:` block belong to that block) |
| `R-SPEC-COVERED` | a `@covered-by` file is missing or a directory, or the named test is no longer in it |
| `R-USAGE` | the script is called with an unknown command or argument (exit 2) |
| `R-INTERNAL` | anything the rules above did not anticipate: reported in one line, exit 2 — a bug or an unknown input, never a stack trace |
| `R-GIT` | `affected` cannot diff: no git, no commit yet, or an unknown `--base` |
