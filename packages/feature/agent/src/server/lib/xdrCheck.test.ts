/**
 * The /xdr builtin skill ships a check script (skills/xdr/xdr-check.mjs) and documents its rules
 * (skills/xdr/formats.md §8). This suite keeps the two from drifting:
 *
 *   - every rule id the script can report is in the formats.md rule table, and vice versa;
 *   - every rule has at least one fixture that must pass and one that must fail;
 *   - the examples in formats.md, assembled into a repo, pass the check — so the documentation
 *     never teaches a format the script rejects.
 *
 * Why: the first version of the script passed things it claimed to check (tags on an Examples
 * block counted for the next scenario, a renamed test still "matched" by substring, a glob with
 * {a,b} matched nothing and reported no affected spec). Each of those is a fixture below.
 */
import { execFileSync, spawnSync } from 'child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const SKILL = join(__dirname, '../../../../../../skills/xdr');

// A Windows checkout may carry CRLF; every split below is on '\n'.
const FORMATS = readFileSync(join(SKILL, 'formats.md'), 'utf8').replace(/\r\n/g, '\n');
const SCRIPT = readFileSync(join(SKILL, 'xdr-check.mjs'), 'utf8').replace(/\r\n/g, '\n');

// FIFOs, unlinking the cwd, chmod 000 and file names with tabs or quotes are POSIX-only.
const WIN = process.platform === 'win32';

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

type Files = Record<string, string | null>;

const BASE: Files = {
  'docs/xdr/GLOSSARY.md': '# Shop\n\n## Language\n\n**Order**:\nA request to buy.\n_Avoid_: purchase\n',
  'docs/xdr/README.md': '# Decisions\n\n| id | status |\n|---|---|\n| [ADR-0001](adr/ADR-0001-a.md) | accepted 2026-01-01 |\n',
  'docs/xdr/adr/ADR-0001-a.md': '# ADR-0001 A\n\nStatus: accepted · 2026-01-01\n\nBody.\n',
  'docs/design.md': '# design\n',
  'src/a.ts': 'export const a = 1;\n',
  'src/unused.ts': 'export const u = 1;\n',
  'tests/a.test.ts': "it('test_a', () => {});\n",
  'docs/xdr/acceptance/a.feature': [
    '# Design: docs/design.md',
    '# Code: src/**',
    '# Side effects: none',
    'Feature: f',
    '  @p0 @covered-by:tests/a.test.ts::test_a',
    '  Scenario: works',
    '    Then ok',
    '',
  ].join('\n'),
};

function repo(over: Files = {}, opts: { git?: boolean } = {}) {
  const d = mkdtempSync(join(tmpdir(), 'xdr-'));
  dirs.push(d);
  const files = { ...BASE, ...over };
  for (const [p, c] of Object.entries(files)) {
    if (c === null) continue;
    mkdirSync(dirname(join(d, p)), { recursive: true });
    writeFileSync(join(d, p), c);
  }
  mkdirSync(join(d, 'docs/xdr'), { recursive: true });
  writeFileSync(join(d, 'docs/xdr/check.mjs'), SCRIPT);
  if (opts.git) {
    const g = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: d, stdio: 'ignore' });
    g('init', '-q');
    g('add', '-A');
    g('commit', '-qm', 'base');
  }
  return d;
}

function run(d: string, args: string[] = [], cwd = d) {
  const r = spawnSync('node', [join(d, 'docs/xdr/check.mjs'), ...args], { cwd, encoding: 'utf8', timeout: 15_000 });
  return { code: r.status, out: `${r.stdout}${r.stderr}`, timedOut: r.error?.message.includes('ETIMEDOUT') ?? false };
}

const feature = (body: string[], head = ['# Design: docs/design.md', '# Code: src/**', '# Side effects: none']) =>
  [...head, 'Feature: f', ...body, ''].join('\n');

const VERIFIED = (body: string) => `# ADR-0001 A\n\nStatus: accepted · 2026-01-01\n\n## Verified by\n${body}\n\n## Related\n- none\n`;

interface Fixture { rule: string; name: string; files?: Files; expect: 'pass' | 'fail'; cwd?: string }

const FIXTURES: Fixture[] = [
  { rule: 'R-CONFIG', name: 'the docs/xdr/ layout', expect: 'pass' },
  { rule: 'R-CONFIG', name: 'run from a subdirectory finds the root', cwd: 'src', expect: 'pass' },
  { rule: 'R-CONFIG', name: 'a leftover .xdr.json (no longer read)', files: { '.xdr.json': '{"version":1}' }, expect: 'fail' },
  { rule: 'R-CONFIG', name: 'docs/xdr/pdr is a file', files: { 'docs/xdr/pdr': 'x\n' }, expect: 'fail' },

  { rule: 'R-NAME', name: 'NNNN-slug name', expect: 'pass' },
  { rule: 'R-NAME', name: 'short number', files: { 'docs/xdr/adr/ADR-2-x.md': '# x\n\nStatus: accepted · 2026-01-01\n' }, expect: 'fail' },

  { rule: 'R-ID', name: 'unique numbers', expect: 'pass' },
  { rule: 'R-ID', name: 'number used twice', files: { 'docs/xdr/adr/ADR-0001-b.md': '# ADR-0001 B\n\nStatus: accepted · 2026-01-01\n' }, expect: 'fail' },

  { rule: 'R-STATUS', name: 'bold label', files: { 'docs/xdr/adr/ADR-0001-a.md': '# ADR-0001 A\n\n**Status:** accepted · 2026-01-01\n' }, expect: 'pass' },
  { rule: 'R-STATUS', name: 'Chinese tokens', files: { 'docs/xdr/adr/ADR-0001-a.md': '# ADR-0001 A\n\n状态：已采纳 · 2026-01-01 · abc1234\n' }, expect: 'pass' },
  { rule: 'R-STATUS', name: 'no date', files: { 'docs/xdr/adr/ADR-0001-a.md': '# ADR-0001 A\n\nStatus: accepted\n' }, expect: 'fail' },
  { rule: 'R-STATUS', name: 'not a calendar date', files: { 'docs/xdr/adr/ADR-0001-a.md': '# ADR-0001 A\n\nStatus: accepted · 2026-99-99\n' }, expect: 'fail' },
  { rule: 'R-STATUS', name: 'month only', files: { 'docs/xdr/adr/ADR-0001-a.md': '# ADR-0001 A\n\n状态：已采纳 · 2026-10\n' }, expect: 'fail' },
  { rule: 'R-STATUS', name: 'unknown state', files: { 'docs/xdr/adr/ADR-0001-a.md': '# ADR-0001 A\n\nStatus: maybe · 2026-01-01\n' }, expect: 'fail' },
  { rule: 'R-STATUS', name: 'status not right after the title', files: { 'docs/xdr/adr/ADR-0001-a.md': '# ADR-0001 A\n\nIntro.\n\nStatus: accepted · 2026-01-01\n' }, expect: 'fail' },

  { rule: 'R-SUPERSEDED', name: 'successor exists', files: {
    'docs/xdr/adr/ADR-0001-a.md': '# ADR-0001 A\n\n状态：已替代（ADR-0002）· 2026-02-01\n',
    'docs/xdr/adr/ADR-0002-b.md': '# ADR-0002 B\n\nStatus: accepted · 2026-02-01\n',
    'docs/xdr/README.md': '| [ADR-0001](adr/ADR-0001-a.md) | 2026-02-01 |\n| [ADR-0002](adr/ADR-0002-b.md) | 2026-02-01 |\n' }, expect: 'pass' },
  { rule: 'R-SUPERSEDED', name: 'successor missing', files: { 'docs/xdr/adr/ADR-0001-a.md': '# ADR-0001 A\n\nStatus: superseded by ADR-0009 · 2026-01-01\n' }, expect: 'fail' },

  { rule: 'R-INDEX', name: 'link with an anchor counts', files: { 'docs/xdr/README.md': '[ADR-0001](adr/ADR-0001-a.md#top) 2026-01-01\n' }, expect: 'pass' },
  { rule: 'R-INDEX', name: 'repo-root link counts', files: { 'docs/xdr/README.md': '[ADR-0001](/docs/xdr/adr/ADR-0001-a.md) 2026-01-01\n' }, expect: 'pass' },
  { rule: 'R-INDEX', name: 'record not listed', files: { 'docs/xdr/README.md': '# Decisions\n' }, expect: 'fail' },

  { rule: 'R-INDEX-DATE', name: 'row shows the record date', expect: 'pass' },
  { rule: 'R-INDEX-DATE', name: 'row shows no date', files: { 'docs/xdr/README.md': '[ADR-0001](adr/ADR-0001-a.md) accepted\n' }, expect: 'fail' },
  { rule: 'R-INDEX-DATE', name: 'index date differs', files: { 'docs/xdr/README.md': '| [ADR-0001](adr/ADR-0001-a.md) | accepted 2026-02-02 |\n' }, expect: 'fail' },

  { rule: 'R-LINK', name: 'encoded CJK, repo-root and code links', files: {
    'docs/决策.md': 'x\n',
    'docs/xdr/GLOSSARY.md': '# S\n\n[a](../%E5%86%B3%E7%AD%96.md) [b](/docs/design.md) `[c](nope.md)`\n\n~~~\n[d](nope.md)\n~~~\n' }, expect: 'pass' },
  { rule: 'R-LINK', name: 'broken relative link', files: { 'docs/xdr/GLOSSARY.md': '# S\n\n[x](missing.md)\n' }, expect: 'fail' },
  { rule: 'R-LINK', name: 'malformed %-encoding in the index', files: { 'docs/xdr/README.md': '[ADR-0001](adr/ADR-0001-a.md) 2026-01-01 · [x](adr/%ZZ.md)\n' }, expect: 'fail' },
  { rule: 'R-LINK', name: 'broken link in a spec comment', files: { 'docs/xdr/acceptance/a.feature': BASE['docs/xdr/acceptance/a.feature']! + '# see [dead](missing.md)\n' }, expect: 'fail' },
  { rule: 'R-LINK', name: 'broken link in a report', files: { 'docs/xdr/acceptance/reports/2026-01-01-a.md': '# r\n\n[x](../nope.md)\n' }, expect: 'fail' },

  { rule: 'R-VERIFIED', name: 'named test still exists; commands are prose', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `tests/a.test.ts::test_a` · run `npm test` · data in `~/data/x.json`') }, expect: 'pass' },
  { rule: 'R-VERIFIED', name: 'test name with spaces is checked', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED("- `tests/a.test.ts::adds a row`"), 'tests/a.test.ts': "it('adds a row', () => {});\n", 'docs/xdr/acceptance/a.feature': null }, expect: 'pass' },
  { rule: 'R-VERIFIED', name: 'test name with spaces renamed', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED("- `tests/a.test.ts::adds a row`"), 'tests/a.test.ts': "it('adds two rows', () => {});\n", 'docs/xdr/acceptance/a.feature': null }, expect: 'fail' },
  { rule: 'R-VERIFIED', name: 'a test file at the repo root', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `root.test.ts::r1`'), 'root.test.ts': "it('r1', () => {});\n" }, expect: 'pass' },
  { rule: 'R-VERIFIED', name: 'a missing test file at the repo root', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `root.test.ts::r1`') }, expect: 'fail' },
  { rule: 'R-VERIFIED', name: 'names a directory', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `tests/sub::test_a`'), 'tests/sub/x.ts': 'x\n' }, expect: 'fail' },
  { rule: 'R-VERIFIED', name: 'empty name after ::', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `tests/a.test.ts::`') }, expect: 'fail' },
  { rule: 'R-VERIFIED', name: 'Chinese, "+" and backslash paths are references', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `测试/中文.test.ts::t1` · `a+b/x.test.ts::t2` · `win\\\\y.test.ts::t3`'), '测试/中文.test.ts': "it('t1', () => {});\n", 'a+b/x.test.ts': "it('t2', () => {});\n", 'win/y.test.ts': "it('t3', () => {});\n" }, expect: 'pass' },
  { rule: 'R-VERIFIED', name: 'a missing Chinese path is not skipped as prose', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `测试/缺失.test.ts::t1`') }, expect: 'fail' },
  { rule: 'R-VERIFIED', name: 'a missing backslash path is not skipped as prose', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `win\\\\gone.test.ts`') }, expect: 'fail' },
  { rule: 'R-VERIFIED', name: 'named file missing', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `tests/gone.test.ts`') }, expect: 'fail' },
  { rule: 'R-VERIFIED', name: 'named test renamed', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `tests/a.test.ts::test_a`'), 'tests/a.test.ts': "it('test_a2', () => {});\n" }, expect: 'fail' },

  { rule: 'R-SPEC-HEAD', name: 'header complete, file has a BOM and CRLF', files: { 'docs/xdr/acceptance/a.feature': '﻿' + feature(['  @p0', '  Scenario: s', '    Then ok']).replace(/\n/g, '\r\n') }, expect: 'pass' },
  { rule: 'R-SPEC-HEAD', name: 'design doc missing', files: { 'docs/xdr/acceptance/a.feature': feature(['  @p0', '  Scenario: s'], ['# Design: docs/nope.md', '# Code: src/**', '# Side effects: none']) }, expect: 'fail' },
  { rule: 'R-SPEC-HEAD', name: 'no Code line', files: { 'docs/xdr/acceptance/a.feature': feature(['  @p0', '  Scenario: s'], ['# Design: docs/design.md', '# Side effects: none']) }, expect: 'fail' },

  { rule: 'R-SPEC-EFFECTS', name: 'side effects declared', files: { 'docs/xdr/acceptance/a.feature': feature(['  @p0 @side-effect', '  Scenario: s'], ['# Design: docs/design.md', '# Code: src/**', '# Side effects: places one real order']) }, expect: 'pass' },
  { rule: 'R-SPEC-EFFECTS', name: 'side effects not declared', files: { 'docs/xdr/acceptance/a.feature': feature(['  @p0', '  Scenario: s'], ['# Design: docs/design.md', '# Code: src/**']) }, expect: 'fail' },

  { rule: 'R-SPEC-GLOB', name: 'braces, trailing slash and ./', files: { 'docs/xdr/acceptance/a.feature': feature(['  @p0', '  Scenario: s'], ['# Design: docs/design.md', '# Code: src/{a,b}.ts, ./src/, docs/**/design.md', '# Side effects: none']) }, expect: 'pass' },
  { rule: 'R-SPEC-GLOB', name: 'unclosed brace is a problem, not a crash', files: { 'docs/xdr/acceptance/a.feature': feature(['  @p0', '  Scenario: s'], ['# Design: docs/design.md', '# Code: src/{a', '# Side effects: none']) }, expect: 'fail' },
  { rule: 'R-SPEC-GLOB', name: 'glob matches nothing', files: { 'docs/xdr/acceptance/a.feature': feature(['  @p0', '  Scenario: s'], ['# Design: docs/design.md', '# Code: lib/**', '# Side effects: none']) }, expect: 'fail' },
  { rule: 'R-SPEC-GLOB', name: '**/ does not match inside a name', files: { 'docs/xdr/acceptance/a.feature': feature(['  @p0', '  Scenario: s'], ['# Design: docs/design.md', '# Code: src/**/used.ts', '# Side effects: none']) }, expect: 'fail' },

  { rule: 'R-SPEC-LEVEL', name: 'one level per Examples block', files: { 'docs/xdr/acceptance/a.feature': feature([
    '  Scenario Outline: o', '    Then <x>', '    @p0', '    Examples:', '      | x |', '      | 1 |', '    @p1', '    Examples:', '      | x |', '      | 2 |',
    '  @p2', '  Example: e', '    Then ok']) }, expect: 'pass' },
  { rule: 'R-SPEC-LEVEL', name: 'two levels on a scenario', files: { 'docs/xdr/acceptance/a.feature': feature(['  @p0 @p1', '  Scenario: s']) }, expect: 'fail' },
  { rule: 'R-SPEC-LEVEL', name: 'Examples tags do not leak to the next scenario', files: { 'docs/xdr/acceptance/a.feature': feature([
    '  Scenario Outline: o', '    Then <x>', '    @p1', '    Examples:', '      | x |', '      | 1 |', '  Scenario: untagged', '    Then y']) }, expect: 'fail' },
  { rule: 'R-SPEC-LEVEL', name: 'Example keyword is a scenario too', files: { 'docs/xdr/acceptance/a.feature': feature(['  @p0', '  Scenario: s', '  Example: no level']) }, expect: 'fail' },

  { rule: 'R-SPEC-COVERED', name: 'named test exists', expect: 'pass' },
  { rule: 'R-SPEC-COVERED', name: 'file missing', files: { 'tests/a.test.ts': null }, expect: 'fail' },
  { rule: 'R-SPEC-COVERED', name: 'test renamed (old name is a prefix of the new one)', files: { 'tests/a.test.ts': "it('test_a_renamed', () => {});\n" }, expect: 'fail' },
];

// ---------------------------------------------------------------- regression corpus
// Every class of problem five verification rounds found, one or more cases each. These are the
// definition of done for the two structural promises:
//   A — no input makes it crash, hang or pass silently: the answer is ok, or one line per problem with a rule id
//   B — a path means the same thing wherever it is written (config, record, link, index, Verified by,
//       @covered-by, # Design, git output)
const STACK = /\n\s+at .+:\d+:\d+/;
const oneLinePerProblem = (out: string) =>
  out.split('\n').filter((l) => l.trim() && !/^xdr-check v\d+:/.test(l) && !/^(This is a bug|Run nothing|Say which|Tests that guard|  )/.test(l) && !/^(docs|no acceptance)/.test(l))
    .every((l) => /^\[R-[A-Z-]+\] /.test(l));

interface Case { id: string; files?: Files; setup?: (d: string) => void; posixOnly?: true; expect: 'pass' | { rule: string; also?: string } }
const CORPUS: Case[] = [
  // A2 — configured paths must be the right kind of thing
  { id: 'A2 docs/xdr/acceptance is a file', files: { 'docs/xdr/acceptance/a.feature': null, 'docs/xdr/acceptance': 'x\n' }, expect: { rule: 'R-CONFIG' } },
  { id: 'A2 docs/xdr/adr is a file', files: { 'docs/xdr/adr/ADR-0001-a.md': null, 'docs/xdr/README.md': '# D\n', 'docs/xdr/adr': 'x\n' }, expect: { rule: 'R-CONFIG' } },
  { id: 'A2 the glossary is a directory', files: { 'docs/xdr/GLOSSARY.md': null, 'docs/xdr/GLOSSARY.md/x': 'x\n' }, expect: { rule: 'R-CONFIG' } },
  // A5 — special files are not test files, and must not hang
  { id: 'A5 whole-file reference to a FIFO', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `tests/pipe`') }, setup: (d) => execFileSync('mkfifo', [join(d, 'tests/pipe')]), posixOnly: true, expect: { rule: 'R-VERIFIED' } },
  { id: 'A5 named reference to a FIFO', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `tests/pipe::x`') }, setup: (d) => execFileSync('mkfifo', [join(d, 'tests/pipe')]), posixOnly: true, expect: { rule: 'R-VERIFIED' } },
  // A6 — a path with a newline still yields one line per problem
  { id: 'A6 newline inside a link target', files: { 'docs/xdr/GLOSSARY.md': '# S\n\n[x](a%0Ab.md)\n' }, expect: { rule: 'R-LINK' } },
  // A4 — the index and the link check read Markdown the same way: fenced examples are not links
  { id: 'A4 index links a record only inside a fenced example', files: { 'docs/xdr/README.md': '# D\n\n```\n[ADR-0001](adr/ADR-0001-a.md) 2026-01-01\n```\n' }, expect: { rule: 'R-INDEX' } },
  // B1 — encoded separators are decoded before deciding what a token is, the same in every consumer
  { id: 'B1 %5C in Verified by', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `tests%5Cmissing.ts`') }, expect: { rule: 'R-VERIFIED' } },
  { id: 'B1 %2F in Verified by', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `tests%2Fmissing.ts`') }, expect: { rule: 'R-VERIFIED' } },
  { id: 'B1 %5C in @covered-by', files: { 'docs/xdr/acceptance/a.feature': feature(['  @p0 @covered-by:tests%5Cmissing.ts', '  Scenario: s']) }, expect: { rule: 'R-SPEC-COVERED' } },
  { id: 'B1 %2F in # Design', files: { 'docs/xdr/acceptance/a.feature': feature(['  @p0', '  Scenario: s'], ['# Design: docs%2Fnope.md', '# Code: src/**', '# Side effects: none']) }, expect: { rule: 'R-SPEC-HEAD' } },
  { id: 'B1 an existing %5C path is found', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `tests%5Ca.test.ts::test_a`') }, expect: 'pass' },
  // B2 — however a configured path is spelled, it names the same directory
  { id: 'B2 the index links a record as ./adr/…', files: { 'docs/xdr/README.md': '[ADR-0001](./adr/ADR-0001-a.md) 2026-01-01\n' }, expect: 'pass' },
  // B3 — a symlink to a record is that record
  { id: 'B3 index links the record through a symlink', files: { 'docs/xdr/README.md': '[ADR-0001](../../alias.md) 2026-01-01\n' }, setup: (d) => symlinkSync('docs/xdr/adr/ADR-0001-a.md', join(d, 'alias.md')), expect: 'pass' },
  // P1 — a directory whose name starts with ".." is inside the repo
  { id: 'P1 a ..hidden directory', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `..hidden/t.test.ts::t1`'), '..hidden/t.test.ts': "it('t1', () => {});\n" }, expect: 'pass' },
  { id: 'P1 ../ does leave the repo', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `../outside.test.ts::t1`') }, expect: { rule: 'R-VERIFIED' } },

  // Round 5 — each one a place where a path skipped the one canonicaliser, or a check skipped another
  { id: 'R5 leading space before a Verified-by path', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `  tests/missing.test.ts`') }, expect: { rule: 'R-VERIFIED' } },
  { id: 'R5 leading NBSP before a Verified-by path', files: { 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- ` tests/missing.test.ts`') }, expect: { rule: 'R-VERIFIED' } },
  { id: 'R5 %-encoded index link', files: { 'docs/xdr/README.md': '[ADR-0001](%61dr/ADR-0001-a.md) 2026-01-01\n' }, expect: 'pass' },
  { id: 'R5 backslash glob in # Code', files: { 'docs/xdr/acceptance/a.feature': feature(['  @p0', '  Scenario: s'], ['# Design: docs/design.md', '# Code: src\\**', '# Side effects: none']) }, expect: 'pass' },
  { id: 'R5 a code span inside a dead link target', files: { 'docs/xdr/GLOSSARY.md': '# S\n\n[dead](missing`file`.md)\n' }, expect: { rule: 'R-LINK' } },
  { id: 'R5 a link inside a code span is an example', files: { 'docs/xdr/GLOSSARY.md': '# S\n\n`[dead](missing.md)` is how a link looks\n' }, expect: 'pass' },
  { id: 'R5 an unknown state does not skip Verified by', files: { 'docs/xdr/adr/ADR-0001-a.md': '# ADR-0001 A\n\nStatus: maybe · 2026-01-01\n\n## Verified by\n- `tests/gone.test.ts`\n' }, expect: { rule: 'R-STATUS', also: 'R-VERIFIED' } },
  { id: 'R5 the record file is a symlink, the index links it', files: { 'docs/xdr/adr/ADR-0001-a.md': null, 'docs/real/a.md': BASE['docs/xdr/adr/ADR-0001-a.md']! },
    setup: (d) => { mkdirSync(join(d, 'docs/xdr/adr'), { recursive: true }); symlinkSync('../../real/a.md', join(d, 'docs/xdr/adr/ADR-0001-a.md')); }, expect: 'pass' },
  { id: 'R5 the glossary is a FIFO — no hang', setup: (d) => { rmSync(join(d, 'docs/xdr/GLOSSARY.md')); execFileSync('mkfifo', [join(d, 'docs/xdr/GLOSSARY.md')]); }, posixOnly: true, expect: { rule: 'R-CONFIG' } },
  { id: 'R5 a directory named like a record', files: { 'docs/xdr/adr/ADR-0001-a.md': null }, setup: (d) => mkdirSync(join(d, 'docs/xdr/adr/ADR-0001-a.md'), { recursive: true }), expect: { rule: 'R-STATUS' } },
];

describe('regression corpus (verification rounds 1–5)', () => {
  for (const c of CORPUS) {
    it.skipIf(WIN && c.posixOnly)(`${c.id} → ${c.expect === 'pass' ? 'ok' : c.expect.rule}`, () => {
      const d = repo(c.files);
      c.setup?.(d);
      const r = run(d);
      expect(r.timedOut, 'hung').toBe(false);
      expect(r.out).not.toMatch(STACK);
      if (c.expect === 'pass') expect(r.code, r.out).toBe(0);
      else {
        expect(r.code, r.out).toBe(1);
        expect(r.out).toContain(`[${c.expect.rule}]`);
        if (c.expect.also) expect(r.out).toContain(`[${c.expect.also}]`);
        expect(oneLinePerProblem(r.out), r.out).toBe(true);
      }
    });
  }

  it('R5 the index links a record in another letter case (case-insensitive file systems)', () => {
    const d = repo({ 'docs/xdr/README.md': '[ADR-0001](adr/ADR-0001-A.md) 2026-01-01\n' });
    if (!existsSync(join(d, 'docs/xdr/adr/ADR-0001-A.md'))) return;     // case-sensitive: a different file
    expect(run(d).code, run(d).out).toBe(0);
  });

  it('R5 affected keeps the problems the check finds (an unreadable record hides its guards)', () => {
    const d = repo({}, { git: true });
    rmSync(join(d, 'docs/xdr/adr/ADR-0001-a.md'));
    mkdirSync(join(d, 'docs/xdr/adr/ADR-0001-a.md'));
    const r = run(d, ['affected']);
    expect(r.code, r.out).toBe(1);
    expect(r.out).toContain('[R-STATUS]');
  });

  it('R5 a guard reached through a symlink whose target was deleted is still reported', () => {
    const d = repo({ 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `tests/alias.py`'), 'tests/t.py': 'x = 1\n' }, { git: false });
    symlinkSync('t.py', join(d, 'tests/alias.py'));
    const g = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: d, stdio: 'ignore' });
    g('init', '-q'); g('add', '-A'); g('commit', '-qm', 'base');
    rmSync(join(d, 'tests/t.py'));
    expect(run(d, ['affected']).out).toMatch(/tests\/alias\.py — file deleted · guards ADR-0001/);
  });

  it.skipIf(WIN)('A1 the current directory vanished before start → one line, no stack', () => {
    const d = repo();
    const launcher = "const fs=require('fs');const u=require('url');fs.mkdirSync('gone');process.chdir('gone');fs.rmdirSync('../gone');import(u.pathToFileURL(process.argv[1]).href);";
    const r = spawnSync('node', ['-e', launcher, join(d, 'docs/xdr/check.mjs')], { cwd: d, encoding: 'utf8', timeout: 15_000 });
    const out = `${r.stdout}${r.stderr}`;
    expect(out).not.toMatch(STACK);
    expect(out).toMatch(/^\[R-[A-Z-]+\] /m);
    expect(r.status).not.toBe(0);
  });

  describe('G — git output is read without quoting', () => {
    for (const name of WIN ? ['中文.ts'] : ['中文.ts', 'tab\there.ts', 'q"uote.ts']) {
      it(`G1 a changed file named ${JSON.stringify(name)} is seen by affected`, () => {
        const d = repo({ [`src/${name}`]: 'x\n', 'docs/xdr/adr/ADR-0001-a.md': VERIFIED(`- \`src/${name.replace(/\t/g, '%09').replace(/"/g, '%22')}\``) }, { git: true });
        writeFileSync(join(d, 'src', name), 'y\n');
        const out = run(d, ['affected']).out;
        expect(out).toContain('docs/xdr/acceptance/a.feature');           // # Code: src/** covers it
        if (!/[\u0000-\u001f]/.test(name)) expect(out).toMatch(/guards ADR-0001/);   // references reject control characters
      });
    }
  });
});

describe('xdr-check keeps its shape', () => {
  // The four rules in the script's header, enforced here rather than by care. Round 5 found the
  // previous version broke each of them somewhere; these fail the moment one is broken again.
  const section = (from: string, to: string) => SCRIPT.split(`// ${'='.repeat(64)} ${from}`)[1]!.split(`// ${'='.repeat(64)} ${to}`)[0]!;
  it('the checks touch nothing outside the snapshot', () => {
    const checks = section('CHECKS', 'MAIN');
    expect(checks.length).toBeGreaterThan(1000);
    for (const name of ['existsSync', 'statSync', 'lstatSync', 'readFileSync', 'readdirSync', 'realpathSync', 'accessSync', 'readlinkSync', 'execFileSync', 'canon(', 'kindOf(', 'safeRead(', 'testRef(', 'process.'])
      expect(checks, name).not.toContain(name);
    expect(checks, 'paths compare only through same()').not.toMatch(/\.(file|path|raw) === /);
  });
  it('the snapshot is passed through JSON before the checks see it', () => {
    expect(SCRIPT).toMatch(/const snapshot = JSON\.parse\(JSON\.stringify\(loaded\)\)/);
    expect(section('MAIN', 'x')).not.toMatch(/\b(check|affected)\(loaded/);
  });
  it('safeRead is the only file read', () => {
    expect(SCRIPT.match(/readFileSync\(/g)).toHaveLength(1);
    expect(SCRIPT).toMatch(/const safeRead = [\s\S]{0,200}kindOf\(rel\)[\s\S]{0,120}readFileSync\(/);
  });
  it('there is one exit', () => {
    const main = section('MAIN', 'x');
    expect(main.match(/process\.exit(Code)?\b/g)).toHaveLength(1);
    expect(SCRIPT).not.toMatch(/process\.exit\(/);
    expect(SCRIPT.match(/console\.(log|error)\(/g)!.length).toBe(main.match(/console\.(log|error)\(/g)!.length);
  });
});

describe('xdr-check rules', () => {
  for (const f of FIXTURES) {
    it(`${f.rule} · ${f.name} → ${f.expect}`, () => {
      const d = repo(f.files);
      const r = run(d, [], f.cwd ? join(d, f.cwd) : d);
      if (f.expect === 'pass') expect(r).toMatchObject({ code: 0 });
      else {
        expect(r.code).toBe(1);
        expect(r.out).toContain(`[${f.rule}]`);
      }
    });
  }

  it('R-CONFIG · no docs/xdr/check.mjs in the directory or any parent → fail', () => {
    const d = repo();
    const elsewhere = mkdtempSync(join(tmpdir(), 'xdr-none-'));
    dirs.push(elsewhere);
    expect(run(d, [], elsewhere)).toMatchObject({ code: 1, out: expect.stringContaining('[R-CONFIG]') });
  });
});

describe('xdr-check arguments', () => {
  it('R-USAGE · known commands run → pass', () => {
    const d = repo();
    expect(run(d, ['check'])).toMatchObject({ code: 0 });
    expect(run(d, ['version']).out.trim()).toMatch(/^xdr-check v\d+$/);
  });
  for (const args of [['bogus'], ['affected', '--base'], ['affected', '--head', 'x'], ['check', 'extra']]) {
    it(`R-USAGE · ${args.join(' ')} → exit 2 with a usage line`, () => {
      const r = run(repo(), args);
      expect(r.code).toBe(2);
      expect(r.out).toContain('[R-USAGE]');
    });
  }
  it('no input makes it crash: every failing fixture reports a rule id, never a stack trace', () => {
    for (const f of FIXTURES.filter((x) => x.expect === 'fail')) {
      const r = run(repo(f.files));
      expect(r.out, `${f.rule} · ${f.name}`).not.toMatch(/\n\s+at .+:\d+:\d+/);
    }
  }, 60_000);   // spawns the script dozens of times
});

describe('nothing ever crashes', () => {
  const STACK = /\n\s+at .+:\d+:\d+/;

  it('R-INTERNAL · normal runs never report it → pass', () => {
    expect(run(repo()).out).not.toContain('[R-INTERNAL]');
  });

  it('R-INTERNAL · an error nothing else caught becomes one line, exit 2 → fail', () => {
    const d = repo();
    const r = spawnSync('node', [join(d, 'docs/xdr/check.mjs')], { cwd: d, encoding: 'utf8', env: { ...process.env, XDR_CHECK_SELFTEST_THROW: '1' } });
    expect(r.status).toBe(2);
    expect(`${r.stdout}${r.stderr}`).toContain('[R-INTERNAL]');
    expect(`${r.stdout}${r.stderr}`).not.toMatch(STACK);
  });

  // Mutation: break every file of a passing repo in ways nobody listed, one at a time.
  // Whatever the input, the answer is ok or numbered problems — never a stack trace.
  const MUTATIONS: [string, (c: string) => string | 'DIR'][] = [
    ['empty', () => ''],
    ['truncated', (c) => c.slice(0, Math.floor(c.length / 2))],
    ['garbage', () => '\uFEFF# x\r\n[a](%ZZ) [b](/../../x) `a/b::` `::x`\n@covered-by:/:: @p0 @p0\n# Code: {a,{b}\n# Design: %E0%A4\n\u0000\uFFFF Status: \n## Verified by\n- `dir/`\n'],
    ['a directory instead', () => 'DIR'],
  ];
  it('every file of a passing repo, mutated, yields ok or rule ids — never a stack trace', () => {
    const files = Object.keys(BASE).filter((f) => BASE[f] !== null);
    for (const f of files) {
      for (const [label, mutate] of MUTATIONS) {
        const m = mutate(BASE[f]!);
        const d = repo(m === 'DIR' ? { [f]: null } : { [f]: m });
        if (m === 'DIR') { mkdirSync(join(d, f), { recursive: true }); writeFileSync(join(d, f, 'x'), 'x'); }
        const r = run(d);
        expect([0, 1, 2], `${f} · ${label}`).toContain(r.code);
        expect(r.out, `${f} · ${label}`).not.toMatch(STACK);
        if (r.code !== 0) expect(r.out, `${f} · ${label}`).toMatch(/\[R-[A-Z-]+\]/);
      }
    }
  }, 60_000);   // spawns the script dozens of times
});

describe('installing the script', () => {
  // The loader copies script files next to the resolved SKILL.md byte for byte (no placeholder
  // substitution), so installing is a plain copy of the file this suite tests.
  it('ships as a script file the builtin loader copies verbatim', async () => {
    process.env.COCKPIT_ROOT = join(SKILL, '../..');            // the loader reads it at import time
    const mod = await import('./builtinSkills');
    expect(mod.listBuiltinSkillExtras('xdr')).toContain('xdr-check.mjs');
    expect(mod.isBuiltinSkillScript('xdr-check.mjs')).toBe(true);
    expect(mod.readBuiltinSkillExtra('xdr', 'xdr-check.mjs')).toEqual(readFileSync(join(SKILL, 'xdr-check.mjs')));   // raw bytes, not the LF-normalized SCRIPT
  });

  it('a script that is not UTF-8 is read back byte for byte', async () => {
    const root = mkdtempSync(join(tmpdir(), 'xdr-loader-'));
    dirs.push(root);
    mkdirSync(join(root, 'skills/demo'), { recursive: true });
    writeFileSync(join(root, 'skills/demo/SKILL.md'), '---\nname: demo\n---\n');
    const latin1 = Buffer.from([0x23, 0x20, 0x63, 0x61, 0x66, 0xe9, 0x0a]);       // "# café\n" in Latin-1
    writeFileSync(join(root, 'skills/demo/x.py'), latin1);
    vi.resetModules();
    process.env.COCKPIT_ROOT = root;
    const mod = await import('./builtinSkills');
    expect(mod.readBuiltinSkillExtra('demo', 'x.py')).toEqual(latin1);
    vi.resetModules();
  });
});

describe('xdr-check affected', () => {
  it('R-GIT · lists the spec and its @p0 scenarios, marks side effects → pass', () => {
    const d = repo({ 'docs/xdr/acceptance/a.feature': feature(['  Scenario Outline: o', '    Then <x>', '    @p0 @side-effect', '    Examples:', '      | x |', '      | 1 |']) }, { git: true });
    writeFileSync(join(d, 'src/a.ts'), 'export const a = 2;\n');
    const r = run(d, ['affected']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('docs/xdr/acceptance/a.feature');
    expect(r.out).toMatch(/@p0 ⚠ side effect\s+o/);
  });

  it.skipIf(WIN)('R-VERIFIED · an unreadable test file is a problem, not a pass', () => {
    const d = repo({ 'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `tests/a.test.ts`') });
    chmodSync(join(d, 'tests/a.test.ts'), 0o000);
    try {
      const r = run(d);
      if (process.getuid?.() === 0) return;                    // root reads everything; nothing to prove
      expect(r.code).toBe(1);
      expect(r.out).toContain('[R-VERIFIED]');
      expect(r.out).toContain('not readable');
    } finally { chmodSync(join(d, 'tests/a.test.ts'), 0o644); }
  });

  describe('tests that guard a decision', () => {
    // We do not guess which test inside a file changed (four rounds of layouts — comments, unindented
    // tests, multi-line titles — made every guess miss real edits). A guarded file that changed is
    // reported; a named test that disappeared is said so; a file new in this change guards nothing yet.
    const TESTS = "def test_a():\n    assert 1\n\ndef test_b():\n    assert 2\n";
    const guarded = () => repo({
      'docs/xdr/adr/ADR-0001-a.md': VERIFIED('- `tests/t.py::test_a`'),
      'tests/t.py': TESTS,
    }, { git: true });
    const section = (out: string) => out.split('Tests that guard a decision were changed:')[1] ?? '';

    for (const [label, edit] of [
      ['the named test changed', TESTS.replace('assert 1', 'assert True')],
      ['another test in the same file changed', TESTS.replace('assert 2', 'assert 3')],
      ['a test was added next to it', TESTS + '\ndef test_c():\n    assert 4\n'],
      ['a comment repeats the name, the test changed', '# test_a\nx = 0\n' + TESTS.replace('assert 1', 'assert 0')],
    ] as const) {
      it(`R-GIT · ${label} → the file is reported with the record it guards`, () => {
        const d = guarded();
        writeFileSync(join(d, 'tests/t.py'), edit);
        expect(section(run(d, ['affected']).out)).toMatch(/tests\/t\.py — file edited \(names test_a\) · guards ADR-0001/);
      });
    }

    it('R-GIT · the named test disappeared → said so', () => {
      const d = guarded();
      writeFileSync(join(d, 'tests/t.py'), TESTS.replace('test_a', 'test_renamed'));
      expect(section(run(d, ['affected']).out)).toMatch(/tests\/t\.py — test_a gone · guards ADR-0001/);
    });

    it('R-GIT · deleting the file is reported', () => {
      const d = guarded();
      rmSync(join(d, 'tests/t.py'));
      expect(section(run(d, ['affected']).out)).toMatch(/tests\/t\.py — file deleted · guards ADR-0001/);
    });

    it('R-GIT · a guarded file that is new in this change is not reported', () => {
      const d = repo({}, { git: true });
      writeFileSync(join(d, 'docs/xdr/adr/ADR-0001-a.md'), VERIFIED('- `tests/new.py`'));
      writeFileSync(join(d, 'tests/new.py'), 'x = 1\n');
      expect(run(d, ['affected']).out).not.toContain('Tests that guard a decision');
    });
  });

  it('R-GIT · unknown --base → one-line error, exit 2', () => {
    const d = repo({}, { git: true });
    expect(run(d, ['affected', '--base', 'nope'])).toMatchObject({ code: 2, out: expect.stringContaining('[R-GIT]') });
  });
});

describe('xdr-check and formats.md stay in step', () => {
  const documented = new Set([...FORMATS.matchAll(/^\| `(R-[A-Z-]+)` \|/gm)].map((m) => m[1]));
  const emitted = new Set([...SCRIPT.matchAll(/(?:report\("|\[)(R-[A-Z-]+)/g)].map((m) => m[1]));

  it('every rule the script reports is documented in formats.md §8, and vice versa', () => {
    expect([...documented].sort()).toEqual([...emitted].sort());
  });

  it('every documented rule has a passing and a failing fixture', () => {
    const covered = (want: string) => new Set([
      ...FIXTURES.filter((f) => f.expect === want).map((f) => f.rule),
      'R-GIT', // the affected suite has both directions for R-GIT
      'R-USAGE', // the arguments suite has both directions for R-USAGE
      'R-INTERNAL', // the "nothing ever crashes" suite has both directions
      ...(want === 'fail' ? ['R-CONFIG'] : []),
    ]);
    for (const r of documented) {
      expect(covered('pass').has(r), `${r} has no passing fixture`).toBe(true);
      expect(covered('fail').has(r), `${r} has no failing fixture`).toBe(true);
    }
  });

  it('the first line of the script states its version', () => {
    const v = SCRIPT.match(/const VERSION = (\d+)/)![1];
    expect(SCRIPT.split('\n')[0]).toContain(`xdr-check v${v}`);
  });

  it('the Cockpit examples in formats.md pass the check', () => {
    const block = (lang: string, starts: string) => {
      const m = FORMATS.split('```' + lang + '\n').slice(1).map((b) => b.split('\n```')[0]).find((b) => b.startsWith(starts));
      if (!m) throw new Error(`formats.md has no ${lang} example starting "${starts}"`);
      return m + '\n';
    };
    const lib = 'packages/feature/agent/src/server/lib';
    const d = repo({
      'docs/xdr/GLOSSARY.md': block('markdown', '# Cockpit'),
      'docs/xdr/pdr/PDR-0001-user-skill-overrides-builtin.md': block('markdown', '# PDR-0001'),
      'docs/xdr/adr/ADR-0001-a.md': null,
      'docs/xdr/adr/ADR-0001-skills-directory-is-the-registry.md': block('markdown', '# ADR-0001'),
      'docs/xdr/README.md': block('markdown', '# Decisions'),
      'docs/xdr/acceptance/a.feature': null,
      'docs/xdr/acceptance/builtin-commands.feature': block('gherkin', '# Design:'),
      'docs/xdr/acceptance/reports/2026-08-30-builtin-commands.md': block('markdown', '# Acceptance: builtin-commands'),
      'skills/demo/SKILL.md': '---\nname: demo\n---\n',
      [`${lib}/slashCommands.ts`]: 'export {};\n',
      [`${lib}/builtinSkills.test.ts`]: 'x\n',
      [`${lib}/slashCommands.test.ts`]: 'x\n',
    });
    const r = run(d);
    expect(r.code, r.out).toBe(0);
  });
});
