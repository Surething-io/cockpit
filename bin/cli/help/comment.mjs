/** Help for `cockpit comment` — rendered by ../help.mjs. */

export const notes = ['Comments are what the user left on code: Explorer → select lines → comment.'];
export const exit = 'Exit: 0 ok · 1 no comments · 2 usage · 3 server unreachable';

export const verbs = {
  list: {
    args: '[--cwd DIR] [--file PATH] [--long]',
    flags: [
      ['--cwd DIR', 'the project (default: this Cockpit session\'s directory, else the current one)'],
      ['--file PATH', 'only this file (absolute, or relative to the project)'],
      ['--long', 'also the selected text, and the comment as written'],
    ],
    output: 'stderr: `# N comments …`; stdout: one line each, file:lines and the comment, oldest first',
  },
};
