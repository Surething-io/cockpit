'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createDictation,
  queryAvailability,
  type Dictation,
  type DictationPhase,
  type RecognitionCtor,
} from './dictation';

function getRecognitionCtor(): RecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

// Per language: a device can have a working recognizer for one and not another.
const unsupportedKey = (lang: string) => `cockpit-speech-unsupported:${lang}`;

/**
 * Tap-to-dictate for the mobile composer, on the browser's own speech recognizer, which
 * hands off to whatever recognition service the phone has. Where that cannot work the
 * button is NOT shown — the phone's keyboard has its own dictation, which is the path
 * for those devices. "Cannot work" is decided, in order:
 *   1. no recognizer API, or not a secure context (no microphone over plain http);
 *   2. a previous attempt on this device already proved it (remembered per language);
 *   3. the browser's availability query says 'unavailable' for the language;
 *   4. otherwise the button shows, and the first attempt that never comes alive (see
 *      dictation.ts) hides it and records 2.
 *
 * `active` covers both "starting" and "listening" — the button must be cancellable from
 * the moment it is tapped. `listening` alone is for copy that claims we hear the user.
 * Text is reported as the FULL transcript of the current dictation on every update.
 */
export function useSpeechInput({ lang, onTranscript }: { lang: string; onTranscript: (text: string) => void }) {
  const [supported, setSupported] = useState(false);
  const [phase, setPhase] = useState<DictationPhase>('idle');
  const [error, setError] = useState<string | null>(null);
  const dictationRef = useRef<Dictation | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  // Decided after mount: the server render has no window, and guessing there would make
  // the first client paint disagree with the HTML.
  useEffect(() => {
    const Ctor = getRecognitionCtor();
    if (!Ctor || !window.isSecureContext) return setSupported(false);
    try {
      if (localStorage.getItem(unsupportedKey(lang))) return setSupported(false);
    } catch { /* storage blocked — fall through to the live checks */ }
    let cancelled = false;
    setSupported(true);
    void queryAvailability(Ctor, lang).then((available) => {
      if (!cancelled && available === false) setSupported(false);
    });
    return () => { cancelled = true; };
  }, [lang]);

  const getDictation = useCallback(() => {
    if (dictationRef.current) return dictationRef.current;
    const Ctor = getRecognitionCtor();
    if (!Ctor) return null;
    dictationRef.current = createDictation(Ctor, {
      onPhase: setPhase,
      onTranscript: (text) => onTranscriptRef.current(text),
      onError: setError,
      onUnsupported: () => {
        setSupported(false);
        try { localStorage.setItem(unsupportedKey(lang), '1'); } catch { /* ignore */ }
      },
    });
    return dictationRef.current;
  }, [lang]);

  const stop = useCallback(() => {
    dictationRef.current?.cancel();
  }, []);

  const toggle = useCallback(() => {
    const d = getDictation();
    if (!d) return;
    if (d.phase() === 'idle') {
      setError(null);
      d.start(lang);
    } else {
      d.cancel();
    }
  }, [getDictation, lang]);

  // A language change gets a fresh recognizer (and its own remembered verdict).
  useEffect(() => () => {
    dictationRef.current?.cancel();
    dictationRef.current = null;
  }, [lang]);

  const clearError = useCallback(() => setError(null), []);

  return {
    supported,
    active: phase !== 'idle',
    listening: phase === 'listening',
    error,
    toggle,
    stop,
    clearError,
  };
}
