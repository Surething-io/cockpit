/**
 * /api/extension/version — P6 migration
 *
 * Returns the chrome extension's manifest version / name / path.
 */
import { readFileSync } from "fs"
import { join } from "path"
import { Effect } from "effect"
import { handler, ok } from "@cockpit/effect-runtime/server"
import { NotFoundError } from "@cockpit/effect-core"
import { extensionDir as resolveExtensionDir } from "@cockpit/feature-console/server/extensionCode"

interface Manifest {
  readonly version: string
  readonly name: string
}

export const GET = handler(() =>
  Effect.gen(function* () {
    const extensionDir = resolveExtensionDir()

    const manifestPath = join(extensionDir, "manifest.json")

    const manifest = yield* Effect.try({
      try: () => JSON.parse(readFileSync(manifestPath, "utf-8")) as Manifest,
      catch: () =>
        new NotFoundError({ resource: "manifest", id: manifestPath }),
    })

    return ok({
      version: manifest.version,
      name: manifest.name,
      path: extensionDir,
    })
  })
)
