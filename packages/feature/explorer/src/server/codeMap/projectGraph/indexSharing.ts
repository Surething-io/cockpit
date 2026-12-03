import { createHash } from 'node:crypto';
import { AppError } from '@cockpit/effect-core';
import { inSlice } from '../eventLoopBudget';
import type { CodeIndex, IndexedFile, ParsedFile } from './indexModel';

const RELATIONS = ['resolvedImports', 'importedFiles', 'importedBy', 'intraCalls', 'outgoingCalls', 'incomingCalls', 'externalCalls', 'methodCalls'] as const;
type Lookups = Pick<IndexedFile, 'symbolsByName' | 'symbolsByQname' | 'bindingsByLocalName' | 'reexportsByLocalName'>;
type Relations = Pick<IndexedFile, typeof RELATIONS[number]>;
export interface SharedParse { facts: ParsedFile; lookups: Lookups }
interface Entry<A> { key: string; value: A; references: number; bytes: number }
interface Repository {
  roots: number;
  parses: Map<string, Entry<SharedParse>>;
  relations: Map<string, Entry<Relations>[]>;
}
/** Per-file relation digests computed ahead of the commit, with the pooled
 *  entry each one equalled at that time, and the pool generation they saw. */
export interface PreparedRelations {
  generation: number;
  files: Map<string, { key: string; text: string; match?: Entry<Relations> }>;
}
interface Lease {
  repository: string;
  parses: Entry<SharedParse>[];
  relations: Entry<Relations>[];
  bytes: number;
}

// Process-local schema: extraction changes must never reuse an older payload.
const PARSE_SCHEMA = 2;
const HEAP_ESTIMATE_HEADROOM = 1.25;
function parseKey(filePath: string, language: string, hash: string): string {
  return JSON.stringify([PARSE_SCHEMA, filePath, language, hash]);
}

function relationText(value: Relations): string {
  return JSON.stringify(RELATIONS.map(field => {
    const data = value[field];
    return data instanceof Map || data instanceof Set ? [...data] : data;
  }));
}

function parseBytes(facts: ParsedFile): number {
  // Heap estimates, not serialized sizes. Count shared blocks once.
  const structural = 768 + facts.flatSymbols.length * 1024 + facts.rawCalls.length * 96
    + facts.importBindings.length * 192 + facts.importSpecifiers.length * 64
    + facts.literals.length * 128 + facts.comments.length * 48;
  // Retain the former 4000 bytes/symbol safety floor (with headroom) for
  // symbol-heavy languages; the TypeScript measurements alone understate them.
  return Math.max(structural, facts.flatSymbols.length * 4000 / HEAP_ESTIMATE_HEADROOM);
}

/** Published roots own the pool. Unpublished builds may read it but never retain
 * entries. All payloads are read-only after publication; a revision builds fresh
 * relation collections before interning, including its incoming-edge inversion. */
export class IndexSharing {
  private readonly repositories = new Map<string, Repository>();
  private readonly leases = new Map<string, Lease>();
  private bytes = 0;
  /** Bumped on every publish: a preparation older than this may have missed
   *  entries it should share. */
  private generation = 0;

  findParse(repository: string, filePath: string, language: string, hash: string): SharedParse | undefined {
    return this.repositories.get(repository)?.parses.get(parseKey(filePath, language, hash))?.value;
  }

  /** The CPU-heavy half of publishing (serialize + hash + equality per file),
   * sliced so it never holds the main thread. Runs before the owner's
   * generation/HEAD checks; only reads the pool. `index` must be the
   * unpublished revision, whose relation collections nothing else mutates. */
  async prepareRelations(index: CodeIndex, repository: string): Promise<PreparedRelations> {
    const prepared: PreparedRelations = { generation: this.generation, files: new Map() };
    for (const [filePath, file] of index.files) {
      await inSlice(() => {
        const text = relationText(file);
        const key = JSON.stringify([filePath, createHash('sha256').update(text).digest('hex')]);
        // The digest locates candidates; equality establishes safe sharing.
        // Re-read the pool each step: it may change while this loop yields.
        const match = this.repositories.get(repository)?.relations.get(key)?.find(entry => relationText(entry.value) === text);
        prepared.files.set(filePath, { key, text, match });
      });
    }
    return prepared;
  }

  /** False once another root has been published since `prepared` began: its
   *  matches would miss that root's entries, so prepare again before the commit. */
  isCurrent(prepared: PreparedRelations): boolean {
    return prepared.generation === this.generation;
  }

  /** Synchronous commit, called only after the owner's generation/HEAD checks.
   * Retain the new root before releasing the old one so equal blocks survive.
   * Pooled values are immutable, so a match found by `prepareRelations` is
   * still equal now if it is still pooled; one released in between is not
   * reused. Entries pooled in between are excluded by the caller checking
   * `isCurrent` first. */
  publish(index: CodeIndex, repository: string, hashes: ReadonlyMap<string, string>, facts: Map<string, ParsedFile | null>, prepared: PreparedRelations): void {
    if (!this.isCurrent(prepared)) throw new AppError({ message: 'Index relations were prepared against an older shared pool' });
    let repo = this.repositories.get(repository);
    if (!repo) {
      repo = { roots: 0, parses: new Map(), relations: new Map() };
      this.repositories.set(repository, repo);
    }
    repo.roots++;
    this.generation++;
    const lease: Lease = { repository, parses: [], relations: [], bytes: 1024 + hashes.size * 512 };
    for (const [filePath, file] of index.files) {
      const parsed = facts.get(filePath)!;
      const key = parseKey(filePath, file.language, hashes.get(filePath)!);
      let parse = repo.parses.get(key);
      if (!parse) {
        parse = { key, value: { facts: parsed, lookups: {
          symbolsByName: file.symbolsByName, symbolsByQname: file.symbolsByQname,
          bindingsByLocalName: file.bindingsByLocalName, reexportsByLocalName: file.reexportsByLocalName,
        } }, references: 0, bytes: parseBytes(parsed) };
        repo.parses.set(key, parse);
        this.bytes += parse.bytes;
      }
      facts.set(filePath, parse.value.facts);
      const shared = parse.value.facts;
      file.symbolsTree = shared.symbolsTree;
      file.flatSymbols = shared.flatSymbols;
      file.literals = shared.literals;
      file.comments = shared.comments;
      file.sourceHash = shared.sourceHash;
      file.importBindings = shared.importBindings;
      Object.assign(file, parse.value.lookups);
      parse.references++;
      lease.parses.push(parse);

      const { key: relationKey, text, match } = prepared.files.get(filePath)!;
      const bucket = repo.relations.get(relationKey) ?? [];
      let relation = match && bucket.includes(match) ? match : undefined;
      if (!relation) {
        const value: Relations = {
          resolvedImports: file.resolvedImports, importedFiles: file.importedFiles, importedBy: file.importedBy,
          intraCalls: file.intraCalls, outgoingCalls: file.outgoingCalls, incomingCalls: file.incomingCalls,
          externalCalls: file.externalCalls, methodCalls: file.methodCalls,
        };
        relation = { key: relationKey, value, references: 0, bytes: 768 + Buffer.byteLength(text) * 2 };
        bucket.push(relation);
        repo.relations.set(relationKey, bucket);
        this.bytes += relation.bytes;
      }
      Object.assign(file, relation.value);
      relation.references++;
      lease.relations.push(relation);
    }
    this.release(index.cwd);
    this.leases.set(index.cwd, lease);
    this.bytes += lease.bytes;
  }

  release(cwd: string): void {
    const lease = this.leases.get(cwd);
    if (!lease) return;
    this.leases.delete(cwd);
    this.bytes -= lease.bytes;
    const repo = this.repositories.get(lease.repository)!;
    repo.roots--;
    for (const entry of lease.parses) if (--entry.references === 0) {
      repo.parses.delete(entry.key);
      this.bytes -= entry.bytes;
    }
    for (const entry of lease.relations) if (--entry.references === 0) {
      const bucket = repo.relations.get(entry.key)!;
      bucket.splice(bucket.indexOf(entry), 1);
      if (!bucket.length) repo.relations.delete(entry.key);
      this.bytes -= entry.bytes;
    }
    if (!repo.roots) this.repositories.delete(lease.repository);
  }

  has(cwd: string): boolean { return this.leases.has(cwd); }
  // Allow for string backing stores, map capacity and metadata not represented
  // by the structural estimates. This remains a best-effort eviction budget.
  estimatedBytes(): number { return Math.ceil(this.bytes * HEAP_ESTIMATE_HEADROOM); }

  stats(): { roots: number; repositories: number; parses: number; relations: number; estimatedBytes: number } {
    let parses = 0, relations = 0;
    for (const repo of this.repositories.values()) {
      parses += repo.parses.size;
      for (const bucket of repo.relations.values()) relations += bucket.length;
    }
    return { roots: this.leases.size, repositories: this.repositories.size, parses, relations, estimatedBytes: this.estimatedBytes() };
  }
}
