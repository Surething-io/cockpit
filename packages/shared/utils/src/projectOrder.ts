/**
 * Comparator putting project paths in sidebar order. Every board that lists
 * things by project sorts with it, so a project sits in the same place on all
 * of them. Projects not open in the sidebar go last, by path.
 */
export function byProjectOrder(projectOrder: readonly string[]): (a: string, b: string) => number {
  const ranks = new Map(projectOrder.map((cwd, index) => [cwd, index]));
  const rank = (cwd: string) => ranks.get(cwd) ?? projectOrder.length;
  return (a, b) => rank(a) - rank(b) || a.localeCompare(b);
}
