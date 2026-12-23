/** Help for `cockpit comment` — rendered by ../help.mjs. */

export const notes = [
  'The user leaves comments in the Explorer: select lines → comment. One an agent added',
  'carries that agent\'s name; the others are the user\'s own words.',
];
export const exit = 'Exit: 0 ok · 1 no comments · 2 usage / no such comment · 3 server unreachable';

const CWD = ['--cwd DIR', 'the project (default: this Cockpit session\'s directory, else the current one)'];

export const verbs = {
  list: {
    args: '[--cwd DIR] [--file PATH] [--long]',
    flags: [
      CWD,
      ['--file PATH', 'only this file (absolute, or relative to where you are)'],
      ['--long', 'also the selected text, and the comment as written'],
    ],
    output: 'stderr: `# N comments …`; stdout: one line each: id, file:lines, the comment, oldest first',
  },
  add: {
    args: '<file>:<line>[-<line>] "<text>" [--cwd DIR]',
    about: ['Leaves a comment on those lines for the user, under your name. The lines must exist.'],
    flags: [CWD],
    output: 'commented, the id and file:lines; the link to the file on stderr',
    examples: ['comment add src/cart.ts:40-52 "This retries forever when the API answers 500"'],
  },
  send: {
    args: '<session-id> [<comment-id>…] [--file PATH] [--prompt TEXT] [--queue] [--clear]',
    about: [
      'The comments, each with the code it is on, as one message into that session: what the',
      'Explorer\'s "send to AI" sends. All of the project\'s, unless you name some. They stay',
      'unless --clear, so sending again repeats them. Your own project\'s: just `list` them.',
    ],
    flags: [
      ['--file PATH', 'only those on this file'],
      ['--prompt TEXT', 'what to do with them, under the comments'],
      ['--queue', 'after the running turn, instead of joining it'],
      ['--clear', 'delete the ones sent, no others (one edited meanwhile stays); only when the user asked'],
      ['--cwd DIR', 'the project the comments are in (default as for `list`); not the session\'s'],
    ],
    output: 'how many were sent, where it is queued, and the command that waits for the answer',
    exit: 'Exit: 0 ok · 2 no such comment or session, or a comment\'s code is gone (nothing sent) · 3 server unreachable',
    examples: ['comment send <session-id> --file src/cart.ts --prompt "Fix these"'],
  },
  edit: {
    args: '"<text>" [--cwd DIR]',
    about: ['Replaces its text. Edit your own; the user\'s only when they asked.'],
    flags: [CWD],
    output: 'edited, the id, and the text it had before',
  },
  rm: {
    args: '[--cwd DIR]',
    flags: [CWD],
    output: 'removed, the id, and what it said',
  },
};
