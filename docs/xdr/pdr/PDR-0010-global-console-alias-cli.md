# PDR-0010 Global Console aliases can be managed through the CLI

Status: accepted · 2026-12-25

## Problem
Agents need to save global Console commands, including shell script invocations that take a GitHub URL, without editing personal configuration files directly.

## Decision
Offer `cockpit alias list`, `add <name> '<command>'`, `set <name> '<command>'` and `rm <name>` through the existing CLI registry and `/api/terminal/aliases` GET/POST API. Use the same data directory and defaults as the UI. Add rejects duplicates; set and rm reject missing names. A write preserves all unrelated entries. Commands remain exact strings and are never executed by management. Keep the shared JSON, exit-code, caller, activity and optional confirmation contracts. Only a missing storage file falls back to defaults; corrupt or unreadable data must fail rather than invite an overwrite.

On 2026-12-26 this was extended to new interactive zsh and bash PTYs, including bare shells launched through Console or the CLI. Use native aliases after shell setup, with Cockpit definitions taking precedence for the session. Keep the user's profiles intact. Only simple alias names are imported, and the shell receives each definition as one quoted argument. Never send initialization text as terminal input. A failed alias read or startup file write should still let the user open the terminal.

## Rejected
Direct CLI file edits would duplicate server storage logic. Editing personal shell profiles and a built-in gclone command are outside the Console alias domain. Changing parameter expansion would change existing Console behavior.

## Cost
The existing API replaces a whole map after reading it; simultaneous CLI/UI edits can overwrite one another. Mounted Console views need a reload or an alias-manager save to use CLI changes. No live synchronization is added.

PTYs take a snapshot at startup. Cockpit generates private startup files in its data directory. Bash ignores a custom rc file in login mode, so the Bash login path sources the system and user login profiles from an interactive rc file. The Bash login flag and automatic logout profile processing are unavailable on this path.

## Verified by
- `constraints/cli-alias.test.ts`: real CLI and API round-trips in an isolated data directory, UI compatibility, defaults, errors, exact strings and confirmation.
- `packages/feature/console/src/server/terminal/ptyAliases.test.ts`: real zsh and bash PTYs with user startup files, local clones, inert command text and ordinary command passthrough.
- CLI registry, help, list and activity constraints cover the new domain through its probes.

## Revisit when
Concurrent editors or live alias synchronization become a product requirement.

## Related
- [PDR-0004](PDR-0004-cli-is-the-agent-surface.md)
- [ADR-0005](../adr/ADR-0005-cli-registry-and-one-client.md)
