'use client';

/**
 * One request an agent is waiting on: a password field (`cockpit secret`), a
 * question (`cockpit ask`) or a command to approve (`--confirm`).
 *
 * Unlike the secret card nothing here takes focus by itself: the card can appear
 * while the user is typing a message, and their Enter must not answer it.
 */
import { memo, useCallback, useState, type FormEvent } from 'react';
import { MessageCircleQuestion, ShieldQuestion } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Exit } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { toast } from '@cockpit/shared-ui';
import { CONFIRMED } from '../shared/userQuestion';
import { answerSecretRequest } from './effect/agentClient';
import { MachineRequestCard } from './MachineRequestCard';
import { SecretRequestCard } from './SecretRequestCard';
import type { SecretRequest } from './types';

const PRIMARY = 'px-3 py-1 rounded-md bg-brand text-white text-xs font-medium hover:bg-brand/90 disabled:opacity-50 disabled:cursor-not-allowed flex-shrink-0';
const QUIET = 'px-2 py-1 rounded-md text-xs text-muted-foreground hover:bg-hover hover:text-foreground disabled:opacity-50 flex-shrink-0';
const TIER_LABEL: Record<string, string> = { destroy: 'chat.askTierDestroy', work: 'chat.askTierWork', page: 'chat.askTierPage' };

const QuestionCard = memo(function QuestionCard({ request, caller }: { request: SecretRequest; caller?: string }) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const { options = [], detail, confirm, tier } = request.question ?? {};

  const send = useCallback((answer: string | null) => {
    setSending(true);
    void BrowserRuntime.runPromiseExit(answerSecretRequest(request.id, answer)).then((exit) => {
      setSending(false);
      if (Exit.isFailure(exit)) toast(t('chat.secretFailed'), 'error');
    });
  }, [request.id, t]);
  const onSubmit = useCallback((e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) send(text.trim());
  }, [send, text]);

  const pending = request.status === 'pending';
  const statusLabel = request.status === 'submitted' ? t(confirm ? 'chat.askApproved' : 'chat.askAnswered')
    : request.status === 'cancelled' ? t('chat.secretCancelled')
      : request.status === 'expired' ? t('chat.secretExpired') : null;
  const Icon = confirm ? ShieldQuestion : MessageCircleQuestion;

  return (
    <div className="mt-2 border border-brand/40 rounded-lg overflow-hidden">
      <div className="flex items-center gap-1.5 px-3 py-1.5 border-b border-border bg-brand/10">
        <Icon className="w-3.5 h-3.5 text-brand flex-shrink-0" />
        <span className="text-xs font-medium text-foreground">{t(confirm ? 'chat.askConfirmTitle' : 'chat.askTitle')}</span>
        {statusLabel && <span className="ml-auto text-caption text-muted-foreground">{statusLabel}</span>}
      </div>
      <div className="px-3 py-2 space-y-2 max-h-[60dvh] overflow-y-auto">
        {caller && (
          <div className="text-caption text-amber-11 font-medium break-all">{t('chat.secretExternalCaller', { caller })}</div>
        )}
        <div className="text-sm text-foreground break-words whitespace-pre-wrap">{request.prompt}</div>
        {detail && <div className="text-xs text-muted-foreground break-words whitespace-pre-wrap">{detail}</div>}
        {confirm && request.command && (
          <code className="block text-caption font-mono bg-secondary rounded px-2 py-1 whitespace-pre-wrap break-all">{request.command}</code>
        )}
        {tier && TIER_LABEL[tier] && <div className="text-caption text-amber-11">{t(TIER_LABEL[tier])}</div>}
        {request.answer && !confirm && (
          <div className="text-xs text-foreground break-words whitespace-pre-wrap">{t('chat.askYourAnswer', { answer: request.answer })}</div>
        )}
        {pending && confirm && (
          <div className="flex items-center gap-2">
            <button type="button" disabled={sending} onClick={() => send(CONFIRMED)} className={PRIMARY}>{t('chat.askApprove')}</button>
            <button type="button" disabled={sending} onClick={() => send(null)} className={QUIET}>{t('chat.secretCancel')}</button>
          </div>
        )}
        {pending && !confirm && (
          <>
            {options.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {options.map((option) => (
                  <button
                    key={option}
                    type="button"
                    disabled={sending}
                    onClick={() => send(option)}
                    className="px-3 py-1 rounded-md border border-brand/40 text-xs text-foreground text-left break-words hover:bg-brand/10 disabled:opacity-50"
                  >
                    {option}
                  </button>
                ))}
              </div>
            )}
            <form onSubmit={onSubmit} className="flex items-center gap-2">
              {/* text-base below sm keeps iOS Safari from zooming the page on focus (/m). */}
              <input
                type="text"
                value={text}
                disabled={sending}
                onChange={(e) => setText(e.target.value)}
                placeholder={t(options.length ? 'chat.askOtherPlaceholder' : 'chat.askPlaceholder')}
                className="flex-1 min-w-0 rounded-md border border-border bg-background px-2 py-1 text-base sm:text-sm focus:outline-none focus:ring-1 focus:ring-brand"
              />
              <button type="submit" disabled={sending || !text.trim()} className={PRIMARY}>{t('chat.secretSubmit')}</button>
              <button type="button" disabled={sending} onClick={() => send(null)} className={QUIET}>{t('chat.askSkip')}</button>
            </form>
          </>
        )}
      </div>
    </div>
  );
});

export const UserRequestCard = memo(function UserRequestCard({ request, caller }: {
  request: SecretRequest;
  /** Board cards only: who asked from outside Cockpit (ExternalSecretCards). */
  caller?: string;
}) {
  const machine = request.question?.machine;
  if (machine) return <MachineRequestCard request={request} machine={machine} />;
  return request.question
    ? <QuestionCard request={request} caller={caller} />
    : <SecretRequestCard request={request} caller={caller} />;
});
