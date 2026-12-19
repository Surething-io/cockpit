import type { RunEvent } from '../types';
import { object, type AcpObject } from './client';

/** Flattens ACP content (strings, content blocks, diffs, nested arrays) into display text. */
export function acpContentText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(acpContentText).filter(Boolean).join('\n');
  const block = object(value);
  if (typeof block.output_for_prompt === 'string') return block.output_for_prompt;
  if (typeof block.output === 'string') return block.output;
  if (typeof block.text === 'string') return block.text;
  if (block.content) return acpContentText(block.content);
  if (block.type === 'diff') return `${block.path ?? ''}\n${block.newText ?? ''}`;
  return '';
}

/** ACP `ToolKind` → the Claude-shaped tool name the transcript renderer knows. */
export const ACP_TOOL_NAMES: Record<string, string> = {
  read: 'Read', edit: 'Edit', execute: 'Bash', search: 'Grep', fetch: 'WebFetch', think: 'Think',
};

/** Display transcript uses the existing Claude-shaped reader; native context stays in the agent. */
export function acpTranscriptEvent(event: RunEvent): AcpObject | null {
  if (event.type === 'stream_event') {
    const delta = object(object(event.event).delta);
    const block = delta.type === 'text_delta' ? { type: 'text', text: delta.text }
      : delta.type === 'thinking_delta' ? { type: 'thinking', thinking: delta.thinking } : null;
    return block ? { type: 'assistant', message: { role: 'assistant', content: [block] } } : null;
  }
  if (event.type === 'assistant' || event.type === 'user') return event;
  return null;
}
