'use client';

import { memo } from 'react';

/**
 * Native audio/video preview for the Explorer.
 *
 * The element streams `/api/files/read` directly (Range-capable), so the file
 * never enters the JS heap and seeking only fetches what is played.
 * `refreshKey` (mtime) busts the browser cache when the file changes.
 * Playback depends on the browser's codecs — e.g. an HEVC .mov may show a
 * blank player in browsers without HEVC support.
 */
export const FileMediaPreview = memo(function FileMediaPreview({
  cwd,
  path,
  kind,
  refreshKey,
}: {
  cwd: string;
  path: string;
  kind: 'video' | 'audio';
  refreshKey?: number;
}) {
  const src =
    `/api/files/read?cwd=${encodeURIComponent(cwd)}` +
    `&path=${encodeURIComponent(path)}` +
    `&v=${encodeURIComponent(String(refreshKey ?? ''))}`;

  return (
    <div className="h-full w-full flex items-center justify-center p-4 overflow-auto">
      {kind === 'video' ? (
        <video key={src} src={src} controls preload="metadata" className="max-w-full max-h-full" />
      ) : (
        <audio key={src} src={src} controls preload="metadata" className="w-full max-w-xl" />
      )}
    </div>
  );
});
