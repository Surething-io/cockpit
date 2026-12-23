/**
 * How long a test waits for a file watch to report its first change.
 *
 * A watch is live some time after it is created, there is no signal for it, and what changes
 * before then is not reported. On macOS that took 6 to over 17 s while the whole suite ran.
 * So a test writes again and again until the watch speaks, and this only bounds one that
 * never does: a test that passes does not wait for it.
 */
export const WATCH_LIVE_MS = 60_000;
