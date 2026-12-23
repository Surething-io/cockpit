/** `cockpit model list` and `cockpit usage` against the real handlers. */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';

const root = vi.hoisted(() => {
  const dir = `${process.env.TMPDIR ?? '/tmp'}/cockpit-models-test-${process.pid}`;
  process.env.COCKPIT_HOME = `${dir}/cockpit`;
  process.env.HOME = dir;
  process.env.USERPROFILE = dir;
  return dir;
});
vi.mock('@cockpit/feature-agent/server/engines/agyAcp/models', async () => {
  const { Effect } = await import('effect');
  return { listAgyModels: () => Effect.succeed({ models: [{ id: 'agy-one', label: 'Agy One', reasoning: [] }], defaultModel: 'agy-one' }) };
});
vi.mock('@cockpit/feature-agent/server/engines/ollamaCatalog', async (original) => ({
  ...await original<Record<string, unknown>>(),
  listOllamaModels: async () => ({ ok: false, baseUrl: 'http://x', reason: 'Cannot reach the Ollama server.' }),
}));

import { CLAUDE_PROJECTS_DIR } from '@cockpit/shared-utils';
import { cleanupAll, runCli, serveRoutes } from '../../../../constraints/cliHarness';
import { GET } from './route';
import { GET as stats } from '../claude-stats/route';

afterAll(() => { cleanupAll(); rmSync(root, { recursive: true, force: true }); });
const run = async (...argv: string[]) => runCli(argv, { port: await serveRoutes({ 'GET /api/models': GET, 'GET /api/claude-stats': stats }) });

describe('cockpit model list', () => {
  it('lists every engine, and says why one could not answer without losing the others', async () => {
    const r = await run('model', 'list', '--json');
    expect(r.code, r.stderr).toBe(0);
    const doc = JSON.parse(r.stdout);
    const engines = new Set(doc.models.map((m: { engine: string }) => m.engine));
    expect([...engines].sort()).toEqual(['agy', 'ark', 'bailian', 'claude', 'codex', 'grok']);
    expect(doc.unavailable.map((u: { engine: string }) => u.engine).sort()).toEqual(['deepseek', 'glm', 'kimi', 'ollama']);
    expect(doc.unavailable.find((u: { engine: string }) => u.engine === 'kimi').reason).toContain('API key is not configured');
  });

  it('--engine narrows; none to list is exit 1 with the reason; an unknown engine is exit 2', async () => {
    const claude = await run('model', 'list', '--engine', 'claude');
    expect(claude.code).toBe(0);
    expect(claude.stdout.trim().split('\n').every((l) => l.startsWith('claude '))).toBe(true);
    const ollama = await run('model', 'list', '--engine', 'ollama');
    expect(ollama).toMatchObject({ code: 1, stdout: '' });
    expect(ollama.stderr).toContain('ollama: not listed — Cannot reach');
    expect((await run('model', 'list', '--engine', 'nope')).code).toBe(2);
  });
});

describe('cockpit usage', () => {
  it('totals per model, and the newest days first', async () => {
    const dir = join(CLAUDE_PROJECTS_DIR, 'p');
    mkdirSync(dir, { recursive: true });
    const line = (day: string, tokens: number) => JSON.stringify({
      type: 'assistant', uuid: `a${day}`, sessionId: 's1', timestamp: `2026-12-${day}T10:00:00.000Z`,
      message: { id: `m${day}`, role: 'assistant', model: 'claude-x', content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: tokens, output_tokens: 1000 } },
    });
    writeFileSync(join(dir, 's1.jsonl'), `${line('01', 10)}\n${line('02', 20)}\n${line('03', 30)}\n`);
    const doc = JSON.parse((await run('usage', '--days', '2', '--json')).stdout);
    expect(doc).toMatchObject({ totalDays: 3, models: [{ model: 'claude-x', input: 60, output: 3000 }] });
    expect(doc.days.map((d: { date: string; tokens: number }) => [d.date, d.tokens])).toEqual([['2026-12-03', 1030], ['2026-12-02', 1020]]);
    const text = await run('usage');
    expect(text.code).toBe(0);
    expect(text.stdout).toContain('3,000');
    expect(text.stdout).toContain('Last 3 of 3 active days');
    expect((await run('usage', '--days', '0')).code).toBe(2);
  });
});
