/**
 * Is there a newer app? Plain functions, tested with the root package's tests.
 *
 * The rule of the desktop app (shellUpdateFor in desktop/src/cockpitCli.mjs): most releases leave
 * the app as it is, so what counts is whether the newest one was built from something else.
 */
const DOWNLOADS = 'https://github.com/Surething-io/cockpit/releases/download/';

/** Was this app built from a commit? Others match no release, so they have nothing to compare. */
export const isReleaseHash = (/** @type {unknown} */ hash) => typeof hash === 'string' && /^[0-9a-f]{40,64}$/.test(hash);

const numbers = (/** @type {string} */ version) => (/^(\d+)\.(\d+)\.(\d+)$/.exec(version) ?? []).slice(1).map(Number);
function isNewer(/** @type {string} */ version, /** @type {string} */ than) {
  const [a, b] = [numbers(version), numbers(than)];
  if (!a.length || !b.length) return false;
  const at = a.findIndex((n, i) => n !== b[i]);
  return at >= 0 && a[at] > b[at];
}

/**
 * What the newest npm package says about the phone app (its desktop-checksums.json), or null.
 * @param {any} file
 * @returns {{ version: string; shellHash: string; url: string } | null}
 */
export function readRelease(file) {
  const { version, android } = file ?? {};
  if (typeof version !== 'string' || !isReleaseHash(android?.shellHash)) return null;
  // The browser opens it, so nothing but a file of our own releases will do.
  if (typeof android.url !== 'string' || !android.url.startsWith(DOWNLOADS) || !/^[\w./-]+\.apk$/.test(android.url.slice(DOWNLOADS.length)) || android.url.includes('..')) return null;
  return { version, shellHash: android.shellHash, url: android.url };
}

/**
 * The release, if it is worth downloading. It can be older than this app: the CDN takes a while to
 * notice a release, and Android refuses to go back.
 * @param {{ version: string; shellHash: unknown }} own
 * @param {ReturnType<typeof readRelease>} release
 */
export const updateFor = (own, release) =>
  (release && isReleaseHash(own.shellHash) && release.shellHash !== own.shellHash && isNewer(release.version, own.version) ? release : null);
