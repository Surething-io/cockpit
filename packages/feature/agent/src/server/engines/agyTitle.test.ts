import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

// The ACP mock from agyAcp/ plays Antigravity; no network, no real binary.
describe('suggestAgyTitle', () => {
  let home: string;
  let suggestAgyTitle: typeof import('./agyTitle').suggestAgyTitle;
  let serial = 0;
  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), 'cockpit-agy-title-test-'));
    vi.stubEnv('COCKPIT_HOME', home);
    vi.stubEnv('HOME', home);
    // os.homedir() reads USERPROFILE on Windows, not HOME.
    vi.stubEnv('USERPROFILE', home);
    vi.resetModules();
    ({ suggestAgyTitle } = await import('./agyTitle'));
    const { getSessionFilePath } = await import('@cockpit/shared-utils');
    await mkdir(dirname(getSessionFilePath(home)), { recursive: true });
    await writeFile(getSessionFilePath(home), JSON.stringify({ agyModels: { 'real-session': 'gemini-4-hydrogen' } }));
  });
  afterAll(async () => { vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }); });

  const run = async (scenario: string) => {
    const trace = join(home, `trace-${serial++}.jsonl`);
    const text = await suggestAgyTitle(
      { cwd: home, sessionId: 'real-session', prompt: 'Name it', signal: new AbortController().signal },
      { binary: process.execPath, args: [resolve('packages/feature/agent/src/server/engines/agyAcp/mock-agent.mjs'), scenario, trace] },
    );
    const frames = (await readFile(trace, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    return { text, frames };
  };

  it('answers on a throwaway conversation with the session model, then removes it', async () => {
    const store = join(home, '.gemini', 'antigravity-cli', 'conversations', 'agy-test-session.db');
    await mkdir(join(home, '.gemini', 'antigravity-cli', 'conversations'), { recursive: true });
    await writeFile(store, '');
    const { text, frames } = await run('basic');
    expect(text).toContain('Hello 世界');
    expect(frames.find((f) => f.method === 'session/new').params.cwd).not.toBe(home);
    expect(frames.some((f) => f.method === 'session/resume')).toBe(false);
    expect(frames).toContainEqual(expect.objectContaining({ method: 'session/set_config_option', params: { sessionId: 'agy-test-session', configId: 'model', value: 'gemini-4-hydrogen' } }));
    expect(frames).toContainEqual(expect.objectContaining({ method: 'session/set_config_option', params: { sessionId: 'agy-test-session', configId: 'thought_level', value: 'low' } }));
    expect(frames.find((f) => f.method === 'session/prompt').params.prompt[0].text).toBe('Name it');
    expect(() => process.kill(frames[0].pid, 0)).toThrow();
    await expect(access(store)).rejects.toThrow();
  });

  it('reports the CLI dying mid-prompt', async () => {
    await expect(run('crash')).rejects.toThrow(/Antigravity CLI exited/);
  });
});
