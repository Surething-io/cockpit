import { readFile } from 'fs/promises';
import { join } from 'path';
import { REMOTE_ACCESS_FILE_NAME } from './remoteAccessFileName.mjs';
import { setSecretValues } from './redactSecrets.mjs';

export const remoteAccessTokenPath = (home) => join(home, REMOTE_ACCESS_FILE_NAME);

export async function readSavedAccessToken(home) {
  const path = remoteAccessTokenPath(home);
  const contents = await readFile(path, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (contents === null) return '';

  let token;
  try {
    token = JSON.parse(contents)?.token;
  } catch {
    throw new Error(`Invalid remote access settings in ${path}`);
  }
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) {
    throw new Error(`Invalid remote access token in ${path}`);
  }
  return token;
}

// Next route bundles and the custom server share this immutable boot credential.
/** @type {symbol} */
const activeTokenKey = Symbol.for('opencockpit.activeAccessToken');

/** Load the credential selected for the next boot. Explicit CLI/env credentials win. */
export async function nextAccessToken(home) {
  return process.env.COCKPIT_TOKEN || await readSavedAccessToken(home);
}

/** True when settings cannot replace the configured launch credential. */
export function hasExternalAccessToken() {
  return Boolean(process.env.COCKPIT_TOKEN);
}

export async function initializeAccessToken(home) {
  // The handoff supplies one boot snapshot across versions. Consume it before
  // launching any children, and keep file-based credentials out of their env.
  const handoff = process.env.COCKPIT_HANDOFF_TOKEN;
  delete process.env.COCKPIT_HANDOFF_TOKEN;
  globalThis[activeTokenKey] = process.env.COCKPIT_TOKEN || (handoff ?? await readSavedAccessToken(home));
  setSecretValues('access-token', [globalThis[activeTokenKey]]);
}

/** @returns {string} */
export function activeAccessToken() {
  return process.env.COCKPIT_TOKEN || globalThis[activeTokenKey] || '';
}

export async function accessSettings(home) {
  const activeToken = activeAccessToken();
  const token = (await nextAccessToken(home)) || activeToken;
  const external = hasExternalAccessToken();
  return { token: token || null, activeToken: activeToken || null, external, pending: !external && token !== activeToken };
}
