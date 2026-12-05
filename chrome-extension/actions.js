/**
 * The catalog of `cockpit browser <id> <action>` actions the extension runs,
 * and the one place each per-action decision of the service worker is read
 * from. Plain data, free of `chrome.*`, so it is testable outside Chrome
 * (actions.test.mjs, which also pins the security-relevant sets).
 *
 *   entersPage     runs in (or reads from) the page, so it needs the per-tab
 *                  approval and "On all sites" access. The rest only reveal
 *                  what `cockpit browser tabs` already lists, or focus a tab.
 *   tabOnly        meaningless for a bubble (sized and run by the console).
 *   dialogSafe     answers or reconfigures the tab rather than act in its page,
 *                  so it may run while a JS dialog blocks the page.
 *   navigates      unloads the document it runs in: a lost reply is success.
 *                  (`reset --reload` navigates too; see actionNavigates.)
 *   needsRendering its outcome depends on the page reacting as it renders —
 *                  lazy loading, IntersectionObserver, requestAnimationFrame —
 *                  which Chrome does not run for a tab it is not showing.
 *
 * Adding an action: one row here; actions.test.mjs fails until the
 * extension can run it and every row is something it runs.
 */

const row = (over = {}) => ({
  entersPage: true, tabOnly: false, dialogSafe: false, navigates: false, needsRendering: false, ...over,
});

export const ACTIONS = Object.freeze({
  // Read from Chrome or the toolbar, never the page.
  url: row({ entersPage: false }),
  title: row({ entersPage: false }),
  show: row({ entersPage: false, dialogSafe: true }),
  release: row({ entersPage: false, tabOnly: true }),
  debug_state: row({ entersPage: false }),

  // Navigation.
  navigate: row({ navigates: true }),
  reload: row({ navigates: true }),
  back: row({ navigates: true }),
  forward: row({ navigates: true }),

  // Input.
  click: row(),
  type: row(),
  fill: row(),
  hover: row(),
  focus: row(),
  key: row(),
  dispatch: row(),
  submit: row(),
  scroll: row({ needsRendering: true }),
  drag: row({ tabOnly: true }),
  upload: row({ tabOnly: true }),

  // Reading and waiting.
  snapshot: row(),
  evaluate: row({ needsRendering: true }),
  wait: row({ needsRendering: true }),
  assert: row(),
  computed: row(),
  bounds: row(),
  attrs: row(),
  status: row(),
  health_deep: row(),
  fetch: row(),
  screenshot: row({ dialogSafe: true }),

  // Capture and diagnostics.
  console: row(),
  network: row(),
  network_detail: row(),
  network_record: row(),
  events: row(),
  perf: row(),
  coverage: row({ tabOnly: true, dialogSafe: true }),

  // Page state and emulation.
  cookies: row(),
  storage: row(),
  set: row(),
  reset: row(),
  theme: row({ dialogSafe: true }),
  viewport: row({ tabOnly: true, dialogSafe: true }),
  emulate: row({ tabOnly: true, dialogSafe: true }),
  dialog: row({ tabOnly: true, dialogSafe: true }),
});

/**
 * How an action missing from the catalog is treated until page-core rejects
 * it by name: as strictly as possible — it needs approval and site access and
 * may not run while a dialog is open.
 */
export const UNKNOWN_ACTION = Object.freeze(row());

/** The row for `action`, or null when the extension does not know it. */
export function actionInfo(action) {
  return Object.prototype.hasOwnProperty.call(ACTIONS, action) ? ACTIONS[action] : null;
}

/** Whether running `action` with `params` unloads the document it runs in. */
export function actionNavigates(action, params) {
  return !!actionInfo(action)?.navigates || (action === 'reset' && !!params?.reload);
}

/**
 * Notes to hand back beside the result when the environment may have made it
 * misleading. A tab Chrome is not showing (another tab is selected, or its
 * window is minimized) is not rendered, so actions that depend on the page
 * reacting can succeed without anything having happened.
 * `env`: { kind: 'tab' | 'bubble', active: boolean, minimized: boolean }.
 */
export function backgroundNotes(action, env) {
  const info = actionInfo(action);
  if (!info?.needsRendering || env.kind !== 'tab' || (env.active && !env.minimized)) return [];
  return [
    `This tab is in the background${env.minimized ? ' (its window is minimized)' : ''}, so Chrome is not rendering it: ` +
    'lazy loading, IntersectionObserver, requestAnimationFrame and animations may not run, and content that ' +
    'loads on scroll may never appear. If the page has to react, run `cockpit browser <id> show` first.',
  ];
}
