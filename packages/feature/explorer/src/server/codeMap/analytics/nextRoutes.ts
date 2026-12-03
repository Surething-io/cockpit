/**
 * Next.js App Router entry points, from index facts only.
 *
 * Every `route.ts` under an `app/` directory serves one URL; each HTTP method
 * it exports is an entry. Which definition a method name refers to is the
 * index's export resolution — the same one call resolution uses — so inline
 * handlers, `export { GET } from`, renames and `export *` barrel chains all
 * resolve alike, with cycles and ambiguous wildcards handled there. Nothing is
 * read from source text.
 *
 * A method may be a function or a value built by a call such as
 * `export const GET = makeRoute(…)` or a destructuring
 * `export const { GET, PUT } = makeRoutes(…)`: either way the entry is that
 * declaration, and the call graph reaches whatever handler body it builds —
 * no guessing which call is "the factory".
 */
import type { CodeIndex, IndexedSymbol } from '../projectGraph/indexModel';
import { getHandler } from '../handlers';
import type { GrammarId } from '../../../common/syntax/languageMap';

export const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;

// Prefer the conventional `src/app/` root; otherwise the first `app/` directory.
const ROUTE_FILE_RES = [/(?:^|\/)src\/app\/(?:(.*)\/)?route\.[cm]?[jt]sx?$/, /^(?:.*?\/)?app\/(?:(.*)\/)?route\.[cm]?[jt]sx?$/];
const HANDLER_KINDS = new Set<IndexedSymbol['kind']>(['function', 'method', 'const']);

/** URL path a Next.js App Router `route.ts` serves, or null for any other file.
 *  Route groups `(name)` and parallel slots `@name` do not appear in the URL. */
export function nextRouteUrl(filePath: string): string | null {
  for (const re of ROUTE_FILE_RES) {
    const m = filePath.match(re);
    if (m) return '/' + (m[1] ?? '').split('/').filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith('@')).join('/');
  }
  return null;
}

export interface RouteEntry {
  method: string;
  url: string;
  /** `file#qualifiedName` of the definition the exported method resolves to. */
  fn: string;
}

/** Every route entry in the project, sorted by URL, method and definition.
 *  `excluded` is the request's test policy: a route file, or a definition in a
 *  file, it leaves out is not an entry. */
export function nextRouteEntries(index: CodeIndex, excluded: (filePath: string) => boolean = () => false): RouteEntry[] {
  const out: RouteEntry[] = [];
  for (const [filePath, file] of index.files) {
    const url = nextRouteUrl(filePath);
    // Route files are JS/TS by name, so their handler resolves exports as JS does.
    if (url === null || excluded(filePath)) continue;
    const handler = getHandler(file.language as GrammarId);
    for (const method of HTTP_METHODS) {
      const def = handler.exportedDefinition(file, method, index.files);
      // A type or interface named GET is not a handler.
      if (!def || !HANDLER_KINDS.has(def.kind) || excluded(def.filePath)) continue;
      out.push({ method, url, fn: `${def.filePath}#${def.qualifiedName}` });
    }
  }
  return out.sort((a, b) => a.url.localeCompare(b.url) || a.method.localeCompare(b.method) || a.fn.localeCompare(b.fn));
}
