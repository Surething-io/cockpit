'use client';

import Image from 'next/image';
import Link from 'next/link';
import { type MouseEvent, useCallback, useEffect, useRef, useState } from 'react';
import type { Messages } from '@/content/messages';
import type { Locale } from '@/lib/i18n';
import tour from '@/content/tour-frames.json';
import { HeroImage } from '../HeroImage';
import { HeroTour } from '../HeroTour';
import { SiteIcon } from '../SiteIcon';

type Props = { home: Messages['home']; locale: Locale };

export function Hero({ home, locale }: Props) {
  const preview = useRef<HTMLButtonElement>(null);
  const [showPreview, setShowPreview] = useState(false);
  // Native lazy loading reaches well past the fold on a fast connection.
  // Reserve the screenshot's space but keep its bytes out of the hero load.
  useEffect(() => {
    const node = preview.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        setShowPreview(true);
        observer.disconnect();
      },
      { rootMargin: '48px 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const dialog = useRef<HTMLDialogElement>(null);
  const [start, setStart] = useState<{ index: number; preview: boolean } | null>(null);
  const [active, setActive] = useState(0);
  const [expanded, setExpanded] = useState(true);
  const frame = tour.frames.findIndex((f) => f.id === home.features[active].frame);
  const screenshot = (
    <Image
      src={tour.frames[frame].src}
      alt={home.tour.chapters[frame].alt}
      width={tour.width}
      height={tour.height}
    />
  );
  const openTour = useCallback((chapter?: number) => {
    setStart({ index: chapter ?? 0, preview: chapter !== undefined });
    dialog.current?.showModal();
  }, []);

  // A click before hydration leaves the tour request in the URL.
  useEffect(() => {
    if (location.hash !== '#tour') return;
    const frameId = requestAnimationFrame(() => {
      if (location.hash !== '#tour') return;
      history.replaceState(history.state, '', location.pathname + location.search);
      if (!dialog.current?.open) openTour();
    });
    return () => cancelAnimationFrame(frameId);
  }, [openTour]);

  const followTour = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openTour();
  };
  const select = (i: number, open: boolean) => {
    setShowPreview(true);
    setActive(i);
    setExpanded(open);
  };

  return (
    <>
      <section id="home">
        <div className="sky">
          <div className="scene">
            <HeroImage name="orbit" />
            <a className="display" href="#tour" aria-label={home.watch} aria-haspopup="dialog" onClick={followTour}>
              <HeroImage name="opencockpit" />
            </a>
          </div>
          <div className="site-wrap intro">
            <div className="eyebrow">OPEN SOURCE &nbsp; / &nbsp; SELF-HOSTED</div>
            <h1>{home.headline}</h1>
            <p>
              {home.lead}
              <br />
              {home.detail}
            </p>
            <div className="actions">
              <a href="#install" className="site-btn">
                <SiteIcon name="download" />
                {home.install}
              </a>
              <a id="play" href="#tour" aria-haspopup="dialog" onClick={followTour}>
                <span className="playIcon" />
                {home.watch}
              </a>
            </div>
          </div>
        </div>
        <div className="shortcuts">
          <div className="site-wrap">
            {home.features.map((feature, i) => (
              <a key={feature.panel} href="#product" onClick={() => select(i, true)}>
                <SiteIcon name={feature.panel} />
                <span>
                  <b>{feature.title}</b>
                  <small>{feature.panel}</small>
                </span>
              </a>
            ))}
          </div>
        </div>
      </section>
      <section id="product" className="site-wrap home-section">
        <div className="heading">
          <div className="eyebrow">WORKSPACE</div>
          <h2>{home.workspace}</h2>
        </div>
        <div className="showcase">
          <button
            ref={preview}
            id="preview"
            aria-label={home.zoom}
            onClick={() => openTour(frame)}
            style={{ aspectRatio: tour.width / tour.height }}
          >
            {showPreview ? screenshot : <noscript>{screenshot}</noscript>}
            <span>
              <SiteIcon name="zoom" />
            </span>
          </button>
          <div id="steps">
            {home.features.map((f, i) => {
              const open = i === active && expanded;
              return (
                <div key={f.panel}>
                  <button
                    data-n={String(i + 1).padStart(2, '0')}
                    aria-expanded={open}
                    aria-controls={f.panel}
                    onClick={() => select(i, !open)}
                  >
                    {f.title}
                  </button>
                  <article id={f.panel} hidden={!open}>
                    <p>{f.body}</p>
                    <Link className="guide" href={`/${locale}/docs/${f.doc}/`}>
                      {home.read}
                      <SiteIcon name="next" />
                    </Link>
                  </article>
                </div>
              );
            })}
          </div>
        </div>
      </section>
      <dialog
        ref={dialog}
        aria-label={home.tour.label}
        onClose={() => setStart(null)}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          if ((event.target as HTMLElement).closest('[data-pan]')) return;
          event.preventDefault();
          const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role=tab]'));
          const index = tabs.findIndex((tab) => tab.ariaSelected === 'true');
          if (index < 0) return;
          const offset = event.key === 'ArrowLeft' ? -1 : 1;
          const next = tabs[(index + offset + tabs.length) % tabs.length];
          next.focus();
          next.click();
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget) e.currentTarget.close();
        }}
      >
        <div className="tour-heading flex items-center justify-between px-4 text-sm">
          <strong>OpenCockpit　/　{home.tour.label}</strong>
          <button aria-label={home.close} className="p-3" onClick={() => dialog.current?.close()}>
            <SiteIcon name="close" />
          </button>
        </div>
        {start !== null && <HeroTour copy={home.tour} initialIndex={start.index} preview={start.preview} />}
      </dialog>
    </>
  );
}
