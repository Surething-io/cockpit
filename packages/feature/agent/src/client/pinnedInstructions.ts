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

/**
 * Every pinned instruction across the given trees, marker stripped, in tree
 * order (root loose items and group items alike). Deduped by the stripped
 * text, so one pinned in both the global and the project scope shows once.
 * A pin whose text is nothing but the marker is skipped — it has nothing to send.
 */
export const collectPinned = (...trees: InstructionNode[][]): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const nodes of trees) {
    for (const node of nodes) {
      const texts = isInstructionGroup(node) ? node.items.map((i) => i.text) : [node.text];
      for (const text of texts) {
        if (!isPinnedText(text)) continue;
        const body = stripPinMarker(text);
        if (!body || seen.has(body)) continue;
        seen.add(body);
        out.push(body);
      }
    }
  }
  return out;
};

/** Cross-frame (every project iframe) save notification; see instructionsBus. */
export { notifyInstructionsChanged, onInstructionsChanged } from '@cockpit/shared-api';

/**
 * The tree minus its pins — what the quick-instruction menu lists, since a
 * pinned instruction already sits in the dock. A group left with no items is
 * dropped too (an empty folder would read as "nothing here"). Display only:
 * never save this tree, it would delete every pin.
 */
export const withoutPinned = (nodes: InstructionNode[]): InstructionNode[] =>
  nodes.flatMap<InstructionNode>((node) => {
    if (!isInstructionGroup(node)) return isPinnedText(node.text) ? [] : [node];
    const items = node.items.filter((item) => !isPinnedText(item.text));
    if (items.length === node.items.length) return [node];
    return items.length > 0 ? [{ ...node, items }] : [];
  });
