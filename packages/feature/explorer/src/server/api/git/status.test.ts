import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { flattenTree } from '../../../client/FileTree';
import { GET } from './status';

let dir: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: dir });
const write = (path: string, content = '') => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), content);
};
const ignored = async (cwd = dir): Promise<string[]> => {
  const res = await GET(new Request(`http://localhost/api/git/status?cwd=${encodeURIComponent(cwd)}`) as never);
  return (await res.json()).ignored.sort();
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'git-status-'));
  git('init', '-q');
  write('.gitignore', '*.log\nbuild/\n');
  write('build/deep/out.js');
  write('src/a.ts');
  write('src/é b.log');
  write('kept.log');
  git('add', '-f', 'kept.log');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('lists ignored paths, folding directories and leaving tracked files out', async () => {
  expect(await ignored()).toEqual(['build', 'src/é b.log']);
});

it('names paths relative to a cwd below the repository root', async () => {
  expect(await ignored(join(dir, 'src'))).toEqual(['é b.log']);
});

it('reports the cwd itself when it is ignored', async () => {
  expect(await ignored(join(dir, 'build'))).toEqual(['']);
});

it('marks everything below an ignored directory in the tree', () => {
  const files = [
    { name: 'build', path: 'build', isDirectory: true, children: [{ name: 'x', path: 'build/x', isDirectory: false }] },
    { name: 'builder', path: 'builder', isDirectory: false },
  ];
  const marks = (set: Set<string>) =>
    flattenTree(files, new Set(['build']), null, null, set).map((i) => i.isIgnored);
  expect(marks(new Set(['build']))).toEqual([true, true, false]);
  expect(marks(new Set(['']))).toEqual([true, true, true]);
});
