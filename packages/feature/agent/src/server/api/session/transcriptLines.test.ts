import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import { join } from 'path';
import { isIgnoredRecordLine, parseCodexTranscriptFile, parseTranscriptFile } from './transcriptParsers';

const LS = String.fromCharCode(0x2028);
const PS = String.fromCharCode(0x2029);

const user = (uuid: string, text: string) => ({ type: 'user', uuid, message: { role: 'user', content: text } });
const assistant = (uuid: string, text: string) => ({ type: 'assistant', uuid, message: { role: 'assistant', content: [{ type: 'text', text }] } });

function write(text: string): string {
  const dir = fs.mkdtempSync(join(os.tmpdir(), 'transcript-lines-'));
  const path = join(dir, 's.jsonl');
  fs.writeFileSync(path, text);
  return path;
}

const jsonl = (records: unknown[], eol = '\n') => records.map((r) => JSON.stringify(r)).join(eol) + eol;

describe('transcript line reading', () => {
  it('keeps a record whose text holds U+2028 / U+2029 (JSON.stringify leaves them raw)', async () => {
    const records = [user('u1', `a${LS}b`), assistant('a1', `c${PS}d`)];
    expect(JSON.stringify(records[0])).toContain(LS);
    const parsed = await parseTranscriptFile(write(jsonl(records)));
    expect(parsed.messages.map((m) => m.content)).toEqual([`a${LS}b`, `c${PS}d`]);
  });

  it('reads CRLF files, a missing final newline, and multibyte text across read chunks', async () => {
    const long = '漢字'.repeat(400_000); // > one 1 MiB read chunk, multibyte throughout
    const text = jsonl([user('u1', 'first'), assistant('a1', long)], '\r\n') + JSON.stringify(user('u2', 'last'));
    const parsed = await parseTranscriptFile(write(text));
    expect(parsed.messages.map((m) => m.content)).toEqual(['first', long, 'last']);
  });

  it('parses a file and its in-memory text identically', async () => {
    const text = jsonl([user('u1', `x${LS}y`), assistant('a1', 'ok'), { type: 'api-request', body: {} }]);
    expect(await parseTranscriptFile({ text })).toEqual(await parseTranscriptFile(write(text)));
  });

  it('drops API bookkeeping records without changing what is rendered', async () => {
    const kept = [user('u1', 'hi'), assistant('a1', 'there')];
    const noisy = [
      { type: 'api-request', id: 'r1', body: { messages: [] } },
      kept[0],
      { type: 'api-request-blob', data: 'x' },
      { type: 'api-request-shape', shape: {} },
      { type: 'cost-state', usd: 1 },
      kept[1],
    ];
    const clean = await parseTranscriptFile(write(jsonl(kept)));
    const filtered = await parseTranscriptFile(write(jsonl(noisy)));
    expect(filtered.messages).toEqual(clean.messages);
  });

  it('matches ignored types exactly, as the first key only', () => {
    expect(isIgnoredRecordLine('{"type":"api-request","id":1}')).toBe(true);
    expect(isIgnoredRecordLine('{"type":"api-request-blob","x":1}')).toBe(true);
    expect(isIgnoredRecordLine('{"type":"cost-state"}')).toBe(true);
    expect(isIgnoredRecordLine('{"type":"api-requests","id":1}')).toBe(false);
    expect(isIgnoredRecordLine('{"type":"user","note":"{\\"type\\":\\"api-request\\"}"}')).toBe(false);
    expect(isIgnoredRecordLine('{"parentUuid":null,"type":"api-request"}')).toBe(false);
  });

  it('keeps U+2028 records in codex rollouts too', async () => {
    const text = jsonl([
      { type: 'event_msg', payload: { type: 'task_started', turn_id: 't1' } },
      { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'q' }] } },
      { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: `p${LS}q` }] } },
    ]);
    const parsed = await parseCodexTranscriptFile(write(text));
    expect(parsed.messages.at(-1)?.content).toBe(`p${LS}q`);
  });
});
