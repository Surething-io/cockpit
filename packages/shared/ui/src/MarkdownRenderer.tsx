'use client';

import ReactMarkdown from 'react-markdown';
import { markdownUrlTransform as urlTransform } from './markdownUrlTransform';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { remarkAlert } from 'remark-github-blockquote-alert';
import rehypeRaw from 'rehype-raw';
import 'remark-github-blockquote-alert/alert.css';
import { oneDark, oneLight } from 'react-syntax-highlighter/dist/esm/styles/prism';
import { memo, useEffect, useMemo, useRef, useState, ComponentPropsWithoutRef, RefObject } from 'react';
import type { Pluggable, PluggableList } from 'unified';
import type { SyntaxHighlighterProps } from 'react-syntax-highlighter';
import type { ExtraProps } from 'react-markdown';
// Deep subpath, NOT the '@cockpit/shared-utils' barrel: the barrel re-exports
// paths.ts (node fs/os/path), and this module is bundled into the browser-only
// /html-lib/markdown.js, where esbuild resolves every import in the barrel
// regardless of tree-shaking and the build fails outright.
import { resolveLocalMediaUrl } from '@cockpit/shared-utils/htmlBashSdk';
import { parseSessionLink, reachableHref } from '@cockpit/shared-utils/sessionLink';
import { useThemeSafe } from './ThemeProvider';
import { scrollToHeadingAnchor } from './markdownLinks';
import { remarkFrontmatterTable } from './markdownFrontmatter';
import { normalizeMathDelimiters, remarkMathGuard } from './markdownMath';
import { remarkCjk } from './markdownCjk';
import { remarkSessionLinks, SESSION_LINK_ATTR } from './markdownSessionLinks';
import { remarkHtmlPaths } from './markdownHtmlPaths';
import { tableCellWidth } from './markdownTable';
import { SessionLinkChip } from './SessionLinkChip';
import { createLazyModule, useLazyModule } from './lazyModule';

// The two heaviest renderer dependencies load on first need, not with the page
// (see lazyModule.ts): the all-languages Prism build on the first code block,
// KaTeX on the first message containing a `$`. Until then code blocks render as
// plain monospace text in the same box and math stays as its source text.
// The slot holds a render function rather than the component itself, so the
// element type JSX sees is always the module-level Prism, never a value read
// from a hook during render.
type RenderHighlight = (props: SyntaxHighlighterProps) => React.ReactElement;
const prismModule = createLazyModule<RenderHighlight>(() =>
  import('react-syntax-highlighter/dist/esm/prism').then(({ default: Prism }) => {
    const renderHighlight: RenderHighlight = (props) => <Prism {...props} />;
    return renderHighlight;
  }),
);
const katexModule = createLazyModule<Pluggable>(() => import('./markdownKatex').then((m) => m.default));

// Stable reference — avoid recreating on every render.
// `remarkMathGuard` runs after `remarkMath` and demotes its false positives
// (shell variables, prices) back to literal text — see markdownMath.ts.
// `remarkCjk` lets emphasis close next to CJK punctuation — see markdownCjk.ts.
// `remarkSessionLinks` turns bare `/project?…` session links into chips.
const REMARK_PLUGINS = [...remarkFrontmatterTable, remarkGfm, ...remarkCjk, remarkMath, remarkMathGuard, remarkAlert, remarkSessionLinks];
const REMARK_PLUGINS_NO_MATH = [...remarkFrontmatterTable, remarkGfm, ...remarkCjk, remarkAlert, remarkSessionLinks];
const REMARK_PLUGINS_HTML_PATHS = [...REMARK_PLUGINS, remarkHtmlPaths];
const REMARK_PLUGINS_NO_MATH_HTML_PATHS = [...REMARK_PLUGINS_NO_MATH, remarkHtmlPaths];
const REHYPE_PLUGINS_NO_MATH: PluggableList = [rehypeRaw];
let rehypePluginsWithMath: PluggableList | undefined;
function rehypePluginsFor(katex: Pluggable | undefined): PluggableList {
  if (!katex) return REHYPE_PLUGINS_NO_MATH;
  return (rehypePluginsWithMath ??= [rehypeRaw, katex]);
}

interface MarkdownRendererProps {
  content: string;
  isUser?: boolean;
  isStreaming?: boolean;
  enableMath?: boolean;
  /**
   * Dark-mode override for the code-highlight theme. When omitted, falls back
   * to the ThemeProvider context (main app). The standalone /html-lib bundle
   * has no provider and passes this explicitly.
   */
  isDark?: boolean;
  rehypePlugins?: PluggableList;
  /**
   * Optional link interceptor for non-anchor hrefs. Return true to signal the
   * click was consumed (navigation is prevented). When omitted (e.g. agent
   * chat / diff preview), links keep their default target="_blank" behavior.
   * Same-document `#anchor` links are always handled internally (smooth scroll).
   */
  onLinkClick?: (href: string) => boolean;
  /**
   * Turn local `.html` paths in the text into links (see markdownHtmlPaths.ts).
   * Only for a host whose onLinkClick opens them.
   */
  linkHtmlPaths?: boolean;
  /**
   * Absolute directory this document lives in — the base for resolving
   * document-relative image srcs to their `/apps/local` URL. Omit (agent chat
   * prose, pasted content) and relative srcs keep the browser's own resolution.
   *
   * Deliberately a plain string, NOT a resolver callback: it feeds the
   * `components` useMemo below, and an unmemoized callback prop there would tear
   * down and rebuild the entire markdown DOM on every parent render.
   */
  basePath?: string;
}

/**
 * Detect whether text is a Markdown table.
 * Characteristic: contains separator lines like |---|, |:--|, |--:|, etc.
 */
function isMarkdownTable(text: string): boolean {
  // Markdown table separator row: | --- | or |:---| or |---:| etc.
  return /^\|[\s:|-]+\|$/m.test(text);
}

/**
 * Detect whether text contains ASCII art.
 * Detection criteria:
 * 1. Unicode box-drawing characters (┌┐└┘│─ etc.)
 * 2. ASCII border patterns (+---+ etc.)
 * 3. Multi-line pipe patterns (at least 3 lines starting or ending with |, excluding Markdown tables)
 */
function hasAsciiArt(text: string): boolean {
  // Exclude Markdown tables
  if (isMarkdownTable(text)) {
    return false;
  }

  // Unicode box-drawing characters
  if (/[┌┐└┘│─├┤┬┴┼╔╗╚╝║═╭╮╯╰▲▼◀▶△▽◁▷]/.test(text)) {
    return true;
  }

  // ASCII border pattern: +---+ or +===+
  if (/\+[-=]{2,}\+/.test(text)) {
    return true;
  }

  // Multi-line pipe pattern: at least 3 lines starting or ending with |
  const lines = text.split('\n');
  const pipeLines = lines.filter(line => /^\s*\||\|\s*$/.test(line));
  if (pipeLines.length >= 3) {
    // Exclude table pattern: table rows have a consistent | count (same column count) with at least 2 columns (3 pipes)
    // e.g. | col1 | col2 | has 3 |, ASCII art like |  box  | only has 2
    const pipeCounts = pipeLines.map(line => (line.match(/\|/g) || []).length);
    const allSame = pipeCounts.every(c => c === pipeCounts[0]);
    if (allSame && pipeCounts[0] >= 3) {
      return false;
    }
    return true;
  }

  return false;
}

/**
 * Pre-process table rows: escape | characters inside backticks.
 * remark-gfm does not skip | inside code spans when splitting table columns,
 * causing `|` to be treated as a column separator — pre-process by escaping to \|.
 *
 * GFM table parse order: first split columns by | (\| is treated as escaped, not a separator),
 * then inline-parse each column's content (backtick → code span).
 * Replacing | inside code spans with \| makes the table-parse phase consume \,
 * leaving only | in the code span at inline-parse time, rendering correctly.
 *
 * IMPORTANT: only applied to content *outside* fenced code blocks. Fenced
 * blocks are meant to preserve user content verbatim — silently rewriting
 * a cell like `a|b` to `a\|b` inside a ```markdown``` example would corrupt
 * the user's intended literal source.
 */
function escapeTablePipes(content: string): string {
  // Mask fenced code blocks so the substitution below leaves their content untouched.
  const masks: string[] = [];
  const MASK = (s: string) => {
    masks.push(s);
    return ` MASK${masks.length - 1} `;
  };
  const masked = content
    .replace(/```[\s\S]*?```/g, (m) => MASK(m))
    .replace(/~~~[\s\S]*?~~~/g, (m) => MASK(m));

  const processed = masked.replace(/^(\|.+\|)$/gm, (line) => {
    // Skip separator rows (only -, :, |, spaces)
    if (/^\|[\s:|-]+\|$/.test(line)) return line;
    // Replace | inside backticks with \| (GFM table pipe escaping)
    return line.replace(/`([^`]*)`/g, (match, inner) => {
      if (!inner.includes('|')) return match;
      return '`' + inner.replace(/\|/g, '\\|') + '`';
    });
  });

  return processed.replace(/ MASK(\d+) /g, (_, idx) => masks[+idx]);
}

/**
 * Standard HTML tag whitelist (HTML5 + a few SVG).
 * LLMs frequently emit pseudo-XML tags like <name>, <thinking>, <file>, <command>
 * to structure their output. With rehype-raw enabled, these would reach React as
 * unknown DOM elements and trigger React 19's "unrecognized tag" warning.
 * We escape any unknown lowercase tag back to plain text so it renders literally.
 *
 * Excluded by design:
 *  - Custom Elements (containing a dash, e.g. <my-button>) — preserved as valid HTML5
 *  - Uppercase tags — JSX would treat them as components anyway
 *  - `code` / `pre`: LLMs commonly use these as placeholder text in prose, e.g.
 *    "命令行模式 (EQ <code> GO)" — meaning "type a code here". When the tag has
 *    no closing pair, the HTML5 parser swallows huge swaths of subsequent
 *    content into an implicit code/pre block, and our `code` renderer's
 *    `String(children)` on a React-element array yields `,[object Object],…`.
 *    Markdown has native backticks / fenced blocks for actual code, so dropping
 *    these from the whitelist costs nothing and prevents the corruption.
 */
const STANDARD_HTML_TAGS = new Set([
  "a","abbr","address","area","article","aside","audio","b","base","bdi","bdo","blockquote",
  "body","br","button","canvas","caption","cite","col","colgroup","data","datalist",
  "dd","del","details","dfn","dialog","div","dl","dt","em","embed","fieldset","figcaption",
  "figure","footer","form","h1","h2","h3","h4","h5","h6","head","header","hgroup","hr","html",
  "i","iframe","img","input","ins","kbd","label","legend","li","link","main","map","mark","meta",
  "meter","nav","noscript","object","ol","optgroup","option","output","p","param","picture",
  "progress","q","rp","rt","ruby","s","samp","script","section","select","slot","small",
  "source","span","strong","style","sub","summary","sup","svg","table","tbody","td","template",
  "textarea","tfoot","th","thead","time","title","tr","track","u","ul","var","video","wbr",
  // common SVG/MathML
  "circle","clippath","defs","ellipse","g","line","linearGradient","mask","path","pattern",
  "polygon","polyline","radialGradient","rect","stop","text","tspan","use",
])

function escapeUnknownHtmlTags(content: string): string {
  // Mask out fenced code blocks and inline backtick spans first, so user code
  // containing literal `<typeName>` etc. is not touched. After replacement we
  // restore the masked content verbatim.
  const masks: string[] = []
  const MASK = (s: string) => {
    masks.push(s)
    return `\u0000MASK${masks.length - 1}\u0000`
  }

  const masked = content
    // ``` fenced code blocks (greedy across lines)
    .replace(/```[\s\S]*?```/g, (m) => MASK(m))
    // ~~~ fenced code blocks
    .replace(/~~~[\s\S]*?~~~/g, (m) => MASK(m))
    // inline `code`
    .replace(/`[^`\n]+`/g, (m) => MASK(m))

  const escaped = masked.replace(
    // Trailing `\/?` allows self-closing `<projectid/>` (no space); `<projectid />`
    // is already covered by `(\s[^>]*)?`. Before this fix `<tag/>` slipped through
    // because `/` matches neither `\s` nor `>`.
    /<\/?([a-zA-Z][a-zA-Z0-9-]*)(\s[^>]*)?\/?>/g,
    (match, tag: string) => {
      const lower = tag.toLowerCase()
      if (STANDARD_HTML_TAGS.has(lower)) return match
      // Web components (kebab-case) are valid HTML5 — preserve
      if (lower.includes("-")) return match
      // Unknown bare tag — escape angle brackets so it renders as literal text
      return match.replace(/</g, "&lt;").replace(/>/g, "&gt;")
    }
  )

  // Restore masked code regions
  return escaped.replace(/\u0000MASK(\d+)\u0000/g, (_, idx) => masks[+idx])
}

/**
 * Pre-process content: wrap ASCII-art-containing content in a code block.
 * Simplified strategy: if ASCII art is detected, render the entire content as <pre>.
 */
function preprocessAsciiArt(content: string): string {
  if (!hasAsciiArt(content)) {
    return content;
  }

  // If content is already a code block, don't wrap again
  if (/^```[\s\S]*```$/m.test(content.trim())) {
    return content;
  }

  // Wrap the entire content in a code block
  return '```text\n' + content.trim() + '\n```';
}

/**
 * Hover-revealed copy button for fenced code blocks. Icons are inline SVG
 * (lucide's copy / check paths) rather than lucide-react: this module is also
 * bundled into the standalone /html-lib/markdown.js, which has no i18n and
 * should not pull in an icon library for two glyphs.
 *
 * Reveal uses the named group `group/code`, not a bare `group`: the chat
 * message bubble is itself a `group`, so a bare `group-hover` would light up
 * every code block in the message at once.
 */
function CopyCodeButton({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current);
  }, []);

  const handleClick = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true);
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <button
      type="button"
      onClick={handleClick}
      title={copied ? 'Copied' : 'Copy'}
      aria-label="Copy code"
      className="absolute top-2 right-2 p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-foreground/10 opacity-0 group-hover/code:opacity-100 focus-visible:opacity-100 touch:opacity-100 transition-opacity"
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {copied ? (
          <path d="M20 6 9 17l-5-5" />
        ) : (
          <>
            <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
            <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
          </>
        )}
      </svg>
    </button>
  );
}

// Extract Markdown component config to avoid redefining on each render
const HIGHLIGHT_CUSTOM_STYLE = { margin: 0, borderRadius: '0.375rem', fontSize: '0.92em', fontFamily: 'inherit' } as const;

/**
 * A fenced code block: Prism-highlighted once the highlighter chunk is loaded,
 * plain text in the same theme box before that. Both forms stamp
 * `data-source-start/end` on every line, which comment anchoring and
 * source-line scrolling read.
 */
function CodeBlockHighlighter({ code, language, isDark, codeStartLine }: { code: string; language: string; isDark: boolean; codeStartLine: number }) {
  const renderHighlight = useLazyModule(prismModule, true);
  const theme = isDark ? oneDark : oneLight;
  const codeClassName = `language-${language}`;

  if (!renderHighlight) {
    const lines = code.split('\n');
    return (
      <div className="md-figure" style={{ ...theme['pre[class*="language-"]'], ...HIGHLIGHT_CUSTOM_STYLE }}>
        <code className={codeClassName} style={{ ...theme['code[class*="language-"]'], fontFamily: 'inherit' }}>
          {lines.map((line, i) => (
            <span key={i} data-source-start={codeStartLine + i} data-source-end={codeStartLine + i} style={{ display: 'block' }}>
              {line}
              {i < lines.length - 1 ? '\n' : null}
            </span>
          ))}
        </code>
      </div>
    );
  }

  // lineNumber param in lineProps is always false when showLineNumbers=false (library bug),
  // use a closure counter to track line numbers manually
  let lineCounter = 0;
  return renderHighlight({
    style: theme,
    language,
    PreTag: 'div',
    className: 'md-figure',
    customStyle: HIGHLIGHT_CUSTOM_STYLE,
    codeTagProps: { className: codeClassName, style: { fontFamily: 'inherit' } },
    wrapLines: true,
    lineProps: () => {
      const sourceLine = codeStartLine + lineCounter;
      lineCounter++;
      return {
        'data-source-start': sourceLine,
        'data-source-end': sourceLine,
        style: { display: 'block' },
      } as React.HTMLProps<HTMLElement>;
    },
    children: code,
  });
}

function createMarkdownComponents(
  isDark: boolean,
  onLinkClick: ((href: string) => boolean) | undefined,
  wrapperRef: RefObject<HTMLDivElement | null>,
  basePath: string | undefined,
) {
  return {
    // Code block — node comes from react-markdown passNode, destructure to avoid passing to DOM
    code({ className, children, node: _node, ...props }: ComponentPropsWithoutRef<'code'> & ExtraProps & { className?: string }) {
      const match = /language-(\w+)/.exec(className || '');

      // Defensive: when malformed HTML (e.g. an unclosed `<code>` from LLM-emitted
      // prose) reaches us, `children` may be an array of React elements rather
      // than a string. `String(children)` would then call Array.toString(), which
      // joins React elements with commas → `,[object Object],[object Object],…`.
      // In that case, just render children as-is inside a plain inline <code>
      // and skip the syntax-highlighting path entirely.
      const isPureText =
        typeof children === 'string' ||
        typeof children === 'number' ||
        (Array.isArray(children) && children.every((c) => typeof c === 'string' || typeof c === 'number'));

      if (!isPureText) {
        return (
          <code className="px-1.5 py-0.5 mx-0.5 rounded bg-accent font-mono" {...props}>
            {children}
          </code>
        );
      }

      const codeString = String(children);
      const isInline = !match && !className && !codeString.includes('\n');

      if (isInline) {
        return (
          <code className="px-1.5 py-0.5 mx-0.5 rounded bg-accent font-mono" {...props}>
            {children}
          </code>
        );
      }

      const code = codeString.replace(/\n$/, '');
      const language = match?.[1] || 'text';

      // Get line range of <pre> from data-source-start injected by rehypeSourceLines onto <code>
      // (node.position on <code> itself is inconsistent with <pre> and unreliable)
      // The ``` fences each occupy one line, so actual code starts at start+1
      const preSourceStart = Number((props as Record<string, unknown>)['data-source-start']) || 0;
      const codeStartLine = preSourceStart ? preSourceStart + 1 : 0;

      // The margin lives on the wrapper so the copy button's `top` is measured
      // from the block's visible edge, not from above its top margin.
      // Inherit the app's mono font on both highlighter layers: Prism themes
      // otherwise replace the CJK/Latin 2:1 font used by file previews.
      return (
        <div className="group/code relative font-mono" style={{ margin: '1.35em 0' }}>
          <CodeBlockHighlighter code={code} language={language} isDark={isDark} codeStartLine={codeStartLine} />
          <CopyCodeButton code={code} />
        </div>
      );
    },
    // All custom components below destructure node (react-markdown passNode) and spread ...rest
    // so that data-source-start/end attributes injected by rehypeSourceLines are forwarded to the DOM
    p: ({ children, node: _node, ...rest }: ComponentPropsWithoutRef<'p'> & ExtraProps) => <p {...rest}>{children}</p>,
    h1: ({ children, node: _node, ...rest }: ComponentPropsWithoutRef<'h1'> & ExtraProps) => <h1 {...rest}>{children}</h1>,
    h2: ({ children, node: _node, ...rest }: ComponentPropsWithoutRef<'h2'> & ExtraProps) => <h2 {...rest}>{children}</h2>,
    h3: ({ children, node: _node, ...rest }: ComponentPropsWithoutRef<'h3'> & ExtraProps) => <h3 {...rest}>{children}</h3>,
    ul: ({ children, node: _node, ...rest }: ComponentPropsWithoutRef<'ul'> & ExtraProps) => <ul className="list-disc" {...rest}>{children}</ul>,
    ol: ({ children, node: _node, ...rest }: ComponentPropsWithoutRef<'ol'> & ExtraProps) => <ol className="list-decimal" {...rest}>{children}</ol>,
    li: ({ children, node: _node, ...rest }: ComponentPropsWithoutRef<'li'> & ExtraProps) => <li {...rest}>{children}</li>,
    blockquote: ({ children, node: _node, ...rest }: ComponentPropsWithoutRef<'blockquote'> & ExtraProps) => (
      <blockquote className="border-l-2 border-border pl-4 text-muted-foreground" {...rest}>{children}</blockquote>
    ),
    a: ({ href: written, children, node: _node, ...rest }: ComponentPropsWithoutRef<'a'> & ExtraProps) => {
      const href = written && (typeof window === 'undefined' ? written
        : reachableHref(written, window.location.origin, (window as { __COCKPIT_PORT__?: string | null }).__COCKPIT_PORT__));
      const sessionTarget = href && SESSION_LINK_ATTR in rest ? parseSessionLink(href) : null;
      if (sessionTarget) {
        return (
          <SessionLinkChip
            href={href!}
            target={sessionTarget}
            newTab
            onClick={(e) => {
              if (onLinkClick?.(href!)) e.preventDefault();
            }}
          />
        );
      }
      return (
        <a
          className="text-brand hover:underline"
          {...rest}
          href={href}
          // After `rest`: raw HTML may ask for target="_top", which would replace the workspace.
          target="_blank"
          rel="noopener noreferrer"
          onClick={(e) => {
            // A dropped (unsafe) URL leaves an empty href, which would reload the page.
            if (!href) { e.preventDefault(); return; }
            // Same-document anchor → smooth-scroll within this renderer.
            if (href.startsWith('#')) {
              if (scrollToHeadingAnchor(wrapperRef.current, href.slice(1))) {
                e.preventDefault();
              }
              return;
            }
            // Delegate other hrefs to the host (explorer opens local .md in-place);
            // if consumed, prevent the default browser navigation.
            if (onLinkClick?.(href)) {
              e.preventDefault();
            }
          }}
        >{children}</a>
      );
    },
    // Raw HTML that would move or redirect the window it is shown in (markdownNavigation.test.tsx).
    area: ({ node: _node, ...rest }: ComponentPropsWithoutRef<'area'> & ExtraProps) => <area {...rest} target="_blank" rel="noopener noreferrer" />,
    form: ({ children }: ComponentPropsWithoutRef<'form'> & ExtraProps) => <div>{children}</div>,
    meta: () => null,
    base: () => null,
    table: ({ children, node: _node, ...rest }: ComponentPropsWithoutRef<'table'> & ExtraProps) => (
      <div className="md-figure overflow-x-auto" {...rest}><table className="min-w-full border border-border">{children}</table></div>
    ),
    thead: ({ children, node: _node, ...rest }: ComponentPropsWithoutRef<'thead'> & ExtraProps) => <thead className="bg-accent" {...rest}>{children}</thead>,
    th: ({ children, node, ...rest }: ComponentPropsWithoutRef<'th'> & ExtraProps) => (
      <th className={`px-4 py-2 text-left font-semibold border-b border-border ${tableCellWidth(node?.children)}`} {...rest}>{children}</th>
    ),
    td: ({ children, node, ...rest }: ComponentPropsWithoutRef<'td'> & ExtraProps) => (
      <td className={`px-4 py-2 border-b border-border ${tableCellWidth(node?.children)}`} {...rest}>{children}</td>
    ),
    hr: ({ node: _node, ...rest }: ComponentPropsWithoutRef<'hr'> & ExtraProps) => <hr className="border-border" {...rest} />,
    img: ({ src, alt, node: _node, height, width, style, ...props }: ComponentPropsWithoutRef<'img'> & ExtraProps) => {
      // Document-relative src (`![](img/a.png)`): resolve against the file's own
      // directory. Markdown is rendered detached from its address, so without a
      // base the browser resolves against the APP's page URL and 404s. Done here
      // rather than by rewriting the source: this sees the parsed src, so
      // reference-style images and raw <img> are covered alike, and image syntax
      // quoted inside a fenced code block is left verbatim.
      const resolvedSrc = basePath && typeof src === 'string' ? resolveLocalMediaUrl(src, basePath) : src;
      // HTML <img> with explicit dimensions (e.g. <img height="28">): preserve original size, display inline
      // height/width must be converted to inline style, otherwise overridden by Tailwind preflight's img { height: auto }
      const hasExplicitSize = height || width || style;
      if (!hasExplicitSize) {
        return <img src={resolvedSrc} alt={alt || ''} className="max-w-full h-auto rounded-lg my-3" {...props} />;
      }
      const px = (v: string | number | undefined) => v ? (/^\d+$/.test(String(v)) ? `${v}px` : String(v)) : undefined;
      const mergedStyle = { ...style, height: px(height) ?? style?.height, width: px(width) ?? style?.width };
      return <img src={resolvedSrc} alt={alt || ''} style={mergedStyle} className="inline-block align-middle" {...props} />;
    },
    strong: ({ children, node: _node, ...rest }: ComponentPropsWithoutRef<'strong'> & ExtraProps) => <strong className="font-bold" {...rest}>{children}</strong>,
    em: ({ children, node: _node, ...rest }: ComponentPropsWithoutRef<'em'> & ExtraProps) => <em className="italic" {...rest}>{children}</em>,
    del: ({ children, node: _node, ...rest }: ComponentPropsWithoutRef<'del'> & ExtraProps) => <del className="line-through" {...rest}>{children}</del>,
  };
}

export const MarkdownRenderer = memo(function MarkdownRenderer({ content, isUser = false, isStreaming = false, enableMath = true, isDark: isDarkProp, rehypePlugins, onLinkClick, linkHtmlPaths = false, basePath }: MarkdownRendererProps) {
  // Use global Theme Context to avoid each component creating its own MutationObserver.
  // Context is nullable: the standalone /html-lib bundle renders without a
  // ThemeProvider and passes isDark as a prop instead.
  const themeCtx = useThemeSafe();
  const isDark = isDarkProp ?? themeCtx?.resolvedTheme === 'dark';

  // Scopes same-document anchor lookups to this renderer's own DOM subtree.
  const wrapperRef = useRef<HTMLDivElement>(null);

  // Memoize components to keep stable references — prevents ReactMarkdown from
  // tearing down and recreating the entire DOM tree on parent re-renders
  const components = useMemo(
    () => createMarkdownComponents(isDark, onLinkClick, wrapperRef, basePath),
    [isDark, onLinkClick, basePath],
  );

  // Math needs KaTeX, which loads the first time some content could hold a
  // formula: a `$`, or a `\(` / `\[` that normalizeMathDelimiters turns into one.
  // Until it arrives the whole math pipeline stays off, so formulas show as
  // their source text rather than as half-parsed math nodes.
  const mayHaveMath = enableMath && !isUser && (content.includes('$') || content.includes('\\(') || content.includes('\\['));
  const katex = useLazyModule(katexModule, mayHaveMath);
  const mathReady = enableMath && katex !== undefined;
  const remarkPlugins = linkHtmlPaths
    ? (mathReady ? REMARK_PLUGINS_HTML_PATHS : REMARK_PLUGINS_NO_MATH_HTML_PATHS)
    : (mathReady ? REMARK_PLUGINS : REMARK_PLUGINS_NO_MATH);
  const rehypePluginsBase = rehypePluginsFor(mathReady ? katex : undefined);

  // After streaming or for historical messages, detect and pre-process ASCII art
  const processedContent = useMemo(() => {
    // Skip for user messages or while streaming
    if (isUser || isStreaming) {
      return escapeUnknownHtmlTags(content);
    }
    const processed = escapeUnknownHtmlTags(
      escapeTablePipes(preprocessAsciiArt(content))
    );
    return enableMath ? normalizeMathDelimiters(processed) : processed;
  }, [content, isUser, isStreaming, enableMath]);

  // Merge rehype plugins: base plugins + caller-supplied plugins
  const mergedRehypePlugins = useMemo(() => {
    if (!rehypePlugins?.length) return rehypePluginsBase;
    return [...rehypePluginsBase, ...rehypePlugins];
  }, [rehypePlugins, rehypePluginsBase]);

  // Use simplified style for user messages
  if (isUser) {
    return <div className="reading-measure whitespace-pre-wrap break-words">{content}</div>;
  }

  // While streaming: render completed lines as Markdown, last line as plain text (avoid frequent re-parsing)
  if (isStreaming) {
    const lastNewlineIndex = content.lastIndexOf('\n');

    // No newline — render everything as plain text
    if (lastNewlineIndex === -1) {
      return <div className="reading-measure whitespace-pre-wrap break-words">{content}</div>;
    }

    // Split into completed lines and current line
    const completedLines = content.slice(0, lastNewlineIndex + 1);
    const currentLine = content.slice(lastNewlineIndex + 1);

    return (
      <div className="markdown-body" ref={wrapperRef}>
        {/* Render completed lines as Markdown */}
        <ReactMarkdown
          remarkPlugins={remarkPlugins}
          rehypePlugins={rehypePluginsBase}
          components={components}
          urlTransform={urlTransform}
        >
          {enableMath
            ? normalizeMathDelimiters(escapeUnknownHtmlTags(escapeTablePipes(completedLines)))
            : escapeUnknownHtmlTags(escapeTablePipes(completedLines))}
        </ReactMarkdown>
        {/* Current line being typed — plain text */}
        {currentLine && (
          <span className="md-tail whitespace-pre-wrap">{currentLine}</span>
        )}
      </div>
    );
  }

  return (
    <div className="markdown-body" ref={wrapperRef}>
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={mergedRehypePlugins}
        components={components}
        urlTransform={urlTransform}
      >
        {processedContent}
      </ReactMarkdown>
    </div>
  );
});
