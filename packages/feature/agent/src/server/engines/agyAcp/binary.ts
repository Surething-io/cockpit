import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';

export const agyInstallHint = (platform: NodeJS.Platform = process.platform): string => platform === 'win32'
  ? 'Install the Antigravity CLI with: irm https://antigravity.google/cli/install.ps1 | iex — then run agy once to sign in.'
  : 'Install the Antigravity CLI with: curl -fsSL https://antigravity.google/cli/install.sh | bash — then run agy once to sign in.';

export const AGY_INSTALL_HINT = agyInstallHint();

const isFile = (path: string): boolean => {
  try { return statSync(path).isFile(); }
  catch { return false; }
};

/**
 * Antigravity is not an npm package, so unlike Grok it is never bundled: use the configured
 * path, else `agy` on PATH, else the installer's default location. The installer edits shell
 * rc files, which a Cockpit started from the desktop app or a service manager never reads,
 * so the default location is probed explicitly.
 */
export function resolveAgyBinary(
  configured: string | undefined,
  env: Record<string, string | undefined> = process.env,
  platform: NodeJS.Platform = process.platform,
  home = homedir(),
): string {
  if (configured?.trim()) return configured.trim();
  const exe = platform === 'win32' ? 'agy.exe' : 'agy';
  const pathDirs = (env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : delimiter).filter(Boolean);
  const defaults = platform === 'win32'
    ? [join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'agy', 'bin', exe)]
    : [join(home, '.local', 'bin', exe)];
  for (const candidate of [...pathDirs.map((dir) => join(dir, exe)), ...defaults]) {
    if (isFile(candidate)) return candidate;
  }
  throw new Error(`Antigravity CLI (agy) was not found. ${agyInstallHint(platform)}`);
}
