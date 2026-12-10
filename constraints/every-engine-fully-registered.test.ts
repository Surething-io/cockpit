/**
 * Constraint: EveryEngineFullyRegistered (invariant — registry completeness).
 *
 * An engine is added by registering it, not by editing every screen. The tables the
 * compiler checks (ENGINE_LABELS, API_KEY_ENGINE_UI, the provider map) cover what code
 * reads; this covers what it reaches by NAME at runtime, which no type can see: the icon
 * file `/agent-icons/<engine>.svg`, the Next route shims `/api/chat/<engine>`,
 * `/api/<engine>/{credentials,models}` and the allowance route its UI entry declares
 * (balance or usage), and the session.json model maps.
 *
 * Why: adding Ark, the icon file and several runtime string checks were missed and only
 * surfaced as a broken image and silently wrong branches.
 */
import { existsSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { ENGINE_IDS } from '../packages/feature/agent/src/client/engineAccents';
import { API_KEY_ENGINE_UI } from '../packages/feature/agent/src/client/apiKeyEngines';
import { API_KEY_ENGINES, engineModelMapKey, readEngineModels, writeEngineModels, type EngineModelMaps } from '../packages/shared/utils/src/piEngines';

const root = join(__dirname, '..');

describe('every engine is fully registered', () => {
  it.each(ENGINE_IDS)('%s has its icon', (engine) => {
    expect(existsSync(join(root, 'public/agent-icons', `${engine}.svg`))).toBe(true);
  });

  it.each(API_KEY_ENGINES)('%s has its chat, credentials, models and allowance routes and a UI entry', (engine) => {
    // The allowance readout fetches /api/<engine>/balance or /api/<engine>/usage by name.
    const allowance = { balance: [`${engine}/balance`], quota: [`${engine}/usage`], none: [] }[API_KEY_ENGINE_UI[engine].allowance];
    for (const route of [`chat/${engine}`, `${engine}/credentials`, `${engine}/models`, ...allowance]) {
      expect(existsSync(join(root, 'src/app/api', route, 'route.ts')), route).toBe(true);
    }
    expect(API_KEY_ENGINE_UI[engine].defaultModel).toBeTruthy();
    expect(API_KEY_ENGINE_UI[engine].apiKeysUrl).toMatch(/^https:\/\//);
    // With no allowance API, the plan page is the user's only view of what is left.
    if (API_KEY_ENGINE_UI[engine].allowance === 'none') expect(API_KEY_ENGINE_UI[engine].consoleUrl).toMatch(/^https:\/\//);
  });

  it('keeps the session.json map names existing files already use', () => {
    // Written before the registry existed: must still read, and must be written the same way.
    const legacy: EngineModelMaps = { glmModels: { s1: 'glm-5.3' }, deepseekModels: { s1: 'deepseek-v4-pro', s2: 'x' } };
    expect(readEngineModels(legacy, 's1')).toEqual({ glm: 'glm-5.3', deepseek: 'deepseek-v4-pro' });
    expect(readEngineModels(legacy, 'missing')).toEqual({});
    const out: EngineModelMaps = {};
    writeEngineModels(out, 's1', { glm: 'glm-5.3', ark: 'deepseek-v4-pro', kimi: '' });
    expect(out).toEqual({ glmModels: { s1: 'glm-5.3' }, arkModels: { s1: 'deepseek-v4-pro' } });
    expect(API_KEY_ENGINES.map(engineModelMapKey)).toEqual(['deepseekModels', 'kimiModels', 'glmModels', 'arkModels', 'bailianModels']);
  });
});
