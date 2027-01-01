import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Effect } from 'effect';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadNativeModelDefaults } from './native-model-defaults';

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cockpit-native-model-'));
});
afterEach(() => { rmSync(root, { recursive: true, force: true }); });

function write(path: string, source: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, source);
}

describe('native model defaults', () => {
  it('returns only the top-level model from each native config', async () => {
    const dirs = { claude: join(root, '.claude'), codex: join(root, '.codex') };
    write(join(dirs.claude, 'settings.json'), '{"model":"sonnet","env":{"TOKEN":"not returned"}}');
    write(join(dirs.codex, 'config.toml'), 'model = "gpt-5.6-luna"\n[profiles.example]\nmodel = "other"\n');
    expect(await Effect.runPromise(loadNativeModelDefaults(dirs))).toEqual({
      claude: { status: 'available', model: 'sonnet' },
      codex: { status: 'available', model: 'gpt-5.6-luna' },
    });
  });

  it('uses the configured roots and distinguishes missing values from invalid config', async () => {
    const dirs = { claude: join(root, 'claude'), codex: join(root, 'codex') };
    write(join(root, '.codex', 'config.toml'), 'model = "ignored"');
    write(join(dirs.claude, 'settings.json'), '{"model":false}');
    expect(await Effect.runPromise(loadNativeModelDefaults(dirs))).toEqual({
      claude: { status: 'unavailable' },
      codex: { status: 'available', model: null },
    });
    write(join(dirs.claude, 'settings.json'), '{}');
    write(join(dirs.codex, 'config.toml'), 'model = "configured" # comment');
    expect(await Effect.runPromise(loadNativeModelDefaults(dirs))).toEqual({
      claude: { status: 'available', model: null },
      codex: { status: 'available', model: 'configured' },
    });
  });
});
