/**
 * A language server loads its whole project into memory — several GB for a
 * large one — so only an explicit lookup may start it. Hovering answers with
 * the bare identifier until a server is warm. Runs the real tsserver.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { Effect } from 'effect';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

vi.mock('@cockpit/effect-runtime/server', () => ({
  handler: (program: (request: Request) => Effect.Effect<Response, unknown>) =>
    (request: Request) => Effect.runPromise(program(request)),
  ok: (data: unknown) => Response.json(data),
  parseJsonRaw: (request: Request) => Effect.promise(() => request.json()),
}));
import { POST as hover } from '../api/lsp/hover';
import { POST as definition } from '../api/lsp/definition';
import { getOrCreateServer, getStatus, shutdownAll } from './LSPServerRegistry';
import { identifierAt } from './identifierAt';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'cockpit-lsp-')));
const project = (name: string) => {
  const cwd = join(root, name);
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, 'tsconfig.json'), '{"compilerOptions":{"types":[]},"files":["a.ts"]}');
  writeFileSync(join(cwd, 'a.ts'), 'const total: number = 1;\nexport const twice = total * 2;\n');
  return cwd;
};
const post = async (route: (r: Request) => Promise<Response>, cwd: string, line: number, column: number) => {
  const response = await route(new Request('http://localhost/', {
    method: 'POST',
    body: JSON.stringify({ cwd, filePath: 'a.ts', line, column }),
  }));
  return response.json();
};

vi.spyOn(console, 'log').mockImplementation(() => {});
afterEach(() => shutdownAll());
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('language servers start on demand', () => {
  it('hovering starts nothing and names the identifier', async () => {
    const cwd = project('hover');
    expect(await post(hover, cwd, 2, 22)).toEqual({ hover: null, symbol: 'total' });
    expect(await post(hover, cwd, 2, 1)).toEqual({ hover: null, symbol: null });
    expect(getStatus()).toEqual([]);
  });

  it('a definition lookup starts the server, and hovers then carry types', async () => {
    const cwd = project('definition');
    const { definitions } = await post(definition, cwd, 2, 22);
    expect(definitions).toMatchObject([{ file: join(cwd, 'a.ts'), line: 1, column: 7 }]);
    expect((await post(hover, cwd, 2, 22)).hover.displayString).toBe('const total: number');
  }, 20_000);

  it('a server still loading its project does not hold up a hover', async () => {
    const cwd = project('loading');
    await getOrCreateServer('typescript', cwd);
    expect(await post(hover, cwd, 2, 22)).toEqual({ hover: null, symbol: 'total' });
  });

  it('keeps at most two servers', async () => {
    const cwds = ['one', 'two', 'three'].map(project);
    for (const cwd of cwds) await getOrCreateServer('typescript', cwd);
    expect(getStatus().map(s => s.cwd)).toEqual(cwds.slice(1));
  });
});

describe('identifierAt', () => {
  it.each([
    ['a.ts', 'const a = "word"; // word', 13, null],
    ['a.ts', 'const a = 1; // word', 18, null],
    ['a.ts', 'user.name', 7, 'name'],
    ['a.ts', 'type Foo = string', 6, 'Foo'],
    ['a.tsx', 'const x = <Panel open />', 13, 'Panel'],
    ['a.ts', 'f("中文", value)', 9, 'value'],
    ['a.py', 'def run(arg): pass', 5, 'run'],
    ['a.py', 'def run(arg): pass', 1, null],
    ['a.css', 'a { color: red }', 5, null],
  ])('%s %s @%i → %s', async (file, source, column, expected) => {
    expect(await identifierAt(file, source, 1, column)).toBe(expected);
  });
});
