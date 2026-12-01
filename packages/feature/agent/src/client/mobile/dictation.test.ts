import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDictation, queryAvailability, START_TIMEOUT_MS, type RecognitionCtor, type RecognitionLike } from './dictation';

// A recognizer that does nothing on its own — the Android-PWA failure: start() is
// accepted, then no event ever arrives, and stop()/abort() fire no onend either.
function makeCtor() {
  const instances: RecognitionLike[] = [];
  const Ctor = function (this: RecognitionLike) {
    Object.assign(this, {
      lang: '', continuous: false, interimResults: false,
      onstart: null, onaudiostart: null, onresult: null, onerror: null, onend: null,
      start: vi.fn(), stop: vi.fn(), abort: vi.fn(),
    });
    instances.push(this);
  } as unknown as RecognitionCtor;
  return { Ctor, instances };
}

function setup() {
  const { Ctor, instances } = makeCtor();
  const cb = { onPhase: vi.fn(), onTranscript: vi.fn(), onError: vi.fn(), onUnsupported: vi.fn() };
  return { d: createDictation(Ctor, cb), cb, instances };
}

describe('createDictation', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('cancels at once even when the recognizer never fires onend', () => {
    const { d, instances } = setup();
    d.start('zh-CN');
    expect(d.phase()).toBe('starting');
    d.cancel();
    expect(d.phase()).toBe('idle');
    expect(instances[0].abort).toHaveBeenCalled();
    // A second tap starts afresh instead of being swallowed.
    d.start('zh-CN');
    expect(instances).toHaveLength(2);
  });

  it('claims "listening" only after the recognizer comes alive', () => {
    const { d, cb, instances } = setup();
    d.start('zh-CN');
    expect(d.phase()).toBe('starting');
    instances[0].onaudiostart?.();
    expect(d.phase()).toBe('listening');
    instances[0].onresult?.({ resultIndex: 0, results: { length: 1, 0: { isFinal: false, 0: { transcript: '你好' } } } });
    expect(cb.onTranscript).toHaveBeenCalledWith('你好');
  });

  it('gives up and reports unsupported when nothing happens within the timeout', () => {
    const { d, cb } = setup();
    d.start('zh-CN');
    vi.advanceTimersByTime(START_TIMEOUT_MS);
    expect(d.phase()).toBe('idle');
    expect(cb.onUnsupported).toHaveBeenCalledOnce();
    expect(cb.onError).toHaveBeenCalledWith('unsupported');
  });

  it('treats a service error before start as unsupported, but not a refused permission', () => {
    const a = setup();
    a.d.start('zh-CN');
    a.instances[0].onerror?.({ error: 'network' });
    expect(a.cb.onUnsupported).toHaveBeenCalledOnce();

    const b = setup();
    b.d.start('zh-CN');
    b.instances[0].onerror?.({ error: 'not-allowed' });
    expect(b.cb.onUnsupported).not.toHaveBeenCalled();
    expect(b.cb.onError).toHaveBeenCalledWith('not-allowed');
  });

  it('does not mark the device unsupported for an error after it worked', () => {
    const { d, cb, instances } = setup();
    d.start('zh-CN');
    instances[0].onstart?.();
    instances[0].onerror?.({ error: 'network' });
    vi.advanceTimersByTime(START_TIMEOUT_MS);
    expect(cb.onUnsupported).not.toHaveBeenCalled();
    expect(cb.onError).toHaveBeenCalledWith('network');
  });

  it('ignores events from a cancelled recognizer', () => {
    const { d, cb, instances } = setup();
    d.start('zh-CN');
    const old = instances[0];
    const onresult = old.onresult;
    d.cancel();
    onresult?.({ resultIndex: 0, results: { length: 1, 0: { isFinal: true, 0: { transcript: 'late' } } } });
    expect(cb.onTranscript).not.toHaveBeenCalled();
  });
});

describe('queryAvailability', () => {
  it('answers from the browser when it can, null when it cannot', async () => {
    const make = (available?: RecognitionCtor['available']) => Object.assign(function () {}, { available }) as unknown as RecognitionCtor;
    expect(await queryAvailability(make(async () => 'unavailable'), 'zh-CN')).toBe(false);
    expect(await queryAvailability(make(async () => 'downloadable'), 'zh-CN')).toBe(true);
    expect(await queryAvailability(make(undefined), 'zh-CN')).toBeNull();
    expect(await queryAvailability(make(async () => { throw new Error('x'); }), 'zh-CN')).toBeNull();
  });
});
