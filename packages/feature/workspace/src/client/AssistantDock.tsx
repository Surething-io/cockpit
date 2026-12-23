'use client';

/**
 * The assistant (PDR-0007): a bubble over every project that opens the session
 * the user marked, in a popup. It is that session itself — the same transcript,
 * runs and queue — shown by the single-session chat the phone uses, so the popup
 * and the session's own tab follow each other live.
 *
 * Mounted once, in the workspace window: project panes are iframes, and a copy
 * in each would sit exactly on top of this one.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { ExternalLink, Maximize2, Minimize2, Minus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useWebSocket } from '@cockpit/shared-ui';
import { AssistantFace, AssistantIcon, GLOBAL_STATE_FEED_URL, MobileChat, useAssistantSession, type GlobalSession } from '@cockpit/feature-agent';
import { BUBBLE, clampPlace, largePanelBox, panelBox, parsePlace, replyTime, type BubblePlace, type Size } from './assistantLayout';
import { usePressOutside } from './usePressOutside';

const PLACE_KEY = 'cockpit-assistant-bubble';
const LARGE_KEY = 'cockpit-assistant-large';
/** A press that moves less than this is a click. */
const DRAG_THRESHOLD = 5;
const HEADER_BUTTON = 'flex h-7 w-7 flex-shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-hover hover:text-foreground';

const viewSize = (): Size => ({ width: window.innerWidth, height: window.innerHeight });

export const AssistantDock = memo(function AssistantDock({ onOpenSession }: {
  /** Go to the session's own tab. */
  onOpenSession: (cwd: string, sessionId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { session, asking } = useAssistantSession();
  const [sessions, setSessions] = useState<GlobalSession[]>([]);
  // The key of the session whose popup was opened: it stays mounted when folded
  // away (draft, scroll position), and a newly marked session starts folded.
  const [openedKey, setOpenedKey] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<Size>(viewSize);
  const [stored, setStored] = useState<BubblePlace>(() => {
    try { return parsePlace(localStorage.getItem(PLACE_KEY)); } catch { return parsePlace(null); }
  });
  const place = useMemo(() => clampPlace(stored, view), [stored, view]);

  const [large, setLarge] = useState(() => {
    try { return localStorage.getItem(LARGE_KEY) === '1'; } catch { return false; }
  });
  // Null in a window too small to enlarge in: no button then, and the choice is kept for later.
  const largeBox = useMemo(() => largePanelBox(place, view), [place, view]);
  const canEnlarge = largeBox !== null;
  const toggleLarge = useCallback(() => {
    setLarge(!large);
    try { localStorage.setItem(LARGE_KEY, large ? '0' : '1'); } catch { /* private mode: this page only */ }
  }, [large]);

  useEffect(() => {
    const onResize = () => setView(viewSize());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const onMessage = useCallback((raw: unknown) => {
    const message = raw as { type?: string; data?: { sessions?: GlobalSession[] } } | null;
    if (message?.type === 'global-state' && message.data) setSessions(message.data.sessions ?? []);
  }, []);
  useWebSocket({ url: GLOBAL_STATE_FEED_URL, onMessage });

  // Dragging writes the style directly: a state change per move would re-render the chat.
  const drag = useRef<{ x: number; y: number; from: BubblePlace; to: BubblePlace; moved: boolean } | null>(null);
  const suppressClick = useRef(false);
  const onPointerDown = useCallback((e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    // Captured, so the drag goes on over the project iframes.
    e.currentTarget.setPointerCapture(e.pointerId);
    suppressClick.current = false;
    drag.current = { x: e.clientX, y: e.clientY, from: place, to: place, moved: false };
  }, [place]);
  const onPointerMove = useCallback((e: PointerEvent<HTMLButtonElement>) => {
    const d = drag.current;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    d.moved = true;
    d.to = clampPlace({ right: d.from.right - dx, bottom: d.from.bottom - dy }, view);
    e.currentTarget.style.right = `${d.to.right}px`;
    e.currentTarget.style.bottom = `${d.to.bottom}px`;
  }, [view]);
  const onPointerEnd = useCallback(() => {
    const d = drag.current;
    drag.current = null;
    if (!d?.moved) return;
    suppressClick.current = true;
    setStored(d.to);
    try { localStorage.setItem(PLACE_KEY, JSON.stringify(d.to)); } catch { /* private mode: this page only */ }
  }, []);

  const key = session ? `${session.cwd}\n${session.sessionId}` : null;
  const isOpen = open && openedKey === key;
  const toggle = useCallback(() => {
    // The click a drag ends with is not one.
    if (suppressClick.current) { suppressClick.current = false; return; }
    setOpenedKey(key);
    setOpen(!isOpen);
  }, [key, isOpen]);
  const fold = useCallback(() => setOpen(false), []);
  const pressedInside = usePressOutside(isOpen, fold);
  const goToSession = useCallback(() => {
    if (!session) return;
    // One conversation is enough on screen.
    setOpen(false);
    onOpenSession(session.cwd, session.sessionId);
  }, [session, onOpenSession]);

  const header = useCallback((title: ReactNode) => (
    <div className="flex flex-shrink-0 items-center gap-1 border-b border-border px-3 py-1.5">
      <AssistantIcon className="mr-1 h-4 w-4 flex-shrink-0 text-brand" />
      <div className="min-w-0 flex-1 truncate text-sm font-medium">{title}</div>
      <button type="button" onClick={goToSession} className={HEADER_BUTTON} title={t('assistant.goToSession')} aria-label={t('assistant.goToSession')}>
        <ExternalLink className="h-4 w-4" />
      </button>
      {canEnlarge && (
        <button type="button" onClick={toggleLarge} className={HEADER_BUTTON} title={t(large ? 'assistant.restoreSize' : 'assistant.enlarge')} aria-label={t(large ? 'assistant.restoreSize' : 'assistant.enlarge')}>
          {large ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
        </button>
      )}
      <button type="button" onClick={fold} className={HEADER_BUTTON} title={t('assistant.fold')} aria-label={t('assistant.fold')}>
        <Minus className="h-4 w-4" />
      </button>
    </div>
  ), [goToSession, canEnlarge, large, toggleLarge, fold, t]);

  if (!session) return null;
  const live = sessions.find((s) => s.sessionId === session.sessionId && s.cwd === session.cwd);
  const status = live?.status;
  const state = asking ? 'asking' : status === 'loading' ? 'running' : status === 'unread' ? 'unread' : null;
  // lastActive is stamped when a run starts and when it ends: between runs, that is the last reply.
  const repliedAt = live && state !== 'running' && state !== 'asking'
    ? t('assistant.repliedAt', { time: replyTime(live.lastActive, new Date(), i18n.language) }) : null;
  const label = [t('assistant.title'), state && t(`assistant.${state}`), repliedAt].filter(Boolean).join(' · ');

  return (
    <>
      <button
        type="button"
        onPointerDownCapture={pressedInside}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerEnd}
        onPointerCancel={onPointerEnd}
        onClick={toggle}
        title={label}
        aria-label={label}
        aria-expanded={isOpen}
        style={{ right: place.right, bottom: place.bottom, width: BUBBLE, height: BUBBLE }}
        className="fixed z-40 flex touch-none select-none items-center justify-center rounded-full bg-brand text-white shadow-lv2 transition-[filter] hover:brightness-110"
      >
        {state === 'running' && <span className="absolute -inset-1 animate-spin rounded-full border-2 border-brand/20 border-t-brand" />}
        <AssistantFace className="h-7 w-7" mood={state === 'running' || state === 'asking' ? state : 'idle'} />
        {state === 'asking' && (
          <span className="absolute -right-0.5 -top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-amber-9 text-[10px] font-bold text-white">?</span>
        )}
        {state === 'unread' && <span className="absolute right-0 top-0 h-3 w-3 rounded-full border-2 border-card bg-orange-500" />}
      </button>
      {openedKey === key && (
        // No transform or filter here: the chat's own modals are `fixed` to the window.
        // Folded = invisible, not display:none, so the transcript keeps its scroll position.
        <div
          role="dialog"
          aria-label={t('assistant.title')}
          onPointerDownCapture={pressedInside}
          style={(large && largeBox) || panelBox(place, view)}
          className={`fixed z-40 overflow-hidden rounded-xl border border-border bg-card shadow-lv2 ${isOpen ? '' : 'invisible'}`}
        >
          <MobileChat
            key={key}
            cwd={session.cwd}
            initialSessionId={session.sessionId}
            popupHeader={header}
            starter={t('assistant.starter')}
            globalSessions={sessions}
            isActive={isOpen}
          />
        </div>
      )}
    </>
  );
});
