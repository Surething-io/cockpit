/**
 * Constraint: BubbleExtensionContract (structural, L4).
 *
 * The browser bubble (a TS React component) and the OpenCockpit Bridge
 * extension (plain JS loaded unpacked) cannot import one shared module, yet
 * they must agree on two things:
 *
 *   1. the bubble iframe's name, `cockpit-bubble-<id>` — the extension finds
 *      the bubble by it (background.js) and only installs its in-page hook in a
 *      frame named that way (bubble-hook.js);
 *   2. the messages the hook posts to the bubble — every `cockpit:<type>` the
 *      hook sends is handled by the bubble, and the bubble handles no type the
 *      hook never sends.
 *
 * Why: a drift on either side fails silently — every command answers
 * TARGET_NOT_FOUND, or URL sync / new-tab just stop — while every other test
 * stays green. This test is the shared definition.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const BUBBLE = 'packages/feature/console/src/client/plugins/browser/BrowserBubble.tsx';
const BACKGROUND = 'chrome-extension/background.js';
const HOOK = 'chrome-extension/bubble-hook.js';

const all = (src: string, re: RegExp) => [...src.matchAll(re)].map((m) => m[1]);

describe('bubble ↔ extension contract', () => {
  it('both sides name the bubble frame the same way', () => {
    // The UI's definition: bubbleFrameName(id) returns `<prefix>${id}`.
    const ui = all(read(BUBBLE), /function bubbleFrameName\(id: string\): string \{\s*return `([^`$]+)\$\{id\}`/g);
    expect(ui, `${BUBBLE}: bubbleFrameName not found`).toHaveLength(1);
    const prefix = ui[0];

    // Every frame-name prefix the extension builds or tests for.
    const built = all(read(BACKGROUND), /`(cockpit-[\w-]*-)\$\{(?:bubbleId|target\.bubbleId)\}`/g);
    const tested = all(read(HOOK), /window\.name\.startsWith\('([^']+)'\)/g);
    expect(built.length, `${BACKGROUND}: no frame name found`).toBeGreaterThan(0);
    expect(tested.length, `${HOOK}: no frame-name check found`).toBeGreaterThan(0);
    expect(new Set([...built, ...tested])).toEqual(new Set([prefix]));
  });

  it('every message the hook posts is handled by the bubble, and nothing else is', () => {
    const sent = new Set(all(read(HOOK), /notifyParent\('([\w-]+)'/g).map((t) => `cockpit:${t}`));
    const handled = new Set(all(read(BUBBLE), /type === '(cockpit:[\w-]+)'/g));
    expect(sent.size, `${HOOK}: no notifyParent calls found`).toBeGreaterThan(0);
    expect(handled).toEqual(sent);
  });
});
