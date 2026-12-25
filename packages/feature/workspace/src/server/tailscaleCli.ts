import { execFile } from 'node:child_process';
import { homedir } from 'node:os';
import { join, win32 } from 'node:path';
import { promisify } from 'node:util';
import { Data, Effect } from 'effect';
import { sanitizedSpawnEnv } from '@cockpit/shared-utils';
import type { TailscaleServeState } from '../tailscaleServe';

type Failure = Exclude<TailscaleServeState, 'off' | 'starting' | 'active'>;
export class TailscaleError extends Data.TaggedError('TailscaleError')<{
  readonly state: Failure;
  readonly cause?: unknown;
}> {}

const execute = promisify(execFile);
export const tailscaleEnv = () => sanitizedSpawnEnv({
  TAILSCALE_BE_CLI: '1',
  COCKPIT_TOKEN: undefined,
  COCKPIT_BRIDGE_TOKEN: undefined,
  COCKPIT_HANDOFF_TOKEN: undefined,
});

export function tailscaleCandidates(
  platform = process.platform, env: Record<string, string | undefined> = process.env, home = homedir(),
): string[] {
  if (platform === 'darwin') return [
    'tailscale',
    '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
    join(home, 'Applications/Tailscale.app/Contents/MacOS/Tailscale'),
    '/opt/homebrew/bin/tailscale',
    '/usr/local/bin/tailscale',
  ];
  if (platform === 'win32') {
    const directories = [env.ProgramW6432, env.ProgramFiles, env['ProgramFiles(x86)'], 'C:\\Program Files'];
    return [...new Set(directories.filter((path): path is string => !!path))]
      .map((path) => win32.join(path, 'Tailscale', 'tailscale.exe')).concat('tailscale.exe');
  }
  return ['tailscale', '/usr/bin/tailscale', '/usr/local/bin/tailscale'];
}

export function cliFailure(cause: unknown, fallback: Failure = 'error') {
  const error = cause as { code?: unknown; stderr?: unknown; message?: unknown } | undefined;
  const detail = `${error?.message ?? ''} ${error?.stderr ?? ''}`;
  const state = error?.code === 'ENOENT' ? 'notInstalled'
    : error?.code === 'EACCES' || /access denied|permission denied|must be (?:root|administrator)|set-operator/i.test(detail) ? 'permission'
    : /failed to connect|tailscaled.*(?:not running|stopped)|logged out/i.test(detail) ? 'notConnected'
    : fallback;
  return new TailscaleError({ state, cause });
}

function jsonCommand<A>(executable: string, args: string[], fallback?: Failure) {
  return Effect.tryPromise({
    try: async (signal) => {
      const { stdout } = await execute(executable, args, {
        signal, timeout: 4000, windowsHide: true, env: tailscaleEnv(),
      });
      return JSON.parse(stdout) as A;
    },
    catch: (cause) => cliFailure(cause, fallback),
  });
}

type NodeStatus = {
  BackendState?: string;
  Self?: { DNSName?: string };
  CertDomains?: string[];
  CurrentTailnet?: { MagicDNSEnabled?: boolean };
};

export type ServeConfig = {
  TCP?: Record<string, unknown>;
  Web?: Record<string, unknown>;
  AllowFunnel?: Record<string, boolean>;
  Foreground?: Record<string, ServeConfig>;
};

function occupied(config: ServeConfig | null, port: number): boolean {
  if (!config) return false;
  const suffix = ':' + port;
  return Object.hasOwn(config.TCP ?? {}, String(port))
    || Object.keys(config.Web ?? {}).some((host) => host.endsWith(suffix))
    || Object.entries(config.AllowFunnel ?? {}).some(([host, allowed]) => allowed && host.endsWith(suffix))
    || Object.values(config.Foreground ?? {}).some((entry) => occupied(entry, port));
}

export function selectServePort(config: ServeConfig | null, cockpitPort: number) {
  return [443, 8443, 9443].find((port) => port !== cockpitPort && !occupied(config, port));
}

/** The service's own port when it is free on the tailnet, so the address stays recognizable. */
export function selectOpenedPort(config: ServeConfig | null, servicePort: number, cockpitPort: number) {
  // The ports selectServePort may still need for Cockpit's own address are left to it.
  const reserved = [443, 8443, 9443, cockpitPort];
  return [0, 10_000, 20_000, -10_000, -20_000].map((offset) => servicePort + offset)
    .find((port) => port > 0 && port <= 65_535 && !reserved.includes(port) && !occupied(config, port));
}

export const inspectTailscale = (selectPort: (config: ServeConfig | null) => number | undefined) => Effect.gen(function* () {
  const result = yield* Effect.firstSuccessOf(tailscaleCandidates().map((executable) =>
    jsonCommand<NodeStatus>(executable, ['status', '--json', '--peers=false'], 'notConnected').pipe(
      Effect.map((status) => ({ executable, status })),
      // Stop at the first installed client even if its daemon is down.
      Effect.catchAll((error) => error.state === 'notInstalled' ? Effect.fail(error) : Effect.succeed(error)),
    ),
  ));
  if (result instanceof TailscaleError) return yield* result;

  const { executable, status } = result;
  const host = status?.Self?.DNSName?.replace(/\.$/, '').toLowerCase();
  if (status?.BackendState !== 'Running' || !host || !/^(?:[a-z0-9-]+\.)+ts\.net$/.test(host)) {
    return yield* new TailscaleError({ state: 'notConnected' });
  }
  if (status.CurrentTailnet?.MagicDNSEnabled !== true || !status.CertDomains?.includes(host)) {
    return yield* new TailscaleError({ state: 'httpsUnavailable' });
  }

  const config = yield* jsonCommand<ServeConfig | null>(executable, ['serve', 'status', '--json']);
  const port = selectPort(config);
  if (!port) return yield* new TailscaleError({ state: 'portsInUse' });
  return { executable, port, url: `https://${host}${port === 443 ? '' : ':' + port}` };
});
