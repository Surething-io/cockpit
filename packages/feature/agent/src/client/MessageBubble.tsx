'use client';

import { useState, useEffect, useMemo, useCallback, useContext, useRef, memo } from 'react';
import type { MouseEvent, ReactNode } from 'react';
import { isImeKey, Portal, copyTextToClipboard, toast, confirm as confirmDialog, useOverlayDismiss } from '@cockpit/shared-ui';
import { Copy, SquareTerminal, FileDiff, MessageCircleQuestion, Circle, Loader, CheckCircle2, MessageSquareDashed, CornerDownRight, GitBranch, MessageSquareQuote, Trash2, ArrowRightToLine, ArrowLeftToLine, ChevronDown, ChevronUp } from 'lucide-react';
import { ToolCallModal } from './ToolCallModal';
import { AskQuestionViewerModal } from './AskQuestionViewerModal';
import { DiffViewerModal, resolveDiffCalls } from './DiffViewerModal';
import { useMessageSnapshotChanges } from './useMessageSnapshotChanges';
import type { ChatMessage, MessageImage, ToolCallInfo } from './types';
import { isMutatingToolName } from '../shared/toolMutation';
// Tech debt: cross-package imports into the main shell.
//   - FileContextMenu: chat-adjacent code that hasn't migrated yet.
//   - MarkdownRenderer: a generic markdown renderer; candidate for shared-ui.
// Allowed by MODULES.md as transitional reverse imports.
import { HtmlPreviewModal, CsvPreviewModal, ExcalidrawPreviewModal, isHtmlFile, isImageFile, isCsvFile, fetchFileStat } from '@cockpit/feature-explorer';
import { parseSessionLink, splitSessionLinks } from '@cockpit/shared-utils/sessionLink';
import { shellWord } from '@cockpit/shared-utils/shellWord';
import { parseLocalServiceLink } from '@cockpit/shared-utils/localService';
import { openSessionLink } from './openSessionLink';
import { LocalServiceContext } from './LocalServiceHost';
import { MarkdownRenderer, SessionLinkChip } from '@cockpit/shared-ui';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { UserRequestCard } from './UserRequestCard';
import { Cause, Option } from 'effect';
import { MdPreviewModal } from './MdPreviewModal';
import { TextPreviewModal } from './TextPreviewModal';
import { readFileForPreview } from './effect/agentClient';
import { useTranslation } from 'react-i18next';
import { parseLocalFileLink, resolveHtmlLinkPath, getFilePreviewKind, resolveToolFilePreviewPath, type FilePreviewRequest } from './filePreview';
import { splitDecisionContext } from '../shared/decisionContext';
import { parseMessageOrigin } from '../shared/messageOrigin';
import { parseCommandPrompt, typedPromptText, type ParsedCommandPrompt } from '../shared/commandPrompt';
import { COMMAND_CHIP_CLASS } from './CommandTextarea';

// Migrated from src/components/project/MessageBubble.tsx.

interface ImageModalProps {
  image: MessageImage;
  onClose: () => void;
}

function base64ToBlob(data: string, type: string): Blob {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type });
}

function imageSrcToPngBlob(src: string): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        reject(new Error('Canvas is unavailable'));
        return;
      }
      ctx.drawImage(img, 0, 0);
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Could not encode image'));
      }, 'image/png');
    };
    img.onerror = () => reject(new Error('Could not load image'));
    img.src = src;
  });
}

function imageMimeTypeFromPath(filePath: string): string {
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.png') return 'image/png';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.svg') return 'image/svg+xml';
  if (ext === '.bmp') return 'image/bmp';
  if (ext === '.ico') return 'image/x-icon';
  if (ext === '.avif') return 'image/avif';
  return 'image/png';
}

async function writeImageToClipboard(blob: Blob, fallbackSrc: string) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
    throw new Error('Clipboard image write is unavailable');
  }

  try {
    await navigator.clipboard.write([
      new ClipboardItem({ [blob.type]: blob }),
    ]);
    return;
  } catch (error) {
    if (blob.type === 'image/png') throw error;
  }

  const pngBlob = await imageSrcToPngBlob(fallbackSrc);
  await navigator.clipboard.write([
    new ClipboardItem({ 'image/png': pngBlob }),
  ]);
}

/** A full-screen backdrop that closes on tap, left-edge swipe and phone system Back. */
function DismissibleScrim({ className, onClose, children }: { className: string; onClose: () => void; children: ReactNode }) {
  const overlayRef = useRef<HTMLDivElement>(null);
  useOverlayDismiss(overlayRef, onClose);
  return <div ref={overlayRef} className={className} onClick={onClose}>{children}</div>;
}

function ImageModal({ image, onClose }: ImageModalProps) {
  const { t } = useTranslation();
  // Phone: swipe right from the left edge / system Back = the ✕.
  const overlayRef = useRef<HTMLDivElement>(null);
  useOverlayDismiss(overlayRef, onClose);
  const src = `data:${image.media_type};base64,${image.data}`;

  const handleCopyImage = async (e: MouseEvent) => {
    e.stopPropagation();
    try {
      await writeImageToClipboard(base64ToBlob(image.data, image.media_type), src);
      toast(t('chat.copiedImage'), 'success');
    } catch {
      toast(t('common.copyFailed'), 'error');
    }
  };

  const modalContent = (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/80"
      onClick={onClose}
    >
      <div className="absolute top-4 right-4 flex items-center gap-2">
        <button
          type="button"
          onClick={handleCopyImage}
          className="w-10 h-10 flex items-center justify-center text-white/80 hover:text-white bg-black/40 hover:bg-black/60 rounded-full transition-colors"
          title={t('chat.copyImage')}
        >
          <Copy className="w-5 h-5" />
        </button>
        {/* Close button */}
        <button
          type="button"
          onClick={onClose}
          className="w-10 h-10 flex items-center justify-center text-white/80 hover:text-white bg-black/40 hover:bg-black/60 rounded-full transition-colors"
          title={t('common.close')}
        >
          <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      {/* Image */}
      <img
        src={src}
        alt={t('chat.imagePreview')}
        className="max-w-[90vw] max-h-[90dvh] object-contain"
        onClick={(e) => e.stopPropagation()}
      />
    </div>
  );

  return <Portal>{modalContent}</Portal>;
}

// Image file preview modal — serves raw bytes via <img src> pointing at
// /api/file?raw=true (absolute path). No content is pulled into the JS heap.
function ImageFilePreviewModal({ filePath, cwd, sessionId, onClose }: { filePath: string; cwd?: string; sessionId?: string | null; onClose: () => void }) {
  const { t } = useTranslation();
  // Phone: swipe right from the left edge / system Back = the ✕.
  const overlayRef = useRef<HTMLDivElement>(null);
  useOverlayDismiss(overlayRef, onClose);
  const [source, setSource] = useState<'file' | 'session'>('file');
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const fileSrc = `/api/file?path=${encodeURIComponent(filePath)}&raw=true`;
  const sessionSrc = cwd && sessionId
    ? `/api/session/image?${new URLSearchParams({ cwd, sessionId, path: filePath })}`
    : null;
  const src = source === 'session' && sessionSrc ? sessionSrc : fileSrc;

  const handleCopyImage = async (e: MouseEvent) => {
    e.stopPropagation();
    try {
      // Binary read, not a JSON endpoint: this pulls the raw image bytes for
      // the clipboard. There is no request/response field contract for a client
      // wrapper to enforce, and routing a Blob through the Effect JSON helpers
      // would only obscure it.
      // eslint-disable-next-line no-restricted-syntax
      const res = await fetch(src);
      if (!res.ok) throw new Error('Could not read image');
      const fetchedBlob = await res.blob();
      const blob = fetchedBlob.type
        ? fetchedBlob
        : new Blob([fetchedBlob], { type: imageMimeTypeFromPath(filePath) });
      await writeImageToClipboard(blob, src);
      toast(t('chat.copiedImage'), 'success');
    } catch {
      toast(t('common.copyFailed'), 'error');
    }
  };

  return (
    <Portal>
      <div ref={overlayRef} className="fixed inset-0 z-50 flex items-center justify-center bg-black/80" onClick={onClose}>
        <div className="absolute top-4 right-4 flex items-center gap-2">
          <button
            type="button"
            onClick={handleCopyImage}
            disabled={failed}
            className="w-10 h-10 flex items-center justify-center text-white/80 hover:text-white bg-black/40 hover:bg-black/60 rounded-full transition-colors"
            title={t('chat.copyImage')}
          >
            <Copy className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="w-10 h-10 flex items-center justify-center text-white/80 hover:text-white bg-black/40 hover:bg-black/60 rounded-full transition-colors"
            title={t('common.close')}
          >
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        {failed ? (
          <div role="alert" className="flex flex-col items-center gap-3 text-white" onClick={(e) => e.stopPropagation()}>
            <p>{t('chat.imageLoadFailed')}</p>
            <button type="button" className="rounded bg-white/15 px-4 py-2" onClick={() => {
              setSource('file');
              setFailed(false);
              setAttempt((value) => value + 1);
            }}>{t('common.retry')}</button>
          </div>
        ) : <img
          key={`${source}:${attempt}`}
          src={src}
          alt={filePath.split('/').pop()}
          className="max-w-[90vw] max-h-[90dvh] object-contain"
          onClick={(e) => e.stopPropagation()}
          onError={() => {
            if (source === 'file' && sessionSrc) setSource('session');
            else setFailed(true);
          }}
        />}
      </div>
    </Portal>
  );
}

interface MessageBubbleProps {
  message: ChatMessage;
  snapshotsEnabled?: boolean;
  cwd?: string;
  sessionId?: string | null;
  /**
   * Branch a new session off this message. `scope` picks how much comes along:
   * 'prefix' keeps the conversation up to this turn, 'single' keeps only this turn.
   */
  onFork?: (messageId: string, scope: 'prefix' | 'single') => void;
  /** Permanently remove the complete question/answer turn containing this bubble. */
  onDeleteTurn?: (messageId: string) => Promise<void> | void;
  /**
   * Whether a new session can be created in this engine's transcript store at all
   * (false for codex, whose CLI owns the store). A boolean rather than the engine itself,
   * so this memoized component keeps stable props.
   */
  forkSupported?: boolean;
  /**
   * Side-by-side: send this message's text to the other column, which starts a
   * run there immediately. Stable identity (see Chat), so it does not defeat
   * this component's memo.
   */
  onSendToPeer?: (content: string) => void;
  /**
   * Which side the other column is on, so the button can point an arrow at it.
   * Undefined outside side-by-side, and that is what hides the button: a
   * message has nowhere to be forwarded to when there is only one column.
   */
  peerSide?: 'left' | 'right';
  /** Plan mode: approve the plan card → turn off plan mode and resend to execute */
  onApprovePlan?: () => void;
  /** Disable the approve button while a run is streaming (no concurrent send) */
  isLoading?: boolean;
  /** Selected text → project-wide search (threads into the HTML preview toolbar) */
  onContentSearch?: (query: string) => void;
  /**
   * Show all file changes for this message in the Explorer panel (panel 2) and
   * auto-swipe there. When omitted (e.g. inside SubagentTranscriptModal, which
   * has no second panel), the button falls back to a local full-screen modal.
   */
  onShowFileDiff?: (messageId: string, toolCalls: ToolCallInfo[], cwd?: string, sessionId?: string, live?: boolean) => void;
  /**
   * Suppress every control that opens a window ON TOP of the app — diff viewer,
   * file / image previews, subagent + workflow transcripts, tool input/result
   * viewers. In-place controls (expand/collapse, copy) are untouched.
   *
   * For a host that is itself an overlay and cannot sanely stack another one
   * above itself: the scheduled-task board (z-[70]) renders these bubbles in a
   * read-only pane, and every one of those Portals lands on <body> at z-50 —
   * i.e. BEHIND the board that opened it.
   */
  disableOverlays?: boolean;
  /** AI reply Markdown local-file link → Explorer tree + optional line jump. */
  onOpenFileLink?: (target: { path: string; lineNumber?: number }) => void;
}

// Threshold for collapsing tool calls — any tool call (≥1) renders inside a collapsible header,
// so special operation entries (AskUserQuestion / FileDiff) on the header are always reachable.
const TOOL_CALLS_COLLAPSE_THRESHOLD = 0;

/**
 * One text segment of an assistant turn.
 *
 * `isAside` marks mid-turn narration — a segment the model emitted before going
 * back to tool calls ("Both red. Now the fixes."), as opposed to the turn's
 * actual answer, which is always the final segment. Without the distinction a
 * turn reads as one uninterrupted monologue with no way to tell the running
 * commentary from the conclusion.
 *
 * memo'd, and this matters more than the usual reason: a turn now renders one
 * row per segment, so a streaming delta re-renders ONLY the trailing row. The
 * old single-blob renderer re-parsed the whole turn's markdown on every token.
 */
const TextPartRow = memo(function TextPartRow({
  text,
  isAside,
  isUser,
  isStreaming,
  onOpenFileLink,
  onPreviewFile,
  cwd,
}: {
  text: string;
  isAside: boolean;
  isUser: boolean;
  isStreaming: boolean;
  onOpenFileLink?: (target: { path: string; lineNumber?: number }) => void;
  /** Absolute path → this message's own preview modal (the tool-call doc chips' target). */
  onPreviewFile?: (path: string, source: 'reply' | 'link') => void;
  cwd?: string;
}) {
  const { t } = useTranslation();

  const handleFileLinkClick = useMemo(() => {
    if (isUser || (!onOpenFileLink && !onPreviewFile)) return undefined;

    /**
     * A file outside the tab's project can't go to the Explorer: that tree is
     * hard-rooted at cwd and the server's `resolveSafePath` refuses to escape
     * it. It can go to this message's own preview modal, though — that stack
     * reads through `/api/file`, which takes an absolute path and has never
     * been cwd-bound, and it's the same modal the tool-call doc chips open, so
     * a linked file and a touched file preview identically.
     *
     * Any extension can be tried: the reader rejects binary and oversized
     * files. HTML is previewed (which runs it), unless the link names a line:
     * that asks for the source.
     */
    const openOutsideProject = (abs: string, lineNumber?: number) => {
      if (!onPreviewFile) {
        toast(t('toast.fileOutsideProject'), 'error');
        return;
      }
      onPreviewFile(abs, isHtmlFile(abs) && !lineNumber ? 'reply' : 'link');
    };

    /**
     * A project file goes to the Explorer when the host has one. A host without
     * it (the /m phone UI) previews it in this message's modal instead — never
     * returns unconsumed, or the anchor navigates the whole page away.
     */
    const openInProject = (target: { rel: string; lineNumber?: number }) => {
      const htmlPath = onPreviewFile && !target.lineNumber && isHtmlFile(target.rel)
        ? resolveToolFilePreviewPath(target.rel, cwd)
        : null;
      if (htmlPath) {
        openOutsideProject(htmlPath);
      } else if (onOpenFileLink) {
        onOpenFileLink({ path: target.rel, ...(target.lineNumber ? { lineNumber: target.lineNumber } : {}) });
      } else if (cwd) {
        openOutsideProject(`${cwd.replace(/[\\/]+$/, '')}/${target.rel}`, target.lineNumber);
      } else {
        toast(t('toast.fileOutsideProject'), 'error');
      }
    };

    return (href: string) => {
      const target = parseLocalFileLink(href, cwd);
      if (!target) return false;

      const htmlPath = onPreviewFile && resolveHtmlLinkPath(href, cwd);
      if (htmlPath) {
        onPreviewFile(htmlPath, 'reply');
        return true;
      }
      if (!target.abs) {
        openInProject(target);
        return true;
      }
      if (!cwd) {
        openOutsideProject(target.abs, target.lineNumber);
        return true;
      }

      // Ambiguous absolute href. `/docs/x.md` may be a repo-root-relative link
      // or another project's real path, and it's also how a project file gets
      // spelled when cwd is a symlink/worktree alias. One local stat (<10ms)
      // settles it; the click is consumed either way so the anchor never
      // navigates the window away mid-decision.
      BrowserRuntime.runPromise(fetchFileStat(cwd, target.rel))
        .then((res) => {
          if (res.ok && res.data?.exists) {
            openInProject(target);
          } else {
            openOutsideProject(target.abs!, target.lineNumber);
          }
        })
        .catch(() => openOutsideProject(target.abs!, target.lineNumber));
      return true;
    };
  }, [cwd, isUser, onOpenFileLink, onPreviewFile, t]);

  // Session links (from /ss, /dl replies) open that project's session; everything else
  // falls through to the file-link handling above. Not gated on onOpenFileLink: a
  // session link is clickable in any assistant message.
  // A localhost link read on another device asks to open that port instead of failing there.
  const showLocalService = useContext(LocalServiceContext);
  const handleLinkClick = useMemo(() => {
    if (isUser) return undefined;
    return (href: string) => {
      const session = parseSessionLink(href, window.location.origin);
      if (session) {
        openSessionLink(session, href);
        return true;
      }
      const service = showLocalService && parseLocalServiceLink(href, window.location.origin);
      if (service) {
        showLocalService(service);
        return true;
      }
      return handleFileLinkClick ? handleFileLinkClick(href) : false;
    };
  }, [isUser, handleFileLinkClick, showLocalService]);

  // A turn another session wrote (`@<session Bot>`, `/dl`, `@bot`) opens with an origin
  // line meant for the model. It is shown as a small "from <project> <session>" label
  // instead, above the message itself (shared/messageOrigin).
  const origin = useMemo(() => (isUser ? parseMessageOrigin(text) : null), [isUser, text]);
  const originTarget = useMemo(() => (origin?.link ? parseSessionLink(origin.link) : null), [origin]);
  const shownText = origin ? origin.body : text;
  // A message resolveCommandPrompt rewrote (`/skill`, `@bot`, `@<session Bot>` lines) is
  // shown as typed, its skill/path footer folded (shared/commandPrompt).
  const commandPrompt = useMemo(() => (isUser ? parseCommandPrompt(shownText) : null), [isUser, shownText]);

  // User turns render as plain text, so a session link in one is linkified here
  // instead of by the markdown renderer.
  const userSegments = useMemo(() => {
    if (!isUser) return null;
    const segments = splitSessionLinks(shownText);
    return segments.some((s) => s.kind === 'link') ? segments : null;
  }, [isUser, shownText]);

  const originLabel = origin && (
    <div className="flex items-center gap-1.5 mb-1 text-xs text-muted-foreground">
      <CornerDownRight className="w-3 h-3 shrink-0" aria-hidden />
      <span>
        {origin.kind === 'sent'
          ? t('chat.originSent', { project: origin.project ?? t('chat.originUnknown') })
          : t('chat.originDelegated', { project: origin.project ?? t('chat.originUnknown') })}
      </span>
      {origin.link && originTarget && (
        <SessionLinkChip
          href={origin.link}
          target={originTarget}
          onClick={(e) => {
            e.preventDefault();
            openSessionLink(originTarget, origin.link!);
          }}
        />
      )}
    </div>
  );

  const body = (
    <>
      {originLabel}
      {commandPrompt ? (
        <CommandPromptBody prompt={commandPrompt} />
      ) : userSegments ? (
        <div className="reading-measure whitespace-pre-wrap break-words">
          {userSegments.map((seg, i) =>
            seg.kind === 'link' ? (
              <SessionLinkChip
                key={i}
                href={seg.text}
                target={seg.target}
                onClick={(e) => {
                  e.preventDefault();
                  openSessionLink(seg.target, seg.text);
                }}
              />
            ) : (
              seg.text
            ),
          )}
        </div>
      ) : (
        <MarkdownRenderer content={shownText} isUser={isUser} isStreaming={isStreaming} onLinkClick={handleLinkClick} linkHtmlPaths={!!onPreviewFile} />
      )}
      {isStreaming && <span className="inline-block w-2 h-4 ml-1 bg-current animate-pulse" />}
    </>
  );

  if (!isAside) return <div className="break-words">{body}</div>;

  return (
    <div className="flex gap-1.5 break-words opacity-65">
      <MessageSquareDashed className="w-3 h-3 mt-[5px] shrink-0 text-muted-foreground" aria-hidden />
      <div className="flex-1 min-w-0">{body}</div>
    </div>
  );
});

/**
 * A command message as typed: each command line leads with a chip (`/cr`, `/@cr`, `@bot`,
 * `@Payments`), the footer the model reads folds into one "N references" toggle, and the
 * "not recognised" notes stay visible — those were written for the user.
 */
const CommandPromptBody = memo(function CommandPromptBody({ prompt }: { prompt: ParsedCommandPrompt }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { lines, references, notes } = prompt;
  return (
    <div className="reading-measure break-words">
      <div className="whitespace-pre-wrap">
        {lines.map((line, i) => (
          <div key={i}>
            {line.command && (
              <span className={COMMAND_CHIP_CLASS}>{line.command}</span>
            )}
            {line.text || (line.command ? null : '\u00a0')}
          </div>
        ))}
      </div>
      {references.length > 0 && (
        <div className="mt-1.5 text-xs text-muted-foreground">
          <button type="button" onClick={() => setOpen((v) => !v)} className="inline-flex items-center gap-1 hover:text-foreground">
            {open ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
            {t('chat.commandRefs', { count: references.length })}
          </button>
          {open && (
            <ul className="mt-1 space-y-0.5 pl-4">
              {references.map((ref, i) => (
                <li key={i} className="truncate" data-tooltip={ref.detail || undefined} data-tooltip-mono>
                  <span className="mr-1.5">{t(`chat.commandRef_${ref.kind}`)}</span>
                  {/* A name can be a session title (free text, often CJK); the detail is a path or JSON. */}
                  <span className="text-foreground">{ref.name}</span>
                  {ref.detail && <span className="ml-1.5 font-mono">{ref.detail}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {notes.length > 0 && (
        <div className="mt-1.5 rounded border border-amber-9/30 bg-amber-9/10 px-2 py-1 text-xs text-amber-11">
          {notes.map((note, i) => <div key={i}>{note}</div>)}
        </div>
      )}
    </div>
  );
});

/**
 * A user turn is whatever the user pasted, and that is routinely a whole
 * SKILL.md, a stack trace or a config dump. Uncapped, one such bubble pushes
 * the reply that answers it several screens down, so the transcript stops
 * reading as a conversation.
 *
 * The cap is stated in `em`, not px: `.reading-measure` sets line-height 1.75,
 * so this is exactly COLLAPSED_LINES lines at whatever font-size the bubble
 * inherits — and it stays that many lines if the chat type scale is ever
 * retuned, which a px constant would silently stop tracking.
 */
const COLLAPSED_LINES = 16;
const COLLAPSED_MAX_HEIGHT = `${COLLAPSED_LINES * 1.75}em`;

/**
 * Clips its children to COLLAPSED_LINES with a show-more / collapse toggle.
 *
 * memo'd and children-based rather than content-based: the rows inside are the
 * memo'd `TextPartRow`s, and passing them through as `children` means toggling
 * this wrapper re-renders the wrapper only — the markdown/pre-wrap bodies below
 * keep their element identity and never re-render (see CLAUDE.md's React
 * performance conventions).
 */
const CollapsibleText = memo(function CollapsibleText({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const clipRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);

  /**
   * Whether the toggle is needed at all is a LAYOUT question, not a content
   * one: the same 900 characters are 8 lines in a wide pane and 24 in a narrow
   * one, and this panel's width changes on every swipe and window resize. So
   * measure, and keep measuring via ResizeObserver on the unclipped inner
   * element — the clipped one stops changing size once it hits the cap, so
   * observing it would report nothing.
   *
   * Skipped entirely while expanded: with the cap lifted scrollHeight equals
   * clientHeight, which would read as "fits" and yank the collapse control out
   * from under the cursor. The last collapsed verdict is the right one to hold.
   */
  useEffect(() => {
    if (expanded) return;
    const clip = clipRef.current;
    const inner = innerRef.current;
    if (!clip || !inner) return;
    // +1 absorbs sub-pixel rounding, so prose that lands exactly on the cap
    // doesn't sprout a toggle that reveals nothing.
    const measure = () => setOverflows(clip.scrollHeight > clip.clientHeight + 1);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(inner);
    return () => ro.disconnect();
  }, [expanded]);

  const handleToggle = useCallback(() => {
    if (!expanded) {
      setExpanded(true);
      return;
    }
    /**
     * Collapsing removes several screens of content that sat ABOVE the control
     * just clicked, so without this the reader is left staring at whatever fell
     * into the gap, with no clue where the message went. Pull the bubble's top
     * back into view — but only when it actually left the viewport, so
     * collapsing a barely-over-cap message doesn't jump the page.
     *
     * The scroll is scheduled from the handler, never from inside the setState
     * updater: React may replay an updater (StrictMode does, in dev), and a
     * replayed rAF schedules the scroll twice.
     *
     * rAF, because the position can only be read once the collapse has laid out.
     */
    const el = rootRef.current?.closest('[data-message-id]') ?? rootRef.current;
    setExpanded(false);
    requestAnimationFrame(() => {
      if (el && el.getBoundingClientRect().top < 0) {
        el.scrollIntoView({ block: 'start', behavior: 'auto' });
      }
    });
  }, [expanded]);

  return (
    <div ref={rootRef}>
      <div
        ref={clipRef}
        className={expanded ? undefined : 'overflow-hidden'}
        style={expanded ? undefined : { maxHeight: COLLAPSED_MAX_HEIGHT }}
      >
        <div ref={innerRef}>{children}</div>
      </div>
      {overflows && (
        <>
          {/* Reads as "the text keeps going", which a hard clip alone does not
              — the cap lands on a line boundary, so without this the last
              visible line looks like the end of the message. */}
          {!expanded && <div className="text-muted-foreground leading-none pt-1 select-none">…</div>}
          <button
            type="button"
            onClick={handleToggle}
            className="mt-1 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
          >
            {expanded ? t('chat.showLess') : t('chat.showMore')}
            {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </>
      )}
    </div>
  );
});

/**
 * `collapsible` is derived from the message role, so it never flips for a given
 * bubble — the branch is a static shape choice, not a conditional hook.
 */
function MaybeCollapsible({ collapsible, children }: { collapsible: boolean; children: ReactNode }) {
  if (!collapsible) return <>{children}</>;
  return <CollapsibleText>{children}</CollapsibleText>;
}

// Message timestamps read "8月12日 23:48" in Chinese and "Aug 12, 23:48" in
// English. Both come out of the SAME option set — the locale supplies its own
// date convention, which is why this is Intl rather than a hand-assembled
// `MM-DD HH:mm` that was Chinese and English at once by being neither.
//
// h23 is pinned on purpose: en-US would otherwise render "11:48 PM", and these
// stamps are read as a log of when turns happened, where a 24h clock sorts and
// scans without the reader parsing an AM/PM suffix.
//
// Cached per locale because constructing a DateTimeFormat is the expensive half
// of formatting, and a long transcript formats one per bubble.
const messageTimeFormatters = new Map<string, Intl.DateTimeFormat>();
function messageTimeFormatter(locale: string): Intl.DateTimeFormat {
  let fmt = messageTimeFormatters.get(locale);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    messageTimeFormatters.set(locale, fmt);
  }
  return fmt;
}

// Use memo optimization — only re-render when message or cwd changes
export const MessageBubble = memo(function MessageBubble({ message, cwd, sessionId, snapshotsEnabled = true, onFork, onDeleteTurn, forkSupported = true, onSendToPeer, peerSide, onApprovePlan, isLoading, onContentSearch, onShowFileDiff, onOpenFileLink, disableOverlays = false }: MessageBubbleProps) {
  const { t, i18n } = useTranslation();
  const [previewImage, setPreviewImage] = useState<MessageImage | null>(null);
  // Single-tool case: default expanded so the content stays visible (we only need the header for special entries).
  // Multi-tool case: default collapsed (preserves existing behavior).
  const [toolCallsExpanded, setToolCallsExpanded] = useState(() => (message.toolCalls?.length || 0) === 1);
  const [showDiffViewer, setShowDiffViewer] = useState(false);
  const [showAskQuestionViewer, setShowAskQuestionViewer] = useState(false);
  const [showEventDetail, setShowEventDetail] = useState(false);
  const closeEventDetail = useCallback(() => setShowEventDetail(false), []);
  const [forkMenuOpen, setForkMenuOpen] = useState(false);
  const [deletingTurn, setDeletingTurn] = useState(false);
  const forkMenuRef = useRef<HTMLDivElement>(null);
  const forkMenuButtonRef = useRef<HTMLButtonElement>(null);
  const isUser = message.role === 'user';
  const hasImages = message.images && message.images.length > 0;
  const toolCallsCount = message.toolCalls?.length || 0;
  const shouldCollapseToolCalls = toolCallsCount > TOOL_CALLS_COLLAPSE_THRESHOLD;
  const canFork = !!sessionId && !!cwd && !!onFork && forkSupported;
  const canDeleteTurn = !!sessionId && !!cwd && !!onDeleteTurn;

  useEffect(() => {
    if (!forkMenuOpen) return;

    const closeOnOutsideClick = (event: PointerEvent) => {
      if (!forkMenuRef.current?.contains(event.target as Node)) setForkMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (isImeKey(event)) return;
      if (event.key === 'Escape') {
        setForkMenuOpen(false);
        forkMenuButtonRef.current?.focus();
      }
    };

    document.addEventListener('pointerdown', closeOnOutsideClick);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsideClick);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [forkMenuOpen]);

  // Whether this message contains tool calls that may have touched files.
  // Shares the READ_ONLY deny-list with the server-side snapshot hook (single
  // source of truth) — Task subagents, MCP tools and Bash all snapshot server-
  // side, so they all get the diff entry here too.
  const hasFileChanges = useMemo(() => {
    return message.toolCalls?.some(tc => isMutatingToolName(tc.name)) || false;
  }, [message.toolCalls]);

  // Text segments of this turn, each tagged with whether a tool call follows it
  // (⇒ mid-turn narration rather than the answer). `parts` is the ordered
  // skeleton the reducer/parsers build; see shared/assistantText.ts.
  //
  // Messages without it — user bubbles, optimistically inserted sends, system
  // rows — degrade to a single non-aside segment, i.e. exactly the DOM this
  // component rendered before parts existed.
  // Context the retired decision mode put in front of some user messages (old transcripts still
  // carry it): folded, never shown as the user's own text.
  const decisionContext = useMemo(
    () => (isUser && message.content ? splitDecisionContext(message.content) : null),
    [isUser, message.content],
  );
  const textParts = useMemo(() => {
    const parts = message.parts;
    const plain = decisionContext ? decisionContext.body : message.content;
    if (!parts?.length) return plain ? [{ text: plain, isAside: false }] : [];
    let lastToolIndex = -1;
    parts.forEach((p, i) => { if (p.type === 'tool') lastToolIndex = i; });
    const out: Array<{ text: string; isAside: boolean }> = [];
    parts.forEach((p, i) => {
      if (p.type === 'text') out.push({ text: p.text, isAside: i < lastToolIndex });
    });
    return out;
  }, [message.parts, message.content, decisionContext]);

  // Whether the FileDiff icon should show at all. We resolve emptiness at
  // RENDER time (not on click) so a message with zero real changes never shows
  // a dead button. Two cheap signals, no per-file diff fetch:
  //   1. Edit/Write can be reconstructed straight from tool params (0 requests)
  //      — resolveDiffCalls([], …) degenerates to that fallback.
  //   2. Otherwise the shadow-git commit LIST answers it: the snapshot hook
  //      skips zero-change commits, so any commit for these tool ids ⇒ real
  //      changes. The list endpoint returns metadata only (no diff bodies).
  const paramsHaveChanges = useMemo(
    () => resolveDiffCalls([], message.toolCalls ?? [], cwd).length > 0,
    [message.toolCalls, cwd],
  );
  const snapshotHasChanges = useMessageSnapshotChanges(cwd, sessionId, message.toolCalls, snapshotsEnabled && hasFileChanges && !paramsHaveChanges);
  const showFileDiff = paramsHaveChanges || snapshotHasChanges;

  // Keep an OPEN file-changes panel growing while this message keeps streaming
  // new tool calls — the panel used to render a copy of toolCalls frozen at
  // click time, so nothing the AI did afterwards ever showed up. The host drops
  // a live push unless it is currently showing this message, so no "am I the
  // one on screen?" prop is needed here.
  useEffect(() => {
    if (!onShowFileDiff || !message.toolCalls?.length) return;
    onShowFileDiff(message.id, message.toolCalls, cwd, sessionId ?? undefined, true);
  }, [onShowFileDiff, message.id, message.toolCalls, cwd, sessionId]);

  // Last TodoWrite call
  const lastTodoWrite = useMemo(() => {
    if (!message.toolCalls) return null;
    for (let i = message.toolCalls.length - 1; i >= 0; i--) {
      if (message.toolCalls[i].name === 'TodoWrite') return message.toolCalls[i];
    }
    return null;
  }, [message.toolCalls]);

  // All AskUserQuestion calls
  const askQuestionCalls = useMemo(() => {
    if (!message.toolCalls) return [];
    return message.toolCalls.filter(tc => tc.name === 'AskUserQuestion');
  }, [message.toolCalls]);

  // Last ExitPlanMode call → render its plan as a card (plan mode). The plan markdown
  // lives in the tool-use input (`input.plan`); the tool result is an auto-deny in
  // plan-only mode, so we surface the plan here instead of as a failed tool entry.
  const planCard = useMemo(() => {
    if (!message.toolCalls) return null;
    for (let i = message.toolCalls.length - 1; i >= 0; i--) {
      if (message.toolCalls[i].name === 'ExitPlanMode') {
        const plan = (message.toolCalls[i].input as { plan?: string })?.plan;
        return typeof plan === 'string' && plan ? plan : null;
      }
    }
    return null;
  }, [message.toolCalls]);

  // Tool calls shown in the generic list — ExitPlanMode is surfaced as a plan card
  // above instead of a (failed-looking) tool entry.
  const displayToolCalls = useMemo(
    () => message.toolCalls?.filter(tc => tc.name !== 'ExitPlanMode') ?? [],
    [message.toolCalls]
  );

  // Deduplicate file paths from Read/Edit/Write. The reader, rather than a
  // suffix allowlist, decides whether a file can be displayed.
  const docFiles = useMemo(() => {
    if (!message.toolCalls) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const tc of message.toolCalls) {
      if (tc.name === 'Read' || tc.name === 'Edit' || tc.name === 'Write') {
        const fp = (tc.input as { file_path?: string }).file_path;
        if (fp && !seen.has(fp)) {
          seen.add(fp);
          result.push(fp);
        }
      }
    }
    return result;
  }, [message.toolCalls]);

  // Extract and parse thoughts from tool call inputs
  const thoughts = useMemo(() => {
    if (!message.toolCalls) return [];
    const result: Array<{ previous: string; current: string; expect: string; raw: string; toolName: string }> = [];
    for (const tc of message.toolCalls) {
      const thought = tc.input?.thought;
      if (thought && typeof thought === 'string') {
        // Parse "PREVIOUS: ... → THIS: ... → EXPECT: ..." format
        const match = thought.match(/PREVIOUS:\s*(.*?)\s*→\s*THIS:\s*(.*?)\s*→\s*EXPECT:\s*(.*)/i);
        if (match) {
          result.push({ previous: match[1].trim(), current: match[2].trim(), expect: match[3].trim(), raw: thought, toolName: tc.name });
        } else {
          result.push({ previous: '', current: thought, expect: '', raw: thought, toolName: tc.name });
        }
      }
    }
    return result;
  }, [message.toolCalls]);

  const [previewRequest, setPreviewRequest] = useState<FilePreviewRequest | null>(null);
  const previewFile = previewRequest?.path ?? null;
  const previewKind = previewRequest ? getFilePreviewKind(previewRequest) : null;
  const [loadedPreview, setLoadedPreview] = useState<{ path: string; resolvedPath: string; content: string } | null>(null);
  const previewContent = loadedPreview?.path === previewFile ? loadedPreview.content : null;
  const openReplyFilePreview = useCallback((path: string, source: 'reply' | 'link') => {
    setPreviewRequest({ path, source });
  }, []);
  // A link inside a previewed document: HTML there opens as source.
  const openLinkedFilePreview = useCallback((path: string) => {
    setPreviewRequest({ path, source: 'link' });
  }, []);
  const closeFilePreview = useCallback(() => setPreviewRequest(null), []);

  // Fetch content when a text document is selected. Images are served
  // as raw bytes via <img src>, so they skip this text-content fetch.
  useEffect(() => {
    if (!previewFile || isImageFile(previewFile)) { queueMicrotask(() => setLoadedPreview(null)); return; }
    let cancelled = false;
    BrowserRuntime.runPromiseExit(readFileForPreview(previewFile)).then((exit) => {
      if (cancelled) return;
      if (exit._tag === 'Success' && exit.value.content !== undefined) {
        setLoadedPreview({ path: previewFile, resolvedPath: exit.value.path ?? previewFile, content: exit.value.content });
      } else {
        const failure = exit._tag === 'Failure' ? Cause.failureOption(exit.cause) : Option.none();
        const detail = Option.isSome(failure) ? failure.value.message : '';
        toast(detail ? `${t('toast.readFileFailed')}: ${detail}` : t('toast.readFileFailed'), 'error');
        setPreviewRequest(null);
      }
    });
    return () => { cancelled = true; };
  }, [previewFile, t]);


  const copyText = (text: string, successKey: 'toast.copiedMessage' | 'toast.copiedMessageCommand') => {
    void BrowserRuntime.runPromiseExit(copyTextToClipboard(text)).then((exit) => {
      const copied = exit._tag === 'Success';
      toast(t(copied ? successKey : 'common.copyFailed'), copied ? 'success' : 'error');
    });
  };

  const handleCopy = () => {
    // Copy a user turn as typed and an assistant reply verbatim.
    const content = decisionContext ? decisionContext.body : message.content;
    copyText(isUser ? typedPromptText(content) : content, 'toast.copiedMessage');
  };

  const handleCopyMessageCommand = () => {
    if (!sessionId || !message.messageRef) return;
    const cli = process.env.NODE_ENV === 'development' ? 'cockpit-dev' : 'cockpit';
    const command = [cli, 'session', sessionId, 'read', '--message', message.messageRef];
    copyText(command.map(shellWord).join(' '), 'toast.copiedMessageCommand');
  };

  // Fork session (branch from this message, keeping the conversation up to here)
  const handleFork = () => {
    if (canFork) {
      setForkMenuOpen(false);
      onFork!(message.id, 'prefix');
    }
  };

  // Excerpt the complete edit unit, including all steering inputs in a Codex task.
  const handleExcerpt = () => {
    if (canFork) {
      setForkMenuOpen(false);
      onFork!(message.id, 'single');
    }
  };

  const handleDeleteTurn = async () => {
    if (!canDeleteTurn || isLoading || deletingTurn) return;
    const confirmed = await confirmDialog(
      (message.turnUserCount ?? 0) > 1
        ? t('chat.deleteTaskConfirm', { count: message.turnUserCount })
        : t('chat.deleteTurnConfirm', { defaultValue: 'Delete this question, answer, and its tool records? This cannot be undone.' }),
      {
        title: t('chat.deleteTurn', { defaultValue: 'Delete turn' }),
        confirmText: t('chat.deleteTurnConfirmAction', { defaultValue: 'Delete turn' }),
        danger: true,
      },
    );
    if (!confirmed) return;
    setDeletingTurn(true);
    try {
      await onDeleteTurn!(message.id);
    } finally {
      setDeletingTurn(false);
    }
  };

  // Send this message's text to the other column of a side-by-side layout, which
  // starts a run there right away. Same content as the copy button — plain text,
  // no tool calls or thinking — so the two controls never mean different things.
  const canSendToPeer = !!peerSide && !!onSendToPeer && !!message.content;
  const handleSendToPeer = () => {
    if (canSendToPeer) {
      onSendToPeer!(message.content!);
    }
  };

  const timeStr = useMemo(() => {
    if (!message.timestamp) return '';
    const d = new Date(message.timestamp);
    if (isNaN(d.getTime())) return '';
    return messageTimeFormatter(i18n.language).format(d);
  }, [message.timestamp, i18n.language]);

  // System-event row (task-notification / meta): a muted one-line bar, not a
  // conversation bubble. Kept after all hooks so hook order stays stable.
  if (message.role === 'system') {
    const ev = message.systemEvent;
    const icon =
      ev?.kind === 'task-notification'
        ? ev.status === 'failed'
          ? '⚠️'
          : ev.status === 'stopped'
            ? '⏹️'
            : '🔔'
        : 'ℹ️';
    // Full text for the detail modal — the raw <task-notification> block, or the
    // message content itself (image annotation / compact-summary notice).
    const detail = ev?.detail || message.content;
    return (
      <>
        <div className="flex justify-center my-2 px-2" data-role="system">
          <button
            type="button"
            onClick={() => setShowEventDetail(true)}
            className="flex items-center gap-1.5 max-w-[85%] text-[11px] text-muted-foreground bg-secondary/40 border border-border/50 rounded-full px-3 py-1 hover:bg-secondary hover:text-foreground transition-colors cursor-pointer"
            title={t('chat.viewDetails', { defaultValue: 'Click for details' })}
          >
            <span className="flex-shrink-0">{icon}</span>
            <span className="truncate">{message.content}</span>
          </button>
        </div>
        {showEventDetail && (
          <Portal>
            <DismissibleScrim
              className="fixed inset-0 z-50 flex items-center justify-center bg-scrim p-4"
              onClose={closeEventDetail}
            >
              <div
                className="bg-card shadow-lv3 w-full max-w-4xl max-h-[80dvh] rounded-lg flex flex-col overflow-hidden"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="flex items-center justify-between px-4 py-2 border-b border-border flex-shrink-0">
                  <span className="text-sm text-foreground flex items-center gap-1.5">
                    <span>{icon}</span>
                    {ev?.kind === 'task-notification'
                      ? t('chat.taskNotification', { defaultValue: 'Task notification' })
                      : t('chat.systemNotice', { defaultValue: 'Notice' })}
                  </span>
                  <button
                    onClick={() => setShowEventDetail(false)}
                    className="text-muted-foreground hover:text-foreground px-1.5 py-0.5 rounded hover:bg-hover transition-colors"
                  >
                    ✕
                  </button>
                </div>
                <pre className="flex-1 overflow-auto px-4 py-3 text-xs text-foreground whitespace-pre-wrap break-words">
                  {detail}
                </pre>
              </div>
            </DismissibleScrim>
          </Portal>
        )}
      </>
    );
  }

  return (
    <>
      <div className={`flex flex-col ${isUser ? 'items-end' : 'items-start'} mb-4 group`} data-role={message.role}>
        {/* Timestamp and the hover actions both live BELOW the bubble now (see
            the footer at the end of this block), so nothing hangs off the side
            of this row any more.

            items-start stays for the half of its job that was never about the
            rails: without it the bubble takes `align-self: stretch` and a
            one-word message renders as a tall pill with dead space below. */}
        <div className={`relative flex items-start ${isUser ? 'justify-end' : 'justify-start'} w-full`}>
        {/* Only the USER turn wears a skin: --muted, the quietest step of the
         * fill ladder, no border, with the flipped corner marking the side. The
         * assistant turn has no fill at all and sits straight on the page.
         *
         * The two are not symmetric because they are not the same kind of
         * thing. A user turn is a short utterance and reads as an object — the
         * fill is what gives it an edge. An assistant turn is a document:
         * prose, code blocks, tables, a tool-call list, each wanting a surface
         * of its own. Wrapping all of that in a container fill makes every one
         * of them a NESTED fill, and since the fills are alpha they compound.
         *
         * That compounding is measured, not theoretical: with --accent on the
         * turn plus --secondary on the group, the row and the code block, a
         * code block inside an expanded tool row bottomed out at
         * rgb(179,179,198) on a white page — 2.06:1 against the page it was
         * meant to sit quietly on. Dropping the turn to --muted lifted it to
         * rgb(231,231,236), 1.23:1; removing the turn fill altogether takes the
         * nesting out of the picture entirely.
         *
         * So the ladder inside an assistant turn is now one step deep: the
         * tool-call group and its rows carry no fill, and the code blocks
         * inside an expanded row take --accent, which now reads against the
         * page rather than against a fill it has to climb out of.
         *
         * Width is three bounds at three levels, and they live apart on
         * purpose.
         *
         * 1. The COLUMN (--chat-column, on the message list) carries the
         *    absolute bound. Alignment is what marks who is speaking, so a
         *    bound on the turn alone makes each side hug its own edge of a
         *    wide panel and opens a canyon down the middle.
         * 2. The TURN is this box, and it is not the text: it also holds
         *    images, the todo card and the tool-call group. The assistant turn
         *    always spans the column, and that is safe precisely because
         *    --chat-column is derived from the measure: full width and full of
         *    text are the same width, so there is no trailing gap to explain.
         *    The user turn keeps a percentage, which is what carries the "this
         *    one is mine" asymmetry now that the two sides differ in width.
         *    Its 52rem companion bound is gone — the column is already
         *    narrower than that, so it could only ever be dead code.
         * 3. The MEASURE is on `.markdown-body` in globals.css, where it
         *    reaches the four other prose surfaces too. Prose stops at 43rem
         *    inside a full-width turn; the slack lands on the right.
         *
         * --reading-gutter-max is zeroed here (see globals.css): a turn is a
         * bubble, not a documentation pane, so its text starts at the content
         * edge instead of being indented by a centring gutter.
         *
         * An earlier attempt put a fixed reading column (52rem, centered) on
         * THIS element and was reverted, with the note that the two "do not
         * compose — a percentage inside a fixed column just multiplies down".
         * That was true of the arrangement, not of the idea: both numbers were
         * being asked to bound prose and machinery at once, so whichever won
         * was wrong for the other. Split by level and they compose — the turn
         * shrink-wraps its widest child, and prose inside it stops at the
         * measure regardless.
         */}
        <div
          className={`chat-turn px-4 py-2 text-foreground ${
            isUser
              ? 'max-w-[80%] bg-muted rounded-2xl rounded-br-md border border-brand/40'
              : 'w-full'
          }`}
        >
          {/* Image content */}
          {hasImages && (
            <div className={`flex flex-wrap gap-2 ${message.content ? 'mb-2' : ''}`}>
              {message.images!.map((image, index) => (
                <div
                  key={index}
                  className={`relative w-16 h-16 rounded-lg overflow-hidden border border-white/20 ${
                    disableOverlays ? '' : 'cursor-pointer hover:opacity-90 transition-opacity'
                  }`}
                  onClick={disableOverlays ? undefined : () => setPreviewImage(image)}
                >
                  <img
                    src={`data:${image.media_type};base64,${image.data}`}
                    alt={t('chat.imageN', { index: index + 1 })}
                    className="w-full h-full object-cover"
                  />
                </div>
              ))}
            </div>
          )}

          {decisionContext && decisionContext.items.length > 0 && (
            <details className="mb-2 text-xs text-muted-foreground" data-testid="decision-context">
              <summary className="cursor-pointer select-none">
                {t('chat.decisionContextAttached', { defaultValue: '{{count}} related decisions attached', count: decisionContext.items.length })}
              </summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {decisionContext.items.map((it) => (
                  <li key={it.key}>{it.text}</li>
                ))}
              </ul>
            </details>
          )}

          {/* Text content — one row per segment. space-y-3 reproduces the gap the
              segments used to get as sibling <p>s inside one document (p is mb-3,
              last:mb-0), so splitting the blob costs no vertical rhythm. */}
          {textParts.length > 0 && (
            /* User turns only. An assistant turn is the thing being read, and
               it already arrives paced by streaming; a user turn is a paste,
               and capping it is what keeps the reply visible next to the ask.
               Images stay OUTSIDE the clip above — folding them in would leave
               a collapsed picture message showing nothing at all. */
            <MaybeCollapsible collapsible={isUser}>
              <div className="space-y-3">
                {textParts.map((part, i) => (
                  <TextPartRow
                    key={i}
                    text={part.text}
                    isAside={part.isAside}
                    isUser={isUser}
                    // A closed segment (pendingTextBreak) is finished text even
                    // while the turn runs on, so it gets full markdown, not a raw tail.
                    isStreaming={!!message.isStreaming && !message.pendingTextBreak && i === textParts.length - 1}
                    onOpenFileLink={onOpenFileLink}
                    // Stable callback, so TextPartRow's memo holds. Withheld
                    // under disableOverlays: the modal would open behind the host.
                    onPreviewFile={disableOverlays ? undefined : openReplyFilePreview}
                    cwd={cwd}
                  />
                ))}
              </div>
            </MaybeCollapsible>
          )}

          {/* Inline Todo display */}
          {lastTodoWrite && (() => {
            const rawTodos = lastTodoWrite.input?.todos;
            const todos = (Array.isArray(rawTodos) ? rawTodos : []) as Array<{ content: string; status: string; activeForm?: string }>;
            const completed = todos.filter(t => t.status === 'completed').length;
            const total = todos.length;
            return (
              <div
                className={`${message.content || hasImages ? 'mt-2' : ''}`}
              >
                <div className="border border-border rounded-lg overflow-hidden px-3 py-2 space-y-1">
                  {/* Progress header */}
                  <div className="flex items-center gap-2 mb-1.5">
                    <div className="flex-1 h-1 bg-secondary rounded-full overflow-hidden">
                      <div
                        className="h-full bg-green-500 rounded-full transition-all duration-300"
                        style={{ width: `${total > 0 ? (completed / total) * 100 : 0}%` }}
                      />
                    </div>
                    <span className="text-[10px] text-muted-foreground flex-shrink-0">{completed}/{total}</span>
                  </div>
                  {/* Todo items */}
                  {todos.map((todo, i) => (
                    <div
                      key={i}
                      className={`flex items-center gap-1.5 ${
                        todo.status === 'completed' ? 'opacity-50' : ''
                      }`}
                    >
                      {todo.status === 'completed' ? (
                        <CheckCircle2 className="w-3 h-3 text-green-11 flex-shrink-0" />
                      ) : todo.status === 'in_progress' ? (
                        <Loader className="w-3 h-3 text-brand flex-shrink-0 animate-spin" />
                      ) : (
                        <Circle className="w-3 h-3 text-muted-foreground flex-shrink-0" />
                      )}
                      <span className={`text-xs truncate ${
                        todo.status === 'completed' ? 'text-muted-foreground' : 'text-foreground'
                      }`}>
                        {todo.status === 'in_progress' && todo.activeForm ? todo.activeForm : todo.content}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}

          {/* Inline plan card (plan mode — ExitPlanMode). Plan-only: read this, then
              uncheck Plan mode and resend to implement. */}
          {planCard && (
            <div className={`${message.content || hasImages || lastTodoWrite ? 'mt-2' : ''}`}>
              <div className="border border-brand/40 rounded-lg overflow-hidden">
                <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-border bg-brand/10">
                  <span className="text-sm">📋</span>
                  <span className="text-xs font-medium text-foreground">
                    {t('chat.planTitle', { defaultValue: 'Plan (awaiting your review)' })}
                  </span>
                </div>
                <div className="px-3 py-2">
                  <MarkdownRenderer content={planCard} isUser={false} />
                </div>
                {/* Approve & run: the in-UI replacement for the (non-existent) "Exit plan
                    mode?" approval dialog. Turns off plan mode and resends to execute.
                    Disabled while a run streams (one active run per session). */}
                {onApprovePlan && (
                  <div className="px-3 py-2 border-t border-border flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      {t('chat.planApproveHint', { defaultValue: '本环境无审批弹窗，点此退出 Plan 并执行' })}
                    </span>
                    <button
                      onClick={() => onApprovePlan()}
                      disabled={isLoading}
                      className="flex items-center gap-1.5 px-3 py-1 rounded-md bg-brand text-white text-xs font-medium hover:bg-brand/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex-shrink-0"
                    >
                      <span>✓</span>
                      <span>{t('chat.approvePlan', { defaultValue: '批准并执行' })}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* `cockpit secret` / `cockpit ask` requests from this turn — inline cards */}
          {message.secretRequests?.map((request) => (
            <UserRequestCard key={request.id} request={request} />
          ))}

          {/* Previewable document list */}
          {docFiles.length > 0 && (
            <div className={`${message.content || hasImages || lastTodoWrite ? 'mt-2' : ''}`}>
              <div className="border border-border rounded-lg overflow-hidden px-3 py-2 space-y-0.5">
                {docFiles.map((fp) => {
                  const previewPath = resolveToolFilePreviewPath(fp, cwd);
                  return (
                    <button
                      key={fp}
                      // Disabled rather than hidden: the file name is half the
                      // information in this row, only the preview is an overlay.
                      disabled={disableOverlays || !previewPath}
                      onClick={() => previewPath && setPreviewRequest({ path: previewPath, source: 'tool' })}
                      className="flex items-center gap-1.5 w-full text-left rounded px-1 py-0.5 group/md transition-colors enabled:hover:bg-hover disabled:cursor-default"
                    >
                      {isImageFile(fp) ? (
                        // Image — picture glyph
                        <svg className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 5a1 1 0 011-1h14a1 1 0 011 1v14a1 1 0 01-1 1H5a1 1 0 01-1-1V5z" />
                          <circle cx="8.5" cy="8.5" r="1.5" fill="currentColor" stroke="none" />
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4-4 3 3 4-4 5 5" />
                        </svg>
                      ) : isCsvFile(fp) ? (
                        // CSV/TSV — table glyph
                        <svg className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6a2 2 0 012-2h12a2 2 0 012 2v12a2 2 0 01-2 2H6a2 2 0 01-2-2V6zm0 4h16M10 10v10" />
                        </svg>
                      ) : isHtmlFile(fp) ? (
                        // HTML — code/`</>` glyph to distinguish from markdown docs
                        <svg className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
                        </svg>
                      ) : (
                        // Markdown / plain text — document glyph
                        <svg className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                        </svg>
                      )}
                      <span className="text-xs text-muted-foreground group-hover/md:text-foreground truncate">
                        {fp.split('/').pop()}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Thoughts — extracted from tool call inputs, displayed as table */}
          {thoughts.length > 0 && (
            <div className={`${message.content || hasImages || lastTodoWrite || docFiles.length > 0 ? 'mt-2' : ''}`}>
              <div className="border border-border rounded-lg overflow-hidden">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border text-muted-foreground">
                      <th className="px-2 py-1.5 text-left font-medium w-[60px]">Tool</th>
                      <th className="px-2 py-1.5 text-left font-medium">Previous</th>
                      <th className="px-2 py-1.5 text-left font-medium">Action</th>
                      <th className="px-2 py-1.5 text-left font-medium">Expect</th>
                    </tr>
                  </thead>
                  <tbody>
                    {thoughts.map((t, i) => (
                      <tr key={i} className={i < thoughts.length - 1 ? 'border-b border-border/50' : ''}>
                        <td className="px-2 py-1 text-muted-foreground font-mono">{t.toolName}</td>
                        <td className="px-2 py-1 text-muted-foreground">{t.previous || '—'}</td>
                        <td className="px-2 py-1 text-foreground">{t.current}</td>
                        <td className="px-2 py-1 text-muted-foreground">{t.expect || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Tool calls */}
          {displayToolCalls.length > 0 && (
            <div className={`${message.content || hasImages ? 'mt-3' : ''}`}>
              {shouldCollapseToolCalls ? (
                // Collapsed mode: show summary and expand button
                // A frame, but still no fill. Unboxed entirely, this list ran
                // straight into the prose above it with nothing but a wrench
                // emoji marking the boundary. A border re-establishes that
                // boundary without re-introducing a nested surface — lines do
                // not compound the way alpha fills do, which is the whole
                // reason the fill did not come back with it.
                //
                // border-border here against border-line-1 between the rows:
                // the frame is the stronger edge because it separates the
                // group from everything around it, while the row dividers only
                // separate peers inside it.
                <div className="border border-border rounded-lg overflow-hidden">
                  <div className="flex items-center">
                    <button
                      onClick={() => setToolCallsExpanded(!toolCallsExpanded)}
                      className="flex-1 px-3 py-1.5 flex items-center gap-2 text-left hover:bg-hover transition-colors active:bg-muted"
                    >
                      <span className="text-sm">🔧</span>
                      <span className="font-medium text-foreground">
                        {t('chat.toolCalls', { count: displayToolCalls.length })}
                      </span>
                      <span className="ml-auto text-muted-foreground text-sm">
                        {toolCallsExpanded ? t('chat.collapse') : t('chat.expand')}
                      </span>
                    </button>
                    {!disableOverlays && askQuestionCalls.length > 0 && (
                      <button
                        onClick={() => setShowAskQuestionViewer(true)}
                        className="px-3 py-1.5 text-muted-foreground hover:text-foreground hover:bg-hover transition-colors border-l border-line-1"
                        title={t('chat.viewQuestions')}
                      >
                        <MessageCircleQuestion className="w-4 h-4" />
                      </button>
                    )}
                    {!disableOverlays && showFileDiff && (
                      <button
                        onClick={() => {
                          // Prefer showing the diff in the Explorer panel (panel 2)
                          // with an auto-swipe; fall back to a local modal when no
                          // panel host is available (e.g. subagent transcript).
                          if (onShowFileDiff && message.toolCalls) {
                            onShowFileDiff(message.id, message.toolCalls, cwd, sessionId ?? undefined);
                          } else {
                            setShowDiffViewer(true);
                          }
                        }}
                        className="px-3 py-1.5 text-muted-foreground hover:text-foreground hover:bg-hover transition-colors border-l border-line-1"
                        title={t('chat.viewAllFileChanges')}
                      >
                        <FileDiff className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                  {toolCallsExpanded && (
                    // No space-y: rows are divider-separated list items now, so
                    // the gap belongs to their own padding. The old space-y-1
                    // also doubled up with a my-1 on each row.
                    <div className="border-t border-line-1">
                      {displayToolCalls.map((toolCall, index) => (
                        <ToolCallModal key={`${toolCall.id}-${index}`} toolCall={toolCall} cwd={cwd} sessionId={sessionId} disableOverlays={disableOverlays} siblings={displayToolCalls} index={index} />
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                // Normal mode: show all tool calls directly
                displayToolCalls.map((toolCall, index) => (
                  <ToolCallModal key={`${toolCall.id}-${index}`} toolCall={toolCall} cwd={cwd} sessionId={sessionId} disableOverlays={disableOverlays} siblings={displayToolCalls} index={index} />
                ))
              )}
            </div>
          )}
        </div>
        </div>
        {/* Timestamp + hover actions, one row under the bubble.

            They used to be two separate things — the time above the turn, the
            buttons in a vertical rail hanging off the row's right edge — and
            the rail could not be mirrored for the user turn: the row is w-full
            while the user bubble is right-aligned inside it, so anchoring the
            rail to the other side threw the buttons half a column away from the
            bubble they act on. Below the bubble that problem disappears,
            because this row is laid out by the column's own alignment
            (items-end / items-start) and therefore always ends up flush with
            the bubble's edge, whichever side that is.

            The two sides are the SAME children in opposite order — the user
            turn just reverses the row. Read outward from the bubble's aligned
            edge, both sides give copy → CLI command → new session → delete → time. On
            screen that reads time-first on the right and time-last on the
            left, which is what the surrounding chat UIs do.

            In flow, not absolute: it costs every message ~24px of height even
            while invisible (`opacity-0`, not unmounted), and that is the point —
            an overlay would appear on hover on top of the next message's first
            line. The time row above the bubble was already paying most of this
            height, so the net cost is a few pixels.

            Touch screens have no hover (Tailwind v4 gates `hover:` behind
            `(hover: hover)`), so there the row is always shown — otherwise the
            phone UI (/m) could never reach copy / fork / delete at all. */}
        {(timeStr || message.content || canFork || canDeleteTurn) && (
          <div
            className={`flex items-center gap-1 mt-0.5 px-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 touch:opacity-100 transition-opacity ${
              isUser ? 'flex-row-reverse' : ''
            }`}
          >
            {message.content && (
              <button
                onClick={handleCopy}
                className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-hover"
                title={t('chat.copyMessage')}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                </svg>
              </button>
            )}
            {message.messageRef && sessionId && (
              <button
                type="button"
                onClick={handleCopyMessageCommand}
                className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-hover"
                title={t('chat.copyMessageCommand')}
                aria-label={t('chat.copyMessageCommand')}
              >
                <SquareTerminal className="h-4 w-4" />
              </button>
            )}
            {canFork && (
              <div ref={forkMenuRef} className="relative">
                <button
                  ref={forkMenuButtonRef}
                  type="button"
                  onClick={() => setForkMenuOpen((open) => !open)}
                  className="flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-hover hover:text-foreground"
                  aria-expanded={forkMenuOpen}
                  title={t('chat.newSession')}
                >
                  <GitBranch className="h-3.5 w-3.5" />
                  <span>{t('chat.newSession')}</span>
                  <ChevronDown className={`h-3 w-3 transition-transform ${forkMenuOpen ? 'rotate-180' : ''}`} />
                </button>
                {forkMenuOpen && (
                  <div
                    role="group"
                    aria-label={t('chat.newSession')}
                    className={`absolute bottom-full z-50 mb-1 w-56 overflow-hidden rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lv2 ${isUser ? 'right-0' : 'left-0'}`}
                  >
                    <button
                      type="button"
                      onClick={handleFork}
                      className="flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
                    >
                      <GitBranch className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>
                        <span className="block text-xs font-medium">{t('chat.continueFromHere')}</span>
                        <span className="mt-0.5 block text-[11px] leading-4 text-muted-foreground">{t('chat.continueFromHereDesc')}</span>
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={handleExcerpt}
                      className="flex w-full items-start gap-2 rounded-md px-2.5 py-2 text-left hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
                    >
                      <MessageSquareQuote className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>
                        <span className="block text-xs font-medium">{t('chat.onlyThisTurn')}</span>
                        <span className="mt-0.5 block text-[11px] leading-4 text-muted-foreground">{(message.turnUserCount ?? 0) > 1 ? t('chat.onlyThisTaskDesc', { count: message.turnUserCount }) : t('chat.onlyThisTurnDesc')}</span>
                      </span>
                    </button>
                  </div>
                )}
              </div>
            )}
            {canDeleteTurn && (
              <button
                type="button"
                onClick={handleDeleteTurn}
                disabled={isLoading || deletingTurn}
                className="flex items-center gap-1 rounded px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-red-9/10 hover:text-red-11 disabled:cursor-not-allowed disabled:opacity-40"
                title={isLoading ? t('chat.deleteTurnWhileRunning') : t('chat.deleteTurn')}
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{deletingTurn ? t('chat.deletingTurn') : t('chat.deleteTurn')}</span>
              </button>
            )}
            {canSendToPeer && (
              <button
                onClick={handleSendToPeer}
                className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-hover"
                title={t('chat.sendToPeerPane')}
              >
                {/* The arrow points AT the other column, so the button is read as
                    a direction rather than a generic "send". `peerSide` already
                    accounts for the panes being laid out by flex `order`, which
                    is not their DOM order (see PaneShell). */}
                {peerSide === 'right'
                  ? <ArrowRightToLine className="w-4 h-4" />
                  : <ArrowLeftToLine className="w-4 h-4" />}
              </button>
            )}
            {timeStr && (
              <span className="text-[11px] text-muted-foreground mx-1">{timeStr}</span>
            )}
          </div>
        )}
      </div>

      {/* Image preview modal */}
      {previewImage && (
        <ImageModal image={previewImage} onClose={() => setPreviewImage(null)} />
      )}

      {/* Diff viewer */}
      {showDiffViewer && message.toolCalls && (
        <DiffViewerModal toolCalls={message.toolCalls} cwd={cwd} sessionId={sessionId ?? undefined} onClose={() => setShowDiffViewer(false)} onContentSearch={onContentSearch} />
      )}

      {/* AskQuestion viewer */}
      {showAskQuestionViewer && askQuestionCalls.length > 0 && (
        <AskQuestionViewerModal toolCalls={askQuestionCalls} onClose={() => setShowAskQuestionViewer(false)} />
      )}

      {/* File preview — image via raw <img src>, html in a same-origin iframe
          with the bash SDK (i.e. previewing it runs it), csv as a parsed table,
          excalidraw as a drawing,
          other text as source, md via the rich preview */}
      {previewFile && previewKind === 'image' && (
        <ImageFilePreviewModal key={`${cwd}:${sessionId}:${previewFile}`} filePath={previewFile} cwd={cwd} sessionId={sessionId} onClose={closeFilePreview} />
      )}
      {previewFile && previewKind !== 'image' && previewContent !== null && (
        previewKind === 'html' ? (
          <HtmlPreviewModal
            // `~` and `..` expanded by the server.
            filePath={loadedPreview?.resolvedPath ?? previewFile}
            content={previewContent}
            cwd={cwd}
            onClose={closeFilePreview}
            onContentSearch={onContentSearch}
          />
        ) : previewKind === 'csv' ? (
          <CsvPreviewModal
            filePath={previewFile}
            content={previewContent}
            onClose={closeFilePreview}
          />
        ) : previewKind === 'excalidraw' ? (
          <ExcalidrawPreviewModal
            filePath={previewFile}
            content={previewContent}
            onClose={closeFilePreview}
          />
        ) : previewKind === 'markdown' ? (
          <MdPreviewModal
            filePath={previewFile}
            content={previewContent}
            cwd={cwd || ''}
            onClose={closeFilePreview}
            onOpenLinkedFile={openLinkedFilePreview}
          />
        ) : (
          <TextPreviewModal
            filePath={previewFile}
            content={previewContent}
            onClose={closeFilePreview}
          />
        )
      )}
    </>
  );
});
