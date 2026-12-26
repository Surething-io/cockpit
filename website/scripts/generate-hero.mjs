import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

// The static export has no image optimizer. Keep the WebP originals as
// fallbacks and for articles that show the full-size product capture.
const root = fileURLToPath(new URL('../public/', import.meta.url));
await mkdir(root + 'hero/', { recursive: true });
for (const [name, widths, quality] of [
  ['orbit', [1280, 1882], 53],
  ['opencockpit', [960, 1536], 64],
]) {
  for (const width of widths) {
    await sharp(root + name + '.webp')
      .resize({ width })
      .avif({ quality, effort: 5, chromaSubsampling: '4:4:4' })
      .toFile(root + 'hero/' + name + '-' + width + '.avif');
  }
}
