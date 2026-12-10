import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Cause, Effect } from 'effect';
import { beforeAll, afterAll, expect, it, vi } from 'vitest';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import { PI_MODEL_CAPABILITIES } from '../server/engines/shared/piModelCapabilities';
import type { PiAgentConfig } from './piAgentLive';
let home: string, baseUrl: string, server: Server, runtime: ModelRuntime;
let resolvePiModel: typeof import('./piModelLive').resolvePiModel;
let readOllamaCatalogTraits: typeof import('./ollamaMetadata').readOllamaCatalogTraits;
const oldHome = process.env.COCKPIT_HOME;
const calls: string[] = [];
const loads: unknown[] = [];
let loadedQwenContext: number | undefined;
let recordedProbe: { revision: string; window?: number; configuredWindow?: number; psFailed?: boolean; loadFailed?: boolean } | undefined;
let onHangingLoad: ((response: import('node:http').ServerResponse) => void) | undefined;
beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), 'pi-model-contracts-')); process.env.COCKPIT_HOME = home;
  await mkdir(join(home, 'pi'));
  ({ resolvePiModel } = await import('./piModelLive'));
  ({ readOllamaCatalogTraits } = await import('./ollamaMetadata'));
  runtime = await ModelRuntime.create({ authPath: join(home, 'pi', 'auth.json'), modelsPath: null, refreshOnCreate: false });
  server = createServer(async (req, res) => {
    calls.push(req.url!);
    const url = req.url?.replace(/^\/another-ollama(?=\/)/, '');
    if (url === '/api/tags') {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ models: ['qwen', 'modern', 'legacy-cold'].map((name) => ({ name, size: 0, modified_at: '' })) }));
      return;
    }
    if (req.headers.authorization !== 'Bearer local-only') { res.writeHead(401); res.end(); return; }
    res.setHeader('content-type', 'application/json');
    if (url === '/v1/models') {
      res.end(JSON.stringify({ data: Object.keys(PI_MODEL_CAPABILITIES.kimi!).map((id) => ({ id, context_length: id === 'k3' ? 262144 : 1048576 })) })); return;
    }
    if (url === '/api/show') {
      const chunks: Buffer[] = []; for await (const c of req) chunks.push(c);
      const { model } = JSON.parse(Buffer.concat(chunks).toString());
      res.end(JSON.stringify({ capabilities: model === 'embedding' ? ['embedding'] : ['completion', 'tools', 'vision'],
        model_info: { 'general.architecture': 'test', 'test.context_length': model === 'legacy-cold' ? 32768 : 262144 },
        ...(['modern', 'legacy-clamped', 'legacy-cold'].includes(model) && { parameters: 'num_ctx 65536' }),
        ...(model === 'modern' && { serving_context_length: 32768 }),
        ...(model === 'recorded-model' && {
          modified_at: recordedProbe?.revision,
          ...(recordedProbe?.configuredWindow && { parameters: `num_ctx ${recordedProbe.configuredWindow}` }),
        }),
        ...(['qwen', 'legacy-unavailable'].includes(model) && { thinking: { values: [false, 'low', 'medium', 'xhigh'], default: 'medium' } }),
      })); return;
    }
    if (url === '/api/ps') {
      if (recordedProbe?.psFailed) { res.writeHead(503); res.end('{}'); return; }
      res.end(JSON.stringify({ models: [{ name: 'local-model', context_length: 8192 },
        { name: 'modern', context_length: 131072 }, { name: 'legacy-clamped', context_length: 32768 },
        { name: 'legacy-unavailable', context_length: 262144 }, { name: 'slow-model', context_length: 32768 },
        ...(loadedQwenContext ? [{ name: 'qwen:latest', context_length: loadedQwenContext }] : []),
        ...(recordedProbe?.window ? [{ name: 'recorded-model:latest', context_length: recordedProbe.window }] : []),
      ] })); return;
    }
    if (url === '/api/generate') {
      const chunks: Buffer[] = []; for await (const c of req) chunks.push(c);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      loads.push(body);
      if (body.model === 'recorded-model' && recordedProbe?.loadFailed) {
        res.writeHead(503); res.end('{}'); return;
      }
      if (body.model === 'hanging-model') { onHangingLoad?.(res); return; }
      if (body.model === 'legacy-unavailable') {
        res.writeHead(503); res.end(JSON.stringify({ error: 'backend could not allocate memory' })); return;
      }
      if (['qwen', 'local-model', 'legacy-clamped', 'legacy-cold', 'legacy-missing-runner', 'slow-model', 'small-model', 'recorded-model'].includes(body.model)) {
        if (body.model === 'qwen') loadedQwenContext = 196608;
        res.end(JSON.stringify({ done_reason: 'load' })); return;
      }
    }
    res.writeHead(404); res.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address(); if (!addr || typeof addr === 'string') throw new Error('Missing test port');
  baseUrl = `http://127.0.0.1:${addr.port}/v1`;
});
afterAll(async () => {
  server?.closeAllConnections(); await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(home, { recursive: true, force: true });
  if (oldHome === undefined) delete process.env.COCKPIT_HOME; else process.env.COCKPIT_HOME = oldHome;
});
const resolveModel = (engine: PiAgentConfig['engine'], id: string, extra: Partial<PiAgentConfig> = {}) =>
  Effect.runPromise(resolvePiModel(runtime, { engine, baseUrl, apiKey: 'local-only', ...extra }, id).pipe(Effect.mapError((e) => e.cause)));

it('uses audited DeepSeek aliases without changing the wire ID, and separates limits from request budget', async () => {
  const model = await resolveModel('deepseek', 'deepseek-v4-flash');
  expect(model.definition).toMatchObject({ id: 'deepseek-v4-flash', contextWindow: 1000000, maxTokens: 32768, input: ['text', 'image'] });
  expect(model.capabilities.maxOutputTokens).toBe(384000);
  expect(model.definition.compat).toMatchObject({ maxTokensField: 'max_tokens', requiresReasoningContentOnAssistantMessages: true });
});
it('resolves every audited cloud model, including required thinking and service entitlements', async () => {
  for (const engine of ['deepseek', 'kimi', 'glm', 'ark', 'bailian'] as const) {
    for (const id of Object.keys(PI_MODEL_CAPABILITIES[engine]!)) {
      const model = await resolveModel(engine, id);
      expect(model.definition.contextWindow).toBeGreaterThan(32768);
      expect(model.definition.maxTokens).toBeLessThanOrEqual(model.definition.contextWindow! - 4096);
      expect(model.capabilities.source).toMatch(/^https:/);
    }
  }
  expect((await resolveModel('kimi', 'k3')).definition.contextWindow).toBe(262144);
  expect((await resolveModel('kimi', 'k3-256k')).definition.contextWindow).toBe(262144);
  expect((await resolveModel('kimi', 'k3.1-pro')).definition.contextWindow).toBe(1048576);
  expect((await resolveModel('glm', 'glm-5.3')).capabilities).toMatchObject({ thinking: 'required', defaultThinking: 'high' });
  expect((await resolveModel('kimi', 'k3.1-pro')).definition).not.toHaveProperty('samplingParams');
});
it('resolves Ark Coding Plan models from its own table, with no native catalog behind them', async () => {
  // Same id as the DeepSeek engine's model, but Ark's contract applies, read decimally.
  const pro = await resolveModel('ark', 'deepseek-v4-pro');
  expect(pro.definition).toMatchObject({ id: 'deepseek-v4-pro', contextWindow: 1024000, input: ['text'] });
  expect(pro.definition.compat).toMatchObject({ thinkingFormat: 'zai', supportsReasoningEffort: true, requiresReasoningContentOnAssistantMessages: true });
  // From the live probe: GLM 5.3 refuses thinking off on Ark; the others take low/high/max or off.
  expect((await resolveModel('ark', 'glm-5.3')).capabilities).toMatchObject({ thinking: 'required' });
  expect((await resolveModel('ark', 'glm-5.4')).capabilities.thinking).toBe('optional');
  expect(pro.capabilities.thinkingLevelMap).toMatchObject({ low: 'low', high: 'high', max: 'max' });
  expect(pro.capabilities.thinkingLevelMap).not.toHaveProperty('off');
  expect((await resolveModel('ark', 'glm-latest')).definition).toMatchObject({ id: 'glm-latest', contextWindow: 1024000 });
  expect((await resolveModel('ark', 'doubao-seed-2.0-mini')).definition.contextWindow).toBe(256000);
  await expect(resolveModel('ark', 'ark-code-latest')).rejects.toThrow('Model capabilities unavailable');
});
it('resolves Bailian Token Plan models with the qwen thinking switch and their effort levels', async () => {
  const max = await resolveModel('bailian', 'qwen4-max');
  expect(max.definition).toMatchObject({ id: 'qwen4-max', contextWindow: 1000000, input: ['text', 'image'] });
  expect(max.definition.compat).toMatchObject({ thinkingFormat: 'qwen', supportsReasoningEffort: true });
  expect(max.capabilities).toMatchObject({ thinking: 'optional', defaultThinking: 'high' });
  expect(max.definition).not.toHaveProperty('samplingParams');
  // From the live probe: thinking can be switched off except on GLM 5.3/5.4, and qwen3.7
  // takes effort levels the catalog does not list (but refuses max).
  expect((await resolveModel('bailian', 'qwen3.8-max')).capabilities).toMatchObject({ thinking: 'optional', defaultThinking: 'medium' });
  expect((await resolveModel('bailian', 'glm-5.4')).capabilities).toMatchObject({ thinking: 'required' });
  const plus = (await resolveModel('bailian', 'qwen3.7-plus')).capabilities.thinkingLevelMap;
  expect(plus).toMatchObject({ low: 'low', xhigh: 'xhigh', max: null });
  await expect(resolveModel('bailian', 'auto')).rejects.toThrow('Model capabilities unavailable');
});
it('rejects unknown IDs instead of guessing from the name or using 32K/4K defaults', async () => {
  const count = calls.length;
  await expect(resolveModel('deepseek', 'deepseek-v99-flash')).rejects.toThrow('Model capabilities unavailable');
  expect(calls.length).toBe(count);
});
it('uses effective Ollama runtime context rather than theoretical context, and rejects embedding-only/unknown runtime models', async () => {
  expect((await resolveModel('ollama', 'local-model')).definition).toMatchObject({ contextWindow: 8192, maxTokens: 4096, input: ['text', 'image'] });
  await expect(resolveModel('ollama', 'embedding')).rejects.toThrow();
  await expect(resolveModel('ollama', 'not-loaded')).rejects.toThrow();
});
it('uses the deployment default and advertised thinking levels over a stale Ollama model definition', async () => {
  loadedQwenContext = 32768;
  const result = await resolveModel('ollama', 'qwen', { modelDefinitions: {
    qwen: { id: 'qwen', contextWindow: 32768, maxTokens: 8192, reasoning: true, input: ['text'] },
  } });
  expect(result.definition).toMatchObject({ contextWindow: 196608, maxTokens: 8192 });
  expect(result.capabilities).toMatchObject({ contextSource: 'probe', defaultThinking: 'medium' });
  expect(result.capabilities.thinkingLevelMap).toMatchObject({ medium: 'medium', xhigh: 'xhigh' });
});
it('leaves Ollama sampling to the deployed Modelfile unless the model definition overrides it', async () => {
  // Greedy decoding sends thinking models into endless repetition; the Modelfile carries the author's sampling.
  expect((await resolveModel('ollama', 'local-model')).definition).not.toHaveProperty('samplingParams');
  const explicit = await resolveModel('ollama', 'qwen', { modelDefinitions: {
    qwen: { id: 'qwen', contextWindow: 32768, maxTokens: 8192, reasoning: true, input: ['text'], samplingParams: { temperature: 0.6 } },
  } });
  expect(explicit.definition.samplingParams).toEqual({ temperature: 0.6 });
  expect((await resolveModel('deepseek', 'deepseek-flash')).definition.samplingParams).toEqual({ temperature: 0 });
});
it('takes sampling from each model contract, not from the engine', async () => {
  expect((await resolveModel('glm', 'glm-5.3')).definition.samplingParams).toEqual({ temperature: 0 });
  // Kimi accepts only its own sampling, wherever it is reached: no field, and no overrides.
  expect((await resolveModel('kimi', 'k3')).definition).not.toHaveProperty('samplingParams');
  await expect(resolveModel('kimi', 'k3', { modelDefinitions: {
    k3: { id: 'k3', contextWindow: 262144, maxTokens: 8192, reasoning: true, input: ['text'], samplingParams: { temperature: 0.5 } },
  } })).rejects.toThrow('fixed sampling contract');
  // A gateway serving several vendors sends none for any of them.
  for (const id of ['deepseek-v4-pro', 'kimi-k3.1-pro', 'glm-5.3']) {
    expect((await resolveModel('ark', id)).definition).not.toHaveProperty('samplingParams');
  }
});
it('uses the served context before a larger configured limit or a runner loaded with another override', async () => {
  const count = calls.length;
  const result = await resolveModel('ollama', 'modern', { modelDefinitions: {
    modern: { id: 'modern', contextWindow: 131072, maxTokens: 32768, reasoning: false, input: ['text'] },
  } });
  expect(result.definition).toMatchObject({ contextWindow: 32768, maxTokens: 28672 });
  expect(result.capabilities.contextSource).toBe('serving');
  expect(calls.slice(count)).toEqual(['/api/show']);
});

it('uses an observation after a successful load and falls back to a configured budget when the runner is missing', async () => {
  expect((await resolveModel('ollama', 'legacy-clamped')).definition.contextWindow).toBe(32768);
  const cold = await resolveModel('ollama', 'legacy-cold');
  expect(cold.definition.contextWindow).toBe(32768);
  expect(cold.capabilities.contextSource).toBe('configured');
});

it('reads thinking without consulting someone else’s runner and only loads the model for a run', async () => {
  loadedQwenContext = 131072;
  const config = { engine: 'ollama', baseUrl, apiKey: 'local-only' } as const;
  const count = calls.length;
  const cold = await Effect.runPromise(resolvePiModel(runtime, config, 'qwen', 'read'));
  expect(cold).toEqual({ thinkingOptions: expect.objectContaining({ defaultLevel: 'medium', levels: ['off', 'low', 'medium', 'xhigh'] }) });
  expect(calls.slice(count)).toEqual(['/api/show']);
  const run = await Effect.runPromise(resolvePiModel(runtime, config, 'qwen'));
  expect(run).toMatchObject({ definition: { contextWindow: 196608 }, capabilities: { contextSource: 'probe' } });
  expect(calls.slice(count + 1)).toEqual(['/api/show', '/api/generate', '/api/ps']);
  expect(loads.at(-1)).toEqual({ model: 'qwen', stream: false });
});

it('keeps thinking available before loading and reports a load failure without reading a stale runner', async () => {
  const config = { engine: 'ollama', baseUrl, apiKey: 'local-only' } as const;
  const read = await Effect.runPromise(resolvePiModel(runtime, config, 'legacy-unavailable', 'read'));
  expect(read).toMatchObject({ thinkingOptions: { defaultLevel: 'medium', contextWindow: undefined } });
  const count = calls.length;
  await expect(resolveModel('ollama', 'legacy-unavailable')).rejects.toThrow('Ollama could not load legacy-unavailable: HTTP 503: backend could not allocate memory');
  expect(calls.slice(count)).toEqual(['/api/show', '/api/generate']);
  await expect(resolveModel('ollama', 'legacy-missing-runner')).rejects.toThrow('effective num_ctx is unknown');
});

it('records a valid /api/ps observation and uses it to tighten the current declared context', async () => {
  const name = 'recorded-model';
  recordedProbe = { revision: 'model-1' };
  try {
    await expect(resolveModel('ollama', name)).rejects.toThrow('effective num_ctx is unknown');
    recordedProbe.window = 32768;
    expect((await resolveModel('ollama', name)).capabilities).toMatchObject({ contextWindow: 32768, contextSource: 'probe' });
    const stored = await readFile(join(home, 'ollama', 'context-windows.json'), 'utf8');
    expect(Object.values(JSON.parse(stored))).toContainEqual({ revision: 'model-1', contextWindow: 32768 });
    expect(stored).not.toContain('local-only');

    recordedProbe.configuredWindow = 131072;
    recordedProbe.psFailed = true;
    expect((await resolveModel('ollama', name)).capabilities).toMatchObject({ contextWindow: 32768, contextSource: 'recorded' });
    recordedProbe.psFailed = false;
    recordedProbe.window = 65536;
    expect((await resolveModel('ollama', name)).capabilities).toMatchObject({ contextWindow: 65536, contextSource: 'probe' });
    recordedProbe.window = undefined;
    expect((await resolveModel('ollama', name)).capabilities).toMatchObject({ contextWindow: 65536, contextSource: 'recorded' });

    const count = calls.length;
    recordedProbe.loadFailed = true;
    await expect(resolveModel('ollama', name)).rejects.toThrow('Ollama could not load recorded-model: HTTP 503');
    expect(calls.slice(count)).toEqual(['/api/show', '/api/generate']);
  } finally {
    recordedProbe = undefined;
  }
});

it('does not use a past probe as the deployment window when the same model is now served with a smaller window', async () => {
  const name = 'recorded-model';
  recordedProbe = { revision: 'unchanged-model', window: 131072 };
  try {
    expect((await resolveModel('ollama', name)).capabilities).toMatchObject({ contextWindow: 131072, contextSource: 'probe' });
    recordedProbe.window = 8192;
    recordedProbe.psFailed = true;
    // With automatic context the new window can be invisible to both read APIs.
    await expect(resolveModel('ollama', name)).rejects.toThrow('effective num_ctx is unknown');
    recordedProbe.configuredWindow = 8192;
    expect((await resolveModel('ollama', name)).capabilities).toMatchObject({ contextWindow: 8192, contextSource: 'configured' });
  } finally {
    recordedProbe = undefined;
  }
});

it('does not reuse a recorded window for another endpoint or a replaced model tag', async () => {
  const name = 'recorded-model';
  recordedProbe = { revision: 'model-before-update', window: 32768, configuredWindow: 65536 };
  try {
    await resolveModel('ollama', name);
    recordedProbe.window = undefined;
    const otherUrl = baseUrl.replace(/\/v1$/, '/another-ollama/v1');
    expect((await resolveModel('ollama', name, { baseUrl: otherUrl })).capabilities).toMatchObject({ contextWindow: 65536, contextSource: 'configured' });
    recordedProbe.revision = 'model-after-update';
    expect((await resolveModel('ollama', name)).capabilities).toMatchObject({ contextWindow: 65536, contextSource: 'configured' });
  } finally {
    recordedProbe = undefined;
  }
});

it('allows a model load that would exceed the former 30-second cutoff', async () => {
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => ms === 30000
    ? AbortSignal.abort(new DOMException('Simulated deadline exceeded', 'TimeoutError')) : timeout(ms));
  try {
    expect(await resolveModel('ollama', 'slow-model')).toMatchObject({ capabilities: { contextSource: 'probe', contextWindow: 32768 } });
    expect(spy.mock.calls.some(([ms]) => ms > 31000)).toBe(true);
  } finally {
    spy.mockRestore();
  }
});

it.each(['timeout', 'cancel'] as const)('aborts an in-flight Ollama load on %s', async (reason) => {
  const user = new AbortController();
  const load = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => ms > 31000 ? load.signal : timeout(ms));
  try {
    const started = new Promise<import('node:http').ServerResponse>((resolve) => { onHangingLoad = resolve; });
    const config = { engine: 'ollama', baseUrl, apiKey: 'local-only' } as const;
    const count = calls.length;
    const pending = Effect.runPromiseExit(resolvePiModel(runtime, config, 'hanging-model'), { signal: user.signal });
    const response = await started;
    const closed = new Promise<void>((resolve) => response.once('close', resolve));
    if (reason === 'cancel') user.abort();
    else load.abort(new DOMException('Simulated deadline exceeded', 'TimeoutError'));
    const exit = await pending;
    await closed;
    expect(exit._tag).toBe('Failure');
    if (exit._tag === 'Failure') {
      if (reason === 'timeout') expect(Cause.failureOption(exit.cause)).toMatchObject({
        _tag: 'Some', value: { cause: { message: expect.stringContaining('Ollama timed out loading hanging-model') } },
      });
      else expect(Cause.isInterruptedOnly(exit.cause)).toBe(true);
    }
    expect(calls.slice(count)).toEqual(['/api/show', '/api/generate']);
  } finally {
    spy.mockRestore();
    onHangingLoad = undefined;
  }
});

it('shows only serving and configured windows in the catalog without loading any runner', async () => {
  vi.stubEnv('OLLAMA_BASE_URL', baseUrl.replace(/\/v1$/, ''));
  vi.stubEnv('OLLAMA_API_KEY', 'local-only');
  try {
    const count = calls.length;
    const catalog = await Effect.runPromise(readOllamaCatalogTraits(['qwen', 'modern', 'legacy-cold']));
    expect(catalog).toEqual([
      { thinkingLevels: ['Off', 'low', 'medium', 'xhigh'] },
      { contextWindow: 32768, contextSource: 'serving', thinkingLevels: ['Off'] },
      { contextWindow: 32768, contextSource: 'configured', thinkingLevels: ['Off'] },
    ]);
    expect(calls.slice(count)).toEqual(['/api/show', '/api/show', '/api/show']);
  } finally {
    vi.unstubAllEnvs();
  }
});

it('serves model selection without metadata and enriches only a requested batch', async () => {
  const { GET, POST } = await import('../server/api/ollama/models');
  vi.stubEnv('OLLAMA_BASE_URL', baseUrl.replace(/\/v1$/, ''));
  vi.stubEnv('OLLAMA_API_KEY', 'local-only');
  try {
    const endpoint = 'http://local/api/ollama/models';
    const count = calls.length;
    const listing = await GET(new Request(endpoint));
    expect(listing.status).toBe(200);
    const { models } = await listing.json();
    expect(models.map((model: { name: string }) => model.name)).toEqual(['qwen', 'modern', 'legacy-cold']);
    expect(calls.slice(count)).toEqual(['/api/tags']);
    const enrich = (models: string[]) => POST(new Request(endpoint, { method: 'POST', body: JSON.stringify({ models }) }));
    expect((await enrich(['a', 'b', 'c', 'd', 'e'])).status).toBe(400);
    const metadata = await enrich(['legacy-cold']);
    expect(await metadata.json()).toEqual({ models: [{ name: 'legacy-cold', contextWindow: 32768, contextSource: 'configured', thinkingLevels: ['Off'] }] });
    expect(calls.slice(count + 1)).toEqual(['/api/show']);
  } finally {
    vi.unstubAllEnvs();
  }
});
it('accepts complete native overrides, validates limits, and honors explicit output budgets', async () => {
  const model = { id: 'private-model', contextWindow: 262144, maxTokens: 65536, input: ['text'] as ['text'], reasoning: false };
  await writeFile(join(home, 'pi', 'models.json'), JSON.stringify({ providers: { deepseek: { api: 'openai-completions', models: [model] } } }));
  const resolved = await resolveModel('deepseek', 'private-model', { outputBudget: 8192 });
  expect(resolved.definition).toMatchObject({ contextWindow: 262144, maxTokens: 8192 });
  expect(resolved.capabilities.maxOutputTokens).toBe(65536);
  await expect(resolveModel('deepseek', 'private-model', { outputBudget: 0 })).rejects.toThrow();
  await expect(resolveModel('glm', 'glm-5.3', { modelDefinitions: { 'glm-5.3': { ...model, id: 'glm-5.3', reasoning: false } } })).rejects.toThrow('requires thinking');
  await expect(resolveModel('deepseek', 'bad', { modelDefinitions: { bad: { ...model, maxTokens: -1 } } })).rejects.toThrow();
});

it('rejects top-layer native modelOverrides that could override the managed CLI definition', async () => {
  await writeFile(join(home, 'pi', 'models.json'), JSON.stringify({ providers: { deepseek: { modelOverrides: { 'deepseek-flash': { contextWindow: 32768 } } } } }));
  await expect(resolveModel('deepseek', 'deepseek-flash')).rejects.toThrow('modelOverrides');
});

it('preserves provider and model request headers and rejects unsupported configuration instead of dropping it', async () => {
  const model = { id: 'header-model', contextWindow: 262144, maxTokens: 65536, input: ['text'], reasoning: false,
    headers: { 'X-Tenant': 'model-tenant' }, compat: { chatTemplateKwargs: { shared: 'model', model_flag: true } }, samplingParams: { top_p: 0.8 }, promptCache: { short: 42 } };
  const write = async (provider: object) => writeFile(join(home, 'pi', 'models.json'), JSON.stringify({ providers: { deepseek: provider } }));
  await write({ api: 'openai-completions', models: [model], compat: { chatTemplateKwargs: { shared: 'provider', provider_flag: true } }, headers: { 'X-Tenant': 'provider-tenant', 'X-Route': 'private' } });
  const result = await resolveModel('deepseek', model.id);
  expect(result.providerHeaders).toEqual({ 'X-Tenant': 'provider-tenant', 'X-Route': 'private' });
  expect(result.definition.headers).toEqual({ 'X-Tenant': 'model-tenant' });
  expect(result.definition.samplingParams).toMatchObject({ top_p: 0.8 });
  expect(result.definition.promptCache).toEqual({ short: 42 });
  expect(result.definition.compat).toMatchObject({ chatTemplateKwargs: { shared: 'model', model_flag: true, provider_flag: true } });
  await write({ models: [{ ...model, headers: { 'X-Tenant': '$TENANT' } }] });
  await expect(resolveModel('deepseek', model.id)).rejects.toThrow('must be literal');
  await write({ models: [model], oauth: 'provider-specific' });
  await expect(resolveModel('deepseek', model.id)).rejects.toThrow('unsupported provider field oauth');
  await write({ models: [{ ...model, unsupportedField: true }] });
  await expect(resolveModel('deepseek', model.id)).rejects.toThrow('unsupported model field');
});

it.each([1024, 4095, 4096, 4097, 8192])('accepts a complete small-window model with an explicit budget: %s', async (contextWindow) => {
  const id = 'small-model';
  const result = await resolveModel('ollama', id, { outputBudget: 512,
    modelDefinitions: { [id]: { id, contextWindow, maxTokens: 1024, reasoning: false, input: ['text'] } } });
  expect(result.definition.maxTokens).toBe(512);
  expect(result.definition.contextWindow).toBe(contextWindow);
});
it('preserves namespaced bare model IDs and strips only known provider prefixes', async () => {
  const { piChildSelection } = await import('./piModelLive');
  const config: PiAgentConfig = { engine: 'ollama', baseUrl, apiKey: 'local-only' };
  for (const [requested, model] of [['namespace/model', 'namespace/model'], ['ollama/namespace/model', 'namespace/model'], ['model', 'model']] as const) {
    expect(await Effect.runPromise(piChildSelection(config, 'parent', requested))).toEqual({ config, model });
  }
  await expect(Effect.runPromise(piChildSelection(config, 'parent', 'ollama/'))).rejects.toThrow();
});

it.each([0, -1, NaN, Infinity, 1.5])('rejects invalid explicit output budgets before making a request: %s', async (outputBudget) => {
  await expect(resolveModel('ollama', 'valid-model', { outputBudget, modelDefinitions: {
    'valid-model': { id: 'valid-model', contextWindow: 4096, maxTokens: 1024, reasoning: false, input: ['text'] },
  } })).rejects.toThrow('positive safe integer');
});

it.each(['max_tokens', 'max_completion_tokens', 'max_output_tokens', 'messages', 'model', 'unknown_parameter'])('rejects non-sampling ownership in samplingParams: %s', async (field) => {
  await expect(resolveModel('ollama', 'sampling-model', { modelDefinitions: {
    'sampling-model': { id: 'sampling-model', contextWindow: 4096, maxTokens: 1024, reasoning: false, input: ['text'], samplingParams: { [field]: 99999 } },
  }, outputBudget: 512 })).rejects.toThrow('unsupported sampling field');
});

it.each([null, 42, [], { top_p: '0.8' }, { temperature: NaN }, { seed: Infinity }])('rejects malformed or nonfinite sampling configuration: %j', async (samplingParams) => {
  const path = join(home, 'pi', 'models.json');
  const original = await (await import('node:fs/promises')).readFile(path, 'utf8');
  try {
    await writeFile(path, JSON.stringify({ providers: { ollama: { models: [{ id: 'invalid-sampling', contextWindow: 4096, maxTokens: 1024, input: ['text'], reasoning: false, samplingParams }] } } }));
    await expect(resolveModel('ollama', 'invalid-sampling')).rejects.toThrow(/sampling/);
  } finally { await writeFile(path, original); }
});
