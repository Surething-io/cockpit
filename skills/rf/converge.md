# rf converge — when review findings keep coming

Input: review findings, usually from several rounds (code-review reports, PR comments, a pasted
list). Symptom: each round's finding is fixed by one more branch, so the next round finds
the next case. Cause: a principle nobody wrote down, approximated one example at a time —
usually around a mechanism the change itself added. The diagnosis is the cause, not the
next patch.

## 1. Map, cluster, find the generator

```python
for f in findings:
    f.site, f.state, f.round = locate(f), shared_state_touched(f), round_of(f)  # cg search/callers
clusters   = group(findings, by=(mechanism, state))       # not by file or severity
generators = [fn for fn in functions_hit(findings)
              if len(rounds_that_patched(fn)) >= 2]       # git log -L :fn:file over the window;
                                                          # corroborate: complexity rising per round
mechanisms = added_in_window()                            # each priced: lines, surfaces, what it guards
```

A cluster needs a **shared cause**, not a shared location — state it and check every member;
a member it doesn't explain leaves. Findings fitting no cluster are ordinary one-offs.

## 2. Name the invariant each cluster approximates

Form: **"<decision / write> is based on <source>, never on <proxy>"** or **"<state> always
satisfies <condition>"**. It must explain every finding in the cluster, else it is wrong.

| Recurring shape | Invariant |
|---|---|
| local copy written from a snapshot while the source still changes | write only from a fresh read after your last write |
| outcome inferred from a request's response or error | read the authoritative state afterwards; decide from that |
| decision from a copy that lags the source | read the source at the decision point |
| one transition handled in several entry points | one function owns it; entry points call it |
| a failed or empty read taken as "no" | unavailable evidence is its own outcome: fail closed or retry |
| evidence used beyond what it covers (other object, version, lifetime) | decide only within what it proves |

## 3. Ask the widest question

Should the change, or the part producing the findings, be **withdrawn** — the outcome
reached another way, or not yet? Which added mechanism could go entirely, and what evidence
(a sandbox run, documented behaviour, a test) says the invariant holds without it?

## Into the report

Each cluster becomes one `converge` finding (`axes.md` line format) carrying: its findings
and rounds, the generator functions, the invariant, the mechanisms that could go with their
evidence, and whether withdrawal is worth weighing. It joins the angle reviewers' findings
in SKILL.md §2's merge. A stop rule for further review rounds is the engineer's call; a
useful default is to fix only findings that break an invariant on money, data or security.
