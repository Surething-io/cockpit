// Framework-free core of the composer's dictation button (useSpeechInput wraps it), kept
// apart so the start / cancel / give-up rules can be tested with a fake recognizer.
//
// Two rules the first version got wrong, both seen on an Android PWA whose system speech
// service is unusable — the recognizer accepted start() and then emitted nothing at all:
//   - "listening" was claimed the moment start() returned, so a recognizer that never
//     started looked exactly like one waiting for speech;
//   - cancelling waited for `onend`, which such a recognizer never fires, so the button
//     stayed red and every further tap was ignored.
// Now the state moves only on events we have seen or on our own clock, and cancel resets
// at once without asking the recognizer for anything.

export interface SpeechResultList {
  length: number;
  [index: number]: { isFinal: boolean; 0: { transcript: string } };
}

export interface RecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onstart: (() => void) | null;
  onaudiostart: (() => void) | null;
  onresult: ((e: { resultIndex: number; results: SpeechResultList }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

/** 'available' | 'downloadable' | 'downloading' | 'unavailable' in the current draft. */
export type AvailabilityStatus = string;

export interface RecognitionCtor {
  new (): RecognitionLike;
  /** Newer Chrome only: whether recognition for these languages can run on this device. */
  available?: (options: { langs: string[]; processLocally: boolean }) => Promise<AvailabilityStatus>;
}

/** idle → starting (start() called, no sign of life yet) → listening → idle. */
export type DictationPhase = 'idle' | 'starting' | 'listening';

/**
 * How long a recognizer may stay silent after start() before we call it broken. Long
 * enough for a first-use permission prompt to be answered on most phones; short enough
 * that a dead button does not look alive for long.
 */
export const START_TIMEOUT_MS = 3000;

/**
 * Errors meaning "this device cannot recognize speech here", as opposed to a refused
 * permission ('not-allowed', which the user can change) or a quiet end ('no-speech').
 */
const UNSUPPORTED_ERRORS = new Set(['network', 'service-not-allowed', 'language-not-supported']);

export interface DictationCallbacks {
  onPhase: (phase: DictationPhase) => void;
  onTranscript: (text: string) => void;
  /** A user-facing failure ('unsupported', 'not-allowed', or the recognizer's error code). */
  onError: (error: string) => void;
  /** This device cannot do it — the caller hides the button and remembers that. */
  onUnsupported: () => void;
}

export interface Dictation {
  start: (lang: string) => void;
  /** User cancel / send / typing: back to idle immediately, whatever the recognizer does. */
  cancel: () => void;
  phase: () => DictationPhase;
}

export function createDictation(Ctor: RecognitionCtor, cb: DictationCallbacks): Dictation {
  let rec: RecognitionLike | null = null;
  let phase: DictationPhase = 'idle';
  // Did the current attempt ever come alive? Only an attempt that never did can prove
  // the device unsupported — a working recognizer that later hits a network blip must
  // not hide the button for good.
  let cameAlive = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const setPhase = (next: DictationPhase) => {
    if (phase === next) return;
    phase = next;
    cb.onPhase(next);
  };
  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  // Detach first, so nothing the old recognizer emits afterwards reaches us.
  const release = () => {
    clearTimer();
    const old = rec;
    rec = null;
    if (old) {
      old.onstart = old.onaudiostart = old.onresult = old.onerror = old.onend = null;
      try { old.abort(); } catch { /* already gone */ }
    }
    setPhase('idle');
  };
  const giveUp = () => {
    release();
    cb.onUnsupported();
    cb.onError('unsupported');
  };

  return {
    phase: () => phase,
    cancel: release,
    start(lang) {
      if (rec) return;
      const r = new Ctor();
      r.lang = lang;
      r.continuous = true;
      r.interimResults = true;
      const alive = () => {
        if (rec !== r) return;
        cameAlive = true;
        clearTimer();
        setPhase('listening');
      };
      r.onstart = alive;
      r.onaudiostart = alive;
      r.onresult = (e) => {
        if (rec !== r) return;
        alive();
        let text = '';
        for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript;
        cb.onTranscript(text);
      };
      r.onerror = (e) => {
        if (rec !== r) return;
        if (!cameAlive && UNSUPPORTED_ERRORS.has(e.error)) return giveUp();
        if (e.error !== 'no-speech' && e.error !== 'aborted') cb.onError(e.error);
      };
      r.onend = () => {
        if (rec === r) release();
      };
      rec = r;
      cameAlive = false;
      setPhase('starting');
      try {
        r.start();
      } catch (err) {
        release();
        cb.onError(err instanceof Error ? err.message : String(err));
        return;
      }
      timer = setTimeout(() => {
        if (rec === r && !cameAlive) giveUp();
      }, START_TIMEOUT_MS);
    },
  };
}

/**
 * Load-time answer to "can this device recognize `lang`", from the browser's own
 * availability query — vendor-neutral, unlike guessing from the user agent.
 * `null` = the browser cannot say (no such method, or it threw): show the button and let
 * the first attempt decide.
 */
export async function queryAvailability(Ctor: RecognitionCtor, lang: string): Promise<boolean | null> {
  if (typeof Ctor.available !== 'function') return null;
  try {
    const status = await Ctor.available({ langs: [lang], processLocally: false });
    return status !== 'unavailable';
  } catch {
    return null;
  }
}
