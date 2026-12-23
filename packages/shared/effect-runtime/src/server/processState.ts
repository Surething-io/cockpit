/**
 * One in-memory value for the whole server process (EFFECT.md §9, ADR-0007).
 *
 * The server is several module graphs: server.mjs with its WebSocket handlers, and the
 * Next route bundles, which in dev are one per route. A module-level variable, and equally
 * a Layer (each graph builds its own AppRuntime), exists once per graph. What one route
 * writes and another reads has to hang on globalThis, and does so here.
 *
 * Only for plain data that may be lost at a restart and needs no closing: whatever holds a
 * connection, a process or a timer is a `Layer.scoped`. Whoever adds entries bounds them.
 */
export function processState<T extends object>(name: string, create: () => T): T {
  const all = globalThis as unknown as Record<symbol, T | undefined>;
  const key = Symbol.for(`cockpit.${name}`);
  return (all[key] ??= create());
}
