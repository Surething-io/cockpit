import { visit, SKIP } from 'unist-util-visit';

type MdNode = {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
};

// In prose only a rooted path (`/x`, `~/x`, `C:\x`) counts, standing on its own: not the
// tail of a URL, a relative path, or an scp-style `host:/x`. CJK text may touch it on
// either side. A path with spaces is only recognised inside a code span.
const PATH_CHAR = String.raw`[^\s"'\`<>|*?{}()（）“”‘’「」『』《》【】，。；：、！？]`;
const HTML_END = String.raw`\.html?(?![\w\-/\\]|\.\w)`;
// The page's own anchor. ASCII only, so CJK prose touching it is not swallowed.
const HASH_IN_TEXT = String.raw`#[\w\-.~%!$&+,;=:@/]*[\w\-%=/]`;
const PATH_IN_TEXT = new RegExp(
  String.raw`(?<![\w./~\\\-<>{})\]*$@%+#=&?])(?<!\w:)((?:\/(?!\/)|~\/|[A-Za-z]:[\\/])${PATH_CHAR}*?${HTML_END})(${HASH_IN_TEXT})?`,
  'gi',
);

const PATTERN_CHAR = /["'`<>|*?{}$\n]/;
const ROOTED = /^(?:\/(?!\/)|~\/|[A-Za-z]:[\\/])/;

/** The link target for an `.html` path that is the whole of a code span, or null. */
export function htmlPathHref(code: string): string | null {
  // `#` may also be part of a file name; it starts an anchor only after `.html`.
  const [, path, hash = ''] = /^(.*?[^/\\]\.html?)(#\S*)?$/i.exec(code.trim()) ?? [];
  if (!path || PATTERN_CHAR.test(path)) return null;
  if (!ROOTED.test(path)) {
    // Relative: needs a directory, since a bare `index.html` is usually just a name.
    return /^[^\s:#%/\\]+\/[^\s:#%\\]+$/.test(path) ? path + hash : null;
  }
  // `/skill docs/a.html` and `/bin/x /a.html` are commands, not paths with a space.
  if (/^\/[^/]*\s/.test(path) || /\s[/~-]/.test(path)) return null;
  return rootedHref(path) + hash;
}

function rootedHref(path: string): string {
  const encoded = path.replace(/\\/g, '/').split('/').map(encodeURIComponent).join('/');
  if (path.startsWith('~')) return encoded;
  // `file:` keeps an encoded `#` or `%` in the name (fileUrlToPath).
  return path.startsWith('/') ? `file://${encoded}` : `file:///${encoded.replace('%3A', ':')}`;
}

/**
 * Remark plugin: link local `.html` paths written as plain text or as a code span, so the
 * host's onLinkClick can preview them. Opt-in (`linkHtmlPaths`), because without such a
 * host the browser has nowhere to take a `file:` link. Fenced blocks stay verbatim.
 */
export function remarkHtmlPaths() {
  return (tree: MdNode) => {
    visit(tree, (node: MdNode, index, parent: MdNode | undefined) => {
      if (node.type === 'link' || node.type === 'linkReference') return SKIP;
      if (!parent?.children || index === undefined || !node.value) return;

      if (node.type === 'inlineCode') {
        const url = htmlPathHref(node.value);
        if (!url) return;
        parent.children[index] = { type: 'link', url, children: [node] };
        return [SKIP, index + 1];
      }

      if (node.type !== 'text') return;
      const parts: MdNode[] = [];
      let end = 0;
      for (const match of node.value.matchAll(PATH_IN_TEXT)) {
        if (match.index > end) parts.push({ type: 'text', value: node.value.slice(end, match.index) });
        parts.push({ type: 'link', url: rootedHref(match[1]) + (match[2] ?? ''), children: [{ type: 'text', value: match[0] }] });
        end = match.index + match[0].length;
      }
      if (!parts.length) return;
      if (end < node.value.length) parts.push({ type: 'text', value: node.value.slice(end) });
      parent.children.splice(index, 1, ...parts);
      return [SKIP, index + parts.length];
    });
  };
}
