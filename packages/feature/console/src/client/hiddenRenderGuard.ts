import type { Terminal } from '@xterm/xterm';

interface RowRenderer { renderRows(start: number, end: number): void }

/**
 * Stops a terminal that is not laid out (a folded bubble, a hidden tab) from drawing its rows.
 *
 * xterm pauses most drawing by itself when off screen, but a reset, a screen switch or a cleared
 * selection still redraws every row. To draw a cell it measures the glyph, and it only remembers
 * widths above zero. Under `display: none` every width is zero, so each cell of each row forces a
 * layout of the whole page, every time: three folded shells held a phone for many seconds.
 *
 * Output is still parsed while hidden; the rows are drawn once when the terminal shows up again.
 * The renderer is not public API. Without it the terminal draws as xterm does on its own.
 */
export function attachHiddenRenderGuard(term: Terminal, container: HTMLElement): () => void {
  const renderer = (term as unknown as {
    _core?: { _renderService?: { _renderer?: { value?: RowRenderer } } };
  })._core?._renderService?._renderer?.value;
  if (typeof renderer?.renderRows !== 'function') return () => {};

  let laidOut = container.clientWidth > 0;
  let stale = false;
  const renderRows = renderer.renderRows.bind(renderer);
  renderer.renderRows = (start, end) => {
    if (laidOut) renderRows(start, end);
    else stale = true;
  };

  const observer = new ResizeObserver(() => {
    laidOut = container.clientWidth > 0;
    if (!laidOut || !stale) return;
    stale = false;
    term.refresh(0, term.rows - 1);
  });
  observer.observe(container);
  return () => observer.disconnect();
}
