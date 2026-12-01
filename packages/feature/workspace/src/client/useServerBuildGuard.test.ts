import { describe, expect, it, vi } from 'vitest';
import { detectServerChange } from './useServerBuildGuard';

vi.mock('@cockpit/shared-ui', () => ({ onWsReconnect: vi.fn() }));

describe('detectServerChange', () => {
  const page = { buildId: 'build-1', serverId: 'server-1' };

  it('detects a restart on the same build', () => {
    expect(detectServerChange(page, { ...page, serverId: 'server-2' })).toBe('restarted');
  });

  it('does not prompt after reconnecting to the same server', () => {
    expect(detectServerChange(page, { ...page })).toBeNull();
  });

  it('recognizes a new build after an update', () => {
    expect(detectServerChange(page, { buildId: 'build-2', serverId: 'server-2' })).toBe('updated');
    expect(detectServerChange({ buildId: 'build-1' }, { buildId: 'build-2' })).toBe('updated');
  });

  it('detects a restart without a build ID', () => {
    expect(detectServerChange({ serverId: 'server-1' }, { serverId: 'server-2' })).toBe('restarted');
  });

  it('ignores missing identity information', () => {
    expect(detectServerChange(page, { buildId: 'build-1' })).toBeNull();
    expect(detectServerChange(page, {})).toBeNull();
  });
});
