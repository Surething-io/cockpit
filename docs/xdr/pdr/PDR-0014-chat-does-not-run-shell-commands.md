# PDR-0014 The chat input does not run shell commands

Status: accepted · 2026-12-30

## Problem
A message whose first line started with `!` ran that line as a shell command and sent the output to the agent. It ran without asking, so pasted text such as a Markdown image (`![…](…)`) was executed too. It stopped after 30 seconds, showed no live output, could not be interrupted or queued, and chose its own shell apart from the Console's. The usage we could look at was almost none.

## Decision
Remove it, together with its endpoint `POST /api/bash`. A message starting with `!` is sent as written. To run a command, ask the agent, or use the Console.

## Rejected
Keeping it with a confirmation: that adds a step to a shortcut whose only advantage was speed. Opening a Console bubble instead: the Console input already does that.

## Cost
People used to `!` from other tools lose it: the agent usually runs such a line itself, which costs tokens and is not certain.

## Verified by
- `composerCommand.test.ts`: a line starting with `!` is text.

## Revisit when
Users ask for a way to add a command's output to a message without the agent running it.

## Related
- [PDR-0013](PDR-0013-interactive-terminal-follows-the-users-shell.md)
