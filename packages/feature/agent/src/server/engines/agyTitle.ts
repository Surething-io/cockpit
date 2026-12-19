/**
 * Antigravity's answer to the title dialog's "suggest a title", on the session's own model.
 *
 * ACP has no ephemeral session, so the prompt runs in a fresh native conversation opened in a
 * throwaway directory; that directory and everything agy recorded for the conversation are
 * removed afterwards. Nothing goes through Cockpit's Antigravity transcript store, and the
 * real session is never resumed, so a live run on it is not disturbed.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect } from 'effect';
import { getSessionFilePath, readJsonFile } from '@cockpit/shared-utils';
import { removeAgyConversation } from '../../effect/agyNativeSessionLive';
import { AGY_DEFAULT_MODEL } from '../../shared/agyModels';
import { object, type AcpObject } from './acp/client';
import { acpContentText } from './acp/events';
import { resolveAgyBinary } from './agyAcp/binary';
import { AgyAcpClient } from './agyAcp/client';
import { agyEnv, applyAgyConfig, readAgyBinaryPath, type AgyConfigWant } from './agyAcp/launch';
import type { TitleSuggestionRequest } from './types';

export interface AgyTitleOptions { binary?: string; args?: string[]; settingsPath?: string }

const REQUEST_TIMEOUT_MS = 30_000;
const PROMPT_TIMEOUT_MS = 90_000;

export async function suggestAgyTitle(
  { cwd, sessionId, prompt, signal }: TitleSuggestionRequest,
  options: AgyTitleOptions = {},
): Promise<string> {
  const binary = options.binary ?? resolveAgyBinary(options.settingsPath ? await Effect.runPromise(readAgyBinaryPath(options.settingsPath)) : undefined);
  const scratch = await mkdtemp(join(tmpdir(), 'cockpit-agy-title-'));
  let nativeId: string | undefined;
  let text = '';
  let closed: (error: Error) => void = () => {};
  const exited = new Promise<never>((_, reject) => { closed = reject; });
  exited.catch(() => {}); // observed by whichever race is pending; never unhandled

  const client = new AgyAcpClient({
    purpose: 'title', binary, ...(options.args ? { args: options.args } : {}), cwd: scratch, env: agyEnv(),
    onNotification: ({ params }) => {
      if (!nativeId || params.sessionId !== nativeId) return;
      const update = object(params.update);
      if (update.sessionUpdate === 'agent_message_chunk') text += acpContentText(update.content);
    },
    onClosed: (error) => closed(error),
    // A title needs no tools; refuse anything Antigravity asks for.
    onRequest: () => ({ outcome: { outcome: 'cancelled' } }),
  });
  // Cancellation must end every phase at once and take the child down with it.
  const cancelled = new Error('Title suggestion was cancelled');
  let rejectAborted: (error: Error) => void = () => {};
  const aborted = new Promise<never>((_, reject) => { rejectAborted = reject; });
  aborted.catch(() => {});
  const stop = () => { rejectAborted(cancelled); client.dispose(true); };
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  const request = (method: string, params: AcpObject, timeout = REQUEST_TIMEOUT_MS): Promise<AcpObject> => {
    if (signal.aborted) return Promise.reject(cancelled);
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      client.request(method, params), aborted, exited,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Antigravity ACP ${method} timed out`)), timeout); }),
    ]).finally(() => clearTimeout(timer));
  };
  try {
    await request('initialize', {
      protocolVersion: 1, clientInfo: { name: 'cockpit', version: '1' },
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    });
    const opened = await request('session/new', { cwd: scratch, mcpServers: [] });
    nativeId = typeof opened.sessionId === 'string' ? opened.sessionId : undefined;
    if (!nativeId) throw new Error('Antigravity ACP returned no session id');
    const prefs = await readJsonFile<{ agyModels?: Record<string, string> }>(getSessionFilePath(cwd), {});
    const model = prefs.agyModels?.[sessionId];
    // Best effort on both: the session's model if this account still offers it, and the
    // lowest level, since a title needs no deliberation.
    const wants: AgyConfigWant[] = [
      ...(model && model !== AGY_DEFAULT_MODEL ? [{ category: 'model' as const, value: model, required: false, unsupported: '' }] : []),
      { category: 'thought_level', value: 'low', required: false, unsupported: '' },
    ];
    await Effect.runPromise(applyAgyConfig(opened, wants,
      (method, params) => Effect.tryPromise({ try: () => request(method, params), catch: (cause) => cause as Error }),
      nativeId, (message) => new Error(message)));
    const response = await request('session/prompt', { sessionId: nativeId, prompt: [{ type: 'text', text: prompt }] }, PROMPT_TIMEOUT_MS);
    if (response.stopReason === 'refusal') throw new Error('Antigravity refused to suggest a title');
    return text;
  } finally {
    signal.removeEventListener('abort', stop);
    if (nativeId) {
      try { client.notify('session/cancel', { sessionId: nativeId }); } catch { /* already closed */ }
    }
    client.dispose();
    await Promise.race([client.exited, new Promise((resolve) => setTimeout(resolve, 3_000))]);
    client.dispose(true);
    await rm(scratch, { recursive: true, force: true });
    if (nativeId) await removeAgyConversation(nativeId).catch(() => {});
  }
}
