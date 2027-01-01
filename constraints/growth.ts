/**
 * How much longer `run` takes on an input `factor` times larger: about `factor` for linear
 * work, `factor`² for quadratic. For a test that guards against a quadratic pass: a limit in
 * milliseconds measures the machine, and fails on a slow or busy one.
 *
 * `prepare(n)` builds the input, which is not timed. The best of several rounds counts, both
 * sizes in each round, so what else the machine does meanwhile hits neither size alone.
 */
export function growth<T>(n: number, factor: number, prepare: (n: number) => T, run: (input: T) => unknown, rounds = 5): number {
  const small = prepare(n);
  const large = prepare(n * factor);
  const time = (input: T) => { const t = performance.now(); run(input); return performance.now() - t; };
  time(small); // compiles the code
  let a = Infinity;
  let b = Infinity;
  for (let i = 0; i < rounds; i++) {
    a = Math.min(a, time(small));
    b = Math.min(b, time(large));
  }
  return b / a;
}
