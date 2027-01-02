import { describe, expect, it, vi } from 'vitest';
import { rememberChatModel, resolveChatModel } from './useNewChatModelDefaults';

describe('new chat model precedence', () => {
  const native = { status: 'available', model: 'native-model' } as const;

  it('uses the seed for a new chat without a selection', () => {
    expect(resolveChatModel(undefined, true, native, 'fallback')).toEqual({ model: 'native-model', status: 'ready' });
  });

  it('does not apply new-chat defaults to an existing session or explicit model', () => {
    expect(resolveChatModel(undefined, false, native, 'fallback')).toEqual({ model: 'fallback', status: 'ready' });
    expect(resolveChatModel('saved', false, native, 'fallback')).toEqual({ model: 'saved', status: 'ready' });
    expect(resolveChatModel('picked', true, undefined, 'fallback')).toEqual({ model: 'picked', status: 'ready' });
  });

  it('remembers explicit picks separately in browser storage for Claude and Codex', () => {
    const values = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: { setItem: (key: string, value: string) => values.set(key, value) } });
    try {
      rememberChatModel('claude', 'sonnet');
      rememberChatModel('codex', 'gpt-5.6-luna');
      rememberChatModel('claude', 'haiku');
      expect(Object.fromEntries(values)).toEqual({
        'cockpit-last-claude-model': 'haiku',
        'cockpit-last-codex-model': 'gpt-5.6-luna',
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('runs on the built-in model when the config cannot be read', () => {
    expect(resolveChatModel(undefined, true, { status: 'unavailable' }, 'fallback')).toEqual({ model: 'fallback', status: 'unavailable' });
  });

  it('distinguishes an absent model from pending or unreadable config', () => {
    expect(resolveChatModel(undefined, true, { status: 'available', model: null }, 'fallback').status).toBe('ready');
    expect(resolveChatModel(undefined, true, undefined, 'fallback').status).toBe('loading');
    expect(resolveChatModel(undefined, true, { status: 'unavailable' }, 'fallback').status).toBe('unavailable');
  });
});
