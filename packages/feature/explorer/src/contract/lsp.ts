/**
 * Wire contract for /api/lsp/* — the shapes both the route handlers and the
 * browser clients read. TYPES ONLY (see contract/files.ts for why this exists).
 */

/** Code location */
export interface Location {
  /** Absolute, as this system writes paths — the form of the project's cwd. Servers answer in
   *  others (tsserver: `C:/x`; LSP: file URLs), which its adapter converts. */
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

/** Answer of /api/lsp/hover */
export interface HoverResponse {
  hover: HoverInfo | null;
  /** Set only while no language server is ready for the project: the bare
   *  identifier under the pointer, so the card can still offer its actions. */
  symbol?: string | null;
}
