import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

// A phone that forced the desktop UI must always have the way back to /m —
// including an empty workspace, which mounts no project (so no project top bar).
vi.mock('@cockpit/shared-ui', async (original) => ({
  ...(await original<typeof import('@cockpit/shared-ui')>()),
  useLayoutMode: () => 'compact',
  useTouchScreen: () => true,
}));

describe('way back to the phone UI', () => {
  it('is offered by the empty workspace (no project open)', async () => {
    const { EmptyState } = await import('./EmptyState');
    const html = renderToStaticMarkup(<EmptyState onBrowseProjects={() => {}} />);
    expect(html).toMatch(/aria-label="(mobile\.useMobile|手机版|Mobile)"/);
  });
});
