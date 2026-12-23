/**
 * Constraint OneGlobalStateBroadcaster: only globalStateBroadcast.ts sends to the
 * /ws/global-state clients, and only wsServer.ts adds and removes them.
 *
 * Why: five modules reached for the client set through its globalThis name instead of the
 * module. When the set moved, their notices (session titles, queues, consoles) went to nobody,
 * without an error, and tests that filled the same name by hand stayed green.
 */
import { readdirSync, readFileSync } from 'fs';
import { join, sep } from 'path';
import { expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const ALLOWED = ['packages/shared/effect-runtime/src/server/globalStateBroadcast.ts', 'src/lib/wsServer.ts'];

const code = (f: string) => readFileSync(join(ROOT, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');

it('no other source file touches the client set', () => {
  const files = ['packages', 'src'].flatMap((d) => readdirSync(join(ROOT, d), { recursive: true, encoding: 'utf8' }).map((f) => join(d, f).split(sep).join('/')))
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$|node_modules/.test(f));
  expect(files.length).toBeGreaterThan(1000);
  expect(files.filter((f) => /globalStateClients/i.test(code(f)) && !ALLOWED.includes(f))).toEqual([]);
});
