---
name: xdr
description: "ADRs, PDRs, a glossary and acceptance matrices that stay true — written in the same commit as the decision, kept honest by a zero-dependency check. `/xdr` records what this conversation (or the sources you name) decided; `/xdr verify <feature>` runs an acceptance matrix for real."
argument-hint: "[sources: README.md docs/ a commit range …] | verify <feature>"
---

# xdr — Decision Records

> Form: **text diagrams for the skeleton, pseudocode for the deterministic steps, short prose
> for judgement.** Records are written in the user's language. The fixed tokens the check reads
> stay as given: `Status:` / `状态：`, `# Design:`, `# Code:`, `# Side effects:`, `@p0` `@p1`
> `@p2`, `@side-effect`, `@covered-by:`.

A decision nobody wrote down gets re-argued, or silently reversed, by the next person — or the
next agent — who did not see the conversation that made it. A decision written weeks later has
lost what mattered: why, what it cost, how we would know it broke. xdr records decisions **when
they are made, next to the code that carries them**, and installs a check that fails the commit
when a record, a link or a spec breaks — a missing id, a dead link, a renamed test. Whether a test
still *asserts* the rule is not machine-checkable: the check points at guard tests that changed,
and the rest is read.

## Principles (reason from these when no rule fits)

- **P1 Record the decision, not the discussion** — conclusion, reason, cost, how it is verified.
- **P2 Same commit** — a decision and the code that carries it land together.
- **P3 Checkable over persuasive** — rules a reader can verify, dated measurements, and for every
  record the test or script that fails first if it breaks. Never invent a number: write "not
  measured".
- **P4 Only what earns it** — below its threshold (formats.md §0) a decision goes in the commit
  message. A pile of trivial records hides the few that matter.
- **P5 The repo is the source of truth** — not agent memory, a chat, or a wiki. Memory may hold
  progress and a pointer ("see ADR-0007"); the decision text lives in the repo.
- **P6 Propose, then act** — every run shows what it will create, change, delete, stage or run
  in one proposal table (§1.0) and acts only on what the user approves. Nothing reaches the real
  world (orders, payments, messages, production data) without approval for that very run.

## Files

| File (under `{{COCKPIT_DIR}}/skills/xdr/`) | Holds | Open it |
|---|---|---|
| `SKILL.md` | principles, modes, self-check | always |
| `formats.md` | thresholds, the formats with worked examples, status / amend / supersede, settings, the check's rules | before writing or judging any record or spec — a record written from memory of the format fails the check |
| `xdr-check.mjs` | the check script itself (Node ≥ 18, no dependencies) — installed into the repo as `docs/xdr/check.mjs` by copying it | when setting a repo up, and when the repo's copy is older |

Outside Cockpit, read `{{COCKPIT_DIR}}/skills/xdr/` as the directory this file is in.

## 0. Skeleton

```text
                 ┌──────────────────────── docs/xdr/ (fixed layout, formats §7) ──────────────────┐
 misread word ──►│ GLOSSARY.md            the ubiquitous language: term · definition · _Avoid_    │
 product ───────►│ pdr/                   PDR-NNNN  what / for whom / limits / cost               │
 architecture ──►│ adr/                   ADR-NNNN  how / why / given up / how verified           │
 cross-module ──►│ acceptance/*.feature   matrix of combinations that must hold (doc, not test)   │
                 │   └ reports/           one run's verdicts + evidence, append-only              │
                 │ README.md              index          check.mjs   the check                    │
                 └──────────────────────────────────┬─────────────────────────────────────────────┘
          links: PDR ⇄ ADR ⇄ spec ⇄ tests (@covered-by) ⇄ code (record id at the enforcing line)
                                                    ▼
      docs/xdr/check.mjs            every rule in formats.md §8 (pre-commit, CI)
      docs/xdr/check.mjs affected   specs whose # Code: this diff touches → @p0 to run (⚠ = side effects)
```

## 1. Two commands

Only one line separates them: **does it act on the real world?** Recording only edits files in
the repo, and every edit already goes through the proposal table — so setting a repo up,
recovering old decisions, drafting a spec and reporting staleness are not separate commands, they
are rows `/xdr` proposes when it finds the need. Verifying runs scenarios that can place orders or
send messages, so it is its own command and never happens as a side effect of recording.

```text
 /xdr [sources…]        record decisions — from this conversation and its changes, or from the
                        sources named (README.md, docs/, a commit range, a memory file)
 /xdr verify <feature>  run docs/xdr/acceptance/<feature>.feature for real and write a report
```

```python
def xdr(args):
    if args.first == "verify":
        return verify(args.rest or ask("which feature?"))
    rows = []
    if not exists("docs/xdr/check.mjs"):              # the layout is fixed (formats.md §7) — nothing to configure
        rows += setup_rows()                     # §1.1 — first run in this repo; records below are
                                                 # drafted for docs/xdr/ and written only if approved
    sources = args or [this_conversation, files_this_session_changed]
    rows += decision_rows(sources)               # §1.2 — records, glossary, specs, README / memory
    rows += stage_rows(files_this_session_changed)
    for row in approve(rows):                    # §1.0 — the only place anything is decided
        execute(row)
    if not exists("docs/xdr/check.mjs"):
        return say("setup was not approved — nothing recorded")   # records need the check
    report(run("docs/xdr/check.mjs"), stale_by_reading())   # §1.3 — always, even when nothing was written
```

### 1.0 The proposal table — the one place anything is decided

Every run builds this table before touching anything, shows it, and asks **once**. The user
approves rows (all ☑, a list of numbers, or edits). Only approved rows are executed. The table below
is an illustration of the shape, not a list of decisions to make.

```text
 #  action        target                                         reach        threshold    default
 1  new PDR       PDR-0002 Builtins are written in English only  repo         P1✓ P2✗ P3✓  ☑
 2  new ADR       ADR-0002 CLAUDE.md is a symlink to AGENTS.md   repo         A1✗ A2✓ A3✓  ☐  → constraint test + commit message
 3  new ADR       ADR-0003 Dev server listens on port 3456       repo         A1✗ A2✗ A3✗  ☐  → AGENTS.md "Development"
 4  amend         <record> a limit or a scope changed            repo         —            ☑
 5  glossary      "Panel" (not the same as a chat tab)           repo         confusable ✓ ☑
 6  new spec      builtin-commands.feature (loader + dropdown)   repo         crosses ✓    ☑
 7  code comment  slashCommands.ts → ADR-0001                    repo         —            ☑
 8  edit README   skills/README.md "How they are loaded" → link  repo         —            ☐  (before/after shown below)
 9  edit memory   ~/.agent/memory/skills.md → pointer only       outside repo —            ☐  no git — cannot be undone
10  stage         skills/…, docs/xdr/…                                repo         —            ☑  only files this session wrote
```

```python
def default_checked(row):
    if row.needs_info:              return False   # a date, a path, a source is missing: the row says
                                                   # what is missing and cannot be executed until supplied
    if row.reach == "REAL WORLD":   return False   # verify only; approval covers this run, never "from now on"
    if row.reach == "outside repo": return False   # no history to restore from; show before/after
    if row.action in ("new PDR", "new ADR", "new spec"): return row.passes_threshold()   # formats.md §0, §5
    if row.action in ("edit README", "delete"): return False                              # show before/after
    return True
```

Rules for building it:
- **Rows come from this session or the named sources only.** Uncommitted changes the session did
  not make are listed under "not mine, left alone" and are never staged.
- **Only decisions about this repo.** A conversation often spans several projects; decisions about
  another repo are listed under "other repos, not proposed here" and get no rows.
- **Already recorded → no row.** A decision a live record already states (same rule, same numbers)
  is listed under "covered by <id>" — a row only when something differs, and then it is an amend.
- **Every row that edits existing text** (README, memory, a record, a code comment) carries its
  before/after below the table, in the same message — the user approves what they have seen.
- **A row that lacks a fact is `needs info`**, not a guess: "decision date unknown", "memory path
  not given". It is shown, never pre-selected, and never executed as is.
- **Recovered decisions are the exception to P2**: when the sources are old docs or history, the
  records land in a documentation commit of their own, citing the commits they come from.
- **Every new record or spec shows its threshold per criterion**; a failing row says where the
  content goes instead (commit message, README, runbook, tests).

### 1.1 Setup rows — when the repo has no `docs/xdr/check.mjs`

```python
def setup_rows():
    found = detect(["doc/adr", "docs/adr", "docs/architecture/decisions", "docs/decisions",
                    "adr", "GLOSSARY.md", "CONTEXT.md"])
    if found:
        return [ask_row("existing records found", "move them into docs/xdr/ with git mv, links fixed, "
                        "in a commit of their own | stop")]
        # never a second decision directory next to an existing one; never overwrite an index or glossary
    return [
        row("create", "docs/xdr/README.md + docs/xdr/pdr/_template.md + docs/xdr/adr/_template.md"),   # formats §2, §3, §7
        row("install", "docs/xdr/check.mjs", "a plain copy of <skill dir>/xdr-check.mjs — never retyped"),
        row("hook", "local pre-commit runs the script — blocks the commit",
            "the repo's own mechanism (husky, lefthook, core.hooksPath); none → tell the user how"),
        row("ci", "CI runs the script — blocks the merge, not the commit",
            "the repo's existing CI; make sure its path filters do not skip docs"),
        row("edit", "CLAUDE.md / AGENTS.md", "decisions → PDR/ADR in the same commit · misread words → "
            "glossary · README links to records · run node docs/xdr/check.mjs"),
    ]
    # docs/xdr/GLOSSARY.md and docs/xdr/acceptance/ appear when their first entry is approved
```

**Installing the check.** `<skill dir>` is the directory this file is in (inside Cockpit:
`{{COCKPIT_DIR}}/skills/xdr`). Copy, never retype:

```sh
cp "<skill dir>/xdr-check.mjs" docs/xdr/check.mjs
node docs/xdr/check.mjs version          # must print xdr-check vN — check the output, not the exit code
```

Updating: compare `node docs/xdr/check.mjs version` with the first line of `<skill dir>/xdr-check.mjs`.
Older → show the user the diff (they may have edited it on purpose), then copy. Same → leave it.
`affected` also prints every problem the check finds (an unreadable record hides the tests it guards).
Exit codes: 0 ok · 1 problems found · 2 it could not run (bad arguments, no git for `affected`, or
`[R-INTERNAL]` — an input it does not understand; worth reporting). Every problem carries a rule id;
formats.md §8 explains each rule.

### 1.2 Decision rows

```python
def decision_rows(sources):
    rows = []
    covered, elsewhere = [], []
    for d in decisions_in(sources):
        if not about_this_repo(d):                   # a long conversation spans several projects
            elsewhere.append(d); continue
        # a decision = a choice between real options that changes what the product does, what it
        # may not do, or how it is built. Implementation detail is not a decision.
        # in Cockpit, sources also include /go's notes ({{COCKPIT_DIR}}/skills/go/notes/<repo>-*.md,
        # deleted after 30 days untouched); several repos share a basename → list them, ask which
        d.evidence = cite(d)          # file:line, commit id, message — no source → a guess; leave it out
        d.date = when_decided(d)      # the UTC date of the evidence, not today (formats §4)
        d.kind = classify(d)          # formats.md §0: glossary | PDR | ADR | spec | elsewhere
        d.target = existing_record_on_same_subject(d)   # amend / supersede it, never a parallel record
        if d.target and d.target.states(d):      # same rule, same numbers — nothing to write
            covered.append((d, d.target.id)); continue
        if d.from_incident:           # something broke: the record names a regression test (formats §4).
            d.after_approval = prove_red_before_green   # runs once the row is approved, before writing:
            # the test on a scratch export of the parent commit (git archive <parent> | tar -x -C <tmp>),
            # then on the current tree. Never checkout, stash or reset the user's tree. Cannot run
            # (missing deps, services) → write the record with "red before green not shown: <why>"
        rows += proposal_rows(d)      # the record or spec, its index line, the code comment at the
                                      # line that ENFORCES it (one line, not every file it touches).
                                      # Nothing in code enforces it (a policy, a convention, a model's
                                      # behaviour) → no comment; Verified by says how a person checks it
    if sources_are_existing_docs(sources):          # e.g. /xdr README.md docs/
        rows += readme_shrink_rows() + memory_pointer_rows()   # with before/after; memory lives
                                                               # outside the repo — ask where it is
    show_below_table(covered=covered, other_repos=elsewhere)  # listed, never rows
    return rows
```

Write only what the sources say. Do not "improve" a decision while recording it; a correction
found on the way (a number that was wrong) is an amendment that says what was wrong.

A **spec** row is proposed when a decision concerns a feature that crosses modules, devices,
processes or people, or touches money (formats.md §5). It declares `# Side effects:`, marks every
scenario that acts on the real world `@side-effect`, and points `@covered-by:<file>::<test>` at
tests that already guard part of it. A feature the tests express fully gets no spec.

### 1.3 Report — every run ends with it

```python
def report(check, stale):
    say(check.summary)                           # the script: every problem with its rule id
    for group in group_by_rule(check.problems):  # one renamed test breaks every @covered-by naming it
        propose_fix(group)                       # next run's rows — never delete a record or loosen a rule
    if script_version("docs/xdr/check.mjs") < bundled_version():
        propose_update()                         # §1.1 "Installing the check": diff first, then copy
    say(stale)                                   # by reading: a "Verified by" test that no longer asserts
                                                 # the rule; a "Revisit when" date in the past; a glossary
                                                 # term the code now uses differently
    say(affected_specs())                        # docs/xdr/check.mjs affected: specs this change touches and their
                                                 # @p0 scenarios — reported, never run (that is /xdr verify)
    for t in guard_tests_changed():              # same command: a test named by Verified by / @covered-by
        propose_row("commit message: name " + t.guards)   # was edited or deleted — the change may be
        # weakening the guard to make it pass. Name the record it serves; if the rule itself changed,
        # amend the record first. Reported, never blocking.
```

### 1.4 verify — run an acceptance matrix for real

```python
def verify(feature):
    spec = read_spec(f"docs/xdr/acceptance/{feature}.feature")
    plan = []
    for sc in spec.scenarios(priority_first):
        if sc.covered_by:                        # run with the repo's own test runner, one file at a time;
            plan.append(row("run its tests", sc, sc.covered_by, reach=test_reach(sc.covered_by)))
            # "local" (default ☑) = may write temp files or spawn processes on this machine. A test that
            # calls out — network, paid APIs, shared accounts — is REAL WORLD like any scenario
        for case in sc.examples_rows or [sc]:    # an outline is verified, approved and reported per row
            plan.append(row("run scenario", case, reach="REAL WORLD" if case.side_effect else "local"))
    for r in approve(plan):                      # §1.0 — ⚠ rows unchecked, approval for this run only
        if r.action == "run its tests":
            r.sc.verdict = best(r.sc.verdict, "⚠️ indirect" if run_tests(r.tests) else "❌ tests fail")
        else:                                    # tests are evidence, not the real thing
            r.case.verdict = check_in_real_environment(r.case)   # ✅ direct · ⚠️ indirect · ❌ not verified
    # a scenario with no approved row stays ❌ not verified, reason: not approved this run
    write_report(spec)                           # formats.md §6, append-only
    # a combination the spec missed → propose it as a new scenario first, then report
```

## 2. The bar for a record

```text
 ✗ "Tests pin NODE_ENV themselves."
 ✓ "vitest pins NODE_ENV=test. Cockpit's production server leaks NODE_ENV=production into every
    child it spawns (Next's app.prepare() sets it), so a suite started by an agent inside Cockpit
    ran under production and component tests failed with 'React.act is not a function' — act is a
    dev-only export. The leak is fixed at the source (7ab005d9, 2026-08-01); the pin keeps the
    suite correct whoever launches it. If it regresses, that same error is what you will see."
```

A record may be one paragraph. It may not lack a reason someone could disagree with, or a way
to tell it broke.

## 3. Next to the other skills

- **/spec** writes acceptance criteria for one change; an xdr spec is a long-lived matrix
  for a feature many changes touch. A spec's settled product rules become a PDR via `/xdr`.
- **/qa, /spec, /design** track *open* questions; once answered, the answer is a decision —
  `/xdr` it.
- **/go** logs decisions as notes outside the repo (`{{COCKPIT_DIR}}/skills/go/notes/`, deleted after
  30 days untouched); `/xdr` reads the matching notes file and brings the settled ones in.
- **/ar** reviews architecture; a finding it settles is an ADR.

## Self-check

```python
assert nothing was created, changed, deleted, staged or run outside an approved row      # P6
assert no REAL WORLD row ran without approval for this run                                # P6
assert every new record passed its threshold, or the user overrode it in the table       # P4
assert no number, date or commit id was invented; dates are UTC                          # P3
assert one live record per subject; superseded ones kept and pointing forward            # formats §4
assert only this session's files were staged; records with the code they describe       # P2
assert the script was installed as a copy, and the report (§1.3) was shown              # §1.1
assert agent memory holds pointers and progress only                                     # P5
```

Credits: the glossary format and the ADR threshold follow the `domain-modeling` skill in
github.com/mattpocock/skills (MIT). Acceptance specs as Gherkin *documents* rather than tests
come from a team practice we have used in production. PDRs, the proposal table, the amend /
supersede rules and the check are xdr's own.
