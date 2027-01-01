import { expect, it } from 'vitest';
import { CHAT_MARKER, isChatEntry, seededChatState } from './mobileRoute';

const chat = { cwd: '/work', sessionId: 's1', key: 'k' };

it('keeps what Next stores in the entry, so going back to the seeded chat does not reload the page', () => {
  const tree = ['', {}];
  expect(seededChatState({ __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: tree }, chat))
    .toEqual({ __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: tree, [CHAT_MARKER]: chat });
});

it('does not pass itself off as an overlay left open before a reload', () => {
  expect(seededChatState({ __NA: true, cockpitOverlay: 'x', [CHAT_MARKER]: { key: 'old' } }, chat))
    .toEqual({ __NA: true, [CHAT_MARKER]: chat });
  expect(seededChatState(null, chat)).toEqual({ [CHAT_MARKER]: chat });
});

it('recognises the chat entry a reload comes back to', () => {
  expect(isChatEntry(seededChatState({ __NA: true }, chat))).toBe(true);
  expect(isChatEntry({ __NA: true })).toBe(false);
  expect(isChatEntry(null)).toBe(false);
});
