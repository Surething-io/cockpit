import type { CodeComment } from '../server/api/comments';
import { CHAT_COMMENT_FILE, formatAIMessage, type CodeReference } from '../shared/aiMessage';
import i18n from '@cockpit/shared-i18n';
import { Effect } from 'effect';
import { BrowserRuntime } from '@cockpit/effect-runtime';
import { AppError } from '@cockpit/effect-core';
import { onCommentsChanged } from '@cockpit/shared-api';
import { loadComments, deleteAllComments } from './effect/commentsClient';

// ============================================
// Comment change event system
// ============================================

type CommentsChangeListener = () => void;
const listeners = new Set<CommentsChangeListener>();
/** While anyone listens: changes the server reports, made outside this frame. */
let stopServerChanges: (() => void) | null = null;

/** Subscribe to comment change events */
export function subscribeCommentsChange(listener: CommentsChangeListener): () => void {
  if (listeners.size === 0) stopServerChanges = onCommentsChanged(emitCommentsChange);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    stopServerChanges?.();
    stopServerChanges = null;
  };
}

/** Emit a comment change event (notify all subscribers to refresh) */
export function emitCommentsChange(): void {
  listeners.forEach(listener => listener());
}

// ============================================
// Types
// ============================================

export { CHAT_COMMENT_FILE, type CodeReference };

export interface CommentWithCode extends CodeComment {
  codeContent: string;
}

// Effect wrapper for /api/files/text (used locally in this file to avoid depending on the explorer package)
const readFileTextEff = (cwd: string, filePath: string) =>
  Effect.tryPromise({
    try: async () => {
      const fileResponse = await fetch(
        `/api/files/text?cwd=${encodeURIComponent(cwd)}&path=${encodeURIComponent(filePath)}`
      );
      if (!fileResponse.ok) return null;
      return (await fileResponse.json()) as { content?: string };
    },
    catch: (cause) => new AppError({ message: `read file text ${filePath} failed`, cause }),
  });

/**
 * Fetch all comments and read the corresponding code
 */
export async function fetchAllCommentsWithCode(cwd: string): Promise<CommentWithCode[]> {
  // 1. Fetch all comments
  const listExit = await BrowserRuntime.runPromiseExit(loadComments(cwd));
  if (listExit._tag !== 'Success') {
    throw new Error('Failed to fetch comments');
  }
  const comments: CodeComment[] = (listExit.value.comments ?? []) as CodeComment[];

  if (comments.length === 0) {
    return [];
  }

  // 2. Group by file (skip comments with selectedText — no need to read the file)
  const commentsByFile = new Map<string, CodeComment[]>();
  for (const comment of comments) {
    if (comment.selectedText) continue; // Comments with selectedText do not need to read the file
    if (!commentsByFile.has(comment.filePath)) {
      commentsByFile.set(comment.filePath, []);
    }
    commentsByFile.get(comment.filePath)!.push(comment);
  }

  // 3. Read the content of each file in parallel (mirrors the v1 Promise.all behavior)
  const fileContents = new Map<string, string[]>();
  await Promise.all(
    Array.from(commentsByFile.keys()).map(async (filePath) => {
      const exit = await BrowserRuntime.runPromiseExit(readFileTextEff(cwd, filePath));
      if (exit._tag === 'Success' && exit.value && typeof exit.value.content === 'string') {
        fileContents.set(filePath, exit.value.content.split('\n'));
      } else if (exit._tag === 'Failure') {
        console.error(`Failed to read file ${filePath}:`, exit.cause);
      }
    })
  );

  // 4. Extract code for each comment
  const result: CommentWithCode[] = [];
  for (const comment of comments) {
    // For comments with selectedText, use selectedText directly as codeContent
    if (comment.selectedText) {
      result.push({ ...comment, codeContent: comment.selectedText });
      continue;
    }
    const lines = fileContents.get(comment.filePath);
    let codeContent = '';
    if (lines) {
      const startIdx = Math.max(0, comment.startLine - 1);
      const endIdx = Math.min(lines.length, comment.endLine);
      codeContent = lines.slice(startIdx, endIdx).join('\n');
    }
    result.push({ ...comment, codeContent });
  }

  return result;
}

/**
 * Clear all comments
 */
export async function clearAllComments(cwd: string): Promise<boolean> {
  const exit = await BrowserRuntime.runPromiseExit(deleteAllComments(cwd));
  if (exit._tag === 'Success') {
    // Emit global refresh event
    emitCommentsChange();
    return true;
  }
  console.error('Failed to clear comments:', exit.cause);
  return false;
}

/** The message the "send to AI" buttons send; format and rules in shared/aiMessage. */
export function buildAIMessage(references: CodeReference[], question: string): string {
  return formatAIMessage(references, question, {
    intro: i18n.t('comments.codeRef'),
    note: (content) => i18n.t('comments.note', { content }),
  });
}

/**
 * Send a single reference to AI and nothing else.
 *
 * Deliberately the whole implementation: no `fetchAllCommentsWithCode`, no
 * `clearAllComments`. The "send to AI" flows each pull in the entire comment
 * stack and wipe it afterwards, which is right for "I annotated ten places,
 * ship them together" but wrong for a one-click action — a user asking about
 * one selection has not asked to submit, let alone discard, annotations they
 * were still collecting. Keep those two concerns apart when wiring new
 * one-click entries.
 */
export function sendReferenceToAI(
  send: (message: string) => void,
  reference: CodeReference,
  question: string,
): void {
  send(buildAIMessage([reference], question));
}
