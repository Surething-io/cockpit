'use client';

import { memo, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pin, TextCursorInput } from 'lucide-react';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { Tooltip } from '@cockpit/shared-ui';
import { loadGlobalInstructionsConfig, loadProjectInstructionsConfig } from './effect/agentClient';
import { collectPinned, onInstructionsChanged } from './pinnedInstructions';

/** Global + project pins (`*`-prefixed quick instructions), marker stripped.
 *  Re-read on cwd change and whenever any composer saves instructions. */
function usePinnedInstructions(cwd?: string): string[] {
  const [pinned, setPinned] = useState<string[]>([]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const [globalExit, projectExit] = await Promise.all([
        BrowserRuntime.runPromiseExit(loadGlobalInstructionsConfig()),
        cwd ? BrowserRuntime.runPromiseExit(loadProjectInstructionsConfig(cwd)) : null,
      ]);
      if (cancelled) return;
      const globalNodes = globalExit._tag === 'Success' ? globalExit.value.instructions ?? [] : [];
      const projectNodes = projectExit?._tag === 'Success' ? projectExit.value.instructions ?? [] : [];
      const next = collectPinned(globalNodes, projectNodes);
      // Keep the old array when nothing changed, so the memo'd dock does not re-render.
      setPinned((prev) =>
        prev.length === next.length && prev.every((text, i) => text === next[i]) ? prev : next
      );
    };
    void load();
    const unsubscribe = onInstructionsChanged(() => { void load(); });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [cwd]);

  return pinned;
}

/**
 * Pinned quick instructions, floating at the bottom-left of the message area —
 * the left-hand counterpart of the user-message rail on the right. Each pin is a
 * compact one-line chip; hovering shows the full text in the app tooltip.
 *
 * Click sends at once (the PC quick-instruction rule); the trailing icon fills
 * the input instead. Rendered inside the chat pane's own overflow-hidden box, so
 * the preview can never spill into a neighbouring panel.
 */
export const PinnedInstructionsDock = memo(function PinnedInstructionsDock({
  cwd,
  disabled,
  onSend,
  onInsert,
}: {
  cwd?: string;
  /** The run cannot take input right now: sending is off, inserting still works. */
  disabled: boolean;
  onSend: (text: string) => void;
  onInsert: (text: string) => void;
}) {
  const { t } = useTranslation();
  const pinned = usePinnedInstructions(cwd);
  if (pinned.length === 0) return null;

  return (
    <div
      className="absolute bottom-3 left-3 z-10 flex max-h-[60%] flex-col items-start gap-1.5"
      aria-label={t('chat.pinnedInstructions')}
      role="toolbar"
    >
      {pinned.map((text) => (
        <div key={text} className="group flex max-w-[16rem] items-center">
          {/* App-wide tooltip (same as tab titles), showing the full instruction. */}
          <Tooltip content={text}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onSend(text)}
              className="flex min-w-0 items-center gap-1.5 rounded-full border border-border bg-card/90 py-1 pl-2.5 pr-2 text-xs text-muted-foreground shadow-lv1 backdrop-blur transition-colors hover:border-brand/50 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <Pin className="h-3 w-3 flex-shrink-0 text-brand" aria-hidden />
              <span className="truncate">{text.replace(/\s+/g, ' ')}</span>
            </button>
          </Tooltip>
          <button
            type="button"
            onClick={() => onInsert(text)}
            className="ml-1 flex-shrink-0 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100"
            title={t('chat.insertQuickInstruction')}
            aria-label={t('chat.insertQuickInstruction')}
          >
            <TextCursorInput className="h-3 w-3" />
          </button>
        </div>
      ))}
    </div>
  );
});
