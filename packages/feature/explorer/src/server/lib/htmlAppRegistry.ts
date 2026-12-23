/** The registered HTML apps on disk (~/.cockpit/html.json), shared by the /api/html-apps routes. */
import { Effect } from "effect"
import { HTML_APPS_FILE, readJsonFileForUpdate, withFileLock, writeJsonFile } from "@cockpit/shared-utils"
import { announceResource } from "@cockpit/effect-runtime/server/globalStateBroadcast"
import { FSError, NotFoundError } from "@cockpit/effect-core"

export interface HtmlAppRecord {
  id: string
  path: string
  addedAt: string
}
export interface HtmlAppsFile {
  apps: HtmlAppRecord[]
}
export const NO_HTML_APPS: HtmlAppsFile = { apps: [] }

/** Take one out of the registry; its files stay. */
export const removeHtmlApp = (id: string): Effect.Effect<void, FSError | NotFoundError> =>
  Effect.gen(function* () {
    const removed = yield* Effect.tryPromise({
      try: () =>
        withFileLock(HTML_APPS_FILE, async () => {
          const data = await readJsonFileForUpdate<HtmlAppsFile>(HTML_APPS_FILE, NO_HTML_APPS)
          const next = data.apps.filter((a) => a.id !== id)
          if (next.length === data.apps.length) return false
          await writeJsonFile(HTML_APPS_FILE, { apps: next })
          return true
        }),
      catch: (cause) => new FSError({ path: HTML_APPS_FILE, op: "write", cause }),
    })
    if (!removed) return yield* Effect.fail(new NotFoundError({ resource: "html-app", id }))
    yield* Effect.sync(() => announceResource("html-apps"))
  })
