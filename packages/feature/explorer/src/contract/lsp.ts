/**
 * Wire contract for /api/lsp/* — the shapes both the route handlers and the
 * browser clients read. TYPES ONLY (see contract/files.ts for why this exists).
 */

/** Code location */
export interface Location {
  file: string;
  line: number;      // 1-based
  column: number;    // 1-based
  lineText?: string; // source text of the line, for frontend display
}

/** Hover type information */
export interface HoverInfo {
  displayString: string;   // type signature
  documentation?: string;  // JSDoc / docstring
  kind?: string;           // function / variable / class ...
}
