'use client';

import { useCallback, useMemo, useState } from 'react';
import { normalizeCodexSessionId } from './effect/sessionReadClient';

export function sessionKey(cwd: string | undefined, sessionId: string): string {
  const id = sessionId.startsWith('rollout-') ? normalizeCodexSessionId(sessionId) : sessionId;
  return JSON.stringify([cwd, id]);
}

// Suggestions arrive only once, outside transcript history. Keep them in the
// owning page (one per desktop tab, up to the recent-list size on mobile).
export function usePromptSuggestions(limit: number) {
  const [entries, setEntries] = useState<ReadonlyMap<string, string>>(() => new Map());
  const set = useCallback((cwd: string | undefined, sessionId: string | null, text: string | null) => {
    if (!sessionId) return;
    const id = sessionKey(cwd, sessionId);
    setEntries(previous => {
      if (previous.get(id) === (text || undefined)) return previous;
      const next = new Map(previous);
      next.delete(id);
      if (text) next.set(id, text);
      if (next.size > limit) next.delete(next.keys().next().value!);
      return next;
    });
  }, [limit]);
  return useMemo(() => ({
    get: (cwd: string | undefined, sessionId: string | null): string | null =>
      sessionId ? entries.get(sessionKey(cwd, sessionId)) ?? null : null,
    set,
  }), [entries, set]);
}

export type PromptSuggestions = ReturnType<typeof usePromptSuggestions>;
