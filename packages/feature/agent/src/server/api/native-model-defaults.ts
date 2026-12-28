import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from '@iarna/toml';
import { Effect } from 'effect';
import { FSError } from '@cockpit/effect-core';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { CLAUDE_DIR, CODEX_DIR } from '@cockpit/shared-utils';
import type { NativeModelDefault, NativeModelDefaults } from '../../shared/nativeModelDefaults';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function readModel(path: string, parseConfig: (source: string) => unknown): Effect.Effect<NativeModelDefault> {
  return Effect.tryPromise({
    try: async () => {
      const source = await readFile(path, 'utf8').catch((cause: NodeJS.ErrnoException) => {
        if (cause.code === 'ENOENT') return null;
        throw cause;
      });
      if (source === null) return null;
      const parsed = parseConfig(source);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid model config');
      if (!('model' in parsed)) return null;
      if (typeof parsed.model !== 'string' || !parsed.model.trim()) throw new Error('Invalid model name');
      return parsed.model.trim();
    },
    catch: (cause) => new FSError({ path, op: 'read', cause }),
  }).pipe(
    Effect.map((model): NativeModelDefault => ({ status: 'available', model })),
    // Config files may contain secrets. Never return their contents or parser diagnostics.
    Effect.catchAll(() => Effect.succeed({ status: 'unavailable' } as const)),
  );
}

export function loadNativeModelDefaults(
  dirs = { claude: CLAUDE_DIR, codex: CODEX_DIR },
): Effect.Effect<NativeModelDefaults> {
  return Effect.all({
    claude: readModel(join(dirs.claude, 'settings.json'), JSON.parse),
    codex: readModel(join(dirs.codex, 'config.toml'), parse),
  }, { concurrency: 'unbounded' });
}

export const GET = handler(() => loadNativeModelDefaults().pipe(Effect.map(ok)));
