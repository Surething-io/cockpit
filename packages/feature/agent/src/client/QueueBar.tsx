'use client';

import { memo, useCallback, useState, type KeyboardEvent } from 'react';
import { isImeKey } from '@cockpit/shared-ui';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Image as ImageIcon, ListOrdered, Pause, Pencil, Play, Trash2, X } from 'lucide-react';
import { parseMessageOrigin } from '../shared/messageOrigin';
import type { ChatQueueEdit, ChatQueueView } from './effect/agentClient';

/** A message another session queued starts with its origin line; the person reads and edits what follows. */
function splitOrigin(text: string): { origin: string; body: string } {
  const parsed = parseMessageOrigin(text);
  return parsed?.kind === 'sent' ? { origin: text.slice(0, text.length - parsed.body.length), body: parsed.body } : { origin: '', body: text };
}

/**
 * The session's queued messages (server/sessionQueue.ts), right above the composer.
 *
 * Head first; the head is what starts when the live turn finishes. Every row can be
 * edited, moved or removed until it is sent. A pause (Stop, a failed turn, a plan
 * awaiting approval, a message the server refused) is shown with its reason and a
 * Resume button — nothing is sent while paused, nothing is dropped either.
 */
export const QueueBar = memo(function QueueBar({
  items,
  paused,
  onEdit,
}: {
  items: ChatQueueView['items'];
  paused: ChatQueueView['paused'];
  onEdit: (edit: ChatQueueEdit) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [collapsed, setCollapsed] = useState(false);
  const [editing, setEditing] = useState<{ id: string; origin: string; text: string } | null>(null);

  const move = useCallback((index: number, delta: -1 | 1) => {
    const ids = items.map((item) => item.id);
    const target = index + delta;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    void onEdit({ action: 'reorder', ids });
  }, [items, onEdit]);

  const commitEdit = useCallback(() => {
    if (!editing) return;
    void onEdit({ action: 'update', id: editing.id, text: editing.text.trim() ? editing.origin + editing.text : '' });
    setEditing(null);
  }, [editing, onEdit]);

  const onEditorKeyDown = useCallback((e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (isImeKey(e)) return;
    if (e.key === 'Escape') { e.preventDefault(); setEditing(null); }
    else if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); commitEdit(); }
  }, [commitEdit]);

  if (items.length === 0) return null;

  const pauseText = paused
    ? t(`chat.queuePaused.${paused.reason}`) + (paused.error ? `: ${paused.error}` : '')
    : null;

  return (
    <div className="mx-4 mt-2 rounded-lg border border-border bg-muted/40 text-xs">
      <div className="flex items-center gap-2 px-2 py-1.5">
        <button
          type="button"
          onClick={() => setCollapsed(!collapsed)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-muted-foreground hover:text-foreground"
          aria-expanded={!collapsed}
        >
          {collapsed ? <ChevronRight className="h-3.5 w-3.5 flex-shrink-0" /> : <ChevronDown className="h-3.5 w-3.5 flex-shrink-0" />}
          <ListOrdered className="h-3.5 w-3.5 flex-shrink-0 text-brand" />
          <span className="flex-shrink-0">{t('chat.queueCount', { count: items.length })}</span>
          {pauseText && (
            <span className="flex min-w-0 items-center gap-1 text-amber-11" title={pauseText}>
              <Pause className="h-3 w-3 flex-shrink-0" />
              <span className="truncate">{pauseText}</span>
            </span>
          )}
        </button>
        {paused && (
          <button
            type="button"
            onClick={() => void onEdit({ action: 'resume' })}
            className="flex flex-shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-brand hover:bg-brand/10"
          >
            <Play className="h-3 w-3" fill="currentColor" />
            {t('chat.queueResume')}
          </button>
        )}
        <button
          type="button"
          onClick={() => void onEdit({ action: 'clear' })}
          className="flex-shrink-0 rounded px-1.5 py-0.5 text-muted-foreground hover:bg-hover hover:text-destructive"
        >
          {t('chat.queueClear')}
        </button>
      </div>
      {!collapsed && (
        <ol className="max-h-40 overflow-y-auto border-t border-border px-1 py-1">
          {items.map((item, index) => (
            <li key={item.id} className="group flex items-start gap-1.5 rounded px-1 py-0.5 hover:bg-hover">
              <span className="w-4 flex-shrink-0 pt-0.5 text-right text-muted-foreground">{index + 1}.</span>
              {editing?.id === item.id ? (
                <textarea
                  autoFocus
                  value={editing.text}
                  onChange={(e) => setEditing({ ...editing, text: e.target.value })}
                  onKeyDown={onEditorKeyDown}
                  onBlur={commitEdit}
                  rows={Math.min(6, Math.max(1, editing.text.split('\n').length))}
                  className="min-w-0 flex-1 resize-none rounded border border-border bg-card px-1.5 py-0.5 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
                />
              ) : (
                <span className="min-w-0 flex-1 truncate pt-0.5 text-foreground" title={splitOrigin(item.text).body}>
                  {item.imageCount > 0 && <ImageIcon className="mr-1 inline h-3 w-3 text-muted-foreground" aria-label={t('chat.queueImages', { count: item.imageCount })} />}
                  {splitOrigin(item.text).body.replace(/\s+/g, ' ')}
                </span>
              )}
              {editing?.id !== item.id && (
                <span className="flex flex-shrink-0 items-center opacity-0 transition-opacity group-hover:opacity-100 touch:opacity-100 focus-within:opacity-100">
                  <button type="button" disabled={index === 0} onClick={() => move(index, -1)} className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30" title={t('chat.queueMoveUp')} aria-label={t('chat.queueMoveUp')}>
                    <ArrowUp className="h-3 w-3" />
                  </button>
                  <button type="button" disabled={index === items.length - 1} onClick={() => move(index, 1)} className="rounded p-0.5 text-muted-foreground hover:text-foreground disabled:opacity-30" title={t('chat.queueMoveDown')} aria-label={t('chat.queueMoveDown')}>
                    <ArrowDown className="h-3 w-3" />
                  </button>
                  <button type="button" onClick={() => { const { origin, body } = splitOrigin(item.text); setEditing({ id: item.id, origin, text: body }); }} className="rounded p-0.5 text-muted-foreground hover:text-foreground" title={t('common.edit')} aria-label={t('common.edit')}>
                    <Pencil className="h-3 w-3" />
                  </button>
                  <button type="button" onClick={() => void onEdit({ action: 'remove', id: item.id })} className="rounded p-0.5 text-muted-foreground hover:text-destructive" title={t('common.delete')} aria-label={t('common.delete')}>
                    <Trash2 className="h-3 w-3" />
                  </button>
                </span>
              )}
              {editing?.id === item.id && (
                <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => setEditing(null)} className="flex-shrink-0 rounded p-0.5 text-muted-foreground hover:text-foreground" aria-label={t('common.cancel')}>
                  <X className="h-3 w-3" />
                </button>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
});
