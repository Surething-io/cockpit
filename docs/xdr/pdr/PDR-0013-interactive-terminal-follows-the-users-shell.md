# PDR-0013 A new interactive terminal opens the user's own shell

Status: accepted · 2026-12-30

## Problem
On macOS and Linux an interactive terminal opened zsh whenever zsh was installed, while one-shot commands used `$SHELL`. A bash user with zsh installed got an unconfigured zsh, a fish user never got fish, and the two kinds of command could disagree on one machine.

## Decision
On macOS and Linux, open `$SHELL`, then the account's login shell, then zsh, bash or sh. Skip a shell that is missing, not executable, or a no-login program, so the terminal always opens. Windows keeps Git Bash first, then PowerShell: `COMSPEC` is nearly always cmd and says nothing about preference, and agents write bash commands.

## Rejected
A shell setting: following the system default covers the need, and another shell is one command away. Opening WSL from a Windows server: its paths do not match the ones the rest of Cockpit uses.

## Cost
Users whose default is not zsh but who have it installed see their new terminals change. Global Console aliases are loaded only into zsh and bash (PDR-0010), so a fish terminal opens without them.

## Verified by
- `src/lib/shell.test.ts`: the order, and the shells that are skipped.

## Revisit when
Users ask for a terminal shell that differs from their system default.

## Related
- [PDR-0010](PDR-0010-global-console-alias-cli.md)
