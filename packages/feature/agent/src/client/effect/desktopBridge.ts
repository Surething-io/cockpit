/**
 * What the OpenCockpit desktop app offers a Cockpit page (desktop/src/launcher/preload.cjs).
 * It is on the top window only; a project pane is a frame inside it.
 */
import { Effect } from 'effect';
import { AppError } from '@cockpit/effect-core';

/** How the user's click on "Allow" ended. */
export type AllowMachineResult = 'allowed' | 'unknown' | 'offline' | 'outdated' | 'unreachable' | 'failed';

interface DesktopBridge {
  allowMachine?: (requestId: string, machineId: string) => Promise<AllowMachineResult>;
}

function bridge(): DesktopBridge | null {
  try {
    return (window.top as (Window & { cockpitDesktop?: DesktopBridge }) | null)?.cockpitDesktop ?? null;
  } catch {
    return null; // inside a page of another origin
  }
}

/** Whether this page runs in a desktop app that can let a session use another computer. */
export const canAllowMachine = () => typeof bridge()?.allowMachine === 'function';

export const allowMachine = (requestId: string, machineId: string): Effect.Effect<AllowMachineResult, AppError> => Effect.tryPromise({
  try: async () => await bridge()?.allowMachine?.(requestId, machineId) ?? 'failed',
  catch: (cause) => new AppError({ message: 'the desktop app did not answer', cause }),
});
