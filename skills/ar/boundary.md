# ar boundary — change coupling (what changes together lives together)

Two diseases: **shotgun surgery** (one logical change edits N modules → cut too fine) and
**divergent change** (one module edited for N unrelated reasons → too coarse).

The truth of a boundary is **co-change**, not whether things look related. Cross-boundary
co-change is a false boundary; in-boundary co-change is cohesion. An import is the static
projection of a leak, co-change the dynamic one. **Co-change with no import is hidden coupling,
the most dangerous**: changing A breaks B and nobody can see the line.

## Look

| Question | cg (reviewer.md "Sources") | git / grep fallback |
|---|---|---|
| Hidden coupling | `coedit` on each scope file (the brief's Mode line, "co-change"): a high-`probability` partner outside the scope and absent from its `affected` / `edges` imports | `git log --since="6 months ago" --format=@%H --name-only -- <file>`, count partners |
| Blast radius | `affected` on the scope files: how many modules transitively import them; did the scope make a file more central? | `rg` the import paths |
| Leaks and cycles | `maps` Dependencies: back edges vs the declared order, outside importers reaching internals, cycles touching the scope; Public API: `private` names imported from outside | `git diff <base>... \| rg '^\+.*(import\|from\|require)'` |
| Module span (change) | — | `git diff --name-only <base>... \| rg -o '<MODROOT>/([^/]+)' -r '$1' \| sort -u`; ≥ 3 → lead |
| Concept scatter | `search … includeLiterals=true` on the concern's names and keys; `clones` across modules | `git grep -liE '<concern words>'`, count modules |

Repo audit adds the module co-change matrix (`<DEPTH>` = where the module name sits in the path;
drop formatting-only commits):

```bash
git log --since="6 months ago" --pretty=format:'@%H' --name-only \
  | awk '/^@/{c=$0;next} NF{n=split($0,a,"/"); m=a[<DEPTH>]; if(m) seen[c][m]=1}
         END{for(co in seen){k=asorti(seen[co],s); for(i=1;i<=k;i++)for(j=i+1;j<=k;j++)pair[s[i]" × "s[j]]++}
             for(p in pair) if(pair[p]>=5) print pair[p], p}' | sort -rn
```

**Concept scatter** is co-change's blind spot: one responsibility copied into several modules
that drift and so *stop* changing together. A clone group is a lead, not a finding — read the
members and say whether they are one piece of knowledge or a template that only shares a shape.

## Ask

- Would the *next* sibling (provider, integration, channel, language) have to copy this into
  the same N places? Count them.
- Does a module reach into another's internals (repository, private types, payloads) instead of
  its public entry? Is there a cycle, dynamic imports included?
- Did a type or constant land in a shared hot file only one feature needs?
- Does code under one runtime's directory (server, client) actually run in the other?

## Disciplines

Cross-cutting infrastructure (logging, auth middleware) co-changes by nature — separate business
coupling from infrastructure coupling first. A new module has no history: say "unverifiable",
never "boundary healthy".
