import { afterEach, describe, expect, it, vi } from 'vitest';

// Exercise the subscription/socket boundary without a DOM renderer. React
// effects are mounted immediately and their real cleanup functions retained.
const effects = vi.hoisted(() => ({ cleanups: [] as (() => void)[] }));
vi.mock('react', () => ({
  useRef: (value: unknown) => ({ current: value }),
  useEffect: (mount: () => (() => void) | undefined) => {
    const cleanup = mount();
    if (cleanup) effects.cleanups.push(cleanup);
  },
}));
import { useWebSocket } from './useWebSocket';

class Socket {
  static OPEN = 1;
  static instances: Socket[] = [];
  readyState = 0;
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: () => void;
  onerror?: () => void;
  constructor() { Socket.instances.push(this); }
  open() { this.readyState = Socket.OPEN; this.onopen?.(); }
  close() { this.readyState = 3; this.onclose?.(); }
}

afterEach(() => {
  for (const cleanup of effects.cleanups.splice(0).reverse()) cleanup();
  Socket.instances = [];
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
function setup() {
  const win = Object.assign(new EventTarget(), { location: { protocol: 'http:', host: 'localhost' } });
  vi.stubGlobal('window', win);
  vi.stubGlobal('WebSocket', Socket);
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('document', page);
  return (visibilityState: 'visible' | 'hidden') => {
    page.visibilityState = visibilityState;
    page.dispatchEvent(new Event('visibilitychange'));
  };
}

describe('WebSocket subscription readiness', () => {
  it('checks after the initial handshake, reuses an open socket and removes unmounted listeners', () => {
    setup();
    const first = vi.fn(), second = vi.fn(), onMessage = vi.fn();
    useWebSocket({ url: '/watch', onMessage, onOpen: first });
    const socket = Socket.instances[0];
    expect(first).not.toHaveBeenCalled();
    socket.open();
    expect(first).toHaveBeenCalledTimes(1);
    useWebSocket({ url: '/watch', onMessage, onOpen: second });
    expect(Socket.instances).toHaveLength(1);
    expect(second).toHaveBeenCalledTimes(1);
    socket.onmessage?.({ data: JSON.stringify({ type: 'graphProgress', data: { phase: 'done' } }) });
    expect(onMessage).toHaveBeenCalledTimes(2);
    effects.cleanups.pop()!();
    socket.open();
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('checks again after reconnecting so a lost completion can be recovered', () => {
    setup();
    vi.useFakeTimers();
    const onOpen = vi.fn();
    useWebSocket({ url: '/watch', onMessage: vi.fn(), onOpen });
    Socket.instances[0].open();
    Socket.instances[0].close();
    vi.runOnlyPendingTimers();
    expect(Socket.instances).toHaveLength(2);
    expect(onOpen).toHaveBeenCalledTimes(1);
    Socket.instances[1].open();
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('requests a fresh session snapshot on foreground even when the old socket still looks open', () => {
    const setVisibility = setup();
    vi.useFakeTimers();
    const onMessage = vi.fn();
    const otherSubscriber = vi.fn();
    useWebSocket({ url: '/ws/session-stream', onMessage, reconnectOnResume: true });
    useWebSocket({ url: '/ws/session-stream', onMessage: otherSubscriber, reconnectOnResume: true });
    useWebSocket({ url: '/ws/watch', onMessage: vi.fn() });
    const [original, unrelated] = Socket.instances;
    original.open();
    unrelated.open();

    setVisibility('hidden');
    expect(Socket.instances).toHaveLength(2);
    setVisibility('visible');
    expect(Socket.instances).toHaveLength(3);
    expect(unrelated.readyState).toBe(Socket.OPEN);
    expect(original.readyState).toBe(3);
    original.onmessage?.({ data: JSON.stringify({ type: 'run-event' }) });
    original.onclose?.();
    vi.runOnlyPendingTimers();
    expect(Socket.instances).toHaveLength(3);

    const snapshot = { type: 'run-snapshot', status: 'idle', writerActive: false };
    Socket.instances[2].open();
    Socket.instances[2].onmessage?.({ data: JSON.stringify(snapshot) });
    expect(onMessage.mock.calls).toEqual([[snapshot]]);
    expect(otherSubscriber.mock.calls).toEqual([[snapshot]]);
  });

  it('replaces a queued retry on foreground and unsubscribes after the last interested listener', () => {
    const setVisibility = setup();
    vi.useFakeTimers();
    useWebSocket({ url: '/ws/session-stream', onMessage: vi.fn() });
    useWebSocket({ url: '/ws/session-stream', onMessage: vi.fn(), reconnectOnResume: true });
    setVisibility('hidden');
    Socket.instances[0].close();
    setVisibility('visible');
    expect(Socket.instances).toHaveLength(2);
    vi.runOnlyPendingTimers();
    expect(Socket.instances).toHaveLength(2);

    effects.cleanups.pop()!();
    setVisibility('hidden');
    setVisibility('visible');
    expect(Socket.instances).toHaveLength(2);
  });

  it('reconnects on pageshow / online when the page resumes without a visibilitychange', () => {
    setup();
    useWebSocket({ url: '/ws/session-stream', onMessage: vi.fn(), reconnectOnResume: true });
    Socket.instances[0].open();
    window.dispatchEvent(new Event('pageshow'));
    expect(Socket.instances).toHaveLength(2);
    expect(Socket.instances[0].readyState).toBe(3);
    Socket.instances[1].open();
    window.dispatchEvent(new Event('online'));
    expect(Socket.instances).toHaveLength(3);
  });

  it('replaces a socket that went silent past a missed ping, but only while visible', () => {
    const setVisibility = setup();
    vi.useFakeTimers();
    useWebSocket({ url: '/ws/session-stream', onMessage: vi.fn(), reconnectOnResume: true });
    useWebSocket({ url: '/ws/watch', onMessage: vi.fn() });
    const [stream, watch] = Socket.instances;
    stream.open();
    watch.open();

    // Pings keep it alive.
    vi.advanceTimersByTime(30_000);
    stream.onmessage?.({ data: JSON.stringify({ type: 'ping' }) });
    vi.advanceTimersByTime(30_000);
    expect(Socket.instances).toHaveLength(2);

    // Hidden: a frozen page misses pings legitimately, so nothing is replaced.
    setVisibility('hidden');
    vi.advanceTimersByTime(200_000);
    expect(Socket.instances).toHaveLength(2);

    // Back in front with no event and still no frames: the zombie is replaced.
    Object.assign(document, { visibilityState: 'visible' });
    vi.advanceTimersByTime(45_000);
    expect(Socket.instances).toHaveLength(3);
    expect(stream.readyState).toBe(3);
    // Feeds that did not opt into resume are never touched.
    expect(watch.readyState).toBe(Socket.OPEN);
  });

  it('reconnects on the first tick after the page was frozen, with no event at all', () => {
    setup();
    vi.useFakeTimers();
    useWebSocket({ url: '/ws/session-stream', onMessage: vi.fn(), reconnectOnResume: true });
    Socket.instances[0].open();
    // Awake: ticks arrive on time, nothing happens.
    vi.advanceTimersByTime(30_000);
    expect(Socket.instances).toHaveLength(1);
    // Asleep: the clock jumps while no timer runs; the next tick sees the gap.
    vi.setSystemTime(Date.now() + 5 * 60_000);
    vi.advanceTimersByTime(3_000);
    expect(Socket.instances).toHaveLength(2);
    expect(Socket.instances[0].readyState).toBe(3);
  });
});
