import { execFile } from 'node:child_process';
import { Effect } from 'effect';

const TIMEOUT_MS = 5_000;

/** Open `url` in this machine's default browser; false when it could not be started. No shell sees the URL. */
export const openBrowser = (url: string): Effect.Effect<boolean> => Effect.async((resume) => {
  const [command, args] = process.platform === 'darwin' ? ['open', [url]]
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
      : ['xdg-open', [url]];
  execFile(command as string, args as string[], { timeout: TIMEOUT_MS }, (error) => resume(Effect.succeed(!error)));
});
