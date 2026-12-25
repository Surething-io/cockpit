#!/usr/bin/env node
/**
 * Finds colours, font sizes and radii written by hand instead of taken from the tokens in
 * src/app/globals.css. What was there before the check is recorded in ui-values-baseline.json;
 * only more than that fails. Run by constraints/ui-values-come-from-tokens.test.ts.
 *
 *   node scripts/check-ui-values.mjs            # check
 *   node scripts/check-ui-values.mjs --update   # record after REMOVING some, never to admit new ones
 *
 * A value that has to be written out: `ui-check-ignore: <reason>` in a comment on that line.
 */
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const TOKENS_FILE = 'src/app/globals.css';
export const BASELINE_FILE = 'scripts/ui-values-baseline.json';
// website/ has its own tokens and toolchain; public/ is generated or third-party.
export const DIRS = ['packages', 'src', 'apps', 'chrome-extension', 'desktop/src'];
const SKIP = new Set(['node_modules', 'dist', 'build', 'vendor', 'server', '__tests__']);
const FILE = /\.(css|[jt]sx?|html)$/;
const TEST = /\.test\.[jt]sx?$/;

const PALETTE = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose';
const NAMES =
  'aliceblue|antiquewhite|aqua|aquamarine|azure|beige|bisque|black|blanchedalmond|blue|blueviolet|brown|burlywood|cadetblue|chartreuse|chocolate|coral|cornflowerblue|cornsilk|crimson|cyan|darkblue|darkcyan|darkgoldenrod|darkgr[ae]y|darkgreen|darkkhaki|darkmagenta|darkolivegreen|darkorange|darkorchid|darkred|darksalmon|darkseagreen|darkslateblue|darkslategr[ae]y|darkturquoise|darkviolet|deeppink|deepskyblue|dimgr[ae]y|dodgerblue|firebrick|floralwhite|forestgreen|fuchsia|gainsboro|ghostwhite|gold|goldenrod|gr[ae]y|green|greenyellow|honeydew|hotpink|indianred|indigo|ivory|khaki|lavender|lavenderblush|lawngreen|lemonchiffon|lightblue|lightcoral|lightcyan|lightgoldenrodyellow|lightgr[ae]y|lightgreen|lightpink|lightsalmon|lightseagreen|lightskyblue|lightslategr[ae]y|lightsteelblue|lightyellow|lime|limegreen|linen|magenta|maroon|mediumaquamarine|mediumblue|mediumorchid|mediumpurple|mediumseagreen|mediumslateblue|mediumspringgreen|mediumturquoise|mediumvioletred|midnightblue|mintcream|mistyrose|moccasin|navajowhite|navy|oldlace|olive|olivedrab|orange|orangered|orchid|palegoldenrod|palegreen|paleturquoise|palevioletred|papayawhip|peachpuff|peru|pink|plum|powderblue|purple|rebeccapurple|red|rosybrown|royalblue|saddlebrown|salmon|sandybrown|seagreen|seashell|sienna|silver|skyblue|slateblue|slategr[ae]y|snow|springgreen|steelblue|tan|teal|thistle|tomato|turquoise|violet|wheat|white|whitesmoke|yellow|yellowgreen';
const UTILITY = 'bg|text|border(?:-[trblxyse])?|ring(?:-offset)?|fill|stroke|from|via|to|outline|divide|placeholder|shadow|accent|caret|decoration';
/** Properties that take a colour, as background-color or backgroundColor. */
const PROPERTY =
  '(?:color|fill|stroke|(?:background|border|outline|text-?decoration|column-?rule)[a-z-]*|(?:box|text)-?shadow|(?:caret|accent|stop|flood|lighting)-?color)';

const RULES = [
  [/(?<![\w&/-])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})\b/gi, 'hex colour'],
  [/\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb)\((?!\s*(?:from\s+)?var\()/gi, 'colour function'],
];
const PALETTE_CLASS = new RegExp(`(?<![\\w-])(?:${UTILITY})-((?:${PALETTE})-\\d{1,3}|white|black)(?![\\w-])`, 'g');

// Colour names count only where a colour can be written, so "red" in prose or an identifier does not.
const NAME = new RegExp(`(?<![a-z\\d$./#-])(?:${NAMES})(?![a-z\\d$./(-])`, 'gi');
const START = '(?<![\\w$.@-])';
const PLACES = [
  // Quoted values: style={{ color: "red" }}
  new RegExp(`${START}["']?${PROPERTY}["']?\\s*:\\s*(?:[^;,{}"'\`\\n]*\\?\\s*)?(?:"[^"\\n]*"|'[^'\\n]*'|\`[^\`]*\`)(?:\\s*:\\s*(?:"[^"\\n]*"|'[^'\\n]*'))?`, 'gi'),
  // SVG attributes: <path fill="red" />
  /(?<![\w-])(?:fill|stroke|stop-?color|flood-?color)=\{?["'][^"'\n]*["']/gi,
  // Tailwind arbitrary values: bg-[tomato]
  new RegExp(`(?<![\\w-])(?:${UTILITY})-\\[[^\\]\\s]*\\]`, 'g'),
];
const PLAIN_CSS = [
  new RegExp(`${START}${PROPERTY}\\s*:[^;{}"'\`]*`, 'gi'),
  /(?<![\w-])(?:--|[$@])[\w-]+\s*:[^;{}"'`]*/g,
];
// Unquoted in a script it must end in a semicolon, or variables would read as colours.
const PLAIN_SCRIPT = [new RegExp(`${START}${PROPERTY}\\s*:[^;,{}"'\`\\n]*(?=;)`, 'gi')];

const SIZE_PROPERTY = '(font-?size|border-?(?:(?:top|bottom|start|end)-?(?:left|right|start|end)-?)?radius)';
const SIZE_PLACES = [
  { pattern: new RegExp(`${START}["']?${SIZE_PROPERTY}["']?\\s*:\\s*([^;,{}\\n]*)`, 'gi'), bare: true },
  { pattern: new RegExp(`(?<![\\w$.-])${SIZE_PROPERTY}=\\{?([^\\s{}>]+)`, 'gi'), bare: true },
  { pattern: new RegExp(`${START}(font)\\s*:([^;{}"'\`\\n/]*)`, 'g'), bare: false },
  { pattern: /(?<![\w-])(text|rounded(?:-[a-z]{1,2})?)-\[([^\]\s]*)\]/g, bare: false },
];
const LENGTH = /(?<![\w.#$-])(\d*\.?\d+)(px|rem|em|pt)\b/gi;
/** Numbers without a unit in a script: fontSize: 13, fontSize: small ? 12 : 14, fontSize="12" */
const BARE = /(?:^|[?:])\s*["']?(\d*\.?\d+)["']?\s*(?=$|[:)\]])/g;

function findSizes(text, script) {
  const found = [];
  for (const { pattern, bare } of SIZE_PLACES) {
    for (const m of text.matchAll(pattern)) {
      const from = m[0].length - m[2].length;
      // calc(var(--radius) - 1px) follows its token. Blanked at the same length to keep positions.
      const value = m[2].replace(/calc\(.*var\(.*/i, (s) => ' '.repeat(s.length));
      const kind = /^(?:font|text)/i.test(m[1]) ? 'font size' : 'radius';
      for (const n of [...value.matchAll(LENGTH), ...(script && bare ? value.matchAll(BARE) : [])]) {
        const amount = Number(n[1]);
        if (!amount || (kind === 'radius' && amount >= 999)) continue; // 999 and up is a pill
        const size = `${amount}${(n[2] ?? 'px').toLowerCase()}`;
        found.push([m.index + from + n.index + n[0].indexOf(n[1]), { value: size, reason: kind, key: `${kind}: ${size}` }]);
      }
    }
  }
  return found;
}

/** Comments, anchors and SVG references hold #123 that is no colour. Line numbers are kept. */
const clean = (text) => text
  .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
  .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ''))
  .replace(/(^|\s)\/\/.*$/gm, '$1')
  .replace(/\b(?:href|to)=["'{`]*#[\w-]*/g, '')
  .replace(/url\(\s*["']?#[\w-]+/g, '');

/** The palette steps the tokens file defines (`red-9`). Any other step is Tailwind's own or paints nothing. */
export function paletteTokens(css) {
  return new Set([...css.matchAll(/--color-([a-z]+-\d+)\s*:/g)].map((m) => m[1]));
}

/** Hand-written values of one file: `{ line, key, value, reason }[]`. */
export function scanText(raw, path, palette) {
  const text = clean(raw);
  const ignored = new Set();
  raw.split('\n').forEach((line, i) => { if (/ui-check-ignore:\s*(?!\*\/|-->)[^\s*]/.test(line)) ignored.add(i + 1); });
  const found = new Map(); // by position: one value can match two rules
  for (const [pattern, reason] of RULES) for (const m of text.matchAll(pattern)) found.set(m.index, { value: m[0], reason });
  for (const m of text.matchAll(PALETTE_CLASS)) if (!palette.has(m[1])) found.set(m.index, { value: m[0], reason: 'not a colour token' });
  const script = /\.[jt]sx?$/.test(path);
  for (const place of [...PLACES, ...(script ? PLAIN_SCRIPT : PLAIN_CSS)]) {
    for (const m of text.matchAll(place)) {
      const from = m[0].search(/[:=[]/) + 1;
      for (const n of m[0].slice(from).matchAll(NAME)) {
        if (place === PLAIN_SCRIPT[0] && /^[A-Z]/.test(n[0])) continue; // a type name, `fill: Red;`
        found.set(m.index + from + n.index, { value: n[0], reason: 'colour name' });
      }
    }
  }
  for (const [at, hit] of findSizes(text, script)) found.set(at, hit);
  const hits = [];
  let line = 1;
  let last = 0;
  for (const [index, { value, reason, key = value.toLowerCase() }] of [...found].sort((a, b) => a[0] - b[0])) {
    line += text.slice(last, index).split('\n').length - 1;
    last = index;
    if (!ignored.has(line)) hits.push({ line, key, value, reason });
  }
  return hits;
}

function* filesIn(path) {
  if (!statSync(path).isDirectory()) { if (FILE.test(path) && !TEST.test(path)) yield path; return; }
  for (const name of readdirSync(path)) if (!SKIP.has(name) && !name.startsWith('.')) yield* filesIn(join(path, name));
}

export function scan(root = ROOT) {
  const palette = paletteTokens(readFileSync(join(root, TOKENS_FILE), 'utf8'));
  const hits = [];
  for (const file of DIRS.flatMap((dir) => [...filesIn(join(root, dir))])) {
    const path = relative(root, file).split('\\').join('/');
    if (path !== TOKENS_FILE) for (const hit of scanText(readFileSync(file, 'utf8'), path, palette)) hits.push({ path, ...hit });
  }
  return hits;
}

export function countByFile(hits) {
  const counts = {};
  for (const { path, key } of hits) { counts[path] ??= {}; counts[path][key] = (counts[path][key] ?? 0) + 1; }
  return counts;
}

/** Hits beyond the recorded number of that value in that file, so moving code is no finding. */
export function beyondBaseline(hits, baseline) {
  const counts = countByFile(hits);
  return hits.filter((h) => counts[h.path][h.key] > (baseline[h.path]?.[h.key] ?? 0));
}

export const describeHit = (h) => `${h.path}:${h.line} ${h.reason} ${h.value}`;

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const hits = scan();
  const baselinePath = join(ROOT, BASELINE_FILE);
  if (process.argv.includes('--update')) {
    writeFileSync(baselinePath, `${JSON.stringify(countByFile(hits), null, 2)}\n`);
    console.log(`Recorded ${hits.length} hand-written values in ${BASELINE_FILE}`);
  } else {
    const added = beyondBaseline(hits, existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {});
    for (const h of added) console.error(describeHit(h));
    if (added.length) { console.error(`\nUse the tokens in ${TOKENS_FILE} (docs/UI.md).`); process.exit(1); }
    console.log(`OK, ${hits.length} recorded values left`);
  }
}
