/**
 * Both adapters answer with paths as this system writes them, whatever their server speaks.
 * Pyright answers in file URLs, whose path was used undecoded: a project under a directory
 * with a space or a non-ASCII name opened a file that does not exist.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { LanguageServerAdapter } from './types';
import { PyrightAdapter } from './pyrightAdapter';
import { TSServerAdapter } from './tsserverAdapter';

const dir = join(realpathSync(mkdtempSync(join(tmpdir(), 'cockpit-lsp-paths-'))), '我的 project');
mkdirSync(dir);
const file = join(dir, 'a.py');
writeFileSync(file, 'first\ntotal = 1\n');
afterAll(() => rmSync(join(dir, '..'), { recursive: true, force: true }));

/** The adapter with its server's answer to every request. */
const answering = (adapter: LanguageServerAdapter, method: string, answer: unknown) => {
  vi.spyOn(adapter as unknown as Record<string, () => Promise<unknown>>, method).mockResolvedValue(answer);
  return adapter;
};

describe('language servers answer with native paths', () => {
  const location = { file, line: 2, column: 1, lineText: 'total = 1' };

  it('pyright', async () => {
    const answer = [{ uri: pathToFileURL(file).href, range: { start: { line: 1, character: 0 } } }];
    const adapter = answering(new PyrightAdapter(), 'sendLSPRequest', answer);
    expect(await adapter.definition(file, 2, 1)).toEqual([location]);
    expect(await adapter.references(file, 2, 1)).toEqual([location]);
  });

  it('tsserver', async () => {
    const written = { file: file.replaceAll('\\', '/'), start: { line: 2, offset: 1 }, lineText: 'total = 1' };
    const definition = answering(new TSServerAdapter(), 'sendRequestWithResponse', { body: [written] });
    expect(await definition.definition(file, 2, 1)).toEqual([location]);
    const references = answering(new TSServerAdapter(), 'sendRequestWithResponse', { body: { refs: [written] } });
    expect(await references.references(file, 2, 1)).toEqual([location]);
  });
});
