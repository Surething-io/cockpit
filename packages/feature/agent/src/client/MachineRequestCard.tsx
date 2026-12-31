'use client';

/**
 * May this session use another computer (`cockpit --on`, PDR-0016)? The answer holds for the
 * session. Only the desktop app is signed in to the other computer, so only there can it be
 * allowed.
 */
import { memo, useCallback, useEffect, useState } from 'react';
import { ShieldQuestion } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Exit } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { Button, ErrorNotice, toast } from '@cockpit/shared-ui';
import { answerSecretRequest } from './effect/agentClient';
import { allowMachine, canAllowMachine, type AllowMachineResult } from './effect/desktopBridge';
import type { SecretRequest } from './types';

const PROBLEM: Partial<Record<AllowMachineResult, string>> = {
  unknown: 'chat.machineUnknown',
  offline: 'chat.machineOffline',
  outdated: 'chat.machineOutdated',
  unreachable: 'chat.machineUnreachable',
  failed: 'chat.machineFailed',
};

export const MachineRequestCard = memo(function MachineRequestCard({ request, machine }: {
  request: SecretRequest;
  machine: { id: string; name: string; address: string };
}) {
  const { t } = useTranslation();
  const [inApp, setInApp] = useState(false);
  const [allowing, setAllowing] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();
  useEffect(() => setInApp(canAllowMachine()), []);

  const allow = useCallback(() => {
    setAllowing(true);
    setProblem(undefined);
    void BrowserRuntime.runPromiseExit(allowMachine(request.id, machine.id)).then((exit) => {
      setAllowing(false);
      setProblem(PROBLEM[Exit.isSuccess(exit) ? exit.value : 'failed']);
    });
  }, [request.id, machine.id]);
  const deny = useCallback(() => {
    void BrowserRuntime.runPromiseExit(answerSecretRequest(request.id, null)).then((exit) => {
      if (Exit.isFailure(exit)) toast(t('chat.secretFailed'), 'error');
    });
  }, [request.id, t]);

  const status = request.status === 'submitted' ? t('chat.machineAllowed')
    : request.status === 'cancelled' ? t('chat.machineDenied')
      : request.status === 'expired' ? t('chat.secretExpired') : '';
  return (
    <section aria-label={t('chat.machineTitle', { name: machine.name })} className="mt-2 overflow-hidden rounded-lg border border-brand/40">
      <div className="flex items-center gap-1.5 border-b border-border bg-brand/10 px-3 py-1.5">
        <ShieldQuestion aria-hidden className="h-3.5 w-3.5 flex-shrink-0 text-brand" />
        <h3 className="min-w-0 wrap-anywhere text-caption font-medium">{t('chat.machineTitle', { name: machine.name })}</h3>
        <span role="status" className="ml-auto flex-shrink-0 text-caption text-muted-foreground">{status}</span>
      </div>
      {request.status === 'pending' && (
        <div className="flex flex-col gap-2 px-3 py-2">
          {/* The name is the user's own; the address shows which computer it really is. */}
          <p className="wrap-anywhere text-caption text-muted-foreground">{machine.address}</p>
          <p className="text-body">{t('chat.machineDetail')}</p>
          {problem && <ErrorNotice title={t(problem, { name: machine.name })} />}
          {!inApp && <p className="text-caption text-amber-11">{t('chat.machineOnlyInApp')}</p>}
          <div className="flex gap-2">
            {inApp && <Button size="sm" variant="primary" pending={allowing} onClick={allow}>{t('chat.machineAllow')}</Button>}
            <Button size="sm" disabled={allowing} onClick={deny}>{t('chat.machineDeny')}</Button>
          </div>
        </div>
      )}
    </section>
  );
});
