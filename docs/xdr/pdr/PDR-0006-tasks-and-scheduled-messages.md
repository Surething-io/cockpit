# PDR-0006 A task is one session and one schedule

Status: accepted · 2026-12-22

## Problem

People want to reuse a workflow across days and keep its instructions, scripts
and accumulated context together. Some runs should build on the conversation
so far; others should start clean every time, so that one bad run does not
steer the next and the context does not grow without bound. A second kind of
entity for the clean case would double the settings, the editors and the board
for one difference.

## Decision

- A **task** is one session, one schedule (once, interval or cron) and what to
  send: a message, or a file the agent reads at fire time. The sidebar entry is
  **Scheduled Tasks** (定时任务); the CLI is `cockpit task`. There is no other kind of task.
- A task and a session are separate things. The session is the container a
  task's runs land in: a task sits in exactly one session, and a session hosts
  any number of tasks, or none. A task starts in a chat (the clock button in the
  chat input or on a session row) or in a session of its own, started at its
  first fire (`cockpit task add` without `--session`).
- A task can be moved to any existing session (Settings → Change session, or
  `cockpit task <id> edit --session ID`), whose project, engine and model come
  with it — the server looks them up, the caller never states them. The task
  never makes a session for itself this way: sessions are made, and set up, by
  chatting. The old session and its history stay as they are, as do other
  tasks in it.
- Whether a run sees the session's earlier turns is that session's **No history
  context** toggle, the same one the chat input offers, read at fire time. It is
  not a task field. `cockpit task add --no-history` and `edit --no-history` /
  `--with-history` set it; so does the Scheduled Tasks board. Tasks in the same session
  share it. The transcript keeps every run either way, so a task's run history is
  its session.
- Engine and model are the session's, not task settings. A run uses the model
  its session records (the one its chat tab shows), read at fire time; the
  task's own `model` only covers a session that has none recorded yet. To run on
  another engine or model, move the task to a session that has it. When the
  engine starts a session under another id, the task follows that id and the
  toggle follows too.
- The `/task` skill creates a reusable task: in the conversation that did the
  work it drafts a folder with `TASK.md`, optional `CONTEXT.md` and scripts,
  writes it after the user agrees, and schedules it with `cockpit task add
  --file <folder>/TASK.md --cwd <folder> --no-history`. Nothing else knows about
  the folder: it is the task's working directory and its prompt file.
- The Scheduled Tasks board creates nothing itself, like the other boards: writing a task
  is the `/task` skill's job. Its "Add from a folder" schedules a folder that
  already has a `TASK.md` — exactly what the skill's last step runs, with the
  folder as working directory and the toggle on. It is a task like any
  other, not a registration: nothing records the folder beyond the task's
  prompt file. A task with a prompt file shows that file's folder on the board.
- `cockpit task <id> show` prints one task's settings, the toggle and its prompt
  in full. Editing a schedule keeps the pause state.
- A run that comes due, or is started by hand, while its session is busy waits in that
  session's queue (PDR-0002) and is sent when its turn comes, with the parameters it was
  queued with. The task is **queued** until then, and its result is that of its own turn,
  never of the one before or after. The run's time limit counts from the start of the turn.
  - The queue's own rules hold: a turn before it that failed or was stopped pauses the
    queue, and the task waits until the user resumes it.
  - A task has at most one run queued or running; a recurring task skips the times that
    pass meanwhile.
  - Pausing or deleting the task, moving it, or changing its schedule takes the message out
    of the queue; a new prompt replaces the queued one. Removing the message in the queue
    cancels that run: neither success nor failure.
  - The queue does not survive a restart. A queued one-off is then still due and follows the
    rule for one that came due while the server was down (sent up to an hour late, else
    missed); a queued recurring run is reported as missed. A run that had started is
    interrupted and never sent again.
  - A dispatch that is refused for any other reason is an error, and the reason is kept on
    the task and shown.
- A finished task has no schedule to pause or resume, so both are refused
  rather than reported as done; an edit that sets a schedule brings it back.

## Rejected

A separate directory task that started a fresh session for every run. It needed
its own record of runs (sessions, engines and project paths per run), several
cron triggers per task, a registry of folders with move and relink, a board form
to register them, and a boot-time migration of every existing task, while the
toggle already gives each run a clean context inside one session. Several
triggers per task also needed two schedule models, two editors and rules for
coincident triggers; a second task covers the rare calendar one cron cannot.

## Cost

A task's runs share one transcript, so a long-lived task has a long session.
With the toggle on, the engines that keep their history as a file move that file
aside for the turn and merge it back, which is more machinery than a fresh
session. A setting a run needs from before belongs in `CONTEXT.md` or the prompt.

## Verified by

- [Task session, toggle, engine and model, moving sessions](../../../packages/feature/agent/src/server/scheduledTasks.session.test.ts)
- [A task whose session is busy: queueing, results, edits, restart](../../../packages/feature/agent/src/server/scheduledTasks.queue.test.ts)
- [A finished task is not paused or resumed, by one rule on server and board](../../../packages/feature/agent/src/server/scheduledTasks.finished.test.ts)
- [A task's folder on the board](../../../packages/feature/agent/src/server/scheduledTaskFiles.test.ts)
- [What "Add from a folder" schedules](../../../packages/feature/agent/src/client/taskFolderOf.test.ts)
- [Session rebinding](../../../packages/feature/agent/src/server/scheduledTasks.rebind.test.ts)
- [CLI toggle and show](../../../constraints/cli-task-session.test.ts)
- [The session's toggle with several writers (windows, board, CLI)](../../../packages/feature/workspace/src/client/sessionSettingsSync.test.ts)
- [Time zone scheduling](../../../packages/feature/agent/src/server/scheduledTasks.timeZone.test.ts)
- [One cron grammar](../../../packages/feature/agent/src/shared/taskSchedule.test.ts)

## Revisit when

A task needs runs that overlap, or outputs kept apart from its session.

## Related

- [PDR-0005](PDR-0005-cron-task-time-zone.md)
- [PDR-0004](PDR-0004-cli-is-the-agent-surface.md)
