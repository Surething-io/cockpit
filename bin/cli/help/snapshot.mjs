/** Help for `cockpit snapshot` — rendered by ../help.mjs. */

const CWD = ['--cwd DIR', 'project (default: $COCKPIT_CWD, else the current directory)'];

export const notes = [
  'A mark holds uncommitted and untracked work, so a diff between two marks is exactly what',
  'happened in between — whoever\'s git state that is.',
];
export const exit = 'Exit: 0 ok · 1 no changes · 2 usage / rejected · 3 server unreachable';

export const verbs = {
  mark: {
    args: '[LABEL] [--cwd DIR]',
    flags: [CWD],
    output: 'the hash alone (stdout), so `base=$(cockpit snapshot mark)` works',
    examples: ['$ base=$(cockpit snapshot mark "before refactor")'],
  },
  diff: {
    args: '--base HASH [--head HASH] [--file PATH]… [--cwd DIR]',
    flags: [
      ['--base HASH', 'the earlier mark'],
      ['--head HASH', 'the later mark (default: a fresh mark of the tree now)'],
      ['--file PATH', 'only this file (repeatable)'],
      CWD,
    ],
    output: 'stderr: `# N files changed`; stdout: one line per file, or the diff with --file',
    examples: ['snapshot diff --base "$base"', 'snapshot diff --base "$base" --file src/app.ts'],
  },
  restore: {
    args: '--base HASH (--file PATH… | --all) [--cwd DIR]',
    about: [
      'Puts files back as they were at the mark; files created since are deleted. The tree is marked',
      'right before, so restoring the same files from that mark undoes it (marks are kept 7 days).',
    ],
    flags: [
      ['--base HASH', 'the mark to restore from'],
      ['--file PATH', 'this file (repeatable)'],
      ['--all', 'every file changed since the mark — also reverts anyone else\'s edits to them'],
      CWD,
    ],
    output: 'the files restored; stderr: `before HASH`, the mark to undo from',
    examples: ['snapshot restore --base "$base" --file src/app.ts'],
  },
};
