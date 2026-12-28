/*!
 * Contains Excalidraw (https://github.com/excalidraw/excalidraw), MIT License,
 * Copyright (c) 2020 Excalidraw. Fonts in ./fonts/excalidraw/ keep their own open licenses.
 */
/**
 * Standalone entry for /html-lib/excalidraw-viewer.js — `window.CockpitExcalidraw`.
 *
 * Read-only `.excalidraw` drawings for html apps, including the built-in
 * file-viewer. Same imperative contract as CockpitCsv:
 *
 *   CockpitExcalidraw.render(el, fileText, { actionLabel, onAction })
 *   CockpitExcalidraw.unmount(el)
 *   CockpitExcalidraw.renderSvg(scene, theme)   // just the <svg>; the app's own previews use it
 *
 * render() needs /html-lib/excalidraw-viewer.css and /html-lib/theme.css on the page.
 * scripts/build-html-lib.mjs moves Excalidraw's inlined fonts into files.
 */
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import i18n from 'i18next';
import * as excalidrawUtils from '@excalidraw/utils';
import { ExcalidrawView } from '../client/ExcalidrawView';
import type { ExcalidrawRenderer, ExcalidrawScene } from '../client/excalidrawScene';

// The package's .d.ts re-exports from packages it does not ship, so state the one call used.
const { exportScene } = excalidrawUtils as unknown as {
  exportScene: (options: {
    type: 'svg';
    data: ExcalidrawScene;
    config: { theme: 'light' | 'dark'; padding: number; skipInliningFonts: true };
  }) => Promise<SVGSVGElement>;
};

// Excalidraw resolves its font files against this.
(window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = '/html-lib/';

// Excalidraw's handwritten Chinese font is 12 MB and not shipped. Its name stays in the
// drawing's font list, so point it at the brush-like font most systems already have.
document.fonts.add(new FontFace(
  'Xiaolai',
  'local("Xiaolai SC"), local("STKaitiSC-Regular"), local("STKaiti"), local("KaiTi"), local("PingFangSC-Regular"), local("Microsoft YaHei")',
));

const renderSvg: ExcalidrawRenderer = async (scene, theme) => {
  const svg = await exportScene({ type: 'svg', data: scene, config: { theme, padding: 16, skipInliningFonts: true } });
  // A link in a drawing must never replace the page it is shown in.
  for (const link of svg.querySelectorAll('a')) {
    if (!/^(https?:|mailto:)/i.test(link.getAttribute('href') ?? '')) link.removeAttribute('href');
    link.setAttribute('target', '_blank');
    link.setAttribute('rel', 'noopener noreferrer');
  }
  return svg;
};

const LABELS = {
  en: {
    common: { retry: 'Retry' },
    excalidraw: {
      fit: 'Fit',
      zoomIn: 'Zoom in',
      zoomOut: 'Zoom out',
      empty: 'This drawing is empty',
      invalid: 'This file is not an Excalidraw drawing',
      invalidDetail: 'Open the raw content to check it.',
      loadFailed: 'Could not show this drawing',
    },
  },
  zh: {
    common: { retry: '重试' },
    excalidraw: {
      fit: '适应窗口',
      zoomIn: '放大',
      zoomOut: '缩小',
      empty: '这张画布是空的',
      invalid: '这个文件不是 Excalidraw 画布',
      invalidDetail: '可以打开原始内容检查。',
      loadFailed: '无法显示这张画布',
    },
  },
} as const;

// A private instance: this script also runs inside the app, whose own i18next must stay untouched.
const labels = i18n.createInstance();
void labels.init({
  resources: { en: { translation: LABELS.en }, zh: { translation: LABELS.zh } },
  lng:
    document.documentElement.getAttribute('data-cockpit-lang') ||
    (navigator.language.startsWith('zh') ? 'zh' : 'en'),
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});
window.addEventListener('message', (e) => {
  if (e.data?.type === 'cockpit:language-change' && e.data.lang) void labels.changeLanguage(e.data.lang);
});

const mounts = new Map<Element, Root>();
const loadRenderer = () => Promise.resolve(renderSvg);

function render(el: Element, content: string, opts: { actionLabel?: string; onAction?: () => void } = {}) {
  let root = mounts.get(el);
  if (!root) {
    root = createRoot(el);
    mounts.set(el, root);
  }
  const { actionLabel, onAction } = opts;
  root.render(
    <I18nextProvider i18n={labels}>
      <div className="cockpit-excalidraw" style={{ height: '100%' }}>
        <ExcalidrawView
          content={content}
          loadRenderer={loadRenderer}
          className="h-full"
          action={actionLabel && onAction ? { label: actionLabel, onClick: onAction } : undefined}
        />
      </div>
    </I18nextProvider>,
  );
}

function unmount(el: Element) {
  mounts.get(el)?.unmount();
  mounts.delete(el);
}

window.CockpitExcalidraw = { render, unmount, renderSvg };
