/**
 * Constraint: FsWatchOnlyInWatchHost (architecture rule).
 *
 * Server code never calls `fs.watch` on the main thread. Every watcher is
 * created and closed by the worker in `src/lib/watchHost.ts`; callers get a
 * handle from `hostWatch()`.
 *
 * Why: on macOS a directory watch is an FSEvents stream, and creating or closing
 * one is a synchronous native call whose latency is heavy-tailed — usually under
 * a millisecond, occasionally a second or more (1154 ms measured on the
 * `~/.cockpit` watcher, 712 ms on a project watcher, 25 s once in isolation).
 * A page reload tears down well over a hundred of them, so one slow close was
 * enough to stall the whole server and hold `/api/projects` — and with it the
 * "Loading…" screen — for 2+ seconds. Inside a worker the same close only blocks
 * the worker's own event loop.
 *
 * Scope: every non-test source file under src/ and packages/, plus server.mjs.
 * Out of scope: bin/ (separate processes, e.g. the bridge native host).
 * Recognised forms: named import of `watch` from fs / fs/promises (aliases too),
 * `<ns>.watch(` on a namespace/default fs import, and `require|import('fs').watch`
 * / destructured `{ watch } = require('fs')`. `watchFile` (stat polling) is fine.
 */
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative, sep } from 'path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const SOURCE = /\.(?:tsx?|mjs|cjs|js)$/;
const TEST = /\.test\.[a-z]+$/;
const FS_MODULE = String.raw`['"](?:node:)?fs(?:\/promises)?['"]`;
const ALLOWED = new Set(['src/lib/watchHost.ts']);

function* walk(path: string): Generator<string> {
  let st;
  try {
    st = statSync(path);
  } catch {
    return;
  }
  if (st.isFile()) {
    if (SOURCE.test(path) && !TEST.test(path)) yield path;
    return;
  }
  for (const name of readdirSync(path)) {
    if (name === 'node_modules' || name.startsWith('.')) continue;
    yield* walk(join(path, name));
  }
}

/** Return a description of each fs.watch use found in `src`, or [] when clean. */
export function findFsWatch(src: string): string[] {
  const hits: string[] = [];
  const named = new RegExp(String.raw`import\s+(?:type\s+)?(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*` + FS_MODULE, 'g');
  for (const m of src.matchAll(named)) {
    for (const spec of m[1].split(',')) {
      const parts = spec.trim().split(/\s+as\s+/);
      if (parts[0] === 'watch' && !/^type\s/.test(spec.trim())) hits.push(`import { ${spec.trim()} }`);
    }
  }
  const ns = new RegExp(String.raw`import\s+(?:\*\s+as\s+)?([\w$]+)\s*(?:,\s*\{[^}]*\})?\s*from\s*` + FS_MODULE, 'g');
  for (const m of src.matchAll(ns)) {
    if (new RegExp(String.raw`\b${m[1].replace(/\$/g, '\\$')}\.watch\s*\(`).test(src)) hits.push(`${m[1]}.watch(`);
  }
  const dyn = new RegExp(String.raw`(?:require|import)\(\s*` + FS_MODULE + String.raw`\s*\)\s*\)?\s*\.watch\b`);
  if (dyn.test(src)) hits.push(`require/import(fs).watch`);
  const destructured = new RegExp(String.raw`\{([^}]*)\}\s*=\s*(?:await\s+)?(?:require|import)\(\s*` + FS_MODULE);
  const d = src.match(destructured);
  if (d && d[1].split(',').some((s) => s.trim().split(/\s*:\s*/)[0] === 'watch')) hits.push(`{ watch } = require(fs)`);
  return hits;
}

describe('fs.watch only in the watch host', () => {
  it('recognises every form it claims to', () => {
    expect(findFsWatch(`import { watch } from 'fs'`)).not.toEqual([]);
    expect(findFsWatch(`import { readFileSync, watch as w } from "node:fs"`)).not.toEqual([]);
    expect(findFsWatch(`import { watch } from 'fs/promises'`)).not.toEqual([]);
    expect(findFsWatch(`import fs from 'fs'\nfs.watch(p)`)).not.toEqual([]);
    expect(findFsWatch(`import * as nodeFs from 'node:fs'\nnodeFs.watch(p, cb)`)).not.toEqual([]);
    expect(findFsWatch(`const w = require('fs').watch(p)`)).not.toEqual([]);
    expect(findFsWatch(`const { watch } = require('node:fs')`)).not.toEqual([]);
    expect(findFsWatch(`const { watch } = await import('fs')`)).not.toEqual([]);
    // Not watchers:
    expect(findFsWatch(`import { watchFile, readFileSync } from 'fs'`)).toEqual([]);
    expect(findFsWatch(`import fs from 'fs'\nfs.watchFile(p)`)).toEqual([]);
    expect(findFsWatch(`import { watch } from 'chokidar-like'`)).toEqual([]);
  });

  it('no server source outside src/lib/watchHost.ts calls fs.watch', () => {
    const files = [...walk(join(ROOT, 'src')), ...walk(join(ROOT, 'packages')), join(ROOT, 'server.mjs')];
    const offenders: string[] = [];
    for (const file of files) {
      const rel = relative(ROOT, file).split(sep).join('/');
      if (ALLOWED.has(rel)) continue;
      const hits = findFsWatch(readFileSync(file, 'utf8'));
      if (hits.length) offenders.push(`${rel}: ${hits.join(', ')}`);
    }
    expect(offenders, 'use hostWatch() from src/lib/watchHost.ts instead').toEqual([]);
  });
});
