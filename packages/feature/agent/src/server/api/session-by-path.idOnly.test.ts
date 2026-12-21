/**
 * A session's history is readable by its id alone (PDR-0004): `cockpit session
 * <id> read` does not know the project, so a missing `cwd` is settled the way
 * every other session verb settles it (sessions/sessionCwd) instead of a 400.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import { join } from 'path';

const sessionPaths = new Map<string, string>();
const liveCwds = new Map<string, string>();

vi.mock('../../effect/transcriptIndexLive', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../effect/transcriptIndexLive')>();
  return {
    ...actual,
    findCodexSession: async (id: string) => (sessionPaths.has(id) ? { id, path: sessionPaths.get(id)! } : null),
  };
});

// A live run knows its own cwd — the first place sessionCwd looks.
vi.mock('../../server/sessionRunHub', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../server/sessionRunHub')>();
  return {
    ...actual,
    getRunInfo: (id: string) => (liveCwds.has(id) ? { cwd: liveCwds.get(id) } : actual.getRunInfo(id)),
  };
});

let POST: typeof import('./session-by-path').POST;
beforeAll(async () => {
  ({ POST } = await import('./session-by-path'));
}, 30_000);

const post = (body: unknown) =>
  POST(new Request('http://test.local/api/session-by-path', { method: 'POST', body: JSON.stringify(body) }));

describe('session-by-path by id alone', () => {
  it('reads the history without a cwd', async () => {
    const sessionId = 'codex-id-only';
    const dir = fs.mkdtempSync(join(os.tmpdir(), 'session-id-only-'));
    const file = join(dir, `${sessionId}.jsonl`);
    fs.writeFileSync(file, `${JSON.stringify({
      type: 'response_item',
      payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hello from the id' }] },
    })}\n`);
    sessionPaths.set(sessionId, file);
    liveCwds.set(sessionId, dir);

    const response = await post({ sessionId, limit: 5 });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.messages[0].content).toBe('hello from the id');
    expect(body.totalTurns).toBe(1);
  });

  it('still requires the session id', async () => {
    const response = await post({ cwd: '/tmp' });
    expect(response.status).toBe(400);
  });
});
