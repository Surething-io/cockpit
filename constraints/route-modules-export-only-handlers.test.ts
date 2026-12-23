/**
 * A Next.js route file may export only its handlers and segment config; any
 * other value fails the production build's type check, which neither `tsc` nor
 * the dev server reports. Most routes are `export * from` a package module, so
 * the rule reaches those modules too: shared logic lives beside `api/`, not in it.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { expect, it } from 'vitest';

const ROOT = join(__dirname, '..');
const ALLOWED = new Set([
  'GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS',
  'config', 'generateStaticParams', 'revalidate', 'dynamic', 'dynamicParams',
  'fetchCache', 'preferredRegion', 'runtime', 'maxDuration',
]);

/** `@cockpit/feature-x/server/api/y` → its source file, by the packages' `./server/*` export rule. */
function sourceOf(specifier: string): string {
  const m = /^@cockpit\/feature-([^/]+)\/(.+)$/.exec(specifier);
  const file = m && join(ROOT, 'packages/feature', m[1], 'src', `${m[2]}.ts`);
  if (!file || !existsSync(file)) throw new Error(`cannot follow "export * from '${specifier}'"`);
  return file;
}

/** `x`, or every name in `{ GET, PUT: b }` / `[a]`. */
function boundNames(name: ts.BindingName): string[] {
  return ts.isIdentifier(name) ? [name.text] : name.elements.flatMap((e) => (ts.isOmittedExpression(e) ? [] : boundNames(e.name)));
}

/** Names of the values (not types) a module exports, following `export *`. */
function exportedValues(file: string, text = readFileSync(file, 'utf8')): string[] {
  const names: string[] = [];
  for (const node of ts.createSourceFile(file, text, ts.ScriptTarget.Latest).statements) {
    if (ts.isExportDeclaration(node)) {
      if (node.isTypeOnly) continue;
      if (!node.exportClause) names.push(...exportedValues(sourceOf((node.moduleSpecifier as ts.StringLiteral).text)));
      else if (ts.isNamedExports(node.exportClause)) names.push(...node.exportClause.elements.filter((e) => !e.isTypeOnly).map((e) => e.name.text));
      else names.push(node.exportClause.name.text);
    } else if (ts.isExportAssignment(node)) {
      names.push('default');
    } else if (ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) {
      if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) continue;
      if (ts.isVariableStatement(node)) {
        for (const d of node.declarationList.declarations) names.push(...boundNames(d.name));
      } else names.push((node as ts.FunctionDeclaration | ts.ClassDeclaration).name?.text ?? 'default');
    }
  }
  return names;
}

const extras = (names: string[]) => names.filter((n) => !ALLOWED.has(n));

it('every route exports only handlers and segment config', () => {
  const routes = readdirSync(join(ROOT, 'src/app'), { recursive: true, encoding: 'utf8' }).filter((f) => /(^|[\\/])route\.ts$/.test(f));
  expect(routes.length).toBeGreaterThan(100);
  const wrong = routes.map((r) => [r, extras(exportedValues(join(ROOT, 'src/app', r)))] as const).filter(([, names]) => names.length);
  expect(wrong).toEqual([]);
});

it('sees a helper, but not a type, exported next to a handler', () => {
  const text = 'export const runtime = "nodejs"; export interface A {} export type B = 1; export function helper() {} const x = 1; export { x as y, type A as C }; export const { GET, PUT: z } = r;';
  expect(extras(exportedValues('probe.ts', text))).toEqual(['helper', 'y', 'z']);
});
