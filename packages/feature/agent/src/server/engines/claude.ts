import {
  sanitizedSpawnEnv,
  getClaudeSessionPath,
} from '@cockpit/shared-utils';
import { bareClaudeModelId } from '../../shared/agentModels';
import { getSessionTitle } from '../state/globalState';
import { runSdkLoop, type BuildSdkOptions } from './shared/sdkLoop';
import { stashTranscript, mergeStashedTranscript } from './shared/noHistoryTranscript';
import type { EngineSpec, RunCtx, TitleSuggestionRequest } from './types';
import { query } from '@anthropic-ai/claude-agent-sdk';

type PlanPermissionResult =
  | { behavior: 'allow'; updatedInput: Record<string, unknown> }
  | { behavior: 'deny'; message: string; interrupt?: boolean };

const PLAN_EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);
/** True for paths inside a `.claude/plans/` directory (project- or home-relative). */
const isPlanFilePath = (p: string): boolean => /(^|\/)\.claude\/plans\//.test(p);
const CLAUDE_SDK_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max']);
const CLAUDE_ULTRACODE_MODELS = new Set(['claude-fable-5-1', 'claude-fable-5', 'claude-opus-5-6', 'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-haiku-5-5']);
const CLAUDE_XHIGH_MODELS = new Set(['claude-fable-5-1', 'claude-fable-5', 'claude-opus-5-6', 'claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-sonnet-5-6', 'claude-sonnet-5-5', 'claude-sonnet-5', 'claude-haiku-5-5']);

/**
 * The model as chosen, passed on untouched. The picker only offers bare ids: every
 * model in it runs the 1M window natively, so there is no `[1m]` variant to select.
 * A model from the user's own settings.json may still be an alias (`opus`) or carry
 * such a suffix, and Claude Code resolves those itself.
 */
function resolveClaudeModel(ctx: RunCtx): string | undefined {
  const model = typeof ctx.params.model === 'string' && ctx.params.model.trim()
    ? ctx.params.model.trim()
    : undefined;
  return model || undefined;
}

function resolveClaudeEffort(ctx: RunCtx): string | undefined {
  const model = typeof ctx.params.model === 'string' ? bareClaudeModelId(ctx.params.model) : '';
  if (model === 'claude-haiku-4-5') return undefined;
  const effort = typeof ctx.params.claudeEffort === 'string' ? ctx.params.claudeEffort : undefined;
  if (!effort || effort === 'ultrathink') return undefined;
  if (effort === 'ultracode') return 'xhigh';
  if (effort === 'xhigh' && !CLAUDE_XHIGH_MODELS.has(model)) return 'max';
  if (effort === 'max' && model === 'claude-sonnet-4-6') return 'high';
  return CLAUDE_SDK_EFFORTS.has(effort) ? effort : undefined;
}

function resolveClaudeSettings(ctx: RunCtx): Record<string, unknown> | undefined {
  const settings: Record<string, unknown> = {};
  const model = typeof ctx.params.model === 'string' ? bareClaudeModelId(ctx.params.model) : '';
  if (ctx.params.claudeFastMode === true) settings.fastMode = true;
  if (ctx.params.claudeThinking !== undefined) settings.alwaysThinkingEnabled = ctx.params.claudeThinking;
  if (ctx.params.claudeEffort === 'ultracode' && CLAUDE_ULTRACODE_MODELS.has(model)) settings.ultracode = true;
  return Object.keys(settings).length > 0 ? settings : undefined;
}

function withClaudePromptEffort(ctx: RunCtx): RunCtx {
  if (ctx.params.claudeEffort !== 'ultrathink') return ctx;
  const prompt = ctx.prompt ?? '';
  if (/\bultrathink\b/i.test(prompt)) return ctx;
  return { ...ctx, prompt: `Ultrathink:\n${prompt}` };
}

/**
 * Plan-mode permission resolver. There is NO interactive approval dialog in this environment, so
 * every tool that would raise a permission prompt must be resolved here — otherwise the request
 * hangs and the call fails silently (e.g. the plan markdown write under the protected `.claude/`
 * dir was being denied as a "sensitive file").
 *
 *  - ExitPlanMode → deny+interrupt: the turn ends the first time the model presents its plan; the
 *    user approves by turning off Plan mode (plan card button) and resending.
 *  - Write/Edit to `.claude/plans/**` → allow: this IS the plan artifact, not a code edit. (A)
 *  - Any other file edit → deny with a model-visible reason (plan mode is read-only), so the model
 *    adapts instead of receiving a blank result from a silently-dropped permission. (C)
 */
export function planPermission(
  toolName: string,
  input: Record<string, unknown>,
  opts?: { blockedPath?: string },
): PlanPermissionResult {
  if (toolName === 'ExitPlanMode') {
    return {
      behavior: 'deny',
      message:
        'Plan presented to the user. There is no approval dialog to click in this environment — the user approves by turning off Plan mode (via the plan card button) and resending, which then executes. Do not ask the user to confirm in a popup; stop here.',
      interrupt: true,
    };
  }
  if (PLAN_EDIT_TOOLS.has(toolName)) {
    const path = [input.file_path, input.notebook_path, input.path, opts?.blockedPath].find(
      (v): v is string => typeof v === 'string',
    );
    if (path && isPlanFilePath(path)) {
      return { behavior: 'allow', updatedInput: input }; // (A) plan artifact
    }
    return {
      behavior: 'deny', // (C) read-only plan mode, no dialog → feedback instead of silent drop
      message:
        `Plan mode is read-only and this environment has no approval dialog, so "${toolName}"` +
        `${path ? ` on ${path}` : ''} can't run. Only writes under .claude/plans/ are allowed. ` +
        'Capture the intended changes in your plan instead of editing files now.',
    };
  }
  return { behavior: 'allow', updatedInput: input };
}

/** Build claude SDK options for one attempt. */
/** See the systemPrompt note in buildClaudeOptions. */
const SYSTEM_PROMPT_SNAPSHOT = false;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function buildClaudeOptions(ctx: RunCtx, independent: boolean): BuildSdkOptions {
  const { permissionMode } = ctx.params;
  const isPlan = permissionMode === 'plan';
  const model = resolveClaudeModel(ctx);
  const effort = resolveClaudeEffort(ctx);
  const settings = resolveClaudeSettings(ctx);
  const presetSessionId =
    typeof ctx.params.newSessionId === 'string' && UUID_RE.test(ctx.params.newSessionId)
      ? ctx.params.newSessionId
      : undefined;
  return (abort, resume, isRetry) => ({
    // Independent task: resume is what makes the CLI load the transcript, so the first
    // attempt drops it and names the session explicitly instead — same file on disk, empty
    // context. A compaction retry still resumes: by then the only thing to reload IS this
    // turn (the history is stashed away), which is exactly what the retry needs.
    ...(independent && !isRetry
      ? { sessionId: resume }
      : resume
        ? { resume }
        // Brand-new session with a caller-chosen id (session delegation). The SDK rejects
        // `sessionId` together with `resume`, and a compaction retry always resumes.
        : !isRetry && presetSessionId
          ? { sessionId: presetSessionId }
          : {}),
    ...(ctx.cwd && { cwd: ctx.cwd }),
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(settings ? { settings } : {}),
    // System prompt: Claude Code's own preset, always. Omitting `systemPrompt` does NOT mean
    // "Claude Code's default" — the Agent SDK then sends an EMPTY custom prompt (sdk.mjs:
    // `systemPrompt === undefined → ""`), which is how sessions here ran without Claude Code's
    // instructions for a long time unnoticed.
    //
    // `snapshot: false`: where system-prompt recording is enabled (a per-account rollout) the
    // SDK records the prompt on a session's first request and replays it on every resume. That
    // would keep sessions recorded before this fix on their empty prompt until compaction. Rendering per request behaves the same on every
    // account; an unchanged prompt renders byte-identical, so the prompt cache still hits.
    systemPrompt: {
      type: 'preset' as const,
      preset: 'claude_code' as const,
      snapshot: SYSTEM_PROMPT_SNAPSHOT,
    },
    settingSources: ['user', 'project', 'local'] as Array<'user' | 'project' | 'local'>,
    // Permission mode: 'plan' (read-only) when requested, else skip all permission checks.
    permissionMode: (isPlan ? 'plan' : 'bypassPermissions') as 'plan' | 'bypassPermissions',
    // allowDangerouslySkipPermissions only applies to bypassPermissions.
    ...(!isPlan && { allowDangerouslySkipPermissions: true as const }),
    // Plan mode: resolve every permission prompt here (see planPermission — no approval dialog
    // exists, so unresolved requests fail silently, which is what broke the plan-file write).
    ...(isPlan && {
      canUseTool: async (
        toolName: string,
        input: Record<string, unknown>,
        opts?: { blockedPath?: string },
      ) => planPermission(toolName, input, opts),
    }),
    includePartialMessages: true,
    // Predicted next user prompt, shown as the composer's placeholder. The CLI emits one
    // `prompt_suggestion` after the turn's `result` and still delivers it when the input closes
    // on that result (sdkLoop), so nothing downstream waits for it. Suppressed by the CLI on a
    // session's first turn, in plan mode, and when the user disabled it in settings.json.
    promptSuggestions: true,
    abortController: abort,
    // env is ALWAYS passed: without it the SDK inherits process.env verbatim,
    // handing the agent this server's NODE_ENV=production. See sanitizedSpawnEnv.
    // COCKPIT_RUN_ID lets a skill's curl identify the session it runs in (delegation parent);
    // COCKPIT_CWD is the session's own working directory, which `pwd` stops being the moment
    // the agent cd's somewhere (see spawnEnv.ts).
    env: sanitizedSpawnEnv({ COCKPIT_RUN_ID: ctx.currentKey(), COCKPIT_CWD: ctx.cwd || undefined }),
  });
}

/**
 * A title is a label, not reasoning: it runs on Haiku with thinking off rather than on the
 * session's own model (an Opus session took 5-6 s per suggestion, nearly all of it model
 * time and CLI start-up, none of it transcript size).
 */
const CLAUDE_TITLE_MODEL = 'haiku';

/**
 * One answer with no session behind it: `persistSession: false` writes no transcript, no
 * tools and one turn keep it a plain completion, and no setting sources means no hooks or
 * project instructions run for what is only a title.
 */
async function suggestClaudeTitle({ cwd, prompt, signal }: TitleSuggestionRequest): Promise<string> {
  const abortController = new AbortController();
  const abort = () => abortController.abort();
  signal.addEventListener('abort', abort, { once: true });
  try {
    let text = '';
    for await (const message of query({
      prompt,
      options: {
        cwd,
        model: CLAUDE_TITLE_MODEL,
        thinking: { type: 'disabled' },
        tools: [],
        maxTurns: 1,
        persistSession: false,
        settingSources: [],
        abortController,
        env: sanitizedSpawnEnv({}),
      },
    })) {
      const m = message as { type?: string; subtype?: string; result?: unknown; errors?: unknown };
      if (m.type !== 'result') continue;
      if (m.subtype !== 'success') throw new Error(`Title suggestion failed: ${JSON.stringify(m.errors ?? m.subtype)}`);
      if (typeof m.result === 'string') text = m.result;
    }
    return text;
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

export const claudeSpec: EngineSpec = {
  name: 'claude',
  suggestTitle: suggestClaudeTitle,
  runner: {
    async run(ctx) {
      const runCtx = withClaudePromptEffort(ctx);
      // "Independent task": run this turn with the transcript stashed, then merge it back.
      // A session with no transcript yet (ctx.sessionId unset) is already context-free, so
      // there is nothing to stash and the plain path applies.
      //
      // The stash MUST be undone before this method returns: the orchestrator calls
      // resolveTitle(cwd, sessionId) right after run() (orchestrator.ts), which reads this
      // very file — restoring later would let the independent turn's isolated content
      // retitle the whole session.
      const independent = runCtx.params.noHistory === true && !!runCtx.sessionId;
      if (!independent) {
        await runSdkLoop(runCtx, buildClaudeOptions(runCtx, false));
        return;
      }

      const sessionPath = getClaudeSessionPath(runCtx.cwd, runCtx.sessionId!);
      const stashed = stashTranscript(sessionPath);
      try {
        await runSdkLoop(runCtx, buildClaudeOptions(runCtx, true));
      } finally {
        if (stashed) mergeStashedTranscript(sessionPath);
      }
    },
    resolveTitle: (cwd, sessionId) => getSessionTitle(cwd, sessionId),
  },
};
