/** Help for `cockpit model` — rendered by ../help.mjs. */

export const exit = 'Exit: 0 ok · 1 none could be listed · 2 usage · 3 server unreachable';

export const verbs = {
  list: {
    args: '[--engine E]',
    about: [
      'What the chat\'s model menu offers, per engine: the ids `session delegate --model` takes.',
      'Some engines are asked live, with the key the user set up; one that cannot answer is named',
      'on stderr with the reason (JSON: unavailable), and the others are still listed.',
    ],
    flags: [['--engine E', 'only this engine']],
    output: 'stderr: `# N models: …`; stdout: one line each: engine, id, name, context window if known',
    examples: ['model list --engine codex'],
  },
};
