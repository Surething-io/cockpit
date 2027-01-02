# PDR-0007 The assistant is an ordinary session the user marks, reached from anywhere through a floating bubble

Status: accepted · 2026-12-22 (phone entry 2026-12-23, a bubble there too 2027-01-02)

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
- On the phone (`/m`) it is the same bubble, on the list and in every chat, its own too. It is as wide as
  the blank strip right of a reply (36 of 40px). Pressed and dragged it follows the finger; let go, it
  settles in that strip, beside the jump buttons, so at rest it covers no reply.
- A tap on it always opens the session in a popup beside the bubble, above the page's composer, whatever
  page or session is open: the page stays in sight, and the bubble in its place. A tap on the bubble or
  beside the popup, or Back, folds it, a draft kept. No pointer from one to the other, as the bubble can
  be at any height, and the popup does not grow out of it: a transcript being scaled can flicker on a phone.
- There its session is also an ordinary row in the list. Marking stays on the desktop.

## Rejected
- ✗ A built-in assistant Bot, and note commands as its memory: Bots and skills already cover both.
- ✗ A separate assistant chat with its own history: two conversations to keep in step.
- ✗ The project page in an iframe as the popup: three panels for one chat, and a second page
  writing the same project's tab list.
- ✗ On `/m`, no entry at all, then a row fixed above the list: the first left the user looking for an
  ordinary title, the second was out of reach, and its question unseen, from inside a chat. The bubble had
  been turned down for covering the composer and fighting the page swipe; it can be moved, and a drag that
  starts on it is its own.
- ✗ On `/m`, the session over the whole page: it read as one more page, not as the assistant at hand anywhere.
- ✗ On `/m`, a button in the chat header instead: a fourth one there, and another shape than the desktop's.

## Cost
- On the phone's list there is no blank strip: the bubble lies over the right end of a row, until moved.
- Android's own Back gesture starts at the same edge: a fast sideways drag may go to the system.
- The popup has what the phone chat has: no image paste, no plan mode. The session's own tab does.

## Verified by
- `src/app/api/assistant/assistant.test.ts` — one mark, moved, removed, and what it waits on
- `packages/feature/workspace/src/client/assistantLayout.test.ts` — bubble and popup stay on screen
- `packages/feature/agent/src/client/mobile/mobileAssistant.integration.test.ts` — on the phone: the popup, Back, a tap beside it, drag against the page swipe, going to its session
- `packages/feature/agent/src/client/mobile/bubblePlace.test.ts` — the phone bubble stays on screen and off the jump buttons

## Revisit when
- More than one assistant is wanted, or the popup needs what only the desktop composer has.

## Related
- [PDR-0004](PDR-0004-cli-is-the-agent-surface.md)
