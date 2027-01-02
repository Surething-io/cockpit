import type { AssistantStatus } from '../shared/assistant';
import { AssistantFace } from './AssistantIcon';

/** The circle of the assistant's bubble. Size and place are the caller's. */
export const ASSISTANT_BUBBLE = 'flex touch-none select-none items-center justify-center rounded-full bg-brand text-white shadow-lv2';

/** What the bubble shows, the same on the desktop and the phone: the face, and the ring, question mark or dot of its state. */
export function AssistantBubbleMark({ state, small }: { state: AssistantStatus | null; small?: boolean }) {
  return (
    <>
      {state === 'running' && <span className={`absolute animate-spin rounded-full border-2 border-brand/20 border-t-brand ${small ? '-inset-0.5' : '-inset-1'}`} />}
      <AssistantFace className={small ? 'h-6 w-6' : 'h-7 w-7'} mood={state === 'running' || state === 'asking' ? state : 'idle'} />
      {state === 'asking' && (
        <span className={`absolute -right-0.5 flex items-center justify-center rounded-full bg-amber-9 text-micro font-bold ${small ? '-top-1 h-3.5 w-3.5' : '-top-0.5 h-4 w-4'}`}>?</span>
      )}
      {state === 'unread' && <span className={`absolute rounded-full border-2 border-card bg-orange-500 ${small ? '-right-0.5 -top-0.5 h-2.5 w-2.5' : 'right-0 top-0 h-3 w-3'}`} />}
    </>
  );
}
