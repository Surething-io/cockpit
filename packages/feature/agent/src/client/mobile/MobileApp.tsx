'use client';

import { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import { MobileSessionList, type OpenableSession } from './MobileSessionList';
import { MobileChat } from './MobileChat';
import { CHAT_MARKER, isChatEntry, seededChatState } from './mobileRoute';
import { useGlobalSessions } from './useGlobalSessions';
import { sessionKey } from '../usePromptSuggestions';
import type { GlobalSession } from '../GlobalSessionMonitor';
import type { ChatEngine } from '../types';
import { assistantStatus, type AssistantState } from '../../shared/assistant';
import { useAssistantSession } from '../useAssistantSession';
import { AssistantBubble } from './AssistantBubble';
import { MobileAssistantPopup } from './MobileAssistantPopup';
import type { BubbleAnchor } from './bubblePlace';
import { overlayEntryOnTop } from '@cockpit/shared-ui';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { attachScrollRescue } from './scrollRescue';
import { reportScrollFreeze } from '../effect/scrollFreezeClient';

// Root of the mobile experience (/m). Two screens — recent-session list and a
// single chat — laid out SIDE BY SIDE in a 2-page track. We own the horizontal
// swipe entirely (finger-following translateX) rather than leaning on the browser's
// native back-gesture: the native gesture screenshots the previous history entry,
// but with a single same-URL SPA both entries paint the same page, so the gesture
// reveals a stale "current screen" before the real target pops in (the "double
// slide"). A real side-by-side track has both screens painted, so the pan is
// genuine. `overscroll-behavior-x: none` suppresses the browser's competing
// swipe-nav; history is still synced so the system Back button + deep links work.
interface MobileAppProps {
  // Optional deep-link from the redirect (preserved query params).
  initialCwd?: string;
  initialSessionId?: string;
  // SSR-provided session-list snapshot (see MobileSessionList.initialSessions).
  initialSessions?: GlobalSession[];
  // SSR'd too, so its bubble does not wait for a request.
  initialAssistant?: AssistantState;
}

interface OpenSession {
  cwd: string;
  // Absent while a new chat has not sent its first turn.
  sessionId?: string;
  title?: string;
  // Engine of a new chat (an existing session's comes from its transcript).
  engine?: ChatEngine;
  // Identity of the mounted chat. Fixed when the chat opens and NOT recomputed when a
  // new chat's session id arrives — re-keying then would remount it mid-stream.
  key: string;
}

let newChatSeq = 0;

// A chat started here keeps its provisional React key even after it gets an id.
// Tapping its row must resume the mounted composer, just like swiping forward.
function openSession(current: OpenSession | null, session: OpenableSession): OpenSession {
  const key = sessionKey(session.cwd, session.sessionId);
  if (current?.sessionId && sessionKey(current.cwd, current.sessionId) === key) return current;
  return { ...session, key };
}

// Fraction of page width a drag must pass to commit the page switch on release.
const COMMIT_FRACTION = 0.25;

// Nearest ancestor of `target` (stopping at `root`) that can actually scroll
// horizontally — a wide code block, a markdown table. A horizontal drag that
// starts inside one belongs to it, not to the page swipe; otherwise the only way
// to scroll it on a phone is to grab its thin scrollbar.
function horizontalScrollerFrom(target: EventTarget | null, root: HTMLElement): HTMLElement | null {
  let node = target instanceof Element ? target : null;
  while (node && node !== root) {
    if (node instanceof HTMLElement && node.scrollWidth > node.clientWidth + 1) {
      const ox = getComputedStyle(node).overflowX;
      if (ox === 'auto' || ox === 'scroll') return node;
    }
    node = node.parentElement;
  }
  return null;
}
const TRACK_TRANSITION = 'transform 220ms ease-out';

export function MobileApp({ initialCwd, initialSessionId, initialSessions, initialAssistant }: MobileAppProps) {
  // The session loaded into the chat page. Both pages stay mounted, so swiping
  // back to the list never re-fetches the chat's history. Replaced only when a
  // different session is opened (key change → genuine remount).
  const [active, setActive] = useState<OpenSession | null>(
    initialCwd && initialSessionId
      ? { cwd: initialCwd, sessionId: initialSessionId, key: sessionKey(initialCwd, initialSessionId) }
      : null,
  );
  // Which page is settled on-screen (false = list, true = chat).
  const [showChat, setShowChat] = useState(Boolean(initialCwd && initialSessionId));
  const [pageWidth, setPageWidth] = useState(0);

  const { sessions: globalSessions, now: globalNow, promptSuggestions } = useGlobalSessions(initialSessions);
  const pushedRef = useRef(false);
  const containerRef = useRef<HTMLDivElement>(null);
  // The 2-page track. A finger drag moves it by writing its transform directly,
  // never through React state: a state update per touchmove re-rendered the
  // whole app — open chat transcript included — on every frame of the pan,
  // which is what made the swipe stutter. React only renders the settled
  // position; the drag handlers restore that position (plus the transition)
  // themselves when the finger lifts.
  const trackRef = useRef<HTMLDivElement>(null);
  // Mirror reactive values into refs so the imperative (non-passive) touch
  // listeners always read fresh state without re-binding on every change.
  const showChatRef = useRef(showChat);
  showChatRef.current = showChat;
  const activeRef = useRef(active);
  activeRef.current = active;
  const pageWidthRef = useRef(pageWidth);
  pageWidthRef.current = pageWidth;
  // A chat entry rewrite that arrived while an overlay (sheet, menu) owned the top
  // history entry — see writeChatEntry. Applied once Back lands on the chat entry.
  const pendingChatRef = useRef<OpenSession | null>(null);

  // Replace the chat history entry. With a chat overlay open its entry is on top
  // and the chat entry sits below it, out of replaceState's reach: replacing the
  // top would drop the overlay's marker (its close would then leave a duplicate
  // chat entry behind), and the stale entry below would bring the old chat back
  // when the overlay pops. So the top keeps its marker and the rewrite waits.
  const writeChatEntry = useCallback((next: OpenSession) => {
    if (overlayEntryOnTop()) {
      pendingChatRef.current = next;
      window.history.replaceState({ ...(window.history.state as object), [CHAT_MARKER]: next }, '');
    } else {
      window.history.replaceState({ [CHAT_MARKER]: next }, '');
    }
  }, []);

  // Enter / exit the chat page. Both update the view immediately (so OUR transition
  // animates the slide) and keep browser history in sync for the system Back button.
  const enterChat = useCallback(() => {
    if (!activeRef.current) return;
    setShowChat(true);
    if (!pushedRef.current) {
      window.history.pushState({ [CHAT_MARKER]: activeRef.current }, '');
      pushedRef.current = true;
    }
  }, []);
  const exitChat = useCallback(() => {
    setShowChat(false);
    if (pushedRef.current) {
      pushedRef.current = false;
      // Pop our chat entry. The programmatic back fires popstate but draws NO
      // native animation; our track transition is the only slide. A chat overlay
      // still open has its own entry on top: pop both (its popstate closes it).
      window.history.go(overlayEntryOnTop() ? -2 : -1);
    }
  }, []);

  const handleOpen = useCallback((session: OpenableSession) => {
    const next = openSession(activeRef.current, session);
    setActive(next);
    setShowChat(true);
    window.history.pushState({ [CHAT_MARKER]: next }, '');
    pushedRef.current = true;
  }, []);

  // Header "+" in the chat: a blank chat in the same project. It REPLACES the chat
  // history entry rather than pushing one — Back from a new chat returns to the list,
  // like Back from any chat, instead of stepping through every chat opened before.
  const handleNewChat = useCallback((engine: ChatEngine) => {
    const cwd = activeRef.current?.cwd;
    if (!cwd) return;
    const next: OpenSession = { cwd, engine, key: `${cwd}-new-${++newChatSeq}` };
    setActive(next);
    setShowChat(true);
    if (pushedRef.current) writeChatEntry(next);
    else {
      window.history.pushState({ [CHAT_MARKER]: next }, '');
      pushedRef.current = true;
    }
  }, [writeChatEntry]);

  // Header history sheet: switch the open chat to another session of the project.
  // Replaces the chat history entry for the same reason handleNewChat does.
  const handleSwitchSession = useCallback((session: OpenableSession) => {
    const next = openSession(activeRef.current, session);
    setActive(next);
    setShowChat(true);
    if (pushedRef.current) writeChatEntry(next);
    else {
      // From the assistant over the list: the chat takes the entry of the popup it closes.
      if (overlayEntryOnTop()) window.history.replaceState({ [CHAT_MARKER]: next }, '');
      else window.history.pushState({ [CHAT_MARKER]: next }, '');
      pushedRef.current = true;
    }
  }, [writeChatEntry]);

  // The assistant (PDR-0007): a bubble on both pages that always opens its session in a popup over
  // the one in view, also when that is the session's own: both follow each other live.
  // `openedKey`: the session whose popup was opened; it stays mounted when folded, and a newly
  // marked session starts folded.
  const { session: assistant, asking } = useAssistantSession(initialAssistant);
  const assistantKey = assistant && sessionKey(assistant.cwd, assistant.sessionId);
  const [openedKey, setOpenedKey] = useState<string | null>(null);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantFrom, setAssistantFrom] = useState<BubbleAnchor>({ bottom: 0, below: 0 });
  const openAssistant = useCallback((from: BubbleAnchor) => {
    setOpenedKey(assistantKey);
    setAssistantFrom(from);
    setAssistantOpen(true);
  }, [assistantKey]);
  const foldAssistant = useCallback(() => setAssistantOpen(false), []);
  const goToAssistant = useCallback(() => {
    if (!assistant) return;
    setAssistantOpen(false);
    setOpenedKey(null);
    handleSwitchSession(assistant);
  }, [assistant, handleSwitchSession]);
  const assistantState = assistantStatus(asking, assistant
    ? globalSessions.find((s) => s.sessionId === assistant.sessionId && s.cwd === assistant.cwd)?.status : undefined);
  const assistantShown = assistantOpen && openedKey === assistantKey;
  const bubble = useMemo(() => (assistantKey ? <AssistantBubble state={assistantState} hidden={assistantShown} onOpen={openAssistant} /> : null),
    [assistantKey, assistantState, assistantShown, openAssistant]);

  // A new chat got its session id: record it on the open chat (same key — no remount)
  // and on the history entry, so Back/Forward or a reload of state lands on the session
  // rather than on another blank chat.
  const handleSessionStarted = useCallback((sessionId: string) => {
    const cur = activeRef.current;
    if (!cur || cur.sessionId) return;
    const next = { ...cur, sessionId };
    setActive(next);
    if (pushedRef.current) writeChatEntry(next);
  }, [writeChatEntry]);

  // Escape hatch: remember the choice so boot.js stops auto-redirecting, then
  // navigate to the desktop workspace. The workspace's narrow-screen "Mobile"
  // button leads back, and boot.js forgets the choice on landing here.
  const handleUseDesktop = useCallback(() => {
    try { localStorage.setItem('cockpit-force-desktop', '1'); } catch { /* ignore */ }
    window.location.href = '/';
  }, []);

  // Deep-linked straight into a chat: seed a chat history entry above the boot
  // entry so the system Back returns to the list rather than unloading the page.
  useEffect(() => {
    if (initialCwd && initialSessionId) {
      const current: unknown = window.history.state;
      const seeded = seededChatState(current, { cwd: initialCwd, sessionId: initialSessionId, key: sessionKey(initialCwd, initialSessionId) });
      // A reload comes back to the chat's own entry: another on top would make Back land on the chat again.
      if (isChatEntry(current)) window.history.replaceState(seeded, '');
      else window.history.pushState(seeded, '');
      pushedRef.current = true;
    }
  }, [initialCwd, initialSessionId]);

  // System Back/Forward button (and our own history.back()) → reconcile the page
  // to the history entry. Idempotent with enter/exitChat's optimistic updates.
  useEffect(() => {
    const onPop = (e: PopStateEvent) => {
      // An overlay just popped off a chat entry that went stale under it.
      const pending = pendingChatRef.current;
      if (pending && !overlayEntryOnTop()) {
        pendingChatRef.current = null;
        if ((e.state as Record<string, unknown> | null)?.[CHAT_MARKER]) {
          window.history.replaceState({ [CHAT_MARKER]: pending }, '');
          setShowChat(true);
          pushedRef.current = true;
          return;
        }
      }
      const s = (e.state as Record<string, OpenSession> | null)?.[CHAT_MARKER];
      if (s) {
        // Keep the mounted chat when the entry is the one already open (same key);
        // entries written before keys existed fall back to cwd+session identity.
        const key = s.key ?? (s.sessionId ? sessionKey(s.cwd, s.sessionId) : `${s.cwd}-new-${++newChatSeq}`);
        setActive((cur) => (cur && cur.key === key ? cur : { ...s, key }));
        setShowChat(true);
        pushedRef.current = true;
      } else {
        setShowChat(false);
        pushedRef.current = false;
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  // Track the page width (one page = container width) for px-accurate panning.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) setPageWidth(entry.contentRect.width);
    });
    setPageWidth(el.clientWidth);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Some Android WebView shells lose native scrolling for the whole page.
  useEffect(() => attachScrollRescue((report) => { void BrowserRuntime.runPromiseExit(reportScrollFreeze(report)); }), []);

  // Touch swipe — bound natively (passive:false) so touchmove.preventDefault()
  // actually suppresses the browser's horizontal back-gesture + scroll chaining.
  useEffect(() => {
    const el = containerRef.current;
    const track = trackRef.current;
    if (!el) return;
    let startX = 0;
    let startY = 0;
    // 'x': the touch began in a horizontal scroller — hands off for this gesture.
    let dir: '?' | 'h' | 'v' | 'x' = '?';

    const onStart = (e: TouchEvent) => {
      if (e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      dir = horizontalScrollerFrom(e.target, el) ? 'x' : '?';
    };
    const onMove = (e: TouchEvent) => {
      if (dir === 'v' || dir === 'x' || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (dir === '?') {
        if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
        // Lock axis on first decisive move. Vertical → let the page scroll natively.
        dir = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
        if (dir !== 'h') return;
        // Follow the finger 1:1 — no snap transition while dragging.
        if (track) track.style.transition = 'none';
      }
      e.preventDefault();
      const W = pageWidthRef.current || el.clientWidth;
      const canChat = !!activeRef.current;
      let off = dx;
      if (!showChatRef.current) {
        // On the list: only a leftward drag toward the chat, and only if one exists.
        if (off > 0 || !canChat) off = 0;
        if (off < -W) off = -W;
      } else {
        // On the chat: only a rightward drag back toward the list.
        if (off < 0) off = 0;
        if (off > W) off = W;
      }
      if (track) track.style.transform = `translateX(${(showChatRef.current ? -W : 0) + off}px)`;
    };
    const onEnd = (e: TouchEvent) => {
      if (dir !== 'h') { dir = '?'; return; }
      const W = pageWidthRef.current || el.clientWidth;
      const dx = (e.changedTouches[0]?.clientX ?? startX) - startX;
      const threshold = W * COMMIT_FRACTION;
      let toChat = showChatRef.current;
      if (!showChatRef.current) {
        if (dx < -threshold && activeRef.current) toChat = true;
      } else if (dx > threshold) {
        toChat = false;
      }
      // Animate from where the finger left the track to the settled page. Set
      // here rather than left to the re-render: a cancelled swipe changes no
      // state, so React would never rewrite the dragged transform.
      if (track) {
        track.style.transition = TRACK_TRANSITION;
        track.style.transform = `translateX(${toChat ? -W : 0}px)`;
      }
      if (toChat !== showChatRef.current) {
        if (toChat) enterChat();
        else exitChat();
      }
      dir = '?';
    };

    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd, { passive: true });
    el.addEventListener('touchcancel', onEnd, { passive: true });
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
  }, [enterChat, exitChat]);

  // Defensive scroll guard (belt to overflow-clip's suspenders): positioning is
  // transform-only, so any non-zero scrollLeft on the track container is pollution
  // (e.g. a scrollIntoView from chat content racing the 220ms page-slide used to
  // scroll the old overflow-hidden box and leave the chat half off-screen). With
  // overflow-clip the box is no longer a scroll container, but keep the reset in
  // case the overflow style ever regresses — same guard as SwipeablePages.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onScroll = () => {
      if (el.scrollLeft !== 0) el.scrollLeft = 0;
    };
    el.addEventListener('scroll', onScroll);
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  // Track transform: settle at page 0 (list) or -pageWidth (chat). The live drag
  // offset never passes through here (see trackRef).
  // The container uses overflow-clip (NOT hidden) — a clipped box is not a scroll
  // container, so scrollIntoView can never inject a phantom scrollLeft that would
  // shift the track.
  const tx = showChat ? -pageWidth : 0;

  return (
    <div
      ref={containerRef}
      // Sets the 16px root of the phone UI (globals.css).
      data-mobile-app
      className="relative h-[100dvh] w-full overflow-clip"
      style={{ overscrollBehaviorX: 'none', touchAction: 'pan-y' }}
    >
      <div
        ref={trackRef}
        className="flex h-full"
        style={{
          width: '200%',
          transform: pageWidth
            ? `translateX(${tx}px)`
            : showChat
              ? 'translateX(-50%)'
              : 'translateX(0)',
          transition: TRACK_TRANSITION,
          willChange: 'transform',
        }}
      >
        <div className="h-full w-1/2 overflow-hidden">
          <MobileSessionList onOpen={handleOpen} onUseDesktop={handleUseDesktop} sessions={globalSessions} now={globalNow} bubble={bubble} />
        </div>
        <div className="h-full w-1/2 overflow-hidden">
          {active && (
            <MobileChat
              key={active.key}
              promptSuggestions={promptSuggestions}
              cwd={active.cwd}
              initialSessionId={active.sessionId}
              initialEngine={active.engine}
              initialTitle={active.title}
              onBack={exitChat}
              onNewChat={handleNewChat}
              onSessionStarted={handleSessionStarted}
              onOpenSession={handleSwitchSession}
              globalSessions={globalSessions}
              isActive={showChat}
              bubble={bubble}
            />
          )}
        </div>
      </div>
      {assistant && openedKey === assistantKey && (
        <MobileAssistantPopup key={assistantKey} session={assistant} open={assistantOpen} from={assistantFrom} state={assistantState} globalSessions={globalSessions} onFold={foldAssistant} onGoToSession={goToAssistant} />
      )}
    </div>
  );
}
