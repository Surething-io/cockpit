/**
 * Handler registry — singleton map keyed by `GrammarId`.
 *
 * Lifecycle:
 *   - `handlers/index.ts` (the barrel) imports every handler module and
 *     registers each with `registerHandler`; importing the barrel is the
 *     single bootstrap point.
 *   - The codeMap pipeline calls `getHandler(grammarId)` lazily, so by
 *     the time the first file parses the registry is populated.
 *
 * Registering a grammar id again replaces the earlier handler (a plain Map
 * set), which keeps Next.js HMR re-evaluation of the barrel harmless. */

import type { GrammarId } from '../../../common/syntax/languageMap';
import type { LanguageHandler } from './types';

const handlers = new Map<GrammarId, LanguageHandler>();

/** Register a handler under its `grammarId`. The same handler instance
 *  may be registered under multiple ids (e.g. the TS handler covers
 *  `'typescript'`, `'tsx'`, and `'javascript'` — call this three
 *  times with the same instance plus per-id `extensions` arrays).
 *
 *  Re-registration of the same id silently OVERWRITES the previous
 *  handler. This isn't strictness theatre we wanted — Next.js dev
 *  HMR re-evaluates the barrel module on file changes, which fires
 *  every `registerHandler` call again with freshly-constructed
 *  handler instances. Throwing here would 500 every API request
 *  after the first edit. The "duplicate registration is a bug"
 *  property would catch genuine wiring mistakes, but those surface
 *  via the FIRST request anyway (handler not found / wrong shape). */
export function registerHandler(handler: LanguageHandler): void {
  handlers.set(handler.grammarId, handler);
}

/** Look up the handler for a grammar id. Throws if no handler is
 *  registered — at the point we ask for one we already KNOW the file
 *  parsed under this grammar, so a missing handler is a bootstrap
 *  bug (forgot to import the handler module / the barrel). */
export function getHandler(id: GrammarId): LanguageHandler {
  const h = handlers.get(id);
  if (!h) {
    throw new Error(
      `[codeMap] no handler registered for grammar '${id}' — ` +
        `did the handler module get imported (handlers/index.ts barrel)?`,
    );
  }
  return h;
}

/** Soft lookup — returns `undefined` instead of throwing. Use this
 *  when the caller wants to fall back gracefully (e.g. during the
 *  P0–P2 migration window when not every grammar has a handler yet). */
export function tryGetHandler(id: GrammarId): LanguageHandler | undefined {
  return handlers.get(id);
}

/** Union of every registered handler's `extensions`, lowercased and
 *  deduplicated. Used by the index's file listing to decide
 *  whether a file is a source file at all (the first filter, before
 *  grammar selection).
 *
 *  Lazy on call: depends on every handler module having been imported
 *  before invocation — the bootstrap path imports `handlers/index.ts`
 *  (the barrel) early, so by the time codeIndex.ts asks for the
 *  extension set the registrations have all fired. */
export function getAllExtensions(): readonly string[] {
  const out = new Set<string>();
  for (const h of handlers.values()) {
    for (const ext of h.extensions) out.add(ext.toLowerCase());
  }
  return [...out];
}

/** Every registered handler, one entry per grammar id. */
export function registeredHandlers(): LanguageHandler[] {
  return [...handlers.values()];
}

/** The grammar the project graph indexes `filePath` with — the registered
 *  handler claiming its extension — or null when no handler does. This is the
 *  gate on what gets indexed; bundling a grammar alone does not add to it. */
export function grammarForFile(filePath: string): GrammarId | null {
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
  for (const h of handlers.values()) if (h.extensions.includes(ext)) return h.grammarId;
  return null;
}
