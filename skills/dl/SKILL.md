---
name: dl
description: "Delegate a sub-task to a new Cockpit session in any project on any engine, or send a follow-up into one delegated earlier; returns at once, or waits for the result with --wait."
argument-hint: "[--wait] <what to delegate, and optionally which engine / project>"
---

Hand a sub-task to a brand-new session that runs on its own — in another project directory and/or on another engine (codex, deepseek, kimi, glm, ark, bailian, ollama, claude). By default you do NOT wait for it: you get a receipt back at once, and the child notifies the user when it finishes.

**`--wait`** — when the arguments contain `--wait`, wait for the child to finish and carry on with its result in this same turn. Strip `--wait` from the task itself. Only the flag decides this: without it, never wait, even when later steps look like they depend on the result — delegate, restate the receipt, and say the result can be checked later.

Use it when the work belongs in another directory, suits another engine, or simply should not block this conversation. For parallel work inside this same repository, your own subagents are usually the better tool.

Everything below goes through `{{COCKPIT_CLI}} session`; `{{COCKPIT_CLI}} session --help` is the full reference.

## 1. Delegate

Decide: target project (absolute directory), `engine`, a short `title`, and the task. Write the task as a self-contained brief — the child sees none of this conversation — and pass it on stdin:

```bash
{{COCKPIT_CLI}} session delegate --cwd /abs/target/project --engine codex --title "<short label>" --brief - <<'EOF_BRIEF'
<goal, context the child needs, constraints, what "done" looks like>
EOF_BRIEF
```

- Leave `--engine` out and the child runs on the engine of the session you are in. Spell it out only when the task should run somewhere else, which for `/dl` it often should. `--model` is optional and never inherited
- Leave `--cwd` out and the child runs in this session's own project directory
- `--prompt "<text>"` instead of `--brief -` for a one-liner
- The brief is kept in a file the child reads after you return; nothing to clean up
- Exit 2 names the problem (missing directory, unconfigured engine, too many delegated sessions running) — report it, do not retry blindly

It prints the receipt: title, engine, project, `session <id>` and `link <url>`.

## 1b. Wait — only with `--wait`

```bash
{{COCKPIT_CLI}} session <id> wait --budget 540
```

A child routinely outlasts one Bash call, so size the wait to your tool:

- **If your Bash tool can run in the background** (`run_in_background`, a job that notifies you on exit), run it there once with `--budget 3600`.
- **Otherwise** run it in the foreground with `--budget` about 10% under your Bash timeout (540 for a 600 s timeout; 100 if you cannot tell). When it ends with status `running` and "still running — run the same wait again", run the same command again. That is the normal path, not a failure.

It ends on the first status that is not `running` and prints that report: status, project, link and the last reply. `retrying` lines on stderr mean the status call itself failed; it keeps trying, and they are never an outcome. Exit 2 means the id is wrong — fix it, do not loop.

**There is no fixed cap.** Keep waiting while the user is waiting on the answer. Once it has run past roughly half an hour, stop waiting silently — say it is still going, hand over the link, and let the user decide. **Never state an outcome you have not seen a non-`running` status for.**

## 2. Reply — always restate the receipt

The receipt is the ONLY record of this delegation. Tool output is not searchable later, so repeat it in your reply text:

```markdown
Delegated **<title>** to <engine> in `<cwd>` — [open session](<link>)
```

Use the `link` exactly as printed.

With `--wait`, add the outcome right under it — the status and a summary of the last reply — then continue with the rest of the turn using that result.

## 3. When the user asks how it went

1. Find the receipt: first in this conversation; otherwise `{{COCKPIT_CLI}} session search <title or topic words>` — your earlier reply and the child session itself are both indexed
2. Check it:

```bash
{{COCKPIT_CLI}} session <id> status
```

3. Report the status — `running`, `done` (the last turn finished normally), `failed` (the engine recorded an error) or `incomplete` (stopped, interrupted or never finished; the user can open it and continue) — summarize the last reply, and give the link.
   The last reply is cut to 4000 characters; add `--full` when you need all of it.

## 4. When the user asks to stop it

Only stop a delegated session when the user asks for it — never on your own because it looks slow or stuck.

```bash
{{COCKPIT_CLI}} session <id> stop
```

It says whether a turn was running, then prints the status (a stopped turn reports `incomplete`) and the link. Tell the user they can open the session and continue it. Stopping only ends the current turn; the session and its transcript stay.

## 5. When the user wants to tell it more

A follow-up, a correction or a next step for work you already delegated goes into THAT session, not a new one — it already has the context. Same `--wait` rule as §1: wait only when the flag is there.

1. Find its id as in §3 step 1
2. Write the message. The session remembers its own work but none of this conversation: send what the user wants, plus only the decisions or facts from here it cannot know. Keep it short — this is one more turn, not a fresh brief
3. Send it:

```bash
{{COCKPIT_CLI}} session <id> send --title "<short label>" --brief - <<'EOF_MSG'
<the follow-up>
EOF_MSG
```

- The session keeps its own engine and model; do not pass either
- It is handled exactly as if the user had typed it into that session: a running turn takes it in mid-run, an idle session starts its next turn
- Exit 2 names the problem (no such session, a session sending to itself) — report it; do not retry blindly and do not fall back to a new session

The receipt includes an `input <id>` line. **Keep it** — it identifies THIS message: `wait --input <input id>` and `status --input <input id>` report the answer to it rather than whatever the session last finished. With `--input`, `incomplete` with "not delivered" means the session stopped before taking it in — say so; do not present an older answer.

Reply as in §2, but say it was sent rather than delegated:

```markdown
Sent a follow-up to **<title>** (<engine>, `<cwd>`) — [open session](<link>)
```

If the session was busy when the message arrived, its reply may also cover what it was doing before; say so when that is what the reply reads like.
