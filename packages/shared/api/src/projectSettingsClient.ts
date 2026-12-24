import { Effect } from "effect"
import { AppError, forgetInFlight, shareInFlight } from "@cockpit/effect-core"
import { httpJson, postJson } from "./httpJson"

const settingsUrl = (cwd: string) => `/api/project-settings?cwd=${encodeURIComponent(cwd)}`

// TabManager restores the active panel while Console restores its grid layout.
export const loadProjectSettings = (cwd: string): Effect.Effect<Record<string, unknown>, AppError> => {
  const url = settingsUrl(cwd)
  return shareInFlight(url, httpJson(url))
}

export const saveProjectSettings = (
  body: { cwd: string; settings: Record<string, unknown> }
): Effect.Effect<unknown, AppError> =>
  postJson("/api/project-settings", body).pipe(
    Effect.ensuring(Effect.sync(() => forgetInFlight(settingsUrl(body.cwd))))
  )
