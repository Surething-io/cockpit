# ADR-0003 Antigravity fork, turn deletion and independent turns rebuild agy's own conversation store

Status: accepted · 2026-12-19 (amended 2026-12-19: journaled edits, output relinking, exact schema, recorded subagent links)

## Context
Cockpit's Antigravity transcript is for display; the model context is agy's own conversation
store, `~/.gemini/antigravity-cli/conversations/<id>.db`, which `session/resume` reads. Editing
only the display transcript would leave the two disagreeing about what was said. ACP has no
fork, truncate or "run without history" request. The store is SQLite with protobuf blobs and no
published schema; its layout was worked out on agy 1.6.1:
- `steps` (step_type 14 = user input, 15 = model response); each step's `metadata` field 20
  holds its own step index (20.2), generation index (20.3), trajectory id and conversation id;
  field 40 points at the step that triggered it.
- `gen_metadata`: one row per model response; `executor_metadata`: one row per executor run,
  field 2 = responses in the run, field 3 = the run's last step. A run starts at a user input,
  or at a system wake-up (background command, subagent reply) that belongs to the turn before.

## Decision
- Every edit rebuilds the store from whole executor runs: snapshot the live WAL database with
  `VACUUM INTO`, keep the chosen turns, renumber steps / generations / runs, rewrite exactly the
  index fields and ids listed above, copy every other byte verbatim, then atomically rename it
  into place (mode 0600, stale `-wal` / `-shm` removed first).
- Fork writes a new conversation id; delete rewrites the session in place; display turns must
  match native turns one-to-one, else the edit is refused.
- An independent turn runs in a fresh native conversation and is appended to the main store
  afterwards, so later turns see it. A marker beside the display transcript records the branch
  (and, just before installing, the merged run count), so a crash is recovered before the next
  resume and never merges twice. The branch's store and index row are removed.
- The two stores (native, display) change as one journaled transaction: a journal beside the
  display transcript holds the target id, its expected run count and the new display text,
  written before the native store is replaced. `settleAgySession` — the first step of every
  run and every edit — finishes an installed edit (run count matches) or drops one that never
  installed, then merges an interrupted independent turn. If settling fails, the run or edit
  is refused instead of resuming on a history the display does not show. Context usage lines
  are dropped from an edited transcript; the next turn measures again.
- Command outputs (`brain/<id>/.system_generated/steps/<step idx>/`, linked from the step by a
  `file://` URL) are named by step index, so a renumbered step would share its directory with
  whatever step agy later writes at the old index. Every written store relinks each output into
  the target's own brain under an equal-length name agy never writes (first character a letter,
  preferably `36` → `d6`) and copies the directory there before installing — for delete, fork
  and merge alike, so a fork no longer depends on its source's brain. Each source directory gets
  its own name: one already taken in the same rewrite or present on disk for another output is
  skipped, so a main turn and a merged independent turn with the same step index stay apart.
- The schema is an exact whitelist: the seven known tables with exactly their known columns.
  Anything else — an extra or missing table or column, an unfinished run, user input inside a
  run, battle mode, parent references, unknown numbering — is refused rather than guessed at.
- Subagent drill-in reads agy's readable step log (`brain/<id>/…/transcript_full.jsonl`). When a
  turn ends, its Task calls are matched to the children agy's conversation index shows for the
  native conversation that ran it (by the delegated prompt, in order) and the result is written
  into the display transcript as an `agy_subagents` line. Drill-in follows that record, which
  moves with its turn through fork, delete and independent merge; sessions from before it fall
  back to matching at read time, and an unmatched call shows nothing rather than a guess.

## Rejected
- ✗ Replaying the kept turns as text into a new conversation: loses tool calls and results,
  and the model sees a summary instead of what happened.
- ✗ Gaps instead of renumbering: agy's own numbering assumptions are unknown; contiguous
  indices are what agy itself writes.
- ✗ Refusing fork / delete / independent turns for Antigravity: verified feasible, and every
  other engine offers them.

## Consequences
- Tied to agy 1.6.x's store layout; a changed layout makes edits refuse, not corrupt.
- Every edit copies the kept command outputs once more (disk, not tokens); the originals stay.
- A layout change agy makes without changing tables or columns (new step types, new protobuf
  fields) is still copied verbatim; only the fields listed above are interpreted.
- Task calls recorded before the `agy_subagents` line existed are only found while the session's
  own id is still their parent, so a fork of such a session cannot drill into them.

## Verified by
- `packages/feature/agent/src/effect/agyNativeSessionLive.test.ts`: delete with a wake-up run,
  prefix and single-turn forks, refusal on mismatch, unfinished runs and any schema change,
  independent merge exactly once (including a crash after install), both crash points of an
  edit, and — for every scope × target turn — outputs that still resolve after agy rewrites
  every step index — on stores built in agy's layout.
- `packages/feature/agent/src/effect/agySubagentTranscript.test.ts`: prompt matching in order,
  nested drill-in, refusal outside the session tree, no guess for an unmatched call, links
  recorded once and followed from a session agy's index does not know.
- Run once against real agy 1.6.1: after deleting, forking and an independent turn, the model
  recalled exactly the kept turns; after deleting a middle turn, the model read a later turn's
  command output through its relinked file; a subagent call's link was recorded at turn end
  and drill-in showed the child's conversation.

## Related
- [PDR-0003](../pdr/PDR-0003-gemini-through-antigravity-cli.md)
- [agyNativeSessionLive.ts](../../../packages/feature/agent/src/effect/agyNativeSessionLive.ts) · [agySubagentTranscript.ts](../../../packages/feature/agent/src/effect/agySubagentTranscript.ts)
