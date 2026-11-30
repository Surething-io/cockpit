import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GET } from './maps';
import { invalidateIndex } from '../../codeMap/projectGraph/codeIndex';

let cwd: string;
async function write(file: string, source: string): Promise<void> {
  await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
  await fs.writeFile(path.join(cwd, file), source);
}
const get = (params: Record<string, string>) =>
  GET(new Request(`http://localhost/api/projectGraph/maps?${new URLSearchParams({ cwd, ...params })}`));

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(tmpdir(), 'cg-maps-'));
  execFileSync('git', ['init', '-q'], { cwd });
  await write('src/a.ts', 'import { b } from "./b";\nexport function a() { return b(); }\n');
  await write('src/b.ts', 'import { a } from "./a";\nexport function b() { return db.insert(rows).values({}); }\nexport const c = () => a();\n');
});
afterEach(async () => {
  invalidateIndex();
  await fs.rm(cwd, { recursive: true, force: true });
});

describe('maps API', () => {
  it('returns the maps as JSON, reading source for the write table', async () => {
    const res = await get({ path: 'src' });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.cycles).toEqual([['src/a.ts', 'src/b.ts']]);
    expect(body.states[0]).toMatchObject({ state: 'table rows', writers: [{ fn: 'src/b.ts#b', declLine: 2 }] });
  });

  it('renders markdown for a reviewer and honours declared layers', async () => {
    const layers = JSON.stringify({ order: ['outer', 'inner'], layers: { outer: ['src/a.ts'], inner: ['src/b.ts'] } });
    const res = await get({ path: 'src', layers, format: 'markdown' });
    expect(res.headers.get('content-type')).toContain('text/markdown');
    const md = await res.text();
    expect(md).toContain('from the declared layering');
    expect(md).toContain('- inner → outer: src/b.ts → src/a.ts');
  });

  it('rejects malformed layers', async () => {
    expect((await get({ path: 'src', layers: '{"order":"x"}' })).status).toBe(400);
    expect((await get({ path: 'src', layers: 'not json' })).status).toBe(400);
  });
});
