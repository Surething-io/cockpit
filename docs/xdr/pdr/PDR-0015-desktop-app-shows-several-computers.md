# PDR-0015 The desktop app shows the Cockpit of several computers, and this one is optional

Status: accepted · 2026-12-31

## Problem
People who run Cockpit on more than one computer keep a browser tab or a PWA per computer, which look alike and say nothing about each other. The desktop app was no help: it only opened the Cockpit on its own computer, and could not be used without one.

## Decision
- One window has a rail of computers on the left, and shows the page each computer serves, unchanged. The rail starts folded: it takes no room, a small handle marks the left edge, and it floats over the page while the pointer is there. It can be kept open beside the page. It is there from the first computer on. Without any computer there is a start page instead.
- This computer is an entry like any other. It is added on first start when Cockpit is installed here, can be removed and added back, and removing it stops and uninstalls nothing.
- Another computer is added with its open link (Settings → Remote access). The app signs in with the token and does not save it. Each computer has its own browser session.
- Any other web app can be added the same way, by its address; nothing in the interface says so. It is only shown: it is never told about the other computers, cannot ask for access to them, and does not get the microphone, the camera or the clipboard. It may leave its address, as signing in often does. It has no news, and is asked for a sign of life only while it is away.
- The rail shows which computers are offline, need a new link, have sessions to look at (a number) or at work (a ring running around its square). There is no list of those sessions across computers: the page of the computer has one.
- Without Cockpit on this computer the app cannot update itself; it points to the download page.

## Rejected
- A folded rail of icons, like the project sidebar: with that sidebar beside it, two narrow columns took too much of the window.
- One merged interface for all computers: every project, path and session would need to name its computer, and servers of different versions would have to agree.
- Only separate windows: the switching problem moves from tabs to windows.
- A button to move one computer into a window of its own: built, then removed as not needed. File → New Window still opens another window of the computer in front.
- A required local Cockpit: a laptop used only to reach a workstation would have to install Node and a server it does not use.
- One shared browser session: cookies ignore the port, so two tunnels on localhost would sign each other out.

## Cost
Every opened computer is a full page in memory. The app polls each computer every 20 seconds. A changed token needs a new link by hand. Linux has no desktop app, so nothing changes there.

## Verified by
- `desktop/src/machines.test.mjs`: links, saved list, order, badge count and reachability.
- By hand in Electron against stub servers: add, sign in, switch without reload, offline and back, changed token, empty list. There is no automated window test.

## Revisit when
People ask for notifications that open the right computer, or for finding computers on Tailscale without a link.

## Related
- [PDR-0009](PDR-0009-open-a-local-port-from-its-link.md)
