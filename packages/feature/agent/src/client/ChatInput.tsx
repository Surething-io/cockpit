'use client';

import { useState, useEffect, useLayoutEffect, useRef, KeyboardEvent, ClipboardEvent, useCallback, useMemo, memo } from 'react';
import type { ImageInfo, ChatEngine } from './types';
import { useTranslation } from 'react-i18next';
import { FilePlus, ListPlus, Square, TextCursorInput } from 'lucide-react';
import { Button, isImeKey, ImagePreview, toast } from '@cockpit/shared-ui';
import { ProjectFilePicker } from '@cockpit/feature-explorer';
import { QuickInstructionsPopover } from './QuickInstructionsPopover';
import { useCommandAutocomplete, CommandAutocompleteMenu, type CommandInfo } from './commandAutocomplete';
import { CommandTextarea } from './CommandTextarea';
import { stripPinMarker } from './pinnedInstructions';
import { handleComposerFileShortcut, useComposerFilePicker } from './useComposerFilePicker';

// Migrated from src/components/project/ChatInput.tsx.

const MAX_IMAGE_SIZE = 5 * 1024 * 1024; // 5MB

interface ChatInputProps {
  onSend: (message: string, images?: ImageInfo[]) => void;
  /**
   * Queue instead of send (Cmd/Ctrl+Enter, or the button shown while running): the
   * message waits for the live turn to finish and then starts the next one. Enter
   * keeps sending — into the live turn when the engine takes mid-run input.
   */
  onQueue?: (message: string, images?: ImageInfo[]) => void;
  /** Queue a quick-instruction group's steps in order (its "run all"). */
  onRunGroup?: (steps: string[]) => void;
  disabled?: boolean;
  /** A run is live but takes messages: Enter sends into it (see Chat's handleSend). */
  running?: boolean;
  /** Stops the live run; shown as a button right of the textarea while `running`. */
  onStop?: () => void;
  cwd?: string;
  engine?: ChatEngine;
  onShowGitStatus?: () => void;
  onShowComments?: () => void;
  /** Tint the comments button only when the project has comments */
  hasComments?: boolean;
  onOpenNote?: () => void;
  /** Draft text and pending images, optionally owned by the parent.
   *
   *  Side-by-side portals the focused pane's composer into a shared slot, and a
   *  portal that changes container is an unmount + remount as far as React is
   *  concerned — local draft state would be destroyed on every focus change.
   *  Chat outlives that, so it holds these instead. The setters are passed as
   *  Dispatch, not as value+onChange, because several call sites here use the
   *  functional form. Omitted (any standalone use) falls back to local state. */
  draft?: string;
  setDraft?: React.Dispatch<React.SetStateAction<string>>;
  draftImages?: ImageInfo[];
  setDraftImages?: React.Dispatch<React.SetStateAction<ImageInfo[]>>;
  /** Predicted next prompt: shown as the placeholder, Tab on an empty box accepts it (no send). */
  suggestion?: string | null;
  /** The session this composer sends into; left out of the `@` menu. */
  sessionId?: string;
  /** Bumped by the parent to move focus into the box, caret at the end (e.g. after
   *  the pinned dock filled it). Only a change focuses — not the value at mount. */
  focusRequest?: number;
}

export const ChatInput = memo(function ChatInput({ onSend, onQueue, onRunGroup, disabled, running, onStop, cwd, engine: _engine, onShowGitStatus, onShowComments, hasComments, onOpenNote, draft, setDraft, draftImages, setDraftImages, suggestion, sessionId, focusRequest }: ChatInputProps) {
  const { t } = useTranslation();
  const localInput = useState('');
  const localImages = useState<ImageInfo[]>([]);
  const [input, setInput] = draft !== undefined && setDraft ? ([draft, setDraft] as const) : localInput;
  const [images, setImages] =
    draftImages !== undefined && setDraftImages ? ([draftImages, setDraftImages] as const) : localImages;
  const [showQuickInstructions, setShowQuickInstructions] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const { cwd: pickerCwd, open: openFilePicker, select: selectFile, close: closeFilePicker } =
    useComposerFilePicker(cwd, textareaRef, setInput);
  const insertFileLabel = t('quickFileOpen.insertTitle', { defaultValue: 'Insert file path' });
  // Wraps the quick-instructions trigger + its popover; the popover measures
  // outside-click against this so the trigger can close what it opened.
  const quickInstructionsAnchorRef = useRef<HTMLDivElement>(null);

  // Parent-requested focus. Compared against the value seen at mount so a remount
  // (Side-by-side re-portals the composer) doesn't steal focus. Runs after commit,
  // so the caret lands at the end of the already-updated draft.
  const seenFocusRequest = useRef(focusRequest);
  useEffect(() => {
    if (focusRequest === seenFocusRequest.current) return;
    seenFocusRequest.current = focusRequest;
    const ta = textareaRef.current;
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
  }, [focusRequest]);

  // Auto-adjust textarea height
  const adjustTextareaHeight = useCallback(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;

    // Reset height to get the correct scrollHeight
    textarea.style.height = 'auto';
    // Set new height: min 38px (single line), max 200px (approx 8-10 lines)
    const minHeight = 38;
    const maxHeight = 200;
    const newHeight = Math.max(minHeight, Math.min(textarea.scrollHeight, maxHeight));
    textarea.style.height = `${newHeight}px`;
  }, []);

  // Adjust height when input changes (useLayoutEffect: runs synchronously before paint to avoid double-paint flicker)
  useLayoutEffect(() => {
    adjustTextareaHeight();
  }, [input, adjustTextareaHeight]);

  // ...and when its width changes. The height follows the wrapped text, and
  // the wrap follows the width: measured while the pane was narrow (first
  // layout, sidebar open, a rotated phone) the empty box kept a 3-6 line
  // height after it widened, because nothing re-measured until the user typed.
  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea || typeof ResizeObserver === 'undefined') return;
    let width = textarea.clientWidth;
    const observer = new ResizeObserver(() => {
      if (textarea.clientWidth === width) return; // our own height change, not a re-wrap
      width = textarea.clientWidth;
      adjustTextareaHeight();
    });
    observer.observe(textarea);
    return () => observer.disconnect();
  }, [adjustTextareaHeight]);

  // Client-side commands that perform a UI action instead of expanding to a prompt.
  // `/plan` toggles plan mode (consumed in Chat.wrappedHandleSend) — only on claude engines.
  const localCommands = useMemo<CommandInfo[]>(() => {
    const isClaude = !_engine || _engine === 'claude';
    if (!isClaude) return [];
    return [{
      name: '/plan',
      description: 'Enable plan mode (read-only). /plan <task> to plan a task; /plan off to disable.',
      source: 'builtin',
      argumentHint: '[task|off]',
    }];
  }, [_engine]);

  const commandAutocomplete = useCommandAutocomplete({
    value: input,
    onChange: setInput,
    textareaRef,
    extraCommands: localCommands,
    selfSessionId: sessionId,
    menuEnabled: !pickerCwd,
  });

  const handleSend = useCallback((mode: 'send' | 'queue' = 'send') => {
    const trimmed = input.trim();
    const hasContent = trimmed || images.length > 0;
    if (!hasContent) return;
    // Queueing is never gated on `disabled`: a run that takes no input is exactly
    // when a message has to wait for the next turn.
    const deliver = mode === 'queue' && onQueue ? onQueue : disabled ? null : onSend;
    if (!deliver) return;

    // Clear BEFORE delivering: a delivery that is refused hands the text and images back
    // synchronously (useQueuedSend's restoreDraft), and a clear after it would erase that.
    const attached = images.length > 0 ? images : undefined;
    setInput('');
    setImages([]);
    // Reset textarea height
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
    // Slash/at commands (/qa, @new-branch, user skills, multi-line) are resolved
    // server-side by resolveCommandPrompt — send the raw text so the displayed
    // message stays readable and a single resolver handles builtins + skills +
    // sequential multi-command.
    deliver(trimmed, attached);
  }, [input, images, disabled, onSend, onQueue]);

  // Quick instructions send immediately and bypass `input` entirely, so whatever the
  // user has half-typed in the textarea is left untouched. Gated on `disabled`
  // for the same reason handleSend is — the stream can't accept it yet.
  const handleQuickInstruction = useCallback((instruction: string) => {
    if (disabled) return;
    // The `*` pin marker is filing, not content — never sent.
    onSend(stripPinMarker(instruction));
  }, [disabled, onSend]);

  // "Fill the box, don't send." APPENDS rather than replaces — the use case is
  // stacking a canned instruction onto something half-typed, and a silent overwrite
  // would eat that. NOT gated on `disabled`: this issues no request, and queueing
  // up the next message while a reply streams is exactly when it is wanted.
  const handleInsertQuickInstruction = useCallback((raw: string) => {
    const instruction = stripPinMarker(raw);
    setInput((prev) => {
      // trimEnd first, THEN test: a box holding only whitespace is "empty" here,
      // and testing `prev` raw would prefix the instruction with a stray newline.
      const head = prev.replace(/\s+$/, '');
      return head ? `${head}\n${instruction}` : instruction;
    });
    // rAF, not a direct call: the popover unmounts in this same commit and the
    // caret must be set against the post-update value, not the pre-update one.
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
  }, []);

  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Check if IME composition is in progress (e.g., Chinese pinyin input)
    if (isImeKey(e)) {
      return;
    }

    if (handleComposerFileShortcut(e, openFilePicker)) return;

    // Command list keyboard navigation takes precedence over send.
    if (commandAutocomplete.handleKeyDown(e)) return;

    // Accept the suggestion into the box. Only on an empty box, so Tab keeps moving focus otherwise.
    if (e.key === 'Tab' && !e.shiftKey && suggestion && !input) {
      e.preventDefault();
      setInput(suggestion);
      return;
    }

    // Cmd/Ctrl+Enter queues for after the live turn; plain Enter sends (excluding IME composition state)
    if (e.key === 'Enter' && !e.shiftKey && !isImeKey(e)) {
      e.preventDefault();
      handleSend((e.metaKey || e.ctrlKey) && onQueue ? 'queue' : 'send');
    }
  }, [commandAutocomplete, handleSend, suggestion, input, setInput, onQueue, openFilePicker]);

  const handlePaste = useCallback((e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;

    const supportedTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const;

    for (const item of Array.from(items)) {
      const mediaType = supportedTypes.find((t) => item.type === t);
      if (mediaType) {
        e.preventDefault();

        const file = item.getAsFile();
        if (!file) continue;

        // Check file size
        if (file.size > MAX_IMAGE_SIZE) {
          toast(t('chat.imageSizeLimit', { size: (file.size / 1024 / 1024).toFixed(2) }), 'error');
          continue;
        }

        const reader = new FileReader();
        reader.onload = (event) => {
          const dataUrl = event.target?.result as string;
          if (!dataUrl) return;

          // Extract base64 portion from data URL (compatible with all MIME types)
          const base64Data = dataUrl.replace(/^data:image\/\w+;base64,/, '');

          const newImage: ImageInfo = {
            id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
            data: base64Data,
            preview: dataUrl,
            media_type: mediaType,
          };

          setImages((prev) => [...prev, newImage]);
        };
        reader.readAsDataURL(file);
      }
    }
  }, [t]);

  const handleRemoveImage = useCallback((id: string) => {
    setImages((prev) => prev.filter((img) => img.id !== id));
  }, []);

  return (
    <div className="bg-card relative">
      <ImagePreview images={images} onRemove={handleRemoveImage} disabled={disabled} />

      {/* Command candidate list. z-20 lifts it over the pinned-instructions
          dock (z-10), which floats over the bottom of the message area. */}
      <CommandAutocompleteMenu
        ac={commandAutocomplete}
        className="absolute bottom-full left-0 right-0 z-20 mx-4 mb-2 max-h-64"
      />

      <div className="flex gap-2 items-end p-4">
        {/* Git view changes button - clickable even during generation */}
        {onShowGitStatus && (
          <button
            onClick={onShowGitStatus}
            className="p-2 text-brand hover:text-teal-10 hover:bg-brand/10 active:bg-brand/20 active:scale-95 rounded-lg transition-all"
            title={t('chat.viewGitChanges')}
          >
            {/* Git branch icon */}
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <circle cx="6" cy="6" r="2" strokeWidth={2} />
              <circle cx="18" cy="6" r="2" strokeWidth={2} />
              <circle cx="6" cy="18" r="2" strokeWidth={2} />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 8v10M18 8v4c0 2-2 4-6 4" />
            </svg>
          </button>
        )}

        {/* View comments button */}
        {onShowComments && (
          <button
            onClick={onShowComments}
            className={`p-2 rounded-lg transition-all active:scale-95 ${
              hasComments
                ? 'text-amber-11 hover:text-amber-10 hover:bg-amber-9/10 active:bg-amber-9/20'
                : 'text-muted-foreground hover:text-foreground hover:bg-hover active:bg-muted'
            }`}
            title={t('chat.viewAllComments')}
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z" />
            </svg>
          </button>
        )}

        {/* Project notes button */}
        {onOpenNote && (
          <button
            onClick={onOpenNote}
            className="p-2 text-muted-foreground hover:text-foreground hover:bg-hover active:bg-muted active:scale-95 rounded-lg transition-all"
            title={t('chat.projectNotes')}
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
            </svg>
          </button>
        )}

        {cwd && (
          <Button
            variant="text"
            size="sm"
            icon={<FilePlus aria-hidden className="h-5 w-5" />}
            title={insertFileLabel}
            aria-label={insertFileLabel}
            aria-haspopup="dialog"
            aria-expanded={!!pickerCwd}
            onClick={openFilePicker}
          />
        )}

        {/* Quick instructions button */}
        <div className="relative" ref={quickInstructionsAnchorRef}>
          <button
            onClick={() => setShowQuickInstructions(!showQuickInstructions)}
            className={`p-2 rounded-lg transition-all ${
              showQuickInstructions
                ? 'text-brand bg-brand/10'
                : 'text-muted-foreground hover:text-foreground hover:bg-hover active:bg-muted active:scale-95'
            }`}
            title={t('chat.quickInstructions')}
          >
            <TextCursorInput className="w-5 h-5" />
          </button>
          {showQuickInstructions && (
            <QuickInstructionsPopover
              cwd={cwd}
              anchorRef={quickInstructionsAnchorRef}
              onClose={() => setShowQuickInstructions(false)}
              onSelect={handleQuickInstruction}
              onInsert={handleInsertQuickInstruction}
              onRunGroup={onRunGroup}
            />
          )}
        </div>

        <CommandTextarea
          textareaRef={textareaRef}
          matchLine={commandAutocomplete.matchLine}
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            commandAutocomplete.trackCaret(e.target);
          }}
          onSelect={(e) => commandAutocomplete.trackCaret(e.currentTarget)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          placeholder={disabled && !onQueue ? t('chat.placeholderDisabled') : running ? t(onQueue ? 'chat.placeholderRunningQueue' : 'chat.placeholderRunning') : suggestion || t('chat.placeholder')}
          rows={1}
          wrapperClassName="flex-1 min-w-0"
          boxClassName="px-4 py-2 border border-border rounded-lg"
          colorClassName="bg-card text-foreground"
          className="resize-none focus:outline-none focus:ring-2 focus:ring-ring"
        />

        {/* Queue button - the clickable twin of Cmd/Ctrl+Enter, only while a run is live */}
        {running && onQueue && (
          <button
            onClick={() => handleSend('queue')}
            disabled={!input.trim() && images.length === 0}
            className="p-2 text-muted-foreground hover:text-foreground hover:bg-hover active:bg-muted active:scale-95 rounded-lg transition-all disabled:opacity-40 disabled:pointer-events-none"
            title={t('chat.queueMessage')}
            aria-label={t('chat.queueMessage')}
          >
            <ListPlus className="w-5 h-5" />
          </button>
        )}

        {/* Stop button - the clickable twin of ESC, only while a run is live */}
        {running && onStop && (
          <button
            onClick={onStop}
            className="p-2 text-red-11 hover:bg-red-500/10 active:bg-red-500/20 active:scale-95 rounded-lg transition-all"
            title={t('chat.stopRun')}
            aria-label={t('chat.stopRun')}
          >
            <Square className="w-5 h-5" fill="currentColor" />
          </button>
        )}
      </div>

      {pickerCwd && <ProjectFilePicker key={pickerCwd} cwd={pickerCwd} onSelectFile={selectFile} onClose={closeFilePicker} />}
    </div>
  );
});
