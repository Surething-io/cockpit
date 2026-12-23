# PDR-0007 The assistant is an ordinary session the user marks, reached from anywhere through a floating bubble

Status: accepted · 2026-12-22 (phone entry 2026-12-23)

## Problem
The user wants one agent that helps run Cockpit itself: what is going on, what needs them, take
them there. Through the CLI (PDR-0004: `overview`, `focus`, `show`, `ask`) any session can do that
already, but it lives in one project's tab: asking it something means leaving what is on screen.

## Decision
- The assistant is a mark on an ordinary session, of any project and engine. Its abilities come
  from what a session already has: a Bot, the `/cc` skill, the CLI.
- At most one session carries the mark; marking another moves it. Marked from the session's row,
  and unmarked there. Stored in `assistant.json`; every window hears of a change.
- A draggable bubble sits over every project while a session is marked; none is, no bubble. It
  shows whether the assistant runs, has an unseen reply, or waits on a card.
- Clicking it opens the session itself in a popup: same transcript, runs and queue. The session's
  own tab stays usable and both follow each other live. Pressing anywhere outside it folds it, a draft
  kept. "Go to its session" folds it too, so one conversation is not on screen twice.
- The popup is the single-session chat of the phone UI, with desktop keys (Enter sends). It has two
  sizes, the larger for tables and code; it stays next to the bubble and is never full screen — a long
  read belongs in the session's own tab.
- On the phone (`/m`) it is a row fixed above the session list, on both tabs: the row of any session, with the
  assistant's mark and the bubble's states for its status dot, and not repeated among the recent ones. A tap
  opens the session full screen like any other. Marking stays on the desktop.

## Rejected
- ✗ A built-in assistant Bot, and note commands as its memory: Bots and skills already cover both.
- ✗ A separate assistant chat with its own history: two conversations to keep in step.
- ✗ The project page in an iframe as the popup: three panels for one chat, and a second page
  writing the same project's tab list.
- ✗ The bubble on `/m`: it would cover the list and the composer, and its drag fights the page swipe. No entry
  at all, the first choice, left the user looking for an ordinary title in a list that pushes it down.

## Cost
- The popup has what the phone chat has: no image paste, no plan mode. The session's own tab does.

## Verified by
- `src/app/api/assistant/assistant.test.ts` — one mark, moved, removed, and what it waits on
- `packages/feature/workspace/src/client/assistantLayout.test.ts` — bubble and popup stay on screen
- `packages/feature/agent/src/client/mobile/MobileSessionList.test.tsx` — the phone row, its states, and none without a mark

## Revisit when
- More than one assistant is wanted, or the popup needs what only the desktop composer has.

## Related
- [PDR-0004](PDR-0004-cli-is-the-agent-surface.md)
