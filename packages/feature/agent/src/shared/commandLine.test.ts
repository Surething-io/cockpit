import { describe, expect, it } from 'vitest';
import { commandDeleteRange, matchCommandLine, type CommandRegistry } from './commandLine';

const registry = (over: Partial<CommandRegistry> = {}): CommandRegistry => ({
  isSkill: (name) => ['cc', 'qa', '5e'].includes(name),
  isBot: (name) => name === 'surething-logs',
  sessions: [
    { title: 'Payments', cwd: '/p/a', sessionId: 's1' },
    { title: 'Payments fix', cwd: '/p/a', sessionId: 's2' },
    { title: 'Dup', cwd: '/p/a', sessionId: 's3' },
    { title: 'Dup', cwd: '/p/b', sessionId: 's4' },
  ],
  ...over,
});

const token = (line: string, reg = registry()) => {
  const span = matchCommandLine(line, reg);
  return span && { kind: span.kind, text: line.slice(span.start, span.end) };
};

describe('matchCommandLine', () => {
  it('marks a known skill in both loci and a known Bot', () => {
    expect(token('/cc cockpit terminal')).toEqual({ kind: 'skill', text: '/cc' });
    expect(token('/@qa')).toEqual({ kind: 'skill', text: '/@qa' });
    expect(token('/5e go')).toEqual({ kind: 'skill', text: '/5e' });
    expect(token('@surething-logs ')).toEqual({ kind: 'bot', text: '@surething-logs' });
  });

  it('allows leading whitespace and keeps the offsets on the token', () => {
    const span = matchCommandLine('  /cc x', registry());
    expect(span).toEqual({ kind: 'skill', start: 2, end: 5 });
  });

  it('only reads the start of a line', () => {
    expect(token('please run /cc')).toBeNull();
    expect(token('ask @surething-logs')).toBeNull();
  });

  it('needs the registry to know the name, exactly', () => {
    expect(token('/Users/me/foo.ts')).toBeNull();
    expect(token('/CC')).toBeNull();
    expect(token('/ccx')).toBeNull();
    expect(token('@somebody hi')).toBeNull();
    // A skill is not a Bot: the retired `@skill` spelling is prose.
    expect(token('@cc')).toBeNull();
  });

  it('marks the longest session title, case-insensitively, as typed', () => {
    expect(token('@payments fix the tests')).toEqual({ kind: 'session', text: '@payments fix' });
    expect(token('@Payments check')).toEqual({ kind: 'session', text: '@Payments' });
    expect(token('@Paymentsx')).toBeNull();
  });

  it('prefers a Bot over a session with the same name', () => {
    const reg = registry({ sessions: [{ title: 'surething-logs', cwd: '/p', sessionId: 'x' }] });
    expect(token('@surething-logs go', reg)).toEqual({ kind: 'bot', text: '@surething-logs' });
  });

  it('refuses what the server refuses: an ambiguous title and the session itself', () => {
    expect(token('@Dup go')).toBeNull();
    expect(token('@Payments go', registry({ selfSessionId: 's1' }))).toBeNull();
  });
});

describe('commandDeleteRange', () => {
  const match = (line: string) => matchCommandLine(line, registry());
  const del = (text: string, caret: number, key: 'Backspace' | 'Delete') => {
    const range = commandDeleteRange(text, caret, key, match);
    return range && text.slice(0, range[0]) + text.slice(range[1]);
  };

  it('backspace right after or inside a token takes the token and its trailing space', () => {
    expect(del('/cc fix it', 3, 'Backspace')).toBe('fix it');
    expect(del('/cc fix it', 1, 'Backspace')).toBe('fix it');
    expect(del('/cc', 3, 'Backspace')).toBe('');
    expect(del('@payments fix go', 13, 'Backspace')).toBe('go');
  });

  it('delete right before or inside a token takes it', () => {
    expect(del('/cc fix', 0, 'Delete')).toBe('fix');
    expect(del('/cc fix', 2, 'Delete')).toBe('fix');
  });

  it('leaves ordinary deletes alone', () => {
    // Before the token (backspace) or after it (delete), and past the separator.
    expect(del('/cc fix', 0, 'Backspace')).toBeNull();
    expect(del('/cc fix', 3, 'Delete')).toBeNull();
    expect(del('/cc fix', 4, 'Backspace')).toBeNull();
    // Not a command, or a later line's text.
    expect(del('/xx fix', 3, 'Backspace')).toBeNull();
    expect(del('hi /cc', 6, 'Backspace')).toBeNull();
  });

  it('works on the caret line of a multi-line message', () => {
    expect(del('intro\n/cc go\nend', 9, 'Backspace')).toBe('intro\ngo\nend');
    // Backspace at the start of the line after a token joins lines as usual.
    expect(del('/cc\nnext', 4, 'Backspace')).toBeNull();
  });
});
