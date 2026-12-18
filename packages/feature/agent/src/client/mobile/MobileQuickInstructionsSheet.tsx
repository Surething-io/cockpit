'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useEdgeSwipeBack, useHistoryBackClose } from '@cockpit/shared-ui';
import { ChevronDown, ChevronRight, Folder, ListOrdered, Pin, Play, X } from 'lucide-react';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { collectPinned, groupSteps, pinKey, stripPinMarker } from '../pinnedInstructions';
import {
  loadGlobalInstructionsConfig,
  loadProjectInstructionsConfig,
  isInstructionGroup,
  type InstructionItem,
  type InstructionNode,
} from '../effect/agentClient';

interface MobileQuickInstructionsSheetProps {
  cwd: string;
  // Fill the composer (append, never overwrite). Always allowed — it sends nothing.
  onInsert: (text: string) => void;
  // A group's "run in order": its first step fills the composer, the rest follow it
  // once it is sent — still a fill, never a send, for the same stray-tap reason.
  onRunGroup?: (steps: string[]) => void;
  onClose: () => void;
}

/**
 * The composer's quick-instruction list on /m — the same global + project trees the
 * desktop QuickInstructionsPopover reads, as a bottom sheet. Read-only: creating,
 * grouping and reordering stay on the desktop, whose popover is built for a pointer
 * (hover flyouts, drag handles) and has no touch equivalent worth carrying here.
 *
 * Tapping a row only FILLS the input; the composer's send button sends. Deliberately
 * NOT the desktop popover's behaviour (click sends, side icon fills): on a phone a stray
 * tap while scrolling a list is common, and a fill can be undone where a sent turn
 * cannot. The desktop keeps click-to-send — tried fill-only there and reverted it.
 *
 * `absolute`, not `fixed`: MobileApp's page track is transformed (see MobileChat).
 */
export function MobileQuickInstructionsSheet({ cwd, onInsert, onRunGroup, onClose }: MobileQuickInstructionsSheetProps) {
  const { t } = useTranslation();
  // Android back gesture / system Back closes the sheet, like its ✕.
  useHistoryBackClose(onClose);
  // Touches stay in the sheet: a sideways drag no longer slides the whole chat
  // back to the list underneath. A drag from the left edge closes the sheet (= ✕).
  const rootRef = useRef<HTMLDivElement>(null);
  useEdgeSwipeBack(rootRef, onClose);
  const [global, setGlobal] = useState<InstructionNode[] | null>(null);
  const [project, setProject] = useState<InstructionNode[] | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());

  // Reloaded on every open (the sheet unmounts on close), so desktop edits show up.
  // A failed scope reads as empty rather than blocking the other one.
  useEffect(() => {
    let cancelled = false;
    BrowserRuntime.runPromiseExit(loadGlobalInstructionsConfig()).then((exit) => {
      if (!cancelled) setGlobal(exit._tag === 'Success' ? exit.value.instructions ?? [] : []);
    });
    BrowserRuntime.runPromiseExit(loadProjectInstructionsConfig(cwd)).then((exit) => {
      if (!cancelled) setProject(exit._tag === 'Success' ? exit.value.instructions ?? [] : []);
    });
    return () => { cancelled = true; };
  }, [cwd]);

  const toggleGroup = (key: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const renderItem = (item: InstructionItem, indent: boolean) => (
    <button
      key={item.id}
      type="button"
      onClick={() => onInsert(stripPinMarker(item.text))}
      className={`block w-full border-b border-border/50 px-4 py-3 text-left text-sm active:bg-active ${indent ? 'pl-10' : ''}`}
    >
      <span className="line-clamp-3 whitespace-pre-wrap break-words">{stripPinMarker(item.text)}</span>
    </button>
  );

  const renderScope = (scope: 'global' | 'project', label: string, nodes: InstructionNode[] | null) => {
    // An empty scope is skipped entirely — the "nothing at all" hint covers the case
    // where both are.
    if (nodes && nodes.length === 0) return null;
    return (
      <section key={scope}>
        <div className="sticky top-0 z-10 border-b border-border/60 bg-card px-4 py-1.5 text-xs font-medium text-muted-foreground">
          {label}
        </div>
        {!nodes ? (
          <div className="px-4 py-3 text-sm text-muted-foreground">…</div>
        ) : (
          nodes.map((node) => {
            if (!isInstructionGroup(node)) return renderItem(node, false);
            const key = `${scope}:${node.id}`;
            const open = expanded.has(key);
            const steps = groupSteps(node.items);
            return (
              <div key={node.id}>
                <button
                  type="button"
                  onClick={() => toggleGroup(key)}
                  aria-expanded={open}
                  className="flex w-full items-center gap-2 border-b border-border/50 px-4 py-3 text-left text-sm font-medium active:bg-active"
                >
                  <Folder className="h-4 w-4 flex-shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{stripPinMarker(node.name)}</span>
                  <span className="text-xs text-muted-foreground">{node.items.length}</span>
                  {open ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                </button>
                {open && onRunGroup && steps.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onRunGroup(steps)}
                    className="flex w-full items-center gap-2 border-b border-border/50 px-4 py-3 pl-10 text-left text-sm text-brand active:bg-active"
                  >
                    <Play className="h-3.5 w-3.5 flex-shrink-0" fill="currentColor" />
                    <span className="min-w-0 flex-1 truncate">{t('chat.runGroupInOrder')}</span>
                    <span className="text-xs text-muted-foreground">{t('chat.groupStepCount', { count: steps.length })}</span>
                  </button>
                )}
                {open && node.items.map((item) => renderItem(item, true))}
              </div>
            );
          })
        )}
      </section>
    );
  };

  const bothEmpty = global?.length === 0 && project?.length === 0;
  // The same pinned list the desktop dock shows (collectPinned), on top. A tap fills, as
  // everywhere on /m: an instruction goes into the box, a group puts its first step there
  // and the rest follow once it is sent.
  const pinned = global && project ? collectPinned(global, project) : [];

  return (
    <div ref={rootRef} className="absolute inset-0 z-50 flex flex-col justify-end">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative flex max-h-[75%] flex-col rounded-t-2xl border-t border-border bg-card pb-[env(safe-area-inset-bottom)] shadow-lv2">
        <div className="flex flex-shrink-0 items-center gap-2 px-4 pb-2 pt-3">
          <div className="min-w-0 flex-1">
            <div className="text-sm font-medium">{t('chat.quickInstructions')}</div>
            <div className="truncate text-xs text-muted-foreground">{t('mobile.quickInstructionsHint')}</div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('common.close')}
            className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground active:bg-active"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain border-t border-border">
          {bothEmpty ? (
            <div className="px-4 py-8 text-center text-sm text-muted-foreground">{t('chat.noQuickInstructions')}</div>
          ) : (
            <>
              {pinned.length > 0 && (
                <section>
                  <div className="sticky top-0 z-10 border-b border-border/60 bg-card px-4 py-1.5 text-xs font-medium text-muted-foreground">
                    {t('chat.pinnedInstructions')}
                  </div>
                  {pinned.map((entry) => (
                    <button
                      key={pinKey(entry)}
                      type="button"
                      onClick={() => (entry.kind === 'group' ? onRunGroup?.(entry.steps) : onInsert(entry.text))}
                      className="flex w-full items-center gap-2 border-b border-border/50 px-4 py-3 text-left text-sm active:bg-active"
                    >
                      {entry.kind === 'group'
                        ? <ListOrdered className="h-4 w-4 flex-shrink-0 text-brand" />
                        : <Pin className="h-4 w-4 flex-shrink-0 text-brand" />}
                      <span className="min-w-0 flex-1 line-clamp-2 whitespace-pre-wrap break-words">
                        {entry.kind === 'group' ? entry.name : entry.text}
                      </span>
                      {entry.kind === 'group' && (
                        <span className="flex-shrink-0 text-xs text-muted-foreground">{t('chat.groupStepCount', { count: entry.steps.length })}</span>
                      )}
                    </button>
                  ))}
                </section>
              )}
              {renderScope('global', t('chat.globalInstructions'), global)}
              {renderScope('project', t('chat.projectInstructions'), project)}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
