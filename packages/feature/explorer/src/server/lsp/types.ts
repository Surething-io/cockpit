// ============================================
// Unified LSP interface definitions
// All Language Server adapters implement this interface.
// ============================================

import type { ChildProcess } from 'child_process';
import type { HoverInfo, Location } from '../../contract/lsp';

/** Unified Language Server adapter interface */
export interface LanguageServerAdapter {
  readonly language: string;

  /** Spawn the Language Server process */
  spawn(): ChildProcess;

  /** Send the initialization request (required by some LSes) */
  initialize?(): Promise<void>;

  /** Notify the LS that a file was opened */
  openFile(filePath: string, content: string): void;

  /** Notify the LS that a file was closed */
  closeFile?(filePath: string): void;

  /** Go to definition */
  definition(filePath: string, line: number, column: number): Promise<Location[]>;

  /** Hover type info */
  hover(filePath: string, line: number, column: number): Promise<HoverInfo | null>;

  /** Find references */
  references(filePath: string, line: number, column: number): Promise<Location[]>;

  /** True once the project has loaded, i.e. a definition or references
   *  request has been answered. Before that a hover would queue behind the
   *  load for tens of seconds. */
  isWarm(): boolean;

  /** Graceful shutdown */
  shutdown(): void;

  /** True once the process has died from heap exhaustion. Lets the registry
   *  stop respawning a server that cannot fit the project in memory. */
  exitedOutOfMemory?(): boolean;
}

/** LSP Server instance (used internally by the Registry) */
export interface LSPServerInstance {
  language: string;
  cwd: string;               // project root directory (absolute path)
  adapter: LanguageServerAdapter;
  process: ChildProcess;
  /** Opened file path → fingerprint of the content last synced to the
   *  server. Drives re-open on disk change; see `ensureFileOpen`. */
  openedFiles: Map<string, string>;
  lastOpenedFile?: string;   // currently active file; reloaded on switch
  ready: boolean;            // initialization complete flag
  readyPromise: Promise<void>; // resolves when initialization is complete
  lastUsedAt: number;        // last-used timestamp (for LRU + idle timeout)
}
