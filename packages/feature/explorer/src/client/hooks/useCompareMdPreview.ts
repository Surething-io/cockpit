import { useCallback, useState } from 'react';
import type { FileDiff } from '../fileBrowser/types';

/**
 * Open/close state of the branch-compare Markdown preview.
 *
 * The preview is scoped to a file PATH, never to a diff object. In worktree
 * mode the compare diff is refetched on every file-watcher event, so the
 * object is replaced each time an agent saves any file; keying "a different
 * file was selected" on object identity closed the preview mid-read.
 *
 * Content is read from the live diff rather than snapshotted on open, so an
 * open preview follows edits to the file itself — same as the status pane.
 */
export function useCompareMdPreview(diff: FileDiff | null) {
  const [openPath, setOpenPath] = useState<string | null>(null);
  const currentPath = diff?.filePath ?? null;

  // A different file (or leaving compare mode, diff → null) drops the
  // preview, so returning to the first file later does not reopen it.
  // Adjusting state during render avoids a frame showing the wrong file.
  if (openPath !== null && openPath !== currentPath) setOpenPath(null);

  const preview =
    openPath !== null && diff && !diff.isDeleted && diff.filePath === openPath
      ? { content: diff.newContent, filePath: diff.filePath }
      : null;

  const open = useCallback((filePath: string) => setOpenPath(filePath), []);
  const close = useCallback(() => setOpenPath(null), []);

  return { preview, open, close };
}
