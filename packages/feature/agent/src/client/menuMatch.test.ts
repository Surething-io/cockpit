import { describe, expect, it } from 'vitest';
import { matchRank, offsetQuery, offsetRank } from './menuMatch';

describe('menu search', () => {
  it.each([
    ['UTC+8 Asia/Shanghai', 'SHANG', 0],
    ['UTC+8 Asia/Shanghai', 'shang', 0],
    ['UTC+8 Asia/Shanghai', 'ngha', 2],
    ['UTC+8 Asia/Shanghai', 'shg', 1],
    ['UTC+8 Asia/Shanghai', 'Shg', 1],
    ['UTC-5 America/New_York', 'ny', 1],
    ['UTC-5 America/New_York', 'york', 0],
    ['UTC+8 Asia/Hong_Kong', 'shg', null],
    ['UTC+8 Asia/Shanghai', 'tokyo', null],
    ['UTC+8 Asia/Shanghai', 'shang hai', 0],
    ['UTC+8 Asia/Shanghai', "shang'hai", 0],
    ['UTC+8 Asia/Shanghai', 'ｓｈａｎｇ', 0],
    ['UTC-5 America/New_York', 'new york', 1],
    ['UTC+8 Asia/Shanghai', "'", null],
    ['Claude', '', 0],
  ])('ranks %s for %s', (text, query, rank) => {
    expect(matchRank(text, query)).toBe(rank);
  });

  it.each([
    ['utc+8', 'utc+8'], ['UTC+8', 'utc+8'], ['utc 8', 'utc+8'], ['gmt-3:30', 'utc-3:30'],
    ['+0530', 'utc+5:30'], ['-5', 'utc-5'], ['utc-0', 'utc+0'], ['utc+08:00', 'utc+8'],
    ['ｕｔｃ＋８', 'utc+8'], ['utc＋5：30', 'utc+5:30'],
    ['shanghai', null], ['8', null],
  ])('reads %s as an offset query', (query, offset) => {
    expect(offsetQuery(query)).toBe(offset);
  });

  it('matches the offset token, not digits elsewhere in the label', () => {
    expect(offsetRank('UTC+8 Asia/Shanghai', 'utc+8')).toBe(0);
    expect(offsetRank('UTC+5:30 Asia/Kolkata', 'utc+5')).toBe(1);
    expect(offsetRank('UTC+5:30 Asia/Kolkata', 'utc+5:30')).toBe(0);
    expect(offsetRank('UTC+10 Australia/Sydney', 'utc+1')).toBeNull();
    expect(offsetRank('UTC-8 America/Los_Angeles', 'utc+8')).toBeNull();
  });
});
