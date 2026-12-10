/** /api/ark/models — the models the Ark Coding Plan serves (see makeTableModelsRoute). */
import { makeTableModelsRoute } from '../engineModels';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// kimi-k3 is still served for existing sessions, but announced as going offline.
export const GET = makeTableModelsRoute('ark', ['kimi-k3']);
