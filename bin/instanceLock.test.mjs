/**
 * On Windows any operation on a file another contender is deleting, renaming or reading
 * can be refused for a moment (EPERM / EACCES / EBUSY). Losing or winning the lock must
 * not depend on that: whichever single operation on a shared file is refused once, the
 * outcome is the same as if it had not been. The real race only hits this now and then,
 * so the refusals are injected here, one operation at a time.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const fault = vi.hoisted(() => ({ code: '', at: -1, forever: false, calls: 0 }));

vi.mock('fs', async (importOriginal) => {
  const real = await importOriginal();
  const refusable = (name, sharedArg) => (...args) => {
    // Temp files have unique names, so no other contender touches them.
    if (!String(args[sharedArg]).endsWith('.tmp')) {
      const n = fault.calls++;
      if (n === fault.at || (fault.forever && n > fault.at)) {
        throw Object.assign(new Error(`${fault.code}: ${name}`), { code: fault.code });
      }
    }
    return real[name](...args);
  };
  const mocked = {
    ...real,
    readFileSync: refusable('readFileSync', 0),
    linkSync: refusable('linkSync', 1),
    renameSync: refusable('renameSync', 1),
  };
  return { ...mocked, default: mocked };
});

const real = await vi.importActual('fs');
const { createHash } = await import('crypto');
const { tmpdir } = await import('os');
const { join } = await import('path');
const { acquireInstanceLock } = await import('./instanceLock.mjs');

const DEAD_PID = 2 ** 30; // above any pid the OS hands out
const stale = JSON.stringify({ pid: DEAD_PID });
const claimName = `server.lock.claim-${createHash('sha256').update(stale).digest('hex').slice(0, 16)}`;

const dirs = [];
afterAll(() => { for (const d of dirs) real.rmSync(d, { recursive: true, force: true }); });
beforeEach(() => Object.assign(fault, { code: '', at: -1, forever: false, calls: 0 }));

const scenarios = {
  'fresh data dir': { files: {}, ok: true },
  'lock held by a live process': { files: { 'server.lock': JSON.stringify({ pid: process.pid }) }, ok: false },
  'lock left by a dead process': { files: { 'server.lock': stale }, ok: true },
  'takeover already claimed by a live process': {
    files: { 'server.lock': stale, [claimName]: String(process.pid) }, ok: false,
  },
  'takeover claimed by a process that died': {
    files: { 'server.lock': stale, [claimName]: String(DEAD_PID) }, ok: true,
  },
};

function run(files, inject) {
  const home = real.mkdtempSync(join(tmpdir(), 'cockpit-lock-fault-'));
  dirs.push(home);
  for (const [name, body] of Object.entries(files)) real.writeFileSync(join(home, name), body);
  Object.assign(fault, { code: '', at: -1, forever: false, calls: 0 }, inject);
  return acquireInstanceLock(home);
}

describe('instance lock under Windows sharing violations', () => {
  for (const [name, { files, ok }] of Object.entries(scenarios)) {
    it(`${name}: one refused operation does not change the outcome`, () => {
      expect(run(files).ok).toBe(ok);
      const operations = fault.calls;
      expect(operations).toBeGreaterThan(0);
      for (const code of ['EPERM', 'EACCES', 'EBUSY']) {
        for (let at = 0; at < operations; at++) {
          expect(run(files, { code, at }).ok, `${code} on operation ${at}`).toBe(ok);
        }
      }
    });
  }

  it('a refusal that never clears is reported, not taken as a won or lost lock', () => {
    expect(() => run({}, { code: 'EPERM', at: 0, forever: true })).toThrow('EPERM');
  });
});
