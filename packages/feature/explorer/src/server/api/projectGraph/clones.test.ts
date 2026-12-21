import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GET } from './clones';
import { invalidateIndex } from '../../codeMap/projectGraph/codeIndex';

let cwd: string;
async function write(file: string, source: string): Promise<void> {
  await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
  await fs.writeFile(path.join(cwd, file), source);
}
const get = (params: Record<string, string>) =>
  GET(new Request(`http://localhost/api/projectGraph/clones?${new URLSearchParams({ cwd, ...params })}`));

const body = (name: string, field: string) => [
  `export function ${name}(rows: Row[]) {`,
  `  const kept = rows.filter(r => r.${field} === "x" && r.count > 0);`,
  '  const total = kept.reduce((sum, r) => sum + r.count, 0);',
  '  if (total > 100) { log("big", total); }',
  '  return kept.map(r => ({ id: r.id, share: r.count / total }));',
  '}',
].join('\n');

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(tmpdir(), 'cg-clones-'));
  execFileSync('git', ['init', '-q'], { cwd });
  await write('src/invoice.ts', `${body('invoiceShares', 'kind')}\n`);
  await write('src/receipt.ts', `${body('receiptShares', 'state')}\nexport function other() { return 1; }\n`);
  await write('src/receipt.test.ts', `${body('testShares', 'kind')}\n`);
});
afterEach(async () => {
  invalidateIndex();
  await fs.rm(cwd, { recursive: true, force: true });
});

describe('clones API', () => {
  it('pairs same-shape functions across files, skipping tests by default', async () => {
    const res = await get({ path: 'src' });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ directory: 'src', threshold: 0.82, total: 1, truncated: false });
    expect(json.groups[0]).toMatchObject({
      minScore: 1, maxScore: 1, pairs: 1,
      members: [
        { filePath: 'src/invoice.ts', qualifiedName: 'invoiceShares', declLine: 1, endLine: 6 },
        { filePath: 'src/receipt.ts', qualifiedName: 'receiptShares' },
      ],
    });
    expect(json.groups[0].members[0].fingerprints).toBeUndefined();
    expect(json.filtered).toEqual({ tests: 1 });
  });

  it('folds every copy into one group when tests are included; limit counts groups', async () => {
    await write('src/extra.ts', 'export function big(a: number) {\n  if (a > 1) { return a * 2; }\n  return a;\n}\nexport function bag(b: number) {\n  if (b > 3) { return b * 4; }\n  return b;\n}\n');
    const json = await (await get({ path: 'src', excludeTests: 'false', minNodes: '5', limit: '1' })).json();
    expect(json.total).toBe(2);
    expect(json.truncated).toBe(true);
    expect(json.groups).toHaveLength(1);
    expect(json.groups[0].members.map((m: { qualifiedName: string }) => m.qualifiedName))
      .toEqual(['invoiceShares', 'testShares', 'receiptShares']); // by path: receipt.test.ts < receipt.ts
    expect(json.groups[0].pairs).toBe(3);
    const rest = await (await get({ path: 'src', excludeTests: 'false', minNodes: '5', limit: '1', offset: '1' })).json();
    expect(rest).toMatchObject({ total: 2, offset: 1, truncated: false });
    const both = await (await get({ path: 'src', excludeTests: 'false', minNodes: '5', limit: '2' })).json();
    expect([...json.groups, ...rest.groups]).toEqual(both.groups);
  });

  it('rejects an out-of-range threshold', async () => {
    const res = await get({ threshold: '1.5' });
    expect(res.status).toBe(400);
  });
});
