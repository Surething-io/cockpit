import { broadcastToGlobalState } from '@cockpit/effect-runtime/server/globalStateBroadcast';
import { getSessionFilePath, mutateJsonFile, readJsonFile } from '@cockpit/shared-utils';

/** The per-session slice of the project state file the chat tabs persist (see /api/project-state). */
interface ProjectSessionState {
  noHistories?: Record<string, boolean>;
}

/**
 * Set a session's "No history context" toggle, in the same project state file
 * the chat tabs persist. The project-state route merges per session id, so this
 * survives a tab's own write of the other sessions. False removes the key:
 * absent is the default.
 *
 * Scheduled tasks read the toggle at fire time (readSessionNoHistory); this is
 * how a task created or moved by the server gets its setting.
 */
export async function setSessionNoHistory(cwd: string, sessionId: string, noHistory: boolean): Promise<void> {
  await mutateJsonFile<ProjectSessionState>(getSessionFilePath(cwd), {}, (state) => {
    const noHistories = { ...state.noHistories };
    if (noHistory) noHistories[sessionId] = true;
    else delete noHistories[sessionId];
    return { ...state, noHistories };
  });
  announceProjectStateChange(cwd);
}

/**
 * Tell open chat windows the file changed, exactly as POST /api/project-state
 * does, so a tab showing this session takes the new value instead of holding
 * the old one (workspace sessionSettingsSync.ts).
 */
function announceProjectStateChange(cwd: string): void {
  broadcastToGlobalState({ type: 'project-state-changed', cwd, closedSessionIds: [] });
}

/** A task that moves to another session keeps its setting there. */
export async function carrySessionNoHistory(cwd: string, from: string, to: string): Promise<void> {
  if (from === to) return;
  const state = await readJsonFile<ProjectSessionState>(getSessionFilePath(cwd), {});
  if (state.noHistories?.[from]) await setSessionNoHistory(cwd, to, true);
}
