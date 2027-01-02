import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { cleanupAll, runCli, startStub } from './cliHarness';

afterEach(cleanupAll);

it('reports a failed CLI spawn as a rejected test operation', async () => {
  const { port } = await startStub(() => undefined);
  const cwd = join(process.env.HOME!, 'missing-cli-working-directory');
  await expect(runCli(['--help'], { port, cwd })).rejects.toMatchObject({ code: 'ENOENT' });
});
