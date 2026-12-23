/**
 * Constraint TestsNeverTouchTheRealHome: no test can reach the developer's own data,
 * whatever it imports and whenever it redirects COCKPIT_HOME.
 *
 * The static import below is the point: it is the shape that defeated a redirect in
 * `beforeAll`, so a retention test ran against the real ~/.cockpit/pi/sessions.
 */
import { homedir, userInfo } from 'node:os';
import { join, relative, isAbsolute } from 'node:path';
import { afterEach, describe, expect, inject, it, vi } from 'vitest';
import * as paths from '@cockpit/shared-utils';

const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
};

describe('TestsNeverTouchTheRealHome', () => {
  afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

  it('a statically imported path constant is already inside the run\'s temporary root', () => {
    const root = inject('testHomes');
    expect(inside(root, homedir())).toBe(true);
    const real = userInfo().homedir;
    const dirs = Object.entries(paths).filter(([name, value]) => /_(DIR|FILE)$/.test(name) && typeof value === 'string') as [string, string][];
    expect(dirs.length).toBeGreaterThan(10);
    expect(inside(root, paths.COCKPIT_DIR)).toBe(true);
    expect(inside(root, paths.PI_SESSIONS_DIR)).toBe(true);
    for (const dot of ['.cockpit', '.claude', '.codex']) {
      const leaked = dirs.filter(([, path]) => path === join(real, dot) || inside(join(real, dot), path));
      expect(leaked, `constants under the real ~/${dot}`).toEqual([]);
    }
  });

  it('a test that deletes COCKPIT_HOME still falls back to a temporary directory', async () => {
    vi.stubEnv('COCKPIT_HOME', undefined);
    vi.resetModules();
    const fresh = await import('@cockpit/shared-utils');
    expect(inside(inject('testHomes'), fresh.COCKPIT_DIR)).toBe(true);
  });
});
