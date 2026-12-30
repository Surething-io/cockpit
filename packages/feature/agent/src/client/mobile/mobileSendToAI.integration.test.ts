import { expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { build } from 'esbuild';
import { findBrowser } from '../../../../../../constraints/findBrowser';
import { captureBrowserDom } from '../__tests__/browserDom';

const browser = findBrowser();

it.skipIf(!browser)('sends questions about selected text, and attached images, to the chat it is shown in', async ({ signal }) => {
  const directory = await mkdtemp(join(tmpdir(), 'cockpit-mobile-send-to-ai-'));
  try {
    const client = resolve('packages/feature/agent/src/client');
    const ui = join(directory, 'ui.ts');
    await writeFile(ui, `export * from ${JSON.stringify(resolve('packages/shared/ui/src/index.ts'))};
      export { useWebSocket } from ${JSON.stringify(join(client, '__tests__/chatHistoryTransport.ts'))};`);
    await build({
      entryPoints: [join(client, '__tests__/mobileSendToAIBrowser.tsx')],
      outfile: join(directory, 'bundle.js'), bundle: true, platform: 'browser',
      define: { 'process.env.NODE_ENV': '"development"', 'process.env': '{}', 'process.platform': '"browser"' },
      alias: { '@cockpit/shared-ui': ui },
      // The utils barrel also re-exports server-only filesystem modules.
      plugins: [{ name: 'browser-utils', setup(build) {
        build.onLoad({ filter: /shared[/\\]utils[/\\]src[/\\](piPaths|paths)\.ts$/ }, () => ({ contents: '' }));
      } }],
      external: ['fs', 'fs/promises', 'path', 'os', 'crypto', 'module'],
      loader: { '.css': 'empty' }, logLevel: 'error',
      banner: { js: 'try {' },
      footer: { js: '} catch (error) { document.getElementById("result").textContent = error.stack; }' },
    });
    await writeFile(join(directory, 'index.html'), `<!doctype html><meta charset="utf-8"><div id="root"></div>
      <pre id="result">RUNNING</pre>
      <script src="./bundle.js"></script>`);
    const html = await captureBrowserDom(browser!, directory, undefined, signal);
    expect(html.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1]).toBe('PASS');
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 5 });
  }
}, 60_000);
