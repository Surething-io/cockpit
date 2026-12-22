/** Help for `cockpit bot` — rendered by ../help.mjs. */

export const notes = ['A Bot is addressed in a chat as @name.'];
export const exit = 'Exit: 0 ok · 1 no Bots · 2 usage · 3 server unreachable';

export const verbs = {
  list: {
    args: '[--long]',
    flags: [['--long', 'also its directory']],
    output: 'stderr: `# N Bots …`; stdout: one line each: @name and what it is for',
  },
};
