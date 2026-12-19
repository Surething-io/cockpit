import { randomUUID } from 'node:crypto';
import type { RunEvent } from '../types';
import { object, type AcpObject } from '../acp/client';
import { ACP_TOOL_NAMES, acpContentText } from '../acp/events';

// Antigravity's native argument names drift between releases; accept every spelling seen.
const COMMAND_KEYS = ['CommandLine', 'command_line', 'commandLine', 'command'];
const EDIT_PATH_KEYS = ['TargetFile', 'target_file', 'AbsolutePath', 'absolute_path', 'Path'];
const READ_PATH_KEYS = ['AbsolutePath', 'absolute_path', 'Path', 'File', 'DirectoryPath'];

const NATIVE_NAMES: Record<string, string> = {
  read_file: 'Read', view_file: 'Read', list_dir: 'LS', run_command: 'Bash',
  grep_search: 'Grep', find_by_name: 'Glob', search_web: 'WebSearch', read_url_content: 'WebFetch',
};

function firstString(record: AcpObject, keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return undefined;
}

function diffBlock(tool: AcpObject): AcpObject | undefined {
  return (Array.isArray(tool.content) ? tool.content : []).map(object).find((block) => block.type === 'diff');
}

/** Native Antigravity call → the Claude-shaped tool_use the transcript renderer knows. */
export function agyToolUse(tool: AcpObject): { name: string; input: AcpObject } {
  const raw = object(tool.rawInput ?? tool.args);
  const nativeName = typeof tool.name === 'string' ? tool.name : undefined;
  const kind = String(tool.kind ?? '');
  // Plan mode writes its plan as an artifact asking for review; show it as Claude's plan
  // card (ExitPlanMode) so the user can approve it in place. The diff, when present, holds
  // the whole new file, so an edited plan is shown in full too.
  const artifact = object(raw.ArtifactMetadata);
  const planPath = firstString(raw, EDIT_PATH_KEYS) ?? (typeof diffBlock(tool)?.path === 'string' ? String(diffBlock(tool)!.path) : '');
  if (artifact.RequestFeedback === true && /(^|[\\/])implementation_plan\.md$/.test(planPath)) {
    const diff = diffBlock(tool);
    const plan = typeof diff?.newText === 'string' ? diff.newText : typeof raw.Content === 'string' ? raw.Content : '';
    if (plan) return { name: 'ExitPlanMode', input: { plan } };
  }
  if (kind === 'edit') {
    const diff = diffBlock(tool);
    const filePath = (typeof diff?.path === 'string' ? diff.path : undefined) ?? firstString(raw, EDIT_PATH_KEYS) ?? '';
    if (diff && typeof diff.oldText === 'string') {
      return { name: 'Edit', input: { file_path: filePath, old_string: diff.oldText, new_string: String(diff.newText ?? '') } };
    }
    const content = typeof diff?.newText === 'string' ? diff.newText : String(raw.Content ?? raw.content ?? '');
    return { name: 'Write', input: { file_path: filePath, content } };
  }
  if (nativeName === 'invoke_subagent') {
    // Rendered as Cockpit's subagent card; the transcript comes from agySubagentTranscript.
    return { name: 'Task', input: { ...raw, description: typeof raw.Role === 'string' ? raw.Role : 'Subagent',
      prompt: typeof raw.Prompt === 'string' ? raw.Prompt : '', ...(typeof raw.TypeName === 'string' ? { subagent_type: raw.TypeName } : {}) } };
  }
  const name = (nativeName && NATIVE_NAMES[nativeName]) ?? ACP_TOOL_NAMES[kind] ?? nativeName ?? String(tool.title ?? 'AntigravityTool');
  const input: AcpObject = { ...raw };
  if (name === 'Bash') {
    input.command = firstString(raw, COMMAND_KEYS) ?? String(tool.title ?? '');
    if (typeof raw.toolSummary === 'string') input.description = raw.toolSummary;
  } else if (name === 'Read' || name === 'LS') {
    const path = firstString(raw, READ_PATH_KEYS);
    if (path) input[name === 'LS' ? 'path' : 'file_path'] = path;
  }
  return { name, input };
}

/**
 * Projects `session/update` notifications into Cockpit run events. Partial tool updates are
 * merged per call. Edits are announced only once they finish: the diff Antigravity attaches
 * (whole-file old/new text) arrives with the final update, and an edit runs in milliseconds.
 */
export class AgyEventAdapter {
  constructor(private readonly nextId: () => string = randomUUID) {}

  private readonly tools = new Map<string, AcpObject>();
  private readonly announced = new Set<string>();
  private readonly completed = new Set<string>();

  update(update: AcpObject): RunEvent[] {
    const kind = update.sessionUpdate;
    if (kind === 'agent_message_chunk' || kind === 'agent_thought_chunk') {
      const text = acpContentText(update.content);
      if (!text) return [];
      return [{ type: 'stream_event', event: { type: 'content_block_delta', delta: kind === 'agent_thought_chunk'
        ? { type: 'thinking_delta', thinking: text } : { type: 'text_delta', text } } }];
    }
    if (kind === 'tool_call' || kind === 'tool_call_update') {
      const id = update.toolCallId;
      if (typeof id !== 'string' || this.completed.has(id)) return [];
      const tool = { ...this.tools.get(id), ...update };
      this.tools.set(id, tool);
      const finished = tool.status === 'completed' || tool.status === 'failed';
      const events: RunEvent[] = [];
      if (!this.announced.has(id) && (tool.kind !== 'edit' || finished)) {
        this.announced.add(id);
        events.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id, ...agyToolUse(tool) }] } });
      }
      if (finished) {
        this.completed.add(id);
        this.tools.delete(id);
        const rawOutput = object(tool.rawOutput);
        const output = tool.kind === 'edit' && tool.status === 'completed' ? 'File updated.'
          : acpContentText(tool.content) || acpContentText(tool.rawOutput)
            || (tool.rawOutput === undefined ? '' : JSON.stringify(tool.rawOutput));
        const exitCode = rawOutput.exit_code;
        events.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: output,
          is_error: tool.status === 'failed', ...(typeof exitCode === 'number' ? { exit_code: exitCode } : {}) }] } });
      }
      return events;
    }
    if (kind === 'plan' && Array.isArray(update.entries)) {
      const id = `agy-plan-${this.nextId()}`;
      return [{ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: 'TodoWrite', input: {
        todos: update.entries.map((entry) => ({ ...object(entry), activeForm: object(entry).content })),
      } }] } }, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'Plan updated.' }] } }];
    }
    return [];
  }

  /** Calls still open when the prompt ended (cancel, crash): close them so the UI stops spinning. */
  closeOpenTools(reason: string): RunEvent[] {
    const events: RunEvent[] = [];
    for (const [id, tool] of this.tools) {
      if (!this.announced.has(id)) {
        this.announced.add(id);
        events.push({ type: 'assistant', message: { content: [{ type: 'tool_use', id, ...agyToolUse(tool) }] } });
      }
      events.push({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: reason, is_error: true }] } });
      this.completed.add(id);
    }
    this.tools.clear();
    return events;
  }
}

/** Antigravity reports input without the cached part; the transcript wants Claude's split. */
export function agyUsage(usage: unknown): AcpObject | undefined {
  const u = object(usage);
  if (typeof u.inputTokens !== 'number' && typeof u.outputTokens !== 'number') return undefined;
  const num = (value: unknown): number => typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return {
    input_tokens: num(u.inputTokens),
    output_tokens: num(u.outputTokens),
    cache_read_input_tokens: num(u.cachedReadTokens),
    cache_creation_input_tokens: num(u.cachedWriteTokens),
  };
}
