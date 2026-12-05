'use client';

import { useEffect, useState } from 'react';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { postSessionByPath } from './useChatHistory';
import type { ToolCallInfo } from './types';

/**
 * The text to show for a tool call's result.
 *
 * History pages carry only a preview of a long result (`resultLength` set — see
 * the server's compactToolResults). Every surface that SHOWS a result goes
 * through here: it shows the preview at once and swaps in the full text when
 * `wanted` (the row is expanded / the modal is open). A finished tool result
 * never changes, so fetched texts are kept for the page's lifetime (bounded).
 */
const MAX_KEPT = 50;
const fullResults = new Map<string, string>();

function display(result: unknown): string {
  return typeof result === 'string' ? result : JSON.stringify(result, null, 2);
}

export function useFullToolResult(
  call: ToolCallInfo | undefined,
  cwd: string | undefined,
  sessionId: string | null | undefined,
  wanted: boolean,
): string | undefined {
  const key = call?.resultLength !== undefined && cwd && sessionId ? `${cwd}\0${sessionId}\0${call.id}` : null;
  const [, setLoaded] = useState(0);
  const full = key ? fullResults.get(key) : undefined;

  useEffect(() => {
    if (!wanted || !key || fullResults.has(key)) return;
    let live = true;
    void BrowserRuntime.runPromiseExit(postSessionByPath({ cwd, sessionId, resultOf: call!.id })).then((exit) => {
      // A failed fetch leaves the preview showing; it already says how much was cut.
      if (exit._tag !== 'Success' || !exit.value || !('result' in exit.value)) return;
      fullResults.delete(key);
      fullResults.set(key, display(exit.value.result));
      if (fullResults.size > MAX_KEPT) fullResults.delete(fullResults.keys().next().value!);
      if (live) setLoaded((n) => n + 1);
    });
    return () => { live = false; };
  }, [wanted, key, cwd, sessionId, call]);

  if (!call?.result) return undefined;
  return full ?? display(call.result);
}
