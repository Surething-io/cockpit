/**
 * `file:` URL → local path, for code that cannot use node:url (the browser). The one place
 * a `file:` link in an agent's reply becomes a path; parse order matters, so it is not to be
 * re-done inline:
 *  - `?` / `#` are split off the RAW url first — decoding first would turn a filename's
 *    `%23` into a `#` and cut the name there;
 *  - then each segment is percent-decoded;
 *  - `/C:/x` (or `/C|/x`) is a Windows drive path, and a non-`localhost` host is a UNC share;
 *    both come back in Windows form (`C:\x`, `\\host\share\x`) so they compare against a
 *    Windows cwd. Anything else is a POSIX path.
 * Matches Node's `fileURLToPath` for the shapes it accepts (pinned by fileUrl.test.ts).
 * Returns null for a non-`file:` url or one with an undecodable escape.
 */
export function fileUrlToPath(url: string): string | null {
  const match = /^file:(?:\/\/([^/?#]*))?([^?#]*)/i.exec(url)
  if (!match) return null
  const host = match[1] ?? ''
  let raw = match[2]
  let path: string
  try { path = raw.split('/').map(decodeURIComponent).join('/') } catch { return null }
  if (host && host.toLowerCase() !== 'localhost') {
    return `\\\\${host}${path.replace(/\//g, '\\')}`
  }
  const drive = /^\/([A-Za-z])[:|](\/|$)/.exec(path)
  if (drive) {
    raw = path.slice(drive[0].length)
    return `${drive[1]}:\\${raw.replace(/\//g, '\\')}`
  }
  return path || null
}

/** The raw `?query` and `#hash` of a url, without their markers ('' when absent). */
export function urlSuffix(url: string): { query: string; hash: string } {
  const hashAt = url.indexOf('#')
  const hash = hashAt >= 0 ? url.slice(hashAt + 1) : ''
  const beforeHash = hashAt >= 0 ? url.slice(0, hashAt) : url
  const queryAt = beforeHash.indexOf('?')
  return { query: queryAt >= 0 ? beforeHash.slice(queryAt + 1) : '', hash }
}
