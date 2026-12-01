# rf report — what the engineer reads

The reader is an engineer deciding what to change. They understand a problem only against the
shape of the code it lives in, so the report draws that shape first, marks where each problem
sits, and keeps every finding short enough to read at a glance.

```python
REPORT = [                                # in this order, nothing else
    "heading",       # "## rf: <scope>" + one line: "<N> findings · <k> need your decision ·
                     #   biggest: <the top finding's title>"; Change scope adds
                     #   "needed <a> · later <b>" after the count
    "diagram",       # the scope as it is, problems marked — rules below
    "index",         # > 5 findings: "- #n <title>" one per line, grouped "Start here" (top 3–5)
                     #   and "The rest"; Markdown list, not bare lines. Change scope: group
                     #   "Needed for this change" and "Later" instead
    "mechanisms",    # Change only: a table — mechanism · prod lines · test lines · guards against ·
                     #   already covered by
    "findings",      # one block each, ranked (axes.md order)
    "plan",          # the findings regrouped by ROOT CAUSE — what the engineer actually picks
    "decisions",     # everything waiting on the engineer, in one place, each with a ★ default:
                     #   product calls, "Branches for you to classify", conflicts with written rules
    "notes",         # Unverifiable · Bugs seen (for a code review) · Read / Angles / Sources / Maps path
    "next",          # one line, in the engineer's language: reply yes to fix the recommended
                     #   plan, or name root causes (①③) or finding numbers. Someone else's
                     #   change → offer review comments
]
```

**Diagram** — one ` ```text ` block, ≤ ~80 display columns, drawn by the main session after the merge
from the maps and the reviewers' evidence (framing, not a verdict). What it shows depends on the
entry: **Change** — the flow the change adds or alters, entry point to effects, one box per
component (name + `file:line`); **Area / Theme** — the scope's components and their real
dependencies, inner layers lower, cycles and back edges drawn as they are; **Repo** — modules and
the hottest files only; **Findings** — the mechanism the clusters form around. Every arrow is a
real call, import or data flow (P1); boxes off the problem path collapse to one. Each finding is
marked **once** in a right-hand column, `✗#n <three to six words>`; a finding with no single
place (spread over many files) is marked at its biggest site and says "+n sites".

```text
Cache refresh (this change)

   ┌───────────────────────────────┐
   │ request        handler.ts:40  │
   └───────────────┬───────────────┘
                   ▼
   ┌───────────────────────────────┐
   │ read cache     cache.ts:12    │ ✗#2 staleness rule written twice
   └───────┬───────────────┬───────┘
     fresh │               │ stale
           ▼               ▼
   ┌──────────────┐  ┌────────────────────────┐
   │ return       │  │ refetch   source.ts:58 │ ✗#1 caller must lock first
   └──────────────┘  └───────────┬────────────┘
                                 ▼
                     ┌────────────────────────┐
                     │ write back cache.ts:30 │ ✗#3 +2 sites: dead fallback
                     └────────────────────────┘
```

**Plan** — nobody picks from twenty findings one by one, and fixing them one by one patches
examples instead of causes. Group the findings into **2–6 root causes**: a cause is a missing rule,
owner or boundary that several findings are symptoms of (`converge.md` §2 gives the invariant
forms); a finding no cause explains stays a one-off. For each cause:

```text
① <the missing rule / owner, one line>                     symptoms #1 #3 #5 #18 #22
   fix    <one change at the cause, not per symptom>
   size   ~<prod lines> / ~<test lines> · <files>  · net code: − / ≈ / +
   when   now (this change needs it) | follow-up (own PR) | not worth it (why)
```

Then the recommendation, one line: which causes to fix now and in what order, which go to a
follow-up and which to drop. "now" is only what the change under review needs to be right or to
stop growing; everything else is follow-up — fixing all of it in the same PR is how a review
round makes a PR twice as large. One-offs that are cheap and certain (dead code, stale words) may
ride along as one group.

**Finding** — a title, then a ` ```text ` body of at most 8 lines, each ≤ 100 display columns:

````
### #<n> <plain verb> — <the problem in one sentence, in the engineer's language>

```text
now      <what is there, concretely>
target   <the shape after>
where    <path:line> · <path:line> · … (sites ~n)
cost     <which future change gets more expensive, for whom> · churn <n / 6 mo | new>
checked  <how it was verified> · found by <angles>
decide   <the product / owner call, or "—">
scope    needed — <the part of the intent it blocks> | later        (Change scope only)
```
````

The body limit stays 8 lines: on a Change scope `scope` is always present, so drop `decide`
when it is "—".

The plain verb names the tag in words a newcomer reads without `axes.md` — delete, merge,
finish, move, converge on one rule, reshape, pin, drift from a written rule — with the tag in
parentheses for `/rf <numbers>`: `### #1 Delete (delete) — …`. Long `where` lists keep the top
sites and end with "+n". Internal shorthand never reaches the reader: no `M1`, axis names or
issue numbers without the words they stand for.

```python
# width = display columns: a CJK or other full-width character counts 2, so Chinese text wraps
# at half the characters — measure it, do not count characters
def format_gate(report) -> list[str]:       # countable checks only; never judges content
    errors = []
    if not report.diagram.is_fenced("text"):          errors.append("diagram missing")
    if report.diagram.max_display_width() > 90:        errors.append("diagram wider than ~80")
    if report.diagram.marks_per_finding() > 1:        errors.append("a ✗#n marked twice")
    unmarked = report.findings.numbers() - report.diagram.marked()
    if unmarked:                                      errors.append(f"not on the diagram: {unmarked}")
    for f in report.findings:
        if f.body.line_count() > 8:                   errors.append(f"#{f.n}: > 8 lines")
        if f.body.max_display_width() > 100:          errors.append(f"#{f.n}: line > 100 columns")
        if not f.title.startswith(f"### #{f.n} "):    errors.append(f"#{f.n}: title format")
        if report.scope_kind == "Change" and not f.body.has_line("scope"):
                                                      errors.append(f"#{f.n}: scope line missing")
    if len(report.findings) > 5 and not report.index: errors.append("index missing")
    if len(report.findings) > 5 and not report.plan.causes: errors.append("plan missing")
    orphans = report.findings.numbers() - report.plan.covered()   # causes + one-offs + dropped
    if orphans:                                       errors.append(f"not in the plan: {orphans}")
    if report.has_parts_outside(REPORT):              errors.append("content outside the parts")
    return errors                                    # fix and re-render until empty
```

- Numbers before a census are estimates: prefix `~`.
- Findings are not capped: removals are cheap and certain, structural ones are expensive —
  both belong on the list, ranked, so neither crowds out the other.
- A correctness bug is not a finding — it goes to "Bugs seen". A contract that fails open
  for old consumers is a finding (evolution) and also goes to "Bugs seen".
- Language = the engineer's; identifiers and `file:line` unchanged. No essays; a blank line
  before every heading and around every code block.
