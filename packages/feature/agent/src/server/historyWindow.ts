import { createHash } from 'node:crypto';
import type { ChatMessage, TurnPage } from './api/session/transcriptParsers';
import { splitTurns } from '../shared/chatTurns';
import type { HistoryReference } from '../shared/historyReference';

/** Window proofs cover rendered content; target references cover source identity. */
function referenceProjection(messages: ChatMessage[], coordinateEpoch = '') {
  const hash = createHash('sha256').update(coordinateEpoch);
  const proofs = [hash.copy().digest('hex')];
  const referenced: ChatMessage[] = [];
  for (const turn of splitTurns(messages)) {
    for (const message of turn) {
      const source = { ...message };
      delete source.sourceRef;
      delete source.messageRef;
      hash.update(JSON.stringify(source)).update('\n');
      // Some engines reuse positional IDs after a deletion. Bind the CLI reference
      // to the text too, independent of later tool results and pagination proofs.
      if (source.content && source.role !== 'system') {
        source.messageRef = createHash('sha256')
          .update(JSON.stringify([source.role, source.id, source.timestamp]))
          .update(source.content).digest('hex').slice(0, 24);
      }
      referenced.push(message.role === 'user' ? { ...source, sourceRef: {
        id: message.id, sourceId: message.sourceId,
        prefix: message.sourcePrefix
          ? createHash('sha256').update(JSON.stringify([coordinateEpoch, message.sourcePrefix])).digest('hex')
          : hash.copy().digest('hex'),
      } } : source);
    }
    proofs.push(hash.copy().digest('hex'));
  }
  return { referenced, proofs, turns: splitTurns(referenced) };
}

/** Everything a window read needs that depends only on the parsed session, not the page. */
export type HistoryProjection = ReturnType<typeof referenceProjection>;

export function historyProjection(messages: ChatMessage[], coordinateEpoch?: string): HistoryProjection {
  return referenceProjection(messages, coordinateEpoch);
}

export function historyReferences(messages: ChatMessage[], coordinateEpoch?: string): ChatMessage[] {
  return referenceProjection(messages, coordinateEpoch).referenced;
}

export type HistoryPage = TurnPage & {
  expectedBeforeProof?: string; expectedStartProof?: string; target?: HistoryReference; coordinateEpoch?: string;
};

export function historyWindow(messages: ChatMessage[], page: HistoryPage) {
  return historyWindowOf(referenceProjection(messages, page.coordinateEpoch), page);
}

/** Cut one page out of a projection. Pure: never mutates the (possibly shared) projection. */
export function historyWindowOf({ referenced, proofs, turns }: HistoryProjection, page: HistoryPage) {
  let requested = page;
  let targetStatus: 'found' | 'missing' | 'stale' | undefined;
  let resolvedMessageId: string | undefined;
  if (page.target) {
    const target = page.target;
    const found = referenced.find((message) => target.sourceId
      ? message.sourceRef?.sourceId === target.sourceId
      : message.id === target.id && message.sourceRef?.prefix === target.prefix);
    targetStatus = found ? 'found' : target.sourceId ? 'missing' : 'stale';
    if (found) {
      resolvedMessageId = found.id;
      requested = { ...page, fromTurnIndex: Math.min(page.fromTurnIndex ?? Infinity, turns.findIndex((turn) => turn.includes(found))), beforeTurnIndex: undefined };
    }
  }
  const boundary = page.beforeTurnIndex ?? page.fromTurnIndex;
  const expected = page.expectedBeforeProof ?? page.expectedStartProof;
  const replacesWindow = expected !== undefined && (boundary === undefined || proofs[boundary] !== expected);
  // Invalid coordinates cannot be used to splice a prefix. Recover a bounded
  // tail with fresh proofs; subsequent paging starts from that new cursor.
  if (replacesWindow && !page.target) requested = { limit: page.limit ?? 10 };
  const end = requested.beforeTurnIndex ?? turns.length;
  const start = requested.fromTurnIndex !== undefined ? Math.min(Math.max(0, requested.fromTurnIndex), end)
    : requested.limit === undefined ? 0 : Math.max(0, end - requested.limit);
  const shown = turns.slice(start, end);
  // turnSizes: how many of the messages belong to each turn, so a reader can number them.
  const result = { messages: shown.flat(), turnSizes: shown.map((turn) => turn.length), totalTurns: turns.length, startTurnIndex: start, hasMore: start > 0 };
  return { ...result, beforeProof: proofs[result.startTurnIndex],
    replacesWindow, targetStatus, resolvedMessageId };
}
