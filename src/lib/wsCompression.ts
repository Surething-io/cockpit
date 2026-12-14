import type { PerMessageDeflateOptions } from 'ws';

/**
 * permessage-deflate for every /ws/* socket, applied only to large frames.
 *
 * The frames that hurt on a phone link are the big one-shot ones: the
 * /ws/session-stream run-snapshot (hundreds of KB of JSON for a long run) and
 * the /ws/global-state session list. JSON like that deflates to ~1/5, and on a
 * tunnel or mobile network that is the difference between a chat showing
 * "running" at once and seconds later.
 *
 * The threshold leaves the chatty small frames — pings, stream deltas,
 * terminal keystroke echoes — uncompressed, so they cost no CPU and no latency.
 * No context takeover on either side: each compressed frame stands alone, so
 * an idle connection holds no zlib window (ws's documented memory concern
 * with many long-lived sockets).
 */
export const WS_PER_MESSAGE_DEFLATE: PerMessageDeflateOptions = {
  threshold: 16 * 1024,
  serverNoContextTakeover: true,
  clientNoContextTakeover: true,
};
