---
name: ss
description: "Find a past Cockpit session — any project, any engine, any date — from a one-line description, and link to it."
argument-hint: "<what the session was about>"
---

Find the past session the user is describing. The user rarely remembers the exact words, so do NOT search their sentence verbatim — expand it into keywords, search, read the snippets, and judge.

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
