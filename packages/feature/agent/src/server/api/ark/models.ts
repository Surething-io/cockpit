/**
 * /api/ark/models — the models the Ark Coding Plan serves.
 *
 * The plan documents no /models listing, so the list is the audited capability table
 * (piModelCapabilities): a model outside it could not run anyway, since its limits
 * would be unknown.
 */
import { Effect } from 'effect';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { PI_MODEL_CAPABILITIES } from '../../engines/shared/piModelCapabilities';
import type { EngineModelInfo } from '../engineModels';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Still served for existing sessions, but announced as going offline. */
const RETIRING = new Set(['kimi-k3']);

export const GET = handler(() => Effect.succeed(ok({
  models: Object.entries(PI_MODEL_CAPABILITIES.ark ?? {})
    .filter(([id]) => !RETIRING.has(id))
    .map(([id, caps]): EngineModelInfo => ({ id, contextTokens: caps.contextWindow })),
})));
