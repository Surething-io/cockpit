'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { attachImageZoom } from './imageZoom';
import { useLayoutMode, useTouchScreen } from './layoutMode';
import { useOverlayDismiss } from './overlayDismiss';
import { Portal } from './Portal';

/**
 * The full-screen backdrop of an image viewer. On a phone it closes by a swipe in from either edge
 * or the system Back, and a tap beside the image does nothing: while zooming and panning, stray
 * taps are common. With a mouse a click beside the image closes it.
 */
export function ImageOverlay({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const overlayRef = useRef<HTMLDivElement>(null);
  useOverlayDismiss(overlayRef, onClose, 'both');
  const touch = useTouchScreen();
  const compact = useLayoutMode() === 'compact';
  // `pan-x pan-y` rather than `none`, though every touchmove is prevented anyway. Android shells that
  // hide the second finger's touchdown zoom the page regardless, so pinching has to be off here; and
  // with `none` a touchend lost in this layer can leave the page unable to scroll once it is gone.
  return (
    <Portal>
      <div
        ref={overlayRef}
        data-image-overlay=""
        className="fixed inset-0 z-50 flex touch-pan-x touch-pan-y items-center justify-center bg-black/80" // ui-check-ignore: a photo backdrop is dark in both themes
        onClick={touch || compact ? undefined : onClose}
      >
        {children}
      </div>
    </Portal>
  );
}

/**
 * The image inside an `ImageOverlay`: fitted to the screen. Pinch or wheel to zoom,
 * then one finger or a mouse drag to pan.
 * Fills its positioned parent; a click beside the image reaches the parent, a click on
 * it does not. Controls over it need `z-10`. Give it a `key` per image so the zoom starts over.
 */
export function ZoomableImage({ src, alt, onError }: { src: string; alt?: string; onError?: () => void }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  useEffect(() => attachImageZoom(stageRef.current!, imgRef.current!), []);
  return (
    <div ref={stageRef} className="absolute inset-0 flex items-center justify-center overflow-hidden">
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        className="max-w-[90vw] max-h-[90dvh] object-contain"
        onClick={(e) => e.stopPropagation()}
        onError={onError}
      />
    </div>
  );
}
