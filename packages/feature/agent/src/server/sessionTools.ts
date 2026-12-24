import { createHash } from 'node:crypto';
import type { ChatMessage, CodexToolCall } from './api/session/transcriptParsers';

type Search = { name?: string; query?: string; before?: number; limit: number; offset: number };
type Lookup = { ref: string; result: boolean };
const REF = /^([1-9]\d*)\.(\d+)\.(\d+)\.[a-f0-9]{24}$/;

export function parseToolRequest(value: unknown): Search | Lookup | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const args = value as Record<string, unknown>;
  if ('ref' in args) {
    if (Object.keys(args).some(k => k !== 'ref' && k !== 'result') ||
        typeof args.ref !== 'string' || !REF.test(args.ref) ||
        ('result' in args && typeof args.result !== 'boolean')) return null;
    return { ref: args.ref, result: args.result === true };
  }
  if (Object.keys(args).some(k => !['name', 'query', 'limit', 'offset', 'before'].includes(k))) return null;
  const { name, query, before, limit = 20, offset = 0 } = args;
  if (name !== undefined && (typeof name !== 'string' || !name.trim())) return null;
  if (query !== undefined && (typeof query !== 'string' || !query.trim())) return null;
  if (before !== undefined && (typeof before !== 'number' || !Number.isSafeInteger(before) || before < 0)) return null;
  if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 100) return null;
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) return null;
  return { name: name?.toLowerCase(), query: query?.toLowerCase(), before, limit, offset };
}

// A position makes detail lookup constant-time on the cached history. The digest
// rejects stale coordinates after a history edit, but later results do not change it.
function identify(sessionId: string, call: CodexToolCall, turn: number, row: number, index: number) {
  const digest = createHash('sha256')
    .update(JSON.stringify([sessionId, call.id, call.timestamp, call.name, call.input]))
    .digest('hex').slice(0, 24);
  return {
    toolRef: [turn, row, index, digest].join('.'),
    toolId: call.id, turn, timestamp: call.timestamp, name: call.name,
    isError: call.isError, exitCode: call.exitCode, hasResult: call.result !== undefined,
  };
}

function snippet(text: string, query?: string): string | undefined {
  const at = query ? text.toLowerCase().indexOf(query) : 0;
  if (at < 0) return undefined;
  const start = Math.max(0, at - 60);
  const end = start + 180;
  const excerpt = text.slice(start, end).replace(/[\s\x00-\x1f\x7f-\x9f]+/g, ' ').trim();
  return (start ? '…' : '') + excerpt + (end < text.length ? '…' : '');
}

// Match actual argument values. JSON escaping would hide literal newlines and quotes.
function matchingValue(value: unknown, query: string): string | undefined {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) {
      const match = matchingValue(child, query);
      if (match !== undefined) return match;
    }
    return undefined;
  }
  return snippet(String(value), query);
}

function previewOf(input: CodexToolCall['input'], query?: string) {
  if (query) return matchingValue(input, query);
  const primary = input.command ?? input.file_path ?? input.path ?? input.pattern ?? input.url ??
    input.query ?? input.description ?? input.prompt;
  return snippet(typeof primary === 'string' ? primary : JSON.stringify(input));
}

export function sessionTools(sessionId: string, turns: ChatMessage[][], request: Search | Lookup) {
  if ('ref' in request) {
    const [turn, row, index] = request.ref.split('.').map(Number);
    const call = turns[turn - 1]?.[row]?.toolCalls?.[index];
    if (!call) return null;
    const meta = identify(sessionId, call, turn, row, index);
    if (meta.toolRef !== request.ref) return null;
    return { ...meta, ...(request.result ? { result: call.result } : { input: call.input }) };
  }
  const calls: Array<ReturnType<typeof identify> & { preview: string }> = [];
  let total = 0;
  const { before = turns.length, name, query, offset, limit } = request;
  for (let turn = Math.min(before, turns.length); turn > 0; turn--) {
    const messages = turns[turn - 1];
    for (let row = messages.length - 1; row >= 0; row--) {
      const tools = messages[row].toolCalls;
      if (!tools) continue;
      for (let i = tools.length - 1; i >= 0; i--) {
        const call = tools[i];
        if (name && call.name.toLowerCase() !== name) continue;
        const onPage = total >= offset && calls.length < limit;
        const preview = query || onPage ? previewOf(call.input, query) : '';
        if (preview === undefined) continue;
        if (onPage) calls.push({ ...identify(sessionId, call, turn, row, i), preview });
        total++;
      }
    }
  }
  return { calls, total, offset, totalTurns: turns.length };
}
