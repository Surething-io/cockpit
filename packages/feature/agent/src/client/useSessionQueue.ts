'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Effect } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { useTranslation } from 'react-i18next';
import { toast, useWebSocket } from '@cockpit/shared-ui';
import { browserUuid } from '@cockpit/shared-utils/browserUuid';
import {
  editChatQueue, enqueueChatMessages, loadChatQueue,
  type ChatQueueEdit, type ChatQueueMessage, type ChatQueueView,
} from './effect/agentClient';
import type { QueuedForm } from './composerCommand';
import type { ImageInfo } from './types';
import { globalStateFeedUrlForPage } from './globalStateFeed';

export interface SessionQueueApi {
  /** Messages still waiting, head first. Empty when there is no queue key yet. */
  items: ChatQueueView['items'];
  paused: ChatQueueView['paused'];
  edit: (edit: ChatQueueEdit) => Promise<void>;
  /** Adopt a view from a response, under the same newest-wins rule as a push. */
  adopt: (view: ChatQueueView) => void;
  /** Re-read the server's queue. */
  reload: () => void;
}

const NO_ITEMS: ChatQueueView['items'] = [];

/** Whether `view` is the queue `key` reaches: under that key, or one the session moved from. */
function reaches(view: ChatQueueView, key: string | null | undefined): boolean {
  return !!key && (view.sessionId === key || (view.aliases ?? []).includes(key));
}

/**
 * Whether `incoming` may replace `current`. Views of one queue only ever move forward
 * (contract C): a GET or POST answer that arrives after a newer push is older, and is
 * dropped. A queue is reached by any key its session ever had (contract D), so a window
 * holding the provisional key of a new chat follows it to the session id. Another
 * session's view is never adopted.
 */
export function acceptQueueView(current: ChatQueueView | null, incoming: ChatQueueView, key: string | null | undefined): boolean {
  if (!reaches(incoming, key)) return false;
  if (!current || !reaches(current, key)) return true;
  return incoming.revision > current.revision;
}

/**
 * The server-side queue `queueKey` reaches (server/sessionQueue.ts), kept live: the
 * session id, or — for a new chat that has none yet — the run id it started under.
 *
 * Read once per session and on every (re)connect of the global-state socket,
 * then follow the `session-queue` pushes — the queue drains on the server while
 * no window is looking, so a reconnect must re-read rather than trust old state.
 */
export function useSessionQueue(queueKey: string | null | undefined, onError: (message: string) => void): SessionQueueApi {
  const [view, setView] = useState<ChatQueueView | null>(null);
  const keyRef = useRef(queueKey);
  keyRef.current = queueKey;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const adopt = useCallback((next: ChatQueueView) => {
    setView((current) => (acceptQueueView(current, next, keyRef.current) ? next : current));
  }, []);

  const reload = useCallback(() => {
    const sid = keyRef.current;
    if (!sid) return;
    void BrowserRuntime.runPromise(loadChatQueue(sid).pipe(
      Effect.tap((next) => Effect.sync(() => adopt(next))),
      Effect.catchAll(() => Effect.void),
    ));
  }, [adopt]);

  useEffect(() => {
    reload();
  }, [queueKey, reload]);

  const onMessage = useCallback((raw: unknown) => {
    const msg = raw as { type?: string; data?: ChatQueueView };
    if (msg.type === 'session-queue' && msg.data) adopt(msg.data);
  }, [adopt]);
  const [url] = useState(globalStateFeedUrlForPage);
  useWebSocket({ url, enabled: !!queueKey, onMessage, onOpen: reload });

  const edit = useCallback(async (change: ChatQueueEdit) => {
    const sid = keyRef.current;
    if (!sid) return;
    await BrowserRuntime.runPromise(editChatQueue(sid, change).pipe(
      Effect.tap((next) => Effect.sync(() => adopt(next))),
      Effect.catchAll((error) => Effect.sync(() => onErrorRef.current(error.message))),
    ));
  }, [adopt]);

  const current = view && reaches(view, queueKey) ? view : null;
  const items = current?.items ?? NO_ITEMS;
  const paused = current?.paused ?? null;
  return useMemo(() => ({ items, paused, edit, adopt, reload }), [items, paused, edit, adopt, reload]);
}

export interface QueuedMessageInput {
  text: string;
  images?: ImageInfo[];
}

interface UseQueuedSendOptions {
  /** The session the queue belongs to; null while a new chat has no id yet. */
  sessionId: string | null | undefined;
  cwd: string | undefined;
  /** Engine + turn params a hand send would carry right now; `planMode` forces plan mode. */
  queuedParams: (planMode?: boolean) => { engine: string; params: Record<string, unknown> };
  /** A single message sent now, with this surface's own composer semantics. */
  sendNow: (text: string, images?: ImageInfo[]) => Promise<void>;
  /** Start a run with `text` and hand the server the rest of the sequence with it. */
  sendWithFollowUps: (text: string, images: ImageInfo[] | undefined, extra: { planMode?: boolean; followUps: ChatQueueMessage[] }) => Promise<void>;
  /** A turn is live for this session (this window's own or one it watches). */
  isBusy: () => boolean;
  /** Key of the live run when the session has no id yet (its provisional run id). */
  liveRunKey: () => string | null;
  /** Run id of the last turn this window launched, live or not. */
  lastLaunchKey: () => string | null;
  /** What a message becomes when it is queued (contract D); omitted = itself. */
  toQueued?: (text: string) => QueuedForm;
  /**
   * Give a single message that was not queued back to the composer, attachments included.
   * The composer has already cleared itself (it clears BEFORE it delivers), so this lands.
   * A group is not handed back: it can be run again from where it came from.
   */
  restoreDraft: (text: string, images?: ImageInfo[]) => void;
}

const asIs = (text: string): QueuedForm => ({ ok: true, text });
const toWire = (images?: ImageInfo[]) => images?.length
  ? { images: images.map((image) => ({ type: 'base64' as const, media_type: image.media_type, data: image.data })) }
  : {};

/**
 * Queue messages to run one after another, each once the previous turn has finished
 * (server/sessionQueue.ts). Shared by the desktop Chat and the /m MobileChat so the
 * two never disagree on how a queue starts.
 *
 * Nothing waits in the page (contract A):
 *  - session idle, nothing queued: a single message is just a send; several go out as
 *    ONE dispatch, the first starting the run and the rest attached to it on the server;
 *  - otherwise: one enqueue, addressed by the session id or, before a new session has
 *    one, by the live run's provisional id. The server moves them along on rekey.
 * Every message gets its id and its turn params here, at the moment it is queued.
 */
export function useQueuedSend(options: UseQueuedSendOptions) {
  const { t } = useTranslation();
  const onError = useCallback((message: string) => toast(message, 'error'), []);
  // A new chat has no session id until its engine reveals one — and never gets one if its
  // first turn fails. Its queue is reached by the run id it started under meanwhile
  // (contract D); the server lists that id as an alias once the session id exists.
  const [provisionalKey, setProvisionalKey] = useState<string | null>(null);
  useEffect(() => { setProvisionalKey(null); }, [options.sessionId]);
  const queue = useSessionQueue(options.sessionId || provisionalKey, onError);
  const queueRef = useRef(queue);
  queueRef.current = queue;
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const tRef = useRef(t);
  tRef.current = t;

  const queueMessages = useCallback(async (messages: QueuedMessageInput[]) => {
    const o = optionsRef.current;
    const tr = tRef.current;
    const wanted = messages.filter((message) => message.text.trim() || message.images?.length);
    if (wanted.length === 0) return;
    const busy = o.isBusy();
    const waiting = queueRef.current.items.length > 0 || !!queueRef.current.paused;
    const handBack = () => { if (wanted.length === 1) o.restoreDraft(wanted[0].text, wanted[0].images); };

    if (!busy && !waiting && wanted.length === 1) {
      await o.sendNow(wanted[0].text, wanted[0].images);
      return;
    }

    const forms = wanted.map((message) => (o.toQueued ?? asIs)(message.text));
    const refused = forms.find((form): form is Extract<QueuedForm, { ok: false }> => !form.ok);
    if (refused) {
      handBack();
      toast(tr(refused.reason === 'bash' ? 'chat.queueRefusedBash' : 'chat.queueRefusedPlanToggle'), 'error');
      return;
    }
    const items: ChatQueueMessage[] = wanted.map((message, i) => {
      const form = forms[i] as Extract<QueuedForm, { ok: true }>;
      const { engine, params } = o.queuedParams(form.planMode);
      return { id: browserUuid(), text: form.text, engine, params, ...toWire(message.images) };
    });

    if (!busy && !waiting) {
      const [first, ...followUps] = items;
      const firstForm = forms[0] as Extract<QueuedForm, { ok: true }>;
      await o.sendWithFollowUps(first.text, wanted[0].images, { planMode: firstForm.planMode, followUps });
      if (!o.sessionId) setProvisionalKey(o.lastLaunchKey());
      return;
    }

    const key = o.sessionId || o.liveRunKey();
    if (!key) {
      handBack();
      toast(tr('chat.queueNotReady'), 'error');
      return;
    }
    const exit = await BrowserRuntime.runPromiseExit(enqueueChatMessages(key, o.cwd, items, busy));
    if (!o.sessionId) setProvisionalKey(key);
    if (exit._tag === 'Success') {
      queueRef.current.adopt(exit.value);
      return;
    }
    const failure = exit.cause._tag === 'Fail' ? exit.cause.error : null;
    if (failure?.refused) {
      // The server answered and did not take it: nothing was queued, give it back.
      handBack();
      toast(`${tr('chat.queueFailed')}: ${failure.message}`, 'error');
    } else {
      // Unknown — it may have been queued. Never hand the text back (a resend would be a
      // second copy); show what the server has instead.
      toast(tr('chat.queueUnconfirmed'), 'error');
      queueRef.current.reload();
    }
  }, []);

  return { queue, queueMessages };
}
