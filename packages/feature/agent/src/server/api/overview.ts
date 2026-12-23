/** GET /api/overview — every item of `cockpit overview`, in listing order (server/overview.ts). */
import { Effect } from 'effect';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { overviewItems } from '../overview';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handler(() => overviewItems.pipe(Effect.map((items) => ok({ items }))));
