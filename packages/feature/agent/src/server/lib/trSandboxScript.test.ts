/**
 * The /tr sandbox script ships inside skills/tr/sandbox.md and is extracted by
 * reviewers with the one-liner that file documents. These tests extract it the
 * same way and pin its contract: `verify` passes only when the copy equals the
 * working tree (same file set, bytes, symlinks), the copy is a real git
 * repository, workspace links resolve into the copy, and `rm` removes nothing
 * but a sandbox it created.
 *
 * Why: the first real /tr run built its copy by hand and got green from a tree
 * that differed from the repo (AppleDouble `._*` files collected as tests, an
 * empty `.git` under git-based tests) — and cited it as run-tier evidence.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import {
  appendFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
  readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const SANDBOX_MD = join(process.cwd(), 'skills/tr/sandbox.md');

let work: string;
let script: string;
let repo: string;

function sbx(...args: string[]) {
  const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

beforeAll(() => {
  work = realpathSync.native(mkdtempSync(join(tmpdir(), 'tr-sandbox-test-')));
  // Extract exactly as sandbox.md tells reviewers to.
  const md = readFileSync(SANDBOX_MD, 'utf8');
  const extractor = md.match(/node -e '([^']+)'/)![1];
  script = join(work, 'tr-sandbox.mjs');
  writeFileSync(script, execFileSync(process.execPath, ['-e', extractor, SANDBOX_MD], { encoding: 'utf8' }));

  repo = join(work, 'repo');
  mkdirSync(join(repo, 'packages/lib'), { recursive: true });
  mkdirSync(join(repo, 'deps/@ws'), { recursive: true });
  mkdirSync(join(repo, 'deps/real-pkg'), { recursive: true });
  git(work, 'init', '-q', repo);
  writeFileSync(join(repo, '.gitignore'), 'deps/\ndist/\n');
  writeFileSync(join(repo, 'packages/lib/index.js'), 'module.exports = 1;\n');
  writeFileSync(join(repo, 'gone.txt'), 'tracked, then deleted from disk\n');
  writeFileSync(join(repo, 'run.sh'), '#!/bin/sh\n', { mode: 0o755 });
  git(repo, 'add', '-A');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'init');
  rmSync(join(repo, 'gone.txt'));
  writeFileSync(join(repo, 'untracked.txt'), 'not ignored, not committed\n');
  writeFileSync(join(repo, 'deps/real-pkg/index.js'), 'dep\n');
  symlinkSync('../../packages/lib', join(repo, 'deps/@ws/lib'));   // a workspace link
  mkdirSync(join(repo, 'dist'));
  writeFileSync(join(repo, 'dist/out.js'), 'build output\n');
});

afterAll(() => rmSync(work, { recursive: true, force: true }));

describe('tr sandbox script (skills/tr/sandbox.md)', () => {
  let root: string;
  let tree: string;

  it('creates a copy of exactly the non-ignored files present on disk', () => {
    const r = sbx('create', repo);
    expect(r.code).toBe(0);
    root = r.out;
    tree = join(root, 'tree');
    expect(readFileSync(join(tree, 'untracked.txt'), 'utf8')).toContain('not committed');
    expect(existsSync(join(tree, 'gone.txt'))).toBe(false);
    expect(existsSync(join(tree, 'dist'))).toBe(false);
    expect(existsSync(join(tree, 'deps'))).toBe(false);
    // Windows has no exec bit; the script skips mode copying there too.
    if (process.platform !== 'win32') expect(lstatSync(join(tree, 'run.sh')).mode & 0o111).not.toBe(0);
  });

  it('makes the copy a git repository listing the same files', () => {
    const files = git(tree, 'ls-files').split('\n').filter(Boolean).sort();
    expect(files).toEqual(['.gitignore', 'packages/lib/index.js', 'run.sh', 'untracked.txt']);
  });

  it('links only git-ignored paths', () => {
    expect(sbx('link', root, 'packages/lib').code).toBe(1);
  });

  it('mirrors an install dir whose links point back into the repo', () => {
    expect(sbx('link', root, 'deps').code).toBe(0);
    expect(lstatSync(join(tree, 'deps')).isSymbolicLink()).toBe(false);
    expect(realpathSync.native(join(tree, 'deps/@ws/lib'))).toBe(join(tree, 'packages/lib'));
    expect(readlinkSync(join(tree, 'deps/real-pkg'))).toBe(join(repo, 'deps/real-pkg'));
    expect(sbx('verify', root).code).toBe(0);
  });

  it('fails verify on an extra file, changed bytes or a link back into the repo', () => {
    writeFileSync(join(tree, '._index.test.js'), 'AppleDouble');
    expect(sbx('verify', root).err).toMatch(/extra in the copy \(1\): \._index\.test\.js/);
    rmSync(join(tree, '._index.test.js'));

    appendFileSync(join(tree, 'packages/lib/index.js'), 'throw 1;\n');
    expect(sbx('verify', root).err).toMatch(/content differs \(1\): packages\/lib\/index\.js/);

    const ok = sbx('restore', root, 'packages/lib/index.js');
    expect(ok.code).toBe(0);
    expect(ok.out).toMatch(/^verify ok/);

    rmSync(join(tree, 'deps/@ws/lib'));
    symlinkSync(join(repo, 'packages/lib'), join(tree, 'deps/@ws/lib'));
    expect(sbx('verify', root).err).toMatch(/resolves into the repo/);
  });

  it('rm refuses anything but a sandbox and never follows links', () => {
    expect(sbx('rm', repo).code).toBe(1);
    expect(sbx('rm', root).code).toBe(0);
    expect(existsSync(root)).toBe(false);
    expect(existsSync(join(repo, 'deps/real-pkg/index.js'))).toBe(true);
    expect(existsSync(join(repo, 'packages/lib/index.js'))).toBe(true);
  });
});
