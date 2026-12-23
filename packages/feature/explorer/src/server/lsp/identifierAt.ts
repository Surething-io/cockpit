/**
 * Name of the identifier at a source position, from syntax alone.
 *
 * Lets the hover card offer its actions (find references / search / explain)
 * without a language server: those need a name and a position, not types.
 * Keywords, strings, comments and punctuation answer null.
 */
import { grammarForPath } from '../../common/syntax/languageMap';
import { getServerParser } from '../codeMap/projectGraph/serverTreeSitter';

/** Covers `identifier`, `property_identifier`, `type_identifier`,
 *  `shorthand_property_identifier(_pattern)`, … across the grammars. */
const IDENTIFIER_NODE = /(^|_)identifier(_pattern)?$/;

/** `line` and `column` are 1-based, as on the LSP routes. */
export async function identifierAt(
  filePath: string,
  content: string,
  line: number,
  column: number,
): Promise<string | null> {
  const grammar = grammarForPath(filePath);
  if (!grammar) return null;
  const parser = await getServerParser(grammar);
  const tree = parser.parse(content);
  if (!tree) return null;
  try {
    const node = tree.rootNode.descendantForPosition({ row: line - 1, column: column - 1 });
    return node && IDENTIFIER_NODE.test(node.type) ? node.text : null;
  } finally {
    tree.delete();
  }
}
