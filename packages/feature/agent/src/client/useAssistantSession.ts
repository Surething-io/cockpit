'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Exit } from 'effect';
import { useTranslation } from 'react-i18next';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { toast, useWebSocket } from '@cockpit/shared-ui';
import { ASSISTANT_MESSAGE, type AssistantState } from '../shared/assistant';
import { loadAssistant, saveAssistantMark } from './effect/assistantClient';
import { globalStateFeedUrlForPage } from './globalStateFeed';

const NONE: AssistantState = { session: null, asking: false };

/** The session marked as the assistant (PDR-0007), the same in every window. `initial`: what the server rendered. */
export function useAssistantSession(initial: AssistantState = NONE) {
  const { t } = useTranslation();
  const [state, setState] = useState<AssistantState>(initial);
  const request = useRef(0);

  const reload = useCallback(() => {
    const id = ++request.current;
    void BrowserRuntime.runPromiseExit(loadAssistant).then((exit) => {
      if (id !== request.current || !Exit.isSuccess(exit)) return;
      const next = exit.value;
      setState((prev) => (prev.asking === next.asking && prev.session?.sessionId === next.session?.sessionId
        && prev.session?.cwd === next.session?.cwd ? prev : next));
    });
  }, []);
  useEffect(() => { reload(); }, [reload]);

  const onMessage = useCallback((raw: unknown) => {
    const type = (raw as { type?: string } | null)?.type;
    if (type === ASSISTANT_MESSAGE || type === 'secret-requests-changed') reload();
  }, [reload]);
  // A socket that opens (again) may have missed either message.
  useWebSocket({ url: globalStateFeedUrlForPage(), onMessage, onOpen: reload });

  const mark = useCallback((sessionId: string, cwd: string, marked: boolean) => {
    void BrowserRuntime.runPromiseExit(saveAssistantMark(sessionId, cwd, marked)).then((exit) => {
      if (Exit.isFailure(exit)) toast(t('assistant.failed'), 'error');
      reload();
    });
  }, [reload, t]);

  return { session: state.session, asking: state.asking, mark };
}
