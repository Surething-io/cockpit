/**
 * GET /api/windows/focus — `cockpit focus` (PDR-0004): the project, session and
 * panel in the window the user used last; `{ focus: null }` when none is open.
 * Desktop windows only; the phone page does not report.
 */
import { Effect } from 'effect';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { getSessionTitle } from '@cockpit/feature-agent/server/state/globalState';
import { buildProjectLink, buildSessionLink } from '@cockpit/shared-utils/sessionLink';
import { focusedWindow } from '../../windows';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handler(() =>
  Effect.gen(function* () {
    const w = yield* focusedWindow;
    if (!w) return ok({ focus: null });
    const { cwd, sessionId, view, focused, leftAt } = w;
    const title = sessionId
      ? yield* Effect.tryPromise(() => getSessionTitle(cwd, sessionId)).pipe(Effect.orElseSucceed(() => ''))
      : '';
    return ok({
      focus: {
        cwd, sessionId, ...(title ? { title } : {}), view, focused, ...(leftAt ? { leftAt } : {}),
        link: sessionId ? buildSessionLink(cwd, sessionId) : buildProjectLink(cwd),
      },
    });
  })
);
