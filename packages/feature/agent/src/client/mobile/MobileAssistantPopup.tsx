'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { ExternalLink, Minus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useHistoryBackClose } from '@cockpit/shared-ui';
import { AssistantIcon } from '../AssistantIcon';
import type { GlobalSession } from '../GlobalSessionMonitor';
import type { AssistantSession, AssistantStatus } from '../../shared/assistant';
import { ASSISTANT_BUBBLE, AssistantBubbleMark } from '../AssistantBubbleMark';
import { type BubbleAnchor, PHONE_BUBBLE, PHONE_BUBBLE_EDGE } from './bubblePlace';
import { MobileChat } from './MobileChat';

const GAP = 8;
/** Right of the popup: the bubble's own column, so it stays in sight at whatever height it was left. */
const COLUMN = PHONE_BUBBLE_EDGE + PHONE_BUBBLE + GAP;
const HEADER_BUTTON = 'flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground active:bg-active';

/**
 * The assistant's session in a popup over the page being read (PDR-0007). The page stays in sight
 * around it, its composer too, and the popup stands beside the bubble that opened it: the assistant is
 * reached from anywhere, not another page to go to. Folded it stays mounted, and only invisible, so
 * its draft and its place in the transcript are kept.
 */
export function MobileAssistantPopup({ session, open, from, state, globalSessions, onFold, onGoToSession }: {
  session: AssistantSession;
  open: boolean;
  /** Where the bubble was tapped; kept while folded, or the transcript would be laid out anew. */
  from: BubbleAnchor;
  state: AssistantStatus | null;
  globalSessions: GlobalSession[];
  onFold: () => void;
  onGoToSession: () => void;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const scrim = useRef<HTMLDivElement>(null);
  useHistoryBackClose(onFold, open);

  // Drags in here are not the page swipe's (MobileApp), which listens natively further up.
  useEffect(() => {
    const el = ref.current!;
    const keep = (e: TouchEvent) => e.stopPropagation();
    const touches = ['touchstart', 'touchmove', 'touchend', 'touchcancel'] as const;
    for (const type of touches) el.addEventListener(type, keep, { passive: true });
    return () => { for (const type of touches) el.removeEventListener(type, keep); };
  }, []);

  // The page dims gradually: dark at once, it flashed. The popup itself only appears: scaling or
  // fading a whole transcript, masked scroller and all, can flicker in an Android WebView.
  useLayoutEffect(() => {
    if (!open || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const dim = scrim.current!.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
    return () => dim.cancel();
  }, [open]);

  const header = useCallback((title: ReactNode) => (
    <div className="flex flex-shrink-0 items-center gap-1 border-b border-border py-1 pl-3 pr-1">
      <AssistantIcon className="mr-1 h-5 w-5 flex-shrink-0 text-brand" />
      <div className="min-w-0 flex-1 truncate text-sm font-medium">{title}</div>
      <button type="button" onClick={onGoToSession} aria-label={t('assistant.goToSession')} className={HEADER_BUTTON}><ExternalLink aria-hidden className="h-5 w-5" /></button>
      <button type="button" onClick={onFold} aria-label={t('assistant.fold')} className={HEADER_BUTTON}><Minus aria-hidden className="h-5 w-5" /></button>
    </div>
  ), [onGoToSession, onFold, t]);

  const live = globalSessions.find((s) => s.sessionId === session.sessionId && s.cwd === session.cwd);
  return (
    <div ref={ref} className={`absolute inset-0 z-50 ${open ? '' : 'pointer-events-none'}`}>
      <div ref={scrim} className={`absolute inset-0 bg-scrim transition-[opacity,visibility] duration-150 motion-reduce:transition-none ${open ? '' : 'invisible opacity-0'}`} onClick={onFold} />
      {/* Held at both ends, so that it shortens with the page when the keyboard opens. */}
      <div role="dialog" aria-modal={open} aria-label={t('assistant.title')} style={{ left: GAP, right: COLUMN, bottom: from.below + GAP }} className={`absolute top-[8%] overflow-hidden rounded-xl border border-border bg-card shadow-lv3 ${open ? '' : 'invisible'}`}>
        <MobileChat cwd={session.cwd} initialSessionId={session.sessionId} initialTitle={live?.title} popupHeader={header} globalSessions={globalSessions} isActive={open} />
      </div>
      {/* Over the page's own bubble until the fade ends, so that it neither dims nor blinks. */}
      <button
        type="button"
        onClick={onFold}
        aria-label={t('assistant.fold')}
        aria-expanded={open}
        style={{ width: PHONE_BUBBLE, height: PHONE_BUBBLE, right: PHONE_BUBBLE_EDGE, bottom: from.bottom }}
        className={`${ASSISTANT_BUBBLE} absolute transition-[visibility] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${open ? '' : 'invisible'}`}
      >
        <AssistantBubbleMark small state={state} />
      </button>
    </div>
  );
}
