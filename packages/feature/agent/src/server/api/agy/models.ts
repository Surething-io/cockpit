import { Effect } from 'effect';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { listAgyModels } from '../../engines/agyAcp/models';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const GET = handler(() => listAgyModels().pipe(Effect.map(ok)));
