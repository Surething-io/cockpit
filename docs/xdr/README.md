# Decisions

Product decisions are PDRs, architecture decisions ADRs; see each file for its status. A decision
lands in the same commit as the code that carries it; dates are UTC. Copy `pdr/_template.md` or
`adr/_template.md` for a new one; `node docs/xdr/check.mjs` checks the records, this index and their links.

| PDR | Title | Status |
|---|---|---|
| [PDR-0001](pdr/PDR-0001-xdr-two-commands.md) | /xdr has two commands, split by whether they act on the real world | accepted 2026-12-14 |
| [PDR-0002](pdr/PDR-0002-queue-next-turn-beside-inject.md) | A message can wait for the next turn as well as join the current one, and a quick-instruction group runs as such a queue | accepted 2026-12-15 |

| ADR | Title | Status |
|---|---|---|
| [ADR-0001](adr/ADR-0001-builtin-skill-scripts-copied-verbatim.md) | Builtin skills ship script files copied byte for byte | accepted 2026-12-14 |
| [ADR-0002](adr/ADR-0002-run-snapshot-keeps-only-replayed-events.md) | The run-snapshot keeps only what clients replay, and large WS frames are deflated | accepted 2026-12-14 |
