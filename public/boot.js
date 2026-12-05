// Runs from the initial HTML stream before hydration (see BootstrapScripts).
// Six jobs:
//   1. Redirect narrow viewports to the mobile route /m (before first paint).
//   2. Apply the persisted theme class to <html> before first paint to avoid FOUC.
//   3. Install a clipboard fallback when the page is not a secure context.
//   4. Unregister any leftover Service Workers from the PWA era (PWA has been removed).
//   5. Tell the OpenCockpit desktop app the theme setting, for its title bar.
//   6. Stop iOS from zooming the page in when an input gets focus.
(function () {
  // Mobile redirect — runs first and bails out the rest on redirect.
  // Signal is VIEWPORT WIDTH (not User-Agent): it's what actually decides whether the
  // desktop 3-panel layout fits. Runs synchronously in <head> before the body paints,
  // so the desktop UI never flashes. Escape hatch: the /m "use desktop" action sets
  // `cockpit-force-desktop` in localStorage, which suppresses the redirect thereafter.
  // Landing on /m again (the workspace's narrow-screen "Mobile" button, a scanned
  // QR code, a typed URL) clears it, so the choice is never a one-way door —
  // without this an installed PWA, which has no address bar, could never get back.
  try {
    var path = window.location.pathname;
    var onMobileRoute = path === '/m' || path.indexOf('/m/') === 0;
    var forceDesktop = false;
    try {
      if (onMobileRoute && window.self === window.top) localStorage.removeItem('cockpit-force-desktop');
      else forceDesktop = !!localStorage.getItem('cockpit-force-desktop');
    } catch (_e) {}
    // Never redirect inside an iframe: the desktop shell embeds /project in a
    // frame that is 42px (sidebar) narrower than the window, so a tablet-width
    // top page (e.g. 768px iPad) would otherwise nest the mobile UI inside the
    // desktop shell — and drop the sessionId in the process. The media query is
    // only meaningful for the top-level viewport.
    var isTopWindow = true;
    try { isTopWindow = window.self === window.top; } catch (_e) {}
    if (
      isTopWindow &&
      !onMobileRoute &&
      !forceDesktop &&
      window.matchMedia &&
      window.matchMedia('(max-width: 767px)').matches
    ) {
      window.location.replace('/m' + window.location.search);
      return; // stop further boot work; the page is navigating away
    }
  } catch (_e) {}

  try {
    var theme = localStorage.getItem('theme') || 'dark';
    var resolved = theme;
    if (theme === 'system') {
      resolved = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    document.documentElement.classList.add(resolved);
  } catch (e) {}

  // iOS zooms in on a focused input under 16px (ours are 14px by design) and
  // the desktop layout stays zoomed — panels off by a fraction, the composer
  // partly off screen. Raising font sizes instead would misalign the composer,
  // which draws its text on a layer behind the textarea. maximum-scale=1 stops
  // the auto-zoom; iOS ignores it for pinch-zoom since iOS 10, so users can
  // still zoom. iOS only: Android never auto-zooms on focus but WOULD lose
  // pinch-zoom. iPadOS reports a Mac user agent; touch points give it away.
  try {
    var ua = navigator.userAgent || '';
    if (/iP(hone|od|ad)/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) {
      var viewport = document.querySelector('meta[name="viewport"]');
      if (viewport && !/maximum-scale/.test(viewport.content)) viewport.content += ', maximum-scale=1';
    }
  } catch (_e) {}

  // Desktop app (desktop/): the window keeps its native title bar, whose
  // light/dark look follows the theme setting here (System / Light / Dark),
  // not just the OS. The top window reports the setting whenever it changes;
  // the app maps it straight onto Electron's nativeTheme.themeSource. Only the
  // desktop app's preload defines window.cockpitDesktop, so browsers skip this.
  try {
    if (window.cockpitDesktop && window.self === window.top) {
      var lastTheme = '';
      var reportTheme = function () {
        var theme = 'dark';
        try { theme = localStorage.getItem('theme') || 'dark'; } catch (_e) {}
        if (theme === lastTheme) return;
        lastTheme = theme;
        window.cockpitDesktop.setTheme(theme);
      };
      reportTheme();
      // ThemeProvider writes the setting, then swaps the class on <html>.
      new MutationObserver(reportTheme).observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
      // Changed from inside a project iframe: same origin, so a storage event.
      window.addEventListener('storage', function (e) { if (e.key === 'theme') reportTheme(); });
    }
  } catch (_e) {}

  // Install the text-only compatibility API for non-secure HTTP pages.
  // Keep the copy synchronous inside the user's click and reject if the
  // browser declines it. Always restore the page after the temporary selection.
  try {
    if (!navigator.clipboard) {
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async function (text) {
            var active = document.activeElement;
            var selection = window.getSelection();
            var ranges = [];
            for (var i = 0; selection && i < selection.rangeCount; i++) {
              ranges.push(selection.getRangeAt(i).cloneRange());
            }

            var input = document.createElement('textarea');
            input.value = text;
            input.readOnly = true;
            input.tabIndex = -1;
            input.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none;font-size:16px';
            try {
              document.body.appendChild(input);
              input.focus({ preventScroll: true });
              input.select();
              input.setSelectionRange(0, input.value.length);
              if (!document.execCommand('copy')) throw new Error('Copy command was rejected');
            } finally {
              input.remove();
              if (active && active.isConnected && typeof active.focus === 'function') {
                active.focus({ preventScroll: true });
              }
              if (selection && ranges.length) {
                selection.removeAllRanges();
                for (var j = 0; j < ranges.length; j++) selection.addRange(ranges[j]);
              }
            }
          },
        },
      });
    }
  } catch (_e) {}

  // Clean up legacy Service Workers from the old PWA era, but KEEP our
  // push-only SW (/push-sw.js) — it powers Web Push notifications and does no
  // caching, so it doesn't reintroduce the offline behavior we removed.
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations().then(function (regs) {
      regs.forEach(function (r) {
        var url = (r.active && r.active.scriptURL) || '';
        if (url.indexOf('/push-sw.js') === -1) r.unregister();
      });
    });
  }
})();
