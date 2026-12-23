/**
 * /api/skills — P8+ migration (GET list + POST add + DELETE by id, path or name)
 */
import { stat } from "node:fs/promises"
import { basename, dirname, isAbsolute, join } from "node:path"
import { Effect } from "effect"
import {
  SKILLS_FILE,
  readJsonFileForUpdate,
  writeJsonFile,
  withFileLock,
} from "@cockpit/shared-utils"
import { announceResource } from "@cockpit/effect-runtime/server/globalStateBroadcast"
import { pickRegistered } from "@cockpit/shared-utils/registryRef"
import { buildFileLink } from "@cockpit/shared-utils/sessionLink"
import { handler, ok, parseJsonRaw } from "@cockpit/effect-runtime/server"
import { FSError, NotFoundError, ValidationError } from "@cockpit/effect-core"
import { parseSkillMd } from "../lib/parseSkillMd"
import { NO_SKILLS, removeSkill, type SkillRecord, type SkillsFile } from "../lib/skillRegistry"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

function makeId(): string {
  return `skill-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
}

/** Where a registered skill is seen: its SKILL.md in the Explorer. */
const linkOf = (path: string) => buildFileLink(dirname(path), basename(path))

export const GET = handler(() =>
  Effect.gen(function* () {
    const data = yield* Effect.tryPromise({
      try: () => readJsonFileForUpdate<SkillsFile>(SKILLS_FILE, NO_SKILLS),
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => NO_SKILLS))

    const enriched = yield* Effect.forEach(
      data.skills || [],
      (s) =>
        Effect.promise(async () => {
          const parsed = await parseSkillMd(s.path)
          return {
            id: s.id,
            path: s.path,
            addedAt: s.addedAt,
            name: parsed.name,
            description: parsed.description,
            icon: parsed.icon,
            argumentHint: parsed.argumentHint,
            valid: parsed.valid,
          }
        }),
      { concurrency: "unbounded" }
    )
    return ok(enriched)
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
    const given = body.path.trim()
    if (!isAbsolute(given)) {
      return yield* Effect.fail(
        new ValidationError({
          field: "path",
          reason: "must be absolute",
        })
      )
    }
    // A skill's directory means its SKILL.md; the registry keeps the file.
    const isDirectory = yield* Effect.tryPromise(() => stat(given)).pipe(
      Effect.map((s) => s.isDirectory()),
      Effect.orElseSucceed(() => false),
    )
    const trimmed = isDirectory ? join(given, "SKILL.md") : given

    const parsed = yield* Effect.tryPromise({
      try: () => parseSkillMd(trimmed),
      catch: (cause) =>
        new FSError({ path: trimmed, op: "read", cause }),
    })
    if (!parsed.valid) {
      return yield* Effect.fail(
        new ValidationError({
          field: "path",
          reason: "File does not exist or cannot be read",
        })
      )
    }

    // alreadyExists lets the caller distinguish "added" from "already there" —
    // the explorer / chat one-click buttons toast differently for each, and only
    // the real insert should fire the cross-frame refresh.
    const { record, alreadyExists } = yield* Effect.tryPromise({
      try: () =>
        withFileLock(SKILLS_FILE, async () => {
          const data = await readJsonFileForUpdate<SkillsFile>(SKILLS_FILE, NO_SKILLS)
          const existing = data.skills.find((s) => s.path === trimmed)
          if (existing) return { record: existing, alreadyExists: true }
          const next: SkillRecord = {
            id: makeId(),
            path: trimmed,
            addedAt: new Date().toISOString(),
          }
          await writeJsonFile(SKILLS_FILE, {
            skills: [...data.skills, next],
          })
          return { record: next, alreadyExists: false }
        }),
      catch: (cause) =>
        new FSError({ path: SKILLS_FILE, op: "write", cause }),
    })

    if (!alreadyExists) yield* Effect.sync(() => announceResource("skills"))
    return ok({
      link: linkOf(record.path),
      id: record.id,
      path: record.path,
      addedAt: record.addedAt,
      alreadyExists,
      name: parsed.name,
      description: parsed.description,
      icon: parsed.icon,
      argumentHint: parsed.argumentHint,
      valid: true,
    })
  })
)

/** DELETE ?ref= — unregister the skill with this id, path or name; its files stay. */
export const DELETE = handler((req) =>
  Effect.gen(function* () {
    const ref = new URL(req.url).searchParams.get("ref")
    if (!ref) return yield* Effect.fail(new ValidationError({ field: "ref", reason: "missing" }))
    const data = yield* Effect.tryPromise({
      try: () => readJsonFileForUpdate<SkillsFile>(SKILLS_FILE, NO_SKILLS),
      catch: (cause) => new FSError({ path: SKILLS_FILE, op: "read", cause }),
    })
    const entries = yield* Effect.forEach(data.skills, (s) =>
      Effect.promise(async () => ({ id: s.id, path: s.path, name: (await parseSkillMd(s.path)).name })))
    // As with add, a skill's directory means its SKILL.md.
    const file = join(ref, "SKILL.md")
    const picked = pickRegistered(entries, entries.some((e) => e.path === file) ? file : ref)
    if (picked.kind === "none") return yield* Effect.fail(new NotFoundError({ resource: "registered skill", id: ref }))
    if (picked.kind === "many") {
      return yield* Effect.fail(new ValidationError({ field: "ref", reason: `several skills are named ${ref}; name one by its path: ${picked.paths.join(", ")}` }))
    }
    yield* removeSkill(picked.entry.id)
    return ok({ ...picked.entry, link: linkOf(picked.entry.path) })
  })
)
