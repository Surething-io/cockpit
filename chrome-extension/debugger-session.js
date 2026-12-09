/**
 * chrome.debugger sessions, one per tab, shared by the service worker and the
 * CDP tools (tab-tools.js).
 *
 * A session attaches on demand and detaches IDLE_DETACH_MS after its last
 * command settles — never while one is in flight (an evaluate can await a slow
 * Promise for longer than the idle window):
 * Chrome shows its "is debugging this browser" bar on every tab while attached,
 * so let go soon after a burst of commands (long enough that a burst shares one
 * attach instead of flashing the bar per command). It stays attached while
 * something lives only as long as the session:
 *   - capture   — console / network capture (has its own TTL);
 *   - overrides — viewport, network, media, … emulation: Chrome drops every
 *                 override the moment the debugger detaches;
 *   - coverage  — a running JS / CSS coverage recording;
 *   - dialog    — an open alert / confirm / prompt / "Leave site?" prompt the
 *                 agent has to answer.
 *
 * Page.enable is turned on with every attach. It is not observable by the page
 * (unlike Runtime.enable), and it is how JavaScript dialogs are seen — but only
 * dialogs that open while the session is attached. One that opened before
 * (a "Leave site?" prompt raised by a navigation issued without the debugger,
 * say) is not announced to a new session, and Chrome then also refuses to
 * answer it from that session ("No dialog is showing"). What does give it away
 * is that the page stops answering: Page.enable never returns while the
 * renderer is blocked on a dialog. So an attach whose Page.enable does not
 * answer within PAGE_ENABLE_MS records an `unseen` dialog, which clears itself
 * once Page.enable finally answers (the dialog was closed in the tab).
 * Commands that may meet a "Leave site?" prompt (navigate / reload / back /
 * forward) therefore attach BEFORE they start the navigation.
 */

const IDLE_DETACH_MS = 5_000;
const PAGE_ENABLE_MS = 1_500;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LOG = '[OpenCockpit Bridge]';

/** tabId → session */
export const sessions = new Map();

export function session(tabId) {
  let s = sessions.get(tabId);
  if (!s) {
    s = {
      attached: false, attaching: null, idleTimer: null, inFlight: 0,
      capture: null, overrides: {}, coverage: null, dialog: null, dialogWaiters: [],
      lastAction: null,
    };
    sessions.set(tabId, s);
  }
  return s;
}

export function hasOverrides(s) {
  return !!s && Object.keys(s.overrides).length > 0;
}

// ── Who is being driven, and why (toolbar icon, popup, `tabs`) ───────────

const changeListeners = new Set();
let changeTimer = null;

/** Called (debounced) whenever a session attaches, detaches or changes what keeps it. */
export function onSessionsChanged(fn) {
  changeListeners.add(fn);
}

export function notifySessions() {
  clearTimeout(changeTimer);
  changeTimer = setTimeout(() => { for (const fn of changeListeners) fn(); }, 100);
}

/** Why a session is still attached, in words for the popup. */
export function sessionReasons(s) {
  const out = [];
  if (s.dialog) {
    out.push(s.dialog.unseen ? 'page not responding (dialog?)'
      : s.dialog.type === 'beforeunload' ? '"Leave site?" prompt open' : `${s.dialog.type}() dialog open`);
  }
  if (s.capture) out.push('console & network capture');
  const o = s.overrides;
  if (o.viewport) out.push(`${o.viewport.device} viewport`);
  if (o.media?.colorScheme) out.push(`${o.media.colorScheme} theme`);
  if (o.media?.type) out.push(`${o.media.type} media`);
  if (o.media?.reducedMotion) out.push('reduced motion');
  if (o.network) out.push(`${o.network.label} network`);
  if (o.cpu) out.push(`CPU ${o.cpu}x slower`);
  if (o.block) out.push('blocking URLs');
  if (s.coverage) out.push('recording coverage');
  return out;
}

/** Attached tabs: [{ tabId, reasons, captureUntil }]. No reasons = a command burst, about to let go. */
export function debuggingTabs() {
  const out = [];
  for (const [tabId, s] of sessions) {
    if (!s.attached) continue;
    out.push({ tabId, reasons: sessionReasons(s), captureUntil: s.capture?.until || null });
  }
  return out;
}

/** Everything that dies with the session — reset after a detach. */
function clearSessionState(s) {
  clearTimeout(s.idleTimer);
  if (s.capture) clearTimeout(s.capture.ttlTimer);
  s.capture = null;
  s.overrides = {};
  s.coverage = null;
  setDialog(s, null);
  notifySessions();
}

export async function attach(tabId) {
  const s = session(tabId);
  if (s.attached) return s;
  if (!s.attaching) {
    s.attaching = chrome.debugger.attach({ tabId }, '1.3')
      .then(async () => {
        s.attached = true;
        notifySessions();
        const enabled = chrome.debugger.sendCommand({ tabId }, 'Page.enable').then(() => true, () => true);
        const answered = await Promise.race([enabled, sleep(PAGE_ENABLE_MS).then(() => false)]);
        if (answered || s.dialog) return;
        // The renderer is blocked — almost certainly a dialog this session
        // never saw (see the header). It cannot be answered from here.
        const unseen = {
          type: 'unknown', unseen: true, message: '', defaultPrompt: null, url: null,
          trigger: s.lastAction, since: Date.now(),
        };
        clearTimeout(s.idleTimer);
        setDialog(s, unseen);
        enabled.then(() => {
          if (s.dialog !== unseen) return;
          setDialog(s, null);
          touch(tabId);
        });
      })
      .finally(() => { s.attaching = null; });
  }
  await s.attaching;
  return s;
}

export function touch(tabId) {
  const s = sessions.get(tabId);
  if (!s) return;
  clearTimeout(s.idleTimer);
  notifySessions();
  if (s.inFlight > 0 || s.capture || s.coverage || s.dialog || hasOverrides(s)) return;
  s.idleTimer = setTimeout(() => detach(tabId), IDLE_DETACH_MS);
}

/**
 * Chrome drops most overrides with the session, but NOT the device metrics
 * (viewport size): a detached tab would stay phone-sized, reload included.
 * Clear it explicitly while still attached.
 */
async function clearStickyOverrides(tabId) {
  await chrome.debugger.sendCommand({ tabId }, 'Emulation.clearDeviceMetricsOverride').catch(() => {});
}

export async function detach(tabId) {
  const s = sessions.get(tabId);
  if (!s) return;
  const hadViewport = !!s.overrides.viewport;
  clearSessionState(s);
  if (s.attached) {
    s.attached = false;
    if (hadViewport) await clearStickyOverrides(tabId);
    await chrome.debugger.detach({ tabId }).catch(() => {});
  }
}

export async function cdp(tabId, method, params) {
  // Counted from before the attach, so a timer armed by an earlier command
  // cannot detach the session under this one.
  const s = session(tabId);
  s.inFlight += 1;
  clearTimeout(s.idleTimer);
  try {
    await attach(tabId);
    return await chrome.debugger.sendCommand({ tabId }, method, params);
  } finally {
    s.inFlight -= 1;
    touch(tabId);
  }
}

export function forgetSession(tabId) {
  const s = sessions.get(tabId);
  if (s) clearSessionState(s);
  sessions.delete(tabId);
}

chrome.debugger.onDetach.addListener((source, reason) => {
  const s = sessions.get(source.tabId);
  if (!s) return;
  const hadViewport = !!s.overrides.viewport;
  s.attached = false;
  clearSessionState(s);
  if (reason === 'canceled_by_user') console.warn(LOG, `debugger detached by the user on tab ${source.tabId}`);
  // Cancelled from Chrome's bar (or the tab crashed) while a viewport was
  // emulated: hop back on just long enough to give the page its size back.
  if (hadViewport && reason !== 'target_closed') {
    chrome.debugger.attach({ tabId: source.tabId }, '1.3')
      .then(() => clearStickyOverrides(source.tabId))
      .then(() => chrome.debugger.detach({ tabId: source.tabId }))
      .catch(() => {});
  }
});

// ── JavaScript dialogs ──────────────────────────────────────────────────

const dialogListeners = new Set();

/**
 * Called at once (not debounced like onSessionsChanged) when a dialog opens or
 * closes, so the server's `health` knows before the agent's next command.
 */
export function onDialogChanged(fn) {
  dialogListeners.add(fn);
}

function setDialog(s, dialog) {
  const changed = s.dialog !== dialog;
  if (changed) notifySessions();
  s.dialog = dialog;
  if (changed) for (const fn of dialogListeners) fn();
  if (dialog) {
    const waiters = s.dialogWaiters.splice(0);
    for (const w of waiters) w(dialog);
  }
}

/** Resolves with the dialog as soon as one is open (now or later); never rejects. */
export function nextDialog(tabId) {
  const s = session(tabId);
  if (s.dialog) return { promise: Promise.resolve(s.dialog), cancel() {} };
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  s.dialogWaiters.push(resolve);
  return {
    promise,
    cancel() { const i = s.dialogWaiters.indexOf(resolve); if (i >= 0) s.dialogWaiters.splice(i, 1); },
  };
}

/**
 * Is a dialog open in the tab? Attaches if needed (Chrome then re-announces an
 * open dialog within a few hundred ms) and waits at most `ms` for it.
 */
export async function probeDialog(tabId, ms = 800) {
  const s = await attach(tabId);
  if (s.dialog) return s.dialog;
  const w = nextDialog(tabId);
  const found = await Promise.race([w.promise, new Promise((r) => setTimeout(() => r(null), ms))]);
  w.cancel();
  touch(tabId);
  return found;
}

/** `cockpit browser <id> dialog accept` — the text the agent sees in an error. */
/**
 * Everything type-specific about a dialog, in one place: what it is called and
 * what accepting / dismissing it does. Callers (tab-tools, the server's
 * `health`, the CLI) print these fields and never branch on the type.
 */
const DIALOG_KINDS = {
  alert: { name: 'an alert()', accept: 'OK', dismiss: 'close' },
  confirm: { name: 'a confirm()', accept: 'OK', dismiss: 'Cancel' },
  prompt: { name: 'a prompt()', accept: 'OK — --text "…" is the answer', dismiss: 'Cancel' },
  beforeunload: {
    name: 'a "Leave site? Changes you made may not be saved." prompt',
    accept: 'leave the page, discarding its unsaved changes (a pending navigation goes ahead)',
    dismiss: 'stay on the page',
  },
};

function dialogKind(d) {
  return DIALOG_KINDS[d.type] || { name: `a ${d.type} dialog`, accept: 'OK', dismiss: 'Cancel' };
}

/** One line saying what blocks the page — the text the agent sees in errors, `dialog` and `health`. */
export function describeDialog(d) {
  if (d.unseen) {
    return 'the page is not responding — most likely a dialog that opened while Cockpit was not watching the tab' +
      `${d.trigger ? ` (last command: \`${d.trigger}\`)` : ''}; Chrome only lets the user answer it`;
  }
  const during = d.trigger ? ` (opened during \`${d.trigger}\`)` : '';
  return `${dialogKind(d).name} is open${during}${d.message ? `: ${JSON.stringify(d.message)}` : ''}`;
}

/** The dialog as reported to the CLI (`dialog`, `health`). */
export function dialogInfo(d) {
  const kind = d.unseen ? null : dialogKind(d);
  return {
    type: d.type, message: d.message || '', defaultPrompt: d.defaultPrompt ?? null,
    trigger: d.trigger ?? null, answerable: !d.unseen,
    description: describeDialog(d),
    accept: kind?.accept ?? null, dismiss: kind?.dismiss ?? null,
  };
}

// ── Page event waiters ───────────────────────────────────────────────────

const pageWaiters = new Map(); // tabId → Set<{ method, pred, resolve }>

/** Resolves with the params of the next `method` event on the tab that passes `pred`; never rejects. */
export function nextPageEvent(tabId, method, pred = () => true) {
  let set = pageWaiters.get(tabId);
  if (!set) pageWaiters.set(tabId, set = new Set());
  let w;
  const promise = new Promise((resolve) => { w = { method, pred, resolve }; set.add(w); });
  return { promise, cancel() { set.delete(w); } };
}

// ── Page events every session listens to ────────────────────────────────

const fileChooserWaiters = new Map(); // tabId → resolve

export function nextFileChooser(tabId, ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { fileChooserWaiters.delete(tabId); resolve(null); }, ms);
    fileChooserWaiters.set(tabId, (p) => { clearTimeout(timer); fileChooserWaiters.delete(tabId); resolve(p); });
  });
}

const dragWaiters = new Map(); // tabId → resolve

export function onDragIntercepted(tabId, fn) {
  dragWaiters.set(tabId, fn);
  return () => dragWaiters.delete(tabId);
}

chrome.debugger.onEvent.addListener((source, method, params) => {
  for (const w of pageWaiters.get(source.tabId) || []) {
    if (w.method === method && w.pred(params)) w.resolve(params);
  }
  const s = sessions.get(source.tabId);
  if (!s) return;
  switch (method) {
    case 'Page.javascriptDialogOpening':
      clearTimeout(s.idleTimer);
      setDialog(s, {
        type: params.type, message: params.message, defaultPrompt: params.defaultPrompt ?? null,
        url: params.url, trigger: s.lastAction, since: Date.now(),
      });
      break;
    case 'Page.javascriptDialogClosed':
      setDialog(s, null);
      touch(source.tabId);
      break;
    case 'Page.fileChooserOpened':
      fileChooserWaiters.get(source.tabId)?.(params);
      break;
    case 'Input.dragIntercepted':
      dragWaiters.get(source.tabId)?.(params.data);
      break;
  }
});
