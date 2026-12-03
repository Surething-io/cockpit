/**
 * Shared answers for the `LanguageHandler` members most languages give the
 * same way. A handler names one of these explicitly (every member is
 * required), so "this language does the default" is a visible choice.
 */
import type { IndexedFile, IndexedSymbol } from '../projectGraph/indexModel';
import type { ProjectContext } from './types';

/** Exports are the module's top-level symbols (no re-export chains). */
export function topLevelDefinition(file: IndexedFile, name: string): IndexedSymbol | null {
  const own = file.symbolsByQname.get(name);
  return own && !own.qualifiedName.includes('>') ? own : null;
}

/** An imported name is never a whole module. */
export function noSubmodule(): string | null {
  return null;
}

/** No string constants are proven for this language. */
export function noStringConstants(): Map<string, string> {
  return new Map();
}

/** A file analysed alone needs no project context. */
export async function noFileLocalContext(): Promise<ProjectContext> {
  return undefined;
}
