# Decisions

Product decisions are PDRs, architecture decisions ADRs; see each file for its status. A decision
lands in the same commit as the code that carries it; dates are UTC. Copy `pdr/_template.md` or
`adr/_template.md` for a new one; `node docs/xdr/check.mjs` checks the records, this index and their links.

| PDR | Title | Status |
|---|---|---|
| [PDR-0001](pdr/PDR-0001-xdr-two-commands.md) | /xdr has two commands, split by whether they act on the real world | accepted 2026-12-14 |
| [PDR-0002](pdr/PDR-0002-queue-next-turn-beside-inject.md) | A message can wait for the next turn as well as join the current one, and a quick-instruction group runs as such a queue | accepted 2026-12-15 |
| [PDR-0003](pdr/PDR-0003-gemini-through-antigravity-cli.md) | Gemini is offered through the Antigravity CLI (`agy acp`), not gemini-cli | accepted 2026-12-19 |
| [PDR-0004](pdr/PDR-0004-cli-is-the-agent-surface.md) | Every agent, Cockpit's own or any other, uses Cockpit through the `cockpit` CLI | proposed 2026-12-20 |
| [PDR-0005](pdr/PDR-0005-cron-task-time-zone.md) | Each cron task can follow its own time zone | accepted 2026-12-22 |
| [PDR-0006](pdr/PDR-0006-tasks-and-scheduled-messages.md) | A task is one session and one schedule | accepted 2026-12-22 |
| [PDR-0007](pdr/PDR-0007-the-assistant-is-a-marked-session.md) | The assistant is an ordinary session the user marks, reached from anywhere through a floating bubble | accepted 2026-12-22 |
| [PDR-0008](pdr/PDR-0008-signed-in-browsers-can-update.md) | Anyone signed in can update Cockpit from the browser, on any install | accepted 2026-12-23 |
| [PDR-0009](pdr/PDR-0009-open-a-local-port-from-its-link.md) | A localhost link tapped on another device offers to open that one port over Tailscale | accepted 2026-12-25 |
| [PDR-0010](pdr/PDR-0010-global-console-alias-cli.md) | Global Console aliases can be managed through the CLI | accepted 2026-12-25 |
| [PDR-0011](pdr/PDR-0011-website-workspace-tour.md) | The website opens with a workspace preview and an on-demand product tour | accepted 2026-12-26 |
| [PDR-0012](pdr/PDR-0012-changes-list-stays-inside-the-project.md) | The changes list of a project stays inside its directory; a commit or branch is shown whole | accepted 2026-12-29 |
| [PDR-0013](pdr/PDR-0013-interactive-terminal-follows-the-users-shell.md) | A new interactive terminal opens the user's own shell | accepted 2026-12-30 |
| [PDR-0014](pdr/PDR-0014-chat-does-not-run-shell-commands.md) | The chat input does not run shell commands | accepted 2026-12-30 |
| [PDR-0015](pdr/PDR-0015-desktop-app-shows-several-computers.md) | The desktop app shows the Cockpit of several computers, and this one is optional | accepted 2026-12-31 |
| [PDR-0016](pdr/PDR-0016-a-session-may-use-another-computer.md) | A chat session can use another computer once the user allows that session | accepted 2026-12-31 |
| [PDR-0017](pdr/PDR-0017-a-phone-app-around-the-phone-page.md) | The phone app is a thin shell around /m, for Android and iOS, and holds several computers | accepted 2027-01-01 |
| [PDR-0018](pdr/PDR-0018-new-chats-start-on-the-last-picked-model.md) | A new Claude or Codex chat starts on the last model picked, then on the model in the CLI's own config | accepted 2027-01-01 |

| ADR | Title | Status |
|---|---|---|
| [ADR-0001](adr/ADR-0001-builtin-skill-scripts-copied-verbatim.md) | Builtin skills ship script files copied byte for byte | accepted 2026-12-14 |
| [ADR-0002](adr/ADR-0002-run-snapshot-keeps-only-replayed-events.md) | The run-snapshot keeps only what clients replay, and large WS frames are deflated | accepted 2026-12-14 |
| [ADR-0003](adr/ADR-0003-antigravity-context-edits-rebuild-native-store.md) | Antigravity fork, turn deletion and independent turns rebuild agy's own conversation store | accepted 2026-12-19 |
| [ADR-0004](adr/ADR-0004-fs-watch-runs-in-a-worker.md) | Every fs.watch runs in one worker thread, shared per path and closed lazily | accepted 2026-12-19 |
| [ADR-0005](adr/ADR-0005-cli-registry-and-one-client.md) | The CLI is one command registry and one HTTP client; dispatch, help and guide are derived from the registry | proposed 2026-12-20 |
| [ADR-0006](adr/ADR-0006-secrets-scrubbed-at-four-exits.md) | Secrets are scrubbed from errors and logs at four exits, against a registry their owners fill | accepted 2026-12-21 |
| [ADR-0007](adr/ADR-0007-process-wide-state-through-one-helper.md) | In-memory state shared between routes goes through one helper on globalThis | accepted 2026-12-23 |
| [ADR-0008](adr/ADR-0008-language-servers-start-on-an-explicit-lookup.md) | A language server starts on an explicit lookup, never on opening or hovering | accepted 2026-12-23 |
| [ADR-0009](adr/ADR-0009-ui-values-from-tokens-and-base-controls.md) | New UI is built from the tokens and one set of base controls, and a test stops new hand-written values | accepted 2026-12-25 |
| [ADR-0010](adr/ADR-0010-other-sites-may-only-link-to-us.md) | Another website may link to Cockpit and do nothing else, decided at the one entry gate | accepted 2027-01-02 |
