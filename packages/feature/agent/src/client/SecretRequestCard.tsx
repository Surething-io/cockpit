'use client';

/**
 * Inline card for a `cockpit secret` request (see server/secretRequests.ts).
 *
 * Shown inside the assistant bubble on desktop and /m alike. The value lives only
 * in this component's state until it is posted to /api/secret/answer; it is never
 * put into the message list. The calling command line is shown because that is
 * where the value goes — it is the user's cue to decline a call that would print
 * or store it.
 */
import { memo, useCallback, useState, type FormEvent } from 'react';
import { Eye, EyeOff, KeyRound } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Exit } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { toast } from '@cockpit/shared-ui';
import { answerSecretRequest } from './effect/agentClient';
import type { SecretRequest } from './types';

export const SecretRequestCard = memo(function SecretRequestCard({ request, caller }: {
  request: SecretRequest;
  /** Board cards only: who asked from outside Cockpit (ExternalSecretCards). */
  caller?: string;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState('');
  const [sending, setSending] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const toggleRevealed = useCallback(() => setRevealed((v) => !v), []);

  const send = useCallback((answer: string | null) => {
    setSending(true);
    void BrowserRuntime.runPromiseExit(answerSecretRequest(request.id, answer)).then((exit) => {
      setSending(false);
      // Cleared either way: a rejected value must not sit in the DOM.
      setValue('');
      setRevealed(false);
      if (Exit.isFailure(exit)) toast(t('chat.secretFailed'), 'error');
    });
  }, [request.id, t]);

  const onSubmit = useCallback((e: FormEvent) => {
    e.preventDefault();
    if (value) send(value);
  }, [send, value]);
  const onCancel = useCallback(() => send(null), [send]);

  const pending = request.status === 'pending';
  const statusLabel = request.status === 'submitted' ? t('chat.secretSubmitted')
    : request.status === 'cancelled' ? t('chat.secretCancelled')
      : request.status === 'expired' ? t('chat.secretExpired') : null;

  return (
    <div className="mt-2 border border-amber-9/40 rounded-lg overflow-hidden">
      <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-border bg-amber-9/10">
        <KeyRound className="w-3.5 h-3.5 text-amber-11 flex-shrink-0" />
        <span className="text-xs font-medium text-foreground">{caller ? t('chat.secretExternalTitle') : t('chat.secretTitle')}</span>
        {statusLabel && <span className="ml-auto text-caption text-muted-foreground">{statusLabel}</span>}
      </div>
      <div className="px-3 py-2 space-y-2">
        {caller && (
          <div className="text-caption text-amber-11 font-medium break-all">{t('chat.secretExternalCaller', { caller })}</div>
        )}
        <div className="text-sm text-foreground break-words">{request.prompt}</div>
        {request.command && (
          <div>
            <div className="text-caption text-muted-foreground mb-0.5">{t('chat.secretCommandLabel')}</div>
            <code className="block text-caption font-mono bg-secondary rounded px-2 py-1 whitespace-pre-wrap break-all">{request.command}</code>
          </div>
        )}
        {pending && (
          <form onSubmit={onSubmit} className="flex items-center gap-2">
            {/* text-base below sm keeps iOS Safari from zooming the page on focus (/m). */}
            <div className="relative flex-1 min-w-0">
              <input
                type={revealed ? 'text' : 'password'}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                autoComplete="off"
                autoFocus
                value={value}
                disabled={sending}
                onChange={(e) => setValue(e.target.value)}
                placeholder={t('chat.secretPlaceholder')}
                className="w-full rounded-md border border-border bg-background pl-2 pr-8 py-1 text-base sm:text-sm focus:outline-none focus:ring-1 focus:ring-brand"
              />
              <button
                type="button"
                onClick={toggleRevealed}
                disabled={sending}
                aria-label={revealed ? t('chat.secretHide') : t('chat.secretShow')}
                title={revealed ? t('chat.secretHide') : t('chat.secretShow')}
                className="absolute right-1 top-1/2 -translate-y-1/2 p-1 rounded text-muted-foreground hover:text-foreground disabled:opacity-50"
              >
                {revealed ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              </button>
            </div>
            <button
              type="submit"
              disabled={sending || !value}
              className="px-3 py-1 rounded-md bg-brand text-white text-xs font-medium hover:bg-brand/90 disabled:opacity-50 disabled:cursor-not-allowed flex-shrink-0"
            >
              {t('chat.secretSubmit')}
            </button>
            <button
              type="button"
              onClick={onCancel}
              disabled={sending}
              className="px-2 py-1 rounded-md text-xs text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-50 flex-shrink-0"
            >
              {t('chat.secretCancel')}
            </button>
          </form>
        )}
      </div>
    </div>
  );
});
