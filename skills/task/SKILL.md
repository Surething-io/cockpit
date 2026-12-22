---
name: task
description: "Create a Task: a folder with TASK.md that runs on a schedule in a session of its own."
argument-hint: "[what the task should do, and when]"
---

# Creating a Task

A **Task** is one session, one schedule and what to send. The kind this skill makes is
reusable: a plain directory with a `TASK.md` at its root, which is both the task's working
directory and its prompt — each run reads `TASK.md` as its instructions, reads `CONTEXT.md` if
present, and may use whatever else lives there (`scripts/`, data files).

The task's session has **No history context** on: each run is sent without the earlier runs'
turns (its transcript still keeps them all). Whatever a run needs has to be in these files.
Leave it off only when the user wants each run to build on the previous ones.

**This skill does one thing: write a new Task folder and schedule it.** Everything about an
existing Task goes elsewhere — say which and stop:

- change its instructions or context → edit its `TASK.md` / `CONTEXT.md` (Explorer, or open the file);
- change its schedule, the history setting or the session it runs in (engine and model are the
  session's) → the **Scheduled Tasks** board, or
  `{{COCKPIT_CLI}} task <id> edit …`;
- run, pause, resume, remove → the board, or `{{COCKPIT_CLI}} task <id> run | pause | resume | rm`.

**A reminder to continue this chat needs no folder.** If the user wants this conversation to
pick up later with its history ("remind me tomorrow to finish this", "check back in an hour"),
that is a task on this session — the alarm-clock button in the chat input or on its row in the
session list — and this skill stops there.

`{{COCKPIT_CLI}} task list --long` lists existing tasks — use it to check for one that already
does this.

## 1. Align first, write only after confirmation

1. **Draft from what you have.** When this skill is invoked inside a conversation that already
   did the work, that conversation is your source: turn what was done into steps a fresh
   session can repeat without it. Keep script paths, commands and the checks that mattered;
   drop dead ends, one-off values and anything secret. Without such a conversation, ask only
   what the request leaves genuinely open.
2. **State the plan in a few lines** and wait for the user to agree:
   - **what it does** — one sentence;
   - **name and folder** — you pick a short name; the folder is `<user's directory>/<folder>/`
     if they gave one, else `{{COCKPIT_DIR}}/tasks/<folder>/`. `<folder>` is the name in
     lowercase letters, digits and `-`. The folder must not exist yet — never overwrite one;
   - **engine and model** — the engine of this session unless the user says otherwise; model
     only if they name one (otherwise the engine default);
   - **when** — exactly one schedule: a cron expression with its time zone (an IANA name such
     as `Asia/Shanghai`; omit for server time), an interval, or once after a delay. Say a cron
     in words too, e.g. `0 9 * * 1-5` = weekdays 09:00. If the user only wants to run it by
     hand, write the folder and do not schedule it: they open a chat in the folder and send
     "Read and follow TASK.md".
3. **Write only after confirmation**, with `Write`, the files in §2.
4. **Schedule it yourself** — one command, with the folder you just wrote as an absolute path:

   ```sh
   {{COCKPIT_CLI}} task add --cron "<expr>" [--timezone <zone>] \
     --file <folder>/TASK.md --cwd <folder> --engine <engine> [--model <model>] --no-history
   ```

   (`--every 1d` or `--in 2h` instead of `--cron` for the other schedules.) It prints the task
   id and its next run. If the command is rejected, show its message and fix the cause (an
   invalid cron, an unknown time zone) rather than retrying blindly.
5. **Hand over** in three lines: where the folder is, when it runs next, and that the
   **Scheduled Tasks** board shows it — its session holds every run, and can be opened and continued.

## 2. Layout

```text
<folder>/
├── TASK.md        # the instructions every run follows
├── CONTEXT.md     # facts a run needs and may keep up to date (can start empty)
└── scripts/       # optional: scripts the instructions call, by relative path
```

### TASK.md

```markdown
---
name: <Display name>
---

<What to do, as numbered steps a run can follow on its own.>

<Where the result goes: a file in this folder, a summary in the reply, …>

<How to treat CONTEXT.md: what to read from it, and exactly what to update after a run —
or "do not modify CONTEXT.md" if it is reference only.>
```

- A line that **starts** with `/skill` or `@bot` runs that command, exactly as in a chat — put
  each on its own line. Inside a sentence it is plain text.
- Paths to the task's own files are relative (`scripts/fetch.sh`); paths into a project are
  absolute.
- Runs are unattended: say what to do when something is missing or fails (skip and report, or
  stop), never "ask the user".

### CONTEXT.md

Starting facts the instructions refer to: accounts or repositories to look at, thresholds,
what was reported last time. Only what a run reads; no secrets — point to where a credential
lives instead of copying it.
