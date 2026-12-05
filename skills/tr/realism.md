# tr realism — A4 reality lens and the confidence ledger

Open this when the code under test depends on an external system — an SDK, a provider API, a
database, a queue, filesystem or OS semantics, a wire protocol — and the tests replace it with a
double. Without this file your report has no ledger, and its ceiling line claims production
confidence nobody earned.

## A4 vs reality — is the world the test is green in production's world?

A1–A3 judge right and wrong **inside the world the tests model**. A4 steps outside and asks
whether that world is faithful. It doesn't change how trustworthy a test is; it changes how much
**production** confidence the test can carry — it is the only gate from "right by design" to
"right in production".

- **Keep the three lenses apart (don't report one hole three times)**: A2 — a double replaced
  the code that should be under test; A3 — a copy was tested, or the real path never ran; A4 —
  even with real code on the real path, the code, the test and the double may all *model the
  external system* wrongly. Same root → one finding with accomplices.
- **Shared-assumption blind spot**: do the code, the test and the double co-author one
  assumption about the external system — when and in what shape it errors, where a step or
  event boundary falls, what is atomic, in what order things arrive, what the protocol allows?
  Then they are right together and wrong together: the code models it wrongly, the test asserts
  the wrong thing, the fake reproduces the wrong thing, and every lens passes because they agree
  with each other, not with reality. No review breaks out of that triangle; only a real run can.
- **When it fires (don't blanket everything)**: demand an anchor only for **contested or subtle
  external semantics** — atomicity, concurrency and ordering, error shapes, protocol timing,
  step / event boundaries, retries and timeouts inside the dependency. A stable contract whose
  double matches it (a fixed success-response shape) needs no anchor; otherwise every row
  becomes `unproven` and the ledger stops telling anything apart.
- **Real anchor**: is the assumption pinned by evidence from the real resource — a recorded real
  trace, a contract test against the real dependency, a golden capture, the dependency's own
  source or documentation for that exact behaviour? **No anchor → the invariant holds only
  inside the model**, however hard the mutation run locked it.
- **Findings**: an unanchored shared assumption whose failure would be serious is a finding
  (lens `A4`, kind `gap` unless the evidence shows the assumption is wrong today, evidence
  `read` or `inferred`), with Fix naming where the anchor is earned — not "add a mock".

## Confidence ledger

The findings say where the net is torn; the ledger says how much confidence the intact net
carries. One row per invariant the change claims (audit: per invariant the area promises), with
its **strongest evidence tier** and two confidence levels:

```text
Invariant                     Evidence                Design   Production   Earn the rest
retry stops at max attempts   mutation-locked (run)   high     high         —
dedup key survives redelivery mock-reasoned           medium   low          contract test vs provider
charge + ledger write atomic  shared assumption (A4)  —        unproven     staging run with real DB
ceiling: design layer; rows 2–3 can only be earned against the real provider / DB
```

- **Evidence tiers, strongest first**: `mutation-locked` (a §3.B run turned red) > `real
  resource` (an integration / staging run exercised it) > `mock-reasoned` (tight assertions, but
  the double was never checked against the real dependency) > `unproven` (A4: shared assumption,
  no anchor).
- **Design** = confidence inside the model; **Production** = what survives contact with the real
  system. Production never exceeds what the evidence tier reached.
- **Earn the rest** routes every gap to a layer: integration (real dependency), staging, canary,
  or "record one real trace and compare". This column is a deliverable, not a footnote.
- The last line is the **ceiling**: "this suite caps confidence at <layer>; <rows> can only be
  earned at <layer>". The coverage block's last line then reads `ceiling: see ledger`.
- High design confidence is not a licence to ship: no review, however strict, lifts the
  production column — only a real run does. Don't let the review's green stand in for "no
  surprises after release".

Ledger format rules: one ` ```text ` block, one row per invariant, ≤ 100 display columns per
line, the ceiling as the last line.
