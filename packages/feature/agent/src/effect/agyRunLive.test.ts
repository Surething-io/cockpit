import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { RunCtx, RunEvent } from '../server/engines/types';

describe('Antigravity ACP runner', () => {
  let home: string;
  let runAgyTurn: typeof import('./agyRunLive').runAgyTurn;
  let agySessionPath: typeof import('./agySessionLive').agySessionPath;
  let parseTranscriptFile: typeof import('../server/api/session/transcriptParsers').parseTranscriptFile;
  let serial = 0;
  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'cockpit-agy-'));
    vi.stubEnv('COCKPIT_HOME', home);
    vi.stubEnv('HOME', home);
    // os.homedir() reads USERPROFILE on Windows, not HOME.
    vi.stubEnv('USERPROFILE', home);
    vi.stubEnv('GEMINI_API_KEY', 'must-not-be-used');
    vi.resetModules();
    ({ runAgyTurn } = await import('./agyRunLive'));
    ({ agySessionPath } = await import('./agySessionLive'));
    ({ parseTranscriptFile } = await import('../server/api/session/transcriptParsers'));
  });
  afterAll(async () => { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }); });

  function setup(scenario: string, resume: boolean | string = false) {
    const events: RunEvent[] = [];
    const controller = new AbortController();
    const trace = join(home, `trace-${serial++}.jsonl`);
    const ctx: RunCtx = {
      prompt: 'Read note.txt', images: undefined, cwd: home,
      sessionId: typeof resume === 'string' ? resume : resume ? 'agy-test-session' : undefined,
      params: { runId: 'test-input' }, signal: controller.signal,
      emit: (event) => events.push(event), rekey: vi.fn(), currentKey: () => 'test-run', acceptInput: vi.fn(),
    };
    const run = () => runAgyTurn(ctx, {
      binary: process.execPath,
      args: [resolve('packages/feature/agent/src/server/engines/agyAcp/mock-agent.mjs'), scenario, trace],
    });
    const frames = async () => (await readFile(trace, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    return { ctx, events, controller, trace, run, frames };
  }

  it('runs a turn, projects native tools, and persists a Claude-shaped transcript', async () => {
    const test = setup('basic');
    test.ctx.params.model = 'gemini-4-hydrogen';
    test.ctx.params.agyReasoningEffort = 'low';
    await test.run();
    const frames = await test.frames();
    expect(frames.every((frame) => !frame.geminiKey)).toBe(true);
    expect(frames.map((frame) => frame.method)).toEqual([
      'initialize', 'session/new', 'session/set_config_option', 'session/set_config_option', 'session/prompt',
    ]);
    expect(frames[2].params).toEqual({ sessionId: 'agy-test-session', configId: 'model', value: 'gemini-4-hydrogen' });
    expect(frames[3].params).toEqual({ sessionId: 'agy-test-session', configId: 'thought_level', value: 'low' });
    expect(frames[4].params.prompt).toEqual([{ type: 'text', text: 'Read note.txt' }]);
    expect(test.ctx.rekey).toHaveBeenCalledWith('agy-test-session');
    expect(test.events).toContainEqual(expect.objectContaining({ type: 'usage_update', input_tokens: 100, cache_read_input_tokens: 300 }));
    expect(test.events.at(-1)).toMatchObject({ type: 'result', subtype: 'success' });

    const path = agySessionPath(home, 'agy-test-session');
    const parsed = await parseTranscriptFile(path);
    const reply = parsed.messages.at(-1)!;
    expect(reply).toMatchObject({ role: 'assistant' });
    expect(reply.content).toContain('Hello 世界');
    expect(reply.toolCalls?.map((call) => [call.name, call.input])).toEqual([
      ['Read', expect.objectContaining({ file_path: '/work/note.txt' })],
      ['Edit', { file_path: '/work/out.txt', old_string: 'old', new_string: 'new' }],
      ['Bash', expect.objectContaining({ command: 'ls -la', description: 'List files' })],
    ]);
    const lines = (await readFile(path, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    expect(lines.at(-1)).toMatchObject({ type: 'system', subtype: 'context_usage', usedTokens: 15154, contextWindow: 1048576, model: 'gemini-4-hydrogen' });
    expect(() => process.kill(frames[0].pid, 0)).toThrow();
  });

  it('resumes the native session and restores the saved model and level', async () => {
    const test = setup('basic', true);
    await test.run();
    const frames = await test.frames();
    expect(frames[1]).toMatchObject({ method: 'session/resume', params: { sessionId: 'agy-test-session' } });
    expect(frames).toContainEqual(expect.objectContaining({ method: 'session/set_config_option', params: { sessionId: 'agy-test-session', configId: 'model', value: 'gemini-4-hydrogen' } }));
    expect(frames).toContainEqual(expect.objectContaining({ method: 'session/set_config_option', params: { sessionId: 'agy-test-session', configId: 'thought_level', value: 'low' } }));
    expect(frames[0].argv).toEqual([]);
  });

  it('switches Antigravity into plan mode for a plan-mode turn only', async () => {
    const test = setup('basic');
    test.ctx.params.permissionMode = 'plan';
    await test.run();
    const frames = await test.frames();
    expect(frames).toContainEqual(expect.objectContaining({ method: 'session/set_config_option', params: { sessionId: 'agy-test-session', configId: 'mode', value: 'plan' } }));
    expect(frames.findIndex((frame) => frame.params?.configId === 'mode')).toBeLessThan(frames.findIndex((frame) => frame.method === 'session/prompt'));
    const plain = setup('basic', true);
    await plain.run();
    expect((await plain.frames()).some((frame) => frame.params?.configId === 'mode')).toBe(false);
  });

  it('rejects a model the account does not offer before prompting', async () => {
    const test = setup('basic');
    test.ctx.params.model = 'gemini-unknown';
    await expect(test.run()).rejects.toThrow(/does not offer model "gemini-unknown"/);
    expect((await test.frames()).map((frame) => frame.method)).not.toContain('session/prompt');
  });

  it('rejects a thinking level the account does not offer instead of running without it', async () => {
    const test = setup('basic');
    test.ctx.params.agyReasoningEffort = 'ultra';
    await expect(test.run()).rejects.toThrow(/does not offer thinking level "ultra"/);
    expect((await test.frames()).map((frame) => frame.method)).not.toContain('session/prompt');
  });

  it('refuses to resume a session whose interrupted edit cannot be settled', async () => {
    const test = setup('basic', true);
    const journal = agySessionPath(home, 'agy-test-session').replace(/\.jsonl$/, '.edit.json');
    await mkdir(dirname(journal), { recursive: true });
    await writeFile(journal, '{ not json');
    try {
      await expect(test.run()).rejects.toThrow(/Cannot continue this Antigravity session/);
      await expect(readFile(test.trace, 'utf8')).rejects.toThrow(); // agy was never started
    } finally { await rm(journal, { force: true }); }
  });

  it('tells the user to sign in when Antigravity has no credentials', async () => {
    await expect(setup('signin').run()).rejects.toThrow(/Run agy in a terminal and sign in/);
  });

  it('closes open tool calls and fails when the CLI dies mid-turn', async () => {
    const test = setup('crash');
    await expect(test.run()).rejects.toThrow(/Antigravity CLI exited/);
    const results = test.events.flatMap((event) => (event.type === 'user' ? (event as unknown as { message: { content: Array<{ type: string; tool_use_id?: string; is_error?: boolean }> } }).message.content : []))
      .filter((block) => block.type === 'tool_result');
    expect(results).toContainEqual(expect.objectContaining({ tool_use_id: 'cmd-1', is_error: true }));
  });

  it('runs an independent turn in a fresh native conversation but records it in the Cockpit session', async () => {
    const test = setup('basic', 'agy-main-session');
    test.ctx.params.noHistory = true;
    await test.run();
    const frames = await test.frames();
    expect(frames.map((frame) => frame.method)).toContain('session/new');
    expect(frames.map((frame) => frame.method)).not.toContain('session/resume');
    expect(frames.find((frame) => frame.method === 'session/prompt').params.sessionId).toBe('agy-test-session');
    expect(test.ctx.rekey).toHaveBeenCalledWith('agy-main-session');
    expect(test.events.at(-1)).toMatchObject({ type: 'result', subtype: 'success', session_id: 'agy-main-session' });
    const path = agySessionPath(home, 'agy-main-session');
    const lines = (await readFile(path, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    expect(lines.some((line) => line.type === 'assistant')).toBe(true);
    // The branch's own context size says nothing about the session's.
    expect(lines.some((line) => line.subtype === 'context_usage')).toBe(false);
    await expect(access(path.replace(/\.jsonl$/, '.independent.json'))).rejects.toThrow();
  });
});
