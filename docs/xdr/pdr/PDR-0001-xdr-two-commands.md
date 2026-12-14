# PDR-0001 /xdr has two commands, split by whether they act on the real world

Status: accepted · 2026-12-14

## Problem
The first `/xdr` had a subcommand per activity (set up, recover, spec, report, verify …). Most of
them only edit files in the repo, and every such edit already goes through the proposal table. The
one that differs in kind is running acceptance scenarios, which can place orders or send messages.

## Decision
- Two commands only: `/xdr [sources…]` records decisions; `/xdr verify <feature>` runs an
  acceptance matrix for real.
- Setting a repo up, recovering old decisions, drafting a spec and reporting staleness are rows
  `/xdr` proposes when it finds the need, not commands.
- Verifying never happens as a side effect of recording; its real-world rows are never
  pre-selected, and approval covers that run only.

## Rejected
- ✗ One subcommand per activity: more to learn, and the line that matters (does it touch the real
  world?) was hidden among lines that do not.

## Cost
- A user who wants only "set up" or only "report" runs `/xdr` and unticks the other rows.

## Verified by
- No automated test; checked by reading [the skill's §1](../../../skills/xdr/SKILL.md): the
  dispatcher has exactly two branches, and verify's REAL WORLD rows default to unchecked.

## Revisit when
- A third activity appears that acts on the real world but is not verifying a spec.

## Related
- [ADR-0001](../adr/ADR-0001-builtin-skill-scripts-copied-verbatim.md)
