import { describe, expect, it } from 'vitest';
import { readRelease, updateFor } from './release.mjs';

const A = 'a'.repeat(64);
const B = 'b'.repeat(64);
const url = 'https://github.com/Surething-io/cockpit/releases/download/v1.10.0/OpenCockpit-1.10.0-android.apk';
const file = { version: '1.10.0', shellHash: 'c'.repeat(40), files: {}, android: { shellHash: B, url } };
const offered = (own, latest = file) => updateFor({ version: '1.9.9', shellHash: A, ...own }, readRelease(latest))?.version ?? null;

describe('a newer phone app', () => {
  it('is offered when the release changes the app', () => {
    expect(offered({})).toBe('1.10.0');
  });
  it('is not offered when only Cockpit changed', () => {
    expect(offered({ shellHash: B })).toBeNull();
  });
  it('is never the same or an older version', () => {
    for (const version of ['1.10.0', '1.10.1', '1.11.0', '2.0.0']) expect(offered({ version })).toBeNull();
  });
  it('is not offered to a build that matches no release', () => {
    for (const shellHash of [undefined, null, '', 'unknown', `${A}-dirty`]) expect(offered({ shellHash })).toBeNull();
  });
  it('needs a release that has one', () => {
    for (const latest of [null, [], 'x', {}, { ...file, android: undefined }, { ...file, version: 'next' }, { ...file, android: { url } }, { ...file, android: { shellHash: 'unknown', url } }]) {
      expect(offered({}, latest)).toBeNull();
    }
  });
  it('comes from our own releases only', () => {
    for (const bad of [undefined, 'https://example.com/a.apk', url.replace('https', 'http'), url.replace('.apk', '.zip'), url.replace('v1.10.0/', '../../../../x/'), `${url}?x=.apk`]) {
      expect(readRelease({ ...file, android: { shellHash: B, url: bad } })).toBeNull();
    }
  });
});
