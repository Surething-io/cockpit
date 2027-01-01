// Build the Android app: dist/OpenCockpit-<version>-android.apk, with the version of the npm package.
//
//   node scripts/build-apk.mjs                 # needs ANDROID_KEYSTORE_BASE64, ANDROID_KEYSTORE_PASSWORD
//   node scripts/build-apk.mjs --debug-key     # for an emulator; the file name ends in -debug.apk
//
// Android installs an update only if it has the key of the installed app, so a release needs the one
// release key. Gradle signs with the key of the Expo template, which is public; this replaces that.
import { execFileSync } from 'child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { homedir, tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { mobileShellHash } from '../../desktop/scripts/shellHash.mjs';

const MOBILE = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(join(MOBILE, '..', 'package.json'), 'utf8'));
const debugKey = process.argv.includes('--debug-key');
// The build itself has no use for the key.
const { ANDROID_KEYSTORE_BASE64, ANDROID_KEYSTORE_PASSWORD, ...env } = process.env;
const shellHash = mobileShellHash(join(MOBILE, '..'));
const buildEnv = { ...env, SHELL_HASH: shellHash }; // app.config.ts puts it into the app
if (!debugKey && !(ANDROID_KEYSTORE_BASE64 && ANDROID_KEYSTORE_PASSWORD)) {
  console.error('ANDROID_KEYSTORE_BASE64 and ANDROID_KEYSTORE_PASSWORD are not set. Pass --debug-key for a build that is not released.');
  process.exit(2);
}

const run = (command, args, options) => execFileSync(command, args, { cwd: MOBILE, stdio: 'inherit', ...options });
console.log(`Building OpenCockpit for Android ${version} (shell ${shellHash})`);
run('npx', ['expo', 'prebuild', '--platform', 'android', '--clean', '--no-install'], { env: { ...buildEnv, CI: '1' } });
run('./gradlew', ['assembleRelease'], { cwd: join(MOBILE, 'android'), env: buildEnv });

const built = join(MOBILE, 'android/app/build/outputs/apk/release/app-release.apk');
const out = join(MOBILE, 'dist', `OpenCockpit-${version}-android${debugKey ? '-debug' : ''}.apk`);
mkdirSync(dirname(out), { recursive: true });
if (debugKey) {
  copyFileSync(built, out);
} else {
  const sdk = process.env.ANDROID_HOME ?? join(homedir(), 'Library/Android/sdk');
  const tools = readdirSync(join(sdk, 'build-tools')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
  const apksigner = join(sdk, 'build-tools', tools, 'apksigner');
  rmSync(out, { force: true });
  const dir = mkdtempSync(join(tmpdir(), 'opencockpit-key-')); // readable by this user only
  try {
    const keystore = join(dir, 'release.p12');
    writeFileSync(keystore, Buffer.from(ANDROID_KEYSTORE_BASE64, 'base64'), { mode: 0o600 });
    run(apksigner, ['sign', '--ks', keystore, '--ks-pass', 'env:ANDROID_KEYSTORE_PASSWORD', '--v4-signing-enabled', 'false', '--out', out, built],
      { env: { ...buildEnv, ANDROID_KEYSTORE_PASSWORD } });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  run(apksigner, ['verify', '--print-certs', out]);
}
console.log(out);
