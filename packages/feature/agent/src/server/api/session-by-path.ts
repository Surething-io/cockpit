import { Readable } from 'node:stream';
import type { TranscriptSource } from '../../server/transcriptSource';
import { readSessionTitle, titleStore } from '../../effect/sessionTitles';
import * as fs from 'fs';
import * as readline from 'readline';
import { dirname, join, resolve } from 'path';
import { Effect } from 'effect';
import { isPiSessionPath } from '@cockpit/shared-utils';
import { listPiChildren } from '../../effect/piSubagentSessionLive';
import { readGrokSubagentTranscript } from '../../effect/grokSubagentTranscript';
import { readAgySubagentTranscript } from '../../effect/agySubagentTranscript';
import { resolveSessionPath } from './session/sessionStore';
import { findCodexSession } from '../../effect/transcriptIndexLive';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import {
  AppError,
  FSError,
  NotFoundError,
  ValidationError,
} from '@cockpit/effect-core';
import {
  CODEX_SPAWN_FN_NAME,
  codexAgentPathName,
  parseCodexSpawnOutput,
  parseCodexSubAgentActivity,
} from './session/codexTools';
import {
  parseCodexTranscriptFile,
  parseTranscriptFile,
} from './session/transcriptParsers';
import { compactImages } from './session/compactImages';
import { compactToolResults } from './session/compactToolResults';
import { historyWindowOf } from '../../server/historyWindow';
import { readParsedHistory } from '../readParsedHistory';
import { parseToolRequest, sessionTools } from '../sessionTools';
import { historyReadMarker, isSessionBusy } from '../../server/sessionRunHub';
import type { HistoryReference } from '../../shared/historyReference';
import { typedPromptText } from '../../shared/commandPrompt';
import { stripDecisionContext } from '../../shared/decisionContext';
import { readLogicalTranscript } from '../../effect/logicalTranscript';
import { sessionCwd } from './sessions/sessionCwd';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// File fingerprint: mtime + size, lightweight check for file changes
function getFileFingerprint(filePath: string): string {
  const stat = fs.statSync(filePath);
  return `${stat.mtimeMs}-${stat.size}`;
}

interface SessionByPathBody {
  cwd?: string;
  sessionId?: string;
  // When set, return the transcript of the subagent spawned by this Agent/Task
  // tool call instead of the main session (new-format `<sessionId>/subagents/` dir).
  toolUseId?: string;
  childSessionId?: string;
  // Workflow drill-in. When `workflowId` is set, return the workflow run journal
  // (`<sessionId>/workflows/<workflowId>.json`); when `workflowAgentId` is also
  // set, return that workflow subagent's transcript
  // (`<sessionId>/subagents/workflows/<workflowId>/agent-<workflowAgentId>.jsonl`).
  workflowId?: string;
  workflowAgentId?: string;
  limit?: number;
  beforeTurnIndex?: number;
  /**
   * Start the window AT this turn and run to the end. Used by the user-message
   * modal to pull an off-screen message back into view: unlike a client-computed
   * `limit`, it stays exact when the session grew since the index was read.
   */
  fromTurnIndex?: number;
  ifFingerprint?: string;
  expectedBeforeProof?: string;
  expectedStartProof?: string;
  target?: HistoryReference;
  /** Read just the copyable text of one persisted message. */
  messageRef?: string;
  /** Page through tool inputs or resolve one tool reference in the same projection. */
  tools?: unknown;
  /**
   * Return the FULL result of this tool call of the main session. History pages
   * carry only previews of long results (compactToolResults); the expanded tool
   * row and the details modal fetch the rest through this.
   */
  resultOf?: string;
}

// Subagent meta sidecar (agent-<id>.meta.json next to agent-<id>.jsonl)
interface SubagentMeta {
  agentType?: string;
  description?: string;
  toolUseId?: string;
}

// One agent's progress entry inside a workflow run journal.
interface WorkflowAgentEntry {
  type?: string;
  index?: number;
  label?: string;
  phaseIndex?: number;
  phaseTitle?: string;
  agentId?: string;
  model?: string;
  state?: string;
  tokens?: number;
  toolCalls?: number;
  durationMs?: number;
  lastToolName?: string;
  lastToolSummary?: string;
  promptPreview?: string;
  resultPreview?: string;
}

// Workflow run journal (`workflows/<runId>.json`). Only the fields the
// drill-in UI needs are typed; the raw file also carries `script`, `logs`,
// full `result`, etc. which we deliberately do NOT forward to the client.
interface WorkflowJournal {
  runId?: string;
  workflowName?: string;
  status?: string;
  durationMs?: number;
  agentCount?: number;
  totalTokens?: number;
  totalToolCalls?: number;
  startTime?: number;
  phases?: Array<{ title?: string; detail?: string }>;
  summary?: string;
  workflowProgress?: WorkflowAgentEntry[];
}

/**
 * Codex counterpart of findSubagentTranscript. Codex has no `subagents/` sidecar: a
 * sub-agent's transcript is an ordinary rollout of its own, in the shared
 * `~/.codex/sessions` tree, keyed by its thread id. The only link back to the
 * spawning call is inside the parent rollout, under the tool call's `call_id` — which
 * IS the tool_use id the client drilled in with. So: scan the parent for that id, then
 * resolve the child rollout by the agent id it names.
 *
 * Which line carries that link depends on the codex version (see codexTools):
 * `spawn_agent`'s function_call_output (`{"agent_id":…}`) on ≤ 0.14x, an
 * `event_msg`/`sub_agent_activity` (whose `event_id` is the call_id) on 0.147+. Both
 * are accepted — old rollouts stay drillable, and neither shape is guaranteed to be
 * the one this session was recorded with.
 */
async function findCodexSubagentTranscript(
  sessionPath: TranscriptSource,
  toolUseId: string
): Promise<{ transcriptPath: string; meta: SubagentMeta } | null> {
  const rl = readline.createInterface({
    input: typeof sessionPath === 'string' ? fs.createReadStream(sessionPath) : Readable.from([sessionPath.text]),
    crlfDelay: Infinity,
  });

  let agentId: string | null = null;
  let agentType: string | undefined;
  try {
    for await (const line of rl) {
      if (!line.trim()) continue;
      let payload: {
        type?: string;
        name?: string;
        call_id?: string;
        arguments?: string;
        output?: string;
        event_id?: string;
        agent_thread_id?: string;
        agent_path?: string;
      } | undefined;
      try {
        payload = (JSON.parse(line) as { payload?: typeof payload }).payload;
      } catch { continue; }
      if (!payload) continue;

      // 0.147+: keyed by `event_id`, so this has to be tested before the call_id
      // filter below would drop the line.
      const activity = parseCodexSubAgentActivity(payload);
      if (activity) {
        if (activity.callId !== toolUseId) continue;
        agentId = activity.agentThreadId;
        if (!agentType && activity.agentPath) agentType = codexAgentPathName(activity.agentPath);
        break;
      }

      if (payload.call_id !== toolUseId) continue;

      if (payload.type === 'function_call' && payload.name === CODEX_SPAWN_FN_NAME) {
        try {
          const args = JSON.parse(payload.arguments || '{}') as {
            agent_type?: unknown;
            task_name?: unknown;
          };
          if (typeof args.agent_type === 'string') agentType = args.agent_type;
          else if (typeof args.task_name === 'string') agentType = codexAgentPathName(args.task_name);
        } catch { /* keep going: the linking line is what actually matters */ }
      } else if (payload.type === 'function_call_output') {
        const parsed = parseCodexSpawnOutput(payload.output || '');
        if (parsed) { agentId = parsed.agentId; break; }
        // 0.147+'s `{"task_name":…}` parses to null — the sub_agent_activity line
        // that follows carries the id, so keep scanning rather than give up here.
      }
    }
  } finally {
    rl.close();
  }

  if (!agentId) return null;
  // resolveCodex only returns a rollout that exists on disk.
  const entry = await findCodexSession(agentId);
  if (!entry) return null;
  return {
    transcriptPath: entry.path,
    // The child's own session_meta is authoritative for role/nickname; fall back to
    // the spawn arguments when this rollout predates those fields.
    meta: {
      agentType: entry.agentRole || agentType,
      description: entry.agentNickname,
      toolUseId,
    },
  };
}

// Locate the subagent transcript spawned by a given tool_use id.
// Subagents live in `<sessionDir>/<sessionId>/subagents/agent-<id>.jsonl`
// with a meta sidecar carrying the spawning toolUseId.
function findSubagentTranscript(
  sessionPath: string,
  toolUseId: string
): { transcriptPath: string; meta: SubagentMeta } | null {
  const subagentsDir = join(sessionPath.replace(/\.jsonl$/, ''), 'subagents');
  if (!fs.existsSync(subagentsDir)) return null;
  for (const file of fs.readdirSync(subagentsDir)) {
    if (!file.endsWith('.meta.json')) continue;
    try {
      const meta = JSON.parse(
        fs.readFileSync(join(subagentsDir, file), 'utf-8')
      ) as SubagentMeta;
      if (meta.toolUseId !== toolUseId) continue;
      const transcriptPath = join(subagentsDir, file.replace(/\.meta\.json$/, '.jsonl'));
      if (fs.existsSync(transcriptPath)) return { transcriptPath, meta };
    } catch {
      // Skip unreadable meta files
    }
  }
  return null;
}

// Path of a workflow run journal: `<sessionDir>/workflows/<runId>.json`.
function workflowJournalPath(sessionPath: string, workflowId: string): string {
  return join(sessionPath.replace(/\.jsonl$/, ''), 'workflows', `${workflowId}.json`);
}

// Path of a single workflow subagent transcript:
// `<sessionDir>/subagents/workflows/<runId>/agent-<agentId>.jsonl`.
function workflowAgentTranscriptPath(
  sessionPath: string,
  workflowId: string,
  agentId: string
): string {
  return join(
    sessionPath.replace(/\.jsonl$/, ''),
    'subagents',
    'workflows',
    workflowId,
    `agent-${agentId}.jsonl`
  );
}

// Trim a raw journal down to the fields the drill-in UI renders. Drops
// `script`, `logs`, and the full `result` blob; keeps bounded previews only.
function trimWorkflowJournal(journal: WorkflowJournal) {
  const agents = (journal.workflowProgress ?? [])
    .filter((e) => e.type === 'workflow_agent')
    .map((e) => ({
      index: e.index,
      label: e.label,
      phaseIndex: e.phaseIndex,
      phaseTitle: e.phaseTitle,
      agentId: e.agentId,
      model: e.model,
      state: e.state,
      tokens: e.tokens,
      toolCalls: e.toolCalls,
      durationMs: e.durationMs,
      lastToolName: e.lastToolName,
      lastToolSummary: e.lastToolSummary,
      promptPreview: e.promptPreview,
      resultPreview: e.resultPreview,
    }));
  return {
    runId: journal.runId,
    workflowName: journal.workflowName,
    status: journal.status,
    durationMs: journal.durationMs,
    agentCount: journal.agentCount,
    totalTokens: journal.totalTokens,
    totalToolCalls: journal.totalToolCalls,
    startTime: journal.startTime,
    phases: journal.phases,
    summary: journal.summary,
    agents,
  };
}

export const POST = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as SessionByPathBody;
    const { sessionId, toolUseId, childSessionId, workflowId, workflowAgentId, limit, beforeTurnIndex, fromTurnIndex, ifFingerprint } = body;
    if (!sessionId) {
      return yield* Effect.fail(new ValidationError({ field: 'sessionId', reason: 'missing' }));
    }
    // The UI always knows the project; `cockpit session <id> read` may not —
    // a session is addressable by its id alone (PDR-0004, see sessionCwd).
    const cwd = yield* sessionCwd(sessionId, body.cwd);

    // Resolve session file across 7 engines (claude/codex/grok/deepseek/kimi/glm/ollama)
    const resolved = yield* Effect.tryPromise({
      try: () => resolveSessionPath(cwd, sessionId),
      catch: (cause) => cause instanceof FSError ? cause : new AppError({ message: 'Cannot resolve session storage', cause }),
    });
    if (!resolved) {
      return yield* Effect.fail(
        new NotFoundError({ resource: 'session', id: sessionId })
      );
    }
    const { sessionPath, engine } = resolved;

    // Subagent transcript branch: same parser/fingerprint flow on the agent jsonl
    if (toolUseId) {
      if (!/^[A-Za-z0-9_-]+$/.test(toolUseId)) {
        return yield* Effect.fail(
          new ValidationError({ field: 'toolUseId', reason: 'invalid' })
        );
      }
      if (engine === 'grok' || engine === 'agy') {
        const transcript = yield* (engine === 'agy' ? readAgySubagentTranscript : readGrokSubagentTranscript)(cwd, sessionId, toolUseId, ifFingerprint);
        if (!transcript) return yield* Effect.fail(new NotFoundError({ resource: 'subagent', id: toolUseId }));
        return ok(transcript);
      }
      if (isPiSessionPath(sessionPath)) {
        if (childSessionId && !/^[A-Za-z0-9_-]+$/.test(childSessionId)) {
          return yield* Effect.fail(new ValidationError({ field: 'childSessionId', reason: 'invalid' }));
        }
        const children = yield* listPiChildren(sessionPath, sessionId, toolUseId);
        const child = childSessionId ? children.find((c) => c.id === childSessionId) : children[0];
        if (!child) return yield* Effect.fail(new NotFoundError({ resource: 'subagent', id: childSessionId ?? toolUseId }));
        const path = resolve(dirname(sessionPath), sessionId, child.sessionPath);
        const fingerprint = yield* Effect.try({ try: () => getFileFingerprint(path), catch: (cause) => new AppError({ message: 'Cannot fingerprint Pi child', cause }) });
        // Include metadata in the conditional response: peers may start/finish without
        // changing the currently selected transcript.
        const listing = children.map(({ id, name, model, status }) => ({ id, name, model, status }));
        if (ifFingerprint === fingerprint) return ok({ notModified: true, fingerprint, children: listing, childSessionId: child.id });
        const parsed = yield* Effect.tryPromise({ try: () => parseTranscriptFile(path), catch: (cause) => new AppError({ message: 'Cannot read Pi child transcript', cause }) });
        return ok({ messages: parsed.messages, fingerprint, children: listing, childSessionId: child.id,
          subagent: { agentType: child.name, description: child.model } });
      }
      const sub = yield* engine === 'codex'
        ? readLogicalTranscript(sessionPath, engine, (reader) => reader.source.pipe(Effect.flatMap((source) => Effect.tryPromise({
            try: () => findCodexSubagentTranscript(source, toolUseId),
            catch: (cause) =>
              new AppError({ message: 'findCodexSubagentTranscript failed', cause }),
          }))))
        : Effect.sync(() => findSubagentTranscript(sessionPath, toolUseId));
      if (!sub) {
        return yield* Effect.fail(
          new NotFoundError({ resource: 'subagent', id: toolUseId })
        );
      }
      const subFingerprint = getFileFingerprint(sub.transcriptPath);
      if (ifFingerprint && ifFingerprint === subFingerprint) {
        return ok({ notModified: true, fingerprint: subFingerprint });
      }
      // Same drill-in contract for both engines, each with its own transcript parser.
      const subResult = yield* Effect.tryPromise({
        try: () =>
          engine === 'codex'
            ? parseCodexTranscriptFile(sub.transcriptPath)
            : parseTranscriptFile(sub.transcriptPath),
        catch: (cause) =>
          new AppError({ message: 'parseTranscriptFile failed', cause }),
      });
      return ok({
        messages: subResult.messages,
        subagent: { agentType: sub.meta.agentType, description: sub.meta.description },
        fingerprint: subFingerprint,
      });
    }

    // Workflow drill-in branch: run journal, or a single workflow subagent's
    // transcript when workflowAgentId is also supplied. Both ids are
    // whitelisted to keep the file path inside the session dir.
    if (workflowId) {
      if (!/^wf_[A-Za-z0-9_-]+$/.test(workflowId)) {
        return yield* Effect.fail(
          new ValidationError({ field: 'workflowId', reason: 'invalid' })
        );
      }

      if (workflowAgentId) {
        if (!/^[A-Za-z0-9_-]+$/.test(workflowAgentId)) {
          return yield* Effect.fail(
            new ValidationError({ field: 'workflowAgentId', reason: 'invalid' })
          );
        }
        const agentPath = workflowAgentTranscriptPath(sessionPath, workflowId, workflowAgentId);
        if (!fs.existsSync(agentPath)) {
          return yield* Effect.fail(
            new NotFoundError({ resource: 'workflowAgent', id: workflowAgentId })
          );
        }
        const agentFingerprint = getFileFingerprint(agentPath);
        if (ifFingerprint && ifFingerprint === agentFingerprint) {
          return ok({ notModified: true, fingerprint: agentFingerprint });
        }
        const agentResult = yield* Effect.tryPromise({
          try: () => parseTranscriptFile(agentPath),
          catch: (cause) =>
            new AppError({ message: 'parseTranscriptFile failed', cause }),
        });
        return ok({ messages: agentResult.messages, fingerprint: agentFingerprint });
      }

      const journalPath = workflowJournalPath(sessionPath, workflowId);
      if (!fs.existsSync(journalPath)) {
        return yield* Effect.fail(
          new NotFoundError({ resource: 'workflow', id: workflowId })
        );
      }
      const journalFingerprint = getFileFingerprint(journalPath);
      if (ifFingerprint && ifFingerprint === journalFingerprint) {
        return ok({ notModified: true, fingerprint: journalFingerprint });
      }
      const workflow = yield* Effect.try({
        try: () =>
          trimWorkflowJournal(
            JSON.parse(fs.readFileSync(journalPath, 'utf-8')) as WorkflowJournal
          ),
        catch: (cause) =>
          new AppError({ message: 'readWorkflowJournal failed', cause }),
      });
      return ok({ workflow, fingerprint: journalFingerprint });
    }

    // A page read and a later resultOf share one parse (readParsedHistory.ts).
    const parseHistory = (view: Parameters<Parameters<typeof readLogicalTranscript>[2]>[0]) =>
      readParsedHistory(view, sessionPath, engine);

    if (body.tools !== undefined) {
      const request = parseToolRequest(body.tools);
      if (!request) return yield* Effect.fail(new ValidationError({ field: 'tools', reason: 'invalid filters or reference' }));
      const data = yield* readLogicalTranscript(sessionPath, engine, (view) => Effect.tryPromise({
        try: async () => sessionTools(sessionId, (await parseHistory(view)).projection.turns, request),
        catch: (cause) => new AppError({ message: 'Cannot read session tools', cause }),
      }));
      if (!data) return yield* Effect.fail(new NotFoundError({ resource: 'toolCall', id: 'ref' in request ? request.ref : '' }));
      return ok({ sessionId, engine, ...data });
    }

    if (body.messageRef !== undefined) {
      const { messageRef } = body;
      if (typeof messageRef !== 'string' || !/^[a-f0-9]{24}$/.test(messageRef)) {
        return yield* Effect.fail(new ValidationError({ field: 'messageRef', reason: 'invalid' }));
      }
      const message = yield* readLogicalTranscript(sessionPath, engine, (view) => Effect.tryPromise({
        try: async () => (await parseHistory(view)).projection.referenced.find(row => row.messageRef === messageRef),
        catch: (cause) => new AppError({ message: 'parseTranscriptFile failed', cause }),
      }));
      if (!message) return yield* Effect.fail(new NotFoundError({ resource: 'message', id: messageRef }));
      const { role, content } = message;
      return ok({ sessionId, messageRef, role, content: role === 'user' ? typedPromptText(stripDecisionContext(content)) : content });
    }

    if (body.resultOf !== undefined) {
      const callId = body.resultOf;
      if (typeof callId !== 'string' || !callId || callId.length > 200) {
        return yield* Effect.fail(new ValidationError({ field: 'resultOf', reason: 'invalid' }));
      }
      const result = yield* readLogicalTranscript(sessionPath, engine, (view) => Effect.tryPromise({
        try: async () => {
          const { parsed } = await parseHistory(view);
          for (const message of parsed.messages) {
            const call = message.toolCalls?.find((tc) => tc.id === callId);
            if (call) return { found: true as const, result: call.result };
          }
          return { found: false as const };
        },
        catch: (cause) => new AppError({ message: 'parseTranscriptFile failed', cause }),
      }));
      if (!result.found) return yield* Effect.fail(new NotFoundError({ resource: 'toolCall', id: callId }));
      return ok({ result: result.result });
    }

    const metadata = yield* readSessionTitle(cwd, sessionId, '', titleStore(engine));
    const readMarker = historyReadMarker(sessionId);
    const wasBusy = isSessionBusy(sessionId);
    const detail = yield* readLogicalTranscript(sessionPath, engine, (view) => Effect.gen(function* () {
      const fingerprint = `${view.fingerprint}:title-${metadata.titleRevision}`;
      if (ifFingerprint && ifFingerprint === fingerprint) return { notModified: true as const, fingerprint };
      const page = { limit, beforeTurnIndex, fromTurnIndex, expectedBeforeProof: body.expectedBeforeProof, expectedStartProof: body.expectedStartProof, target: body.target, coordinateEpoch: view.coordinateEpoch };
      const parsed = yield* Effect.tryPromise({
        try: async () => {
          const memo = await parseHistory(view);
          return { ...memo.parsed, ...historyWindowOf(memo.projection, page) };
        },
        catch: (cause) => new AppError({ message: 'parseTranscriptFile failed', cause }),
      });
      return { notModified: false as const, fingerprint, parsed };
    }));
    const stable = !wasBusy && !isSessionBusy(sessionId) && readMarker === historyReadMarker(sessionId);
    if (detail.notModified) return ok({ notModified: true, fingerprint: detail.fingerprint, stable });
    const { parsed: parseResult, fingerprint } = detail;

    const { messages, title, bot, usage } = parseResult;
    // startTurnIndex: index of the first returned turn, resolved server-side.
    // Clients page further back from this instead of inferring it by counting
    // rendered user bubbles.
    const { totalTurns, hasMore, startTurnIndex, turnSizes } = parseResult;
    return ok({
      // Long tool results go out as previews, attached images as URLs.
      messages: compactImages(compactToolResults(messages), cwd, sessionId),
      sessionId,
      ...metadata,
      defaultTitle: metadata.defaultTitle || title,
      title: metadata.customTitle ?? (metadata.defaultTitle || title),
      // Set only for a session a Bot dispatch opened (shared/botSession.ts). The tab
      // strip and the running line render it beside the engine mark, so "a Bot is
      // driving this" is answered by the same payload that answers "which engine".
      bot,
      usage,
      model: 'model' in parseResult ? parseResult.model : undefined,
      totalTurns,
      hasMore,
      startTurnIndex,
      turnSizes,
      fingerprint,
      beforeProof: parseResult.beforeProof, replacesWindow: parseResult.replacesWindow,
      stable,
      targetStatus: parseResult.targetStatus, resolvedMessageId: parseResult.resolvedMessageId,
      // Authoritative engine for this session, resolved by file location across
      // all 7 engines. Clients use this to send on the session's native engine —
      // more reliable than the optional global-state engine field, which is only
      // written for sessions that were open as a tab.
      engine,
    });
  })
);
