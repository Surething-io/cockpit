export type TailscaleServeState = 'off' | 'starting' | 'active' | 'token' | 'notInstalled'
  | 'notConnected' | 'httpsUnavailable' | 'permission' | 'portsInUse' | 'error';

export interface TailscaleServeStatus {
  readonly enabled: boolean;
  readonly url: string | null;
  readonly state: TailscaleServeState;
}

export type TailscaleServeView = TailscaleServeStatus & { readonly activeToken: string | null };

export const TAILSCALE_SERVE_CHANGED = 'tailscale-serve-changed';
