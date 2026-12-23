import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { TerminalHtml } from './terminalHtml';

const link = (url: string, text: string) => `\x1b]8;;${url}\x07${text}\x1b]8;;\x07`;

describe('TerminalHtml', () => {
  it('opens every printed link in a new tab', () => {
    const html = new TerminalHtml().ansi_to_html(`${link('https://example.com/1', 'one')} and ${link('https://example.com/2', 'two')}`);
    expect(html.match(/<a /g)).toHaveLength(2);
    expect(html.match(/<a target="_blank" rel="noopener noreferrer" href="https:/g)).toHaveLength(2);
  });

  it('does so when the output arrives in pieces', () => {
    const whole = link('https://example.com/1', 'one');
    for (let cut = 1; cut < whole.length; cut++) {
      const terminal = new TerminalHtml();
      const html = terminal.ansi_to_html(whole.slice(0, cut)) + terminal.ansi_to_html(whole.slice(cut));
      expect(html.replaceAll('<a target="_blank"', ''), `cut at ${cut}`).not.toContain('<a ');
    }
  });

  it('leaves printed HTML as text, and colors as they were', () => {
    expect(new TerminalHtml().ansi_to_html('<a href="/x">x</a>')).toBe('&lt;a href=&quot;/x&quot;&gt;x&lt;/a&gt;');
    expect(new TerminalHtml().ansi_to_html('\x1b[31mred\x1b[0m')).toBe('<span class="ansi-red-fg">red</span>');
  });

  it('is what every terminal view uses', () => {
    const users = execFileSync('git', ['grep', '-l', '--untracked', "from 'ansi_up'", '--', 'packages', 'src'], { encoding: 'utf8' });
    expect(users.trim().split('\n').filter((f) => !f.endsWith('.test.ts'))).toEqual(['packages/feature/console/src/client/terminalHtml.ts']);
  });
});
