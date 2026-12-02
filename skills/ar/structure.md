# ar structure — four quadrants (decisions cheap to verify)

Place every piece of code in scope on two axes; verification cost explodes along the diagonal:

|  | static (verify by reading) | dynamic (verify by modelling) |
|---|---|---|
| **pure** | ① value transform | ② reducer: (state, event) → state |
| **effectful** | ③ single I/O (shell) | ④ orchestration / concurrency / retry (★ bugs live here) |

Three decidable violations:
- **Decision stuck in ④** — a rule that should be pure (routing, billing, state transition,
  permission, policy, "who delivers this") written between suspension points (`await`,
  callbacks, threads, futures) with branches → extract a pure core.
- **Backflow** — the pure core does I/O or imports persistence / clients; persistence carries
  business branches; orchestration *computes* what belongs in the core.
- **④ growth** — change mode: does it add more "suspension point + branch" than it removes?
  Audit: how much decision logic lives in ④ that could be pure?

## Look

| Question | cg (reviewer.md "Sources") | git / grep fallback |
|---|---|---|
| Where ④ lives | `maps` Hotspots most complex functions, `edges` `complexity` — then count suspension points by reading. Complexity is the current tree only; growth is judged against `git show <base>:<file>` | `rg -n 'await\|then\(\|setTimeout'` in scope |
| Backflow | `maps` Dependencies: pure layers importing others or writing | `rg '^\+.*(await\|import.*(repository\|client\|db))'` in `<core glob>`; `rg '^\+\s*(if\|switch\|case)\b'` in `<persistence glob>` |
| Decision spread over ④ | `maps` Hotspots: a state with several writers; Entry points: handlers and their direct calls | trace writers to entries with `callers` and by reading |
| Patch accretion | — | `git log --format=%s -L :<fn>:<file>`: one special case per incident |

Other signs of a decision spread across ④: the same decision re-derived in several async steps;
a record written to remember an outcome another step infers.

A stateful object touched by concurrency, retries or several processes should become a reducer
(② is statically verifiable, ④ is not); one that isn't needs no ceremony.

## Disciplines

Trivial CRUD and pure coordinators (sagas, gateways) genuinely live in ④ — say so and ask for
adversarial-order tests (reorder / retry / concurrent) as the guard instead of forcing a pure
core. Quadrants are judged *inside* a module; module lines are the boundary reviewer's.
