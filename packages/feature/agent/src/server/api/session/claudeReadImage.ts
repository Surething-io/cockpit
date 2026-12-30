import path from 'node:path';
import type { MessageImage } from '@cockpit/shared-utils';

// The bytes are served from our own origin, so the recorded type is never trusted beyond raster images.
const RASTER_TYPES = new Set<string>(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);

/**
 * The image a Claude session's Read returned for `target`, from the transcript itself.
 *
 * With `toolCallId` it is what that one call saw. Without it (a link in a reply) every Read of
 * the path counts, and differing images fail closed rather than showing the wrong one.
 */
export function findClaudeReadImage(text: string, target: string, cwd: string, toolCallId?: string | null): MessageImage | null {
  const wanted = path.resolve(target);
  const calls = new Set<string>();
  let found: MessageImage | null = null;
  for (const line of text.split('\n')) {
    // Skip the parse for rows that cannot matter: image transcripts run to many megabytes.
    if (!line.includes('"tool_use"') && !line.includes('"tool_result"')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry?.type !== 'assistant' && entry?.type !== 'user') continue;
    const content = entry.message?.content;
    if (!Array.isArray(content)) continue;
    for (const block of content) {
      if (entry.type === 'assistant') {
        if (block?.type !== 'tool_use' || block.name !== 'Read' || typeof block.input?.file_path !== 'string') continue;
        if (toolCallId && block.id !== toolCallId) continue;
        if (path.resolve(cwd, block.input.file_path) === wanted) calls.add(block.id);
        continue;
      }
      if (block?.type !== 'tool_result' || !calls.has(block.tool_use_id) || !Array.isArray(block.content)) continue;
      const source = block.content.find((part: { type?: string } | null) => part?.type === 'image')?.source;
      if (source?.type !== 'base64' || typeof source.data !== 'string' || !RASTER_TYPES.has(source.media_type)) continue;
      if (found && (found.media_type !== source.media_type || found.data !== source.data)) return null;
      found = { type: 'base64', media_type: source.media_type, data: source.data };
    }
  }
  return found;
}
