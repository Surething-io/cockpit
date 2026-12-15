import {
  isInstructionGroup,
  type InstructionNode,
} from './effect/agentClient';

/**
 * Pinned quick instructions — the ones surfaced in the chat's bottom-left dock
 * so they are one click away without opening the popover.
 *
 * A pin is spelled in the text itself: an instruction starting with `*` is
 * pinned. No flag, no pin button — the user writes it in the editor like any
 * other text, and it survives every reorder, regroup, edit and the markdown
 * manager's round trip for free, because it IS the text.
 *
 * `**` does not count, so an instruction opening with markdown bold is not
 * mistaken for a pin. The marker is never sent: every send / insert path runs
 * the text through `stripPinMarker` first.
 */
const PIN_RE = /^\*(?!\*)\s*/;

export const isPinnedText = (text: string): boolean => PIN_RE.test(text);

/** The text to send or display, without the pin marker. Unpinned text is returned as-is. */
export const stripPinMarker = (text: string): string => text.replace(PIN_RE, '');

/** One chip in the pinned dock: a single instruction, or a group run step by step. */
export type PinnedEntry =
  | { kind: 'text'; text: string }
  | { kind: 'group'; name: string; steps: string[] };

/**
 * The steps a group runs, in order, each marker-stripped. Blank steps (a bare `*`)
 * have nothing to send and are skipped.
 */
export const groupSteps = (items: Array<{ text: string }>): string[] =>
  items.map((item) => stripPinMarker(item.text).trim()).filter(Boolean);

/**
 * Identity of a pinned entry: what clicking it would send. Two entries are the same
 * pin exactly when this is equal — a group by its name AND its steps, so two groups that
 * share a name but run different steps are two pins.
 */
export const pinKey = (entry: PinnedEntry): string =>
  entry.kind === 'text' ? `t:${entry.text}` : `g:${JSON.stringify([entry.name, entry.steps])}`;

/**
 * Every pinned entry across the given trees, marker stripped, in tree order — the ONE
 * list every surface shows (the desktop dock, the /m quick-instruction sheet).
 *
 * A pinned instruction (root or inside a group) is a `text` entry. A group whose
 * NAME starts with `*` is a `group` entry that runs all its instructions in order
 * (the same rule as an instruction: the marker is in the text, there is no pin
 * button). Pinning a group does not pin its items, nor the other way round.
 *
 * Deduped by pinKey, so one pinned in both the global and the project scope shows
 * once. A pin with nothing to send is skipped.
 */
export const collectPinned = (...trees: InstructionNode[][]): PinnedEntry[] => {
  const seen = new Set<string>();
  const out: PinnedEntry[] = [];
  const add = (entry: PinnedEntry) => {
    const key = pinKey(entry);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(entry);
  };
  for (const nodes of trees) {
    for (const node of nodes) {
      if (!isInstructionGroup(node)) {
        if (isPinnedText(node.text) && stripPinMarker(node.text)) add({ kind: 'text', text: stripPinMarker(node.text) });
        continue;
      }
      if (isPinnedText(node.name)) {
        const name = stripPinMarker(node.name);
        const steps = groupSteps(node.items);
        if (name && steps.length > 0) add({ kind: 'group', name, steps });
      }
      for (const item of node.items) {
        if (isPinnedText(item.text) && stripPinMarker(item.text)) add({ kind: 'text', text: stripPinMarker(item.text) });
      }
    }
  }
  return out;
};
