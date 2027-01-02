/**
 * Detect whether the bundled agent CLIs actually landed for the current platform.
 *
 * The bundled chat engines run a native binary that ships as an OPTIONAL dependency, one sub-package
 * per platform:
 *
 *   Claude  @anthropic-ai/claude-agent-sdk-<platform>-<arch>/claude
 *   Codex   @openai/codex-<platform>-<arch>/vendor/<target-triple>/bin/codex
 *   Grok    @xai-official/grok/bin/grok-native, or on Windows
 *           @xai-official/grok-win32-<arch>/bin/grok.exe (both extracted at install time)
 *
 * npm can silently skip an optional sub-package during an in-place `npm i -g` upgrade when the
 * parent's version bumps. The install still exits 0, so nothing notices until a message is sent:
 *
 *   Claude  hard failure — the SDK throws "Native CLI binary for <platform> not found".
 *           It performs no PATH lookup, so there is no second chance.
 *   Codex   worse, because it looks like success — the engine falls back to whatever `codex`
 *           is on PATH, which is an unpinned version the SDK was never paired with.
 *
 * `cockpit update`, postinstall, and CLI startup all call this so the problem is surfaced (and
 * repaired) BEFORE the user hits it mid-chat.
 */
import { createRequire } from 'module';
import { existsSync, readdirSync, readFileSync, writeFileSync, renameSync, chmodSync } from 'fs';
import { join, dirname } from 'path';
import { brotliDecompressSync } from 'zlib';

const require = createRequire(import.meta.url);

/** Resolve a platform sub-package's directory, or null when it is not installed. */
function packageDir(name) {
  try {
    return dirname(require.resolve(`${name}/package.json`));
  } catch {
    return null;
  }
}

/** Whether the Claude SDK's native binary resolves. */
function hasClaudeBinary() {
  const base = `${process.platform}-${process.arch}`;
  // linux ships glibc and musl variants under distinct package names.
  const variants = process.platform === 'linux' ? [base, `${base}-musl`] : [base];
  for (const variant of variants) {
    const dir = packageDir(`@anthropic-ai/claude-agent-sdk-${variant}`);
    if (!dir) continue;
    const bin = join(dir, 'claude');
    if (existsSync(bin) || existsSync(`${bin}.exe`)) return true;
  }
  return false;
}

/**
 * Whether the Codex CLI's native binary resolves.
 *
 * The binary sits under a Rust target triple (`vendor/aarch64-apple-darwin/bin/codex`). That
 * triple is codex-sdk's own internal layout, so this scans `vendor/` rather than reproducing the
 * platform->triple table — one less private convention to stay in sync with.
 *
 * Codex has no musl split; the six platform packages map straight off platform-arch.
 */
function hasCodexBinary() {
  const dir = packageDir(`@openai/codex-${process.platform}-${process.arch}`);
  if (!dir) return false;
  const vendor = join(dir, 'vendor');
  try {
    return readdirSync(vendor).some((target) => {
      const bin = join(vendor, target, 'bin', 'codex');
      return existsSync(bin) || existsSync(`${bin}.exe`);
    });
  } catch {
    return false;
  }
}

/** The pinned Grok packages: the launcher's directory and the platform one, null when absent. */
function grokDirs() {
  const cli = packageDir('@xai-official/grok');
  if (!cli) return null;
  try {
    const cliRequire = createRequire(join(cli, 'package.json'));
    const name = `@xai-official/grok-${process.platform}-${process.arch}`;
    return { cli, platform: dirname(cliRequire.resolve(`${name}/package.json`)) };
  } catch {
    return { cli, platform: null };
  }
}

/** Where the binary may sit, in the order resolveGrokBinary looks. */
function grokPaths({ cli, platform }) {
  const exe = process.platform === 'win32' ? '.exe' : '';
  return {
    native: join(cli, 'bin', `grok-native${exe}`),
    packaged: platform && join(platform, 'bin', `grok${exe}`),
  };
}

/** Resolve only the pinned package; never use the CLI's mutable ~/.grok/bin copy. */
export function bundledGrokBinary() {
  const dirs = grokDirs();
  if (!dirs) return null;
  const { native, packaged } = grokPaths(dirs);
  return [native, packaged].find((file) => file && existsSync(file)) ?? null;
}

/**
 * Extract Grok when its own postinstall does not leave a binary in the package. That script
 * usually finishes after ours, so the place matters; it is 200 MB, so there is only one:
 *
 *   Windows      a global install deletes bin/grok-native.exe and never writes it. Extract
 *                into the platform package, even over a grok-native that is about to go.
 *   macOS/Linux  it writes bin/grok-native itself, so use that same path. Beside a grok from
 *                xAI's own installer it deletes the file instead; missingAgentBinaries
 *                puts it back once npm is done.
 */
export function prepareGrokBinary() {
  const dirs = grokDirs();
  if (!dirs) return;
  if (!dirs.platform) throw new Error(`@xai-official/grok-${process.platform}-${process.arch} is not installed`);
  const { native, packaged } = grokPaths(dirs);
  const isWindows = process.platform === 'win32';
  const doomed = isWindows && process.env.npm_config_global === 'true' ? native : null;
  const existing = bundledGrokBinary();
  if (existing && (existing !== doomed || existsSync(packaged))) return;
  const target = isWindows ? packaged : native;
  const temp = `${target}.tmp.${process.pid}`;
  writeFileSync(temp, brotliDecompressSync(readFileSync(`${packaged}.br`)), { mode: 0o755 });
  if (!isWindows) chmodSync(temp, 0o755);
  renameSync(temp, target);
}

/**
 * Names of the agent CLIs whose native binary is missing.
 *
 * Returns [] when everything resolved. Callers report the names verbatim, which is why this
 * returns labels rather than booleans: every call site has to tell the user WHICH engine is
 * broken, and deriving that from separate booleans at multiple call sites is the same sentence written
 * four times.
 *
 * A Grok that can be extracted again is not missing: it is put back here, because an updater
 * from an older release calls only this function on the version it has just installed.
 */
export function missingAgentBinaries() {
  const missing = [];
  if (!hasClaudeBinary()) missing.push('Claude');
  if (!hasCodexBinary()) missing.push('Codex');
  try {
    if (!bundledGrokBinary()) prepareGrokBinary();
  } catch { /* reported as missing below */ }
  if (!bundledGrokBinary()) missing.push('Grok');
  return missing;
}
