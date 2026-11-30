/**
 * Cyclomatic complexity per function / method, from the syntax tree the index
 * already parsed: 1 + the decision points whose line falls inside the symbol and
 * in no smaller function-like symbol. Decision points are branches, loops, case
 * arms, catch clauses, conditional expressions and short-circuit operators.
 *
 * Inline callbacks that are not symbols count toward their enclosing function,
 * which is how a reader experiences them. A measure, never a verdict.
 */
import type { Node } from 'web-tree-sitter';
import type { GrammarId } from './languageMap';

interface DecisionTable {
  /** Node types that are one decision point each. */
  nodes: ReadonlySet<string>;
  /** Binary-operator node type whose operator text decides whether it counts. */
  binary?: { type: string; operators: ReadonlySet<string> };
}

const JS_TS: DecisionTable = {
  nodes: new Set(['if_statement', 'for_statement', 'for_in_statement', 'while_statement', 'do_statement', 'switch_case', 'catch_clause', 'ternary_expression']),
  binary: { type: 'binary_expression', operators: new Set(['&&', '||', '??']) },
};

const TABLES: Partial<Record<GrammarId, DecisionTable>> = {
  typescript: JS_TS,
  tsx: JS_TS,
  javascript: JS_TS,
  python: {
    // `boolean_operator` is `and` / `or`; comprehension `if` / `for` are decisions too.
    nodes: new Set(['if_statement', 'elif_clause', 'for_statement', 'while_statement', 'except_clause', 'conditional_expression', 'case_clause', 'if_clause', 'for_in_clause', 'boolean_operator']),
  },
  go: {
    nodes: new Set(['if_statement', 'for_statement', 'expression_case', 'type_case', 'communication_case']),
    binary: { type: 'binary_expression', operators: new Set(['&&', '||']) },
  },
  rust: {
    nodes: new Set(['if_expression', 'while_expression', 'for_expression', 'loop_expression', 'match_arm']),
    binary: { type: 'binary_expression', operators: new Set(['&&', '||']) },
  },
};

export interface ComplexityTarget {
  qualifiedName: string;
  kind: string;
  startLine: number;
  endLine: number;
}

/** Map qualifiedName → complexity for every function / method in `symbols`.
 *  Empty for grammars without a decision table. */
export function computeComplexity(root: Node, grammar: GrammarId, symbols: readonly ComplexityTarget[]): Map<string, number> {
  const table = TABLES[grammar];
  const out = new Map<string, number>();
  if (!table) return out;
  const fns = symbols.filter((s) => s.kind === 'function' || s.kind === 'method');
  for (const s of fns) out.set(s.qualifiedName, 1);
  if (!fns.length) return out;

  // Smallest function-like symbol containing a line; computed lazily per line.
  const owner = new Map<number, string | null>();
  const ownerOf = (line: number) => {
    let o = owner.get(line);
    if (o === undefined) {
      let best: ComplexityTarget | null = null;
      for (const s of fns) if (s.startLine <= line && line <= s.endLine && (!best || s.endLine - s.startLine < best.endLine - best.startLine)) best = s;
      o = best?.qualifiedName ?? null;
      owner.set(line, o);
    }
    return o;
  };

  const stack: Node[] = [root];
  while (stack.length) {
    const n = stack.pop()!;
    let counts = table.nodes.has(n.type);
    if (!counts && table.binary && n.type === table.binary.type) {
      const op = n.childForFieldName('operator')?.text ?? n.child(1)?.text;
      counts = !!op && table.binary.operators.has(op);
    }
    if (counts) {
      const q = ownerOf(n.startPosition.row + 1);
      if (q) out.set(q, (out.get(q) ?? 1) + 1);
    }
    for (let i = n.childCount - 1; i >= 0; i--) { const c = n.child(i); if (c) stack.push(c); }
  }
  return out;
}
