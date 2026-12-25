# PDR-0009 A localhost link tapped on another device offers to open that one port over Tailscale

Status: accepted · 2026-12-25

## Problem
Agents answer with links such as `http://localhost:5173/`. On a phone that names the phone, so the
page the agent just built cannot be seen there. Cockpit only rewrote links to its own pages.

## Decision
- In a chat opened from another device, an `http:` loopback link asks whether to open that port.
  After a yes, Tailscale Serve gives it its own HTTPS port on the tailnet, with the service's own
  port number when that is free, and the page is shown.
- The service is the one the link names: its address, port and exact path travel unchanged to the
  proxy. `localhost` and `127.0.0.1` count as two services.
- Each opened port sits behind the same request gate as Cockpit. The login is the cookie the browser
  already has, never part of an address. So ports open only from Cockpit at its Tailscale address.
- Cookies ignore ports, so a port is no boundary between pages. The proxy keeps Cockpit's credential
  from the service and its page, the service cannot change the login, and a page that restricts who
  may frame it lets in Cockpit's own origin and nothing more.
- On a phone the question and the page are one full-screen overlay, dismissed like every other: a
  drag from the left edge, Back or ✕. On a wide screen the page opens in a new window.
- Only a yes opens a port. It closes when someone closes it, when Tailscale DNS is turned off, or when
  Cockpit or Tailscale stops. Dismissing the overlay, even while the port is being opened, leaves it
  open: another device may be using it, and a lost connection could not take it back anyway.
- The service sees a request from this machine, since dev servers refuse other Host names.
- Anyone signed in may open, list and close ports, as in PDR-0008.
- Opened ports are not saved: after a restart another service may own the port.
- Cockpit's own port is refused, because a request through the proxy would look local to it.

## Rejected
- ✗ Opening every listening port: databases and admin pages would come with it.
- ✗ A path such as `/proxy/5173/`: root-relative assets break, and the page would share Cockpit's
  origin, which reaches the terminal.
- ✗ Plain `tailscale serve` without the proxy: cookies ignore ports, so the service would receive
  Cockpit's login cookie.
- ✗ A public tunnel: the page would be on the internet.
- ✗ The access token in the address, for a browser without the cookie: a copied link would hand over
  all of Cockpit, and it took the place of a `token` of the service's own.
- ✗ Closing the port when its overlay is dismissed early: it raced the opening, other devices and a
  lost connection.
- ✗ A cookie jar per service: pages that read their cookies in script would break.

## Cost
- It needs Tailscale on both devices, and Cockpit opened at its Tailscale DNS address.
- A new window without the login cookie, as from a home-screen app, answers 401.
- Opened services see each other's cookies, as services on localhost do in a desktop browser.
- A port number browsers block (6000) opens but does not load, as on the machine itself.
- A page whose code calls `http://localhost:<other port>` still fails on the phone.
- A page whose script refuses a frame, or an external login page it leads to, still needs the
  new-window button.
- When another service later takes the same port, the browser may still show what it cached or stored
  for the first, as it does on localhost.
- After following links inside the page, Back first goes back inside it, then closes the overlay. The
  edge drag and ✕ close it at once.
- `https://localhost` services are not offered.

## Verified by
- `packages/shared/utils/src/localService.test.ts::names the port and path of a loopback link read on another device`
- `packages/feature/workspace/src/server/localPortProxy.test.ts::makes a remote request look local and keeps the credential out of every part of it`
- `packages/feature/workspace/src/server/localPortProxy.test.ts::adds Cockpit, and nobody else, to those a page lets frame it`
- `packages/feature/workspace/src/server/openedPortsService.test.ts::reaches the program the link names when two share a port number`
- `packages/feature/workspace/src/server/openedPortsService.test.ts::opens nothing where the login would not reach`
- `packages/feature/workspace/src/server/openedPortsService.test.ts::opens nothing without a yes, and finds a port already open`
- `src/lib/tailscaleServeRuntime.test.ts::closes every opened port when remote access is turned off, and only then`
- `packages/feature/workspace/src/server/openedPortsService.test.ts::opens a port for a signed-in phone, once, and closes it for good`
- `constraints/origin-gate-on-every-entry.test.ts::the HTTP request handler calls the shared request gate first`
- `packages/feature/agent/src/client/overlayDismiss.integration.test.ts` (navigating inside the page leaves no
  history behind; only a yes opens, only the button closes, a finished reply keeps the page)

## Revisit when
- People ask for it over direct IP access or a tunnel: that needs a one-time login ticket.

## Related
- [localPortProxy.ts](../../../packages/feature/workspace/src/server/localPortProxy.ts) · [PDR-0008](PDR-0008-signed-in-browsers-can-update.md)
