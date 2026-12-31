# PDR-0016 A chat session can use another computer once the user allows that session

Status: accepted · 2026-12-31

## Problem
The desktop app shows the Cockpit of several computers (PDR-0015), but an agent on one cannot start or follow work on another. The CLI is the agent surface (PDR-0004) and reaches only the server on its own computer: always loopback, no token. Connecting all computers for good would let any session on any of them act on all.

## Decision
- **The user says it in the chat**, "run the tests on Studio". There is no new button, menu or setting.
- **Names come from the rail.** The app gives the Cockpit of each computer it shows the list: name, address, online or not, never a token. `cockpit machine list` prints it, and the manual (`/cc`, `cockpit guide`) tells agents to look there first. An unclear name is asked about; an unknown one is an error that lists the known ones, and never runs here instead.
- **`cockpit --on <name> <command>`** runs a command there. The target is in every command, so it can be read back. The CLI still talks only to its own server, which passes the request on; neither the CLI nor the agent handles a credential. `--cwd` must be given, as the current directory belongs to this computer.
- **One card, once per session.** The first `--on` for a computer shows an approval card in the chat with its name, its address and what it allows. The answer holds for that session and that computer. Forks and sessions it starts ask for themselves. No answer is a no.
- **The credential belongs to the session.** On approval the app, already signed in to both, has the target issue one, and the server running the session keeps it. The target enforces it, and drops it when the user takes it back or after 24 hours without use; the next `--on` then asks again. Sessions already started there keep running.
- **Taking it back is in the rail**, a button on the row of the computer, there only while sessions have access, for all of them at once. The card is gone once its turn has ended.
- **First version: `overview` and `session` only.** The credential opens the endpoints those commands call, derived from the command registry, and nothing else on the target.

## Rejected
- A second confirmation in a dialog of the app: it would hold off such a script, but the card is meant to pause the AI, and two clicks for one decision are too many.
- Computers that connect to each other when added: one of them broken into would give away all, and it needs membership, removal and catching up after being offline.
- A button beside the input with a chip per computer: prototyped, too many states for one decision.
- `COCKPIT_URL` as the way for agents: the target is not visible in the command, child processes inherit it, and the token ends up in histories and transcripts.
- Sharing the access token of a computer: it opens everything, and can only be taken back by signing everyone out.
- Broadcasting to find computers: it finds an address, not permission, and does not cross Tailscale.

## Cost
- Allowing a session means trusting it with that computer: sessions it starts there can run any command. The card says so.
- The credential is on the disk of the computer running the session. Another program of the same user can read it; the approval prevents mistakes, not malice.
- Allowing needs the desktop app open, and the two computers must reach each other. A browser shows the card but cannot allow it. Agents outside Cockpit have no session and cannot use `--on`.
- Cockpit has one access token today; credentials limited in scope and time are new in the token gate.
- The card is there to stop an agent until the user decides. A script in a Cockpit page, a previewed HTML file included, could press its button and so reach any computer the app is signed in to.
- Taking it back ends all sessions' access to that computer, not one.

## Verified by
- `src/lib/authSessionAccess.test.ts`: what the credential opens at the target's gate, taken back, expired, after a restart.
- `src/app/api/machines/machines.test.ts`: the CLI, this server and a target behind the real gate; nothing is sent without approval or from another session.
- `constraints/cli-on-another-computer.test.ts`: a remote command calls only what the target opens; every other command refuses `--on`.
- The handover in the app are checked by hand; there is no automated window test.

## Revisit when
- People allow the same computer in almost every session.
- Agents need terminals, files or the browser of another computer.
- Taking access back turns out to be hard to find.

## Related
- [PDR-0004](PDR-0004-cli-is-the-agent-surface.md)
- [PDR-0015](PDR-0015-desktop-app-shows-several-computers.md)
