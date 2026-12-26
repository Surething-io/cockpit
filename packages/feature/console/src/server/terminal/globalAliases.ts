import { readFile } from "node:fs/promises"
import { Effect } from "effect"
import { FSError } from "@cockpit/effect-core"
import { getGlobalAliasesPath } from "@cockpit/shared-utils"

const DEFAULT_ALIASES: Record<string, string> = {
  ll: "ls -la",
  gs: "git status",
  gp: "git pull",
  gc: "git commit",
}

export function isAliasMap(value: unknown): value is Record<string, string> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.values(value).every((command) => typeof command === "string")
}

/** A missing file gets the Console defaults. An explicitly empty map stays empty. */
export function readGlobalAliases(): Effect.Effect<Record<string, string>, FSError> {
  const aliasesFilePath = getGlobalAliasesPath()
  return Effect.tryPromise({
    try: async () => {
      const content = await readFile(aliasesFilePath, "utf-8")
      const parsed: unknown = JSON.parse(content)
      if (!isAliasMap(parsed)) throw new Error("Invalid alias map")
      return parsed
    },
    catch: (cause) => new FSError({ path: aliasesFilePath, op: "read", cause }),
  }).pipe(Effect.catchIf(
    (error) => (error.cause as NodeJS.ErrnoException)?.code === "ENOENT",
    () => Effect.succeed(DEFAULT_ALIASES),
  ))
}
