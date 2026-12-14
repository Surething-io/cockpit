// xdr-check v1 — keeps a repo's glossary, decision records and acceptance specs honest.
// Zero dependencies, Node >= 18. Installed by `/xdr` as docs/xdr/check.mjs (a plain copy of this file). No settings:
// everything lives under docs/xdr/ — README.md (index), GLOSSARY.md, pdr/, adr/, acceptance/ (formats.md §7).
//
//   node docs/xdr/check.mjs [check]                    check everything (pre-commit / CI); exit 1 on any problem
//   node docs/xdr/check.mjs affected [--base <ref>]
//                                                 specs whose "# Code:" globs this change touches, their @p0
//                                                 scenarios (⚠ = side effects), and changed tests that guard a
//                                                 decision (named under Verified by / @covered-by)
//   node docs/xdr/check.mjs version
//
// Shape, and the four rules that keep it honest (each one is enforced by the test suite, not by care):
//   LOAD     the only code that touches the outside world. Builds a SNAPSHOT of plain data.
//            · every file read goes through safeRead(), which checks the kind first (no FIFO can block it)
//            · every path becomes a Ref through canon() — one pipeline, no switches: trim → %-decode →
//              control characters rejected → "\" as "/" → resolved → real path (symlinks, case, even a
//              deleted symlink target). Paths are compared only through same(): by real path.
//   SNAPSHOT is passed through JSON before the checks see it — a function, Map or RegExp left in it would
//            not survive, so the checks cannot reach the outside world even by accident.
//   CHECKS   pure functions of the snapshot; no I/O names may appear in that section.
//   MAIN     one exit, finish(): every problem found anywhere is printed, by every command.
// Everything runs inside one guard: whatever was not anticipated becomes one [R-INTERNAL] line.
// Problems are one line each: "[RULE-ID] file: message". Rules: the skill's formats.md §8.
import { execFileSync } from "node:child_process";
import { accessSync, constants, existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, statSync } from "node:fs";
import { dirname, join, posix, relative, resolve, sep } from "node:path";

const VERSION = 1;
const USAGE = "usage: xdr-check [check] | affected [--base <ref>] | version";

// ================================================================ HELPERS (pure)
const oneLine = (s) => String(s).replace(/[\u0000-\u001f\u007f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
const DATE = /\b(\d{4}-\d{2}-\d{2})\b/;
const realDate = (d) => {
  const t = new Date(`${d}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d;
};
const wordRe = (name) => new RegExp(`(?<![\\w$])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w$])`);
// Two Refs name the same file: by real path (symlinks and case folded at load).
const same = (a, b) => !!a && !!b && !a.problem && !b.problem && a.real === b.real;

// glob → RegExp source. ** any depth (also zero dirs), * within a segment, ? one char, {a,b}, a trailing
// "/" means everything below, "./" ignored, "\" read as "/". Throws on malformed braces.
function globSource(glob) {
  let g = glob.trim().replace(/\\/g, "/").replace(/^(\.\/)+/, "");
  let depth = 0;
  for (const ch of g) {
    if (ch === "{") depth++;
    if (ch === "}") depth--;
    if (depth < 0 || depth > 1) throw new Error(`unbalanced or nested braces in ${glob}`);
  }
  if (depth !== 0) throw new Error(`unclosed { in ${glob}`);
  if (g.endsWith("/")) g += "**";
  let re = "";
  for (let i = 0; i < g.length; i++) {
    const ch = g[i];
    if (ch === "*" && g[i + 1] === "*") {
      if (g[i + 2] === "/") { re += "(?:.*/)?"; i += 2; } else { re += ".*"; i += 1; }
    } else if (ch === "*") re += "[^/]*";
    else if (ch === "?") re += "[^/]";
    else if (ch === "{") re += "(?:";
    else if (ch === "}") re += ")";
    else if (ch === ",") re += "|";
    else re += ch.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return `^${re}$`;
}

// Inline Markdown links [text](target), read the same way for every consumer. Fenced blocks are examples;
// a link whose "[" sits inside a code span is an example too. A code span inside a link's target is part
// of the target. Angle-bracket and reference-style links are out of scope (formats.md §8).
function markdownLinks(text) {
  const body = text.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, (m) => m.replace(/[^\n]/g, " "));
  const out = [];
  body.split("\n").forEach((line, i) => {
    const spans = [...line.matchAll(/`[^`\n]*`/g)].map((m) => [m.index, m.index + m[0].length]);
    for (const m of line.matchAll(/\[[^\]\n]*\]\(([^)\s]+)\)/g)) {
      if (spans.some(([a, b]) => m.index >= a && m.index < b)) continue;
      out.push({ raw: m[1], line: i });
    }
  });
  return out;
}

// ================================================================ LOAD (the only I/O)
function load(cmd, base) {
  const problems = [];
  const report = (rule, file, msg) => problems.push(`[${rule}] ${oneLine(file)}: ${oneLine(msg)}`);
  const snap = { problems, records: [], docs: [], specs: [], files: [], index: null, hasGlossary: false };

  let cwd;
  try { cwd = process.cwd(); } catch { report("R-CONFIG", "xdr-check", "the current directory no longer exists"); return snap; }
  let ROOT = null;                                             // the repo is the directory that has docs/xdr/check.mjs
  for (let d = cwd; ; d = dirname(d)) {
    if (existsSync(join(d, "docs", "xdr", "check.mjs"))) { ROOT = d; break; }
    if (dirname(d) === d) break;
  }
  if (!ROOT) { report("R-CONFIG", "xdr-check", "no docs/xdr/check.mjs in this directory or any parent — run /xdr to set this repo up"); return snap; }
  const REAL_ROOT = realpathSync.native(ROOT);
  const toRepo = (abs) => relative(REAL_ROOT, abs).split(sep).join("/");

  // kind of a repo path, without opening it: "file" | "dir" | "special" | "unreadable" | "missing"
  const kindOf = (rel) => {
    let st;
    try { st = statSync(join(ROOT, rel)); } catch { return "missing"; }
    if (st.isDirectory()) return "dir";
    if (!st.isFile()) return "special";
    try { accessSync(join(ROOT, rel), constants.R_OK); } catch { return "unreadable"; }
    return "file";
  };
  // the only file read: kind first, so nothing can block on a FIFO or fail on a directory
  const safeRead = (rel) => {
    const kind = kindOf(rel);
    if (kind !== "file") return { kind };
    return { kind, text: readFileSync(join(ROOT, rel), "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n") };
  };

  // The one canonicaliser. → Ref { raw, lexical, real, kind } or { raw, problem }.
  //   lexical: the repo path as written (normalised) — what globs and git names match
  //   real:    the file it is — symlinks resolved (also when the target was deleted), case folded
  const canon = (raw, { from = "", base: b = "repo" } = {}) => {
    let s = String(raw).trim();
    try { s = decodeURIComponent(s); } catch { return { raw, problem: `${raw}: malformed %-encoding` }; }
    s = s.trim();
    if (!s) return { raw, problem: `${raw}: empty path` };
    if (/[\u0000-\u001f\u007f]/.test(s)) return { raw, problem: `${raw}: contains a control character` };
    s = s.replace(/\\/g, "/");
    const abs = s.startsWith("/") ? join(ROOT, s) : resolve(ROOT, b === "file" ? dirname(from) : "", s);
    const lexical = relative(ROOT, abs).split(sep).join("/") || ".";
    if (lexical === ".." || lexical.startsWith("../")) return { raw, problem: `${raw}: points outside the repo` };
    let real = lexical;
    try { real = toRepo(realpathSync.native(abs)); }
    catch {
      try {                                                    // a symlink whose target is gone: follow it by hand
        if (lstatSync(abs).isSymbolicLink()) real = toRepo(resolve(realpathSync.native(dirname(abs)), readlinkSync(abs)));
      } catch { /* missing parent too: keep lexical */ }
    }
    if (real === ".." || real.startsWith("../")) return { raw, problem: `${raw}: points outside the repo` };
    return { raw, lexical, real, kind: kindOf(lexical) };
  };

  // the layout (formats.md §7): fixed paths, so there is nothing to configure
  if (kindOf(".xdr.json") !== "missing") report("R-CONFIG", ".xdr.json", "is no longer read — everything lives under docs/xdr/ (formats.md §7); remove it");
  const P = {};
  for (const [k, rel, want] of [["glossary", "docs/xdr/GLOSSARY.md", "file"], ["decisions", "docs/xdr", "dir"], ["acceptance", "docs/xdr/acceptance", "dir"],
    ["pdr", "docs/xdr/pdr", "dir"], ["adr", "docs/xdr/adr", "dir"], ["index", "docs/xdr/README.md", "file"]]) {
    const r = canon(rel);
    if (r.kind !== "missing" && r.kind !== want) { report("R-CONFIG", rel, `is a ${r.kind}, not a ${want === "dir" ? "directory" : "file"}`); continue; }
    P[k] = r;
  }
  if (problems.length) return snap;

  const ls = (dirRef, ext) => (dirRef.kind === "dir" ? readdirSync(join(ROOT, dirRef.lexical)).filter((f) => f.endsWith(ext)).sort() : []);
  const sub = (dirRef, name) => canon(posix.join(dirRef.lexical, name));
  const linksOf = (text, from) => markdownLinks(text).map((l) => {
    const target = l.raw.split("#")[0];
    const external = !target || /^[a-z][a-z0-9+.-]*:/i.test(target);
    return { raw: l.raw, line: l.line, external, ref: external ? null : canon(target, { from, base: "file" }) };
  });

  // A test reference (Verified by, @covered-by): one pipeline — canon the path part, then the name.
  const testRef = (raw, from) => {
    let s = String(raw).trim();
    try { s = decodeURIComponent(s); } catch { return { raw, problem: `${raw}: malformed %-encoding` }; }
    const [pathPart, ...rest] = s.split("::");
    const name = rest.length ? rest.join("::").trim() : undefined;
    if (rest.length && !name) return { raw, problem: `${raw}: empty test name after "::"` };
    const r = canon(pathPart, { from });
    if (r.problem) return { raw, problem: r.problem };
    const why = { missing: "does not exist (renamed or deleted?)", dir: "is a directory, not a test file", special: "is not a regular file", unreadable: "is not readable" }[r.kind];
    if (why) return { ...r, raw, name, problem: `${r.lexical} ${why}` };
    const text = safeRead(r.lexical).text ?? "";
    if (name && !wordRe(name).test(text)) return { ...r, raw, name, problem: `${r.lexical} has no "${name}" (renamed or deleted?)` };
    return { ...r, raw, name };
  };
  // Is a backticked token in "Verified by" a reference? Decided after trim + decode, by shape only.
  const isRefToken = (t) => {
    let d = t.trim();
    try { d = decodeURIComponent(d).trim(); } catch { /* testRef will report it */ }
    const path = d.split("::")[0];
    return !!path && !/\s/.test(path) && !path.startsWith("~") && (/[\\/]/.test(path) || d.includes("::"));
  };

  // records
  if (P.decisions) {
    for (const kind of ["PDR", "ADR"]) {
      const dir = sub(P.decisions, kind.toLowerCase());
      if (dir.problem) continue;
      for (const f of ls(dir, ".md")) {
        if (f.startsWith("_")) continue;
        const ref = sub(dir, f);
        const m = f.match(new RegExp(`^${kind}-(\\d{4})-[a-z0-9][a-z0-9-]*\\.md$`));
        const rec = { kind, id: m ? `${kind}-${m[1]}` : null, file: ref.lexical, ref, badName: !m, status: null, unreadable: null, links: [], verified: [] };
        const { kind: k, text } = safeRead(ref.lexical);
        if (text === undefined) rec.unreadable = k;
        else {
          const lines = text.split("\n");
          const nonEmpty = lines.map((l) => l.trim()).filter(Boolean);
          const t = nonEmpty.findIndex((l) => l.startsWith("# "));
          const sm = (t >= 0 ? nonEmpty[t + 1] : undefined)?.match(/^(?:\*\*)?(?:Status|状态)(?:\*\*)?\s*[:：]\s*(?:\*\*)?\s*(.+)$/i);
          rec.status = sm ? sm[1].trim() : null;
          rec.links = linksOf(text, ref.lexical);
          const at = lines.findIndex((l) => /^##\s*(Verified by|怎么验证|验证方式)\s*$/i.test(l.trim()));
          if (at >= 0) {
            for (const l of lines.slice(at + 1)) {
              if (/^##\s/.test(l)) break;
              for (const tm of l.matchAll(/`([^`\n]+)`/g)) if (isRefToken(tm[1])) rec.verified.push(testRef(tm[1], ref.lexical));
            }
          }
        }
        snap.records.push(rec);
      }
    }
  }

  // documents whose links are checked (records carry their own)
  const addDoc = (ref, role) => {
    const { kind, text } = safeRead(ref.lexical);
    snap.docs.push({ file: ref.lexical, role, unreadable: text === undefined ? kind : null, text: text ?? "", links: text === undefined ? [] : linksOf(text, ref.lexical) });
  };
  if (P.glossary && P.glossary.kind !== "missing") { addDoc(P.glossary, "glossary"); snap.hasGlossary = P.glossary.kind === "file"; }
  if (P.decisions) {
    const index = sub(P.decisions, "README.md");
    snap.index = { file: index.lexical, present: index.kind !== "missing" };
    if (index.kind !== "missing") addDoc(index, "index");
  }
  if (P.acceptance) {
    for (const f of ls(P.acceptance, ".md")) addDoc(sub(P.acceptance, f), "doc");
    const reports = sub(P.acceptance, "reports");
    for (const f of ls(reports, ".md")) addDoc(sub(reports, f), "doc");
    for (const f of ls(P.acceptance, ".feature")) {
      const ref = sub(P.acceptance, f);
      const { kind, text } = safeRead(ref.lexical);
      if (text === undefined) { snap.specs.push({ file: ref.lexical, name: f, unreadable: kind }); continue; }
      snap.docs.push({ file: ref.lexical, role: "spec", unreadable: null, text, links: linksOf(text, ref.lexical) });
      snap.specs.push({ file: ref.lexical, name: f, unreadable: null, ...parseSpec(text, ref.lexical, testRef, canon) });
    }
  }

  // tracked files, from git -z (no quoting) when there is git
  const git = (args) => execFileSync("git", ["-c", "core.quotepath=false", ...args], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const z = (s) => s.split("\0").filter(Boolean);
  let names;
  try { names = z(git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"])); }
  catch {
    names = [];
    const walk = (d) => {
      let entries;
      try { entries = readdirSync(join(ROOT, d), { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (e.name === ".git" || e.name === "node_modules") continue;
        const p = d ? `${d}/${e.name}` : e.name;
        if (e.isDirectory()) walk(p); else names.push(p);
      }
    };
    walk("");
  }
  // a file name with a control character cannot become a Ref; it still counts for globs by its name
  snap.files = names.map((n) => { const r = canon(n); return r.problem ? { lexical: n, real: n } : { lexical: r.lexical, real: r.real }; });

  if (cmd === "affected") {
    try {
      const from = base ? git(["merge-base", base, "HEAD"]).trim() : "HEAD";
      const st = z(git(["diff", "--name-status", "-z", "--no-renames", from]));
      snap.changes = [];
      const change = (how, n) => { const r = canon(n); snap.changes.push(r.problem ? { how, lexical: n, real: n } : { how, lexical: r.lexical, real: r.real }); };
      for (let i = 0; i + 1 < st.length; i += 2) change(st[i][0], st[i + 1]);
      for (const n of z(git(["ls-files", "-z", "--others", "--exclude-standard"]))) change("A", n);
      snap.base = base ?? null;
    } catch (e) {
      const why = String(e.stderr || e.message).split("\n").find(Boolean) ?? "git failed";
      report("R-GIT", "xdr-check", `${why.trim()} — affected needs a git repo with at least one commit${base ? ` and a valid --base ${base}` : ""}`);
      snap.gitFailed = true;
    }
  }
  return snap;
}

// Spec text → structure (references resolved through the loader's testRef / canon).
function parseSpec(text, from, testRef, canon) {
  const lines = text.split("\n");
  const head = (re) => {
    const l = lines.find((x) => re.test(x));
    return l === undefined ? undefined : l.replace(/^#[^:：]*[:：]\s*/, "").trim();
  };
  const SCENARIO = /^(Scenario Outline|Scenario Template|Scenario|Example|场景大纲|场景|剧本大纲|剧本)\s*[:：]\s*(.*)$/;
  const EXAMPLES = /^(Examples|Scenarios|例子)\s*[:：]/;
  const scenarios = [];
  let tags = [];
  let current = null;
  for (const raw of lines) {
    const l = raw.trim();
    if (l.startsWith("#")) continue;
    if (l.startsWith("@")) { tags.push(...l.split(/\s+/)); continue; }
    const s = l.match(SCENARIO);
    if (s) { current = { name: s[2], tags, blocks: [] }; scenarios.push(current); tags = []; continue; }
    if (EXAMPLES.test(l)) { if (current) current.blocks.push(tags); tags = []; continue; }
    if (/^(Feature|Background|Rule|功能|背景|规则)\s*[:：]/.test(l)) { tags = []; current = null; }
  }
  for (const sc of scenarios) {
    const all = [...sc.tags, ...sc.blocks.flat()];
    sc.p0 = all.includes("@p0");
    sc.sideEffect = all.includes("@side-effect");
    sc.covered = all.filter((t) => t.startsWith("@covered-by:")).map((t) => testRef(t.slice("@covered-by:".length), from));
  }
  const design = head(/^#\s*Design\s*[:：]/i);
  const code = (head(/^#\s*Code\s*[:：]/i) ?? "").split(/,(?![^{]*\})/).map((x) => x.trim()).filter(Boolean)
    .map((g) => { try { return { glob: g, source: globSource(g) }; } catch (e) { return { glob: g, problem: e.message }; } });
  return { design, designRef: design ? canon(design) : null, code, effects: head(/^#\s*(Side effects|副作用)\s*[:：]/i), scenarios };
}

// ================================================================ CHECKS (pure: the snapshot in, problems out)
const STATE = /^(proposed|accepted|deprecated|提议中|已采纳|已废弃)$/i;
const SUPERSEDED = /^(?:superseded by|已替代|被替代)[\s:：(（]*((?:PDR|ADR)-\d{4})/i;
const LEVEL = /^@p[012]$/;

function check(s, report) {
  const ids = new Map();
  for (const r of s.records) {
    if (r.badName) { report("R-NAME", r.file, `name must be ${r.kind}-NNNN-slug.md (lowercase slug)`); continue; }
    if (ids.has(r.id)) report("R-ID", r.file, `number ${r.id} already used by ${ids.get(r.id)}`);
    else ids.set(r.id, r.file);
  }
  for (const r of s.records) {
    if (r.badName) continue;
    if (r.unreadable) { report("R-STATUS", r.file, `cannot be read (${r.unreadable})`); continue; }
    if (!r.status) report("R-STATUS", r.file, `the line after the title must be "Status: <state> · YYYY-MM-DD"`);
    else {
      const state = r.status.split("·")[0].trim();
      r.date = r.status.match(DATE)?.[1];
      if (!r.date) report("R-STATUS", r.file, `status "${r.status}" has no date (YYYY-MM-DD)`);
      else if (!realDate(r.date)) report("R-STATUS", r.file, `${r.date} is not a calendar date`);
      const sup = state.match(SUPERSEDED);
      if (sup) { if (!ids.has(sup[1].toUpperCase())) report("R-SUPERSEDED", r.file, `superseded by ${sup[1]}, which does not exist`); }
      else if (!STATE.test(state.replace(/[（(].*$/, "").trim())) report("R-STATUS", r.file, `unknown state "${state}" (proposed · accepted · deprecated · superseded by ADR-NNNN)`);
    }
    for (const v of r.verified) if (v.problem) report("R-VERIFIED", r.file, `Verified by: ${v.problem}`);
  }

  const named = s.records.filter((r) => !r.badName);
  if (s.index && !s.index.present && named.length) report("R-INDEX", s.index.file, "missing — it must list every record");
  const indexDoc = s.docs.find((d) => d.role === "index" && !d.unreadable);
  if (indexDoc) {
    const rows = indexDoc.text.split("\n");
    for (const r of named) {
      const hit = indexDoc.links.find((l) => same(l.ref, r.ref));
      if (!hit) { report("R-INDEX", indexDoc.file, `does not link ${r.file}`); continue; }
      const shown = rows[hit.line].match(DATE)?.[1];
      if (!shown) report("R-INDEX-DATE", indexDoc.file, `the row for ${r.id} shows no date`);
      else if (r.date && shown !== r.date) report("R-INDEX-DATE", indexDoc.file, `${r.id} shows ${shown}, the record says ${r.date}`);
    }
  }

  for (const d of [...s.docs, ...s.records.filter((r) => !r.unreadable).map((r) => ({ file: r.file, links: r.links }))]) {
    if (d.unreadable) { report("R-LINK", d.file, `cannot be read (${d.unreadable})`); continue; }
    for (const l of d.links) {
      if (l.external) continue;
      if (l.ref.problem) report("R-LINK", d.file, `broken link ${l.ref.problem}`);
      else if (l.ref.kind === "missing") report("R-LINK", d.file, `broken link ${l.raw}`);
    }
  }

  for (const sp of s.specs) {
    if (sp.unreadable) { report("R-SPEC-HEAD", sp.file, `cannot be read (${sp.unreadable})`); continue; }
    if (!sp.design) report("R-SPEC-HEAD", sp.file, `header needs "# Design: <path>"`);
    else if (sp.designRef.problem || sp.designRef.kind === "missing") report("R-SPEC-HEAD", sp.file, `# Design: ${sp.designRef.problem ?? `${sp.design} does not exist`}`);
    if (!sp.code.length) report("R-SPEC-HEAD", sp.file, `header needs "# Code: <glob>, <glob>"`);
    if (!sp.effects) report("R-SPEC-EFFECTS", sp.file, `header needs "# Side effects: none" or what running it does (orders, messages, writes)`);
    for (const g of sp.code) {
      if (g.problem) report("R-SPEC-GLOB", sp.file, `# Code: ${g.problem}`);
      else if (!s.files.some((f) => new RegExp(g.source).test(f.lexical))) report("R-SPEC-GLOB", sp.file, `# Code: ${g.glob} matches no file (renamed or moved?)`);
    }
    if (!sp.scenarios.length) report("R-SPEC-LEVEL", sp.file, "no Scenario");
    for (const sc of sp.scenarios) {
      const own = sc.tags.filter((t) => LEVEL.test(t));
      const perBlock = sc.blocks.map((b) => b.filter((t) => LEVEL.test(t)).length);
      const ok = (own.length === 1 && perBlock.every((n) => n === 0))
        || (own.length === 0 && perBlock.length > 0 && perBlock.every((n) => n === 1));
      if (!ok) report("R-SPEC-LEVEL", sp.file, `"${sc.name}" needs exactly one of @p0 @p1 @p2 — on the scenario, or on every Examples block`);
      for (const c of sc.covered) if (c.problem) report("R-SPEC-COVERED", sp.file, `"${sc.name}": @covered-by ${c.problem}`);
    }
  }
  return `${s.records.length} records, ${s.specs.length} specs, glossary ${s.hasGlossary ? "present" : "absent"}`;
}

function affected(s) {
  const lines = [];
  const specs = s.specs.filter((sp) => !sp.unreadable);
  let hits = 0;
  for (const sp of specs) {
    const res = sp.code.filter((g) => g.source).map((g) => new RegExp(g.source));
    const touched = s.changes.filter((c) => res.some((r) => r.test(c.lexical))).map((c) => c.lexical);
    if (!touched.length) continue;
    hits++;
    lines.push(`${sp.file}  (${touched.length} changed: ${touched.slice(0, 3).map(oneLine).join(", ")}${touched.length > 3 ? " …" : ""})`);
    for (const sc of sp.scenarios.filter((x) => x.p0)) lines.push(`  @p0 ${sc.sideEffect ? "⚠ side effect " : ""} ${sc.name}`);
  }
  if (!hits) lines.push(`no acceptance spec covers the files changed${s.base ? ` since ${s.base}` : ""}`);
  lines.push("Run nothing with ⚠ without asking: those scenarios act on the real world.");

  // Guarded test files. A guarded file that changed is reported (we do not guess which test inside it
  // changed); a named test that is gone is said so; a file new in this change guards nothing yet.
  const guards = [];
  const add = (ref, who) => {
    if (!ref.lexical) return;
    let g = guards.find((x) => same(x.ref, ref) || x.ref.lexical === ref.lexical);
    if (!g) { g = { ref, names: [], gone: [], records: [], scenarios: {} }; guards.push(g); }
    if (ref.name && !g.names.includes(ref.name)) g.names.push(ref.name);
    if (ref.name && ref.problem && !g.gone.includes(ref.name)) g.gone.push(ref.name);
    if (who.record) { if (!g.records.includes(who.record)) g.records.push(who.record); }
    else (g.scenarios[who.spec] ??= []).push(who.scenario);
  };
  for (const r of s.records) for (const v of r.verified) add(v, { record: r.id });
  for (const sp of specs) for (const sc of sp.scenarios) for (const c of sc.covered) add(c, { spec: sp.name, scenario: sc.name });
  const hit = [];
  for (const c of s.changes) {
    if (c.how === "A") continue;
    const g = guards.find((x) => x.ref.lexical === c.lexical || x.ref.real === c.real || x.ref.real === c.lexical);
    if (g && !hit.some((h) => h.g === g)) hit.push({ c, g });
  }
  if (hit.length) {
    lines.push("", "Tests that guard a decision were changed:");
    const list = (xs, noun) => (xs.length <= 2 ? xs.join(", ") : `${xs.length} ${noun}`);
    for (const { c, g } of hit.sort((a, b) => a.c.lexical.localeCompare(b.c.lexical))) {
      const what = c.how === "D" ? "file deleted"
        : g.gone.length ? `${g.gone.join(", ")} gone`
        : `file edited${g.names.length ? ` (names ${list(g.names, "tests")})` : ""}`;
      const who = [...g.records, ...Object.entries(g.scenarios).map(([f, scs]) => (scs.length === 1 ? `${f} "${scs[0]}"` : `${f} (${scs.length} scenarios)`))];
      lines.push(`  ${oneLine(g.ref.lexical)} — ${what} · guards ${who.join(", ")}`);
    }
    lines.push("Say which record this serves in the commit message; if the rule itself changed, amend the record first.");
  }
  return lines.join("\n");
}

// ================================================================ MAIN (one exit; everything inside one guard)
function finish(problems, { out = "", summary = "", errorCode = 1 } = {}) {
  if (out) console.log(out);
  if (problems.length) {
    console.error(problems.join("\n"));
    console.error(`\nxdr-check v${VERSION}: ${problems.length} problem${problems.length > 1 ? "s" : ""}`);
    return errorCode;
  }
  if (summary) console.log(`xdr-check v${VERSION}: ${summary} — ok`);
  return 0;
}

function main() {
  if (process.env.XDR_CHECK_SELFTEST_THROW) throw new Error("self-test: an error nothing else caught");   // test suite only
  const [cmd = "check", ...rest] = process.argv.slice(2);
  const usage = (msg) => finish([`[R-USAGE] ${oneLine(msg)} — ${USAGE}`], { errorCode: 2 });
  if (!["check", "affected", "version"].includes(cmd)) return usage(`unknown command "${cmd}"`);
  if (cmd !== "affected" && rest.length) return usage(`"${cmd}" takes no arguments`);
  let base;
  if (cmd === "affected" && rest.length) {
    if (rest[0] !== "--base" || rest.length !== 2 || !rest[1] || rest[1].startsWith("-")) return usage("affected takes only --base <ref>");
    base = rest[1];
  }
  if (cmd === "version") { console.log(`xdr-check v${VERSION}`); return 0; }

  const loaded = load(cmd, base);
  const snapshot = JSON.parse(JSON.stringify(loaded));        // plain data only reaches the checks
  const problems = [...snapshot.problems];
  const report = (rule, file, msg) => problems.push(`[${rule}] ${oneLine(file)}: ${oneLine(msg)}`);
  if (snapshot.gitFailed) return finish(problems, { errorCode: 2 });
  if (cmd === "affected") {
    if (problems.length) return finish(problems);              // settings broken: nothing to compute from
    check(snapshot, report);                                   // an unreadable record hides its guards: say so
    return finish(problems, { out: affected(snapshot) });
  }
  if (problems.length && !snapshot.records.length && !snapshot.docs.length && !snapshot.specs.length) return finish(problems);
  const summary = check(snapshot, report);
  return finish(problems, { summary });
}

let code;
try { code = main(); }
catch (e) {
  const where = e && e.path ? e.path : "xdr-check";
  console.error(`[R-INTERNAL] ${oneLine(where)}: ${oneLine(`${e && e.code ? `${e.code} ` : ""}${String((e && e.message) || e).split("\n")[0]}`)}`);
  console.error("This is a bug in xdr-check or an input it does not understand; the check did not complete.");
  code = 2;
}
process.exitCode = code;
