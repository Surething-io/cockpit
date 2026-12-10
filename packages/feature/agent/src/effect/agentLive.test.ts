import { Effect } from 'effect';
import { describe, expect, it } from 'vitest';
import { AgentService } from '@cockpit/effect-services';
import { AgentServiceLive } from './agentLive';

const chat = (provider: 'ark' | 'bailian') => Effect.runPromise(Effect.flip(
  Effect.flatMap(AgentService, (agent) => agent.chat({ provider, model: 'm', messages: [{ role: 'user', content: 'hi' }] }))
    .pipe(Effect.provide(AgentServiceLive)),
));

describe('AgentService', () => {
  it.each(['ark', 'bailian'] as const)('refuses %s: it runs only on the Pi runtime, which reads its key and model table', async (provider) => {
    const error = await chat(provider);
    expect(error).toMatchObject({ provider, kind: 'unsupported-engine' });
  });
});
