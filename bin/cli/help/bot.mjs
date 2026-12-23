/** Help for `cockpit bot` — rendered by ../help.mjs. */

export const notes = ['A Bot is addressed in a chat as @name.'];
export const exit = 'Exit: 0 ok · 1 no Bots · 2 usage / rejected · 3 server unreachable';

export const verbs = {
  list: {
    args: '[--long]',
    flags: [['--long', 'also its directory']],
    output: 'stderr: `# N Bots …`; stdout: one line each: @name and what it is for',
  },
  add: {
    args: '<dir>',
    about: ['Registers the directory that holds a BOT.md; its @name must be free.'],
    output: 'added | already added, the @name and directory; the link on stderr',
    examples: ['bot add ./bots/release-notes'],
  },
  rm: {
    args: '<@name|dir>',
    about: ['Takes it off the list; its files stay, so `bot add <dir>` brings it back.'],
    output: 'removed, the @name and directory; the link on stderr',
  },
};
