import { readFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { diskExtensionFingerprint } from './extensionCode';
// The very function the extension runs — the server must reach the same value.
import { fingerprint } from '../../../../../chrome-extension/fingerprint.js';

const EXT = join(__dirname, '../../../../../chrome-extension');

describe('diskExtensionFingerprint', () => {
  it('computes the fingerprint the extension computes over the same files', async () => {
    const direct = await fingerprint(async (name: string) => new Uint8Array(readFileSync(join(EXT, name))));
    expect(await diskExtensionFingerprint(EXT)).toBe(direct);
  });

  it('is null when there is no extension folder to fingerprint', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'cockpit-noext-'));
    try {
      expect(await diskExtensionFingerprint(empty)).toBeNull();
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});
