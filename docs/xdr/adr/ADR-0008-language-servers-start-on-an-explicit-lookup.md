# ADR-0008 A language server starts on an explicit lookup, never on opening or hovering

Status: accepted · 2026-12-23

## Context
Selecting a TypeScript or Python file pre-started a language server for its project, and hovering
did the same. `tsserver` holds the whole project in memory: about 6 GB each for two large monorepos,
plus some 20 seconds of one to two cores while loading. Up to five could run at once. Most of
the time the user was only reading, and no type information was ever asked for.

## Decision
- Only go to definition and find references start a server. The warmup route is gone.
- Hover never starts one. Until a server has answered its first lookup, `/api/lsp/hover` returns
  the bare identifier, found with tree-sitter, so the card still offers find references, search
  and explain.
- Lookups wait up to 60 seconds, because the first one includes the project load, and the UI says
  so after 600 ms.
- At most two servers run at once.

## Rejected
- ✗ Answering definitions and references from the tree-sitter index: it records calls, not every
  use of a variable, type or property, so its answers would be incomplete without saying so.
- ✗ Dropping language servers: nothing else gives type-accurate jumps.

## Consequences
- The first lookup in a large project is slow (17 seconds measured), and again after five idle
  minutes or after two other projects have taken the slots.
- Types appear on hover only after the first lookup.

## Verified by
- `packages/feature/explorer/src/server/lsp/onDemandStart.test.ts`
