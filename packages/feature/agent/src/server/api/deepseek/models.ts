/** /api/deepseek/models — see ../engineModels. */
import { apiKeyModelsRoute } from '../engineModels';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const GET = apiKeyModelsRoute('deepseek');
