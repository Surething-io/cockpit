import React from 'react';
import i18n from '@cockpit/shared-i18n';
import { pathBaseName } from '@cockpit/shared-utils/pathBaseName';

// ============================================
// JSON utility functions
// ============================================

export function isValidJson(content: string): boolean {
  try {
    JSON.parse(content);
    return true;
  } catch {
    return false;
  }
}

export function formatAsJson(content: string): string {
  try {
    const parsed = JSON.parse(content);
    return JSON.stringify(parsed, null, 2);
  } catch {
    return content;
  }
}

// ============================================
// Human-readable formatting
// ============================================

/** Token color set for the human-readable JSON renderer. */
export interface JsonColors {
  key: string;   // property key
  str: string;   // string value
  num: string;   // number
  bool: string;  // boolean / null
  punct: string; // punctuation
  fold: string;  // fold toggle hint
}

/**
 * Theme-aware palette — Radix `*-11` accent tokens (accessible text on the app
 * background) that flip automatically between light and dark via CSS variables.
 *
 * This is the DEFAULT, and the only palette. It replaced a hardcoded
 * github-dark set whose doc comment claimed every consumer "renders on a fixed
 * dark surface" — which was false: PreviewModal renders this JSON straight onto
 * a `text-foreground` white pane, where the dark palette's `#79c0ff` keys came
 * out at roughly 1.8:1. Three other call sites only looked right because they
 * were wrapped in a hardcoded `bg-[#0d1117]` box, which is itself gone now.
 *
 * If a genuinely fixed-dark surface ever needs a fixed palette again, pass one
 * explicitly rather than reintroducing a dark default — a default that assumes
 * the background is the failure mode this replaced.
 */
export const THEME_JSON_COLORS: JsonColors = {
  key: 'hsl(var(--blue-11))',
  str: 'hsl(var(--green-11))',
  num: 'hsl(var(--violet-11))',
  bool: 'hsl(var(--red-11))',
  punct: 'hsl(var(--slate-11))',
  fold: 'hsl(var(--slate-11))',
};

/**
 * Broadcast channel for a "collapse all / expand all" toolbar command.
 *
 * Deliberately a context rather than an argument to formatAsHumanReadable:
 * the formatted tree is memoized on file content (it is O(document)), so a
 * toggle must NOT invalidate that memo. Each CollapsibleEntry reads the
 * context instead, and only the entries themselves re-render.
 *
 * `version` bumps on every command so an entry can tell "the user pressed the
 * button again" from "my own click"; an entry's per-entry override wins until
 * the next command arrives. Default {0,false} = today's behaviour (start
 * expanded, per-entry click toggles), which is what every consumer that does
 * not render a provider keeps getting.
 */
export type JsonCollapseCommand = { version: number; collapsed: boolean };
export const JsonCollapseContext = React.createContext<JsonCollapseCommand>({ version: 0, collapsed: false });

/**
 * Value budget for the readable tree. Each value costs several elements and
 * nothing here is virtualized, so the cost is linear in the VALUE count, not in
 * bytes: a 1.4MB file with 58k values takes 0.6s of DOM work alone, and a 7.7MB
 * one with 1.5M values never finishes and freezes the page. The same bytes as
 * plain text lay out in well under a second.
 */
export const MAX_READABLE_JSON_VALUES = 20_000;

/** Line width that short containers and runs of scalars are packed into. */
const COMPACT_LINE_WIDTH = 100;

function exceedsReadableBudget(root: unknown): boolean {
  const stack: unknown[] = [root];
  let count = 0;
  while (stack.length > 0) {
    if (++count > MAX_READABLE_JSON_VALUES) return true;
    const value = stack.pop();
    if (value === null || typeof value !== 'object') continue;
    for (const child of Object.values(value)) {
      stack.push(child);
      // One huge array must not be copied in full just to be rejected.
      if (stack.length > MAX_READABLE_JSON_VALUES) return true;
    }
  }
  return false;
}

/**
 * Indented JSON text that keeps short containers on one line and packs arrays
 * of scalars. Plain `JSON.stringify(v, null, 2)` puts every scalar on its own
 * line, which for a large file exceeds the tallest element a browser can scroll.
 */
function stringifyCompact(value: unknown, indent: number): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  const isArray = Array.isArray(value);
  const [open, close] = isArray ? '[]' : '{}';
  const children = Object.values(value);
  if (children.length === 0) return open + close;

  const parts = isArray
    ? children.map(v => stringifyCompact(v, indent + 1))
    : Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${stringifyCompact(v, indent + 1)}`);
  const flat = children.every(v => v === null || typeof v !== 'object');

  if (flat) {
    let width = 0;
    for (const part of parts) {
      width += part.length + 2;
      if (width > COMPACT_LINE_WIDTH) break;
    }
    if (width <= COMPACT_LINE_WIDTH) return open + parts.join(', ') + close;
  }

  const pad = '  '.repeat(indent + 1);
  const lines: string[] = [];
  if (flat && isArray) {
    let line = '';
    for (const part of parts) {
      if (line && line.length + part.length + 2 > COMPACT_LINE_WIDTH) {
        lines.push(line);
        line = part;
      } else {
        line = line ? `${line}, ${part}` : part;
      }
    }
    lines.push(line);
  } else {
    for (const part of parts) lines.push(part);
  }
  return `${open}\n${pad}${lines.join(`,\n${pad}`)}\n${'  '.repeat(indent)}${close}`;
}

/**
 * Formatted text for JSON too large for the readable tree, or null when the
 * tree is fine (or the content is not valid JSON). Hosts that can virtualize
 * should show this in a CodeViewer.
 */
export function formatLargeJson(content: string): string | null {
  // Every value takes at least two characters (itself plus a separator).
  if (content.length < MAX_READABLE_JSON_VALUES * 2) return null;
  try {
    const parsed = JSON.parse(content);
    return exceedsReadableBudget(parsed) ? stringifyCompact(parsed, 0) : null;
  } catch {
    return null;
  }
}

/** Over-budget documents come back as one plain string, so no caller can
 *  freeze the page by forgetting to check the size first. */
export function formatAsHumanReadable(
  content: string,
  colors: JsonColors = THEME_JSON_COLORS,
): React.ReactNode {
  try {
    const parsed = JSON.parse(content);
    if (exceedsReadableBudget(parsed)) return stringifyCompact(parsed, 0);
    return formatValueHumanReadable(parsed, 0, colors);
  } catch {
    return content;
  }
}

const s = (color: string, text: string | React.ReactNode) =>
  React.createElement('span', { style: { color } }, text);

/** Determine if a value renders to more than 3 lines (used to decide if it can be collapsed) */
function isMultilineValue(value: unknown): boolean {
  if (typeof value === 'string') {
    const text = value.replace(/\\n/g, '\n');
    return text.split('\n').length > 3;
  }
  return false;
}

/** Collapsible key: value entry, click long text itself to toggle collapse/expand */
function CollapsibleEntry({ label, labelColor, value, indent, colors }: {
  label: string; labelColor: string; value: unknown; indent: number; colors: JsonColors;
}) {
  // Per-entry override of the last collapse-all/expand-all command. Tagged with
  // the command version it was made against, so the next toolbar press wins
  // without needing to reach into every entry and reset it.
  const cmd = React.useContext(JsonCollapseContext);
  const [override, setOverride] = React.useState<JsonCollapseCommand | null>(null);
  const collapsed = override && override.version === cmd.version ? override.collapsed : cmd.collapsed;
  const [downPos, setDownPos] = React.useState({ x: 0, y: 0 });
  const canFold = isMultilineValue(value);
  const onDown = (e: React.MouseEvent) => { setDownPos({ x: e.clientX, y: e.clientY }); };
  const onClick = (e: React.MouseEvent) => {
    const dx = e.clientX - downPos.x;
    const dy = e.clientY - downPos.y;
    if (dx * dx + dy * dy > 25) return; // Drag-select does not trigger
    e.stopPropagation();
    setOverride({ version: cmd.version, collapsed: !collapsed });
  };
  const foldProps = { onMouseDown: onDown, onClick, style: { cursor: 'pointer' as const } };

  if (canFold && collapsed && typeof value === 'string') {
    const firstLine = value.replace(/\\n/g, '\n').split('\n')[0];
    const lineCount = value.replace(/\\n/g, '\n').split('\n').length;
    return React.createElement('span', foldProps,
      s(labelColor, label),
      s(colors.punct, ': '),
      s(colors.str, firstLine),
      s(colors.fold, ` ${i18n.t('toolCall.foldedLines', { count: lineCount })}`)
    );
  }

  const content = React.createElement(React.Fragment, null,
    s(labelColor, label),
    s(colors.punct, ': '),
    formatValueHumanReadable(value, indent, colors)
  );

  if (canFold) {
    return React.createElement('span', foldProps, content);
  }
  return content;
}

function formatValueHumanReadable(value: unknown, indent: number, colors: JsonColors): React.ReactNode {
  const indentStr = '  '.repeat(indent);

  if (value === null) return s(colors.bool, 'null');
  if (value === undefined) return s(colors.bool, 'undefined');

  if (typeof value === 'string') {
    const text = value.replace(/\\n/g, '\n').replace(/\n/g, '\n' + indentStr);
    return s(colors.str, text);
  }

  if (typeof value === 'number') return s(colors.num, String(value));
  if (typeof value === 'boolean') return s(colors.bool, String(value));

  if (Array.isArray(value)) {
    if (value.length === 0) return s(colors.punct, '[]');
    return React.createElement(React.Fragment, null,
      s(colors.punct, '['), '\n',
      ...value.map((item, i) =>
        React.createElement('span', { key: i },
          indentStr + '  ',
          React.createElement(CollapsibleEntry, { label: `[${i}]`, labelColor: colors.key, value: item, indent: indent + 1, colors }),
          i < value.length - 1 ? React.createElement(React.Fragment, null, s(colors.punct, ','), '\n') : '\n'
        )
      ),
      indentStr, s(colors.punct, ']')
    );
  }

  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return s(colors.punct, '{}');
    return React.createElement(React.Fragment, null,
      s(colors.punct, '{'), '\n',
      ...entries.map(([k, v], i) =>
        React.createElement('span', { key: k },
          indentStr + '  ',
          React.createElement(CollapsibleEntry, { label: k, labelColor: colors.key, value: v, indent: indent + 1, colors }),
          i < entries.length - 1 ? React.createElement(React.Fragment, null, s(colors.punct, ','), '\n') : '\n'
        )
      ),
      indentStr, s(colors.punct, '}')
    );
  }

  return String(value);
}

// ============================================
// Edit tool input detection
// ============================================

export interface EditInput {
  file_path: string;
  old_string: string;
  new_string: string;
}

export function isEditInput(content: string): EditInput | null {
  try {
    const parsed = JSON.parse(content);
    if (
      parsed &&
      typeof parsed.file_path === 'string' &&
      typeof parsed.old_string === 'string' &&
      typeof parsed.new_string === 'string'
    ) {
      return parsed as EditInput;
    }
  } catch {
    // ignore
  }
  return null;
}

// ============================================
// Image file detection
// ============================================

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp', '.ico', '.avif']);

export function isImageFile(filePath: string): boolean {
  const ext = filePath.slice(filePath.lastIndexOf('.')).toLowerCase();
  return IMAGE_EXTENSIONS.has(ext);
}

export function isMarkdownFile(filePath: string): boolean {
  return filePath.toLowerCase().endsWith('.md');
}

export function isHtmlFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return lower.endsWith('.html') || lower.endsWith('.htm');
}

/** Delimited-text files the CSV table preview can parse (`.tsv` included: same
 *  grid, tab delimiter). */
export function isCsvFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  return lower.endsWith('.csv') || lower.endsWith('.tsv');
}

export function isExcalidrawFile(filePath: string): boolean {
  return filePath.toLowerCase().endsWith('.excalidraw');
}

export function isJsonFile(filePath: string): boolean {
  return filePath.toLowerCase().endsWith('.json');
}

/**
 * A skill file is any file *named* SKILL.md (case-insensitive) — the name is the
 * whole contract, since parseSkillMd derives the `/slash` trigger from the parent
 * directory. Deliberately narrower than isMarkdownFile: an arbitrary .md added to
 * the registry would get a nonsense command name.
 */
export function isSkillFile(filePath: string): boolean {
  const base = pathBaseName(filePath);
  return base.toLowerCase() === 'skill.md';
}

/** A Bot manifest: registering it adds the containing directory to bot.json. */
export function isBotFile(filePath: string): boolean {
  const base = pathBaseName(filePath);
  return base.toLowerCase() === 'bot.md';
}

/**
 * Resolve a markdown link target against the directory of the current file,
 * returning a cwd-relative path (the form handleSelectFile / locateInTree use).
 *
 * - `baseRel`: cwd-relative path of the file the link lives in (e.g. "docs/a.md")
 * - `href`: link target — relative ("./b.md", "../c.md", "b.md") or root-absolute
 *   ("/docs/d.md", treated as relative to the repo root / cwd).
 *
 * Browser-safe (no node `path`). Collapses '.' and '..' segments.
 */
export function resolveRelativePath(baseRel: string, href: string): string {
  // Root-absolute links resolve from cwd root; otherwise from baseRel's dir.
  const segs = href.startsWith('/')
    ? []
    : baseRel.split('/').slice(0, -1); // dirname(baseRel)
  for (const part of href.replace(/^\//, '').split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') segs.pop();
    else segs.push(part);
  }
  return segs.join('/');
}

// ============================================
// File path extraction
// ============================================

export function getFilePath(content: string): string | null {
  try {
    const parsed = JSON.parse(content);
    if (parsed && typeof parsed.file_path === 'string') {
      return parsed.file_path;
    }
  } catch {
    // Not JSON: check if it's a single-line absolute path (e.g. tool result returning file path directly)
    const trimmed = content.trim();
    if (trimmed.startsWith('/') && !trimmed.includes('\n') && trimmed.length < 500) {
      return trimmed;
    }
  }
  return null;
}
