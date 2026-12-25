# ADR-0009 New UI is built from the tokens and one set of base controls, and a test stops new hand-written values

Status: accepted · 2026-12-25

## Context
The colour tokens were complete, but nothing made anyone use them. There was no shared button or
field: 700 `<button>` tags, and 39 solid brand buttons in 21 different sizes. Some 260 font sizes
were typed by hand, and a few colour classes named steps that do not exist and painted nothing.

## Decision
- `@cockpit/shared-ui` holds the base controls: button, field, card, dialog, empty state, error.
- Font sizes get names by purpose, next to the colours in `globals.css`.
- A check counts hand-written colours, font sizes and radii per file. Recorded ones may stay; more
  than recorded fails the tests.
- `/ui-lab` shows the real controls and prototypes. It is a `page.dev.tsx`, which only the dev
  server treats as a route.
- `docs/UI.md` is the index. It replaces `docs/COLOR_SYSTEM.md`.

## Rejected
- ✗ Replacing all existing buttons and dialogs at once: hundreds of visual changes nobody could
  review. They change when their screen does.
- ✗ Adding a component library: the look, the phone dismissal and the per-panel portals are ours
  already, and six controls do not need one.
- ✗ Removing Tailwind's default palette now: old screens would lose colours.

## Consequences
- Old and new controls stand side by side for a while, most visibly brand buttons in the dark theme.
- Within one file, removing a recorded value and writing the same one elsewhere goes unnoticed.

## Verified by
- `constraints/ui-values-come-from-tokens.test.ts`
- `packages/shared/ui/src/baseControls.integration.test.ts`
