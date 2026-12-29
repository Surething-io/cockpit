/** Every git route speaks paths relative to the project, wherever the repository root is. */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { coEditFromGit } from '../../codeMap/projectGraph/coedit';
import { GET as blobGET } from './blob';
import { GET as branchDiffGET } from './branch-diff';
import { GET as commitDiffGET } from './commit-diff';
import { GET as diffGET } from './diff';
import { POST as discardPOST } from './discard';
import { POST as stagePOST } from './stage';
import { GET as statusGET } from './status';
import { POST as unstagePOST } from './unstage';

type Route = (req: never) => Promise<Response>;
type Change = { path: string; status: string; oldPath?: string; additions?: number; deletions?: number };

let root: string;
let cwd: string;
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', ...args], { cwd: root, encoding: 'utf8' });
const write = (base: string, path: string, content: string) => {
  mkdirSync(dirname(join(base, path)), { recursive: true });
  writeFileSync(join(base, path), content);
};
const call = (route: unknown, params: Record<string, string>) =>
  (route as Route)(new Request(`http://localhost/x?${new URLSearchParams({ cwd, ...params })}`) as never);
const get = async (route: unknown, params: Record<string, string> = {}) => {
  const res = await call(route, params);
  expect(res.status).toBe(200);
  return res.json();
};
const post = async (route: unknown, body: object) => {
  const res = await (route as Route)(
    new Request('http://localhost/x', { method: 'POST', body: JSON.stringify({ cwd, ...body }) }) as never);
  expect(res.status).toBe(200);
};
const paths = (list: Change[]) => list.map((f) => f.path).sort();

// The repository root, a subdirectory, and one with a name git may quote. The
// same file name exists at the root, so a wrong base reads the wrong file.
describe.each(['', 'skills/map', 'my skills/图 a'])('project at "%s"', (sub) => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'git-sub-'));
    cwd = join(root, sub);
    git('init', '-q', '-b', 'main');
    if (sub) write(root, 'src/a.ts', 'root copy\n');
    write(root, 'other/o.ts', 'other\n');
    write(cwd, 'src/a.ts', 'old\n');
    write(cwd, 'src/old name.ts', 'same\ncontent\nhere\n');
    write(cwd, 'pic.png', 'before');
    git('add', '.');
    git('commit', '-qm', 'base');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('lists and diffs a modified file', async () => {
    write(cwd, 'src/a.ts', 'new\nline\n');
    const { unstaged } = await get(statusGET);
    expect(unstaged).toEqual([{ path: 'src/a.ts', status: 'modified', additions: 2, deletions: 1 }]);
    for (const type of ['unstaged', 'worktree']) {
      expect(await get(diffGET, { file: 'src/a.ts', type })).toMatchObject({
        oldContent: 'old\n', newContent: 'new\nline\n', isNew: false, isDeleted: false,
      });
    }
    await post(stagePOST, { files: ['src/a.ts'] });
    expect(paths((await get(statusGET)).staged)).toEqual(['src/a.ts']);
    expect(await get(diffGET, { file: 'src/a.ts', type: 'staged' })).toMatchObject({
      oldContent: 'old\n', newContent: 'new\nline\n', isNew: false, isDeleted: false,
    });
    await post(unstagePOST, { files: ['src/a.ts'] });
    expect((await get(statusGET)).staged).toEqual([]);
  });

  it('keeps both names of a rename', async () => {
    git('mv', join(cwd, 'src/old name.ts'), join(cwd, 'src/new name.ts'));
    expect((await get(statusGET)).staged).toEqual([
      expect.objectContaining({ path: 'src/new name.ts', oldPath: 'src/old name.ts', status: 'renamed' }),
    ]);
  });

  it('counts and discards untracked files, touching only the named one', async () => {
    write(cwd, 'src/fresh.ts', '1\n2\n');
    if (sub) write(root, 'src/fresh.ts', 'keep me\n');
    expect((await get(statusGET)).unstaged).toEqual([
      { path: 'src/fresh.ts', status: 'untracked', additions: 2, deletions: 0 },
    ]);
    await post(discardPOST, { files: ['src/fresh.ts'], isUntracked: true });
    expect(existsSync(join(cwd, 'src/fresh.ts'))).toBe(false);
    if (sub) expect(readFileSync(join(root, 'src/fresh.ts'), 'utf8')).toBe('keep me\n');
  });

  it('serves the image of the project at HEAD and in the index', async () => {
    for (const rev of ['HEAD', ':0']) {
      expect(await (await call(blobGET, { rev, file: 'pic.png' })).text()).toBe('before');
    }
  });

  it('shows the whole commit and the whole branch, each file diffable by its listed path', async () => {
    git('checkout', '-qb', 'feature');
    write(cwd, 'src/a.ts', 'new\n');
    write(root, 'other/o.ts', 'other new\n');
    git('commit', '-qam', 'change');
    const hash = git('rev-parse', 'HEAD').trim();
    const outside = sub ? '../../other/o.ts' : 'other/o.ts';
    const views: [unknown, Record<string, string>][] = [
      [commitDiffGET, { hash }],
      [branchDiffGET, { base: 'main', mode: 'head' }],
      [branchDiffGET, { base: 'main', mode: 'worktree' }],
    ];
    for (const [route, params] of views) {
      const { files } = await get(route, params);
      expect(paths(files)).toEqual([outside, 'src/a.ts'].sort());
      expect(files.every((f: Change) => f.additions === 1 && f.deletions === 1)).toBe(true);
      expect(await get(route, { ...params, file: 'src/a.ts' })).toMatchObject({ oldContent: 'old\n', newContent: 'new\n' });
      expect(await get(route, { ...params, file: outside })).toMatchObject({ oldContent: 'other\n', newContent: 'other new\n' });
    }
  });
});

describe('a project below the repository root', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'git-sub-'));
    cwd = join(root, 'app');
    git('init', '-q');
    write(root, 'other/o.ts', '1\n');
    write(cwd, 'a.ts', '1\n');
    write(cwd, 'b.ts', '1\n');
    git('add', '.');
    git('commit', '-qm', 'base');
    for (const f of ['other/o.ts', 'app/a.ts', 'app/b.ts']) write(root, f, '2\n');
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it('leaves changes elsewhere in the repository out of the status', async () => {
    write(root, 'loose.ts', 'x\n');
    git('add', 'other/o.ts');
    const { staged, unstaged } = await get(statusGET);
    expect(staged).toEqual([]);
    expect(paths(unstaged)).toEqual(['a.ts', 'b.ts']);
  });

  it('names co-edited files relative to the project', async () => {
    const { history, uncommitted } = await coEditFromGit(cwd, 'a.ts');
    expect(history.map((e) => e.filePath)).toEqual(['b.ts']);
    expect(uncommitted).toEqual(['b.ts']);
  });
});
