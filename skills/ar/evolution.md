# ar evolution — contract versioning (never break in place)

First recognise a contract: **can the old side coexist with the new code?** Yes → it is one.
Four kinds, rising danger:

1. Signatures / types inside one deployable → **not a contract**: caller and callee ship together;
   prove all updated and change in place. Forcing expand / contract here freezes refactoring.
2. Public API / cross-process shared types / a published CLI → contract (sides deploy apart).
3. Event / queue payloads, telemetry events → contract (in-flight messages and existing
   dashboards are consumers you don't control).
4. **DB schema / persisted state / enums / derived ids → most toxic** (old rows can never be
   redeployed).

## Judge

- Adding an optional field / enum member is safe only if every old consumer **fails closed** on an
  unknown value — read each consumer's default branch.
- Removing / renaming a field or enum value, `DROP COLUMN`, `ALTER TYPE`, adding `NOT NULL`,
  changing a default, **giving an existing value or metric a new meaning**: a break for kinds
  2–4 → two phases (expand now, contract later). Events: a new versioned name alongside.
- A value derived once and persisted (hash-derived ids, composite keys) is frozen at first
  release — is that said in the code, with how it would evolve?
- Rollout order and compatibility branches: is the required deploy order, and when a fallback
  may go, written where the next maintainer will find it?
- Is there a version or capability signal consumers can check, or must they guess?

## Look — find the real consumers

| Question | cg (reviewer.md "Sources") | git / grep fallback |
|---|---|---|
| Which surfaces are in scope | — | `git diff --name-only <base>... \| rg '<contract paths>'`; audit: list them from reviewer.md "Instantiate" |
| Who consumes a file / symbol | `affected` on the contract file (importers in another deployable make it a contract, whatever its directory); `callers` / `impact` per exported symbol | `rg` the import path |
| Who shares only a string | `search … includeLiterals=true` on enum values, event names, routes, config keys | `rg -F '<value>'` across all file types |
| What was broken in place | — | `git diff <base>... \| rg '^-' \| rg 'DROP COLUMN\|ALTER .*TYPE\|^-.*export (type\|interface\|enum)\|^-\s*\w+\s*='`; audit: `git log -S'<name>'` on surfaces |

Then grep what cg cannot parse (SQL, YAML, dashboards, scripts, other repos named in docs) and
list what stays unchecked. **Implicit contracts** are the hardest: a type thought internal is
imported by another deployable and silently became one. Never conclude "nobody uses it".
