// Record SHA-256 for every app of a release: desktop and Android.
//
//   node desktop/scripts/checksums.mjs <artifact dir>...
//
// Writes two files:
//   - <root>/desktop-checksums.json — the zips `cockpit app install` downloads,
//     plus the shell fingerprint they were built from (see shellHash.mjs).
//     Shipped inside the npm package; it vouches for the download and tells a
//     running app whether this release changes the shell at all. The phone app
//     reads its own part, `android`: the fingerprint and where the APK is.
//   - <first dir>/SHA256SUMS — every artifact, attached to the GitHub Release
//     for people who download a .dmg / .zip / .apk by hand.
import { createHash } from 'crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'fs';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { mobileShellHash, shellHash } from './shellHash.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const dirs = process.argv.slice(2);
if (dirs.length === 0) {
  console.error('usage: checksums.mjs <artifact dir>...');
  process.exit(2);
}

const ARTIFACT = new RegExp(`^OpenCockpit-${version.replace(/\./g, '\\.')}-(?:(?:mac|win)-[\\w-]+\\.(?:zip|dmg)|android\\.apk)$`);
const all = {};
for (const dir of dirs) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (!statSync(path).isFile() || !ARTIFACT.test(name)) continue;
    if (all[name]) throw new Error(`duplicate artifact ${name}`);
    all[name] = createHash('sha256').update(readFileSync(path)).digest('hex');
  }
}

const zips = Object.fromEntries(Object.entries(all).filter(([name]) => name.endsWith('.zip')));
if (Object.keys(zips).length === 0) {
  console.error(`no OpenCockpit-${version}-*.zip artifacts found in ${dirs.join(', ')}`);
  process.exit(1);
}

const apk = Object.keys(all).find((name) => name.endsWith('.apk'));
const android = apk && { shellHash: mobileShellHash(ROOT), url: `https://github.com/Surething-io/cockpit/releases/download/v${version}/${apk}` };
writeFileSync(
  join(ROOT, 'desktop-checksums.json'),
  JSON.stringify({ version, shellHash: shellHash(ROOT), files: zips, android }, null, 2) + '\n',
);
const sums = Object.entries(all)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([name, sha]) => `${sha}  ${name}`)
  .join('\n');
writeFileSync(join(dirs[0], 'SHA256SUMS'), sums + '\n');
console.log(sums);
