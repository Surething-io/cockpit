import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { isLocale, locales, type Locale } from '@/lib/i18n';
import { getMessages } from '@/content/messages';
import { posts } from '@/content/posts';

export function generateStaticParams() {
  return locales.map((locale) => ({ locale }));
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  const t = getMessages(locale);
  return {
    title: t.blog.title,
    description: t.blog.desc,
    alternates: {
      canonical: `https://opencockpit.dev/${locale}/blog/`,
      languages: {
        en: 'https://opencockpit.dev/en/blog/',
        zh: 'https://opencockpit.dev/zh/blog/',
        'x-default': 'https://opencockpit.dev/en/blog/',
      },
      // Feed files are emitted by `scripts/postbuild-seo.mjs` after export.
      types: {
        'application/rss+xml': [
          { url: `https://opencockpit.dev/${locale}/feed.xml`, title: 'OpenCockpit Blog' },
        ],
      },
    },
    openGraph: {
      title: `${t.blog.title} · OpenCockpit`,
      description: t.blog.desc,
      url: `https://opencockpit.dev/${locale}/blog/`,
      siteName: 'OpenCockpit',
      type: 'website',
      locale: locale === 'zh' ? 'zh_CN' : 'en_US',
      alternateLocale: locale === 'zh' ? ['en_US'] : ['zh_CN'],
      images: [{ url: '/og.png', width: 1200, height: 630, alt: `${t.blog.title} · OpenCockpit` }],
    },
    twitter: {
      card: 'summary_large_image',
      title: `${t.blog.title} · OpenCockpit`,
      description: t.blog.desc,
      images: ['/og.png'],
    },
  };
}

function formatDate(iso: string, locale: Locale): string {
  try {
    return new Date(iso).toLocaleDateString(locale === 'zh' ? 'zh-CN' : 'en-US', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      // Dates are calendar days (or UTC timestamps): format them in UTC so a
      // build machine west of Greenwich doesn't print the day before.
      timeZone: 'UTC',
    });
  } catch {
    return iso.slice(0, 10);
  }
}

export default async function BlogIndexPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const t = getMessages(locale as Locale);

  const sorted = [...posts].sort((a, b) => (a.date < b.date ? 1 : -1));

  return (
    <article className="mx-auto max-w-5xl px-6 py-16">
      <header className="border-b border-border pb-6">
        <div className="eyebrow mb-3">BLOG</div>
        <h1 className="text-4xl font-bold tracking-tight">{t.blog.title}</h1>
        <p className="mt-3 text-muted-foreground">{t.blog.desc}</p>
      </header>

      {sorted.length === 0 ? (
        <p className="mt-12 text-muted-foreground">{t.blog.empty}</p>
      ) : (
        <ul className="divide-y divide-border">
          {sorted.map((p) => {
            const c = p.content[locale as Locale];
            return (
              <li key={p.slug}>
                <Link
                  href={`/${locale}/blog/${p.slug}/`}
                  className="grid grid-cols-[1fr_auto] items-start gap-3 py-8 [&:hover_h2]:underline [&_h2]:underline-offset-4 md:grid-cols-[9rem_1fr_auto] md:gap-6"
                >
                  <time
                    dateTime={p.date}
                    className="col-span-full text-sm text-muted-foreground md:col-span-1"
                  >
                    {formatDate(p.date, locale as Locale)}
                    {c.readingTime && <span className="ml-2 md:ml-0 md:block">{c.readingTime}</span>}
                  </time>
                  <div className="min-w-0 wrap-anywhere">
                    <h2 className="text-xl font-semibold tracking-tight md:text-2xl">{c.title}</h2>
                    <p className="mt-2 text-muted-foreground leading-relaxed">{c.description}</p>
                  </div>
                  <span aria-hidden>↗</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </article>
  );
}
