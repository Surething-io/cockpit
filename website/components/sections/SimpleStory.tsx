'use client';

import Image from 'next/image';
import Link from 'next/link';
import { useState, useSyncExternalStore } from 'react';
import type { Messages } from '@/content/messages';
import type { Locale } from '@/lib/i18n';
import { INSTALL_COMMAND, INSTALL_DESKTOP, INSTALL_PACKAGE } from '@/content/install';
import { CopyableCommand } from '../CopyableCommand';
import { HeroImage } from '../HeroImage';
import { SiteIcon } from '../SiteIcon';

// Keep a single history entry while comparing engines. Back from the docs
// and a reload both restore the selected guide, including on a static export.
function subscribeEngine(sync: () => void) {
  window.addEventListener('popstate', sync);
  window.addEventListener('enginechange', sync);
  return () => {
    window.removeEventListener('popstate', sync);
    window.removeEventListener('enginechange', sync);
  };
}

function selectEngine(name: string) {
  const url = new URL(location.href);
  url.searchParams.set('engine', name);
  url.hash = 'engines';
  history.replaceState(null, '', url);
  window.dispatchEvent(new Event('enginechange'));
}

export function SimpleStory({
  home,
  locale,
  faqTitle,
}: {
  home: Messages['home'];
  locale: Locale;
  faqTitle: string;
}) {
  const { engines, local } = home;
  const selection = useSyncExternalStore(
    subscribeEngine,
    () => new URLSearchParams(location.search).get('engine'),
    () => null,
  );
  const engine = engines.items.find(({ name, id }) => name === selection || id === selection) ?? engines.items[0];
  const chapter = engine.name === 'Grok' ? 'grok-build' : engine.name.toLowerCase();
  const [desktop, setDesktop] = useState(false);
  const docs = `/${locale}/docs`;
  return (
    <>
      <section id="engines" className="home-section">
        <div className="site-wrap">
          <div className="heading">
            <div className="eyebrow">ENGINES</div>
            <h2>{engines.headline}</h2>
            <p>{engines.desc}</p>
          </div>
          <div id="logos">
            {engines.items.map(({ name, id }) => (
              <button key={name} aria-pressed={engine.name === name} onClick={() => selectEngine(id ?? name)}>
                <Image src={`/agent-icons/${id ?? name.toLowerCase()}.svg`} alt="" width={39} height={39} />
                {name}
              </button>
            ))}
          </div>
          <div id="access" aria-live="polite">
            {engine.hint}
            <Link className="guide" href={`${docs}/agent/engines/#${chapter}`}>
              {engines.guide}
              <SiteIcon name="next" />
            </Link>
          </div>
        </div>
      </section>
      <section id="install" className="home-section">
        <HeroImage name="orbit" lazy />
        <div className="site-wrap">
          <div>
            <div className="eyebrow">GET STARTED</div>
            <h2>{local.headline}</h2>
            <p>
              {desktop ? local.appPlatforms : local.platforms}
              <br />
              {local.requires}
            </p>
            <Link className="guide" href={`${docs}/get-started/${desktop ? 'desktop-app' : 'quickstart'}/`}>
              {local.guide}
              <SiteIcon name="next" />
            </Link>
            <br />
            <Link className="guide" href={`${docs}/get-started/phone-app/`}>
              {local.phone}
              <SiteIcon name="next" />
            </Link>
          </div>
          <div className="installBox">
            <div className="options">
              <button aria-pressed={!desktop} onClick={() => setDesktop(false)}>
                {local.browser}
              </button>
              <button aria-pressed={desktop} onClick={() => setDesktop(true)}>
                {local.desktop}
              </button>
            </div>
            {desktop ? (
              <>
                <p>{local.packageStep}</p>
                <CopyableCommand command={INSTALL_PACKAGE} labels={home.copy} context={local.packageStep} />
                <p>{local.appStep}</p>
                <CopyableCommand command={INSTALL_DESKTOP} labels={home.copy} context={local.appStep} />
              </>
            ) : (
              <>
                <p>{local.start}</p>
                <CopyableCommand key="browser" command={INSTALL_COMMAND} labels={home.copy} />
              </>
            )}
          </div>
        </div>
      </section>
      <section id="faq" className="site-wrap home-section">
        <div>
          <div className="eyebrow">FAQ</div>
          <h2>{faqTitle}</h2>
          <Link href={`${docs}/reference/faq/`} className="guide">
            {home.more}
            <SiteIcon name="next" />
          </Link>
        </div>
        <div>
          {home.faq.map(({ question, answer, doc, link }, i) => (
            <details key={question} open={i === 0}>
              <summary>{question}</summary>
              <p>
                {answer}
                {doc && (
                  <>
                    {' '}
                    <Link href={`${docs}/${doc}/`}>{link}</Link>
                  </>
                )}
              </p>
            </details>
          ))}
        </div>
      </section>
    </>
  );
}
