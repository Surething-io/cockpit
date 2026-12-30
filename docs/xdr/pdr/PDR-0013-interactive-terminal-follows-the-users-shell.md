# PDR-0013 A new interactive terminal opens the user's own shell

Status: accepted · 2026-12-30

## Problem
On macOS and Linux an interactive terminal opened zsh whenever zsh was installed, while one-shot commands used `$SHELL`. A bash user with zsh installed got an unconfigured zsh, a fish user never got fish, and the two kinds of command could disagree on one machine.

On Windows the terminal and one-shot commands used Git Bash, `!` in chat used cmd, and agents only had a bash tool. The programs there are Windows programs, so models wrapped PowerShell in bash, which broke quoting and paths and garbled non-ASCII output.

## Decision
On macOS and Linux, open `$SHELL`, then the account's login shell, then zsh, bash or sh. Skip a shell that is missing, not executable, or a no-login program, so the terminal always opens.

On Windows, open PowerShell: version 7 when installed, otherwise the built-in one. `cmd`, `powershell`, `pwsh` and `bash` typed as a command open that shell. Start PowerShell with `-ExecutionPolicy RemoteSigned`, because the stock policy blocks `npm`; this affects only that terminal. Pi sessions on Windows get a `powershell` tool next to `bash` and are told to prefer it. One-shot commands typed in the Console, started with `cockpit terminal open` or sent with `!` in chat run in PowerShell too, so one command means the same everywhere. A command starting with `bash` or `sh` goes to Git Bash. HTML apps (`cockpit.bash`) and skills stay on bash, which they are written for.

## Rejected
Windows' `COMSPEC`: it is nearly always cmd and says nothing about preference. Replacing the bash tool with PowerShell: project scripts and skills need bash. A shell setting: following the system default covers the need, and another shell is one command away. Opening WSL from a Windows server: its paths do not match the ones the rest of Cockpit uses.

## Cost
Windows users who worked in Git Bash now type `bash` to get it, and saved commands using `&&` fail in PowerShell 5.1: they need `;`, `bash -c`, or PowerShell 7. Users whose default is not zsh but who have it installed see their new terminals change. Global Console aliases are loaded only into zsh and bash (PDR-0010), so fish and PowerShell terminals open without them.

## Verified by
- `src/lib/shell.test.ts`: the order, the shells that are skipped, and the environment a Windows terminal gets.
- `commandShell.test.ts`: how a typed command starts on each system.
- `piShellTools.test.ts`, `piWorkingRules.test.ts`: Pi's tools and instructions on Windows.

## Revisit when
Users ask for a terminal shell that differs from their system default.

## Related
- [PDR-0010](PDR-0010-global-console-alias-cli.md)
