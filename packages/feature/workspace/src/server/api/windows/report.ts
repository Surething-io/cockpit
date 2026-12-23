/**
 * POST /api/windows/report — a Cockpit window says where it is (WindowReport), or
 * `{ windowId, closed: true }` when it goes away. See ../../windows.ts.
 */
import { Effect } from 'effect';
import { ValidationError } from '@cockpit/effect-core';
import { handler, ok, parseJsonRaw } from '@cockpit/effect-runtime/server';
import type { WindowReport } from '../../../windowPresence';
import { forgetWindow, reportWindow } from '../../windows';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const VIEWS = ['agent', 'explorer', 'console'];

export const POST = handler((req) =>
  Effect.gen(function* () {
    const body = (yield* parseJsonRaw(req)) as (Partial<WindowReport> & { closed?: boolean }) | null;
    if (typeof body?.windowId !== 'string' || !body.windowId) return yield* Effect.fail(new ValidationError({ field: 'windowId', reason: 'missing' }));
    const { windowId, cwd, sessionId, view } = body;
    if (body.closed) {
      yield* Effect.sync(() => forgetWindow(windowId));
      return ok({ ok: true });
    }
    if (typeof cwd !== 'string' || !cwd) return yield* Effect.fail(new ValidationError({ field: 'cwd', reason: 'missing' }));
    yield* Effect.sync(() => reportWindow({
      windowId, cwd,
      sessionId: typeof sessionId === 'string' && sessionId ? sessionId : null,
      view: view && VIEWS.includes(view) ? view : null,
      focused: body.focused === true, canShow: body.canShow === true,
    }));
    return ok({ ok: true });
  })
);
