import type { Effect } from 'effect';
import type { FSError } from '@cockpit/effect-core';
import { AGY_SESSIONS_DIR } from '@cockpit/shared-utils';
import type { AcpObject } from '../server/engines/acp/client';
import { acpSessionPath, appendAcpTranscript, listAcpProjects, type AcpSessionStore } from './acpSessionStore';

const AGY_STORE: AcpSessionStore = { root: AGY_SESSIONS_DIR, label: 'Antigravity' };

export function agySessionPath(cwd: string, sessionId: string): string {
  return acpSessionPath(AGY_STORE, cwd, sessionId);
}

export function appendAgyTranscript(cwd: string, sessionId: string, entry: AcpObject): Effect.Effect<string, FSError> {
  return appendAcpTranscript(AGY_STORE, cwd, sessionId, entry);
}

export const listAgyProjects = listAcpProjects(AGY_STORE);
