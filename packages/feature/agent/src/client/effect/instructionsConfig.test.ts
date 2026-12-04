import { Effect, Fiber, Stream } from 'effect';
import { afterEach, expect, it, vi } from 'vitest';
import { saveInstructionsConfig, watchInstructionsConfig } from './agentClient';

afterEach(() => vi.unstubAllGlobals());

it('uses one reload per save and keeps late responses out of the active instruction tree', async () => {
  vi.stubGlobal('window', {});
  const pending = new Map<string, Array<{
    response: ReturnType<typeof Promise.withResolvers<Response>>;
    signal: AbortSignal | null | undefined;
  }>>();
  vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
    if (init.method === 'POST') return Promise.resolve(Response.json({ success: true }));
    const response = Promise.withResolvers<Response>();
    const requests = pending.get(url) ?? [];
    requests.push({ response, signal: init.signal });
    pending.set(url, requests);
    return response.promise;
  }));

  const snapshots: string[][] = [];
  const subscription = Effect.runFork(watchInstructionsConfig('/work').pipe(
    Stream.runForEach((state) => Effect.sync(() => {
      snapshots.push([...state.global, ...state.project].flatMap((node) => 'text' in node ? [node.text] : []));
    })),
  ));
  const globalUrl = '/api/instructions/config?scope=global';
  const projectUrl = '/api/instructions/config?cwd=%2Fwork';
  const document = (text: string) => Response.json({ instructions: [{ id: text, text }] });

  try {
    await vi.waitFor(() => expect(pending.get(projectUrl)).toHaveLength(1));
    await Effect.runPromise(saveInstructionsConfig({ cwd: '/work', instructions: [] }));
    await vi.waitFor(() => expect(pending.get(projectUrl)).toHaveLength(2));
    expect(pending.get(globalUrl)).toHaveLength(2);
    expect(pending.get(globalUrl)?.[0].signal?.aborted).toBe(true);
    expect(pending.get(projectUrl)?.[0].signal?.aborted).toBe(true);

    pending.get(globalUrl)![1].response.resolve(document('* Global'));
    pending.get(projectUrl)![1].response.resolve(document('* Saved'));
    await vi.waitFor(() => expect(snapshots.at(-1)).toEqual(['* Global', '* Saved']));
    pending.get(globalUrl)![0].response.resolve(document('* Old global'));
    pending.get(projectUrl)![0].response.resolve(document('* Deleted'));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(snapshots.filter((snapshot) => snapshot.length)).toEqual([['* Global', '* Saved']]);
  } finally {
    await Effect.runPromise(Fiber.interrupt(subscription));
  }
});
