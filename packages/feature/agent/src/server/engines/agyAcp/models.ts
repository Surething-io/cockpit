import { execFile } from 'node:child_process';
import { Effect } from 'effect';
import { AgentError } from '@cockpit/effect-core';
import { SETTINGS_FILE } from '@cockpit/shared-utils';
import { parseAgyModels, type AgyModelCatalog } from '../../../shared/agyModels';
import { resolveAgyBinary } from './binary';
import { agyArgs, agyEnv, readAgyBinaryPath } from './launch';

const modelsError = (message: string, kind: 'protocol' | 'auth' = 'protocol'): AgentError =>
  new AgentError({ provider: 'agy', kind, cause: new Error(message) });

/** The signed-in account's models; they differ by plan, so they are read, not hard-coded. */
export const listAgyModels = (settingsPath: string = SETTINGS_FILE): Effect.Effect<AgyModelCatalog, AgentError> => Effect.gen(function* () {
  // The same binary a chat turn would start: a configured path lists that install's models.
  const binaryPath = yield* readAgyBinaryPath(settingsPath).pipe(Effect.mapError((cause) => new AgentError({ provider: 'agy', kind: 'protocol', cause })));
  const binary = yield* Effect.try({ try: () => resolveAgyBinary(binaryPath), catch: (cause) => new AgentError({ provider: 'agy', kind: 'unsupported-engine', cause }) });
  const stdout = yield* Effect.async<string, AgentError>((resume, signal) => {
    execFile(binary, agyArgs('models'), { env: agyEnv(), timeout: 30_000, maxBuffer: 1 << 20, signal }, (error, out, stderr) => {
      resume(error
        ? Effect.fail(modelsError(`agy models failed: ${String(stderr || error.message).trim().slice(-500)}`))
        : Effect.succeed(out));
    });
  });
  const catalog = parseAgyModels(stdout);
  if (!catalog.models.length) return yield* Effect.fail(modelsError('agy models listed no models. Run agy in a terminal to sign in.', 'auth'));
  return catalog;
}).pipe(Effect.withSpan('agent.agy.models'));
