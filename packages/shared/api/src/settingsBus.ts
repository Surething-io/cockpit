/**
 * Cross-frame notification bus for the app settings (settings.json): the Settings panel
 * announces a save, and whatever shows a setting outside that panel reads it again.
 */
import { createChangeBus } from "./changeBus"

const bus = createChangeBus("cockpit-settings", "/api/settings")

export const notifySettingsChanged = bus.notify
export const onSettingsChanged = bus.subscribe
