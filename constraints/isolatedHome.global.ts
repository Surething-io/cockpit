/** One temporary root per test run for isolatedHome.setup.ts, removed when the run ends. */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';

declare module 'vitest' {
  export interface ProvidedContext {
    testHomes: string;
  }
}

export default function setup(project: TestProject): () => void {
  const root = mkdtempSync(join(tmpdir(), 'cockpit-test-homes-'));
  project.provide('testHomes', root);
  return () => rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
