/**
 * Where the OpenCockpit Bridge extension's code lives on disk, and its
 * fingerprint — the one Chrome should be running.
 *
 *   npm install  → ~/.cockpit/chrome-extension (postinstall copies it there,
 *                  and Chrome loads it unpacked from that folder)
 *   source link  → <cwd>/chrome-extension
 *
 * The fingerprint is computed by chrome-extension/fingerprint.js itself,
 * imported from that same folder, so the server and the extension can never
 * hash differently.
 */
import { existsSync } from "fs"
import { readFile } from "fs/promises"
import { homedir } from "os"
import { join } from "path"
import { pathToFileURL } from "url"

export function extensionDir(): string {
  const isNpmInstall = !existsSync(join(process.cwd(), "src"))
  return isNpmInstall
    ? join(homedir(), ".cockpit", "chrome-extension")
    : join(process.cwd(), "chrome-extension")
}

type FingerprintModule = {
  fingerprint: (read: (name: string) => Promise<Uint8Array>) => Promise<string>
}

const CACHE_MS = 5_000
let cached: { dir: string; at: number; value: Promise<string | null> } | null = null

/**
 * Fingerprint of the extension code on disk, or null when it cannot be read
 * (no extension folder, a file missing). Cached briefly: the files change only
 * on an update or while developing the extension.
 */
export function diskExtensionFingerprint(dir = extensionDir()): Promise<string | null> {
  const now = Date.now()
  if (cached && cached.dir === dir && now - cached.at < CACHE_MS) return cached.value
  const value = (async () => {
    try {
      const url = pathToFileURL(join(dir, "fingerprint.js")).href
      const mod = (await import(/* webpackIgnore: true */ url)) as FingerprintModule
      return await mod.fingerprint(async (name) => new Uint8Array(await readFile(join(dir, name))))
    } catch {
      return null
    }
  })()
  cached = { dir, at: now, value }
  return value
}
