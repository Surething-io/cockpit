import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { monoFontRoutes } from '../next.config.mjs';

it('uses one immutable URL for identical font bytes and rotates it when the font changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cockpit-mono-font-'));
  try {
    const root = pathToFileURL(dir + '/');
    const lib = join(dir, 'public/html-lib');
    const css = join(lib, 'mono-font.css');
    const file = 'maple-mono-cn/MapleMono-CN-Regular.woff2';
    await mkdir(join(lib, 'maple-mono-cn'), { recursive: true });
    await writeFile(css, await readFile(new URL('../public/html-lib/mono-font.css', import.meta.url)));

    const build = async (bytes) => {
      await writeFile(join(lib, file), bytes);
      const routes = await monoFontRoutes(root);
      const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
      const source = `/html-lib/maple-mono-cn/MapleMono-CN-Regular.${hash}.woff2`;
      expect(await readFile(css, 'utf8')).toContain(`url("${source}")`);
      expect(await routes.rewrites()).toEqual([{ source, destination: '/html-lib/' + file }]);
      expect(await routes.headers()).toEqual([{
        source,
        headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }],
      }]);
      return source;
    };

    const url = await build('font v1');
    expect(await build('font v1')).toBe(url);
    expect(await build('font v2')).not.toBe(url);
    expect(await readFile(css, 'utf8')).not.toContain(url);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
