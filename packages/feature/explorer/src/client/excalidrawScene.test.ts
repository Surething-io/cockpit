import { describe, expect, it } from 'vitest';
import { clampZoom, fitZoom, MAX_ZOOM, MIN_ZOOM, parseExcalidrawScene } from './excalidrawScene';

describe('parseExcalidrawScene', () => {
  it('keeps live elements and the canvas state', () => {
    const scene = parseExcalidrawScene(JSON.stringify({
      type: 'excalidraw',
      elements: [{ id: 'a' }, { id: 'b', isDeleted: true }, null, 'x'],
      appState: { viewBackgroundColor: '#fff' },
    }));
    expect(scene).toEqual({ elements: [{ id: 'a' }], appState: { viewBackgroundColor: '#fff' }, files: {} });
  });

  it.each(['', '{', 'null', '[]', '{}', '{"elements":{}}'])('rejects %j', (content) => {
    expect(parseExcalidrawScene(content)).toBeNull();
  });

  it('drops images that would be fetched from elsewhere', () => {
    const local = { dataURL: 'data:image/png;base64,AA' };
    const scene = parseExcalidrawScene(JSON.stringify({
      elements: [],
      files: { local, remote: { dataURL: 'https://example.com/a.png' }, broken: null },
    }));
    expect(scene?.files).toEqual({ local });
  });
});

describe('zoom', () => {
  it('fits the whole drawing without magnifying a small one', () => {
    expect(fitZoom({ width: 1000, height: 400 }, { width: 500, height: 400 })).toBe(0.5);
    expect(fitZoom({ width: 400, height: 1000 }, { width: 500, height: 250 })).toBe(0.25);
    expect(fitZoom({ width: 10, height: 10 }, { width: 500, height: 500 })).toBe(1);
    expect(fitZoom({ width: 10, height: 10 }, { width: -32, height: 0 })).toBe(1);
  });

  it('stays within bounds', () => {
    expect(clampZoom(0)).toBe(MIN_ZOOM);
    expect(clampZoom(99)).toBe(MAX_ZOOM);
  });
});
