'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Pencil, Play } from 'lucide-react';
import { Tooltip } from '@cockpit/shared-ui';
import type { CustomCommand } from '@/app/api/services/config/route';
import { matchInput } from './useConsoleState';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import {
  loadGlobalServicesConfig,
  loadProjectServicesConfig,
  saveServicesConfig,
} from './effect/consoleClient';
import { QuickCommandsManager, QUICK_COMMANDS_LAYER_ATTR } from './QuickCommandsManager';

interface QuickCommandsPopoverProps {
  cwd: string;
  show: boolean;
  onClose: () => void;
  onExecute: (command: string) => void;
  onAddPluginItem?: (type: string, input: string) => void;
}

/** Command list section (reused for global / project) */
function CommandSection({
  label,
  commands,
  onEdit,
  onExecute,
}: {
  label: string;
  commands: CustomCommand[];
  onEdit: () => void;
  onExecute: (command: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="p-2">
      <div className="flex items-center justify-between mb-1">
        <span className="text-xs font-medium text-muted-foreground px-1">{label}</span>
        <button
          type="button"
          onClick={onEdit}
          className="p-1 text-muted-foreground hover:text-brand rounded hover:bg-hover transition-colors"
          title={t('common.edit')}
          aria-label={t('common.edit')}
        >
          <Pencil className="w-3.5 h-3.5" />
        </button>
      </div>
      {commands.length === 0 && (
        <div className="text-xs text-muted-foreground px-1 py-1">{t('console.noCustomCommands')}</div>
      )}
      {commands.map((cmd, i) => (
        <Tooltip key={i} content={cmd.command}>
          <button
            type="button"
            onClick={() => onExecute(cmd.command)}
            className="w-full min-w-0 flex items-center gap-2 px-2 py-1.5 text-left text-sm rounded hover:bg-hover transition-colors"
          >
            <Play className="w-3 h-3 flex-shrink-0 text-muted-foreground" />
            <span className="truncate">{cmd.name}</span>
          </button>
        </Tooltip>
      ))}
    </div>
  );
}

type Scope = 'global' | 'project';

export function QuickCommandsPopover({ cwd, show, onClose, onExecute, onAddPluginItem }: QuickCommandsPopoverProps) {
  const { t } = useTranslation();
  const [globalCommands, setGlobalCommands] = useState<CustomCommand[]>([]);
  const [projectCommands, setProjectCommands] = useState<CustomCommand[]>([]);
  const [managerScope, setManagerScope] = useState<Scope | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  const loadCommands = useCallback(async () => {
    const [globalExit, projectExit] = await Promise.all([
      BrowserRuntime.runPromiseExit(loadGlobalServicesConfig()),
      BrowserRuntime.runPromiseExit(loadProjectServicesConfig(cwd)),
    ]);
    if (globalExit._tag === 'Success') {
      const data = globalExit.value as { customCommands?: CustomCommand[] };
      setGlobalCommands(data.customCommands || []);
    }
    if (projectExit._tag === 'Success') {
      const data = projectExit.value as { customCommands?: CustomCommand[] };
      setProjectCommands(data.customCommands || []);
    }
  }, [cwd]);

  // Load on open
  useEffect(() => {
    if (show) queueMicrotask(() => loadCommands());
    else setManagerScope(null);
  }, [show, loadCommands]);

  // Close on outside click. The editor dialog is portaled to <body>, so it is
  // not a descendant of `ref` — without the layer test, any click inside it
  // would close the popover and unmount the dialog mid-edit.
  useEffect(() => {
    if (!show) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest(`[${QUICK_COMMANDS_LAYER_ATTR}]`)) return;
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [show, onClose]);

  // Save, then RECONCILE with what the server actually persisted: it
  // normalizes on write (renames duplicates, sanitizes names), so keeping the
  // submitted array would leave the UI disagreeing with disk — and slash
  // completion would resolve names that no longer exist.
  const saveCommands = useCallback(async (scope: Scope, commands: CustomCommand[]) => {
    const setLocal = scope === 'global' ? setGlobalCommands : setProjectCommands;
    const exit = await BrowserRuntime.runPromiseExit(
      saveServicesConfig(scope === 'global' ? { scope: 'global', customCommands: commands } : { cwd, customCommands: commands })
    );
    if (exit._tag === 'Failure') {
      console.error(`Failed to save ${scope} commands:`, exit.cause);
      return false;
    }
    setLocal(exit.value?.customCommands ?? commands);
    return true;
  }, [cwd]);

  const saveManagedCommands = useCallback(async (commands: CustomCommand[]) => {
    if (!managerScope) return false;
    return saveCommands(managerScope, commands);
  }, [managerScope, saveCommands]);

  const handleExecute = useCallback((command: string) => {
    onClose();
    const plugin = matchInput(command);
    if (plugin) {
      onAddPluginItem?.(plugin.type, command.trim());
    } else {
      onExecute(command);
    }
  }, [onClose, onExecute, onAddPluginItem]);

  if (!show) return null;

  return (
    <>
      <div ref={ref} className="absolute bottom-full left-0 mb-2 w-72 bg-popover border border-border rounded-lg shadow-lv2 z-50 max-h-[70dvh] overflow-y-auto">
        <CommandSection
          label={t('console.globalCommands')}
          commands={globalCommands}
          onEdit={() => setManagerScope('global')}
          onExecute={handleExecute}
        />
        <div className="border-t border-border" />
        <CommandSection
          label={t('console.projectCommands')}
          commands={projectCommands}
          onEdit={() => setManagerScope('project')}
          onExecute={handleExecute}
        />
      </div>
      {managerScope && (
        <QuickCommandsManager
          title={t(managerScope === 'global' ? 'console.editGlobalCommands' : 'console.editProjectCommands')}
          commands={managerScope === 'global' ? globalCommands : projectCommands}
          onSave={saveManagedCommands}
          onClose={() => setManagerScope(null)}
        />
      )}
    </>
  );
}

// Re-export for ConsoleInputBar slash command expansion
export function useQuickCommands(cwd: string) {
  const [projectCommands, setProjectCommands] = useState<CustomCommand[]>([]);
  const [globalCommands, setGlobalCommands] = useState<CustomCommand[]>([]);

  const loadQuickCommands = useCallback(async () => {
    const [projectExit, globalExit] = await Promise.all([
      BrowserRuntime.runPromiseExit(loadProjectServicesConfig(cwd)),
      BrowserRuntime.runPromiseExit(loadGlobalServicesConfig()),
    ]);
    if (projectExit._tag === 'Success') {
      const data = projectExit.value as { customCommands?: CustomCommand[] };
      setProjectCommands(data.customCommands || []);
    }
    if (globalExit._tag === 'Success') {
      const data = globalExit.value as { customCommands?: CustomCommand[] };
      setGlobalCommands(data.customCommands || []);
    }
  }, [cwd]);

  useEffect(() => {
    queueMicrotask(() => loadQuickCommands());
  }, [loadQuickCommands]);

  // Combined list: project first, then global
  const quickCustomCommands = [...projectCommands, ...globalCommands];

  const expandCustomCommand = useCallback((input: string): string | null => {
    const trimmed = input.trim();
    const parts = trimmed.split(/\s+/);
    const firstWord = parts[0];
    if (!firstWord.startsWith('/') || firstWord.length <= 1) return null;
    const cmdName = firstWord.slice(1);
    // Project commands take priority over global
    const matched = projectCommands.find(c => c.name === cmdName)
      ?? globalCommands.find(c => c.name === cmdName);
    if (!matched) return null;
    return matched.command + (parts.length > 1 ? ' ' + parts.slice(1).join(' ') : '');
  }, [projectCommands, globalCommands]);

  return { quickCustomCommands, projectCommands, globalCommands, expandCustomCommand, loadQuickCommands };
}
