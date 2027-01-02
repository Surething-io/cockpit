/**
 * Integration test for SnapshotServiceLive — real git, throwaway dirs.
 *
 * Exercises the full loop: baseline → tool commit → listByToolIds → diff,
 * plus skip-on-no-change, .gitignore inheritance, and concurrent-change
 * attribution (file changed alongside the declared one still lands in the
 * same commit).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, writeFile, mkdir, rm, truncate, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect, Layer, ManagedRuntime } from 'effect';
import { SnapshotService } from '@cockpit/effect-services';
import {
  SnapshotServiceLive,
  snapshotRepoDirName,
  notePendingRecord,
  settlePendingRecord,
} from './snapshotLive';

let home: string;
let work: string;
let runtime: ManagedRuntime.ManagedRuntime<SnapshotService, never>;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'cockpit-snap-home-'));
  work = await mkdtemp(join(tmpdir(), 'cockpit-snap-work-'));
  process.env.COCKPIT_HOME = home;
  await mkdir(join(work, 'src'), { recursive: true });
  await writeFile(join(work, '.gitignore'), 'node_modules/\n');
  await writeFile(join(work, 'src', 'a.ts'), 'export const a = 1;\n');
  await mkdir(join(work, 'node_modules', 'x'), { recursive: true });
  await writeFile(join(work, 'node_modules', 'x', 'junk.js'), 'junk\n');
  runtime = ManagedRuntime.make(SnapshotServiceLive as Layer.Layer<SnapshotService>);
});

afterAll(async () => {
  await runtime.dispose();
  delete process.env.COCKPIT_HOME;
  await rm(home, { recursive: true, force: true });
  await rm(work, { recursive: true, force: true });
});

const svc = <A, E>(f: (s: SnapshotService) => Effect.Effect<A, E>) =>
  runtime.runPromise(Effect.flatMap(SnapshotService, f));

describe('SnapshotServiceLive', () => {
  it('repo dir name is basename + 12-hex hash', () => {
    const name = snapshotRepoDirName('/tmp/My Project!');
    expect(name).toMatch(/^My_Project_-[0-9a-f]{12}$/);
  });

  it('baseline commits the initial tree (ignoring .gitignore entries)', async () => {
    const r = await svc((s) => s.baseline(work, 'session-1', 'claude'));
    expect(r.committed).toBe(true);
    // Second baseline with no changes → skip.
    const r2 = await svc((s) => s.baseline(work, 'session-1', 'claude'));
    expect(r2.committed).toBe(false);
  });

  it('records a tool snapshot and finds it by toolId with a correct diff', async () => {
    await writeFile(join(work, 'src', 'a.ts'), 'export const a = 2;\n');
    await writeFile(join(work, 'src', 'b.ts'), 'export const b = 1;\n'); // concurrent change
    await writeFile(join(work, 'node_modules', 'x', 'junk.js'), 'changed junk\n'); // ignored

    const r = await svc((s) =>
      s.record({
        cwd: work,
        sessionKey: 'session-1',
        provider: 'claude',
        toolId: 'toolu_123',
        toolName: 'Edit',
        toolFiles: [join(work, 'src', 'a.ts')],
      })
    );
    expect(r.committed).toBe(true);

    expect(await svc(s => s.changesForPaths(work, ['src/a.ts', 'src/b.ts']))).toEqual([
      { sessionKey: 'session-1', toolId: 'toolu_123', path: 'src/a.ts' },
      { sessionKey: 'session-1', toolId: 'toolu_123', path: 'src/b.ts' },
    ]);
    expect(await svc(s => s.changesForPaths(work, ['src/*.ts']))).toEqual([]);
    const commits = await svc((s) => s.listByToolIds(work, ['toolu_123']));
    expect(commits).toHaveLength(1);
    expect(commits[0].toolName).toBe('Edit');
    expect(commits[0].sessionKey).toBe('session-1');
    expect(commits[0].toolFiles).toEqual(['src/a.ts']);
    expect(commits[0].baseline).toBe(false);

    const diff = await svc((s) => s.diff(work, commits[0].hash));
    const paths = diff.files.map((f) => f.path).sort();
    expect(paths).toEqual(['src/a.ts', 'src/b.ts']); // ignored junk.js absent
    const a = diff.files.find((f) => f.path === 'src/a.ts')!;
    expect(a.status).toBe('modified');
    // A listing carries no text — it is fetched per file, on selection.
    expect(a).toMatchObject({ contentDeferred: true, oldContent: null, newContent: null, additions: 1, deletions: 1 });
    const b = diff.files.find((f) => f.path === 'src/b.ts')!;
    expect(b.status).toBe('added');

    const one = await svc((s) => s.diff(work, commits[0].hash, 'src/a.ts'));
    expect(one.files).toHaveLength(1);
    expect(one.files[0].oldContent).toContain('a = 1');
    expect(one.files[0].newContent).toContain('a = 2');
    expect(one.files[0].contentDeferred).toBeUndefined();
  });

  it('can scope tool-id lookups to one session', async () => {
    await writeFile(join(work, 'src', 'a.ts'), 'export const a = 3;\n');
    const r1 = await svc((s) =>
      s.record({
        cwd: work,
        sessionKey: 'session-1',
        provider: 'codex',
        toolId: 'item_0',
        toolName: 'Bash',
      })
    );
    expect(r1.committed).toBe(true);

    await writeFile(join(work, 'src', 'a.ts'), 'export const a = 4;\n');
    const r2 = await svc((s) =>
      s.record({
        cwd: work,
        sessionKey: 'session-2',
        provider: 'codex',
        toolId: 'item_0',
        toolName: 'Bash',
      })
    );
    expect(r2.committed).toBe(true);

    const all = await svc((s) => s.listByToolIds(work, ['item_0']));
    expect(all).toHaveLength(2);
    const current = await svc((s) => s.listByToolIds(work, ['item_0'], 'session-2'));
    expect(current).toHaveLength(1);
    expect(current[0].sessionKey).toBe('session-2');
  });

  /**
   * The collision session-scoping CANNOT fix. codex keeps one thread id across
   * `codex resume` and restarts its live `item_N` counter every turn (one
   * `codex exec` process per turn), so two turns of the SAME session both emit
   * `item_7`. Before run-scoping, opening the newest turn's file-changes panel
   * listed the older turn's commits as if they belonged to it.
   */
  /**
   * A tool id identifies exactly one call within a session, for every engine.
   * This replaces run-scoping, which existed only because codex's old `exec`
   * transport restarted an `item_N` counter each turn.
   */
  it('returns one commit per tool id within a session', async () => {
    await writeFile(join(work, 'src', 'a.ts'), 'export const a = 5;\n');
    await svc((s) =>
      s.record({ cwd: work, sessionKey: 'codex-thread', provider: 'codex', toolId: 'exec-aaa', toolName: 'Bash' })
    );
    await writeFile(join(work, 'src', 'a.ts'), 'export const a = 6;\n');
    await svc((s) =>
      s.record({ cwd: work, sessionKey: 'codex-thread', provider: 'codex', toolId: 'exec-bbb', toolName: 'Bash' })
    );

    expect(await svc((s) => s.listByToolIds(work, ['exec-aaa'], 'codex-thread'))).toHaveLength(1);
    expect(await svc((s) => s.listByToolIds(work, ['exec-bbb'], 'codex-thread'))).toHaveLength(1);
    expect(await svc((s) => s.listByToolIds(work, ['exec-aaa', 'exec-bbb'], 'codex-thread'))).toHaveLength(2);
  });

  it('skips the snapshot when nothing changed', async () => {
    const r = await svc((s) =>
      s.record({
        cwd: work,
        sessionKey: 'session-1',
        provider: 'claude',
        toolId: 'toolu_456',
        toolName: 'Bash',
      })
    );
    expect(r.committed).toBe(false);
    const commits = await svc((s) => s.listByToolIds(work, ['toolu_456']));
    expect(commits).toHaveLength(0);
  });

  it('records file deletion', async () => {
    await rm(join(work, 'src', 'b.ts'));
    const r = await svc((s) =>
      s.record({
        cwd: work,
        sessionKey: 'session-1',
        provider: 'claude',
        toolId: 'toolu_789',
        toolName: 'Bash',
      })
    );
    expect(r.committed).toBe(true);
    const commits = await svc((s) => s.listByToolIds(work, ['toolu_789']));
    const diff = await svc((s) => s.diff(work, commits[0].hash));
    expect(diff.files).toHaveLength(1);
    expect(diff.files[0].status).toBe('deleted');
    const one = await svc((s) => s.diff(work, commits[0].hash, diff.files[0].path));
    expect(one.files[0].oldContent).toContain('b = 1');
    expect(one.files[0].newContent).toBeNull();
  });

  it('defers every text file in a listing and loads it by exact path in both diff modes', async () => {
    const fixture = await mkdtemp(join(tmpdir(), 'cockpit-snap-large-diff-'));
    const path = 'generated[1].js';
    const largeLine = '漢'.repeat(540_000);
    const before = `// before ${largeLine}\n`;
    const after = `// after ${largeLine}\n`;
    try {
      await writeFile(join(fixture, path), before);
      const baseline = await svc((s) => s.baseline(fixture, 'large-diff', 'claude'));
      await writeFile(join(fixture, path), after);
      await writeFile(join(fixture, 'generated1.js'), '// other changed file\n');
      const recorded = await svc((s) =>
        s.record({ cwd: fixture, sessionKey: 'large-diff', provider: 'claude', toolId: 'large-diff' })
      );
      expect(recorded.committed).toBe(true);

      const listed = await svc((s) => s.diff(fixture, recorded.hash!));
      expect(listed.files.find((file) => file.path === path)).toMatchObject({
        contentDeferred: true,
        oldContent: null,
        newContent: null,
        additions: 1,
        deletions: 1,
      });
      // Small files are deferred too: listings never read contents.
      expect(listed.files.find((file) => file.path === 'generated1.js')).toMatchObject({
        contentDeferred: true,
        newContent: null,
      });

      const results = await runtime.runPromise(
        Effect.all(
          [
            Effect.flatMap(SnapshotService, (s) => s.diff(fixture, recorded.hash!, path)),
            Effect.flatMap(SnapshotService, (s) => s.rangeDiff(fixture, baseline.hash!, recorded.hash!, path)),
          ],
          { concurrency: 'unbounded' }
        )
      );
      for (const diff of results) {
        expect(diff.files.map((file) => file.path)).toEqual([path]);
        expect(diff.files[0].oldContent === before).toBe(true);
        expect(diff.files[0].newContent === after).toBe(true);
        expect(diff.files[0].contentDeferred).toBeUndefined();
      }
    } finally {
      await rm(fixture, { recursive: true, force: true });
    }
  });

  it('flags a changed image and serves both sides byte-exact via blob()', async () => {
    // Two 1x1 PNGs (different pixel), so the change is a real binary modify.
    const pngOld = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    const pngNew = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    );
    await writeFile(join(work, 'og.png'), pngOld);
    await svc((s) =>
      s.record({ cwd: work, sessionKey: 'session-1', provider: 'claude', toolId: 'toolu_img_a', toolName: 'Write' })
    );
    await writeFile(join(work, 'og.png'), pngNew);
    // An SVG changed in the same commit must NOT be treated as an image: it is
    // text, so its line diff is strictly more useful than two rendered copies.
    await writeFile(join(work, 'icon.svg'), '<svg viewBox="0 0 1 1"></svg>\n');
    await svc((s) =>
      s.record({ cwd: work, sessionKey: 'session-1', provider: 'claude', toolId: 'toolu_img_b', toolName: 'Write' })
    );

    const commits = await svc((s) => s.listByToolIds(work, ['toolu_img_b']));
    const diff = await svc((s) => s.diff(work, commits[0].hash));
    const png = diff.files.find((f) => f.path === 'og.png')!;
    expect(png.status).toBe('modified');
    expect(png.isImage).toBe(true);
    expect(png.oldContent).toBeNull();
    expect(png.oldRev).toBe(commits[0].parent);
    expect(png.newRev).toBe(commits[0].hash);

    const svg = diff.files.find((f) => f.path === 'icon.svg')!;
    expect(svg.isImage).toBeUndefined();
    // Text, so deferred like any other text file rather than treated as binary.
    expect(svg.binary).toBe(false);
    expect(svg.contentDeferred).toBe(true);
    const svgOne = await svc((s) => s.diff(work, commits[0].hash, 'icon.svg'));
    expect(svgOne.files[0].newContent).toContain('<svg');

    const before = await svc((s) => s.blob(work, png.oldRev!, 'og.png'));
    const after = await svc((s) => s.blob(work, png.newRev!, 'og.png'));
    expect(Buffer.from(before).equals(pngOld)).toBe(true);
    expect(Buffer.from(after).equals(pngNew)).toBe(true);
  });

  it('blob() refuses non-images and paths escaping the repo', async () => {
    const commits = await svc((s) => s.listByToolIds(work, ['toolu_img_b']));
    const rev = commits[0].hash;
    await expect(
      runtime.runPromise(Effect.flatMap(SnapshotService, (s) => s.blob(work, rev, 'src/a.ts')))
    ).rejects.toThrow();
    await expect(
      runtime.runPromise(Effect.flatMap(SnapshotService, (s) => s.blob(work, rev, '../secrets/og.png')))
    ).rejects.toThrow();
    await expect(
      runtime.runPromise(Effect.flatMap(SnapshotService, (s) => s.blob(work, 'snap/2020-01-01', 'og.png')))
    ).rejects.toThrow();
  });

  it('listByToolIds on an unknown cwd returns empty', async () => {
    const commits = await svc((s) => s.listByToolIds('/nonexistent/dir', ['x']));
    expect(commits).toEqual([]);
  });

  it('excludes an oversize file inside a NEW untracked directory (-uall)', async () => {
    // Sparse 3MB file (over the 2MB default cap) + a small sibling in a fresh dir.
    await mkdir(join(work, 'bigdir'), { recursive: true });
    await writeFile(join(work, 'bigdir', 'big.bin'), '');
    await truncate(join(work, 'bigdir', 'big.bin'), 3 * 1024 * 1024);
    await writeFile(join(work, 'bigdir', 'small.txt'), 'small\n');

    const r = await svc((s) =>
      s.record({
        cwd: work,
        sessionKey: 'session-1',
        provider: 'claude',
        toolId: 'toolu_bigdir',
        toolName: 'Bash',
      })
    );
    expect(r.committed).toBe(true);
    const commits = await svc((s) => s.listByToolIds(work, ['toolu_bigdir']));
    const diff = await svc((s) => s.diff(work, commits[0].hash));
    const paths = diff.files.map((f) => f.path);
    expect(paths).toContain('bigdir/small.txt');
    expect(paths).not.toContain('bigdir/big.bin');
  });

  it('early-skips when the only pending change is a resident oversize file', async () => {
    // big.bin is still untracked from the previous test — with no other
    // changes the record must skip without attempting an empty commit.
    const r = await svc((s) =>
      s.record({
        cwd: work,
        sessionKey: 'session-1',
        provider: 'claude',
        toolId: 'toolu_resident',
        toolName: 'Bash',
      })
    );
    expect(r.committed).toBe(false);
    const commits = await svc((s) => s.listByToolIds(work, ['toolu_resident']));
    expect(commits).toHaveLength(0);
  });

  it('cleanup deletes day branches older than the retention window and gc-reclaims them', async () => {
    // Fabricate an "expired" day branch pointing at today's tip.
    const repoDir = join(home, 'snapshots', snapshotRepoDirName(work));
    const git = (args: string[]) =>
      new Promise<string>((resolve, reject) => {
        execFile('git', args, { env: { ...process.env, GIT_DIR: repoDir } }, (err, stdout, stderr) =>
          err ? reject(new Error(stderr)) : resolve(stdout)
        );
      });
    const head = (await git(['rev-parse', 'HEAD'])).trim();
    await git(['branch', 'snap/2026-01-01', head]);

    await svc((s) => s.cleanup);

    const branches = (await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/snap/'])).trim().split('\n');
    expect(branches).not.toContain('snap/2026-01-01');
    expect(branches.length).toBeGreaterThan(0); // today's branch retained
    // Repo itself retained (lastSnapshotAt is fresh).
    expect(existsSync(join(repoDir, 'HEAD'))).toBe(true);
  });

  it('cleanup removes a whole repo after 30 days of inactivity', async () => {
    const work3 = await mkdtemp(join(tmpdir(), 'cockpit-snap-ttl-'));
    await writeFile(join(work3, 'a.txt'), 'x\n');
    const r = await svc((s) => s.baseline(work3, 'session-ttl', 'claude'));
    expect(r.committed).toBe(true);

    const repoDir = join(home, 'snapshots', snapshotRepoDirName(work3));
    const metaPath = join(repoDir, 'meta.json');
    const meta = JSON.parse(await readFile(metaPath, 'utf8'));
    meta.lastSnapshotAt = Date.now() - 31 * 24 * 3600 * 1000;
    await writeFile(metaPath, JSON.stringify(meta));

    await svc((s) => s.cleanup);
    expect(existsSync(repoDir)).toBe(false);
    await rm(work3, { recursive: true, force: true });
  });

  it('cleanup keeps a recent repo whose project directory no longer exists', async () => {
    // Retention is by age only: a missing project dir (unmounted drive, renamed or
    // mistakenly deleted folder) is when the history is needed. See
    // constraints/snapshot-retention-by-age-only.test.ts.
    const work4 = await mkdtemp(join(tmpdir(), 'cockpit-snap-gone-'));
    await writeFile(join(work4, 'a.txt'), 'x\n');
    await svc((s) => s.baseline(work4, 'session-gone', 'claude'));
    const repoDir = join(home, 'snapshots', snapshotRepoDirName(work4));
    expect(existsSync(repoDir)).toBe(true);

    await rm(work4, { recursive: true, force: true }); // project dir gone
    await svc((s) => s.cleanup);
    expect(existsSync(repoDir)).toBe(true);
  });

  it('uses the tool description as the commit subject when no files are declared', async () => {
    await writeFile(join(work, 'src', 'detail.txt'), 'd1\n');
    const r = await svc((s) =>
      s.record({
        cwd: work,
        sessionKey: 'session-1',
        provider: 'claude',
        toolId: 'toolu_detail',
        toolName: 'Bash',
        toolDetail: 'Install project\ndependencies', // newline must be stripped
      })
    );
    expect(r.committed).toBe(true);
    const commits = await svc((s) => s.listByToolIds(work, ['toolu_detail']));
    expect(commits[0].subject).toBe('[Bash] Install project dependencies');

    // Long raw command falls back truncated to 80 chars.
    await writeFile(join(work, 'src', 'detail.txt'), 'd2\n');
    const long = 'x'.repeat(200);
    await svc((s) =>
      s.record({
        cwd: work,
        sessionKey: 'session-1',
        provider: 'claude',
        toolId: 'toolu_detail2',
        toolName: 'Bash',
        toolDetail: long,
      })
    );
    const c2 = await svc((s) => s.listByToolIds(work, ['toolu_detail2']));
    expect(c2[0].subject.length).toBeLessThanOrEqual(80);
    expect(c2[0].subject.startsWith('[Bash] xxx')).toBe(true);
  });

  it('baseline yields to a pending tool record for the same cwd', async () => {
    await writeFile(join(work, 'src', 'yield.ts'), 'export const y = 1;\n');
    notePendingRecord(work);
    const skipped = await svc((s) => s.baseline(work, 'session-1', 'claude'));
    expect(skipped.committed).toBe(false); // baseline stepped aside
    settlePendingRecord(work);
    // The pending record then captures the change under its own toolId.
    const r = await svc((s) =>
      s.record({ cwd: work, sessionKey: 'session-1', provider: 'claude', toolId: 'toolu_yield', toolName: 'Bash' })
    );
    expect(r.committed).toBe(true);
    const commits = await svc((s) => s.listByToolIds(work, ['toolu_yield']));
    expect(commits).toHaveLength(1);
  });

  it('cleanup repoints HEAD and deletes an expired branch HEAD was on', async () => {
    const repoDir = join(home, 'snapshots', snapshotRepoDirName(work));
    const git = (args: string[]) =>
      new Promise<string>((resolve, reject) => {
        execFile('git', args, { env: { ...process.env, GIT_DIR: repoDir } }, (err, stdout, stderr) =>
          err ? reject(new Error(stderr)) : resolve(stdout)
        );
      });
    const head = (await git(['rev-parse', 'HEAD'])).trim();
    await git(['branch', 'snap/2026-02-02', head]);
    await git(['symbolic-ref', 'HEAD', 'refs/heads/snap/2026-02-02']); // dormant-project shape

    await svc((s) => s.cleanup);

    const branches = (await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/snap/'])).trim().split('\n');
    expect(branches).not.toContain('snap/2026-02-02'); // deleted despite HEAD
    const newHead = (await git(['symbolic-ref', 'HEAD'])).trim();
    expect(newHead).toMatch(/^refs\/heads\/snap\/\d{4}-\d{2}-\d{2}$/);
  });

  it('cleanup keeps a repo whose meta.json is corrupt (torn write)', async () => {
    const workC = await mkdtemp(join(tmpdir(), 'cockpit-snap-corrupt-'));
    await writeFile(join(workC, 'a.txt'), 'x\n');
    await svc((s) => s.baseline(workC, 'session-c', 'claude'));
    const repoDir = join(home, 'snapshots', snapshotRepoDirName(workC));
    await writeFile(join(repoDir, 'meta.json'), '{"cwd": "/tr'); // torn JSON

    await svc((s) => s.cleanup);
    expect(existsSync(join(repoDir, 'HEAD'))).toBe(true); // NOT deleted
    await rm(workC, { recursive: true, force: true });
    await rm(repoDir, { recursive: true, force: true });
  });

  it('cleanup removes a debris dir without HEAD', async () => {
    const debris = join(home, 'snapshots', 'debris-000000000000');
    await mkdir(debris, { recursive: true });
    await writeFile(join(debris, 'meta.json'), '{}');
    await svc((s) => s.cleanup);
    expect(existsSync(debris)).toBe(false);
  });

  it('skips the snapshot when total changed bytes exceed the runaway guard', async () => {
    // Fresh work dir; 600 sparse 2MB files (exactly at the per-file cap, so
    // they count toward the total) → 1.2GB logical > 1GB guard.
    const work2 = await mkdtemp(join(tmpdir(), 'cockpit-snap-guard-'));
    await mkdir(join(work2, 'data'), { recursive: true });
    for (let i = 0; i < 600; i++) {
      const p = join(work2, 'data', `f${i}.bin`);
      await writeFile(p, '');
      await truncate(p, 2 * 1024 * 1024);
    }
    const r = await svc((s) => s.baseline(work2, 'session-guard', 'claude'));
    expect(r.committed).toBe(false);
    // Guard trip is remembered (backoff): meta records it, and the next
    // attempt short-circuits without re-paying the full-tree scan.
    const repoDir = join(home, 'snapshots', snapshotRepoDirName(work2));
    const meta = JSON.parse(await readFile(join(repoDir, 'meta.json'), 'utf8'));
    expect(typeof meta.guardTrippedAt).toBe('number');
    // Small enough to commit now, so only an attempt that does not look leaves it out.
    await rm(join(work2, 'data'), { recursive: true });
    await writeFile(join(work2, 'small.txt'), 'x');
    const r2 = await svc((s) =>
      s.record({ cwd: work2, sessionKey: 'session-guard', provider: 'claude', toolId: 'toolu_g', toolName: 'Bash' })
    );
    expect(r2.committed).toBe(false);
    await rm(work2, { recursive: true, force: true });
  });
});

describe('SnapshotServiceLive mark / restore', () => {
  let w: string;

  beforeAll(async () => {
    w = await mkdtemp(join(tmpdir(), 'cockpit-snap-mark-'));
    await mkdir(join(w, 'src'), { recursive: true });
    await writeFile(join(w, 'src', 'keep.ts'), 'export const keep = 1;\n');
    await writeFile(join(w, 'src', 'edit.ts'), 'export const edit = 1;\n');
    await writeFile(join(w, 'src', 'gone.ts'), 'export const gone = 1;\n');
    await svc((s) => s.baseline(w, 'session-m', 'claude'));
  });

  afterAll(async () => {
    await rm(w, { recursive: true, force: true });
  });

  it('a mark captures pending work and returns HEAD when nothing is pending', async () => {
    // The engineer's own uncommitted work, never seen by a tool record.
    await writeFile(join(w, 'src', 'theirs.ts'), 'export const theirs = 1;\n');
    const m1 = await svc((s) => s.mark(w, 'rf fix start'));
    expect(m1.hash).toMatch(/^[0-9a-f]{40}$/);
    const m2 = await svc((s) => s.mark(w, 'again'));
    expect(m2.hash).toBe(m1.hash);
  });

  it('diff between two marks is exactly the edits made in between', async () => {
    const m1 = (await svc((s) => s.mark(w, 'before'))).hash!;
    await writeFile(join(w, 'src', 'edit.ts'), 'export const edit = 2;\n');
    await rm(join(w, 'src', 'gone.ts'));
    await writeFile(join(w, 'src', 'new.ts'), 'export const fresh = 1;\n');
    const m2 = (await svc((s) => s.mark(w, 'after'))).hash!;
    const d = await svc((s) => s.rangeDiff(w, m1, m2));
    expect(d.files.map((f) => `${f.status} ${f.path}`).sort()).toEqual([
      'added src/new.ts',
      'deleted src/gone.ts',
      'modified src/edit.ts',
    ]);
    // Put the tree back for the next test.
    const r = await svc((s) => s.restore(w, m1));
    expect(r.restored.map((x) => `${x.action} ${x.path}`).sort()).toEqual([
      'deleted src/new.ts',
      'rewritten src/edit.ts',
      'rewritten src/gone.ts',
    ]);
    expect(await readFile(join(w, 'src', 'edit.ts'), 'utf8')).toBe('export const edit = 1;\n');
    expect(await readFile(join(w, 'src', 'gone.ts'), 'utf8')).toBe('export const gone = 1;\n');
    expect(existsSync(join(w, 'src', 'new.ts'))).toBe(false);
    // The engineer's pre-mark work is untouched.
    expect(await readFile(join(w, 'src', 'theirs.ts'), 'utf8')).toBe('export const theirs = 1;\n');
    // The restore is itself recorded: nothing left between base and the new head.
    const after = await svc((s) => s.rangeDiff(w, m1, r.head!));
    expect(after.files).toEqual([]);
  });

  it('restore limited to files leaves other changes in place, including uncommitted ones', async () => {
    const m1 = (await svc((s) => s.mark(w, 'before'))).hash!;
    await writeFile(join(w, 'src', 'edit.ts'), 'export const edit = 3;\n');
    await writeFile(join(w, 'src', 'keep.ts'), 'export const keep = 2;\n'); // someone else's edit
    const edited = await readFile(join(w, 'src/edit.ts'), 'utf8');
    const r = await svc((s) => s.restore(w, m1, ['src/edit.ts']));
    await svc((s) => s.restore(w, r.before, ['src/edit.ts']));
    expect(await readFile(join(w, 'src/edit.ts'), 'utf8'), 'restoring from `before` undoes it').toBe(edited);
    await svc((s) => s.restore(w, m1, ['src/edit.ts']));
    expect(r.restored).toEqual([{ path: 'src/edit.ts', action: 'rewritten' }]);
    expect(await readFile(join(w, 'src', 'edit.ts'), 'utf8')).toBe('export const edit = 1;\n');
    expect(await readFile(join(w, 'src', 'keep.ts'), 'utf8')).toBe('export const keep = 2;\n');
  });

  it('restore rejects a bad base and paths escaping the tree', async () => {
    await expect(svc((s) => s.restore(w, 'not-a-hash'))).rejects.toThrow();
    await expect(svc((s) => s.restore(w, 'deadbeef'))).rejects.toThrow();
    const m = (await svc((s) => s.mark(w, 'x'))).hash!;
    await expect(svc((s) => s.restore(w, m, ['../etc/passwd']))).rejects.toThrow();
  });

  it('a mark waits for a queued tool record instead of sweeping its changes', async () => {
    await writeFile(join(w, 'src', 'edit.ts'), 'export const edit = 4;\n');
    notePendingRecord(w);
    const marking = svc((s) => s.mark(w, 'during record'));
    await Effect.runPromise(Effect.sleep('150 millis'));
    const rec = await svc((s) =>
      s.record({ cwd: w, sessionKey: 'session-m', provider: 'claude', toolId: 'toolu_m1', toolName: 'Edit' })
    );
    settlePendingRecord(w);
    expect(rec.committed).toBe(true);
    expect((await marking).hash).toBe(rec.hash);
  });
});
