'use client';

import { memo, useState, type ReactNode } from 'react';
import { ChevronRight, Database, Globe, Terminal } from 'lucide-react';
import { CommandBubble, MOBILE_BUBBLE_BAR_HEIGHT } from './CommandBubble';
import { getPlugin } from './pluginRegistry';
import { interruptCommand as interruptCmd } from './TerminalWsManager';
import type { ConsoleItem, Command } from './useConsoleState';
import type { PluginItemBase } from './bubblePlugins';

// One console bubble (terminal command OR plugin bubble), memoized so it only
// re-renders when ITS OWN inputs change. ConsoleView re-renders on every PTY
// output chunk (its state updates); previously the bubble props were built
// inline per item inside the map (fresh closures + a fresh `extra` object every
// render), which defeated CommandBubble's / the plugin's React.memo and
// re-rendered EVERY bubble on every output tick. Here all callbacks arrive
// pre-stabilized (useCallback/refs in ConsoleView) and the per-item closures are
// created inside this memoized row, so an idle bubble stays put while another
// bubble streams. The parent derives `selected` / `maximized` / `initialSleeping`
// as plain booleans so selection/sleep changes only touch the affected rows.
type SubscribePty = (commandId: string, writer: (data: string) => void) => () => void;
type SubscribePtyVoid = (commandId: string, cb: () => void) => () => void;

export interface ConsoleBubbleRowProps {
  item: ConsoleItem;
  mobile?: boolean;
  title?: string;
  selected: boolean;
  maximized: boolean;
  /** Plugin bubbles only: initial sleeping state read at mount. */
  initialSleeping: boolean;
  tabId?: string;
  projectCwd: string;
  expandedHeight: number;
  bubbleContentHeight?: number;
  // Drag — stable handlers from ConsoleView.
  onDragStart: (e: React.DragEvent, itemId: string) => void;
  onDragOver: (e: React.DragEvent, itemId: string) => void;
  onDragEnter: (e: React.DragEvent) => void;
  onDragLeave: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent) => void;
  onDragEnd: (e: React.DragEvent) => void;
  // Command callbacks — stable, id-parameterized.
  onSelectId: (id: string) => void;
  onInterruptId: (id: string) => void;
  onStdin: (id: string, data: string) => void;
  onDeleteCommand: (id: string) => void;
  onRerun: (id: string) => void;
  subscribePtyOutput: SubscribePty;
  subscribePtyReset: SubscribePtyVoid;
  subscribePtyRefresh: SubscribePtyVoid;
  ptySizeRef: React.MutableRefObject<Map<string, { cols: number; rows: number }>>;
  resizePty: (id: string, cols: number, rows: number) => void;
  onToggleMaximizeId: (id: string) => void;
  onTitleMouseDown: () => void;
  // Plugin callbacks — stable.
  onClosePlugin: (id: string) => void;
  addBrowserItem: (url: string, afterId: string) => void;
  onSleep: (id: string) => void;
  onWake: (id: string) => void;
}

export const ConsoleBubbleRow = memo(function ConsoleBubbleRow({
  item,
  mobile = false,
  title,
  selected,
  maximized,
  initialSleeping,
  tabId,
  projectCwd,
  expandedHeight,
  bubbleContentHeight,
  onDragStart,
  onDragOver,
  onDragEnter,
  onDragLeave,
  onDrop,
  onDragEnd,
  onSelectId,
  onInterruptId,
  onStdin,
  onDeleteCommand,
  onRerun,
  subscribePtyOutput,
  subscribePtyReset,
  subscribePtyRefresh,
  ptySizeRef,
  resizePty,
  onToggleMaximizeId,
  onTitleMouseDown,
  onClosePlugin,
  addBrowserItem,
  onSleep,
  onWake,
}: ConsoleBubbleRowProps) {
  const dragProps = mobile ? {} : {
    draggable: true,
    onDragStart: (e: React.DragEvent) => onDragStart(e, item.data.id),
    onDragOver: (e: React.DragEvent) => onDragOver(e, item.data.id),
    onDragEnter,
    onDragLeave,
    onDrop,
    onDragEnd,
  };

  let body: ReactNode;
  if (item.type === 'command') {
    const cmd = item.data as Command;
    body = (
      <CommandBubble
        mobile={mobile}
        commandId={cmd.id}
        tabId={tabId}
        projectCwd={projectCwd}
        command={cmd.command}
        output={cmd.output}
        exitCode={cmd.exitCode}
        isRunning={cmd.isRunning}
        selected={selected}
        onSelect={() => { onSelectId(cmd.id); }}
        onInterrupt={cmd.isRunning ? () => onInterruptId(cmd.id) : undefined}
        onStdin={cmd.isRunning ? (data: string) => onStdin(cmd.id, data) : undefined}
        onDelete={() => {
          if (cmd.isRunning && cmd.pid) interruptCmd(cmd.pid);
          onDeleteCommand(cmd.id);
        }}
        onRerun={() => onRerun(cmd.id)}
        timestamp={cmd.timestamp}
        usePty={cmd.usePty}
        aiAuthorized={cmd.aiAuthorized}
        subscribePtyOutput={cmd.usePty ? subscribePtyOutput : undefined}
        subscribePtyReset={cmd.usePty ? subscribePtyReset : undefined}
        subscribePtyRefresh={cmd.usePty ? subscribePtyRefresh : undefined}
        onPtyResize={(cols, rows) => { ptySizeRef.current.set(cmd.id, { cols, rows }); resizePty(cmd.id, cols, rows); }}
        onToggleMaximize={() => onToggleMaximizeId(cmd.id)}
        maximized={maximized}
        expandedHeight={expandedHeight}
        bubbleContentHeight={bubbleContentHeight}
        onTitleMouseDown={onTitleMouseDown}
      />
    );
  } else {
    const plugin = getPlugin(item.type);
    if (!plugin) return null;
    const Comp = plugin.Component;
    const pluginData = item.data as PluginItemBase;
    body = (
      <Comp
        item={pluginData}
        selected={selected}
        maximized={maximized}
        expandedHeight={expandedHeight}
        bubbleContentHeight={bubbleContentHeight}
        timestamp={pluginData.timestamp}
        onSelect={() => { onSelectId(pluginData.id); }}
        onClose={() => onClosePlugin(pluginData.id)}
        onToggleMaximize={() => onToggleMaximizeId(pluginData.id)}
        onTitleMouseDown={onTitleMouseDown}
        extra={{
          addBrowserItem,
          initialSleeping,
          onSleep,
          onWake,
          // Forwarded to plugin bubbles (e.g. BrowserBubble) so they can scope
          // their bridge registration to the right project / tab — used by
          // /api/connection/list filtering and per-tab bubble-titles JSON lookup.
          projectCwd,
          tabId,
        }}
      />
    );
  }
  return (
    <div data-bubble-id={item.data.id} className={`rounded-lg transition-shadow ${item.type === 'command' ? 'group/cmd' : ''}`} {...dragProps}>
      {mobile ? (
        <MobileBubble item={item} title={title} expanded={selected || maximized} onSelectId={onSelectId}>
          {body}
        </MobileBubble>
      ) : body}
    </div>
  );
});

type MobileBubbleProps = Pick<ConsoleBubbleRowProps, 'item' | 'title' | 'onSelectId'> & {
  expanded: boolean;
  children: ReactNode;
};

function MobileBubble({ item, title, expanded, onSelectId, children }: MobileBubbleProps) {
  // A live PTY needs a writer even while folded. Keep previously opened bodies
  // mounted too, so folding preserves scrollback, input drafts and plugin state.
  const needsBody = expanded || (item.type === 'command' && !!item.data.usePty && !!item.data.isRunning);
  const [mounted, setMounted] = useState(needsBody);
  if (!mounted && needsBody) setMounted(true);
  return (
    <>
      {!expanded && <FoldedTitle item={item} title={title} onSelectId={onSelectId} />}
      {mounted && <div hidden={!expanded}>{children}</div>}
    </>
  );
}

function FoldedTitle({ item, title, onSelectId }: Pick<ConsoleBubbleRowProps, 'item' | 'title' | 'onSelectId'>) {
  const command = item.type === 'command' ? item.data as Command : null;
  const plugin = item.data as PluginItemBase;
  const Icon = command ? Terminal : item.type === 'browser' ? Globe : Database;
  // Never fall back to a database connection string, which may contain a password.
  const label = item.type === 'browser' ? plugin.url : plugin.displayName;
  const name = typeof label === 'string' && !label.includes('://') ? label : item.type;
  return (
    <button
      type="button"
      aria-expanded={false}
      onClick={() => onSelectId(item.data.id)}
      style={{ height: MOBILE_BUBBLE_BAR_HEIGHT }}
      className="flex w-full items-center gap-2 rounded-xl border border-border bg-card px-3 text-left text-xs active:bg-active"
    >
      <Icon className="h-4 w-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{title || command?.command || name}</span>
      {command?.isRunning && <span className="h-2 w-2 shrink-0 rounded-full bg-green-500" />}
      <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
    </button>
  );
}
