// Runs before every `npm run build` (prebuild): drop Next's persistent webpack
// cache so a production build always starts cold.
//
// That cache has been seen to keep serving CSS compiled from an older state
// after a class was added: the JS picked up the new class name while its
// Tailwind rule never reached the CSS (a `selection:bg-[Highlight]` fix that
// worked under `npm run dev` shipped without its rule). Clearing it only in
// install:local left every other path — `npm run setup`, a hand-run
// build + pack — exposed. The cost is a slower build; a stale stylesheet that
// passes every check is worse.
import { rmSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
rmSync(join(ROOT, '.next-prod', 'cache'), { recursive: true, force: true });
