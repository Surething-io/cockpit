'use client';

import { useTranslation } from 'react-i18next';
import { Moon, Sun } from 'lucide-react';
import { Button, useTheme } from '@cockpit/shared-ui';
import { Overview } from './Overview';
import { PROTOTYPES } from './prototypes';

/** Dev-only page: the component overview, or one prototype. */
export function UiLab({ prototype, phone }: { prototype?: string; phone: boolean }) {
  const zh = useTranslation().i18n.language.startsWith('zh');
  const { resolvedTheme, setTheme } = useTheme();
  const current = PROTOTYPES.find((p) => p.slug === prototype);
  // A frame of its own, so viewport units, breakpoints and overlays use the phone's width.
  if (phone) {
    return (
      <main className="flex h-dvh items-center justify-center overflow-auto bg-muted p-4">
        <iframe title="Phone width" src={current ? `/ui-lab?p=${current.slug}` : '/ui-lab'} className="h-[844px] max-h-full w-[390px] rounded-xl border border-border bg-background" />
      </main>
    );
  }
  const link = 'text-caption text-brand underline-offset-2 hover:underline';
  return (
    // relative: a visually hidden input would otherwise stretch the document, and a #hash scroll it away.
    <main className="relative h-dvh overflow-y-auto bg-background text-foreground">
      <header className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
        <h1 className="min-w-0 flex-1 text-heading font-medium">{current?.title ?? (zh ? '组件总览' : 'Component overview')}</h1>
        {current && <a href="/ui-lab" className={link}>{zh ? '返回总览' : 'All components'}</a>}
        <a href={current ? `/ui-lab?p=${current.slug}&phone=1` : '/ui-lab?phone=1'} className={link}>{zh ? '手机宽度' : 'Phone width'}</a>
        <Button size="sm" icon={resolvedTheme === 'dark' ? <Sun aria-hidden className="h-3.5 w-3.5" /> : <Moon aria-hidden className="h-3.5 w-3.5" />}
          onClick={() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark')}>{resolvedTheme === 'dark' ? (zh ? '浅色' : 'Light theme') : (zh ? '深色' : 'Dark theme')}</Button>
      </header>
      {current ? <div className="mx-auto max-w-4xl px-4 py-6"><current.Component /></div> : <Overview zh={zh} />}
    </main>
  );
}
