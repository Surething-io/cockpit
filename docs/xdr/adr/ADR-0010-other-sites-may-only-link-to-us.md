# ADR-0010 Another website may link to Cockpit and do nothing else, decided at the one entry gate

Status: accepted · 2027-01-02

## Context
The entry gate compared Origin with Host for writes and WebSockets only. Reads passed, because a
browser sends no Origin with an image, a script or a frame. So any website open in the same
browser could call every GET endpoint without seeing the answer, including the image optimizer
Next ships and we do not use, and could show Cockpit in an invisible frame and trick the user into
clicking in it.

## Decision
- `checkOriginGate` (`src/lib/auth.ts`) denies every request the browser marks
  `Sec-Fetch-Site: cross-site`, whatever its method, unless it opens a page in a tab
  (`navigate` + `document`): a link to us. The rule is the same for every listener and endpoint.
- Without the header the request passes as before: curl, the CLI and the phone app send none.
  Another port of the same host is `same-site` and passes: pages the user runs locally are trusted.
- `server.mjs` answers with `Content-Security-Policy: frame-ancestors` naming Cockpit itself and
  pages of this computer. Browsers send `Sec-Fetch-*` over https and to localhost only; this
  covers framing at a plain http address. A route that sets a policy of its own replaces it.
- Endpoints of the framework that nothing uses are switched off: `images.unoptimized`.

## Rejected
- ✗ A check in each sensitive GET route: the next route would be forgotten.
- ✗ Denying requests without the header: the CLI, curl and older browsers would stop working.
- ✗ `X-Frame-Options`: it cannot name the local pages that may frame us.

## Consequences
- `localhost` and `127.0.0.1` are different sites: a Cockpit opened at one cannot frame or call the
  other. Use the same name for both.
- At a plain http LAN address another site can still trigger a GET, without reading the answer.

## Verified by
- `constraints/origin-gate-properties.test.ts` (P5: any method, host, peer and token mode)
- `constraints/origin-gate-on-every-entry.test.ts`

## Related
- `packages/feature/workspace/src/server/localPortProxy.ts` has its own framing policy for local services.
