'use client';

/**
 * Board cards for `cockpit secret` and `cockpit ask` requests from callers outside any Cockpit
 * run (server/secretRequests.ts, PDR-0004): an agent in another terminal, an
 * editor, a script. Shown on desktop and /m alike — this is mounted once in the
 * root Providers.
 *
 * The card leads with who asked, because nothing ties it to a session the user
 * is watching: any process on this machine can call `cockpit secret`, so the
 * caller and the command line are the user's only cues to decline.
 *
 * The list comes from GET /api/secret/pending, fetched on connect and on every
 * `secret-requests-changed` nudge — the nudge carries no data, so a reconnect
 * or a late-opened page converges on the same list.
 *
 * Mounted in every frame (each project pane is an iframe running Cockpit), so it
 * renders only in the top window — see the note in workspace Providers.
 */
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Exit } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { useWebSocket } from '@cockpit/shared-ui';
import { loadExternalSecrets, type ExternalSecretCard } from './effect/agentClient';
import { GLOBAL_STATE_FEED_URL, MOBILE_GLOBAL_STATE_FEED_URL } from './globalStateFeed';
import { UserRequestCard } from './UserRequestCard';
import type { SecretRequest } from './types';

const ExternalSecretRow = memo(function ExternalSecretRow({ card }: { card: ExternalSecretCard }) {
  const request = useMemo<SecretRequest>(
    () => ({ id: card.id, prompt: card.prompt, command: card.command, question: card.question, status: 'pending' }),
    [card.id, card.prompt, card.command, card.question],
  );
  return (
    <div className="rounded-lg bg-card shadow-lg">
      <UserRequestCard request={request} caller={card.caller} />
    </div>
  );
});

export function ExternalSecretCards() {
  const [isTop, setIsTop] = useState(false);
  const [isMobile, setIsMobile] = useState(false);
  const [cards, setCards] = useState<ExternalSecretCard[]>([]);

  useEffect(() => {
    setIsTop(window.self === window.top);
    setIsMobile(window.location.pathname === '/m' || window.location.pathname.startsWith('/m/'));
  }, []);

  const refresh = useCallback(() => {
    void BrowserRuntime.runPromiseExit(loadExternalSecrets()).then((exit) => {
      if (Exit.isSuccess(exit)) setCards(exit.value);
    });
  }, []);

  const onMessage = useCallback((raw: unknown) => {
    if ((raw as { type?: string })?.type === 'secret-requests-changed') refresh();
  }, [refresh]);

  // /m already holds the limited feed; share that connection rather than open a
  // second one over the phone link.
  useWebSocket({
    url: isMobile ? MOBILE_GLOBAL_STATE_FEED_URL : GLOBAL_STATE_FEED_URL,
    enabled: isTop,
    onMessage,
    onOpen: refresh,
  });

  if (!isTop || cards.length === 0) return null;
  return (
    // Top centre on desktop (the top-right corner belongs to UpdateProgressCard),
    // full width on a phone. Outside the panels, like every fixed overlay here.
    <div className="fixed z-[110] top-2 left-2 right-2 sm:top-4 sm:left-1/2 sm:right-auto sm:-translate-x-1/2 sm:w-96 space-y-2">
      {cards.map((card) => <ExternalSecretRow key={card.id} card={card} />)}
    </div>
  );
}
