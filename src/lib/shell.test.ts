import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { resolveInteractiveShell } from "./shell"

// POSIX only: Windows terminals never reach this function.
describe.skipIf(process.platform === "win32")("resolveInteractiveShell", () => {
  let dir: string
  const make = (name: string, mode = 0o755) => {
    const file = join(dir, name)
    writeFileSync(file, "")
    chmodSync(file, mode)
    return file
  }
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "cockpit-shell-")) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  it("opens $SHELL even when zsh is installed", () => {
    make("zsh")
    for (const name of ["bash", "fish"]) {
      const shell = make(name)
      expect(resolveInteractiveShell({ shell, account: () => null, path: dir })).toBe(shell)
    }
  })

  it("uses the account's shell when $SHELL is empty or cannot be used", () => {
    make("zsh")
    const fish = make("fish")
    const folder = join(dir, "folder")
    mkdirSync(folder)
    const unusable = ["", "fish", join(dir, "gone"), folder, make("plain", 0o644), make("nologin"), make("false")]
    for (const shell of unusable) {
      expect(resolveInteractiveShell({ shell, account: () => fish, path: dir }), shell).toBe(fish)
    }
  })

  it("falls back to zsh, bash, then sh on PATH", () => {
    const find = () => resolveInteractiveShell({ shell: "", account: () => make("nologin"), path: `/nonexistent:${dir}` })
    expect(find()).toBe("/bin/sh")
    for (const name of ["sh", "bash", "zsh"]) {
      const file = make(name)
      expect(find()).toBe(file)
    }
  })
})
