/**
 * The one encoding for composite Map/Set keys in the code graph: two keys are equal
 * exactly when their field lists are equal.
 *
 * Joining fields with a separator is not that: names come from source text
 * (quoted property keys, Rust generics, package specifiers, file paths) and
 * may contain any separator, so `a|b`+`c` and `a`+`b|c` collide — and a plain
 * concatenation collides without even that (`a`+`bc` = `ab`+`c`), which once
 * merged distinct call edges into one and dropped the rest
 * (server/codeMap/projectGraph/edgeIdentity.test.ts). JSON quoting is
 * injective for strings and numbers, and a key is never parsed back.
 *
 * constraints/composite-keys-use-tuple-key.test.ts keeps every composite key
 * in server/codeMap and common/syntax on this function.
 */
export function tupleKey(...fields: Array<string | number>): string {
  return JSON.stringify(fields);
}
