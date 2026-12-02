/**
 * Where each function's body content starts: the first statement of a block
 * body, or the expression of an expression body (`=> a && b`). Computed from
 * the syntax tree the index already parsed, next to complexity, so anything
 * that needs it (CRAP: does the body share the declaration line?) reads the
 * index instead of parsing the file again.
 */
import type { Node } from 'web-tree-sitter';

export interface BodyStartTarget {
  qualifiedName: string;
  kind: string;
  declLine: number;
  endLine: number;
}

const BLOCK = /^(statement_block|block|compound_statement)$/;
const isFunction = (kind: string) => kind === 'function' || kind === 'method';

/** qualifiedName → 1-based line of the body's first content, for every
 *  function / method whose node is found. */
export function computeBodyStarts(root: Node, symbols: readonly BodyStartTarget[]): Map<string, number> {
  const fns = symbols.filter(s => isFunction(s.kind));
  const out = new Map<string, number>();
  if (!fns.length) return out;
  const declRows = new Set(fns.map(s => s.declLine - 1));

  // Nodes starting on a declaration line that have a `body` (the function node
  // itself, or a wrapper that names its body), keyed by the body's last row.
  const byEnd = new Map<number, Array<{ start: Node['startPosition']; first: number }>>();
  const stack: Node[] = [root];
  while (stack.length) {
    const n = stack.pop()!;
    if (declRows.has(n.startPosition.row)) {
      const body = n.childForFieldName('body');
      if (body) {
        const first = BLOCK.test(body.type) ? body.namedChildren.find(c => c && !c.type.endsWith('comment')) ?? null : body;
        if (first) {
          const list = byEnd.get(body.endPosition.row) ?? [];
          list.push({ start: n.startPosition, first: first.startPosition.row + 1 });
          byEnd.set(body.endPosition.row, list);
        }
      }
    }
    for (let i = n.namedChildCount - 1; i >= 0; i--) { const c = n.namedChild(i); if (c) stack.push(c); }
  }

  for (const s of fns) {
    // The candidate on this declaration row whose body ends where the function
    // does; several (a variable declaration and its arrow) → the innermost.
    const hits = (byEnd.get(s.endLine - 1) ?? []).filter(c => c.start.row === s.declLine - 1);
    if (!hits.length) continue;
    const inner = hits.reduce((a, b) => (b.start.column > a.start.column ? b : a));
    out.set(s.qualifiedName, inner.first);
  }
  return out;
}
