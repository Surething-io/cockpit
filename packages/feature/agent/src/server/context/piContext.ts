import { Effect } from 'effect';
import { AppError } from '@cockpit/effect-core';
import { isPiEngine } from '@cockpit/shared-utils';
import type { SessionEntry } from '@earendil-works/pi-coding-agent';
import { readPiEntries, piSelection } from '../../effect/piSessionLive';
import { PI_MODEL_ALIASES, PI_MODEL_CAPABILITIES } from '../engines/shared/piModelCapabilities';
import type { ContextCategoryId, ContextItem, ContextNote, ContextSnapshot } from '../../shared/contextSnapshot';
import { OLLAMA_RUN_CONTEXT_ENTRY, sameOllamaModel } from '../../shared/piThinking';
import { asNumber, asRecord, categorize, pushItem, textItem } from './contextShared';

/**
 * Pi persists the model's context natively: system prompts are `role: system`
 * messages with named sections and `toolsAdded` schemas, and compaction is an
 * entry the SDK projection already resolves. Ollama's deployment-specific
 * budget is captured separately as metadata on the native branch.
 */

const ORDER: ContextCategoryId[] = ['system', 'memory', 'tools', 'skills', 'environment', 'summary', 'messages', 'tool_io', 'reasoning', 'other'];

type Msg = Record<string, unknown>;

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => {
    const rec = asRecord(part);
    if (!rec) return '';
    if (rec.type === 'text' && typeof rec.text === 'string') return rec.text;
    if (rec.type === 'image') return '[image]';
    return '';
  }).filter(Boolean).join('\n');
}

const SECTION_CATEGORY: Record<string, ContextCategoryId> = { skills: 'skills', cwd: 'environment' };

function addSystem(buckets: Map<ContextCategoryId, ContextItem[]>, msg: Msg, index: number): void {
  const prefix = index === 0 ? '' : 'update · ';
  const base = contentText(msg.content);
  if (base.trim()) pushItem(buckets, 'system', textItem(`s${index}.content`, `${prefix}${index === 0 ? 'base' : 'instructions'}`, base, 'markdown'));
  const sections = asRecord(msg.sections) ?? {};
  for (const [name, value] of Object.entries(sections)) {
    if (typeof value !== 'string') continue;
    if (name === 'project_context') {
      // One item per memory file so each can be opened on its own.
      const files = [...value.matchAll(/<project_instructions path="([^"]+)">\n([\s\S]*?)\n<\/project_instructions>/g)];
      if (files.length) {
        files.forEach((m, i) => pushItem(buckets, 'memory', textItem(`s${index}.ctx${i}`, `${prefix}${m[1]}`, m[2], 'markdown', { path: m[1] })));
        continue;
      }
    }
    const cat = name === 'project_context' ? 'memory' : SECTION_CATEGORY[name] ?? 'system';
    pushItem(buckets, cat, textItem(`s${index}.${name}`, `${prefix}${name}`, value, 'markdown'));
  }
  const tools = Array.isArray(msg.toolsAdded) ? msg.toolsAdded : [];
  tools.forEach((tool, i) => {
    const name = String(asRecord(tool)?.name ?? `tool ${i}`);
    pushItem(buckets, 'tools', textItem(`s${index}.tool${i}`, `${prefix}${name}`, JSON.stringify(tool, null, 2), 'json'));
  });
  const removed = Array.isArray(msg.toolsRemoved) ? msg.toolsRemoved : [];
  if (removed.length) {
    const names = new Set(removed.map((ref) => String(asRecord(ref)?.name ?? ref)));
    buckets.set('tools', (buckets.get('tools') ?? []).filter((item) => !names.has(item.label.replace(/^update · /, ''))));
  }
}

function piUsageTotal(value: unknown): number {
  const usage = asRecord(value);
  // Same formula Pi's own footer uses: the whole prompt plus this reply.
  return (asNumber(usage?.input) ?? 0) + (asNumber(usage?.cacheRead) ?? 0) + (asNumber(usage?.cacheWrite) ?? 0) + (asNumber(usage?.output) ?? 0);
}

function recordedOllamaWindow(branch: SessionEntry[], model: string, usageEntryId?: string): number | null {
  // Match the run budget to the turn whose usage is displayed. The branch also
  // retains metadata before the projection's compaction cutoff.
  const end = usageEntryId === undefined ? branch.length : branch.findIndex((entry) => entry.id === usageEntryId);
  for (let i = end - 1; i >= 0; i--) {
    const entry = branch[i];
    if (entry.type === 'model_change' || (entry.type === 'message' && entry.message.role === 'user')) break;
    if (entry.type !== 'custom' || entry.customType !== OLLAMA_RUN_CONTEXT_ENTRY) continue;
    const data = asRecord(entry.data);
    const window = asNumber(data?.contextWindow);
    if (typeof data?.model === 'string' && sameOllamaModel(data.model, model) &&
        window !== undefined && Number.isSafeInteger(window) && window > 0) return window;
    break;
  }
  return null;
}

export function piContextFromMessages(messages: Msg[], engine: string, model: string | undefined, contextWindow?: number | null): ContextSnapshot {
  const buckets = new Map<ContextCategoryId, ContextItem[]>();
  const notes: ContextNote[] = ['estimated_breakdown'];
  let systemIndex = 0;
  let usedTokens: number | null = null;
  let capturedAt: string | undefined;

  messages.forEach((msg, i) => {
    const id = `m${i}`;
    switch (msg.role) {
      case 'system':
        addSystem(buckets, msg, systemIndex++);
        break;
      case 'user':
        pushItem(buckets, 'messages', textItem(id, 'user', contentText(msg.content), 'markdown'));
        break;
      case 'assistant': {
        const parts = Array.isArray(msg.content) ? msg.content : [];
        const text = parts.map((p) => asRecord(p)).filter((p) => p?.type === 'text').map((p) => String(p!.text ?? '')).join('\n');
        if (text.trim()) pushItem(buckets, 'messages', textItem(id, 'assistant', text, 'markdown'));
        parts.forEach((part, j) => {
          const rec = asRecord(part);
          if (rec?.type === 'thinking' && typeof rec.thinking === 'string' && rec.thinking) {
            pushItem(buckets, 'reasoning', textItem(`${id}.t${j}`, rec.redacted ? 'thinking (redacted)' : 'thinking', rec.thinking));
          } else if (rec?.type === 'toolCall') {
            pushItem(buckets, 'tool_io', textItem(`${id}.c${j}`, `→ ${String(rec.name ?? 'tool')}`, JSON.stringify(rec.arguments ?? {}, null, 2), 'json'));
          }
        });
        // Failed or aborted replies carry all-zero usage and say nothing about size.
        const total = piUsageTotal(msg.usage);
        if (total > 0) {
          usedTokens = total;
          const ts = asNumber(msg.timestamp);
          capturedAt = ts ? new Date(ts).toISOString() : capturedAt;
        }
        break;
      }
      case 'toolResult':
        pushItem(buckets, 'tool_io', textItem(id, `← ${String(msg.toolName ?? 'tool')}${msg.isError ? ' (error)' : ''}`, contentText(msg.content)));
        break;
      case 'compactionSummary':
        notes.push('after_compaction');
        pushItem(buckets, 'summary', textItem(id, 'compaction summary', String(msg.summary ?? ''), 'markdown'));
        break;
      case 'branchSummary':
        pushItem(buckets, 'summary', textItem(id, 'branch summary', String(msg.summary ?? ''), 'markdown'));
        break;
      case 'bashExecution':
        if (msg.excludeFromContext) break;
        pushItem(buckets, 'tool_io', textItem(id, `! ${String(msg.command ?? '')}`.slice(0, 80), `$ ${String(msg.command ?? '')}\n${String(msg.output ?? '')}`));
        break;
      case 'custom':
        pushItem(buckets, 'other', textItem(id, String(msg.customType ?? 'custom'), contentText(msg.content), 'markdown'));
        break;
      default:
        pushItem(buckets, 'other', textItem(id, String(msg.role ?? 'message'), JSON.stringify(msg, null, 2), 'json'));
    }
  });

  if (usedTokens === null) notes.push('usage_unknown');
  const caps = isPiEngine(engine) && engine !== 'ollama' && model
    ? PI_MODEL_CAPABILITIES[engine]?.[PI_MODEL_ALIASES[engine]?.[model] ?? model]
    : undefined;
  return {
    engine, model, usedTokens, contextWindow: contextWindow ?? caps?.contextWindow ?? null, capturedAt,
    categories: categorize(buckets, ORDER),
    notes,
  };
}

export const buildPiContext = (sessionPath: string): Effect.Effect<ContextSnapshot, AppError> => Effect.gen(function* () {
  const { entries, header } = yield* readPiEntries(sessionPath);
  const { branch, projection } = yield* Effect.tryPromise({
    try: async () => {
      const { SessionManager } = await import('@earendil-works/pi-coding-agent');
      // In-memory: building context from a native file must never migrate it on disk.
      const manager = SessionManager.inMemory(header.cwd, undefined, entries);
      return { branch: manager.getBranch(), projection: manager.buildSessionProjection() };
    },
    catch: (cause) => new AppError({ message: `Cannot build Pi context for ${sessionPath}`, cause }),
  });
  const { engine, model } = piSelection(branch);
  let contextWindow: number | null = null;
  if (engine === 'ollama' && model) {
    const usageEntry = projection.entries.findLast(({ messages }) => messages.some((message) =>
      message.role === 'assistant' && piUsageTotal(message.usage) > 0));
    contextWindow = recordedOllamaWindow(branch, model, usageEntry?.sourceEntry.id);
  }
  return piContextFromMessages(projection.messages as unknown as Msg[], engine, model, contextWindow);
}).pipe(Effect.withSpan('agent.context.pi'));
