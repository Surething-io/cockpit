/**
 * Dev only: keep React's async debug tracking off.
 *
 * The development build of react-server-dom (inside Next's app-page runtime)
 * enables a process-wide async_hooks hook that records a node for promises and
 * IO, linked through `awaited` / `previous`. It exists to show what a server
 * component awaited in React DevTools. Our custom server runs everything in that
 * one process — Effect loops, file watchers, WebSockets — so long-lived async
 * chains keep every node reachable: ~300 nodes/s while idle, until the dev server
 * dies at the 4 GB heap limit after some hours. Production builds have no such hook.
 *
 * Without the hook React finds no recorded operations and omits that debug info.
 * Every other createHook caller is untouched. Must run before Next loads the
 * app-page runtime. If a React upgrade rewords the marker the hook simply comes
 * back; devAsyncHooks.test.ts checks the installed runtime for that.
 */
import { createRequire } from 'node:module';

/** Text only React's hook contains (thrown from its promiseResolve callback). */
const REACT_HOOK_MARKER = 'A Promise should never be an IO_NODE';

export const isReactAsyncDebugHook = (callbacks) =>
  typeof callbacks?.promiseResolve === 'function' &&
  Function.prototype.toString.call(callbacks.promiseResolve).includes(REACT_HOOK_MARKER);

export function disableReactAsyncDebugTracking() {
  // The CommonJS exports object: the one Next's bundled runtime reads createHook from.
  const asyncHooks = createRequire(import.meta.url)('node:async_hooks');
  const { createHook } = asyncHooks;
  asyncHooks.createHook = (callbacks) => {
    if (!isReactAsyncDebugHook(callbacks)) return createHook(callbacks);
    const inert = { enable: () => inert, disable: () => inert };
    return inert;
  };
  return () => { asyncHooks.createHook = createHook; };
}
