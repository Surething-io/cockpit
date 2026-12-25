'use client';

import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CircleAlert } from 'lucide-react';
import { Button } from './Button';

/**
 * Nothing to show, and that is not an error. Say which case it is: first use (what will be
 * here + create), no match (the query + clear search), filtered out (+ clear filters), no
 * access (what, and who can grant it). A failed load is ErrorNotice, never this.
 */
export function EmptyState({ icon, title, description, action, className = '' }: {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`flex flex-col items-center justify-center gap-2 px-4 py-8 text-center ${className}`}>
      {icon && <div aria-hidden className="text-foreground-faint">{icon}</div>}
      <p className="max-w-full wrap-anywhere text-body text-foreground">{title}</p>
      {description && <p className="max-w-sm wrap-anywhere text-caption text-muted-foreground">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

/** Something failed: what, and what to do about it. `detail` is for the cause, in plain words. */
export function ErrorNotice({ title, detail, onRetry, retrying = false, className = '' }: {
  title: ReactNode;
  detail?: ReactNode;
  onRetry?: () => void;
  retrying?: boolean;
  className?: string;
}) {
  const { t } = useTranslation();
  return (
    <div role="alert" className={`flex items-start gap-2 rounded-md border border-red-9/30 bg-red-9/10 px-3 py-2 ${className}`}>
      <CircleAlert aria-hidden className="mt-0.5 h-4 w-4 flex-shrink-0 text-red-11" />
      <div className="min-w-0 flex-1">
        <p className="wrap-anywhere text-body text-foreground">{title}</p>
        {detail && <p className="mt-0.5 wrap-anywhere text-caption text-muted-foreground">{detail}</p>}
      </div>
      {onRetry && <Button size="sm" onClick={onRetry} pending={retrying}>{t('common.retry')}</Button>}
    </div>
  );
}
