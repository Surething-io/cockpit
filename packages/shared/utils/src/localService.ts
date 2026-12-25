/**
 * Web pages on the machine Cockpit runs on, named by a loopback link
 * (`http://localhost:5173/x`), as seen from a page opened on another device: there the
 * link means that device. Browser-safe, exported as its own subpath like sessionLink.
 */

/** A service as its link names it. `localhost` and `127.0.0.1` can be two different ones. */
export interface LocalService {
  readonly host: string;
  readonly port: number;
}

export interface LocalServiceTarget extends LocalService {
  /** Everything after the address, exactly as written: a signature or a login may depend on it. */
  readonly path: string;
}

const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';
const LOOPBACK_V4 = new RegExp(`^127(?:\\.${OCTET}){3}$`);

/** The IPs a loopback host name stands for, the preferred first; empty when it is not one. */
export function loopbackAddresses(host: string): readonly string[] {
  if (host === 'localhost') return ['127.0.0.1', '::1'];
  if (host === '[::1]') return ['::1'];
  // Listening on every address includes this one.
  if (host === '0.0.0.0') return ['127.0.0.1'];
  return LOOPBACK_V4.test(host) ? [host] : [];
}
export const isLoopbackHost = (host: string) => loopbackAddresses(host).length > 0;

export const serviceAddress = ({ host, port }: LocalService) => `${host}:${port}`;

/** The local service an absolute URL names. Only `http:`: that is what the port proxy speaks. */
export function parseLocalServiceUrl(href: string): LocalServiceTarget | null {
  const written = /^http:\/\/[^/\\?#]+([^]*)$/i.exec(href.trim());
  if (!written) return null;
  try {
    const url = new URL(href);
    if (!isLoopbackHost(url.hostname) || url.username || url.password) return null;
    const path = /^[/\\]/.test(written[1]) ? written[1] : `/${written[1]}`;
    return { host: url.hostname, port: Number(url.port || 80), path };
  } catch {
    return null;
  }
}

/** The service a link names, when a page at `currentOrigin` cannot reach it as written. */
export function parseLocalServiceLink(href: string, currentOrigin: string): LocalServiceTarget | null {
  return isLoopbackHost(new URL(currentOrigin).hostname) ? null : parseLocalServiceUrl(href);
}

export interface OpenedPort extends LocalService {
  /** Origin that answers for the service. It never carries a credential: the login cookie does. */
  readonly url: string;
}

export interface OpenedPortsView {
  readonly ports: readonly OpenedPort[];
}

/** Why a port could not be opened: its own reasons, or a Tailscale state. */
export type OpenPortFailure = 'closed' | 'cockpit' | 'notListening' | 'otherAddress' | 'token' | 'notInstalled'
  | 'notConnected' | 'httpsUnavailable' | 'permission' | 'portsInUse' | 'error';

export type OpenPortResult = OpenedPortsView & {
  /** `closed`: not open, and the request did not carry the user's yes. */
  readonly failure: OpenPortFailure | null;
};

export const OPENED_PORTS_CHANGED = 'opened-ports-changed';
