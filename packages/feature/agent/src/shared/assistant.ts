/** Global-state message: another session, or none, is the assistant now. */
export const ASSISTANT_MESSAGE = 'assistant-changed';

/** An ordinary session the user reaches from anywhere through the floating bubble (PDR-0007). */
export interface AssistantSession {
  cwd: string;
  sessionId: string;
}

/** GET /api/assistant */
export interface AssistantState {
  session: AssistantSession | null;
  /** It is held up by an open card (`cockpit secret` / `ask` / `--confirm`). */
  asking: boolean;
}

/** What its entry shows, on the desktop bubble and on the phone: a question first, then the run, then a reply not seen. */
export type AssistantStatus = 'asking' | 'running' | 'unread';

export function assistantStatus(asking: boolean, sessionStatus: string | undefined): AssistantStatus | null {
  if (asking) return 'asking';
  if (sessionStatus === 'loading') return 'running';
  return sessionStatus === 'unread' ? 'unread' : null;
}
