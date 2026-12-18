'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Portal, useOverlayDismiss } from '@cockpit/shared-ui';
import { Effect, Fiber, Schedule } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { MessageBubble } from './MessageBubble';
import { postSessionByPath } from './useChatHistory';
import type { ChatMessage, ToolCallInfo } from './types';

// Modal transcript of a subagent spawned by an Agent/Task tool call, or of a
// single agent inside a Workflow run. Reads via /api/session-by-path —
// `toolUseId` for the Agent/Task case (`<sessionId>/subagents/agent-<id>.jsonl`),
// or `workflowId`+`workflowAgentId` for the workflow case
// (`<sessionId>/subagents/workflows/<runId>/agent-<agentId>.jsonl`) — and renders
// it with the same MessageBubble as the main session. Polls while open and the
// transcript is still running; closing the modal unmounts it, stopping polling.

const POLL_INTERVAL_MS = 5_000;

interface SubagentMeta {
  agentType?: string;
  description?: string;
}

// Identifies one agent inside a Workflow run, used instead of `toolCall`.
export interface WorkflowAgentRef {
  runId: string;
  agentId: string;
  label?: string;
  running?: boolean;
}

interface SubagentTranscriptModalProps {
  cwd: string;
  sessionId: string;
  // Agent/Task tool call path. Mutually exclusive with `workflowRef`.
  toolCall?: ToolCallInfo;
  /**
   * Is the spawned agent still working? Supplied by the host (ToolCallModal), which joins the
   * live `system/task_*` stream to this call. NOT derivable from `toolCall.result`: a
   * backgrounded Agent answers its own tool call in ~30ms with a launch receipt and then runs
   * for minutes, so the old `!toolCall.result` test reported "finished" immediately and the
   * poll below never started — the transcript only advanced when the modal was reopened.
   * See shared/subagentTask.ts.
   */
  running?: boolean;
  // Workflow run agent path. Mutually exclusive with `toolCall`.
  workflowRef?: WorkflowAgentRef;
  onClose: () => void;
}

export function SubagentTranscriptModal({ cwd, sessionId, toolCall, workflowRef, running, onClose }: SubagentTranscriptModalProps) {
  // Phone: swipe right from the left edge / system Back = the ✕.
  const overlayRef = useRef<HTMLDivElement>(null);
  useOverlayDismiss(overlayRef, onClose);
  const { t } = useTranslation();
  // null = not loaded yet (loading or transcript not found)
  const [messages, setMessages] = useState<ChatMessage[] | null>(null);
  const [meta, setMeta] = useState<SubagentMeta | null>(null);
  const [loadAttempted, setLoadAttempted] = useState(false);
  const [children, setChildren] = useState<Array<{ id: string; name: string; model: string; status: string }>>([]);
  const [childSessionId, setChildSessionId] = useState<string>();
  const requestRef = useRef(0);
  const fingerprintRef = useRef<string | undefined>(undefined);

  // Still running → keep polling. Both cases now carry an EXPLICIT flag: the workflow agent on
  // its ref, the Agent/Task call from the host's live task state. The old
  // `!toolCall.result` fallback survives only for a host that passes neither (none today),
  // where a missing result is at least never a false "still running".
  const isRunning = workflowRef ? !!workflowRef.running : (running ?? !toolCall?.result);

  const fetchTranscript = useCallback(async () => {
    const request = ++requestRef.current;
    const exit = await BrowserRuntime.runPromiseExit(
      postSessionByPath({
        cwd,
        sessionId,
        ...(workflowRef
          ? { workflowId: workflowRef.runId, workflowAgentId: workflowRef.agentId }
          : { toolUseId: toolCall?.id }),
        childSessionId,
        ifFingerprint: fingerprintRef.current,
      })
    );
    if (request !== requestRef.current) return;
    setLoadAttempted(true);
    if (exit._tag !== 'Success' || !exit.value) return;
    const data = exit.value as {
      notModified?: boolean;
      fingerprint?: string;
      messages?: ChatMessage[];
      subagent?: SubagentMeta;
      childSessionId?: string;
      children?: Array<{ id: string; name: string; model: string; status: string }>;
    };
    if (!childSessionId && data.childSessionId) setChildSessionId(data.childSessionId);
    if (data.children) setChildren(data.children);
    if (data.fingerprint) fingerprintRef.current = data.fingerprint;
    if (data.notModified) return;
    if (data.messages) setMessages(data.messages);
    if (data.subagent) setMeta(data.subagent);
  }, [cwd, sessionId, toolCall?.id, workflowRef?.runId, workflowRef?.agentId, childSessionId]);

  // Fetch on mount; keep polling while the subagent is running. When
  // isRunning flips to false the effect re-runs → one final fetch picks up
  // the transcript tail, then no interval.
  useEffect(() => {
    const load = Effect.promise(fetchTranscript);
    const fiber = BrowserRuntime.runFork(isRunning ? load.pipe(Effect.repeat(Schedule.spaced(POLL_INTERVAL_MS))) : load);
    return () => {
      requestRef.current++;
      BrowserRuntime.runFork(Fiber.interrupt(fiber));
    };
  }, [isRunning, fetchTranscript]);

  // Auto-scroll to bottom on new content, paused while the user scrolls up
  const bodyRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const handleScroll = () => {
    const el = bodyRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollTop + el.clientHeight >= el.scrollHeight - 40;
  };
  useEffect(() => {
    const el = bodyRef.current;
    if (el && stickToBottomRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages]);

  const description =
    typeof toolCall?.input?.description === 'string' ? toolCall.input.description : '';
  const subtitle = workflowRef
    ? workflowRef.label || ''
    : [meta?.agentType, meta?.description, description].filter(Boolean).join(' · ');

  return (
    <Portal>
      {/*
        Backdrop. stopPropagation, not a bare onClose: a nested transcript (see the
        MessageBubble below) renders THROUGH a portal, and React bubbles portal events up the
        component tree rather than the DOM tree. The inner backdrop therefore sits inside this
        one as far as React is concerned, so dismissing the inner modal would collapse every
        ancestor along with it.
      */}
      <div
        ref={overlayRef}
        className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
        onClick={(e) => { e.stopPropagation(); onClose(); }}
      >
        <div
          className="bg-card rounded-lg shadow-lv3 w-full max-w-[90%] h-[90dvh] flex flex-col"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-center gap-2 px-4 py-3 border-b border-border flex-shrink-0">
            <span className="text-base">🤖</span>
            <span className="font-medium text-sm text-foreground flex-shrink-0">
              {t('chat.subagent')}
            </span>
            {subtitle && (
              <span className="text-xs text-muted-foreground truncate flex-1 min-w-0" data-tooltip={subtitle}>
                {subtitle}
              </span>
            )}
            <span className="ml-auto flex items-center gap-2 flex-shrink-0">
              {isRunning && (
                <span className="inline-block w-4 h-4 border-2 border-brand border-t-transparent rounded-full animate-spin" />
              )}
              <button
                onClick={onClose}
                className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-hover transition-colors"
                title={t('common.close')}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </span>
          </div>

          {children.length > 0 && (
            <div className="flex gap-2 overflow-x-auto px-4 py-2 border-b border-border flex-shrink-0">
              {children.map((child) => (
                <button key={child.id} type="button"
                  aria-pressed={(childSessionId ?? children[0]?.id) === child.id}
                  className="text-xs rounded px-2 py-1 whitespace-nowrap aria-pressed:bg-hover text-foreground"
                  title={`${child.model} · ${child.status}`}
                  onClick={() => {
                    if ((childSessionId ?? children[0]?.id) === child.id) return;
                    requestRef.current++;
                    fingerprintRef.current = undefined;
                    setMessages(null); setMeta(null); setLoadAttempted(false);
                    setChildSessionId(child.id);
                  }}>
                  {child.name} · {child.model} · {t(`chat.piChildStatus.${child.status}`, { defaultValue: child.status })}
                </button>
              ))}
            </div>
          )}
          {/* Transcript */}
          <div ref={bodyRef} onScroll={handleScroll} className="flex-1 overflow-y-auto px-4 py-3">
            {messages === null ? (
              <div className="text-xs text-muted-foreground text-center py-4">
                {loadAttempted ? t('chat.subagentEmpty') : t('common.loading')}
              </div>
            ) : (
              // `sessionId` is what makes an Agent/Task row inside this transcript drillable
              // (ToolCallModal gates its entry on cwd + sessionId), so a sub-agent's own
              // sub-agents open the same way its parent did. It is the MAIN session id at
              // every depth, and correctly so: every agent of a session — depth 1, 2, 3 —
              // writes its meta sidecar into the one flat `<sessionId>/subagents/` directory,
              // and findSubagentTranscript resolves purely by the spawning tool_use id. The
              // lookup was always depth-agnostic; only this prop was missing, which is why a
              // nested Agent row rendered with no drill-in entry at all.
              messages.map((m) => <MessageBubble key={m.id} message={m} cwd={cwd} sessionId={sessionId} />)
            )}
          </div>
        </div>
      </div>
    </Portal>
  );
}
