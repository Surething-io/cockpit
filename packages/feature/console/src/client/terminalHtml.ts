import { AnsiUp } from 'ansi_up';

/**
 * Terminal output as HTML: the only user of ansi_up here. A program can print links
 * (OSC 8, as `gh` does), and ansi_up writes them without a target: a click replaced the
 * whole project pane with that page. Output is escaped, so `<a href` is always ansi_up's own.
 */
export class TerminalHtml extends AnsiUp {
  constructor() {
    super();
    this.use_classes = true;
  }

  override ansi_to_html(text: string): string {
    return super.ansi_to_html(text).replaceAll('<a href=', '<a target="_blank" rel="noopener noreferrer" href=');
  }
}
