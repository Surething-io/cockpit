/**
 * session.json has several writers: each window's tabs and the server (the
 * Scheduled Tasks board, `cockpit task`). Whatever order their writes, saves and
 * change notifications arrive in, the file ends on the LAST explicit change, and
 * every window ends up showing it.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { TabInfo } from './useTabState';
import { changedSettings, followDisk, settingsOfTabs, withChanges, type SettingsMaps } from './sessionSettingsSync';

const SID = 's1';
type Field = 'noHistory' | 'claudeModel';
const MAP: Record<Field, string> = { noHistory: 'noHistories', claudeModel: 'claudeModels' };

/** `local` is Chat's own fallback: what the user last set here, shown while the tab holds no value. */
interface Win { tab: TabInfo; disk: SettingsMaps; inbox: number; local: boolean }

/** POST /api/project-state's merge: per entry, defaults (off, empty) dropped. */
function serverMerge(file: SettingsMaps, changes: SettingsMaps): SettingsMaps {
  const next: SettingsMaps = structuredClone(file);
  for (const [key, map] of Object.entries(changes)) {
    for (const [sid, value] of Object.entries(map)) {
      next[key] ??= {};
      if (value === false || value === '') delete next[key][sid];
      else next[key][sid] = value;
    }
  }
  return next;
}

const shown = (w: Win, field: Field) =>
  field === 'noHistory' ? (w.tab.noHistory ?? w.local) : (w.tab.claudeModel ?? '');
const stored = (file: SettingsMaps, field: Field) =>
  field === 'noHistory' ? !!file.noHistories?.[SID] : ((file.claudeModels?.[SID] as string) ?? '');

type Op =
  | { kind: 'edit'; win: number; field: Field; model: string }
  | { kind: 'external'; field: Field; model: string }
  | { kind: 'save'; win: number }
  | { kind: 'deliver'; win: number };

const op: fc.Arbitrary<Op> = fc.oneof(
  fc.record({ kind: fc.constant('edit' as const), win: fc.integer({ min: 0, max: 1 }), field: fc.constantFrom<Field>('noHistory', 'claudeModel'), model: fc.constantFrom('opus', 'sonnet', 'haiku') }),
  fc.record({ kind: fc.constant('external' as const), field: fc.constantFrom<Field>('noHistory', 'claudeModel'), model: fc.constantFrom('opus', 'sonnet', 'haiku') }),
  fc.record({ kind: fc.constant('save' as const), win: fc.integer({ min: 0, max: 1 }) }),
  fc.record({ kind: fc.constant('deliver' as const), win: fc.integer({ min: 0, max: 1 }) }),
);

function run(ops: Op[]) {
  let file: SettingsMaps = {};
  const last: Record<Field, boolean | string> = { noHistory: false, claudeModel: '' };
  const wins: Win[] = [0, 1].map(i => ({ tab: { id: `t${i}`, title: '', sessionId: SID }, disk: {}, inbox: 0, local: false }));

  const notifyAll = () => wins.forEach(w => { w.inbox++; });
  const deliver = (w: Win) => {
    if (!w.inbox) return;
    w.inbox = 0;
    const after = structuredClone(file);
    w.tab = followDisk(w.tab, w.disk, after);
    w.disk = after;
  };
  const save = (w: Win) => {
    const changes = changedSettings(settingsOfTabs([w.tab]), w.disk);
    file = serverMerge(file, changes);
    w.disk = withChanges(w.disk, changes);
    notifyAll();
  };

  for (const o of ops) {
    if (o.kind === 'edit') {
      // A user edits what the window shows: a toggle flips, a picker takes another value.
      const w = wins[o.win];
      const value = o.field === 'noHistory' ? !shown(w, 'noHistory') : o.model;
      if (value === shown(w, o.field)) continue;
      w.tab = { ...w.tab, [o.field]: value };
      if (o.field === 'noHistory') w.local = value as boolean;
      last[o.field] = value;
      save(w);
    } else if (o.kind === 'external') {
      const value = o.field === 'noHistory' ? !stored(file, 'noHistory') : o.model;
      file = serverMerge(file, { [MAP[o.field]]: { [SID]: value } });
      last[o.field] = value;
      notifyAll();
    } else if (o.kind === 'save') {
      save(wins[o.win]);
    } else {
      deliver(wins[o.win]);
    }
  }
  // Let every pending notification land, as the socket eventually does.
  for (let i = 0; i < 3; i++) wins.forEach(deliver);
  return { file, last, wins };
}

describe('session settings with several writers', () => {
  it('end on the last explicit change, shown in every window', () => {
    fc.assert(fc.property(fc.array(op, { maxLength: 30 }), (ops) => {
      const { file, last, wins } = run(ops);
      for (const field of ['noHistory', 'claudeModel'] as Field[]) {
        expect(stored(file, field), field).toBe(last[field]);
        for (const w of wins) expect(shown(w, field), `${w.tab.id} ${field}`).toBe(last[field]);
      }
    }), { numRuns: 500 });
  });

  it('a window that only read a value never writes it back (the board/CLI case)', () => {
    const { file } = run([
      { kind: 'edit', win: 0, field: 'noHistory', model: '' }, // the chat turns it on …
      { kind: 'edit', win: 0, field: 'noHistory', model: '' }, // … and off: the tab now holds `false`
      { kind: 'external', field: 'noHistory', model: '' },   // board turns it on
      { kind: 'save', win: 0 },                              // a chat window saves (tab switch) before hearing of it
    ]);
    expect(stored(file, 'noHistory')).toBe(true);
  });
});
