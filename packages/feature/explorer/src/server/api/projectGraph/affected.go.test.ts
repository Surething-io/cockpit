import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { promises as fs } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GET } from './affected';
import { invalidateIndex } from '../../codeMap/projectGraph/codeIndex';

let cwd: string;
async function write(file: string, source: string): Promise<void> {
  await fs.mkdir(path.dirname(path.join(cwd, file)), { recursive: true });
  await fs.writeFile(path.join(cwd, file), source);
}

beforeEach(async () => {
  cwd = await fs.mkdtemp(path.join(tmpdir(), 'cg-affected-go-'));
  execFileSync('git', ['init', '-q'], { cwd });
  await write('go.mod', 'module example.com/orders\n\ngo 1.22\n');
  await write('billing/receipt.go', 'package billing\n\nfunc ReceiptTotal() int { return 1 }\n');
  await write('billing/invoice.go', 'package billing\n\nfunc InvoiceTotal() int { return 2 }\n');
  // Same package: no import of billing anywhere in this file.
  await write('billing/billing_test.go', 'package billing\n\nimport "testing"\n\nfunc TestTotal(t *testing.T) { _ = InvoiceTotal() }\n');
  await write('shipping/rate.go', 'package shipping\n\nfunc Rate() int { return 3 }\n');
  await write('shipping/rate_test.go', 'package shipping\n\nimport "testing"\n\nfunc TestRate(t *testing.T) { _ = Rate() }\n');
});
afterEach(async () => {
  invalidateIndex();
  await fs.rm(cwd, { recursive: true, force: true });
});

describe('affected API on Go', () => {
  it('a Go file reaches the tests of its own package, which never import it', async () => {
    const q = new URLSearchParams({ cwd, files: 'billing/receipt.go' });
    const body = await (await GET(new Request(`http://localhost/api/projectGraph/affected?${q}`))).json();
    expect(body.testFiles).toEqual(['billing/billing_test.go']); // not shipping's
  });
});
