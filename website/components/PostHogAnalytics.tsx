'use client';

import { useEffect } from 'react';

/**
 * Product analytics (PostHog, US cloud). Initialized only in production
 * builds so `npm run dev` / `npm run preview` stay clean — same philosophy
 * as the env-gated Plausible script in `app/layout.tsx`.
 *
 * The `phc_` key is a public write-only token; committing it is safe and
 * expected (it ships in the client bundle either way).
 *
 * `defaults: '2025-05-24'` opts into history-change pageview capture, so
 * client-side route transitions (App Router <Link> navigations) are tracked
 * as `$pageview` without manual instrumentation.
 */
const POSTHOG_KEY = 'phc_DpdpgKHnzfkDzBvVtGEE6oa8sPH6Q9M8FZ9Bmk7mbeed';
const POSTHOG_HOST = 'https://us.i.posthog.com';

export function PostHogAnalytics() {
  useEffect(() => {
    if (process.env.NODE_ENV !== 'production') return;
    // Keep the SDK out of the parser's initial script queue. The root layout
    // stays mounted across client-side navigation, so initialize it only once.
    let disposed = false;
    const start = () => {
      void import('posthog-js')
        .then(({ default: posthog }) => {
          if (disposed) return;
          posthog.init(POSTHOG_KEY, {
            api_host: POSTHOG_HOST,
            defaults: '2025-05-24',
          });
        })
        .catch((error) => console.warn('Could not load PostHog', error));
    };

    if (document.readyState === 'complete') start();
    else window.addEventListener('load', start, { once: true });
    return () => {
      disposed = true;
      window.removeEventListener('load', start);
    };
  }, []);

  return null;
}
