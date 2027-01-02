export type NativeModelEngine = 'claude' | 'codex';

export type NativeModelDefault =
  | { status: 'available'; model: string | null }
  | { status: 'unavailable' };

export type NativeModelDefaults = Record<NativeModelEngine, NativeModelDefault>;
