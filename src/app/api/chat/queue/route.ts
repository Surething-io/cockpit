// `runtime` / `dynamic` are declared HERE: Next reads them by static analysis of the
// route file itself and ignores them when they arrive through a re-export.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export { GET, POST } from '@cockpit/feature-agent/server/api/chat/queue';
