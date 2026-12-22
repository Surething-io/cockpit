# ADR-0006 Secrets are scrubbed from errors and logs at four exits, against a registry their owners fill

Status: accepted · 2026-12-21

## Context
Provider gateways echo the request in their errors (a `?key=` query, an `Authorization:` header),
`formatProviderError` deliberately surfaces the provider's own error body so the user sees the
real reason, and database clients put the connection URL, password included, in their messages.
All of that reached the chat bubble, the API error toast, `cockpit.log` and `server.log` verbatim,
so a stored API key could end up in a screenshot or a log pasted into an issue.

## Decision
- One scrubber, `packages/shared/utils/src/redactSecrets.mjs`: replaces every **registered value**
  first, then **shapes** (Authorization schemes, secret-named query params and JSON fields, URL
  userinfo, PEM private keys, well-known prefixes such as `sk-`, `ghp_`, `AKIA`, JWTs). Every
  pattern is linear; a hostile-input test bounds it.
- The registry lives on `globalThis`, so `server.mjs` and every Next route bundle share it. The
  owners of secrets fill it: credential files (`SECRET_FILES`) at startup (`loadSecretValues`)
  and on every write (`writeJsonFile`, so a cleared or rotated key stops/starts being scrubbed),
  secret-named environment variables and the per-boot tokens (`server.mjs`), the access token
  (`initializeAccessToken`), and values answered through `cockpit secret` (`answerSecret`).
- Applied at one choke point per exit:
  1. run status events — `ctx.emit` in the orchestrator, every event except the transcript's own
     content (`assistant`, `user`, `stream_event`);
  2. API error bodies — `errorToResponse` in `effect-runtime/src/next.ts`;
  3. `cockpit.log` — the effect-core file logger;
  4. `server.log` — a console wrapper `server.mjs` installs before anything logs
     (`redactConsole.mjs`, server-only because it needs `node:util`).

## Rejected
- ✗ Scrubbing at each call site that builds an error string: there are dozens, and a new one
  would leak until someone noticed.
- ✗ Scrubbing model and tool content too: it is the transcript as the engine stored it, and a
  reload shows the engine's own copy anyway, so live and reloaded views would disagree.
- ✗ Shapes only: a gateway's key with no recognisable prefix (Ark, Bailian) is only caught by
  its value.

## Consequences
- A value shorter than 8 characters is not registered (it would scrub ordinary words); shapes
  still apply.
- Text the user's own tools print (a tool result showing a key) is not scrubbed.
- A new credential file is covered once it is listed in `SECRET_FILES`, which is already
  required for its owner-only mode.

## Verified by
- `constraints/secrets-scrubbed-on-every-exit.test.ts` — each exit and the registry lifecycle;
  fails when any of the four choke points is removed.
- `packages/shared/utils/src/redactSecrets.test.ts` — values, shapes, prose left alone, linearity.

## Related
- `packages/shared/utils/src/paths.ts` (`SECRET_FILES`)
