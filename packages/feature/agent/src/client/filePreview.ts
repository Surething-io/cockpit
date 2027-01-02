import { isMarkdownFile, isHtmlFile, isImageFile, isCsvFile, isExcalidrawFile, resolveRelativePath } from '@cockpit/feature-explorer';
import { relativeToRoot } from '@cockpit/shared-utils/pathWithin';
import { isHomeRelativePath } from '@cockpit/shared-utils/homePath';
import { fileUrlToPath, urlSuffix } from '@cockpit/shared-utils/fileUrl';
import type { ToolCallInfo } from './types';

export interface FilePreviewRequest {
  path: string;
  /** `reply`: an HTML page named in the reply itself. `link`: any other link, including one inside a previewed document. */
  source: 'reply' | 'link' | 'tool';
  /** Anchor an HTML preview opens at, with its `#`. */
  hash?: string;
  /** The Read this row stands for, so a deleted image can be restored as that call saw it. */
  toolCallId?: string;
}

/**
 * The files a message's Read/Edit/Write calls worked on, each once, with its last successful
 * Read: the version the message ended on. A call that is still running or that failed names a
 * file that may not exist, so it lists nothing.
 */
export function toolFiles(toolCalls: ToolCallInfo[] = []): Array<{ path: string; readCallId?: string }> {
  const files = new Map<string, string | undefined>();
  for (const call of toolCalls) {
    if (call.name !== 'Read' && call.name !== 'Edit' && call.name !== 'Write') continue;
    const path = (call.input as { file_path?: string }).file_path;
    if (!path || call.isLoading || call.isError) continue;
    files.set(path, call.name === 'Read' ? call.id : files.get(path));
  }
  return Array.from(files, ([path, readCallId]) => ({ path, readCallId }));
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

/** Previewing HTML runs it, so only a file the reply or its tool calls name does; a link inside a document shows source. */
export function getFilePreviewKind({ path, source }: FilePreviewRequest): 'image' | 'html' | 'csv' | 'excalidraw' | 'markdown' | 'text' {
  if (isImageFile(path)) return 'image';
  if (isHtmlFile(path) && source !== 'link') return 'html';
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

/**
 * The file an HTML link in a reply previews, when the link alone settles it: `~/…` (the
 * server expands it), a relative path, or an absolute one inside cwd. Null for anything
 * else: not HTML, a line reference (that asks for the source), or an absolute path
 * outside cwd, which the click handler has to stat first.
 */
export function resolveHtmlLinkPath(href: string, cwd?: string): string | null {
  const target = parseLocalFileLink(href, cwd);
  if (!target || target.abs || target.lineNumber || !isHtmlFile(target.rel)) return null;
  if (/^(?:file:|[/\\]|[a-z]:)/i.test(href)) return resolveToolFilePreviewPath(target.rel, cwd);
  // Not `rel`: that is clamped to the project, and `../other/x.html` is a real sibling.
  let path = href;
  try { path = decodeURIComponent(href); } catch { /* keep raw */ }
  path = path.replace(/[?#][^]*$/, '').trim();
  return isHomeRelativePath(path) ? path : resolveToolFilePreviewPath(path, cwd);
}

/** The anchor of a link as written, with its `#` ('' when it has none). */
export function linkHash(href: string): string {
  const { hash } = urlSuffix(href);
  return hash ? `#${hash}` : '';
}
