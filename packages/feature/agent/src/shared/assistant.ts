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
