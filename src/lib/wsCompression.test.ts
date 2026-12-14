import { afterEach, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import { WS_PER_MESSAGE_DEFLATE } from './wsCompression';

let http: Server | undefined;
afterEach(() => new Promise<void>((done) => (http ? http.close(() => done()) : done())));

// Bytes a browser actually downloads for one frame of each size, measured on
// the client socket with the server configured exactly as wsServer.ts is.
async function wireBytes(payloads: string[]): Promise<number[]> {
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: WS_PER_MESSAGE_DEFLATE });
  http = createServer();
  http.on('upgrade', (req, socket, head) => wss.handleUpgrade(req, socket, head, (ws) => {
    ws.on('message', (i) => ws.send(payloads[Number(i)]));
  }));
  await new Promise<void>((done) => http!.listen(0, '127.0.0.1', done));
  const client = new WebSocket(`ws://127.0.0.1:${(http.address() as AddressInfo).port}`, { perMessageDeflate: true });
  await new Promise((done) => client.once('open', done));
  const raw = (client as unknown as { _socket: { bytesRead: number } })._socket;
  const sizes: number[] = [];
  for (let i = 0; i < payloads.length; i++) {
    const before = raw.bytesRead;
    const got = new Promise<string>((done) => client.once('message', (d) => done(String(d))));
    client.send(String(i));
    expect(await got).toBe(payloads[i]);
    sizes.push(raw.bytesRead - before);
  }
  client.close();
  wss.close();
  return sizes;
}

it('deflates a large snapshot-shaped frame and leaves small frames as they are', async () => {
  const events = Array.from({ length: 2000 }, (_, i) => ({ type: 'assistant', message: { content: [{ type: 'text', text: `step ${i} of the run` }] } }));
  const snapshot = JSON.stringify({ type: 'run-snapshot', status: 'running', events });
  const ping = JSON.stringify({ type: 'ping' });
  const [big, small] = await wireBytes([snapshot, ping]);
  expect(big).toBeLessThan(snapshot.length / 5);
  // Below the threshold: payload plus a 2-byte frame header, no deflate.
  expect(small).toBe(ping.length + 2);
});
