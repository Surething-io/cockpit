'use client';

import { useEffect, useState } from 'react';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { usePageVisible } from '@cockpit/shared-ui';
import { fetchGitHead } from '@cockpit/feature-explorer';

/**
 * The branch checked out in `cwd` (short hash when detached), for the /m chat
 * header; null until known and outside a git repository.
 *
 * Re-read when the chat comes on screen, when the page becomes visible again
 * and when a run starts or ends (an agent may switch branches). Deliberately
 * not live through /ws/watch as on the desktop: that socket keeps a recursive
 * file watch on the whole project, too much for one label.
 */
export function useGitHead({ cwd, enabled, isRunning }: { cwd: string; enabled: boolean; isRunning: boolean }): string | null {
  const [head, setHead] = useState<string | null>(null);
  const active = usePageVisible() && enabled;

  useEffect(() => {
    if (!active) return;
    let stale = false;
    void BrowserRuntime.runPromiseExit(fetchGitHead(cwd)).then((exit) => {
      // On failure keep the last known name.
      if (!stale && exit._tag === 'Success') setHead(exit.value.head);
    });
    return () => { stale = true; };
  }, [cwd, active, isRunning]);

  return head;
}
