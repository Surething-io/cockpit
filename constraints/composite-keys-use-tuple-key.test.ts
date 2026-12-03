/**
 * Constraint: CompositeKeysUseTupleKey (correctness, L1 static).
 *
 * In the code graph (server/codeMap and common/syntax), a Map/Set key built
 * from more than one field goes through `tupleKey` (common/syntax/tupleKey.ts),
 * never a template literal. Two keys must be equal exactly when their fields are; joined text is not that. Names come
 * from source text and may contain any separator, and a key with none at all
 * merges `a`+`bc` with `ab`+`c`.
 *
 * Why: external and method call edges were keyed by plain concatenation, so
 * distinct edges of one caller merged into the first and the rest vanished
 * from the index (projectGraph/edgeIdentity.test.ts). Fixing that one site
 * left a set seeded in the old format and probed in the new one, which is
 * why the rule is global, not per site.
 *
 * Detected shapes: a template literal with two or more `${}` that initialises
 * a `const …key…` / `…Key…`, or is passed straight to `.get/.has/.add/.set/
 * .delete`. Public identifiers (`file#qname` in API payloads) are formats,
 * not keys, and are out of scope.
 */
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';
import { describe, expect, it } from 'vitest';

const ROOT = process.env.CONSTRAINT_ROOT ?? join(__dirname, '..');
const SCOPES = ['packages/feature/explorer/src/server/codeMap', 'packages/feature/explorer/src/common/syntax'];

function* sourceFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name);
    if (statSync(abs).isDirectory()) yield* sourceFiles(abs);
    else if (/\.ts$/.test(name) && !/\.test\.ts$/.test(name)) yield abs;
  }
}

const TEMPLATE_2 = '`[^`]*\\$\\{[^`]*\\$\\{[^`]*`';
const KEY_CONST = new RegExp(`\\bconst\\s+\\w*[kK]ey\\w*\\s*=\\s*${TEMPLATE_2}`);
const KEY_CALL = new RegExp(`\\.(?:get|has|add|set|delete)\\(\\s*${TEMPLATE_2}`);

describe('CompositeKeysUseTupleKey', () => {
  it('no codeMap composite key is a template literal', () => {
    const offenders: string[] = [];
    for (const abs of SCOPES.flatMap(s => [...sourceFiles(join(ROOT, s))])) {
      readFileSync(abs, 'utf8').split('\n').forEach((line, i) => {
        if (line.trimStart().startsWith('//') || line.trimStart().startsWith('*')) return;
        if (KEY_CONST.test(line) || KEY_CALL.test(line)) offenders.push(`${relative(ROOT, abs)}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
