import { describe, expect, it } from 'vitest';
import { piShellTools, piToolNames } from './piShellTools';

describe('Pi command tools', () => {
  it('adds PowerShell on Windows, ahead of bash, and nowhere else', async () => {
    const names = async (windows: boolean) => (await piShellTools('/w', (spawn) => spawn, windows)).map((tool) => tool.name);
    expect(await names(true)).toEqual(['powershell', 'bash']);
    expect(await names(false)).toEqual(['bash']);
  });

  it('enables exactly the command tools it defines', () => {
    expect(piToolNames(true)).toEqual(['read', 'write', 'edit', 'powershell', 'bash', 'grep', 'find', 'ls']);
    expect(piToolNames(false)).toEqual(['read', 'write', 'edit', 'bash', 'grep', 'find', 'ls']);
  });
});
