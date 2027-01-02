import type { ElementContent } from 'hast';

const WIDE = /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/;
/** In ems. Text up to this wide stays on one line; longer text wraps, but never narrower. */
const MIN_TEXT = 6;

function textOf(nodes: ElementContent[]): string {
  return nodes.map((node) => node.type === 'text' ? node.value : node.type === 'element' ? textOf(node.children) : '').join('');
}

/**
 * The width class of a table cell. Chinese may break between any two characters, so a browser
 * short of room squeezes such a column to one character per line before it lets the table
 * scroll. Short cells do not wrap, so a narrow column stays as narrow as its text.
 */
export function tableCellWidth(children: ElementContent[] = []): string {
  let width = 0;
  for (const char of textOf(children).trim()) width += WIDE.test(char) ? 1 : 0.5;
  return width <= MIN_TEXT ? 'whitespace-nowrap' : 'min-w-32';
}
