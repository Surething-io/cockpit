import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WATCH_LIVE_MS } from '../../constraints/watchLive';
import { hostWatch, watchHost, type HostWatcher, type WatchError } from './watchHost';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until(pred: () => boolean, ms = 3000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (pred()) return true;
    await sleep(20);
  }
  return pred();
}

/** Write `file` until the watch reports it: one write would test how fast a watch goes live. */
async function writeUntil(file: string, pred: () => boolean): Promise<boolean> {
  for (const end = Date.now() + WATCH_LIVE_MS; Date.now() < end;) {
    writeFileSync(file, String(Date.now()));
    if (await until(pred, 500)) return true;
  }
  return false;
}

describe('watchHost', { timeout: 2 * WATCH_LIVE_MS }, () => {
  let dir: string;
  const handles: HostWatcher[] = [];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'watch-host-'));
  });
  afterEach(() => {
    for (const h of handles.splice(0)) h.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('delivers change events for a watched directory', async () => {
    const seen: Array<string | null> = [];
    handles.push(hostWatch(dir, {}, (_type, filename) => seen.push(filename)));
    await sleep(150);
    expect(await writeUntil(join(dir, 'a.txt'), () => seen.includes('a.txt'))).toBe(true);
  });

  it('reports a missing path through the error listener instead of throwing', async () => {
    let err: WatchError | null = null;
    const h = hostWatch(join(dir, 'missing'), {}, () => {}).on('error', (e) => { err = e; });
    handles.push(h);
    expect(await until(() => err !== null)).toBe(true);
    expect(err!.code).toBe('ENOENT');
  });

  it('stops delivering events once closed, and close is immediate', async () => {
    let count = 0;
    const h = hostWatch(dir, {}, () => { count++; });
    const before = watchHost.size;
    await sleep(150);
    // FSEvents may replay the temp dir's own creation right after start; only
    // events after close() matter.
    const atClose = count;
    const t = performance.now();
    h.close();
    h.close();
    expect(performance.now() - t).toBeLessThan(20);
    expect(watchHost.size).toBe(before - 1);
    writeFileSync(join(dir, 'b.txt'), 'x');
    await sleep(300);
    expect(count).toBe(atClose);
  });

  it('re-registers live watchers after the worker dies', async () => {
    const seen: Array<string | null> = [];
    handles.push(hostWatch(dir, {}, (_type, filename) => seen.push(filename)));
    await sleep(150);
    await watchHost.terminateWorkerForTest();
    // Respawn waits ~1 s, then replays registrations.
    await sleep(1500);
    expect(await writeUntil(join(dir, 'after-crash.txt'), () => seen.includes('after-crash.txt'))).toBe(true);
  });

  it('re-subscribing a just-closed path reuses the native watcher (no worker round trip)', async () => {
    const first = hostWatch(dir, { recursive: true }, () => {});
    await sleep(150);
    const before = watchHost.postedForTest();
    first.close();
    const seen: Array<string | null> = [];
    handles.push(hostWatch(dir, { recursive: true }, (_t, f) => seen.push(f)));
    expect(watchHost.postedForTest()).toEqual(before);
    expect(await writeUntil(join(dir, 'reused.txt'), () => seen.includes('reused.txt'))).toBe(true);
  });

  it('shares one native watcher between handles on the same path', async () => {
    const before = watchHost.postedForTest();
    const a: string[] = [];
    const b: string[] = [];
    handles.push(hostWatch(dir, {}, (_t, f) => a.push(String(f))));
    handles.push(hostWatch(dir, {}, (_t, f) => b.push(String(f))));
    expect(watchHost.postedForTest().watch - before.watch).toBe(1);
    await sleep(150);
    expect(await writeUntil(join(dir, 'shared.txt'), () => a.includes('shared.txt') && b.includes('shared.txt'))).toBe(true);
  });

  it('closes the native watcher once the linger period passes unused', async () => {
    watchHost.setLingerMsForTest(100);
    try {
      const h = hostWatch(dir, {}, () => {});
      await sleep(50);
      const before = watchHost.postedForTest();
      h.close();
      expect(watchHost.postedForTest().unwatch).toBe(before.unwatch);
      await sleep(250);
      expect(watchHost.postedForTest().unwatch).toBe(before.unwatch + 1);
    } finally {
      watchHost.setLingerMsForTest(undefined);
    }
  });

  it('an unshared watch gets its own native watcher and closes at once', async () => {
    const before = watchHost.postedForTest();
    const shared = hostWatch(dir, {}, () => {});
    const own = hostWatch(dir, { shared: false }, () => {});
    expect(watchHost.postedForTest().watch - before.watch).toBe(2);
    own.close();
    expect(watchHost.postedForTest().unwatch - before.unwatch).toBe(1);
    handles.push(shared);
  });
});
