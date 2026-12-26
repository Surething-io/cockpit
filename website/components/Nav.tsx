import Link from 'next/link';
import Image from 'next/image';
import { getMessages } from '@/content/messages';
import type { Locale } from '@/lib/i18n';
import { LangSwitch } from './LangSwitch';
import { MobileMenu, DesktopLinks } from './MobileMenu';
import { SiteIcon } from './SiteIcon';

const GITHUB_URL = 'https://github.com/Surething-io/cockpit';

export function Brand({ locale, onDark = false }: { locale: Locale; onDark?: boolean }) {
  return (
    <Link href={`/${locale}/`} className="site-brand">
      <Image
        src={onDark ? '/brand/opencockpit-dark.svg' : '/brand/opencockpit-web.svg'}
        alt="OpenCockpit"
        width={758}
        height={110}
        loading={onDark ? 'lazy' : 'eager'}
      />
    </Link>
  );
}

export function Nav({ locale }: { locale: Locale }) {
  const t = getMessages(locale);
  const base = `/${locale}/`;
  const links = [
    { href: base, label: t.nav.home },
    { href: base + '#product', label: t.nav.product },
    { href: base + '#engines', label: t.nav.engines },
    { href: base + 'docs/', label: t.nav.docs },
    { href: base + 'blog/', label: t.nav.blog },
    { href: base + 'changelog/', label: t.nav.changelog },
    { href: base + '#faq', label: t.nav.faq },
  ];
  return (
    <header className="site-header">
      <div className="site-wrap bar">
        <Brand locale={locale} />
        <DesktopLinks links={links} />
        <div className="tools">
          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noreferrer"
            aria-label={t.nav.github}
            className="hidden size-11 place-items-center min-[541px]:grid"
          >
            <svg width="21" height="21" viewBox="0 0 24 24" fill="currentColor">
              <path d="M12 .6a11.7 11.7 0 0 0-3.7 22.8c.6.1.8-.24.8-.56v-2.2c-3.25.7-3.94-1.39-3.94-1.39-.53-1.35-1.3-1.71-1.3-1.71-1.06-.72.08-.71.08-.71 1.17.08 1.79 1.2 1.79 1.2 1.04 1.8 2.74 1.28 3.41.98.1-.75.41-1.27.75-1.56-2.6-.3-5.33-1.3-5.33-5.8 0-1.28.46-2.32 1.2-3.14-.11-.3-.51-1.48.12-3.1 0 0 .98-.32 3.22 1.2 1.9-.51 3.95-.51 5.86 0 2.23-1.52 3.21-1.2 3.21-1.2.64 1.62.24 2.8.12 3.1.75.82 1.21 1.86 1.21 3.14 0 4.52-2.75 5.5-5.36 5.79.42.36.8 1.08.8 2.18v3.22c0 .32.2.67.81.56A11.7 11.7 0 0 0 12 .6Z" />
            </svg>
          </a>
          <div className="hidden min-[541px]:block">
            <LangSwitch locale={locale} />
          </div>
          <a className="site-btn" href="/try" target="_blank" rel="noopener">
            {t.hero.tryOnline}
            <SiteIcon name="arrow" />
          </a>
          <MobileMenu
            className="min-[1121px]:hidden"
            links={[...links, { href: GITHUB_URL, label: t.nav.github, external: true }]}
            locale={locale}
            xUrl="https://x.com/yang1365609"
          />
        </div>
      </div>
    </header>
  );
}
