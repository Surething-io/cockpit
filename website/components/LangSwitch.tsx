'use client';

import { usePathname, useRouter } from 'next/navigation';
import type { Locale } from '@/lib/i18n';

export function LangSwitch({ locale }: { locale: Locale }) {
  const router = useRouter();
  const pathname = usePathname();

  function switchTo(target: Locale) {
    if (target === locale) return;
    // Persist preference so future visits to / respect this choice — the edge
    // Function in `functions/index.ts` reads this cookie before Accept-Language.
    document.cookie = `lang_pref=${target}; path=/; max-age=31536000; SameSite=Lax`;

    // Swap the leading /<locale>/ segment in the current path
    const segments = pathname.split('/').filter(Boolean);
    if (segments[0] === 'en' || segments[0] === 'zh') {
      segments[0] = target;
    } else {
      segments.unshift(target);
    }
    router.push('/' + segments.join('/') + '/' + (segments.length === 1 ? window.location.search + window.location.hash : ''));
  }

  const target = locale === 'zh' ? 'en' : 'zh';
  return (
    <button
      type="button"
      lang={target}
      onClick={() => switchTo(target)}
      className="min-h-11 min-w-11 text-sm hover:text-brand"
    >
      {target === 'en' ? 'EN' : '中文'}
    </button>
  );
}
