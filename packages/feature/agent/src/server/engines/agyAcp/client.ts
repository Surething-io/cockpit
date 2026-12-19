import { AcpClient, type AcpClientOptions } from '../acp/client';
import { AGY_INSTALL_HINT } from './binary';
import { agyArgs, type AgyPurpose } from './launch';

export type AgyAcpOptions = Omit<AcpClientOptions, 'name' | 'startHint' | 'args'> & {
  /** Decides the flags (launch.ts): only a user's chat turn skips permission prompts. */
  purpose: Exclude<AgyPurpose, 'models'>;
  /** Test seam: replaces the whole argument list (e.g. a mock agent script). */
  args?: string[];
};

/** `agy acp` over stdio. */
export class AgyAcpClient extends AcpClient {
  constructor({ purpose, ...options }: AgyAcpOptions) {
    super({
      ...options,
      name: 'Antigravity CLI',
      startHint: AGY_INSTALL_HINT,
      args: options.args ?? agyArgs(purpose),
    });
  }
}
