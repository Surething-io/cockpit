/** Help for `cockpit skill` — rendered by ../help.mjs. */

export const exit = 'Exit: 0 ok · 1 no skills · 2 usage · 3 server unreachable';

export const verbs = {
  list: {
    args: '[--long]',
    about: ['Builtin slash commands and the skills registered with Cockpit.'],
    flags: [['--long', 'the full first line of each, and its path']],
    output: 'stderr: `# N skills …`; stdout: one line each: /name and what it does',
  },
};
