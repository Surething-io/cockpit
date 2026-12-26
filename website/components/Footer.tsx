import Link from 'next/link';
import { getMessages } from '@/content/messages';
import type { Locale } from '@/lib/i18n';
import { Brand } from './Nav';

const repo = 'https://github.com/Surething-io/cockpit';

export function Footer({ locale }: { locale: Locale }) {
  const { nav, hero, footer } = getMessages(locale);
  const base = `/${locale}/`;
  return (
    <footer className="site-footer">
      <div className="site-wrap">
        <div className="footGrid">
          <div>
            <Brand locale={locale} onDark />
            <p>{footer.tagline}</p>
          </div>
          <div>
            <b>{footer.product}</b>
            <Link href={base + '#product'}>{nav.product}</Link>
            <Link href={base + '#engines'}>{nav.engines}</Link>
            <Link href={base + '#install'}>{nav.install}</Link>
            <a href="/try" target="_blank" rel="noopener">
              {hero.tryOnline} ↗
            </a>
          </div>
          <div>
            <b>{footer.resources}</b>
            <Link href={base + 'docs/'}>{nav.docs}</Link>
            <Link href={base + 'blog/'}>{nav.blog}</Link>
            <Link href={base + 'changelog/'}>{nav.changelog}</Link>
            <Link href={base + '#faq'}>{nav.faq}</Link>
          </div>
          <div>
            <b>{footer.community}</b>
            <a href={repo} target="_blank" rel="noreferrer">
              GitHub
            </a>
            <a href={repo + '/issues'} target="_blank" rel="noreferrer">
              Issues
            </a>
            <a href="https://www.npmjs.com/package/@surething/cockpit" target="_blank" rel="noreferrer">
              npm
            </a>
            <a href="https://www.reddit.com/r/opencockpit/" target="_blank" rel="noreferrer">
              Reddit
            </a>
            <a href="https://x.com/yang1365609" target="_blank" rel="noreferrer">
              X / @yang1365609
            </a>
          </div>
        </div>
        <div className="copyright">
          <span>
            © {new Date().getFullYear()} OpenCockpit ·{' '}
            <a href={repo + '/blob/main/LICENSE'} target="_blank" rel="noreferrer">
              {footer.license}
            </a>
          </span>
          <Link href={base + '#home'}>{nav.back} ↑</Link>
        </div>
      </div>
    </footer>
  );
}
