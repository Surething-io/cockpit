/** Help for `cockpit codegraph` — rendered by ../help.mjs. */

const FILE = ['--file PATH', 'which file, when the name is defined in more than one (else exit 2)'];
const TESTS = [
  ['--include-tests', 'keep test files (left out by default: *.test.*, __tests__/, tests/,'],
  ['', 'test_*.py, *_test.go; a Next.js route under app/**/test/ is not a test)'],
  ['--test GLOB', 'also a test (repeatable); --not-test GLOB: never one, wins (repeatable)'],
  ['--explain-tests', 'list each left-out file and the rule that matched (stderr)'],
];
const PATH = ['--path DIR', 'project-relative directory, with its descendants (default: the project)'];

export const notes = [
  'Coordinates only: where things are and how they connect — read the code itself afterwards.',
  'Rows are TAB-separated. Diagnostics go to stderr as `# …` lines, before the rows:',
  '`# ambiguousIn: <files>` (pass --file), `# degraded: <reason>`, `# tests left out: N`.',
  'edges, maps, clones and crap forward every flag to their endpoint (--min-lines → minLines,',
  '@file → the file\'s text) and print its JSON.',
];
export const exit = 'Exit: 0 output · 1 empty result · 2 usage / 4xx / ambiguous · 3 server unreachable';

export const verbs = {
  search: {
    args: '<query> [--limit N=50] [--offset N] [--path DIR] [--include-literals] [test flags]',
    about: [
      'Symbols by name and files by path, folding case and separators (get_code_index finds',
      'getCodeIndex). Ranked: exact, normalized exact, prefix, substring.',
    ],
    flags: [
      ['--limit N', 'per category (default 50, max 500)'],
      ['--offset N', 'skip the best N per category (the next page; stderr prints the command)'],
      PATH,
      ['--include-literals', 'also identifier-shaped string literals (tool / event / route names)'],
      ...TESTS,
    ],
    output: 'sym  <file>:<line>  <kind>  <qname>  ·  file  <file>  ·  literal  <file>:<line>  <value>',
    examples: ['codegraph search get_code_index --path packages/feature --limit 5'],
  },
  symbols: {
    args: '[--path DIR] [--kind KINDS] [--exclude GLOB]… [--summary] [--include-synthetic] [test flags]',
    about: ['Every matching symbol of the indexed project, no count cap (files over 2 MiB and',
      'minified bundles are skipped; JSON excludedFiles lists them).'],
    flags: [
      PATH,
      ['--kind KINDS', 'function,method,class,interface,type,enum,const,unknown or all (default'],
      ['', 'function,method; repeatable)'],
      ['--exclude GLOB', 'project-relative glob to leave out, e.g. \'**/generated/**\' (repeatable)'],
      ['--summary', 'counts by kind and by child directory, no symbol list'],
      ['--include-synthetic', 'also UI display blocks (__imports__, __code_*)'],
      ...TESTS,
    ],
    output: '<file>:<startLine>-<endLine>  <kind>  <qname>   (stderr `# incomplete` when capped)',
    examples: [`codegraph symbols --path src --exclude '**/generated/**' --json`],
  },
  callers: {
    args: '<qname> [--file PATH]',
    about: ['Direct callers (one hop); `impact` for transitive ones.'],
    flags: [FILE],
    output: '<file>:<declLine>  <callerQname>  [<callLine>,…]',
  },
  callees: {
    args: '<qname> [--file PATH]',
    about: ['What it calls directly — `callers` in the other direction.'],
    flags: [FILE],
    output: '<file>:<declLine>  <calleeQname>  [<callLine>,…]',
  },
  impact: {
    args: '<qname> [--file PATH] [--depth N=2]',
    about: ['Transitive callers, breadth first, capped at 500 nodes (stderr says when).'],
    flags: [FILE, ['--depth N', 'hops (1-5, default 2)']],
    output: 'd=<depth>  <file>:<declLine>  <qname>',
  },
  file: {
    args: '<path>',
    about: ['What is in a file — e.g. to pick a qname for callers / related.'],
    output: '<kind>  <startLine>-<endLine>  <qname>   (--json: the tree)',
  },
  coedit: {
    args: '<path> [--commits N=100]',
    about: ['Files edited together with <path> in git history — coupling the call graph cannot',
      'see (parallel registries, sibling docs). Squash-merged projects fall back to merges.'],
    flags: [['--commits N', 'how far back (default 100, max 1000)']],
    output: '<cooccur>/<total>  <file>  (history)   ·   -  <file>  (uncommitted now)',
  },
  related: {
    args: '<qname> [--file PATH] [--top N=10] [--include all|structural|coedit]',
    about: ['Callers, callees and frequent co-edits in one ranked list.'],
    flags: [FILE, ['--top N', 'how many (1-30, default 10)'], ['--include K', 'structural = callers/callees, coedit = co-edits only (default all)']],
    output: '<score>  <file>:<declLine>  <qname>  <caller,callee,frequent-coedit>',
  },
  affected: {
    args: '<files…> | --stdin [--depth N=10] [--filter GLOB] [--as-cmd RUNNER] [--include-all]',
    about: ['Test files that reach the inputs through imports — recall first (may over-include);',
      'for selective CI runs.'],
    flags: [
      ['--stdin', 'read the file list from stdin (pairs with git diff --name-only)'],
      ['--depth N', 'import hops (1-20, default 10)'],
      ['--filter GLOB', 'only tests matching GLOB (one runner\'s language)'],
      ['--as-cmd RUNNER', 'one shell command: RUNNER "a" "b" … (jest, "vitest run", "pytest -v")'],
      ['--include-all', 'also the non-test files affected (JSON only)'],
      ['--test GLOB', 'also a test (repeatable); --not-test GLOB: never one (repeatable)'],
    ],
    output: 'one test path per line, sorted (or the --as-cmd command)',
    exit: 'Exit: 0 tests printed · 1 none affected · 2 usage · 3 server unreachable',
    examples: ['$ git diff --name-only main | cockpit codegraph affected --stdin --as-cmd "vitest run"'],
  },
  edges: {
    args: '[DIR | --path DIR] [test flags]',
    about: ['Every import and call edge between the files of a directory, with the symbols that',
      'carry it.'],
    flags: [PATH, ...TESTS],
    output: 'the endpoint\'s JSON',
  },
  maps: {
    args: '[DIR | --path DIR] [--layers @layers.json] [--reach] [--format markdown] [test flags]',
    about: ['Modules, their dependencies and cycles, public APIs, and hotspots (complexity, the',
      'functions that write each state) of a directory.'],
    flags: [
      PATH,
      ['--layers @FILE', 'declared layering {"order":[…],"layers":{name:[globs]}} (@ reads the file)'],
      ['--reach', 'also multi-hop entry → write paths (a lead: the call graph is incomplete)'],
      ['--format markdown', 'a readable report instead of JSON'],
      ...TESTS,
    ],
    output: 'the endpoint\'s JSON (or markdown)',
  },
  clones: {
    args: '[DIR | --path DIR] [--threshold X] [--min-lines N] [--min-nodes N] [--limit N] [--offset N]',
    about: ['Groups of near-identical code.'],
    flags: [
      PATH,
      ['--threshold X', 'similarity 0.5-1 (default 0.82)'],
      ['--min-lines N', 'smallest fragment, in lines (default 4)'],
      ['--min-nodes N', 'smallest fragment, in syntax nodes (default 20)'],
      ['--limit N', 'groups per page (default 100)'],
      ['--offset N', 'the next page (stderr prints the command)'],
      ...TESTS,
    ],
    output: 'JSON: groups, total, truncated, next',
  },
  crap: {
    args: '[DIR | --path DIR] [--coverage lcov.info]… [--limit N] [--offset N]',
    about: ['CRAP score (CC² × (1 − coverage)³ + CC) per function, worst first.'],
    flags: [
      PATH,
      ['--coverage FILE', 'LCOV or Go coverprofile (repeatable; default: the usual report locations;'],
      ['', 'no report → complexity only). Never runs tests'],
      ['--limit N', 'functions per page (default 100)'],
      ['--offset N', 'the next page (stderr prints the command)'],
      ...TESTS,
    ],
    output: 'JSON: functions, total, truncated, next',
  },
};
