'use client';

import { useState, useCallback, useRef, useLayoutEffect, type KeyboardEvent, type MutableRefObject } from 'react';
import { Button, isImeKey } from '@cockpit/shared-ui';
import { ProjectFilePicker } from '@cockpit/feature-explorer';
import { CornerDownRight, FilePlus, GitBranch, ListOrdered, ListPlus, Send, Square, TextCursorInput, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { CommandAutocompleteMenu, useCommandAutocomplete } from '../commandAutocomplete';
import { CommandTextarea } from '../CommandTextarea';
import { MobileQuickInstructionsSheet } from './MobileQuickInstructionsSheet';
import { handleComposerFileShortcut, useComposerFilePicker } from '../useComposerFilePicker';

interface MobileChatInputProps {
  // Project of the chat — selects the project quick-instruction list.
  cwd: string;
  sessionId?: string;
  isActive: boolean;
  // May reject (a mid-run injection the server refused): the text is handed back.
  // While a run is live it joins that run, or waits for the next turn where it cannot.
  onSend: (content: string) => void | Promise<void>;
  // Run messages one after another, each after the previous turn has finished
  // (the queue button, and a quick-instruction group's remaining steps).
  onQueue: (steps: string[]) => void | Promise<void>;
  // Filled in here: hands a message the queue refused back to the box.
  restoreDraftRef: MutableRefObject<(text: string) => void>;
  onStop: () => void;
  // True while a run is active (this session is streaming or running elsewhere).
  isRunning: boolean;
  // Opens the project's git changes — the desktop composer's git button. Usable mid-run.
  onShowGitChanges?: () => void;
  // The engine's predicted next message (see useChatStream's promptSuggestion), or null.
  suggestion?: string | null;
  // Desktop popup: keys as in the desktop composer — Enter sends, Shift+Enter is a
  // newline, Cmd/Ctrl+Enter queues. On a phone Enter is the only way to a newline.
  enterSends?: boolean;
  // Desktop popup: an example message shown in the empty box, which Tab fills in. A
  // predicted next message takes its place. One line: the box is narrow.
  starter?: string;
}

export function MobileChatInput({ cwd, sessionId, isActive, onSend, onQueue, restoreDraftRef, onStop, isRunning, onShowGitChanges, suggestion, enterSends = false, starter }: MobileChatInputProps) {
  const { t } = useTranslation();
  const [input, setInput] = useState('');
  restoreDraftRef.current = (text: string) => setInput((prev) => prev || text);
  // A quick-instruction group picked from the sheet: its first step is in the box,
  // the rest wait here and follow it in order once the box is sent. A tap only ever
  // fills on /m (see MobileQuickInstructionsSheet); sending stays an explicit act.
  const [armedSteps, setArmedSteps] = useState<string[]>([]);
  const [focus, setFocus] = useState<'initial' | 'focused' | 'blurred'>('initial');
  const [quickOpen, setQuickOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const { cwd: pickerCwd, open: openFilePicker, select: selectFile, close: closeFilePicker } =
    useComposerFilePicker(isActive ? cwd : undefined, textareaRef, setInput);
  const insertFileLabel = t('quickFileOpen.insertTitle', { defaultValue: 'Insert file path' });
  const autocomplete = useCommandAutocomplete({
    value: input,
    onChange: setInput,
    textareaRef,
    selfSessionId: sessionId,
    registryEnabled: focus !== 'initial',
    menuEnabled: isActive && focus === 'focused' && !quickOpen && !pickerCwd,
  });

  // Auto-grow the textarea up to a few lines.
  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    // scrollHeight excludes borders, but the assigned height includes them.
    const borderHeight = el.offsetHeight - el.clientHeight;
    el.style.height = `${Math.min(el.scrollHeight + borderHeight, 140)}px`;
  }, [input]);

  const submit = useCallback((mode: 'send' | 'queue' = 'send') => {
    const content = input.trim();
    if (!content) return;
    setInput('');
    const armed = armedSteps;
    setArmedSteps([]);
    const delivery = armed.length > 0 || mode === 'queue' ? onQueue([content, ...armed]) : onSend(content);
    void Promise.resolve(delivery).catch(() => {
      // Never overwrite something typed meanwhile.
      setInput((prev) => prev || content);
    });
  }, [input, armedSteps, onSend, onQueue]);

  const runGroup = useCallback((steps: string[]) => {
    setQuickOpen(false);
    setInput(steps[0] ?? '');
    setArmedSteps(steps.slice(1));
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
  }, []);

  // Same as the desktop ChatInput: APPEND on a new line, never overwrite what is
  // half-typed, and allowed mid-run since it sends nothing.
  const insertInstruction = useCallback((text: string) => {
    setQuickOpen(false);
    setInput((prev) => {
      const head = prev.replace(/\s+$/, '');
      return head ? `${head}\n${text}` : text;
    });
    // After the sheet unmounts and the value commits, so the caret lands at the end.
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
  }, []);

  // No Tab key on a phone screen: the suggestion is a chip above the box, and a tap fills it
  // in (the /m rule — a tap fills, sending stays an explicit act). Only while the
  // box is empty and idle, the same condition under which the desktop shows it.
  const showSuggestion = !!suggestion && !input && !isRunning && armedSteps.length === 0;
  const shownStarter = showSuggestion || input || armedSteps.length > 0 ? undefined : starter;
  // What Tab fills in: always something on screen, the chip or the example.
  const tabFill = showSuggestion ? suggestion : shownStarter;
  const fill = useCallback((text: string) => {
    setInput(text);
    requestAnimationFrame(() => {
      const ta = textareaRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });
  }, []);

  // The menu gets first pick of navigation and selection keys. Otherwise plain
  // Enter inserts a newline, and Cmd/Ctrl+Enter sends from a hardware keyboard.
  const handleAutocompleteKeyDown = autocomplete.handleKeyDown;
  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeKey(e) || handleComposerFileShortcut(e, openFilePicker) || handleAutocompleteKeyDown(e)) return;
    if (e.key === 'Tab' && !e.shiftKey && tabFill) {
      e.preventDefault();
      fill(tabFill);
      return;
    }
    if (e.key !== 'Enter') return;
    const mod = e.metaKey || e.ctrlKey;
    if (enterSends ? e.shiftKey : !mod) return;
    e.preventDefault();
    submit(enterSends && mod ? 'queue' : 'send');
  }, [handleAutocompleteKeyDown, submit, enterSends, tabFill, fill, openFilePicker]);

  return (
    <div className="border-t border-border bg-card px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      {armedSteps.length > 0 && (
        <div className="mb-1.5 flex items-center gap-1.5 rounded-lg bg-brand/10 px-2.5 py-1.5 text-xs text-brand">
          <ListOrdered className="h-3.5 w-3.5 flex-shrink-0" />
          <span className="min-w-0 flex-1 truncate">{t('chat.queueArmed', { count: armedSteps.length })}</span>
          <button
            type="button"
            onClick={() => setArmedSteps([])}
            aria-label={t('common.cancel')}
            className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded text-muted-foreground active:bg-active"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}
      {showSuggestion && (
        <button
          type="button"
          onClick={() => fill(suggestion)}
          aria-label={t('mobile.useSuggestion')}
          data-testid="mobile-prompt-suggestion"
          className="mb-1.5 flex w-full items-center gap-1.5 rounded-lg bg-brand/10 px-2.5 py-1.5 text-left text-xs text-brand active:bg-brand/20"
        >
          <CornerDownRight className="h-3.5 w-3.5 flex-shrink-0" />
          <span className="min-w-0 flex-1 truncate">{suggestion}</span>
        </button>
      )}
      <div className="relative flex items-end gap-1.5">
        <CommandAutocompleteMenu
          ac={autocomplete}
          className="absolute inset-x-0 bottom-full z-20 mb-2 max-h-[min(15rem,40dvh)] overscroll-contain"
        />
        {onShowGitChanges && (
          <button
            type="button"
            onClick={onShowGitChanges}
            aria-label={t('chat.viewGitChanges')}
            className="flex h-11 w-9 flex-shrink-0 items-center justify-center rounded-full text-brand active:bg-brand/10"
          >
            <GitBranch className="h-5 w-5" />
          </button>
        )}
        <button
          type="button"
          onClick={() => setQuickOpen(true)}
          aria-label={t('chat.quickInstructions')}
          className="flex h-11 w-9 flex-shrink-0 items-center justify-center rounded-full text-muted-foreground active:bg-active"
        >
          <TextCursorInput className="h-5 w-5" />
        </button>
        {cwd && (
          <Button
            variant="text"
            size="sm"
            className="h-11 w-9 shrink-0 justify-center"
            icon={<FilePlus aria-hidden className="h-5 w-5" />}
            title={insertFileLabel}
            aria-label={insertFileLabel}
            aria-haspopup="dialog"
            aria-expanded={!!pickerCwd}
            onClick={openFilePicker}
          />
        )}
        <CommandTextarea
          textareaRef={textareaRef}
          matchLine={autocomplete.matchLine}
          value={input}
          onChange={(e) => {
            setInput(e.target.value);
            autocomplete.trackCaret(e.target);
          }}
          onSelect={(e) => autocomplete.trackCaret(e.currentTarget)}
          onFocus={(e) => {
            setFocus('focused');
            autocomplete.trackCaret(e.currentTarget);
          }}
          onBlur={() => setFocus('blurred')}
          onKeyDown={handleKeyDown}
          rows={1}
          placeholder={shownStarter ?? t('mobile.messagePlaceholder')}
          wrapperClassName="flex-1 min-w-0"
          boxClassName="rounded-2xl border border-border px-4 py-2.5 text-base leading-snug"
          colorClassName="bg-background text-foreground"
          className="scrollbar-hide resize-none outline-none focus:border-brand"
        />
        {/* Running with text: queue it for after this turn, beside Send (which joins the turn). */}
        {isRunning && input.trim() && (
          <button
            type="button"
            onClick={() => submit('queue')}
            aria-label={t('chat.queueMessage')}
            className="flex h-11 w-10 flex-shrink-0 items-center justify-center rounded-full text-brand active:bg-active"
          >
            <ListPlus className="h-5 w-5" />
          </button>
        )}
        {/* Running: Stop, until there is text that can join the run — then Send
            takes the slot (Stop is back as soon as the box is empty again). */}
        {isRunning && !input.trim() ? (
          <button
            type="button"
            onClick={onStop}
            aria-label={t('mobile.stop')}
            className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-red-500 text-white active:scale-95"
          >
            <Square className="h-5 w-5" fill="currentColor" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => submit()}
            disabled={!input.trim()}
            aria-label={t('mobile.send')}
            className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-brand text-white active:scale-95 disabled:opacity-40"
          >
            <Send className="h-5 w-5" />
          </button>
        )}
      </div>
      {pickerCwd && <ProjectFilePicker key={pickerCwd} cwd={pickerCwd} onSelectFile={selectFile} onClose={closeFilePicker} />}
      {quickOpen && (
        <MobileQuickInstructionsSheet
          cwd={cwd}
          onInsert={insertInstruction}
          onRunGroup={runGroup}
          onClose={() => setQuickOpen(false)}
        />
      )}
    </div>
  );
}
