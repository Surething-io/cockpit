import { describe, expect, it } from 'vitest';
import { byProjectOrder } from './projectOrder';

describe('byProjectOrder', () => {
  it('follows the sidebar and puts projects not open there last, by path', () => {
    expect(['/z', '/a', '/y', '/m'].sort(byProjectOrder(['/m', '/a']))).toEqual(['/m', '/a', '/y', '/z']);
  });
});
