/**
 * Shared shortId utility: deterministic CRC32 → 4-character [a-z] mapping.
 *
 * Used by BrowserBridge and TerminalBridge to avoid duplicate implementations.
 */

export function crc32(str: string): number {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i);
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xEDB88320 : 0);
    }
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/**
 * Words a short id must never be: every four-letter collection verb of the CLI
 * (bin/cli/registry.mjs), plus `help`.
 *
 * The CLI reads `cockpit <domain> <word> …` as a verb when `<word>` is one, so a
 * bubble whose id came out as `open` or `list` could never be addressed. The
 * registry's verbs are checked against this set by
 * constraints/cli-verbs-never-collide-with-ids.test.ts — add a verb there, and
 * that test says to add it here.
 */
export const RESERVED_SHORT_IDS: ReadonlySet<string> = new Set([
  'crap', 'diff', 'file', 'help', 'list', 'maps', 'mark', 'open', 'send', 'show', 'star', 'tabs', 'wait',
]);

function letters(hash: number): string {
  let id = '';
  let val = hash;
  for (let i = 0; i < 4; i++) {
    id += String.fromCharCode(97 + (val % 26)); // a-z
    val = Math.floor(val / 26);
  }
  return id;
}

/**
 * Four letters a–z for `fullId`. Deterministic: the server, the UI and the CLI
 * all derive the same id from the same full id. An id that would be a reserved
 * word is re-hashed with a salt until it is not — every other id keeps the
 * value it always had.
 */
export function toShortId(fullId: string): string {
  let id = letters(crc32(fullId));
  for (let salt = 1; RESERVED_SHORT_IDS.has(id); salt++) {
    id = letters(crc32(`${fullId}#${salt}`));
  }
  return id;
}
