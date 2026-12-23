'use client';

import React, { useState, useCallback, useEffect, useRef, useImperativeHandle, forwardRef } from 'react';
import { useTranslation } from 'react-i18next';
import { isImeKey, toast, confirm } from '@cockpit/shared-ui';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { saveFile, fetchFileText } from './effect/filesClient';

export interface FileEditorHandle {
  save: () => void;
  close: () => void;
  /** Force-mark the editor as dirty (used when content was mutated outside the
   *  contentEditable, e.g. by vi normal-mode commands that auto-enter edit mode). */
  markDirty: () => void;
  isDirty: boolean;
  isSaving: boolean;
}

interface FileEditorInlineProps {
  filePath: string;
  initialContent: string;
  initialMtime?: number;
  cwd: string;
  /** Current visible line number in CodeViewer when entering edit mode (1-based) */
  initialLine?: number;
  onClose: (currentLine: number) => void;
  onSaved?: () => void;
  /** Notify parent of dirty/saving state changes */
  onStateChange?: (state: { isDirty: boolean; isSaving: boolean }) => void;
}

export const FileEditorInline = forwardRef<FileEditorHandle, FileEditorInlineProps>(function FileEditorInline({
  filePath,
  initialContent,
  initialMtime,
  cwd,
  initialLine,
  onClose,
  onSaved,
  onStateChange,
}, ref) {
  const { t } = useTranslation();
  const [content, setContent] = useState(initialContent);
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [conflictState, setConflictState] = useState<{
    show: boolean;
    diskContent?: string;
  }>({ show: false });
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mtimeRef = useRef<number | undefined>(initialMtime);
  /** Get the actual line height (measured and cached on first call) */
  const measuredLineHeight = useRef<number>(0);

  const getLineHeight = useCallback((): number => {
    if (measuredLineHeight.current > 0) return measuredLineHeight.current;
    const ta = textareaRef.current;
    if (!ta) return 20;
    const style = window.getComputedStyle(ta);
    measuredLineHeight.current = parseFloat(style.lineHeight) || 20;
    return measuredLineHeight.current;
  }, []);

  /** Get the current first visible line number (1-based) */
  const getCurrentLine = useCallback((): number => {
    const ta = textareaRef.current;
    if (!ta) return initialLine || 1;
    return Math.floor(ta.scrollTop / getLineHeight()) + 1;
  }, [initialLine, getLineHeight]);

  // Reset state when content changes (file switch)
  useEffect(() => {
    setContent(initialContent);
    setIsDirty(false);
    setConflictState({ show: false });
    mtimeRef.current = initialMtime;
  }, [initialContent, initialMtime]);

  // Notify parent of state changes
  useEffect(() => {
    onStateChange?.({ isDirty, isSaving });
  }, [isDirty, isSaving, onStateChange]);

  // On mount: focus and scroll to the specified line
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.focus();
    if (initialLine && initialLine > 1) {
      const lh = getLineHeight();
      ta.scrollTop = (initialLine - 1) * lh;
      // Place cursor at the beginning of the target line
      const lines = initialContent.split('\n');
      let charPos = 0;
      for (let i = 0; i < Math.min(initialLine - 1, lines.length); i++) {
        charPos += lines[i].length + 1; // +1 for \n
      }
      ta.setSelectionRange(charPos, charPos);
    }

  }, []);

  const handleChange = useCallback((e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const newContent = e.target.value;
    setContent(newContent);
    setIsDirty(newContent !== initialContent);
  }, [initialContent]);

  // Tab key inserts 2 spaces
  const handleKeyDown = useCallback((e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeKey(e)) return;
    if (e.key === 'Tab') {
      e.preventDefault();
      const ta = e.currentTarget;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const value = ta.value;
      const newValue = value.substring(0, start) + '  ' + value.substring(end);
      setContent(newValue);
      setIsDirty(newValue !== initialContent);
      // Restore cursor position
      requestAnimationFrame(() => {
        ta.selectionStart = ta.selectionEnd = start + 2;
      });
    }
  }, [initialContent]);

  const doSave = useCallback(async (skipConflictCheck = false) => {
    setIsSaving(true);
    const exit = await BrowserRuntime.runPromiseExit(
      saveFile({
        cwd,
        path: filePath,
        content,
        expectedMtime: skipConflictCheck ? undefined : mtimeRef.current,
      })
    );
    if (exit._tag === 'Failure') {
      console.error('Error saving file:', exit.cause);
      toast(t('toast.saveFailed'), 'error');
      setIsSaving(false);
      return;
    }
    const result = exit.value;
    const data = result.data;

    if (result.status === 409 && data?.conflict) {
      const readExit = await BrowserRuntime.runPromiseExit(fetchFileText(cwd, filePath));
      if (readExit._tag === 'Success' && readExit.value.ok && typeof readExit.value.data?.content === 'string') {
        setConflictState({ show: true, diskContent: readExit.value.data.content });
      } else {
        setConflictState({ show: true });
      }
      setIsSaving(false);
      return;
    }

    if (!result.ok) {
      console.error('Error saving file: status', result.status);
      toast(t('toast.saveFailed'), 'error');
      setIsSaving(false);
      return;
    }

    const mtime = (data as { mtime?: number } | null)?.mtime;
    if (mtime) mtimeRef.current = mtime;
    setIsDirty(false);
    setConflictState({ show: false });
    toast(t('toast.savedSuccess'), 'success');
    onSaved?.();
    setIsSaving(false);
  }, [cwd, filePath, content, onSaved, t]);

  const handleSave = useCallback(async () => {
    if (!isDirty || isSaving) return;
    await doSave(false);
  }, [isDirty, isSaving, doSave]);

  const handleForceOverwrite = useCallback(async () => {
    setConflictState({ show: false });
    await doSave(true);
  }, [doSave]);

  const handleRevertToDisk = useCallback(() => {
    if (conflictState.diskContent !== undefined) {
      setContent(conflictState.diskContent);
      setIsDirty(conflictState.diskContent !== initialContent);
    }
    setConflictState({ show: false });
    onSaved?.();
  }, [conflictState.diskContent, initialContent, onSaved]);

  // Cmd/Ctrl + S
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        e.preventDefault();
        handleSave();
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [handleSave]);

  const handleClose = useCallback(async () => {
    if (isDirty) {
      const ok = await confirm(t('fileEditor.unsavedConfirm'), { danger: true, confirmText: t('fileEditor.discardChanges'), cancelText: t('fileEditor.continueEditing') });
      if (!ok) return;
    }
    onClose(getCurrentLine());
  }, [isDirty, onClose, getCurrentLine]);

  // ESC to close
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        handleClose();
      }
    };
    document.addEventListener('keydown', handler, true);
    return () => document.removeEventListener('keydown', handler, true);
  }, [handleClose]);

  // Expose imperative handle
  useImperativeHandle(ref, () => ({
    save: handleSave,
    close: handleClose,
    markDirty: () => { /* legacy: not wired; CodeViewer is the active edit surface */ },
    get isDirty() { return isDirty; },
    get isSaving() { return isSaving; },
  }), [handleSave, handleClose, isDirty, isSaving]);

  // Line count (calculated from content)
  const lineCount = content.split('\n').length;
  const lineNumChars = Math.max(4, String(lineCount).length);
  const lineNumberWidth = `${lineNumChars + 2}ch`;

  return (
    <div className="flex flex-col h-full">
      {/* Conflict warning bar */}
      {conflictState.show && (
        <div className="px-4 py-2 bg-amber-500/15 border-b border-amber-500/30 flex items-center gap-3 flex-shrink-0">
          <svg className="w-5 h-5 text-amber-11 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
          </svg>
          <span className="text-sm text-foreground flex-1">
            {t('fileEditor.externallyModified')}
          </span>
          <div className="flex items-center gap-2">
            <button
              onClick={handleRevertToDisk}
              className="px-3 py-1 text-sm rounded border border-border hover:bg-hover transition-colors"
            >
              {t('fileEditor.useDiskVersion')}
            </button>
            <button
              onClick={handleForceOverwrite}
              className="px-3 py-1 text-sm rounded bg-amber-500 text-white hover:bg-amber-600 transition-colors"
            >
              {t('fileEditor.forceOverwrite')}
            </button>
          </div>
        </div>
      )}

      {/* Editor area with line numbers */}
      <div className="flex-1 overflow-hidden flex bg-secondary">
        {/* Line number column */}
        <LineNumbers lineCount={lineCount} width={lineNumberWidth} textareaRef={textareaRef} />
        {/* textarea */}
        <textarea
          ref={textareaRef}
          value={content}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          spellCheck={false}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          className="flex-1 bg-secondary text-foreground font-mono text-sm leading-5 px-3 py-0 outline-none resize-none overflow-auto"
          style={{
            tabSize: 2,
            whiteSpace: 'pre',
            overflowWrap: 'normal',
          }}
        />
      </div>
    </div>
  );
});

/**
 * Line number column component — synced with textarea scroll
 */
function LineNumbers({
  lineCount,
  width,
  textareaRef,
}: {
  lineCount: number;
  width: string | number;
  textareaRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const lineNumRef = useRef<HTMLDivElement>(null);

  // Sync scroll
  useEffect(() => {
    const ta = textareaRef.current;
    if (!ta) return;

    const syncScroll = () => {
      if (lineNumRef.current) {
        lineNumRef.current.scrollTop = ta.scrollTop;
      }
    };

    ta.addEventListener('scroll', syncScroll);
    return () => ta.removeEventListener('scroll', syncScroll);
  }, [textareaRef]);

  const lines = [];
  for (let i = 1; i <= lineCount; i++) {
    lines.push(
      <div key={i} className="text-right text-muted-foreground/50 select-none leading-5 pr-3">
        {i}
      </div>
    );
  }

  return (
    <div
      ref={lineNumRef}
      className="flex-shrink-0 font-mono text-sm overflow-hidden"
      style={{ width }}
    >
      {lines}
    </div>
  );
}

// Keep backward-compatible export name
export { FileEditorInline as FileEditorModal };
