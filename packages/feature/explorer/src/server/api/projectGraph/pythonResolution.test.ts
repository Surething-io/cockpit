/**
 * Python idioms the index used to miss: an import inside a function body (a
 * common way to break an import cycle) and calls through a submodule imported
 * with `from pkg import mod [as alias]`. Both left call edges — and the edges
 * API's import list — empty.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GET } from './edges';
import { invalidateIndex } from '../../codeMap/projectGraph/codeIndex';

let cwd: string;
async function write(file: string, source: string): Promise<void> {
  await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
  await fs.writeFile(path.join(cwd, file), source);
}
async function fileEdges(file: string) {
  const res = await GET(new Request(`http://localhost/api/projectGraph/edges?${new URLSearchParams({ cwd, path: 'pkg' })}`));
  const body = await res.json();
  return body.files.find((f: { path: string }) => f.path === file);
}

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(tmpdir(), 'cg-py-'));
  execFileSync('git', ['init', '-q'], { cwd });
  await write('pkg/__init__.py', '');
  await write('pkg/watchlist.py', 'def add(code):\n    return code\n');
  await write('pkg/web.py', 'def market_days():\n    return []\n');
  await write('pkg/api.py', [
    'from . import watchlist as _wl',
    'from pkg import watchlist',
    '',
    'def post_watchlist(code):',
    '    return _wl.add(code)',
    '',
    'def put_watchlist(code):',
    '    return watchlist.add(code)',
    '',
    'def listing_days():',
    '    from .web import market_days',
    '    return market_days()',
    '',
  ].join('\n'));
});
afterEach(async () => {
  invalidateIndex();
  await fs.rm(cwd, { recursive: true, force: true });
});

describe('Python call resolution', () => {
  it('resolves calls through a submodule imported as a name, aliased or not', async () => {
    const api = await fileEdges('pkg/api.py');
    expect(api.calls).toEqual(expect.arrayContaining([
      { from: 'post_watchlist', toFile: 'pkg/watchlist.py', to: 'add', lines: [5] },
      { from: 'put_watchlist', toFile: 'pkg/watchlist.py', to: 'add', lines: [8] },
    ]));
  });

  it('resolves a call to a name imported inside the function body', async () => {
    const api = await fileEdges('pkg/api.py');
    expect(api.calls).toContainEqual({ from: 'listing_days', toFile: 'pkg/web.py', to: 'market_days', lines: [12] });
  });

  it('records the submodule and the function-local import as file dependencies', async () => {
    const api = await fileEdges('pkg/api.py');
    expect(api.imports).toEqual(expect.arrayContaining(['pkg/watchlist.py', 'pkg/web.py']));
    const watchlist = await fileEdges('pkg/watchlist.py');
    expect(watchlist.functions[0]).toMatchObject({ qualifiedName: 'add', complexity: 1 });
  });
});
