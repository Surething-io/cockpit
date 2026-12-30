import { describe, expect, it } from 'vitest';
import { pathBaseName } from './pathBaseName';

describe('pathBaseName', () => {
  it.each([
    ['C:\\Users\\me\\py', 'py'],
    ['D:\\HOME', 'HOME'],
    ['D:\\HOME\\', 'HOME'],
    ['C:/Users/me/py', 'py'],
    ['C:\\Users/me\\a b.jsonl', 'a b.jsonl'],
    ['\\\\server\\share\\repo', 'repo'],
    ['D:\\', 'D:'],
    ['/Users/me/app', 'app'],
    ['/Users/me/app/', 'app'],
    ['/srv/odd\\name', 'odd\\name'],
    ['src/index.ts', 'index.ts'],
    ['/', '/'],
    ['', ''],
  ])('%j → %j', (path, name) => {
    expect(pathBaseName(path)).toBe(name);
  });
});
