'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

// Minimal shape of the Web Speech API. Declared locally: lib.dom does not carry the
// webkit-prefixed constructor iOS Safari exposes, and this is all we touch.
interface SpeechResultList {
  length: number;
  [index: number]: { isFinal: boolean; 0: { transcript: string } };
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((e: { resultIndex: number; results: SpeechResultList }) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}
type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getRecognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { SpeechRecognition?: SpeechRecognitionCtor; webkitSpeechRecognition?: SpeechRecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

/**
 * Tap-to-dictate for the mobile composer, on the browser's own speech recognizer
 * (Safari: Siri dictation; Chrome: Google's). No audio leaves through us — the
 * browser owns the microphone and the recognition service.
 *
 * `supported` is false wherever the API is missing, which includes every page served
 * over plain http to a phone on the LAN: browsers only expose the microphone to secure
 * contexts. The caller hides the button then, rather than offering one that fails.
 *
 * Text is reported as the FULL transcript of the current dictation (final + interim)
 * on every update, so the caller can render it live after whatever was already typed.
 */
export function useSpeechInput({ lang, onTranscript }: { lang: string; onTranscript: (text: string) => void }) {
  const [supported, setSupported] = useState(false);
  const [listening, setListening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recRef = useRef<SpeechRecognitionLike | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  // Decided after mount: the server render has no window, and guessing there would
  // make the first client paint disagree with the HTML.
  useEffect(() => {
    setSupported(!!getRecognitionCtor() && window.isSecureContext);
  }, []);

  const stop = useCallback(() => {
    recRef.current?.stop();
  }, []);

  const start = useCallback(() => {
    const Ctor = getRecognitionCtor();
    if (!Ctor || recRef.current) return;
    const rec = new Ctor();
    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let text = '';
      for (let i = 0; i < e.results.length; i++) text += e.results[i][0].transcript;
      onTranscriptRef.current(text);
    };
    rec.onerror = (e) => {
      // 'no-speech' / 'aborted' are a quiet end, not something to report.
      if (e.error !== 'no-speech' && e.error !== 'aborted') setError(e.error);
    };
    rec.onend = () => {
      if (recRef.current === rec) recRef.current = null;
      setListening(false);
    };
    recRef.current = rec;
    setError(null);
    try {
      rec.start();
      setListening(true);
    } catch (err) {
      recRef.current = null;
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [lang]);

  const toggle = useCallback(() => {
    if (recRef.current) stop();
    else start();
  }, [start, stop]);

  // Leaving the screen must release the microphone.
  useEffect(() => () => {
    const rec = recRef.current;
    recRef.current = null;
    rec?.abort();
  }, []);

  const clearError = useCallback(() => setError(null), []);

  return { supported, listening, error, toggle, stop, clearError };
}
