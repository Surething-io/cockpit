import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { Effect } from 'effect';
import { AppError, FSError, NotFoundError, ValidationError } from '@cockpit/effect-core';
import type { MessageImage } from '@cockpit/shared-utils';
import { handler } from '@cockpit/effect-runtime/server';
import { MAX_IMAGE_SIZE } from '@cockpit/feature-explorer/server/files/shared';
import { readLogicalTranscript } from '../../../effect/logicalTranscript';
import { readParsedHistory } from '../../readParsedHistory';
import { getRunSnapshot } from '../../sessionRunHub';
import { findImageByHash, findRunImageByHash } from './compactImages';
import { resolveSessionPath } from './sessionStore';
import { codexFilePath } from './codexTools';
import { findCodexUploadImage } from './codexUploadImage';
import { findClaudeReadImage } from './claudeReadImage';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const imageResponse = (image: MessageImage, cacheControl: string) => Effect.gen(function* () {
  // Apply the same decoded image limit as the normal file preview, before allocating bytes.
  if (image.data.length > Math.ceil(MAX_IMAGE_SIZE / 3) * 4) {
    return new Response(null, { status: 413 });
  }
  if (!image.data || !/^[A-Za-z0-9+/]*={0,2}$/.test(image.data) || image.data.length % 4 === 1) {
    return yield* Effect.fail(new ValidationError({ field: 'image', reason: 'Invalid base64 image data' }));
  }
  const bytes = Buffer.from(image.data, 'base64');
  if (bytes.length > MAX_IMAGE_SIZE) return new Response(null, { status: 413 });
  return new Response(bytes, { headers: {
    'Content-Type': image.media_type,
    'Content-Length': String(bytes.length),
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
  } });
});

/**
 * Restore bytes from this session, never from the requested path on disk: an image attached
 * to a message by its `hash` (compactImages), or by `path` a Codex upload or a Claude Read result.
 */
export const GET = handler((req) => Effect.gen(function* () {
  const params = new URL(req.url).searchParams;
  const cwd = params.get('cwd');
  const sessionId = params.get('sessionId');
  const requestedPath = params.get('path');
  const toolCallId = params.get('toolCallId');
  const hash = params.get('hash');
  if (cwd && sessionId && hash !== null) {
    if (!/^[a-f0-9]{64}$/.test(hash)) return yield* Effect.fail(new ValidationError({ field: 'hash', reason: 'invalid' }));
    // Named by its content, so it can never change under this URL.
    const cacheControl = 'private, max-age=31536000, immutable';
    const live = findRunImageByHash(getRunSnapshot(sessionId)?.events ?? [], hash);
    if (live) return yield* imageResponse(live, cacheControl);
    const store = yield* Effect.tryPromise({
      try: () => resolveSessionPath(cwd, sessionId),
      catch: (cause) => new FSError({ path: cwd, op: 'read', cause }),
    });
    const image = store && (yield* readLogicalTranscript(store.sessionPath, store.engine, (view) => Effect.tryPromise({
      try: async () => findImageByHash((await readParsedHistory(view, store.sessionPath, store.engine)).parsed.messages, hash),
      catch: (cause) => new AppError({ message: 'Cannot read session history', cause }),
    })));
    if (!image) return yield* Effect.fail(new NotFoundError({ resource: 'session image', id: hash }));
    return yield* imageResponse(image, cacheControl);
  }
  if (!cwd || !sessionId || !requestedPath) {
    return yield* Effect.fail(new ValidationError({ field: 'image', reason: 'cwd, sessionId and path or hash are required' }));
  }
  const imagePath = codexFilePath(requestedPath);
  if (imagePath.includes('\0') || !path.isAbsolute(imagePath)) {
    return yield* Effect.fail(new ValidationError({ field: 'path', reason: 'Expected an absolute image path' }));
  }
  const store = yield* Effect.tryPromise({
    try: () => resolveSessionPath(cwd, sessionId),
    catch: (cause) => new FSError({ path: cwd, op: 'read', cause }),
  });
  if (!store || (store.engine !== 'codex' && store.engine !== 'claude')) {
    return yield* Effect.fail(new NotFoundError({ resource: 'session image', id: sessionId }));
  }
  const image = yield* readLogicalTranscript(store.sessionPath, store.engine, (view) => Effect.gen(function* () {
    const source = yield* view.source;
    const text = typeof source === 'string' ? yield* Effect.tryPromise({
      try: () => readFile(source, 'utf8'),
      catch: (cause) => new FSError({ path: source, op: 'read', cause }),
    }) : source.text;
    return store.engine === 'codex'
      ? findCodexUploadImage(text, imagePath)
      : findClaudeReadImage(text, imagePath, cwd, toolCallId);
  }));
  if (!image) {
    return yield* Effect.fail(new NotFoundError({ resource: 'session image', id: imagePath }));
  }
  return yield* imageResponse(image, 'no-store');
}).pipe(Effect.withSpan('session.image')));
