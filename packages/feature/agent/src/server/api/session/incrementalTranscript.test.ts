import { afterAll, describe, expect, it } from 'vitest';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseTranscriptFile } from './transcriptParsers';
import { parseClaudeIncremental, type ClaudeResume } from './incrementalTranscript';
import { historyProjection } from '../../historyWindow';

// The contract: reading a growing transcript incrementally — only the bytes
// appended since the last read — yields exactly what parsing the whole file
// yields at that moment (same JSON, same window proofs), and every complete
// line is folded once. A late tool result or task notification re-attaches to
// an earlier turn on both paths, because conversion still runs over all records.

const dir = mkdtempSync(join(tmpdir(), 'incremental-transcript-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}

function transcript(seed: number): string {
  const r = rng(seed);
  const pick = <T,>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  let n = 0;
  const id = (p: string) => `${p}-${seed}-${n++}`;
  const lines: string[] = [];
  const tools: string[] = [];
  const at = () => new Date(1_700_000_000_000 + n * 1000).toISOString();
  const words = ['alpha', '中文内容', 'line sep', 'emoji 🚀', 'plain'];
  const count = 25 + Math.floor(r() * 35);
  for (let i = 0; i < count; i++) {
    const kind = r();
    let line: string;
    if (kind < 0.18) {
      line = JSON.stringify({ type: 'user', uuid: id('u'), timestamp: at(), message: { role: 'user', content: `Q ${pick(words)} ${i}` } });
      if (r() < 0.15) lines.push(line); // an identical replay right after: must be skipped
    } else if (kind < 0.24) {
      line = JSON.stringify({ type: 'user', uuid: id('u'), timestamp: at(), message: { role: 'user', content: [{ type: 'text', text: `look ${i}` }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } }] } });
    } else if (kind < 0.42) {
      line = JSON.stringify({ type: 'assistant', uuid: id('a'), timestamp: at(), message: { role: 'assistant', content: [{ type: 'text', text: `A ${pick(words)} ${i}` }], usage: { input_tokens: i, output_tokens: i * 2 } } });
    } else if (kind < 0.56) {
      const tool = id('t');
      tools.push(tool);
      line = JSON.stringify({ type: 'assistant', uuid: id('a'), timestamp: at(), message: { role: 'assistant', content: [{ type: 'tool_use', id: tool, name: pick(['Bash', 'Read', 'Agent']), input: { command: `cmd ${i}` } }] } });
    } else if (kind < 0.70 && tools.length) {
      const tool = pick(tools);
      line = JSON.stringify({ type: 'user', uuid: id('u'), timestamp: at(), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tool, content: `out ${pick(words)}`.repeat(1 + Math.floor(r() * 4)), is_error: r() < 0.3 }] },
        ...(r() < 0.3 ? { toolUseResult: { isAsync: true, agentId: id('agent') } } : {}) });
    } else if (kind < 0.76 && tools.length) {
      // A late completion notice that settles a task launched turns earlier.
      line = JSON.stringify({ type: 'user', uuid: id('u'), timestamp: at(), origin: { kind: 'task-notification' }, message: { role: 'user', content: `<task-notification><tool-use-id>${pick(tools)}</tool-use-id><status>completed</status><summary>done ${i}</summary></task-notification>` } });
    } else if (kind < 0.80 && tools.length) {
      line = JSON.stringify({ type: 'user', uuid: id('u'), timestamp: at(), isMeta: true, sourceToolUseID: pick(tools), message: { role: 'user', content: [{ type: 'text', text: `skill body ${i}` }] } });
    } else if (kind < 0.84) {
      line = JSON.stringify({ type: 'ai-title', aiTitle: `Title ${i}` });
    } else if (kind < 0.87) {
      line = JSON.stringify({ type: 'summary', summary: `Summary ${i}` });
    } else if (kind < 0.92) {
      line = JSON.stringify({ type: 'api-request', body: 'x'.repeat(50) }); // dropped before decoding
    } else if (kind < 0.95) {
      line = '{"type":"user", broken json';
    } else {
      line = JSON.stringify({ type: 'system', subtype: 'info', content: `sys ${i}` });
    }
    lines.push(r() < 0.1 ? `${line}\r` : line);
  }
  return lines.join('\n') + '\n';
}

const asText = async (parsed: Awaited<ReturnType<typeof parseTranscriptFile>>) =>
  JSON.stringify({ parsed, proofs: historyProjection(parsed.messages, 'epoch').proofs });

describe('parseClaudeIncremental', () => {
  it('matches a whole-file parse at every moment of a growing transcript, folding each line once', async () => {
    for (let seed = 1; seed <= 40; seed++) {
      const bytes = Buffer.from(transcript(seed), 'utf8');
      const r = rng(seed * 7919);
      // Random cuts land mid-line (an unparseable tail); the dangerous moment is a
      // line written in full but not yet terminated, so cut right before some \n too.
      const newlines = [...bytes.keys()].filter((i) => bytes[i] === 0x0a);
      const beforeNewline = Array.from({ length: 4 }, () => newlines[Math.floor(r() * newlines.length)]);
      const cuts = [...new Set([...Array.from({ length: 8 }, () => Math.floor(r() * bytes.length)), ...beforeNewline])].sort((a, b) => a - b);
      const path = join(dir, `grow-${seed}.jsonl`);
      writeFileSync(path, '');
      let resume: ClaudeResume | undefined;
      let written = 0;
      for (const cut of [...cuts, bytes.length]) {
        appendFileSync(path, bytes.subarray(written, cut));
        written = cut;
        const step = await parseClaudeIncremental(path, resume);
        resume = step.resume;
        expect(await asText(step.parsed), `seed ${seed} at byte ${cut}`).toBe(await asText(await parseTranscriptFile(path)));
      }
      const completeLines = bytes.toString('utf8').split('\n').length - 1;
      expect(resume!.foldedLines, `seed ${seed}`).toBe(completeLines);
    }
  });

  it('starts over when the file was rewritten instead of appended to', async () => {
    const path = join(dir, 'rewrite.jsonl');
    const first = Buffer.from(transcript(101), 'utf8');
    writeFileSync(path, first);
    const { resume } = await parseClaudeIncremental(path);
    // Same BYTE length, different bytes, same inode: only the anchor can tell.
    const other = Buffer.from(transcript(202), 'utf8');
    const second = Buffer.concat([other.subarray(0, first.length), Buffer.alloc(Math.max(0, first.length - other.length), 0x20)]);
    expect(second.length).toBe(first.length);
    writeFileSync(path, second);
    const again = await parseClaudeIncremental(path, resume);
    expect(await asText(again.parsed)).toBe(await asText(await parseTranscriptFile(path)));
    // Shorter than what was folded: truncated.
    writeFileSync(path, transcript(303).slice(0, 200));
    const shorter = await parseClaudeIncremental(path, again.resume);
    expect(await asText(shorter.parsed)).toBe(await asText(await parseTranscriptFile(path)));
  });

  it('reads nothing but the new bytes when the file grew', async () => {
    const path = join(dir, 'append-only.jsonl');
    const text = transcript(404);
    const half = text.lastIndexOf('\n', Math.floor(text.length / 2)) + 1;
    writeFileSync(path, text.slice(0, half));
    const first = await parseClaudeIncremental(path);
    const linesBefore = first.resume.foldedLines;
    appendFileSync(path, text.slice(half));
    const second = await parseClaudeIncremental(path, first.resume);
    expect(second.resume.foldedLines - linesBefore).toBe(text.slice(half).split('\n').length - 1);
    expect(await asText(second.parsed)).toBe(await asText(await parseTranscriptFile(path)));
  });

  it('never continues the same resume twice — a second reader of it starts over', async () => {
    // The fold advances in place, so a resume is spent once continued; two reads
    // racing from one older version must not both build on it.
    const path = join(dir, 'reuse.jsonl');
    const lines = transcript(505).split('\n').filter(Boolean).map((l) => `${l}\n`);
    writeFileSync(path, lines.slice(0, 10).join(''));
    const first = await parseClaudeIncremental(path);
    appendFileSync(path, lines.slice(10, 20).join(''));
    await parseClaudeIncremental(path, first.resume);
    appendFileSync(path, lines.slice(20).join(''));
    const stale = await parseClaudeIncremental(path, first.resume);
    expect(await asText(stale.parsed)).toBe(await asText(await parseTranscriptFile(path)));
  });

  it('starts over when an old record was rewritten in place without the file growing', async () => {
    // Same inode, same size, the bytes before the fold point untouched: only a
    // change in an OLD record. A version that did not grow was not appended to.
    const record = (text: string) => JSON.stringify({ type: 'user', uuid: 'u-old', message: { role: 'user', content: text } }) + '\n';
    const later = transcript(606);
    for (const tail of ['', '{"type":"assistant","uuid":"x"']) { // with and without an unterminated last line
      const path = join(dir, `in-place-${tail ? 'tail' : 'clean'}.jsonl`);
      writeFileSync(path, record('OLD CONTENT') + later + tail);
      const { resume } = await parseClaudeIncremental(path);
      writeFileSync(path, record('NEW CONTENT') + later + tail);
      const again = await parseClaudeIncremental(path, resume);
      expect(await asText(again.parsed)).toBe(await asText(await parseTranscriptFile(path)));
      expect(again.parsed.messages[0].content).toBe('NEW CONTENT');
    }
  });
});
