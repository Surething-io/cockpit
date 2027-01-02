import { useCallback, useEffect, useRef, useState, type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type RefObject, type SetStateAction } from 'react';
import { isImeKey } from '@cockpit/shared-ui';

export function handleComposerFileShortcut(e: ReactKeyboardEvent, open: () => boolean): boolean {
  if (e.defaultPrevented || isImeKey(e) || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'p') return false;
  if (!open()) return false;
  // Explorer listens on document and otherwise changes panels before the user
  // can pick anything. This shortcut is local to the focused composer.
  e.preventDefault();
  e.stopPropagation();
  return true;
}

export function insertComposerPath(text: string, start: number, end: number, path: string) {
  const before = text.slice(0, start);
  const after = text.slice(end);
  // A filename must not become an @ mention or a leading ! shell command.
  const relativePath = /^[!@]/.test(path) ? `./${path}` : path;
  const longestRun = relativePath.match(/`+/g)?.reduce((max, run) => Math.max(max, run.length), 0) ?? 0;
  const fence = '`'.repeat(longestRun + 1);
  // CommonMark strips one enclosing space from a padded code span. Use that
  // to separate edge backticks from the delimiter and preserve edge spaces.
  const pad = /[ `]$|^[ `]/.test(relativePath) && /[^ ]/.test(relativePath) ? ' ' : '';
  const codePath = `${fence}${pad}${relativePath}${pad}${fence}`;
  const leading = before && !/\s$/.test(before) ? ' ' : '';
  const trailing = after && !/^\s/.test(after) ? ' ' : '';
  const inserted = before + leading + codePath;
  return { text: inserted + trailing + after, caret: inserted.length };
}

export function useComposerFilePicker(
  cwd: string | undefined,
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  setInput: Dispatch<SetStateAction<string>>,
) {
  const [project, setProject] = useState<string>();
  const range = useRef<{ draft: string; start: number; end: number } | null>(null);
  const open = useCallback(() => {
    const textarea = textareaRef.current;
    if (!cwd || !textarea) return false;
    range.current = { draft: textarea.value, start: textarea.selectionStart, end: textarea.selectionEnd };
    setProject(cwd);
    return true;
  }, [cwd, textareaRef]);

  useEffect(() => {
    if (project && project !== cwd) {
      range.current = null;
      setProject(undefined);
    }
  }, [cwd, project]);

  const select = useCallback((path: string) => {
    const textarea = textareaRef.current;
    const saved = range.current;
    if (!textarea || !saved || project !== cwd) return;
    const draft = textarea.value;
    // If an external action edited the draft while the picker was open, append
    // instead of replacing a range that no longer refers to the same text.
    const start = draft === saved.draft ? saved.start : draft.length;
    const end = draft === saved.draft ? saved.end : draft.length;
    const next = insertComposerPath(draft, start, end, path);
    range.current = { draft: next.text, start: next.caret, end: next.caret };
    setInput(next.text);
  }, [cwd, project, setInput, textareaRef]);

  const close = useCallback(() => {
    const textarea = textareaRef.current;
    const saved = range.current;
    range.current = null;
    setProject(undefined);
    requestAnimationFrame(() => {
      if (!textarea || textareaRef.current !== textarea) return;
      textarea.focus();
      if (saved?.draft === textarea.value) textarea.setSelectionRange(saved.start, saved.end);
    });
  }, [textareaRef]);

  return { cwd: project === cwd ? project : undefined, open, select, close };
}
