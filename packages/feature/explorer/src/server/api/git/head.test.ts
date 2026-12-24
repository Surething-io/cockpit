import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { GET } from './head';

let dir: string;
const git = (...args: string[]) => execFileSync(
  'git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args],
  { cwd: dir, encoding: 'utf8' },
).trim();
const head = async () =>
  (await GET(new Request(`http://localhost/api/git/head?cwd=${encodeURIComponent(dir)}`) as never)).json();

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'git-head-')); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('names the branch, before the first commit too', async () => {
  git('init', '-q');
  git('checkout', '-q', '-b', 'feat/x');
  expect(await head()).toEqual({ head: 'feat/x', detached: false });
  git('commit', '-q', '--allow-empty', '-m', 'one');
  expect(await head()).toEqual({ head: 'feat/x', detached: false });
});

it('gives the short hash when detached', async () => {
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'one');
  git('checkout', '-q', '--detach');
  expect(await head()).toEqual({ head: git('rev-parse', '--short', 'HEAD'), detached: true });
});

it('is null outside a repository', async () => {
  expect(await head()).toEqual({ head: null, detached: false });
});
