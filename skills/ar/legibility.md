# ar legibility — the structure tells a reader where things are and what they do

Code exists to be read by a human engineer. Before anyone changes a part, they must find it
and understand it; what the structure hides or misstates they reconstruct by reading
everything, or guess. This dimension asks, at the level of modules, files, entries, exports and
docs: **can a maintainer who did not write this find where a decision lives and see what each
piece does, from the structure alone?**

Line-level readability (a single function's name, nesting, a missing comment) is not this
dimension's finding — note it in coverage as a lead. A finding here is about where things are
and what the structure claims about them. A comment that states a module's or file's role (a
file header, a module doc, a README) is structure and counts; a comment on one function or
statement is line-level and does not.

**Evidence a readability finding needs** — one of the two, cited, **for every claim the
finding makes** (a claim without its own evidence is cut from the finding, not carried by the
others):
1. the code contradicts itself: a comment or doc against the code; a name against what it names
   — names of functions, files, directories and path conventions (`server/`, `utils/`) alike;
   one concept under names the code treats differently;
2. the misreading has already happened: a commit that fixed it, a bug it caused, or code, docs,
   help or other user-facing text in the repo that already acts on the wrong reading. A
   misreading of a different name does not count; code that copies or works around something
   after reading it correctly is not a misreading.
"Several names", "I would name it differently" or "someone might misread this" alone → drop it.

## Look

| Question | cg (reviewer.md "Sources") | git / grep fallback |
|---|---|---|
| Can it be found? | `maps` Modules / Entry points: is each decision reachable by a name a newcomer would search for? `search` the concept's words — do they land on the owner? | list the tree; `rg -l '<concept>'`: one owner or many scattered places |
| Names that misstate | `symbols format=summary` per directory: module / file / export names against what their code does | read the module's entry and its exports |
| Entries | `maps` Entry points: how many hops from a request / command to the code that does the work; registries, re-exports, event hops in between | trace one real request by reading |
| Declared vs visible layering | `maps` Dependencies with the declared `layers.json`: can the layers be read off the directory tree? | compare the docs' layer list with `ls` of the roots |
| Docs vs structure | — | architecture docs, module READMEs and contributor / agent guides the repo declares, against the current tree: modules, flows and names they describe that no longer exist |
| Public surface | `maps` Public API: exports whose parameters or results can only be understood by reading the implementation (bare booleans, `any`, positional bags, overloaded meanings) | read the exported signatures and one caller |

## Ask

- Would a newcomer, given only the directory tree and the export lists, guess where this change
  belongs? Where would they look first, and is it there?
- Does any name (module, file, export, contract) say something other than what it now does?
- How many files must be opened to follow one request from entry to effect — and does each hop
  exist for a second implementation, or only as a pattern?
- Do the repo's own architecture docs still describe the tree that exists?

## Disciplines

Taste is not a finding: "I would name it differently" fails the admission gate. A finding names
the misreading the structure invites and the change that misreading breaks. A convention the
repo declares (even an unusual one) is legible if it is followed everywhere — inconsistency, not
unfamiliarity, is the cost.
