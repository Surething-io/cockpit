/**
 * Reports produced by the real tools (not hand-written), over the sources
 * beside them, so a wrong guess about a format fails here. Generated once in
 * scratch projects:
 *   node:test  node --test --experimental-test-coverage --test-reporter=lcov
 *   vitest     vitest run --coverage --coverage.reporter=lcov  (@vitest/coverage-v8)
 *   jest       jest --coverage --coverageReporters=lcov       (istanbul)
 *   go         go test ./... -coverprofile  (module example.com/shop/api in services/api)
 * coverage.py's real report lives in crap.test.ts. Expected Go numbers match
 * `go tool cover -func`, except an empty function that ran (it reads 0/0 there).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GET } from './crap';
import { invalidateIndex } from '../../codeMap/projectGraph/codeIndex';

const nodeTestSrc = "export function price(qty: number, member: boolean, coupon?: string): number {\n  let p = qty * 10;\n  if (member) p *= 0.9;\n  if (coupon === 'HALF') p = p / 2;\n  else if (coupon === 'TEN' && qty > 3) p -= 10;\n  return p < 0 ? 0 : p;\n}\n\nexport function label(p: number): string {\n  return 'USD ' + p.toFixed(2);\n}\n\nexport function refund(qty: number, reason: string): number {\n  if (reason === 'damaged') return qty * 10;\n  if (reason === 'late' || reason === 'wrong') return qty * 5;\n  for (let i = 0; i < qty; i++) if (i > 5) return 50;\n  return 0;\n}\n";
const nodeTestLcov = "SF:src/price.ts\nFN:1,price\nFN:9,label\nFN:13,refund\nFNDA:2,price\nFNDA:1,label\nFNDA:0,refund\nFNF:3\nFNH:2\nBRDA:1,0,0,1\nBRDA:1,1,0,2\nBRDA:3,2,0,1\nBRDA:4,3,0,1\nBRDA:5,4,0,0\nBRDA:5,5,0,0\nBRDA:6,6,0,0\nBRDA:9,7,0,1\nBRF:8\nBRH:5\nDA:1,1\nDA:2,2\nDA:3,2\nDA:4,2\nDA:5,1\nDA:6,2\nDA:7,2\nDA:8,1\nDA:9,1\nDA:10,1\nDA:11,1\nDA:12,1\nDA:13,1\nDA:14,0\nDA:15,0\nDA:16,0\nDA:17,0\nDA:18,0\nLH:13\nLF:18\nend_of_record\n";
const vitestSrc = "export class Cart {\n  constructor(public items: number[]) {}\n  total(): number {\n    return this.items.reduce((s, n) => s + n, 0);\n  }\n}\n\nexport class Refund {\n  constructor(public reason: string) {}\n  amount(qty: number): number {\n    if (this.reason === 'damaged') return qty * 10;\n    return 0;\n  }\n}\n\nexport const isBig = (n: number) => n > 100 &&\n  n < 1000;\n\nexport function noop(): void {}\n\nexport function inline(x: number): number { if (x > 0) return 1;\n  return 0;\n}\n\nexport function never(x: number): number {\n  if (x) return 1;\n  return 2;\n}\n";
const vitestLcov = "SF:src/shapes.ts\nFN:2,constructor\nFN:3,total\nFN:4,(anonymous_2)\nFN:9,constructor_2\nFN:10,amount\nFN:16,(anonymous_5)\nFN:19,noop\nFN:21,inline\nFN:25,never\nFNF:9\nFNH:6\nFNDA:1,constructor\nFNDA:1,total\nFNDA:2,(anonymous_2)\nFNDA:0,constructor_2\nFNDA:0,amount\nFNDA:1,(anonymous_5)\nFNDA:1,noop\nFNDA:1,inline\nFNDA:0,never\nDA:2,1\nDA:4,2\nDA:9,0\nDA:11,0\nDA:12,0\nDA:16,1\nDA:21,1\nDA:22,1\nDA:26,0\nDA:27,0\nLF:10\nLH:5\nBRDA:11,0,0,0\nBRDA:11,0,1,0\nBRDA:16,1,0,1\nBRDA:16,1,1,0\nBRDA:21,2,0,0\nBRDA:21,2,1,1\nBRDA:26,3,0,0\nBRDA:26,3,1,0\nBRF:8\nBRH:2\nend_of_record\n";
const jestSrc = "class Cart {\n  constructor(items) { this.items = items; }\n  total() {\n    return this.items.reduce((s, n) => s + n, 0);\n  }\n}\n\nclass Refund {\n  constructor(reason) { this.reason = reason; }\n  amount(qty) {\n    if (this.reason === 'damaged') return qty * 10;\n    return 0;\n  }\n}\n\nconst isBig = (n) => n > 100 &&\n  n < 1000;\n\nfunction noop() {}\n\nfunction inline(x) { if (x > 0) return 1;\n  return 0;\n}\n\nfunction never(x) {\n  if (x) return 1;\n  return 2;\n}\n\nmodule.exports = { Cart, Refund, isBig, noop, inline, never };\n";
const jestLcov = "SF:src/shapes.js\nFN:2,(anonymous_0)\nFN:3,(anonymous_1)\nFN:4,(anonymous_2)\nFN:9,(anonymous_3)\nFN:10,(anonymous_4)\nFN:16,(anonymous_5)\nFN:19,noop\nFN:21,inline\nFN:25,never\nFNF:9\nFNH:6\nFNDA:1,(anonymous_0)\nFNDA:1,(anonymous_1)\nFNDA:2,(anonymous_2)\nFNDA:0,(anonymous_3)\nFNDA:0,(anonymous_4)\nFNDA:1,(anonymous_5)\nFNDA:1,noop\nFNDA:1,inline\nFNDA:0,never\nDA:2,1\nDA:4,2\nDA:9,0\nDA:11,0\nDA:12,0\nDA:16,1\nDA:21,1\nDA:22,1\nDA:26,0\nDA:27,0\nDA:30,1\nLF:11\nLH:6\nBRDA:11,0,0,0\nBRDA:11,0,1,0\nBRDA:16,1,0,1\nBRDA:16,1,1,0\nBRDA:21,2,0,0\nBRDA:21,2,1,1\nBRDA:26,3,0,0\nBRDA:26,3,1,0\nBRF:8\nBRH:2\nend_of_record\n";
const goApi = "package api\n\nfunc Version(beta bool) string {\n\tif beta {\n\t\treturn \"2-beta\"\n\t}\n\treturn \"2\"\n}\n";
const goPricing = "package pricing\n\ntype Cart struct{ Items []int }\n\nfunc (c Cart) Total(member bool) int {\n\tt := 0\n\tfor _, n := range c.Items {\n\t\tif n > 0 {\n\t\t\tt += n\n\t\t}\n\t}\n\tif member && t > 100 {\n\t\tt = t * 9 / 10\n\t}\n\treturn t\n}\n\nfunc Refund(reason string, qty int) int {\n\tswitch reason {\n\tcase \"damaged\":\n\t\treturn qty * 10\n\tcase \"late\":\n\t\treturn qty * 5\n\t}\n\treturn 0\n}\n\nfunc Empty() {}\n";
const goProfile = "mode: set\nexample.com/shop/api/api.go:4.2,4.10 1 1\nexample.com/shop/api/api.go:5.3,6.1 1 0\nexample.com/shop/api/api.go:7.2,7.12 1 1\nexample.com/shop/api/pricing/pricing.go:6.2,7.28 2 1\nexample.com/shop/api/pricing/pricing.go:8.3,8.12 1 1\nexample.com/shop/api/pricing/pricing.go:9.4,10.1 1 1\nexample.com/shop/api/pricing/pricing.go:12.2,12.23 1 1\nexample.com/shop/api/pricing/pricing.go:13.3,14.1 1 1\nexample.com/shop/api/pricing/pricing.go:15.2,15.10 1 1\nexample.com/shop/api/pricing/pricing.go:19.2,19.16 1 0\nexample.com/shop/api/pricing/pricing.go:21.3,21.18 1 0\nexample.com/shop/api/pricing/pricing.go:23.3,23.17 1 0\nexample.com/shop/api/pricing/pricing.go:25.2,25.10 1 0\nexample.com/shop/api/pricing/pricing.go:28.15,28.15 0 1\n";

let cwd: string;
async function write(file: string, source: string): Promise<void> {
  await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
  await fs.writeFile(path.join(cwd, file), source);
  if (file.startsWith('cov/')) {
    const later = new Date(Date.now() + 60_000);
    await fs.utimes(path.join(cwd, file), later, later);
  }
}
async function crap(dir: string, report: string): Promise<{ json: Record<string, unknown>; by: Record<string, [string, number]> }> {
  const q = new URLSearchParams({ cwd, path: dir, coverage: report });
  const json = await (await GET(new Request(`http://localhost/api/projectGraph/crap?${q}`))).json();
  const by = Object.fromEntries((json.functions as Array<{ qualifiedName: string; basis: string; coverage: number }>)
    .map(f => [f.qualifiedName, [f.basis, f.coverage] as [string, number]]));
  return { json, by };
}

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(tmpdir(), 'cg-crap-real-'));
  execFileSync('git', ['init', '-q'], { cwd });
});
afterEach(async () => {
  invalidateIndex();
  await fs.rm(cwd, { recursive: true, force: true });
});

describe('crap API on real reports', () => {
  it('node:test (V8): uncalled by its record; entry blocks on declaration lines ignored', async () => {
    await write('src/price.ts', nodeTestSrc);
    await write('cov/lcov.info', nodeTestLcov);
    const { json, by } = await crap('src', 'cov/lcov.info');
    expect(json).toMatchObject({ unmatched: 0, staleFiles: [] });
    expect(by).toEqual({ refund: ['calls', 0], price: ['branches', 40], label: ['lines', 100] });
  });

  for (const [name, file, src, lcov] of [
    ['vitest (v8 → istanbul shape)', 'src/shapes.ts', vitestSrc, vitestLcov],
    ['jest (istanbul)', 'src/shapes.js', jestSrc, jestLcov],
  ] as const) {
    it(`${name}: two constructors, an expression body, an empty and an uncalled function`, async () => {
      await write(file, src);
      await write('cov/lcov.info', lcov);
      const { json, by } = await crap('src', 'cov/lcov.info');
      expect(json).toMatchObject({ unmatched: 0, staleFiles: [] });
      expect(by).toEqual({
        'Refund>amount': ['calls', 0],
        never: ['calls', 0],
        'Refund>constructor': ['calls', 0],
        isBig: ['branches', 50],       // `&&` right side never ran; the body starts on the declaration line
        inline: ['branches', 50],      // `{ if (x > 0)` on the declaration line, only false ran
        'Cart>constructor': ['lines', 100],
        'Cart>total': ['lines', 100],
        noop: ['calls', 100],          // called, nothing to measure
      });
    });
  }

  it('go: module rooted in a subdirectory, statements per block', async () => {
    await write('services/api/go.mod', 'module example.com/shop/api\n\ngo 1.22\n');
    await write('services/api/api.go', goApi);
    await write('services/api/pricing/pricing.go', goPricing);
    await write('cov/cover.out', goProfile);
    const { json, by } = await crap('services', 'cov/cover.out');
    expect(json).toMatchObject({ unmatched: 0, external: 0, ambiguous: [], staleFiles: [] });
    expect(by).toEqual({
      Version: ['statements', 66.7],   // go tool cover: 66.7%
      'Cart>Total': ['statements', 100],
      Refund: ['statements', 0],
      Empty: ['statements', 100],      // its empty block ran; go tool cover shows 0/0 as 0%
    });
  });
});
