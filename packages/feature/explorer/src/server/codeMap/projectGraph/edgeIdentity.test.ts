/**
 * Contract: two call sites in one file land on the SAME edge exactly when
 * every identity field of that edge kind is equal —
 *   intra    (from, to)
 *   outgoing (from, filePath, qualifiedName)
 *   external (from, packageSpec, importedName)
 *   method   (from, receiverName, methodName)
 * — and are merged then (one edge, every call line).
 *
 * The space below is every split of one string into (caller, middle, name):
 * all tuples differ, yet all concatenate to the same text, so any key that
 * joins fields without an unambiguous encoding merges them.
 */
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCodeIndex, invalidateIndex } from './codeIndex';

let cwd: string;
const write = async (file: string, content: string) => {
  await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
  await fs.writeFile(path.join(cwd, file), content);
};
beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(tmpdir(), 'cg-edge-identity-'));
  execFileSync('git', ['init', '-q'], { cwd });
});
afterEach(async () => {
  invalidateIndex(cwd);
  await fs.rm(cwd, { recursive: true, force: true });
});

/** Every split of `s` into three non-empty parts. The caller part is prefixed
 *  `F_` so callers never collide with other names; the prefix is shared, so
 *  every split still concatenates to `F_` + `s`. */
function splits(s: string): Array<[from: string, middle: string, name: string]> {
  const out: Array<[string, string, string]> = [];
  for (let i = 1; i < s.length - 1; i++) {
    for (let j = i + 1; j < s.length; j++) out.push([`F_${s.slice(0, i)}`, s.slice(i, j), s.slice(j)]);
  }
  return out;
}
const SPACE = splits('abcdef');
const sorted = (xs: string[][]) => xs.map(x => JSON.stringify(x)).sort();

describe('edge identity', () => {
  it('keeps every distinct (caller, package, imported name) as its own external edge', async () => {
    const imports = SPACE.map(([, spec, name], i) => `import { ${name} as x${i} } from '${spec}';`);
    const callers = new Map<string, string[]>();
    SPACE.forEach(([from], i) => callers.set(from, [...(callers.get(from) ?? []), `x${i}();`]));
    const fns = [...callers].map(([from, calls]) => `export function ${from}() {\n${calls.join('\n')}\n}`);
    await write('main.ts', [...imports, ...fns].join('\n') + '\n');

    const file = (await getCodeIndex(cwd)).files.get('main.ts')!;
    expect(sorted(file.externalCalls.map(e => [e.from, e.packageSpec, e.importedName])))
      .toEqual(sorted(SPACE));
  });

  it('keeps every distinct (caller, receiver, method) as its own method edge', async () => {
    // Each receiver is a project import whose file lacks the method, so every
    // call is a visibility-only METHOD edge.
    for (const [, recv] of SPACE) await write(`m_${recv}.ts`, `export const ${recv} = {};\n`);
    const imports = [...new Set(SPACE.map(([, recv]) => recv))].map(recv => `import { ${recv} } from './m_${recv}';`);
    const callers = new Map<string, string[]>();
    for (const [from, recv, method] of SPACE) callers.set(from, [...(callers.get(from) ?? []), `${recv}.${method}();`]);
    const fns = [...callers].map(([from, calls]) => `export function ${from}() {\n${calls.join('\n')}\n}`);
    await write('main.ts', [...imports, ...fns].join('\n') + '\n');

    const file = (await getCodeIndex(cwd)).files.get('main.ts')!;
    expect(sorted(file.methodCalls.map(e => [e.from, e.receiverName, e.methodName])))
      .toEqual(sorted(SPACE));
  });

  it('merges repeated calls of one identity into one edge carrying every line', async () => {
    await write('main.ts', [
      `import { run } from 'pkg';`,
      `import { box } from './box';`,
      `export function F_a() {`,
      `  run();`,
      `  box.open();`,
      `  run();`,
      `  box.open();`,
      `}`,
    ].join('\n') + '\n');
    await write('box.ts', 'export const box = {};\n');

    const file = (await getCodeIndex(cwd)).files.get('main.ts')!;
    expect(file.externalCalls).toEqual([{ from: 'F_a', packageSpec: 'pkg', importedName: 'run', lines: [4, 6] }]);
    expect(file.methodCalls).toEqual([{ from: 'F_a', receiverName: 'box', methodName: 'open', receiverFilePath: 'box.ts', lines: [5, 7] }]);
  });
});
