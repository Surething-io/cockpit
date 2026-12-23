/** Help for `cockpit html` — rendered by ../help.mjs. */

export const notes = ['An app is one local .html file. To run it: `cockpit browser open <file>`.'];
export const exit = 'Exit: 0 ok · 1 no apps · 2 usage / rejected · 3 server unreachable';

export const verbs = {
  list: {
    args: '[--long]',
    flags: [['--long', 'also its path']],
    output: 'stderr: `# N apps …`; stdout: one line each: name, title and what it does',
  },
  add: {
    args: '<file.html>',
    about: ['Puts it in the apps panel; does not run it. Running it gives the page shell access.'],
    output: 'added | already added, the name and path; the link on stderr',
    examples: ['html add ./report/index.html'],
  },
  rm: {
    args: '<name|path>',
    about: ['Takes it out of the panel; its files stay, so `html add <path>` brings it back.'],
    output: 'removed, the name and path; the link on stderr',
  },
};
