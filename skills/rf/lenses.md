# rf lenses — five angles, each looking for one kind of problem

Each reviewer takes one angle (or all five when the scope is small). The angles do not
overlap: a finding belongs to the angle whose question it answers. Inside your angle, go
through every lens — a lens skipped is a class of problem nobody looked for. Sources and
their blind spots are in `sources.md`.

## A — Knowledge in more than one place

The question: **is the same knowledge written down twice or more?** Knowledge, not text:
different-looking code can be one piece of knowledge (those copies drift — the costliest
kind), similar-looking code can be two (merging different rules makes things worse). Say
which you believe and why; the engineer decides.

| Lens | Look for | Best source |
|---|---|---|
| Same helper | two functions doing one job under different names | cg `clones` (same shape, any names); skeleton: same parameter and return types; grep the data names they touch |
| Same constant / rule | identical literal sets, lists, thresholds, header names, status sets | skeleton (declaration lines carry the literals); grep the literal values |
| Same intent, different implementation | one question answered several ways — e.g. three ways to pick "the current" item of a collection, two ways to fetch the authoritative record — often in one file | read function bodies of siblings in the same file or service; cg `search` on the job's words |
| Same decision per channel | a business rule re-implemented per provider / entry point (webhook vs request handler, provider A vs provider B) | grep the side effects they share (state resets, upserts, emitted events); cg `coedit` between them |
| Same mechanism twice | two retry / dedup / lock / cache / idempotency schemes for one job | grep the primitives (`claim`, `lock`, `lease`, `idempotency`) |
| Same boundary modelled twice | two test fakes / doubles of one external system | grep fake / stub / mock classes and fixtures in tests |

## B — Code that should not be there

The question: **what can go?**

| Lens | Look for | Best source |
|---|---|---|
| Dead code | public names (exports, public functions / classes) with no production caller; forwarding wrappers; computed-and-unused values | cg `callers` empty = candidate only; confirm with grep for every spelling and the string form |
| Dead feature | a flag that is a constant, a feature whose entry point lost its last caller | grep the flag; `git log -S` on the removed call |
| Obsoleted | code a newer change supersedes but leaves in place; options nobody passes anymore | the change's diff vs the old callers |
| Half migration | old and new way both alive; `legacy` / `v2` / `compat`; a rename that missed places | grep both names; cg `callers` on each |
| Stale words | comments and docs describing behaviour the code no longer has — including docs, help text and guides that describe interfaces, counts or files that no longer match | read comments next to changed logic; grep docs for the old behaviour; compare any list a doc gives (endpoints, commands, options) with the code |
| Subsumed tests | example tests an invariant / property test already covers (needs mutation evidence) | read the invariant test's header and the example tests' cases |
| Unregistered leftovers | TODO / FIXME / HACK with no trigger, commented-out code | grep |
| Defensive branch | a guard, early return, quiet default or default-returning error handler for a state nobody decided about | the evidence ladder below, per guard; shapes per language in `sources.md` |

**Defensive branches.** AI adds a guard for every state it can imagine; which states deserve
one is the engineer's decision, not a rule. Report each guard with its evidence, strongest
first, and never on weak evidence alone:
- **strong** — the state cannot occur: the value's type excludes it, or every producer never
  emits it (cite the writer / caller `file:line`); an earlier check on the path already ruled
  it out; sibling code tests the same state differently (truthiness vs a null check vs an
  empty-string check — the state's meaning was never decided).
- **medium** — the guard turns a failure into "nothing happened": it returns the same null /
  empty / false / default as the legitimate empty case, unlogged, so the caller cannot tell.
- **weak (leads only)** — no test reaches it; added in a fix / review-round commit with no repro;
  a comment defends it ("should never", "just in case").

First ask whether the type can be trusted (`sources.md`, "Per language"); an untrusted type
proves nothing. Strong and medium
together (an impossible state answered with a quiet default) ranks first: it hides a bug.

## C — Decisions in the wrong place

The question: **is each decision where it is cheapest to verify and owned by the right layer?**

| Lens | Look for | Best source |
|---|---|---|
| Decision in ④ | business rules (pricing, routing, state transitions, permissions) inside async / concurrent steps (await, callbacks, threads and condition variables, goroutines, futures) + branches in an entry point; blocking calls inside async handlers | cg `maps` "most complex functions" (or `edges` `complexity`) to find them, then read; count suspension points by hand |
| Backflow / wrong layer | an inner layer importing an outer one (by the repo's declared layering); I/O in code meant to be pure; business branches in persistence | cg `maps` Dependencies; cg `callers` across directories |
| Misplaced by fan-in | a generic helper living in a feature-specific file, imported from many places | cg `callers` count and the callers' directories vs the file's role |
| Shadow state | a local copy written from a snapshot while the source changes; an outcome inferred instead of read back; a decision from a lagging copy | trace who writes the copy and where the authoritative read is |
| Patch accretion | one function growing a special case per incident | `git log --format=%s -L :<fn>:<file>`; repeated "live re-read" / "repair" branches |

## D — Boundaries and contracts

The question: **does a change here force changes elsewhere, or break someone who isn't changing?**

| Lens | Look for | Best source |
|---|---|---|
| Hidden coupling | files that change together with no import between them | cg `coedit`; git co-change |
| Internals imports / cycles | another module's internals imported; dependency cycles | cg `maps` Dependencies (cycles, outside importers) and Public API (`private` names imported from outside); cg `affected` |
| Contract change | public API / cross-process type / event payload / persisted value changed in place; a new value — or an old value with a new meaning — that a consumer deployed apart treats as success | each consumer as deployed (HEAD) **and** as changed: does its default branch fail open on a value it doesn't know? |
| Written-rule drift | code contradicting the repo's own rules (layering, constants, file size, test naming) | the rule files; grep the rule's subject |

## E — Hard to read

The question: **can an ordinary maintainer who did not write this read it and know what it
does — without running it or reconstructing the author's head?** Code exists to be read by a
human engineer; find every place that makes reading harder. Taste is not a finding: each one
names the misreading it causes and the change that misreading would break.

Every finding here needs the evidence the Legibility axis requires (`axes.md`, "Legibility"),
claim by claim. A comment or doc that contradicts the code belongs to B ("Stale words"), and B
reports it — not E; E covers names, implicit rules, missing reasons, indirection and misleading
shape.

| Lens | Look for | Best source |
|---|---|---|
| Names that lie | a name promising something else than the body does (`get…` that writes, `isValid` that also normalises, `utils` / `data` / `manager` / `handle` that say nothing); one concept under several names, several concepts under one | read the body against the name; grep the generic names; cg `search` on the concept's words |
| Mixed levels | one function mixing policy and plumbing, or several unrelated jobs in sequence; a function too long or too nested to hold at once | cg `edges` complexity and length to locate, then read |
| Implicit rules | correctness that depends on call order, a boolean / mode flag switching behaviour, an unnamed magic literal, a mutable argument the caller must not reuse | read the callers; grep the literal |
| Missing why | a non-obvious branch, constant or workaround with no stated reason (the *what* is readable, the *why* is not) | read; `git log -L` for the commit that explains it |
| Hidden work | layers of indirection — factories, registries, re-exports, event hops — before the code that does the work, without a second implementation that needs them | cg `callees` down from the entry; count hops to the real work |
| Misleading shape | a file or module whose name, location or exports suggest one job while it does another | the file against its directory's declared role |
