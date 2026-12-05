/**
 * Parse a growing Claude-format transcript by reading only what was appended
 * since the last read.
 *
 * Why: the history window is cut from a parse of the WHOLE file (turn indices
 * and window proofs are counted from turn 0), and the parse memo is keyed by
 * file identity — so a session that is running, whose file changes with every
 * line written, re-parsed tens of MB on every read: ~0.2s for 40MB, ~0.6s for
 * 120MB, on the server's one thread. The part that scales with file size is
 * reading, decoding, JSON.parse and the source-prefix hash; all of it is
 * append-only, so it is resumed here (ClaudeFold). Conversion still runs over
 * every record — a late tool result or task notification enriches a row turns
 * earlier — which keeps the result identical to a whole-file parse by
 * construction (property-tested in incrementalTranscript.test.ts).
 *
 * Resuming is only trusted while the file was appended to: same inode, LARGER
 * than at the last read (a version that did not grow was edited in place, not
 * appended to), and the bytes just before the fold point unchanged (`anchor`).
 * Anything else starts over from byte 0. The unterminated last line, if any,
 * is parsed into a copy and never committed, so a line still being written is
 * read again in full next time.
 *
 * Only for transcripts that are one plain file; Pi sessions, Codex rollouts and
 * an independent task's composed text keep their whole-file parsers.
 *
 * Known limits (registered, deliberately not handled):
 *  - A file that grows AND has an older record rewritten in place, with the
 *    anchor bytes unchanged, is not detected — proving an old prefix unchanged
 *    means re-reading it, which is the cost this module exists to avoid. The
 *    writers never do this: the engine only appends, and Cockpit's own
 *    rewrites (turn deletion, fork) replace the file, changing inode and the
 *    coordinate epoch.
 *  - Conversion (convertToChatMessages) and the projection still run over the
 *    whole history on each new version: ~13ms and ~60ms at 112MB, against
 *    ~250ms for the read + parse this resumes.
 */
import { open, stat } from 'node:fs/promises';
import {
  createClaudeFold, finishClaudeFold, foldClaudeLine, forkClaudeFold, isIgnoredRecordLine, transcriptLinesFrom,
  type ClaudeFold,
} from './transcriptParsers';

const ANCHOR_BYTES = 64;

export interface ClaudeResume {
  ino: number;
  /** File size when this fold was taken: the next read resumes only if it grew. */
  size: number;
  /** Byte offset just past the last complete line folded. */
  offset: number;
  /** The ANCHOR_BYTES before `offset`, to tell an append from a rewrite. */
  anchor: Buffer;
  /** Complete lines folded since this fold started from byte 0. */
  foldedLines: number;
  fold: ClaudeFold;
  /** The fold is advanced in place, so a resume can be continued only once. */
  consumed: boolean;
}

async function readAnchor(path: string, offset: number): Promise<Buffer> {
  const start = Math.max(0, offset - ANCHOR_BYTES);
  const handle = await open(path, 'r');
  try {
    const buffer = Buffer.alloc(offset - start);
    await handle.read(buffer, 0, buffer.length, start);
    return buffer;
  } finally {
    await handle.close();
  }
}

async function canContinue(path: string, resume: ClaudeResume | undefined): Promise<ClaudeResume | undefined> {
  if (!resume || resume.consumed) return undefined;
  const info = await stat(path);
  if (info.ino !== resume.ino || info.size <= resume.size) return undefined;
  return (await readAnchor(path, resume.offset)).equals(resume.anchor) ? resume : undefined;
}

export async function parseClaudeIncremental(path: string, resume?: ClaudeResume): Promise<{
  parsed: ReturnType<typeof finishClaudeFold>;
  resume: ClaudeResume;
}> {
  const base = await canContinue(path, resume);
  if (resume) resume.consumed = true;
  const { ino, size } = await stat(path);
  const fold = base ? base.fold : createClaudeFold();
  let offset = base ? base.offset : 0;
  let foldedLines = base ? base.foldedLines : 0;
  let tail: string | null = null;
  for await (const { line, end } of transcriptLinesFrom(path, offset, isIgnoredRecordLine)) {
    if (end === null) { tail = line; break; }
    if (line !== null) foldClaudeLine(fold, line);
    offset = end;
    foldedLines++;
  }
  let complete = fold;
  if (tail !== null) {
    complete = forkClaudeFold(fold);
    foldClaudeLine(complete, tail);
  }
  return {
    parsed: finishClaudeFold(complete),
    resume: { ino, size, offset, anchor: await readAnchor(path, offset), foldedLines, fold, consumed: false },
  };
}
