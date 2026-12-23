import { expect, it, vi } from 'vitest';
import { processState } from './processState';

it('keeps one value per name', () => {
  const a = processState('test.a', () => new Set([1]));
  expect(processState('test.a', () => new Set([2]))).toBe(a);
  expect(processState('test.b', () => new Set([2]))).not.toBe(a);
});

it('two module graphs share the global-state clients', async () => {
  const one = await import('./globalStateBroadcast');
  vi.resetModules();
  const two = await import('./globalStateBroadcast');
  expect(two.broadcastToGlobalState).not.toBe(one.broadcastToGlobalState);
  const got: string[] = [];
  one.globalStateClients.add({ readyState: 1, send: (data) => { got.push(data); } });
  two.broadcastToGlobalState({ type: 'x' });
  expect(got).toEqual(['{"type":"x"}']);
});
