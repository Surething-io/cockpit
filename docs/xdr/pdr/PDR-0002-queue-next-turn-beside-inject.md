# PDR-0002 A message can wait for the next turn as well as join the current one, and a quick-instruction group runs as such a queue

Status: accepted · 2026-12-15

## Problem
While a run is live, a message sent from the composer is injected into the current turn (the
claude CLI folds it in at the next tool boundary). There was no way to say "after this turn,
then this, then that": a fixed sequence of steps — lint, then test, then write the commit
message — meant watching each turn finish and typing the next one by hand.

## Decision
- Both stay. Enter joins the current turn as before; Cmd/Ctrl+Enter, or the queue button shown
  while a run is live, queues the message for the next turn instead. On /m the button is the
  only way.
- A message sent with Enter that finds the turn already answered but not yet finished starts the
  next turn. When the finished turn does not free the session within 10 seconds, the message
  joins the end of this queue instead of being refused with an error (added 2026-12-26).
- Any number of messages can wait; they run first in, first out, one per finished turn. Each is
  dispatched with the engine and turn options (model, effort, plan mode, independent task) that
  were selected when it was queued.
- The queue lives on the server, per session, from the moment the person acts: a sequence
  started on an idle session goes out as one dispatch (the rest attached to the first turn as
  it starts), and nothing ever waits in the page — not even before a new session has an id.
  A sequence is taken or refused whole: when its first turn cannot start (no API key, session
  busy), every step of it, the first included, waits paused instead of being lost. A new chat
  that has no session id yet still shows its queue and can resume or edit it. It keeps draining
  with every window closed, and every window and device shows the same one. It is process
  memory — a server restart drops it, together with the run it was waiting on, and a window
  open across the restart shows it empty.
- It pauses instead of sending on, and keeps every message, when the turn was stopped, failed,
  or ended by presenting a plan — also when that turn ended before the queue request arrived —
  and when a queued message itself is refused. Stop pauses it whenever it is pressed, also in
  the moment between one queued turn ending and the next one starting. Resume or Clear is the person's call. Otherwise
  it goes on whenever the session is free again, whatever was holding it.
- Each message runs at most once: a retried request adds nothing, also after the session moved
  to a new id, and a message is handed back to the composer — text and images — only when the
  server definitely did not take it.
- A message means the same thing queued as sent now: a queued `/plan <task>` runs in plan
  mode; a `!command` (it runs in the project when sent) and the plan toggles cannot be queued
  and say so.
- A queued message stays editable, movable and removable until it is sent.
- A quick-instruction group is the combined command: its submenu has "Run all in order", which
  queues the group's instructions in order. A group whose name starts with `*` is pinned, by
  the same text rule as an instruction, and its chip in the pinned dock runs the whole group.
  On /m a tap still only fills: the first step goes into the box, the rest follow once it is
  sent.

## Rejected
- ✗ Turning Enter into "queue" while running: injecting into the live turn is still wanted, as
  the common case.
- ✗ A multi-step instruction spelled with `---` lines inside one instruction's text: no name to
  show, a single step cannot be sent on its own, and the editor already has groups with names
  and order.
- ✗ A combined command that references other instructions: instructions have no names or ids,
  only text, so a reference would break on the first edit.
- ✗ Keeping the queue in the browser: lost on reload or a closed tab, and the phone would not
  see what the desktop queued.

## Cost
- A server restart loses whatever was waiting.
- A run kept resident for background agents only settles when they finish, so the queue waits
  for them too.
- A `!command` cannot be queued or be part of a group that runs in order; it is sent on its
  own. Slash commands and skills are expanded by the server and queue normally.

## Verified by
- `packages/feature/agent/src/server/sessionQueue.test.ts`, one block per contract over its
  input space: every first-turn outcome × session id known or not; every outcome × the request
  arriving before or after the turn ended; every lease holder at Resume; random edit sequences
  (ids unique, nothing invented or lost, revision only grows); retries add nothing.
  Stop at every moment (live run, next turn starting, next turn started); every key a session
  ever had reaches its queue; a retry after the session moved, before or after the head was
  taken, to either key; a restarted server's view beats any older one; every malformed message.
- `packages/feature/agent/src/server/engines/orchestrator.test.ts`: follow-ups ride on the real
  dispatch of a new session and are paused or woken by the first turn's outcome; malformed
  follow-ups are refused before any run or lease; every way a first turn cannot start leaves
  the whole sequence held and paused.
- `packages/feature/agent/src/client/useSessionQueue.test.ts`: whatever order answers and pushes
  arrive in, under the session id or the key it started under, a window shows the newest queue.
- `packages/feature/agent/src/client/composerCommand.test.ts`: every composer command, queued,
  sends what it sends now or is refused.
- `packages/feature/agent/src/client/pinnedInstructions.test.ts`: `*` before a group name pins
  the group, with its steps in order; two pins merge exactly when they would send the same
  thing; desktop dock and /m show the same list.
- The composer, the queue bar, the dock and /m are checked by hand.

## Revisit when
- Queued messages need to survive a server restart.
- A step needs to depend on the previous step's outcome (stop the sequence when a test step
  reports failures, not only when the turn errors).

## Related
- Mid-run injection: `packages/feature/agent/src/client/midRunInput.ts`
