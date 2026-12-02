/**
 * Modules of a scope, from folders alone: the outermost unit maps describe.
 *
 * A package — a folder below the scope holding a manifest (`package.json`,
 * `pyproject.toml`, `go.mod`, `Cargo.toml`, …) — is a module of its own; a file
 * belongs to its nearest package. Every other file starts in the scope's child
 * folder holding it (files directly in the scope form the scope's own module).
 * Then, while one module holds more than `SPLIT_SHARE` of the scope's files and
 * has sub-folders, it is split into them — its own direct files stay a module
 * named after it. Deterministic, syntax-free, and stable under small edits; a
 * repo that declares its layering passes `layers` instead.
 */
export const MANIFESTS = ['package.json', 'pyproject.toml', 'setup.py', 'go.mod', 'Cargo.toml'];
export const SPLIT_SHARE = 0.4;

/** Module (a folder path, or the scope itself for its direct files) of each path.
 *  `packages`: folders holding a manifest; the scope folder itself is ignored. */
export function assignModules(paths: readonly string[], directory: string, packages: ReadonlySet<string> = new Set()): Map<string, string> {
  const base = directory === '.' ? '' : directory.replace(/\/$/, '');
  const root = base || '.';
  const groupOf = new Map<string, string>();
  /** The folder one level below `group` that holds `p`, or null when `p` is directly in it. */
  const childOf = (p: string, group: string): string | null => {
    const prefix = group === root ? (base ? base + '/' : '') : group + '/';
    const rest = p.slice(prefix.length);
    const slash = rest.indexOf('/');
    return slash < 0 ? null : prefix + rest.slice(0, slash);
  };
  /** The nearest package folder strictly below the scope that holds `p`. */
  const packageOf = (p: string): string | null => {
    for (let d = p.lastIndexOf('/'); d > 0; d = p.lastIndexOf('/', d - 1)) {
      const dir = p.slice(0, d);
      if (dir === base) return null;
      if (packages.has(dir)) return dir;
    }
    return null;
  };
  for (const p of paths) groupOf.set(p, packageOf(p) ?? childOf(p, root) ?? root);
  for (;;) {
    const members = new Map<string, string[]>();
    for (const [p, g] of groupOf) {
      let list = members.get(g);
      if (!list) { list = []; members.set(g, list); }
      list.push(p);
    }
    const splittable = [...members]
      .filter(([g, list]) => g !== root && list.length > SPLIT_SHARE * paths.length && list.some((p) => childOf(p, g)))
      .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))[0];
    if (!splittable) return groupOf;
    const [g, list] = splittable;
    for (const p of list) groupOf.set(p, childOf(p, g) ?? g);
  }
}

