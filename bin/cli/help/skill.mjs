/** Help for `cockpit skill` — rendered by ../help.mjs. */

export const exit = 'Exit: 0 ok · 1 no skills · 2 usage / rejected · 3 server unreachable';

export const verbs = {
  list: {
    args: '[--long]',
    about: ['Builtin slash commands and the skills registered with Cockpit.'],
    flags: [['--long', 'the full first line of each, and its path']],
    output: 'stderr: `# N skills …`; stdout: one line each: /name and what it does',
  },
  add: {
    args: '<dir|SKILL.md>',
    about: ['Registers a skill, so it is offered as /name in every chat on this Cockpit.'],
    output: 'added | already added, the /name and its SKILL.md; the link on stderr',
    examples: ['skill add ./skills/deploy'],
  },
  rm: {
    args: '<name|path>',
    about: ['Takes a registered skill off the list; its files stay, so `skill add <path>` brings it', 'back. Two skills of one name: give the path (`skill list --long`). Builtin ones stay.'],
    output: 'removed, the /name and path; the link on stderr',
  },
};
