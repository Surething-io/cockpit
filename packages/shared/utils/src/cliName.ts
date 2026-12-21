/**
 * The CLI name a person types for this server: `cockpit-dev` for the dev
 * instance, `cockpit` otherwise. For messages and UI — short and readable.
 */
export function cockpitCliName(): string {
  return process.env.COCKPIT_ENV === 'dev' ? 'cockpit-dev' : 'cockpit';
}

/**
 * The command an agent this server spawned must run to reach it — a shell
 * word, ready to paste into a command line. `{{COCKPIT_CLI}}` in a skill
 * expands to this.
 *
 * Under a running server that is `COCKPIT_CLI`: the absolute path of the shim
 * the server wrote at boot (bin/cli/shim.mjs), which runs the server's own
 * package against its own data dir. The bare name would be whatever package is
 * on PATH — for the dev instance never this checkout — and a login shell
 * reorders PATH, so a name alone cannot promise the same version.
 *
 * Without the variable (tests, scripts) it is the name, as cockpitCliName.
 */
export function cockpitCliCommand(): string {
  const shim = process.env.COCKPIT_CLI?.trim();
  if (!shim) return cockpitCliName();
  return /^[\w@%+=:,./-]+$/.test(shim) ? shim : `'${shim.replaceAll("'", `'\\''`)}'`;
}
