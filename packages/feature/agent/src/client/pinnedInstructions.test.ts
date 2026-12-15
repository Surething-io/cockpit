import { describe, expect, it } from 'vitest';
import type { InstructionNode } from './effect/agentClient';
import { collectPinned, isPinnedText, stripPinMarker, type PinnedEntry } from './pinnedInstructions';
import { parseInstructionsMarkdown } from './quickInstructionsMarkdown';

const texts = (entries: PinnedEntry[]) => entries.map((entry) => (entry.kind === 'text' ? entry.text : `[${entry.name}]`));

describe('pinned quick instructions (`*` prefix)', () => {
  it('treats a single leading * as the pin marker, not ** bold', () => {
    expect(isPinnedText('*Continue')).toBe(true);
    expect(isPinnedText('* Continue')).toBe(true);
    expect(isPinnedText('**Bold** start')).toBe(false);
    expect(isPinnedText('Continue *now*')).toBe(false);
  });

  it('strips the marker and the space after it, leaving other text alone', () => {
    expect(stripPinMarker('* Continue')).toBe('Continue');
    expect(stripPinMarker('*/qa')).toBe('/qa');
    expect(stripPinMarker('**Bold**')).toBe('**Bold**');
    expect(stripPinMarker('Plain')).toBe('Plain');
  });

  it('collects pins from loose items and groups, in order, deduped across scopes', () => {
    const global: InstructionNode[] = [
      { id: 'a', text: '*Continue' },
      { id: 'b', text: 'Not pinned' },
      { id: 'g', name: 'Group', items: [{ id: 'c', text: '* In a group' }, { id: 'd', text: 'plain' }] },
      { id: 'e', text: '*' },
    ];
    const project: InstructionNode[] = [
      { id: 'f', text: '* Continue' },
      { id: 'h', text: '*Project only' },
    ];
    expect(texts(collectPinned(global, project))).toEqual(['Continue', 'In a group', 'Project only']);
  });

  it('survives the markdown manager round trip, root and group child', () => {
    const parsed = parseInstructionsMarkdown('*Pinned root\nGroup\n- *Pinned child');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(texts(collectPinned(parsed.nodes))).toEqual(['Pinned root', 'Pinned child']);
  });

  it('a group whose name starts with * is pinned as a whole, its steps in order', () => {
    const global: InstructionNode[] = [
      { id: 'g', name: '* Release check', items: [{ id: 'a', text: 'lint' }, { id: 'b', text: '*test' }, { id: 'c', text: '*' }] },
      { id: 'h', name: 'Plain group', items: [{ id: 'd', text: 'x' }] },
    ];
    const project: InstructionNode[] = [
      { id: 'i', name: '*Release check', items: [{ id: 'e', text: 'other' }] },
    ];
    expect(collectPinned(global, project)).toEqual([
      { kind: 'group', name: 'Release check', steps: ['lint', 'test'] },
      // The pinned step is ALSO a pin of its own; group and item pins are independent.
      { kind: 'text', text: 'test' },
      // Same name, different steps: a different pin, not shadowed by the global one.
      { kind: 'group', name: 'Release check', steps: ['other'] },
    ]);
  });

  it('two pins are merged exactly when they would send the same thing', () => {
    const names = ['*A', '* A', '*B'];
    const stepSets = [['x'], ['x', 'y'], ['*x'], ['y']];
    const groups: InstructionNode[] = [];
    let id = 0;
    for (const name of names) for (const steps of stepSets) {
      groups.push({ id: `g${id++}`, name, items: steps.map((text) => ({ id: `i${id++}`, text })) });
    }
    const pins = collectPinned(groups.slice(0, 6), groups.slice(6)).filter((pin) => pin.kind === 'group');
    // Expected: one pin per distinct (stripped name, stripped steps) pair, nothing more, nothing less.
    const distinct = new Set(groups.map((g) => g as { name: string; items: { text: string }[] })
      .map((g) => JSON.stringify([stripPinMarker(g.name), g.items.map((i) => stripPinMarker(i.text))])));
    expect(pins.map((pin) => pin.kind === 'group' && JSON.stringify([pin.name, pin.steps]))).toEqual([...distinct]);
  });

  it('pins a group through the markdown manager too', () => {
    const parsed = parseInstructionsMarkdown('*Ship it\n- lint\n- test');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(collectPinned(parsed.nodes)).toEqual([{ kind: 'group', name: 'Ship it', steps: ['lint', 'test'] }]);
  });
});
