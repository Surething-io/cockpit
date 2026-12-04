/**
 * Cross-frame notification bus for quick-instruction saves.
 *
 * Every project pane is its own <iframe>, so a plain window event only reaches
 * the frame that saved. Pins are spelled in the instruction text (`*` prefix)
 * and global instructions are shared by every project, so a save in one
 * project must reach the pinned dock in all of them. A BroadcastChannel reaches
 * every same-origin frame, the sender's own included (via its other channel
 * instances).
 */
import { createChangeBus } from './changeBus';

const bus = createChangeBus('cockpit-instructions');

/** Tell every frame/tab that some scope's quick instructions were saved. */
export const notifyInstructionsChanged = bus.notify;

/** Subscribe to quick-instruction saves. Returns an unsubscribe function. */
export const onInstructionsChanged = bus.subscribe;
