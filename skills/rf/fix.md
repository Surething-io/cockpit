# rf fix — from picked findings to a smaller codebase, quality no worse

Input: an approval of the report's plan (a plain yes = the recommended causes), root causes
by mark (①③), finding numbers, or findings the engineer pasted. A root cause is fixed once, at the
cause; its symptom findings are re-checked afterwards, not patched one by one. Nothing else starts
a change. Two stops: the plan waits for approval; any red check stops.

## Your own edits — measure and undo them against a mark, never against git

The site files usually hold the engineer's uncommitted and untracked work, so the project's
git can neither show, count nor undo your edits alone. Cockpit's snapshots can:

```bash
S="{{BASE_URL}}/api/snapshots"
mark() { curl -fsS -X POST "$S/mark" -H 'content-type: application/json' \
  --data "{\"cwd\":\"$PWD\",\"label\":\"$1\"}" | jq -r .hash; }
M0=$(mark "rf fix start")       # right before the first edit; their work is inside M0
curl -fsSG "{{BASE_URL}}/api/projectGraph/maps" --data-urlencode "cwd=$PWD" \
  --data-urlencode 'path=<DIR>' > <scratch>/maps-before.json    # measures to compare at the end
B1=$(mark "batch 1 start")      # one per batch
# lines: what changed between two marks, prod and test apart (raw counts, label them so)
curl -fsS "$S/range-diff?cwd=$PWD&base=$M0&head=$(mark now)" \
  | jq -r '.files[] | "\(.additions)\t\(.deletions)\t\(.path)"'
# undo a red batch: only the files you edited in it
curl -fsS -X POST "$S/restore" -H 'content-type: application/json' \
  --data "{\"cwd\":\"$PWD\",\"base\":\"$B1\",\"files\":[\"<path>\",\"…\"]}"
```

(`jq` only extracts fields; any JSON tool will do.) Always pass `files` to restore — without it, edits the engineer made meanwhile in the same
files would be reverted too. Mark endpoint unreachable (not running under Cockpit) → copy each
site file to a scratch directory before the first edit and diff / restore from that copy.

## 1. Re-check, then find every site

```python
for f in picked:
    reread(f.locations)                    # the code may have moved since the report
    f.sites = find_every_site(f)           # sources.md "Finding every site" — before any edit
    if f.tag == "merge": same_knowledge(f)  # axes.md tags: say why it is ONE rule, or drop it
    if f.tag == "delete": unused_by_every_source(f)
dirty = files_with_engineer_uncommitted_changes(sites)   # git status, untracked included —
                                                         # read it in full, never truncated
```

A finding that does not survive the re-check is reported as withdrawn, not fixed.

## 2. Baseline

Run the repo's own typecheck, lint and the tests covering the sites (cg `affected` over the
site files, plus a text search for the names) once, before editing.
- Red → stop and report; never fix it inside the refactor.
- Replacing case-by-case branches with an invariant (`converge`) → the first batch adds an
  invariant test that **fails on the current code**.
- A site no test covers → say what stands in (a characterization test first, the typecheck,
  a manual check). Never call it verified.

## 3. Plan — then wait

````
## rf fix plan: #<n>, #<m>
<shape now → shape after, one line per finding>
Sites: <n> (<k> files) · unverifiable: <…> · uncommitted files touched: <…>
Behaviour changes (approve by name): <… | none> · Conflicts with written rules: <…>
Batch 1 — <name>: <sites>
  change · same behaviour because <reason> · verified by <command> · Δprod/Δtest ~<lines>
Left behind: <what waits, with its trigger>
````

Order batches so each ends green: add the new way, migrate callers, remove the old way. A
contract crossing a deployment or persistence boundary (`axes.md`, Evolution) loses its old
form only in a later run, once every consumer migrated — register the trigger. A deliberate
temporary line rise (expand step, invariant test) names the batch that pays it back.

A plain yes in the engineer's language approves the plan as written;
a change of scope or shape → revise and ask again. If the order cannot be planned (impact
truncated, prerequisites unknown), offer Mikado (§4b) in the plan instead of batches.

## 4a. Execute in batches

```python
for batch in plan.batches:
    edits = apply(batch)
    if run(batch.verified_by).red:
        restore(batch.mark, batch.files); return stop_and_ask()   # own edits only; no fix-forward
```

A new site → add it (stop if it changes the plan). A bug → record it, don't fix it. Anything
outside the picked findings → a note, not an edit. A removed or folded guard leaves a
`Pruned → …` comment where it was (the language's comment syntax); when the engineer makes the same classification twice,
offer to write it into the repo's rules (agent instructions) so the next model stops adding
it back — only after they confirm.

## 4b. Mikado — only when the engineer chose it

Each try starts with its own mark, so an undo is exact even over the engineer's uncommitted work.

```python
def mikado(node):                              # start at the goal
    edits = try_naively(node)
    if run(typecheck + affected tests).green: keep(edits); return
    node.children += prerequisites_from(result)
    restore(node.mark, edits.files)            # ALWAYS, even when almost green
    for leaf in leaves(node): mikado(leaf)
    mikado(node)
```

Between any two kept nodes the tree is green, so the engineer can stop anywhere. A graph that
keeps outgrowing the plan → stop and show it.

## 5. Verify, accept on the hedged pair

One clean read-only subagent gets the approved plan and the diff, not your reasoning: any
observable change beyond the approved ones? is the old shape still reachable anywhere
(re-find every site)? where is the new code hard to follow? Relay its answer verbatim.

Accept only if both hold over the whole run:
- **Less code** — prod and test lines counted **apart**, from `M0` to a final mark (raw
  counts; non-blank non-comment with cloc / tokei / scc over the before/after files if the repo
  has one). Denser is not smaller.
- **Quality no worse** — existing tests pass and none guarding behaviour was deleted unless
  shown subsumed; invariant tests failed before and pass after; nothing on `axes.md`'s
  never-simplify list removed; the reviewer found no unapproved change; no new cycle, no
  added ④ complexity, no new import of another module's internals — checked mechanically:
  save cg `maps` (JSON) for the touched directories before the first edit and again at the
  end, and compare `cycles`, `backEdges`, `outsideImports` and each touched function's
  `complexity`. A rise is reported with the function, even when every test passes.

Quality ✗ → not accepted, whatever it saved: fix or undo. Lines rising with quality held is
acceptable only when the report says what the lines buy.

````
## rf fix: #<n>, #<m>
Prod −a/+b · tests −c/+d · quality: tests ✓ invariants ✓ guards ✓ reviewer ✓ measures ✓
<per finding: what changed · sites done/left/excluded · the count that matters, e.g. 3 ways → 1>
Verified: <command → result> · Reviewer: <verbatim> · Left behind: <trigger> · Bugs seen: <…>
````

Never commit, open a worktree or hand editing to a subagent unless the engineer asks.
