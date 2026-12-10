/**
 * Per-engine API key storage.
 *
 * Each key lives in its own credential file under ~/.cockpit/<engine>/credentials.json,
 * deliberately separate from settings.json so it is never bundled into the
 * GET /api/settings payload that ships to the browser. Read/written only by the
 * engine (preflight/runner) and the /api/<engine>/credentials route.
 */
import {
  DEEPSEEK_CREDENTIALS_FILE,
  GLM_CREDENTIALS_FILE,
  ARK_CREDENTIALS_FILE,
  BAILIAN_CREDENTIALS_FILE,
  KIMI_CREDENTIALS_FILE,
  readJsonFile,
  writeJsonFile,
  withFileLock,
} from '@cockpit/shared-utils';

interface ApiKeyFile {
  apiKey?: string;
}

export interface ApiKeyStore {
  /** Absolute path of the backing file — routes report it in FSError. */
  readonly file: string;
  /** Read the raw key. Returns '' when unset. */
  read(): Promise<string>;
  /** Persist the key. An empty string clears it. */
  write(apiKey: string): Promise<void>;
}

function createApiKeyStore(file: string): ApiKeyStore {
  return {
    file,
    async read() {
      const creds = await readJsonFile<ApiKeyFile>(file, {});
      return creds.apiKey?.trim() ?? '';
    },
    async write(apiKey: string) {
      await withFileLock(file, () => writeJsonFile<ApiKeyFile>(file, { apiKey }));
    },
  };
}

export const deepseekApiKey = createApiKeyStore(DEEPSEEK_CREDENTIALS_FILE);
export const kimiApiKey = createApiKeyStore(KIMI_CREDENTIALS_FILE);
export const glmApiKey = createApiKeyStore(GLM_CREDENTIALS_FILE);
export const arkApiKey = createApiKeyStore(ARK_CREDENTIALS_FILE);
export const bailianApiKey = createApiKeyStore(BAILIAN_CREDENTIALS_FILE);

/**
 * Mask all but the first 3 and last 4 chars, e.g. sk-1234abcd → sk-••••abcd. The run of
 * dots is capped: it reveals nothing about the key, and a 100-char key (Bailian's sk-sp-…)
 * would otherwise stretch the content-sized key field across the screen.
 */
export function maskApiKey(key: string): string {
  if (!key) return '';
  if (key.length <= 8) return key.replace(/./g, '•');
  return `${key.slice(0, 3)}${'•'.repeat(Math.min(MASK_DOTS_MAX, Math.max(4, key.length - 7)))}${key.slice(-4)}`;
}
const MASK_DOTS_MAX = 12;
