'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ToolbarRenderer,
  type ToolbarData,
  AddCommentInput,
  SendToAIInput,
  useAIBridge,
} from '@cockpit/shared-ui';
import { injectBashSdk, resolveBashCwd, toLocalAppUrl, canResolveAbsolute } from '@cockpit/shared-utils';
import {
  useComments,
  fetchAllCommentsWithCode,
  clearAllComments,
  buildAIMessage,
  sendReferenceToAI,
  type CodeReference,
} from '@cockpit/feature-comments';
import i18n from '@cockpit/shared-i18n';

interface HtmlAppFrameProps {
  /** Raw HTML source. Optional: only used by the srcDoc fallback (relative
   *  filePath + no cwd). URL mode (absolute path) serves off disk and ignores it. */
  content?: string;
  /** File path — used as a React key so the iframe reloads on file switch */
  filePath: string;
  /** Anchor to open the page at, with its `#`. URL mode only. */
  hash?: string;
  /** Project root. When provided, enables the selection toolbar
   *  (add comment / send to AI / search) over the rendered page.
   *  Omit for plain preview (e.g. commit detail panel). */
  cwd?: string;
  /** Hands the selected text to project-wide content search. The search
   *  button is only rendered when this is provided (host convention). */
  onContentSearch?: (query: string) => void;
  /** Optional caller-controlled nonce for remounting the iframe. */
  reloadKey?: number;
}

/**
 * Runtime frame for local HTML documents and registered HTML apps. Some callers
 * expose it behind a Preview toggle/modal, but this component is the executable
 * same-origin iframe that actually runs the document.
 *
 * Renders via `src="/apps/local/<abs>"` (a real same-origin URL served off
 * disk), so the page behaves like a static site — relative sibling js/css,
 * images and CDN refs all resolve, and multi-file pages work. Only when no
 * absolute path is derivable (relative filePath + no cwd) does it fall back to
 * inline `srcDoc` (single-file only).
 *
 * SECURITY MODEL — state it plainly: PREVIEWING ANY LOCAL .html RUNS ARBITRARY
 * SHELL COMMANDS ON THIS MACHINE, at the previewed page's discretion. There is
 * no sandbox attribute on this iframe (matching the console browser bubble) and
 * no injection marker; every previewed document gets the bash SDK. Even without
 * injection it could reach /ws/bash itself, since it is same-origin — so the
 * only real gate is the same-origin check on that upgrade (src/lib/wsServer.ts).
 *
 * What keeps that acceptable is the ENTRY POINT, not this component: rendering a
 * preview is always an explicit user gesture (a Preview button/toggle, opening a
 * modal). Nothing auto-previews HTML — the Explorer file browser shows source
 * for .html until the user clicks Preview. Callers that render UNREVIEWED
 * content (e.g. a .html out of a git diff) are therefore making a real trust
 * decision on the user's behalf, and should say so at their own call site.
 *
 * Note the cost of having no sandbox: the page can navigate the whole Cockpit
 * window away (`top.location`, `<a target="_top">`) and trigger downloads. That
 * was a deliberate trade for consistency with the console bubble and for making
 * ordinary web idioms (forms, alert/confirm, window.open) work.
 *
 * Selection toolbar: relies on the iframe being same-origin, so the host can
 * listen inside its document and read the selection. Rendered DOM has no
 * mapping back to source lines, so comments are anchored by the selected-text
 * snapshot (range 0-0) — same model as chat-bubble comments: no in-preview
 * markers, the comment carries the quoted text and shows up in the comments
 * list modal. If the previewed page's own JS swallows mouse events or clears
 * the selection, the toolbar simply won't appear on that page (accepted edge).
 */
export function HtmlAppFrame({ content, filePath, hash = '', cwd, onContentSearch, reloadKey = 0 }: HtmlAppFrameProps) {
  const aiBridge = useAIBridge();
  // Rendering this frame is always behind a user gesture → always trusted.
  // Selection toolbar just needs a project cwd to anchor comments against.
  const commentsEnabled = !!cwd;

  // How to render the page:
  //  - PRIMARY (mode 'url'): serve the file through /apps/local so it behaves
  //    like a real static site — relative sibling js/css, images and CDN refs
  //    all resolve (a srcDoc document has no base URL and can't). The window.
  //    cockpit bash SDK is injected server-side by the /apps route.
  //  - FALLBACK (mode 'srcdoc'): only when no absolute path is derivable
  //    (relative filePath + no cwd). Inline the content with the SDK injected
  //    client-side; single-file only, but keeps preview working.
  // Injection is unconditional in both modes, matching the /apps route: there
  // is no marker to check, so the two paths cannot disagree. (They briefly
  // gated on a meta tag, but url mode reads the file from disk while srcdoc
  // mode gets `content` — a diff/history buffer that may differ from disk — so
  // "same predicate" would still have produced different answers per path.)
  const renderSource = useMemo((): { mode: 'url'; url: string } | { mode: 'srcdoc'; html: string } => {
    if (canResolveAbsolute(filePath, cwd)) {
      return { mode: 'url', url: toLocalAppUrl(filePath, cwd) + hash };
    }
    const html = content ?? '';
    if (typeof window === 'undefined') return { mode: 'srcdoc', html };
    const dir = resolveBashCwd(filePath, cwd);
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${wsProto}//${window.location.host}/ws/bash?cwd=${encodeURIComponent(dir)}`;
    return { mode: 'srcdoc', html: injectBashSdk(html, { cwd: dir, wsUrl }) };
  }, [content, filePath, hash, cwd]);
  const { addComment, refresh: refreshComments } = useComments({ cwd: cwd || '', filePath });

  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const floatingToolbarRef = useRef<ToolbarData | null>(null);
  const bumpToolbarRef = useRef<() => void>(() => {});

  const [commentInput, setCommentInput] = useState<{ x: number; y: number; text: string } | null>(null);
  const [sendAIInput, setSendAIInput] = useState<{ x: number; y: number; text: string } | null>(null);

  // The iframe listeners are attached once per document load, so they read
  // open-card state through a ref instead of a (stale) closure.
  const cardOpenRef = useRef(false);
  useEffect(() => {
    cardOpenRef.current = !!(commentInput || sendAIInput);
  }, [commentInput, sendAIInput]);

  const clearToolbar = useCallback(() => {
    if (floatingToolbarRef.current) {
      floatingToolbarRef.current = null;
      bumpToolbarRef.current();
    }
  }, []);

  // Attach selection listeners to the iframe document. Re-runs on every
  // load (srcDoc change / file switch replaces the document; listeners on
  // the old document die with it).
  const handleIframeLoad = useCallback(() => {
    const iframe = iframeRef.current;
    // Push the host's current (resolved) theme and language to the just-loaded
    // document, exactly as the console browser bubble does. Both are ONE-SHOT
    // pushes the injected SDK parks as state; later changes arrive via the
    // global THEME_CHANGE / cockpit:language-change broadcasts (ThemeProvider /
    // I18nProvider). Without this the SDK's own chrome — the theme toggle, the
    // bash call log — had no idea what Cockpit's theme was in THIS surface and
    // fell back to the OS preference, so the same app looked right in the
    // console bubble and wrong in the Explorer preview.
    const win = iframe?.contentWindow;
    if (win) {
      const dark = document.documentElement.classList.contains('dark');
      win.postMessage({ type: 'THEME_CHANGE', theme: dark ? 'dark' : 'light' }, '*');
      win.postMessage({ type: 'cockpit:language-change', lang: i18n.language }, '*');
    }

    if (!commentsEnabled) return;
    const doc = iframe?.contentDocument;
    if (!iframe || !doc) return;

    const handleMouseUp = (e: MouseEvent) => {
      if (cardOpenRef.current) return;
      const sel = iframe.contentWindow?.getSelection();
      const text = sel && !sel.isCollapsed ? sel.toString().trim() : '';
      if (!text) {
        clearToolbar();
        return;
      }
      // Event coords are in iframe viewport space → shift by the iframe's
      // position to get host client coords (what the toolbar expects).
      const rect = iframe.getBoundingClientRect();
      floatingToolbarRef.current = {
        x: rect.left + e.clientX,
        y: rect.top + e.clientY,
        range: { start: 0, end: 0 },
        selectedText: text,
        lineSnapshot: text,
      };
      bumpToolbarRef.current();
    };
    // The toolbar and input cards live in the host overlay — a mousedown
    // inside the iframe can never hit them, so it's always safe to dismiss
    // both here. (The cards' own click-outside handler listens on the HOST
    // document; clicks inside the iframe don't reach it, so without this
    // the cards would ignore clicks on the previewed page.)
    const handleMouseDown = () => {
      clearToolbar();
      setCommentInput(null);
      setSendAIInput(null);
    };
    // Iframe-internal scrolling invalidates the stored coords.
    const handleScroll = () => clearToolbar();

    doc.addEventListener('mouseup', handleMouseUp);
    doc.addEventListener('mousedown', handleMouseDown);
    doc.addEventListener('scroll', handleScroll, { capture: true, passive: true });
  }, [commentsEnabled, clearToolbar]);

  // ---- Toolbar actions ----

  const handleAddComment = useCallback(() => {
    const tb = floatingToolbarRef.current;
    if (!tb) return;
    setCommentInput({ x: tb.x, y: tb.y, text: tb.selectedText });
    clearToolbar();
    iframeRef.current?.contentWindow?.getSelection()?.removeAllRanges();
  }, [clearToolbar]);

  const handleToolbarSendToAI = useCallback(() => {
    const tb = floatingToolbarRef.current;
    if (!tb) return;
    setSendAIInput({ x: tb.x, y: tb.y, text: tb.selectedText });
    clearToolbar();
    iframeRef.current?.contentWindow?.getSelection()?.removeAllRanges();
  }, [clearToolbar]);

  // One-click explain — no question card, and not routed through
  // sendSelectionToAI (that one also ships and wipes the comment stack).
  // Snapshot-anchored like the comments here: real file path, no line range,
  // and the RENDERED text rather than the HTML source that produced it.
  const handleToolbarExplain = useCallback(() => {
    const tb = floatingToolbarRef.current;
    if (!tb || !aiBridge) return;
    clearToolbar();
    iframeRef.current?.contentWindow?.getSelection()?.removeAllRanges();
    sendReferenceToAI(
      aiBridge.sendMessage,
      { filePath, startLine: 0, endLine: 0, codeContent: tb.selectedText },
      i18n.t('explain.selectionMessage'),
    );
  }, [aiBridge, filePath, clearToolbar]);

  const handleSearch = useCallback(() => {
    const tb = floatingToolbarRef.current;
    if (!tb || !onContentSearch) return;
    const query = tb.selectedText.trim();
    clearToolbar();
    iframeRef.current?.contentWindow?.getSelection()?.removeAllRanges();
    if (query) onContentSearch(query);
  }, [onContentSearch, clearToolbar]);

  // ---- Submit paths ----

  // Comments anchor by selected-text snapshot: range 0-0 under the real
  // file path (fetchAllCommentsWithCode uses selectedText directly).
  const handleCommentSubmit = useCallback(async (commentContent: string) => {
    if (!commentInput) return;
    await addComment(0, 0, commentContent, commentInput.text);
    setCommentInput(null);
  }, [commentInput, addComment]);

  // Shared send-to-AI orchestration for both entries (standalone SendToAI
  // card / comment card button) — all historical comments + the current
  // selection go out as one message, then the comment stack is cleared.
  const sendSelectionToAI = useCallback(async (selectedText: string, question: string) => {
    if (!aiBridge || !cwd) return;
    try {
      const allComments = await fetchAllCommentsWithCode(cwd);
      const references: CodeReference[] = allComments.map((c) => ({
        filePath: c.filePath,
        startLine: c.startLine,
        endLine: c.endLine,
        codeContent: c.codeContent,
        note: c.content || undefined,
      }));
      references.push({
        filePath,
        startLine: 0,
        endLine: 0,
        codeContent: selectedText,
      });
      const message = buildAIMessage(references, question);
      aiBridge.sendMessage(message);
      await clearAllComments(cwd);
      refreshComments();
    } catch (err) {
      console.error('[HtmlAppFrame] send to AI failed:', err);
    }
  }, [aiBridge, cwd, filePath, refreshComments]);

  // Both cards close themselves on submit — deliberately NO trailing state
  // reset after the async send (a late set(null) could clobber a card the
  // user opened in the meantime).
  const handleSendAISubmit = useCallback((question: string) => {
    if (!sendAIInput) return;
    void sendSelectionToAI(sendAIInput.text, question);
  }, [sendAIInput, sendSelectionToAI]);

  const handleCommentSendToAI = useCallback((question: string) => {
    if (!commentInput) return;
    void sendSelectionToAI(commentInput.text, question);
  }, [commentInput, sendSelectionToAI]);

  return (
    <div ref={setContainer} className="relative h-full w-full bg-white">
      <iframe
        ref={iframeRef}
        key={`${filePath}:${reloadKey}`}
        {...(renderSource.mode === 'url'
          ? { src: renderSource.url }
          : { srcDoc: renderSource.html })}
        title={filePath}
        // No sandbox — deliberately matching the console browser bubble, which
        // has never set one. `allow-scripts allow-same-origin` was never a
        // security boundary anyway (a same-origin frame can strip its own
        // sandbox attribute via parent.document, and the page is handed
        // cockpit.bash = arbitrary shell regardless); all it did was silently
        // break ordinary web idioms — forms, alert/confirm, downloads,
        // window.open — in this surface but not the other, so the same app
        // behaved differently depending on where the user opened it.
        // The real gate is the same-origin check on the /ws/bash upgrade.
        className="h-full w-full border-0"
        onLoad={handleIframeLoad}
      />

      {/* Selection toolbar + input cards, overlaid on the host side */}
      {commentsEnabled && container && (
        <>
          <ToolbarRenderer
            floatingToolbarRef={floatingToolbarRef}
            bumpRef={bumpToolbarRef}
            container={container}
            onAddComment={handleAddComment}
            onSendToAI={handleToolbarSendToAI}
            onSearch={onContentSearch ? handleSearch : undefined}
            onExplain={aiBridge ? handleToolbarExplain : undefined}
            isChatLoading={aiBridge?.isLoading}
          />
          {commentInput && (
            <AddCommentInput
              x={commentInput.x}
              y={commentInput.y}
              range={{ start: 0, end: 0 }}
              filePath={filePath}
              lineSnapshot={commentInput.text}
              container={container}
              onSubmit={handleCommentSubmit}
              onSendToAI={aiBridge ? handleCommentSendToAI : undefined}
              onClose={() => setCommentInput(null)}
              isChatLoading={aiBridge?.isLoading}
            />
          )}
          {sendAIInput && (
            <SendToAIInput
              x={sendAIInput.x}
              y={sendAIInput.y}
              range={{ start: 0, end: 0 }}
              filePath={filePath}
              lineSnapshot={sendAIInput.text}
              container={container}
              onSubmit={handleSendAISubmit}
              onClose={() => setSendAIInput(null)}
              isChatLoading={aiBridge?.isLoading}
            />
          )}
        </>
      )}
    </div>
  );
}

export default HtmlAppFrame;
