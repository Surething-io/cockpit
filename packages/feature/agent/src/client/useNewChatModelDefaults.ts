import { useEffect, useState } from 'react';
import { Effect } from 'effect';
import { AppError } from '@cockpit/effect-core';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { loadNativeModelDefaults } from './effect/agentClient';
import type { NativeModelDefault, NativeModelDefaults, NativeModelEngine } from '../shared/nativeModelDefaults';

const KEYS: Record<NativeModelEngine, string> = {
  claude: 'cockpit-last-claude-model',
  codex: 'cockpit-last-codex-model',
};
/** A new chat cannot send while its default loads, so a stalled request must not hold it. */
const LOAD_TIMEOUT = '3 seconds';
const UNAVAILABLE: NativeModelDefault = { status: 'unavailable' };
type DraftDefaults = Partial<NativeModelDefaults>;

const readRemembered = (engine: NativeModelEngine) => Effect.try({
  try: () => window.localStorage.getItem(KEYS[engine])?.trim() || undefined,
  catch: (cause) => new AppError({ message: 'Could not read the last model pick', cause }),
}).pipe(Effect.orElseSucceed(() => undefined));

/** Only explicit picker actions call this, never session restore or default hydration. */
export function rememberChatModel(engine: NativeModelEngine, model: string): void {
  Effect.runSync(Effect.try({
    try: () => window.localStorage.setItem(KEYS[engine], model),
    catch: (cause) => new AppError({ message: 'Could not remember the model pick', cause }),
  }).pipe(Effect.ignore));
}

/** Seed each new chat once; no storage listener that could change an open chat. */
export function useNewChatModelDefaults(enabled: boolean): DraftDefaults {
  const [defaults, setDefaults] = useState<DraftDefaults>({});
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const claude = Effect.runSync(readRemembered('claude'));
    const codex = Effect.runSync(readRemembered('codex'));
    const remembered: DraftDefaults = {
      ...(claude && { claude: { status: 'available', model: claude } }),
      ...(codex && { codex: { status: 'available', model: codex } }),
    };
    setDefaults(remembered);
    if (!claude || !codex) {
      void BrowserRuntime.runPromiseExit(loadNativeModelDefaults().pipe(Effect.timeout(LOAD_TIMEOUT))).then((result) => {
        if (cancelled) return;
        const native = result._tag === 'Success' ? result.value : { claude: UNAVAILABLE, codex: UNAVAILABLE };
        setDefaults({ ...native, ...remembered });
      });
    }
    return () => { cancelled = true; };
  }, [enabled]);
  return defaults;
}

/** `loading` is the only status that holds a message back; `unavailable` runs on the fallback. */
export function resolveChatModel(selected: string | undefined, inherit: boolean, seed: NativeModelDefault | undefined, fallback: string) {
  if (selected || !inherit) return { model: selected ?? fallback, status: 'ready' } as const;
  if (!seed) return { model: fallback, status: 'loading' } as const;
  if (seed.status === 'unavailable') return { model: fallback, status: 'unavailable' } as const;
  return { model: seed.model ?? fallback, status: 'ready' } as const;
}
