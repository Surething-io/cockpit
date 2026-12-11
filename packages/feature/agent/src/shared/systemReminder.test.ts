import { describe, expect, it } from 'vitest';
import { displayedToolText, isSystemReminder, systemReminder } from './systemReminder';

describe('system reminders', () => {
  it('recognises exactly the blocks it builds', () => {
    expect(isSystemReminder(systemReminder('note'))).toBe(true);
    expect(isSystemReminder(`  ${systemReminder('note')}\n`)).toBe(true);
    // Output that mentions or contains the tag is the tool's own and stays visible.
    expect(isSystemReminder('grep hit: <system-reminder>')).toBe(false);
    expect(isSystemReminder(`${systemReminder('a')} trailing output`)).toBe(false);
    expect(isSystemReminder(`${systemReminder('a')}\n${systemReminder('b')}`)).toBe(false);
  });

  it('leaves reminders out of the text the chat shows', () => {
    expect(displayedToolText([{ type: 'text', text: 'out' }, { type: 'text', text: systemReminder('hint') }])).toBe('out');
    expect(displayedToolText([{ type: 'image' }, { type: 'text', text: 'a <system-reminder> b' }])).toBe('a <system-reminder> b');
  });
});
