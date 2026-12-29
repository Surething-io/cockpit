import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Listener = (eventType: string, filename: string | null) => void;
const watched = vi.hoisted(() => new Map<string, unknown>());
vi.mock('./watchHost', () => ({
  hostWatch: (path: string, _options: unknown, listener: unknown) => {
    watched.set(path, listener);
    const handle = { close: () => {}, on: () => handle };
    return handle;
  },
}));

import { fileWatcher, isGeneratedPath } from './fileWatcher';

describe('isGeneratedPath', () => {
  it.each([
    'node_modules/a/index.js',
    'packages/web/node_modules/a/index.js',
    '.next/server/page.js',
    'apps/web/.next-dev/server/page.js',
    'apps/web/.next-dev',
    'packages/api/.turbo/log',
    'tools\\__pycache__\\a.pyc',
    'services/ml/.venv/lib/site.py',
    'crates/core/target/debug/deps/core.d',
    'target/aarch64-apple-darwin/release/app',
    'server/target/classes/App.class',
    'android/app/build/intermediates/dex/a.dex',
    'src\\App\\obj\\Debug\\net9.0\\App.dll',
    'ios/Pods/Manifest.lock',
    'cmake-out/CMakeFiles/app.dir/main.o',
  ])('ignores %s', (path) => expect(isGeneratedPath(path)).toBe(true));

  it.each([
    'src/index.ts',
    'src/next/config.ts',
    '.nextrc',
    'docs/node_modules.md',
    'dist/index.js',
    'build/webpack.config.js',
    'src/target/index.ts',
    'src/target/debugger.ts',
    'bin/cli.mjs',
    'vendor/lib/a.go',
  ])('keeps %s', (path) => expect(isGeneratedPath(path)).toBe(false));
});

describe('project watcher', () => {
  const cwd = '/project';
  let events: string[];
  let stop: () => void;
  const change = (filename: string) => (watched.get(cwd) as Listener)('change', filename);

  beforeEach(() => {
    vi.useFakeTimers();
    events = [];
    stop = fileWatcher.subscribe(cwd, (batch) => events.push(...batch.map((e) => e.type)));
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it('stays quiet while a nested dev server writes its build output', () => {
    for (let i = 0; i < 50; i++) change(`apps/web/.next-dev/chunk-${i}.js`);
    vi.advanceTimersByTime(5_000);
    expect(events).toEqual([]);
  });

  it('still reports source edits and branch changes', () => {
    change('apps/web/src/page.tsx');
    change('.git/refs/heads/node_modules/bump');
    vi.advanceTimersByTime(5_000);
    expect(events.sort()).toEqual(['file', 'git']);
  });
});

it('reports commits when the repository root is above the project', () => {
  vi.useFakeTimers();
  const root = mkdtempSync(join(tmpdir(), 'watch-sub-'));
  const cwd = join(root, 'skills/map');
  mkdirSync(join(root, '.git'));
  mkdirSync(cwd, { recursive: true });
  const events: string[] = [];
  const stop = fileWatcher.subscribe(cwd, (batch) => events.push(...batch.map((e) => e.type)));
  try {
    (watched.get(join(root, '.git/refs')) as Listener)('change', 'heads/main');
    vi.advanceTimersByTime(5_000);
    expect(events).toEqual(['git']);
  } finally {
    stop();
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  }
});
