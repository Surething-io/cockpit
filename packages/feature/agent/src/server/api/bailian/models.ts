/** /api/bailian/models — the models the Bailian Token Plan serves (see makeTableModelsRoute). */
import { makeTableModelsRoute } from '../engineModels';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = makeTableModelsRoute('bailian');
