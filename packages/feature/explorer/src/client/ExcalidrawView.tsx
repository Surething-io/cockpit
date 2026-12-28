'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EmptyState, ErrorNotice } from '@cockpit/shared-ui';
import { clampZoom, fitZoom, parseExcalidrawScene, type ExcalidrawRenderer } from './excalidrawScene';

const ZOOM_STEP = 1.2;
/** Space around the drawing, both sides together (matches the p-4 below). */
const PADDING = 32;
const BUTTON = 'px-1.5 py-0.5 rounded hover:bg-hover transition-colors';

const isDark = () =>
  document.documentElement.classList.contains('dark') || document.body.classList.contains('dark');

/** The drawing's colours are converted per theme, so a theme switch has to draw it again. */
function useDarkTheme(): boolean {
  const [dark, setDark] = useState(isDark);
  useEffect(() => {
    const observer = new MutationObserver(() => setDark(isDark()));
    for (const el of [document.documentElement, document.body]) {
      observer.observe(el, { attributes: true, attributeFilter: ['class'] });
    }
    return () => observer.disconnect();
  }, []);
  return dark;
}

type DrawState =
  | { kind: 'loading' }
  | { kind: 'ready'; svg: SVGSVGElement; width: number; height: number }
  | { kind: 'error'; message: string };

export interface ExcalidrawViewProps {
  content: string;
  /** Supplies the drawing code, loaded on first use. Must be referentially stable. */
  loadRenderer: () => Promise<ExcalidrawRenderer>;
  className?: string;
  /** One host button in the toolbar (the file viewer's "Raw"). */
  action?: { label: string; onClick: () => void };
}

/** Read-only Excalidraw drawing: fits the panel, scrolls when zoomed, Ctrl/Cmd + wheel zooms. */
export function ExcalidrawView({ content, loadRenderer, className = '', action }: ExcalidrawViewProps) {
  const { t } = useTranslation();
  const dark = useDarkTheme();
  const scene = useMemo(() => parseExcalidrawScene(content), [content]);
  const isEmpty = scene?.elements.length === 0;

  const [draw, setDraw] = useState<DrawState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const [view, setView] = useState({ width: 0, height: 0 });
  const scrollRef = useRef<HTMLDivElement>(null);
  const drawingRef = useRef<HTMLDivElement>(null);

  // The previous drawing stays up while a new one is prepared, so a file that
  // changes on disk or a theme switch does not flash.
  useEffect(() => {
    if (!scene || isEmpty) return;
    let alive = true;
    loadRenderer()
      .then((render) => render(scene, dark ? 'dark' : 'light'))
      .then((svg) => {
        if (!alive) return;
        const { width, height } = svg.viewBox.baseVal;
        svg.setAttribute('width', '100%');
        svg.setAttribute('height', '100%');
        setDraw({ kind: 'ready', svg, width, height });
      })
      .catch((error: unknown) => {
        if (alive) setDraw({ kind: 'error', message: error instanceof Error ? error.message : String(error) });
      });
    return () => { alive = false; };
  }, [scene, isEmpty, dark, loadRenderer, attempt]);

  const ready = draw.kind === 'ready' && !!scene && !isEmpty ? draw : null;
  const svg = ready?.svg;
  useLayoutEffect(() => {
    if (svg) drawingRef.current?.replaceChildren(svg);
  }, [svg]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    // offset size, not client size: scrollbars coming and going must not change the fit.
    const update = () => setView({ width: el.offsetWidth - PADDING, height: el.offsetHeight - PADDING });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const scale = zoom === 'fit' ? (ready ? fitZoom(ready, view) : 1) : zoom;
  const scaleRef = useRef(scale);
  /** Point of the drawing (0..1) to keep under a point of the viewport across a zoom. */
  const anchorRef = useRef<{ fx: number; fy: number; clientX: number; clientY: number } | null>(null);

  const zoomBy = useCallback((factor: number, at?: { clientX: number; clientY: number }) => {
    const box = drawingRef.current?.getBoundingClientRect();
    const port = scrollRef.current?.getBoundingClientRect();
    if (!box?.width || !box.height || !port) return;
    const clientX = at?.clientX ?? port.left + port.width / 2;
    const clientY = at?.clientY ?? port.top + port.height / 2;
    anchorRef.current = { fx: (clientX - box.left) / box.width, fy: (clientY - box.top) / box.height, clientX, clientY };
    setZoom(clampZoom(scaleRef.current * factor));
  }, []);

  useLayoutEffect(() => {
    scaleRef.current = scale;
    const anchor = anchorRef.current;
    anchorRef.current = null;
    const box = drawingRef.current?.getBoundingClientRect();
    if (!anchor || !box || !scrollRef.current) return;
    scrollRef.current.scrollLeft += box.left + anchor.fx * box.width - anchor.clientX;
    scrollRef.current.scrollTop += box.top + anchor.fy * box.height - anchor.clientY;
  }, [scale]);

  // Native listener: React's wheel handler is passive and could not stop the page zoom.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      // Capped so one mouse notch is a step, while a trackpad pinch stays continuous.
      zoomBy(Math.exp(-Math.max(-20, Math.min(20, e.deltaY)) / 100), e);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomBy]);

  const retry = useCallback(() => {
    setDraw({ kind: 'loading' });
    setAttempt((n) => n + 1);
  }, []);

  return (
    <div className={`flex flex-col bg-background ${className}`}>
      <div className="flex flex-shrink-0 items-center gap-1 px-3 py-1.5 border-b border-border text-muted-foreground text-xs select-none">
        <button type="button" onClick={() => zoomBy(1 / ZOOM_STEP)} disabled={!ready} className={BUTTON} title={t('excalidraw.zoomOut')} aria-label={t('excalidraw.zoomOut')}>−</button>
        <span className="min-w-[3rem] text-center tabular-nums">{ready ? `${Math.round(scale * 100)}%` : '—'}</span>
        <button type="button" onClick={() => zoomBy(ZOOM_STEP)} disabled={!ready} className={BUTTON} title={t('excalidraw.zoomIn')} aria-label={t('excalidraw.zoomIn')}>+</button>
        <button type="button" onClick={() => setZoom('fit')} disabled={!ready} className={BUTTON}>{t('excalidraw.fit')}</button>
        {action && <button type="button" onClick={action.onClick} className={BUTTON}>{action.label}</button>}
      </div>
      <div ref={scrollRef} className="relative flex-1 min-h-0 overflow-auto">
        {!scene ? (
          <ErrorNotice className="m-4" title={t('excalidraw.invalid')} detail={t('excalidraw.invalidDetail')} />
        ) : isEmpty ? (
          <EmptyState className="h-full" title={t('excalidraw.empty')} />
        ) : draw.kind === 'error' ? (
          <ErrorNotice className="m-4" title={t('excalidraw.loadFailed')} detail={draw.message} onRetry={retry} />
        ) : !ready ? (
          <div className="h-full flex items-center justify-center">
            <span className="inline-block w-6 h-6 border-2 border-brand border-t-transparent rounded-full animate-spin" />
          </div>
        ) : (
          // Auto margins centre a small drawing yet leave a large one's left and top edge reachable.
          <div className="flex w-max min-w-full min-h-full p-4">
            <div ref={drawingRef} className="m-auto flex-shrink-0" style={{ width: ready.width * scale, height: ready.height * scale }} />
          </div>
        )}
      </div>
    </div>
  );
}
