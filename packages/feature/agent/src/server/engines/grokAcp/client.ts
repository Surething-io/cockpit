import { AcpClient, AcpRpcError, type AcpClientOptions } from '../acp/client';
import { resolveGrokBinary } from './binary';

export { object, type AcpObject, type AcpNotification } from '../acp/client';

export type GrokAcpOptions = Omit<AcpClientOptions, 'name' | 'startHint' | 'binary' | 'args'> & {
  binary?: string;
  args?: string[];
};

export { AcpRpcError as GrokRpcError };

/** The bundled Grok Build CLI over ACP. */
export class GrokAcpClient extends AcpClient {
  constructor(options: GrokAcpOptions) {
    super({
      ...options,
      name: 'Grok CLI',
      startHint: 'Check the configured CLI path or reinstall Cockpit.',
      binary: options.binary ?? resolveGrokBinary(),
      args: options.args ?? ['--no-auto-update', 'agent', '--always-approve', 'stdio'],
    });
  }
}
