import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { Effect } from 'effect';
import { FSError } from '@cockpit/effect-core';
import { OLLAMA_DIR, mutateJsonFile, readJsonFileForUpdate } from '@cockpit/shared-utils';
import type { PiContextLimit } from '../shared/piThinking';

const recordFile = join(OLLAMA_DIR, 'context-windows.json');
type ContextIdentity = { key: string; revision?: string };
type ContextRecords = Record<string, { revision?: string; contextWindow: number }>;

export function ollamaContextIdentity(baseUrl: string, model: string, headers: HeadersInit, modifiedAt: unknown): ContextIdentity {
  // Both credentials and routing headers can point the same URL to a different backend.
  const connection = Array.from(new Headers(headers));
  const key = createHash('sha256').update(JSON.stringify([baseUrl, model.replace(/:latest$/, ''), connection])).digest('hex');
  return { key, revision: typeof modifiedAt === 'string' ? modifiedAt : undefined };
}

export const recordOllamaContext = ({ key, revision }: ContextIdentity, contextWindow: number) => Effect.tryPromise({
  try: () => mutateJsonFile<ContextRecords>(recordFile, {}, (records) => ({ ...records, [key]: { revision, contextWindow } })),
  catch: (cause) => new FSError({ path: recordFile, op: 'write', cause }),
}).pipe(
  Effect.asVoid,
  Effect.catchAll((error) => Effect.logWarning('Could not record Ollama context', error)),
);

export const readRecordedOllamaContext = ({ key, revision }: ContextIdentity) => Effect.tryPromise({
  try: () => readJsonFileForUpdate<ContextRecords>(recordFile, {}),
  catch: (cause) => new FSError({ path: recordFile, op: 'read', cause }),
}).pipe(
  Effect.map((records): PiContextLimit | undefined => {
    const record = records?.[key];
    if (!record || record.revision !== revision || !Number.isSafeInteger(record.contextWindow) || record.contextWindow <= 0) return undefined;
    return { contextWindow: record.contextWindow, contextSource: 'recorded' };
  }),
  Effect.catchAll((error) => Effect.logWarning('Could not read the recorded Ollama context', error).pipe(Effect.as(undefined))),
);
