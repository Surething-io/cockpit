import { describe, expect, it } from 'vitest';
import { formatCommandsText, parseCommandsText } from './quickCommandsText';

describe('quick-command text form', () => {
  it('formats one `name: command` per line', () => {
    expect(formatCommandsText([
      { name: 'pg', command: 'psql -h localhost' },
      { name: '3000', command: 'http://localhost:3000' },
    ])).toBe('pg: psql -h localhost\n3000: http://localhost:3000');
  });

  it('splits on the first colon only, keeping colons in the command', () => {
    expect(parseCommandsText('3000: http://localhost:3000\n\n  db :  redis-cli -u redis://a:b@h:6379  ')).toEqual({
      ok: true,
      commands: [
        { name: '3000', command: 'http://localhost:3000' },
        { name: 'db', command: 'redis-cli -u redis://a:b@h:6379' },
      ],
    });
  });

  it('round-trips a literal backslash-n untouched', () => {
    const commands = [{ name: 'p', command: "printf 'a\\nb'" }];
    expect(parseCommandsText(formatCommandsText(commands))).toEqual({ ok: true, commands });
  });

  it('flattens a stored real newline instead of splitting the entry', () => {
    expect(formatCommandsText([{ name: 'x', command: 'a\nb' }])).toBe('x: a b');
  });

  it('reports the first line without a usable name or command', () => {
    expect(parseCommandsText('ok: ls\nmy cmd: ls')).toEqual({ ok: false, line: 2 });
    expect(parseCommandsText('ok: ls\n\nls -la')).toEqual({ ok: false, line: 3 });
    expect(parseCommandsText('empty:')).toEqual({ ok: false, line: 1 });
  });

  it('parses an empty text as an empty list', () => {
    expect(parseCommandsText('  \n')).toEqual({ ok: true, commands: [] });
  });
});
