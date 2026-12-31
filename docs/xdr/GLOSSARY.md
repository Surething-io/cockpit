# Cockpit

A local web app for driving AI coding agents: chat, files and a terminal side by side.

## Language

Words that were used for two things, or two words that were used for one. The Chinese name is the
one the interface shows.

### Agents

**Skill** (zh: Skill):
Instructions the user calls with `/name`, kept in a `SKILL.md`. Written in English in the Chinese
interface too, as in the file name.
_Avoid_: 技能, command

**Bot** (zh: Bot):
Something the user calls with `@name`: a directory with a `BOT.md` and its own memory, or a session
the user made mentionable. Written in English in the Chinese interface too.
_Avoid_: 机器人

### Work

**Scheduled task** (zh: 定时任务):
One session plus one schedule. The interface may shorten it to "task" (任务) where scheduled tasks
are the only subject, such as their board.
_Avoid_: job, reminder

**Task list** (zh: 任务清单):
The checklist an agent keeps while it works. Not a list of **Scheduled tasks**.
_Avoid_: 任务列表

**Turn** (zh: 本轮):
What the user asked and everything the agent did in reply, including messages added while it ran.
_Avoid_: task (任务)

### Shortcuts

**Quick instruction** (zh: 快捷指令):
A saved prompt beside the chat input. A click sends it.
_Avoid_: 快捷命令, 快捷短语

**Quick reply** (zh: 快捷回复):
A short phrase offered on selected text and sent to the chat as written.
_Avoid_: 快捷短语

**Quick command** (zh: 常用命令):
A saved shell command beside the Console input. It runs in the Console, not in the chat.
_Avoid_: 快捷命令
