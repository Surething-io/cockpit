import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect, TestClock, TestContext } from 'effect';
import { expect, it, vi } from 'vitest';
import { IpDirectService, makeIpDirectLayer } from './ipDirectService';

const interfaces = vi.hoisted(() => vi.fn());
vi.mock('node:os', async (original) => ({
  ...await original<typeof import('node:os')>(),
  networkInterfaces: interfaces,
}));

it('publishes the live listener across configuration edits and interface loss, and owns its disposal', async () => {
  const home = await mkdtemp(join(tmpdir(), 'cockpit-ip-direct-'));
  const path = join(home, 'ip-direct.json');
  const address = '10.20.0.2';
  const lan = { address: '192.168.1.20', internal: false };
  const vpn = { address, internal: false };
  const onChange = vi.fn();
  interfaces.mockReturnValue({
    loopback: [{ address: '127.0.0.1', internal: true }],
    en0: [lan, { address: 'fe80::1', internal: false }],
    tun0: [vpn],
  });
  await writeFile(path, JSON.stringify({ enabled: false, address: null, retained: true }));

  const listen = vi.fn();
  const close = vi.fn();
  const createServer = () => {
    const server = Object.assign(new EventEmitter(), {
      listening: false,
      listen(options: { host: string; port: number }, ready: () => void) {
        listen(options);
        server.listening = true;
        ready();
      },
      close(done: () => void) {
        close();
        server.listening = false;
        done();
      },
    });
    return server as unknown as Server;
  };
  const layer = makeIpDirectLayer({ home, port: 3457, localHost: '127.0.0.1', hasToken: true, onChange, createServer });
  try {
    await Effect.runPromise(Effect.gen(function* () {
      const service = yield* IpDirectService;
      expect((yield* service.read).addresses).toEqual([
        { name: 'en0', address: lan.address }, { name: 'tun0', address },
      ]);
      yield* Effect.promise(() => writeFile(path, JSON.stringify({ enabled: false, address: null, retained: 'changed' })));
      expect((yield* service.configure(address)).url).toBe('http://10.20.0.2:3457');
      expect(listen).toHaveBeenCalledWith({ host: address, port: 3457 });
      expect(JSON.parse(yield* Effect.promise(() => readFile(path, 'utf8')))).toMatchObject({
        enabled: true, address, retained: 'changed',
      });

      interfaces.mockReturnValue({ en0: [lan] });
      yield* TestClock.adjust('5 seconds');
      expect(yield* service.read).toMatchObject({ enabled: true, address, state: 'addressUnavailable', url: null });
      expect(close).toHaveBeenCalledTimes(1);

      interfaces.mockReturnValue({ en0: [lan], tun1: [vpn] });
      yield* TestClock.adjust('5 seconds');
      expect((yield* service.read).url).toBe('http://10.20.0.2:3457');
      expect(listen).toHaveBeenCalledTimes(2);
      expect(onChange).toHaveBeenCalled();
    }).pipe(Effect.provide(layer), Effect.provide(TestContext.TestContext)));
    expect(close).toHaveBeenCalledTimes(2);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
