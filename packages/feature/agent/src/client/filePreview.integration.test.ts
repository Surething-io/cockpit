import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Effect } from 'effect';
import { createServer, type Server } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import sharp from 'sharp';
import { findBrowser } from '../../../../../constraints/findBrowser';
import { captureBrowserDom } from './__tests__/browserDom';
import { resolveToolFilePreviewPath } from './filePreview';

// Run the real file route without booting DB/WS layers or a user instance.
vi.mock('@cockpit/effect-runtime/server', async () => {
  const { errorToStatus } = await import('@cockpit/effect-core');
  return { handler: (program: (req: Request) => Effect.Effect<Response, import('@cockpit/effect-core').CockpitError>) =>
    (req: Request) => Effect.runPromise(program(req).pipe(Effect.catchAll(error =>
      Effect.succeed(Response.json({ error: String(error) }, { status: errorToStatus(error) }))))),
  };
});
import { GET } from '@cockpit/feature-explorer/server/api/file';

let directory: string;
let projects: string[];
let server: Server | undefined;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'cockpit-read-preview-'));
  projects = [join(directory, 'owner'), join(directory, 'other')];
  for (const [index, project] of projects.entries()) {
    await mkdir(join(project, 'assets'), { recursive: true });
    await sharp({ create: { width: index + 1, height: 1, channels: 4, background: '#ff0000' } }).png().toFile(join(project, 'assets/image #1%.png'));
    await writeFile(join(project, 'page.html'), '<p>page</p>');
    await writeFile(join(project, 'README'), index === 0 ? 'owner text fixture' : 'other project');
  }
});
afterAll(async () => {
  if (server) await new Promise<void>((resolve, reject) => server!.close(error => error ? reject(error) : resolve()));
  await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});
const request = (path: string, raw = false) => GET(new Request(`http://localhost/api/file?${new URLSearchParams({ path, ...(raw ? { raw: 'true' } : {}) })}`));

describe('Read file preview requests', () => {
  it('reproduces the rejected relative image and reads the owning project after resolution', async () => {
    const relative = './assets/image #1%.png';
    expect((await request(relative, true)).status).toBe(400);
    for (const project of projects) {
      const response = await request(resolveToolFilePreviewPath(relative, project)!, true);
      expect(response.status).toBe(200);
      expect(Buffer.from(await response.arrayBuffer())).toEqual(await readFile(join(project, relative)));
    }
  });

  it('preserves absolute paths, text previews and missing-file errors', async () => {
    const absolute = join(projects[0], 'README');
    expect((await (await request(resolveToolFilePreviewPath(absolute, projects[1])!)).json()).content).toBe('owner text fixture');
    expect((await (await request(resolveToolFilePreviewPath('README', projects[0])!)).json()).content).toBe('owner text fixture');
    expect((await request(resolveToolFilePreviewPath('missing.png', projects[0])!, true)).status).toBe(404);
    expect((await request(`${projects[0]}/a\0.png`, true)).status).toBe(400);
  });
});

const browser = findBrowser();
it.skipIf(!browser)('opens actual Read file buttons in an isolated browser', async (ctx) => {
  await build({
    entryPoints: [fileURLToPath(new URL('./__tests__/filePreviewBrowser.tsx', import.meta.url))],
    outfile: join(directory, 'bundle.js'), bundle: true, platform: 'browser', format: 'iife',
    define: { 'process.env.NODE_ENV': '"development"', 'process.env': '{}', __PROJECTS__: JSON.stringify(projects) },
    loader: { '.css': 'empty' },
    external: ['fs', 'fs/promises', 'path', 'os', 'crypto', 'module'],
  });
  server = createServer(async (req, res) => {
    if (req.url?.startsWith('/api/file?')) {
      const response = await GET(new Request(`http://localhost${req.url}`));
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(Buffer.from(await response.arrayBuffer()));
    } else if (req.url === '/bundle.js') {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.end(await readFile(join(directory, 'bundle.js')));
    } else {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end('<!doctype html><div id="root"></div><pre id="result">RUNNING</pre><script>window.onerror = (message, source, line, column, error) => { document.getElementById("result").textContent = JSON.stringify({error: String(error?.stack || message)}); };</script><script src="/bundle.js"></script>');
    }
  });
  await new Promise<void>(resolve => server!.listen(0, '127.0.0.1', resolve));
  const address = server.address() as import('node:net').AddressInfo;
  const html = await captureBrowserDom(browser!, directory, `http://127.0.0.1:${address.port}`, ctx.signal);
  const result = html.match(/<pre id="result">([\s\S]*?)<\/pre>/)?.[1];
  expect(result).toBeTruthy();
  expect(result).not.toContain('error');
  expect(JSON.parse(result!.replace(/&quot;/g, '"')).passed).toHaveLength(12);
}, 60_000);
