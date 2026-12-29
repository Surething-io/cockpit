# PDR-0012 The changes list of a project stays inside its directory; a commit or branch is shown whole

Status: accepted · 2026-12-29

## Problem
A project can be a subdirectory of its git repository. git names files from the repository root, so
the changes list mixed in other projects' files, and diffs, staging and discarding used wrong paths.

## Decision
- The changes list, with its stage-all and discard-all, covers only the project directory.
- Commit details and branch compare show every file; those outside the project read `../…`.
- Every path a git route accepts or returns is relative to the project directory.

## Rejected
- ✗ Listing the whole repository's changes: "discard all" in one project would wipe another's work.
- ✗ Cutting commits and branches down to the project: a commit would look smaller than it is.

## Cost
- Changes elsewhere in the repository, staged ones included, are not visible from the project.

## Verified by
- `packages/feature/explorer/src/server/api/git/subdirectory.test.ts::leaves changes elsewhere in the repository out of the status`
- `packages/feature/explorer/src/server/api/git/subdirectory.test.ts::shows the whole commit and the whole branch, each file diffable by its listed path`

## Revisit when
- People commit from a subdirectory project and are surprised by files staged elsewhere.

## Related
- [gitPaths.ts](../../../packages/feature/explorer/src/server/effect/gitPaths.ts)
