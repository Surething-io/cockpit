'use client';

import { useRef, useState } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { Button, TextArea, confirm, useEdgeSwipeBack, useHistoryBackClose } from '@cockpit/shared-ui';
import { saveInstructionsConfig, type InstructionNode } from '../effect/agentClient';
import { formatInstructionsMarkdown, parseInstructionsMarkdown } from '../quickInstructionsMarkdown';

/**
 * The desktop's outline editor (QuickInstructionsManager), laid over the sheet it opens from.
 * Not a Dialog: a second scrim at once, a panel scaling in and the keyboard coming up with it
 * made the page flash. The sheet's own scrim stays, the panel only appears, and the keyboard
 * waits for a tap on the text.
 */
export function MobileInstructionsEditor({ scope, cwd, nodes, onSaved, onClose }: {
  scope: 'global' | 'project';
  cwd: string;
  /** The stored list. Saving replaces all of it, so never open this on one that failed to load. */
  nodes: InstructionNode[];
  onSaved: (nodes: InstructionNode[]) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [stored] = useState(() => formatInstructionsMarkdown(nodes));
  const [text, setText] = useState(stored);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const parsed = parseInstructionsMarkdown(text);
  const title = t(scope === 'global' ? 'chat.editGlobalInstructions' : 'chat.editProjectInstructions');

  const rootRef = useRef<HTMLDivElement>(null);
  const asking = useRef(false);

  /** Every way out: ✕, Cancel, a tap beside the panel, Back and the edge swipe. */
  const requestClose = async () => {
    if (saving || asking.current) { springBack(); return; }
    if (text !== stored) {
      springBack();
      asking.current = true;
      const discard = await confirm(t('chat.discardQuickInstructionsConfirm'), {
        danger: true,
        confirmText: t('fileEditor.discardChanges'),
        cancelText: t('fileEditor.continueEditing'),
      });
      asking.current = false;
      if (!discard) return;
    }
    onClose();
  };
  /** An edge swipe has slid the editor off before it asks. */
  const springBack = () => { if (rootRef.current) rootRef.current.style.transform = ''; };
  useEdgeSwipeBack(rootRef, () => void requestClose());
  useHistoryBackClose(() => void requestClose(), true, true);

  const save = async () => {
    if (!parsed.ok) return;
    setSaving(true);
    setFailed(false);
    const exit = await BrowserRuntime.runPromiseExit(
      saveInstructionsConfig(scope === 'global' ? { scope, instructions: parsed.nodes } : { cwd, instructions: parsed.nodes }),
    );
    if (exit._tag === 'Success') {
      onSaved(exit.value.instructions ?? parsed.nodes);
      onClose();
      return;
    }
    console.error(`Failed to save ${scope} instructions:`, exit.cause);
    setSaving(false);
    setFailed(true);
  };

  return (
    <div ref={rootRef} className="absolute inset-0 z-20 flex flex-col justify-end">
      <div className="absolute inset-0" onClick={() => void requestClose()} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="relative flex h-[75%] min-h-[min(100%,24rem)] flex-col overflow-hidden rounded-t-2xl border-t border-border bg-card pb-[env(safe-area-inset-bottom)] shadow-lv2"
      >
        <div className="flex flex-shrink-0 items-center gap-2 border-b border-border py-2 pl-4 pr-2">
          <h2 className="min-w-0 flex-1 truncate text-sm font-medium">{title}</h2>
          <button
            type="button"
            onClick={() => void requestClose()}
            aria-label={t('common.close')}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground active:bg-active"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">
          {/* No soft wrap, as on the desktop: here a line is an instruction. */}
          <TextArea
            label={title}
            hideLabel
            hint={t('chat.quickInstructionsMarkdownHint')}
            error={!parsed.ok
              ? t('chat.quickInstructionsMarkdownError', { line: parsed.line })
              : failed ? t('chat.saveQuickInstructionsFailed') : undefined}
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={t('chat.quickInstructionsMarkdownPlaceholder')}
            wrap="off"
            spellCheck={false}
            autoCapitalize="off"
            className="h-[40dvh] min-h-32 whitespace-pre"
          />
        </div>
        <div className="flex flex-shrink-0 justify-end gap-2 border-t border-border px-4 py-3">
          <Button size="lg" onClick={() => void requestClose()} disabled={saving}>{t('common.cancel')}</Button>
          <Button size="lg" variant="primary" onClick={() => void save()} pending={saving} disabled={!parsed.ok}>{t('common.save')}</Button>
        </div>
      </div>
    </div>
  );
}
