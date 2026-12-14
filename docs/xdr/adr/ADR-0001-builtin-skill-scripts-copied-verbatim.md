# ADR-0001 Builtin skills ship script files copied byte for byte

Status: accepted · 2026-12-14

## Context
A builtin skill is `skills/<cmd>/SKILL.md` plus any other `*.md` in that directory. On dispatch they
are copied to `~/.cockpit/skills/<cmd>/` with `{{COCKPIT_DIR}}` / `{{BASE_URL}}` substituted. The
`/xdr` skill installs a check script into the user's repo; it first shipped that script inside a
Markdown file (`check-script.md`) for the agent to extract, and verification rounds 3–4 found the
extracted copy differing from the source (CRLF, retyping) with nothing to compare it against.

## Decision
- Files in `skills/<cmd>/` ending in `.mjs`, `.cjs`, `.js`, `.py` or `.sh` are copied next to the
  resolved `SKILL.md` byte for byte: read as a Buffer, never placeholder-substituted. `*.md` files
  keep the substitution. The list is `BUILTIN_SKILL_SCRIPT_EXTS` in `builtinSkills.ts`.
- A skill installs its script with a plain `cp` of that file and checks the copy's `version` output.

## Rejected
- ✗ The script embedded in Markdown and extracted by the agent: the copy can drift from the source
  silently, and the Markdown substitution would rewrite any `{{…}}` inside the code.
- ✗ Substituting placeholders in scripts too: a script containing `{{` would be corrupted, and a
  file that is not UTF-8 would be re-encoded.

## Consequences
- \+ the installed script is the file the package tested; "is it current" is a version line.
- − a script cannot use `{{COCKPIT_DIR}}`; it finds its paths at run time.
- − another script type (e.g. `.ts`) is not copied until it is added to the list.

## Verified by
- `packages/feature/agent/src/server/lib/slashCommands.test.ts::copies a builtin's script files verbatim next to its resolved SKILL.md`
- `packages/feature/agent/src/server/lib/xdrCheck.test.ts::a script that is not UTF-8 is read back byte for byte`

## Related
- [PDR-0001](../pdr/PDR-0001-xdr-two-commands.md) · [skills/README.md](../../../skills/README.md)
