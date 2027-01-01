import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(new URL('../functions/android.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const locationFor = async (fetch) => {
  const exports = {};
  new Function('exports', 'fetch', compiled)(exports, fetch);
  const response = await exports.onRequest({});
  assert.equal(response.status, 302);
  assert.match(response.headers.get('Cache-Control'), /no-store/);
  return response.headers.get('Location');
};
const apk = 'https://github.com/Surething-io/cockpit/releases/download/v1.2.3/OpenCockpit-1.2.3-android.apk';
const releasePage = 'https://github.com/Surething-io/cockpit/releases/latest';

test('/android leads to the APK of the newest release', async () => {
  assert.equal(await locationFor(async () => Response.json({ version: '1.2.3', android: { url: apk } })), apk);
});
test('/android leads to the release page when there is no usable answer', async () => {
  const answers = [
    async () => { throw new Error('offline'); },
    async () => new Response('no', { status: 404 }),
    async () => new Response('<html>'),
    ...[null, {}, { android: {} }, { android: { url: 1 } }, { android: { url: 'https://example.com/a.apk' } }, { android: { url: apk.replace('.apk', '.zip') } }, { android: { url: apk.replace('v1.2.3', '../../../../x/y') } }]
      .map((body) => async () => Response.json(body)),
  ];
  for (const answer of answers) assert.equal(await locationFor(answer), releasePage);
});
