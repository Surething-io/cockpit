/**
 * /api/on/<name>/api/… — a `cockpit --on <name>` request, passed on to that computer
 * (PDR-0016, server/machines.ts). The name is in the path, not in a header: a server too
 * old to know it answers 404 instead of running the command here.
 */
import { handler } from '@cockpit/effect-runtime/server';
import { forward } from '../../machines';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PREFIX = /^\/api\/on\/([^/]+)(\/api\/.+)$/;

const pass = handler((req) => {
  const { pathname, search } = new URL(req.url);
  const [, name, path] = PREFIX.exec(pathname) ?? ['', '', ''];
  return forward(req, decodeURIComponent(name), `${path}${search}`);
});

export const GET = pass;
export const POST = pass;
