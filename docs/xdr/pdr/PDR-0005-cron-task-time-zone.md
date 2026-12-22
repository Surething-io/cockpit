# PDR-0005 Each cron task can follow its own time zone

Status: accepted · 2026-12-22

## Problem
A weekday report due at 16:30 in Beijing drifts by an hour when a Los Angeles
server switches between standard and daylight time. Converting the hour by
hand can also put a run on the wrong calendar day.

## Decision
A cron task can store an IANA `timeZone`. Evaluate all five fields in that zone.
For example, `--cron "30 16 * * 1-5" --timezone Asia/Shanghai` means 16:30 on
Beijing weekdays. Keep the next fire time as an absolute timestamp.

Omitting the zone on creation keeps the server's local calendar, as for existing
tasks. Edits preserve the zone unless explicitly reset with `--timezone local`
or the server time zone option in the editor. Changing to a delay or interval
clears it. Skip missing minutes in a forward clock change and use only the
first occurrence of a repeated minute.

## Rejected
A global time zone would move unrelated tasks. Fixed UTC offsets would require
manual updates for schedules tied to regions that observe daylight saving time.

## Cost
The server relies on the time zone data in its Node runtime. A daily task
scheduled in a spring clock gap can miss that day.

## Verified by
- [Scheduler and API tests](../../../packages/feature/agent/src/server/scheduledTasks.timeZone.test.ts)
- [CLI tests](../../../constraints/cli-task-time-zone.test.ts)

## Revisit when
Interval tasks need an active window in a different time zone.

## Related
- [PDR-0004](PDR-0004-cli-is-the-agent-surface.md)
