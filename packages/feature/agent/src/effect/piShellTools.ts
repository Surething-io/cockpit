import type { PowerShellSpawnHook, ToolDefinition } from '@earendil-works/pi-coding-agent';
import { isWindows } from '@cockpit/shared-utils';

/**
 * The command tools a Pi session gets. Windows adds PowerShell, listed first
 * because it is the one to prefer there; bash stays for the project scripts and
 * skills written for it (see WINDOWS_COMMANDS in piWorkingRules).
 */
export const piShellToolNames = (windows = isWindows): string[] => (windows ? ['powershell', 'bash'] : ['bash']);

/** Every built-in tool of a Pi session, main or child. */
export const piToolNames = (windows = isWindows): string[] => ['read', 'write', 'edit', ...piShellToolNames(windows), 'grep', 'find', 'ls'];

/** Definitions of those command tools, each running with the environment `spawnHook` returns. */
export async function piShellTools(cwd: string, spawnHook: PowerShellSpawnHook, windows = isWindows): Promise<ToolDefinition[]> {
  const { createBashToolDefinition, createPowerShellToolDefinition } = await import('@earendil-works/pi-coding-agent');
  const create = { bash: createBashToolDefinition, powershell: createPowerShellToolDefinition };
  // The SDK erases tool schema generics at its registry boundary.
  return piShellToolNames(windows).map((name) => create[name as keyof typeof create](cwd, { spawnHook }) as unknown as ToolDefinition);
}
