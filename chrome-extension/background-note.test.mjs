// A command a background tab runs through DOM events says so — unless the page
// already said what happened. "Nothing moved" must reach the caller, not be
// replaced by "show the tab, then repeat", which sends it to retry in vain.
import { beforeAll, describe, expect, it } from 'vitest';

const listener = () => ({ addListener() {}, removeListener() {} });
globalThis.chrome = {
  runtime: { id: 'test' },
  debugger: { onDetach: listener(), onEvent: listener() },
  tabs: { get: async () => ({ id: 1, active: false }), onRemoved: listener(), onUpdated: listener() },
};

let coreResult;
let trustedInput;
beforeAll(async () => {
  const tools = await import('./tab-tools.js');
  tools.initTabTools({ runCore: async () => coreResult });
  trustedInput = tools.trustedInput;
});

describe('scroll in a background tab', () => {
  it('keeps the page note when nothing moved', async () => {
    coreResult = { scrolled: 'down', moved: 0, note: 'Nothing moved: no box under the viewport centre can scroll down any further.' };
    const res = await trustedInput({ tabId: 1 }, 'scroll', { direction: 'down' });
    expect(res).toMatchObject({ input: 'dom', moved: 0 });
    expect(res.note).toMatch(/^Nothing moved/);
  });

  it('says the tab is in the background when it did scroll', async () => {
    coreResult = { scrolled: 'down', moved: 600, container: 'page' };
    const res = await trustedInput({ tabId: 1 }, 'scroll', { direction: 'down' });
    expect(res).toMatchObject({ input: 'dom', moved: 600 });
    expect(res.note).toMatch(/in the background/);
  });
});
