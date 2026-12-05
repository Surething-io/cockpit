/**
 * The extension's code fingerprint — one function, run on both sides:
 *   - the service worker, over the files Chrome is running (fetched from the
 *     extension's own origin), sent to every server in its `hello`;
 *   - the server, over the files on disk Chrome loads the extension from.
 * They differ exactly when Chrome is still running older code: an unpacked
 * extension keeps its old code until it is reloaded, and the manifest
 * version is not bumped per change, so it cannot tell.
 *
 * Plain JS with no `chrome.*` and no Node APIs (only crypto.subtle and
 * TextEncoder, present in both), so the server can import this very file.
 */

/** Every file that ships in the extension (fingerprint.test.mjs checks the list). */
export const FINGERPRINT_FILES = Object.freeze([
  'actions.js',
  'background.js',
  'bubble-hook.js',
  'debugger-session.js',
  'evaluate.js',
  'fingerprint.js',
  'manifest.json',
  'page-core.js',
  'popup.html',
  'popup.js',
  'tab-tools.js',
]);

/**
 * Whether an onInstalled `reason` means Chrome has just loaded the extension's
 * folder afresh — so the files on disk are the code that runs, and may be
 * fingerprinted. True for installing, reloading or updating the extension.
 * A Chrome update or a shared-module update can keep running the cached old
 * worker; recording the folder then would hide that it is stale. Unknown
 * future reasons keep the previous fingerprint too: a wrong "stale" costs one
 * reload, a wrong "current" hides the problem.
 */
export function recordsFingerprint(reason) {
  return reason === 'install' || reason === 'update';
}

/**
 * SHA-256 over every listed file, each framed by its name and byte length so
 * bytes cannot move from one file to the next unnoticed. Returns 16 hex chars.
 * `read(name)` resolves to the file's bytes (Uint8Array or ArrayBuffer).
 */
export async function fingerprint(read) {
  const enc = new TextEncoder();
  const parts = [];
  for (const name of [...FINGERPRINT_FILES].sort()) {
    const bytes = new Uint8Array(await read(name));
    parts.push(enc.encode(`${name}\0${bytes.length}\0`), bytes);
  }
  const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', all));
  return [...digest.slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
