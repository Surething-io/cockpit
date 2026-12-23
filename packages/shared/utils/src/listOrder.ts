/**
 * `items` in the order `keys` names. An item it does not name was added by someone else
 * since that order was read: it keeps its place after the named ones, never dropped. A key
 * with no item is ignored. Same array when nothing moves.
 */
export function inOrder<T>(items: ReadonlyArray<T>, keyOf: (item: T) => string, keys: ReadonlyArray<string>): ReadonlyArray<T> {
  const at = new Map(keys.map((key, i) => [key, i]));
  const place = (item: T) => at.get(keyOf(item)) ?? keys.length;
  const next = [...items].sort((a, b) => place(a) - place(b));
  return next.every((item, i) => item === items[i]) ? items : next;
}
