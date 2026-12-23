import { relativeToRoot } from '@cockpit/shared-utils/pathWithin';

const isWindows = (path: string) => /^[A-Za-z]:|^\\\\/.test(path);
/** One spelling of a Windows path: a language server may write `c:` for the project's `C:`. */
const spell = (path: string) => path.replaceAll('\\', '/').replace(/^[a-z](?=:)/, (drive) => drive.toUpperCase());

/**
 * An absolute path as the file tree names it: relative to the project, with `/` on every
 * system. A file outside the project keeps its absolute path.
 */
export function treePath(cwd: string, file: string): string {
  if (!isWindows(cwd)) return relativeToRoot(cwd, file) || file;
  return relativeToRoot(spell(cwd), spell(file)) || file;
}
