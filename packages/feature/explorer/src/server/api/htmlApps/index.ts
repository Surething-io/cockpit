/**
 * /api/html-apps — HTML-apps registry (GET list + POST add + DELETE by id, path or name).
 *
 * Global registry (~/.cockpit/html.json) of absolute HTML file paths, launched
 * as console browser bubbles. Mirrors /api/skills; enrichment reads each file's
 * <title>/<meta> head via parseHtmlMeta instead of SKILL.md frontmatter.
 */
import { basename, dirname } from "node:path"
import { Effect } from "effect"
import {
  HTML_APPS_FILE,
  readJsonFileForUpdate,
  writeJsonFile,
  withFileLock,
  isAbsolutePath,
} from "@cockpit/shared-utils"
import { announceResource } from "@cockpit/effect-runtime/server/globalStateBroadcast"
import { pickRegistered } from "@cockpit/shared-utils/registryRef"
import { buildFileLink } from "@cockpit/shared-utils/sessionLink"
import { handler, ok, parseJsonRaw } from "@cockpit/effect-runtime/server"
import { FSError, NotFoundError, ValidationError } from "@cockpit/effect-core"
import { parseHtmlMeta } from "../../lib/parseHtmlMeta"
import { NO_HTML_APPS, removeHtmlApp, type HtmlAppRecord, type HtmlAppsFile } from "../../lib/htmlAppRegistry"
import { isBuiltinId, listBuiltinApps } from "./builtins"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

function makeId(): string {
  return `html-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

/** Where a registered app is seen: its file in the Explorer (opening it there does not run it). */
const linkOf = (path: string) => buildFileLink(dirname(path), basename(path))

export const GET = handler(() =>
  Effect.gen(function* () {
    const data = yield* Effect.tryPromise({
      // Read under the same lock as POST writes, so a concurrent write can't be
      // read mid-truncate (which would parse-fail → empty list flash).
      try: () => withFileLock(HTML_APPS_FILE, () => readJsonFileForUpdate<HtmlAppsFile>(HTML_APPS_FILE, NO_HTML_APPS)),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => NO_HTML_APPS))

    // Built-in cards are merged in at read time, never persisted (see builtins.ts).
    const builtins = yield* listBuiltinApps()
    const builtinPaths = new Set(builtins.map((b) => b.path))

    const enriched = yield* Effect.forEach(
      (data.apps || [])
        // A built-in may already sit in html.json from the bookmark button in
        // an earlier version; drop the duplicate and let the built-in win.
        .filter((a) => !builtinPaths.has(a.path)),
      (a) =>
        Effect.promise(async () => {
            const meta = await parseHtmlMeta(a.path)
            return {
              id: a.id,
              path: a.path,
              addedAt: a.addedAt,
              name: meta.name,
              title: meta.title,
              description: meta.description,
              icon: meta.icon,
              valid: meta.valid,
            }
          }),
      { concurrency: "unbounded" }
    )
    return ok([...builtins, ...enriched])
  })
)

export const POST = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as { path?: unknown }
    if (typeof body.path !== "string" || !body.path.trim()) {
      return yield* Effect.fail(
        new ValidationError({ field: "path", reason: "missing" })
      )
    }
    const trimmed = body.path.trim()
    if (!isAbsolutePath(trimmed)) {
      return yield* Effect.fail(
        new ValidationError({ field: "path", reason: "must be absolute" })
      )
    }
    if (!/\.html?$/i.test(trimmed)) {
      return yield* Effect.fail(
        new ValidationError({ field: "path", reason: "must be an .html file" })
      )
    }

    const meta = yield* Effect.tryPromise({
      try: () => parseHtmlMeta(trimmed),
      catch: (cause) => new FSError({ path: trimmed, op: "read", cause }),
    })
    if (!meta.valid) {
      return yield* Effect.fail(
        new ValidationError({
          field: "path",
          reason: "File does not exist or cannot be read",
        })
      )
    }

    // Adding a built-in's path would write an entry that GET then filters out,
    // so the "added" toast would be followed by no new card. Report it as
    // already present — which it is, as a built-in card.
    const builtin = (yield* listBuiltinApps()).find(
      (b) => b.path === trimmed
    )
    if (builtin) return ok({ ...builtin, alreadyExists: true, link: linkOf(builtin.path) })

    const { record, alreadyExists } = yield* Effect.tryPromise({
      try: () =>
        withFileLock(HTML_APPS_FILE, async () => {
          const data = await readJsonFileForUpdate<HtmlAppsFile>(HTML_APPS_FILE, NO_HTML_APPS)
          const existing = data.apps.find((a) => a.path === trimmed)
          if (existing) return { record: existing, alreadyExists: true }
          const next: HtmlAppRecord = {
            id: makeId(),
            path: trimmed,
            addedAt: new Date().toISOString(),
          }
          await writeJsonFile(HTML_APPS_FILE, { apps: [...data.apps, next] })
          return { record: next, alreadyExists: false }
        }),
      catch: (cause) => new FSError({ path: HTML_APPS_FILE, op: "write", cause }),
    })

    if (!alreadyExists) yield* Effect.sync(() => announceResource("html-apps"))
    return ok({
      link: linkOf(record.path),
      id: record.id,
      path: record.path,
      addedAt: record.addedAt,
      name: meta.name,
      title: meta.title,
      description: meta.description,
      icon: meta.icon,
      valid: true,
      alreadyExists,
    })
  })
)

/** DELETE ?ref= — unregister the app with this id, path or name; its files stay. */
export const DELETE = handler((req) =>
  Effect.gen(function* () {
    const ref = new URL(req.url).searchParams.get("ref")
    if (!ref) return yield* Effect.fail(new ValidationError({ field: "ref", reason: "missing" }))
    const data = yield* Effect.tryPromise({
      try: () => readJsonFileForUpdate<HtmlAppsFile>(HTML_APPS_FILE, NO_HTML_APPS),
      catch: (cause) => new FSError({ path: HTML_APPS_FILE, op: "read", cause }),
    })
    const entries = yield* Effect.forEach(data.apps, (a) =>
      Effect.promise(async () => ({ id: a.id, path: a.path, name: (await parseHtmlMeta(a.path)).name })))
    const picked = pickRegistered([...(yield* listBuiltinApps()), ...entries], ref)
    if (picked.kind === "none") return yield* Effect.fail(new NotFoundError({ resource: "html-app", id: ref }))
    if (picked.kind === "many") {
      return yield* Effect.fail(new ValidationError({ field: "ref", reason: `several apps are named ${ref}; name one by its path: ${picked.paths.join(", ")}` }))
    }
    const { id, path, name } = picked.entry
    if (isBuiltinId(id)) return yield* Effect.fail(new ValidationError({ field: "ref", reason: "built-in apps cannot be removed" }))
    yield* removeHtmlApp(id)
    return ok({ id, path, name, link: linkOf(path) })
  })
)
