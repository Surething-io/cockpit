/**
 * Contract — a snapshot is a baseline shift exactly when the project's HEAD
 * history changed, since the parent snapshot, by commits this window did not
 * make.
 *
 * Real git on both sides: a project repository with an `upstream` branch of
 * old commits (someone else's work), the real SnapshotServiceLive, and random
 * sequences of what an agent does — edit, commit, amend, switch, pull
 * (merge), rebase, reset --hard — with snapshots taken at random points (any
 * call's snapshot, read-only or not, takes in whatever changed).
 *
 * The judge works from commit identity, not timestamps: it tracks every
 * commit the window itself created, and asks git which commits entered and
 * left HEAD's history between the parent snapshot and this one:
 *
 *   shift ⇔ a commit entered that the window did not create
 *         ∨ commits left and none entered
 *
 * (an amend or rebase of the agent's own commits — leave + own enter — is
 * not a shift). Amending a commit that came from elsewhere makes it "own" by
 * this definition — registered, like every rewrite of history.
 *
 * Skipped (and counted, so the test still proves it explored the space): the
 * samples whose foreign commits are all NO older than the previous scan. The
 * implementation dates commits, and cannot tell those from its own — a
 * registered limit (someone committing seconds before the agent switches or
 * rebases onto it), and the same blind spot covers an own commit from the
 * previous window made in that window's scan second.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect, Layer, ManagedRuntime } from 'effect';
import { SnapshotService } from '@cockpit/effect-services';
import { SnapshotServiceLive, snapshotRepoDirName } from './snapshotLive';

let home: string;
let runtime: ManagedRuntime.ManagedRuntime<SnapshotService, never>;

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), 'cockpit-head-home-'));
  process.env.COCKPIT_HOME = home;
  runtime = ManagedRuntime.make(SnapshotServiceLive as Layer.Layer<SnapshotService>);
});

afterAll(async () => {
  await runtime.dispose();
  delete process.env.COCKPIT_HOME;
  rmSync(home, { recursive: true, force: true });
});

const svc = <A, E>(f: (s: SnapshotService) => Effect.Effect<A, E>) =>
  runtime.runPromise(Effect.flatMap(SnapshotService, f));

const OLD = '@1000000000 +0000';

function git(cwd: string, args: string[], old = false): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_DIR: undefined,
      GIT_WORK_TREE: undefined,
      GIT_INDEX_FILE: undefined,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@t',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@t',
      ...(old ? { GIT_AUTHOR_DATE: OLD, GIT_COMMITTER_DATE: OLD } : {}),
    } as unknown as NodeJS.ProcessEnv,
  }).trim();
}

/** main: one old commit. upstream: three more old commits on top of it. */
function makeProject(): string {
  const cwd = mkdtempSync(join(tmpdir(), 'cockpit-head-proj-'));
  git(cwd, ['init', '-q', '-b', 'main']);
  writeFileSync(join(cwd, 'base.txt'), 'base\n');
  git(cwd, ['add', '-A']);
  git(cwd, ['commit', '-q', '-m', 'base'], true);
  git(cwd, ['switch', '-q', '-c', 'upstream']);
  for (let i = 0; i < 3; i++) {
    writeFileSync(join(cwd, `up${i}.txt`), `up ${i}\n`);
    git(cwd, ['add', '-A']);
    git(cwd, ['commit', '-q', '-m', `up ${i}`], true);
  }
  git(cwd, ['switch', '-q', 'main']);
  return cwd;
}

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

const history = (cwd: string): Set<string> => new Set(git(cwd, ['rev-list', 'HEAD']).split('\n').filter(Boolean));

type Op = 'edit' | 'commit' | 'amend' | 'switch' | 'pull' | 'rebase' | 'reset' | 'foreign';
const OPS: Op[] = ['edit', 'edit', 'commit', 'amend', 'switch', 'pull', 'rebase', 'reset', 'foreign'];

/** Someone else commits to `upstream` RIGHT NOW (another terminal, another
 *  session) without touching this worktree — a fresh commit whose date says
 *  nothing about whose it is. Built with plumbing on a private index. */
function foreignCommit(cwd: string, n: number): void {
  const index = join(cwd, '.git', `foreign-index-${n}`);
  const env = { ...process.env, GIT_INDEX_FILE: index, GIT_AUTHOR_NAME: 'x', GIT_AUTHOR_EMAIL: 'x@x', GIT_COMMITTER_NAME: 'x', GIT_COMMITTER_EMAIL: 'x@x' } as unknown as NodeJS.ProcessEnv;
  const run = (args: string[], input?: string) => execFileSync('git', args, { cwd, env, encoding: 'utf8', input }).trim();
  run(['read-tree', 'upstream']);
  const blob = run(['hash-object', '-w', '--stdin'], `foreign ${n}\n`);
  run(['update-index', '--add', '--cacheinfo', `100644,${blob},fresh${n}.txt`]);
  const tree = run(['write-tree']);
  const commit = run(['commit-tree', tree, '-p', 'upstream', '-m', `foreign ${n}`]);
  run(['update-ref', 'refs/heads/upstream', commit]);
  rmSync(index, { force: true });
}

/** Every commit object reachable from any ref — what exists right now. */
const allCommits = (cwd: string): Set<string> =>
  new Set(git(cwd, ['rev-list', '--all']).split('\n').filter(Boolean));

/** Apply `op`; return the commits it created — by identity: objects that did
 *  not exist before it (a commit, an amend, a merge commit, rebase replays;
 *  never a pre-existing commit a fast-forward merely moves HEAD onto). */
function apply(cwd: string, op: Op, n: number): string[] {
  const existed = allCommits(cwd);
  const branch = git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const tryGit = (args: string[]) => {
    try { git(cwd, args); } catch { try { git(cwd, ['rebase', '--abort']); } catch { /* none */ } try { git(cwd, ['merge', '--abort']); } catch { /* none */ } }
  };
  switch (op) {
    case 'edit':
      writeFileSync(join(cwd, `own${n}.txt`), `own ${n}\n`);
      break;
    case 'commit':
      writeFileSync(join(cwd, `c${n}.txt`), `c ${n}\n`);
      git(cwd, ['add', '-A']);
      git(cwd, ['commit', '-q', '-m', `own ${n}`]);
      break;
    case 'amend':
      git(cwd, ['add', '-A']);
      git(cwd, ['commit', '-q', '--amend', '--allow-empty', '-m', `amended ${n}`]);
      break;
    case 'switch':
      git(cwd, ['add', '-A']);
      git(cwd, ['stash', '-q', '--include-untracked']);
      tryGit(['switch', '-q', branch === 'main' ? 'upstream' : 'main']);
      break;
    case 'pull':
      if (branch !== 'upstream') tryGit(['merge', '-q', '--no-edit', 'upstream']);
      break;
    case 'rebase':
      if (branch === 'upstream') break;
      git(cwd, ['add', '-A']);
      try { git(cwd, ['commit', '-q', '-m', `wip ${n}`]); } catch { /* nothing to commit */ }
      tryGit(['rebase', '-q', 'upstream']);
      break;
    case 'reset':
      tryGit(['reset', '-q', '--hard', 'HEAD~1']);
      break;
    case 'foreign':
      foreignCommit(cwd, n);
      // Not the agent's: nothing it created.
      return [];
  }
  return [...allCommits(cwd)].filter((c) => !existed.has(c));
}

describe('baseline shift observed from the project HEAD', () => {
  it('flags exactly the snapshots whose window changed HEAD history by foreign commits', async () => {
    const rand = rng(3);
    const failures: string[] = [];
    let snapshotsSeen = 0;
    let shiftsSeen = 0;
    let skipped = 0;
    for (let trial = 0; trial < 6; trial++) {
      const cwd = makeProject();
      await svc((s) => s.baseline(cwd, 's', 'codex'));
      let windowStartHistory = history(cwd);
      let ownInWindow = new Set<string>();
      let prevScanSecond = Math.floor(Date.now() / 1000);
      const log: string[] = [];
      for (let step = 0; step < 14; step++) {
        const op = OPS[Math.floor(rand() * OPS.length)];
        for (const sha of apply(cwd, op, step)) ownInWindow.add(sha);
        log.push(op);
        if (rand() < 0.5) continue;
        // Some call's snapshot — any call, it takes in whatever changed.
        const toolId = `t${trial}-${step}`;
        writeFileSync(join(cwd, `mark${step}.txt`), 'x\n'); // so the snapshot commits
        const scanSecond = Math.floor(Date.now() / 1000);
        const r = await svc((s) => s.record({ cwd, sessionKey: 's', provider: 'codex', toolId, toolName: 'Bash' }));
        if (!r.committed) continue;
        const now = history(cwd);
        const entered = [...now].filter((c) => !windowStartHistory.has(c));
        const left = [...windowStartHistory].filter((c) => !now.has(c));
        const foreign = entered.filter((c) => !ownInWindow.has(c));
        const expected = foreign.length > 0 || (entered.length === 0 && left.length > 0);
        const committedAt = (c: string) => Number(git(cwd, ['log', '-1', '--format=%ct', c]));
        const undecidable = foreign.length > 0 && foreign.every((c) => committedAt(c) >= prevScanSecond);
        const [commit] = await svc((s) => s.listByToolIds(cwd, [toolId]));
        if (undecidable) {
          skipped++;
        } else {
          snapshotsSeen++;
          if (expected) shiftsSeen++;
          if (commit.baselineShift !== expected) {
            const desc = (c: string) => `${c.slice(0, 7)}@${committedAt(c)}${ownInWindow.has(c) ? '(own)' : ''}`;
            failures.push(
              `trial ${trial} step ${step}: expected ${expected}, got ${commit.baselineShift}; ops ${log.join(' ')}; ` +
                `entered [${entered.map(desc).join(' ')}] left [${left.map(desc).join(' ')}] prevScan ${prevScanSecond}; ` +
                `reflog ${git(cwd, ['log', '-g', '-n', '8', '--format=%h %gs', 'HEAD']).split('\n').join(' | ')}`,
            );
          }
        }
        windowStartHistory = now;
        ownInWindow = new Set();
        prevScanSecond = scanSecond;
        log.length = 0;
      }
      rmSync(cwd, { recursive: true, force: true });
    }
    // The space was actually explored, both ways.
    expect(snapshotsSeen).toBeGreaterThan(20);
    expect(shiftsSeen).toBeGreaterThan(5);
    expect(snapshotsSeen - shiftsSeen).toBeGreaterThan(5);
    expect(skipped).toBeLessThan(snapshotsSeen / 2);
    expect(failures.slice(0, 8).join('\n'), `${failures.length} wrong`).toBe('');
  }, 300_000);

  it('does not flag an interactive-style rebase of the agent\'s own commits', async () => {
    const cwd = makeProject();
    await svc((s) => s.baseline(cwd, 's', 'codex'));
    for (const f of ['a', 'b']) {
      writeFileSync(join(cwd, `${f}.txt`), `${f}\n`);
      git(cwd, ['add', '-A']);
      git(cwd, ['commit', '-q', '-m', f]);
    }
    // Replays its own two commits onto the same base: (start) checks out an
    // ANCESTOR, which brings nothing in.
    git(cwd, ['rebase', '-q', '--force-rebase', 'HEAD~2']);
    await svc((s) => s.record({ cwd, sessionKey: 's', provider: 'codex', toolId: 'own-rebase', toolName: 'Bash' }));
    const [commit] = await svc((s) => s.listByToolIds(cwd, ['own-rebase']));
    expect(commit.baselineShift).toBe(false);
    rmSync(cwd, { recursive: true, force: true });
  });

  it('does not flag creating a branch and committing on it', async () => {
    // `git switch -c` writes a checkout entry but moves nothing.
    const cwd = makeProject();
    await svc((s) => s.baseline(cwd, 's', 'codex'));
    git(cwd, ['switch', '-q', '-c', 'feature']);
    writeFileSync(join(cwd, 'work.txt'), 'work\n');
    git(cwd, ['add', '-A']);
    git(cwd, ['commit', '-q', '-m', 'work']);
    writeFileSync(join(cwd, 'more.txt'), 'more\n');
    await svc((s) => s.record({ cwd, sessionKey: 's', provider: 'codex', toolId: 'feature-work', toolName: 'Bash' }));
    const [commit] = await svc((s) => s.listByToolIds(cwd, ['feature-work']));
    expect(commit.baselineShift).toBe(false);
    rmSync(cwd, { recursive: true, force: true });
  });

  it('flags incoming files no later than the next snapshot when a switch lands mid-scan (review r4 #2)', async () => {
    // One switch fired at a random moment while snapshots run back to back.
    // The snapshot that took the incoming files in must be flagged — or, when
    // the scan fell in the sliver between git writing files and moving HEAD
    // (registered: no lock is held then), the very next one.
    const { spawn } = await import('node:child_process');
    const rand = rng(17);
    const leaks: string[] = [];
    for (let trial = 0; trial < 8; trial++) {
      const cwd = makeProject();
      await svc((s) => s.baseline(cwd, 's', 'codex'));
      const delay = Math.floor(rand() * 120);
      // Delay in-process and spawn git directly: no /bin/sh on Windows.
      const exited = Effect.runPromise(Effect.sleep(delay)).then(() => new Promise((r) => {
        const switcher = spawn('git', ['switch', '-q', 'upstream'], {
          cwd,
          env: { ...process.env, GIT_DIR: undefined } as unknown as NodeJS.ProcessEnv,
          stdio: 'ignore',
        });
        switcher.on('close', r);
        switcher.on('error', r);
      }));
      const flags: Array<{ id: string; incoming: boolean; shift: boolean | null }> = [];
      for (let i = 0; i < 8; i++) {
        writeFileSync(join(cwd, `own${i}.txt`), `${i}\n`);
        const toolId = `race-${trial}-${i}`;
        const r = await svc((s) => s.record({ cwd, sessionKey: 's', provider: 'codex', toolId, toolName: 'Bash' })).catch(() => null);
        if (!r?.committed) continue;
        const [commit] = await svc((s) => s.listByToolIds(cwd, [toolId]));
        const diff = await svc((s) => s.diff(cwd, commit.hash));
        flags.push({ id: toolId, incoming: diff.files.some((f) => /^up\d\.txt$/.test(f.path)), shift: commit.baselineShift });
      }
      await exited;
      const first = flags.findIndex((f) => f.incoming);
      if (first >= 0 && flags[first].shift !== true && flags[first + 1]?.shift !== true) leaks.push(flags[first].id);
      rmSync(cwd, { recursive: true, force: true });
    }
    expect(leaks).toEqual([]);
  }, 120_000);

  it('carries the HEAD mark across a day rollover', async () => {
    const cwd = makeProject();
    await svc((s) => s.baseline(cwd, 's', 'codex'));
    // Pretend today's chain is from an earlier day: the next snapshot rolls
    // over to a fresh root, which must still know where the window starts.
    const shadow = join(home, 'snapshots', snapshotRepoDirName(cwd));
    const shadowGit = (args: string[]) => execFileSync('git', args, { env: { ...process.env, GIT_DIR: shadow } as NodeJS.ProcessEnv, encoding: 'utf8' }).trim();
    const today = shadowGit(['symbolic-ref', '--short', 'HEAD']);
    shadowGit(['branch', '-m', today, 'snap/2000-01-01']);
    shadowGit(['symbolic-ref', 'HEAD', 'refs/heads/snap/2000-01-01']);
    git(cwd, ['switch', '-q', 'upstream']);
    await svc((s) => s.record({ cwd, sessionKey: 's', provider: 'codex', toolId: 'after-rollover', toolName: 'Bash' }));
    const [commit] = await svc((s) => s.listByToolIds(cwd, ['after-rollover']));
    expect(shadowGit(['symbolic-ref', '--short', 'HEAD'])).toBe(today);
    expect(commit.baselineShift).toBe(true);
    rmSync(cwd, { recursive: true, force: true });
  });

  it('does not flag a scan that overlaps a read-only git status', async () => {
    // `git status` refreshes the index under `index.lock` — the Explorer, an
    // IDE or lint-staged do it after every file change. A held lock with an
    // unmoved HEAD is not a baseline move; reading it as one made a single
    // `sed -i` hide every earlier call from the aggregate.
    const cwd = makeProject();
    await svc((s) => s.baseline(cwd, 's', 'codex'));
    writeFileSync(join(cwd, 'own.txt'), 'own\n');
    const lock = join(cwd, '.git', 'index.lock');
    writeFileSync(lock, '');
    try {
      await svc((s) => s.record({ cwd, sessionKey: 's', provider: 'codex', toolId: 'during-status', toolName: 'Bash' }));
    } finally {
      rmSync(lock, { force: true });
    }
    const [commit] = await svc((s) => s.listByToolIds(cwd, ['during-status']));
    expect(commit.baselineShift).toBe(false);
    rmSync(cwd, { recursive: true, force: true });
  });

  it('records no verdict outside a git project', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'cockpit-head-nogit-'));
    await svc((s) => s.baseline(cwd, 's', 'codex'));
    writeFileSync(join(cwd, 'a.txt'), 'a\n');
    await svc((s) => s.record({ cwd, sessionKey: 's', provider: 'codex', toolId: 'nogit', toolName: 'Bash' }));
    const [commit] = await svc((s) => s.listByToolIds(cwd, ['nogit']));
    expect(commit.baselineShift).toBeNull();
    rmSync(cwd, { recursive: true, force: true });
  });
});
