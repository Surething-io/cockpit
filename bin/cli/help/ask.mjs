/** Help for `cockpit ask` — rendered by ../help.mjs. */

export const notes = [
  'For a password or a code use `cockpit secret`: an answer given here is shown in the chat.',
  'To have the user approve one cockpit command, add --confirm to that command instead.',
];
export const exit = 'Exit: 0 answered · 1 declined / expired / run ended · 2 usage · 3 server unreachable';

export const verbs = {
  question: {
    args: '"<question>" [--option TEXT …] [--detail TEXT]',
    about: [
      'Puts a card in front of the user and blocks until they answer, for up to 10 minutes: give',
      'the shell call a timeout longer than that. Inside a Cockpit agent run the card shows in that',
      'session\'s chat; from anywhere else on the board, naming the caller (--as).',
      '`cockpit ask "<question>"` is the same. No answer is not a yes: exit 1 means do not go on.',
    ],
    flags: [
      ['--option TEXT', 'An answer offered as a button; repeat it (up to 8). The user may type another'],
      ['--detail TEXT', 'More context, in small print under the question'],
    ],
    output: 'the answer on stdout, nothing else (--json: answer, outcome)',
    examples: ['ask "Deploy to staging now?" --option "Deploy" --option "Wait until tonight"'],
  },
};
