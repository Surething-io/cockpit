# tr sandbox — the only place tr runs anything

Open this before your first run. A reviewer that runs from memory of this file — or builds its own
copy with `tar`, `cp` or a script library — produces green that may come from a different tree than
the repo's: extra files collected as tests, an empty `.git`, workspace packages resolved from the
repo. Such a green is reported as tier `run` and is worse than no run at all.

## The invariant

**Every process tr starts — baseline, probe, mutation, red-before-fix — runs inside a sandbox the
script below has verified equal to the repo, against the repo's own test resources.**

- *Equal* means: the files git shows as tracked or untracked-not-ignored are the same set, with the
  same bytes, symlink targets and exec bits; nothing the run can collect is extra; nothing links
  back into the repo's own files. `verify` checks exactly this — it is the gate, not your judgement.
- *The repo's own test resources* means whatever its test setup starts or names for tests
  (ephemeral containers, an in-memory or file database, a test-only URL in its test config). A run
  that would reach a shared or long-lived database, queue or service — or where you cannot tell —
  is not made: every point stays `inferred`, and coverage says why.
- Never in the repo itself, not even an unmodified baseline: runs write caches, build output and
  test databases.

## The script

Write it out of this file mechanically — never retype it:

```bash
SBX="$(node -p 'require("os").tmpdir()')/tr-sandbox.mjs"
node -e 'const s=require("fs").readFileSync(process.argv[1],"utf8");process.stdout.write(s.split(/```js tr-sandbox\r?\n/)[1].split(/\r?\n```/)[0])' \
  {{COCKPIT_DIR}}/skills/tr/sandbox.md > "$SBX"
```

```js tr-sandbox
// tr-sandbox — a copy of a git working tree that provably equals it, for test runs.
// Usage (each prints what it did; exit 1 = refuse / not equal):
//   node tr-sandbox.mjs create  <repo>              → prints <root>; the copy is <root>/tree
//   node tr-sandbox.mjs ignored <root>              → git-ignored paths of the repo (link candidates)
//   node tr-sandbox.mjs link    <root> <rel>...     → link installed dependency dirs into the copy
//   node tr-sandbox.mjs verify  <root>              → copy ≡ repo, or the differences
//   node tr-sandbox.mjs restore <root> <rel>...     → put files back from the repo, then verify
//   node tr-sandbox.mjs rm      <root>
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PREFIX = 'tr-sandbox.';
const die = (msg) => { console.error(`tr-sandbox: ${msg}`); process.exit(1); };
const git = (cwd, args, opts = {}) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', maxBuffer: 1 << 30, ...opts });
const inside = (p, dir) => p === dir || p.startsWith(dir + path.sep);
const exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };

function load(root) {
  const file = path.join(root, 'meta.json');
  if (!exists(file)) die(`${root} is not a tr sandbox`);
  return { ...JSON.parse(fs.readFileSync(file, 'utf8')), root, tree: path.join(root, 'tree') };
}
const save = (m) => fs.writeFileSync(path.join(m.root, 'meta.json'),
  JSON.stringify({ repo: m.repo, links: m.links, unsupported: m.unsupported }, null, 2));

// The equivalence set: files git would show as tracked or untracked-not-ignored, present on disk.
function listed(dir) {
  return git(dir, ['ls-files', '-z', '-co', '--exclude-standard', '--deduplicate'])
    .split('\0').filter(Boolean).filter((f) => exists(path.join(dir, f)));
}

function copyEntry(src, dst) {
  const st = fs.lstatSync(src);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  if (st.isSymbolicLink()) { fs.symlinkSync(fs.readlinkSync(src), dst); return; }
  fs.copyFileSync(src, dst);
  if (process.platform !== 'win32') fs.chmodSync(dst, st.mode & 0o7777);
}

function create(repoArg) {
  if (!repoArg) die('create <repo>');
  const repo = fs.realpathSync.native(git(repoArg, ['rev-parse', '--show-toplevel']).trim());
  const root = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), PREFIX));
  const tree = path.join(root, 'tree');
  const m = { repo, root, tree, links: [], unsupported: [] };
  for (const rel of listed(repo)) {
    if (fs.lstatSync(path.join(repo, rel)).isDirectory()) { m.unsupported.push(rel); continue; } // submodule
    copyEntry(path.join(repo, rel), path.join(tree, rel));
  }
  fs.mkdirSync(tree, { recursive: true });
  // A real repository, so tests that call git see the same file set — never an empty .git.
  const quiet = { stdio: ['ignore', 'ignore', 'pipe'] };
  git(tree, ['init', '-q'], quiet);
  git(tree, ['add', '-A'], quiet);
  git(tree, ['-c', 'user.name=tr-sandbox', '-c', 'user.email=tr-sandbox@localhost',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=' + os.devNull,
    'commit', '-q', '--no-verify', '--allow-empty', '-m', 'tr sandbox'], quiet);
  save(m);
  console.log(root);
  if (m.unsupported.length) console.error(`tr-sandbox: not copied (submodules): ${m.unsupported.join(', ')}`);
}

function ignored(root) {
  const m = load(root);
  process.stdout.write(git(m.repo, ['ls-files', '-o', '-i', '--exclude-standard', '--directory']));
}

// A link that resolves back into the repo's own files (workspace package, path alias) would make
// the run load the repo's code instead of the copy's.
function leaksInto(m, p, installRoot) {
  let real;
  try { real = fs.realpathSync.native(p); } catch { return false; }
  return inside(real, m.repo) && !inside(real, installRoot);
}
function hasLeaks(m, dir, installRoot, depth) {
  for (const e of fs.readdirSync(dir)) {
    const p = path.join(dir, e);
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink() && leaksInto(m, p, installRoot)) return true;
    if (st.isDirectory() && depth > 0 && hasLeaks(m, p, installRoot, depth - 1)) return true;
  }
  return false;
}
function place(m, src, dst, installRoot, depth) {
  const st = fs.lstatSync(src);
  if (st.isSymbolicLink() && leaksInto(m, src, installRoot)) {
    fs.symlinkSync(path.join(m.tree, path.relative(m.repo, fs.realpathSync.native(src))), dst, 'junction');
  } else if (st.isDirectory() && depth > 0 && hasLeaks(m, src, installRoot, depth - 1)) {
    fs.mkdirSync(dst);                       // mirror: a real dir whose entries are links
    for (const e of fs.readdirSync(src)) place(m, path.join(src, e), path.join(dst, e), installRoot, depth - 1);
  } else {
    fs.symlinkSync(src, dst, st.isDirectory() ? 'junction' : 'file');
  }
}
function link(root, rels) {
  const m = load(root);
  if (!rels.length) die('link <root> <rel>...');
  for (const rel of rels) {
    const src = path.join(m.repo, rel);
    const dst = path.join(m.tree, rel);
    if (!exists(src)) die(`${rel}: not in the repo`);
    try { git(m.repo, ['check-ignore', '-q', '--no-index', rel], { stdio: 'ignore' }); }
    catch { die(`${rel}: not git-ignored — only installed dependency dirs are linked; tracked files are copied`); }
    if (exists(dst)) die(`${rel}: already present in the copy`);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    place(m, src, dst, src, 3);
    m.links.push(rel);
    console.log(`linked ${rel}${fs.lstatSync(dst).isSymbolicLink() ? '' : ' (mirrored: links into the repo re-pointed at the copy)'}`);
  }
  save(m);
}

function fingerprint(file) {
  const st = fs.lstatSync(file);
  if (st.isSymbolicLink()) return `link:${fs.readlinkSync(file)}`;
  const exec = process.platform === 'win32' ? '' : (st.mode & 0o111 ? 'x' : '-');
  return `file${exec}:${crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex')}`;
}
function verify(root) {
  const m = load(root);
  const underLink = (rel) => m.links.some((l) => inside(rel, l));
  const want = new Map(listed(m.repo).filter((r) => !m.unsupported.includes(r)).map((r) => [r, path.join(m.repo, r)]));
  const have = new Map(listed(m.tree).filter((r) => !underLink(r)).map((r) => [r, path.join(m.tree, r)]));
  const missing = [...want.keys()].filter((r) => !have.has(r));
  const extra = [...have.keys()].filter((r) => !want.has(r));
  const differ = [...want.keys()].filter((r) => have.has(r) && fingerprint(want.get(r)) !== fingerprint(have.get(r)));
  const leaks = [];
  for (const l of m.links) {
    const p = path.join(m.tree, l);
    if (!exists(p)) { leaks.push(`${l} (link gone)`); continue; }
    if (fs.lstatSync(p).isSymbolicLink() ? leaksInto(m, p, path.join(m.repo, l))
      : hasLeaks(m, p, path.join(m.repo, l), 2)) leaks.push(l);
  }
  for (const [r, p] of have) {
    if (fs.lstatSync(p).isSymbolicLink() && path.isAbsolute(fs.readlinkSync(p)) && leaksInto(m, p, m.tree)) leaks.push(r);
  }
  const report = [['missing from the copy', missing], ['extra in the copy', extra],
    ['content differs', differ], ['resolves into the repo', leaks]].filter(([, xs]) => xs.length);
  if (report.length) {
    for (const [what, xs] of report) {
      console.error(`${what} (${xs.length}): ${xs.slice(0, 20).join(', ')}${xs.length > 20 ? ', …' : ''}`);
    }
    die('copy is NOT equivalent to the repo — fix it or do not run');
  }
  console.log(`verify ok: ${want.size} files identical; links: ${m.links.join(', ') || 'none'}` +
    (m.unsupported.length ? `; not copied: ${m.unsupported.join(', ')}` : ''));
}

function restore(root, rels) {
  const m = load(root);
  for (const rel of rels) {
    const dst = path.join(m.tree, rel);
    if (!inside(dst, m.tree)) die(`${rel}: outside the copy`);
    fs.rmSync(dst, { force: true });
    if (exists(path.join(m.repo, rel))) copyEntry(path.join(m.repo, rel), dst);
  }
  verify(root);
}

function rm(root) {
  const m = load(root);
  const real = fs.realpathSync.native(m.root);
  if (path.dirname(real) !== fs.realpathSync.native(os.tmpdir()) || !path.basename(real).startsWith(PREFIX)) {
    die(`${root}: refusing — not a ${PREFIX}* directory under ${os.tmpdir()}`);
  }
  fs.rmSync(real, { recursive: true, force: true });   // removes links, never their targets
  console.log(`removed ${real}`);
}

const [cmd, root, ...rest] = process.argv.slice(2);
const commands = { create: () => create(root), ignored: () => ignored(root), link: () => link(root, rest),
  verify: () => verify(root), restore: () => restore(root, rest), rm: () => rm(root) };
(commands[cmd] ?? (() => die('create | ignored | link | verify | restore | rm')))();
```

## Procedure

1. `ROOT=$(node "$SBX" create "$REPO")` — the copy is `$ROOT/tree`, itself a git repository with
   the same file set committed once (no history: a test that reads `git log` of the real history
   differs — say so in coverage).
2. **Link installed dependencies, never build output.** `node "$SBX" ignored "$ROOT"` lists the
   repo's git-ignored paths; link only what the toolchain *installed* and the tests need (a package
   dir, a virtualenv, a vendored dependency dir) with `node "$SBX" link "$ROOT" <rel>...` — once per
   install dir, nested ones included. Build output and caches (`dist`, `target`, `.next`, tool
   caches) are never linked: the run rebuilds them inside the copy. A secrets file the baseline
   needs is linked, never copied. `link` mirrors an install dir whose entries point back into the
   repo (workspace packages) so they resolve to the copy.
3. `node "$SBX" verify "$ROOT"` — must print `verify ok`. Anything else: fix the cause (or report
   `no runs: <what verify said>`); never run on an unverified copy.
4. **Command**: the repo's own, narrowed to the tests in question with the runner's own selector —
   e.g. `npx vitest run <file> -t <name>` · `python -m pytest <file>::<test>` ·
   `go test ./<pkg> -run <Name>` · `cargo test <name>` — from `$ROOT/tree`, with a time limit.
5. **Baseline**: unmodified, twice. Not green both times → no runs for these tests; coverage says
   `no runs: baseline <red | flaky>` (a flaky baseline is itself an "Also look" finding).
6. **Isolation probe — before trusting any green.** Make the unit's file in the copy fail to load
   (a syntax error, or an immediate throw / panic / raise at the top) and run the test that claims
   to guard it. It must turn red. Still green means one of two things — find out which:
   - the test never loads that file → an A3 finding (the test doesn't drive the real path);
   - the run still loads the repo's file through something `verify` cannot see (an editable install
     or `.pth` file, an absolute path in a config, an environment variable). Point it at the copy
     and probe again; still leaking → no runs, every point `inferred`, coverage says
     `no runs: <what> resolves from the repo`.
7. **One mutation at a time**: edit the file in the copy, run, record red / green, then
   `node "$SBX" restore "$ROOT" <rel>` — it puts the repo's version back and re-verifies; the next
   mutation starts only after `verify ok`. Red-before-fix: write `git show <base>:<rel>` over the
   copy's file, run, restore the same way.
8. `node "$SBX" rm "$ROOT"` when done, also after a failure. It refuses anything that is not a
   sandbox it created, and removes links, never their targets.

Coverage names: the command, the baseline result, the probe result, the links (and any mirrored),
and every tolerated side effect (a tool cache written inside a linked install dir).
