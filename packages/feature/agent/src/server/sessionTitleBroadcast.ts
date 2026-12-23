import { Effect } from 'effect';
import { broadcastToGlobalState } from '@cockpit/effect-runtime/server/globalStateBroadcast';
import type { SessionTitleChange } from '../shared/sessionTitle';

/** Tell every window a session's title changed. */
export const broadcastSessionTitle = (change: SessionTitleChange) =>
  Effect.sync(() => broadcastToGlobalState({ type: 'session-title-changed', data: change }));
