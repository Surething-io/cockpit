---
name: cr
description: "Full code review: triangulate every change statically, model state/timing slices dynamically. Use when reviewing a PR / branch / commit / working-tree diff; pass `hard` for per-slice subagent fan-out."
---

# cr — Full Code Review

> Form: **text diagrams for the skeleton, pseudocode for the deterministic logic
> (orchestration, gating, report format), short prose checklists for judgement.**

Most review is static — read the snapshot, judge right/wrong; easy, never skip it. The hard
part is **deriving dynamic behaviour from static code** (timing / state / concurrency). cr
does both tracks.

## Principles (reason from these when no rule fits)

- **P1 Independent judgement** — reviewers are clean subagents; they never see each other's
  work; the main session never judges, filters, or steers between them.
- **P2 Lossless relay** — the main session owns only the frame; everything inside a finding
  is the reviewer's own words.
- **P3 Real behaviour over proxies** — judge what code and dependencies actually do (source,
  comparison, caller), not what a name, comment, mock, green test or intuition suggests.
- **P4 Solution diagram first, then the breaks** — the reader understands a problem only
  against the whole solution; draw once, say only what the drawing can't; rate by the harm
  the broken promise existed to prevent.

---

## 0. Skeleton

```text
                          ┌──────────────────────────────┐
                          │ main session                 │
                          │ run_cr(target, user_args)    │   dispatches + assembles,
                          └──────────────┬───────────────┘   never reviews (P1)
                                         ▼
                          ┌──────────────────────────────┐
                          │ choose_tier (by size only)   │
                          └───┬──────────┬───────────┬───┘
                     tiny     │  default │           │ user said "hard"
                              ▼          ▼           ▼
                        ┌─────────┐ ┌─────────┐ ┌───────────────────┐
                        │ 1 × all │ │ static  │ │ triage → static + │
                        │         │ │ dynamic │ │ 1 per slice       │
                        └────┬────┘ └────┬────┘ └─────────┬─────────┘
                             └───────────┼────────────────┘
                                         ▼  each reviewer, in parallel, isolated
                          ┌──────────────────────────────┐
                          │ review(scope)  §2            │
                          │ triage → Part A → Part B     │
                          │ → emit ReviewerReport        │
                          └──────────────┬───────────────┘
                                         ▼
                          ┌──────────────────────────────┐
                          │ format_gate  §4              │── fail ──► back to the SAME
                          └──────────────┬───────────────┘            reviewer, re-emit
                                    pass ▼
                          ┌──────────────────────────────┐
                          │ assemble  §1                 │
                          │ merge accomplices, place ✗#n │
                          └──────────────┬───────────────┘
                                         ▼
          heading+verdict → diagram → findings → outside → coverage
                                         ▼
              fix plan  §5 — appended by the main session, marked as its own
```

---

## 1. Main session

> Dispatched as a review subagent? You are the clean reviewer — skip to §2. Don't spawn
> further subagents or disclaim their absence.

```python
def run_cr(target, user_args):
    intent = frozen_intent(target)              # round 1: requirements_only(target) — PR text /
                                                # requirement / commit message, never the dev
                                                # session's rationale. Later rounds reuse the
                                                # round-1 text VERBATIM: invariants, mechanisms
                                                # and fixes added since are not intent
    task = (branch_or_pr(target), intent)       # what is under review — §1.1
    prev = last_review_heading(conversation, same_task=task)
    new_task = prev is None or user_says_new_task(user_args)   # "new", "新任务", other task
    round = 1 if new_task else prev.round + 1
    diff = GitDiff(merge_base(target)) + untracked()   # EVERY round reviews the whole change
    registered = registered_residuals()         # flat list, one line each, no rationale
    tier = choose_tier(diff, user_args)
    scopes = {
        "single":  [Scope("all")],
        "default": [Scope("static"), Scope("dynamic")],
        "hard":    [Scope("static")] + [Scope("slice", s) for s in spawn_triage(target)],
    }[tier]
    # tier == "hard" and no slices → note "no dynamic slice, fan-out degenerates to 1 static"

    brief = PROMPT.fill(round, diff, intent, registered)
    assert dispatch_check(brief, round)                   # §1.2 — before anything is sent
    reports = parallel(spawn_clean(brief.with_scope(s)) for s in scopes)

    for r in reports:
        while (errors := format_gate(r)):        # §4 — countable checks only
            r = ask_same_reviewer(r, "fit your own findings to the format", errors)

    return assemble(reports)

def choose_tier(target, user_args):
    if "hard" in user_args:  return "hard"       # only when the user asks; never escalate,
                                                 # never suggest it
    if clearly_tiny(target): return "single"     # size only — dynamic-surface is the
    return "default"                             # reviewer's call; unsure → default

PROMPT = BRIEF_TEMPLATE                          # §1.2 — filled in verbatim, nothing added
```

```python
def assemble(reports):
    # MAY:     ask a reviewer for ITS OWN missing detail; format-gate bounce
    # MUST NOT: relay one reviewer's findings / hints to another; point a reviewer at a path;
    #          downgrade, drop, re-title, rewrite, summarise, reclassify Origin
    # dispute a finding → spawn a FRESH clean subagent to re-check

    findings = merge_accomplices(f for r in reports for f in r.findings)
        # same root cause → one finding:
        #   severity = max(ratings)   origin = earliest(introduced > activated > pre-existing)
        #   body     = the block tracing more of the effect, verbatim
        #   + one line: "Independently confirmed by the <other> reviewer (<file:line>, rated <sev>)"
    findings.sort(key=(severity desc, origin order))

    diagram = static_report(reports).diagram     # static reviewer covers the whole diff
    for f in findings:
        diagram.mark_once(f.break_location, f"✗#{f.n} {f.severity} {f.break_note}")
        # mechanical placement only — no other edit to the diagram

    return render(heading_and_verdict(findings),  # the ONLY text the main session writes
                                                  # (incl. the > 5 findings index, §4),
                  diagram,                        # together with the coverage block
                  [f.block for f in findings],
                  outside(reports),               # union, deduped by file:line, verbatim
                  coverage(reports))
```

### 1.1 Rounds — every round reviews the whole change

Each round reviews the whole change (`git diff <merge-base>` plus untracked files), not only
what changed since the last round. One review misses things, and it misses different things
each time; a later full round is the second look that catches what an earlier one missed.
Reviewing only the increment would leave every miss of round 1 unreviewed for good.

What keeps the change from growing is not looking less but fixing less: every finding is
classified against the intent (§3 — in scope, or outside and only registered), and only
in-scope findings enter the fix plan (§5). Registered residuals are listed in the brief so a
full round does not report them again unless this change makes one worse.

**Rounds belong to a task, not to the conversation.** One main session often finishes a
task and starts the next on the same branch; the next task's first review is round 1 again.

- Same task → next round: the same branch / PR and the same intent, and the work since the
  last review is fixing that review's findings.
- New task → round 1: another branch or PR, or the intent changed (a new feature on the same
  PR), or the user says so (`/cr new`). Unsure which → ask the user one question. On a
  branch that already carries earlier tasks, their code is in the diff too; findings that
  belong to an earlier task's intent and that this task neither wrote nor activated go to
  "outside".
- The heading carries the task and the round: `## Review: <task> (round N)` — that is how
  the next round finds `prev`.

### 1.2 Brief — fill in verbatim, add nothing

One template, two openings — pick by the role of whoever receives it:

- **Handing the whole review to another session or agent**: exactly **one** brief, opening
  `You run this review from §1 choose_tier on: spawn the reviewers, gate and assemble.
  Round and intent below are given.` (no scope line). It sends
  its reviewers the second opening; the result comes back as one assembled report.
- **A reviewer** (one per scope, spawned by whoever runs §1), opening
  `You are the clean reviewer (§2). Your scope: <all | static | dynamic | slice: <name>>.`

This template is the whole brief, however it is transported.

```text
Read and follow <absolute path to this SKILL.md>. <opening, as above>
Write the report in <user's language>; identifiers and file:line unchanged.

## Change under review
Repo: <abs path>   Branch: <name>   PR: <url or "none">
Round <N>. Review the whole change: `git diff <merge-base>` plus untracked files.

## Intent (round 1 text, unchanged)
<requirements_only(target) — PR text / requirement / commit message, copied from round 1>

## Already registered — report only if this change makes one worse
<one line per residual, no rationale; "none" if empty>

## Constraints
Read-only: no edits, commits, pushes, PR comments or external writes.
Tests: <exact commands> | not allowed.   <environment limits the user stated, or omit>

## Output
The report exactly as §4 says.
```

Anything not in this template — focus areas ("please assess …"), earlier rounds' findings or
how they were fixed, invariants written while fixing, call-graph entry points or line numbers,
a test list, a restated report format — does not go in. Each of these aims the reviewer at the
author's newest mechanism, and the next round then reviews whatever the last fix added (P1).
If you believe the reviewer needs something else, the intent is incomplete: tell the user
instead of adding it to the brief. A user request to "generate review instructions" means
filling in this template.

```python
def dispatch_check(brief, round):              # main session, before sending; any False →
    return all([                                 # fix the brief, never send it as is
        brief.sections == TEMPLATE.sections,     # nothing added, nothing dropped
        brief.intent == round_1_intent(task),    # verbatim
        f"Round {round}" in brief,               # counted per task (§1.1)
        brief.range == "git diff <merge-base> + untracked",   # the whole change, every round
        not handed_off or briefs_sent == 1,      # a hand-off → one session runs the review
    ])
```

The reviewer's side: a brief that is not this template (no round, extra sections, a range
narrower than the whole change) is not repaired by the reviewer. Review the whole change
anyway, head the report `## Review: <target> (round ?)` when the round is missing, and make
the last coverage line `brief does not follow §1.2: <what is missing>`.

---

## 2. Reviewer

```python
def review(scope):
    static_surface  = all_changes(diff)
    dynamic_surface = slices_touching(diff, "state | timing | concurrency | retries | cross-process hop")
    # A judges as-written; B judges over-time. Same spot can be in both.

    findings = []
    if scope in ("all", "static"):
        findings += part_A(static_surface)       # checklist §2.A
        diagram = draw_solution_diagram(diff)    # §3 rules; working copy for the report
    if scope in ("all", "dynamic", "slice") and dynamic_surface:
        slices = enumerate_all_slices(dynamic_surface, ARCHETYPES)   # list ALL first
        for s in slices:                         # a missed slice = all its risks missed
            model = build_model(s)               # state diagram · timeline · trajectory
            for risk in RISKS:                   # §2.B, all seven, every slice
                findings += evaluate(risk, model)
            coverage.add(s, "✗#n" if s has finding else "✓")
        # slice not modelled → coverage.add(s, "— not modelled: <reason>")

    for f in findings:
        f.consequence = "When <trigger>, <the promised behaviour> does not happen."
        f.origin      = revert_counterfactual(f)     # §3
        f.severity    = rate(f)                      # §3
        if not traced_to_birth(f) and f.kind == "race":
            f.probability += " needs dynamic verification: <what's missing>"   # keep the tier

    return ReviewerReport(findings, diagram, coverage)     # working notes stay with you
```

### 2.A Static checklist — triangulate against intent / input domain / surroundings

Only semantic problems tools can't judge (style / format / unused / type errors → linter).

- **A1 vs intent** — do name / signature / PR text / comments **promise** what the code
  does? Do error / boundary branches return the right thing, not the happy-path value?
  Comments and docs in sync?
- **A2 vs input domain** (#1 bug source) — null / empty / single / duplicate / boundary /
  overflow / negative / unicode / over-length? Error path as correct as happy path,
  including the error **shapes** that actually arrive (P3)? Resources closed, state
  consistent on early return? External input treated as untrusted?
  For inputs that control identity, access, resource selection, or side effects, trace
  omitted vs explicit empty / zero / null / false vs valid values to the branch that uses
  them. Check where they collapse into one or fall into a default (`||` / `??`, truthiness
  checks, JSON dropping `undefined`, query-string / form coercion).
- **A3 vs surroundings** — contract drift (all consumers updated?); **dependency
  contracts** checked in the dependency's source or docs (returns / throws / internal
  behaviour / defaults / units, P3); convention / layering; types bypassed by `any` / casts;
  security checks the siblings all have.
- **Wrap-up** — duplicated decisions; dead code; local perf (N+1, IO in loop, unbounded);
  tests: boundary / error assertions, red-before-fix, **test doubles behave like the real
  boundary** (P3).

### 2.B Dynamic checklist

`ARCHETYPES` — sweep all when enumerating slices:
- shared-state init + multi-write · state reused across processes / re-entry ·
  check-then-act across an async gap (TOCTOU) · fire-and-forget write + later read ·
  implicit context across a hop · **state machines inside a dependency** (auto-retry,
  backoff, cache, pool, buffer — what does the caller observe while it runs and once it ends?) ·
  side-effecting call that fails or times out (outcome unknown to the caller)

`build_model` — read who reads / writes (across features, callers, into dependencies), then
draw for yourself: **state diagram** (who changes it under what condition), **timeline**
(all actors on one axis, traced to where the state is truly born), **change trajectory**
(created / changed / read / overwritten / lost).

`RISKS` — evaluate every one on every slice:

| Risk | Look for |
|---|---|
| Order race | a writer before the initializer; "awaited here" ≠ first touch |
| Overlap / undercount | same event recorded twice, or by nobody |
| Lost update | stale read overwrites the correct value |
| Fail-open wrong value | degradation lets a wrong / missing value through; read the guard's actual comparison (`NaN` is false both ways) |
| Ambiguous outcome | a failure after the side effect may have landed; did the guard (idempotency key / txn / lock) hold; caller saw an error or no reply; auto-retry or "try again" guidance repeats or loses the effect |
| Cross-process / re-entry | reused state cross-talks; implicit context lost over the hop |
| Provenance break | key value no-op'd / overwritten / wrapped / type-erased between source and use |

Uncertain about ordering or arithmetic → frame as satisfiability: free variables, only real
happens-before constraints, invariant; SAT = bug with its trigger, UNSAT = safe.
Disciplines: a census isn't done until order + overlap are verified · no downgrading on local
observation · green tests ≠ verification (was the bug's layer mocked away?).

---

## 3. Finding semantics

```python
def revert_counterfactual(f):
    if gone_if_reverted(f):          return "introduced"   # incl. half-landed changes: one side
                                                           # of a contract/enum/mirror updated,
                                                           # even if the line is outside the diff
    if harmless_if_reverted(f):      return "activated"    # this change made it reachable
    return "pre-existing"
    # never blank; unsure → likeliest + what would settle it. Orthogonal to severity.
    # pre-existing AND not activated → not a finding; it goes to the "outside" list (§4)
    # unless it defeats the stated intent (the change cannot deliver its promise while it
    # stands) — then it stays a finding, Why: "blocks intent: <how>"

def rate(f):
    if f.impact == "big" and (f.probability != "negligible" or f.irreversible):
        return "🔴"      # irreversible = data loss / wrong money / security
    if f.should_fix:  return "🟡"
    return "⚪"
    # a safeguard failing in the very scenario it exists for is rated by the harm it was
    # meant to prevent — "no worse than before the change" is not a downgrade
```

`Consequence` — the first promised behaviour that fails, under its trigger, one clause:
**"When <trigger>, <the promised behaviour> does not happen."** Mechanism → `Break`;
downstream → `Effect`. ("X instead of Y" smuggles in a downstream effect — state Y's failure.)

**Solution diagram rules** — one ` ```text ` block, top to bottom, ≤ ~80 columns: one box per
component (name + `file:line`), decisions as branches labelled with their condition, happy
path straight down, dependencies collapsed to one box unless a break lives inside. It is a
claim about behaviour (P3): every arrow is real control flow, arms that don't join in code
don't join here, every path drawn to where it ends. Lines never cross a box or each other — repeat a terminal box (e.g. the same fail-closed exit) at the end of each path rather than route a long line across the diagram.
Annotations in a right-hand column. Each finding marked **once**: `✗#n 🔴 <what>`.

```text
Webhook dedup (this change)

        ┌───────────────────────────┐
        │ provider webhook delivery │
        └─────────────┬─────────────┘
                      ▼
        ┌───────────────────────────┐
        │ receive    handler.ts:40  │
        └─────────────┬─────────────┘
                      ▼
        ┌───────────────────────────┐
        │ dedup lookup  dedup.ts:12 │ ✗#1 🔴 key = id + timestamp:
        │ key = id + timestamp      │        a redelivery never matches
        └──────┬─────────────┬──────┘
          hit  │             │  miss
               ▼             ▼
     ┌──────────────┐  ┌──────────────────────┐
     │ ignore       │  │ process handler.ts:58│
     │ (promised    │  └──────────┬───────────┘
     │ for repeats) │             ▼
     └──────────────┘  ┌──────────────────────┐
                       │ charge billing.ts:90 │
                       └──────────────────────┘
```

---

## 4. Report format and gate

```python
REPORT = [                                  # exactly these five parts, nothing else
    "heading+verdict",   # "## Review: <task> (round N)" +
                         # "<N> findings (🔴a 🟡b ⚪c). Worst: <Consequence verbatim>"
                         # — counts only introduced / activated / intent-blocking findings
    "diagram",           # §3; unmarked if no findings
    "findings",          # one block each, sorted
    "outside",           # pre-existing, not activated: one line each, no block, not counted;
                         # omitted when empty
    "coverage",          # ```text block
]
# > 5 findings → index before the diagram, a Markdown list, one item per finding:
#   "- #1 🔴 introduced — <Consequence>"   (bare lines collapse into one paragraph)
# language = the user's; identifiers and file:line unchanged
# blank line before the "## Review" heading and before and after every code block
# test runs / scratch scripts / side notes → a finding's Why, or the last coverage line

def format_gate(report) -> list[str]:          # countable checks only; never judges content
    errors = []
    for f in report.findings:
        body = f.block.body
        if not body.is_fenced("text"):         errors.append(f"#{f.n}: body not in ```text")
        if body.line_count() > 8:              errors.append(f"#{f.n}: {body.line_count()} lines > 8")
        if body.max_line_width() > 100:        errors.append(f"#{f.n}: line > 100 chars")
        if body.has_sub_bullets():             errors.append(f"#{f.n}: sub-bullets")
        if f.block.heading != f"### #{f.n} {f.severity} {f.consequence}":
                                               errors.append(f"#{f.n}: heading ≠ Consequence")
        if f.origin == "pre-existing" and "blocks intent" not in f.why:
                                               errors.append(f"#{f.n}: pre-existing, not intent-"
                                                             "blocking → move to outside")
    for line in report.outside.lines():
        if len(line) > 120:                    errors.append("outside: one line per item, ≤ 120")
    for line in report.coverage.slice_lines():
        if words(line.name) > 6:               errors.append(f"coverage: '{line.name}' > 6 words")
    if report.diagram.marks_per_finding() > 1: errors.append("a ✗#n marked more than once")
    if report.has_parts_outside(REPORT):       errors.append("content outside the five parts")
    return errors
```

Finding block — Markdown heading, body in a ` ```text ` block (plain text, no backticks,
continuation lines indented under the field):

````
### #1 🔴 When the provider redelivers the same webhook, the duplicate is not ignored

```text
introduced · every redelivery; depends on provider retry policy
Break:  ✗#1 dedup.ts:12 — the key includes the delivery timestamp,
        so a redelivery never matches
Effect: redelivery → processed again (handler.ts:58) → charged twice (billing.ts:90)
Why:    dedup must key on what stays stable across redeliveries;
        verified against the provider's retry docs
Fix:    key on the delivery id alone; add a test that redelivers the same payload
```
````

`Break` may carry a flat zoom-in of at most 3 lines when the mechanism needs it.

Outside block — only when non-empty; severity is still rated (§3) so a serious old problem
stays visible, but it is registered, not fixed in this change:

```text
Seen outside this change (pre-existing, not activated — register, don't fix here)
🔴 queue.ts:88 — When a job times out after its side effect, the retry repeats the effect
🟡 parse.ts:31 — When the input is empty, the error names the wrong field
```

Coverage block — always present, one slice per line, marks `✗#n` / `✓` / `— not modelled:`:

```text
introduced 1 (🔴1) / activated 0 / pre-existing 0
S1 dedup lookup on redelivery     ✗#1
S2 concurrent first deliveries    ✓
S3 retry after handler crash      — not modelled: no retry path in diff
```

Static-only reviewer → `slices: none (static only)`.

---

## 5. After the report — the fix plan (main session)

The reviewers' report ends at coverage and is relayed untouched (P2). The main session then
**always appends a fix plan** in the same message, under its own heading so it never reads as a
reviewer's verdict — a list of findings with no next step leaves the user picking one by one.
Written in the user's language, like the report:

````
---
## Fix plan (main session — not a review finding)
```text
① <cause, one line>                         #<n> #<m>
   fix   <one change at the cause>  · ~<lines> · new review surface: <…>
   when  this PR | separate PR (why)
#<k>  <fix> · this PR
```
★ Recommended: <which groups in this PR, in what order; what goes separate; what is only registered>
Reply with a plain yes in your language to apply it, or name groups (①②) / findings (#n).
````

Built only from the findings' own Break / Fix lines — no new analysis, no re-rating. No
findings → no plan; only "outside" items → one line "nothing to fix in this change; N
registered". When the user replies, apply the chosen groups by the same rules:

```python
def plan_fixes(report):
    for item in report.outside:
        register(item)                  # wherever the project tracks issues, or the PR's
                                        # residual list;
                                        # fixed here only if the user names it
    groups = group_by_cause(report.findings)  # findings one missing rule explains → one group;
                                              # the rest stay single. Round ≥ 2: a finding in a
                                              # class the last fix covered only by example →
                                              # say "the last round fixed an example"
    for g in groups:
        fix = design_fix(g)             # at the cause only if ALL three hold — else patch each
                                        # symptom minimally here and register the cause:
        # 1. the cause lives in code this change wrote or modified, not shared or old code
        # 2. the fix adds no mechanism (below) and touches no module the diff didn't
        # 3. it is not much larger than patching the symptoms one by one
        # the same class back two rounds running → recommend a separate structural
        # diagnosis of that class, not a wider fix inside this review loop
        if fix.adds_mechanism:          # new state, persisted shape, error / status code,
                                        # background or retry path, or an edit in a module
                                        # the diff didn't touch
            ask_user("this PR or a separate one?", default="separate")
        if fix.root_outside_diff:       # "fix the root cause" whose root is shared or old code
            contain_minimally_here(); propose_separate_pr(fix.root)
        fix.cost += "new review surface: <what the next round will now have to review>"
    present(groups)                     # the appended plan above; a plain yes applies the
                                        # ★ groups, naming ①② or #n applies those
    if diff_grew_well_past(round_1) or touches_new_module():
        recommend("step back before the next round")   # the scope is growing, not converging:
                                                       # re-check scope against the intent
    if no introduced/activated 🔴 remains:
        recommend("commit now; another round is optional")   # say it, don't only offer fixes

# Findings from any other diagnosis of this change pass the same gate: only what the
# intent needs goes into this change, the rest is a follow-up. Accepting a recommendation
# means that needed set, not every finding in the report.
```

Why: every mechanism added to fix a finding becomes the next round's review surface, and
each round then finds the edges of the last fix. Fixing pre-existing problems "while we're
here" makes a small change grow round after round even when every finding is correct — the
reviewer is right each time, the scope is not. The opposite failure is fixing only the
example a reviewer named, so the next round reports the next example of the same class. A
cause fixed inside the change's own code ends that loop; a cause chased into shared or old
code restarts the first one — hence the three conditions.

---

## Self-check

```python
assert every reviewer triaged and judged alone; nothing relayed between tracks     # P1
assert every report passed format_gate, or was bounced to its own author           # P2
assert main session wrote only heading+verdict (+ index) and coverage; findings verbatim  # P2
assert blank line before "## Review"; index (> 5 findings) is a "- " list, one per line  # §4 —
                                                   # main-session text never passes format_gate
assert every behavioural claim rests on real code / source, not a proxy            # P3
assert diagram arrows == real control flow; each ✗#n once, right-hand column       # P4
assert every slice ✓ / ✗#n / not-modelled; every finding has an Origin             # coverage
assert dispatch_check passed: brief == §1.2 template filled in, nothing added;
       round counted per task; round 1's intent verbatim; the whole change reviewed  # §1.1, §1.2
assert pre-existing, non-activated, non-blocking → outside list, not a finding      # §3, §4
assert findings > 0 → a fix plan follows the report, headed as the main session's   # §5
```
