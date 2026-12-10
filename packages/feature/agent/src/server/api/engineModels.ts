/**
 * GET handler for an engine's model list, shared by /api/deepseek/models and
 * /api/kimi/models.
 *
 * Live rather than hardcoded: both providers ship new models without a cockpit
 * release, and their OpenAI-compatible /models is the only listing API either of
 * them exposes.
 *
 * The metadata fields are optional because the providers report different amounts
 * of it: DeepSeek and GLM return bare ids, Kimi also returns display names, context
 * windows and thinking-effort defaults. The picker shows whatever it gets; nothing
 * beyond the id is persisted.
 */
import { Effect } from 'effect';
import { handler, ok } from '@cockpit/effect-runtime/server';
import { AgentError } from '@cockpit/effect-core';
import type { ApiKeyStore } from '../engines/credentials';
import { agentErrorKind, getJsonWithKey } from './engineHttp';
import { PI_MODEL_CAPABILITIES } from '../engines/shared/piModelCapabilities';
import type { ApiKeyEngine } from '@cockpit/shared-utils/piEngines';

export interface EngineModelInfo {
  id: string;
  /** Human-readable name when the provider has one, else the picker shows the id. */
  label?: string;
  /** Context window, shown next to the id in the picker when the provider reports one. */
  contextTokens?: number;
  /** Default thinking effort, when the provider reports one. */
  effort?: string;
}

interface RawModel {
  id?: string;
  display_name?: string;
  context_length?: number;
  think_efforts?: { support?: boolean; default_effort?: string };
}

function toModelInfo(m: RawModel): EngineModelInfo | null {
  if (!m.id) return null;
  const effort = m.think_efforts?.support ? m.think_efforts.default_effort : undefined;
  return {
    id: m.id,
    ...(m.display_name && { label: m.display_name }),
    ...(typeof m.context_length === 'number' && { contextTokens: m.context_length }),
    ...(effort && { effort }),
  };
}

export function makeModelsRoute(opts: {
  /** AgentError provider tag. */
  provider: 'deepseek' | 'kimi' | 'glm';
  /** Human-readable name for the "not configured" message. */
  label: string;
  /** A thunk for providers whose host depends on settings (GLM's region). */
  url: string | (() => Promise<string>);
  store: ApiKeyStore;
  /** Model ids that remain valid for existing sessions but should not be offered anew. */
  hiddenModelIds?: readonly string[];
}) {
  return handler(() =>
    Effect.gen(function* () {
      const models = yield* Effect.tryPromise({
        try: async () => {
          const data = await getJsonWithKey<{ data?: RawModel[] }>({
            url: typeof opts.url === 'string' ? opts.url : await opts.url(),
            store: opts.store,
            label: opts.label,
          });
          const hiddenIds = new Set(opts.hiddenModelIds);
          return (data.data || [])
            .map(toModelInfo)
            .filter((m): m is EngineModelInfo => !!m && !hiddenIds.has(m.id));
        },
        catch: (cause) =>
          new AgentError({ provider: opts.provider, kind: agentErrorKind(cause), cause }),
      });
      return ok({ models });
    })
  );
}

/**
 * GET handler for a plan that documents no /models listing (Ark, Bailian): the list is the
 * audited capability table, since a model outside it could not run anyway — its limits
 * would be unknown.
 */
export function makeTableModelsRoute(engine: ApiKeyEngine, hiddenModelIds: readonly string[] = []) {
  const hidden = new Set(hiddenModelIds);
  return handler(() => Effect.succeed(ok({
    models: Object.entries(PI_MODEL_CAPABILITIES[engine] ?? {})
      .filter(([id]) => !hidden.has(id))
      .map(([id, caps]): EngineModelInfo => ({ id, contextTokens: caps.contextWindow })),
  })));
}
