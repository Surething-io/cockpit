/** A drive (`C:\…`, `C:/…`) or UNC (`\\server\…`) path. */
const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;

/**
 * Last segment of an absolute path, whichever OS the server runs on: the name a
 * project goes by, or a file's name. Not node's `basename`, which in a browser
 * bundle would follow the viewer's rules rather than the server's. `\` separates
 * only in a Windows path; elsewhere it is an ordinary character in a name.
 */
export function pathBaseName(path: string): string {
  const parts = path.split(WINDOWS_PATH.test(path) ? /[\\/]+/ : '/');
  return parts.filter(Boolean).pop() ?? path;
}
