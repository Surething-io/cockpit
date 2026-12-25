import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { findBrowser } from '../../../../../constraints/findBrowser';
import { captureBrowserDom } from './__tests__/browserDom';

const browser = findBrowser();
it.skipIf(!browser).each([
  ['keeps an overlay open when the previous one is still leaving the history', 'overlayDismissBrowser.tsx'],
  ['opens and closes a local port only on request, and keeps its page when the message row is replaced', 'localServiceBrowser.tsx'],
])('%s', async (_name, entry) => {
  const directory = await mkdtemp(join(tmpdir(), 'cockpit-overlay-dismiss-'));
  try {
    await build({
      entryPoints: [fileURLToPath(new URL(`./__tests__/${entry}`, import.meta.url))],
      outfile: join(directory, 'bundle.js'), bundle: true, platform: 'browser', format: 'iife', jsx: 'automatic',
      define: { 'process.env.NODE_ENV': '"development"', 'process.env': '{}' },
      loader: { '.css': 'empty' }, logLevel: 'error',
      external: ['fs', 'fs/promises', 'path', 'os', 'crypto', 'module'],
    });
    await writeFile(join(directory, 'index.html'), '<!doctype html><meta charset="utf-8"><div id="root"></div><pre id="result">RUNNING</pre><script>window.onerror = (message) => { document.getElementById("result").textContent = String(message); };</script><script src="bundle.js"></script>');
    const html = await captureBrowserDom(browser!, directory, undefined);
    expect(html.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1]).toBe('PASSED');
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}, 60_000);
