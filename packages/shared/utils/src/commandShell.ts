/**
 * Which shell runs what the user typed: the Console's command input, `cockpit
 * terminal open`, and `!` in chat. Server-only (fs, child_process), so it is a
 * subpath and not part of the package index.
 */
import { execSync } from "child_process"
import { existsSync } from "fs"
import { getDefaultShell, isWindows } from "./platform"

let bashCache: string | null | undefined
let gitBashCache: string | null | undefined
let pwshCache: string | undefined

/**
 * Git Bash (MSYS2) only — deliberately no WSL fallback.
 *
 * Git Bash runs *in* the Windows process/filesystem namespace, so a `C:\…` cwd
 * and the paths Cockpit hands the agent stay valid. WSL's `bash.exe` does not:
 * it would put the shell in a Linux namespace where the same directory is
 * `/mnt/c/…`, giving one session two path vocabularies. Use resolveBashShell()
 * when a WSL bash is an acceptable last resort; use this when it is not.
 */
export function resolveGitBash(): string | null {
  if (!isWindows) return null
  if (gitBashCache !== undefined) return gitBashCache

  const envShell = process.env.SHELL
  const candidates = [
    ...(envShell && /bash(\.exe)?$/i.test(envShell) ? [envShell] : []),
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files (x86)\\Git\\bin\\bash.exe",
    ...(process.env.ProgramFiles ? [`${process.env.ProgramFiles}\\Git\\bin\\bash.exe`] : []),
  ]
  for (const c of candidates) {
    if (existsSync(c)) return (gitBashCache = c)
  }
  // Don't cache a null result: the user may install Git Bash later and we
  // shouldn't keep reporting "not found" until the process restarts.
  return null
}

/**
 * PowerShell for Windows: PowerShell 7+ (`pwsh.exe`) when installed, otherwise
 * the in-box Windows PowerShell 5.1, which is always present. Never returns
 * `cmd.exe` — callers use this as an interactive shell and cmd lacks the
 * argument forms they rely on.
 */
export function resolveWindowsPowerShell(): string {
  if (pwshCache !== undefined) return pwshCache
  try {
    const found = execSync("where pwsh", { encoding: "utf-8", timeout: 3000 })
      .trim()
      .split(/\r?\n/)[0]
    if (found && existsSync(found)) return (pwshCache = found)
  } catch {
    /* PowerShell 7 not installed — fall through to the in-box one */
  }
  return (pwshCache = "powershell.exe")
}

/**
 * Stock Windows blocks every script, `npm` included (it resolves to `npm.ps1`).
 * RemoteSigned allows local ones, and applies to this terminal and what it
 * starts; the system setting is untouched and a group policy still wins.
 */
const POWERSHELL_ARGS = ["-NoLogo", "-ExecutionPolicy", "RemoteSigned"]

/** The shell a new interactive terminal opens on Windows. */
export function windowsInteractiveShell(): { file: string; args: string[] } {
  return { file: resolveWindowsPowerShell(), args: POWERSHELL_ARGS }
}

/**
 * Resolve the bash executable used to run `cockpit.bash` commands with
 * `["--login", "-c", cmd]`.
 *  - posix: the user's login shell (bash/zsh both accept `--login -c`).
 *  - Windows: Git Bash (MSYS2, handles `C:\` cwd + paths) preferred, then a
 *    `bash` on PATH (may be WSL). Returns null when none is installed — the
 *    caller surfaces a clear "install Git Bash/WSL" error instead of spawning
 *    `cmd --login -c` (which would misbehave).
 *
 * A WSL bash is tolerated here because this channel runs one-shot commands
 * whose output is piped straight back, so the namespace mismatch is contained.
 */
export function resolveBashShell(): string | null {
  if (!isWindows) return getDefaultShell()
  if (bashCache !== undefined) return bashCache

  const gitBash = resolveGitBash()
  if (gitBash) return (bashCache = gitBash)

  // Last resort: a `bash` on PATH (often WSL's System32\bash.exe).
  try {
    const found = execSync("where bash", { encoding: "utf-8", timeout: 3000 })
      .trim()
      .split(/\r?\n/)[0]
    if (found && existsSync(found)) return (bashCache = found)
  } catch {
    /* not on PATH */
  }
  // Don't cache a null result: the user may install Git Bash/WSL later and we
  // shouldn't keep reporting "not found" until the process restarts.
  return null
}

/**
 * PowerShell arguments that run one command string and exit with its code.
 *
 * The command is compiled at run time, after output is switched to UTF-8:
 * otherwise a syntax error (`&&` in 5.1, say) is reported before the switch, in
 * the system code page, and arrives garbled. PowerShell ends a quoted string at
 * typographic single quotes too, so those are doubled like the plain one.
 */
function powerShellCommandArgs(command: string): string[] {
  const script = `${command}\nif (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }`
    .replace(/['\u2018\u2019\u201a\u201b]/g, "$&$&")
  return [
    ...POWERSHELL_ARGS,
    "-Command",
    `try { [Console]::OutputEncoding=[System.Text.Encoding]::UTF8 } catch {}\n. ([scriptblock]::Create('${script}'))`,
  ]
}

/**
 * How to start a command the user typed.
 *  - macOS / Linux: their shell, `--login -c`.
 *  - Windows: PowerShell. A shell typed by its bare name opens directly, so it
 *    is not nested. `bash` / `sh` go to Git Bash: the `bash` on PATH is usually
 *    WSL's, where the project directory has another path.
 *
 * Throws when bash is asked for and there is none; the caller reports it.
 */
export function commandLaunch(command: string, windows = isWindows): { file: string; args: string[] } {
  if (!windows) return { file: getDefaultShell(), args: ["--login", "-c", command] }

  const bare = /^(cmd|powershell|pwsh)(?:\.exe)?$/i.exec(command.trim())?.[1].toLowerCase()
  if (bare) return { file: `${bare}.exe`, args: bare === "cmd" ? [] : POWERSHELL_ARGS }

  if (/^(?:bash|sh)(?:\.exe)?(?:\s|$)/i.test(command.trim())) {
    const bash = resolveBashShell()
    if (!bash) throw new Error("bash not found — install Git for Windows to run bash commands")
    return { file: bash, args: ["--login", "-c", command] }
  }
  return { file: resolveWindowsPowerShell(), args: powerShellCommandArgs(command) }
}
