// Contract of fingerprint.js: one fingerprint identifies the extension code,
// computed by the same function on both sides — by the extension over the
// files Chrome is running, by the server over the files on disk. So:
//   - the file list covers every file that ships in the extension (a file left
//     out could change without the fingerprint noticing);
//   - changing any listed file, by any byte, changes the fingerprint;
//   - the same bytes always give the same fingerprint.
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join } from 'path';
import { FINGERPRINT_FILES, fingerprint, recordsFingerprint } from './fingerprint.js';

const DIR = __dirname;
const readDisk = async (name) => new Uint8Array(readFileSync(join(DIR, name)));

describe('extension fingerprint', () => {
  it('covers every file that ships in the extension', () => {
    const shipped = readdirSync(DIR).filter((n) =>
      statSync(join(DIR, n)).isFile() && !/\.test\./.test(n) && !n.startsWith('.'));
    expect([...FINGERPRINT_FILES].sort()).toEqual(shipped.sort());
  });

  it('is stable for the same bytes', async () => {
    expect(await fingerprint(readDisk)).toBe(await fingerprint(readDisk));
  });

  it('changes when any listed file changes by one byte', async () => {
    const base = await fingerprint(readDisk);
    for (const file of FINGERPRINT_FILES) {
      const flipped = async (name) => {
        const bytes = await readDisk(name);
        if (name !== file) return bytes;
        const copy = new Uint8Array(bytes.length + 1);
        copy.set(bytes);
        copy[bytes.length] = 0x0a;
        return copy;
      };
      expect(await fingerprint(flipped), file).not.toBe(base);
    }
  });

  it('cannot be fooled by moving bytes from one file to the next', async () => {
    const [a, b] = FINGERPRINT_FILES;
    const reader = (contents) => async (name) => new TextEncoder().encode(contents[name] ?? '');
    const one = await fingerprint(reader({ [a]: 'xy', [b]: 'z' }));
    const two = await fingerprint(reader({ [a]: 'x', [b]: 'yz' }));
    expect(one).not.toBe(two);
  });
});

describe('when the running code may be fingerprinted', () => {
  // Every chrome.runtime.OnInstalledReason. Only installing, reloading or
  // updating the extension loads its folder afresh; a Chrome update or a
  // shared-module update can keep running the cached old worker, so taking
  // the folder's fingerprint then would hide that it is stale.
  const REASONS = { install: true, update: true, chrome_update: false, shared_module_update: false };
  for (const [reason, expected] of Object.entries(REASONS)) {
    it(`${reason} → ${expected ? 'record' : 'keep the previous fingerprint'}`, () => {
      expect(recordsFingerprint(reason)).toBe(expected);
    });
  }
  it('keeps the previous fingerprint for a reason Chrome may add later', () => {
    expect(recordsFingerprint('something_new')).toBe(false);
  });
});
