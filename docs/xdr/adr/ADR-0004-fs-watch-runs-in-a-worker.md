# ADR-0004 Every fs.watch runs in one worker thread, shared per path and closed lazily

Status: accepted · 2026-12-19

## Context
On macOS a directory watch is an FSEvents stream, and creating or closing one is a synchronous
native call with a heavy-tailed latency: usually under a millisecond, sometimes seconds (96 project
watchers took 11–21s to close in one measurement, 26ms in another). The sidebar opens a
`/ws/watch` per project (a recursive watch on the project and on its `.git/refs`), every frame
opens a `/ws/global-state` that watched `~/.cockpit` on its own, and a reload closes all of them.
One slow close stalled every request on the server: with 59 projects, `/api/projects` waited
1.9–2.3s and the workspace stayed on its "Loading…" screen.

## Decision
- `src/lib/watchHost.ts` is the only server code that calls `fs.watch`. The watchers live in one
  worker thread (inline CommonJS, `eval: true`); the main thread holds handles and gets batched
  events by message. A missing path is reported through the handle's `error` listeners, not thrown.
- Handles on the same (path, recursive) share one native watcher, which outlives its last handle
  by 30s, so a reload's release-and-resubscribe of the same paths reuses watchers instead of
  queueing hundreds of slow closes in the worker. `shared: false` opts out (per-file git watchers
  that must be re-created to bind a new inode).
- Every `/ws/global-state` socket shares one watch of the state directory.

## Rejected
- ✗ Only narrowing the sidebar to `.git/HEAD` watches: removes most watchers but leaves every
  remaining close on the main thread, including the per-iframe ones that grow with visited projects.
- ✗ Only delaying closes on the main thread: the stall still happens, just 30s later.
- ✗ A worker without sharing/linger (first cut, 1.1.19): the main thread stayed responsive, but
  new subscriptions waited 16–40s behind the reload's closes, so file and branch updates stopped.

## Consequences
- \+ reloads measured 64–160ms to the workspace and ≤23ms server latency (was up to 2.5s / 2.1s).
- − events cross a thread: ~10ms batching, and startup errors arrive asynchronously.
- − about 30s after every handle leaves (window closed, many projects removed) the lingering
  watchers close together; a brand-new path subscribed in that window can wait a few seconds.
- − process exit still closes every watcher one by one: libuv rebuilds the thread's single FSEvents
  stream on each close, so exiting with 103 watchers took 10–15s (53ms with none) and
  `cockpit restart` waited for it. Neither fewer roots (51) nor 8 threads brought it to a few seconds.
- 2026-12-23: the sidebar no longer opens a `/ws/watch` per project. It did so only to show the git
  branch in a tooltip, which now shows the path. The top bar's branch
  name pauses its socket while the project is hidden and reloads when it reopens, as the file browser
  already did. So the UI watches only the project on screen; a queried code index keeps its own watch.

## Verified by
- `constraints/fs-watch-only-in-watch-host.test.ts::no server source outside src/lib/watchHost.ts calls fs.watch`
- `src/lib/watchHost.test.ts::re-subscribing a just-closed path reuses the native watcher (no worker round trip)`
- `src/lib/watchHost.test.ts::shares one native watcher between handles on the same path`
- `src/lib/watchHost.test.ts::re-registers live watchers after the worker dies`

## Related
- [watchHost.ts](../../../src/lib/watchHost.ts) · [fileWatcher.ts](../../../src/lib/fileWatcher.ts) · [globalStateHandler.ts](../../../src/lib/effect/globalStateHandler.ts)
