/**
 * Stop a Pi run from spending itself on one failure.
 *
 * A small model can retry a failing call indefinitely, each attempt slightly
 * different and each failing the same way: one session called a script 94 times
 * against an import that did not exist, another retried an edit 25 times against
 * text that was no longer in the file. Prompt rules make this rarer; this makes it
 * bounded.
 *
 * Failures are keyed by tool and the first line of the error, digits masked, so
 * "the same failure" survives the variations. After BLOCK_AFTER of them in a row the
 * next call is refused with a reason that tells the model to stop and look; a refusal
 * resets the count, so a model that changes course is not held back. The same
 * failure refused STOP_AFTER times ends the run with that error.
 */

export const BLOCK_AFTER = 3;
export const STOP_AFTER = 3;

export interface GuardDecision {
  block: true;
  reason: string;
  /** Set once the run should end: Pi stops after the current tool batch. */
  terminate?: true;
}

/** Same failure = same tool and same first error line, numbers ignored. */
export function failureKey(toolName: string, errorText: string): string {
  const firstLine = errorText.split('\n').find((line) => line.trim()) ?? '';
  return `${toolName}\n${firstLine.trim().replace(/\d+/g, '#').slice(0, 200)}`;
}

export function makeFailureLoopGuard() {
  let key = '';
  let streak = 0;
  const refusals = new Map<string, number>();
  let stopped: string | undefined;
  return {
    /** Record a tool result. */
    onResult(toolName: string, isError: boolean, text: string): void {
      if (!isError) { key = ''; streak = 0; return; }
      const next = failureKey(toolName, text);
      streak = next === key ? streak + 1 : 1;
      key = next;
    },
    /** Decide on the next tool call; undefined lets it run. */
    onCall(): GuardDecision | undefined {
      if (streak < BLOCK_AFTER) return undefined;
      const failure = key.split('\n')[1] ?? '';
      const count = (refusals.get(key) ?? 0) + 1;
      refusals.set(key, count);
      streak = 0;
      if (count >= STOP_AFTER) {
        stopped = failure;
        return { block: true, terminate: true, reason: `Stopped: the same failure kept coming back (${failure}). Report what you tried and what is blocking you.` };
      }
      return {
        block: true,
        reason: `Not run: the last ${BLOCK_AFTER} tool calls failed the same way (${failure}). `
          + 'Repeating the call with small changes will fail again. Read that error, check what actually exists '
          + '(re-read the file, look up the real API or path), and change approach before the next call.',
      };
    },
    /** The failure that ended the run, if the guard ended it. */
    stoppedOn: (): string | undefined => stopped,
  };
}
