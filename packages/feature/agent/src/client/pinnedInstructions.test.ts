import { describe, expect, it } from 'vitest';
import type { InstructionNode } from './effect/agentClient';
import { collectPinned, isPinnedText, stripPinMarker, withoutPinned } from './pinnedInstructions';
import { parseInstructionsMarkdown } from './quickInstructionsMarkdown';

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
    expect(collectPinned(global, project)).toEqual(['Continue', 'In a group', 'Project only']);
  });

  it('survives the markdown manager round trip, root and group child', () => {
    const parsed = parseInstructionsMarkdown('*Pinned root\nGroup\n- *Pinned child');
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(collectPinned(parsed.nodes)).toEqual(['Pinned root', 'Pinned child']);
  });

  it('leaves pins out of the menu tree, dropping groups they emptied but not ones already empty', () => {
    const nodes: InstructionNode[] = [
      { id: 'a', text: '*Pinned' },
      { id: 'b', text: 'Loose' },
      { id: 'g1', name: 'Mixed', items: [{ id: 'c', text: '*p' }, { id: 'd', text: 'kept' }] },
      { id: 'g2', name: 'All pinned', items: [{ id: 'e', text: '*q' }] },
      { id: 'g3', name: 'New and empty', items: [] },
      { id: 'f', text: '**Bold** is not a pin' },
    ];
    expect(withoutPinned(nodes)).toEqual([
      { id: 'b', text: 'Loose' },
      { id: 'g1', name: 'Mixed', items: [{ id: 'd', text: 'kept' }] },
      { id: 'g3', name: 'New and empty', items: [] },
      { id: 'f', text: '**Bold** is not a pin' },
    ]);
  });
});
