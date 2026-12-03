# rf sources — what each sees, what each misses

No source sees everything. Use the one that fits the lens (`lenses.md`), cross-check
emptiness with another, and say which you used.

| Source | Sees | Blind to | Use it when |
|---|---|---|---|
| **skeleton** (declarations with their lines) | the whole surface at once: same signatures, constants with their literal values, where symbols live | function bodies, local variables, inline code, history, tests (unless included) | you have **no keyword** yet: scanning a module or repo for knowledge written twice at declaration level |
| **cg index** | definitions and callers in every naming style, impact, string literals, co-changed files | aliases, instance methods, dynamic dispatch; empty results are not absence | you have a **symbol**: who calls it, what it reaches, what changes with it |
| **grep / rg** | every spelling and fragment, in every file type, including untracked files | names built at runtime | you have a **word or literal**: data names, flags, literal values, strings |
| **git** | churn, co-change, when and why something appeared or lost its last caller | what the code does now | ranking (churn), accretion, dead-feature evidence (`log -S`) |

In practice the skeleton reliably finds identical constant sets and helps little elsewhere; most problems live in bodies, locals, call edges and history,
where cg, grep and reading are needed. Combine them: skeleton to spot candidates, grep and
cg to confirm and to find every copy, git to rank.

## cg

```bash
B="{{BASE_URL}}/api/projectGraph"   # coordinates only; read startLine..endLine, cite filePath:declLine
curl -fsS "$B/search?cwd=$PWD&q=<NAME>&includeLiterals=true"     # q ignores naming style
curl -fsS "$B/callers?cwd=$PWD&qname=<QNAME>&filePath=<FILE>"    # 1 hop
curl -fsS "$B/impact?cwd=$PWD&qname=<QNAME>&depth=3"             # transitive; truncated:true = partial
curl -fsS "$B/coedit?cwd=$PWD&filePath=<FILE>"                   # co-changed files
curl -fsS "$B/affected?cwd=$PWD&files=<a,b>&depth=10"            # reverse imports + tests
curl -fsSG "$B/symbols" --data-urlencode "cwd=$PWD" --data-urlencode 'path=<DIR>' \
  --data-urlencode 'format=summary'                              # path is a directory
curl -fsSG "$B/edges" --data-urlencode "cwd=$PWD" --data-urlencode 'path=<DIR>'   # imports, calls,
                                                                 # outside importers, complexity per fn
curl -fsSG "$B/maps"  --data-urlencode "cwd=$PWD" --data-urlencode 'path=<DIR>' \
  --data-urlencode 'format=markdown'                             # architecture maps — see "Maps"
curl -fsSG "$B/clones" --data-urlencode "cwd=$PWD" --data-urlencode 'path=<DIR>'  # same-shape
                                                                 # functions, grouped — see "Clones"
curl -fsSG "$B/crap"   --data-urlencode "cwd=$PWD" --data-urlencode 'path=<DIR>'  # complexity,
                                                                 # coverage, CRAP — see "Measures"
```

- `target: null` + `ambiguousIn` (often a same-named mock in a test) → retry with `filePath`.
- Empty `coedit` history for a file with commits → use `git log -- <file>` instead.
- Index unavailable → the other sources; say so.

## Skeleton

Build one from cg `symbols` (`kind=all`, `excludeTests=true`, per directory) and read each
symbol's declaration line from source so typed signatures and literal values show. For a
repo too large to read, keep public declarations only (exports; Python `__all__` or names without a
leading underscore; Go capitalised names) and drop logger / config constants. Look for: identical literal
values, identical parameter + return types, a generic name in a feature-specific file.

## Finding every site

Once a finding names a piece of knowledge, list every place it lives before ranking it: all
spellings (old, new, abbreviations, casings, string form), all file types (code, config,
docs, scripts, tests), dynamic references (string keys, registries, routes). What no source
can see — a name assembled at runtime with no test reaching it — is reported as
**Unverifiable**, never as absent.

## Per language — shapes to grep and read-only checkers

The lenses name concepts; this table is the only place that names syntax. A language not listed:
derive the row from the same three questions, and say which row you improvised.

| Language | Guard / quiet default | Failure swallowed | Read-only "cannot occur" checker |
|---|---|---|---|
| TS / JS | `?.` `??` `\|\| []` `if (!x) return` `typeof x === "string"` | `catch {}`, `catch { return d }`, `.catch(() => d)` | typescript-eslint `no-unnecessary-condition` in report mode, or the compiler API from a scratch script (`tsc --noEmit` only); TS 7 native has no JS API — use an older copy |
| Python | `or {}` `or []` `if not x: return` `.get(k, d)` `getattr(o, n, None)`, duck-typed `hasattr(o, "m")` guards (often there only for an incomplete test fake) | `except: pass`, `except Exception: return None`, `except ImportError` on a declared dependency, `contextlib.suppress` | pyright `reportUnnecessaryComparison` / `reportUnnecessaryIsInstance` (`--outputjson`, writes nothing); mypy `--warn-unreachable --strict-equality --cache-dir=<scratch>` |
| Go | `if x == nil { return }`, zero value returned for a lookup miss | `_ = err`, `if err != nil { return nil, nil }`, error logged and dropped | `staticcheck` (impossible comparisons), the `nilness` analyzer — caches go to `GOCACHE`, outside the repo |
| Rust | `unwrap_or_default()` `.ok()` `if let Some(..)` with no else | `let _ = result;`, `.ok();` on a write | none read-only — clippy builds; use an existing CI report |
| Java / Kotlin / C# | `if (x == null) return`, `?:` `?.`, `Optional.orElse(null)` | `catch (Exception e) {}` | none read-only — analyzers compile; use existing CI or IDE reports |

**A read-only checker is the one exception to "no builds or linters"** (SKILL.md P5), because
reading finds guards only in files you open, and the costliest masked failures tend to sit in old
code nobody opens. Allowed: a checker the repo declares (dev dependencies, CI,
config file) or one already installed on the machine — the repo need not declare it — in report
mode, nothing written inside the target (no `--fix`, no emit, caches in scratch or outside the repo).
Not allowed: installing a checker, building, anything that writes `target/`, `build/`, `.mypy_cache`
or `.tsbuildinfo` in the repo. Not available → fall back to reading and say "types not checked".

A type is evidence only where it is trustworthy: SDK and generated client types, schema `NOT NULL`,
the project's own return types — yes; casts, hand-typed raw-SQL rows, external JSON, dynamic
`dict` / `any`, library stubs that lie — no. Group hits by where the value comes from and triage each
group; never report the raw count. Pair the checker with a grep for the "failure swallowed" column.

## Maps — mechanical architecture of a scope

```bash
curl -fsSG "{{BASE_URL}}/api/projectGraph/maps" --data-urlencode "cwd=$PWD" --data-urlencode 'path=<DIR>' \
  --data-urlencode "layers=$(cat <scratch>/layers.json)" --data-urlencode 'format=markdown' \
  > <scratch>/maps.md                                       # seconds; omit format for JSON
```

A cg query, so any language cg parses (TS / JS / Python / Go / Rust); it reads source only to match
its entry and write pattern tables, with comments blanked first. It states only what syntax settles
and gives every item its definition site (`file:line`); go deeper from there with cg `callers` /
`callees` and grep — it does not follow calls beyond one hop. **Before calling it, write
`layers.json` from the repo's declared layering** (its rule files, architecture docs) — outermost
first, globs per layer, and which layers must be pure. The layers are whatever the repo declares, not
a web stack — a library's public API → internals, a UI's components → state → API client, a
pipeline's stages. Without `layers` nothing is guessed: dependencies are drawn between modules
(folders) with no order, so there are no back edges or pure layers to report (the output says which
it used):

```json
{ "order": ["entry", "service", "persistence"],
  "layers": { "entry": ["src/routes/**", "src/cli/**"], "persistence": ["src/db/**", "**/*repository*"] },
  "pure": ["util"] }
```

Outside in, five sections:
- **Modules** — packages (folders with `package.json` / `pyproject.toml` / `setup.py` / `go.mod` /
  `Cargo.toml`), then folders; one holding more than 40% of the files is split into its
  sub-folders. Files, entry points and writer functions per module.
- **Entry points** — decorated handlers (the path evaluated when it is string literals and
  constants syntax proves — a JS/TS module `const`, a Python module-level name used nowhere but in
  decorators — joined by `+`; otherwise the handler name and the path expression), router
  registrations, Next.js `route.ts` method exports (URL from the route directory, resolved
  through `export … from` / `export *` chains and `= makeRoute(…)` values; a route outside `path`
  counts when the whole call graph takes it into `path`; not seen: Pages Router `pages/api`,
  CommonJS routes, wildcard exports that resolve to two definitions, several handlers declared on
  ONE line), event `case` dispatch, program `main` — each with its handler and the functions it
  calls directly (exact calls only).
- **Dependencies** — imports between declared layers (back edges up the order, pure layers
  importing others or writing) or, without `layers`, between modules; **import cycles** (a set of
  files reaching each other, not a path — look for the edges); fan-in / fan-out; who outside the
  scope imports which files. Type-only imports count as imports.
- **Public API** — per module, the names other modules import or re-export from it, most imported first, with
  their definitions; `private` marks a `_name` imported from outside (a leaked internal).
- **Hotspots** — the most complex functions, and each state ← the functions whose bodies write it
  (markdown caps long lists; JSON `states` has them all). File writes are grouped by kind, not
  path, so "several writers" of one file-write call may be several files.

`reach=true` adds multi-hop entry → write paths. A lead, never complete: the call graph misses calls
on receivers whose type is unknown (`self.repo.save()`, most method calls in object-heavy code),
dynamic dispatch and callbacks passed as values, and does not follow branches — a missing path
proves nothing. In TS/JS a call edge is exact only when it is provable from the source (a plain or
imported call no local binding shadows, `this.m()` on a top-level class or object, `imp.m()` on an
unshadowed import; a type-only import binds no value, so nothing is called through it); a call
whose receiver type is unknown (locals, `this.x.m()`, `make().m()`, `super.m()`, code under `with`
/ `eval`) is matched to same-named methods in its file and marked: `~>` in a path, `byNameHops` in
JSON, `~` after an entry and `(N by name only)` / `entriesByName` where reaches are counted — a lead
to confirm by reading that hop, never a fact. Shadowing is decided by a documented binding model
(scopes, every grammar declaration form, `var` hoisting, `with` / direct `eval`); sloppy-JS Annex B
block-function hoisting and unusual `eval` placements are outside it and may resolve inexactly.

Blind to writes outside the pattern table and to entry points registered outside the scope or by a
pattern the table lacks. **No declared layering** → say so in the report, map layers from what the
repo does declare, and treat module dependencies as leads for the reviewer to confirm. And *which
writers write a stale copy* — that open question is the reviewer's. Index unavailable or no indexed
files in scope → "maps skipped".

## Clones — functions with the same shape

cg `clones` groups functions whose syntax trees match once local names, field names and literals
are dropped; called names and operators stay (Jaccard of structural fingerprints, default
`threshold=0.82`, `minLines=4`, `minNodes=20`; tests excluded unless `excludeTests=false`;
`limit` counts groups). Each group lists its members with `filePath:declLine` and `nodes` (size),
strongest and biggest first. TS / JS / Python / Go / Rust.

A group is a lead for lens A, never a finding by itself: read the members and say whether they
are one piece of knowledge (same rules, same reasons to change → `merge`) or two that share a
shape (a template — registration setters, context hooks, one route per provider — say so and
drop it). It cannot see one piece of knowledge written in two shapes; that still needs grep and
reading. A big group of near-copies across sibling directories is also a lead for `move`.

## Measures

Evidence, never the verdict: length (weak), cyclomatic complexity (where it sits and
whether it grows), fan-in (blast radius), fan-out (knows too much), dependency cycles
(strong). Cycles, fan-in / fan-out and per-function cyclomatic complexity: cg `maps` (its Hotspots
list the most complex functions; cg `edges` carries `complexity` on every function), in TS / JS /
Python / Go / Rust. Callbacks that are not symbols count toward their enclosing function. Other
languages: the repo's own tool if installed (`lizard`, PMD …), else count branch keywords as a
labelled `~estimate`.

**CRAP** = CC² × (1 − coverage)³ + CC — complex *and* untested, the code most likely to break
unnoticed (≤ 5 low, 5–30 worth a look, 30+ dangerous). cg `crap` joins the complexity above with
a coverage report that **already exists** — it never runs tests, and neither does a diagnosis:
it looks in the usual places (`coverage/lcov.info`, `lcov.info`, `cover.out`, …) or takes
`coverage=<file>` (repeatable; LCOV or Go coverprofile). No report → complexity only, and the
report says how to get one; `staleFiles` lists sources edited after the report (their lines may
have moved — say so). Coverage means *called by a test*: a function the report records
as never called is 0 (`basis: calls`); the declaration and decorator lines of a multi-line
function run when the module loads and never count. A one-line function's only line is its
definition, so without a call record (Go, or coverage.py, which infers calls from lines) it can
read as covered. Go reports count statements per block, so a Go function reads as `go tool cover -func` does
(`basis: statements`). LCOV carries lines, not columns: two functions on one line can swap
call records. `coverage: null` means the report says nothing about the function, often a
file no test loaded. Report paths: `external` counts dependency sources (node_modules,
site-packages, the cargo registry, the Go module cache), `ambiguous` lists paths that fit
several project files — rerun the report from the project root. Coverage counts what ran, not what was asserted. Fix mode makes
its own reports (`fix.md` §2).
