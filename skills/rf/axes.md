# rf axes — what counts as a problem

## First principle, gate, order

Software's cost is in changing it, and nobody holds the whole system in their head. A
problem is **a place where the next change got more expensive for an ordinary maintainer
who did not write this part**, along four orthogonal axes:

| Axis | Cost | Invariant |
|---|---|---|
| **Boundary** | blast radius — how much must be held at once | what changes together lives together; each piece of knowledge lives once |
| **Structure** | verifying a change — by reading vs by modelling timing | decisions are cheap to verify |
| **Evolution** | coordinating parties that deploy apart | contracts never break in place |
| **Legibility** | understanding the code before changing it — reading vs reconstructing | code says what it does where a reader looks for it |

**Gate.** Each finding says in one sentence which class of future change it makes more
expensive, harder to understand, harder to verify, or dependent on impossible coordination. No
sentence → drop it — taste ("I would name it differently") never passes.

**Order** by impact (a judgement, in words), churn breaking ties (`git log`, measured). No
scores. Ugly code nobody touches comes last.

**Instantiate** to the repo: its declared layering, boundaries and contract surfaces; phrase
findings against them ("breaks your declared X"). A written rule that endorses a costly
pattern is a conflict for the engineer, not a licence.

## The axes in one paragraph each

**Boundary.** One business change lands in one module; a module changes for one kind of
reason. Evidence is co-change, not appearance: co-change with no import is hidden coupling,
the most dangerous kind. Knowledge copied into several places that drifted apart stops
co-changing, so co-change cannot see it — scan for it directly (`lenses.md` A).

**Structure.** Decisions live in a pure core, effects in a thin shell, timing orchestration
stays thin; dependencies flow effect → pure, dynamic → static. The expensive quadrant is ④ —
orchestration, concurrency, retry — where decisions written between suspension points (await,
callbacks, threads, goroutines, futures) and branches can only be verified by modelling timing.
Shadow state (a copy written from a moving source, an outcome inferred instead of read back) is
a ④ disease.

**Evolution.** A contract crossing a deployment or persistence boundary (public API,
cross-process types, event payloads, DB schema / persisted state / enums) evolves only by
expand → migrate → contract. Adding an enum member is safe only if old consumers fail
closed on unknown values; giving an existing value a new meaning is never safe in place.
Signatures inside one deployable are not contracts.

**Legibility.** Code in a repository exists to be read and understood by a human engineer;
whatever makes that harder is a cost on every later change, because a change made without
understanding is a guess. Names that say something other than what the code does, a function
doing several things at mixed levels, a rule implied by call order or a boolean flag, a
non-obvious branch with no stated reason, indirection that hides where the work happens — each
makes the reader reconstruct what the code should have said (`lenses.md` E).

**Evidence for any finding on this axis**, whichever angle reports it — one of the two, cited,
for every claim the finding makes (a claim without its own evidence is cut, not carried by the
others):
1. the code contradicts itself: a name against what it names — functions, types, files,
   directories and path conventions alike; one concept under names the code treats differently;
   a comment or doc against the code (reported by B, "Stale words");
2. the misreading has already happened: a commit that fixed it, a bug it caused, or code, docs,
   help or other user-facing text in the repo that already acts on the wrong reading. A
   misreading of a different name does not count; code that copies or works around something
   after reading it correctly is not a misreading.
"Several names", "I would name it differently" or "someone might misread this" alone → drop it.

## Tags — what kind of problem, in the order to consider them

| Tag | Means | Before proposing it |
|---|---|---|
| `delete` | it can go: dead code or feature, forwarding wrapper, obsoleted option, stale words, subsumed test, a guard for a state that cannot occur | "unused" checked with every source (`sources.md`); runtime-built names that can't be ruled out → say so |
| `merge` | one piece of knowledge in several places | say why it is the **same** knowledge (same rules, lifecycle, reasons to change), not just similar shape |
| `finish` | a half migration, an unfinished contract step | both halves located |
| `move` | in the wrong place: layering, ownership, fan-in | the declared or dominant direction it breaks |
| `converge` | case-by-case patches approximating an invariant; shadow state; a contract failing open; guards that should fold into one exit | the invariant in one sentence |
| `rename` | a name that says something other than what it names, or nothing at all | the behaviour the new name states, checked on every caller |
| `reshape` | the shape itself — split, extract, inline | none of the above fits |
| `pin` | the shape is right but nothing stops it regressing | the rule form the repo already uses; for a removed guard, a `Pruned → <where the state now goes>` comment in the language's comment syntax |
| `drift` | code contradicting a rule the repo wrote down | the rule, quoted |

A defensive branch is classified by the engineer, never by rf: **legitimate no-op** (keep the
early return), **impossible** (delete; let it fail loudly), **possible but not worth a branch**
(fold into the one error exit), **irreversible loss** (keep). rf gives the evidence and a guess.

Never propose removing trust-boundary validation, data-loss error handling, security checks,
accessibility, or a guard every sibling call site has — removing one changes behaviour.

## Line format

```text
<tag> <axis> <what is wrong> → <target shape>. [path:line, …] (sites: ~n)
    cost: <which future change gets more expensive, for whom>   churn: <commits / 6 mo | new>
    scope: needed — <the part of the intent it blocks> | later        (Change scope only)
```

## Scope (Change only)

An in-flight change is not the place for every improvement its review turns up. Each finding
says whether this change needs it:

- **needed** — without it the change does not deliver its intent, or breaks a guarantee the
  change itself declares. Name that part of the intent; no name → it is `later`.
- **later** — it would make the code better, but this change does not depend on it. Default:
  a follow-up change, unless the engineer picks it by number.

Every rf finding makes some future change cheaper; that alone is `later`. Structural tags
(`reshape`, `move`, `merge` across modules) are usually `later`; a `delete` of code this
change just added, or a `finish` of a half-landed contract it introduced, is usually `needed`.

`sites` counts the `path:line` ranges a fix would touch; before a full census it is `~n`.
