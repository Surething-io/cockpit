/**
 * POST /api/windows/show { sessionId, cwd? } | { cwd } — put a session or a
 * project in front of the user (`cockpit session <id> show`, `cockpit project
 * show`, PDR-0004): in the window they used last, else in a new browser tab.
 *
 * Answers `shown`: "window" (with `focused`: whether that window is in front —
 * a page cannot raise itself), "browser", or null when neither worked.
 */
import { Effect } from 'effect';
import { ValidationError } from '@cockpit/effect-core';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import { locateSession } from '@cockpit/feature-agent/server/api/sessions/sessionCwd';
import { validateCwd } from '@cockpit/feature-explorer/server/files/shared';
import { buildProjectLink, buildSessionLink } from '@cockpit/shared-utils/sessionLink';
import { openBrowser } from '../../openBrowser';
import { showInWindow } from '../../windows';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const POST = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as { sessionId?: string; cwd?: string } | null;
    const sessionId = body?.sessionId;
    if (sessionId !== undefined && (typeof sessionId !== 'string' || !sessionId)) {
      return yield* Effect.fail(new ValidationError({ field: 'sessionId', reason: 'must be a session id' }));
    }
    const given = body?.cwd;
    if (given !== undefined && typeof given !== 'string') return yield* Effect.fail(new ValidationError({ field: 'cwd', reason: 'must be a path' }));
    const found = sessionId ? yield* locateSession(sessionId, given) : given;
    // The project's directory must exist: a window would otherwise add a dead entry to the sidebar.
    const checked = yield* Effect.promise(() => validateCwd(found));
    if (!checked.ok) return yield* Effect.fail(new ValidationError({ field: 'cwd', reason: checked.reason }));
    const cwd = checked.abs;

    const link = sessionId ? buildSessionLink(cwd, sessionId) : buildProjectLink(cwd);
    const target = { cwd, ...(sessionId ? { sessionId } : {}) };
    const w = yield* showInWindow(target);
    if (w) return ok({ ...target, shown: 'window', focused: w.focused, link });
    const url = new URL(`http://localhost:${process.env.COCKPIT_PORT ?? process.env.PORT ?? 3457}/`);
    url.search = new URLSearchParams({ ...target, ...(sessionId ? { view: 'agent' } : {}) }).toString();
    return ok({ ...target, shown: (yield* openBrowser(url.href)) ? 'browser' : null, link });
  })
);
