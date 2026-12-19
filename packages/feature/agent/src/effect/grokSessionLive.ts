import type { Effect } from 'effect';
import type { FSError } from '@cockpit/effect-core';
import { GROK_SESSIONS_DIR } from '@cockpit/shared-utils';
import type { AcpObject } from '../server/engines/acp/client';
import { acpSessionPath, appendAcpTranscript, listAcpProjects, type AcpSessionStore } from './acpSessionStore';

const GROK_STORE: AcpSessionStore = { root: GROK_SESSIONS_DIR, label: 'Grok' };

export function grokSessionPath(cwd: string, sessionId: string): string {
  return acpSessionPath(GROK_STORE, cwd, sessionId);
}

export function appendGrokTranscript(cwd: string, sessionId: string, entry: AcpObject): Effect.Effect<string, FSError> {
  return appendAcpTranscript(GROK_STORE, cwd, sessionId, entry);
}

export const listGrokProjects = listAcpProjects(GROK_STORE);
