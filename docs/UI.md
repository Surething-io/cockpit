# UI rules and component index

Read this before changing any interface. Only what holds today is listed; history is in git.

**Where the style comes from:** the app as it already was: white or near-black ground, teal brand
colour, 8px base radius, 14px root size. The numbers were counted in the code on 2026-12-25, not
measured on rendered pages.

- Tokens: `src/app/globals.css` (light, dark, `@theme inline`). The reasoning behind surfaces,
  fills, lines and shadows is in the comments there.
- See everything: the component overview at `/ui-lab` on the dev server, also linked from Settings →
  About there. A new shared component gets a cell in `uiLab/Overview.tsx`. It does not exist in a production build.
  "Phone width" there frames it at 390px. On a real phone the address leads to `/m`, unless the
  desktop version was chosen there first.
- Check: `node scripts/check-ui-values.mjs`, also run by the tests.

## Components

All from `@cockpit/shared-ui` (`packages/shared/ui/src/`), for the desktop UI and `/m` alike.

| Component | Use it for | File | Confirmed |
|---|---|---|---|
| `Button` | Any push button. `primary` once per view, `secondary`, `text`, `danger`; `sm` `md` `lg` | `Button.tsx` | 2026-12-25 |
| `TextField`, `TextArea` | Text input with label, hint and error. `FIELD_CLASS` gives a menu trigger the same look | `TextField.tsx` | 2026-12-25 |
| `Card`, `CardButton` | A bordered group; a card that is one button or one choice | `Card.tsx` | 2026-12-25 |
| `Dialog` | A form or short detail | `Dialog.tsx` | 2026-12-25 |
| `EmptyState` | Nothing to show, and that is not an error | `StateNotice.tsx` | 2026-12-25 |
| `ErrorNotice` | Something failed, with a retry | `StateNotice.tsx` | 2026-12-25 |
| `confirm()` | A yes/no question | `Toast.tsx` | 2026-12-25 |
| `toast()` | A short result. Pass a longer `duration` for text that takes reading | `Toast.tsx` | 2026-12-25 |
| `MODAL_SHELL_CLASS` and variants | Full-height boards: session lists, skills, scheduled tasks | `modalShell.ts` | in use before |
| `ImageOverlay`, `ZoomableImage` | A full-screen image: pinch or wheel to zoom, one finger or a mouse drag to pan. On a phone a swipe in from either edge closes it, a tap beside it does not | `ZoomableImage.tsx` | not yet |
| `Tooltip` | An extra explanation that is also available elsewhere | `Tooltip.tsx` | in use before |
| `MenuSelect` | One value out of a fixed list; `searchable` for a long one. Agent feature only so far | `packages/feature/agent/src/client/MenuSelect.tsx` | in use before |

Older screens still have their own buttons and overlays. Replace them when a change touches that
screen, not in bulk.

## Which control

| Situation | Use | Not |
|---|---|---|
| Pick one value from a list | `MenuSelect` | a native `<select>` in new code |
| Discard, delete, anything that cannot be undone | `confirm()` with `danger`, the consequence in the message and the action on the button | `window.confirm`, a toast |
| An action that can be undone | do it, then offer undo | a question beforehand |
| Report a result | `toast()` | `window.alert` |
| Load failed | `ErrorNotice` | `EmptyState` |
| Go to another page | a link, even if it looks like a button | a button that navigates |
| Keyboard, permissions, file picker, share sheet | the browser's own | an imitation |

## Tokens

| Purpose | Class |
|---|---|
| Ground, panel, floating menu | `bg-background`, `bg-card`, `bg-popover` |
| Quiet fill, selected region, toolbar | `bg-muted`, `bg-accent`, `bg-secondary` |
| Hover, pressed | `bg-hover`, `bg-active` |
| Text: main, secondary, faint | `text-foreground`, `text-muted-foreground`, `text-foreground-subtle` |
| Brand fill and the text on it | `bg-brand text-on-brand` |
| Brand text; text on a brand tint | `text-brand`; `text-brand-foreground` |
| Divider, control border | `border-border`, `border-input` |
| Good, bad, warning text | `text-green-11`, `text-red-11`, `text-amber-11` |
| Shadow: raised, menu, dialog | `shadow-lv1`, `shadow-lv2`, `shadow-lv3` |

| Size | Class | Same as | For |
|---|---|---|---|
| 10px | `text-micro` | | badges, counters |
| 10.5px | `text-caption` | `text-xs` | labels, hints, dense rows |
| 12.25px | `text-body` | `text-sm` | body text, fields |
| 14px | `text-title` | `text-base` | dialog and section titles |
| 15.75px | `text-heading` | `text-lg` | page title |

These are the desktop sizes, on a 14px root. `/m` has a 16px root (`data-mobile-app` in
`globals.css`), so there the steps are 11.4, 12, 14, 16 and 18px. A size written in px does not
follow. In a component shared with the desktop, `phone:` applies on `/m` only. A field on `/m` is at least `text-title`, or iOS zooms the page when it gets the focus.

- Only steps defined in `globals.css` exist: `red-9`, `red-10` and `red-11`, but no `red-3`. For a
  tint use an opacity, `bg-red-9/10`.
- A value that must be written out carries `ui-check-ignore: <reason>` on its line. After removing
  old values run `node scripts/check-ui-values.mjs --update`; never use it to let new ones in.
- Layers: panel content up to 40, `Dialog` 50, menus 60, toast 100. `confirm()` is a native modal
  and above everything.

## Behaviour

- Running action: `pending`, not `disabled`, so the keyboard focus stays on the button.
- Every way to close a `Dialog` goes through the same guard. Cancel uses the `requestClose` given to
  `footer`. Unsaved input: pass `canClose`.
- After a failed validation call `focusFirstInvalid(form)`. Submit through a `<form>`; a field that
  handles keys itself asks `isImeKey` first.
- Hover is only a hint. What hover reveals needs a `touch:` rule.
- Selected and invalid are never shown by colour alone.
- Errors say what happened and what to do, and that typed input is kept. Buttons name the action:
  "Delete branch", not "OK".

| Nothing to show because | Say | Offer |
|---|---|---|
| First use | what will appear here | create the first one |
| Search found nothing | the words searched for | clear the search |
| Filtered out | that a filter is on | clear the filters |
| No access | what, and who can grant it | a button only if access can be requested |

## Prototypes

Add a component under `packages/feature/workspace/src/client/uiLab/prototypes/` and list it in
`index.ts` there. Build it from the real components with made-up data and no requests, draw only
what is new or changed, and mark that with `NewMark`. `NewBranchPrototype` is the example.

## Known and left as they are

- White on the red fill is 3.92:1 in both themes; text should reach 4.5:1.
- Field borders are 1.45:1 (light) and 1.90:1 (dark) against a card; control borders should reach 3:1.
- Older brand buttons use `text-white`, 2.45:1 in the dark theme. New ones use `text-on-brand`, so
  the dark theme shows both until the old ones are replaced.
- There is no common order of overlays: 54 files handle Escape on their own. A `Dialog` therefore
  answers Escape before `FileContextMenu` or a `useEscToClose` overlay opened from inside it, and an
  overlay below that captures the key on the document gets it too. Two panels with a `Dialog` each:
  only the one opened last has working Escape and Tab. No screen does either yet; the first that
  needs to brings one shared stack per panel (a registry the overlays join), not a special case.
- Pressing Back several times on a phone: some browsers skip history entries that were added
  without a tap in between, and can then leave the page past an open `Dialog`.
- `website/` has its own tokens and is not covered by the check.
