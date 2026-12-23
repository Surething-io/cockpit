/**
 * Cross-frame notification bus for code comments. Workspace announces the changes the
 * server reports (a `cockpit comment` command, another browser); every frame showing
 * comments (feature-comments) reads them again.
 */
import { createChangeBus } from "./changeBus"

const bus = createChangeBus("cockpit-comments", "/api/comments")

export const notifyCommentsChanged = bus.notify
export const onCommentsChanged = bus.subscribe
