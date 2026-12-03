/**
 * Comment ranges from the parse tree, so text analyses (maps' write and entry
 * patterns) can ignore prose without re-implementing each language's lexer.
 * The grammar already tells strings, regex literals, JSX text, raw strings and
 * nested block comments apart; any node whose type names a comment
 * (`comment`, `line_comment`, `block_comment`, …) is one range.
 */
import type { Node } from 'web-tree-sitter';

/** [start, end) of every comment, as JS string offsets (UTF-16 code units). */
export type CommentRange = [number, number];

export function commentRanges(root: Node): CommentRange[] {
  const out: CommentRange[] = [];
  const cursor = root.walk();
  try {
    for (;;) {
      if (cursor.nodeType.includes('comment')) out.push([cursor.startIndex, cursor.endIndex]);
      else if (cursor.gotoFirstChild()) continue;
      // Next sibling, or the next sibling of the nearest ancestor that has one.
      while (!cursor.gotoNextSibling()) {
        if (!cursor.gotoParent()) return out;
      }
    }
  } finally {
    cursor.delete();
  }
}

/** `text` with every range blanked to spaces, newlines kept: offsets and line
 *  numbers do not move. */
export function blankRanges(text: string, ranges: readonly CommentRange[]): string {
  if (!ranges.length) return text;
  let out = '';
  let at = 0;
  for (const [start, end] of ranges) {
    if (start < at || end > text.length) continue;
    out += text.slice(at, start) + text.slice(start, end).replace(/[^\n]/g, ' ');
    at = end;
  }
  return out + text.slice(at);
}
