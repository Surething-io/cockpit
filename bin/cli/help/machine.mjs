/** Help for `cockpit machine` — rendered by ../help.mjs. */

export const exit = 'Exit: 0 ok · 1 none known · 2 usage · 3 server unreachable';

export const verbs = {
  list: {
    args: '',
    about: [
      'The computers the user added in the OpenCockpit desktop app, this one left out. The first',
      'word is what --on takes: `cockpit --on studio session list` runs there. --on works with the',
      'overview and session commands, from a chat session in Cockpit. The first use in a session',
      'waits for the user to allow it (up to 10 minutes); "allowed" means they have. Exit 2 with',
      '"did not allow": go on without it, and do not ask again unless they bring it up.',
      'Paths are paths of that computer: give --cwd in full. --brief is read here and sent along.',
      'online is what the desktop app last saw.',
    ],
    output: 'stderr: `# N computers`; stdout: name for --on, name, address, online|offline, allowed',
    examples: ['machine list --json'],
  },
};
