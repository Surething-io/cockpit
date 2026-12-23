/** Help for `cockpit overview` — rendered by ../help.mjs. */

export const notes = ['`cockpit overview` alone is the same as `cockpit overview list`.'];
export const exit = 'Exit: 0 ok · 1 nothing going on · 2 usage · 3 server unreachable';

export const verbs = {
  list: {
    args: '',
    about: [
      'waiting: the next move is the user\'s — secret or ask (an open card: password, question or',
      'command to approve), plan (to approve), question, or reply (its last paragraph asks',
      'something; a guess from the text, so read the words after the dash). "(seen)": they opened',
      'it and have not answered; shown for a day.',
      'failed · task-failed · finished · stopped: ended, and the user has not looked yet. A finished',
      'session may still ask for something in words the guess misses. unknown: could not be read.',
      'running · task (fires within a day; the time is when) · terminal (running, open to agents).',
      'Listing never marks anything as read.',
    ],
    output: 'stderr: `# N items: …`; stdout: kind, id, time (UTC), title, project, — its closing words',
    examples: ['overview list --json'],
  },
  wait: {
    args: '[--since CURSOR] [--kind K,…] [--budget SEC=540]',
    about: [
      'Returns as soon as something needs the user that you were not told about; without --since,',
      'that is everything unseen now, at once. Then run the `next` line it prints: nothing that',
      'happens between two calls is lost, and what the user opened meanwhile is not reported.',
      'For one session you started, `cockpit session <id> wait` is the better fit.',
      'If your shell can run a command in the background and notify you, run it there with a long',
      '--budget; otherwise stay about 10% under its timeout and repeat.',
    ],
    flags: [
      ['--since CURSOR', 'from the `next` line of the last call'],
      ['--kind K,…', 'only waiting, failed, task-failed, finished, stopped, unknown; the rest stays news'],
      ['--budget SEC', 'at most this long (default 540); 0 looks once'],
    ],
    output: 'as `list`, the new items only; stderr also: `next  <command>` (--json: `cursor`)',
    exit: 'Exit: 0 something new · 1 budget spent, nothing new · 2 usage · 3 server unreachable',
    examples: ['overview wait --kind waiting,failed --budget 3600'],
  },
};
