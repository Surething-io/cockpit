import { describe, expect, it } from "vitest"
import { commandLaunch, resolveBashShell } from "./commandShell"

const POLICY = ["-NoLogo", "-ExecutionPolicy", "RemoteSigned"]

describe("commandLaunch", () => {
  it("runs a command in the user's login shell on macOS and Linux", () => {
    expect(commandLaunch("npm test && echo ok", false).args).toEqual(["--login", "-c", "npm test && echo ok"])
  })

  it("opens a bare Windows shell name directly, letting PowerShell run local scripts", () => {
    expect(commandLaunch("powershell", true)).toEqual({ file: "powershell.exe", args: POLICY })
    expect(commandLaunch(" PWSH.exe ", true)).toEqual({ file: "pwsh.exe", args: POLICY })
    expect(commandLaunch("cmd", true)).toEqual({ file: "cmd.exe", args: [] })
  })

  it("runs everything else in PowerShell on Windows, switching to UTF-8 first", () => {
    for (const command of ["npm test", "cmd /c dir", "bashful", "shutdown /?"]) {
      const { file, args } = commandLaunch(command, true)
      expect(file).toMatch(/(?:pwsh|powershell)(?:\.exe)?$/i)
      expect(args.slice(0, 4)).toEqual([...POLICY, "-Command"])
      expect(args[4].indexOf("UTF8")).toBeLessThan(args[4].indexOf(command))
    }
  })

  it("keeps every kind of single quote inside the command", () => {
    const script = commandLaunch("echo 'a' \u2018b\u2019", true).args[4]
    expect(script).toContain("Create('echo ''a'' \u2018\u2018b\u2019\u2019\n")
  })

  it.runIf(resolveBashShell())("gives bash and sh commands to bash on Windows", () => {
    for (const command of ["bash", "bash build.sh", "sh -c 'a && b'"]) {
      expect(commandLaunch(command, true)).toEqual({ file: resolveBashShell(), args: ["--login", "-c", command] })
    }
  })
})
