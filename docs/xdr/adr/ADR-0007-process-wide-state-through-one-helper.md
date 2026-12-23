# ADR-0007 In-memory state shared between routes goes through one helper on globalThis

Status: accepted · 2026-12-23

## Context
`EFFECT.md` forbade every `globalThis` singleton and asked for a `Layer.scoped` instead. The server
is several module graphs, though: `server.mjs` with its WebSocket handlers, and the Next route
bundles (in dev, one per route). `AppRuntime` is a module-level constant, so each graph builds its
own, and a Layer's state exists once per graph. The open windows (reported by one route, addressed
by another), the news cursors and the `/ws/global-state` client set need one copy, so they sat on
`globalThis` against the written rule. The client set also lived in `shared-utils`, which
`MODULES.md` defines as pure functions and types, while it sends over sockets.

## Decision
- `processState(name, create)` in `effect-runtime/src/server/processState.ts` is the one way to
  share in-memory data across the graphs. It is for plain data that may be lost at a restart,
  needs no finalizer and is bounded by its writer. Anything that holds a connection, a process or
  a timer stays a `Layer.scoped`.
- The global-state broadcaster moves to `effect-runtime/src/server/globalStateBroadcast.ts`, where
  `EFFECT.md` puts adapters shared by several features.
- The windows, the news cursors and the client set use the helper. The older `globalThis` holders
  move when they are next changed.

## Rejected
- ✗ A scoped service for the windows and the cursors: it follows the old rule and breaks the
  feature, because each graph would have its own.
- ✗ Pinning `AppRuntime` itself to `globalThis`: a dev reload would keep running the old Layers.

## Verified by
- `packages/shared/effect-runtime/src/server/processState.test.ts` and
  `packages/feature/agent/src/server/overviewNews.test.ts`: two module graphs share the client set
  and the cursors.
- `constraints/one-global-state-broadcaster.test.ts`: nothing else sends to the client set.
- `constraints/api-routes-live-in-packages.test.ts` keeps the routes themselves in the packages.

## Related
- `EFFECT.md` §9
