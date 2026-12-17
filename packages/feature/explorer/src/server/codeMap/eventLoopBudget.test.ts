/**
 * Contract (eventLoopBudget.ts): code-map work never holds the main thread for
 * long, whatever the concurrency around it. Each case measures the longest
 * run of main-thread CPU between ticks of a 1 ms timer while the work runs:
 * the stall every HTTP request on the same event loop would see. CPU time, not
 * wall time, so a loaded machine descheduling the test does not count.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inSlice, sortInSlices } from './eventLoopBudget';
import { getCodeIndex, invalidateIndex, withParsedSource } from './projectGraph/codeIndex';
import { getServerParser } from './projectGraph/serverTreeSitter';
import { computeFingerprints, findClonePairs, type CloneUnit } from './analytics/clones';

/**
 * Generous against GC; every case ran 200 ms+ without a tick before. In
 * reference-machine ms: read it through `stallLimit()`.
 */
const MAX_STALL_MS = 100;

// Node >= 23.9; not yet in the installed @types/node.
const threadCpuUsage = () => (process as NodeJS.Process & { threadCpuUsage(): NodeJS.CpuUsage }).threadCpuUsage();
const threadCpuMs = () => { const { user, system } = threadCpuUsage(); return (user + system) / 1000; };

async function longestStall<T>(work: () => Promise<T>): Promise<number> {
  let last = threadCpuMs();
  let longest = 0;
  const timer = setInterval(() => {
    const now = threadCpuMs();
    longest = Math.max(longest, now - last);
    last = now;
  }, 1);
  try {
    await work();
    return Math.max(longest, threadCpuMs() - last);
  } finally {
    clearInterval(timer);
  }
}

/**
 * A stall is the longest synchronous unit, so in absolute ms the limit
 * benchmarks the runner: CI VMs ran the same code ~2.5x slower than a dev
 * laptop (118-157 ms vs 45-63 ms), Windows slower still. Time a fixed parse,
 * the work that dominates these cases, against what it costs on the machine
 * the limits were set on, and scale by that. Never below 1, so a fast machine
 * is not held to a tighter bound than the one the limit was chosen for.
 * REFERENCE_PARSE_MS: the calibration parse on the Apple Silicon laptop the
 * limits were set on (59-61 ms).
 */
const REFERENCE_PARSE_MS = 60;
const WIN_CPU_TICK_MS = 15.625;
let scale: number | undefined;
async function stallLimit(): Promise<number> {
  if (scale === undefined) {
    const parser = await getServerParser('typescript');
    const source = Array.from({ length: 400 }, (_, i) =>
      `export function g${i}(xs: number[]): number {\n  return xs.filter(x => x > ${i}).map(x => x * 2).length;\n}\n`).join('');
    let best = Infinity;
    // ~60 ms per run, well above Windows' ~15.6 ms CPU-time tick.
    for (let run = 0; run < 3; run++) {
      const start = threadCpuMs();
      for (let i = 0; i < 8; i++) parser.parse(source)?.delete();
      best = Math.min(best, threadCpuMs() - start);
    }
    scale = Math.max(1, best / REFERENCE_PARSE_MS);
  }
  // Windows reports thread CPU time in ~15.6 ms ticks, so a measured stall can
  // read up to two ticks long (CI saw 125 against a 103 limit); 200 ms+ with the bug.
  return MAX_STALL_MS * scale + (process.platform === 'win32' ? WIN_CPU_TICK_MS * 2 : 0);
}

const spin = (ms: number) => { const end = threadCpuMs() + ms; while (threadCpuMs() < end) { /* CPU work */ } };

let cwd: string | undefined;
afterEach(async () => {
  if (!cwd) return;
  invalidateIndex(cwd);
  await fs.rm(cwd, { recursive: true, force: true });
  cwd = undefined;
});

describe('main-thread budget', () => {
  it('sortInSlices equals a stable Array.prototype.sort at every size around a run boundary', async () => {
    for (const n of [0, 1, 2047, 2048, 2049, 5000, 9000]) {
      const items = Array.from({ length: n }, (_, i) => ({ key: (i * 7919) % 97, at: i }));
      const byKey = (a: { key: number }, b: { key: number }) => a.key - b.key;
      expect(await sortInSlices(items, byKey)).toEqual([...items].sort(byKey));
    }
  });

  it('bounds a stall to one unit when 50 workers reach the check in the same turn', async () => {
    // The original parse gate: the check sat before a microtask-only await, so
    // all workers passed it together and then ran their work back to back.
    let next = 0;
    const stall = await longestStall(() => Promise.all(Array.from({ length: 50 }, async () => {
      while (next < 400) {
        next++;
        await Promise.resolve();
        await inSlice(() => spin(4));
      }
    })));
    // One slice plus one unit is ~12 ms of CPU, against 200 ms+ with the bug.
    // Not CPU-scaled (spin burns CPU time, not work), but Windows reports
    // thread CPU time in ~15.6 ms ticks, so a 12 ms stall can read as 31.
    expect(stall).toBeLessThan(50);
  });

  it('a cold index build of a real project stays under the stall limit', async () => {
    cwd = await fs.mkdtemp(path.join(tmpdir(), 'cg-budget-'));
    execFileSync('git', ['init', '-q'], { cwd });
    // ~40 KB per file: tens of ms of parse + extraction each, so any loop that
    // runs files back to back without yielding blows the limit.
    const body = (f: number) => Array.from({ length: 400 }, (_, i) =>
      `export function f${f}_${i}(xs: number[]): number {\n  return helper${i % 7}(xs.filter(x => x > ${i}).map(x => x * 2));\n}\n`).join('');
    const helpers = Array.from({ length: 7 }, (_, i) => `export function helper${i}(xs: number[]) { return xs.length; }\n`).join('');
    await fs.writeFile(path.join(cwd, 'helpers.ts'), helpers);
    for (let f = 0; f < 40; f++) {
      await fs.writeFile(path.join(cwd, `m${f}.ts`), `import { ${Array.from({ length: 7 }, (_, i) => `helper${i}`).join(', ')} } from './helpers';\n${body(f)}`);
    }
    await getServerParser('typescript'); // one-off wasm load is not index work
    const stall = await longestStall(() => getCodeIndex(cwd!));
    expect(stall).toBeLessThan(await stallLimit());
  }, 60_000);

  it('clone fingerprints of one function-dense file stay under the stall limit', async () => {
    // ~250 KB, 1800 functions: one file whose whole-tree walk took 170 ms+.
    const source = Array.from({ length: 1800 }, (_, i) =>
      `function f${i}(xs: number[], k: number) {\n  const ys = xs.filter(x => x > k + ${i});\n  return ys.map(y => y * 2).reduce((a, b) => a + b, 0);\n}\n`).join('');
    const input = { source, hash: 'dense', mtime: 0, sizeBytes: Buffer.byteLength(source) };
    await getServerParser('typescript');
    let units: CloneUnit[] = [];
    let stall = Infinity;
    // Only the fingerprint walk is timed. Parsing and symbol extraction are one
    // unit per file by design (a file near the source cap stalls ~250 ms on
    // Windows CI), so timing them here measured the file, not the walk.
    await withParsedSource('dense.ts', input, async ({ root, flatSymbols }) => {
      stall = await longestStall(async () => { units = await computeFingerprints(root, 'dense.ts', flatSymbols); });
    });
    expect(units).toHaveLength(1800);
    expect(stall).toBeLessThan(await stallLimit());
  }, 60_000);

  it('clone pairing over thousands of functions stays under the stall limit', async () => {
    // Overlapping fingerprint sets: every unit has many candidates.
    let seed = 1;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const units: CloneUnit[] = Array.from({ length: 4000 }, (_, i) => {
      const set = new Set<number>();
      while (set.size < 120) set.add(Math.floor(rand() * 600));
      return {
        filePath: `f${i}.ts`, qualifiedName: `fn${i}`, startLine: 1, endLine: 10, declLine: 1, nodes: 120,
        fingerprints: Uint32Array.from([...set].sort((a, b) => a - b)),
      };
    });
    const stall = await longestStall(() => findClonePairs(units, 0.5));
    expect(stall).toBeLessThan(await stallLimit());
  }, 60_000);
});
