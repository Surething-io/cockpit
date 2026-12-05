/**
 * The one way a display read gets a session's parsed history: the history
 * page, a single tool result (`resultOf`) and the user-message index all go
 * through here, so they share one parse per transcript version (and, for a
 * growing transcript, one incremental fold).
 *
 * Memoized per file identity (parsedHistoryCache); a Claude-format transcript
 * that is one plain file is read incrementally (incrementalTranscript.ts).
 * Pi resolves its visible branch through its session manager, so its content
 * is not pinned by file identity: never memoized. Codex rollouts and an
 * independent task's composed text keep their whole-file parsers.
 */
import { Effect } from 'effect';
import { isPiSessionPath } from '@cockpit/shared-utils';
import type { LogicalTranscriptReader } from '../effect/logicalTranscript';
import { memoParsedHistory } from './parsedHistoryCache';
import { parseCodexTranscriptFile, parseTranscriptFile } from './api/session/transcriptParsers';
import { parseClaudeIncremental, type ClaudeResume } from './api/session/incrementalTranscript';

export function readParsedHistory(view: LogicalTranscriptReader, sessionPath: string, engine: string) {
  const key = isPiSessionPath(sessionPath) ? null : `${engine}\0${sessionPath}`;
  return memoParsedHistory(key, `${view.fingerprint}\0${view.coordinateEpoch}`, view.size, view.coordinateEpoch, async (resume) => {
    const source = await Effect.runPromise(view.source);
    if (engine === 'codex') return { parsed: await parseCodexTranscriptFile(source) };
    if (typeof source === 'string' && !isPiSessionPath(source)) {
      return parseClaudeIncremental(source, resume as ClaudeResume | undefined);
    }
    return { parsed: await parseTranscriptFile(source) };
  });
}
