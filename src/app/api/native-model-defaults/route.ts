// `runtime` / `dynamic` are declared HERE, not re-exported: Next only reads literals.
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export { GET } from '@cockpit/feature-agent/server/api/native-model-defaults';
