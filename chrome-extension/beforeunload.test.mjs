// "Leave site? Changes you made may not be saved." on a tab Cockpit drives.
//
// Why: an agent filled an editor on a user's tab, then ran `navigate`. The
// page's beforeunload handler raised Chrome's "Leave site?" prompt while the
// debugger was not attached, so the extension never saw it: `evaluate` timed
// out, `reload` failed to inject, `dialog` said "no dialog open" and `health`
// looked fine. The user had to click "Leave" by hand.
//
// The fake Chrome below follows what a real one does (checked against Chrome
// for Testing over CDP):
//   - a navigation away from a page with a beforeunload handler raises the
//     prompt, and the renderer is blocked until it is answered;
//   - Page.javascriptDialogOpening reaches only sessions attached (Page
//     enabled) when it opened; a session attaching later is not told, its
//     Page.enable does not answer until the prompt closes, and
//     Page.handleJavaScriptDialog from it fails with "No dialog is showing".
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';

const TAB = 7;

function fakeChrome() {
  const eventListeners = [];
  const emit = (method, params) => { for (const fn of eventListeners) fn({ tabId: TAB }, method, params); };
  const page = {
    url: 'https://db.example.com/sql/1',
    dirty: false,          // a beforeunload handler that asks
    attached: false,
    enabled: false,        // Page.enable answered on the current attachment
    dialog: null,          // { seenBySession, go() } while the prompt is open
    enableWaiters: [],
    handled: [],
  };
  const unblock = () => { for (const r of page.enableWaiters.splice(0)) r({}); };
  const closeDialog = (accept) => {
    const d = page.dialog;
    page.dialog = null;
    if (d.seenBySession && page.attached) emit('Page.javascriptDialogClosed', { result: accept, userInput: '' });
    unblock();
    if (accept) d.go();
  };
  const commit = (url) => {
    page.url = url;
    page.dirty = false;
    if (page.attached && page.enabled) emit('Page.frameNavigated', { frame: { id: 'main', url } });
  };
  const removedListeners = new Set();
  const removeTab = () => { page.closed = true; for (const fn of [...removedListeners]) fn(TAB, {}); };
  // Every navigation — and closing the tab — goes through beforeunload first.
  const navigate = (url, then = () => commit(url)) => {
    if (!page.dirty) { setTimeout(then, page.commitMs); return; }
    setTimeout(() => {
      page.dialog = { seenBySession: page.attached && page.enabled, go: () => setTimeout(then, page.commitMs) };
      if (page.dialog.seenBySession) {
        emit('Page.javascriptDialogOpening', { type: 'beforeunload', message: '', url: page.url, defaultPrompt: '' });
      }
    }, page.beforeunloadMs);
  };
  const chrome = {
    runtime: { id: 'test-extension' },
    debugger: {
      attach: async () => { page.attached = true; page.enabled = false; },
      detach: async () => { page.attached = false; page.enabled = false; },
      sendCommand: ({ tabId }, method, params) => {
        if (method === 'Page.enable') {
          if (page.dialog) return new Promise((r) => page.enableWaiters.push(r)).then(() => { page.enabled = true; return {}; });
          page.enabled = true;
          return Promise.resolve({});
        }
        if (method === 'Page.handleJavaScriptDialog') {
          if (!page.dialog || !page.dialog.seenBySession) return Promise.reject(new Error('No dialog is showing'));
          page.handled.push(params.accept);
          closeDialog(params.accept);
          return Promise.resolve({});
        }
        if (page.dialog) return new Promise(() => {}); // the renderer is blocked
        return Promise.resolve({});
      },
      onDetach: { addListener() {} },
      onEvent: { addListener(fn) { eventListeners.push(fn); } },
    },
    tabs: {
      update: async (tabId, { url }) => { navigate(url); return {}; },
      reload: async () => { navigate(page.url); },
      goBack: async () => { navigate('https://db.example.com/back'); },
      goForward: async () => { navigate('https://db.example.com/forward'); },
      remove: async () => { navigate(null, removeTab); },
      onRemoved: {
        addListener(fn) { removedListeners.add(fn); },
        removeListener(fn) { removedListeners.delete(fn); },
      },
    },
  };
  return { chrome, page, closeDialog };
}

let fake, dbg, tools;
beforeAll(async () => {
  fake = fakeChrome();
  globalThis.chrome = fake.chrome;
  dbg = await import('./debugger-session.js');
  tools = await import('./tab-tools.js');
});

const t = { kind: 'tab', tabId: TAB };

beforeEach(async () => {
  vi.useFakeTimers();
  if (fake.page.dialog) fake.closeDialog(false);
  await dbg.detach(TAB);
  dbg.forgetSession(TAB);
  Object.assign(fake.page, {
    url: 'https://db.example.com/sql/1', dirty: true, handled: [], closed: false, beforeunloadMs: 20, commitMs: 50,
  });
});
afterEach(() => { vi.useRealTimers(); });

/** Settle `p` while letting fake time run; returns { value } or { error }. */
async function settle(p, ms = 20_000) {
  const out = p.then((value) => ({ value }), (error) => ({ error }));
  await vi.advanceTimersByTimeAsync(ms);
  return out;
}

/** What runTabCommand does in the service worker before running a command. */
function run(action, params = {}) {
  const known = dbg.sessions.get(TAB)?.dialog;
  if (known && action !== 'dialog') return Promise.reject(tools.dialogError(known));
  if (action !== 'dialog') dbg.session(TAB).lastAction = action;
  if (action === 'dialog') return tools.dialogCommand(t, params);
  return tools.navigateTab(t, action, params);
}

describe('navigate away from a page with a beforeunload handler', () => {
  it('fails fast, says "Leave site?" and how to answer — never times out', async () => {
    const start = Date.now();
    const r = await settle(run('navigate', { url: 'https://db.example.com/other' }), 2_000);
    expect(r.error?.code).toBe('DIALOG_OPEN');
    expect(r.error.message).toMatch(/Leave site\?/);
    expect(r.error.message).toMatch(/dialog accept/);
    expect(r.error.message).toMatch(/dialog dismiss/);
    expect(fake.page.url).toBe('https://db.example.com/sql/1');
    expect(Date.now() - start).toBeLessThanOrEqual(2_000);

    // `dialog` reports it, with the command it opened during.
    const shown = await settle(run('dialog'));
    expect(shown.value).toMatchObject({ open: true, type: 'beforeunload', trigger: 'navigate', answerable: true });

    // Any other command fails at once with the prompt.
    const other = await settle(run('reload'));
    expect(other.error?.message).toMatch(/Leave site\?/);
  });

  it('`dialog accept` leaves the page: the navigation goes ahead', async () => {
    await settle(run('navigate', { url: 'https://db.example.com/other' }));
    const r = await settle(run('dialog', { op: 'accept' }));
    expect(r.value).toMatchObject({ handled: 'accept', type: 'beforeunload' });
    expect(fake.page.handled).toEqual([true]);
    expect(fake.page.url).toBe('https://db.example.com/other');
    expect(dbg.sessions.get(TAB).dialog).toBeNull();
  });

  it('`dialog dismiss` stays on the page', async () => {
    await settle(run('navigate', { url: 'https://db.example.com/other' }));
    const r = await settle(run('dialog', { op: 'dismiss' }));
    expect(r.value).toMatchObject({ handled: 'dismiss', type: 'beforeunload' });
    expect(fake.page.url).toBe('https://db.example.com/sql/1');
    expect(dbg.sessions.get(TAB).dialog).toBeNull();
  });

  it('--discard-changes accepts the prompt on purpose', async () => {
    const r = await settle(run('navigate', { url: 'https://db.example.com/other', discardChanges: true }));
    expect(r.value).toEqual({ navigated: 'https://db.example.com/other', discardedChanges: true });
    expect(fake.page.url).toBe('https://db.example.com/other');
  });

  it('reload and back meet the prompt the same way', async () => {
    for (const action of ['reload', 'back']) {
      const r = await settle(run(action));
      expect(r.error?.message).toMatch(new RegExp(`^${action} is blocked: .*Leave site\\?`));
      await settle(run('dialog', { op: 'dismiss' }));
    }
  });

  it('a handler slower than any fixed wait still fails the command', async () => {
    fake.page.beforeunloadMs = 3_000;
    const r = await settle(run('navigate', { url: 'https://db.example.com/other' }), 4_000);
    expect(r.error?.code).toBe('DIALOG_OPEN');
    expect(r.error.message).toMatch(/Leave site\?/);
  });

  it('success is only reported once the new document is seen to commit', async () => {
    fake.page.dirty = false;
    fake.page.commitMs = 4_000;
    let settled = false;
    const p = run('navigate', { url: 'https://db.example.com/other' }).finally(() => { settled = true; });
    p.catch(() => {});
    await vi.advanceTimersByTimeAsync(3_500);
    expect(settled).toBe(false);
    const r = await settle(p, 1_000);
    expect(r.value).toEqual({ navigated: 'https://db.example.com/other' });
  });

  it('a navigation not seen to complete within the budget says so', async () => {
    fake.page.dirty = false;
    fake.page.commitMs = 60_000;
    const r = await settle(tools.navigateTab(t, 'navigate', { url: 'https://db.example.com/other' }, 2_000), 3_000);
    expect(r.value).toMatchObject({ navigated: 'https://db.example.com/other', committed: false });
  });

  it('a page without one navigates as soon as the new document commits', async () => {
    fake.page.dirty = false;
    const start = Date.now();
    const r = await settle(run('navigate', { url: 'https://db.example.com/other' }), 1_000);
    expect(r.value).toEqual({ navigated: 'https://db.example.com/other' });
    expect(fake.page.url).toBe('https://db.example.com/other');
    expect(Date.now() - start).toBeLessThanOrEqual(1_000);
  });
});

describe('close a tab Cockpit opened, with unsaved changes in it', () => {
  // Seen live: `close` removed the tab without the debugger attached, so the
  // prompt it raised could only be answered by the user, and was blamed on the
  // previous command (`evaluate`).
  it('answers the prompt itself and the tab is gone', async () => {
    dbg.session(TAB).lastAction = 'evaluate';
    const r = await settle(tools.closeOwnTab(TAB));
    expect(r.error).toBeUndefined();
    expect(r.value.closed).toBe(true);
    expect(r.value.answered).toEqual([expect.stringMatching(/Leave site\?.*opened during `close`/)]);
    expect(fake.page.handled).toEqual([true]);
    expect(fake.page.closed).toBe(true);
  });

  it('a clean tab just closes', async () => {
    fake.page.dirty = false;
    const r = await settle(tools.closeOwnTab(TAB));
    expect(r.value).toEqual({ closed: true });
    expect(fake.page.closed).toBe(true);
  });
});

describe('the dialog state is reported at once', () => {
  it('opening and closing a dialog notify without the session debounce', async () => {
    const calls = [];
    dbg.onDialogChanged(() => calls.push(dbg.sessions.get(TAB)?.dialog?.type ?? null));
    await settle(run('navigate', { url: 'https://db.example.com/other' }), 50);
    expect(calls).toEqual(['beforeunload']);
    await settle(run('dialog', { op: 'dismiss' }), 0);
    expect(calls).toEqual(['beforeunload', null]);
  });
});

describe('a prompt that opened while the debugger was not attached', () => {
  // The incident itself: the navigation was issued without the debugger, so
  // nothing ever announces the prompt to Cockpit.
  beforeEach(async () => {
    await fake.chrome.tabs.update(TAB, { url: 'https://db.example.com/other' });
    await vi.advanceTimersByTimeAsync(100);
    expect(fake.page.dialog).not.toBeNull();
  });

  it('`dialog` reports a blocked page it cannot answer instead of "no dialog open"', async () => {
    const shown = await settle(run('dialog'));
    expect(shown.value).toMatchObject({ open: true, answerable: false });
    const accept = await settle(run('dialog', { op: 'accept' }));
    expect(accept.error?.code).toBe('DIALOG_OPEN');
    expect(accept.error.message).toMatch(/Ask the user/);
    // Health reads this through the tab report.
    expect(dbg.dialogInfo(dbg.sessions.get(TAB).dialog)).toMatchObject({ answerable: false });
  });

  it('a page command fails within seconds, not at the 15s timeout', async () => {
    const hung = new Promise(() => {}); // executeScript into a blocked page
    const r = await settle(tools.watchDialogs(TAB, hung), 5_000);
    expect(r.error?.code).toBe('DIALOG_OPEN');
    expect(r.error.message).toMatch(/not responding/);
  });

  it('clears once the user answers it in the tab', async () => {
    await settle(run('dialog'));
    expect(dbg.sessions.get(TAB).dialog?.unseen).toBe(true);
    fake.closeDialog(true); // the user clicks "Leave"
    await vi.advanceTimersByTimeAsync(100);
    expect(dbg.sessions.get(TAB).dialog).toBeNull();
    const shown = await settle(run('dialog'));
    expect(shown.value).toEqual({ open: false });
  });
});
