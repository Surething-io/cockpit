/**
 * GET /api/models?engine= — the models each engine offers here (`cockpit model list`), from
 * the same sources as the chat pickers. One engine that cannot list (no API key, Ollama not
 * running) reports why in its own row and does not cost the others theirs.
 */
import { Effect } from 'effect';
import { ValidationError, type AgentError } from '@cockpit/effect-core';
import { handler, ok } from '@cockpit/effect-runtime/server';
import type { DelegationEngine } from '@cockpit/effect-services';
import { DELEGATION_ENGINES } from '../../effect/delegationLive';
import { CLAUDE_MODELS, CODEX_MODELS } from '../../shared/agentModels';
import { GROK_MODEL_CATALOG } from '../../shared/grokModels';
import { listAgyModels } from '../engines/agyAcp/models';
import { listOllamaModels } from '../engines/ollamaCatalog';
import { API_KEY_MODELS, type EngineModelInfo } from './engineModels';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const named = (models: ReadonlyArray<{ id: string; label: string }>): EngineModelInfo[] =>
  models.map(({ id, label }) => ({ id, label }));

const MODELS: Record<DelegationEngine, Effect.Effect<EngineModelInfo[], AgentError | string>> = {
  claude: Effect.succeed(named(CLAUDE_MODELS)),
  codex: Effect.succeed(named(CODEX_MODELS)),
  grok: Effect.succeed(named(GROK_MODEL_CATALOG.models)),
  agy: Effect.suspend(() => listAgyModels()).pipe(Effect.map((catalog) => named(catalog.models))),
  ollama: Effect.promise(() => listOllamaModels()).pipe(Effect.flatMap((catalog) => (
    catalog.ok ? Effect.succeed(catalog.models.map((m) => ({ id: m.name }))) : Effect.fail(catalog.reason)
  ))),
  ...API_KEY_MODELS,
};

const reasonOf = (error: AgentError | string): string => {
  if (typeof error === 'string') return error;
  return error.cause instanceof Error ? error.cause.message : String(error.cause);
};

export const GET = handler((req) => Effect.gen(function* () {
  const engine = new URL(req.url).searchParams.get('engine');
  if (engine && !DELEGATION_ENGINES.includes(engine as DelegationEngine)) {
    return yield* Effect.fail(new ValidationError({ field: 'engine', reason: `unknown engine "${engine}" — one of ${DELEGATION_ENGINES.join(', ')}` }));
  }
  const engines = yield* Effect.forEach(engine ? [engine as DelegationEngine] : DELEGATION_ENGINES, (name) => MODELS[name].pipe(
    Effect.match({
      onSuccess: (models) => ({ engine: name, models }),
      onFailure: (error) => ({ engine: name, models: [] as EngineModelInfo[], error: reasonOf(error) }),
    }),
  ), { concurrency: 'unbounded' });
  return ok({ engines });
}).pipe(Effect.withSpan('agent.models.list')));
