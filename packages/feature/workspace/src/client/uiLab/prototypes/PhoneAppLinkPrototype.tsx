'use client';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy, ExternalLink, QrCode, Smartphone } from 'lucide-react';
import { Button, toast } from '@cockpit/shared-ui';
import { NewMark } from '../NewMark';

/**
 * Open on phone, in the top bar: under the code there is now the way to the app that scans it. A
 * link, not a second code: two codes side by side get mixed up, and this one signs in.
 */
export function PhoneAppLinkPrototype() {
  const { t, i18n } = useTranslation();
  const l = (cn: string, en: string) => (i18n.language.startsWith('zh') ? cn : en);
  const [failed, setFailed] = useState(false);
  return (
    <div className="flex flex-col gap-4">
      <div><Button size="sm" onClick={() => setFailed(!failed)}>{failed ? l('二维码正常', 'The code works') : l('二维码生成失败', 'The code fails')}</Button></div>
      <div className="flex h-[440px] items-start justify-end rounded-lg border border-border bg-background p-3">
        <div className="relative">
          <span className="flex rounded-lg bg-active p-2"><QrCode aria-hidden className="h-5 w-5" /></span>
          <div className="absolute right-0 top-full mt-1 w-60 rounded-lg border border-border bg-popover p-3 shadow-lv2">
            <div className="flex aspect-square w-full items-center justify-center rounded-md bg-muted text-caption text-muted-foreground">
              {failed ? t('tabManagerTopBar.phoneQrFailed') : <QrCode aria-hidden className="h-40 w-40" />}
            </div>
            <p className="mt-2 text-center text-caption">{t('tabManagerTopBar.phoneQrSessionHint')}</p>
            {!failed && (
              <>
                <button type="button" className="mx-auto mt-2 flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-caption hover:bg-hover"><Copy aria-hidden className="h-3.5 w-3.5" />{t('tabManagerTopBar.phoneQrCopyLink')}</button>
                <p className="mt-1 text-center text-caption text-muted-foreground">{t('tabManagerTopBar.phoneQrTokenWarning')}</p>
              </>
            )}
            <div className="-mx-3 -mb-3 mt-3 border-t border-border p-1">
              <button type="button" onClick={() => toast(l('（原型：在浏览器打开官网的「手机 App」页）', '(Prototype: opens the Phone App page of the website)'))} className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-caption text-brand hover:bg-hover">
                <Smartphone aria-hidden className="h-4 w-4 flex-shrink-0" />
                <span className="min-w-0 flex-1">{l('安装 Android App', 'Get the Android app')}</span>
                <NewMark />
                <ExternalLink aria-hidden className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
