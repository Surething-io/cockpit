import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { parseCron, validTaskCron } from './taskSchedule';

// Contract: a cron the previous release stored and could match keeps exactly the
// same calendar, and every expression is either runnable or rejected — the
// validator and the evaluator never disagree.

let home: string;
let scheduler: typeof import('../server/scheduledTasks');
beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'cockpit-cron-grammar-'));
  vi.stubEnv('COCKPIT_HOME', home);
  scheduler = await import('../server/scheduledTasks');
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(home, { recursive: true, force: true });
});

// The field parser shipped before directory tasks (aa7cc927), kept as the oracle.
function legacyField(field: string, min: number, max: number): number[] {
  const values: number[] = [];
  for (const part of field.split(',')) {
    if (part === '*') {
      for (let i = min; i <= max; i++) values.push(i);
    } else if (part.includes('/')) {
      const [range, stepStr] = part.split('/');
      const step = parseInt(stepStr, 10);
      if (!(step > 0)) continue;
      const start = range === '*' ? min : parseInt(range, 10);
      for (let i = start; i <= max; i += step) values.push(i);
    } else if (part.includes('-')) {
      const [a, b] = part.split('-').map(Number);
      for (let i = a; i <= b; i++) values.push(i);
    } else {
      values.push(parseInt(part, 10));
    }
  }
  return [...new Set(values)].sort((a, b) => a - b);
}

const BOUNDS: Array<[number, number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]];

// Atoms whose meaning the legacy parser got right. Excluded on purpose, with
// their deliberate new meaning pinned below: `a-b/s` (legacy ignored b), and
// day-of-week 7 (legacy never matched it; cron reads it as Sunday).
const legacyAtom = ([min, max]: [number, number]) => fc.oneof(
  fc.constant('*'),
  fc.integer({ min, max }).map(String),
  fc.tuple(fc.integer({ min, max }), fc.integer({ min, max }))
    .map(([a, b]) => `${Math.min(a, b)}-${Math.max(a, b)}`),
  fc.integer({ min: 1, max: max - min + 1 }).map(s => `*/${s}`),
  fc.tuple(fc.integer({ min, max }), fc.integer({ min: 1, max: 20 })).map(([a, s]) => `${a}/${s}`),
);
const legacyField$ = (bounds: [number, number]) =>
  fc.array(legacyAtom(bounds), { minLength: 1, maxLength: 3 }).map(atoms => atoms.join(','));
const legacyExpr = fc.tuple(...BOUNDS.map(legacyField$));

// Anything a hand-edited or old registry might hold, valid or not.
const anyAtom = fc.oneof(
  legacyAtom([0, 99]),
  fc.constantFrom('7', '1-7', 'MON', 'MON-FRI', '*-5', '5-1', '1/0', '', 'x', '60', '?'),
);
const anyExpr = fc.tuple(
  fc.array(anyAtom, { minLength: 1, maxLength: 2 }).map(a => a.join(',')),
  fc.array(anyAtom, { minLength: 1, maxLength: 2 }).map(a => a.join(',')),
  fc.array(anyAtom, { minLength: 1, maxLength: 2 }).map(a => a.join(',')),
);

describe('cron grammar', () => {
  it('keeps every legacy calendar the previous parser could match', () => {
    fc.assert(fc.property(legacyExpr, parts => {
      const parsed = parseCron(parts.join(' '));
      expect(parsed).not.toBeNull();
      const fields = [parsed!.minutes, parsed!.hours, parsed!.doms, parsed!.months, parsed!.dows];
      fields.forEach((field, i) => {
        expect(field).toEqual(legacyField(parts[i], ...BOUNDS[i]).filter(v => v <= BOUNDS[i][1]));
      });
    }), { numRuns: 2000 });
  });

  it('accepts an expression exactly when the scheduler can run it', () => {
    const after = new Date('2027-01-01T00:00:00Z');
    fc.assert(fc.property(anyExpr, ([minute, hour, dow]) => {
      // Day of month and month stay "*", so every parsed expression has a date.
      const expr = `${minute} ${hour} * * ${dow}`;
      expect(scheduler.getNextCronTime(expr, after, 'UTC') > 0).toBe(validTaskCron(expr));
    }), { numRuns: 1000 });
  });

  it.each([
    ['0 9 * * 7', '0 9 * * 0'],
    ['0 9 * * 1-7', '0 9 * * *'],
    ['0 9 * * 5-7', '0 9 * * 0,5,6'],
    ['0 9 * * 1-5/2', '0 9 * * 1,3,5'],
  ])('reads %s as standard cron (%s)', (legacy, standard) => {
    expect(parseCron(legacy)).toEqual(parseCron(standard));
  });

  it('keeps a weekly cron that names Sunday as 7 scheduled', () => {
    const now = new Date('2027-01-01T00:00:00Z');
    expect(scheduler.getNextCronTime('0 9 * * 1-7', now, 'UTC')).toBeGreaterThan(now.getTime());
  });
});
