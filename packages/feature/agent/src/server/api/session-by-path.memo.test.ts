import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import { join } from 'path';

const sessionPaths = new Map<string, string>();
const parseCalls = { count: 0 };

vi.mock('../../effect/transcriptIndexLive', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../effect/transcriptIndexLive')>();
  return {
    ...actual,
    findCodexSession: async (id: string) => {
      const path = sessionPaths.get(id);
      return path ? { id, path } : null;
    },
  };
});

vi.mock('./session/transcriptParsers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./session/transcriptParsers')>();
  return {
    ...actual,
    parseCodexTranscriptFile: (...args: Parameters<typeof actual.parseCodexTranscriptFile>) => {
      parseCalls.count++;
      return actual.parseCodexTranscriptFile(...args);
    },
  };
});

let POST: typeof import('./session-by-path').POST;
let clearParsedHistory: typeof import('../parsedHistoryCache').clearParsedHistory;

beforeAll(async () => {
  ({ POST } = await import('./session-by-path'));
  ({ clearParsedHistory } = await import('../parsedHistoryCache'));
}, 30_000);

beforeEach(() => {
  parseCalls.count = 0;
  clearParsedHistory();
});

const turn = (text: string, answer: string) => [
  { type: 'event_msg', payload: { type: 'task_started', turn_id: `t-${text}` } },
  { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } },
  { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] } },
];

function writeTranscript(sessionId: string, turns: number): string {
  const dir = fs.mkdtempSync(join(os.tmpdir(), 'session-by-path-memo-'));
  const filePath = join(dir, `${sessionId}.jsonl`);
  const lines = Array.from({ length: turns }, (_, i) => turn(`q${i}`, `a${i}`)).flat();
  fs.writeFileSync(filePath, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
  sessionPaths.set(sessionId, filePath);
  return filePath;
}

async function read(sessionId: string, extra: Record<string, unknown> = {}) {
  const response = await POST(new Request('http://test.local/api/session-by-path', {
    method: 'POST',
    body: JSON.stringify({ cwd: '/tmp', sessionId, ...extra }),
  }));
  return response.json();
}

const texts = (body: { messages: Array<{ content: string }> }) => body.messages.map((m) => m.content);

describe('session-by-path parsed-history memo', () => {
  it('parses an unchanged transcript once across concurrent opens and later pages', async () => {
    writeTranscript('memo-shared', 25);
    // All three in flight before any resolves, like the remounting tab once did.
    const pending = [read('memo-shared', { limit: 10 }), read('memo-shared', { limit: 10 }), read('memo-shared', { limit: 10 })];
    const a = await pending[0], b = await pending[1], c = await pending[2];
    expect(parseCalls.count).toBe(1);
    expect(texts(a)).toEqual(texts(b));
    expect(texts(a)).toEqual(texts(c));
    expect(a.beforeProof).toBe(b.beforeProof);

    // Scroll-up paging reads the same version: no reparse, and the proof chain holds.
    const older = await read('memo-shared', { limit: 10, beforeTurnIndex: a.startTurnIndex, expectedBeforeProof: a.beforeProof });
    expect(parseCalls.count).toBe(1);
    expect(older.replacesWindow).toBe(false);
    expect(older.startTurnIndex).toBe(5);
    expect(texts(older)[0]).toBe('q5');
  });

  it('serves appended turns, with the same window an uncached read produces', async () => {
    const path = writeTranscript('memo-append', 12);
    const first = await read('memo-append', { limit: 10 });
    expect(first.totalTurns).toBe(12);

    fs.appendFileSync(path, turn('q12', 'a12').map((line) => JSON.stringify(line)).join('\n') + '\n');
    const grown = await read('memo-append', { limit: 10 });
    expect(parseCalls.count).toBe(2);
    expect(grown.totalTurns).toBe(13);
    expect(texts(grown).at(-2)).toBe('q12');
    expect(grown.fingerprint).not.toBe(first.fingerprint);

    clearParsedHistory();
    const uncached = await read('memo-append', { limit: 10 });
    expect(uncached).toEqual(grown);
  });
});
