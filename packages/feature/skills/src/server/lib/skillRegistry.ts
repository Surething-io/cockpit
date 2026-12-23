/** The registered skills on disk (~/.cockpit/skills.json), shared by the /api/skills routes. */
import { Effect } from "effect"
import { SKILLS_FILE, readJsonFileForUpdate, withFileLock, writeJsonFile } from "@cockpit/shared-utils"
import { announceResource } from "@cockpit/effect-runtime/server/globalStateBroadcast"
import { FSError, NotFoundError } from "@cockpit/effect-core"

export interface SkillRecord {
  id: string
  path: string
  addedAt: string
}
export interface SkillsFile {
  skills: SkillRecord[]
}
export const NO_SKILLS: SkillsFile = { skills: [] }

/** Take one out of the registry; its files stay. */
export const removeSkill = (id: string): Effect.Effect<void, FSError | NotFoundError> =>
  Effect.gen(function* () {
    const removed = yield* Effect.tryPromise({
      try: () =>
        withFileLock(SKILLS_FILE, async () => {
          const data = await readJsonFileForUpdate<SkillsFile>(SKILLS_FILE, NO_SKILLS)
          const next = data.skills.filter((s) => s.id !== id)
          if (next.length === data.skills.length) return false
          await writeJsonFile(SKILLS_FILE, { skills: next })
          return true
        }),
      catch: (cause) => new FSError({ path: SKILLS_FILE, op: "write", cause }),
    })
    if (!removed) return yield* Effect.fail(new NotFoundError({ resource: "skill", id }))
    yield* Effect.sync(() => announceResource("skills"))
  })
