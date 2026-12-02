/**
 * The CRAP route must read coverage reports BEFORE it takes the code index: a
 * source saved in between then reads as newer than its report (staleFiles)
 * rather than being matched against function ranges from before the edit.
 * Everything structural (ranges, complexity, body start) comes from the index
 * alone — the route never reads a source file; it only stats covered ones for staleness.
 */
import { describe, expect, it, vi } from 'vitest';

const order: string[] = [];

vi.mock('node:fs/promises', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real, readFile: ((...args: Parameters<typeof real.readFile>) => { order.push('report'); return real.readFile(...args); }) as typeof real.readFile };
});
vi.mock('../../codeMap/projectGraph/codeIndex', async importOriginal => {
  const real = await importOriginal<typeof import('../../codeMap/projectGraph/codeIndex')>();
  return { ...real, getCodeIndex: (...args: Parameters<typeof real.getCodeIndex>) => { order.push('index'); return real.getCodeIndex(...args); } };
});

describe('crap API read order', () => {
  it('reads the report before taking the index', async () => {
    const { promises: fs } = await import('node:fs');
    const { execFileSync } = await import('node:child_process');
    const { tmpdir } = await import('node:os');
    const path = await import('node:path');
    const cwd = await fs.mkdtemp(path.join(tmpdir(), 'cg-crap-order-'));
    try {
      execFileSync('git', ['init', '-q'], { cwd });
      await fs.mkdir(path.join(cwd, 'src'));
      await fs.writeFile(path.join(cwd, 'src/m.ts'), 'export function f() {\n  return 1;\n}\n');
      await fs.writeFile(path.join(cwd, 'lcov.info'), 'SF:src/m.ts\nDA:2,1\nend_of_record\n');
      const { GET } = await import('./crap');
      const res = await GET(new Request(`http://x/api/projectGraph/crap?${new URLSearchParams({ cwd, coverage: 'lcov.info' })}`));
      expect(res.status).toBe(200);
      expect(order.indexOf('report')).toBeGreaterThanOrEqual(0);
      expect(order.indexOf('report')).toBeLessThan(order.indexOf('index'));
    } finally {
      const { invalidateIndex } = await import('../../codeMap/projectGraph/codeIndex');
      invalidateIndex();
      await fs.rm(cwd, { recursive: true, force: true });
    }
  });
});
