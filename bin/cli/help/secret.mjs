/** Help for `cockpit secret` — rendered by ../help.mjs. */

export const notes = [
  'The user sees the prompt and the full calling command line, and can decline.',
  'Pipe the output straight into the consumer, never into a variable or a file.',
];
export const exit = 'Exit: 0 submitted · 1 declined / expired / run ended · 2 usage · 3 server unreachable';

export const verbs = {
  ask: {
    args: '"<what to ask for>"',
    about: [
      'Asks for a password, one-time code or token and blocks until answered. Inside a Cockpit',
      'agent run the card shows in that session\'s chat; from anywhere else on the board, naming',
      'the caller (--as). `cockpit secret "<prompt>"` is the same.',
    ],
    output: 'the value on stdout, nothing else',
    examples: [`secret "sudo password for build-host" | ssh build-host 'sudo -S -p "" systemctl restart nginx'`],
  },
};
