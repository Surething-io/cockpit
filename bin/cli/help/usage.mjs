/** Help for `cockpit usage` — rendered by ../help.mjs. */

export const notes = ['`cockpit usage` alone is the same as `cockpit usage get`.'];
export const exit = 'Exit: 0 ok · 1 no Claude sessions here · 2 usage · 3 server unreachable';

export const verbs = {
  get: {
    args: '[--days N=7]',
    about: [
      'Token usage read from the Claude transcripts on this machine, in or outside Cockpit.',
      'Other engines are not counted. Counts, not cost, and not what is left of a plan.',
      'One session\'s context: `cockpit session <id> context`.',
    ],
    flags: [['--days N', 'how many active days to show, newest first (default 7)']],
    output: 'totals, tokens per model (all time), then per day (UTC)',
    examples: ['usage --days 30'],
  },
};
