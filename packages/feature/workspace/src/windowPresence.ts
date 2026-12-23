/**
 * What windows and the server say to each other about where the user is
 * (`cockpit focus`, `cockpit session <id> show`). Browser-safe: no node imports.
 *
 *   window → server   POST /api/windows/report: its place, on focus and on change
 *   server → window   global-state WindowCall, addressed by windowId
 *   window → server   POST /api/windows/ack: proof that this window is alive
 */
export interface WindowPlace {
  cwd: string;
  /** null: a blank chat, or not known yet. */
  sessionId: string | null;
  view: 'agent' | 'explorer' | 'console' | null;
}

export interface WindowReport extends WindowPlace {
  windowId: string;
  /** The window has the keyboard focus right now. */
  focused: boolean;
  /** It can be sent anywhere; a page showing one project alone cannot. */
  canShow: boolean;
}

/** Without a target it only asks "are you there?". */
export interface WindowCall {
  type: 'window-call';
  windowId: string;
  callId: string;
  show?: { cwd: string; sessionId?: string };
}

export function isWindowCall(message: unknown, windowId: string): message is WindowCall {
  const m = message as Partial<WindowCall> | null | undefined;
  return m?.type === 'window-call' && m.windowId === windowId && typeof m.callId === 'string';
}
