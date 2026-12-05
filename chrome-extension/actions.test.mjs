// Contract of actions.js: it is the one catalog of `cockpit browser` actions
// the extension runs, and every per-action decision the service worker makes
// (approval, site access, tab-only, dialog-safe, navigates, background notes)
// is read from it.
//
//   - complete: every action background.js or page-core.js can run has an entry;
//   - no dead entries: every entry is something one of them runs;
//   - the security-relevant sets are pinned here, so changing who may skip the
//     per-tab approval is a deliberate edit to this test, not a side effect;
//   - backgroundNotes() is checked over its whole input space.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { ACTIONS, UNKNOWN_ACTION, actionInfo, backgroundNotes } from './actions.js';

const here = (f) => readFileSync(join(__dirname, f), 'utf8');

/** Handlers page-core.js exposes, minus the internal ones (leading `_`, probe_state). */
function pageCoreActions() {
  const src = here('page-core.js');
  const body = src.slice(src.indexOf('const handlers = {'), src.indexOf('\n};', src.indexOf('const handlers = {')));
  return new Set([...body.matchAll(/^ {2}(?:async )?([a-z_]+)(?::|\()/gm)].map(m => m[1])
    .filter(a => !a.startsWith('_') && a !== 'probe_state'));
}

/** Actions background.js's command dispatchers handle: `case 'x':` and `action === 'x'`. */
function backgroundActions() {
  const src = here('background.js');
  const body = src.slice(src.indexOf('async function runCommand('), src.indexOf('// ── Screenshot'));
  return new Set([...body.matchAll(/case '([a-z_]+)':|action === '([a-z_]+)'/g)].map(m => m[1] || m[2]));
}

const keys = (pred) => new Set(Object.keys(ACTIONS).filter(a => pred(ACTIONS[a])));

describe('the action catalog', () => {
  it('has an entry for every action the extension can run', () => {
    const runnable = new Set([...pageCoreActions(), ...backgroundActions()]);
    expect([...runnable].filter(a => !(a in ACTIONS)).sort()).toEqual([]);
  });

  it('has no entry the extension cannot run', () => {
    const runnable = new Set([...pageCoreActions(), ...backgroundActions()]);
    expect(Object.keys(ACTIONS).filter(a => !runnable.has(a)).sort()).toEqual([]);
  });

  it('gives every entry every attribute, typed', () => {
    for (const [name, a] of Object.entries(ACTIONS)) {
      for (const k of ['entersPage', 'tabOnly', 'dialogSafe', 'navigates', 'needsRendering']) {
        expect(typeof a[k], `${name}.${k}`).toBe('boolean');
      }
    }
  });

  it('rejects an unknown action instead of inventing defaults', () => {
    expect(actionInfo('no_such_action')).toBeNull();
  });

  it('treats an unknown action as strictly as possible', () => {
    expect(UNKNOWN_ACTION).toMatchObject({ entersPage: true, dialogSafe: false, navigates: false });
  });

  // Pinned policy: these decide what runs without the user's per-tab approval
  // and what may run while a JS dialog blocks the page.
  it('pins which actions skip approval and site access (they never enter the page)', () => {
    expect(keys(a => !a.entersPage)).toEqual(new Set(['url', 'title', 'show', 'release', 'debug_state']));
  });
  it('pins the tab-only actions', () => {
    expect(keys(a => a.tabOnly)).toEqual(new Set(['release', 'viewport', 'emulate', 'dialog', 'upload', 'drag', 'coverage']));
  });
  it('pins the actions allowed while a dialog is open', () => {
    expect(keys(a => a.dialogSafe)).toEqual(new Set(['dialog', 'viewport', 'emulate', 'theme', 'show', 'screenshot', 'coverage']));
  });
  it('pins the navigating actions', () => {
    expect(keys(a => a.navigates)).toEqual(new Set(['navigate', 'reload', 'back', 'forward']));
  });
});

describe('backgroundNotes', () => {
  const ENVS = [];
  for (const kind of ['tab', 'bubble']) {
    for (const active of [true, false]) {
      for (const minimized of [true, false]) ENVS.push({ kind, active, minimized });
    }
  }

  it('notes exactly the rendering-dependent actions on a tab Chrome is not rendering', () => {
    for (const action of Object.keys(ACTIONS)) {
      for (const env of ENVS) {
        const notes = backgroundNotes(action, env);
        const hidden = env.kind === 'tab' && (!env.active || env.minimized);
        const expected = hidden && ACTIONS[action].needsRendering;
        expect(notes.length > 0, `${action} ${JSON.stringify(env)}`).toBe(expected);
        if (expected) expect(notes[0]).toMatch(/show/);
      }
    }
  });

  it('says nothing about an unknown action', () => {
    expect(backgroundNotes('no_such_action', { kind: 'tab', active: false, minimized: false })).toEqual([]);
  });
});
