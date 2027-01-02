/**
 * Cloudflare Pages Function — `/android`: the fixed address of the phone app.
 *
 * The APK's name carries its version, like the desktop downloads, so its address changes with
 * every release. The newest npm package records it (desktop/scripts/checksums.mjs); the app asks
 * the same file for updates. Without an answer the visitor gets the release page instead.
 */
const LATEST_URL = 'https://cdn.jsdelivr.net/npm/@surething/cockpit@latest/desktop-checksums.json';
const RELEASES = 'https://github.com/Surething-io/cockpit/releases';

async function apkUrl(): Promise<string | null> {
  try {
    const res = await fetch(LATEST_URL, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return null;
    const url = ((await res.json()) as { android?: { url?: unknown } } | null)?.android?.url;
    // This sends visitors to a file they install: nothing but a file of our own releases will do.
    return typeof url === 'string' && url.startsWith(`${RELEASES}/download/`) && /^[\w./-]+\.apk$/.test(url.slice(RELEASES.length)) && !url.includes('..') ? url : null;
  } catch {
    return null;
  }
}

export const onRequest = async () =>
  new Response(null, {
    status: 302,
    headers: {
      Location: (await apkUrl()) ?? `${RELEASES}/latest`,
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
    },
  });
