/**
 * cockpit comment — the comments on this project's code (PDR-0004).
 *
 *   cockpit comment list [--cwd DIR] [--file PATH] [--long] [--json]
 *   cockpit comment add <file>:<line>[-<line>] "<text>" [--cwd DIR]
 *   cockpit comment send <session-id> [<comment-id>…] [--file PATH] [--prompt TEXT] [--queue] [--clear]
 *   cockpit comment <id> edit "<text>" [--cwd DIR]
 *   cockpit comment <id> rm [--cwd DIR]
 *
 * In the Explorer the user selects lines and writes a comment on them; `list` is
 * how an agent outside Cockpit reads that review. `add` leaves one for the user:
 * it is shown on the same lines, under the name of the agent that wrote it.
 */
import { isAbsolute, relative, resolve, sep } from 'node:path';
import { EXIT, callJson, failWith, logicalCwd, printJsonDoc, projectDir } from './cli/client.mjs';
import { emitList, oneLine } from './cli/list.mjs';
import { queuedNote, waitCommand } from './cli/receipt.mjs';
import { domainHelp } from './cli/help.mjs';

const args = process.argv.slice(2);
const VALUED = ['--cwd', '--file', '--prompt'];
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  if (i !== -1) return args[i + 1];
  const eq = args.find((a) => a.startsWith(`--${name}=`));
  return eq?.slice(name.length + 3);
};
const json = args.includes('--json');
const words = args.filter((a, i) => !a.startsWith('--') && a !== '-h' && !VALUED.includes(args[i - 1]));

function usage(msg) {
  process.stderr.write(`cockpit comment: ${msg}\nRun \`cockpit comment --help\` for usage.\n`);
  process.exit(EXIT.USAGE);
}

const call = (path, opts) => callJson(path, opts).catch((err) => failWith('cockpit comment', err));
const linesOf = (c) => (c.startLine === c.endLine ? `${c.startLine}` : `${c.startLine}-${c.endLine}`);
const placeOf = (c) => `${c.filePath}:${linesOf(c)}`;

/** A path as comments store it: relative to the project, with `/`. */
const inProject = (cwd, file) =>
  relative(cwd, isAbsolute(file) ? file : resolve(logicalCwd(), file)).split(sep).join('/');

/** The one text argument after the words that name what to act on. */
function textFrom(rest) {
  if (!rest.length || !rest[0].trim()) usage('give the comment\'s text');
  if (rest.length > 1) usage(`one text — quote it (got also "${rest.slice(1).join(' ')}")`);
  return rest[0];
}

async function list() {
  const cwd = projectDir(flag('cwd'));
  const file = flag('file');
  const wanted = file === undefined ? undefined : inProject(cwd, file);
  const data = await call('/api/comments', { query: { cwd } });
  const comments = (data?.comments ?? [])
    .filter((c) => wanted === undefined || c.filePath === wanted || c.filePath === file)
    .sort((a, b) => a.createdAt - b.createdAt);
  const by = (c) => (c.author ? `  (by ${c.author})` : '');
  const listed = emitList({
    key: 'comments', items: comments, noun: 'comment', json, doc: { cwd }, long: args.includes('--long'),
    line: (c) => `${c.id}  ${placeOf(c)}  ${oneLine(c.content)}${by(c)}`,
    detail: (c) => {
      const out = [`${placeOf(c)}  (${new Date(c.updatedAt ?? c.createdAt).toISOString().slice(0, 16).replace('T', ' ')})${by(c)}`, `  id  ${c.id}`];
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

async function add([place, ...rest]) {
  const m = /^(.+):(\d+)(?:-(\d+))?$/.exec(place ?? '');
  if (!m) usage(`where? give <file>:<line> or <file>:<from>-<to>${place ? ` (got "${place}")` : ''}`);
  const cwd = projectDir(flag('cwd'));
  const res = await call('/api/comments', {
    method: 'POST',
    body: {
      cwd, filePath: inProject(cwd, m[1]), startLine: Number(m[2]), endLine: Number(m[3] ?? m[2]),
      content: textFrom(rest), fromFile: true,
    },
  });
  if (json) { printJsonDoc(res); return; }
  console.log(`commented  ${res.comment?.id}  ${res.comment ? placeOf(res.comment) : place}`);
}

async function send([sessionId, ...ids]) {
  if (!sessionId) usage('to which session? comment send <session-id>');
  const file = flag('file');
  if (file !== undefined && ids.length) usage('name the comments by id or by --file, not both');
  const cwd = projectDir(flag('cwd'));
  const res = await call('/api/comments/send', {
    method: 'POST',
    body: {
      sessionId, cwd,
      ...(ids.length ? { ids } : {}),
      ...(file !== undefined ? { filePath: inProject(cwd, file) } : {}),
      ...(flag('prompt') !== undefined ? { prompt: flag('prompt') } : {}),
      ...(args.includes('--queue') ? { queue: true } : {}),
      ...(args.includes('--clear') ? { clear: true } : {}),
    },
  });
  if (json) { printJsonDoc(res); return; }
  const n = res.comments?.length ?? 0;
  console.log(`sent  ${n} comment${n === 1 ? '' : 's'} to ${sessionId}${res.cleared === n ? ', and deleted them' : ''}`);
  if (args.includes('--clear') && res.cleared !== n) console.log(`  deleted ${res.cleared ?? 0}; the others were changed meanwhile and stay`);
  if (res.queued) console.log(`  ${queuedNote(res.queued)}`);
  console.log(`Wait for the answer: ${waitCommand(res)}`);
}

async function edit(id, rest) {
  const res = await call('/api/comments', { method: 'PUT', body: { cwd: projectDir(flag('cwd')), id, content: textFrom(rest) } });
  if (json) { printJsonDoc(res); return; }
  console.log(`edited  ${id}`);
  if (typeof res.previous === 'string') console.log(`  was  ${oneLine(res.previous)}`);
}

async function rm(id) {
  const res = await call('/api/comments', { method: 'DELETE', query: { cwd: projectDir(flag('cwd')), id } });
  if (json) { printJsonDoc(res); return; }
  console.log(`removed  ${id}`);
  if (res.comment) console.log(`  was  ${placeOf(res.comment)}  ${oneLine(res.comment.content)}`);
}

async function run() {
  const [first, second, ...rest] = words;
  if (args.includes('--help') || args.includes('-h') || !first) {
    console.log(domainHelp('comment'));
    process.exit(first || args.length ? EXIT.OK : EXIT.USAGE);
  }
  if (first === 'list') return list();
  if (first === 'add') return add(second === undefined ? [] : [second, ...rest]);
  if (first === 'send') return send(second === undefined ? [] : [second, ...rest]);
  if (second === 'edit') return edit(first, rest);
  if (second === 'rm') return rm(first);
  usage(second === undefined ? `unknown verb "${first}" — list, add, send, or <id> edit | rm` : `unknown action "${second}" — one of edit, rm`);
}

export const done = run();
