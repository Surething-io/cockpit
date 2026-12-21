/**
 * cockpit comment — the notes the user left on code in Cockpit (PDR-0004).
 *
 *   cockpit comment list [--cwd DIR] [--file PATH] [--long] [--json]
 *
 * In the Explorer the user selects lines and writes a comment on them; this is
 * how an agent outside Cockpit reads that review: file, line range, the text
 * the comment was made on, and the comment itself. Read-only — the comments
 * belong to the user.
 */
import { isAbsolute, relative } from 'node:path';
import { EXIT, callJson, failWith, logicalCwd, projectDir } from './cli/client.mjs';
import { emitList, oneLine } from './cli/list.mjs';

const HELP = `Usage: cockpit comment list [--cwd DIR] [--file PATH] [--long] [--json]
  The comments the user left on code in this project (Explorer → select lines → comment):
  one line each, file:lines and the comment, oldest first.

  --cwd DIR     the project (default: this Cockpit session's directory, else the current one)
  --file PATH   only this file (absolute, or relative to the project)
  --long        also the selected text, and the comment as written
  --json        one JSON document with "version"

Exit: 0 ok · 1 no comments · 2 usage · 3 server unreachable`;

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  if (i !== -1) return args[i + 1];
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  return eq?.slice(name.length + 3);
};
const json = args.includes('--json');
const [verb] = args.filter((a, i) => !a.startsWith('-') && !['--cwd', '--file'].includes(args[i - 1]));

function usage(msg) {
  process.stderr.write(`cockpit comment: ${msg}\nRun \`cockpit comment --help\` for usage.\n`);
  process.exit(EXIT.USAGE);
}

async function run() {
  if (args.includes('--help') || args.includes('-h') || !verb) {
    console.log(HELP);
    process.exit(verb || args.length ? EXIT.OK : EXIT.USAGE);
  }
  if (verb !== 'list') usage(`unknown verb "${verb}" — one of: list`);
  const cwd = projectDir(flag('cwd'));
  const file = flag('file');
  // Comments store the path relative to the project.
  const wanted = file === undefined ? undefined
    : relative(cwd, isAbsolute(file) ? file : `${logicalCwd()}/${file}`);
  const data = await callJson('/api/comments', { query: { cwd } }).catch((err) => failWith('cockpit comment', err));
  const comments = (data?.comments ?? [])
    .filter((c) => wanted === undefined || c.filePath === wanted || c.filePath === file)
    .sort((a, b) => a.createdAt - b.createdAt);
  const listed = emitList({
    key: 'comments', items: comments, noun: 'comment', json, doc: { cwd }, long: args.includes('--long'),
    line: (c) => `${c.filePath}:${linesOf(c)}  ${oneLine(c.content)}`,
    detail: (c) => {
      const out = [`${c.filePath}:${linesOf(c)}  (${new Date(c.updatedAt ?? c.createdAt).toISOString().slice(0, 16).replace('T', ' ')})`];
      if (c.selectedText?.trim()) {
        const sel = c.selectedText.trimEnd().split('\n');
        for (const l of sel.slice(0, 6)) out.push(`  │ ${l}`);
        if (sel.length > 6) out.push(`  │ … ${sel.length - 6} more lines`);
      }
      for (const l of c.content.trim().split('\n')) out.push(`  ${l}`);
      return out.join('\n');
    },
  });
  if (!listed) process.exit(EXIT.EMPTY);
}

const linesOf = (c) => (c.startLine === c.endLine ? `${c.startLine}` : `${c.startLine}-${c.endLine}`);

export const done = run();
