/**
 * Per-session settings (model, effort, toggles …) between a window's chat tabs
 * and the project's session.json.
 *
 * session.json has more than one writer: every browser window's tabs, and the
 * server itself (the Scheduled Tasks board and `cockpit task` set a session's
 * "No history context"). A window used to POST the value of every setting its
 * tabs held on each save — including ones it had only read — so a stale tab
 * wrote an old value back over a newer one the next time anything changed.
 *
 * The contract, in two halves:
 *   - A window writes only what it CHANGED: a tab's value that differs from
 *     what session.json last said (`changedSettings`). Reading a value never
 *     makes a window its writer.
 *   - A window follows session.json: when it changes elsewhere, a tab with no
 *     unsaved change of its own takes the new values (`followDisk`).
 */
import { API_KEY_ENGINES, engineModelMapKey, readEngineModels, writeEngineModels } from '@cockpit/shared-utils/piEngines';
import type { ClaudeEffort, ClaudeModelId, CodexModelId, CodexReasoningEffort } from '@cockpit/feature-agent';
import type { TabInfo } from './useTabState';

/** session.json's per-session settings maps: map key → sessionId → value. */
export type SettingsMaps = Record<string, Record<string, string | boolean>>;

/** Every per-session settings map a tab writes (engines are not settings: a session keeps its engine). */
export const SETTING_KEYS: readonly string[] = [
  'ollamaModels',
  ...API_KEY_ENGINES.map(engineModelMapKey),
  'claudeModels', 'claudeEfforts', 'claudeFastModes', 'claudeThinkings',
  'codexModels', 'codexReasoningEfforts',
  'grokModels', 'grokReasoningEfforts',
  'agyModels', 'agyReasoningEfforts',
  'planModes', 'noHistories',
];

/** The settings maps out of a loaded session.json (anything else in it is ignored). */
export function settingsOfState(state: object | null | undefined): SettingsMaps {
  const maps: SettingsMaps = {};
  const source = (state ?? {}) as Record<string, unknown>;
  for (const key of SETTING_KEYS) {
    const map = source[key];
    if (map && typeof map === 'object') maps[key] = { ...(map as Record<string, string | boolean>) };
  }
  return maps;
}

/**
 * What these tabs hold, in session.json's shape. Only DECIDED values: `undefined`
 * means a tab has not established the value yet (a session reopened from a list
 * starts that way, and Chat's local fallback is not the tab's answer), so it is
 * never written — writing the fallback once downgraded a Built-in Agent session
 * to 'sdk' on disk just by reopening it. Chat backfills the rest from the store.
 */
export function settingsOfTabs(tabs: readonly TabInfo[]): SettingsMaps {
  const maps: SettingsMaps = {};
  const put = (key: string, sessionId: string, value: string | boolean | undefined) => {
    if (value === undefined) return;
    (maps[key] ??= {})[sessionId] = value;
  };
  for (const tab of tabs) {
    const sid = tab.sessionId;
    if (!sid) continue;
    // Model and effort pickers have no "unset" value worth keeping: empty = not chosen.
    put('ollamaModels', sid, tab.ollamaModel || undefined);
    writeEngineModels(maps as Parameters<typeof writeEngineModels>[0], sid, tab.engineModels);
    put('claudeModels', sid, tab.claudeModel || undefined);
    put('claudeEfforts', sid, tab.claudeEffort || undefined);
    put('codexModels', sid, tab.codexModel || undefined);
    put('codexReasoningEfforts', sid, tab.codexReasoningEffort || undefined);
    put('grokModels', sid, tab.grokModel || undefined);
    put('grokReasoningEfforts', sid, tab.grokReasoningEffort);
    put('agyModels', sid, tab.agyModel || undefined);
    put('agyReasoningEfforts', sid, tab.agyReasoningEffort);
    put('claudeFastModes', sid, tab.claudeFastMode);
    put('claudeThinkings', sid, tab.claudeThinking);
    put('planModes', sid, tab.planMode);
    put('noHistories', sid, tab.noHistory);
  }
  return maps;
}

/** session.json drops defaults (off, empty): an absent entry and a default one are the same value. */
const sameValue = (a: string | boolean | undefined, b: string | boolean | undefined): boolean =>
  a === b || ((a === undefined || a === false || a === '') && (b === undefined || b === false || b === ''));

/** The entries of `held` that differ from what session.json last said: this window's own changes. */
export function changedSettings(held: SettingsMaps, disk: SettingsMaps): SettingsMaps {
  const changed: SettingsMaps = {};
  for (const [key, map] of Object.entries(held)) {
    for (const [sid, value] of Object.entries(map)) {
      if (!sameValue(value, disk[key]?.[sid])) (changed[key] ??= {})[sid] = value;
    }
  }
  return changed;
}

/** session.json after the server merged `changes` into `disk` (per-entry overwrite). */
export function withChanges(disk: SettingsMaps, changes: SettingsMaps): SettingsMaps {
  const next: SettingsMaps = { ...disk };
  for (const [key, map] of Object.entries(changes)) next[key] = { ...next[key], ...map };
  return next;
}

/** A session's settings as a tab holds them, from session.json. */
export function tabSettingsFrom(disk: SettingsMaps, sid: string): Partial<TabInfo> {
  const str = (key: string) => (disk[key]?.[sid] as string | undefined) || undefined;
  const flag = (key: string) => disk[key]?.[sid] as boolean | undefined;
  return {
    ollamaModel: str('ollamaModels'),
    engineModels: readEngineModels(disk as Parameters<typeof readEngineModels>[0], sid),
    claudeModel: str('claudeModels') as ClaudeModelId | undefined,
    claudeEffort: str('claudeEfforts') as ClaudeEffort | undefined,
    claudeFastMode: flag('claudeFastModes'),
    claudeThinking: flag('claudeThinkings'),
    codexModel: str('codexModels') as CodexModelId | undefined,
    codexReasoningEffort: str('codexReasoningEfforts') as CodexReasoningEffort | undefined,
    grokModel: str('grokModels'),
    grokReasoningEffort: str('grokReasoningEfforts'),
    agyModel: str('agyModels'),
    agyReasoningEffort: str('agyReasoningEfforts'),
    planMode: flag('planModes') || undefined,
    noHistory: flag('noHistories') || undefined,
  };
}

/**
 * The tab after session.json changed from `before` to `after`. A tab holding a
 * change it has not saved yet keeps it (its save will send it); any other tab
 * takes the file's values. Returns the same object when nothing changed.
 */
export function followDisk(tab: TabInfo, before: SettingsMaps, after: SettingsMaps): TabInfo {
  const sid = tab.sessionId;
  if (!sid) return tab;
  const held = settingsOfTabs([tab]);
  if (Object.keys(changedSettings(held, before)).length) return tab;
  const next: TabInfo = { ...tab, ...tabSettingsFrom(after, sid) };
  // The file drops a toggle that is off. A tab that held a decided value keeps one
  // (off): `undefined` would hand the toggle back to Chat's local fallback, which
  // still shows whatever was last clicked in this window.
  for (const field of TOGGLES) {
    if (tab[field] !== undefined && next[field] === undefined) next[field] = false;
  }
  return sameSettings(held, settingsOfTabs([next])) ? tab : next;
}

const TOGGLES = ['claudeFastMode', 'claudeThinking', 'planMode', 'noHistory'] as const;

const sameSettings = (a: SettingsMaps, b: SettingsMaps): boolean =>
  !Object.keys(changedSettings(a, b)).length && !Object.keys(changedSettings(b, a)).length;
