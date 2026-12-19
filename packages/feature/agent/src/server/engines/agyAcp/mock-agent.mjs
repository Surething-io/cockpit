// Plays `agy acp` (Antigravity CLI 1.6.1) for tests. Frames mirror ones captured from the real
// CLI: configOptions on session open, native tool names with rawInput, whole-file diffs on
// edits, usage_update with context occupancy, and usage on the prompt response.
import { createInterface } from 'node:readline';
import { appendFileSync } from 'node:fs';

const [scenario, trace] = process.argv.slice(2);
const send = (frame) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`);
const reply = (id, result) => send({ id, result });
let sessionId = 'agy-test-session';
const update = (value) => send({ method: 'session/update', params: { sessionId, update: value } });
// Current values, as the real CLI reports them back after each set (resume resets them).
const current = { model: 'gemini-helium', thought_level: 'high', mode: 'default' };
const configOptions = () => [
  { id: 'model', category: 'model', type: 'select', currentValue: current.model,
    options: [{ value: 'gemini-helium', name: 'Gemini Helium' }, { value: 'gemini-4-hydrogen', name: 'Gemini Hydrogen' }] },
  { id: 'thought_level', category: 'thought_level', type: 'select', currentValue: current.thought_level,
    options: ['low', 'medium', 'high', 'xhigh'].map((value) => ({ value, name: value })) },
  { id: 'mode', category: 'mode', type: 'select', currentValue: current.mode, options: ['default', 'accept-edits', 'auto', 'plan'].map((value) => ({ value, name: value })) },
];

for await (const line of createInterface({ input: process.stdin })) {
  const frame = JSON.parse(line);
  appendFileSync(trace, `${JSON.stringify({ ...frame, pid: process.pid, argv: process.argv.slice(4), geminiKey: !!process.env.GEMINI_API_KEY })}\n`);
  const { id, method, params = {} } = frame;
  if (method === 'initialize') {
    reply(id, { protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { resume: {} }, promptCapabilities: { image: true } },
      authMethods: [{ id: 'oauth-personal', name: 'Continue with Google' }] });
  } else if (method === 'session/new' || method === 'session/resume') {
    if (scenario === 'signin') {
      send({ id, error: { code: -32000, message: 'Authentication required' } });
      continue;
    }
    if (method === 'session/resume') sessionId = params.sessionId;
    update({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'goal' }] });
    update({ sessionUpdate: 'usage_update', used: 0, size: 1048576 });
    reply(id, { sessionId, configOptions: configOptions() });
  } else if (method === 'session/set_config_option') {
    const option = configOptions().find((entry) => entry.id === params.configId);
    if (!option?.options.some((choice) => choice.value === params.value)) {
      send({ id, error: { code: -32602, message: `"${params.value}" is not offered for ${params.configId}` } });
      continue;
    }
    current[params.configId] = params.value;
    reply(id, { configOptions: configOptions() });
  } else if (method === 'session/prompt') {
    if (scenario === 'crash') {
      update({ sessionUpdate: 'tool_call', toolCallId: 'cmd-1', name: 'run_command', kind: 'execute', status: 'in_progress',
        title: 'sleep 9', rawInput: { CommandLine: 'sleep 9' } });
      setTimeout(() => process.exit(3), 50);
      continue;
    }
    update({ sessionUpdate: 'session_info_update', title: 'Mock title' });
    update({ sessionUpdate: 'tool_call', toolCallId: 'read-1', name: 'read_file', kind: 'read', status: 'in_progress',
      title: 'File note.txt', rawInput: { Path: '/work/note.txt' } });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'read-1', status: 'completed', rawOutput: 'hello',
      content: [{ type: 'content', content: { type: 'text', text: 'hello' } }] });
    update({ sessionUpdate: 'tool_call', toolCallId: 'edit-1', name: 'write_file', kind: 'edit', status: 'in_progress',
      title: 'File out.txt', rawInput: { Path: '/work/out.txt', Content: 'new' } });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'edit-1', status: 'completed', rawOutput: {},
      content: [{ type: 'diff', path: '/work/out.txt', oldText: 'old', newText: 'new' }] });
    update({ sessionUpdate: 'tool_call', toolCallId: 'cmd-1', name: 'run_command', kind: 'execute', status: 'in_progress',
      title: 'ls', rawInput: { CommandLine: 'ls -la', toolSummary: 'List files' } });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 'cmd-1', status: 'completed',
      rawOutput: { output: 'Command exited with code 0.', exit_code: 0 },
      content: [{ type: 'content', content: { type: 'text', text: 'Command exited with code 0.' } }] });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello ' }, messageId: 'step-1' });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '世界' }, messageId: 'step-1' });
    update({ sessionUpdate: 'usage_update', used: 15154, size: 1048576 });
    reply(id, { stopReason: 'end_turn', usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 300, cachedWriteTokens: 0, thoughtTokens: 5 } });
  } else if (method === 'session/cancel') {
    // Notification; nothing to answer.
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: `unknown ${method}` } });
  }
}
