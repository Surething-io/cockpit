import { mkdtemp, mkdir, rm, writeFile, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseAgyModels } from '../../../shared/agyModels';
import { resolveAgyBinary } from './binary';
import { AgyEventAdapter, agyToolUse, agyUsage } from './events';

describe('parseAgyModels', () => {
  it('folds model × thinking-level ids into one entry per model', () => {
    const catalog = parseAgyModels([
      'Fetching available models...',
      'gemini-helium-high\tGemini Helium (High)',
      'gemini-helium-xhigh\tGemini Helium (XHigh)',
      'gemini-helium-low\tGemini Helium (Low)',
      'gemini-4-hydrogen-medium\tGemini Hydrogen (Medium)',
      'claude-plain\tClaude Plain',
    ].join('\n'));
    expect(catalog.defaultModel).toBe('gemini-helium');
    expect(catalog.models).toEqual([
      { id: 'gemini-helium', label: 'Gemini Helium', defaultReasoning: 'high',
        reasoning: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }, { id: 'xhigh', label: 'Extra High' }] },
      { id: 'gemini-4-hydrogen', label: 'Gemini Hydrogen', defaultReasoning: 'medium', reasoning: [{ id: 'medium', label: 'Medium' }] },
      { id: 'claude-plain', label: 'Claude Plain', reasoning: [] },
    ]);
  });
});

describe('resolveAgyBinary', () => {
  let home: string;
  beforeAll(async () => { home = await mkdtemp(join(tmpdir(), 'agy-bin-')); });
  afterAll(async () => { await rm(home, { recursive: true, force: true }); });

  it('prefers the configured path, then PATH, then the installer default', async () => {
    expect(resolveAgyBinary(' /custom/agy ', {}, 'darwin', home)).toBe('/custom/agy');
    const installed = join(home, '.local', 'bin', 'agy');
    await mkdir(join(home, '.local', 'bin'), { recursive: true });
    await writeFile(installed, '');
    await chmod(installed, 0o755);
    expect(resolveAgyBinary(undefined, { PATH: '/nonexistent' }, 'darwin', home)).toBe(installed);
    const onPath = join(home, 'pathdir');
    await mkdir(onPath);
    await writeFile(join(onPath, 'agy'), '');
    expect(resolveAgyBinary(undefined, { PATH: onPath }, 'darwin', home)).toBe(join(onPath, 'agy'));
  });

  it('explains how to install when nothing is found', () => {
    expect(() => resolveAgyBinary(undefined, { PATH: '' }, 'linux', join(home, 'missing'))).toThrow(/antigravity\.google\/cli\/install\.sh/);
  });
});

describe('Antigravity tool projection', () => {
  it('maps native calls onto the tools the transcript renderer knows', () => {
    expect(agyToolUse({ name: 'run_command', kind: 'execute', rawInput: { CommandLine: 'ls', toolSummary: 'List' } }))
      .toEqual({ name: 'Bash', input: { CommandLine: 'ls', toolSummary: 'List', command: 'ls', description: 'List' } });
    expect(agyToolUse({ name: 'list_dir', kind: 'read', rawInput: { DirectoryPath: '/w' } }).name).toBe('LS');
    expect(agyToolUse({ name: 'write_file', kind: 'edit', rawInput: { Path: '/w/a', Content: 'x' } }))
      .toEqual({ name: 'Write', input: { file_path: '/w/a', content: 'x' } });
    expect(agyToolUse({ name: 'write_file', kind: 'edit', rawInput: { Path: '/w/a' }, content: [{ type: 'diff', path: '/w/a', oldText: 'a', newText: 'b' }] }))
      .toEqual({ name: 'Edit', input: { file_path: '/w/a', old_string: 'a', new_string: 'b' } });
    expect(agyToolUse({ name: 'mystery_tool', kind: 'other', title: 'Mystery' }).name).toBe('mystery_tool');
    expect(agyToolUse({ name: 'invoke_subagent', kind: 'other', args: { Prompt: 'Count words', Role: 'Counter', TypeName: 'self' } }).input)
      .toMatchObject({ description: 'Counter', prompt: 'Count words', subagent_type: 'self' });
    expect(agyToolUse({ name: 'invoke_subagent', kind: 'other', args: { Prompt: 'x' } }).name).toBe('Task');
  });

  it('shows a plan artifact awaiting review as a plan card', () => {
    const plan = { name: 'write_file', kind: 'edit', rawInput: { Path: '/brain/s/implementation_plan.md', Content: '## Goal', ArtifactMetadata: { RequestFeedback: true } } };
    expect(agyToolUse(plan)).toEqual({ name: 'ExitPlanMode', input: { plan: '## Goal' } });
    expect(agyToolUse({ ...plan, content: [{ type: 'diff', path: '/brain/s/implementation_plan.md', oldText: '## Old', newText: '## New' }] }))
      .toEqual({ name: 'ExitPlanMode', input: { plan: '## New' } });
    // Other artifacts, and plans not asking for review, stay ordinary writes.
    expect(agyToolUse({ ...plan, rawInput: { ...plan.rawInput, Path: '/brain/s/walkthrough.md' } }).name).toBe('Write');
    expect(agyToolUse({ ...plan, rawInput: { ...plan.rawInput, ArtifactMetadata: { RequestFeedback: false } } }).name).toBe('Write');
  });

  it('announces an edit only once its diff has arrived', () => {
    const adapter = new AgyEventAdapter(() => 'x');
    expect(adapter.update({ sessionUpdate: 'tool_call', toolCallId: 'e', name: 'write_file', kind: 'edit', status: 'in_progress', rawInput: { Path: '/w/a' } })).toEqual([]);
    const events = adapter.update({ sessionUpdate: 'tool_call_update', toolCallId: 'e', status: 'completed', content: [{ type: 'diff', path: '/w/a', oldText: '1', newText: '2' }] });
    expect(events.map((event) => event.type)).toEqual(['assistant', 'user']);
    expect(JSON.stringify(events[0])).toContain('"name":"Edit"');
    expect(adapter.update({ sessionUpdate: 'tool_call_update', toolCallId: 'e', status: 'completed' })).toEqual([]);
  });

  it('reports usage with the cached input split out', () => {
    expect(agyUsage({ inputTokens: 10, outputTokens: 2, cachedReadTokens: 30 }))
      .toEqual({ input_tokens: 10, output_tokens: 2, cache_read_input_tokens: 30, cache_creation_input_tokens: 0 });
    expect(agyUsage(undefined)).toBeUndefined();
  });
});
