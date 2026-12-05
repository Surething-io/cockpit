/**
 * The facts code derives from a tool call's result text — the ONE place that
 * reads them. Pure; shared by server and client.
 *
 * A result is display text. History pages ship only a preview of a long one
 * (server compactToolResults), so code that pattern-matches `result` directly
 * would read whatever survived the cut: a marker in the elided middle silently
 * disappears. The contract instead:
 *
 *  - the server extracts these facts from the FULL text before cutting and ships
 *    them as fields on the call (`exitCode`, `workflowRunId`);
 *  - every reader goes through `resultFacts`, which takes the fields first and
 *    parses the text only when they are absent — live stream results, which are
 *    always complete.
 *
 * A new "read X out of a result" belongs in `extractResultFacts`; the property
 * test in compactToolResults.test.ts then covers it at every marker position.
 */

export interface ResultFacts {
  /** A shell command's exit code, when the result says so (see commandRuns.ts). */
  exitCode?: number;
  /** The Workflow tool's run id (`wf_…`): its launch text names the transcript dir. */
  workflowRunId?: string;
}

interface ResultBearing {
  name: string;
  isError?: boolean;
  /** Typed as text, but structured results (content-block arrays) arrive as objects. */
  result?: unknown;
}

/**
 * Exit-code markers the runtimes write themselves, never a guess from output:
 * Claude STARTS a failed command's result with `Exit code N`; Pi ENDS it with
 * `Command exited with code N`. Only read on `is_error` results, as before.
 */
const CLAUDE_EXIT = /^Exit code (\d+)/;
const PI_EXIT = /Command exited with code (\d+)\s*$/;
const WORKFLOW_RUN = /subagents\/workflows\/(wf_[A-Za-z0-9_-]+)/;

function textOf(result: unknown): string {
  if (typeof result === 'string') return result;
  return result === undefined || result === null ? '' : JSON.stringify(result);
}

/** Parse the facts out of a COMPLETE result text. Fields absent = not stated. */
export function extractResultFacts(call: ResultBearing): ResultFacts {
  const text = textOf(call.result);
  const facts: ResultFacts = {};
  if (call.isError === true) {
    const m = CLAUDE_EXIT.exec(text) ?? PI_EXIT.exec(text);
    if (m) facts.exitCode = Number(m[1]);
  }
  if (call.name === 'Workflow') {
    const run = WORKFLOW_RUN.exec(text)?.[1];
    if (run) facts.workflowRunId = run;
  }
  return facts;
}

/**
 * What a reader should believe: fields shipped with the call win (a structured
 * engine exit code, or facts the server took from a full text before trimming
 * it); otherwise parse the text, which is then complete.
 */
export function resultFacts(call: ResultBearing & { exitCode?: number; workflowRunId?: string }): ResultFacts {
  const parsed = extractResultFacts(call);
  const exitCode = typeof call.exitCode === 'number' ? call.exitCode : parsed.exitCode;
  const workflowRunId = call.workflowRunId ?? parsed.workflowRunId;
  return {
    ...(exitCode !== undefined ? { exitCode } : {}),
    ...(workflowRunId !== undefined ? { workflowRunId } : {}),
  };
}
