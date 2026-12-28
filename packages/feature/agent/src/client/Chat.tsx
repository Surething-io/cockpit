'use client';

import { engineAcceptsMidRunInput } from './midRunInput';
import { acceptSessionTitle, effectiveTitle, titleSnapshot } from './sessionTitleState';
import type { SessionTitleChange } from '../shared/sessionTitle';
import { removeMessageTurn, splitTurns } from '../shared/chatTurns';
import { supportsIndependentTask } from '../shared/independentTask';

import { useState, useCallback, useMemo, useRef, useEffect, useLayoutEffect } from 'react';
import { ClipboardList, MessageSquareOff } from 'lucide-react';
import { isImeKey, toast } from '@cockpit/shared-ui';
import { useLiveStream } from './useLiveStream';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import {
  runBashCommand,
  forkSession,
  deleteSessionTurn,
  loadSessionContextSummary,
} from './effect/agentClient';
import { useQueuedSend } from './useSessionQueue';
import { parseComposerCommand, toQueuedForm } from './composerCommand';
import { QueueBar } from './QueueBar';
import { readSessionTitle } from './effect/sessionTitlesClient';
import { publishTopic } from '@cockpit/effect-react';
import { Topics } from '@cockpit/effect-services';
import { ChatHeader } from './ChatHeader';
import { createPortal } from 'react-dom';
import { TokenUsageBar } from './TokenUsageBar';
import { ContextInspectorModal } from './ContextInspectorModal';
import { useComposerSlot } from './ComposerSlot';
import { UserMessagesModal } from './UserMessagesModal';
import { useChatContextOptional } from './ChatContext';
import { useMessageNavigation } from './useMessageNavigation';
import { useChatHistory } from './useChatHistory';
import { useChatStream, NO_BG_TASKS } from './useChatStream';
import { TaskStoreContext, createTaskStore } from './taskStore';
import { MessageList, MessageListHandle } from './MessageList';
import { ChatInput } from './ChatInput';
import type { TokenUsage, LiveOutputTokens, BackgroundTaskInfo, ImageInfo, ChatEngine, EngineModelId, ToolCallInfo, ClaudeModelId, ClaudeEffort, CodexModelId, CodexReasoningEffort } from './types';
// In-package siblings (chat-only)
import { ProjectSessionsModal } from './ProjectSessionsModal';
import { OllamaModelPicker } from './OllamaModelPicker';
import { GrokModelTraitsPicker } from './GrokModelTraitsPicker';
import { AgyModelTraitsPicker } from './AgyModelTraitsPicker';
import { EngineConfigPicker } from './EngineConfigPicker';
import { PiThinkingPicker } from './PiThinkingPicker';
import { OptionToggle } from './OptionToggle';
import { usePiThinking } from './usePiThinking';
import { rememberChatModel, resolveChatModel, useNewChatModelDefaults } from './useNewChatModelDefaults';
import type { DraftNativeModel } from './scheduleTarget';
import {
  AgentModelTraitsPicker,
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_CODEX_MODEL,
  resolveClaudeEffortForModel,
  resolveCodexReasoningEffortForModel,
} from './AgentModelTraitsPicker';
import { DeepseekBalanceButton } from './DeepseekBalanceButton';
import { EngineConsoleLink, EngineQuotaButton, isQuotaEngine } from './EngineQuotaButton';
import { COLUMN_HEADER_ROW } from './columnHeaderRow';
import type { ApiKeyEngine, ChatQueueMessage, UserMessageIndexEntry } from './effect/agentClient';
import { API_KEY_ENGINE_UI, isApiKeyEngine, type EngineModels } from './apiKeyEngines';
import { CommentsListModal, useHasComments } from '@cockpit/feature-comments';
import { stripDecisionContext } from '../shared/decisionContext';
import { humanUserText } from '../shared/commandPrompt';
import { useTranslation } from 'react-i18next';
import { PinnedInstructionsDock } from './PinnedInstructionsDock';
import { SessionPullRequestsDock } from './SessionPullRequestsDock';

// Migrated from src/components/project/Chat.tsx.

const HISTORY_RECONCILE_TURNS = 10;

interface ChatProps {
  tabId?: string; // Tab ID, used to register with ChatContext
  initialCwd?: string;
  initialSessionId?: string;
  engine?: ChatEngine;
  /**
   * Backfill: fired once when this session's engine was NOT supplied by the host (a tab
   * reopened from a session list carries no engine) and history resolved the authoritative
   * one. Lets the host record it so the next open doesn't need the round-trip.
   */
  onEngineChange?: (engine: ChatEngine) => void;
  ollamaModel?: string;
  onOllamaModelChange?: (model: string) => void;
  /** The tab's model per API-key engine (see apiKeyEngines). */
  engineModels?: EngineModels;
  onEngineModelChange?: (engine: ApiKeyEngine, model: EngineModelId) => void;
  claudeModel?: ClaudeModelId;
  onClaudeModelChange?: (model: ClaudeModelId) => void;
  claudeEffort?: ClaudeEffort;
  onClaudeEffortChange?: (effort: ClaudeEffort) => void;
  claudeFastMode?: boolean;
  onClaudeFastModeChange?: (fastMode: boolean) => void;
  claudeThinking?: boolean;
  onClaudeThinkingChange?: (thinking: boolean) => void;
  codexModel?: CodexModelId;
  grokModel?: string;
  onCodexModelChange?: (model: CodexModelId) => void;
  onGrokModelChange?: (model: string) => void;
  codexReasoningEffort?: CodexReasoningEffort;
  grokReasoningEffort?: string;
  onCodexReasoningEffortChange?: (effort: CodexReasoningEffort) => void;
  onGrokReasoningEffortChange?: (effort: string) => void;
  agyModel?: string;
  onAgyModelChange?: (model: string) => void;
  agyReasoningEffort?: string;
  onAgyReasoningEffortChange?: (effort: string) => void;
  planMode?: boolean;
  onPlanModeChange?: (planMode: boolean) => void;
  noHistory?: boolean;
  onNoHistoryChange?: (noHistory: boolean) => void;
  hideHeader?: boolean;
  hideSidebar?: boolean;
  isActive?: boolean; // Whether the tab is active (used to handle scroll issues for hidden tabs)
  /** Actual content visibility, including covered panes; controls automatic IO. */
  isVisible?: boolean;
  /** Whether this pane owns externally-routed messages. Defaults to isActive;
   *  only side-by-side ever passes it explicitly, to break the tie. */
  isFocused?: boolean;
  /** Side-by-side only: the tab id of the other column, and which side it is on.
   *  Undefined in single-pane mode, which is what hides the message footer's
   *  "send to the other column" button. Chat never derives these itself — panes
   *  are a workspace concern (see peerProps in TabManager). */
  peerTabId?: string;
  peerSide?: 'left' | 'right';
  // Forced history refresh: the host bumps `nonce` when the user explicitly jumps to
  // `sessionId` (scheduled-tasks panel / recent / pinned sessions). Needed because jumping
  // to a tab that is ALREADY active produces no isActive rising edge, so messages appended
  // externally (e.g. a scheduled-task run) would otherwise never be fetched.
  refreshSignal?: { sessionId: string; nonce: number } | null;
  onLoadingChange?: (isLoading: boolean) => void;
  /** Whether the composer holds unsent text or images. Reported up so the
   *  workspace sidebar can flag projects with a pending draft. */
  onDraftPresenceChange?: (hasDraft: boolean) => void;
  /** The model shown for a new Claude/Codex chat; undefined when not ready. */
  onDraftNativeModelChange?: (model: DraftNativeModel | undefined) => void;
  onSessionIdChange?: (sessionId: string) => void;
  onTitleChange?: (title: string) => void;
  /** The Bot that dispatched this session, or null when a human opened it. Reported
   *  up (not rendered here) so the tab strip can mark the tab — Chat only learns it
   *  because it is the component that loads the transcript. */
  onBotChange?: (bot: string | null) => void;
  onShowGitStatus?: () => void;
  onOpenNote?: () => void;
  onOpenSession?: (sessionId: string, title?: string) => void; // Open a new session (used for Fork)
  onContentSearch?: (query: string) => void; // Selected text → project-wide search
  onShowFileDiff?: (messageId: string, toolCalls: ToolCallInfo[], cwd?: string, sessionId?: string, live?: boolean) => void; // Message file changes → Explorer panel + auto-swipe
  onOpenFileLink?: (target: { path: string; lineNumber?: number }) => void; // AI reply file link → Explorer
  onOpenSessionBrowser?: () => void; // Host-handled: open the cross-engine session browser
  onOpenSettings?: () => void; // Host-handled: open the app settings modal
}

/**
 * The engine options row. One per engine family and exactly one ever renders,
 * so inside a pane — where the header is hidden — this is the topmost thing in
 * the column, and the top-right corner it ends in is not its own.
 *
 * Height comes from COLUMN_HEADER_ROW so this bar and the diff viewer's title
 * bar stay the same height when they are side by side; see that file for why it
 * is declared rather than derived from padding.
 *
 * The 70px reserved on the right is this bar's alone. PaneShell floats a group
 * of corner controls over it — maximise and close (hover-only, split mode), plus
 * the always-visible single/split layout toggle on the corner pane — at
 * `right-1`, each `w-6` with a `gap-0.5` between, so together the three cover
 * the first 68.25px of that edge. Those are not the numbers the class names
 * suggest: `--spacing` is .25rem and this app sets `html { font-size: 14px }`,
 * making one Tailwind unit 3.5px here rather than 4px. At `px-3` (10.5px) the
 * row's rightmost control sat squarely under them and the icons drew on top of
 * each other. `pr-20` = 70px clears the group with 1.75px to spare.
 *
 * This number tracks the corner group's width, and has already had to grow
 * twice — when the maximise button joined the ✕ (28px → 49px), and when the
 * layout toggle moved there from the session list (49px → 70px). Add another
 * control there and it has to grow again — there is no way for this to notice
 * on its own.
 *
 * Reserved unconditionally, not only when the pane is split. Making it
 * conditional means telling Chat which column it is in, and Chat deliberately
 * does not know that — see PaneShell, which owns the ✕ for exactly that reason.
 * The cost is some empty right edge on the toolbar row of a pane whose corner
 * holds fewer controls, and nothing competes for that space.
 *
 * The shared bottom border is dropped here: this row sits flush on the message
 * list and reads as part of it, so a rule under it only adds visual noise.
 */
const ENGINE_OPTIONS_ROW = `${COLUMN_HEADER_ROW.replace(' border-b border-border', '')} pl-3 pr-20 bg-card/50`;
const OLLAMA_OPTIONS_ROW = `${ENGINE_OPTIONS_ROW} @max-[420px]/chat:h-auto @max-[420px]/chat:min-h-9 @max-[420px]/chat:flex-wrap @max-[420px]/chat:gap-y-0.5 @max-[420px]/chat:pb-1
  @max-[260px]/chat:pt-7 @max-[260px]/chat:pr-3 @max-[260px]/chat:[&>label>span:last-child]:sr-only [&_button]:min-w-0 [&>div]:max-w-full`;

export function Chat({ tabId, initialCwd, initialSessionId, engine: engineProp, onEngineChange, ollamaModel, onOllamaModelChange, engineModels, onEngineModelChange, claudeModel, onClaudeModelChange, claudeEffort, onClaudeEffortChange, claudeFastMode, onClaudeFastModeChange, claudeThinking, onClaudeThinkingChange, codexModel, onCodexModelChange, codexReasoningEffort, onCodexReasoningEffortChange, grokModel, onGrokModelChange, grokReasoningEffort, onGrokReasoningEffortChange, agyModel, onAgyModelChange, agyReasoningEffort, onAgyReasoningEffortChange, planMode: planModeProp, onPlanModeChange, noHistory: noHistoryProp, onNoHistoryChange, hideHeader, hideSidebar, isActive = true, isVisible = isActive, isFocused = isActive, peerTabId, peerSide, refreshSignal, onLoadingChange, onDraftPresenceChange, onDraftNativeModelChange, onSessionIdChange, onTitleChange, onBotChange, onShowGitStatus, onOpenNote, onOpenSession, onContentSearch, onShowFileDiff, onOpenFileLink, onOpenSessionBrowser, onOpenSettings }: ChatProps) {
  const { t } = useTranslation();
  const composerSlot = useComposerSlot();
  // Owned here, not in ChatInput: the composer is portalled when this pane is
  // focused, and a portal container change remounts. Chat is what survives it.
  const [draft, setDraft] = useState('');
  const [draftImages, setDraftImages] = useState<ImageInfo[]>([]);
  const chatContext = useChatContextOptional();
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [isHovered, setIsHovered] = useState(false);
  const [isProjectSessionsOpen, setIsProjectSessionsOpen] = useState(false);
  const [isCommentsListOpen, setIsCommentsListOpen] = useState(false);
  const hasComments = useHasComments(initialCwd);
  const [isUserMessagesOpen, setIsUserMessagesOpen] = useState(false);
  const [historyTokenUsage, setHistoryTokenUsage] = useState<TokenUsage | null>(null);
  // Plan mode (per-tab): controlled by TabInfo.planMode (persisted); falls back to
  // local state when no prop (standalone use). Read-only exploration that produces a
  // plan without editing — only meaningful on a claude engine.
  const [localPlanMode, setLocalPlanMode] = useState(false);
  const planMode = planModeProp ?? localPlanMode;
  const setPlanMode = useCallback((p: boolean) => {
    setLocalPlanMode(p);
    onPlanModeChange?.(p);
  }, [onPlanModeChange]);
  // Independent-task mode (per-tab): each user message is sent with no
  // prior history, so the model treats every turn as a standalone task. Same controlled-with-
  // local-fallback shape as planMode above; persisted via TabInfo.noHistory.
  const [localNoHistory, setLocalNoHistory] = useState(false);
  const noHistory = noHistoryProp ?? localNoHistory;
  const setNoHistory = useCallback((v: boolean) => {
    setLocalNoHistory(v);
    onNoHistoryChange?.(v);
  }, [onNoHistoryChange]);
  // Owned by EngineConfigPicker (the only component that reads/writes the credential
  // endpoint); lifted here so the balance/quota button on the execution-mode row above it
  // can gate on a live value rather than a copy that goes stale after a key is saved.
  const [engineHasKey, setEngineHasKey] = useState(false);
  const messageListRef = useRef<MessageListHandle>(null);
  const handleSendRef = useRef<((message: string) => void) | null>(null);

  // Fetch session title
  const fetchSessionTitle = useCallback(async (sid: string) => {
    if (!initialCwd) return;
    const exit = await BrowserRuntime.runPromiseExit(
      readSessionTitle(initialCwd, sid)
    );
    if (exit._tag === 'Success' && exit.value && typeof exit.value.title === 'string') {
      if (typeof exit.value.titleRevision === 'number') acceptSessionTitle({ ...exit.value, cwd: initialCwd, sessionId: sid } as SessionTitleChange);
      onTitleChange?.(effectiveTitle(titleSnapshot(), initialCwd, sid, exit.value.title, exit.value.titleRevision as number | undefined));
    } else if (exit._tag === 'Failure') {
      console.error('Failed to fetch session title:', exit.cause);
    }
  }, [initialCwd, onTitleChange]);

  // Viewer status drives the input and progress indicators.
  const [liveRunning, setLiveRunning] = useState(false);
  const [viewerLiveOutputTokens, setViewerLiveOutputTokens] = useState<LiveOutputTokens | null>(null);
  const [viewerRunStartedAt, setViewerRunStartedAt] = useState<number | null>(null);
  const [viewerBackgroundTasks, setViewerBackgroundTasks] = useState<BackgroundTaskInfo[]>(NO_BG_TASKS);
  // Live `system/task_*` state for this tab, keyed by spawning tool_use id. Held beside the
  // message tree because a nested agent's spawning call is not in it — see taskStore.ts. One
  // per Chat instance and never recreated, so a re-render cannot drop a running task's state.
  const taskStore = useMemo(() => createTaskStore(), []);
  const liveRunningRef = useRef(false);
  useEffect(() => { liveRunningRef.current = liveRunning; }, [liveRunning]);

  // History runs BEFORE the stream hook because it yields the authoritative engine + mode
  // (see the engine resolution right below): a session reopened from a list arrives with no
  // engine at all, and every downstream `!engine` reads as claude.
  const {
    messages,
    recoveryCopies,
    onRecoveryDeleted,
    onRecoveryDismissed,
    setMessages,
    onLiveSnapshotStart,
    onWriterIdle,
    setRunMessages,
    onRunAccepted,
    onSendFailure,
    onInputRejected,
    onLiveRunEnd,
    onSenderStart,
    isLoadingHistory,
    isLoadingMore,
    hasMoreHistory,
    loadMoreHistory,
    ensureTurnLoaded,
    cancelTurnLoad,
    loadHistoryByCwdAndSessionId,
    loadedSessionId,
    loadedEngine,
    loadedModel,
    loadedBot,
  } = useChatHistory(sessionId, {
    cwd: initialCwd,
    initialSessionId,
    onSessionId: setSessionId,
    onTitleChange,
    onTokenUsage: setHistoryTokenUsage,
    enabled: isVisible,
    liveRunning,
  });

  // Restore the session's engine; provider selection is only available at creation.
  const engine = loadedEngine ?? engineProp ?? undefined;

  // Hand the Bot up to the host as soon as the transcript names one. Effect rather
  // than a call inside the hook: loadedBot settles once per load, and the host turns
  // it into tab state.
  useEffect(() => {
    onBotChange?.(loadedBot);
  }, [loadedBot, onBotChange]);
  const isClaudeEngine = !engine || engine === 'claude';
  // Claude's SDK plan mode, and Antigravity's own `plan` mode (plan artifact → plan card).
  const supportsPlanMode = isClaudeEngine || engine === 'agy';
  const isCodexEngine = engine === 'codex';
  const isNewChat = !(initialSessionId || loadedSessionId || sessionId);
  const modelDefaults = useNewChatModelDefaults(isNewChat && (isClaudeEngine || isCodexEngine));
  const claudeChoice = resolveChatModel(claudeModel, isNewChat, modelDefaults.claude, DEFAULT_CLAUDE_MODEL);
  const codexChoice = resolveChatModel(codexModel, isNewChat, modelDefaults.codex, DEFAULT_CODEX_MODEL);
  const effectiveClaudeModel = claudeChoice.model;
  const effectiveCodexModel = codexChoice.model;
  const modelStatus = isClaudeEngine ? claudeChoice.status : isCodexEngine ? codexChoice.status : 'ready';
  const modelStatusMessage = modelStatus === 'loading'
    ? t('chat.loadingDefaultModel', { defaultValue: 'Loading the default model…' })
    : modelStatus === 'unavailable'
      ? t('chat.unavailableDefaultModel', { defaultValue: 'Could not read the default model. Choose a model to continue.' })
      : null;
  const draftNativeEngine = isNewChat && modelStatus === 'ready'
    ? (isClaudeEngine ? 'claude' : isCodexEngine ? 'codex' : undefined)
    : undefined;
  const draftNativeModel = draftNativeEngine === 'claude' ? effectiveClaudeModel
    : draftNativeEngine === 'codex' ? effectiveCodexModel : undefined;
  useLayoutEffect(() => {
    if (!draftNativeEngine || !draftNativeModel || !onDraftNativeModelChange) return;
    onDraftNativeModelChange({ engine: draftNativeEngine, model: draftNativeModel });
    return () => onDraftNativeModelChange(undefined);
  }, [draftNativeEngine, draftNativeModel, onDraftNativeModelChange]);

  const pickClaudeModel = useCallback((model: ClaudeModelId) => {
    rememberChatModel('claude', model);
    onClaudeModelChange?.(model);
  }, [onClaudeModelChange]);
  const pickCodexModel = useCallback((model: CodexModelId) => {
    rememberChatModel('codex', model);
    onCodexModelChange?.(model);
  }, [onCodexModelChange]);
  const effectiveClaudeEffort = resolveClaudeEffortForModel(effectiveClaudeModel, claudeEffort);
  const effectiveGrokModel = grokModel ?? (loadedEngine === 'grok' ? loadedModel ?? undefined : undefined);
  const effectiveAgyModel = agyModel ?? (loadedEngine === 'agy' ? loadedModel ?? undefined : undefined);
  const effectiveCodexReasoningEffort = resolveCodexReasoningEffortForModel(effectiveCodexModel, codexReasoningEffort);
  // Engines configured by API key rather than by a local CLI login. They share one UI: a
  // key+model picker and a consumption readout, and one Pi runtime.
  const apiKeyEngine: ApiKeyEngine | null = isApiKeyEngine(engine) ? engine : null;
  const engineModel = apiKeyEngine ? engineModels?.[apiKeyEngine] : undefined;
  const liveSessionId = loadedSessionId || sessionId;
  const piThinking = usePiThinking(engine, engine === 'ollama' ? ollamaModel : engineModel, initialCwd, liveSessionId, engineHasKey);
  const onApiKeyModelChange = useCallback((model: EngineModelId) => {
    if (apiKeyEngine) onEngineModelChange?.(apiKeyEngine, model);
  }, [apiKeyEngine, onEngineModelChange]);
  const supportsNoHistory = supportsIndependentTask(engine);

  // Write what the store proved back into the host's per-tab record — repair, not just
  // fill-in: session.json may hold no entry (a tab reopened from a session list never had
  // one) or a WRONG one (a previous reopen stamped it with the local default). Both converge
  // here, so the resolution above is needed only once per session. The host's updaters
  // no-op on an unchanged value, so this settles after one pass instead of looping.
  useEffect(() => {
    if (loadedEngine && engineProp !== loadedEngine) onEngineChange?.(loadedEngine);
  }, [engineProp, loadedEngine, onEngineChange]);
  const restorePiModelRef = useRef({ ollama: onOllamaModelChange, apiKey: onEngineModelChange });
  restorePiModelRef.current = { ollama: onOllamaModelChange, apiKey: onEngineModelChange };
  // Reopening and reconciliation restore Pi's native selection into the picker.
  // A user's pending picker change remains local until the next run is saved.
  useEffect(() => {
    if (!loadedModel || !loadedEngine) return;
    const restore = restorePiModelRef.current;
    if (loadedEngine === 'ollama') restore.ollama?.(loadedModel);
    else if (isApiKeyEngine(loadedEngine)) restore.apiKey?.(loadedEngine, loadedModel);
  }, [loadedSessionId, loadedModel, loadedEngine]);
  // Stream hook
  const {
    drainingSubscriptions,
    isLoading,
    tokenUsage: streamTokenUsage,
    liveOutputTokens: streamLiveOutputTokens,
    runningStartedAt: streamRunningStartedAt,
    rateLimitInfo,
    apiRetryInfo,
    backgroundTasks,
    promptSuggestion,
    handleSend: streamHandleSend,
    handleStop,
    injectMessage,
    queuedParams,
    liveRunKey,
    lastLaunchKey,
  } = useChatStream(messages, setRunMessages, {
    sessionId,
    cwd: initialCwd,
    engine,
    planMode,
    noHistory,
    ollamaModel,
    engineModel,
    piThinkingLevel: piThinking.level,
    onOllamaRunContext: piThinking.recordOllamaRunContext,
    claudeModel: effectiveClaudeModel,
    claudeEffort: effectiveClaudeEffort,
    claudeFastMode,
    claudeThinking,
    codexModel: effectiveCodexModel,
    grokModel: effectiveGrokModel,
    codexReasoningEffort: effectiveCodexReasoningEffort,
    grokReasoningEffort,
    agyModel: effectiveAgyModel,
    agyReasoningEffort,
    onSessionId: setSessionId,
    onFetchTitle: fetchSessionTitle,
    onSendStart: onSenderStart,
    onRunAccepted,
    onSendFailure,
    onInputRejected,
    onRunEnd: onLiveRunEnd,
    onRecoveryDeleted,
    taskStore,
  });

  // Claude and Pi accept further messages once the
  // session id is known (injection addresses the run by it). Every send gate reads this.
  const acceptsMidRunInput = engineAcceptsMidRunInput(engine) && !!(loadedSessionId || sessionId);

  // ! prefix: first line is command, subsequent lines are user notes, supports images
  /**
   * The one funnel every person-initiated turn passes through — typing in the
   * composer, a slash/bang command's expansion, "send to AI" from the code
   * viewer, approving a plan. Pinning here rather than inferring it inside
   * MessageList from "a user row appeared" is what keeps a scheduled task or
   * the peer pane writing into this transcript from stealing the viewport out
   * from under someone who is reading.
   */
  const handleSend = useCallback<typeof streamHandleSend>((content, images, overrides) => {
    if (modelStatusMessage) {
      setDraft((prev) => prev || content);
      if (images?.length) setDraftImages((prev) => prev.length > 0 ? prev : images);
      toast(modelStatusMessage, 'info');
      return Promise.resolve();
    }
    // Pin the model used by the first turn to the session, without remembering
    // it for other chats unless the user actually picked it.
    if (isNewChat) {
      if (isClaudeEngine && !claudeModel) onClaudeModelChange?.(effectiveClaudeModel);
      if (isCodexEngine && !codexModel) onCodexModelChange?.(effectiveCodexModel);
    }
    messageListRef.current?.pinNextUserMessage();
    // A run is live (this tab's, or one it is watching): the message joins it. The claude CLI
    // folds it in at the turn's next tool boundary, or starts a turn at once when the run only
    // stays resident for background tasks — which a new run could not do without killing them.
    const liveSid = loadedSessionId || sessionId;
    if (acceptsMidRunInput && liveSid && (isLoading || liveRunningRef.current)) {
      return injectMessage(content, images, liveSid).catch((error: unknown) => {
        // The composer already cleared itself; hand the text back rather than lose it.
        setDraft((prev) => prev || content);
        toast(error instanceof Error ? error.message : String(error), 'error');
      });
    }
    return streamHandleSend(content, images, overrides);
  }, [streamHandleSend, injectMessage, acceptsMidRunInput, isLoading, loadedSessionId, sessionId,
    modelStatusMessage, isNewChat, isClaudeEngine, isCodexEngine, claudeModel, codexModel,
    effectiveClaudeModel, effectiveCodexModel, onClaudeModelChange, onCodexModelChange]);


  const wrappedHandleSend = useCallback(async (content: string, images?: ImageInfo[]) => {
    // Composer commands, parsed in ONE place (composerCommand.ts) shared with the queue,
    // so a message means the same thing sent now or queued.
    //   /plan        → enable plan mode (no send)       — claude engine only, mirrors Claude Code
    //   /plan off    → disable plan mode (no send)
    //   /plan <task> → enable plan mode AND send <task> (runs in plan mode)
    //   !<command>   → run it in the project, send its output (+ the note lines)
    const command = parseComposerCommand(content, supportsPlanMode);
    switch (command.kind) {
      case 'plan-off':
        setPlanMode(false);
        toast(t('chat.planModeOff', { defaultValue: 'Plan mode off' }), 'info');
        return;
      case 'plan-on':
        setPlanMode(true);
        toast(t('chat.planModeOn', { defaultValue: 'Plan mode on' }), 'success');
        return;
      case 'plan-task':
        setPlanMode(true);
        // Explicit override: setPlanMode(true) above won't be reflected in handleSend's
        // closure this tick (React state is async), so force plan mode for this send.
        await handleSend(command.task, images, { permissionMode: 'plan' });
        return;
      case 'bash': {
        const exit = await BrowserRuntime.runPromiseExit(
          runBashCommand({ command: command.command, cwd: initialCwd })
        );
        if (exit._tag === 'Success') {
          const data = exit.value;
          const output = [data.stdout, data.stderr].filter(Boolean).join('\n') || '(no output)';
          const exitInfo = data.exitCode ? ` (exit code: ${data.exitCode})` : '';
          let message = t('chat.executedCommand', { command: command.command, exitInfo, output });
          if (command.note) message += `\n\n${command.note}`;
          await handleSend(message, images);
        } else {
          await handleSend(t('chat.executedCommandFailed', { command: command.command, error: exit.cause }), images);
        }
        return;
      }
      case 'text':
        // Awaited so a caller knows the run has started.
        await handleSend(content, images);
    }
  }, [handleSend, initialCwd, t, supportsPlanMode, setPlanMode]);

  // ── Queue: messages that wait for the live turn to finish (server/sessionQueue.ts) ──
  const isLoadingRef = useRef(isLoading);
  isLoadingRef.current = isLoading;
  const acceptsMidRunInputRef = useRef(acceptsMidRunInput);
  acceptsMidRunInputRef.current = acceptsMidRunInput;
  const isBusy = useCallback(() => isLoadingRef.current || liveRunningRef.current, []);
  // Never overwrites something typed or attached meanwhile.
  const restoreDraft = useCallback((text: string, images?: ImageInfo[]) => {
    setDraft((prev) => prev || text);
    if (images?.length) setDraftImages((prev) => (prev.length ? prev : images));
  }, []);
  const sendWithFollowUps = useCallback(
    (text: string, images: ImageInfo[] | undefined, extra: { planMode?: boolean; followUps: ChatQueueMessage[] }) =>
      handleSend(text, images, { ...(extra.planMode && { permissionMode: 'plan' as const }), followUps: extra.followUps }),
    [handleSend],
  );
  const toQueued = useCallback((text: string) => toQueuedForm(parseComposerCommand(text, supportsPlanMode)), [supportsPlanMode]);
  const { queue, queueMessages } = useQueuedSend({
    sessionId: loadedSessionId || sessionId || null,
    cwd: initialCwd,
    queuedParams,
    sendNow: wrappedHandleSend,
    sendWithFollowUps,
    isBusy,
    liveRunKey,
    lastLaunchKey,
    toQueued,
    restoreDraft,
  });

  const handleQueue = useCallback((content: string, images?: ImageInfo[]) => {
    void queueMessages([{ text: content, images }]);
  }, [queueMessages]);
  const handleRunGroup = useCallback((steps: string[]) => {
    void queueMessages(steps.map((text) => ({ text })));
  }, [queueMessages]);

  /**
   * The composer's Enter. Into the live turn when the engine takes mid-run input
   * (handleSend), otherwise — a run that cannot take it, e.g. a new session whose id
   * is not known yet — the message is queued for the next turn instead of refused.
   */
  const composerSend = useCallback((content: string, images?: ImageInfo[]) => {
    if (isBusy() && !acceptsMidRunInputRef.current) return void queueMessages([{ text: content, images }]);
    return void wrappedHandleSend(content, images);
  }, [queueMessages, wrappedHandleSend, isBusy]);

  // Plan-card "approve & run": the user's approval for the presented plan. Persistent off —
  // the Plan toggle visibly turns off and stays off for subsequent turns (mirrors native
  // Claude Code's ExitPlanMode, and the documented "uncheck and resend" flow). The override
  // forces a non-plan execution THIS turn regardless of the async toggle update.
  const handleApprovePlan = useCallback(() => {
    setPlanMode(false);
    handleSend(
      t('chat.approvePlanPrompt', { defaultValue: '已批准，按上述计划开始执行。' }),
      undefined,
      { permissionMode: null }
    );
  }, [handleSend, setPlanMode, t]);

  // #10: live session sync.
  // #10: connect the live tail whenever this tab is VIEWING the session (active, not the
  // originator currently sending). The session-stream snapshot's `status` — not the racy
  // global-state broadcast — decides whether a run is live. This is what lets a refreshed
  // originator (or any tab) reliably resume an in-flight run.
  const liveViewerEnabled = isVisible && !isLoading && !!liveSessionId;
  useLiveStream(liveSessionId, setRunMessages, liveViewerEnabled, engine, {
    // Update the ref synchronously (not just via the effect on liveRunning) so the initial
    // history load, resolving moments later, reliably sees that the live stream owns this run.
    onSnapshotStart: onLiveSnapshotStart,
    onWriterIdle,

    onRunEnd: onLiveRunEnd,
    onRecoveryDeleted,
    onRunningChange: (r) => { liveRunningRef.current = r; setLiveRunning(r); },
    onLiveOutputTokens: setViewerLiveOutputTokens,
    onRunStartedAt: setViewerRunStartedAt,
    onOllamaRunContext: piThinking.recordOllamaRunContext,
    onBackgroundTasks: (tasks) => setViewerBackgroundTasks(tasks.length ? tasks : NO_BG_TASKS),
    taskStore,
  });
  // When not viewing live, clear the running flag.
  useEffect(() => {
    if (!liveViewerEnabled) {
      setLiveRunning(false);
      setViewerLiveOutputTokens(null);
      setViewerRunStartedAt(null);
      setViewerBackgroundTasks(NO_BG_TASKS);
    }
  }, [liveViewerEnabled]);

  // Forced refresh on explicit jump (SWITCH_SESSION → scheduled tasks / recent / pinned).
  // The history hook's activation fetch never fires when the target tab is ALREADY active on the
  // agent view — the common case for a scheduled-task session — so the host bumps
  // `refreshSignal` and we fetch unconditionally, bypassing the incremental throttle.
  const refreshNonceRef = useRef(0);
  useEffect(() => {
    if (!refreshSignal || refreshSignal.nonce === refreshNonceRef.current) return;
    // Record the nonce even when this tab doesn't match, so a later unrelated
    // dependency change can't replay a stale signal.
    refreshNonceRef.current = refreshSignal.nonce;
    const sid = sessionId || loadedSessionId;
    if (!initialCwd || !sid) return;
    if (refreshSignal.sessionId !== sessionId && refreshSignal.sessionId !== loadedSessionId) return;
    // A live run owns the tail; the history hook reconciles after writer release.
    if (isLoading || liveRunning) return;
    loadHistoryByCwdAndSessionId(initialCwd, sid, true, 10, undefined, true);
  }, [refreshSignal, sessionId, loadedSessionId, initialCwd, isLoading, liveRunning, loadHistoryByCwdAndSessionId]);

  const [contextInspectorOpen, setContextInspectorOpen] = useState(false);
  const openContextInspector = useCallback(() => setContextInspectorOpen(true), []);
  const closeContextInspector = useCallback(() => setContextInspectorOpen(false), []);

  // Window size for the token bar's "/ window · %" meter. Fetched per session and
  // again whenever a run ends (the model, and with it the window, may have changed).
  const [contextWindow, setContextWindow] = useState<{ key: string; value: number | null } | null>(null);
  const contextSessionId = sessionId || loadedSessionId;
  const contextRunActive = isLoading || liveRunning;
  useEffect(() => {
    if (!initialCwd || !contextSessionId || contextRunActive) return;
    const key = `${initialCwd}\0${contextSessionId}`;
    let cancelled = false;
    BrowserRuntime.runPromiseExit(loadSessionContextSummary(initialCwd, contextSessionId)).then((exit) => {
      if (!cancelled && exit._tag === 'Success') setContextWindow({ key, value: exit.value.contextWindow });
    });
    return () => { cancelled = true; };
  }, [initialCwd, contextSessionId, contextRunActive]);
  // Never show another session's window while the new one loads.
  const currentContextWindow = contextWindow && contextWindow.key === `${initialCwd}\0${contextSessionId}` ? contextWindow.value : null;

  // Merge token usage: stream takes priority, fallback to history
  const tokenUsage = streamTokenUsage || historyTokenUsage;
  const liveOutputTokens = isLoading ? streamLiveOutputTokens : liveRunning ? viewerLiveOutputTokens : null;
  const runningStartedAt = isLoading ? streamRunningStartedAt : liveRunning ? viewerRunStartedAt : null;
  // Same originator/viewer precedence: a tab that is not the sender still needs to know what a
  // resident run is waiting on (its background agents), which only the live tail reports.
  const liveBackgroundTasks = isLoading ? backgroundTasks : liveRunning ? viewerBackgroundTasks : NO_BG_TASKS;

  // Notify parent when sessionId changes
  useEffect(() => {
    if (sessionId) {
      onSessionIdChange?.(sessionId);
    }
  }, [sessionId, onSessionIdChange]);

  // Report draft presence on edges only; the cleanup retracts it when the draft
  // empties (sent / cleared) and when this Chat unmounts (tab closed).
  const hasDraft = draft.trim().length > 0 || draftImages.length > 0;
  useEffect(() => {
    if (!hasDraft || !onDraftPresenceChange) return;
    onDraftPresenceChange(true);
    return () => onDraftPresenceChange(false);
  }, [hasDraft, onDraftPresenceChange]);

  // Notify parent when isLoading changes
  const prevIsLoadingRef = useRef(false);
  useEffect(() => {
    onLoadingChange?.(isLoading);

    // When session completes (loading → not loading), notify parent Workspace to show toast
    if (prevIsLoadingRef.current && !isLoading && initialCwd && sessionId) {
      // Extract the last user message as toast preview
      let lastUserMessage: string | undefined;
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].role === 'user' && messages[i].content) {
          lastUserMessage = humanUserText(stripDecisionContext(messages[i].content)).slice(0, 100);
          break;
        }
      }
      publishTopic(Topics.SessionComplete, {
        cwd: initialCwd,
        sessionId,
        lastUserMessage,
      });
    }
    prevIsLoadingRef.current = isLoading;
  }, [isLoading, onLoadingChange, initialCwd]);

  // Report this tab's loading state to ChatContext, keyed by tabId.
  //
  // Still gated on isActive, so background tabs stay out of the global answer
  // exactly as before. What changed is that "active" is no longer exclusive:
  // side-by-side has two active panes, and the context ORs their reports
  // instead of letting the last writer win. Going inactive retracts the report
  // rather than overwriting the other pane's.
  //
  // "Loading" here means "cannot take a message now": every consumer (send to AI, explain,
  // comments) only uses it to block sending. A live claude run takes messages (handleSend
  // injects them), so it does not count.
  useEffect(() => {
    if (!tabId || !chatContext) return;
    chatContext.setChatLoading(tabId, isActive && isLoading && !acceptsMidRunInput);
    if (!isActive) return;
    return () => { chatContext.setChatLoading(tabId, false); };
  }, [tabId, isLoading, isActive, chatContext, acceptsMidRunInput]);

  // Register with ChatContext (used to send messages from CodeViewer)
  useEffect(() => {
    if (!tabId || !chatContext) return;

    chatContext.registerChat((message: string) => {
      handleSendRef.current?.(message);
    }, tabId);

    return () => {
      chatContext.unregisterChat(tabId);
    };
  }, [tabId, chatContext]);

  // Claim the destination for externally-routed messages (CodeViewer "send to
  // AI", comments, …). Gated on isFocused, not isActive: in side-by-side both
  // panes are active, but only one can be the target, and two claimants would
  // hand the route to whichever effect ran last. isFocused defaults to isActive,
  // so the single-pane case is unchanged.
  useEffect(() => {
    if (tabId && isActive && isFocused && chatContext) {
      chatContext.setActiveTab(tabId);
    }
  }, [tabId, isActive, isFocused, chatContext]);

  // Update handleSendRef for ChatContext to call
  useEffect(() => {
    handleSendRef.current = wrappedHandleSend;
  }, [wrappedHandleSend]);

  // Pinned dock "fill, don't send": append to the draft like the popover's insert,
  // then hand focus to the composer so the user can edit and send right away.
  const [composerFocusRequest, setComposerFocusRequest] = useState(0);
  const insertPinnedInstruction = useCallback((text: string) => {
    setDraft((prev) => {
      const head = prev.replace(/\s+$/, '');
      return head ? `${head}\n${text}` : text;
    });
    setComposerFocusRequest((n) => n + 1);
  }, []);
  const sendPinnedInstruction = useCallback((text: string) => {
    composerSend(text);
  }, [composerSend]);

  // ESC key listener: stop generation when hovering the chat area. Tabs are symmetric —
  // works whether THIS tab is the originator (isLoading) or a viewer of a run that's live
  // elsewhere (liveRunning). handleStop hits /api/chat/stop, which aborts the detached run
  // and emits a terminal event so every tab finalizes.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      if (e.key === 'Escape' && isHovered && (isLoading || liveRunning)) {
        handleStop();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isHovered, isLoading, liveRunning, handleStop]);

  // Fork session from a specified message point.
  //
  // IMPORTANT: route the fork through `loadedSessionId` (the sessionId of
  // the JSONL file the user is currently looking at), NOT through
  // `sessionId` (which the SDK overwrites on every `system.init` event).
  // The bubble id passed in is a uuid taken from the loaded file; using a
  // drifted sessionId would point the server at a different file where
  // that uuid may not exist, causing fork.ts to silently degrade to a
  // full-file copy. Fall back to `sessionId` only when no file has been
  // loaded yet (fresh tab with no history).
  //
  // scope='prefix' branches the conversation (everything up to this turn); scope='single'
  // lifts just this one turn into a session of its own.
  const handleForkImpl = useCallback(async (messageId: string, scope: 'prefix' | 'single') => {
    const forkSid = loadedSessionId ?? sessionId;
    if (!initialCwd || !forkSid) return;

    const exit = await BrowserRuntime.runPromiseExit(
      forkSession<{ newSessionId?: string }>(forkSid, {
        cwd: initialCwd,
        fromMessageUuid: messageId,
        scope,
      })
    );
    if (exit._tag === 'Success' && exit.value.newSessionId) {
      const newSessionId = exit.value.newSessionId;
      const label = scope === 'single' ? 'Excerpt' : 'Fork';
      if (onOpenSession) {
        onOpenSession(newSessionId, label);
      } else {
        publishTopic(Topics.OpenProject, {
          cwd: initialCwd,
          sessionId: newSessionId,
        });
      }
    } else if (exit._tag === 'Failure') {
      // Must be visible: this used to be console-only, so every failure (a session whose
      // store we cannot write to, a uuid missing from the file) looked to the user like a
      // dead button that did nothing at all.
      console.error('Fork failed:', exit.cause);
      toast(
        scope === 'single'
          ? t('toast.excerptFailed', { defaultValue: 'Failed to excerpt this turn' })
          : t('toast.forkFailed', { defaultValue: 'Failed to fork session' }),
        'error'
      );
    }
  }, [initialCwd, loadedSessionId, sessionId, onOpenSession, t]);

  // Stabilize the fork callback passed down to every (memoized) MessageBubble.
  // handleForkImpl's identity changes whenever loadedSessionId / sessionId churn
  // (each of the many re-renders a session switch fans out), which would break
  // MessageBubble's React.memo and re-parse react-markdown for the whole list on
  // every switch. A ref indirection keeps the passed-down identity constant while
  // still calling the latest implementation.
  const handleForkRef = useRef(handleForkImpl);
  handleForkRef.current = handleForkImpl;
  const handleFork = useRef((messageId: string, scope: 'prefix' | 'single') =>
    handleForkRef.current(messageId, scope)
  ).current;

  // Permanently remove one complete question/answer turn from the transcript, then reload
  // the visible window from disk. A full reload matters for Codex: its bubble ids are ordinal,
  // so deleting a middle turn renumbers every later bubble.
  const handleDeleteTurnImpl = useCallback(async (messageId: string) => {
    const deleteSid = loadedSessionId ?? sessionId;
    if (!initialCwd || !deleteSid || isLoading || liveRunning) return;

    const visibleTurns = Math.max(
      HISTORY_RECONCILE_TURNS,
      splitTurns(messages).length,
    );
    const exit = await BrowserRuntime.runPromiseExit(
      deleteSessionTurn(deleteSid, { cwd: initialCwd, messageUuid: messageId })
    );
    if (exit._tag === 'Success') {
      if (exit.value.recoveryDeletion) onRecoveryDeleted(exit.value.recoveryDeletion);
      // Remove immediately so an empty one-turn transcript also renders correctly; the disk
      // reload then supplies canonical ids and pagination metadata for every engine.
      setMessages((current) => removeMessageTurn(current, messageId));
      await loadHistoryByCwdAndSessionId(initialCwd, deleteSid, false, visibleTurns, undefined, true);
      toast(t('toast.turnDeleted', { defaultValue: 'Turn deleted' }), 'success');
    } else {
      console.error('Delete turn failed:', exit.cause);
      toast(t('toast.deleteTurnFailed', { defaultValue: 'Failed to delete this turn' }), 'error');
    }
  }, [initialCwd, loadedSessionId, sessionId, isLoading, liveRunning, messages, loadHistoryByCwdAndSessionId, onRecoveryDeleted, t]);

  const handleDeleteTurnRef = useRef(handleDeleteTurnImpl);
  handleDeleteTurnRef.current = handleDeleteTurnImpl;
  const handleDeleteTurn = useRef((messageId: string) =>
    handleDeleteTurnRef.current(messageId)
  ).current;

  // Forward a message's text to the OTHER column (side-by-side only).
  //
  // An addressed send, not the routed one: ChatContext.sendMessage deliberately
  // goes to the FOCUSED pane, which is this one — the whole point here is to
  // reach the neighbour without stealing focus from it. Focus stays put, since
  // both panes are on screen and moving it would drag the shared composer along
  // (only the focused pane renders one, see the portal below).
  //
  // Sends the plain text only, exactly like the copy button beside it — no tool
  // calls, no thinking, no added framing. Any "forwarded from…" wrapper would be
  // us guessing at intent, and the receiving model reads it as instructions.
  const sendToPeerImpl = useCallback((content: string) => {
    if (!peerTabId || !chatContext) return;
    if (!chatContext.sendToTab(peerTabId, content)) {
      // The neighbour's Chat is not registered (unmounted mid-click). Silent
      // failure here looks exactly like a dead button, so say it.
      toast(t('toast.sendToPeerFailed', { defaultValue: 'Failed to send to the other pane' }), 'error');
      return;
    }
    toast(t('toast.sentToPeer', { defaultValue: 'Sent to the other pane' }), 'success');
  }, [peerTabId, chatContext, t]);

  // Same ref indirection as handleFork above, and for the same reason: this
  // closes over peerTabId + chatContext, and a new identity on every layout
  // change would re-render every memoized MessageBubble in the list.
  const sendToPeerRef = useRef(sendToPeerImpl);
  sendToPeerRef.current = sendToPeerImpl;
  const handleSendToPeer = useRef((content: string) => sendToPeerRef.current(content)).current;

  // Stabilize ChatInput callback props, combined with React.memo to avoid unnecessary re-renders
  const handleShowComments = useCallback(() => {
    setIsCommentsListOpen(true);
  }, []);

  const handleShowUserMessages = useCallback(() => {
    setIsUserMessagesOpen(true);
  }, []);

  const scrollToUserMessage = useCallback((id: string) => messageListRef.current?.scrollToMessage(id) ?? false, []);
  const navigateToMessage = useMessageNavigation(`${initialCwd}:${loadedSessionId ?? sessionId}`, messages, isActive, ensureTurnLoaded, scrollToUserMessage, cancelTurnLoad);
  const handleCloseUserMessages = useCallback(() => { navigateToMessage.cancel(); setIsUserMessagesOpen(false); }, [navigateToMessage]);
  const handleJumpToUserMessage = useCallback(async (entry: UserMessageIndexEntry) => {
    const result = await navigateToMessage(entry);
    if (result.status !== 'scrolled' && result.status !== 'cancelled') {
      toast(t('chat.messageNavigationFailed', { defaultValue: 'The message could not be located. Refresh the message list and try again.' }), 'error');
    }
    return result;
  }, [navigateToMessage, t]);


  /* Plan mode: read-only exploration → produces a plan without editing.
     Plan-only — uncheck (or approve the plan card) to actually implement. */
  const planModeToggle = supportsPlanMode ? (
    <OptionToggle
      testId="planmode-toggle"
      icon={ClipboardList}
      label={t('chat.planMode', { defaultValue: 'Plan mode' })}
      description={t('chat.planModeDesc', { defaultValue: 'read-only · plan first, no edits' })}
      checked={planMode}
      onChange={setPlanMode}
    />
  ) : null;
  /* Independent task: each message is sent WITHOUT the prior turns. Stays on until unchecked —
     it's a session-level mode, not a one-shot. The transcript keeps recording, so the history
     above is unaffected.
     One shared node mounted into whichever engine's option row is visible (claude/codex /
     ollama / deepseek), rather than a copy per row — adding an engine here means adding a
     mount point, so keep `supportsNoHistory` and the mount points in step. */
  const independentTaskToggle = supportsNoHistory ? (
    <OptionToggle
      testId="nohistory-toggle"
      icon={MessageSquareOff}
      label={t('chat.noHistory', { defaultValue: 'No history context' })}
      description={t('chat.noHistoryDesc', { defaultValue: 'each prompt is independent' })}
      checked={noHistory}
      onChange={setNoHistory}
    />
  ) : null;

  return (
    // Provider, not props: every tool row needs the store, including the ones inside a
    // SubagentTranscriptModal nested arbitrarily deep. Portals inherit context, so the modal
    // stack is covered without threading a prop through each layer.
    <TaskStoreContext.Provider value={taskStore}>
    {drainingSubscriptions}
    <div className={`flex ${hideHeader && hideSidebar ? 'h-full' : 'h-dvh'} bg-card`}>
      {/* Main Content */}
      <div
        id="chat-screen"
        className="@container/chat flex-1 flex flex-col min-w-0 relative"
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
      >
        {/* Header - optionally hidden. Session-browser/settings opens are
            delegated to the host (app layer) via callbacks; Chat itself
            does not own those modals. */}
        {!hideHeader && (
          <ChatHeader
            cwd={initialCwd}
            sessionId={sessionId}
            engine={engine}
            onOpenProjectSessions={() => setIsProjectSessionsOpen(true)}
            onOpenSessionBrowser={onOpenSessionBrowser}
            onOpenSettings={onOpenSettings}
          />
        )}

        {/* Claude / Codex SDK options. CLI execution modes were intentionally removed. */}
        {(isClaudeEngine || isCodexEngine) && (
          <div className={ENGINE_OPTIONS_ROW}>
            <AgentModelTraitsPicker
              engine={isCodexEngine ? 'codex' : 'claude'}
              claudeModel={effectiveClaudeModel}
              onClaudeModelChange={onClaudeModelChange && pickClaudeModel}
              claudeEffort={effectiveClaudeEffort}
              onClaudeEffortChange={onClaudeEffortChange}
              claudeFastMode={claudeFastMode}
              onClaudeFastModeChange={onClaudeFastModeChange}
              claudeThinking={claudeThinking}
              onClaudeThinkingChange={onClaudeThinkingChange}
              codexModel={effectiveCodexModel}
              onCodexModelChange={onCodexModelChange && pickCodexModel}
              codexReasoningEffort={effectiveCodexReasoningEffort}
              onCodexReasoningEffortChange={onCodexReasoningEffortChange}
            />
            {modelStatusMessage && <span role="status" className="text-caption text-muted-foreground">{modelStatusMessage}</span>}
            {isClaudeEngine && planModeToggle}
            {independentTaskToggle}
          </div>
        )}

        {engine === 'grok' && (
          <div className={ENGINE_OPTIONS_ROW}>
            <GrokModelTraitsPicker model={effectiveGrokModel} onModelChange={onGrokModelChange} reasoningEffort={grokReasoningEffort} onReasoningEffortChange={onGrokReasoningEffortChange} />
            {independentTaskToggle}
          </div>
        )}

        {engine === 'agy' && (
          <div className={ENGINE_OPTIONS_ROW}>
            <AgyModelTraitsPicker model={effectiveAgyModel} onModelChange={onAgyModelChange} reasoningEffort={agyReasoningEffort} onReasoningEffortChange={onAgyReasoningEffortChange} />
            {planModeToggle}
            {independentTaskToggle}
          </div>
        )}

        {/* Ollama model picker + independent-task toggle */}
        {engine === 'ollama' && (
          <div className={OLLAMA_OPTIONS_ROW}>
            {onOllamaModelChange && (
              <OllamaModelPicker currentModel={ollamaModel} onModelChange={onOllamaModelChange}
                onConnectionChange={piThinking.retry} />
            )}
            <PiThinkingPicker {...piThinking} showContext />
            {independentTaskToggle}
          </div>
        )}

        {/* API-key engines (deepseek / kimi / glm): key + model picker, independent task, and
            what the key has left — one row, mirroring ollama's. There is no execution-mode
            toggle any more (these run through Pi), so the
            consumption readout moved in here rather than keeping a row to itself.
            DeepSeek reports a prepaid balance, Kimi and GLM a subscription quota. */}
        {apiKeyEngine && (
          <div className={ENGINE_OPTIONS_ROW}>
            {onEngineModelChange && (
              <EngineConfigPicker
                engine={apiKeyEngine}
                currentModel={engineModel}
                onModelChange={onApiKeyModelChange}
                onHasKeyChange={setEngineHasKey}
              />
            )}
            <PiThinkingPicker {...piThinking} />
            {independentTaskToggle}
            {/* Belongs to the key, not to the turn — pushed right so it reads as status
                rather than as one more control in the sequence. */}
            <div className="ml-auto pl-2">
              {API_KEY_ENGINE_UI[apiKeyEngine].allowance === 'balance'
                ? <DeepseekBalanceButton hasKey={engineHasKey} />
                : isQuotaEngine(apiKeyEngine)
                  ? <EngineQuotaButton engine={apiKeyEngine} hasKey={engineHasKey} />
                  : <EngineConsoleLink engine={apiKeyEngine} />}
            </div>
          </div>
        )}

        {/* Messages. The wrapper only anchors the pinned-instructions dock
            to the message area's bottom-left; layout is unchanged. */}
        <div className="relative flex-1 min-h-0 flex flex-col">
        {isLoadingHistory ? (
          <div className="flex-1 flex items-center justify-center">
            <span className="text-muted-foreground">{t('sessions.loadingHistory')}</span>
          </div>
        ) : (
          <MessageList
            // #10: as a viewer, drive the "thinking" bubble from the live run status too.
            ref={messageListRef}
            snapshotsEnabled={isVisible}
            messages={messages}
            recoveryCopies={recoveryCopies}
            onDismissRecoveryCopy={onRecoveryDismissed}
            isLoading={isLoading || liveRunning}
            liveOutputTokens={liveOutputTokens}
            runningStartedAt={runningStartedAt}
            cwd={initialCwd}
            sessionId={sessionId}
            engine={engine}
            botName={loadedBot}
            apiRetryInfo={apiRetryInfo}
            backgroundTasks={liveBackgroundTasks}
            hasMoreHistory={hasMoreHistory}
            isLoadingMore={isLoadingMore}
            onLoadMore={loadMoreHistory}
            onFork={handleFork}
            onDeleteTurn={handleDeleteTurn}
            onSendToPeer={handleSendToPeer}
            peerSide={peerSide}
            isActive={isActive}
            onContentSearch={onContentSearch}
            onShowFileDiff={onShowFileDiff}
            onOpenFileLink={onOpenFileLink}
            onApprovePlan={handleApprovePlan}
            onShowUserMessages={handleShowUserMessages}
          />
        )}
        <SessionPullRequestsDock cwd={initialCwd} sessionId={contextSessionId || undefined} runActive={contextRunActive} />
        <PinnedInstructionsDock
          cwd={initialCwd}
          disabled={false}
          onSend={sendPinnedInstruction}
          onInsert={insertPinnedInstruction}
          onRunGroup={handleRunGroup}
        />
        </div>

        {/* Token Usage Display */}
        {tokenUsage && <TokenUsageBar tokenUsage={tokenUsage} rateLimitInfo={rateLimitInfo} onOpenContext={openContextInspector} contextWindow={currentContextWindow} />}
        <ContextInspectorModal
          isOpen={contextInspectorOpen}
          onClose={closeContextInspector}
          cwd={initialCwd}
          sessionId={sessionId || loadedSessionId}
        />


        {/* Input. In side-by-side the focused pane portals its composer into a
            slot below BOTH panes, so one composer spans the panel and neither
            pane carries its own — which is what keeps their token bars on the
            same line. The unfocused pane renders none at all; that is safe
            because the draft lives on Chat, not inside ChatInput. */}
        {composerSlot && !isFocused ? null : (() => {
          const composer = (
            <>
            <QueueBar items={queue.items} paused={queue.paused} onEdit={queue.edit} />
            <ChatInput
              // Enter joins the live turn where the engine allows it and queues otherwise
              // (composerSend); Cmd/Ctrl+Enter always queues for after it.
              onSend={composerSend}
              onQueue={modelStatusMessage ? undefined : handleQueue}
              onRunGroup={modelStatusMessage ? undefined : handleRunGroup}
              disabled={!!modelStatusMessage}
              running={isLoading || liveRunning}
              onStop={handleStop}
              cwd={initialCwd}
              engine={engine}
              onShowGitStatus={onShowGitStatus}
              onShowComments={initialCwd ? handleShowComments : undefined}
              hasComments={hasComments}
              onOpenNote={onOpenNote}
              draft={draft}
              setDraft={setDraft}
              draftImages={draftImages}
              setDraftImages={setDraftImages}
              suggestion={promptSuggestion}
              sessionId={loadedSessionId || sessionId || undefined}
              focusRequest={composerFocusRequest}
            />
            </>
          );
          return composerSlot ? createPortal(composer, composerSlot) : composer;
        })()}

      </div>

      {/* Project Sessions Modal — chat-domain modal (per-cwd session list).
          Session-browser (cross-engine) and Settings modals live in the host
          (app layer); Chat just emits onOpenSessionBrowser / onOpenSettings. */}
      {!hideHeader && initialCwd && (
        <ProjectSessionsModal
          isOpen={isProjectSessionsOpen}
          onClose={() => setIsProjectSessionsOpen(false)}
          cwd={initialCwd}
        />
      )}

      {/* Comments List Modal */}
      {initialCwd && (
        <CommentsListModal
          isOpen={isCommentsListOpen}
          onClose={() => setIsCommentsListOpen(false)}
          cwd={initialCwd}
        />
      )}

      {/* User Messages Modal */}
      <UserMessagesModal
        isOpen={isUserMessagesOpen}
        onClose={handleCloseUserMessages}
        cwd={initialCwd}
        sessionId={loadedSessionId ?? sessionId}
        onSelectMessage={handleJumpToUserMessage}
      />
    </div>
    </TaskStoreContext.Provider>
  );
}
