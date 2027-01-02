/**
 * Build the standalone /html-lib widget bundles for html apps:
 *
 *   markdown.{js,css}   — window.CockpitMarkdown (MarkdownRenderer, see
 *                         packages/shared/ui/src/standalone/cockpitMarkdown.tsx)
 *   pdf-viewer.{js,css} — window.CockpitPdf (Explorer's FilePdfPreview, see
 *                         packages/feature/explorer/src/standalone/cockpitPdf.tsx)
 *   json-viewer.js      — window.CockpitJson (readable JSON, inline-styled)
 *   csv-viewer.{js,css} — window.CockpitCsv (CSV/TSV table, see
 *                         packages/feature/explorer/src/standalone/cockpitCsv.tsx)
 *   excalidraw-viewer.{js,css} — window.CockpitExcalidraw (read-only drawings, see
 *                         packages/feature/explorer/src/standalone/cockpitExcalidraw.tsx)
 *
 * Each bundle is SELF-CONTAINED (own React copy; widgets expose imperative
 * APIs precisely so the host page's React version never matters). Per bundle:
 *   1. esbuild bundles the entry + any css it imports (katex fonts copied to
 *      public/html-lib/fonts/ with absolute /html-lib/ URLs). It runs with
 *      `write: false` so the css it emits (possibly none) stays in memory.
 *   2. Tailwind v4 (postcss plugin) compiles just the utilities the widget
 *      uses (scripts/{md,pdf}-lib.css) and is concatenated with that in-memory
 *      css, then written ONCE.
 *
 * Step 2 must never read the previous build's css back off disk: a bundle
 * whose entry imports no css (pdf-viewer) gets nothing written by esbuild, so
 * the stale file would survive and each build would append another copy of the
 * Tailwind block to it forever. Keeping stage 1 in memory makes every output a
 * pure function of the inputs.
 *
 * Wired into prebuild/predev; outputs are generated artifacts (gitignored) and
 * ship to npm via the `public` entry in package.json files.
 */
import { build } from "esbuild"
import postcss from "postcss"
import tailwindcss from "@tailwindcss/postcss"
import { readFile, writeFile, mkdir } from "fs/promises"
import path from "path"
import { fileURLToPath } from "url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const outDir = path.join(root, "public", "html-lib")

const BUNDLES = [
  {
    name: "markdown",
    entry: "packages/shared/ui/src/standalone/cockpitMarkdown.tsx",
    twEntry: "scripts/md-lib.css",
  },
  {
    name: "pdf-viewer",
    entry: "packages/feature/explorer/src/standalone/cockpitPdf.tsx",
    twEntry: "scripts/pdf-lib.css",
  },
  {
    // Human-readable JSON view (Explorer "readable" toggle / tool-call
    // previews). Inline-styled renderer — no Tailwind stage needed.
    name: "json-viewer",
    entry: "packages/feature/explorer/src/standalone/cockpitJson.tsx",
    twEntry: null,
  },
  {
    // CSV / TSV table (same parser + grid the Explorer and chat previews use).
    name: "csv-viewer",
    entry: "packages/feature/explorer/src/standalone/cockpitCsv.tsx",
    twEntry: "scripts/csv-lib.css",
  },
  {
    name: "excalidraw-viewer",
    entry: "packages/feature/explorer/src/standalone/cockpitExcalidraw.tsx",
    twEntry: "scripts/excalidraw-lib.css",
    plugins: [excalidrawFonts()],
    // The view only takes its notices from shared-ui; the full index pulls in node-only code.
    alias: { "@cockpit/shared-ui": path.join(root, "packages/shared/ui/src/StateNotice.tsx") },
  },
]

/**
 * @excalidraw/utils ships as one 20 MB file: every font inlined as base64 (12 MB of it
 * handwritten Chinese) plus the wasm that subsets fonts into an exported SVG. Move the
 * Latin fonts into files the browser fetches when a drawing uses them, and drop the rest.
 * Reads the unminified build, whose names and `woff2ServerPlugin` comments mark each font.
 * Every step checks that it matched, so an upgrade that changes the layout fails here.
 */
function excalidrawFonts() {
  const file = path.join(root, "node_modules/@excalidraw/utils/dist/dev/index.js")
  const replace = (source, pattern, replacement) => {
    const next = source.replace(pattern, replacement)
    if (next === source) throw new Error(`[build-html-lib] @excalidraw/utils changed: ${pattern} not found`)
    return next
  }
  return {
    name: "excalidraw-fonts",
    setup(b) {
      b.onResolve({ filter: /^@excalidraw\/utils$/ }, () => ({ path: file }))
      b.onLoad({ filter: /[\\/]@excalidraw[\\/]utils[\\/]dist[\\/]dev[\\/]index\.js$/ }, async () => {
        let source = await readFile(file, "utf8")
        const fonts = []
        source = replace(
          source,
          /(\/\/ woff2ServerPlugin:\S*\/fonts\/(\w+)\/([\w-]+\.woff2)\nvar \w+ = )"data:font\/woff2;base64,([^"]+)"/g,
          (_, head, family, name, base64) => {
            if (family === "Xiaolai") return `${head}""`
            const uri = `fonts/excalidraw/${name}`
            fonts.push({ uri, bytes: Buffer.from(base64, "base64") })
            return `${head}${JSON.stringify(uri)}`
          },
        )
        if (source.includes("data:font/woff2;base64,d09G")) {
          throw new Error("[build-html-lib] @excalidraw/utils changed: a font is still inlined")
        }
        source = replace(source, /, \.\.\.XiaolaiFontFaces\)/, ")")
        // Only used to inline fonts into the SVG, which the viewer turns off.
        source = replace(source, /(harfbuzz_wasm_default = __toBinary\d*\()`[^`]*`/, "$1``")
        source = replace(source, /(woff2_wasm_default = __toBinary\d*\()`[^`]*`/, "$1``")
        // No CDN fallback: a missing font shows the system one, offline and online alike.
        source = replace(source, /urls\.push\(new URL\(assetUrl, _ExcalidrawFontFace\.ASSETS_FALLBACK_URL\)\);/, "")
        for (const { uri, bytes } of fonts) {
          await mkdir(path.dirname(path.join(outDir, uri)), { recursive: true })
          await writeFile(path.join(outDir, uri), bytes)
        }
        return { contents: source, loader: "js", resolveDir: path.dirname(file) }
      })
    },
  }
}

await mkdir(outDir, { recursive: true })

for (const { name, entry, twEntry, plugins, alias } of BUNDLES) {
  const outJs = path.join(outDir, `${name}.js`)
  const outCss = path.join(outDir, `${name}.css`)

  // Stage 1: JS bundle (+ any imported css / font assets). `write: false` keeps
  // the results in memory so stage 2 never has to read outCss back off disk.
  const result = await build({
    entryPoints: [path.join(root, entry)],
    bundle: true,
    write: false,
    minify: true,
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    outfile: outJs,
    define: { "process.env.NODE_ENV": '"production"' },
    // Widgets own their microcopy: each entry inlines its default en/zh
    // strings and initializes the bundle-private i18next singleton itself.
    // Aliasing shared-i18n to bare `i18next` makes components that import the
    // app-wide dictionary module (e.g. toolCallUtils) resolve to that same
    // instance — the full ~84KB×2 global dict never enters a bundle.
    alias: { "@cockpit/shared-i18n": "i18next", ...alias },
    loader: { ".woff2": "file", ".woff": "file", ".ttf": "file" },
    assetNames: "fonts/[name]-[hash]",
    plugins,
    // Fixed mount point: the lib is always served from /html-lib/
    publicPath: "/html-lib/",
    logLevel: "warning",
  })

  // Flush stage 1 to disk, holding back the css (if any) for stage 2 to
  // compose. Fonts and any other emitted assets are written as-is.
  let esbuildCss = ""
  for (const file of result.outputFiles) {
    if (twEntry && file.path === outCss) {
      esbuildCss = file.text
      continue
    }
    await mkdir(path.dirname(file.path), { recursive: true })
    await writeFile(file.path, file.contents)
  }

  // Stage 2: Tailwind utilities for the widget, concatenated with the css
  // esbuild produced (empty string when the entry imported none) and written in
  // one shot. Skipped for inline-styled widgets (twEntry: null).
  if (!twEntry) {
    console.log(`[build-html-lib] wrote html-lib/${name}.js (no css stage)`)
    continue
  }
  const twSource = await readFile(path.join(root, twEntry), "utf8")
  const twResult = await postcss([tailwindcss()]).process(twSource, {
    from: path.join(root, twEntry),
    map: false,
  })

  await writeFile(
    outCss,
    `${esbuildCss}\n/* ---- Tailwind utilities (generated from ${twEntry}) ---- */\n${twResult.css}`,
  )

  console.log(`[build-html-lib] wrote html-lib/${name}.js + ${name}.css`)
}
