---
name: tr
description: "Test review: not whether the tests are green, but how much confidence the green earns. Every test is checked against intent, falsifiability, input domain and (when external systems are faked) reality; the changed code is mutated to ask which test would turn red. Use when reviewing the tests of a PR / branch / commit / working-tree diff; `audit <path>` for an area's existing tests; `hard` for one mutation reviewer per slice."
argument-hint: "[PR · branch · commit | audit <path> | hard | new]"
---

# tr — Test Review

> Form: **text diagrams for the skeleton, pseudocode for the deterministic logic
> (orchestration, gating, report format), short prose checklists for judgement.**

A test is a two-way contract: **green ⟹ the code is right** (no false confidence) and **the code
breaks ⟹ red** (it catches regressions). tr checks both directions for every test in scope.
Coverage percentages, formatting and "did it run" belong to tools; tr looks for what tools can't
see: lines executed but never asserted, green that proves nothing, the wrong thing locked,
adversarial orders never tried, green that holds only in a world of mocks.

**The worst test is not a missing one, it is a green one that locks nothing** — it issues a
false safety certificate. And every green holds only inside the world its doubles model: tr
cannot run production, so it marks where confidence stops instead of rounding it up.

tr assumes the code's correctness is guarded elsewhere (code review, types, existing tests); it
judges the **net**. Most findings are therefore regression gaps (the code may be right today,
but breaking it rings no bell); only evidence that a test asserts the current behaviour wrongly
makes a finding about today's correctness. Every finding says which one.

The method is language-agnostic. Two places touch the toolchain — finding the tests that guard
a unit, and running one test in a sandbox — and `reviewer.md` handles both from the repo's own
declared conventions, never from a per-language table.

## Principles (reason from these when no rule fits)

- **P1 The reviewer is not the author** — whoever wrote a test is blind to why it is falsely
  green: they knew it should pass and wrote it so it would. Reviewers are clean subagents that
  see only the brief and their files; the main session never judges, filters, or steers.
- **P2 Lossless relay** — the main session owns only the frame; everything inside a finding is
  the reviewer's own words.
- **P3 Real behaviour over proxies** — a green test, a coverage number, a mock, a test's name
  are proxies. Judge what the assertions actually pin and what actually turns red when the code
  breaks.
- **P4 Net diagram first, then the holes** — draw which test guards which decision point once;
  mark the holes on it; rate by the bug that slips through and how many people believe it can't.

## Files

| File (under `{{COCKPIT_DIR}}/skills/tr/`) | Holds | Who opens it |
|---|---|---|
| `SKILL.md` | principles, §1 modes, §2 orchestration · rounds · brief, §4 test plan | the main session only — including a session the whole review is handed to |
| `reviewer.md` | scoping, §3.A lenses, §3.B mutation, sandbox runs, finding semantics, report format and gate | every reviewer; the main session for "Report" and "Format gate" when gating and assembling |
| `realism.md` | A4 reality lens and the confidence ledger | the tests reviewer, when the code under test depends on an external system that the tests replace with a double |
| `sandbox.md` | the run invariant, the sandbox script and its procedure | any reviewer, before its first run |

A reviewer that never opens `reviewer.md` reviews with no checklist and its report fails the
gate — running it from memory is not running it.

**Where a rule goes.** Anything a reviewer emits or is checked against lives in the reviewer
files. `SKILL.md` holds only what the main session does: pick mode and tier, dispatch, assemble,
plan the fixes. A reviewer rule placed here is a rule no reviewer reads.

Reviewers are pointed at `reviewer.md`, never at this file: its templates (especially the test
plan) are the main session's, and a reviewer that reads them emits them.

> **A review subagent who landed here anyway:** close this file, open
> `{{COCKPIT_DIR}}/skills/tr/reviewer.md` and follow it. Don't spawn further subagents or
> disclaim their absence.

---

## 1. Modes — the only place they differ

| | **change** (default) | **audit** `audit <path>` |
|---|---|---|
| Question | did this change leave the net able to catch what it claims | how much does this area's net actually catch |
| Range | `git diff <merge-base>` + untracked | the area's source paths and every test that reaches them |
| Tests in scope | tests the diff adds or edits, plus tests that guard code the diff changes | tests that guard the area |
| Mutation targets | the changed lines and the boundaries they depend on | the area's decision points, highest complexity first |
| Rounds | per task | per area |
| Origin | introduced / weakened / pre-existing | `audit` |
| Outside list | pre-existing holes the change didn't touch | holes in code outside the area |
| Registered list (brief) | known residuals of this task | none |
| Verdict counts | introduced + weakened + intent-blocking | all findings |
| Fix placement (§4) | this change if all three conditions hold | separate PRs |

---

## 2. Main session

```text
 user args ─► mode (§1) ─► tier ─► brief (§2.3) ─► clean reviewers ∥ (reviewer.md)
   ─► format_gate, bounce to the SAME reviewer ─► assemble: merge accomplices, place ✗#n
   ─► heading+verdict → net diagram → findings → ledger → outside → coverage ─► test plan (§4)
```

```python
def run_tr(target, user_args):
    mode   = MODES.pick(user_args)                  # §1
    intent = frozen_intent(target, mode)            # change: PR text / requirement / commit
                                                    # message, never the dev session's rationale;
                                                    # audit: "audit of <path>". Later rounds reuse
                                                    # round 1's text VERBATIM. Requirements only:
                                                    # drop bot-generated footers, badges, tracking
                                                    # links and HTML comments — they are not intent
    task  = (mode.task_key(target), intent)
    prev  = last_review_heading(conversation, same_task=task)
    round = 1 if prev is None or user_says_new(user_args) else prev.round + 1
    registered = mode.registered()                  # one line each, no rationale
    scopes = {
        "single":  [Scope("all")],
        "default": [Scope("tests"), Scope("mutation")],
        "hard":    [Scope("tests")] + [Scope("mutation", s) for s in mutation_slices(target)],
    }[choose_tier(target, user_args)]
    # "tests" reviews every test in scope through the lenses and draws the net diagram;
    # "mutation" starts from the code, not the tests, and asks which test would turn red —
    # two independent directions onto the same net

    brief = BRIEF.fill(mode, round, intent, registered)
    assert dispatch_check(brief, round)                    # §2.3 — before anything is sent
    reports = parallel(spawn_clean(brief.with_scope(s)) for s in scopes)
    for r in reports:
        while (errors := format_gate(r)):                  # reviewer.md "Format gate"
            r = ask_same_reviewer(r, "fit your own findings to the format", errors)
            # a bounce changes form only; a changed number, rating, origin or evidence tier
            # must be stated in the re-emitted report, never slipped in
    return assemble(reports)

def choose_tier(target, user_args):
    if "hard" in user_args:   return "hard"         # only when the user asks; never escalate
    if clearly_tiny(target):  return "single"       # size only; unsure → default
    return "default"

def mutation_slices(target):                        # hard only — mechanical, from the range
    return one slice per changed unit (function / method / module-level block) that holds a
           branch, comparison, arithmetic or state write; files the diff only renames, formats
           or re-exports are not slices
    # none → note "no mutation slice, fan-out degenerates to tests only"
```

```python
def assemble(reports):
    # The ONLY things the main session does to reviewer text (P2):
    #   1. REORDER  findings, outside lines, ledger rows and coverage lines;
    #   2. RENUMBER through one old→new table: every "#n" / "✗#n" in reviewer text is replaced
    #      by the table, nothing else on the line;
    #   3. APPEND   its own lines after a reviewer's block, each marked "(main)";
    #   4. DROP     an outside line or a coverage mutation line whose file:line repeats one kept.
    # MAY also, and nothing else mid-run — MIDRUN below
    # MUST NOT: relay one reviewer's findings to another; point a reviewer at a test or a line;
    #           downgrade, drop, re-title, rewrite, summarise, reclassify; explain a finding away
    #           with the dev session's context ("that path is covered elsewhere")
    # dispute a finding → spawn a FRESH clean subagent to re-check it

    findings = merge_accomplices(f for r in reports for f in r.findings)
        # same hole → one finding: a lens finding and a mutation finding on the same unit
        # and the same missing assertion are accomplices. Keep the higher-rated block (tie:
        # the one with evidence tier `run`), verbatim, and append (op 3):
        # "(main) Independently found by the <other> reviewer (<file:line>, rated <sev>,
        #  evidence <tier>)"
    findings.sort(key=(severity desc, origin order, kind order))   # wrong-now before gap
    renumber(findings)                                             # op 2

    diagram = tests_report(reports).diagram          # the tests reviewer covers the whole range
    for f in findings:
        if diagram.has_box(f.unit_location):
            diagram.mark_once(f.unit_location, f"✗#{f.n} {f.severity} {f.hole_note}")
        # mechanical placement only — no other edit inside the diagram's block. Findings whose
        # unit has no box (normal when another reviewer found them) get no mark; one line after
        # the block (op 3) lists them: "(main) off-diagram: ✗#2 writer.ts:79, ✗#7 failures.ts:81"

    return render(heading_and_verdict(findings, mode),   # the ONLY text the main session writes
                                                         # (incl. the > 5 findings index)
                  diagram,
                  [f.block for f in findings],
                  ledger(reports),                       # tests reviewer's, verbatim; omitted
                                                         # when realism.md did not fire
                  outside(reports),                      # union, op 4, verbatim
                  coverage(reports))                     # union, op 4, verbatim

MIDRUN = {                                # the only messages the main session sends a running reviewer
    "stop":   "a constraint is being broken (e.g. a run outside a verified sandbox) — name the "
              "constraint, nothing about findings",
    "bounce": "format_gate errors on its own report",
    "detail": "ask for ITS OWN missing detail (a file:line, a tier) in its own report",
}
# Anything else — hints, other reviewers' results, "also look at", "wrap up" — is not sent: a
# reviewer that is too slow is waited for or re-spawned clean. Every message sent is copied
# verbatim into the report, one line each after the coverage block (op 3):
#   "(main) sent to <scope>: <kind> — <the message as sent>"
# Transcripts may be unreadable later; this line is the only audit trail that P1 held.
```

### 2.1 Rounds — every round reviews the whole range

Every round reviews the whole range, not the increment since the last round — one pass misses a
different few each time, and a later full round is the second look. What keeps the change from
growing is fixing less, not looking less: only in-scope findings enter the test plan (§4);
registered residuals are listed in the brief so a full round does not report them again unless
the change makes one worse.

Same task (same branch / PR, same intent, the work since the last review fixes its findings) →
next round. Another branch or PR, a changed intent, or `new` → round 1. Unsure → ask the user one
question. The heading carries both: `## Test review: <task> (round N)`.

### 2.2 Constraints the brief always carries

- **Read-only in the repo**: no edits, commits, pushes, checkouts, stashes, worktrees, installs,
  PR comments or external writes.
- **Every run happens in a verified sandbox** — baseline, probe, mutation and red-before-fix
  alike, never in the repo — built, checked and removed by the script in `sandbox.md`, against
  the repo's own test resources only. That is the one write tr makes: it never touches the
  repo's files or build output (a runner's cache inside a linked dependency dir is the one
  tolerated side effect, and coverage names it).
- If the user said tests must not run, the brief says `Runs: not allowed` and every mutation is
  `inferred`.

### 2.3 Brief — fill in verbatim, add nothing

One template, two openings — pick by the role of whoever receives it:

- **Handing the whole review to another session or agent**: exactly **one** brief, opening
  `You run this review from §2 run_tr: spawn the reviewers, gate and assemble. Round and intent
  below are given.` (no scope line). The result comes back as one assembled report.
- **A reviewer** (one per scope), opening
  `You are the clean reviewer. Your scope: <all | tests | mutation | mutation: <slice>>.`

```text
Read and follow <absolute path to SKILL.md (hand-off) | {{COCKPIT_DIR}}/skills/tr/reviewer.md (reviewer)>.
<opening, as above>
Mode: <change | audit> — origin: <§1 row>; outside: <§1 row>; mutation targets: <§1 row>
Write the report in <user's language>; identifiers and file:line unchanged.

## Under review
Repo: <abs path>   Branch: <name>   PR: <url or "none">   Round <N>
Range: <§1 row "Range", filled in>

## Intent (round 1 text, unchanged)
<PR text / requirement / commit message, or "audit of <path>">

## Already registered — report only if this change makes one worse
<one line per residual, no rationale; "none">

## Constraints
Read-only in the repo: no edits, commits, pushes, checkouts, stashes, worktrees, installs,
PR comments or external writes. Every run only in a sandbox verified by sandbox.md's script.
Runs: <allowed | not allowed>.   <test commands or environment limits the user stated, or omit>

## Output
The report exactly as reviewer.md "Report" says.
```

Nothing else goes in: no list of tests to look at, no "these are the important cases", no
earlier findings or how they were fixed, no "the author mocked X because Y", no restated format.
Each hands the reviewer the author's view — the one thing it exists to lack (P1). If it seems to
need more, the intent is incomplete: tell the user instead.

```python
def dispatch_check(brief, round):              # any False → fix the brief, never send it as is
    return all([
        brief.sections == BRIEF.sections,      # nothing added, nothing dropped
        brief.intent == round_1_intent(task),  # verbatim
        f"Round {round}" in brief,             # counted per task (§2.1)
        brief.range == mode.range_text(scope), # §1, never narrower
        not handed_off or briefs_sent == 1,
    ])
```

---

## 4. Test plan — appended by the main session

The report is relayed untouched (P2). Then the main session **always appends a test plan** in the
same message, under its own heading so it never reads as a reviewer's verdict, built only from
the findings' own Hole / Fix lines and the ledger's routes — no new analysis, no re-rating:

````
---
## Test plan (main session — not a review finding)
```text
① <missing invariant, one line>                  #<n> #<m>
   add   <the assertion / adversarial case / boundary test> · ~<lines> · where: <test file>
   when  this PR | separate PR (why)
#<k>  <fix> · this PR
Earned elsewhere: <ledger rows routed to integration / staging / canary, one line each>
```
★ Recommended: <which groups in this PR, in what order; what goes separate; what is only registered>
Reply with a plain yes in your language to apply it, or name groups (①②) / findings (#n).
````

No findings → no plan; only outside items → one line "nothing to fix in this change; N
registered". When the user replies, apply the chosen groups:

```python
def plan_fixes(report, mode):
    for item in report.outside: register(item)     # fixed here only if the user names it
    for g in group_by_invariant(report.findings):  # holes one missing assertion explains → one
                                                   # group. Round ≥ 2: a hole in a class the last
                                                   # fix covered only by example → say "the last
                                                   # round fixed an example"
        if mode == "audit": g.when = "separate PR"; continue
        # in THIS change only if all hold:
        # 1. the hole is in a test or code this change wrote or modified
        # 2. the fix is test-only: no production refactor to make code testable, no new test
        #    harness, fixture service, real-resource setup or CI job
        # 3. it is not much larger than the tests the change already carries
        g.when = "this PR" if all_three(g) else "separate PR"      # the user decides
        if g.needs_production_change:
            ask_user("this PR or a separate one?", default="separate")
    for row in report.ledger.routed():             # integration / staging / canary
        list_under("Earned elsewhere", row)        # never turned into a unit test with a mock:
                                                   # that only moves the shared assumption
    # write each added test so it fails first: run it against the unfixed code (or a mutant
    # of the hole it closes) and see red before calling it done
    if no introduced/weakened 🔴 remains:
        recommend("the net holds for this change; the rest are follow-ups")
```

Why: a test added only to silence a finding tends to assert the exact example the reviewer named,
and the next round finds the next example. A test that pins the invariant ends that loop; a test
added for old code "while we're here" grows the change round after round.

---

## Self-check (main session)

```python
assert every reviewer judged alone; nothing relayed between them; findings verbatim     # P1, P2
assert every report passed format_gate, or was bounced to its own author                # P2
assert main session wrote only heading+verdict (+ index), "(main)" lines and the plan   # §2
assert dispatch_check passed: brief == template, round counted per task, intent verbatim
assert no reviewer was asked to run anything outside a verified sandbox                 # §2.2
assert nothing written inside the diagram block but ✗#n marks; off-diagram findings on one line
assert every mid-run message was stop / bounce / detail, each copied as "(main) sent to …"   # MIDRUN
assert findings > 0 → a test plan follows, headed as the main session's                 # §4
```
