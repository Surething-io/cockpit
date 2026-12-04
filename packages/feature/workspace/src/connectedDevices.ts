export interface DevicePeer {
  readonly address: string | null;
  readonly transport: 'direct' | 'proxy' | 'network';
}

export interface ConnectedDevice extends DevicePeer {
  readonly id: string;
  readonly platform: 'iPhone' | 'iPad' | 'Android' | 'Windows' | 'macOS' | 'Linux' | 'unknown';
  readonly browser: 'Edge' | 'Opera' | 'Samsung Internet' | 'Firefox' | 'Chrome' | 'Safari' | null;
  readonly connections: number;
}
