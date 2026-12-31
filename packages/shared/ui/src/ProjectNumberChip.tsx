'use client';

import { sessionNumberWash, type SessionNumberStatus } from './sessionNumberStyles';

/**
 * ProjectNumberChip — the rounded-square project number (sessions are round).
 *
 * Drawn by the sidebar project row and by boards that group rows by project
 * (running terminals), so a project reads as the same "1" everywhere. Its running
 * ring is square too (.square-running), where a session's is round.
 */
export function ProjectNumberChip({
  number,
  status = 'normal',
  isActive = false,
  starred = false,
}: {
  number: number;
  status?: SessionNumberStatus;
  isActive?: boolean;
  /** Favorited: the same amber fill as a favorited session's number. A live
   *  status (running / unread) still wins, exactly as on the session chip. */
  starred?: boolean;
}) {
  // bg-clip-padding keeps the solid fill inside the transparent 1px border: a
  // saturated square filling all 18px read as visibly bigger than its faint
  // neighbours, whose 15% wash vanishes at the edges.
  const paint = starred && status === 'normal'
    ? 'border-transparent bg-amber-9 bg-clip-padding text-black/80'
    : `${sessionNumberWash(status, isActive)}${status === 'loading' ? ' square-running' : ''}`;
  return (
    <span
      className={`flex h-[18px] w-[18px] flex-shrink-0 items-center justify-center rounded-[4px] border font-mono text-[10px] font-medium leading-none tabular-nums transition-colors ${paint}`}
      aria-hidden="true"
    >
      {number}
    </span>
  );
}
