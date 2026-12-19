import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Effect } from 'effect';

// Fixture stores mirror agy 1.6.1's layout (see agyNativeSessionLive.ts header).
type Row = Record<string, unknown>;
interface Database { prepare(sql: string): { all(...p: unknown[]): Row[]; run(...p: unknown[]): unknown }; exec(sql: string): void; close(): void }
const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as { DatabaseSync: new (path: string) => Database };

const varint = (value: number): number[] => { const out: number[] = []; do { let b = value & 0x7f; value >>>= 7; if (value) b |= 0x80; out.push(b); } while (value); return out; };
const field = (n: number, value: number | string | number[]): number[] => typeof value === 'number'
  ? [...varint(n << 3), ...varint(value)]
  : (() => { const bytes = typeof value === 'string' ? [...Buffer.from(value)] : value; return [...varint(n << 3 | 2), ...varint(bytes.length), ...bytes]; })();
const message = (...fields: number[][]): Uint8Array => Uint8Array.from(fields.flat());
function decode(bytes: Uint8Array): Map<number, Array<number | Uint8Array>> {
  const out = new Map<number, Array<number | Uint8Array>>();
  let i = 0;
  const read = () => { let v = 0; let s = 0; let b; do { b = bytes[i++]; v += (b & 0x7f) * 2 ** s; s += 7; } while (b & 0x80); return v; };
  while (i < bytes.length) {
    const key = read(); const n = key >>> 3; const wire = key & 7;
    const value = wire === 0 ? read() : (() => { const length = read(); const sub = bytes.subarray(i, i + length); i += length; return sub; })();
    out.set(n, [...(out.get(n) ?? []), value]);
  }
  return out;
}
const sub = (bytes: Uint8Array, n: number) => decode(decode(bytes).get(n)![0] as Uint8Array);

const MAIN = '11111111-1111-4111-8111-111111111111';
const BRANCH = '22222222-2222-4222-8222-222222222222';
const TRAJ_MAIN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TRAJ_BRANCH = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

/** agy's data dir under the stubbed HOME; tool steps link their output there, like agy's. */
let dataDir = '';
const outputLink = (id: string, name: string | number) => `file://${dataDir}/brain/${id}/.system_generated/steps/${name}/output.txt`;

/** Each run: [step types] — 14 user input, 15 model response, 132 tool, 101 system wake-up. */
function writeStore(path: string, id: string, trajectory: string, runs: number[][]): void {
  const db = new DatabaseSync(path);
  db.exec(`CREATE TABLE trajectory_meta (trajectory_id text, cascade_id text, trajectory_type integer, source integer, PRIMARY KEY (trajectory_id));
    CREATE TABLE steps (idx integer, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, has_subtrajectory numeric NOT NULL DEFAULT false, metadata blob, error_details blob, permissions blob, task_details blob, render_info blob, step_payload blob, step_format integer NOT NULL DEFAULT 0, PRIMARY KEY (idx));
    CREATE TABLE gen_metadata (idx integer, data blob, size integer NOT NULL DEFAULT 0, PRIMARY KEY (idx));
    CREATE TABLE executor_metadata (idx integer, data blob, PRIMARY KEY (idx));
    CREATE TABLE parent_references (idx integer, data blob, PRIMARY KEY (idx));
    CREATE TABLE trajectory_metadata_blob (id text DEFAULT "main", data blob, PRIMARY KEY (id));
    CREATE TABLE battle_mode_infos (idx integer, data blob, PRIMARY KEY (idx));`);
  db.prepare('INSERT INTO trajectory_meta VALUES (?, ?, 4, 17)').run(trajectory, id);
  db.prepare('INSERT INTO trajectory_metadata_blob VALUES (?, ?)').run('main', message(field(6, id), field(18, 'default-cli-project')));
  let step = 0; let gen = 0;
  runs.forEach((types, run) => {
    const firstGen = gen;
    for (const type of types) {
      const meta = message(field(3, type), field(20, [...field(1, trajectory), ...field(2, step), ...field(3, gen), ...field(4, id)]),
        ...(type === 101 ? [field(40, [...field(1, id), ...field(2, step - 1)])] : []));
      const payload = `payload ${id} ${step}` + (type === 132 ? ` ${outputLink(id, step)}` : '');
      if (type === 132) {
        const dir = join(dataDir, 'brain', id, '.system_generated', 'steps', String(step));
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, 'output.txt'), `output ${id} ${step}`);
      }
      db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, 3, ?, ?)').run(step, type, meta, Buffer.from(payload));
      if (type === 15) db.prepare('INSERT INTO gen_metadata VALUES (?, ?, 10)').run(gen, Buffer.from(`gen ${id} ${gen++}`));
      step++;
    }
    db.prepare('INSERT INTO executor_metadata VALUES (?, ?)').run(run, message(field(1, 4), field(2, gen - firstGen), field(3, step - 1), field(9, trajectory)));
  });
  db.close();
}
function readStore(path: string) {
  const db = new DatabaseSync(path);
  try {
    return {
      steps: db.prepare('SELECT * FROM steps ORDER BY idx').all(),
      gens: db.prepare('SELECT * FROM gen_metadata ORDER BY idx').all(),
      runs: db.prepare('SELECT * FROM executor_metadata ORDER BY idx').all(),
      trajectory: db.prepare('SELECT * FROM trajectory_meta').all(),
    };
  } finally { db.close(); }
}
const stepMeta = (row: Row) => sub(row.metadata as Uint8Array, 20);
const text = (value: unknown) => Buffer.from(value as Uint8Array).toString();
/** The message behind the FSError an edit fails with. */
const failure = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(Effect.flip(effect)).then((error) => String((error as { cause?: { message?: string } }).cause?.message));

describe('Antigravity native session editing', () => {
  let home: string;
  let mod: typeof import('./agyNativeSessionLive');
  let agySessionPath: typeof import('./agySessionLive').agySessionPath;
  const cwd = '/work/project';
  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'cockpit-agy-native-'));
    vi.stubEnv('HOME', home);
    // os.homedir() reads USERPROFILE on Windows, not HOME.
    vi.stubEnv('USERPROFILE', home);
    dataDir = join(home, '.gemini', 'antigravity-cli');
    vi.stubEnv('COCKPIT_HOME', join(home, '.cockpit'));
    vi.resetModules();
    mod = await import('./agyNativeSessionLive');
    ({ agySessionPath } = await import('./agySessionLive'));
  });
  afterAll(async () => { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }); });

  /** Native: turn 0 = one run; turn 1 = a run plus a background wake-up run; turn 2 = one run. */
  async function seed() {
    const path = mod.agyConversationPath(MAIN);
    await rm(path, { force: true });
    await mkdir(dirname(path), { recursive: true });
    writeStore(path, MAIN, TRAJ_MAIN, [[14, 15], [14, 15, 132, 15], [101, 15], [14, 15]]);
    const display = ['first', 'second', 'third'].flatMap((prompt, i) => [
      { type: 'user', uuid: `u${i}`, sessionId: MAIN, message: { role: 'user', content: [{ type: 'text', text: prompt }] } },
      { type: 'assistant', uuid: `a${i}`, sessionId: MAIN, message: { role: 'assistant', content: [{ type: 'text', text: `reply ${i}` }] } },
    ]);
    const displayPath = agySessionPath(cwd, MAIN);
    await mkdir(dirname(displayPath), { recursive: true });
    await writeFile(displayPath, display.map((line) => JSON.stringify(line)).join('\n') + '\n');
    return path;
  }

  it('deletes a middle turn with its wake-up run and renumbers every index field', async () => {
    const path = await seed();
    const result = await Effect.runPromise(mod.editAgyTurn(cwd, MAIN, 'u1', 'delete'));
    expect(result).toMatchObject({ newSessionId: MAIN, deletedLineCount: 2, recoveryDeletion: { sourceIds: ['u1', 'a1'] } });
    const store = readStore(path);
    expect(store.steps.map((row) => row.step_type)).toEqual([14, 15, 14, 15]);
    expect(store.steps.map((row) => text(row.step_payload))).toEqual([`payload ${MAIN} 0`, `payload ${MAIN} 1`, `payload ${MAIN} 8`, `payload ${MAIN} 9`]);
    expect(store.steps.map((row) => stepMeta(row).get(2)![0])).toEqual([0, 1, 2, 3]);
    expect(store.steps.map((row) => stepMeta(row).get(3)![0])).toEqual([0, 0, 1, 1]);
    expect(store.gens.map((row) => [row.idx, text(row.data)])).toEqual([[0, `gen ${MAIN} 0`], [1, `gen ${MAIN} 4`]]);
    expect(store.runs.map((row) => decode(row.data as Uint8Array).get(3)![0])).toEqual([1, 3]);
    const display = (await readFile(agySessionPath(cwd, MAIN), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    expect(display.map((line) => line.uuid)).toEqual(['u0', 'a0', 'u2', 'a2']);
    // Windows has no POSIX mode bits; stat reports 0o666 regardless.
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it('forks a prefix into a new conversation id, leaving the source untouched', async () => {
    const path = await seed();
    const before = readStore(path);
    const result = await Effect.runPromise(mod.editAgyTurn(cwd, MAIN, 'u1', 'prefix'));
    const forkId = result!.newSessionId;
    expect(forkId).not.toBe(MAIN);
    const fork = readStore(mod.agyConversationPath(forkId));
    expect(fork.steps.map((row) => row.step_type)).toEqual([14, 15, 14, 15, 132, 15, 101, 15]);
    expect(fork.steps.every((row) => text(stepMeta(row).get(4)![0]) === forkId)).toBe(true);
    expect(fork.trajectory).toEqual([expect.objectContaining({ trajectory_id: TRAJ_MAIN, cascade_id: forkId })]);
    // The wake-up step still points at the command step that triggered it.
    expect(sub(fork.steps[6].metadata as Uint8Array, 40).get(2)).toEqual([5]);
    expect(readStore(path)).toEqual(before);
    const display = (await readFile(agySessionPath(cwd, forkId), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    expect(display).toHaveLength(4);
    expect(display.every((line) => line.sessionId === forkId)).toBe(true);
  });

  it('forks a single turn', async () => {
    await seed();
    const result = await Effect.runPromise(mod.editAgyTurn(cwd, MAIN, 'u2', 'single'));
    const fork = readStore(mod.agyConversationPath(result!.newSessionId));
    expect(fork.steps.map((row) => text(row.step_payload))).toEqual([`payload ${MAIN} 8`, `payload ${MAIN} 9`]);
    expect(fork.steps.map((row) => stepMeta(row).get(2)![0])).toEqual([0, 1]);
  });

  it('refuses to edit when the native and display turn counts disagree', async () => {
    const path = await seed();
    await rm(path);
    writeStore(path, MAIN, TRAJ_MAIN, [[14, 15], [14, 15]]);
    expect(await failure(mod.editAgyTurn(cwd, MAIN, 'u1', 'delete'))).toMatch(/differ/);
  });

  it('refuses a store with an unfinished run', async () => {
    const path = await seed();
    const db = new DatabaseSync(path);
    db.prepare('INSERT INTO steps (idx, step_type, metadata) VALUES (10, 15, NULL)').run();
    db.close();
    expect(await failure(mod.editAgyTurn(cwd, MAIN, 'u1', 'delete'))).toMatch(/unrecognized layout/);
  });

  it('appends an independent turn from its branch exactly once', async () => {
    const path = await seed();
    const branchPath = mod.agyConversationPath(BRANCH);
    await rm(branchPath, { force: true });
    writeStore(branchPath, BRANCH, TRAJ_BRANCH, [[14, 132, 15]]);
    await Effect.runPromise(mod.beginAgyIndependent(cwd, MAIN, BRANCH));
    await Effect.runPromise(mod.finishAgyIndependent(cwd, MAIN));
    const store = readStore(path);
    expect(store.steps).toHaveLength(13);
    const appended = store.steps.slice(10);
    expect(appended.map((row) => text(row.step_payload))).toEqual([`payload ${BRANCH} 0`, `payload ${BRANCH} 1 ${outputLink(MAIN, 'b')}`, `payload ${BRANCH} 2`]);
    expect(appended.map((row) => [stepMeta(row).get(2)![0], stepMeta(row).get(3)![0]])).toEqual([[10, 5], [11, 5], [12, 5]]);
    expect(appended.every((row) => text(stepMeta(row).get(1)![0]) === TRAJ_MAIN && text(stepMeta(row).get(4)![0]) === MAIN)).toBe(true);
    // Generation rows carry ids too; the branch's are rewritten to the main conversation's.
    expect(store.gens.map((row) => text(row.data))).toHaveLength(6);
    expect(text(store.gens.at(-1)!.data)).toBe(`gen ${MAIN} 0`);
    expect(decode(store.runs.at(-1)!.data as Uint8Array).get(3)).toEqual([12]);
    expect(text(decode(store.runs.at(-1)!.data as Uint8Array).get(9)![0])).toBe(TRAJ_MAIN);
    await expect(access(branchPath)).rejects.toThrow();
    const marker = agySessionPath(cwd, MAIN).replace(/\.jsonl$/, '.independent.json');
    await expect(access(marker)).rejects.toThrow();

    // A crash after installing the merged store but before cleanup must not merge twice.
    writeStore(branchPath, BRANCH, TRAJ_BRANCH, [[14, 132, 15]]);
    await writeFile(marker, JSON.stringify({ branchId: BRANCH, mergedRuns: 5 }));
    await Effect.runPromise(mod.settleAgySession(cwd, MAIN));
    expect(readStore(path).steps).toHaveLength(13);
    await expect(access(branchPath)).rejects.toThrow();
  });

  // Contract: every output link in a written store resolves inside the target's own brain,
  // to the original output, and survives agy writing any future step index there.
  for (const scope of ['delete', 'prefix', 'single'] as const) for (const target of ['u0', 'u1', 'u2']) {
    it(`keeps command outputs reachable after ${scope} ${target}`, async () => {
      await seed();
      await rm(join(dataDir, 'brain'), { recursive: true, force: true });
      await seed();
      const result = await Effect.runPromise(mod.editAgyTurn(cwd, MAIN, target, scope));
      const id = result!.newSessionId;
      // agy names output directories by step index; simulate it writing every index anew.
      for (let n = 0; n < 20; n++) {
        const dir = join(dataDir, 'brain', id, '.system_generated', 'steps', String(n));
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, 'output.txt'), 'clobbered');
      }
      const store = readStore(mod.agyConversationPath(id));
      const blobs = [...store.steps.flatMap((row) => Object.values(row)), ...store.gens.map((row) => row.data), ...store.runs.map((row) => row.data)];
      const links = blobs.flatMap((value) => value instanceof Uint8Array
        ? [...Buffer.from(value).toString('latin1').matchAll(/file:\/\/(\S+?\/brain\/([^/]+)\/\.system_generated\/steps\/([^/]+)\/output\.txt)/g)] : []);
      const kept = scope === 'delete' ? target !== 'u1' : scope === 'prefix' ? target !== 'u0' : target === 'u1';
      expect(links.length).toBe(kept ? 1 : 0); // the one tool step lives in turn 1
      for (const [, path, owner, name] of links) {
        expect(owner).toBe(id);
        expect(name).toMatch(/^[a-j]/);
        const original = String(name.charCodeAt(0) - 97) + name.slice(1);
        expect(await readFile(path, 'utf8')).toBe(`output ${MAIN} ${original}`);
      }
    });
  }

  it('refuses a store whose tables or columns differ from the verified layout', async () => {
    for (const change of ['CREATE TABLE extra (x)', 'ALTER TABLE steps ADD COLUMN extra blob', 'DROP TABLE battle_mode_infos']) {
      const path = await seed();
      const db = new DatabaseSync(path);
      db.exec(change);
      db.close();
      expect(await failure(mod.editAgyTurn(cwd, MAIN, 'u1', 'delete')), change).toMatch(/unrecognized layout/);
    }
  });

  it('drops context usage measured before the edit', async () => {
    await seed();
    const displayPath = agySessionPath(cwd, MAIN);
    await writeFile(displayPath, (await readFile(displayPath, 'utf8')) + JSON.stringify({ type: 'system', subtype: 'context_usage', usedTokens: 9 }) + '\n');
    const result = await Effect.runPromise(mod.editAgyTurn(cwd, MAIN, 'u1', 'delete'));
    expect(await readFile(displayPath, 'utf8')).not.toContain('context_usage');
    expect(result!.deletedLineCount).toBe(2);
  });

  describe('an edit interrupted between its two stores', () => {
    const journal = () => agySessionPath(cwd, MAIN).replace(/\.jsonl$/, '.edit.json');

    it('is undone when the native store was not replaced', async () => {
      const path = await seed();
      const before = { native: readStore(path), display: await readFile(agySessionPath(cwd, MAIN), 'utf8') };
      await writeFile(journal(), JSON.stringify({ targetId: MAIN, runs: 3, display: 'never written\n' }));
      await Effect.runPromise(mod.settleAgySession(cwd, MAIN));
      expect(readStore(path)).toEqual(before.native);
      expect(await readFile(agySessionPath(cwd, MAIN), 'utf8')).toBe(before.display);
      await expect(access(journal())).rejects.toThrow();
    });

    it('is finished when the native store was replaced', async () => {
      await seed();
      const original = await readFile(agySessionPath(cwd, MAIN), 'utf8');
      await Effect.runPromise(mod.editAgyTurn(cwd, MAIN, 'u1', 'delete'));
      const edited = await readFile(agySessionPath(cwd, MAIN), 'utf8');
      // Crash after install: the display still shows the old turns.
      await writeFile(agySessionPath(cwd, MAIN), original);
      await writeFile(journal(), JSON.stringify({ targetId: MAIN, runs: 2, display: edited }));
      await Effect.runPromise(mod.settleAgySession(cwd, MAIN));
      expect(await readFile(agySessionPath(cwd, MAIN), 'utf8')).toBe(edited);
      await expect(access(journal())).rejects.toThrow();
    });

    it('blocks the next edit while it cannot be settled', async () => {
      await seed();
      await writeFile(journal(), '{ not json');
      expect(await failure(mod.editAgyTurn(cwd, MAIN, 'u1', 'delete'))).toMatch(/JSON/);
      await rm(journal());
    });
  });

  // Contract: no two sources share one output directory, however often turns are merged.
  it('keeps each merged turn\'s output apart when step numbers coincide', async () => {
    const path = mod.agyConversationPath(MAIN);
    await rm(join(dataDir, 'brain'), { recursive: true, force: true });
    await rm(path, { force: true });
    writeStore(path, MAIN, TRAJ_MAIN, [[14, 132, 15]]);
    const marker = agySessionPath(cwd, MAIN).replace(/\.jsonl$/, '.independent.json');
    const branches = ['33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'];
    for (const branch of branches) {
      writeStore(mod.agyConversationPath(branch), branch, TRAJ_BRANCH, [[14, 132, 15]]);
      await writeFile(marker, JSON.stringify({ branchId: branch }));
      await Effect.runPromise(mod.finishAgyIndependent(cwd, MAIN));
    }
    const links = readStore(path).steps.flatMap((row) => [...text(row.step_payload).matchAll(/file:\/\/(\S+\/steps\/([^/]+)\/output\.txt)/g)]);
    expect(links).toHaveLength(3);
    expect(new Set(links.map((link) => link[2])).size).toBe(3);
    const contents: string[] = [];
    for (const link of links) contents.push(await readFile(link[1], 'utf8'));
    expect(contents).toEqual([`output ${MAIN} 1`, `output ${branches[0]} 1`, `output ${branches[1]} 1`]);
  });
});

