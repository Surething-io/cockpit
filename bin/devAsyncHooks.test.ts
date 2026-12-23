import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The real runtime, in a child process: its hook is process-wide and cannot be undone.
const runtime = createRequire(import.meta.url).resolve('next/dist/compiled/next-server/app-page-turbo.runtime.dev.js');
const shim = pathToFileURL(join(__dirname, 'devAsyncHooks.mjs')).href;

/** Which hooks end up enabled after loading Next's dev runtime. */
const enabledHooks = (withShim: boolean) => {
  const script = `
    import { createRequire } from 'node:module';
    const require = createRequire(${JSON.stringify(pathToFileURL(runtime).href)});
    const hooks = require('node:async_hooks');
    const real = hooks.createHook;
    let react = 0, other = 0;
    hooks.createHook = (callbacks) => {
      const hook = real(callbacks), enable = hook.enable.bind(hook);
      hook.enable = () => { callbacks.promiseResolve ? react++ : other++; return enable(); };
      return hook;
    };
    if (${withShim}) (await import(${JSON.stringify(shim)})).disableReactAsyncDebugTracking();
    require('next/dist/server/node-environment');
    require(${JSON.stringify(runtime)});
    hooks.createHook({ init() {} }).enable().disable();
    process.stdout.write('RESULT' + JSON.stringify({ react, other }));
    process.exit(0);`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8', env: { ...process.env, NODE_ENV: 'development' },
  });
  return JSON.parse(out.split('RESULT')[1]) as { react: number; other: number };
};

describe('disableReactAsyncDebugTracking', () => {
  it('keeps the hook of the installed Next dev runtime from being enabled, and no other', () => {
    const before = enabledHooks(false);
    expect(before.react).toBe(1);
    expect(enabledHooks(true)).toEqual({ react: 0, other: before.other });
  }, 30_000);
});
