/** Help for `cockpit focus` — rendered by ../help.mjs. */

export const notes = ['`cockpit focus` alone is the same as `cockpit focus get`.'];
export const exit = 'Exit: 0 ok · 1 no window open · 2 usage · 3 server unreachable';

export const verbs = {
  get: {
    args: '',
    about: [
      'The Cockpit window the user used last: its project, session and panel (agent, explorer,',
      'console). For "this session" / "the one I\'m looking at". Asked from a session of that',
      'window, it usually is that very session. Desktop windows only, not the phone page.',
    ],
    output: 'project, session with title, panel, whether the window is in front, link (one per line)',
    examples: ['focus get --json'],
  },
};
