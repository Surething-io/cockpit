/**
 * Which registered entry (Bot, skill, HTML app) a caller means: by its id, its path or its
 * name — `@bot` and `/skill`, as they are typed in a chat, included. A path is exact; a
 * name two entries share is ambiguous, never a guess.
 */
export interface RegisteredEntry {
  readonly id: string;
  readonly path: string;
  readonly name: string;
}

export type PickedEntry<T> =
  | { readonly kind: 'one'; readonly entry: T }
  | { readonly kind: 'none' }
  | { readonly kind: 'many'; readonly paths: string[] };

export function pickRegistered<T extends RegisteredEntry>(entries: ReadonlyArray<T>, ref: string): PickedEntry<T> {
  const exact = entries.find((e) => e.id === ref || e.path === ref);
  if (exact) return { kind: 'one', entry: exact };
  const name = ref.replace(/^[@/]/, '');
  const named = entries.filter((e) => e.name.replace(/^\//, '') === name);
  if (named.length === 1) return { kind: 'one', entry: named[0] };
  return named.length ? { kind: 'many', paths: named.map((e) => e.path) } : { kind: 'none' };
}
