/**
 * Native Antigravity (agy 1.6.x) context editing. Cockpit's JSONL is a display transcript;
 * agy resumes `~/.gemini/antigravity-cli/conversations/<id>.db`, a SQLite store whose rows
 * hold protobuf blobs. Fork, turn deletion and independent turns rebuild that store from
 * whole executor runs, so the model context always matches the display transcript.
 *
 * Layout (verified on agy 1.6.1, schema has no version marker):
 *  - `steps(idx)`: one row per step. step_type 14 = user input; 15 = model response.
 *    `metadata` field 20 = { 1: trajectory id, 2: own step idx, 3: generation idx,
 *    4: conversation id }; field 40 = { 1: conversation id, 2: step that triggered it }.
 *  - `gen_metadata(idx)`: one row per model generation (= per type-15 step).
 *  - `executor_metadata(idx)`: one row per executor run; field 2 = generations in the
 *    run, field 3 = the run's last step idx. A run starts at a user input, or at a system
 *    wake-up (a background command finishing), which belongs to the previous turn.
 *  - Exactly the tables and columns in LAYOUT; anything else is refused, not guessed at.
 *  - Command outputs live at `brain/<conversation>/.system_generated/steps/<step idx>/`,
 *    referenced by a `file://` URL in the step. agy names that directory by step index, so a
 *    renumbered step would share it with whatever step later takes its old index. Every
 *    written store therefore points its outputs into the target's own brain under a name agy
 *    never writes (OutputLinks), with the directory copied there.
 * Only those index fields, ids and output links are rewritten; every other byte is copied
 * verbatim.
 *
 * Two stores make up a session (this one and Cockpit's display transcript), so every change
 * to them is a journaled transaction settled by settleAgySession before the next run or edit;
 * a session that cannot be settled refuses both rather than run on a split history.
 */
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { access, chmod, cp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { Effect } from 'effect';
import { FSError } from '@cockpit/effect-core';
import { rewriteTranscript } from '../server/transcriptWrite';
import { object, type AcpObject } from '../server/engines/acp/client';
import { isHumanTurnStart } from '../shared/transcriptTurns';
import { agySessionPath } from './agySessionLive';

// node:sqlite ships with Node >= 22.13 but is missing from the pinned @types/node.
type Row = Record<string, unknown>;
interface Statement { all(...params: unknown[]): Row[]; get(...params: unknown[]): Row | undefined; run(...params: unknown[]): unknown }
interface Database { prepare(sql: string): Statement; readonly exec: (sql: string) => void; close(): void }
type DatabaseCtor = new (path: string, options?: { readOnly?: boolean }) => Database;
const openDatabase = (path: string, readOnly = false): Database => {
  const sqlite = process.getBuiltinModule('node:sqlite') as { DatabaseSync?: DatabaseCtor } | undefined;
  if (!sqlite?.DatabaseSync) throw new Error('Editing Antigravity sessions needs Node.js 22.13 or newer.');
  const db = new sqlite.DatabaseSync(path, { readOnly });
  db.exec('PRAGMA busy_timeout = 5000');
  return db;
};

const USER_INPUT = 14;
const MODEL_RESPONSE = 15;
const ID = /^[a-zA-Z0-9_-]+$/;
const exists = (path: string) => access(path).then(() => true, (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return false; throw error; });

export function agyDataDir(): string { return join(homedir(), '.gemini', 'antigravity-cli'); }
export function agyConversationPath(conversationId: string): string {
  if (!ID.test(conversationId)) throw new Error('Invalid Antigravity session id');
  return join(agyDataDir(), 'conversations', `${conversationId}.db`);
}

// ---- protobuf: just enough to rewrite a few varint fields while keeping the rest raw ----
type Field = { field: number; wire: number; raw: Uint8Array };
function readVarint(bytes: Uint8Array, at: number): [bigint, number] {
  let value = BigInt(0); let shift = BigInt(0); let i = at;
  for (;;) {
    if (i >= bytes.length) throw new Error('truncated varint');
    const byte = bytes[i++];
    value |= BigInt(byte & 0x7f) << shift;
    if (!(byte & 0x80)) return [value, i];
    shift += BigInt(7);
  }
}
function writeVarint(value: bigint): Uint8Array {
  const out: number[] = [];
  let rest = value;
  do { let byte = Number(rest & BigInt(0x7f)); rest >>= BigInt(7); if (rest) byte |= 0x80; out.push(byte); } while (rest);
  return Uint8Array.from(out);
}
/** `raw` is the value bytes only: the varint, the fixed bytes, or the length-delimited body. */
function parseMessage(bytes: Uint8Array): Field[] {
  const fields: Field[] = [];
  let i = 0;
  while (i < bytes.length) {
    const [key, next] = readVarint(bytes, i);
    i = next;
    const field = Number(key >> BigInt(3)); const wire = Number(key & BigInt(7));
    let end: number;
    if (wire === 0) end = readVarint(bytes, i)[1];
    else if (wire === 1) end = i + 8;
    else if (wire === 5) end = i + 4;
    else if (wire === 2) { const [length, start] = readVarint(bytes, i); i = start; end = i + Number(length); }
    else throw new Error(`unsupported protobuf wire type ${wire}`);
    if (end > bytes.length) throw new Error('truncated protobuf field');
    fields.push({ field, wire, raw: bytes.subarray(i, end) });
    i = end;
  }
  return fields;
}
function encodeMessage(fields: Field[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const { field, wire, raw } of fields) {
    parts.push(writeVarint(BigInt(field) << BigInt(3) | BigInt(wire)));
    if (wire === 2) parts.push(writeVarint(BigInt(raw.length)));
    parts.push(raw);
  }
  return Buffer.concat(parts);
}
const varint = (field: Field): number => Number(readVarint(field.raw, 0)[0]);
/** Rewrite varint fields of `bytes` (top level, or one nested message level down). */
function mapVarints(bytes: Uint8Array, map: Record<number, (value: number) => number>, nested: Record<number, Record<number, (value: number) => number>> = {}): Uint8Array {
  return encodeMessage(parseMessage(bytes).map((entry) => {
    if (entry.wire === 0 && map[entry.field]) return { ...entry, raw: writeVarint(BigInt(map[entry.field](varint(entry)))) };
    if (entry.wire === 2 && nested[entry.field]) return { ...entry, raw: mapVarints(entry.raw, nested[entry.field]) };
    return entry;
  }));
}
function swapIds(value: unknown, swaps: [string, string][]): unknown {
  if (!(value instanceof Uint8Array)) return value;
  const buffer = Buffer.from(value);
  for (const [from, to] of swaps) {
    if (from === to) continue;
    // Ids are equal-length UUIDs, so swapping in place keeps every protobuf length valid.
    if (Buffer.byteLength(from) !== Buffer.byteLength(to)) throw new Error('Antigravity ids differ in length');
    const needle = Buffer.from(from);
    for (let at = buffer.indexOf(needle); at >= 0; at = buffer.indexOf(needle, at + needle.length)) Buffer.from(to).copy(buffer, at);
  }
  return buffer;
}

// ---- command outputs ----
const OUTPUT_LINK = /brain\/([A-Za-z0-9_-]+)\/\.system_generated\/steps\/([0-9a-z]+)\//g;
const outputDir = (conversationId: string, name: string) => join(agyDataDir(), 'brain', conversationId, '.system_generated', 'steps', name);
const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

/**
 * Names an output directory may take in place of `name`: same length (the link is rewritten
 * in place), first character a letter (agy only writes digit names, so it never takes one
 * later). The first-digit-to-letter spelling (`36` → `d6`) comes first; the rest follow.
 */
function* candidateNames(name: string): Generator<string> {
  if (!/^[0-9]/.test(name)) yield name;
  else yield String.fromCharCode(97 + Number(name[0])) + name.slice(1);
  const total = 26 * 36 ** (name.length - 1);
  for (let n = 0; n < total; n++) {
    let rest = '';
    for (let i = 1, value = Math.floor(n / 26); i < name.length; i++, value = Math.floor(value / 36)) rest += ALPHABET[value % 36];
    yield String.fromCharCode(97 + n % 26) + rest;
  }
}

/**
 * Where one store's command outputs go. Each source directory gets one target name, and no
 * two sources share one: a name already used in this rewrite, or already on disk for some
 * other output, is skipped — otherwise two histories (a main turn and a merged independent
 * turn with the same step index) would end up reading one file.
 */
class OutputLinks {
  readonly copies = new Map<string, string>();
  private readonly names = new Map<string, string>();
  private readonly used = new Set<string>();
  constructor(private readonly targetId: string) {}

  /** Rewrite every output link in `value` in place; note the directory to copy for each. */
  relink(value: unknown): unknown {
    if (!(value instanceof Uint8Array)) return value;
    const text = Buffer.from(value).toString('latin1');
    if (!text.includes('/.system_generated/steps/')) return value;
    return Buffer.from(text.replace(OUTPUT_LINK, (link, id: string, name: string) => {
      if (id.length !== this.targetId.length) throw unrecognized('output link');
      return `brain/${this.targetId}/.system_generated/steps/${this.nameFor(id, name)}/`;
    }), 'latin1');
  }

  private nameFor(sourceId: string, name: string): string {
    const source = outputDir(sourceId, name);
    const known = this.names.get(source);
    if (known) return known;
    for (const candidate of candidateNames(name)) {
      const target = outputDir(this.targetId, candidate);
      if (this.used.has(candidate) || (target !== source && existsSync(target))) continue;
      this.names.set(source, candidate);
      this.used.add(candidate);
      this.copies.set(source, target);
      return candidate;
    }
    throw new Error(`Too many Antigravity command outputs share step number ${name}; start a new session.`);
  }
}

async function copyOutputs(copies: Map<string, string>): Promise<void> {
  for (const [from, to] of copies) {
    if (from === to || !(await exists(from))) continue;
    await cp(from, to, { recursive: true, force: false, errorOnExist: false });
  }
}

// ---- layout ----
interface Run { firstStep: number; lastStep: number; firstGen: number; gens: number; row: Row }
interface Turn { runs: Run[] }
interface Store { conversationId: string; trajectoryId: string; turns: Turn[]; steps: Row[]; gens: Row[] }

const unrecognized = (detail: string): Error =>
  new Error(`Antigravity session history has an unrecognized layout (${detail}). Start a new session, or update Cockpit before editing this one.`);

/** The exact agy 1.6.x schema. A table or column outside it means a format Cockpit has not verified. */
const LAYOUT: Record<string, readonly string[]> = {
  trajectory_meta: ['trajectory_id', 'cascade_id', 'trajectory_type', 'source'],
  trajectory_metadata_blob: ['id', 'data'],
  steps: ['idx', 'step_type', 'status', 'has_subtrajectory', 'metadata', 'error_details', 'permissions', 'task_details', 'render_info', 'step_payload', 'step_format'],
  gen_metadata: ['idx', 'data', 'size'],
  executor_metadata: ['idx', 'data'],
  parent_references: ['idx', 'data'],
  battle_mode_infos: ['idx', 'data'],
};

function checkLayout(db: Database): void {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'").all().map((row) => String(row.name));
  const expected = Object.keys(LAYOUT);
  if (tables.length !== expected.length || !expected.every((table) => tables.includes(table))) throw unrecognized('tables');
  for (const [table, columns] of Object.entries(LAYOUT)) {
    const actual = db.prepare('SELECT name FROM pragma_table_info(?)').all(table).map((row) => String(row.name));
    if (actual.length !== columns.length || !columns.every((column) => actual.includes(column))) throw unrecognized(`${table} columns`);
  }
}

function readStore(db: Database, conversationId: string): Store {
  checkLayout(db);
  for (const table of ['parent_references', 'battle_mode_infos']) {
    const count = Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n ?? 0);
    if (count) throw new Error('This Antigravity session has subagent or battle-mode history, which Cockpit cannot edit yet.');
  }
  const trajectory = db.prepare('SELECT trajectory_id FROM trajectory_meta').all();
  if (trajectory.length !== 1 || typeof trajectory[0].trajectory_id !== 'string') throw unrecognized('trajectory');
  if (Number(db.prepare('SELECT count(*) AS n FROM trajectory_metadata_blob').get()?.n) !== 1) throw unrecognized('trajectory metadata');
  const steps = db.prepare('SELECT * FROM steps ORDER BY idx').all();
  const gens = db.prepare('SELECT * FROM gen_metadata ORDER BY idx').all();
  const executors = db.prepare('SELECT * FROM executor_metadata ORDER BY idx').all();
  if (steps.some((row, i) => Number(row.idx) !== i)) throw unrecognized('step numbering');
  if (gens.some((row, i) => Number(row.idx) !== i)) throw unrecognized('generation numbering');
  if (executors.some((row, i) => Number(row.idx) !== i)) throw unrecognized('run numbering');
  const turns: Turn[] = [];
  let firstStep = 0; let firstGen = 0;
  for (const row of executors) {
    const fields = parseMessage(row.data as Uint8Array);
    const last = fields.find((entry) => entry.field === 3 && entry.wire === 0);
    const count = fields.find((entry) => entry.field === 2 && entry.wire === 0);
    if (!last) throw unrecognized('run bounds');
    const run: Run = { firstStep, lastStep: varint(last), firstGen, gens: count ? varint(count) : 0, row };
    if (run.lastStep < firstStep || run.lastStep >= steps.length) throw unrecognized('run bounds');
    const runSteps = steps.slice(run.firstStep, run.lastStep + 1);
    if (runSteps.filter((step) => Number(step.step_type) === MODEL_RESPONSE).length !== run.gens) throw unrecognized('generations per run');
    if (runSteps.slice(1).some((step) => Number(step.step_type) === USER_INPUT)) throw unrecognized('user input inside a run');
    if (Number(runSteps[0].step_type) === USER_INPUT) turns.push({ runs: [run] });
    else if (turns.length) turns.at(-1)!.runs.push(run);
    else throw unrecognized('run before the first user input');
    firstStep = run.lastStep + 1; firstGen += run.gens;
  }
  // An interrupted run leaves steps without an executor row: the store is mid-write.
  if (firstStep !== steps.length || firstGen !== gens.length) throw unrecognized('unfinished run');
  return { conversationId, trajectoryId: trajectory[0].trajectory_id as string, turns, steps, gens };
}

/** Snapshot a live WAL database into a standalone file next to it. */
function snapshot(source: string): string {
  const staging = join(dirname(source), `.cockpit-${randomUUID()}.tmp`);
  const db = openDatabase(source);
  try { db.prepare('VACUUM INTO ?').run(staging); } finally { db.close(); }
  return staging;
}
async function install(staging: string, target: string): Promise<void> {
  // A stale WAL beside the replaced file would be replayed onto the new one.
  await rm(`${target}-wal`, { force: true });
  await rm(`${target}-shm`, { force: true });
  // VACUUM INTO creates the file with default permissions; conversations are private.
  await chmod(staging, 0o600);
  await rename(staging, target);
}

/**
 * Write `targetId`'s store as `pieces` (whole turns, in order) on top of `base`'s
 * conversation-level rows. Returns the number of executor runs written.
 */
async function compose(base: Store, basePath: string, targetId: string, pieces: Array<{ store: Store; turns: Turn[] }>): Promise<number> {
  const target = agyConversationPath(targetId);
  const staging = snapshot(basePath);
  const outputs = new OutputLinks(targetId);
  const relinkOutputs = (value: unknown) => outputs.relink(value);
  let runs = 0;
  try {
    const db = openDatabase(staging);
    try {
      db.exec('BEGIN');
      // Conversation-level rows come from the base; only its own id changes on a fork.
      const ownSwap: [string, string][] = [[base.conversationId, targetId]];
      for (const table of ['trajectory_metadata_blob', 'trajectory_meta']) {
        const columns = db.prepare(`PRAGMA table_info(${table})`).all();
        for (const row of db.prepare(`SELECT rowid AS _rowid, * FROM ${table}`).all()) {
          for (const column of columns) {
            const name = String(column.name); const value = row[name];
            const next = typeof value === 'string' ? value.replaceAll(base.conversationId, targetId) : swapIds(value, ownSwap);
            if (next !== value) db.prepare(`UPDATE ${table} SET ${name} = ? WHERE rowid = ?`).run(next, row._rowid);
          }
        }
      }
      db.exec('DELETE FROM steps; DELETE FROM gen_metadata; DELETE FROM executor_metadata;');
      const stepColumns = db.prepare('PRAGMA table_info(steps)').all().map((column) => String(column.name)).filter((name) => name !== 'idx');
      const insertStep = db.prepare(`INSERT INTO steps (idx, ${stepColumns.join(', ')}) VALUES (?, ${stepColumns.map(() => '?').join(', ')})`);
      const insertGen = db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, ?)');
      const insertRun = db.prepare('INSERT INTO executor_metadata (idx, data) VALUES (?, ?)');
      let nextStep = 0; let nextGen = 0;
      for (const { store, turns } of pieces) {
        const swaps: [string, string][] = [[store.conversationId, targetId], [store.trajectoryId, base.trajectoryId]];
        const stepMap = new Map<number, number>();
        for (const run of turns.flatMap((turn) => turn.runs)) {
          for (let i = run.firstStep; i <= run.lastStep; i++) stepMap.set(i, nextStep + i - run.firstStep);
          const shiftGen = (value: number) => nextGen + value - run.firstGen;
          for (let i = run.firstStep; i <= run.lastStep; i++) {
            const row = store.steps[i];
            const metadata = row.metadata instanceof Uint8Array
              ? mapVarints(swapIds(relinkOutputs(row.metadata), swaps) as Uint8Array, {}, {
                20: { 2: (value) => stepMap.get(value) ?? value, 3: shiftGen },
                40: { 2: (value) => stepMap.get(value) ?? value },
              })
              : row.metadata;
            insertStep.run(stepMap.get(i)!, ...stepColumns.map((name) => name === 'metadata' ? metadata : relinkOutputs(row[name])));
          }
          for (let i = 0; i < run.gens; i++) {
            const row = store.gens[run.firstGen + i];
            insertGen.run(nextGen + i, swapIds(relinkOutputs(row.data), swaps), row.size);
          }
          nextStep += run.lastStep - run.firstStep + 1;
          nextGen += run.gens;
          insertRun.run(runs++, mapVarints(swapIds(relinkOutputs(run.row.data), swaps) as Uint8Array, { 3: () => nextStep - 1 }));
        }
      }
      db.exec('COMMIT');
    } finally { db.close(); }
    // Outputs first: once the store is installed its links must already resolve.
    await copyOutputs(outputs.copies);
    await install(staging, target);
  } finally { await rm(staging, { force: true }); }
  return runs;
}

function withStore<A>(conversationId: string, read: (store: Store) => A): A {
  const db = openDatabase(agyConversationPath(conversationId), true);
  try { return read(readStore(db, conversationId)); } finally { db.close(); }
}

/** Antigravity's own conversation list; a missing or busy index must never fail an edit. */
function forgetSummary(conversationId: string): void {
  try {
    const db = openDatabase(join(agyDataDir(), 'conversation_summaries.db'));
    try { db.prepare('DELETE FROM conversation_summaries WHERE conversation_id = ?').run(conversationId); } finally { db.close(); }
  } catch { /* best effort */ }
}

/**
 * Remove a throwaway native conversation (a title suggestion) entirely: its store, its
 * brain directory, its title annotation and its row in agy's conversation list.
 */
export async function removeAgyConversation(conversationId: string): Promise<void> {
  const store = agyConversationPath(conversationId);
  for (const suffix of ['', '-wal', '-shm']) await rm(`${store}${suffix}`, { force: true });
  await rm(join(agyDataDir(), 'brain', conversationId), { recursive: true, force: true });
  await rm(join(agyDataDir(), 'annotations', `${conversationId}.pbtxt`), { force: true });
  forgetSummary(conversationId);
}

// ---- independent turns ----
/**
 * Present while an independent turn runs in a fresh native conversation. The turn is
 * appended to the main conversation afterwards so later turns see it, as with every other
 * engine. `mergedRuns` is written just before the merged store is installed, so a crash
 * between that and the cleanup is recognised instead of merged twice.
 */
interface Independent { branchId: string; mergedRuns?: number }
const markerPath = (cwd: string, sessionId: string) => agySessionPath(cwd, sessionId).replace(/\.jsonl$/, '.independent.json');
const io = <A>(path: string, action: () => Promise<A>): Effect.Effect<A, FSError> => Effect.tryPromise({
  try: action, catch: (cause) => new FSError({ path, op: 'write', cause }),
});

async function readMarker(path: string): Promise<Independent | undefined> {
  const text = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return undefined; throw error; });
  return text ? JSON.parse(text) as Independent : undefined;
}

async function mergeIndependent(cwd: string, sessionId: string): Promise<void> {
  const marker = markerPath(cwd, sessionId);
  const branch = await readMarker(marker);
  if (!branch) return;
  const branchPath = agyConversationPath(branch.branchId);
  if (await exists(branchPath)) {
    const mainPath = agyConversationPath(sessionId);
    const main = withStore(sessionId, (store) => store);
    const done = branch.mergedRuns !== undefined && main.turns.flatMap((turn) => turn.runs).length === branch.mergedRuns;
    if (!done) {
      const turn = withStore(branch.branchId, (store) => store);
      if (turn.turns.length) {
        const mergedRuns = [...main.turns, ...turn.turns].flatMap((entry) => entry.runs).length;
        await rewriteTranscript(marker, JSON.stringify({ ...branch, mergedRuns } satisfies Independent));
        await compose(main, mainPath, sessionId, [{ store: main, turns: main.turns }, { store: turn, turns: turn.turns }]);
      }
    }
    for (const suffix of ['', '-wal', '-shm']) await rm(`${branchPath}${suffix}`, { force: true });
    forgetSummary(branch.branchId);
  }
  await rm(marker, { force: true });
}

/** Record the fresh native conversation an independent turn runs in. */
export const beginAgyIndependent = (cwd: string, sessionId: string, branchId: string) =>
  io(markerPath(cwd, sessionId), () => writeFile(markerPath(cwd, sessionId), JSON.stringify({ branchId } satisfies Independent), { mode: 0o600 }));
/** Fold a finished (or crashed) independent turn back into the main conversation. */
export const finishAgyIndependent = (cwd: string, sessionId: string) => io(markerPath(cwd, sessionId), () => mergeIndependent(cwd, sessionId));

// ---- turn editing ----
const parseLines = (text: string): AcpObject[] => text.split('\n').filter((line) => line.trim()).map((line) => object(JSON.parse(line)));
const jsonl = (items: AcpObject[]): string => items.map((item) => JSON.stringify(item)).join('\n') + (items.length ? '\n' : '');
const runCount = (store: Store): number => store.turns.reduce((sum, turn) => sum + turn.runs.length, 0);
/** Context occupancy measured before an edit describes a context that no longer exists. */
const isContextUsage = (entry: AcpObject): boolean => entry.type === 'system' && entry.subtype === 'context_usage';

/**
 * An edit in flight: written before the native store is replaced, removed once the display
 * transcript matches it. `runs` tells the two crash points apart — the target store has
 * exactly that many runs only once it was installed (an edit always changes the count of the
 * store it replaces, and a fork's target did not exist before).
 */
interface EditJournal { targetId: string; runs: number; display: string }
const journalPath = (cwd: string, sessionId: string) => agySessionPath(cwd, sessionId).replace(/\.jsonl$/, '.edit.json');

async function settleEdit(cwd: string, sessionId: string): Promise<void> {
  const path = journalPath(cwd, sessionId);
  const text = await readFile(path, 'utf8').catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return undefined; throw error; });
  if (text === undefined) return;
  const journal = JSON.parse(text) as EditJournal;
  const target = agyConversationPath(journal.targetId);
  // Installed → finish it (roll forward); not installed → nothing changed (roll back).
  if (await exists(target) && withStore(journal.targetId, runCount) === journal.runs) {
    await rewriteTranscript(agySessionPath(cwd, journal.targetId), journal.display);
  }
  await rm(path, { force: true });
}

/**
 * Bring a session's two stores back in step: finish or undo an interrupted edit, then fold
 * an interrupted independent turn back in. Every run and every edit starts here, and does
 * not proceed if it fails.
 */
async function settle(cwd: string, sessionId: string): Promise<void> {
  await settleEdit(cwd, sessionId);
  await mergeIndependent(cwd, sessionId);
}
export const settleAgySession = (cwd: string, sessionId: string) => io(agyConversationPath(sessionId), () => settle(cwd, sessionId));

export const editAgyTurn = (cwd: string, sessionId: string, uuid: string | undefined, scope: 'delete' | 'prefix' | 'single') =>
  io(agyConversationPath(sessionId), async () => {
    await settle(cwd, sessionId);
    const displayPath = agySessionPath(cwd, sessionId);
    const entries = parseLines(await readFile(displayPath, 'utf8'));
    let current = -1;
    const byLine = entries.map((entry) => { if (isHumanTurnStart(entry)) current++; return current; });
    const count = current + 1;
    const targetLine = uuid ? entries.findIndex((entry) => entry.uuid === uuid) : entries.length - 1;
    const target = byLine[targetLine];
    if (target === undefined || target < 0) return undefined;
    const store = withStore(sessionId, (value) => value);
    if (store.turns.length !== count) throw new Error('Antigravity native history and display turns differ; refusing to edit the wrong native turn.');
    const keep = new Set(Array.from({ length: count }, (_, i) => i).filter((i) => scope === 'delete' ? i !== target : scope === 'single' ? i === target : i <= target));
    const newId = scope === 'delete' ? sessionId : randomUUID();
    const kept = entries.filter((_, i) => byLine[i] === -1 || keep.has(byLine[i]));
    const selected = kept.filter((entry) => !isContextUsage(entry));
    let previous: string | null = null;
    for (const entry of selected) {
      entry.sessionId = newId;
      if (scope !== 'delete') entry.uuid = randomUUID();
      entry.parentUuid = previous;
      if (typeof entry.uuid === 'string') previous = entry.uuid;
    }
    const turns = store.turns.filter((_, i) => keep.has(i));
    const journal: EditJournal = { targetId: newId, runs: turns.reduce((sum, turn) => sum + turn.runs.length, 0), display: jsonl(selected) };
    await rewriteTranscript(journalPath(cwd, sessionId), JSON.stringify(journal));
    await compose(store, agyConversationPath(sessionId), newId, [{ store, turns }]);
    await settleEdit(cwd, sessionId);
    return { newSessionId: newId, messageCount: selected.length, deletedLineCount: entries.length - kept.length, targetMissed: false,
      recoveryDeletion: scope === 'delete' ? { sourceIds: entries.filter((_, i) => byLine[i] === target).flatMap((entry) => typeof entry.uuid === 'string' ? [entry.uuid] : []), taskIds: [] } : undefined };
  });
