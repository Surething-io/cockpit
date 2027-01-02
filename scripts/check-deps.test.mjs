import { describe, expect, it } from 'vitest';
import { problems, severeAdvisories } from './check-deps.mjs';

const advisory = (id, severity = 'high', name = 'lib') => ({ severity, name, title: `about ${id}`, url: `https://github.com/advisories/${id}` });
const report = (...via) => ({ vulnerabilities: { lib: { via }, user: { via: ['lib'] } } });
const entry = (over = {}) => ({ advisories: ['GHSA-1'], reason: 'not reachable', expires: '2027-03-01', ...over });
const TODAY = '2027-03-01';

describe('dependency check', () => {
  it('takes each severe advisory once and leaves the rest', () => {
    const found = severeAdvisories(report(advisory('GHSA-1'), advisory('GHSA-1'), advisory('GHSA-2', 'critical'), advisory('GHSA-3', 'moderate')));
    expect(found.map(({ id }) => id)).toEqual(['GHSA-1', 'GHSA-2']);
  });

  it('does not take a failed audit for a clean one', () => {
    expect(() => severeAdvisories({ message: 'registry unreachable' })).toThrow('registry unreachable');
    expect(() => severeAdvisories(undefined)).toThrow('no report');
  });

  it('reports an advisory nobody judged, also in a package with an ignored one', () => {
    const found = severeAdvisories(report(advisory('GHSA-1'), advisory('GHSA-2')));
    expect(problems(found, [entry()], TODAY)).toEqual([expect.stringContaining('GHSA-2')]);
  });

  it('ignores through the expiry date and no longer', () => {
    const found = severeAdvisories(report(advisory('GHSA-1')));
    expect(problems(found, [entry()], TODAY)).toEqual([]);
    expect(problems(found, [entry()], '2027-03-02')).toEqual([expect.stringContaining('ignored until 2027-03-01')]);
  });

  it('refuses an entry without a reason or a date, and one that is no longer needed', () => {
    const found = severeAdvisories(report(advisory('GHSA-1')));
    for (const bad of [{ reason: ' ' }, { expires: undefined }, { expires: 'later' }]) {
      expect(problems(found, [entry(bad)], TODAY)).toEqual([expect.stringContaining('needs'), expect.stringContaining('GHSA-1')]);
    }
    expect(problems([], [entry()], TODAY)).toEqual([expect.stringContaining('no longer reported')]);
  });
});
