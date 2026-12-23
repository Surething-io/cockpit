/** Help for `cockpit project` — rendered by ../help.mjs. */

export const notes = [
  'A project is addressed by its directory — the path every --cwd takes (session search,',
  'session delegate, task add, …).',
];
export const exit = 'Exit: 0 ok · 1 no projects · 2 usage / no such directory / not open · 3 server unreachable';

export const verbs = {
  list: {
    args: '',
    about: ['In sidebar order; the number is the one the sidebar shows.'],
    output: 'stderr: `# N projects …`; stdout: one line each: number, directory, ★ when starred',
  },
  open: {
    args: '<dir>',
    about: [
      'Adds an existing directory to the end of the sidebar. Open windows show it at once and stay',
      'on the project they are on; the link opens it. Already there: nothing changes, exit 0.',
    ],
    output: 'opened | already open, the directory; the link on stderr',
    examples: ['project open ~/code/my-app'],
  },
  close: {
    args: '<dir>',
    about: [
      'Takes it out of the sidebar. Files, sessions and running turns stay; `open` brings it back.',
      'A window showing it moves to the next project, so close only what the user asked to close.',
    ],
    output: 'closed, the directory; stderr: a link that opens it again',
    examples: ['project close ~/code/my-app'],
  },
  star: {
    args: '<dir>',
    about: ['Marks an open project as a favorite: its number turns amber. Order does not change.'],
    output: 'starred | already starred, the directory; the link on stderr',
    examples: ['project star ~/code/my-app'],
  },
  show: {
    args: '<dir>',
    about: [
      'Puts the project in front of the user, on the session it was left on: in the',
      'Cockpit window they used last (added to the sidebar if missing); with no window open, in a new',
      'browser tab. It changes what the user sees: only when they asked to open or go to it.',
    ],
    output: 'shown | opened in the browser, the directory; stderr: when that window is not in front',
    exit: 'Exit: 0 ok · 1 no window, and no browser could be started · 2 no such directory · 3 server unreachable',
    examples: ['project show ~/code/my-app'],
  },
  unstar: {
    args: '<dir>',
    about: ['Removes the mark; the project stays in the sidebar.'],
    output: 'unstarred | already unstarred, the directory; the link on stderr',
    examples: ['project unstar ~/code/my-app'],
  },
};
