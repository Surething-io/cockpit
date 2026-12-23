/** `cockpit comment …` against the real handlers. */
import { mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const root = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? '/tmp'}/cockpit-comments-test-${process.pid}`;
  process.env.COCKPIT_HOME = `${dir}/cockpit`;
  return dir;
});

import { globalStateClients } from '@cockpit/effect-runtime/server/globalStateBroadcast';
import { cleanupAll, runCli, serveRoutes } from '../../../../constraints/cliHarness';
import { DELETE, GET, POST, PUT } from './route';

mkdirSync(join(root, 'proj/src'), { recursive: true });
const cwd = join(realpathSync(root), 'proj');
writeFileSync(join(cwd, 'src/a.ts'), 'one\ntwo\nthree\n');
writeFileSync(join(root, 'outside.txt'), 'x\n');

const sent: string[] = [];
globalStateClients.add({ readyState: 1, send: (data) => { sent.push(data); } });
beforeEach(() => { sent.length = 0; });
afterAll(() => { cleanupAll(); rmSync(root, { recursive: true, force: true }); });

const run = async (...argv: string[]) => runCli(['comment', ...argv, '--cwd', cwd], {
  port: await serveRoutes({ 'GET /api/comments': GET, 'POST /api/comments': POST, 'PUT /api/comments': PUT, 'DELETE /api/comments': DELETE }),
  cwd,
});
const listed = async () => JSON.parse((await run('list', '--json')).stdout).comments;

describe('cockpit comment', () => {
  it('add, list, edit, rm — with the lines\' text, the author, a link, and every window told', async () => {
    const added = await run('add', 'src/a.ts:2-3', 'Handle the empty case', '--as', 'reviewer');
    expect(added.code, added.stderr).toBe(0);
    const id = /^commented {2}(comment-\S+) {2}src\/a\.ts:2-3\n$/.exec(added.stdout)![1];
    expect(added.stderr).toContain('file=src%2Fa.ts&view=explorer');
    expect(await listed()).toMatchObject([{ id, filePath: 'src/a.ts', startLine: 2, endLine: 3, selectedText: 'two\nthree', author: 'reviewer' }]);
    expect((await run('list')).stdout).toBe(`${id}  src/a.ts:2-3  Handle the empty case  (by reviewer)\n`);

    const edited = await run(id, 'edit', 'Handle null too');
    expect(edited.stdout).toBe(`edited  ${id}\n  was  Handle the empty case\n`);
    expect(await listed()).toMatchObject([{ content: 'Handle null too' }]);

    const gone = await run(id, 'rm');
    expect(gone.stdout).toContain('was  src/a.ts:2-3  Handle null too');
    expect(await listed()).toEqual([]);
    expect(sent.map((m) => JSON.parse(m))).toEqual(Array(3).fill({ type: 'resource-changed', resource: 'comments' }));
  });

  it('refuses a place that does not exist, and says why', async () => {
    const cases: Array<[string[], string]> = [
      [['add', 'src/a.ts:4', 'x'], 'lines 1-3'],
      [['add', 'src/a.ts:3-2', 'x'], 'lines 1-3'],
      [['add', 'src/none.ts:1', 'x'], 'no such file'],
      [['add', '../outside.txt:1', 'x'], 'outside the project'],
      [['add', 'src/a.ts', 'x'], '<file>:<line>'],
      [['add', 'src/a.ts:1'], 'text'],
      [['add', 'src/a.ts:1', 'two', 'words'], 'quote'],
      [['comment-1-none', 'edit', 'x'], 'comment-1-none'],
      [['comment-1-none', 'rm'], 'comment-1-none'],
    ];
    for (const [argv, reason] of cases) {
      const r = await run(...argv);
      expect(r.code, argv.join(' ')).toBe(2);
      expect(r.stderr, argv.join(' ')).toContain(reason);
    }
    expect(await listed()).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('a comment made in the UI has no author', async () => {
    const res = await (POST as unknown as (r: Request) => Promise<Response>)(new Request('http://x/api/comments', {
      method: 'POST', body: JSON.stringify({ cwd, filePath: '__chat__', startLine: 0, endLine: 0, content: 'hm', selectedText: 'reply' }),
    }));
    const { comment } = await res.json();
    expect(comment).not.toHaveProperty('author');
    expect((await run(comment.id, 'rm')).code).toBe(0);
  });
});
