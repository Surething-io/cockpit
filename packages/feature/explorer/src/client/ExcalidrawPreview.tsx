'use client';

import { ExcalidrawView } from './ExcalidrawView';
import type { ExcalidrawRenderer } from './excalidrawScene';

const RENDERER_URL = '/html-lib/excalidraw-viewer.js';

let pending: Promise<ExcalidrawRenderer> | null = null;

/** The drawing code is large: fetched when the first drawing opens, then shared. */
function loadRenderer(): Promise<ExcalidrawRenderer> {
  pending ??= new Promise<ExcalidrawRenderer>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = RENDERER_URL;
    script.onload = () => {
      const renderer = window.CockpitExcalidraw?.renderSvg;
      if (renderer) resolve(renderer);
      else reject(new Error(`${RENDERER_URL} did not start`));
    };
    script.onerror = () => {
      script.remove();
      reject(new Error(`Could not load ${RENDERER_URL}`));
    };
    document.head.appendChild(script);
  }).catch((error) => {
    pending = null; // a retry must be able to fetch it again
    throw error;
  });
  return pending;
}

/** Excalidraw drawing inside the app (Explorer and chat). The file viewer mounts the same view. */
export function ExcalidrawPreview({ content, className }: { content: string; className?: string }) {
  return <ExcalidrawView content={content} loadRenderer={loadRenderer} className={className} />;
}
