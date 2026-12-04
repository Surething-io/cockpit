/** The server owns both configuration capability and the actual usable address. */
export interface IpDirectStatus {
  readonly enabled: boolean;
  readonly address: string | null;
  readonly addresses: ReadonlyArray<{ name: string; address: string }>;
  readonly url: string | null;
  readonly canConfigure: boolean;
  readonly canDisable: boolean;
  readonly state: 'available' | 'token' | 'binding' | 'addressUnavailable' | 'configuration' | 'error';
}

/** Available only through the local management API, never over state broadcasts. */
export type IpDirectView = IpDirectStatus & { readonly activeToken: string | null };

export const IP_DIRECT_CHANGED = 'ip-direct-changed';
