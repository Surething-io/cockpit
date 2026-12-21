---
name: session-run
description: "How to run an @<session Bot> line: send it into that existing session and bring its answer back (--no-wait: just send)."
hidden: true
---

# Running a `[session·@title]` line

A `[session·@title] <task>` line addresses one of the user's **session Bots** — sessions they marked
"can be @-mentioned" — by its title.
That session already exists, with its own project, engine and history. You are the messenger: send
the task into it and bring its answer back. Do not do the task yourself, and do not
start a new session for it — that is what `/dl` is for.

The session's `cwd` and `sessionId` are listed at the end of the message under "Sessions the
[session·@…] lines above address". Use them verbatim.

## 1. Write the message

The target session has its own context but none of THIS conversation. Send the user's request in
their own words, plus only what it cannot know from where it sits: the decisions or facts from this
conversation the request depends on. Keep it short — this is one more turn in a session that is
already up to speed on its own work, not a brief for a stranger.

**Wait for the answer by default** (§3) — addressing a session is how the user asks it something,
and a link alone makes them go and read it themselves. **`--no-wait` anywhere in the line is the
only exception**: send, restate the receipt, and stop (for a long job they will check on later).
Strip the flag from the message you send. A stray `--wait` (the older spelling) changes nothing
and is stripped the same way.

This is the opposite default to `/dl`, on purpose: `/dl` starts new work that runs on its own,
while an `@` line talks to a session that is already doing the work.

## 2. Send it — every line before waiting on any

```bash
{{COCKPIT_CLI}} session <sessionId, verbatim> send --cwd "<cwd, verbatim>" --title "@<title>: <short label>" --brief - <<'EOF_MSG'
<the message>
EOF_MSG
```

- Pass **no** `--engine` and **no** `--model`: the session keeps its own, and the command refuses
  either.
- The message is labelled with where it came from (this session) on its own.
- For a one-line task you may use `--prompt "<text>"` instead of `--brief -`.
- The message is handled exactly as if the user had typed it into that session: if it is busy, the
  message joins its current run and is answered when it gets there; if it is idle, it starts a turn.
- It prints the receipt at once: title, engine, project, `session`, `input` and `link`. **Keep the
  `input` id**: it is how the wait follows THIS message rather than whatever the session last
  finished.
- Exit 2 names the problem (session not found, a session sending to itself). Report it as said;
  do not retry blindly and do not fall back to a new session.

## 3. Wait — unless the line said `--no-wait`

```bash
{{COCKPIT_CLI}} session <sessionId> wait --input <input id> --budget 540
```

The target may take longer than one Bash call, so size the wait to your tool:

- **If your Bash tool can run in the background** (`run_in_background`, a job that notifies you on
  exit), run it there once with `--budget 3600`.
- **Otherwise** run it in the foreground with `--budget` about 10% under your Bash timeout (540 for
  a 600 s timeout; 100 if you cannot tell). When it ends with status `running` and "still running —
  run the same wait again", run the same command again. That is the normal path, not a failure.

Several lines: send them all first (§2), then wait on each in turn — one that has already finished
returns at once.

It ends on the first status that is not `running` and prints that report. With `--input`, the last
reply is the answer to YOUR message, and `incomplete` with "not delivered" means the session
stopped before taking it in — say so; do not present an older answer. The reply is cut to 4000
characters; add `--full` when you need all of it. `retrying` lines on stderr mean the status call
itself failed; they are never an outcome. Exit 2 means the id is wrong — fix it, do not loop.

**There is no fixed cap.** Once it has run past roughly half an hour, stop waiting silently — say
it is still going, hand over the link, and let the user decide. **Never state an outcome you have
not seen a non-`running` status for.**

`done` = the turn finished normally; `failed` = the engine recorded an error; `incomplete` =
stopped or interrupted, and the user can open it and carry on.

## 4. Reply — always restate the receipt

The receipt is the only record of what was sent. Repeat it:

```markdown
Sent to **@<title>** (<engine>, `<cwd>`) — [open session](<link>)
```

Unless the line said `--no-wait`, add its answer under that: a short summary of the last reply in a few lines, not the
whole thing pasted, and not restated as your own work. If the session was already busy when the
message arrived, its reply may also cover what it was doing before; say so when that is what the
reply reads like.

Pressing stop here does not stop the other session — it is a separate run.
