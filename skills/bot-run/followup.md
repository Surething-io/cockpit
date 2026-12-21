# Following up in a session that already exists

Opened from `bot-run` when a delegated Bot asked something back, or when the user answers your
report — a correction, a pick from a numbered list, an answer to the Bot's question.

**That is a message to the session that already exists, not a new delegation.**

```bash
{{COCKPIT_CLI}} session <the receipt's session id> send --brief - <<'EOF_MSG'
<the follow-up>
EOF_MSG
```

- No `--engine`, no `--model`: the session keeps its own, and the command refuses either.
- It is handled exactly as if the user had typed it into that session: if the child is still
  running, the message joins its current run and is answered when it gets there; if it is idle, it
  starts a turn.
- It prints a receipt with an `input <id>` line. **Wait for it the same way as a delegation**, with
  that id: `{{COCKPIT_CLI}} session <session id> wait --input <input id> --budget 540`. With `--input`
  the last reply is the answer to THIS message; `incomplete` with "not delivered" means the session
  stopped before taking it in — say so; do not present an older answer.
- `--prompt "<text>"` works for a one-line follow-up.

Delegating again instead is the tempting mistake, and it is expensive in a way that does not look
expensive: the new session starts from nothing, re-reads the Bot's files, and knows only what your
brief happens to restate. Everything the last turn established — what it checked, what it ruled
out, what the user already answered — is in *that* transcript, and a summary of it is not the same
thing. It has happened: a dispatcher decided Cockpit had no way to continue a session, re-delegated
with a paragraph of context, and paid for the whole task twice.

**A `[main·@name]` line is not this case.** It ran here, in this transcript, so its
follow-up is simply the next thing you do — no command, no session id. Sending it with `send`
would queue a message into a session that is already yours.
