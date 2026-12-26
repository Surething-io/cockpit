/** Help for global Console aliases (not shell profile aliases). */
export const notes = [
  'Uses the same global aliases and defaults as the Console alias manager, in this COCKPIT_HOME.',
  'Commands are stored verbatim, never executed. Quote the whole command in your shell to preserve $1 and quotes.',
  'Names are one nonempty word without whitespace. No project directory is needed.',
  'Writes read then replace the alias map, preserving other entries. Avoid simultaneous edits in another CLI or UI.',
  'Reload an open Console, or open its alias manager and save, to use CLI changes; there is no live push.',
  'New interactive zsh and bash PTYs load these aliases after shell startup. Open a new PTY after edits.',
  'PTY names accept letters A-Z / a-z, digits, _, ., + and non-leading hyphens. Cockpit wins name conflicts.',
];
export const exit = 'Exit: 0 ok · 1 empty / declined · 2 usage / duplicate / missing name · 3 server or storage failure';
export const verbs = {
  list: {
    args: '',
    about: ['Lists all aliases; --json preserves complete command strings, including newlines.'],
    output: 'stderr: # N aliases; stdout: name and command per line; JSON: aliases [{name, command}] and list metadata',
    examples: ['alias list --json'],
  },
  add: {
    args: "<name> '<command>'",
    about: ['Fails if the name already exists. Saves a command without running it.'],
    output: 'added, name and command; JSON: success, name, command',
    examples: ["alias add gclone 'bash ~/scripts/gclone.sh'"],
  },
  set: {
    args: "<name> '<command>'",
    about: ['Replaces an existing alias only; fails if it does not exist.'],
    output: 'updated, name and command; JSON also includes previous',
    examples: ["alias set gclone 'bash ~/scripts/gclone.sh --shallow'"],
  },
  rm: {
    args: '<name>',
    about: ['Removes an existing alias only; fails if it does not exist.'],
    output: 'removed and name; JSON includes previous',
    examples: ['alias rm gclone'],
  },
};
