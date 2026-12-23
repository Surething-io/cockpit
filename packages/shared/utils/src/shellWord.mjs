/**
 * One argument as a POSIX shell word. The only place that knows the quoting rule; plain
 * .mjs because the CLI and server.mjs run it unbundled. (PowerShell quotes differently.)
 */

/** Single-quoted, whatever it holds. @param {string} arg */
export const shellQuote = (arg) => `'${arg.replaceAll("'", `'\\''`)}'`;

/** Bare when that is safe, quoted otherwise: for text a person reads. @param {string} arg */
export const shellWord = (arg) => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : shellQuote(arg));
