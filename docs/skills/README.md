# Cockpit Skills

This folder is the home of project-internal **Cockpit Skills** — markdown
playbooks that turn into slash commands once registered with Cockpit's
Skills sidebar.

> Not to be confused with the repo's top-level `skills/`: that one holds the
> **builtin** slash commands (`/qa`, `/cr`, …) that ship inside the npm
> package and are loaded by the server at runtime. Everything here is
> contributor documentation and is never published.

These skills live alongside the source they describe. If `release/` ever
goes stale because the release pipeline changed, a PR updates this folder
the same way it updates `bin/`.

## What's here

All skill names are prefixed with `cockpit-` so they don't collide with
generic skills (`/release`, `/changelog`) you may register from other
projects in the same Cockpit.

| Skill | Slash | Purpose |
|---|---|---|
| [`cockpit-release/`](./cockpit-release/SKILL.md) | `/cockpit-release [patch\|minor\|major]` | Run the full release pipeline end-to-end: bump → tag → publish → release notes → website redeploy → verify. |
| [`cockpit-changelog/`](./cockpit-changelog/SKILL.md) | `/cockpit-changelog [from-tag] [to-tag]` | Draft user-facing GitHub release notes in the project's voice. Invoked by `/cockpit-release` at the right step, also runnable standalone. |
| [`cockpit-hero-tour/`](./cockpit-hero-tour/SKILL.md) | `/cockpit-hero-tour [what changed]` | Refresh the website's homepage hero tour: recapture its frames from the current UI with fictional data (`npm run tour`), adjust chapters and copy, verify the player. |
| [`cockpit-rf-eval/`](./cockpit-rf-eval/SKILL.md) | `/cockpit-rf-eval [case \| all] [diagnose \| fix]` | Score the builtin `/rf` against frozen cases (diagnosis recall, or fix mode's hedged pair in a disposable copy) before and after changing `skills/rf/` or the cg queries it reads. Case files live outside the repo in `~/.cockpit-rf-eval/cases/`. |

## How to use them inside Cockpit

These skills are **not** auto-loaded — Cockpit doesn't scan filesystems for
SKILL.md by default. You register the absolute path once:

1. Open Cockpit's Skills sidebar (the ⭐ icon in the workspace sidebar).
2. Click **+ Add Skill**.
3. Paste the absolute path to the SKILL.md, e.g. (replace `/path/to/cockpit`
   with your clone location):

   ```
   /path/to/cockpit/docs/skills/cockpit-release/SKILL.md
   /path/to/cockpit/docs/skills/cockpit-changelog/SKILL.md
   /path/to/cockpit/docs/skills/cockpit-hero-tour/SKILL.md
   /path/to/cockpit/docs/skills/cockpit-rf-eval/SKILL.md
   ```

4. Repeat for each skill.

After that, `/cockpit-release patch` and `/cockpit-changelog v1.0.195 v1.0.196`
show up in the slash autocomplete in any Cockpit chat.

Cockpit watches the source files — edit any SKILL.md in your editor, save,
and the next slash invocation picks up the change. No re-import.

## Why store them in-repo (and not in `~/.claude/skills/`)

Two reasons:

1. **They reference repo facts.** `/cockpit-release` knows `opencockpit.dev`,
   the `Surething-io/cockpit` GitHub repo, `@surething/cockpit` on npm,
   and the exact workflow names. That context is repo-specific, not
   user-specific. If a contributor clones the repo and registers these
   paths, the skill works without any per-user customization.
2. **They're versioned with the code that the playbook describes.** When
   the release workflow changes, the skill changes in the same PR.
   `git blame docs/skills/cockpit-release/SKILL.md` answers "why does the
   release playbook do X?" the same way `git blame bin/cockpit.mjs` answers
   "why does the CLI handle Y?".

The skills are **not** shipped as part of the npm package (`docs/` is
excluded from `package.json#files`). They're project documentation, not
runtime code — unlike the top-level `skills/`, which is runtime code and
*is* published.

## Adding a new skill

1. Create a new folder `docs/skills/cockpit-<name>/` (keep the `cockpit-`
   prefix to avoid colliding with skills from other projects). Do **not**
   put it in the top-level `skills/` — that directory ships to npm.
2. Add `SKILL.md` with YAML frontmatter:

   ```yaml
   ---
   name: cockpit-<name>
   description: <one line, ends in a period>
   argument-hint: [optional-args]
   icon: 📝
   ---
   ```

3. Body is the system prompt the agent will see when `/<name>` is invoked.
   Be explicit about what to do *and* what to refuse. Look at the existing
   skills for shape.
4. Open a PR. After merge, contributors run **+ Add Skill** in their
   Cockpit and paste the absolute path on their machine.

## Further reading

- [Skills feature blog post](https://opencockpit.dev/en/blog/chat-to-skill/) —
  the rationale for "skills register pointers, never own your folder".
- Anthropic's spec for the SKILL.md format:
  [docs.anthropic.com](https://docs.anthropic.com/) (search for "skills").
