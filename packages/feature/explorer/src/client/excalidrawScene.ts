/** Reading a `.excalidraw` file: plain JSON with `elements`, `appState` and embedded `files`. */

export interface ExcalidrawScene {
  elements: Record<string, unknown>[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
}

/** Draws a scene. Implemented by the lazily loaded /html-lib/excalidraw-viewer.js. */
export type ExcalidrawRenderer = (scene: ExcalidrawScene, theme: 'light' | 'dark') => Promise<SVGSVGElement>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Null when the text is not an Excalidraw drawing. Deleted elements stay in the file; drop them here. */
export function parseExcalidrawScene(content: string): ExcalidrawScene | null {
  let data: unknown;
  try { data = JSON.parse(content); } catch { return null; }
  if (!isRecord(data) || !Array.isArray(data.elements)) return null;
  // Only embedded images are drawn: opening a file must not make it call out to a server.
  const files = Object.entries(isRecord(data.files) ? data.files : {}).filter(
    ([, file]) => isRecord(file) && typeof file.dataURL === 'string' && /^data:image\//i.test(file.dataURL),
  );
  return {
    elements: data.elements.filter((element) => isRecord(element) && !element.isDeleted),
    appState: isRecord(data.appState) ? data.appState : {},
    files: Object.fromEntries(files),
  };
}

export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 8;

export const clampZoom = (zoom: number) => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));

/** The whole drawing in view, never magnified past 100%. */
export function fitZoom(drawing: { width: number; height: number }, view: { width: number; height: number }): number {
  if (!(drawing.width > 0 && drawing.height > 0 && view.width > 0 && view.height > 0)) return 1;
  return Math.min(1, view.width / drawing.width, view.height / drawing.height);
}

declare global {
  interface Window {
    CockpitExcalidraw?: {
      render: (el: Element, content: string, opts?: { actionLabel?: string; onAction?: () => void }) => void;
      unmount: (el: Element) => void;
      renderSvg: ExcalidrawRenderer;
    };
  }
}
