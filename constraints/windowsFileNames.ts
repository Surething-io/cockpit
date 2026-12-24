/**
 * Makes a test fail here the way it would on Windows when it creates a file or directory
 * whose name Windows does not allow. Such names are usually built from data
 * (`title-${JSON.stringify(x)}.jsonl`), so reading the source does not find them.
 *
 * Only paths under the temporary directory are checked: that is where tests create files.
 */
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

/** The first part of `path` Windows would refuse, or null. A backslash there is a separator, not a name. */
export function windowsRefuses(path: string): string | null {
  return path.split('/').find((name) => name !== '.' && name !== '..' && (/[<>:"|?*\\\u0000-\u001f]/.test(name) || /[. ]$/.test(name))) ?? null;
}

const INSTALLED = Symbol.for('cockpit.test.windowsFileNames');

/** `exempt`: the running test needs such names and skips itself on Windows. */
export function refuseWindowsFileNames(exempt: () => boolean): void {
  const state = globalThis as { [INSTALLED]?: () => boolean };
  const installed = !!state[INSTALLED];
  state[INSTALLED] = exempt;
  if (installed || process.platform === 'win32') return;

  const roots = [tmpdir(), fs.realpathSync(tmpdir())].map((root) => `${root.replace(/\/+$/, '')}/`);
  const check = (target: unknown) => {
    const path = target instanceof URL ? fileURLToPath(target) : target;
    if (typeof path !== 'string') return;
    const root = roots.find((r) => path.startsWith(r));
    const name = root && windowsRefuses(path.slice(root.length));
    if (!name || state[INSTALLED]!()) return;
    throw Object.assign(new Error(
      `ENOENT: Windows does not allow the name ${JSON.stringify(name)} (${path}). Use another name, or skip the test on Windows and list it in constraints/isolatedHome.setup.ts.`,
    ), { code: 'ENOENT', path });
  };
  for (const name of ['writeFileSync', 'appendFileSync', 'mkdirSync'] as const) {
    const original = fs[name] as (...args: unknown[]) => unknown;
    (fs as unknown as Record<string, unknown>)[name] = (...args: unknown[]) => { check(args[0]); return original(...args); };
  }
  for (const name of ['writeFile', 'appendFile', 'mkdir'] as const) {
    const original = fs.promises[name] as (...args: unknown[]) => Promise<unknown>;
    (fs.promises as unknown as Record<string, unknown>)[name] = async (...args: unknown[]) => { check(args[0]); return original(...args); };
  }
  syncBuiltinESMExports(); // named imports of node:fs see the replacements too
}
