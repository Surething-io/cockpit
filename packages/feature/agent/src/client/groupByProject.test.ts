import { describe, expect, it } from 'vitest';
import { groupByProject } from './SessionRowParts';

const row = (cwd: string, id: string) => ({ cwd, sessionId: id });

describe('groupByProject', () => {
  it('orders groups by first appearance and keeps row order inside a group', () => {
    const groups = groupByProject([row('/a', '1'), row('/b', '2'), row('/a', '3'), row('/c', '4'), row('/b', '5')]);
    expect(groups.map((g) => g.cwd)).toEqual(['/a', '/b', '/c']);
    expect(groups.map((g) => g.items.map((r) => r.sessionId))).toEqual([['1', '3'], ['2', '5'], ['4']]);
  });
});
