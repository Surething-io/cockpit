/**
 * Constraint ApiRoutesLiveInPackages: a `src/app/api/**\/route.ts` only mounts a handler
 * from a package. Besides `runtime` / `dynamic` literals it holds nothing but re-exports, and
 * in projectGraph the call that connects the code index to the file watcher of src/lib.
 *
 * Why: `src/` is framework boot, and nothing may depend on it (MODULES.md). Handlers written
 * there were imported back by packages through `@/app/...`.
 */
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { expect, it } from 'vitest';

const API = join(__dirname, '../src/app/api');
const MOUNT = /^export (?:\*|(?:type )?\{[^}]*\}) from ['"]@cockpit\/feature-[^'"]+\/server\/[^'"]+['"];?$/gm;
const OPTION = /^export const (?:runtime|dynamic) = ['"][a-z-]+['"];?$/gm;

const WATCHER = /^import \{ wireCodeIndexToFileWatcher \} from '@\/lib\/codeIndexSync';\nwireCodeIndexToFileWatcher\(\);$/m;

it('every API route file only mounts a package handler', () => {
  const routes = readdirSync(API, { recursive: true, encoding: 'utf8' }).filter((f) => /(^|[\\/])route\.tsx?$/.test(f));
  expect(routes.length).toBeGreaterThan(100);
  const code = (f: string) => readFileSync(join(API, f), 'utf8').replaceAll('\r\n', '\n').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');
  const holding = routes.filter((f) => !code(f).match(MOUNT) || code(f).replace(MOUNT, '').replace(OPTION, '').replace(WATCHER, '').trim());
  expect(holding).toEqual([]);
});
