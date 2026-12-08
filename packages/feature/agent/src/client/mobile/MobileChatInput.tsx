'use client';

import { useState, useCallback, useRef, useLayoutEffect, type KeyboardEvent } from 'react';
import { Send, Square, TextCursorInput } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { CommandAutocompleteMenu, useCommandAutocomplete } from '../commandAutocomplete';
import { CommandTextarea } from '../CommandTextarea';
import { MobileQuickInstructionsSheet } from './MobileQuickInstructionsSheet';

interface MobileChatInputProps {
  // Project of the chat — selects the project quick-instruction list.
  cwd: string;
  sessionId?: string;
  isActive: boolean;
  // May reject (a mid-run injection the server refused): the text is handed back.
  onSend: (content: string) => void | Promise<void>;
  onStop: () => void;
  // True while a run is active (this session is streaming or running elsewhere).
  isRunning: boolean;
  // True when sending is not allowed — running on an engine that cannot take
  // mid-run input. Engines that can keep the composer live during a run.
  disabled: boolean;
}

export function MobileChatInput({ cwd, sessionId, isActive, onSend, onStop, isRunning, disabled }: MobileChatInputProps) {
  const { t } = useTranslation();
  const [input, setInput] = useState('');
  const [focus, setFocus] = useState<'initial' | 'focused' | 'blurred'>('initial');
  const [quickOpen, setQuickOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const autocomplete = useCommandAutocomplete({
    value: input,
    onChange: setInput,
    textareaRef,
    selfSessionId: sessionId,
    registryEnabled: focus !== 'initial',
    menuEnabled: isActive && focus === 'focused' && !quickOpen,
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

  const submit = useCallback(() => {
    const content = input.trim();
    if (!content || disabled) return;
    setInput('');
    void Promise.resolve(onSend(content)).catch(() => {
      // Never overwrite something typed meanwhile.
      setInput((prev) => prev || content);
    });
  }, [input, disabled, onSend]);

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

  // The menu gets first pick of navigation and selection keys. Otherwise plain
  // Enter inserts a newline, and Cmd/Ctrl+Enter sends from a hardware keyboard.
  const handleAutocompleteKeyDown = autocomplete.handleKeyDown;
  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || handleAutocompleteKeyDown(e)) return;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      submit();
    }
  }, [handleAutocompleteKeyDown, submit]);

  return (
    <div className="border-t border-border bg-card px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      <div className="relative flex items-end gap-1.5">
        <CommandAutocompleteMenu
          ac={autocomplete}
          className="absolute inset-x-0 bottom-full z-20 mb-2 max-h-[min(15rem,40dvh)] overscroll-contain"
        />
        <button
          type="button"
          onClick={() => setQuickOpen(true)}
          aria-label={t('chat.quickInstructions')}
          className="flex h-11 w-10 flex-shrink-0 items-center justify-center rounded-full text-muted-foreground active:bg-active"
        >
          <TextCursorInput className="h-5 w-5" />
        </button>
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
          placeholder={t('mobile.messagePlaceholder')}
          wrapperClassName="flex-1 min-w-0"
          boxClassName="rounded-2xl border border-border px-4 py-2.5 text-base leading-snug"
          colorClassName="bg-background text-foreground"
          className="scrollbar-hide resize-none outline-none focus:border-brand"
        />
        {/* Running: Stop, until there is text that can join the run — then Send
            takes the slot (Stop is back as soon as the box is empty again). */}
        {isRunning && (disabled || !input.trim()) ? (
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
            onClick={submit}
            disabled={disabled || !input.trim()}
            aria-label={t('mobile.send')}
            className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full bg-brand text-white active:scale-95 disabled:opacity-40"
          >
            <Send className="h-5 w-5" />
          </button>
        )}
      </div>
      {quickOpen && (
        <MobileQuickInstructionsSheet
          cwd={cwd}
          onInsert={insertInstruction}
          onClose={() => setQuickOpen(false)}
        />
      )}
    </div>
  );
}
