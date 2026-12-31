/**
 * Constraint: CliOnAnotherComputer (invariant, L3) — PDR-0016.
 *
 * With `--on NAME`, a command either sends every request under `/api/on/NAME`, and only to
 * endpoints the credential of a session opens on the target (registry `remoteEndpoints`),
 * or it is refused and sends nothing. It never runs on this computer instead.
 *
 * Why: the target's gate is derived from the registry. A command that starts to call one
 * more endpoint would work here and fail there; a command that ignored the flag would act
 * on the wrong computer.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { remoteEndpoints } from '../bin/cli/registry.mjs';
import { cleanupAll, loadRegistry, probesOf, runCli, startStub, type Domain, type Registry } from './cliHarness';

let reg: Registry;
let stub: Awaited<ReturnType<typeof startStub>>;
beforeAll(async () => {
  reg = await loadRegistry();
  stub = await startStub();
});
afterAll(cleanupAll);

const isRemote = (name: string) => !!(reg.DOMAINS.find((d) => d.name === name) as Domain & { remote?: boolean }).remote;

describe('CliOnAnotherComputer', () => {
  it('a remote command reaches only what the target opens for it', async () => {
    const open = remoteEndpoints().map((e) => ({ method: e.method, re: new RegExp(`^${e.path.replace(/\[[^\]]+\]/g, '[^/]+')}$`) }));
    const strays: string[] = [];
    let checked = 0;
    for (const p of probesOf(reg).filter((x) => isRemote(x.domain))) {
      stub.hits.length = 0;
      const r = await runCli(['--on', 'studio', ...p.argv], { port: stub.port });
      if (!stub.hits.length) strays.push(`${p.argv.join(' ')}: sent nothing (${r.stderr.trim()})`);
      for (const h of stub.hits) {
        checked++;
        const path = /^\/api\/on\/studio(\/api\/[^?]+)/.exec(h.url)?.[1];
        if (!path || !open.some((e) => e.method === h.method && e.re.test(path))) strays.push(`${p.argv.join(' ')} → ${h.method} ${h.url}`);
      }
    }
    expect(checked).toBeGreaterThan(10);
    expect(strays).toEqual([]);
  }, 120_000);

  it('everything else is refused before anything is sent', async () => {
    stub.hits.length = 0;
    const probes = reg.DOMAINS.filter((d) => !isRemote(d.name)).map((d) => probesOf(reg).find((p) => p.domain === d.name)!.argv);
    const session = ['session', 'delegate', '--engine', 'codex', '--prompt', 'x'];
    for (const argv of [
      ...probes.map((a) => ['--on', 'studio', ...a]), ['stop', '--on', 'studio'], ['--on', 'studio', 'guide'], ['--on', 'studio'],
      ['overview', '--on'], ['--on', '--json', 'overview'], ['--on=', 'overview'],
      ['--on', 'studio', ...session], ['--on', 'studio', ...session, '--cwd', '.'],
    ]) expect((await runCli(argv, { port: stub.port })).code, argv.join(' ')).toBe(2);
    expect(stub.hits).toEqual([]);
  }, 120_000);
});
