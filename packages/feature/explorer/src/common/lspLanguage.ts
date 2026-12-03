/**
 * Which language server serves a file — decided the same way by the browser
 * (whether to offer go-to-definition at all) and by the /api/lsp routes.
 * Runs on both sides: no Node, no server imports (src/common/ rule).
 */

/** Languages with LSP support */
export type SupportedLanguage = 'typescript' | 'python';

/** Get the language type for a file based on its extension */
export function getLanguageForFile(filePath: string): SupportedLanguage | null {
  const ext = filePath.split('.').pop()?.toLowerCase();
  if (!ext) return null;

  if (['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs'].includes(ext)) return 'typescript';
  if (['py', 'pyi'].includes(ext)) return 'python';
  return null;
}
