'use client';

import { useState, useCallback, useRef, useLayoutEffect, type KeyboardEvent } from 'react';
import { Send, Square, TextCursorInput } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { MobileQuickInstructionsSheet } from './MobileQuickInstructionsSheet';

// Minimal touch-friendly composer for the mobile chat (/m).
// Text + quick instructions + send + stop only — no image paste, no slash menu, no desktop toolbar.
// No dictation button: the phone keyboard's own voice input covers it, and works where
// the browser's speech recognizer does not (e.g. Android without a usable system service).
// Slash text (e.g. skill commands) is sent verbatim and handled by the agent.
interface MobileChatInputProps {
  // Project of the chat — selects the project quick-instruction list.
  cwd: string;
  onSend: (content: string) => void;
  onStop: () => void;
  // True while a run is active (this session is streaming or running elsewhere).
  isRunning: boolean;
  // True when sending is not allowed (mirrors isRunning; kept explicit for clarity).
  disabled: boolean;
}

export function MobileChatInput({ cwd, onSend, onStop, isRunning, disabled }: MobileChatInputProps) {
  const { t } = useTranslation();
  const [input, setInput] = useState('');
  const textareaRef = useRef<HTMLTextAreaElement>(null);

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
    onSend(content);
    setInput('');
  }, [input, disabled, onSend]);

  const [quickOpen, setQuickOpen] = useState(false);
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

  // Mobile-first: plain Enter inserts a newline (the soft-keyboard return key
  // must NOT send), sending is the explicit button. Cmd/Ctrl+Enter stays as a
  // send shortcut for users on a hardware keyboard.
  const handleKeyDown = useCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  }, [submit]);

  return (
    <div className="border-t border-border bg-card px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]">
      <div className="flex items-end gap-1.5">
      <button
        type="button"
        onClick={() => setQuickOpen(true)}
        aria-label={t('chat.quickInstructions')}
        className="flex h-11 w-10 flex-shrink-0 items-center justify-center rounded-full text-muted-foreground active:bg-active"
      >
        <TextCursorInput className="h-5 w-5" />
      </button>
      <textarea
        ref={textareaRef}
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={handleKeyDown}
        rows={1}
        placeholder={t('mobile.messagePlaceholder')}
        className="flex-1 resize-none rounded-2xl border border-border bg-background px-4 py-2.5 text-base leading-snug outline-none focus:border-brand"
      />
      {isRunning ? (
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
