/** Help for `cockpit connection` — rendered by ../help.mjs. */

export const notes = [
  'Every bubble (terminal + browser) of the running server, with the title the user gave it',
  '(the ✎ next to its id) — to map four-letter ids to what they are for.',
];
export const exit = 'Exit: 0 ok · 1 no bubbles · 2 usage · 3 server unreachable';

export const verbs = {
  list: {
    args: '[--cwd PATH] [--all]',
    flags: [
      ['--cwd PATH', 'only bubbles of this project ($PWD for the current one)'],
      ['--all', 'also dead ones (exited terminals, disconnected browsers)'],
    ],
    output: 'TAB-separated: type, id, title or (none), project or ?, command',
    examples: ['connection list --cwd "$PWD"'],
  },
};
