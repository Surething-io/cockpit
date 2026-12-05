'use client';

import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { Pin, PinOff, TextCursorInput } from 'lucide-react';
import { Stream } from 'effect';
import { useEffectStream } from '@cockpit/effect-react';
import { Tooltip, useLocalFlag } from '@cockpit/shared-ui';
import { watchInstructionsConfig } from './effect/agentClient';
import { collectPinned } from './pinnedInstructions';

function usePinnedInstructions(cwd?: string): string[] {
  const state = useEffectStream(watchInstructionsConfig(cwd).pipe(
    Stream.map((config) => ({ cwd: config.cwd, pins: collectPinned(config.global, config.project) })),
    Stream.changesWith((previous, next) =>
      previous.pins.length === next.pins.length && previous.pins.every((text, i) => text === next.pins[i])),
  ), [cwd]);
  return state.status === 'active' && state.latest.cwd === cwd ? state.latest.pins : [];
}

/**
 * Pinned quick instructions, floating at the bottom-left of the message area —
 * the left-hand counterpart of the user-message rail on the right. Each pin is a
 * compact one-line chip; hovering shows the full text in the app tooltip.
 *
 * Click sends at once (the PC quick-instruction rule); the trailing icon fills
 * the input instead. Rendered inside the chat pane's own overflow-hidden box, so
 * the preview can never spill into a neighbouring panel.
 *
 * A bubble on top folds the list away and back — on a narrow window the chips
 * cover the messages. The choice is kept in this browser and shared by every
 * mounted chat (useLocalFlag), so it holds when switching sessions.
 */
/** Browser-local: whether the dock is folded down to its bubble. */
const PINNED_DOCK_HIDDEN = 'cockpit:pinned-dock-hidden';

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
  const [hidden, setHidden] = useLocalFlag(PINNED_DOCK_HIDDEN);
  if (pinned.length === 0) return null;
  const label = hidden ? t('chat.showPinnedInstructions', { count: pinned.length }) : t('chat.hidePinnedInstructions');

  return (
    <div
      className="absolute bottom-3 left-3 z-10 flex max-h-[60%] flex-col items-start gap-1.5"
      aria-label={t('chat.pinnedInstructions')}
      role="toolbar"
    >
      <Tooltip content={label}>
        <button
          type="button"
          onClick={() => setHidden(!hidden)}
          aria-label={label}
          aria-expanded={!hidden}
          className="flex h-7 min-w-7 items-center justify-center gap-1 rounded-full border border-border bg-card/90 px-1.5 text-xs text-muted-foreground shadow-lv1 backdrop-blur transition-colors hover:border-brand/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {hidden ? (
            <>
              <Pin className="h-3.5 w-3.5 text-brand" aria-hidden />
              <span>{pinned.length}</span>
            </>
          ) : (
            <PinOff className="h-3.5 w-3.5" aria-hidden />
          )}
        </button>
      </Tooltip>
      {!hidden && pinned.map((text) => (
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
            className="ml-1 flex-shrink-0 rounded p-1 text-muted-foreground opacity-0 transition-opacity hover:text-foreground group-hover:opacity-100 touch:opacity-100 focus-visible:opacity-100"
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
