import { Effect } from 'effect';
import type { FSError } from '@cockpit/effect-core';
import { agySessionPath } from '../../effect/agySessionLive';
import type { ContextNote, ContextSnapshot } from '../../shared/contextSnapshot';
import { asNumber, asRecord, parseJsonLine, readLinesFromLastMatch } from './contextShared';

/**
 * Antigravity exposes neither its system prompt nor its tool schemas over ACP, and its
 * native store is not documented. What it does report is the context occupancy
 * (`usage_update.used` / `size`), which the run loop records at the end of every prompt
 * as a `context_usage` line in Cockpit's display transcript. That is the whole snapshot.
 */
export const buildAgyContext = (cwd: string, sessionId: string): Effect.Effect<ContextSnapshot, FSError> => Effect.gen(function* () {
  let found: { used: number; window?: number; model?: string; at?: string } | null = null;
  yield* readLinesFromLastMatch(agySessionPath(cwd, sessionId), (line) => {
    if (!line.includes('"context_usage"')) return false;
    const rec = asRecord(parseJsonLine(line));
    const used = asNumber(rec?.usedTokens);
    if (rec?.subtype !== 'context_usage' || used === undefined) return false;
    found = {
      used,
      window: asNumber(rec.contextWindow),
      model: typeof rec.model === 'string' ? rec.model : undefined,
      at: typeof rec.timestamp === 'string' ? rec.timestamp : undefined,
    };
    return true;
  }).pipe(Effect.catchAll(() => Effect.void));
  const last = found as { used: number; window?: number; model?: string; at?: string } | null;
  const notes: ContextNote[] = ['system_prompt_hidden', 'tool_schemas_hidden', 'snapshot_from_last_turn'];
  if (!last) notes.push('no_snapshot_yet', 'usage_unknown');
  return {
    engine: 'agy',
    model: last?.model,
    usedTokens: last?.used ?? null,
    contextWindow: last?.window ?? null,
    capturedAt: last?.at,
    categories: [],
    notes,
  };
}).pipe(Effect.withSpan('agent.context.agy'));
