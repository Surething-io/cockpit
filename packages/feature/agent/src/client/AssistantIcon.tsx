import { useEffect, useRef } from 'react';
import { Effect, Fiber } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';

const BUBBLE_PATH = 'M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719';
const EYES_PATH = 'M9 10.5v3M15 10.5v3';

/** The assistant's mark: a speech bubble with two eyes, outlined like the icons around it. */
export function AssistantIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d={BUBBLE_PATH} />
      <path d={EYES_PATH} />
    </svg>
  );
}

/** Working: the eyes read from side to side. Asking: they look up at the person. */
export type AssistantMood = 'idle' | 'running' | 'asking';

const GAZE: Record<AssistantMood, string> = { idle: '', running: 'assistant-eyes-reading', asking: 'assistant-eyes-up' };

/**
 * The same mark, solid and alive, for the floating bubble on the brand colour.
 *
 * It is on screen all day, so blinking is a one-shot animation now and then, not
 * an endless CSS one: between blinks the page draws no frames for it.
 */
export function AssistantFace({ className, mood }: { className?: string; mood: AssistantMood }) {
  const eyes = useRef<SVGPathElement>(null);
  useEffect(() => {
    const blink = Effect.sync(() => {
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      // Now and then twice in a row, as eyes do.
      eyes.current?.animate(
        { transform: ['scaleY(1)', 'scaleY(0.1)', 'scaleY(1)'] },
        { duration: 180, easing: 'ease-in-out', iterations: Math.random() < 0.2 ? 2 : 1 },
      );
    });
    const pause = Effect.suspend(() => Effect.sleep(2500 + Math.random() * 4000));
    const fiber = BrowserRuntime.runFork(Effect.forever(Effect.zipRight(pause, blink)));
    return () => { BrowserRuntime.runFork(Fiber.interrupt(fiber)); };
  }, []);
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" fill="currentColor" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
      <path d={BUBBLE_PATH} />
      <g className={`assistant-eyes ${GAZE[mood]}`}>
        <path ref={eyes} d={EYES_PATH} className="stroke-brand" strokeWidth={2.5} style={{ transformBox: 'fill-box', transformOrigin: 'center' }} />
      </g>
    </svg>
  );
}
