import { basename, join, sep } from "node:path"
import { Effect } from "effect"
import { FSError } from "@cockpit/effect-core"
import { writeAtomically } from "@cockpit/effect-runtime/server/fs"
import { COCKPIT_DIR } from "@cockpit/shared-utils"
import { shellQuote } from "@cockpit/shared-utils/shellWord"
import { readGlobalAliases } from "./globalAliases"

interface ShellLaunch {
  file: string
  args: string[]
  env: Record<string, string>
}

// Only a shell by itself (optionally interactive/login flags) opens a prompt.
// Do not change a script, a -c command, or the stdin of a program using a PTY.
function interactiveShell({ file, args }: ShellLaunch): {
  shell: "bash" | "zsh"; exe: string; wrapped: boolean; login: boolean
} | undefined {
  const wrapped = args.length === 3 && args[0] === "--login" && args[1] === "-c"
  if (wrapped && /[\r\n]/.test(args[2])) return
  const words = wrapped ? args[2].trim().split(/[ \t]+/) : [file, ...args]
  const [exe, ...flags] = words
  const shell = basename(exe).replace(/\.exe$/i, "")
  if (shell !== "bash" && shell !== "zsh") return
  if (wrapped && !/^(?:\/[\w./+-]*\/)?(?:bash|zsh)(?:\.exe)?$/.test(exe)) return
  if (!flags.every((flag) => /^(?:-[il]+|--login)$/.test(flag))) return
  return { shell, exe, wrapped, login: flags.some((flag) => flag.includes("l")) }
}

// Restore ZDOTDIR before any user file runs. zsh reads the rest of its own
// startup files normally. Install aliases once, after those files, at first prompt.
const zshInit = `if (( \${+COCKPIT_ORIGINAL_ZDOTDIR} )); then
  export ZDOTDIR="$COCKPIT_ORIGINAL_ZDOTDIR"
  unset COCKPIT_ORIGINAL_ZDOTDIR
else
  unset ZDOTDIR
fi
if [[ -r "\${ZDOTDIR-$HOME}/.zshenv" ]]; then
  source "\${ZDOTDIR-$HOME}/.zshenv"
fi
`

// Bash ignores --rcfile in login mode. Replay its login profile selection
// in the interactive rc file, including the system profile and only the first match.
const bashLogin = `if [[ -r /etc/profile ]]; then . /etc/profile; fi
for _cockpit_profile in ~/.bash_profile ~/.bash_login ~/.profile; do
  if [[ -r "$_cockpit_profile" ]]; then . "$_cockpit_profile"; break; fi
done
unset _cockpit_profile
`

/** Prepare a new interactive Console shell, never a reattachment to a running one. */
export function preparePtyAliases(launch: ShellLaunch): Effect.Effect<ShellLaunch> {
  const target = interactiveShell(launch)
  if (!target) return Effect.succeed(launch)
  const { shell, exe, wrapped, login } = target
  const dir = join(COCKPIT_DIR, "pty-shell")
  const zsh = shell === "zsh"
  const path = join(dir, zsh ? ".zshenv" : login ? "bash-login" : "bashrc")
  return Effect.gen(function* () {
    const aliases = yield* readGlobalAliases()
    // Quote each entire assignment. Shell syntax in a command is data until
    // the user invokes that alias. Define them in one builtin call so earlier
    // aliases cannot rewrite the following definitions.
    const entries = Object.entries(aliases)
      .filter(([name, value]) => /^[\w.+][\w.+-]*$/.test(name) && value.trim() && !value.includes("\0"))
      .map(([name, value]) => shellQuote(name + "=" + value))
    if (!entries.length) return launch
    const define = "\\builtin alias -- " + entries.join(" ")
    const script = zsh
      ? zshInit + `_cockpit_load_aliases() {
  precmd_functions=(\${precmd_functions:#_cockpit_load_aliases})
  unfunction _cockpit_load_aliases
  ${define}
}
precmd_functions+=(_cockpit_load_aliases)
`
      : (login ? bashLogin : 'if [[ -r ~/.bashrc ]]; then . ~/.bashrc; fi\n') + define + "\n"
    yield* Effect.tryPromise({
      try: () => writeAtomically(path, script),
      catch: (cause) => new FSError({ path, op: "write", cause }),
    })

    const args = zsh ? (login ? ["-il"] : ["-i"]) : ["--rcfile", path.split(sep).join("/"), "-i"]
    if (!wrapped) {
      const env = { ...launch.env }
      if (zsh) {
        if (env.ZDOTDIR !== undefined) env.COCKPIT_ORIGINAL_ZDOTDIR = env.ZDOTDIR
        else delete env.COCKPIT_ORIGINAL_ZDOTDIR
        env.ZDOTDIR = dir
      }
      return { file: exe, args, env }
    }
    // Preserve the existing outer login shell and its PATH. Only the inner
    // interactive shell should see the startup override.
    const prefix = zsh
      ? 'if [ "${ZDOTDIR+x}" ]; then export COCKPIT_ORIGINAL_ZDOTDIR="$ZDOTDIR"; else unset COCKPIT_ORIGINAL_ZDOTDIR; fi; export ZDOTDIR=' + shellQuote(dir) + '; '
      : ""
    return { ...launch, args: ["--login", "-c", prefix + "exec " + [exe, ...args].map(shellQuote).join(" ")] }
  }).pipe(Effect.catchAll((err) =>
    Effect.as(Effect.logWarning("Starting PTY without Console aliases", err), launch)
  ))
}
