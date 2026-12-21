/**
 * GET /api/secret/pending
 *
 * The board cards waiting for an answer: `cockpit secret` requests from callers
 * outside any Cockpit run (server/secretRequests.ts). Prompt, command line,
 * caller and deadline — never a value. Desktop and /m fetch it on load and on
 * every `secret-requests-changed` global-state nudge.
 */
import { Effect } from 'effect';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { listExternalSecrets } from '../../secretRequests';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = handler(() => Effect.sync(() => ok({ requests: listExternalSecrets() })));
