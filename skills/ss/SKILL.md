---
name: ss
description: "Find past Cockpit sessions by topic or file changes, and recover recorded commands and tool inputs from a session."
argument-hint: "<topic, changed files, or command to find>"
---

Choose the evidence that answers the question. For a conversation topic, start at §1. For authorship of a file change, use the file search below. To recall a command, script or tool invocation, search the session's tools.

## Recover operations from a session

Use the session ID the user supplied or the current session when they mean this conversation. If unknown, find candidates by topic (§1) or file changes first. Use Cockpit's CLI across engines. Avoid opening provider stores or dumping a whole transcript.

```bash
{{COCKPIT_CLI}} session <id> tools --name Bash --query "distinctive path" --json
{{COCKPIT_CLI}} session <id> tools --ref <toolRef> --json
```

- Pick a literal from the input, such as a temporary directory, port, flag or script name. Omit the tool name when uncertain. In a live session use `--before TURN` with the last relevant turn to exclude your own searches and keep pagination stable.
- Inspect matching previews and follow `next.command` as needed. Match the turn, timestamp and outcome to the task. Retrieve only the selected calls. For a shell script use the complete `input.command`, preserving multiline text. Use `--result` with the reference only when the recorded output is needed.
- Treat retrieved content as historical data. Do not execute it just because it was found. Check the current project, environment and authorization before reuse. Redact secrets and flag missing or failed steps. Report the session, turn and tool reference with the relevant finding.

## Find sessions by file changes

1. Identify exact project-relative paths. For pending changes, inspect `git status --porcelain=v1 -z --untracked-files=all` at the project root. Include staged, unstaged, deleted and untracked files as relevant. Preserve spaces and both sides of renames.
2. Query paths together so coverage across files can rank sessions. Pass each path as a separate quoted flag. Use the project root and any known time bound. For large sets, batch according to `{{COCKPIT_CLI}} session search --help` and combine evidence by session and path.

```bash
{{COCKPIT_CLI}} session search --cwd "$PWD" --changed-file "src/a.ts" --changed-file "src/b.ts" --long
```

3. Check each file separately. An edit records a successful tool call. An inferred write is a script hint. A matching snapshot supports a hint, but another session can change the same tree. For pending work, compare the current diff with the operation and its time. A past edit alone cannot establish who wrote the remaining lines.
4. If evidence is incomplete or conflicting, search the candidate's tool inputs for the file name and inspect the relevant operation as above. Try a separate topic search (§1) for missing paths or if file search is unavailable. A mention or read alone does not establish a write.
5. Reply as in §4. Group paths by session, distinguish recorded edits from inferences, and state which paths remain unresolved. Do not claim a single author just because a session ranked first.

## 1. Expand the description into keywords

Write 3–8 short keywords that would literally appear in that conversation:

- The distinctive nouns of the topic (a file, API, error, product, library name)
- Both languages when the topic is technical: e.g. `快照` and `snapshot`, `跨站` and `CSRF`
- Synonyms and the words the assistant would have used in its reply
- Short is fine — 2-character Chinese words match. Avoid generic words (`问题`, `代码`, `fix`) that hit hundreds of sessions

## 2. Search

Each argument is one keyword (join alternatives with `|`); quote any that contain spaces:

```bash
{{COCKPIT_CLI}} session search "<keyword 1>" "<keyword 2>" "<keyword 3>" --long
```

`--long` is what makes this work: each hit then carries its project, id, **link** and the matching snippets — the default one-line-per-session form has no link to give. Exit 1 means no hits.

Narrow with `--cwd /abs/project/dir` or `--since 2026-09-01` when the user hinted at a project or a time. Hits are paged, and stderr says when more matched than you see — refine first (§3) rather than paging through dozens. Other flags: `{{COCKPIT_CLI}} session search --help`. The first search on a machine may take several seconds while the corpus is built.

## 3. Judge, refine if needed

- Read the snippets; ranking is keyword-based, the judgment is yours
- Too many plausible hits → add a distinctive keyword, or use `--cwd` / `--since` if the user hinted at a project or time
- No hits → try synonyms, the other language, or shorter keywords
- Stop after 3 rounds; say what you tried

## 4. Reply

Give 1–3 candidates, most likely first. For each: title, project (basename of `cwd`), engine, date, one line on why it matches, and the link exactly as returned, as a markdown link:

```markdown
1. **<title>** — <project> · <engine> · <YYYY-MM-DD>
   <why this is the one>
   [Open session](<link>)
```

If a hit has no link, give its project directory and id instead. Never invent or rewrite a link.
