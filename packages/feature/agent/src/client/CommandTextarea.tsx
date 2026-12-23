'use client';

import { memo, useCallback, useLayoutEffect, useMemo, useRef, type KeyboardEvent, type ReactNode, type RefObject, type TextareaHTMLAttributes } from 'react';
import { isImeKey } from '@cockpit/shared-ui';
import type { LineMatcher } from './commandAutocomplete';
import { commandDeleteRange } from '../shared/commandLine';

// ============================================
// Command lines marked the way a sent message shows them.
//
// A sent message renders each command line with a chip (MessageBubble's
// CommandPromptBody). The composer marks the same tokens while they are typed,
// using the same rule the server dispatches on (matchLine → shared/commandLine):
// line-led, and only names the registry knows. A token that is not marked here
// will not run as a command.
// ============================================

/**
 * A command chip where it may change width: the autocomplete rows. No monospace — session
 * Bot titles are free text, and CJK in a monospace stack renders spaced out.
 */
export const COMMAND_CHIP_BASE_CLASS = 'inline-block rounded bg-brand/15 px-1.5 text-brand';

/** The chip a sent message shows for a command line (MessageBubble, task previews): a
 *  notch below the text around it, so it reads as a label rather than a word. */
export const COMMAND_CHIP_CLASS = `mr-1.5 text-[0.9em] ${COMMAND_CHIP_BASE_CLASS}`;

/**
 * The same look inside a textarea, where a glyph may not move: the layer behind the text
 * must wrap exactly like the textarea. `scale` is paint-only, so the token's TEXT is drawn a
 * notch smaller like the sent chip while its box keeps the full-size width — the text after
 * it stays put. The chip background sits on an outer box of that full width, so the room the
 * shrink frees up is the chip's own padding, not a gap around it (a scaled background left
 * the freed room as an empty gap on each side, wide on a long skill name). The scale matches
 * COMMAND_CHIP_CLASS's font size; it is 0.9 rather than smaller because that padding grows
 * with the token — 5% of its width per side here.
 *
 * Both are inline-blocks, which wrap as one unit. That matches the textarea because a command
 * token always starts its line: the textarea only breaks inside it when the token is wider
 * than the whole box, and an inline-block that wide wraps its own content the same way.
 */
const COMMAND_MARK_CLASS = 'inline-block rounded bg-brand/15 text-brand ring-2 ring-brand/15';
const COMMAND_MARK_TEXT_CLASS = 'inline-block scale-[0.9]';

/**
 * `text` with each command token marked. `chip` is the sent-message chip (display only);
 * `mark` keeps every character where it was, for the layer behind a textarea.
 */
export const CommandText = memo(function CommandText({ text, matchLine, variant }: {
  text: string;
  matchLine: LineMatcher;
  variant: 'chip' | 'mark';
}) {
  const out: ReactNode[] = [];
  text.split('\n').forEach((line, i) => {
    if (i > 0) out.push('\n');
    const span = matchLine(line);
    if (!span) {
      out.push(line);
      return;
    }
    const token = line.slice(span.start, span.end);
    const rest = line.slice(span.end);
    if (variant === 'chip') {
      // As the sent message: the chip's margin is the separator, so the space typed after
      // the token is not shown again.
      out.push(line.slice(0, span.start), <span key={i} className={COMMAND_CHIP_CLASS}>{token}</span>, rest.replace(/^\s+/, ''));
    } else {
      const mark = <span key={i} className={COMMAND_MARK_CLASS}><span className={COMMAND_MARK_TEXT_CLASS}>{token}</span></span>;
      out.push(line.slice(0, span.start), mark, rest);
    }
  });
  return <>{out}</>;
});

interface CommandTextareaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'className'> {
  value: string;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
  matchLine: LineMatcher;
  /** Geometry shared by the textarea and the layer behind it: padding, border, radius, text size. */
  boxClassName: string;
  /** Background + text colour, e.g. `bg-card text-foreground`. Kept apart from the box so
   *  the textarea can drop them while the layer behind shows through. */
  colorClassName: string;
  /** Textarea-only classes: focus ring, resize, min height. */
  className?: string;
  /** The wrapper that positions the layer, e.g. `flex-1` in a toolbar row. */
  wrapperClassName?: string;
}

/**
 * A plain <textarea> with the command tokens marked, as a coloured layer BEHIND it: the
 * textarea draws transparent text over a div that lays out the same text identically. IME,
 * paste, undo and caret maths stay the browser's. The layer is only mounted while a line
 * is actually a command, so ordinary typing runs on the unmodified textarea.
 */
export function CommandTextarea({
  value,
  textareaRef,
  matchLine,
  boxClassName,
  colorClassName,
  className = '',
  wrapperClassName = '',
  onScroll,
  onKeyDown,
  ...rest
}: CommandTextareaProps) {
  const marked = useMemo(() => value.split('\n').some((line) => matchLine(line) !== null), [value, matchLine]);
  const layerRef = useRef<HTMLDivElement>(null);

  // Keep the layer on the textarea's text: same scroll offset, and the same width once a
  // scrollbar takes some of it (clientWidth excludes the scrollbar; add the two borders back).
  // The explicit width overrides `inset-0`'s right edge, which only covers the first frame.
  const sync = useCallback(() => {
    const ta = textareaRef.current;
    const layer = layerRef.current;
    if (!ta || !layer) return;
    layer.style.width = `${ta.clientWidth + ta.clientLeft * 2}px`;
    layer.scrollTop = ta.scrollTop;
  }, [textareaRef]);

  useLayoutEffect(() => {
    if (!marked) return;
    sync();
    const ta = textareaRef.current;
    if (!ta) return;
    const observer = new ResizeObserver(sync);
    observer.observe(ta);
    return () => observer.disconnect();
  }, [marked, sync, textareaRef]);

  // Typing can move the textarea's scroll offset (the caret is kept in view) and change its
  // height; scroll and resize events catch up, but lining up now avoids a frame of drift.
  useLayoutEffect(() => {
    if (marked) sync();
  }, [marked, value, sync]);

  // A marked token is one unit: Backspace / Delete on it removes all of it (commandDeleteRange).
  // Done as a native delete of the selected range, so the browser's undo stack keeps it —
  // Cmd+Z brings the token back — and onChange fires as for any edit.
  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const ta = e.currentTarget;
    if (
      (e.key === 'Backspace' || e.key === 'Delete')
      && !isImeKey(e) && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey
      && ta.selectionStart === ta.selectionEnd
    ) {
      const range = commandDeleteRange(ta.value, ta.selectionStart, e.key, matchLine);
      if (range) {
        e.preventDefault();
        ta.setSelectionRange(range[0], range[1]);
        // execCommand is the one edit path that records undo in a textarea. Where it is
        // refused, splice directly; React picks the change up from the input event.
        if (!document.execCommand('delete')) {
          ta.setRangeText('', range[0], range[1], 'start');
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        }
        return;
      }
    }
    onKeyDown?.(e);
  };

  return (
    <div className={`relative ${wrapperClassName}`}>
      {marked && (
        <div
          ref={layerRef}
          aria-hidden
          className={`pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words ${boxClassName} ${colorClassName}`}
        >
          <CommandText text={value} matchLine={matchLine} variant="mark" />
          {/* A trailing newline still gets its line, as it does in the textarea. */}
          {'​'}
        </div>
      )}
      <textarea
        ref={textareaRef}
        value={value}
        onKeyDown={handleKeyDown}
        onScroll={(e) => {
          if (marked) sync();
          onScroll?.(e);
        }}
        // While marked, the selected glyphs stay transparent (the layer shows the text), so the
        // highlight must be given explicitly: once ::selection is styled at all, Chrome stops
        // painting its default highlight, and a drag-select looked like it did nothing. The
        // system `Highlight` colour keeps it identical to an unmarked box's selection; a brand
        // tint was too faint on dark and read as part of the brand-tinted chips.
        className={`relative block w-full whitespace-pre-wrap break-words ${boxClassName} ${
          marked ? 'bg-transparent text-transparent caret-foreground selection:text-transparent selection:bg-[Highlight]' : colorClassName
        } ${className}`}
        {...rest}
      />
    </div>
  );
}
