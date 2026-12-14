# ADR-0002 The run-snapshot keeps only what clients replay, and large WS frames are deflated

Status: accepted · 2026-12-14

## Context
A client that connects to `/ws/session-stream` mid-run gets a `run-snapshot`: every event the run
has retained so far, in one frame. The hub kept one event per streamed token, so a long Claude run
reached 7,661 events / 3.5MB of JSON, sent uncompressed. On `/m` over a tunnel, opening a running
session stayed on "idle" for ~6s, and every wake-up reconnect (`useWebSocket` resume) paid it again.

## Decision
- `sessionRunHub` retains a delta only for its text: consecutive `text_delta`s of the same block
  and the same `parent_tool_use_id` are merged into one event (a copy, never the live frame), and
  thinking / tool-input / signature deltas are not retained. Live fan-out is unchanged.
- `wsServer` enables permessage-deflate for frames of 16KB and up, with no context takeover
  (`WS_PER_MESSAGE_DEFLATE` in `src/lib/wsCompression.ts`).

## Rejected
- ✗ A lightweight "is running" message ahead of the snapshot: a protocol change on both ends for
  a gap that shrinking the snapshot already closes.
- ✗ Subscribing to the live stream before the first history page on `/m`: `chatHistoryState`
  places a run by the turns loaded so far, so a snapshot that lands first would be positioned at
  turn 0. Not done until that ordering is covered by a test.

## Consequences
- \+ a captured 631KB snapshot replays from 291KB, ~50KB on the wire; text-heavy runs shrink most.
- − a client that later wants to replay thinking or tool-input deltas must first change retention.
- − frames ≥16KB on every `/ws/*` path cost a deflate on the server.

## Verified by
- `packages/feature/agent/src/server/sessionRunHub.retention.test.ts::merges consecutive text deltas and drops deltas no replay reads, live delivery unchanged`
- `packages/feature/agent/src/server/sessionRunHub.retention.test.ts::never merges across subagents or across a non-delta event`
- `src/lib/wsCompression.test.ts::deflates a large snapshot-shaped frame and leaves small frames as they are`

## Related
- [sessionRunHub.ts](../../../packages/feature/agent/src/server/sessionRunHub.ts) · [useWebSocket.ts](../../../packages/shared/ui/src/useWebSocket.ts)
