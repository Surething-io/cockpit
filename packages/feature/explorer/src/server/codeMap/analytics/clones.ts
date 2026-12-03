/**
 * Structural clone candidates: functions / methods whose syntax trees have the
 * same shape once local names, field names, literals and keywords are dropped.
 * What stays is the shape of the tree, the operators and the names of the
 * functions called — two functions that filter-then-map with different
 * variable names and predicates score 1.0.
 *
 * Each function becomes a SET of fingerprints (one per syntax node: the node's
 * label with its children's labels, and with its children's fingerprints), and
 * two functions score the Jaccard similarity of their sets. Pairs are found
 * with prefix filtering, so a scope is never compared all-pairs.
 *
 * A candidate is a shape match, not a verdict: two functions can share a shape
 * and encode different knowledge (merging those makes things worse), and one
 * piece of knowledge can be written in two shapes (this cannot see that).
 */
import type { Node } from 'web-tree-sitter';
import { inSlice, sortInSlices } from '../eventLoopBudget';

export interface CloneTarget {
  qualifiedName: string;
  kind: string;
  startLine: number;
  endLine: number;
  declLine: number;
}

export interface CloneUnit {
  filePath: string;
  qualifiedName: string;
  startLine: number;
  endLine: number;
  declLine: number;
  /** Normalized syntax nodes owned by the function. */
  nodes: number;
  /** Fingerprint set, sorted ascending. */
  fingerprints: Uint32Array;
}

export interface ClonePair {
  score: number;
  a: CloneSide;
  b: CloneSide;
}

export type CloneSide = Omit<CloneUnit, 'fingerprints'>;

const COMMENT = /comment$/;
const IDENTIFIER = new Set([
  'identifier', 'property_identifier', 'shorthand_property_identifier', 'shorthand_property_identifier_pattern',
  'private_property_identifier', 'field_identifier', 'shorthand_field_identifier', 'type_identifier',
  'statement_identifier', 'package_identifier',
]);
const CALL = new Set(['call_expression', 'call', 'new_expression', 'macro_invocation']);
const MEMBER = new Set(['member_expression', 'attribute', 'selector_expression', 'field_expression', 'scoped_identifier']);
/** Anonymous tokens kept: operators. Keywords and punctuation are dropped. */
const OPERATOR = /^[^A-Za-z0-9_\s()[\]{},;:.'"`]+$/;

function calleeOf(call: Node): Node | null {
  return call.childForFieldName('function') ?? call.childForFieldName('constructor') ?? call.childForFieldName('macro');
}

function memberName(member: Node): Node | null {
  return member.childForFieldName('property') ?? member.childForFieldName('attribute')
    ?? member.childForFieldName('field') ?? member.childForFieldName('name');
}

/** A called function's or method's own name is kept; every other name is not. */
function isCalleeName(n: Node): boolean {
  const p = n.parent;
  if (!p) return false;
  if (CALL.has(p.type)) return calleeOf(p)?.id === n.id;
  if (MEMBER.has(p.type) && memberName(p)?.id === n.id) {
    const call = p.parent;
    return !!call && CALL.has(call.type) && calleeOf(call)?.id === p.id;
  }
  return false;
}

function kept(n: Node): boolean {
  if (COMMENT.test(n.type)) return false;
  if (n.isNamed) return true;
  // `and` / `or` / `not` / `in` are operators spelled as words.
  return OPERATOR.test(n.type) || !!n.parent?.type.endsWith('operator');
}

function label(n: Node): string {
  if (IDENTIFIER.has(n.type)) return isCalleeName(n) ? `call:${n.text}` : 'id';
  return n.type;
}

/** FNV-1a, 32-bit. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Walk steps per slice: a few ms of work at the measured ~1 µs per step. */
const WALK_BATCH = 2000;

export interface FingerprintOptions {
  /** Minimum lines from the declaration to the end (default 4). */
  minLines?: number;
  /** Minimum normalized syntax nodes (default 20). */
  minNodes?: number;
}

/**
 * Fingerprint every function / method in `symbols` that clears the size floor.
 * A node belongs to the smallest function whose lines contain it, so a nested function's body is not charged to its parent; inline callbacks
 * that are not symbols stay with the function around them.
 * The walk runs in bounded `inSlice` batches (eventLoopBudget.ts): one dense
 * file is 150 ms+ of main-thread work otherwise. The caller must keep `root`'s
 * tree alive until the returned promise settles.
 */
export async function computeFingerprints(
  root: Node,
  filePath: string,
  symbols: readonly CloneTarget[],
  options: FingerprintOptions = {},
): Promise<CloneUnit[]> {
  const minLines = options.minLines ?? 4;
  const minNodes = options.minNodes ?? 20;
  const fns = symbols.filter(s => (s.kind === 'function' || s.kind === 'method') && s.endLine - s.declLine + 1 >= minLines);
  if (!fns.length) return [];

  const owner = new Map<number, CloneTarget | null>();
  const ownerOf = (line: number) => {
    let o = owner.get(line);
    if (o === undefined) {
      o = null;
      for (const s of fns) if (s.startLine <= line && line <= s.endLine && (!o || s.endLine - s.startLine < o.endLine - o.startLine)) o = s;
      owner.set(line, o);
    }
    return o;
  };

  const sets = new Map<CloneTarget, Set<number>>();
  const counts = new Map<CloneTarget, number>();
  // Post-order walk: a node's fingerprints need its children's labels and h1s.
  const labels = new Map<number, string>();
  const h1s = new Map<number, number>();
  const stack: Array<{ n: Node; done: boolean }> = [{ n: root, done: false }];
  // One step = one stack entry; a batch is a bounded slice of the walk.
  const step = () => {
    const top = stack.pop()!;
    const n = top.n;
    if (!top.done) {
      stack.push({ n, done: true });
      for (let i = n.childCount - 1; i >= 0; i--) {
        const c = n.child(i);
        if (c && kept(c)) stack.push({ n: c, done: false });
      }
      return;
    }
    const own = label(n);
    const children: Node[] = [];
    for (let i = 0; i < n.childCount; i++) {
      const c = n.child(i);
      if (c && labels.has(c.id)) children.push(c);
    }
    const h1 = hash(`${own}(${children.map(c => labels.get(c.id)).join(',')})`);
    labels.set(n.id, own);
    h1s.set(n.id, h1);
    // The file root and other enclosing nodes start inside a function's first
    // line too; a node belongs to a function only if it ends inside it.
    const fn = n.isNamed ? ownerOf(n.startPosition.row + 1) : null;
    if (!fn || n.endPosition.row + 1 > fn.endLine) return;
    counts.set(fn, (counts.get(fn) ?? 0) + 1);
    if (!children.length) return; // a leaf already shows up in its parent's fingerprints
    let set = sets.get(fn);
    if (!set) sets.set(fn, set = new Set());
    set.add(h1);
    set.add(hash(`${own}[${children.map(c => h1s.get(c.id)).join(',')}]`));
  };
  while (stack.length) {
    await inSlice(() => { for (let k = 0; k < WALK_BATCH && stack.length; k++) step(); });
  }

  const out: CloneUnit[] = [];
  for (const fn of fns) {
    const nodes = counts.get(fn) ?? 0;
    const set = sets.get(fn);
    if (nodes < minNodes || !set) continue;
    out.push({
      filePath,
      qualifiedName: fn.qualifiedName,
      startLine: fn.startLine,
      endLine: fn.endLine,
      declLine: fn.declLine,
      nodes,
      fingerprints: Uint32Array.from(set).sort(),
    });
  }
  return out;
}

function jaccard(a: Uint32Array, b: Uint32Array): number {
  let i = 0, j = 0, shared = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { shared++; i++; j++; } else if (a[i] < b[j]) i++; else j++;
  }
  return shared / (a.length + b.length - shared);
}

const overlaps = (a: CloneUnit, b: CloneUnit) =>
  a.filePath === b.filePath && a.startLine <= b.endLine && b.startLine <= a.endLine;

function side({ fingerprints: _, ...rest }: CloneUnit): CloneSide {
  return rest;
}

/**
 * Every pair scoring at least `threshold`, best first. Prefix filtering: order
 * each set by global rarity; two sets with Jaccard ≥ t must share an element
 * among the first |A| − ⌈t·|A|⌉ + 1 of each, so only those are indexed.
 * A function nested inside another is never paired with it.
 * Yields between units (eventLoopBudget.ts): a whole project is ~0.3-0.7 s of
 * main-thread work in one call otherwise.
 */
export async function findClonePairs(units: readonly CloneUnit[], threshold: number): Promise<ClonePair[]> {
  const freq = new Map<number, number>();
  for (const u of units) await inSlice(() => { for (const f of u.fingerprints) freq.set(f, (freq.get(f) ?? 0) + 1); });
  const rarest = (a: number, b: number) => (freq.get(a)! - freq.get(b)!) || a - b;

  const posting = new Map<number, number[]>();
  const pairs: ClonePair[] = [];
  for (const [i, u] of units.entries()) {
    await inSlice(() => {
      const ordered = Array.from(u.fingerprints).sort(rarest);
      const prefix = ordered.slice(0, ordered.length - Math.ceil(threshold * ordered.length) + 1);
      const candidates = new Set<number>();
      for (const f of prefix) for (const j of posting.get(f) ?? []) candidates.add(j);
      for (const j of candidates) {
        const v = units[j];
        const small = Math.min(u.fingerprints.length, v.fingerprints.length);
        const large = Math.max(u.fingerprints.length, v.fingerprints.length);
        if (small < threshold * large || overlaps(u, v)) continue;
        const score = jaccard(u.fingerprints, v.fingerprints);
        if (score >= threshold) pairs.push({ score: Math.round(score * 100) / 100, a: side(v), b: side(u) });
      }
      for (const f of prefix) {
        let list = posting.get(f);
        if (!list) posting.set(f, list = []);
        list.push(i);
      }
    });
  }
  // Equal scores: the bigger copy first — it costs more to keep in step.
  // Keys are built once, not per comparison, and compared with the collator
  // localeCompare uses; the sort itself is sliced like the loop above.
  const collate = new Intl.Collator().compare;
  const keyed = pairs.map(p => ({ p, size: Math.min(p.a.nodes, p.b.nodes), a: sideKey(p.a), b: sideKey(p.b) }));
  const sorted = await sortInSlices(keyed, (x, y) => y.p.score - x.p.score || y.size - x.size || collate(x.a, y.a) || collate(x.b, y.b));
  return sorted.map(k => k.p);
}

const sideKey = (s: CloneSide) => `${s.filePath}:${String(s.startLine).padStart(8, '0')}`;

export interface CloneGroup {
  /** Every function linked to another in the group by a pair ≥ threshold, by path. */
  members: CloneSide[];
  /** Weakest and strongest pair inside the group. Groups are connected
   *  components, so two members may only be linked through a third. */
  minScore: number;
  maxScore: number;
  pairs: number;
}

/** Fold pairs into groups so N copies read as one finding, not N·(N−1)/2 pairs.
 *  Strongest first, then the group with the most code in it. */
export function groupClonePairs(pairs: readonly ClonePair[]): CloneGroup[] {
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  const sides = new Map<string, CloneSide>();
  for (const { a, b } of pairs) {
    for (const s of [a, b]) {
      const k = sideKey(s);
      if (!sides.has(k)) { sides.set(k, s); parent.set(k, k); }
    }
    parent.set(find(sideKey(a)), find(sideKey(b)));
  }
  const groups = new Map<string, CloneGroup>();
  for (const p of pairs) {
    const root = find(sideKey(p.a));
    const g = groups.get(root);
    if (!g) groups.set(root, { members: [], minScore: p.score, maxScore: p.score, pairs: 1 });
    else { g.minScore = Math.min(g.minScore, p.score); g.maxScore = Math.max(g.maxScore, p.score); g.pairs++; }
  }
  for (const [k, s] of sides) groups.get(find(k))!.members.push(s);
  const nodes = (g: CloneGroup) => g.members.reduce((n, m) => n + m.nodes, 0);
  return [...groups.values()]
    .map(g => ({ ...g, members: g.members.sort((x, y) => sideKey(x).localeCompare(sideKey(y))) }))
    .sort((x, y) => y.maxScore - x.maxScore || nodes(y) - nodes(x) || sideKey(x.members[0]).localeCompare(sideKey(y.members[0])));
}
