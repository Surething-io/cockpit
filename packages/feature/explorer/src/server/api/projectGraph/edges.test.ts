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
async function edges(params: Record<string, string>) {
  const res = await GET(new Request(`http://localhost/api/projectGraph/edges?${new URLSearchParams({ cwd, ...params })}`));
  return { status: res.status, body: await res.json() };
}

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(tmpdir(), 'cg-edges-'));
  execFileSync('git', ['init', '-q'], { cwd });
  await write('src/billing/service.ts', 'import { save } from "./repo";\nexport function charge() { return save(); }\n');
  await write('src/billing/repo.ts', 'function row() { return 1; }\nexport function save() { return row(); }\n');
  await write('src/other/use.ts', 'import { save } from "../billing/repo";\nexport function use() { return save(); }\n');
  await write('src/billing/service.test.ts', 'import { charge } from "./service";\ncharge();\n');
  await write('py/app/service.py', 'from app.repo import save\n\ndef charge():\n    return save()\n');
  await write('py/app/repo.py', 'def save():\n    return 1\n');
  await write('py/app/__init__.py', '');
});
afterEach(async () => {
  invalidateIndex();
  await fs.rm(cwd, { recursive: true, force: true });
});

describe('edges API', () => {
  it('lists imports, outside importers and cross-file calls for one directory, tests excluded', async () => {
    const { status, body } = await edges({ path: 'src/billing' });
    expect(status).toBe(200);
    expect(body.files.map((f: { path: string }) => f.path)).toEqual(['src/billing/repo.ts', 'src/billing/service.ts']);
    const service = body.files.find((f: { path: string }) => f.path === 'src/billing/service.ts');
    expect(service.imports).toEqual(['src/billing/repo.ts']);
    expect(service.calls).toEqual([{ from: 'charge', toFile: 'src/billing/repo.ts', to: 'save', lines: [2] }]);
    const repo = body.files.find((f: { path: string }) => f.path === 'src/billing/repo.ts');
    // The in-directory importer and the test are not "outside"; the other feature is.
    expect(repo.importedFromOutside).toEqual(['src/other/use.ts']);
    expect(repo.functions.map((f: { qualifiedName: string }) => f.qualifiedName)).toEqual(['row', 'save']);
    // Calls inside one file are edges too — an entry point's path to a write often runs through them.
    expect(repo.calls).toEqual([{ from: 'save', toFile: 'src/billing/repo.ts', to: 'row', lines: [2] }]);
  });

  it('works for Python files too', async () => {
    const { body } = await edges({ path: 'py/app' });
    const service = body.files.find((f: { path: string }) => f.path === 'py/app/service.py');
    expect(service.language).toBe('python');
    expect(service.functions.map((f: { qualifiedName: string }) => f.qualifiedName)).toEqual(['charge']);
  });

  it('counts left-out tests, keeps them with excludeTests=0 / notTest, and never counts outside importers', async () => {
    await write('src/other/use.test.ts', 'import { save } from "../billing/repo";\nsave();\n');
    const { body } = await edges({ path: 'src/billing', explainTests: '1' });
    // The outside test importer is dropped from importedFromOutside but is not in scope, so not counted.
    expect(body.filtered).toEqual({ tests: 1, testFiles: [{ filePath: 'src/billing/service.test.ts', rule: 'name *.test|spec|e2e.*' }] });
    expect(body.files.find((f: { path: string }) => f.path === 'src/billing/repo.ts').importedFromOutside).toEqual(['src/other/use.ts']);
    // `0` means false, as everywhere else (it used to mean "exclude").
    const kept = await edges({ path: 'src/billing', excludeTests: '0' });
    expect(kept.body.files.map((f: { path: string }) => f.path)).toContain('src/billing/service.test.ts');
    expect(kept.body.filtered).toEqual({ tests: 0 });
    const reclassified = await edges({ path: 'src/billing', notTest: '**/service.test.ts' });
    expect(reclassified.body.filtered).toEqual({ tests: 0 });
    expect((await edges({ path: 'src', excludeTests: 'maybe' })).status).toBe(400);
    expect((await edges({ path: 'src', excludeTests: '' })).status).toBe(400);
  });

  it('rejects a path outside cwd', async () => {
    const { status } = await edges({ path: '../outside' });
    expect(status).toBe(400);
  });
});
