import { describe, expect, it } from 'vitest';
import { treePath } from './treePath';

describe('treePath', () => {
  it.each([
    ['/work/app', '/work/app/src/a.ts', 'src/a.ts'],
    ['/work/app', '/work/application/a.ts', '/work/application/a.ts'],
    ['/work/app', '/work/app/odd\\name.ts', 'odd\\name.ts'],
    ['C:\\work\\app', 'C:\\work\\app\\src\\a.ts', 'src/a.ts'],
    ['C:\\work\\app', 'C:/work/app/src/a.ts', 'src/a.ts'],
    ['C:\\work\\app', 'c:\\work\\app\\src\\a.ts', 'src/a.ts'],
    ['C:\\work\\app', 'C:\\other\\a.ts', 'C:\\other\\a.ts'],
    ['\\\\host\\share\\app', '\\\\host\\share\\app\\src\\a.ts', 'src/a.ts'],
  ])('%s, %s → %s', (cwd, file, expected) => {
    expect(treePath(cwd, file)).toBe(expected);
  });
});
