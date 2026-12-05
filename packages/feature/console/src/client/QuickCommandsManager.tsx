'use client';

import { useCallback, useState } from 'react';
import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Portal, useEscToClose } from '@cockpit/shared-ui';
import type { CustomCommand } from '@/app/api/services/config/route';
import { formatCommandsText, parseCommandsText } from './quickCommandsText';

/** Marks the portaled dialog so the popover's outside-click handler ignores it. */
export const QUICK_COMMANDS_LAYER_ATTR = 'data-quick-command-layer';

export function QuickCommandsManager({
  title,
  commands,
  onSave,
  onClose,
}: {
  title: string;
  commands: CustomCommand[];
  onSave: (commands: CustomCommand[]) => Promise<boolean>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(() => formatCommandsText(commands));
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const parsed = parseCommandsText(text);

  useEscToClose(onClose);

  const save = useCallback(async () => {
    const result = parseCommandsText(text);
    if (!result.ok || saving) return;
    setSaving(true);
    setSaveFailed(false);
    const saved = await onSave(result.commands);
    if (saved) {
      onClose();
      return;
    }
    setSaving(false);
    setSaveFailed(true);
  }, [onClose, onSave, saving, text]);

  return (
    <Portal>
      <div
        {...{ [QUICK_COMMANDS_LAYER_ATTR]: '' }}
        className="fixed inset-0 z-[300] flex items-center justify-center bg-scrim p-4"
        onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label={title}
          className="w-full max-w-4xl max-h-[90dvh] bg-card border border-border rounded-xl shadow-lv3 flex flex-col"
        >
          <header className="flex items-center justify-between px-4 py-3 border-b border-border">
            <div>
              <h2 className="text-sm font-medium text-foreground">{title}</h2>
              <p className="mt-0.5 text-xs text-muted-foreground">{t('console.quickCommandsTextHint')}</p>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-1 text-muted-foreground hover:text-foreground hover:bg-hover rounded"
              aria-label={t('common.cancel')}
            >
              <X className="w-4 h-4" />
            </button>
          </header>

          <div className="min-h-0 flex-1 px-4 py-3">
            {/* No soft wrap: every physical line IS one command, and wrapped
                continuation rows would look like new entries. */}
            <textarea
              autoFocus
              wrap="off"
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder={t('console.quickCommandsTextPlaceholder')}
              rows={24}
              spellCheck={false}
              className="w-full h-[60dvh] min-h-80 max-h-[70dvh] resize-y overflow-x-auto whitespace-pre px-3 py-2 text-sm font-mono leading-6 bg-background border border-border rounded-lg text-foreground focus:outline-none focus:border-brand"
            />
          </div>

          <footer className="flex items-center justify-between gap-3 px-4 py-3 border-t border-border">
            <span className="text-xs text-destructive">
              {!parsed.ok
                ? t('console.quickCommandsTextError', { line: parsed.line })
                : saveFailed ? t('console.saveQuickCommandsFailed') : ''}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-3 py-1.5 text-xs text-muted-foreground hover:text-foreground rounded hover:bg-hover"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                disabled={!parsed.ok || saving}
                onClick={save}
                className="px-3 py-1.5 text-xs rounded border border-brand text-brand hover:bg-brand/10 disabled:opacity-40"
              >
                {saving ? t('console.savingQuickCommands') : t('common.save')}
              </button>
            </div>
          </footer>
        </div>
      </div>
    </Portal>
  );
}
