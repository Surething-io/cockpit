# PDR-0011 The website opens with a workspace preview and an on-demand product tour

Status: accepted · 2026-12-26

## Problem
Visitors to the English and Chinese homepages had to read a long engine list and installation instructions before seeing the workspace. On a phone the command and product tour competed for the first screen.

## Decision
Show the workspace in the first screen and let visitors choose installation, the online demo or a guided tour. The three panel links open the corresponding product view. Each engine has its own connection instructions. The installation section separates browser startup from the optional desktop app. Keep documentation, articles and releases on their existing localized routes.

The website uses charcoal and white from the app icon, with a forward-leaning wordmark. The center dot follows the arc color on both light and dark backgrounds, including in the browser tab. Photography, product captures and engine marks keep their colors. The app icon, installation icons and application theme remain independent.

## Rejected
Embedding the standalone prototype would duplicate content and route handling. Opening the tour automatically would obscure the installation path.

## Cost
The hero and installation section share an orbital cockpit scene. The curved window and sunrise echo the icon's arc and center dot. CSS aligns a real product capture to the laptop screen. Check that alignment and the visibility of the sunrise at phone and desktop widths when changing the image.

The homepage selects AVIF images by viewport and pixel density and keeps the original WebP files as fallbacks. The workspace preview can appear after scrolling begins. Delaying PostHog until after the window loads can leave very short visits uncounted.

## Verified by
- `website/scripts/check-seo.mjs` checks the accessible header and footer wordmarks on all sitemap pages and both exported homepages for the primary sections, installation command, demo link, local pages, responsive image candidates and redundant fallback preloads.
- In each locale, select a panel, open its tour chapter, close the dialog, switch engines and compare both installation commands. Check the mobile menu and the document sidebar at phone width.

## Revisit when
The panel structure, supported installation methods or product tour changes.

## Related
- [ADR-0009](../adr/ADR-0009-ui-values-from-tokens-and-base-controls.md)
