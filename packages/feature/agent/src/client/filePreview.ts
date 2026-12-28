import { isMarkdownFile, isHtmlFile, isImageFile, isCsvFile, isExcalidrawFile, resolveRelativePath } from '@cockpit/feature-explorer';
import { relativeToRoot } from '@cockpit/shared-utils/pathWithin';
import { fileUrlToPath, urlSuffix } from '@cockpit/shared-utils/fileUrl';

export interface FilePreviewRequest {
  path: string;
  source: 'link' | 'tool';
}

/** Tool arguments are filesystem paths, not links: keep literal %, # and ? intact. */
export function resolveToolFilePreviewPath(path: string, cwd?: string): string | null {
  if (!path || path.includes('\0')) return null;
  const isAbsolute = (value: string) => value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\');
  if (isAbsolute(path)) return path;
  // Never guess from the active project or the server's process directory.
  if (!cwd || !isAbsolute(cwd)) return null;
  return `${cwd.replace(/[/\\]+$/, '')}/${path}`;
}

/** Only an explicit tool-file gesture may launch executable HTML. */
export function getFilePreviewKind({ path, source }: FilePreviewRequest): 'image' | 'html' | 'csv' | 'excalidraw' | 'markdown' | 'text' {
  if (isImageFile(path)) return 'image';
  if (isHtmlFile(path) && source === 'tool') return 'html';
  if (isCsvFile(path)) return 'csv';
  if (isExcalidrawFile(path)) return 'excalidraw';
  if (isMarkdownFile(path)) return 'markdown';
  return 'text';
}

/**
 * Canonical spelling of an absolute path, for prefix-comparing it against cwd.
 * Drops a trailing slash and macOS's `/private` prefix — `/tmp/x` and
 * `/private/tmp/x` are the same file, and a bare string compare would call one
 * of them "outside the project".
 */
function normalizeAbsPath(p: string): string {
  const trimmed = p.replace(/[/\\]+$/, '');
  return trimmed.startsWith('/private/') ? trimmed.slice('/private'.length) : trimmed;
}

/**
 * A local file link parsed out of an AI reply.
 *
 * `rel` is always the cwd-relative candidate (the Explorer tree's contract).
 * `abs` is non-null only when the href was absolute *and* not under cwd — the
 * one case the string alone can't settle, because `/docs/x.md` is equally
 * plausible as a repo-root-relative link or as another project's real path.
 * The click handler resolves that with a single stat rather than guessing.
 */
interface LocalFileLink {
  rel: string;
  abs: string | null;
  lineNumber?: number;
}

export function parseLocalFileLink(href: string, cwd?: string): LocalFileLink | null {
  if (!href || href.startsWith('#') || href.startsWith('//')) return null;
  if (/^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith('file:')) return null;

  // A `file:` URL is converted in one place (fileUrlToPath); other hrefs are decoded whole.
  let pathPart: string;
  let hash: string;
  let query: string;
  if (/^file:/i.test(href)) {
    const path = fileUrlToPath(href);
    if (!path) return null;
    pathPart = path;
    ({ hash, query } = urlSuffix(href));
  } else {
    let decoded = href;
    try { decoded = decodeURIComponent(href); } catch { /* keep raw */ }
    ({ hash, query } = urlSuffix(decoded));
    pathPart = decoded.replace(/[?#][^]*$/, '');
  }

  let lineNumber: number | undefined;
  const hashLine = hash.match(/^L?(\d+)(?:-L?\d+)?$/i)?.[1];
  const queryLine = query.match(/(?:^|[&;])(?:line|L)=(\d+)(?:$|[&;])/i)?.[1];
  const suffixLineMatch = pathPart.match(/:(\d+)(?::\d+)?$/);
  const lineText = hashLine || queryLine || suffixLineMatch?.[1];
  if (lineText) {
    lineNumber = Number(lineText);
    if (suffixLineMatch) pathPart = pathPart.slice(0, -suffixLineMatch[0].length);
  }

  pathPart = pathPart.trim();
  if (!pathPart) return null;

  const line = lineNumber && lineNumber > 0 ? { lineNumber } : {};
  const root = cwd ? normalizeAbsPath(cwd) : '';

  // POSIX, Windows drive (`C:\x`, `C:/x`) or UNC (`\\host\share`) absolute paths.
  if (pathPart.startsWith('/') || /^[A-Za-z]:[\\/]/.test(pathPart) || pathPart.startsWith('\\\\')) {
    const abs = normalizeAbsPath(pathPart);
    const inside = root ? relativeToRoot(root, abs) : null;
    if (inside === '') return null; // the project dir itself, not a file
    if (inside) {
      // Plainly inside the project — the Explorer tree can show it.
      return { rel: resolveRelativePath('', inside.replace(/\\/g, '/')), abs: null, ...line };
    }
    // Outside cwd (or no cwd at all): ambiguous, keep BOTH readings.
    return { rel: resolveRelativePath('', abs), abs, ...line };
  }

  return { rel: resolveRelativePath('', pathPart), abs: null, ...line };
}
