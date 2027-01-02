'use client';

import { SessionTitle } from '../SessionTitle';

import { lazy, Suspense, useState, useCallback, useMemo, useRef, useEffect, type ReactNode } from 'react';
import { ChevronLeft, GitBranch, History, Plus, Terminal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { loadSessionEngineState, saveSessionEngineState, loadOllamaDefaultModel } from '../effect';
import { readSessionTitle } from '../effect/sessionTitlesClient';
import { acceptSessionTitle, effectiveTitle, titleSnapshot } from '../sessionTitleState';
import type { SessionTitleChange } from '../../shared/sessionTitle';
import type { PromptSuggestions } from '../usePromptSuggestions';
import { useChatHistory } from '../useChatHistory';
import { useChatStream, NO_BG_TASKS } from '../useChatStream';
import { TaskStoreContext, createTaskStore } from '../taskStore';
import { useLiveStream } from '../useLiveStream';
import { MessageList, type MessageListHandle } from '../MessageList';
import { SingleChatProvider } from '../ChatContext';
import { usePiThinking } from '../usePiThinking';
import { rememberChatModel, resolveChatModel, useNewChatModelDefaults } from '../useNewChatModelDefaults';
import {
  DEFAULT_CLAUDE_MODEL,
  DEFAULT_CODEX_MODEL,
  resolveClaudeEffortForModel,
  resolveCodexReasoningEffortForModel,
} from '../AgentModelTraitsPicker';
import { ENGINE_IDS, ENGINE_LABELS, EngineIcon } from '../engineAccents';
import { MobileChatInput } from './MobileChatInput';
import { MobileConsoleSheet } from './MobileConsoleSheet';
import { QueueBar } from '../QueueBar';
import { useQueuedSend } from '../useSessionQueue';
import type { ChatQueueMessage } from '../effect/agentClient';
import { MobileEngineOptions } from './MobileEngineOptions';
import { MobileProjectSessionsSheet } from './MobileProjectSessionsSheet';
import { useHistoryBackClose } from '@cockpit/shared-ui';
import { useMarkReadWhileViewing } from './useMarkReadWhileViewing';
import { useGitHead } from './useGitHead';
import { engineAcceptsMidRunInput } from '../midRunInput';
import type { OpenableSession } from './MobileSessionList';
import type { GlobalSession } from '../GlobalSessionMonitor';
import {
  newChatRunConfig,
  runConfigFromState,
  runConfigToState,
  type MobileRunConfig,
} from './mobileRunConfig';
import type { ChatEngine, LiveOutputTokens, BackgroundTaskInfo, ImageInfo } from '../types';
import { isApiKeyEngine } from '../apiKeyEngines';
import { pathBaseName } from '@cockpit/shared-utils/pathBaseName';

// Loaded on first open, not with /m: the git tree, status hook and git client
// are only needed once someone asks to see the changes.
const MobileChangesSheet = lazy(() => import('./MobileChangesSheet').then((m) => ({ default: m.MobileChangesSheet })));

// Mobile chat surface for /m. Reuses the proven streaming orchestration from
// Chat.tsx (history + stream + live viewer) but with a touch-only shell: a back
// bar (with a new-chat menu), the engine's model/trait pickers, the shared
// MessageList renderer, and MobileChatInput with shared command autocomplete.
//
// Per-session engine + model choices live in the project's session.json — the same
// maps the desktop tab system persists — so the phone sends on what the desk chose
// and vice versa. Deliberately omitted vs desktop Chat: sidebar, PTY mode + floating
// window, plan-mode / independent-task toggles, and the
// git/comments/note/scheduled-task buttons.
interface MobileChatProps {
  promptSuggestions?: PromptSuggestions;
  cwd: string;
  // Absent for a brand-new chat: the session id arrives with the first send.
  initialSessionId?: string;
  // Engine a brand-new chat runs on. Ignored for an existing session, whose engine
  // comes from its transcript store / session.json.
  initialEngine?: ChatEngine;
  initialTitle?: string;
  onBack?: () => void;
  // Header "+" → start a new chat in this project on the chosen engine.
  onNewChat?: (engine: ChatEngine) => void;
  // A new chat just got its session id (so the host can keep it across Back/Forward).
  onSessionStarted?: (sessionId: string) => void;
  // Header history → this project's sessions → switch the chat to the one picked.
  onOpenSession?: (session: OpenableSession) => void;
  // Desktop popup (workspace AssistantDock): its own header instead of the back bar,
  // and the parent's height instead of the screen's. Given the title. Also the phone's
  // assistant popup.
  popupHeader?: (title: ReactNode) => ReactNode;
  // Enter sends (desktop keys); otherwise it starts a new line.
  enterSends?: boolean;
  // Drawn over the messages: the assistant's bubble.
  bubble?: ReactNode;
  // Example message shown in the empty box; Tab fills it in.
  starter?: string;
  // /ws/global-state feed, for the history sheet's running / unread marks.
  globalSessions: GlobalSession[];
  // Whether this chat screen is the one on-screen. Kept mounted (slid off-screen)
  // when false so swipe-back/forward never re-fetches history; forwarded to
  // MessageList, which re-scrolls to bottom when it becomes active again.
  isActive?: boolean;
}

export function MobileChat({ promptSuggestions, cwd, initialSessionId, initialEngine, initialTitle, onBack, onNewChat, onSessionStarted, onOpenSession, popupHeader, enterSends = false, bubble, starter, globalSessions, isActive = true }: MobileChatProps) {
  const { t } = useTranslation();
  const isNewChat = !initialSessionId;
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [title, setTitle] = useState<string>(initialTitle ?? '');
  // Choices made on this screen, layered over what session.json held. A new chat starts
  // on the desktop's new-tab seed for its engine.
  const [config, setConfig] = useState<MobileRunConfig>(() =>
    isNewChat ? newChatRunConfig(initialEngine ?? 'claude') : {},
  );
  // Until both are read, the engine and model would be shown as the defaults, then jump.
  const [configRead, setConfigRead] = useState(isNewChat);
  const configRef = useRef(config);
  configRef.current = config;
  // Owned by EngineConfigPicker (it alone reads the credential endpoint); lifted so Pi
  // thinking options load only once a key exists — same as Chat.tsx.
  const [engineHasKey, setEngineHasKey] = useState(false);
  const messageListRef = useRef<MessageListHandle>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [consoleOpen, setConsoleOpen] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);
  const openChanges = useCallback(() => setChangesOpen(true), []);

  // Existing session: resolve its persisted engine + model from session.json (same as
  // the desktop tab system). Loaded values go UNDER anything already picked here, so a
  // choice made while this was in flight is not undone. Failures are non-fatal (we fall
  // back to the engine echoed by history and the defaults).
  useEffect(() => {
    if (!initialSessionId) return;
    BrowserRuntime.runPromiseExit(loadSessionEngineState(cwd)).then((exit) => {
      if (exit._tag === 'Success' && exit.value) {
        const loaded = runConfigFromState(exit.value, initialSessionId);
        setConfig((prev) => ({ ...loaded, ...prev }));
      }
      setConfigRead(true);
    });
  }, [cwd, initialSessionId]);

  // New ollama chat: its ids are whatever this machine pulled, so seed from the server's
  // default rather than a literal (mirrors useTabState.handleNewOllamaTab).
  useEffect(() => {
    if (!isNewChat || initialEngine !== 'ollama') return;
    void BrowserRuntime.runPromise(loadOllamaDefaultModel()).then((model) => {
      if (model) setConfig((prev) => (prev.ollamaModel ? prev : { ...prev, ollamaModel: model }));
    });
  }, [isNewChat, initialEngine]);

  // Mirrors Chat.fetchSessionTitle: a new chat learns its title after the first turn.
  const fetchSessionTitle = useCallback(async (sid: string) => {
    const exit = await BrowserRuntime.runPromiseExit(readSessionTitle(cwd, sid));
    if (exit._tag === 'Success' && exit.value && typeof exit.value.title === 'string') {
      if (typeof exit.value.titleRevision === 'number') acceptSessionTitle({ ...exit.value, cwd, sessionId: sid } as SessionTitleChange);
      setTitle(effectiveTitle(titleSnapshot(), cwd, sid, exit.value.title, exit.value.titleRevision as number | undefined));
    }
  }, [cwd]);

  // #10 (mirrors Chat.tsx): whether the live stream is currently rendering this
  // run, so the initial disk load defers to it instead of double-rendering.
  const [liveRunning, setLiveRunning] = useState(false);
  const [viewerLiveOutputTokens, setViewerLiveOutputTokens] = useState<LiveOutputTokens | null>(null);
  const [viewerRunStartedAt, setViewerRunStartedAt] = useState<number | null>(null);
  const [viewerBackgroundTasks, setViewerBackgroundTasks] = useState<BackgroundTaskInfo[]>(NO_BG_TASKS);
  // Mirrors Chat.tsx: live task state for every spawn depth, kept beside the message tree.
  const taskStore = useMemo(() => createTaskStore(), []);

  // History first — it yields the authoritative engine (echoed by /api/session-by-path).
  const {
    messages,
    recoveryCopies,
    onRecoveryDeleted,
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
    loadedSessionId,
    loadedEngine,
    loadedModel,
    loadedBot,
  } = useChatHistory(sessionId, {
    enabled: isActive,
    liveRunning,
    cwd,
    initialSessionId,
    onSessionId: setSessionId,
    onTitleChange: setTitle,
  });

  // Send on the session's native engine. Same precedence as Chat.tsx: what the transcript's
  // store proves outranks the persisted value (which is a cache and can be stale/wrong);
  // the persisted value only fills what the store can't tell.
  const engine: ChatEngine | undefined = loadedEngine ?? config.engine ?? undefined;
  const liveSessionId = loadedSessionId || sessionId;

  // Effective values, defaults applied exactly as Chat.tsx does, so the pickers show
  // what the next send will use.
  const unstarted = isNewChat && !liveSessionId;
  const isClaudeEngine = !engine || engine === 'claude';
  const isCodexEngine = engine === 'codex';
  const modelDefaults = useNewChatModelDefaults(unstarted && (isClaudeEngine || isCodexEngine));
  const claudeChoice = resolveChatModel(config.claudeModel, unstarted, modelDefaults.claude, DEFAULT_CLAUDE_MODEL);
  const codexChoice = resolveChatModel(config.codexModel, unstarted, modelDefaults.codex, DEFAULT_CODEX_MODEL);
  const claudeModel = claudeChoice.model;
  const codexModel = codexChoice.model;
  const modelStatus = isClaudeEngine ? claudeChoice.status : isCodexEngine ? codexChoice.status : 'ready';
  // Only loading holds a message back, and it is bounded (useNewChatModelDefaults).
  // An unreadable default falls back to the built-in model and says so.
  const isModelLoading = modelStatus === 'loading';
  const modelStatusMessage = isModelLoading
    ? t('chat.loadingDefaultModel')
    : modelStatus === 'unavailable' ? t('chat.unavailableDefaultModel') : null;
  const claudeEffort = resolveClaudeEffortForModel(claudeModel, config.claudeEffort);
  const codexReasoningEffort = resolveCodexReasoningEffortForModel(codexModel, config.codexReasoningEffort);
  const grokModel = config.grokModel ?? (loadedEngine === 'grok' ? loadedModel ?? undefined : undefined);
  const agyModel = config.agyModel ?? (loadedEngine === 'agy' ? loadedModel ?? undefined : undefined);
  // Sessions can have a native model before there is a saved picker entry.
  const ollamaModel = config.ollamaModel ?? (loadedEngine === 'ollama' ? loadedModel ?? undefined : undefined);
  const engineModel = isApiKeyEngine(engine) ? config.engineModels?.[engine] : undefined;
  const piThinking = usePiThinking(engine, engine === 'ollama' ? ollamaModel : engineModel, cwd, liveSessionId, engineHasKey);
  const effectiveConfig = useMemo<MobileRunConfig>(() => ({
    ...config,
    claudeModel,
    claudeEffort,
    codexModel,
    codexReasoningEffort,
    grokModel,
    agyModel,
    ollamaModel,
  }), [config, claudeModel, claudeEffort, codexModel, codexReasoningEffort, grokModel, agyModel, ollamaModel]);

  // A picker changed something: apply it, and record it for the session once one exists
  // (a new chat's choices are written together when its id arrives, below).
  const sessionIdRef = useRef<string | null>(null);
  sessionIdRef.current = liveSessionId ?? null;
  const handleConfigChange = useCallback((patch: Partial<MobileRunConfig>) => {
    if (patch.claudeModel) rememberChatModel('claude', patch.claudeModel);
    if (patch.codexModel) rememberChatModel('codex', patch.codexModel);
    setConfig((prev) => ({ ...prev, ...patch }));
    const sid = sessionIdRef.current;
    if (sid) void BrowserRuntime.runPromiseExit(saveSessionEngineState(cwd, runConfigToState(sid, patch)));
  }, [cwd]);

  // A new chat just got its session id: persist the engine + everything chosen so far
  // under it (this is what the desktop's tab save does for a new tab), and tell the host.
  const startedRef = useRef(false);
  useEffect(() => {
    if (!isNewChat || !liveSessionId || startedRef.current) return;
    startedRef.current = true;
    void BrowserRuntime.runPromiseExit(saveSessionEngineState(cwd, runConfigToState(liveSessionId, configRef.current)));
    onSessionStarted?.(liveSessionId);
  }, [isNewChat, liveSessionId, cwd, onSessionStarted]);

  const {
    drainingSubscriptions,
    isLoading,
    liveOutputTokens: streamLiveOutputTokens,
    runningStartedAt: streamRunningStartedAt,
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
    promptSuggestions,
    sessionId,
    cwd,
    engine,
    planMode: false,
    ollamaModel,
    engineModel,
    piThinkingLevel: piThinking.level,
    onOllamaRunContext: piThinking.recordOllamaRunContext,
    claudeModel,
    claudeEffort,
    claudeFastMode: config.claudeFastMode,
    claudeThinking: config.claudeThinking,
    codexModel,
    codexReasoningEffort,
    grokModel,
    grokReasoningEffort: config.grokReasoningEffort,
    agyModel,
    agyReasoningEffort: config.agyReasoningEffort,
    onSessionId: setSessionId,
    onFetchTitle: fetchSessionTitle,
    onSendStart: onSenderStart,
    onRunAccepted,
    onSendFailure,
    onInputRejected,
    onRunEnd: onLiveRunEnd,
    onRecoveryDeleted,
    // Mirrors Chat.tsx: when a run this screen ORIGINATED ends, reconcile from disk so
    // temp live bubbles converge to canonical uuids — without this the next snapshot /
    // incremental load can double-render the turn on mobile.
    taskStore,
  });

  // Live viewer: tail the active run whenever we're viewing this session and not
  // the one currently sending. Lets a run started elsewhere (desktop / scheduled
  // task) stream live on the phone — the core "did it finish?" monitoring case.
  const liveViewerEnabled = isActive && !isLoading && !!liveSessionId;
  useLiveStream(liveSessionId, setRunMessages, liveViewerEnabled, engine, {
    onSnapshotStart: onLiveSnapshotStart,
    onWriterIdle,

    onRunEnd: onLiveRunEnd,
    onRecoveryDeleted,
    onRunningChange: setLiveRunning,
    onLiveOutputTokens: setViewerLiveOutputTokens,
    onRunStartedAt: setViewerRunStartedAt,
    onOllamaRunContext: piThinking.recordOllamaRunContext,
    onBackgroundTasks: (tasks) => setViewerBackgroundTasks(tasks.length ? tasks : NO_BG_TASKS),
    taskStore,
  });
  useEffect(() => {
    if (!liveViewerEnabled) {
      setLiveRunning(false);
      setViewerLiveOutputTokens(null);
      setViewerRunStartedAt(null);
      setViewerBackgroundTasks(NO_BG_TASKS);
    }
  }, [liveViewerEnabled]);

  const isRunning = isLoading || liveRunning;

  // Viewing a finished run clears its "unread" mark, exactly as the desktop tab
  // system does — otherwise the phone list keeps the orange dot forever after
  // the result has been read here.
  useMarkReadWhileViewing({ cwd, sessionId: liveSessionId ?? undefined, engine, isActive, isRunning, globalSessions });
  // The popup draws its own header, which has no branch line.
  const gitHead = useGitHead({ cwd, enabled: isActive && !popupHeader, isRunning });
  const liveOutputTokens = isLoading ? streamLiveOutputTokens : liveRunning ? viewerLiveOutputTokens : null;
  const runningStartedAt = isLoading ? streamRunningStartedAt : liveRunning ? viewerRunStartedAt : null;
  const liveBackgroundTasks = isLoading ? backgroundTasks : liveRunning ? viewerBackgroundTasks : NO_BG_TASKS;

  // Mirrors Chat.tsx: a turn the person sent takes the viewport, anything the
  // transcript receives on its own does not. Matters more here than on desktop,
  // where the soft keyboard already leaves only a few lines of conversation
  // visible — a reply that pushes the question off the top has nowhere to
  // scroll back to one-handed.
  //
  // While a run is live, a message on an engine that takes mid-run input joins
  // that run (same routing as Chat.handleSend) rather than being blocked. A
  // rejected injection already lands as an error bubble (onInputRejected); the
  // rejection is rethrown so the composer can hand the text back.
  const acceptsMidRunInput = engineAcceptsMidRunInput(engine) && !!liveSessionId;

  // Queue (server/sessionQueue.ts): the same hook as the desktop Chat, so both agree on
  // how a queue starts. Rejections surface as a toast; a single message is handed back
  // through `restoreDraft`, which the composer owns, so it is forwarded there.
  const isRunningRef = useRef(isRunning);
  isRunningRef.current = isRunning;
  const isBusy = useCallback(() => isRunningRef.current, []);
  const handleSend = useCallback<typeof streamHandleSend>(async (content, images, overrides) => {
    if (isModelLoading) throw new Error(t('chat.loadingDefaultModel'));
    const pinned = !unstarted ? undefined
      : isClaudeEngine && !config.claudeModel ? { claudeModel }
      : isCodexEngine && !config.codexModel ? { codexModel }
      : undefined;
    if (pinned) setConfig((prev) => ({ ...prev, ...pinned }));
    return streamHandleSend(content, images, overrides);
  }, [streamHandleSend, isModelLoading, t, unstarted, isClaudeEngine, isCodexEngine,
    config.claudeModel, config.codexModel, claudeModel, codexModel]);
  const plainSend = useCallback(async (content: string, images?: ImageInfo[]) => {
    messageListRef.current?.pinNextUserMessage();
    await handleSend(content, images);
  }, [handleSend]);
  const restoreDraftRef = useRef<(text: string, images?: ImageInfo[]) => void>(() => {});
  const restoreDraft = useCallback((text: string, images?: ImageInfo[]) => restoreDraftRef.current(text, images), []);
  // No `toQueued`: /m has no composer commands — a message is sent as typed, now or queued.
  const sendWithFollowUps = useCallback(
    async (text: string, images: ImageInfo[] | undefined, extra: { followUps: ChatQueueMessage[] }) => {
      messageListRef.current?.pinNextUserMessage();
      await handleSend(text, images, { followUps: extra.followUps });
    },
    [handleSend],
  );
  const { queue, queueMessages } = useQueuedSend({
    sessionId: liveSessionId ?? null,
    cwd,
    queuedParams,
    sendNow: plainSend,
    sendWithFollowUps,
    isBusy,
    liveRunKey,
    lastLaunchKey,
    restoreDraft,
  });
  const onQueue = useCallback(
    (steps: string[], images?: ImageInfo[]) => queueMessages(steps.map((text, i) => (i === 0 ? { text, images } : { text }))),
    [queueMessages],
  );

  const onSend = useCallback(async (content: string, images?: ImageInfo[]) => {
    if (isRunning && acceptsMidRunInput && liveSessionId) {
      messageListRef.current?.pinNextUserMessage();
      await injectMessage(content, images, liveSessionId);
      return;
    }
    // A run that cannot take input (a new chat whose id is not known yet): wait for the next turn.
    if (isRunning) return queueMessages([{ text: content, images }]);
    await plainSend(content, images);
  }, [plainSend, injectMessage, queueMessages, isRunning, acceptsMidRunInput, liveSessionId]);

  // What the message list's "ask AI" actions send. A refused message goes back to the
  // composer, as one typed there would.
  const sendFromMessages = useCallback((content: string) => {
    void onSend(content).catch(() => restoreDraft(content));
  }, [onSend, restoreDraft]);

  const titleNode = liveSessionId
    ? <SessionTitle cwd={cwd} sessionId={liveSessionId} title={title || '…'} editable={false} />
    : (title || (initialSessionId ? '…' : t('mobile.newChat')));

  return (
    <TaskStoreContext.Provider value={taskStore}>
    <SingleChatProvider send={sendFromMessages}>
    {drainingSubscriptions}
    <div className={`relative flex flex-col bg-card ${popupHeader ? 'h-full' : 'h-[100dvh]'}`}>
      {/* Back bar */}
      {popupHeader ? popupHeader(titleNode) : <div className="flex flex-shrink-0 items-center gap-1 border-b border-border bg-card px-2 py-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <button
          type="button"
          onClick={onBack}
          aria-label="Back"
          className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground active:bg-active"
        >
          <ChevronLeft className="h-6 w-6" />
        </button>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-medium">
            {titleNode}
          </div>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span className="min-w-0 truncate">{pathBaseName(cwd)}</span>
            {gitHead && (
              <span className="flex min-w-0 items-center gap-0.5" data-testid="mobile-git-head">
                <GitBranch className="h-3 w-3 flex-shrink-0" />
                <span className="truncate">{gitHead}</span>
              </span>
            )}
          </div>
        </div>
        <button
          type="button"
          onClick={() => setConsoleOpen(true)}
          aria-label={t('console.title')}
          aria-haspopup="dialog"
          className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-active"
        >
          <Terminal className="h-5 w-5" />
        </button>
        <button
          type="button"
          onClick={() => setHistoryOpen(true)}
          aria-label={t('sessions.projectSessions')}
          className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-active"
        >
          <History className="h-5 w-5" />
        </button>
        {onNewChat && <NewChatMenu onPick={onNewChat} />}
      </div>}

      <div className={configRead && !isLoadingHistory ? '' : 'invisible'}>
      <MobileEngineOptions
        engine={engine}
        config={effectiveConfig}
        onChange={handleConfigChange}
        onHasKeyChange={setEngineHasKey}
        piThinking={piThinking}
      />
      </div>
      {modelStatusMessage && <p role="status" className="px-3 py-1 text-caption text-muted-foreground">{modelStatusMessage}</p>}

      {/* Messages */}
      <div className="relative flex min-h-0 flex-1 flex-col">
      {isLoadingHistory ? (
        <div data-history-loading className="flex flex-1 items-center justify-center text-muted-foreground">…</div>
      ) : (
        <MessageList
          ref={messageListRef}
          messages={messages}
            recoveryCopies={recoveryCopies}
          isLoading={isRunning}
          liveOutputTokens={liveOutputTokens}
          runningStartedAt={runningStartedAt}
          cwd={cwd}
          sessionId={sessionId}
          engine={engine}
          botName={loadedBot}
          apiRetryInfo={apiRetryInfo}
          backgroundTasks={liveBackgroundTasks}
          hasMoreHistory={hasMoreHistory}
          isLoadingMore={isLoadingMore}
          onLoadMore={loadMoreHistory}
          isActive={isActive}
        />
      )}
      {bubble}
      </div>

      {consoleOpen && <MobileConsoleSheet cwd={cwd} onClose={() => setConsoleOpen(false)} />}

      {changesOpen && (
        <Suspense fallback={<div className="absolute inset-0 z-50 bg-card" />}>
          <MobileChangesSheet cwd={cwd} onClose={() => setChangesOpen(false)} />
        </Suspense>
      )}

      {historyOpen && (
        <MobileProjectSessionsSheet
          cwd={cwd}
          currentSessionId={liveSessionId ?? null}
          globalSessions={globalSessions}
          onSelect={(session) => {
            setHistoryOpen(false);
            onOpenSession?.(session);
          }}
          onClose={() => setHistoryOpen(false)}
        />
      )}

      <QueueBar items={queue.items} paused={queue.paused} onEdit={queue.edit} />

      {/* Composer */}
      <MobileChatInput
        cwd={cwd}
        sessionId={liveSessionId ?? initialSessionId}
        isActive={isActive && !consoleOpen}
        onSend={onSend}
        sendBlocked={isModelLoading}
        onQueue={onQueue}
        restoreDraftRef={restoreDraftRef}
        enterSends={enterSends}
        starter={starter}
        onStop={handleStop}
        isRunning={isRunning}
        suggestion={promptSuggestion}
        onShowGitChanges={openChanges}
      />
    </div>
    </SingleChatProvider>
    </TaskStoreContext.Provider>
  );
}

/**
 * Header "+" → engine list → new chat in this project. The menu and its tap-away
 * backdrop are `absolute` within the chat screen, NOT `fixed`: MobileApp's page track
 * is transformed, which would make `fixed` resolve against the 200%-wide track.
 */
function NewChatMenu({ onPick }: { onPick: (engine: ChatEngine) => void }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  // Android back gesture / system Back closes the menu instead of leaving the chat.
  useHistoryBackClose(close, open);
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label={t('mobile.newChat')}
        aria-expanded={open}
        className="flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-active"
      >
        <Plus className="h-6 w-6" />
      </button>
      {open && (
        <>
          <div className="absolute inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute right-2 top-[calc(max(0.5rem,env(safe-area-inset-top))+2.75rem)] z-50 min-w-[180px] rounded-xl border border-border bg-popover py-1 shadow-lv2">
            <div className="px-4 pb-1 pt-1.5 text-xs text-muted-foreground">{t('mobile.newChat')}</div>
            {ENGINE_IDS.map((id) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setOpen(false);
                  onPick(id);
                }}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-sm text-foreground active:bg-active"
              >
                <EngineIcon engine={id} className="h-4 w-4" />
                {ENGINE_LABELS[id]}
              </button>
            ))}
          </div>
        </>
      )}
    </>
  );
}
