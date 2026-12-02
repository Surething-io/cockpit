import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GET, POST } from './affected';
import { invalidateIndex } from '../../codeMap/projectGraph/codeIndex';

let cwd: string;
async function write(file: string, source: string): Promise<void> {
  await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
  await fs.writeFile(path.join(cwd, file), source);
}
const get = async (params: Record<string, string>, repeated: Array<[string, string]> = []) => {
  const q = new URLSearchParams({ cwd, files: 'src/core.ts', ...params });
  for (const [k, v] of repeated) q.append(k, v);
  const res = await GET(new Request(`http://localhost/api/projectGraph/affected?${q}`));
  return { status: res.status, body: await res.json() };
};

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(tmpdir(), 'cg-affected-'));
  execFileSync('git', ['init', '-q'], { cwd });
  await write('src/core.ts', 'export function core() { return 1; }\n');
  await write('src/core.test.ts', 'import { core } from "./core";\ncore();\n');
  await write('src/app/api/test/route.ts', 'import { core } from "../../../core";\nexport function GET() { return core(); }\n');
  await write('e2e/flows/checkout.ts', 'import { core } from "../../src/core";\ncore();\n');
});
afterEach(async () => {
  invalidateIndex();
  await fs.rm(cwd, { recursive: true, force: true });
});

describe('affected API test classification', () => {
  it('uses the naming conventions, so a Next.js route under test/ is not a test', async () => {
    const { body } = await get({});
    expect(body.testFiles).toEqual(['src/core.test.ts']);
  });

  it('honours test / notTest globs on GET and POST', async () => {
    const { body } = await get({}, [['test', 'e2e/**'], ['notTest', '**/*.test.ts']]);
    expect(body.testFiles).toEqual(['e2e/flows/checkout.ts']);
    const res = await POST(new Request('http://localhost/api/projectGraph/affected', {
      method: 'POST',
      body: JSON.stringify({ cwd, files: ['src/core.ts'], test: ['e2e/**'] }),
    }));
    expect((await res.json()).testFiles).toEqual(['e2e/flows/checkout.ts', 'src/core.test.ts']);
    expect((await get({}, [['notTest', '../x']])).status).toBe(400);
  });

  it('parses includeAll like every other cg boolean and ignores the filtering-only flags', async () => {
    const all = await get({ includeAll: '1' });
    expect(all.status).toBe(200);
    expect(all.body.allAffected).toEqual(expect.arrayContaining(['src/app/api/test/route.ts']));
    expect((await get({ includeAll: 'yes' })).status).toBe(400);
    // affected picks tests; excludeTests / explainTests belong to filtering queries.
    expect((await get({ excludeTests: 'yes', explainTests: 'maybe' })).status).toBe(200);
  });
});
